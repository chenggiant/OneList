"""Logical child-edge and placement graph operations for LoomTree."""

from __future__ import annotations

import json
import math
import re
import shutil
import sqlite3
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable
from uuid import uuid4

from fastapi import HTTPException

from backend.dates import parse_iso_date
from backend.documents import (
    ATOMIC_MARK_KINDS,
    DocumentError,
    parse_rich_text,
    serialize_rich_text,
    utf16_length,
    utf16_offsets,
)

ROOT_ID = "home"
VERSION = 2
LAYOUT_MODES = frozenset({
    "list",
    "numbered",
    "todo",
    "h1",
    "h2",
    "h3",
    "paragraph",
    "quote",
    "divider",
    "code",
    "board",
    "table",
})
RANK_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
RANK_INDEX = {char: idx for idx, char in enumerate(RANK_ALPHABET)}
SEED_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz"
SORT_MODES = frozenset({"az", "za", "date", "incomplete", "created", "updated"})
MIN_COLUMN_WIDTH = 40
MAX_COLUMN_WIDTH = 2400
TEMPLATE_TAG_RE = re.compile(r"(?i)(?:(?<=^)|(?<=\s))#template(?=$|[\s.,;:!?)\]}>])")
TEMPLATE_VAR_RE = re.compile(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}")


def validate_column_width(value: Any) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise HTTPException(400, "Invalid column width")
    if not math.isfinite(value):
        raise HTTPException(400, "Invalid column width")
    rounded = int(round(value))
    if rounded < MIN_COLUMN_WIDTH or rounded > MAX_COLUMN_WIDTH:
        raise HTTPException(400, "Invalid column width")
    return rounded


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id() -> str:
    return uuid4().hex


def validate_rank(rank: Any) -> str:
    if (
        not isinstance(rank, str)
        or not rank
        or any(ord(char) < 33 or ord(char) > 126 for char in rank)
    ):
        raise HTTPException(400, "Invalid rank")
    return rank


def resolve_rank(used: Iterable[str], requested: str) -> str:
    validate_rank(requested)
    used_set = set(used)
    if requested not in used_set:
        return requested
    index = len(used_set)
    while True:
        block, position = divmod(index, len(RANK_ALPHABET))
        candidate = requested + ("z" * block) + RANK_ALPHABET[position]
        if candidate not in used_set:
            return candidate
        index += 1


def _base_encode(value: int, width: int, alphabet: str) -> str:
    if value <= 0:
        return "0" * max(1, width)
    digits: list[str] = []
    base = len(alphabet)
    while value:
        value, remainder = divmod(value, base)
        digits.append(alphabet[remainder])
    return "".join(reversed(digits)).rjust(width, alphabet[0])


def sequence_rank(index: int, count: int) -> str:
    width = max(1, len(_base_encode(max(0, count - 1), 1, SEED_ALPHABET)))
    return "a" + _base_encode(index, width, SEED_ALPHABET)


def _rank_below(upper: str) -> str | None:
    if not upper or any(ch not in RANK_INDEX for ch in upper):
        return None
    first = RANK_INDEX[upper[0]]
    if first > 1:
        return RANK_ALPHABET[first // 2]
    if first == 1:
        return RANK_ALPHABET[0] + RANK_ALPHABET[-1]
    if len(upper) == 1:
        return None
    tail = _rank_below(upper[1:])
    return (RANK_ALPHABET[0] + tail) if tail is not None else None


def _rank_above(lower: str) -> str:
    if not lower or any(ch not in RANK_INDEX for ch in lower):
        return (lower or "a") + "a"
    last = RANK_INDEX[lower[-1]]
    if last < len(RANK_ALPHABET) - 1:
        return lower[:-1] + RANK_ALPHABET[last + 1]
    return lower + "a"


def rank_between(before: str | None, after: str | None) -> str | None:
    """Compute a RANK_ALPHABET string strictly between ``before`` and ``after`` (or None if impossible)."""
    if before is None and after is None:
        return "a"
    if before is None:
        assert after is not None
        return _rank_below(after)
    if after is None:
        return _rank_above(before)
    if not (before < after):
        return None
    if any(ch not in RANK_INDEX for ch in before) or any(ch not in RANK_INDEX for ch in after):
        return None
    common = 0
    while common < len(before) and common < len(after) and before[common] == after[common]:
        common += 1
    prefix = before[:common]
    lower_tail = before[common:]
    upper_tail = after[common:]
    if not lower_tail:
        below_tail = _rank_below(upper_tail)
        return (before + below_tail) if below_tail is not None else None
    left = RANK_INDEX[lower_tail[0]]
    right = RANK_INDEX[upper_tail[0]]
    if right - left > 1:
        return prefix + RANK_ALPHABET[(left + right) // 2]
    candidate = before + "a"
    if before < candidate < after:
        return candidate
    return None


def ensure_node(
    db: sqlite3.Connection,
    node_id: str | None = None,
    text: str = "",
    created_at: str | None = None,
    updated_at: str | None = None,
    layout_mode: str = "list",
) -> str:
    node_id = node_id or new_id()
    if not db.execute("SELECT 1 FROM nodes WHERE id = ?", (node_id,)).fetchone():
        timestamp = now()
        text_doc = json.dumps({"text": text if isinstance(text, str) else "", "marks": []})
        empty_doc = json.dumps({"text": "", "marks": []})
        mode = layout_mode if layout_mode in LAYOUT_MODES else "list"
        db.execute(
            "INSERT INTO nodes(id, text_json, note_json, layout_mode, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (node_id, text_doc, empty_doc, mode, created_at or timestamp, updated_at or timestamp),
        )
    return node_id


def get_placement(db: sqlite3.Connection, placement_id: str) -> sqlite3.Row:
    row = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
    if not row:
        raise HTTPException(400, "Unknown placement")
    return row


def get_child_edge(db: sqlite3.Connection, edge_id: str) -> sqlite3.Row:
    row = db.execute("SELECT * FROM child_edges WHERE id = ?", (edge_id,)).fetchone()
    if not row:
        raise HTTPException(400, "Unknown child edge")
    return row


def logical_descendants(db: sqlite3.Connection, start_node_id: str) -> set[str]:
    result: set[str] = set()
    stack = [start_node_id]
    while stack:
        current = stack.pop()
        for row in db.execute(
            "SELECT child_node_id FROM child_edges WHERE parent_node_id = ?", (current,)
        ).fetchall():
            child = row["child_node_id"]
            if child not in result and child != start_node_id:
                result.add(child)
                stack.append(child)
    return result


def descendants(db: sqlite3.Connection, start_node_id: str) -> set[str]:
    return {start_node_id} | logical_descendants(db, start_node_id)


def placement_descendants(db: sqlite3.Connection, placement_id: str) -> set[str]:
    result: set[str] = set()
    stack = [placement_id]
    while stack:
        current = stack.pop()
        rows = db.execute(
            "SELECT id FROM placements WHERE parent_placement_id = ?", (current,)
        ).fetchall()
        for row in rows:
            child = row["id"]
            if child not in result:
                result.add(child)
                stack.append(child)
    return result


def ancestor_node_ids(db: sqlite3.Connection, placement_id: str) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    current_id: str | None = placement_id
    while current_id is not None:
        if current_id in seen:
            raise HTTPException(400, "Invalid placement ancestry")
        seen.add(current_id)
        row = db.execute(
            "SELECT parent_placement_id, node_id FROM placements WHERE id = ?", (current_id,)
        ).fetchone()
        if not row:
            raise HTTPException(400, "Invalid placement ancestry")
        if row["node_id"] is not None:
            result.append(row["node_id"])
        current_id = row["parent_placement_id"]
    return result


def assert_can_attach(
    db: sqlite3.Connection,
    node_id: str | None,
    parent_placement_id: str,
    moving_placement_id: str | None = None,
) -> None:
    if not node_id or not db.execute("SELECT 1 FROM nodes WHERE id = ?", (node_id,)).fetchone():
        raise HTTPException(400, "Unknown node")
    parent = get_placement(db, parent_placement_id)
    if moving_placement_id is not None:
        moving = get_placement(db, moving_placement_id)
        if moving_placement_id == ROOT_ID or moving["kind"] == "root":
            raise HTTPException(400, "Cannot move root placement")
        if parent_placement_id == moving_placement_id or parent_placement_id in placement_descendants(
            db, moving_placement_id
        ):
            raise HTTPException(400, "Cannot move a placement below itself or its descendant")
    closure = {node_id} | logical_descendants(db, node_id)
    for ancestor_node in ancestor_node_ids(db, parent["id"]):
        if ancestor_node in closure:
            raise HTTPException(400, "Cannot place a node below itself or its descendant")


def _resolve_placement_rank(
    db: sqlite3.Connection,
    parent_placement_id: str,
    requested: str,
    exclude_ids: Iterable[str] = (),
) -> str:
    validate_rank(requested)
    excluded = set(exclude_ids)
    used = {
        row["rank"]
        for row in db.execute(
            "SELECT id, rank FROM placements WHERE parent_placement_id = ?",
            (parent_placement_id,),
        ).fetchall()
        if row["id"] not in excluded
    }
    return resolve_rank(used, requested)


def _resolve_edge_rank(
    db: sqlite3.Connection,
    parent_node_id: str,
    requested: str,
    exclude_edge_id: str | None = None,
) -> str:
    validate_rank(requested)
    used: set[str] = set()
    for row in db.execute(
        "SELECT id, rank FROM child_edges WHERE parent_node_id = ?", (parent_node_id,)
    ).fetchall():
        if row["id"] != exclude_edge_id:
            used.add(row["rank"])
    for row in db.execute(
        "SELECT child.rank, child.child_edge_id FROM placements child "
        "JOIN placements parent ON parent.id = child.parent_placement_id "
        "WHERE parent.node_id = ?",
        (parent_node_id,),
    ).fetchall():
        if exclude_edge_id is not None and row["child_edge_id"] == exclude_edge_id:
            continue
        used.add(row["rank"])
    return resolve_rank(used, requested)


def next_rank(db: sqlite3.Connection, parent_id: str, requested: str) -> str:
    return _resolve_placement_rank(db, parent_id, requested)


def materialize_children(
    db: sqlite3.Connection,
    node_id: str,
    parent_placement_id: str,
    timestamp: str | None = None,
) -> None:
    ts = timestamp or now()
    stack = [(node_id, parent_placement_id)]
    seen: set[tuple[str, str]] = set()
    while stack:
        current_node, current_placement = stack.pop()
        key = (current_node, current_placement)
        if key in seen:
            continue
        seen.add(key)
        edges = db.execute(
            "SELECT * FROM child_edges WHERE parent_node_id = ? "
            "ORDER BY rank COLLATE BINARY, id",
            (current_node,),
        ).fetchall()
        for edge in edges:
            existing = db.execute(
                "SELECT id FROM placements WHERE parent_placement_id = ? AND child_edge_id = ?",
                (current_placement, edge["id"]),
            ).fetchone()
            if existing:
                child_placement_id = existing["id"]
            else:
                child_placement_id = new_id()
                db.execute(
                    "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, "
                    "kind, rank, is_collapsed, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, 'edge', ?, 0, ?, ?)",
                    (
                        child_placement_id,
                        current_placement,
                        edge["child_node_id"],
                        edge["id"],
                        edge["rank"],
                        ts,
                        ts,
                    ),
                )
            stack.append((edge["child_node_id"], child_placement_id))


def materialize_all(
    db: sqlite3.Connection,
    collapse_for_edge: dict[str, bool] | None = None,
) -> dict[str, int]:
    ts = now()
    edge_cache: dict[str, list[sqlite3.Row]] = {}

    def edges_for(node_id: str) -> list[sqlite3.Row]:
        if node_id not in edge_cache:
            edge_cache[node_id] = db.execute(
                "SELECT * FROM child_edges WHERE parent_node_id = ? "
                "ORDER BY rank COLLATE BINARY, id",
                (node_id,),
            ).fetchall()
        return edge_cache[node_id]

    queue = deque(
        (row["node_id"], row["id"])
        for row in db.execute(
            "SELECT id, node_id FROM placements WHERE node_id IS NOT NULL ORDER BY id"
        ).fetchall()
    )
    processed: set[tuple[str, str]] = set()
    counts: dict[str, int] = {}
    while queue:
        node_id, placement_id = queue.popleft()
        key = (node_id, placement_id)
        if key in processed:
            continue
        processed.add(key)
        for edge in edges_for(node_id):
            existing = db.execute(
                "SELECT id FROM placements WHERE parent_placement_id = ? AND child_edge_id = ?",
                (placement_id, edge["id"]),
            ).fetchone()
            if existing:
                child_placement_id = existing["id"]
            else:
                child_placement_id = new_id()
                collapsed = False
                if collapse_for_edge and edge["id"] in collapse_for_edge:
                    collapsed = collapse_for_edge.pop(edge["id"])
                db.execute(
                    "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, "
                    "kind, rank, is_collapsed, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, 'edge', ?, ?, ?, ?)",
                    (
                        child_placement_id,
                        placement_id,
                        edge["child_node_id"],
                        edge["id"],
                        edge["rank"],
                        int(bool(collapsed)),
                        ts,
                        ts,
                    ),
                )
            counts[edge["id"]] = counts.get(edge["id"], 0) + 1
            queue.append((edge["child_node_id"], child_placement_id))
    return counts


def _insert_edge_placements(
    db: sqlite3.Connection,
    parent_node_id: str,
    child_node_id: str,
    edge_id: str,
    edge_rank: str,
    designated_parent_placement_id: str | None = None,
    designated_placement_id: str | None = None,
    collapsed: bool = False,
) -> str | None:
    ts = now()
    occurrences = [
        row["id"]
        for row in db.execute(
            "SELECT id FROM placements WHERE node_id = ? ORDER BY id", (parent_node_id,)
        ).fetchall()
    ]
    selected: str | None = None
    for occurrence in occurrences:
        is_designated = occurrence == designated_parent_placement_id
        placement_id = (
            designated_placement_id if is_designated and designated_placement_id else new_id()
        )
        db.execute(
            "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, "
            "kind, rank, is_collapsed, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, 'edge', ?, ?, ?, ?)",
            (
                placement_id,
                occurrence,
                child_node_id,
                edge_id,
                edge_rank,
                int(bool(collapsed)) if is_designated else 0,
                ts,
                ts,
            ),
        )
        materialize_children(db, child_node_id, placement_id, ts)
        if is_designated:
            selected = placement_id
    if designated_parent_placement_id is not None and selected is None:
        raise HTTPException(400, "Unknown parent placement")
    return selected


def create_node_occurrence(
    db: sqlite3.Connection,
    node_id: str,
    parent_placement_id: str,
    requested_rank: str,
    placement_id: str | None = None,
    collapsed: bool = False,
) -> str:
    validate_rank(requested_rank)
    if placement_id is not None and db.execute(
        "SELECT 1 FROM placements WHERE id = ?", (placement_id,)
    ).fetchone():
        raise HTTPException(400, "Placement already exists")
    parent = get_placement(db, parent_placement_id)
    if parent["kind"] == "root":
        rank = _resolve_placement_rank(db, parent_placement_id, requested_rank)
        new_placement_id = placement_id or new_id()
        ts = now()
        db.execute(
            "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, "
            "kind, rank, is_collapsed, created_at, updated_at) "
            "VALUES (?, ?, ?, NULL, 'mirror', ?, ?, ?, ?)",
            (
                new_placement_id,
                parent_placement_id,
                node_id,
                rank,
                int(bool(collapsed)),
                ts,
                ts,
            ),
        )
        materialize_children(db, node_id, new_placement_id, ts)
        return new_placement_id
    parent_node_id = parent["node_id"]
    if parent_node_id is None:
        raise HTTPException(400, "Invalid parent placement")
    assert_can_attach(db, node_id, parent_placement_id)
    if db.execute(
        "SELECT 1 FROM child_edges WHERE parent_node_id = ? AND child_node_id = ?",
        (parent_node_id, node_id),
    ).fetchone():
        raise HTTPException(400, "Node is already a child of that parent")
    edge_rank = _resolve_edge_rank(db, parent_node_id, requested_rank)
    edge_id = new_id()
    ts = now()
    db.execute(
        "INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (edge_id, parent_node_id, node_id, edge_rank, ts, ts),
    )
    selected = _insert_edge_placements(
        db,
        parent_node_id,
        node_id,
        edge_id,
        edge_rank,
        designated_parent_placement_id=parent_placement_id,
        designated_placement_id=placement_id,
        collapsed=collapsed,
    )
    if selected is None:
        raise HTTPException(400, "Unknown parent placement")
    return selected


def create_mirror(
    db: sqlite3.Connection,
    node_id: str,
    parent_placement_id: str,
    requested_rank: str,
    collapsed: bool = False,
    placement_id: str | None = None,
) -> str:
    validate_rank(requested_rank)
    if placement_id is not None and db.execute(
        "SELECT 1 FROM placements WHERE id = ?", (placement_id,)
    ).fetchone():
        raise HTTPException(400, "Placement already exists")
    assert_can_attach(db, node_id, parent_placement_id)
    rank = _resolve_placement_rank(db, parent_placement_id, requested_rank)
    new_placement_id = placement_id or new_id()
    ts = now()
    db.execute(
        "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, "
        "kind, rank, is_collapsed, created_at, updated_at) "
        "VALUES (?, ?, ?, NULL, 'mirror', ?, ?, ?, ?)",
        (new_placement_id, parent_placement_id, node_id, rank, int(bool(collapsed)), ts, ts),
    )
    materialize_children(db, node_id, new_placement_id, ts)
    return new_placement_id


def insert_placement(
    db: sqlite3.Connection,
    node_id: str,
    parent_id: str,
    rank: str,
    edge_id: str | None = None,
    kind: str = "mirror",
    collapsed: bool = False,
    placement_id: str | None = None,
) -> str:
    if edge_id is not None or kind == "edge":
        raise HTTPException(400, "Use create_node_occurrence for logical child edges")
    return create_node_occurrence(
        db,
        node_id,
        parent_id,
        rank,
        placement_id=placement_id,
        collapsed=collapsed,
    )


def create_edge(db: sqlite3.Connection, parent_node_id: str, child_node_id: str, rank: str) -> str:
    if parent_node_id == child_node_id or child_node_id in logical_descendants(db, parent_node_id):
        raise HTTPException(400, "Cannot attach a node below its own descendant")
    occurrences = db.execute(
        "SELECT id FROM placements WHERE node_id = ? ORDER BY id LIMIT 1", (parent_node_id,)
    ).fetchone()
    if not occurrences:
        raise HTTPException(400, "Parent node has no placement")
    assert_can_attach(db, child_node_id, occurrences["id"])
    if db.execute(
        "SELECT 1 FROM child_edges WHERE parent_node_id = ? AND child_node_id = ?",
        (parent_node_id, child_node_id),
    ).fetchone():
        raise HTTPException(400, "Node is already a child of that parent")
    edge_rank = _resolve_edge_rank(db, parent_node_id, rank)
    edge_id = new_id()
    ts = now()
    db.execute(
        "INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (edge_id, parent_node_id, child_node_id, edge_rank, ts, ts),
    )
    _insert_edge_placements(db, parent_node_id, child_node_id, edge_id, edge_rank)
    return edge_id


def seed_tree(db: sqlite3.Connection, items: list[Any]) -> dict[str, dict[str, str]]:
    placement_ids: dict[str, str] = {}
    node_ids: dict[str, str] = {}
    seen: set[str] = set()
    timestamp = now()
    root_used = {
        row["rank"]
        for row in db.execute(
            "SELECT rank FROM placements WHERE parent_placement_id = ?", (ROOT_ID,)
        ).fetchall()
    }

    def field(item: Any, name: str, default: Any = None) -> Any:
        if isinstance(item, dict):
            return item.get(name, default)
        return getattr(item, name, default)

    def build_tasks(
        siblings: list[Any],
        parent_placement_id: str,
        parent_node_id: str | None,
        is_root: bool,
    ) -> list[tuple[Any, str, str | None, str, str]]:
        tasks = []
        count = len(siblings)
        for index, item in enumerate(siblings):
            key = field(item, "key")
            if not isinstance(key, str) or key in seen:
                raise HTTPException(422, "Duplicate seed key")
            seen.add(key)
            rank = sequence_rank(index, count)
            if is_root:
                if rank in root_used:
                    rank = resolve_rank(root_used, rank)
                root_used.add(rank)
            tasks.append((item, parent_placement_id, parent_node_id, rank, key))
        return tasks

    stack = list(reversed(build_tasks(items, ROOT_ID, None, True)))
    while stack:
        item, parent_placement_id, parent_node_id, rank, key = stack.pop()
        node_id = f"n_{key}_{new_id()[:8]}"
        while db.execute("SELECT 1 FROM nodes WHERE id = ?", (node_id,)).fetchone():
            node_id = f"n_{key}_{new_id()[:8]}"
        ensure_node(db, node_id, text=field(item, "text", "") or "")
        collapsed = bool(field(item, "collapsed", False))
        placement_id = new_id()
        if parent_node_id is None:
            db.execute(
                "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, "
                "kind, rank, is_collapsed, created_at, updated_at) "
                "VALUES (?, ?, ?, NULL, 'mirror', ?, ?, ?, ?)",
                (
                    placement_id,
                    parent_placement_id,
                    node_id,
                    rank,
                    int(collapsed),
                    timestamp,
                    timestamp,
                ),
            )
        else:
            edge_id = new_id()
            db.execute(
                "INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, "
                "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (edge_id, parent_node_id, node_id, rank, timestamp, timestamp),
            )
            db.execute(
                "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, "
                "kind, rank, is_collapsed, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, 'edge', ?, ?, ?, ?)",
                (
                    placement_id,
                    parent_placement_id,
                    node_id,
                    edge_id,
                    rank,
                    int(collapsed),
                    timestamp,
                    timestamp,
                ),
            )
        placement_ids[key] = placement_id
        node_ids[key] = node_id
        children = field(item, "children", []) or []
        if children:
            stack.extend(reversed(build_tasks(children, placement_id, node_id, False)))
    return {"placementIds": placement_ids, "nodeIds": node_ids}


def move_placement(
    db: sqlite3.Connection,
    placement_id: str,
    parent_placement_id: str,
    requested_rank: str,
) -> str:
    validate_rank(requested_rank)
    moving = get_placement(db, placement_id)
    if placement_id == ROOT_ID or moving["kind"] == "root":
        raise HTTPException(400, "Cannot move root placement")
    target = get_placement(db, parent_placement_id)
    assert_can_attach(db, moving["node_id"], parent_placement_id, moving_placement_id=placement_id)
    ts = now()

    if moving["kind"] == "edge" and moving["child_edge_id"]:
        edge_id = moving["child_edge_id"]
        edge = get_child_edge(db, edge_id)
        old_parent_node = edge["parent_node_id"]
        moved_node = edge["child_node_id"]

        if target["kind"] == "root":
            new_rank = _resolve_placement_rank(
                db, ROOT_ID, requested_rank, exclude_ids={placement_id}
            )
            db.execute(
                "UPDATE placements SET parent_placement_id = ?, rank = ?, kind = 'mirror', "
                "child_edge_id = NULL, updated_at = ? WHERE id = ?",
                (ROOT_ID, new_rank, ts, placement_id),
            )
            _delete_edges_explicit(db, [edge_id])
            return placement_id

        target_node = target["node_id"]
        if target_node is None:
            raise HTTPException(400, "Invalid destination placement")
        if old_parent_node == target_node:
            new_rank = _resolve_edge_rank(
                db, old_parent_node, requested_rank, exclude_edge_id=edge_id
            )
            db.execute(
                "UPDATE child_edges SET rank = ?, updated_at = ? WHERE id = ?",
                (new_rank, ts, edge_id),
            )
            db.execute(
                "UPDATE placements SET rank = ?, updated_at = ? WHERE child_edge_id = ?",
                (new_rank, ts, edge_id),
            )
            return placement_id

        duplicate = db.execute(
            "SELECT id FROM child_edges WHERE parent_node_id = ? AND child_node_id = ?",
            (target_node, moved_node),
        ).fetchone()
        if duplicate and duplicate["id"] != edge_id:
            raise HTTPException(400, "Node is already a child of that parent")
        other_placements = db.execute(
            "SELECT id FROM placements WHERE child_edge_id = ? AND id <> ?",
            (edge_id, placement_id),
        ).fetchall()
        if other_placements:
            _delete_placements_explicit(db, [other["id"] for other in other_placements])
        new_rank = _resolve_edge_rank(db, target_node, requested_rank, exclude_edge_id=edge_id)
        db.execute(
            "UPDATE child_edges SET parent_node_id = ?, rank = ?, updated_at = ? WHERE id = ?",
            (target_node, new_rank, ts, edge_id),
        )
        db.execute(
            "UPDATE placements SET parent_placement_id = ?, node_id = ?, rank = ?, updated_at = ? "
            "WHERE id = ?",
            (parent_placement_id, moved_node, new_rank, ts, placement_id),
        )
        occurrences = db.execute(
            "SELECT id FROM placements WHERE node_id = ? ORDER BY id", (target_node,)
        ).fetchall()
        for occurrence in occurrences:
            if occurrence["id"] == parent_placement_id:
                continue
            new_pid = new_id()
            db.execute(
                "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, "
                "kind, rank, is_collapsed, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, 'edge', ?, 0, ?, ?)",
                (
                    new_pid,
                    occurrence["id"],
                    moved_node,
                    edge_id,
                    new_rank,
                    ts,
                    ts,
                ),
            )
            materialize_children(db, moved_node, new_pid, ts)
        materialize_children(db, moved_node, placement_id, ts)
        return placement_id

    # Mirror/top-level placement without a logical child edge.
    if target["kind"] == "root":
        new_rank = _resolve_placement_rank(
            db, ROOT_ID, requested_rank, exclude_ids={placement_id}
        )
        db.execute(
            "UPDATE placements SET parent_placement_id = ?, rank = ?, kind = 'mirror', "
            "child_edge_id = NULL, updated_at = ? WHERE id = ?",
            (ROOT_ID, new_rank, ts, placement_id),
        )
        return placement_id

    target_node = target["node_id"]
    if target_node is None:
        raise HTTPException(400, "Invalid destination placement")
    current_parent = db.execute(
        "SELECT node_id FROM placements WHERE id = ?", (moving["parent_placement_id"],)
    ).fetchone()
    if current_parent and current_parent["node_id"] == target_node:
        new_rank = _resolve_placement_rank(
            db, parent_placement_id, requested_rank, exclude_ids={placement_id}
        )
        db.execute(
            "UPDATE placements SET parent_placement_id = ?, rank = ?, updated_at = ? WHERE id = ?",
            (parent_placement_id, new_rank, ts, placement_id),
        )
        return placement_id

    if db.execute(
        "SELECT 1 FROM child_edges WHERE parent_node_id = ? AND child_node_id = ?",
        (target_node, moving["node_id"]),
    ).fetchone():
        raise HTTPException(400, "Node is already a child of that parent")
    edge_rank = _resolve_edge_rank(db, target_node, requested_rank)
    edge_id = new_id()
    db.execute(
        "INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (edge_id, target_node, moving["node_id"], edge_rank, ts, ts),
    )
    db.execute(
        "UPDATE placements SET parent_placement_id = ?, child_edge_id = ?, kind = 'edge', "
        "rank = ?, updated_at = ? WHERE id = ?",
        (parent_placement_id, edge_id, edge_rank, ts, placement_id),
    )
    materialize_children(db, moving["node_id"], placement_id, ts)
    occurrences = db.execute(
        "SELECT id FROM placements WHERE node_id = ? ORDER BY id", (target_node,)
    ).fetchall()
    for occurrence in occurrences:
        if occurrence["id"] == parent_placement_id:
            continue
        new_pid = new_id()
        db.execute(
            "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, "
            "kind, rank, is_collapsed, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, 'edge', ?, 0, ?, ?)",
            (
                new_pid,
                occurrence["id"],
                moving["node_id"],
                edge_id,
                edge_rank,
                ts,
                ts,
            ),
        )
        materialize_children(db, moving["node_id"], new_pid, ts)
    return placement_id


def _clone_safe_filename(raw: str) -> str:
    name = Path(raw or "").name.strip()
    name = re.sub(r"[\x00-\x1f\x7f<>:\"/\\|?*]+", "_", name)
    name = name[:180].strip()
    if name in {"", ".", ".."}:
        return "attachment.bin"
    return name


def clone_node_subtree(
    db: sqlite3.Connection,
    root_node_id: str,
    *,
    uploads_dir: Path | None = None,
) -> tuple[str, dict[str, str], dict[str, str]]:
    source = db.execute("SELECT * FROM nodes WHERE id = ?", (root_node_id,)).fetchone()
    if not source:
        raise HTTPException(400, "Unknown node")
    timestamp = now()
    node_map: dict[str, str] = {}
    edge_map: dict[str, str] = {}

    def clone_node(old_id: str) -> str:
        if old_id in node_map:
            return node_map[old_id]
        row = db.execute("SELECT * FROM nodes WHERE id = ?", (old_id,)).fetchone()
        if not row:
            raise HTTPException(400, "Unknown node")
        cloned_id = new_id()
        db.execute(
            "INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, column_width, "
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                cloned_id,
                row["text_json"],
                row["note_json"],
                row["completed_at"],
                row["layout_mode"],
                row["column_width"],
                timestamp,
                timestamp,
            ),
        )
        node_map[old_id] = cloned_id
        return cloned_id

    root_clone = clone_node(root_node_id)
    stack = [root_node_id]
    processed: set[str] = set()
    while stack:
        old_id = stack.pop()
        if old_id in processed:
            continue
        processed.add(old_id)
        cloned_parent = node_map[old_id]
        edges = db.execute(
            "SELECT * FROM child_edges WHERE parent_node_id = ? "
            "ORDER BY rank COLLATE BINARY, id",
            (old_id,),
        ).fetchall()
        for edge in edges:
            child_clone = clone_node(edge["child_node_id"])
            cloned_edge_id = new_id()
            db.execute(
                "INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, "
                "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (
                    cloned_edge_id,
                    cloned_parent,
                    child_clone,
                    edge["rank"],
                    timestamp,
                    timestamp,
                ),
            )
            edge_map[edge["id"]] = cloned_edge_id
            if edge["child_node_id"] not in processed:
                stack.append(edge["child_node_id"])

    # Clone attachments (metadata + disk files) for every cloned node in the subtree.
    has_attachments_table = db.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'attachments'"
    ).fetchone()
    if has_attachments_table:
        uploads_root = uploads_dir.resolve() if uploads_dir is not None else None
        for old_id, cloned_id in node_map.items():
            att_rows = db.execute(
                "SELECT * FROM attachments WHERE node_id = ? ORDER BY created_at, id",
                (old_id,),
            ).fetchall()
            for att in att_rows:
                new_att_id = new_id()
                safe_name = _clone_safe_filename(att["filename"])
                new_storage_name = f"{new_att_id}_{safe_name}"
                if uploads_root is not None:
                    src_path = (uploads_root / att["storage_name"]).resolve()
                    dst_path = (uploads_root / new_storage_name).resolve()
                    if (
                        src_path.is_relative_to(uploads_root)
                        and dst_path.is_relative_to(uploads_root)
                        and src_path.is_file()
                    ):
                        uploads_root.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(src_path, dst_path)
                db.execute(
                    "INSERT INTO attachments(id, node_id, filename, mime_type, size_bytes, "
                    "storage_name, display_width, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        new_att_id,
                        cloned_id,
                        att["filename"],
                        att["mime_type"],
                        att["size_bytes"],
                        new_storage_name,
                        att["display_width"],
                        timestamp,
                    ),
                )

    return root_clone, node_map, edge_map


def _remap_reference_marks(document: dict[str, Any], node_map: dict[str, str]) -> bool:
    changed = False
    marks = document.get("marks")
    if not isinstance(marks, list):
        return False
    for mark in marks:
        if not isinstance(mark, dict) or mark.get("kind") != "reference":
            continue
        target = mark.get("target")
        if isinstance(target, str) and target in node_map:
            replacement = node_map[target]
            if replacement != target:
                mark["target"] = replacement
                changed = True
    return changed


def _remap_node_references(
    db: sqlite3.Connection, node_map: dict[str, str], timestamp: str
) -> None:
    for new_id in node_map.values():
        row = db.execute(
            "SELECT text_json, note_json FROM nodes WHERE id = ?", (new_id,)
        ).fetchone()
        if not row:
            continue
        for column in ("text_json", "note_json"):
            document = json.loads(row[column])
            if not _remap_reference_marks(document, node_map):
                continue
            payload = json.dumps(
                document, ensure_ascii=False, sort_keys=True, separators=(",", ":")
            )
            db.execute(
                f"UPDATE nodes SET {column} = ?, updated_at = ? WHERE id = ?",
                (payload, timestamp, new_id),
            )


def _remap_detached_subtree(
    db: sqlite3.Connection,
    root_placement_id: str,
    node_map: dict[str, str],
    edge_map: dict[str, str],
    timestamp: str,
) -> None:
    stack = [root_placement_id]
    seen: set[str] = set()
    while stack:
        placement_id = stack.pop()
        if placement_id in seen:
            continue
        seen.add(placement_id)
        children = db.execute(
            "SELECT id, node_id, child_edge_id, kind FROM placements "
            "WHERE parent_placement_id = ?",
            (placement_id,),
        ).fetchall()
        for child in children:
            if child["kind"] == "edge":
                old_edge_id = child["child_edge_id"]
                if old_edge_id in edge_map:
                    new_edge_id = edge_map[old_edge_id]
                    edge_row = db.execute(
                        "SELECT child_node_id FROM child_edges WHERE id = ?",
                        (new_edge_id,),
                    ).fetchone()
                    if edge_row:
                        db.execute(
                            "UPDATE placements SET child_edge_id = ?, node_id = ?, "
                            "updated_at = ? WHERE id = ?",
                            (new_edge_id, edge_row["child_node_id"], timestamp, child["id"]),
                        )
            else:
                old_node_id = child["node_id"]
                if old_node_id in node_map:
                    db.execute(
                        "UPDATE placements SET node_id = ?, updated_at = ? WHERE id = ?",
                        (node_map[old_node_id], timestamp, child["id"]),
                    )
            stack.append(child["id"])


def detach_placement(
    db: sqlite3.Connection,
    placement_id: str,
    changed_nodes: set[str] | None = None,
    *,
    uploads_dir: Path | None = None,
) -> str:
    row = get_placement(db, placement_id)
    if placement_id == ROOT_ID or row["kind"] == "root":
        raise HTTPException(400, "Cannot detach root placement")
    old_node_id = row["node_id"]
    if not old_node_id:
        raise HTTPException(400, "Placement has no node")
    clone_root, node_map, edge_map = clone_node_subtree(
        db, old_node_id, uploads_dir=uploads_dir
    )
    timestamp = now()
    _remap_node_references(db, node_map, timestamp)
    if row["kind"] == "mirror" or row["kind"] == "edge":
        if row["kind"] == "edge" and not row["child_edge_id"]:
            raise HTTPException(400, "Cannot detach this placement")
        db.execute(
            "UPDATE placements SET node_id = ?, kind = 'mirror', child_edge_id = NULL, "
            "updated_at = ? WHERE id = ?",
            (clone_root, timestamp, placement_id),
        )
        _remap_detached_subtree(db, placement_id, node_map, edge_map, timestamp)
    else:
        raise HTTPException(400, "Cannot detach this placement")
    candidate_nodes = set(node_map.keys())
    candidate_edges = set(edge_map.keys())
    if row["child_edge_id"]:
        candidate_edges.add(row["child_edge_id"])
    cleanup_unreachable(
        db,
        candidate_nodes=candidate_nodes,
        candidate_edges=candidate_edges,
    )
    if changed_nodes is not None:
        changed_nodes.update(node_map.values())
    return placement_id


def _copy_descendant_collapsed_states(
    db: sqlite3.Connection,
    source_root_placement_id: str,
    cloned_root_placement_id: str,
    edge_map: dict[str, str],
    timestamp: str,
) -> None:
    if not edge_map:
        return
    collapsed_new_edges: set[str] = set()
    stack = [source_root_placement_id]
    seen: set[str] = set()
    while stack:
        pid = stack.pop()
        if pid in seen:
            continue
        seen.add(pid)
        for child in db.execute(
            "SELECT id, child_edge_id, is_collapsed FROM placements WHERE parent_placement_id = ?",
            (pid,),
        ).fetchall():
            if child["is_collapsed"] and child["child_edge_id"] in edge_map:
                collapsed_new_edges.add(edge_map[child["child_edge_id"]])
            stack.append(child["id"])
    if not collapsed_new_edges:
        return
    stack = [cloned_root_placement_id]
    seen.clear()
    while stack:
        pid = stack.pop()
        if pid in seen:
            continue
        seen.add(pid)
        for child in db.execute(
            "SELECT id, child_edge_id FROM placements WHERE parent_placement_id = ?",
            (pid,),
        ).fetchall():
            if child["child_edge_id"] in collapsed_new_edges:
                db.execute(
                    "UPDATE placements SET is_collapsed = 1, updated_at = ? WHERE id = ?",
                    (timestamp, child["id"]),
                )
            stack.append(child["id"])


def _assign_monotonic_ranks(
    db: sqlite3.Connection,
    parent_placement_id: str,
    parent_node_id: str | None,
    ordered_children: list[sqlite3.Row],
    timestamp: str,
) -> None:
    """Assign clean monotonic ranks to ``ordered_children``, keeping child_edges & mirror parents in sync."""
    count = len(ordered_children)
    if count == 0:
        return

    reserved_ranks: set[str] = set()
    if parent_node_id is not None:
        for row in db.execute(
            "SELECT child.rank FROM placements child "
            "JOIN placements parent ON parent.id = child.parent_placement_id "
            "WHERE parent.node_id = ? AND parent.id <> ? AND child.child_edge_id IS NULL",
            (parent_node_id, parent_placement_id),
        ).fetchall():
            reserved_ranks.add(row["rank"])

    prefix = ""
    candidate_ranks = [sequence_rank(i, count) for i in range(count)]
    if reserved_ranks and any(r in reserved_ranks for r in candidate_ranks):
        prefix = max(reserved_ranks) + "z"
        candidate_ranks = [prefix + sequence_rank(i, count) for i in range(count)]

    edge_ids = [row["child_edge_id"] for row in ordered_children if row["child_edge_id"]]
    placement_ids: list[str] = [row["id"] for row in ordered_children]
    if edge_ids:
        for chunk in _chunks(edge_ids):
            placeholders = ",".join("?" * len(chunk))
            for p_row in db.execute(
                f"SELECT id FROM placements WHERE child_edge_id IN ({placeholders})",
                tuple(chunk),
            ).fetchall():
                placement_ids.append(p_row["id"])
    unique_pids = list(dict.fromkeys(placement_ids))

    # Phase 1: park ranks to avoid UNIQUE collisions while reordering.
    for eid in edge_ids:
        db.execute(
            "UPDATE child_edges SET rank = ? WHERE id = ?",
            (f"__tmp_s_{eid}", eid),
        )
    for pid in unique_pids:
        db.execute(
            "UPDATE placements SET rank = ? WHERE id = ?",
            (f"__tmp_s_{pid}", pid),
        )

    # Phase 2: assign clean monotonic ranks.
    for row, new_rank in zip(ordered_children, candidate_ranks):
        if row["child_edge_id"]:
            db.execute(
                "UPDATE child_edges SET rank = ?, updated_at = ? WHERE id = ?",
                (new_rank, timestamp, row["child_edge_id"]),
            )
            db.execute(
                "UPDATE placements SET rank = ?, updated_at = ? WHERE child_edge_id = ?",
                (new_rank, timestamp, row["child_edge_id"]),
            )
        else:
            db.execute(
                "UPDATE placements SET rank = ?, updated_at = ? WHERE id = ?",
                (new_rank, timestamp, row["id"]),
            )


def _rank_after_placement(
    db: sqlite3.Connection,
    parent_placement_id: str,
    after_placement_id: str | None,
    timestamp: str,
) -> str:
    parent = get_placement(db, parent_placement_id)
    siblings = db.execute(
        "SELECT id, child_edge_id, rank FROM placements WHERE parent_placement_id = ? "
        "ORDER BY rank COLLATE BINARY, id",
        (parent_placement_id,),
    ).fetchall()
    if after_placement_id is None:
        before = siblings[-1]["rank"] if siblings else None
        candidate = rank_between(before, None)
        return candidate if candidate is not None else "a"

    idx = next((i for i, row in enumerate(siblings) if row["id"] == after_placement_id), None)
    if idx is None:
        before = siblings[-1]["rank"] if siblings else None
        candidate = rank_between(before, None)
        return candidate if candidate is not None else "a"

    before = siblings[idx]["rank"]
    after = siblings[idx + 1]["rank"] if idx + 1 < len(siblings) else None
    candidate = rank_between(before, after)
    if candidate is not None:
        # Ensure no edge-rank collision across mirrored parent occurrences.
        used_other: set[str] = set()
        if parent["node_id"] is not None:
            for row in db.execute(
                "SELECT child.rank FROM placements child "
                "JOIN placements p ON p.id = child.parent_placement_id "
                "WHERE p.node_id = ?",
                (parent["node_id"],),
            ).fetchall():
                used_other.add(row["rank"])
        if candidate not in used_other:
            return candidate

    # Dense ranks (e.g. "a" and "a0"): re-rank siblings cleanly, then take midpoint.
    _assign_monotonic_ranks(db, parent_placement_id, parent["node_id"], siblings, timestamp)
    refreshed = db.execute(
        "SELECT id, rank FROM placements WHERE parent_placement_id = ? "
        "ORDER BY rank COLLATE BINARY, id",
        (parent_placement_id,),
    ).fetchall()
    idx = next(i for i, row in enumerate(refreshed) if row["id"] == after_placement_id)
    before = refreshed[idx]["rank"]
    after = refreshed[idx + 1]["rank"] if idx + 1 < len(refreshed) else None
    candidate = rank_between(before, after)
    return candidate if candidate is not None else _rank_above(before)


def _rank_before_placement(
    db: sqlite3.Connection,
    parent_placement_id: str,
    before_placement_id: str | None,
    timestamp: str,
) -> str:
    parent = get_placement(db, parent_placement_id)
    siblings = db.execute(
        "SELECT id, child_edge_id, rank FROM placements WHERE parent_placement_id = ? "
        "ORDER BY rank COLLATE BINARY, id",
        (parent_placement_id,),
    ).fetchall()
    if not siblings:
        return "a"
    if before_placement_id is None:
        idx = 0
    else:
        found = next((i for i, row in enumerate(siblings) if row["id"] == before_placement_id), None)
        idx = 0 if found is None else found
    before = siblings[idx - 1]["rank"] if idx > 0 else None
    after = siblings[idx]["rank"]
    candidate = rank_between(before, after)
    if candidate is not None:
        used_other: set[str] = set()
        if parent["node_id"] is not None:
            for row in db.execute(
                "SELECT child.rank FROM placements child "
                "JOIN placements p ON p.id = child.parent_placement_id "
                "WHERE p.node_id = ?",
                (parent["node_id"],),
            ).fetchall():
                used_other.add(row["rank"])
        if candidate not in used_other:
            return candidate
    _assign_monotonic_ranks(db, parent_placement_id, parent["node_id"], siblings, timestamp)
    refreshed = db.execute(
        "SELECT id, rank FROM placements WHERE parent_placement_id = ? "
        "ORDER BY rank COLLATE BINARY, id",
        (parent_placement_id,),
    ).fetchall()
    target_id = siblings[idx]["id"]
    r_idx = next(i for i, row in enumerate(refreshed) if row["id"] == target_id)
    before = refreshed[r_idx - 1]["rank"] if r_idx > 0 else None
    after = refreshed[r_idx]["rank"]
    candidate = rank_between(before, after)
    if candidate is not None:
        return candidate
    return _rank_below(after) or "0"


def _ordered_child_placements(
    db: sqlite3.Connection, parent_placement_id: str
) -> list[sqlite3.Row]:
    return db.execute(
        "SELECT id, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed "
        "FROM placements WHERE parent_placement_id = ? "
        "ORDER BY rank COLLATE BINARY, id",
        (parent_placement_id,),
    ).fetchall()


def _validate_non_negative_int(value: Any, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise HTTPException(400, f"Invalid {label}")
    return value


def _pad_row_cells(
    db: sqlite3.Connection,
    row_placement_id: str,
    target_count: int,
    timestamp: str,
) -> list[sqlite3.Row]:
    cells = _ordered_child_placements(db, row_placement_id)
    while len(cells) < target_count:
        empty_node_id = ensure_node(db, text="")
        rank = _rank_after_placement(db, row_placement_id, None, timestamp)
        create_node_occurrence(db, empty_node_id, row_placement_id, rank)
        cells = _ordered_child_placements(db, row_placement_id)
    return cells


def insert_table_column(
    db: sqlite3.Connection,
    table_placement_id: str,
    index: int | None = None,
    *,
    header_text: str = "",
    ensure_header_row: bool = False,
    changed_nodes: set[str] | None = None,
) -> str:
    get_placement(db, table_placement_id)
    if not isinstance(header_text, str):
        raise HTTPException(400, "Invalid headerText")
    timestamp = now()
    rows = _ordered_child_placements(db, table_placement_id)

    if not rows:
        if index is not None:
            idx = _validate_non_negative_int(index, "index")
            if idx != 0:
                raise HTTPException(400, "Column index out of range")
        header_node_id = ensure_node(db, text="Header")
        header_rank = _rank_after_placement(db, table_placement_id, None, timestamp)
        header_row_pid = create_node_occurrence(db, header_node_id, table_placement_id, header_rank)
        cell_node_id = ensure_node(db, text=header_text)
        cell_pid = create_node_occurrence(db, cell_node_id, header_row_pid, "a")
        if changed_nodes is not None:
            changed_nodes.update({header_node_id, cell_node_id})
        return cell_pid

    if ensure_header_row:
        first_row_node_id = rows[0]["node_id"]
        first_row_text = ""
        if first_row_node_id is not None:
            row_doc = db.execute(
                "SELECT text_json FROM nodes WHERE id = ?", (first_row_node_id,)
            ).fetchone()
            if row_doc:
                first_row_text = json.loads(row_doc["text_json"]).get("text", "")
        if first_row_text.strip().lower() != "header":
            existing_col_count = max(
                (len(_ordered_child_placements(db, r["id"])) for r in rows), default=0
            )
            header_node_id = ensure_node(db, text="Header")
            header_rank = _rank_before_placement(db, table_placement_id, rows[0]["id"], timestamp)
            header_row_pid = create_node_occurrence(
                db, header_node_id, table_placement_id, header_rank
            )
            if changed_nodes is not None:
                changed_nodes.add(header_node_id)
            if existing_col_count > 0:
                _pad_row_cells(db, header_row_pid, existing_col_count, timestamp)
            rows = _ordered_child_placements(db, table_placement_id)

    rows_cells = [_ordered_child_placements(db, r["id"]) for r in rows]
    col_count = max((len(c) for c in rows_cells), default=0)
    if index is None:
        idx = col_count
    else:
        idx = _validate_non_negative_int(index, "index")
        if idx > col_count:
            raise HTTPException(400, "Column index out of range")

    processed_row_nodes: set[str] = set()
    first_created_pid: str | None = None
    for row_idx, row in enumerate(rows):
        row_pid = row["id"]
        row_nid = row["node_id"]
        if row_nid is not None and row_nid in processed_row_nodes:
            continue
        if row_nid is not None:
            processed_row_nodes.add(row_nid)
        cells = _pad_row_cells(db, row_pid, idx, timestamp)
        if idx == 0:
            rank = _rank_before_placement(db, row_pid, cells[0]["id"], timestamp) if cells else "a"
        else:
            rank = _rank_after_placement(db, row_pid, cells[idx - 1]["id"], timestamp)
        cell_text = header_text if row_idx == 0 else ""
        cell_nid = ensure_node(db, text=cell_text)
        cell_pid = create_node_occurrence(db, cell_nid, row_pid, rank)
        if changed_nodes is not None:
            changed_nodes.add(cell_nid)
        if first_created_pid is None:
            first_created_pid = cell_pid

    return first_created_pid or table_placement_id


def move_table_column(
    db: sqlite3.Connection,
    table_placement_id: str,
    from_index: int,
    to_index: int,
) -> str:
    get_placement(db, table_placement_id)
    src = _validate_non_negative_int(from_index, "fromIndex")
    dst = _validate_non_negative_int(to_index, "toIndex")
    rows = _ordered_child_placements(db, table_placement_id)
    rows_cells = [_ordered_child_placements(db, r["id"]) for r in rows]
    col_count = max((len(c) for c in rows_cells), default=0)
    if col_count == 0 or src >= col_count or dst >= col_count:
        raise HTTPException(400, "Column index out of range")
    if src == dst:
        if rows_cells and dst < len(rows_cells[0]):
            return rows_cells[0][dst]["id"]
        return table_placement_id

    timestamp = now()
    needed = max(src, dst) + 1
    processed_row_nodes: set[str] = set()
    moved_header_cell_pid: str | None = None
    for row_idx, row in enumerate(rows):
        row_pid = row["id"]
        row_nid = row["node_id"]
        if row_nid is not None and row_nid in processed_row_nodes:
            continue
        if row_nid is not None:
            processed_row_nodes.add(row_nid)
        cells = _pad_row_cells(db, row_pid, needed, timestamp)
        reordered = list(cells)
        moved = reordered.pop(src)
        reordered.insert(dst, moved)
        _assign_monotonic_ranks(db, row_pid, row_nid, reordered, timestamp)
        if row_idx == 0:
            moved_header_cell_pid = moved["id"]
    return moved_header_cell_pid or table_placement_id


def duplicate_table_column(
    db: sqlite3.Connection,
    table_placement_id: str,
    index: int,
    *,
    changed_nodes: set[str] | None = None,
    uploads_dir: Path | None = None,
) -> str:
    get_placement(db, table_placement_id)
    idx = _validate_non_negative_int(index, "index")
    rows = _ordered_child_placements(db, table_placement_id)
    rows_cells = [_ordered_child_placements(db, r["id"]) for r in rows]
    col_count = max((len(c) for c in rows_cells), default=0)
    if col_count == 0 or idx >= col_count:
        raise HTTPException(400, "Column index out of range")

    processed_row_nodes: set[str] = set()
    first_cloned_pid: str | None = None
    for row in rows:
        row_pid = row["id"]
        row_nid = row["node_id"]
        if row_nid is not None and row_nid in processed_row_nodes:
            continue
        if row_nid is not None:
            processed_row_nodes.add(row_nid)
        cells = _ordered_child_placements(db, row_pid)
        if idx < len(cells):
            cloned_pid = duplicate_placement(
                db,
                cells[idx]["id"],
                changed_nodes=changed_nodes,
                uploads_dir=uploads_dir,
            )
            if first_cloned_pid is None:
                first_cloned_pid = cloned_pid
    return first_cloned_pid or table_placement_id


def delete_table_column(
    db: sqlite3.Connection,
    table_placement_id: str,
    index: int,
) -> str:
    get_placement(db, table_placement_id)
    idx = _validate_non_negative_int(index, "index")
    rows = _ordered_child_placements(db, table_placement_id)
    rows_cells = [_ordered_child_placements(db, r["id"]) for r in rows]
    col_count = max((len(c) for c in rows_cells), default=0)
    if col_count == 0 or idx >= col_count:
        raise HTTPException(400, "Column index out of range")

    fallback_pid = table_placement_id
    if rows_cells:
        first_cells = rows_cells[0]
        if idx > 0 and idx - 1 < len(first_cells):
            fallback_pid = first_cells[idx - 1]["id"]
        elif idx + 1 < len(first_cells):
            fallback_pid = first_cells[idx + 1]["id"]

    cell_pids = [cells[idx]["id"] for cells in rows_cells if idx < len(cells)]
    for cell_pid in cell_pids:
        if db.execute("SELECT 1 FROM placements WHERE id = ?", (cell_pid,)).fetchone():
            delete_placement(db, cell_pid, "location")

    if fallback_pid != table_placement_id and not db.execute(
        "SELECT 1 FROM placements WHERE id = ?", (fallback_pid,)
    ).fetchone():
        fallback_pid = table_placement_id
    return fallback_pid


def duplicate_placement(
    db: sqlite3.Connection,
    placement_id: str,
    *,
    parent_placement_id: str | None = None,
    rank: str | None = None,
    changed_nodes: set[str] | None = None,
    uploads_dir: Path | None = None,
) -> str:
    source = get_placement(db, placement_id)
    if placement_id == ROOT_ID or source["kind"] == "root" or not source["node_id"]:
        raise HTTPException(400, "Cannot duplicate root placement")
    target_parent_id = (
        parent_placement_id if parent_placement_id is not None else source["parent_placement_id"]
    )
    if not target_parent_id:
        raise HTTPException(400, "Invalid parent placement")
    get_placement(db, target_parent_id)
    timestamp = now()
    if rank is not None:
        requested_rank = validate_rank(rank)
    elif target_parent_id == source["parent_placement_id"]:
        requested_rank = _rank_after_placement(db, target_parent_id, placement_id, timestamp)
    else:
        requested_rank = _rank_after_placement(db, target_parent_id, None, timestamp)

    clone_root, node_map, edge_map = clone_node_subtree(
        db, source["node_id"], uploads_dir=uploads_dir
    )
    _remap_node_references(db, node_map, timestamp)
    new_placement_id = create_node_occurrence(
        db,
        clone_root,
        target_parent_id,
        requested_rank,
        collapsed=bool(source["is_collapsed"]),
    )
    _copy_descendant_collapsed_states(db, placement_id, new_placement_id, edge_map, timestamp)
    if changed_nodes is not None:
        changed_nodes.update(node_map.values())
    return new_placement_id


def _apply_text_splice(
    document: dict[str, Any],
    char_start: int,
    char_end: int,
    replacement: str,
    extra_marks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    text = document["text"]
    u_start = utf16_length(text[:char_start])
    u_end = utf16_length(text[:char_end])
    rep_u_len = utf16_length(replacement)
    delta = rep_u_len - (u_end - u_start)
    new_text = text[:char_start] + replacement + text[char_end:]

    new_marks: list[dict[str, Any]] = []
    for mark in document.get("marks", []):
        ms = mark["start"]
        me = mark["end"]
        is_atomic = mark.get("kind") in ATOMIC_MARK_KINDS
        if me <= u_start:
            new_marks.append(dict(mark))
        elif ms >= u_end:
            new_marks.append({**mark, "start": ms + delta, "end": me + delta})
        elif ms >= u_start and me <= u_end:
            if not is_atomic and rep_u_len > 0:
                new_marks.append({**mark, "start": u_start, "end": u_start + rep_u_len})
        elif ms <= u_start and me >= u_end:
            if not is_atomic:
                new_end = me + delta
                if new_end > ms:
                    new_marks.append({**mark, "start": ms, "end": new_end})
        elif ms < u_start < me < u_end:
            if not is_atomic and u_start > ms:
                new_marks.append({**mark, "start": ms, "end": u_start})
        elif u_start < ms < u_end < me:
            if not is_atomic:
                new_start = u_start + rep_u_len
                new_end = me + delta
                if new_end > new_start:
                    new_marks.append({**mark, "start": new_start, "end": new_end})

    if extra_marks:
        new_marks.extend(extra_marks)
    return {"text": new_text, "marks": new_marks}


def _strip_template_tag(document: dict[str, Any]) -> dict[str, Any]:
    doc = {"text": document["text"], "marks": [dict(m) for m in document.get("marks", [])]}
    matches = list(TEMPLATE_TAG_RE.finditer(doc["text"]))
    for match in reversed(matches):
        text = doc["text"]
        s, e = match.start(), match.end()
        if s > 0 and text[s - 1] == " " and e < len(text) and text[e] == " ":
            s -= 1
        elif s > 0 and text[s - 1] == " ":
            while s > 0 and text[s - 1] == " ":
                s -= 1
        elif e < len(text) and text[e] == " ":
            while e < len(text) and text[e] == " ":
                e += 1
        doc = _apply_text_splice(doc, s, e, "")
    # Clean any leftover leading/trailing spaces without breaking mark offsets.
    text = doc["text"]
    lead = len(text) - len(text.lstrip(" "))
    if lead:
        doc = _apply_text_splice(doc, 0, lead, "")
    text = doc["text"]
    trail = len(text) - len(text.rstrip(" "))
    if trail:
        doc = _apply_text_splice(doc, len(text) - trail, len(text), "")
    return doc


def _sanitize_mention(user_name: str) -> str:
    cleaned = user_name.strip().lstrip("@")
    if not cleaned:
        return ""
    parts: list[str] = []
    prev_sep = False
    for ch in cleaned:
        if ch.isalnum() or ch in {"_", "-"}:
            parts.append(ch)
            prev_sep = False
        elif ch.isspace() and not prev_sep and parts:
            parts.append("_")
            prev_sep = True
    handle = "".join(parts).strip("_-")
    return f"@{handle}" if handle else ""


def _derive_initials(user_name: str) -> str:
    words = [w for w in user_name.strip().split() if w]
    if not words:
        return ""
    letters = []
    for word in words:
        first = next((ch for ch in word if ch.isalnum()), "")
        if first:
            letters.append(first.upper())
    return "".join(letters)


def _expand_template_variables(
    document: dict[str, Any],
    variables: dict[str, str],
    iso_date: str,
) -> dict[str, Any]:
    doc = {"text": document["text"], "marks": [dict(m) for m in document.get("marks", [])]}
    matches = list(TEMPLATE_VAR_RE.finditer(doc["text"]))
    for match in reversed(matches):
        key = match.group(1).lower()
        if key not in variables:
            continue
        replacement = variables[key]
        extra_marks: list[dict[str, Any]] | None = None
        if key == "today" and replacement:
            u_start = utf16_length(doc["text"][: match.start()])
            u_end = u_start + utf16_length(replacement)
            extra_marks = [{"kind": "date", "start": u_start, "end": u_end, "date": iso_date}]
        doc = _apply_text_splice(doc, match.start(), match.end(), replacement, extra_marks)
    return doc


def instantiate_template(
    db: sqlite3.Connection,
    template_node_id: str,
    parent_placement_id: str,
    rank: str,
    *,
    local_date: str | None = None,
    local_time: str | None = None,
    settings: dict[str, Any] | None = None,
    changed_nodes: set[str] | None = None,
    uploads_dir: Path | None = None,
) -> str:
    validate_rank(rank)
    get_placement(db, parent_placement_id)
    utc_now = datetime.now(timezone.utc)
    if local_date is not None and local_date != "":
        if not isinstance(local_date, str) or parse_iso_date(local_date.strip()) is None:
            raise HTTPException(400, "Invalid localDate; expected YYYY-MM-DD")
        iso_date = local_date.strip()
    else:
        iso_date = utc_now.date().isoformat()
    if local_time is not None and local_time != "":
        if not isinstance(local_time, str):
            raise HTTPException(400, "Invalid localTime")
        time_str = local_time.strip()
    else:
        time_str = utc_now.strftime("%H:%M")

    cfg = settings or {}
    user_name = str(cfg.get("userName") or "").strip()
    user_email = str(cfg.get("userEmail") or "").strip()
    user_mention = _sanitize_mention(user_name)
    raw_initials = str(cfg.get("userInitials") or "").strip()
    user_initials = raw_initials or _derive_initials(user_name)

    variables = {
        "today": iso_date,
        "now": time_str,
        "user_name": user_name,
        "user_email": user_email,
        "user_mention": user_mention,
        "user_initials": user_initials,
    }

    clone_root, node_map, _edge_map = clone_node_subtree(
        db, template_node_id, uploads_dir=uploads_dir
    )
    timestamp = now()
    _remap_node_references(db, node_map, timestamp)

    for cloned_id in node_map.values():
        row = db.execute(
            "SELECT text_json, note_json FROM nodes WHERE id = ?", (cloned_id,)
        ).fetchone()
        if not row:
            continue
        try:
            text_doc = parse_rich_text(json.loads(row["text_json"]))
            note_doc = parse_rich_text(json.loads(row["note_json"]))
        except (DocumentError, TypeError, ValueError):
            continue
        updated_text = text_doc
        if cloned_id == clone_root:
            updated_text = _strip_template_tag(updated_text)
        updated_text = _expand_template_variables(updated_text, variables, iso_date)
        updated_note = _expand_template_variables(note_doc, variables, iso_date)
        if updated_text != text_doc or updated_note != note_doc:
            db.execute(
                "UPDATE nodes SET text_json = ?, note_json = ?, updated_at = ? WHERE id = ?",
                (
                    serialize_rich_text(updated_text),
                    serialize_rich_text(updated_note),
                    timestamp,
                    cloned_id,
                ),
            )

    new_placement_id = create_node_occurrence(
        db,
        clone_root,
        parent_placement_id,
        rank,
        collapsed=False,
    )
    if changed_nodes is not None:
        changed_nodes.update(node_map.values())
    return new_placement_id


def _node_title_key(row: sqlite3.Row) -> str:
    try:
        raw = json.loads(row["text_json"])
        text = raw.get("text", "") if isinstance(raw, dict) else ""
    except (TypeError, ValueError):
        text = ""
    return text.casefold()


def _node_earliest_date(row: sqlite3.Row) -> str | None:
    dates: list[str] = []
    for col in ("text_json", "note_json"):
        try:
            raw = json.loads(row[col])
        except (TypeError, ValueError):
            continue
        if not isinstance(raw, dict):
            continue
        for mark in raw.get("marks") or []:
            if isinstance(mark, dict) and mark.get("kind") == "date":
                d = mark.get("date")
                if isinstance(d, str) and d:
                    dates.append(d)
    return min(dates) if dates else None


def sort_children(
    db: sqlite3.Connection,
    parent_placement_id: str,
    sort_by: str,
) -> None:
    if not isinstance(sort_by, str) or sort_by not in SORT_MODES:
        raise HTTPException(400, "Invalid sortBy")
    parent = get_placement(db, parent_placement_id)
    children = db.execute(
        "SELECT p.id, p.node_id, p.child_edge_id, p.kind, p.rank, "
        "n.text_json, n.note_json, n.completed_at, n.created_at, n.updated_at "
        "FROM placements p JOIN nodes n ON n.id = p.node_id "
        "WHERE p.parent_placement_id = ? "
        "ORDER BY p.rank COLLATE BINARY, p.id",
        (parent_placement_id,),
    ).fetchall()
    if len(children) < 2:
        return

    ordered = list(children)
    if sort_by == "az":
        ordered.sort(key=_node_title_key)
    elif sort_by == "za":
        ordered.sort(key=_node_title_key, reverse=True)
    elif sort_by == "date":
        def _date_key(row: sqlite3.Row) -> tuple[int, str]:
            earliest = _node_earliest_date(row)
            return (0, earliest) if earliest is not None else (1, "")
        ordered.sort(key=_date_key)
    elif sort_by == "incomplete":
        ordered.sort(key=lambda row: 0 if row["completed_at"] is None else 1)
    elif sort_by == "created":
        ordered.sort(key=lambda row: row["created_at"] or "", reverse=True)
    elif sort_by == "updated":
        ordered.sort(key=lambda row: row["updated_at"] or "", reverse=True)

    if [row["id"] for row in ordered] == [row["id"] for row in children]:
        return

    _assign_monotonic_ranks(db, parent_placement_id, parent["node_id"], ordered, now())


def _chunks(values: list[str], size: int = 500) -> Iterable[list[str]]:
    for index in range(0, len(values), size):
        yield values[index : index + size]


def _delete_placements_explicit(
    db: sqlite3.Connection,
    root_placement_ids: Iterable[str],
) -> tuple[set[str], set[str]]:
    """Delete placements and all descendants bottom-up without relying on FK cascades.

    Returns (touched_node_ids, touched_edge_ids) from the deleted placements.
    """
    seeds = [pid for pid in dict.fromkeys(root_placement_ids) if pid and pid != ROOT_ID]
    if not seeds:
        return set(), set()
    by_depth: dict[int, list[str]] = {}
    seen: set[str] = set()
    frontier: list[str] = []
    touched_nodes: set[str] = set()
    touched_edges: set[str] = set()
    for chunk in _chunks(seeds):
        placeholders = ",".join("?" * len(chunk))
        for row in db.execute(
            f"SELECT id, node_id, child_edge_id FROM placements WHERE id IN ({placeholders})",
            tuple(chunk),
        ).fetchall():
            pid = row["id"]
            if pid == ROOT_ID or pid in seen:
                continue
            seen.add(pid)
            frontier.append(pid)
            if row["node_id"]:
                touched_nodes.add(row["node_id"])
            if row["child_edge_id"]:
                touched_edges.add(row["child_edge_id"])
    depth = 0
    while frontier:
        by_depth[depth] = frontier
        next_frontier: list[str] = []
        for chunk in _chunks(frontier):
            placeholders = ",".join("?" * len(chunk))
            for row in db.execute(
                f"SELECT id, node_id, child_edge_id FROM placements "
                f"WHERE parent_placement_id IN ({placeholders})",
                tuple(chunk),
            ).fetchall():
                pid = row["id"]
                if pid == ROOT_ID or pid in seen:
                    continue
                seen.add(pid)
                next_frontier.append(pid)
                if row["node_id"]:
                    touched_nodes.add(row["node_id"])
                if row["child_edge_id"]:
                    touched_edges.add(row["child_edge_id"])
        frontier = next_frontier
        depth += 1
    has_starred_table = bool(
        db.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'starred_items'"
        ).fetchone()
    )
    for level in sorted(by_depth.keys(), reverse=True):
        for chunk in _chunks(by_depth[level]):
            placeholders = ",".join("?" * len(chunk))
            if has_starred_table:
                db.execute(
                    f"DELETE FROM starred_items WHERE placement_id IN ({placeholders})",
                    tuple(chunk),
                )
            db.execute(
                f"DELETE FROM placements WHERE id IN ({placeholders})",
                tuple(chunk),
            )
    return touched_nodes, touched_edges


def _delete_edges_explicit(
    db: sqlite3.Connection,
    edge_ids: Iterable[str],
) -> set[str]:
    """Delete edges and any placements referencing them explicitly.

    Returns node IDs referenced by the deleted edges.
    """
    unique = [eid for eid in dict.fromkeys(edge_ids) if eid]
    if not unique:
        return set()
    touched_nodes: set[str] = set()
    placement_ids: list[str] = []
    for chunk in _chunks(unique):
        placeholders = ",".join("?" * len(chunk))
        for row in db.execute(
            f"SELECT parent_node_id, child_node_id FROM child_edges WHERE id IN ({placeholders})",
            tuple(chunk),
        ).fetchall():
            touched_nodes.add(row["parent_node_id"])
            touched_nodes.add(row["child_node_id"])
        for row in db.execute(
            f"SELECT id FROM placements WHERE child_edge_id IN ({placeholders})",
            tuple(chunk),
        ).fetchall():
            placement_ids.append(row["id"])
    if placement_ids:
        more_nodes, _ = _delete_placements_explicit(db, placement_ids)
        touched_nodes.update(more_nodes)
    for chunk in _chunks(unique):
        placeholders = ",".join("?" * len(chunk))
        db.execute(
            f"DELETE FROM child_edges WHERE id IN ({placeholders})",
            tuple(chunk),
        )
    return touched_nodes


def _delete_nodes_explicit(
    db: sqlite3.Connection,
    node_ids: Iterable[str],
) -> None:
    """Delete nodes along with their backlinks, placements, and edges explicitly."""
    unique = [nid for nid in dict.fromkeys(node_ids) if nid]
    if not unique:
        return
    placement_ids: list[str] = []
    edge_ids: list[str] = []
    for chunk in _chunks(unique):
        placeholders = ",".join("?" * len(chunk))
        params = tuple(chunk)
        for row in db.execute(
            f"SELECT id FROM placements WHERE node_id IN ({placeholders})",
            params,
        ).fetchall():
            placement_ids.append(row["id"])
        for row in db.execute(
            f"SELECT id FROM child_edges WHERE parent_node_id IN ({placeholders}) "
            f"OR child_node_id IN ({placeholders})",
            params + params,
        ).fetchall():
            edge_ids.append(row["id"])
    if placement_ids:
        _delete_placements_explicit(db, placement_ids)
    if edge_ids:
        _delete_edges_explicit(db, edge_ids)
    has_attachments_table = bool(
        db.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'attachments'"
        ).fetchone()
    )
    for chunk in _chunks(unique):
        placeholders = ",".join("?" * len(chunk))
        params = tuple(chunk)
        if has_attachments_table:
            db.execute(
                f"DELETE FROM attachments WHERE node_id IN ({placeholders})",
                params,
            )
        db.execute(
            f"DELETE FROM backlinks WHERE source_node_id IN ({placeholders}) "
            f"OR target_node_id IN ({placeholders})",
            params + params,
        )
        db.execute(f"DELETE FROM nodes WHERE id IN ({placeholders})", params)


def cleanup_unreachable(
    db: sqlite3.Connection,
    *,
    candidate_nodes: set[str] | None = None,
    candidate_edges: set[str] | None = None,
) -> None:
    if candidate_nodes is None and candidate_edges is None:
        orphan_edges = [
            row["id"]
            for row in db.execute(
                "SELECT id FROM child_edges WHERE id NOT IN "
                "(SELECT child_edge_id FROM placements WHERE child_edge_id IS NOT NULL) "
                "OR parent_node_id NOT IN "
                "(SELECT DISTINCT node_id FROM placements WHERE node_id IS NOT NULL)"
            ).fetchall()
        ]
        if orphan_edges:
            _delete_edges_explicit(db, orphan_edges)
        while True:
            rows = db.execute(
                "SELECT id FROM nodes n WHERE NOT EXISTS "
                "(SELECT 1 FROM placements p WHERE p.node_id = n.id) "
                "AND NOT EXISTS (SELECT 1 FROM child_edges e WHERE e.parent_node_id = n.id "
                "OR e.child_node_id = n.id)"
            ).fetchall()
            if not rows:
                break
            _delete_nodes_explicit(db, [row["id"] for row in rows])
        return

    nodes_to_check = set(candidate_nodes or ())
    edges_to_check = set(candidate_edges or ())
    while True:
        progressed = False
        if nodes_to_check:
            for chunk in _chunks(list(nodes_to_check)):
                placeholders = ",".join("?" * len(chunk))
                params = tuple(chunk)
                for row in db.execute(
                    f"SELECT id FROM child_edges WHERE parent_node_id IN ({placeholders}) "
                    f"OR child_node_id IN ({placeholders})",
                    params + params,
                ).fetchall():
                    edges_to_check.add(row["id"])
        if edges_to_check:
            orphan_edges: list[str] = []
            for chunk in _chunks(list(edges_to_check)):
                placeholders = ",".join("?" * len(chunk))
                for row in db.execute(
                    f"SELECT e.id FROM child_edges e WHERE e.id IN ({placeholders}) "
                    "AND (NOT EXISTS (SELECT 1 FROM placements p WHERE p.child_edge_id = e.id) "
                    "OR NOT EXISTS (SELECT 1 FROM placements p WHERE p.node_id = e.parent_node_id))",
                    tuple(chunk),
                ).fetchall():
                    orphan_edges.append(row["id"])
            edges_to_check.clear()
            if orphan_edges:
                touched_nodes = _delete_edges_explicit(db, orphan_edges)
                nodes_to_check.update(touched_nodes)
                progressed = True
        if nodes_to_check:
            orphan_nodes: list[str] = []
            for chunk in _chunks(list(nodes_to_check)):
                placeholders = ",".join("?" * len(chunk))
                for row in db.execute(
                    f"SELECT n.id FROM nodes n WHERE n.id IN ({placeholders}) "
                    "AND NOT EXISTS (SELECT 1 FROM placements p WHERE p.node_id = n.id) "
                    "AND NOT EXISTS (SELECT 1 FROM child_edges e WHERE e.parent_node_id = n.id "
                    "OR e.child_node_id = n.id)",
                    tuple(chunk),
                ).fetchall():
                    orphan_nodes.append(row["id"])
            if orphan_nodes:
                _delete_nodes_explicit(db, orphan_nodes)
                nodes_to_check.difference_update(orphan_nodes)
                progressed = True
        if not progressed:
            break


def delete_placement(
    db: sqlite3.Connection,
    placement_id: str,
    mode: str = "location",
) -> None:
    if mode is None:
        mode = "location"
    if mode not in {"location", "allMirrors"}:
        raise HTTPException(400, "Invalid delete mode")
    row = get_placement(db, placement_id)
    if placement_id == ROOT_ID or row["kind"] == "root":
        raise HTTPException(400, "Cannot delete root placement")
    if mode == "allMirrors":
        node_id = row["node_id"]
        if not node_id:
            raise HTTPException(400, "Placement has no node")
        closure = {node_id} | logical_descendants(db, node_id)
        _delete_nodes_explicit(db, list(closure))
        cleanup_unreachable(db, candidate_nodes=closure)
        return
    touched_nodes, touched_edges = _delete_placements_explicit(db, [placement_id])
    cleanup_unreachable(
        db,
        candidate_nodes=touched_nodes,
        candidate_edges=touched_edges,
    )


def delete_occurrence(db: sqlite3.Connection, placement_id: str) -> None:
    delete_placement(db, placement_id, "location")


def _replace_tag_in_document(
    document: dict[str, Any],
    from_norm: str,
    to_clean: str,
    to_kind: str,
    to_value: str,
) -> tuple[dict[str, Any], bool]:
    from backend.search import extract_tokens

    parsed = parse_rich_text(document)
    text = parsed["text"]
    tokens = extract_tokens(text)["tokens"]
    matches = [tok for tok in tokens if tok["raw"].lower() == from_norm]
    if not matches:
        return parsed, False

    offsets = utf16_offsets(text)
    new_u_len = utf16_length(to_clean)
    cur_text = text
    marks = [dict(m) for m in parsed["marks"]]

    for tok in reversed(matches):
        c_start = tok["start"]
        c_end = tok["end"]
        u_start = offsets[c_start]
        u_end = offsets[c_end]
        delta = new_u_len - (u_end - u_start)
        cur_text = cur_text[:c_start] + to_clean + cur_text[c_end:]

        next_marks: list[dict[str, Any]] = []
        for mark in marks:
            m_start = mark["start"]
            m_end = mark["end"]
            if m_end <= u_start:
                next_marks.append(mark)
            elif m_start >= u_end:
                mark["start"] = m_start + delta
                mark["end"] = m_end + delta
                next_marks.append(mark)
            elif mark["kind"] in {"tag", "mention"} and m_start == u_start and m_end == u_end:
                mark["kind"] = to_kind
                mark["end"] = u_start + new_u_len
                mark["value"] = to_value
                next_marks.append(mark)
            elif m_start <= u_start and m_end >= u_end:
                mark["end"] = m_end + delta
                if mark["end"] > mark["start"]:
                    next_marks.append(mark)
            else:
                if mark["kind"] in ATOMIC_MARK_KINDS:
                    continue
                if m_start < u_start < m_end < u_end:
                    mark["end"] = u_start
                    if mark["end"] > mark["start"]:
                        next_marks.append(mark)
                elif u_start < m_start < u_end < m_end:
                    mark["start"] = u_start + new_u_len
                    mark["end"] = m_end + delta
                    if mark["end"] > mark["start"]:
                        next_marks.append(mark)
                # Otherwise strictly contained inside replaced token -> drop
        marks = next_marks

    return parse_rich_text({"text": cur_text, "marks": marks}), True


def rename_tag(
    db: sqlite3.Connection,
    from_tag: Any,
    to_tag: Any,
    *,
    changed_nodes: set[str] | None = None,
) -> int:
    """Atomically rename every whole-token occurrence of from_tag to to_tag across all nodes."""
    from backend.search import extract_tokens

    if not isinstance(from_tag, str) or not isinstance(to_tag, str):
        raise HTTPException(400, "fromTag and toTag must be strings")
    from_clean = from_tag.strip()
    to_clean = to_tag.strip()
    for label, candidate in (("fromTag", from_clean), ("toTag", to_clean)):
        if not candidate or candidate[0] not in {"#", "@"} or any(ch.isspace() for ch in candidate):
            raise HTTPException(400, f"Invalid {label}")
        toks = extract_tokens(candidate)["tokens"]
        if len(toks) != 1 or toks[0]["start"] != 0 or toks[0]["end"] != len(candidate):
            raise HTTPException(400, f"Invalid {label}")

    from_norm = from_clean.lower()
    to_norm = to_clean.lower()
    to_kind = "tag" if to_clean.startswith("#") else "mention"
    to_value = to_clean[1:]
    timestamp = now()
    updated_count = 0

    rows = db.execute("SELECT id, text_json, note_json FROM nodes ORDER BY id").fetchall()
    for row in rows:
        node_id = row["id"]
        try:
            text_doc = json.loads(row["text_json"])
            note_doc = json.loads(row["note_json"])
        except (TypeError, ValueError):
            continue
        new_text_doc, text_changed = _replace_tag_in_document(
            text_doc, from_norm, to_clean, to_kind, to_value
        )
        new_note_doc, note_changed = _replace_tag_in_document(
            note_doc, from_norm, to_clean, to_kind, to_value
        )
        if text_changed or note_changed:
            db.execute(
                "UPDATE nodes SET text_json = ?, note_json = ?, updated_at = ? WHERE id = ?",
                (
                    serialize_rich_text(new_text_doc),
                    serialize_rich_text(new_note_doc),
                    timestamp,
                    node_id,
                ),
            )
            if changed_nodes is not None:
                changed_nodes.add(node_id)
            updated_count += 1

    if from_norm != to_norm:
        color_row = db.execute(
            "SELECT color FROM tag_colors WHERE tag = ?", (from_norm,)
        ).fetchone()
        if color_row is not None:
            db.execute("DELETE FROM tag_colors WHERE tag = ?", (from_norm,))
            existing_target = db.execute(
                "SELECT 1 FROM tag_colors WHERE tag = ?", (to_norm,)
            ).fetchone()
            if existing_target is None:
                db.execute(
                    "INSERT INTO tag_colors(tag, color, updated_at) VALUES (?, ?, ?)",
                    (to_norm, color_row["color"], timestamp),
                )

    return updated_count


def set_collapsed(db: sqlite3.Connection, placement_id: str, value: Any) -> None:
    get_placement(db, placement_id)
    db.execute(
        "UPDATE placements SET is_collapsed = ?, updated_at = ? WHERE id = ?",
        (1 if bool(value) else 0, now(), placement_id),
    )


def validate_graph(db: sqlite3.Connection) -> None:
    workspace = db.execute(
        "SELECT root_placement_id FROM workspace WHERE singleton = 1"
    ).fetchone()
    if not workspace:
        raise RuntimeError("Workspace is missing")
    root_id = workspace["root_placement_id"]
    root = db.execute("SELECT * FROM placements WHERE id = ?", (root_id,)).fetchone()
    if (
        not root
        or root["kind"] != "root"
        or root["parent_placement_id"] is not None
        or root["node_id"] is not None
        or root["child_edge_id"] is not None
    ):
        raise RuntimeError("Root placement invariants violated")

    nodes = {
        row["id"]: row for row in db.execute("SELECT * FROM nodes").fetchall()
    }
    edges = {
        row["id"]: row for row in db.execute("SELECT * FROM child_edges").fetchall()
    }
    placements = [row for row in db.execute("SELECT * FROM placements").fetchall()]
    placements_by_id = {row["id"]: row for row in placements}
    edge_counts: dict[str, int] = {}

    adjacency: dict[str, set[str]] = {}
    for edge in edges.values():
        if edge["parent_node_id"] not in nodes or edge["child_node_id"] not in nodes:
            raise RuntimeError("Child edge references a missing node")
        if edge["parent_node_id"] == edge["child_node_id"]:
            raise RuntimeError("Self-referential child edge")
        if not isinstance(edge["rank"], str) or not edge["rank"]:
            raise RuntimeError("Child edge has an invalid rank")
        adjacency.setdefault(edge["parent_node_id"], set()).add(edge["child_node_id"])
    indegree = {node_id: 0 for node_id in nodes}
    for parent, children in adjacency.items():
        for child in children:
            indegree[child] += 1
    queue = deque(node_id for node_id, degree in indegree.items() if degree == 0)
    visited = 0
    while queue:
        node_id = queue.popleft()
        visited += 1
        for child in adjacency.get(node_id, ()):
            indegree[child] -= 1
            if indegree[child] == 0:
                queue.append(child)
    if visited != len(nodes):
        raise RuntimeError("Logical child graph contains a cycle")

    for placement in placements:
        kind = placement["kind"]
        if placement["id"] == root_id:
            if kind != "root":
                raise RuntimeError("Root placement kind mismatch")
            continue
        if kind == "root":
            raise RuntimeError("Additional root placement found")
        parent = placements_by_id.get(placement["parent_placement_id"])
        if not parent:
            raise RuntimeError("Placement references a missing parent")
        if placement["node_id"] not in nodes:
            raise RuntimeError("Placement references a missing node")
        if not isinstance(placement["rank"], str) or not placement["rank"]:
            raise RuntimeError("Placement has an invalid rank")
        if kind == "edge":
            edge = edges.get(placement["child_edge_id"])
            if not edge:
                raise RuntimeError("Edge placement references a missing child edge")
            if edge["child_node_id"] != placement["node_id"]:
                raise RuntimeError("Edge placement node mismatch")
            if parent["node_id"] != edge["parent_node_id"]:
                raise RuntimeError("Edge placement parent mismatch")
            if edge["rank"] != placement["rank"]:
                raise RuntimeError("Edge placement rank mismatch")
            edge_counts[edge["id"]] = edge_counts.get(edge["id"], 0) + 1
        elif kind == "mirror":
            if placement["child_edge_id"] is not None:
                raise RuntimeError("Mirror placement has a child edge")
        else:
            raise RuntimeError("Unknown placement kind")

    reachable = {root_id}
    stack = [root_id]
    children_by_parent_id: dict[str, list[str]] = {}
    for placement in placements:
        parent_id = placement["parent_placement_id"]
        if parent_id is not None:
            children_by_parent_id.setdefault(parent_id, []).append(placement["id"])
    while stack:
        parent_id = stack.pop()
        for child_id in children_by_parent_id.get(parent_id, []):
            if child_id in reachable:
                raise RuntimeError("Placement graph contains a cycle")
            reachable.add(child_id)
            stack.append(child_id)
    if len(reachable) != len(placements):
        raise RuntimeError("Placement is not reachable from the root")

    for edge_id, edge in edges.items():
        if edge_counts.get(edge_id, 0) < 1:
            raise RuntimeError("Child edge is not materialized")

    edges_by_parent: dict[str, list[sqlite3.Row]] = {}
    for edge in edges.values():
        edges_by_parent.setdefault(edge["parent_node_id"], []).append(edge)
    child_edges_by_placement: dict[str, list[sqlite3.Row]] = {}
    for placement in placements:
        if placement["parent_placement_id"] is not None:
            child_edges_by_placement.setdefault(placement["parent_placement_id"], []).append(
                placement
            )
    for placement in placements:
        node_id = placement["node_id"]
        expected = {edge["id"] for edge in edges_by_parent.get(node_id, [])} if node_id else set()
        actual: dict[str, list[sqlite3.Row]] = {}
        for child in child_edges_by_placement.get(placement["id"], []):
            if child["kind"] == "edge":
                actual.setdefault(child["child_edge_id"], []).append(child)
        if not set(actual) <= expected:
            raise RuntimeError("Placement materializes a non-child logical edge")
        for edge_id, children in actual.items():
            if len(children) != 1:
                raise RuntimeError("Logical child edge is materialized more than once")
            edge = edges[edge_id]
            child = children[0]
            if child["node_id"] != edge["child_node_id"] or child["rank"] != edge["rank"]:
                raise RuntimeError("Materialized child does not match its logical edge")
