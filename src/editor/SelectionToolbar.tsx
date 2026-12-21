import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import type { NodeId, PlacementId } from '../domain'
import { selectionOffset } from '../caret'
import { safeHref, type FormatKind } from './richText'

export type ToolbarSelection = {
  placementId: PlacementId
  nodeId: NodeId
  start: number
  end: number
}

type FloatingSelection = ToolbarSelection & { left: number; top: number }

type Props = {
  onFormat: (selection: ToolbarSelection, kind: FormatKind) => void
  onLink: (selection: ToolbarSelection, href: string | null) => void
}

function round(value: number) {
  return Math.round(value)
}

export function SelectionToolbar({ onFormat, onLink }: Props) {
  const [selection, setSelection] = useState<FloatingSelection | null>(null)
  const [linkOpen, setLinkOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const toolbarRef = useRef<HTMLDivElement>(null)

  function readSelection(): FloatingSelection | null {
    const active = document.activeElement
    if (active instanceof HTMLElement && toolbarRef.current?.contains(active)) return null
    const domSelection = window.getSelection()
    if (!domSelection || domSelection.rangeCount === 0 || domSelection.isCollapsed) return null
    const range = domSelection.getRangeAt(0)
    const anchor = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
    const focus = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement
    const content = anchor?.closest<HTMLElement>('[data-testid="node-content"]')
    if (!content || content !== focus?.closest<HTMLElement>('[data-testid="node-content"]')) return null
    const row = content.closest<HTMLElement>('[data-placement-id]')
    const placementId = row?.dataset.placementId
    const nodeId = row?.dataset.nodeId
    if (!placementId || !nodeId) return null
    const offsets = selectionOffset()
    if (offsets.end <= offsets.start) return null
    const rect = range.getBoundingClientRect()
    const fallback = content.getBoundingClientRect()
    const left = rect.width || rect.height ? rect.left : fallback.left
    const top = rect.width || rect.height ? rect.top : fallback.top
    const width = Math.max(240, 274)
    return {
      placementId: placementId as PlacementId,
      nodeId: nodeId as NodeId,
      start: offsets.start,
      end: offsets.end,
      left: round(Math.max(8, Math.min(left, window.innerWidth - width - 8))),
      top: round(Math.max(8, top - 44)),
    }
  }

  useEffect(() => {
    function sync() {
      const active = document.activeElement
      if (active instanceof HTMLElement && toolbarRef.current?.contains(active)) return
      const next = readSelection()
      if (!next) {
        setSelection(null)
        setLinkOpen(false)
        return
      }
      setSelection(previous => {
        if (previous
          && previous.placementId === next.placementId
          && previous.nodeId === next.nodeId
          && previous.start === next.start
          && previous.end === next.end
          && previous.left === next.left
          && previous.top === next.top) return previous
        return next
      })
    }
    document.addEventListener('selectionchange', sync)
    window.addEventListener('resize', sync)
    window.addEventListener('scroll', sync, true)
    return () => {
      document.removeEventListener('selectionchange', sync)
      window.removeEventListener('resize', sync)
      window.removeEventListener('scroll', sync, true)
    }
  }, [])

  if (!selection) return null

  function keepSelection(event: MouseEvent) {
    event.preventDefault()
  }

  function applyFormat(kind: FormatKind) {
    const fresh = readSelection() ?? selection
    if (!fresh) return
    setSelection(fresh)
    onFormat(fresh, kind)
  }

  function openLinkForm() {
    const fresh = readSelection() ?? selection
    if (!fresh) return
    setSelection(fresh)
    setLinkOpen(true)
    setError('')
  }

  function submitLink(event: React.FormEvent) {
    event.preventDefault()
    if (!selection) return
    const trimmed = url.trim()
    if (!trimmed) {
      onLink(selection, null)
      setLinkOpen(false)
      setUrl('')
      setError('')
      return
    }
    const href = safeHref(trimmed)
    if (!href) {
      setError('Enter a safe http(s) or mailto link')
      return
    }
    onLink(selection, href)
    setLinkOpen(false)
    setUrl('')
    setError('')
  }

  const toolbar = (
    <div
      ref={toolbarRef}
      className="selection-toolbar"
      data-testid="selection-toolbar"
      role="toolbar"
      aria-label="Text formatting"
      style={{ left: selection.left, top: selection.top }}
    >
      <button type="button" aria-label="Bold" title="Bold" data-testid="format-bold" onMouseDown={keepSelection} onClick={() => applyFormat('bold')}><b>B</b></button>
      <button type="button" aria-label="Italic" title="Italic" data-testid="format-italic" onMouseDown={keepSelection} onClick={() => applyFormat('italic')}><i>I</i></button>
      <button type="button" aria-label="Underline" title="Underline" data-testid="format-underline" onMouseDown={keepSelection} onClick={() => applyFormat('underline')}><u>U</u></button>
      <button type="button" aria-label="Link" title="Link" data-testid="format-link" onMouseDown={keepSelection} onClick={openLinkForm}>URL</button>
      {linkOpen && (
        <form className="link-form" onSubmit={submitLink}>
          <input
            aria-label="Link URL"
            data-testid="link-url-input"
            placeholder="https://..."
            value={url}
            autoFocus
            onChange={event => { setUrl(event.target.value); setError('') }}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault()
                setLinkOpen(false)
                setError('')
              }
            }}
          />
          <button type="submit" aria-label="Apply link" data-testid="apply-link">Apply</button>
          {error && <span className="link-error" role="alert">{error}</span>}
        </form>
      )}
    </div>
  )
  return createPortal(toolbar, document.body)
}
