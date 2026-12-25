import { useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import type { Node, NodeId } from '../domain'
import type { LinkQueryState } from './PlainTextEditor'

type Props = {
  query: LinkQueryState
  activeIndex: number
  nodes: Node[]
  breadcrumbsFor?: (nodeId: NodeId) => string[]
  onActive: (index: number) => void
  onChoose: (node: Node) => void
  onClose: () => void
}

function matchRank(title: string, needle: string): number {
  if (!needle) return 0
  if (title === needle) return 0
  if (title.startsWith(needle)) return 1
  if (title.includes(' ' + needle)) return 2
  return 3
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

export function InternalLinkPicker({ query, activeIndex, nodes, breadcrumbsFor, onActive, onChoose, onClose }: Props) {
  const candidates = useMemo(() => linkCandidates(nodes, query.nodeId, query.query), [nodes, query.nodeId, query.query])

  useEffect(() => {
    const node = document.querySelector<HTMLElement>('[data-testid="internal-link-option"][aria-selected="true"]')
    node?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, candidates.length])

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

  const width = 280
  const left = Math.max(8, Math.min(query.rect.left, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(query.rect.bottom + 4, Math.max(8, window.innerHeight - 240)))

  const picker = (
    <div
      className="internal-link-picker"
      data-testid="internal-link-picker"
      role="listbox"
      aria-label="Link to node"
      style={{ left, top, width }}
    >
      {candidates.length === 0 && <div className="picker-empty">No matching nodes</div>}
      {candidates.map((node, index) => {
        const title = node.text.text || 'Untitled'
        const crumbs = breadcrumbsFor ? breadcrumbsFor(node.id) : []
        const selected = index === Math.min(activeIndex, candidates.length - 1)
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
            <span className="picker-option-title">{title}</span>
            {crumbs.length > 0 && (
              <span className="picker-option-crumbs">{crumbs.join(' › ')}</span>
            )}
          </div>
        )
      })}
    </div>
  )
  return createPortal(picker, document.body)
}
