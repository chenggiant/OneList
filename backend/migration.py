"""Transactional schema creation and legacy M1 migration for LoomTree."""

from __future__ import annotations

import json
import sqlite3
from collections import deque
from pathlib import Path
from typing import Any

from backend.backlinks import rebuild_all_backlinks
from backend.graph import (
    LAYOUT_MODES,
    ROOT_ID,
    VERSION,
    new_id,
    now,
    resolve_rank,
    validate_graph,
)

SCHEMA_STATEMENTS = [
    """CREATE TABLE IF NOT EXISTS schema_versions (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
)""",
    """CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  text_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
  note_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
  completed_at TEXT NULL,
  layout_mode TEXT NOT NULL DEFAULT 'list',
  column_width INTEGER NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)""",
    """CREATE INDEX IF NOT EXISTS nodes_title_lower_idx
  ON nodes(lower(json_extract(text_json, '$.text')))""",
    """CREATE TABLE IF NOT EXISTS child_edges (
  id TEXT PRIMARY KEY,
  parent_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  child_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  rank TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (parent_node_id <> child_node_id),
  UNIQUE (parent_node_id, child_node_id)
)""",
    """CREATE UNIQUE INDEX IF NOT EXISTS child_edges_parent_rank_idx
  ON child_edges(parent_node_id, rank)""",
    """CREATE INDEX IF NOT EXISTS child_edges_child_idx
  ON child_edges(child_node_id)""",
    """CREATE TABLE IF NOT EXISTS placements (
  id TEXT PRIMARY KEY,
  parent_placement_id TEXT REFERENCES placements(id) ON DELETE CASCADE,
  node_id TEXT REFERENCES nodes(id) ON DELETE CASCADE,
  child_edge_id TEXT REFERENCES child_edges(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('root', 'edge', 'mirror')),
  rank TEXT NOT NULL,
  is_collapsed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (kind = 'root' AND parent_placement_id IS NULL AND node_id IS NULL AND child_edge_id IS NULL)
    OR (kind = 'edge' AND parent_placement_id IS NOT NULL AND node_id IS NOT NULL AND child_edge_id IS NOT NULL)
    OR (kind = 'mirror' AND parent_placement_id IS NOT NULL AND node_id IS NOT NULL AND child_edge_id IS NULL)
  ),
  UNIQUE (parent_placement_id, rank)
)""",
    """CREATE INDEX IF NOT EXISTS placements_parent_rank_idx
  ON placements(parent_placement_id, rank)""",
    """CREATE INDEX IF NOT EXISTS placements_node_idx
  ON placements(node_id)""",
    """CREATE INDEX IF NOT EXISTS placements_edge_idx
  ON placements(child_edge_id)""",
    """CREATE TABLE IF NOT EXISTS workspace (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  root_placement_id TEXT NOT NULL UNIQUE REFERENCES placements(id)
)""",
    """CREATE TABLE IF NOT EXISTS operations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  command_name TEXT NOT NULL,
  forward_ops_json TEXT NOT NULL,
  inverse_ops_json TEXT NOT NULL,
  before_cursor_json TEXT NOT NULL,
  after_cursor_json TEXT NOT NULL,
  created_at TEXT NOT NULL
)""",
    """CREATE TABLE IF NOT EXISTS history_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  applied_sequence INTEGER NOT NULL DEFAULT 0
)""",
    "INSERT OR IGNORE INTO history_state(singleton) VALUES (1)",
    """CREATE TABLE IF NOT EXISTS operation_typing (
  sequence INTEGER PRIMARY KEY REFERENCES operations(sequence) ON DELETE CASCADE,
  typing_group TEXT NOT NULL,
  field TEXT NOT NULL,
  node_id TEXT NOT NULL,
  placement_key TEXT NULL
)""",
    """CREATE TABLE IF NOT EXISTS backlinks (
  source_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  target_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  display_text TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (source_node_id, target_node_id, start_offset)
)""",
    """CREATE INDEX IF NOT EXISTS backlinks_target_idx
  ON backlinks(target_node_id, source_node_id)""",
    """CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  storage_name TEXT NOT NULL,
  display_width INTEGER NULL,
  created_at TEXT NOT NULL
)""",
    """CREATE INDEX IF NOT EXISTS attachments_node_idx
  ON attachments(node_id, created_at)""",
    """CREATE TABLE IF NOT EXISTS starred_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('page', 'search')),
  placement_id TEXT NULL REFERENCES placements(id) ON DELETE CASCADE,
  query TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  rank INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
)""",
    """CREATE INDEX IF NOT EXISTS starred_items_kind_idx
  ON starred_items(kind, created_at)""",
    """CREATE TABLE IF NOT EXISTS shortcuts (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('placement', 'search')),
  placement_id TEXT NULL REFERENCES placements(id) ON DELETE CASCADE,
  query TEXT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
)""",
    """CREATE UNIQUE INDEX IF NOT EXISTS shortcuts_code_lower_idx
  ON shortcuts(lower(code))""",
    """CREATE TABLE IF NOT EXISTS tag_colors (
  tag TEXT PRIMARY KEY,
  color TEXT NOT NULL,
  updated_at TEXT NOT NULL
)""",
    """CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
)""",
]

SCHEMA = ";\n".join(SCHEMA_STATEMENTS) + ";"

REQUIRED_TABLES = {
    "schema_versions",
    "nodes",
    "child_edges",
    "placements",
    "workspace",
    "operations",
    "operation_typing",
    "history_state",
    "backlinks",
    "attachments",
    "starred_items",
    "shortcuts",
    "tag_colors",
    "settings",
}


def _tables(db: sqlite3.Connection) -> set[str]:
    return {
        row[0]
        for row in db.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
        ).fetchall()
    }


def _columns(db: sqlite3.Connection, table: str) -> set[str]:
    return {row["name"] for row in db.execute(f"PRAGMA table_info({table})").fetchall()}


def _is_legacy_schema(db: sqlite3.Connection, tables: set[str]) -> bool:
    if "nodes" in tables:
        node_columns = _columns(db, "nodes")
        if "text_json" not in node_columns and {"id", "text", "data"} <= node_columns:
            return True
    if "placements" in tables:
        placement_columns = _columns(db, "placements")
        if "parent_placement_id" not in placement_columns and {
            "parent_node_id",
            "node_id",
            "rank",
            "is_collapsed",
        } <= placement_columns:
            return True
    return False


def _nodes_has_layout_check(db: sqlite3.Connection) -> bool:
    row = db.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'nodes'"
    ).fetchone()
    if not row or not row["sql"]:
        return False
    ddl = row["sql"].lower()
    return "check" in ddl and "layout_mode" in ddl


def _rebuild_nodes_without_layout_check(db: sqlite3.Connection) -> None:
    has_column_width = "column_width" in _columns(db, "nodes")
    db.execute(
        """CREATE TABLE nodes__migrated (
  id TEXT PRIMARY KEY,
  text_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
  note_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
  completed_at TEXT NULL,
  layout_mode TEXT NOT NULL DEFAULT 'list',
  column_width INTEGER NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)"""
    )
    cw_expr = "column_width" if has_column_width else "NULL"
    db.execute(
        "INSERT INTO nodes__migrated(id, text_json, note_json, completed_at, layout_mode, column_width, created_at, updated_at) "
        f"SELECT id, text_json, note_json, completed_at, layout_mode, {cw_expr}, created_at, updated_at FROM nodes"
    )
    db.execute("DROP TABLE nodes")
    db.execute("ALTER TABLE nodes__migrated RENAME TO nodes")
    db.execute(
        "CREATE INDEX IF NOT EXISTS nodes_title_lower_idx "
        "ON nodes(lower(json_extract(text_json, '$.text')))"
    )


def _is_current(db: sqlite3.Connection) -> bool:
    tables = _tables(db)
    if not REQUIRED_TABLES <= tables:
        return False
    if _is_legacy_schema(db, tables):
        return False
    if _nodes_has_layout_check(db):
        return False
    if "column_width" not in _columns(db, "nodes"):
        return False
    if "rank" not in _columns(db, "starred_items"):
        return False
    if not db.execute("SELECT 1 FROM schema_versions WHERE version = ?", (VERSION,)).fetchone():
        return False
    workspace = db.execute(
        "SELECT root_placement_id FROM workspace WHERE singleton = 1"
    ).fetchone()
    if not workspace or workspace["root_placement_id"] != ROOT_ID:
        return False
    root = db.execute(
        "SELECT kind, parent_placement_id, node_id, child_edge_id FROM placements WHERE id = ?",
        (ROOT_ID,),
    ).fetchone()
    return bool(
        root
        and root["kind"] == "root"
        and root["parent_placement_id"] is None
        and root["node_id"] is None
        and root["child_edge_id"] is None
    )


def _create_schema(db: sqlite3.Connection) -> None:
    for statement in SCHEMA_STATEMENTS:
        db.execute(statement)


def _ensure_root(db: sqlite3.Connection) -> None:
    timestamp = now()
    workspace = db.execute(
        "SELECT root_placement_id FROM workspace WHERE singleton = 1"
    ).fetchone()
    if workspace and workspace["root_placement_id"] != ROOT_ID:
        old_root_id = workspace["root_placement_id"]
        old_root = db.execute(
            "SELECT 1 FROM placements WHERE id = ?", (old_root_id,)
        ).fetchone()
        home_exists = db.execute(
            "SELECT 1 FROM placements WHERE id = ?", (ROOT_ID,)
        ).fetchone()
        if old_root and not home_exists:
            db.execute(
                "UPDATE placements SET parent_placement_id = ? WHERE parent_placement_id = ?",
                (ROOT_ID, old_root_id),
            )
            db.execute(
                "UPDATE placements SET id = ? WHERE id = ?", (ROOT_ID, old_root_id)
            )
        db.execute(
            "UPDATE workspace SET root_placement_id = ? WHERE singleton = 1", (ROOT_ID,)
        )
    root = db.execute(
        "SELECT 1 FROM placements WHERE id = ?", (ROOT_ID,)
    ).fetchone()
    if not root:
        existing_root = db.execute(
            "SELECT id FROM placements WHERE kind = 'root' LIMIT 1"
        ).fetchone()
        if existing_root and existing_root["id"] != ROOT_ID:
            old_root_id = existing_root["id"]
            db.execute(
                "UPDATE placements SET parent_placement_id = ? WHERE parent_placement_id = ?",
                (ROOT_ID, old_root_id),
            )
            db.execute(
                "UPDATE placements SET id = ? WHERE id = ?", (ROOT_ID, old_root_id)
            )
        else:
            db.execute(
                "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, "
                "kind, rank, is_collapsed, created_at, updated_at) "
                "VALUES (?, NULL, NULL, NULL, 'root', 'a', 0, ?, ?)",
                (ROOT_ID, timestamp, timestamp),
            )
    workspace = db.execute(
        "SELECT 1 FROM workspace WHERE singleton = 1"
    ).fetchone()
    if not workspace:
        db.execute(
            "INSERT INTO workspace(singleton, root_placement_id) VALUES (1, ?)",
            (ROOT_ID,),
        )


def _record_version(db: sqlite3.Connection) -> None:
    if not db.execute(
        "SELECT 1 FROM schema_versions WHERE version = ?", (VERSION,)
    ).fetchone():
        db.execute(
            "INSERT INTO schema_versions(version, applied_at) VALUES (?, ?)",
            (VERSION, now()),
        )


def _decode_legacy_node(row: sqlite3.Row, timestamp: str) -> dict[str, Any]:
    raw_data = row["data"]
    try:
        if raw_data is None or raw_data == "":
            data: Any = {}
        else:
            data = json.loads(raw_data)
    except (TypeError, ValueError) as error:
        raise RuntimeError("Invalid legacy node data JSON") from error
    if not isinstance(data, dict):
        raise RuntimeError("Legacy node data must be an object")
    text = row["text"]
    if not isinstance(text, str):
        raise RuntimeError("Legacy node text must be a string")
    marks = data.get("marks")
    if not isinstance(marks, list):
        marks = []
    note_value = data.get("note")
    if isinstance(note_value, dict):
        note_text = note_value.get("text", "")
        note_marks = note_value.get("marks", [])
        note_doc = {
            "text": note_text if isinstance(note_text, str) else str(note_text),
            "marks": note_marks if isinstance(note_marks, list) else [],
        }
    elif isinstance(note_value, str):
        note_doc = {"text": note_value, "marks": []}
    else:
        note_doc = {"text": "", "marks": []}
    completed_at = data.get("completedAt", data.get("completed_at"))
    if completed_at is None and data.get("done"):
        completed_at = timestamp
    if completed_at is not None and not isinstance(completed_at, str):
        raise RuntimeError("Legacy completion timestamp must be a string")
    layout_mode = data.get(
        "layoutMode", data.get("layout_mode", data.get("layout", "list"))
    )
    if layout_mode not in LAYOUT_MODES:
        layout_mode = "list"
    created_at = data.get("createdAt", data.get("created_at"))
    if not isinstance(created_at, str):
        created_at = timestamp
    updated_at = data.get("updatedAt", data.get("updated_at"))
    if not isinstance(updated_at, str):
        updated_at = timestamp
    return {
        "id": row["id"],
        "text_json": json.dumps({"text": text, "marks": marks}),
        "note_json": json.dumps(note_doc),
        "completed_at": completed_at,
        "layout_mode": layout_mode,
        "created_at": created_at,
        "updated_at": updated_at,
    }


def _validate_legacy_edges(child_rows: list[dict[str, Any]], node_ids: set[str]) -> None:
    adjacency: dict[str, set[str]] = {}
    for row in child_rows:
        parent = row["parent_node_id"]
        child = row["node_id"]
        if parent not in node_ids or child not in node_ids:
            raise RuntimeError("Legacy placement references a missing node")
        if parent == child:
            raise RuntimeError("Legacy placement graph contains a self cycle")
        adjacency.setdefault(parent, set()).add(child)
    indegree = {node_id: 0 for node_id in node_ids}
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
    if visited != len(node_ids):
        raise RuntimeError("Legacy placement graph contains a cycle")


def _migrate_legacy(db: sqlite3.Connection, tables: set[str]) -> None:
    legacy_nodes = (
        db.execute(
            "SELECT id, text, data FROM nodes ORDER BY rowid"
        ).fetchall()
        if "nodes" in tables
        else []
    )
    legacy_placements = (
        db.execute(
            "SELECT id, parent_node_id, node_id, rank, is_collapsed FROM placements "
            "ORDER BY COALESCE(parent_node_id, '') COLLATE BINARY, rank COLLATE BINARY, id"
        ).fetchall()
        if "placements" in tables
        else []
    )
    timestamp = now()
    nodes = [_decode_legacy_node(row, timestamp) for row in legacy_nodes]
    node_ids = {node["id"] for node in nodes}
    if len(node_ids) != len(nodes):
        raise RuntimeError("Legacy node identifiers are not unique")

    top_rows: list[dict[str, Any]] = []
    child_rows: list[dict[str, Any]] = []
    seen_edges: set[tuple[str, str]] = set()
    for row in legacy_placements:
        placement = {
            "id": row["id"],
            "parent_node_id": row["parent_node_id"],
            "node_id": row["node_id"],
            "rank": row["rank"],
            "is_collapsed": bool(row["is_collapsed"]),
        }
        if placement["node_id"] not in node_ids:
            raise RuntimeError("Legacy placement references a missing node")
        if not isinstance(placement["rank"], str) or not placement["rank"]:
            raise RuntimeError("Legacy placement has an invalid rank")
        parent = placement["parent_node_id"]
        if parent is None or parent == "" or parent == "home":
            top_rows.append(placement)
        else:
            if parent not in node_ids:
                raise RuntimeError("Legacy placement references a missing parent node")
            edge_key = (parent, placement["node_id"])
            if edge_key in seen_edges:
                raise RuntimeError("Legacy placement contains a duplicate child edge")
            seen_edges.add(edge_key)
            child_rows.append(placement)
    _validate_legacy_edges(child_rows, node_ids)

    for table in (
        "shortcuts",
        "starred_items",
        "attachments",
        "backlinks",
        "operation_typing",
        "operations",
        "history_state",
        "workspace",
        "placements",
        "child_edges",
        "nodes",
        "schema_versions",
    ):
        if table in tables:
            db.execute(f"DROP TABLE IF EXISTS {table}")

    _create_schema(db)
    _ensure_root(db)
    db.executemany(
        "INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, "
        "created_at, updated_at) VALUES (:id, :text_json, :note_json, :completed_at, "
        ":layout_mode, :created_at, :updated_at)",
        nodes,
    )

    used_edge_ranks: dict[str, set[str]] = {}
    child_edge_rows: list[tuple[str, str, str, str, str, str]] = []
    collapse_for_edge: dict[str, bool] = {}
    edges_by_parent: dict[str, list[tuple[str, str, str]]] = {}
    for placement in child_rows:
        parent = placement["parent_node_id"]
        used = used_edge_ranks.setdefault(parent, set())
        try:
            resolved = resolve_rank(used, placement["rank"])
        except Exception as error:
            raise RuntimeError("Legacy placement has an invalid rank") from error
        used.add(resolved)
        edge_id = new_id()
        child_edge_rows.append(
            (edge_id, parent, placement["node_id"], resolved, timestamp, timestamp)
        )
        collapse_for_edge[edge_id] = placement["is_collapsed"]
        edges_by_parent.setdefault(parent, []).append(
            (resolved, edge_id, placement["node_id"])
        )
    for edges in edges_by_parent.values():
        edges.sort(key=lambda item: item[0])
    db.executemany(
        "INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        child_edge_rows,
    )

    root_used: set[str] = set()
    queue: deque[tuple[str, str]] = deque()
    for placement in top_rows:
        try:
            resolved = resolve_rank(root_used, placement["rank"])
        except Exception as error:
            raise RuntimeError("Legacy placement has an invalid rank") from error
        root_used.add(resolved)
        placement_id = new_id()
        db.execute(
            "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, "
            "kind, rank, is_collapsed, created_at, updated_at) "
            "VALUES (?, ?, ?, NULL, 'mirror', ?, ?, ?, ?)",
            (
                placement_id,
                ROOT_ID,
                placement["node_id"],
                resolved,
                int(placement["is_collapsed"]),
                timestamp,
                timestamp,
            ),
        )
        queue.append((placement["node_id"], placement_id))

    processed: set[tuple[str, str]] = set()
    edge_counts: dict[str, int] = {}
    while queue:
        node_id, parent_placement_id = queue.popleft()
        key = (node_id, parent_placement_id)
        if key in processed:
            continue
        processed.add(key)
        for rank, edge_id, child_node_id in edges_by_parent.get(node_id, []):
            placement_id = new_id()
            collapsed = collapse_for_edge.pop(edge_id, False) if edge_id in collapse_for_edge else False
            db.execute(
                "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, "
                "kind, rank, is_collapsed, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, 'edge', ?, ?, ?, ?)",
                (
                    placement_id,
                    parent_placement_id,
                    child_node_id,
                    edge_id,
                    rank,
                    int(bool(collapsed)),
                    timestamp,
                    timestamp,
                ),
            )
            edge_counts[edge_id] = edge_counts.get(edge_id, 0) + 1
            queue.append((child_node_id, placement_id))

    missing_edges = [row[0] for row in child_edge_rows if edge_counts.get(row[0], 0) < 1]
    if missing_edges:
        raise RuntimeError("Legacy placement is unreachable from the root")
    validate_graph(db)
    rebuild_all_backlinks(db)
    _record_version(db)


def _migrate(db: sqlite3.Connection) -> None:
    db.execute("PRAGMA defer_foreign_keys = ON")
    tables = _tables(db)
    if _is_legacy_schema(db, tables):
        _migrate_legacy(db, tables)
    else:
        _create_schema(db)
        if "column_width" not in _columns(db, "nodes"):
            db.execute("ALTER TABLE nodes ADD COLUMN column_width INTEGER NULL")
        if "rank" not in _columns(db, "starred_items"):
            db.execute("ALTER TABLE starred_items ADD COLUMN rank INTEGER NOT NULL DEFAULT 0")
            rows = db.execute(
                "SELECT id FROM starred_items ORDER BY created_at ASC, id ASC"
            ).fetchall()
            for idx, row in enumerate(rows):
                db.execute("UPDATE starred_items SET rank = ? WHERE id = ?", (idx, row["id"]))
        _ensure_root(db)
        rebuild_all_backlinks(db)
        _record_version(db)


def _ensure_indexes(db: sqlite3.Connection) -> None:
    if not db.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'nodes_title_lower_idx'"
    ).fetchone():
        db.execute(
            "CREATE INDEX IF NOT EXISTS nodes_title_lower_idx "
            "ON nodes(lower(json_extract(text_json, '$.text')))"
        )


def migrate(db: sqlite3.Connection) -> None:
    if db.row_factory is None:
        db.row_factory = sqlite3.Row
    if _is_current(db):
        _ensure_indexes(db)
        return
    if db.in_transaction:
        db.execute("SAVEPOINT loomtree_migration")
        try:
            _migrate(db)
        except BaseException:
            db.execute("ROLLBACK TO loomtree_migration")
            db.execute("RELEASE loomtree_migration")
            raise
        else:
            db.execute("RELEASE loomtree_migration")
        return
    needs_layout_rebuild = not _is_legacy_schema(db, _tables(db)) and _nodes_has_layout_check(db)
    if needs_layout_rebuild:
        db.execute("PRAGMA foreign_keys = OFF")
    try:
        db.execute("BEGIN IMMEDIATE")
        try:
            if needs_layout_rebuild:
                _rebuild_nodes_without_layout_check(db)
            _migrate(db)
            db.commit()
        except BaseException:
            db.rollback()
            raise
    finally:
        if needs_layout_rebuild:
            db.execute("PRAGMA foreign_keys = ON")


def connect_database(
    path: Path,
    *,
    run_migrations: bool = True,
    read_only: bool = False,
) -> sqlite3.Connection:
    if not read_only:
        path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(
        path,
        timeout=10.0,
        isolation_level=None if read_only else "",
    )
    db.row_factory = sqlite3.Row
    try:
        db.execute("PRAGMA busy_timeout = 10000")
        db.execute("PRAGMA foreign_keys = ON")
        if read_only:
            db.execute("PRAGMA query_only = ON")
        else:
            db.execute("PRAGMA journal_mode = WAL")
            db.execute("PRAGMA synchronous = NORMAL")
            if run_migrations:
                migrate(db)
    except BaseException:
        db.close()
        raise
    return db
