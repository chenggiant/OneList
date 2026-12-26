import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import type { LayoutMode, Node, NodeId, Placement, PlacementId, StarredItem, Workspace } from './domain'
import { CrumbChevron, Icon, type Glyph } from './icons'
import { trapTabKey } from './Modal'
import { path } from './workspace'

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return true
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? navigator.userAgent
  return /mac|iphone|ipad|ipod/i.test(platform)
}

function computePopoverPosition(
  rect: { left: number; bottom: number; top?: number },
  width: number,
  height: number,
): { left: number; top: number } {
  const margin = 12
  const gap = 6
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const left = Math.max(margin, Math.min(rect.left, vw - width - margin))
  const anchorTop = rect.top ?? (rect.bottom - 24)
  const maxHeight = Math.max(120, vh - margin * 2)
  const clampedHeight = Math.min(height, maxHeight)
  const spaceBelow = vh - rect.bottom - gap - margin
  const spaceAbove = anchorTop - gap - margin
  const top =
    clampedHeight <= spaceBelow || spaceBelow >= spaceAbove
      ? Math.max(margin, Math.min(rect.bottom + gap, vh - clampedHeight - margin))
      : Math.max(margin, anchorTop - gap - clampedHeight)
  return { left, top }
}

function useClampedPopoverPosition(
  ref: RefObject<HTMLElement | null>,
  rect: { left: number; bottom: number; top?: number },
  estimatedWidth: number,
  estimatedHeight: number,
  measureKey: number,
): { left: number; top: number } {
  const [pos, setPos] = useState(() => computePopoverPosition(rect, estimatedWidth, estimatedHeight))

  useLayoutEffect(() => {
    const element = ref.current
    const width = element ? Math.max(element.offsetWidth, 1) : estimatedWidth
    const height = element ? Math.max(element.offsetHeight, 1) : estimatedHeight
    setPos(computePopoverPosition(rect, width, height))
  }, [ref, rect.left, rect.bottom, rect.top, estimatedWidth, estimatedHeight, measureKey])

  return pos
}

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
  const modalRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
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
    const starredPageById = new Map<PlacementId, StarredItem>()
    for (const item of starred) {
      if (item.kind === 'page' && item.placementId) {
        starredPageById.set(item.placementId, item)
      }
    }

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

    const matchRank = (text: string): number => {
      const lower = text.toLowerCase()
      if (!lower.includes(q)) return 99
      if (lower === q) return 0
      if (lower.startsWith(q)) return 1
      if (lower.includes(' ' + q)) return 2
      return 3
    }

    const scoredPages: Array<{ candidate: Extract<JumpCandidate, { kind: 'page' }>; score: number }> = []
    for (const placement of workspace.placements) {
      const star = starredPageById.get(placement.id)
      if (placement.kind === 'root' || !placement.nodeId) {
        if (!star) continue
        const label = star.label || 'Home'
        const score = Math.min(matchRank(label), matchRank('Home'))
        if (score >= 99) continue
        scoredPages.push({
          candidate: {
            key: `page:${placement.id}`,
            kind: 'page',
            placementId: placement.id,
            title: label,
            breadcrumbs: ['Home'],
            starred: true,
          },
          score,
        })
        continue
      }
      const node = nodes.get(placement.nodeId)
      if (!node) continue
      const rawTitle = node.text.text || 'Untitled'
      const starLabel = star?.label?.trim() || ''
      const score = Math.min(matchRank(rawTitle), starLabel ? matchRank(starLabel) : 99)
      if (score >= 99) continue
      const crumbs = buildBreadcrumbs(workspace, nodes, placement.parentPlacementId)
      scoredPages.push({
        candidate: {
          key: `page:${placement.id}`,
          kind: 'page',
          placementId: placement.id,
          title: starLabel || rawTitle,
          breadcrumbs: crumbs.length ? crumbs : ['Home'],
          starred: Boolean(star),
        },
        score,
      })
    }
    scoredPages.sort(
      (a, b) => Number(b.candidate.starred) - Number(a.candidate.starred) || a.score - b.score,
    )
    const matchedPages: JumpCandidate[] = scoredPages.slice(0, 25).map(entry => entry.candidate)
    return [...matchedSearches, ...matchedPages]
  }, [term, workspace, nodes, starred])

  const clampedActive = candidates.length ? Math.min(active, candidates.length - 1) : 0

  useEffect(() => {
    const activeOption = resultsRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${clampedActive}"]`,
    )
    activeOption?.scrollIntoView({ block: 'nearest' })
  }, [clampedActive, candidates.length])

  function choose(candidate: JumpCandidate | undefined) {
    if (!candidate) return
    onClose()
    if (candidate.kind === 'search') onOpenStarredSearch(candidate.star)
    else onJumpPlacement(candidate.placementId)
  }

  const activeDescendantId = candidates.length > 0 ? `wf-quick-jump-opt-${clampedActive}` : undefined

  return (
    <div
      className="wf-jump-backdrop"
      data-testid="quick-jump-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={modalRef}
        className="wf-jump-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Jump to"
        data-testid="quick-jump"
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onClose()
            return
          }
          trapTabKey(event, modalRef.current)
        }}
      >
        <div className="wf-jump-input-wrap">
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={true}
            aria-controls="wf-quick-jump-listbox"
            aria-autocomplete="list"
            aria-activedescendant={activeDescendantId}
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
                event.stopPropagation()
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
        <div
          ref={resultsRef}
          id="wf-quick-jump-listbox"
          className="wf-jump-results"
          role="listbox"
          aria-label="Jump results"
        >
          {candidates.length === 0 ? (
            <div className="wf-jump-empty">
              {term.trim() ? 'No matching items found.' : 'Your starred pages will appear here.'}
            </div>
          ) : (
            candidates.map((candidate, index) => (
              <button
                key={candidate.key}
                id={`wf-quick-jump-opt-${index}`}
                data-option-index={index}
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

function buildShortcutGroups(mac: boolean): Array<{ title: string; items: Array<{ label: string; keys: string }> }> {
  const mod = mac ? '⌘' : 'Ctrl+'
  const alt = mac ? '⌥' : 'Alt+'
  const shift = mac ? '⇧' : 'Shift+'
  const enter = mac ? '↵' : 'Enter'
  const sep = mac ? ' ' : ''
  return [
    {
      title: 'Outlining',
      items: [
        { label: 'New sibling / split node', keys: enter },
        { label: 'Indent node', keys: 'Tab' },
        { label: 'Outdent node', keys: `${shift}${sep}Tab` },
        { label: 'Move bullet up / down', keys: mac ? `${shift}${sep}${mod}${sep}↑ / ↓` : `${alt}${shift}↑ / ↓` },
        { label: 'Collapse / expand bullet', keys: `${mod}${sep}↑ / ↓` },
        { label: 'Toggle collapse', keys: 'Ctrl+Space' },
        { label: 'Add / exit note', keys: `${shift}${sep}${enter}` },
        { label: 'Complete / uncomplete', keys: `${mod}${sep}${enter}` },
        { label: 'Show / hide completed', keys: `${mod}${sep}O` },
        { label: 'Undo / Redo', keys: `${mod}${sep}Z / ${shift}${sep}${mod}${sep}Z` },
      ],
    },
    {
      title: 'Navigation & Search',
      items: [
        { label: 'Jump to menu', keys: `${mod}${sep}K / ${mod}${sep};` },
        { label: 'Search outline', keys: `${mod}${sep}F` },
        { label: 'Zoom in on bullet', keys: `${mac ? mod : alt}${sep}.` },
        { label: 'Zoom out to parent', keys: `${mac ? mod : alt}${sep},` },
        { label: 'Go to Home', keys: `${mod}${sep}'` },
        { label: 'Star / unstar current page', keys: `${mod}${sep}${shift}${sep}8` },
        { label: 'Toggle shortcuts drawer', keys: `${mod}${sep}/` },
        { label: 'Move between bullets', keys: '↑ / ↓' },
        { label: 'Filter by tag (click tag)', keys: 'Click #tag' },
      ],
    },
    {
      title: 'Formatting & Node Types',
      items: [
        { label: 'Bold / Italic / Underline', keys: `${mod}${sep}B / I / U` },
        { label: 'Strikethrough', keys: `${shift}${sep}${mod}${sep}X` },
        { label: 'Highlight (last color)', keys: `${shift}${sep}${mod}${sep}H` },
        { label: 'Inline code', keys: `${shift}${sep}${mod}${sep}C` },
        { label: 'Heading 1 / 2 / 3', keys: `${alt}${sep}${mod}${sep}1 / 2 / 3` },
        { label: 'Paragraph', keys: `${alt}${sep}${mod}${sep}4` },
        { label: 'Code block', keys: `${alt}${sep}${mod}${sep}6 / \`\`\`` },
        { label: 'Quote block', keys: `${alt}${sep}${mod}${sep}7 / > ` },
        { label: 'To-do', keys: `${alt}${sep}${mod}${sep}8 / [] ` },
        { label: 'Numbered list', keys: `${alt}${sep}${mod}${sep}9 / 1. ` },
        { label: 'Bullet list', keys: `${alt}${sep}${mod}${sep}0` },
        { label: 'Divider', keys: '--- / /divider' },
      ],
    },
    {
      title: 'Linking, Mirrors & Files',
      items: [
        { label: 'Insert internal link', keys: '[[' },
        { label: 'Mirror from existing node', keys: '((' },
        { label: 'Insert date picker / tag', keys: '!! / today + Enter / Tab' },
        { label: 'Upload file command', keys: '/upload' },
      ],
    },
    {
      title: 'Multi-Select',
      items: [
        { label: 'Toggle bullet in selection', keys: `${alt} Click •` },
        { label: 'Select contiguous range', keys: `${shift} Click • / ${shift} ↑↓` },
        { label: 'Batch complete selected', keys: `${mod}${sep}${enter}` },
        { label: 'Batch indent / outdent', keys: `Tab / ${shift}${sep}Tab` },
        { label: 'Clear selection', keys: 'Esc' },
      ],
    },
  ]
}

export function ShortcutsDrawer({ onClose }: { onClose: () => void }) {
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const groups = useMemo(() => buildShortcutGroups(isMacPlatform()), [])

  useLayoutEffect(() => {
    previousFocus.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null
    closeButtonRef.current?.focus()
    return () => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus()
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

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
          ref={closeButtonRef}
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
        {groups.map(group => (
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
  rect: { left: number; bottom: number; top?: number }
  candidates: readonly InlineMirrorCandidate[]
  activeIndex: number
  onActive: (index: number) => void
  onChoose: (node: Node) => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const { left, top } = useClampedPopoverPosition(
    menuRef,
    rect,
    typeof window !== 'undefined' ? Math.min(480, window.innerWidth - 24) : 480,
    280,
    candidates.length,
  )

  useEffect(() => {
    const activeOption = menuRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${activeIndex}"]`,
    )
    activeOption?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, candidates.length])

  return (
    <div
      ref={menuRef}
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
            data-option-index={index}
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

export type SlashCommandId =
  | 'complete'
  | 'link'
  | 'move'
  | 'bullet'
  | 'numbered'
  | 'todo'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'paragraph'
  | 'quote'
  | 'divider'
  | 'board'
  | 'codeBlock'
  | 'date'
  | 'note'
  | 'upload'
  | 'mirror'
  | 'delete'

export type SlashCommandItem = {
  id: SlashCommandId
  label: string
  keywords: string[]
  icon: Glyph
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
      keywords: ['complete', 'uncomplete', 'done', 'check'],
      icon: 'check',
      testId: 'slash-complete',
    },
    {
      id: 'bullet',
      label: 'Bullet',
      keywords: ['bullet', 'bullets', 'list', 'plain'],
      icon: 'list',
      testId: 'slash-bullet',
    },
    {
      id: 'numbered',
      label: 'Numbered list',
      keywords: ['numbered', 'number', 'ordered', '1.'],
      icon: 'list',
      testId: 'slash-numbered',
    },
    {
      id: 'todo',
      label: 'To-do',
      keywords: ['todo', 'to-do', 'task', 'checkbox'],
      icon: 'circle',
      testId: 'slash-todo',
    },
    {
      id: 'h1',
      label: 'Heading 1',
      keywords: ['h1', 'heading 1', 'heading1', 'title'],
      icon: 'doc',
      testId: 'slash-h1',
    },
    {
      id: 'h2',
      label: 'Heading 2',
      keywords: ['h2', 'heading 2', 'heading2', 'subtitle'],
      icon: 'doc',
      testId: 'slash-h2',
    },
    {
      id: 'h3',
      label: 'Heading 3',
      keywords: ['h3', 'heading 3', 'heading3'],
      icon: 'doc',
      testId: 'slash-h3',
    },
    {
      id: 'paragraph',
      label: 'Paragraph',
      keywords: ['paragraph', 'p', 'text'],
      icon: 'doc',
      testId: 'slash-paragraph',
    },
    {
      id: 'quote',
      label: 'Quote block',
      keywords: ['quote', 'blockquote', 'callout'],
      icon: 'doc',
      testId: 'slash-quote',
    },
    {
      id: 'divider',
      label: 'Divider',
      keywords: ['divider', 'hr', 'line', 'separator'],
      icon: 'more',
      testId: 'slash-divider',
    },
    {
      id: 'link',
      label: 'Insert link',
      keywords: ['link', 'internal', 'reference', 'backlink'],
      icon: 'link',
      testId: 'slash-link',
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
      keywords: ['board', 'kanban', 'layout', 'turn', ...(isBoard ? ['list'] : [])],
      icon: isBoard ? 'list' : 'board',
      testId: 'slash-board',
    },
    {
      id: 'codeBlock',
      label: isCode ? 'Turn into Bullet' : 'Code block',
      keywords: ['code', 'code block', 'codeblock', 'pre', 'snippet', ...(isCode ? ['bullet'] : [])],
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
  const score = (cmd: SlashCommandItem): number => {
    const label = cmd.label.toLowerCase()
    if (cmd.keywords.includes(q) || label === q) return 0
    if (cmd.keywords.some(kw => kw.startsWith(q)) || label.startsWith(q)) return 1
    if (label.includes(q) || cmd.keywords.some(kw => kw.includes(q))) return 2
    return 99
  }
  return all
    .map(cmd => ({ cmd, s: score(cmd) }))
    .filter(entry => entry.s < 99)
    .sort((a, b) => a.s - b.s)
    .map(entry => entry.cmd)
}

export function SlashCommandMenu({
  rect,
  commands,
  activeIndex,
  onActive,
  onChoose,
}: {
  rect: { left: number; bottom: number; top?: number }
  commands: readonly SlashCommandItem[]
  activeIndex: number
  onActive: (index: number) => void
  onChoose: (id: SlashCommandId) => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const { left, top } = useClampedPopoverPosition(
    menuRef,
    rect,
    240,
    Math.min(340, commands.length * 32 + 36),
    commands.length,
  )

  useEffect(() => {
    const activeOption = menuRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${activeIndex}"]`,
    )
    activeOption?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, commands.length])

  if (!commands.length) return null
  return (
    <div
      ref={menuRef}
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
          data-option-index={index}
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
  placeholder,
  ariaLabel,
  onChoose,
  onClose,
}: {
  sourceTitle: string
  destinations: ReadonlyArray<{ id: PlacementId; label: string }>
  placeholder?: string
  ariaLabel?: string
  onChoose: (destinationId: PlacementId) => void
  onClose: () => void
}) {
  const [term, setTerm] = useState('')
  const [active, setActive] = useState(0)
  const modalRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    previousFocus.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null
    inputRef.current?.focus()
    return () => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus()
    }
  }, [])

  const filtered = useMemo(() => {
    const q = term.trim().toLowerCase()
    if (!q) return destinations.slice(0, 30)
    return destinations.filter(d => d.label.toLowerCase().includes(q)).slice(0, 30)
  }, [term, destinations])

  const clampedActive = filtered.length ? Math.min(active, filtered.length - 1) : 0

  useEffect(() => {
    const activeOption = resultsRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${clampedActive}"]`,
    )
    activeOption?.scrollIntoView({ block: 'nearest' })
  }, [clampedActive, filtered.length])

  const activeDescendantId = filtered.length > 0 ? `wf-move-picker-opt-${clampedActive}` : undefined

  return (
    <div
      className="wf-jump-backdrop"
      data-testid="move-picker-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={modalRef}
        className="wf-jump-modal"
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel ?? 'Move to'}
        data-testid="move-picker"
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onClose()
            return
          }
          trapTabKey(event, modalRef.current)
        }}
      >
        <div className="wf-jump-input-wrap">
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={true}
            aria-controls="wf-move-picker-listbox"
            aria-autocomplete="list"
            aria-activedescendant={activeDescendantId}
            className="wf-jump-input"
            data-testid="move-picker-input"
            placeholder={placeholder ?? `Move "${sourceTitle || 'Untitled'}" to…`}
            aria-label={ariaLabel ?? 'Move destination'}
            value={term}
            onChange={event => {
              setTerm(event.target.value)
              setActive(0)
            }}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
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
        <div
          ref={resultsRef}
          id="wf-move-picker-listbox"
          className="wf-jump-results"
          role="listbox"
          aria-label="Move destinations"
        >
          {filtered.length === 0 ? (
            <div className="wf-jump-empty">No matching destinations.</div>
          ) : (
            filtered.map((dest, index) => (
              <button
                key={dest.id}
                id={`wf-move-picker-opt-${index}`}
                data-option-index={index}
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
  onSetLayoutMode,
  onMove,
  onDelete,
  onClear,
  shortcutsOpen = false,
}: {
  count: number
  onComplete: () => void
  onIndent: () => void
  onOutdent: () => void
  onConvertToCodeBlock: () => void
  onSetLayoutMode?: (mode: LayoutMode) => void
  onMove?: () => void
  onDelete: () => void
  onClear: () => void
  shortcutsOpen?: boolean
}) {
  const mac = useMemo(() => isMacPlatform(), [])
  if (count === 0) return null
  const turnIntoTypes: Array<{ mode: LayoutMode; label: string; testId: string; title: string }> = [
    { mode: 'list', label: 'Bullet', testId: 'multi-select-type-list', title: `Turn into Bullet (${mac ? '⌥⌘0' : 'Alt+Ctrl+0'})` },
    { mode: 'numbered', label: '1. List', testId: 'multi-select-type-numbered', title: `Turn into Numbered (${mac ? '⌥⌘9' : 'Alt+Ctrl+9'})` },
    { mode: 'todo', label: 'To-do', testId: 'multi-select-type-todo', title: `Turn into To-do (${mac ? '⌥⌘8' : 'Alt+Ctrl+8'})` },
    { mode: 'h1', label: 'H1', testId: 'multi-select-type-h1', title: `Turn into H1 (${mac ? '⌥⌘1' : 'Alt+Ctrl+1'})` },
    { mode: 'h2', label: 'H2', testId: 'multi-select-type-h2', title: `Turn into H2 (${mac ? '⌥⌘2' : 'Alt+Ctrl+2'})` },
    { mode: 'h3', label: 'H3', testId: 'multi-select-type-h3', title: `Turn into H3 (${mac ? '⌥⌘3' : 'Alt+Ctrl+3'})` },
    { mode: 'paragraph', label: '¶ Text', testId: 'multi-select-type-paragraph', title: `Turn into Paragraph (${mac ? '⌥⌘4' : 'Alt+Ctrl+4'})` },
    { mode: 'quote', label: 'Quote', testId: 'multi-select-type-quote', title: `Turn into Quote (${mac ? '⌥⌘7' : 'Alt+Ctrl+7'})` },
    { mode: 'code', label: 'Code', testId: 'multi-select-type-code', title: `Turn into Code block (${mac ? '⌥⌘6' : 'Alt+Ctrl+6'})` },
  ]
  return (
    <div
      className={'wf-selection-menu' + (shortcutsOpen ? ' shortcuts-open' : '')}
      data-testid="multi-select-menu"
      role="toolbar"
      aria-label="Selection actions"
    >
      <button type="button" data-testid="multi-select-complete" onClick={onComplete}>
        <Icon name="check" size={14} /> Complete <kbd className="wf-keycap">{mac ? '⌘↵' : 'Ctrl+Enter'}</kbd>
      </button>
      <button type="button" data-testid="multi-select-indent" onClick={onIndent}>
        <Icon name="right" size={14} /> Indent <kbd className="wf-keycap">Tab</kbd>
      </button>
      <button type="button" data-testid="multi-select-outdent" onClick={onOutdent}>
        <Icon name="left" size={14} /> Outdent <kbd className="wf-keycap">{mac ? '⇧Tab' : 'Shift+Tab'}</kbd>
      </button>
      {onMove && (
        <button type="button" data-testid="multi-select-move" onClick={onMove}>
          <Icon name="move" size={14} /> Move to…
        </button>
      )}
      <button type="button" data-testid="multi-select-code-block" onClick={onConvertToCodeBlock}>
        <Icon name="code" size={14} /> Code block <kbd className="wf-keycap">{mac ? '⌥⌘6' : 'Alt+Ctrl+6'}</kbd>
      </button>
      {onSetLayoutMode && (
        <>
          <hr className="wf-menu-divider" />
          <div className="wf-ms-section-label">Turn into</div>
          <div className="wf-ms-type-grid" role="group" aria-label="Turn selected into">
            {turnIntoTypes.map(item => (
              <button
                key={item.mode}
                type="button"
                className="wf-ms-type-btn"
                data-testid={item.testId}
                title={item.title}
                onClick={() => {
                  if (item.mode === 'code') onConvertToCodeBlock()
                  else onSetLayoutMode(item.mode)
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </>
      )}
      <hr className="wf-menu-divider" />
      <button type="button" className="danger" data-testid="multi-select-delete" onClick={onDelete}>
        <Icon name="trash" size={14} /> Delete <kbd className="wf-keycap">{mac ? '⇧⌘⌫' : 'Ctrl+Shift+Bksp'}</kbd>
      </button>
      <div className="wf-selection-footer">
        <span data-testid="multi-select-count">{count} {count === 1 ? 'item' : 'items'}</span>
        <button type="button" className="wf-selection-clear" onClick={onClear}>Clear</button>
      </div>
    </div>
  )
}

export const TAG_COLOR_SWATCHES: ReadonlyArray<{ id: string; label: string; bg: string; fg: string }> = [
  { id: 'red', label: 'Red', bg: '#fbd5d5', fg: '#4b5155' },
  { id: 'orange', label: 'Orange', bg: '#fcd9bd', fg: '#4b5155' },
  { id: 'yellow', label: 'Yellow', bg: '#fce96a', fg: '#4b5155' },
  { id: 'green', label: 'Green', bg: '#bcf0da', fg: '#4b5155' },
  { id: 'teal', label: 'Teal', bg: '#bcf0f0', fg: '#4b5155' },
  { id: 'sky', label: 'Sky', bg: '#bae6fd', fg: '#4b5155' },
  { id: 'blue', label: 'Blue', bg: '#c3ddfd', fg: '#4b5155' },
  { id: 'purple', label: 'Purple', bg: '#dcd7fe', fg: '#4b5155' },
  { id: 'pink', label: 'Pink', bg: '#fbd7fe', fg: '#4b5155' },
  { id: 'gray', label: 'Gray', bg: '#e2e8f0', fg: '#4b5155' },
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
  rect: { left: number; bottom: number; top?: number }
  onSelect: (color: string | null) => void
  onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const { left, top } = useClampedPopoverPosition(menuRef, rect, 364, 84, 1)

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && menuRef.current?.contains(target)) return
      onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [onClose])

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
        <button
          type="button"
          className="wf-tag-color-reset"
          data-testid="tag-color-reset"
          aria-label="Remove color"
          title="Remove color"
          onMouseDown={event => event.preventDefault()}
          onClick={() => onSelect(null)}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <line x1="2.5" y1="13.5" x2="13.5" y2="2.5" stroke="#eb5757" strokeWidth="1.75" strokeLinecap="round" />
          </svg>
        </button>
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
              A
            </button>
          )
        })}
      </div>
    </div>
  )
}
