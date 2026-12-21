import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Node, Workspace } from './domain'
import {
  hasPositiveTerms,
  highlight,
  removeQueryToken,
  replaceTokenAtCaret,
  suggestionsFor,
  tokenAtCaret,
  type HighlightPart,
  type Query,
} from './search'
import { Icon } from './icons'
import './search-controls.css'

type SearchControlsProps = {
  value: string
  onChange: (value: string) => void
  workspace: Workspace
  query: Query
  showCompleted: boolean
  onShowCompletedChange: (value: boolean) => void
}

export function SearchControls({
  value,
  onChange,
  workspace,
  query,
  showCompleted,
  onShowCompletedChange,
}: SearchControlsProps) {
  const input = useRef<HTMLInputElement>(null)
  const pendingCaret = useRef<number | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [dismissedValue, setDismissedValue] = useState<string | null>(null)
  const [caret, setCaret] = useState<number | null>(null)
  const resolvedCaret = Math.min(caret ?? value.length, value.length)
  const trailing = useMemo(() => tokenAtCaret(value, resolvedCaret), [value, resolvedCaret])
  const suggestions = useMemo(
    () => (trailing ? suggestionsFor(workspace, trailing.kind, trailing.prefix) : []),
    [trailing, workspace],
  )
  const open = suggestions.length > 0 && dismissedValue !== value
  const active = open ? Math.min(activeIndex, suggestions.length - 1) : -1
  useEffect(() => setActiveIndex(0), [value])
  useEffect(() => {
    const syncSelection = () => {
      const element = input.current
      if (element && document.activeElement === element) {
        setCaret(element.selectionStart ?? element.value.length)
      }
    }
    document.addEventListener('selectionchange', syncSelection)
    return () => document.removeEventListener('selectionchange', syncSelection)
  }, [])
  useLayoutEffect(() => {
    const position = pendingCaret.current
    if (position === null) return
    pendingCaret.current = null
    const element = input.current
    if (!element) return
    element.focus()
    const clamped = Math.min(position, element.value.length)
    element.setSelectionRange(clamped, clamped)
    setCaret(clamped)
  }, [value])

  function update(next: string) {
    setDismissedValue(null)
    onChange(next)
  }

  function choose(suggestion: string) {
    const replaced = replaceTokenAtCaret(value, resolvedCaret, suggestion)
    pendingCaret.current = replaced.caret
    setCaret(replaced.caret)
    setDismissedValue(replaced.value)
    onChange(replaced.value)
  }

  function syncCaret(element: HTMLInputElement) {
    setCaret(element.selectionStart ?? element.value.length)
  }

  const hasValue = value.trim().length > 0
  const filterTokens = query.tokens
    .map((token, index) => ({ token, index }))
    .filter(({ token }) => token.kind !== 'or')

  return (
    <div className="search-controls" data-testid="search-controls">
      <div className={'search-field' + (hasValue ? ' active' : '')}>
        <Icon name="search" size={14} />
        <input
          ref={input}
          data-testid="search-input"
          type="search"
          aria-label="Search"
          placeholder="Search"
          value={value}
          onChange={(event) => {
            syncCaret(event.target)
            update(event.target.value)
          }}
          onSelect={(event) => syncCaret(event.currentTarget)}
          onKeyUp={(event) => syncCaret(event.currentTarget)}
          onClick={(event) => syncCaret(event.currentTarget)}
          onFocus={(event) => syncCaret(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (open) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const step = event.key === 'ArrowDown' ? 1 : -1
                setActiveIndex((active + step + suggestions.length) % suggestions.length)
              } else if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault()
                choose(suggestions[active])
              } else if (event.key === 'Escape') {
                event.preventDefault()
                setDismissedValue(value)
              }
            } else if (event.key === 'Escape') {
              event.preventDefault()
              if (value) update('')
              event.currentTarget.blur()
            }
          }}
        />
        {value.length > 0 && (
          <button
            type="button"
            className="search-clear"
            data-testid="search-clear"
            aria-label="Clear search"
            title="Clear search"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => update('')}
          >
            <Icon name="close" size={12} />
          </button>
        )}
      </div>
      <button
        type="button"
        className={'wf-icon-btn completion-pill' + (showCompleted ? ' active' : '')}
        data-testid="completed-visibility-toggle"
        data-state={showCompleted ? 'shown' : 'hidden'}
        aria-pressed={showCompleted}
        aria-label={showCompleted ? 'Hide completed' : 'Show completed'}
        title={showCompleted ? 'Hide completed' : 'Show completed'}
        onClick={() => onShowCompletedChange(!showCompleted)}
      >
        <Icon name="check" size={17} />
      </button>
      {open && (
        <div className="search-suggestions" role="listbox" aria-label="Tag and mention suggestions" data-testid="search-suggestions">
          {suggestions.map((suggestion, index) => (
            <button
              type="button"
              role="option"
              aria-selected={index === active}
              className={index === active ? 'suggestion active' : 'suggestion'}
              data-testid="search-suggestion"
              key={suggestion}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => choose(suggestion)}
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}
      {filterTokens.length > 0 && (
        <div className="search-filters" data-testid="search-filters" aria-label="Active search filters">
          {filterTokens.map(({ token, index }) => (
            <button
              type="button"
              className={'filter-pill query-pill ' + token.kind}
              data-testid="query-pill"
              data-token={token.raw}
              aria-label={'Remove filter ' + token.raw}
              key={token.start + token.raw}
              onClick={() => update(removeQueryToken(value, index))}
            >
              {token.raw}
              <Icon name="close" size={11} />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function HighlightParts({ parts, onFilter }: { parts: HighlightPart[]; onFilter?: (token: string) => void }) {
  return (
    <>
      {parts.map((part, index) => {
        if (!part.hit) {
          if ((part.kind === 'tag' || part.kind === 'mention') && part.token && onFilter) {
            return (
              <button
                type="button"
                className="token-filter untagged"
                data-testid="token-filter"
                data-token={part.token}
                key={index}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.stopPropagation()
                  onFilter(part.token ?? part.text)
                }}
              >
                {part.text}
              </button>
            )
          }
          return <span key={index}>{part.text}</span>
        }
        if ((part.kind === 'tag' || part.kind === 'mention') && part.token && onFilter) {
          return (
            <button
              type="button"
              className="token-filter"
              data-testid="token-filter"
              data-token={part.token}
              key={index}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.stopPropagation()
                onFilter(part.token ?? part.text)
              }}
            >
              <mark>{part.text}</mark>
            </button>
          )
        }
        return <mark key={index}>{part.text}</mark>
      })}
    </>
  )
}

type SearchPreviewProps = {
  node: Node
  query: Query
  onFilter?: (token: string) => void
}

export function SearchPreview({ node, query, onFilter }: SearchPreviewProps) {
  const textParts = useMemo(() => highlight(node.text.text, query), [node.text.text, query])
  const noteParts = useMemo(() => highlight(node.note.text, query), [node.note.text, query])
  if (!hasPositiveTerms(query)) return null
  const textHit = textParts.some((part) => part.hit)
  const noteHit = noteParts.some((part) => part.hit)
  if (!textHit && !noteHit) return null
  return (
    <>
      {textHit && (
        <div className="search-preview" data-testid="search-preview" aria-label="Search matches">
          <HighlightParts parts={textParts} onFilter={onFilter} />
        </div>
      )}
      {noteHit && (
        <div className="search-preview search-note-preview" data-testid="search-note-preview" aria-label="Note matches">
          <span className="note-label">Note</span>
          <HighlightParts parts={noteParts} onFilter={onFilter} />
        </div>
      )}
    </>
  )
}

type EditorSuggestionsProps = {
  items: string[]
  activeIndex: number
  rect?: { left: number; bottom: number }
  onPick: (item: string) => void
  onHover: (index: number) => void
}

export function EditorSuggestions({ items, activeIndex, rect, onPick, onHover }: EditorSuggestionsProps) {
  if (!items.length) return null
  const style = rect
    ? {
        position: 'fixed' as const,
        left: `${Math.max(12, Math.min(rect.left, window.innerWidth - 200))}px`,
        top: `${Math.min(rect.bottom + 6, window.innerHeight - 160)}px`,
      }
    : undefined
  return (
    <div
      className="editor-suggestions"
      style={style}
      role="listbox"
      aria-label="Tag and mention suggestions"
      data-testid="editor-suggestions"
    >
      {items.map((item, index) => (
        <button
          type="button"
          role="option"
          aria-selected={index === activeIndex}
          className={index === activeIndex ? 'suggestion active' : 'suggestion'}
          data-testid="editor-suggestion"
          key={item}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => onHover(index)}
          onClick={() => onPick(item)}
        >
          {item}
        </button>
      ))}
    </div>
  )
}
