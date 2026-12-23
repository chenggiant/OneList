import { useEffect, useState } from 'react'
import type { BacklinkEntry, Node, NodeId, PlacementId, Workspace } from '../domain'
import { InlineBacklinks } from './InlineBacklinks'

type Props = {
  nodeId: NodeId
  workspace: Workspace
  nodes: ReadonlyMap<NodeId, Node>
  revision: unknown
  prefetched?: readonly BacklinkEntry[]
  onOpenSource: (nodeId: NodeId) => void
  onZoom: (placementId: PlacementId) => void
}

export function BacklinksPanel({
  nodeId,
  workspace,
  nodes,
  revision,
  prefetched,
  onOpenSource,
  onZoom,
}: Props) {
  const [links, setLinks] = useState<BacklinkEntry[]>(() => (prefetched ? [...prefetched] : []))
  const [loaded, setLoaded] = useState(Boolean(prefetched))

  useEffect(() => {
    if (prefetched) {
      setLinks([...prefetched])
      setLoaded(true)
    }
  }, [prefetched])

  useEffect(() => {
    let active = true
    fetch('/api/nodes/' + encodeURIComponent(nodeId) + '/backlinks', { headers: { Accept: 'application/json' } })
      .then(response => (response.ok ? response.json() : Promise.reject(Error('Unable to load backlinks'))))
      .then((data: BacklinkEntry[]) => {
        if (!active) return
        setLinks(Array.isArray(data) ? data : [])
        setLoaded(true)
      })
      .catch(() => {
        if (!active) return
        if (!prefetched) setLinks([])
        setLoaded(true)
      })
    return () => {
      active = false
    }
  }, [nodeId, revision])

  if (!loaded || links.length === 0) return null

  return (
    <div className="wf-zoomed-backlinks">
      <InlineBacklinks
        entries={links}
        workspace={workspace}
        nodes={nodes}
        depth={0}
        defaultOpen
        testId="backlinks"
        onOpenSource={onOpenSource}
        onZoom={onZoom}
      />
    </div>
  )
}
