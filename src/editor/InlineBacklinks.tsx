import { Fragment, useMemo, useState } from 'react'
import type { BacklinkEntry, Node, NodeId, Placement, PlacementId, RichText, Workspace } from '../domain'
import { BulletMark, CrumbChevron, ExpandTriangle } from '../icons'
import { renderInlineRichText } from './RichPreview'

export type ResolvedBacklink = {
  key: string
  sourceNodeId: NodeId
  sourcePlacementId: PlacementId | null
  title: string
  doc: RichText
  displayText: string
  breadcrumbs: Array<{ placementId: PlacementId; label: string }>
}

export function resolveBacklinks(
  entries: readonly BacklinkEntry[],
  workspace: Workspace,
  nodes: ReadonlyMap<NodeId, Node>,
  placementsById?: ReadonlyMap<PlacementId, Placement>,
  placementByNode?: ReadonlyMap<NodeId, PlacementId>,
): ResolvedBacklink[] {
  let byId = placementsById
  let byNode: ReadonlyMap<NodeId, Placement> | undefined
  if (!byId || !placementByNode) {
    const builtById = new Map<PlacementId, Placement>()
    const builtByNode = new Map<NodeId, Placement>()
    for (const placement of workspace.placements) {
      builtById.set(placement.id, placement)
      if (placement.nodeId && placement.kind !== 'root' && !builtByNode.has(placement.nodeId)) {
        builtByNode.set(placement.nodeId, placement)
      }
    }
    byId = byId ?? builtById
    byNode = builtByNode
  }
  const seen = new Set<string>()
  const resolved: ResolvedBacklink[] = []
  for (const entry of entries) {
    const key = `${entry.source_node_id}:${entry.start_offset}`
    if (seen.has(key)) continue
    seen.add(key)
    const sourceNode = nodes.get(entry.source_node_id)
    const sourcePlacementId = placementByNode?.get(entry.source_node_id) ?? byNode?.get(entry.source_node_id)?.id ?? null
    const sourcePlacement = sourcePlacementId ? (byId.get(sourcePlacementId) ?? null) : null
    const ancestorIds: PlacementId[] = []
    if (sourcePlacement?.parentPlacementId && sourcePlacement.parentPlacementId !== workspace.rootPlacementId) {
      let cursor: PlacementId | null = sourcePlacement.parentPlacementId
      const visited = new Set<PlacementId>()
      while (cursor && cursor !== workspace.rootPlacementId && !visited.has(cursor)) {
        visited.add(cursor)
        ancestorIds.push(cursor)
        cursor = byId.get(cursor)?.parentPlacementId ?? null
      }
      ancestorIds.reverse()
    }
    const breadcrumbs = ancestorIds.map(id => {
      const ancestor = byId.get(id)
      const ancestorNode = ancestor?.nodeId ? nodes.get(ancestor.nodeId) : undefined
      return { placementId: id, label: ancestorNode?.text.text || 'Untitled' }
    })
    resolved.push({
      key,
      sourceNodeId: entry.source_node_id,
      sourcePlacementId: sourcePlacement?.id ?? null,
      title: sourceNode?.text.text || 'Untitled',
      doc: sourceNode?.text ?? { text: 'Untitled', marks: [] },
      displayText: entry.display_text,
      breadcrumbs,
    })
  }
  return resolved
}

export function InlineBacklinks({
  entries,
  workspace,
  nodes,
  placementsById,
  placementByNode,
  depth,
  defaultOpen = false,
  testId = 'inline-backlinks',
  onOpenSource,
  onZoom,
}: {
  entries: readonly BacklinkEntry[]
  workspace: Workspace
  nodes: ReadonlyMap<NodeId, Node>
  placementsById?: ReadonlyMap<PlacementId, Placement>
  placementByNode?: ReadonlyMap<NodeId, PlacementId>
  depth: number
  defaultOpen?: boolean
  testId?: string
  onOpenSource: (nodeId: NodeId) => void
  onZoom: (placementId: PlacementId) => void
}) {
  const [open, setOpen] = useState(defaultOpen)
  const items = useMemo(
    () => resolveBacklinks(entries, workspace, nodes, placementsById, placementByNode),
    [entries, workspace, nodes, placementsById, placementByNode],
  )
  if (!items.length) return null

  const countLabel = `${items.length} ${items.length === 1 ? 'Backlink' : 'Backlinks'}`
  const headerIndent = depth > 0 ? `calc(var(--wf-indent, 36px) * ${depth})` : undefined
  const listIndent = depth > 0 ? `calc(var(--wf-indent, 36px) * ${depth} + 9px)` : '9px'

  return (
    <section
      className="wf-inline-backlinks"
      data-testid={testId}
      data-open={open}
      aria-label="Backlinks"
    >
      {depth > 0 && Array.from({ length: depth }, (_, level) => (
        <span key={level} className="guide" aria-hidden="true" style={{ left: `calc(var(--wf-indent, 36px) * ${level} + 10px)` }} />
      ))}
      <div className="wf-backlinks-header" style={headerIndent ? { marginLeft: headerIndent } : undefined}>
        <button
          type="button"
          className="expand wf-backlinks-toggle"
          data-testid="inline-backlinks-toggle"
          aria-expanded={open}
          aria-label={`Toggle ${countLabel}`}
          onClick={() => setOpen(previous => !previous)}
        >
          <ExpandTriangle open={open} />
        </button>
        <button
          type="button"
          className="wf-backlinks-label"
          onClick={() => setOpen(previous => !previous)}
        >
          {countLabel}
        </button>
      </div>
      {open && (
        <div
          className="wf-backlinks-list"
          style={{ marginLeft: listIndent }}
        >
          {items.map(item => (
            <div key={item.key} className="wf-backlink-entry">
              {item.breadcrumbs.length > 0 && (
                <div className="wf-backlink-crumbs" data-testid="backlink-breadcrumbs">
                  {item.breadcrumbs.map((crumb, index) => (
                    <Fragment key={crumb.placementId}>
                      {index > 0 && <CrumbChevron />}
                      <a
                        href={'#/' + crumb.placementId}
                        className="wf-backlink-crumb"
                        onClick={event => {
                          event.preventDefault()
                          onZoom(crumb.placementId)
                        }}
                      >
                        {crumb.label}
                      </a>
                    </Fragment>
                  ))}
                </div>
              )}
              <div className="wf-backlink-line">
                {item.sourcePlacementId ? (
                  <a
                    href={'#/' + item.sourcePlacementId}
                    className="wf-backlink-bullet"
                    data-testid="backlink-bullet"
                    aria-label={`Zoom to ${item.title}`}
                    onClick={event => {
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                      event.preventDefault()
                      onZoom(item.sourcePlacementId!)
                    }}
                  >
                    <BulletMark mirrored />
                  </a>
                ) : (
                  <span className="wf-backlink-bullet" aria-hidden="true">
                    <BulletMark mirrored />
                  </span>
                )}
                <button
                  type="button"
                  className="wf-backlink-row"
                  data-testid="backlink-item"
                  data-source-node-id={item.sourceNodeId}
                  title={item.displayText}
                  onClick={() => onOpenSource(item.sourceNodeId)}
                >
                  <span className="wf-backlink-text">
                    {item.doc.marks.length > 0 ? renderInlineRichText(item.doc, nodes) : item.title}
                  </span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
