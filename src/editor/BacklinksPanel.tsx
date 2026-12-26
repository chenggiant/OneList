import { useEffect, useState } from 'react'
import type { BacklinkEntry, Node, NodeId, Placement, PlacementId, Workspace } from '../domain'
import { InlineBacklinks } from './InlineBacklinks'

type Props = {
  nodeId: NodeId
  workspace: Workspace
  nodes: ReadonlyMap<NodeId, Node>
  placementsById?: ReadonlyMap<PlacementId, Placement>
  placementByNode?: ReadonlyMap<NodeId, PlacementId>
  revision?: unknown
  prefetched?: readonly BacklinkEntry[]
  onOpenSource: (nodeId: NodeId) => void
  onZoom: (placementId: PlacementId) => void
  onEditBacklink?: (nodeId: NodeId, newText: string) => void
}

export function BacklinksPanel({
  nodeId,
  workspace,
  nodes,
  placementsById,
  placementByNode,
  prefetched,
  onOpenSource,
  onZoom,
  onEditBacklink,
}: Props) {
  const [fetched, setFetched] = useState<BacklinkEntry[] | null>(null)

  useEffect(() => {
    if (prefetched !== undefined) return
    let active = true
    fetch('/api/nodes/' + encodeURIComponent(nodeId) + '/backlinks', { headers: { Accept: 'application/json' } })
      .then(response => (response.ok ? response.json() : Promise.reject(Error('Unable to load backlinks'))))
      .then((data: BacklinkEntry[]) => {
        if (!active) return
        setFetched(Array.isArray(data) ? data : [])
      })
      .catch(() => {
        if (!active) return
        setFetched([])
      })
    return () => {
      active = false
    }
  }, [nodeId, prefetched !== undefined])

  const links = prefetched !== undefined ? prefetched : (fetched ?? [])
  if (links.length === 0) return null

  return (
    <div className="wf-zoomed-backlinks">
      <InlineBacklinks
        entries={links}
        workspace={workspace}
        nodes={nodes}
        placementsById={placementsById}
        placementByNode={placementByNode}
        depth={0}
        defaultOpen
        testId="backlinks"
        onOpenSource={onOpenSource}
        onZoom={onZoom}
        onEditBacklink={onEditBacklink}
      />
    </div>
  )
}
