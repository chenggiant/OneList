import type {
  ChildEdge,
  CommandResult,
  Node,
  NodeId,
  Placement,
  PlacementId,
  Workspace,
  WorkspaceDelta,
} from './domain'

export type Row = { placement: Placement; node: Node; depth: number }

/** Binary (ASCII code unit) rank order, matching SQLite's default BINARY collation. */
export function compareRank(a: Pick<Placement, 'rank' | 'id'>, b: Pick<Placement, 'rank' | 'id'>): number {
  if (a.rank !== b.rank) return a.rank < b.rank ? -1 : 1
  if (a.id !== b.id) return a.id < b.id ? -1 : 1
  return 0
}

export type WorkspaceIndex = {
  nodes: ReadonlyMap<NodeId, Node>
  placements: Map<PlacementId, Placement>
  childrenByParent: Map<PlacementId, Placement[]>
  parentById: Map<PlacementId, PlacementId | null>
}

export type PlacementStats = {
  placements: Map<PlacementId, Placement>
  childrenByParent: Map<PlacementId, Placement[]>
  parentById: Map<PlacementId, PlacementId | null>
  occurrenceCounts: Map<NodeId, number>
  childCounts: Map<PlacementId, number>
}

const OVERLAY_COMPACT_LIMIT = 64

class OverlayMap<K, V> implements ReadonlyMap<K, V> {
  readonly base: Map<K, V>
  readonly overrides: Map<K, V>
  readonly deleted: Set<K>
  readonly size: number

  constructor(base: Map<K, V>, overrides: Map<K, V>, deleted: Set<K>) {
    this.base = base
    this.overrides = overrides
    this.deleted = deleted
    let count = base.size
    for (const key of deleted) {
      if (base.has(key)) count--
    }
    for (const key of overrides.keys()) {
      if (!base.has(key) || deleted.has(key)) count++
    }
    this.size = count
  }

  get(key: K): V | undefined {
    const over = this.overrides.get(key)
    if (over !== undefined) return over
    if (this.deleted.has(key)) return undefined
    return this.base.get(key)
  }

  has(key: K): boolean {
    if (this.overrides.has(key)) return true
    if (this.deleted.has(key)) return false
    return this.base.has(key)
  }

  forEach(callbackfn: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown): void {
    for (const [key, value] of this.entries()) {
      callbackfn.call(thisArg, value, key, this)
    }
  }

  *entries(): MapIterator<[K, V]> {
    for (const [key, value] of this.base) {
      if (this.deleted.has(key)) continue
      const over = this.overrides.get(key)
      yield [key, over !== undefined ? over : value]
    }
    for (const [key, value] of this.overrides) {
      if (!this.base.has(key) || this.deleted.has(key)) {
        yield [key, value]
      }
    }
  }

  *keys(): MapIterator<K> {
    for (const [key] of this.entries()) yield key
  }

  *values(): MapIterator<V> {
    for (const [, value] of this.entries()) yield value
  }

  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.entries()
  }
}

type NodeCacheEntry = {
  map: ReadonlyMap<NodeId, Node>
  baseMap: Map<NodeId, Node>
  overrides: Map<NodeId, Node>
  deleted: Set<NodeId>
  posById: Map<NodeId, number> | null
}

const placementCache = new WeakMap<Placement[], PlacementStats>()
const nodeCache = new WeakMap<Node[], NodeCacheEntry>()
const edgeCache = new WeakMap<ChildEdge[], Map<string, ChildEdge>>()
const indexes = new WeakMap<Workspace, WorkspaceIndex>()

function getPlacementStats(placementsList: Placement[]): PlacementStats {
  const cached = placementCache.get(placementsList)
  if (cached) return cached
  const placements = new Map<PlacementId, Placement>()
  const childrenByParent = new Map<PlacementId, Placement[]>()
  const parentById = new Map<PlacementId, PlacementId | null>()
  const occurrenceCounts = new Map<NodeId, number>()
  for (const placement of placementsList) {
    placements.set(placement.id, placement)
    parentById.set(placement.id, placement.parentPlacementId)
    if (placement.parentPlacementId) {
      const siblings = childrenByParent.get(placement.parentPlacementId)
      if (siblings) siblings.push(placement)
      else childrenByParent.set(placement.parentPlacementId, [placement])
    }
    if (placement.nodeId) {
      occurrenceCounts.set(placement.nodeId, (occurrenceCounts.get(placement.nodeId) ?? 0) + 1)
    }
  }
  const childCounts = new Map<PlacementId, number>()
  for (const [parentId, siblings] of childrenByParent) {
    siblings.sort(compareRank)
    childCounts.set(parentId, siblings.length)
  }
  const stats: PlacementStats = { placements, childrenByParent, parentById, occurrenceCounts, childCounts }
  placementCache.set(placementsList, stats)
  return stats
}

function getNodeEntry(nodesList: Node[]): NodeCacheEntry {
  const cached = nodeCache.get(nodesList)
  if (cached) return cached
  const baseMap = new Map<NodeId, Node>()
  const posById = new Map<NodeId, number>()
  for (let i = 0; i < nodesList.length; i++) {
    const node = nodesList[i]
    baseMap.set(node.id, node)
    posById.set(node.id, i)
  }
  const entry: NodeCacheEntry = {
    map: baseMap,
    baseMap,
    overrides: new Map(),
    deleted: new Set(),
    posById,
  }
  nodeCache.set(nodesList, entry)
  return entry
}

function getEdgeMap(edgesList: ChildEdge[]): Map<string, ChildEdge> {
  const cached = edgeCache.get(edgesList)
  if (cached) return cached
  const map = new Map<string, ChildEdge>()
  for (const edge of edgesList) map.set(edge.id, edge)
  edgeCache.set(edgesList, map)
  return map
}

export function placementStats(workspace: Workspace): PlacementStats {
  return getPlacementStats(workspace.placements)
}

export function workspaceIndex(workspace: Workspace): WorkspaceIndex {
  const cached = indexes.get(workspace)
  if (cached) return cached
  const stats = getPlacementStats(workspace.placements)
  const nodes = getNodeEntry(workspace.nodes).map
  const index: WorkspaceIndex = {
    nodes,
    placements: stats.placements,
    childrenByParent: stats.childrenByParent,
    parentById: stats.parentById,
  }
  indexes.set(workspace, index)
  return index
}

export function nodeMap(workspace: Workspace): ReadonlyMap<NodeId, Node> {
  return workspaceIndex(workspace).nodes
}

export function placementMap(workspace: Workspace): Map<PlacementId, Placement> {
  return workspaceIndex(workspace).placements
}

export function children(workspace: Workspace, parentId: PlacementId): Placement[] {
  return workspaceIndex(workspace).childrenByParent.get(parentId) ?? []
}

function applyNodeDelta(prevNodes: Node[], upsert: Node[], remove: NodeId[]): Node[] {
  if (upsert.length === 0 && remove.length === 0) return prevNodes
  const prevEntry = getNodeEntry(prevNodes)

  // Fast path: in-place updates (and optional appends) without deletes.
  if (remove.length === 0 && prevEntry.posById !== null) {
    const nextNodes = prevNodes.slice()
    const canOverlay = prevEntry.overrides.size + upsert.length <= OVERLAY_COMPACT_LIMIT
    let nextPosById: Map<NodeId, number> | null = null
    if (canOverlay) {
      const nextOverrides = new Map(prevEntry.overrides)
      const nextDeleted = prevEntry.deleted.size ? new Set(prevEntry.deleted) : prevEntry.deleted
      let appended = false
      for (const node of upsert) {
        const pos = prevEntry.posById.get(node.id)
        if (pos !== undefined && nextNodes[pos]?.id === node.id) {
          nextNodes[pos] = node
        } else {
          appended = true
          nextNodes.push(node)
        }
        nextOverrides.set(node.id, node)
        if (nextDeleted.size) nextDeleted.delete(node.id)
      }
      if (!appended) {
        nextPosById = prevEntry.posById
      }
      const overlay = new OverlayMap(prevEntry.baseMap, nextOverrides, nextDeleted)
      nodeCache.set(nextNodes, {
        map: overlay,
        baseMap: prevEntry.baseMap,
        overrides: nextOverrides,
        deleted: nextDeleted,
        posById: nextPosById,
      })
      return nextNodes
    }
    for (const node of upsert) {
      const pos = prevEntry.posById.get(node.id)
      if (pos !== undefined && nextNodes[pos]?.id === node.id) {
        nextNodes[pos] = node
      } else {
        nextNodes.push(node)
      }
    }
    return nextNodes
  }

  const removeSet = new Set<NodeId>(remove)
  const upsertMap = new Map<NodeId, Node>()
  for (const node of upsert) upsertMap.set(node.id, node)
  const nextNodes: Node[] = []
  for (const node of prevNodes) {
    if (removeSet.has(node.id)) continue
    const updated = upsertMap.get(node.id)
    if (updated) {
      nextNodes.push(updated)
      upsertMap.delete(node.id)
    } else {
      nextNodes.push(node)
    }
  }
  for (const node of upsertMap.values()) nextNodes.push(node)
  return nextNodes
}

function applyEdgeDelta(prevEdges: ChildEdge[], upsert: ChildEdge[], remove: string[]): ChildEdge[] {
  if (upsert.length === 0 && remove.length === 0) return prevEdges
  const removeSet = new Set<string>(remove)
  const upsertMap = new Map<string, ChildEdge>()
  for (const edge of upsert) upsertMap.set(edge.id, edge)
  const nextEdges: ChildEdge[] = []
  for (const edge of prevEdges) {
    if (removeSet.has(edge.id)) continue
    const updated = upsertMap.get(edge.id)
    if (updated) {
      nextEdges.push(updated)
      upsertMap.delete(edge.id)
    } else {
      nextEdges.push(edge)
    }
  }
  for (const edge of upsertMap.values()) nextEdges.push(edge)
  return nextEdges
}

function applyPlacementDelta(prevPlacements: Placement[], upsert: Placement[], remove: PlacementId[]): Placement[] {
  if (upsert.length === 0 && remove.length === 0) return prevPlacements
  const removeSet = new Set<PlacementId>(remove)
  const upsertMap = new Map<PlacementId, Placement>()
  for (const placement of upsert) upsertMap.set(placement.id, placement)
  const nextPlacements: Placement[] = []
  for (const placement of prevPlacements) {
    if (removeSet.has(placement.id)) continue
    const updated = upsertMap.get(placement.id)
    if (updated) {
      nextPlacements.push(updated)
      upsertMap.delete(placement.id)
    } else {
      nextPlacements.push(placement)
    }
  }
  for (const placement of upsertMap.values()) nextPlacements.push(placement)
  return nextPlacements
}

export function applyWorkspaceDelta(workspace: Workspace, delta: WorkspaceDelta): Workspace {
  const nodes = applyNodeDelta(workspace.nodes, delta.nodes.upsert, delta.nodes.delete)
  const edges = applyEdgeDelta(workspace.edges, delta.edges.upsert, delta.edges.delete)
  const placements = applyPlacementDelta(workspace.placements, delta.placements.upsert, delta.placements.delete)
  if (nodes === workspace.nodes && edges === workspace.edges && placements === workspace.placements) {
    return workspace
  }
  return {
    version: workspace.version,
    rootPlacementId: workspace.rootPlacementId,
    nodes,
    placements,
    edges,
  }
}

export function applyCommandResult(workspace: Workspace, result: CommandResult): Workspace {
  if (result.snapshot) return result.snapshot
  if (result.delta) return applyWorkspaceDelta(workspace, result.delta)
  return workspace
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
  if (parentId) {
    const kids = workspaceIndex(workspace).childrenByParent.get(parentId)
    return kids?.find(placement => placement.nodeId === nodeId)
  }
  return workspace.placements.find(placement => placement.nodeId === nodeId)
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
  if (!placement.childEdgeId) return undefined
  return getEdgeMap(workspace.edges).get(placement.childEdgeId)
}

const SHOW_COMPLETED_KEY = 'loomtree.showCompleted'
const SIDEBAR_OPEN_KEY = 'loomtree.sidebarOpen'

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

export function loadSidebarOpen(): boolean | null {
  try {
    const stored = globalThis.localStorage?.getItem(SIDEBAR_OPEN_KEY)
    if (stored === 'true') return true
    if (stored === 'false') return false
    return null
  } catch {
    return null
  }
}

export function saveSidebarOpen(value: boolean): void {
  try {
    globalThis.localStorage?.setItem(SIDEBAR_OPEN_KEY, String(value))
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}
