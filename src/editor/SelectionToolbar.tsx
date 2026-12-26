import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import type { LayoutMode, Node, NodeId, PlacementId, TextColorId } from '../domain'
import { restoreCaret, restoreNoteCaret, selectionOffset } from '../caret'
import { Icon } from '../icons'
import { textareaCaretRect } from './NoteEditor'
import {
  activeColorInRange,
  activeLinkInRange,
  hasActiveFormat,
  safeHref,
  TEXT_COLORS,
  type FormatKind,
} from './richText'

export type ToolbarSelectionTarget = 'content' | 'note' | 'page-title' | 'page-note'

export type ToolbarSelection = {
  placementId: PlacementId
  nodeId: NodeId
  start: number
  end: number
  target?: ToolbarSelectionTarget
}

type FloatingSelection = ToolbarSelection & {
  centerX: number
  rectTop: number
  rectBottom: number
}

type LastColorStyle = {
  kind: 'color' | 'highlight'
  color: TextColorId
}

type Props = {
  nodes: ReadonlyMap<NodeId, Node>
  linkTriggerToken?: number
  onFormat: (selection: ToolbarSelection, kind: FormatKind) => void
  onLink: (selection: ToolbarSelection, href: string | null) => void
  onSetNodeType?: (nodeId: NodeId, layoutMode: LayoutMode) => void
  onColor?: (selection: ToolbarSelection, kind: 'color' | 'highlight', color: TextColorId | null) => void
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)
const LAST_COLOR_STORAGE_KEY = 'loomtree.lastTextColorStyle'
const VALID_COLOR_IDS = new Set<string>(TEXT_COLORS.map(entry => entry.id))

function shortcutLabel(mac: string, other: string): string {
  return IS_MAC ? mac : other
}

function readLastColorStyle(): LastColorStyle {
  try {
    const raw = window.localStorage.getItem(LAST_COLOR_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LastColorStyle>
      if (
        (parsed.kind === 'color' || parsed.kind === 'highlight')
        && typeof parsed.color === 'string'
        && VALID_COLOR_IDS.has(parsed.color)
      ) {
        return { kind: parsed.kind, color: parsed.color as TextColorId }
      }
    }
  } catch { /* ignore storage errors */ }
  return { kind: 'highlight', color: 'yellow' }
}

function writeLastColorStyle(style: LastColorStyle) {
  try {
    window.localStorage.setItem(LAST_COLOR_STORAGE_KEY, JSON.stringify(style))
  } catch { /* ignore storage errors */ }
}

function elementSelectionOffset(container: HTMLElement, selection: Selection): { start: number; end: number } {
  if (!selection.rangeCount || !selection.anchorNode || !selection.focusNode) return { start: 0, end: 0 }
  if (!container.contains(selection.anchorNode) || !container.contains(selection.focusNode)) return { start: 0, end: 0 }
  const offset = (node: globalThis.Node, at: number) => {
    const range = document.createRange()
    range.selectNodeContents(container)
    range.setEnd(node, at)
    return range.toString().length
  }
  const a = offset(selection.anchorNode, selection.anchorOffset)
  const b = offset(selection.focusNode, selection.focusOffset)
  return { start: Math.min(a, b), end: Math.max(a, b) }
}

function round(value: number) {
  return Math.round(value)
}

export function SelectionToolbar({
  nodes,
  linkTriggerToken = 0,
  onFormat,
  onLink,
  onSetNodeType,
  onColor,
}: Props) {
  const [selection, setSelection] = useState<FloatingSelection | null>(null)
  const [linkOpen, setLinkOpen] = useState(false)
  const [colorOpen, setColorOpen] = useState(false)
  const [lastColorStyle, setLastColorStyle] = useState<LastColorStyle>(() => readLastColorStyle())
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [measuredWidth, setMeasuredWidth] = useState(0)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const linkOpenRef = useRef(false)
  linkOpenRef.current = linkOpen
  const colorOpenRef = useRef(false)
  colorOpenRef.current = colorOpen
  const lastLinkTokenRef = useRef(linkTriggerToken)

  function readSelection(): FloatingSelection | null {
    const active = document.activeElement
    if (active instanceof HTMLElement && toolbarRef.current?.contains(active)) return null

    // 1. Check active <textarea data-testid="node-note"> selection
    if (active instanceof HTMLTextAreaElement && active.dataset.testid === 'node-note') {
      const start = active.selectionStart ?? 0
      const end = active.selectionEnd ?? 0
      if (end > start) {
        const placementId = active.dataset.notePlacementId ?? active.closest<HTMLElement>('[data-placement-id]')?.dataset.placementId
        const nodeId = active.dataset.noteNodeId ?? active.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId
        if (placementId && nodeId) {
          const startRect = textareaCaretRect(active, start)
          const endRect = textareaCaretRect(active, end)
          const sameLine = Math.abs(startRect.top - endRect.top) < 8
          const centerX = sameLine
            ? round((startRect.left + endRect.left) / 2)
            : round(active.getBoundingClientRect().left + active.clientWidth / 2)
          return {
            placementId: placementId as PlacementId,
            nodeId: nodeId as NodeId,
            start,
            end,
            target: 'note',
            centerX,
            rectTop: round(Math.min(startRect.top, endRect.top)),
            rectBottom: round(Math.max(startRect.bottom, endRect.bottom)),
          }
        }
      }
    }

    // 2. Check contentEditable selections (node-content, zoomed page-title, zoomed page-note)
    const domSelection = window.getSelection()
    if (!domSelection || domSelection.rangeCount === 0 || domSelection.isCollapsed) return null
    const range = domSelection.getRangeAt(0)
    const anchor = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
    const focus = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement

    const content = anchor?.closest<HTMLElement>('[data-testid="node-content"]')
    if (content && content === focus?.closest<HTMLElement>('[data-testid="node-content"]')) {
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
      const centerX = round(box.left + box.width / 2)
      return {
        placementId: placementId as PlacementId,
        nodeId: nodeId as NodeId,
        start: offsets.start,
        end: offsets.end,
        target: 'content',
        centerX,
        rectTop: round(box.top),
        rectBottom: round(box.bottom),
      }
    }

    const pageEl = anchor?.closest<HTMLElement>('[data-testid="page-title"], [data-testid="page-note"], .wf-page-title, .wf-page-note')
    if (pageEl && pageEl === focus?.closest<HTMLElement>('[data-testid="page-title"], [data-testid="page-note"], .wf-page-title, .wf-page-note')) {
      const host = pageEl.dataset.placementId ? pageEl : pageEl.closest<HTMLElement>('[data-placement-id]')
      const placementId = pageEl.dataset.placementId ?? host?.dataset.placementId
      const nodeId = pageEl.dataset.nodeId ?? host?.dataset.nodeId
      if (!placementId || !nodeId) return null
      const offsets = elementSelectionOffset(pageEl, domSelection)
      if (offsets.end <= offsets.start) return null
      const isPageNote = pageEl.dataset.testid === 'page-note' || pageEl.classList.contains('wf-page-note')
      const rect = range.getBoundingClientRect()
      const fallback = pageEl.getBoundingClientRect()
      const box = rect.width || rect.height ? rect : fallback
      return {
        placementId: placementId as PlacementId,
        nodeId: nodeId as NodeId,
        start: offsets.start,
        end: offsets.end,
        target: isPageNote ? 'page-note' : 'page-title',
        centerX: round(box.left + box.width / 2),
        rectTop: round(box.top),
        rectBottom: round(box.bottom),
      }
    }

    return null
  }

  useEffect(() => {
    function sync() {
      const active = document.activeElement
      if (linkOpenRef.current || (active instanceof HTMLElement && toolbarRef.current?.contains(active))) return
      const next = readSelection()
      if (!next) {
        setSelection(null)
        setLinkOpen(false)
        setColorOpen(false)
        return
      }
      setSelection(previous => {
        if (previous
          && previous.placementId === next.placementId
          && previous.nodeId === next.nodeId
          && previous.target === next.target
          && previous.start === next.start
          && previous.end === next.end
          && previous.centerX === next.centerX
          && previous.rectTop === next.rectTop
          && previous.rectBottom === next.rectBottom) return previous
        return next
      })
    }
    document.addEventListener('selectionchange', sync)
    document.addEventListener('select', sync, true)
    document.addEventListener('mouseup', sync, true)
    document.addEventListener('keyup', sync, true)
    window.addEventListener('resize', sync)
    window.addEventListener('scroll', sync, true)
    return () => {
      document.removeEventListener('selectionchange', sync)
      document.removeEventListener('select', sync, true)
      document.removeEventListener('mouseup', sync, true)
      document.removeEventListener('keyup', sync, true)
      window.removeEventListener('resize', sync)
      window.removeEventListener('scroll', sync, true)
    }
  }, [])

  useEffect(() => {
    if (!linkOpen && !colorOpen) return
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target
      if (target instanceof Element && toolbarRef.current?.contains(target)) return
      linkOpenRef.current = false
      colorOpenRef.current = false
      setLinkOpen(false)
      setColorOpen(false)
      setError('')
      queueMicrotask(() => {
        const next = readSelection()
        if (!next) setSelection(null)
      })
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [linkOpen, colorOpen])

  useEffect(() => {
    if (!selection || linkOpen) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      if (colorOpenRef.current) {
        setColorOpen(false)
        return
      }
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
    const isNoteTarget = fresh.target === 'note' || fresh.target === 'page-note'
    if (!isNoteTarget && node?.layoutMode === 'code') return
    const targetDoc = isNoteTarget ? node?.note : node?.text
    const existing = targetDoc ? activeLinkInRange(targetDoc, fresh.start, fresh.end) : null
    setSelection(fresh)
    setColorOpen(false)
    setUrl(existing?.href ?? '')
    setError('')
    setLinkOpen(true)
  }, [linkTriggerToken, nodes, selection])

  useLayoutEffect(() => {
    if (!selection || !toolbarRef.current) return
    const width = toolbarRef.current.offsetWidth
    if (width > 0 && Math.abs(width - measuredWidth) > 2) {
      setMeasuredWidth(width)
    }
  }, [selection, linkOpen, colorOpen, measuredWidth])

  if (!selection) return null

  const activeNode = nodes.get(selection.nodeId)
  const isNoteTarget = selection.target === 'note' || selection.target === 'page-note'
  const activeDoc = isNoteTarget ? activeNode?.note : activeNode?.text
  const layoutMode = activeNode?.layoutMode ?? 'list'
  const isBold = activeDoc ? hasActiveFormat(activeDoc, 'bold', selection.start, selection.end) : false
  const isItalic = activeDoc ? hasActiveFormat(activeDoc, 'italic', selection.start, selection.end) : false
  const isUnderline = activeDoc ? hasActiveFormat(activeDoc, 'underline', selection.start, selection.end) : false
  const isStrike = activeDoc ? hasActiveFormat(activeDoc, 'strike', selection.start, selection.end) : false
  const isCode = activeDoc ? hasActiveFormat(activeDoc, 'code', selection.start, selection.end) : false
  const existingLink = activeDoc ? activeLinkInRange(activeDoc, selection.start, selection.end) : null
  const activeTextColor = activeDoc ? activeColorInRange(activeDoc, 'color', selection.start, selection.end) : null
  const activeHighlightColor = activeDoc ? activeColorInRange(activeDoc, 'highlight', selection.start, selection.end) : null

  function keepSelection(event: MouseEvent) {
    event.preventDefault()
  }

  function applyFormat(kind: FormatKind) {
    const fresh = readSelection() ?? selection
    if (!fresh) return
    setSelection(fresh)
    onFormat(fresh, kind)
  }

  function applyNodeType(mode: LayoutMode) {
    const fresh = readSelection() ?? selection
    if (!fresh || !onSetNodeType) return
    setSelection(fresh)
    const nextMode: LayoutMode = layoutMode === mode ? 'list' : mode
    onSetNodeType(fresh.nodeId, nextMode)
  }

  function applyColorPick(kind: 'color' | 'highlight', color: TextColorId | null) {
    const fresh = readSelection() ?? selection
    if (!fresh || !onColor) return
    setSelection(fresh)
    onColor(fresh, kind, color)
    if (color !== null) {
      const nextStyle: LastColorStyle = { kind, color }
      setLastColorStyle(nextStyle)
      writeLastColorStyle(nextStyle)
    }
  }

  function applyLastColor() {
    const fresh = readSelection() ?? selection
    if (!fresh || !onColor) return
    setSelection(fresh)
    const targetDoc = (fresh.target === 'note' || fresh.target === 'page-note') ? activeNode?.note : activeNode?.text
    const current = targetDoc ? activeColorInRange(targetDoc, lastColorStyle.kind, fresh.start, fresh.end) : null
    const nextColor = current === lastColorStyle.color ? null : lastColorStyle.color
    onColor(fresh, lastColorStyle.kind, nextColor)
  }

  function toggleColorPalette() {
    const fresh = readSelection() ?? selection
    if (!fresh) return
    setSelection(fresh)
    setLinkOpen(false)
    setError('')
    setColorOpen(previous => !previous)
  }

  function openLinkForm() {
    const fresh = readSelection() ?? selection
    if (!fresh) return
    const node = nodes.get(fresh.nodeId)
    const targetDoc = (fresh.target === 'note' || fresh.target === 'page-note') ? node?.note : node?.text
    const currentLink = targetDoc ? activeLinkInRange(targetDoc, fresh.start, fresh.end) : null
    setSelection(fresh)
    setColorOpen(false)
    setUrl(currentLink?.href ?? '')
    setLinkOpen(previous => !previous)
    setError('')
  }

  function restoreTargetSelection(target: FloatingSelection, start: number, end: number) {
    if (target.target === 'note') {
      restoreNoteCaret(target.placementId, start, end)
    } else if (!target.target || target.target === 'content') {
      restoreCaret(target.placementId, start, end)
    }
  }

  function closeLinkForm(restore = true) {
    const target = selection
    setLinkOpen(false)
    setUrl('')
    setError('')
    if (restore && target) {
      restoreTargetSelection(target, target.start, target.end)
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
      restoreTargetSelection(target, target.end, target.end)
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
    restoreTargetSelection(target, target.end, target.end)
  }

  function handleUnlink() {
    if (!selection) return
    const target = selection
    onLink(target, null)
    setLinkOpen(false)
    setSelection(null)
    setUrl('')
    setError('')
    restoreTargetSelection(target, target.start, target.end)
  }

  const requiredAbove = linkOpen ? 160 : colorOpen ? 175 : 54
  const placeAbove = selection.rectTop >= requiredAbove
  const estimatedWidth = measuredWidth || (linkOpen ? 344 : colorOpen ? 340 : 380)
  const halfWidth = Math.min(Math.ceil(estimatedWidth / 2) + 8, Math.floor(window.innerWidth / 2))
  const clampedCenterX = Math.max(halfWidth, Math.min(selection.centerX, window.innerWidth - halfWidth))
  const positionStyle: CSSProperties = placeAbove
    ? { left: clampedCenterX, bottom: Math.max(8, window.innerHeight - selection.rectTop + 8) }
    : { left: clampedCenterX, top: Math.min(window.innerHeight - 60, selection.rectBottom + 8) }

  const lastIndicatorClass = lastColorStyle.kind === 'color'
    ? `wf-tc-${lastColorStyle.color}`
    : `wf-hl-${lastColorStyle.color}`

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
        {!isNoteTarget && (
          <>
            <button
              type="button"
              className={layoutMode === 'h1' ? 'active' : undefined}
              aria-pressed={layoutMode === 'h1'}
              aria-label="Heading 1"
              title={`Heading 1 (${shortcutLabel('⌥⌘1', 'Alt+Ctrl+1')})`}
              data-testid="toolbar-type-h1"
              onMouseDown={keepSelection}
              onClick={() => applyNodeType('h1')}
            >
              <span className="wf-tb-type-label">H1</span>
            </button>
            <button
              type="button"
              className={layoutMode === 'h2' ? 'active' : undefined}
              aria-pressed={layoutMode === 'h2'}
              aria-label="Heading 2"
              title={`Heading 2 (${shortcutLabel('⌥⌘2', 'Alt+Ctrl+2')})`}
              data-testid="toolbar-type-h2"
              onMouseDown={keepSelection}
              onClick={() => applyNodeType('h2')}
            >
              <span className="wf-tb-type-label">H2</span>
            </button>
            <button
              type="button"
              className={layoutMode === 'h3' ? 'active' : undefined}
              aria-pressed={layoutMode === 'h3'}
              aria-label="Heading 3"
              title={`Heading 3 (${shortcutLabel('⌥⌘3', 'Alt+Ctrl+3')})`}
              data-testid="toolbar-type-h3"
              onMouseDown={keepSelection}
              onClick={() => applyNodeType('h3')}
            >
              <span className="wf-tb-type-label">H3</span>
            </button>
            <button
              type="button"
              className={layoutMode === 'paragraph' ? 'active' : undefined}
              aria-pressed={layoutMode === 'paragraph'}
              aria-label="Paragraph"
              title={`Paragraph (${shortcutLabel('⌥⌘4', 'Alt+Ctrl+4')})`}
              data-testid="toolbar-type-paragraph"
              onMouseDown={keepSelection}
              onClick={() => applyNodeType('paragraph')}
            >
              ¶
            </button>
            <button
              type="button"
              className={layoutMode === 'todo' ? 'active' : undefined}
              aria-pressed={layoutMode === 'todo'}
              aria-label="To-do"
              title={`To-do (${shortcutLabel('⌥⌘8', 'Alt+Ctrl+8')})`}
              data-testid="toolbar-type-todo"
              onMouseDown={keepSelection}
              onClick={() => applyNodeType('todo')}
            >
              <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2.5" />
                <path d="M5.25 8.25 7.25 10.25 11 6" />
              </svg>
            </button>
            <span className="selection-toolbar-sep" aria-hidden="true" />
          </>
        )}
        <button
          type="button"
          className={isBold ? 'active' : undefined}
          aria-pressed={isBold}
          aria-label="Bold"
          title={`Bold (${shortcutLabel('⌘B', 'Ctrl+B')})`}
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
          title={`Italic (${shortcutLabel('⌘I', 'Ctrl+I')})`}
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
          title={`Underline (${shortcutLabel('⌘U', 'Ctrl+U')})`}
          data-testid="format-underline"
          onMouseDown={keepSelection}
          onClick={() => applyFormat('underline')}
        >
          <u>U</u>
        </button>
        <button
          type="button"
          className={isStrike ? 'active' : undefined}
          aria-pressed={isStrike}
          aria-label="Strikethrough"
          title={`Strikethrough (${shortcutLabel('⇧⌘X', 'Ctrl+Shift+X')})`}
          data-testid="format-strike"
          onMouseDown={keepSelection}
          onClick={() => applyFormat('strike')}
        >
          <s>S</s>
        </button>
        <button
          type="button"
          className={isCode ? 'active' : undefined}
          aria-pressed={isCode}
          aria-label="Inline code"
          title={`Inline code (${shortcutLabel('⇧⌘C', 'Ctrl+Shift+C')})`}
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
          title={`Link (${shortcutLabel('⌘K', 'Ctrl+K')})`}
          data-testid="format-link"
          onMouseDown={keepSelection}
          onClick={openLinkForm}
        >
          <Icon name="link" size={14} />
        </button>
        <span className="selection-toolbar-sep" aria-hidden="true" />
        <div className="wf-color-split">
          <button
            type="button"
            className={'wf-color-apply-btn' + (activeTextColor || activeHighlightColor ? ' active' : '')}
            aria-label="Apply color style"
            title={`Apply ${lastColorStyle.kind === 'color' ? 'text' : 'highlight'} color (${shortcutLabel('⇧⌘H', 'Ctrl+Shift+H')})`}
            data-testid="format-color-apply"
            onMouseDown={keepSelection}
            onClick={applyLastColor}
          >
            <span className={'wf-color-a-badge ' + lastIndicatorClass}>A</span>
          </button>
          <button
            type="button"
            className={'wf-color-toggle-btn' + (colorOpen ? ' active' : '')}
            aria-label="Color options"
            aria-haspopup="menu"
            aria-expanded={colorOpen}
            title="Text & highlight color"
            data-testid="format-color-toggle"
            onMouseDown={keepSelection}
            onClick={toggleColorPalette}
          >
            <Icon name="down" size={12} />
          </button>
        </div>
      </div>
      {colorOpen && (
        <div className="wf-color-palette" data-testid="color-palette" role="menu" aria-label="Text and highlight colors">
          <div className="wf-color-section">
            <span className="wf-color-section-label">Text</span>
            <div className="wf-color-row">
              <button
                type="button"
                className={'wf-color-swatch wf-color-clear' + (!activeTextColor ? ' active' : '')}
                aria-label="Clear text color"
                title="Default text color"
                data-testid="color-clear-text"
                onMouseDown={keepSelection}
                onClick={() => applyColorPick('color', null)}
              >
                A
              </button>
              {TEXT_COLORS.map(entry => (
                <button
                  key={entry.id}
                  type="button"
                  className={`wf-color-swatch wf-color-swatch-text wf-tc-${entry.id}${activeTextColor === entry.id ? ' active' : ''}`}
                  aria-label={`Text color ${entry.label}`}
                  aria-pressed={activeTextColor === entry.id}
                  title={`Text ${entry.label}`}
                  data-testid={`color-swatch-text-${entry.id}`}
                  onMouseDown={keepSelection}
                  onClick={() => applyColorPick('color', entry.id)}
                >
                  A
                </button>
              ))}
            </div>
          </div>
          <div className="wf-color-section">
            <span className="wf-color-section-label">Highlight</span>
            <div className="wf-color-row">
              <button
                type="button"
                className={'wf-color-swatch wf-color-clear' + (!activeHighlightColor ? ' active' : '')}
                aria-label="Clear highlight"
                title="No highlight"
                data-testid="color-clear-highlight"
                onMouseDown={keepSelection}
                onClick={() => applyColorPick('highlight', null)}
              >
                A
              </button>
              {TEXT_COLORS.map(entry => (
                <button
                  key={entry.id}
                  type="button"
                  className={`wf-color-swatch wf-color-swatch-hl wf-hl-${entry.id}${activeHighlightColor === entry.id ? ' active' : ''}`}
                  aria-label={`Highlight ${entry.label}`}
                  aria-pressed={activeHighlightColor === entry.id}
                  title={`Highlight ${entry.label}`}
                  data-testid={`color-swatch-highlight-${entry.id}`}
                  onMouseDown={keepSelection}
                  onClick={() => applyColorPick('highlight', entry.id)}
                >
                  A
                </button>
              ))}
            </div>
          </div>
          <div className="wf-color-footer">
            <span>Apply last style</span>
            <kbd>{shortcutLabel('⇧⌘H', 'Ctrl+Shift+H')}</kbd>
          </div>
        </div>
      )}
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
