import {
  isWorkspace,
  isWorkspaceDelta,
  type AppSettings,
  type Attachment,
  type BacklinkEntry,
  type Command,
  type CommandResult,
  type Cursor,
  type ExportFormat,
  type FoundDateItem,
  type NodeId,
  type PlacementId,
  type ShortcutItem,
  type ShortcutTargetType,
  type StarredItem,
  type TagIndexEntry,
  type Workspace,
} from './domain'

export function parseApiError(raw: string, fallback: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      if (typeof record.detail === 'string' && record.detail.trim()) {
        return record.detail.trim()
      }
      if (Array.isArray(record.detail) && record.detail.length > 0) {
        const messages = record.detail
          .map((item) => {
            if (typeof item === 'string') return item.trim()
            if (item && typeof item === 'object') {
              const entry = item as Record<string, unknown>
              const msg = typeof entry.msg === 'string' ? entry.msg.trim() : ''
              if (msg) {
                const loc = Array.isArray(entry.loc)
                  ? entry.loc.filter((part) => part !== 'body').join('.')
                  : ''
                return loc ? `${loc}: ${msg}` : msg
              }
            }
            return ''
          })
          .filter(Boolean)
        if (messages.length > 0) return messages.join('; ')
      }
      if (typeof record.message === 'string' && record.message.trim()) {
        return record.message.trim()
      }
      if (typeof record.error === 'string' && record.error.trim()) {
        return record.error.trim()
      }
    }
  } catch {
    // Plain-text error body; return as-is.
  }
  return trimmed
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    return parseApiError(await response.text(), fallback)
  } catch {
    return fallback
  }
}

function isValidCommandResult(data: unknown): data is CommandResult {
  if (!data || typeof data !== 'object') return false
  const record = data as Record<string, unknown>
  if ('refreshMeta' in record && record.refreshMeta !== undefined && typeof record.refreshMeta !== 'boolean') {
    return false
  }
  if ('delta' in record && isWorkspaceDelta(record.delta)) return true
  if ('snapshot' in record && isWorkspace(record.snapshot)) return true
  return false
}

export async function loadWorkspace(): Promise<Workspace> {
  const response = await fetch('/api/workspace', { headers: { Accept: 'application/json' } })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to load local workspace'))
  const data: unknown = await response.json()
  if (!isWorkspace(data)) throw Error('Invalid workspace response')
  return data
}

export async function runCommand(command: Command, cursor: Cursor): Promise<CommandResult> {
  const response = await fetch('/api/commands', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-LoomTree-Response': 'delta',
    },
    body: JSON.stringify({ ...command, cursor }),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Command failed'))
  const data: unknown = await response.json()
  if (!isValidCommandResult(data)) throw Error('Invalid command response')
  return data
}

export function setColumnWidth(
  input: { nodeId?: NodeId; placementId?: PlacementId; width: number | null; beforeCursor?: Cursor },
  cursor: Cursor,
): Promise<CommandResult> {
  return runCommand({ op: 'setColumnWidth', ...input }, cursor)
}

export function insertTableColumn(
  input: { tablePlacementId: PlacementId; index?: number; headerText?: string; ensureHeaderRow?: boolean; beforeCursor?: Cursor },
  cursor: Cursor,
): Promise<CommandResult> {
  return runCommand({ op: 'insertTableColumn', ...input }, cursor)
}

export function moveTableColumn(
  input: { tablePlacementId: PlacementId; fromIndex: number; toIndex: number; beforeCursor?: Cursor },
  cursor: Cursor,
): Promise<CommandResult> {
  return runCommand({ op: 'moveTableColumn', ...input }, cursor)
}

export function duplicateTableColumn(
  input: { tablePlacementId: PlacementId; index: number; beforeCursor?: Cursor },
  cursor: Cursor,
): Promise<CommandResult> {
  return runCommand({ op: 'duplicateTableColumn', ...input }, cursor)
}

export function deleteTableColumn(
  input: { tablePlacementId: PlacementId; index: number; beforeCursor?: Cursor },
  cursor: Cursor,
): Promise<CommandResult> {
  return runCommand({ op: 'deleteTableColumn', ...input }, cursor)
}

export async function history(kind: 'undo' | 'redo'): Promise<CommandResult> {
  const response = await fetch('/api/history/' + kind, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'X-LoomTree-Response': 'delta',
    },
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'History command failed'))
  const data: unknown = await response.json()
  if (!isValidCommandResult(data)) throw Error('Invalid history response')
  return data
}

export async function loadAllBacklinks(): Promise<BacklinkEntry[]> {
  const response = await fetch('/api/backlinks', { headers: { Accept: 'application/json' } })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to load backlinks'))
  const data: unknown = await response.json()
  return Array.isArray(data) ? (data as BacklinkEntry[]) : []
}

export async function loadAttachments(): Promise<Attachment[]> {
  const response = await fetch('/api/attachments', { headers: { Accept: 'application/json' } })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to load attachments'))
  const data: unknown = await response.json()
  return Array.isArray(data) ? (data as Attachment[]) : []
}

export async function uploadAttachment(nodeId: NodeId, file: File): Promise<Attachment> {
  const response = await fetch('/api/nodes/' + encodeURIComponent(nodeId) + '/attachments', {
    method: 'POST',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-Filename': encodeURIComponent(file.name || 'attachment.bin'),
      Accept: 'application/json',
    },
    body: file,
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Upload failed'))
  return (await response.json()) as Attachment
}

export async function updateAttachmentWidth(attachmentId: string, displayWidth: number): Promise<Attachment> {
  const response = await fetch('/api/attachments/' + encodeURIComponent(attachmentId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ displayWidth }),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to resize attachment'))
  return (await response.json()) as Attachment
}

export async function deleteAttachment(attachmentId: string): Promise<void> {
  const response = await fetch('/api/attachments/' + encodeURIComponent(attachmentId), { method: 'DELETE' })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to delete attachment'))
}

export async function loadStarred(): Promise<StarredItem[]> {
  const response = await fetch('/api/starred', { headers: { Accept: 'application/json' } })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to load starred items'))
  const data: unknown = await response.json()
  return Array.isArray(data) ? (data as StarredItem[]) : []
}

export async function createStarred(input: {
  kind: 'page' | 'search'
  placementId: PlacementId | null
  query?: string
  label?: string
}): Promise<StarredItem> {
  const response = await fetch('/api/starred', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to star item'))
  return (await response.json()) as StarredItem
}

export async function renameStarred(starId: string, label: string): Promise<StarredItem> {
  const response = await fetch('/api/starred/' + encodeURIComponent(starId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ label }),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to rename starred item'))
  return (await response.json()) as StarredItem
}

export async function deleteStarred(starId: string): Promise<void> {
  const response = await fetch('/api/starred/' + encodeURIComponent(starId), { method: 'DELETE' })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to remove starred item'))
}

export async function reorderStarred(ids: string[]): Promise<StarredItem[]> {
  const response = await fetch('/api/starred/reorder', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ ids }),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to reorder starred items'))
  const data: unknown = await response.json()
  return Array.isArray(data) ? (data as StarredItem[]) : []
}

export async function listShortcuts(): Promise<ShortcutItem[]> {
  const response = await fetch('/api/shortcuts', { headers: { Accept: 'application/json' } })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to load shortcuts'))
  const data: unknown = await response.json()
  if (Array.isArray(data)) return data as ShortcutItem[]
  if (data && typeof data === 'object' && 'shortcuts' in data && Array.isArray((data as { shortcuts: unknown }).shortcuts)) {
    return (data as { shortcuts: ShortcutItem[] }).shortcuts
  }
  return []
}

export async function createShortcut(input: {
  code: string
  targetType: ShortcutTargetType
  placementId?: PlacementId | null
  query?: string | null
  label?: string
}): Promise<ShortcutItem> {
  const response = await fetch('/api/shortcuts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to create shortcut'))
  return (await response.json()) as ShortcutItem
}

export async function updateShortcut(
  shortcutId: string,
  patch: {
    code?: string
    label?: string
    placementId?: PlacementId | null
    query?: string | null
  },
): Promise<ShortcutItem> {
  const response = await fetch('/api/shortcuts/' + encodeURIComponent(shortcutId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(patch),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to update shortcut'))
  return (await response.json()) as ShortcutItem
}

export async function deleteShortcut(shortcutId: string): Promise<void> {
  const response = await fetch('/api/shortcuts/' + encodeURIComponent(shortcutId), { method: 'DELETE' })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to delete shortcut'))
}

export async function fetchFoundDates(params?: {
  from?: string
  to?: string
  rootPlacementId?: PlacementId
}): Promise<FoundDateItem[]> {
  const search = new URLSearchParams()
  if (params?.from) search.set('from', params.from)
  if (params?.to) search.set('to', params.to)
  if (params?.rootPlacementId) search.set('rootPlacementId', params.rootPlacementId)
  const qs = search.toString()
  const response = await fetch('/api/dates/found' + (qs ? `?${qs}` : ''), {
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to load found dates'))
  const data: unknown = await response.json()
  if (Array.isArray(data)) return data as FoundDateItem[]
  if (data && typeof data === 'object' && 'dates' in data && Array.isArray((data as { dates: unknown }).dates)) {
    return (data as { dates: FoundDateItem[] }).dates
  }
  return []
}

export async function loadTagColors(): Promise<Record<string, string>> {
  const response = await fetch('/api/tag-colors', { headers: { Accept: 'application/json' } })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to load tag colors'))
  const data: unknown = await response.json()
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, string>) : {}
}

export async function fetchTags(): Promise<TagIndexEntry[]> {
  const response = await fetch('/api/tags', { headers: { Accept: 'application/json' } })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to load tags'))
  const data: unknown = await response.json()
  if (Array.isArray(data)) return data as TagIndexEntry[]
  if (data && typeof data === 'object' && 'tags' in data && Array.isArray((data as { tags: unknown }).tags)) {
    return (data as { tags: TagIndexEntry[] }).tags
  }
  return []
}

export async function saveTagColor(tag: string, color: string | null): Promise<Record<string, string>> {
  const response = await fetch('/api/tag-colors', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ tag, color }),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to update tag color'))
  return (await response.json()) as Record<string, string>
}

export async function loadSettings(): Promise<AppSettings> {
  const response = await fetch('/api/settings', { headers: { Accept: 'application/json' } })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to load settings'))
  const data: unknown = await response.json()
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as AppSettings) : {}
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const response = await fetch('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(patch),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Unable to save settings'))
  const data: unknown = await response.json()
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as AppSettings) : {}
}

export async function fetchLinkTitle(url: string): Promise<string | null> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 6000)
  try {
    const response = await fetch('/api/link-title?url=' + encodeURIComponent(url), {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!response.ok) return null
    const data: unknown = await response.json()
    if (data && typeof data === 'object' && 'title' in data) {
      const title = (data as { title: unknown }).title
      if (typeof title === 'string' && title.trim()) return title.trim()
    }
    return null
  } catch {
    return null
  } finally {
    window.clearTimeout(timer)
  }
}

function normalizeImportResult(data: unknown): CommandResult {
  if (isValidCommandResult(data)) return data
  if (isWorkspace(data)) {
    return {
      snapshot: data,
      cursor: { placementId: null, start: 0, end: 0 },
    }
  }
  throw Error('Invalid import response')
}

export async function exportNodes(input: {
  format: ExportFormat
  placementId?: PlacementId
  placementIds?: PlacementId[]
}): Promise<{ format: string; content: string; filename: string }> {
  const response = await fetch('/api/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Export failed'))
  const data: unknown = await response.json()
  if (
    !data
    || typeof data !== 'object'
    || typeof (data as Record<string, unknown>).format !== 'string'
    || typeof (data as Record<string, unknown>).content !== 'string'
    || typeof (data as Record<string, unknown>).filename !== 'string'
  ) {
    throw Error('Invalid export response')
  }
  const record = data as { format: string; content: string; filename: string }
  return { format: record.format, content: record.content, filename: record.filename }
}

export async function importMarkdown(input: {
  markdown: string
  mode?: 'clean' | 'append'
  parentPlacementId?: PlacementId
}): Promise<CommandResult> {
  const response = await fetch('/api/import/markdown', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Markdown import failed'))
  const data: unknown = await response.json()
  return normalizeImportResult(data)
}

export async function importOpml(input: {
  opml: string
  mode?: 'clean' | 'append'
  parentPlacementId?: PlacementId
}): Promise<CommandResult> {
  const response = await fetch('/api/import/opml', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'OPML import failed'))
  const data: unknown = await response.json()
  return normalizeImportResult(data)
}

export async function importPlain(input: {
  text: string
  mode?: 'clean' | 'append'
  parentPlacementId?: PlacementId
}): Promise<CommandResult> {
  const response = await fetch('/api/import/plain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw Error(await readErrorMessage(response, 'Plain text import failed'))
  const data: unknown = await response.json()
  return normalizeImportResult(data)
}
