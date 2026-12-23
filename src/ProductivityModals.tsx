import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Node, NodeId, Placement, PlacementId, StarredItem, Workspace } from './domain'
import { CrumbChevron, Icon } from './icons'
import { path } from './workspace'

function highlightMatch(text: string, query: string): ReactNode {
  const trimmed = query.trim()
  if (!trimmed) return text
  const lower = text.toLowerCase()
  const needle = trimmed.toLowerCase()
  const index = lower.indexOf(needle)
  if (index < 0) return text
  return (
    <>
      {text.slice(0, index)}
      <b>
        <u>{text.slice(index, index + trimmed.length)}</u>
      </b>
      {text.slice(index + trimmed.length)}
    </>
  )
}

export function buildBreadcrumbs(
  workspace: Workspace,
  nodes: ReadonlyMap<NodeId, Node>,
  placementId: PlacementId | null,
): string[] {
  if (!placementId || placementId === workspace.rootPlacementId) return []
  const byId = new Map<PlacementId, Placement>(workspace.placements.map(p => [p.id, p]))
  return path(workspace, placementId).map(id => {
    const p = byId.get(id)
    const n = p?.nodeId ? nodes.get(p.nodeId) : undefined
    return n?.text.text || 'Untitled'
  })
}

type JumpCandidate =
  | {
      key: string
      kind: 'search'
      star: StarredItem
      title: string
      breadcrumbs: string[]
    }
  | {
      key: string
      kind: 'page'
      placementId: PlacementId
      title: string
      breadcrumbs: string[]
      starred: boolean
    }

export function QuickJumpModal({
  workspace,
  nodes,
  starred,
  onJumpPlacement,
  onOpenStarredSearch,
  onClose,
}: {
  workspace: Workspace
  nodes: ReadonlyMap<NodeId, Node>
  starred: readonly StarredItem[]
  onJumpPlacement: (placementId: PlacementId) => void
  onOpenStarredSearch: (star: StarredItem) => void
  onClose: () => void
}) {
  const [term, setTerm] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)

  useEffect(() => {
    previousFocus.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null
    inputRef.current?.focus()
    return () => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus()
    }
  }, [])

  const candidates = useMemo<JumpCandidate[]>(() => {
    const q = term.trim().toLowerCase()
    const starredPageIds = new Set(
      starred.filter(s => s.kind === 'page' && s.placementId).map(s => s.placementId as PlacementId),
    )

    const searchEntries: JumpCandidate[] = starred
      .filter(s => s.kind === 'search')
      .map(star => {
        const scopeCrumbs = buildBreadcrumbs(workspace, nodes, star.placementId)
        const title = star.label || star.query
        return {
          key: `star-search:${star.id}`,
          kind: 'search' as const,
          star,
          title,
          breadcrumbs: scopeCrumbs.length ? scopeCrumbs : ['Home'],
        }
      })

    if (!q) {
      const starredPages: JumpCandidate[] = starred
        .filter(s => s.kind === 'page' && s.placementId)
        .map(star => {
          const pid = star.placementId as PlacementId
          const placement = workspace.placements.find(p => p.id === pid)
          const node = placement?.nodeId ? nodes.get(placement.nodeId) : undefined
          const title = star.label || (pid === workspace.rootPlacementId ? 'Home' : node?.text.text || 'Untitled')
          const crumbs = buildBreadcrumbs(workspace, nodes, placement?.parentPlacementId ?? null)
          return {
            key: `star-page:${star.id}`,
            kind: 'page' as const,
            placementId: pid,
            title,
            breadcrumbs: crumbs.length ? crumbs : ['Home'],
            starred: true,
          }
        })
      return [...searchEntries, ...starredPages]
    }

    const matchedSearches = searchEntries.filter(
      entry =>
        entry.title.toLowerCase().includes(q)
        || (entry.kind === 'search' && entry.star.query.toLowerCase().includes(q)),
    )

    const matchedPages: JumpCandidate[] = []
    for (const placement of workspace.placements) {
      if (placement.kind === 'root' || !placement.nodeId) continue
      const node = nodes.get(placement.nodeId)
      if (!node) continue
      const title = node.text.text || 'Untitled'
      if (!title.toLowerCase().includes(q)) continue
      const crumbs = buildBreadcrumbs(workspace, nodes, placement.parentPlacementId)
      matchedPages.push({
        key: `page:${placement.id}`,
        kind: 'page',
        placementId: placement.id,
        title,
        breadcrumbs: crumbs.length ? crumbs : ['Home'],
        starred: starredPageIds.has(placement.id),
      })
      if (matchedPages.length >= 25) break
    }
    matchedPages.sort((a, b) => Number(b.kind === 'page' && b.starred) - Number(a.kind === 'page' && a.starred))
    return [...matchedSearches, ...matchedPages]
  }, [term, workspace, nodes, starred])

  const clampedActive = candidates.length ? Math.min(active, candidates.length - 1) : 0

  function choose(candidate: JumpCandidate | undefined) {
    if (!candidate) return
    onClose()
    if (candidate.kind === 'search') onOpenStarredSearch(candidate.star)
    else onJumpPlacement(candidate.placementId)
  }

  return (
    <div
      className="wf-jump-backdrop"
      data-testid="quick-jump-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="wf-jump-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Jump to"
        data-testid="quick-jump"
      >
        <div className="wf-jump-input-wrap">
          <input
            ref={inputRef}
            type="text"
            className="wf-jump-input"
            data-testid="quick-jump-input"
            placeholder="Jump to..."
            aria-label="Jump to"
            value={term}
            onChange={event => {
              setTerm(event.target.value)
              setActive(0)
            }}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault()
                onClose()
              } else if (event.key === 'ArrowDown') {
                event.preventDefault()
                if (candidates.length) setActive((clampedActive + 1) % candidates.length)
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                if (candidates.length) setActive((clampedActive - 1 + candidates.length) % candidates.length)
              } else if (event.key === 'Enter') {
                event.preventDefault()
                choose(candidates[clampedActive])
              }
            }}
          />
          {term && (
            <button
              type="button"
              className="search-clear wf-jump-clear"
              aria-label="Clear Jump to"
              onClick={() => {
                setTerm('')
                inputRef.current?.focus()
              }}
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
        <div className="wf-jump-results" role="listbox" aria-label="Jump results">
          {candidates.length === 0 ? (
            <div className="wf-jump-empty">
              {term.trim() ? 'No matching items found.' : 'Your starred pages will appear here.'}
            </div>
          ) : (
            candidates.map((candidate, index) => (
              <button
                key={candidate.key}
                type="button"
                role="option"
                aria-selected={index === clampedActive}
                className={'wf-jump-option' + (index === clampedActive ? ' active' : '')}
                data-testid="quick-jump-option"
                onMouseEnter={() => setActive(index)}
                onClick={() => choose(candidate)}
              >
                <span className="wf-jump-icon">
                  {candidate.kind === 'search' ? (
                    <Icon name="search" size={14} />
                  ) : candidate.starred ? (
                    <Icon name="star" size={14} filled />
                  ) : (
                    <span className="wf-jump-dot" />
                  )}
                </span>
                <span className="wf-jump-body">
                  <span className="wf-jump-title">{highlightMatch(candidate.title, term)}</span>
                  <span className="wf-jump-crumbs">
                    {candidate.breadcrumbs.map((crumb, crumbIndex) => (
                      <Fragment key={crumbIndex}>
                        {crumbIndex > 0 && <CrumbChevron />}
                        <span>{crumb}</span>
                      </Fragment>
                    ))}
                  </span>
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

const SHORTCUT_GROUPS: Array<{ title: string; items: Array<{ label: string; keys: string }> }> = [
  {
    title: 'Outlining',
    items: [
      { label: 'New sibling / split node', keys: '↵' },
      { label: 'Indent node', keys: 'Tab' },
      { label: 'Outdent node', keys: '⇧ Tab' },
      { label: 'Add / exit note', keys: '⇧ ↵' },
      { label: 'Complete / uncomplete', keys: '⌘ ↵' },
      { label: 'Undo / Redo', keys: '⌘ Z / ⇧ ⌘ Z' },
    ],
  },
  {
    title: 'Navigation & Search',
    items: [
      { label: 'Jump to menu', keys: '⌘ K' },
      { label: 'Toggle shortcuts drawer', keys: '⌘ /' },
      { label: 'Move between bullets', keys: '↑ / ↓' },
      { label: 'Zoom in (click bullet)', keys: 'Click •' },
      { label: 'Filter by tag (click tag)', keys: 'Click #tag' },
    ],
  },
  {
    title: 'Linking, Mirrors & Files',
    items: [
      { label: 'Insert internal link', keys: '[[' },
      { label: 'Mirror from existing node', keys: '((' },
      { label: 'Insert date picker / tag', keys: '!! / today + Tab' },
      { label: 'Upload file command', keys: '/upload' },
      { label: 'Bold / Italic / Underline', keys: '⌘ B / I / U' },
      { label: 'Inline code', keys: '⇧ ⌘ C' },
      { label: 'Code block', keys: '⌥ ⌘ 6 / ```' },
    ],
  },
  {
    title: 'Multi-Select',
    items: [
      { label: 'Toggle bullet in selection', keys: '⌥ Click •' },
      { label: 'Select contiguous range', keys: '⇧ Click • / ⇧ ↑↓' },
      { label: 'Batch complete selected', keys: '⌘ ↵' },
      { label: 'Batch indent / outdent', keys: 'Tab / ⇧ Tab' },
      { label: 'Clear selection', keys: 'Esc' },
    ],
  },
]

export function ShortcutsDrawer({ onClose }: { onClose: () => void }) {
  return (
    <aside
      className="wf-shortcuts-drawer"
      data-testid="shortcuts-drawer"
      role="complementary"
      aria-label="Keyboard shortcuts"
    >
      <div className="wf-shortcuts-header">
        <span className="wf-shortcuts-tab active">Hotkeys</span>
        <button
          type="button"
          className="wf-icon-btn"
          data-testid="shortcuts-close"
          aria-label="Close keyboard shortcuts"
          onClick={onClose}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="wf-shortcuts-body">
        {SHORTCUT_GROUPS.map(group => (
          <div key={group.title} className="wf-shortcuts-group">
            <h3>{group.title}</h3>
            {group.items.map(item => (
              <div key={item.label} className="wf-shortcut-row">
                <span>{item.label}</span>
                <kbd className="wf-keycap">{item.keys}</kbd>
              </div>
            ))}
          </div>
        ))}
      </div>
    </aside>
  )
}

export type InlineMirrorCandidate = {
  node: Node
  breadcrumbs: string[]
}

export function InlineMirrorPicker({
  query,
  rect,
  candidates,
  activeIndex,
  onActive,
  onChoose,
}: {
  query: string
  rect: { left: number; bottom: number }
  candidates: readonly InlineMirrorCandidate[]
  activeIndex: number
  onActive: (index: number) => void
  onChoose: (node: Node) => void
}) {
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - 492))
  const top = Math.min(rect.bottom + 6, window.innerHeight - 280)
  return (
    <div
      className="wf-mirror-flyout"
      data-testid="inline-mirror-picker"
      role="listbox"
      aria-label="Mirror from"
      style={{ left: `${left}px`, top: `${top}px` }}
    >
      <div className="wf-flyout-header">MIRROR FROM</div>
      {candidates.length === 0 ? (
        <div className="picker-empty">No matching nodes</div>
      ) : (
        candidates.map((candidate, index) => (
          <button
            key={candidate.node.id}
            type="button"
            role="option"
            aria-selected={index === activeIndex}
            className={'wf-mirror-option' + (index === activeIndex ? ' active' : '')}
            data-testid="inline-mirror-option"
            data-node-id={candidate.node.id}
            onMouseDown={event => {
              event.preventDefault()
              onChoose(candidate.node)
            }}
            onMouseEnter={() => onActive(index)}
          >
            <span className="wf-mirror-option-title">
              {highlightMatch(candidate.node.text.text || 'Untitled', query)}
            </span>
            {candidate.breadcrumbs.length > 0 && (
              <span className="wf-mirror-option-crumbs">
                {candidate.breadcrumbs.map((crumb, crumbIndex) => (
                  <Fragment key={crumbIndex}>
                    {crumbIndex > 0 && <CrumbChevron />}
                    <span>{crumb}</span>
                  </Fragment>
                ))}
              </span>
            )}
          </button>
        ))
      )}
    </div>
  )
}

export type SlashCommandId = 'complete' | 'move' | 'board' | 'codeBlock' | 'date' | 'note' | 'upload' | 'mirror' | 'delete'

export type SlashCommandItem = {
  id: SlashCommandId
  label: string
  keywords: string[]
  icon: 'check' | 'move' | 'board' | 'list' | 'code' | 'calendar' | 'edit' | 'paperclip' | 'copy' | 'trash'
  testId: string
  danger?: boolean
}

export function slashCommandsFor(query: string, node: Node | undefined): SlashCommandItem[] {
  const isDone = Boolean(node?.completedAt)
  const isBoard = node?.layoutMode === 'board'
  const isCode = node?.layoutMode === 'code'
  const all: SlashCommandItem[] = [
    {
      id: 'complete',
      label: isDone ? 'Uncomplete' : 'Complete',
      keywords: ['complete', 'uncomplete', 'done', 'check', 'todo'],
      icon: 'check',
      testId: 'slash-complete',
    },
    {
      id: 'move',
      label: 'Move to…',
      keywords: ['move', 'reparent', 'send'],
      icon: 'move',
      testId: 'slash-move',
    },
    {
      id: 'board',
      label: isBoard ? 'Turn into List' : 'Turn into Board',
      keywords: ['board', 'kanban', 'list', 'layout', 'turn'],
      icon: isBoard ? 'list' : 'board',
      testId: 'slash-board',
    },
    {
      id: 'codeBlock',
      label: isCode ? 'Turn into Bullet' : 'Code block',
      keywords: ['code', 'code block', 'codeblock', 'pre', 'snippet', 'bullet'],
      icon: 'code',
      testId: 'slash-code-block',
    },
    {
      id: 'date',
      label: 'Add date',
      keywords: ['date', 'today', 'tomorrow', 'calendar', 'schedule', 'deadline'],
      icon: 'calendar',
      testId: 'slash-add-date',
    },
    {
      id: 'note',
      label: 'Add note',
      keywords: ['note', 'description', 'comment'],
      icon: 'edit',
      testId: 'slash-note',
    },
    {
      id: 'upload',
      label: 'Upload file',
      keywords: ['upload', 'file', 'image', 'photo', 'attach'],
      icon: 'paperclip',
      testId: 'slash-upload-file',
    },
    {
      id: 'mirror',
      label: 'Create mirror',
      keywords: ['mirror', 'duplicate', 'sync'],
      icon: 'copy',
      testId: 'slash-mirror',
    },
    {
      id: 'delete',
      label: 'Delete',
      keywords: ['delete', 'remove', 'trash'],
      icon: 'trash',
      testId: 'slash-delete',
      danger: true,
    },
  ]
  const q = query.trim().toLowerCase()
  if (!q) return all
  return all.filter(
    cmd => cmd.label.toLowerCase().includes(q) || cmd.keywords.some(kw => kw.includes(q)),
  )
}

export function SlashCommandMenu({
  rect,
  commands,
  activeIndex,
  onActive,
  onChoose,
}: {
  rect: { left: number; bottom: number }
  commands: readonly SlashCommandItem[]
  activeIndex: number
  onActive: (index: number) => void
  onChoose: (id: SlashCommandId) => void
}) {
  if (!commands.length) return null
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - 260))
  const top = Math.min(rect.bottom + 6, window.innerHeight - 260)
  return (
    <div
      className="wf-slash-menu"
      data-testid="slash-menu"
      role="listbox"
      aria-label="Slash commands"
      style={{ left: `${left}px`, top: `${top}px` }}
    >
      <div className="wf-flyout-header">ACTIONS</div>
      {commands.map((cmd, index) => (
        <button
          key={cmd.id}
          type="button"
          role="option"
          aria-selected={index === activeIndex}
          className={'wf-slash-option' + (index === activeIndex ? ' active' : '') + (cmd.danger ? ' danger' : '')}
          data-testid={cmd.testId}
          onMouseEnter={() => onActive(index)}
          onMouseDown={event => {
            event.preventDefault()
            onChoose(cmd.id)
          }}
        >
          <Icon name={cmd.icon} size={14} /> {cmd.label}
        </button>
      ))}
    </div>
  )
}

export function MovePickerModal({
  sourceTitle,
  destinations,
  onChoose,
  onClose,
}: {
  sourceTitle: string
  destinations: ReadonlyArray<{ id: PlacementId; label: string }>
  onChoose: (destinationId: PlacementId) => void
  onClose: () => void
}) {
  const [term, setTerm] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const filtered = useMemo(() => {
    const q = term.trim().toLowerCase()
    if (!q) return destinations.slice(0, 30)
    return destinations.filter(d => d.label.toLowerCase().includes(q)).slice(0, 30)
  }, [term, destinations])

  const clampedActive = filtered.length ? Math.min(active, filtered.length - 1) : 0

  return (
    <div
      className="wf-jump-backdrop"
      data-testid="move-picker-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="wf-jump-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Move to"
        data-testid="move-picker"
      >
        <div className="wf-jump-input-wrap">
          <input
            ref={inputRef}
            type="text"
            className="wf-jump-input"
            data-testid="move-picker-input"
            placeholder={`Move "${sourceTitle || 'Untitled'}" to…`}
            aria-label="Move destination"
            value={term}
            onChange={event => {
              setTerm(event.target.value)
              setActive(0)
            }}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault()
                onClose()
              } else if (event.key === 'ArrowDown') {
                event.preventDefault()
                if (filtered.length) setActive((clampedActive + 1) % filtered.length)
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                if (filtered.length) setActive((clampedActive - 1 + filtered.length) % filtered.length)
              } else if (event.key === 'Enter') {
                event.preventDefault()
                const pick = filtered[clampedActive]
                if (pick) onChoose(pick.id)
              }
            }}
          />
          <button
            type="button"
            className="wf-icon-btn"
            aria-label="Close Move picker"
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="wf-jump-results" role="listbox" aria-label="Move destinations">
          {filtered.length === 0 ? (
            <div className="wf-jump-empty">No matching destinations.</div>
          ) : (
            filtered.map((dest, index) => (
              <button
                key={dest.id}
                type="button"
                role="option"
                aria-selected={index === clampedActive}
                className={'wf-jump-option' + (index === clampedActive ? ' active' : '')}
                data-testid="move-destination"
                data-placement-id={dest.id}
                onMouseEnter={() => setActive(index)}
                onClick={() => onChoose(dest.id)}
              >
                <span className="wf-jump-icon">
                  <Icon name="move" size={14} />
                </span>
                <span className="wf-jump-body">
                  <span className="wf-jump-title">{highlightMatch(dest.label, term)}</span>
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

export function MultiSelectMenu({
  count,
  onComplete,
  onIndent,
  onOutdent,
  onConvertToCodeBlock,
  onDelete,
  onClear,
}: {
  count: number
  onComplete: () => void
  onIndent: () => void
  onOutdent: () => void
  onConvertToCodeBlock: () => void
  onDelete: () => void
  onClear: () => void
}) {
  if (count === 0) return null
  return (
    <div
      className="wf-selection-menu"
      data-testid="multi-select-menu"
      role="toolbar"
      aria-label="Selection actions"
    >
      <button type="button" data-testid="multi-select-complete" onClick={onComplete}>
        <Icon name="check" size={14} /> Complete <kbd className="wf-keycap">⌘↵</kbd>
      </button>
      <button type="button" data-testid="multi-select-indent" onClick={onIndent}>
        <Icon name="right" size={14} /> Indent <kbd className="wf-keycap">Tab</kbd>
      </button>
      <button type="button" data-testid="multi-select-outdent" onClick={onOutdent}>
        <Icon name="left" size={14} /> Outdent <kbd className="wf-keycap">⇧Tab</kbd>
      </button>
      <button type="button" data-testid="multi-select-code-block" onClick={onConvertToCodeBlock}>
        <Icon name="code" size={14} /> Code block
      </button>
      <hr className="wf-menu-divider" />
      <button type="button" className="danger" data-testid="multi-select-delete" onClick={onDelete}>
        <Icon name="trash" size={14} /> Delete <kbd className="wf-keycap">⇧⌘⌫</kbd>
      </button>
      <div className="wf-selection-footer">
        <span data-testid="multi-select-count">{count} {count === 1 ? 'item' : 'items'}</span>
        <button type="button" className="wf-selection-clear" onClick={onClear}>Clear</button>
      </div>
    </div>
  )
}

export const TAG_COLOR_SWATCHES: ReadonlyArray<{ id: string; label: string; bg: string; fg: string }> = [
  { id: 'red', label: 'Red', bg: '#fad2cf', fg: '#a50e0e' },
  { id: 'orange', label: 'Orange', bg: '#fde2c4', fg: '#b06000' },
  { id: 'yellow', label: 'Yellow', bg: '#fef7b8', fg: '#8a6d00' },
  { id: 'green', label: 'Green', bg: '#ceead6', fg: '#137333' },
  { id: 'teal', label: 'Teal', bg: '#ccf2f4', fg: '#007b83' },
  { id: 'blue', label: 'Blue', bg: '#d2e3fc', fg: '#174ea6' },
  { id: 'purple', label: 'Purple', bg: '#e9d5ff', fg: '#6b21a8' },
  { id: 'pink', label: 'Pink', bg: '#fce7f3', fg: '#9d174d' },
  { id: 'gray', label: 'Gray', bg: '#e5e7eb', fg: '#374151' },
]

export function TagColorMenu({
  tag,
  currentColor,
  rect,
  onSelect,
  onClose,
}: {
  tag: string
  currentColor: string | null
  rect: { left: number; bottom: number }
  onSelect: (color: string | null) => void
  onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && menuRef.current?.contains(target)) return
      onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const left = Math.max(12, Math.min(rect.left, window.innerWidth - 230))
  const top = Math.min(rect.bottom + 6, window.innerHeight - 150)

  return (
    <div
      ref={menuRef}
      className="wf-tag-color-menu"
      data-testid="tag-color-menu"
      role="dialog"
      aria-label={`Colorize ${tag}`}
      style={{ left: `${left}px`, top: `${top}px` }}
    >
      <div className="wf-tag-color-header">
        <span>Colorize <strong>{tag}</strong></span>
      </div>
      <div className="wf-tag-color-grid">
        {TAG_COLOR_SWATCHES.map(swatch => {
          const active = currentColor === swatch.id
          return (
            <button
              key={swatch.id}
              type="button"
              className={'wf-tag-swatch' + (active ? ' active' : '')}
              data-testid={`tag-color-${swatch.id}`}
              aria-label={swatch.label}
              aria-pressed={active}
              title={swatch.label}
              style={{ backgroundColor: swatch.bg, color: swatch.fg }}
              onMouseDown={event => event.preventDefault()}
              onClick={() => onSelect(active ? null : swatch.id)}
            >
              {active ? '✓' : 'A'}
            </button>
          )
        })}
      </div>
      {currentColor && (
        <button
          type="button"
          className="wf-tag-color-reset"
          data-testid="tag-color-reset"
          onMouseDown={event => event.preventDefault()}
          onClick={() => onSelect(null)}
        >
          Remove color
        </button>
      )}
    </div>
  )
}
