"""Safe OPML and plain-text interchange for LoomTree.

Format policy
-------------
OPML is the full-fidelity interchange format.  Native LoomTree exports keep
LoomTree metadata in underscore attributes on standard OPML ``outline``
elements.  For a lossless round trip each visible placement is emitted,
including all materialized child occurrences, so shared node IDs, child edges,
placement IDs, ranks, collapse state, notes, rich-text marks, completion,
board mode and resolved backlink rows are restored exactly.  Foreign OPML
documents only need standard nested ``outline`` elements; missing LoomTree metadata produces fresh IDs and
plain text fields.  Standard Workflowy-style ``_note``, ``_complete`` and
``_collapse`` attributes are also accepted on foreign outlines.

Plain text is an indented hierarchy of node text only.  Two spaces represent
one exported level; import accepts spaces or tabs and normalizes indentation,
line endings, and trailing whitespace on non-blank content.  Every source line
is a node, including blank or indentation-only lines, which represent empty
nodes at that indentation, so empty structural nodes and top-level empty nodes
survive a round trip.  A single trailing newline terminates the final line.
Unsupported node metadata (notes, marks, completion, board mode, mirrors and
collapse state) normalizes to defaults and every imported occurrence becomes
an independent list node.

Both importers parse and validate the complete document before opening a
single SQLite transaction.  Imports are only accepted into a clean workspace,
record one history operation, and roll back completely on any failure.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable
from uuid import uuid4
from xml.etree import ElementTree

from fastapi import HTTPException

from backend.documents import (
    DocumentError,
    MARK_KINDS as DOC_MARK_KINDS,
    SIMPLE_MARKS,
    VALID_TEXT_COLORS,
    parse_rich_text,
    validate_cursor,
)
from backend.graph import LAYOUT_MODES as GRAPH_LAYOUT_MODES, materialize_children, resolve_rank, sequence_rank
from backend.history import capture_delta

MAX_IMPORT_BYTES = 50 * 1024 * 1024
XML_DTD_ENTITY_RE = re.compile(r"<!\s*(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)
ILLEGAL_XML_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")

# Native OPML metadata attributes.  They are ordinary XML attributes so any
# standards-compliant OPML reader can ignore them.
NODE_ATTR = "_loomtree_node_id"
PLACEMENT_ATTR = "_loomtree_placement_id"
EDGE_ATTR = "_loomtree_child_edge_id"
EDGE_RANK_ATTR = "_loomtree_child_edge_rank"
KIND_ATTR = "_loomtree_kind"
RANK_ATTR = "_loomtree_rank"
COLLAPSED_ATTR = "_loomtree_collapsed"
COMPLETED_ATTR = "_loomtree_completed_at"
CREATED_ATTR = "_loomtree_created_at"
UPDATED_ATTR = "_loomtree_updated_at"
LAYOUT_ATTR = "_loomtree_layout_mode"
TEXT_MARKS_ATTR = "_loomtree_text_marks"
NOTE_ATTR = "_loomtree_note"
NOTE_MARKS_ATTR = "_loomtree_note_marks"
BACKLINKS_ATTR = "_loomtree_backlinks"

MARK_KINDS = set(DOC_MARK_KINDS)
LAYOUT_MODES = set(GRAPH_LAYOUT_MODES)
FOREIGN_LAYOUT_ALIASES = {
    "bullet": "list",
    "bullets": "list",
    "number": "numbered",
    "ordered": "numbered",
    "to-do": "todo",
    "checkbox": "todo",
    "p": "paragraph",
    "blockquote": "quote",
    "hr": "divider",
    "code-block": "code",
    "codeblock": "code",
}


@dataclass(slots=True)
class ImportPlan:
    nodes: list[dict[str, Any]]
    edges: list[dict[str, Any]]
    placements: list[dict[str, Any]]
    backlinks: dict[str, list[dict[str, Any]]] | None = None


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _new_id() -> str:
    return uuid4().hex


def _utf16_length(value: str) -> int:
    return len(value.encode("utf-16-le")) // 2


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _xml_attr(name: str, value: str) -> str:
    cleaned = ILLEGAL_XML_CHARS_RE.sub("", value)
    escaped = (
        cleaned.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("\n", "&#10;")
        .replace("\r", "&#13;")
        .replace("\t", "&#9;")
    )
    return f' {name}="{escaped}"'


def _parse_bool(value: str | None, label: str, *, strict: bool = True) -> bool:
    if value is None:
        return False
    normalized = value.strip().lower()
    if normalized in {"true", "1", "yes"}:
        return True
    if normalized in {"false", "0", "no", ""}:
        return False
    if strict:
        raise HTTPException(422, f"Invalid {label}")
    return False


def _validate_marks(raw: Any, text: str, label: str) -> list[dict[str, Any]]:
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise HTTPException(422, f"Invalid {label}")
    limit = _utf16_length(text)
    marks: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            raise HTTPException(422, f"Invalid {label}")
        kind = item.get("kind")
        start = item.get("start")
        end = item.get("end")
        if kind not in MARK_KINDS:
            raise HTTPException(422, f"Invalid {label} kind")
        if (
            not isinstance(start, int)
            or isinstance(start, bool)
            or not isinstance(end, int)
            or isinstance(end, bool)
            or start < 0
            or end < start
            or end > limit
        ):
            raise HTTPException(422, f"Invalid {label} range")
        if kind in SIMPLE_MARKS:
            marks.append({"kind": kind, "start": start, "end": end})
        elif kind in {"color", "highlight"}:
            color = item.get("color")
            if not isinstance(color, str) or color not in VALID_TEXT_COLORS:
                raise HTTPException(422, f"Invalid {label} color")
            marks.append({"kind": kind, "start": start, "end": end, "color": color})
        elif kind == "link":
            href = item.get("href")
            if not isinstance(href, str):
                raise HTTPException(422, f"Invalid {label} link")
            marks.append({"kind": kind, "start": start, "end": end, "href": href})
        elif kind in {"tag", "mention"}:
            value = item.get("value")
            if not isinstance(value, str):
                raise HTTPException(422, f"Invalid {label} value")
            marks.append({"kind": kind, "start": start, "end": end, "value": value})
        elif kind == "date":
            date_val = item.get("date")
            if not isinstance(date_val, str) or not date_val:
                raise HTTPException(422, f"Invalid {label} date")
            entry: dict[str, Any] = {"kind": kind, "start": start, "end": end, "date": date_val}
            if "endDate" in item:
                end_val = item.get("endDate")
                if not isinstance(end_val, str) or not end_val:
                    raise HTTPException(422, f"Invalid {label} endDate")
                entry["endDate"] = end_val
            marks.append(entry)
        else:
            target = item.get("target")
            if not isinstance(target, str) or not target:
                raise HTTPException(422, f"Invalid {label} reference")
            marks.append({"kind": kind, "start": start, "end": end, "target": target})
    return marks


def _parse_marks_attr(value: str | None, text: str, label: str) -> list[dict[str, Any]]:
    if value is None:
        return []
    try:
        raw = json.loads(value)
    except (TypeError, ValueError) as error:
        raise HTTPException(422, f"Invalid {label}") from error
    return _validate_marks(raw, text, label)


def parse_plain(text: str, root_id: str = "home") -> ImportPlan:
    """Parse indented plain text into a validated import plan."""
    if not isinstance(text, str):
        raise HTTPException(422, "Plain text is required")
    if len(text) > MAX_IMPORT_BYTES or len(text.encode("utf-8")) > MAX_IMPORT_BYTES:
        raise HTTPException(413, "Import payload exceeds 50 MB limit")
    cleaned = ILLEGAL_XML_CHARS_RE.sub("", text)
    normalized = cleaned.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    items: list[tuple[int, str]] = []
    for raw_line in normalized.splitlines():
        index = 0
        width = 0
        while index < len(raw_line) and raw_line[index] in " \t":
            width += 2 if raw_line[index] == "\t" else 1
            index += 1
        content = raw_line[index:].rstrip(" \t")
        items.append((width, content))
    if not items:
        return ImportPlan([], [], [])

    minimum = min(width for width, _ in items)
    stack: list[int] = []
    path: list[tuple[str, str]] = []  # (placement_id, node_id) by depth
    child_counts: dict[str | None, int] = {}
    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    placements: list[dict[str, Any]] = []

    for width, content in items:
        width -= minimum
        while stack and width < stack[-1]:
            stack.pop()
        if not stack:
            stack.append(width)
            depth = 0
        elif width == stack[-1]:
            depth = len(stack) - 1
        else:
            stack.append(width)
            depth = len(stack) - 1

        if depth == 0:
            parent_placement_id: str | None = None
            parent_node_id: str | None = None
        else:
            parent_placement_id, parent_node_id = path[depth - 1]

        sibling_index = child_counts.get(parent_placement_id, 0)
        child_counts[parent_placement_id] = sibling_index + 1
        rank = f"{sibling_index:08d}"

        node_id = _new_id()
        placement_id = _new_id()
        nodes.append(
            {
                "id": node_id,
                "text": {"text": content, "marks": []},
                "note": {"text": "", "marks": []},
                "completedAt": None,
                "layoutMode": "list",
            }
        )
        if parent_placement_id is None:
            child_edge_id = None
            kind = "mirror"
        else:
            assert parent_node_id is not None
            edge_id = _new_id()
            child_edge_id = edge_id
            kind = "edge"
            edges.append(
                {
                    "id": edge_id,
                    "parentNodeId": parent_node_id,
                    "childNodeId": node_id,
                    "rank": rank,
                }
            )
        placements.append(
            {
                "id": placement_id,
                "parentPlacementId": parent_placement_id,
                "nodeId": node_id,
                "childEdgeId": child_edge_id,
                "kind": kind,
                "rank": rank,
                "collapsed": False,
            }
        )
        del path[depth:]
        path.append((placement_id, node_id))

    plan = ImportPlan(nodes, edges, placements)
    _validate_plan(plan, root_id)
    return plan


def parse_opml(xml: str, root_id: str = "home") -> ImportPlan:
    """Parse standard or native LoomTree OPML into a validated import plan."""
    if not isinstance(xml, str):
        raise HTTPException(422, "OPML is required")
    if len(xml) > MAX_IMPORT_BYTES or len(xml.encode("utf-8")) > MAX_IMPORT_BYTES:
        raise HTTPException(413, "Import payload exceeds 50 MB limit")
    if XML_DTD_ENTITY_RE.search(xml):
        raise HTTPException(422, "XML DTD and entity declarations are not allowed")
    if ILLEGAL_XML_CHARS_RE.search(xml):
        raise HTTPException(422, "OPML contains illegal XML control characters")
    try:
        root = ElementTree.fromstring(xml)
    except (ElementTree.ParseError, ValueError) as error:
        raise HTTPException(422, "Invalid OPML") from error
    if _local_name(root.tag) != "opml":
        raise HTTPException(422, "Expected OPML document")
    body = next((child for child in root if _local_name(child.tag) == "body"), None)
    if body is None:
        raise HTTPException(422, "Expected OPML body")

    top_outlines = [child for child in body if _local_name(child.tag) == "outline"]
    nodes_by_id: dict[str, dict[str, Any]] = {}
    node_order: list[str] = []
    edges_by_id: dict[str, dict[str, Any]] = {}
    edge_order: list[dict[str, Any]] = []
    edge_by_parent_child: dict[tuple[str, str], str] = {}
    edge_rank_by_parent: dict[tuple[str, str], str] = {}
    placements: list[dict[str, Any]] = []
    placement_ids: set[str] = set()
    placement_ranks: set[tuple[str | None, str]] = set()
    node_conflicts: list[str] = []
    backlink_values: dict[str, str | None] = {}
    backlink_conflicts: list[str] = []
    backlinks_by_source: dict[str, list[dict[str, Any]]] = {}

    # Iterative preorder traversal keeps 10k-deep OPML documents safe from
    # Python's recursion limit.  Each child inherits its parent's IDs.
    stack: list[tuple[ElementTree.Element, str | None, str | None, int]] = []
    for index in range(len(top_outlines) - 1, -1, -1):
        stack.append((top_outlines[index], None, None, index))

    while stack:
        element, parent_placement_id, parent_node_id, sibling_index = stack.pop()
        attrs = element.attrib

        raw_text = attrs.get("text")
        if raw_text is None:
            raw_text = attrs.get("_text", attrs.get("title", ""))
        text = raw_text
        marks = _parse_marks_attr(attrs.get(TEXT_MARKS_ATTR), text, "text marks")

        node_id = attrs.get(NODE_ATTR)
        if node_id is not None:
            if not node_id.strip():
                raise HTTPException(422, "Invalid node ID")
        else:
            node_id = _new_id()

        note_text = attrs.get(NOTE_ATTR)
        if note_text is None:
            note_text = attrs.get("_note", attrs.get("note", ""))
        note_marks = _parse_marks_attr(attrs.get(NOTE_MARKS_ATTR), note_text, "note marks")

        completed_at: str | None = None
        if COMPLETED_ATTR in attrs:
            completed_raw = attrs[COMPLETED_ATTR]
            if completed_raw:
                completed_at = completed_raw
        elif any(
            attrs.get(flag, "").strip().lower() in {"true", "1", "yes"}
            for flag in ("_complete", "complete", "completed")
        ):
            completed_at = _now()

        layout = "list"
        if LAYOUT_ATTR in attrs:
            layout_raw = attrs[LAYOUT_ATTR]
            if layout_raw not in LAYOUT_MODES:
                raise HTTPException(422, "Invalid layout mode")
            layout = layout_raw
        elif any(attrs.get(flag) is not None for flag in ("layoutMode", "_layout", "layout")):
            layout_raw = attrs.get("layoutMode", attrs.get("_layout", attrs.get("layout", ""))).strip().lower()
            mapped = FOREIGN_LAYOUT_ALIASES.get(layout_raw, layout_raw)
            layout = mapped if mapped in LAYOUT_MODES else "list"

        created_at = attrs.get(CREATED_ATTR) or None
        updated_at = attrs.get(UPDATED_ATTR) or None

        collapsed = False
        if COLLAPSED_ATTR in attrs:
            collapsed = _parse_bool(attrs[COLLAPSED_ATTR], "collapsed state")
        else:
            for flag in ("_collapse", "_collapsed", "collapsed", "isCollapsed"):
                if flag in attrs:
                    collapsed = _parse_bool(attrs[flag], "collapsed state", strict=False)
                    break

        node: dict[str, Any] = {
            "id": node_id,
            "text": {"text": text, "marks": marks},
            "note": {"text": note_text, "marks": note_marks},
            "completedAt": completed_at,
            "layoutMode": layout,
        }
        if created_at is not None:
            node["createdAt"] = created_at
        if updated_at is not None:
            node["updatedAt"] = updated_at
        existing_node = nodes_by_id.get(node_id)
        if existing_node is not None:
            if existing_node != node:
                # Finish graph validation first so a crafted cycle still
                # reports the documented 400 rather than a metadata conflict.
                node_conflicts.append(node_id)
        else:
            nodes_by_id[node_id] = node
            node_order.append(node_id)

        raw_backlinks = attrs.get(BACKLINKS_ATTR)
        if node_id in backlink_values:
            if backlink_values[node_id] != raw_backlinks:
                backlink_conflicts.append(node_id)
        else:
            backlink_values[node_id] = raw_backlinks
        if raw_backlinks is not None:
            try:
                parsed_backlinks = json.loads(raw_backlinks)
            except (TypeError, ValueError) as error:
                raise HTTPException(422, "Invalid backlink metadata") from error
            if not isinstance(parsed_backlinks, list):
                raise HTTPException(422, "Invalid backlink metadata")
            backlinks_by_source[node_id] = parsed_backlinks

        placement_id = attrs.get(PLACEMENT_ATTR)
        if placement_id is None:
            placement_id = _new_id()
        elif not placement_id.strip():
            raise HTTPException(422, "Invalid placement ID")
        if placement_id == root_id or placement_id in placement_ids:
            raise HTTPException(422, f"Invalid or duplicate placement ID {placement_id}")
        placement_ids.add(placement_id)

        rank = attrs.get(RANK_ATTR)
        if rank is None:
            rank = f"{sibling_index:08d}"
        elif not rank.strip():
            raise HTTPException(422, "Invalid placement rank")
        rank_key = (parent_placement_id, rank)
        if rank_key in placement_ranks:
            raise HTTPException(422, "Duplicate placement rank")
        placement_ranks.add(rank_key)

        kind_raw = attrs.get(KIND_ATTR)
        edge_id_attr = attrs.get(EDGE_ATTR)
        if kind_raw is not None:
            if kind_raw not in {"edge", "mirror"}:
                raise HTTPException(422, "Invalid placement kind")
            kind = kind_raw
        elif parent_placement_id is None:
            kind = "mirror"
        elif edge_id_attr:
            kind = "edge"
        else:
            # A nested outline without LoomTree metadata is a standard OPML
            # child edge.  Native mirrors under a node carry a kind attribute.
            kind = "edge"

        child_edge_id: str | None = None
        if kind == "mirror":
            if edge_id_attr:
                raise HTTPException(422, "Mirror placement cannot reference a child edge")
        else:
            if parent_placement_id is None or parent_node_id is None:
                raise HTTPException(422, "Top-level placement cannot be an edge")
            if edge_id_attr is not None and not edge_id_attr.strip():
                raise HTTPException(422, "Invalid child edge ID")
            if edge_id_attr:
                edge_id = edge_id_attr
            else:
                edge_id = edge_by_parent_child.get((parent_node_id, node_id)) or _new_id()
            edge_rank = attrs.get(EDGE_RANK_ATTR)
            if edge_rank is None:
                edge_rank = rank
            elif not edge_rank.strip():
                raise HTTPException(422, "Invalid child edge rank")
            edge = {
                "id": edge_id,
                "parentNodeId": parent_node_id,
                "childNodeId": node_id,
                "rank": edge_rank,
            }
            existing_edge = edges_by_id.get(edge_id)
            if existing_edge is not None:
                if existing_edge != edge:
                    raise HTTPException(422, f"Conflicting edge metadata for {edge_id}")
            else:
                if (parent_node_id, node_id) in edge_by_parent_child:
                    raise HTTPException(422, "Duplicate parent and child edge")
                if (parent_node_id, edge_rank) in edge_rank_by_parent:
                    raise HTTPException(422, "Duplicate child edge rank")
                edges_by_id[edge_id] = edge
                edge_order.append(edge)
                edge_by_parent_child[(parent_node_id, node_id)] = edge_id
                edge_rank_by_parent[(parent_node_id, edge_rank)] = edge_id
            child_edge_id = edge_id

        placements.append(
            {
                "id": placement_id,
                "parentPlacementId": parent_placement_id,
                "nodeId": node_id,
                "childEdgeId": child_edge_id,
                "kind": kind,
                "rank": rank,
                "collapsed": collapsed,
            }
        )

        children = [child for child in element if _local_name(child.tag) == "outline"]
        for index in range(len(children) - 1, -1, -1):
            stack.append((children[index], placement_id, node_id, index))

    plan = ImportPlan(
        [nodes_by_id[node_id] for node_id in node_order],
        edge_order,
        placements,
        backlinks_by_source if backlinks_by_source else None,
    )
    _validate_plan(plan, root_id)
    if node_conflicts:
        raise HTTPException(422, f"Conflicting metadata for node {node_conflicts[0]}")
    if backlink_conflicts:
        raise HTTPException(
            422, f"Conflicting backlink metadata for node {backlink_conflicts[0]}"
        )
    return plan


def _valid_rank(value: Any) -> bool:
    return (
        isinstance(value, str)
        and bool(value)
        and all(33 <= ord(char) <= 126 for char in value)
    )


def _validate_plan(plan: ImportPlan, root_id: str) -> None:
    nodes: dict[str, dict[str, Any]] = {}
    for node in plan.nodes:
        node_id = node["id"]
        if not isinstance(node_id, str) or not node_id or node_id in nodes:
            raise HTTPException(422, "Invalid or duplicate node ID")
        text = node["text"]["text"]
        _validate_marks(node["text"]["marks"], text, "text marks")
        note = node["note"]["text"]
        _validate_marks(node["note"]["marks"], note, "note marks")
        if node["layoutMode"] not in LAYOUT_MODES:
            raise HTTPException(422, "Invalid layout mode")
        if node["completedAt"] is not None and not isinstance(node["completedAt"], str):
            raise HTTPException(422, "Invalid completion state")
        try:
            parse_rich_text(node["text"], label="text")
            parse_rich_text(node["note"], label="note")
        except DocumentError as error:
            raise HTTPException(422, str(error)) from error
        nodes[node_id] = node

    edges: dict[str, dict[str, Any]] = {}
    node_adjacency: dict[str, list[str]] = {node_id: [] for node_id in nodes}
    node_indegree: dict[str, int] = {node_id: 0 for node_id in nodes}
    parent_child_pairs: set[tuple[str, str]] = set()
    parent_ranks: set[tuple[str, str]] = set()
    for edge in plan.edges:
        edge_id = edge["id"]
        if not isinstance(edge_id, str) or not edge_id or edge_id in edges:
            raise HTTPException(422, "Invalid or duplicate child edge ID")
        if not _valid_rank(edge["rank"]):
            raise HTTPException(422, "Invalid child edge rank")
        parent_id = edge["parentNodeId"]
        child_id = edge["childNodeId"]
        if parent_id not in nodes or child_id not in nodes:
            raise HTTPException(422, "Child edge references an unknown node")
        if parent_id == child_id:
            raise HTTPException(400, "Import contains a cycle")
        pair = (parent_id, child_id)
        if pair in parent_child_pairs:
            raise HTTPException(422, "Duplicate parent and child edge")
        rank_key = (parent_id, edge["rank"])
        if rank_key in parent_ranks:
            raise HTTPException(422, "Duplicate child edge rank")
        parent_child_pairs.add(pair)
        parent_ranks.add(rank_key)
        edges[edge_id] = edge
        node_adjacency[parent_id].append(child_id)
        node_indegree[child_id] += 1

    # Kahn topological sort detects cycles in the node graph without recursion.
    ready = [node_id for node_id, degree in node_indegree.items() if degree == 0]
    visited = 0
    while ready:
        current = ready.pop()
        visited += 1
        for child_id in node_adjacency[current]:
            node_indegree[child_id] -= 1
            if node_indegree[child_id] == 0:
                ready.append(child_id)
    if visited != len(nodes):
        raise HTTPException(400, "Import contains a cycle")

    placements: dict[str, dict[str, Any]] = {}
    ranking_keys: set[tuple[str | None, str]] = set()
    for placement in plan.placements:
        placement_id = placement["id"]
        if (
            not isinstance(placement_id, str)
            or not placement_id
            or placement_id == root_id
            or placement_id in placements
        ):
            raise HTTPException(422, "Invalid or duplicate placement ID")
        if placement["nodeId"] not in nodes:
            raise HTTPException(422, "Placement references an unknown node")
        if placement["kind"] not in {"edge", "mirror"}:
            raise HTTPException(422, "Invalid placement kind")
        if not _valid_rank(placement["rank"]):
            raise HTTPException(422, "Invalid placement rank")
        rank_key = (placement["parentPlacementId"], placement["rank"])
        if rank_key in ranking_keys:
            raise HTTPException(422, "Duplicate placement rank")
        ranking_keys.add(rank_key)
        placements[placement_id] = placement

    for placement in plan.placements:
        parent_id = placement["parentPlacementId"]
        if parent_id is not None and parent_id not in placements:
            raise HTTPException(422, "Placement references an unknown parent")

    for placement in plan.placements:
        parent_id = placement["parentPlacementId"]
        if parent_id is None:
            if placement["kind"] != "mirror" or placement["childEdgeId"] is not None:
                raise HTTPException(422, "Top-level placement must be a root occurrence")
        else:
            parent = placements[parent_id]
            if placement["kind"] == "edge":
                edge_id = placement["childEdgeId"]
                if not edge_id or edge_id not in edges:
                    raise HTTPException(422, "Edge placement references an unknown child edge")
                edge = edges[edge_id]
                if (
                    parent["nodeId"] != edge["parentNodeId"]
                    or placement["nodeId"] != edge["childNodeId"]
                    or placement["rank"] != edge["rank"]
                ):
                    raise HTTPException(422, "Child edge does not match its placement")
            elif placement["childEdgeId"] is not None:
                raise HTTPException(422, "Mirror placement cannot reference a child edge")

    edges_by_parent: dict[str, list[dict[str, Any]]] = {}
    for edge in plan.edges:
        edges_by_parent.setdefault(edge["parentNodeId"], []).append(edge)
    child_placements: dict[str, list[dict[str, Any]]] = {}
    for placement in plan.placements:
        parent_id = placement["parentPlacementId"]
        if parent_id is not None:
            child_placements.setdefault(parent_id, []).append(placement)
    materialized_edges: set[str] = set()
    for placement in plan.placements:
        expected = {edge["id"] for edge in edges_by_parent.get(placement["nodeId"], [])}
        actual: dict[str, list[dict[str, Any]]] = {}
        for child in child_placements.get(placement["id"], []):
            if child["kind"] == "edge":
                actual.setdefault(child["childEdgeId"], []).append(child)
        if not set(actual) <= expected:
            raise HTTPException(422, "Placement materializes a non-child logical edge")
        if any(len(children) != 1 for children in actual.values()):
            raise HTTPException(422, "Logical child edge is materialized more than once")
        materialized_edges.update(actual)
    if materialized_edges != set(edges):
        raise HTTPException(422, "Logical child edge is not materialized")

    if plan.backlinks is not None:
        seen_backlinks: set[tuple[str, str, int]] = set()
        for source_id, entries in plan.backlinks.items():
            if source_id not in nodes:
                raise HTTPException(422, "Backlink references an unknown source node")
            source_text = nodes[source_id]["text"]["text"]
            for entry in entries:
                if (
                    not isinstance(entry, dict)
                    or set(entry.keys())
                    != {"target_node_id", "start_offset", "end_offset", "display_text"}
                ):
                    raise HTTPException(422, "Invalid backlink metadata")
                target_id = entry["target_node_id"]
                if not isinstance(target_id, str) or target_id not in nodes:
                    raise HTTPException(422, "Backlink references an unknown target node")
                start = entry["start_offset"]
                end = entry["end_offset"]
                if (
                    not isinstance(start, int)
                    or isinstance(start, bool)
                    or not isinstance(end, int)
                    or isinstance(end, bool)
                    or start < 0
                    or end <= start
                ):
                    raise HTTPException(422, "Invalid backlink range")
                if not isinstance(entry["display_text"], str):
                    raise HTTPException(422, "Invalid backlink display text")
                try:
                    validate_cursor(
                        {"placementId": None, "start": start, "end": end},
                        source_text,
                        "backlink range",
                    )
                except DocumentError as error:
                    raise HTTPException(422, str(error)) from error
                key = (source_id, target_id, start)
                if key in seen_backlinks:
                    raise HTTPException(422, "Duplicate backlink")
                seen_backlinks.add(key)

    # Reject placement parent cycles too, although nested OPML cannot create one.
    placement_adjacency: dict[str, list[str]] = {placement_id: [] for placement_id in placements}
    placement_indegree: dict[str, int] = {placement_id: 0 for placement_id in placements}
    for placement in plan.placements:
        parent_id = placement["parentPlacementId"]
        if parent_id is not None:
            placement_adjacency[parent_id].append(placement["id"])
            placement_indegree[placement["id"]] += 1
    ready = [placement_id for placement_id, degree in placement_indegree.items() if degree == 0]
    visited = 0
    while ready:
        current = ready.pop()
        visited += 1
        for child_id in placement_adjacency[current]:
            placement_indegree[child_id] -= 1
            if placement_indegree[child_id] == 0:
                ready.append(child_id)
    if visited != len(placements):
        raise HTTPException(400, "Import contains a placement cycle")


def _children_map(data: dict[str, Any]) -> tuple[dict[str, list[dict[str, Any]]], dict[str, dict[str, Any]]]:
    nodes = {node["id"]: node for node in data.get("nodes", [])}
    children: dict[str, list[dict[str, Any]]] = {}
    for placement in data.get("placements", []):
        parent_id = placement.get("parentPlacementId")
        if parent_id is None:
            continue
        children.setdefault(parent_id, []).append(placement)
    for siblings in children.values():
        siblings.sort(key=lambda placement: (placement.get("rank", ""), placement.get("id", "")))
    return children, nodes


def export_plain(data: dict[str, Any]) -> str:
    """Export the placement hierarchy as two-space indented plain text."""
    children, nodes = _children_map(data)
    root_id = data["rootPlacementId"]
    lines: list[str] = []
    seen: set[str] = set()
    stack = [(placement, 0) for placement in reversed(children.get(root_id, []))]
    while stack:
        placement, depth = stack.pop()
        placement_id = placement.get("id")
        if placement_id in seen:
            continue
        seen.add(placement_id)
        node = nodes.get(placement.get("nodeId"))
        if not node:
            continue
        raw_text = node["text"]["text"].replace("\r\n", "\n").replace("\r", "\n")
        indent = "  " * depth
        if node.get("layoutMode") == "code" and "\n" in raw_text:
            lines.append(indent + "```")
            for code_line in raw_text.split("\n"):
                lines.append(indent + code_line)
            lines.append(indent + "```")
        else:
            text = raw_text.replace("\n", " ")
            lines.append(indent + text)
        for child in reversed(children.get(placement_id, [])):
            stack.append((child, depth + 1))
    return "\n".join(lines) + ("\n" if lines else "")


def export_opml(data: dict[str, Any], backlinks: list[dict[str, Any]] | None = None) -> str:
    """Export native LoomTree OPML with all metadata in outline attributes."""
    children, nodes = _children_map(data)
    edges = {edge["id"]: edge for edge in data.get("edges", [])}
    links_by_source: dict[str, list[dict[str, Any]]] = {}
    for row in backlinks or []:
        links_by_source.setdefault(row["source_node_id"], []).append(
            {
                "target_node_id": row["target_node_id"],
                "start_offset": row["start_offset"],
                "end_offset": row["end_offset"],
                "display_text": row["display_text"],
            }
        )
    root_id = data["rootPlacementId"]
    parts = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<opml version="2.0">',
        "<head><title>OneList</title></head>",
        "<body>",
    ]
    seen: set[str] = set()
    events: list[tuple[str, dict[str, Any] | None]] = [
        ("enter", placement) for placement in reversed(children.get(root_id, []))
    ]
    while events:
        event, placement = events.pop()
        if event == "exit":
            parts.append("</outline>")
            continue
        assert placement is not None
        placement_id = placement.get("id")
        if placement_id in seen:
            continue
        seen.add(placement_id)
        node = nodes.get(placement.get("nodeId"))
        if not node:
            continue
        attrs = (
            _xml_attr("text", node["text"]["text"])
            + _xml_attr(NODE_ATTR, node["id"])
            + _xml_attr(PLACEMENT_ATTR, placement["id"])
            + _xml_attr(RANK_ATTR, placement["rank"])
        )
        edge_id = placement.get("childEdgeId")
        if edge_id:
            attrs += _xml_attr(EDGE_ATTR, edge_id)
            edge = edges.get(edge_id)
            if edge and edge["rank"] != placement["rank"]:
                attrs += _xml_attr(EDGE_RANK_ATTR, edge["rank"])
        else:
            if placement["parentPlacementId"] != root_id:
                attrs += _xml_attr(KIND_ATTR, "mirror")
        if placement.get("collapsed"):
            attrs += _xml_attr(COLLAPSED_ATTR, "true")
        if node.get("completedAt") is not None:
            attrs += _xml_attr(COMPLETED_ATTR, node["completedAt"])
        if node.get("createdAt"):
            attrs += _xml_attr(CREATED_ATTR, node["createdAt"])
        if node.get("updatedAt"):
            attrs += _xml_attr(UPDATED_ATTR, node["updatedAt"])
        if node.get("layoutMode", "list") != "list":
            attrs += _xml_attr(LAYOUT_ATTR, node["layoutMode"])
        marks = node["text"].get("marks", [])
        if marks:
            attrs += _xml_attr(TEXT_MARKS_ATTR, json.dumps(marks, ensure_ascii=False, separators=(",", ":")))
        note = node.get("note") or {"text": "", "marks": []}
        if note.get("text"):
            attrs += _xml_attr(NOTE_ATTR, note["text"])
        note_marks = note.get("marks", [])
        if note_marks:
            attrs += _xml_attr(NOTE_MARKS_ATTR, json.dumps(note_marks, ensure_ascii=False, separators=(",", ":")))
        source_backlinks = links_by_source.get(node["id"])
        if source_backlinks:
            attrs += _xml_attr(
                BACKLINKS_ATTR,
                json.dumps(source_backlinks, ensure_ascii=False, separators=(",", ":")),
            )

        kids = children.get(placement_id, [])
        if kids:
            parts.append("<outline" + attrs + ">")
            events.append(("exit", None))
            for child in reversed(kids):
                events.append(("enter", child))
        else:
            parts.append("<outline" + attrs + "/>")
    parts.extend(["</body>", "</opml>"])
    return "".join(parts)


def _append_ranks(existing_ranks: set[str], count: int) -> list[str]:
    if count <= 0:
        return []
    prefix = (max(existing_ranks) + "z") if existing_ranks else ""
    used = set(existing_ranks)
    result: list[str] = []
    for index in range(count):
        candidate = prefix + sequence_rank(index, count)
        if candidate in used:
            candidate = resolve_rank(used, candidate)
        used.add(candidate)
        result.append(candidate)
    return result


def _remap_colliding_ids(db: Any, plan: ImportPlan, root_id: str) -> ImportPlan:
    existing_nodes = {row["id"] for row in db.execute("SELECT id FROM nodes").fetchall()}
    existing_edges = {row["id"] for row in db.execute("SELECT id FROM child_edges").fetchall()}
    existing_placements = {row["id"] for row in db.execute("SELECT id FROM placements").fetchall()}

    node_map: dict[str, str] = {}
    used_nodes = set(existing_nodes)
    for node in plan.nodes:
        old_id = node["id"]
        if old_id in used_nodes:
            new_id = _new_id()
            while new_id in used_nodes:
                new_id = _new_id()
            node_map[old_id] = new_id
            used_nodes.add(new_id)
        else:
            node_map[old_id] = old_id
            used_nodes.add(old_id)

    edge_map: dict[str, str] = {}
    used_edges = set(existing_edges)
    for edge in plan.edges:
        old_id = edge["id"]
        if old_id in used_edges:
            new_id = _new_id()
            while new_id in used_edges:
                new_id = _new_id()
            edge_map[old_id] = new_id
            used_edges.add(new_id)
        else:
            edge_map[old_id] = old_id
            used_edges.add(old_id)

    placement_map: dict[str, str] = {}
    used_placements = set(existing_placements) | {root_id}
    for placement in plan.placements:
        old_id = placement["id"]
        if old_id in used_placements:
            new_id = _new_id()
            while new_id in used_placements:
                new_id = _new_id()
            placement_map[old_id] = new_id
            used_placements.add(new_id)
        else:
            placement_map[old_id] = old_id
            used_placements.add(old_id)

    def remap_marks(doc: dict[str, Any]) -> dict[str, Any]:
        marks = []
        for mark in doc.get("marks", []):
            if mark.get("kind") == "reference" and mark.get("target") in node_map:
                marks.append({**mark, "target": node_map[mark["target"]]})
            else:
                marks.append(dict(mark))
        return {"text": doc["text"], "marks": marks}

    new_nodes = [
        {
            **node,
            "id": node_map[node["id"]],
            "text": remap_marks(node["text"]),
            "note": remap_marks(node["note"]),
        }
        for node in plan.nodes
    ]
    new_edges = [
        {
            **edge,
            "id": edge_map[edge["id"]],
            "parentNodeId": node_map[edge["parentNodeId"]],
            "childNodeId": node_map[edge["childNodeId"]],
        }
        for edge in plan.edges
    ]
    new_placements = [
        {
            **placement,
            "id": placement_map[placement["id"]],
            "parentPlacementId": (
                placement_map[placement["parentPlacementId"]]
                if placement["parentPlacementId"] is not None
                else None
            ),
            "nodeId": node_map[placement["nodeId"]],
            "childEdgeId": (
                edge_map[placement["childEdgeId"]]
                if placement["childEdgeId"] is not None
                else None
            ),
        }
        for placement in plan.placements
    ]
    new_backlinks: dict[str, list[dict[str, Any]]] | None = None
    if plan.backlinks is not None:
        new_backlinks = {}
        for source_id, entries in plan.backlinks.items():
            mapped_source = node_map.get(source_id, source_id)
            new_backlinks[mapped_source] = [
                {
                    **entry,
                    "target_node_id": node_map.get(entry["target_node_id"], entry["target_node_id"]),
                }
                for entry in entries
            ]
    return ImportPlan(new_nodes, new_edges, new_placements, new_backlinks)


def insert_clean_plan_in_db(
    db: Any,
    plan: ImportPlan,
    *,
    rebuild_backlinks: Callable[[Any, str], None],
    root_id: str,
    timestamp: str | None = None,
) -> None:
    ts = timestamp or _now()
    db.executemany(
        "INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            (
                node["id"],
                json.dumps(node["text"]),
                json.dumps(node["note"]),
                node["completedAt"],
                node["layoutMode"],
                node.get("createdAt") or ts,
                node.get("updatedAt") or ts,
            )
            for node in plan.nodes
        ],
    )
    db.executemany(
        "INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        [
            (
                edge["id"],
                edge["parentNodeId"],
                edge["childNodeId"],
                edge["rank"],
                ts,
                ts,
            )
            for edge in plan.edges
        ],
    )
    db.executemany(
        "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, "
        "is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                placement["id"],
                placement["parentPlacementId"] if placement["parentPlacementId"] is not None else root_id,
                placement["nodeId"],
                placement["childEdgeId"],
                placement["kind"],
                placement["rank"],
                int(bool(placement["collapsed"])),
                ts,
                ts,
            )
            for placement in plan.placements
        ],
    )
    db.execute("DELETE FROM backlinks")
    for node in plan.nodes:
        node_id = node["id"]
        if plan.backlinks is not None and node_id in plan.backlinks:
            db.executemany(
                "INSERT INTO backlinks(source_node_id, target_node_id, start_offset, "
                "end_offset, display_text) VALUES (?, ?, ?, ?, ?)",
                [
                    (
                        node_id,
                        entry["target_node_id"],
                        entry["start_offset"],
                        entry["end_offset"],
                        entry["display_text"],
                    )
                    for entry in plan.backlinks[node_id]
                ],
            )
        else:
            text = node["text"]["text"]
            if "[[" in text or any(
                mark.get("kind") == "reference" for mark in node["text"]["marks"]
            ):
                rebuild_backlinks(db, node_id)


def _execute_import(
    plan: ImportPlan,
    *,
    command_name: str,
    transaction: Callable[[], Any],
    snapshot: Callable[[Any], dict[str, Any]],
    history_payload: Callable[[Any, dict[str, Any]], str],
    rebuild_backlinks: Callable[[Any, str], None],
    root_id: str,
    mode: str = "clean",
    parent_placement_id: str | None = None,
    on_history_written: Callable[[Any], None] | None = None,
) -> dict[str, Any]:
    if mode not in {"clean", "append"}:
        raise HTTPException(422, "Invalid import mode")
    if parent_placement_id is not None and (not isinstance(parent_placement_id, str) or not parent_placement_id.strip()):
        raise HTTPException(422, "Invalid parentPlacementId")
    timestamp = _now()
    with transaction() as db:
        if mode == "clean":
            has_content = (
                db.execute("SELECT 1 FROM nodes LIMIT 1").fetchone()
                or db.execute("SELECT 1 FROM child_edges LIMIT 1").fetchone()
                or db.execute("SELECT 1 FROM placements WHERE kind <> 'root' LIMIT 1").fetchone()
            )
            if has_content:
                raise HTTPException(409, "Import requires a clean workspace")

            insert_clean_plan_in_db(
                db,
                plan,
                rebuild_backlinks=rebuild_backlinks,
                root_id=root_id,
                timestamp=timestamp,
            )

            after_snapshot = snapshot(db)
            snapshot_placements = {placement["id"]: placement for placement in after_snapshot["placements"]}
            ordered_placements = [
                snapshot_placements.pop(placement["id"])
                for placement in plan.placements
                if placement["id"] in snapshot_placements
            ]
            ordered_placements.extend(snapshot_placements.values())
            non_root_placements = [p for p in ordered_placements if p.get("kind") != "root"]
            links = [
                dict(row)
                for row in db.execute(
                    "SELECT source_node_id, target_node_id, start_offset, end_offset, display_text FROM backlinks"
                ).fetchall()
            ]
            forward_delta = {
                "format": "delta",
                "nodes": {"upsert": after_snapshot["nodes"], "delete": []},
                "edges": {"upsert": after_snapshot["edges"], "delete": []},
                "placements": {"upsert": non_root_placements, "delete": []},
                "backlinks": {"deleteSources": [], "delete": [], "insert": links},
                "attachments": {"upsert": [], "delete": []},
                "starredItems": {"upsert": [], "delete": []},
            }
            inverse_delta = {
                "format": "delta",
                "nodes": {"upsert": [], "delete": [node["id"] for node in after_snapshot["nodes"]]},
                "edges": {"upsert": [], "delete": [edge["id"] for edge in after_snapshot["edges"]]},
                "placements": {
                    "upsert": [],
                    "delete": [placement["id"] for placement in reversed(non_root_placements)],
                },
                "backlinks": {"deleteSources": [node["id"] for node in after_snapshot["nodes"]], "delete": [], "insert": []},
                "attachments": {"upsert": [], "delete": []},
                "starredItems": {"upsert": [], "delete": []},
            }
            first_top_level = next(
                (placement["id"] for placement in plan.placements if placement["parentPlacementId"] is None),
                root_id,
            )
            before_cursor = {"placementId": root_id, "start": 0, "end": 0}
            after_cursor = {"placementId": first_top_level, "start": 0, "end": 0}
        else:
            target_parent_id = parent_placement_id or root_id
            target_parent = db.execute(
                "SELECT id, kind, node_id FROM placements WHERE id = ?",
                (target_parent_id,),
            ).fetchone()
            if not target_parent:
                raise HTTPException(400, "Unknown parent placement")

            remapped = _remap_colliding_ids(db, plan, root_id)
            top_indices = [
                idx for idx, p in enumerate(remapped.placements) if p["parentPlacementId"] is None
            ]
            first_top_level = (
                remapped.placements[top_indices[0]]["id"] if top_indices else target_parent_id
            )
            with capture_delta(db) as recorder:
                if remapped.nodes:
                    db.executemany(
                        "INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?)",
                        [
                            (
                                node["id"],
                                json.dumps(node["text"]),
                                json.dumps(node["note"]),
                                node["completedAt"],
                                node["layoutMode"],
                                node.get("createdAt") or timestamp,
                                node.get("updatedAt") or timestamp,
                            )
                            for node in remapped.nodes
                        ],
                    )
                extra_edges: list[dict[str, Any]] = []
                placements_to_insert = [dict(p) for p in remapped.placements]
                if target_parent["kind"] == "root":
                    existing_ranks = {
                        row["rank"]
                        for row in db.execute(
                            "SELECT rank FROM placements WHERE parent_placement_id = ?",
                            (target_parent_id,),
                        ).fetchall()
                    }
                    new_ranks = _append_ranks(existing_ranks, len(top_indices))
                    for rank_val, idx in zip(new_ranks, top_indices):
                        placements_to_insert[idx]["parentPlacementId"] = target_parent_id
                        placements_to_insert[idx]["kind"] = "mirror"
                        placements_to_insert[idx]["childEdgeId"] = None
                        placements_to_insert[idx]["rank"] = rank_val
                else:
                    parent_node_id = target_parent["node_id"]
                    if not parent_node_id:
                        raise HTTPException(400, "Invalid parent placement")
                    existing_ranks = {
                        row["rank"]
                        for row in db.execute(
                            "SELECT rank FROM child_edges WHERE parent_node_id = ?",
                            (parent_node_id,),
                        ).fetchall()
                    }
                    existing_ranks.update(
                        row["rank"]
                        for row in db.execute(
                            "SELECT child.rank FROM placements child "
                            "JOIN placements parent ON parent.id = child.parent_placement_id "
                            "WHERE parent.node_id = ?",
                            (parent_node_id,),
                        ).fetchall()
                    )
                    new_ranks = _append_ranks(existing_ranks, len(top_indices))
                    seen_parent_child: set[str] = set()
                    for rank_val, idx in zip(new_ranks, top_indices):
                        child_node_id = placements_to_insert[idx]["nodeId"]
                        if child_node_id in seen_parent_child:
                            placements_to_insert[idx]["parentPlacementId"] = target_parent_id
                            placements_to_insert[idx]["kind"] = "mirror"
                            placements_to_insert[idx]["childEdgeId"] = None
                            placements_to_insert[idx]["rank"] = rank_val
                        else:
                            seen_parent_child.add(child_node_id)
                            edge_id = _new_id()
                            extra_edges.append(
                                {
                                    "id": edge_id,
                                    "parentNodeId": parent_node_id,
                                    "childNodeId": child_node_id,
                                    "rank": rank_val,
                                }
                            )
                            placements_to_insert[idx]["parentPlacementId"] = target_parent_id
                            placements_to_insert[idx]["kind"] = "edge"
                            placements_to_insert[idx]["childEdgeId"] = edge_id
                            placements_to_insert[idx]["rank"] = rank_val

                all_edges = [*remapped.edges, *extra_edges]
                if all_edges:
                    db.executemany(
                        "INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) "
                        "VALUES (?, ?, ?, ?, ?, ?)",
                        [
                            (
                                edge["id"],
                                edge["parentNodeId"],
                                edge["childNodeId"],
                                edge["rank"],
                                timestamp,
                                timestamp,
                            )
                            for edge in all_edges
                        ],
                    )
                if placements_to_insert:
                    db.executemany(
                        "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, "
                        "is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        [
                            (
                                placement["id"],
                                placement["parentPlacementId"],
                                placement["nodeId"],
                                placement["childEdgeId"],
                                placement["kind"],
                                placement["rank"],
                                int(bool(placement["collapsed"])),
                                timestamp,
                                timestamp,
                            )
                            for placement in placements_to_insert
                        ],
                    )
                if target_parent["kind"] != "root" and target_parent["node_id"]:
                    parent_node_id = target_parent["node_id"]
                    for occ in db.execute(
                        "SELECT id FROM placements WHERE node_id = ? AND id <> ? ORDER BY id",
                        (parent_node_id, target_parent_id),
                    ).fetchall():
                        materialize_children(db, parent_node_id, occ["id"], timestamp)

                for node in remapped.nodes:
                    node_id = node["id"]
                    if remapped.backlinks is not None and node_id in remapped.backlinks:
                        db.executemany(
                            "INSERT OR REPLACE INTO backlinks(source_node_id, target_node_id, start_offset, "
                            "end_offset, display_text) VALUES (?, ?, ?, ?, ?)",
                            [
                                (
                                    node_id,
                                    entry["target_node_id"],
                                    entry["start_offset"],
                                    entry["end_offset"],
                                    entry["display_text"],
                                )
                                for entry in remapped.backlinks[node_id]
                            ],
                        )
                    else:
                        text = node["text"]["text"]
                        if "[[" in text or any(
                            mark.get("kind") == "reference" for mark in node["text"]["marks"]
                        ):
                            rebuild_backlinks(db, node_id)

            forward_delta = recorder.forward
            inverse_delta = recorder.inverse
            after_snapshot = snapshot(db)
            before_cursor = {"placementId": target_parent_id, "start": 0, "end": 0}
            after_cursor = {"placementId": first_top_level, "start": 0, "end": 0}

        last_sequence = db.execute(
            "SELECT applied_sequence FROM history_state WHERE singleton = 1"
        ).fetchone()["applied_sequence"]
        db.execute("DELETE FROM operation_typing WHERE sequence > ?", (last_sequence,))
        db.execute("DELETE FROM operations WHERE sequence > ?", (last_sequence,))
        db.execute(
            "INSERT INTO operations(id, command_name, forward_ops_json, inverse_ops_json, "
            "before_cursor_json, after_cursor_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                _new_id(),
                command_name,
                json.dumps(forward_delta),
                json.dumps(inverse_delta),
                json.dumps(before_cursor),
                json.dumps(after_cursor),
                timestamp,
            ),
        )
        sequence = db.execute("SELECT last_insert_rowid()").fetchone()[0]
        db.execute("UPDATE history_state SET applied_sequence = ? WHERE singleton = 1", (sequence,))
        if on_history_written is not None:
            on_history_written(db)
        return after_snapshot


def import_plain(
    body: dict[str, Any],
    *,
    transaction: Callable[[], Any],
    snapshot: Callable[[Any], dict[str, Any]],
    history_payload: Callable[[Any, dict[str, Any]], str],
    rebuild_backlinks: Callable[[Any, str], None],
    root_id: str = "home",
    on_history_written: Callable[[Any], None] | None = None,
) -> dict[str, Any]:
    if not isinstance(body, dict) or not isinstance(body.get("text"), str):
        raise HTTPException(422, "Plain text is required")
    mode = body.get("mode", "clean")
    parent_placement_id = body.get("parentPlacementId")
    plan = parse_plain(body["text"], root_id)
    return _execute_import(
        plan,
        command_name="importPlain",
        transaction=transaction,
        snapshot=snapshot,
        history_payload=history_payload,
        rebuild_backlinks=rebuild_backlinks,
        root_id=root_id,
        mode=mode,
        parent_placement_id=parent_placement_id,
        on_history_written=on_history_written,
    )


def import_opml(
    body: dict[str, Any],
    *,
    transaction: Callable[[], Any],
    snapshot: Callable[[Any], dict[str, Any]],
    history_payload: Callable[[Any, dict[str, Any]], str],
    rebuild_backlinks: Callable[[Any, str], None],
    root_id: str = "home",
    on_history_written: Callable[[Any], None] | None = None,
) -> dict[str, Any]:
    if not isinstance(body, dict) or not isinstance(body.get("opml"), str):
        raise HTTPException(422, "OPML is required")
    mode = body.get("mode", "clean")
    parent_placement_id = body.get("parentPlacementId")
    plan = parse_opml(body["opml"], root_id)
    return _execute_import(
        plan,
        command_name="importOpml",
        transaction=transaction,
        snapshot=snapshot,
        history_payload=history_payload,
        rebuild_backlinks=rebuild_backlinks,
        root_id=root_id,
        mode=mode,
        parent_placement_id=parent_placement_id,
        on_history_written=on_history_written,
    )
