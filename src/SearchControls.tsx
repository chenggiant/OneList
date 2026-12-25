import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Node, Workspace } from './domain'
import {
  hasPositiveTerms,
  highlight,
  removeQueryToken,
  replaceTokenAtCaret,
  suggestionsFor,
  toggleQueryToken,
  tokenAtCaret,
  type HighlightPart,
  type Query,
} from './search'
import { Icon } from './icons'
import { addDays, DAY_OF_WEEK_NAMES, formatIsoDate } from './dates'
import './search-controls.css'

const SEARCH_OPERATORS = [
  'is:complete',
  'is:incomplete',
  'is:mirror',
  'is:backlinks',
  'is:board',
  'is:code-block',
  'has:note',
  'has:file',
  'has:image',
  'has:date',
  'date:',
  'date-before:',
  'date-after:',
  'day-of-week:',
  'in:note:',
] as const

const SEARCH_FILTER_PRESETS: Array<{ label: string; token: string; matches: string[] }> = [
  { label: 'Completed', token: 'is:complete', matches: ['is:complete', 'is:completed'] },
  { label: 'Incomplete', token: '-is:complete', matches: ['-is:complete', '-is:completed', 'is:incomplete', 'is:open', 'is:todo'] },
  { label: 'Has note', token: 'has:note', matches: ['has:note', 'in:note'] },
  { label: 'Has file', token: 'has:file', matches: ['has:file', 'has:attachment'] },
  { label: 'Has image', token: 'has:image', matches: ['has:image'] },
  { label: 'Has date', token: 'has:date', matches: ['has:date'] },
  { label: 'Mirrored', token: 'is:mirror', matches: ['is:mirror', 'is:mirrored'] },
  { label: 'Has backlinks', token: 'is:backlinks', matches: ['is:backlinks', 'is:backlink'] },
  { label: 'Board', token: 'is:board', matches: ['is:board'] },
  { label: 'Code block', token: 'is:code-block', matches: ['is:code-block', 'is:codeblock', 'is:code'] },
]

const DATE_FILTER_PRESETS: Array<{ label: string; token: string }> = [
  { label: 'Today', token: 'today' },
  { label: 'Tomorrow', token: 'tomorrow' },
  { label: 'Yesterday', token: 'yesterday' },
  { label: 'This week', token: 'this week' },
  { label: 'Next week', token: 'next week' },
  { label: 'This month', token: 'this month' },
]

function hasExternalModalOrDrawer(): boolean {
  return Boolean(
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], dialog[open], [data-testid="shortcuts-drawer"], .wf-shortcuts-drawer',
    ),
  )
}

function operatorTokenAtCaret(raw: string, caret: number) {
  const pos = Math.max(0, Math.min(caret, raw.length))
  const before = raw.slice(0, pos)
  const match = /(^|\s)(-?(?:is|has|in|date|date-before|date-after|day-of-week):[^\s]*)$/i.exec(before)
  if (!match) return null
  const rawPrefix = match[2]
  const start = pos - rawPrefix.length
  let end = pos
  while (end < raw.length && !/\s/.test(raw[end])) end++
  const negated = rawPrefix.startsWith('-')
  const base = (negated ? rawPrefix.slice(1) : rawPrefix).toLowerCase()

  // Dynamic value suggestions after date: / date-before: / date-after: / day-of-week:
  const dateOpMatch = /^(date|date-before|date-after):(.*)$/.exec(base)
  if (dateOpMatch) {
    const prefix = (negated ? '-' : '') + dateOpMatch[1] + ':'
    const valPrefix = dateOpMatch[2]
    const now = new Date()
    const candidates = [
      formatIsoDate(now),
      formatIsoDate(addDays(now, 1)),
      formatIsoDate(addDays(now, -1)),
      'today',
      'tomorrow',
      'yesterday',
    ]
    const items = candidates
      .filter((val) => val.startsWith(valPrefix) && val !== valPrefix)
      .map((val) => prefix + val)
    return items.length ? { start, end, items } : null
  }
  const dowMatch = /^day-of-week:(.*)$/.exec(base)
  if (dowMatch) {
    const prefix = (negated ? '-' : '') + 'day-of-week:'
    const valPrefix = dowMatch[1]
    const items = DAY_OF_WEEK_NAMES
      .filter((day) => day.toLowerCase().startsWith(valPrefix) && day.toLowerCase() !== valPrefix)
      .map((day) => prefix + day.toLowerCase())
    return items.length ? { start, end, items } : null
  }

  const pool = negated
    ? SEARCH_OPERATORS.map((op) => '-' + op)
    : [...SEARCH_OPERATORS]
  const items = pool.filter((op) => {
    const candidate = negated ? op.slice(1) : op
    return candidate.startsWith(base) && candidate !== base
  })
  if (!items.length) return null
  return { start, end, items }
}

type SearchControlsProps = {
  value: string
  onChange: (value: string) => void
  workspace: Workspace
  query: Query
  showCompleted: boolean
  onShowCompletedChange: (value: boolean) => void
  isStarredSearch?: boolean
  onToggleStarSearch?: () => void
}

export function SearchControls({
  value,
  onChange,
  workspace,
  query,
  showCompleted,
  onShowCompletedChange,
  isStarredSearch,
  onToggleStarSearch,
}: SearchControlsProps) {
  const container = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const pendingCaret = useRef<number | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [dismissedValue, setDismissedValue] = useState<string | null>(null)
  const [caret, setCaret] = useState<number | null>(null)
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const resolvedCaret = Math.min(caret ?? value.length, value.length)
  const trailing = useMemo(() => tokenAtCaret(value, resolvedCaret), [value, resolvedCaret])
  const operatorMatch = useMemo(
    () => (trailing ? null : operatorTokenAtCaret(value, resolvedCaret)),
    [trailing, value, resolvedCaret],
  )
  const suggestions = useMemo(
    () => (trailing ? suggestionsFor(workspace, trailing.kind, trailing.prefix) : operatorMatch?.items ?? []),
    [trailing, operatorMatch, workspace],
  )
  const open = suggestions.length > 0 && dismissedValue !== value && !filterMenuOpen
  const active = open ? Math.min(activeIndex, suggestions.length - 1) : -1
  useEffect(() => setActiveIndex(0), [value])
  useEffect(() => {
    if (!filterMenuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof globalThis.Node && container.current?.contains(target)) return
      setFilterMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (hasExternalModalOrDrawer()) return
        event.preventDefault()
        event.stopPropagation()
        setFilterMenuOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [filterMenuOpen])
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
    if (!trailing && operatorMatch) {
      const before = value.slice(0, operatorMatch.start)
      const after = value.slice(operatorMatch.end)
      const addSpace = !suggestion.endsWith(':') && (after.length === 0 || !/^\s/.test(after))
      const nextValue = before + suggestion + (addSpace ? ' ' : '') + after
      const nextCaret = before.length + suggestion.length + (addSpace ? 1 : 0)
      pendingCaret.current = nextCaret
      setCaret(nextCaret)
      setDismissedValue(nextValue)
      onChange(nextValue)
      return
    }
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
  const activeTokenSet = useMemo(
    () => new Set(query.tokens.map((token) => token.raw.toLowerCase())),
    [query.tokens],
  )
  const filterTokens = query.tokens
    .map((token, index) => ({ token, index }))
    .filter(({ token }) => token.kind !== 'or' && token.kind !== 'nested')

  return (
    <div ref={container} className="search-controls" data-testid="search-controls">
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
                if (hasExternalModalOrDrawer()) return
                event.preventDefault()
                event.stopPropagation()
                event.nativeEvent.stopPropagation()
                setDismissedValue(value)
              }
            } else if (event.key === 'Escape') {
              if (hasExternalModalOrDrawer()) return
              if (filterMenuOpen) {
                event.preventDefault()
                event.stopPropagation()
                event.nativeEvent.stopPropagation()
                setFilterMenuOpen(false)
                return
              }
              if (value) {
                event.preventDefault()
                update('')
                event.currentTarget.blur()
                return
              }
              // Search is empty/inactive: let Escape bubble so external modals, drawers,
              // or selection handlers can process it; blur only if nothing handled it.
              const nativeEvent = event.nativeEvent
              const target = event.currentTarget
              queueMicrotask(() => {
                if (!nativeEvent.defaultPrevented && document.activeElement === target) {
                  target.blur()
                }
              })
            }
          }}
        />
        <button
          type="button"
          className={'search-filter-toggle' + (filterMenuOpen ? ' active' : '')}
          data-testid="search-filters-button"
          aria-expanded={filterMenuOpen}
          aria-label="Search filters"
          title="Search filters"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setFilterMenuOpen((previous) => !previous)}
        >
          <Icon name="sliders" size={13} />
        </button>
        {hasValue && onToggleStarSearch && (
          <button
            type="button"
            className={'search-star' + (isStarredSearch ? ' starred' : '')}
            data-testid="star-search-button"
            aria-pressed={Boolean(isStarredSearch)}
            aria-label={isStarredSearch ? 'Unstar search' : 'Star search'}
            title={isStarredSearch ? 'Unstar search' : 'Star search'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onToggleStarSearch}
          >
            <Icon name="star" size={14} filled={isStarredSearch} />
          </button>
        )}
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
      {filterTokens.length > 0 && (
        <div className="search-filters" data-testid="search-filters" aria-label="Active search filters">
          {filterTokens.map(({ token, index }) => (
            <button
              type="button"
              className={
                'filter-pill query-pill '
                + token.kind
                + (token.kind === 'excludedInNote' || token.kind === 'excludedDate' ? ' excluded' : '')
              }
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
      {filterMenuOpen && (
        <div
          className="search-filter-menu"
          role="menu"
          aria-label="Search filters"
          data-testid="search-filter-menu"
        >
          <div className="search-filter-menu-header">Filter search</div>
          {SEARCH_FILTER_PRESETS.map((preset) => {
            const isActive = preset.matches.some((token) => activeTokenSet.has(token))
            return (
              <button
                key={preset.token}
                type="button"
                role="menuitemcheckbox"
                aria-checked={isActive}
                className={'search-filter-item' + (isActive ? ' active' : '')}
                data-testid="search-filter-option"
                data-filter-token={preset.token}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  const matchedExisting = preset.matches.find((token) => activeTokenSet.has(token))
                  update(toggleQueryToken(value, matchedExisting ?? preset.token))
                  input.current?.focus()
                }}
              >
                <span>{preset.label}</span>
                <code className="search-filter-code">{preset.token}</code>
              </button>
            )
          })}
          <div className="search-filter-divider" />
          <div className="search-filter-menu-header">Dates</div>
          <div className="search-filter-date-chips">
            {DATE_FILTER_PRESETS.map((preset) => {
              const isActive = activeTokenSet.has(preset.token)
              return (
                <button
                  key={preset.token}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={isActive}
                  className={'search-filter-chip' + (isActive ? ' active' : '')}
                  data-testid="search-filter-option"
                  data-filter-token={preset.token}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    update(toggleQueryToken(value, preset.token))
                    input.current?.focus()
                  }}
                >
                  {preset.label}
                </button>
              )
            })}
          </div>
          <div className="search-filter-date-ops">
            {(['date:', 'date-before:', 'date-after:', 'day-of-week:'] as const).map((prefix) => (
              <button
                key={prefix}
                type="button"
                className="search-filter-op-btn"
                data-testid="search-date-prefix"
                data-filter-prefix={prefix}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  const trimmed = value.trim()
                  const next = trimmed ? `${trimmed} ${prefix}` : prefix
                  setFilterMenuOpen(false)
                  pendingCaret.current = next.length
                  update(next)
                  input.current?.focus()
                }}
              >
                {prefix}
              </button>
            ))}
          </div>
        </div>
      )}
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
  const textParts = useMemo(() => highlight(node.text.text, query, 'text'), [node.text.text, query])
  const noteParts = useMemo(() => highlight(node.note.text, query, 'note'), [node.note.text, query])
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
