import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { noteFor, restoreCaret, restoreNoteCaret, selectionOffset, selectionRect } from './caret'
import { connect, saveCommand, historyCommand } from './storage'
import { type Command, type CommandResult, type Cursor, type Node, type NodeId, type Placement, type PlacementId, type RichText, type Workspace } from './domain'
import { children, loadShowCompleted, path, saveShowCompleted, visible, type Row } from './workspace'
import { rankBetween } from './rank'
import { parseQuery, searchRows, suggestionsFor, toggleQueryToken, trailingToken } from './search'
import { CrumbChevron, ExpandTriangle, Icon } from './icons'
import { NodeRow, type NodeRowChrome } from './editor/NodeRow'
import { SelectionToolbar, type ToolbarSelection } from './editor/SelectionToolbar'
import { InternalLinkPicker, linkCandidates } from './editor/InternalLinkPicker'
import { BacklinksPanel } from './editor/BacklinksPanel'
import { applyLink, applyTextEdit, diffText, insertReference, reconcileReferences, splitRichText, toggleFormat, type FormatKind } from './editor/richText'
import { TypingGroupTracker } from './editor/typing'
import { linkQuery, type LinkQueryState } from './editor/PlainTextEditor'
import { Board, type BoardRowView } from './Board'
import { beginPointerDrag, resolveDrop, type DragSelection } from './drag'
import { deriveWorkspace } from './derived'
import { SearchControls } from './SearchControls'
import { Interchange } from './Interchange'
import { ModalFrame } from './Modal'
import './board.css'
import './editor/editor.css'

const getRoute = () => (location.hash.slice(2) || 'root-placement') as PlacementId
const getInitialQuery = () => new URLSearchParams(location.search).get('q') ?? ''

function syncUrlQuery(next: string) {
  const url = new URL(location.href)
  if (next) url.searchParams.set('q', next)
  else url.searchParams.delete('q')
  const updated = url.pathname + url.search + url.hash
  const currentHref = location.pathname + location.search + location.hash
  if (updated !== currentHref) history.replaceState(null, '', updated)
}

type PendingField = { version: number; doc: RichText }
type PendingNode = { text?: PendingField; note?: PendingField }
type PendingMap = Record<string, PendingNode>
type PendingFocus = { placementId: PlacementId; start?: number; end?: number; target: 'content' | 'note' }
type PickerState = Omit<LinkQueryState, 'placementId' | 'nodeId'> & {
  placementId: PlacementId
  nodeId: NodeId
  active: number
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
  onTextInput: (placementId: PlacementId, node: Node, value: string, before: { start: number; end: number } | undefined, after: { start: number; end: number }) => void
  onTextKeyDown: (event: KeyboardEvent<HTMLDivElement>, row: Row, composing: boolean, currentText: string) => void
  onLinkQuery: (state: LinkQueryState | null) => void
  onSuggest: (placementId: PlacementId, text: string, caret: number) => void
  onTextBlur: (placementId: PlacementId) => void
  onRowFocus: (placementId: PlacementId) => void
  onRowBlur: (placementId: PlacementId) => void
  onFilterToken: (token: string) => void
  onToggleTag: (token: string) => void
  onNoteChange: (placementId: PlacementId, node: Node, value: string, after: { start: number; end: number }) => void
  onNoteExit: (placementId: PlacementId, node: Node, reason: 'escape' | 'shiftEnter') => void
  onNavigate: (nodeId: NodeId) => void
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
  textInput: RowHandlers['onTextInput']
  textKeyDown: RowHandlers['onTextKeyDown']
  linkQuery: RowHandlers['onLinkQuery']
  suggest: RowHandlers['onSuggest']
  textBlur: (placementId: PlacementId) => void
  rowFocus: (placementId: PlacementId) => void
  rowBlur: (placementId: PlacementId) => void
  filterToken: (token: string) => void
  toggleTag: (token: string) => void
  noteChange: RowHandlers['onNoteChange']
  noteExit: (placementId: PlacementId, node: Node) => void
  navigate: (nodeId: NodeId) => void
  suggestionPick: (placementId: PlacementId, item: string) => void
  suggestionHover: (placementId: PlacementId, index: number) => void
  dragStart: RowHandlers['onDragStart']
  addChild: (parentId: PlacementId) => void
  movePlacement: (placementId: PlacementId, parentPlacementId: PlacementId, rank: string, selection: DragSelection) => void
}

function mergeNode(node: Node, pending: PendingMap): Node {
  const entry = pending[node.id]
  if (!entry) return node
  return { ...node, text: entry.text?.doc ?? node.text, note: entry.note?.doc ?? node.note }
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
      nodes.set(nodeId, { ...node, text, note })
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
  const [showCompleted, setShowCompleted] = useState<boolean>(() => loadShowCompleted())
  const [picker, setPicker] = useState<PickerState | null>(null)
  const [editorSuggestions, setEditorSuggestions] = useState<EditorSuggestion | null>(null)
  const [mirrorMenuFor, setMirrorMenuFor] = useState<PlacementId | null>(null)
  const [mirrorPicker, setMirrorPicker] = useState<Row | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<Row | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [sidebarHomeOpen, setSidebarHomeOpen] = useState(true)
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
    onTextInput: (placementId, node, value, before, after) => actionsRef.current!.textInput(placementId, node, value, before, after),
    onTextKeyDown: (event, row, composing, currentText) => actionsRef.current!.textKeyDown(event, row, composing, currentText),
    onLinkQuery: state => actionsRef.current!.linkQuery(state),
    onSuggest: (placementId, text, caret) => actionsRef.current!.suggest(placementId, text, caret),
    onTextBlur: placementId => actionsRef.current!.textBlur(placementId),
    onRowFocus: placementId => actionsRef.current!.rowFocus(placementId),
    onRowBlur: placementId => actionsRef.current!.rowBlur(placementId),
    onFilterToken: token => actionsRef.current!.filterToken(token),
    onToggleTag: token => actionsRef.current!.toggleTag(token),
    onNoteChange: (placementId, node, value, after) => actionsRef.current!.noteChange(placementId, node, value, after),
    onNoteExit: (placementId, node) => actionsRef.current!.noteExit(placementId, node),
    onNavigate: nodeId => actionsRef.current!.navigate(nodeId),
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
  const baseRows = useMemo(() => visible(effectiveWorkspace, root, { showCompleted }), [effectiveWorkspace, root, showCompleted])
  const filtered = useMemo(
    () => query.trim()
      ? searchRows(effectiveWorkspace, root, query, {
          showCompleted,
          keepPlacementId: editingPlacementId ?? undefined,
        })
      : null,
    [effectiveWorkspace, root, query, showCompleted, editingPlacementId],
  )
  const displayRows = filtered ? filtered.rows : baseRows
  const filteredIncludedIds = useMemo(
    () => (filtered ? new Set(filtered.rows.map(row => row.placement.id)) : undefined),
    [filtered],
  )
  const isBoardRoot = Boolean(rootPlacement && rootNode?.layoutMode === 'board')
  const pickerCandidates = picker ? linkCandidates(effectiveNodeList, picker.nodeId, picker.query) : []
  const activePickerIndex = picker && pickerCandidates.length ? Math.min(picker.active, pickerCandidates.length - 1) : 0
  const boardView = useMemo<BoardRowView>(() => ({
    openNotes,
    mirrorMenuFor,
    editorSuggestions,
    searchQuery: parsedQuery,
  }), [openNotes, mirrorMenuFor, editorSuggestions, parsedQuery])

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

  function clearPendingUpTo(version: number) {
    let changed = false
    const next: PendingMap = {}
    for (const [id, entry] of Object.entries(pendingRef.current)) {
      const kept: PendingNode = {}
      if (entry.text && entry.text.version > version) kept.text = entry.text
      else if (entry.text) changed = true
      if (entry.note && entry.note.version > version) kept.note = entry.note
      else if (entry.note) changed = true
      if (kept.text || kept.note) next[id] = kept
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
                  const live = selectionOffset()
                  if (live.start !== wantStart || live.end !== wantEnd) skipRestore = true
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

  useEffect(() => {
    const syncHash = () => {
      typing.current.boundary()
      setRootId(getRoute())
      setPicker(null)
      setEditorSuggestions(null)
      setMirrorMenuFor(null)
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
      if (event.isComposing || event.keyCode === 229 || !(event.metaKey || event.ctrlKey)) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      const activeElement = document.activeElement instanceof Element ? document.activeElement : null
      const editable = activeElement?.closest('input, textarea, select, [contenteditable="true"]') ?? null
      const onNodeContent = Boolean(activeElement?.closest('[data-testid="node-content"]'))
      const onNodeNote = activeElement instanceof HTMLTextAreaElement && activeElement.dataset.testid === 'node-note'
      if (editable && !onNodeContent && !onNodeNote) return
      event.preventDefault()
      const redo = key === 'y' || event.shiftKey
      const target = onNodeNote ? 'note' : 'content'
      typing.current.boundary()
      setPicker(null)
      setEditorSuggestions(null)
      setMirrorMenuFor(null)
      enqueue(() => historyCommand(redo ? 'redo' : 'undo'), { upTo: localVersion.current, restore: true, target })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function go(id: PlacementId) {
    typing.current.boundary()
    const next = '#/' + id
    if (location.hash !== next) location.hash = next
    setRootId(id)
    setEditingPlacementId(null)
    setPicker(null)
    setEditorSuggestions(null)
    setMirrorMenuFor(null)
  }

  function navigateToNode(nodeId: NodeId) {
    typing.current.boundary()
    setPicker(null)
    setEditorSuggestions(null)
    setMirrorMenuFor(null)
    setEditingPlacementId(null)
    const latest = current.current
    const target = effectiveNodeById(nodeId)
    const offset = target?.text.text.length ?? 0
    if (query.trim()) updateQuery('')
    if (target?.completedAt && !showCompleted) {
      setShowCompleted(true)
      saveShowCompleted(true)
    }
    const visibleMatch = visible(latest, root).find(row => row.placement.nodeId === nodeId)
    if (visibleMatch) {
      setPendingFocus({ placementId: visibleMatch.placement.id, start: offset, end: offset, target: 'content' })
      return
    }
    const placement = latest.placements.find(candidate => candidate.nodeId === nodeId && candidate.kind !== 'root')
    if (!placement) return
    const parentId = placement.parentPlacementId ?? latest.rootPlacementId
    if (parentId !== root) go(parentId)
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
    setEditorSuggestions(null)
    setMirrorMenuFor(null)
    setMirrorPicker(null)
    setConfirmDelete(null)
    setOpenNotes(new Set())
    updateQuery('')
    setEditingPlacementId(null)
    setRootId(imported.rootPlacementId)
    setError('')
    history.replaceState(null, '', '#/' + imported.rootPlacementId)
  }

  function handleLinkQuery(state: LinkQueryState | null) {
    if (!state) {
      setPicker(null)
      return
    }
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
    const oldDoc = effective.text
    const nextBase = applyTextEdit(oldDoc, value)
    const diff = diffText(oldDoc.text, value)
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
    if (linkQuery(text, caret)) {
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

    if ((event.metaKey || event.ctrlKey) && ['b', 'i', 'u'].includes(key)) {
      event.preventDefault()
      if (selection.start === selection.end) return
      const kind: FormatKind = key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline'
      applyFormat({ placementId: placement.id, nodeId: node.id, start: selection.start, end: selection.end }, kind)
      return
    }
    if (event.key === 'Enter' && event.shiftKey) {
      event.preventDefault()
      openNote(placement.id, node)
      return
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      commit({ op: 'toggleCompleted', nodeId: node.id }, { placementId: placement.id, start: selection.start, end: selection.start })
      return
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
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const index = displayRows.findIndex(candidate => candidate.placement.id === placement.id)
      const next = displayRows[index + (event.key === 'ArrowDown' ? 1 : -1)]
      if (next) {
        event.preventDefault()
        restoreCaret(next.placement.id, selection.start)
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
    return <NodeRow
      key={row.placement.id}
      row={row}
      nodes={effectiveNodes}
      displayDoc={displayDoc}
      hasChildren={(derived.childCounts.get(row.placement.id) ?? 0) > 0}
      occurrenceCount={derived.occurrenceCounts.get(row.node.id) ?? 0}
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
    zoom: go,
    toggleMirrorMenu: placementId => setMirrorMenuFor(previous => previous === placementId ? null : placementId),
    createMirror: openMirrorPicker,
    detachMirror: detachMirrorRow,
    removeOccurrence,
    deleteAllMirrors: confirmDeleteAll,
    textInput: handleTextInput,
    textKeyDown: rowCommand,
    linkQuery: handleLinkQuery,
    suggest: updateEditorSuggestions,
    textBlur: placementId => {
      setEditorSuggestions(previous => previous?.placementId === placementId ? null : previous)
      setPicker(previous => previous?.placementId === placementId ? null : previous)
    },
    rowFocus: placementId => setEditingPlacementId(placementId),
    rowBlur: placementId => setEditingPlacementId(previous => previous === placementId ? null : previous),
    filterToken: addFilterToken,
    toggleTag: toggleTagFilter,
    noteChange: handleNoteInput,
    noteExit: (placementId, node) => closeNote(placementId, node),
    navigate: navigateToNode,
    suggestionPick: pickSuggestion,
    suggestionHover: (placementId, index) => setEditorSuggestions(previous => previous && previous.placementId === placementId ? { ...previous, index } : previous),
    dragStart: startDrag,
    addChild,
    movePlacement,
  }

  const homeChildren = useMemo(
    () => children(effectiveWorkspace, workspace.rootPlacementId),
    [effectiveWorkspace, workspace.rootPlacementId],
  )
  const activePathSet = useMemo(
    () => new Set<PlacementId>(root === workspace.rootPlacementId ? [] : path(effectiveWorkspace, root)),
    [effectiveWorkspace, root, workspace.rootPlacementId],
  )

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
        {sidebarHomeOpen && homeChildren.length > 0 && (
          <div className="wf-sidebar-children">
            {homeChildren.map(child => {
              const childNode = child.nodeId ? effectiveNodes.get(child.nodeId) : undefined
              if (!childNode || (!showCompleted && childNode.completedAt)) return null
              const isActive = root === child.id || activePathSet.has(child.id)
              return (
                <a
                  key={child.id}
                  href={'#/' + child.id}
                  className={'wf-sidebar-item' + (isActive ? ' active' : '')}
                  onClick={event => { event.preventDefault(); go(child.id) }}
                >
                  <span className="wf-sidebar-dot" aria-hidden="true" />
                  <span>{childNode.text.text || 'Untitled'}</span>
                </a>
              )
            })}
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
              setMirrorMenuFor(null)
            }}
            workspace={effectiveWorkspace}
            query={parsedQuery}
            showCompleted={showCompleted}
            onShowCompletedChange={value => {
              setShowCompleted(value)
              saveShowCompleted(value)
            }}
          />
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
        {rootNode && <BacklinksPanel nodeId={rootNode.id} nodes={effectiveNodes} revision={workspace} onOpenSource={navigateToNode} />}
      </article>
      {filtered && (() => {
        const matchCount = filtered.hits.size
        const completedMatches = filtered.rows.filter(
          row => filtered.hits.has(row.placement.id) && Boolean(row.node.completedAt),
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
      <SelectionToolbar onFormat={applyFormat} onLink={applyLinkSelection} />
    </main>
    {mirrorPicker && <MirrorPicker
      source={mirrorPicker}
      locations={mirrorDestinations(mirrorPicker.node.id)}
      onChoose={destinationId => createMirrorAt(mirrorPicker, destinationId)}
      onClose={() => setMirrorPicker(null)}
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
