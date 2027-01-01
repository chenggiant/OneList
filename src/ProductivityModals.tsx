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
import type { LayoutMode, Node, NodeId, Placement, PlacementId, ShortcutItem, StarredItem, TagIndexEntry, Workspace } from './domain'
import { safeHref } from './editor/richText'
import { CrumbChevron, Icon, type Glyph } from './icons'
import { focusFirstFocusable, trapTabKey } from './Modal'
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
      star?: StarredItem
      placementId: PlacementId | null
      query: string
      title: string
      breadcrumbs: string[]
      shortcut?: ShortcutItem
    }
  | {
      key: string
      kind: 'page'
      placementId: PlacementId
      title: string
      breadcrumbs: string[]
      starred: boolean
      shortcut?: ShortcutItem
    }

export function QuickJumpModal({
  workspace,
  nodes,
  starred,
  shortcuts = [],
  onJumpPlacement,
  onOpenStarredSearch,
  onOpenShortcut,
  onSaveShortcut,
  onDeleteShortcut,
  onClose,
}: {
  workspace: Workspace
  nodes: ReadonlyMap<NodeId, Node>
  starred: readonly StarredItem[]
  shortcuts?: readonly ShortcutItem[]
  onJumpPlacement: (placementId: PlacementId) => void
  onOpenStarredSearch: (star: StarredItem) => void
  onOpenShortcut?: (shortcut: ShortcutItem) => void
  onSaveShortcut?: (input: {
    existingId?: string
    code: string
    targetType: 'placement' | 'search'
    placementId: PlacementId | null
    query: string | null
    label: string
  }) => Promise<unknown> | void
  onDeleteShortcut?: (shortcutId: string) => Promise<void> | void
  onClose: () => void
}) {
  const [term, setTerm] = useState('')
  const [active, setActive] = useState(0)
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [codeDraft, setCodeDraft] = useState('')
  const [codeError, setCodeError] = useState('')
  const [savingCode, setSavingCode] = useState(false)
  const modalRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const codeInputRef = useRef<HTMLInputElement>(null)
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

  useLayoutEffect(() => {
    if (editingKey) {
      codeInputRef.current?.focus()
      codeInputRef.current?.select()
    }
  }, [editingKey])

  const candidates = useMemo<JumpCandidate[]>(() => {
    const q = term.trim().toLowerCase()
    const starredPageById = new Map<PlacementId, StarredItem>()
    for (const item of starred) {
      if (item.kind === 'page' && item.placementId) {
        starredPageById.set(item.placementId, item)
      }
    }

    const shortcutByPlacement = new Map<PlacementId, ShortcutItem>()
    const shortcutBySearchKey = new Map<string, ShortcutItem>()
    const searchKey = (pid: PlacementId | null, query: string) => `${pid ?? ''}\u0000${query.trim().toLowerCase()}`
    for (const sc of shortcuts) {
      if (sc.targetType === 'placement' && sc.placementId) {
        shortcutByPlacement.set(sc.placementId, sc)
      } else if (sc.targetType === 'search' && sc.query) {
        shortcutBySearchKey.set(searchKey(sc.placementId, sc.query), sc)
      }
    }

    const searchEntries: Array<Extract<JumpCandidate, { kind: 'search' }>> = []
    const seenSearchKeys = new Set<string>()
    for (const star of starred) {
      if (star.kind !== 'search') continue
      const scopeCrumbs = buildBreadcrumbs(workspace, nodes, star.placementId)
      const title = star.label || star.query
      const sk = searchKey(star.placementId, star.query)
      seenSearchKeys.add(sk)
      searchEntries.push({
        key: `star-search:${star.id}`,
        kind: 'search',
        star,
        placementId: star.placementId,
        query: star.query,
        title,
        breadcrumbs: scopeCrumbs.length ? scopeCrumbs : ['Home'],
        shortcut: shortcutBySearchKey.get(sk),
      })
    }
    for (const sc of shortcuts) {
      if (sc.targetType !== 'search' || !sc.query) continue
      const sk = searchKey(sc.placementId, sc.query)
      if (seenSearchKeys.has(sk)) continue
      seenSearchKeys.add(sk)
      const scopeCrumbs = buildBreadcrumbs(workspace, nodes, sc.placementId)
      searchEntries.push({
        key: `shortcut-search:${sc.id}`,
        kind: 'search',
        placementId: sc.placementId,
        query: sc.query,
        title: sc.label || sc.query,
        breadcrumbs: scopeCrumbs.length ? scopeCrumbs : ['Home'],
        shortcut: sc,
      })
    }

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
            shortcut: shortcutByPlacement.get(pid),
          }
        })
      const starredPidSet = new Set(starredPages.map(p => (p.kind === 'page' ? p.placementId : null)))
      const extraShortcutPages: JumpCandidate[] = []
      for (const sc of shortcuts) {
        if (sc.targetType !== 'placement' || !sc.placementId || starredPidSet.has(sc.placementId)) continue
        const placement = workspace.placements.find(p => p.id === sc.placementId)
        if (!placement) continue
        const node = placement.nodeId ? nodes.get(placement.nodeId) : undefined
        const title = sc.label || (placement.id === workspace.rootPlacementId ? 'Home' : node?.text.text || 'Untitled')
        const crumbs = buildBreadcrumbs(workspace, nodes, placement.parentPlacementId)
        extraShortcutPages.push({
          key: `shortcut-page:${sc.id}`,
          kind: 'page',
          placementId: placement.id,
          title,
          breadcrumbs: crumbs.length ? crumbs : ['Home'],
          starred: false,
          shortcut: sc,
        })
      }
      return [...searchEntries, ...starredPages, ...extraShortcutPages]
    }

    const shortcutRank = (sc: ShortcutItem | undefined): number => {
      if (!sc) return 99
      const code = sc.code.trim().toLowerCase()
      if (!code) return 99
      if (code === q) return -2
      if (code.startsWith(q)) return -1
      return 99
    }

    const matchRank = (text: string): number => {
      const lower = text.toLowerCase()
      if (!lower.includes(q)) return 99
      if (lower === q) return 0
      if (lower.startsWith(q)) return 1
      if (lower.includes(' ' + q)) return 2
      return 3
    }

    const scoredAll: Array<{ candidate: JumpCandidate; shortcutScore: number; starred: boolean; textScore: number }> = []

    for (const entry of searchEntries) {
      const scScore = shortcutRank(entry.shortcut)
      const textScore = Math.min(matchRank(entry.title), matchRank(entry.query))
      if (scScore >= 99 && textScore >= 99) continue
      scoredAll.push({
        candidate: entry,
        shortcutScore: scScore,
        starred: Boolean(entry.star),
        textScore,
      })
    }

    for (const placement of workspace.placements) {
      const star = starredPageById.get(placement.id)
      const sc = shortcutByPlacement.get(placement.id)
      const scScore = shortcutRank(sc)
      if (placement.kind === 'root' || !placement.nodeId) {
        if (!star && !sc) continue
        const label = star?.label || sc?.label || 'Home'
        const textScore = Math.min(matchRank(label), matchRank('Home'))
        if (scScore >= 99 && textScore >= 99) continue
        scoredAll.push({
          candidate: {
            key: `page:${placement.id}`,
            kind: 'page',
            placementId: placement.id,
            title: label,
            breadcrumbs: ['Home'],
            starred: Boolean(star),
            shortcut: sc,
          },
          shortcutScore: scScore,
          starred: Boolean(star),
          textScore,
        })
        continue
      }
      const node = nodes.get(placement.nodeId)
      if (!node) continue
      const rawTitle = node.text.text || 'Untitled'
      const starLabel = star?.label?.trim() || ''
      const textScore = Math.min(matchRank(rawTitle), starLabel ? matchRank(starLabel) : 99)
      if (scScore >= 99 && textScore >= 99) continue
      const crumbs = buildBreadcrumbs(workspace, nodes, placement.parentPlacementId)
      scoredAll.push({
        candidate: {
          key: `page:${placement.id}`,
          kind: 'page',
          placementId: placement.id,
          title: starLabel || rawTitle,
          breadcrumbs: crumbs.length ? crumbs : ['Home'],
          starred: Boolean(star),
          shortcut: sc,
        },
        shortcutScore: scScore,
        starred: Boolean(star),
        textScore,
      })
    }

    scoredAll.sort((a, b) => {
      if (a.shortcutScore !== b.shortcutScore) return a.shortcutScore - b.shortcutScore
      if (a.starred !== b.starred) return Number(b.starred) - Number(a.starred)
      if (a.candidate.kind !== b.candidate.kind) return a.candidate.kind === 'search' ? -1 : 1
      return a.textScore - b.textScore
    })
    return scoredAll.slice(0, 30).map(entry => entry.candidate)
  }, [term, workspace, nodes, starred, shortcuts])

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
    if (candidate.kind === 'search') {
      if (candidate.star) {
        onOpenStarredSearch(candidate.star)
      } else if (candidate.shortcut && onOpenShortcut) {
        onOpenShortcut(candidate.shortcut)
      } else {
        onOpenStarredSearch({
          id: candidate.key,
          kind: 'search',
          placementId: candidate.placementId,
          query: candidate.query,
          label: candidate.title,
          createdAt: '',
        })
      }
      return
    }
    onJumpPlacement(candidate.placementId)
  }

  function startEditShortcut(candidate: JumpCandidate) {
    setEditingKey(candidate.key)
    setCodeDraft(candidate.shortcut?.code ?? '')
    setCodeError('')
  }

  async function submitEditShortcut(candidate: JumpCandidate) {
    if (!onSaveShortcut) return
    const normalized = codeDraft.trim().toLowerCase()
    if (!normalized) {
      setCodeError('Enter a shortcut code')
      return
    }
    if (/\s/.test(normalized)) {
      setCodeError('Shortcut code cannot contain spaces')
      return
    }
    setSavingCode(true)
    setCodeError('')
    try {
      await onSaveShortcut({
        existingId: candidate.shortcut?.id,
        code: normalized,
        targetType: candidate.kind === 'search' ? 'search' : 'placement',
        placementId: candidate.placementId,
        query: candidate.kind === 'search' ? candidate.query : null,
        label: candidate.title,
      })
      setEditingKey(null)
      setCodeDraft('')
      inputRef.current?.focus()
    } catch (err) {
      setCodeError(err instanceof Error ? err.message : 'Unable to save shortcut')
    } finally {
      setSavingCode(false)
    }
  }

  async function removeShortcut(shortcutId: string) {
    if (!onDeleteShortcut) return
    setSavingCode(true)
    setCodeError('')
    try {
      await onDeleteShortcut(shortcutId)
      setEditingKey(null)
      setCodeDraft('')
      inputRef.current?.focus()
    } catch (err) {
      setCodeError(err instanceof Error ? err.message : 'Unable to remove shortcut')
    } finally {
      setSavingCode(false)
    }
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
            if (editingKey) {
              setEditingKey(null)
              setCodeError('')
              inputRef.current?.focus()
              return
            }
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
            candidates.map((candidate, index) => {
              const isEditingThis = editingKey === candidate.key
              return (
                <div
                  key={candidate.key}
                  className={'wf-jump-option-row' + (index === clampedActive ? ' active' : '')}
                  onMouseEnter={() => setActive(index)}
                >
                  <button
                    id={`wf-quick-jump-opt-${index}`}
                    data-option-index={index}
                    type="button"
                    role="option"
                    aria-selected={index === clampedActive}
                    className={'wf-jump-option' + (index === clampedActive ? ' active' : '')}
                    data-testid="quick-jump-option"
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
                      <span className="wf-jump-title-row">
                        <span className="wf-jump-title">{highlightMatch(candidate.title, term)}</span>
                        {candidate.shortcut && !isEditingThis && (
                          <span className="wf-jump-shortcut-badge" data-testid="jumpto-shortcut-badge">
                            {candidate.shortcut.code}
                          </span>
                        )}
                      </span>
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
                  {onSaveShortcut && !isEditingThis && (
                    <button
                      type="button"
                      className="wf-jump-add-shortcut-btn"
                      data-testid="jumpto-add-shortcut"
                      aria-label={candidate.shortcut ? `Edit shortcut for ${candidate.title}` : `Add shortcut for ${candidate.title}`}
                      onClick={event => {
                        event.stopPropagation()
                        startEditShortcut(candidate)
                      }}
                    >
                      {candidate.shortcut ? 'Edit Shortcut' : 'Add Shortcut'}
                    </button>
                  )}
                  {isEditingThis && (
                    <form
                      className="wf-jump-shortcut-form"
                      onSubmit={event => {
                        event.preventDefault()
                        void submitEditShortcut(candidate)
                      }}
                      onClick={event => event.stopPropagation()}
                    >
                      <input
                        ref={codeInputRef}
                        type="text"
                        className="wf-jump-shortcut-input"
                        data-testid="jumpto-shortcut-input"
                        placeholder="code (e.g. wm)"
                        aria-label="Shortcut code"
                        value={codeDraft}
                        disabled={savingCode}
                        onChange={event => {
                          setCodeDraft(event.target.value)
                          if (codeError) setCodeError('')
                        }}
                      />
                      <button
                        type="submit"
                        className="wf-jump-shortcut-save"
                        data-testid="jumpto-shortcut-save"
                        disabled={savingCode}
                      >
                        Save
                      </button>
                      {candidate.shortcut && onDeleteShortcut && (
                        <button
                          type="button"
                          className="wf-jump-shortcut-delete"
                          data-testid="jumpto-shortcut-delete"
                          disabled={savingCode}
                          onClick={() => void removeShortcut(candidate.shortcut!.id)}
                        >
                          Remove
                        </button>
                      )}
                      {codeError && (
                        <span className="wf-jump-shortcut-error" role="alert">
                          {codeError}
                        </span>
                      )}
                    </form>
                  )}
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}

export function ShortcutPromptModal({
  title,
  initialCode = '',
  existingId,
  onSave,
  onDelete,
  onClose,
}: {
  title: string
  initialCode?: string
  existingId?: string
  onSave: (code: string) => Promise<unknown> | void
  onDelete?: (id: string) => Promise<void> | void
  onClose: () => void
}) {
  const [code, setCode] = useState(initialCode)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const modalRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    previousFocus.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null
    inputRef.current?.focus()
    inputRef.current?.select()
    return () => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus()
    }
  }, [])

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    const normalized = code.trim().toLowerCase()
    if (!normalized) {
      setError('Enter a shortcut code')
      return
    }
    if (/\s/.test(normalized)) {
      setError('Shortcut code cannot contain spaces')
      return
    }
    setSaving(true)
    setError('')
    try {
      await onSave(normalized)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save shortcut')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="wf-jump-backdrop"
      data-testid="shortcut-prompt-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={modalRef}
        className="wf-jump-modal wf-shortcut-prompt-modal"
        role="dialog"
        aria-modal="true"
        aria-label={existingId ? 'Edit shortcut' : 'Add shortcut'}
        data-testid="shortcut-prompt-modal"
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
        <div className="wf-mirror-locations-header">
          <div className="wf-mirror-locations-title">
            <Icon name="arrowUpRight" size={15} />
            <span>{existingId ? 'Edit shortcut' : 'Add shortcut'}: {title || 'Untitled'}</span>
          </div>
          <button type="button" className="wf-icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <form className="wf-shortcut-prompt-form" onSubmit={event => void handleSubmit(event)}>
          <input
            ref={inputRef}
            type="text"
            className="wf-settings-input"
            data-testid="shortcut-prompt-input"
            placeholder="Short code (e.g. wm, rd, p1)"
            aria-label="Shortcut code"
            value={code}
            disabled={saving}
            onChange={event => {
              setCode(event.target.value)
              if (error) setError('')
            }}
          />
          {error && <div className="wf-link-popover-error" role="alert">{error}</div>}
          <div className="wf-shortcut-prompt-actions">
            {existingId && onDelete && (
              <button
                type="button"
                className="wf-link-popover-unlink"
                data-testid="shortcut-prompt-delete"
                disabled={saving}
                onClick={async () => {
                  setSaving(true)
                  try {
                    await onDelete(existingId)
                    onClose()
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Unable to delete shortcut')
                  } finally {
                    setSaving(false)
                  }
                }}
              >
                Remove
              </button>
            )}
            <button type="button" onClick={onClose} disabled={saving}>Cancel</button>
            <button type="submit" className="wf-link-popover-apply" data-testid="shortcut-prompt-save" disabled={saving}>
              Save
            </button>
          </div>
        </form>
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
        { label: 'Duplicate bullet', keys: mac ? `${shift}${sep}${mod}${sep}D` : `${alt}${shift}D` },
        { label: 'Move to destination', keys: mac ? `⌃${sep}${mod}${sep}M` : `${alt}Ctrl+M` },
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
        { label: 'Previous / next sibling page', keys: `${mac ? mod : alt}${sep}${shift}${sep}9 / 0` },
        { label: 'Focus previous / next sibling', keys: `${alt}${sep}${mod}${sep}↑ / ↓` },
        { label: 'Jump to Today (Calendar)', keys: mac ? 'Ctrl+T' : 'Alt+T' },
        { label: 'Go to Home', keys: `${mod}${sep}'` },
        { label: 'Toggle sidebar', keys: mac ? 'Ctrl+L' : 'Alt+L' },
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
      title: 'Multi-Pane Workspace',
      items: [
        { label: 'Open new pane', keys: mac ? 'Ctrl+R' : 'Alt+R' },
        { label: 'Focus / open pane 1–8', keys: mac ? 'Ctrl+1–8' : 'Alt+1–8' },
        { label: 'Open focused item in pane 1–8', keys: mac ? 'Ctrl+⇧+1–8' : 'Alt+Shift+1–8' },
        { label: 'Open bullet in new pane', keys: `${shift}${alt}Click •` },
        { label: 'Close active pane', keys: mac ? `Ctrl+${mod}${sep}W` : 'Alt+Ctrl+W' },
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

export function ShortcutsDrawer({
  onClose,
  fallbackFocus,
}: {
  onClose: () => void
  fallbackFocus?: () => HTMLElement | null
}) {
  const drawerRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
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
      else fallbackFocus?.()?.focus()
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if (event.key === 'Tab') {
        trapTabKey(event, drawerRef.current)
        return
      }
      if (bodyRef.current && drawerRef.current?.contains(document.activeElement)) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          bodyRef.current.scrollBy({ top: 48 })
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          bodyRef.current.scrollBy({ top: -48 })
        } else if (event.key === 'PageDown') {
          event.preventDefault()
          bodyRef.current.scrollBy({ top: 240 })
        } else if (event.key === 'PageUp') {
          event.preventDefault()
          bodyRef.current.scrollBy({ top: -240 })
        }
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  return (
    <aside
      ref={drawerRef}
      className="wf-shortcuts-drawer"
      data-testid="shortcuts-drawer"
      role="dialog"
      aria-modal="true"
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
      <div ref={bodyRef} className="wf-shortcuts-body">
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
  | 'moveToday'
  | 'moveTomorrow'
  | 'moveNextWeek'
  | 'moveDate'
  | 'duplicate'
  | 'template'
  | 'shortcut'
  | 'sort'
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
  | 'tags'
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
      id: 'moveToday',
      label: 'Move to today',
      keywords: ['move to today', 'today', 'calendar', 'schedule'],
      icon: 'calendarDay',
      testId: 'slash-move-today',
    },
    {
      id: 'moveTomorrow',
      label: 'Move to tomorrow',
      keywords: ['move to tomorrow', 'tomorrow', 'calendar', 'schedule'],
      icon: 'moon',
      testId: 'slash-move-tomorrow',
    },
    {
      id: 'moveNextWeek',
      label: 'Move to next week',
      keywords: ['move to next week', 'next week', 'calendar', 'schedule'],
      icon: 'calendar',
      testId: 'slash-move-next-week',
    },
    {
      id: 'moveDate',
      label: 'Move to date…',
      keywords: ['move to date', 'reschedule', 'calendar', 'schedule'],
      icon: 'calendar',
      testId: 'slash-move-date',
    },
    {
      id: 'duplicate',
      label: 'Duplicate',
      keywords: ['duplicate', 'clone', 'copy'],
      icon: 'copy',
      testId: 'slash-duplicate',
    },
    {
      id: 'template',
      label: 'Add from template',
      keywords: ['template', 'add from template', 'templates', 'insert template'],
      icon: 'layers',
      testId: 'slash-template',
    },
    {
      id: 'shortcut',
      label: 'Add shortcut',
      keywords: ['shortcut', 'jumpto', 'alias', 'quick'],
      icon: 'arrowUpRight',
      testId: 'slash-shortcut',
    },
    {
      id: 'sort',
      label: 'Sort children A→Z',
      keywords: ['sort', 'order', 'alphabetical', 'az', 'za'],
      icon: 'sliders',
      testId: 'slash-sort',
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
      keywords: ['mirror', 'sync'],
      icon: 'copy',
      testId: 'slash-mirror',
    },
    {
      id: 'tags',
      label: 'Manage tags',
      keywords: ['tags', 'tag', 'mentions', 'rename tag', 'tag manager'],
      icon: 'sliders',
      testId: 'slash-tags',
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
  onChooseWithPosition,
  onClose,
  fallbackFocus,
}: {
  sourceTitle: string
  destinations: ReadonlyArray<{ id: PlacementId; label: string }>
  placeholder?: string
  ariaLabel?: string
  onChoose: (destinationId: PlacementId) => void
  onChooseWithPosition?: (destId: PlacementId, position: 'top' | 'bottom') => void
  onClose: () => void
  fallbackFocus?: () => HTMLElement | null
}) {
  const [term, setTerm] = useState('')
  const [active, setActive] = useState(0)
  const [position, setPosition] = useState<'top' | 'bottom'>('bottom')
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
      else fallbackFocus?.()?.focus()
    }
  }, [])

  const filtered = useMemo(() => {
    const q = term.trim().toLowerCase()
    if (!q) return destinations.slice(0, 50)
    const tokens = q.split(/\s+/).filter(Boolean)
    const scored: Array<{ dest: { id: PlacementId; label: string }; score: number }> = []
    for (const dest of destinations) {
      const lower = dest.label.toLowerCase()
      if (!tokens.every(tok => lower.includes(tok))) continue
      const leaf = (lower.split('/').at(-1) ?? lower).trim()
      let score = 3
      if (leaf === q) score = 0
      else if (leaf.startsWith(q) || tokens.every(tok => leaf.includes(tok))) score = 1
      else if (lower.startsWith(q)) score = 2
      scored.push({ dest, score })
    }
    scored.sort((a, b) => a.score - b.score)
    return scored.slice(0, 50).map(entry => entry.dest)
  }, [term, destinations])

  const clampedActive = filtered.length ? Math.min(active, filtered.length - 1) : 0

  useEffect(() => {
    const activeOption = resultsRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${clampedActive}"]`,
    )
    activeOption?.scrollIntoView({ block: 'nearest' })
  }, [clampedActive, filtered.length])

  function pickDestination(destId: PlacementId, overridePos?: 'top' | 'bottom') {
    const effectivePos = overridePos ?? position
    if (onChooseWithPosition) onChooseWithPosition(destId, effectivePos)
    else onChoose(destId)
  }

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
                if (pick) {
                  const pos = event.shiftKey ? (position === 'bottom' ? 'top' : 'bottom') : position
                  pickDestination(pick.id, pos)
                }
              }
            }}
          />
          {onChooseWithPosition && (
            <div className="wf-move-position-toggle" role="group" aria-label="Insert position">
              <button
                type="button"
                className={'wf-move-pos-btn' + (position === 'top' ? ' active' : '')}
                data-testid="move-position-top"
                aria-pressed={position === 'top'}
                title="Insert at top of destination"
                onClick={() => setPosition('top')}
              >
                Top
              </button>
              <button
                type="button"
                className={'wf-move-pos-btn' + (position === 'bottom' ? ' active' : '')}
                data-testid="move-position-bottom"
                aria-pressed={position === 'bottom'}
                title="Insert at bottom of destination"
                onClick={() => setPosition('bottom')}
              >
                Bottom
              </button>
            </div>
          )}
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
                onClick={() => pickDestination(dest.id)}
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
  onToggleBold,
  onMove,
  onMoveToday,
  onMoveTomorrow,
  onMoveNextWeek,
  onMoveDate,
  onDuplicate,
  onMirror,
  onExpandAll,
  onCollapseAll,
  onExport,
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
  onToggleBold?: () => void
  onMove?: () => void
  onMoveToday?: () => void
  onMoveTomorrow?: () => void
  onMoveNextWeek?: () => void
  onMoveDate?: (rect: { left: number; bottom: number }) => void
  onDuplicate?: () => void
  onMirror?: () => void
  onExpandAll?: () => void
  onCollapseAll?: () => void
  onExport?: () => void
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
      {onToggleBold && (
        <button type="button" data-testid="multi-select-bold" onClick={onToggleBold}>
          <Icon name="edit" size={14} /> Bold <kbd className="wf-keycap">{mac ? '⌘B' : 'Ctrl+B'}</kbd>
        </button>
      )}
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
      {(onMoveToday || onMoveTomorrow || onMoveNextWeek || onMoveDate) && (
        <div className="wf-rm-schedule-row wf-ms-schedule-row" role="group" aria-label="Move selected to calendar date">
          {onMoveToday && (
            <button type="button" className="wf-rm-sched-btn" data-testid="multi-select-move-today" title="Move to today" onClick={onMoveToday}>
              Today
            </button>
          )}
          {onMoveTomorrow && (
            <button type="button" className="wf-rm-sched-btn" data-testid="multi-select-move-tomorrow" title="Move to tomorrow" onClick={onMoveTomorrow}>
              Tmrw
            </button>
          )}
          {onMoveNextWeek && (
            <button type="button" className="wf-rm-sched-btn" data-testid="multi-select-move-next-week" title="Move to next week" onClick={onMoveNextWeek}>
              Next wk
            </button>
          )}
          {onMoveDate && (
            <button
              type="button"
              className="wf-rm-sched-btn"
              data-testid="multi-select-move-date"
              title="Move to date…"
              onClick={event => {
                const rect = event.currentTarget.getBoundingClientRect()
                onMoveDate({ left: rect.left, bottom: rect.bottom })
              }}
            >
              Date…
            </button>
          )}
        </div>
      )}
      {onDuplicate && (
        <button type="button" data-testid="multi-select-duplicate" onClick={onDuplicate}>
          <Icon name="copy" size={14} /> Duplicate <kbd className="wf-keycap">{mac ? '⇧⌘D' : 'Alt+Shift+D'}</kbd>
        </button>
      )}
      {onMirror && (
        <button type="button" data-testid="multi-select-mirror" onClick={onMirror}>
          <Icon name="mirror" size={14} /> Mirror
        </button>
      )}
      {onExpandAll && (
        <button type="button" data-testid="multi-select-expand-all" onClick={onExpandAll}>
          <Icon name="expandFull" size={14} /> Expand all
        </button>
      )}
      {onCollapseAll && (
        <button type="button" data-testid="multi-select-collapse-all" onClick={onCollapseAll}>
          <Icon name="layers" size={14} /> Collapse all
        </button>
      )}
      {onExport && (
        <button type="button" data-testid="multi-select-export" onClick={onExport}>
          <Icon name="download" size={14} /> Export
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

export type TemplateOption = {
  nodeId: NodeId
  title: string
  rawTitle?: string
  breadcrumbs?: string[]
}

export function TemplatePickerModal({
  templates,
  onChoose,
  onClose,
}: {
  templates: ReadonlyArray<TemplateOption>
  onChoose: (templateNodeId: NodeId) => void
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
    if (!q) return templates
    const tokens = q.split(/\s+/).filter(Boolean)
    return templates.filter((tpl) => {
      const haystack = `${tpl.title} ${tpl.rawTitle ?? ''} ${(tpl.breadcrumbs ?? []).join(' ')}`.toLowerCase()
      return tokens.every(tok => haystack.includes(tok))
    })
  }, [term, templates])

  const clampedActive = filtered.length ? Math.min(active, filtered.length - 1) : 0

  useEffect(() => {
    const activeOption = resultsRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${clampedActive}"]`,
    )
    activeOption?.scrollIntoView({ block: 'nearest' })
  }, [clampedActive, filtered.length])

  return (
    <div
      className="wf-jump-backdrop"
      data-testid="template-picker-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={modalRef}
        className="wf-jump-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Search for templates"
        data-testid="template-picker"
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
        <div className="wf-flyout-header wf-modal-kicker">SEARCH FOR TEMPLATES</div>
        <div className="wf-jump-input-wrap">
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={true}
            aria-controls="wf-template-picker-listbox"
            aria-autocomplete="list"
            className="wf-jump-input"
            data-testid="template-picker-input"
            placeholder="Find template..."
            aria-label="Find template"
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
                if (pick) onChoose(pick.nodeId)
              }
            }}
          />
          <button
            type="button"
            className="wf-icon-btn"
            aria-label="Close template picker"
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        <div
          ref={resultsRef}
          id="wf-template-picker-listbox"
          className="wf-jump-results"
          role="listbox"
          aria-label="Templates"
        >
          {filtered.length === 0 ? (
            <div className="wf-jump-empty">
              {templates.length === 0
                ? 'No templates found — add #template to any bullet.'
                : 'No matching templates.'}
            </div>
          ) : (
            filtered.map((tpl, index) => (
              <button
                key={tpl.nodeId}
                data-option-index={index}
                type="button"
                role="option"
                aria-selected={index === clampedActive}
                className={'wf-jump-option' + (index === clampedActive ? ' active' : '')}
                data-testid="template-picker-option"
                data-node-id={tpl.nodeId}
                onMouseEnter={() => setActive(index)}
                onClick={() => onChoose(tpl.nodeId)}
              >
                <span className="wf-jump-icon">
                  <Icon name="layers" size={14} />
                </span>
                <span className="wf-jump-body">
                  <span className="wf-jump-title">
                    {highlightMatch(tpl.title || 'Untitled', term)}
                    <span className="wf-template-tag-pill">#template</span>
                  </span>
                  {tpl.breadcrumbs && tpl.breadcrumbs.length > 0 && (
                    <span className="wf-jump-crumbs">
                      {tpl.breadcrumbs.map((crumb, crumbIndex) => (
                        <Fragment key={crumbIndex}>
                          {crumbIndex > 0 && <CrumbChevron />}
                          <span>{crumb}</span>
                        </Fragment>
                      ))}
                    </span>
                  )}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

export type MirrorLocationItem = {
  placementId: PlacementId
  breadcrumbs: string[]
  isCurrent?: boolean
  isSource?: boolean
}

export function MirrorLocationsModal({
  title,
  locations,
  onJump,
  onDeleteAll,
  onClose,
}: {
  title: string
  locations: ReadonlyArray<MirrorLocationItem>
  onJump: (placementId: PlacementId) => void
  onDeleteAll: () => void
  onClose: () => void
}) {
  const [active, setActive] = useState(0)
  const modalRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    previousFocus.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null
    const firstOption = modalRef.current?.querySelector<HTMLButtonElement>('[data-testid="mirror-location-item"]')
    ;(firstOption ?? closeRef.current)?.focus()
    return () => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus()
    }
  }, [])

  const displayTitle = title.trim() || 'Untitled'
  const truncatedTitle = displayTitle.length > 48 ? `${displayTitle.slice(0, 47)}…` : displayTitle
  const clampedActive = locations.length ? Math.min(active, locations.length - 1) : 0

  return (
    <div
      className="wf-jump-backdrop"
      data-testid="mirror-locations-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={modalRef}
        className="wf-jump-modal wf-mirror-locations-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Mirror locations"
        data-testid="mirror-locations-modal"
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onClose()
            return
          }
          if (event.key === 'ArrowDown' && locations.length) {
            event.preventDefault()
            setActive((clampedActive + 1) % locations.length)
            return
          }
          if (event.key === 'ArrowUp' && locations.length) {
            event.preventDefault()
            setActive((clampedActive - 1 + locations.length) % locations.length)
            return
          }
          trapTabKey(event, modalRef.current)
        }}
      >
        <div className="wf-mirror-locations-header">
          <div className="wf-mirror-locations-title">
            <Icon name="mirror" size={15} />
            <span>
              &ldquo;{truncatedTitle}&rdquo; has {locations.length} {locations.length === 1 ? 'mirror' : 'mirrors'}.
            </span>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="wf-icon-btn"
            data-testid="mirror-locations-close"
            aria-label="Close mirror locations"
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="wf-jump-results" role="list" aria-label="Mirror occurrences">
          {locations.map((loc, index) => {
            const crumbs = loc.breadcrumbs.length ? loc.breadcrumbs : ['Home']
            const isSource = loc.isSource ?? index === 0
            return (
              <button
                key={loc.placementId}
                type="button"
                role="listitem"
                className={'wf-jump-option wf-mirror-loc-row' + (index === clampedActive ? ' active' : '')}
                data-testid="mirror-location-item"
                data-placement-id={loc.placementId}
                onMouseEnter={() => setActive(index)}
                onClick={() => onJump(loc.placementId)}
              >
                <span className="wf-mirror-loc-num">{index + 1}.</span>
                <span className="wf-mirror-loc-crumbs">
                  {crumbs.map((crumb, crumbIndex) => (
                    <Fragment key={crumbIndex}>
                      {crumbIndex > 0 && <CrumbChevron />}
                      <span>{crumb}</span>
                    </Fragment>
                  ))}
                </span>
                {isSource && (
                  <span className="wf-mirror-source-badge" data-testid="mirror-source-badge">
                    source
                  </span>
                )}
              </button>
            )
          })}
        </div>
        <div className="wf-mirror-locations-footer">
          <button
            type="button"
            className="wf-mirror-delete-all-btn"
            data-testid="mirror-locations-delete-all"
            onClick={onDeleteAll}
          >
            <Icon name="trash" size={14} />
            <span>Delete all</span>
          </button>
        </div>
      </div>
    </div>
  )
}

export function LinkPopover({
  text,
  href,
  rect,
  onApply,
  onUnlink,
  onClose,
  fallbackFocus,
}: {
  text: string
  href: string
  rect: { left: number; bottom: number; top?: number }
  onApply: (nextText: string, nextHref: string) => void
  onUnlink: () => void
  onClose: () => void
  fallbackFocus?: () => HTMLElement | null
}) {
  const [labelValue, setLabelValue] = useState(text)
  const [hrefValue, setHrefValue] = useState(href)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const popoverRef = useRef<HTMLDivElement>(null)
  const textInputRef = useRef<HTMLInputElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const { left, top } = useClampedPopoverPosition(popoverRef, rect, 320, 210, 1)

  useLayoutEffect(() => {
    previousFocus.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null
    textInputRef.current?.focus()
    textInputRef.current?.select()
    return () => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus()
      else fallbackFocus?.()?.focus()
    }
  }, [])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && popoverRef.current?.contains(target)) return
      onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if (event.key === 'Tab') {
        trapTabKey(event, popoverRef.current)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [onClose])

  const openHref = safeHref(hrefValue) ?? safeHref(href) ?? undefined

  function handleCopyUrl() {
    const urlToCopy = hrefValue.trim() || href
    if (!urlToCopy) return
    const mark = () => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    }
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(urlToCopy).then(mark).catch(() => {})
    }
  }

  return (
    <div
      ref={popoverRef}
      className="wf-link-popover"
      data-testid="link-popover"
      role="dialog"
      aria-label="Edit link"
      style={{ left: `${left}px`, top: `${top}px` }}
    >
      <form
        className="wf-link-popover-form"
        onSubmit={event => {
          event.preventDefault()
          const validated = safeHref(hrefValue)
          if (!validated) {
            setError('Enter a valid http(s) or mailto URL.')
            return
          }
          setError('')
          onApply(labelValue.trim() || validated, validated)
        }}
      >
        <label className="wf-link-popover-field">
          <span>Text</span>
          <input
            ref={textInputRef}
            type="text"
            className="wf-link-popover-input"
            data-testid="link-popover-text"
            aria-label="Link text"
            value={labelValue}
            onChange={event => setLabelValue(event.target.value)}
          />
        </label>
        <label className="wf-link-popover-field">
          <span>Link</span>
          <input
            type="text"
            className="wf-link-popover-input"
            data-testid="link-popover-href"
            aria-label="Link URL"
            value={hrefValue}
            onChange={event => {
              setHrefValue(event.target.value)
              if (error) setError('')
            }}
          />
        </label>
        {error && <div className="wf-link-popover-error" role="alert">{error}</div>}
        <div className="wf-link-popover-actions">
          <div className="wf-link-popover-utils">
            {openHref && (
              <a
                href={openHref}
                target="_blank"
                rel="noopener noreferrer"
                className="wf-link-popover-util-btn"
                data-testid="link-popover-open"
              >
                <Icon name="external" size={13} /> Open
              </a>
            )}
            <button
              type="button"
              className="wf-link-popover-util-btn"
              data-testid="link-popover-copy"
              onClick={handleCopyUrl}
            >
              <Icon name="copy" size={13} /> {copied ? 'Copied' : 'Copy URL'}
            </button>
          </div>
          <div className="wf-link-popover-submit">
            <button
              type="button"
              className="wf-link-popover-unlink"
              data-testid="link-popover-unlink"
              onClick={onUnlink}
            >
              Unlink
            </button>
            <button
              type="submit"
              className="wf-link-popover-apply"
              data-testid="link-popover-apply"
            >
              Apply
            </button>
          </div>
        </div>
      </form>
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
  fallbackFocus,
}: {
  tag: string
  currentColor: string | null
  rect: { left: number; bottom: number; top?: number }
  onSelect: (color: string | null) => void
  onClose: () => void
  fallbackFocus?: () => HTMLElement | null
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const { left, top } = useClampedPopoverPosition(menuRef, rect, 364, 84, 1)

  useLayoutEffect(() => {
    previousFocus.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null
    focusFirstFocusable(menuRef.current)
    return () => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus()
      else fallbackFocus?.()?.focus()
    }
  }, [])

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
        return
      }
      if (event.key === 'Tab') {
        trapTabKey(event, menuRef.current)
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

export function TagManagerModal({
  tags,
  onRenameTag,
  onSelectColor,
  onFilterTag,
  onClose,
  fallbackFocus,
}: {
  tags: readonly TagIndexEntry[]
  onRenameTag: (fromTag: string, toTag: string) => Promise<void> | void
  onSelectColor: (tag: string, color: string | null) => Promise<void> | void
  onFilterTag: (tag: string) => void
  onClose: () => void
  fallbackFocus?: () => HTMLElement | null
}) {
  const [filter, setFilter] = useState('')
  const [editingTag, setEditingTag] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameError, setRenameError] = useState('')
  const [colorPickerTag, setColorPickerTag] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const modalRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    previousFocus.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null
    searchRef.current?.focus()
    return () => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus()
      else fallbackFocus?.()?.focus()
    }
  }, [])

  useLayoutEffect(() => {
    if (editingTag) {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    }
  }, [editingTag])

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return tags
    return tags.filter(entry => entry.tag.toLowerCase().includes(q))
  }, [tags, filter])

  async function submitRename(fromTag: string) {
    const sigil = fromTag[0] === '@' ? '@' : '#'
    let next = renameDraft.trim()
    if (!next) {
      setRenameError('Enter a tag name')
      return
    }
    if (!next.startsWith('#') && !next.startsWith('@')) {
      next = sigil + next
    }
    if (/\s/.test(next) || next.length < 2) {
      setRenameError('Tags cannot contain spaces')
      return
    }
    if (next.toLowerCase() === fromTag.toLowerCase()) {
      setEditingTag(null)
      setRenameError('')
      return
    }
    setBusy(true)
    setRenameError('')
    try {
      await onRenameTag(fromTag, next)
      setEditingTag(null)
      setRenameDraft('')
    } catch (caught) {
      setRenameError(caught instanceof Error ? caught.message : 'Unable to rename tag')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="wf-jump-backdrop"
      data-testid="tag-manager-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={modalRef}
        className="wf-jump-modal wf-tag-manager-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Manage tags"
        data-testid="tag-manager-modal"
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (editingTag) {
              setEditingTag(null)
              setRenameError('')
              return
            }
            onClose()
            return
          }
          trapTabKey(event, modalRef.current)
        }}
      >
        <div className="wf-mirror-locations-header">
          <div className="wf-mirror-locations-title">
            <Icon name="sliders" size={15} />
            <span>Tags &amp; Mentions ({tags.length})</span>
          </div>
          <button
            type="button"
            className="wf-icon-btn"
            data-testid="tag-manager-close"
            aria-label="Close tag manager"
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="wf-jump-input-wrap">
          <input
            ref={searchRef}
            type="text"
            className="wf-jump-input"
            data-testid="tag-manager-search"
            placeholder="Filter #tags and @mentions..."
            aria-label="Filter tags"
            value={filter}
            onChange={event => setFilter(event.target.value)}
          />
        </div>
        <div className="wf-jump-results wf-tag-manager-list" role="list" aria-label="Tag list">
          {filtered.length === 0 ? (
            <div className="wf-jump-empty">
              {tags.length === 0 ? 'No #tags or @mentions found in workspace.' : 'No matching tags.'}
            </div>
          ) : (
            filtered.map(entry => {
              const isEditing = editingTag === entry.tag
              const showSwatches = colorPickerTag === entry.tag
              const swatchMeta = entry.color
                ? TAG_COLOR_SWATCHES.find(s => s.id === entry.color)
                : undefined
              return (
                <div
                  key={entry.tag}
                  className="wf-tag-manager-row"
                  role="listitem"
                  data-testid="tag-manager-row"
                  data-tag={entry.tag}
                >
                  <div className="wf-tag-manager-row-main">
                    {isEditing ? (
                      <form
                        className="wf-tag-rename-form"
                        onSubmit={event => {
                          event.preventDefault()
                          void submitRename(entry.tag)
                        }}
                      >
                        <input
                          ref={renameInputRef}
                          type="text"
                          className="wf-jump-shortcut-input"
                          data-testid="tag-rename-input"
                          aria-label={`Rename ${entry.tag}`}
                          value={renameDraft}
                          disabled={busy}
                          onChange={event => {
                            setRenameDraft(event.target.value)
                            if (renameError) setRenameError('')
                          }}
                        />
                        <button
                          type="submit"
                          className="wf-jump-shortcut-save"
                          data-testid="tag-rename-save"
                          disabled={busy}
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          className="wf-jump-shortcut-delete"
                          disabled={busy}
                          onClick={() => {
                            setEditingTag(null)
                            setRenameError('')
                          }}
                        >
                          Cancel
                        </button>
                        {renameError && <span className="wf-jump-shortcut-error" role="alert">{renameError}</span>}
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          className={'wf-tag-manager-pill' + (entry.color ? ` tag-colored tag-color-${entry.color}` : '')}
                          data-testid="tag-manager-filter-btn"
                          style={swatchMeta ? { backgroundColor: swatchMeta.bg, color: swatchMeta.fg } : undefined}
                          onClick={() => {
                            onFilterTag(entry.tag)
                            onClose()
                          }}
                        >
                          {entry.tag}
                        </button>
                        <span className="wf-tag-manager-count" data-testid="tag-manager-count">
                          {entry.count}
                        </span>
                        <div className="wf-tag-manager-actions">
                          <button
                            type="button"
                            className="wf-tag-manager-action-btn"
                            data-testid="tag-color-toggle"
                            aria-label={`Colorize ${entry.tag}`}
                            aria-expanded={showSwatches}
                            onClick={() => setColorPickerTag(prev => prev === entry.tag ? null : entry.tag)}
                          >
                            Color
                          </button>
                          <button
                            type="button"
                            className="wf-tag-manager-action-btn"
                            data-testid="tag-rename-button"
                            aria-label={`Rename ${entry.tag}`}
                            onClick={() => {
                              setEditingTag(entry.tag)
                              setRenameDraft(entry.tag)
                              setRenameError('')
                            }}
                          >
                            Rename
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                  {showSwatches && (
                    <div className="wf-tag-color-grid wf-tag-manager-swatches" data-testid="tag-manager-swatches">
                      <button
                        type="button"
                        className="wf-tag-color-reset"
                        aria-label="Remove color"
                        title="Remove color"
                        onClick={() => void onSelectColor(entry.tag, null)}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                          <line x1="2.5" y1="13.5" x2="13.5" y2="2.5" stroke="#eb5757" strokeWidth="1.75" strokeLinecap="round" />
                        </svg>
                      </button>
                      {TAG_COLOR_SWATCHES.map(swatch => {
                        const active = entry.color === swatch.id
                        return (
                          <button
                            key={swatch.id}
                            type="button"
                            className={'wf-tag-swatch' + (active ? ' active' : '')}
                            data-testid={`tag-manager-swatch-${swatch.id}`}
                            aria-label={swatch.label}
                            aria-pressed={active}
                            style={{ backgroundColor: swatch.bg, color: swatch.fg }}
                            onClick={() => void onSelectColor(entry.tag, active ? null : swatch.id)}
                          >
                            A
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
