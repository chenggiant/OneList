export type NodeId = string & { readonly __brand: 'node' }
export type PlacementId = string & { readonly __brand: 'placement' }

export type Mark =
  | { kind: 'bold' | 'italic' | 'underline' | 'code'; start: number; end: number }
  | { kind: 'link'; start: number; end: number; href: string }
  | { kind: 'tag' | 'mention'; start: number; end: number; value: string }
  | { kind: 'reference'; start: number; end: number; target: NodeId }
  | { kind: 'date'; start: number; end: number; date: string; endDate?: string }

export type RichText = { text: string; marks: Mark[] }
export type LayoutMode = 'list' | 'board' | 'code'
export type Node = {
  id: NodeId
  text: RichText
  note: RichText
  completedAt: string | null
  layoutMode: LayoutMode
}
export type Placement = {
  id: PlacementId
  parentPlacementId: PlacementId | null
  nodeId: NodeId | null
  childEdgeId: string | null
  kind: 'root' | 'edge' | 'mirror'
  rank: string
  collapsed: boolean
}
export type ChildEdge = { id: string; parentNodeId: NodeId; childNodeId: NodeId; rank: string }
export type Workspace = { version: 2; rootPlacementId: PlacementId; nodes: Node[]; placements: Placement[]; edges: ChildEdge[] }
export type Cursor = { placementId: PlacementId | null; start: number; end: number }
export type Command =
  | { op: 'splitPlacement'; placementId: PlacementId; offset: number; parentPlacementId: PlacementId; rank: string; newNodeId?: NodeId; newPlacementId?: PlacementId }
  | { op: 'createPlacement'; parentPlacementId: PlacementId; rank: string; text?: RichText }
  | { op: 'setLayoutMode'; nodeId: NodeId; layoutMode: LayoutMode }
  | { op: 'createMirror'; nodeId: NodeId; parentPlacementId: PlacementId; rank: string }
  | { op: 'detachMirror'; placementId: PlacementId }
  | { op: 'rebuildBacklinks'; nodeId: NodeId }
  | { op: 'editText'; nodeId: NodeId; text: RichText; placementId?: PlacementId; typingGroup?: string; beforeCursor?: Cursor }
  | { op: 'editNote'; nodeId: NodeId; note: RichText; placementId?: PlacementId; typingGroup?: string; beforeCursor?: Cursor }
  | { op: 'toggleCompleted'; nodeId: NodeId }
  | { op: 'setCollapsed'; placementId: PlacementId; value: boolean }
  | { op: 'movePlacement'; placementId: PlacementId; parentPlacementId: PlacementId; rank: string }
  | { op: 'deletePlacement'; placementId: PlacementId; mode?: 'location' | 'allMirrors'; beforeCursor?: Cursor }
export type Attachment = {
  id: string
  nodeId: NodeId
  filename: string
  mimeType: string
  sizeBytes: number
  displayWidth: number | null
  url: string
  createdAt: string
}
export type BacklinkEntry = {
  source_node_id: NodeId
  target_node_id: NodeId
  start_offset: number
  end_offset: number
  display_text: string
}
export type StarredItem = {
  id: string
  kind: 'page' | 'search'
  placementId: PlacementId | null
  query: string
  label: string
  createdAt: string
}
export type CommandResult = { snapshot: Workspace; cursor: Cursor }

export function isWorkspace(value: unknown): value is Workspace {
  if (!value || typeof value !== 'object') return false
  const w = value as Partial<Workspace>
  return w.version === 2 && typeof w.rootPlacementId === 'string' && Array.isArray(w.nodes) && Array.isArray(w.placements) && Array.isArray(w.edges)
}
export const text = (value: RichText) => value.text
export const emptyRichText = (value = ''): RichText => ({ text: value, marks: [] })
