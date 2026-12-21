import type { ChildEdge, Node, NodeId, Placement, PlacementId, Workspace } from './domain'

export type Row = { placement: Placement; node: Node; depth: number }

export function nodeMap(w: Workspace) { return new Map(w.nodes.map(n => [n.id, n])) }
export function placementMap(w: Workspace) { return new Map(w.placements.map(p => [p.id, p])) }
export function children(w: Workspace, parentId: PlacementId) {
  return w.placements.filter(p => p.parentPlacementId === parentId).sort((a, b) => a.rank.localeCompare(b.rank) || a.id.localeCompare(b.id))
}
export function path(w: Workspace, id: PlacementId) {
  const map = placementMap(w), result: PlacementId[] = []
  let current = id
  const seen = new Set<string>()
  while (current !== w.rootPlacementId && !seen.has(current)) {
    seen.add(current)
    result.unshift(current)
    current = map.get(current)?.parentPlacementId ?? w.rootPlacementId
  }
  return result
}
export function visible(w: Workspace, rootId: PlacementId, reveal?: PlacementId): Row[] {
  const nodes = nodeMap(w), result: Row[] = []
  const seen = new Set<string>()
  function walk(parentId: PlacementId, depth: number) {
    for (const placement of children(w, parentId)) {
      if (!placement.nodeId || seen.has(placement.id)) continue
      const node = nodes.get(placement.nodeId)
      if (!node) continue
      seen.add(placement.id)
      result.push({ placement, node, depth })
      if (!placement.collapsed || placement.id === reveal) walk(placement.id, depth + 1)
    }
  }
  walk(rootId, 0)
  return result
}
export function findPlacement(w: Workspace, nodeId: NodeId, parentId?: PlacementId) {
  return w.placements.find(p => p.nodeId === nodeId && (!parentId || p.parentPlacementId === parentId))
}
export function descendants(w: Workspace, id: PlacementId) {
  const result = new Set<PlacementId>()
  for (const p of w.placements) {
    if (path(w, p.id).includes(id)) result.add(p.id)
  }
  return result
}
export function edgeForPlacement(w: Workspace, placement: Placement): ChildEdge | undefined {
  return w.edges.find(e => e.id === placement.childEdgeId)
}
