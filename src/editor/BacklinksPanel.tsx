import { useEffect, useState } from 'react'
import type { Node, NodeId } from '../domain'

type Backlink = {
  source_node_id: string
  target_node_id: string
  start_offset: number
  end_offset: number
  display_text: string
}

type Props = {
  nodeId: NodeId
  nodes: ReadonlyMap<NodeId, Node>
  revision: unknown
  onOpenSource: (nodeId: NodeId) => void
}

export function BacklinksPanel({ nodeId, nodes, revision, onOpenSource }: Props) {
  const [links, setLinks] = useState<Backlink[]>([])
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let active = true
    fetch('/api/nodes/' + encodeURIComponent(nodeId) + '/backlinks', { headers: { Accept: 'application/json' } })
      .then(response => response.ok ? response.json() : Promise.reject(Error('Unable to load backlinks')))
      .then((data: Backlink[]) => {
        if (!active) return
        setLinks(Array.isArray(data) ? data : [])
        setLoaded(true)
      })
      .catch(() => {
        if (!active) return
        setLinks([])
        setLoaded(true)
      })
    return () => { active = false }
  }, [nodeId, revision])

  return (
    <section className="backlinks" data-testid="backlinks" aria-label="Backlinks">
      <h2>Backlinks{loaded && links.length ? ` (${links.length})` : ''}</h2>
      {links.length === 0
        ? <p className="backlinks-empty">No backlinks</p>
        : <ul>
          {links.map(link => {
            const source = nodes.get(link.source_node_id as NodeId)
            const title = source?.text.text || 'Untitled'
            return (
              <li key={link.source_node_id + ':' + link.start_offset}>
                <button
                  type="button"
                  data-testid="backlink-item"
                  data-source-node-id={link.source_node_id}
                  title={link.display_text}
                  onClick={() => onOpenSource(link.source_node_id as NodeId)}
                >
                  <span className="backlink-title">{title}</span>
                  <span className="backlink-ref">{link.display_text}</span>
                </button>
              </li>
            )
          })}
        </ul>}
    </section>
  )
}
