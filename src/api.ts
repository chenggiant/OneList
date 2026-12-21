import { isWorkspace, type Command, type CommandResult, type Cursor, type Workspace } from './domain'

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
