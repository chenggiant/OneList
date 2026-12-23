import {
  isWorkspace,
  type Attachment,
  type BacklinkEntry,
  type Command,
  type CommandResult,
  type Cursor,
  type NodeId,
  type PlacementId,
  type StarredItem,
  type Workspace,
} from './domain'

export async function loadWorkspace(): Promise<Workspace> {
  const response = await fetch('/api/workspace', { headers: { Accept: 'application/json' } })
  if (!response.ok) throw Error('Unable to load local workspace')
  const data: unknown = await response.json()
  if (!isWorkspace(data)) throw Error('Invalid workspace response')
  return data
}

export async function runCommand(command: Command, cursor: Cursor): Promise<CommandResult> {
  const response = await fetch('/api/commands', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...command, cursor }),
  })
  if (!response.ok) throw Error(await response.text())
  const data: unknown = await response.json()
  if (!data || typeof data !== 'object' || !('snapshot' in data) || !isWorkspace(data.snapshot)) throw Error('Invalid command response')
  return data as CommandResult
}

export async function history(kind: 'undo' | 'redo'): Promise<CommandResult> {
  const response = await fetch('/api/history/' + kind, { method: 'POST', headers: { Accept: 'application/json' } })
  if (!response.ok) throw Error('History command failed')
  const data: unknown = await response.json()
  if (!data || typeof data !== 'object' || !('snapshot' in data) || !isWorkspace(data.snapshot)) throw Error('Invalid history response')
  return data as CommandResult
}

export async function loadAllBacklinks(): Promise<BacklinkEntry[]> {
  const response = await fetch('/api/backlinks', { headers: { Accept: 'application/json' } })
  if (!response.ok) return []
  const data: unknown = await response.json()
  return Array.isArray(data) ? (data as BacklinkEntry[]) : []
}

export async function loadAttachments(): Promise<Attachment[]> {
  const response = await fetch('/api/attachments', { headers: { Accept: 'application/json' } })
  if (!response.ok) return []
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
  if (!response.ok) throw Error(await response.text() || 'Upload failed')
  return (await response.json()) as Attachment
}

export async function updateAttachmentWidth(attachmentId: string, displayWidth: number): Promise<Attachment> {
  const response = await fetch('/api/attachments/' + encodeURIComponent(attachmentId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ displayWidth }),
  })
  if (!response.ok) throw Error('Unable to resize attachment')
  return (await response.json()) as Attachment
}

export async function deleteAttachment(attachmentId: string): Promise<void> {
  const response = await fetch('/api/attachments/' + encodeURIComponent(attachmentId), { method: 'DELETE' })
  if (!response.ok) throw Error('Unable to delete attachment')
}

export async function loadStarred(): Promise<StarredItem[]> {
  const response = await fetch('/api/starred', { headers: { Accept: 'application/json' } })
  if (!response.ok) return []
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
  if (!response.ok) throw Error('Unable to star item')
  return (await response.json()) as StarredItem
}

export async function renameStarred(starId: string, label: string): Promise<StarredItem> {
  const response = await fetch('/api/starred/' + encodeURIComponent(starId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ label }),
  })
  if (!response.ok) throw Error('Unable to rename starred item')
  return (await response.json()) as StarredItem
}

export async function deleteStarred(starId: string): Promise<void> {
  const response = await fetch('/api/starred/' + encodeURIComponent(starId), { method: 'DELETE' })
  if (!response.ok) throw Error('Unable to remove starred item')
}

export async function loadTagColors(): Promise<Record<string, string>> {
  const response = await fetch('/api/tag-colors', { headers: { Accept: 'application/json' } })
  if (!response.ok) return {}
  const data: unknown = await response.json()
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, string>) : {}
}

export async function saveTagColor(tag: string, color: string | null): Promise<Record<string, string>> {
  const response = await fetch('/api/tag-colors', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ tag, color }),
  })
  if (!response.ok) throw Error('Unable to update tag color')
  return (await response.json()) as Record<string, string>
}
