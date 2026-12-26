import { useLayoutEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { isWorkspace, type Workspace } from './domain'
import { focusFirstFocusable, trapTabKey } from './Modal'
import { Icon } from './icons'
import './interchange.css'

type ImportFormat = 'auto' | 'opml' | 'plain'
type ConcreteFormat = 'opml' | 'plain'
type ExportAction = 'download' | 'copy'

function isImportFormat(value: string): value is ImportFormat {
  return value === 'auto' || value === 'opml' || value === 'plain'
}

async function responseError(response: Response, fallback: string): Promise<string> {
  const body = await response.text()
  if (!body) return fallback
  try {
    const parsed: unknown = JSON.parse(body)
    if (parsed && typeof parsed === 'object' && 'detail' in parsed && typeof parsed.detail === 'string') {
      return parsed.detail
    }
  } catch {
    // Plain-text error responses are shown as-is.
  }
  return body
}

function detectFormat(content: string): ConcreteFormat {
  return content.trimStart().startsWith('<') ? 'opml' : 'plain'
}

async function importWorkspace(format: ConcreteFormat, content: string): Promise<Workspace> {
  const response = await fetch('/api/import/' + format, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(format === 'opml' ? { opml: content } : { text: content }),
  })
  if (!response.ok) throw new Error(await responseError(response, 'Import failed'))
  const data: unknown = await response.json()
  if (!isWorkspace(data)) throw new Error('Invalid workspace response')
  return data
}

async function fetchExport(format: ConcreteFormat): Promise<string> {
  const response = await fetch('/api/export/' + format, { headers: { Accept: 'text/plain' } })
  if (!response.ok) throw new Error(await responseError(response, 'Export failed'))
  return response.text()
}

function downloadText(content: string, filename: string, mimeType: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

async function copyText(content: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(content)
      return
    } catch {
      // Fall through to the selection-based copy path.
    }
  }
  const area = document.createElement('textarea')
  area.value = content
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  const copied = document.execCommand('copy')
  area.remove()
  if (!copied) throw new Error('Clipboard unavailable')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Interchange failed'
}

function InterchangeDialog({ close, onImported }: { close: () => void; onImported: (workspace: Workspace) => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const [format, setFormat] = useState<ImportFormat>('auto')
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    previousFocus.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null
    if (dialog && !dialog.open) {
      dialog.showModal()
      focusFirstFocusable(dialog)
    }
    return () => {
      if (dialog?.open) dialog.close()
      if (previousFocus.current?.isConnected) previousFocus.current.focus()
    }
  }, [])

  async function handleImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!content.trim() || busy) return
    const selected = format === 'auto' ? detectFormat(content) : format
    setBusy(true)
    setStatus('')
    setError('')
    try {
      const workspace = await importWorkspace(selected, content)
      onImported(workspace)
      close()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    setStatus('')
    setError('')
    try {
      const text = await file.text()
      setContent(text)
      const lower = file.name.toLowerCase()
      if (lower.endsWith('.opml') || lower.endsWith('.xml')) setFormat('opml')
      else if (lower.endsWith('.txt')) setFormat('plain')
      setStatus('Loaded ' + file.name)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      event.target.value = ''
    }
  }

  async function handleExport(formatToExport: ConcreteFormat, action: ExportAction) {
    if (busy) return
    setBusy(true)
    setStatus('')
    setError('')
    try {
      const text = await fetchExport(formatToExport)
      const label = formatToExport === 'opml' ? 'OPML' : 'plain text'
      if (action === 'download') {
        downloadText(
          text,
          formatToExport === 'opml' ? 'LoomTree.opml' : 'LoomTree.txt',
          formatToExport === 'opml' ? 'text/x-opml' : 'text/plain',
        )
        setStatus('Downloaded ' + label)
      } else {
        await copyText(text)
        setStatus('Copied ' + label)
      }
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="interchange-dialog"
      aria-label="Import and export"
      data-testid="interchange-dialog"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) close()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          if (!busy) close()
          return
        }
        trapTabKey(event, dialogRef.current)
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && !busy) close()
      }}
    >
      <div className="sheet interchange-sheet">
        <header>
          <strong>Import and export</strong>
          <button
            type="button"
            className="wf-icon-btn"
            title="Close"
            aria-label="Close"
            disabled={busy}
            onClick={close}
          >
            <Icon name="close" size={16} />
          </button>
        </header>

        {status && <p className="interchange-status" role="status">{status}</p>}
        {error && <p className="interchange-error" role="alert">{error}</p>}

        <section className="interchange-section" aria-labelledby="interchange-import-title">
          <h3 id="interchange-import-title">Import into clean workspace</h3>
          <p className="interchange-hint">
            OPML keeps notes, marks, completion, mirrors, board mode and collapse state. Plain text imports an indented outline.
          </p>
          <form onSubmit={handleImport}>
            <div className="interchange-field">
              <label htmlFor="interchange-format">Format</label>
              <select
                id="interchange-format"
                data-testid="interchange-format"
                aria-label="Import format"
                value={format}
                disabled={busy}
                onChange={(event) => {
                  if (isImportFormat(event.target.value)) setFormat(event.target.value)
                }}
              >
                <option value="auto">Auto-detect</option>
                <option value="opml">OPML</option>
                <option value="plain">Plain text</option>
              </select>
            </div>
            <div className="interchange-field">
              <label htmlFor="interchange-content">Paste or load content</label>
              <textarea
                id="interchange-content"
                data-testid="interchange-content"
                aria-label="Import content"
                rows={6}
                value={content}
                disabled={busy}
                placeholder="Paste OPML or indented plain text…"
                onChange={(event) => setContent(event.target.value)}
              />
            </div>
            <div className="interchange-field">
              <label htmlFor="interchange-file">Or choose a file</label>
              <input
                id="interchange-file"
                data-testid="interchange-file"
                type="file"
                aria-label="Import file"
                accept=".opml,.xml,.txt,text/plain,text/x-opml"
                disabled={busy}
                onChange={handleFile}
              />
            </div>
            <p className="interchange-warning" role="note">
              Importing into a clean workspace replaces existing outline data once cleared. Export a backup below before overwriting data you want to keep.
            </p>
            <div className="interchange-actions">
              <button className="primary" type="submit" data-testid="interchange-import" disabled={busy || !content.trim()}>
                Import
              </button>
            </div>
          </form>
        </section>

        <section className="interchange-section" aria-labelledby="interchange-export-title">
          <h3 id="interchange-export-title">Export workspace</h3>
          <div className="interchange-export-grid">
            <button type="button" data-testid="export-opml-download" disabled={busy} onClick={() => void handleExport('opml', 'download')}>
              Download OPML
            </button>
            <button type="button" data-testid="export-opml-copy" disabled={busy} onClick={() => void handleExport('opml', 'copy')}>
              Copy OPML
            </button>
            <button type="button" data-testid="export-plain-download" disabled={busy} onClick={() => void handleExport('plain', 'download')}>
              Download plain text
            </button>
            <button type="button" data-testid="export-plain-copy" disabled={busy} onClick={() => void handleExport('plain', 'copy')}>
              Copy plain text
            </button>
          </div>
        </section>
      </div>
    </dialog>
  )
}

export function Interchange({
  onImported,
  open: controlledOpen,
  onOpenChange,
}: {
  onImported: (workspace: Workspace) => void
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = controlledOpen ?? uncontrolledOpen
  const setOpen = onOpenChange ?? setUncontrolledOpen
  return (
    <>
      <button
        type="button"
        className="wf-icon-btn"
        data-testid="interchange-toggle"
        aria-label="Import / Export"
        title="Import / Export"
        onClick={() => setOpen(true)}
      >
        <Icon name="download" size={17} />
      </button>
      {open && <InterchangeDialog close={() => setOpen(false)} onImported={onImported} />}
    </>
  )
}
