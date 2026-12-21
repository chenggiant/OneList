import type { ChildEdge, Node, NodeId, Placement, PlacementId, Workspace } from './domain'

export type Row = { placement: Placement; node: Node; depth: number }

/** Binary (ASCII code unit) rank order, matching SQLite's default BINARY collation. */
export function compareRank(a: Pick<Placement, 'rank' | 'id'>, b: Pick<Placement, 'rank' | 'id'>): number {
  if (a.rank !== b.rank) return a.rank < b.rank ? -1 : 1
  if (a.id !== b.id) return a.id < b.id ? -1 : 1
  return 0
}

export type WorkspaceIndex = {
  nodes: Map<NodeId, Node>
  placements: Map<PlacementId, Placement>
  childrenByParent: Map<PlacementId, Placement[]>
  parentById: Map<PlacementId, PlacementId | null>
}

const indexes = new WeakMap<Workspace, WorkspaceIndex>()

function buildIndex(workspace: Workspace): WorkspaceIndex {
  const placements = new Map<PlacementId, Placement>()
  const childrenByParent = new Map<PlacementId, Placement[]>()
  const parentById = new Map<PlacementId, PlacementId | null>()
  for (const placement of workspace.placements) {
    placements.set(placement.id, placement)
    parentById.set(placement.id, placement.parentPlacementId)
    if (placement.parentPlacementId) {
      const siblings = childrenByParent.get(placement.parentPlacementId)
      if (siblings) siblings.push(placement)
      else childrenByParent.set(placement.parentPlacementId, [placement])
    }
  }
  for (const siblings of childrenByParent.values()) siblings.sort(compareRank)
  const nodes = new Map<NodeId, Node>()
  for (const node of workspace.nodes) nodes.set(node.id, node)
  return { nodes, placements, childrenByParent, parentById }
}

export function workspaceIndex(workspace: Workspace): WorkspaceIndex {
  const cached = indexes.get(workspace)
  if (cached) return cached
  const index = buildIndex(workspace)
  indexes.set(workspace, index)
  return index
}

export function nodeMap(workspace: Workspace): Map<NodeId, Node> {
  return workspaceIndex(workspace).nodes
}

export function placementMap(workspace: Workspace): Map<PlacementId, Placement> {
  return workspaceIndex(workspace).placements
}

export function children(workspace: Workspace, parentId: PlacementId): Placement[] {
  return workspaceIndex(workspace).childrenByParent.get(parentId) ?? []
}

export function path(workspace: Workspace, id: PlacementId): PlacementId[] {
  const { parentById, placements } = workspaceIndex(workspace)
  const result: PlacementId[] = []
  const seen = new Set<PlacementId>()
  let current: PlacementId | null = id
  while (current && current !== workspace.rootPlacementId && !seen.has(current) && placements.has(current)) {
    seen.add(current)
    result.unshift(current)
    current = parentById.get(current) ?? null
  }
  return result
}

export type VisibleOptions = { showCompleted?: boolean; reveal?: PlacementId }

export function visible(
  workspace: Workspace,
  rootId: PlacementId,
  revealOrOptions?: PlacementId | VisibleOptions,
): Row[] {
  const options: VisibleOptions = typeof revealOrOptions === 'string' ? { reveal: revealOrOptions } : revealOrOptions ?? {}
  const showCompleted = options.showCompleted ?? true
  const reveal = options.reveal
  const index = workspaceIndex(workspace)
  const result: Row[] = []
  const seen = new Set<PlacementId>()
  const stack: Row[] = []
  const roots = index.childrenByParent.get(rootId) ?? []
  for (let i = roots.length - 1; i >= 0; i--) {
    const placement = roots[i]
    const node = placement.nodeId ? index.nodes.get(placement.nodeId) : undefined
    if (node) stack.push({ placement, node, depth: 0 })
  }
  while (stack.length) {
    const row = stack.pop()!
    if (seen.has(row.placement.id)) continue
    seen.add(row.placement.id)
    if (row.node.completedAt && !showCompleted && row.placement.id !== reveal) continue
    result.push(row)
    if (!row.placement.collapsed || row.placement.id === reveal) {
      const kids = index.childrenByParent.get(row.placement.id) ?? []
      for (let i = kids.length - 1; i >= 0; i--) {
        const placement = kids[i]
        const node = placement.nodeId ? index.nodes.get(placement.nodeId) : undefined
        if (node) stack.push({ placement, node, depth: row.depth + 1 })
      }
    }
  }
  return result
}

export function findPlacement(workspace: Workspace, nodeId: NodeId, parentId?: PlacementId): Placement | undefined {
  return workspace.placements.find(
    (placement) => placement.nodeId === nodeId && (!parentId || placement.parentPlacementId === parentId),
  )
}

export function descendants(workspace: Workspace, id: PlacementId): Set<PlacementId> {
  const { placements, childrenByParent } = workspaceIndex(workspace)
  const result = new Set<PlacementId>()
  const stack = [id]
  while (stack.length) {
    const current = stack.pop()!
    if (result.has(current)) continue
    result.add(current)
    for (const child of childrenByParent.get(current) ?? []) stack.push(child.id)
  }
  if (!placements.has(id)) result.delete(id)
  return result
}

export function edgeForPlacement(workspace: Workspace, placement: Placement): ChildEdge | undefined {
  return workspace.edges.find((edge) => edge.id === placement.childEdgeId)
}

const SHOW_COMPLETED_KEY = 'loomtree.showCompleted'

export function loadShowCompleted(): boolean {
  try {
    const stored = globalThis.localStorage?.getItem(SHOW_COMPLETED_KEY)
    return stored === null || stored === undefined ? true : stored !== 'false'
  } catch {
    return true
  }
}

export function saveShowCompleted(value: boolean): void {
  try {
    globalThis.localStorage?.setItem(SHOW_COMPLETED_KEY, String(value))
  } catch {
    // Private browsing or a non-browser test host can reject storage; the default stays usable.
  }
}
