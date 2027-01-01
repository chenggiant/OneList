import { useEffect, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react'
import type { Mark, Node, NodeId, PlacementId, RichText } from '../domain'
import { dateQuery, type TimeFormat } from '../dates'
import { extractTokens, type Query } from '../search'
import { linkQuery, type DateQueryState, type LinkQueryState } from './PlainTextEditor'
import { buildPreviewNodes, previewToReact } from './RichPreview'
import { atomicDateDeletionRange, normalizeMarks, snapOffsetOutOfDate, stepOffsetAcrossDate, type FormatKind } from './richText'

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)

type Props = {
  placementId: string
  nodeId?: NodeId
  text: string
  doc?: RichText
  nodes?: ReadonlyMap<NodeId, Node>
  placementByNode?: ReadonlyMap<NodeId, PlacementId>
  dateFormat?: string
  timeFormat?: TimeFormat
  searchQuery?: Query
  tagColors?: ReadonlyMap<string, string>
  onChange: (value: string, after: { start: number; end: number }) => void
  onExit: (reason: 'escape' | 'shiftEnter') => void
  onNavigate?: (direction: 'up' | 'down' | 'left' | 'right', column: number) => void
  onBlur?: () => void
  onToggleTag?: (token: string) => void
  onOpenTagColor?: (tag: string, rect: { left: number; bottom: number }) => void
  onNavigateLink?: (nodeId: NodeId) => void
  onNavigateDeepLink?: (placementId: PlacementId) => void
  onOpenLinkPopover?: (mark: Extract<Mark, { kind: 'link' }>, rect: { left: number; bottom: number }) => void
  onDateQuery?: (state: DateQueryState | null) => void
  onEditDate?: (mark: Extract<Mark, { kind: 'date' }>, rect: { left: number; bottom: number }) => void
  onSearchDate?: (mark: Extract<Mark, { kind: 'date' }>) => void
  onRemoveDate?: (mark: Extract<Mark, { kind: 'date' }>) => void
  onFormat?: (kind: FormatKind, range: { start: number; end: number }) => void
  onColorLast?: (range: { start: number; end: number }) => void
  onRequestLink?: (range: { start: number; end: number }) => void
  onLinkQuery?: (state: LinkQueryState | null) => void
  onSuggest?: (text: string, caret: number, rect: { left: number; bottom: number } | null) => void
  onPasteText?: (text: string, selection: { start: number; end: number }) => boolean
  onKeyDownExtra?: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean
}

const EMPTY_NODES = new Map<NodeId, Node>()

function resize(textarea: HTMLTextAreaElement) {
  textarea.style.height = 'auto'
  textarea.style.height = `${textarea.scrollHeight}px`
}

export function textareaCaretRect(
  textarea: HTMLTextAreaElement,
  offset: number,
): { left: number; top: number; bottom: number; right: number; width: number; height: number } {
  const rect = textarea.getBoundingClientRect()
  const style = getComputedStyle(textarea)
  const lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 13) * 1.45
  const mirror = document.createElement('div')
  mirror.style.position = 'fixed'
  mirror.style.visibility = 'hidden'
  mirror.style.pointerEvents = 'none'
  mirror.style.left = `${rect.left}px`
  mirror.style.top = `${rect.top}px`
  mirror.style.width = `${textarea.clientWidth}px`
  mirror.style.boxSizing = style.boxSizing
  mirror.style.padding = style.padding
  mirror.style.border = style.border
  mirror.style.font = style.font
  mirror.style.letterSpacing = style.letterSpacing
  mirror.style.lineHeight = style.lineHeight
  mirror.style.whiteSpace = 'pre-wrap'
  mirror.style.wordBreak = style.wordBreak
  mirror.style.overflowWrap = style.overflowWrap
  const clamped = Math.max(0, Math.min(offset, textarea.value.length))
  const before = document.createTextNode(textarea.value.slice(0, clamped))
  const marker = document.createElement('span')
  marker.textContent = '\u200b'
  const after = document.createTextNode(textarea.value.slice(clamped))
  mirror.append(before, marker, after)
  document.body.appendChild(mirror)
  const markerRect = marker.getBoundingClientRect()
  mirror.remove()
  const top = markerRect.top - textarea.scrollTop
  const bottom = Math.max(top + lineHeight, markerRect.bottom - textarea.scrollTop)
  const left = markerRect.left - textarea.scrollLeft
  return {
    left,
    top,
    bottom,
    right: left + 1,
    width: 1,
    height: bottom - top,
  }
}

function isTextareaCaretOnVisualEdge(textarea: HTMLTextAreaElement, offset: number, edge: 'first' | 'last'): boolean {
  const value = textarea.value
  if (edge === 'first' && value.slice(0, offset).includes('\n')) return false
  if (edge === 'last' && value.slice(offset).includes('\n')) return false
  const style = getComputedStyle(textarea)
  const fontSize = parseFloat(style.fontSize) || 13
  const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.45
  const padTop = parseFloat(style.paddingTop) || 0
  const padBottom = parseFloat(style.paddingBottom) || 0
  if (textarea.scrollHeight - padTop - padBottom <= lineHeight * 1.55) return true
  const mirror = document.createElement('div')
  mirror.style.position = 'fixed'
  mirror.style.visibility = 'hidden'
  mirror.style.pointerEvents = 'none'
  mirror.style.left = '-9999px'
  mirror.style.top = '0'
  mirror.style.width = `${textarea.clientWidth}px`
  mirror.style.boxSizing = style.boxSizing
  mirror.style.padding = style.padding
  mirror.style.border = style.border
  mirror.style.font = style.font
  mirror.style.letterSpacing = style.letterSpacing
  mirror.style.lineHeight = style.lineHeight
  mirror.style.whiteSpace = 'pre-wrap'
  mirror.style.wordBreak = style.wordBreak
  mirror.style.overflowWrap = style.overflowWrap
  const before = document.createTextNode(value.slice(0, offset))
  const marker = document.createElement('span')
  marker.textContent = '\u200b'
  const after = document.createTextNode(value.slice(offset))
  mirror.append(before, marker, after)
  document.body.appendChild(mirror)
  const markerTop = marker.offsetTop
  const markerBottom = marker.offsetTop + (marker.offsetHeight || lineHeight)
  const totalHeight = mirror.scrollHeight
  mirror.remove()
  if (edge === 'first') return markerTop <= padTop + lineHeight * 0.65
  return markerBottom >= totalHeight - padBottom - lineHeight * 0.65
}

function buildNoteDisplayDoc(text: string, doc: RichText | undefined): RichText {
  const baseMarks = doc && doc.text === text ? doc.marks : []
  const hasTags = text.includes('#') || text.includes('@')
  if (!hasTags) return { text, marks: baseMarks }
  const extracted = extractTokens(text)
  if (!extracted.tokens.length) return { text, marks: baseMarks }
  const marks: Mark[] = [...baseMarks]
  for (const token of extracted.tokens) {
    const blocked = marks.some(
      (mark) =>
        (mark.kind === 'code' || mark.kind === 'link' || mark.kind === 'reference' || mark.kind === 'date' || mark.kind === 'tag' || mark.kind === 'mention')
        && mark.start < token.end
        && token.start < mark.end,
    )
    if (blocked) continue
    marks.push({
      kind: token.kind,
      start: token.start,
      end: token.end,
      value: token.value,
    })
  }
  return { text, marks: normalizeMarks(marks, text.length) }
}

export function NoteEditor({
  placementId,
  nodeId,
  text,
  doc,
  nodes,
  placementByNode,
  dateFormat,
  timeFormat,
  searchQuery,
  tagColors,
  onChange,
  onExit,
  onNavigate,
  onBlur,
  onToggleTag,
  onOpenTagColor,
  onNavigateLink,
  onNavigateDeepLink,
  onOpenLinkPopover,
  onDateQuery,
  onEditDate,
  onSearchDate,
  onRemoveDate,
  onFormat,
  onColorLast,
  onRequestLink,
  onLinkQuery,
  onSuggest,
  onPasteText,
  onKeyDownExtra,
}: Props) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const preCompositionTextRef = useRef(text)

  const displayDoc = useMemo(() => buildNoteDisplayDoc(text, doc), [text, doc])
  const existingReferenceRanges = useMemo(
    () => displayDoc.marks.filter((m): m is Extract<Mark, { kind: 'reference' }> => m.kind === 'reference'),
    [displayDoc.marks],
  )
  const existingDateRanges = useMemo(
    () => displayDoc.marks.filter((m): m is Extract<Mark, { kind: 'date' }> => m.kind === 'date'),
    [displayDoc.marks],
  )
  const hasBracketedReference = useMemo(
    () =>
      displayDoc.marks.some((mark) => {
        if (mark.kind !== 'reference') return false
        const raw = displayDoc.text.slice(mark.start, mark.end)
        return raw.startsWith('[[') && raw.endsWith(']]')
      }),
    [displayDoc],
  )
  const hasSearchText = Boolean(searchQuery && (searchQuery.text.length > 0 || searchQuery.noteText.length > 0))
  const preview: ReactNode[] | null = useMemo(() => {
    if (!text) return null
    if (!displayDoc.marks.length && !hasSearchText) return null
    const vnodes = buildPreviewNodes(
      displayDoc,
      nodes ?? EMPTY_NODES,
      onNavigateLink,
      searchQuery,
      onToggleTag,
      placementByNode,
      false,
      tagColors,
      onOpenTagColor,
      onEditDate,
      onSearchDate,
      onRemoveDate,
      onOpenLinkPopover,
      dateFormat,
      'note',
      timeFormat,
      onNavigateDeepLink,
    )
    return vnodes.length ? previewToReact(vnodes, 'note-rich') : null
  }, [
    text,
    displayDoc,
    hasSearchText,
    nodes,
    onNavigateLink,
    onNavigateDeepLink,
    searchQuery,
    onToggleTag,
    placementByNode,
    tagColors,
    onOpenTagColor,
    onEditDate,
    onSearchDate,
    onRemoveDate,
    onOpenLinkPopover,
    dateFormat,
    timeFormat,
  ])

  useLayoutEffect(() => {
    const element = ref.current
    if (!element || composing.current) return
    if (element.value !== text) element.value = text
    resize(element)
  }, [text])

  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => resize(element))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  function publishTriggers(element: HTMLTextAreaElement, value: string, caret: number) {
    if (onLinkQuery && nodeId) {
      const parsed = linkQuery(value, caret, existingReferenceRanges)
      if (!parsed) {
        onLinkQuery(null)
      } else {
        const rect = textareaCaretRect(element, caret)
        onLinkQuery({
          placementId,
          nodeId,
          ...parsed,
          rect,
        })
      }
    }
    if (onDateQuery && nodeId) {
      const dq = dateQuery(value, caret, existingDateRanges)
      if (!dq) {
        onDateQuery(null)
      } else {
        const rect = textareaCaretRect(element, caret)
        onDateQuery({
          placementId,
          nodeId,
          ...dq,
          rect,
        })
      }
    }
    if (onSuggest) {
      const rect = textareaCaretRect(element, caret)
      onSuggest(value, caret, { left: rect.left, bottom: rect.bottom })
    }
  }

  return (
    <div
      className={
        'note-wrap'
        + (preview ? ' has-note-preview' : '')
        + (hasBracketedReference ? ' has-reference' : '')
        + (existingDateRanges.length > 0 ? ' has-date' : '')
      }
    >
      <textarea
        ref={ref}
        className="note-editor"
        data-testid="node-note"
        data-note-placement-id={placementId}
        data-note-node-id={nodeId}
        aria-label="Edit note"
        rows={1}
        spellCheck={false}
        onBlur={() => {
          onLinkQuery?.(null)
          onSuggest?.('', 0, null)
          onBlur?.()
        }}
        onCompositionStart={event => {
          composing.current = true
          preCompositionTextRef.current = event.currentTarget.value
          onLinkQuery?.(null)
          onSuggest?.('', 0, null)
        }}
        onCompositionEnd={event => {
          composing.current = false
          const element = event.currentTarget
          resize(element)
          const caret = element.selectionEnd ?? element.value.length
          if (element.value !== preCompositionTextRef.current || element.value !== text) {
            onChange(element.value, { start: element.selectionStart, end: caret })
          }
          publishTriggers(element, element.value, caret)
        }}
        onInput={event => {
          if (composing.current) return
          const element = event.currentTarget
          const value = element.value
          const start = element.selectionStart ?? value.length
          const end = element.selectionEnd ?? value.length
          if (
            onLinkQuery
            && start === end
            && value.slice(end - 2, end) === '[['
            && value.slice(end, end + 1) !== ']'
          ) {
            const closed = value.slice(0, end) + ']]' + value.slice(end)
            element.value = closed
            element.setSelectionRange(end, end)
            resize(element)
            onChange(closed, { start: end, end })
            publishTriggers(element, closed, end)
            return
          }
          resize(element)
          onChange(value, { start, end })
          publishTriggers(element, value, end)
        }}
        onKeyUp={event => {
          if (composing.current || event.nativeEvent.isComposing || event.key === 'Escape') return
          const element = event.currentTarget
          const caret = element.selectionEnd ?? element.value.length
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
            publishTriggers(element, element.value, caret)
          }
        }}
        onMouseUp={event => {
          if (composing.current) return
          const element = event.currentTarget
          const start = element.selectionStart ?? element.value.length
          const end = element.selectionEnd ?? element.value.length
          let caret = end
          if (start === end && existingDateRanges.length) {
            const snapped = snapOffsetOutOfDate(existingDateRanges, start, 'nearest')
            if (snapped !== start) {
              element.setSelectionRange(snapped, snapped)
              caret = snapped
            }
          }
          publishTriggers(element, element.value, caret)
        }}
        onPaste={event => {
          if (!onPasteText || !event.clipboardData) return
          const raw = event.clipboardData.getData('text/plain') ?? ''
          if (!raw) return
          const element = event.currentTarget
          const sel = { start: element.selectionStart ?? 0, end: element.selectionEnd ?? 0 }
          if (onPasteText(raw, sel)) {
            event.preventDefault()
            event.stopPropagation()
          }
        }}
        onKeyDown={event => {
          if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          const element = event.currentTarget
          const start = element.selectionStart ?? 0
          const end = element.selectionEnd ?? 0
          const mod = event.metaKey || event.ctrlKey

          // Formatting shortcuts inside note
          if (mod && !event.altKey) {
            const key = event.key.toLowerCase()
            if (!event.shiftKey && key === 'b' && onFormat) {
              event.preventDefault()
              event.stopPropagation()
              if (end > start) onFormat('bold', { start, end })
              return
            }
            if (!event.shiftKey && key === 'i' && onFormat) {
              event.preventDefault()
              event.stopPropagation()
              if (end > start) onFormat('italic', { start, end })
              return
            }
            if (!event.shiftKey && key === 'u' && onFormat) {
              event.preventDefault()
              event.stopPropagation()
              if (end > start) onFormat('underline', { start, end })
              return
            }
            if (event.shiftKey && key === 'x' && onFormat) {
              event.preventDefault()
              event.stopPropagation()
              if (end > start) onFormat('strike', { start, end })
              return
            }
            if (event.shiftKey && key === 'c' && onFormat) {
              event.preventDefault()
              event.stopPropagation()
              if (end > start) onFormat('code', { start, end })
              return
            }
            if (event.shiftKey && key === 'h' && onColorLast) {
              event.preventDefault()
              event.stopPropagation()
              if (end > start) onColorLast({ start, end })
              return
            }
            if (!event.shiftKey && key === 'k' && end > start && onRequestLink) {
              event.preventDefault()
              event.stopPropagation()
              onRequestLink({ start, end })
              return
            }
          }

          // Parent hook for active note popovers (tag autocomplete / [[ link picker)
          if (onKeyDownExtra?.(event)) {
            return
          }

          // Atomic date deletion (Backspace / Delete)
          if (
            (event.key === 'Backspace' || event.key === 'Delete')
            && existingDateRanges.length > 0
            && !(IS_MAC ? event.metaKey || event.ctrlKey : event.metaKey || event.altKey)
          ) {
            const wordDelete = IS_MAC ? event.altKey : event.ctrlKey
            const deleteRange = atomicDateDeletionRange(
              element.value,
              existingDateRanges,
              start,
              end,
              event.key,
              wordDelete,
            )
            if (deleteRange) {
              event.preventDefault()
              const nextValue = element.value.slice(0, deleteRange.start) + element.value.slice(deleteRange.end)
              element.value = nextValue
              element.setSelectionRange(deleteRange.start, deleteRange.start)
              resize(element)
              onChange(nextValue, { start: deleteRange.start, end: deleteRange.start })
              publishTriggers(element, nextValue, deleteRange.start)
              return
            }
          }

          // Atomic ArrowLeft / ArrowRight navigation across date marks
          if (
            (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
            && existingDateRanges.length > 0
            && !event.metaKey
            && !event.ctrlKey
            && !event.altKey
          ) {
            const dir = event.key === 'ArrowLeft' ? 'left' : 'right'
            if (!event.shiftKey && start === end) {
              const jumped = stepOffsetAcrossDate(existingDateRanges, start, dir)
              if (jumped !== null) {
                event.preventDefault()
                element.setSelectionRange(jumped, jumped)
                publishTriggers(element, element.value, jumped)
                return
              }
            } else if (event.shiftKey) {
              const backward = element.selectionDirection === 'backward'
              const anchor = backward ? end : start
              const focus = backward ? start : end
              const jumped = stepOffsetAcrossDate(existingDateRanges, focus, dir)
              if (jumped !== null) {
                event.preventDefault()
                const lo = Math.min(anchor, jumped)
                const hi = Math.max(anchor, jumped)
                element.setSelectionRange(lo, hi, jumped < anchor ? 'backward' : 'forward')
                publishTriggers(element, element.value, jumped)
                return
              }
            }
          }

          // Auto-delete empty [[]] pair on Backspace
          if (
            onLinkQuery
            && !mod
            && !event.altKey
            && event.key === 'Backspace'
            && start === end
            && element.value.slice(start - 2, start) === '[['
            && element.value.slice(start, start + 2) === ']]'
          ) {
            event.preventDefault()
            const nextValue = element.value.slice(0, start - 1) + element.value.slice(start + 2)
            const nextCaret = start - 1
            element.value = nextValue
            element.setSelectionRange(nextCaret, nextCaret)
            resize(element)
            onChange(nextValue, { start: nextCaret, end: nextCaret })
            publishTriggers(element, nextValue, nextCaret)
            return
          }

          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onExit('escape')
            return
          }
          if (event.key === 'Enter' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
            event.preventDefault()
            event.stopPropagation()
            onExit('shiftEnter')
            return
          }
          if (!onNavigate || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
          if (start !== end) return
          const value = element.value
          if (event.key === 'ArrowUp') {
            if (isTextareaCaretOnVisualEdge(element, start, 'first')) {
              event.preventDefault()
              event.stopPropagation()
              onNavigate('up', start)
            }
            return
          }
          if (event.key === 'ArrowDown') {
            if (isTextareaCaretOnVisualEdge(element, end, 'last')) {
              event.preventDefault()
              event.stopPropagation()
              const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1
              onNavigate('down', start - lineStart)
            }
            return
          }
          if (event.key === 'ArrowLeft' && start === 0) {
            event.preventDefault()
            event.stopPropagation()
            onNavigate('left', 0)
            return
          }
          if (event.key === 'ArrowRight' && end === value.length) {
            event.preventDefault()
            event.stopPropagation()
            onNavigate('right', 0)
          }
        }}
      />
      {preview && (
        <div className="note-preview" data-testid="note-preview" aria-hidden="true">
          {preview}
        </div>
      )}
    </div>
  )
}
