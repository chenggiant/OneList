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
import { Icon, type Glyph } from './icons'
import { addDays, DAY_OF_WEEK_NAMES, formatIsoDate } from './dates'
import './search-controls.css'

const TEXT_COLOR_VALUES = [
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'sky',
  'blue',
  'purple',
  'pink',
  'gray',
] as const

const TEXT_STYLE_VALUES = ['bold', 'italic', 'underline', 'strike', 'code'] as const

const SEARCH_OPERATORS = [
  'is:complete',
  'is:incomplete',
  'is:todo',
  'is:numbered',
  'is:h1',
  'is:h2',
  'is:h3',
  'is:heading',
  'is:paragraph',
  'is:quote',
  'is:divider',
  'is:code-block',
  'is:board',
  'is:bullet',
  'is:mirror',
  'is:backlinks',
  'has:note',
  'has:file',
  'has:image',
  'has:date',
  'has:link',
  'has:video',
  'text:',
  'highlight:',
  'color:',
  'created:',
  'changed:',
  'last-changed:',
  'completed:',
  'date:',
  'date-before:',
  'date-after:',
  'day-of-week:',
  'in:note:',
  'in:backlink:',
] as const

const TIMEFRAME_SUGGESTIONS = [
  '1h',
  '24h',
  '7d',
  '2w',
  '1m',
  '1y',
  'today',
  'yesterday',
  'this-week',
  'last-week',
  'this-month',
] as const

type FilterPreset = { label: string; token: string; icon: Glyph; matches: string[] }

const STATUS_PRESETS: FilterPreset[] = [
  { label: 'Completed', token: 'is:complete', icon: 'check', matches: ['is:complete', 'is:completed'] },
  { label: 'Incomplete', token: '-is:complete', icon: 'circle', matches: ['-is:complete', '-is:completed', 'is:incomplete', 'is:open'] },
]

const CONTAINS_PRESETS: FilterPreset[] = [
  { label: 'Note', token: 'has:note', icon: 'edit', matches: ['has:note', 'in:note'] },
  { label: 'File', token: 'has:file', icon: 'paperclip', matches: ['has:file', 'has:attachment'] },
  { label: 'Image', token: 'has:image', icon: 'image', matches: ['has:image'] },
  { label: 'Date', token: 'has:date', icon: 'calendar', matches: ['has:date'] },
  { label: 'Link', token: 'has:link', icon: 'link', matches: ['has:link', 'has:links'] },
  { label: 'Video', token: 'has:video', icon: 'external', matches: ['has:video', 'has:videos'] },
]

const TYPE_PRESETS: FilterPreset[] = [
  { label: 'To-do', token: 'is:todo', icon: 'check', matches: ['is:todo', 'is:to-do'] },
  { label: 'Numbered', token: 'is:numbered', icon: 'list', matches: ['is:numbered', 'is:number'] },
  { label: 'Heading', token: 'is:heading', icon: 'doc', matches: ['is:heading'] },
  { label: 'Paragraph', token: 'is:paragraph', icon: 'book', matches: ['is:paragraph', 'is:p'] },
  { label: 'Quote', token: 'is:quote', icon: 'edit', matches: ['is:quote', 'is:blockquote'] },
  { label: 'Divider', token: 'is:divider', icon: 'sliders', matches: ['is:divider'] },
  { label: 'Code block', token: 'is:code-block', icon: 'code', matches: ['is:code-block', 'is:codeblock', 'is:code'] },
  { label: 'Board', token: 'is:board', icon: 'board', matches: ['is:board'] },
  { label: 'Bullet', token: 'is:bullet', icon: 'bullet', matches: ['is:bullet', 'is:bullets', 'is:list'] },
  { label: 'Mirrored', token: 'is:mirror', icon: 'mirror', matches: ['is:mirror', 'is:mirrored'] },
  { label: 'Backlinks', token: 'is:backlinks', icon: 'link', matches: ['is:backlinks', 'is:backlink'] },
]

const ALL_FILTER_PRESETS: FilterPreset[] = [...STATUS_PRESETS, ...CONTAINS_PRESETS, ...TYPE_PRESETS]

function suggestionIcon(suggestion: string): Glyph | null {
  const normalized = suggestion.replace(/^-/, '').toLowerCase()
  if (
    normalized.startsWith('date:')
    || normalized.startsWith('date-before:')
    || normalized.startsWith('date-after:')
    || normalized.startsWith('day-of-week:')
    || normalized.startsWith('created:')
    || normalized.startsWith('changed:')
    || normalized.startsWith('last-changed:')
    || normalized.startsWith('completed:')
  ) {
    return 'calendar'
  }
  if (
    normalized.startsWith('is:')
    || normalized.startsWith('has:')
    || normalized.startsWith('in:')
    || normalized.startsWith('text:')
    || normalized.startsWith('highlight:')
    || normalized.startsWith('color:')
  ) {
    return 'sliders'
  }
  return null
}

const DATE_FILTER_PRESETS: Array<{ label: string; token: string }> = [
  { label: 'Today', token: 'today' },
  { label: 'Tomorrow', token: 'tomorrow' },
  { label: 'Yesterday', token: 'yesterday' },
  { label: 'This week', token: 'this week' },
  { label: 'Next week', token: 'next week' },
  { label: 'This month', token: 'this month' },
]

const ACTIVITY_FILTER_PRESETS: Array<{ label: string; token: string }> = [
  { label: 'Changed 24h', token: 'changed:24h' },
  { label: 'Changed 7d', token: 'changed:7d' },
  { label: 'Created 7d', token: 'created:7d' },
  { label: 'Completed 7d', token: 'completed:7d' },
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
  const match = /(^|\s)(-?(?:is|has|in|text|highlight|color|date|date-before|date-after|day-of-week|created|changed|last-changed|completed):[^\s]*)$/i.exec(before)
  if (!match) return null
  const rawPrefix = match[2]
  const start = pos - rawPrefix.length
  let end = pos
  while (end < raw.length && !/\s/.test(raw[end])) end++
  const negated = rawPrefix.startsWith('-')
  const base = (negated ? rawPrefix.slice(1) : rawPrefix).toLowerCase()

  // Dynamic value suggestions after text: / highlight: / color:
  const textOpMatch = /^text:(.*)$/.exec(base)
  if (textOpMatch) {
    const prefix = (negated ? '-' : '') + 'text:'
    const valPrefix = textOpMatch[1]
    const candidates = [...TEXT_STYLE_VALUES, 'any', ...TEXT_COLOR_VALUES]
    const items = candidates
      .filter((val) => val.startsWith(valPrefix) && val !== valPrefix)
      .map((val) => prefix + val)
    return items.length ? { start, end, items } : null
  }
  const colorOpMatch = /^(highlight|color):(.*)$/.exec(base)
  if (colorOpMatch) {
    const prefix = (negated ? '-' : '') + colorOpMatch[1] + ':'
    const valPrefix = colorOpMatch[2]
    const candidates = ['any', ...TEXT_COLOR_VALUES]
    const items = candidates
      .filter((val) => val.startsWith(valPrefix) && val !== valPrefix)
      .map((val) => prefix + val)
    return items.length ? { start, end, items } : null
  }

  // Dynamic value suggestions after created: / changed: / last-changed: / completed:
  const timeOpMatch = /^(created|changed|last-changed|completed):(.*)$/.exec(base)
  if (timeOpMatch) {
    const prefix = (negated ? '-' : '') + timeOpMatch[1] + ':'
    const valPrefix = timeOpMatch[2]
    const now = new Date()
    const candidates = [...TIMEFRAME_SUGGESTIONS, formatIsoDate(now)]
    const items = candidates
      .filter((val) => val.startsWith(valPrefix) && val !== valPrefix)
      .map((val) => prefix + val)
    return items.length ? { start, end, items } : null
  }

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

const COLOR_STYLE_FILTER_PRESETS: Array<{ label: string; token: string }> = [
  { label: 'Highlighted', token: 'highlight:any' },
  { label: 'Colored text', token: 'text:any' },
  { label: 'Bold', token: 'text:bold' },
  { label: 'Italic', token: 'text:italic' },
]

type SearchControlsProps = {
  value: string
  onChange: (value: string) => void
  workspace: Workspace
  query: Query
  showCompleted: boolean
  onShowCompletedChange: (value: boolean) => void
  isZoomed?: boolean
  onSearchEverywhere?: () => void
  isStarredSearch?: boolean
  onToggleStarSearch?: () => void
  hasSearchShortcut?: boolean
  onAddSearchShortcut?: (query: string) => void
  renderCompletedToggle?: boolean
}

export function SearchControls({
  value,
  onChange,
  workspace,
  query,
  showCompleted,
  onShowCompletedChange,
  isZoomed,
  onSearchEverywhere,
  isStarredSearch,
  onToggleStarSearch,
  hasSearchShortcut,
  onAddSearchShortcut,
  renderCompletedToggle = true,
}: SearchControlsProps) {
  const container = useRef<HTMLDivElement>(null)
  const filterMenuRef = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const pendingCaret = useRef<number | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [dismissedValue, setDismissedValue] = useState<string | null>(null)
  const [caret, setCaret] = useState<number | null>(null)
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false)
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
      setMoreFiltersOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (hasExternalModalOrDrawer()) return
        event.preventDefault()
        event.stopPropagation()
        setFilterMenuOpen(false)
        setMoreFiltersOpen(false)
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
  const moreActiveCount = useMemo(() => {
    let count = 0
    for (const preset of COLOR_STYLE_FILTER_PRESETS) {
      if (activeTokenSet.has(preset.token)) count++
    }
    for (const preset of DATE_FILTER_PRESETS) {
      if (activeTokenSet.has(preset.token)) count++
    }
    for (const preset of ACTIVITY_FILTER_PRESETS) {
      if (activeTokenSet.has(preset.token)) count++
    }
    return count
  }, [activeTokenSet])
  const activeFilterCount = useMemo(() => {
    let count = moreActiveCount
    for (const preset of ALL_FILTER_PRESETS) {
      if (preset.matches.some((token) => activeTokenSet.has(token))) count++
    }
    return count
  }, [activeTokenSet, moreActiveCount])

  function handlePresetClick(preset: FilterPreset) {
    const matchedExisting = preset.matches.find((token) => activeTokenSet.has(token))
    update(toggleQueryToken(value, matchedExisting ?? preset.token))
    input.current?.focus()
  }

  function handleStatusClick(preset: FilterPreset) {
    const matchedExisting = preset.matches.find((token) => activeTokenSet.has(token))
    if (matchedExisting) {
      update(toggleQueryToken(value, matchedExisting))
      input.current?.focus()
      return
    }
    let next = value
    for (const other of STATUS_PRESETS) {
      if (other.token === preset.token) continue
      const existingOther = other.matches.find((token) => activeTokenSet.has(token))
      if (existingOther) {
        next = toggleQueryToken(next, existingOther)
      }
    }
    update(toggleQueryToken(next, preset.token))
    input.current?.focus()
  }

  function handleFilterMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const items = [...(filterMenuRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])]
    if (!items.length) return
    const idx = items.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      items[(idx + 1 + items.length) % items.length]?.focus()
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault()
      event.stopPropagation()
      items[(idx - 1 + items.length) % items.length]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      event.stopPropagation()
      items[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      event.stopPropagation()
      items[items.length - 1]?.focus()
    }
  }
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
                setMoreFiltersOpen(false)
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
          className={
            'search-filter-toggle'
            + (filterMenuOpen ? ' active' : '')
            + (activeFilterCount > 0 ? ' has-filters' : '')
          }
          data-testid="search-filters-button"
          aria-expanded={filterMenuOpen}
          aria-label="Search filters"
          title={activeFilterCount > 0 ? `Search filters (${activeFilterCount} active)` : 'Search filters'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setFilterMenuOpen((previous) => {
              if (previous) setMoreFiltersOpen(false)
              return !previous
            })
          }}
        >
          <Icon name="sliders" size={13} />
        </button>
        {hasValue && onAddSearchShortcut && (
          <button
            type="button"
            className={'search-shortcut-btn' + (hasSearchShortcut ? ' active' : '')}
            data-testid="search-shortcut-button"
            aria-label="Add shortcut for search"
            title="Add shortcut for search"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onAddSearchShortcut(value.trim())}
          >
            <Icon name="arrowUpRight" size={14} />
          </button>
        )}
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
      {isZoomed && hasValue && onSearchEverywhere && (
        <button
          type="button"
          className="wf-search-everywhere-btn"
          data-testid="search-everywhere-button"
          title="Search everywhere from Home"
          onClick={onSearchEverywhere}
        >
          Search everywhere
        </button>
      )}
      {filterTokens.length > 0 && (
        <div className="search-filters" data-testid="search-filters" aria-label="Active search filters">
          {filterTokens.map(({ token, index }) => (
            <button
              type="button"
              className={
                'filter-pill query-pill '
                + token.kind
                + (
                  token.kind === 'excludedInNote'
                  || token.kind === 'excludedInBacklink'
                  || token.kind === 'excludedFormat'
                  || token.kind === 'excludedDate'
                  || token.kind === 'excludedTime'
                    ? ' excluded'
                    : ''
                )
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
      {renderCompletedToggle && (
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
      )}
      {filterMenuOpen && (
        <div
          ref={filterMenuRef}
          className="search-filter-menu"
          role="menu"
          aria-label="Search filters"
          data-testid="search-filter-menu"
          onKeyDown={handleFilterMenuKeyDown}
        >
          <div className="sf-header">
            <span className="sf-title">Filters</span>
            {hasValue && (
              <button
                type="button"
                className="sf-clear-btn"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  update('')
                  input.current?.focus()
                }}
              >
                Clear
              </button>
            )}
          </div>
          <div className="sf-section-label">Status</div>
          <div className="sf-status-seg" role="group" aria-label="Status filters">
            {STATUS_PRESETS.map((preset) => {
              const isActive = preset.matches.some((token) => activeTokenSet.has(token))
              return (
                <button
                  key={preset.token}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={isActive}
                  className={'sf-status-btn' + (isActive ? ' active' : '')}
                  data-testid="search-filter-option"
                  data-filter-token={preset.token}
                  title={preset.token}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => handleStatusClick(preset)}
                >
                  <Icon name={preset.icon} size={13} />
                  <span>{preset.label}</span>
                </button>
              )
            })}
          </div>
          <div className="sf-section-label">Contains</div>
          <div className="sf-contains-grid" role="group" aria-label="Contains filters">
            {CONTAINS_PRESETS.map((preset) => {
              const isActive = preset.matches.some((token) => activeTokenSet.has(token))
              return (
                <button
                  key={preset.token}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={isActive}
                  className={'sf-tile' + (isActive ? ' active' : '')}
                  data-testid="search-filter-option"
                  data-filter-token={preset.token}
                  title={preset.token}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => handlePresetClick(preset)}
                >
                  <Icon name={preset.icon} size={15} />
                  <span>{preset.label}</span>
                </button>
              )
            })}
          </div>
          <div className="sf-section-label">Item type</div>
          <div className="sf-type-grid" role="group" aria-label="Item type filters">
            {TYPE_PRESETS.map((preset) => {
              const isActive = preset.matches.some((token) => activeTokenSet.has(token))
              return (
                <button
                  key={preset.token}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={isActive}
                  className={'sf-type-btn' + (isActive ? ' active' : '')}
                  data-testid="search-filter-option"
                  data-filter-token={preset.token}
                  title={preset.token}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => handlePresetClick(preset)}
                >
                  <Icon name={preset.icon} size={13} />
                  <span>{preset.label}</span>
                </button>
              )
            })}
          </div>
          <button
            type="button"
            className={'sf-more-toggle' + (moreFiltersOpen ? ' open' : '')}
            data-testid="search-more-filters-toggle"
            aria-expanded={moreFiltersOpen}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setMoreFiltersOpen((previous) => !previous)}
          >
            <span>More filters</span>
            <span className="sf-more-hint">
              {moreActiveCount > 0 ? `${moreActiveCount} active` : 'Colors, Dates, Activity'}
            </span>
            <Icon name="right" size={12} />
          </button>
          {moreFiltersOpen && (
            <div className="sf-more-body" data-testid="search-more-filters">
              <div className="sf-section-label">Colors</div>
              <div className="sf-activity-grid" role="group" aria-label="Color and styling filters">
                {COLOR_STYLE_FILTER_PRESETS.map((preset) => {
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
              <div className="sf-ops-bar">
                {(['color:', 'highlight:', 'text:', 'in:backlink:'] as const).map((prefix) => (
                  <button
                    key={prefix}
                    type="button"
                    className="search-filter-op-btn"
                    data-testid="search-color-prefix"
                    data-filter-prefix={prefix}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      const trimmed = value.trim()
                      const next = trimmed ? `${trimmed} ${prefix}` : prefix
                      setFilterMenuOpen(false)
                      setMoreFiltersOpen(false)
                      pendingCaret.current = next.length
                      update(next)
                      input.current?.focus()
                    }}
                  >
                    {prefix}
                  </button>
                ))}
              </div>
              <div className="sf-section-label">Dates</div>
              <div className="sf-date-grid" role="group" aria-label="Date preset filters">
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
              <div className="sf-ops-bar">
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
                      setMoreFiltersOpen(false)
                      pendingCaret.current = next.length
                      update(next)
                      input.current?.focus()
                    }}
                  >
                    {prefix}
                  </button>
                ))}
              </div>
              <div className="sf-section-label">Activity</div>
              <div className="sf-activity-grid" role="group" aria-label="Activity timeframe filters">
                {ACTIVITY_FILTER_PRESETS.map((preset) => {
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
              <div className="sf-ops-bar">
                {(['created:', 'changed:', 'last-changed:', 'completed:'] as const).map((prefix) => (
                  <button
                    key={prefix}
                    type="button"
                    className="search-filter-op-btn"
                    data-testid="search-activity-prefix"
                    data-filter-prefix={prefix}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      const trimmed = value.trim()
                      const next = trimmed ? `${trimmed} ${prefix}` : prefix
                      setFilterMenuOpen(false)
                      setMoreFiltersOpen(false)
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
        </div>
      )}
      {open && (
        <div className="search-suggestions" role="listbox" aria-label="Tag and mention suggestions" data-testid="search-suggestions">
          {suggestions.map((suggestion, index) => {
            const icon = suggestionIcon(suggestion)
            return (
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
                {icon && <Icon name={icon} size={13} />}
                <span>{suggestion}</span>
              </button>
            )
          })}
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
