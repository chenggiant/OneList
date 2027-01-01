import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { exportNodes, importMarkdown, importOpml, importPlain, loadWorkspace } from './api'
import type { ExportFormat, PlacementId, Workspace } from './domain'
import { hasStructuredMarkdown } from './editor/pasteParser'
import { focusFirstFocusable, trapTabKey } from './Modal'
import { Icon } from './icons'
import './interchange.css'

export type ExportScope = {
  label: string
  placementId?: PlacementId
  placementIds?: PlacementId[]
}

type ImportFormat = 'auto' | 'opml' | 'markdown' | 'plain'
type ConcreteImportFormat = 'opml' | 'markdown' | 'plain'
type ImportMode = 'append' | 'clean'
type ExportAction = 'download' | 'copy'

const EXPORT_FORMAT_OPTIONS: ReadonlyArray<{ id: ExportFormat; label: string; testId: string; mime: string; fallbackFile: string }> = [
  { id: 'opml', label: 'OPML', testId: 'export-format-opml', mime: 'text/x-opml', fallbackFile: 'LoomTree.opml' },
  { id: 'markdown', label: 'Markdown', testId: 'export-format-markdown', mime: 'text/markdown', fallbackFile: 'LoomTree.md' },
  { id: 'plain', label: 'Plain Text', testId: 'export-format-plain', mime: 'text/plain', fallbackFile: 'LoomTree.txt' },
  { id: 'html', label: 'Formatted (HTML)', testId: 'export-format-html', mime: 'text/html', fallbackFile: 'LoomTree.html' },
]

function isImportFormat(value: string): value is ImportFormat {
  return value === 'auto' || value === 'opml' || value === 'markdown' || value === 'plain'
}

function detectImportFormat(content: string): ConcreteImportFormat {
  const trimmed = content.trimStart()
  if (trimmed.startsWith('<')) return 'opml'
  if (
    /^(?:#{1,3}\s+|(?:[-*+•]\s+)?\[[ xX]\]\s+|>\s|---+|\*\*\*+|___+|`{3,}|~{3,})/m.test(content)
    || /(?:\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))/.test(content)
  ) {
    return 'markdown'
  }
  return 'plain'
}

async function fetchLegacyExport(format: 'opml' | 'plain'): Promise<string> {
  const response = await fetch('/api/export/' + format, { headers: { Accept: 'text/plain' } })
  if (!response.ok) {
    const body = await response.text()
    throw new Error(body || 'Export failed')
  }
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

async function copyFormattedHtml(html: string): Promise<void> {
  if (
    navigator.clipboard
    && typeof navigator.clipboard.write === 'function'
    && typeof ClipboardItem !== 'undefined'
    && window.isSecureContext
  ) {
    try {
      const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      })
      await navigator.clipboard.write([item])
      return
    } catch {
      // Fall through to plain text clipboard copy.
    }
  }
  await copyText(html)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Interchange failed'
}

function InterchangeDialog({
  close,
  onImported,
  exportScope,
  currentRootId,
  hasItems,
  fallbackFocus,
}: {
  close: () => void
  onImported: (workspace: Workspace) => void
  exportScope?: ExportScope | null
  currentRootId?: PlacementId
  hasItems?: boolean
  fallbackFocus?: () => HTMLElement | null
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const [format, setFormat] = useState<ImportFormat>('auto')
  const [importMode, setImportMode] = useState<ImportMode>(hasItems === false ? 'clean' : 'append')
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  const [useScopedExport, setUseScopedExport] = useState(Boolean(exportScope))
  const [exportFormat, setExportFormat] = useState<ExportFormat>(exportScope ? 'markdown' : 'markdown')
  const [previewContent, setPreviewContent] = useState('')
  const [previewFilename, setPreviewFilename] = useState('LoomTree.md')
  const [previewLoading, setPreviewLoading] = useState(false)

  const activeScope = useScopedExport && exportScope ? exportScope : null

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
      else fallbackFocus?.()?.focus()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setPreviewLoading(true)
    const input = {
      format: exportFormat,
      ...(activeScope?.placementId ? { placementId: activeScope.placementId } : {}),
      ...(activeScope?.placementIds?.length ? { placementIds: activeScope.placementIds } : {}),
    }
    exportNodes(input)
      .then((res) => {
        if (cancelled) return
        setPreviewContent(res.content)
        setPreviewFilename(res.filename)
      })
      .catch(async () => {
        if (cancelled) return
        // Graceful fallback if /api/export is unavailable for opml/plain
        if (!activeScope && (exportFormat === 'opml' || exportFormat === 'plain')) {
          try {
            const text = await fetchLegacyExport(exportFormat)
            if (cancelled) return
            setPreviewContent(text)
            setPreviewFilename(exportFormat === 'opml' ? 'LoomTree.opml' : 'LoomTree.txt')
            return
          } catch {
            // Fall through.
          }
        }
        setPreviewContent('')
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [exportFormat, activeScope?.placementId, activeScope?.placementIds])

  async function handleImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!content.trim() || busy) return
    const selected: ConcreteImportFormat = format === 'auto'
      ? detectImportFormat(content)
      : format
    setBusy(true)
    setStatus('')
    setError('')
    try {
      const parentPlacementId = importMode === 'append' ? currentRootId : undefined
      let result
      if (selected === 'opml') {
        result = await importOpml({ opml: content, mode: importMode, parentPlacementId })
      } else if (selected === 'markdown') {
        result = await importMarkdown({ markdown: content, mode: importMode, parentPlacementId })
      } else {
        result = await importPlain({ text: content, mode: importMode, parentPlacementId })
      }
      const nextWorkspace = result.snapshot ?? await loadWorkspace()
      onImported(nextWorkspace)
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
      else if (lower.endsWith('.md') || lower.endsWith('.markdown')) setFormat('markdown')
      else if (lower.endsWith('.txt')) setFormat(hasStructuredMarkdown(text) ? 'auto' : 'plain')
      setStatus('Loaded ' + file.name)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      event.target.value = ''
    }
  }

  async function handleQuickExport(formatToExport: 'opml' | 'plain', action: ExportAction) {
    if (busy) return
    setBusy(true)
    setStatus('')
    setError('')
    try {
      let text: string
      let filename = formatToExport === 'opml' ? 'LoomTree.opml' : 'LoomTree.txt'
      if (activeScope) {
        const res = await exportNodes({
          format: formatToExport,
          placementId: activeScope.placementId,
          placementIds: activeScope.placementIds,
        })
        text = res.content
        filename = res.filename || filename
      } else {
        text = await fetchLegacyExport(formatToExport)
      }
      const label = formatToExport === 'opml' ? 'OPML' : 'plain text'
      if (action === 'download') {
        downloadText(
          text,
          filename,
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

  async function handlePreviewExportAction(action: ExportAction) {
    if (busy) return
    setBusy(true)
    setStatus('')
    setError('')
    const meta = EXPORT_FORMAT_OPTIONS.find(opt => opt.id === exportFormat) ?? EXPORT_FORMAT_OPTIONS[1]
    try {
      const res = await exportNodes({
        format: exportFormat,
        placementId: activeScope?.placementId,
        placementIds: activeScope?.placementIds,
      })
      setPreviewContent(res.content)
      setPreviewFilename(res.filename || meta.fallbackFile)
      if (action === 'download') {
        downloadText(res.content, res.filename || meta.fallbackFile, meta.mime)
        setStatus('Downloaded ' + meta.label)
      } else {
        if (exportFormat === 'html') await copyFormattedHtml(res.content)
        else await copyText(res.content)
        setStatus('Copied ' + meta.label)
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

        <section className="interchange-section" aria-labelledby="interchange-export-title">
          <div className="interchange-section-header">
            <h3 id="interchange-export-title">
              {activeScope ? `Export: ${activeScope.label}` : 'Export workspace'}
            </h3>
            {exportScope && (
              <button
                type="button"
                className="interchange-scope-toggle"
                data-testid="export-scope-toggle"
                onClick={() => setUseScopedExport(prev => !prev)}
              >
                {useScopedExport ? 'Entire workspace' : `Scope: ${exportScope.label}`}
              </button>
            )}
          </div>
          <div className="interchange-format-tabs" role="radiogroup" aria-label="Export format">
            {EXPORT_FORMAT_OPTIONS.map((opt) => {
              const active = exportFormat === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={'interchange-format-tab' + (active ? ' active' : '')}
                  data-testid={opt.testId}
                  disabled={busy}
                  onClick={() => setExportFormat(opt.id)}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
          <textarea
            className="interchange-preview"
            data-testid="export-preview"
            aria-label="Export preview"
            readOnly
            rows={6}
            value={previewLoading ? 'Generating export…' : previewContent}
            onFocus={(event) => event.currentTarget.select()}
          />
          <div className="interchange-preview-actions">
            <button
              type="button"
              data-testid="export-copy"
              disabled={busy || previewLoading}
              onClick={() => void handlePreviewExportAction('copy')}
            >
              Copy {EXPORT_FORMAT_OPTIONS.find(opt => opt.id === exportFormat)?.label ?? 'export'}
            </button>
            <button
              type="button"
              className="primary"
              data-testid="export-download"
              disabled={busy || previewLoading}
              onClick={() => void handlePreviewExportAction('download')}
            >
              Download {previewFilename}
            </button>
          </div>
          <div className="interchange-export-grid">
            <button type="button" data-testid="export-opml-download" disabled={busy} onClick={() => void handleQuickExport('opml', 'download')}>
              Download OPML
            </button>
            <button type="button" data-testid="export-opml-copy" disabled={busy} onClick={() => void handleQuickExport('opml', 'copy')}>
              Copy OPML
            </button>
            <button type="button" data-testid="export-plain-download" disabled={busy} onClick={() => void handleQuickExport('plain', 'download')}>
              Download plain text
            </button>
            <button type="button" data-testid="export-plain-copy" disabled={busy} onClick={() => void handleQuickExport('plain', 'copy')}>
              Copy plain text
            </button>
          </div>
          <div className="interchange-preview-actions">
            <a
              href="/api/attachments/export.zip"
              download="onelist-attachments.zip"
              className="wf-zip-export-link"
              data-testid="export-attachments-zip"
            >
              <Icon name="download" size={14} /> Download all files (.zip)
            </a>
          </div>
        </section>

        <section className="interchange-section" aria-labelledby="interchange-import-title">
          <h3 id="interchange-import-title">Import</h3>
          <p className="interchange-hint">
            Supports OPML, Markdown (headings, to-dos, formatting, code blocks), and indented plain text.
          </p>
          <form onSubmit={handleImport}>
            <div className="interchange-field">
              <span className="interchange-field-label">Import mode</span>
              <div className="interchange-mode-toggle" role="group" aria-label="Import mode">
                <button
                  type="button"
                  className={'interchange-mode-btn' + (importMode === 'append' ? ' active' : '')}
                  data-testid="import-mode-append"
                  aria-pressed={importMode === 'append'}
                  disabled={busy}
                  onClick={() => setImportMode('append')}
                >
                  Append to current page
                </button>
                <button
                  type="button"
                  className={'interchange-mode-btn' + (importMode === 'clean' ? ' active' : '')}
                  data-testid="import-mode-clean"
                  aria-pressed={importMode === 'clean'}
                  disabled={busy}
                  onClick={() => setImportMode('clean')}
                >
                  Replace entire workspace
                </button>
              </div>
            </div>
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
                <option value="markdown">Markdown</option>
                <option value="plain">Plain text</option>
              </select>
            </div>
            <div className="interchange-field">
              <label htmlFor="interchange-content">Paste or load content</label>
              <textarea
                id="interchange-content"
                data-testid="interchange-content"
                aria-label="Import content"
                rows={5}
                value={content}
                disabled={busy}
                placeholder="Paste OPML, Markdown, or indented plain text…"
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
                accept=".opml,.xml,.md,.markdown,.txt,text/plain,text/markdown,text/x-opml"
                disabled={busy}
                onChange={handleFile}
              />
            </div>
            {importMode === 'clean' && (
              <p className="interchange-warning" role="note">
                Clean import requires an empty workspace (or replaces outline data once cleared). Use Append to add items safely into your current page.
              </p>
            )}
            <div className="interchange-actions">
              <button className="primary" type="submit" data-testid="interchange-import" disabled={busy || !content.trim()}>
                Import
              </button>
            </div>
          </form>
        </section>
      </div>
    </dialog>
  )
}

export function Interchange({
  onImported,
  open: controlledOpen,
  onOpenChange,
  exportScope,
  currentRootId,
  hasItems,
  openExternal,
  onCloseExternal,
  hideTrigger = false,
  fallbackFocus,
}: {
  onImported: (workspace: Workspace) => void
  open?: boolean
  onOpenChange?: (open: boolean) => void
  exportScope?: ExportScope | null
  currentRootId?: PlacementId
  hasItems?: boolean
  openExternal?: boolean
  onCloseExternal?: () => void
  hideTrigger?: boolean
  fallbackFocus?: () => HTMLElement | null
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const internalOpen = controlledOpen ?? uncontrolledOpen
  const setInternalOpen = onOpenChange ?? setUncontrolledOpen
  const isOpen = Boolean(openExternal || internalOpen)

  function handleClose() {
    if (openExternal) onCloseExternal?.()
    setInternalOpen(false)
  }

  return (
    <>
      {!hideTrigger && (
        <button
          type="button"
          className="wf-icon-btn"
          data-testid="interchange-toggle"
          aria-label="Import / Export"
          title="Import / Export"
          onClick={() => setInternalOpen(true)}
        >
          <Icon name="download" size={17} />
        </button>
      )}
      {isOpen && (
        <InterchangeDialog
          close={handleClose}
          onImported={onImported}
          exportScope={exportScope}
          currentRootId={currentRootId}
          hasItems={hasItems}
          fallbackFocus={fallbackFocus}
        />
      )}
    </>
  )
}
