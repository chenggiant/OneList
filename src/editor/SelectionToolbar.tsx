import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Node, NodeId, PlacementId } from '../domain'
import { restoreCaret, selectionOffset } from '../caret'
import { Icon } from '../icons'
import { activeLinkInRange, hasActiveFormat, safeHref, type FormatKind } from './richText'

export type ToolbarSelection = {
  placementId: PlacementId
  nodeId: NodeId
  start: number
  end: number
}

type FloatingSelection = ToolbarSelection & {
  centerX: number
  rectTop: number
  rectBottom: number
}

type Props = {
  nodes: ReadonlyMap<NodeId, Node>
  linkTriggerToken?: number
  onFormat: (selection: ToolbarSelection, kind: FormatKind) => void
  onLink: (selection: ToolbarSelection, href: string | null) => void
}

function round(value: number) {
  return Math.round(value)
}

export function SelectionToolbar({ nodes, linkTriggerToken = 0, onFormat, onLink }: Props) {
  const [selection, setSelection] = useState<FloatingSelection | null>(null)
  const [linkOpen, setLinkOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const toolbarRef = useRef<HTMLDivElement>(null)
  const linkOpenRef = useRef(false)
  linkOpenRef.current = linkOpen
  const lastLinkTokenRef = useRef(linkTriggerToken)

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
    if (row?.dataset.nodeType === 'code-block') return null
    const placementId = row?.dataset.placementId
    const nodeId = row?.dataset.nodeId
    if (!placementId || !nodeId) return null
    const offsets = selectionOffset()
    if (offsets.end <= offsets.start) return null
    const rect = range.getBoundingClientRect()
    const fallback = content.getBoundingClientRect()
    const box = rect.width || rect.height ? rect : fallback
    const centerX = round(Math.max(84, Math.min(box.left + box.width / 2, window.innerWidth - 84)))
    return {
      placementId: placementId as PlacementId,
      nodeId: nodeId as NodeId,
      start: offsets.start,
      end: offsets.end,
      centerX,
      rectTop: round(box.top),
      rectBottom: round(box.bottom),
    }
  }

  useEffect(() => {
    function sync() {
      const active = document.activeElement
      if (linkOpenRef.current || (active instanceof HTMLElement && toolbarRef.current?.contains(active))) return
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
          && previous.centerX === next.centerX
          && previous.rectTop === next.rectTop
          && previous.rectBottom === next.rectBottom) return previous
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

  useEffect(() => {
    if (!linkOpen) return
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target
      if (target instanceof Element && toolbarRef.current?.contains(target)) return
      linkOpenRef.current = false
      setLinkOpen(false)
      setError('')
      queueMicrotask(() => {
        const next = readSelection()
        if (!next) setSelection(null)
      })
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [linkOpen])

  useEffect(() => {
    if (!selection || linkOpen) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      const domSelection = window.getSelection()
      if (domSelection && !domSelection.isCollapsed) {
        domSelection.collapseToEnd()
      }
      setSelection(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [selection, linkOpen])

  useEffect(() => {
    if (linkTriggerToken === lastLinkTokenRef.current) return
    lastLinkTokenRef.current = linkTriggerToken
    const fresh = readSelection() ?? selection
    if (!fresh) return
    const node = nodes.get(fresh.nodeId)
    if (node?.layoutMode === 'code') return
    const existing = node ? activeLinkInRange(node.text, fresh.start, fresh.end) : null
    setSelection(fresh)
    setUrl(existing?.href ?? '')
    setError('')
    setLinkOpen(true)
  }, [linkTriggerToken, nodes, selection])

  if (!selection) return null

  const activeNode = nodes.get(selection.nodeId)
  const isBold = activeNode ? hasActiveFormat(activeNode.text, 'bold', selection.start, selection.end) : false
  const isItalic = activeNode ? hasActiveFormat(activeNode.text, 'italic', selection.start, selection.end) : false
  const isUnderline = activeNode ? hasActiveFormat(activeNode.text, 'underline', selection.start, selection.end) : false
  const isCode = activeNode ? hasActiveFormat(activeNode.text, 'code', selection.start, selection.end) : false
  const existingLink = activeNode ? activeLinkInRange(activeNode.text, selection.start, selection.end) : null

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
    const node = nodes.get(fresh.nodeId)
    const currentLink = node ? activeLinkInRange(node.text, fresh.start, fresh.end) : null
    setSelection(fresh)
    setUrl(currentLink?.href ?? '')
    setLinkOpen(previous => !previous)
    setError('')
  }

  function closeLinkForm(restore = true) {
    const target = selection
    setLinkOpen(false)
    setUrl('')
    setError('')
    if (restore && target) {
      restoreCaret(target.placementId, target.start, target.end)
    }
  }

  function submitLink(event: React.FormEvent) {
    event.preventDefault()
    if (!selection) return
    const target = selection
    const trimmed = url.trim()
    if (!trimmed) {
      onLink(target, null)
      setLinkOpen(false)
      setSelection(null)
      setUrl('')
      setError('')
      restoreCaret(target.placementId, target.end, target.end)
      return
    }
    const href = safeHref(trimmed)
    if (!href) {
      setError('Enter a safe http(s) or mailto link')
      return
    }
    onLink(target, href)
    setLinkOpen(false)
    setSelection(null)
    setUrl('')
    setError('')
    restoreCaret(target.placementId, target.end, target.end)
  }

  function handleUnlink() {
    if (!selection) return
    const target = selection
    onLink(target, null)
    setLinkOpen(false)
    setSelection(null)
    setUrl('')
    setError('')
    restoreCaret(target.placementId, target.start, target.end)
  }

  const placeAbove = selection.rectTop >= (linkOpen ? 150 : 54)
  const clampedCenterX = linkOpen
    ? Math.max(172, Math.min(selection.centerX, window.innerWidth - 172))
    : selection.centerX
  const positionStyle: CSSProperties = placeAbove
    ? { left: clampedCenterX, bottom: Math.max(8, window.innerHeight - selection.rectTop + 8) }
    : { left: clampedCenterX, top: Math.min(window.innerHeight - 60, selection.rectBottom + 8) }

  const toolbar = (
    <div
      ref={toolbarRef}
      className="selection-toolbar"
      data-testid="selection-toolbar"
      role="toolbar"
      aria-label="Text formatting"
      style={positionStyle}
    >
      <div className="selection-toolbar-buttons">
        <button
          type="button"
          className={isBold ? 'active' : undefined}
          aria-pressed={isBold}
          aria-label="Bold"
          title="Bold (⌘B)"
          data-testid="format-bold"
          onMouseDown={keepSelection}
          onClick={() => applyFormat('bold')}
        >
          <b>B</b>
        </button>
        <button
          type="button"
          className={isItalic ? 'active' : undefined}
          aria-pressed={isItalic}
          aria-label="Italic"
          title="Italic (⌘I)"
          data-testid="format-italic"
          onMouseDown={keepSelection}
          onClick={() => applyFormat('italic')}
        >
          <i>I</i>
        </button>
        <button
          type="button"
          className={isUnderline ? 'active' : undefined}
          aria-pressed={isUnderline}
          aria-label="Underline"
          title="Underline (⌘U)"
          data-testid="format-underline"
          onMouseDown={keepSelection}
          onClick={() => applyFormat('underline')}
        >
          <u>U</u>
        </button>
        <button
          type="button"
          className={isCode ? 'active' : undefined}
          aria-pressed={isCode}
          aria-label="Inline code"
          title="Inline code (⇧⌘C)"
          data-testid="format-code"
          onMouseDown={keepSelection}
          onClick={() => applyFormat('code')}
        >
          <Icon name="code" size={14} />
        </button>
        <button
          type="button"
          className={existingLink || linkOpen ? 'active' : undefined}
          aria-pressed={Boolean(existingLink)}
          aria-label="Link"
          title="Link (⌘K)"
          data-testid="format-link"
          onMouseDown={keepSelection}
          onClick={openLinkForm}
        >
          <Icon name="link" size={14} />
        </button>
      </div>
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
                event.stopPropagation()
                closeLinkForm(true)
                return
              }
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
                event.preventDefault()
                event.stopPropagation()
                closeLinkForm(true)
              }
            }}
          />
          {error && <span className="link-error" role="alert">{error}</span>}
          <div className="link-form-actions">
            <button type="button" onClick={() => closeLinkForm(true)}>Cancel</button>
            {existingLink && (
              <button type="button" data-testid="unlink-button" onClick={handleUnlink}>Unlink</button>
            )}
            <button type="submit" className="primary" aria-label="Apply link" data-testid="apply-link">Apply</button>
          </div>
        </form>
      )}
    </div>
  )
  return createPortal(toolbar, document.body)
}
