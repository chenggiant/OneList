import { Fragment, useMemo, useState } from 'react'
import type { BacklinkEntry, Node, NodeId, Placement, PlacementId, RichText, Workspace } from '../domain'
import { BulletMark, CrumbChevron, ExpandTriangle, Icon } from '../icons'
import { renderInlineRichText } from './RichPreview'

export type ResolvedBacklink = {
  key: string
  sourceNodeId: NodeId
  sourcePlacementId: PlacementId | null
  title: string
  doc: RichText
  displayText: string
  breadcrumbs: Array<{ placementId: PlacementId; label: string }>
  children: Array<{ placementId: PlacementId; nodeId: NodeId; title: string; doc: RichText }>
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

  const childrenByParent = new Map<PlacementId, Placement[]>()
  for (const placement of workspace.placements) {
    if (!placement.parentPlacementId || !placement.nodeId) continue
    const list = childrenByParent.get(placement.parentPlacementId)
    if (list) list.push(placement)
    else childrenByParent.set(placement.parentPlacementId, [placement])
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
    const directChildren = sourcePlacement
      ? [...(childrenByParent.get(sourcePlacement.id) ?? [])]
          .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
          .map(child => {
            const childNode = child.nodeId ? nodes.get(child.nodeId) : undefined
            return childNode
              ? {
                  placementId: child.id,
                  nodeId: childNode.id,
                  title: childNode.text.text || 'Untitled',
                  doc: childNode.text,
                }
              : null
          })
          .filter((c): c is NonNullable<typeof c> => c !== null)
      : []

    resolved.push({
      key,
      sourceNodeId: entry.source_node_id,
      sourcePlacementId: sourcePlacement?.id ?? null,
      title: sourceNode?.text.text || 'Untitled',
      doc: sourceNode?.text ?? { text: 'Untitled', marks: [] },
      displayText: entry.display_text,
      breadcrumbs,
      children: directChildren,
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
  onEditBacklink,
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
  onEditBacklink?: (nodeId: NodeId, newText: string) => void
}) {
  const [open, setOpen] = useState(defaultOpen)
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const items = useMemo(
    () => resolveBacklinks(entries, workspace, nodes, placementsById, placementByNode),
    [entries, workspace, nodes, placementsById, placementByNode],
  )
  if (!items.length) return null

  const countLabel = `${items.length} ${items.length === 1 ? 'Backlink' : 'Backlinks'}`
  const headerIndent = depth > 0 ? `calc(var(--wf-indent, 36px) * ${depth})` : undefined
  const listIndent = depth > 0 ? `calc(var(--wf-indent, 36px) * ${depth} + 9px)` : '9px'

  function startEdit(item: ResolvedBacklink) {
    setEditingKey(item.key)
    setDraft(item.doc.text)
  }

  function commitEdit(item: ResolvedBacklink) {
    const next = draft
    setEditingKey(null)
    if (onEditBacklink && next !== item.doc.text) {
      onEditBacklink(item.sourceNodeId, next)
    }
  }

  function toggleExpanded(key: string) {
    setExpandedKeys(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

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
          {items.map(item => {
            const isEditing = editingKey === item.key
            const isExpanded = expandedKeys.has(item.key)
            return (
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
                  {item.children.length > 0 && (
                    <button
                      type="button"
                      className="wf-backlink-expand"
                      data-testid="backlink-expand-toggle"
                      aria-expanded={isExpanded}
                      aria-label={isExpanded ? 'Collapse backlink children' : 'Expand backlink children'}
                      onClick={() => toggleExpanded(item.key)}
                    >
                      <ExpandTriangle open={isExpanded} />
                    </button>
                  )}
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
                  {isEditing ? (
                    <input
                      type="text"
                      className="wf-backlink-inline-input"
                      data-testid="backlink-inline-input"
                      aria-label={`Edit ${item.title}`}
                      autoFocus
                      value={draft}
                      onChange={event => setDraft(event.target.value)}
                      onBlur={() => commitEdit(item)}
                      onKeyDown={event => {
                        if (event.nativeEvent.isComposing || event.keyCode === 229) return
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          commitEdit(item)
                        } else if (event.key === 'Escape') {
                          event.preventDefault()
                          event.stopPropagation()
                          setEditingKey(null)
                        }
                      }}
                    />
                  ) : (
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
                  )}
                  {onEditBacklink && !isEditing && (
                    <button
                      type="button"
                      className="wf-backlink-edit-btn"
                      data-testid="backlink-edit-toggle"
                      aria-label={`Edit ${item.title} in place`}
                      title="Edit in place"
                      onClick={event => {
                        event.stopPropagation()
                        startEdit(item)
                      }}
                    >
                      <Icon name="edit" size={12} />
                    </button>
                  )}
                </div>
                {isExpanded && item.children.length > 0 && (
                  <div className="wf-backlink-children" data-testid="backlink-children">
                    {item.children.map(child => (
                      <div key={child.placementId} className="wf-backlink-child-row">
                        <span className="wf-backlink-child-dot" aria-hidden="true" />
                        <button
                          type="button"
                          className="wf-backlink-child-btn"
                          onClick={() => onZoom(child.placementId)}
                        >
                          {child.doc.marks.length > 0 ? renderInlineRichText(child.doc, nodes) : child.title}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
