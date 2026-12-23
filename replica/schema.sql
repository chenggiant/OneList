-- LoomTree local SQLite schema
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS schema_versions (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  text_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
  note_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
  completed_at TEXT NULL,
  layout_mode TEXT NOT NULL DEFAULT 'list' CHECK (layout_mode IN ('list', 'board')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS child_edges (
  id TEXT PRIMARY KEY,
  parent_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  child_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  rank TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (parent_node_id <> child_node_id),
  UNIQUE (parent_node_id, child_node_id),
  UNIQUE (parent_node_id, rank)
);

CREATE INDEX IF NOT EXISTS child_edges_parent_rank_idx
  ON child_edges(parent_node_id, rank);
CREATE INDEX IF NOT EXISTS child_edges_child_idx
  ON child_edges(child_node_id);

CREATE TABLE IF NOT EXISTS placements (
  id TEXT PRIMARY KEY,
  parent_placement_id TEXT REFERENCES placements(id) ON DELETE CASCADE,
  node_id TEXT REFERENCES nodes(id) ON DELETE CASCADE,
  child_edge_id TEXT REFERENCES child_edges(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('root', 'edge', 'mirror')),
  rank TEXT NOT NULL,
  is_collapsed INTEGER NOT NULL DEFAULT 0 CHECK (is_collapsed IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (kind = 'root' AND parent_placement_id IS NULL AND node_id IS NULL AND child_edge_id IS NULL)
    OR (kind = 'edge' AND parent_placement_id IS NOT NULL AND node_id IS NOT NULL AND child_edge_id IS NOT NULL)
    OR (kind = 'mirror' AND parent_placement_id IS NOT NULL AND node_id IS NOT NULL AND child_edge_id IS NULL)
  ),
  UNIQUE (parent_placement_id, rank)
);

CREATE INDEX IF NOT EXISTS placements_parent_rank_idx
  ON placements(parent_placement_id, rank);
CREATE INDEX IF NOT EXISTS placements_node_idx
  ON placements(node_id);
CREATE INDEX IF NOT EXISTS placements_edge_idx
  ON placements(child_edge_id);

CREATE TABLE IF NOT EXISTS workspace (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  root_placement_id TEXT NOT NULL UNIQUE REFERENCES placements(id),
  inbox_node_id TEXT NULL REFERENCES nodes(id)
);

CREATE TABLE IF NOT EXISTS backlinks (
  source_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  target_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  display_text TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (source_node_id, target_node_id, start_offset)
);

CREATE INDEX IF NOT EXISTS backlinks_target_idx
  ON backlinks(target_node_id, source_node_id);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  storage_name TEXT NOT NULL,
  display_width INTEGER NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS attachments_node_idx
  ON attachments(node_id, created_at);

CREATE TABLE IF NOT EXISTS starred_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('page', 'search')),
  placement_id TEXT NULL REFERENCES placements(id) ON DELETE CASCADE,
  query TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS starred_items_kind_idx
  ON starred_items(kind, created_at);

CREATE TABLE IF NOT EXISTS operations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  command_name TEXT NOT NULL,
  forward_ops_json TEXT NOT NULL,
  inverse_ops_json TEXT NOT NULL,
  before_cursor_json TEXT NOT NULL,
  after_cursor_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS history_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  applied_sequence INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO history_state(singleton) VALUES (1);

-- A move, mirror, or detach must validate the node-level descendant closure before writing.
-- The application returns HTTP 400 and rolls back the transaction when a cycle is found.
