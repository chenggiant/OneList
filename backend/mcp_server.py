"""Local Model Context Protocol (MCP) JSON-RPC 2.0 server over stdio for OneList.

Zero external MCP dependencies: uses Python stdlib JSON-RPC 2.0 framing backed by
OneList's own SQLite graph/command layer. Import ``handle_jsonrpc_message`` for
deterministic unit testing against an isolated database.
"""

from __future__ import annotations

import json
import os
import sqlite3
import sys
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from fastapi import HTTPException

from backend.app import (
    APP_VERSION,
    PERSONAL_DATABASE,
    _list_public_children,
    _next_child_rank,
    _public_node_dto,
    _resolve_public_parent_id,
    execute_command,
)
from backend.graph import LAYOUT_MODES, ROOT_ID, new_id
from backend.migration import connect_database
from backend.search import search_workspace

MCP_PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {
    "name": "onelist-mcp",
    "version": APP_VERSION,
}

TOOL_DEFINITIONS: list[dict[str, Any]] = [
    {
        "name": "list_nodes",
        "description": "List child nodes under a parent placement (defaults to root 'home').",
        "inputSchema": {
            "type": "object",
            "properties": {
                "parentId": {
                    "type": "string",
                    "description": "Parent placement ID or shortcut code (defaults to 'home').",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "get_node",
        "description": "Get a single node by placementId along with its immediate children.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "placementId": {
                    "type": "string",
                    "description": "Placement ID of the node to read.",
                },
            },
            "required": ["placementId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "search_nodes",
        "description": "Search the outline using OneList's full search syntax (tags, dates, operators, text).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Search query string.",
                },
                "rootPlacementId": {
                    "type": "string",
                    "description": "Optional subtree placement ID to scope search.",
                },
                "showCompleted": {
                    "type": "boolean",
                    "description": "Whether to include completed nodes (default true).",
                },
                "limit": {
                    "type": "integer",
                    "minimum": 0,
                    "description": "Optional maximum number of matching results.",
                },
            },
            "required": ["query"],
            "additionalProperties": False,
        },
    },
    {
        "name": "create_node",
        "description": "Create a new node under a parent placement (defaults to 'home').",
        "inputSchema": {
            "type": "object",
            "properties": {
                "parentId": {
                    "type": "string",
                    "description": "Parent placement ID or shortcut code (defaults to 'home').",
                },
                "text": {
                    "type": "string",
                    "description": "Node title text.",
                },
                "note": {
                    "type": "string",
                    "description": "Optional note text.",
                },
                "layoutMode": {
                    "type": "string",
                    "enum": sorted(LAYOUT_MODES),
                    "description": "Optional layout mode (default 'list').",
                },
                "position": {
                    "type": "string",
                    "enum": ["top", "bottom"],
                    "description": "Insert at 'top' or 'bottom' of parent's children (default 'bottom').",
                },
            },
            "required": ["text"],
            "additionalProperties": False,
        },
    },
    {
        "name": "update_node",
        "description": "Update an existing node's text, note, layoutMode, or completed state.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "placementId": {
                    "type": "string",
                    "description": "Placement ID of the node to update.",
                },
                "text": {"type": "string"},
                "note": {"type": "string"},
                "layoutMode": {"type": "string", "enum": sorted(LAYOUT_MODES)},
                "completed": {"type": "boolean"},
            },
            "required": ["placementId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "complete_node",
        "description": "Mark a node completed (default true) or uncompleted (false).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "placementId": {
                    "type": "string",
                    "description": "Placement ID of the node to complete/uncomplete.",
                },
                "completed": {
                    "type": "boolean",
                    "description": "Desired completed state (default true).",
                },
            },
            "required": ["placementId"],
            "additionalProperties": False,
        },
    },
    {
        "name": "delete_node",
        "description": "Delete a node placement from the outline (undoable via history).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "placementId": {
                    "type": "string",
                    "description": "Placement ID of the node to delete.",
                },
            },
            "required": ["placementId"],
            "additionalProperties": False,
        },
    },
]


def _resolve_db_path(db_path: str | Path | None) -> Path:
    if db_path is not None:
        resolved = Path(db_path)
    else:
        env_db = os.environ.get("LOOMTREE_DB", "").strip()
        resolved = Path(env_db) if env_db else PERSONAL_DATABASE
    app_env = os.environ.get("APP_ENV", "development").strip().lower()
    if app_env == "test" and resolved.resolve() == PERSONAL_DATABASE.resolve():
        raise RuntimeError("Set LOOMTREE_DB or db_path to an isolated test database")
    return resolved


@contextmanager
def _open_db(db_path: Path, *, write: bool) -> Iterator[sqlite3.Connection]:
    db = connect_database(db_path, run_migrations=True, read_only=False)
    try:
        if write:
            db.execute("BEGIN IMMEDIATE")
            yield db
            db.commit()
        else:
            db.execute("BEGIN DEFERRED")
            yield db
            db.rollback()
    except BaseException:
        db.rollback()
        raise
    finally:
        db.close()


def _tool_list_nodes(args: dict[str, Any], db_path: Path) -> dict[str, Any]:
    parent_id = args.get("parentId")
    if parent_id is not None and not isinstance(parent_id, str):
        raise ValueError("parentId must be a string")
    with _open_db(db_path, write=False) as db:
        resolved = _resolve_public_parent_id(db, parent_id)
        return {
            "parentId": resolved,
            "nodes": _list_public_children(db, resolved),
        }


def _tool_get_node(args: dict[str, Any], db_path: Path) -> dict[str, Any]:
    placement_id = args.get("placementId")
    if not isinstance(placement_id, str) or not placement_id.strip():
        raise ValueError("placementId is required")
    placement_id = placement_id.strip()
    with _open_db(db_path, write=False) as db:
        p_row = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
        if not p_row:
            raise ValueError(f"Node not found: {placement_id}")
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
            raise ValueError(f"Node not found: {placement_id}")
        dto = _public_node_dto(db, p_row, n_row, child_count=len(children))
        dto["children"] = children
        return dto


def _tool_search_nodes(args: dict[str, Any], db_path: Path) -> dict[str, Any]:
    query = args.get("query")
    if not isinstance(query, str):
        raise ValueError("query must be a string")
    root_pid = args.get("rootPlacementId")
    if root_pid is not None and not isinstance(root_pid, str):
        raise ValueError("rootPlacementId must be a string")
    show_completed = args.get("showCompleted", True)
    if not isinstance(show_completed, bool):
        raise ValueError("showCompleted must be a boolean")
    limit = args.get("limit")
    if limit is not None and (not isinstance(limit, int) or isinstance(limit, bool) or limit < 0):
        raise ValueError("limit must be a non-negative integer")
    with _open_db(db_path, write=False) as db:
        raw = search_workspace(
            db,
            query,
            show_completed=show_completed,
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
        return {"query": query, "total": len(results), "results": results}


def _tool_create_node(args: dict[str, Any], db_path: Path) -> dict[str, Any]:
    text = args.get("text")
    if not isinstance(text, str):
        raise ValueError("text must be a string")
    parent_id = args.get("parentId")
    if parent_id is not None and not isinstance(parent_id, str):
        raise ValueError("parentId must be a string")
    note = args.get("note")
    if note is not None and not isinstance(note, str):
        raise ValueError("note must be a string")
    layout_mode = args.get("layoutMode", "list")
    if layout_mode is None:
        layout_mode = "list"
    if not isinstance(layout_mode, str) or layout_mode not in LAYOUT_MODES:
        raise ValueError("Invalid layoutMode")
    position = args.get("position", "bottom")
    if position not in {"top", "bottom"}:
        raise ValueError("position must be 'top' or 'bottom'")

    with _open_db(db_path, write=True) as db:
        resolved_parent = _resolve_public_parent_id(db, parent_id)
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
        cmd: dict[str, Any] = (
            sub_commands[0]
            if len(sub_commands) == 1
            else {"op": "batch", "commands": sub_commands}
        )
        execute_command(db, cmd, return_delta=True)
        p_row = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
        n_row = db.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        return _public_node_dto(db, p_row, n_row, child_count=0)


def _tool_update_node(args: dict[str, Any], db_path: Path) -> dict[str, Any]:
    placement_id = args.get("placementId")
    if not isinstance(placement_id, str) or not placement_id.strip():
        raise ValueError("placementId is required")
    placement_id = placement_id.strip()

    with _open_db(db_path, write=True) as db:
        p_row = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
        if not p_row:
            raise ValueError(f"Node not found: {placement_id}")
        if p_row["kind"] == "root" or not p_row["node_id"]:
            raise ValueError("Cannot modify root placement")
        node_id = p_row["node_id"]
        n_row = db.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        if not n_row:
            raise ValueError(f"Node not found: {placement_id}")

        sub_commands: list[dict[str, Any]] = []
        if "text" in args:
            if not isinstance(args["text"], str):
                raise ValueError("text must be a string")
            sub_commands.append({
                "op": "editText",
                "nodeId": node_id,
                "placementId": placement_id,
                "text": {"text": args["text"], "marks": []},
            })
        if "note" in args:
            if not isinstance(args["note"], str):
                raise ValueError("note must be a string")
            sub_commands.append({
                "op": "editNote",
                "nodeId": node_id,
                "placementId": placement_id,
                "note": {"text": args["note"], "marks": []},
            })
        if "layoutMode" in args:
            lm = args["layoutMode"]
            if not isinstance(lm, str) or lm not in LAYOUT_MODES:
                raise ValueError("Invalid layoutMode")
            sub_commands.append({
                "op": "setLayoutMode",
                "nodeId": node_id,
                "placementId": placement_id,
                "layoutMode": lm,
            })
        if "completed" in args:
            if not isinstance(args["completed"], bool):
                raise ValueError("completed must be a boolean")
            if args["completed"] != (n_row["completed_at"] is not None):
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
            execute_command(db, cmd, return_delta=True)

        p_after = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
        n_after = db.execute("SELECT * FROM nodes WHERE id = ?", (node_id,)).fetchone()
        return _public_node_dto(db, p_after, n_after)


def _tool_complete_node(args: dict[str, Any], db_path: Path) -> dict[str, Any]:
    placement_id = args.get("placementId")
    if not isinstance(placement_id, str) or not placement_id.strip():
        raise ValueError("placementId is required")
    completed = args.get("completed", True)
    if not isinstance(completed, bool):
        raise ValueError("completed must be a boolean")
    return _tool_update_node({"placementId": placement_id, "completed": completed}, db_path)


def _tool_delete_node(args: dict[str, Any], db_path: Path) -> dict[str, Any]:
    placement_id = args.get("placementId")
    if not isinstance(placement_id, str) or not placement_id.strip():
        raise ValueError("placementId is required")
    placement_id = placement_id.strip()
    if placement_id == ROOT_ID:
        raise ValueError("Cannot delete root placement")
    with _open_db(db_path, write=True) as db:
        p_row = db.execute("SELECT * FROM placements WHERE id = ?", (placement_id,)).fetchone()
        if not p_row:
            raise ValueError(f"Node not found: {placement_id}")
        if p_row["kind"] == "root":
            raise ValueError("Cannot delete root placement")
        execute_command(
            db,
            {"op": "deletePlacement", "placementId": placement_id, "mode": "location"},
            return_delta=True,
        )
    return {"ok": True, "placementId": placement_id}


_TOOL_HANDLERS = {
    "list_nodes": _tool_list_nodes,
    "get_node": _tool_get_node,
    "search_nodes": _tool_search_nodes,
    "create_node": _tool_create_node,
    "update_node": _tool_update_node,
    "complete_node": _tool_complete_node,
    "delete_node": _tool_delete_node,
}


def _jsonrpc_result(req_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _jsonrpc_error(req_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


def handle_jsonrpc_message(
    msg: dict[str, Any],
    db_path: str | Path | None = None,
) -> dict[str, Any] | None:
    """Process one MCP JSON-RPC 2.0 message and return a response dict (or None for notifications)."""
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        return _jsonrpc_error(
            msg.get("id") if isinstance(msg, dict) else None,
            -32600,
            "Invalid Request",
        )
    method = msg.get("method")
    if not isinstance(method, str) or not method:
        return _jsonrpc_error(msg.get("id"), -32600, "Invalid Request: missing method")

    is_notification = "id" not in msg
    req_id = msg.get("id")
    params = msg.get("params")
    if params is None:
        params = {}
    if not isinstance(params, dict):
        if is_notification:
            return None
        return _jsonrpc_error(req_id, -32602, "Invalid params: expected object")

    if method == "notifications/initialized" or (is_notification and method.startswith("notifications/")):
        return None

    if method == "initialize":
        return _jsonrpc_result(
            req_id,
            {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": SERVER_INFO,
            },
        )

    if method == "ping":
        return _jsonrpc_result(req_id, {})

    if method == "tools/list":
        return _jsonrpc_result(req_id, {"tools": TOOL_DEFINITIONS})

    if method == "tools/call":
        tool_name = params.get("name")
        arguments = params.get("arguments")
        if arguments is None:
            arguments = {}
        if not isinstance(tool_name, str) or tool_name not in _TOOL_HANDLERS:
            return _jsonrpc_error(req_id, -32602, f"Unknown tool: {tool_name}")
        if not isinstance(arguments, dict):
            return _jsonrpc_error(req_id, -32602, "Tool arguments must be an object")
        try:
            resolved_db = _resolve_db_path(db_path)
            payload = _TOOL_HANDLERS[tool_name](arguments, resolved_db)
            return _jsonrpc_result(
                req_id,
                {
                    "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
                    "isError": False,
                },
            )
        except HTTPException as exc:
            return _jsonrpc_result(
                req_id,
                {
                    "content": [{"type": "text", "text": str(exc.detail)}],
                    "isError": True,
                },
            )
        except ValueError as exc:
            return _jsonrpc_result(
                req_id,
                {
                    "content": [{"type": "text", "text": str(exc)}],
                    "isError": True,
                },
            )

    if is_notification:
        return None
    return _jsonrpc_error(req_id, -32601, f"Method not found: {method}")


def main() -> None:
    """Run the OneList MCP server over stdio (newline-delimited JSON-RPC 2.0)."""
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            response = _jsonrpc_error(None, -32700, "Parse error")
        else:
            response = handle_jsonrpc_message(msg)
        if response is not None:
            sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
