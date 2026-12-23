"""Versioned local-first storage and commands for LoomTree."""

from __future__ import annotations

import base64
import json
import mimetypes
import os
import re
import shutil
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import unquote

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel

from backend.backlinks import rebuild_backlinks, rebuild_backlinks_many
from backend.documents import (
    DocumentError,
    parse_rich_text,
    serialize_rich_text,
    split_rich_text,
    utf16_length,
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
UPLOADS_DIR = DATABASE.parent / f"{DATABASE.stem}_uploads"
MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
SAFE_INLINE_IMAGE_TYPES = {"image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"}
if TESTING and DATABASE.resolve() == PERSONAL_DATABASE.resolve():
    raise RuntimeError("Set LOOMTREE_DB to an isolated test database")


def _safe_filename(raw: str) -> str:
    name = Path(unquote(raw or "")).name.strip()
    name = re.sub(r"[\x00-\x1f<>:\"/\\|?*]+", "_", name)
    return name[:180] or "attachment.bin"


def _attachment_dto(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "nodeId": row["node_id"],
        "filename": row["filename"],
        "mimeType": row["mime_type"],
        "sizeBytes": row["size_bytes"],
        "displayWidth": row["display_width"],
        "url": f"/api/attachments/{row['id']}/content",
        "createdAt": row["created_at"],
    }


def _starred_dto(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "kind": row["kind"],
        "placementId": row["placement_id"],
        "query": row["query"],
        "label": row["label"],
        "createdAt": row["created_at"],
    }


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
            offset = command.get("offset")
            left_document, right_document = split_rich_text(document, offset)
        except (DocumentError, TypeError, ValueError) as error:
            raise HTTPException(400, str(error)) from error
        if raw_before_cursor is None:
            before_cursor = {"placementId": command["placementId"], "start": offset, "end": offset}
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
        rebuild_backlinks(db, node_id)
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
        if raw_before_cursor is None:
            old_length = utf16_length(old_document["text"])
            before_cursor = {"placementId": placement_id, "start": old_length, "end": old_length}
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
        if raw_before_cursor is None:
            old_length = utf16_length(old_note["text"])
            before_cursor = {"placementId": placement_id, "start": old_length, "end": old_length}
        payload = serialize_rich_text(new_note)
        db.execute("UPDATE nodes SET note_json = ?, updated_at = ? WHERE id = ?", (payload, now(), node_id))
    elif op == "toggleCompleted":
        row = db.execute("SELECT completed_at FROM nodes WHERE id = ?", (command["nodeId"],)).fetchone()
        if not row:
            raise HTTPException(400, "Unknown node")
        db.execute("UPDATE nodes SET completed_at = ?, updated_at = ? WHERE id = ?", (None if row["completed_at"] else now(), now(), command["nodeId"]))
    elif op == "setLayoutMode":
        if command["layoutMode"] not in {"list", "board", "code"}:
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
        changed_nodes: set[str] = set()
        placement_id = detach_placement(
            db, command["placementId"], changed_nodes=changed_nodes
        )
        for node_id in changed_nodes:
            rebuild_backlinks(db, node_id)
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
        links = [
            dict(row)
            for row in db.execute(
                "SELECT source_node_id, target_node_id, start_offset, end_offset, display_text "
                "FROM backlinks ORDER BY source_node_id, target_node_id, start_offset"
            ).fetchall()
        ]
    return interchange.export_opml(data, links)


@app.post("/api/commands")
def commands(command: dict[str, Any]) -> dict[str, Any]:
    with transaction() as db:
        return execute_command(db, command)


@app.get("/api/nodes/{node_id}/backlinks")
def backlinks(node_id: str) -> list[dict[str, Any]]:
    with transaction() as db:
        return [dict(row) for row in db.execute("SELECT source_node_id, target_node_id, start_offset, end_offset, display_text FROM backlinks WHERE target_node_id = ? ORDER BY source_node_id, start_offset", (node_id,)).fetchall()]


@app.get("/api/backlinks")
def all_backlinks() -> list[dict[str, Any]]:
    with transaction() as db:
        return [
            dict(row)
            for row in db.execute(
                "SELECT source_node_id, target_node_id, start_offset, end_offset, display_text "
                "FROM backlinks ORDER BY target_node_id, source_node_id, start_offset"
            ).fetchall()
        ]


@app.get("/api/attachments")
def list_attachments() -> list[dict[str, Any]]:
    with transaction() as db:
        rows = db.execute("SELECT * FROM attachments ORDER BY created_at, id").fetchall()
        return [_attachment_dto(row) for row in rows]


@app.post("/api/nodes/{node_id}/attachments")
async def upload_attachment(node_id: str, request: Request) -> dict[str, Any]:
    content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if content_type == "application/json":
        payload = await request.json()
        filename = _safe_filename(str(payload.get("filename") or "attachment.bin"))
        mime_type = str(payload.get("mimeType") or "").strip().lower()
        data_b64 = payload.get("dataBase64")
        if not isinstance(data_b64, str):
            raise HTTPException(400, "Missing attachment data")
        try:
            raw_bytes = base64.b64decode(data_b64, validate=True)
        except Exception as error:
            raise HTTPException(400, "Invalid base64 attachment") from error
    else:
        filename = _safe_filename(request.headers.get("x-filename") or "attachment.bin")
        mime_type = content_type
        raw_bytes = await request.body()

    if not raw_bytes:
        raise HTTPException(400, "Empty attachment")
    if len(raw_bytes) > MAX_ATTACHMENT_BYTES:
        raise HTTPException(413, "Attachment exceeds 25 MB limit")

    if not mime_type or mime_type == "application/octet-stream":
        guessed, _ = mimetypes.guess_type(filename)
        mime_type = (guessed or "application/octet-stream").lower()

    attachment_id = new_id()
    storage_name = f"{attachment_id}_{filename}"
    timestamp = now()
    default_width = 480 if mime_type.startswith("image/") else None

    with transaction() as db:
        exists = db.execute("SELECT 1 FROM nodes WHERE id = ?", (node_id,)).fetchone()
        if not exists:
            raise HTTPException(404, "Unknown node")
        UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        target_path = UPLOADS_DIR / storage_name
        target_path.write_bytes(raw_bytes)
        db.execute(
            "INSERT INTO attachments(id, node_id, filename, mime_type, size_bytes, storage_name, display_width, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (attachment_id, node_id, filename, mime_type, len(raw_bytes), storage_name, default_width, timestamp),
        )
        row = db.execute("SELECT * FROM attachments WHERE id = ?", (attachment_id,)).fetchone()
        return _attachment_dto(row)


@app.get("/api/attachments/{attachment_id}/content")
def get_attachment_content(attachment_id: str, download: int = 0) -> FileResponse:
    with transaction() as db:
        row = db.execute("SELECT * FROM attachments WHERE id = ?", (attachment_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Attachment not found")
    file_path = UPLOADS_DIR / row["storage_name"]
    if not file_path.is_file():
        raise HTTPException(404, "Attachment file missing")
    mime_type = row["mime_type"] or "application/octet-stream"
    inline = not download and mime_type in SAFE_INLINE_IMAGE_TYPES
    disposition = "inline" if inline else "attachment"
    return FileResponse(
        path=file_path,
        media_type=mime_type,
        headers={
            "Content-Disposition": f'{disposition}; filename="{row["filename"]}"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@app.patch("/api/attachments/{attachment_id}")
def update_attachment(attachment_id: str, body: dict[str, Any]) -> dict[str, Any]:
    width = body.get("displayWidth")
    if width is not None:
        if not isinstance(width, (int, float)) or isinstance(width, bool):
            raise HTTPException(400, "Invalid displayWidth")
        width = max(120, min(1200, int(round(width))))
    with transaction() as db:
        row = db.execute("SELECT * FROM attachments WHERE id = ?", (attachment_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Attachment not found")
        db.execute("UPDATE attachments SET display_width = ? WHERE id = ?", (width, attachment_id))
        updated = db.execute("SELECT * FROM attachments WHERE id = ?", (attachment_id,)).fetchone()
        return _attachment_dto(updated)


@app.delete("/api/attachments/{attachment_id}")
def delete_attachment(attachment_id: str) -> dict[str, bool]:
    storage_name: str | None = None
    with transaction() as db:
        row = db.execute("SELECT storage_name FROM attachments WHERE id = ?", (attachment_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Attachment not found")
        storage_name = row["storage_name"]
        db.execute("DELETE FROM attachments WHERE id = ?", (attachment_id,))
    if storage_name:
        file_path = UPLOADS_DIR / storage_name
        if file_path.is_file():
            try:
                file_path.unlink()
            except OSError:
                pass
    return {"ok": True}


@app.get("/api/starred")
def list_starred() -> list[dict[str, Any]]:
    with transaction() as db:
        rows = db.execute("SELECT * FROM starred_items ORDER BY created_at, id").fetchall()
        return [_starred_dto(row) for row in rows]


@app.post("/api/starred")
def create_starred(body: dict[str, Any]) -> dict[str, Any]:
    kind = body.get("kind")
    if kind not in {"page", "search"}:
        raise HTTPException(400, "Invalid starred kind")
    placement_id = body.get("placementId")
    query = str(body.get("query") or "").strip()
    label = str(body.get("label") or "").strip()
    if kind == "search" and not query:
        raise HTTPException(400, "Starred search requires a query")
    with transaction() as db:
        if placement_id is not None:
            exists = db.execute("SELECT 1 FROM placements WHERE id = ?", (placement_id,)).fetchone()
            if not exists:
                raise HTTPException(404, "Unknown placement")
        if kind == "page":
            existing = db.execute(
                "SELECT * FROM starred_items WHERE kind = 'page' AND placement_id IS ?",
                (placement_id,),
            ).fetchone()
        else:
            existing = db.execute(
                "SELECT * FROM starred_items WHERE kind = 'search' AND placement_id IS ? AND lower(query) = lower(?)",
                (placement_id, query),
            ).fetchone()
        if existing:
            return _starred_dto(existing)
        star_id = new_id()
        db.execute(
            "INSERT INTO starred_items(id, kind, placement_id, query, label, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (star_id, kind, placement_id, query if kind == "search" else "", label, now()),
        )
        created = db.execute("SELECT * FROM starred_items WHERE id = ?", (star_id,)).fetchone()
        return _starred_dto(created)


@app.patch("/api/starred/{star_id}")
def rename_starred(star_id: str, body: dict[str, Any]) -> dict[str, Any]:
    label = str(body.get("label") or "").strip()
    with transaction() as db:
        row = db.execute("SELECT * FROM starred_items WHERE id = ?", (star_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Starred item not found")
        db.execute("UPDATE starred_items SET label = ? WHERE id = ?", (label, star_id))
        updated = db.execute("SELECT * FROM starred_items WHERE id = ?", (star_id,)).fetchone()
        return _starred_dto(updated)


@app.delete("/api/starred/{star_id}")
def delete_starred(star_id: str) -> dict[str, bool]:
    with transaction() as db:
        row = db.execute("SELECT 1 FROM starred_items WHERE id = ?", (star_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Starred item not found")
        db.execute("DELETE FROM starred_items WHERE id = ?", (star_id,))
    return {"ok": True}


VALID_TAG_COLORS = {"red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "gray"}


@app.get("/api/tag-colors")
def list_tag_colors() -> dict[str, str]:
    with transaction() as db:
        rows = db.execute("SELECT tag, color FROM tag_colors ORDER BY tag").fetchall()
        return {row["tag"]: row["color"] for row in rows}


@app.put("/api/tag-colors")
def upsert_tag_color(body: dict[str, Any]) -> dict[str, str]:
    raw_tag = str(body.get("tag") or "").strip().lower()
    if not raw_tag or raw_tag[0] not in {"#", "@"} or len(raw_tag) < 2:
        raise HTTPException(400, "Invalid tag")
    raw_color = body.get("color")
    color = None if raw_color is None or str(raw_color).strip() == "" else str(raw_color).strip().lower()
    if color is not None and color not in VALID_TAG_COLORS:
        raise HTTPException(400, "Invalid tag color")
    with transaction() as db:
        if color is None:
            db.execute("DELETE FROM tag_colors WHERE tag = ?", (raw_tag,))
        else:
            db.execute(
                "INSERT INTO tag_colors(tag, color, updated_at) VALUES (?, ?, ?) "
                "ON CONFLICT(tag) DO UPDATE SET color = excluded.color, updated_at = excluded.updated_at",
                (raw_tag, color, now()),
            )
        rows = db.execute("SELECT tag, color FROM tag_colors ORDER BY tag").fetchall()
        return {row["tag"]: row["color"] for row in rows}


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
            db.execute("DELETE FROM tag_colors")
            db.execute("DELETE FROM starred_items")
            db.execute("DELETE FROM attachments")
            db.execute("DELETE FROM operation_typing")
            db.execute("DELETE FROM operations")
            db.execute("UPDATE history_state SET applied_sequence = 0 WHERE singleton = 1")
            db.execute("DELETE FROM placements WHERE kind <> 'root'")
            db.execute("DELETE FROM child_edges")
            db.execute("DELETE FROM nodes")
        if UPLOADS_DIR.exists():
            shutil.rmtree(UPLOADS_DIR, ignore_errors=True)
        return {"ok": True}

    @app.post("/api/test/seed")
    def seed(request: SeedRequest) -> dict[str, dict[str, str]]:
        with transaction() as db:
            result = seed_tree(db, request.nodes)
            rebuild_backlinks_many(db, result["nodeIds"].values())
            return result


BOOTSTRAP_DIR = ROOT / "bootstrap"
BOOTSTRAP_OPML = BOOTSTRAP_DIR / "workspace.opml"
BOOTSTRAP_META = BOOTSTRAP_DIR / "meta.json"


def seed_bootstrap_if_empty() -> bool:
    if not BOOTSTRAP_OPML.exists():
        return False
    with transaction() as db:
        count = db.execute("SELECT COUNT(*) FROM nodes").fetchone()[0]
        if count > 0:
            return False
    from backend import interchange

    interchange.import_opml(
        {"opml": BOOTSTRAP_OPML.read_text(encoding="utf-8")},
        transaction=transaction,
        snapshot=snapshot,
        history_payload=history_payload,
        rebuild_backlinks=rebuild_backlinks,
        root_id=ROOT_ID,
    )
    with transaction() as db:
        if BOOTSTRAP_META.exists():
            meta = json.loads(BOOTSTRAP_META.read_text(encoding="utf-8"))
            for item in meta.get("starredItems", []):
                db.execute(
                    "INSERT OR IGNORE INTO starred_items(id, kind, placement_id, query, label, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        item["id"],
                        item["kind"],
                        item.get("placementId"),
                        item.get("query", ""),
                        item.get("label", ""),
                        item.get("createdAt") or now(),
                    ),
                )
            for tag, color in (meta.get("tagColors") or {}).items():
                db.execute(
                    "INSERT OR IGNORE INTO tag_colors(tag, color, updated_at) VALUES (?, ?, ?)",
                    (tag, color, now()),
                )
        db.execute("DELETE FROM operation_typing")
        db.execute("DELETE FROM operations")
        db.execute("UPDATE history_state SET applied_sequence = 0 WHERE singleton = 1")
    return True


if (
    not TESTING
    and os.environ.get("LOOMTREE_SKIP_BOOTSTRAP") != "1"
    and (DATABASE.resolve() == PERSONAL_DATABASE.resolve() or os.environ.get("LOOMTREE_BOOTSTRAP") == "1")
):
    seed_bootstrap_if_empty()
