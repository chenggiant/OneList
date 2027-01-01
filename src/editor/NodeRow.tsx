import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { Attachment, BacklinkEntry, LayoutMode, Mark, Node, NodeId, Placement, PlacementId, RichText, SortBy, Workspace } from '../domain'
import type { Row } from '../workspace'
import type { Query } from '../search'
import { BulletMark, ExpandTriangle, Icon, RowDotsIcon } from '../icons'
import { focusFirstFocusable, trapTabKey } from '../Modal'

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)
import { EditorSuggestions } from '../SearchControls'
import { formatDateRange, type TimeFormat } from '../dates'
import { referenceTitle, type FormatKind } from './richText'
import { RichPreview } from './RichPreview'
import { CodeBlockView } from './CodeBlockView'
import { PlainTextEditor, type DateQueryState, type LinkQueryState, type MirrorQueryState, type ParsedPasteItem, type PastedLine, type SlashQueryState } from './PlainTextEditor'
import { NoteEditor } from './NoteEditor'
import { AttachmentsView } from './AttachmentsView'
import { InlineBacklinks } from './InlineBacklinks'
import { DragHandle } from '../drag'
import { samePlacement, sameRichText } from '../derived'

export function hasTemplateTag(value: string): boolean {
  return /(?:^|[\s(])#template(?=$|[\s.,!?;:)\]])/i.test(value)
}

export function cleanTemplateTitle(value: string): string {
  return value
    .replace(/(^|[\s(])#template(?=$|[\s.,!?;:)\]])/gi, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim() || 'Untitled'
}

export type NodeRowChrome = {
  className?: string
  indent?: number
  boardRole?: 'column' | 'card'
  dragKind?: string
  dragId?: string
  handleKind?: 'row' | 'card' | 'column'
  handleLabel?: string
  placeholder?: string
  style?: CSSProperties
  numberedIndex?: number
  onDragHandlePointerDown?: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onBulletPointerDown?: (event: ReactPointerEvent<HTMLAnchorElement>, placementId: PlacementId) => void
}

export type RowSuggestions = {
  items: string[]
  activeIndex: number
  rect?: { left: number; bottom: number }
  onPick: (placementId: PlacementId, item: string) => void
  onHover: (placementId: PlacementId, index: number) => void
}

type Props = {
  row: Row
  workspace: Workspace
  nodes: ReadonlyMap<NodeId, Node>
  placementsById?: ReadonlyMap<PlacementId, Placement>
  placementByNode: ReadonlyMap<NodeId, PlacementId>
  tagColors: ReadonlyMap<string, string>
  displayDoc: RichText
  hasChildren: boolean
  occurrenceCount: number
  isMirrorRoot: boolean
  selected: boolean
  attachments: readonly Attachment[]
  backlinks: readonly BacklinkEntry[]
  noteOpen: boolean
  searchQuery: Query
  searchHit: boolean
  chrome?: NodeRowChrome
  numberedIndex?: number
  dateFormat?: string
  timeFormat?: TimeFormat
  imageThumbnailSize?: 'big' | 'small'
  mirrorMenuOpen: boolean
  suggestions?: RowSuggestions
  onToggleCollapse: (placementId: PlacementId) => void
  onZoom: (placementId: PlacementId) => void
  onOpenInPane?: (placementId: PlacementId) => void
  onOpenSettings?: () => void
  onToggleMirrorMenu: (placementId: PlacementId) => void
  onCopyInternalLink: (placementId: PlacementId) => void
  onCreateMirror: (row: Row) => void
  onDetachMirror: (row: Row) => void
  onRemoveOccurrence: (row: Row) => void
  onDeleteAllMirrors: (row: Row) => void
  onToggleComplete: (row: Row) => void
  onToggleLayout: (row: Row) => void
  onToggleCodeBlock: (row: Row) => void
  onSetLayoutMode?: (row: Row, mode: LayoutMode) => void
  onChangeCodeLanguage?: (nodeId: NodeId, codeLanguage: string | null) => void
  onRequestDatePicker?: (row: Row) => void
  onAddNote: (row: Row) => void
  onOpenMovePicker: (row: Row) => void
  onMoveToDateQuick?: (row: Row, kind: 'today' | 'tomorrow' | 'next-week') => void
  onOpenMoveToDatePicker?: (row: Row, rect: { left: number; bottom: number }) => void
  onBulletPointerDown: (event: ReactPointerEvent<HTMLAnchorElement>, placementId: PlacementId) => void
  onUploadFileRequest: (nodeId: NodeId) => void
  onDropFiles: (nodeId: NodeId, files: File[], position?: 'before' | 'inside' | 'after', placementId?: PlacementId) => void
  onPasteFiles: (nodeId: NodeId, files: File[]) => void
  onPasteClipboard?: (placementId: PlacementId, node: Node, clipboard: DataTransfer, selection: { start: number; end: number }) => boolean
  onPasteStructured?: (placementId: PlacementId, node: Node, items: ParsedPasteItem[]) => void
  onPasteLines: (placementId: PlacementId, node: Node, lines: PastedLine[]) => void
  onPasteText: (placementId: PlacementId, node: Node, text: string, selection: { start: number; end: number }) => boolean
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
  onToggleTag: (token: string) => void
  onOpenTagColor: (tag: string, rect: { left: number; bottom: number }) => void
  onEditDate: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'date' }>, rect: { left: number; bottom: number }) => void
  onSearchDate: (mark: Extract<Mark, { kind: 'date' }>) => void
  onRemoveDate: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'date' }>) => void
  onNoteChange: (placementId: PlacementId, node: Node, value: string, after: { start: number; end: number }) => void
  onNoteExit: (placementId: PlacementId, node: Node, reason: 'escape' | 'shiftEnter') => void
  onNoteNavigate: (placementId: PlacementId, node: Node, direction: 'up' | 'down' | 'left' | 'right', column: number) => void
  onNoteBlur?: (placementId: PlacementId, node: Node) => void
  onNoteFormat?: (placementId: PlacementId, node: Node, kind: FormatKind, range: { start: number; end: number }) => void
  onNoteColorLast?: (placementId: PlacementId, node: Node, range: { start: number; end: number }) => void
  onNoteRequestLink?: (placementId: PlacementId, node: Node, range: { start: number; end: number }) => void
  onNoteLinkQuery?: (state: LinkQueryState | null) => void
  onNoteSuggest?: (placementId: PlacementId, text: string, caret: number, rect: { left: number; bottom: number } | null) => void
  onNotePasteText?: (placementId: PlacementId, node: Node, text: string, selection: { start: number; end: number }) => boolean
  onNoteKeyDownExtra?: (event: KeyboardEvent<HTMLTextAreaElement>, row: Row) => boolean
  onOpenNoteLinkPopover?: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'link' }>, rect: { left: number; bottom: number }) => void
  onNoteDateQuery?: (state: DateQueryState | null) => void
  onEditNoteDate?: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'date' }>, rect: { left: number; bottom: number }) => void
  onRemoveNoteDate?: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'date' }>) => void
  onNavigate: (nodeId: NodeId) => void
  onNavigateDeepLink?: (placementId: PlacementId) => void
  onOpenBacklinkSource: (nodeId: NodeId) => void
  onEditBacklink?: (nodeId: NodeId, newText: string) => void
  onDragStart: (event: ReactPointerEvent<HTMLButtonElement>, placementId: PlacementId, kind: 'row' | 'card') => void
  onDuplicate?: (row: Row) => void
  onCopyMirror?: (row: Row) => void
  onExpandCollapseAll?: (row: Row) => void
  onSortChildren?: (row: Row, sortBy: SortBy) => void
  onExportRow?: (row: Row) => void
  onToggleTemplate?: (row: Row) => void
  onInstantiateTemplate?: (row: Row) => void
  onOpenMirrorLocations?: (row: Row) => void
  onOpenLinkPopover?: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'link' }>, rect: { left: number; bottom: number }) => void
}

function sameStyle(a: CSSProperties | undefined, b: CSSProperties | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (a[key as keyof CSSProperties] !== b[key as keyof CSSProperties]) return false
  }
  return true
}

function sameChrome(a: NodeRowChrome | undefined, b: NodeRowChrome | undefined): boolean {
  if (a === b) return true
  const left = a ?? {}
  const right = b ?? {}
  return left.className === right.className
    && left.indent === right.indent
    && left.boardRole === right.boardRole
    && left.dragKind === right.dragKind
    && left.dragId === right.dragId
    && left.handleKind === right.handleKind
    && left.handleLabel === right.handleLabel
    && left.placeholder === right.placeholder
    && left.numberedIndex === right.numberedIndex
    && left.onDragHandlePointerDown === right.onDragHandlePointerDown
    && left.onBulletPointerDown === right.onBulletPointerDown
    && sameStyle(left.style, right.style)
}

function sameSuggestions(a: RowSuggestions | undefined, b: RowSuggestions | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.activeIndex !== b.activeIndex || a.onPick !== b.onPick || a.onHover !== b.onHover) return false
  if (a.rect?.left !== b.rect?.left || a.rect?.bottom !== b.rect?.bottom) return false
  if (a.items === b.items) return true
  if (a.items.length !== b.items.length) return false
  for (let index = 0; index < a.items.length; index++) {
    if (a.items[index] !== b.items[index]) return false
  }
  return true
}

function sameReferenceTitles(
  aDoc: RichText,
  aNodes: ReadonlyMap<NodeId, Node>,
  bDoc: RichText,
  bNodes: ReadonlyMap<NodeId, Node>,
): boolean {
  if (aNodes === bNodes) return true
  const aRefs = aDoc.marks.filter((mark): mark is Extract<Mark, { kind: 'reference' }> => mark.kind === 'reference')
  if (!aRefs.length) return true
  const bRefs = bDoc.marks.filter((mark): mark is Extract<Mark, { kind: 'reference' }> => mark.kind === 'reference')
  if (aRefs.length !== bRefs.length) return false
  for (let index = 0; index < aRefs.length; index++) {
    if (referenceTitle(aDoc, aRefs[index], aNodes) !== referenceTitle(bDoc, bRefs[index], bNodes)) return false
  }
  return true
}

function sameBacklinkSources(
  entries: readonly BacklinkEntry[],
  aNodes: ReadonlyMap<NodeId, Node>,
  bNodes: ReadonlyMap<NodeId, Node>,
): boolean {
  if (aNodes === bNodes) return true
  for (const entry of entries) {
    const a = aNodes.get(entry.source_node_id)
    const b = bNodes.get(entry.source_node_id)
    if (a !== b && (!a || !b || !sameRichText(a.text, b.text))) return false
  }
  return true
}

function propsEqual(prev: Props, next: Props): boolean {
  if (!samePlacement(prev.row.placement, next.row.placement) || prev.row.depth !== next.row.depth) return false
  if (prev.row.node.id !== next.row.node.id
    || prev.row.node.completedAt !== next.row.node.completedAt
    || prev.row.node.layoutMode !== next.row.node.layoutMode
    || prev.row.node.codeLanguage !== next.row.node.codeLanguage) return false
  if (!sameRichText(prev.displayDoc, next.displayDoc) || !sameRichText(prev.row.node.note, next.row.node.note)) return false
  if (!sameReferenceTitles(prev.displayDoc, prev.nodes, next.displayDoc, next.nodes)) return false
  if (prev.hasChildren !== next.hasChildren
    || prev.occurrenceCount !== next.occurrenceCount
    || prev.isMirrorRoot !== next.isMirrorRoot
    || prev.selected !== next.selected
    || prev.attachments !== next.attachments
    || prev.backlinks !== next.backlinks
    || prev.noteOpen !== next.noteOpen
    || prev.mirrorMenuOpen !== next.mirrorMenuOpen
    || prev.searchHit !== next.searchHit
    || prev.searchQuery !== next.searchQuery
    || prev.tagColors !== next.tagColors
    || prev.numberedIndex !== next.numberedIndex
    || prev.dateFormat !== next.dateFormat
    || prev.timeFormat !== next.timeFormat
    || prev.imageThumbnailSize !== next.imageThumbnailSize) return false
  if (next.backlinks.length > 0 && !sameBacklinkSources(next.backlinks, prev.nodes, next.nodes)) return false
  if (!sameChrome(prev.chrome, next.chrome) || !sameSuggestions(prev.suggestions, next.suggestions)) return false
  return prev.onToggleCollapse === next.onToggleCollapse
    && prev.onZoom === next.onZoom
    && prev.onOpenInPane === next.onOpenInPane
    && prev.onOpenSettings === next.onOpenSettings
    && prev.onToggleMirrorMenu === next.onToggleMirrorMenu
    && prev.onCopyInternalLink === next.onCopyInternalLink
    && prev.onCreateMirror === next.onCreateMirror
    && prev.onDetachMirror === next.onDetachMirror
    && prev.onRemoveOccurrence === next.onRemoveOccurrence
    && prev.onDeleteAllMirrors === next.onDeleteAllMirrors
    && prev.onToggleComplete === next.onToggleComplete
    && prev.onToggleLayout === next.onToggleLayout
    && prev.onToggleCodeBlock === next.onToggleCodeBlock
    && prev.onSetLayoutMode === next.onSetLayoutMode
    && prev.onChangeCodeLanguage === next.onChangeCodeLanguage
    && prev.onRequestDatePicker === next.onRequestDatePicker
    && prev.onAddNote === next.onAddNote
    && prev.onOpenMovePicker === next.onOpenMovePicker
    && prev.onMoveToDateQuick === next.onMoveToDateQuick
    && prev.onOpenMoveToDatePicker === next.onOpenMoveToDatePicker
    && prev.onBulletPointerDown === next.onBulletPointerDown
    && prev.onUploadFileRequest === next.onUploadFileRequest
    && prev.onDropFiles === next.onDropFiles
    && prev.onPasteFiles === next.onPasteFiles
    && prev.onPasteClipboard === next.onPasteClipboard
    && prev.onPasteStructured === next.onPasteStructured
    && prev.onPasteLines === next.onPasteLines
    && prev.onPasteText === next.onPasteText
    && prev.onResizeAttachment === next.onResizeAttachment
    && prev.onDeleteAttachment === next.onDeleteAttachment
    && prev.onOpenLightbox === next.onOpenLightbox
    && prev.onSelectRow === next.onSelectRow
    && prev.onTextInput === next.onTextInput
    && prev.onTextKeyDown === next.onTextKeyDown
    && prev.onLinkQuery === next.onLinkQuery
    && prev.onMirrorQuery === next.onMirrorQuery
    && prev.onSlashQuery === next.onSlashQuery
    && prev.onDateQuery === next.onDateQuery
    && prev.onSuggest === next.onSuggest
    && prev.onTextBlur === next.onTextBlur
    && prev.onRowFocus === next.onRowFocus
    && prev.onRowBlur === next.onRowBlur
    && prev.onToggleTag === next.onToggleTag
    && prev.onOpenTagColor === next.onOpenTagColor
    && prev.onEditDate === next.onEditDate
    && prev.onSearchDate === next.onSearchDate
    && prev.onRemoveDate === next.onRemoveDate
    && prev.onNoteChange === next.onNoteChange
    && prev.onNoteExit === next.onNoteExit
    && prev.onNoteNavigate === next.onNoteNavigate
    && prev.onNoteBlur === next.onNoteBlur
    && prev.onNoteFormat === next.onNoteFormat
    && prev.onNoteColorLast === next.onNoteColorLast
    && prev.onNoteRequestLink === next.onNoteRequestLink
    && prev.onNoteLinkQuery === next.onNoteLinkQuery
    && prev.onNoteSuggest === next.onNoteSuggest
    && prev.onNotePasteText === next.onNotePasteText
    && prev.onNoteKeyDownExtra === next.onNoteKeyDownExtra
    && prev.onOpenNoteLinkPopover === next.onOpenNoteLinkPopover
    && prev.onNoteDateQuery === next.onNoteDateQuery
    && prev.onEditNoteDate === next.onEditNoteDate
    && prev.onRemoveNoteDate === next.onRemoveNoteDate
    && prev.onNavigate === next.onNavigate
    && prev.onNavigateDeepLink === next.onNavigateDeepLink
    && prev.onOpenBacklinkSource === next.onOpenBacklinkSource
    && prev.onEditBacklink === next.onEditBacklink
    && prev.onDragStart === next.onDragStart
    && prev.onDuplicate === next.onDuplicate
    && prev.onCopyMirror === next.onCopyMirror
    && prev.onExpandCollapseAll === next.onExpandCollapseAll
    && prev.onSortChildren === next.onSortChildren
    && prev.onExportRow === next.onExportRow
    && prev.onToggleTemplate === next.onToggleTemplate
    && prev.onInstantiateTemplate === next.onInstantiateTemplate
    && prev.onOpenMirrorLocations === next.onOpenMirrorLocations
    && prev.onOpenLinkPopover === next.onOpenLinkPopover
}

export const NodeRow = memo(function NodeRow({
  row,
  workspace,
  nodes,
  placementsById,
  placementByNode,
  tagColors,
  displayDoc,
  hasChildren,
  occurrenceCount,
  isMirrorRoot,
  selected,
  attachments,
  backlinks,
  noteOpen,
  searchQuery,
  searchHit,
  chrome = {},
  numberedIndex,
  dateFormat,
  timeFormat,
  imageThumbnailSize,
  mirrorMenuOpen,
  suggestions,
  onToggleCollapse,
  onZoom,
  onOpenInPane,
  onOpenSettings,
  onToggleMirrorMenu,
  onCopyInternalLink,
  onCreateMirror,
  onDetachMirror,
  onRemoveOccurrence,
  onDeleteAllMirrors,
  onToggleComplete,
  onToggleLayout,
  onToggleCodeBlock,
  onSetLayoutMode,
  onChangeCodeLanguage,
  onRequestDatePicker,
  onAddNote,
  onOpenMovePicker,
  onMoveToDateQuick,
  onOpenMoveToDatePicker,
  onBulletPointerDown,
  onUploadFileRequest,
  onDropFiles,
  onPasteFiles,
  onPasteClipboard,
  onPasteStructured,
  onPasteLines,
  onPasteText,
  onResizeAttachment,
  onDeleteAttachment,
  onOpenLightbox,
  onSelectRow,
  onTextInput,
  onTextKeyDown,
  onLinkQuery,
  onMirrorQuery,
  onSlashQuery,
  onDateQuery,
  onSuggest,
  onTextBlur,
  onRowFocus,
  onRowBlur,
  onToggleTag,
  onOpenTagColor,
  onEditDate,
  onSearchDate,
  onRemoveDate,
  onNoteChange,
  onNoteExit,
  onNoteNavigate,
  onNoteBlur,
  onNoteFormat,
  onNoteColorLast,
  onNoteRequestLink,
  onNoteLinkQuery,
  onNoteSuggest,
  onNotePasteText,
  onNoteKeyDownExtra,
  onOpenNoteLinkPopover,
  onNoteDateQuery,
  onEditNoteDate,
  onRemoveNoteDate,
  onNavigate,
  onNavigateDeepLink,
  onOpenBacklinkSource,
  onEditBacklink,
  onDragStart,
  onDuplicate,
  onCopyMirror,
  onExpandCollapseAll,
  onSortChildren,
  onExportRow,
  onToggleTemplate,
  onInstantiateTemplate,
  onOpenMirrorLocations,
  onOpenLinkPopover,
}: Props) {
  const [fileDropZone, setFileDropZone] = useState<'before' | 'inside' | 'after' | null>(null)
  const dragOverFiles = fileDropZone !== null
  const [copiedCode, setCopiedCode] = useState(false)
  const copyTimerRef = useRef<number | null>(null)
  const menuTriggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; placement: 'bottom' | 'top' } | null>(null)
  const { placement, node } = row
  const layoutMode = node.layoutMode
  const isCodeBlock = layoutMode === 'code'
  const isTodo = layoutMode === 'todo'
  const isNumbered = layoutMode === 'numbered'
  const isDivider = layoutMode === 'divider'
  const isHoverBulletType = isTodo
    || isNumbered
    || layoutMode === 'h1'
    || layoutMode === 'h2'
    || layoutMode === 'h3'
    || layoutMode === 'paragraph'
    || layoutMode === 'quote'
    || isDivider
  const effectiveNumberedIndex = numberedIndex ?? chrome.numberedIndex
  const nodeTypeAttr = isCodeBlock
    ? 'code-block'
    : (layoutMode !== 'list' && layoutMode !== 'board' ? layoutMode : undefined)
  const existingDateRanges = node.text.marks.filter((m): m is Extract<Mark, { kind: 'date' }> => m.kind === 'date')
  const hasDate = !isCodeBlock && existingDateRanges.length > 0
  const existingReferenceRanges = node.text.marks.filter((m): m is Extract<Mark, { kind: 'reference' }> => m.kind === 'reference')
  const hasPreview = !isCodeBlock && (displayDoc.marks.length > 0 || (searchHit && searchQuery.text.length > 0))
  const hasBracketedReference = !isCodeBlock && displayDoc.marks.some(mark => {
    if (mark.kind === 'reference') {
      const raw = displayDoc.text.slice(mark.start, mark.end)
      return raw.startsWith('[[') && raw.endsWith(']]')
    }
    if (mark.kind === 'date' && (dateFormat || timeFormat)) {
      const raw = displayDoc.text.slice(mark.start, mark.end)
      return formatDateRange(mark.date, mark.endDate, dateFormat, mark.time, mark.endTime, timeFormat) !== raw
    }
    return false
  })
  const noteVisible = Boolean(node.note.text) || noteOpen
  const indent = chrome.indent ?? row.depth
  const isBoardItem = Boolean(chrome.boardRole) || Boolean(chrome.className?.includes('board-'))
  const isCompactLayoutItem = isBoardItem
  const isTemplate = !isCodeBlock && hasTemplateTag(node.text.text)
  const templateLabel = isTemplate ? cleanTemplateTitle(node.text.text) : ''
  const isFolded = placement.collapsed && hasChildren

  function selectLayoutMode(mode: LayoutMode) {
    if (mode === 'board') {
      onToggleLayout(row)
      return
    }
    if (mode === 'code') {
      onToggleCodeBlock(row)
      return
    }
    if (mode === 'list') {
      if (isCodeBlock) {
        onToggleCodeBlock(row)
      } else if (layoutMode === 'board') {
        onToggleLayout(row)
      } else if (layoutMode !== 'list' && onSetLayoutMode) {
        onSetLayoutMode(row, 'list')
      } else {
        onToggleMirrorMenu(placement.id)
      }
      return
    }
    if (onSetLayoutMode) {
      if (layoutMode === mode) onToggleMirrorMenu(placement.id)
      else onSetLayoutMode(row, mode)
    } else {
      onToggleMirrorMenu(placement.id)
    }
  }

  useEffect(() => () => {
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
  }, [])

  useLayoutEffect(() => {
    if (!mirrorMenuOpen) {
      setMenuPos(null)
      return
    }
    const updatePosition = () => {
      const trigger = menuTriggerRef.current
      const menu = menuRef.current
      if (!trigger || !menu) return
      const triggerRect = trigger.getBoundingClientRect()
      const menuRect = menu.getBoundingClientRect()
      const menuW = menuRect.width || 256
      const menuH = menuRect.height || 240
      const pad = 12
      const left = Math.max(pad, Math.min(triggerRect.left, window.innerWidth - menuW - pad))
      const fitsBelow = triggerRect.bottom + 4 + menuH <= window.innerHeight - pad
      const top = fitsBelow
        ? triggerRect.bottom + 4
        : Math.max(pad, triggerRect.top - 4 - menuH)
      setMenuPos({ left: Math.round(left), top: Math.round(top), placement: fitsBelow ? 'bottom' : 'top' })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [mirrorMenuOpen])

  const menuPositioned = Boolean(menuPos)
  useLayoutEffect(() => {
    if (!mirrorMenuOpen || !menuPositioned) return
    if (menuRef.current && !menuRef.current.contains(document.activeElement)) {
      focusFirstFocusable(menuRef.current)
    }
  }, [mirrorMenuOpen, menuPositioned])

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])]
    if (!items.length) return
    const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      items[(activeIndex + 1 + items.length) % items.length]?.focus()
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault()
      event.stopPropagation()
      items[(activeIndex - 1 + items.length) % items.length]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      event.stopPropagation()
      items[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      event.stopPropagation()
      items[items.length - 1]?.focus()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onToggleMirrorMenu(placement.id)
      menuTriggerRef.current?.focus()
    } else if (event.key === 'Tab') {
      trapTabKey(event, menuRef.current)
    }
  }

  function handleCopyCode() {
    const textToCopy = node.text.text
    const markCopied = () => {
      setCopiedCode(true)
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedCode(false)
        copyTimerRef.current = null
      }, 1500)
    }
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(textToCopy).then(markCopied).catch(() => {
        try {
          const area = document.createElement('textarea')
          area.value = textToCopy
          area.style.position = 'fixed'
          area.style.opacity = '0'
          document.body.appendChild(area)
          area.select()
          if (document.execCommand('copy')) markCopied()
          area.remove()
        } catch { /* Ignore fallback failure. */ }
      })
    } else {
      try {
        const area = document.createElement('textarea')
        area.value = textToCopy
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        if (document.execCommand('copy')) markCopied()
        area.remove()
      } catch { /* Ignore fallback failure. */ }
    }
  }
  return (
    <div
      className={
        'row'
        + (node.completedAt ? ' done' : '')
        + (isFolded ? ' folded' : '')
        + (isMirrorRoot ? ' mirrored' : '')
        + (isCodeBlock ? ' code-block-row' : '')
        + (layoutMode !== 'list' && layoutMode !== 'board' && !isCodeBlock ? ` wf-type-${layoutMode}` : '')
        + (isHoverBulletType ? ' wf-hover-bullet' : '')
        + (isDivider && node.text.text.length > 0 ? ' has-divider-title' : '')
        + (mirrorMenuOpen ? ' menu-open' : '')
        + (selected ? ' addedToSelection' : '')
        + (fileDropZone === 'inside' ? ' wf-file-drop-target' : '')
        + (fileDropZone === 'before' ? ' wf-file-drop-before' : '')
        + (fileDropZone === 'after' ? ' wf-file-drop-after' : '')
        + (chrome.className ? ' ' + chrome.className : '')
      }
      id={'item-' + placement.id}
      style={chrome.style}
      data-testid="node-row"
      data-placement-id={placement.id}
      data-node-id={node.id}
      data-depth={row.depth}
      data-collapsed={placement.collapsed}
      data-node-type={nodeTypeAttr}
      data-selected={selected ? 'true' : undefined}
      data-file-drop-zone={fileDropZone ?? undefined}
      data-board-role={chrome.boardRole}
      data-drag-kind={chrome.dragKind}
      data-drag-id={chrome.dragId}
      onDragOver={event => {
        if (event.dataTransfer?.types?.includes('Files')) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          const rect = event.currentTarget.getBoundingClientRect()
          const relY = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5
          const zone: 'before' | 'inside' | 'after' = !isCompactLayoutItem && relY < 0.25
            ? 'before'
            : !isCompactLayoutItem && relY > 0.75
              ? 'after'
              : 'inside'
          if (fileDropZone !== zone) setFileDropZone(zone)
        }
      }}
      onDragLeave={event => {
        if (dragOverFiles && (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget as globalThis.Node))) {
          setFileDropZone(null)
        }
      }}
      onDrop={event => {
        if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
          event.preventDefault()
          event.stopPropagation()
          const rect = event.currentTarget.getBoundingClientRect()
          const relY = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5
          const zone: 'before' | 'inside' | 'after' = fileDropZone ?? (
            !isCompactLayoutItem && relY < 0.25
              ? 'before'
              : !isCompactLayoutItem && relY > 0.75
                ? 'after'
                : 'inside'
          )
          setFileDropZone(null)
          onDropFiles(node.id, Array.from(event.dataTransfer.files), zone, placement.id)
        } else if (dragOverFiles) {
          setFileDropZone(null)
        }
      }}
      onFocus={() => onRowFocus(placement.id)}
      onBlur={event => {
        const next = event.relatedTarget
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) onRowBlur(placement.id)
      }}
    >
      {!isCompactLayoutItem && indent > 0 && Array.from({ length: indent }, (_, level) => (
        <span
          key={level}
          className="guide"
          aria-hidden="true"
          style={{ left: `calc(var(--wf-indent, 36px) * ${level} + 10px)` }}
        />
      ))}
      <div className="line" style={!isCompactLayoutItem && indent > 0 ? { marginLeft: `calc(var(--wf-indent, 36px) * ${indent})` } : undefined}>
        <div className="row-gutter">
          {chrome.handleKind && (
            <DragHandle
              label={chrome.handleLabel ?? (chrome.handleKind === 'card' ? 'Drag card' : chrome.handleKind === 'column' ? 'Drag column' : 'Drag to move')}
              onPointerDown={event => {
                if (chrome.onDragHandlePointerDown) {
                  chrome.onDragHandlePointerDown(event)
                } else if (chrome.handleKind === 'row' || chrome.handleKind === 'card') {
                  onDragStart(event, placement.id, chrome.handleKind)
                }
              }}
            />
          )}
          <div className="mirror-controls">
            <button
              ref={menuTriggerRef}
              type="button"
              className="row-dots-btn"
              title="Node options"
              aria-label="Node options"
              data-testid="mirror-menu-button"
              aria-haspopup="menu"
              aria-expanded={mirrorMenuOpen}
              onClick={event => {
                event.stopPropagation()
                onToggleMirrorMenu(placement.id)
              }}
            >
              <RowDotsIcon />
            </button>
          </div>
          {(hasChildren || isTemplate) && (
            <button
              type="button"
              className="expand"
              data-testid="node-toggle"
              aria-label="Toggle collapse"
              onClick={() => onToggleCollapse(placement.id)}
              onDoubleClick={event => {
                if (!onExpandCollapseAll) return
                event.preventDefault()
                event.stopPropagation()
                onExpandCollapseAll(row)
              }}
            >
              <ExpandTriangle open={!placement.collapsed} />
            </button>
          )}
        </div>
        <a
          className="dot"
          href={'#/' + placement.id}
          data-testid="node-bullet"
          aria-label="Zoom"
          draggable={false}
          onPointerDown={event => {
            if (!event.altKey && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
              if (chrome.onBulletPointerDown) chrome.onBulletPointerDown(event, placement.id)
              else onBulletPointerDown(event, placement.id)
            }
          }}
          onClick={event => {
            if (event.metaKey || event.ctrlKey) return
            event.preventDefault()
            if (event.altKey && event.shiftKey && onOpenInPane) {
              onOpenInPane(placement.id)
              return
            }
            if (event.altKey) onSelectRow(placement.id, 'toggle')
            else if (event.shiftKey) onSelectRow(placement.id, 'range')
            else onZoom(placement.id)
          }}
        >
          <span className="bullet-halo">
            <BulletMark mirrored={isMirrorRoot} />
          </span>
        </a>
        {isTodo && (
          <button
            type="button"
            className={'wf-todo-checkbox' + (node.completedAt ? ' checked' : '')}
            data-testid="todo-checkbox"
            role="checkbox"
            aria-checked={Boolean(node.completedAt)}
            aria-label={node.completedAt ? 'Mark to-do incomplete' : 'Mark to-do complete'}
            onMouseDown={event => event.preventDefault()}
            onClick={event => {
              event.stopPropagation()
              onToggleComplete(row)
            }}
          >
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
              <rect x="2" y="2" width="12" height="12" rx="3" className="wf-todo-box" />
              {node.completedAt && (
                <path d="M4.75 8.25 7 10.5 11.25 5.75" className="wf-todo-check" />
              )}
            </svg>
          </button>
        )}
        {isNumbered && (
          <span className="wf-numbered-marker" data-testid="numbered-marker" aria-hidden="true">
            {effectiveNumberedIndex ?? 1}.
          </span>
        )}
        <div className="body">
          <div className={isDivider ? 'wf-divider-wrap' : undefined}>
            <div
              className={'editor' + (hasPreview ? ' has-preview' : '') + (hasBracketedReference ? ' has-reference' : '') + (hasDate ? ' has-date' : '') + (isCodeBlock ? ' code-block' : '') + (node.text.text.length === 0 ? ' is-empty' : '')}
              data-placeholder={chrome.placeholder}
            >
              {isCodeBlock ? (
                <CodeBlockView
                  text={node.text.text}
                  codeLanguage={node.codeLanguage}
                  searchQuery={searchQuery}
                  searchHit={searchHit}
                  copied={copiedCode}
                  onCopy={handleCopyCode}
                  onChangeLanguage={onChangeCodeLanguage ? lang => onChangeCodeLanguage(node.id, lang) : undefined}
                  editorElement={
                    <PlainTextEditor
                      placementId={placement.id}
                      nodeId={node.id}
                      text={node.text.text}
                      isCodeBlock={true}
                      existingDateRanges={existingDateRanges}
                      existingReferenceRanges={existingReferenceRanges}
                      onInput={(value, before, after) => onTextInput(placement.id, node, value, before, after)}
                      onKeyDown={(event, composing, currentText) => onTextKeyDown(event, row, composing, currentText)}
                      onLinkQuery={onLinkQuery}
                      onMirrorQuery={onMirrorQuery}
                      onSlashQuery={onSlashQuery}
                      onDateQuery={onDateQuery}
                      onPasteFiles={files => onPasteFiles(node.id, files)}
                      onPasteClipboard={onPasteClipboard ? (clipboard, sel) => onPasteClipboard(placement.id, node, clipboard, sel) : undefined}
                      onPasteStructured={onPasteStructured ? (items) => onPasteStructured(placement.id, node, items) : undefined}
                      onPasteLines={lines => onPasteLines(placement.id, node, lines)}
                      onPasteText={(value, sel) => onPasteText(placement.id, node, value, sel)}
                      onSuggest={(text, caret) => onSuggest(placement.id, text, caret)}
                      onBlur={() => onTextBlur(placement.id)}
                    />
                  }
                />
              ) : (
                <>
                  <PlainTextEditor
                    placementId={placement.id}
                    nodeId={node.id}
                    text={node.text.text}
                    isCodeBlock={false}
                    existingDateRanges={existingDateRanges}
                    existingReferenceRanges={existingReferenceRanges}
                    onInput={(value, before, after) => onTextInput(placement.id, node, value, before, after)}
                    onKeyDown={(event, composing, currentText) => onTextKeyDown(event, row, composing, currentText)}
                    onLinkQuery={onLinkQuery}
                    onMirrorQuery={onMirrorQuery}
                    onSlashQuery={onSlashQuery}
                    onDateQuery={onDateQuery}
                    onPasteFiles={files => onPasteFiles(node.id, files)}
                    onPasteClipboard={onPasteClipboard ? (clipboard, sel) => onPasteClipboard(placement.id, node, clipboard, sel) : undefined}
                    onPasteStructured={onPasteStructured ? (items) => onPasteStructured(placement.id, node, items) : undefined}
                    onPasteLines={lines => onPasteLines(placement.id, node, lines)}
                    onPasteText={(value, sel) => onPasteText(placement.id, node, value, sel)}
                    onSuggest={(text, caret) => onSuggest(placement.id, text, caret)}
                    onBlur={() => onTextBlur(placement.id)}
                  />
                  {hasPreview && (
                    <RichPreview
                      doc={displayDoc}
                      nodes={nodes}
                      placementByNode={placementByNode}
                      tagColors={tagColors}
                      searchQuery={searchHit ? searchQuery : undefined}
                      dateFormat={dateFormat}
                      timeFormat={timeFormat}
                      onNavigate={onNavigate}
                      onNavigateDeepLink={onNavigateDeepLink}
                      onToggleTag={onToggleTag}
                      onOpenTagColor={onOpenTagColor}
                      onEditDate={(mark, rect) => onEditDate(placement.id, node.id, mark, rect)}
                      onSearchDate={onSearchDate}
                      onRemoveDate={mark => onRemoveDate(placement.id, node.id, mark)}
                      onOpenLinkPopover={onOpenLinkPopover ? (mark, rect) => onOpenLinkPopover(placement.id, node.id, mark, rect) : undefined}
                    />
                  )}
                </>
              )}
            </div>
            {isDivider && (
              <span
                className="wf-divider-line"
                data-testid="divider-line"
                aria-hidden="true"
                onMouseDown={event => {
                  event.preventDefault()
                  const contentEl = event.currentTarget.parentElement?.querySelector<HTMLElement>('[data-testid="node-content"]')
                  contentEl?.focus()
                }}
              />
            )}
          </div>
          {isTemplate && placement.collapsed && onInstantiateTemplate && (
            <div className="wf-template-bar">
              <button
                type="button"
                className="wf-template-new-btn"
                data-testid="template-instantiate-button"
                onMouseDown={event => event.preventDefault()}
                onClick={event => {
                  event.stopPropagation()
                  onInstantiateTemplate(row)
                }}
              >
                <span>+ New {templateLabel}</span>
              </button>
            </div>
          )}
          {noteVisible && (
            <NoteEditor
              placementId={placement.id}
              nodeId={node.id}
              text={node.note.text}
              doc={node.note}
              nodes={nodes}
              placementByNode={placementByNode}
              dateFormat={dateFormat}
              timeFormat={timeFormat}
              searchQuery={searchHit ? searchQuery : undefined}
              tagColors={tagColors}
              onChange={(value, after) => onNoteChange(placement.id, node, value, after)}
              onExit={reason => onNoteExit(placement.id, node, reason)}
              onNavigate={(direction, column) => onNoteNavigate(placement.id, node, direction, column)}
              onBlur={() => onNoteBlur?.(placement.id, node)}
              onToggleTag={onToggleTag}
              onOpenTagColor={onOpenTagColor}
              onNavigateLink={onNavigate}
              onNavigateDeepLink={onNavigateDeepLink}
              onOpenLinkPopover={
                onOpenNoteLinkPopover
                  ? (mark, rect) => onOpenNoteLinkPopover(placement.id, node.id, mark, rect)
                  : undefined
              }
              onDateQuery={onNoteDateQuery}
              onEditDate={onEditNoteDate ? (mark, rect) => onEditNoteDate(placement.id, node.id, mark, rect) : undefined}
              onSearchDate={onSearchDate}
              onRemoveDate={onRemoveNoteDate ? (mark) => onRemoveNoteDate(placement.id, node.id, mark) : undefined}
              onFormat={onNoteFormat ? (kind, range) => onNoteFormat(placement.id, node, kind, range) : undefined}
              onColorLast={onNoteColorLast ? (range) => onNoteColorLast(placement.id, node, range) : undefined}
              onRequestLink={onNoteRequestLink ? (range) => onNoteRequestLink(placement.id, node, range) : undefined}
              onLinkQuery={onNoteLinkQuery}
              onSuggest={onNoteSuggest ? (val, caret, rect) => onNoteSuggest(placement.id, val, caret, rect) : undefined}
              onPasteText={onNotePasteText ? (val, sel) => onNotePasteText(placement.id, node, val, sel) : undefined}
              onKeyDownExtra={onNoteKeyDownExtra ? (event) => onNoteKeyDownExtra(event, row) : undefined}
            />
          )}
          {attachments.length > 0 && (
            <AttachmentsView
              attachments={attachments}
              imageThumbnailSize={imageThumbnailSize}
              onResize={onResizeAttachment}
              onDelete={onDeleteAttachment}
              onOpenLightbox={onOpenLightbox}
              onOpenSettings={onOpenSettings}
            />
          )}
          {suggestions && <EditorSuggestions
            items={suggestions.items}
            activeIndex={suggestions.activeIndex}
            rect={suggestions.rect}
            onPick={item => suggestions.onPick(placement.id, item)}
            onHover={index => suggestions.onHover(placement.id, index)}
          />}
        </div>
      </div>
      {mirrorMenuOpen && <div
        ref={menuRef}
        className="row-menu"
        data-testid="mirror-menu"
        data-placement={menuPos?.placement ?? 'bottom'}
        role="menu"
        aria-label="Node options"
        onKeyDown={handleMenuKeyDown}
        style={menuPos ? {
          position: 'fixed',
          left: `${menuPos.left}px`,
          top: `${menuPos.top}px`,
          right: 'auto',
          bottom: 'auto',
          zIndex: 1000,
          maxHeight: 'calc(100dvh - 24px)',
          overflowY: 'auto',
        } : {
          position: 'fixed',
          zIndex: 1000,
          visibility: 'hidden',
        }}
      >
        {occurrenceCount > 1 && (
          <div className="wf-rm-mirror-banner" data-testid="mirror-count-banner">
            <Icon name="mirror" size={12} />
            <span>Mirrored in {occurrenceCount} locations</span>
            {onOpenMirrorLocations && (
              <button
                type="button"
                className="wf-rm-see-all"
                data-testid="mirror-see-all"
                onClick={() => onOpenMirrorLocations(row)}
              >
                See them
              </button>
            )}
          </div>
        )}
        <div className="wf-rm-quick-grid">
          <button
            type="button"
            className={'wf-rm-tile' + (node.completedAt ? ' is-done' : '')}
            data-testid="row-menu-complete"
            aria-label={node.completedAt ? 'Uncomplete' : 'Complete'}
            title={`${node.completedAt ? 'Uncomplete' : 'Complete'} (${IS_MAC ? '⌘↵' : 'Ctrl+↵'})`}
            onClick={() => onToggleComplete(row)}
          >
            <Icon name="check" size={15} />
            <span>{node.completedAt ? 'Undo' : 'Done'}</span>
          </button>
          <button
            type="button"
            className={'wf-rm-tile' + (node.note.text ? ' is-active' : '')}
            data-testid="row-menu-note"
            aria-label={node.note.text ? 'Edit note' : 'Add note'}
            title={`${node.note.text ? 'Edit note' : 'Add note'} (⇧↵)`}
            onClick={() => onAddNote(row)}
          >
            <Icon name="edit" size={15} />
            <span>Note</span>
          </button>
          <button
            type="button"
            className="wf-rm-tile"
            data-testid="row-menu-date"
            aria-label="Add date"
            title="Add date"
            onClick={() => onRequestDatePicker?.(row)}
          >
            <Icon name="calendar" size={15} />
            <span>Date</span>
          </button>
          <button
            type="button"
            className="wf-rm-tile"
            data-testid="row-menu-move"
            aria-label="Move to…"
            title="Move to…"
            onClick={() => onOpenMovePicker(row)}
          >
            <Icon name="move" size={15} />
            <span>Move</span>
          </button>
          <button
            type="button"
            className="wf-rm-tile"
            data-testid="upload-file-menu-button"
            aria-label="Upload file"
            title="Upload file"
            onClick={() => onUploadFileRequest(node.id)}
          >
            <Icon name="paperclip" size={15} />
            <span>File</span>
          </button>
        </div>
        {(onMoveToDateQuick || onOpenMoveToDatePicker) && (
          <>
            <div className="wf-rm-section-label">Move to calendar</div>
            <div className="wf-rm-schedule-row" role="group" aria-label="Move to calendar date">
              {onMoveToDateQuick && (
                <>
                  <button
                    type="button"
                    className="wf-rm-sched-btn"
                    data-testid="row-menu-move-today"
                    onClick={() => {
                      onToggleMirrorMenu(placement.id)
                      onMoveToDateQuick(row, 'today')
                    }}
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    className="wf-rm-sched-btn"
                    data-testid="row-menu-move-tomorrow"
                    onClick={() => {
                      onToggleMirrorMenu(placement.id)
                      onMoveToDateQuick(row, 'tomorrow')
                    }}
                  >
                    Tmrw
                  </button>
                  <button
                    type="button"
                    className="wf-rm-sched-btn"
                    data-testid="row-menu-move-next-week"
                    onClick={() => {
                      onToggleMirrorMenu(placement.id)
                      onMoveToDateQuick(row, 'next-week')
                    }}
                  >
                    Next wk
                  </button>
                </>
              )}
              {onOpenMoveToDatePicker && (
                <button
                  type="button"
                  className="wf-rm-sched-btn"
                  data-testid="row-menu-move-date"
                  onClick={event => {
                    const rect = event.currentTarget.getBoundingClientRect()
                    onToggleMirrorMenu(placement.id)
                    onOpenMoveToDatePicker(row, { left: rect.left, bottom: rect.bottom })
                  }}
                >
                  Date…
                </button>
              )}
            </div>
          </>
        )}
        <div className="wf-rm-section-label">Turn into</div>
        <div className="wf-rm-turn-into-grid" role="group" aria-label="Turn into">
          <button
            type="button"
            className={'wf-rm-seg-btn' + (layoutMode === 'list' ? ' active' : '')}
            data-testid="row-menu-bullet"
            aria-pressed={layoutMode === 'list'}
            title={`Turn into Bullet (${IS_MAC ? '⌥⌘0' : 'Alt+Ctrl+0'})`}
            onClick={() => selectLayoutMode('list')}
          >
            <span>Bullet</span>
          </button>
          <button
            type="button"
            className={'wf-rm-seg-btn' + (layoutMode === 'numbered' ? ' active' : '')}
            data-testid="row-menu-numbered"
            aria-pressed={layoutMode === 'numbered'}
            title={`Turn into Numbered (${IS_MAC ? '⌥⌘9' : 'Alt+Ctrl+9'})`}
            onClick={() => selectLayoutMode('numbered')}
          >
            <span>Numbered</span>
          </button>
          <button
            type="button"
            className={'wf-rm-seg-btn' + (layoutMode === 'todo' ? ' active' : '')}
            data-testid="row-menu-todo"
            aria-pressed={layoutMode === 'todo'}
            title={`Turn into To-do (${IS_MAC ? '⌥⌘8' : 'Alt+Ctrl+8'})`}
            onClick={() => selectLayoutMode('todo')}
          >
            <span>To-do</span>
          </button>
          <button
            type="button"
            className={'wf-rm-seg-btn' + (layoutMode === 'h1' ? ' active' : '')}
            data-testid="row-menu-h1"
            aria-pressed={layoutMode === 'h1'}
            title={`Turn into Heading 1 (${IS_MAC ? '⌥⌘1' : 'Alt+Ctrl+1'})`}
            onClick={() => selectLayoutMode('h1')}
          >
            <span>H1</span>
          </button>
          <button
            type="button"
            className={'wf-rm-seg-btn' + (layoutMode === 'h2' ? ' active' : '')}
            data-testid="row-menu-h2"
            aria-pressed={layoutMode === 'h2'}
            title={`Turn into Heading 2 (${IS_MAC ? '⌥⌘2' : 'Alt+Ctrl+2'})`}
            onClick={() => selectLayoutMode('h2')}
          >
            <span>H2</span>
          </button>
          <button
            type="button"
            className={'wf-rm-seg-btn' + (layoutMode === 'h3' ? ' active' : '')}
            data-testid="row-menu-h3"
            aria-pressed={layoutMode === 'h3'}
            title={`Turn into Heading 3 (${IS_MAC ? '⌥⌘3' : 'Alt+Ctrl+3'})`}
            onClick={() => selectLayoutMode('h3')}
          >
            <span>H3</span>
          </button>
          <button
            type="button"
            className={'wf-rm-seg-btn' + (layoutMode === 'paragraph' ? ' active' : '')}
            data-testid="row-menu-paragraph"
            aria-pressed={layoutMode === 'paragraph'}
            title={`Turn into Paragraph (${IS_MAC ? '⌥⌘4' : 'Alt+Ctrl+4'})`}
            onClick={() => selectLayoutMode('paragraph')}
          >
            <span>Paragraph</span>
          </button>
          <button
            type="button"
            className={'wf-rm-seg-btn' + (layoutMode === 'quote' ? ' active' : '')}
            data-testid="row-menu-quote"
            aria-pressed={layoutMode === 'quote'}
            title={`Turn into Quote (${IS_MAC ? '⌥⌘7' : 'Alt+Ctrl+7'})`}
            onClick={() => selectLayoutMode('quote')}
          >
            <span>Quote</span>
          </button>
          <button
            type="button"
            className={'wf-rm-seg-btn' + (layoutMode === 'divider' ? ' active' : '')}
            data-testid="row-menu-divider"
            aria-pressed={layoutMode === 'divider'}
            title="Turn into Divider"
            onClick={() => selectLayoutMode('divider')}
          >
            <span>Divider</span>
          </button>
          <button
            type="button"
            className={'wf-rm-seg-btn' + (layoutMode === 'board' ? ' active' : '')}
            data-testid="row-menu-layout"
            aria-pressed={layoutMode === 'board'}
            title={layoutMode === 'board' ? 'Turn into List' : 'Turn into Board'}
            onClick={() => selectLayoutMode('board')}
          >
            <span>Board</span>
          </button>
          <button
            type="button"
            className={'wf-rm-seg-btn' + (isCodeBlock ? ' active' : '')}
            data-testid="row-menu-code-block"
            aria-pressed={isCodeBlock}
            title={`Turn into Code block (${IS_MAC ? '⌥⌘6' : 'Alt+Ctrl+6'})`}
            onClick={() => selectLayoutMode('code')}
          >
            <span>Code</span>
          </button>
        </div>
        <hr className="wf-menu-divider" />
        <div className="wf-rm-list">
          {isCompactLayoutItem && (
            <button
              type="button"
              className="wf-rm-item"
              data-testid="row-menu-zoom"
              onClick={() => {
                onToggleMirrorMenu(placement.id)
                onZoom(placement.id)
              }}
            >
              <Icon name="expandFull" size={14} />
              <span>Zoom in</span>
            </button>
          )}
          {onOpenInPane && (
            <button
              type="button"
              className="wf-rm-item"
              data-testid="row-menu-open-pane"
              aria-label="Open in new pane"
              onClick={() => {
                onToggleMirrorMenu(placement.id)
                onOpenInPane(placement.id)
              }}
            >
              <Icon name="panel" size={14} />
              <span>Open in new pane</span>
            </button>
          )}
          <button
            type="button"
            className="wf-rm-item"
            data-testid="row-menu-copy-link"
            aria-label="Copy internal link"
            onClick={() => {
              onToggleMirrorMenu(placement.id)
              onCopyInternalLink(placement.id)
            }}
          >
            <Icon name="link" size={14} />
            <span>Copy internal link</span>
          </button>
          <button
            type="button"
            className="wf-rm-item"
            aria-label="Create mirror"
            onClick={() => onCreateMirror(row)}
          >
            <Icon name="mirror" size={14} />
            <span>Create mirror</span>
          </button>
          {onCopyMirror && (
            <button
              type="button"
              className="wf-rm-item"
              data-testid="row-menu-copy-mirror"
              aria-label="Copy mirror"
              onClick={() => onCopyMirror(row)}
            >
              <Icon name="copy" size={14} />
              <span>Copy mirror</span>
            </button>
          )}
          {onDuplicate && (
            <button
              type="button"
              className="wf-rm-item"
              data-testid="row-menu-duplicate"
              aria-label="Duplicate"
              onClick={() => onDuplicate(row)}
            >
              <Icon name="copy" size={14} />
              <span>Duplicate</span>
            </button>
          )}
          {hasChildren && onExpandCollapseAll && (
            <button
              type="button"
              className="wf-rm-item"
              data-testid="row-menu-expand-all"
              aria-label="Expand or collapse all"
              onClick={() => onExpandCollapseAll(row)}
            >
              <Icon name="expandFull" size={14} />
              <span>Expand / Collapse all</span>
            </button>
          )}
          {hasChildren && onSortChildren && (
            <button
              type="button"
              className="wf-rm-item"
              data-testid="row-menu-sort"
              aria-label="Sort children A to Z"
              onClick={() => onSortChildren(row, 'az')}
            >
              <Icon name="sliders" size={14} />
              <span>Sort A→Z</span>
            </button>
          )}
          {onToggleTemplate && (
            <button
              type="button"
              className="wf-rm-item"
              data-testid="row-menu-template"
              aria-label={isTemplate ? 'Remove template' : 'Make template'}
              onClick={() => onToggleTemplate(row)}
            >
              <Icon name="layers" size={14} />
              <span>{isTemplate ? 'Remove template' : 'Make template'}</span>
            </button>
          )}
          {onExportRow && (
            <button
              type="button"
              className="wf-rm-item"
              data-testid="row-menu-export"
              aria-label="Export"
              onClick={() => onExportRow(row)}
            >
              <Icon name="download" size={14} />
              <span>Export</span>
            </button>
          )}
          {occurrenceCount > 1 && (
            <button
              type="button"
              className="wf-rm-item"
              aria-label="Detach mirror"
              onClick={() => onDetachMirror(row)}
            >
              <Icon name="unlink" size={14} />
              <span>Detach mirror</span>
            </button>
          )}
        </div>
        <hr className="wf-menu-divider" />
        <div className="wf-rm-footer">
          <button
            type="button"
            className="wf-rm-footer-btn"
            aria-label="Remove occurrence"
            title={occurrenceCount > 1 ? 'Remove this mirror occurrence' : 'Remove occurrence'}
            onClick={() => onRemoveOccurrence(row)}
          >
            <Icon name="close" size={13} />
            <span>{occurrenceCount > 1 ? 'Remove copy' : 'Remove'}</span>
          </button>
          <button
            type="button"
            className="wf-rm-footer-btn danger"
            aria-label="Delete all mirrors"
            title={occurrenceCount > 1 ? 'Delete all mirrors' : 'Delete item'}
            onClick={() => onDeleteAllMirrors(row)}
          >
            <Icon name="trash" size={13} />
            <span>{occurrenceCount > 1 ? 'Delete all' : 'Delete'}</span>
          </button>
        </div>
      </div>}
      {!isCompactLayoutItem && !placement.collapsed && backlinks.length > 0 && (
        <InlineBacklinks
          entries={backlinks}
          workspace={workspace}
          nodes={nodes}
          placementsById={placementsById}
          placementByNode={placementByNode}
          depth={indent + 1}
          onOpenSource={onOpenBacklinkSource}
          onZoom={onZoom}
          onEditBacklink={onEditBacklink}
        />
      )}
    </div>
  )
}, propsEqual)
