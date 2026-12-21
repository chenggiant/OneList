"""Versioned local-first storage and commands for LoomTree."""

from __future__ import annotations

import json
import os
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent.parent
DATABASE = Path(os.environ.get("LOOMTREE_DB", ROOT / "data" / "loomtree.sqlite3"))
TESTING = os.environ.get("APP_ENV") == "test"
ROOT_ID = "home"
VERSION = 2

SCHEMA = """
CREATE TABLE IF NOT EXISTS schema_versions (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY, text_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
  note_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}', completed_at TEXT NULL,
  layout_mode TEXT NOT NULL DEFAULT 'list', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS child_edges (
  id TEXT PRIMARY KEY, parent_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  child_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE, rank TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK (parent_node_id <> child_node_id), UNIQUE(parent_node_id, child_node_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS child_edges_parent_rank_idx ON child_edges(parent_node_id, rank);
CREATE INDEX IF NOT EXISTS child_edges_child_idx ON child_edges(child_node_id);
CREATE TABLE IF NOT EXISTS placements (
  id TEXT PRIMARY KEY, parent_placement_id TEXT REFERENCES placements(id) ON DELETE CASCADE,
  node_id TEXT REFERENCES nodes(id) ON DELETE CASCADE,
  child_edge_id TEXT REFERENCES child_edges(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('root', 'edge', 'mirror')), rank TEXT NOT NULL,
  is_collapsed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK ((kind = 'root' AND parent_placement_id IS NULL AND node_id IS NULL AND child_edge_id IS NULL)
    OR (kind = 'edge' AND parent_placement_id IS NOT NULL AND node_id IS NOT NULL AND child_edge_id IS NOT NULL)
    OR (kind = 'mirror' AND parent_placement_id IS NOT NULL AND node_id IS NOT NULL AND child_edge_id IS NULL)),
  UNIQUE(parent_placement_id, rank)
);
CREATE INDEX IF NOT EXISTS placements_parent_rank_idx ON placements(parent_placement_id, rank);
CREATE INDEX IF NOT EXISTS placements_node_idx ON placements(node_id);
CREATE INDEX IF NOT EXISTS placements_edge_idx ON placements(child_edge_id);
CREATE TABLE IF NOT EXISTS workspace (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  root_placement_id TEXT NOT NULL UNIQUE REFERENCES placements(id)
);
CREATE TABLE IF NOT EXISTS operations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, command_name TEXT NOT NULL,
  forward_ops_json TEXT NOT NULL, inverse_ops_json TEXT NOT NULL,
  before_cursor_json TEXT NOT NULL, after_cursor_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS history_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1), applied_sequence INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO history_state(singleton) VALUES (1);
CREATE TABLE IF NOT EXISTS backlinks (
  source_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  target_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  start_offset INTEGER NOT NULL, end_offset INTEGER NOT NULL,
  display_text TEXT NOT NULL DEFAULT '', PRIMARY KEY(source_node_id, target_node_id, start_offset)
);
CREATE INDEX IF NOT EXISTS backlinks_target_idx ON backlinks(target_node_id, source_node_id);
"""


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id() -> str:
    return uuid4().hex


def connect() -> sqlite3.Connection:
    DATABASE.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DATABASE)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    db.execute("PRAGMA journal_mode = WAL")
    db.execute("PRAGMA synchronous = NORMAL")
    migrate(db)
    return db


def migrate(db: sqlite3.Connection) -> None:
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()}
    legacy = "placements" in tables and "schema_versions" not in tables
    old_nodes: list[sqlite3.Row] = []
    old_placements: list[sqlite3.Row] = []
    if legacy:
        old_nodes = db.execute("SELECT id, text, data FROM nodes").fetchall()
        old_placements = db.execute("SELECT parent_node_id, node_id, rank, is_collapsed FROM placements ORDER BY parent_node_id, rank, id").fetchall()
        db.execute("PRAGMA foreign_keys = OFF")
        db.executescript("DROP TABLE IF EXISTS placements; DROP TABLE IF EXISTS child_edges; DROP TABLE IF EXISTS workspace; DROP TABLE IF EXISTS nodes;")
        db.execute("PRAGMA foreign_keys = ON")
    db.executescript(SCHEMA)
    timestamp = now()
    existing_workspace = db.execute("SELECT root_placement_id FROM workspace WHERE singleton = 1").fetchone()
    if existing_workspace and existing_workspace["root_placement_id"] != ROOT_ID:
        db.execute("PRAGMA foreign_keys = OFF")
        db.execute("UPDATE placements SET id = ? WHERE id = ?", (ROOT_ID, existing_workspace["root_placement_id"]))
        db.execute("UPDATE workspace SET root_placement_id = ? WHERE singleton = 1", (ROOT_ID,))
        db.execute("PRAGMA foreign_keys = ON")
    if not db.execute("SELECT 1 FROM workspace WHERE singleton = 1").fetchone():
        db.execute("INSERT INTO placements(id, kind, rank, created_at, updated_at) VALUES (?, 'root', 'a', ?, ?)", (ROOT_ID, timestamp, timestamp))
        db.execute("INSERT INTO workspace(singleton, root_placement_id) VALUES (1, ?)", (ROOT_ID,))
    if legacy:
        for old in old_nodes:
            doc = json.dumps({"text": old["text"], "marks": []})
            db.execute("INSERT INTO nodes(id, text_json, note_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", (old["id"], doc, doc, timestamp, timestamp))
        placement_for_node: dict[str, str] = {}
        for old in old_placements:
            parent = placement_for_node.get(old["parent_node_id"], ROOT_ID)
            placement_id = new_id()
            placement_for_node[old["node_id"]] = placement_id
            db.execute("INSERT INTO placements(id, parent_placement_id, node_id, kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, 'mirror', ?, ?, ?, ?)", (placement_id, parent, old["node_id"], old["rank"], old["is_collapsed"], timestamp, timestamp))
        for parent_id, child_id, rank in [(r["parent_node_id"], r["node_id"], r["rank"]) for r in old_placements if r["parent_node_id"]]:
            edge_id = new_id()
            db.execute("INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", (edge_id, parent_id, child_id, rank, timestamp, timestamp))
            db.execute("UPDATE placements SET child_edge_id = ?, kind = 'edge' WHERE id = ?", (edge_id, placement_for_node[child_id]))
    if not db.execute("SELECT 1 FROM schema_versions WHERE version = ?", (VERSION,)).fetchone():
        db.execute("INSERT INTO schema_versions(version, applied_at) VALUES (?, ?)", (VERSION, now()))
    db.commit()


@contextmanager
def transaction() -> Iterator[sqlite3.Connection]:
    db = connect()
    try:
        db.execute("BEGIN IMMEDIATE")
        yield db
        db.commit()
    except BaseException:
        db.rollback()
        raise
    finally:
        db.close()


def snapshot(db: sqlite3.Connection) -> dict[str, Any]:
    root = db.execute("SELECT root_placement_id FROM workspace WHERE singleton = 1").fetchone()["root_placement_id"]
    nodes = [{"id": row["id"], "text": json.loads(row["text_json"]), "note": json.loads(row["note_json"]), "completedAt": row["completed_at"], "layoutMode": row["layout_mode"]} for row in db.execute("SELECT * FROM nodes ORDER BY id")]
    placements = [{"id": row["id"], "parentPlacementId": row["parent_placement_id"], "nodeId": row["node_id"], "childEdgeId": row["child_edge_id"], "kind": row["kind"], "rank": row["rank"], "collapsed": bool(row["is_collapsed"])} for row in db.execute("SELECT * FROM placements ORDER BY parent_placement_id, rank, id")]
    edges = [{"id": row["id"], "parentNodeId": row["parent_node_id"], "childNodeId": row["child_node_id"], "rank": row["rank"]} for row in db.execute("SELECT * FROM child_edges ORDER BY parent_node_id, rank, id")]
    return {"version": VERSION, "rootPlacementId": root, "nodes": nodes, "placements": placements, "edges": edges}


def ensure_node(db: sqlite3.Connection, node_id: str | None = None, text: str = "") -> str:
    node_id = node_id or new_id()
    if not db.execute("SELECT 1 FROM nodes WHERE id = ?", (node_id,)).fetchone():
        timestamp = now()
        doc = json.dumps({"text": text, "marks": []})
        empty = json.dumps({"text": "", "marks": []})
        db.execute("INSERT INTO nodes(id, text_json, note_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", (node_id, doc, empty, timestamp, timestamp))
    return node_id


def next_rank(db: sqlite3.Connection, parent_id: str, requested: str) -> str:
    if not db.execute("SELECT 1 FROM placements WHERE parent_placement_id = ? AND rank = ?", (parent_id, requested)).fetchone():
        return requested
    suffix = "a"
    while db.execute("SELECT 1 FROM placements WHERE parent_placement_id = ? AND rank = ?", (parent_id, requested + suffix)).fetchone():
        suffix += "a"
    return requested + suffix


def insert_placement(db: sqlite3.Connection, node_id: str, parent_id: str, rank: str,
                     edge_id: str | None = None, kind: str = "mirror", collapsed: bool = False,
                     placement_id: str | None = None) -> str:
    rank = next_rank(db, parent_id, rank)
    if not db.execute("SELECT 1 FROM placements WHERE id = ?", (parent_id,)).fetchone():
        raise HTTPException(400, "Unknown parent placement")
    if db.execute("SELECT 1 FROM placements WHERE parent_placement_id = ? AND rank = ?", (parent_id, rank)).fetchone():
        raise HTTPException(409, "Rank already exists under parent")
    placement_id = placement_id or new_id()
    timestamp = now()
    db.execute("INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", (placement_id, parent_id, node_id, edge_id, kind, rank, int(collapsed), timestamp, timestamp))
    materialize_children(db, node_id, placement_id)
    return placement_id


def materialize_children(db: sqlite3.Connection, node_id: str, parent_placement_id: str) -> None:
    for edge in db.execute("SELECT * FROM child_edges WHERE parent_node_id = ? ORDER BY rank, id", (node_id,)).fetchall():
        if db.execute("SELECT 1 FROM placements WHERE child_edge_id = ? AND parent_placement_id = ?", (edge["id"], parent_placement_id)).fetchone():
            continue
        placement_id = new_id()
        timestamp = now()
        db.execute("INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, created_at, updated_at) VALUES (?, ?, ?, ?, 'edge', ?, ?, ?)", (placement_id, parent_placement_id, edge["child_node_id"], edge["id"], edge["rank"], timestamp, timestamp))
        materialize_children(db, edge["child_node_id"], placement_id)


def descendants(db: sqlite3.Connection, start: str) -> set[str]:
    result = {start}
    while True:
        size = len(result)
        for row in db.execute("SELECT child_node_id FROM child_edges WHERE parent_node_id IN (%s)" % ",".join("?" * len(result)), tuple(result)):
            result.add(row[0])
        if len(result) == size:
            return result


def create_edge(db: sqlite3.Connection, parent_node_id: str, child_node_id: str, rank: str) -> str:
    if parent_node_id in descendants(db, child_node_id):
        raise HTTPException(400, "Cannot attach a node below its own descendant")
    edge_id = new_id()
    timestamp = now()
    db.execute("INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", (edge_id, parent_node_id, child_node_id, rank, timestamp, timestamp))
    for parent in db.execute("SELECT id FROM placements WHERE node_id = ?", (parent_node_id,)).fetchall():
        placement_id = new_id()
        db.execute("INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, created_at, updated_at) VALUES (?, ?, ?, ?, 'edge', ?, ?, ?)", (placement_id, parent["id"], child_node_id, edge_id, rank, timestamp, timestamp))
        materialize_children(db, child_node_id, placement_id)
    return edge_id


def delete_occurrence(db: sqlite3.Connection, placement_id: str) -> None:
    if placement_id == ROOT_ID:
        raise HTTPException(400, "Cannot delete root placement")
    row = db.execute("SELECT child_edge_id FROM placements WHERE id = ?", (placement_id,)).fetchone()
    if row and row["child_edge_id"]:
        db.execute("DELETE FROM child_edges WHERE id = ?", (row["child_edge_id"],))
    else:
        db.execute("DELETE FROM placements WHERE id = ?", (placement_id,))


def rebuild_backlinks(db: sqlite3.Connection, source_node_id: str) -> None:
    db.execute("DELETE FROM backlinks WHERE source_node_id = ?", (source_node_id,))
    source = db.execute("SELECT text_json FROM nodes WHERE id = ?", (source_node_id,)).fetchone()
    if not source:
        return
    text = json.loads(source["text_json"]).get("text", "")
    for match in re.finditer(r"\[\[([^]]+)\]\]", text):
        target = db.execute("SELECT id FROM nodes WHERE lower(json_extract(text_json, '$.text')) = lower(?) LIMIT 1", (match.group(1),)).fetchone()
        if target:
            db.execute("INSERT OR IGNORE INTO backlinks(source_node_id, target_node_id, start_offset, end_offset, display_text) VALUES (?, ?, ?, ?, ?)", (source_node_id, target["id"], match.start(), match.end(), match.group(0)))


def clone_node_graph(db: sqlite3.Connection, node_id: str) -> str:
    source = db.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
    if not source:
        raise HTTPException(400, "Unknown node")
    clone_id = new_id()
    timestamp = now()
    db.execute("INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (clone_id, source["text_json"], source["note_json"], source["completed_at"], source["layout_mode"], timestamp, timestamp))
    for edge in db.execute("SELECT * FROM child_edges WHERE parent_node_id = ? ORDER BY rank", (node_id,)).fetchall():
        child_clone = clone_node_graph(db, edge["child_node_id"])
        db.execute("INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", (new_id(), clone_id, child_clone, edge["rank"], timestamp, timestamp))
    return clone_id


def restore_snapshot(db: sqlite3.Connection, data: dict[str, Any]) -> None:
    db.execute("DELETE FROM placements WHERE kind <> 'root'")
    db.execute("DELETE FROM child_edges")
    db.execute("DELETE FROM nodes")
    timestamp = now()
    for node in data.get("nodes", []):
        db.execute("INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (node["id"], json.dumps(node["text"]), json.dumps(node["note"]), node.get("completedAt"), node.get("layoutMode", "list"), timestamp, timestamp))
    for edge in data.get("edges", []):
        db.execute("INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", (edge["id"], edge["parentNodeId"], edge["childNodeId"], edge["rank"], timestamp, timestamp))
    placements = list(data.get("placements", []))
    inserted: set[str] = set()
    while placements:
        remaining = []
        for placement in placements:
            if placement["kind"] == "root":
                continue
            parent = placement.get("parentPlacementId")
            if not parent or parent == ROOT_ID or parent in inserted:
                db.execute("INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", (placement["id"], placement["parentPlacementId"], placement["nodeId"], placement.get("childEdgeId"), placement["kind"], placement["rank"], int(placement.get("collapsed", False)), timestamp, timestamp))
                inserted.add(placement["id"])
            else:
                remaining.append(placement)
        if len(remaining) == len(placements):
            raise HTTPException(500, "History contains a placement cycle")
        placements = remaining


def history_result(db: sqlite3.Connection, sequence: int, redo: bool) -> dict[str, Any]:
    row = db.execute("SELECT * FROM operations WHERE sequence = ?", (sequence,)).fetchone()
    if not row:
        return {"snapshot": snapshot(db), "cursor": {"placementId": None, "start": 0, "end": 0}}
    payload = json.loads(row["forward_ops_json"] if redo else row["inverse_ops_json"])
    restore_snapshot(db, payload)
    applied = sequence if redo else sequence - 1
    db.execute("UPDATE history_state SET applied_sequence = ? WHERE singleton = 1", (applied,))
    cursor = json.loads(row["after_cursor_json"] if redo else row["before_cursor_json"])
    return {"snapshot": snapshot(db), "cursor": cursor}

def execute_command(db: sqlite3.Connection, command: dict[str, Any]) -> dict[str, Any]:
    before_snapshot = snapshot(db)
    before_cursor = json.loads(json.dumps(command.get("cursor") or {"placementId": command.get("placementId"), "start": 0, "end": 0}))
    op = command.get("op")
    placement_id = command.get("placementId")
    if op == "splitPlacement":
        row = db.execute("SELECT p.node_id, p.parent_placement_id, p.rank, n.text_json FROM placements p JOIN nodes n ON n.id = p.node_id WHERE p.id = ?", (command["placementId"],)).fetchone()
        if not row:
            raise HTTPException(400, "Unknown placement")
        document = json.loads(row["text_json"])
        offset = max(0, min(int(command["offset"]), len(document.get("text", ""))))
        text = document.get("text", "")
        document["text"] = text[:offset]
        db.execute("UPDATE nodes SET text_json = ?, updated_at = ? WHERE id = ?", (json.dumps(document), now(), row["node_id"]))
        child_id = ensure_node(db, command.get("newNodeId"), text=text[offset:])
        placement_id = insert_placement(db, child_id, command["parentPlacementId"], command["rank"], placement_id=command.get("newPlacementId"))
    elif op == "createPlacement":
        parent = db.execute("SELECT node_id FROM placements WHERE id = ?", (command["parentPlacementId"],)).fetchone()
        if not parent:
            raise HTTPException(400, "Unknown parent placement")
        raw_text = command.get("text", "")
        if isinstance(raw_text, dict):
            raw_text = raw_text.get("text", "")
        node_id = ensure_node(db, text=raw_text)
        if parent["node_id"]:
            create_edge(db, parent["node_id"], node_id, command["rank"])
            row = db.execute("SELECT id FROM placements WHERE parent_placement_id = ? AND node_id = ? ORDER BY id DESC LIMIT 1", (command["parentPlacementId"], node_id)).fetchone()
            placement_id = row["id"]
        else:
            placement_id = insert_placement(db, node_id, command["parentPlacementId"], command["rank"], collapsed=bool(command.get("collapsed", False)))
    elif op == "editText":
        if not db.execute("SELECT 1 FROM nodes WHERE id = ?", (command["nodeId"],)).fetchone():
            raise HTTPException(400, "Unknown node")
        db.execute("UPDATE nodes SET text_json = ?, updated_at = ? WHERE id = ?", (json.dumps(command["text"]), now(), command["nodeId"]))
        rebuild_backlinks(db, command["nodeId"])
    elif op == "editNote":
        if not db.execute("SELECT 1 FROM nodes WHERE id = ?", (command["nodeId"],)).fetchone():
            raise HTTPException(400, "Unknown node")
        db.execute("UPDATE nodes SET note_json = ?, updated_at = ? WHERE id = ?", (json.dumps(command["note"]), now(), command["nodeId"]))
    elif op == "toggleCompleted":
        row = db.execute("SELECT completed_at FROM nodes WHERE id = ?", (command["nodeId"],)).fetchone()
        if not row:
            raise HTTPException(400, "Unknown node")
        db.execute("UPDATE nodes SET completed_at = ?, updated_at = ? WHERE id = ?", (None if row["completed_at"] else now(), now(), command["nodeId"]))
    elif op == "setLayoutMode":
        if command["layoutMode"] not in {"list", "board"}:
            raise HTTPException(400, "Invalid layout mode")
        db.execute("UPDATE nodes SET layout_mode = ?, updated_at = ? WHERE id = ?", (command["layoutMode"], now(), command["nodeId"]))
    elif op == "createMirror":
        parent = db.execute("SELECT node_id FROM placements WHERE id = ?", (command["parentPlacementId"],)).fetchone()
        if not parent:
            raise HTTPException(400, "Unknown mirror destination")
        if parent["node_id"] is not None and parent["node_id"] in descendants(db, command["nodeId"]):
            raise HTTPException(400, "Cannot mirror a node into its own descendant")
        placement_id = insert_placement(db, command["nodeId"], command["parentPlacementId"], command["rank"], kind="mirror")
    elif op == "detachMirror":
        row = db.execute("SELECT node_id FROM placements WHERE id = ?", (command["placementId"],)).fetchone()
        if not row:
            raise HTTPException(400, "Unknown placement")
        clone_id = clone_node_graph(db, row["node_id"])
        db.execute("UPDATE placements SET node_id = ?, kind = 'mirror', child_edge_id = NULL WHERE id = ?", (clone_id, command["placementId"]))
        placement_id = command["placementId"]
    elif op == "rebuildBacklinks":
        rebuild_backlinks(db, command["nodeId"])
    elif op == "setCollapsed":
        db.execute("UPDATE placements SET is_collapsed = ?, updated_at = ? WHERE id = ?", (int(bool(command["value"])), now(), placement_id))
    elif op == "movePlacement":
        row = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
        parent = db.execute("SELECT node_id FROM placements WHERE id = ?", (command["parentPlacementId"],)).fetchone()
        if not row or not parent or command["parentPlacementId"] == placement_id:
            raise HTTPException(400, "Invalid move")
        if row["child_edge_id"]:
            if parent["node_id"] is not None:
                db.execute("UPDATE child_edges SET parent_node_id = ?, rank = ?, updated_at = ? WHERE id = ?", (parent["node_id"], command["rank"], now(), row["child_edge_id"]))
                db.execute("UPDATE placements SET parent_placement_id = (SELECT id FROM placements WHERE node_id = ? LIMIT 1), rank = ? WHERE child_edge_id = ?", (parent["node_id"], command["rank"], row["child_edge_id"]))
            else:
                db.execute("DELETE FROM child_edges WHERE id = ?", (row["child_edge_id"],))
                insert_placement(db, row["node_id"], command["parentPlacementId"], command["rank"])
        else:
            db.execute("UPDATE placements SET parent_placement_id = ?, rank = ?, updated_at = ? WHERE id = ?", (command["parentPlacementId"], command["rank"], now(), placement_id))
    elif op == "deletePlacement":
        delete_occurrence(db, placement_id)
        placement_id = None
    else:
        raise HTTPException(400, "Unknown command")
    cursor = command.get("cursor") or {"placementId": placement_id, "start": 0, "end": 0}
    if op in {"createPlacement", "splitPlacement"}:
        cursor["placementId"] = placement_id
        cursor["start"] = 0
        cursor["end"] = 0
    after_snapshot = snapshot(db)
    applied = db.execute("SELECT applied_sequence FROM history_state WHERE singleton = 1").fetchone()["applied_sequence"]
    db.execute("DELETE FROM operations WHERE sequence > ?", (applied,))
    db.execute("INSERT INTO operations(id, command_name, forward_ops_json, inverse_ops_json, before_cursor_json, after_cursor_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (new_id(), op, json.dumps(after_snapshot), json.dumps(before_snapshot), json.dumps(before_cursor), json.dumps(cursor), now()))
    sequence = db.execute("SELECT last_insert_rowid()").fetchone()[0]
    db.execute("UPDATE history_state SET applied_sequence = ? WHERE singleton = 1", (sequence,))
    return {"snapshot": after_snapshot, "cursor": cursor}


def legacy_snapshot(db: sqlite3.Connection) -> dict[str, Any]:
    current = snapshot(db)
    by_id = {p["id"]: p for p in current["placements"]}
    node_rows = {n["id"]: n for n in current["nodes"]}
    legacy_nodes: dict[str, Any] = {"home": {"id": "home", "text": "Home", "children": []}}
    for placement in current["placements"]:
        if placement["kind"] == "root":
            continue
        node = node_rows[placement["nodeId"]]
        legacy_nodes[placement["id"]] = {"id": placement["id"], "text": node["text"].get("text", ""), "collapsed": placement["collapsed"], "children": []}
    for placement in current["placements"]:
        if placement["kind"] == "root":
            continue
        parent_id = placement["parentPlacementId"]
        parent_key = "home" if parent_id == ROOT_ID else parent_id
        if parent_key in legacy_nodes:
            legacy_nodes[parent_key]["children"].append(placement["id"])
    legacy_nodes["inbox"] = {"id": "inbox", "text": "Inbox", "children": []}
    return {"version": 1, "nodes": legacy_nodes, "inbox": "inbox", "trash": [], "showDone": True}


class SeedNode(BaseModel):
    key: str
    text: str
    collapsed: bool = False
    children: list["SeedNode"] = []


class SeedRequest(BaseModel):
    nodes: list[SeedNode]


app = FastAPI(title="LoomTree", docs_url=None if TESTING else "/docs")


@app.get("/api/workspace")
def get_workspace() -> dict[str, Any]:
    with transaction() as db:
        return snapshot(db)


@app.post("/api/import/plain")
def import_plain(body: dict[str, Any]) -> dict[str, Any]:
    lines = body.get("text")
    if not isinstance(lines, str):
        raise HTTPException(422, "Plain text is required")
    with transaction() as db:
        for line in lines.splitlines():
            indent = len(line) - len(line.lstrip())
            text = line.strip()
            if text:
                node_id = ensure_node(db, text=text)
                insert_placement(db, node_id, ROOT_ID, f"i{indent:04d}-{uuid4().hex[:8]}")
        return snapshot(db)


@app.post("/api/import/opml")
def import_opml(body: dict[str, Any]) -> dict[str, Any]:
    from xml.etree import ElementTree
    xml = body.get("opml")
    if not isinstance(xml, str):
        raise HTTPException(422, "OPML is required")
    try:
        root = ElementTree.fromstring(xml)
    except ElementTree.ParseError as error:
        raise HTTPException(422, "Invalid OPML") from error
    if root.tag != "opml":
        raise HTTPException(422, "Expected OPML document")
    with transaction() as db:
        for outline in root.findall("./body/outline"):
            text = outline.attrib.get("text", "")
            node_id = ensure_node(db, text=text)
            insert_placement(db, node_id, ROOT_ID, f"o-{uuid4().hex[:8]}")
        return snapshot(db)


@app.get("/api/export/plain", response_class=PlainTextResponse)
def export_plain() -> str:
    with transaction() as db:
        data = snapshot(db)
    nodes = {n["id"]: n for n in data["nodes"]}
    placements = {p["id"]: p for p in data["placements"]}
    children_by_parent: dict[str, list[dict[str, Any]]] = {}
    for placement in data["placements"]:
        if placement["parentPlacementId"]:
            children_by_parent.setdefault(placement["parentPlacementId"], []).append(placement)
    lines: list[str] = []
    def walk(parent: str, depth: int) -> None:
        for placement in sorted(children_by_parent.get(parent, []), key=lambda p: p["rank"]):
            node = nodes.get(placement["nodeId"])
            if not node:
                continue
            lines.append("  " * depth + node["text"]["text"])
            walk(placement["id"], depth + 1)
    walk(data["rootPlacementId"], 0)
    return "\\n".join(lines) + ("\\n" if lines else "")


@app.get("/api/export/opml", response_class=PlainTextResponse)
def export_opml() -> str:
    from xml.sax.saxutils import escape
    with transaction() as db:
        data = snapshot(db)
    nodes = {n["id"]: n for n in data["nodes"]}
    children_by_parent: dict[str, list[dict[str, Any]]] = {}
    for placement in data["placements"]:
        if placement["parentPlacementId"]:
            children_by_parent.setdefault(placement["parentPlacementId"], []).append(placement)
    def outline(parent: str) -> str:
        result = []
        for placement in sorted(children_by_parent.get(parent, []), key=lambda p: p["rank"]):
            node = nodes.get(placement["nodeId"])
            if not node:
                continue
            result.append(f'<outline text="{escape(node["text"]["text"])}">{outline(placement["id"])}</outline>')
        return "".join(result)
    return '<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><body>' + outline(data["rootPlacementId"]) + '</body></opml>'


@app.get("/api/outline")
def get_outline() -> dict[str, Any]:
    with transaction() as db:
        return legacy_snapshot(db)


@app.put("/api/outline")
def put_outline(tree: dict[str, Any]) -> dict[str, bool]:
    with transaction() as db:
        replace_legacy_tree(db, tree)
    return {"ok": True}


@app.post("/api/commands")
def commands(command: dict[str, Any]) -> dict[str, Any]:
    with transaction() as db:
        return execute_command(db, command)



@app.get("/api/nodes/{node_id}/backlinks")
def backlinks(node_id: str) -> list[dict[str, Any]]:
    with transaction() as db:
        return [dict(row) for row in db.execute("SELECT source_node_id, target_node_id, start_offset, end_offset, display_text FROM backlinks WHERE target_node_id = ? ORDER BY source_node_id, start_offset", (node_id,)).fetchall()]



@app.post("/api/history/undo")
def undo() -> dict[str, Any]:
    with transaction() as db:
        state = db.execute("SELECT applied_sequence FROM history_state WHERE singleton = 1").fetchone()
        return history_result(db, state["applied_sequence"], False)


@app.post("/api/history/redo")
def redo() -> dict[str, Any]:
    with transaction() as db:
        state = db.execute("SELECT applied_sequence FROM history_state WHERE singleton = 1").fetchone()
        next_row = db.execute("SELECT sequence FROM operations WHERE sequence > ? ORDER BY sequence LIMIT 1", (state["applied_sequence"],)).fetchone()
        return history_result(db, next_row["sequence"], True) if next_row else {"snapshot": snapshot(db), "cursor": {"placementId": None, "start": 0, "end": 0}}
def replace_legacy_tree(db: sqlite3.Connection, tree: dict[str, Any]) -> None:
    db.execute("DELETE FROM placements WHERE kind <> 'root'")
    db.execute("DELETE FROM child_edges")
    db.execute("DELETE FROM nodes")
    for key, item in tree.get("nodes", {}).items():
        if key == "home":
            continue
        ensure_node(db, key, item.get("text", ""))
    def add(item_id: str, parent_placement_id: str, rank: str) -> None:
        placement_id = insert_placement(db, item_id, parent_placement_id, rank, collapsed=bool(tree["nodes"][item_id].get("collapsed")))
        for index, child in enumerate(tree["nodes"][item_id].get("children", [])):
            add(child, placement_id, f"a{index:x}")
    for index, child in enumerate(tree.get("nodes", {}).get("home", {}).get("children", [])):
        add(child, ROOT_ID, f"a{index:x}")


if TESTING:
    @app.post("/api/test/reset")
    def reset() -> dict[str, bool]:
        with transaction() as db:
            db.execute("DELETE FROM placements WHERE kind <> 'root'")
            db.execute("DELETE FROM child_edges")
            db.execute("DELETE FROM nodes")
        return {"ok": True}

    @app.post("/api/test/seed")
    def seed(request: SeedRequest) -> dict[str, dict[str, str]]:
        placement_ids: dict[str, str] = {}
        node_ids: dict[str, str] = {}
        def add(db: sqlite3.Connection, item: SeedNode, parent_id: str, rank: str) -> None:
            if item.key in placement_ids:
                raise HTTPException(422, "Duplicate seed key")
            node_id = f"n_{item.key}_{new_id()[:8]}"
            node_ids[item.key] = node_id
            ensure_node(db, node_id, item.text)
            placement_ids[item.key] = insert_placement(db, node_id, parent_id, rank, collapsed=item.collapsed)
            for index, child in enumerate(item.children):
                add(db, child, placement_ids[item.key], f"a{index:x}")
        with transaction() as db:
            for index, item in enumerate(request.nodes):
                add(db, item, ROOT_ID, f"a{index:x}")
        return {"placementIds": placement_ids, "nodeIds": node_ids}
