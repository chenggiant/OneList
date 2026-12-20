-- LoomTree local-first SQLite schema
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  text_html TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  completed_at TEXT NULL,
  layout_mode TEXT NOT NULL DEFAULT 'list' CHECK (layout_mode IN ('list','board')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS placements (
  id TEXT PRIMARY KEY,
  parent_node_id TEXT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  rank TEXT NOT NULL,
  is_collapsed INTEGER NOT NULL DEFAULT 0 CHECK (is_collapsed IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS placements_parent_rank_idx
  ON placements(parent_node_id, rank);
CREATE INDEX IF NOT EXISTS placements_node_idx
  ON placements(node_id);
CREATE UNIQUE INDEX IF NOT EXISTS placements_parent_rank_unique
  ON placements(parent_node_id, rank);

CREATE TABLE IF NOT EXISTS backlinks (
  source_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  target_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  display_text TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(source_node_id, target_node_id, start_offset)
);

CREATE INDEX IF NOT EXISTS backlinks_target_idx
  ON backlinks(target_node_id, source_node_id);

CREATE TABLE IF NOT EXISTS operations (
  id TEXT PRIMARY KEY,
  command_name TEXT NOT NULL,
  forward_ops_json TEXT NOT NULL,
  inverse_ops_json TEXT NOT NULL,
  before_cursor_json TEXT NOT NULL,
  after_cursor_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS history_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  undo_cursor INTEGER NOT NULL DEFAULT 0,
  redo_cursor INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO history_state(singleton) VALUES (1);

-- Every Move and CreateMirror transaction must run this logical guard before INSERT or UPDATE.
-- Reject when target_parent_node_id = moving_node_id.
-- Reject when target_parent_node_id occurs in the recursive descendant closure of moving_node_id.
-- The application returns HTTP 400 and rolls back the transaction on either violation.
