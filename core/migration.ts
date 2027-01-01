import {
  ROOT_PLACEMENT_ID,
  WORKSPACE_VERSION,
  newId,
  nowIso,
  type SqliteDriver,
} from './driver.ts'
import { LAYOUT_MODES } from './documents.ts'
import { rebuildAllBacklinks } from './backlinks.ts'

const RANK_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

export const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS schema_versions (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  text_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
  note_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
  completed_at TEXT NULL,
  layout_mode TEXT NOT NULL DEFAULT 'list',
  column_width INTEGER NULL,
  code_language TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS nodes_title_lower_idx
  ON nodes(lower(json_extract(text_json, '$.text')))`,
  `CREATE TABLE IF NOT EXISTS child_edges (
  id TEXT PRIMARY KEY,
  parent_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  child_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  rank TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (parent_node_id <> child_node_id),
  UNIQUE (parent_node_id, child_node_id)
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS child_edges_parent_rank_idx
  ON child_edges(parent_node_id, rank)`,
  `CREATE INDEX IF NOT EXISTS child_edges_child_idx
  ON child_edges(child_node_id)`,
  `CREATE TABLE IF NOT EXISTS placements (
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
)`,
  `CREATE INDEX IF NOT EXISTS placements_parent_rank_idx
  ON placements(parent_placement_id, rank)`,
  `CREATE INDEX IF NOT EXISTS placements_node_idx
  ON placements(node_id)`,
  `CREATE INDEX IF NOT EXISTS placements_edge_idx
  ON placements(child_edge_id)`,
  `CREATE TABLE IF NOT EXISTS workspace (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  root_placement_id TEXT NOT NULL UNIQUE REFERENCES placements(id)
)`,
  `CREATE TABLE IF NOT EXISTS operations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  command_name TEXT NOT NULL,
  forward_ops_json TEXT NOT NULL,
  inverse_ops_json TEXT NOT NULL,
  before_cursor_json TEXT NOT NULL,
  after_cursor_json TEXT NOT NULL,
  created_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS history_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  applied_sequence INTEGER NOT NULL DEFAULT 0
)`,
  `INSERT OR IGNORE INTO history_state(singleton) VALUES (1)`,
  `CREATE TABLE IF NOT EXISTS operation_typing (
  sequence INTEGER PRIMARY KEY REFERENCES operations(sequence) ON DELETE CASCADE,
  typing_group TEXT NOT NULL,
  field TEXT NOT NULL,
  node_id TEXT NOT NULL,
  placement_key TEXT NULL
)`,
  `CREATE TABLE IF NOT EXISTS backlinks (
  source_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  target_node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  display_text TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (source_node_id, target_node_id, start_offset)
)`,
  `CREATE INDEX IF NOT EXISTS backlinks_target_idx
  ON backlinks(target_node_id, source_node_id)`,
  `CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  storage_name TEXT NOT NULL,
  display_width INTEGER NULL,
  image_width INTEGER NULL,
  image_height INTEGER NULL,
  created_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS attachments_node_idx
  ON attachments(node_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS starred_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('page', 'search')),
  placement_id TEXT NULL REFERENCES placements(id) ON DELETE CASCADE,
  query TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  rank INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS starred_items_kind_idx
  ON starred_items(kind, created_at)`,
  `CREATE TABLE IF NOT EXISTS shortcuts (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('placement', 'search')),
  placement_id TEXT NULL REFERENCES placements(id) ON DELETE CASCADE,
  query TEXT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS shortcuts_code_lower_idx
  ON shortcuts(lower(code))`,
  `CREATE TABLE IF NOT EXISTS tag_colors (
  tag TEXT PRIMARY KEY,
  color TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
]

export const SCHEMA_SQL = `${SCHEMA_STATEMENTS.join(';\n')};`

export const REQUIRED_TABLES: ReadonlySet<string> = new Set([
  'schema_versions',
  'nodes',
  'child_edges',
  'placements',
  'workspace',
  'operations',
  'operation_typing',
  'history_state',
  'backlinks',
  'attachments',
  'starred_items',
  'shortcuts',
  'tag_colors',
  'settings',
])

function isSubset(sub: ReadonlySet<string>, sup: ReadonlySet<string>): boolean {
  for (const item of sub) {
    if (!sup.has(item)) return false
  }
  return true
}

function validateRankLocal(rank: unknown): string {
  if (typeof rank !== 'string' || !rank) {
    throw new Error('Legacy placement has an invalid rank')
  }
  for (let i = 0; i < rank.length; i += 1) {
    const code = rank.charCodeAt(i)
    if (code < 33 || code > 126) {
      throw new Error('Legacy placement has an invalid rank')
    }
  }
  return rank
}

function resolveRankLocal(used: Set<string>, requested: string): string {
  validateRankLocal(requested)
  if (!used.has(requested)) return requested
  let index = used.size
  for (;;) {
    const block = Math.floor(index / RANK_ALPHABET.length)
    const position = index % RANK_ALPHABET.length
    const candidate = `${requested}${'z'.repeat(block)}${RANK_ALPHABET[position]}`
    if (!used.has(candidate)) return candidate
    index += 1
  }
}

async function getTables(db: SqliteDriver): Promise<Set<string>> {
  const rows = await db.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  )
  return new Set(rows.map(row => row.name))
}

async function getColumns(db: SqliteDriver, table: string): Promise<Set<string>> {
  const rows = await db.all<{ name: string }>(`PRAGMA table_info(${table})`)
  return new Set(rows.map(row => row.name))
}

async function isLegacySchema(db: SqliteDriver, tables: Set<string>): Promise<boolean> {
  if (tables.has('nodes')) {
    const nodeColumns = await getColumns(db, 'nodes')
    if (
      !nodeColumns.has('text_json') &&
      nodeColumns.has('id') &&
      nodeColumns.has('text') &&
      nodeColumns.has('data')
    ) {
      return true
    }
  }
  if (tables.has('placements')) {
    const placementColumns = await getColumns(db, 'placements')
    if (
      !placementColumns.has('parent_placement_id') &&
      placementColumns.has('parent_node_id') &&
      placementColumns.has('node_id') &&
      placementColumns.has('rank') &&
      placementColumns.has('is_collapsed')
    ) {
      return true
    }
  }
  return false
}

async function nodesHasLayoutCheck(db: SqliteDriver): Promise<boolean> {
  const row = await db.get<{ sql: string | null }>(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'nodes'",
  )
  if (!row || !row.sql) return false
  const ddl = row.sql.toLowerCase()
  return ddl.includes('check') && ddl.includes('layout_mode')
}

async function rebuildNodesWithoutLayoutCheck(db: SqliteDriver): Promise<void> {
  const nodeCols = await getColumns(db, 'nodes')
  const hasColumnWidth = nodeCols.has('column_width')
  const hasCodeLanguage = nodeCols.has('code_language')
  await db.exec(`CREATE TABLE nodes__migrated (
  id TEXT PRIMARY KEY,
  text_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
  note_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
  completed_at TEXT NULL,
  layout_mode TEXT NOT NULL DEFAULT 'list',
  column_width INTEGER NULL,
  code_language TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`)
  const cwExpr = hasColumnWidth ? 'column_width' : 'NULL'
  const clExpr = hasCodeLanguage ? 'code_language' : 'NULL'
  await db.exec(
    `INSERT INTO nodes__migrated(id, text_json, note_json, completed_at, layout_mode, column_width, code_language, created_at, updated_at) ` +
      `SELECT id, text_json, note_json, completed_at, layout_mode, ${cwExpr}, ${clExpr}, created_at, updated_at FROM nodes`,
  )
  await db.exec('DROP TABLE nodes')
  await db.exec('ALTER TABLE nodes__migrated RENAME TO nodes')
  await db.exec(
    `CREATE INDEX IF NOT EXISTS nodes_title_lower_idx ` +
      `ON nodes(lower(json_extract(text_json, '$.text')))`,
  )
}

async function isCurrent(db: SqliteDriver): Promise<boolean> {
  const tables = await getTables(db)
  if (!isSubset(REQUIRED_TABLES, tables)) return false
  if (await isLegacySchema(db, tables)) return false
  if (await nodesHasLayoutCheck(db)) return false
  const nodeCols = await getColumns(db, 'nodes')
  if (!nodeCols.has('column_width')) return false
  if (!nodeCols.has('code_language')) return false
  const starredCols = await getColumns(db, 'starred_items')
  if (!starredCols.has('rank')) return false
  const attachmentCols = await getColumns(db, 'attachments')
  if (!attachmentCols.has('image_width') || !attachmentCols.has('image_height')) return false

  const ver = await db.get<{ version: number }>(
    'SELECT version FROM schema_versions WHERE version = ?',
    [WORKSPACE_VERSION],
  )
  if (!ver) return false

  const workspace = await db.get<{ root_placement_id: string }>(
    'SELECT root_placement_id FROM workspace WHERE singleton = 1',
  )
  if (!workspace || workspace.root_placement_id !== ROOT_PLACEMENT_ID) return false

  const root = await db.get<{
    kind: string
    parent_placement_id: string | null
    node_id: string | null
    child_edge_id: string | null
  }>(
    'SELECT kind, parent_placement_id, node_id, child_edge_id FROM placements WHERE id = ?',
    [ROOT_PLACEMENT_ID],
  )
  return Boolean(
    root &&
      root.kind === 'root' &&
      root.parent_placement_id === null &&
      root.node_id === null &&
      root.child_edge_id === null,
  )
}

async function createSchema(db: SqliteDriver): Promise<void> {
  for (const statement of SCHEMA_STATEMENTS) {
    await db.exec(statement)
  }
}

export async function ensureWorkspaceRoot(db: SqliteDriver): Promise<string> {
  const timestamp = nowIso()
  const workspace = await db.get<{ root_placement_id: string }>(
    'SELECT root_placement_id FROM workspace WHERE singleton = 1',
  )
  if (workspace && workspace.root_placement_id !== ROOT_PLACEMENT_ID) {
    const oldRootId = workspace.root_placement_id
    const oldRoot = await db.get('SELECT 1 FROM placements WHERE id = ?', [oldRootId])
    const homeExists = await db.get('SELECT 1 FROM placements WHERE id = ?', [ROOT_PLACEMENT_ID])
    if (oldRoot && !homeExists) {
      await db.run(
        'UPDATE placements SET parent_placement_id = ? WHERE parent_placement_id = ?',
        [ROOT_PLACEMENT_ID, oldRootId],
      )
      await db.run('UPDATE placements SET id = ? WHERE id = ?', [ROOT_PLACEMENT_ID, oldRootId])
    }
    await db.run('UPDATE workspace SET root_placement_id = ? WHERE singleton = 1', [
      ROOT_PLACEMENT_ID,
    ])
  }

  const root = await db.get('SELECT 1 FROM placements WHERE id = ?', [ROOT_PLACEMENT_ID])
  if (!root) {
    const existingRoot = await db.get<{ id: string }>(
      "SELECT id FROM placements WHERE kind = 'root' LIMIT 1",
    )
    if (existingRoot && existingRoot.id !== ROOT_PLACEMENT_ID) {
      const oldRootId = existingRoot.id
      await db.run(
        'UPDATE placements SET parent_placement_id = ? WHERE parent_placement_id = ?',
        [ROOT_PLACEMENT_ID, oldRootId],
      )
      await db.run('UPDATE placements SET id = ? WHERE id = ?', [ROOT_PLACEMENT_ID, oldRootId])
    } else {
      await db.run(
        'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, ' +
          "kind, rank, is_collapsed, created_at, updated_at) VALUES (?, NULL, NULL, NULL, 'root', 'a', 0, ?, ?)",
        [ROOT_PLACEMENT_ID, timestamp, timestamp],
      )
    }
  }

  const finalWorkspace = await db.get('SELECT 1 FROM workspace WHERE singleton = 1')
  if (!finalWorkspace) {
    await db.run('INSERT INTO workspace(singleton, root_placement_id) VALUES (1, ?)', [
      ROOT_PLACEMENT_ID,
    ])
  }

  return ROOT_PLACEMENT_ID
}

async function recordVersion(db: SqliteDriver): Promise<void> {
  const existing = await db.get('SELECT 1 FROM schema_versions WHERE version = ?', [
    WORKSPACE_VERSION,
  ])
  if (!existing) {
    await db.run('INSERT INTO schema_versions(version, applied_at) VALUES (?, ?)', [
      WORKSPACE_VERSION,
      nowIso(),
    ])
  }
}

interface LegacyNodeRow {
  id: string
  text: unknown
  data: unknown
}

interface DecodedLegacyNode {
  id: string
  text_json: string
  note_json: string
  completed_at: string | null
  layout_mode: string
  created_at: string
  updated_at: string
}

function decodeLegacyNode(row: LegacyNodeRow, timestamp: string): DecodedLegacyNode {
  const rawData = row.data
  let data: unknown
  if (rawData === null || rawData === undefined || rawData === '') {
    data = {}
  } else if (typeof rawData === 'string') {
    try {
      data = JSON.parse(rawData)
    } catch {
      throw new Error('Invalid legacy node data JSON')
    }
  } else {
    throw new Error('Invalid legacy node data JSON')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Legacy node data must be an object')
  }
  const obj = data as Record<string, unknown>
  if (typeof row.text !== 'string') {
    throw new Error('Legacy node text must be a string')
  }
  const marks = Array.isArray(obj.marks) ? obj.marks : []
  const noteVal = obj.note
  let noteDoc: { text: string; marks: unknown[] }
  if (noteVal && typeof noteVal === 'object' && !Array.isArray(noteVal)) {
    const noteObj = noteVal as Record<string, unknown>
    const noteText = noteObj.text ?? ''
    const noteMarks = noteObj.marks ?? []
    noteDoc = {
      text: typeof noteText === 'string' ? noteText : String(noteText),
      marks: Array.isArray(noteMarks) ? noteMarks : [],
    }
  } else if (typeof noteVal === 'string') {
    noteDoc = { text: noteVal, marks: [] }
  } else {
    noteDoc = { text: '', marks: [] }
  }

  let completedAt = obj.completedAt !== undefined ? obj.completedAt : obj.completed_at
  if ((completedAt === undefined || completedAt === null) && obj.done) {
    completedAt = timestamp
  }
  if (completedAt !== undefined && completedAt !== null && typeof completedAt !== 'string') {
    throw new Error('Legacy completion timestamp must be a string')
  }
  const rawLayout =
    obj.layoutMode !== undefined
      ? obj.layoutMode
      : obj.layout_mode !== undefined
        ? obj.layout_mode
        : (obj.layout ?? 'list')
  const layoutMode =
    typeof rawLayout === 'string' && LAYOUT_MODES.has(rawLayout as never) ? rawLayout : 'list'
  const rawCreated = obj.createdAt !== undefined ? obj.createdAt : obj.created_at
  const createdAt = typeof rawCreated === 'string' ? rawCreated : timestamp
  const rawUpdated = obj.updatedAt !== undefined ? obj.updatedAt : obj.updated_at
  const updatedAt = typeof rawUpdated === 'string' ? rawUpdated : timestamp

  return {
    id: row.id,
    text_json: JSON.stringify({ text: row.text, marks }),
    note_json: JSON.stringify(noteDoc),
    completed_at: (completedAt as string | null | undefined) ?? null,
    layout_mode: layoutMode,
    created_at: createdAt,
    updated_at: updatedAt,
  }
}

interface LegacyPlacement {
  id: string
  parent_node_id: string | null
  node_id: string
  rank: string
  is_collapsed: boolean
}

function validateLegacyEdges(childRows: LegacyPlacement[], nodeIds: Set<string>): void {
  const adjacency = new Map<string, Set<string>>()
  for (const row of childRows) {
    const parent = row.parent_node_id!
    const child = row.node_id
    if (!nodeIds.has(parent) || !nodeIds.has(child)) {
      throw new Error('Legacy placement references a missing node')
    }
    if (parent === child) {
      throw new Error('Legacy placement graph contains a self cycle')
    }
    let set = adjacency.get(parent)
    if (!set) {
      set = new Set()
      adjacency.set(parent, set)
    }
    set.add(child)
  }

  const indegree = new Map<string, number>()
  for (const id of nodeIds) indegree.set(id, 0)
  for (const children of adjacency.values()) {
    for (const child of children) {
      indegree.set(child, (indegree.get(child) ?? 0) + 1)
    }
  }
  const queue: string[] = []
  for (const [nodeId, degree] of indegree) {
    if (degree === 0) queue.push(nodeId)
  }
  let visited = 0
  let head = 0
  while (head < queue.length) {
    const nodeId = queue[head++]
    visited += 1
    const children = adjacency.get(nodeId)
    if (children) {
      for (const child of children) {
        const nextDeg = (indegree.get(child) ?? 0) - 1
        indegree.set(child, nextDeg)
        if (nextDeg === 0) queue.push(child)
      }
    }
  }
  if (visited !== nodeIds.size) {
    throw new Error('Legacy placement graph contains a cycle')
  }
}

async function validateGraphLocal(db: SqliteDriver): Promise<void> {
  const workspace = await db.get<{ root_placement_id: string }>(
    'SELECT root_placement_id FROM workspace WHERE singleton = 1',
  )
  if (!workspace) throw new Error('Workspace is missing')
  const rootId = workspace.root_placement_id
  const root = await db.get<{
    id: string
    kind: string
    parent_placement_id: string | null
    node_id: string | null
    child_edge_id: string | null
  }>('SELECT * FROM placements WHERE id = ?', [rootId])
  if (
    !root ||
    root.kind !== 'root' ||
    root.parent_placement_id !== null ||
    root.node_id !== null ||
    root.child_edge_id !== null
  ) {
    throw new Error('Root placement invariants violated')
  }

  const nodeRows = await db.all<{ id: string }>('SELECT id FROM nodes')
  const nodeIds = new Set(nodeRows.map(r => r.id))

  const edgeRows = await db.all<{
    id: string
    parent_node_id: string
    child_node_id: string
    rank: string
  }>('SELECT id, parent_node_id, child_node_id, rank FROM child_edges')
  const edges = new Map(edgeRows.map(r => [r.id, r]))

  const placements = await db.all<{
    id: string
    parent_placement_id: string | null
    node_id: string | null
    child_edge_id: string | null
    kind: string
    rank: string
  }>('SELECT id, parent_placement_id, node_id, child_edge_id, kind, rank FROM placements')
  const placementsById = new Map(placements.map(r => [r.id, r]))

  const adjacency = new Map<string, Set<string>>()
  for (const edge of edges.values()) {
    if (!nodeIds.has(edge.parent_node_id) || !nodeIds.has(edge.child_node_id)) {
      throw new Error('Child edge references a missing node')
    }
    if (edge.parent_node_id === edge.child_node_id) {
      throw new Error('Self-referential child edge')
    }
    if (typeof edge.rank !== 'string' || !edge.rank) {
      throw new Error('Child edge has an invalid rank')
    }
    let set = adjacency.get(edge.parent_node_id)
    if (!set) {
      set = new Set()
      adjacency.set(edge.parent_node_id, set)
    }
    set.add(edge.child_node_id)
  }

  const indegree = new Map<string, number>()
  for (const id of nodeIds) indegree.set(id, 0)
  for (const children of adjacency.values()) {
    for (const child of children) {
      indegree.set(child, (indegree.get(child) ?? 0) + 1)
    }
  }
  const queue: string[] = []
  for (const [id, deg] of indegree) {
    if (deg === 0) queue.push(id)
  }
  let visited = 0
  let head = 0
  while (head < queue.length) {
    const id = queue[head++]
    visited += 1
    const children = adjacency.get(id)
    if (children) {
      for (const child of children) {
        const nextDeg = (indegree.get(child) ?? 0) - 1
        indegree.set(child, nextDeg)
        if (nextDeg === 0) queue.push(child)
      }
    }
  }
  if (visited !== nodeIds.size) {
    throw new Error('Logical child graph contains a cycle')
  }

  const edgeCounts = new Map<string, number>()
  for (const placement of placements) {
    if (placement.id === rootId) {
      if (placement.kind !== 'root') throw new Error('Root placement kind mismatch')
      continue
    }
    if (placement.kind === 'root') throw new Error('Additional root placement found')
    const parent = placement.parent_placement_id
      ? placementsById.get(placement.parent_placement_id)
      : undefined
    if (!parent) throw new Error('Placement references a missing parent')
    if (!placement.node_id || !nodeIds.has(placement.node_id)) {
      throw new Error('Placement references a missing node')
    }
    if (typeof placement.rank !== 'string' || !placement.rank) {
      throw new Error('Placement has an invalid rank')
    }
    if (placement.kind === 'edge') {
      const edge = placement.child_edge_id ? edges.get(placement.child_edge_id) : undefined
      if (!edge) throw new Error('Edge placement references a missing child edge')
      if (edge.child_node_id !== placement.node_id) throw new Error('Edge placement node mismatch')
      if (parent.node_id !== edge.parent_node_id) throw new Error('Edge placement parent mismatch')
      if (edge.rank !== placement.rank) throw new Error('Edge placement rank mismatch')
      edgeCounts.set(edge.id, (edgeCounts.get(edge.id) ?? 0) + 1)
    } else if (placement.kind === 'mirror') {
      if (placement.child_edge_id !== null) throw new Error('Mirror placement has a child edge')
    } else {
      throw new Error('Unknown placement kind')
    }
  }

  const childrenByParentId = new Map<string, string[]>()
  for (const placement of placements) {
    if (placement.parent_placement_id !== null) {
      let list = childrenByParentId.get(placement.parent_placement_id)
      if (!list) {
        list = []
        childrenByParentId.set(placement.parent_placement_id, list)
      }
      list.push(placement.id)
    }
  }
  const reachable = new Set<string>([rootId])
  const stack = [rootId]
  while (stack.length > 0) {
    const parentId = stack.pop()!
    for (const childId of childrenByParentId.get(parentId) ?? []) {
      if (reachable.has(childId)) throw new Error('Placement graph contains a cycle')
      reachable.add(childId)
      stack.push(childId)
    }
  }
  if (reachable.size !== placements.length) {
    throw new Error('Placement is not reachable from the root')
  }
  for (const edgeId of edges.keys()) {
    if ((edgeCounts.get(edgeId) ?? 0) < 1) {
      throw new Error('Child edge is not materialized')
    }
  }
}

async function migrateLegacy(db: SqliteDriver, tables: Set<string>): Promise<void> {
  const legacyNodes = tables.has('nodes')
    ? await db.all<LegacyNodeRow>('SELECT id, text, data FROM nodes ORDER BY rowid')
    : []
  const legacyPlacements = tables.has('placements')
    ? await db.all<{
        id: string
        parent_node_id: string | null
        node_id: string
        rank: unknown
        is_collapsed: unknown
      }>(
        "SELECT id, parent_node_id, node_id, rank, is_collapsed FROM placements " +
          "ORDER BY COALESCE(parent_node_id, '') COLLATE BINARY, rank COLLATE BINARY, id",
      )
    : []

  const timestamp = nowIso()
  const nodes = legacyNodes.map(row => decodeLegacyNode(row, timestamp))
  const nodeIds = new Set(nodes.map(n => n.id))
  if (nodeIds.size !== nodes.length) {
    throw new Error('Legacy node identifiers are not unique')
  }

  const topRows: LegacyPlacement[] = []
  const childRows: LegacyPlacement[] = []
  const seenEdges = new Set<string>()
  for (const row of legacyPlacements) {
    if (!nodeIds.has(row.node_id)) {
      throw new Error('Legacy placement references a missing node')
    }
    if (typeof row.rank !== 'string' || !row.rank) {
      throw new Error('Legacy placement has an invalid rank')
    }
    const placement: LegacyPlacement = {
      id: row.id,
      parent_node_id: row.parent_node_id,
      node_id: row.node_id,
      rank: row.rank,
      is_collapsed: Boolean(row.is_collapsed),
    }
    const parent = placement.parent_node_id
    if (parent === null || parent === '' || parent === ROOT_PLACEMENT_ID) {
      topRows.push(placement)
    } else {
      if (!nodeIds.has(parent)) {
        throw new Error('Legacy placement references a missing parent node')
      }
      const edgeKey = `${parent}\0${placement.node_id}`
      if (seenEdges.has(edgeKey)) {
        throw new Error('Legacy placement contains a duplicate child edge')
      }
      seenEdges.add(edgeKey)
      childRows.push(placement)
    }
  }
  validateLegacyEdges(childRows, nodeIds)

  const dropOrder = [
    'shortcuts',
    'starred_items',
    'attachments',
    'backlinks',
    'operation_typing',
    'operations',
    'history_state',
    'workspace',
    'placements',
    'child_edges',
    'nodes',
    'schema_versions',
  ]
  for (const table of dropOrder) {
    if (tables.has(table)) {
      await db.exec(`DROP TABLE IF EXISTS ${table}`)
    }
  }

  await createSchema(db)
  await ensureWorkspaceRoot(db)

  for (const node of nodes) {
    await db.run(
      'INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        node.id,
        node.text_json,
        node.note_json,
        node.completed_at,
        node.layout_mode,
        node.created_at,
        node.updated_at,
      ],
    )
  }

  const usedEdgeRanks = new Map<string, Set<string>>()
  const childEdgeIds: string[] = []
  const collapseForEdge = new Map<string, boolean>()
  const edgesByParent = new Map<string, Array<[string, string, string]>>()

  for (const placement of childRows) {
    const parent = placement.parent_node_id!
    let used = usedEdgeRanks.get(parent)
    if (!used) {
      used = new Set()
      usedEdgeRanks.set(parent, used)
    }
    const resolved = resolveRankLocal(used, placement.rank)
    used.add(resolved)
    const edgeId = newId()
    childEdgeIds.push(edgeId)
    await db.run(
      'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?)',
      [edgeId, parent, placement.node_id, resolved, timestamp, timestamp],
    )
    collapseForEdge.set(edgeId, placement.is_collapsed)
    let list = edgesByParent.get(parent)
    if (!list) {
      list = []
      edgesByParent.set(parent, list)
    }
    list.push([resolved, edgeId, placement.node_id])
  }
  for (const edges of edgesByParent.values()) {
    edges.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  }

  const rootUsed = new Set<string>()
  const queue: Array<[string, string]> = []
  for (const placement of topRows) {
    const resolved = resolveRankLocal(rootUsed, placement.rank)
    rootUsed.add(resolved)
    const placementId = newId()
    await db.run(
      'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, ' +
        "kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, NULL, 'mirror', ?, ?, ?, ?)",
      [
        placementId,
        ROOT_PLACEMENT_ID,
        placement.node_id,
        resolved,
        placement.is_collapsed ? 1 : 0,
        timestamp,
        timestamp,
      ],
    )
    queue.push([placement.node_id, placementId])
  }

  const processed = new Set<string>()
  const edgeCounts = new Map<string, number>()
  let head = 0
  while (head < queue.length) {
    const [nodeId, parentPlacementId] = queue[head++]
    const key = `${nodeId}\0${parentPlacementId}`
    if (processed.has(key)) continue
    processed.add(key)
    for (const [rank, edgeId, childNodeId] of edgesByParent.get(nodeId) ?? []) {
      const placementId = newId()
      const collapsed = collapseForEdge.get(edgeId) ?? false
      collapseForEdge.delete(edgeId)
      await db.run(
        'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, ' +
          "kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, 'edge', ?, ?, ?, ?)",
        [
          placementId,
          parentPlacementId,
          childNodeId,
          edgeId,
          rank,
          collapsed ? 1 : 0,
          timestamp,
          timestamp,
        ],
      )
      edgeCounts.set(edgeId, (edgeCounts.get(edgeId) ?? 0) + 1)
      queue.push([childNodeId, placementId])
    }
  }

  for (const edgeId of childEdgeIds) {
    if ((edgeCounts.get(edgeId) ?? 0) < 1) {
      throw new Error('Legacy placement is unreachable from the root')
    }
  }

  await validateGraphLocal(db)
  await rebuildAllBacklinks(db)
  await recordVersion(db)
}

async function migrateBody(db: SqliteDriver): Promise<void> {
  await db.exec('PRAGMA defer_foreign_keys = ON')
  const tables = await getTables(db)
  if (await isLegacySchema(db, tables)) {
    await migrateLegacy(db, tables)
  } else {
    await createSchema(db)
    const nodeCols = await getColumns(db, 'nodes')
    if (!nodeCols.has('column_width')) {
      await db.exec('ALTER TABLE nodes ADD COLUMN column_width INTEGER NULL')
    }
    if (!nodeCols.has('code_language')) {
      await db.exec('ALTER TABLE nodes ADD COLUMN code_language TEXT NULL')
    }
    const starredCols = await getColumns(db, 'starred_items')
    if (!starredCols.has('rank')) {
      await db.exec('ALTER TABLE starred_items ADD COLUMN rank INTEGER NOT NULL DEFAULT 0')
      const rows = await db.all<{ id: string }>(
        'SELECT id FROM starred_items ORDER BY created_at ASC, id ASC',
      )
      for (let idx = 0; idx < rows.length; idx += 1) {
        await db.run('UPDATE starred_items SET rank = ? WHERE id = ?', [idx, rows[idx].id])
      }
    }
    const attachmentCols = await getColumns(db, 'attachments')
    if (!attachmentCols.has('image_width')) {
      await db.exec('ALTER TABLE attachments ADD COLUMN image_width INTEGER NULL')
    }
    if (!attachmentCols.has('image_height')) {
      await db.exec('ALTER TABLE attachments ADD COLUMN image_height INTEGER NULL')
    }
    await ensureWorkspaceRoot(db)
    await rebuildAllBacklinks(db)
    await recordVersion(db)
  }
}

async function ensureIndexes(db: SqliteDriver): Promise<void> {
  const existing = await db.get(
    "SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'nodes_title_lower_idx'",
  )
  if (!existing) {
    await db.exec(
      `CREATE INDEX IF NOT EXISTS nodes_title_lower_idx ` +
        `ON nodes(lower(json_extract(text_json, '$.text')))`,
    )
  }
}

export async function migrate(db: SqliteDriver): Promise<void> {
  if (await isCurrent(db)) {
    await ensureIndexes(db)
    return
  }

  const tables = await getTables(db)
  const needsLayoutRebuild = !(await isLegacySchema(db, tables)) && (await nodesHasLayoutCheck(db))
  if (needsLayoutRebuild) {
    await db.exec('PRAGMA foreign_keys = OFF')
  }
  try {
    await db.transaction(async () => {
      if (needsLayoutRebuild) {
        await rebuildNodesWithoutLayoutCheck(db)
      }
      await migrateBody(db)
    })
  } finally {
    if (needsLayoutRebuild) {
      await db.exec('PRAGMA foreign_keys = ON')
    }
  }
}
