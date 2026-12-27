"""Versioned local-first storage and commands for OneList."""

from __future__ import annotations

import base64
import hmac
import io
import json
import logging
import mimetypes
import os
import re
import shutil
import sqlite3
import tempfile
import threading
import zipfile
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, AsyncIterator, Iterator
from urllib.parse import quote, unquote, urlsplit

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from pydantic import BaseModel

from backend.backlinks import rebuild_backlinks, rebuild_backlinks_many
from backend.dates import date_ranges_overlap, is_valid_iso_date, parse_iso_date
from backend.link_title import InvalidLinkUrlError, resolve_link_title
from backend.documents import (
    CURSOR_TARGETS,
    DocumentError,
    parse_rich_text,
    serialize_rich_text,
    split_rich_text,
    utf16_length,
    validate_cursor,
)
from backend.graph import (
    LAYOUT_MODES,
    ROOT_ID,
    VERSION,
    create_mirror,
    create_node_occurrence,
    delete_placement,
    delete_table_column,
    detach_placement,
    duplicate_placement,
    duplicate_table_column,
    ensure_node,
    insert_table_column,
    instantiate_template,
    move_placement,
    move_table_column,
    new_id,
    now,
    rank_between,
    rename_tag,
    resolve_rank,
    seed_tree,
    set_collapsed,
    sort_children,
    validate_column_width,
)
from backend.history import (
    apply_history_payload,
    build_single_node_delta,
    build_single_placement_delta,
    capture_delta,
    client_delta,
    delta_changed_meta,
    empty_delta,
    extract_delta_storage_names,
    is_delta_payload,
    load_node_dto,
    load_placement_dto,
    load_source_backlinks,
    restore_snapshot,
)
from backend.migration import connect_database
from backend.search import extract_tokens, search_workspace

APP_VERSION = "0.0.2"
ROOT = Path(__file__).resolve().parent.parent
APP_ENV = os.environ.get("APP_ENV", "development").strip().lower()
TESTING = APP_ENV == "test"
PRODUCTION = APP_ENV == "production"
PERSONAL_DATABASE = ROOT / "data" / "loomtree.sqlite3"
DATABASE = Path(os.environ.get("LOOMTREE_DB", PERSONAL_DATABASE))
UPLOADS_DIR = DATABASE.parent / f"{DATABASE.stem}_uploads"
DIST_DIR = ROOT / "dist"
MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
MAX_JSON_ATTACHMENT_BODY_BYTES = int(MAX_ATTACHMENT_BYTES * 4 / 3) + 65536
MAX_BATCH_COMMANDS = 5000
DEFAULT_MAX_HISTORY = 500
SAFE_INLINE_IMAGE_TYPES = frozenset({"image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"})
MIME_TYPE_RE = re.compile(r"^[a-z0-9.+-]+/[a-z0-9.+-]+$")
LOCALHOST_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})

if TESTING and DATABASE.resolve() == PERSONAL_DATABASE.resolve():
    raise RuntimeError("Set LOOMTREE_DB to an isolated test database")

logger = logging.getLogger("onelist.backend")
if not logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(
        logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s")
    )
    logger.addHandler(_handler)
logger.setLevel(logging.INFO)

_init_lock = threading.Lock()
_initialized_db: Path | None = None


def _max_history() -> int:
    raw = os.environ.get("LOOMTREE_MAX_HISTORY")
    if raw is None or not raw.strip():
        return DEFAULT_MAX_HISTORY
    try:
        value = int(raw.strip())
        return max(1, value)
    except ValueError:
        return DEFAULT_MAX_HISTORY


def _safe_filename(raw: str) -> str:
    decoded = unquote(raw or "").replace("\\", "/")
    name = Path(decoded).name.strip()
    name = re.sub(r"[\x00-\x1f\x7f<>:\"/\\|?*]+", "_", name)
    name = name[:180].strip()
    if name in {"", ".", ".."}:
        return "attachment.bin"
    return name


def _content_disposition(disposition: str, filename: str) -> str:
    ascii_chars = [
        ch if (0x20 <= ord(ch) <= 0x7E and ch not in {'"', "\\", ";"}) else "_"
        for ch in filename
    ]
    ascii_fallback = "".join(ascii_chars).strip()
    if not ascii_fallback or ascii_fallback in {".", ".."} or set(ascii_fallback) == {"_"}:
        ext = Path(filename).suffix
        ascii_ext = "".join(ch for ch in ext if 0x20 <= ord(ch) <= 0x7E and ch not in {'"', "\\", ";", "/"})
        ascii_fallback = f"attachment{ascii_ext}" if ascii_ext else "attachment.bin"
    utf8_encoded = quote(filename, safe="")
    return f'{disposition}; filename="{ascii_fallback}"; filename*=UTF-8\'\'{utf8_encoded}'


def _validate_mime_type(raw: str) -> str:
    cleaned = raw.strip().lower()
    if not cleaned:
        return ""
    if not MIME_TYPE_RE.match(cleaned):
        raise HTTPException(400, "Invalid mimeType")
    return cleaned


def _sniff_safe_image_mime(header: bytes) -> str | None:
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if header.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if header.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return "image/webp"
    if len(header) >= 12 and header[4:8] == b"ftyp":
        brands = header[8 : min(len(header), 32)]
        if b"avif" in brands or b"avis" in brands:
            return "image/avif"
    return None


def _resolve_upload_path(storage_name: str) -> Path | None:
    if not isinstance(storage_name, str) or not storage_name or "/" in storage_name or "\\" in storage_name:
        return None
    uploads_root = UPLOADS_DIR.resolve()
    candidate = (uploads_root / storage_name).resolve()
    if candidate == uploads_root or not candidate.is_relative_to(uploads_root):
        return None
    return candidate


def _unlink_orphan_uploads(storage_names: list[str]) -> None:
    for storage_name in storage_names:
        file_path = _resolve_upload_path(storage_name)
        if file_path and file_path.is_file():
            try:
                file_path.unlink()
            except OSError:
                logger.warning("Failed to remove orphaned attachment file %s", storage_name)


async def _read_bounded_body(request: Request, max_bytes: int, limit_message: str) -> bytes:
    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            declared = int(content_length.strip())
        except ValueError:
            raise HTTPException(400, "Invalid Content-Length")
        if declared < 0:
            raise HTTPException(400, "Invalid Content-Length")
        if declared > max_bytes:
            raise HTTPException(413, limit_message)
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        if not chunk:
            continue
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(413, limit_message)
        chunks.append(chunk)
    return b"".join(chunks)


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
        "rank": row["rank"],
        "createdAt": row["created_at"],
    }


def _shortcut_dto(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "code": row["code"],
        "targetType": row["target_type"],
        "placementId": row["placement_id"],
        "query": row["query"],
        "label": row["label"],
        "createdAt": row["created_at"],
    }


def _ensure_initialized() -> None:
    global _initialized_db
    target = DATABASE.resolve()
    if _initialized_db == target and target.exists():
        return
    with _init_lock:
        if _initialized_db == target and target.exists():
            return
        db = connect_database(DATABASE, run_migrations=True, read_only=False)
        db.close()
        _initialized_db = target


def connect() -> sqlite3.Connection:
    _ensure_initialized()
    return connect_database(DATABASE, run_migrations=False, read_only=False)


@contextmanager
def read_connection() -> Iterator[sqlite3.Connection]:
    _ensure_initialized()
    db = connect_database(DATABASE, run_migrations=False, read_only=True)
    try:
        db.execute("BEGIN DEFERRED")
        yield db
        db.rollback()
    finally:
        db.close()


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
    nodes = [
        {
            "id": row["id"],
            "text": json.loads(row["text_json"]),
            "note": json.loads(row["note_json"]),
            "completedAt": row["completed_at"],
            "layoutMode": row["layout_mode"],
            "columnWidth": row["column_width"],
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
        }
        for row in db.execute("SELECT * FROM nodes ORDER BY id")
    ]
    placements = [
        {
            "id": row["id"],
            "parentPlacementId": row["parent_placement_id"],
            "nodeId": row["node_id"],
            "childEdgeId": row["child_edge_id"],
            "kind": row["kind"],
            "rank": row["rank"],
            "collapsed": bool(row["is_collapsed"]),
        }
        for row in db.execute("SELECT * FROM placements ORDER BY parent_placement_id, rank, id")
    ]
    edges = [
        {
            "id": row["id"],
            "parentNodeId": row["parent_node_id"],
            "childNodeId": row["child_node_id"],
            "rank": row["rank"],
        }
        for row in db.execute("SELECT * FROM child_edges ORDER BY parent_node_id, rank, id")
    ]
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


def _prune_history(db: sqlite3.Connection) -> list[str]:
    limit = _max_history()
    total = db.execute("SELECT COUNT(*) FROM operations").fetchone()[0]
    if total <= limit:
        return []
    excess = total - limit
    rows = db.execute(
        "SELECT sequence, forward_ops_json, inverse_ops_json FROM operations "
        "ORDER BY sequence ASC LIMIT ?",
        (excess,),
    ).fetchall()
    if not rows:
        return []
    candidate_storage: set[str] = set()
    prune_seqs: list[int] = []
    for row in rows:
        prune_seqs.append(row["sequence"])
        for raw_json in (row["forward_ops_json"], row["inverse_ops_json"]):
            if '"attachments"' in raw_json:
                try:
                    candidate_storage.update(extract_delta_storage_names(json.loads(raw_json)))
                except (TypeError, ValueError):
                    pass
    placeholders = ",".join("?" * len(prune_seqs))
    db.execute(f"DELETE FROM operation_typing WHERE sequence IN ({placeholders})", tuple(prune_seqs))
    db.execute(f"DELETE FROM operations WHERE sequence IN ({placeholders})", tuple(prune_seqs))
    orphans: list[str] = []
    for storage_name in candidate_storage:
        still_live = db.execute(
            "SELECT 1 FROM attachments WHERE storage_name = ? LIMIT 1",
            (storage_name,),
        ).fetchone()
        if still_live:
            continue
        still_in_history = db.execute(
            "SELECT 1 FROM operations WHERE instr(forward_ops_json, ?) > 0 "
            "OR instr(inverse_ops_json, ?) > 0 LIMIT 1",
            (storage_name, storage_name),
        ).fetchone()
        if not still_in_history:
            orphans.append(storage_name)
    return orphans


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


def _wants_delta(request: Request | None) -> bool:
    if request is None:
        return False
    return (request.headers.get("x-loomtree-response") or "").strip().lower() == "delta"


def _require_str(command: dict[str, Any], key: str, label: str | None = None) -> str:
    value = command.get(key)
    if not isinstance(value, str) or not value:
        raise HTTPException(400, f"Missing or invalid {label or key}")
    return value


def _validate_cursor_shape(cursor: Any, label: str) -> dict[str, Any]:
    if not isinstance(cursor, dict):
        raise HTTPException(400, f"Invalid {label}")
    placement_id = cursor.get("placementId")
    if placement_id is not None and not isinstance(placement_id, str):
        raise HTTPException(400, f"Invalid {label} placementId")
    start = cursor.get("start", 0)
    end = cursor.get("end", 0)
    if (
        not isinstance(start, int)
        or isinstance(start, bool)
        or not isinstance(end, int)
        or isinstance(end, bool)
        or start < 0
        or end < start
    ):
        raise HTTPException(400, f"Invalid {label} offsets")
    if "target" in cursor and cursor["target"] is not None:
        if cursor["target"] not in CURSOR_TARGETS:
            raise HTTPException(400, f"Invalid {label} target")
    return json.loads(json.dumps(cursor))


def _validate_new_node_id(db: sqlite3.Connection, new_node_id: Any) -> str | None:
    if new_node_id is None:
        return None
    if not isinstance(new_node_id, str) or not new_node_id.strip():
        raise HTTPException(400, "Invalid newNodeId")
    if db.execute("SELECT 1 FROM nodes WHERE id = ?", (new_node_id,)).fetchone():
        raise HTTPException(400, "Node already exists")
    return new_node_id


def _resolve_column_width_target(db: sqlite3.Connection, command: dict[str, Any]) -> str:
    if command.get("nodeId") is not None:
        node_id = _require_str(command, "nodeId")
        if load_node_dto(db, node_id) is None:
            raise HTTPException(400, "Unknown node")
        return node_id
    if command.get("placementId") is not None:
        pid = _require_str(command, "placementId")
        row = db.execute("SELECT node_id FROM placements WHERE id = ?", (pid,)).fetchone()
        if not row or not row["node_id"]:
            raise HTTPException(400, "Unknown placement")
        return row["node_id"]
    raise HTTPException(400, "Invalid nodeId")


def _extract_column_width(command: dict[str, Any]) -> int | None:
    if "width" in command:
        raw = command["width"]
    elif "columnWidth" in command:
        raw = command["columnWidth"]
    else:
        raise HTTPException(400, "Missing width")
    return validate_column_width(raw)


def _apply_merge_placement(
    db: sqlite3.Connection,
    source_placement_id: str,
    target_placement_id: str,
) -> int:
    if source_placement_id == ROOT_ID or target_placement_id == ROOT_ID:
        raise HTTPException(400, "Cannot merge root placement")
    if source_placement_id == target_placement_id:
        raise HTTPException(400, "Cannot merge a placement into itself")
    source_row = db.execute(
        "SELECT p.id, p.node_id, p.kind, n.text_json "
        "FROM placements p LEFT JOIN nodes n ON n.id = p.node_id WHERE p.id = ?",
        (source_placement_id,),
    ).fetchone()
    if not source_row or source_row["kind"] == "root" or not source_row["node_id"]:
        raise HTTPException(400, "Unknown placement")
    target_row = db.execute(
        "SELECT p.id, p.node_id, p.kind, n.text_json "
        "FROM placements p LEFT JOIN nodes n ON n.id = p.node_id WHERE p.id = ?",
        (target_placement_id,),
    ).fetchone()
    if not target_row or target_row["kind"] == "root" or not target_row["node_id"]:
        raise HTTPException(400, "Unknown target placement")
    if source_row["node_id"] == target_row["node_id"]:
        raise HTTPException(400, "Cannot merge a node into itself")
    has_children = db.execute(
        "SELECT 1 FROM placements WHERE parent_placement_id = ? LIMIT 1",
        (source_placement_id,),
    ).fetchone()
    if has_children:
        raise HTTPException(400, "Cannot merge a placement that has children")
    try:
        source_doc = parse_rich_text(json.loads(source_row["text_json"]))
        target_doc = parse_rich_text(json.loads(target_row["text_json"]))
    except (DocumentError, TypeError, ValueError) as error:
        raise HTTPException(400, str(error)) from error
    join_offset = utf16_length(target_doc["text"])
    shifted_marks = [
        {**mark, "start": mark["start"] + join_offset, "end": mark["end"] + join_offset}
        for mark in source_doc["marks"]
    ]
    merged_doc = {
        "text": target_doc["text"] + source_doc["text"],
        "marks": [*target_doc["marks"], *shifted_marks],
    }
    store_text_document(db, target_row["node_id"], merged_doc)
    delete_placement(db, source_placement_id, "location")
    rebuild_backlinks(db, target_row["node_id"])
    return join_offset


def _apply_sub_command_in_capture(db: sqlite3.Connection, command: dict[str, Any]) -> dict[str, Any] | None:
    """Execute one sub-command inside an active capture_delta block (used by batch)."""
    op = command.get("op")
    if op == "batch":
        raise HTTPException(400, "Nested batch commands are not allowed")
    if op == "editText":
        node_id = _require_str(command, "nodeId")
        before_node = load_node_dto(db, node_id)
        if before_node is None:
            raise HTTPException(400, "Unknown node")
        try:
            new_document = parse_rich_text(command.get("text"), label="text")
        except (DocumentError, TypeError, ValueError) as error:
            raise HTTPException(400, str(error)) from error
        store_text_document(db, node_id, new_document)
        rebuild_backlinks(db, node_id)
        return command.get("cursor") if isinstance(command.get("cursor"), dict) else None
    if op == "editNote":
        node_id = _require_str(command, "nodeId")
        before_node = load_node_dto(db, node_id)
        if before_node is None:
            raise HTTPException(400, "Unknown node")
        try:
            new_note = parse_rich_text(command.get("note"), label="note")
        except (DocumentError, TypeError, ValueError) as error:
            raise HTTPException(400, str(error)) from error
        payload = serialize_rich_text(new_note)
        db.execute("UPDATE nodes SET note_json = ?, updated_at = ? WHERE id = ?", (payload, now(), node_id))
        rebuild_backlinks(db, node_id)
        return command.get("cursor") if isinstance(command.get("cursor"), dict) else None
    if op == "toggleCompleted":
        node_id = _require_str(command, "nodeId")
        before_node = load_node_dto(db, node_id)
        if before_node is None:
            raise HTTPException(400, "Unknown node")
        db.execute(
            "UPDATE nodes SET completed_at = ?, updated_at = ? WHERE id = ?",
            (None if before_node["completedAt"] else now(), now(), node_id),
        )
        return None
    if op == "setLayoutMode":
        layout_mode = command.get("layoutMode")
        if layout_mode not in LAYOUT_MODES:
            raise HTTPException(400, "Invalid layout mode")
        node_id = _require_str(command, "nodeId")
        before_node = load_node_dto(db, node_id)
        if before_node is None:
            raise HTTPException(400, "Unknown node")
        db.execute(
            "UPDATE nodes SET layout_mode = ?, updated_at = ? WHERE id = ?",
            (layout_mode, now(), node_id),
        )
        return None
    if op == "setColumnWidth":
        node_id = _resolve_column_width_target(db, command)
        width = _extract_column_width(command)
        db.execute(
            "UPDATE nodes SET column_width = ?, updated_at = ? WHERE id = ?",
            (width, now(), node_id),
        )
        return None
    if op == "setCollapsed":
        placement_id = _require_str(command, "placementId")
        set_collapsed(db, placement_id, command.get("value", False))
        return None
    if op == "rebuildBacklinks":
        node_id = _require_str(command, "nodeId")
        before_node = load_node_dto(db, node_id)
        if before_node is None:
            raise HTTPException(400, "Unknown node")
        rebuild_backlinks(db, node_id)
        return None
    if op == "splitPlacement":
        src_pid = _require_str(command, "placementId")
        parent_pid = _require_str(command, "parentPlacementId")
        rank = _require_str(command, "rank")
        raw_layout_mode = (
            command.get("newLayoutMode") if "newLayoutMode" in command else command.get("layoutMode")
        )
        layout_mode = "list" if raw_layout_mode is None else raw_layout_mode
        if not isinstance(layout_mode, str) or layout_mode not in LAYOUT_MODES:
            raise HTTPException(400, "Invalid layout mode")
        row = db.execute(
            "SELECT p.node_id, p.parent_placement_id, p.rank, n.text_json "
            "FROM placements p JOIN nodes n ON n.id = p.node_id WHERE p.id = ?",
            (src_pid,),
        ).fetchone()
        if not row:
            raise HTTPException(400, "Unknown placement")
        try:
            document = parse_rich_text(json.loads(row["text_json"]))
            offset = command.get("offset")
            left_document, right_document = split_rich_text(document, offset)
        except (DocumentError, TypeError, ValueError) as error:
            raise HTTPException(400, str(error)) from error
        new_node_id = _validate_new_node_id(db, command.get("newNodeId"))
        store_text_document(db, row["node_id"], left_document)
        child_id = ensure_node(db, new_node_id, text=right_document["text"], layout_mode=layout_mode)
        store_text_document(db, child_id, right_document)
        rebuild_backlinks(db, row["node_id"])
        rebuild_backlinks(db, child_id)
        created_pid = create_node_occurrence(
            db,
            child_id,
            parent_pid,
            rank,
            placement_id=command.get("newPlacementId"),
        )
        return {"placementId": created_pid, "start": 0, "end": 0}
    if op == "createPlacement":
        parent_pid = _require_str(command, "parentPlacementId")
        rank = _require_str(command, "rank")
        layout_mode = command.get("layoutMode", "list")
        if layout_mode is None:
            layout_mode = "list"
        if layout_mode not in LAYOUT_MODES:
            raise HTTPException(400, "Invalid layout mode")
        raw_text = command.get("text", "")
        try:
            document = parse_rich_text(raw_text, allow_string=isinstance(raw_text, str), label="text")
        except DocumentError as error:
            raise HTTPException(400, str(error)) from error
        new_node_id = _validate_new_node_id(db, command.get("newNodeId"))
        node_id = ensure_node(db, new_node_id, text=document["text"], layout_mode=layout_mode)
        store_text_document(db, node_id, document)
        created_pid = create_node_occurrence(
            db,
            node_id,
            parent_pid,
            rank,
            placement_id=command.get("newPlacementId"),
            collapsed=bool(command.get("collapsed", False)),
        )
        rebuild_backlinks(db, node_id)
        return {"placementId": created_pid, "start": 0, "end": 0}
    if op == "createMirror":
        node_id = _require_str(command, "nodeId")
        parent_pid = _require_str(command, "parentPlacementId")
        rank = _require_str(command, "rank")
        created_pid = create_mirror(db, node_id, parent_pid, rank)
        return {"placementId": created_pid, "start": 0, "end": 0}
    if op == "detachMirror":
        pid = _require_str(command, "placementId")
        changed_nodes: set[str] = set()
        detach_placement(db, pid, changed_nodes=changed_nodes, uploads_dir=UPLOADS_DIR)
        if changed_nodes:
            rebuild_backlinks_many(db, changed_nodes)
        return {"placementId": pid, "start": 0, "end": 0}
    if op == "movePlacement":
        pid = _require_str(command, "placementId")
        parent_pid = _require_str(command, "parentPlacementId")
        rank = _require_str(command, "rank")
        move_placement(db, pid, parent_pid, rank)
        return {"placementId": pid, "start": 0, "end": 0}
    if op == "deletePlacement":
        pid = _require_str(command, "placementId")
        delete_placement(db, pid, command.get("mode", "location"))
        return None
    if op == "mergePlacement":
        src_pid = _require_str(command, "placementId")
        target_pid = _require_str(command, "targetPlacementId")
        join_offset = _apply_merge_placement(db, src_pid, target_pid)
        return {"placementId": target_pid, "start": join_offset, "end": join_offset}
    if op == "duplicatePlacement":
        src_pid = _require_str(command, "placementId")
        parent_pid = command.get("parentPlacementId")
        if parent_pid is not None and (not isinstance(parent_pid, str) or not parent_pid):
            raise HTTPException(400, "Invalid parentPlacementId")
        rank = command.get("rank")
        if rank is not None and (not isinstance(rank, str) or not rank):
            raise HTTPException(400, "Invalid rank")
        changed_nodes: set[str] = set()
        created_pid = duplicate_placement(
            db,
            src_pid,
            parent_placement_id=parent_pid,
            rank=rank,
            changed_nodes=changed_nodes,
            uploads_dir=UPLOADS_DIR,
        )
        if changed_nodes:
            rebuild_backlinks_many(db, changed_nodes)
        return {"placementId": created_pid, "start": 0, "end": 0}
    if op == "instantiateTemplate":
        template_node_id = _require_str(command, "templateNodeId")
        parent_pid = _require_str(command, "parentPlacementId")
        rank = _require_str(command, "rank")
        changed_nodes = set()
        created_pid = instantiate_template(
            db,
            template_node_id,
            parent_pid,
            rank,
            local_date=command.get("localDate"),
            local_time=command.get("localTime"),
            settings=_load_settings(db),
            changed_nodes=changed_nodes,
            uploads_dir=UPLOADS_DIR,
        )
        if changed_nodes:
            rebuild_backlinks_many(db, changed_nodes)
        return {"placementId": created_pid, "start": 0, "end": 0}
    if op == "sortChildren":
        parent_pid = _require_str(command, "parentPlacementId")
        sort_by = _require_str(command, "sortBy")
        sort_children(db, parent_pid, sort_by)
        return None
    if op == "insertTableColumn":
        table_pid = _require_str(command, "tablePlacementId")
        header_text = command.get("headerText", "")
        if header_text is None:
            header_text = ""
        changed_nodes = set()
        created_pid = insert_table_column(
            db,
            table_pid,
            command.get("index"),
            header_text=header_text,
            ensure_header_row=bool(command.get("ensureHeaderRow", False)),
            changed_nodes=changed_nodes,
        )
        if changed_nodes:
            rebuild_backlinks_many(db, changed_nodes)
        return {"placementId": created_pid, "start": 0, "end": 0}
    if op == "moveTableColumn":
        table_pid = _require_str(command, "tablePlacementId")
        if "fromIndex" not in command or "toIndex" not in command:
            raise HTTPException(400, "Missing column index")
        moved_pid = move_table_column(db, table_pid, command["fromIndex"], command["toIndex"])
        return {"placementId": moved_pid, "start": 0, "end": 0}
    if op == "duplicateTableColumn":
        table_pid = _require_str(command, "tablePlacementId")
        if "index" not in command:
            raise HTTPException(400, "Missing index")
        changed_nodes = set()
        cloned_pid = duplicate_table_column(
            db,
            table_pid,
            command["index"],
            changed_nodes=changed_nodes,
            uploads_dir=UPLOADS_DIR,
        )
        if changed_nodes:
            rebuild_backlinks_many(db, changed_nodes)
        return {"placementId": cloned_pid, "start": 0, "end": 0}
    if op == "deleteTableColumn":
        table_pid = _require_str(command, "tablePlacementId")
        if "index" not in command:
            raise HTTPException(400, "Missing index")
        fallback_pid = delete_table_column(db, table_pid, command["index"])
        return {"placementId": fallback_pid, "start": 0, "end": 0}
    if op == "renameTag":
        from_tag = _require_str(command, "fromTag")
        to_tag = _require_str(command, "toTag")
        changed_nodes = set()
        rename_tag(db, from_tag, to_tag, changed_nodes=changed_nodes)
        if changed_nodes:
            rebuild_backlinks_many(db, changed_nodes)
        return None
    raise HTTPException(400, "Unknown command")


def history_result(
    db: sqlite3.Connection,
    sequence: int,
    redo: bool,
    *,
    return_delta: bool = False,
) -> dict[str, Any]:
    row = db.execute("SELECT * FROM operations WHERE sequence = ?", (sequence,)).fetchone()
    if not row:
        db.execute("DELETE FROM operation_typing WHERE sequence = ?", (sequence,))
        cursor = {"placementId": None, "start": 0, "end": 0}
        if return_delta:
            return {"delta": client_delta(empty_delta()), "cursor": cursor}
        return {"snapshot": snapshot(db), "cursor": cursor}
    payload = json.loads(row["forward_ops_json"] if redo else row["inverse_ops_json"])
    apply_history_payload(db, payload)
    applied = sequence
    if not redo:
        applied = db.execute(
            "SELECT COALESCE(MAX(sequence), 0) FROM operations WHERE sequence < ?", (sequence,)
        ).fetchone()[0]
    db.execute("DELETE FROM operation_typing WHERE sequence IN (?, ?)", (sequence, applied))
    db.execute("UPDATE history_state SET applied_sequence = ? WHERE singleton = 1", (applied,))
    cursor = json.loads(row["after_cursor_json"] if redo else row["before_cursor_json"])
    if return_delta and row["command_name"] == "editNote" and "target" not in cursor:
        cursor["target"] = "note"
    refresh_meta = delta_changed_meta(payload) if is_delta_payload(payload) else True
    if return_delta and is_delta_payload(payload):
        result: dict[str, Any] = {"delta": client_delta(payload), "cursor": cursor}
    else:
        result = {"snapshot": snapshot(db), "cursor": cursor}
    if refresh_meta:
        result["refreshMeta"] = True
    return result


def execute_command(
    db: sqlite3.Connection,
    command: dict[str, Any],
    *,
    return_delta: bool = False,
    orphan_uploads: list[str] | None = None,
) -> dict[str, Any]:
    if not isinstance(command, dict):
        raise HTTPException(400, "Invalid command")
    op = command.get("op")
    typing_group = command.get("typingGroup")
    if typing_group is not None and not isinstance(typing_group, str):
        raise HTTPException(400, "typingGroup must be a string")
    placement_id = command.get("placementId")
    if placement_id is not None and not isinstance(placement_id, str):
        raise HTTPException(400, "Invalid placementId")
    raw_cursor = command.get("cursor")
    raw_before_cursor = command.get("beforeCursor")
    after_cursor = (
        _validate_cursor_shape(raw_cursor, "cursor")
        if raw_cursor is not None
        else {"placementId": placement_id, "start": 0, "end": 0}
    )
    before_cursor = (
        _validate_cursor_shape(raw_before_cursor, "beforeCursor")
        if raw_before_cursor is not None
        else json.loads(json.dumps(after_cursor))
    )

    forward_delta: dict[str, Any]
    inverse_delta: dict[str, Any]
    merge_join_offset: int | None = None
    merge_target_pid: str | None = None
    batch_last_cursor: dict[str, Any] | None = None

    if op == "editText":
        node_id = _require_str(command, "nodeId")
        before_node = load_node_dto(db, node_id)
        if before_node is None:
            raise HTTPException(400, "Unknown node")
        try:
            old_document = parse_rich_text(before_node["text"])
            new_document = parse_rich_text(command.get("text"), label="text")
            if raw_before_cursor is not None:
                validate_cursor(before_cursor, old_document["text"], "beforeCursor")
            if raw_cursor is not None:
                validate_cursor(after_cursor, new_document["text"], "cursor")
        except (DocumentError, TypeError, ValueError) as error:
            raise HTTPException(400, str(error)) from error
        if raw_before_cursor is None:
            old_length = utf16_length(old_document["text"])
            before_cursor = {"placementId": placement_id, "start": old_length, "end": old_length}
            if "target" in after_cursor:
                before_cursor["target"] = after_cursor["target"]
        before_links = load_source_backlinks(db, node_id)
        store_text_document(db, node_id, new_document)
        rebuild_backlinks(db, node_id)
        after_node = load_node_dto(db, node_id)
        after_links = load_source_backlinks(db, node_id)
        forward_delta = build_single_node_delta(
            after_node, backlinks_source_id=node_id, backlinks_insert=after_links
        )
        inverse_delta = build_single_node_delta(
            before_node, backlinks_source_id=node_id, backlinks_insert=before_links
        )
    elif op == "editNote":
        node_id = _require_str(command, "nodeId")
        before_node = load_node_dto(db, node_id)
        if before_node is None:
            raise HTTPException(400, "Unknown node")
        try:
            old_note = parse_rich_text(before_node["note"])
            new_note = parse_rich_text(command.get("note"), label="note")
            if raw_before_cursor is not None:
                validate_cursor(before_cursor, old_note["text"], "beforeCursor")
            if raw_cursor is not None:
                validate_cursor(after_cursor, new_note["text"], "cursor")
        except (DocumentError, TypeError, ValueError) as error:
            raise HTTPException(400, str(error)) from error
        has_explicit_target = (
            (raw_cursor is not None and "target" in raw_cursor)
            or (raw_before_cursor is not None and "target" in raw_before_cursor)
        )
        if raw_cursor is None:
            after_cursor["target"] = "note"
        elif (has_explicit_target or return_delta) and "target" not in after_cursor:
            after_cursor["target"] = "note"
        if raw_before_cursor is None:
            old_length = utf16_length(old_note["text"])
            before_cursor = {"placementId": placement_id, "start": old_length, "end": old_length}
            if raw_cursor is None or has_explicit_target or return_delta:
                before_cursor["target"] = after_cursor.get("target", "note")
        elif (has_explicit_target or return_delta) and "target" not in before_cursor:
            before_cursor["target"] = "note"
        before_links = load_source_backlinks(db, node_id)
        payload = serialize_rich_text(new_note)
        db.execute("UPDATE nodes SET note_json = ?, updated_at = ? WHERE id = ?", (payload, now(), node_id))
        rebuild_backlinks(db, node_id)
        after_node = load_node_dto(db, node_id)
        after_links = load_source_backlinks(db, node_id)
        forward_delta = build_single_node_delta(
            after_node, backlinks_source_id=node_id, backlinks_insert=after_links
        )
        inverse_delta = build_single_node_delta(
            before_node, backlinks_source_id=node_id, backlinks_insert=before_links
        )
    elif op == "toggleCompleted":
        node_id = _require_str(command, "nodeId")
        before_node = load_node_dto(db, node_id)
        if before_node is None:
            raise HTTPException(400, "Unknown node")
        db.execute(
            "UPDATE nodes SET completed_at = ?, updated_at = ? WHERE id = ?",
            (None if before_node["completedAt"] else now(), now(), node_id),
        )
        after_node = load_node_dto(db, node_id)
        forward_delta = build_single_node_delta(after_node)
        inverse_delta = build_single_node_delta(before_node)
    elif op == "setLayoutMode":
        layout_mode = command.get("layoutMode")
        if layout_mode not in LAYOUT_MODES:
            raise HTTPException(400, "Invalid layout mode")
        node_id = _require_str(command, "nodeId")
        before_node = load_node_dto(db, node_id)
        if before_node is None:
            raise HTTPException(400, "Unknown node")
        db.execute(
            "UPDATE nodes SET layout_mode = ?, updated_at = ? WHERE id = ?",
            (layout_mode, now(), node_id),
        )
        after_node = load_node_dto(db, node_id)
        forward_delta = build_single_node_delta(after_node)
        inverse_delta = build_single_node_delta(before_node)
    elif op == "setColumnWidth":
        node_id = _resolve_column_width_target(db, command)
        before_node = load_node_dto(db, node_id)
        width = _extract_column_width(command)
        db.execute(
            "UPDATE nodes SET column_width = ?, updated_at = ? WHERE id = ?",
            (width, now(), node_id),
        )
        after_node = load_node_dto(db, node_id)
        forward_delta = build_single_node_delta(after_node)
        inverse_delta = build_single_node_delta(before_node)
    elif op == "setCollapsed":
        pid = _require_str(command, "placementId")
        before_placement = load_placement_dto(db, pid)
        set_collapsed(db, pid, command.get("value", False))
        after_placement = load_placement_dto(db, pid)
        forward_delta = build_single_placement_delta(after_placement)
        inverse_delta = build_single_placement_delta(before_placement)
    elif op == "rebuildBacklinks":
        node_id = _require_str(command, "nodeId")
        before_node = load_node_dto(db, node_id)
        if before_node is None:
            raise HTTPException(400, "Unknown node")
        before_links = load_source_backlinks(db, node_id)
        rebuild_backlinks(db, node_id)
        after_links = load_source_backlinks(db, node_id)
        forward_delta = build_single_node_delta(
            None, backlinks_source_id=node_id, backlinks_insert=after_links
        )
        inverse_delta = build_single_node_delta(
            None, backlinks_source_id=node_id, backlinks_insert=before_links
        )
    elif op in {
        "splitPlacement",
        "createPlacement",
        "createMirror",
        "detachMirror",
        "movePlacement",
        "deletePlacement",
        "mergePlacement",
        "duplicatePlacement",
        "instantiateTemplate",
        "sortChildren",
        "insertTableColumn",
        "moveTableColumn",
        "duplicateTableColumn",
        "deleteTableColumn",
        "renameTag",
        "batch",
    }:
        with capture_delta(db) as recorder:
            if op == "splitPlacement":
                src_pid = _require_str(command, "placementId")
                parent_pid = _require_str(command, "parentPlacementId")
                rank = _require_str(command, "rank")
                raw_layout_mode = (
                    command.get("newLayoutMode") if "newLayoutMode" in command else command.get("layoutMode")
                )
                layout_mode = "list" if raw_layout_mode is None else raw_layout_mode
                if not isinstance(layout_mode, str) or layout_mode not in LAYOUT_MODES:
                    raise HTTPException(400, "Invalid layout mode")
                row = db.execute(
                    "SELECT p.node_id, p.parent_placement_id, p.rank, n.text_json "
                    "FROM placements p JOIN nodes n ON n.id = p.node_id WHERE p.id = ?",
                    (src_pid,),
                ).fetchone()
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
                new_node_id = _validate_new_node_id(db, command.get("newNodeId"))
                if raw_before_cursor is None:
                    before_cursor = {"placementId": src_pid, "start": offset, "end": offset}
                store_text_document(db, row["node_id"], left_document)
                child_id = ensure_node(db, new_node_id, text=right_document["text"], layout_mode=layout_mode)
                store_text_document(db, child_id, right_document)
                rebuild_backlinks(db, row["node_id"])
                rebuild_backlinks(db, child_id)
                placement_id = create_node_occurrence(
                    db,
                    child_id,
                    parent_pid,
                    rank,
                    placement_id=command.get("newPlacementId"),
                )
            elif op == "createPlacement":
                parent_pid = _require_str(command, "parentPlacementId")
                rank = _require_str(command, "rank")
                layout_mode = command.get("layoutMode", "list")
                if layout_mode is None:
                    layout_mode = "list"
                if layout_mode not in LAYOUT_MODES:
                    raise HTTPException(400, "Invalid layout mode")
                raw_text = command.get("text", "")
                try:
                    document = parse_rich_text(raw_text, allow_string=isinstance(raw_text, str), label="text")
                except DocumentError as error:
                    raise HTTPException(400, str(error)) from error
                new_node_id = _validate_new_node_id(db, command.get("newNodeId"))
                node_id = ensure_node(db, new_node_id, text=document["text"], layout_mode=layout_mode)
                store_text_document(db, node_id, document)
                placement_id = create_node_occurrence(
                    db,
                    node_id,
                    parent_pid,
                    rank,
                    placement_id=command.get("newPlacementId"),
                    collapsed=bool(command.get("collapsed", False)),
                )
                rebuild_backlinks(db, node_id)
            elif op == "createMirror":
                node_id = _require_str(command, "nodeId")
                parent_pid = _require_str(command, "parentPlacementId")
                rank = _require_str(command, "rank")
                placement_id = create_mirror(db, node_id, parent_pid, rank)
            elif op == "detachMirror":
                pid = _require_str(command, "placementId")
                changed_nodes: set[str] = set()
                placement_id = detach_placement(
                    db, pid, changed_nodes=changed_nodes, uploads_dir=UPLOADS_DIR
                )
                if changed_nodes:
                    rebuild_backlinks_many(db, changed_nodes)
            elif op == "movePlacement":
                pid = _require_str(command, "placementId")
                parent_pid = _require_str(command, "parentPlacementId")
                rank = _require_str(command, "rank")
                placement_id = move_placement(db, pid, parent_pid, rank)
            elif op == "deletePlacement":
                pid = _require_str(command, "placementId")
                delete_placement(db, pid, command.get("mode", "location"))
                placement_id = None
            elif op == "mergePlacement":
                src_pid = _require_str(command, "placementId")
                target_pid = _require_str(command, "targetPlacementId")
                if raw_before_cursor is None:
                    before_cursor = {"placementId": src_pid, "start": 0, "end": 0}
                merge_join_offset = _apply_merge_placement(db, src_pid, target_pid)
                merge_target_pid = target_pid
                placement_id = target_pid
            elif op == "duplicatePlacement":
                src_pid = _require_str(command, "placementId")
                parent_pid = command.get("parentPlacementId")
                if parent_pid is not None and (not isinstance(parent_pid, str) or not parent_pid):
                    raise HTTPException(400, "Invalid parentPlacementId")
                rank = command.get("rank")
                if rank is not None and (not isinstance(rank, str) or not rank):
                    raise HTTPException(400, "Invalid rank")
                if raw_before_cursor is None:
                    before_cursor = {"placementId": src_pid, "start": 0, "end": 0}
                changed_nodes = set()
                placement_id = duplicate_placement(
                    db,
                    src_pid,
                    parent_placement_id=parent_pid,
                    rank=rank,
                    changed_nodes=changed_nodes,
                    uploads_dir=UPLOADS_DIR,
                )
                if changed_nodes:
                    rebuild_backlinks_many(db, changed_nodes)
            elif op == "instantiateTemplate":
                template_node_id = _require_str(command, "templateNodeId")
                parent_pid = _require_str(command, "parentPlacementId")
                rank = _require_str(command, "rank")
                changed_nodes = set()
                placement_id = instantiate_template(
                    db,
                    template_node_id,
                    parent_pid,
                    rank,
                    local_date=command.get("localDate"),
                    local_time=command.get("localTime"),
                    settings=_load_settings(db),
                    changed_nodes=changed_nodes,
                    uploads_dir=UPLOADS_DIR,
                )
                if changed_nodes:
                    rebuild_backlinks_many(db, changed_nodes)
            elif op == "sortChildren":
                parent_pid = _require_str(command, "parentPlacementId")
                sort_by = _require_str(command, "sortBy")
                sort_children(db, parent_pid, sort_by)
            elif op == "insertTableColumn":
                table_pid = _require_str(command, "tablePlacementId")
                header_text = command.get("headerText", "")
                if header_text is None:
                    header_text = ""
                if raw_before_cursor is None:
                    before_cursor = {"placementId": placement_id or table_pid, "start": 0, "end": 0}
                changed_nodes = set()
                placement_id = insert_table_column(
                    db,
                    table_pid,
                    command.get("index"),
                    header_text=header_text,
                    ensure_header_row=bool(command.get("ensureHeaderRow", False)),
                    changed_nodes=changed_nodes,
                )
                if changed_nodes:
                    rebuild_backlinks_many(db, changed_nodes)
            elif op == "moveTableColumn":
                table_pid = _require_str(command, "tablePlacementId")
                if "fromIndex" not in command or "toIndex" not in command:
                    raise HTTPException(400, "Missing column index")
                if raw_before_cursor is None:
                    before_cursor = {"placementId": placement_id or table_pid, "start": 0, "end": 0}
                placement_id = move_table_column(
                    db, table_pid, command["fromIndex"], command["toIndex"]
                )
            elif op == "duplicateTableColumn":
                table_pid = _require_str(command, "tablePlacementId")
                if "index" not in command:
                    raise HTTPException(400, "Missing index")
                if raw_before_cursor is None:
                    before_cursor = {"placementId": placement_id or table_pid, "start": 0, "end": 0}
                changed_nodes = set()
                placement_id = duplicate_table_column(
                    db,
                    table_pid,
                    command["index"],
                    changed_nodes=changed_nodes,
                    uploads_dir=UPLOADS_DIR,
                )
                if changed_nodes:
                    rebuild_backlinks_many(db, changed_nodes)
            elif op == "deleteTableColumn":
                table_pid = _require_str(command, "tablePlacementId")
                if "index" not in command:
                    raise HTTPException(400, "Missing index")
                if raw_before_cursor is None:
                    before_cursor = {"placementId": placement_id or table_pid, "start": 0, "end": 0}
                placement_id = delete_table_column(db, table_pid, command["index"])
            elif op == "renameTag":
                from_tag = _require_str(command, "fromTag")
                to_tag = _require_str(command, "toTag")
                changed_nodes = set()
                rename_tag(db, from_tag, to_tag, changed_nodes=changed_nodes)
                if changed_nodes:
                    rebuild_backlinks_many(db, changed_nodes)
            elif op == "batch":
                sub_commands = command.get("commands")
                if not isinstance(sub_commands, list):
                    raise HTTPException(400, "batch commands must be a list")
                if len(sub_commands) > MAX_BATCH_COMMANDS:
                    raise HTTPException(400, f"batch exceeds maximum of {MAX_BATCH_COMMANDS} commands")
                for item in sub_commands:
                    if not isinstance(item, dict):
                        raise HTTPException(400, "Each batch command must be an object")
                    sub_cursor = _apply_sub_command_in_capture(db, item)
                    if sub_cursor is not None:
                        batch_last_cursor = sub_cursor
        forward_delta = recorder.forward
        inverse_delta = recorder.inverse
    else:
        raise HTTPException(400, "Unknown command")

    cursor = after_cursor
    if op in {"createPlacement", "splitPlacement", "createMirror", "duplicatePlacement", "instantiateTemplate"}:
        cursor["placementId"] = placement_id
        cursor["start"] = 0
        cursor["end"] = 0
    elif op in {"insertTableColumn", "moveTableColumn", "duplicateTableColumn", "deleteTableColumn"} and raw_cursor is None:
        cursor["placementId"] = placement_id
        cursor["start"] = 0
        cursor["end"] = 0
    elif op == "mergePlacement" and merge_target_pid is not None and merge_join_offset is not None:
        cursor["placementId"] = merge_target_pid
        cursor["start"] = merge_join_offset
        cursor["end"] = merge_join_offset
    elif op == "batch" and raw_cursor is None and batch_last_cursor is not None:
        cursor = batch_last_cursor

    applied = db.execute("SELECT applied_sequence FROM history_state WHERE singleton = 1").fetchone()["applied_sequence"]
    db.execute("DELETE FROM operation_typing WHERE sequence > ?", (applied,))
    db.execute("DELETE FROM operations WHERE sequence > ?", (applied,))
    field = "text" if op == "editText" else "note"
    occurrence = _command_occurrence(command)
    current_time = now()
    forward_json = json.dumps(forward_delta)
    coalesced = False
    if typing_group is not None and op in {"editText", "editNote"} and applied > 0:
        previous = db.execute(
            "SELECT o.command_name, o.created_at, o.forward_ops_json, t.typing_group, t.field, t.node_id, t.placement_key "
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
            and is_delta_payload(json.loads(previous["forward_ops_json"]))
        ):
            db.execute(
                "UPDATE operations SET forward_ops_json = ?, after_cursor_json = ?, created_at = ? WHERE sequence = ?",
                (forward_json, json.dumps(cursor), current_time, applied),
            )
            sequence = applied
            coalesced = True
    if not coalesced:
        db.execute(
            "INSERT INTO operations(id, command_name, forward_ops_json, inverse_ops_json, before_cursor_json, after_cursor_json, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (new_id(), op, forward_json, json.dumps(inverse_delta), json.dumps(before_cursor), json.dumps(cursor), current_time),
        )
        sequence = db.execute("SELECT last_insert_rowid()").fetchone()[0]
        if typing_group is not None and op in {"editText", "editNote"}:
            db.execute(
                "INSERT INTO operation_typing(sequence, typing_group, field, node_id, placement_key) VALUES (?, ?, ?, ?, ?)",
                (sequence, typing_group, field, command.get("nodeId"), occurrence),
            )
    db.execute("UPDATE history_state SET applied_sequence = ? WHERE singleton = 1", (sequence,))
    pruned = _prune_history(db)
    if pruned and orphan_uploads is not None:
        orphan_uploads.extend(pruned)

    if return_delta:
        result: dict[str, Any] = {"delta": client_delta(forward_delta), "cursor": cursor}
    else:
        result = {"snapshot": snapshot(db), "cursor": cursor}
    if delta_changed_meta(forward_delta):
        result["refreshMeta"] = True
    return result


BOOTSTRAP_DIR = ROOT / "bootstrap"
BOOTSTRAP_OPML = BOOTSTRAP_DIR / "workspace.opml"
BOOTSTRAP_META = BOOTSTRAP_DIR / "meta.json"


def _should_auto_bootstrap() -> bool:
    return (
        not TESTING
        and os.environ.get("LOOMTREE_SKIP_BOOTSTRAP") != "1"
        and (DATABASE.resolve() == PERSONAL_DATABASE.resolve() or os.environ.get("LOOMTREE_BOOTSTRAP") == "1")
    )


def seed_bootstrap_if_empty() -> bool:
    if not BOOTSTRAP_OPML.exists():
        return False
    from backend import interchange

    opml_text = BOOTSTRAP_OPML.read_text(encoding="utf-8")
    meta: dict[str, Any] | None = None
    if BOOTSTRAP_META.exists():
        meta = json.loads(BOOTSTRAP_META.read_text(encoding="utf-8"))
    plan = interchange.parse_opml(opml_text, ROOT_ID)

    with transaction() as db:
        count = db.execute("SELECT COUNT(*) FROM nodes").fetchone()[0]
        if count > 0:
            return False
        timestamp = now()
        interchange.insert_clean_plan_in_db(
            db,
            plan,
            rebuild_backlinks=rebuild_backlinks,
            root_id=ROOT_ID,
            timestamp=timestamp,
        )
        if meta:
            for idx, item in enumerate(meta.get("starredItems", [])):
                db.execute(
                    "INSERT OR IGNORE INTO starred_items(id, kind, placement_id, query, label, rank, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        item["id"],
                        item["kind"],
                        item.get("placementId"),
                        item.get("query", ""),
                        item.get("label", ""),
                        item.get("rank", idx),
                        item.get("createdAt") or timestamp,
                    ),
                )
            for tag, color in (meta.get("tagColors") or {}).items():
                db.execute(
                    "INSERT OR IGNORE INTO tag_colors(tag, color, updated_at) VALUES (?, ?, ?)",
                    (tag, color, timestamp),
                )
        db.execute("DELETE FROM operation_typing")
        db.execute("DELETE FROM operations")
        db.execute("UPDATE history_state SET applied_sequence = 0 WHERE singleton = 1")
    logger.info("Seeded bootstrap workspace into %s", DATABASE)
    return True


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    _ensure_initialized()
    if _should_auto_bootstrap():
        seed_bootstrap_if_empty()
    try:
        yield
    finally:
        if DATABASE.exists():
            try:
                conn = sqlite3.connect(DATABASE, timeout=10.0)
                try:
                    conn.execute("PRAGMA busy_timeout = 10000")
                    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                finally:
                    conn.close()
            except sqlite3.Error as exc:
                logger.warning("WAL checkpoint on shutdown skipped: %s", exc)


class SeedNode(BaseModel):
    key: str
    text: str
    collapsed: bool = False
    children: list["SeedNode"] = []


class SeedRequest(BaseModel):
    nodes: list[SeedNode]


app = FastAPI(
    title="OneList",
    version=APP_VERSION,
    lifespan=lifespan,
    docs_url=None if (TESTING or PRODUCTION) else "/docs",
    redoc_url=None if (TESTING or PRODUCTION) else "/redoc",
    openapi_url=None if (TESTING or PRODUCTION) else "/openapi.json",
)


@app.middleware("http")
async def spa_static_fallback(request: Request, call_next: Any) -> Any:
    response = await call_next(request)
    if response.status_code != 404 or request.method not in {"GET", "HEAD"}:
        return response
    path = request.url.path
    if (
        path == "/api"
        or path.startswith("/api/")
        or path in {"/docs", "/redoc", "/openapi.json"}
        or path.startswith("/docs/")
        or path.startswith("/redoc/")
    ):
        return response
    dist_root = DIST_DIR.resolve()
    index_file = dist_root / "index.html"
    if not index_file.is_file():
        return response
    rel = path.lstrip("/")
    if rel:
        candidate = (dist_root / rel).resolve()
        if candidate.is_relative_to(dist_root) and candidate.is_file():
            return FileResponse(candidate)
    return FileResponse(index_file)


@app.middleware("http")
async def csrf_origin_guard(request: Request, call_next: Any) -> Any:
    if request.method in MUTATING_METHODS and request.url.path.startswith("/api/"):
        origin = request.headers.get("origin")
        if origin is not None and origin.strip() != "":
            parsed = urlsplit(origin.strip())
            host = (parsed.hostname or "").lower()
            if parsed.scheme not in {"http", "https"} or host not in LOCALHOST_HOSTS:
                logger.warning(
                    "Blocked cross-origin %s %s from origin=%s",
                    request.method,
                    request.url.path,
                    origin,
                )
                return JSONResponse(
                    status_code=403,
                    content={"detail": "Cross-origin request forbidden"},
                )
    return await call_next(request)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled exception on %s %s", request.method, request.url.path)
    return JSONResponse(status_code=500, content={"detail": "Internal server error"})


@app.get("/api/health")
def health() -> dict[str, Any]:
    with read_connection() as db:
        db.execute("SELECT 1").fetchone()
    return {"ok": True, "version": APP_VERSION}


@app.get("/api/workspace")
def get_workspace() -> dict[str, Any]:
    with read_connection() as db:
        return snapshot(db)


@app.get("/api/search")
def search(
    q: str = "",
    showCompleted: bool | None = None,
    show_completed: bool | None = None,
    rootPlacementId: str | None = None,
    today: str | None = None,
    limit: int | None = None,
    weekStart: str | None = None,
) -> dict[str, Any]:
    visible_completed = True
    if showCompleted is not None:
        visible_completed = showCompleted
    elif show_completed is not None:
        visible_completed = show_completed
    parsed_today = None
    if today is not None and today.strip():
        parsed_today = parse_iso_date(today.strip())
        if parsed_today is None:
            raise HTTPException(400, "Invalid today date; expected YYYY-MM-DD")
    if limit is not None and limit < 0:
        raise HTTPException(400, "Invalid limit")
    resolved_week_start: str | None = None
    if weekStart is not None and weekStart.strip():
        cleaned_ws = weekStart.strip().lower()
        if cleaned_ws not in {"sunday", "monday"}:
            raise HTTPException(400, "Invalid weekStart; expected 'sunday' or 'monday'")
        resolved_week_start = cleaned_ws
    with read_connection() as db:
        return search_workspace(
            db,
            q,
            show_completed=visible_completed,
            today=parsed_today,
            root_placement_id=rootPlacementId,
            limit=limit,
            week_start=resolved_week_start,
        )


@app.get("/api/dates/found")
def found_dates(
    from_date: str | None = Query(default=None, alias="from"),
    to_date: str | None = Query(default=None, alias="to"),
    rootPlacementId: str | None = None,
) -> dict[str, Any]:
    parsed_from: str | None = None
    parsed_to: str | None = None
    if from_date is not None and from_date.strip():
        cleaned_from = from_date.strip()
        if parse_iso_date(cleaned_from) is None:
            raise HTTPException(400, "Invalid from date; expected YYYY-MM-DD")
        parsed_from = cleaned_from
    if to_date is not None and to_date.strip():
        cleaned_to = to_date.strip()
        if parse_iso_date(cleaned_to) is None:
            raise HTTPException(400, "Invalid to date; expected YYYY-MM-DD")
        parsed_to = cleaned_to
    if parsed_from and parsed_to and parsed_from > parsed_to:
        parsed_from, parsed_to = parsed_to, parsed_from

    with read_connection() as db:
        root_row = db.execute("SELECT root_placement_id FROM workspace WHERE singleton = 1").fetchone()
        workspace_root = root_row["root_placement_id"] if root_row else ROOT_ID
        root = rootPlacementId or workspace_root

        placements: dict[str, sqlite3.Row] = {}
        children: dict[str, list[sqlite3.Row]] = {}
        for row in db.execute(
            "SELECT id, parent_placement_id, node_id, kind, rank FROM placements "
            "ORDER BY parent_placement_id, rank COLLATE BINARY, id"
        ):
            placements[row["id"]] = row
            if row["parent_placement_id"]:
                children.setdefault(row["parent_placement_id"], []).append(row)

        if root not in placements:
            return {"dates": []}

        nodes: dict[str, sqlite3.Row] = {
            row["id"]: row
            for row in db.execute("SELECT id, text_json, note_json, completed_at FROM nodes")
        }

        entries: list[dict[str, Any]] = []
        seen_keys: set[tuple[str, str, str | None, str]] = set()
        visited_placements: set[str] = set()
        stack: list[sqlite3.Row] = []
        # Include root itself if it is a real node placement (zoomed scope)
        root_placement = placements[root]
        if root_placement["node_id"]:
            stack.append(root_placement)
        else:
            stack.extend(reversed(children.get(root, [])))

        while stack:
            placement = stack.pop()
            pid = placement["id"]
            if pid in visited_placements:
                continue
            visited_placements.add(pid)
            nid = placement["node_id"]
            node = nodes.get(nid) if nid else None
            if node is not None:
                try:
                    text_doc = json.loads(node["text_json"])
                except (TypeError, ValueError):
                    text_doc = {"text": "", "marks": []}
                try:
                    note_doc = json.loads(node["note_json"])
                except (TypeError, ValueError):
                    note_doc = {"text": "", "marks": []}
                title = text_doc.get("text", "") if isinstance(text_doc, dict) else ""
                completed = node["completed_at"] is not None
                for source_name, doc_obj in (("title", text_doc), ("note", note_doc)):
                    marks = doc_obj.get("marks") if isinstance(doc_obj, dict) else None
                    if not isinstance(marks, list):
                        continue
                    for mark in marks:
                        if not isinstance(mark, dict) or mark.get("kind") != "date":
                            continue
                        m_date = mark.get("date")
                        if not isinstance(m_date, str) or not is_valid_iso_date(m_date):
                            continue
                        raw_end = mark.get("endDate")
                        m_end = (
                            raw_end
                            if isinstance(raw_end, str) and is_valid_iso_date(raw_end) and raw_end >= m_date
                            else None
                        )
                        if parsed_from and parsed_to:
                            if not date_ranges_overlap(m_date, m_end, parsed_from, parsed_to):
                                continue
                        elif parsed_from:
                            if (m_end or m_date) < parsed_from:
                                continue
                        elif parsed_to:
                            if m_date > parsed_to:
                                continue
                        dedup_key = (pid, m_date, m_end, source_name)
                        if dedup_key in seen_keys:
                            continue
                        seen_keys.add(dedup_key)
                        entries.append({
                            "placementId": pid,
                            "nodeId": nid,
                            "title": title,
                            "date": m_date,
                            "endDate": m_end,
                            "source": source_name,
                            "completed": completed,
                        })
            for child in reversed(children.get(pid, [])):
                stack.append(child)

        entries.sort(
            key=lambda item: (
                item["date"],
                item["endDate"] or item["date"],
                0 if item["source"] == "title" else 1,
                item["title"].lower(),
                item["placementId"],
            )
        )
        return {"dates": entries}


@app.post("/api/import/plain")
def import_plain(body: dict[str, Any]) -> dict[str, Any]:
    from backend import interchange

    orphans: list[str] = []

    def _on_written(db: sqlite3.Connection) -> None:
        orphans.extend(_prune_history(db))

    result = interchange.import_plain(
        body,
        transaction=transaction,
        snapshot=snapshot,
        history_payload=history_payload,
        rebuild_backlinks=rebuild_backlinks,
        root_id=ROOT_ID,
        on_history_written=_on_written,
    )
    if orphans:
        _unlink_orphan_uploads(orphans)
    return result


@app.post("/api/import/opml")
def import_opml(body: dict[str, Any]) -> dict[str, Any]:
    from backend import interchange

    orphans: list[str] = []

    def _on_written(db: sqlite3.Connection) -> None:
        orphans.extend(_prune_history(db))

    result = interchange.import_opml(
        body,
        transaction=transaction,
        snapshot=snapshot,
        history_payload=history_payload,
        rebuild_backlinks=rebuild_backlinks,
        root_id=ROOT_ID,
        on_history_written=_on_written,
    )
    if orphans:
        _unlink_orphan_uploads(orphans)
    return result


@app.post("/api/import/markdown")
def import_markdown(body: dict[str, Any]) -> dict[str, Any]:
    from backend import interchange

    orphans: list[str] = []

    def _on_written(db: sqlite3.Connection) -> None:
        orphans.extend(_prune_history(db))

    result = interchange.import_markdown(
        body,
        transaction=transaction,
        snapshot=snapshot,
        history_payload=history_payload,
        rebuild_backlinks=rebuild_backlinks,
        root_id=ROOT_ID,
        on_history_written=_on_written,
    )
    if orphans:
        _unlink_orphan_uploads(orphans)
    return result


@app.post("/api/export")
def export_scoped(body: dict[str, Any]) -> dict[str, str]:
    from backend import interchange

    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid export payload")
    fmt = body.get("format")
    if fmt not in {"opml", "markdown", "plain", "html"}:
        raise HTTPException(400, "Invalid export format")
    placement_id = body.get("placementId")
    if placement_id is not None and (not isinstance(placement_id, str) or not placement_id.strip()):
        raise HTTPException(400, "Invalid placementId")
    placement_ids = body.get("placementIds")
    if placement_ids is not None:
        if not isinstance(placement_ids, list) or not placement_ids:
            raise HTTPException(400, "Invalid placementIds")
        if not all(isinstance(pid, str) and pid.strip() for pid in placement_ids):
            raise HTTPException(400, "Invalid placementIds")

    with read_connection() as db:
        data = snapshot(db)
        links = None
        if fmt == "opml":
            links = [
                dict(row)
                for row in db.execute(
                    "SELECT source_node_id, target_node_id, start_offset, end_offset, display_text "
                    "FROM backlinks ORDER BY source_node_id, target_node_id, start_offset"
                ).fetchall()
            ]
        if fmt == "opml":
            content = interchange.export_opml(
                data, links, placement_id=placement_id, placement_ids=placement_ids
            )
        elif fmt == "markdown":
            content = interchange.export_markdown(
                data, placement_id=placement_id, placement_ids=placement_ids
            )
        elif fmt == "plain":
            content = interchange.export_plain(
                data, placement_id=placement_id, placement_ids=placement_ids
            )
        else:
            content = interchange.export_formatted_html(
                data, placement_id=placement_id, placement_ids=placement_ids
            )

    base = "onelist-export"
    if placement_id and placement_id != ROOT_ID and not placement_ids:
        placements_by_id = {p["id"]: p for p in data["placements"]}
        nodes_by_id = {n["id"]: n for n in data["nodes"]}
        p_row = placements_by_id.get(placement_id)
        if p_row and p_row.get("nodeId") in nodes_by_id:
            raw_title = nodes_by_id[p_row["nodeId"]]["text"]["text"]
            slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", raw_title).strip("-").lower()[:48]
            if slug:
                base = slug
    ext = {"opml": "opml", "markdown": "md", "plain": "txt", "html": "html"}[fmt]
    return {"format": fmt, "content": content, "filename": f"{base}.{ext}"}


@app.get("/api/export/plain", response_class=PlainTextResponse)
def export_plain(rootPlacementId: str | None = None) -> str:
    from backend import interchange

    with read_connection() as db:
        data = snapshot(db)
    return interchange.export_plain(data, placement_id=rootPlacementId)


@app.get("/api/export/opml", response_class=PlainTextResponse)
def export_opml(rootPlacementId: str | None = None) -> str:
    from backend import interchange

    with read_connection() as db:
        data = snapshot(db)
        links = [
            dict(row)
            for row in db.execute(
                "SELECT source_node_id, target_node_id, start_offset, end_offset, display_text "
                "FROM backlinks ORDER BY source_node_id, target_node_id, start_offset"
            ).fetchall()
        ]
    return interchange.export_opml(data, links, placement_id=rootPlacementId)


@app.post("/api/commands")
def commands(command: dict[str, Any], request: Request) -> dict[str, Any]:
    orphans: list[str] = []
    with transaction() as db:
        result = execute_command(
            db,
            command,
            return_delta=_wants_delta(request),
            orphan_uploads=orphans,
        )
    if orphans:
        _unlink_orphan_uploads(orphans)
    return result


@app.get("/api/nodes/{node_id}/backlinks")
def backlinks(node_id: str) -> list[dict[str, Any]]:
    with read_connection() as db:
        return [
            dict(row)
            for row in db.execute(
                "SELECT source_node_id, target_node_id, start_offset, end_offset, display_text "
                "FROM backlinks WHERE target_node_id = ? ORDER BY source_node_id, start_offset",
                (node_id,),
            ).fetchall()
        ]


@app.get("/api/backlinks")
def all_backlinks() -> list[dict[str, Any]]:
    with read_connection() as db:
        return [
            dict(row)
            for row in db.execute(
                "SELECT source_node_id, target_node_id, start_offset, end_offset, display_text "
                "FROM backlinks ORDER BY target_node_id, source_node_id, start_offset"
            ).fetchall()
        ]


def _collect_unreferenced_storage(
    db: sqlite3.Connection, candidates: set[str]
) -> list[str]:
    orphans: list[str] = []
    for storage_name in candidates:
        still_live = db.execute(
            "SELECT 1 FROM attachments WHERE storage_name = ? LIMIT 1",
            (storage_name,),
        ).fetchone()
        if still_live:
            continue
        still_in_history = db.execute(
            "SELECT 1 FROM operations WHERE instr(forward_ops_json, ?) > 0 "
            "OR instr(inverse_ops_json, ?) > 0 LIMIT 1",
            (storage_name, storage_name),
        ).fetchone()
        if not still_in_history:
            orphans.append(storage_name)
    return orphans


def _record_meta_operation(
    db: sqlite3.Connection,
    command_name: str,
    forward_delta: dict[str, Any],
    inverse_delta: dict[str, Any],
    *,
    orphan_uploads: list[str] | None = None,
) -> None:
    applied = db.execute(
        "SELECT applied_sequence FROM history_state WHERE singleton = 1"
    ).fetchone()["applied_sequence"]
    redo_rows = db.execute(
        "SELECT forward_ops_json, inverse_ops_json FROM operations WHERE sequence > ?",
        (applied,),
    ).fetchall()
    redo_candidates: set[str] = set()
    for row in redo_rows:
        for raw_json in (row["forward_ops_json"], row["inverse_ops_json"]):
            if '"attachments"' in raw_json:
                try:
                    redo_candidates.update(extract_delta_storage_names(json.loads(raw_json)))
                except (TypeError, ValueError):
                    pass
    db.execute("DELETE FROM operation_typing WHERE sequence > ?", (applied,))
    db.execute("DELETE FROM operations WHERE sequence > ?", (applied,))
    empty_cursor = json.dumps({"placementId": None, "start": 0, "end": 0})
    db.execute(
        "INSERT INTO operations(id, command_name, forward_ops_json, inverse_ops_json, "
        "before_cursor_json, after_cursor_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            new_id(),
            command_name,
            json.dumps(forward_delta),
            json.dumps(inverse_delta),
            empty_cursor,
            empty_cursor,
            now(),
        ),
    )
    sequence = db.execute("SELECT last_insert_rowid()").fetchone()[0]
    db.execute("UPDATE history_state SET applied_sequence = ? WHERE singleton = 1", (sequence,))
    pruned = _prune_history(db)
    if redo_candidates:
        pruned.extend(_collect_unreferenced_storage(db, redo_candidates))
    if pruned and orphan_uploads is not None:
        orphan_uploads.extend(pruned)


@app.get("/api/attachments")
def list_attachments() -> list[dict[str, Any]]:
    with read_connection() as db:
        rows = db.execute("SELECT * FROM attachments ORDER BY created_at, id").fetchall()
        return [_attachment_dto(row) for row in rows]


@app.get("/api/attachments/export.zip")
def export_attachments_zip() -> Response:
    with read_connection() as db:
        rows = db.execute(
            "SELECT id, filename, storage_name FROM attachments ORDER BY created_at ASC, id ASC"
        ).fetchall()
    buf = io.BytesIO()
    used_names: set[str] = set()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for row in rows:
            file_path = _resolve_upload_path(row["storage_name"])
            if file_path is None or not file_path.is_file():
                continue
            safe_name = _safe_filename(row["filename"])
            stem = Path(safe_name).stem or "attachment"
            suffix = Path(safe_name).suffix
            candidate = safe_name
            counter = 2
            while candidate.lower() in used_names:
                candidate = f"{stem} ({counter}){suffix}"
                counter += 1
            used_names.add(candidate.lower())
            zf.writestr(candidate, file_path.read_bytes())
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={
            "Content-Disposition": 'attachment; filename="onelist-attachments.zip"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@app.post("/api/nodes/{node_id}/attachments")
async def upload_attachment(node_id: str, request: Request) -> dict[str, Any]:
    content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if content_type == "application/json":
        body_bytes = await _read_bounded_body(
            request,
            MAX_JSON_ATTACHMENT_BODY_BYTES,
            "Attachment exceeds 25 MB limit",
        )
        try:
            payload = json.loads(body_bytes.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as error:
            raise HTTPException(400, "Invalid JSON payload") from error
        if not isinstance(payload, dict):
            raise HTTPException(400, "Invalid JSON payload")
        filename = _safe_filename(str(payload.get("filename") or "attachment.bin"))
        mime_type = _validate_mime_type(str(payload.get("mimeType") or ""))
        data_b64 = payload.get("dataBase64")
        if not isinstance(data_b64, str):
            raise HTTPException(400, "Missing attachment data")
        try:
            raw_bytes = base64.b64decode(data_b64, validate=True)
        except Exception as error:
            raise HTTPException(400, "Invalid base64 attachment") from error
    else:
        filename = _safe_filename(request.headers.get("x-filename") or "attachment.bin")
        mime_type = _validate_mime_type(content_type)
        raw_bytes = await _read_bounded_body(
            request,
            MAX_ATTACHMENT_BYTES,
            "Attachment exceeds 25 MB limit",
        )

    if not raw_bytes:
        raise HTTPException(400, "Empty attachment")
    if len(raw_bytes) > MAX_ATTACHMENT_BYTES:
        raise HTTPException(413, "Attachment exceeds 25 MB limit")

    if not mime_type or mime_type == "application/octet-stream":
        guessed, _ = mimetypes.guess_type(filename)
        candidate = (guessed or "application/octet-stream").strip().lower()
        mime_type = candidate if MIME_TYPE_RE.match(candidate) else "application/octet-stream"

    # Fail fast before disk I/O if the target node does not exist.
    with read_connection() as db:
        if not db.execute("SELECT 1 FROM nodes WHERE id = ?", (node_id,)).fetchone():
            raise HTTPException(404, "Unknown node")

    attachment_id = new_id()
    storage_name = f"{attachment_id}_{filename}"
    target_path = _resolve_upload_path(storage_name)
    if target_path is None:
        raise HTTPException(400, "Invalid attachment filename")
    timestamp = now()

    # Write payload to a temporary file outside the SQLite write transaction.
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    orphans: list[str] = []
    try:
        fd, tmp_name = tempfile.mkstemp(prefix=".upload_", dir=UPLOADS_DIR)
        tmp_path = Path(tmp_name)
        with os.fdopen(fd, "wb") as handle:
            handle.write(raw_bytes)

        with transaction() as db:
            exists = db.execute("SELECT 1 FROM nodes WHERE id = ?", (node_id,)).fetchone()
            if not exists:
                raise HTTPException(404, "Unknown node")
            default_width: int | None = None
            if mime_type.startswith("image/"):
                settings = _load_settings(db)
                img_size = settings.get("imageThumbnailSize") or settings.get("imageThumbSize")
                default_width = 200 if img_size == "small" else 480
            with capture_delta(db) as recorder:
                db.execute(
                    "INSERT INTO attachments(id, node_id, filename, mime_type, size_bytes, storage_name, display_width, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (attachment_id, node_id, filename, mime_type, len(raw_bytes), storage_name, default_width, timestamp),
                )
            _record_meta_operation(
                db,
                "uploadAttachment",
                recorder.forward,
                recorder.inverse,
                orphan_uploads=orphans,
            )
            row = db.execute("SELECT * FROM attachments WHERE id = ?", (attachment_id,)).fetchone()
            dto = _attachment_dto(row)

        os.replace(tmp_path, target_path)
        tmp_path = None
        if orphans:
            _unlink_orphan_uploads(orphans)
        return dto
    finally:
        if tmp_path is not None and tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def _serve_attachment_file(attachment_id: str, *, download: int = 0, inline: int = 0) -> FileResponse:
    with read_connection() as db:
        row = db.execute("SELECT * FROM attachments WHERE id = ?", (attachment_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Attachment not found")
    file_path = _resolve_upload_path(row["storage_name"])
    if file_path is None or not file_path.is_file():
        raise HTTPException(404, "Attachment file missing")
    try:
        with file_path.open("rb") as handle:
            header = handle.read(32)
    except OSError as error:
        raise HTTPException(404, "Attachment file missing") from error
    stored_mime = (row["mime_type"] or "application/octet-stream").strip().lower()
    sniffed = _sniff_safe_image_mime(header)
    is_verified_inline_pdf = (
        bool(inline)
        and not download
        and stored_mime == "application/pdf"
        and header.startswith(b"%PDF-")
    )
    can_inline_image = (
        not download
        and bool(MIME_TYPE_RE.match(stored_mime))
        and stored_mime in SAFE_INLINE_IMAGE_TYPES
        and sniffed == stored_mime
    )
    if is_verified_inline_pdf:
        disposition = "inline"
        response_media_type = "application/pdf"
    elif can_inline_image:
        disposition = "inline"
        response_media_type = stored_mime
    else:
        disposition = "attachment"
        response_media_type = "application/octet-stream"
    return FileResponse(
        path=file_path,
        media_type=response_media_type,
        headers={
            "Content-Disposition": _content_disposition(disposition, row["filename"]),
            "X-Content-Type-Options": "nosniff",
        },
    )


@app.get("/api/attachments/{attachment_id}/content")
def get_attachment_content(attachment_id: str, download: int = 0, inline: int = 0) -> FileResponse:
    return _serve_attachment_file(attachment_id, download=download, inline=inline)


@app.get("/api/attachments/{attachment_id}/file")
def get_attachment_file(attachment_id: str, download: int = 0, inline: int = 0) -> FileResponse:
    return _serve_attachment_file(attachment_id, download=download, inline=inline)


@app.patch("/api/attachments/{attachment_id}")
def update_attachment(attachment_id: str, body: dict[str, Any]) -> dict[str, Any]:
    width = body.get("displayWidth")
    if width is not None:
        if not isinstance(width, (int, float)) or isinstance(width, bool):
            raise HTTPException(400, "Invalid displayWidth")
        width = max(120, min(1200, int(round(width))))
    orphans: list[str] = []
    with transaction() as db:
        row = db.execute("SELECT * FROM attachments WHERE id = ?", (attachment_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Attachment not found")
        with capture_delta(db) as recorder:
            db.execute("UPDATE attachments SET display_width = ? WHERE id = ?", (width, attachment_id))
        _record_meta_operation(
            db,
            "resizeAttachment",
            recorder.forward,
            recorder.inverse,
            orphan_uploads=orphans,
        )
        updated = db.execute("SELECT * FROM attachments WHERE id = ?", (attachment_id,)).fetchone()
        dto = _attachment_dto(updated)
    if orphans:
        _unlink_orphan_uploads(orphans)
    return dto


@app.delete("/api/attachments/{attachment_id}")
def delete_attachment(attachment_id: str) -> dict[str, bool]:
    orphans: list[str] = []
    with transaction() as db:
        row = db.execute("SELECT storage_name FROM attachments WHERE id = ?", (attachment_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Attachment not found")
        with capture_delta(db) as recorder:
            db.execute("DELETE FROM attachments WHERE id = ?", (attachment_id,))
        _record_meta_operation(
            db,
            "deleteAttachment",
            recorder.forward,
            recorder.inverse,
            orphan_uploads=orphans,
        )
    if orphans:
        _unlink_orphan_uploads(orphans)
    return {"ok": True}


@app.get("/api/starred")
def list_starred() -> list[dict[str, Any]]:
    with read_connection() as db:
        rows = db.execute("SELECT * FROM starred_items ORDER BY rank ASC, created_at ASC, id ASC").fetchall()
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
        next_rank = db.execute("SELECT COALESCE(MAX(rank), -1) + 1 FROM starred_items").fetchone()[0]
        db.execute(
            "INSERT INTO starred_items(id, kind, placement_id, query, label, rank, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (star_id, kind, placement_id, query if kind == "search" else "", label, next_rank, now()),
        )
        created = db.execute("SELECT * FROM starred_items WHERE id = ?", (star_id,)).fetchone()
        return _starred_dto(created)


@app.patch("/api/starred/reorder")
def reorder_starred(body: dict[str, Any]) -> list[dict[str, Any]]:
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid reorder payload")
    ids = body.get("ids")
    if not isinstance(ids, list) or not all(isinstance(item, str) and item.strip() for item in ids):
        raise HTTPException(400, "ids must be a list of non-empty strings")
    if len(set(ids)) != len(ids):
        raise HTTPException(400, "ids must not contain duplicates")
    with transaction() as db:
        existing_rows = db.execute(
            "SELECT id FROM starred_items ORDER BY rank ASC, created_at ASC, id ASC"
        ).fetchall()
        existing_ids = [row["id"] for row in existing_rows]
        existing_set = set(existing_ids)
        unknown = [sid for sid in ids if sid not in existing_set]
        if unknown:
            raise HTTPException(404, f"Unknown starred item id: {unknown[0]}")
        provided_set = set(ids)
        final_order = list(ids) + [sid for sid in existing_ids if sid not in provided_set]
        for rank, sid in enumerate(final_order):
            db.execute("UPDATE starred_items SET rank = ? WHERE id = ?", (rank, sid))
        rows = db.execute(
            "SELECT * FROM starred_items ORDER BY rank ASC, created_at ASC, id ASC"
        ).fetchall()
        return [_starred_dto(row) for row in rows]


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


def _normalize_shortcut_code(raw: Any) -> str:
    if not isinstance(raw, str):
        raise HTTPException(400, "Shortcut code must be a string")
    code = raw.strip().lower()
    if not code or len(code) > 64:
        raise HTTPException(400, "Shortcut code must be between 1 and 64 characters")
    return code


@app.get("/api/shortcuts")
def list_shortcuts() -> list[dict[str, Any]]:
    with read_connection() as db:
        rows = db.execute(
            "SELECT * FROM shortcuts ORDER BY lower(code) ASC, created_at ASC, id ASC"
        ).fetchall()
        return [_shortcut_dto(row) for row in rows]


@app.post("/api/shortcuts")
def create_shortcut(body: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid shortcut payload")
    code = _normalize_shortcut_code(body.get("code"))
    target_type = body.get("targetType")
    if target_type not in {"placement", "search"}:
        raise HTTPException(400, "Invalid targetType; expected 'placement' or 'search'")
    raw_pid = body.get("placementId")
    placement_id = raw_pid.strip() if isinstance(raw_pid, str) and raw_pid.strip() else None
    raw_query = body.get("query")
    query_val = raw_query.strip() if isinstance(raw_query, str) and raw_query.strip() else None
    label = str(body.get("label") or "").strip()

    if target_type == "placement":
        if not placement_id:
            raise HTTPException(400, "Placement shortcut requires placementId")
        query_val = None
    else:
        if not query_val:
            raise HTTPException(400, "Search shortcut requires a non-empty query")

    with transaction() as db:
        if placement_id is not None:
            if not db.execute("SELECT 1 FROM placements WHERE id = ?", (placement_id,)).fetchone():
                raise HTTPException(404, "Unknown placement")
        dup = db.execute("SELECT 1 FROM shortcuts WHERE lower(code) = lower(?)", (code,)).fetchone()
        if dup:
            raise HTTPException(409, f"Shortcut code '{code}' already exists")
        shortcut_id = new_id()
        db.execute(
            "INSERT INTO shortcuts(id, code, target_type, placement_id, query, label, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (shortcut_id, code, target_type, placement_id, query_val, label, now()),
        )
        created = db.execute("SELECT * FROM shortcuts WHERE id = ?", (shortcut_id,)).fetchone()
        return _shortcut_dto(created)


@app.patch("/api/shortcuts/{shortcut_id}")
def update_shortcut(shortcut_id: str, body: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid shortcut payload")
    with transaction() as db:
        row = db.execute("SELECT * FROM shortcuts WHERE id = ?", (shortcut_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Shortcut not found")

        code = _normalize_shortcut_code(body["code"]) if "code" in body else row["code"]
        target_type = body["targetType"] if "targetType" in body else row["target_type"]
        if target_type not in {"placement", "search"}:
            raise HTTPException(400, "Invalid targetType; expected 'placement' or 'search'")
        if "placementId" in body:
            raw_pid = body["placementId"]
            placement_id = raw_pid.strip() if isinstance(raw_pid, str) and raw_pid.strip() else None
        else:
            placement_id = row["placement_id"]
        if "query" in body:
            raw_query = body["query"]
            query_val = raw_query.strip() if isinstance(raw_query, str) and raw_query.strip() else None
        else:
            query_val = row["query"]
        label = str(body["label"] or "").strip() if "label" in body else row["label"]

        if target_type == "placement":
            if not placement_id:
                raise HTTPException(400, "Placement shortcut requires placementId")
            query_val = None
        else:
            if not query_val:
                raise HTTPException(400, "Search shortcut requires a non-empty query")

        if placement_id is not None:
            if not db.execute("SELECT 1 FROM placements WHERE id = ?", (placement_id,)).fetchone():
                raise HTTPException(404, "Unknown placement")
        dup = db.execute(
            "SELECT 1 FROM shortcuts WHERE lower(code) = lower(?) AND id <> ?",
            (code, shortcut_id),
        ).fetchone()
        if dup:
            raise HTTPException(409, f"Shortcut code '{code}' already exists")

        db.execute(
            "UPDATE shortcuts SET code = ?, target_type = ?, placement_id = ?, query = ?, label = ? WHERE id = ?",
            (code, target_type, placement_id, query_val, label, shortcut_id),
        )
        updated = db.execute("SELECT * FROM shortcuts WHERE id = ?", (shortcut_id,)).fetchone()
        return _shortcut_dto(updated)


@app.delete("/api/shortcuts/{shortcut_id}")
def delete_shortcut(shortcut_id: str) -> dict[str, bool]:
    with transaction() as db:
        row = db.execute("SELECT 1 FROM shortcuts WHERE id = ?", (shortcut_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Shortcut not found")
        db.execute("DELETE FROM shortcuts WHERE id = ?", (shortcut_id,))
    return {"ok": True}


VALID_TAG_COLORS = {"red", "orange", "yellow", "green", "teal", "sky", "blue", "purple", "pink", "gray"}

SETTING_DEFAULTS: dict[str, Any] = {
    "theme": "light",
    "font": "sans",
    "density": "default",
}
SETTING_ENUMS: dict[str, frozenset[str]] = {
    "theme": frozenset({"light", "dark", "system"}),
    "font": frozenset({"sans", "serif", "mono"}),
    "density": frozenset({"default", "compact", "comfortable"}),
    "weekStart": frozenset({"sunday", "monday"}),
    "imageThumbSize": frozenset({"big", "small"}),
    "imageThumbnailSize": frozenset({"big", "small"}),
    "sidebarOpen": frozenset({"true", "false"}),
    "timeFormat": frozenset({"12h", "24h"}),
    "homeLayoutMode": frozenset({"list", "board", "table"}),
}
SETTING_STRINGS: frozenset[str] = frozenset({
    "dateFormat",
    "userName",
    "userEmail",
    "userInitials",
})
ALLOWED_SETTING_KEYS: frozenset[str] = frozenset(SETTING_ENUMS.keys()) | SETTING_STRINGS


def _load_settings(db: sqlite3.Connection) -> dict[str, Any]:
    result = dict(SETTING_DEFAULTS)
    rows = db.execute("SELECT key, value_json FROM settings ORDER BY key").fetchall()
    for row in rows:
        try:
            result[row["key"]] = json.loads(row["value_json"])
        except (TypeError, ValueError):
            pass
    return result


@app.get("/api/settings")
def get_settings() -> dict[str, Any]:
    with read_connection() as db:
        return _load_settings(db)


@app.put("/api/settings")
def update_settings(body: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid settings payload")
    validated: list[tuple[str, Any]] = []
    for key, value in body.items():
        if key not in ALLOWED_SETTING_KEYS:
            raise HTTPException(400, f"Unknown setting: {key}")
        if value is None:
            validated.append((key, None))
            continue
        if key in SETTING_ENUMS:
            if not isinstance(value, str) or value not in SETTING_ENUMS[key]:
                raise HTTPException(400, f"Invalid value for {key}")
            validated.append((key, value))
        elif key in SETTING_STRINGS:
            if not isinstance(value, str) or len(value) > 200:
                raise HTTPException(400, f"Invalid value for {key}")
            validated.append((key, value))
    timestamp = now()
    with transaction() as db:
        for key, value in validated:
            if value is None:
                db.execute("DELETE FROM settings WHERE key = ?", (key,))
            else:
                db.execute(
                    "INSERT INTO settings(key, value_json, updated_at) VALUES (?, ?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
                    (key, json.dumps(value), timestamp),
                )
        return _load_settings(db)


@app.get("/api/tags")
def list_tags() -> dict[str, list[dict[str, Any]]]:
    with read_connection() as db:
        color_rows = db.execute("SELECT tag, color FROM tag_colors").fetchall()
        colors = {row["tag"]: row["color"] for row in color_rows}
        counts: dict[str, int] = {}
        node_rows = db.execute("SELECT text_json, note_json FROM nodes").fetchall()
        for row in node_rows:
            seen_in_node: set[str] = set()
            for col in ("text_json", "note_json"):
                try:
                    doc = json.loads(row[col])
                except (TypeError, ValueError):
                    continue
                text = doc.get("text", "") if isinstance(doc, dict) else ""
                if not text:
                    continue
                for tok in extract_tokens(text)["tokens"]:
                    seen_in_node.add(tok["raw"].lower())
            for tag_key in seen_in_node:
                counts[tag_key] = counts.get(tag_key, 0) + 1
        items = [
            {"tag": tag_key, "count": count, "color": colors.get(tag_key)}
            for tag_key, count in counts.items()
        ]
        items.sort(key=lambda item: (-item["count"], item["tag"]))
        return {"tags": items}


@app.get("/api/tag-colors")
def list_tag_colors() -> dict[str, str]:
    with read_connection() as db:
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


@app.get("/api/link-title")
async def get_link_title(url: str = "") -> dict[str, str | None]:
    raw = url.strip()
    if not raw:
        raise HTTPException(400, "url is required")
    try:
        title = await resolve_link_title(raw)
    except InvalidLinkUrlError as error:
        raise HTTPException(400, str(error)) from error
    return {"url": raw, "title": title}


@app.post("/api/history/undo")
def undo(request: Request) -> dict[str, Any]:
    wants_delta = _wants_delta(request)
    with transaction() as db:
        state = db.execute("SELECT applied_sequence FROM history_state WHERE singleton = 1").fetchone()
        return history_result(db, state["applied_sequence"], False, return_delta=wants_delta)


@app.post("/api/history/redo")
def redo(request: Request) -> dict[str, Any]:
    wants_delta = _wants_delta(request)
    with transaction() as db:
        state = db.execute("SELECT applied_sequence FROM history_state WHERE singleton = 1").fetchone()
        next_row = db.execute(
            "SELECT sequence FROM operations WHERE sequence > ? ORDER BY sequence LIMIT 1",
            (state["applied_sequence"],),
        ).fetchone()
        if next_row:
            return history_result(db, next_row["sequence"], True, return_delta=wants_delta)
        db.execute("DELETE FROM operation_typing WHERE sequence = ?", (state["applied_sequence"],))
        cursor = {"placementId": None, "start": 0, "end": 0}
        if wants_delta:
            return {"delta": client_delta(empty_delta()), "cursor": cursor}
        return {"snapshot": snapshot(db), "cursor": cursor}


def _require_public_api_auth(request: Request) -> None:
    expected = os.environ.get("ONELIST_API_KEY", "").strip()
    if not expected:
        return
    auth_header = request.headers.get("authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(401, "Unauthorized")
    token = auth_header[len("Bearer "):].strip()
    if not token or not hmac.compare_digest(token, expected):
        raise HTTPException(401, "Unauthorized")


def _resolve_public_parent_id(db: sqlite3.Connection, raw_parent_id: str | None) -> str:
    if not raw_parent_id or not raw_parent_id.strip():
        return ROOT_ID
    candidate = raw_parent_id.strip()
    if db.execute("SELECT 1 FROM placements WHERE id = ?", (candidate,)).fetchone():
        return candidate
    shortcut = db.execute(
        "SELECT placement_id FROM shortcuts WHERE lower(code) = lower(?) AND target_type = 'placement'",
        (candidate,),
    ).fetchone()
    if shortcut and shortcut["placement_id"]:
        if db.execute("SELECT 1 FROM placements WHERE id = ?", (shortcut["placement_id"],)).fetchone():
            return shortcut["placement_id"]
    raise HTTPException(404, f"Unknown parent placement: {candidate}")


def _next_child_rank(db: sqlite3.Connection, parent_placement_id: str, position: str = "bottom") -> str:
    rows = db.execute(
        "SELECT rank FROM placements WHERE parent_placement_id = ? ORDER BY rank COLLATE BINARY ASC, id ASC",
        (parent_placement_id,),
    ).fetchall()
    ranks = [row["rank"] for row in rows]
    if not ranks:
        return "a"
    if position == "top":
        candidate = rank_between(None, ranks[0])
        return candidate if candidate is not None else resolve_rank(ranks, "0")
    candidate = rank_between(ranks[-1], None)
    return candidate if candidate is not None else resolve_rank(ranks, ranks[-1] + "a")


def _public_node_dto(
    db: sqlite3.Connection,
    placement_row: sqlite3.Row,
    node_row: sqlite3.Row,
    *,
    child_count: int | None = None,
) -> dict[str, Any]:
    try:
        text_doc = json.loads(node_row["text_json"])
    except (TypeError, ValueError):
        text_doc = {"text": "", "marks": []}
    try:
        note_doc = json.loads(node_row["note_json"])
    except (TypeError, ValueError):
        note_doc = {"text": "", "marks": []}
    if child_count is None:
        child_count = db.execute(
            "SELECT COUNT(*) FROM placements WHERE parent_placement_id = ?",
            (placement_row["id"],),
        ).fetchone()[0]
    return {
        "placementId": placement_row["id"],
        "nodeId": node_row["id"],
        "parentPlacementId": placement_row["parent_placement_id"],
        "text": text_doc.get("text", "") if isinstance(text_doc, dict) else "",
        "note": note_doc.get("text", "") if isinstance(note_doc, dict) else "",
        "completed": node_row["completed_at"] is not None,
        "completedAt": node_row["completed_at"],
        "layoutMode": node_row["layout_mode"],
        "collapsed": bool(placement_row["is_collapsed"]),
        "rank": placement_row["rank"],
        "childCount": child_count,
        "createdAt": node_row["created_at"],
        "updatedAt": node_row["updated_at"],
    }


def _list_public_children(db: sqlite3.Connection, parent_placement_id: str) -> list[dict[str, Any]]:
    rows = db.execute(
        "SELECT p.id AS p_id, p.parent_placement_id, p.node_id, p.rank, p.is_collapsed, "
        "n.id AS n_id, n.text_json, n.note_json, n.completed_at, n.layout_mode, n.created_at, n.updated_at, "
        "(SELECT COUNT(*) FROM placements c WHERE c.parent_placement_id = p.id) AS child_count "
        "FROM placements p JOIN nodes n ON n.id = p.node_id "
        "WHERE p.parent_placement_id = ? "
        "ORDER BY p.rank COLLATE BINARY ASC, p.id ASC",
        (parent_placement_id,),
    ).fetchall()
    items: list[dict[str, Any]] = []
    for row in rows:
        try:
            text_doc = json.loads(row["text_json"])
        except (TypeError, ValueError):
            text_doc = {"text": "", "marks": []}
        try:
            note_doc = json.loads(row["note_json"])
        except (TypeError, ValueError):
            note_doc = {"text": "", "marks": []}
        items.append({
            "placementId": row["p_id"],
            "nodeId": row["n_id"],
            "parentPlacementId": row["parent_placement_id"],
            "text": text_doc.get("text", "") if isinstance(text_doc, dict) else "",
            "note": note_doc.get("text", "") if isinstance(note_doc, dict) else "",
            "completed": row["completed_at"] is not None,
            "completedAt": row["completed_at"],
            "layoutMode": row["layout_mode"],
            "collapsed": bool(row["is_collapsed"]),
            "rank": row["rank"],
            "childCount": row["child_count"],
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
        })
    return items


@app.get("/api/v1/nodes")
def public_list_nodes(
    request: Request,
    parentId: str | None = None,
    parent_id: str | None = None,
) -> dict[str, Any]:
    _require_public_api_auth(request)
    raw_parent = parentId if parentId is not None else parent_id
    with read_connection() as db:
        resolved_parent = _resolve_public_parent_id(db, raw_parent)
        return {
            "parentId": resolved_parent,
            "nodes": _list_public_children(db, resolved_parent),
        }


@app.post("/api/v1/nodes", status_code=201)
def public_create_node(body: dict[str, Any], request: Request) -> dict[str, Any]:
    _require_public_api_auth(request)
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid request body")
    raw_parent = body.get("parentId") if "parentId" in body else body.get("parent_id")
    text = body.get("text")
    if not isinstance(text, str):
        raise HTTPException(400, "text must be a string")
    note = body.get("note")
    if note is not None and not isinstance(note, str):
        raise HTTPException(400, "note must be a string")
    layout_mode = body.get("layoutMode") if "layoutMode" in body else body.get("layout_mode", "list")
    if layout_mode is None:
        layout_mode = "list"
    if not isinstance(layout_mode, str) or layout_mode not in LAYOUT_MODES:
        raise HTTPException(400, "Invalid layoutMode")
    completed = body.get("completed", False)
    if not isinstance(completed, bool):
        raise HTTPException(400, "completed must be a boolean")
    position = body.get("position", "bottom")
    if position not in {"top", "bottom"}:
        raise HTTPException(400, "position must be 'top' or 'bottom'")

    orphans: list[str] = []
    with transaction() as db:
        resolved_parent = _resolve_public_parent_id(db, raw_parent)
        rank = _next_child_rank(db, resolved_parent, position)
        node_id = new_id()
        placement_id = new_id()
        sub_commands: list[dict[str, Any]] = [
            {
                "op": "createPlacement",
                "parentPlacementId": resolved_parent,
                "rank": rank,
                "text": {"text": text, "marks": []},
                "layoutMode": layout_mode,
                "newNodeId": node_id,
                "newPlacementId": placement_id,
            }
        ]
        if note:
            sub_commands.append({
                "op": "editNote",
                "nodeId": node_id,
                "placementId": placement_id,
                "note": {"text": note, "marks": []},
            })
        if completed:
            sub_commands.append({
                "op": "toggleCompleted",
                "nodeId": node_id,
                "placementId": placement_id,
            })
        cmd: dict[str, Any] = (
            sub_commands[0]
            if len(sub_commands) == 1
            else {"op": "batch", "commands": sub_commands}
        )
        execute_command(db, cmd, return_delta=True, orphan_uploads=orphans)
        p_row = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
        n_row = db.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        dto = _public_node_dto(db, p_row, n_row, child_count=0)
    if orphans:
        _unlink_orphan_uploads(orphans)
    return dto


@app.get("/api/v1/nodes/{placement_id}")
def public_get_node(placement_id: str, request: Request) -> dict[str, Any]:
    _require_public_api_auth(request)
    with read_connection() as db:
        p_row = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
        if not p_row:
            raise HTTPException(404, "Node not found")
        children = _list_public_children(db, placement_id)
        if p_row["kind"] == "root" or not p_row["node_id"]:
            return {
                "placementId": p_row["id"],
                "nodeId": None,
                "parentPlacementId": None,
                "text": "Home",
                "note": "",
                "completed": False,
                "completedAt": None,
                "layoutMode": "list",
                "collapsed": False,
                "rank": p_row["rank"],
                "childCount": len(children),
                "children": children,
            }
        n_row = db.execute("SELECT * FROM nodes WHERE id = ?", (p_row["node_id"],)).fetchone()
        if not n_row:
            raise HTTPException(404, "Node not found")
        dto = _public_node_dto(db, p_row, n_row, child_count=len(children))
        dto["children"] = children
        return dto


@app.patch("/api/v1/nodes/{placement_id}")
def public_update_node(placement_id: str, body: dict[str, Any], request: Request) -> dict[str, Any]:
    _require_public_api_auth(request)
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid request body")
    orphans: list[str] = []
    with transaction() as db:
        p_row = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
        if not p_row:
            raise HTTPException(404, "Node not found")
        if p_row["kind"] == "root" or not p_row["node_id"]:
            raise HTTPException(400, "Cannot modify root placement")
        node_id = p_row["node_id"]
        n_row = db.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        if not n_row:
            raise HTTPException(404, "Node not found")

        sub_commands: list[dict[str, Any]] = []
        if "text" in body:
            if not isinstance(body["text"], str):
                raise HTTPException(400, "text must be a string")
            sub_commands.append({
                "op": "editText",
                "nodeId": node_id,
                "placementId": placement_id,
                "text": {"text": body["text"], "marks": []},
            })
        if "note" in body:
            if not isinstance(body["note"], str):
                raise HTTPException(400, "note must be a string")
            sub_commands.append({
                "op": "editNote",
                "nodeId": node_id,
                "placementId": placement_id,
                "note": {"text": body["note"], "marks": []},
            })
        if "layoutMode" in body or "layout_mode" in body:
            lm = body.get("layoutMode") if "layoutMode" in body else body.get("layout_mode")
            if not isinstance(lm, str) or lm not in LAYOUT_MODES:
                raise HTTPException(400, "Invalid layoutMode")
            sub_commands.append({
                "op": "setLayoutMode",
                "nodeId": node_id,
                "placementId": placement_id,
                "layoutMode": lm,
            })
        if "completed" in body:
            if not isinstance(body["completed"], bool):
                raise HTTPException(400, "completed must be a boolean")
            currently_completed = n_row["completed_at"] is not None
            if body["completed"] != currently_completed:
                sub_commands.append({
                    "op": "toggleCompleted",
                    "nodeId": node_id,
                    "placementId": placement_id,
                })

        if sub_commands:
            cmd: dict[str, Any] = (
                sub_commands[0]
                if len(sub_commands) == 1
                else {"op": "batch", "commands": sub_commands}
            )
            execute_command(db, cmd, return_delta=True, orphan_uploads=orphans)

        p_after = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
        n_after = db.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        dto = _public_node_dto(db, p_after, n_after)
    if orphans:
        _unlink_orphan_uploads(orphans)
    return dto


@app.delete("/api/v1/nodes/{placement_id}")
def public_delete_node(placement_id: str, request: Request) -> dict[str, Any]:
    _require_public_api_auth(request)
    orphans: list[str] = []
    with transaction() as db:
        p_row = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
        if not p_row:
            raise HTTPException(404, "Node not found")
        if p_row["kind"] == "root":
            raise HTTPException(400, "Cannot delete root placement")
        execute_command(
            db,
            {"op": "deletePlacement", "placementId": placement_id, "mode": "location"},
            return_delta=True,
            orphan_uploads=orphans,
        )
    if orphans:
        _unlink_orphan_uploads(orphans)
    return {"ok": True, "placementId": placement_id}


@app.get("/api/v1/search")
def public_search(
    request: Request,
    q: str = "",
    rootPlacementId: str | None = None,
    rootId: str | None = None,
    showCompleted: bool = True,
    limit: int | None = None,
) -> dict[str, Any]:
    _require_public_api_auth(request)
    if limit is not None and limit < 0:
        raise HTTPException(400, "Invalid limit")
    root_pid = rootPlacementId or rootId
    with read_connection() as db:
        raw = search_workspace(
            db,
            q,
            show_completed=showCompleted,
            root_placement_id=root_pid,
            limit=limit,
        )
        matched_ids = raw.get("hits") or []
        results: list[dict[str, Any]] = []
        for pid in matched_ids:
            p_row = db.execute("SELECT * FROM placements WHERE id = ?", (pid,)).fetchone()
            if not p_row or not p_row["node_id"]:
                continue
            n_row = db.execute("SELECT * FROM nodes WHERE id = ?", (p_row["node_id"],)).fetchone()
            if not n_row:
                continue
            results.append(_public_node_dto(db, p_row, n_row))
        return {
            "query": q,
            "total": len(results),
            "results": results,
        }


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
            db.execute("DELETE FROM settings")
            db.execute("DELETE FROM tag_colors")
            db.execute("DELETE FROM shortcuts")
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


def main() -> None:
    import uvicorn

    host = os.environ.get("ONELIST_HOST", "127.0.0.1")
    port = int(os.environ.get("ONELIST_PORT", "8000"))
    uvicorn.run("backend.app:app", host=host, port=port)
