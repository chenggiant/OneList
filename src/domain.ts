export type NodeId = string & { readonly __brand: 'node' }
export type PlacementId = string & { readonly __brand: 'placement' }

export type TextColorId =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'teal'
  | 'sky'
  | 'blue'
  | 'purple'
  | 'pink'
  | 'gray'

export type Mark =
  | { kind: 'bold' | 'italic' | 'underline' | 'strike' | 'code'; start: number; end: number }
  | { kind: 'color' | 'highlight'; start: number; end: number; color: TextColorId }
  | { kind: 'link'; start: number; end: number; href: string }
  | { kind: 'tag' | 'mention'; start: number; end: number; value: string }
  | { kind: 'reference'; start: number; end: number; target: NodeId }
  | { kind: 'date'; start: number; end: number; date: string; endDate?: string; time?: string; endTime?: string }

export type RichText = { text: string; marks: Mark[] }
export type LayoutMode =
  | 'list'
  | 'numbered'
  | 'todo'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'paragraph'
  | 'quote'
  | 'divider'
  | 'code'
  | 'board'
  | 'table'
export type Node = {
  id: NodeId
  text: RichText
  note: RichText
  completedAt: string | null
  layoutMode: LayoutMode
  columnWidth?: number | null
  createdAt?: string
  updatedAt?: string
}
export type AppSettings = {
  theme?: 'light' | 'dark' | 'system'
  font?: 'sans' | 'serif' | 'mono'
  density?: 'default' | 'compact' | 'comfortable'
  dateFormat?: string
  weekStart?: 'sunday' | 'monday'
  imageThumbSize?: 'big' | 'small'
  imageThumbnailSize?: 'big' | 'small'
  sidebarOpen?: 'true' | 'false'
  userName?: string
  userEmail?: string
  userInitials?: string
  timeFormat?: '12h' | '24h'
  homeLayoutMode?: 'list' | 'board' | 'table'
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
export type Cursor = { placementId: PlacementId | null; start: number; end: number; target?: 'content' | 'note' }
export type SortBy = 'az' | 'za' | 'date' | 'incomplete' | 'created' | 'updated'
export type ExportFormat = 'opml' | 'markdown' | 'plain' | 'html'
export type Command =
  | { op: 'splitPlacement'; placementId: PlacementId; offset: number; parentPlacementId: PlacementId; rank: string; newNodeId?: NodeId; newPlacementId?: PlacementId; newLayoutMode?: LayoutMode }
  | { op: 'mergePlacement'; placementId: PlacementId; targetPlacementId: PlacementId; beforeCursor?: Cursor }
  | { op: 'createPlacement'; parentPlacementId: PlacementId; rank: string; text?: RichText; newNodeId?: NodeId; newPlacementId?: PlacementId; collapsed?: boolean }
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
  | { op: 'duplicatePlacement'; placementId: PlacementId; parentPlacementId?: PlacementId; rank?: string }
  | { op: 'instantiateTemplate'; templateNodeId: NodeId; parentPlacementId: PlacementId; rank: string; localDate?: string; localTime?: string }
  | { op: 'sortChildren'; parentPlacementId: PlacementId; sortBy: SortBy }
  | { op: 'setColumnWidth'; nodeId?: NodeId; placementId?: PlacementId; width: number | null; beforeCursor?: Cursor }
  | { op: 'insertTableColumn'; tablePlacementId: PlacementId; index?: number; headerText?: string; ensureHeaderRow?: boolean; beforeCursor?: Cursor }
  | { op: 'moveTableColumn'; tablePlacementId: PlacementId; fromIndex: number; toIndex: number; beforeCursor?: Cursor }
  | { op: 'duplicateTableColumn'; tablePlacementId: PlacementId; index: number; beforeCursor?: Cursor }
  | { op: 'deleteTableColumn'; tablePlacementId: PlacementId; index: number; beforeCursor?: Cursor }
  | { op: 'renameTag'; fromTag: string; toTag: string; beforeCursor?: Cursor }
  | { op: 'batch'; commands: Command[]; beforeCursor?: Cursor }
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
  rank?: number
  createdAt: string
}
export type ShortcutTargetType = 'placement' | 'search'
export type ShortcutItem = {
  id: string
  code: string
  targetType: ShortcutTargetType
  placementId: PlacementId | null
  query: string | null
  label: string
  createdAt: string
}
export type FoundDateItem = {
  placementId: PlacementId
  nodeId: NodeId
  title: string
  date: string
  endDate?: string | null
  time?: string | null
  endTime?: string | null
  source: 'title' | 'note'
  completed: boolean
}
export type TagIndexEntry = {
  tag: string
  count: number
  color: string | null
}
export type WorkspaceDelta = {
  nodes: { upsert: Node[]; delete: NodeId[] }
  edges: { upsert: ChildEdge[]; delete: string[] }
  placements: { upsert: Placement[]; delete: PlacementId[] }
}
export type CommandResult = { snapshot?: Workspace; delta?: WorkspaceDelta; cursor: Cursor; refreshMeta?: boolean }

export function isWorkspace(value: unknown): value is Workspace {
  if (!value || typeof value !== 'object') return false
  const w = value as Partial<Workspace>
  return w.version === 2 && typeof w.rootPlacementId === 'string' && Array.isArray(w.nodes) && Array.isArray(w.placements) && Array.isArray(w.edges)
}

export function isWorkspaceDelta(value: unknown): value is WorkspaceDelta {
  if (!value || typeof value !== 'object') return false
  const d = value as Partial<WorkspaceDelta>
  return Boolean(
    d.nodes && Array.isArray(d.nodes.upsert) && Array.isArray(d.nodes.delete)
    && d.edges && Array.isArray(d.edges.upsert) && Array.isArray(d.edges.delete)
    && d.placements && Array.isArray(d.placements.upsert) && Array.isArray(d.placements.delete),
  )
}
export const text = (value: RichText) => value.text
export const emptyRichText = (value = ''): RichText => ({ text: value, marks: [] })
