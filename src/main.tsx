import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { contentFor, noteFor, restoreCaret, restoreNoteCaret, selectionOffset, selectionRect } from './caret'
import { connect, saveCommand, historyCommand } from './storage'
import {
  loadAllBacklinks,
  loadAttachments,
  uploadAttachment,
  updateAttachmentWidth,
  deleteAttachment,
  loadStarred,
  createStarred,
  renameStarred,
  deleteStarred,
  loadTagColors,
  saveTagColor,
} from './api'
import {
  type Attachment,
  type BacklinkEntry,
  type Command,
  type CommandResult,
  type Cursor,
  type LayoutMode,
  type Mark,
  type Node,
  type NodeId,
  type Placement,
  type PlacementId,
  type RichText,
  type StarredItem,
  type Workspace,
} from './domain'
import { children, loadShowCompleted, path, saveShowCompleted, visible, type Row } from './workspace'
import { rankBetween } from './rank'
import { parseQuery, searchRows, suggestionsFor, toggleQueryToken, trailingToken } from './search'
import { CrumbChevron, ExpandTriangle, Icon } from './icons'
import { NodeRow, type NodeRowChrome } from './editor/NodeRow'
import { SelectionToolbar, type ToolbarSelection } from './editor/SelectionToolbar'
import { InternalLinkPicker, linkCandidates } from './editor/InternalLinkPicker'
import { BacklinksPanel } from './editor/BacklinksPanel'
import { ImageLightbox } from './editor/AttachmentsView'
import { formatIsoDate } from './dates'
import { applyLink, applyTextEdit, diffText, insertDateMark, insertReference, reconcileReferences, removeDateMark, replaceDateMark, splitRichText, toggleFormat, type FormatKind } from './editor/richText'
import { TypingGroupTracker } from './editor/typing'
import { linkQuery, mirrorQuery, slashQuery, syncPlainContentDom, type DateQueryState, type LinkQueryState, type MirrorQueryState, type PastedLine, type SlashQueryState } from './editor/PlainTextEditor'
import { DatePickerPopover, DateSuggestionPopup } from './editor/DatePicker'
import { Board, type BoardRowView } from './Board'
import { beginPointerDrag, resolveDrop, type DragSelection } from './drag'
import { deriveWorkspace } from './derived'
import { SearchControls } from './SearchControls'
import { Interchange } from './Interchange'
import { ModalFrame } from './Modal'
import {
  QuickJumpModal,
  ShortcutsDrawer,
  InlineMirrorPicker,
  SlashCommandMenu,
  MovePickerModal,
  MultiSelectMenu,
  TagColorMenu,
  buildBreadcrumbs,
  slashCommandsFor,
  type InlineMirrorCandidate,
  type SlashCommandId,
} from './ProductivityModals'
import './board.css'
import './editor/editor.css'
import './features.css'

const EMPTY_ATTACHMENTS: readonly Attachment[] = []
const EMPTY_BACKLINKS: readonly BacklinkEntry[] = []

function parseHashRoute(hash: string): { placementId: PlacementId; hashQuery: string | null } {
  const raw = hash.replace(/^#\/?/, '')
  const qIndex = raw.indexOf('?')
  const idPart = (qIndex >= 0 ? raw.slice(0, qIndex) : raw).replace(/^\/+|\/+$/g, '')
  const hashQuery = qIndex >= 0 ? new URLSearchParams(raw.slice(qIndex + 1)).get('q') : null
  return {
    placementId: (idPart || 'root-placement') as PlacementId,
    hashQuery,
  }
}

const getRoute = () => parseHashRoute(location.hash).placementId
const getInitialQuery = () => new URLSearchParams(location.search).get('q') ?? parseHashRoute(location.hash).hashQuery ?? ''

function cleanSearchWithQuery(q: string): string {
  if (!q) return ''
  const params = new URLSearchParams()
  params.set('q', q)
  return '?' + params.toString()
}

function syncUrlQuery(next: string) {
  const route = getRoute()
  const hash = '#/' + route
  const updated = location.pathname + cleanSearchWithQuery(next) + hash
  const currentHref = location.pathname + location.search + location.hash
  if (updated !== currentHref) history.replaceState(null, '', updated)
}

type PendingField = { version: number; doc: RichText }
type PendingLayout = { version: number; value: LayoutMode }
type PendingNode = { text?: PendingField; note?: PendingField; layoutMode?: PendingLayout }
type PendingMap = Record<string, PendingNode>
type PendingFocus = { placementId: PlacementId; start?: number; end?: number; target: 'content' | 'note' }
type PickerState = Omit<LinkQueryState, 'placementId' | 'nodeId'> & {
  placementId: PlacementId
  nodeId: NodeId
  active: number
}
type MirrorTriggerState = Omit<MirrorQueryState, 'placementId' | 'nodeId'> & {
  placementId: PlacementId
  nodeId: NodeId
  active: number
}
type SlashTriggerState = Omit<SlashQueryState, 'placementId' | 'nodeId'> & {
  placementId: PlacementId
  nodeId: NodeId
  active: number
}
type DatePickerState =
  | {
      mode: 'insert'
      placementId: PlacementId
      nodeId: NodeId
      tokenStart: number
      tokenEnd: number
      initialDate: string
      initialEndDate?: string
      rect: { left: number; bottom: number }
    }
  | {
      mode: 'edit'
      placementId: PlacementId
      nodeId: NodeId
      mark: Extract<Mark, { kind: 'date' }>
      rect: { left: number; bottom: number }
    }
type EditorSuggestion = {
  placementId: PlacementId
  start: number
  end: number
  items: string[]
  index: number
  rect?: { left: number; bottom: number }
}
type QueueMeta = {
  upTo?: number
  restore?: boolean
  target?: 'content' | 'note'
  focusSelection?: { start?: number; end?: number }
  preserveSelection?: boolean
  splitPlacementId?: PlacementId
}
type OptimisticSplit = {
  newPlacementId: PlacementId
  newNodeId: NodeId
  sourcePlacementId: PlacementId
  sourceNodeId: NodeId
  parentPlacementId: PlacementId
  rank: string
  offset: number
  version: number
  leftDoc: RichText
  rightDoc: RichText
}
type QueueJob = {
  request: () => Promise<CommandResult>
  meta: QueueMeta
  coalesceKey?: string
  command?: Command
  cursor?: Cursor
  epoch: number
}
type QueueJobInput = Omit<QueueJob, 'epoch'>
type RowHandlers = {
  onToggleCollapse: (placementId: PlacementId) => void
  onZoom: (placementId: PlacementId) => void
  onToggleMirrorMenu: (placementId: PlacementId) => void
  onCreateMirror: (row: Row) => void
  onDetachMirror: (row: Row) => void
  onRemoveOccurrence: (row: Row) => void
  onDeleteAllMirrors: (row: Row) => void
  onToggleComplete: (row: Row) => void
  onToggleLayout: (row: Row) => void
  onToggleCodeBlock: (row: Row) => void
  onAddNote: (row: Row) => void
  onOpenMovePicker: (row: Row) => void
  onBulletPointerDown: (event: ReactPointerEvent<HTMLAnchorElement>, placementId: PlacementId) => void
  onUploadFileRequest: (nodeId: NodeId) => void
  onDropFiles: (nodeId: NodeId, files: File[]) => void
  onPasteFiles: (nodeId: NodeId, files: File[]) => void
  onPasteLines: (placementId: PlacementId, node: Node, lines: PastedLine[]) => void
  onResizeAttachment: (attachmentId: string, width: number) => void
  onDeleteAttachment: (attachmentId: string) => void
  onOpenLightbox: (attachment: Attachment) => void
  onSelectRow: (placementId: PlacementId, mode: 'toggle' | 'range') => void
  onTextInput: (placementId: PlacementId, node: Node, value: string, before: { start: number; end: number } | undefined, after: { start: number; end: number }) => void
  onTextKeyDown: (event: KeyboardEvent<HTMLDivElement>, row: Row, composing: boolean, currentText: string) => void
  onLinkQuery: (state: LinkQueryState | null) => void
  onMirrorQuery: (state: MirrorQueryState | null) => void
  onSlashQuery: (state: SlashQueryState | null) => void
  onDateQuery: (state: DateQueryState | null) => void
  onSuggest: (placementId: PlacementId, text: string, caret: number) => void
  onTextBlur: (placementId: PlacementId) => void
  onRowFocus: (placementId: PlacementId) => void
  onRowBlur: (placementId: PlacementId) => void
  onFilterToken: (token: string) => void
  onToggleTag: (token: string) => void
  onOpenTagColor: (tag: string, rect: { left: number; bottom: number }) => void
  onEditDate: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'date' }>, rect: { left: number; bottom: number }) => void
  onSearchDate: (mark: Extract<Mark, { kind: 'date' }>) => void
  onRemoveDate: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'date' }>) => void
  onNoteChange: (placementId: PlacementId, node: Node, value: string, after: { start: number; end: number }) => void
  onNoteExit: (placementId: PlacementId, node: Node, reason: 'escape' | 'shiftEnter') => void
  onNoteNavigate: (placementId: PlacementId, node: Node, direction: 'up' | 'down' | 'left' | 'right', column: number) => void
  onNavigate: (nodeId: NodeId) => void
  onOpenBacklinkSource: (nodeId: NodeId) => void
  onDragStart: (event: ReactPointerEvent<HTMLButtonElement>, placementId: PlacementId, kind: 'row' | 'card') => void
}
type SuggestionHandlers = {
  onPick: (placementId: PlacementId, item: string) => void
  onHover: (placementId: PlacementId, index: number) => void
}
type AppActions = {
  toggleCollapse: (placementId: PlacementId) => void
  zoom: (placementId: PlacementId) => void
  toggleMirrorMenu: (placementId: PlacementId) => void
  createMirror: (row: Row) => void
  detachMirror: (row: Row) => void
  removeOccurrence: (row: Row) => void
  deleteAllMirrors: (row: Row) => void
  toggleCompleteRow: (row: Row) => void
  toggleLayoutRow: (row: Row) => void
  toggleCodeBlockRow: (row: Row) => void
  addNoteRow: (row: Row) => void
  openMovePicker: (row: Row) => void
  bulletPointerDown: (event: ReactPointerEvent<HTMLAnchorElement>, placementId: PlacementId) => void
  uploadFileRequest: (nodeId: NodeId) => void
  uploadFiles: (nodeId: NodeId, files: File[]) => void
  pasteLines: (placementId: PlacementId, node: Node, lines: PastedLine[]) => void
  resizeAttachment: (attachmentId: string, width: number) => void
  deleteAttachment: (attachmentId: string) => void
  openLightbox: (attachment: Attachment) => void
  selectRow: (placementId: PlacementId, mode: 'toggle' | 'range') => void
  textInput: RowHandlers['onTextInput']
  textKeyDown: RowHandlers['onTextKeyDown']
  linkQuery: RowHandlers['onLinkQuery']
  mirrorQuery: RowHandlers['onMirrorQuery']
  slashQuery: RowHandlers['onSlashQuery']
  dateQuery: RowHandlers['onDateQuery']
  suggest: RowHandlers['onSuggest']
  textBlur: (placementId: PlacementId) => void
  rowFocus: (placementId: PlacementId) => void
  rowBlur: (placementId: PlacementId) => void
  filterToken: (token: string) => void
  toggleTag: (token: string) => void
  openTagColor: (tag: string, rect: { left: number; bottom: number }) => void
  editDate: RowHandlers['onEditDate']
  searchDate: RowHandlers['onSearchDate']
  removeDate: RowHandlers['onRemoveDate']
  noteChange: RowHandlers['onNoteChange']
  noteExit: (placementId: PlacementId, node: Node) => void
  noteNavigate: (placementId: PlacementId, node: Node, direction: 'up' | 'down' | 'left' | 'right', column: number) => void
  navigate: (nodeId: NodeId) => void
  openBacklinkSource: (nodeId: NodeId) => void
  suggestionPick: (placementId: PlacementId, item: string) => void
  suggestionHover: (placementId: PlacementId, index: number) => void
  dragStart: RowHandlers['onDragStart']
  addChild: (parentId: PlacementId) => void
  movePlacement: (placementId: PlacementId, parentPlacementId: PlacementId, rank: string, selection: DragSelection) => void
  batchCompleteSelected: () => void
  batchIndentSelected: () => void
  batchOutdentSelected: () => void
  batchConvertToCodeBlock: () => void
  batchDeleteSelected: () => void
  clearSelection: () => void
}

function mergeNode(node: Node, pending: PendingMap): Node {
  const entry = pending[node.id]
  if (!entry) return node
  return {
    ...node,
    text: entry.text?.doc ?? node.text,
    note: entry.note?.doc ?? node.note,
    layoutMode: entry.layoutMode?.value ?? node.layoutMode,
  }
}

function buildEffectiveWorkspace(workspace: Workspace, pending: PendingMap, splits: OptimisticSplit[]): Workspace {
  const hasPending = Object.keys(pending).length > 0
  if (!splits.length) {
    if (!hasPending) return workspace
    return { ...workspace, nodes: workspace.nodes.map(node => mergeNode(node, pending)) }
  }
  const nodes = new Map<NodeId, Node>(workspace.nodes.map(node => [node.id, node]))
  const placements = new Map<PlacementId, Placement>(workspace.placements.map(placement => [placement.id, placement]))
  const splitVersion = new Map<NodeId, number>()
  for (const split of splits) {
    const source = nodes.get(split.sourceNodeId)
    if (source) nodes.set(split.sourceNodeId, { ...source, text: split.leftDoc })
    nodes.set(split.newNodeId, {
      id: split.newNodeId,
      text: split.rightDoc,
      note: { text: '', marks: [] },
      completedAt: null,
      layoutMode: 'list',
    })
    if (!placements.has(split.newPlacementId)) {
      placements.set(split.newPlacementId, {
        id: split.newPlacementId,
        parentPlacementId: split.parentPlacementId,
        nodeId: split.newNodeId,
        childEdgeId: null,
        kind: 'mirror',
        rank: split.rank,
        collapsed: false,
      })
    }
    splitVersion.set(split.sourceNodeId, Math.max(splitVersion.get(split.sourceNodeId) ?? -1, split.version))
    splitVersion.set(split.newNodeId, split.version)
  }
  if (hasPending) {
    for (const [id, entry] of Object.entries(pending)) {
      const nodeId = id as NodeId
      const node = nodes.get(nodeId)
      if (!node) continue
      const baseVersion = splitVersion.get(nodeId) ?? -1
      const text = entry.text && entry.text.version > baseVersion ? entry.text.doc : node.text
      const note = entry.note ? entry.note.doc : node.note
      const layoutMode = entry.layoutMode ? entry.layoutMode.value : node.layoutMode
      nodes.set(nodeId, { ...node, text, note, layoutMode })
    }
  }
  return { ...workspace, nodes: [...nodes.values()], placements: [...placements.values()] }
}

function mirrorMenuButton(placementId: PlacementId) {
  return document.getElementById('item-' + placementId)?.querySelector<HTMLElement>('[data-testid="mirror-menu-button"]') ?? null
}

function MirrorPicker({
  source,
  locations,
  onChoose,
  onClose,
}: {
  source: Row
  locations: Array<{ id: PlacementId; label: string }>
  onChoose: (destinationId: PlacementId) => void
  onClose: () => void
}) {
  return <ModalFrame
    role="dialog"
    ariaLabel="Choose mirror location"
    testId="mirror-picker"
    className="mirror-picker"
    onClose={onClose}
    fallbackFocus={() => mirrorMenuButton(source.placement.id)}
  >
    <header>
      <strong>Create mirror</strong>
      <button type="button" aria-label="Close mirror location picker" onClick={onClose}>×</button>
    </header>
    <p className="picker-source">Choose where to show “{source.node.text.text || 'Untitled'}”.</p>
    <div className="mirror-destinations">
      {locations.map(location => <button
        type="button"
        key={location.id}
        data-testid="mirror-destination"
        data-placement-id={location.id}
        onClick={() => onChoose(location.id)}
      >{location.label}</button>)}
    </div>
  </ModalFrame>
}

function ConfirmDelete({
  row,
  onCancel,
  onConfirm,
}: {
  row: Row
  onCancel: () => void
  onConfirm: () => void
}) {
  return <ModalFrame
    role="alertdialog"
    ariaLabel="Delete all mirrors"
    testId="delete-mirrors-dialog"
    className="confirm-dialog"
    onClose={onCancel}
    fallbackFocus={() => mirrorMenuButton(row.placement.id)}
  >
    <header><strong>Delete every location?</strong></header>
    <p>This removes “{row.node.text.text || 'Untitled'}” everywhere, including its descendants.</p>
    <footer>
      <button type="button" onClick={onCancel}>Cancel</button>
      <button type="button" className="danger" onClick={onConfirm}>Delete all mirrors</button>
    </footer>
  </ModalFrame>
}

function fallbackRowAfter(targetId: PlacementId, previousRows: Row[], nextRows: Row[]): Row | undefined {
  const nextById = new Map(nextRows.map(row => [row.placement.id, row]))
  const oldIndex = previousRows.findIndex(row => row.placement.id === targetId)
  if (oldIndex >= 0) {
    for (let index = oldIndex + 1; index < previousRows.length; index++) {
      const candidate = previousRows[index]
      const next = nextById.get(candidate.placement.id)
      if (next) return next
    }
    for (let index = oldIndex - 1; index >= 0; index--) {
      const candidate = previousRows[index]
      const next = nextById.get(candidate.placement.id)
      if (next) return next
    }
  }
  return nextRows[0]
}

function App({ db }: { db: Awaited<ReturnType<typeof connect>> }) {
  const [workspace, setWorkspace] = useState<Workspace>(db.initial)
  const current = useRef(workspace)
  current.current = workspace
  const [pending, setPending] = useState<PendingMap>({})
  const pendingRef = useRef<PendingMap>({})
  const [optimisticSplits, setOptimisticSplits] = useState<OptimisticSplit[]>([])
  const optimisticSplitsRef = useRef<OptimisticSplit[]>([])
  const [rootId, setRootId] = useState<PlacementId>(getRoute())
  const [pendingFocus, setPendingFocus] = useState<PendingFocus | null>(null)
  const [error, setError] = useState('')
  const [openNotes, setOpenNotes] = useState<Set<PlacementId>>(new Set())
  const [query, setQuery] = useState<string>(() => getInitialQuery())
  const [editingPlacementId, setEditingPlacementId] = useState<PlacementId | null>(null)
  const [createdInSearchIds, setCreatedInSearchIds] = useState<Set<PlacementId>>(() => new Set())
  const [showCompleted, setShowCompleted] = useState<boolean>(() => loadShowCompleted())
  const [picker, setPicker] = useState<PickerState | null>(null)
  const [editorSuggestions, setEditorSuggestions] = useState<EditorSuggestion | null>(null)
  const [mirrorMenuFor, setMirrorMenuFor] = useState<PlacementId | null>(null)
  const mirrorMenuForRef = useRef(mirrorMenuFor)
  mirrorMenuForRef.current = mirrorMenuFor
  const [mirrorPicker, setMirrorPicker] = useState<Row | null>(null)
  const [movePicker, setMovePicker] = useState<Row | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<Row | null>(null)
  const suppressBulletClickRef = useRef<PlacementId | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [sidebarHomeOpen, setSidebarHomeOpen] = useState(true)
  const [sidebarStarredOpen, setSidebarStarredOpen] = useState(true)
  const [sidebarExpanded, setSidebarExpanded] = useState<Set<PlacementId>>(() => new Set())
  const sidebarCollapsedRef = useRef<Set<PlacementId>>(new Set())
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [allBacklinks, setAllBacklinks] = useState<BacklinkEntry[]>([])
  const [starred, setStarred] = useState<StarredItem[]>([])
  const [tagColorMap, setTagColorMap] = useState<Record<string, string>>({})
  const [tagColorMenu, setTagColorMenu] = useState<{ tag: string; rect: { left: number; bottom: number } } | null>(null)
  const tagColorMenuRef = useRef(tagColorMenu)
  tagColorMenuRef.current = tagColorMenu
  const queryRef = useRef(query)
  queryRef.current = query
  const [editingStarId, setEditingStarId] = useState<string | null>(null)
  const [editingStarLabel, setEditingStarLabel] = useState('')
  const [quickJumpOpen, setQuickJumpOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const shortcutsOpenRef = useRef(shortcutsOpen)
  shortcutsOpenRef.current = shortcutsOpen
  const [linkTriggerToken, setLinkTriggerToken] = useState(0)
  const [lightboxAttachment, setLightboxAttachment] = useState<Attachment | null>(null)
  const pendingFormatsRef = useRef<{ placementId: PlacementId; offset: number; kinds: Set<FormatKind> } | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<PlacementId>>(new Set())
  const [mirrorTrigger, setMirrorTrigger] = useState<MirrorTriggerState | null>(null)
  const [slashTrigger, setSlashTrigger] = useState<SlashTriggerState | null>(null)
  const [dateSuggest, setDateSuggest] = useState<DateQueryState | null>(null)
  const [datePicker, setDatePicker] = useState<DatePickerState | null>(null)
  const selectionAnchorRef = useRef<PlacementId | null>(null)
  const selectedIdsRef = useRef<Set<PlacementId>>(selectedIds)
  selectedIdsRef.current = selectedIds
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadTargetNodeIdRef = useRef<NodeId | null>(null)
  const jobsRef = useRef<QueueJob[]>([])
  const pumpingRef = useRef(false)
  const localVersion = useRef(0)
  const epochRef = useRef(0)
  const typing = useRef(new TypingGroupTracker())
  const noteReturn = useRef(new Map<PlacementId, number>())
  const actionsRef = useRef<AppActions | null>(null)
  const renderNodeRowRef = useRef<(row: Row, chrome?: NodeRowChrome) => ReactNode>(null!)
  const rowHandlers = useMemo<RowHandlers>(() => ({
    onToggleCollapse: placementId => actionsRef.current!.toggleCollapse(placementId),
    onZoom: placementId => actionsRef.current!.zoom(placementId),
    onToggleMirrorMenu: placementId => actionsRef.current!.toggleMirrorMenu(placementId),
    onCreateMirror: row => actionsRef.current!.createMirror(row),
    onDetachMirror: row => actionsRef.current!.detachMirror(row),
    onRemoveOccurrence: row => actionsRef.current!.removeOccurrence(row),
    onDeleteAllMirrors: row => actionsRef.current!.deleteAllMirrors(row),
    onToggleComplete: row => actionsRef.current!.toggleCompleteRow(row),
    onToggleLayout: row => actionsRef.current!.toggleLayoutRow(row),
    onToggleCodeBlock: row => actionsRef.current!.toggleCodeBlockRow(row),
    onAddNote: row => actionsRef.current!.addNoteRow(row),
    onOpenMovePicker: row => actionsRef.current!.openMovePicker(row),
    onBulletPointerDown: (event, placementId) => actionsRef.current!.bulletPointerDown(event, placementId),
    onUploadFileRequest: nodeId => actionsRef.current!.uploadFileRequest(nodeId),
    onDropFiles: (nodeId, files) => actionsRef.current!.uploadFiles(nodeId, files),
    onPasteFiles: (nodeId, files) => actionsRef.current!.uploadFiles(nodeId, files),
    onPasteLines: (placementId, node, lines) => actionsRef.current!.pasteLines(placementId, node, lines),
    onResizeAttachment: (attachmentId, width) => actionsRef.current!.resizeAttachment(attachmentId, width),
    onDeleteAttachment: attachmentId => actionsRef.current!.deleteAttachment(attachmentId),
    onOpenLightbox: attachment => actionsRef.current!.openLightbox(attachment),
    onSelectRow: (placementId, mode) => actionsRef.current!.selectRow(placementId, mode),
    onTextInput: (placementId, node, value, before, after) => actionsRef.current!.textInput(placementId, node, value, before, after),
    onTextKeyDown: (event, row, composing, currentText) => actionsRef.current!.textKeyDown(event, row, composing, currentText),
    onLinkQuery: state => actionsRef.current!.linkQuery(state),
    onMirrorQuery: state => actionsRef.current!.mirrorQuery(state),
    onSlashQuery: state => actionsRef.current!.slashQuery(state),
    onDateQuery: state => actionsRef.current!.dateQuery(state),
    onSuggest: (placementId, text, caret) => actionsRef.current!.suggest(placementId, text, caret),
    onTextBlur: placementId => actionsRef.current!.textBlur(placementId),
    onRowFocus: placementId => actionsRef.current!.rowFocus(placementId),
    onRowBlur: placementId => actionsRef.current!.rowBlur(placementId),
    onFilterToken: token => actionsRef.current!.filterToken(token),
    onToggleTag: token => actionsRef.current!.toggleTag(token),
    onOpenTagColor: (tag, rect) => actionsRef.current!.openTagColor(tag, rect),
    onEditDate: (placementId, nodeId, mark, rect) => actionsRef.current!.editDate(placementId, nodeId, mark, rect),
    onSearchDate: mark => actionsRef.current!.searchDate(mark),
    onRemoveDate: (placementId, nodeId, mark) => actionsRef.current!.removeDate(placementId, nodeId, mark),
    onNoteChange: (placementId, node, value, after) => actionsRef.current!.noteChange(placementId, node, value, after),
    onNoteExit: (placementId, node) => actionsRef.current!.noteExit(placementId, node),
    onNoteNavigate: (placementId, node, direction, column) => actionsRef.current!.noteNavigate(placementId, node, direction, column),
    onNavigate: nodeId => actionsRef.current!.navigate(nodeId),
    onOpenBacklinkSource: nodeId => actionsRef.current!.openBacklinkSource(nodeId),
    onDragStart: (event, placementId, kind) => actionsRef.current!.dragStart(event, placementId, kind),
  }), [])
  const suggestionHandlers = useMemo<SuggestionHandlers>(() => ({
    onPick: (placementId, item) => actionsRef.current!.suggestionPick(placementId, item),
    onHover: (placementId, index) => actionsRef.current!.suggestionHover(placementId, index),
  }), [])
  const renderRowStable = useCallback((row: Row, chrome?: NodeRowChrome) => renderNodeRowRef.current(row, chrome), [])
  const addChildStable = useCallback((parentId: PlacementId) => actionsRef.current!.addChild(parentId), [])

  const effectiveWorkspace = useMemo<Workspace>(
    () => buildEffectiveWorkspace(workspace, pending, optimisticSplits),
    [workspace, pending, optimisticSplits],
  )
  const derived = useMemo(() => deriveWorkspace(effectiveWorkspace), [effectiveWorkspace])
  const effectiveNodes = derived.index.nodes
  const effectiveNodeList = effectiveWorkspace.nodes
  const routedRoot = rootId === 'root-placement' ? workspace.rootPlacementId : rootId
  const root = routedRoot === workspace.rootPlacementId || workspace.placements.some(placement => placement.id === routedRoot)
    ? routedRoot
    : workspace.rootPlacementId
  const rootPlacement = workspace.placements.find(placement => placement.id === root)
  const rootNode = root === workspace.rootPlacementId || !rootPlacement?.nodeId
    ? null
    : effectiveNodes.get(rootPlacement.nodeId) ?? null
  const parsedQuery = useMemo(() => parseQuery(query), [query])
  const attachmentNodeIds = useMemo(() => new Set<NodeId>(attachments.map(a => a.nodeId)), [attachments])
  const imageNodeIds = useMemo(
    () => new Set<NodeId>(attachments.filter(a => a.mimeType.startsWith('image/')).map(a => a.nodeId)),
    [attachments],
  )
  const backlinkTargetIds = useMemo(
    () => new Set<NodeId>(allBacklinks.map(entry => entry.target_node_id)),
    [allBacklinks],
  )
  const keepPlacementIds = useMemo(() => {
    if (!editingPlacementId && createdInSearchIds.size === 0) return undefined
    const set = new Set<PlacementId>(createdInSearchIds)
    if (editingPlacementId) set.add(editingPlacementId)
    return set
  }, [editingPlacementId, createdInSearchIds])
  const baseRows = useMemo(() => visible(effectiveWorkspace, root, { showCompleted }), [effectiveWorkspace, root, showCompleted])
  const filtered = useMemo(
    () => query.trim()
      ? searchRows(effectiveWorkspace, root, query, {
          showCompleted,
          keepPlacementIds,
          attachmentNodeIds,
          imageNodeIds,
          backlinkTargetIds,
        })
      : null,
    [effectiveWorkspace, root, query, showCompleted, keepPlacementIds, attachmentNodeIds, imageNodeIds, backlinkTargetIds],
  )
  const displayRows = filtered ? filtered.rows : baseRows
  const filteredIncludedIds = useMemo(
    () => (filtered ? new Set(filtered.rows.map(row => row.placement.id)) : undefined),
    [filtered],
  )
  const attachmentsByNode = useMemo(() => {
    const map = new Map<NodeId, Attachment[]>()
    for (const attachment of attachments) {
      const list = map.get(attachment.nodeId) ?? []
      list.push(attachment)
      map.set(attachment.nodeId, list)
    }
    return map
  }, [attachments])

  const backlinksByNode = useMemo(() => {
    const map = new Map<NodeId, BacklinkEntry[]>()
    for (const entry of allBacklinks) {
      const list = map.get(entry.target_node_id) ?? []
      list.push(entry)
      map.set(entry.target_node_id, list)
    }
    return map
  }, [allBacklinks])

  const parentNodeByPlacement = useMemo(() => {
    const byId = new Map<PlacementId, Placement>(effectiveWorkspace.placements.map(p => [p.id, p]))
    const map = new Map<PlacementId, NodeId | null>()
    for (const placement of effectiveWorkspace.placements) {
      const parent = placement.parentPlacementId ? byId.get(placement.parentPlacementId) : undefined
      map.set(placement.id, parent?.nodeId ?? null)
    }
    return map
  }, [effectiveWorkspace.placements])

  const placementByNode = useMemo(() => {
    const map = new Map<NodeId, PlacementId>()
    const queue: PlacementId[] = [effectiveWorkspace.rootPlacementId]
    const seen = new Set<PlacementId>(queue)
    while (queue.length) {
      const parentId = queue.shift()!
      for (const child of derived.index.childrenByParent.get(parentId) ?? []) {
        if (seen.has(child.id)) continue
        seen.add(child.id)
        if (child.nodeId && child.kind !== 'root' && !map.has(child.nodeId)) {
          map.set(child.nodeId, child.id)
        }
        queue.push(child.id)
      }
    }
    for (const placement of effectiveWorkspace.placements) {
      if (placement.nodeId && placement.kind !== 'root' && !map.has(placement.nodeId)) {
        map.set(placement.nodeId, placement.id)
      }
    }
    return map
  }, [effectiveWorkspace.rootPlacementId, effectiveWorkspace.placements, derived.index.childrenByParent])

  const tagColors = useMemo(() => new Map<string, string>(Object.entries(tagColorMap)), [tagColorMap])
  const isBoardRoot = Boolean(rootPlacement && rootNode?.layoutMode === 'board')
  const pickerCandidates = picker ? linkCandidates(effectiveNodeList, picker.nodeId, picker.query) : []
  const activePickerIndex = picker && pickerCandidates.length ? Math.min(picker.active, pickerCandidates.length - 1) : 0
  const boardView = useMemo<BoardRowView>(() => ({
    openNotes,
    mirrorMenuFor,
    editorSuggestions,
    searchQuery: parsedQuery,
    selectedIds,
    attachmentsByNode,
    backlinksByNode,
    tagColors,
  }), [openNotes, mirrorMenuFor, editorSuggestions, parsedQuery, selectedIds, attachmentsByNode, backlinksByNode, tagColors])

  const trimmedQuery = query.trim()
  const currentPageStar = useMemo(
    () => starred.find(item => item.kind === 'page' && item.placementId === root),
    [starred, root],
  )
  const currentSearchStar = useMemo(
    () => trimmedQuery
      ? starred.find(item =>
          item.kind === 'search'
          && item.query === trimmedQuery
          && (item.placementId ?? workspace.rootPlacementId) === root,
        )
      : undefined,
    [starred, trimmedQuery, root, workspace.rootPlacementId],
  )

  const inlineMirrorCandidates = useMemo<InlineMirrorCandidate[]>(() => {
    if (!mirrorTrigger) return []
    const forbidden = new Set<NodeId>([mirrorTrigger.nodeId])
    const placementById = new Map<PlacementId, Placement>(effectiveWorkspace.placements.map(p => [p.id, p]))
    let cursorId: PlacementId | null = mirrorTrigger.placementId
    while (cursorId) {
      const p = placementById.get(cursorId)
      if (!p) break
      if (p.nodeId) forbidden.add(p.nodeId)
      cursorId = p.parentPlacementId
    }
    const parentsByChild = new Map<NodeId, NodeId[]>()
    for (const edge of effectiveWorkspace.edges) {
      const list = parentsByChild.get(edge.childNodeId) ?? []
      list.push(edge.parentNodeId)
      parentsByChild.set(edge.childNodeId, list)
    }
    const queue: NodeId[] = [...forbidden]
    while (queue.length) {
      const id = queue.pop()!
      for (const parent of parentsByChild.get(id) ?? []) {
        if (forbidden.has(parent)) continue
        forbidden.add(parent)
        queue.push(parent)
      }
    }
    const firstPlacementByNode = new Map<NodeId, Placement>()
    for (const p of effectiveWorkspace.placements) {
      if (p.nodeId && p.kind !== 'root' && !firstPlacementByNode.has(p.nodeId)) {
        firstPlacementByNode.set(p.nodeId, p)
      }
    }
    const q = mirrorTrigger.query.trim().toLowerCase()
    const matches: InlineMirrorCandidate[] = []
    for (const node of effectiveNodeList) {
      if (forbidden.has(node.id)) continue
      const title = node.text.text || 'Untitled'
      if (q && !title.toLowerCase().includes(q)) continue
      const placement = firstPlacementByNode.get(node.id)
      const crumbs = buildBreadcrumbs(effectiveWorkspace, effectiveNodes, placement?.parentPlacementId ?? null)
      matches.push({ node, breadcrumbs: crumbs })
      if (matches.length >= 15) break
    }
    return matches
  }, [mirrorTrigger, effectiveWorkspace, effectiveNodeList, effectiveNodes])
  const activeMirrorIndex = mirrorTrigger && inlineMirrorCandidates.length
    ? Math.min(mirrorTrigger.active, inlineMirrorCandidates.length - 1)
    : 0

  function publishPending(next: PendingMap) {
    pendingRef.current = next
    setPending(next)
  }

  function publishOptimisticSplits(next: OptimisticSplit[]) {
    optimisticSplitsRef.current = next
    setOptimisticSplits(next)
  }

  function addOptimisticSplit(split: OptimisticSplit) {
    publishOptimisticSplits([...optimisticSplitsRef.current, split])
  }

  function removeOptimisticSplit(newPlacementId: PlacementId) {
    const previous = optimisticSplitsRef.current
    if (!previous.some(split => split.newPlacementId === newPlacementId)) return
    publishOptimisticSplits(previous.filter(split => split.newPlacementId !== newPlacementId))
  }

  function setPendingField(nodeId: NodeId, field: 'text' | 'note', doc: RichText, version: number) {
    const previous = pendingRef.current
    const entry = previous[nodeId] ?? {}
    publishPending({ ...previous, [nodeId]: { ...entry, [field]: { version, doc } } })
  }

  function setPendingLayoutMode(nodeId: NodeId, value: LayoutMode, version: number) {
    const previous = pendingRef.current
    const entry = previous[nodeId] ?? {}
    publishPending({ ...previous, [nodeId]: { ...entry, layoutMode: { version, value } } })
  }

  function clearPendingUpTo(version: number) {
    let changed = false
    const next: PendingMap = {}
    for (const [id, entry] of Object.entries(pendingRef.current)) {
      const kept: PendingNode = {}
      if (entry.text && entry.text.version > version) kept.text = entry.text
      else if (entry.text) changed = true
      if (entry.note && entry.note.version > version) kept.note = entry.note
      else if (entry.note) changed = true
      if (entry.layoutMode && entry.layoutMode.version > version) kept.layoutMode = entry.layoutMode
      else if (entry.layoutMode) changed = true
      if (kept.text || kept.note || kept.layoutMode) next[id] = kept
    }
    if (changed) publishPending(next)
  }

  function effectiveNodeById(nodeId: NodeId) {
    return effectiveNodes.get(nodeId)
  }

  function currentNodeList() {
    return effectiveWorkspace.nodes
  }

  async function pump() {
    if (pumpingRef.current) return
    pumpingRef.current = true
    try {
      while (jobsRef.current.length) {
        const job = jobsRef.current.shift()!
        try {
          const result = await job.request()
          if (job.epoch !== epochRef.current) continue
          current.current = result.snapshot
          setWorkspace(result.snapshot)
          if (job.meta.splitPlacementId && result.snapshot.placements.some(placement => placement.id === job.meta.splitPlacementId)) {
            removeOptimisticSplit(job.meta.splitPlacementId)
          }
          if (job.meta.upTo !== undefined) clearPendingUpTo(job.meta.upTo)
          if (job.meta.restore !== false && result.cursor.placementId) {
            if (job.meta.upTo === undefined || localVersion.current <= job.meta.upTo) {
              const wantStart = job.meta.focusSelection?.start ?? result.cursor.start
              const wantEnd = job.meta.focusSelection?.end ?? result.cursor.end
              let skipRestore = false
              if (job.meta.preserveSelection) {
                const active = document.activeElement
                const content = active instanceof HTMLElement ? active.closest<HTMLElement>('[data-testid="node-content"]') : null
                const activePlacement = content?.closest<HTMLElement>('[data-placement-id]')?.dataset.placementId
                if (content && activePlacement === result.cursor.placementId) {
                  skipRestore = true
                }
              }
              if (!skipRestore) {
                setPendingFocus({
                  placementId: result.cursor.placementId,
                  start: wantStart,
                  end: wantEnd,
                  target: job.meta.target ?? 'content',
                })
              }
            }
          }
          setError('')
        } catch (caught) {
          if (job.epoch !== epochRef.current) continue
          setError(caught instanceof Error ? caught.message : 'Command failed')
          if (job.meta.upTo !== undefined) clearPendingUpTo(job.meta.upTo)
          if (job.meta.splitPlacementId) {
            const splitId = job.meta.splitPlacementId
            const split = optimisticSplitsRef.current.find(candidate => candidate.newPlacementId === splitId)
            removeOptimisticSplit(splitId)
            if (split) {
              const affected = new Set<NodeId>([split.newNodeId, split.sourceNodeId])
              jobsRef.current = jobsRef.current.filter(queued => {
                if (!queued.command || (queued.command.op !== 'editText' && queued.command.op !== 'editNote')) return true
                if (!affected.has(queued.command.nodeId)) return true
                return (queued.meta.upTo ?? 0) <= split.version
              })
              const previous = pendingRef.current
              const next: PendingMap = {}
              let changed = false
              for (const [id, entry] of Object.entries(previous)) {
                if (affected.has(id as NodeId)) {
                  changed = true
                  continue
                }
                next[id] = entry
              }
              if (changed) publishPending(next)
              setPendingFocus({
                placementId: split.sourcePlacementId,
                start: split.offset,
                end: split.offset,
                target: 'content',
              })
            }
          }
        }
      }
    } finally {
      pumpingRef.current = false
      if (jobsRef.current.length) void pump()
    }
  }

  function enqueueJob(job: QueueJobInput) {
    const queued: QueueJob = { ...job, epoch: epochRef.current }
    const queue = jobsRef.current
    if (queued.coalesceKey && queued.command && queued.cursor) {
      const last = queue.at(-1)
      if (last && last.coalesceKey === queued.coalesceKey && last.command && last.cursor) {
        const beforeCursor = (last.command.op === 'editText' || last.command.op === 'editNote')
          ? last.command.beforeCursor
          : undefined
        const mergedCommand: Command = queued.command.op === 'editText' || queued.command.op === 'editNote'
          ? { ...queued.command, beforeCursor }
          : queued.command
        queue[queue.length - 1] = {
          ...queued,
          command: mergedCommand,
          request: () => saveCommand(mergedCommand, queued.cursor!),
        }
        return
      }
    }
    queue.push(queued)
    void pump()
  }

  function enqueue(request: () => Promise<CommandResult>, meta: QueueMeta = {}) {
    enqueueJob({ request, meta })
  }

  function commit(
    command: Command,
    caret?: Cursor,
    options: {
      restore?: boolean
      target?: 'content' | 'note'
      focusSelection?: { start?: number; end?: number }
      preserveSelection?: boolean
      splitPlacementId?: PlacementId
    } = {},
  ) {
    typing.current.boundary()
    const upTo = localVersion.current
    enqueue(
      () => saveCommand(command, caret ?? { placementId: null, start: 0, end: 0 }),
      {
        upTo,
        restore: options.restore !== false,
        target: options.target ?? 'content',
        focusSelection: options.focusSelection,
        preserveSelection: options.preserveSelection,
        splitPlacementId: options.splitPlacementId,
      },
    )
  }

  function commitTyping(nodeId: NodeId, field: 'text' | 'note', group: string, command: Command, caret: Cursor, version: number) {
    enqueueJob({
      request: () => saveCommand(command, caret),
      meta: { upTo: version, restore: false },
      coalesceKey: `typing:${nodeId}:${field}:${group}`,
      command,
      cursor: caret,
    })
  }

  const lastRowsRef = useRef<Row[]>(displayRows)
  useLayoutEffect(() => {
    const previousRows = lastRowsRef.current
    lastRowsRef.current = displayRows
    const nextIds = new Set(displayRows.map(row => row.placement.id))
    if (!pendingFocus) {
      const active = document.activeElement
      if (editingPlacementId
        && !nextIds.has(editingPlacementId)
        && (!active || active === document.body)) {
        const fallback = fallbackRowAfter(editingPlacementId, previousRows, displayRows)
        if (fallback) restoreCaret(fallback.placement.id)
      }
      return
    }
    const focus = pendingFocus
    setPendingFocus(null)
    if (focus.target === 'note' && noteFor(focus.placementId)) {
      restoreNoteCaret(focus.placementId, focus.start, focus.end)
      return
    }
    if (restoreCaret(focus.placementId, focus.start, focus.end)) return
    const fallback = fallbackRowAfter(focus.placementId, previousRows, displayRows)
    if (fallback) restoreCaret(fallback.placement.id, focus.start, focus.end)
  }, [workspace, pending, pendingFocus, openNotes, rootId, query, showCompleted, displayRows, editingPlacementId])

  const displayRowsRef = useRef<Row[]>(displayRows)
  displayRowsRef.current = displayRows
  const slashCommands = useMemo(
    () => (slashTrigger ? slashCommandsFor(slashTrigger.query, effectiveNodes.get(slashTrigger.nodeId)) : []),
    [slashTrigger, effectiveNodes],
  )
  const activeSlashIndex = slashTrigger && slashCommands.length
    ? Math.min(slashTrigger.active, slashCommands.length - 1)
    : 0

  useEffect(() => {
    let startRowId: PlacementId | null = null
    let crossRowActive = false

    const rowAtPoint = (x: number, y: number): PlacementId | null => {
      const hit = document.elementFromPoint(x, y)
      const rowEl = hit instanceof Element ? hit.closest<HTMLElement>('[data-testid="node-row"]') : null
      return (rowEl?.dataset.placementId as PlacementId | undefined) ?? null
    }

    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (event.button !== 0 || event.altKey || event.shiftKey || event.metaKey || event.ctrlKey) return
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('.dot, .drag-handle, .mirror-controls, .expand, .wf-selection-menu, .file-preview, button, a, input, textarea')) {
        startRowId = null
        crossRowActive = false
        return
      }
      const rowEl = target.closest<HTMLElement>('[data-testid="node-row"]')
      startRowId = (rowEl?.dataset.placementId as PlacementId | undefined) ?? null
      crossRowActive = false
    }

    const onPointerMove = (event: globalThis.PointerEvent) => {
      if (!startRowId || (event.buttons & 1) === 0) return
      const hoverId = rowAtPoint(event.clientX, event.clientY)
      if (!hoverId) return
      if (!crossRowActive && hoverId === startRowId) return
      crossRowActive = true
      const rows = displayRowsRef.current
      const aIdx = rows.findIndex(r => r.placement.id === startRowId)
      const bIdx = rows.findIndex(r => r.placement.id === hoverId)
      if (aIdx < 0 || bIdx < 0) return
      const lo = Math.min(aIdx, bIdx)
      const hi = Math.max(aIdx, bIdx)
      window.getSelection()?.removeAllRanges()
      selectionAnchorRef.current = startRowId
      setSelectedIds(new Set(rows.slice(lo, hi + 1).map(r => r.placement.id)))
    }

    const onPointerUp = () => {
      startRowId = null
      crossRowActive = false
    }

    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }
  }, [])

  useEffect(() => {
    // Strip stray pre-hash query parameters (e.g. ?v=7) on load while keeping ?q= if present
    const existingSearch = location.search
    if (existingSearch) {
      const q = new URLSearchParams(existingSearch).get('q') ?? ''
      const clean = location.pathname + cleanSearchWithQuery(q) + (location.hash || '')
      if (clean !== location.pathname + location.search + location.hash) {
        history.replaceState(null, '', clean)
      }
    }
  }, [])

  useEffect(() => {
    document.title = rootNode ? `${rootNode.text.text || 'Untitled'} - LoomTree` : 'LoomTree'
  }, [rootNode?.text.text])

  useEffect(() => {
    let active = true
    loadAttachments().then(items => { if (active) setAttachments(items) }).catch(() => {})
    loadStarred().then(items => { if (active) setStarred(items) }).catch(() => {})
    loadTagColors().then(colors => { if (active) setTagColorMap(colors) }).catch(() => {})
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    const timer = setTimeout(() => {
      loadAllBacklinks().then(items => { if (active) setAllBacklinks(items) }).catch(() => {})
    }, 80)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [workspace])

  useEffect(() => {
    if (!selectedIds.size) return
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target
      if (target instanceof Element && (target.closest('.wf-selection-menu') || target.closest('.dot'))) return
      setSelectedIds(new Set())
      selectionAnchorRef.current = null
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [selectedIds.size])

  useEffect(() => {
    const syncHash = () => {
      typing.current.boundary()
      setRootId(getRoute())
      setPicker(null)
      setMirrorTrigger(null)
      setSlashTrigger(null)
      setDateSuggest(null)
      setDatePicker(null)
      setEditorSuggestions(null)
      setMirrorMenuFor(null)
      setSelectedIds(new Set())
      selectionAnchorRef.current = null
    }
    const syncPop = () => {
      syncHash()
      setQuery(getInitialQuery())
    }
    window.addEventListener('hashchange', syncHash)
    window.addEventListener('popstate', syncPop)
    return () => {
      window.removeEventListener('hashchange', syncHash)
      window.removeEventListener('popstate', syncPop)
    }
  }, [])

  function updateQuery(next: string | ((previous: string) => string)) {
    setQuery(previous => {
      const resolved = typeof next === 'function' ? next(previous) : next
      syncUrlQuery(resolved)
      if (!resolved.trim()) {
        setCreatedInSearchIds(currentIds => currentIds.size ? new Set() : currentIds)
      }
      return resolved
    })
  }

  useEffect(() => {
    if (!mirrorMenuFor) return
    const closeMenu = (event: globalThis.PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('.mirror-controls')) return
      setMirrorMenuFor(null)
    }
    document.addEventListener('pointerdown', closeMenu)
    return () => document.removeEventListener('pointerdown', closeMenu)
  }, [mirrorMenuFor])

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      const key = event.key.toLowerCase()
      const mod = event.metaKey || event.ctrlKey

      if ((mod && key === 'k') || (event.ctrlKey && !event.metaKey && event.key === ';')) {
        event.preventDefault()
        if (mod && key === 'k') {
          const activeElement = document.activeElement instanceof Element ? document.activeElement : null
          if (activeElement?.closest('[data-testid="node-content"]')) {
            const sel = selectionOffset()
            if (sel.end > sel.start) {
              setLinkTriggerToken(previous => previous + 1)
              return
            }
          }
        }
        setPicker(null)
        setMirrorTrigger(null)
        setSlashTrigger(null)
        setEditorSuggestions(null)
        setQuickJumpOpen(previous => !previous)
        return
      }
      if (mod && (event.key === '/' || event.key === '?' || event.code === 'Slash')) {
        event.preventDefault()
        setShortcutsOpen(previous => !previous)
        return
      }
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return
        if (tagColorMenuRef.current) {
          event.preventDefault()
          setTagColorMenu(null)
          return
        }
        if (selectedIdsRef.current.size > 0) {
          event.preventDefault()
          actionsRef.current?.clearSelection()
          return
        }
        if (shortcutsOpenRef.current) {
          event.preventDefault()
          setShortcutsOpen(false)
          return
        }
        if (mirrorMenuForRef.current) {
          event.preventDefault()
          setMirrorMenuFor(null)
          return
        }
        const activeElement = document.activeElement instanceof Element ? document.activeElement : null
        const hasOpenOverlay = Boolean(
          document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open], .drag-preview, [data-testid="search-filter-menu"], [data-testid="mirror-menu"], .selection-toolbar'),
        )
        const inNote = activeElement instanceof HTMLTextAreaElement && activeElement.dataset.testid === 'node-note'
        const inOtherInput = Boolean(activeElement?.closest('input, textarea, select'))
        if (hasOpenOverlay || inNote || inOtherInput) return
        if (queryRef.current.trim()) {
          event.preventDefault()
          updateQuery('')
          return
        }
        const searchInput = document.querySelector<HTMLInputElement>('[data-testid="search-input"]')
        if (searchInput) {
          event.preventDefault()
          searchInput.focus()
        }
        return
      }

      const activeElement = document.activeElement instanceof Element ? document.activeElement : null
      const editable = activeElement?.closest('input, textarea, select, [contenteditable="true"]') ?? null
      const onNodeContent = Boolean(activeElement?.closest('[data-testid="node-content"]'))
      const onNodeNote = activeElement instanceof HTMLTextAreaElement && activeElement.dataset.testid === 'node-note'

      if (selectedIdsRef.current.size > 0 && (!editable || onNodeContent)) {
        if (mod && event.key === 'Enter') {
          event.preventDefault()
          actionsRef.current?.batchCompleteSelected()
          return
        }
        if (event.key === 'Tab') {
          event.preventDefault()
          if (event.shiftKey) actionsRef.current?.batchOutdentSelected()
          else actionsRef.current?.batchIndentSelected()
          return
        }
        if (mod && event.shiftKey && event.key === 'Backspace') {
          event.preventDefault()
          actionsRef.current?.batchDeleteSelected()
          return
        }
      }

      if (!mod || (key !== 'z' && key !== 'y')) return
      if (editable && !onNodeContent && !onNodeNote) return
      event.preventDefault()
      const redo = key === 'y' || event.shiftKey
      const target = onNodeNote ? 'note' : 'content'
      typing.current.boundary()
      setPicker(null)
      setMirrorTrigger(null)
      setSlashTrigger(null)
      setDateSuggest(null)
      setDatePicker(null)
      setEditorSuggestions(null)
      setMirrorMenuFor(null)
      enqueue(() => historyCommand(redo ? 'redo' : 'undo'), { upTo: localVersion.current, restore: true, target })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function go(id: PlacementId, options: { clearQuery?: boolean } = {}) {
    typing.current.boundary()
    const nextHash = '#/' + id
    const activeQuery = options.clearQuery ? '' : query
    const clean = location.pathname + cleanSearchWithQuery(activeQuery) + nextHash
    const currentHref = location.pathname + location.search + location.hash
    if (clean !== currentHref) history.pushState(null, '', clean)
    setRootId(id)
    setEditingPlacementId(null)
    setCreatedInSearchIds(currentIds => currentIds.size ? new Set() : currentIds)
    setPicker(null)
    setMirrorTrigger(null)
    setSlashTrigger(null)
    setEditorSuggestions(null)
    setMirrorMenuFor(null)
    setSelectedIds(new Set())
    selectionAnchorRef.current = null
  }

  function navigateToLink(nodeId: NodeId) {
    typing.current.boundary()
    setPicker(null)
    setMirrorTrigger(null)
    setSlashTrigger(null)
    setEditorSuggestions(null)
    setMirrorMenuFor(null)
    setEditingPlacementId(null)
    const latest = current.current
    const target = effectiveNodeById(nodeId)
    const offset = target?.text.text.length ?? 0
    const hadQuery = Boolean(query.trim())
    if (hadQuery) updateQuery('')
    if (target?.completedAt && !showCompleted) {
      setShowCompleted(true)
      saveShowCompleted(true)
    }
    const visibleMatch = visible(latest, root).find(row => row.placement.nodeId === nodeId)
    if (visibleMatch) {
      setPendingFocus({ placementId: visibleMatch.placement.id, start: offset, end: offset, target: 'content' })
      return
    }
    const preferredId = placementByNode.get(nodeId)
    const placement = (preferredId ? latest.placements.find(candidate => candidate.id === preferredId) : undefined)
      ?? latest.placements.find(candidate => candidate.nodeId === nodeId && candidate.kind !== 'root')
    if (!placement) return
    go(placement.id, { clearQuery: hadQuery })
  }

  function openBacklinkSource(nodeId: NodeId) {
    typing.current.boundary()
    setPicker(null)
    setMirrorTrigger(null)
    setSlashTrigger(null)
    setEditorSuggestions(null)
    setMirrorMenuFor(null)
    setEditingPlacementId(null)
    const latest = current.current
    const target = effectiveNodeById(nodeId)
    const offset = target?.text.text.length ?? 0
    const hadQuery = Boolean(query.trim())
    if (hadQuery) updateQuery('')
    if (target?.completedAt && !showCompleted) {
      setShowCompleted(true)
      saveShowCompleted(true)
    }
    const visibleMatch = visible(latest, root).find(row => row.placement.nodeId === nodeId)
    if (visibleMatch) {
      setPendingFocus({ placementId: visibleMatch.placement.id, start: offset, end: offset, target: 'content' })
      return
    }
    const preferredId = placementByNode.get(nodeId)
    const placement = (preferredId ? latest.placements.find(candidate => candidate.id === preferredId) : undefined)
      ?? latest.placements.find(candidate => candidate.nodeId === nodeId && candidate.kind !== 'root')
    if (!placement) return
    const parentId = placement.parentPlacementId ?? latest.rootPlacementId
    if (parentId !== root) go(parentId, { clearQuery: hadQuery })
    setPendingFocus({ placementId: placement.id, start: offset, end: offset, target: 'content' })
  }

  function handleImported(imported: Workspace) {
    epochRef.current += 1
    jobsRef.current = []
    typing.current.boundary()
    localVersion.current += 1
    current.current = imported
    setWorkspace(imported)
    publishPending({})
    publishOptimisticSplits([])
    setPendingFocus(null)
    setPicker(null)
    setMirrorTrigger(null)
    setSlashTrigger(null)
    setEditorSuggestions(null)
    setMirrorMenuFor(null)
    setMirrorPicker(null)
    setMovePicker(null)
    setConfirmDelete(null)
    setSelectedIds(new Set())
    selectionAnchorRef.current = null
    setLightboxAttachment(null)
    setSidebarExpanded(new Set())
    sidebarCollapsedRef.current = new Set()
    setOpenNotes(new Set())
    updateQuery('')
    setEditingPlacementId(null)
    setRootId(imported.rootPlacementId)
    setError('')
    history.replaceState(null, '', '#/' + imported.rootPlacementId)
    loadAttachments().then(setAttachments).catch(() => {})
    loadAllBacklinks().then(setAllBacklinks).catch(() => {})
    loadStarred().then(setStarred).catch(() => {})
    loadTagColors().then(setTagColorMap).catch(() => {})
  }

  async function handleSelectTagColor(tag: string, color: string | null) {
    const normalized = tag.trim().toLowerCase()
    setTagColorMenu(null)
    setTagColorMap(previous => {
      const next = { ...previous }
      if (color) next[normalized] = color
      else delete next[normalized]
      return next
    })
    try {
      const updated = await saveTagColor(normalized, color)
      setTagColorMap(updated)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to save tag color')
    }
  }

  function handleLinkQuery(state: LinkQueryState | null) {
    if (!state) {
      setPicker(null)
      return
    }
    setMirrorTrigger(null)
    setSlashTrigger(null)
    setEditorSuggestions(previous => previous?.placementId === state.placementId ? null : previous)
    setPicker(previous => ({
      ...state,
      placementId: state.placementId as PlacementId,
      nodeId: state.nodeId as NodeId,
      active: previous && previous.placementId === state.placementId && previous.query === state.query
        ? previous.active
        : 0,
    }))
  }

  function handleMirrorQuery(state: MirrorQueryState | null) {
    if (!state) {
      setMirrorTrigger(null)
      return
    }
    setPicker(null)
    setSlashTrigger(null)
    setEditorSuggestions(previous => previous?.placementId === state.placementId ? null : previous)
    setMirrorTrigger(previous => ({
      ...state,
      placementId: state.placementId as PlacementId,
      nodeId: state.nodeId as NodeId,
      active: previous && previous.placementId === state.placementId && previous.query === state.query
        ? previous.active
        : 0,
    }))
  }

  function handleSlashQuery(state: SlashQueryState | null) {
    if (!state) {
      setSlashTrigger(null)
      return
    }
    const node = effectiveNodeById(state.nodeId as NodeId)
    if (!slashCommandsFor(state.query, node).length) {
      setSlashTrigger(null)
      return
    }
    setPicker(null)
    setMirrorTrigger(null)
    setDateSuggest(null)
    setEditorSuggestions(previous => previous?.placementId === state.placementId ? null : previous)
    setSlashTrigger(previous => ({
      ...state,
      placementId: state.placementId as PlacementId,
      nodeId: state.nodeId as NodeId,
      active: previous && previous.placementId === state.placementId && previous.query === state.query
        ? previous.active
        : 0,
    }))
  }

  function handleDateQuery(state: DateQueryState | null) {
    if (!state) {
      setDateSuggest(null)
      return
    }
    if (state.trigger === 'picker') {
      setDateSuggest(null)
      setPicker(null)
      setMirrorTrigger(null)
      setSlashTrigger(null)
      setEditorSuggestions(previous => previous?.placementId === state.placementId ? null : previous)
      setDatePicker({
        mode: 'insert',
        placementId: state.placementId as PlacementId,
        nodeId: state.nodeId as NodeId,
        tokenStart: state.tokenStart,
        tokenEnd: state.tokenEnd,
        initialDate: state.date,
        rect: { left: state.rect.left, bottom: state.rect.bottom },
      })
      return
    }
    setDateSuggest(state)
  }

  function acceptDateSuggestion(target?: DateQueryState) {
    const active = target ?? dateSuggest
    if (!active) return
    const placementId = active.placementId as PlacementId
    const nodeId = active.nodeId as NodeId
    const sourceNode = effectiveNodeById(nodeId)
    if (!sourceNode) {
      setDateSuggest(null)
      return
    }
    const inserted = insertDateMark(sourceNode.text, active.tokenStart, active.tokenEnd, active.date, active.endDate)
    const doc = reconcileReferences(inserted.doc, currentNodeList())
    const version = ++localVersion.current
    setPendingField(sourceNode.id, 'text', doc, version)
    setDateSuggest(null)
    setPendingFocus({ placementId, start: inserted.caret, end: inserted.caret, target: 'content' })
    commit(
      {
        op: 'editText',
        nodeId: sourceNode.id,
        text: doc,
        placementId,
        beforeCursor: { placementId, start: active.tokenStart, end: active.tokenEnd },
      },
      { placementId, start: inserted.caret, end: inserted.caret },
      { restore: false },
    )
  }

  function openDatePickerFromSuggestion() {
    if (!dateSuggest) return
    const active = dateSuggest
    setDateSuggest(null)
    setDatePicker({
      mode: 'insert',
      placementId: active.placementId as PlacementId,
      nodeId: active.nodeId as NodeId,
      tokenStart: active.tokenStart,
      tokenEnd: active.tokenEnd,
      initialDate: active.date,
      initialEndDate: active.endDate,
      rect: { left: active.rect.left, bottom: active.rect.bottom },
    })
  }

  function confirmDatePicker(date: string, endDate?: string) {
    if (!datePicker) return
    const currentPicker = datePicker
    const sourceNode = effectiveNodeById(currentPicker.nodeId)
    setDatePicker(null)
    if (!sourceNode) return
    const result = currentPicker.mode === 'insert'
      ? insertDateMark(sourceNode.text, currentPicker.tokenStart, currentPicker.tokenEnd, date, endDate)
      : replaceDateMark(sourceNode.text, currentPicker.mark, date, endDate)
    const doc = reconcileReferences(result.doc, currentNodeList())
    const version = ++localVersion.current
    setPendingField(sourceNode.id, 'text', doc, version)
    setPendingFocus({ placementId: currentPicker.placementId, start: result.caret, end: result.caret, target: 'content' })
    commit(
      {
        op: 'editText',
        nodeId: sourceNode.id,
        text: doc,
        placementId: currentPicker.placementId,
      },
      { placementId: currentPicker.placementId, start: result.caret, end: result.caret },
      { restore: false },
    )
  }

  function removeDateTag(placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'date' }>) {
    const sourceNode = effectiveNodeById(nodeId)
    setDatePicker(null)
    if (!sourceNode) return
    const removed = removeDateMark(sourceNode.text, mark)
    const doc = reconcileReferences(removed.doc, currentNodeList())
    const version = ++localVersion.current
    setPendingField(sourceNode.id, 'text', doc, version)
    setPendingFocus({ placementId, start: removed.caret, end: removed.caret, target: 'content' })
    commit(
      { op: 'editText', nodeId: sourceNode.id, text: doc, placementId },
      { placementId, start: removed.caret, end: removed.caret },
      { restore: false },
    )
  }

  function searchDateTag(mark: Extract<Mark, { kind: 'date' }>) {
    const q = mark.endDate && mark.endDate !== mark.date
      ? `${mark.date} - ${mark.endDate}`
      : `date:${mark.date}`
    updateQuery(q)
    setEditingPlacementId(null)
    setDateSuggest(null)
    setDatePicker(null)
  }

  function requestUploadForNode(nodeId: NodeId) {
    setMirrorMenuFor(null)
    uploadTargetNodeIdRef.current = nodeId
    fileInputRef.current?.click()
  }

  async function uploadFilesToNode(nodeId: NodeId, files: File[]) {
    if (!files.length) return
    for (const file of files) {
      try {
        const created = await uploadAttachment(nodeId, file)
        setAttachments(previous => [...previous, created])
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Upload failed')
      }
    }
  }

  async function handleResizeAttachment(attachmentId: string, width: number) {
    setAttachments(previous => previous.map(item => item.id === attachmentId ? { ...item, displayWidth: width } : item))
    try {
      const updated = await updateAttachmentWidth(attachmentId, width)
      setAttachments(previous => previous.map(item => item.id === attachmentId ? updated : item))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Resize failed')
    }
  }

  async function handleDeleteAttachment(attachmentId: string) {
    setAttachments(previous => previous.filter(item => item.id !== attachmentId))
    setLightboxAttachment(previous => previous?.id === attachmentId ? null : previous)
    try {
      await deleteAttachment(attachmentId)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Delete attachment failed')
    }
  }

  async function toggleStarPage() {
    if (currentPageStar) {
      setStarred(previous => previous.filter(item => item.id !== currentPageStar.id))
      try {
        await deleteStarred(currentPageStar.id)
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Unstar failed')
      }
      return
    }
    try {
      const created = await createStarred({ kind: 'page', placementId: root, query: '', label: '' })
      setStarred(previous => previous.some(item => item.id === created.id) ? previous : [...previous, created])
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Star page failed')
    }
  }

  async function toggleStarSearch() {
    const q = query.trim()
    if (!q) return
    if (currentSearchStar) {
      setStarred(previous => previous.filter(item => item.id !== currentSearchStar.id))
      try {
        await deleteStarred(currentSearchStar.id)
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Unstar search failed')
      }
      return
    }
    try {
      const created = await createStarred({ kind: 'search', placementId: root, query: q, label: '' })
      setStarred(previous => previous.some(item => item.id === created.id) ? previous : [...previous, created])
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Star search failed')
    }
  }

  function openStarredSearch(star: StarredItem) {
    const targetRoot = star.placementId ?? workspace.rootPlacementId
    if (targetRoot !== root) go(targetRoot)
    updateQuery(star.query)
  }

  async function commitRenameStar(starId: string, label: string) {
    setEditingStarId(null)
    const trimmed = label.trim()
    setStarred(previous => previous.map(item => item.id === starId ? { ...item, label: trimmed } : item))
    try {
      const updated = await renameStarred(starId, trimmed)
      setStarred(previous => previous.map(item => item.id === starId ? updated : item))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Rename failed')
    }
  }

  async function removeStar(starId: string) {
    setStarred(previous => previous.filter(item => item.id !== starId))
    try {
      await deleteStarred(starId)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unstar failed')
    }
  }

  function chooseInlineMirror(target: Node) {
    if (!mirrorTrigger) return
    const trigger = mirrorTrigger
    const sourceNode = effectiveNodeById(trigger.nodeId)
    const sourcePlacement = effectiveWorkspace.placements.find(p => p.id === trigger.placementId)
    if (!sourceNode || !sourcePlacement) {
      setMirrorTrigger(null)
      return
    }
    const text = sourceNode.text.text
    const start = Math.max(0, Math.min(trigger.tokenStart, text.length))
    let end = Math.max(start, Math.min(trigger.tokenEnd, text.length))
    if (text.slice(end, end + 2) === '))') end += 2
    const cleaned = text.slice(0, start) + text.slice(end)
    setMirrorTrigger(null)
    setEditorSuggestions(null)

    const hasOwnChildren = children(effectiveWorkspace, sourcePlacement.id).length > 0
    if (!cleaned.trim() && !hasOwnChildren) {
      const parentId = sourcePlacement.parentPlacementId ?? effectiveWorkspace.rootPlacementId
      const siblings = children(effectiveWorkspace, parentId)
      const index = siblings.findIndex(s => s.id === sourcePlacement.id)
      const rank = rankBetween(sourcePlacement.rank, siblings[index + 1]?.rank)
      commit(
        { op: 'createMirror', nodeId: target.id, parentPlacementId: parentId, rank },
        { placementId: parentId, start: 0, end: 0 },
      )
      commit(
        {
          op: 'deletePlacement',
          placementId: sourcePlacement.id,
          mode: 'location',
          beforeCursor: { placementId: sourcePlacement.id, start: 0, end: 0 },
        },
        { placementId: null, start: 0, end: 0 },
        { restore: false },
      )
      return
    }

    const nextDoc = reconcileReferences(applyTextEdit(sourceNode.text, cleaned), currentNodeList())
    const version = ++localVersion.current
    setPendingField(sourceNode.id, 'text', nextDoc, version)
    commit(
      {
        op: 'editText',
        nodeId: sourceNode.id,
        text: nextDoc,
        placementId: sourcePlacement.id,
        beforeCursor: { placementId: sourcePlacement.id, start, end },
      },
      { placementId: sourcePlacement.id, start, end: start },
      { restore: false },
    )
    const firstChild = children(effectiveWorkspace, sourcePlacement.id)[0]
    const rank = rankBetween(undefined, firstChild?.rank)
    commit(
      { op: 'createMirror', nodeId: target.id, parentPlacementId: sourcePlacement.id, rank },
      { placementId: sourcePlacement.id, start, end: start },
    )
  }

  function executeSlashCommand(commandId: SlashCommandId) {
    if (!slashTrigger) return
    const trigger = slashTrigger
    const sourceNode = effectiveNodeById(trigger.nodeId)
    const sourceRow = displayRows.find(r => r.placement.id === trigger.placementId)
    setSlashTrigger(null)
    let cleanedLength = sourceNode?.text.text.length ?? 0
    if (sourceNode) {
      const text = sourceNode.text.text
      const start = Math.max(0, Math.min(trigger.tokenStart, text.length))
      const end = Math.max(start, Math.min(trigger.tokenEnd, text.length))
      const cleaned = (text.slice(0, start) + text.slice(end)).replace(/\s+$/, '')
      cleanedLength = cleaned.length
      const nextDoc = reconcileReferences(applyTextEdit(sourceNode.text, cleaned), currentNodeList())
      const version = ++localVersion.current
      setPendingField(sourceNode.id, 'text', nextDoc, version)
      commit(
        {
          op: 'editText',
          nodeId: sourceNode.id,
          text: nextDoc,
          placementId: trigger.placementId,
          beforeCursor: { placementId: trigger.placementId, start, end },
        },
        { placementId: trigger.placementId, start: cleaned.length, end: cleaned.length },
        { restore: false },
      )
    }
    if (commandId === 'upload') {
      requestUploadForNode(trigger.nodeId)
    } else if (commandId === 'complete' && sourceNode) {
      commit({ op: 'toggleCompleted', nodeId: sourceNode.id }, { placementId: trigger.placementId, start: 0, end: 0 })
    } else if (commandId === 'board' && sourceNode) {
      commit(
        { op: 'setLayoutMode', nodeId: sourceNode.id, layoutMode: sourceNode.layoutMode === 'board' ? 'list' : 'board' },
        { placementId: trigger.placementId, start: 0, end: 0 },
      )
    } else if (commandId === 'codeBlock' && sourceRow) {
      toggleCodeBlockRow(sourceRow)
    } else if (commandId === 'date' && sourceNode) {
      const insertAt = cleanedLength
      setDatePicker({
        mode: 'insert',
        placementId: trigger.placementId,
        nodeId: trigger.nodeId,
        tokenStart: insertAt,
        tokenEnd: insertAt,
        initialDate: formatIsoDate(new Date()),
        rect: { left: trigger.rect.left, bottom: trigger.rect.bottom },
      })
    } else if (commandId === 'note' && sourceNode) {
      openNote(trigger.placementId, sourceNode)
    } else if (commandId === 'move' && sourceRow) {
      setMovePicker(sourceRow)
    } else if (commandId === 'mirror' && sourceRow) {
      setMirrorPicker(sourceRow)
    } else if (commandId === 'delete' && sourceRow) {
      removeOccurrence(sourceRow)
    }
  }

  function handlePasteLines(placementId: PlacementId, node: Node, lines: PastedLine[]) {
    if (lines.length < 2) return
    const latest = effectiveWorkspace
    const placement = latest.placements.find(p => p.id === placementId)
    if (!placement) return
    const parentId = placement.parentPlacementId ?? latest.rootPlacementId
    const siblings = children(latest, parentId)
    const index = siblings.findIndex(s => s.id === placementId)
    const nextSiblingRank = index >= 0 ? siblings[index + 1]?.rank : undefined
    const effective = effectiveNodeById(node.id) ?? node
    const replaceCurrent = effective.text.text.trim() === ''

    typing.current.boundary()
    setPicker(null)
    setMirrorTrigger(null)
    setSlashTrigger(null)
    setEditorSuggestions(null)

    enqueue(
      async () => {
        let lastResult: CommandResult | null = null
        let topPrevRank = placement.rank
        const stack: Array<{ indent: number; placementId: PlacementId; lastChildRank?: string }> = []

        let startIndex = 0
        if (replaceCurrent) {
          const firstDoc: RichText = { text: lines[0].text, marks: [] }
          lastResult = await saveCommand(
            { op: 'editText', nodeId: node.id, text: firstDoc, placementId },
            { placementId, start: lines[0].text.length, end: lines[0].text.length },
          )
          stack.push({ indent: lines[0].indent, placementId })
          startIndex = 1
        } else {
          stack.push({ indent: -1, placementId })
        }

        for (let i = startIndex; i < lines.length; i++) {
          const item = lines[i]
          while (stack.length > 0 && stack[stack.length - 1].indent >= item.indent) {
            stack.pop()
          }
          let targetParentId: PlacementId
          let rank: string
          if (stack.length === 0 || (stack.length === 1 && stack[0].indent < 0 && item.indent === 0)) {
            targetParentId = parentId
            rank = rankBetween(topPrevRank, nextSiblingRank)
            topPrevRank = rank
          } else {
            const parentEntry = stack[stack.length - 1]
            targetParentId = parentEntry.placementId
            rank = rankBetween(parentEntry.lastChildRank, undefined)
            parentEntry.lastChildRank = rank
          }
          const created = await saveCommand(
            {
              op: 'createPlacement',
              parentPlacementId: targetParentId,
              rank,
              text: { text: item.text, marks: [] },
            },
            { placementId: targetParentId, start: 0, end: 0 },
          )
          lastResult = created
          const createdId = created.cursor.placementId
          if (createdId) {
            stack.push({ indent: item.indent, placementId: createdId })
          }
        }
        return lastResult!
      },
      { upTo: localVersion.current, restore: true, target: 'content' },
    )
  }

  function startBulletDrag(event: ReactPointerEvent<HTMLAnchorElement>, placementId: PlacementId) {
    const source = event.currentTarget.closest<HTMLElement>('[data-testid="node-row"]')
    if (!source) return
    beginPointerDrag({
      kind: 'row',
      placementId,
      source,
      event,
      thresholdPx: 6,
      onDragActivated: () => {
        suppressBulletClickRef.current = placementId
      },
      getMove: target => resolveDrop(effectiveWorkspace, placementId, target),
      onDrop: (move, selection) => {
        suppressBulletClickRef.current = placementId
        setTimeout(() => {
          if (suppressBulletClickRef.current === placementId) suppressBulletClickRef.current = null
        }, 0)
        actionsRef.current?.movePlacement(placementId, move.parentPlacementId, move.rank, selection)
      },
    })
  }

  function moveRowToDestination(row: Row, destinationId: PlacementId) {
    const last = children(current.current, destinationId).filter(c => c.id !== row.placement.id).at(-1)
    const rank = rankBetween(last?.rank, undefined)
    setMovePicker(null)
    movePlacement(row.placement.id, destinationId, rank, { start: 0, end: 0 })
  }

  function clearSelection() {
    setSelectedIds(new Set())
    selectionAnchorRef.current = null
  }

  function selectRow(placementId: PlacementId, mode: 'toggle' | 'range') {
    if (mode === 'toggle') {
      selectionAnchorRef.current = placementId
      setSelectedIds(previous => {
        const next = new Set(previous)
        if (next.has(placementId)) next.delete(placementId)
        else next.add(placementId)
        return next
      })
      return
    }
    const anchor = selectionAnchorRef.current ?? editingPlacementId ?? placementId
    selectionAnchorRef.current = anchor
    const anchorIdx = displayRows.findIndex(r => r.placement.id === anchor)
    const targetIdx = displayRows.findIndex(r => r.placement.id === placementId)
    if (anchorIdx < 0 || targetIdx < 0) {
      setSelectedIds(new Set([placementId]))
      return
    }
    const lo = Math.min(anchorIdx, targetIdx)
    const hi = Math.max(anchorIdx, targetIdx)
    setSelectedIds(new Set(displayRows.slice(lo, hi + 1).map(r => r.placement.id)))
  }

  function topLevelSelectedRows(): Row[] {
    const selected = selectedIdsRef.current
    if (!selected.size) return []
    const byId = new Map<PlacementId, Placement>(effectiveWorkspace.placements.map(p => [p.id, p]))
    return displayRows.filter(row => {
      if (!selected.has(row.placement.id)) return false
      let parentId = row.placement.parentPlacementId
      while (parentId) {
        if (selected.has(parentId)) return false
        parentId = byId.get(parentId)?.parentPlacementId ?? null
      }
      return true
    })
  }

  function batchCompleteSelected() {
    const rows = displayRows.filter(row => selectedIdsRef.current.has(row.placement.id))
    if (!rows.length) return
    const uniqueNodes = new Map<NodeId, Node>()
    for (const row of rows) uniqueNodes.set(row.node.id, effectiveNodeById(row.node.id) ?? row.node)
    const allCompleted = [...uniqueNodes.values()].every(node => Boolean(node.completedAt))
    for (const node of uniqueNodes.values()) {
      if (allCompleted ? Boolean(node.completedAt) : !node.completedAt) {
        commit({ op: 'toggleCompleted', nodeId: node.id }, { placementId: null, start: 0, end: 0 }, { restore: false })
      }
    }
  }

  function batchIndentSelected() {
    const rows = topLevelSelectedRows()
    if (!rows.length) return
    const latest = effectiveWorkspace
    const byParent = new Map<PlacementId, Row[]>()
    for (const row of rows) {
      const parentId = row.placement.parentPlacementId ?? latest.rootPlacementId
      const list = byParent.get(parentId) ?? []
      list.push(row)
      byParent.set(parentId, list)
    }
    for (const [parentId, group] of byParent.entries()) {
      const siblings = children(latest, parentId)
      const firstIdx = siblings.findIndex(s => s.id === group[0].placement.id)
      let targetPrev: Placement | undefined
      for (let i = firstIdx - 1; i >= 0; i--) {
        if (!selectedIdsRef.current.has(siblings[i].id)) {
          targetPrev = siblings[i]
          break
        }
      }
      if (!targetPrev) continue
      let lastRank = children(latest, targetPrev.id).filter(c => !selectedIdsRef.current.has(c.id)).at(-1)?.rank
      for (const row of group) {
        const rank = rankBetween(lastRank, undefined)
        lastRank = rank
        commit(
          { op: 'movePlacement', placementId: row.placement.id, parentPlacementId: targetPrev.id, rank },
          { placementId: null, start: 0, end: 0 },
          { restore: false },
        )
      }
    }
  }

  function batchOutdentSelected() {
    const rows = topLevelSelectedRows()
    if (!rows.length) return
    const latest = effectiveWorkspace
    const byParent = new Map<PlacementId, Row[]>()
    for (const row of rows) {
      const parentId = row.placement.parentPlacementId ?? latest.rootPlacementId
      const list = byParent.get(parentId) ?? []
      list.push(row)
      byParent.set(parentId, list)
    }
    for (const [parentId, group] of byParent.entries()) {
      const parentPlacement = latest.placements.find(p => p.id === parentId)
      const grandparent = parentPlacement?.parentPlacementId
      if (!parentPlacement || !grandparent) continue
      const grandSiblings = children(latest, grandparent)
      const parentIndex = grandSiblings.findIndex(s => s.id === parentId)
      const nextSiblingRank = parentIndex >= 0 ? grandSiblings[parentIndex + 1]?.rank : undefined
      let prevRank: string | undefined = parentPlacement.rank
      for (const row of group) {
        const rank = rankBetween(prevRank, nextSiblingRank)
        prevRank = rank
        commit(
          { op: 'movePlacement', placementId: row.placement.id, parentPlacementId: grandparent, rank },
          { placementId: null, start: 0, end: 0 },
          { restore: false },
        )
      }
    }
  }

  function toggleCodeBlockRow(row: Row) {
    setMirrorMenuFor(null)
    const currentNode = effectiveNodeById(row.node.id) ?? row.node
    if (currentNode.layoutMode !== 'code') {
      const version = ++localVersion.current
      setPendingLayoutMode(currentNode.id, 'code', version)
      const end = currentNode.text.text.length
      setPendingFocus({ placementId: row.placement.id, start: end, end, target: 'content' })
      commit(
        { op: 'setLayoutMode', nodeId: currentNode.id, layoutMode: 'code' },
        { placementId: row.placement.id, start: end, end },
      )
      return
    }
    const lines = currentNode.text.text.split('\n')
    const version = ++localVersion.current
    setPendingLayoutMode(currentNode.id, 'list', version)
    if (lines.length <= 1) {
      const end = currentNode.text.text.length
      setPendingFocus({ placementId: row.placement.id, start: end, end, target: 'content' })
      commit(
        { op: 'setLayoutMode', nodeId: currentNode.id, layoutMode: 'list' },
        { placementId: row.placement.id, start: end, end },
      )
      return
    }
    const firstDoc: RichText = { text: lines[0], marks: [] }
    setPendingField(currentNode.id, 'text', firstDoc, version)
    const latest = effectiveWorkspace
    const parentId = row.placement.parentPlacementId ?? latest.rootPlacementId
    const siblings = children(latest, parentId)
    const index = siblings.findIndex(s => s.id === row.placement.id)
    const nextSiblingRank = index >= 0 ? siblings[index + 1]?.rank : undefined
    typing.current.boundary()
    enqueue(
      async () => {
        await saveCommand(
          { op: 'editText', nodeId: currentNode.id, text: firstDoc, placementId: row.placement.id },
          { placementId: row.placement.id, start: lines[0].length, end: lines[0].length },
        )
        let lastResult = await saveCommand(
          { op: 'setLayoutMode', nodeId: currentNode.id, layoutMode: 'list' },
          { placementId: row.placement.id, start: lines[0].length, end: lines[0].length },
        )
        let prevRank = row.placement.rank
        for (const lineText of lines.slice(1)) {
          const rank = rankBetween(prevRank, nextSiblingRank)
          prevRank = rank
          lastResult = await saveCommand(
            {
              op: 'createPlacement',
              parentPlacementId: parentId,
              rank,
              text: { text: lineText, marks: [] },
            },
            { placementId: parentId, start: 0, end: 0 },
          )
        }
        return lastResult
      },
      { upTo: version, restore: true, target: 'content' },
    )
  }

  function batchConvertToCodeBlock() {
    const rows = topLevelSelectedRows()
    if (!rows.length) return
    const combinedText = rows
      .map(row => (effectiveNodeById(row.node.id) ?? row.node).text.text)
      .join('\n')
    const first = rows[0]
    const rest = rows.slice(1)
    const nextDoc: RichText = { text: combinedText, marks: [] }
    const version = ++localVersion.current
    clearSelection()
    setPendingField(first.node.id, 'text', nextDoc, version)
    setPendingLayoutMode(first.node.id, 'code', version)
    typing.current.boundary()
    enqueue(
      async () => {
        await saveCommand(
          { op: 'editText', nodeId: first.node.id, text: nextDoc, placementId: first.placement.id },
          { placementId: first.placement.id, start: combinedText.length, end: combinedText.length },
        )
        let lastResult = await saveCommand(
          { op: 'setLayoutMode', nodeId: first.node.id, layoutMode: 'code' },
          { placementId: first.placement.id, start: combinedText.length, end: combinedText.length },
        )
        for (const extra of rest) {
          lastResult = await saveCommand(
            {
              op: 'deletePlacement',
              placementId: extra.placement.id,
              mode: 'location',
              beforeCursor: { placementId: extra.placement.id, start: 0, end: 0 },
            },
            { placementId: first.placement.id, start: combinedText.length, end: combinedText.length },
          )
        }
        return {
          snapshot: lastResult.snapshot,
          cursor: { placementId: first.placement.id, start: combinedText.length, end: combinedText.length },
        }
      },
      { upTo: version, restore: true, target: 'content' },
    )
  }

  function batchDeleteSelected() {
    const rows = topLevelSelectedRows()
    if (!rows.length) return
    clearSelection()
    for (const row of rows) {
      commit(
        {
          op: 'deletePlacement',
          placementId: row.placement.id,
          mode: 'location',
          beforeCursor: { placementId: row.placement.id, start: 0, end: 0 },
        },
        { placementId: null, start: 0, end: 0 },
        { restore: false },
      )
    }
  }

  function chooseReference(target: Node) {
    if (!picker) return
    const sourceNode = effectiveNodeById(picker.nodeId)
    if (!sourceNode) return
    const end = Math.max(picker.tokenStart, Math.min(picker.tokenEnd, sourceNode.text.text.length))
    const inserted = insertReference(sourceNode.text, picker.tokenStart, end, target.id, target.text.text || 'Untitled')
    const doc = reconcileReferences(inserted.doc, currentNodeList())
    const version = ++localVersion.current
    setPendingField(sourceNode.id, 'text', doc, version)
    const cursor: Cursor = { placementId: picker.placementId, start: inserted.caret, end: inserted.caret }
    setPicker(null)
    setEditorSuggestions(null)
    setPendingFocus({ placementId: picker.placementId, start: inserted.caret, end: inserted.caret, target: 'content' })
    commit(
      {
        op: 'editText',
        nodeId: sourceNode.id,
        text: doc,
        placementId: picker.placementId,
        beforeCursor: { placementId: picker.placementId, start: picker.tokenStart, end },
      },
      cursor,
      { focusSelection: { start: inserted.caret, end: inserted.caret } },
    )
  }

  function handleTextInput(placementId: PlacementId, node: Node, value: string, before: { start: number; end: number } | undefined, after: { start: number; end: number }) {
    const effective = effectiveNodeById(node.id) ?? node
    if (effective.layoutMode !== 'code' && value === '```') {
      const emptyDoc: RichText = { text: '', marks: [] }
      const textVersion = ++localVersion.current
      const el = contentFor(placementId)
      if (el) el.textContent = ''
      setPendingField(node.id, 'text', emptyDoc, textVersion)
      setEditorSuggestions(null)
      setPicker(null)
      setMirrorTrigger(null)
      setSlashTrigger(null)
      setPendingFocus({ placementId, start: 0, end: 0, target: 'content' })
      commit(
        {
          op: 'editText',
          nodeId: node.id,
          text: emptyDoc,
          placementId,
          beforeCursor: { placementId, start: 0, end: effective.text.text.length },
        },
        { placementId, start: 0, end: 0 },
        { restore: false },
      )
      const layoutVersion = ++localVersion.current
      setPendingLayoutMode(node.id, 'code', layoutVersion)
      commit(
        { op: 'setLayoutMode', nodeId: node.id, layoutMode: 'code' },
        { placementId, start: 0, end: 0 },
        { focusSelection: { start: 0, end: 0 } },
      )
      return
    }
    const oldDoc = effective.text
    let nextBase = applyTextEdit(oldDoc, value)
    const diff = diffText(oldDoc.text, value)
    const pendingFmt = pendingFormatsRef.current
    if (pendingFmt && pendingFmt.placementId === placementId && pendingFmt.kinds.size > 0 && diff.newEnd > diff.start && diff.start === pendingFmt.offset) {
      for (const kind of pendingFmt.kinds) {
        nextBase = toggleFormat(nextBase, kind, diff.start, diff.newEnd)
      }
      pendingFormatsRef.current = { placementId, offset: diff.newEnd, kinds: pendingFmt.kinds }
    } else if (pendingFmt && pendingFmt.placementId === placementId) {
      pendingFormatsRef.current = null
    }
    const version = ++localVersion.current
    const group = typing.current.next(node.id, 'text')
    const nextDoc = reconcileReferences(nextBase, currentNodeList())
    setPendingField(node.id, 'text', nextDoc, version)
    const beforeCursor: Cursor = {
      placementId,
      start: before?.start ?? diff.start,
      end: before?.end ?? diff.oldEnd,
    }
    const afterCursor: Cursor = { placementId, start: after.start, end: after.end }
    commitTyping(
      node.id,
      'text',
      group,
      {
        op: 'editText',
        nodeId: node.id,
        text: nextDoc,
        placementId,
        typingGroup: group,
        beforeCursor,
      },
      afterCursor,
      version,
    )
  }

  function handleNoteInput(placementId: PlacementId, node: Node, value: string, after: { start: number; end: number }) {
    const effective = effectiveNodeById(node.id) ?? node
    const oldNote = effective.note
    const nextNote = applyTextEdit(oldNote, value)
    const diff = diffText(oldNote.text, value)
    const version = ++localVersion.current
    const group = typing.current.next(node.id, 'note')
    setPendingField(node.id, 'note', nextNote, version)
    const beforeCursor: Cursor = { placementId, start: diff.start, end: diff.oldEnd }
    const afterCursor: Cursor = { placementId, start: after.start, end: after.end }
    commitTyping(
      node.id,
      'note',
      group,
      {
        op: 'editNote',
        nodeId: node.id,
        note: nextNote,
        placementId,
        typingGroup: group,
        beforeCursor,
      },
      afterCursor,
      version,
    )
  }

  function openNote(placementId: PlacementId, node: Node) {
    typing.current.boundary()
    const focusedContent = document.activeElement instanceof HTMLElement
      ? document.activeElement.closest('[data-testid="node-content"]')
      : null
    if (focusedContent) noteReturn.current.set(placementId, selectionOffset().start)
    setOpenNotes(previous => new Set(previous).add(placementId))
    const end = node.note.text.length
    setPendingFocus({ placementId, start: end, end, target: 'note' })
  }

  function closeNote(placementId: PlacementId, node: Node) {
    typing.current.boundary()
    setOpenNotes(previous => {
      if (!previous.has(placementId)) return previous
      const next = new Set(previous)
      next.delete(placementId)
      return next
    })
    const offset = noteReturn.current.get(placementId) ?? node.text.text.length
    setPendingFocus({ placementId, start: offset, end: offset, target: 'content' })
  }

  function navigateFromNote(placementId: PlacementId, node: Node, direction: 'up' | 'down' | 'left' | 'right', column: number) {
    typing.current.boundary()
    const effective = effectiveNodeById(node.id) ?? node
    const closeEmptyNote = () => {
      setOpenNotes(previous => {
        if (!previous.has(placementId)) return previous
        const next = new Set(previous)
        next.delete(placementId)
        return next
      })
    }
    if (direction === 'up' || direction === 'left') {
      closeEmptyNote()
      const titleLen = effective.text.text.length
      const targetOffset = direction === 'left' ? titleLen : Math.min(column, titleLen)
      restoreCaret(placementId, targetOffset, targetOffset)
      return
    }
    const index = displayRows.findIndex(candidate => candidate.placement.id === placementId)
    const nextRow = index >= 0 ? displayRows[index + 1] : undefined
    if (!nextRow) return
    closeEmptyNote()
    const nextNode = effectiveNodeById(nextRow.node.id) ?? nextRow.node
    const nextText = nextNode.text.text
    if (direction === 'right') {
      restoreCaret(nextRow.placement.id, 0, 0)
      return
    }
    const firstLineEnd = nextNode.layoutMode === 'code'
      ? (nextText.indexOf('\n') >= 0 ? nextText.indexOf('\n') : nextText.length)
      : nextText.length
    const targetOffset = Math.min(column, firstLineEnd)
    restoreCaret(nextRow.placement.id, targetOffset, targetOffset)
  }

  function applyFormat(selection: ToolbarSelection, kind: FormatKind) {
    const node = effectiveNodeById(selection.nodeId)
    if (!node) return
    const doc = toggleFormat(node.text, kind, selection.start, selection.end)
    const version = ++localVersion.current
    setPendingField(node.id, 'text', doc, version)
    const cursor: Cursor = { placementId: selection.placementId, start: selection.start, end: selection.start }
    commit(
      { op: 'editText', nodeId: node.id, text: doc, placementId: selection.placementId },
      cursor,
      { target: 'content', focusSelection: { start: selection.start, end: selection.end }, preserveSelection: true },
    )
  }

  function applyLinkSelection(selection: ToolbarSelection, href: string | null) {
    const node = effectiveNodeById(selection.nodeId)
    if (!node) return
    const doc = applyLink(node.text, selection.start, selection.end, href)
    if (!doc) return
    const version = ++localVersion.current
    setPendingField(node.id, 'text', doc, version)
    const cursor: Cursor = { placementId: selection.placementId, start: selection.start, end: selection.start }
    commit(
      { op: 'editText', nodeId: node.id, text: doc, placementId: selection.placementId },
      cursor,
      { target: 'content', focusSelection: { start: selection.start, end: selection.end }, preserveSelection: true },
    )
  }

  function updateEditorSuggestions(placementId: PlacementId, text: string, caret: number) {
    if (linkQuery(text, caret) || mirrorQuery(text, caret) || slashQuery(text, caret)) {
      setEditorSuggestions(previous => previous?.placementId === placementId ? null : previous)
      return
    }
    const token = trailingToken(text.slice(0, caret))
    if (!token) {
      setEditorSuggestions(previous => previous?.placementId === placementId ? null : previous)
      return
    }
    const items = suggestionsFor(effectiveWorkspace, token.kind, token.prefix)
      .filter(item => item.slice(1).toLowerCase() !== token.prefix.toLowerCase())
    if (!items.length) {
      setEditorSuggestions(previous => previous?.placementId === placementId ? null : previous)
      return
    }
    const rect = selectionRect()
    const anchor = rect ? { left: rect.left, bottom: rect.bottom } : undefined
    setEditorSuggestions(previous => {
      if (previous
        && previous.placementId === placementId
        && previous.start === token.start
        && previous.end === token.end
        && previous.items.join('\0') === items.join('\0')) {
        return anchor ? { ...previous, rect: anchor } : previous
      }
      return { placementId, start: token.start, end: token.end, items, index: 0, rect: anchor }
    })
  }

  function applyEditorSuggestion(row: Row, suggestion: string) {
    const active = editorSuggestions
    if (!active || active.placementId !== row.placement.id) return
    const sourceNode = effectiveNodeById(row.node.id) ?? row.node
    const content = document.getElementById('item-' + row.placement.id)?.querySelector<HTMLElement>('[data-testid="node-content"]')
    const text = content?.textContent ?? sourceNode.text.text
    const start = Math.max(0, Math.min(active.start, text.length))
    const end = Math.max(start, Math.min(active.end, text.length))
    const nextText = text.slice(0, start) + suggestion + text.slice(end)
    const doc = reconcileReferences(applyTextEdit(sourceNode.text, nextText), currentNodeList())
    const caret = start + suggestion.length
    const version = ++localVersion.current
    setPendingField(sourceNode.id, 'text', doc, version)
    setEditorSuggestions(null)
    setPendingFocus({ placementId: row.placement.id, start: caret, end: caret, target: 'content' })
    commit(
      {
        op: 'editText',
        nodeId: sourceNode.id,
        text: doc,
        placementId: row.placement.id,
        beforeCursor: { placementId: row.placement.id, start, end },
      },
      { placementId: row.placement.id, start: caret, end: caret },
      { focusSelection: { start: caret, end: caret } },
    )
  }

  function pickSuggestion(placementId: PlacementId, item: string) {
    const row = displayRows.find(candidate => candidate.placement.id === placementId)
    if (row) applyEditorSuggestion(row, item)
  }

  function addFilterToken(token: string) {
    updateQuery(previous => {
      const trimmed = previous.trim()
      if (!trimmed) return token
      const tokens = trimmed.split(/\s+/)
      if (tokens.some(item => item.toLowerCase() === token.toLowerCase())) return previous
      return trimmed + ' ' + token
    })
    setEditorSuggestions(null)
  }

  function toggleTagFilter(token: string) {
    updateQuery(previous => toggleQueryToken(previous, token))
    setEditingPlacementId(null)
    setEditorSuggestions(null)
    setPicker(null)
    setMirrorMenuFor(null)
  }

  function addChild(parentId: PlacementId) {
    const last = children(current.current, parentId).at(-1)
    const rank = rankBetween(last?.rank, undefined)
    commit({ op: 'createPlacement', parentPlacementId: parentId, rank }, { placementId: parentId, start: 0, end: 0 })
  }

  function movePlacement(placementId: PlacementId, parentPlacementId: PlacementId, rank: string, selection: DragSelection) {
    commit({ op: 'movePlacement', placementId, parentPlacementId, rank }, {
      placementId,
      start: selection.start,
      end: selection.end,
    })
  }

  function nodeDescendants(nodeId: NodeId): Set<NodeId> {
    const result = new Set<NodeId>([nodeId])
    const byParent = new Map<NodeId, NodeId[]>()
    for (const edge of effectiveWorkspace.edges) {
      const list = byParent.get(edge.parentNodeId) ?? []
      list.push(edge.childNodeId)
      byParent.set(edge.parentNodeId, list)
    }
    const queue = [nodeId]
    while (queue.length) {
      const id = queue.pop()!
      for (const child of byParent.get(id) ?? []) {
        if (result.has(child)) continue
        result.add(child)
        queue.push(child)
      }
    }
    const byPlacement = new Map<PlacementId, PlacementId[]>()
    for (const placement of effectiveWorkspace.placements) {
      if (!placement.parentPlacementId) continue
      const list = byPlacement.get(placement.parentPlacementId) ?? []
      list.push(placement.id)
      byPlacement.set(placement.parentPlacementId, list)
    }
    const stack = effectiveWorkspace.placements.filter(placement => placement.nodeId === nodeId).map(placement => placement.id)
    const seen = new Set<PlacementId>()
    while (stack.length) {
      const placementId = stack.pop()!
      if (seen.has(placementId)) continue
      seen.add(placementId)
      for (const childId of byPlacement.get(placementId) ?? []) {
        const child = effectiveWorkspace.placements.find(placement => placement.id === childId)
        if (child?.nodeId) result.add(child.nodeId)
        stack.push(childId)
      }
    }
    return result
  }

  function mirrorDestinations(sourceNodeId: NodeId) {
    const forbidden = nodeDescendants(sourceNodeId)
    const result: Array<{ id: PlacementId; label: string }> = [{ id: effectiveWorkspace.rootPlacementId, label: 'Home' }]
    const seen = new Set<PlacementId>()
    const walk = (parentId: PlacementId, names: string[]) => {
      for (const placement of children(effectiveWorkspace, parentId)) {
        if (seen.has(placement.id)) continue
        seen.add(placement.id)
        const node = placement.nodeId ? effectiveNodes.get(placement.nodeId) : undefined
        if (!node) continue
        const pathNames = [...names, node.text.text || 'Untitled']
        if (!forbidden.has(node.id)) result.push({ id: placement.id, label: ['Home', ...pathNames].join(' / ') })
        walk(placement.id, pathNames)
      }
    }
    walk(effectiveWorkspace.rootPlacementId, [])
    return result
  }

  function openMirrorPicker(row: Row) {
    setMirrorMenuFor(null)
    setMirrorPicker(row)
  }

  function detachMirrorRow(row: Row) {
    setMirrorMenuFor(null)
    commit({ op: 'detachMirror', placementId: row.placement.id }, { placementId: row.placement.id, start: 0, end: 0 })
  }

  function removeOccurrence(row: Row) {
    setMirrorMenuFor(null)
    const index = displayRows.findIndex(item => item.placement.id === row.placement.id)
    const previous = index > 0 ? displayRows[index - 1] : undefined
    const caret = previous
      ? { placementId: previous.placement.id, start: previous.node.text.text.length, end: previous.node.text.text.length }
      : { placementId: null, start: 0, end: 0 }
    commit({
      op: 'deletePlacement',
      placementId: row.placement.id,
      mode: 'location',
      beforeCursor: { placementId: row.placement.id, start: 0, end: 0 },
    }, caret)
  }

  function confirmDeleteAll(row: Row) {
    setMirrorMenuFor(null)
    setConfirmDelete(row)
  }

  function deleteAllMirrors(row: Row) {
    setConfirmDelete(null)
    const forbidden = nodeDescendants(row.node.id)
    const index = displayRows.findIndex(item => item.placement.id === row.placement.id)
    const next = displayRows.slice(index + 1).find(candidate => !forbidden.has(candidate.node.id))
      ?? displayRows.slice(0, Math.max(0, index)).reverse().find(candidate => !forbidden.has(candidate.node.id))
    const caret = next
      ? { placementId: next.placement.id, start: next.node.text.text.length, end: next.node.text.text.length }
      : { placementId: null, start: 0, end: 0 }
    commit({
      op: 'deletePlacement',
      placementId: row.placement.id,
      mode: 'allMirrors',
      beforeCursor: { placementId: row.placement.id, start: 0, end: 0 },
    }, caret)
  }

  function createMirrorAt(row: Row, destinationId: PlacementId) {
    const last = children(current.current, destinationId).at(-1)
    const rank = rankBetween(last?.rank, undefined)
    setMirrorPicker(null)
    commit({ op: 'createMirror', nodeId: row.node.id, parentPlacementId: destinationId, rank }, {
      placementId: row.placement.id,
      start: 0,
      end: 0,
    })
  }

  function toggleBoard() {
    if (!rootNode) return
    commit(
      { op: 'setLayoutMode', nodeId: rootNode.id, layoutMode: rootNode.layoutMode === 'board' ? 'list' : 'board' },
      { placementId: root, start: 0, end: 0 },
    )
  }

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>, placementId: PlacementId, kind: 'row' | 'card') {
    const handle = event.currentTarget
    const source = kind === 'card'
      ? handle.closest<HTMLElement>('.board-card') ?? handle.closest<HTMLElement>('[data-testid="node-row"]')
      : handle.closest<HTMLElement>('[data-testid="node-row"]')
    if (!source) return
    beginPointerDrag({
      kind,
      placementId,
      source,
      event,
      getMove: target => resolveDrop(effectiveWorkspace, placementId, target),
      onDrop: (move, selection) => actionsRef.current?.movePlacement(placementId, move.parentPlacementId, move.rank, selection),
    })
  }

  function rowCommand(event: KeyboardEvent<HTMLDivElement>, row: Row, composing: boolean, currentText: string) {
    if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    const { placement } = row
    const node = effectiveNodeById(row.node.id) ?? row.node
    const selection = selectionOffset()
    const key = event.key.toLowerCase()

    if (mirrorTrigger && mirrorTrigger.placementId === placement.id && !(event.metaKey || event.ctrlKey)) {
      const candidates = inlineMirrorCandidates
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (candidates.length) {
          const delta = event.key === 'ArrowDown' ? 1 : -1
          setMirrorTrigger(previous => previous ? { ...previous, active: (Math.min(previous.active, candidates.length - 1) + delta + candidates.length) % candidates.length } : previous)
        }
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const target = candidates[activeMirrorIndex]?.node
        if (target) chooseInlineMirror(target)
        else setMirrorTrigger(null)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setMirrorTrigger(null)
        return
      }
    }

    if (slashTrigger && slashTrigger.placementId === placement.id && !(event.metaKey || event.ctrlKey)) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (slashCommands.length) {
          const delta = event.key === 'ArrowDown' ? 1 : -1
          setSlashTrigger(previous => previous ? { ...previous, active: (Math.min(previous.active, slashCommands.length - 1) + delta + slashCommands.length) % slashCommands.length } : previous)
        }
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const picked = slashCommands[activeSlashIndex]
        if (picked) executeSlashCommand(picked.id)
        else setSlashTrigger(null)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setSlashTrigger(null)
        return
      }
    }

    if (selectedIdsRef.current.size > 0) {
      if (event.key === 'Escape') {
        event.preventDefault()
        clearSelection()
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault()
        batchCompleteSelected()
        return
      }
      if (event.key === 'Tab') {
        event.preventDefault()
        if (event.shiftKey) batchOutdentSelected()
        else batchIndentSelected()
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key === 'Backspace') {
        event.preventDefault()
        batchDeleteSelected()
        return
      }
    }

    if (picker && picker.placementId === placement.id && !(event.metaKey || event.ctrlKey)) {
      const candidates = linkCandidates(currentNodeList(), picker.nodeId, picker.query)
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (candidates.length) {
          const delta = event.key === 'ArrowDown' ? 1 : -1
          setPicker(previous => previous ? { ...previous, active: (Math.min(previous.active, candidates.length - 1) + delta + candidates.length) % candidates.length } : previous)
        }
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const target = candidates[activePickerIndex]
        if (target) chooseReference(target)
        else setPicker(null)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setPicker(null)
        return
      }
    }

    if (dateSuggest && dateSuggest.placementId === placement.id && !(event.metaKey || event.ctrlKey)) {
      if (event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault()
        acceptDateSuggestion(dateSuggest)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDateSuggest(null)
        return
      }
      if (event.key === 'Enter') {
        setDateSuggest(null)
      }
    }

    if (editorSuggestions && editorSuggestions.placementId === placement.id && !(event.metaKey || event.ctrlKey)) {
      const items = editorSuggestions.items
      if (event.key === 'Escape') {
        event.preventDefault()
        setEditorSuggestions(null)
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (items.length) {
          const currentIndex = Math.min(editorSuggestions.index, items.length - 1)
          const step = event.key === 'ArrowDown' ? 1 : -1
          setEditorSuggestions({ ...editorSuggestions, index: (currentIndex + step + items.length) % items.length })
        }
        return
      }
      if (((event.key === 'Enter' && !event.shiftKey && !event.altKey) || (event.key === 'Tab' && !event.shiftKey)) && items.length) {
        event.preventDefault()
        applyEditorSuggestion(row, items[Math.min(editorSuggestions.index, items.length - 1)] ?? items[0])
        return
      }
    }

    if ((event.metaKey || event.ctrlKey) && event.altKey && (event.code === 'Digit6' || event.key === '6')) {
      event.preventDefault()
      toggleCodeBlockRow(row)
      return
    }

    if (
      ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && ['b', 'i', 'u'].includes(key))
      || ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && key === 'c')
    ) {
      event.preventDefault()
      const kind: FormatKind = key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'u' ? 'underline' : 'code'
      if (selection.start === selection.end) {
        const prev = pendingFormatsRef.current
        const nextKinds = prev && prev.placementId === placement.id && prev.offset === selection.start
          ? new Set(prev.kinds)
          : new Set<FormatKind>()
        if (nextKinds.has(kind)) nextKinds.delete(kind)
        else nextKinds.add(kind)
        pendingFormatsRef.current = nextKinds.size
          ? { placementId: placement.id, offset: selection.start, kinds: nextKinds }
          : null
        return
      }
      pendingFormatsRef.current = null
      applyFormat({ placementId: placement.id, nodeId: node.id, start: selection.start, end: selection.end }, kind)
      return
    }
    if (event.key === 'Enter' && event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      openNote(placement.id, node)
      return
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      commit({ op: 'toggleCompleted', nodeId: node.id }, { placementId: placement.id, start: selection.start, end: selection.start })
      return
    }
    if (node.layoutMode === 'code') {
      const replaceCodeText = (nextText: string, nextCaret: number) => {
        const el = contentFor(placement.id)
        if (el) syncPlainContentDom(el, nextText, true)
        restoreCaret(placement.id, nextCaret, nextCaret)
        handleTextInput(placement.id, node, nextText, selection, { start: nextCaret, end: nextCaret })
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        if (selection.start === selection.end && selection.start === currentText.length && currentText.endsWith('\n\n')) {
          const trimmed = currentText.slice(0, -2)
          const trimmedDoc: RichText = { text: trimmed, marks: [] }
          const el = contentFor(placement.id)
          if (el) syncPlainContentDom(el, trimmed, true)
          const version = ++localVersion.current
          setPendingField(node.id, 'text', trimmedDoc, version)
          const latest = effectiveWorkspace
          const hasChildren = children(latest, placement.id).length > 0
          const parentId = placement.collapsed || !hasChildren ? placement.parentPlacementId ?? latest.rootPlacementId : placement.id
          const siblings = children(latest, parentId)
          const idx = siblings.findIndex(sibling => sibling.id === placement.id)
          const beforeRank = parentId === placement.id ? undefined : siblings[idx]?.rank
          const afterRank = parentId === placement.id ? siblings[0]?.rank : siblings[idx + 1]?.rank
          const rank = rankBetween(beforeRank, afterRank)
          const newPlacementId = `p_local_${crypto.randomUUID()}` as PlacementId
          const newNodeId = `n_local_${crypto.randomUUID()}` as NodeId
          const optimisticSplit: OptimisticSplit = {
            newPlacementId,
            newNodeId,
            sourcePlacementId: placement.id,
            sourceNodeId: node.id,
            parentPlacementId: parentId,
            rank,
            offset: trimmed.length,
            version,
            leftDoc: trimmedDoc,
            rightDoc: { text: '', marks: [] },
          }
          addOptimisticSplit(optimisticSplit)
          if (queryRef.current.trim()) {
            setCreatedInSearchIds(previous => {
              const next = new Set(previous)
              next.add(newPlacementId)
              return next
            })
            setEditingPlacementId(newPlacementId)
          }
          setPendingFocus({ placementId: newPlacementId, start: 0, end: 0, target: 'content' })
          commit(
            { op: 'editText', nodeId: node.id, text: trimmedDoc, placementId: placement.id },
            { placementId: placement.id, start: trimmed.length, end: trimmed.length },
            { restore: false },
          )
          commit(
            { op: 'splitPlacement', placementId: placement.id, offset: trimmed.length, parentPlacementId: parentId, rank, newNodeId, newPlacementId },
            { placementId: placement.id, start: trimmed.length, end: trimmed.length },
            { splitPlacementId: newPlacementId },
          )
          return
        }
        const nextText = currentText.slice(0, selection.start) + '\n' + currentText.slice(selection.end)
        replaceCodeText(nextText, selection.start + 1)
        return
      }
      if (event.key === 'Tab') {
        event.preventDefault()
        if (!event.shiftKey) {
          const nextText = currentText.slice(0, selection.start) + '  ' + currentText.slice(selection.end)
          replaceCodeText(nextText, selection.start + 2)
        } else {
          const lineStart = currentText.lastIndexOf('\n', Math.max(0, selection.start - 1)) + 1
          const linePrefix = currentText.slice(lineStart)
          const remove = linePrefix.startsWith('  ') ? 2 : (linePrefix.startsWith(' ') || linePrefix.startsWith('\t') ? 1 : 0)
          if (remove > 0) {
            const nextText = currentText.slice(0, lineStart) + currentText.slice(lineStart + remove)
            const nextCaret = Math.max(lineStart, selection.start - remove)
            replaceCodeText(nextText, nextCaret)
          }
        }
        return
      }
      if (event.key === 'Backspace' && selection.start === 0 && selection.end === 0 && !currentText) {
        event.preventDefault()
        const version = ++localVersion.current
        setPendingLayoutMode(node.id, 'list', version)
        commit(
          { op: 'setLayoutMode', nodeId: node.id, layoutMode: 'list' },
          { placementId: placement.id, start: 0, end: 0 },
        )
        return
      }
      if (event.key === 'ArrowUp' && !event.shiftKey && currentText.slice(0, selection.start).includes('\n')) {
        return
      }
      if (event.key === 'ArrowDown' && !event.shiftKey && currentText.slice(selection.end).includes('\n')) {
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      const offset = selection.start
      const text = currentText || node.text.text
      const latest = effectiveWorkspace
      const hasChildren = children(latest, placement.id).length > 0
      const atEnd = offset === text.length
      const parentId = placement.collapsed || !hasChildren || !atEnd ? placement.parentPlacementId ?? latest.rootPlacementId : placement.id
      const siblings = children(latest, parentId)
      const index = siblings.findIndex(sibling => sibling.id === placement.id)
      const before = parentId === placement.id ? undefined : siblings[index]?.rank
      const after = parentId === placement.id ? siblings[0]?.rank : siblings[index + 1]?.rank
      const rank = rankBetween(before, after)
      const newPlacementId = `p_local_${crypto.randomUUID()}` as PlacementId
      const newNodeId = `n_local_${crypto.randomUUID()}` as NodeId
      const doc = node.text.text === text ? node.text : applyTextEdit(node.text, text)
      const [leftDoc, rightDoc] = splitRichText(doc, offset)
      const optimisticSplit: OptimisticSplit = {
        newPlacementId,
        newNodeId,
        sourcePlacementId: placement.id,
        sourceNodeId: node.id,
        parentPlacementId: parentId,
        rank,
        offset,
        version: localVersion.current,
        leftDoc,
        rightDoc,
      }
      addOptimisticSplit(optimisticSplit)
      if (queryRef.current.trim()) {
        setCreatedInSearchIds(previous => {
          const next = new Set(previous)
          next.add(newPlacementId)
          return next
        })
        setEditingPlacementId(newPlacementId)
      }
      setPendingFocus({ placementId: newPlacementId, start: 0, end: 0, target: 'content' })
      commit(
        { op: 'splitPlacement', placementId: placement.id, offset, parentPlacementId: parentId, rank, newNodeId, newPlacementId },
        { placementId: placement.id, start: offset, end: offset },
        { splitPlacementId: newPlacementId },
      )
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      const latest = effectiveWorkspace
      const parentId = placement.parentPlacementId ?? latest.rootPlacementId
      if (!event.shiftKey) {
        const siblings = children(latest, parentId)
        const index = siblings.findIndex(sibling => sibling.id === placement.id)
        const previous = siblings[index - 1]
        if (!previous) return
        if (previous.collapsed) {
          commit(
            { op: 'setCollapsed', placementId: previous.id, value: false },
            { placementId: placement.id, start: selection.start, end: selection.end },
            { restore: false },
          )
        }
        const lastChild = children(latest, previous.id).filter(candidate => candidate.id !== placement.id).at(-1)
        movePlacement(placement.id, previous.id, rankBetween(lastChild?.rank, undefined), selection)
      } else {
        const parentPlacement = latest.placements.find(candidate => candidate.id === parentId)
        const grandparent = parentPlacement?.parentPlacementId
        if (!parentPlacement || !grandparent) return
        const grandSiblings = children(latest, grandparent)
        const parentIndex = grandSiblings.findIndex(candidate => candidate.id === parentId)
        const next = parentIndex >= 0 ? grandSiblings[parentIndex + 1] : undefined
        movePlacement(placement.id, grandparent, rankBetween(parentPlacement.rank, next?.rank), selection)
      }
      return
    }
    if (event.key === 'Backspace' && selection.start === selection.end && selection.start > 0 && node.layoutMode !== 'code') {
      const hitDate = node.text.marks.find(
        (mark): mark is Extract<Mark, { kind: 'date' }> => mark.kind === 'date' && mark.end === selection.start,
      )
      if (hitDate) {
        event.preventDefault()
        const newText = node.text.text.slice(0, hitDate.start) + node.text.text.slice(hitDate.end)
        const doc = reconcileReferences(applyTextEdit(node.text, newText), currentNodeList())
        const version = ++localVersion.current
        setPendingField(node.id, 'text', doc, version)
        setPendingFocus({ placementId: placement.id, start: hitDate.start, end: hitDate.start, target: 'content' })
        commit(
          { op: 'editText', nodeId: node.id, text: doc, placementId: placement.id },
          { placementId: placement.id, start: hitDate.start, end: hitDate.start },
          { focusSelection: { start: hitDate.start, end: hitDate.start } },
        )
        return
      }
    }
    if (event.key === 'Backspace' && selection.start === 0 && selection.end === 0) {
      event.preventDefault()
      const list = displayRows
      const index = list.findIndex(candidate => candidate.placement.id === placement.id)
      const previous = list[index - 1]
      const latest = effectiveWorkspace
      const hasChildren = children(latest, placement.id).length > 0
      if (previous && !node.text.text && !hasChildren) {
        const previousNode = effectiveNodeById(previous.node.id) ?? previous.node
        commit(
          {
            op: 'deletePlacement',
            placementId: placement.id,
            mode: 'location',
            beforeCursor: { placementId: placement.id, start: 0, end: 0 },
          },
          { placementId: previous.placement.id, start: previousNode.text.text.length, end: previousNode.text.text.length },
        )
      }
      return
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (event.key === 'ArrowLeft' && selection.start === 0 && selection.end === 0) {
        const index = displayRows.findIndex(candidate => candidate.placement.id === placement.id)
        const previous = index > 0 ? displayRows[index - 1] : undefined
        if (previous) {
          event.preventDefault()
          if (selectedIdsRef.current.size > 0) clearSelection()
          const prevText = (effectiveNodeById(previous.node.id) ?? previous.node).text.text
          restoreCaret(previous.placement.id, prevText.length, prevText.length)
        }
        return
      }
      if (event.key === 'ArrowRight' && selection.start === currentText.length && selection.end === currentText.length) {
        const index = displayRows.findIndex(candidate => candidate.placement.id === placement.id)
        const next = index >= 0 ? displayRows[index + 1] : undefined
        if (next) {
          event.preventDefault()
          if (selectedIdsRef.current.size > 0) clearSelection()
          restoreCaret(next.placement.id, 0, 0)
        }
        return
      }
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const index = displayRows.findIndex(candidate => candidate.placement.id === placement.id)
      const next = displayRows[index + (event.key === 'ArrowDown' ? 1 : -1)]
      if (event.shiftKey && next) {
        const atBoundary = selectedIdsRef.current.size > 0
          || (event.key === 'ArrowDown' && selection.end >= currentText.length)
          || (event.key === 'ArrowUp' && selection.start <= 0)
        if (atBoundary) {
          event.preventDefault()
          if (!selectedIdsRef.current.size) selectionAnchorRef.current = placement.id
          selectRow(next.placement.id, 'range')
          restoreCaret(next.placement.id, event.key === 'ArrowDown' ? next.node.text.text.length : 0)
          return
        }
      }
      if (next && !event.shiftKey) {
        event.preventDefault()
        if (selectedIdsRef.current.size > 0) clearSelection()
        const column = node.layoutMode === 'code'
          ? selection.start - (currentText.lastIndexOf('\n', Math.max(0, selection.start - 1)) + 1)
          : selection.start
        const nextNode = effectiveNodeById(next.node.id) ?? next.node
        const nextText = nextNode.text.text
        let targetOffset = Math.min(column, nextText.length)
        if (nextNode.layoutMode === 'code') {
          if (event.key === 'ArrowUp') {
            const lastNl = nextText.lastIndexOf('\n')
            const lastLineStart = lastNl >= 0 ? lastNl + 1 : 0
            targetOffset = lastLineStart + Math.min(column, nextText.length - lastLineStart)
          } else {
            const firstNl = nextText.indexOf('\n')
            const firstLineEnd = firstNl >= 0 ? firstNl : nextText.length
            targetOffset = Math.min(column, firstLineEnd)
          }
        }
        restoreCaret(next.placement.id, targetOffset, targetOffset)
      }
    }
  }

  function renderNodeRow(row: Row, chrome: NodeRowChrome = {}) {
    const suggestionState = editorSuggestions?.placementId === row.placement.id
      ? {
          items: editorSuggestions.items,
          activeIndex: Math.min(editorSuggestions.index, editorSuggestions.items.length - 1),
          rect: editorSuggestions.rect,
          onPick: suggestionHandlers.onPick,
          onHover: suggestionHandlers.onHover,
        }
      : undefined
    const displayDoc = derived.displayDocs.get(row.node.id) ?? row.node.text
    const occurrenceCount = derived.occurrenceCounts.get(row.node.id) ?? 0
    const parentNodeId = parentNodeByPlacement.get(row.placement.id) ?? null
    const parentOccurrenceCount = parentNodeId ? (derived.occurrenceCounts.get(parentNodeId) ?? 0) : 0
    const isMirrorRoot = occurrenceCount > 1 && parentOccurrenceCount <= 1
    return <NodeRow
      key={row.placement.id}
      row={row}
      workspace={effectiveWorkspace}
      nodes={effectiveNodes}
      placementByNode={placementByNode}
      tagColors={tagColors}
      displayDoc={displayDoc}
      hasChildren={(derived.childCounts.get(row.placement.id) ?? 0) > 0}
      occurrenceCount={occurrenceCount}
      isMirrorRoot={isMirrorRoot}
      selected={selectedIds.has(row.placement.id)}
      attachments={attachmentsByNode.get(row.node.id) ?? EMPTY_ATTACHMENTS}
      backlinks={backlinksByNode.get(row.node.id) ?? EMPTY_BACKLINKS}
      noteOpen={openNotes.has(row.placement.id)}
      searchQuery={parsedQuery}
      searchHit={filtered?.hits.has(row.placement.id) ?? false}
      chrome={chrome}
      mirrorMenuOpen={mirrorMenuFor === row.placement.id}
      suggestions={suggestionState}
      {...rowHandlers}
    />
  }

  renderNodeRowRef.current = renderNodeRow
  actionsRef.current = {
    toggleCollapse: placementId => {
      const latest = current.current
      const target = latest.placements.find(placement => placement.id === placementId)
      if (target) commit({ op: 'setCollapsed', placementId, value: !target.collapsed })
    },
    zoom: placementId => {
      if (suppressBulletClickRef.current === placementId) {
        suppressBulletClickRef.current = null
        return
      }
      suppressBulletClickRef.current = null
      go(placementId)
    },
    toggleMirrorMenu: placementId => setMirrorMenuFor(previous => previous === placementId ? null : placementId),
    createMirror: openMirrorPicker,
    detachMirror: detachMirrorRow,
    removeOccurrence,
    deleteAllMirrors: confirmDeleteAll,
    toggleCompleteRow: row => {
      setMirrorMenuFor(null)
      commit({ op: 'toggleCompleted', nodeId: row.node.id }, { placementId: row.placement.id, start: 0, end: 0 })
    },
    toggleLayoutRow: row => {
      setMirrorMenuFor(null)
      const currentNode = effectiveNodeById(row.node.id) ?? row.node
      commit(
        { op: 'setLayoutMode', nodeId: currentNode.id, layoutMode: currentNode.layoutMode === 'board' ? 'list' : 'board' },
        { placementId: row.placement.id, start: 0, end: 0 },
      )
    },
    toggleCodeBlockRow,
    addNoteRow: row => {
      setMirrorMenuFor(null)
      openNote(row.placement.id, effectiveNodeById(row.node.id) ?? row.node)
    },
    openMovePicker: row => {
      setMirrorMenuFor(null)
      setMovePicker(row)
    },
    bulletPointerDown: startBulletDrag,
    uploadFileRequest: requestUploadForNode,
    uploadFiles: (nodeId, files) => { void uploadFilesToNode(nodeId, files) },
    pasteLines: handlePasteLines,
    resizeAttachment: (attachmentId, width) => { void handleResizeAttachment(attachmentId, width) },
    deleteAttachment: attachmentId => { void handleDeleteAttachment(attachmentId) },
    openLightbox: attachment => setLightboxAttachment(attachment),
    selectRow,
    textInput: handleTextInput,
    textKeyDown: rowCommand,
    linkQuery: handleLinkQuery,
    mirrorQuery: handleMirrorQuery,
    slashQuery: handleSlashQuery,
    dateQuery: handleDateQuery,
    suggest: updateEditorSuggestions,
    textBlur: placementId => {
      if (pendingFormatsRef.current?.placementId === placementId) pendingFormatsRef.current = null
      setEditorSuggestions(previous => previous?.placementId === placementId ? null : previous)
      setPicker(previous => previous?.placementId === placementId ? null : previous)
      setMirrorTrigger(previous => previous?.placementId === placementId ? null : previous)
      setSlashTrigger(previous => previous?.placementId === placementId ? null : previous)
      setDateSuggest(previous => previous?.placementId === placementId ? null : previous)
    },
    rowFocus: placementId => setEditingPlacementId(placementId),
    rowBlur: placementId => setEditingPlacementId(previous => previous === placementId ? null : previous),
    filterToken: addFilterToken,
    toggleTag: toggleTagFilter,
    openTagColor: (tag, rect) => setTagColorMenu({ tag, rect }),
    editDate: (placementId, nodeId, mark, rect) => {
      setDateSuggest(null)
      setDatePicker({ mode: 'edit', placementId, nodeId, mark, rect })
    },
    searchDate: searchDateTag,
    removeDate: removeDateTag,
    noteChange: handleNoteInput,
    noteExit: (placementId, node) => closeNote(placementId, node),
    noteNavigate: navigateFromNote,
    navigate: navigateToLink,
    openBacklinkSource,
    suggestionPick: pickSuggestion,
    suggestionHover: (placementId, index) => setEditorSuggestions(previous => previous && previous.placementId === placementId ? { ...previous, index } : previous),
    dragStart: startDrag,
    addChild,
    movePlacement,
    batchCompleteSelected,
    batchIndentSelected,
    batchOutdentSelected,
    batchConvertToCodeBlock,
    batchDeleteSelected,
    clearSelection,
  }

  const activePath = useMemo(
    () => (root === workspace.rootPlacementId ? [] : path(effectiveWorkspace, root)),
    [effectiveWorkspace, root, workspace.rootPlacementId],
  )

  useEffect(() => {
    if (!activePath.length) return
    setSidebarExpanded(previous => {
      let changed = false
      const next = new Set(previous)
      for (const id of activePath) {
        if (!sidebarCollapsedRef.current.has(id) && !next.has(id)) {
          next.add(id)
          changed = true
        }
      }
      return changed ? next : previous
    })
  }, [activePath])

  function toggleSidebarNode(placementId: PlacementId) {
    setSidebarExpanded(previous => {
      const next = new Set(previous)
      if (next.has(placementId)) {
        next.delete(placementId)
        sidebarCollapsedRef.current.add(placementId)
      } else {
        next.add(placementId)
        sidebarCollapsedRef.current.delete(placementId)
      }
      return next
    })
  }

  function renderSidebarTree(parentId: PlacementId, depth: number): ReactNode[] {
    const kids = derived.index.childrenByParent.get(parentId) ?? []
    const items: ReactNode[] = []
    for (const child of kids) {
      const childNode = child.nodeId ? effectiveNodes.get(child.nodeId) : undefined
      if (!childNode || (!showCompleted && childNode.completedAt)) continue
      const grandkids = derived.index.childrenByParent.get(child.id) ?? []
      const hasVisibleChildren = grandkids.some(grandchild => {
        const node = grandchild.nodeId ? effectiveNodes.get(grandchild.nodeId) : undefined
        return Boolean(node && (showCompleted || !node.completedAt))
      })
      const isExpanded = hasVisibleChildren && sidebarExpanded.has(child.id)
      const isActive = root === child.id
      const text = childNode.text.text || 'Untitled'
      const isBoldTitle = childNode.text.marks.some(
        mark => mark.kind === 'bold' && mark.end > mark.start && (mark.end - mark.start) >= text.trim().length * 0.5,
      )
      items.push(
        <div
          key={child.id}
          className={
            'wf-sidebar-node'
            + (isActive ? ' active' : '')
            + (isBoldTitle ? ' bold' : '')
          }
          data-testid="sidebar-tree-item"
          data-placement-id={child.id}
          data-depth={depth}
          style={{ paddingLeft: (depth + 1) * 12 }}
        >
          <button
            type="button"
            className={
              'wf-sidebar-arrow'
              + (hasVisibleChildren ? (isExpanded ? ' expanded' : ' parent') : ' leaf')
            }
            data-testid="sidebar-tree-toggle"
            aria-label={isExpanded ? 'Collapse in sidebar' : 'Expand in sidebar'}
            aria-expanded={hasVisibleChildren ? isExpanded : undefined}
            disabled={!hasVisibleChildren}
            onClick={event => {
              event.preventDefault()
              event.stopPropagation()
              if (hasVisibleChildren) toggleSidebarNode(child.id)
            }}
          >
            <ExpandTriangle open={isExpanded} />
          </button>
          <a
            href={'#/' + child.id}
            className="wf-sidebar-node-link"
            title={text}
            onClick={event => {
              event.preventDefault()
              go(child.id)
            }}
          >
            <span>{text}</span>
          </a>
        </div>,
      )
      if (isExpanded) {
        items.push(...renderSidebarTree(child.id, depth + 1))
      }
    }
    return items
  }

  return <div className={sidebarOpen ? 'app open' : 'app'}>
    <aside
      className="wf-sidebar"
      aria-label="Sidebar"
      aria-hidden={!sidebarOpen}
      inert={!sidebarOpen}
    >
      <div className="wf-sidebar-top">
        <button
          type="button"
          className="wf-icon-btn"
          aria-label="Close sidebar"
          title="Close sidebar"
          onClick={() => setSidebarOpen(false)}
        >
          <Icon name="arrowLeft" size={17} />
        </button>
      </div>
      <nav className="wf-sidebar-nav" aria-label="Workspace tree">
        {starred.length > 0 && (
          <div className="wf-sidebar-section" data-testid="sidebar-starred">
            <div className="wf-sidebar-home-row">
              <button
                type="button"
                className="wf-sidebar-toggle-caret"
                aria-label={sidebarStarredOpen ? 'Collapse Starred' : 'Expand Starred'}
                onClick={() => setSidebarStarredOpen(previous => !previous)}
              >
                <ExpandTriangle open={sidebarStarredOpen} />
              </button>
              <span className="wf-sidebar-section-label">Starred</span>
            </div>
            {sidebarStarredOpen && (
              <div className="wf-sidebar-children">
                {starred.map(star => {
                  const isSearch = star.kind === 'search'
                  const targetPlacement = star.placementId
                    ? effectiveWorkspace.placements.find(p => p.id === star.placementId)
                    : undefined
                  const targetNode = targetPlacement?.nodeId ? effectiveNodes.get(targetPlacement.nodeId) : undefined
                  const scopeLabel = !star.placementId || star.placementId === workspace.rootPlacementId
                    ? 'Home'
                    : targetNode?.text.text || 'Untitled'
                  const displayTitle = isSearch
                    ? (star.label || star.query)
                    : (star.label || scopeLabel)
                  const isEditing = editingStarId === star.id
                  return (
                    <div
                      key={star.id}
                      className="wf-sidebar-star-row"
                      data-testid="starred-item"
                      data-star-kind={star.kind}
                    >
                      {isEditing ? (
                        <input
                          type="text"
                          className="wf-star-rename-input"
                          data-testid="starred-rename-input"
                          aria-label="Rename starred item"
                          autoFocus
                          value={editingStarLabel}
                          onChange={event => setEditingStarLabel(event.target.value)}
                          onBlur={() => void commitRenameStar(star.id, editingStarLabel)}
                          onKeyDown={event => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              void commitRenameStar(star.id, editingStarLabel)
                            } else if (event.key === 'Escape') {
                              event.preventDefault()
                              setEditingStarId(null)
                            }
                          }}
                        />
                      ) : (
                        <a
                          href={'#/' + (star.placementId ?? workspace.rootPlacementId)}
                          className="wf-sidebar-item wf-sidebar-star-link"
                          onClick={event => {
                            event.preventDefault()
                            if (isSearch) openStarredSearch(star)
                            else go((star.placementId ?? workspace.rootPlacementId) as PlacementId)
                          }}
                        >
                          {isSearch ? (
                            <Icon name="search" size={13} />
                          ) : (
                            <span className="wf-sidebar-dot" aria-hidden="true" />
                          )}
                          <span className="wf-star-text">
                            <strong>{displayTitle}</strong>
                            {isSearch && <span className="wf-star-scope"> in {scopeLabel}</span>}
                          </span>
                        </a>
                      )}
                      {!isEditing && isSearch && (
                        <button
                          type="button"
                          className="wf-star-action"
                          data-testid="starred-rename-button"
                          aria-label={`Rename ${displayTitle}`}
                          title="Rename starred search"
                          onClick={event => {
                            event.stopPropagation()
                            setEditingStarId(star.id)
                            setEditingStarLabel(star.label || star.query)
                          }}
                        >
                          ✎
                        </button>
                      )}
                      {!isEditing && (
                        <button
                          type="button"
                          className="wf-star-action"
                          data-testid="starred-remove-button"
                          aria-label={`Unstar ${displayTitle}`}
                          title="Unstar"
                          onClick={event => {
                            event.stopPropagation()
                            void removeStar(star.id)
                          }}
                        >
                          <Icon name="close" size={12} />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
        <div className={'wf-sidebar-home-row' + (root === workspace.rootPlacementId ? ' active' : '')}>
          <button
            type="button"
            className="wf-sidebar-toggle-caret"
            aria-label={sidebarHomeOpen ? 'Collapse Home' : 'Expand Home'}
            onClick={() => setSidebarHomeOpen(previous => !previous)}
          >
            <ExpandTriangle open={sidebarHomeOpen} />
          </button>
          <a
            href="#/root-placement"
            className="wf-sidebar-link"
            title="Workspace"
            onClick={event => { event.preventDefault(); go(workspace.rootPlacementId) }}
          >
            <span>Home</span>
          </a>
        </div>
        {sidebarHomeOpen && (
          <div className="wf-sidebar-tree" data-testid="sidebar-tree">
            {renderSidebarTree(workspace.rootPlacementId, 0)}
          </div>
        )}
      </nav>
      <div className="wf-sidebar-footer">
        <button
          type="button"
          className="wf-sidebar-new"
          onClick={() => addChild(workspace.rootPlacementId)}
        >
          <Icon name="plus" size={14} /> New node
        </button>
      </div>
    </aside>
    <main data-testid="outliner-root" data-root-placement-id={root}>
      <header className="toolbar">
        <div className="wf-header-left">
          {!sidebarOpen && (
            <button
              type="button"
              className="wf-icon-btn"
              aria-label="Open sidebar"
              title="Open sidebar"
              onClick={() => setSidebarOpen(true)}
            >
              <Icon name="menu" size={18} />
            </button>
          )}
          <button
            type="button"
            className="wf-icon-btn"
            aria-label="Back"
            title="Back"
            disabled={root === workspace.rootPlacementId}
            onClick={() => go(rootPlacement?.parentPlacementId ?? workspace.rootPlacementId)}
          >
            <Icon name="left" size={16} />
          </button>
          <nav className="crumbs" data-testid="breadcrumbs" aria-label="Breadcrumbs">
            <a
              href="#/root-placement"
              data-testid="breadcrumb-item"
              data-placement-id={workspace.rootPlacementId}
              aria-label="Home"
              title="Home"
              onClick={event => { event.preventDefault(); go(workspace.rootPlacementId) }}
            >
              <Icon name="home" size={16} />
            </a>
            {root !== workspace.rootPlacementId && path(workspace, root).map(id => (
              <span key={id} className="crumb-seg">
                <CrumbChevron />
                <a
                  href={'#/' + id}
                  data-testid="breadcrumb-item"
                  data-placement-id={id}
                  onClick={event => { event.preventDefault(); go(id) }}
                >
                  {effectiveNodes.get(workspace.placements.find(placement => placement.id === id)?.nodeId as NodeId)?.text.text || 'Untitled'}
                </a>
              </span>
            ))}
          </nav>
        </div>
        <div className="wf-header-right">
          <SearchControls
            value={query}
            onChange={value => {
              updateQuery(value)
              setEditingPlacementId(null)
              setEditorSuggestions(null)
              setPicker(null)
              setMirrorTrigger(null)
              setSlashTrigger(null)
              setMirrorMenuFor(null)
            }}
            workspace={effectiveWorkspace}
            query={parsedQuery}
            showCompleted={showCompleted}
            onShowCompletedChange={value => {
              setShowCompleted(value)
              saveShowCompleted(value)
            }}
            isStarredSearch={Boolean(currentSearchStar)}
            onToggleStarSearch={() => void toggleStarSearch()}
          />
          <button
            type="button"
            className={'wf-icon-btn wf-star-btn' + (currentPageStar ? ' starred' : '')}
            data-testid="star-page-button"
            aria-pressed={Boolean(currentPageStar)}
            aria-label={currentPageStar ? 'Unstar page' : 'Star page'}
            title={currentPageStar ? 'Unstar page' : 'Star page'}
            onClick={() => void toggleStarPage()}
          >
            <Icon name="star" size={17} filled={Boolean(currentPageStar)} />
          </button>
          {rootNode && (
            <button
              type="button"
              className={'wf-icon-btn' + (rootNode.layoutMode === 'board' ? ' active' : '')}
              aria-label={rootNode.layoutMode === 'board' ? 'List' : 'Board'}
              title={rootNode.layoutMode === 'board' ? 'Switch to List' : 'Switch to Board'}
              onClick={toggleBoard}
            >
              <Icon name={rootNode.layoutMode === 'board' ? 'list' : 'board'} size={17} />
            </button>
          )}
          <Interchange onImported={handleImported} />
        </div>
      </header>
      {error && <div role="alert" className="wf-alert">{error}</div>}
      <article className={isBoardRoot ? 'wf-page wf-page-board' : 'wf-page'}>
        {rootNode && <h1 className="wf-page-title">{rootNode.text.text || 'Untitled'}</h1>}
        {rootNode?.note.text && <p className="wf-page-note">{rootNode.note.text}</p>}
        <div className={isBoardRoot ? 'outline board' : 'outline'}>
          {rootPlacement && <Board
            derived={derived}
            boardPlacement={rootPlacement}
            baseDepth={0}
            showCompleted={showCompleted}
            includedIds={filteredIncludedIds}
            mode={rootNode?.layoutMode === 'board' ? 'board' : 'list'}
            renderRow={renderRowStable}
            view={boardView}
            onAddChild={addChildStable}
          />}
        </div>
        {!isBoardRoot && !filtered && (
          <button
            type="button"
            className="wf-add-child"
            aria-label="Add bullet"
            title="Add bullet"
            onClick={() => addChild(root)}
          >
            <Icon name="plus" size={16} />
          </button>
        )}
        {rootNode && (
          <BacklinksPanel
            nodeId={rootNode.id}
            workspace={effectiveWorkspace}
            nodes={effectiveNodes}
            revision={workspace}
            prefetched={backlinksByNode.get(rootNode.id)}
            onOpenSource={openBacklinkSource}
            onZoom={go}
          />
        )}
      </article>
      {filtered && (() => {
        const matchCount = filtered.hits.size
        const completedMatches = filtered.rows.filter(
          row => filtered.hits.has(row.placement.id) && Boolean(row.node.completedAt),
        ).length
        const mirroredMatches = filtered.rows.filter(
          row => filtered.hits.has(row.placement.id) && (derived.occurrenceCounts.get(row.node.id) ?? 0) > 1,
        ).length
        return (
          <div className="wf-search-summary" data-testid="search-summary" aria-live="polite">
            <span>{matchCount} {matchCount === 1 ? 'Match' : 'Matches'}</span>
            {(completedMatches > 0 || !showCompleted) && (
              <>
                <span className="wf-summary-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="wf-summary-completed"
                  onClick={() => {
                    const next = !showCompleted
                    setShowCompleted(next)
                    saveShowCompleted(next)
                  }}
                >
                  {showCompleted ? `${completedMatches} completed` : 'Show completed'}
                </button>
              </>
            )}
            {mirroredMatches > 0 && (
              <>
                <span className="wf-summary-sep" aria-hidden="true" />
                <span data-testid="search-summary-mirrors">
                  {mirroredMatches} {mirroredMatches === 1 ? 'mirror' : 'mirrors'}
                </span>
              </>
            )}
          </div>
        )
      })()}
      {picker && (
        <InternalLinkPicker
          query={picker}
          activeIndex={activePickerIndex}
          nodes={effectiveNodeList}
          onActive={index => setPicker(previous => previous ? { ...previous, active: index } : previous)}
          onChoose={chooseReference}
          onClose={() => setPicker(null)}
        />
      )}
      {mirrorTrigger && (
        <InlineMirrorPicker
          query={mirrorTrigger.query}
          rect={{ left: mirrorTrigger.rect.left, bottom: mirrorTrigger.rect.bottom }}
          candidates={inlineMirrorCandidates}
          activeIndex={activeMirrorIndex}
          onActive={index => setMirrorTrigger(previous => previous ? { ...previous, active: index } : previous)}
          onChoose={chooseInlineMirror}
        />
      )}
      {slashTrigger && slashCommands.length > 0 && (
        <SlashCommandMenu
          rect={{ left: slashTrigger.rect.left, bottom: slashTrigger.rect.bottom }}
          commands={slashCommands}
          activeIndex={activeSlashIndex}
          onActive={index => setSlashTrigger(previous => previous ? { ...previous, active: index } : previous)}
          onChoose={executeSlashCommand}
        />
      )}
      {dateSuggest && !datePicker && (
        <DateSuggestionPopup
          date={dateSuggest.date}
          endDate={dateSuggest.endDate}
          rect={{ left: dateSuggest.rect.left, bottom: dateSuggest.rect.bottom }}
          onAccept={() => acceptDateSuggestion(dateSuggest)}
          onOpenPicker={openDatePickerFromSuggestion}
        />
      )}
      {datePicker && (
        <DatePickerPopover
          initialDate={datePicker.mode === 'insert' ? datePicker.initialDate : datePicker.mark.date}
          initialEndDate={datePicker.mode === 'insert' ? datePicker.initialEndDate : datePicker.mark.endDate}
          canRemove={datePicker.mode === 'edit'}
          rect={datePicker.rect}
          onConfirm={confirmDatePicker}
          onRemove={
            datePicker.mode === 'edit'
              ? () => removeDateTag(datePicker.placementId, datePicker.nodeId, datePicker.mark)
              : undefined
          }
          onClose={() => setDatePicker(null)}
        />
      )}
      <MultiSelectMenu
        count={selectedIds.size}
        onComplete={batchCompleteSelected}
        onIndent={batchIndentSelected}
        onOutdent={batchOutdentSelected}
        onConvertToCodeBlock={batchConvertToCodeBlock}
        onDelete={batchDeleteSelected}
        onClear={clearSelection}
      />
      <SelectionToolbar
        nodes={effectiveNodes}
        linkTriggerToken={linkTriggerToken}
        onFormat={applyFormat}
        onLink={applyLinkSelection}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        data-testid="file-upload-input"
        onChange={event => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          const nodeId = uploadTargetNodeIdRef.current
          uploadTargetNodeIdRef.current = null
          if (nodeId && files.length) void uploadFilesToNode(nodeId, files)
        }}
      />
    </main>
    {quickJumpOpen && (
      <QuickJumpModal
        workspace={effectiveWorkspace}
        nodes={effectiveNodes}
        starred={starred}
        onJumpPlacement={placementId => go(placementId)}
        onOpenStarredSearch={openStarredSearch}
        onClose={() => setQuickJumpOpen(false)}
      />
    )}
    {tagColorMenu && (
      <TagColorMenu
        tag={tagColorMenu.tag}
        currentColor={tagColorMap[tagColorMenu.tag.toLowerCase()] ?? null}
        rect={tagColorMenu.rect}
        onSelect={color => void handleSelectTagColor(tagColorMenu.tag, color)}
        onClose={() => setTagColorMenu(null)}
      />
    )}
    {shortcutsOpen && <ShortcutsDrawer onClose={() => setShortcutsOpen(false)} />}
    {lightboxAttachment && (
      <ImageLightbox
        attachment={lightboxAttachment}
        onClose={() => setLightboxAttachment(null)}
        onDelete={attachmentId => void handleDeleteAttachment(attachmentId)}
      />
    )}
    {mirrorPicker && <MirrorPicker
      source={mirrorPicker}
      locations={mirrorDestinations(mirrorPicker.node.id)}
      onChoose={destinationId => createMirrorAt(mirrorPicker, destinationId)}
      onClose={() => setMirrorPicker(null)}
    />}
    {movePicker && <MovePickerModal
      sourceTitle={movePicker.node.text.text || 'Untitled'}
      destinations={mirrorDestinations(movePicker.node.id)}
      onChoose={destinationId => moveRowToDestination(movePicker, destinationId)}
      onClose={() => setMovePicker(null)}
    />}
    {confirmDelete && <ConfirmDelete
      row={confirmDelete}
      onCancel={() => setConfirmDelete(null)}
      onConfirm={() => deleteAllMirrors(confirmDelete)}
    />}
  </div>
}

const mount = createRoot(document.getElementById('root')!)
connect().then(db => mount.render(<App db={db} />)).catch(error => mount.render(<article><h1>Storage unavailable</h1><p>{String(error)}</p></article>))
