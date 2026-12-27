"""Row-level delta history capture and restore for LoomTree."""

from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from typing import Any, Iterable, Iterator

from fastapi import HTTPException

from backend.backlinks import rebuild_backlinks, rebuild_backlinks_many
from backend.graph import ROOT_ID, now

DELTA_FORMAT = "delta"


def _chunks(values: list[str], size: int = 500) -> Iterable[list[str]]:
    for index in range(0, len(values), size):
        yield values[index : index + size]


def node_dto(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "text": json.loads(row["text_json"]),
        "note": json.loads(row["note_json"]),
        "completedAt": row["completed_at"],
        "layoutMode": row["layout_mode"],
        "columnWidth": row["column_width"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def edge_dto(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "parentNodeId": row["parent_node_id"],
        "childNodeId": row["child_node_id"],
        "rank": row["rank"],
    }


def placement_dto(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "parentPlacementId": row["parent_placement_id"],
        "nodeId": row["node_id"],
        "childEdgeId": row["child_edge_id"],
        "kind": row["kind"],
        "rank": row["rank"],
        "collapsed": bool(row["is_collapsed"]),
    }


def backlink_dto(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "source_node_id": row["source_node_id"],
        "target_node_id": row["target_node_id"],
        "start_offset": row["start_offset"],
        "end_offset": row["end_offset"],
        "display_text": row["display_text"],
    }


def attachment_dto(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "nodeId": row["node_id"],
        "filename": row["filename"],
        "mimeType": row["mime_type"],
        "sizeBytes": row["size_bytes"],
        "storageName": row["storage_name"],
        "displayWidth": row["display_width"],
        "createdAt": row["created_at"],
    }


def starred_item_dto(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "kind": row["kind"],
        "placementId": row["placement_id"],
        "query": row["query"],
        "label": row["label"],
        "rank": row["rank"],
        "createdAt": row["created_at"],
    }


def tag_color_dto(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "tag": row["tag"],
        "color": row["color"],
        "updatedAt": row["updated_at"],
    }


def empty_delta() -> dict[str, Any]:
    return {
        "format": DELTA_FORMAT,
        "nodes": {"upsert": [], "delete": []},
        "edges": {"upsert": [], "delete": []},
        "placements": {"upsert": [], "delete": []},
        "backlinks": {"deleteSources": [], "delete": [], "insert": []},
        "attachments": {"upsert": [], "delete": []},
        "starredItems": {"upsert": [], "delete": []},
        "tagColors": {"upsert": [], "delete": []},
    }


def delta_changed_meta(delta: dict[str, Any]) -> bool:
    if not isinstance(delta, dict):
        return False
    att = delta.get("attachments")
    if isinstance(att, dict) and (att.get("upsert") or att.get("delete")):
        return True
    starred = delta.get("starredItems")
    if isinstance(starred, dict) and (starred.get("upsert") or starred.get("delete")):
        return True
    tag_colors = delta.get("tagColors")
    if isinstance(tag_colors, dict) and (tag_colors.get("upsert") or tag_colors.get("delete")):
        return True
    return False


def extract_delta_storage_names(payload: Any) -> set[str]:
    names: set[str] = set()
    if not isinstance(payload, dict):
        return names
    att = payload.get("attachments")
    if isinstance(att, dict):
        for item in att.get("upsert") or []:
            if isinstance(item, dict) and isinstance(item.get("storageName"), str):
                names.add(item["storageName"])
    return names


def client_delta(delta: dict[str, Any]) -> dict[str, Any]:
    return {
        "nodes": delta.get("nodes", {"upsert": [], "delete": []}),
        "edges": delta.get("edges", {"upsert": [], "delete": []}),
        "placements": delta.get("placements", {"upsert": [], "delete": []}),
    }


def is_delta_payload(payload: Any) -> bool:
    return isinstance(payload, dict) and payload.get("format") == DELTA_FORMAT


def load_node_dto(db: sqlite3.Connection, node_id: str) -> dict[str, Any] | None:
    row = db.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
    return node_dto(row) if row else None


def load_placement_dto(db: sqlite3.Connection, placement_id: str) -> dict[str, Any] | None:
    row = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
    return placement_dto(row) if row else None


def load_source_backlinks(db: sqlite3.Connection, source_node_id: str) -> list[dict[str, Any]]:
    rows = db.execute(
        "SELECT source_node_id, target_node_id, start_offset, end_offset, display_text "
        "FROM backlinks WHERE source_node_id = ? "
        "ORDER BY target_node_id, start_offset",
        (source_node_id,),
    ).fetchall()
    return [backlink_dto(row) for row in rows]


def build_single_node_delta(
    node: dict[str, Any] | None,
    *,
    backlinks_source_id: str | None = None,
    backlinks_insert: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    delta = empty_delta()
    if node is not None:
        delta["nodes"]["upsert"].append(node)
    if backlinks_source_id is not None:
        delta["backlinks"]["deleteSources"].append(backlinks_source_id)
        if backlinks_insert:
            delta["backlinks"]["insert"].extend(backlinks_insert)
    return delta


def build_single_placement_delta(placement: dict[str, Any] | None) -> dict[str, Any]:
    delta = empty_delta()
    if placement is not None:
        delta["placements"]["upsert"].append(placement)
    return delta


def _order_placements_parent_first(placements: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if len(placements) <= 1:
        return placements
    ids = {p["id"] for p in placements}
    ordered: list[dict[str, Any]] = []
    ready: set[str] = set()
    remaining = list(placements)
    while remaining:
        next_remaining: list[dict[str, Any]] = []
        progressed = False
        for placement in remaining:
            parent = placement.get("parentPlacementId")
            if not parent or parent == ROOT_ID or parent not in ids or parent in ready:
                ordered.append(placement)
                ready.add(placement["id"])
                progressed = True
            else:
                next_remaining.append(placement)
        if not progressed:
            ordered.extend(next_remaining)
            break
        remaining = next_remaining
    return ordered


def _order_placement_deletes_deepest_first(
    items: list[tuple[str, str | None]],
) -> list[str]:
    if len(items) <= 1:
        return [item[0] for item in items]
    parent_by_id = {pid: parent for pid, parent in items}
    remaining = set(parent_by_id.keys())
    ordered: list[str] = []
    while remaining:
        referenced_parents = {
            parent_by_id[pid]
            for pid in remaining
            if parent_by_id[pid] in remaining
        }
        leaves = [pid for pid in remaining if pid not in referenced_parents]
        if not leaves:
            ordered.extend(sorted(remaining))
            break
        leaves.sort()
        ordered.extend(leaves)
        remaining.difference_update(leaves)
    return ordered


_CAPTURE_SETUP = [
    """CREATE TEMP TABLE _lt_delta_nodes (
      id TEXT PRIMARY KEY,
      existed INTEGER NOT NULL,
      text_json TEXT,
      note_json TEXT,
      completed_at TEXT,
      layout_mode TEXT,
      column_width INTEGER,
      created_at TEXT,
      updated_at TEXT
    )""",
    """CREATE TEMP TABLE _lt_delta_edges (
      id TEXT PRIMARY KEY,
      existed INTEGER NOT NULL,
      parent_node_id TEXT,
      child_node_id TEXT,
      rank TEXT
    )""",
    """CREATE TEMP TABLE _lt_delta_placements (
      id TEXT PRIMARY KEY,
      existed INTEGER NOT NULL,
      parent_placement_id TEXT,
      node_id TEXT,
      child_edge_id TEXT,
      kind TEXT,
      rank TEXT,
      is_collapsed INTEGER
    )""",
    """CREATE TEMP TABLE _lt_delta_backlinks (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      source_node_id TEXT NOT NULL,
      target_node_id TEXT NOT NULL,
      start_offset INTEGER NOT NULL,
      end_offset INTEGER NOT NULL,
      display_text TEXT NOT NULL
    )""",
    """CREATE TEMP TABLE _lt_delta_attachments (
      id TEXT PRIMARY KEY,
      existed INTEGER NOT NULL,
      node_id TEXT,
      filename TEXT,
      mime_type TEXT,
      size_bytes INTEGER,
      storage_name TEXT,
      display_width INTEGER,
      created_at TEXT
    )""",
    """CREATE TEMP TABLE _lt_delta_starred_items (
      id TEXT PRIMARY KEY,
      existed INTEGER NOT NULL,
      kind TEXT,
      placement_id TEXT,
      query TEXT,
      label TEXT,
      rank INTEGER,
      created_at TEXT
    )""",
    """CREATE TEMP TABLE _lt_delta_tag_colors (
      tag TEXT PRIMARY KEY,
      existed INTEGER NOT NULL,
      color TEXT,
      updated_at TEXT
    )""",
    """CREATE TEMP TRIGGER _lt_trg_nodes_i AFTER INSERT ON main.nodes BEGIN
      INSERT OR IGNORE INTO _lt_delta_nodes(id, existed) VALUES (NEW.id, 0);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_nodes_u BEFORE UPDATE ON main.nodes BEGIN
      INSERT OR IGNORE INTO _lt_delta_nodes(id, existed, text_json, note_json, completed_at, layout_mode, column_width, created_at, updated_at)
      VALUES (OLD.id, 1, OLD.text_json, OLD.note_json, OLD.completed_at, OLD.layout_mode, OLD.column_width, OLD.created_at, OLD.updated_at);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_nodes_d BEFORE DELETE ON main.nodes BEGIN
      INSERT OR IGNORE INTO _lt_delta_nodes(id, existed, text_json, note_json, completed_at, layout_mode, column_width, created_at, updated_at)
      VALUES (OLD.id, 1, OLD.text_json, OLD.note_json, OLD.completed_at, OLD.layout_mode, OLD.column_width, OLD.created_at, OLD.updated_at);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_edges_i AFTER INSERT ON main.child_edges BEGIN
      INSERT OR IGNORE INTO _lt_delta_edges(id, existed) VALUES (NEW.id, 0);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_edges_u BEFORE UPDATE ON main.child_edges BEGIN
      INSERT OR IGNORE INTO _lt_delta_edges(id, existed, parent_node_id, child_node_id, rank)
      VALUES (OLD.id, 1, OLD.parent_node_id, OLD.child_node_id, OLD.rank);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_edges_d BEFORE DELETE ON main.child_edges BEGIN
      INSERT OR IGNORE INTO _lt_delta_edges(id, existed, parent_node_id, child_node_id, rank)
      VALUES (OLD.id, 1, OLD.parent_node_id, OLD.child_node_id, OLD.rank);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_placements_i AFTER INSERT ON main.placements BEGIN
      INSERT OR IGNORE INTO _lt_delta_placements(id, existed) VALUES (NEW.id, 0);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_placements_u BEFORE UPDATE ON main.placements BEGIN
      INSERT OR IGNORE INTO _lt_delta_placements(id, existed, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed)
      VALUES (OLD.id, 1, OLD.parent_placement_id, OLD.node_id, OLD.child_edge_id, OLD.kind, OLD.rank, OLD.is_collapsed);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_placements_d BEFORE DELETE ON main.placements BEGIN
      INSERT OR IGNORE INTO _lt_delta_placements(id, existed, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed)
      VALUES (OLD.id, 1, OLD.parent_placement_id, OLD.node_id, OLD.child_edge_id, OLD.kind, OLD.rank, OLD.is_collapsed);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_backlinks_i AFTER INSERT ON main.backlinks BEGIN
      INSERT INTO _lt_delta_backlinks(action, source_node_id, target_node_id, start_offset, end_offset, display_text)
      VALUES ('I', NEW.source_node_id, NEW.target_node_id, NEW.start_offset, NEW.end_offset, NEW.display_text);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_backlinks_d BEFORE DELETE ON main.backlinks BEGIN
      INSERT INTO _lt_delta_backlinks(action, source_node_id, target_node_id, start_offset, end_offset, display_text)
      VALUES ('D', OLD.source_node_id, OLD.target_node_id, OLD.start_offset, OLD.end_offset, OLD.display_text);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_backlinks_u BEFORE UPDATE ON main.backlinks BEGIN
      INSERT INTO _lt_delta_backlinks(action, source_node_id, target_node_id, start_offset, end_offset, display_text)
      VALUES ('D', OLD.source_node_id, OLD.target_node_id, OLD.start_offset, OLD.end_offset, OLD.display_text);
      INSERT INTO _lt_delta_backlinks(action, source_node_id, target_node_id, start_offset, end_offset, display_text)
      VALUES ('I', NEW.source_node_id, NEW.target_node_id, NEW.start_offset, NEW.end_offset, NEW.display_text);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_attachments_i AFTER INSERT ON main.attachments BEGIN
      INSERT OR IGNORE INTO _lt_delta_attachments(id, existed) VALUES (NEW.id, 0);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_attachments_u BEFORE UPDATE ON main.attachments BEGIN
      INSERT OR IGNORE INTO _lt_delta_attachments(id, existed, node_id, filename, mime_type, size_bytes, storage_name, display_width, created_at)
      VALUES (OLD.id, 1, OLD.node_id, OLD.filename, OLD.mime_type, OLD.size_bytes, OLD.storage_name, OLD.display_width, OLD.created_at);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_attachments_d BEFORE DELETE ON main.attachments BEGIN
      INSERT OR IGNORE INTO _lt_delta_attachments(id, existed, node_id, filename, mime_type, size_bytes, storage_name, display_width, created_at)
      VALUES (OLD.id, 1, OLD.node_id, OLD.filename, OLD.mime_type, OLD.size_bytes, OLD.storage_name, OLD.display_width, OLD.created_at);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_starred_i AFTER INSERT ON main.starred_items BEGIN
      INSERT OR IGNORE INTO _lt_delta_starred_items(id, existed) VALUES (NEW.id, 0);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_starred_u BEFORE UPDATE ON main.starred_items BEGIN
      INSERT OR IGNORE INTO _lt_delta_starred_items(id, existed, kind, placement_id, query, label, rank, created_at)
      VALUES (OLD.id, 1, OLD.kind, OLD.placement_id, OLD.query, OLD.label, OLD.rank, OLD.created_at);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_starred_d BEFORE DELETE ON main.starred_items BEGIN
      INSERT OR IGNORE INTO _lt_delta_starred_items(id, existed, kind, placement_id, query, label, rank, created_at)
      VALUES (OLD.id, 1, OLD.kind, OLD.placement_id, OLD.query, OLD.label, OLD.rank, OLD.created_at);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_tag_colors_i AFTER INSERT ON main.tag_colors BEGIN
      INSERT OR IGNORE INTO _lt_delta_tag_colors(tag, existed) VALUES (NEW.tag, 0);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_tag_colors_u BEFORE UPDATE ON main.tag_colors BEGIN
      INSERT OR IGNORE INTO _lt_delta_tag_colors(tag, existed, color, updated_at)
      VALUES (OLD.tag, 1, OLD.color, OLD.updated_at);
    END""",
    """CREATE TEMP TRIGGER _lt_trg_tag_colors_d BEFORE DELETE ON main.tag_colors BEGIN
      INSERT OR IGNORE INTO _lt_delta_tag_colors(tag, existed, color, updated_at)
      VALUES (OLD.tag, 1, OLD.color, OLD.updated_at);
    END""",
]

_CAPTURE_TEARDOWN = [
    "DROP TRIGGER IF EXISTS temp._lt_trg_nodes_i",
    "DROP TRIGGER IF EXISTS temp._lt_trg_nodes_u",
    "DROP TRIGGER IF EXISTS temp._lt_trg_nodes_d",
    "DROP TRIGGER IF EXISTS temp._lt_trg_edges_i",
    "DROP TRIGGER IF EXISTS temp._lt_trg_edges_u",
    "DROP TRIGGER IF EXISTS temp._lt_trg_edges_d",
    "DROP TRIGGER IF EXISTS temp._lt_trg_placements_i",
    "DROP TRIGGER IF EXISTS temp._lt_trg_placements_u",
    "DROP TRIGGER IF EXISTS temp._lt_trg_placements_d",
    "DROP TRIGGER IF EXISTS temp._lt_trg_backlinks_i",
    "DROP TRIGGER IF EXISTS temp._lt_trg_backlinks_d",
    "DROP TRIGGER IF EXISTS temp._lt_trg_backlinks_u",
    "DROP TRIGGER IF EXISTS temp._lt_trg_attachments_i",
    "DROP TRIGGER IF EXISTS temp._lt_trg_attachments_u",
    "DROP TRIGGER IF EXISTS temp._lt_trg_attachments_d",
    "DROP TRIGGER IF EXISTS temp._lt_trg_starred_i",
    "DROP TRIGGER IF EXISTS temp._lt_trg_starred_u",
    "DROP TRIGGER IF EXISTS temp._lt_trg_starred_d",
    "DROP TRIGGER IF EXISTS temp._lt_trg_tag_colors_i",
    "DROP TRIGGER IF EXISTS temp._lt_trg_tag_colors_u",
    "DROP TRIGGER IF EXISTS temp._lt_trg_tag_colors_d",
    "DROP TABLE IF EXISTS temp._lt_delta_nodes",
    "DROP TABLE IF EXISTS temp._lt_delta_edges",
    "DROP TABLE IF EXISTS temp._lt_delta_placements",
    "DROP TABLE IF EXISTS temp._lt_delta_backlinks",
    "DROP TABLE IF EXISTS temp._lt_delta_attachments",
    "DROP TABLE IF EXISTS temp._lt_delta_starred_items",
    "DROP TABLE IF EXISTS temp._lt_delta_tag_colors",
]


def _teardown_capture(db: sqlite3.Connection) -> None:
    for statement in _CAPTURE_TEARDOWN:
        db.execute(statement)


def _fetch_rows_by_ids(
    db: sqlite3.Connection, table: str, ids: list[str]
) -> dict[str, sqlite3.Row]:
    result: dict[str, sqlite3.Row] = {}
    for chunk in _chunks(ids):
        placeholders = ",".join("?" * len(chunk))
        for row in db.execute(
            f"SELECT * FROM {table} WHERE id IN ({placeholders})", tuple(chunk)
        ).fetchall():
            result[row["id"]] = row
    return result


class DeltaRecorder:
    """Captures exact forward and inverse row-level deltas for a transaction."""

    def __init__(self, db: sqlite3.Connection) -> None:
        self._db = db
        self.forward: dict[str, Any] = empty_delta()
        self.inverse: dict[str, Any] = empty_delta()

    def finalize(self) -> tuple[dict[str, Any], dict[str, Any]]:
        db = self._db
        forward = empty_delta()
        inverse = empty_delta()

        # Nodes
        node_changes = db.execute("SELECT * FROM _lt_delta_nodes").fetchall()
        if node_changes:
            after_nodes = _fetch_rows_by_ids(db, "nodes", [row["id"] for row in node_changes])
            for row in node_changes:
                nid = row["id"]
                before = node_dto(row) if row["existed"] else None
                after_row = after_nodes.get(nid)
                after = node_dto(after_row) if after_row is not None else None
                if before == after:
                    continue
                if after is not None:
                    forward["nodes"]["upsert"].append(after)
                else:
                    forward["nodes"]["delete"].append(nid)
                if before is not None:
                    inverse["nodes"]["upsert"].append(before)
                else:
                    inverse["nodes"]["delete"].append(nid)

        # Child edges
        edge_changes = db.execute("SELECT * FROM _lt_delta_edges").fetchall()
        if edge_changes:
            after_edges = _fetch_rows_by_ids(db, "child_edges", [row["id"] for row in edge_changes])
            for row in edge_changes:
                eid = row["id"]
                before = edge_dto(row) if row["existed"] else None
                after_row = after_edges.get(eid)
                after = edge_dto(after_row) if after_row is not None else None
                if before == after:
                    continue
                if after is not None:
                    forward["edges"]["upsert"].append(after)
                else:
                    forward["edges"]["delete"].append(eid)
                if before is not None:
                    inverse["edges"]["upsert"].append(before)
                else:
                    inverse["edges"]["delete"].append(eid)

        # Placements
        placement_changes = db.execute("SELECT * FROM _lt_delta_placements").fetchall()
        if placement_changes:
            after_placements = _fetch_rows_by_ids(
                db, "placements", [row["id"] for row in placement_changes]
            )
            forward_upserts: list[dict[str, Any]] = []
            inverse_upserts: list[dict[str, Any]] = []
            forward_deletes: list[tuple[str, str | None]] = []
            inverse_deletes: list[tuple[str, str | None]] = []
            for row in placement_changes:
                pid = row["id"]
                if pid == ROOT_ID:
                    continue
                before = placement_dto(row) if row["existed"] else None
                after_row = after_placements.get(pid)
                after = placement_dto(after_row) if after_row is not None else None
                if before == after:
                    continue
                if after is not None:
                    forward_upserts.append(after)
                else:
                    forward_deletes.append((pid, before["parentPlacementId"] if before else None))
                if before is not None:
                    inverse_upserts.append(before)
                else:
                    inverse_deletes.append((pid, after["parentPlacementId"] if after else None))
            forward["placements"]["upsert"] = _order_placements_parent_first(forward_upserts)
            inverse["placements"]["upsert"] = _order_placements_parent_first(inverse_upserts)
            forward["placements"]["delete"] = _order_placement_deletes_deepest_first(forward_deletes)
            inverse["placements"]["delete"] = _order_placement_deletes_deepest_first(inverse_deletes)

        # Backlinks
        bl_events = db.execute("SELECT * FROM _lt_delta_backlinks ORDER BY seq").fetchall()
        if bl_events:
            before_by_key: dict[tuple[str, str, int], dict[str, Any] | None] = {}
            for ev in bl_events:
                key = (ev["source_node_id"], ev["target_node_id"], ev["start_offset"])
                if key not in before_by_key:
                    if ev["action"] == "D":
                        before_by_key[key] = backlink_dto(ev)
                    else:
                        before_by_key[key] = None
            source_ids = list({key[0] for key in before_by_key})
            after_by_key: dict[tuple[str, str, int], dict[str, Any]] = {}
            for chunk in _chunks(source_ids):
                placeholders = ",".join("?" * len(chunk))
                for row in db.execute(
                    f"SELECT source_node_id, target_node_id, start_offset, end_offset, display_text "
                    f"FROM backlinks WHERE source_node_id IN ({placeholders})",
                    tuple(chunk),
                ).fetchall():
                    key = (row["source_node_id"], row["target_node_id"], row["start_offset"])
                    if key in before_by_key:
                        after_by_key[key] = backlink_dto(row)
            for key, before in before_by_key.items():
                after = after_by_key.get(key)
                if before == after:
                    continue
                if before is not None:
                    forward["backlinks"]["delete"].append(before)
                    inverse["backlinks"]["insert"].append(before)
                if after is not None:
                    forward["backlinks"]["insert"].append(after)
                    inverse["backlinks"]["delete"].append(after)

        # Attachments
        attachment_changes = db.execute("SELECT * FROM _lt_delta_attachments").fetchall()
        if attachment_changes:
            after_attachments = _fetch_rows_by_ids(
                db, "attachments", [row["id"] for row in attachment_changes]
            )
            for row in attachment_changes:
                aid = row["id"]
                before = attachment_dto(row) if row["existed"] else None
                after_row = after_attachments.get(aid)
                after = attachment_dto(after_row) if after_row is not None else None
                if before == after:
                    continue
                if after is not None:
                    forward["attachments"]["upsert"].append(after)
                else:
                    forward["attachments"]["delete"].append(aid)
                if before is not None:
                    inverse["attachments"]["upsert"].append(before)
                else:
                    inverse["attachments"]["delete"].append(aid)

        # Starred items
        starred_changes = db.execute("SELECT * FROM _lt_delta_starred_items").fetchall()
        if starred_changes:
            after_starred = _fetch_rows_by_ids(
                db, "starred_items", [row["id"] for row in starred_changes]
            )
            for row in starred_changes:
                sid = row["id"]
                before = starred_item_dto(row) if row["existed"] else None
                after_row = after_starred.get(sid)
                after = starred_item_dto(after_row) if after_row is not None else None
                if before == after:
                    continue
                if after is not None:
                    forward["starredItems"]["upsert"].append(after)
                else:
                    forward["starredItems"]["delete"].append(sid)
                if before is not None:
                    inverse["starredItems"]["upsert"].append(before)
                else:
                    inverse["starredItems"]["delete"].append(sid)

        # Tag colors
        tag_color_changes = db.execute("SELECT * FROM _lt_delta_tag_colors").fetchall()
        if tag_color_changes:
            changed_tags = [row["tag"] for row in tag_color_changes]
            after_tag_colors: dict[str, sqlite3.Row] = {}
            for chunk in _chunks(changed_tags):
                placeholders = ",".join("?" * len(chunk))
                for r in db.execute(
                    f"SELECT * FROM tag_colors WHERE tag IN ({placeholders})", tuple(chunk)
                ).fetchall():
                    after_tag_colors[r["tag"]] = r
            for row in tag_color_changes:
                tag_key = row["tag"]
                before = tag_color_dto(row) if row["existed"] else None
                after_row = after_tag_colors.get(tag_key)
                after = tag_color_dto(after_row) if after_row is not None else None
                if before == after:
                    continue
                if after is not None:
                    forward["tagColors"]["upsert"].append(after)
                else:
                    forward["tagColors"]["delete"].append(tag_key)
                if before is not None:
                    inverse["tagColors"]["upsert"].append(before)
                else:
                    inverse["tagColors"]["delete"].append(tag_key)

        self.forward = forward
        self.inverse = inverse
        return forward, inverse


@contextmanager
def capture_delta(db: sqlite3.Connection) -> Iterator[DeltaRecorder]:
    _teardown_capture(db)
    for statement in _CAPTURE_SETUP:
        db.execute(statement)
    recorder = DeltaRecorder(db)
    try:
        yield recorder
        recorder.finalize()
    finally:
        _teardown_capture(db)


def _delete_placement_ids_deepest_first(db: sqlite3.Connection, ids: list[str]) -> None:
    if not ids:
        return
    unique_ids = [pid for pid in dict.fromkeys(ids) if pid != ROOT_ID]
    if not unique_ids:
        return
    parent_by_id: dict[str, str | None] = {}
    for chunk in _chunks(unique_ids):
        placeholders = ",".join("?" * len(chunk))
        for row in db.execute(
            f"SELECT id, parent_placement_id FROM placements WHERE id IN ({placeholders})",
            tuple(chunk),
        ).fetchall():
            parent_by_id[row["id"]] = row["parent_placement_id"]
    ordered = _order_placement_deletes_deepest_first(list(parent_by_id.items()))
    for pid in ordered:
        db.execute("DELETE FROM placements WHERE id = ?", (pid,))


def apply_delta(db: sqlite3.Connection, delta: dict[str, Any]) -> None:
    timestamp = now()
    has_backlinks_field = "backlinks" in delta
    backlinks_delta = delta.get("backlinks") if has_backlinks_field else None

    # 1. Backlink deletions (before node deletions).
    if isinstance(backlinks_delta, dict):
        delete_sources = backlinks_delta.get("deleteSources") or []
        for chunk in _chunks(list(delete_sources)):
            placeholders = ",".join("?" * len(chunk))
            db.execute(
                f"DELETE FROM backlinks WHERE source_node_id IN ({placeholders})",
                tuple(chunk),
            )
        delete_rows = backlinks_delta.get("delete") or []
        if delete_rows:
            db.executemany(
                "DELETE FROM backlinks WHERE source_node_id = ? AND target_node_id = ? AND start_offset = ?",
                [
                    (row["source_node_id"], row["target_node_id"], row["start_offset"])
                    for row in delete_rows
                ],
            )

    # 1b. Attachment and starred item deletions (before node/placement deletions).
    starred_deletes = delta.get("starredItems", {}).get("delete") or []
    for chunk in _chunks(list(starred_deletes)):
        placeholders = ",".join("?" * len(chunk))
        db.execute(f"DELETE FROM starred_items WHERE id IN ({placeholders})", tuple(chunk))

    attachment_deletes = delta.get("attachments", {}).get("delete") or []
    for chunk in _chunks(list(attachment_deletes)):
        placeholders = ",".join("?" * len(chunk))
        db.execute(f"DELETE FROM attachments WHERE id IN ({placeholders})", tuple(chunk))

    # 2. Structural deletions in child-before-parent order.
    placement_deletes = delta.get("placements", {}).get("delete") or []
    if placement_deletes:
        _delete_placement_ids_deepest_first(db, list(placement_deletes))

    edge_deletes = delta.get("edges", {}).get("delete") or []
    for chunk in _chunks(list(edge_deletes)):
        placeholders = ",".join("?" * len(chunk))
        db.execute(f"DELETE FROM child_edges WHERE id IN ({placeholders})", tuple(chunk))

    node_deletes = delta.get("nodes", {}).get("delete") or []
    for chunk in _chunks(list(node_deletes)):
        placeholders = ",".join("?" * len(chunk))
        if not has_backlinks_field:
            db.execute(
                f"DELETE FROM backlinks WHERE source_node_id IN ({placeholders}) "
                f"OR target_node_id IN ({placeholders})",
                tuple(chunk) + tuple(chunk),
            )
        db.execute(f"DELETE FROM nodes WHERE id IN ({placeholders})", tuple(chunk))

    # 3. Node upserts.
    node_upserts = delta.get("nodes", {}).get("upsert") or []
    if node_upserts:
        db.executemany(
            "INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, column_width, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET "
            "text_json = excluded.text_json, "
            "note_json = excluded.note_json, "
            "completed_at = excluded.completed_at, "
            "layout_mode = excluded.layout_mode, "
            "column_width = excluded.column_width, "
            "created_at = excluded.created_at, "
            "updated_at = excluded.updated_at",
            [
                (
                    node["id"],
                    json.dumps(node["text"]),
                    json.dumps(node["note"]),
                    node.get("completedAt"),
                    node.get("layoutMode", "list"),
                    node.get("columnWidth"),
                    node.get("createdAt") or timestamp,
                    node.get("updatedAt") or timestamp,
                )
                for node in node_upserts
            ],
        )

    # 4. Child edge upserts (park ranks if updating multiple to avoid UNIQUE collisions).
    edge_upserts = delta.get("edges", {}).get("upsert") or []
    if edge_upserts:
        if len(edge_upserts) > 1:
            edge_ids = [edge["id"] for edge in edge_upserts]
            for chunk in _chunks(edge_ids):
                placeholders = ",".join("?" * len(chunk))
                db.execute(
                    f"UPDATE child_edges SET rank = '__tmp_r_' || id WHERE id IN ({placeholders})",
                    tuple(chunk),
                )
        db.executemany(
            "INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET "
            "parent_node_id = excluded.parent_node_id, "
            "child_node_id = excluded.child_node_id, "
            "rank = excluded.rank, "
            "updated_at = excluded.updated_at",
            [
                (
                    edge["id"],
                    edge["parentNodeId"],
                    edge["childNodeId"],
                    edge["rank"],
                    timestamp,
                    timestamp,
                )
                for edge in edge_upserts
            ],
        )

    # 5. Placement upserts in parent-before-child order.
    placement_upserts = [
        p for p in (delta.get("placements", {}).get("upsert") or []) if p.get("kind") != "root"
    ]
    if placement_upserts:
        upsert_ids = {p["id"] for p in placement_upserts}
        existing_ids: set[str] = set()
        for chunk in _chunks(list(upsert_ids)):
            placeholders = ",".join("?" * len(chunk))
            for row in db.execute(
                f"SELECT id FROM placements WHERE id IN ({placeholders})", tuple(chunk)
            ).fetchall():
                existing_ids.add(row["id"])
        if existing_ids and len(placement_upserts) > 1:
            for chunk in _chunks(list(existing_ids)):
                placeholders = ",".join("?" * len(chunk))
                db.execute(
                    f"UPDATE placements SET rank = '__tmp_r_' || id WHERE id IN ({placeholders})",
                    tuple(chunk),
                )
        ready = set(existing_ids)
        remaining = list(placement_upserts)
        while remaining:
            next_remaining: list[dict[str, Any]] = []
            batch: list[tuple[Any, ...]] = []
            batch_ids: list[str] = []
            for placement in remaining:
                parent = placement.get("parentPlacementId")
                if not parent or parent == ROOT_ID or parent not in upsert_ids or parent in ready:
                    batch.append((
                        placement["id"],
                        placement["parentPlacementId"],
                        placement["nodeId"],
                        placement.get("childEdgeId"),
                        placement["kind"],
                        placement["rank"],
                        int(bool(placement.get("collapsed", False))),
                        timestamp,
                        timestamp,
                    ))
                    batch_ids.append(placement["id"])
                else:
                    next_remaining.append(placement)
            if not batch:
                raise HTTPException(500, "History contains a placement cycle")
            db.executemany(
                "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, "
                "is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(id) DO UPDATE SET "
                "parent_placement_id = excluded.parent_placement_id, "
                "node_id = excluded.node_id, "
                "child_edge_id = excluded.child_edge_id, "
                "kind = excluded.kind, "
                "rank = excluded.rank, "
                "is_collapsed = excluded.is_collapsed, "
                "updated_at = excluded.updated_at",
                batch,
            )
            ready.update(batch_ids)
            remaining = next_remaining

    # 6. Backlink insertions (or rebuild if backlinks field was omitted).
    if isinstance(backlinks_delta, dict):
        insert_rows = backlinks_delta.get("insert") or []
        if insert_rows:
            db.executemany(
                "INSERT OR REPLACE INTO backlinks(source_node_id, target_node_id, start_offset, "
                "end_offset, display_text) VALUES (?, ?, ?, ?, ?)",
                [
                    (
                        row["source_node_id"],
                        row["target_node_id"],
                        row["start_offset"],
                        row["end_offset"],
                        row["display_text"],
                    )
                    for row in insert_rows
                ],
            )
    else:
        rebuilt_ids = [node["id"] for node in node_upserts]
        if rebuilt_ids:
            rebuild_backlinks_many(db, rebuilt_ids)

    # 7. Attachment and starred item upserts (after nodes and placements exist).
    attachment_upserts = delta.get("attachments", {}).get("upsert") or []
    if attachment_upserts:
        db.executemany(
            "INSERT INTO attachments(id, node_id, filename, mime_type, size_bytes, "
            "storage_name, display_width, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET "
            "node_id = excluded.node_id, "
            "filename = excluded.filename, "
            "mime_type = excluded.mime_type, "
            "size_bytes = excluded.size_bytes, "
            "storage_name = excluded.storage_name, "
            "display_width = excluded.display_width, "
            "created_at = excluded.created_at",
            [
                (
                    att["id"],
                    att["nodeId"],
                    att["filename"],
                    att["mimeType"],
                    att["sizeBytes"],
                    att["storageName"],
                    att.get("displayWidth"),
                    att.get("createdAt") or timestamp,
                )
                for att in attachment_upserts
            ],
        )

    starred_upserts = delta.get("starredItems", {}).get("upsert") or []
    if starred_upserts:
        db.executemany(
            "INSERT INTO starred_items(id, kind, placement_id, query, label, rank, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET "
            "kind = excluded.kind, "
            "placement_id = excluded.placement_id, "
            "query = excluded.query, "
            "label = excluded.label, "
            "rank = excluded.rank, "
            "created_at = excluded.created_at",
            [
                (
                    item["id"],
                    item["kind"],
                    item.get("placementId"),
                    item.get("query", ""),
                    item.get("label", ""),
                    item.get("rank", 0),
                    item.get("createdAt") or timestamp,
                )
                for item in starred_upserts
            ],
        )

    tag_color_deletes = delta.get("tagColors", {}).get("delete") or []
    for chunk in _chunks(list(tag_color_deletes)):
        placeholders = ",".join("?" * len(chunk))
        db.execute(f"DELETE FROM tag_colors WHERE tag IN ({placeholders})", tuple(chunk))

    tag_color_upserts = delta.get("tagColors", {}).get("upsert") or []
    if tag_color_upserts:
        db.executemany(
            "INSERT INTO tag_colors(tag, color, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(tag) DO UPDATE SET "
            "color = excluded.color, "
            "updated_at = excluded.updated_at",
            [
                (
                    entry["tag"],
                    entry["color"],
                    entry.get("updatedAt") or timestamp,
                )
                for entry in tag_color_upserts
            ],
        )


def restore_snapshot(db: sqlite3.Connection, data: dict[str, Any]) -> None:
    """Restore a legacy full-workspace history snapshot."""
    db.execute("DELETE FROM placements WHERE kind <> 'root'")
    db.execute("DELETE FROM child_edges")
    db.execute("DELETE FROM nodes")
    timestamp = now()
    for node in data.get("nodes", []):
        db.execute(
            "INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, column_width, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                node["id"],
                json.dumps(node["text"]),
                json.dumps(node["note"]),
                node.get("completedAt"),
                node.get("layoutMode", "list"),
                node.get("columnWidth"),
                node.get("createdAt") or timestamp,
                node.get("updatedAt") or timestamp,
            ),
        )
    if "backlinks" in data:
        db.executemany(
            "INSERT INTO backlinks(source_node_id, target_node_id, start_offset, end_offset, display_text) "
            "VALUES (:source_node_id, :target_node_id, :start_offset, :end_offset, :display_text)",
            data["backlinks"],
        )
    else:
        for node in data.get("nodes", []):
            rebuild_backlinks(db, node["id"])
    for edge in data.get("edges", []):
        db.execute(
            "INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (
                edge["id"],
                edge["parentNodeId"],
                edge["childNodeId"],
                edge["rank"],
                timestamp,
                timestamp,
            ),
        )
    placements = list(data.get("placements", []))
    inserted: set[str] = set()
    while placements:
        remaining = []
        for placement in placements:
            if placement["kind"] == "root":
                continue
            parent = placement.get("parentPlacementId")
            if not parent or parent == ROOT_ID or parent in inserted:
                db.execute(
                    "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, "
                    "is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        placement["id"],
                        placement["parentPlacementId"],
                        placement["nodeId"],
                        placement.get("childEdgeId"),
                        placement["kind"],
                        placement["rank"],
                        int(placement.get("collapsed", False)),
                        timestamp,
                        timestamp,
                    ),
                )
                inserted.add(placement["id"])
            else:
                remaining.append(placement)
        if len(remaining) == len(placements):
            raise HTTPException(500, "History contains a placement cycle")
        placements = remaining


def apply_history_payload(db: sqlite3.Connection, payload: dict[str, Any]) -> None:
    if is_delta_payload(payload):
        apply_delta(db, payload)
    else:
        restore_snapshot(db, payload)
