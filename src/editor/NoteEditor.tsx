import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { extractTokens, type Query } from '../search'

type Props = {
  placementId: string
  text: string
  searchQuery?: Query
  onChange: (value: string, after: { start: number; end: number }) => void
  onExit: (reason: 'escape' | 'shiftEnter') => void
  onToggleTag?: (token: string) => void
}

function resize(textarea: HTMLTextAreaElement) {
  textarea.style.height = 'auto'
  textarea.style.height = `${textarea.scrollHeight}px`
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function renderNotePreview(
  text: string,
  searchQuery: Query | undefined,
  onToggleTag: ((token: string) => void) | undefined,
): ReactNode[] | null {
  if (!text) return null
  const extracted = text.includes('#') || text.includes('@') ? extractTokens(text) : null
  const tokens = extracted?.tokens ?? []
  const textTerms = searchQuery?.text ?? []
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
      nodes.push(
        <span
          key={`nt-${index}`}
          className={`${span.kind} inline-tag${span.matched ? ' tag-match' : ''}`}
          data-testid="inline-tag"
          data-token={span.raw}
          title={`Filter ${span.raw}`}
          onMouseDown={event => {
            if (event.ctrlKey || event.metaKey) return
            event.preventDefault()
            event.stopPropagation()
          }}
          onClick={event => {
            if (event.ctrlKey || event.metaKey) return
            event.preventDefault()
            event.stopPropagation()
            onToggleTag?.(span.raw)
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

export function NoteEditor({ placementId, text, searchQuery, onChange, onExit, onToggleTag }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const preview = useMemo(
    () => renderNotePreview(text, searchQuery, onToggleTag),
    [text, searchQuery, onToggleTag],
  )

  useLayoutEffect(() => {
    const element = ref.current
    if (!element || composing.current) return
    if (element.value !== text) element.value = text
    resize(element)
  }, [text])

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
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={event => {
          composing.current = false
          resize(event.currentTarget)
          const element = event.currentTarget
          onChange(element.value, { start: element.selectionStart, end: element.selectionEnd })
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
