/** Logical child-edge and placement graph operations and command executor for OneList. */

import type {
  CommandResult,
  Cursor,
  LayoutMode,
  Mark,
  NodeId,
  PlacementId,
  RichText,
  Workspace,
} from '../src/domain.ts'
import { isValidIsoDate } from '../src/dates.ts'
import { extractTokens } from '../src/search.ts'
import { rebuildBacklinksForNode, rebuildBacklinksForNodes } from './backlinks.ts'
import {
  ATOMIC_MARK_KINDS,
  CURSOR_TARGETS,
  DocumentError,
  LAYOUT_MODES as DOC_LAYOUT_MODES,
  parseRichText,
  serializeRichText,
  splitRichText,
  utf16Length,
  validateCursor,
} from './documents.ts'
import {
  CoreError,
  ROOT_PLACEMENT_ID,
  WORKSPACE_VERSION,
  newId,
  nowIso,
  type BlobStore,
  type SqliteDriver,
} from './driver.ts'
import {
  buildSingleNodeDelta,
  buildSinglePlacementDelta,
  captureDelta,
  clientDelta,
  deltaChangedMeta,
  extractDeltaStorageNames,
  loadNodeDto,
  loadPlacementDto,
  loadSourceBacklinks,
  loadWorkspaceSnapshot,
  recordDelta,
  unlinkOrphanBlobs,
  type HistoryCursor,
  type HistoryDelta,
} from './history.ts'

export const ROOT_ID = ROOT_PLACEMENT_ID
export const VERSION = WORKSPACE_VERSION
export const LAYOUT_MODES: ReadonlySet<string> = DOC_LAYOUT_MODES
export const SORT_MODES: ReadonlySet<string> = new Set([
  'az',
  'za',
  'date',
  'incomplete',
  'created',
  'updated',
])
export const MIN_COLUMN_WIDTH = 40
export const MAX_COLUMN_WIDTH = 2400
export const MAX_BATCH_COMMANDS = 5000

const RANK_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const RANK_INDEX = new Map<string, number>([...RANK_ALPHABET].map((ch, idx) => [ch, idx]))
const SEED_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'
const CHUNK_SIZE = 500

const TEMPLATE_TAG_RE = /(?:^|(?<=\s))#template(?=$|[\s.,;:!?)\]\}>])/gi
const TEMPLATE_VAR_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g
const UNICODE_ALNUM_RE = /[\p{L}\p{N}]/u

export interface SeedNodeInput {
  key: string
  text?: string
  collapsed?: boolean
  children?: SeedNodeInput[]
}

export interface SeedTreeResult {
  placementIds: Record<string, string>
  nodeIds: Record<string, string>
}

export interface ExecuteCommandOptions {
  returnDelta?: boolean
  maxHistory?: number
  blobStore?: BlobStore
  settings?: Record<string, unknown>
  orphanStorageNames?: string[]
}

// ---------------------------------------------------------------------------
// Internal DB row shapes
// ---------------------------------------------------------------------------

interface PlacementRow {
  id: string
  parent_placement_id: string | null
  node_id: string | null
  child_edge_id: string | null
  kind: 'root' | 'edge' | 'mirror'
  rank: string
  is_collapsed: number
  created_at: string
  updated_at: string
}

interface EdgeRow {
  id: string
  parent_node_id: string
  child_node_id: string
  rank: string
  created_at: string
  updated_at: string
}

interface NodeRow {
  id: string
  text_json: string
  note_json: string
  completed_at: string | null
  layout_mode: string
  column_width: number | null
  code_language: string | null
  created_at: string
  updated_at: string
}

interface AttachmentRow {
  id: string
  node_id: string
  filename: string
  mime_type: string
  size_bytes: number
  storage_name: string
  display_width: number | null
  created_at: string
}

interface SortChildRow {
  id: string
  node_id: string
  child_edge_id: string | null
  kind: 'root' | 'edge' | 'mirror'
  rank: string
  text_json: string
  note_json: string
  completed_at: string | null
  created_at: string
  updated_at: string
}

// ---------------------------------------------------------------------------
// Utility & validation helpers
// ---------------------------------------------------------------------------

function* chunks<T>(values: readonly T[], size = CHUNK_SIZE): Generator<T[]> {
  for (let i = 0; i < values.length; i += size) {
    yield values.slice(i, i + size)
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function canonicalJson(value: unknown): string {
  const sortObj = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortObj)
    if (isPlainObject(v)) {
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(v).sort()) {
        out[k] = sortObj(v[k])
      }
      return out
    }
    return v
  }
  return JSON.stringify(sortObj(value))
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

export function validateColumnWidth(value: unknown): number | null {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new CoreError(400, 'Invalid column width')
  }
  const rounded = Math.round(value)
  if (rounded < MIN_COLUMN_WIDTH || rounded > MAX_COLUMN_WIDTH) {
    throw new CoreError(400, 'Invalid column width')
  }
  return rounded
}

export function validateRank(rank: unknown): string {
  if (typeof rank !== 'string' || rank.length === 0) {
    throw new CoreError(400, 'Invalid rank')
  }
  for (let i = 0; i < rank.length; i += 1) {
    const code = rank.charCodeAt(i)
    if (code < 33 || code > 126) {
      throw new CoreError(400, 'Invalid rank')
    }
  }
  return rank
}

export function resolveRank(used: Iterable<string>, requested: string): string {
  validateRank(requested)
  const usedSet = new Set<string>(used)
  if (!usedSet.has(requested)) {
    return requested
  }
  let index = usedSet.size
  for (;;) {
    const block = Math.floor(index / RANK_ALPHABET.length)
    const position = index % RANK_ALPHABET.length
    const candidate = `${requested}${'z'.repeat(block)}${RANK_ALPHABET[position]}`
    if (!usedSet.has(candidate)) {
      return candidate
    }
    index += 1
  }
}

function baseEncode(value: number, width: number, alphabet: string): string {
  if (value <= 0) {
    return alphabet[0].repeat(Math.max(1, width))
  }
  const digits: string[] = []
  const base = alphabet.length
  let cur = value
  while (cur > 0) {
    const remainder = cur % base
    cur = Math.floor(cur / base)
    digits.push(alphabet[remainder])
  }
  return digits.reverse().join('').padStart(width, alphabet[0])
}

export function sequenceRank(index: number, count: number): string {
  const width = Math.max(1, baseEncode(Math.max(0, count - 1), 1, SEED_ALPHABET).length)
  return `a${baseEncode(index, width, SEED_ALPHABET)}`
}

function rankBelow(upper: string): string | null {
  if (!upper) return null
  for (let i = 0; i < upper.length; i += 1) {
    if (!RANK_INDEX.has(upper[i])) return null
  }
  const first = RANK_INDEX.get(upper[0])!
  if (first > 1) return RANK_ALPHABET[Math.floor(first / 2)]
  if (first === 1) return RANK_ALPHABET[0] + RANK_ALPHABET[RANK_ALPHABET.length - 1]
  if (upper.length === 1) return null
  const tail = rankBelow(upper.slice(1))
  return tail !== null ? RANK_ALPHABET[0] + tail : null
}

function rankAbove(lower: string): string {
  if (!lower) return 'aa'
  for (let i = 0; i < lower.length; i += 1) {
    if (!RANK_INDEX.has(lower[i])) {
      return `${lower}a`
    }
  }
  const last = RANK_INDEX.get(lower[lower.length - 1])!
  if (last < RANK_ALPHABET.length - 1) {
    return lower.slice(0, -1) + RANK_ALPHABET[last + 1]
  }
  return `${lower}a`
}

/**
 * Compute a RANK_ALPHABET string strictly between `before` and `after`,
 * or `null` if no valid midpoint exists without re-ranking.
 */
export function rankBetween(before: string | null, after: string | null): string | null {
  if (before === null && after === null) return 'a'
  if (before === null) {
    return rankBelow(after!)
  }
  if (after === null) {
    return rankAbove(before)
  }
  if (!(before < after)) return null
  for (let i = 0; i < before.length; i += 1) {
    if (!RANK_INDEX.has(before[i])) return null
  }
  for (let i = 0; i < after.length; i += 1) {
    if (!RANK_INDEX.has(after[i])) return null
  }
  let common = 0
  while (common < before.length && common < after.length && before[common] === after[common]) {
    common += 1
  }
  const prefix = before.slice(0, common)
  const lowerTail = before.slice(common)
  const upperTail = after.slice(common)
  if (!lowerTail) {
    const belowTail = rankBelow(upperTail)
    return belowTail !== null ? before + belowTail : null
  }
  const left = RANK_INDEX.get(lowerTail[0])!
  const right = RANK_INDEX.get(upperTail[0])!
  if (right - left > 1) {
    return prefix + RANK_ALPHABET[Math.floor((left + right) / 2)]
  }
  const candidate = `${before}a`
  if (before < candidate && candidate < after) {
    return candidate
  }
  return null
}

// ---------------------------------------------------------------------------
// Core graph queries & invariants
// ---------------------------------------------------------------------------

export async function ensureNode(
  db: SqliteDriver,
  nodeId?: string | null,
  text = '',
  opts?: { createdAt?: string; updatedAt?: string; layoutMode?: string },
): Promise<string> {
  const id = nodeId || newId()
  const exists = await db.get<{ '1': number }>('SELECT 1 FROM nodes WHERE id = ?', [id])
  if (!exists) {
    const timestamp = nowIso()
    const textDoc = JSON.stringify({ text: typeof text === 'string' ? text : '', marks: [] })
    const emptyDoc = JSON.stringify({ text: '', marks: [] })
    const mode =
      opts?.layoutMode && LAYOUT_MODES.has(opts.layoutMode) ? opts.layoutMode : 'list'
    await db.run(
      'INSERT INTO nodes(id, text_json, note_json, layout_mode, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?)',
      [id, textDoc, emptyDoc, mode, opts?.createdAt ?? timestamp, opts?.updatedAt ?? timestamp],
    )
  }
  return id
}

export async function getPlacement(db: SqliteDriver, placementId: string): Promise<PlacementRow> {
  const row = await db.get<PlacementRow>('SELECT * FROM placements WHERE id = ?', [placementId])
  if (!row) {
    throw new CoreError(400, 'Unknown placement')
  }
  return row
}

export async function getChildEdge(db: SqliteDriver, edgeId: string): Promise<EdgeRow> {
  const row = await db.get<EdgeRow>('SELECT * FROM child_edges WHERE id = ?', [edgeId])
  if (!row) {
    throw new CoreError(400, 'Unknown child edge')
  }
  return row
}

export async function logicalDescendants(
  db: SqliteDriver,
  startNodeId: string,
): Promise<Set<string>> {
  const result = new Set<string>()
  const stack: string[] = [startNodeId]
  while (stack.length > 0) {
    const current = stack.pop()!
    const rows = await db.all<{ child_node_id: string }>(
      'SELECT child_node_id FROM child_edges WHERE parent_node_id = ?',
      [current],
    )
    for (const row of rows) {
      const child = row.child_node_id
      if (!result.has(child) && child !== startNodeId) {
        result.add(child)
        stack.push(child)
      }
    }
  }
  return result
}

export async function descendants(db: SqliteDriver, startNodeId: string): Promise<Set<string>> {
  const result = await logicalDescendants(db, startNodeId)
  result.add(startNodeId)
  return result
}

export async function placementDescendants(
  db: SqliteDriver,
  placementId: string,
): Promise<Set<string>> {
  const result = new Set<string>()
  const stack: string[] = [placementId]
  while (stack.length > 0) {
    const current = stack.pop()!
    const rows = await db.all<{ id: string }>(
      'SELECT id FROM placements WHERE parent_placement_id = ?',
      [current],
    )
    for (const row of rows) {
      if (!result.has(row.id)) {
        result.add(row.id)
        stack.push(row.id)
      }
    }
  }
  return result
}

export async function ancestorNodeIds(db: SqliteDriver, placementId: string): Promise<string[]> {
  const result: string[] = []
  const seen = new Set<string>()
  let currentId: string | null = placementId
  while (currentId !== null) {
    if (seen.has(currentId)) {
      throw new CoreError(400, 'Invalid placement ancestry')
    }
    seen.add(currentId)
    const row: { parent_placement_id: string | null; node_id: string | null } | undefined =
      await db.get<{ parent_placement_id: string | null; node_id: string | null }>(
        'SELECT parent_placement_id, node_id FROM placements WHERE id = ?',
        [currentId],
      )
    if (!row) {
      throw new CoreError(400, 'Invalid placement ancestry')
    }
    if (row.node_id !== null) {
      result.push(row.node_id)
    }
    currentId = row.parent_placement_id
  }
  return result
}

export async function assertCanAttach(
  db: SqliteDriver,
  nodeId: string | null,
  parentPlacementId: string,
  movingPlacementId?: string | null,
): Promise<void> {
  if (!nodeId) {
    throw new CoreError(400, 'Unknown node')
  }
  const nodeExists = await db.get<{ '1': number }>('SELECT 1 FROM nodes WHERE id = ?', [nodeId])
  if (!nodeExists) {
    throw new CoreError(400, 'Unknown node')
  }
  const parent = await getPlacement(db, parentPlacementId)
  if (movingPlacementId !== undefined && movingPlacementId !== null) {
    const moving = await getPlacement(db, movingPlacementId)
    if (movingPlacementId === ROOT_ID || moving.kind === 'root') {
      throw new CoreError(400, 'Cannot move root placement')
    }
    const movingDesc = await placementDescendants(db, movingPlacementId)
    if (parentPlacementId === movingPlacementId || movingDesc.has(parentPlacementId)) {
      throw new CoreError(400, 'Cannot move a placement below itself or its descendant')
    }
  }
  const closure = await logicalDescendants(db, nodeId)
  closure.add(nodeId)
  const ancestors = await ancestorNodeIds(db, parent.id)
  for (const ancestorNode of ancestors) {
    if (closure.has(ancestorNode)) {
      throw new CoreError(400, 'Cannot place a node below itself or its descendant')
    }
  }
}

async function resolvePlacementRank(
  db: SqliteDriver,
  parentPlacementId: string,
  requested: string,
  excludeIds: Iterable<string> = [],
): Promise<string> {
  validateRank(requested)
  const excluded = new Set<string>(excludeIds)
  const rows = await db.all<{ id: string; rank: string }>(
    'SELECT id, rank FROM placements WHERE parent_placement_id = ?',
    [parentPlacementId],
  )
  const used = new Set<string>()
  for (const row of rows) {
    if (!excluded.has(row.id)) {
      used.add(row.rank)
    }
  }
  return resolveRank(used, requested)
}

async function resolveEdgeRank(
  db: SqliteDriver,
  parentNodeId: string,
  requested: string,
  excludeEdgeId?: string | null,
): Promise<string> {
  validateRank(requested)
  const used = new Set<string>()
  const edgeRows = await db.all<{ id: string; rank: string }>(
    'SELECT id, rank FROM child_edges WHERE parent_node_id = ?',
    [parentNodeId],
  )
  for (const row of edgeRows) {
    if (row.id !== excludeEdgeId) {
      used.add(row.rank)
    }
  }
  const placementRows = await db.all<{ rank: string; child_edge_id: string | null }>(
    'SELECT child.rank, child.child_edge_id FROM placements child ' +
      'JOIN placements parent ON parent.id = child.parent_placement_id ' +
      'WHERE parent.node_id = ?',
    [parentNodeId],
  )
  for (const row of placementRows) {
    if (excludeEdgeId && row.child_edge_id === excludeEdgeId) {
      continue
    }
    used.add(row.rank)
  }
  return resolveRank(used, requested)
}

export async function nextRank(
  db: SqliteDriver,
  parentId: string,
  requested: string,
): Promise<string> {
  return resolvePlacementRank(db, parentId, requested)
}

// ---------------------------------------------------------------------------
// Materialization & creation
// ---------------------------------------------------------------------------

export async function materializeChildren(
  db: SqliteDriver,
  nodeId: string,
  parentPlacementId: string,
  timestamp?: string,
): Promise<void> {
  const ts = timestamp ?? nowIso()
  const stack: Array<[string, string]> = [[nodeId, parentPlacementId]]
  const seen = new Set<string>()
  while (stack.length > 0) {
    const [currentNode, currentPlacement] = stack.pop()!
    const key = `${currentNode}\0${currentPlacement}`
    if (seen.has(key)) continue
    seen.add(key)
    const edges = await db.all<EdgeRow>(
      'SELECT * FROM child_edges WHERE parent_node_id = ? ORDER BY rank COLLATE BINARY, id',
      [currentNode],
    )
    for (const edge of edges) {
      const existing = await db.get<{ id: string }>(
        'SELECT id FROM placements WHERE parent_placement_id = ? AND child_edge_id = ?',
        [currentPlacement, edge.id],
      )
      let childPlacementId: string
      if (existing) {
        childPlacementId = existing.id
      } else {
        childPlacementId = newId()
        await db.run(
          'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, ' +
            "kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, 'edge', ?, 0, ?, ?)",
          [childPlacementId, currentPlacement, edge.child_node_id, edge.id, edge.rank, ts, ts],
        )
      }
      stack.push([edge.child_node_id, childPlacementId])
    }
  }
}

export async function materializeAll(
  db: SqliteDriver,
  collapseForEdge?: Map<string, boolean>,
): Promise<Record<string, number>> {
  const ts = nowIso()
  const edgeCache = new Map<string, EdgeRow[]>()
  const edgesFor = async (nodeId: string): Promise<EdgeRow[]> => {
    const cached = edgeCache.get(nodeId)
    if (cached) return cached
    const fetched = await db.all<EdgeRow>(
      'SELECT * FROM child_edges WHERE parent_node_id = ? ORDER BY rank COLLATE BINARY, id',
      [nodeId],
    )
    edgeCache.set(nodeId, fetched)
    return fetched
  }

  const initialRows = await db.all<{ id: string; node_id: string }>(
    'SELECT id, node_id FROM placements WHERE node_id IS NOT NULL ORDER BY id',
  )
  const queue: Array<[string, string]> = initialRows.map(r => [r.node_id, r.id])
  let qHead = 0
  const processed = new Set<string>()
  const counts: Record<string, number> = {}

  while (qHead < queue.length) {
    const [nodeId, placementId] = queue[qHead++]
    const key = `${nodeId}\0${placementId}`
    if (processed.has(key)) continue
    processed.add(key)
    const edges = await edgesFor(nodeId)
    for (const edge of edges) {
      const existing = await db.get<{ id: string }>(
        'SELECT id FROM placements WHERE parent_placement_id = ? AND child_edge_id = ?',
        [placementId, edge.id],
      )
      let childPlacementId: string
      if (existing) {
        childPlacementId = existing.id
      } else {
        childPlacementId = newId()
        let collapsed = false
        if (collapseForEdge && collapseForEdge.has(edge.id)) {
          collapsed = Boolean(collapseForEdge.get(edge.id))
          collapseForEdge.delete(edge.id)
        }
        await db.run(
          'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, ' +
            "kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, 'edge', ?, ?, ?, ?)",
          [
            childPlacementId,
            placementId,
            edge.child_node_id,
            edge.id,
            edge.rank,
            collapsed ? 1 : 0,
            ts,
            ts,
          ],
        )
      }
      counts[edge.id] = (counts[edge.id] ?? 0) + 1
      queue.push([edge.child_node_id, childPlacementId])
    }
  }
  return counts
}

async function insertEdgePlacements(
  db: SqliteDriver,
  parentNodeId: string,
  childNodeId: string,
  edgeId: string,
  edgeRank: string,
  opts?: {
    designatedParentPlacementId?: string | null
    designatedPlacementId?: string | null
    collapsed?: boolean
  },
): Promise<string | null> {
  const ts = nowIso()
  const rows = await db.all<{ id: string }>(
    'SELECT id FROM placements WHERE node_id = ? ORDER BY id',
    [parentNodeId],
  )
  const designatedParent = opts?.designatedParentPlacementId ?? null
  const designatedPid = opts?.designatedPlacementId ?? null
  const collapsed = Boolean(opts?.collapsed)
  let selected: string | null = null

  for (const row of rows) {
    const occurrence = row.id
    const isDesignated = occurrence === designatedParent
    const placementId = isDesignated && designatedPid ? designatedPid : newId()
    await db.run(
      'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, ' +
        "kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, 'edge', ?, ?, ?, ?)",
      [
        placementId,
        occurrence,
        childNodeId,
        edgeId,
        edgeRank,
        isDesignated && collapsed ? 1 : 0,
        ts,
        ts,
      ],
    )
    await materializeChildren(db, childNodeId, placementId, ts)
    if (isDesignated) {
      selected = placementId
    }
  }
  if (designatedParent !== null && selected === null) {
    throw new CoreError(400, 'Unknown parent placement')
  }
  return selected
}

export async function createNodeOccurrence(
  db: SqliteDriver,
  nodeId: string,
  parentPlacementId: string,
  requestedRank: string,
  opts?: { placementId?: string | null; collapsed?: boolean },
): Promise<string> {
  validateRank(requestedRank)
  const placementId = opts?.placementId ?? null
  const collapsed = Boolean(opts?.collapsed)
  if (placementId !== null) {
    const dup = await db.get<{ '1': number }>('SELECT 1 FROM placements WHERE id = ?', [
      placementId,
    ])
    if (dup) {
      throw new CoreError(400, 'Placement already exists')
    }
  }
  const parent = await getPlacement(db, parentPlacementId)
  if (parent.kind === 'root') {
    const rank = await resolvePlacementRank(db, parentPlacementId, requestedRank)
    const newPlacementId = placementId || newId()
    const ts = nowIso()
    await db.run(
      'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, ' +
        "kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, NULL, 'mirror', ?, ?, ?, ?)",
      [newPlacementId, parentPlacementId, nodeId, rank, collapsed ? 1 : 0, ts, ts],
    )
    await materializeChildren(db, nodeId, newPlacementId, ts)
    return newPlacementId
  }

  const parentNodeId = parent.node_id
  if (parentNodeId === null) {
    throw new CoreError(400, 'Invalid parent placement')
  }
  await assertCanAttach(db, nodeId, parentPlacementId)
  const existingEdge = await db.get<{ '1': number }>(
    'SELECT 1 FROM child_edges WHERE parent_node_id = ? AND child_node_id = ?',
    [parentNodeId, nodeId],
  )
  if (existingEdge) {
    throw new CoreError(400, 'Node is already a child of that parent')
  }
  const edgeRank = await resolveEdgeRank(db, parentNodeId, requestedRank)
  const edgeId = newId()
  const ts = nowIso()
  await db.run(
    'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?)',
    [edgeId, parentNodeId, nodeId, edgeRank, ts, ts],
  )
  const selected = await insertEdgePlacements(db, parentNodeId, nodeId, edgeId, edgeRank, {
    designatedParentPlacementId: parentPlacementId,
    designatedPlacementId: placementId,
    collapsed,
  })
  if (selected === null) {
    throw new CoreError(400, 'Unknown parent placement')
  }
  return selected
}

export async function createMirror(
  db: SqliteDriver,
  nodeId: string,
  parentPlacementId: string,
  requestedRank: string,
  opts?: { collapsed?: boolean; placementId?: string | null },
): Promise<string> {
  validateRank(requestedRank)
  const placementId = opts?.placementId ?? null
  const collapsed = Boolean(opts?.collapsed)
  if (placementId !== null) {
    const dup = await db.get<{ '1': number }>('SELECT 1 FROM placements WHERE id = ?', [
      placementId,
    ])
    if (dup) {
      throw new CoreError(400, 'Placement already exists')
    }
  }
  await assertCanAttach(db, nodeId, parentPlacementId)
  const rank = await resolvePlacementRank(db, parentPlacementId, requestedRank)
  const newPlacementId = placementId || newId()
  const ts = nowIso()
  await db.run(
    'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, ' +
      "kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, NULL, 'mirror', ?, ?, ?, ?)",
    [newPlacementId, parentPlacementId, nodeId, rank, collapsed ? 1 : 0, ts, ts],
  )
  await materializeChildren(db, nodeId, newPlacementId, ts)
  return newPlacementId
}

export async function createEdge(
  db: SqliteDriver,
  parentNodeId: string,
  childNodeId: string,
  rank: string,
): Promise<string> {
  const parentDesc = await logicalDescendants(db, parentNodeId)
  if (parentNodeId === childNodeId || parentDesc.has(childNodeId)) {
    throw new CoreError(400, 'Cannot attach a node below its own descendant')
  }
  const occurrence = await db.get<{ id: string }>(
    'SELECT id FROM placements WHERE node_id = ? ORDER BY id LIMIT 1',
    [parentNodeId],
  )
  if (!occurrence) {
    throw new CoreError(400, 'Parent node has no placement')
  }
  await assertCanAttach(db, childNodeId, occurrence.id)
  const dup = await db.get<{ '1': number }>(
    'SELECT 1 FROM child_edges WHERE parent_node_id = ? AND child_node_id = ?',
    [parentNodeId, childNodeId],
  )
  if (dup) {
    throw new CoreError(400, 'Node is already a child of that parent')
  }
  const edgeRank = await resolveEdgeRank(db, parentNodeId, rank)
  const edgeId = newId()
  const ts = nowIso()
  await db.run(
    'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?)',
    [edgeId, parentNodeId, childNodeId, edgeRank, ts, ts],
  )
  await insertEdgePlacements(db, parentNodeId, childNodeId, edgeId, edgeRank)
  return edgeId
}

// ---------------------------------------------------------------------------
// Move, clone, detach, duplicate, template, sort
// ---------------------------------------------------------------------------

export async function movePlacement(
  db: SqliteDriver,
  placementId: string,
  parentPlacementId: string,
  requestedRank: string,
): Promise<string> {
  validateRank(requestedRank)
  const moving = await getPlacement(db, placementId)
  if (placementId === ROOT_ID || moving.kind === 'root') {
    throw new CoreError(400, 'Cannot move root placement')
  }
  const target = await getPlacement(db, parentPlacementId)
  await assertCanAttach(db, moving.node_id, parentPlacementId, placementId)
  const ts = nowIso()

  if (moving.kind === 'edge' && moving.child_edge_id) {
    const edgeId = moving.child_edge_id
    const edge = await getChildEdge(db, edgeId)
    const oldParentNode = edge.parent_node_id
    const movedNode = edge.child_node_id

    if (target.kind === 'root') {
      const newRank = await resolvePlacementRank(db, ROOT_ID, requestedRank, [placementId])
      await db.run(
        "UPDATE placements SET parent_placement_id = ?, rank = ?, kind = 'mirror', " +
          'child_edge_id = NULL, updated_at = ? WHERE id = ?',
        [ROOT_ID, newRank, ts, placementId],
      )
      await deleteEdgesExplicit(db, [edgeId])
      return placementId
    }

    const targetNode = target.node_id
    if (targetNode === null) {
      throw new CoreError(400, 'Invalid destination placement')
    }
    if (oldParentNode === targetNode) {
      const newRank = await resolveEdgeRank(db, oldParentNode, requestedRank, edgeId)
      await db.run('UPDATE child_edges SET rank = ?, updated_at = ? WHERE id = ?', [
        newRank,
        ts,
        edgeId,
      ])
      await db.run('UPDATE placements SET rank = ?, updated_at = ? WHERE child_edge_id = ?', [
        newRank,
        ts,
        edgeId,
      ])
      return placementId
    }

    const duplicate = await db.get<{ id: string }>(
      'SELECT id FROM child_edges WHERE parent_node_id = ? AND child_node_id = ?',
      [targetNode, movedNode],
    )
    if (duplicate && duplicate.id !== edgeId) {
      throw new CoreError(400, 'Node is already a child of that parent')
    }
    const otherPlacements = await db.all<{ id: string }>(
      'SELECT id FROM placements WHERE child_edge_id = ? AND id <> ?',
      [edgeId, placementId],
    )
    if (otherPlacements.length > 0) {
      await deletePlacementsExplicit(
        db,
        otherPlacements.map(r => r.id),
      )
    }
    const newRank = await resolveEdgeRank(db, targetNode, requestedRank, edgeId)
    await db.run(
      'UPDATE child_edges SET parent_node_id = ?, rank = ?, updated_at = ? WHERE id = ?',
      [targetNode, newRank, ts, edgeId],
    )
    await db.run(
      'UPDATE placements SET parent_placement_id = ?, node_id = ?, rank = ?, updated_at = ? ' +
        'WHERE id = ?',
      [parentPlacementId, movedNode, newRank, ts, placementId],
    )
    const occurrences = await db.all<{ id: string }>(
      'SELECT id FROM placements WHERE node_id = ? ORDER BY id',
      [targetNode],
    )
    for (const occurrence of occurrences) {
      if (occurrence.id === parentPlacementId) continue
      const newPid = newId()
      await db.run(
        'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, ' +
          "kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, 'edge', ?, 0, ?, ?)",
        [newPid, occurrence.id, movedNode, edgeId, newRank, ts, ts],
      )
      await materializeChildren(db, movedNode, newPid, ts)
    }
    await materializeChildren(db, movedNode, placementId, ts)
    return placementId
  }

  // Mirror/top-level placement without a logical child edge.
  if (target.kind === 'root') {
    const newRank = await resolvePlacementRank(db, ROOT_ID, requestedRank, [placementId])
    await db.run(
      "UPDATE placements SET parent_placement_id = ?, rank = ?, kind = 'mirror', " +
        'child_edge_id = NULL, updated_at = ? WHERE id = ?',
      [ROOT_ID, newRank, ts, placementId],
    )
    return placementId
  }

  const targetNode = target.node_id
  if (targetNode === null) {
    throw new CoreError(400, 'Invalid destination placement')
  }
  const currentParent = moving.parent_placement_id
    ? await db.get<{ node_id: string | null }>('SELECT node_id FROM placements WHERE id = ?', [
        moving.parent_placement_id,
      ])
    : undefined
  if (currentParent && currentParent.node_id === targetNode) {
    const newRank = await resolvePlacementRank(db, parentPlacementId, requestedRank, [placementId])
    await db.run(
      'UPDATE placements SET parent_placement_id = ?, rank = ?, updated_at = ? WHERE id = ?',
      [parentPlacementId, newRank, ts, placementId],
    )
    return placementId
  }

  const dupEdge = await db.get<{ '1': number }>(
    'SELECT 1 FROM child_edges WHERE parent_node_id = ? AND child_node_id = ?',
    [targetNode, moving.node_id],
  )
  if (dupEdge) {
    throw new CoreError(400, 'Node is already a child of that parent')
  }
  const edgeRank = await resolveEdgeRank(db, targetNode, requestedRank)
  const edgeId = newId()
  await db.run(
    'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?)',
    [edgeId, targetNode, moving.node_id, edgeRank, ts, ts],
  )
  await db.run(
    "UPDATE placements SET parent_placement_id = ?, child_edge_id = ?, kind = 'edge', " +
      'rank = ?, updated_at = ? WHERE id = ?',
    [parentPlacementId, edgeId, edgeRank, ts, placementId],
  )
  await materializeChildren(db, moving.node_id!, placementId, ts)
  const occurrences = await db.all<{ id: string }>(
    'SELECT id FROM placements WHERE node_id = ? ORDER BY id',
    [targetNode],
  )
  for (const occurrence of occurrences) {
    if (occurrence.id === parentPlacementId) continue
    const newPid = newId()
    await db.run(
      'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, ' +
        "kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, 'edge', ?, 0, ?, ?)",
      [newPid, occurrence.id, moving.node_id, edgeId, edgeRank, ts, ts],
    )
    await materializeChildren(db, moving.node_id!, newPid, ts)
  }
  return placementId
}

function cloneSafeFilename(raw: string | null | undefined): string {
  const normalized = (raw ?? '').replace(/\\/g, '/')
  const lastSlash = normalized.lastIndexOf('/')
  let name = (lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized).trim()
  name = name.replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
  name = name.slice(0, 180).trim()
  if (name === '' || name === '.' || name === '..') {
    return 'attachment.bin'
  }
  return name
}

export async function cloneNodeSubtree(
  db: SqliteDriver,
  rootNodeId: string,
  blobStore?: BlobStore,
): Promise<{
  rootClone: string
  nodeMap: Map<string, string>
  edgeMap: Map<string, string>
}> {
  const source = await db.get<NodeRow>('SELECT * FROM nodes WHERE id = ?', [rootNodeId])
  if (!source) {
    throw new CoreError(400, 'Unknown node')
  }
  const timestamp = nowIso()
  const nodeMap = new Map<string, string>()
  const edgeMap = new Map<string, string>()

  const cloneNode = async (oldId: string): Promise<string> => {
    const existing = nodeMap.get(oldId)
    if (existing) return existing
    const row = await db.get<NodeRow>('SELECT * FROM nodes WHERE id = ?', [oldId])
    if (!row) {
      throw new CoreError(400, 'Unknown node')
    }
    const clonedId = newId()
    await db.run(
      'INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, column_width, code_language, ' +
        'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        clonedId,
        row.text_json,
        row.note_json,
        row.completed_at,
        row.layout_mode,
        row.column_width,
        row.code_language ?? null,
        timestamp,
        timestamp,
      ],
    )
    nodeMap.set(oldId, clonedId)
    return clonedId
  }

  const rootClone = await cloneNode(rootNodeId)
  const stack: string[] = [rootNodeId]
  const processed = new Set<string>()
  while (stack.length > 0) {
    const oldId = stack.pop()!
    if (processed.has(oldId)) continue
    processed.add(oldId)
    const clonedParent = nodeMap.get(oldId)!
    const edges = await db.all<EdgeRow>(
      'SELECT * FROM child_edges WHERE parent_node_id = ? ORDER BY rank COLLATE BINARY, id',
      [oldId],
    )
    for (const edge of edges) {
      const childClone = await cloneNode(edge.child_node_id)
      const clonedEdgeId = newId()
      await db.run(
        'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?)',
        [clonedEdgeId, clonedParent, childClone, edge.rank, timestamp, timestamp],
      )
      edgeMap.set(edge.id, clonedEdgeId)
      if (!processed.has(edge.child_node_id)) {
        stack.push(edge.child_node_id)
      }
    }
  }

  // Clone attachments (metadata + blobs via BlobStore) for every cloned node in the subtree.
  const hasAttachmentsTable = await db.get<{ '1': number }>(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'attachments'",
  )
  if (hasAttachmentsTable) {
    for (const [oldId, clonedId] of nodeMap.entries()) {
      const attRows = await db.all<AttachmentRow>(
        'SELECT * FROM attachments WHERE node_id = ? ORDER BY created_at, id',
        [oldId],
      )
      for (const att of attRows) {
        const newAttId = newId()
        const safeName = cloneSafeFilename(att.filename)
        const newStorageName = `${newAttId}_${safeName}`
        if (blobStore) {
          const data = await blobStore.get(att.storage_name)
          if (data !== null) {
            await blobStore.put(newStorageName, data)
          }
        }
        await db.run(
          'INSERT INTO attachments(id, node_id, filename, mime_type, size_bytes, ' +
            'storage_name, display_width, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [
            newAttId,
            clonedId,
            att.filename,
            att.mime_type,
            att.size_bytes,
            newStorageName,
            att.display_width,
            timestamp,
          ],
        )
      }
    }
  }

  return { rootClone, nodeMap, edgeMap }
}

function remapReferenceMarks(
  document: Record<string, unknown>,
  nodeMap: ReadonlyMap<string, string>,
): boolean {
  let changed = false
  const marks = document.marks
  if (!Array.isArray(marks)) return false
  for (const mark of marks) {
    if (!isPlainObject(mark) || mark.kind !== 'reference') continue
    const target = mark.target
    if (typeof target === 'string') {
      const replacement = nodeMap.get(target)
      if (replacement !== undefined && replacement !== target) {
        mark.target = replacement
        changed = true
      }
    }
  }
  return changed
}

async function remapNodeReferences(
  db: SqliteDriver,
  nodeMap: ReadonlyMap<string, string>,
  timestamp: string,
): Promise<void> {
  for (const clonedId of nodeMap.values()) {
    const row = await db.get<{ text_json: string; note_json: string }>(
      'SELECT text_json, note_json FROM nodes WHERE id = ?',
      [clonedId],
    )
    if (!row) continue
    for (const column of ['text_json', 'note_json'] as const) {
      let document: unknown
      try {
        document = JSON.parse(row[column])
      } catch {
        continue
      }
      if (!isPlainObject(document) || !remapReferenceMarks(document, nodeMap)) {
        continue
      }
      const payload = canonicalJson(document)
      await db.run(`UPDATE nodes SET ${column} = ?, updated_at = ? WHERE id = ?`, [
        payload,
        timestamp,
        clonedId,
      ])
    }
  }
}

async function remapDetachedSubtree(
  db: SqliteDriver,
  rootPlacementId: string,
  nodeMap: ReadonlyMap<string, string>,
  edgeMap: ReadonlyMap<string, string>,
  timestamp: string,
): Promise<void> {
  const stack: string[] = [rootPlacementId]
  const seen = new Set<string>()
  while (stack.length > 0) {
    const placementId = stack.pop()!
    if (seen.has(placementId)) continue
    seen.add(placementId)
    const children = await db.all<{
      id: string
      node_id: string | null
      child_edge_id: string | null
      kind: 'root' | 'edge' | 'mirror'
    }>(
      'SELECT id, node_id, child_edge_id, kind FROM placements WHERE parent_placement_id = ?',
      [placementId],
    )
    for (const child of children) {
      if (child.kind === 'edge') {
        const oldEdgeId = child.child_edge_id
        if (oldEdgeId && edgeMap.has(oldEdgeId)) {
          const newEdgeId = edgeMap.get(oldEdgeId)!
          const edgeRow = await db.get<{ child_node_id: string }>(
            'SELECT child_node_id FROM child_edges WHERE id = ?',
            [newEdgeId],
          )
          if (edgeRow) {
            await db.run(
              'UPDATE placements SET child_edge_id = ?, node_id = ?, updated_at = ? WHERE id = ?',
              [newEdgeId, edgeRow.child_node_id, timestamp, child.id],
            )
          }
        }
      } else if (child.node_id && nodeMap.has(child.node_id)) {
        await db.run('UPDATE placements SET node_id = ?, updated_at = ? WHERE id = ?', [
          nodeMap.get(child.node_id)!,
          timestamp,
          child.id,
        ])
      }
      stack.push(child.id)
    }
  }
}

export async function detachPlacement(
  db: SqliteDriver,
  placementId: string,
  opts?: { changedNodes?: Set<string>; blobStore?: BlobStore },
): Promise<string> {
  const row = await getPlacement(db, placementId)
  if (placementId === ROOT_ID || row.kind === 'root') {
    throw new CoreError(400, 'Cannot detach root placement')
  }
  const oldNodeId = row.node_id
  if (!oldNodeId) {
    throw new CoreError(400, 'Placement has no node')
  }
  const { rootClone, nodeMap, edgeMap } = await cloneNodeSubtree(db, oldNodeId, opts?.blobStore)
  const timestamp = nowIso()
  await remapNodeReferences(db, nodeMap, timestamp)

  if (row.kind === 'mirror' || row.kind === 'edge') {
    if (row.kind === 'edge' && !row.child_edge_id) {
      throw new CoreError(400, 'Cannot detach this placement')
    }
    await db.run(
      "UPDATE placements SET node_id = ?, kind = 'mirror', child_edge_id = NULL, " +
        'updated_at = ? WHERE id = ?',
      [rootClone, timestamp, placementId],
    )
    await remapDetachedSubtree(db, placementId, nodeMap, edgeMap, timestamp)
  } else {
    throw new CoreError(400, 'Cannot detach this placement')
  }

  const candidateNodes = new Set<string>(nodeMap.keys())
  const candidateEdges = new Set<string>(edgeMap.keys())
  if (row.child_edge_id) {
    candidateEdges.add(row.child_edge_id)
  }
  await cleanupUnreachable(db, { candidateNodes, candidateEdges })
  if (opts?.changedNodes) {
    for (const clonedId of nodeMap.values()) {
      opts.changedNodes.add(clonedId)
    }
  }
  return placementId
}

async function copyDescendantCollapsedStates(
  db: SqliteDriver,
  sourceRootPlacementId: string,
  clonedRootPlacementId: string,
  edgeMap: ReadonlyMap<string, string>,
  timestamp: string,
): Promise<void> {
  if (edgeMap.size === 0) return
  const collapsedNewEdges = new Set<string>()
  const stack: string[] = [sourceRootPlacementId]
  const seen = new Set<string>()
  while (stack.length > 0) {
    const pid = stack.pop()!
    if (seen.has(pid)) continue
    seen.add(pid)
    const children = await db.all<{
      id: string
      child_edge_id: string | null
      is_collapsed: number
    }>(
      'SELECT id, child_edge_id, is_collapsed FROM placements WHERE parent_placement_id = ?',
      [pid],
    )
    for (const child of children) {
      if (child.is_collapsed && child.child_edge_id && edgeMap.has(child.child_edge_id)) {
        collapsedNewEdges.add(edgeMap.get(child.child_edge_id)!)
      }
      stack.push(child.id)
    }
  }
  if (collapsedNewEdges.size === 0) return

  const stack2: string[] = [clonedRootPlacementId]
  seen.clear()
  while (stack2.length > 0) {
    const pid = stack2.pop()!
    if (seen.has(pid)) continue
    seen.add(pid)
    const children = await db.all<{ id: string; child_edge_id: string | null }>(
      'SELECT id, child_edge_id FROM placements WHERE parent_placement_id = ?',
      [pid],
    )
    for (const child of children) {
      if (child.child_edge_id && collapsedNewEdges.has(child.child_edge_id)) {
        await db.run('UPDATE placements SET is_collapsed = 1, updated_at = ? WHERE id = ?', [
          timestamp,
          child.id,
        ])
      }
      stack2.push(child.id)
    }
  }
}

async function assignMonotonicRanks(
  db: SqliteDriver,
  parentPlacementId: string,
  parentNodeId: string | null,
  orderedChildren: ReadonlyArray<{ id: string; child_edge_id: string | null }>,
  timestamp: string,
): Promise<void> {
  const count = orderedChildren.length
  if (count === 0) return

  const reservedRanks = new Set<string>()
  if (parentNodeId !== null) {
    const rows = await db.all<{ rank: string }>(
      'SELECT child.rank FROM placements child ' +
        'JOIN placements parent ON parent.id = child.parent_placement_id ' +
        'WHERE parent.node_id = ? AND parent.id <> ? AND child.child_edge_id IS NULL',
      [parentNodeId, parentPlacementId],
    )
    for (const row of rows) {
      reservedRanks.add(row.rank)
    }
  }

  let candidateRanks = Array.from({ length: count }, (_, i) => sequenceRank(i, count))
  if (reservedRanks.size > 0 && candidateRanks.some(r => reservedRanks.has(r))) {
    let maxReserved = ''
    for (const r of reservedRanks) {
      if (r > maxReserved) maxReserved = r
    }
    const prefix = `${maxReserved}z`
    candidateRanks = candidateRanks.map(r => prefix + r)
  }

  const edgeIds = orderedChildren
    .map(r => r.child_edge_id)
    .filter((id): id is string => Boolean(id))
  const placementIdSet = new Set<string>(orderedChildren.map(r => r.id))
  if (edgeIds.length > 0) {
    for (const chunk of chunks(edgeIds)) {
      const placeholders = chunk.map(() => '?').join(',')
      const rows = await db.all<{ id: string }>(
        `SELECT id FROM placements WHERE child_edge_id IN (${placeholders})`,
        chunk,
      )
      for (const row of rows) {
        placementIdSet.add(row.id)
      }
    }
  }

  // Phase 1: park ranks to avoid UNIQUE collisions while reordering.
  for (const eid of edgeIds) {
    await db.run('UPDATE child_edges SET rank = ? WHERE id = ?', [`__tmp_s_${eid}`, eid])
  }
  for (const pid of placementIdSet) {
    await db.run('UPDATE placements SET rank = ? WHERE id = ?', [`__tmp_s_${pid}`, pid])
  }

  // Phase 2: assign clean monotonic ranks.
  for (let i = 0; i < orderedChildren.length; i += 1) {
    const row = orderedChildren[i]
    const newRank = candidateRanks[i]
    if (row.child_edge_id) {
      await db.run('UPDATE child_edges SET rank = ?, updated_at = ? WHERE id = ?', [
        newRank,
        timestamp,
        row.child_edge_id,
      ])
      await db.run('UPDATE placements SET rank = ?, updated_at = ? WHERE child_edge_id = ?', [
        newRank,
        timestamp,
        row.child_edge_id,
      ])
    } else {
      await db.run('UPDATE placements SET rank = ?, updated_at = ? WHERE id = ?', [
        newRank,
        timestamp,
        row.id,
      ])
    }
  }
}

async function rankAfterPlacement(
  db: SqliteDriver,
  parentPlacementId: string,
  afterPlacementId: string | null,
  timestamp: string,
): Promise<string> {
  const parent = await getPlacement(db, parentPlacementId)
  const siblings = await db.all<{ id: string; child_edge_id: string | null; rank: string }>(
    'SELECT id, child_edge_id, rank FROM placements WHERE parent_placement_id = ? ' +
      'ORDER BY rank COLLATE BINARY, id',
    [parentPlacementId],
  )
  if (afterPlacementId === null) {
    const before = siblings.length > 0 ? siblings[siblings.length - 1].rank : null
    return rankBetween(before, null) ?? 'a'
  }
  const idx = siblings.findIndex(row => row.id === afterPlacementId)
  if (idx === -1) {
    const before = siblings.length > 0 ? siblings[siblings.length - 1].rank : null
    return rankBetween(before, null) ?? 'a'
  }

  let before = siblings[idx].rank
  let after = idx + 1 < siblings.length ? siblings[idx + 1].rank : null
  let candidate = rankBetween(before, after)
  if (candidate !== null) {
    const usedOther = new Set<string>()
    if (parent.node_id !== null) {
      const rows = await db.all<{ rank: string }>(
        'SELECT child.rank FROM placements child ' +
          'JOIN placements p ON p.id = child.parent_placement_id ' +
          'WHERE p.node_id = ?',
        [parent.node_id],
      )
      for (const row of rows) {
        usedOther.add(row.rank)
      }
    }
    if (!usedOther.has(candidate)) {
      return candidate
    }
  }

  await assignMonotonicRanks(db, parentPlacementId, parent.node_id, siblings, timestamp)
  const refreshed = await db.all<{ id: string; rank: string }>(
    'SELECT id, rank FROM placements WHERE parent_placement_id = ? ' +
      'ORDER BY rank COLLATE BINARY, id',
    [parentPlacementId],
  )
  const refreshedIdx = refreshed.findIndex(row => row.id === afterPlacementId)
  before = refreshed[refreshedIdx].rank
  after = refreshedIdx + 1 < refreshed.length ? refreshed[refreshedIdx + 1].rank : null
  candidate = rankBetween(before, after)
  return candidate !== null ? candidate : rankAbove(before)
}

export async function duplicatePlacement(
  db: SqliteDriver,
  placementId: string,
  opts?: {
    parentPlacementId?: string | null
    rank?: string | null
    changedNodes?: Set<string>
    blobStore?: BlobStore
  },
): Promise<string> {
  const source = await getPlacement(db, placementId)
  if (placementId === ROOT_ID || source.kind === 'root' || !source.node_id) {
    throw new CoreError(400, 'Cannot duplicate root placement')
  }
  const targetParentId =
    opts?.parentPlacementId !== undefined && opts.parentPlacementId !== null
      ? opts.parentPlacementId
      : source.parent_placement_id
  if (!targetParentId) {
    throw new CoreError(400, 'Invalid parent placement')
  }
  await getPlacement(db, targetParentId)
  const timestamp = nowIso()

  let requestedRank: string
  if (opts?.rank !== undefined && opts.rank !== null) {
    requestedRank = validateRank(opts.rank)
  } else if (targetParentId === source.parent_placement_id) {
    requestedRank = await rankAfterPlacement(db, targetParentId, placementId, timestamp)
  } else {
    requestedRank = await rankAfterPlacement(db, targetParentId, null, timestamp)
  }

  const { rootClone, nodeMap, edgeMap } = await cloneNodeSubtree(
    db,
    source.node_id,
    opts?.blobStore,
  )
  await remapNodeReferences(db, nodeMap, timestamp)
  const newPlacementId = await createNodeOccurrence(db, rootClone, targetParentId, requestedRank, {
    collapsed: Boolean(source.is_collapsed),
  })
  await copyDescendantCollapsedStates(db, placementId, newPlacementId, edgeMap, timestamp)
  if (opts?.changedNodes) {
    for (const clonedId of nodeMap.values()) {
      opts.changedNodes.add(clonedId)
    }
  }
  return newPlacementId
}

// ---------------------------------------------------------------------------
// Template instantiation helpers
// ---------------------------------------------------------------------------

function applyTextSplice(
  document: RichText,
  uStart: number,
  uEnd: number,
  replacement: string,
  extraMarks?: Mark[],
): RichText {
  const text = document.text
  const repLen = replacement.length
  const delta = repLen - (uEnd - uStart)
  const newText = text.slice(0, uStart) + replacement + text.slice(uEnd)

  const newMarks: Mark[] = []
  for (const mark of document.marks) {
    const ms = mark.start
    const me = mark.end
    const isAtomic = ATOMIC_MARK_KINDS.has(mark.kind)
    if (me <= uStart) {
      newMarks.push({ ...mark })
    } else if (ms >= uEnd) {
      newMarks.push({ ...mark, start: ms + delta, end: me + delta })
    } else if (ms >= uStart && me <= uEnd) {
      if (!isAtomic && repLen > 0) {
        newMarks.push({ ...mark, start: uStart, end: uStart + repLen })
      }
    } else if (ms <= uStart && me >= uEnd) {
      if (!isAtomic) {
        const newEnd = me + delta
        if (newEnd > ms) {
          newMarks.push({ ...mark, start: ms, end: newEnd })
        }
      }
    } else if (ms < uStart && uStart < me && me < uEnd) {
      if (!isAtomic && uStart > ms) {
        newMarks.push({ ...mark, start: ms, end: uStart })
      }
    } else if (uStart < ms && ms < uEnd && uEnd < me) {
      if (!isAtomic) {
        const newStart = uStart + repLen
        const newEnd = me + delta
        if (newEnd > newStart) {
          newMarks.push({ ...mark, start: newStart, end: newEnd })
        }
      }
    }
  }

  if (extraMarks && extraMarks.length > 0) {
    newMarks.push(...extraMarks)
  }
  return { text: newText, marks: newMarks }
}

function stripTemplateTag(document: RichText): RichText {
  let doc: RichText = { text: document.text, marks: document.marks.map(m => ({ ...m })) }
  const re = new RegExp(TEMPLATE_TAG_RE.source, TEMPLATE_TAG_RE.flags)
  const matches: Array<{ start: number; end: number }> = []
  let m: RegExpExecArray | null
  while ((m = re.exec(doc.text)) !== null) {
    matches.push({ start: m.index, end: m.index + m[0].length })
  }
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const text = doc.text
    let s = matches[i].start
    let e = matches[i].end
    if (s > 0 && text[s - 1] === ' ' && e < text.length && text[e] === ' ') {
      s -= 1
    } else if (s > 0 && text[s - 1] === ' ') {
      while (s > 0 && text[s - 1] === ' ') s -= 1
    } else if (e < text.length && text[e] === ' ') {
      while (e < text.length && text[e] === ' ') e += 1
    }
    doc = applyTextSplice(doc, s, e, '')
  }

  let lead = 0
  while (lead < doc.text.length && doc.text[lead] === ' ') lead += 1
  if (lead > 0) {
    doc = applyTextSplice(doc, 0, lead, '')
  }
  let trail = 0
  while (trail < doc.text.length && doc.text[doc.text.length - 1 - trail] === ' ') trail += 1
  if (trail > 0) {
    doc = applyTextSplice(doc, doc.text.length - trail, doc.text.length, '')
  }
  return doc
}

function sanitizeMention(userName: string): string {
  const cleaned = userName.trim().replace(/^@+/, '')
  if (!cleaned) return ''
  const parts: string[] = []
  let prevSep = false
  for (const ch of cleaned) {
    if (UNICODE_ALNUM_RE.test(ch) || ch === '_' || ch === '-') {
      parts.push(ch)
      prevSep = false
    } else if (/\s/.test(ch) && !prevSep && parts.length > 0) {
      parts.push('_')
      prevSep = true
    }
  }
  const handle = parts.join('').replace(/^[_-]+|[_-]+$/g, '')
  return handle ? `@${handle}` : ''
}

function deriveInitials(userName: string): string {
  const words = userName.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return ''
  const letters: string[] = []
  for (const word of words) {
    for (const ch of word) {
      if (UNICODE_ALNUM_RE.test(ch)) {
        letters.push(ch.toUpperCase())
        break
      }
    }
  }
  return letters.join('')
}

function expandTemplateVariables(
  document: RichText,
  variables: Readonly<Record<string, string>>,
  isoDate: string,
): RichText {
  let doc: RichText = { text: document.text, marks: document.marks.map(m => ({ ...m })) }
  const re = new RegExp(TEMPLATE_VAR_RE.source, TEMPLATE_VAR_RE.flags)
  const matches: Array<{ start: number; end: number; key: string }> = []
  let m: RegExpExecArray | null
  while ((m = re.exec(doc.text)) !== null) {
    matches.push({ start: m.index, end: m.index + m[0].length, key: m[1].toLowerCase() })
  }
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const { start, end, key } = matches[i]
    if (!Object.prototype.hasOwnProperty.call(variables, key)) continue
    const replacement = variables[key]
    let extraMarks: Mark[] | undefined
    if (key === 'today' && replacement) {
      extraMarks = [
        { kind: 'date', start, end: start + replacement.length, date: isoDate },
      ]
    }
    doc = applyTextSplice(doc, start, end, replacement, extraMarks)
  }
  return doc
}

async function loadRawSettings(db: SqliteDriver): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {
    theme: 'light',
    font: 'sans',
    density: 'default',
  }
  const rows = await db.all<{ key: string; value_json: string }>(
    'SELECT key, value_json FROM settings ORDER BY key',
  )
  for (const row of rows) {
    try {
      result[row.key] = JSON.parse(row.value_json)
    } catch {
      // Ignore malformed setting rows.
    }
  }
  return result
}

export async function instantiateTemplate(
  db: SqliteDriver,
  templateNodeId: string,
  parentPlacementId: string,
  rank: string,
  opts?: {
    localDate?: unknown
    localTime?: unknown
    settings?: Record<string, unknown>
    changedNodes?: Set<string>
    blobStore?: BlobStore
  },
): Promise<string> {
  validateRank(rank)
  await getPlacement(db, parentPlacementId)
  const utcNow = new Date()

  let isoDate: string
  if (opts?.localDate !== undefined && opts.localDate !== null && opts.localDate !== '') {
    if (typeof opts.localDate !== 'string' || !isValidIsoDate(opts.localDate.trim())) {
      throw new CoreError(400, 'Invalid localDate; expected YYYY-MM-DD')
    }
    isoDate = opts.localDate.trim()
  } else {
    isoDate = utcNow.toISOString().slice(0, 10)
  }

  let timeStr: string
  if (opts?.localTime !== undefined && opts.localTime !== null && opts.localTime !== '') {
    if (typeof opts.localTime !== 'string') {
      throw new CoreError(400, 'Invalid localTime')
    }
    timeStr = opts.localTime.trim()
  } else {
    timeStr = `${pad2(utcNow.getUTCHours())}:${pad2(utcNow.getUTCMinutes())}`
  }

  const cfg = opts?.settings ?? (await loadRawSettings(db))
  const userName = String(cfg.userName ?? '').trim()
  const userEmail = String(cfg.userEmail ?? '').trim()
  const userMention = sanitizeMention(userName)
  const rawInitials = String(cfg.userInitials ?? '').trim()
  const userInitials = rawInitials || deriveInitials(userName)

  const variables: Record<string, string> = {
    today: isoDate,
    now: timeStr,
    user_name: userName,
    user_email: userEmail,
    user_mention: userMention,
    user_initials: userInitials,
  }

  const { rootClone, nodeMap } = await cloneNodeSubtree(db, templateNodeId, opts?.blobStore)
  const timestamp = nowIso()
  await remapNodeReferences(db, nodeMap, timestamp)

  for (const clonedId of nodeMap.values()) {
    const row = await db.get<{ text_json: string; note_json: string }>(
      'SELECT text_json, note_json FROM nodes WHERE id = ?',
      [clonedId],
    )
    if (!row) continue
    let textDoc: RichText
    let noteDoc: RichText
    try {
      textDoc = parseRichText(JSON.parse(row.text_json))
      noteDoc = parseRichText(JSON.parse(row.note_json))
    } catch {
      continue
    }
    let updatedText = textDoc
    if (clonedId === rootClone) {
      updatedText = stripTemplateTag(updatedText)
    }
    updatedText = expandTemplateVariables(updatedText, variables, isoDate)
    const updatedNote = expandTemplateVariables(noteDoc, variables, isoDate)
    const origTextSer = serializeRichText(textDoc)
    const origNoteSer = serializeRichText(noteDoc)
    const newTextSer = serializeRichText(updatedText)
    const newNoteSer = serializeRichText(updatedNote)
    if (newTextSer !== origTextSer || newNoteSer !== origNoteSer) {
      await db.run('UPDATE nodes SET text_json = ?, note_json = ?, updated_at = ? WHERE id = ?', [
        newTextSer,
        newNoteSer,
        timestamp,
        clonedId,
      ])
    }
  }

  const newPlacementId = await createNodeOccurrence(db, rootClone, parentPlacementId, rank, {
    collapsed: false,
  })
  if (opts?.changedNodes) {
    for (const clonedId of nodeMap.values()) {
      opts.changedNodes.add(clonedId)
    }
  }
  return newPlacementId
}

// ---------------------------------------------------------------------------
// Sorting children
// ---------------------------------------------------------------------------

function nodeTitleKey(row: SortChildRow): string {
  try {
    const raw = JSON.parse(row.text_json) as unknown
    if (isPlainObject(raw) && typeof raw.text === 'string') {
      return raw.text.toLowerCase()
    }
  } catch {
    // Ignore malformed JSON.
  }
  return ''
}

function nodeEarliestDate(row: SortChildRow): string | null {
  let earliest: string | null = null
  for (const rawJson of [row.text_json, row.note_json]) {
    let raw: unknown
    try {
      raw = JSON.parse(rawJson)
    } catch {
      continue
    }
    if (!isPlainObject(raw) || !Array.isArray(raw.marks)) continue
    for (const mark of raw.marks) {
      if (isPlainObject(mark) && mark.kind === 'date' && typeof mark.date === 'string' && mark.date) {
        if (earliest === null || mark.date < earliest) {
          earliest = mark.date
        }
      }
    }
  }
  return earliest
}

export async function sortChildren(
  db: SqliteDriver,
  parentPlacementId: string,
  sortBy: string,
): Promise<void> {
  if (typeof sortBy !== 'string' || !SORT_MODES.has(sortBy)) {
    throw new CoreError(400, 'Invalid sortBy')
  }
  const parent = await getPlacement(db, parentPlacementId)
  const children = await db.all<SortChildRow>(
    'SELECT p.id, p.node_id, p.child_edge_id, p.kind, p.rank, ' +
      'n.text_json, n.note_json, n.completed_at, n.created_at, n.updated_at ' +
      'FROM placements p JOIN nodes n ON n.id = p.node_id ' +
      'WHERE p.parent_placement_id = ? ' +
      'ORDER BY p.rank COLLATE BINARY, p.id',
    [parentPlacementId],
  )
  if (children.length < 2) return

  const ordered = [...children]
  if (sortBy === 'az') {
    ordered.sort((a, b) => {
      const ka = nodeTitleKey(a)
      const kb = nodeTitleKey(b)
      return ka < kb ? -1 : ka > kb ? 1 : 0
    })
  } else if (sortBy === 'za') {
    ordered.sort((a, b) => {
      const ka = nodeTitleKey(a)
      const kb = nodeTitleKey(b)
      return ka < kb ? 1 : ka > kb ? -1 : 0
    })
  } else if (sortBy === 'date') {
    ordered.sort((a, b) => {
      const da = nodeEarliestDate(a)
      const dbDate = nodeEarliestDate(b)
      const ga = da !== null ? 0 : 1
      const gb = dbDate !== null ? 0 : 1
      if (ga !== gb) return ga - gb
      const sa = da ?? ''
      const sb = dbDate ?? ''
      return sa < sb ? -1 : sa > sb ? 1 : 0
    })
  } else if (sortBy === 'incomplete') {
    ordered.sort((a, b) => {
      const ka = a.completed_at === null ? 0 : 1
      const kb = b.completed_at === null ? 0 : 1
      return ka - kb
    })
  } else if (sortBy === 'created') {
    ordered.sort((a, b) => {
      const ka = a.created_at || ''
      const kb = b.created_at || ''
      return ka < kb ? 1 : ka > kb ? -1 : 0
    })
  } else if (sortBy === 'updated') {
    ordered.sort((a, b) => {
      const ka = a.updated_at || ''
      const kb = b.updated_at || ''
      return ka < kb ? 1 : ka > kb ? -1 : 0
    })
  }

  let same = true
  for (let i = 0; i < ordered.length; i += 1) {
    if (ordered[i].id !== children[i].id) {
      same = false
      break
    }
  }
  if (same) return

  await assignMonotonicRanks(db, parentPlacementId, parent.node_id, ordered, nowIso())
}

// ---------------------------------------------------------------------------
// Explicit bottom-up deletions & unreachable cleanup
// ---------------------------------------------------------------------------

async function deletePlacementsExplicit(
  db: SqliteDriver,
  rootPlacementIds: Iterable<string>,
): Promise<{ touchedNodes: Set<string>; touchedEdges: Set<string> }> {
  const seeds = [...new Set(rootPlacementIds)].filter(pid => pid && pid !== ROOT_ID)
  if (seeds.length === 0) {
    return { touchedNodes: new Set(), touchedEdges: new Set() }
  }
  const byDepth = new Map<number, string[]>()
  const seen = new Set<string>()
  let frontier: string[] = []
  const touchedNodes = new Set<string>()
  const touchedEdges = new Set<string>()

  for (const chunk of chunks(seeds)) {
    const placeholders = chunk.map(() => '?').join(',')
    const rows = await db.all<{
      id: string
      node_id: string | null
      child_edge_id: string | null
    }>(`SELECT id, node_id, child_edge_id FROM placements WHERE id IN (${placeholders})`, chunk)
    for (const row of rows) {
      if (row.id === ROOT_ID || seen.has(row.id)) continue
      seen.add(row.id)
      frontier.push(row.id)
      if (row.node_id) touchedNodes.add(row.node_id)
      if (row.child_edge_id) touchedEdges.add(row.child_edge_id)
    }
  }

  let depth = 0
  while (frontier.length > 0) {
    byDepth.set(depth, frontier)
    const nextFrontier: string[] = []
    for (const chunk of chunks(frontier)) {
      const placeholders = chunk.map(() => '?').join(',')
      const rows = await db.all<{
        id: string
        node_id: string | null
        child_edge_id: string | null
      }>(
        `SELECT id, node_id, child_edge_id FROM placements WHERE parent_placement_id IN (${placeholders})`,
        chunk,
      )
      for (const row of rows) {
        if (row.id === ROOT_ID || seen.has(row.id)) continue
        seen.add(row.id)
        nextFrontier.push(row.id)
        if (row.node_id) touchedNodes.add(row.node_id)
        if (row.child_edge_id) touchedEdges.add(row.child_edge_id)
      }
    }
    frontier = nextFrontier
    depth += 1
  }

  const hasStarredTable = Boolean(
    await db.get<{ '1': number }>(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'starred_items'",
    ),
  )

  const levels = [...byDepth.keys()].sort((a, b) => b - a)
  for (const level of levels) {
    const levelIds = byDepth.get(level)!
    for (const chunk of chunks(levelIds)) {
      const placeholders = chunk.map(() => '?').join(',')
      if (hasStarredTable) {
        await db.run(`DELETE FROM starred_items WHERE placement_id IN (${placeholders})`, chunk)
      }
      await db.run(`DELETE FROM placements WHERE id IN (${placeholders})`, chunk)
    }
  }

  return { touchedNodes, touchedEdges }
}

async function deleteEdgesExplicit(
  db: SqliteDriver,
  edgeIds: Iterable<string>,
): Promise<Set<string>> {
  const unique = [...new Set(edgeIds)].filter(Boolean)
  if (unique.length === 0) return new Set()
  const touchedNodes = new Set<string>()
  const placementIds: string[] = []

  for (const chunk of chunks(unique)) {
    const placeholders = chunk.map(() => '?').join(',')
    const edgeRows = await db.all<{ parent_node_id: string; child_node_id: string }>(
      `SELECT parent_node_id, child_node_id FROM child_edges WHERE id IN (${placeholders})`,
      chunk,
    )
    for (const row of edgeRows) {
      touchedNodes.add(row.parent_node_id)
      touchedNodes.add(row.child_node_id)
    }
    const pRows = await db.all<{ id: string }>(
      `SELECT id FROM placements WHERE child_edge_id IN (${placeholders})`,
      chunk,
    )
    for (const row of pRows) {
      placementIds.push(row.id)
    }
  }

  if (placementIds.length > 0) {
    const { touchedNodes: moreNodes } = await deletePlacementsExplicit(db, placementIds)
    for (const nid of moreNodes) touchedNodes.add(nid)
  }

  for (const chunk of chunks(unique)) {
    const placeholders = chunk.map(() => '?').join(',')
    await db.run(`DELETE FROM child_edges WHERE id IN (${placeholders})`, chunk)
  }

  return touchedNodes
}

async function deleteNodesExplicit(db: SqliteDriver, nodeIds: Iterable<string>): Promise<void> {
  const unique = [...new Set(nodeIds)].filter(Boolean)
  if (unique.length === 0) return
  const placementIds: string[] = []
  const edgeIds: string[] = []

  for (const chunk of chunks(unique)) {
    const placeholders = chunk.map(() => '?').join(',')
    const pRows = await db.all<{ id: string }>(
      `SELECT id FROM placements WHERE node_id IN (${placeholders})`,
      chunk,
    )
    for (const row of pRows) placementIds.push(row.id)

    const eRows = await db.all<{ id: string }>(
      `SELECT id FROM child_edges WHERE parent_node_id IN (${placeholders}) ` +
        `OR child_node_id IN (${placeholders})`,
      [...chunk, ...chunk],
    )
    for (const row of eRows) edgeIds.push(row.id)
  }

  if (placementIds.length > 0) {
    await deletePlacementsExplicit(db, placementIds)
  }
  if (edgeIds.length > 0) {
    await deleteEdgesExplicit(db, edgeIds)
  }

  const hasAttachmentsTable = Boolean(
    await db.get<{ '1': number }>(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'attachments'",
    ),
  )

  for (const chunk of chunks(unique)) {
    const placeholders = chunk.map(() => '?').join(',')
    if (hasAttachmentsTable) {
      await db.run(`DELETE FROM attachments WHERE node_id IN (${placeholders})`, chunk)
    }
    await db.run(
      `DELETE FROM backlinks WHERE source_node_id IN (${placeholders}) ` +
        `OR target_node_id IN (${placeholders})`,
      [...chunk, ...chunk],
    )
    await db.run(`DELETE FROM nodes WHERE id IN (${placeholders})`, chunk)
  }
}

export async function cleanupUnreachable(
  db: SqliteDriver,
  opts?: { candidateNodes?: Set<string>; candidateEdges?: Set<string> },
): Promise<void> {
  if (!opts?.candidateNodes && !opts?.candidateEdges) {
    const orphanEdgeRows = await db.all<{ id: string }>(
      'SELECT id FROM child_edges WHERE id NOT IN ' +
        '(SELECT child_edge_id FROM placements WHERE child_edge_id IS NOT NULL) ' +
        'OR parent_node_id NOT IN ' +
        '(SELECT DISTINCT node_id FROM placements WHERE node_id IS NOT NULL)',
    )
    if (orphanEdgeRows.length > 0) {
      await deleteEdgesExplicit(
        db,
        orphanEdgeRows.map(r => r.id),
      )
    }
    for (;;) {
      const rows = await db.all<{ id: string }>(
        'SELECT id FROM nodes n WHERE NOT EXISTS ' +
          '(SELECT 1 FROM placements p WHERE p.node_id = n.id) ' +
          'AND NOT EXISTS (SELECT 1 FROM child_edges e WHERE e.parent_node_id = n.id ' +
          'OR e.child_node_id = n.id)',
      )
      if (rows.length === 0) break
      await deleteNodesExplicit(
        db,
        rows.map(r => r.id),
      )
    }
    return
  }

  const nodesToCheck = new Set<string>(opts.candidateNodes ?? [])
  const edgesToCheck = new Set<string>(opts.candidateEdges ?? [])

  for (;;) {
    let progressed = false
    if (nodesToCheck.size > 0) {
      for (const chunk of chunks([...nodesToCheck])) {
        const placeholders = chunk.map(() => '?').join(',')
        const rows = await db.all<{ id: string }>(
          `SELECT id FROM child_edges WHERE parent_node_id IN (${placeholders}) ` +
            `OR child_node_id IN (${placeholders})`,
          [...chunk, ...chunk],
        )
        for (const row of rows) {
          edgesToCheck.add(row.id)
        }
      }
    }
    if (edgesToCheck.size > 0) {
      const orphanEdges: string[] = []
      for (const chunk of chunks([...edgesToCheck])) {
        const placeholders = chunk.map(() => '?').join(',')
        const rows = await db.all<{ id: string }>(
          `SELECT e.id FROM child_edges e WHERE e.id IN (${placeholders}) ` +
            'AND (NOT EXISTS (SELECT 1 FROM placements p WHERE p.child_edge_id = e.id) ' +
            'OR NOT EXISTS (SELECT 1 FROM placements p WHERE p.node_id = e.parent_node_id))',
          chunk,
        )
        for (const row of rows) {
          orphanEdges.push(row.id)
        }
      }
      edgesToCheck.clear()
      if (orphanEdges.length > 0) {
        const touchedNodes = await deleteEdgesExplicit(db, orphanEdges)
        for (const nid of touchedNodes) nodesToCheck.add(nid)
        progressed = true
      }
    }
    if (nodesToCheck.size > 0) {
      const orphanNodes: string[] = []
      for (const chunk of chunks([...nodesToCheck])) {
        const placeholders = chunk.map(() => '?').join(',')
        const rows = await db.all<{ id: string }>(
          `SELECT n.id FROM nodes n WHERE n.id IN (${placeholders}) ` +
            'AND NOT EXISTS (SELECT 1 FROM placements p WHERE p.node_id = n.id) ' +
            'AND NOT EXISTS (SELECT 1 FROM child_edges e WHERE e.parent_node_id = n.id ' +
            'OR e.child_node_id = n.id)',
          chunk,
        )
        for (const row of rows) {
          orphanNodes.push(row.id)
        }
      }
      if (orphanNodes.length > 0) {
        await deleteNodesExplicit(db, orphanNodes)
        for (const nid of orphanNodes) nodesToCheck.delete(nid)
        progressed = true
      }
    }
    if (!progressed) break
  }
}

export async function deletePlacement(
  db: SqliteDriver,
  placementId: string,
  mode: unknown = 'location',
): Promise<void> {
  const effectiveMode = mode === null || mode === undefined ? 'location' : mode
  if (effectiveMode !== 'location' && effectiveMode !== 'allMirrors') {
    throw new CoreError(400, 'Invalid delete mode')
  }
  const row = await getPlacement(db, placementId)
  if (placementId === ROOT_ID || row.kind === 'root') {
    throw new CoreError(400, 'Cannot delete root placement')
  }
  if (effectiveMode === 'allMirrors') {
    const nodeId = row.node_id
    if (!nodeId) {
      throw new CoreError(400, 'Placement has no node')
    }
    const closure = await logicalDescendants(db, nodeId)
    closure.add(nodeId)
    await deleteNodesExplicit(db, closure)
    await cleanupUnreachable(db, { candidateNodes: closure })
    return
  }
  const { touchedNodes, touchedEdges } = await deletePlacementsExplicit(db, [placementId])
  await cleanupUnreachable(db, { candidateNodes: touchedNodes, candidateEdges: touchedEdges })
}

export async function setCollapsed(
  db: SqliteDriver,
  placementId: string,
  value: unknown,
): Promise<void> {
  await getPlacement(db, placementId)
  await db.run('UPDATE placements SET is_collapsed = ?, updated_at = ? WHERE id = ?', [
    value ? 1 : 0,
    nowIso(),
    placementId,
  ])
}

// ---------------------------------------------------------------------------
// Global atomic renameTag
// ---------------------------------------------------------------------------

function replaceTagInDocument(
  document: unknown,
  fromNorm: string,
  toClean: string,
  toKind: 'tag' | 'mention',
  toValue: string,
): { doc: RichText; changed: boolean } {
  const parsed = parseRichText(document)
  const text = parsed.text
  const tokens = extractTokens(text).tokens
  const matches = tokens.filter(tok => tok.raw.toLowerCase() === fromNorm)
  if (matches.length === 0) {
    return { doc: parsed, changed: false }
  }

  const newULen = toClean.length
  let curText = text
  let marks: Mark[] = parsed.marks.map(m => ({ ...m }))

  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const tok = matches[i]
    const uStart = tok.start
    const uEnd = tok.end
    const delta = newULen - (uEnd - uStart)
    curText = curText.slice(0, uStart) + toClean + curText.slice(uEnd)

    const nextMarks: Mark[] = []
    for (const mark of marks) {
      const mStart = mark.start
      const mEnd = mark.end
      if (mEnd <= uStart) {
        nextMarks.push(mark)
      } else if (mStart >= uEnd) {
        nextMarks.push({ ...mark, start: mStart + delta, end: mEnd + delta })
      } else if (
        (mark.kind === 'tag' || mark.kind === 'mention') &&
        mStart === uStart &&
        mEnd === uEnd
      ) {
        nextMarks.push({ kind: toKind, start: uStart, end: uStart + newULen, value: toValue })
      } else if (mStart <= uStart && mEnd >= uEnd) {
        const nextEnd = mEnd + delta
        if (nextEnd > mStart) {
          nextMarks.push({ ...mark, start: mStart, end: nextEnd })
        }
      } else {
        if (ATOMIC_MARK_KINDS.has(mark.kind)) {
          continue
        }
        if (mStart < uStart && uStart < mEnd && mEnd < uEnd) {
          if (uStart > mStart) {
            nextMarks.push({ ...mark, start: mStart, end: uStart })
          }
        } else if (uStart < mStart && mStart < uEnd && uEnd < mEnd) {
          const nextStart = uStart + newULen
          const nextEnd = mEnd + delta
          if (nextEnd > nextStart) {
            nextMarks.push({ ...mark, start: nextStart, end: nextEnd })
          }
        }
      }
    }
    marks = nextMarks
  }

  return { doc: parseRichText({ text: curText, marks }), changed: true }
}

export async function renameTag(
  db: SqliteDriver,
  fromTag: unknown,
  toTag: unknown,
  opts?: { changedNodes?: Set<string> },
): Promise<number> {
  if (typeof fromTag !== 'string' || typeof toTag !== 'string') {
    throw new CoreError(400, 'fromTag and toTag must be strings')
  }
  const fromClean = fromTag.trim()
  const toClean = toTag.trim()
  for (const [label, candidate] of [
    ['fromTag', fromClean],
    ['toTag', toClean],
  ] as const) {
    if (
      !candidate ||
      (candidate[0] !== '#' && candidate[0] !== '@') ||
      /\s/.test(candidate)
    ) {
      throw new CoreError(400, `Invalid ${label}`)
    }
    const toks = extractTokens(candidate).tokens
    if (toks.length !== 1 || toks[0].start !== 0 || toks[0].end !== candidate.length) {
      throw new CoreError(400, `Invalid ${label}`)
    }
  }

  const fromNorm = fromClean.toLowerCase()
  const toNorm = toClean.toLowerCase()
  const toKind: 'tag' | 'mention' = toClean.startsWith('#') ? 'tag' : 'mention'
  const toValue = toClean.slice(1)
  const timestamp = nowIso()
  let updatedCount = 0

  const rows = await db.all<{ id: string; text_json: string; note_json: string }>(
    'SELECT id, text_json, note_json FROM nodes ORDER BY id',
  )
  for (const row of rows) {
    let textDoc: unknown
    let noteDoc: unknown
    try {
      textDoc = JSON.parse(row.text_json)
      noteDoc = JSON.parse(row.note_json)
    } catch {
      continue
    }
    const textRes = replaceTagInDocument(textDoc, fromNorm, toClean, toKind, toValue)
    const noteRes = replaceTagInDocument(noteDoc, fromNorm, toClean, toKind, toValue)
    if (textRes.changed || noteRes.changed) {
      await db.run('UPDATE nodes SET text_json = ?, note_json = ?, updated_at = ? WHERE id = ?', [
        serializeRichText(textRes.doc),
        serializeRichText(noteRes.doc),
        timestamp,
        row.id,
      ])
      if (opts?.changedNodes) {
        opts.changedNodes.add(row.id)
      }
      updatedCount += 1
    }
  }

  if (fromNorm !== toNorm) {
    const colorRow = await db.get<{ color: string }>(
      'SELECT color FROM tag_colors WHERE tag = ?',
      [fromNorm],
    )
    if (colorRow) {
      await db.run('DELETE FROM tag_colors WHERE tag = ?', [fromNorm])
      const existingTarget = await db.get<{ '1': number }>(
        'SELECT 1 FROM tag_colors WHERE tag = ?',
        [toNorm],
      )
      if (!existingTarget) {
        await db.run('INSERT INTO tag_colors(tag, color, updated_at) VALUES (?, ?, ?)', [
          toNorm,
          colorRow.color,
          timestamp,
        ])
      }
    }
  }

  return updatedCount
}

// ---------------------------------------------------------------------------
// Graph invariant validator
// ---------------------------------------------------------------------------

export async function validateGraph(db: SqliteDriver): Promise<void> {
  const workspace = await db.get<{ root_placement_id: string }>(
    'SELECT root_placement_id FROM workspace WHERE singleton = 1',
  )
  if (!workspace) {
    throw new Error('Workspace is missing')
  }
  const rootId = workspace.root_placement_id
  const root = await db.get<PlacementRow>('SELECT * FROM placements WHERE id = ?', [rootId])
  if (
    !root ||
    root.kind !== 'root' ||
    root.parent_placement_id !== null ||
    root.node_id !== null ||
    root.child_edge_id !== null
  ) {
    throw new Error('Root placement invariants violated')
  }

  const nodeRows = await db.all<NodeRow>('SELECT * FROM nodes')
  const edgeRows = await db.all<EdgeRow>('SELECT * FROM child_edges')
  const placements = await db.all<PlacementRow>('SELECT * FROM placements')

  const nodes = new Map<string, NodeRow>(nodeRows.map(r => [r.id, r]))
  const edges = new Map<string, EdgeRow>(edgeRows.map(r => [r.id, r]))
  const placementsById = new Map<string, PlacementRow>(placements.map(r => [r.id, r]))
  const edgeCounts = new Map<string, number>()

  const adjacency = new Map<string, Set<string>>()
  for (const edge of edges.values()) {
    if (!nodes.has(edge.parent_node_id) || !nodes.has(edge.child_node_id)) {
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
      set = new Set<string>()
      adjacency.set(edge.parent_node_id, set)
    }
    set.add(edge.child_node_id)
  }

  const indegree = new Map<string, number>()
  for (const nid of nodes.keys()) indegree.set(nid, 0)
  for (const children of adjacency.values()) {
    for (const child of children) {
      indegree.set(child, (indegree.get(child) ?? 0) + 1)
    }
  }
  const queue: string[] = []
  for (const [nid, deg] of indegree.entries()) {
    if (deg === 0) queue.push(nid)
  }
  let qHead = 0
  let visited = 0
  while (qHead < queue.length) {
    const nid = queue[qHead++]
    visited += 1
    for (const child of adjacency.get(nid) ?? []) {
      const nextDeg = (indegree.get(child) ?? 0) - 1
      indegree.set(child, nextDeg)
      if (nextDeg === 0) queue.push(child)
    }
  }
  if (visited !== nodes.size) {
    throw new Error('Logical child graph contains a cycle')
  }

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
    if (!placement.node_id || !nodes.has(placement.node_id)) {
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

  const reachable = new Set<string>([rootId])
  const childrenByParentId = new Map<string, string[]>()
  for (const p of placements) {
    if (p.parent_placement_id !== null) {
      let arr = childrenByParentId.get(p.parent_placement_id)
      if (!arr) {
        arr = []
        childrenByParentId.set(p.parent_placement_id, arr)
      }
      arr.push(p.id)
    }
  }
  const stack: string[] = [rootId]
  while (stack.length > 0) {
    const pid = stack.pop()!
    for (const childId of childrenByParentId.get(pid) ?? []) {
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

  const edgesByParent = new Map<string, EdgeRow[]>()
  for (const edge of edges.values()) {
    let arr = edgesByParent.get(edge.parent_node_id)
    if (!arr) {
      arr = []
      edgesByParent.set(edge.parent_node_id, arr)
    }
    arr.push(edge)
  }
  const childPlacementsByParent = new Map<string, PlacementRow[]>()
  for (const p of placements) {
    if (p.parent_placement_id !== null) {
      let arr = childPlacementsByParent.get(p.parent_placement_id)
      if (!arr) {
        arr = []
        childPlacementsByParent.set(p.parent_placement_id, arr)
      }
      arr.push(p)
    }
  }

  for (const placement of placements) {
    const nodeId = placement.node_id
    const expected = new Set<string>(
      nodeId ? (edgesByParent.get(nodeId) ?? []).map(e => e.id) : [],
    )
    const actual = new Map<string, PlacementRow[]>()
    for (const child of childPlacementsByParent.get(placement.id) ?? []) {
      if (child.kind === 'edge' && child.child_edge_id) {
        let arr = actual.get(child.child_edge_id)
        if (!arr) {
          arr = []
          actual.set(child.child_edge_id, arr)
        }
        arr.push(child)
      }
    }
    for (const [edgeId, list] of actual.entries()) {
      if (!expected.has(edgeId)) {
        throw new Error('Placement materializes a non-child logical edge')
      }
      if (list.length !== 1) {
        throw new Error('Logical child edge is materialized more than once')
      }
      const edge = edges.get(edgeId)!
      const child = list[0]
      if (child.node_id !== edge.child_node_id || child.rank !== edge.rank) {
        throw new Error('Materialized child does not match its logical edge')
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Workspace snapshot, reset, and test seed
// ---------------------------------------------------------------------------

export async function getWorkspaceSnapshot(db: SqliteDriver): Promise<Workspace> {
  return loadWorkspaceSnapshot(db)
}

export async function resetWorkspace(
  db: SqliteDriver,
  blobStore?: BlobStore,
): Promise<{ ok: true }> {
  const storageKeys = new Set<string>()
  await db.transaction(async () => {
    if (blobStore) {
      const attRows = await db.all<{ storage_name: string }>(
        'SELECT storage_name FROM attachments',
      )
      for (const row of attRows) {
        if (row.storage_name) storageKeys.add(row.storage_name)
      }
      const opRows = await db.all<{ forward_ops_json: string; inverse_ops_json: string }>(
        'SELECT forward_ops_json, inverse_ops_json FROM operations',
      )
      for (const row of opRows) {
        for (const rawJson of [row.forward_ops_json, row.inverse_ops_json]) {
          if (rawJson.includes('"attachments"')) {
            try {
              for (const name of extractDeltaStorageNames(JSON.parse(rawJson))) {
                storageKeys.add(name)
              }
            } catch {
              // Ignore malformed legacy JSON.
            }
          }
        }
      }
    }
    await db.run('DELETE FROM settings')
    await db.run('DELETE FROM tag_colors')
    await db.run('DELETE FROM shortcuts')
    await db.run('DELETE FROM starred_items')
    await db.run('DELETE FROM attachments')
    await db.run('DELETE FROM operation_typing')
    await db.run('DELETE FROM operations')
    await db.run('UPDATE history_state SET applied_sequence = 0 WHERE singleton = 1')
    await db.run("DELETE FROM placements WHERE kind <> 'root'")
    await db.run('DELETE FROM child_edges')
    await db.run('DELETE FROM nodes')
  })

  if (blobStore && storageKeys.size > 0) {
    await unlinkOrphanBlobs(blobStore, [...storageKeys])
  }
  return { ok: true }
}

export async function seedTree(
  db: SqliteDriver,
  items: readonly SeedNodeInput[],
): Promise<SeedTreeResult> {
  return db.transaction(async () => {
    const placementIds: Record<string, string> = {}
    const nodeIds: Record<string, string> = {}
    const seen = new Set<string>()
    const timestamp = nowIso()

    const rootRankRows = await db.all<{ rank: string }>(
      'SELECT rank FROM placements WHERE parent_placement_id = ?',
      [ROOT_ID],
    )
    const rootUsed = new Set<string>(rootRankRows.map(r => r.rank))

    type SeedTask = {
      item: SeedNodeInput
      parentPlacementId: string
      parentNodeId: string | null
      rank: string
      key: string
    }

    const buildTasks = (
      siblings: readonly SeedNodeInput[],
      parentPlacementId: string,
      parentNodeId: string | null,
      isRoot: boolean,
    ): SeedTask[] => {
      const tasks: SeedTask[] = []
      const count = siblings.length
      for (let index = 0; index < count; index += 1) {
        const item = siblings[index]
        const key = item?.key
        if (typeof key !== 'string' || seen.has(key)) {
          throw new CoreError(422, 'Duplicate seed key')
        }
        seen.add(key)
        let rank = sequenceRank(index, count)
        if (isRoot) {
          if (rootUsed.has(rank)) {
            rank = resolveRank(rootUsed, rank)
          }
          rootUsed.add(rank)
        }
        tasks.push({ item, parentPlacementId, parentNodeId, rank, key })
      }
      return tasks
    }

    const stack: SeedTask[] = buildTasks(items, ROOT_ID, null, true).reverse()
    while (stack.length > 0) {
      const { item, parentPlacementId, parentNodeId, rank, key } = stack.pop()!
      let nodeId = `n_${key}_${newId().slice(0, 8)}`
      while (await db.get<{ '1': number }>('SELECT 1 FROM nodes WHERE id = ?', [nodeId])) {
        nodeId = `n_${key}_${newId().slice(0, 8)}`
      }
      await ensureNode(db, nodeId, item.text || '')
      const collapsed = Boolean(item.collapsed)
      const placementId = newId()
      if (parentNodeId === null) {
        await db.run(
          'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, ' +
            "kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, NULL, 'mirror', ?, ?, ?, ?)",
          [placementId, parentPlacementId, nodeId, rank, collapsed ? 1 : 0, timestamp, timestamp],
        )
      } else {
        const edgeId = newId()
        await db.run(
          'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) ' +
            'VALUES (?, ?, ?, ?, ?, ?)',
          [edgeId, parentNodeId, nodeId, rank, timestamp, timestamp],
        )
        await db.run(
          'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, ' +
            "kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, 'edge', ?, ?, ?, ?)",
          [
            placementId,
            parentPlacementId,
            nodeId,
            edgeId,
            rank,
            collapsed ? 1 : 0,
            timestamp,
            timestamp,
          ],
        )
      }
      placementIds[key] = placementId
      nodeIds[key] = nodeId
      const children = item.children ?? []
      if (children.length > 0) {
        stack.push(...buildTasks(children, placementId, nodeId, false).reverse())
      }
    }

    const createdNodeIds = Object.values(nodeIds)
    if (createdNodeIds.length > 0) {
      await rebuildBacklinksForNodes(db, createdNodeIds)
    }

    return { placementIds, nodeIds }
  })
}

// ---------------------------------------------------------------------------
// Command execution helpers & full executeCommand dispatcher
// ---------------------------------------------------------------------------

function requireStr(command: Record<string, unknown>, key: string, label?: string): string {
  const value = command[key]
  if (typeof value !== 'string' || !value) {
    throw new CoreError(400, `Missing or invalid ${label ?? key}`)
  }
  return value
}

function commandOccurrence(command: Record<string, unknown>): string | null {
  let placementId = command.placementId
  if (placementId === undefined || placementId === null) {
    if (isPlainObject(command.cursor)) {
      placementId = command.cursor.placementId
    }
  }
  if (placementId === undefined || placementId === null) {
    if (isPlainObject(command.beforeCursor)) {
      placementId = command.beforeCursor.placementId
    }
  }
  return typeof placementId === 'string' ? placementId : null
}

function validateCursorShape(cursor: unknown, label: string): HistoryCursor {
  if (!isPlainObject(cursor)) {
    throw new CoreError(400, `Invalid ${label}`)
  }
  const placementId = cursor.placementId
  if (placementId !== undefined && placementId !== null && typeof placementId !== 'string') {
    throw new CoreError(400, `Invalid ${label} placementId`)
  }
  const start = cursor.start !== undefined ? cursor.start : 0
  const end = cursor.end !== undefined ? cursor.end : 0
  if (
    typeof start !== 'number' ||
    !Number.isInteger(start) ||
    typeof end !== 'number' ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start
  ) {
    throw new CoreError(400, `Invalid ${label} offsets`)
  }
  if ('target' in cursor && cursor.target !== undefined && cursor.target !== null) {
    if (typeof cursor.target !== 'string' || !CURSOR_TARGETS.has(cursor.target)) {
      throw new CoreError(400, `Invalid ${label} target`)
    }
  }
  return JSON.parse(JSON.stringify(cursor)) as HistoryCursor
}

async function validateNewNodeId(db: SqliteDriver, newNodeId: unknown): Promise<string | null> {
  if (newNodeId === undefined || newNodeId === null) return null
  if (typeof newNodeId !== 'string' || !newNodeId.trim()) {
    throw new CoreError(400, 'Invalid newNodeId')
  }
  const exists = await db.get<{ '1': number }>('SELECT 1 FROM nodes WHERE id = ?', [newNodeId])
  if (exists) {
    throw new CoreError(400, 'Node already exists')
  }
  return newNodeId
}

async function storeTextDocument(
  db: SqliteDriver,
  nodeId: string,
  document: RichText,
): Promise<void> {
  let payload: string
  try {
    payload = serializeRichText(document)
  } catch (err) {
    if (err instanceof DocumentError || err instanceof CoreError) throw err
    throw new CoreError(400, String(err))
  }
  await db.run('UPDATE nodes SET text_json = ?, updated_at = ? WHERE id = ?', [
    payload,
    nowIso(),
    nodeId,
  ])
}

async function resolveColumnWidthTarget(
  db: SqliteDriver,
  command: Record<string, unknown>,
): Promise<string> {
  if (command.nodeId !== undefined && command.nodeId !== null) {
    const nodeId = requireStr(command, 'nodeId')
    if ((await loadNodeDto(db, nodeId)) === null) {
      throw new CoreError(400, 'Unknown node')
    }
    return nodeId
  }
  if (command.placementId !== undefined && command.placementId !== null) {
    const pid = requireStr(command, 'placementId')
    const row = await db.get<{ node_id: string | null }>(
      'SELECT node_id FROM placements WHERE id = ?',
      [pid],
    )
    if (!row || !row.node_id) {
      throw new CoreError(400, 'Unknown placement')
    }
    return row.node_id
  }
  throw new CoreError(400, 'Invalid nodeId')
}

function extractColumnWidth(command: Record<string, unknown>): number | null {
  let raw: unknown
  if ('width' in command) {
    raw = command.width
  } else if ('columnWidth' in command) {
    raw = command.columnWidth
  } else {
    throw new CoreError(400, 'Missing width')
  }
  return validateColumnWidth(raw)
}

async function applyMergePlacement(
  db: SqliteDriver,
  sourcePlacementId: string,
  targetPlacementId: string,
): Promise<number> {
  if (sourcePlacementId === ROOT_ID || targetPlacementId === ROOT_ID) {
    throw new CoreError(400, 'Cannot merge root placement')
  }
  if (sourcePlacementId === targetPlacementId) {
    throw new CoreError(400, 'Cannot merge a placement into itself')
  }
  const sourceRow = await db.get<{
    id: string
    node_id: string | null
    kind: string
    text_json: string | null
  }>(
    'SELECT p.id, p.node_id, p.kind, n.text_json ' +
      'FROM placements p LEFT JOIN nodes n ON n.id = p.node_id WHERE p.id = ?',
    [sourcePlacementId],
  )
  if (!sourceRow || sourceRow.kind === 'root' || !sourceRow.node_id || !sourceRow.text_json) {
    throw new CoreError(400, 'Unknown placement')
  }
  const targetRow = await db.get<{
    id: string
    node_id: string | null
    kind: string
    text_json: string | null
  }>(
    'SELECT p.id, p.node_id, p.kind, n.text_json ' +
      'FROM placements p LEFT JOIN nodes n ON n.id = p.node_id WHERE p.id = ?',
    [targetPlacementId],
  )
  if (!targetRow || targetRow.kind === 'root' || !targetRow.node_id || !targetRow.text_json) {
    throw new CoreError(400, 'Unknown target placement')
  }
  if (sourceRow.node_id === targetRow.node_id) {
    throw new CoreError(400, 'Cannot merge a node into itself')
  }
  const hasChildren = await db.get<{ '1': number }>(
    'SELECT 1 FROM placements WHERE parent_placement_id = ? LIMIT 1',
    [sourcePlacementId],
  )
  if (hasChildren) {
    throw new CoreError(400, 'Cannot merge a placement that has children')
  }

  let sourceDoc: RichText
  let targetDoc: RichText
  try {
    sourceDoc = parseRichText(JSON.parse(sourceRow.text_json))
    targetDoc = parseRichText(JSON.parse(targetRow.text_json))
  } catch (err) {
    if (err instanceof CoreError) throw err
    throw new CoreError(400, String(err))
  }

  const joinOffset = utf16Length(targetDoc.text)
  const shiftedMarks: Mark[] = sourceDoc.marks.map(mark => ({
    ...mark,
    start: mark.start + joinOffset,
    end: mark.end + joinOffset,
  }))
  const mergedDoc: RichText = {
    text: targetDoc.text + sourceDoc.text,
    marks: [...targetDoc.marks, ...shiftedMarks],
  }
  await storeTextDocument(db, targetRow.node_id, mergedDoc)
  await deletePlacement(db, sourcePlacementId, 'location')
  await rebuildBacklinksForNode(db, targetRow.node_id)
  return joinOffset
}

async function applySubCommandInCapture(
  db: SqliteDriver,
  command: Record<string, unknown>,
  opts: { blobStore?: BlobStore; settings?: Record<string, unknown> },
): Promise<HistoryCursor | null> {
  const op = command.op
  if (op === 'batch') {
    throw new CoreError(400, 'Nested batch commands are not allowed')
  }
  if (op === 'editText') {
    const nodeId = requireStr(command, 'nodeId')
    if ((await loadNodeDto(db, nodeId)) === null) {
      throw new CoreError(400, 'Unknown node')
    }
    let newDocument: RichText
    try {
      newDocument = parseRichText(command.text, { label: 'text' })
    } catch (err) {
      if (err instanceof CoreError) throw err
      throw new CoreError(400, String(err))
    }
    await storeTextDocument(db, nodeId, newDocument)
    await rebuildBacklinksForNode(db, nodeId)
    return isPlainObject(command.cursor) ? (command.cursor as unknown as HistoryCursor) : null
  }
  if (op === 'editNote') {
    const nodeId = requireStr(command, 'nodeId')
    if ((await loadNodeDto(db, nodeId)) === null) {
      throw new CoreError(400, 'Unknown node')
    }
    let newNote: RichText
    try {
      newNote = parseRichText(command.note, { label: 'note' })
    } catch (err) {
      if (err instanceof CoreError) throw err
      throw new CoreError(400, String(err))
    }
    const payload = serializeRichText(newNote)
    await db.run('UPDATE nodes SET note_json = ?, updated_at = ? WHERE id = ?', [
      payload,
      nowIso(),
      nodeId,
    ])
    await rebuildBacklinksForNode(db, nodeId)
    return isPlainObject(command.cursor) ? (command.cursor as unknown as HistoryCursor) : null
  }
  if (op === 'toggleCompleted') {
    const nodeId = requireStr(command, 'nodeId')
    const beforeNode = await loadNodeDto(db, nodeId)
    if (beforeNode === null) {
      throw new CoreError(400, 'Unknown node')
    }
    const ts = nowIso()
    await db.run('UPDATE nodes SET completed_at = ?, updated_at = ? WHERE id = ?', [
      beforeNode.completedAt ? null : ts,
      ts,
      nodeId,
    ])
    return null
  }
  if (op === 'setLayoutMode') {
    const layoutMode = command.layoutMode
    if (typeof layoutMode !== 'string' || !LAYOUT_MODES.has(layoutMode)) {
      throw new CoreError(400, 'Invalid layout mode')
    }
    const nodeId = requireStr(command, 'nodeId')
    if ((await loadNodeDto(db, nodeId)) === null) {
      throw new CoreError(400, 'Unknown node')
    }
    if ('codeLanguage' in command) {
      const lang = typeof command.codeLanguage === 'string' && command.codeLanguage.trim()
        ? command.codeLanguage.trim().toLowerCase().slice(0, 32)
        : null
      await db.run('UPDATE nodes SET layout_mode = ?, code_language = ?, updated_at = ? WHERE id = ?', [
        layoutMode,
        lang,
        nowIso(),
        nodeId,
      ])
    } else {
      await db.run('UPDATE nodes SET layout_mode = ?, updated_at = ? WHERE id = ?', [
        layoutMode,
        nowIso(),
        nodeId,
      ])
    }
    return null
  }
  if (op === 'setCodeLanguage') {
    const nodeId = requireStr(command, 'nodeId')
    if ((await loadNodeDto(db, nodeId)) === null) {
      throw new CoreError(400, 'Unknown node')
    }
    const rawLang = command.codeLanguage
    const lang = typeof rawLang === 'string' && rawLang.trim()
      ? rawLang.trim().toLowerCase().slice(0, 32)
      : null
    await db.run('UPDATE nodes SET code_language = ?, updated_at = ? WHERE id = ?', [
      lang,
      nowIso(),
      nodeId,
    ])
    return null
  }
  if (op === 'setColumnWidth') {
    const nodeId = await resolveColumnWidthTarget(db, command)
    const width = extractColumnWidth(command)
    await db.run('UPDATE nodes SET column_width = ?, updated_at = ? WHERE id = ?', [
      width,
      nowIso(),
      nodeId,
    ])
    return null
  }
  if (op === 'setCollapsed') {
    const placementId = requireStr(command, 'placementId')
    await setCollapsed(db, placementId, command.value ?? false)
    return null
  }
  if (op === 'rebuildBacklinks') {
    const nodeId = requireStr(command, 'nodeId')
    if ((await loadNodeDto(db, nodeId)) === null) {
      throw new CoreError(400, 'Unknown node')
    }
    await rebuildBacklinksForNode(db, nodeId)
    return null
  }
  if (op === 'splitPlacement') {
    const srcPid = requireStr(command, 'placementId')
    const parentPid = requireStr(command, 'parentPlacementId')
    const rank = requireStr(command, 'rank')
    const rawLayoutMode =
      'newLayoutMode' in command ? command.newLayoutMode : command.layoutMode
    const layoutMode = rawLayoutMode === undefined || rawLayoutMode === null ? 'list' : rawLayoutMode
    if (typeof layoutMode !== 'string' || !LAYOUT_MODES.has(layoutMode)) {
      throw new CoreError(400, 'Invalid layout mode')
    }
    const row = await db.get<{
      node_id: string
      parent_placement_id: string | null
      rank: string
      text_json: string
    }>(
      'SELECT p.node_id, p.parent_placement_id, p.rank, n.text_json ' +
        'FROM placements p JOIN nodes n ON n.id = p.node_id WHERE p.id = ?',
      [srcPid],
    )
    if (!row) {
      throw new CoreError(400, 'Unknown placement')
    }
    let leftDocument: RichText
    let rightDocument: RichText
    try {
      const document = parseRichText(JSON.parse(row.text_json))
      ;[leftDocument, rightDocument] = splitRichText(document, command.offset as number)
    } catch (err) {
      if (err instanceof CoreError) throw err
      throw new CoreError(400, String(err))
    }
    const newNodeId = await validateNewNodeId(db, command.newNodeId)
    await storeTextDocument(db, row.node_id, leftDocument)
    const childId = await ensureNode(db, newNodeId, rightDocument.text, { layoutMode })
    await storeTextDocument(db, childId, rightDocument)
    await rebuildBacklinksForNode(db, row.node_id)
    await rebuildBacklinksForNode(db, childId)
    const createdPid = await createNodeOccurrence(db, childId, parentPid, rank, {
      placementId: typeof command.newPlacementId === 'string' ? command.newPlacementId : null,
    })
    return { placementId: createdPid, start: 0, end: 0 }
  }
  if (op === 'createPlacement') {
    const parentPid = requireStr(command, 'parentPlacementId')
    const rank = requireStr(command, 'rank')
    const rawMode = command.layoutMode
    const layoutMode = rawMode === undefined || rawMode === null ? 'list' : rawMode
    if (typeof layoutMode !== 'string' || !LAYOUT_MODES.has(layoutMode)) {
      throw new CoreError(400, 'Invalid layout mode')
    }
    const rawText = command.text !== undefined ? command.text : ''
    let document: RichText
    try {
      document = parseRichText(rawText, {
        allowString: typeof rawText === 'string',
        label: 'text',
      })
    } catch (err) {
      if (err instanceof CoreError) throw err
      throw new CoreError(400, String(err))
    }
    const newNodeId = await validateNewNodeId(db, command.newNodeId)
    const nodeId = await ensureNode(db, newNodeId, document.text, { layoutMode })
    if (typeof command.codeLanguage === 'string' && command.codeLanguage.trim()) {
      await db.run('UPDATE nodes SET code_language = ? WHERE id = ?', [
        command.codeLanguage.trim().toLowerCase().slice(0, 32),
        nodeId,
      ])
    }
    await storeTextDocument(db, nodeId, document)
    const createdPid = await createNodeOccurrence(db, nodeId, parentPid, rank, {
      placementId: typeof command.newPlacementId === 'string' ? command.newPlacementId : null,
      collapsed: Boolean(command.collapsed),
    })
    await rebuildBacklinksForNode(db, nodeId)
    return { placementId: createdPid, start: 0, end: 0 }
  }
  if (op === 'createMirror') {
    const nodeId = requireStr(command, 'nodeId')
    const parentPid = requireStr(command, 'parentPlacementId')
    const rank = requireStr(command, 'rank')
    const createdPid = await createMirror(db, nodeId, parentPid, rank)
    return { placementId: createdPid, start: 0, end: 0 }
  }
  if (op === 'detachMirror') {
    const pid = requireStr(command, 'placementId')
    const changedNodes = new Set<string>()
    await detachPlacement(db, pid, { changedNodes, blobStore: opts.blobStore })
    if (changedNodes.size > 0) {
      await rebuildBacklinksForNodes(db, changedNodes)
    }
    return { placementId: pid, start: 0, end: 0 }
  }
  if (op === 'movePlacement') {
    const pid = requireStr(command, 'placementId')
    const parentPid = requireStr(command, 'parentPlacementId')
    const rank = requireStr(command, 'rank')
    await movePlacement(db, pid, parentPid, rank)
    return { placementId: pid, start: 0, end: 0 }
  }
  if (op === 'deletePlacement') {
    const pid = requireStr(command, 'placementId')
    await deletePlacement(db, pid, command.mode ?? 'location')
    return null
  }
  if (op === 'mergePlacement') {
    const srcPid = requireStr(command, 'placementId')
    const targetPid = requireStr(command, 'targetPlacementId')
    const joinOffset = await applyMergePlacement(db, srcPid, targetPid)
    return { placementId: targetPid, start: joinOffset, end: joinOffset }
  }
  if (op === 'duplicatePlacement') {
    const srcPid = requireStr(command, 'placementId')
    const parentPid = command.parentPlacementId
    if (parentPid !== undefined && parentPid !== null && (typeof parentPid !== 'string' || !parentPid)) {
      throw new CoreError(400, 'Invalid parentPlacementId')
    }
    const rank = command.rank
    if (rank !== undefined && rank !== null && (typeof rank !== 'string' || !rank)) {
      throw new CoreError(400, 'Invalid rank')
    }
    const changedNodes = new Set<string>()
    const createdPid = await duplicatePlacement(db, srcPid, {
      parentPlacementId: parentPid ?? null,
      rank: rank ?? null,
      changedNodes,
      blobStore: opts.blobStore,
    })
    if (changedNodes.size > 0) {
      await rebuildBacklinksForNodes(db, changedNodes)
    }
    return { placementId: createdPid, start: 0, end: 0 }
  }
  if (op === 'instantiateTemplate') {
    const templateNodeId = requireStr(command, 'templateNodeId')
    const parentPid = requireStr(command, 'parentPlacementId')
    const rank = requireStr(command, 'rank')
    const changedNodes = new Set<string>()
    const createdPid = await instantiateTemplate(db, templateNodeId, parentPid, rank, {
      localDate: command.localDate,
      localTime: command.localTime,
      settings: opts.settings,
      changedNodes,
      blobStore: opts.blobStore,
    })
    if (changedNodes.size > 0) {
      await rebuildBacklinksForNodes(db, changedNodes)
    }
    return { placementId: createdPid, start: 0, end: 0 }
  }
  if (op === 'sortChildren') {
    const parentPid = requireStr(command, 'parentPlacementId')
    const sortBy = requireStr(command, 'sortBy')
    await sortChildren(db, parentPid, sortBy)
    return null
  }
  if (op === 'renameTag') {
    const fromTag = requireStr(command, 'fromTag')
    const toTag = requireStr(command, 'toTag')
    const changedNodes = new Set<string>()
    await renameTag(db, fromTag, toTag, { changedNodes })
    if (changedNodes.size > 0) {
      await rebuildBacklinksForNodes(db, changedNodes)
    }
    return null
  }
  throw new CoreError(400, 'Unknown command')
}

const CAPTURED_OPS = new Set([
  'splitPlacement',
  'createPlacement',
  'createMirror',
  'detachMirror',
  'movePlacement',
  'deletePlacement',
  'mergePlacement',
  'duplicatePlacement',
  'instantiateTemplate',
  'sortChildren',
  'renameTag',
  'batch',
])

export async function executeCommand(
  db: SqliteDriver,
  command: Record<string, unknown>,
  opts?: ExecuteCommandOptions,
): Promise<CommandResult> {
  if (!isPlainObject(command)) {
    throw new CoreError(400, 'Invalid command')
  }
  const returnDelta = Boolean(opts?.returnDelta)
  const localOrphans: string[] = []

  const result = await db.transaction(async () => {
    const op = command.op
    const typingGroup = command.typingGroup
    if (typingGroup !== undefined && typingGroup !== null && typeof typingGroup !== 'string') {
      throw new CoreError(400, 'typingGroup must be a string')
    }
    let placementId: string | null = null
    if (command.placementId !== undefined && command.placementId !== null) {
      if (typeof command.placementId !== 'string') {
        throw new CoreError(400, 'Invalid placementId')
      }
      placementId = command.placementId
    }

    const rawCursor = command.cursor
    const rawBeforeCursor = command.beforeCursor
    const afterCursor: HistoryCursor =
      rawCursor !== undefined && rawCursor !== null
        ? validateCursorShape(rawCursor, 'cursor')
        : { placementId, start: 0, end: 0 }
    let beforeCursor: HistoryCursor =
      rawBeforeCursor !== undefined && rawBeforeCursor !== null
        ? validateCursorShape(rawBeforeCursor, 'beforeCursor')
        : (JSON.parse(JSON.stringify(afterCursor)) as HistoryCursor)

    let forwardDelta: HistoryDelta
    let inverseDelta: HistoryDelta
    let mergeJoinOffset: number | null = null
    let mergeTargetPid: string | null = null
    let batchLastCursor: HistoryCursor | null = null

    if (op === 'editText') {
      const nodeId = requireStr(command, 'nodeId')
      const beforeNode = await loadNodeDto(db, nodeId)
      if (beforeNode === null) {
        throw new CoreError(400, 'Unknown node')
      }
      let oldDocument: RichText
      let newDocument: RichText
      try {
        oldDocument = parseRichText(beforeNode.text)
        newDocument = parseRichText(command.text, { label: 'text' })
        if (rawBeforeCursor !== undefined && rawBeforeCursor !== null) {
          validateCursor(beforeCursor, oldDocument.text, 'beforeCursor')
        }
        if (rawCursor !== undefined && rawCursor !== null) {
          validateCursor(afterCursor, newDocument.text, 'cursor')
        }
      } catch (err) {
        if (err instanceof CoreError) throw err
        throw new CoreError(400, String(err))
      }
      if (rawBeforeCursor === undefined || rawBeforeCursor === null) {
        const oldLength = utf16Length(oldDocument.text)
        beforeCursor = { placementId, start: oldLength, end: oldLength }
        if (afterCursor.target !== undefined) {
          beforeCursor.target = afterCursor.target
        }
      }
      const beforeLinks = await loadSourceBacklinks(db, nodeId)
      await storeTextDocument(db, nodeId, newDocument)
      await rebuildBacklinksForNode(db, nodeId)
      const afterNode = await loadNodeDto(db, nodeId)
      const afterLinks = await loadSourceBacklinks(db, nodeId)
      forwardDelta = buildSingleNodeDelta(afterNode, {
        backlinksSourceId: nodeId,
        backlinksInsert: afterLinks,
      })
      inverseDelta = buildSingleNodeDelta(beforeNode, {
        backlinksSourceId: nodeId,
        backlinksInsert: beforeLinks,
      })
    } else if (op === 'editNote') {
      const nodeId = requireStr(command, 'nodeId')
      const beforeNode = await loadNodeDto(db, nodeId)
      if (beforeNode === null) {
        throw new CoreError(400, 'Unknown node')
      }
      let oldNote: RichText
      let newNote: RichText
      try {
        oldNote = parseRichText(beforeNode.note)
        newNote = parseRichText(command.note, { label: 'note' })
        if (rawBeforeCursor !== undefined && rawBeforeCursor !== null) {
          validateCursor(beforeCursor, oldNote.text, 'beforeCursor')
        }
        if (rawCursor !== undefined && rawCursor !== null) {
          validateCursor(afterCursor, newNote.text, 'cursor')
        }
      } catch (err) {
        if (err instanceof CoreError) throw err
        throw new CoreError(400, String(err))
      }
      const hasExplicitTarget =
        (isPlainObject(rawCursor) && 'target' in rawCursor) ||
        (isPlainObject(rawBeforeCursor) && 'target' in rawBeforeCursor)
      if (rawCursor === undefined || rawCursor === null) {
        afterCursor.target = 'note'
      } else if ((hasExplicitTarget || returnDelta) && !('target' in afterCursor)) {
        afterCursor.target = 'note'
      }
      if (rawBeforeCursor === undefined || rawBeforeCursor === null) {
        const oldLength = utf16Length(oldNote.text)
        beforeCursor = { placementId, start: oldLength, end: oldLength }
        if (rawCursor === undefined || rawCursor === null || hasExplicitTarget || returnDelta) {
          beforeCursor.target = afterCursor.target ?? 'note'
        }
      } else if ((hasExplicitTarget || returnDelta) && !('target' in beforeCursor)) {
        beforeCursor.target = 'note'
      }
      const beforeLinks = await loadSourceBacklinks(db, nodeId)
      const payload = serializeRichText(newNote)
      await db.run('UPDATE nodes SET note_json = ?, updated_at = ? WHERE id = ?', [
        payload,
        nowIso(),
        nodeId,
      ])
      await rebuildBacklinksForNode(db, nodeId)
      const afterNode = await loadNodeDto(db, nodeId)
      const afterLinks = await loadSourceBacklinks(db, nodeId)
      forwardDelta = buildSingleNodeDelta(afterNode, {
        backlinksSourceId: nodeId,
        backlinksInsert: afterLinks,
      })
      inverseDelta = buildSingleNodeDelta(beforeNode, {
        backlinksSourceId: nodeId,
        backlinksInsert: beforeLinks,
      })
    } else if (op === 'toggleCompleted') {
      const nodeId = requireStr(command, 'nodeId')
      const beforeNode = await loadNodeDto(db, nodeId)
      if (beforeNode === null) {
        throw new CoreError(400, 'Unknown node')
      }
      const ts = nowIso()
      await db.run('UPDATE nodes SET completed_at = ?, updated_at = ? WHERE id = ?', [
        beforeNode.completedAt ? null : ts,
        ts,
        nodeId,
      ])
      const afterNode = await loadNodeDto(db, nodeId)
      forwardDelta = buildSingleNodeDelta(afterNode)
      inverseDelta = buildSingleNodeDelta(beforeNode)
    } else if (op === 'setLayoutMode') {
      const layoutMode = command.layoutMode
      if (typeof layoutMode !== 'string' || !LAYOUT_MODES.has(layoutMode)) {
        throw new CoreError(400, 'Invalid layout mode')
      }
      const nodeId = requireStr(command, 'nodeId')
      const beforeNode = await loadNodeDto(db, nodeId)
      if (beforeNode === null) {
        throw new CoreError(400, 'Unknown node')
      }
      if ('codeLanguage' in command) {
        const lang = typeof command.codeLanguage === 'string' && command.codeLanguage.trim()
          ? command.codeLanguage.trim().toLowerCase().slice(0, 32)
          : null
        await db.run('UPDATE nodes SET layout_mode = ?, code_language = ?, updated_at = ? WHERE id = ?', [
          layoutMode as LayoutMode,
          lang,
          nowIso(),
          nodeId,
        ])
      } else {
        await db.run('UPDATE nodes SET layout_mode = ?, updated_at = ? WHERE id = ?', [
          layoutMode as LayoutMode,
          nowIso(),
          nodeId,
        ])
      }
      const afterNode = await loadNodeDto(db, nodeId)
      forwardDelta = buildSingleNodeDelta(afterNode)
      inverseDelta = buildSingleNodeDelta(beforeNode)
    } else if (op === 'setCodeLanguage') {
      const nodeId = requireStr(command, 'nodeId')
      const beforeNode = await loadNodeDto(db, nodeId)
      if (beforeNode === null) {
        throw new CoreError(400, 'Unknown node')
      }
      const rawLang = command.codeLanguage
      const lang = typeof rawLang === 'string' && rawLang.trim()
        ? rawLang.trim().toLowerCase().slice(0, 32)
        : null
      await db.run('UPDATE nodes SET code_language = ?, updated_at = ? WHERE id = ?', [
        lang,
        nowIso(),
        nodeId,
      ])
      const afterNode = await loadNodeDto(db, nodeId)
      forwardDelta = buildSingleNodeDelta(afterNode)
      inverseDelta = buildSingleNodeDelta(beforeNode)
    } else if (op === 'setColumnWidth') {
      const nodeId = await resolveColumnWidthTarget(db, command)
      const beforeNode = await loadNodeDto(db, nodeId)
      const width = extractColumnWidth(command)
      await db.run('UPDATE nodes SET column_width = ?, updated_at = ? WHERE id = ?', [
        width,
        nowIso(),
        nodeId,
      ])
      const afterNode = await loadNodeDto(db, nodeId)
      forwardDelta = buildSingleNodeDelta(afterNode)
      inverseDelta = buildSingleNodeDelta(beforeNode)
    } else if (op === 'setCollapsed') {
      const pid = requireStr(command, 'placementId')
      const beforePlacement = await loadPlacementDto(db, pid)
      await setCollapsed(db, pid, command.value ?? false)
      const afterPlacement = await loadPlacementDto(db, pid)
      forwardDelta = buildSinglePlacementDelta(afterPlacement)
      inverseDelta = buildSinglePlacementDelta(beforePlacement)
    } else if (op === 'rebuildBacklinks') {
      const nodeId = requireStr(command, 'nodeId')
      if ((await loadNodeDto(db, nodeId)) === null) {
        throw new CoreError(400, 'Unknown node')
      }
      const beforeLinks = await loadSourceBacklinks(db, nodeId)
      await rebuildBacklinksForNode(db, nodeId)
      const afterLinks = await loadSourceBacklinks(db, nodeId)
      forwardDelta = buildSingleNodeDelta(null, {
        backlinksSourceId: nodeId,
        backlinksInsert: afterLinks,
      })
      inverseDelta = buildSingleNodeDelta(null, {
        backlinksSourceId: nodeId,
        backlinksInsert: beforeLinks,
      })
    } else if (typeof op === 'string' && CAPTURED_OPS.has(op)) {
      const captured = await captureDelta(db, async () => {
        if (op === 'splitPlacement') {
          const srcPid = requireStr(command, 'placementId')
          const parentPid = requireStr(command, 'parentPlacementId')
          const rank = requireStr(command, 'rank')
          const rawLayoutMode =
            'newLayoutMode' in command ? command.newLayoutMode : command.layoutMode
          const layoutMode =
            rawLayoutMode === undefined || rawLayoutMode === null ? 'list' : rawLayoutMode
          if (typeof layoutMode !== 'string' || !LAYOUT_MODES.has(layoutMode)) {
            throw new CoreError(400, 'Invalid layout mode')
          }
          const row = await db.get<{
            node_id: string
            parent_placement_id: string | null
            rank: string
            text_json: string
          }>(
            'SELECT p.node_id, p.parent_placement_id, p.rank, n.text_json ' +
              'FROM placements p JOIN nodes n ON n.id = p.node_id WHERE p.id = ?',
            [srcPid],
          )
          if (!row) {
            throw new CoreError(400, 'Unknown placement')
          }
          let leftDocument: RichText
          let rightDocument: RichText
          const offset = command.offset
          try {
            const document = parseRichText(JSON.parse(row.text_json))
            if (rawBeforeCursor !== undefined && rawBeforeCursor !== null) {
              validateCursor(beforeCursor, document.text, 'beforeCursor')
            }
            if (rawCursor !== undefined && rawCursor !== null) {
              validateCursor(afterCursor, document.text, 'cursor')
            }
            ;[leftDocument, rightDocument] = splitRichText(document, offset as number)
          } catch (err) {
            if (err instanceof CoreError) throw err
            throw new CoreError(400, String(err))
          }
          const newNodeId = await validateNewNodeId(db, command.newNodeId)
          if (rawBeforeCursor === undefined || rawBeforeCursor === null) {
            beforeCursor = {
              placementId: srcPid,
              start: offset as number,
              end: offset as number,
            }
          }
          await storeTextDocument(db, row.node_id, leftDocument)
          const childId = await ensureNode(db, newNodeId, rightDocument.text, { layoutMode })
          await storeTextDocument(db, childId, rightDocument)
          await rebuildBacklinksForNode(db, row.node_id)
          await rebuildBacklinksForNode(db, childId)
          placementId = await createNodeOccurrence(db, childId, parentPid, rank, {
            placementId:
              typeof command.newPlacementId === 'string' ? command.newPlacementId : null,
          })
        } else if (op === 'createPlacement') {
          const parentPid = requireStr(command, 'parentPlacementId')
          const rank = requireStr(command, 'rank')
          const rawMode = command.layoutMode
          const layoutMode = rawMode === undefined || rawMode === null ? 'list' : rawMode
          if (typeof layoutMode !== 'string' || !LAYOUT_MODES.has(layoutMode)) {
            throw new CoreError(400, 'Invalid layout mode')
          }
          const rawText = command.text !== undefined ? command.text : ''
          let document: RichText
          try {
            document = parseRichText(rawText, {
              allowString: typeof rawText === 'string',
              label: 'text',
            })
          } catch (err) {
            if (err instanceof CoreError) throw err
            throw new CoreError(400, String(err))
          }
          const newNodeId = await validateNewNodeId(db, command.newNodeId)
          const nodeId = await ensureNode(db, newNodeId, document.text, { layoutMode })
          await storeTextDocument(db, nodeId, document)
          placementId = await createNodeOccurrence(db, nodeId, parentPid, rank, {
            placementId:
              typeof command.newPlacementId === 'string' ? command.newPlacementId : null,
            collapsed: Boolean(command.collapsed),
          })
          await rebuildBacklinksForNode(db, nodeId)
        } else if (op === 'createMirror') {
          const nodeId = requireStr(command, 'nodeId')
          const parentPid = requireStr(command, 'parentPlacementId')
          const rank = requireStr(command, 'rank')
          placementId = await createMirror(db, nodeId, parentPid, rank)
        } else if (op === 'detachMirror') {
          const pid = requireStr(command, 'placementId')
          const changedNodes = new Set<string>()
          placementId = await detachPlacement(db, pid, {
            changedNodes,
            blobStore: opts?.blobStore,
          })
          if (changedNodes.size > 0) {
            await rebuildBacklinksForNodes(db, changedNodes)
          }
        } else if (op === 'movePlacement') {
          const pid = requireStr(command, 'placementId')
          const parentPid = requireStr(command, 'parentPlacementId')
          const rank = requireStr(command, 'rank')
          placementId = await movePlacement(db, pid, parentPid, rank)
        } else if (op === 'deletePlacement') {
          const pid = requireStr(command, 'placementId')
          await deletePlacement(db, pid, command.mode ?? 'location')
          placementId = null
        } else if (op === 'mergePlacement') {
          const srcPid = requireStr(command, 'placementId')
          const targetPid = requireStr(command, 'targetPlacementId')
          if (rawBeforeCursor === undefined || rawBeforeCursor === null) {
            beforeCursor = { placementId: srcPid, start: 0, end: 0 }
          }
          mergeJoinOffset = await applyMergePlacement(db, srcPid, targetPid)
          mergeTargetPid = targetPid
          placementId = targetPid
        } else if (op === 'duplicatePlacement') {
          const srcPid = requireStr(command, 'placementId')
          const parentPid = command.parentPlacementId
          if (
            parentPid !== undefined &&
            parentPid !== null &&
            (typeof parentPid !== 'string' || !parentPid)
          ) {
            throw new CoreError(400, 'Invalid parentPlacementId')
          }
          const rank = command.rank
          if (rank !== undefined && rank !== null && (typeof rank !== 'string' || !rank)) {
            throw new CoreError(400, 'Invalid rank')
          }
          if (rawBeforeCursor === undefined || rawBeforeCursor === null) {
            beforeCursor = { placementId: srcPid, start: 0, end: 0 }
          }
          const changedNodes = new Set<string>()
          placementId = await duplicatePlacement(db, srcPid, {
            parentPlacementId: parentPid ?? null,
            rank: rank ?? null,
            changedNodes,
            blobStore: opts?.blobStore,
          })
          if (changedNodes.size > 0) {
            await rebuildBacklinksForNodes(db, changedNodes)
          }
        } else if (op === 'instantiateTemplate') {
          const templateNodeId = requireStr(command, 'templateNodeId')
          const parentPid = requireStr(command, 'parentPlacementId')
          const rank = requireStr(command, 'rank')
          const changedNodes = new Set<string>()
          placementId = await instantiateTemplate(db, templateNodeId, parentPid, rank, {
            localDate: command.localDate,
            localTime: command.localTime,
            settings: opts?.settings,
            changedNodes,
            blobStore: opts?.blobStore,
          })
          if (changedNodes.size > 0) {
            await rebuildBacklinksForNodes(db, changedNodes)
          }
        } else if (op === 'sortChildren') {
          const parentPid = requireStr(command, 'parentPlacementId')
          const sortBy = requireStr(command, 'sortBy')
          await sortChildren(db, parentPid, sortBy)
        } else if (op === 'renameTag') {
          const fromTag = requireStr(command, 'fromTag')
          const toTag = requireStr(command, 'toTag')
          const changedNodes = new Set<string>()
          await renameTag(db, fromTag, toTag, { changedNodes })
          if (changedNodes.size > 0) {
            await rebuildBacklinksForNodes(db, changedNodes)
          }
        } else if (op === 'batch') {
          const subCommands = command.commands
          if (!Array.isArray(subCommands)) {
            throw new CoreError(400, 'batch commands must be a list')
          }
          if (subCommands.length > MAX_BATCH_COMMANDS) {
            throw new CoreError(400, `batch exceeds maximum of ${MAX_BATCH_COMMANDS} commands`)
          }
          for (const item of subCommands) {
            if (!isPlainObject(item)) {
              throw new CoreError(400, 'Each batch command must be an object')
            }
            const subCursor = await applySubCommandInCapture(db, item, {
              blobStore: opts?.blobStore,
              settings: opts?.settings,
            })
            if (subCursor !== null) {
              batchLastCursor = subCursor
            }
          }
        }
      })
      forwardDelta = captured.forward
      inverseDelta = captured.inverse
    } else {
      throw new CoreError(400, 'Unknown command')
    }

    let cursor: HistoryCursor = afterCursor
    if (
      op === 'createPlacement' ||
      op === 'splitPlacement' ||
      op === 'createMirror' ||
      op === 'duplicatePlacement' ||
      op === 'instantiateTemplate'
    ) {
      cursor.placementId = placementId
      cursor.start = 0
      cursor.end = 0
    } else if (op === 'mergePlacement' && mergeTargetPid !== null && mergeJoinOffset !== null) {
      cursor.placementId = mergeTargetPid
      cursor.start = mergeJoinOffset
      cursor.end = mergeJoinOffset
    } else if (
      op === 'batch' &&
      (rawCursor === undefined || rawCursor === null) &&
      batchLastCursor !== null
    ) {
      cursor = batchLastCursor
    }

    const recorded = await recordDelta(db, {
      commandName: op as string,
      forwardDelta,
      inverseDelta,
      beforeCursor,
      afterCursor: cursor,
      typingGroup: typingGroup ?? null,
      typingField: op === 'editText' ? 'text' : 'note',
      typingNodeId: typeof command.nodeId === 'string' ? command.nodeId : undefined,
      typingPlacementKey: commandOccurrence(command),
      maxHistory: opts?.maxHistory,
    })

    if (recorded.orphanStorageNames.length > 0) {
      localOrphans.push(...recorded.orphanStorageNames)
    }

    const finalCursor: Cursor = {
      placementId: cursor.placementId as PlacementId | null,
      start: cursor.start,
      end: cursor.end,
      ...(cursor.target !== undefined ? { target: cursor.target } : {}),
    }

    const response: CommandResult = returnDelta
      ? { delta: clientDelta(forwardDelta), cursor: finalCursor }
      : { snapshot: await getWorkspaceSnapshot(db), cursor: finalCursor }

    if (deltaChangedMeta(forwardDelta)) {
      response.refreshMeta = true
    }
    return response
  })

  if (localOrphans.length > 0) {
    if (opts?.orphanStorageNames) {
      opts.orphanStorageNames.push(...localOrphans)
    } else {
      await unlinkOrphanBlobs(opts?.blobStore, localOrphans)
    }
  }

  return result
}

export type { NodeId, PlacementId }
