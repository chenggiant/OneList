/** Row-level delta history capture, restore, coalescing, and pruning for OneList. */

import type {
  BacklinkEntry,
  ChildEdge,
  CommandResult,
  Cursor,
  LayoutMode,
  Node,
  NodeId,
  Placement,
  PlacementId,
  RichText,
  Workspace,
  WorkspaceDelta,
} from '../src/domain.ts'
import { rebuildBacklinksForNode, rebuildBacklinksForNodes } from './backlinks.ts'
import {
  CoreError,
  ROOT_PLACEMENT_ID,
  WORKSPACE_VERSION,
  newId,
  nowIso,
  type BlobStore,
  type SqlParam,
  type SqliteDriver,
} from './driver.ts'

export const DELTA_FORMAT = 'delta' as const
export const DEFAULT_MAX_HISTORY = 500
const CHUNK_SIZE = 500
const TYPING_COALESCE_WINDOW_MS = 700

export type NodeDto = {
  id: NodeId
  text: RichText
  note: RichText
  completedAt: string | null
  layoutMode: LayoutMode
  columnWidth: number | null
  codeLanguage: string | null
  createdAt: string
  updatedAt: string
}

export type EdgeDto = ChildEdge

export type PlacementDto = Placement

export type BacklinkDto = BacklinkEntry

export type AttachmentRecordDto = {
  id: string
  nodeId: string
  filename: string
  mimeType: string
  sizeBytes: number
  storageName: string
  displayWidth: number | null
  imageWidth?: number | null
  imageHeight?: number | null
  createdAt: string
}

export type StarredItemRecordDto = {
  id: string
  kind: 'page' | 'search'
  placementId: string | null
  query: string
  label: string
  rank: number
  createdAt: string
}

export type TagColorRecordDto = {
  tag: string
  color: string
  updatedAt: string
}

export interface HistoryDelta {
  format: typeof DELTA_FORMAT
  nodes: { upsert: NodeDto[]; delete: string[] }
  edges: { upsert: EdgeDto[]; delete: string[] }
  placements: { upsert: PlacementDto[]; delete: string[] }
  backlinks: { deleteSources: string[]; delete: BacklinkDto[]; insert: BacklinkDto[] }
  attachments: { upsert: AttachmentRecordDto[]; delete: string[] }
  starredItems: { upsert: StarredItemRecordDto[]; delete: string[] }
  tagColors: { upsert: TagColorRecordDto[]; delete: string[] }
}

export type HistoryCursor = {
  placementId: string | null
  start: number
  end: number
  target?: 'content' | 'note'
}

export interface RecordDeltaInput {
  commandName: string
  forwardDelta: HistoryDelta
  inverseDelta: HistoryDelta
  beforeCursor?: HistoryCursor
  afterCursor?: HistoryCursor
  typingGroup?: string | null
  typingField?: 'text' | 'note'
  typingNodeId?: string
  typingPlacementKey?: string | null
  maxHistory?: number
}

export interface RecordDeltaResult {
  sequence: number
  coalesced: boolean
  orphanStorageNames: string[]
}

export interface HistoryStatus {
  appliedSequence: number
  totalOperations: number
  canUndo: boolean
  canRedo: boolean
}

export interface HistoryApplyOptions {
  returnDelta?: boolean
}

// ---------------------------------------------------------------------------
// Internal DB row shapes
// ---------------------------------------------------------------------------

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

interface EdgeRow {
  id: string
  parent_node_id: string
  child_node_id: string
  rank: string
}

interface PlacementRow {
  id: string
  parent_placement_id: string | null
  node_id: string | null
  child_edge_id: string | null
  kind: 'root' | 'edge' | 'mirror'
  rank: string
  is_collapsed: number
}

interface BacklinkRow {
  source_node_id: string
  target_node_id: string
  start_offset: number
  end_offset: number
  display_text: string
}

interface AttachmentRow {
  id: string
  node_id: string
  filename: string
  mime_type: string
  size_bytes: number
  storage_name: string
  display_width: number | null
  image_width?: number | null
  image_height?: number | null
  created_at: string
}

interface StarredRow {
  id: string
  kind: 'page' | 'search'
  placement_id: string | null
  query: string
  label: string
  rank: number
  created_at: string
}

interface TagColorRow {
  tag: string
  color: string
  updated_at: string
}

interface DeltaNodeRow extends NodeRow {
  existed: number
}

interface DeltaEdgeRow extends EdgeRow {
  existed: number
}

interface DeltaPlacementRow extends PlacementRow {
  existed: number
}

interface DeltaBacklinkRow extends BacklinkRow {
  seq: number
  action: 'I' | 'D'
}

interface DeltaAttachmentRow extends AttachmentRow {
  existed: number
}

interface DeltaStarredRow extends StarredRow {
  existed: number
}

interface DeltaTagColorRow extends TagColorRow {
  existed: number
}

interface OperationRow {
  sequence: number
  id: string
  command_name: string
  forward_ops_json: string
  inverse_ops_json: string
  before_cursor_json: string
  after_cursor_json: string
  created_at: string
}

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

function* chunks<T>(values: readonly T[], size = CHUNK_SIZE): Generator<T[]> {
  for (let i = 0; i < values.length; i += size) {
    yield values.slice(i, i + size)
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }
  const objA = a as Record<string, unknown>
  const objB = b as Record<string, unknown>
  const keysA = Object.keys(objA)
  const keysB = Object.keys(objB)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false
    if (!deepEqual(objA[key], objB[key])) return false
  }
  return true
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeMaxHistory(maxHistory?: number): number {
  if (maxHistory === undefined || !Number.isFinite(maxHistory)) {
    return DEFAULT_MAX_HISTORY
  }
  return Math.max(1, Math.floor(maxHistory))
}

// ---------------------------------------------------------------------------
// DTO mappers & delta builders
// ---------------------------------------------------------------------------

export function nodeDto(row: NodeRow): NodeDto {
  return {
    id: row.id as NodeId,
    text: JSON.parse(row.text_json) as RichText,
    note: JSON.parse(row.note_json) as RichText,
    completedAt: row.completed_at ?? null,
    layoutMode: row.layout_mode as LayoutMode,
    columnWidth: row.column_width ?? null,
    codeLanguage: row.code_language ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function edgeDto(row: EdgeRow): EdgeDto {
  return {
    id: row.id,
    parentNodeId: row.parent_node_id as NodeId,
    childNodeId: row.child_node_id as NodeId,
    rank: row.rank,
  }
}

export function placementDto(row: PlacementRow): PlacementDto {
  return {
    id: row.id as PlacementId,
    parentPlacementId: (row.parent_placement_id ?? null) as PlacementId | null,
    nodeId: (row.node_id ?? null) as NodeId | null,
    childEdgeId: row.child_edge_id ?? null,
    kind: row.kind,
    rank: row.rank,
    collapsed: Boolean(row.is_collapsed),
  }
}

export function backlinkDto(row: BacklinkRow): BacklinkDto {
  return {
    source_node_id: row.source_node_id as NodeId,
    target_node_id: row.target_node_id as NodeId,
    start_offset: row.start_offset,
    end_offset: row.end_offset,
    display_text: row.display_text,
  }
}

export function attachmentRecordDto(row: AttachmentRow): AttachmentRecordDto {
  return {
    id: row.id,
    nodeId: row.node_id,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    storageName: row.storage_name,
    displayWidth: row.display_width ?? null,
    imageWidth: row.image_width ?? null,
    imageHeight: row.image_height ?? null,
    createdAt: row.created_at,
  }
}

export function starredItemRecordDto(row: StarredRow): StarredItemRecordDto {
  return {
    id: row.id,
    kind: row.kind,
    placementId: row.placement_id ?? null,
    query: row.query,
    label: row.label,
    rank: row.rank,
    createdAt: row.created_at,
  }
}

export function tagColorRecordDto(row: TagColorRow): TagColorRecordDto {
  return {
    tag: row.tag,
    color: row.color,
    updatedAt: row.updated_at,
  }
}

export function emptyDelta(): HistoryDelta {
  return {
    format: DELTA_FORMAT,
    nodes: { upsert: [], delete: [] },
    edges: { upsert: [], delete: [] },
    placements: { upsert: [], delete: [] },
    backlinks: { deleteSources: [], delete: [], insert: [] },
    attachments: { upsert: [], delete: [] },
    starredItems: { upsert: [], delete: [] },
    tagColors: { upsert: [], delete: [] },
  }
}

export function deltaChangedMeta(delta: unknown): boolean {
  if (!isPlainObject(delta)) return false
  const att = delta.attachments
  if (
    isPlainObject(att) &&
    ((Array.isArray(att.upsert) && att.upsert.length > 0) ||
      (Array.isArray(att.delete) && att.delete.length > 0))
  ) {
    return true
  }
  const starred = delta.starredItems
  if (
    isPlainObject(starred) &&
    ((Array.isArray(starred.upsert) && starred.upsert.length > 0) ||
      (Array.isArray(starred.delete) && starred.delete.length > 0))
  ) {
    return true
  }
  const tagColors = delta.tagColors
  if (
    isPlainObject(tagColors) &&
    ((Array.isArray(tagColors.upsert) && tagColors.upsert.length > 0) ||
      (Array.isArray(tagColors.delete) && tagColors.delete.length > 0))
  ) {
    return true
  }
  return false
}

export function extractDeltaStorageNames(payload: unknown): Set<string> {
  const names = new Set<string>()
  if (!isPlainObject(payload)) return names
  const att = payload.attachments
  if (isPlainObject(att) && Array.isArray(att.upsert)) {
    for (const item of att.upsert) {
      if (isPlainObject(item) && typeof item.storageName === 'string' && item.storageName) {
        names.add(item.storageName)
      }
    }
  }
  return names
}

export function clientDelta(delta: HistoryDelta | Record<string, unknown>): WorkspaceDelta {
  const nodes = isPlainObject(delta.nodes)
    ? {
        upsert: Array.isArray(delta.nodes.upsert) ? (delta.nodes.upsert as Node[]) : [],
        delete: Array.isArray(delta.nodes.delete) ? (delta.nodes.delete as NodeId[]) : [],
      }
    : { upsert: [], delete: [] }
  const edges = isPlainObject(delta.edges)
    ? {
        upsert: Array.isArray(delta.edges.upsert) ? (delta.edges.upsert as ChildEdge[]) : [],
        delete: Array.isArray(delta.edges.delete) ? (delta.edges.delete as string[]) : [],
      }
    : { upsert: [], delete: [] }
  const placements = isPlainObject(delta.placements)
    ? {
        upsert: Array.isArray(delta.placements.upsert)
          ? (delta.placements.upsert as Placement[])
          : [],
        delete: Array.isArray(delta.placements.delete)
          ? (delta.placements.delete as PlacementId[])
          : [],
      }
    : { upsert: [], delete: [] }
  return { nodes, edges, placements }
}

export function isDeltaPayload(payload: unknown): payload is HistoryDelta {
  return isPlainObject(payload) && payload.format === DELTA_FORMAT
}

export async function loadNodeDto(db: SqliteDriver, nodeId: string): Promise<NodeDto | null> {
  const row = await db.get<NodeRow>('SELECT * FROM nodes WHERE id = ?', [nodeId])
  return row ? nodeDto(row) : null
}

export async function loadPlacementDto(
  db: SqliteDriver,
  placementId: string,
): Promise<PlacementDto | null> {
  const row = await db.get<PlacementRow>('SELECT * FROM placements WHERE id = ?', [placementId])
  return row ? placementDto(row) : null
}

export async function loadSourceBacklinks(
  db: SqliteDriver,
  sourceNodeId: string,
): Promise<BacklinkDto[]> {
  const rows = await db.all<BacklinkRow>(
    'SELECT source_node_id, target_node_id, start_offset, end_offset, display_text ' +
      'FROM backlinks WHERE source_node_id = ? ' +
      'ORDER BY target_node_id, start_offset',
    [sourceNodeId],
  )
  return rows.map(backlinkDto)
}

export function buildSingleNodeDelta(
  node: NodeDto | null,
  opts?: {
    backlinksSourceId?: string | null
    backlinksInsert?: readonly BacklinkDto[] | null
  },
): HistoryDelta {
  const delta = emptyDelta()
  if (node !== null) {
    delta.nodes.upsert.push(node)
  }
  if (opts?.backlinksSourceId) {
    delta.backlinks.deleteSources.push(opts.backlinksSourceId)
    if (opts.backlinksInsert && opts.backlinksInsert.length > 0) {
      delta.backlinks.insert.push(...opts.backlinksInsert)
    }
  }
  return delta
}

export function buildSinglePlacementDelta(placement: PlacementDto | null): HistoryDelta {
  const delta = emptyDelta()
  if (placement !== null) {
    delta.placements.upsert.push(placement)
  }
  return delta
}

export async function loadWorkspaceSnapshot(db: SqliteDriver): Promise<Workspace> {
  const rootRow = await db.get<{ root_placement_id: string }>(
    'SELECT root_placement_id FROM workspace WHERE singleton = 1',
  )
  const rootPlacementId = (rootRow?.root_placement_id ?? ROOT_PLACEMENT_ID) as PlacementId
  const nodeRows = await db.all<NodeRow>('SELECT * FROM nodes ORDER BY id')
  const placementRows = await db.all<PlacementRow>(
    'SELECT * FROM placements ORDER BY parent_placement_id, rank, id',
  )
  const edgeRows = await db.all<EdgeRow>(
    'SELECT * FROM child_edges ORDER BY parent_node_id, rank, id',
  )
  return {
    version: WORKSPACE_VERSION,
    rootPlacementId,
    nodes: nodeRows.map(nodeDto),
    placements: placementRows.map(placementDto),
    edges: edgeRows.map(edgeDto),
  }
}

export async function historyPayload(db: SqliteDriver, workspace: Workspace): Promise<string> {
  const links = await db.all<BacklinkRow>(
    'SELECT source_node_id, target_node_id, start_offset, end_offset, display_text FROM backlinks',
  )
  return JSON.stringify({ ...workspace, backlinks: links })
}

// ---------------------------------------------------------------------------
// Topological placement ordering
// ---------------------------------------------------------------------------

function orderPlacementsParentFirst(placements: PlacementDto[]): PlacementDto[] {
  if (placements.length <= 1) return placements
  const ids = new Set<string>(placements.map(p => p.id))
  const ordered: PlacementDto[] = []
  const ready = new Set<string>()
  let remaining = [...placements]
  while (remaining.length > 0) {
    const nextRemaining: PlacementDto[] = []
    let progressed = false
    for (const placement of remaining) {
      const parent = placement.parentPlacementId
      if (!parent || parent === ROOT_PLACEMENT_ID || !ids.has(parent) || ready.has(parent)) {
        ordered.push(placement)
        ready.add(placement.id)
        progressed = true
      } else {
        nextRemaining.push(placement)
      }
    }
    if (!progressed) {
      ordered.push(...nextRemaining)
      break
    }
    remaining = nextRemaining
  }
  return ordered
}

function orderPlacementDeletesDeepestFirst(
  items: ReadonlyArray<readonly [string, string | null]>,
): string[] {
  if (items.length <= 1) return items.map(item => item[0])
  const parentById = new Map<string, string | null>(items)
  const remaining = new Set<string>(parentById.keys())
  const ordered: string[] = []
  while (remaining.size > 0) {
    const referencedParents = new Set<string>()
    for (const pid of remaining) {
      const parent = parentById.get(pid)
      if (parent && remaining.has(parent)) {
        referencedParents.add(parent)
      }
    }
    const leaves: string[] = []
    for (const pid of remaining) {
      if (!referencedParents.has(pid)) {
        leaves.push(pid)
      }
    }
    if (leaves.length === 0) {
      ordered.push(...[...remaining].sort())
      break
    }
    leaves.sort()
    ordered.push(...leaves)
    for (const pid of leaves) {
      remaining.delete(pid)
    }
  }
  return ordered
}

// ---------------------------------------------------------------------------
// Temp-trigger delta capture
// ---------------------------------------------------------------------------

const CAPTURE_SETUP: readonly string[] = [
  `CREATE TEMP TABLE _lt_delta_nodes (
    id TEXT PRIMARY KEY,
    existed INTEGER NOT NULL,
    text_json TEXT,
    note_json TEXT,
    completed_at TEXT,
    layout_mode TEXT,
    column_width INTEGER,
    code_language TEXT,
    created_at TEXT,
    updated_at TEXT
  )`,
  `CREATE TEMP TABLE _lt_delta_edges (
    id TEXT PRIMARY KEY,
    existed INTEGER NOT NULL,
    parent_node_id TEXT,
    child_node_id TEXT,
    rank TEXT
  )`,
  `CREATE TEMP TABLE _lt_delta_placements (
    id TEXT PRIMARY KEY,
    existed INTEGER NOT NULL,
    parent_placement_id TEXT,
    node_id TEXT,
    child_edge_id TEXT,
    kind TEXT,
    rank TEXT,
    is_collapsed INTEGER
  )`,
  `CREATE TEMP TABLE _lt_delta_backlinks (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    action TEXT NOT NULL,
    source_node_id TEXT NOT NULL,
    target_node_id TEXT NOT NULL,
    start_offset INTEGER NOT NULL,
    end_offset INTEGER NOT NULL,
    display_text TEXT NOT NULL
  )`,
  `CREATE TEMP TABLE _lt_delta_attachments (
    id TEXT PRIMARY KEY,
    existed INTEGER NOT NULL,
    node_id TEXT,
    filename TEXT,
    mime_type TEXT,
    size_bytes INTEGER,
    storage_name TEXT,
    display_width INTEGER,
    image_width INTEGER,
    image_height INTEGER,
    created_at TEXT
  )`,
  `CREATE TEMP TABLE _lt_delta_starred_items (
    id TEXT PRIMARY KEY,
    existed INTEGER NOT NULL,
    kind TEXT,
    placement_id TEXT,
    query TEXT,
    label TEXT,
    rank INTEGER,
    created_at TEXT
  )`,
  `CREATE TEMP TABLE _lt_delta_tag_colors (
    tag TEXT PRIMARY KEY,
    existed INTEGER NOT NULL,
    color TEXT,
    updated_at TEXT
  )`,
  `CREATE TEMP TRIGGER _lt_trg_nodes_i AFTER INSERT ON main.nodes BEGIN
    INSERT OR IGNORE INTO _lt_delta_nodes(id, existed) VALUES (NEW.id, 0);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_nodes_u BEFORE UPDATE ON main.nodes BEGIN
    INSERT OR IGNORE INTO _lt_delta_nodes(id, existed, text_json, note_json, completed_at, layout_mode, column_width, code_language, created_at, updated_at)
    VALUES (OLD.id, 1, OLD.text_json, OLD.note_json, OLD.completed_at, OLD.layout_mode, OLD.column_width, OLD.code_language, OLD.created_at, OLD.updated_at);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_nodes_d BEFORE DELETE ON main.nodes BEGIN
    INSERT OR IGNORE INTO _lt_delta_nodes(id, existed, text_json, note_json, completed_at, layout_mode, column_width, code_language, created_at, updated_at)
    VALUES (OLD.id, 1, OLD.text_json, OLD.note_json, OLD.completed_at, OLD.layout_mode, OLD.column_width, OLD.code_language, OLD.created_at, OLD.updated_at);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_edges_i AFTER INSERT ON main.child_edges BEGIN
    INSERT OR IGNORE INTO _lt_delta_edges(id, existed) VALUES (NEW.id, 0);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_edges_u BEFORE UPDATE ON main.child_edges BEGIN
    INSERT OR IGNORE INTO _lt_delta_edges(id, existed, parent_node_id, child_node_id, rank)
    VALUES (OLD.id, 1, OLD.parent_node_id, OLD.child_node_id, OLD.rank);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_edges_d BEFORE DELETE ON main.child_edges BEGIN
    INSERT OR IGNORE INTO _lt_delta_edges(id, existed, parent_node_id, child_node_id, rank)
    VALUES (OLD.id, 1, OLD.parent_node_id, OLD.child_node_id, OLD.rank);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_placements_i AFTER INSERT ON main.placements BEGIN
    INSERT OR IGNORE INTO _lt_delta_placements(id, existed) VALUES (NEW.id, 0);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_placements_u BEFORE UPDATE ON main.placements BEGIN
    INSERT OR IGNORE INTO _lt_delta_placements(id, existed, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed)
    VALUES (OLD.id, 1, OLD.parent_placement_id, OLD.node_id, OLD.child_edge_id, OLD.kind, OLD.rank, OLD.is_collapsed);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_placements_d BEFORE DELETE ON main.placements BEGIN
    INSERT OR IGNORE INTO _lt_delta_placements(id, existed, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed)
    VALUES (OLD.id, 1, OLD.parent_placement_id, OLD.node_id, OLD.child_edge_id, OLD.kind, OLD.rank, OLD.is_collapsed);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_backlinks_i AFTER INSERT ON main.backlinks BEGIN
    INSERT INTO _lt_delta_backlinks(action, source_node_id, target_node_id, start_offset, end_offset, display_text)
    VALUES ('I', NEW.source_node_id, NEW.target_node_id, NEW.start_offset, NEW.end_offset, NEW.display_text);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_backlinks_d BEFORE DELETE ON main.backlinks BEGIN
    INSERT INTO _lt_delta_backlinks(action, source_node_id, target_node_id, start_offset, end_offset, display_text)
    VALUES ('D', OLD.source_node_id, OLD.target_node_id, OLD.start_offset, OLD.end_offset, OLD.display_text);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_backlinks_u BEFORE UPDATE ON main.backlinks BEGIN
    INSERT INTO _lt_delta_backlinks(action, source_node_id, target_node_id, start_offset, end_offset, display_text)
    VALUES ('D', OLD.source_node_id, OLD.target_node_id, OLD.start_offset, OLD.end_offset, OLD.display_text);
    INSERT INTO _lt_delta_backlinks(action, source_node_id, target_node_id, start_offset, end_offset, display_text)
    VALUES ('I', NEW.source_node_id, NEW.target_node_id, NEW.start_offset, NEW.end_offset, NEW.display_text);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_attachments_i AFTER INSERT ON main.attachments BEGIN
    INSERT OR IGNORE INTO _lt_delta_attachments(id, existed) VALUES (NEW.id, 0);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_attachments_u BEFORE UPDATE ON main.attachments BEGIN
    INSERT OR IGNORE INTO _lt_delta_attachments(id, existed, node_id, filename, mime_type, size_bytes, storage_name, display_width, image_width, image_height, created_at)
    VALUES (OLD.id, 1, OLD.node_id, OLD.filename, OLD.mime_type, OLD.size_bytes, OLD.storage_name, OLD.display_width, OLD.image_width, OLD.image_height, OLD.created_at);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_attachments_d BEFORE DELETE ON main.attachments BEGIN
    INSERT OR IGNORE INTO _lt_delta_attachments(id, existed, node_id, filename, mime_type, size_bytes, storage_name, display_width, image_width, image_height, created_at)
    VALUES (OLD.id, 1, OLD.node_id, OLD.filename, OLD.mime_type, OLD.size_bytes, OLD.storage_name, OLD.display_width, OLD.image_width, OLD.image_height, OLD.created_at);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_starred_i AFTER INSERT ON main.starred_items BEGIN
    INSERT OR IGNORE INTO _lt_delta_starred_items(id, existed) VALUES (NEW.id, 0);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_starred_u BEFORE UPDATE ON main.starred_items BEGIN
    INSERT OR IGNORE INTO _lt_delta_starred_items(id, existed, kind, placement_id, query, label, rank, created_at)
    VALUES (OLD.id, 1, OLD.kind, OLD.placement_id, OLD.query, OLD.label, OLD.rank, OLD.created_at);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_starred_d BEFORE DELETE ON main.starred_items BEGIN
    INSERT OR IGNORE INTO _lt_delta_starred_items(id, existed, kind, placement_id, query, label, rank, created_at)
    VALUES (OLD.id, 1, OLD.kind, OLD.placement_id, OLD.query, OLD.label, OLD.rank, OLD.created_at);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_tag_colors_i AFTER INSERT ON main.tag_colors BEGIN
    INSERT OR IGNORE INTO _lt_delta_tag_colors(tag, existed) VALUES (NEW.tag, 0);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_tag_colors_u BEFORE UPDATE ON main.tag_colors BEGIN
    INSERT OR IGNORE INTO _lt_delta_tag_colors(tag, existed, color, updated_at)
    VALUES (OLD.tag, 1, OLD.color, OLD.updated_at);
  END`,
  `CREATE TEMP TRIGGER _lt_trg_tag_colors_d BEFORE DELETE ON main.tag_colors BEGIN
    INSERT OR IGNORE INTO _lt_delta_tag_colors(tag, existed, color, updated_at)
    VALUES (OLD.tag, 1, OLD.color, OLD.updated_at);
  END`,
]

const CAPTURE_TEARDOWN: readonly string[] = [
  'DROP TRIGGER IF EXISTS temp._lt_trg_nodes_i',
  'DROP TRIGGER IF EXISTS temp._lt_trg_nodes_u',
  'DROP TRIGGER IF EXISTS temp._lt_trg_nodes_d',
  'DROP TRIGGER IF EXISTS temp._lt_trg_edges_i',
  'DROP TRIGGER IF EXISTS temp._lt_trg_edges_u',
  'DROP TRIGGER IF EXISTS temp._lt_trg_edges_d',
  'DROP TRIGGER IF EXISTS temp._lt_trg_placements_i',
  'DROP TRIGGER IF EXISTS temp._lt_trg_placements_u',
  'DROP TRIGGER IF EXISTS temp._lt_trg_placements_d',
  'DROP TRIGGER IF EXISTS temp._lt_trg_backlinks_i',
  'DROP TRIGGER IF EXISTS temp._lt_trg_backlinks_d',
  'DROP TRIGGER IF EXISTS temp._lt_trg_backlinks_u',
  'DROP TRIGGER IF EXISTS temp._lt_trg_attachments_i',
  'DROP TRIGGER IF EXISTS temp._lt_trg_attachments_u',
  'DROP TRIGGER IF EXISTS temp._lt_trg_attachments_d',
  'DROP TRIGGER IF EXISTS temp._lt_trg_starred_i',
  'DROP TRIGGER IF EXISTS temp._lt_trg_starred_u',
  'DROP TRIGGER IF EXISTS temp._lt_trg_starred_d',
  'DROP TRIGGER IF EXISTS temp._lt_trg_tag_colors_i',
  'DROP TRIGGER IF EXISTS temp._lt_trg_tag_colors_u',
  'DROP TRIGGER IF EXISTS temp._lt_trg_tag_colors_d',
  'DROP TABLE IF EXISTS temp._lt_delta_nodes',
  'DROP TABLE IF EXISTS temp._lt_delta_edges',
  'DROP TABLE IF EXISTS temp._lt_delta_placements',
  'DROP TABLE IF EXISTS temp._lt_delta_backlinks',
  'DROP TABLE IF EXISTS temp._lt_delta_attachments',
  'DROP TABLE IF EXISTS temp._lt_delta_starred_items',
  'DROP TABLE IF EXISTS temp._lt_delta_tag_colors',
]

async function teardownCapture(db: SqliteDriver): Promise<void> {
  for (const statement of CAPTURE_TEARDOWN) {
    await db.exec(statement)
  }
}

async function fetchRowsByIds<T extends { id: string }>(
  db: SqliteDriver,
  table: string,
  ids: readonly string[],
): Promise<Map<string, T>> {
  const result = new Map<string, T>()
  for (const chunk of chunks(ids)) {
    const placeholders = chunk.map(() => '?').join(',')
    const rows = await db.all<T>(`SELECT * FROM ${table} WHERE id IN (${placeholders})`, chunk)
    for (const row of rows) {
      result.set(row.id, row)
    }
  }
  return result
}

async function finalizeCapture(
  db: SqliteDriver,
): Promise<{ forward: HistoryDelta; inverse: HistoryDelta }> {
  const forward = emptyDelta()
  const inverse = emptyDelta()

  // Nodes
  const nodeChanges = await db.all<DeltaNodeRow>('SELECT * FROM _lt_delta_nodes')
  if (nodeChanges.length > 0) {
    const afterNodes = await fetchRowsByIds<NodeRow>(
      db,
      'nodes',
      nodeChanges.map(r => r.id),
    )
    for (const row of nodeChanges) {
      const nid = row.id
      const before = row.existed ? nodeDto(row) : null
      const afterRow = afterNodes.get(nid)
      const after = afterRow ? nodeDto(afterRow) : null
      if (deepEqual(before, after)) continue
      if (after !== null) {
        forward.nodes.upsert.push(after)
      } else {
        forward.nodes.delete.push(nid)
      }
      if (before !== null) {
        inverse.nodes.upsert.push(before)
      } else {
        inverse.nodes.delete.push(nid)
      }
    }
  }

  // Child edges
  const edgeChanges = await db.all<DeltaEdgeRow>('SELECT * FROM _lt_delta_edges')
  if (edgeChanges.length > 0) {
    const afterEdges = await fetchRowsByIds<EdgeRow>(
      db,
      'child_edges',
      edgeChanges.map(r => r.id),
    )
    for (const row of edgeChanges) {
      const eid = row.id
      const before = row.existed ? edgeDto(row) : null
      const afterRow = afterEdges.get(eid)
      const after = afterRow ? edgeDto(afterRow) : null
      if (deepEqual(before, after)) continue
      if (after !== null) {
        forward.edges.upsert.push(after)
      } else {
        forward.edges.delete.push(eid)
      }
      if (before !== null) {
        inverse.edges.upsert.push(before)
      } else {
        inverse.edges.delete.push(eid)
      }
    }
  }

  // Placements
  const placementChanges = await db.all<DeltaPlacementRow>('SELECT * FROM _lt_delta_placements')
  if (placementChanges.length > 0) {
    const afterPlacements = await fetchRowsByIds<PlacementRow>(
      db,
      'placements',
      placementChanges.map(r => r.id),
    )
    const forwardUpserts: PlacementDto[] = []
    const inverseUpserts: PlacementDto[] = []
    const forwardDeletes: Array<readonly [string, string | null]> = []
    const inverseDeletes: Array<readonly [string, string | null]> = []

    for (const row of placementChanges) {
      const pid = row.id
      if (pid === ROOT_PLACEMENT_ID) continue
      const before = row.existed ? placementDto(row) : null
      const afterRow = afterPlacements.get(pid)
      const after = afterRow ? placementDto(afterRow) : null
      if (deepEqual(before, after)) continue
      if (after !== null) {
        forwardUpserts.push(after)
      } else {
        forwardDeletes.push([pid, before ? before.parentPlacementId : null])
      }
      if (before !== null) {
        inverseUpserts.push(before)
      } else {
        inverseDeletes.push([pid, after ? after.parentPlacementId : null])
      }
    }
    forward.placements.upsert = orderPlacementsParentFirst(forwardUpserts)
    inverse.placements.upsert = orderPlacementsParentFirst(inverseUpserts)
    forward.placements.delete = orderPlacementDeletesDeepestFirst(forwardDeletes)
    inverse.placements.delete = orderPlacementDeletesDeepestFirst(inverseDeletes)
  }

  // Backlinks
  const blEvents = await db.all<DeltaBacklinkRow>(
    'SELECT * FROM _lt_delta_backlinks ORDER BY seq',
  )
  if (blEvents.length > 0) {
    const beforeByKey = new Map<string, BacklinkDto | null>()
    const sourceIdSet = new Set<string>()
    for (const ev of blEvents) {
      const key = `${ev.source_node_id}\0${ev.target_node_id}\0${ev.start_offset}`
      sourceIdSet.add(ev.source_node_id)
      if (!beforeByKey.has(key)) {
        beforeByKey.set(key, ev.action === 'D' ? backlinkDto(ev) : null)
      }
    }
    const afterByKey = new Map<string, BacklinkDto>()
    for (const chunk of chunks([...sourceIdSet])) {
      const placeholders = chunk.map(() => '?').join(',')
      const rows = await db.all<BacklinkRow>(
        `SELECT source_node_id, target_node_id, start_offset, end_offset, display_text ` +
          `FROM backlinks WHERE source_node_id IN (${placeholders})`,
        chunk,
      )
      for (const row of rows) {
        const key = `${row.source_node_id}\0${row.target_node_id}\0${row.start_offset}`
        if (beforeByKey.has(key)) {
          afterByKey.set(key, backlinkDto(row))
        }
      }
    }
    for (const [key, before] of beforeByKey.entries()) {
      const after = afterByKey.get(key) ?? null
      if (deepEqual(before, after)) continue
      if (before !== null) {
        forward.backlinks.delete.push(before)
        inverse.backlinks.insert.push(before)
      }
      if (after !== null) {
        forward.backlinks.insert.push(after)
        inverse.backlinks.delete.push(after)
      }
    }
  }

  // Attachments
  const attachmentChanges = await db.all<DeltaAttachmentRow>(
    'SELECT * FROM _lt_delta_attachments',
  )
  if (attachmentChanges.length > 0) {
    const afterAttachments = await fetchRowsByIds<AttachmentRow>(
      db,
      'attachments',
      attachmentChanges.map(r => r.id),
    )
    for (const row of attachmentChanges) {
      const aid = row.id
      const before = row.existed ? attachmentRecordDto(row) : null
      const afterRow = afterAttachments.get(aid)
      const after = afterRow ? attachmentRecordDto(afterRow) : null
      if (deepEqual(before, after)) continue
      if (after !== null) {
        forward.attachments.upsert.push(after)
      } else {
        forward.attachments.delete.push(aid)
      }
      if (before !== null) {
        inverse.attachments.upsert.push(before)
      } else {
        inverse.attachments.delete.push(aid)
      }
    }
  }

  // Starred items
  const starredChanges = await db.all<DeltaStarredRow>('SELECT * FROM _lt_delta_starred_items')
  if (starredChanges.length > 0) {
    const afterStarred = await fetchRowsByIds<StarredRow>(
      db,
      'starred_items',
      starredChanges.map(r => r.id),
    )
    for (const row of starredChanges) {
      const sid = row.id
      const before = row.existed ? starredItemRecordDto(row) : null
      const afterRow = afterStarred.get(sid)
      const after = afterRow ? starredItemRecordDto(afterRow) : null
      if (deepEqual(before, after)) continue
      if (after !== null) {
        forward.starredItems.upsert.push(after)
      } else {
        forward.starredItems.delete.push(sid)
      }
      if (before !== null) {
        inverse.starredItems.upsert.push(before)
      } else {
        inverse.starredItems.delete.push(sid)
      }
    }
  }

  // Tag colors
  const tagColorChanges = await db.all<DeltaTagColorRow>('SELECT * FROM _lt_delta_tag_colors')
  if (tagColorChanges.length > 0) {
    const changedTags = tagColorChanges.map(r => r.tag)
    const afterTagColors = new Map<string, TagColorRow>()
    for (const chunk of chunks(changedTags)) {
      const placeholders = chunk.map(() => '?').join(',')
      const rows = await db.all<TagColorRow>(
        `SELECT * FROM tag_colors WHERE tag IN (${placeholders})`,
        chunk,
      )
      for (const row of rows) {
        afterTagColors.set(row.tag, row)
      }
    }
    for (const row of tagColorChanges) {
      const tagKey = row.tag
      const before = row.existed ? tagColorRecordDto(row) : null
      const afterRow = afterTagColors.get(tagKey)
      const after = afterRow ? tagColorRecordDto(afterRow) : null
      if (deepEqual(before, after)) continue
      if (after !== null) {
        forward.tagColors.upsert.push(after)
      } else {
        forward.tagColors.delete.push(tagKey)
      }
      if (before !== null) {
        inverse.tagColors.upsert.push(before)
      } else {
        inverse.tagColors.delete.push(tagKey)
      }
    }
  }

  return { forward, inverse }
}

/**
 * Capture exact forward and inverse row-level deltas for mutations performed inside `fn`.
 * Must be called within an active write transaction.
 */
export async function captureDelta<T>(
  db: SqliteDriver,
  fn: () => Promise<T>,
): Promise<{ result: T; forward: HistoryDelta; inverse: HistoryDelta }> {
  await teardownCapture(db)
  for (const statement of CAPTURE_SETUP) {
    await db.exec(statement)
  }
  let caughtError: unknown = null
  let hasError = false
  try {
    const result = await fn()
    const { forward, inverse } = await finalizeCapture(db)
    return { result, forward, inverse }
  } catch (err) {
    hasError = true
    caughtError = err
    throw err
  } finally {
    if (hasError) {
      try {
        await teardownCapture(db)
      } catch {
        // Preserve original error if transaction is already aborting.
        void caughtError
      }
    } else {
      await teardownCapture(db)
    }
  }
}

// ---------------------------------------------------------------------------
// Applying deltas and legacy snapshots
// ---------------------------------------------------------------------------

async function deletePlacementIdsDeepestFirst(
  db: SqliteDriver,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return
  const uniqueIds = [...new Set(ids)].filter(pid => pid && pid !== ROOT_PLACEMENT_ID)
  if (uniqueIds.length === 0) return
  const parentEntries: Array<readonly [string, string | null]> = []
  for (const chunk of chunks(uniqueIds)) {
    const placeholders = chunk.map(() => '?').join(',')
    const rows = await db.all<{ id: string; parent_placement_id: string | null }>(
      `SELECT id, parent_placement_id FROM placements WHERE id IN (${placeholders})`,
      chunk,
    )
    for (const row of rows) {
      parentEntries.push([row.id, row.parent_placement_id])
    }
  }
  const ordered = orderPlacementDeletesDeepestFirst(parentEntries)
  for (const pid of ordered) {
    await db.run('DELETE FROM placements WHERE id = ?', [pid])
  }
}

export async function applyDelta(
  db: SqliteDriver,
  delta: HistoryDelta | Record<string, unknown>,
): Promise<void> {
  const timestamp = nowIso()
  const raw = delta as Record<string, unknown>
  const hasBacklinksField = 'backlinks' in raw
  const backlinksDelta =
    hasBacklinksField && isPlainObject(raw.backlinks) ? raw.backlinks : null

  // 1. Backlink deletions (before node deletions).
  if (backlinksDelta !== null) {
    const deleteSources = Array.isArray(backlinksDelta.deleteSources)
      ? (backlinksDelta.deleteSources as string[])
      : []
    for (const chunk of chunks(deleteSources)) {
      const placeholders = chunk.map(() => '?').join(',')
      await db.run(`DELETE FROM backlinks WHERE source_node_id IN (${placeholders})`, chunk)
    }
    const deleteRows = Array.isArray(backlinksDelta.delete)
      ? (backlinksDelta.delete as BacklinkDto[])
      : []
    for (const row of deleteRows) {
      await db.run(
        'DELETE FROM backlinks WHERE source_node_id = ? AND target_node_id = ? AND start_offset = ?',
        [row.source_node_id, row.target_node_id, row.start_offset],
      )
    }
  }

  // 1b. Starred item & attachment deletions (before node/placement deletions).
  const starredSection = isPlainObject(raw.starredItems) ? raw.starredItems : null
  const starredDeletes =
    starredSection && Array.isArray(starredSection.delete)
      ? (starredSection.delete as string[])
      : []
  for (const chunk of chunks(starredDeletes)) {
    const placeholders = chunk.map(() => '?').join(',')
    await db.run(`DELETE FROM starred_items WHERE id IN (${placeholders})`, chunk)
  }

  const attachmentsSection = isPlainObject(raw.attachments) ? raw.attachments : null
  const attachmentDeletes =
    attachmentsSection && Array.isArray(attachmentsSection.delete)
      ? (attachmentsSection.delete as string[])
      : []
  for (const chunk of chunks(attachmentDeletes)) {
    const placeholders = chunk.map(() => '?').join(',')
    await db.run(`DELETE FROM attachments WHERE id IN (${placeholders})`, chunk)
  }

  // 2. Structural deletions in child-before-parent order.
  const placementsSection = isPlainObject(raw.placements) ? raw.placements : null
  const placementDeletes =
    placementsSection && Array.isArray(placementsSection.delete)
      ? (placementsSection.delete as string[])
      : []
  if (placementDeletes.length > 0) {
    await deletePlacementIdsDeepestFirst(db, placementDeletes)
  }

  const edgesSection = isPlainObject(raw.edges) ? raw.edges : null
  const edgeDeletes =
    edgesSection && Array.isArray(edgesSection.delete) ? (edgesSection.delete as string[]) : []
  for (const chunk of chunks(edgeDeletes)) {
    const placeholders = chunk.map(() => '?').join(',')
    await db.run(`DELETE FROM child_edges WHERE id IN (${placeholders})`, chunk)
  }

  const nodesSection = isPlainObject(raw.nodes) ? raw.nodes : null
  const nodeDeletes =
    nodesSection && Array.isArray(nodesSection.delete) ? (nodesSection.delete as string[]) : []
  for (const chunk of chunks(nodeDeletes)) {
    const placeholders = chunk.map(() => '?').join(',')
    if (!hasBacklinksField) {
      await db.run(
        `DELETE FROM backlinks WHERE source_node_id IN (${placeholders}) ` +
          `OR target_node_id IN (${placeholders})`,
        [...chunk, ...chunk],
      )
    }
    await db.run(`DELETE FROM nodes WHERE id IN (${placeholders})`, chunk)
  }

  // 3. Node upserts.
  const nodeUpserts =
    nodesSection && Array.isArray(nodesSection.upsert) ? (nodesSection.upsert as NodeDto[]) : []
  for (const node of nodeUpserts) {
    await db.run(
      'INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, column_width, code_language, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET ' +
        'text_json = excluded.text_json, ' +
        'note_json = excluded.note_json, ' +
        'completed_at = excluded.completed_at, ' +
        'layout_mode = excluded.layout_mode, ' +
        'column_width = excluded.column_width, ' +
        'code_language = excluded.code_language, ' +
        'created_at = excluded.created_at, ' +
        'updated_at = excluded.updated_at',
      [
        node.id,
        JSON.stringify(node.text),
        JSON.stringify(node.note),
        node.completedAt ?? null,
        node.layoutMode ?? 'list',
        node.columnWidth ?? null,
        node.codeLanguage ?? null,
        node.createdAt || timestamp,
        node.updatedAt || timestamp,
      ],
    )
  }

  // 4. Child edge upserts (park ranks if updating multiple to avoid UNIQUE collisions).
  const edgeUpserts =
    edgesSection && Array.isArray(edgesSection.upsert) ? (edgesSection.upsert as EdgeDto[]) : []
  if (edgeUpserts.length > 0) {
    if (edgeUpserts.length > 1) {
      const edgeIds = edgeUpserts.map(edge => edge.id)
      for (const chunk of chunks(edgeIds)) {
        const placeholders = chunk.map(() => '?').join(',')
        await db.run(
          `UPDATE child_edges SET rank = '__tmp_r_' || id WHERE id IN (${placeholders})`,
          chunk,
        )
      }
    }
    for (const edge of edgeUpserts) {
      await db.run(
        'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT(id) DO UPDATE SET ' +
          'parent_node_id = excluded.parent_node_id, ' +
          'child_node_id = excluded.child_node_id, ' +
          'rank = excluded.rank, ' +
          'updated_at = excluded.updated_at',
        [edge.id, edge.parentNodeId, edge.childNodeId, edge.rank, timestamp, timestamp],
      )
    }
  }

  // 5. Placement upserts in parent-before-child order.
  const rawPlacementUpserts =
    placementsSection && Array.isArray(placementsSection.upsert)
      ? (placementsSection.upsert as PlacementDto[])
      : []
  const placementUpserts = rawPlacementUpserts.filter(p => p.kind !== 'root')
  if (placementUpserts.length > 0) {
    const upsertIds = new Set<string>(placementUpserts.map(p => p.id))
    const existingIds = new Set<string>()
    for (const chunk of chunks([...upsertIds])) {
      const placeholders = chunk.map(() => '?').join(',')
      const rows = await db.all<{ id: string }>(
        `SELECT id FROM placements WHERE id IN (${placeholders})`,
        chunk,
      )
      for (const row of rows) {
        existingIds.add(row.id)
      }
    }
    if (existingIds.size > 0 && placementUpserts.length > 1) {
      for (const chunk of chunks([...existingIds])) {
        const placeholders = chunk.map(() => '?').join(',')
        await db.run(
          `UPDATE placements SET rank = '__tmp_r_' || id WHERE id IN (${placeholders})`,
          chunk,
        )
      }
    }
    const ready = new Set<string>(existingIds)
    let remaining = [...placementUpserts]
    while (remaining.length > 0) {
      const nextRemaining: PlacementDto[] = []
      const batch: PlacementDto[] = []
      for (const placement of remaining) {
        const parent = placement.parentPlacementId
        if (!parent || parent === ROOT_PLACEMENT_ID || !upsertIds.has(parent) || ready.has(parent)) {
          batch.push(placement)
        } else {
          nextRemaining.push(placement)
        }
      }
      if (batch.length === 0) {
        throw new CoreError(500, 'History contains a placement cycle')
      }
      for (const placement of batch) {
        await db.run(
          'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, ' +
            'is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
            'ON CONFLICT(id) DO UPDATE SET ' +
            'parent_placement_id = excluded.parent_placement_id, ' +
            'node_id = excluded.node_id, ' +
            'child_edge_id = excluded.child_edge_id, ' +
            'kind = excluded.kind, ' +
            'rank = excluded.rank, ' +
            'is_collapsed = excluded.is_collapsed, ' +
            'updated_at = excluded.updated_at',
          [
            placement.id,
            placement.parentPlacementId,
            placement.nodeId,
            placement.childEdgeId ?? null,
            placement.kind,
            placement.rank,
            placement.collapsed ? 1 : 0,
            timestamp,
            timestamp,
          ],
        )
        ready.add(placement.id)
      }
      remaining = nextRemaining
    }
  }

  // 6. Backlink insertions (or rebuild if backlinks field was omitted).
  if (backlinksDelta !== null) {
    const insertRows = Array.isArray(backlinksDelta.insert)
      ? (backlinksDelta.insert as BacklinkDto[])
      : []
    for (const row of insertRows) {
      await db.run(
        'INSERT OR REPLACE INTO backlinks(source_node_id, target_node_id, start_offset, ' +
          'end_offset, display_text) VALUES (?, ?, ?, ?, ?)',
        [
          row.source_node_id,
          row.target_node_id,
          row.start_offset,
          row.end_offset,
          row.display_text,
        ],
      )
    }
  } else if (nodeUpserts.length > 0) {
    await rebuildBacklinksForNodes(
      db,
      nodeUpserts.map(n => n.id),
    )
  }

  // 7. Attachment, starred item, and tag color upserts (after nodes and placements exist).
  const attachmentUpserts =
    attachmentsSection && Array.isArray(attachmentsSection.upsert)
      ? (attachmentsSection.upsert as AttachmentRecordDto[])
      : []
  for (const att of attachmentUpserts) {
    await db.run(
      'INSERT INTO attachments(id, node_id, filename, mime_type, size_bytes, ' +
        'storage_name, display_width, image_width, image_height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET ' +
        'node_id = excluded.node_id, ' +
        'filename = excluded.filename, ' +
        'mime_type = excluded.mime_type, ' +
        'size_bytes = excluded.size_bytes, ' +
        'storage_name = excluded.storage_name, ' +
        'display_width = excluded.display_width, ' +
        'image_width = excluded.image_width, ' +
        'image_height = excluded.image_height, ' +
        'created_at = excluded.created_at',
      [
        att.id,
        att.nodeId,
        att.filename,
        att.mimeType,
        att.sizeBytes,
        att.storageName,
        att.displayWidth ?? null,
        att.imageWidth ?? null,
        att.imageHeight ?? null,
        att.createdAt || timestamp,
      ],
    )
  }

  const starredUpserts =
    starredSection && Array.isArray(starredSection.upsert)
      ? (starredSection.upsert as StarredItemRecordDto[])
      : []
  for (const item of starredUpserts) {
    await db.run(
      'INSERT INTO starred_items(id, kind, placement_id, query, label, rank, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET ' +
        'kind = excluded.kind, ' +
        'placement_id = excluded.placement_id, ' +
        'query = excluded.query, ' +
        'label = excluded.label, ' +
        'rank = excluded.rank, ' +
        'created_at = excluded.created_at',
      [
        item.id,
        item.kind,
        item.placementId ?? null,
        item.query ?? '',
        item.label ?? '',
        item.rank ?? 0,
        item.createdAt || timestamp,
      ],
    )
  }

  const tagColorsSection = isPlainObject(raw.tagColors) ? raw.tagColors : null
  const tagColorDeletes =
    tagColorsSection && Array.isArray(tagColorsSection.delete)
      ? (tagColorsSection.delete as string[])
      : []
  for (const chunk of chunks(tagColorDeletes)) {
    const placeholders = chunk.map(() => '?').join(',')
    await db.run(`DELETE FROM tag_colors WHERE tag IN (${placeholders})`, chunk)
  }

  const tagColorUpserts =
    tagColorsSection && Array.isArray(tagColorsSection.upsert)
      ? (tagColorsSection.upsert as TagColorRecordDto[])
      : []
  for (const entry of tagColorUpserts) {
    await db.run(
      'INSERT INTO tag_colors(tag, color, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(tag) DO UPDATE SET ' +
        'color = excluded.color, ' +
        'updated_at = excluded.updated_at',
      [entry.tag, entry.color, entry.updatedAt || timestamp],
    )
  }
}

export async function restoreSnapshot(
  db: SqliteDriver,
  data: Record<string, unknown>,
): Promise<void> {
  await db.run("DELETE FROM placements WHERE kind <> 'root'")
  await db.run('DELETE FROM child_edges')
  await db.run('DELETE FROM nodes')
  const timestamp = nowIso()

  const nodes = Array.isArray(data.nodes) ? (data.nodes as NodeDto[]) : []
  for (const node of nodes) {
    await db.run(
      'INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, column_width, code_language, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        node.id,
        JSON.stringify(node.text),
        JSON.stringify(node.note),
        node.completedAt ?? null,
        node.layoutMode ?? 'list',
        node.columnWidth ?? null,
        node.codeLanguage ?? null,
        node.createdAt || timestamp,
        node.updatedAt || timestamp,
      ],
    )
  }

  if ('backlinks' in data && Array.isArray(data.backlinks)) {
    for (const link of data.backlinks as BacklinkDto[]) {
      await db.run(
        'INSERT INTO backlinks(source_node_id, target_node_id, start_offset, end_offset, display_text) ' +
          'VALUES (?, ?, ?, ?, ?)',
        [
          link.source_node_id,
          link.target_node_id,
          link.start_offset,
          link.end_offset,
          link.display_text,
        ],
      )
    }
  } else {
    for (const node of nodes) {
      await rebuildBacklinksForNode(db, node.id)
    }
  }

  const edges = Array.isArray(data.edges) ? (data.edges as EdgeDto[]) : []
  for (const edge of edges) {
    await db.run(
      'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?)',
      [edge.id, edge.parentNodeId, edge.childNodeId, edge.rank, timestamp, timestamp],
    )
  }

  let placements = Array.isArray(data.placements) ? ([...(data.placements as PlacementDto[])]) : []
  const inserted = new Set<string>()
  while (placements.length > 0) {
    const remaining: PlacementDto[] = []
    for (const placement of placements) {
      if (placement.kind === 'root') continue
      const parent = placement.parentPlacementId
      if (!parent || parent === ROOT_PLACEMENT_ID || inserted.has(parent)) {
        await db.run(
          'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, ' +
            'is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [
            placement.id,
            placement.parentPlacementId,
            placement.nodeId,
            placement.childEdgeId ?? null,
            placement.kind,
            placement.rank,
            placement.collapsed ? 1 : 0,
            timestamp,
            timestamp,
          ],
        )
        inserted.add(placement.id)
      } else {
        remaining.push(placement)
      }
    }
    if (remaining.length === placements.length) {
      throw new CoreError(500, 'History contains a placement cycle')
    }
    placements = remaining
  }
}

export async function applyHistoryPayload(
  db: SqliteDriver,
  payload: Record<string, unknown>,
): Promise<void> {
  if (isDeltaPayload(payload)) {
    await applyDelta(db, payload)
  } else {
    await restoreSnapshot(db, payload)
  }
}

// ---------------------------------------------------------------------------
// Orphan blob detection, history pruning, recording, coalescing, undo/redo
// ---------------------------------------------------------------------------

export async function collectUnreferencedStorage(
  db: SqliteDriver,
  candidates: ReadonlySet<string>,
): Promise<string[]> {
  const orphans: string[] = []
  for (const storageName of candidates) {
    const stillLive = await db.get<{ '1': number }>(
      'SELECT 1 FROM attachments WHERE storage_name = ? LIMIT 1',
      [storageName],
    )
    if (stillLive) continue
    const stillInHistory = await db.get<{ '1': number }>(
      'SELECT 1 FROM operations WHERE instr(forward_ops_json, ?) > 0 ' +
        'OR instr(inverse_ops_json, ?) > 0 LIMIT 1',
      [storageName, storageName],
    )
    if (!stillInHistory) {
      orphans.push(storageName)
    }
  }
  return orphans
}

export async function unlinkOrphanBlobs(
  blobStore: BlobStore | undefined,
  storageNames: readonly string[],
): Promise<void> {
  if (!blobStore || storageNames.length === 0) return
  const seen = new Set<string>()
  for (const storageName of storageNames) {
    if (!storageName || seen.has(storageName)) continue
    seen.add(storageName)
    try {
      await blobStore.delete(storageName)
    } catch {
      // Best-effort cleanup of unreferenced attachment blobs.
    }
  }
}

export async function pruneHistory(
  db: SqliteDriver,
  maxHistory?: number,
): Promise<string[]> {
  const limit = normalizeMaxHistory(maxHistory)
  const countRow = await db.get<{ count: number }>('SELECT COUNT(*) AS count FROM operations')
  const total = Number(countRow?.count ?? 0)
  if (total <= limit) return []

  const excess = total - limit
  const rows = await db.all<{
    sequence: number
    forward_ops_json: string
    inverse_ops_json: string
  }>(
    'SELECT sequence, forward_ops_json, inverse_ops_json FROM operations ' +
      'ORDER BY sequence ASC LIMIT ?',
    [excess],
  )
  if (rows.length === 0) return []

  const candidateStorage = new Set<string>()
  const pruneSeqs: number[] = []
  for (const row of rows) {
    pruneSeqs.push(row.sequence)
    for (const rawJson of [row.forward_ops_json, row.inverse_ops_json]) {
      if (rawJson.includes('"attachments"')) {
        try {
          for (const name of extractDeltaStorageNames(JSON.parse(rawJson))) {
            candidateStorage.add(name)
          }
        } catch {
          // Ignore malformed JSON in legacy rows.
        }
      }
    }
  }

  for (const chunk of chunks(pruneSeqs)) {
    const placeholders = chunk.map(() => '?').join(',')
    const params: SqlParam[] = chunk
    await db.run(`DELETE FROM operation_typing WHERE sequence IN (${placeholders})`, params)
    await db.run(`DELETE FROM operations WHERE sequence IN (${placeholders})`, params)
  }

  return collectUnreferencedStorage(db, candidateStorage)
}

function typingWindowOpen(previousIso: string, currentIso: string): boolean {
  const prevMs = Date.parse(previousIso)
  const currMs = Date.parse(currentIso)
  if (!Number.isFinite(prevMs) || !Number.isFinite(currMs)) return false
  const elapsedMs = currMs - prevMs
  return elapsedMs >= 0 && elapsedMs <= TYPING_COALESCE_WINDOW_MS
}

export async function recordDelta(
  db: SqliteDriver,
  input: RecordDeltaInput,
): Promise<RecordDeltaResult> {
  const stateRow = await db.get<{ applied_sequence: number }>(
    'SELECT applied_sequence FROM history_state WHERE singleton = 1',
  )
  const applied = Number(stateRow?.applied_sequence ?? 0)

  // Collect attachment storage names from any truncated redo tail before deleting.
  const redoRows = await db.all<{ forward_ops_json: string; inverse_ops_json: string }>(
    'SELECT forward_ops_json, inverse_ops_json FROM operations WHERE sequence > ?',
    [applied],
  )
  const redoCandidates = new Set<string>()
  for (const row of redoRows) {
    for (const rawJson of [row.forward_ops_json, row.inverse_ops_json]) {
      if (rawJson.includes('"attachments"')) {
        try {
          for (const name of extractDeltaStorageNames(JSON.parse(rawJson))) {
            redoCandidates.add(name)
          }
        } catch {
          // Ignore malformed legacy JSON.
        }
      }
    }
  }

  await db.run('DELETE FROM operation_typing WHERE sequence > ?', [applied])
  await db.run('DELETE FROM operations WHERE sequence > ?', [applied])

  const defaultCursor: HistoryCursor = { placementId: null, start: 0, end: 0 }
  const beforeCursor = input.beforeCursor ?? defaultCursor
  const afterCursor = input.afterCursor ?? defaultCursor
  const currentTime = nowIso()
  const forwardJson = JSON.stringify(input.forwardDelta)

  const typingGroup = input.typingGroup ?? null
  const canCoalesce =
    typingGroup !== null &&
    (input.commandName === 'editText' || input.commandName === 'editNote') &&
    applied > 0

  let sequence = 0
  let coalesced = false

  if (canCoalesce) {
    const field = input.typingField ?? (input.commandName === 'editText' ? 'text' : 'note')
    const placementKey = input.typingPlacementKey ?? null
    const previous = await db.get<{
      command_name: string
      created_at: string
      forward_ops_json: string
      typing_group: string
      field: string
      node_id: string
      placement_key: string | null
    }>(
      'SELECT o.command_name, o.created_at, o.forward_ops_json, t.typing_group, t.field, t.node_id, t.placement_key ' +
        'FROM operations o JOIN operation_typing t ON t.sequence = o.sequence WHERE o.sequence = ?',
      [applied],
    )
    let prevIsDelta = false
    if (previous) {
      try {
        prevIsDelta = isDeltaPayload(JSON.parse(previous.forward_ops_json))
      } catch {
        prevIsDelta = false
      }
    }
    if (
      previous &&
      previous.command_name === input.commandName &&
      previous.typing_group === typingGroup &&
      previous.field === field &&
      previous.node_id === input.typingNodeId &&
      (previous.placement_key ?? null) === placementKey &&
      typingWindowOpen(previous.created_at, currentTime) &&
      prevIsDelta
    ) {
      await db.run(
        'UPDATE operations SET forward_ops_json = ?, after_cursor_json = ?, created_at = ? WHERE sequence = ?',
        [forwardJson, JSON.stringify(afterCursor), currentTime, applied],
      )
      sequence = applied
      coalesced = true
    }
  }

  if (!coalesced) {
    const inserted = await db.run(
      'INSERT INTO operations(id, command_name, forward_ops_json, inverse_ops_json, before_cursor_json, after_cursor_json, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        newId(),
        input.commandName,
        forwardJson,
        JSON.stringify(input.inverseDelta),
        JSON.stringify(beforeCursor),
        JSON.stringify(afterCursor),
        currentTime,
      ],
    )
    sequence = Number(inserted.lastInsertRowid ?? 0)
    if (
      typingGroup !== null &&
      (input.commandName === 'editText' || input.commandName === 'editNote') &&
      input.typingNodeId
    ) {
      const field = input.typingField ?? (input.commandName === 'editText' ? 'text' : 'note')
      await db.run(
        'INSERT INTO operation_typing(sequence, typing_group, field, node_id, placement_key) VALUES (?, ?, ?, ?, ?)',
        [sequence, typingGroup, field, input.typingNodeId, input.typingPlacementKey ?? null],
      )
    }
  }

  await db.run('UPDATE history_state SET applied_sequence = ? WHERE singleton = 1', [sequence])

  const orphanSet = new Set<string>(await pruneHistory(db, input.maxHistory))
  if (redoCandidates.size > 0) {
    for (const name of await collectUnreferencedStorage(db, redoCandidates)) {
      orphanSet.add(name)
    }
  }

  return {
    sequence,
    coalesced,
    orphanStorageNames: [...orphanSet],
  }
}

export async function recordMetaOperation(
  db: SqliteDriver,
  commandName: string,
  forwardDelta: HistoryDelta,
  inverseDelta: HistoryDelta,
  opts?: { maxHistory?: number },
): Promise<{ sequence: number; orphanStorageNames: string[] }> {
  const result = await recordDelta(db, {
    commandName,
    forwardDelta,
    inverseDelta,
    maxHistory: opts?.maxHistory,
  })
  return {
    sequence: result.sequence,
    orphanStorageNames: result.orphanStorageNames,
  }
}

export async function getHistoryStatus(db: SqliteDriver): Promise<HistoryStatus> {
  const stateRow = await db.get<{ applied_sequence: number }>(
    'SELECT applied_sequence FROM history_state WHERE singleton = 1',
  )
  const appliedSequence = Number(stateRow?.applied_sequence ?? 0)
  const totalRow = await db.get<{ count: number }>('SELECT COUNT(*) AS count FROM operations')
  const totalOperations = Number(totalRow?.count ?? 0)
  const undoRow = await db.get<{ '1': number }>(
    'SELECT 1 FROM operations WHERE sequence = ? LIMIT 1',
    [appliedSequence],
  )
  const redoRow = await db.get<{ '1': number }>(
    'SELECT 1 FROM operations WHERE sequence > ? LIMIT 1',
    [appliedSequence],
  )
  return {
    appliedSequence,
    totalOperations,
    canUndo: Boolean(undoRow),
    canRedo: Boolean(redoRow),
  }
}

async function applyHistoryStep(
  db: SqliteDriver,
  sequence: number,
  redo: boolean,
  returnDelta: boolean,
): Promise<CommandResult> {
  const row = await db.get<OperationRow>('SELECT * FROM operations WHERE sequence = ?', [
    sequence,
  ])
  if (!row) {
    await db.run('DELETE FROM operation_typing WHERE sequence = ?', [sequence])
    const cursor: Cursor = { placementId: null, start: 0, end: 0 }
    if (returnDelta) {
      return { delta: clientDelta(emptyDelta()), cursor }
    }
    return { snapshot: await loadWorkspaceSnapshot(db), cursor }
  }

  const payload = JSON.parse(redo ? row.forward_ops_json : row.inverse_ops_json) as Record<
    string,
    unknown
  >
  await applyHistoryPayload(db, payload)

  let applied = sequence
  if (!redo) {
    const prevRow = await db.get<{ prev_seq: number }>(
      'SELECT COALESCE(MAX(sequence), 0) AS prev_seq FROM operations WHERE sequence < ?',
      [sequence],
    )
    applied = Number(prevRow?.prev_seq ?? 0)
  }

  await db.run('DELETE FROM operation_typing WHERE sequence IN (?, ?)', [sequence, applied])
  await db.run('UPDATE history_state SET applied_sequence = ? WHERE singleton = 1', [applied])

  const cursor = JSON.parse(redo ? row.after_cursor_json : row.before_cursor_json) as Cursor
  if (returnDelta && row.command_name === 'editNote' && !('target' in cursor)) {
    cursor.target = 'note'
  }
  const refreshMeta = isDeltaPayload(payload) ? deltaChangedMeta(payload) : true

  const result: CommandResult =
    returnDelta && isDeltaPayload(payload)
      ? { delta: clientDelta(payload), cursor }
      : { snapshot: await loadWorkspaceSnapshot(db), cursor }

  if (refreshMeta) {
    result.refreshMeta = true
  }
  return result
}

export async function applyUndo(
  db: SqliteDriver,
  opts?: HistoryApplyOptions,
): Promise<CommandResult> {
  const returnDelta = Boolean(opts?.returnDelta)
  return db.transaction(async () => {
    const state = await db.get<{ applied_sequence: number }>(
      'SELECT applied_sequence FROM history_state WHERE singleton = 1',
    )
    const applied = Number(state?.applied_sequence ?? 0)
    return applyHistoryStep(db, applied, false, returnDelta)
  })
}

export async function applyRedo(
  db: SqliteDriver,
  opts?: HistoryApplyOptions,
): Promise<CommandResult> {
  const returnDelta = Boolean(opts?.returnDelta)
  return db.transaction(async () => {
    const state = await db.get<{ applied_sequence: number }>(
      'SELECT applied_sequence FROM history_state WHERE singleton = 1',
    )
    const applied = Number(state?.applied_sequence ?? 0)
    const nextRow = await db.get<{ sequence: number }>(
      'SELECT sequence FROM operations WHERE sequence > ? ORDER BY sequence LIMIT 1',
      [applied],
    )
    if (nextRow) {
      return applyHistoryStep(db, Number(nextRow.sequence), true, returnDelta)
    }
    await db.run('DELETE FROM operation_typing WHERE sequence = ?', [applied])
    const cursor: Cursor = { placementId: null, start: 0, end: 0 }
    if (returnDelta) {
      return { delta: clientDelta(emptyDelta()), cursor }
    }
    return { snapshot: await loadWorkspaceSnapshot(db), cursor }
  })
}
