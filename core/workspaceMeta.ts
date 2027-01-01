import type {
  AppSettings,
  Attachment,
  BacklinkEntry,
  CommandResult,
  FoundDateItem,
  LayoutMode,
  Node,
  NodeId,
  Placement,
  PlacementId,
  RichText,
  ShortcutItem,
  ShortcutTargetType,
  StarredItem,
  TagIndexEntry,
  Workspace,
} from '../src/domain.ts'
import {
  dateRangesOverlap,
  isValidIsoDate,
  parseIsoDate,
  type WeekStart,
} from '../src/dates.ts'
import { extractTokens, parseQuery, searchRows, type Query } from '../src/search.ts'
import {
  CoreError,
  newId,
  nowIso,
  ROOT_PLACEMENT_ID,
  WORKSPACE_VERSION,
  type BlobStore,
  type SqliteDriver,
} from './driver.ts'
import {
  captureDelta,
  recordMetaOperation,
  unlinkOrphanBlobs,
} from './history.ts'
import {
  executeCommand,
  LAYOUT_MODES,
  rankBetween,
  resolveRank,
} from './graph.ts'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
export const MAX_JSON_ATTACHMENT_BODY_BYTES = Math.floor((MAX_ATTACHMENT_BYTES * 4) / 3) + 65536

export const SAFE_INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
])

export const MIME_TYPE_RE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/

export const VALID_TAG_COLORS: ReadonlySet<string> = new Set([
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'sky',
  'blue',
  'purple',
  'pink',
  'gray',
])

export const SETTING_DEFAULTS: Readonly<Record<string, string>> = {
  theme: 'light',
  font: 'sans',
  density: 'default',
}

export const SETTING_ENUMS: Readonly<Record<string, ReadonlySet<string>>> = {
  theme: new Set(['light', 'dark', 'system']),
  font: new Set(['sans', 'serif', 'mono']),
  density: new Set(['default', 'compact', 'comfortable']),
  weekStart: new Set(['sunday', 'monday']),
  imageThumbSize: new Set(['big', 'small']),
  imageThumbnailSize: new Set(['big', 'small']),
  sidebarOpen: new Set(['true', 'false']),
  timeFormat: new Set(['12h', '24h']),
  homeLayoutMode: new Set(['list', 'board']),
  calendarEnabled: new Set(['true', 'false']),
  calendarFoundDates: new Set(['true', 'false']),
  calendarFriendlyNames: new Set(['true', 'false']),
}

export const SETTING_STRINGS: ReadonlySet<string> = new Set([
  'dateFormat',
  'userName',
  'userEmail',
  'userInitials',
  'calendarRootPlacementId',
  'calendarLevels',
])

export const ALLOWED_SETTING_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys(SETTING_ENUMS),
  ...SETTING_STRINGS,
])

const EXTENSION_MIME_MAP: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.ts': 'text/typescript',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.opml': 'text/x-opml',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

// ---------------------------------------------------------------------------
// Internal helpers & row types
// ---------------------------------------------------------------------------

interface SettingRow {
  key: string
  value_json: string
}

interface StarredRow {
  id: string
  kind: string
  placement_id: string | null
  query: string
  label: string
  rank: number
  created_at: string
}

interface ShortcutRow {
  id: string
  code: string
  target_type: string
  placement_id: string | null
  query: string | null
  label: string
  created_at: string
}

interface TagColorRow {
  tag: string
  color: string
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

interface PlacementRow {
  id: string
  parent_placement_id: string | null
  node_id: string | null
  child_edge_id: string | null
  kind: string
  rank: string
  is_collapsed: number
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function compareBinary(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

function safeParseRichText(raw: string): RichText {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isPlainObject(parsed)) {
      const text = typeof parsed.text === 'string' ? parsed.text : ''
      const marks = Array.isArray(parsed.marks) ? parsed.marks : []
      return { text, marks }
    }
  } catch {
    // Fallback to empty rich text on malformed JSON
  }
  return { text: '', marks: [] }
}

function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    // Decode valid %XX sequences without throwing on malformed escapes
    return raw.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq)
      } catch {
        return seq
      }
    })
  }
}

function pathExtension(filename: string): string {
  const idx = filename.lastIndexOf('.')
  if (idx <= 0 || idx === filename.length - 1) return ''
  return filename.slice(idx)
}

function pathStem(filename: string): string {
  const ext = pathExtension(filename)
  return ext ? filename.slice(0, -ext.length) : filename
}

function isValidStorageKey(storageName: unknown): storageName is string {
  if (typeof storageName !== 'string' || !storageName) return false
  if (storageName === '.' || storageName === '..') return false
  if (storageName.includes('/') || storageName.includes('\\') || storageName.includes('\0')) {
    return false
  }
  return true
}

function attachmentDto(row: AttachmentRow): Attachment {
  return {
    id: row.id,
    nodeId: row.node_id as NodeId,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    displayWidth: row.display_width,
    imageWidth: row.image_width ?? null,
    imageHeight: row.image_height ?? null,
    url: `/api/attachments/${row.id}/content`,
    createdAt: row.created_at,
  }
}

function starredDto(row: StarredRow): StarredItem {
  return {
    id: row.id,
    kind: row.kind as 'page' | 'search',
    placementId: row.placement_id as PlacementId | null,
    query: row.query,
    label: row.label,
    rank: row.rank,
    createdAt: row.created_at,
  }
}

function shortcutDto(row: ShortcutRow): ShortcutItem {
  return {
    id: row.id,
    code: row.code,
    targetType: row.target_type as ShortcutTargetType,
    placementId: row.placement_id as PlacementId | null,
    query: row.query,
    label: row.label,
    createdAt: row.created_at,
  }
}

// ---------------------------------------------------------------------------
// 1. Settings
// ---------------------------------------------------------------------------

export async function getSettings(db: SqliteDriver): Promise<AppSettings> {
  const result: Record<string, unknown> = { ...SETTING_DEFAULTS }
  const rows = await db.all<SettingRow>('SELECT key, value_json FROM settings ORDER BY key')
  for (const row of rows) {
    try {
      result[row.key] = JSON.parse(row.value_json)
    } catch {
      // Ignore invalid JSON stored in settings
    }
  }
  return result as AppSettings
}

export async function updateSettings(
  db: SqliteDriver,
  patch: unknown,
): Promise<AppSettings> {
  if (!isPlainObject(patch)) {
    throw new CoreError(400, 'Invalid settings payload')
  }
  const validated: Array<[string, string | null]> = []
  for (const [key, value] of Object.entries(patch)) {
    if (!ALLOWED_SETTING_KEYS.has(key)) {
      throw new CoreError(400, `Unknown setting: ${key}`)
    }
    if (value === undefined) {
      continue
    }
    if (value === null) {
      validated.push([key, null])
      continue
    }
    if (key in SETTING_ENUMS) {
      if (typeof value !== 'string' || !SETTING_ENUMS[key].has(value)) {
        throw new CoreError(400, `Invalid value for ${key}`)
      }
      validated.push([key, value])
    } else if (SETTING_STRINGS.has(key)) {
      if (typeof value !== 'string' || value.length > 200) {
        throw new CoreError(400, `Invalid value for ${key}`)
      }
      validated.push([key, value])
    }
  }

  const timestamp = nowIso()
  return db.transaction(async () => {
    for (const [key, value] of validated) {
      if (value === null) {
        await db.run('DELETE FROM settings WHERE key = ?', [key])
      } else {
        await db.run(
          'INSERT INTO settings(key, value_json, updated_at) VALUES (?, ?, ?) ' +
            'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
          [key, JSON.stringify(value), timestamp],
        )
      }
    }
    return getSettings(db)
  })
}

// ---------------------------------------------------------------------------
// 2. Starred items
// ---------------------------------------------------------------------------

export async function listStarred(db: SqliteDriver): Promise<StarredItem[]> {
  const rows = await db.all<StarredRow>(
    'SELECT * FROM starred_items ORDER BY rank ASC, created_at ASC, id ASC',
  )
  return rows.map(starredDto)
}

export async function createStarred(
  db: SqliteDriver,
  body: unknown,
): Promise<StarredItem> {
  if (!isPlainObject(body)) {
    throw new CoreError(400, 'Invalid starred payload')
  }
  const kind = body.kind
  if (kind !== 'page' && kind !== 'search') {
    throw new CoreError(400, 'Invalid starred kind')
  }
  const rawPlacementId = body.placementId
  if (rawPlacementId !== undefined && rawPlacementId !== null && typeof rawPlacementId !== 'string') {
    throw new CoreError(400, 'Invalid placementId')
  }
  const placementId = typeof rawPlacementId === 'string' ? rawPlacementId : null
  const query = String(body.query ?? '').trim()
  const label = String(body.label ?? '').trim()
  if (kind === 'search' && !query) {
    throw new CoreError(400, 'Starred search requires a query')
  }

  return db.transaction(async () => {
    if (placementId !== null) {
      const exists = await db.get('SELECT 1 AS ok FROM placements WHERE id = ?', [placementId])
      if (!exists) {
        throw new CoreError(404, 'Unknown placement')
      }
    }
    const existing =
      kind === 'page'
        ? await db.get<StarredRow>(
            "SELECT * FROM starred_items WHERE kind = 'page' AND placement_id IS ?",
            [placementId],
          )
        : await db.get<StarredRow>(
            "SELECT * FROM starred_items WHERE kind = 'search' AND placement_id IS ? AND lower(query) = lower(?)",
            [placementId, query],
          )
    if (existing) {
      return starredDto(existing)
    }

    const starId = newId()
    const rankRow = await db.get<{ next_rank: number }>(
      'SELECT COALESCE(MAX(rank), -1) + 1 AS next_rank FROM starred_items',
    )
    const nextRank = rankRow?.next_rank ?? 0
    await db.run(
      'INSERT INTO starred_items(id, kind, placement_id, query, label, rank, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
      [starId, kind, placementId, kind === 'search' ? query : '', label, nextRank, nowIso()],
    )
    const created = await db.get<StarredRow>('SELECT * FROM starred_items WHERE id = ?', [starId])
    if (!created) {
      throw new CoreError(500, 'Failed to create starred item')
    }
    return starredDto(created)
  })
}

export async function renameStarred(
  db: SqliteDriver,
  id: string,
  label: unknown,
): Promise<StarredItem> {
  const cleanLabel = String(label ?? '').trim()
  return db.transaction(async () => {
    const row = await db.get<StarredRow>('SELECT * FROM starred_items WHERE id = ?', [id])
    if (!row) {
      throw new CoreError(404, 'Starred item not found')
    }
    await db.run('UPDATE starred_items SET label = ? WHERE id = ?', [cleanLabel, id])
    const updated = await db.get<StarredRow>('SELECT * FROM starred_items WHERE id = ?', [id])
    if (!updated) {
      throw new CoreError(404, 'Starred item not found')
    }
    return starredDto(updated)
  })
}

export async function deleteStarred(
  db: SqliteDriver,
  id: string,
): Promise<{ ok: true }> {
  return db.transaction(async () => {
    const row = await db.get('SELECT 1 AS ok FROM starred_items WHERE id = ?', [id])
    if (!row) {
      throw new CoreError(404, 'Starred item not found')
    }
    await db.run('DELETE FROM starred_items WHERE id = ?', [id])
    return { ok: true as const }
  })
}

export async function reorderStarred(
  db: SqliteDriver,
  ids: unknown,
): Promise<StarredItem[]> {
  if (
    !Array.isArray(ids) ||
    !ids.every((item): item is string => typeof item === 'string' && item.trim().length > 0)
  ) {
    throw new CoreError(400, 'ids must be a list of non-empty strings')
  }
  const providedSet = new Set(ids)
  if (providedSet.size !== ids.length) {
    throw new CoreError(400, 'ids must not contain duplicates')
  }

  return db.transaction(async () => {
    const existingRows = await db.all<{ id: string }>(
      'SELECT id FROM starred_items ORDER BY rank ASC, created_at ASC, id ASC',
    )
    const existingIds = existingRows.map((row) => row.id)
    const existingSet = new Set(existingIds)
    const unknown = ids.find((sid) => !existingSet.has(sid))
    if (unknown !== undefined) {
      throw new CoreError(404, `Unknown starred item id: ${unknown}`)
    }
    const finalOrder = [...ids, ...existingIds.filter((sid) => !providedSet.has(sid))]
    for (let rank = 0; rank < finalOrder.length; rank += 1) {
      await db.run('UPDATE starred_items SET rank = ? WHERE id = ?', [rank, finalOrder[rank]])
    }
    return listStarred(db)
  })
}

// ---------------------------------------------------------------------------
// 3. Shortcuts
// ---------------------------------------------------------------------------

function normalizeShortcutCode(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new CoreError(400, 'Shortcut code must be a string')
  }
  const code = raw.trim().toLowerCase()
  if (!code || code.length > 64) {
    throw new CoreError(400, 'Shortcut code must be between 1 and 64 characters')
  }
  return code
}

export async function listShortcuts(db: SqliteDriver): Promise<ShortcutItem[]> {
  const rows = await db.all<ShortcutRow>(
    'SELECT * FROM shortcuts ORDER BY lower(code) ASC, created_at ASC, id ASC',
  )
  return rows.map(shortcutDto)
}

export async function createShortcut(
  db: SqliteDriver,
  body: unknown,
): Promise<ShortcutItem> {
  if (!isPlainObject(body)) {
    throw new CoreError(400, 'Invalid shortcut payload')
  }
  const code = normalizeShortcutCode(body.code)
  const targetType = body.targetType
  if (targetType !== 'placement' && targetType !== 'search') {
    throw new CoreError(400, "Invalid targetType; expected 'placement' or 'search'")
  }
  const rawPid = body.placementId
  const placementId =
    typeof rawPid === 'string' && rawPid.trim() ? rawPid.trim() : null
  const rawQuery = body.query
  let queryVal =
    typeof rawQuery === 'string' && rawQuery.trim() ? rawQuery.trim() : null
  const label = String(body.label ?? '').trim()

  if (targetType === 'placement') {
    if (!placementId) {
      throw new CoreError(400, 'Placement shortcut requires placementId')
    }
    queryVal = null
  } else {
    if (!queryVal) {
      throw new CoreError(400, 'Search shortcut requires a non-empty query')
    }
  }

  return db.transaction(async () => {
    if (placementId !== null) {
      const exists = await db.get('SELECT 1 AS ok FROM placements WHERE id = ?', [placementId])
      if (!exists) {
        throw new CoreError(404, 'Unknown placement')
      }
    }
    const dup = await db.get(
      'SELECT 1 AS ok FROM shortcuts WHERE lower(code) = lower(?)',
      [code],
    )
    if (dup) {
      throw new CoreError(409, `Shortcut code '${code}' already exists`)
    }
    const shortcutId = newId()
    await db.run(
      'INSERT INTO shortcuts(id, code, target_type, placement_id, query, label, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
      [shortcutId, code, targetType, placementId, queryVal, label, nowIso()],
    )
    const created = await db.get<ShortcutRow>('SELECT * FROM shortcuts WHERE id = ?', [shortcutId])
    if (!created) {
      throw new CoreError(500, 'Failed to create shortcut')
    }
    return shortcutDto(created)
  })
}

export async function updateShortcut(
  db: SqliteDriver,
  id: string,
  body: unknown,
): Promise<ShortcutItem> {
  if (!isPlainObject(body)) {
    throw new CoreError(400, 'Invalid shortcut payload')
  }

  return db.transaction(async () => {
    const row = await db.get<ShortcutRow>('SELECT * FROM shortcuts WHERE id = ?', [id])
    if (!row) {
      throw new CoreError(404, 'Shortcut not found')
    }

    const code = 'code' in body ? normalizeShortcutCode(body.code) : row.code
    const targetType = 'targetType' in body ? body.targetType : row.target_type
    if (targetType !== 'placement' && targetType !== 'search') {
      throw new CoreError(400, "Invalid targetType; expected 'placement' or 'search'")
    }
    const placementId =
      'placementId' in body
        ? typeof body.placementId === 'string' && body.placementId.trim()
          ? body.placementId.trim()
          : null
        : row.placement_id
    let queryVal =
      'query' in body
        ? typeof body.query === 'string' && body.query.trim()
          ? body.query.trim()
          : null
        : row.query
    const label = 'label' in body ? String(body.label ?? '').trim() : row.label

    if (targetType === 'placement') {
      if (!placementId) {
        throw new CoreError(400, 'Placement shortcut requires placementId')
      }
      queryVal = null
    } else {
      if (!queryVal) {
        throw new CoreError(400, 'Search shortcut requires a non-empty query')
      }
    }

    if (placementId !== null) {
      const exists = await db.get('SELECT 1 AS ok FROM placements WHERE id = ?', [placementId])
      if (!exists) {
        throw new CoreError(404, 'Unknown placement')
      }
    }
    const dup = await db.get(
      'SELECT 1 AS ok FROM shortcuts WHERE lower(code) = lower(?) AND id <> ?',
      [code, id],
    )
    if (dup) {
      throw new CoreError(409, `Shortcut code '${code}' already exists`)
    }

    await db.run(
      'UPDATE shortcuts SET code = ?, target_type = ?, placement_id = ?, query = ?, label = ? WHERE id = ?',
      [code, targetType, placementId, queryVal, label, id],
    )
    const updated = await db.get<ShortcutRow>('SELECT * FROM shortcuts WHERE id = ?', [id])
    if (!updated) {
      throw new CoreError(404, 'Shortcut not found')
    }
    return shortcutDto(updated)
  })
}

export async function deleteShortcut(
  db: SqliteDriver,
  id: string,
): Promise<{ ok: true }> {
  return db.transaction(async () => {
    const row = await db.get('SELECT 1 AS ok FROM shortcuts WHERE id = ?', [id])
    if (!row) {
      throw new CoreError(404, 'Shortcut not found')
    }
    await db.run('DELETE FROM shortcuts WHERE id = ?', [id])
    return { ok: true as const }
  })
}

// ---------------------------------------------------------------------------
// 4. Tag colors, Tag index & global atomic rename
// ---------------------------------------------------------------------------

export async function getTagColors(db: SqliteDriver): Promise<Record<string, string>> {
  const rows = await db.all<TagColorRow>('SELECT tag, color FROM tag_colors ORDER BY tag')
  const result: Record<string, string> = {}
  for (const row of rows) {
    result[row.tag] = row.color
  }
  return result
}

export async function setTagColor(
  db: SqliteDriver,
  tag: unknown,
  color: unknown,
): Promise<Record<string, string>> {
  const rawTag = String(tag ?? '').trim().toLowerCase()
  if (!rawTag || (rawTag[0] !== '#' && rawTag[0] !== '@') || rawTag.length < 2) {
    throw new CoreError(400, 'Invalid tag')
  }
  const normalizedColor =
    color === null || color === undefined || String(color).trim() === ''
      ? null
      : String(color).trim().toLowerCase()
  if (normalizedColor !== null && !VALID_TAG_COLORS.has(normalizedColor)) {
    throw new CoreError(400, 'Invalid tag color')
  }

  return db.transaction(async () => {
    if (normalizedColor === null) {
      await db.run('DELETE FROM tag_colors WHERE tag = ?', [rawTag])
    } else {
      await db.run(
        'INSERT INTO tag_colors(tag, color, updated_at) VALUES (?, ?, ?) ' +
          'ON CONFLICT(tag) DO UPDATE SET color = excluded.color, updated_at = excluded.updated_at',
        [rawTag, normalizedColor, nowIso()],
      )
    }
    return getTagColors(db)
  })
}

export async function listTags(db: SqliteDriver): Promise<{ tags: TagIndexEntry[] }> {
  const colorRows = await db.all<TagColorRow>('SELECT tag, color FROM tag_colors')
  const colors = new Map<string, string>()
  for (const row of colorRows) {
    colors.set(row.tag, row.color)
  }

  const counts = new Map<string, number>()
  const nodeRows = await db.all<{ text_json: string; note_json: string }>(
    'SELECT text_json, note_json FROM nodes',
  )
  for (const row of nodeRows) {
    const seenInNode = new Set<string>()
    for (const rawJson of [row.text_json, row.note_json]) {
      const doc = safeParseRichText(rawJson)
      if (!doc.text) continue
      for (const tok of extractTokens(doc.text).tokens) {
        seenInNode.add(tok.raw.toLowerCase())
      }
    }
    for (const tagKey of seenInNode) {
      counts.set(tagKey, (counts.get(tagKey) ?? 0) + 1)
    }
  }

  const items: TagIndexEntry[] = []
  for (const [tagKey, count] of counts.entries()) {
    items.push({
      tag: tagKey,
      count,
      color: colors.get(tagKey) ?? null,
    })
  }
  items.sort((a, b) => {
    if (a.count !== b.count) return b.count - a.count
    return compareBinary(a.tag, b.tag)
  })
  return { tags: items }
}

export async function renameTagGlobal(
  db: SqliteDriver,
  oldTag: string,
  newTag: string,
  opts?: {
    returnDelta?: boolean
    maxHistory?: number
    blobStore?: BlobStore
  },
): Promise<CommandResult> {
  return executeCommand(
    db,
    { op: 'renameTag', fromTag: oldTag, toTag: newTag },
    opts,
  )
}

// ---------------------------------------------------------------------------
// 5. Found dates
// ---------------------------------------------------------------------------

export interface FoundDatesOptions {
  from?: string | null
  to?: string | null
  rootPlacementId?: string | null
}

export async function getFoundDates(
  db: SqliteDriver,
  opts: FoundDatesOptions = {},
): Promise<{ dates: FoundDateItem[] }> {
  let parsedFrom: string | null = null
  let parsedTo: string | null = null

  if (opts.from !== undefined && opts.from !== null && opts.from.trim() !== '') {
    const cleaned = opts.from.trim()
    if (!isValidIsoDate(cleaned)) {
      throw new CoreError(400, 'Invalid from date; expected YYYY-MM-DD')
    }
    parsedFrom = cleaned
  }
  if (opts.to !== undefined && opts.to !== null && opts.to.trim() !== '') {
    const cleaned = opts.to.trim()
    if (!isValidIsoDate(cleaned)) {
      throw new CoreError(400, 'Invalid to date; expected YYYY-MM-DD')
    }
    parsedTo = cleaned
  }
  if (parsedFrom && parsedTo && parsedFrom > parsedTo) {
    const tmp = parsedFrom
    parsedFrom = parsedTo
    parsedTo = tmp
  }

  const rootRow = await db.get<{ root_placement_id: string }>(
    'SELECT root_placement_id FROM workspace WHERE singleton = 1',
  )
  const workspaceRoot = rootRow?.root_placement_id ?? ROOT_PLACEMENT_ID
  const root = opts.rootPlacementId || workspaceRoot

  const placementRows = await db.all<PlacementRow>(
    'SELECT id, parent_placement_id, node_id, kind, rank FROM placements ' +
      'ORDER BY parent_placement_id, rank COLLATE BINARY, id',
  )
  const placements = new Map<string, PlacementRow>()
  const children = new Map<string, PlacementRow[]>()
  for (const row of placementRows) {
    placements.set(row.id, row)
    if (row.parent_placement_id) {
      let siblings = children.get(row.parent_placement_id)
      if (!siblings) {
        siblings = []
        children.set(row.parent_placement_id, siblings)
      }
      siblings.push(row)
    }
  }

  const rootPlacement = placements.get(root)
  if (!rootPlacement) {
    return { dates: [] }
  }

  const nodeRows = await db.all<{
    id: string
    text_json: string
    note_json: string
    completed_at: string | null
  }>('SELECT id, text_json, note_json, completed_at FROM nodes')
  const nodes = new Map(nodeRows.map((row) => [row.id, row]))

  const entries: FoundDateItem[] = []
  const seenKeys = new Set<string>()
  const visitedPlacements = new Set<string>()
  const stack: PlacementRow[] = []

  if (rootPlacement.node_id) {
    stack.push(rootPlacement)
  } else {
    const rootChildren = children.get(root) ?? []
    for (let i = rootChildren.length - 1; i >= 0; i -= 1) {
      stack.push(rootChildren[i])
    }
  }

  while (stack.length > 0) {
    const placement = stack.pop()!
    const pid = placement.id
    if (visitedPlacements.has(pid)) continue
    visitedPlacements.add(pid)

    const nid = placement.node_id
    const node = nid ? nodes.get(nid) : undefined
    if (node && nid) {
      const textDoc = safeParseRichText(node.text_json)
      const noteDoc = safeParseRichText(node.note_json)
      const title = textDoc.text
      const completed = node.completed_at !== null

      const sources: Array<['title' | 'note', RichText]> = [
        ['title', textDoc],
        ['note', noteDoc],
      ]
      for (const [sourceName, docObj] of sources) {
        for (const mark of docObj.marks) {
          if (!isPlainObject(mark) || mark.kind !== 'date') continue
          const mDate = mark.date
          if (typeof mDate !== 'string' || !isValidIsoDate(mDate)) continue
          const rawEnd = mark.endDate
          const mEnd =
            typeof rawEnd === 'string' && isValidIsoDate(rawEnd) && rawEnd >= mDate
              ? rawEnd
              : null

          if (parsedFrom && parsedTo) {
            if (!dateRangesOverlap(mDate, mEnd ?? undefined, parsedFrom, parsedTo)) continue
          } else if (parsedFrom) {
            if ((mEnd ?? mDate) < parsedFrom) continue
          } else if (parsedTo) {
            if (mDate > parsedTo) continue
          }

          const dedupKey = `${pid}\0${mDate}\0${mEnd ?? ''}\0${sourceName}`
          if (seenKeys.has(dedupKey)) continue
          seenKeys.add(dedupKey)

          entries.push({
            placementId: pid as PlacementId,
            nodeId: nid as NodeId,
            title,
            date: mDate,
            endDate: mEnd,
            source: sourceName,
            completed,
          })
        }
      }
    }

    const kids = children.get(pid) ?? []
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      stack.push(kids[i])
    }
  }

  entries.sort((a, b) => {
    const dCmp = compareBinary(a.date, b.date)
    if (dCmp !== 0) return dCmp
    const eCmp = compareBinary(a.endDate ?? a.date, b.endDate ?? b.date)
    if (eCmp !== 0) return eCmp
    const sA = a.source === 'title' ? 0 : 1
    const sB = b.source === 'title' ? 0 : 1
    if (sA !== sB) return sA - sB
    const tCmp = compareBinary(a.title.toLowerCase(), b.title.toLowerCase())
    if (tCmp !== 0) return tCmp
    return compareBinary(a.placementId, b.placementId)
  })

  return { dates: entries }
}

// ---------------------------------------------------------------------------
// 6. Attachments & security helpers
// ---------------------------------------------------------------------------

export function safeFilename(raw: string): string {
  const decoded = safeDecodeURIComponent(raw || '').replace(/\\/g, '/')
  const lastSlash = decoded.lastIndexOf('/')
  let name = (lastSlash >= 0 ? decoded.slice(lastSlash + 1) : decoded).trim()
  name = name.replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
  name = name.slice(0, 180).trim()
  if (name === '' || name === '.' || name === '..') {
    return 'attachment.bin'
  }
  return name
}

export function contentDispositionHeader(
  filename: string,
  disposition: 'inline' | 'attachment' = 'attachment',
): string {
  let asciiFallback = ''
  for (const ch of filename) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 0x20 && code <= 0x7e && ch !== '"' && ch !== '\\' && ch !== ';') {
      asciiFallback += ch
    } else {
      asciiFallback += '_'
    }
  }
  asciiFallback = asciiFallback.trim()
  if (
    !asciiFallback ||
    asciiFallback === '.' ||
    asciiFallback === '..' ||
    /^_+$/.test(asciiFallback)
  ) {
    const ext = pathExtension(filename)
    let asciiExt = ''
    for (const ch of ext) {
      const code = ch.codePointAt(0) ?? 0
      if (code >= 0x20 && code <= 0x7e && ch !== '"' && ch !== '\\' && ch !== ';' && ch !== '/') {
        asciiExt += ch
      }
    }
    asciiFallback = asciiExt ? `attachment${asciiExt}` : 'attachment.bin'
  }

  const utf8Encoded = encodeURIComponent(filename).replace(
    /[!'()*]/g,
    (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase(),
  )
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`
}

export function validateMimeType(raw: string): string {
  const cleaned = raw.trim().toLowerCase()
  if (!cleaned) return ''
  if (!MIME_TYPE_RE.test(cleaned)) {
    throw new CoreError(400, 'Invalid mimeType')
  }
  return cleaned
}

export function guessMimeType(filename: string): string {
  const ext = pathExtension(filename).toLowerCase()
  return EXTENSION_MIME_MAP[ext] ?? 'application/octet-stream'
}

export function sniffSafeImageMime(header: Uint8Array): string | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return 'image/png'
  }
  // JPEG: FF D8 FF
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return 'image/jpeg'
  }
  // GIF87a / GIF89a
  if (
    header.length >= 6 &&
    header[0] === 0x47 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x38 &&
    (header[4] === 0x37 || header[4] === 0x39) &&
    header[5] === 0x61
  ) {
    return 'image/gif'
  }
  // RIFF....WEBP
  if (
    header.length >= 12 &&
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46 &&
    header[8] === 0x57 &&
    header[9] === 0x45 &&
    header[10] === 0x42 &&
    header[11] === 0x50
  ) {
    return 'image/webp'
  }
  // ISO BMFF ftyp + avif/avis
  if (
    header.length >= 12 &&
    header[4] === 0x66 &&
    header[5] === 0x74 &&
    header[6] === 0x79 &&
    header[7] === 0x70
  ) {
    const end = Math.min(header.length, 32)
    let brands = ''
    for (let i = 8; i < end; i += 1) {
      brands += String.fromCharCode(header[i])
    }
    if (brands.includes('avif') || brands.includes('avis')) {
      return 'image/avif'
    }
  }
  return null
}

function extractImageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // PNG: 8-byte signature + IHDR chunk (width at 16, height at 20, big-endian uint32)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  ) {
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    return width > 0 && height > 0 ? { width, height } : null
  }
  // GIF87a / GIF89a: width at 6, height at 8 (little-endian uint16)
  if (
    bytes.length >= 10 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46
  ) {
    const width = view.getUint16(6, true)
    const height = view.getUint16(8, true)
    return width > 0 && height > 0 ? { width, height } : null
  }
  // WebP: RIFF....WEBP + VP8 / VP8L / VP8X
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    const tag = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15])
    if (tag === 'VP8X') {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16))
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16))
      return width > 0 && height > 0 ? { width, height } : null
    }
    if (tag === 'VP8L' && bytes.length >= 25) {
      const bits = view.getUint32(21, true)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >>> 14) & 0x3fff) + 1
      return width > 0 && height > 0 ? { width, height } : null
    }
    if (tag === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = view.getUint16(26, true) & 0x3fff
      const height = view.getUint16(28, true) & 0x3fff
      return width > 0 && height > 0 ? { width, height } : null
    }
  }
  // JPEG: scan SOF0..SOF3 markers (0xFFC0..0xFFC3)
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 8 < bytes.length) {
      if (bytes[offset] !== 0xff) break
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
      if (offset >= bytes.length) break
      const marker = bytes[offset]
      offset += 1
      if (marker === 0xd9 || marker === 0xda) break
      if (offset + 2 > bytes.length) break
      const segLen = view.getUint16(offset, false)
      if (segLen < 2) break
      if (marker >= 0xc0 && marker <= 0xc3 && offset + 7 <= bytes.length) {
        const height = view.getUint16(offset + 3, false)
        const width = view.getUint16(offset + 5, false)
        return width > 0 && height > 0 ? { width, height } : null
      }
      offset += segLen
    }
  }
  return null
}

function isPdfMagic(header: Uint8Array): boolean {
  return (
    header.length >= 5 &&
    header[0] === 0x25 && // %
    header[1] === 0x50 && // P
    header[2] === 0x44 && // D
    header[3] === 0x46 && // F
    header[4] === 0x2d // -
  )
}

export async function listAttachments(db: SqliteDriver): Promise<Attachment[]> {
  const rows = await db.all<AttachmentRow>(
    'SELECT * FROM attachments ORDER BY created_at, id',
  )
  return rows.map(attachmentDto)
}

export interface UploadAttachmentInput {
  filename?: string
  contentType?: string
  mimeType?: string
  data: Uint8Array
}

export interface AttachmentMutationOptions {
  maxBytes?: number
  maxHistory?: number
}

export async function uploadAttachment(
  db: SqliteDriver,
  blobStore: BlobStore,
  nodeId: string,
  input: UploadAttachmentInput,
  opts: AttachmentMutationOptions = {},
): Promise<Attachment> {
  const maxBytes = opts.maxBytes ?? MAX_ATTACHMENT_BYTES
  const filename = safeFilename(input.filename || 'attachment.bin')
  let rawContentType: string
  if (input.mimeType !== undefined) {
    rawContentType = input.mimeType
  } else {
    const ct = input.contentType ?? ''
    const semiIdx = ct.indexOf(';')
    if (semiIdx >= 0) {
      const rest = ct.slice(semiIdx + 1).trim()
      rawContentType = /^[a-z0-9.+-]+\s*=/i.test(rest) ? ct.slice(0, semiIdx) : ct
    } else {
      rawContentType = ct
    }
  }
  let mimeType = validateMimeType(rawContentType)
  const rawBytes = input.data

  if (!rawBytes || rawBytes.byteLength === 0) {
    throw new CoreError(400, 'Empty attachment')
  }
  if (rawBytes.byteLength > maxBytes) {
    throw new CoreError(413, 'Attachment exceeds 25 MB limit')
  }

  if (!mimeType || mimeType === 'application/octet-stream') {
    const guessed = guessMimeType(filename).trim().toLowerCase()
    mimeType = MIME_TYPE_RE.test(guessed) ? guessed : 'application/octet-stream'
  }

  // Fail fast before blob I/O if the target node does not exist.
  const preCheck = await db.get('SELECT 1 AS ok FROM nodes WHERE id = ?', [nodeId])
  if (!preCheck) {
    throw new CoreError(404, 'Unknown node')
  }

  const attachmentId = newId()
  const storageName = `${attachmentId}_${filename}`
  if (!isValidStorageKey(storageName)) {
    throw new CoreError(400, 'Invalid attachment filename')
  }
  const timestamp = nowIso()

  // Write blob outside the SQLite write transaction; clean up on DB failure.
  await blobStore.put(storageName, rawBytes)
  let orphans: string[] = []
  try {
    const dto = await db.transaction(async () => {
      const exists = await db.get('SELECT 1 AS ok FROM nodes WHERE id = ?', [nodeId])
      if (!exists) {
        throw new CoreError(404, 'Unknown node')
      }
      let defaultWidth: number | null = null
      let imageWidth: number | null = null
      let imageHeight: number | null = null
      if (mimeType.startsWith('image/')) {
        const settings = await getSettings(db)
        const imgSize = settings.imageThumbnailSize ?? settings.imageThumbSize
        defaultWidth = imgSize === 'small' ? 200 : 480
        const dims = extractImageDimensions(rawBytes)
        if (dims) {
          imageWidth = dims.width
          imageHeight = dims.height
        }
      }

      const { forward, inverse } = await captureDelta(db, async () => {
        await db.run(
          'INSERT INTO attachments(id, node_id, filename, mime_type, size_bytes, storage_name, display_width, image_width, image_height, created_at) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [
            attachmentId,
            nodeId,
            filename,
            mimeType,
            rawBytes.byteLength,
            storageName,
            defaultWidth,
            imageWidth,
            imageHeight,
            timestamp,
          ],
        )
      })
      const recorded = await recordMetaOperation(
        db,
        'uploadAttachment',
        forward,
        inverse,
        { maxHistory: opts.maxHistory },
      )
      orphans = recorded.orphanStorageNames

      const row = await db.get<AttachmentRow>('SELECT * FROM attachments WHERE id = ?', [
        attachmentId,
      ])
      if (!row) {
        throw new CoreError(500, 'Failed to store attachment')
      }
      return attachmentDto(row)
    })

    if (orphans.length > 0) {
      await unlinkOrphanBlobs(blobStore, orphans)
    }
    return dto
  } catch (err) {
    try {
      await blobStore.delete(storageName)
    } catch {
      // Ignore cleanup error
    }
    throw err
  }
}

export interface AttachmentContentResult {
  data: Uint8Array
  contentType: string
  contentDisposition: string
  headers: Record<string, string>
  filename: string
  sizeBytes: number
}

export async function getAttachmentContent(
  db: SqliteDriver,
  blobStore: BlobStore,
  attachmentId: string,
  opts: { download?: boolean; inline?: boolean } = {},
): Promise<AttachmentContentResult> {
  const row = await db.get<AttachmentRow>('SELECT * FROM attachments WHERE id = ?', [
    attachmentId,
  ])
  if (!row) {
    throw new CoreError(404, 'Attachment not found')
  }
  if (!isValidStorageKey(row.storage_name)) {
    throw new CoreError(404, 'Attachment file missing')
  }
  const data = await blobStore.get(row.storage_name)
  if (!data) {
    throw new CoreError(404, 'Attachment file missing')
  }

  const header = data.subarray(0, Math.min(data.byteLength, 32))
  const storedMime = (row.mime_type || 'application/octet-stream').trim().toLowerCase()
  const sniffed = sniffSafeImageMime(header)
  const download = Boolean(opts.download)
  const inline = Boolean(opts.inline)

  const isVerifiedInlinePdf =
    inline && !download && storedMime === 'application/pdf' && isPdfMagic(header)
  const canInlineImage =
    !download &&
    MIME_TYPE_RE.test(storedMime) &&
    SAFE_INLINE_IMAGE_TYPES.has(storedMime) &&
    sniffed === storedMime

  let disposition: 'inline' | 'attachment'
  let contentType: string
  if (isVerifiedInlinePdf) {
    disposition = 'inline'
    contentType = 'application/pdf'
  } else if (canInlineImage) {
    disposition = 'inline'
    contentType = storedMime
  } else {
    disposition = 'attachment'
    contentType = 'application/octet-stream'
  }

  const contentDisposition = contentDispositionHeader(row.filename, disposition)
  return {
    data,
    contentType,
    contentDisposition,
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': contentDisposition,
      'X-Content-Type-Options': 'nosniff',
    },
    filename: row.filename,
    sizeBytes: data.byteLength,
  }
}

export async function updateAttachmentWidth(
  db: SqliteDriver,
  attachmentId: string,
  width: unknown,
  opts: { blobStore?: BlobStore; maxHistory?: number } = {},
): Promise<Attachment> {
  let clampedWidth: number | null = null
  if (width !== null && width !== undefined) {
    if (typeof width !== 'number' || !Number.isFinite(width)) {
      throw new CoreError(400, 'Invalid displayWidth')
    }
    clampedWidth = Math.max(120, Math.min(1200, Math.round(width)))
  }

  let orphans: string[] = []
  const dto = await db.transaction(async () => {
    const row = await db.get<AttachmentRow>('SELECT * FROM attachments WHERE id = ?', [
      attachmentId,
    ])
    if (!row) {
      throw new CoreError(404, 'Attachment not found')
    }
    const { forward, inverse } = await captureDelta(db, async () => {
      await db.run('UPDATE attachments SET display_width = ? WHERE id = ?', [
        clampedWidth,
        attachmentId,
      ])
    })
    const recorded = await recordMetaOperation(
      db,
      'resizeAttachment',
      forward,
      inverse,
      { maxHistory: opts.maxHistory },
    )
    orphans = recorded.orphanStorageNames

    const updated = await db.get<AttachmentRow>('SELECT * FROM attachments WHERE id = ?', [
      attachmentId,
    ])
    if (!updated) {
      throw new CoreError(404, 'Attachment not found')
    }
    return attachmentDto(updated)
  })

  if (orphans.length > 0 && opts.blobStore) {
    await unlinkOrphanBlobs(opts.blobStore, orphans)
  }
  return dto
}

export async function deleteAttachment(
  db: SqliteDriver,
  blobStore: BlobStore,
  attachmentId: string,
  opts: { maxHistory?: number } = {},
): Promise<{ ok: true }> {
  let orphans: string[] = []
  await db.transaction(async () => {
    const row = await db.get<{ storage_name: string }>(
      'SELECT storage_name FROM attachments WHERE id = ?',
      [attachmentId],
    )
    if (!row) {
      throw new CoreError(404, 'Attachment not found')
    }
    const { forward, inverse } = await captureDelta(db, async () => {
      await db.run('DELETE FROM attachments WHERE id = ?', [attachmentId])
    })
    const recorded = await recordMetaOperation(
      db,
      'deleteAttachment',
      forward,
      inverse,
      { maxHistory: opts.maxHistory },
    )
    orphans = recorded.orphanStorageNames
  })

  if (orphans.length > 0) {
    await unlinkOrphanBlobs(blobStore, orphans)
  }
  return { ok: true }
}

export async function listAttachmentZipEntries(
  db: SqliteDriver,
  blobStore: BlobStore,
): Promise<Array<{ name: string; data: Uint8Array }>> {
  const rows = await db.all<{ id: string; filename: string; storage_name: string }>(
    'SELECT id, filename, storage_name FROM attachments ORDER BY created_at ASC, id ASC',
  )
  const entries: Array<{ name: string; data: Uint8Array }> = []
  const usedNames = new Set<string>()

  for (const row of rows) {
    if (!isValidStorageKey(row.storage_name)) continue
    const data = await blobStore.get(row.storage_name)
    if (!data) continue
    const cleanName = safeFilename(row.filename)
    const stem = pathStem(cleanName) || 'attachment'
    const suffix = pathExtension(cleanName)
    let candidate = cleanName
    let counter = 2
    while (usedNames.has(candidate.toLowerCase())) {
      candidate = `${stem} (${counter})${suffix}`
      counter += 1
    }
    usedNames.add(candidate.toLowerCase())
    entries.push({ name: candidate, data })
  }

  return entries
}

// ---------------------------------------------------------------------------
// 7. Search workspace (reusing src/search.ts & src/dates.ts)
// ---------------------------------------------------------------------------

export interface SearchWorkspaceOptions {
  showCompleted?: boolean
  rootPlacementId?: string | null
  today?: string | null
  now?: Date
  limit?: number | null
  weekStart?: string | null
}

export interface SearchWorkspaceRow {
  placementId: PlacementId
  nodeId: NodeId
  parentPlacementId: PlacementId | null
  depth: number
  rank: string
  collapsed: boolean
  kind: Placement['kind']
  hit: boolean
  isHit: boolean
  text: string
  note: string
  completed: boolean
  completedAt: string | null
  createdAt: string
  updatedAt: string
  layoutMode: LayoutMode
  matchedIn: { text: boolean; note: boolean }
}

export interface SearchWorkspaceMatch {
  placementId: PlacementId
  nodeId: NodeId
  depth: number
}

export interface SearchWorkspaceResult {
  query: Query
  rootPlacementId: string
  showCompleted: boolean
  rows: SearchWorkspaceRow[]
  hits: PlacementId[]
  matches: SearchWorkspaceMatch[]
  matchCount: number
}

async function existingTableSet(db: SqliteDriver): Promise<Set<string>> {
  const rows = await db.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('attachments', 'backlinks', 'tag_colors', 'settings')",
  )
  return new Set(rows.map((r) => r.name))
}

async function loadWeekStartSetting(
  db: SqliteDriver,
  tables: ReadonlySet<string>,
): Promise<WeekStart> {
  if (!tables.has('settings')) return 'sunday'
  const row = await db.get<{ value_json: string }>(
    "SELECT value_json FROM settings WHERE key = 'weekStart'",
  )
  if (!row) return 'sunday'
  try {
    const parsed: unknown = JSON.parse(row.value_json)
    return parsed === 'monday' ? 'monday' : 'sunday'
  } catch {
    return 'sunday'
  }
}

export async function searchWorkspace(
  db: SqliteDriver,
  rawQuery: string,
  opts: SearchWorkspaceOptions = {},
): Promise<SearchWorkspaceResult> {
  const showCompleted = opts.showCompleted ?? true

  // Validate today
  let effectiveNow: Date
  if (opts.now instanceof Date && !Number.isNaN(opts.now.getTime())) {
    effectiveNow = opts.now
  } else if (opts.today !== undefined && opts.today !== null && opts.today.trim() !== '') {
    const parsedToday = parseIsoDate(opts.today.trim())
    if (!parsedToday) {
      throw new CoreError(400, 'Invalid today date; expected YYYY-MM-DD')
    }
    // Use local noon so both local date getters (src/dates.ts) and UTC date getters
    // (src/search.ts timeframe specs) resolve to the exact requested calendar day.
    effectiveNow = new Date(
      parsedToday.getFullYear(),
      parsedToday.getMonth(),
      parsedToday.getDate(),
      12,
      0,
      0,
      0,
    )
  } else {
    effectiveNow = new Date()
  }

  // Validate limit
  let limit: number | null = null
  if (opts.limit !== undefined && opts.limit !== null) {
    if (typeof opts.limit !== 'number' || !Number.isInteger(opts.limit) || opts.limit < 0) {
      throw new CoreError(400, 'Invalid limit')
    }
    limit = opts.limit
  }

  // Validate weekStart
  const tables = await existingTableSet(db)
  let effectiveWeekStart: WeekStart
  if (opts.weekStart !== undefined && opts.weekStart !== null && opts.weekStart.trim() !== '') {
    const cleaned = opts.weekStart.trim().toLowerCase()
    if (cleaned !== 'sunday' && cleaned !== 'monday') {
      throw new CoreError(400, "Invalid weekStart; expected 'sunday' or 'monday'")
    }
    effectiveWeekStart = cleaned
  } else {
    effectiveWeekStart = await loadWeekStartSetting(db, tables)
  }

  const rootRow = await db.get<{ root_placement_id: string }>(
    'SELECT root_placement_id FROM workspace WHERE singleton = 1',
  )
  const workspaceRoot = rootRow?.root_placement_id ?? ROOT_PLACEMENT_ID
  const root = opts.rootPlacementId || workspaceRoot
  const parsedQuery = parseQuery(rawQuery, effectiveNow, effectiveWeekStart)

  const emptyResult = (): SearchWorkspaceResult => ({
    query: parsedQuery,
    rootPlacementId: root,
    showCompleted,
    rows: [],
    hits: [],
    matches: [],
    matchCount: 0,
  })

  if (!rawQuery.trim() || parsedQuery.tokens.length === 0) {
    return emptyResult()
  }

  const [nodeRows, placementRows] = await Promise.all([
    db.all<NodeRow>('SELECT * FROM nodes ORDER BY id'),
    db.all<PlacementRow>(
      'SELECT * FROM placements ORDER BY parent_placement_id, rank COLLATE BINARY, id',
    ),
  ])

  const nodes: Node[] = nodeRows.map((row) => ({
    id: row.id as NodeId,
    text: safeParseRichText(row.text_json),
    note: safeParseRichText(row.note_json),
    completedAt: row.completed_at,
    layoutMode: (row.layout_mode || 'list') as LayoutMode,
    columnWidth: row.column_width ?? null,
    codeLanguage: row.code_language ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }))

  const placements: Placement[] = placementRows.map((row) => ({
    id: row.id as PlacementId,
    parentPlacementId: row.parent_placement_id as PlacementId | null,
    nodeId: row.node_id as NodeId | null,
    childEdgeId: row.child_edge_id,
    kind: row.kind as Placement['kind'],
    rank: row.rank,
    collapsed: Boolean(row.is_collapsed),
  }))

  const placementsById = new Map<PlacementId, Placement>()
  for (const p of placements) placementsById.set(p.id, p)
  if (!placementsById.has(root as PlacementId)) {
    return emptyResult()
  }

  const attachmentNodeIds = new Set<NodeId>()
  const imageNodeIds = new Set<NodeId>()
  const videoNodeIds = new Set<NodeId>()
  if (tables.has('attachments')) {
    const attRows = await db.all<{ node_id: string; mime_type: string }>(
      'SELECT node_id, mime_type FROM attachments',
    )
    for (const row of attRows) {
      const nid = row.node_id as NodeId
      attachmentNodeIds.add(nid)
      const mime = (row.mime_type || '').toLowerCase()
      if (mime.startsWith('image/') && mime !== 'image/svg+xml') {
        imageNodeIds.add(nid)
      } else if (mime.startsWith('video/')) {
        videoNodeIds.add(nid)
      }
    }
  }

  const backlinkTargetIds = new Set<NodeId>()
  const backlinks: BacklinkEntry[] = []
  if (tables.has('backlinks')) {
    const blRows = await db.all<{
      source_node_id: string
      target_node_id: string
      start_offset: number
      end_offset: number
      display_text: string
    }>(
      'SELECT source_node_id, target_node_id, start_offset, end_offset, display_text FROM backlinks',
    )
    for (const row of blRows) {
      const targetId = row.target_node_id as NodeId
      backlinkTargetIds.add(targetId)
      backlinks.push({
        source_node_id: row.source_node_id as NodeId,
        target_node_id: targetId,
        start_offset: row.start_offset,
        end_offset: row.end_offset,
        display_text: row.display_text,
      })
    }
  }

  const tagColors = new Map<string, string>()
  if (tables.has('tag_colors')) {
    const tcRows = await db.all<TagColorRow>('SELECT tag, color FROM tag_colors')
    for (const row of tcRows) {
      tagColors.set((row.tag || '').toLowerCase(), (row.color || '').toLowerCase())
    }
  }

  const workspace: Workspace = {
    version: WORKSPACE_VERSION,
    rootPlacementId: workspaceRoot as PlacementId,
    nodes,
    placements,
    edges: [],
  }

  const searchResult = searchRows(workspace, root as PlacementId, rawQuery, {
    showCompleted,
    attachmentNodeIds,
    imageNodeIds,
    videoNodeIds,
    backlinkTargetIds,
    backlinks,
    tagColors,
    weekStart: effectiveWeekStart,
    now: effectiveNow,
  })

  // Apply optional hit limit while preserving complete ancestor paths for retained hits
  let activeHits = searchResult.hits
  let activeRows = searchResult.rows
  if (limit !== null) {
    if (limit === 0) {
      activeHits = new Set<PlacementId>()
      activeRows = []
    } else if (searchResult.hits.size > limit) {
      const limitedHits = new Set<PlacementId>()
      for (const row of searchResult.rows) {
        if (searchResult.hits.has(row.placement.id)) {
          limitedHits.add(row.placement.id)
          if (limitedHits.size >= limit) break
        }
      }
      const included = new Set<PlacementId>()
      for (const hitId of limitedHits) {
        let cur: PlacementId | null = hitId
        while (cur && cur !== root && placementsById.has(cur)) {
          if (included.has(cur)) break
          included.add(cur)
          cur = placementsById.get(cur)!.parentPlacementId
        }
      }
      activeHits = limitedHits
      activeRows = searchResult.rows.filter((row) => included.has(row.placement.id))
    }
  }

  const rows: SearchWorkspaceRow[] = []
  const hits: PlacementId[] = []
  const matches: SearchWorkspaceMatch[] = []

  for (const row of activeRows) {
    const pid = row.placement.id
    const hit = activeHits.has(pid)
    rows.push({
      placementId: pid,
      nodeId: row.node.id,
      parentPlacementId: row.placement.parentPlacementId,
      depth: row.depth,
      rank: row.placement.rank,
      collapsed: row.placement.collapsed,
      kind: row.placement.kind,
      hit,
      isHit: hit,
      text: row.node.text.text,
      note: row.node.note.text,
      completed: row.node.completedAt !== null,
      completedAt: row.node.completedAt,
      createdAt: row.node.createdAt ?? '',
      updatedAt: row.node.updatedAt ?? '',
      layoutMode: row.node.layoutMode,
      matchedIn: searchResult.matchedFields.get(pid) ?? { text: false, note: false },
    })
    if (hit) {
      hits.push(pid)
      matches.push({ placementId: pid, nodeId: row.node.id, depth: row.depth })
    }
  }

  return {
    query: searchResult.query,
    rootPlacementId: root,
    showCompleted,
    rows,
    hits,
    matches,
    matchCount: hits.length,
  }
}

// ---------------------------------------------------------------------------
// 8. Public REST API v1 helpers
// ---------------------------------------------------------------------------

function timingSafeEqualUtf8(a: string, b: string): boolean {
  const encoder = new TextEncoder()
  const bufA = encoder.encode(a)
  const bufB = encoder.encode(b)
  const maxLen = Math.max(bufA.length, bufB.length)
  let diff = bufA.length ^ bufB.length
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0)
  }
  return diff === 0
}

export function verifyApiToken(
  authHeader: string | null | undefined,
  expectedKey: string | null | undefined,
): void {
  const expected = (expectedKey ?? '').trim()
  if (!expected) return
  const header = authHeader ?? ''
  if (!header.startsWith('Bearer ')) {
    throw new CoreError(401, 'Unauthorized')
  }
  const token = header.slice('Bearer '.length).trim()
  if (!token || !timingSafeEqualUtf8(token, expected)) {
    throw new CoreError(401, 'Unauthorized')
  }
}

export interface PublicNodeDto {
  placementId: string
  nodeId: string | null
  parentPlacementId: string | null
  text: string
  note: string
  completed: boolean
  completedAt: string | null
  layoutMode: LayoutMode
  collapsed: boolean
  rank: string
  childCount: number
  createdAt?: string
  updatedAt?: string
  children?: PublicNodeDto[]
}

export interface PublicMutationOptions {
  maxHistory?: number
  blobStore?: BlobStore
}

export async function resolvePublicParentId(
  db: SqliteDriver,
  rawParentId?: string | null,
): Promise<string> {
  if (!rawParentId || !rawParentId.trim()) {
    return ROOT_PLACEMENT_ID
  }
  const candidate = rawParentId.trim()
  const direct = await db.get('SELECT 1 AS ok FROM placements WHERE id = ?', [candidate])
  if (direct) {
    return candidate
  }
  const shortcut = await db.get<{ placement_id: string | null }>(
    "SELECT placement_id FROM shortcuts WHERE lower(code) = lower(?) AND target_type = 'placement'",
    [candidate],
  )
  if (shortcut?.placement_id) {
    const targetExists = await db.get('SELECT 1 AS ok FROM placements WHERE id = ?', [
      shortcut.placement_id,
    ])
    if (targetExists) {
      return shortcut.placement_id
    }
  }
  throw new CoreError(404, `Unknown parent placement: ${candidate}`)
}

export async function nextChildRank(
  db: SqliteDriver,
  parentPlacementId: string,
  position: 'top' | 'bottom' = 'bottom',
): Promise<string> {
  const rows = await db.all<{ rank: string }>(
    'SELECT rank FROM placements WHERE parent_placement_id = ? ORDER BY rank COLLATE BINARY ASC, id ASC',
    [parentPlacementId],
  )
  const ranks = rows.map((row) => row.rank)
  if (ranks.length === 0) return 'a'
  if (position === 'top') {
    const candidate = rankBetween(null, ranks[0])
    return candidate !== null ? candidate : resolveRank(ranks, '0')
  }
  const candidate = rankBetween(ranks[ranks.length - 1], null)
  return candidate !== null ? candidate : resolveRank(ranks, ranks[ranks.length - 1] + 'a')
}

async function buildPublicNodeDto(
  db: SqliteDriver,
  pRow: PlacementRow,
  nRow: NodeRow,
  childCount?: number,
): Promise<PublicNodeDto> {
  const textDoc = safeParseRichText(nRow.text_json)
  const noteDoc = safeParseRichText(nRow.note_json)
  let resolvedChildCount = childCount
  if (resolvedChildCount === undefined) {
    const countRow = await db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM placements WHERE parent_placement_id = ?',
      [pRow.id],
    )
    resolvedChildCount = countRow?.cnt ?? 0
  }
  return {
    placementId: pRow.id,
    nodeId: nRow.id,
    parentPlacementId: pRow.parent_placement_id,
    text: textDoc.text,
    note: noteDoc.text,
    completed: nRow.completed_at !== null,
    completedAt: nRow.completed_at,
    layoutMode: (nRow.layout_mode || 'list') as LayoutMode,
    collapsed: Boolean(pRow.is_collapsed),
    rank: pRow.rank,
    childCount: resolvedChildCount,
    createdAt: nRow.created_at,
    updatedAt: nRow.updated_at,
  }
}

interface PublicChildRow {
  p_id: string
  parent_placement_id: string | null
  node_id: string
  rank: string
  is_collapsed: number
  n_id: string
  text_json: string
  note_json: string
  completed_at: string | null
  layout_mode: string
  created_at: string
  updated_at: string
  child_count: number
}

export async function listPublicChildren(
  db: SqliteDriver,
  parentPlacementId: string,
): Promise<PublicNodeDto[]> {
  const rows = await db.all<PublicChildRow>(
    'SELECT p.id AS p_id, p.parent_placement_id, p.node_id, p.rank, p.is_collapsed, ' +
      'n.id AS n_id, n.text_json, n.note_json, n.completed_at, n.layout_mode, n.created_at, n.updated_at, ' +
      '(SELECT COUNT(*) FROM placements c WHERE c.parent_placement_id = p.id) AS child_count ' +
      'FROM placements p JOIN nodes n ON n.id = p.node_id ' +
      'WHERE p.parent_placement_id = ? ' +
      'ORDER BY p.rank COLLATE BINARY ASC, p.id ASC',
    [parentPlacementId],
  )
  return rows.map((row) => {
    const textDoc = safeParseRichText(row.text_json)
    const noteDoc = safeParseRichText(row.note_json)
    return {
      placementId: row.p_id,
      nodeId: row.n_id,
      parentPlacementId: row.parent_placement_id,
      text: textDoc.text,
      note: noteDoc.text,
      completed: row.completed_at !== null,
      completedAt: row.completed_at,
      layoutMode: (row.layout_mode || 'list') as LayoutMode,
      collapsed: Boolean(row.is_collapsed),
      rank: row.rank,
      childCount: row.child_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  })
}

export async function publicListNodes(
  db: SqliteDriver,
  parentId?: string | null,
): Promise<{ parentId: string; nodes: PublicNodeDto[] }> {
  const resolvedParent = await resolvePublicParentId(db, parentId)
  const nodes = await listPublicChildren(db, resolvedParent)
  return { parentId: resolvedParent, nodes }
}

export async function publicGetNode(
  db: SqliteDriver,
  placementId: string,
): Promise<PublicNodeDto> {
  const pRow = await db.get<PlacementRow>('SELECT * FROM placements WHERE id = ?', [placementId])
  if (!pRow) {
    throw new CoreError(404, 'Node not found')
  }
  const children = await listPublicChildren(db, placementId)
  if (pRow.kind === 'root' || !pRow.node_id) {
    return {
      placementId: pRow.id,
      nodeId: null,
      parentPlacementId: null,
      text: 'Home',
      note: '',
      completed: false,
      completedAt: null,
      layoutMode: 'list',
      collapsed: false,
      rank: pRow.rank,
      childCount: children.length,
      children,
    }
  }
  const nRow = await db.get<NodeRow>('SELECT * FROM nodes WHERE id = ?', [pRow.node_id])
  if (!nRow) {
    throw new CoreError(404, 'Node not found')
  }
  const dto = await buildPublicNodeDto(db, pRow, nRow, children.length)
  dto.children = children
  return dto
}

export async function publicCreateNode(
  db: SqliteDriver,
  body: unknown,
  opts: PublicMutationOptions = {},
): Promise<PublicNodeDto> {
  if (!isPlainObject(body)) {
    throw new CoreError(400, 'Invalid request body')
  }
  const rawParent = 'parentId' in body ? body.parentId : body.parent_id
  if (rawParent !== undefined && rawParent !== null && typeof rawParent !== 'string') {
    throw new CoreError(400, 'parentId must be a string')
  }
  const text = body.text
  if (typeof text !== 'string') {
    throw new CoreError(400, 'text must be a string')
  }
  const note = body.note
  if (note !== undefined && note !== null && typeof note !== 'string') {
    throw new CoreError(400, 'note must be a string')
  }
  const rawLayoutMode =
    'layoutMode' in body
      ? body.layoutMode
      : 'layout_mode' in body
        ? body.layout_mode
        : 'list'
  const layoutMode = rawLayoutMode === null || rawLayoutMode === undefined ? 'list' : rawLayoutMode
  if (typeof layoutMode !== 'string' || !LAYOUT_MODES.has(layoutMode)) {
    throw new CoreError(400, 'Invalid layoutMode')
  }
  const completed = 'completed' in body ? body.completed : false
  if (typeof completed !== 'boolean') {
    throw new CoreError(400, 'completed must be a boolean')
  }
  const position = 'position' in body && body.position !== undefined ? body.position : 'bottom'
  if (position !== 'top' && position !== 'bottom') {
    throw new CoreError(400, "position must be 'top' or 'bottom'")
  }

  const orphans: string[] = []
  const dto = await db.transaction(async () => {
    const resolvedParent = await resolvePublicParentId(db, rawParent as string | null | undefined)
    const rank = await nextChildRank(db, resolvedParent, position)
    const nodeId = newId()
    const placementId = newId()

    const subCommands: Array<Record<string, unknown>> = [
      {
        op: 'createPlacement',
        parentPlacementId: resolvedParent,
        rank,
        text: { text, marks: [] },
        layoutMode,
        newNodeId: nodeId,
        newPlacementId: placementId,
      },
    ]
    if (typeof note === 'string' && note.length > 0) {
      subCommands.push({
        op: 'editNote',
        nodeId,
        placementId,
        note: { text: note, marks: [] },
      })
    }
    if (completed) {
      subCommands.push({
        op: 'toggleCompleted',
        nodeId,
        placementId,
      })
    }

    const cmd: Record<string, unknown> =
      subCommands.length === 1
        ? subCommands[0]
        : { op: 'batch', commands: subCommands }

    await executeCommand(db, cmd, {
      returnDelta: true,
      maxHistory: opts.maxHistory,
      blobStore: opts.blobStore,
      orphanStorageNames: orphans,
    })

    const pRow = await db.get<PlacementRow>('SELECT * FROM placements WHERE id = ?', [placementId])
    const nRow = await db.get<NodeRow>('SELECT * FROM nodes WHERE id = ?', [nodeId])
    if (!pRow || !nRow) {
      throw new CoreError(500, 'Failed to create node')
    }
    return buildPublicNodeDto(db, pRow, nRow, 0)
  })

  if (orphans.length > 0 && opts.blobStore) {
    await unlinkOrphanBlobs(opts.blobStore, orphans)
  }
  return dto
}

export async function publicUpdateNode(
  db: SqliteDriver,
  placementId: string,
  body: unknown,
  opts: PublicMutationOptions = {},
): Promise<PublicNodeDto> {
  if (!isPlainObject(body)) {
    throw new CoreError(400, 'Invalid request body')
  }

  const orphans: string[] = []
  const dto = await db.transaction(async () => {
    const pRow = await db.get<PlacementRow>('SELECT * FROM placements WHERE id = ?', [placementId])
    if (!pRow) {
      throw new CoreError(404, 'Node not found')
    }
    if (pRow.kind === 'root' || !pRow.node_id) {
      throw new CoreError(400, 'Cannot modify root placement')
    }
    const nodeId = pRow.node_id
    const nRow = await db.get<NodeRow>('SELECT * FROM nodes WHERE id = ?', [nodeId])
    if (!nRow) {
      throw new CoreError(404, 'Node not found')
    }

    const subCommands: Array<Record<string, unknown>> = []
    if ('text' in body) {
      if (typeof body.text !== 'string') {
        throw new CoreError(400, 'text must be a string')
      }
      subCommands.push({
        op: 'editText',
        nodeId,
        placementId,
        text: { text: body.text, marks: [] },
      })
    }
    if ('note' in body) {
      if (typeof body.note !== 'string') {
        throw new CoreError(400, 'note must be a string')
      }
      subCommands.push({
        op: 'editNote',
        nodeId,
        placementId,
        note: { text: body.note, marks: [] },
      })
    }
    if ('layoutMode' in body || 'layout_mode' in body) {
      const lm = 'layoutMode' in body ? body.layoutMode : body.layout_mode
      if (typeof lm !== 'string' || !LAYOUT_MODES.has(lm)) {
        throw new CoreError(400, 'Invalid layoutMode')
      }
      subCommands.push({
        op: 'setLayoutMode',
        nodeId,
        placementId,
        layoutMode: lm,
      })
    }
    if ('completed' in body) {
      if (typeof body.completed !== 'boolean') {
        throw new CoreError(400, 'completed must be a boolean')
      }
      const currentlyCompleted = nRow.completed_at !== null
      if (body.completed !== currentlyCompleted) {
        subCommands.push({
          op: 'toggleCompleted',
          nodeId,
          placementId,
        })
      }
    }

    if (subCommands.length > 0) {
      const cmd: Record<string, unknown> =
        subCommands.length === 1
          ? subCommands[0]
          : { op: 'batch', commands: subCommands }
      await executeCommand(db, cmd, {
        returnDelta: true,
        maxHistory: opts.maxHistory,
        blobStore: opts.blobStore,
        orphanStorageNames: orphans,
      })
    }

    const pAfter = await db.get<PlacementRow>('SELECT * FROM placements WHERE id = ?', [placementId])
    const nAfter = await db.get<NodeRow>('SELECT * FROM nodes WHERE id = ?', [nodeId])
    if (!pAfter || !nAfter) {
      throw new CoreError(404, 'Node not found')
    }
    return buildPublicNodeDto(db, pAfter, nAfter)
  })

  if (orphans.length > 0 && opts.blobStore) {
    await unlinkOrphanBlobs(opts.blobStore, orphans)
  }
  return dto
}

export async function publicCompleteNode(
  db: SqliteDriver,
  placementId: string,
  completed = true,
  opts: PublicMutationOptions = {},
): Promise<PublicNodeDto> {
  if (typeof completed !== 'boolean') {
    throw new CoreError(400, 'completed must be a boolean')
  }
  return publicUpdateNode(db, placementId, { completed }, opts)
}

export async function publicUncompleteNode(
  db: SqliteDriver,
  placementId: string,
  opts: PublicMutationOptions = {},
): Promise<PublicNodeDto> {
  return publicUpdateNode(db, placementId, { completed: false }, opts)
}

export async function publicMoveNode(
  db: SqliteDriver,
  placementId: string,
  body: unknown,
  opts: PublicMutationOptions = {},
): Promise<PublicNodeDto> {
  if (!isPlainObject(body)) {
    throw new CoreError(400, 'Invalid request body')
  }
  const rawParent = 'parentId' in body ? body.parentId : body.parent_id
  if (rawParent !== undefined && rawParent !== null && typeof rawParent !== 'string') {
    throw new CoreError(400, 'parentId must be a string')
  }
  const position = 'position' in body && body.position !== undefined ? body.position : 'bottom'
  if (position !== 'top' && position !== 'bottom') {
    throw new CoreError(400, "position must be 'top' or 'bottom'")
  }
  const explicitRank = 'rank' in body && body.rank !== undefined ? body.rank : null
  if (explicitRank !== null && typeof explicitRank !== 'string') {
    throw new CoreError(400, 'rank must be a string')
  }

  const orphans: string[] = []
  const dto = await db.transaction(async () => {
    const pRow = await db.get<PlacementRow>('SELECT * FROM placements WHERE id = ?', [placementId])
    if (!pRow) {
      throw new CoreError(404, 'Node not found')
    }
    if (pRow.kind === 'root' || !pRow.node_id) {
      throw new CoreError(400, 'Cannot move root placement')
    }
    const resolvedParent = await resolvePublicParentId(db, rawParent as string | null | undefined)
    const rank = explicitRank ?? (await nextChildRank(db, resolvedParent, position))
    await executeCommand(
      db,
      {
        op: 'movePlacement',
        placementId,
        parentPlacementId: resolvedParent,
        rank,
      },
      {
        returnDelta: true,
        maxHistory: opts.maxHistory,
        blobStore: opts.blobStore,
        orphanStorageNames: orphans,
      },
    )
    const pAfter = await db.get<PlacementRow>('SELECT * FROM placements WHERE id = ?', [placementId])
    const nAfter = await db.get<NodeRow>('SELECT * FROM nodes WHERE id = ?', [pRow.node_id])
    if (!pAfter || !nAfter) {
      throw new CoreError(404, 'Node not found')
    }
    return buildPublicNodeDto(db, pAfter, nAfter)
  })

  if (orphans.length > 0 && opts.blobStore) {
    await unlinkOrphanBlobs(opts.blobStore, orphans)
  }
  return dto
}

export async function publicDeleteNode(
  db: SqliteDriver,
  placementId: string,
  opts: PublicMutationOptions = {},
): Promise<{ ok: true; placementId: string }> {
  const orphans: string[] = []
  await db.transaction(async () => {
    const pRow = await db.get<PlacementRow>('SELECT * FROM placements WHERE id = ?', [placementId])
    if (!pRow) {
      throw new CoreError(404, 'Node not found')
    }
    if (pRow.kind === 'root') {
      throw new CoreError(400, 'Cannot delete root placement')
    }
    await executeCommand(
      db,
      { op: 'deletePlacement', placementId, mode: 'location' },
      {
        returnDelta: true,
        maxHistory: opts.maxHistory,
        blobStore: opts.blobStore,
        orphanStorageNames: orphans,
      },
    )
  })

  if (orphans.length > 0 && opts.blobStore) {
    await unlinkOrphanBlobs(opts.blobStore, orphans)
  }
  return { ok: true, placementId }
}

export interface PublicSearchOptions {
  query: string
  rootPlacementId?: string | null
  showCompleted?: boolean
  limit?: number | null
}

export async function publicSearchNodes(
  db: SqliteDriver,
  opts: PublicSearchOptions,
): Promise<{ query: string; total: number; results: PublicNodeDto[] }> {
  if (
    opts.limit !== undefined &&
    opts.limit !== null &&
    (typeof opts.limit !== 'number' || !Number.isInteger(opts.limit) || opts.limit < 0)
  ) {
    throw new CoreError(400, 'Invalid limit')
  }
  const raw = await searchWorkspace(db, opts.query, {
    showCompleted: opts.showCompleted ?? true,
    rootPlacementId: opts.rootPlacementId,
    limit: opts.limit,
  })
  const results: PublicNodeDto[] = []
  for (const pid of raw.hits) {
    const pRow = await db.get<PlacementRow>('SELECT * FROM placements WHERE id = ?', [pid])
    if (!pRow || !pRow.node_id) continue
    const nRow = await db.get<NodeRow>('SELECT * FROM nodes WHERE id = ?', [pRow.node_id])
    if (!nRow) continue
    results.push(await buildPublicNodeDto(db, pRow, nRow))
  }
  return {
    query: opts.query,
    total: results.length,
    results,
  }
}
