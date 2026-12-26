import { Fragment, useEffect, useMemo, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Node, NodeId } from '../domain'
import { CrumbChevron, Icon } from '../icons'
import type { LinkQueryState } from './PlainTextEditor'

type Props = {
  query: LinkQueryState
  activeIndex: number
  nodes: Node[]
  defaultParentLabel: string
  breadcrumbsFor?: (nodeId: NodeId) => string[]
  onActive: (index: number) => void
  onChoose: (node: Node) => void
  onCreateInDefault: (title: string) => void
  onCreateInDestination: (title: string) => void
  onClose: () => void
}

function matchRank(title: string, needle: string): number {
  if (!needle) return 0
  if (title === needle) return 0
  if (title.startsWith(needle)) return 1
  if (title.includes(' ' + needle)) return 2
  return 3
}

export function pickerItemCount(candidateCount: number, query: string): number {
  return candidateCount + (query.trim() ? 2 : 0)
}

export function linkCandidates(nodes: readonly Node[], current: string, query: string) {
  const needle = query.trim().toLowerCase()
  return nodes
    .filter(node => node.id !== current)
    .filter(node => !needle || node.text.text.toLowerCase().includes(needle))
    .sort((a, b) => {
      const titleA = (a.text.text || 'Untitled').toLowerCase()
      const titleB = (b.text.text || 'Untitled').toLowerCase()
      const rankDiff = matchRank(titleA, needle) - matchRank(titleB, needle)
      if (rankDiff !== 0) return rankDiff
      return titleA.localeCompare(titleB) || a.id.localeCompare(b.id)
    })
    .slice(0, 30)
}

function renderHighlightedTitle(title: string, query: string): ReactNode {
  const needle = query.trim()
  if (!needle) return title
  const lower = title.toLowerCase()
  const target = needle.toLowerCase()
  const idx = lower.indexOf(target)
  if (idx < 0) return title
  return (
    <>
      {title.slice(0, idx)}
      <b className="picker-match">
        <u>{title.slice(idx, idx + needle.length)}</u>
      </b>
      {title.slice(idx + needle.length)}
    </>
  )
}

export function InternalLinkPicker({
  query,
  activeIndex,
  nodes,
  defaultParentLabel,
  breadcrumbsFor,
  onActive,
  onChoose,
  onCreateInDefault,
  onCreateInDestination,
  onClose,
}: Props) {
  const trimmed = query.query.trim()
  const candidates = useMemo(() => linkCandidates(nodes, query.nodeId, query.query), [nodes, query.nodeId, query.query])
  const totalItems = pickerItemCount(candidates.length, query.query)
  const clampedActive = totalItems > 0 ? Math.min(activeIndex, totalItems - 1) : -1

  useEffect(() => {
    const selected = document.querySelector<HTMLElement>('[data-testid="internal-link-picker"] [aria-selected="true"]')
    selected?.scrollIntoView({ block: 'nearest' })
  }, [clampedActive, candidates.length])

  useEffect(() => {
    function onPointer(event: MouseEvent) {
      const target = event.target
      if (target instanceof Element && target.closest('[data-testid="internal-link-picker"]')) return
      if (target instanceof Element && target.closest('[data-testid="node-content"]')) return
      onClose()
    }
    document.addEventListener('mousedown', onPointer)
    return () => document.removeEventListener('mousedown', onPointer)
  }, [onClose])

  const width = Math.min(480, window.innerWidth - 16)
  const left = Math.max(8, Math.min(query.rect.left, window.innerWidth - width - 8))
  const estimatedHeight = candidates.length > 0 ? Math.min(340, 34 + Math.min(240, candidates.length * 50) + 70) : 138
  const spaceBelow = window.innerHeight - query.rect.bottom - 12
  const spaceAbove = query.rect.top - 12
  const top = spaceBelow < Math.min(280, estimatedHeight) && spaceAbove > spaceBelow
    ? Math.max(8, query.rect.top - Math.min(estimatedHeight, spaceAbove) - 6)
    : Math.max(8, Math.min(query.rect.bottom + 6, Math.max(8, window.innerHeight - estimatedHeight - 8)))

  const createDefaultIndex = candidates.length
  const createInIndex = candidates.length + 1
  const createDefaultSelected = Boolean(trimmed) && clampedActive === createDefaultIndex
  const createInSelected = Boolean(trimmed) && clampedActive === createInIndex

  const picker = (
    <div
      className="internal-link-picker"
      data-testid="internal-link-picker"
      role="listbox"
      aria-label="Link to node"
      style={{ left, top, width }}
    >
      <div className="picker-header">LINK TO</div>
      {candidates.length > 0 && (
        <div className="picker-results">
          {candidates.map((node, index) => {
            const title = node.text.text || 'Untitled'
            const crumbs = breadcrumbsFor ? breadcrumbsFor(node.id) : []
            const selected = index === clampedActive
            return (
              <div
                key={node.id}
                className={'picker-option' + (selected ? ' selected' : '')}
                data-testid="internal-link-option"
                data-node-id={node.id}
                role="option"
                aria-selected={selected}
                onMouseDown={event => event.preventDefault()}
                onMouseEnter={() => onActive(index)}
                onClick={() => onChoose(node)}
              >
                <span className="picker-option-title">{renderHighlightedTitle(title, query.query)}</span>
                {crumbs.length > 0 && (
                  <span className="picker-option-crumbs">
                    {crumbs.map((crumb, crumbIndex) => (
                      <Fragment key={crumbIndex}>
                        {crumbIndex > 0 && <CrumbChevron />}
                        <span>{crumb}</span>
                      </Fragment>
                    ))}
                  </span>
                )}
              </div>
            )
          })}
        </div>
      )}
      {candidates.length === 0 && !trimmed && (
        <div className="picker-empty">Type to search or create a node</div>
      )}
      <div className="picker-footer">
        <div
          className={'picker-create-option' + (createDefaultSelected ? ' selected' : '') + (!trimmed ? ' disabled' : '')}
          data-testid="internal-link-create"
          role="option"
          aria-selected={createDefaultSelected}
          aria-disabled={!trimmed}
          onMouseDown={event => event.preventDefault()}
          onMouseEnter={() => { if (trimmed) onActive(createDefaultIndex) }}
          onClick={() => { if (trimmed) onCreateInDefault(trimmed) }}
        >
          <Icon name="plus" size={14} />
          <span className="picker-create-label">
            New &ldquo;{trimmed}&rdquo; in: <strong>{defaultParentLabel}</strong>
          </span>
        </div>
        <div
          className={'picker-create-option' + (createInSelected ? ' selected' : '') + (!trimmed ? ' disabled' : '')}
          data-testid="internal-link-create-in"
          role="option"
          aria-selected={createInSelected}
          aria-disabled={!trimmed}
          onMouseDown={event => event.preventDefault()}
          onMouseEnter={() => { if (trimmed) onActive(createInIndex) }}
          onClick={() => { if (trimmed) onCreateInDestination(trimmed) }}
        >
          <Icon name="arrowUpRight" size={14} />
          <span className="picker-create-label">
            New &ldquo;{trimmed}&rdquo; in…
          </span>
        </div>
      </div>
    </div>
  )
  return createPortal(picker, document.body)
}
