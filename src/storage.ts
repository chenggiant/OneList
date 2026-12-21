import { loadWorkspace, runCommand, history as historyCommand } from './api'
import { emptyRichText, type Command, type CommandResult, type Cursor, type Workspace } from './domain'

export async function connect() {
  return { initial: await loadWorkspace() }
}

export async function saveCommand(command: Command, cursor: Cursor): Promise<CommandResult> {
  return runCommand(command, cursor)
}

export function download(data: Workspace) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'LoomTree-' + new Date().toISOString().replaceAll(':', '-') + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

export const newRichText = emptyRichText
export { historyCommand }
