import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { extractTokens, type Query } from '../search'

type Props = {
  placementId: string
  text: string
  searchQuery?: Query
  tagColors?: ReadonlyMap<string, string>
  onChange: (value: string, after: { start: number; end: number }) => void
  onExit: (reason: 'escape' | 'shiftEnter') => void
  onNavigate?: (direction: 'up' | 'down' | 'left' | 'right', column: number) => void
  onBlur?: () => void
  onToggleTag?: (token: string) => void
  onOpenTagColor?: (tag: string, rect: { left: number; bottom: number }) => void
}

function resize(textarea: HTMLTextAreaElement) {
  textarea.style.height = 'auto'
  textarea.style.height = `${textarea.scrollHeight}px`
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function renderNotePreview(
  text: string,
  searchQuery: Query | undefined,
  onToggleTag: ((token: string) => void) | undefined,
  tagColors: ReadonlyMap<string, string> | undefined,
  onOpenTagColor: ((tag: string, rect: { left: number; bottom: number }) => void) | undefined,
): ReactNode[] | null {
  if (!text) return null
  const extracted = text.includes('#') || text.includes('@') ? extractTokens(text) : null
  const tokens = extracted?.tokens ?? []
  const textTerms = searchQuery ? [...searchQuery.text, ...(searchQuery.noteText ?? [])] : []
  if (!tokens.length && !textTerms.length) return null

  const spans: Array<{
    start: number
    end: number
    kind: 'tag' | 'mention' | 'text'
    raw: string
    matched: boolean
  }> = []

  for (const token of tokens) {
    const matched = Boolean(
      (token.kind === 'tag' && searchQuery?.tags.includes(token.normalized))
      || (token.kind === 'mention' && searchQuery?.mentions.includes(token.normalized))
      || textTerms.some(term => token.raw.toLowerCase().includes(term)),
    )
    spans.push({ start: token.start, end: token.end, kind: token.kind, raw: token.raw, matched })
  }

  for (const term of textTerms) {
    if (!term) continue
    const pattern = new RegExp(escapeRegExp(term), 'giu')
    for (const match of text.matchAll(pattern)) {
      const start = match.index
      const end = start + match[0].length
      if (spans.some(span => start < span.end && end > span.start)) continue
      spans.push({ start, end, kind: 'text', raw: match[0], matched: true })
    }
  }

  if (!spans.length) return null
  spans.sort((a, b) => a.start - b.start || b.end - a.end)
  const nodes: ReactNode[] = []
  let cursor = 0
  for (let index = 0; index < spans.length; index++) {
    const span = spans[index]
    if (span.start < cursor) continue
    if (span.start > cursor) nodes.push(text.slice(cursor, span.start))
    if (span.kind === 'text') {
      nodes.push(<mark key={`nm-${index}`} className="wf-inline-match">{span.raw}</mark>)
    } else {
      const sigil = span.raw[0]
      const body = span.raw.slice(1)
      const color = tagColors?.get(span.raw.toLowerCase())
      nodes.push(
        <span
          key={`nt-${index}`}
          className={`${span.kind} inline-tag${color ? ` tag-colored tag-color-${color}` : ''}${span.matched ? ' tag-match' : ''}`}
          data-testid="inline-tag"
          data-token={span.raw}
          data-tag-color={color || undefined}
          title={`Filter ${span.raw}`}
          onMouseDown={event => {
            if (event.ctrlKey || event.metaKey || event.button !== 0) return
            event.preventDefault()
            event.stopPropagation()
          }}
          onClick={event => {
            if (event.ctrlKey || event.metaKey) return
            event.preventDefault()
            event.stopPropagation()
            onToggleTag?.(span.raw)
          }}
          onContextMenu={event => {
            if (!onOpenTagColor) return
            event.preventDefault()
            event.stopPropagation()
            const rect = event.currentTarget.getBoundingClientRect()
            onOpenTagColor(span.raw, { left: rect.left, bottom: rect.bottom })
          }}
        >
          <span className="tag-sigil">{sigil}</span>
          <span className="tag-text">{body}</span>
        </span>,
      )
    }
    cursor = span.end
  }
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return nodes
}

export function NoteEditor({ placementId, text, searchQuery, tagColors, onChange, onExit, onNavigate, onBlur, onToggleTag, onOpenTagColor }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const preCompositionTextRef = useRef(text)
  const preview = useMemo(
    () => renderNotePreview(text, searchQuery, onToggleTag, tagColors, onOpenTagColor),
    [text, searchQuery, onToggleTag, tagColors, onOpenTagColor],
  )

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

  return (
    <div className={'note-wrap' + (preview ? ' has-note-preview' : '')}>
      <textarea
        ref={ref}
        className="note-editor"
        data-testid="node-note"
        data-note-placement-id={placementId}
        aria-label="Edit note"
        rows={1}
        spellCheck={false}
        onBlur={() => onBlur?.()}
        onCompositionStart={event => {
          composing.current = true
          preCompositionTextRef.current = event.currentTarget.value
        }}
        onCompositionEnd={event => {
          composing.current = false
          const element = event.currentTarget
          resize(element)
          if (element.value !== preCompositionTextRef.current || element.value !== text) {
            onChange(element.value, { start: element.selectionStart, end: element.selectionEnd })
          }
        }}
        onInput={event => {
          if (composing.current) return
          const element = event.currentTarget
          resize(element)
          onChange(element.value, { start: element.selectionStart, end: element.selectionEnd })
        }}
        onKeyDown={event => {
          if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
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
          const element = event.currentTarget
          const start = element.selectionStart ?? 0
          const end = element.selectionEnd ?? 0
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
