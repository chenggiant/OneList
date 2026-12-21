"""Versioned local-first storage and commands for LoomTree."""

from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from fastapi import FastAPI, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from backend.documents import (
    DocumentError,
    backlink_entries,
    parse_rich_text,
    serialize_rich_text,
    split_rich_text,
    validate_cursor,
)
from backend.graph import (
    ROOT_ID,
    VERSION,
    create_mirror,
    create_node_occurrence,
    delete_placement,
    detach_placement,
    ensure_node,
    move_placement,
    new_id,
    now,
    seed_tree,
    set_collapsed,
)
from backend.migration import connect_database
from backend.search import search_workspace

ROOT = Path(__file__).resolve().parent.parent
TESTING = os.environ.get("APP_ENV") == "test"
PERSONAL_DATABASE = ROOT / "data" / "loomtree.sqlite3"
DATABASE = Path(os.environ.get("LOOMTREE_DB", PERSONAL_DATABASE))
if TESTING and DATABASE.resolve() == PERSONAL_DATABASE.resolve():
    raise RuntimeError("Set LOOMTREE_DB to an isolated test database")


def connect() -> sqlite3.Connection:
    return connect_database(DATABASE)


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


def store_text_document(db: sqlite3.Connection, node_id: str, document: dict[str, Any]) -> None:
    try:
        payload = serialize_rich_text(document)
    except DocumentError as error:
        raise HTTPException(400, str(error)) from error
    db.execute("UPDATE nodes SET text_json = ?, updated_at = ? WHERE id = ?", (payload, now(), node_id))


def load_node_document(db: sqlite3.Connection, node_id: str, column: str) -> dict[str, Any]:
    if column not in {"text_json", "note_json"}:
        raise ValueError("Unknown document column")
    row = db.execute("SELECT text_json, note_json FROM nodes WHERE id = ?", (node_id,)).fetchone()
    if not row:
        raise HTTPException(400, "Unknown node")
    try:
        return parse_rich_text(json.loads(row[column]))
    except (DocumentError, TypeError, ValueError) as error:
        raise HTTPException(400, "Stored document is invalid") from error


def rebuild_backlinks(db: sqlite3.Connection, source_node_id: str) -> None:
    db.execute("DELETE FROM backlinks WHERE source_node_id = ?", (source_node_id,))
    source = db.execute("SELECT text_json FROM nodes WHERE id = ?", (source_node_id,)).fetchone()
    if not source:
        return
    try:
        document = parse_rich_text(json.loads(source["text_json"]))
    except (DocumentError, TypeError, ValueError):
        return
    existing: set[str] = set()
    titles: dict[str, str] = {}
    for row in db.execute("SELECT id, text_json FROM nodes ORDER BY rowid").fetchall():
        existing.add(row["id"])
        try:
            title = json.loads(row["text_json"]).get("text")
        except (TypeError, ValueError, AttributeError):
            continue
        if isinstance(title, str):
            titles.setdefault(title.casefold(), row["id"])
    entries = backlink_entries(
        document,
        target_exists=existing.__contains__,
        resolve_title=lambda title: titles.get(title.casefold()),
    )
    for entry in entries:
        db.execute(
            "INSERT OR REPLACE INTO backlinks(source_node_id, target_node_id, start_offset, end_offset, display_text) VALUES (?, ?, ?, ?, ?)",
            (source_node_id, entry["target_node_id"], entry["start_offset"], entry["end_offset"], entry["display_text"]),
        )


def history_payload(db: sqlite3.Connection, workspace: dict[str, Any]) -> str:
    links = [dict(row) for row in db.execute("SELECT * FROM backlinks")]
    return json.dumps({**workspace, "backlinks": links})


def restore_snapshot(db: sqlite3.Connection, data: dict[str, Any]) -> None:
    db.execute("DELETE FROM placements WHERE kind <> 'root'")
    db.execute("DELETE FROM child_edges")
    db.execute("DELETE FROM nodes")
    timestamp = now()
    for node in data.get("nodes", []):
        db.execute("INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (node["id"], json.dumps(node["text"]), json.dumps(node["note"]), node.get("completedAt"), node.get("layoutMode", "list"), timestamp, timestamp))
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


def _typing_window_open(previous: str, current: str) -> bool:
    try:
        previous_at = datetime.fromisoformat(previous)
        current_at = datetime.fromisoformat(current)
        if previous_at.tzinfo is None:
            previous_at = previous_at.replace(tzinfo=timezone.utc)
        if current_at.tzinfo is None:
            current_at = current_at.replace(tzinfo=timezone.utc)
        elapsed_ms = (current_at - previous_at).total_seconds() * 1000
        return 0 <= elapsed_ms <= 700
    except ValueError:
        return False


def _command_occurrence(command: dict[str, Any]) -> str | None:
    placement_id = command.get("placementId")
    if placement_id is None:
        cursor = command.get("cursor")
        if isinstance(cursor, dict):
            placement_id = cursor.get("placementId")
    if placement_id is None:
        before = command.get("beforeCursor")
        if isinstance(before, dict):
            placement_id = before.get("placementId")
    return placement_id if isinstance(placement_id, str) else None


def history_result(db: sqlite3.Connection, sequence: int, redo: bool) -> dict[str, Any]:
    row = db.execute("SELECT * FROM operations WHERE sequence = ?", (sequence,)).fetchone()
    if not row:
        db.execute("DELETE FROM operation_typing WHERE sequence = ?", (sequence,))
        return {"snapshot": snapshot(db), "cursor": {"placementId": None, "start": 0, "end": 0}}
    payload = json.loads(row["forward_ops_json"] if redo else row["inverse_ops_json"])
    restore_snapshot(db, payload)
    applied = sequence
    if not redo:
        applied = db.execute(
            "SELECT COALESCE(MAX(sequence), 0) FROM operations WHERE sequence < ?", (sequence,)
        ).fetchone()[0]
    db.execute("DELETE FROM operation_typing WHERE sequence IN (?, ?)", (sequence, applied))
    db.execute("UPDATE history_state SET applied_sequence = ? WHERE singleton = 1", (applied,))
    cursor = json.loads(row["after_cursor_json"] if redo else row["before_cursor_json"])
    return {"snapshot": snapshot(db), "cursor": cursor}


def execute_command(db: sqlite3.Connection, command: dict[str, Any]) -> dict[str, Any]:
    op = command.get("op")
    typing_group = command.get("typingGroup")
    if typing_group is not None and not isinstance(typing_group, str):
        raise HTTPException(400, "typingGroup must be a string")
    before_payload = history_payload(db, snapshot(db))
    placement_id = command.get("placementId")
    raw_cursor = command.get("cursor")
    raw_before_cursor = command.get("beforeCursor")
    if raw_cursor is not None and not isinstance(raw_cursor, dict):
        raise HTTPException(400, "Invalid cursor")
    if raw_before_cursor is not None and not isinstance(raw_before_cursor, dict):
        raise HTTPException(400, "Invalid beforeCursor")
    after_cursor = (
        json.loads(json.dumps(raw_cursor))
        if raw_cursor is not None
        else {"placementId": placement_id, "start": 0, "end": 0}
    )
    before_cursor = (
        json.loads(json.dumps(raw_before_cursor))
        if raw_before_cursor is not None
        else json.loads(json.dumps(after_cursor))
    )
    if op == "splitPlacement":
        row = db.execute("SELECT p.node_id, p.parent_placement_id, p.rank, n.text_json FROM placements p JOIN nodes n ON n.id = p.node_id WHERE p.id = ?", (command["placementId"],)).fetchone()
        if not row:
            raise HTTPException(400, "Unknown placement")
        try:
            document = parse_rich_text(json.loads(row["text_json"]))
            if raw_before_cursor is not None:
                validate_cursor(before_cursor, document["text"], "beforeCursor")
            if raw_cursor is not None:
                validate_cursor(after_cursor, document["text"], "cursor")
            left_document, right_document = split_rich_text(document, command.get("offset"))
        except (DocumentError, TypeError, ValueError) as error:
            raise HTTPException(400, str(error)) from error
        store_text_document(db, row["node_id"], left_document)
        child_id = ensure_node(db, command.get("newNodeId"), text=right_document["text"])
        store_text_document(db, child_id, right_document)
        rebuild_backlinks(db, row["node_id"])
        rebuild_backlinks(db, child_id)
        placement_id = create_node_occurrence(
            db,
            child_id,
            command["parentPlacementId"],
            command["rank"],
            placement_id=command.get("newPlacementId"),
        )
    elif op == "createPlacement":
        raw_text = command.get("text", "")
        try:
            document = parse_rich_text(raw_text, allow_string=isinstance(raw_text, str), label="text")
        except DocumentError as error:
            raise HTTPException(400, str(error)) from error
        node_id = ensure_node(db, command.get("newNodeId"), text=document["text"])
        store_text_document(db, node_id, document)
        placement_id = create_node_occurrence(
            db,
            node_id,
            command["parentPlacementId"],
            command["rank"],
            placement_id=command.get("newPlacementId"),
            collapsed=bool(command.get("collapsed", False)),
        )
    elif op == "editText":
        node_id = command.get("nodeId")
        old_document = load_node_document(db, node_id, "text_json")
        try:
            new_document = parse_rich_text(command.get("text"), label="text")
            if raw_before_cursor is not None:
                validate_cursor(before_cursor, old_document["text"], "beforeCursor")
            if raw_cursor is not None:
                validate_cursor(after_cursor, new_document["text"], "cursor")
        except DocumentError as error:
            raise HTTPException(400, str(error)) from error
        store_text_document(db, node_id, new_document)
        rebuild_backlinks(db, node_id)
    elif op == "editNote":
        node_id = command.get("nodeId")
        old_note = load_node_document(db, node_id, "note_json")
        try:
            new_note = parse_rich_text(command.get("note"), label="note")
            if raw_before_cursor is not None:
                validate_cursor(before_cursor, old_note["text"], "beforeCursor")
            if raw_cursor is not None:
                validate_cursor(after_cursor, new_note["text"], "cursor")
        except DocumentError as error:
            raise HTTPException(400, str(error)) from error
        payload = serialize_rich_text(new_note)
        db.execute("UPDATE nodes SET note_json = ?, updated_at = ? WHERE id = ?", (payload, now(), node_id))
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
        placement_id = create_mirror(
            db,
            command["nodeId"],
            command["parentPlacementId"],
            command["rank"],
        )
    elif op == "detachMirror":
        existing_nodes = {row["id"] for row in db.execute("SELECT id FROM nodes").fetchall()}
        placement_id = detach_placement(db, command["placementId"])
        for row in db.execute("SELECT id FROM nodes").fetchall():
            if row["id"] not in existing_nodes:
                rebuild_backlinks(db, row["id"])
    elif op == "rebuildBacklinks":
        rebuild_backlinks(db, command["nodeId"])
    elif op == "setCollapsed":
        set_collapsed(db, placement_id, command.get("value", False))
    elif op == "movePlacement":
        placement_id = move_placement(
            db,
            placement_id,
            command["parentPlacementId"],
            command["rank"],
        )
    elif op == "deletePlacement":
        delete_placement(db, placement_id, command.get("mode", "location"))
        placement_id = None
    else:
        raise HTTPException(400, "Unknown command")
    cursor = after_cursor
    if op in {"createPlacement", "splitPlacement"}:
        cursor["placementId"] = placement_id
        cursor["start"] = 0
        cursor["end"] = 0
    after_snapshot = snapshot(db)
    applied = db.execute("SELECT applied_sequence FROM history_state WHERE singleton = 1").fetchone()["applied_sequence"]
    db.execute("DELETE FROM operation_typing WHERE sequence > ?", (applied,))
    db.execute("DELETE FROM operations WHERE sequence > ?", (applied,))
    field = "text" if op == "editText" else "note"
    occurrence = _command_occurrence(command)
    current_time = now()
    coalesced = False
    if typing_group is not None and op in {"editText", "editNote"} and applied > 0:
        previous = db.execute(
            "SELECT o.command_name, o.created_at, t.typing_group, t.field, t.node_id, t.placement_key "
            "FROM operations o JOIN operation_typing t ON t.sequence = o.sequence WHERE o.sequence = ?",
            (applied,),
        ).fetchone()
        if (
            previous
            and previous["command_name"] == op
            and previous["typing_group"] == typing_group
            and previous["field"] == field
            and previous["node_id"] == command.get("nodeId")
            and previous["placement_key"] == occurrence
            and _typing_window_open(previous["created_at"], current_time)
        ):
            db.execute(
                "UPDATE operations SET forward_ops_json = ?, after_cursor_json = ?, created_at = ? WHERE sequence = ?",
                (history_payload(db, after_snapshot), json.dumps(cursor), current_time, applied),
            )
            sequence = applied
            coalesced = True
    if not coalesced:
        db.execute("INSERT INTO operations(id, command_name, forward_ops_json, inverse_ops_json, before_cursor_json, after_cursor_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (new_id(), op, history_payload(db, after_snapshot), before_payload, json.dumps(before_cursor), json.dumps(cursor), current_time))
        sequence = db.execute("SELECT last_insert_rowid()").fetchone()[0]
        if typing_group is not None and op in {"editText", "editNote"}:
            db.execute(
                "INSERT INTO operation_typing(sequence, typing_group, field, node_id, placement_key) VALUES (?, ?, ?, ?, ?)",
                (sequence, typing_group, field, command.get("nodeId"), occurrence),
            )
    db.execute("UPDATE history_state SET applied_sequence = ? WHERE singleton = 1", (sequence,))
    return {"snapshot": after_snapshot, "cursor": cursor}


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


@app.get("/api/search")
def search(
    q: str = "",
    showCompleted: bool | None = None,
    show_completed: bool | None = None,
) -> dict[str, Any]:
    visible_completed = True
    if showCompleted is not None:
        visible_completed = showCompleted
    elif show_completed is not None:
        visible_completed = show_completed
    with transaction() as db:
        return search_workspace(db, q, show_completed=visible_completed)


@app.post("/api/import/plain")
def import_plain(body: dict[str, Any]) -> dict[str, Any]:
    from backend import interchange

    return interchange.import_plain(
        body,
        transaction=transaction,
        snapshot=snapshot,
        history_payload=history_payload,
        rebuild_backlinks=rebuild_backlinks,
        root_id=ROOT_ID,
    )


@app.post("/api/import/opml")
def import_opml(body: dict[str, Any]) -> dict[str, Any]:
    from backend import interchange

    return interchange.import_opml(
        body,
        transaction=transaction,
        snapshot=snapshot,
        history_payload=history_payload,
        rebuild_backlinks=rebuild_backlinks,
        root_id=ROOT_ID,
    )


@app.get("/api/export/plain", response_class=PlainTextResponse)
def export_plain() -> str:
    from backend import interchange

    with transaction() as db:
        data = snapshot(db)
    return interchange.export_plain(data)


@app.get("/api/export/opml", response_class=PlainTextResponse)
def export_opml() -> str:
    from backend import interchange

    with transaction() as db:
        data = snapshot(db)
    return interchange.export_opml(data)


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
        if next_row:
            return history_result(db, next_row["sequence"], True)
        db.execute("DELETE FROM operation_typing WHERE sequence = ?", (state["applied_sequence"],))
        return {"snapshot": snapshot(db), "cursor": {"placementId": None, "start": 0, "end": 0}}


if TESTING:
    @app.get("/api/outline")
    def outline() -> dict[str, Any]:
        placements = get_workspace()["placements"]
        nodes = {p["id"]: {"children": []} for p in placements}
        for placement in placements:
            parent = placement["parentPlacementId"]
            if parent is not None:
                nodes[parent]["children"].append(placement["id"])
        return {"nodes": nodes}

    @app.post("/api/test/reset")
    def reset() -> dict[str, bool]:
        with transaction() as db:
            db.execute("DELETE FROM operation_typing")
            db.execute("DELETE FROM operations")
            db.execute("UPDATE history_state SET applied_sequence = 0 WHERE singleton = 1")
            db.execute("DELETE FROM placements WHERE kind <> 'root'")
            db.execute("DELETE FROM child_edges")
            db.execute("DELETE FROM nodes")
        return {"ok": True}

    @app.post("/api/test/seed")
    def seed(request: SeedRequest) -> dict[str, dict[str, str]]:
        with transaction() as db:
            return seed_tree(db, request.nodes)
