import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { activePaneIdForElement, contentFor, directedSelectionOffset, isCaretOnVisualEdge, noteFor, restoreCaret, restoreDirectedSelection, restoreNoteCaret, rowFor, selectionOffset, selectionRect } from './caret'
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
  reorderStarred,
  listShortcuts,
  createShortcut,
  updateShortcut,
  deleteShortcut,
  fetchFoundDates,
  fetchTags,
  loadTagColors,
  saveTagColor,
  loadSettings,
  saveSettings,
  fetchLinkTitle,
} from './api'
import {
  type AppSettings,
  type Attachment,
  type BacklinkEntry,
  type Command,
  type CommandResult,
  type Cursor,
  type FoundDateItem,
  type LayoutMode,
  type Mark,
  type Node,
  type NodeId,
  type Placement,
  type PlacementId,
  type RichText,
  type ShortcutItem,
  type SortBy,
  type StarredItem,
  type TagIndexEntry,
  type TextColorId,
  type Workspace,
} from './domain'
import { applyCommandResult, applyWorkspaceDelta, children, loadShowCompleted, loadSidebarOpen, path, saveShowCompleted, saveSidebarOpen, visible, workspaceIndex, type Row } from './workspace'
import { rankBetween } from './rank'
import { extractTokens, parseQuery, searchRows, suggestionsFor, toggleQueryToken, trailingToken, type Query } from './search'
import { CrumbChevron, ExpandTriangle, Icon } from './icons'
import { cleanTemplateTitle, hasTemplateTag, NodeRow, type NodeRowChrome } from './editor/NodeRow'
import { SelectionToolbar, type ToolbarSelection, type ToolbarSelectionTarget } from './editor/SelectionToolbar'
import { InternalLinkPicker, linkCandidates, pickerItemCount } from './editor/InternalLinkPicker'
import { BacklinksPanel } from './editor/BacklinksPanel'
import { ImageLightbox } from './editor/AttachmentsView'
import { DEFAULT_DATE_FORMAT, DEFAULT_TIME_FORMAT, formatDateWithPattern, formatIsoDate, type TimeFormat, type WeekStart } from './dates'
import {
  buildCalendarMigrationPlan,
  buildEnsureCalendarDayPlan,
  computeCalendarDotDates,
  findCalendarFoundDates,
  findCalendarRoot,
  getCalendarContext,
  parseCalendarLevels,
  resolveCalendarQuickDate,
  serializeCalendarLevels,
  type CalendarLayoutConfig,
} from './calendar'
import {
  CALENDAR_DRAG_MIME,
  CalendarBar,
  CalendarFoundDatesPanel,
  CalendarLayoutModal,
  MoveToDatePopover,
} from './editor/CalendarBar'
import { activeColorInRange, applyInlineMarkdownTrigger, applyInternalLink, applyLink, applyTextEdit, atomicDateDeletionRange, dateMarksOf, diffText, hasActiveFormat, insertDateMark, insertExternalLink, insertReference, mergeRichText, normalizeMarks, parseExternalUrl, parseInternalLinkTarget, reconcileExternalLinks, reconcileReferences, reformatDocDates, removeDateMark, replaceDateMark, replaceLinkLabel, safeHref, setFormat, setTextColor, snapOffsetOutOfDate, splitRichText, stepOffsetAcrossDate, toggleFormat, type FormatKind } from './editor/richText'
import { renderInlineRichText, RichPreview } from './editor/RichPreview'
import { CodeBlockView } from './editor/CodeBlockView'
import { TypingGroupTracker } from './editor/typing'
import { linkQuery, mirrorQuery, slashQuery, syncPlainContentDom, type DateQueryState, type LinkQueryState, type MirrorQueryState, type ParsedPasteItem, type PastedLine, type SlashQueryState } from './editor/PlainTextEditor'
import { DatePickerPopover, DateSuggestionPopup } from './editor/DatePicker'
import { Board, type BoardMode, type BoardRowView } from './Board'
import { beginPointerDrag, resolveDrop, type DragSelection, type ResolvedMove } from './drag'
import { computeNumberedIndices, deriveWorkspace } from './derived'
import { EditorSuggestions, SearchControls } from './SearchControls'
import { Interchange, type ExportScope } from './Interchange'
import { SettingsModal } from './SettingsModal'
import { focusFirstFocusable, ModalFrame, trapTabKey } from './Modal'
import {
  QuickJumpModal,
  ShortcutPromptModal,
  ShortcutsDrawer,
  InlineMirrorPicker,
  SlashCommandMenu,
  MovePickerModal,
  MultiSelectMenu,
  TagColorMenu,
  TagManagerModal,
  TemplatePickerModal,
  MirrorLocationsModal,
  LinkPopover,
  buildBreadcrumbs,
  slashCommandsFor,
  type InlineMirrorCandidate,
  type MirrorLocationItem,
  type SlashCommandId,
  type TemplateOption,
} from './ProductivityModals'
import '@fontsource-variable/inter/wght.css'
import '@fontsource-variable/inter/wght-italic.css'
import './board.css'
import './editor/editor.css'
import './features.css'

const EMPTY_ATTACHMENTS: readonly Attachment[] = []
const EMPTY_BACKLINKS: readonly BacklinkEntry[] = []
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
const LAST_LINK_PARENT_KEY = 'onelist:lastLinkParent'
const LAST_HIGHLIGHT_COLOR_KEY = 'onelist:lastHighlightColor'
const SIDEBAR_EXPANDED_KEY = 'onelist:sidebarExpanded'
const SIDEBAR_HOME_OPEN_KEY = 'onelist:sidebarHomeOpen'
const SIDEBAR_STARRED_OPEN_KEY = 'onelist:sidebarStarredOpen'
const MIRROR_CLIPBOARD_PREFIX = 'onelist-mirror://'
const MIRROR_SESSION_KEY = 'onelist:copiedMirror'

function loadSidebarExpanded(): Set<PlacementId> {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_EXPANDED_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((v): v is PlacementId => typeof v === 'string' && v.length > 0))
    }
  } catch { /* ignore */ }
  return new Set()
}

function saveSidebarExpanded(ids: ReadonlySet<PlacementId>) {
  try {
    window.localStorage.setItem(SIDEBAR_EXPANDED_KEY, JSON.stringify([...ids]))
  } catch { /* ignore */ }
}

function loadSidebarBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === 'true') return true
    if (raw === 'false') return false
  } catch { /* ignore */ }
  return fallback
}

function saveSidebarBool(key: string, value: boolean) {
  try {
    window.localStorage.setItem(key, value ? 'true' : 'false')
  } catch { /* ignore */ }
}

function currentLocalDateTime(): { localDate: string; localTime: string } {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  return { localDate: `${y}-${m}-${d}`, localTime: `${hh}:${mm}` }
}
const VALID_TEXT_COLORS: ReadonlySet<string> = new Set([
  'red', 'orange', 'yellow', 'green', 'teal', 'sky', 'blue', 'purple', 'pink', 'gray',
])
const RESET_ON_EMPTY_ENTER: ReadonlySet<LayoutMode> = new Set([
  'todo', 'numbered', 'h1', 'h2', 'h3', 'paragraph', 'quote',
])
const REVERT_ON_BACKSPACE: ReadonlySet<LayoutMode> = new Set([
  'todo', 'numbered', 'h1', 'h2', 'h3', 'paragraph', 'quote', 'divider',
])

const SLASH_LAYOUT_MODES: Partial<Record<SlashCommandId, LayoutMode>> = {
  bullet: 'list',
  numbered: 'numbered',
  todo: 'todo',
  h1: 'h1',
  h2: 'h2',
  h3: 'h3',
  paragraph: 'paragraph',
  quote: 'quote',
  divider: 'divider',
}

function loadLastHighlightColor(): TextColorId {
  try {
    const raw = window.localStorage.getItem(LAST_HIGHLIGHT_COLOR_KEY)
    if (raw && VALID_TEXT_COLORS.has(raw)) return raw as TextColorId
  } catch { /* ignore */ }
  return 'yellow'
}

function saveLastHighlightColor(color: TextColorId): void {
  try {
    window.localStorage.setItem(LAST_HIGHLIGHT_COLOR_KEY, color)
  } catch { /* ignore */ }
}

function layoutModeFromShortcut(event: {
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  code: string
  key: string
}): LayoutMode | null {
  if (!((event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey)) return null
  switch (event.code) {
    case 'Digit1': return 'h1'
    case 'Digit2': return 'h2'
    case 'Digit3': return 'h3'
    case 'Digit4': return 'paragraph'
    case 'Digit6': return 'code'
    case 'Digit7': return 'quote'
    case 'Digit8': return 'todo'
    case 'Digit9': return 'numbered'
    case 'Digit0': return 'list'
  }
  switch (event.key) {
    case '1': return 'h1'
    case '2': return 'h2'
    case '3': return 'h3'
    case '4': return 'paragraph'
    case '6': return 'code'
    case '7': return 'quote'
    case '8': return 'todo'
    case '9': return 'numbered'
    case '0': return 'list'
  }
  return null
}

function splitDocByNewlines(doc: RichText): RichText[] {
  const docs: RichText[] = []
  let remaining = doc
  while (true) {
    const nl = remaining.text.indexOf('\n')
    if (nl < 0) {
      docs.push(remaining)
      break
    }
    const [lineDoc, afterLine] = splitRichText(remaining, nl)
    const [, nextRemaining] = splitRichText(afterLine, 1)
    docs.push(lineDoc)
    remaining = nextRemaining
  }
  return docs
}

type BlockMarkdownMatch = {
  layoutMode: LayoutMode
  prefixLen: number
  complete?: boolean
}

function matchBlockMarkdownPrefix(
  value: string,
  caret: number,
  currentLayoutMode: LayoutMode,
): BlockMarkdownMatch | null {
  if (currentLayoutMode === 'code') return null
  if (currentLayoutMode !== 'divider' && (value === '---' || value === '--- ') && caret === value.length) {
    return { layoutMode: 'divider', prefixLen: value.length }
  }
  const rules: Array<{ re: RegExp; layoutMode: LayoutMode; complete?: boolean }> = [
    { re: /^### /, layoutMode: 'h3' },
    { re: /^## /, layoutMode: 'h2' },
    { re: /^# /, layoutMode: 'h1' },
    { re: /^1\. /, layoutMode: 'numbered' },
    { re: /^- \[[xX]\] /, layoutMode: 'todo', complete: true },
    { re: /^\[[xX]\] /, layoutMode: 'todo', complete: true },
    { re: /^- \[ \] /, layoutMode: 'todo' },
    { re: /^\[ \] /, layoutMode: 'todo' },
    { re: /^\[\] /, layoutMode: 'todo' },
    { re: /^> /, layoutMode: 'quote' },
  ]
  for (const rule of rules) {
    const match = rule.re.exec(value)
    if (match && caret === match[0].length) {
      if (!rule.complete && currentLayoutMode === rule.layoutMode) return null
      return { layoutMode: rule.layoutMode, prefixLen: match[0].length, complete: rule.complete }
    }
  }
  return null
}

function loadLastLinkParent(): PlacementId | null {
  try {
    const raw = window.localStorage.getItem(LAST_LINK_PARENT_KEY)
    return raw ? (raw as PlacementId) : null
  } catch {
    return null
  }
}

function saveLastLinkParent(id: PlacementId): void {
  try {
    window.localStorage.setItem(LAST_LINK_PARENT_KEY, id)
  } catch { /* ignore storage errors */ }
}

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
type PendingColumnWidth = { version: number; value: number | null }
type PendingCodeLanguage = { version: number; value: string | null }
type PendingNode = { text?: PendingField; note?: PendingField; layoutMode?: PendingLayout; columnWidth?: PendingColumnWidth; codeLanguage?: PendingCodeLanguage }
type PendingMap = Record<string, PendingNode>
type PendingFocus = { placementId: PlacementId; start?: number; end?: number; target: 'content' | 'note'; paneId?: string }
type PickerState = Omit<LinkQueryState, 'placementId' | 'nodeId'> & {
  placementId: PlacementId
  nodeId: NodeId
  active: number
  target?: ToolbarSelectionTarget
}
type PaneState = {
  id: string
  rootId: PlacementId
  query: string
  showCompleted: boolean
  historyStack: PlacementId[]
  historyIndex: number
  widthPx: number | null
}
type ShortcutPromptState = {
  title: string
  targetType: 'placement' | 'search'
  placementId: PlacementId | null
  query: string | null
  label: string
  existingId?: string
  initialCode?: string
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
      initialTime?: string
      initialEndTime?: string
      target?: 'content' | 'note'
      rect: { left: number; bottom: number }
    }
  | {
      mode: 'edit'
      placementId: PlacementId
      nodeId: NodeId
      mark: Extract<Mark, { kind: 'date' }>
      target?: 'content' | 'note'
      rect: { left: number; bottom: number }
    }
type DateSuggestState = DateQueryState & { target?: 'content' | 'note' }
type EditorSuggestion = {
  placementId: PlacementId
  start: number
  end: number
  items: string[]
  index: number
  rect?: { left: number; bottom: number }
  target?: ToolbarSelectionTarget
  nodeId?: NodeId
}
type QueueMeta = {
  upTo?: number
  focusVersion?: number
  restore?: boolean
  target?: 'content' | 'note'
  focusSelection?: { start?: number; end?: number }
  preserveSelection?: boolean
  splitPlacementId?: PlacementId
  refreshMeta?: boolean
  focusFirstCreated?: boolean
  onDone?: (nextWorkspace: Workspace) => void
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
  newLayoutMode?: LayoutMode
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
  onOpenInPane: (placementId: PlacementId) => void
  onOpenSettings: () => void
  onToggleMirrorMenu: (placementId: PlacementId) => void
  onCopyInternalLink: (placementId: PlacementId) => void
  onCreateMirror: (row: Row) => void
  onDetachMirror: (row: Row) => void
  onRemoveOccurrence: (row: Row) => void
  onDeleteAllMirrors: (row: Row) => void
  onToggleComplete: (row: Row) => void
  onToggleLayout: (row: Row) => void
  onToggleCodeBlock: (row: Row) => void
  onSetLayoutMode: (row: Row, mode: LayoutMode) => void
  onChangeCodeLanguage: (nodeId: NodeId, codeLanguage: string | null) => void
  onRequestDatePicker: (row: Row) => void
  onAddNote: (row: Row) => void
  onOpenMovePicker: (row: Row) => void
  onMoveToDateQuick: (row: Row, kind: 'today' | 'tomorrow' | 'next-week') => void
  onOpenMoveToDatePicker: (row: Row, rect: { left: number; bottom: number }) => void
  onBulletPointerDown: (event: ReactPointerEvent<HTMLAnchorElement>, placementId: PlacementId) => void
  onUploadFileRequest: (nodeId: NodeId) => void
  onDropFiles: (nodeId: NodeId, files: File[], position?: 'before' | 'inside' | 'after', placementId?: PlacementId) => void
  onPasteFiles: (nodeId: NodeId, files: File[]) => void
  onPasteClipboard: (placementId: PlacementId, node: Node, clipboard: DataTransfer, selection: { start: number; end: number }) => boolean
  onPasteStructured: (placementId: PlacementId, node: Node, items: ParsedPasteItem[]) => void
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
  onNoteBlur: (placementId: PlacementId, node: Node) => void
  onNoteFormat: (placementId: PlacementId, node: Node, kind: FormatKind, range: { start: number; end: number }) => void
  onNoteColorLast: (placementId: PlacementId, node: Node, range: { start: number; end: number }) => void
  onNoteRequestLink: (placementId: PlacementId, node: Node, range: { start: number; end: number }) => void
  onNoteLinkQuery: (state: LinkQueryState | null) => void
  onNoteSuggest: (placementId: PlacementId, text: string, caret: number, rect: { left: number; bottom: number } | null) => void
  onNotePasteText: (placementId: PlacementId, node: Node, text: string, selection: { start: number; end: number }) => boolean
  onNoteKeyDownExtra: (event: KeyboardEvent<HTMLTextAreaElement>, row: Row) => boolean
  onOpenNoteLinkPopover: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'link' }>, rect: { left: number; bottom: number }) => void
  onNoteDateQuery: (state: DateQueryState | null) => void
  onEditNoteDate: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'date' }>, rect: { left: number; bottom: number }) => void
  onRemoveNoteDate: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'date' }>) => void
  onNavigate: (nodeId: NodeId) => void
  onNavigateDeepLink: (placementId: PlacementId) => void
  onOpenBacklinkSource: (nodeId: NodeId) => void
  onEditBacklink: (nodeId: NodeId, newText: string) => void
  onDragStart: (event: ReactPointerEvent<HTMLButtonElement>, placementId: PlacementId, kind: 'row' | 'card') => void
  onDuplicate: (row: Row) => void
  onCopyMirror: (row: Row) => void
  onExpandCollapseAll: (row: Row) => void
  onSortChildren: (row: Row, sortBy: SortBy) => void
  onExportRow: (row: Row) => void
  onToggleTemplate: (row: Row) => void
  onInstantiateTemplate: (row: Row) => void
  onOpenMirrorLocations: (row: Row) => void
  onOpenLinkPopover: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'link' }>, rect: { left: number; bottom: number }) => void
}
type SuggestionHandlers = {
  onPick: (placementId: PlacementId, item: string) => void
  onHover: (placementId: PlacementId, index: number) => void
}
type AppActions = {
  toggleCollapse: (placementId: PlacementId) => void
  zoom: (placementId: PlacementId) => void
  openInPane: (placementId: PlacementId) => void
  openSettings: () => void
  toggleMirrorMenu: (placementId: PlacementId) => void
  copyInternalLink: (placementId: PlacementId) => void
  createMirror: (row: Row) => void
  copyMirror: (row: Row) => void
  detachMirror: (row: Row) => void
  removeOccurrence: (row: Row) => void
  deleteAllMirrors: (row: Row) => void
  duplicateRow: (row: Row) => void
  expandCollapseAll: (row: Row) => void
  sortChildrenRow: (parentPlacementId: PlacementId, sortBy: SortBy) => void
  exportRow: (row: Row) => void
  toggleTemplateTag: (row: Row) => void
  instantiateTemplateFromRow: (row: Row) => void
  openMirrorLocations: (row: Row) => void
  openLinkPopover: (placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'link' }>, rect: { left: number; bottom: number }) => void
  toggleCompleteRow: (row: Row) => void
  toggleLayoutRow: (row: Row) => void
  toggleCodeBlockRow: (row: Row) => void
  setRowLayoutMode: (row: Row, mode: LayoutMode) => void
  setCodeLanguage: (nodeId: NodeId, codeLanguage: string | null) => void
  openDatePickerForRow: (row: Row) => void
  addNoteRow: (row: Row) => void
  openMovePicker: (row: Row) => void
  openMovePickerForFocused: () => void
  moveToDateQuick: (row: Row, kind: 'today' | 'tomorrow' | 'next-week') => void
  openMoveToDatePicker: (row: Row, rect: { left: number; bottom: number }) => void
  bulletPointerDown: (event: ReactPointerEvent<HTMLAnchorElement>, placementId: PlacementId) => void
  uploadFileRequest: (nodeId: NodeId) => void
  uploadFiles: (nodeId: NodeId, files: File[], position?: 'before' | 'inside' | 'after', placementId?: PlacementId) => void
  pasteClipboard: (placementId: PlacementId, node: Node, clipboard: DataTransfer, selection: { start: number; end: number }) => boolean
  pasteStructured: (placementId: PlacementId, node: Node, items: ParsedPasteItem[]) => void
  pasteLines: (placementId: PlacementId, node: Node, lines: PastedLine[]) => void
  pasteText: (placementId: PlacementId, node: Node, text: string, selection: { start: number; end: number }) => boolean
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
  toggleTag: (token: string) => void
  openTagColor: (tag: string, rect: { left: number; bottom: number }) => void
  editDate: RowHandlers['onEditDate']
  searchDate: RowHandlers['onSearchDate']
  removeDate: RowHandlers['onRemoveDate']
  noteChange: RowHandlers['onNoteChange']
  noteExit: (placementId: PlacementId, node: Node) => void
  noteNavigate: (placementId: PlacementId, node: Node, direction: 'up' | 'down' | 'left' | 'right', column: number) => void
  noteBlur: (placementId: PlacementId, node: Node) => void
  noteFormat: RowHandlers['onNoteFormat']
  noteColorLast: RowHandlers['onNoteColorLast']
  noteRequestLink: RowHandlers['onNoteRequestLink']
  noteLinkQuery: RowHandlers['onNoteLinkQuery']
  noteSuggest: RowHandlers['onNoteSuggest']
  notePasteText: RowHandlers['onNotePasteText']
  noteKeyDownExtra: RowHandlers['onNoteKeyDownExtra']
  openNoteLinkPopover: RowHandlers['onOpenNoteLinkPopover']
  noteDateQuery: RowHandlers['onNoteDateQuery']
  editNoteDate: RowHandlers['onEditNoteDate']
  removeNoteDate: RowHandlers['onRemoveNoteDate']
  navigate: (nodeId: NodeId) => void
  navigateDeepLink: (placementId: PlacementId) => void
  openBacklinkSource: (nodeId: NodeId) => void
  editBacklink: (nodeId: NodeId, newText: string) => void
  suggestionPick: (placementId: PlacementId, item: string) => void
  suggestionHover: (placementId: PlacementId, index: number) => void
  dragStart: RowHandlers['onDragStart']
  addChild: (parentId: PlacementId) => void
  resizeColumn: (columnPlacementId: PlacementId, width: number | null, columnNodeId: NodeId) => void
  startColumnDrag: (event: ReactPointerEvent<HTMLElement>, placementId: PlacementId, sourceKind?: 'handle' | 'bullet') => void
  startCardBulletDrag: (event: ReactPointerEvent<HTMLAnchorElement>, placementId: PlacementId) => void
  movePlacement: (placementId: PlacementId, parentPlacementId: PlacementId, rank: string, selection: DragSelection) => void
  dropResolvedMove: (placementId: PlacementId, move: ResolvedMove, selection: DragSelection) => void
  hoverExpandCollapsed: (placementId: PlacementId) => void
  batchCompleteSelected: () => void
  batchToggleFormat: (kind: FormatKind) => void
  batchIndentSelected: () => void
  batchOutdentSelected: () => void
  batchReorderSelected: (direction: 'up' | 'down') => void
  batchDuplicateSelected: () => void
  batchMirrorSelected: () => void
  batchExpandAllSelected: () => void
  batchCollapseAllSelected: () => void
  batchExportSelected: () => void
  batchConvertToCodeBlock: () => void
  batchConvertToQuoteBlock: () => void
  batchSetLayoutMode: (mode: LayoutMode) => void
  batchDeleteSelected: () => void
  clearSelection: () => void
  zoomHome: () => void
  zoomOut: () => void
  zoomSiblingPage: (direction: 'prev' | 'next') => void
  focusSiblingRow: (direction: 'prev' | 'next') => void
  toggleShowCompleted: () => void
  toggleStarPage: () => void
  toggleSidebar: () => void
  openCalendarToday: () => void
  splitNewPane: () => void
  focusOrOpenPane: (paneNumber: number) => void
  openFocusedInPane: (paneNumber: number) => void
  closeActivePane: () => void
  returnFocusToOutline: () => void
}

function shortId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 12)
}

function mergeNode(node: Node, pending: PendingMap): Node {
  const entry = pending[node.id]
  if (!entry) return node
  return {
    ...node,
    text: entry.text?.doc ?? node.text,
    note: entry.note?.doc ?? node.note,
    layoutMode: entry.layoutMode?.value ?? node.layoutMode,
    columnWidth: entry.columnWidth ? entry.columnWidth.value : node.columnWidth,
    codeLanguage: entry.codeLanguage ? entry.codeLanguage.value : node.codeLanguage,
  }
}

function buildEffectiveWorkspace(workspace: Workspace, pending: PendingMap, splits: OptimisticSplit[]): Workspace {
  const pendingEntries = Object.entries(pending)
  const hasPending = pendingEntries.length > 0
  if (!splits.length) {
    if (!hasPending) return workspace
    const { nodes } = workspaceIndex(workspace)
    const upsertNodes: Node[] = []
    for (const [id] of pendingEntries) {
      const node = nodes.get(id as NodeId)
      if (node) upsertNodes.push(mergeNode(node, pending))
    }
    if (!upsertNodes.length) return workspace
    return applyWorkspaceDelta(workspace, {
      nodes: { upsert: upsertNodes, delete: [] },
      edges: { upsert: [], delete: [] },
      placements: { upsert: [], delete: [] },
    })
  }
  const index = workspaceIndex(workspace)
  const patchedNodes = new Map<NodeId, Node>()
  const patchedPlacements = new Map<PlacementId, Placement>()
  const splitVersion = new Map<NodeId, number>()
  const getNode = (id: NodeId) => patchedNodes.get(id) ?? index.nodes.get(id)
  for (const split of splits) {
    const source = getNode(split.sourceNodeId)
    if (source) patchedNodes.set(split.sourceNodeId, { ...source, text: split.leftDoc })
    patchedNodes.set(split.newNodeId, {
      id: split.newNodeId,
      text: split.rightDoc,
      note: { text: '', marks: [] },
      completedAt: null,
      layoutMode: split.newLayoutMode ?? 'list',
    })
    if (!index.placements.has(split.newPlacementId) && !patchedPlacements.has(split.newPlacementId)) {
      patchedPlacements.set(split.newPlacementId, {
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
    for (const [id, entry] of pendingEntries) {
      const nodeId = id as NodeId
      const node = getNode(nodeId)
      if (!node) continue
      const baseVersion = splitVersion.get(nodeId) ?? -1
      const text = entry.text && entry.text.version > baseVersion ? entry.text.doc : node.text
      const note = entry.note ? entry.note.doc : node.note
      const layoutMode = entry.layoutMode ? entry.layoutMode.value : node.layoutMode
      const columnWidth = entry.columnWidth ? entry.columnWidth.value : node.columnWidth
      patchedNodes.set(nodeId, { ...node, text, note, layoutMode, columnWidth })
    }
  }
  return applyWorkspaceDelta(workspace, {
    nodes: { upsert: [...patchedNodes.values()], delete: [] },
    edges: { upsert: [], delete: [] },
    placements: { upsert: [...patchedPlacements.values()], delete: [] },
  })
}

function mirrorMenuButton(placementId: PlacementId) {
  return rowFor(placementId)?.querySelector<HTMLElement>('[data-testid="mirror-menu-button"]') ?? null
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
  const [term, setTerm] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const filtered = useMemo(() => {
    const q = term.trim().toLowerCase()
    if (!q) return locations
    return locations.filter(location => location.label.toLowerCase().includes(q))
  }, [locations, term])
  const clampedActive = filtered.length ? Math.min(active, filtered.length - 1) : 0

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-option-index="${clampedActive}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [clampedActive, filtered.length])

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
      <button type="button" aria-label="Close mirror location picker" onClick={onClose}>
        <Icon name="close" size={14} />
      </button>
    </header>
    <p className="picker-source">Choose where to show “{source.node.text.text || 'Untitled'}”.</p>
    <input
      type="text"
      className="wf-jump-input"
      placeholder="Filter destinations…"
      aria-label="Filter mirror destinations"
      value={term}
      onChange={event => {
        setTerm(event.target.value)
        setActive(0)
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' && filtered.length) {
          event.preventDefault()
          setActive((clampedActive + 1) % filtered.length)
        } else if (event.key === 'ArrowUp' && filtered.length) {
          event.preventDefault()
          setActive((clampedActive - 1 + filtered.length) % filtered.length)
        } else if (event.key === 'Enter' && filtered.length) {
          event.preventDefault()
          onChoose(filtered[clampedActive].id)
        }
      }}
    />
    <div ref={listRef} className="mirror-destinations" role="listbox" aria-label="Mirror destinations">
      {filtered.length === 0 ? (
        <div className="wf-jump-empty">No matching destinations.</div>
      ) : (
        filtered.map((location, index) => <button
          type="button"
          key={location.id}
          role="option"
          aria-selected={index === clampedActive}
          data-option-index={index}
          className={index === clampedActive ? 'active' : undefined}
          data-testid="mirror-destination"
          data-placement-id={location.id}
          onMouseEnter={() => setActive(index)}
          onClick={() => onChoose(location.id)}
        >{location.label}</button>)
      )}
    </div>
  </ModalFrame>
}

function headingDirectedSelectionOffset(container: HTMLElement): { anchor: number; focus: number; start: number; end: number } {
  const sel = window.getSelection()
  if (!sel?.rangeCount || !sel.anchorNode || !sel.focusNode) return { anchor: 0, focus: 0, start: 0, end: 0 }
  if (!container.contains(sel.anchorNode) || !container.contains(sel.focusNode)) return { anchor: 0, focus: 0, start: 0, end: 0 }
  const offset = (node: globalThis.Node, at: number) => {
    const range = document.createRange()
    range.selectNodeContents(container)
    range.setEnd(node, at)
    return range.toString().length
  }
  const anchor = offset(sel.anchorNode, sel.anchorOffset)
  const focus = offset(sel.focusNode, sel.focusOffset)
  return { anchor, focus, start: Math.min(anchor, focus), end: Math.max(anchor, focus) }
}

function headingSelectionOffset(container: HTMLElement): { start: number; end: number } {
  const { start, end } = headingDirectedSelectionOffset(container)
  return { start, end }
}

function headingCaretRect(container: HTMLElement): { left: number; top: number; bottom: number; right: number; width: number; height: number } {
  const sel = window.getSelection()
  if (sel?.rangeCount) {
    const rect = sel.getRangeAt(0).getBoundingClientRect()
    if (rect.width || rect.height) {
      return { left: rect.left, top: rect.top, bottom: rect.bottom, right: rect.right, width: rect.width, height: rect.height }
    }
  }
  const box = container.getBoundingClientRect()
  return { left: box.left, top: box.top, bottom: box.bottom, right: box.right, width: box.width, height: box.height }
}

function docNeedsRichPreview(doc: RichText, query?: Query): boolean {
  if (!doc.text) return false
  if (doc.marks.length > 0) return true
  if (doc.text.includes('#') || doc.text.includes('@')) return true
  if (query && (query.text.length > 0 || query.tags.length > 0 || query.mentions.length > 0 || query.noteText.length > 0)) return true
  return false
}

function withInlineTokenMarks(doc: RichText): RichText {
  if (!doc.text.includes('#') && !doc.text.includes('@')) return doc
  const extracted = extractTokens(doc.text)
  if (extracted.tokens.length === 0) return doc
  const extra: Mark[] = extracted.tokens.map(token => ({
    kind: token.kind,
    start: token.start,
    end: token.end,
    value: token.raw,
  }))
  return { text: doc.text, marks: normalizeMarks([...doc.marks, ...extra], doc.text.length) }
}

function singleLineNodeTitle(node: Node | undefined): string {
  if (!node) return 'Untitled'
  if (node.layoutMode === 'code') {
    const first = node.text.text.split('\n').map(l => l.trim()).find(Boolean)
    return first || 'Code block'
  }
  return node.text.text || 'Untitled'
}

function setHeadingSelection(el: HTMLElement, anchor: number, focus: number) {
  if (anchor === focus) {
    setHeadingCaret(el, anchor)
    return
  }
  const sel = window.getSelection()
  if (!sel) return
  const locateInEl = (target: number): { node: globalThis.Node; offset: number } => {
    let remaining = Math.max(0, target)
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let textNode = walker.nextNode() as Text | null
    let last: Text | null = null
    while (textNode) {
      last = textNode
      if (remaining <= textNode.data.length) return { node: textNode, offset: remaining }
      remaining -= textNode.data.length
      textNode = walker.nextNode() as Text | null
    }
    if (last) return { node: last, offset: last.data.length }
    return { node: el, offset: 0 }
  }
  const a = locateInEl(anchor)
  const f = locateInEl(focus)
  if (typeof sel.setBaseAndExtent === 'function') {
    sel.setBaseAndExtent(a.node, a.offset, f.node, f.offset)
  } else {
    const range = document.createRange()
    const lo = anchor <= focus ? a : f
    const hi = anchor <= focus ? f : a
    range.setStart(lo.node, lo.offset)
    range.setEnd(hi.node, hi.offset)
    sel.removeAllRanges()
    sel.addRange(range)
  }
}

function setHeadingCaret(el: HTMLElement, offset: number) {
  const sel = window.getSelection()
  if (!sel) return
  let remaining = Math.max(0, offset)
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let textNode = walker.nextNode() as Text | null
  while (textNode) {
    const len = textNode.data.length
    if (remaining <= len) {
      const range = document.createRange()
      range.setStart(textNode, remaining)
      range.collapse(true)
      sel.removeAllRanges()
      sel.addRange(range)
      return
    }
    remaining -= len
    textNode = walker.nextNode() as Text | null
  }
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  sel.removeAllRanges()
  sel.addRange(range)
}

function EditablePageHeading({
  placementId,
  node,
  displayDoc,
  nodes,
  placementByNode,
  tagColors,
  dateFormat,
  timeFormat,
  searchQuery,
  mirrorCount,
  onOpenMirrorLocations,
  titleSuggestions,
  noteSuggestions,
  onEditTitle,
  onEnterTitle,
  onShiftEnterTitle,
  onEditNote,
  onFormat,
  onColorLast,
  onRequestLink,
  onPasteText,
  onLinkQuery,
  onSuggest,
  onKeyDownExtra,
  onToggleTag,
  onOpenTagColor,
  onNavigate,
  onNavigateDeepLink,
  onOpenLinkPopover,
  onEditDate,
  onSearchDate,
  onRemoveDate,
  onChangeCodeLanguage,
}: {
  placementId: PlacementId
  node: Node
  displayDoc: RichText
  nodes: ReadonlyMap<NodeId, Node>
  placementByNode: ReadonlyMap<NodeId, PlacementId>
  tagColors: ReadonlyMap<string, string>
  dateFormat?: string
  timeFormat?: TimeFormat
  searchQuery?: Query
  mirrorCount?: number
  onOpenMirrorLocations?: () => void
  titleSuggestions?: { items: string[]; activeIndex: number; rect?: { left: number; bottom: number }; onPick: (item: string) => void; onHover: (index: number) => void }
  noteSuggestions?: { items: string[]; activeIndex: number; rect?: { left: number; bottom: number }; onPick: (item: string) => void; onHover: (index: number) => void }
  onEditTitle: (value: string, before: { start: number; end: number } | undefined, after: { start: number; end: number }) => void
  onEnterTitle: () => void
  onShiftEnterTitle: () => void
  onEditNote: (value: string, after: { start: number; end: number }) => void
  onFormat: (target: 'page-title' | 'page-note', kind: FormatKind, range: { start: number; end: number }) => void
  onColorLast: (target: 'page-title' | 'page-note', range: { start: number; end: number }) => void
  onRequestLink: (target: 'page-title' | 'page-note', range: { start: number; end: number }) => void
  onPasteText: (target: 'page-title' | 'page-note', text: string, selection: { start: number; end: number }) => boolean
  onLinkQuery: (target: 'page-title' | 'page-note', state: LinkQueryState | null) => void
  onSuggest: (target: 'page-title' | 'page-note', text: string, caret: number, rect: { left: number; bottom: number } | null) => void
  onKeyDownExtra: (target: 'page-title' | 'page-note', event: KeyboardEvent<HTMLElement>) => boolean
  onToggleTag: (token: string) => void
  onOpenTagColor: (tag: string, rect: { left: number; bottom: number }) => void
  onNavigate: (nodeId: NodeId) => void
  onNavigateDeepLink?: (placementId: PlacementId) => void
  onOpenLinkPopover: (target: 'page-title' | 'page-note', mark: Extract<Mark, { kind: 'link' }>, rect: { left: number; bottom: number }) => void
  onEditDate?: (mark: Extract<Mark, { kind: 'date' }>, rect: { left: number; bottom: number }) => void
  onSearchDate?: (mark: Extract<Mark, { kind: 'date' }>) => void
  onRemoveDate?: (mark: Extract<Mark, { kind: 'date' }>) => void
  onChangeCodeLanguage?: (codeLanguage: string | null) => void
}) {
  const titleRef = useRef<HTMLHeadingElement>(null)
  const codeTitleRef = useRef<HTMLDivElement>(null)
  const noteRef = useRef<HTMLParagraphElement>(null)
  const titleComposing = useRef(false)
  const noteComposing = useRef(false)
  const [noteOpen, setNoteOpen] = useState(false)
  const [copiedCode, setCopiedCode] = useState(false)
  const isCodeBlock = node.layoutMode === 'code'

  useLayoutEffect(() => {
    if (isCodeBlock) {
      const el = codeTitleRef.current
      if (!el || titleComposing.current) return
      syncPlainContentDom(el, node.text.text, true)
      return
    }
    const el = titleRef.current
    if (!el || titleComposing.current) return
    const display = node.text.text || 'Untitled'
    if (document.activeElement !== el && el.textContent !== display) {
      el.textContent = display
    } else if (document.activeElement === el && el.textContent !== node.text.text) {
      el.textContent = node.text.text
    }
  }, [node.id, node.text.text, isCodeBlock])

  function handleCopyZoomedCode() {
    navigator.clipboard?.writeText(node.text.text).catch(() => {})
    setCopiedCode(true)
    window.setTimeout(() => setCopiedCode(false), 1500)
  }

  useLayoutEffect(() => {
    const el = noteRef.current
    if (!el || noteComposing.current) return
    if (el.textContent !== node.note.text) el.textContent = node.note.text
  }, [node.id, node.note.text, noteOpen])

  useEffect(() => {
    setNoteOpen(false)
  }, [node.id])

  const showNote = Boolean(node.note.text) || noteOpen
  const titleDisplayDoc = useMemo(() => withInlineTokenMarks(displayDoc), [displayDoc])
  const noteDisplayDoc = useMemo(() => withInlineTokenMarks(node.note), [node.note])
  const hasTitlePreview = Boolean(node.text.text) && docNeedsRichPreview(titleDisplayDoc, searchQuery)
  const hasNotePreview = Boolean(node.note.text) && docNeedsRichPreview(noteDisplayDoc, searchQuery)

  function handleRichShortcuts(
    target: 'page-title' | 'page-note',
    event: KeyboardEvent<HTMLElement>,
  ): boolean {
    const mod = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    const range = headingSelectionOffset(event.currentTarget)
    if (mod && event.shiftKey && !event.altKey && (key === 'h' || event.code === 'KeyH')) {
      if (range.end > range.start) {
        event.preventDefault()
        onColorLast(target, range)
        return true
      }
      return false
    }
    if (mod && !event.altKey && !event.shiftKey && key === 'k' && range.end > range.start) {
      event.preventDefault()
      event.stopPropagation()
      onRequestLink(target, range)
      return true
    }
    const isStrike = (mod && event.shiftKey && !event.altKey && (key === 'x' || event.code === 'KeyX'))
      || (event.altKey && event.shiftKey && !mod && (event.code === 'Digit5' || event.key === '5' || event.key === '%'))
    if (
      isStrike
      || (mod && !event.altKey && !event.shiftKey && (key === 'b' || key === 'i' || key === 'u'))
      || (mod && event.shiftKey && !event.altKey && key === 'c')
    ) {
      if (range.end > range.start) {
        event.preventDefault()
        const kind: FormatKind = isStrike ? 'strike' : key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'u' ? 'underline' : 'code'
        onFormat(target, kind, range)
        return true
      }
    }
    return false
  }

  function handleDateKeysForHeading(
    target: 'page-title' | 'page-note',
    event: KeyboardEvent<HTMLElement>,
  ): boolean {
    const doc = target === 'page-title' ? node.text : node.note
    const dateRanges = dateMarksOf(doc.marks)
    if (!dateRanges.length) return false
    const el = event.currentTarget
    const currentText = el.textContent ?? ''
    if (currentText !== doc.text) return false
    const sel = headingDirectedSelectionOffset(el)
    if (
      (event.key === 'Backspace' || event.key === 'Delete')
      && !(IS_MAC ? event.metaKey || event.ctrlKey : event.metaKey || event.altKey)
    ) {
      const wordDelete = IS_MAC ? event.altKey : event.ctrlKey
      const range = atomicDateDeletionRange(currentText, dateRanges, sel.start, sel.end, event.key, wordDelete)
      if (range) {
        event.preventDefault()
        const nextText = currentText.slice(0, range.start) + currentText.slice(range.end)
        el.textContent = nextText
        setHeadingCaret(el, range.start)
        const after = { start: range.start, end: range.start }
        if (target === 'page-title') onEditTitle(nextText, range, after)
        else onEditNote(nextText, after)
        reportTriggers(target, el, nextText, range.start)
        return true
      }
    }
    if (
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
      && !event.metaKey
      && !event.ctrlKey
      && !event.altKey
    ) {
      const dir = event.key === 'ArrowLeft' ? 'left' : 'right'
      if (!event.shiftKey && sel.start === sel.end) {
        const jumped = stepOffsetAcrossDate(dateRanges, sel.start, dir)
        if (jumped !== null) {
          event.preventDefault()
          setHeadingCaret(el, jumped)
          reportTriggers(target, el, currentText, jumped)
          return true
        }
      } else if (event.shiftKey) {
        const jumped = stepOffsetAcrossDate(dateRanges, sel.focus, dir)
        if (jumped !== null) {
          event.preventDefault()
          setHeadingSelection(el, sel.anchor, jumped)
          reportTriggers(target, el, currentText, jumped)
          return true
        }
      }
    }
    return false
  }

  function handleHeadingMouseUp(target: 'page-title' | 'page-note', el: HTMLElement) {
    const doc = target === 'page-title' ? node.text : node.note
    const dateRanges = dateMarksOf(doc.marks)
    if (!dateRanges.length || (el.textContent ?? '') !== doc.text) return
    const sel = headingSelectionOffset(el)
    if (sel.start === sel.end) {
      const snapped = snapOffsetOutOfDate(dateRanges, sel.start, 'nearest')
      if (snapped !== sel.start) setHeadingCaret(el, snapped)
    }
  }

  function reportTriggers(target: 'page-title' | 'page-note', el: HTMLElement, value: string, caret: number) {
    const lq = linkQuery(value, caret)
    if (lq) {
      onLinkQuery(target, {
        placementId,
        nodeId: node.id,
        tokenStart: lq.tokenStart,
        tokenEnd: lq.tokenEnd,
        query: lq.query,
        rect: headingCaretRect(el),
      })
      onSuggest(target, '', 0, null)
      return
    }
    onLinkQuery(target, null)
    const caretBox = headingCaretRect(el)
    onSuggest(target, value, caret, { left: caretBox.left, bottom: caretBox.bottom })
  }

  return (
    <>
      {mirrorCount !== undefined && mirrorCount > 1 && onOpenMirrorLocations && (
        <div className="wf-zoomed-mirror-bar">
          <button
            type="button"
            className="wf-zoomed-mirror-badge"
            data-testid="zoomed-mirror-badge"
            onClick={onOpenMirrorLocations}
          >
            <Icon name="mirror" size={13} />
            <span>{mirrorCount} mirrors</span>
          </button>
        </div>
      )}
      {isCodeBlock ? (
        <div
          className={'wf-page-code-block editor code-block' + (node.text.text.length === 0 ? ' is-empty' : '')}
          data-testid="zoomed-code-block"
        >
          <CodeBlockView
            text={node.text.text}
            codeLanguage={node.codeLanguage}
            searchQuery={searchQuery}
            searchHit={Boolean(searchQuery?.text.length)}
            copied={copiedCode}
            onCopy={handleCopyZoomedCode}
            onChangeLanguage={onChangeCodeLanguage}
            editorElement={
              <div
                ref={codeTitleRef}
                className="plain-content"
                data-testid="page-title"
                data-placement-id={placementId}
                data-node-id={node.id}
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                aria-label="Code block"
                spellCheck={false}
                onCompositionStart={() => { titleComposing.current = true }}
                onCompositionEnd={event => {
                  titleComposing.current = false
                  const value = event.currentTarget.textContent ?? ''
                  const sel = headingSelectionOffset(event.currentTarget)
                  onEditTitle(value, undefined, sel)
                }}
                onInput={event => {
                  if (titleComposing.current) return
                  const value = event.currentTarget.textContent ?? ''
                  const sel = headingSelectionOffset(event.currentTarget)
                  onEditTitle(value, undefined, sel)
                }}
                onPaste={event => {
                  const pasted = event.clipboardData?.getData('text/plain')
                  if (!pasted) return
                  event.preventDefault()
                  const el = event.currentTarget
                  const current = el.textContent ?? ''
                  const sel = headingSelectionOffset(el)
                  const normalized = pasted.replace(/\r\n?/g, '\n')
                  const next = current.slice(0, sel.start) + normalized + current.slice(sel.end)
                  const caret = sel.start + normalized.length
                  syncPlainContentDom(el, next, true)
                  setHeadingCaret(el, caret)
                  onEditTitle(next, sel, { start: caret, end: caret })
                }}
                onKeyDown={event => {
                  if (titleComposing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                  if (event.key === 'Enter' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
                    event.preventDefault()
                    setNoteOpen(true)
                    onShiftEnterTitle()
                    requestAnimationFrame(() => noteRef.current?.focus())
                    return
                  }
                  if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
                    event.preventDefault()
                    const el = event.currentTarget
                    const current = el.textContent ?? ''
                    const sel = headingSelectionOffset(el)
                    const next = current.slice(0, sel.start) + '\n' + current.slice(sel.end)
                    const caret = sel.start + 1
                    syncPlainContentDom(el, next, true)
                    setHeadingCaret(el, caret)
                    onEditTitle(next, sel, { start: caret, end: caret })
                    return
                  }
                  if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey) {
                    event.preventDefault()
                    const el = event.currentTarget
                    const current = el.textContent ?? ''
                    const sel = headingSelectionOffset(el)
                    if (event.shiftKey) {
                      const lineStart = current.lastIndexOf('\n', Math.max(0, sel.start - 1)) + 1
                      const remove = current.startsWith('  ', lineStart) ? 2 : current[lineStart] === ' ' || current[lineStart] === '\t' ? 1 : 0
                      if (remove > 0) {
                        const next = current.slice(0, lineStart) + current.slice(lineStart + remove)
                        const caret = Math.max(lineStart, sel.start - remove)
                        syncPlainContentDom(el, next, true)
                        setHeadingCaret(el, caret)
                        onEditTitle(next, sel, { start: caret, end: caret })
                      }
                    } else {
                      const next = current.slice(0, sel.start) + '  ' + current.slice(sel.end)
                      const caret = sel.start + 2
                      syncPlainContentDom(el, next, true)
                      setHeadingCaret(el, caret)
                      onEditTitle(next, sel, { start: caret, end: caret })
                    }
                  }
                }}
              />
            }
          />
        </div>
      ) : (
      <div className={'wf-page-title-wrap' + (hasTitlePreview ? ' has-preview' : '') + (dateMarksOf(node.text.marks).length > 0 ? ' has-date' : '')}>
        <h1
          ref={titleRef}
          className="wf-page-title"
          data-testid="page-title"
          data-placement-id={placementId}
          data-node-id={node.id}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-label="Page title"
          spellCheck={false}
          onFocus={event => {
            if (!node.text.text && event.currentTarget.textContent === 'Untitled') {
              event.currentTarget.textContent = ''
            }
          }}
          onBlur={event => {
            if (!event.currentTarget.textContent) {
              event.currentTarget.textContent = 'Untitled'
            }
            onSuggest('page-title', '', 0, null)
            onLinkQuery('page-title', null)
          }}
          onPaste={event => {
            const pasted = event.clipboardData?.getData('text/plain') ?? ''
            if (!pasted) return
            const sel = headingSelectionOffset(event.currentTarget)
            if (onPasteText('page-title', pasted, sel)) {
              event.preventDefault()
            }
          }}
          onCompositionStart={() => { titleComposing.current = true }}
          onCompositionEnd={event => {
            titleComposing.current = false
            const value = event.currentTarget.textContent ?? ''
            const sel = headingSelectionOffset(event.currentTarget)
            onEditTitle(value, undefined, sel)
            reportTriggers('page-title', event.currentTarget, value, sel.end)
          }}
          onInput={event => {
            if (titleComposing.current) return
            const value = event.currentTarget.textContent ?? ''
            const sel = headingSelectionOffset(event.currentTarget)
            onEditTitle(value, undefined, sel)
            reportTriggers('page-title', event.currentTarget, value, sel.end)
          }}
          onKeyDown={event => {
            if (titleComposing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (onKeyDownExtra('page-title', event)) return
            if (handleRichShortcuts('page-title', event)) return
            if (handleDateKeysForHeading('page-title', event)) return
            if (event.key === 'Enter' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
              event.preventDefault()
              setNoteOpen(true)
              onShiftEnterTitle()
              requestAnimationFrame(() => noteRef.current?.focus())
              return
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
              event.preventDefault()
              onEnterTitle()
            }
          }}
          onMouseUp={event => {
            if (!titleComposing.current) handleHeadingMouseUp('page-title', event.currentTarget)
          }}
        />
        {hasTitlePreview && (
          <div className="wf-page-title-preview" data-testid="page-title-preview" aria-hidden="true">
            <RichPreview
              doc={titleDisplayDoc}
              nodes={nodes}
              placementByNode={placementByNode}
              tagColors={tagColors}
              dateFormat={dateFormat}
              timeFormat={timeFormat}
              searchQuery={searchQuery}
              onToggleTag={onToggleTag}
              onOpenTagColor={onOpenTagColor}
              onNavigate={onNavigate}
              onNavigateDeepLink={onNavigateDeepLink}
              onOpenLinkPopover={(mark, rect) => onOpenLinkPopover('page-title', mark, rect)}
              onEditDate={onEditDate}
              onSearchDate={onSearchDate}
              onRemoveDate={onRemoveDate}
            />
          </div>
        )}
        {titleSuggestions && titleSuggestions.items.length > 0 && (
          <EditorSuggestions
            items={titleSuggestions.items}
            activeIndex={titleSuggestions.activeIndex}
            rect={titleSuggestions.rect}
            onPick={titleSuggestions.onPick}
            onHover={titleSuggestions.onHover}
          />
        )}
      </div>
      )}
      {showNote && (
        <div className={'wf-page-note-wrap' + (hasNotePreview ? ' has-preview' : '') + (dateMarksOf(node.note.marks).length > 0 ? ' has-date' : '')}>
          <p
            ref={noteRef}
            className="wf-page-note"
            data-testid="page-note"
            data-placement-id={placementId}
            data-node-id={node.id}
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-label="Page note"
            spellCheck={false}
            onBlur={event => {
              if (!(event.currentTarget.textContent ?? '').trim()) setNoteOpen(false)
              onSuggest('page-note', '', 0, null)
              onLinkQuery('page-note', null)
            }}
            onPaste={event => {
              const pasted = event.clipboardData?.getData('text/plain') ?? ''
              if (!pasted) return
              const sel = headingSelectionOffset(event.currentTarget)
              if (onPasteText('page-note', pasted, sel)) {
                event.preventDefault()
              }
            }}
            onCompositionStart={() => { noteComposing.current = true }}
            onCompositionEnd={event => {
              noteComposing.current = false
              const value = event.currentTarget.textContent ?? ''
              const sel = headingSelectionOffset(event.currentTarget)
              onEditNote(value, sel)
              reportTriggers('page-note', event.currentTarget, value, sel.end)
            }}
            onInput={event => {
              if (noteComposing.current) return
              const value = event.currentTarget.textContent ?? ''
              const sel = headingSelectionOffset(event.currentTarget)
              onEditNote(value, sel)
              reportTriggers('page-note', event.currentTarget, value, sel.end)
            }}
            onKeyDown={event => {
              if (noteComposing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (onKeyDownExtra('page-note', event)) return
              if (handleRichShortcuts('page-note', event)) return
              if (handleDateKeysForHeading('page-note', event)) return
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                if (!(event.currentTarget.textContent ?? '').trim()) setNoteOpen(false)
                titleRef.current?.focus()
              }
            }}
            onMouseUp={event => {
              if (!noteComposing.current) handleHeadingMouseUp('page-note', event.currentTarget)
            }}
          />
          {hasNotePreview && (
            <div className="wf-page-note-preview" data-testid="page-note-preview" aria-hidden="true">
              <RichPreview
                doc={noteDisplayDoc}
                nodes={nodes}
                placementByNode={placementByNode}
                tagColors={tagColors}
                dateFormat={dateFormat}
                timeFormat={timeFormat}
                searchQuery={searchQuery}
                onToggleTag={onToggleTag}
                onOpenTagColor={onOpenTagColor}
                onNavigate={onNavigate}
                onNavigateDeepLink={onNavigateDeepLink}
                onOpenLinkPopover={(mark, rect) => onOpenLinkPopover('page-note', mark, rect)}
              />
            </div>
          )}
          {noteSuggestions && noteSuggestions.items.length > 0 && (
            <EditorSuggestions
              items={noteSuggestions.items}
              activeIndex={noteSuggestions.activeIndex}
              rect={noteSuggestions.rect}
              onPick={noteSuggestions.onPick}
              onHover={noteSuggestions.onHover}
            />
          )}
        </div>
      )}
    </>
  )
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

type InitialAppMeta = {
  attachments: Attachment[]
  starred: StarredItem[]
  shortcuts: ShortcutItem[]
  foundDates: FoundDateItem[]
  tagColorMap: Record<string, string>
  settings: AppSettings
  allBacklinks: BacklinkEntry[]
}

function App({
  db,
  initialMeta,
}: {
  db: Awaited<ReturnType<typeof connect>>
  initialMeta: InitialAppMeta
}) {
  const [workspace, setWorkspace] = useState<Workspace>(db.initial)
  const current = useRef(workspace)
  current.current = workspace
  const [pending, setPending] = useState<PendingMap>({})
  const pendingRef = useRef<PendingMap>({})
  const [optimisticSplits, setOptimisticSplits] = useState<OptimisticSplit[]>([])
  const optimisticSplitsRef = useRef<OptimisticSplit[]>([])
  const [panes, setPanes] = useState<PaneState[]>(() => {
    const initialRoute = getRoute()
    const initialCanonical = initialRoute === ('root-placement' as PlacementId)
      ? db.initial.rootPlacementId
      : (workspaceIndex(db.initial).placements.has(initialRoute) ? initialRoute : db.initial.rootPlacementId)
    return [{
      id: 'pane-1',
      rootId: initialCanonical,
      query: getInitialQuery(),
      showCompleted: loadShowCompleted(),
      historyStack: [initialCanonical],
      historyIndex: 0,
      widthPx: null,
    }]
  })
  const panesRef = useRef<PaneState[]>(panes)
  panesRef.current = panes
  const [activePaneId, setActivePaneId] = useState<string>('pane-1')
  const activePaneIdRef = useRef<string>(activePaneId)
  activePaneIdRef.current = activePaneId
  const nextPaneNumRef = useRef<number>(2)
  const activePane = useMemo(
    () => panes.find(p => p.id === activePaneId) ?? panes[0],
    [panes, activePaneId],
  )
  const rootId = activePane.rootId
  const query = activePane.query
  const showCompleted = activePane.showCompleted
  const historyState = useMemo(
    () => ({ stack: activePane.historyStack, index: activePane.historyIndex }),
    [activePane.historyStack, activePane.historyIndex],
  )
  const historyStateRef = useRef(historyState)
  historyStateRef.current = historyState
  const [settings, setSettings] = useState<AppSettings>(initialMeta.settings)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const moreMenuOpenRef = useRef(moreMenuOpen)
  moreMenuOpenRef.current = moreMenuOpen
  const moreMenuBtnRef = useRef<HTMLButtonElement>(null)
  const moreMenuRef = useRef<HTMLDivElement>(null)
  const [interchangeOpen, setInterchangeOpen] = useState(false)
  const [exportScope, setExportScope] = useState<ExportScope | null>(null)
  const [templatePicker, setTemplatePicker] = useState<{
    placementId: PlacementId
    nodeId: NodeId
    cleanedDoc: RichText
    cleanedLength: number
    editCmd: Command | null
    beforeCursor?: Cursor
  } | null>(null)
  const [mirrorLocationsFor, setMirrorLocationsFor] = useState<Row | null>(null)
  const [linkPopover, setLinkPopover] = useState<{
    placementId: PlacementId
    nodeId: NodeId
    mark: Extract<Mark, { kind: 'link' }>
    rect: { left: number; bottom: number }
    target?: ToolbarSelectionTarget
  } | null>(null)
  const [shortcuts, setShortcuts] = useState<ShortcutItem[]>(initialMeta.shortcuts)
  const [shortcutPrompt, setShortcutPrompt] = useState<ShortcutPromptState | null>(null)
  const [foundDates, setFoundDates] = useState<FoundDateItem[]>(initialMeta.foundDates)
  const [sidebarInlineCreateParent, setSidebarInlineCreateParent] = useState<PlacementId | null>(null)
  const [sidebarInlineCreateText, setSidebarInlineCreateText] = useState('')
  const sidebarInlineComposingRef = useRef(false)
  const [draggingStarId, setDraggingStarId] = useState<string | null>(null)
  const [starDropTarget, setStarDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null)
  const [resizingPaneIndex, setResizingPaneIndex] = useState<number | null>(null)
  const copiedMirrorRef = useRef<{ nodeId: NodeId; placementId: PlacementId; marker: string; copiedAt: number } | null>(null)
  const lastToggleRef = useRef<{ placementId: PlacementId; prevCollapsed: boolean; at: number } | null>(null)
  const [toastVariant, setToastVariant] = useState<'default' | 'success'>('default')
  const [lastLinkParentId, setLastLinkParentId] = useState<PlacementId | null>(() => loadLastLinkParent())
  const lastLinkParentRef = useRef<PlacementId | null>(lastLinkParentId)
  lastLinkParentRef.current = lastLinkParentId
  const lastOutlineFocusRef = useRef<PlacementId | null>(null)
  const [pendingFocus, setPendingFocus] = useState<PendingFocus | null>(null)
  const [error, setError] = useState('')
  const [openNotes, setOpenNotes] = useState<Set<PlacementId>>(new Set())
  const [editingPlacementId, setEditingPlacementId] = useState<PlacementId | null>(null)
  const [createdInSearchIds, setCreatedInSearchIds] = useState<Set<PlacementId>>(() => new Set())
  const [picker, setPicker] = useState<PickerState | null>(null)
  const [createLinkDest, setCreateLinkDest] = useState<{
    placementId: PlacementId
    nodeId: NodeId
    tokenStart: number
    tokenEnd: number
    title: string
    target?: ToolbarSelectionTarget
  } | null>(null)
  const [toastMessage, setToastMessage] = useState<string | null>(null)
  const [toastAction, setToastAction] = useState<{ label: string; onClick: () => void; showUndo?: boolean } | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const [calendarLayoutOpen, setCalendarLayoutOpen] = useState(false)
  const [moveToDateTarget, setMoveToDateTarget] = useState<{
    placementIds: PlacementId[]
    rect: { left: number; bottom: number }
    editCmd?: Command | null
    beforeCursor?: Cursor
  } | null>(null)
  const [openedFoundDateDays, setOpenedFoundDateDays] = useState<Set<string>>(() => new Set())
  const [sidebarTodayDragOver, setSidebarTodayDragOver] = useState(false)
  const [outlineCalDropOver, setOutlineCalDropOver] = useState(false)
  const [editorSuggestions, setEditorSuggestions] = useState<EditorSuggestion | null>(null)
  const [mirrorMenuFor, setMirrorMenuFor] = useState<PlacementId | null>(null)
  const mirrorMenuForRef = useRef(mirrorMenuFor)
  mirrorMenuForRef.current = mirrorMenuFor
  const [mirrorPicker, setMirrorPicker] = useState<Row | null>(null)
  const [movePicker, setMovePicker] = useState<Row | null>(null)
  const [batchMoveOpen, setBatchMoveOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<Row | null>(null)
  const suppressBulletClickRef = useRef<PlacementId | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && window.innerWidth <= 760) return false
    const stored = loadSidebarOpen()
    if (stored !== null) return stored === true
    if (initialMeta.settings.sidebarOpen === 'true') return true
    if (initialMeta.settings.sidebarOpen === 'false') return false
    return false
  })
  const sidebarOpenRef = useRef(sidebarOpen)
  sidebarOpenRef.current = sidebarOpen
  const [sidebarHomeOpen, setSidebarHomeOpen] = useState<boolean>(() => loadSidebarBool(SIDEBAR_HOME_OPEN_KEY, true))
  const [sidebarStarredOpen, setSidebarStarredOpen] = useState<boolean>(() => loadSidebarBool(SIDEBAR_STARRED_OPEN_KEY, true))
  const [sidebarExpanded, setSidebarExpanded] = useState<Set<PlacementId>>(() => loadSidebarExpanded())
  const [attachments, setAttachments] = useState<Attachment[]>(initialMeta.attachments)
  const [allBacklinks, setAllBacklinks] = useState<BacklinkEntry[]>(initialMeta.allBacklinks)
  const [allBacklinksLoaded, setAllBacklinksLoaded] = useState(true)
  const [starred, setStarred] = useState<StarredItem[]>(initialMeta.starred)
  const [tagColorMap, setTagColorMap] = useState<Record<string, string>>(initialMeta.tagColorMap)
  const [tagColorMenu, setTagColorMenu] = useState<{ tag: string; rect: { left: number; bottom: number } } | null>(null)
  const tagColorMenuRef = useRef(tagColorMenu)
  tagColorMenuRef.current = tagColorMenu
  const [tagManagerOpen, setTagManagerOpen] = useState(false)
  const [tagIndex, setTagIndex] = useState<TagIndexEntry[]>([])
  const [uploadProgress, setUploadProgress] = useState<{ filename: string; index: number; total: number } | null>(null)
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
  const pendingFormatsRef = useRef<{ placementId: PlacementId; offset: number; states: Map<FormatKind, boolean> } | null>(null)
  const lastHighlightColorRef = useRef<TextColorId>(loadLastHighlightColor())
  const [selectedIds, setSelectedIds] = useState<Set<PlacementId>>(new Set())
  const [mirrorTrigger, setMirrorTrigger] = useState<MirrorTriggerState | null>(null)
  const [slashTrigger, setSlashTrigger] = useState<SlashTriggerState | null>(null)
  const [dateSuggest, setDateSuggest] = useState<DateSuggestState | null>(null)
  const [datePicker, setDatePicker] = useState<DatePickerState | null>(null)
  const selectionAnchorRef = useRef<PlacementId | null>(null)
  const selectedIdsRef = useRef<Set<PlacementId>>(selectedIds)
  selectedIdsRef.current = selectedIds
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadTargetNodeIdRef = useRef<NodeId | null>(null)
  const jobsRef = useRef<QueueJob[]>([])
  const pumpingRef = useRef(false)
  const localVersion = useRef(0)
  const focusVersionRef = useRef(0)
  const epochRef = useRef(0)
  const typing = useRef(new TypingGroupTracker())
  const noteReturn = useRef(new Map<PlacementId, number>())
  const actionsRef = useRef<AppActions | null>(null)
  const renderNodeRowRef = useRef<(row: Row, chrome?: NodeRowChrome) => ReactNode>(null!)
  const rowHandlers = useMemo<RowHandlers>(() => ({
    onToggleCollapse: placementId => actionsRef.current!.toggleCollapse(placementId),
    onZoom: placementId => actionsRef.current!.zoom(placementId),
    onOpenInPane: placementId => actionsRef.current!.openInPane(placementId),
    onOpenSettings: () => actionsRef.current!.openSettings(),
    onToggleMirrorMenu: placementId => actionsRef.current!.toggleMirrorMenu(placementId),
    onCopyInternalLink: placementId => actionsRef.current!.copyInternalLink(placementId),
    onCreateMirror: row => actionsRef.current!.createMirror(row),
    onDetachMirror: row => actionsRef.current!.detachMirror(row),
    onRemoveOccurrence: row => actionsRef.current!.removeOccurrence(row),
    onDeleteAllMirrors: row => actionsRef.current!.deleteAllMirrors(row),
    onToggleComplete: row => actionsRef.current!.toggleCompleteRow(row),
    onToggleLayout: row => actionsRef.current!.toggleLayoutRow(row),
    onToggleCodeBlock: row => actionsRef.current!.toggleCodeBlockRow(row),
    onSetLayoutMode: (row, mode) => actionsRef.current!.setRowLayoutMode(row, mode),
    onChangeCodeLanguage: (nodeId, codeLanguage) => actionsRef.current!.setCodeLanguage(nodeId, codeLanguage),
    onRequestDatePicker: row => actionsRef.current!.openDatePickerForRow(row),
    onAddNote: row => actionsRef.current!.addNoteRow(row),
    onOpenMovePicker: row => actionsRef.current!.openMovePicker(row),
    onMoveToDateQuick: (row, kind) => actionsRef.current!.moveToDateQuick(row, kind),
    onOpenMoveToDatePicker: (row, rect) => actionsRef.current!.openMoveToDatePicker(row, rect),
    onBulletPointerDown: (event, placementId) => actionsRef.current!.bulletPointerDown(event, placementId),
    onUploadFileRequest: nodeId => actionsRef.current!.uploadFileRequest(nodeId),
    onDropFiles: (nodeId, files, position, placementId) => actionsRef.current!.uploadFiles(nodeId, files, position, placementId),
    onPasteFiles: (nodeId, files) => actionsRef.current!.uploadFiles(nodeId, files),
    onPasteClipboard: (placementId, node, clipboard, selection) => actionsRef.current!.pasteClipboard(placementId, node, clipboard, selection),
    onPasteStructured: (placementId, node, items) => actionsRef.current!.pasteStructured(placementId, node, items),
    onPasteLines: (placementId, node, lines) => actionsRef.current!.pasteLines(placementId, node, lines),
    onPasteText: (placementId, node, value, selection) => actionsRef.current!.pasteText(placementId, node, value, selection),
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
    onToggleTag: token => actionsRef.current!.toggleTag(token),
    onOpenTagColor: (tag, rect) => actionsRef.current!.openTagColor(tag, rect),
    onEditDate: (placementId, nodeId, mark, rect) => actionsRef.current!.editDate(placementId, nodeId, mark, rect),
    onSearchDate: mark => actionsRef.current!.searchDate(mark),
    onRemoveDate: (placementId, nodeId, mark) => actionsRef.current!.removeDate(placementId, nodeId, mark),
    onNoteChange: (placementId, node, value, after) => actionsRef.current!.noteChange(placementId, node, value, after),
    onNoteExit: (placementId, node) => actionsRef.current!.noteExit(placementId, node),
    onNoteNavigate: (placementId, node, direction, column) => actionsRef.current!.noteNavigate(placementId, node, direction, column),
    onNoteBlur: (placementId, node) => actionsRef.current!.noteBlur(placementId, node),
    onNoteFormat: (placementId, node, kind, range) => actionsRef.current!.noteFormat(placementId, node, kind, range),
    onNoteColorLast: (placementId, node, range) => actionsRef.current!.noteColorLast(placementId, node, range),
    onNoteRequestLink: (placementId, node, range) => actionsRef.current!.noteRequestLink(placementId, node, range),
    onNoteLinkQuery: state => actionsRef.current!.noteLinkQuery(state),
    onNoteSuggest: (placementId, text, caret, rect) => actionsRef.current!.noteSuggest(placementId, text, caret, rect),
    onNotePasteText: (placementId, node, value, selection) => actionsRef.current!.notePasteText(placementId, node, value, selection),
    onNoteKeyDownExtra: (event, row) => actionsRef.current!.noteKeyDownExtra(event, row),
    onOpenNoteLinkPopover: (placementId, nodeId, mark, rect) => actionsRef.current!.openNoteLinkPopover(placementId, nodeId, mark, rect),
    onNoteDateQuery: state => actionsRef.current!.noteDateQuery(state),
    onEditNoteDate: (placementId, nodeId, mark, rect) => actionsRef.current!.editNoteDate(placementId, nodeId, mark, rect),
    onRemoveNoteDate: (placementId, nodeId, mark) => actionsRef.current!.removeNoteDate(placementId, nodeId, mark),
    onNavigate: nodeId => actionsRef.current!.navigate(nodeId),
    onNavigateDeepLink: placementId => actionsRef.current!.navigateDeepLink(placementId),
    onOpenBacklinkSource: nodeId => actionsRef.current!.openBacklinkSource(nodeId),
    onEditBacklink: (nodeId, newText) => actionsRef.current!.editBacklink(nodeId, newText),
    onDragStart: (event, placementId, kind) => actionsRef.current!.dragStart(event, placementId, kind),
    onDuplicate: row => actionsRef.current!.duplicateRow(row),
    onCopyMirror: row => actionsRef.current!.copyMirror(row),
    onExpandCollapseAll: row => actionsRef.current!.expandCollapseAll(row),
    onSortChildren: (row, sortBy) => actionsRef.current!.sortChildrenRow(row.placement.id, sortBy),
    onExportRow: row => actionsRef.current!.exportRow(row),
    onToggleTemplate: row => actionsRef.current!.toggleTemplateTag(row),
    onInstantiateTemplate: row => actionsRef.current!.instantiateTemplateFromRow(row),
    onOpenMirrorLocations: row => actionsRef.current!.openMirrorLocations(row),
    onOpenLinkPopover: (placementId, nodeId, mark, rect) => actionsRef.current!.openLinkPopover(placementId, nodeId, mark, rect),
  }), [])
  const suggestionHandlers = useMemo<SuggestionHandlers>(() => ({
    onPick: (placementId, item) => actionsRef.current!.suggestionPick(placementId, item),
    onHover: (placementId, index) => actionsRef.current!.suggestionHover(placementId, index),
  }), [])
  const renderRowStable = useCallback((row: Row, chrome?: NodeRowChrome) => renderNodeRowRef.current(row, chrome), [])
  const addChildStable = useCallback((parentId: PlacementId) => actionsRef.current!.addChild(parentId), [])
  const resizeColumnStable = useCallback(
    (columnPlacementId: PlacementId, width: number | null, columnNodeId: NodeId) =>
      actionsRef.current!.resizeColumn(columnPlacementId, width, columnNodeId),
    [],
  )
  const columnDragStartStable = useCallback(
    (event: ReactPointerEvent<HTMLElement>, placementId: PlacementId, sourceKind?: 'handle' | 'bullet') =>
      actionsRef.current!.startColumnDrag(event, placementId, sourceKind),
    [],
  )
  const cardBulletDragStartStable = useCallback(
    (event: ReactPointerEvent<HTMLAnchorElement>, placementId: PlacementId) =>
      actionsRef.current!.startCardBulletDrag(event, placementId),
    [],
  )

  const effectiveWorkspace = useMemo<Workspace>(
    () => buildEffectiveWorkspace(workspace, pending, optimisticSplits),
    [workspace, pending, optimisticSplits],
  )
  const derived = useMemo(() => deriveWorkspace(effectiveWorkspace), [effectiveWorkspace])
  const effectiveNodes = derived.index.nodes
  const effectiveNodeList = effectiveWorkspace.nodes
  const routedRoot = rootId === 'root-placement' ? workspace.rootPlacementId : rootId
  const serverIndex = workspaceIndex(workspace)
  const root = routedRoot === workspace.rootPlacementId || serverIndex.placements.has(routedRoot)
    ? routedRoot
    : workspace.rootPlacementId
  const rootPlacement = serverIndex.placements.get(root)
  const rootNode = root === workspace.rootPlacementId || !rootPlacement?.nodeId
    ? null
    : effectiveNodes.get(rootPlacement.nodeId) ?? null
  const activeDateFormat = settings.dateFormat || DEFAULT_DATE_FORMAT
  const activeTimeFormat: TimeFormat = settings.timeFormat === '12h' ? '12h' : DEFAULT_TIME_FORMAT
  const activeWeekStart: WeekStart = settings.weekStart === 'monday' ? 'monday' : 'sunday'
  const activeImageThumbnailSize: 'big' | 'small' =
    (settings.imageThumbnailSize ?? settings.imageThumbSize) === 'small' ? 'small' : 'big'
  const tagColors = useMemo(() => new Map<string, string>(Object.entries(tagColorMap)), [tagColorMap])
  const parsedQuery = useMemo(() => parseQuery(query, undefined, activeWeekStart), [query, activeWeekStart])
  const attachmentNodeIds = useMemo(() => new Set<NodeId>(attachments.map(a => a.nodeId)), [attachments])
  const imageNodeIds = useMemo(
    () => new Set<NodeId>(attachments.filter(a => a.mimeType.startsWith('image/')).map(a => a.nodeId)),
    [attachments],
  )
  const videoNodeIds = useMemo(
    () => new Set<NodeId>(attachments.filter(a => a.mimeType.startsWith('video/')).map(a => a.nodeId)),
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
          videoNodeIds,
          backlinkTargetIds,
          backlinks: allBacklinks,
          tagColors,
          weekStart: activeWeekStart,
        })
      : null,
    [effectiveWorkspace, root, query, showCompleted, keepPlacementIds, attachmentNodeIds, imageNodeIds, videoNodeIds, backlinkTargetIds, allBacklinks, tagColors, activeWeekStart],
  )
  const displayRows = filtered ? filtered.rows : baseRows
  const numberedIndices = useMemo(() => computeNumberedIndices(displayRows), [displayRows])
  const numberedSig = useMemo(() => {
    if (numberedIndices.size === 0) return ''
    let sig = ''
    for (const [id, index] of numberedIndices) sig += `${id}:${index};`
    return sig
  }, [numberedIndices])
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
    const byId = derived.index.placements
    const map = new Map<PlacementId, NodeId | null>()
    for (const placement of effectiveWorkspace.placements) {
      const parent = placement.parentPlacementId ? byId.get(placement.parentPlacementId) : undefined
      map.set(placement.id, parent?.nodeId ?? null)
    }
    return map
  }, [effectiveWorkspace.placements, derived.index.placements])

  const placementByNode = useMemo(() => {
    const map = new Map<NodeId, PlacementId>()
    const queue: PlacementId[] = [effectiveWorkspace.rootPlacementId]
    const seen = new Set<PlacementId>(queue)
    let head = 0
    while (head < queue.length) {
      const parentId = queue[head++]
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

  const pickerCandidates = picker ? linkCandidates(effectiveNodeList, picker.nodeId, picker.query) : []
  const pickerTotalItems = picker ? pickerItemCount(pickerCandidates.length, picker.query) : 0
  const activePickerIndex = picker && pickerTotalItems ? Math.min(picker.active, pickerTotalItems - 1) : 0
  const rememberedLinkParent = lastLinkParentId
    && (lastLinkParentId === workspace.rootPlacementId || derived.index.placements.has(lastLinkParentId))
    ? lastLinkParentId
    : null
  const defaultLinkParentId: PlacementId = rememberedLinkParent ?? root
  const defaultLinkParentPlacement = derived.index.placements.get(defaultLinkParentId)
  const defaultLinkParentNode = defaultLinkParentId !== workspace.rootPlacementId && defaultLinkParentPlacement?.nodeId
    ? effectiveNodes.get(defaultLinkParentPlacement.nodeId) ?? null
    : null
  const defaultLinkParentLabel = defaultLinkParentId === workspace.rootPlacementId
    ? 'Home'
    : (defaultLinkParentNode?.text.text.trim() || 'Untitled')
  const placementsByIdRef = useRef(derived.index.placements)
  placementsByIdRef.current = derived.index.placements
  const effectiveNodesRef = useRef(effectiveNodes)
  effectiveNodesRef.current = effectiveNodes

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
  }, [])
  const boardView = useMemo<BoardRowView>(() => ({
    openNotes,
    mirrorMenuFor,
    editorSuggestions,
    searchQuery: parsedQuery,
    selectedIds,
    attachmentsByNode,
    backlinksByNode,
    tagColors,
  }), [openNotes, mirrorMenuFor, editorSuggestions, parsedQuery, selectedIds, attachmentsByNode, backlinksByNode, tagColors, numberedSig, activeDateFormat, activeImageThumbnailSize])

  const currentPageStar = useMemo(
    () => starred.find(item => item.kind === 'page' && item.placementId === root),
    [starred, root],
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
    const scored: Array<{ rank: number; title: string; candidate: InlineMirrorCandidate }> = []
    for (const node of effectiveNodeList) {
      if (forbidden.has(node.id)) continue
      const title = node.text.text || 'Untitled'
      const lower = title.toLowerCase()
      if (q && !lower.includes(q)) continue
      const rank = !q ? 0 : lower === q ? 0 : lower.startsWith(q) ? 1 : lower.includes(' ' + q) ? 2 : 3
      const placement = firstPlacementByNode.get(node.id)
      const crumbs = buildBreadcrumbs(effectiveWorkspace, effectiveNodes, placement?.parentPlacementId ?? null)
      scored.push({ rank, title: lower, candidate: { node, breadcrumbs: crumbs } })
    }
    scored.sort((a, b) => a.rank - b.rank || a.title.localeCompare(b.title))
    return scored.slice(0, 25).map(item => item.candidate)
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

  function setPendingColumnWidth(nodeId: NodeId, value: number | null, version: number) {
    const previous = pendingRef.current
    const entry = previous[nodeId] ?? {}
    publishPending({ ...previous, [nodeId]: { ...entry, columnWidth: { version, value } } })
  }

  function setPendingCodeLanguage(nodeId: NodeId, value: string | null, version: number) {
    const previous = pendingRef.current
    const entry = previous[nodeId] ?? {}
    publishPending({ ...previous, [nodeId]: { ...entry, codeLanguage: { version, value } } })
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
      if (entry.columnWidth && entry.columnWidth.version > version) kept.columnWidth = entry.columnWidth
      else if (entry.columnWidth) changed = true
      if (entry.codeLanguage && entry.codeLanguage.version > version) kept.codeLanguage = entry.codeLanguage
      else if (entry.codeLanguage) changed = true
      if (kept.text || kept.note || kept.layoutMode || kept.columnWidth || kept.codeLanguage) next[id] = kept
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
          const prevPlacementIds = job.meta.focusFirstCreated
            ? new Set(current.current.placements.map(p => p.id))
            : null
          const nextWorkspace = applyCommandResult(current.current, result)
          current.current = nextWorkspace
          setWorkspace(nextWorkspace)
          if (job.meta.onDone) job.meta.onDone(nextWorkspace)
          if (job.meta.splitPlacementId && workspaceIndex(nextWorkspace).placements.has(job.meta.splitPlacementId)) {
            removeOptimisticSplit(job.meta.splitPlacementId)
          }
          if (job.meta.upTo !== undefined) clearPendingUpTo(job.meta.upTo)
          if (result.refreshMeta || job.meta.refreshMeta) {
            loadAttachments().then(setAttachments).catch(() => {})
            loadStarred().then(setStarred).catch(() => {})
            listShortcuts().then(setShortcuts).catch(() => {})
            fetchFoundDates().then(setFoundDates).catch(() => {})
            loadTagColors().then(setTagColorMap).catch(() => {})
            fetchTags().then(setTagIndex).catch(() => {})
          }
          const activeEl = document.activeElement
          const inNonOutlineInput = activeEl instanceof HTMLElement
            && (activeEl.matches('input, textarea') || activeEl.closest('[data-testid="search-input"]'))
            && !activeEl.closest('[data-testid="node-row"]')
          let handledCreatedFocus = false
          if (!inNonOutlineInput && job.meta.focusFirstCreated && prevPlacementIds) {
            const upserted = result.delta?.placements.upsert ?? nextWorkspace.placements
            const created = upserted.find(p => !prevPlacementIds.has(p.id) && p.kind !== 'root')
              ?? nextWorkspace.placements.find(p => !prevPlacementIds.has(p.id) && p.kind !== 'root')
            if (created) {
              const upToOk = job.meta.upTo === undefined || localVersion.current <= job.meta.upTo
              const focusOk = job.meta.focusVersion === undefined || focusVersionRef.current <= job.meta.focusVersion
              if (upToOk && focusOk) {
                setPendingFocus({ placementId: created.id, start: 0, end: 0, target: 'content' })
                handledCreatedFocus = true
              }
            }
          }
          if (!handledCreatedFocus && !inNonOutlineInput && job.meta.restore !== false && result.cursor.placementId) {
            const upToOk = job.meta.upTo === undefined || localVersion.current <= job.meta.upTo
            const focusOk = job.meta.focusVersion === undefined || focusVersionRef.current <= job.meta.focusVersion
            if (upToOk && focusOk) {
              const wantStart = job.meta.focusSelection?.start ?? result.cursor.start
              const wantEnd = job.meta.focusSelection?.end ?? result.cursor.end
              const wantTarget = result.cursor.target ?? job.meta.target ?? 'content'
              let skipRestore = false
              if (job.meta.preserveSelection) {
                const active = document.activeElement
                const selector = wantTarget === 'note' ? '[data-testid="node-note"]' : '[data-testid="node-content"]'
                const targetEl = active instanceof HTMLElement ? active.closest<HTMLElement>(selector) : null
                const activePlacement = targetEl?.closest<HTMLElement>('[data-placement-id]')?.dataset.placementId
                if (targetEl && activePlacement === result.cursor.placementId) {
                  skipRestore = true
                }
              }
              if (!skipRestore) {
                if (wantTarget === 'note') {
                  setOpenNotes(previous => previous.has(result.cursor.placementId!) ? previous : new Set(previous).add(result.cursor.placementId!))
                }
                setPendingFocus({
                  placementId: result.cursor.placementId,
                  start: wantStart,
                  end: wantEnd,
                  target: wantTarget,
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
      refreshMeta?: boolean
      focusFirstCreated?: boolean
    } = {},
  ) {
    typing.current.boundary()
    const upTo = localVersion.current
    const focusVersion = ++focusVersionRef.current
    const resolvedCursor = caret ?? { placementId: null, start: 0, end: 0 }
    enqueueJob({
      request: () => saveCommand(command, resolvedCursor),
      command,
      cursor: resolvedCursor,
      meta: {
        upTo,
        focusVersion,
        restore: options.restore !== false,
        target: options.target ?? 'content',
        focusSelection: options.focusSelection,
        preserveSelection: options.preserveSelection,
        splitPlacementId: options.splitPlacementId,
        refreshMeta: options.refreshMeta,
        focusFirstCreated: options.focusFirstCreated,
      },
    })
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
    const scopePaneId = pendingFocus?.paneId ?? activePaneIdRef.current
    if (!pendingFocus) {
      const active = document.activeElement
      if (editingPlacementId
        && !nextIds.has(editingPlacementId)
        && (!active || active === document.body)) {
        const fallback = fallbackRowAfter(editingPlacementId, previousRows, displayRows)
        if (fallback) restoreCaret(fallback.placement.id, undefined, undefined, scopePaneId)
      }
      return
    }
    const focus = pendingFocus
    setPendingFocus(null)
    if (focus.target === 'note' && noteFor(focus.placementId, scopePaneId)) {
      restoreNoteCaret(focus.placementId, focus.start, focus.end, scopePaneId)
      return
    }
    if (restoreCaret(focus.placementId, focus.start, focus.end, scopePaneId)) return
    const fallback = fallbackRowAfter(focus.placementId, previousRows, displayRows)
    if (fallback) restoreCaret(fallback.placement.id, focus.start, focus.end, scopePaneId)
  }, [workspace, pending, pendingFocus, openNotes, rootId, query, showCompleted, displayRows, editingPlacementId, activePaneId])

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
    let startRowRect: DOMRect | null = null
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
      if (target.closest('.dot, .drag-handle, .mirror-controls, .expand, .wf-selection-menu, .file-preview, .board-column-resizer, button, a, input, textarea')) {
        startRowId = null
        startRowRect = null
        crossRowActive = false
        return
      }
      const rowEl = target.closest<HTMLElement>('[data-testid="node-row"]')
      startRowId = (rowEl?.dataset.placementId as PlacementId | undefined) ?? null
      startRowRect = rowEl ? rowEl.getBoundingClientRect() : null
      crossRowActive = false
    }

    const onPointerMove = (event: globalThis.PointerEvent) => {
      if (!startRowId || (event.buttons & 1) === 0) return
      const hoverId = rowAtPoint(event.clientX, event.clientY)
      if (!hoverId) return
      if (!crossRowActive) {
        if (hoverId === startRowId) return
        if (startRowRect && event.clientY >= startRowRect.top - 2 && event.clientY <= startRowRect.bottom + 2) return
        crossRowActive = true
      } else if (hoverId === startRowId && startRowRect && event.clientY >= startRowRect.top + 4 && event.clientY <= startRowRect.bottom - 4) {
        setSelectedIds(new Set())
        selectionAnchorRef.current = null
        crossRowActive = false
        return
      }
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
      startRowRect = null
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
    const flushQueuedCommands = () => {
      if (!jobsRef.current.length) return
      const pendingJobs = jobsRef.current.splice(0, jobsRef.current.length)
      const commands: Command[] = []
      let lastCursor: Cursor = { placementId: null, start: 0, end: 0 }
      for (const job of pendingJobs) {
        if (!job.command) continue
        if (job.cursor) lastCursor = job.cursor
        if (job.command.op === 'batch') commands.push(...job.command.commands)
        else commands.push(job.command)
      }
      if (!commands.length) return
      const payload: Command = commands.length === 1
        ? commands[0]
        : { op: 'batch', commands }
      try {
        void fetch('/api/commands', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-LoomTree-Response': 'delta',
          },
          body: JSON.stringify({ ...payload, cursor: lastCursor }),
          keepalive: true,
        })
      } catch { /* ignore unload errors */ }
    }
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (jobsRef.current.length > 0) {
        flushQueuedCommands()
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    window.addEventListener('pagehide', flushQueuedCommands)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('pagehide', flushQueuedCommands)
    }
  }, [])

  useEffect(() => {
    const onCopy = (event: ClipboardEvent) => {
      if (!selectedIdsRef.current.size) return
      const domSel = window.getSelection()
      if (domSel && !domSel.isCollapsed) return
      const rows = displayRowsRef.current.filter(row => selectedIdsRef.current.has(row.placement.id))
      if (!rows.length) return
      const minDepth = Math.min(...rows.map(row => row.depth))
      const plain = rows.map(row => `${'  '.repeat(Math.max(0, row.depth - minDepth))}${row.node.text.text}`).join('\n')
      event.preventDefault()
      event.clipboardData?.setData('text/plain', plain)
    }
    document.addEventListener('copy', onCopy)
    return () => document.removeEventListener('copy', onCopy)
  }, [])

  useEffect(() => {
    document.title = rootNode ? `${singleLineNodeTitle(rootNode)} - OneList` : 'OneList'
  }, [rootNode?.text.text, rootNode?.layoutMode])

  useEffect(() => {
    const bridge = window.onelistDesktop
    if (!bridge?.onOpenSettings) return
    return bridge.onOpenSettings(() => setSettingsOpen(true))
  }, [])

  const shareHandledRef = useRef(false)
  const initialShareRef = useRef<{ title: string; text: string; url: string } | null | undefined>(undefined)
  if (initialShareRef.current === undefined) {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search)
      const shareTitle = params.get('share_title')?.trim() ?? ''
      const shareText = params.get('share_text')?.trim() ?? ''
      const shareUrl = params.get('share_url')?.trim() ?? ''
      initialShareRef.current = (shareTitle || shareText || shareUrl)
        ? { title: shareTitle, text: shareText, url: shareUrl }
        : null
    } else {
      initialShareRef.current = null
    }
  }
  useEffect(() => {
    if (shareHandledRef.current || typeof window === 'undefined') return
    const payload = initialShareRef.current
    if (!payload) return
    shareHandledRef.current = true
    const { title: shareTitle, text: shareText, url: shareUrl } = payload
    const params = new URLSearchParams(window.location.search)
    if (params.has('share_title') || params.has('share_text') || params.has('share_url')) {
      params.delete('share_title')
      params.delete('share_text')
      params.delete('share_url')
      const nextSearch = params.toString()
      const cleanUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : '') + window.location.hash
      window.history.replaceState(null, '', cleanUrl)
    }
    const parts: string[] = []
    if (shareTitle) parts.push(shareTitle)
    if (shareText && shareText !== shareTitle) parts.push(shareText)
    if (shareUrl && !parts.includes(shareUrl)) parts.push(shareUrl)
    const combined = parts.join(' — ') || shareUrl
    const marks: Mark[] = []
    if (shareUrl) {
      const validated = safeHref(shareUrl)
      if (validated) {
        const idx = combined.indexOf(shareUrl)
        if (idx >= 0) {
          marks.push({ kind: 'link', start: idx, end: idx + shareUrl.length, href: validated })
        }
      }
    }
    const existing = children(current.current, current.current.rootPlacementId)
    const rank = rankBetween(undefined, existing[0]?.rank)
    commit(
      {
        op: 'createPlacement',
        parentPlacementId: current.current.rootPlacementId,
        rank,
        text: { text: combined, marks: normalizeMarks(marks, combined.length) },
      },
      { placementId: null, start: 0, end: 0 },
      { focusFirstCreated: true, refreshMeta: true },
    )
    showToast('Shared item added', 'success')
  }, [])

  const initialBacklinksWorkspaceRef = useRef(workspace)
  useEffect(() => {
    if (workspace === initialBacklinksWorkspaceRef.current) return
    let active = true
    const timer = setTimeout(() => {
      loadAllBacklinks().then(items => {
        if (!active) return
        setAllBacklinks(items)
        setAllBacklinksLoaded(true)
      }).catch(() => {})
      fetchFoundDates().then(items => {
        if (active) setFoundDates(items)
      }).catch(() => {})
    }, 120)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [workspace])

  useEffect(() => {
    if (!selectedIds.size) return
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target
      if (target instanceof Element) {
        if (target.closest('.wf-selection-menu') || target.closest('.dot') || target.closest('[data-testid="mirror-menu"]') || target.closest('[data-testid="move-to-date-popover"]')) return
        if (target.closest('[data-testid="mirror-menu-button"]')) {
          const pid = target.closest<HTMLElement>('[data-placement-id]')?.dataset.placementId as PlacementId | undefined
          if (pid && selectedIdsRef.current.has(pid)) return
        }
      }
      setSelectedIds(new Set())
      selectionAnchorRef.current = null
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [selectedIds.size])

  function setSidebarOpenPersisted(next: boolean) {
    setSidebarOpen(next)
    if (typeof window !== 'undefined' && window.innerWidth > 760) {
      saveSidebarOpen(next)
      void handleUpdateSettings({ sidebarOpen: next ? 'true' : 'false' })
    }
  }

  function updatePane(paneId: string, updater: (pane: PaneState) => PaneState) {
    setPanes(previous => {
      let changed = false
      const next = previous.map(pane => {
        if (pane.id !== paneId) return pane
        const updated = updater(pane)
        if (updated !== pane) changed = true
        return updated
      })
      if (changed) panesRef.current = next
      return changed ? next : previous
    })
  }

  function activatePane(paneId: string) {
    if (activePaneIdRef.current === paneId) return
    activePaneIdRef.current = paneId
    setActivePaneId(paneId)
    const target = panesRef.current.find(p => p.id === paneId)
    if (target) {
      const nextHash = '#/' + target.rootId
      const clean = location.pathname + cleanSearchWithQuery(target.query) + nextHash
      const currentHref = location.pathname + location.search + location.hash
      if (clean !== currentHref) {
        history.replaceState({ wfHistoryIndex: target.historyIndex }, '', clean)
      }
    }
  }

  function setShowCompletedForPane(paneId: string, next: boolean | ((previous: boolean) => boolean)) {
    const currentPane = panesRef.current.find(p => p.id === paneId) ?? panesRef.current[0]
    const resolvedValue = typeof next === 'function' ? next(currentPane?.showCompleted ?? true) : next
    saveShowCompleted(resolvedValue)
    updatePane(paneId, pane => (
      pane.showCompleted === resolvedValue ? pane : { ...pane, showCompleted: resolvedValue }
    ))
  }

  function setShowCompleted(next: boolean | ((previous: boolean) => boolean)) {
    setShowCompletedForPane(activePaneIdRef.current, next)
  }

  function updatePaneQuery(paneId: string, next: string | ((previous: string) => string)) {
    focusVersionRef.current += 1
    const currentPane = panesRef.current.find(p => p.id === paneId) ?? panesRef.current[0]
    const resolved = typeof next === 'function' ? next(currentPane?.query ?? '') : next
    if (paneId === activePaneIdRef.current) {
      syncUrlQuery(resolved)
      if (!resolved.trim()) {
        setCreatedInSearchIds(currentIds => currentIds.size ? new Set() : currentIds)
      }
    }
    updatePane(paneId, pane => (pane.query === resolved ? pane : { ...pane, query: resolved }))
  }

  function updateQuery(next: string | ((previous: string) => string)) {
    updatePaneQuery(activePaneIdRef.current, next)
  }

  useEffect(() => {
    const syncHash = () => {
      typing.current.boundary()
      const nextRoute = getRoute()
      const canonical = nextRoute === ('root-placement' as PlacementId)
        ? current.current.rootPlacementId
        : (workspaceIndex(current.current).placements.has(nextRoute) ? nextRoute : current.current.rootPlacementId)
      updatePane(activePaneIdRef.current, pane => (pane.rootId === canonical ? pane : { ...pane, rootId: canonical }))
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
    const syncPop = (event: PopStateEvent) => {
      syncHash()
      const nextQuery = getInitialQuery()
      const nextRoute = getRoute()
      const canonical = nextRoute === ('root-placement' as PlacementId)
        ? current.current.rootPlacementId
        : (workspaceIndex(current.current).placements.has(nextRoute) ? nextRoute : current.current.rootPlacementId)
      const stateIdx = event.state && typeof event.state === 'object' && 'wfHistoryIndex' in event.state
        ? (event.state as { wfHistoryIndex?: unknown }).wfHistoryIndex
        : undefined
      updatePane(activePaneIdRef.current, pane => {
        let nextStack = pane.historyStack
        let nextIndex = pane.historyIndex
        if (typeof stateIdx === 'number' && stateIdx >= 0 && stateIdx < pane.historyStack.length) {
          nextIndex = stateIdx
        } else if (pane.historyStack[pane.historyIndex] !== canonical) {
          nextStack = [...pane.historyStack.slice(0, pane.historyIndex + 1), canonical]
          nextIndex = nextStack.length - 1
        }
        return {
          ...pane,
          rootId: canonical,
          query: nextQuery,
          historyStack: nextStack,
          historyIndex: nextIndex,
        }
      })
    }
    window.addEventListener('hashchange', syncHash)
    window.addEventListener('popstate', syncPop)
    return () => {
      window.removeEventListener('hashchange', syncHash)
      window.removeEventListener('popstate', syncPop)
    }
  }, [])

  useLayoutEffect(() => {
    const rootEl = document.documentElement
    const applyTheme = () => {
      const pref = settings.theme ?? 'light'
      if (pref === 'system') {
        const dark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
        rootEl.dataset.theme = dark ? 'dark' : 'light'
      } else {
        rootEl.dataset.theme = pref
      }
    }
    applyTheme()
    rootEl.dataset.font = settings.font ?? 'sans'
    rootEl.dataset.density = settings.density ?? 'default'
    if (settings.theme !== 'system' || typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener?.('change', applyTheme)
    return () => mq.removeEventListener?.('change', applyTheme)
  }, [settings.theme, settings.font, settings.density])

  useLayoutEffect(() => {
    if (!moreMenuOpen) return
    focusFirstFocusable(moreMenuRef.current)
  }, [moreMenuOpen])

  useEffect(() => {
    if (!moreMenuOpen) return
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target
      if (target instanceof globalThis.Node && (moreMenuRef.current?.contains(target) || moreMenuBtnRef.current?.contains(target))) {
        return
      }
      setMoreMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [moreMenuOpen])

  useEffect(() => {
    if (!mirrorMenuFor) return
    const closeMenu = (event: globalThis.PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('.mirror-controls, .row-menu')) return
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

      if ((mod && !event.altKey && !event.shiftKey && key === 'k')
        || (mod && !event.altKey && !event.shiftKey && (event.key === ';' || event.code === 'Semicolon'))) {
        const activeElement = document.activeElement instanceof Element ? document.activeElement : null
        if (mod && key === 'k' && activeElement?.closest('.selection-toolbar')) {
          return
        }
        event.preventDefault()
        if (mod && key === 'k') {
          if (activeElement?.closest('[data-testid="node-content"]')) {
            const rowEl = activeElement.closest<HTMLElement>('[data-placement-id]')
            if (rowEl?.dataset.nodeType === 'code-block') return
            const sel = selectionOffset()
            if (sel.end > sel.start) {
              setLinkTriggerToken(previous => previous + 1)
              return
            }
          }
          if (activeElement instanceof HTMLTextAreaElement && activeElement.dataset.testid === 'node-note') {
            if ((activeElement.selectionEnd ?? 0) > (activeElement.selectionStart ?? 0)) {
              setLinkTriggerToken(previous => previous + 1)
              return
            }
          }
          if (activeElement instanceof HTMLElement && (activeElement.dataset.testid === 'page-title' || activeElement.dataset.testid === 'page-note')) {
            const sel = headingSelectionOffset(activeElement)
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
      if (mod && !event.altKey && !event.shiftKey && key === 'f') {
        const hasDialog = Boolean(document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]'))
        if (!hasDialog) {
          const activePaneEl = document.querySelector<HTMLElement>('[data-testid="workspace-pane"][data-pane-active="true"]') ?? document
          const searchInput = activePaneEl.querySelector<HTMLInputElement>('[data-testid="search-input"]')
          if (searchInput) {
            event.preventDefault()
            searchInput.focus()
            searchInput.select()
            return
          }
        }
      }
      if (mod && (event.key === '/' || event.key === '?' || event.code === 'Slash')) {
        event.preventDefault()
        setShortcutsOpen(previous => !previous)
        return
      }
      if (event.key === 'Escape') {
        const targetEl = event.target instanceof Element ? event.target : null
        const inSearchInput = targetEl instanceof HTMLInputElement && targetEl.dataset.testid === 'search-input'
        if (inSearchInput) {
          const hasBlockingOverlay = Boolean(
            document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open], [data-testid="search-filter-menu"], [data-testid="shortcuts-drawer"]'),
          )
          if (!hasBlockingOverlay) {
            event.preventDefault()
            targetEl.blur()
            actionsRef.current?.returnFocusToOutline()
            return
          }
        }
        if (event.defaultPrevented) return
        if (moreMenuOpenRef.current) {
          event.preventDefault()
          setMoreMenuOpen(false)
          moreMenuBtnRef.current?.focus()
          return
        }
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
          const targetId = mirrorMenuForRef.current
          setMirrorMenuFor(null)
          mirrorMenuButton(targetId)?.focus()
          return
        }
        if (sidebarOpenRef.current && window.innerWidth <= 760) {
          event.preventDefault()
          setSidebarOpen(false)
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
        const activePaneEl = document.querySelector<HTMLElement>('[data-testid="workspace-pane"][data-pane-active="true"]') ?? document
        const searchInput = activePaneEl.querySelector<HTMLInputElement>('[data-testid="search-input"]')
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
      const hasBlockingDialog = Boolean(document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]'))

      if (!hasBlockingDialog && (!editable || onNodeContent || onNodeNote)) {
        // Sidebar toggle: Ctrl+L / Alt+L (GAP-01-03)
        if (
          !event.defaultPrevented
          && !event.shiftKey
          && ((event.ctrlKey && !event.metaKey && !event.altKey) || (event.altKey && !event.metaKey && !event.ctrlKey))
          && (key === 'l' || event.code === 'KeyL')
        ) {
          event.preventDefault()
          actionsRef.current?.toggleSidebar()
          return
        }
        // Calendar Today jump: Ctrl+T (Mac) / Alt+T (Win/Linux)
        if (
          !event.defaultPrevented
          && !event.shiftKey
          && ((event.ctrlKey && !event.metaKey && !event.altKey) || (event.altKey && !event.metaKey && !event.ctrlKey))
          && (key === 't' || event.code === 'KeyT')
        ) {
          event.preventDefault()
          actionsRef.current?.openCalendarToday()
          return
        }
        // Multi-pane: Ctrl+R / Alt+R opens a new pane (GAP-01-10)
        if (
          !event.defaultPrevented
          && !event.shiftKey
          && ((event.ctrlKey && !event.metaKey && !event.altKey) || (event.altKey && !event.metaKey && !event.ctrlKey))
          && (key === 'r' || event.code === 'KeyR')
        ) {
          event.preventDefault()
          actionsRef.current?.splitNewPane()
          return
        }
        // Multi-pane: Ctrl+Cmd+W / Alt+Ctrl+W closes the active pane (GAP-01-10)
        if (
          !event.defaultPrevented
          && !event.shiftKey
          && ((event.ctrlKey && event.metaKey && !event.altKey) || (event.altKey && event.ctrlKey && !event.metaKey))
          && (key === 'w' || event.code === 'KeyW')
        ) {
          event.preventDefault()
          actionsRef.current?.closeActivePane()
          return
        }
        // Multi-pane: Ctrl+1..8 / Alt+1..8 focus/open pane, +Shift open focused item in pane (GAP-01-10)
        if (
          !event.defaultPrevented
          && !event.metaKey
          && ((event.ctrlKey && !event.altKey) || (event.altKey && !event.ctrlKey))
        ) {
          const digitMatch = /^Digit([1-8])$/.exec(event.code)
          const num = digitMatch ? Number(digitMatch[1]) : (/^[1-8]$/.test(event.key) ? Number(event.key) : 0)
          if (num >= 1 && num <= 8) {
            event.preventDefault()
            if (event.shiftKey) actionsRef.current?.openFocusedInPane(num)
            else actionsRef.current?.focusOrOpenPane(num)
            return
          }
        }
        if (
          !event.defaultPrevented
          && !event.shiftKey
          && ((event.ctrlKey && event.metaKey && !event.altKey) || (event.altKey && event.ctrlKey && !event.metaKey))
          && (key === 'm' || event.code === 'KeyM')
        ) {
          event.preventDefault()
          if (selectedIdsRef.current.size > 0) setBatchMoveOpen(true)
          else actionsRef.current?.openMovePickerForFocused()
          return
        }
        if (mod && !event.altKey && !event.shiftKey && key === 'o') {
          event.preventDefault()
          actionsRef.current?.toggleShowCompleted()
          return
        }
        if (
          !event.defaultPrevented
          && event.shiftKey
          && ((mod && !event.altKey) || (event.altKey && !event.metaKey && !event.ctrlKey))
          && (event.code === 'Digit9' || event.code === 'Digit0' || event.key === '9' || event.key === '0' || event.key === '(' || event.key === ')')
        ) {
          event.preventDefault()
          const isPrev = event.code === 'Digit9' || event.key === '9' || event.key === '('
          actionsRef.current?.zoomSiblingPage(isPrev ? 'prev' : 'next')
          return
        }
        if (
          !event.defaultPrevented
          && !event.shiftKey
          && (event.metaKey || event.ctrlKey)
          && event.altKey
          && (event.key === 'ArrowUp' || event.key === 'ArrowDown')
        ) {
          event.preventDefault()
          actionsRef.current?.focusSiblingRow(event.key === 'ArrowUp' ? 'prev' : 'next')
          return
        }
        if (mod && event.shiftKey && !event.altKey && (event.key === '8' || event.key === '*' || event.code === 'Digit8')) {
          event.preventDefault()
          actionsRef.current?.toggleStarPage()
          return
        }
        if (mod && !event.altKey && !event.shiftKey && (event.key === "'" || event.code === 'Quote')) {
          event.preventDefault()
          actionsRef.current?.zoomHome()
          return
        }
        if (
          !event.defaultPrevented
          && !event.shiftKey
          && ((event.metaKey && !event.ctrlKey && !event.altKey) || (event.altKey && !event.metaKey && !event.ctrlKey))
          && (event.key === ',' || event.code === 'Comma')
        ) {
          event.preventDefault()
          actionsRef.current?.zoomOut()
          return
        }
      }

      if (selectedIdsRef.current.size > 0 && (!editable || onNodeContent)) {
        if (event.defaultPrevented) return
        const shortcutMode = layoutModeFromShortcut(event)
        if (shortcutMode) {
          event.preventDefault()
          if (shortcutMode === 'code') actionsRef.current?.batchConvertToCodeBlock()
          else if (shortcutMode === 'quote') actionsRef.current?.batchConvertToQuoteBlock()
          else actionsRef.current?.batchSetLayoutMode(shortcutMode)
          return
        }
        if (
          ((mod && event.shiftKey && !event.altKey) || (!IS_MAC && event.altKey && event.shiftKey && !mod))
          && (key === 'd' || event.code === 'KeyD')
        ) {
          event.preventDefault()
          actionsRef.current?.batchDuplicateSelected()
          return
        }
        if (
          event.shiftKey
          && (event.key === 'ArrowUp' || event.key === 'ArrowDown')
          && ((event.altKey && !event.metaKey && !event.ctrlKey) || (event.metaKey && !event.altKey && !event.ctrlKey))
        ) {
          event.preventDefault()
          actionsRef.current?.batchReorderSelected(event.key === 'ArrowUp' ? 'up' : 'down')
          return
        }
        if (mod && !event.altKey && !event.shiftKey && (key === 'b' || key === 'i' || key === 'u')) {
          event.preventDefault()
          actionsRef.current?.batchToggleFormat(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline')
          return
        }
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
      typing.current.boundary()
      const focusVersion = ++focusVersionRef.current
      setPicker(null)
      setMirrorTrigger(null)
      setSlashTrigger(null)
      setDateSuggest(null)
      setDatePicker(null)
      setEditorSuggestions(null)
      setMirrorMenuFor(null)
      enqueue(() => historyCommand(redo ? 'redo' : 'undo'), {
        upTo: localVersion.current,
        focusVersion,
        restore: true,
        target: onNodeNote ? 'note' : 'content',
        refreshMeta: true,
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function goInPane(paneId: string, id: PlacementId, options: { clearQuery?: boolean; fromHistory?: boolean } = {}) {
    typing.current.boundary()
    focusVersionRef.current += 1
    const canonicalId = id === ('root-placement' as PlacementId) ? current.current.rootPlacementId : id
    const currentPane = panesRef.current.find(p => p.id === paneId)
    let nextHistoryIndex = currentPane?.historyIndex ?? 0
    if (currentPane && !options.fromHistory && currentPane.historyStack[currentPane.historyIndex] !== canonicalId) {
      nextHistoryIndex = currentPane.historyIndex + 1
    }
    const activeQuery = options.clearQuery ? '' : (currentPane?.query ?? '')
    updatePane(paneId, pane => {
      let nextStack = pane.historyStack
      let nextIndex = pane.historyIndex
      if (!options.fromHistory && pane.historyStack[pane.historyIndex] !== canonicalId) {
        nextStack = [...pane.historyStack.slice(0, pane.historyIndex + 1), canonicalId]
        nextIndex = nextStack.length - 1
      }
      return {
        ...pane,
        rootId: canonicalId,
        query: options.clearQuery ? '' : pane.query,
        historyStack: nextStack,
        historyIndex: nextIndex,
      }
    })
    if (paneId === activePaneIdRef.current) {
      const nextHash = '#/' + canonicalId
      const clean = location.pathname + cleanSearchWithQuery(activeQuery) + nextHash
      const currentHref = location.pathname + location.search + location.hash
      if (clean !== currentHref) {
        const statePayload = { wfHistoryIndex: nextHistoryIndex }
        if (options.fromHistory) history.replaceState(statePayload, '', clean)
        else history.pushState(statePayload, '', clean)
      }
    }
    setEditingPlacementId(null)
    setCreatedInSearchIds(currentIds => currentIds.size ? new Set() : currentIds)
    setPicker(null)
    setMirrorTrigger(null)
    setSlashTrigger(null)
    setEditorSuggestions(null)
    setMirrorMenuFor(null)
    setSelectedIds(new Set())
    selectionAnchorRef.current = null
    if (window.innerWidth <= 760) setSidebarOpen(false)
  }

  function go(id: PlacementId, options: { clearQuery?: boolean; fromHistory?: boolean } = {}) {
    goInPane(activePaneIdRef.current, id, options)
  }

  function navigateBackInPane(paneId: string) {
    const targetPane = panesRef.current.find(p => p.id === paneId)
    if (!targetPane || targetPane.historyIndex <= 0) return
    const latestIndex = workspaceIndex(current.current)
    let targetIdx = targetPane.historyIndex - 1
    while (targetIdx >= 0) {
      const candidate = targetPane.historyStack[targetIdx]
      if (candidate === current.current.rootPlacementId || latestIndex.placements.has(candidate)) {
        updatePane(paneId, pane => ({ ...pane, historyIndex: targetIdx }))
        goInPane(paneId, candidate, { fromHistory: true })
        return
      }
      targetIdx -= 1
    }
    updatePane(paneId, pane => ({ ...pane, historyStack: [current.current.rootPlacementId], historyIndex: 0 }))
    goInPane(paneId, current.current.rootPlacementId, { fromHistory: true })
  }

  function navigateForwardInPane(paneId: string) {
    const targetPane = panesRef.current.find(p => p.id === paneId)
    if (!targetPane || targetPane.historyIndex >= targetPane.historyStack.length - 1) return
    const latestIndex = workspaceIndex(current.current)
    let targetIdx = targetPane.historyIndex + 1
    while (targetIdx < targetPane.historyStack.length) {
      const candidate = targetPane.historyStack[targetIdx]
      if (candidate === current.current.rootPlacementId || latestIndex.placements.has(candidate)) {
        updatePane(paneId, pane => ({ ...pane, historyIndex: targetIdx }))
        goInPane(paneId, candidate, { fromHistory: true })
        return
      }
      targetIdx += 1
    }
  }

  function openPlacementInNewPane(placementId: PlacementId, afterPaneId?: string) {
    const canonicalId = placementId === ('root-placement' as PlacementId)
      ? current.current.rootPlacementId
      : placementId
    const curPanes = panesRef.current
    if (curPanes.length >= 8) {
      const last = curPanes[curPanes.length - 1]
      activatePane(last.id)
      goInPane(last.id, canonicalId)
      return
    }
    const newId = `pane-${nextPaneNumRef.current++}`
    const sourcePane = curPanes.find(p => p.id === (afterPaneId ?? activePaneIdRef.current)) ?? curPanes[curPanes.length - 1]
    const insertAfterIdx = curPanes.findIndex(p => p.id === sourcePane.id)
    const newPane: PaneState = {
      id: newId,
      rootId: canonicalId,
      query: '',
      showCompleted: sourcePane.showCompleted,
      historyStack: [canonicalId],
      historyIndex: 0,
      widthPx: null,
    }
    const nextPanes = [
      ...curPanes.slice(0, insertAfterIdx + 1),
      newPane,
      ...curPanes.slice(insertAfterIdx + 1),
    ]
    panesRef.current = nextPanes
    setPanes(nextPanes)
    activePaneIdRef.current = newId
    setActivePaneId(newId)
    setMirrorMenuFor(null)
    if (window.innerWidth <= 760) setSidebarOpen(false)
  }

  function splitNewPane(fromPaneId?: string) {
    const curPanes = panesRef.current
    const sourcePane = curPanes.find(p => p.id === (fromPaneId ?? activePaneIdRef.current)) ?? curPanes[curPanes.length - 1]
    if (!sourcePane) return
    if (curPanes.length >= 8) {
      activatePane(curPanes[curPanes.length - 1].id)
      return
    }
    const newId = `pane-${nextPaneNumRef.current++}`
    const newPane: PaneState = {
      id: newId,
      rootId: sourcePane.rootId,
      query: '',
      showCompleted: sourcePane.showCompleted,
      historyStack: [sourcePane.rootId],
      historyIndex: 0,
      widthPx: null,
    }
    const nextPanes = [...curPanes, newPane]
    panesRef.current = nextPanes
    setPanes(nextPanes)
    activePaneIdRef.current = newId
    setActivePaneId(newId)
  }

  function focusOrOpenPaneByNumber(paneNumber: number) {
    const idx = paneNumber - 1
    const curPanes = panesRef.current
    if (idx < curPanes.length) {
      const target = curPanes[idx]
      activatePane(target.id)
      const firstRow = visible(effectiveWorkspace, target.rootId, { showCompleted: target.showCompleted })[0]
      if (firstRow) {
        setPendingFocus({ placementId: firstRow.placement.id, start: 0, end: 0, target: 'content', paneId: target.id })
      }
      return
    }
    splitNewPane()
  }

  function openFocusedInPaneByNumber(paneNumber: number) {
    const activeEl = document.activeElement instanceof Element ? document.activeElement : null
    const focusedPid = (activeEl?.closest<HTMLElement>('[data-placement-id]')?.dataset.placementId as PlacementId | undefined)
      ?? editingPlacementId
      ?? lastOutlineFocusRef.current
    const curActive = panesRef.current.find(p => p.id === activePaneIdRef.current) ?? panesRef.current[0]
    const targetRoot = focusedPid ?? curActive.rootId
    const idx = paneNumber - 1
    const curPanes = panesRef.current
    if (idx < curPanes.length) {
      const target = curPanes[idx]
      activatePane(target.id)
      goInPane(target.id, targetRoot)
      return
    }
    openPlacementInNewPane(targetRoot, curPanes[curPanes.length - 1].id)
  }

  function closePane(paneId: string) {
    const curPanes = panesRef.current
    if (curPanes.length <= 1) return
    const idx = curPanes.findIndex(p => p.id === paneId)
    if (idx < 0) return
    const nextPanes = curPanes.filter(p => p.id !== paneId)
    panesRef.current = nextPanes
    setPanes(nextPanes)
    if (activePaneIdRef.current === paneId) {
      const fallbackPane = nextPanes[Math.min(idx, nextPanes.length - 1)] ?? nextPanes[0]
      activePaneIdRef.current = fallbackPane.id
      setActivePaneId(fallbackPane.id)
      const clean = location.pathname + cleanSearchWithQuery(fallbackPane.query) + '#/' + fallbackPane.rootId
      history.replaceState({ wfHistoryIndex: fallbackPane.historyIndex }, '', clean)
    }
  }

  function startPaneResize(event: ReactPointerEvent<HTMLDivElement>, leftIndex: number) {
    event.preventDefault()
    event.stopPropagation()
    const container = event.currentTarget.closest<HTMLElement>('.wf-panes-container')
    if (!container) return
    const paneEls = [...container.querySelectorAll<HTMLElement>(':scope > [data-testid="workspace-pane"]')]
    const leftEl = paneEls[leftIndex]
    const rightEl = paneEls[leftIndex + 1]
    if (!leftEl || !rightEl) return
    const leftPane = panesRef.current[leftIndex]
    const rightPane = panesRef.current[leftIndex + 1]
    if (!leftPane || !rightPane) return
    const startX = event.clientX
    const startLeftW = leftEl.getBoundingClientRect().width
    const startRightW = rightEl.getBoundingClientRect().width
    const minW = 320
    setResizingPaneIndex(leftIndex)
    const onMove = (moveEvent: globalThis.PointerEvent) => {
      const dx = moveEvent.clientX - startX
      const maxLeft = Math.max(minW, startLeftW + startRightW - minW)
      const nextLeft = Math.round(Math.max(minW, Math.min(maxLeft, startLeftW + dx)))
      const nextRight = Math.round(Math.max(minW, startLeftW + startRightW - nextLeft))
      setPanes(prev => {
        const updated = prev.map((pane, idx) => {
          if (idx === leftIndex) return { ...pane, widthPx: nextLeft }
          if (idx === leftIndex + 1) return { ...pane, widthPx: nextRight }
          return pane
        })
        panesRef.current = updated
        return updated
      })
    }
    const onUp = () => {
      setResizingPaneIndex(null)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  function rememberLinkParent(parentId: PlacementId) {
    lastLinkParentRef.current = parentId
    setLastLinkParentId(parentId)
    saveLastLinkParent(parentId)
  }

  function reformatAllWorkspaceDates(nextDateFormat: string, nextTimeFormat: TimeFormat = activeTimeFormat) {
    const commands: Command[] = []
    const version = ++localVersion.current
    for (const node of effectiveWorkspace.nodes) {
      const hasTextDate = node.text.marks.some(mark => mark.kind === 'date')
      if (hasTextDate) {
        const reformatted = reformatDocDates(node.text, nextDateFormat, nextTimeFormat)
        if (reformatted.text !== node.text.text) {
          setPendingField(node.id, 'text', reformatted, version)
          commands.push({ op: 'editText', nodeId: node.id, text: reformatted })
        }
      }
      const hasNoteDate = node.note.marks.some(mark => mark.kind === 'date')
      if (hasNoteDate) {
        const reformattedNote = reformatDocDates(node.note, nextDateFormat, nextTimeFormat)
        if (reformattedNote.text !== node.note.text) {
          setPendingField(node.id, 'note', reformattedNote, version)
          commands.push({ op: 'editNote', nodeId: node.id, note: reformattedNote })
        }
      }
    }
    if (!commands.length) return
    commit(
      commands.length > 1 ? { op: 'batch', commands } : commands[0],
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
  }

  async function handleUpdateSettings(patch: Partial<AppSettings>) {
    let previousSettings: AppSettings | null = null
    setSettings(previous => {
      previousSettings = previous
      return { ...previous, ...patch }
    })
    const nextDateFormat = patch.dateFormat ?? activeDateFormat
    const nextTimeFormat: TimeFormat = (patch.timeFormat ?? activeTimeFormat) === '12h' ? '12h' : '24h'
    if (
      (patch.dateFormat && patch.dateFormat !== settings.dateFormat)
      || (patch.timeFormat && patch.timeFormat !== settings.timeFormat)
    ) {
      reformatAllWorkspaceDates(nextDateFormat, nextTimeFormat)
    }
    try {
      const updated = await saveSettings(patch)
      setSettings(updated)
    } catch (caught) {
      if (previousSettings) setSettings(previousSettings)
      setError(caught instanceof Error ? caught.message : 'Unable to save settings')
    }
  }

  function showToast(
    message: string,
    variant: 'default' | 'success' = 'default',
    action?: { label: string; onClick: () => void; showUndo?: boolean } | null,
  ) {
    setToastVariant(variant)
    setToastMessage(message)
    setToastAction(action ?? null)
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null
      setToastMessage(null)
      setToastAction(null)
    }, action ? 4500 : 2000)
  }

  const calendarEnabled = settings.calendarEnabled !== 'false'
  const calendarFoundDates = settings.calendarFoundDates !== 'false'
  const calendarFriendlyNames = settings.calendarFriendlyNames !== 'false'
  const calendarLayout = useMemo(() => parseCalendarLevels(settings.calendarLevels), [settings.calendarLevels])
  const calendarRootPlacement = useMemo(
    () => findCalendarRoot(effectiveWorkspace, effectiveNodes, settings.calendarRootPlacementId),
    [effectiveWorkspace, effectiveNodes, settings.calendarRootPlacementId],
  )
  const calendarDotDates = useMemo(
    () => computeCalendarDotDates(effectiveWorkspace, effectiveNodes, calendarRootPlacement?.id ?? null, openedFoundDateDays),
    [effectiveWorkspace, effectiveNodes, calendarRootPlacement?.id, openedFoundDateDays],
  )

  const activePaneCalContext = useMemo(
    () => (
      calendarEnabled
        ? getCalendarContext(effectiveWorkspace, effectiveNodes, root, calendarRootPlacement?.id ?? null, new Date(), activeWeekStart)
        : null
    ),
    [calendarEnabled, effectiveWorkspace, effectiveNodes, root, calendarRootPlacement?.id, activeWeekStart],
  )

  useEffect(() => {
    if (activePaneCalContext?.kind !== 'day' || !calendarFoundDates) return
    const groups = findCalendarFoundDates(effectiveWorkspace, effectiveNodes, activePaneCalContext.date, {
      calendarRootId: activePaneCalContext.calendarRootId,
      dayPlacementId: root,
      showCompleted,
    })
    if (groups.length > 0 && !openedFoundDateDays.has(activePaneCalContext.date)) {
      setOpenedFoundDateDays(prev => {
        if (prev.has(activePaneCalContext.date)) return prev
        const next = new Set(prev)
        next.add(activePaneCalContext.date)
        return next
      })
    }
  }, [activePaneCalContext, calendarFoundDates, effectiveWorkspace, effectiveNodes, root, showCompleted, openedFoundDateDays])

  function openCalendarDay(isoDate: string, paneId: string = activePaneIdRef.current) {
    const plan = buildEnsureCalendarDayPlan(effectiveWorkspace, effectiveNodes, isoDate, {
      preferredRootId: settings.calendarRootPlacementId,
      layout: calendarLayout,
      dateFormat: activeDateFormat,
      weekStart: activeWeekStart,
    })
    if (!plan.created) {
      if (settings.calendarRootPlacementId !== plan.calendarRootId) {
        void handleUpdateSettings({ calendarRootPlacementId: plan.calendarRootId })
      }
      goInPane(paneId, plan.dayPlacementId)
      return
    }
    const batchCmd: Command = plan.commands.length === 1
      ? plan.commands[0]
      : { op: 'batch', commands: plan.commands }
    const upTo = localVersion.current
    const focusVersion = ++focusVersionRef.current
    const caret: Cursor = { placementId: plan.dayPlacementId, start: 0, end: 0, target: 'content' }
    enqueueJob({
      request: () => saveCommand(batchCmd, caret),
      command: batchCmd,
      cursor: caret,
      meta: {
        upTo,
        focusVersion,
        restore: false,
        refreshMeta: true,
        onDone: () => {
          if (plan.createdCalendarRoot || settings.calendarRootPlacementId !== plan.calendarRootId) {
            void handleUpdateSettings({ calendarRootPlacementId: plan.calendarRootId })
          }
          goInPane(paneId, plan.dayPlacementId)
        },
      },
    })
  }

  function openCalendarToday(paneId: string = activePaneIdRef.current) {
    if (!calendarEnabled) return
    openCalendarDay(formatIsoDate(new Date()), paneId)
  }

  function openCalendarMonth(year: number, monthIndex: number, paneId: string = activePaneIdRef.current) {
    const firstIso = `${String(year).padStart(4, '0')}-${String(monthIndex + 1).padStart(2, '0')}-01`
    if (calendarRootPlacement) {
      const targetYearStr = String(year)
      const shortNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
      const targetShort = shortNames[monthIndex]
      const targetWithYear = `${targetShort} ${year}`
      // Look for existing month container under year or directly under calendar root
      const yearChild = children(effectiveWorkspace, calendarRootPlacement.id).find(
        p => p.nodeId && effectiveNodes.get(p.nodeId)?.text.text.trim() === targetYearStr,
      )
      const searchParent = yearChild ? yearChild.id : calendarRootPlacement.id
      const monthChild = children(effectiveWorkspace, searchParent).find(p => {
        const t = p.nodeId ? effectiveNodes.get(p.nodeId)?.text.text.trim() : ''
        return t === targetShort || t === targetWithYear
      })
      if (monthChild) {
        goInPane(paneId, monthChild.id)
        return
      }
    }
    openCalendarDay(firstIso, paneId)
  }

  function openCalendarYear(year: number, paneId: string = activePaneIdRef.current) {
    if (calendarRootPlacement) {
      const yearChild = children(effectiveWorkspace, calendarRootPlacement.id).find(
        p => p.nodeId && effectiveNodes.get(p.nodeId)?.text.text.trim() === String(year),
      )
      if (yearChild) {
        goInPane(paneId, yearChild.id)
        return
      }
    }
    openCalendarDay(`${String(year).padStart(4, '0')}-01-01`, paneId)
  }

  function movePlacementsToCalendarDate(
    placementIds: readonly PlacementId[],
    isoDate: string,
    extraEditCmd?: Command | null,
    beforeCursor?: Cursor,
  ) {
    const plan = buildEnsureCalendarDayPlan(effectiveWorkspace, effectiveNodes, isoDate, {
      preferredRootId: settings.calendarRootPlacementId,
      layout: calendarLayout,
      dateFormat: activeDateFormat,
      weekStart: activeWeekStart,
    })
    const targetDayId = plan.dayPlacementId
    const targetTrail = plan.created ? new Set<PlacementId>() : new Set(path(effectiveWorkspace, targetDayId))

    const uniqueValid = placementIds.filter((pid, idx, arr) => {
      if (arr.indexOf(pid) !== idx) return false
      if (pid === workspace.rootPlacementId || pid === targetDayId) return false
      if (targetTrail.has(pid)) return false
      const p = derived.index.placements.get(pid)
      if (!p) return false
      if (p.parentPlacementId === targetDayId) return false
      return true
    })

    if (uniqueValid.length === 0) {
      if (extraEditCmd) {
        commit(extraEditCmd, beforeCursor, { restore: false })
      }
      return
    }

    const existingDayChildren = plan.created ? [] : children(effectiveWorkspace, targetDayId)
    let lastRank = existingDayChildren.length > 0 ? existingDayChildren[existingDayChildren.length - 1].rank : undefined
    const moveCmds: Command[] = uniqueValid.map(pid => {
      const rank = rankBetween(lastRank, undefined)
      lastRank = rank
      return {
        op: 'movePlacement',
        placementId: pid,
        parentPlacementId: targetDayId,
        rank,
      }
    })

    const allCommands: Command[] = [
      ...(extraEditCmd ? [extraEditCmd] : []),
      ...plan.commands,
      ...moveCmds,
    ]
    const batchCmd: Command = allCommands.length === 1
      ? allCommands[0]
      : { op: 'batch', commands: allCommands, beforeCursor }

    clearSelection()
    setMoveToDateTarget(null)

    const label = formatDateWithPattern(isoDate, activeDateFormat)
    const upTo = localVersion.current
    const focusVersion = ++focusVersionRef.current
    const caret: Cursor = { placementId: null, start: 0, end: 0, target: 'content' }
    enqueueJob({
      request: () => saveCommand(batchCmd, caret),
      command: batchCmd,
      cursor: caret,
      meta: {
        upTo,
        focusVersion,
        restore: false,
        refreshMeta: true,
        onDone: () => {
          if (plan.createdCalendarRoot || settings.calendarRootPlacementId !== plan.calendarRootId) {
            void handleUpdateSettings({ calendarRootPlacementId: plan.calendarRootId })
          }
          showToast(
            uniqueValid.length > 1 ? `Moved ${uniqueValid.length} items to '${label}'` : `Moved to '${label}'`,
            'success',
            {
              label: 'View',
              onClick: () => {
                setToastMessage(null)
                setToastAction(null)
                go(targetDayId)
              },
              showUndo: true,
            },
          )
        },
      },
    })
  }

  function handleSaveCalendarLayout(nextLayout: CalendarLayoutConfig) {
    const serialized = serializeCalendarLevels(nextLayout)
    void handleUpdateSettings({ calendarLevels: serialized })
    const migration = buildCalendarMigrationPlan(effectiveWorkspace, effectiveNodes, nextLayout, {
      preferredRootId: settings.calendarRootPlacementId,
      dateFormat: activeDateFormat,
      weekStart: activeWeekStart,
    })
    if (migration.commands.length > 0) {
      const batchCmd: Command = migration.commands.length === 1
        ? migration.commands[0]
        : { op: 'batch', commands: migration.commands }
      commit(batchCmd, { placementId: root, start: 0, end: 0, target: 'content' }, { restore: false, refreshMeta: true })
    }
    showToast('Calendar layout updated', 'success')
  }

  function writeClipboardText(text: string): Promise<boolean> {
    if (navigator.clipboard?.writeText) {
      return navigator.clipboard.writeText(text).then(
        () => true,
        () => {
          try {
            const area = document.createElement('textarea')
            area.value = text
            area.style.position = 'fixed'
            area.style.opacity = '0'
            document.body.appendChild(area)
            area.select()
            const ok = document.execCommand('copy')
            area.remove()
            return ok
          } catch {
            return false
          }
        },
      )
    }
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      area.remove()
      return Promise.resolve(ok)
    } catch {
      return Promise.resolve(false)
    }
  }

  function copyInternalLink(placementId: PlacementId) {
    const url = `${window.location.origin}/#/${placementId}`
    void writeClipboardText(url).then(ok => {
      if (ok) showToast('Internal link copied')
    })
  }

  function copyMirrorToClipboard(row: Row) {
    setMirrorMenuFor(null)
    const marker = `${MIRROR_CLIPBOARD_PREFIX}${row.node.id}`
    copiedMirrorRef.current = {
      nodeId: row.node.id,
      placementId: row.placement.id,
      marker,
      copiedAt: Date.now(),
    }
    try {
      window.sessionStorage.setItem(MIRROR_SESSION_KEY, JSON.stringify({
        nodeId: row.node.id,
        placementId: row.placement.id,
        marker,
      }))
    } catch { /* ignore storage errors */ }
    void writeClipboardText(marker)
    showToast('Mirror copied', 'success')
  }

  function reconcileWithCurrent(doc: RichText): RichText {
    return reconcileReferences(doc, currentNodeList(), placementsByIdRef.current, window.location.origin)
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
    const hadQuery = Boolean(query.trim())
    if (hadQuery) updateQuery('')
    if (target?.completedAt && !showCompleted) {
      setShowCompleted(true)
      saveShowCompleted(true)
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
    setTemplatePicker(null)
    setMirrorLocationsFor(null)
    setLinkPopover(null)
    setExportScope(null)
    setConfirmDelete(null)
    setSelectedIds(new Set())
    selectionAnchorRef.current = null
    setLightboxAttachment(null)
    setSidebarExpanded(new Set())
    saveSidebarExpanded(new Set())
    setOpenNotes(new Set())
    updateQuery('')
    setEditingPlacementId(null)
    const keepRoot = imported.placements.some(p => p.id === root)
    const nextRoot = keepRoot ? root : imported.rootPlacementId
    const resetPanes: PaneState[] = [{
      id: 'pane-1',
      rootId: nextRoot,
      query: '',
      showCompleted,
      historyStack: [nextRoot],
      historyIndex: 0,
      widthPx: null,
    }]
    panesRef.current = resetPanes
    setPanes(resetPanes)
    activePaneIdRef.current = 'pane-1'
    setActivePaneId('pane-1')
    if (!keepRoot) {
      history.replaceState({ wfHistoryIndex: 0 }, '', '#/' + imported.rootPlacementId)
    }
    setError('')
    loadAttachments().then(setAttachments).catch(() => {})
    loadAllBacklinks().then(setAllBacklinks).catch(() => {})
    loadStarred().then(setStarred).catch(() => {})
    listShortcuts().then(setShortcuts).catch(() => {})
    fetchFoundDates().then(setFoundDates).catch(() => {})
    loadTagColors().then(setTagColorMap).catch(() => {})
  }

  async function handleSelectTagColor(tag: string, color: string | null) {
    const normalized = tag.trim().toLowerCase()
    setTagColorMenu(null)
    let previousMap: Record<string, string> | null = null
    setTagColorMap(previous => {
      previousMap = previous
      const next = { ...previous }
      if (color) next[normalized] = color
      else delete next[normalized]
      return next
    })
    try {
      const updated = await saveTagColor(normalized, color)
      setTagColorMap(updated)
    } catch (caught) {
      if (previousMap) setTagColorMap(previousMap)
      setError(caught instanceof Error ? caught.message : 'Unable to save tag color')
    }
  }

  function handleLinkQuery(state: LinkQueryState | null) {
    if (!state) {
      setPicker(null)
      return
    }
    const sourceNode = effectiveNodeById(state.nodeId as NodeId)
    const insideExistingRef = sourceNode?.text.marks.some(
      mark => mark.kind === 'reference' && mark.start <= state.tokenStart && mark.end >= state.tokenEnd,
    )
    if (insideExistingRef) {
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
      fetchFoundDates().then(setFoundDates).catch(() => {})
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

  function handleNoteDateQuery(state: DateQueryState | null) {
    if (!state) {
      setDateSuggest(previous => (previous?.target === 'note' ? null : previous))
      return
    }
    if (state.trigger === 'picker') {
      setDateSuggest(null)
      fetchFoundDates().then(setFoundDates).catch(() => {})
      setDatePicker({
        mode: 'insert',
        placementId: state.placementId as PlacementId,
        nodeId: state.nodeId as NodeId,
        tokenStart: state.tokenStart,
        tokenEnd: state.tokenEnd,
        initialDate: state.date,
        target: 'note',
        rect: { left: state.rect.left, bottom: state.rect.bottom },
      })
      return
    }
    setDateSuggest({ ...state, target: 'note' })
  }

  function acceptDateSuggestion(target?: DateSuggestState) {
    const active = target ?? dateSuggest
    if (!active) return
    const placementId = active.placementId as PlacementId
    const nodeId = active.nodeId as NodeId
    const sourceNode = effectiveNodeById(nodeId)
    if (!sourceNode) {
      setDateSuggest(null)
      return
    }
    const isNote = active.target === 'note'
    const baseDoc = isNote ? sourceNode.note : sourceNode.text
    const inserted = insertDateMark(baseDoc, active.tokenStart, active.tokenEnd, active.date, active.endDate, activeDateFormat, undefined, undefined, activeTimeFormat)
    const doc = reconcileReferences(inserted.doc, currentNodeList())
    const version = ++localVersion.current
    if (!isNote) {
      const el = contentFor(placementId)
      if (el) {
        syncPlainContentDom(el, doc.text, false)
        restoreCaret(placementId, inserted.caret, inserted.caret)
      }
    }
    setPendingField(sourceNode.id, isNote ? 'note' : 'text', doc, version)
    setDateSuggest(null)
    setPendingFocus({ placementId, start: inserted.caret, end: inserted.caret, target: isNote ? 'note' : 'content' })
    commit(
      isNote
        ? {
            op: 'editNote',
            nodeId: sourceNode.id,
            note: doc,
            placementId,
            beforeCursor: { placementId, start: active.tokenStart, end: active.tokenEnd, target: 'note' },
          }
        : {
            op: 'editText',
            nodeId: sourceNode.id,
            text: doc,
            placementId,
            beforeCursor: { placementId, start: active.tokenStart, end: active.tokenEnd },
          },
      { placementId, start: inserted.caret, end: inserted.caret, target: isNote ? 'note' : 'content' },
      { restore: false },
    )
  }

  function openDatePickerFromSuggestion() {
    if (!dateSuggest) return
    const active = dateSuggest
    setDateSuggest(null)
    fetchFoundDates().then(setFoundDates).catch(() => {})
    setDatePicker({
      mode: 'insert',
      placementId: active.placementId as PlacementId,
      nodeId: active.nodeId as NodeId,
      tokenStart: active.tokenStart,
      tokenEnd: active.tokenEnd,
      initialDate: active.date,
      initialEndDate: active.endDate,
      target: active.target ?? 'content',
      rect: { left: active.rect.left, bottom: active.rect.bottom },
    })
  }

  function confirmDatePicker(date: string, endDate?: string, time?: string, endTime?: string) {
    if (!datePicker) return
    const currentPicker = datePicker
    const sourceNode = effectiveNodeById(currentPicker.nodeId)
    setDatePicker(null)
    if (!sourceNode) return
    const isNote = currentPicker.target === 'note'
    const cursorTarget: 'content' | 'note' = isNote ? 'note' : 'content'
    const baseDoc = isNote ? sourceNode.note : sourceNode.text
    const beforeCursor: Cursor = currentPicker.mode === 'insert'
      ? { placementId: currentPicker.placementId, start: currentPicker.tokenStart, end: currentPicker.tokenEnd, target: cursorTarget }
      : { placementId: currentPicker.placementId, start: currentPicker.mark.start, end: currentPicker.mark.end, target: cursorTarget }
    const result = currentPicker.mode === 'insert'
      ? insertDateMark(baseDoc, currentPicker.tokenStart, currentPicker.tokenEnd, date, endDate, activeDateFormat, time, endTime, activeTimeFormat)
      : replaceDateMark(baseDoc, currentPicker.mark, date, endDate, activeDateFormat, time, endTime, activeTimeFormat)
    const doc = reconcileReferences(result.doc, currentNodeList())
    const version = ++localVersion.current
    if (!isNote) {
      const el = contentFor(currentPicker.placementId)
      if (el) {
        syncPlainContentDom(el, doc.text, false)
        restoreCaret(currentPicker.placementId, result.caret, result.caret)
      }
    }
    setPendingField(sourceNode.id, isNote ? 'note' : 'text', doc, version)
    setPendingFocus({ placementId: currentPicker.placementId, start: result.caret, end: result.caret, target: cursorTarget })
    commit(
      isNote
        ? {
            op: 'editNote',
            nodeId: sourceNode.id,
            note: doc,
            placementId: currentPicker.placementId,
            beforeCursor,
          }
        : {
            op: 'editText',
            nodeId: sourceNode.id,
            text: doc,
            placementId: currentPicker.placementId,
            beforeCursor,
          },
      { placementId: currentPicker.placementId, start: result.caret, end: result.caret, target: cursorTarget },
      { restore: false },
    )
  }

  function removeDateTag(placementId: PlacementId, nodeId: NodeId, mark: Extract<Mark, { kind: 'date' }>, target: 'content' | 'note' = 'content') {
    const sourceNode = effectiveNodeById(nodeId)
    setDatePicker(null)
    if (!sourceNode) return
    const isNote = target === 'note'
    const baseDoc = isNote ? sourceNode.note : sourceNode.text
    const removed = removeDateMark(baseDoc, mark, activeDateFormat, activeTimeFormat)
    const doc = reconcileReferences(removed.doc, currentNodeList())
    const version = ++localVersion.current
    if (!isNote) {
      const el = contentFor(placementId)
      if (el) {
        syncPlainContentDom(el, doc.text, false)
        restoreCaret(placementId, removed.caret, removed.caret)
      }
    }
    setPendingField(sourceNode.id, isNote ? 'note' : 'text', doc, version)
    setPendingFocus({ placementId, start: removed.caret, end: removed.caret, target })
    commit(
      isNote
        ? {
            op: 'editNote',
            nodeId: sourceNode.id,
            note: doc,
            placementId,
            beforeCursor: { placementId, start: mark.start, end: mark.end, target: 'note' },
          }
        : {
            op: 'editText',
            nodeId: sourceNode.id,
            text: doc,
            placementId,
            beforeCursor: { placementId, start: mark.start, end: mark.end, target: 'content' },
          },
      { placementId, start: removed.caret, end: removed.caret, target },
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

  const MAX_UPLOAD_BYTES = 25 * 1024 * 1024

  async function uploadFilesToNode(
    nodeId: NodeId,
    files: File[],
    position: 'before' | 'inside' | 'after' = 'inside',
    placementId?: PlacementId,
  ) {
    if (!files.length) return
    const validFiles: File[] = []
    for (const file of files) {
      if (file.size > MAX_UPLOAD_BYTES) {
        setError(`"${file.name}" exceeds the 25 MB upload limit.`)
        continue
      }
      validFiles.push(file)
    }
    if (!validFiles.length) return
    let targetNodeId = nodeId
    if ((position === 'before' || position === 'after') && placementId) {
      const targetPlacement = derived.index.placements.get(placementId)
      if (targetPlacement?.parentPlacementId) {
        const parentId = targetPlacement.parentPlacementId
        const siblings = children(current.current, parentId)
        const idx = siblings.findIndex(s => s.id === placementId)
        const rank = position === 'before'
          ? rankBetween(idx > 0 ? siblings[idx - 1]?.rank : undefined, targetPlacement.rank)
          : rankBetween(targetPlacement.rank, idx >= 0 ? siblings[idx + 1]?.rank : undefined)
        const prevPlacementIds = new Set(current.current.placements.map(p => p.id))
        try {
          const result = await saveCommand(
            {
              op: 'createPlacement',
              parentPlacementId: parentId,
              rank,
              text: { text: validFiles[0].name, marks: [] },
            },
            { placementId, start: 0, end: 0, target: 'content' },
          )
          const nextWorkspace = applyCommandResult(current.current, result)
          current.current = nextWorkspace
          setWorkspace(nextWorkspace)
          const createdPlacement = nextWorkspace.placements.find(p => !prevPlacementIds.has(p.id) && p.nodeId)
          if (createdPlacement?.nodeId) {
            targetNodeId = createdPlacement.nodeId
          }
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : 'Unable to create bullet for dropped file')
          return
        }
      }
    }
    try {
      for (let i = 0; i < validFiles.length; i++) {
        const file = validFiles[i]
        setUploadProgress({ filename: file.name, index: i + 1, total: validFiles.length })
        try {
          const created = await uploadAttachment(targetNodeId, file)
          setAttachments(previous => [...previous, created])
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : 'Upload failed')
        }
      }
    } finally {
      setUploadProgress(null)
    }
  }

  async function handleResizeAttachment(attachmentId: string, width: number) {
    let previousItems: Attachment[] | null = null
    setAttachments(previous => {
      previousItems = previous
      return previous.map(item => item.id === attachmentId ? { ...item, displayWidth: width } : item)
    })
    try {
      const updated = await updateAttachmentWidth(attachmentId, width)
      setAttachments(previous => previous.map(item => item.id === attachmentId ? updated : item))
    } catch (caught) {
      if (previousItems) setAttachments(previousItems)
      setError(caught instanceof Error ? caught.message : 'Resize failed')
    }
  }

  async function handleDeleteAttachment(attachmentId: string) {
    let previousItems: Attachment[] | null = null
    setAttachments(previous => {
      previousItems = previous
      return previous.filter(item => item.id !== attachmentId)
    })
    setLightboxAttachment(previous => previous?.id === attachmentId ? null : previous)
    try {
      await deleteAttachment(attachmentId)
    } catch (caught) {
      if (previousItems) setAttachments(previousItems)
      setError(caught instanceof Error ? caught.message : 'Delete attachment failed')
    }
  }

  async function toggleStarPage() {
    if (currentPageStar) {
      const removed = currentPageStar
      setStarred(previous => previous.filter(item => item.id !== removed.id))
      try {
        await deleteStarred(removed.id)
      } catch (caught) {
        setStarred(previous => previous.some(item => item.id === removed.id) ? previous : [...previous, removed])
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

  function openStarredSearch(star: StarredItem) {
    const targetRoot = star.placementId ?? workspace.rootPlacementId
    if (targetRoot !== root) go(targetRoot)
    else if (window.innerWidth <= 760) setSidebarOpen(false)
    updateQuery(star.query)
  }

  async function commitRenameStar(starId: string, label: string) {
    setEditingStarId(null)
    const trimmed = label.trim()
    let previousItems: StarredItem[] | null = null
    setStarred(previous => {
      previousItems = previous
      return previous.map(item => item.id === starId ? { ...item, label: trimmed } : item)
    })
    try {
      const updated = await renameStarred(starId, trimmed)
      setStarred(previous => previous.map(item => item.id === starId ? updated : item))
    } catch (caught) {
      if (previousItems) setStarred(previousItems)
      setError(caught instanceof Error ? caught.message : 'Rename failed')
    }
  }

  async function removeStar(starId: string) {
    let previousItems: StarredItem[] | null = null
    setStarred(previous => {
      previousItems = previous
      return previous.filter(item => item.id !== starId)
    })
    try {
      await deleteStarred(starId)
    } catch (caught) {
      if (previousItems) setStarred(previousItems)
      setError(caught instanceof Error ? caught.message : 'Unstar failed')
    }
  }

  async function handleReorderStarred(sourceId: string, targetId: string, position: 'before' | 'after') {
    if (sourceId === targetId) return
    const prev = starred
    const fromIdx = prev.findIndex(item => item.id === sourceId)
    if (fromIdx < 0) return
    const next = prev.slice()
    const [moved] = next.splice(fromIdx, 1)
    const targetIdx = next.findIndex(item => item.id === targetId)
    if (targetIdx < 0) return
    const insertAt = position === 'before' ? targetIdx : targetIdx + 1
    next.splice(insertAt, 0, moved)
    setStarred(next)
    try {
      const saved = await reorderStarred(next.map(item => item.id))
      if (saved.length) setStarred(saved)
    } catch (caught) {
      setStarred(prev)
      setError(caught instanceof Error ? caught.message : 'Unable to reorder starred items')
    }
  }

  async function handleSaveShortcut(input: {
    existingId?: string
    code: string
    targetType: 'placement' | 'search'
    placementId: PlacementId | null
    query: string | null
    label: string
  }) {
    if (input.existingId) {
      const updated = await updateShortcut(input.existingId, {
        code: input.code,
        label: input.label,
        placementId: input.placementId,
        query: input.query,
      })
      setShortcuts(prev => prev.map(item => item.id === updated.id ? updated : item))
      showToast(`Shortcut "${updated.code}" updated`, 'success')
      return updated
    }
    const created = await createShortcut({
      code: input.code,
      targetType: input.targetType,
      placementId: input.placementId,
      query: input.query,
      label: input.label,
    })
    setShortcuts(prev => [...prev.filter(item => item.id !== created.id), created])
    showToast(`Shortcut "${created.code}" saved`, 'success')
    return created
  }

  async function handleDeleteShortcut(shortcutId: string) {
    await deleteShortcut(shortcutId)
    setShortcuts(prev => prev.filter(item => item.id !== shortcutId))
    showToast('Shortcut removed')
  }

  function handleOpenShortcut(shortcut: ShortcutItem) {
    if (shortcut.targetType === 'search') {
      const targetRoot = (shortcut.placementId ?? workspace.rootPlacementId) as PlacementId
      if (targetRoot !== root) go(targetRoot)
      else if (window.innerWidth <= 760) setSidebarOpen(false)
      updateQuery(shortcut.query ?? '')
      return
    }
    if (shortcut.placementId) {
      go(shortcut.placementId)
    }
  }

  function openSidebarInlineCreate(parentId: PlacementId) {
    if (parentId === workspace.rootPlacementId) {
      setSidebarHomeOpen(true)
      saveSidebarBool(SIDEBAR_HOME_OPEN_KEY, true)
    } else {
      setSidebarExpanded(previous => {
        if (previous.has(parentId)) return previous
        const next = new Set(previous).add(parentId)
        saveSidebarExpanded(next)
        return next
      })
    }
    setSidebarInlineCreateParent(parentId)
    setSidebarInlineCreateText('')
  }

  function commitSidebarInlineCreate(parentId: PlacementId, rawText: string) {
    const trimmed = rawText.trim()
    setSidebarInlineCreateParent(null)
    setSidebarInlineCreateText('')
    if (!trimmed) return
    const existing = children(current.current, parentId)
    const rank = rankBetween(existing.at(-1)?.rank, undefined)
    commit(
      {
        op: 'createPlacement',
        parentPlacementId: parentId,
        rank,
        text: { text: trimmed, marks: [] },
      },
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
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
      const commands: Command[] = [
        { op: 'createMirror', nodeId: target.id, parentPlacementId: parentId, rank },
        {
          op: 'deletePlacement',
          placementId: sourcePlacement.id,
          mode: 'location',
          beforeCursor: { placementId: sourcePlacement.id, start: 0, end: 0, target: 'content' },
        },
      ]
      commit(
        {
          op: 'batch',
          commands,
          beforeCursor: { placementId: sourcePlacement.id, start, end, target: 'content' },
        },
        { placementId: parentId, start: 0, end: 0, target: 'content' },
      )
      return
    }

    const nextDoc = reconcileReferences(applyTextEdit(sourceNode.text, cleaned, { start, end }), currentNodeList())
    const version = ++localVersion.current
    setPendingField(sourceNode.id, 'text', nextDoc, version)
    const firstChild = children(effectiveWorkspace, sourcePlacement.id)[0]
    const rank = rankBetween(undefined, firstChild?.rank)
    const commands: Command[] = [
      {
        op: 'editText',
        nodeId: sourceNode.id,
        text: nextDoc,
        placementId: sourcePlacement.id,
        beforeCursor: { placementId: sourcePlacement.id, start, end, target: 'content' },
      },
    ]
    if (sourcePlacement.collapsed) {
      commands.push({ op: 'setCollapsed', placementId: sourcePlacement.id, value: false })
    }
    commands.push({ op: 'createMirror', nodeId: target.id, parentPlacementId: sourcePlacement.id, rank })
    commit(
      {
        op: 'batch',
        commands,
        beforeCursor: { placementId: sourcePlacement.id, start, end, target: 'content' },
      },
      { placementId: sourcePlacement.id, start, end: start, target: 'content' },
    )
  }

  function executeSlashCommand(commandId: SlashCommandId) {
    if (!slashTrigger) return
    const trigger = slashTrigger
    const sourceNode = effectiveNodeById(trigger.nodeId)
    const sourceRow = displayRows.find(r => r.placement.id === trigger.placementId)
    setSlashTrigger(null)
    let cleanedLength = sourceNode?.text.text.length ?? 0
    let cleanedDoc: RichText | null = null
    let slashBeforeCursor: Cursor | undefined
    if (sourceNode) {
      const text = sourceNode.text.text
      const start = Math.max(0, Math.min(trigger.tokenStart, text.length))
      const end = Math.max(start, Math.min(trigger.tokenEnd, text.length))
      const cleaned = (text.slice(0, start) + text.slice(end)).replace(/\s+$/, '')
      cleanedLength = cleaned.length
      cleanedDoc = reconcileReferences(applyTextEdit(sourceNode.text, cleaned, { start, end }), currentNodeList())
      slashBeforeCursor = { placementId: trigger.placementId, start, end, target: 'content' }
      const version = ++localVersion.current
      setPendingField(sourceNode.id, 'text', cleanedDoc, version)
      // Drop superseded unstarted typing jobs for this node so slash commands persist immediately
      jobsRef.current = jobsRef.current.filter(
        queued => !queued.coalesceKey?.startsWith(`typing:${sourceNode.id}:text:`),
      )
    }

    const editCmd: Command | null = sourceNode && cleanedDoc
      ? {
          op: 'editText',
          nodeId: sourceNode.id,
          text: cleanedDoc,
          placementId: trigger.placementId,
          beforeCursor: slashBeforeCursor,
        }
      : null

    if (commandId === 'moveToday' && sourceRow) {
      movePlacementsToCalendarDate(
        [trigger.placementId],
        resolveCalendarQuickDate('today', new Date(), activeWeekStart),
        editCmd,
        slashBeforeCursor,
      )
      return
    }
    if (commandId === 'moveTomorrow' && sourceRow) {
      movePlacementsToCalendarDate(
        [trigger.placementId],
        resolveCalendarQuickDate('tomorrow', new Date(), activeWeekStart),
        editCmd,
        slashBeforeCursor,
      )
      return
    }
    if (commandId === 'moveNextWeek' && sourceRow) {
      movePlacementsToCalendarDate(
        [trigger.placementId],
        resolveCalendarQuickDate('next-week', new Date(), activeWeekStart),
        editCmd,
        slashBeforeCursor,
      )
      return
    }
    if (commandId === 'moveDate' && sourceRow) {
      setMoveToDateTarget({
        placementIds: [trigger.placementId],
        rect: { left: trigger.rect.left, bottom: trigger.rect.bottom },
        editCmd,
        beforeCursor: slashBeforeCursor,
      })
      return
    }
    if (commandId === 'duplicate' && sourceRow) {
      const commands: Command[] = [
        ...(editCmd ? [editCmd] : []),
        { op: 'duplicatePlacement', placementId: trigger.placementId },
      ]
      commit(
        commands.length > 1 ? { op: 'batch', commands, beforeCursor: slashBeforeCursor } : commands[0],
        { placementId: trigger.placementId, start: cleanedLength, end: cleanedLength, target: 'content' },
        { focusFirstCreated: true, refreshMeta: true },
      )
      return
    }
    if (commandId === 'template' && sourceNode && cleanedDoc) {
      setTemplatePicker({
        placementId: trigger.placementId,
        nodeId: trigger.nodeId,
        cleanedDoc,
        cleanedLength,
        editCmd,
        beforeCursor: slashBeforeCursor,
      })
      return
    }
    if (commandId === 'sort' && sourceRow) {
      const commands: Command[] = [
        ...(editCmd ? [editCmd] : []),
        { op: 'sortChildren', parentPlacementId: trigger.placementId, sortBy: 'az' },
      ]
      commit(
        commands.length > 1 ? { op: 'batch', commands, beforeCursor: slashBeforeCursor } : commands[0],
        { placementId: trigger.placementId, start: cleanedLength, end: cleanedLength, target: 'content' },
      )
      return
    }
    if (commandId === 'complete' && sourceNode) {
      const commands: Command[] = [...(editCmd ? [editCmd] : []), { op: 'toggleCompleted', nodeId: sourceNode.id }]
      commit(
        commands.length > 1 ? { op: 'batch', commands, beforeCursor: slashBeforeCursor } : commands[0],
        { placementId: trigger.placementId, start: cleanedLength, end: cleanedLength, target: 'content' },
      )
      return
    }
    if (commandId === 'board' && sourceNode) {
      const commands: Command[] = [
        ...(editCmd ? [editCmd] : []),
        { op: 'setLayoutMode', nodeId: sourceNode.id, layoutMode: sourceNode.layoutMode === 'board' ? 'list' : 'board' },
      ]
      commit(
        commands.length > 1 ? { op: 'batch', commands, beforeCursor: slashBeforeCursor } : commands[0],
        { placementId: trigger.placementId, start: cleanedLength, end: cleanedLength, target: 'content' },
      )
      return
    }
    const targetLayoutMode = SLASH_LAYOUT_MODES[commandId]
    if (targetLayoutMode && sourceNode) {
      const nextMode: LayoutMode = targetLayoutMode === 'list'
        ? 'list'
        : (sourceNode.layoutMode === targetLayoutMode ? 'list' : targetLayoutMode)
      if (
        nextMode === 'list'
        && (sourceNode.layoutMode === 'code' || sourceNode.layoutMode === 'quote')
        && sourceRow
        && (cleanedDoc?.text ?? sourceNode.text.text).includes('\n')
      ) {
        const docToSplit: RichText = sourceNode.layoutMode === 'code'
          ? { text: cleanedDoc?.text ?? sourceNode.text.text, marks: [] }
          : (cleanedDoc ?? sourceNode.text)
        const lineDocs = splitDocByNewlines(docToSplit)
        const firstDoc = lineDocs[0] ?? { text: '', marks: [] }
        const version = ++localVersion.current
        setPendingField(sourceNode.id, 'text', firstDoc, version)
        setPendingLayoutMode(sourceNode.id, 'list', version)
        const latest = effectiveWorkspace
        const parentId = sourceRow.placement.parentPlacementId ?? latest.rootPlacementId
        const siblings = children(latest, parentId)
        const index = siblings.findIndex(s => s.id === sourceRow.placement.id)
        const nextSiblingRank = index >= 0 ? siblings[index + 1]?.rank : undefined
        const commands: Command[] = [
          { op: 'editText', nodeId: sourceNode.id, text: firstDoc, placementId: trigger.placementId, beforeCursor: slashBeforeCursor },
          { op: 'setLayoutMode', nodeId: sourceNode.id, layoutMode: 'list' },
        ]
        let prevRank = sourceRow.placement.rank
        for (const lineDoc of lineDocs.slice(1)) {
          const rank = rankBetween(prevRank, nextSiblingRank)
          prevRank = rank
          commands.push({
            op: 'createPlacement',
            parentPlacementId: parentId,
            rank,
            text: lineDoc,
          })
        }
        setPendingFocus({ placementId: trigger.placementId, start: firstDoc.text.length, end: firstDoc.text.length, target: 'content' })
        commit(
          { op: 'batch', commands, beforeCursor: slashBeforeCursor },
          { placementId: trigger.placementId, start: firstDoc.text.length, end: firstDoc.text.length, target: 'content' },
          { focusSelection: { start: firstDoc.text.length, end: firstDoc.text.length } },
        )
        return
      }
      const version = ++localVersion.current
      setPendingLayoutMode(sourceNode.id, nextMode, version)
      setPendingFocus({ placementId: trigger.placementId, start: cleanedLength, end: cleanedLength, target: 'content' })
      const commands: Command[] = [
        ...(editCmd ? [editCmd] : []),
        { op: 'setLayoutMode', nodeId: sourceNode.id, layoutMode: nextMode },
      ]
      commit(
        commands.length > 1 ? { op: 'batch', commands, beforeCursor: slashBeforeCursor } : commands[0],
        { placementId: trigger.placementId, start: cleanedLength, end: cleanedLength, target: 'content' },
        { focusSelection: { start: cleanedLength, end: cleanedLength } },
      )
      return
    }
    if (commandId === 'codeBlock' && sourceRow && sourceNode) {
      const nextMode: LayoutMode = sourceNode.layoutMode === 'code' ? 'list' : 'code'
      const strippedText = cleanedDoc?.text ?? sourceNode.text.text
      if (nextMode === 'list' && strippedText.includes('\n')) {
        const lines = strippedText.split('\n')
        const firstDoc: RichText = { text: lines[0], marks: [] }
        const version = ++localVersion.current
        setPendingField(sourceNode.id, 'text', firstDoc, version)
        setPendingLayoutMode(sourceNode.id, 'list', version)
        const latest = effectiveWorkspace
        const parentId = sourceRow.placement.parentPlacementId ?? latest.rootPlacementId
        const siblings = children(latest, parentId)
        const index = siblings.findIndex(s => s.id === sourceRow.placement.id)
        const nextSiblingRank = index >= 0 ? siblings[index + 1]?.rank : undefined
        const commands: Command[] = [
          { op: 'editText', nodeId: sourceNode.id, text: firstDoc, placementId: trigger.placementId, beforeCursor: slashBeforeCursor },
          { op: 'setLayoutMode', nodeId: sourceNode.id, layoutMode: 'list' },
        ]
        let prevRank = sourceRow.placement.rank
        for (const lineText of lines.slice(1)) {
          const rank = rankBetween(prevRank, nextSiblingRank)
          prevRank = rank
          commands.push({
            op: 'createPlacement',
            parentPlacementId: parentId,
            rank,
            text: { text: lineText, marks: [] },
          })
        }
        setPendingFocus({ placementId: trigger.placementId, start: firstDoc.text.length, end: firstDoc.text.length, target: 'content' })
        commit(
          { op: 'batch', commands, beforeCursor: slashBeforeCursor },
          { placementId: trigger.placementId, start: firstDoc.text.length, end: firstDoc.text.length, target: 'content' },
          { focusSelection: { start: firstDoc.text.length, end: firstDoc.text.length } },
        )
        return
      }
      const strippedDoc: RichText = { text: strippedText, marks: [] }
      const version = ++localVersion.current
      setPendingField(sourceNode.id, 'text', strippedDoc, version)
      setPendingLayoutMode(sourceNode.id, nextMode, version)
      setPendingFocus({ placementId: trigger.placementId, start: strippedDoc.text.length, end: strippedDoc.text.length, target: 'content' })
      commit(
        {
          op: 'batch',
          commands: [
            { op: 'editText', nodeId: sourceNode.id, text: strippedDoc, placementId: trigger.placementId, beforeCursor: slashBeforeCursor },
            { op: 'setLayoutMode', nodeId: sourceNode.id, layoutMode: nextMode },
          ],
          beforeCursor: slashBeforeCursor,
        },
        { placementId: trigger.placementId, start: strippedDoc.text.length, end: strippedDoc.text.length, target: 'content' },
      )
      return
    }
    if (commandId === 'delete' && sourceRow) {
      const index = displayRows.findIndex(item => item.placement.id === sourceRow.placement.id)
      const previous = index > 0 ? displayRows[index - 1] : undefined
      const caret: Cursor = previous
        ? { placementId: previous.placement.id, start: previous.node.text.text.length, end: previous.node.text.text.length, target: 'content' }
        : { placementId: null, start: 0, end: 0, target: 'content' }
      commit(
        {
          op: 'deletePlacement',
          placementId: sourceRow.placement.id,
          mode: 'location',
          beforeCursor: slashBeforeCursor ?? { placementId: sourceRow.placement.id, start: 0, end: 0, target: 'content' },
        },
        caret,
      )
      return
    }

    if (commandId === 'link' && sourceNode) {
      const text = sourceNode.text.text
      const start = Math.max(0, Math.min(trigger.tokenStart, text.length))
      const end = Math.max(start, Math.min(trigger.tokenEnd, text.length))
      const withBrackets = text.slice(0, start) + '[[]]' + text.slice(end)
      const bracketDoc = reconcileWithCurrent(applyTextEdit(sourceNode.text, withBrackets, { start, end }))
      const version = ++localVersion.current
      setPendingField(sourceNode.id, 'text', bracketDoc, version)
      const el = contentFor(trigger.placementId)
      if (el) {
        syncPlainContentDom(el, withBrackets, false)
        restoreCaret(trigger.placementId, start + 2, start + 2)
      }
      setPendingFocus({ placementId: trigger.placementId, start: start + 2, end: start + 2, target: 'content' })
      commit(
        {
          op: 'editText',
          nodeId: sourceNode.id,
          text: bracketDoc,
          placementId: trigger.placementId,
          beforeCursor: slashBeforeCursor,
        },
        { placementId: trigger.placementId, start: start + 2, end: start + 2, target: 'content' },
        { focusSelection: { start: start + 2, end: start + 2 } },
      )
      setPicker({
        placementId: trigger.placementId,
        nodeId: trigger.nodeId,
        tokenStart: start,
        tokenEnd: start + 4,
        query: '',
        rect: trigger.rect,
        active: 0,
      })
      return
    }
    if (editCmd) {
      commit(
        editCmd,
        { placementId: trigger.placementId, start: cleanedLength, end: cleanedLength, target: 'content' },
        { restore: false },
      )
    }
    if (commandId === 'upload') {
      requestUploadForNode(trigger.nodeId)
    } else if (commandId === 'shortcut') {
      const existing = shortcuts.find(sc => sc.targetType === 'placement' && sc.placementId === trigger.placementId)
      setShortcutPrompt({
        title: cleanedDoc?.text.trim() || sourceNode?.text.text.trim() || 'Untitled',
        targetType: 'placement',
        placementId: trigger.placementId,
        query: null,
        label: cleanedDoc?.text.trim() || sourceNode?.text.text.trim() || 'Untitled',
        existingId: existing?.id,
        initialCode: existing?.code ?? '',
      })
    } else if (commandId === 'date' && sourceNode) {
      fetchFoundDates().then(setFoundDates).catch(() => {})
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
    } else if (commandId === 'tags') {
      openTagManager()
    }
  }

  async function resolveAndUpgradeLinkTitle(placementId: PlacementId, nodeId: NodeId, href: string) {
    const title = await fetchLinkTitle(href)
    if (!title || title === href) return
    const latestNode = effectiveNodesRef.current.get(nodeId)
      ?? current.current.nodes.find(candidate => candidate.id === nodeId)
    if (!latestNode || latestNode.layoutMode === 'code') return
    const latestText = pendingRef.current[nodeId]?.text?.doc ?? latestNode.text
    const upgraded = replaceLinkLabel(latestText, href, href, title)
    if (!upgraded) return
    const el = contentFor(placementId)
    const isFocusedHere = Boolean(el && document.activeElement === el)
    const adjustPos = (pos: number) => {
      const delta = upgraded.newEnd - upgraded.oldEnd
      if (pos >= upgraded.oldEnd) return pos + delta
      if (pos > upgraded.oldStart) return Math.min(pos, upgraded.newEnd)
      return pos
    }
    const sel = isFocusedHere ? selectionOffset() : { start: upgraded.newEnd, end: upgraded.newEnd }
    const nextStart = isFocusedHere ? adjustPos(sel.start) : upgraded.newEnd
    const nextEnd = isFocusedHere ? adjustPos(sel.end) : upgraded.newEnd
    if (el) {
      syncPlainContentDom(el, upgraded.doc.text, false)
      if (isFocusedHere) restoreCaret(placementId, nextStart, nextEnd)
    }
    const version = ++localVersion.current
    setPendingField(nodeId, 'text', upgraded.doc, version)
    if (isFocusedHere) {
      setPendingFocus({ placementId, start: nextStart, end: nextEnd, target: 'content' })
    }
    commit(
      {
        op: 'editText',
        nodeId,
        text: upgraded.doc,
        placementId,
        beforeCursor: { placementId, start: upgraded.oldStart, end: upgraded.oldEnd, target: 'content' },
      },
      { placementId, start: nextStart, end: nextEnd, target: 'content' },
      isFocusedHere ? { focusSelection: { start: nextStart, end: nextEnd } } : { restore: false },
    )
  }

  function resolveCopiedMirrorNodeId(clipboard: DataTransfer): NodeId | null {
    const custom = clipboard.getData('application/x-onelist-mirror').trim()
    if (custom && effectiveNodesRef.current.has(custom as NodeId)) return custom as NodeId
    const plain = clipboard.getData('text/plain').trim()
    if (plain.startsWith(MIRROR_CLIPBOARD_PREFIX)) {
      const id = plain.slice(MIRROR_CLIPBOARD_PREFIX.length).trim() as NodeId
      if (id && effectiveNodesRef.current.has(id)) return id
    }
    const mem = copiedMirrorRef.current
    if (mem && plain === mem.marker && effectiveNodesRef.current.has(mem.nodeId)) {
      return mem.nodeId
    }
    try {
      const raw = window.sessionStorage.getItem(MIRROR_SESSION_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as { nodeId?: string; marker?: string }
        if (parsed.nodeId && parsed.marker && plain === parsed.marker && effectiveNodesRef.current.has(parsed.nodeId as NodeId)) {
          return parsed.nodeId as NodeId
        }
      }
    } catch { /* ignore */ }
    return null
  }

  function handlePasteClipboard(
    placementId: PlacementId,
    node: Node,
    clipboard: DataTransfer,
    selection: { start: number; end: number },
  ): boolean {
    const mirrorNodeId = resolveCopiedMirrorNodeId(clipboard)
    if (!mirrorNodeId) return false
    const latest = effectiveWorkspace
    const placement = latest.placements.find(p => p.id === placementId)
    if (!placement) return false
    const parentId = placement.parentPlacementId ?? latest.rootPlacementId
    const parentPlacement = latest.placements.find(p => p.id === parentId)
    const forbidden = nodeDescendants(mirrorNodeId)
    if (parentPlacement?.nodeId && forbidden.has(parentPlacement.nodeId)) {
      setError('Cannot paste a mirror inside itself or one of its descendants.')
      return true
    }
    const siblings = children(latest, parentId)
    const index = siblings.findIndex(s => s.id === placementId)
    const rank = rankBetween(placement.rank, siblings[index + 1]?.rank)
    const effective = effectiveNodeById(node.id) ?? node
    const hasOwnChildren = children(latest, placementId).length > 0

    typing.current.boundary()
    setPicker(null)
    setMirrorTrigger(null)
    setSlashTrigger(null)
    setEditorSuggestions(null)

    if (!effective.text.text.trim() && !hasOwnChildren) {
      commit(
        {
          op: 'batch',
          commands: [
            { op: 'createMirror', nodeId: mirrorNodeId, parentPlacementId: parentId, rank },
            {
              op: 'deletePlacement',
              placementId,
              mode: 'location',
              beforeCursor: { placementId, start: 0, end: 0, target: 'content' },
            },
          ],
          beforeCursor: { placementId, start: 0, end: 0, target: 'content' },
        },
        { placementId: parentId, start: 0, end: 0, target: 'content' },
        { focusFirstCreated: true },
      )
      return true
    }

    commit(
      { op: 'createMirror', nodeId: mirrorNodeId, parentPlacementId: parentId, rank },
      { placementId, start: selection.start, end: selection.end, target: 'content' },
      { focusFirstCreated: true },
    )
    return true
  }

  function handlePasteStructured(placementId: PlacementId, node: Node, items: ParsedPasteItem[]) {
    if (!items.length) return
    const latest = effectiveWorkspace
    const placement = latest.placements.find(p => p.id === placementId)
    if (!placement) return
    const effective = effectiveNodeById(node.id) ?? node
    if (effective.layoutMode === 'code') return
    const replaceCurrent = effective.text.text.trim() === ''

    typing.current.boundary()
    setPicker(null)
    setMirrorTrigger(null)
    setSlashTrigger(null)
    setDateSuggest(null)
    setEditorSuggestions(null)

    if (items.length === 1) {
      const only = items[0]
      if (!replaceCurrent && only.layoutMode === 'list' && !only.completed) {
        const sel = selectionOffset()
        const from = Math.max(0, Math.min(sel.start, effective.text.text.length))
        const to = Math.max(from, Math.min(sel.end, effective.text.text.length))
        const [beforeDoc, rest] = splitRichText(effective.text, from)
        const [, afterDoc] = splitRichText(rest, to - from)
        const merged = reconcileWithCurrent(mergeRichText(mergeRichText(beforeDoc, only.text), afterDoc))
        const nextCaret = from + only.text.text.length
        const el = contentFor(placementId)
        if (el) {
          syncPlainContentDom(el, merged.text, false)
          restoreCaret(placementId, nextCaret, nextCaret)
        }
        const version = ++localVersion.current
        setPendingField(node.id, 'text', merged, version)
        setPendingFocus({ placementId, start: nextCaret, end: nextCaret, target: 'content' })
        commit(
          {
            op: 'editText',
            nodeId: node.id,
            text: merged,
            placementId,
            beforeCursor: { placementId, start: from, end: to, target: 'content' },
          },
          { placementId, start: nextCaret, end: nextCaret, target: 'content' },
          { focusSelection: { start: nextCaret, end: nextCaret } },
        )
        return
      }
      if (replaceCurrent) {
        const firstDoc = reconcileWithCurrent(only.text)
        const version = ++localVersion.current
        const el = contentFor(placementId)
        if (el) {
          syncPlainContentDom(el, firstDoc.text, only.layoutMode === 'code' || only.layoutMode === 'quote')
          restoreCaret(placementId, firstDoc.text.length, firstDoc.text.length)
        }
        setPendingField(node.id, 'text', firstDoc, version)
        if (only.layoutMode !== effective.layoutMode) setPendingLayoutMode(node.id, only.layoutMode, version)
        const commands: Command[] = [
          {
            op: 'editText',
            nodeId: node.id,
            text: firstDoc,
            placementId,
            beforeCursor: { placementId, start: 0, end: 0, target: 'content' },
          },
        ]
        if (only.layoutMode !== effective.layoutMode) {
          commands.push({ op: 'setLayoutMode', nodeId: node.id, layoutMode: only.layoutMode, ...(only.codeLanguage ? { codeLanguage: only.codeLanguage } : {}) })
        } else if (only.codeLanguage) {
          commands.push({ op: 'setCodeLanguage', nodeId: node.id, codeLanguage: only.codeLanguage })
        }
        if (Boolean(only.completed) !== Boolean(effective.completedAt)) {
          commands.push({ op: 'toggleCompleted', nodeId: node.id })
        }
        setPendingFocus({ placementId, start: firstDoc.text.length, end: firstDoc.text.length, target: 'content' })
        commit(
          commands.length > 1
            ? { op: 'batch', commands, beforeCursor: { placementId, start: 0, end: 0, target: 'content' } }
            : commands[0],
          { placementId, start: firstDoc.text.length, end: firstDoc.text.length, target: 'content' },
          { focusSelection: { start: firstDoc.text.length, end: firstDoc.text.length } },
        )
        return
      }
    }

    const parentId = placement.parentPlacementId ?? latest.rootPlacementId
    const siblings = children(latest, parentId)
    const index = siblings.findIndex(s => s.id === placementId)
    const nextSiblingRank = index >= 0 ? siblings[index + 1]?.rank : undefined
    const minIndent = Math.min(...items.map(item => item.indent))
    const commands: Command[] = []
    let topPrevRank = placement.rank
    let lastCreatedPlacementId: PlacementId = placementId
    let lastCreatedTextLen = 0
    const stack: Array<{ indent: number; placementId: PlacementId; lastChildRank?: string }> = []
    let startIndex = 0
    let expandedCurrent = false

    if (replaceCurrent) {
      const first = items[0]
      const firstDoc = reconcileWithCurrent(first.text)
      const version = ++localVersion.current
      setPendingField(node.id, 'text', firstDoc, version)
      if (first.layoutMode !== effective.layoutMode) setPendingLayoutMode(node.id, first.layoutMode, version)
      commands.push({ op: 'editText', nodeId: node.id, text: firstDoc, placementId })
      if (first.layoutMode !== effective.layoutMode) {
        commands.push({ op: 'setLayoutMode', nodeId: node.id, layoutMode: first.layoutMode, ...(first.codeLanguage ? { codeLanguage: first.codeLanguage } : {}) })
      } else if (first.codeLanguage) {
        commands.push({ op: 'setCodeLanguage', nodeId: node.id, codeLanguage: first.codeLanguage })
      }
      if (Boolean(first.completed) !== Boolean(effective.completedAt)) {
        commands.push({ op: 'toggleCompleted', nodeId: node.id })
      }
      const existingLastChildRank = children(latest, placementId).at(-1)?.rank
      stack.push({ indent: first.indent - minIndent, placementId, lastChildRank: existingLastChildRank })
      lastCreatedPlacementId = placementId
      lastCreatedTextLen = firstDoc.text.length
      startIndex = 1
    } else {
      stack.push({ indent: -1, placementId, lastChildRank: children(latest, placementId).at(-1)?.rank })
    }

    for (let i = startIndex; i < items.length; i++) {
      const item = items[i]
      const relIndent = item.indent - minIndent
      while (stack.length > 0 && stack[stack.length - 1].indent >= relIndent) {
        stack.pop()
      }
      let targetParentId: PlacementId
      let rank: string
      if (stack.length === 0 || (stack.length === 1 && stack[0].indent < 0 && relIndent === 0)) {
        targetParentId = parentId
        rank = rankBetween(topPrevRank, nextSiblingRank)
        topPrevRank = rank
      } else {
        const parentEntry = stack[stack.length - 1]
        targetParentId = parentEntry.placementId
        if (targetParentId === placementId && placement.collapsed && !expandedCurrent) {
          expandedCurrent = true
          commands.push({ op: 'setCollapsed', placementId, value: false })
        }
        rank = rankBetween(parentEntry.lastChildRank, undefined)
        parentEntry.lastChildRank = rank
      }
      const newNodeId = shortId() as NodeId
      const newPlacementId = shortId() as PlacementId
      const itemDoc = reconcileWithCurrent(item.text)
      commands.push({
        op: 'createPlacement',
        parentPlacementId: targetParentId,
        rank,
        text: itemDoc,
        ...(item.codeLanguage ? { codeLanguage: item.codeLanguage } : {}),
        newNodeId,
        newPlacementId,
      })
      if (item.layoutMode && item.layoutMode !== 'list') {
        commands.push({ op: 'setLayoutMode', nodeId: newNodeId, layoutMode: item.layoutMode })
      }
      if (item.completed) {
        commands.push({ op: 'toggleCompleted', nodeId: newNodeId })
      }
      stack.push({ indent: relIndent, placementId: newPlacementId })
      lastCreatedPlacementId = newPlacementId
      lastCreatedTextLen = itemDoc.text.length
    }

    if (!commands.length) return
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: lastCreatedPlacementId, start: lastCreatedTextLen, end: lastCreatedTextLen, target: 'content' },
    )
  }

  function handlePasteText(
    placementId: PlacementId,
    node: Node,
    rawText: string,
    selection: { start: number; end: number },
  ): boolean {
    const sourceNode = effectiveNodeById(node.id) ?? node
    if (sourceNode.layoutMode === 'code') return false
    const from = Math.max(0, Math.min(selection.start, sourceNode.text.text.length))
    const to = Math.max(from, Math.min(selection.end, sourceNode.text.text.length))
    const resolved = parseInternalLinkTarget(rawText.trim(), placementsByIdRef.current, window.location.origin)
    if (resolved) {
      const targetNode = effectiveNodeById(resolved.nodeId)
      typing.current.boundary()
      setPicker(null)
      setMirrorTrigger(null)
      setSlashTrigger(null)
      setEditorSuggestions(null)
      if (to > from) {
        const doc = applyInternalLink(sourceNode.text, from, to, resolved.nodeId)
        const version = ++localVersion.current
        setPendingField(sourceNode.id, 'text', doc, version)
        restoreCaret(placementId, from, to)
        setPendingFocus({ placementId, start: from, end: to, target: 'content' })
        commit(
          {
            op: 'editText',
            nodeId: sourceNode.id,
            text: doc,
            placementId,
            beforeCursor: { placementId, start: from, end: to, target: 'content' },
          },
          { placementId, start: from, end: to, target: 'content' },
          { target: 'content', focusSelection: { start: from, end: to }, preserveSelection: true },
        )
        return true
      }
      const inserted = insertReference(sourceNode.text, from, to, resolved.nodeId, targetNode?.text.text || 'Untitled')
      const doc = reconcileWithCurrent(inserted.doc)
      const el = contentFor(placementId)
      if (el) {
        syncPlainContentDom(el, doc.text, false)
        restoreCaret(placementId, inserted.caret, inserted.caret)
      }
      const version = ++localVersion.current
      setPendingField(sourceNode.id, 'text', doc, version)
      setPendingFocus({ placementId, start: inserted.caret, end: inserted.caret, target: 'content' })
      commit(
        {
          op: 'editText',
          nodeId: sourceNode.id,
          text: doc,
          placementId,
          beforeCursor: { placementId, start: from, end: to, target: 'content' },
        },
        { placementId, start: inserted.caret, end: inserted.caret, target: 'content' },
        { focusSelection: { start: inserted.caret, end: inserted.caret } },
      )
      return true
    }

    const externalUrl = parseExternalUrl(rawText)
    if (externalUrl) {
      typing.current.boundary()
      setPicker(null)
      setMirrorTrigger(null)
      setSlashTrigger(null)
      setEditorSuggestions(null)
      if (to > from) {
        const doc = applyLink(sourceNode.text, from, to, externalUrl)
        if (!doc) return false
        const version = ++localVersion.current
        setPendingField(sourceNode.id, 'text', doc, version)
        restoreCaret(placementId, from, to)
        setPendingFocus({ placementId, start: from, end: to, target: 'content' })
        commit(
          {
            op: 'editText',
            nodeId: sourceNode.id,
            text: doc,
            placementId,
            beforeCursor: { placementId, start: from, end: to, target: 'content' },
          },
          { placementId, start: from, end: to, target: 'content' },
          { target: 'content', focusSelection: { start: from, end: to }, preserveSelection: true },
        )
        return true
      }
      const inserted = insertExternalLink(sourceNode.text, from, to, externalUrl)
      const doc = reconcileWithCurrent(inserted.doc)
      const el = contentFor(placementId)
      if (el) {
        syncPlainContentDom(el, doc.text, false)
        restoreCaret(placementId, inserted.caret, inserted.caret)
      }
      const version = ++localVersion.current
      setPendingField(sourceNode.id, 'text', doc, version)
      setPendingFocus({ placementId, start: inserted.caret, end: inserted.caret, target: 'content' })
      commit(
        {
          op: 'editText',
          nodeId: sourceNode.id,
          text: doc,
          placementId,
          beforeCursor: { placementId, start: from, end: to, target: 'content' },
        },
        { placementId, start: inserted.caret, end: inserted.caret, target: 'content' },
        { focusSelection: { start: inserted.caret, end: inserted.caret } },
      )
      void resolveAndUpgradeLinkTitle(placementId, sourceNode.id, externalUrl)
      return true
    }

    if (/https?:\/\//i.test(rawText)) {
      const newText = sourceNode.text.text.slice(0, from) + rawText + sourceNode.text.text.slice(to)
      const base = reconcileWithCurrent(applyTextEdit(sourceNode.text, newText, { start: from, end: to }))
      const { doc, added } = reconcileExternalLinks(base, placementsByIdRef.current, window.location.origin, {
        rangeStart: from,
        rangeEnd: from + rawText.length,
      })
      if (added.length > 0) {
        typing.current.boundary()
        setPicker(null)
        setMirrorTrigger(null)
        setSlashTrigger(null)
        setEditorSuggestions(null)
        const nextCaret = from + rawText.length
        const el = contentFor(placementId)
        if (el) {
          syncPlainContentDom(el, doc.text, false)
          restoreCaret(placementId, nextCaret, nextCaret)
        }
        const version = ++localVersion.current
        setPendingField(sourceNode.id, 'text', doc, version)
        setPendingFocus({ placementId, start: nextCaret, end: nextCaret, target: 'content' })
        commit(
          {
            op: 'editText',
            nodeId: sourceNode.id,
            text: doc,
            placementId,
            beforeCursor: { placementId, start: from, end: to, target: 'content' },
          },
          { placementId, start: nextCaret, end: nextCaret, target: 'content' },
          { focusSelection: { start: nextCaret, end: nextCaret } },
        )
        const seenHrefs = new Set<string>()
        for (const item of added) {
          if (seenHrefs.has(item.href)) continue
          seenHrefs.add(item.href)
          void resolveAndUpgradeLinkTitle(placementId, sourceNode.id, item.href)
        }
        return true
      }
    }
    return false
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
    const allNodes = currentNodeList()
    const makeDoc = (rawText: string) => reconcileReferences({ text: rawText, marks: [] }, allNodes)

    typing.current.boundary()
    setPicker(null)
    setMirrorTrigger(null)
    setSlashTrigger(null)
    setEditorSuggestions(null)

    const isFlat = lines.every(item => item.indent === 0)
    if (isFlat) {
      const commands: Command[] = []
      let topPrevRank = placement.rank
      let startIndex = 0
      if (replaceCurrent) {
        commands.push({ op: 'editText', nodeId: node.id, text: makeDoc(lines[0].text), placementId })
        startIndex = 1
      }
      for (let i = startIndex; i < lines.length; i++) {
        const rank = rankBetween(topPrevRank, nextSiblingRank)
        topPrevRank = rank
        commands.push({
          op: 'createPlacement',
          parentPlacementId: parentId,
          rank,
          text: makeDoc(lines[i].text),
        })
      }
      commit(
        { op: 'batch', commands, beforeCursor: { placementId, start: 0, end: 0, target: 'content' } },
        { placementId, start: lines[0].text.length, end: lines[0].text.length, target: 'content' },
      )
      return
    }

    const focusVersion = ++focusVersionRef.current
    enqueue(
      async () => {
        let ws = current.current
        let lastResult: CommandResult | null = null
        let topPrevRank = placement.rank
        const stack: Array<{ indent: number; placementId: PlacementId; lastChildRank?: string }> = []

        let startIndex = 0
        if (replaceCurrent) {
          const firstDoc = makeDoc(lines[0].text)
          lastResult = await saveCommand(
            { op: 'editText', nodeId: node.id, text: firstDoc, placementId },
            { placementId, start: lines[0].text.length, end: lines[0].text.length, target: 'content' },
          )
          ws = applyCommandResult(ws, lastResult)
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
              text: makeDoc(item.text),
            },
            { placementId: targetParentId, start: 0, end: 0, target: 'content' },
          )
          ws = applyCommandResult(ws, created)
          lastResult = created
          const createdId = created.cursor.placementId
          if (createdId) {
            stack.push({ indent: item.indent, placementId: createdId })
          }
        }
        return { snapshot: ws, cursor: lastResult!.cursor }
      },
      { upTo: localVersion.current, focusVersion, restore: true, target: 'content' },
    )
  }

  function dropResolvedMove(placementId: PlacementId, move: ResolvedMove, selection: DragSelection) {
    if (move.mirror) {
      const sourcePlacement = current.current.placements.find(p => p.id === placementId)
      if (!sourcePlacement?.nodeId) return
      const targetParent = current.current.placements.find(candidate => candidate.id === move.parentPlacementId)
      const cursor: Cursor = { placementId, start: selection.start, end: selection.end, target: 'content' }
      if (targetParent?.collapsed) {
        commit(
          {
            op: 'batch',
            commands: [
              { op: 'setCollapsed', placementId: move.parentPlacementId, value: false },
              { op: 'createMirror', nodeId: sourcePlacement.nodeId, parentPlacementId: move.parentPlacementId, rank: move.rank },
            ],
            beforeCursor: cursor,
          },
          cursor,
        )
        return
      }
      commit(
        { op: 'createMirror', nodeId: sourcePlacement.nodeId, parentPlacementId: move.parentPlacementId, rank: move.rank },
        cursor,
      )
      return
    }
    movePlacement(placementId, move.parentPlacementId, move.rank, selection)
  }

  function hoverExpandCollapsed(targetId: PlacementId) {
    const targetPlacement = current.current.placements.find(p => p.id === targetId)
    if (targetPlacement?.collapsed) {
      commit(
        { op: 'setCollapsed', placementId: targetId, value: false },
        { placementId: null, start: 0, end: 0 },
        { restore: false },
      )
    }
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
      onHoverCollapsed: targetId => actionsRef.current?.hoverExpandCollapsed(targetId),
      getMove: target => resolveDrop(current.current, placementId, target),
      onDrop: (move, selection) => {
        actionsRef.current?.dropResolvedMove(placementId, move, selection)
      },
      onEnd: () => {
        setTimeout(() => {
          if (suppressBulletClickRef.current === placementId) suppressBulletClickRef.current = null
        }, 0)
      },
    })
  }

  function moveRowToDestination(row: Row, destinationId: PlacementId, position: 'top' | 'bottom' = 'bottom') {
    const existing = children(current.current, destinationId).filter(c => c.id !== row.placement.id)
    const rank = position === 'top'
      ? rankBetween(undefined, existing[0]?.rank)
      : rankBetween(existing.at(-1)?.rank, undefined)
    setMovePicker(null)
    movePlacement(row.placement.id, destinationId, rank, { start: 0, end: 0 })
  }

  function duplicateRow(row: Row) {
    setMirrorMenuFor(null)
    commit(
      { op: 'duplicatePlacement', placementId: row.placement.id },
      { placementId: row.placement.id, start: 0, end: 0, target: 'content' },
      { refreshMeta: true },
    )
  }

  function batchDuplicateSelected() {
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
    const commands: Command[] = []
    for (const [parentId, group] of byParent.entries()) {
      const siblings = children(latest, parentId)
      const selectedSet = new Set(group.map(r => r.placement.id))
      const ordered = siblings.filter(s => selectedSet.has(s.id))
      if (!ordered.length) continue
      const last = ordered[ordered.length - 1]
      const lastIdx = siblings.findIndex(s => s.id === last.id)
      const nextSiblingRank = lastIdx >= 0 ? siblings[lastIdx + 1]?.rank : undefined
      let prevRank: string | undefined = last.rank
      for (const item of ordered) {
        const rank = rankBetween(prevRank, nextSiblingRank)
        prevRank = rank
        commands.push({ op: 'duplicatePlacement', placementId: item.id, parentPlacementId: parentId, rank })
      }
    }
    if (!commands.length) return
    clearSelection()
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: rows[0].placement.id, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: rows[0].placement.id, start: 0, end: 0, target: 'content' },
      { focusFirstCreated: true, refreshMeta: true },
    )
  }

  function batchMirrorSelected() {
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
    const commands: Command[] = []
    for (const [parentId, group] of byParent.entries()) {
      const siblings = children(latest, parentId)
      const selectedSet = new Set(group.map(r => r.placement.id))
      const ordered = siblings.filter(s => selectedSet.has(s.id))
      if (!ordered.length) continue
      const last = ordered[ordered.length - 1]
      const lastIdx = siblings.findIndex(s => s.id === last.id)
      const nextSiblingRank = lastIdx >= 0 ? siblings[lastIdx + 1]?.rank : undefined
      let prevRank: string | undefined = last.rank
      for (const item of ordered) {
        if (!item.nodeId) continue
        const rank = rankBetween(prevRank, nextSiblingRank)
        prevRank = rank
        commands.push({ op: 'createMirror', nodeId: item.nodeId, parentPlacementId: parentId, rank })
      }
    }
    if (!commands.length) return
    clearSelection()
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: rows[0].placement.id, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: rows[0].placement.id, start: 0, end: 0, target: 'content' },
      { focusFirstCreated: true, refreshMeta: true },
    )
    showToast(`Mirrored ${commands.length} ${commands.length === 1 ? 'item' : 'items'}`, 'success')
  }

  function openTagManager() {
    setMoreMenuOpen(false)
    setTagManagerOpen(true)
    fetchTags().then(setTagIndex).catch(() => {})
  }

  async function handleRenameTag(fromTag: string, toTag: string) {
    commit(
      { op: 'renameTag', fromTag, toTag },
      { placementId: null, start: 0, end: 0 },
      { restore: false, refreshMeta: true },
    )
    showToast(`Renamed ${fromTag} → ${toTag}`, 'success')
  }

  function navigateDeepLink(targetId: PlacementId) {
    if (derived.index.placements.has(targetId) || targetId === workspace.rootPlacementId) {
      const hadQuery = Boolean(query.trim())
      if (hadQuery) updateQuery('')
      go(targetId, { clearQuery: hadQuery })
      return
    }
    const byNode = placementByNode.get(targetId as unknown as NodeId)
    if (byNode) {
      const hadQuery = Boolean(query.trim())
      if (hadQuery) updateQuery('')
      go(byNode, { clearQuery: hadQuery })
      return
    }
    showToast('Target node not found')
  }

  function collectCollapsiblePlacements(startIds: PlacementId[], includeSelf: boolean): Placement[] {
    const byId = derived.index.placements
    const childrenByParent = derived.index.childrenByParent
    const result: Placement[] = []
    const visited = new Set<PlacementId>()
    const walk = (id: PlacementId, include: boolean) => {
      if (visited.has(id)) return
      visited.add(id)
      const kids = childrenByParent.get(id) ?? []
      if (include && kids.length > 0) {
        const p = byId.get(id)
        if (p) result.push(p)
      }
      for (const child of kids) {
        walk(child.id, true)
      }
    }
    for (const id of startIds) walk(id, includeSelf)
    return result
  }

  function expandCollapseAll(row: Row) {
    setMirrorMenuFor(null)
    const targets = collectCollapsiblePlacements([row.placement.id], true)
    if (!targets.length) return
    const recentToggle = lastToggleRef.current
    const rowEffectiveCollapsed = recentToggle
      && recentToggle.placementId === row.placement.id
      && (Date.now() - recentToggle.at) < 500
      ? recentToggle.prevCollapsed
      : row.placement.collapsed
    lastToggleRef.current = null
    const shouldExpand = targets.some(p => (p.id === row.placement.id ? rowEffectiveCollapsed : p.collapsed))
    const commands: Command[] = targets.map(p => ({
      op: 'setCollapsed',
      placementId: p.id,
      value: !shouldExpand,
    }))
    if (!commands.length) return
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: row.placement.id, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: row.placement.id, start: 0, end: 0, target: 'content' },
      { restore: false },
    )
  }

  function setCollapsedUnderRoot(collapse: boolean) {
    setMoreMenuOpen(false)
    const targets = collectCollapsiblePlacements([root], false)
    const commands: Command[] = targets
      .filter(p => p.collapsed !== collapse)
      .map(p => ({ op: 'setCollapsed', placementId: p.id, value: collapse }))
    if (!commands.length) return
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: targets[0].id, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
  }

  function batchExpandAllSelected() {
    const rows = topLevelSelectedRows()
    if (!rows.length) return
    const targets = collectCollapsiblePlacements(rows.map(r => r.placement.id), true)
    const commands: Command[] = targets
      .filter(p => p.collapsed)
      .map(p => ({ op: 'setCollapsed', placementId: p.id, value: false }))
    if (!commands.length) return
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: rows[0].placement.id, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
  }

  function batchCollapseAllSelected() {
    const rows = topLevelSelectedRows()
    if (!rows.length) return
    const targets = collectCollapsiblePlacements(rows.map(r => r.placement.id), true)
    const commands: Command[] = targets
      .filter(p => !p.collapsed)
      .map(p => ({ op: 'setCollapsed', placementId: p.id, value: true }))
    if (!commands.length) return
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: rows[0].placement.id, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
  }

  function sortChildrenRow(parentPlacementId: PlacementId, sortBy: SortBy) {
    setMirrorMenuFor(null)
    setMoreMenuOpen(false)
    commit(
      { op: 'sortChildren', parentPlacementId, sortBy },
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
  }

  function toggleTemplateTag(row: Row) {
    setMirrorMenuFor(null)
    const currentNode = effectiveNodeById(row.node.id) ?? row.node
    const oldText = currentNode.text.text
    const nextText = hasTemplateTag(oldText)
      ? oldText.replace(/(^|[\s(])#template(?=$|[\s.,!?;:)\]])/gi, '$1').replace(/\s{2,}/g, ' ').trim()
      : (oldText.trimEnd() ? `${oldText.trimEnd()} #template` : '#template')
    const doc = reconcileWithCurrent(applyTextEdit(currentNode.text, nextText))
    const version = ++localVersion.current
    setPendingField(currentNode.id, 'text', doc, version)
    commit(
      {
        op: 'editText',
        nodeId: currentNode.id,
        text: doc,
        placementId: row.placement.id,
        beforeCursor: { placementId: row.placement.id, start: oldText.length, end: oldText.length, target: 'content' },
      },
      { placementId: row.placement.id, start: doc.text.length, end: doc.text.length, target: 'content' },
      { restore: false },
    )
  }

  function instantiateTemplateRow(templateNodeId: NodeId, parentPlacementId: PlacementId, rank: string) {
    const { localDate, localTime } = currentLocalDateTime()
    commit(
      { op: 'instantiateTemplate', templateNodeId, parentPlacementId, rank, localDate, localTime },
      { placementId: parentPlacementId, start: 0, end: 0, target: 'content' },
      { refreshMeta: true },
    )
  }

  function instantiateTemplateFromRow(row: Row) {
    setMirrorMenuFor(null)
    const latest = effectiveWorkspace
    const parentId = row.placement.parentPlacementId ?? latest.rootPlacementId
    const siblings = children(latest, parentId)
    const idx = siblings.findIndex(s => s.id === row.placement.id)
    const rank = rankBetween(row.placement.rank, siblings[idx + 1]?.rank)
    instantiateTemplateRow(row.node.id, parentId, rank)
  }

  function chooseTemplateFromPicker(templateNodeId: NodeId) {
    const active = templatePicker
    setTemplatePicker(null)
    if (!active) return
    const latest = effectiveWorkspace
    const targetPlacement = latest.placements.find(p => p.id === active.placementId)
    const { localDate, localTime } = currentLocalDateTime()
    if (!targetPlacement) {
      const last = children(latest, root).at(-1)
      instantiateTemplateRow(templateNodeId, root, rankBetween(last?.rank, undefined))
      return
    }
    const parentId = targetPlacement.parentPlacementId ?? latest.rootPlacementId
    const siblings = children(latest, parentId)
    const idx = siblings.findIndex(s => s.id === targetPlacement.id)
    const rank = rankBetween(targetPlacement.rank, siblings[idx + 1]?.rank)
    const hasOwnChildren = children(latest, targetPlacement.id).length > 0
    if (!active.cleanedDoc.text.trim() && !hasOwnChildren) {
      commit(
        {
          op: 'batch',
          commands: [
            { op: 'instantiateTemplate', templateNodeId, parentPlacementId: parentId, rank, localDate, localTime },
            {
              op: 'deletePlacement',
              placementId: targetPlacement.id,
              mode: 'location',
              beforeCursor: active.beforeCursor ?? { placementId: targetPlacement.id, start: 0, end: 0, target: 'content' },
            },
          ],
          beforeCursor: active.beforeCursor ?? { placementId: targetPlacement.id, start: 0, end: 0, target: 'content' },
        },
        { placementId: parentId, start: 0, end: 0, target: 'content' },
        { focusFirstCreated: true, refreshMeta: true },
      )
      return
    }
    const commands: Command[] = [
      ...(active.editCmd ? [active.editCmd] : []),
      { op: 'instantiateTemplate', templateNodeId, parentPlacementId: parentId, rank, localDate, localTime },
    ]
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: active.beforeCursor }
        : commands[0],
      { placementId: targetPlacement.id, start: active.cleanedLength, end: active.cleanedLength, target: 'content' },
      { focusFirstCreated: true, refreshMeta: true },
    )
  }

  function closeTemplatePicker() {
    const active = templatePicker
    setTemplatePicker(null)
    if (!active) return
    if (active.editCmd) {
      commit(
        active.editCmd,
        { placementId: active.placementId, start: active.cleanedLength, end: active.cleanedLength, target: 'content' },
        { focusSelection: { start: active.cleanedLength, end: active.cleanedLength } },
      )
    } else {
      restoreCaret(active.placementId, active.cleanedLength, active.cleanedLength)
    }
  }

  function exportRow(row: Row) {
    setMirrorMenuFor(null)
    setExportScope({
      label: row.node.text.text.trim() || 'Untitled',
      placementId: row.placement.id,
    })
    setInterchangeOpen(true)
  }

  function batchExportSelected() {
    const rows = topLevelSelectedRows()
    if (!rows.length) return
    setExportScope({
      label: `${rows.length} selected ${rows.length === 1 ? 'item' : 'items'}`,
      placementIds: rows.map(r => r.placement.id),
    })
    setInterchangeOpen(true)
  }

  function handleEditBacklink(nodeId: NodeId, newText: string) {
    const sourceNode = effectiveNodeById(nodeId)
    if (!sourceNode || sourceNode.text.text === newText) return
    const doc = reconcileWithCurrent(applyTextEdit(sourceNode.text, newText))
    const version = ++localVersion.current
    setPendingField(nodeId, 'text', doc, version)
    const sourcePlacementId = placementByNode.get(nodeId)
    commit(
      {
        op: 'editText',
        nodeId,
        text: doc,
        placementId: sourcePlacementId,
        beforeCursor: sourcePlacementId
          ? { placementId: sourcePlacementId, start: sourceNode.text.text.length, end: sourceNode.text.text.length, target: 'content' }
          : undefined,
      },
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
  }

  function handleApplyLinkPopover(nextText: string, nextHref: string) {
    const active = linkPopover
    setLinkPopover(null)
    if (!active) return
    const node = effectiveNodeById(active.nodeId)
    if (!node) return
    const isNote = active.target === 'note' || active.target === 'page-note'
    if (!isNote && node.layoutMode === 'code') return
    const baseDoc = isNote ? node.note : node.text
    const start = Math.max(0, Math.min(active.mark.start, baseDoc.text.length))
    const end = Math.max(start, Math.min(active.mark.end, baseDoc.text.length))
    const updatedText = baseDoc.text.slice(0, start) + nextText + baseDoc.text.slice(end)
    const edited = applyTextEdit(baseDoc, updatedText, { start, end }, activeDateFormat)
    const newEnd = start + nextText.length
    const linked = applyLink(edited, start, newEnd, nextHref)
    if (!linked) return
    const doc = reconcileWithCurrent(linked)
    const version = ++localVersion.current
    if (isNote) {
      setPendingField(node.id, 'note', doc, version)
      if (active.target === 'note') {
        setPendingFocus({ placementId: active.placementId, start: newEnd, end: newEnd, target: 'note' })
      }
      commit(
        {
          op: 'editNote',
          nodeId: node.id,
          note: doc,
          placementId: active.placementId,
          beforeCursor: { placementId: active.placementId, start, end, target: 'note' },
        },
        { placementId: active.placementId, start: newEnd, end: newEnd, target: 'note' },
        { target: 'note', restore: active.target === 'note', focusSelection: { start: newEnd, end: newEnd } },
      )
      return
    }
    const el = contentFor(active.placementId)
    if (el) syncPlainContentDom(el, doc.text, false)
    setPendingField(node.id, 'text', doc, version)
    if (active.target !== 'page-title') {
      setPendingFocus({ placementId: active.placementId, start: newEnd, end: newEnd, target: 'content' })
    }
    commit(
      {
        op: 'editText',
        nodeId: node.id,
        text: doc,
        placementId: active.placementId,
        beforeCursor: { placementId: active.placementId, start, end, target: 'content' },
      },
      { placementId: active.placementId, start: newEnd, end: newEnd, target: 'content' },
      { restore: active.target !== 'page-title', focusSelection: { start: newEnd, end: newEnd } },
    )
  }

  function handleUnlinkPopover() {
    const active = linkPopover
    setLinkPopover(null)
    if (!active) return
    const node = effectiveNodeById(active.nodeId)
    if (!node) return
    const isNote = active.target === 'note' || active.target === 'page-note'
    if (!isNote && node.layoutMode === 'code') return
    const baseDoc = isNote ? node.note : node.text
    const doc = applyLink(baseDoc, active.mark.start, active.mark.end, null)
    if (!doc) return
    const version = ++localVersion.current
    const caretPos = Math.min(active.mark.end, doc.text.length)
    if (isNote) {
      setPendingField(node.id, 'note', doc, version)
      if (active.target === 'note') {
        setPendingFocus({ placementId: active.placementId, start: caretPos, end: caretPos, target: 'note' })
      }
      commit(
        {
          op: 'editNote',
          nodeId: node.id,
          note: doc,
          placementId: active.placementId,
          beforeCursor: { placementId: active.placementId, start: active.mark.start, end: active.mark.end, target: 'note' },
        },
        { placementId: active.placementId, start: caretPos, end: caretPos, target: 'note' },
        { target: 'note', restore: active.target === 'note', focusSelection: { start: caretPos, end: caretPos } },
      )
      return
    }
    setPendingField(node.id, 'text', doc, version)
    if (active.target !== 'page-title') {
      setPendingFocus({ placementId: active.placementId, start: caretPos, end: caretPos, target: 'content' })
    }
    commit(
      {
        op: 'editText',
        nodeId: node.id,
        text: doc,
        placementId: active.placementId,
        beforeCursor: { placementId: active.placementId, start: active.mark.start, end: active.mark.end, target: 'content' },
      },
      { placementId: active.placementId, start: caretPos, end: caretPos, target: 'content' },
      { restore: active.target !== 'page-title', focusSelection: { start: caretPos, end: caretPos } },
    )
  }

  function batchReorderSelected(direction: 'up' | 'down') {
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
    const commands: Command[] = []
    for (const [parentId, group] of byParent.entries()) {
      const siblings = children(latest, parentId)
      const selectedSet = new Set(group.map(r => r.placement.id))
      const ordered = siblings.filter(s => selectedSet.has(s.id))
      if (!ordered.length) continue
      if (direction === 'up') {
        const firstIdx = siblings.findIndex(s => s.id === ordered[0].id)
        if (firstIdx <= 0) continue
        let prevRank = siblings[firstIdx - 2]?.rank
        const afterRank = siblings[firstIdx - 1]?.rank
        for (const item of ordered) {
          const rank = rankBetween(prevRank, afterRank)
          prevRank = rank
          commands.push({ op: 'movePlacement', placementId: item.id, parentPlacementId: parentId, rank })
        }
      } else {
        const lastIdx = siblings.findIndex(s => s.id === ordered[ordered.length - 1].id)
        if (lastIdx < 0 || lastIdx >= siblings.length - 1) continue
        let prevRank: string | undefined = siblings[lastIdx + 1]?.rank
        const afterRank = siblings[lastIdx + 2]?.rank
        for (const item of ordered) {
          const rank = rankBetween(prevRank, afterRank)
          prevRank = rank
          commands.push({ op: 'movePlacement', placementId: item.id, parentPlacementId: parentId, rank })
        }
      }
    }
    if (!commands.length) return
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: rows[0].placement.id, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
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

  function selectedRowsForBatch(): Row[] {
    const selected = selectedIdsRef.current
    if (!selected.size) return []
    const seen = new Set<PlacementId>()
    const result: Row[] = []
    for (const row of displayRows) {
      if (selected.has(row.placement.id)) {
        seen.add(row.placement.id)
        result.push(row)
      }
    }
    if (seen.size < selected.size) {
      for (const id of selected) {
        if (seen.has(id)) continue
        const placement = derived.index.placements.get(id)
        const node = placement?.nodeId ? (effectiveNodeById(placement.nodeId) ?? derived.index.nodes.get(placement.nodeId)) : undefined
        if (placement && node) {
          seen.add(id)
          result.push({ placement, node, depth: 0 })
        }
      }
    }
    return result
  }

  function batchCompleteSelected() {
    const rows = selectedRowsForBatch()
    if (!rows.length) return
    const uniqueNodes = new Map<NodeId, Node>()
    for (const row of rows) uniqueNodes.set(row.node.id, effectiveNodeById(row.node.id) ?? row.node)
    const allCompleted = [...uniqueNodes.values()].every(node => Boolean(node.completedAt))
    const commands: Command[] = []
    for (const node of uniqueNodes.values()) {
      if (allCompleted ? Boolean(node.completedAt) : !node.completedAt) {
        commands.push({ op: 'toggleCompleted', nodeId: node.id })
      }
    }
    if (!commands.length) return
    if (!allCompleted && !showCompleted) {
      showToast(IS_MAC ? 'Completed item hidden (⌘O to show)' : 'Completed item hidden (Ctrl+O to show)')
    }
    const anchorId = rows[0].placement.id
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: anchorId, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
  }

  function batchToggleFormat(kind: FormatKind) {
    const rows = selectedRowsForBatch()
    if (!rows.length) return
    const uniqueNodes = new Map<NodeId, { node: Node; placementId: PlacementId }>()
    for (const row of rows) {
      if (!uniqueNodes.has(row.node.id)) {
        uniqueNodes.set(row.node.id, {
          node: effectiveNodeById(row.node.id) ?? row.node,
          placementId: row.placement.id,
        })
      }
    }
    const nonEmpty = [...uniqueNodes.values()].filter(entry => entry.node.text.text.length > 0 && entry.node.layoutMode !== 'code')
    if (!nonEmpty.length) return
    const allFormatted = nonEmpty.every(entry =>
      hasActiveFormat(entry.node.text, kind, 0, entry.node.text.text.length),
    )
    const shouldEnable = !allFormatted
    const commands: Command[] = []
    const version = ++localVersion.current
    for (const { node, placementId } of nonEmpty) {
      const nextDoc = setFormat(node.text, kind, 0, node.text.text.length, shouldEnable)
      setPendingField(node.id, 'text', nextDoc, version)
      commands.push({
        op: 'editText',
        nodeId: node.id,
        text: nextDoc,
        placementId,
        beforeCursor: { placementId, start: 0, end: 0, target: 'content' },
      })
    }
    if (!commands.length) return
    const anchorId = nonEmpty[0].placementId
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: anchorId, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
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
    const commands: Command[] = []
    const expandedTargets = new Set<PlacementId>()
    const lastRankByTarget = new Map<PlacementId, string | undefined>()
    for (const [parentId, group] of byParent.entries()) {
      const siblings = children(latest, parentId)
      const selectedInParent = new Set(group.map(r => r.placement.id))
      const rowById = new Map(group.map(r => [r.placement.id, r]))
      let currentTarget: Placement | undefined
      for (const sibling of siblings) {
        if (!selectedInParent.has(sibling.id)) {
          currentTarget = sibling
          continue
        }
        if (!currentTarget) continue
        if (currentTarget.collapsed && !expandedTargets.has(currentTarget.id)) {
          expandedTargets.add(currentTarget.id)
          commands.push({ op: 'setCollapsed', placementId: currentTarget.id, value: false })
        }
        if (!lastRankByTarget.has(currentTarget.id)) {
          const existingLast = children(latest, currentTarget.id)
            .filter(c => !selectedIdsRef.current.has(c.id))
            .at(-1)?.rank
          lastRankByTarget.set(currentTarget.id, existingLast)
        }
        const rank = rankBetween(lastRankByTarget.get(currentTarget.id), undefined)
        lastRankByTarget.set(currentTarget.id, rank)
        const row = rowById.get(sibling.id)
        if (row) {
          commands.push({ op: 'movePlacement', placementId: row.placement.id, parentPlacementId: currentTarget.id, rank })
        }
      }
    }
    if (!commands.length) return
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: rows[0].placement.id, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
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
    const commands: Command[] = []
    for (const [parentId, group] of byParent.entries()) {
      if (parentId === root) continue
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
        commands.push({ op: 'movePlacement', placementId: row.placement.id, parentPlacementId: grandparent, rank })
      }
    }
    if (!commands.length) return
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: rows[0].placement.id, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
  }

  function batchMoveSelectedTo(destinationId: PlacementId, position: 'top' | 'bottom' = 'bottom') {
    const rows = topLevelSelectedRows()
    setBatchMoveOpen(false)
    if (!rows.length) return
    const latest = current.current
    const destPlacement = latest.placements.find(p => p.id === destinationId)
    const commands: Command[] = []
    if (destPlacement?.collapsed) {
      commands.push({ op: 'setCollapsed', placementId: destinationId, value: false })
    }
    const existing = children(latest, destinationId).filter(c => !selectedIdsRef.current.has(c.id))
    if (position === 'top') {
      let prevRank: string | undefined = undefined
      const firstRank = existing[0]?.rank
      for (const row of rows) {
        const rank = rankBetween(prevRank, firstRank)
        prevRank = rank
        commands.push({ op: 'movePlacement', placementId: row.placement.id, parentPlacementId: destinationId, rank })
      }
    } else {
      let lastRank = existing.at(-1)?.rank
      for (const row of rows) {
        const rank = rankBetween(lastRank, undefined)
        lastRank = rank
        commands.push({ op: 'movePlacement', placementId: row.placement.id, parentPlacementId: destinationId, rank })
      }
    }
    clearSelection()
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: rows[0].placement.id, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: rows[0].placement.id, start: 0, end: 0, target: 'content' },
    )
  }

  function batchMoveDestinations() {
    const rows = topLevelSelectedRows()
    const forbidden = new Set<NodeId>()
    for (const row of rows) {
      for (const desc of nodeDescendants(row.node.id)) forbidden.add(desc)
    }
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

  function toggleCodeBlockRow(row: Row) {
    setMirrorMenuFor(null)
    const currentNode = effectiveNodeById(row.node.id) ?? row.node
    if (currentNode.layoutMode !== 'code') {
      const version = ++localVersion.current
      const end = currentNode.text.text.length
      setPendingLayoutMode(currentNode.id, 'code', version)
      const commands: Command[] = []
      if (currentNode.text.marks.length > 0) {
        const plainDoc: RichText = { text: currentNode.text.text, marks: [] }
        setPendingField(currentNode.id, 'text', plainDoc, version)
        commands.push({ op: 'editText', nodeId: currentNode.id, text: plainDoc, placementId: row.placement.id })
      }
      commands.push({ op: 'setLayoutMode', nodeId: currentNode.id, layoutMode: 'code' })
      setPendingFocus({ placementId: row.placement.id, start: end, end, target: 'content' })
      commit(
        commands.length > 1
          ? { op: 'batch', commands, beforeCursor: { placementId: row.placement.id, start: end, end, target: 'content' } }
          : commands[0],
        { placementId: row.placement.id, start: end, end, target: 'content' },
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
        { placementId: row.placement.id, start: end, end, target: 'content' },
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
    const commands: Command[] = [
      { op: 'editText', nodeId: currentNode.id, text: firstDoc, placementId: row.placement.id },
      { op: 'setLayoutMode', nodeId: currentNode.id, layoutMode: 'list' },
    ]
    let prevRank = row.placement.rank
    for (const lineText of lines.slice(1)) {
      const rank = rankBetween(prevRank, nextSiblingRank)
      prevRank = rank
      commands.push({
        op: 'createPlacement',
        parentPlacementId: parentId,
        rank,
        text: { text: lineText, marks: [] },
      })
    }
    commit(
      { op: 'batch', commands, beforeCursor: { placementId: row.placement.id, start: 0, end: 0, target: 'content' } },
      { placementId: row.placement.id, start: lines[0].length, end: lines[0].length, target: 'content' },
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
    const firstNode = effectiveNodeById(first.node.id) ?? first.node
    const nextDoc: RichText = { text: combinedText, marks: [] }
    const latest = effectiveWorkspace
    const mergedNoteParts = rows
      .map(row => (effectiveNodeById(row.node.id) ?? row.node).note.text.trim())
      .filter(Boolean)
    const hasExtraNotes = rest.some(row => Boolean((effectiveNodeById(row.node.id) ?? row.node).note.text.trim()))
    const version = ++localVersion.current
    clearSelection()
    setPendingField(first.node.id, 'text', nextDoc, version)
    setPendingLayoutMode(first.node.id, 'code', version)
    const commands: Command[] = [
      { op: 'editText', nodeId: first.node.id, text: nextDoc, placementId: first.placement.id },
      { op: 'setLayoutMode', nodeId: first.node.id, layoutMode: 'code' },
    ]
    if (hasExtraNotes) {
      const combinedNote: RichText = { text: mergedNoteParts.join('\n'), marks: [] }
      setPendingField(firstNode.id, 'note', combinedNote, version)
      commands.push({ op: 'editNote', nodeId: first.node.id, note: combinedNote, placementId: first.placement.id })
    }
    let lastFirstChildRank = children(latest, first.placement.id).at(-1)?.rank
    for (const extra of rest) {
      const extraChildren = children(latest, extra.placement.id)
      for (const child of extraChildren) {
        const rank = rankBetween(lastFirstChildRank, undefined)
        lastFirstChildRank = rank
        commands.push({ op: 'movePlacement', placementId: child.id, parentPlacementId: first.placement.id, rank })
      }
      commands.push({
        op: 'deletePlacement',
        placementId: extra.placement.id,
        mode: 'location',
        beforeCursor: { placementId: extra.placement.id, start: 0, end: 0, target: 'content' },
      })
    }
    commit(
      { op: 'batch', commands, beforeCursor: { placementId: first.placement.id, start: 0, end: 0, target: 'content' } },
      { placementId: first.placement.id, start: combinedText.length, end: combinedText.length, target: 'content' },
    )
  }

  function splitMultilineRowToList(row: Row, currentNode: Node) {
    const lineDocs = currentNode.layoutMode === 'code'
      ? currentNode.text.text.split('\n').map(line => ({ text: line, marks: [] as Mark[] }))
      : splitDocByNewlines(currentNode.text)
    const firstDoc = lineDocs[0] ?? { text: '', marks: [] }
    const version = ++localVersion.current
    setPendingLayoutMode(currentNode.id, 'list', version)
    setPendingField(currentNode.id, 'text', firstDoc, version)
    const latest = effectiveWorkspace
    const parentId = row.placement.parentPlacementId ?? latest.rootPlacementId
    const siblings = children(latest, parentId)
    const index = siblings.findIndex(s => s.id === row.placement.id)
    const nextSiblingRank = index >= 0 ? siblings[index + 1]?.rank : undefined
    const commands: Command[] = [
      { op: 'editText', nodeId: currentNode.id, text: firstDoc, placementId: row.placement.id },
      { op: 'setLayoutMode', nodeId: currentNode.id, layoutMode: 'list' },
    ]
    let prevRank = row.placement.rank
    for (const lineDoc of lineDocs.slice(1)) {
      const rank = rankBetween(prevRank, nextSiblingRank)
      prevRank = rank
      commands.push({
        op: 'createPlacement',
        parentPlacementId: parentId,
        rank,
        text: lineDoc,
      })
    }
    commit(
      { op: 'batch', commands, beforeCursor: { placementId: row.placement.id, start: 0, end: 0, target: 'content' } },
      { placementId: row.placement.id, start: firstDoc.text.length, end: firstDoc.text.length, target: 'content' },
    )
  }

  function setRowLayoutMode(row: Row, mode: LayoutMode) {
    setMirrorMenuFor(null)
    if (selectedIdsRef.current.size > 1 && selectedIdsRef.current.has(row.placement.id)) {
      batchSetLayoutMode(mode)
      return
    }
    const currentNode = effectiveNodeById(row.node.id) ?? row.node
    if (mode === currentNode.layoutMode) return
    if (mode === 'code' || (mode === 'list' && currentNode.layoutMode === 'code')) {
      toggleCodeBlockRow(row)
      return
    }
    if (mode === 'list' && currentNode.layoutMode === 'quote' && currentNode.text.text.includes('\n')) {
      splitMultilineRowToList(row, currentNode)
      return
    }
    const activeEl = document.activeElement
    const isHere = activeEl instanceof HTMLElement
      && activeEl.closest<HTMLElement>('[data-placement-id]')?.dataset.placementId === row.placement.id
    const sel = isHere
      ? selectionOffset()
      : { start: currentNode.text.text.length, end: currentNode.text.text.length }
    const version = ++localVersion.current
    setPendingLayoutMode(currentNode.id, mode, version)
    setPendingFocus({ placementId: row.placement.id, start: sel.start, end: sel.end, target: 'content' })
    commit(
      { op: 'setLayoutMode', nodeId: currentNode.id, layoutMode: mode },
      { placementId: row.placement.id, start: sel.start, end: sel.end, target: 'content' },
      { focusSelection: { start: sel.start, end: sel.end } },
    )
  }

  function openDatePickerForRow(row: Row) {
    setMirrorMenuFor(null)
    fetchFoundDates().then(setFoundDates).catch(() => {})
    const currentNode = effectiveNodeById(row.node.id) ?? row.node
    const contentEl = contentFor(row.placement.id) ?? rowFor(row.placement.id)
    const rect = contentEl?.getBoundingClientRect()
    const anchor = rect ? { left: rect.left, bottom: rect.bottom } : { left: 160, bottom: 160 }
    const insertAt = currentNode.text.text.length
    setDatePicker({
      mode: 'insert',
      placementId: row.placement.id,
      nodeId: currentNode.id,
      tokenStart: insertAt,
      tokenEnd: insertAt,
      initialDate: formatIsoDate(new Date()),
      rect: anchor,
    })
  }

  function batchConvertToQuoteBlock() {
    const rows = topLevelSelectedRows()
    if (!rows.length) return
    if (rows.length === 1) {
      const single = rows[0]
      const currentNode = effectiveNodeById(single.node.id) ?? single.node
      clearSelection()
      setRowLayoutMode(single, currentNode.layoutMode === 'quote' ? 'list' : 'quote')
      return
    }
    const first = rows[0]
    const rest = rows.slice(1)
    const firstNode = effectiveNodeById(first.node.id) ?? first.node
    let combinedDoc: RichText = firstNode.text
    for (const extra of rest) {
      const extraDoc = (effectiveNodeById(extra.node.id) ?? extra.node).text
      combinedDoc = mergeRichText(mergeRichText(combinedDoc, { text: '\n', marks: [] }), extraDoc)
    }
    const latest = effectiveWorkspace
    const mergedNoteParts = rows
      .map(row => (effectiveNodeById(row.node.id) ?? row.node).note.text.trim())
      .filter(Boolean)
    const hasExtraNotes = rest.some(row => Boolean((effectiveNodeById(row.node.id) ?? row.node).note.text.trim()))
    const version = ++localVersion.current
    clearSelection()
    setPendingField(first.node.id, 'text', combinedDoc, version)
    setPendingLayoutMode(first.node.id, 'quote', version)
    const commands: Command[] = [
      { op: 'editText', nodeId: first.node.id, text: combinedDoc, placementId: first.placement.id },
      { op: 'setLayoutMode', nodeId: first.node.id, layoutMode: 'quote' },
    ]
    if (hasExtraNotes) {
      const combinedNote: RichText = { text: mergedNoteParts.join('\n'), marks: [] }
      setPendingField(firstNode.id, 'note', combinedNote, version)
      commands.push({ op: 'editNote', nodeId: first.node.id, note: combinedNote, placementId: first.placement.id })
    }
    let lastFirstChildRank = children(latest, first.placement.id).at(-1)?.rank
    for (const extra of rest) {
      const extraChildren = children(latest, extra.placement.id)
      for (const child of extraChildren) {
        const rank = rankBetween(lastFirstChildRank, undefined)
        lastFirstChildRank = rank
        commands.push({ op: 'movePlacement', placementId: child.id, parentPlacementId: first.placement.id, rank })
      }
      commands.push({
        op: 'deletePlacement',
        placementId: extra.placement.id,
        mode: 'location',
        beforeCursor: { placementId: extra.placement.id, start: 0, end: 0, target: 'content' },
      })
    }
    commit(
      { op: 'batch', commands, beforeCursor: { placementId: first.placement.id, start: 0, end: 0, target: 'content' } },
      { placementId: first.placement.id, start: combinedDoc.text.length, end: combinedDoc.text.length, target: 'content' },
    )
  }

  function batchSetLayoutMode(mode: LayoutMode) {
    if (mode === 'code') {
      batchConvertToCodeBlock()
      return
    }
    if (mode === 'quote') {
      batchConvertToQuoteBlock()
      return
    }
    const rows = selectedRowsForBatch()
    if (!rows.length) return
    const uniqueNodes = new Map<NodeId, Node>()
    for (const row of rows) uniqueNodes.set(row.node.id, effectiveNodeById(row.node.id) ?? row.node)
    const commands: Command[] = []
    const version = ++localVersion.current
    for (const node of uniqueNodes.values()) {
      if (node.layoutMode === mode) continue
      setPendingLayoutMode(node.id, mode, version)
      commands.push({ op: 'setLayoutMode', nodeId: node.id, layoutMode: mode })
    }
    if (!commands.length) return
    const anchorId = rows[0].placement.id
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: anchorId, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
  }

  function batchDeleteSelected() {
    const rows = topLevelSelectedRows()
    if (!rows.length) return
    clearSelection()
    const commands: Command[] = rows.map(row => ({
      op: 'deletePlacement',
      placementId: row.placement.id,
      mode: 'location',
      beforeCursor: { placementId: row.placement.id, start: 0, end: 0, target: 'content' },
    }))
    commit(
      commands.length > 1
        ? { op: 'batch', commands, beforeCursor: { placementId: rows[0].placement.id, start: 0, end: 0, target: 'content' } }
        : commands[0],
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
  }

  function chooseReference(target: Node) {
    if (!picker) return
    const sourceNode = effectiveNodeById(picker.nodeId)
    if (!sourceNode) return
    const targetPlacementId = placementByNode.get(target.id)
    const targetParentId = targetPlacementId
      ? derived.index.placements.get(targetPlacementId)?.parentPlacementId
      : null
    if (targetParentId) rememberLinkParent(targetParentId)
    const isNote = picker.target === 'note' || picker.target === 'page-note'
    const baseDoc = isNote ? sourceNode.note : sourceNode.text
    const end = Math.max(picker.tokenStart, Math.min(picker.tokenEnd, baseDoc.text.length))
    const inserted = insertReference(baseDoc, picker.tokenStart, end, target.id, target.text.text || 'Untitled')
    const doc = reconcileWithCurrent(inserted.doc)
    const version = ++localVersion.current
    setPicker(null)
    setEditorSuggestions(null)
    if (isNote) {
      setPendingField(sourceNode.id, 'note', doc, version)
      const cursor: Cursor = { placementId: picker.placementId, start: inserted.caret, end: inserted.caret, target: 'note' }
      if (picker.target === 'note') {
        setPendingFocus({ placementId: picker.placementId, start: inserted.caret, end: inserted.caret, target: 'note' })
      }
      commit(
        {
          op: 'editNote',
          nodeId: sourceNode.id,
          note: doc,
          placementId: picker.placementId,
          beforeCursor: { placementId: picker.placementId, start: picker.tokenStart, end, target: 'note' },
        },
        cursor,
        { target: 'note', restore: picker.target === 'note', focusSelection: { start: inserted.caret, end: inserted.caret } },
      )
      return
    }
    setPendingField(sourceNode.id, 'text', doc, version)
    const cursor: Cursor = { placementId: picker.placementId, start: inserted.caret, end: inserted.caret }
    if (picker.target !== 'page-title') {
      setPendingFocus({ placementId: picker.placementId, start: inserted.caret, end: inserted.caret, target: 'content' })
    }
    commit(
      {
        op: 'editText',
        nodeId: sourceNode.id,
        text: doc,
        placementId: picker.placementId,
        beforeCursor: { placementId: picker.placementId, start: picker.tokenStart, end },
      },
      cursor,
      { restore: picker.target !== 'page-title', focusSelection: { start: inserted.caret, end: inserted.caret } },
    )
  }

  function createAndLinkReference(
    rawTitle: string,
    parentPlacementId: PlacementId,
    triggerOverride?: { placementId: PlacementId; nodeId: NodeId; tokenStart: number; tokenEnd: number; target?: ToolbarSelectionTarget },
  ) {
    const title = rawTitle.trim()
    const trigger = triggerOverride ?? picker
    if (!trigger || !title) return
    const sourceNode = effectiveNodeById(trigger.nodeId)
    if (!sourceNode) return
    rememberLinkParent(parentPlacementId)
    const newNodeId = shortId() as NodeId
    const newPlacementId = shortId() as PlacementId
    const lastChild = children(current.current, parentPlacementId).at(-1)
    const rank = rankBetween(lastChild?.rank, undefined)
    const isNote = trigger.target === 'note' || trigger.target === 'page-note'
    const baseDoc = isNote ? sourceNode.note : sourceNode.text
    const end = Math.max(trigger.tokenStart, Math.min(trigger.tokenEnd, baseDoc.text.length))
    const inserted = insertReference(baseDoc, trigger.tokenStart, end, newNodeId, title)
    const doc = reconcileWithCurrent(inserted.doc)
    const version = ++localVersion.current
    setPicker(null)
    setCreateLinkDest(null)
    setEditorSuggestions(null)
    if (isNote) {
      setPendingField(sourceNode.id, 'note', doc, version)
      const cursor: Cursor = { placementId: trigger.placementId, start: inserted.caret, end: inserted.caret, target: 'note' }
      const beforeCursor: Cursor = { placementId: trigger.placementId, start: trigger.tokenStart, end, target: 'note' }
      if (trigger.target === 'note') {
        setPendingFocus({ placementId: trigger.placementId, start: inserted.caret, end: inserted.caret, target: 'note' })
      }
      commit(
        {
          op: 'batch',
          commands: [
            {
              op: 'createPlacement',
              parentPlacementId,
              rank,
              text: { text: title, marks: [] },
              newNodeId,
              newPlacementId,
            },
            {
              op: 'editNote',
              nodeId: sourceNode.id,
              note: doc,
              placementId: trigger.placementId,
              beforeCursor,
            },
          ],
          beforeCursor,
        },
        cursor,
        { target: 'note', restore: trigger.target === 'note', focusSelection: { start: inserted.caret, end: inserted.caret } },
      )
      return
    }
    setPendingField(sourceNode.id, 'text', doc, version)
    const cursor: Cursor = { placementId: trigger.placementId, start: inserted.caret, end: inserted.caret, target: 'content' }
    const beforeCursor: Cursor = { placementId: trigger.placementId, start: trigger.tokenStart, end, target: 'content' }
    if (trigger.target !== 'page-title') {
      setPendingFocus({ placementId: trigger.placementId, start: inserted.caret, end: inserted.caret, target: 'content' })
    }
    commit(
      {
        op: 'batch',
        commands: [
          {
            op: 'createPlacement',
            parentPlacementId,
            rank,
            text: { text: title, marks: [] },
            newNodeId,
            newPlacementId,
          },
          {
            op: 'editText',
            nodeId: sourceNode.id,
            text: doc,
            placementId: trigger.placementId,
            beforeCursor,
          },
        ],
        beforeCursor,
      },
      cursor,
      { restore: trigger.target !== 'page-title', focusSelection: { start: inserted.caret, end: inserted.caret } },
    )
  }

  function handleTextInput(placementId: PlacementId, node: Node, value: string, before: { start: number; end: number } | undefined, after: { start: number; end: number }) {
    const effective = effectiveNodeById(node.id) ?? node
    if (effective.layoutMode !== 'code' && value === '```') {
      const emptyDoc: RichText = { text: '', marks: [] }
      const version = ++localVersion.current
      const el = contentFor(placementId)
      if (el) el.textContent = ''
      setPendingField(node.id, 'text', emptyDoc, version)
      setPendingLayoutMode(node.id, 'code', version)
      setEditorSuggestions(null)
      setPicker(null)
      setMirrorTrigger(null)
      setSlashTrigger(null)
      setPendingFocus({ placementId, start: 0, end: 0, target: 'content' })
      const beforeCursor: Cursor = { placementId, start: 0, end: effective.text.text.length, target: 'content' }
      commit(
        {
          op: 'batch',
          commands: [
            { op: 'editText', nodeId: node.id, text: emptyDoc, placementId, beforeCursor },
            { op: 'setLayoutMode', nodeId: node.id, layoutMode: 'code' },
          ],
          beforeCursor,
        },
        { placementId, start: 0, end: 0, target: 'content' },
        { focusSelection: { start: 0, end: 0 } },
      )
      return
    }
    const oldDoc = effective.text
    const anchor = before ? { start: before.start, end: before.end } : undefined
    const diff = diffText(oldDoc.text, value, anchor)
    if (effective.layoutMode !== 'code' && diff.newEnd > diff.start && after.start === after.end) {
      const blockTrigger = matchBlockMarkdownPrefix(value, after.end, effective.layoutMode)
      if (blockTrigger) {
        const withInput = applyTextEdit(oldDoc, value, anchor)
        const strippedText = withInput.text.slice(blockTrigger.prefixLen)
        const strippedDoc = reconcileWithCurrent(
          applyTextEdit(withInput, strippedText, { start: 0, end: blockTrigger.prefixLen }),
        )
        const version = ++localVersion.current
        const el = contentFor(placementId)
        if (el) {
          syncPlainContentDom(el, strippedDoc.text, false)
          restoreCaret(placementId, 0, 0)
        }
        setPendingField(node.id, 'text', strippedDoc, version)
        setPendingLayoutMode(node.id, blockTrigger.layoutMode, version)
        setEditorSuggestions(null)
        setPicker(null)
        setMirrorTrigger(null)
        setSlashTrigger(null)
        setDateSuggest(null)
        setPendingFocus({ placementId, start: 0, end: 0, target: 'content' })
        const beforeCursor: Cursor = {
          placementId,
          start: before?.start ?? diff.start,
          end: before?.end ?? diff.oldEnd,
          target: 'content',
        }
        const commands: Command[] = [
          { op: 'editText', nodeId: node.id, text: strippedDoc, placementId, beforeCursor },
          { op: 'setLayoutMode', nodeId: node.id, layoutMode: blockTrigger.layoutMode },
        ]
        if (blockTrigger.complete && !effective.completedAt) {
          commands.push({ op: 'toggleCompleted', nodeId: node.id })
        }
        commit(
          { op: 'batch', commands, beforeCursor },
          { placementId, start: 0, end: 0, target: 'content' },
          { restore: false },
        )
        return
      }
    }
    let nextDoc: RichText
    if (effective.layoutMode === 'code') {
      nextDoc = { text: value, marks: [] }
      if (pendingFormatsRef.current?.placementId === placementId) pendingFormatsRef.current = null
    } else {
      let nextBase = applyTextEdit(oldDoc, value, anchor, activeDateFormat, activeTimeFormat)
      const pendingFmt = pendingFormatsRef.current
      if (pendingFmt && pendingFmt.placementId === placementId && pendingFmt.states.size > 0 && diff.newEnd > diff.start && diff.start === pendingFmt.offset) {
        for (const [kind, enabled] of pendingFmt.states) {
          nextBase = setFormat(nextBase, kind, diff.start, diff.newEnd, enabled)
        }
        pendingFormatsRef.current = { placementId, offset: diff.newEnd, states: pendingFmt.states }
      } else if (pendingFmt && pendingFmt.placementId === placementId) {
        pendingFormatsRef.current = null
      }
      nextDoc = reconcileWithCurrent(nextBase)
      if (diff.newEnd > diff.start && /\s/.test(value.slice(diff.start, diff.newEnd)) && nextDoc.text.includes('://')) {
        nextDoc = reconcileExternalLinks(nextDoc, placementsByIdRef.current, window.location.origin, {
          onlyBeforeOffset: diff.start + 1,
        }).doc
      }
      const inserted = diff.newEnd > diff.start ? value.slice(diff.start, diff.newEnd) : ''
      if (inserted && after.start === after.end && /[*`~)]/.test(inserted)) {
        const inlineMatch = applyInlineMarkdownTrigger(nextDoc, after.end)
        if (inlineMatch) {
          const finalDoc = reconcileWithCurrent(inlineMatch.doc)
          const version = ++localVersion.current
          const el = contentFor(placementId)
          if (el) {
            syncPlainContentDom(el, finalDoc.text, false)
            restoreCaret(placementId, inlineMatch.caret, inlineMatch.caret)
          }
          setPendingField(node.id, 'text', finalDoc, version)
          setPendingFocus({ placementId, start: inlineMatch.caret, end: inlineMatch.caret, target: 'content' })
          const beforeCursor: Cursor = {
            placementId,
            start: before?.start ?? diff.start,
            end: before?.end ?? diff.oldEnd,
            target: 'content',
          }
          commit(
            { op: 'editText', nodeId: node.id, text: finalDoc, placementId, beforeCursor },
            { placementId, start: inlineMatch.caret, end: inlineMatch.caret, target: 'content' },
            { restore: false },
          )
          return
        }
      }
    }
    const version = ++localVersion.current
    const group = typing.current.next(node.id, 'text')
    setPendingField(node.id, 'text', nextDoc, version)
    const beforeCursor: Cursor = {
      placementId,
      start: before?.start ?? diff.start,
      end: before?.end ?? diff.oldEnd,
      target: 'content',
    }
    const afterCursor: Cursor = { placementId, start: after.start, end: after.end, target: 'content' }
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
    const diff = diffText(oldNote.text, value)
    let nextNote = reconcileWithCurrent(applyTextEdit(oldNote, value, undefined, activeDateFormat, activeTimeFormat))
    if (diff.newEnd > diff.start && /\s/.test(value.slice(diff.start, diff.newEnd)) && nextNote.text.includes('://')) {
      nextNote = reconcileExternalLinks(nextNote, placementsByIdRef.current, window.location.origin, {
        onlyBeforeOffset: diff.start + 1,
      }).doc
    }
    const version = ++localVersion.current
    const group = typing.current.next(node.id, 'note')
    setPendingField(node.id, 'note', nextNote, version)
    const beforeCursor: Cursor = { placementId, start: diff.start, end: diff.oldEnd, target: 'note' }
    const afterCursor: Cursor = { placementId, start: after.start, end: after.end, target: 'note' }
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

  function blurNote(placementId: PlacementId, node: Node) {
    const effective = effectiveNodeById(node.id) ?? node
    if (!effective.note.text) {
      setOpenNotes(previous => {
        if (!previous.has(placementId)) return previous
        const next = new Set(previous)
        next.delete(placementId)
        return next
      })
    }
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
    const isNote = selection.target === 'note' || selection.target === 'page-note'
    if (!isNote && node.layoutMode === 'code') return
    const baseDoc = isNote ? node.note : node.text
    const doc = toggleFormat(baseDoc, kind, selection.start, selection.end)
    const version = ++localVersion.current
    if (isNote) {
      setPendingField(node.id, 'note', doc, version)
      const beforeCursor: Cursor = { placementId: selection.placementId, start: selection.end, end: selection.end, target: 'note' }
      const cursor: Cursor = { placementId: selection.placementId, start: selection.start, end: selection.end, target: 'note' }
      commit(
        { op: 'editNote', nodeId: node.id, note: doc, placementId: selection.placementId, beforeCursor },
        cursor,
        { target: 'note', focusSelection: { start: selection.start, end: selection.end }, preserveSelection: true, restore: selection.target === 'note' },
      )
      return
    }
    setPendingField(node.id, 'text', doc, version)
    const beforeCursor: Cursor = { placementId: selection.placementId, start: selection.end, end: selection.end, target: 'content' }
    const cursor: Cursor = { placementId: selection.placementId, start: selection.start, end: selection.end, target: 'content' }
    commit(
      { op: 'editText', nodeId: node.id, text: doc, placementId: selection.placementId, beforeCursor },
      cursor,
      { target: 'content', focusSelection: { start: selection.start, end: selection.end }, preserveSelection: true, restore: selection.target !== 'page-title' },
    )
  }

  function applyColorSelection(selection: ToolbarSelection, kind: 'color' | 'highlight', color: TextColorId | null) {
    const node = effectiveNodeById(selection.nodeId)
    if (!node) return
    const isNote = selection.target === 'note' || selection.target === 'page-note'
    if (!isNote && node.layoutMode === 'code') return
    if (kind === 'highlight' && color) {
      lastHighlightColorRef.current = color
      saveLastHighlightColor(color)
    }
    const baseDoc = isNote ? node.note : node.text
    const doc = setTextColor(baseDoc, kind, selection.start, selection.end, color)
    const version = ++localVersion.current
    if (isNote) {
      setPendingField(node.id, 'note', doc, version)
      const beforeCursor: Cursor = { placementId: selection.placementId, start: selection.end, end: selection.end, target: 'note' }
      const cursor: Cursor = { placementId: selection.placementId, start: selection.start, end: selection.end, target: 'note' }
      commit(
        { op: 'editNote', nodeId: node.id, note: doc, placementId: selection.placementId, beforeCursor },
        cursor,
        { target: 'note', focusSelection: { start: selection.start, end: selection.end }, preserveSelection: true, restore: selection.target === 'note' },
      )
      return
    }
    setPendingField(node.id, 'text', doc, version)
    const beforeCursor: Cursor = { placementId: selection.placementId, start: selection.end, end: selection.end, target: 'content' }
    const cursor: Cursor = { placementId: selection.placementId, start: selection.start, end: selection.end, target: 'content' }
    commit(
      { op: 'editText', nodeId: node.id, text: doc, placementId: selection.placementId, beforeCursor },
      cursor,
      { target: 'content', focusSelection: { start: selection.start, end: selection.end }, preserveSelection: true, restore: selection.target !== 'page-title' },
    )
  }

  function setNodeTypeFromToolbar(nodeId: NodeId, layoutMode: LayoutMode) {
    const node = effectiveNodeById(nodeId)
    if (!node) return
    const nextMode: LayoutMode = layoutMode === 'list'
      ? 'list'
      : (node.layoutMode === layoutMode ? 'list' : layoutMode)
    if (node.layoutMode === nextMode) return
    const version = ++localVersion.current
    setPendingLayoutMode(nodeId, nextMode, version)
    const placementId = placementByNode.get(nodeId) ?? null
    const sel = selectionOffset()
    commit(
      { op: 'setLayoutMode', nodeId, layoutMode: nextMode },
      { placementId, start: sel.start, end: sel.end, target: 'content' },
      { target: 'content', focusSelection: { start: sel.start, end: sel.end }, preserveSelection: true },
    )
  }

  function applyLinkSelection(selection: ToolbarSelection, href: string | null) {
    const node = effectiveNodeById(selection.nodeId)
    if (!node) return
    const isNote = selection.target === 'note' || selection.target === 'page-note'
    if (!isNote && node.layoutMode === 'code') return
    const baseDoc = isNote ? node.note : node.text
    const internalTarget = href ? parseInternalLinkTarget(href, placementsByIdRef.current, window.location.origin) : null
    const doc = internalTarget
      ? applyInternalLink(baseDoc, selection.start, selection.end, internalTarget.nodeId)
      : applyLink(baseDoc, selection.start, selection.end, href)
    if (!doc) return
    const version = ++localVersion.current
    if (isNote) {
      setPendingField(node.id, 'note', doc, version)
      const beforeCursor: Cursor = { placementId: selection.placementId, start: selection.end, end: selection.end, target: 'note' }
      const cursor: Cursor = { placementId: selection.placementId, start: selection.start, end: selection.end, target: 'note' }
      commit(
        { op: 'editNote', nodeId: node.id, note: doc, placementId: selection.placementId, beforeCursor },
        cursor,
        { target: 'note', focusSelection: { start: selection.start, end: selection.end }, preserveSelection: true, restore: selection.target === 'note' },
      )
      return
    }
    setPendingField(node.id, 'text', doc, version)
    const beforeCursor: Cursor = { placementId: selection.placementId, start: selection.end, end: selection.end, target: 'content' }
    const cursor: Cursor = { placementId: selection.placementId, start: selection.start, end: selection.end, target: 'content' }
    commit(
      { op: 'editText', nodeId: node.id, text: doc, placementId: selection.placementId, beforeCursor },
      cursor,
      { target: 'content', focusSelection: { start: selection.start, end: selection.end }, preserveSelection: true, restore: selection.target !== 'page-title' },
    )
  }

  function handleNoteFormat(placementId: PlacementId, node: Node, kind: FormatKind, range: { start: number; end: number }) {
    applyFormat({ placementId, nodeId: node.id, start: range.start, end: range.end, target: 'note' }, kind)
  }

  function handleNoteColorLast(placementId: PlacementId, node: Node, range: { start: number; end: number }) {
    const currentNode = effectiveNodeById(node.id) ?? node
    const lastColor = lastHighlightColorRef.current
    const activeHl = activeColorInRange(currentNode.note, 'highlight', range.start, range.end)
    const nextColor = activeHl === lastColor ? null : lastColor
    applyColorSelection({ placementId, nodeId: node.id, start: range.start, end: range.end, target: 'note' }, 'highlight', nextColor)
  }

  function handleNoteLinkQuery(state: LinkQueryState | null) {
    if (!state) {
      setPicker(previous => previous?.target === 'note' ? null : previous)
      return
    }
    const sourceNode = effectiveNodeById(state.nodeId as NodeId)
    const insideExistingRef = sourceNode?.note.marks.some(
      mark => mark.kind === 'reference' && mark.start <= state.tokenStart && mark.end >= state.tokenEnd,
    )
    if (insideExistingRef) {
      setPicker(previous => previous?.target === 'note' ? null : previous)
      return
    }
    setMirrorTrigger(null)
    setSlashTrigger(null)
    setEditorSuggestions(previous => previous?.placementId === state.placementId ? null : previous)
    setPicker(previous => ({
      ...state,
      placementId: state.placementId as PlacementId,
      nodeId: state.nodeId as NodeId,
      target: 'note',
      active: previous && previous.placementId === state.placementId && previous.target === 'note' && previous.query === state.query
        ? previous.active
        : 0,
    }))
  }

  function handleNoteSuggest(
    placementId: PlacementId,
    text: string,
    caret: number,
    rect: { left: number; bottom: number } | null,
  ) {
    if (!text || linkQuery(text, caret)) {
      setEditorSuggestions(previous => (previous?.placementId === placementId && previous.target === 'note') ? null : previous)
      return
    }
    const token = trailingToken(text.slice(0, caret))
    if (!token) {
      setEditorSuggestions(previous => (previous?.placementId === placementId && previous.target === 'note') ? null : previous)
      return
    }
    const items = suggestionsFor(effectiveWorkspace, token.kind, token.prefix)
      .filter(item => item.slice(1).toLowerCase() !== token.prefix.toLowerCase())
    if (!items.length) {
      setEditorSuggestions(previous => (previous?.placementId === placementId && previous.target === 'note') ? null : previous)
      return
    }
    const anchor = rect ?? undefined
    setEditorSuggestions(previous => {
      if (previous
        && previous.placementId === placementId
        && previous.target === 'note'
        && previous.start === token.start
        && previous.end === token.end
        && previous.items.join('\0') === items.join('\0')) {
        return anchor ? { ...previous, rect: anchor } : previous
      }
      return { placementId, start: token.start, end: token.end, items, index: 0, rect: anchor, target: 'note' }
    })
  }

  function handleNotePasteText(
    placementId: PlacementId,
    node: Node,
    rawText: string,
    selection: { start: number; end: number },
    target: 'note' | 'page-note' = 'note',
  ): boolean {
    const sourceNode = effectiveNodeById(node.id) ?? node
    const from = Math.max(0, Math.min(selection.start, sourceNode.note.text.length))
    const to = Math.max(from, Math.min(selection.end, sourceNode.note.text.length))
    const resolved = parseInternalLinkTarget(rawText.trim(), placementsByIdRef.current, window.location.origin)
    if (resolved) {
      const targetNode = effectiveNodeById(resolved.nodeId)
      typing.current.boundary()
      if (to > from) {
        const doc = applyInternalLink(sourceNode.note, from, to, resolved.nodeId)
        const version = ++localVersion.current
        setPendingField(sourceNode.id, 'note', doc, version)
        if (target === 'note') setPendingFocus({ placementId, start: from, end: to, target: 'note' })
        commit(
          { op: 'editNote', nodeId: sourceNode.id, note: doc, placementId, beforeCursor: { placementId, start: from, end: to, target: 'note' } },
          { placementId, start: from, end: to, target: 'note' },
          { target: 'note', restore: target === 'note', focusSelection: { start: from, end: to } },
        )
        return true
      }
      const inserted = insertReference(sourceNode.note, from, to, resolved.nodeId, targetNode?.text.text || 'Untitled')
      const doc = reconcileWithCurrent(inserted.doc)
      const version = ++localVersion.current
      setPendingField(sourceNode.id, 'note', doc, version)
      if (target === 'note') setPendingFocus({ placementId, start: inserted.caret, end: inserted.caret, target: 'note' })
      commit(
        { op: 'editNote', nodeId: sourceNode.id, note: doc, placementId, beforeCursor: { placementId, start: from, end: to, target: 'note' } },
        { placementId, start: inserted.caret, end: inserted.caret, target: 'note' },
        { target: 'note', restore: target === 'note', focusSelection: { start: inserted.caret, end: inserted.caret } },
      )
      return true
    }
    const externalUrl = parseExternalUrl(rawText)
    if (externalUrl) {
      typing.current.boundary()
      if (to > from) {
        const doc = applyLink(sourceNode.note, from, to, externalUrl)
        if (!doc) return false
        const version = ++localVersion.current
        setPendingField(sourceNode.id, 'note', doc, version)
        if (target === 'note') setPendingFocus({ placementId, start: from, end: to, target: 'note' })
        commit(
          { op: 'editNote', nodeId: sourceNode.id, note: doc, placementId, beforeCursor: { placementId, start: from, end: to, target: 'note' } },
          { placementId, start: from, end: to, target: 'note' },
          { target: 'note', restore: target === 'note', focusSelection: { start: from, end: to } },
        )
        return true
      }
      const inserted = insertExternalLink(sourceNode.note, from, to, externalUrl)
      const doc = reconcileWithCurrent(inserted.doc)
      const version = ++localVersion.current
      setPendingField(sourceNode.id, 'note', doc, version)
      if (target === 'note') setPendingFocus({ placementId, start: inserted.caret, end: inserted.caret, target: 'note' })
      commit(
        { op: 'editNote', nodeId: sourceNode.id, note: doc, placementId, beforeCursor: { placementId, start: from, end: to, target: 'note' } },
        { placementId, start: inserted.caret, end: inserted.caret, target: 'note' },
        { target: 'note', restore: target === 'note', focusSelection: { start: inserted.caret, end: inserted.caret } },
      )
      return true
    }
    if (/https?:\/\//i.test(rawText)) {
      const newText = sourceNode.note.text.slice(0, from) + rawText + sourceNode.note.text.slice(to)
      const base = reconcileWithCurrent(applyTextEdit(sourceNode.note, newText, { start: from, end: to }, activeDateFormat))
      const { doc, added } = reconcileExternalLinks(base, placementsByIdRef.current, window.location.origin, {
        rangeStart: from,
        rangeEnd: from + rawText.length,
      })
      if (added.length > 0) {
        const nextCaret = from + rawText.length
        const version = ++localVersion.current
        setPendingField(sourceNode.id, 'note', doc, version)
        if (target === 'note') setPendingFocus({ placementId, start: nextCaret, end: nextCaret, target: 'note' })
        commit(
          { op: 'editNote', nodeId: sourceNode.id, note: doc, placementId, beforeCursor: { placementId, start: from, end: to, target: 'note' } },
          { placementId, start: nextCaret, end: nextCaret, target: 'note' },
          { target: 'note', restore: target === 'note', focusSelection: { start: nextCaret, end: nextCaret } },
        )
        return true
      }
    }
    return false
  }

  function applyNoteEditorSuggestion(placementId: PlacementId, nodeId: NodeId, suggestion: string, target: 'note' | 'page-note' = 'note') {
    const active = editorSuggestions
    if (!active || active.placementId !== placementId || active.target !== target) return
    const sourceNode = effectiveNodeById(nodeId)
    if (!sourceNode) return
    const noteEl = target === 'note' ? noteFor(placementId) : null
    const text = noteEl?.value ?? sourceNode.note.text
    const start = Math.max(0, Math.min(active.start, text.length))
    const end = Math.max(start, Math.min(active.end, text.length))
    const nextText = text.slice(0, start) + suggestion + text.slice(end)
    const doc = reconcileWithCurrent(applyTextEdit(sourceNode.note, nextText, { start, end }, activeDateFormat))
    const caret = start + suggestion.length
    const version = ++localVersion.current
    setPendingField(sourceNode.id, 'note', doc, version)
    setEditorSuggestions(null)
    if (target === 'note') {
      setPendingFocus({ placementId, start: caret, end: caret, target: 'note' })
    }
    commit(
      {
        op: 'editNote',
        nodeId: sourceNode.id,
        note: doc,
        placementId,
        beforeCursor: { placementId, start, end, target: 'note' },
      },
      { placementId, start: caret, end: caret, target: 'note' },
      { target: 'note', restore: target === 'note', focusSelection: { start: caret, end: caret } },
    )
  }

  function handleNoteKeyDownExtra(event: KeyboardEvent<HTMLTextAreaElement>, row: Row): boolean {
    const placementId = row.placement.id
    if (dateSuggest && dateSuggest.placementId === placementId && dateSuggest.target === 'note' && !(event.metaKey || event.ctrlKey)) {
      if ((event.key === 'Enter' && !event.shiftKey && !event.altKey) || (event.key === 'Tab' && !event.shiftKey)) {
        event.preventDefault()
        acceptDateSuggestion(dateSuggest)
        return true
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDateSuggest(null)
        return true
      }
    }
    if (picker && picker.placementId === placementId && picker.target === 'note' && !(event.metaKey || event.ctrlKey)) {
      const candidates = linkCandidates(currentNodeList(), picker.nodeId, picker.query)
      const total = pickerItemCount(candidates.length, picker.query)
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (total) {
          const delta = event.key === 'ArrowDown' ? 1 : -1
          setPicker(previous => previous ? { ...previous, active: (Math.min(previous.active, total - 1) + delta + total) % total } : previous)
        }
        return true
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const trimmed = picker.query.trim()
        if (activePickerIndex < candidates.length) {
          chooseReference(candidates[activePickerIndex])
        } else if (trimmed && activePickerIndex === candidates.length) {
          createAndLinkReference(trimmed, defaultLinkParentId)
        } else if (trimmed && activePickerIndex === candidates.length + 1) {
          setCreateLinkDest({
            placementId: picker.placementId,
            nodeId: picker.nodeId,
            tokenStart: picker.tokenStart,
            tokenEnd: picker.tokenEnd,
            title: trimmed,
            target: 'note',
          })
          setPicker(null)
        } else {
          setPicker(null)
        }
        return true
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setPicker(null)
        return true
      }
    }
    if (editorSuggestions && editorSuggestions.placementId === placementId && editorSuggestions.target === 'note' && !(event.metaKey || event.ctrlKey)) {
      const items = editorSuggestions.items
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setEditorSuggestions(null)
        return true
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (items.length) {
          const currentIndex = Math.min(editorSuggestions.index, items.length - 1)
          const step = event.key === 'ArrowDown' ? 1 : -1
          setEditorSuggestions({ ...editorSuggestions, index: (currentIndex + step + items.length) % items.length })
        }
        return true
      }
      if (((event.key === 'Enter' && !event.shiftKey && !event.altKey) || (event.key === 'Tab' && !event.shiftKey)) && items.length) {
        event.preventDefault()
        applyNoteEditorSuggestion(placementId, row.node.id, items[Math.min(editorSuggestions.index, items.length - 1)] ?? items[0], 'note')
        return true
      }
    }
    return false
  }

  function handlePageHeadingLinkQuery(target: 'page-title' | 'page-note', state: LinkQueryState | null) {
    if (!state) {
      setPicker(previous => previous?.target === target ? null : previous)
      return
    }
    const sourceNode = effectiveNodeById(state.nodeId as NodeId)
    const baseDoc = target === 'page-note' ? sourceNode?.note : sourceNode?.text
    const insideExistingRef = baseDoc?.marks.some(
      mark => mark.kind === 'reference' && mark.start <= state.tokenStart && mark.end >= state.tokenEnd,
    )
    if (insideExistingRef) {
      setPicker(previous => previous?.target === target ? null : previous)
      return
    }
    setEditorSuggestions(previous => (previous?.placementId === state.placementId && previous.target === target) ? null : previous)
    setPicker(previous => ({
      ...state,
      placementId: state.placementId as PlacementId,
      nodeId: state.nodeId as NodeId,
      target,
      active: previous && previous.placementId === state.placementId && previous.target === target && previous.query === state.query
        ? previous.active
        : 0,
    }))
  }

  function handlePageHeadingSuggest(
    placementId: PlacementId,
    nodeId: NodeId,
    target: 'page-title' | 'page-note',
    text: string,
    caret: number,
    rect: { left: number; bottom: number } | null,
  ) {
    if (!text || linkQuery(text, caret)) {
      setEditorSuggestions(previous => (previous?.placementId === placementId && previous.target === target) ? null : previous)
      return
    }
    const token = trailingToken(text.slice(0, caret))
    if (!token) {
      setEditorSuggestions(previous => (previous?.placementId === placementId && previous.target === target) ? null : previous)
      return
    }
    const items = suggestionsFor(effectiveWorkspace, token.kind, token.prefix)
      .filter(item => item.slice(1).toLowerCase() !== token.prefix.toLowerCase())
    if (!items.length) {
      setEditorSuggestions(previous => (previous?.placementId === placementId && previous.target === target) ? null : previous)
      return
    }
    const anchor = rect ?? undefined
    setEditorSuggestions(previous => {
      if (previous
        && previous.placementId === placementId
        && previous.target === target
        && previous.start === token.start
        && previous.end === token.end
        && previous.items.join('\0') === items.join('\0')) {
        return anchor ? { ...previous, rect: anchor } : previous
      }
      return { placementId, nodeId, start: token.start, end: token.end, items, index: 0, rect: anchor, target }
    })
  }

  function applyPageHeadingSuggestion(
    placementId: PlacementId,
    nodeId: NodeId,
    target: 'page-title' | 'page-note',
    suggestion: string,
  ) {
    const active = editorSuggestions
    if (!active || active.placementId !== placementId || active.target !== target) return
    const sourceNode = effectiveNodeById(nodeId)
    if (!sourceNode) return
    if (target === 'page-note') {
      applyNoteEditorSuggestion(placementId, nodeId, suggestion, 'page-note')
      return
    }
    const text = sourceNode.text.text
    const start = Math.max(0, Math.min(active.start, text.length))
    const end = Math.max(start, Math.min(active.end, text.length))
    const nextText = text.slice(0, start) + suggestion + text.slice(end)
    const doc = reconcileWithCurrent(applyTextEdit(sourceNode.text, nextText, { start, end }, activeDateFormat))
    const caret = start + suggestion.length
    const version = ++localVersion.current
    setPendingField(sourceNode.id, 'text', doc, version)
    setEditorSuggestions(null)
    commit(
      {
        op: 'editText',
        nodeId: sourceNode.id,
        text: doc,
        placementId,
        beforeCursor: { placementId, start, end, target: 'content' },
      },
      { placementId, start: caret, end: caret, target: 'content' },
      { restore: false },
    )
  }

  function handlePageHeadingKeyDownExtra(
    placementId: PlacementId,
    nodeId: NodeId,
    target: 'page-title' | 'page-note',
    event: KeyboardEvent<HTMLElement>,
  ): boolean {
    if (picker && picker.placementId === placementId && picker.target === target && !(event.metaKey || event.ctrlKey)) {
      const candidates = linkCandidates(currentNodeList(), picker.nodeId, picker.query)
      const total = pickerItemCount(candidates.length, picker.query)
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (total) {
          const delta = event.key === 'ArrowDown' ? 1 : -1
          setPicker(previous => previous ? { ...previous, active: (Math.min(previous.active, total - 1) + delta + total) % total } : previous)
        }
        return true
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const trimmed = picker.query.trim()
        if (activePickerIndex < candidates.length) {
          chooseReference(candidates[activePickerIndex])
        } else if (trimmed && activePickerIndex === candidates.length) {
          createAndLinkReference(trimmed, defaultLinkParentId)
        } else if (trimmed && activePickerIndex === candidates.length + 1) {
          setCreateLinkDest({
            placementId: picker.placementId,
            nodeId: picker.nodeId,
            tokenStart: picker.tokenStart,
            tokenEnd: picker.tokenEnd,
            title: trimmed,
            target,
          })
          setPicker(null)
        } else {
          setPicker(null)
        }
        return true
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setPicker(null)
        return true
      }
    }
    if (editorSuggestions && editorSuggestions.placementId === placementId && editorSuggestions.target === target && !(event.metaKey || event.ctrlKey)) {
      const items = editorSuggestions.items
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setEditorSuggestions(null)
        return true
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (items.length) {
          const currentIndex = Math.min(editorSuggestions.index, items.length - 1)
          const step = event.key === 'ArrowDown' ? 1 : -1
          setEditorSuggestions({ ...editorSuggestions, index: (currentIndex + step + items.length) % items.length })
        }
        return true
      }
      if (((event.key === 'Enter' && !event.shiftKey && !event.altKey) || (event.key === 'Tab' && !event.shiftKey)) && items.length) {
        event.preventDefault()
        applyPageHeadingSuggestion(placementId, nodeId, target, items[Math.min(editorSuggestions.index, items.length - 1)] ?? items[0])
        return true
      }
    }
    return false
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
        && (previous.target ?? 'content') === 'content'
        && previous.start === token.start
        && previous.end === token.end
        && previous.items.join('\0') === items.join('\0')) {
        return anchor ? { ...previous, rect: anchor } : previous
      }
      return { placementId, start: token.start, end: token.end, items, index: 0, rect: anchor, target: 'content' }
    })
  }

  function applyEditorSuggestion(row: Row, suggestion: string) {
    const active = editorSuggestions
    if (!active || active.placementId !== row.placement.id) return
    if (active.target === 'note') {
      applyNoteEditorSuggestion(row.placement.id, row.node.id, suggestion, 'note')
      return
    }
    const sourceNode = effectiveNodeById(row.node.id) ?? row.node
    const content = contentFor(row.placement.id)
    const text = content?.textContent ?? sourceNode.text.text
    const start = Math.max(0, Math.min(active.start, text.length))
    const end = Math.max(start, Math.min(active.end, text.length))
    const nextText = text.slice(0, start) + suggestion + text.slice(end)
    const doc = reconcileReferences(applyTextEdit(sourceNode.text, nextText, undefined, activeDateFormat), currentNodeList())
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
    const targetParent = current.current.placements.find(candidate => candidate.id === parentPlacementId)
    const cursor: Cursor = { placementId, start: selection.start, end: selection.end, target: 'content' }
    if (targetParent?.collapsed) {
      commit(
        {
          op: 'batch',
          commands: [
            { op: 'setCollapsed', placementId: parentPlacementId, value: false },
            { op: 'movePlacement', placementId, parentPlacementId, rank },
          ],
          beforeCursor: cursor,
        },
        cursor,
      )
      return
    }
    commit({ op: 'movePlacement', placementId, parentPlacementId, rank }, cursor)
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

  function resizeColumn(columnPlacementId: PlacementId, width: number | null, columnNodeId: NodeId) {
    const version = ++localVersion.current
    setPendingColumnWidth(columnNodeId, width, version)
    commit(
      { op: 'setColumnWidth', nodeId: columnNodeId, placementId: columnPlacementId, width },
      { placementId: null, start: 0, end: 0 },
      { restore: false },
    )
  }

  function startColumnDrag(
    event: ReactPointerEvent<HTMLElement>,
    placementId: PlacementId,
    sourceKind: 'handle' | 'bullet' = 'handle',
  ) {
    const source = event.currentTarget.closest<HTMLElement>('.board-column')
      ?? event.currentTarget.closest<HTMLElement>('[data-testid="node-row"]')
    if (!source) return
    beginPointerDrag({
      kind: 'column',
      placementId,
      source,
      event,
      thresholdPx: sourceKind === 'bullet' ? 6 : 0,
      onDragActivated: sourceKind === 'bullet'
        ? () => { suppressBulletClickRef.current = placementId }
        : undefined,
      onHoverCollapsed: targetId => actionsRef.current?.hoverExpandCollapsed(targetId),
      getMove: target => resolveDrop(current.current, placementId, target),
      onDrop: (move, selection) => actionsRef.current?.dropResolvedMove(placementId, move, selection),
      onEnd: sourceKind === 'bullet'
        ? () => {
            setTimeout(() => {
              if (suppressBulletClickRef.current === placementId) suppressBulletClickRef.current = null
            }, 0)
          }
        : undefined,
    })
  }

  function startCardBulletDrag(event: ReactPointerEvent<HTMLAnchorElement>, placementId: PlacementId) {
    const source = event.currentTarget.closest<HTMLElement>('.board-card')
      ?? event.currentTarget.closest<HTMLElement>('[data-testid="node-row"]')
    if (!source) return
    beginPointerDrag({
      kind: 'card',
      placementId,
      source,
      event,
      thresholdPx: 6,
      onDragActivated: () => {
        suppressBulletClickRef.current = placementId
      },
      onHoverCollapsed: targetId => actionsRef.current?.hoverExpandCollapsed(targetId),
      getMove: target => resolveDrop(current.current, placementId, target),
      onDrop: (move, selection) => actionsRef.current?.dropResolvedMove(placementId, move, selection),
      onEnd: () => {
        setTimeout(() => {
          if (suppressBulletClickRef.current === placementId) suppressBulletClickRef.current = null
        }, 0)
      },
    })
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
      onHoverCollapsed: targetId => actionsRef.current?.hoverExpandCollapsed(targetId),
      getMove: target => resolveDrop(current.current, placementId, target),
      onDrop: (move, selection) => actionsRef.current?.dropResolvedMove(placementId, move, selection),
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
      const multiShortcutMode = layoutModeFromShortcut(event)
      if (multiShortcutMode) {
        event.preventDefault()
        if (multiShortcutMode === 'code') batchConvertToCodeBlock()
        else if (multiShortcutMode === 'quote') batchConvertToQuoteBlock()
        else batchSetLayoutMode(multiShortcutMode)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        clearSelection()
        return
      }
      if (
        (((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey)
          || (!IS_MAC && event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey))
        && (key === 'd' || event.code === 'KeyD')
      ) {
        event.preventDefault()
        batchDuplicateSelected()
        return
      }
      if (
        event.shiftKey
        && (event.key === 'ArrowUp' || event.key === 'ArrowDown')
        && ((event.altKey && !event.metaKey && !event.ctrlKey) || (event.metaKey && !event.altKey && !event.ctrlKey))
      ) {
        event.preventDefault()
        batchReorderSelected(event.key === 'ArrowUp' ? 'up' : 'down')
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
      const total = pickerItemCount(candidates.length, picker.query)
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (total) {
          const delta = event.key === 'ArrowDown' ? 1 : -1
          setPicker(previous => previous ? { ...previous, active: (Math.min(previous.active, total - 1) + delta + total) % total } : previous)
        }
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const trimmed = picker.query.trim()
        if (activePickerIndex < candidates.length) {
          chooseReference(candidates[activePickerIndex])
        } else if (trimmed && activePickerIndex === candidates.length) {
          createAndLinkReference(trimmed, defaultLinkParentId)
        } else if (trimmed && activePickerIndex === candidates.length + 1) {
          setCreateLinkDest({
            placementId: picker.placementId,
            nodeId: picker.nodeId,
            tokenStart: picker.tokenStart,
            tokenEnd: picker.tokenEnd,
            title: trimmed,
          })
          setPicker(null)
        } else {
          setPicker(null)
        }
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setPicker(null)
        return
      }
    }

    if (dateSuggest && dateSuggest.placementId === placement.id && !(event.metaKey || event.ctrlKey)) {
      if ((event.key === 'Tab' || event.key === 'Enter') && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        acceptDateSuggestion(dateSuggest)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDateSuggest(null)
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

    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key === 'Backspace' && selectedIdsRef.current.size === 0) {
      event.preventDefault()
      removeOccurrence(row)
      return
    }

    if (
      (((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey)
        || (!IS_MAC && event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey))
      && (key === 'd' || event.code === 'KeyD')
    ) {
      event.preventDefault()
      duplicateRow(row)
      return
    }

    if (
      !event.shiftKey
      && ((event.ctrlKey && event.metaKey && !event.altKey) || (event.altKey && event.ctrlKey && !event.metaKey))
      && (key === 'm' || event.code === 'KeyM')
    ) {
      event.preventDefault()
      setMovePicker(row)
      return
    }

    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && (key === 'a' || event.code === 'KeyA')) {
      const allTextSelected = currentText.length === 0
        || (selection.start === 0 && selection.end >= currentText.length)
      if (allTextSelected) {
        event.preventDefault()
        const parentId = placement.parentPlacementId ?? effectiveWorkspace.rootPlacementId
        const siblingRows = displayRows.filter(
          candidate => (candidate.placement.parentPlacementId ?? effectiveWorkspace.rootPlacementId) === parentId,
        )
        const targetRows = siblingRows.length > 0 ? siblingRows : displayRows
        if (targetRows.length > 0) {
          window.getSelection()?.removeAllRanges()
          selectionAnchorRef.current = targetRows[0].placement.id
          setSelectedIds(new Set(targetRows.map(r => r.placement.id)))
        }
        return
      }
    }

    if (
      event.shiftKey
      && (event.key === 'ArrowUp' || event.key === 'ArrowDown')
      && ((event.altKey && !event.metaKey && !event.ctrlKey) || (event.metaKey && !event.altKey && !event.ctrlKey))
    ) {
      event.preventDefault()
      const latest = effectiveWorkspace
      const parentId = placement.parentPlacementId ?? latest.rootPlacementId
      const siblings = children(latest, parentId)
      const index = siblings.findIndex(sibling => sibling.id === placement.id)
      if (index < 0) return
      if (event.key === 'ArrowUp' && index > 0) {
        const before = siblings[index - 2]?.rank
        const after = siblings[index - 1]?.rank
        movePlacement(placement.id, parentId, rankBetween(before, after), selection)
      } else if (event.key === 'ArrowDown' && index < siblings.length - 1) {
        const before = siblings[index + 1]?.rank
        const after = siblings[index + 2]?.rank
        movePlacement(placement.id, parentId, rankBetween(before, after), selection)
      }
      return
    }

    if (
      (event.metaKey || event.ctrlKey)
      && !event.shiftKey
      && !event.altKey
      && (event.key === 'ArrowUp' || event.key === 'ArrowDown')
    ) {
      event.preventDefault()
      const hasKids = children(effectiveWorkspace, placement.id).length > 0
      if (hasKids) {
        const wantCollapsed = event.key === 'ArrowUp'
        if (placement.collapsed !== wantCollapsed) {
          commit(
            { op: 'setCollapsed', placementId: placement.id, value: wantCollapsed },
            { placementId: placement.id, start: selection.start, end: selection.end, target: 'content' },
            { focusSelection: { start: selection.start, end: selection.end } },
          )
        }
      }
      return
    }

    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && (event.key === ' ' || event.code === 'Space')) {
      event.preventDefault()
      const hasKids = children(effectiveWorkspace, placement.id).length > 0
      if (hasKids) {
        commit(
          { op: 'setCollapsed', placementId: placement.id, value: !placement.collapsed },
          { placementId: placement.id, start: selection.start, end: selection.end, target: 'content' },
          { focusSelection: { start: selection.start, end: selection.end } },
        )
      }
      return
    }

    if (
      !event.shiftKey
      && (
        (event.altKey && !event.metaKey && !event.ctrlKey && (event.key === 'ArrowRight' || event.key === '.' || event.code === 'Period'))
        || (event.metaKey && !event.ctrlKey && !event.altKey && (event.key === '.' || event.code === 'Period'))
      )
    ) {
      event.preventDefault()
      go(placement.id)
      return
    }
    if (
      !event.shiftKey
      && (
        (event.altKey && !event.metaKey && !event.ctrlKey && (event.key === 'ArrowLeft' || event.key === ',' || event.code === 'Comma'))
        || (event.metaKey && !event.ctrlKey && !event.altKey && (event.key === ',' || event.code === 'Comma'))
      )
    ) {
      if (root !== workspace.rootPlacementId) {
        event.preventDefault()
        go(rootPlacement?.parentPlacementId ?? workspace.rootPlacementId)
      }
      return
    }

    const shortcutMode = layoutModeFromShortcut(event)
    if (shortcutMode) {
      event.preventDefault()
      if (shortcutMode === 'code') {
        toggleCodeBlockRow(row)
      } else if (shortcutMode === 'list') {
        setRowLayoutMode(row, 'list')
      } else {
        setRowLayoutMode(row, node.layoutMode === shortcutMode ? 'list' : shortcutMode)
      }
      return
    }

    if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && (key === 'h' || event.code === 'KeyH')) {
      if (node.layoutMode === 'code') return
      event.preventDefault()
      if (selection.end > selection.start) {
        const lastColor = lastHighlightColorRef.current
        const activeHl = activeColorInRange(node.text, 'highlight', selection.start, selection.end)
        const nextColor = activeHl === lastColor ? null : lastColor
        applyColorSelection(
          { placementId: placement.id, nodeId: node.id, start: selection.start, end: selection.end },
          'highlight',
          nextColor,
        )
      }
      return
    }

    const isStrikeShortcut = ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && (key === 'x' || event.code === 'KeyX'))
      || (event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey && (event.code === 'Digit5' || event.key === '5' || event.key === '%'))

    if (
      isStrikeShortcut
      || ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && ['b', 'i', 'u'].includes(key))
      || ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && key === 'c')
    ) {
      if (node.layoutMode === 'code') return
      event.preventDefault()
      const kind: FormatKind = isStrikeShortcut
        ? 'strike'
        : key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'u' ? 'underline' : 'code'
      if (selection.start === selection.end) {
        const prev = pendingFormatsRef.current
        const nextStates = prev && prev.placementId === placement.id && prev.offset === selection.start
          ? new Map(prev.states)
          : new Map<FormatKind, boolean>()
        const currentlyOn = nextStates.has(kind)
          ? nextStates.get(kind)!
          : (selection.start > 0 && hasActiveFormat(node.text, kind, selection.start - 1, selection.start))
        nextStates.set(kind, !currentlyOn)
        pendingFormatsRef.current = { placementId: placement.id, offset: selection.start, states: nextStates }
        return
      }
      pendingFormatsRef.current = null
      applyFormat({ placementId: placement.id, nodeId: node.id, start: selection.start, end: selection.end }, kind)
      return
    }
    if (event.key === 'Enter' && event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      if (node.layoutMode === 'quote') {
        const nextText = currentText.slice(0, selection.start) + '\n' + currentText.slice(selection.end)
        const nextOffset = selection.start + 1
        const el = contentFor(placement.id)
        if (el) syncPlainContentDom(el, nextText, true)
        restoreCaret(placement.id, nextOffset, nextOffset)
        handleTextInput(placement.id, node, nextText, selection, { start: nextOffset, end: nextOffset })
        return
      }
      openNote(placement.id, node)
      return
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      if (!node.completedAt && !showCompleted) {
        showToast(IS_MAC ? 'Completed item hidden (⌘O to show)' : 'Completed item hidden (Ctrl+O to show)')
      }
      commit({ op: 'toggleCompleted', nodeId: node.id }, { placementId: placement.id, start: selection.start, end: selection.start, target: 'content' })
      return
    }
    if (node.layoutMode === 'code') {
      const replaceCodeText = (nextText: string, nextStart: number, nextEnd = nextStart) => {
        const el = contentFor(placement.id)
        if (el) syncPlainContentDom(el, nextText, true)
        restoreCaret(placement.id, nextStart, nextEnd)
        handleTextInput(placement.id, node, nextText, selection, { start: nextStart, end: nextEnd })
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
          const newPlacementId = shortId() as PlacementId
          const newNodeId = shortId() as NodeId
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
            {
              op: 'batch',
              commands: [
                { op: 'editText', nodeId: node.id, text: trimmedDoc, placementId: placement.id },
                { op: 'splitPlacement', placementId: placement.id, offset: trimmed.length, parentPlacementId: parentId, rank, newNodeId, newPlacementId },
              ],
              beforeCursor: { placementId: placement.id, start: currentText.length, end: currentText.length, target: 'content' },
            },
            { placementId: newPlacementId, start: 0, end: 0, target: 'content' },
            { restore: false, splitPlacementId: newPlacementId },
          )
          return
        }
        const nextText = currentText.slice(0, selection.start) + '\n' + currentText.slice(selection.end)
        replaceCodeText(nextText, selection.start + 1)
        return
      }
      if (event.key === 'Tab') {
        event.preventDefault()
        if (!event.shiftKey && selection.start === selection.end) {
          const nextText = currentText.slice(0, selection.start) + '  ' + currentText.slice(selection.end)
          replaceCodeText(nextText, selection.start + 2)
          return
        }
        const blockStart = currentText.lastIndexOf('\n', Math.max(0, selection.start - 1)) + 1
        const selEndProbe = selection.end > selection.start && currentText[selection.end - 1] === '\n'
          ? selection.end - 1
          : selection.end
        const nextNl = currentText.indexOf('\n', selEndProbe)
        const blockEnd = nextNl >= 0 ? nextNl : currentText.length
        const blockLines = currentText.slice(blockStart, blockEnd).split('\n')
        let firstDelta = 0
        let totalDelta = 0
        const updatedLines = blockLines.map((line, idx) => {
          if (!event.shiftKey) {
            if (idx === 0) firstDelta = 2
            totalDelta += 2
            return '  ' + line
          }
          const remove = line.startsWith('  ') ? 2 : (line.startsWith(' ') || line.startsWith('\t') ? 1 : 0)
          if (idx === 0) firstDelta = -remove
          totalDelta -= remove
          return line.slice(remove)
        })
        if (totalDelta === 0) return
        const nextText = currentText.slice(0, blockStart) + updatedLines.join('\n') + currentText.slice(blockEnd)
        const nextStart = Math.max(blockStart, selection.start + firstDelta)
        const nextEnd = Math.max(nextStart, selection.end + totalDelta)
        replaceCodeText(nextText, nextStart, nextEnd)
        return
      }
      if (event.key === 'Backspace' && selection.start === 0 && selection.end === 0 && !currentText) {
        event.preventDefault()
        const version = ++localVersion.current
        setPendingLayoutMode(node.id, 'list', version)
        commit(
          { op: 'setLayoutMode', nodeId: node.id, layoutMode: 'list' },
          { placementId: placement.id, start: 0, end: 0, target: 'content' },
        )
        return
      }
      if (event.key === 'ArrowUp' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && currentText.slice(0, selection.start).includes('\n')) {
        return
      }
      if (event.key === 'ArrowDown' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && currentText.slice(selection.end).includes('\n')) {
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      const selStart = selection.start
      const selEnd = selection.end
      const text = currentText || node.text.text
      const latest = effectiveWorkspace
      const parentOfPlacement = placement.parentPlacementId ?? latest.rootPlacementId
      const ownSiblings = children(latest, parentOfPlacement)
      const ownIndex = ownSiblings.findIndex(sibling => sibling.id === placement.id)

      if (!text && RESET_ON_EMPTY_ENTER.has(node.layoutMode)) {
        const version = ++localVersion.current
        setPendingLayoutMode(node.id, 'list', version)
        setPendingFocus({ placementId: placement.id, start: 0, end: 0, target: 'content' })
        commit(
          { op: 'setLayoutMode', nodeId: node.id, layoutMode: 'list' },
          { placementId: placement.id, start: 0, end: 0, target: 'content' },
          { focusSelection: { start: 0, end: 0 } },
        )
        return
      }

      if (node.layoutMode === 'quote') {
        if (selStart === selEnd && selStart === text.length && text.endsWith('\n')) {
          const rawDoc = node.text.text === text ? node.text : applyTextEdit(node.text, text)
          const [trimmedDoc] = splitRichText(rawDoc, text.length - 1)
          const el = contentFor(placement.id)
          if (el) syncPlainContentDom(el, trimmedDoc.text, false)
          const version = ++localVersion.current
          setPendingField(node.id, 'text', trimmedDoc, version)
          const hasChildren = children(latest, placement.id).length > 0
          const parentId = placement.collapsed || !hasChildren ? parentOfPlacement : placement.id
          const siblings = children(latest, parentId)
          const idx = siblings.findIndex(sibling => sibling.id === placement.id)
          const beforeRank = parentId === placement.id ? undefined : siblings[idx]?.rank
          const afterRank = parentId === placement.id ? siblings[0]?.rank : siblings[idx + 1]?.rank
          const rank = rankBetween(beforeRank, afterRank)
          const newPlacementId = shortId() as PlacementId
          const newNodeId = shortId() as NodeId
          const optimisticSplit: OptimisticSplit = {
            newPlacementId,
            newNodeId,
            sourcePlacementId: placement.id,
            sourceNodeId: node.id,
            parentPlacementId: parentId,
            rank,
            offset: trimmedDoc.text.length,
            version,
            leftDoc: trimmedDoc,
            rightDoc: { text: '', marks: [] },
            newLayoutMode: 'list',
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
            {
              op: 'batch',
              commands: [
                { op: 'editText', nodeId: node.id, text: trimmedDoc, placementId: placement.id },
                { op: 'splitPlacement', placementId: placement.id, offset: trimmedDoc.text.length, parentPlacementId: parentId, rank, newNodeId, newPlacementId, newLayoutMode: 'list' },
              ],
              beforeCursor: { placementId: placement.id, start: text.length, end: text.length, target: 'content' },
            },
            { placementId: newPlacementId, start: 0, end: 0, target: 'content' },
            { restore: false, splitPlacementId: newPlacementId },
          )
          return
        }
        const nextText = text.slice(0, selStart) + '\n' + text.slice(selEnd)
        const nextOffset = selStart + 1
        const el = contentFor(placement.id)
        if (el) syncPlainContentDom(el, nextText, true)
        restoreCaret(placement.id, nextOffset, nextOffset)
        handleTextInput(placement.id, node, nextText, selection, { start: nextOffset, end: nextOffset })
        return
      }

      if (selStart === 0 && selEnd === 0 && text.length > 0) {
        const beforeRank = ownIndex > 0 ? ownSiblings[ownIndex - 1]?.rank : undefined
        const rank = rankBetween(beforeRank, placement.rank)
        commit(
          { op: 'createPlacement', parentPlacementId: parentOfPlacement, rank, text: { text: '', marks: [] } },
          { placementId: placement.id, start: 0, end: 0, target: 'content' },
          { restore: true, focusSelection: { start: 0, end: 0 } },
        )
        return
      }

      const rawDoc = node.text.text === text ? node.text : applyTextEdit(node.text, text)
      const hasRangeSelection = selEnd > selStart
      const workingText = hasRangeSelection ? text.slice(0, selStart) + text.slice(selEnd) : text
      const workingDoc = hasRangeSelection
        ? reconcileReferences(applyTextEdit(rawDoc, workingText, { start: selStart, end: selEnd }), currentNodeList())
        : rawDoc
      const offset = selStart
      const hasChildren = children(latest, placement.id).length > 0
      const atEnd = offset === workingText.length
      const parentId = placement.collapsed || !hasChildren || !atEnd ? parentOfPlacement : placement.id
      const siblings = children(latest, parentId)
      const index = siblings.findIndex(sibling => sibling.id === placement.id)
      const before = parentId === placement.id ? undefined : siblings[index]?.rank
      const after = parentId === placement.id ? siblings[0]?.rank : siblings[index + 1]?.rank
      const rank = rankBetween(before, after)
      const newPlacementId = shortId() as PlacementId
      const newNodeId = shortId() as NodeId
      const newLayoutMode: LayoutMode =
        node.layoutMode === 'todo' || node.layoutMode === 'numbered' || node.layoutMode === 'paragraph'
          ? node.layoutMode
          : 'list'
      const [leftDoc, rightDoc] = splitRichText(workingDoc, offset)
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
        newLayoutMode,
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
      if (hasRangeSelection) {
        commit(
          {
            op: 'batch',
            commands: [
              { op: 'editText', nodeId: node.id, text: workingDoc, placementId: placement.id },
              { op: 'splitPlacement', placementId: placement.id, offset, parentPlacementId: parentId, rank, newNodeId, newPlacementId, newLayoutMode },
            ],
            beforeCursor: { placementId: placement.id, start: selStart, end: selEnd, target: 'content' },
          },
          { placementId: newPlacementId, start: 0, end: 0, target: 'content' },
          { restore: false, splitPlacementId: newPlacementId },
        )
      } else {
        commit(
          { op: 'splitPlacement', placementId: placement.id, offset, parentPlacementId: parentId, rank, newNodeId, newPlacementId, newLayoutMode },
          { placementId: placement.id, start: offset, end: offset, target: 'content' },
          { restore: false, splitPlacementId: newPlacementId },
        )
      }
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
        if (parentId === root) return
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
    if (
      (event.key === 'Backspace' || event.key === 'Delete')
      && node.layoutMode !== 'code'
      && !(IS_MAC ? event.metaKey || event.ctrlKey : event.metaKey || event.altKey)
    ) {
      const dateRanges = dateMarksOf(node.text.marks)
      if (dateRanges.length > 0) {
        const wordDelete = IS_MAC ? event.altKey : event.ctrlKey
        const deleteRange = atomicDateDeletionRange(
          node.text.text,
          dateRanges,
          selection.start,
          selection.end,
          event.key,
          wordDelete,
        )
        if (deleteRange) {
          event.preventDefault()
          const newText = node.text.text.slice(0, deleteRange.start) + node.text.text.slice(deleteRange.end)
          const doc = reconcileReferences(
            applyTextEdit(node.text, newText, deleteRange, activeDateFormat, activeTimeFormat),
            currentNodeList(),
          )
          const version = ++localVersion.current
          const el = contentFor(placement.id)
          if (el) {
            syncPlainContentDom(el, doc.text, false)
            restoreCaret(placement.id, deleteRange.start, deleteRange.start)
          }
          setDateSuggest(null)
          setPendingField(node.id, 'text', doc, version)
          setPendingFocus({ placementId: placement.id, start: deleteRange.start, end: deleteRange.start, target: 'content' })
          commit(
            {
              op: 'editText',
              nodeId: node.id,
              text: doc,
              placementId: placement.id,
              beforeCursor: { placementId: placement.id, start: selection.start, end: selection.end, target: 'content' },
            },
            { placementId: placement.id, start: deleteRange.start, end: deleteRange.start, target: 'content' },
            { restore: false },
          )
          return
        }
      }
    }
    if (event.key === 'Delete' && selection.start === selection.end && node.layoutMode !== 'code') {
      if (selection.start === currentText.length) {
        const index = displayRows.findIndex(candidate => candidate.placement.id === placement.id)
        const nextRow = index >= 0 ? displayRows[index + 1] : undefined
        if (nextRow) {
          const latest = effectiveWorkspace
          const nextHasChildren = children(latest, nextRow.placement.id).length > 0
          const nextNode = effectiveNodeById(nextRow.node.id) ?? nextRow.node
          if (!nextHasChildren && nextNode.layoutMode !== 'code' && nextRow.node.id !== node.id) {
            event.preventDefault()
            commit(
              {
                op: 'mergePlacement',
                placementId: nextRow.placement.id,
                targetPlacementId: placement.id,
                beforeCursor: { placementId: placement.id, start: currentText.length, end: currentText.length, target: 'content' },
              },
              { placementId: placement.id, start: currentText.length, end: currentText.length, target: 'content' },
            )
            return
          }
        }
      }
    }
    if (event.key === 'Backspace' && selection.start === 0 && selection.end === 0) {
      event.preventDefault()
      if (REVERT_ON_BACKSPACE.has(node.layoutMode)) {
        const version = ++localVersion.current
        setPendingLayoutMode(node.id, 'list', version)
        setPendingFocus({ placementId: placement.id, start: 0, end: 0, target: 'content' })
        commit(
          { op: 'setLayoutMode', nodeId: node.id, layoutMode: 'list' },
          { placementId: placement.id, start: 0, end: 0, target: 'content' },
          { focusSelection: { start: 0, end: 0 } },
        )
        return
      }
      const list = displayRows
      const index = list.findIndex(candidate => candidate.placement.id === placement.id)
      const previous = list[index - 1]
      const latest = effectiveWorkspace
      const hasChildren = children(latest, placement.id).length > 0
      if (previous && !hasChildren) {
        const previousNode = effectiveNodeById(previous.node.id) ?? previous.node
        if (!node.text.text) {
          commit(
            {
              op: 'deletePlacement',
              placementId: placement.id,
              mode: 'location',
              beforeCursor: { placementId: placement.id, start: 0, end: 0, target: 'content' },
            },
            { placementId: previous.placement.id, start: previousNode.text.text.length, end: previousNode.text.text.length, target: 'content' },
          )
        } else if (previousNode.layoutMode !== 'code' && node.layoutMode !== 'code' && previous.node.id !== node.id) {
          const joinOffset = previousNode.text.text.length
          commit(
            {
              op: 'mergePlacement',
              placementId: placement.id,
              targetPlacementId: previous.placement.id,
              beforeCursor: { placementId: placement.id, start: 0, end: 0, target: 'content' },
            },
            { placementId: previous.placement.id, start: joinOffset, end: joinOffset, target: 'content' },
          )
        }
      }
      return
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') && pendingFormatsRef.current?.placementId === placement.id) {
      pendingFormatsRef.current = null
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.metaKey && !event.ctrlKey && !event.altKey && node.layoutMode !== 'code') {
      const dateRanges = dateMarksOf(node.text.marks)
      if (dateRanges.length > 0) {
        const dir = event.key === 'ArrowLeft' ? 'left' : 'right'
        if (!event.shiftKey && selection.start === selection.end) {
          const jumped = stepOffsetAcrossDate(dateRanges, selection.start, dir)
          if (jumped !== null) {
            event.preventDefault()
            restoreCaret(placement.id, jumped, jumped)
            return
          }
        } else if (event.shiftKey) {
          const directed = directedSelectionOffset()
          const jumped = stepOffsetAcrossDate(dateRanges, directed.focus, dir)
          if (jumped !== null) {
            event.preventDefault()
            restoreDirectedSelection(placement.id, directed.anchor, jumped)
            return
          }
        }
      }
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (event.key === 'ArrowLeft' && selection.start === 0 && selection.end === 0) {
        const index = displayRows.findIndex(candidate => candidate.placement.id === placement.id)
        const previous = index > 0 ? displayRows[index - 1] : undefined
        if (previous) {
          event.preventDefault()
          if (selectedIdsRef.current.size > 0) clearSelection()
          const prevNote = noteFor(previous.placement.id)
          if (prevNote) {
            restoreNoteCaret(previous.placement.id, prevNote.value.length, prevNote.value.length)
            return
          }
          const prevText = (effectiveNodeById(previous.node.id) ?? previous.node).text.text
          restoreCaret(previous.placement.id, prevText.length, prevText.length)
        }
        return
      }
      if (event.key === 'ArrowRight' && selection.start === currentText.length && selection.end === currentText.length) {
        const ownNote = noteFor(placement.id)
        if (ownNote) {
          event.preventDefault()
          if (selectedIdsRef.current.size > 0) clearSelection()
          restoreNoteCaret(placement.id, 0, 0)
          return
        }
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
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (pendingFormatsRef.current?.placementId === placement.id) pendingFormatsRef.current = null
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
        const edge = event.key === 'ArrowUp' ? 'first' : 'last'
        if (!isCaretOnVisualEdge(event.currentTarget, edge)) return
        event.preventDefault()
        if (selectedIdsRef.current.size > 0) clearSelection()
        const column = (node.layoutMode === 'code' || node.layoutMode === 'quote')
          ? selection.start - (currentText.lastIndexOf('\n', Math.max(0, selection.start - 1)) + 1)
          : selection.start
        const nextNode = effectiveNodeById(next.node.id) ?? next.node
        const nextText = nextNode.text.text
        let targetOffset = Math.min(column, nextText.length)
        if (nextNode.layoutMode === 'code' || nextNode.layoutMode === 'quote') {
          if (event.key === 'ArrowUp') {
            const lastNl = nextText.lastIndexOf('\n')
            const lastLineStart = lastNl >= 0 ? lastNl + 1 : 0
            targetOffset = lastLineStart + Math.min(column, nextText.length - lastLineStart)
          } else {
            const firstNl = nextText.indexOf('\n')
            const firstLineEnd = firstNl >= 0 ? firstNl : nextText.length
            targetOffset = Math.min(column, firstLineEnd)
          }
        } else {
          targetOffset = snapOffsetOutOfDate(dateMarksOf(nextNode.text.marks), targetOffset, 'nearest')
        }
        restoreCaret(next.placement.id, targetOffset, targetOffset)
      }
    }
  }

  function renderNodeRowWithContext(
    row: Row,
    chrome: NodeRowChrome = {},
    paneCtx?: {
      searchQuery: Query
      hits?: ReadonlySet<PlacementId>
      numberedIndices: ReadonlyMap<PlacementId, number>
    },
  ) {
    const suggestionState = editorSuggestions?.placementId === row.placement.id
      && (editorSuggestions.target === 'content' || editorSuggestions.target === 'note' || !editorSuggestions.target)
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
    const rowSearchQuery = paneCtx ? paneCtx.searchQuery : parsedQuery
    const rowSearchHit = paneCtx ? (paneCtx.hits?.has(row.placement.id) ?? false) : (filtered?.hits.has(row.placement.id) ?? false)
    const rowNumberedIndex = paneCtx ? paneCtx.numberedIndices.get(row.placement.id) : numberedIndices.get(row.placement.id)
    return <NodeRow
      key={row.placement.id}
      row={row}
      workspace={effectiveWorkspace}
      nodes={effectiveNodes}
      placementsById={derived.index.placements}
      placementByNode={placementByNode}
      tagColors={tagColors}
      displayDoc={displayDoc}
      hasChildren={(derived.childCounts.get(row.placement.id) ?? 0) > 0}
      numberedIndex={rowNumberedIndex}
      dateFormat={activeDateFormat}
      timeFormat={activeTimeFormat}
      imageThumbnailSize={activeImageThumbnailSize}
      occurrenceCount={occurrenceCount}
      isMirrorRoot={isMirrorRoot}
      selected={selectedIds.has(row.placement.id)}
      attachments={attachmentsByNode.get(row.node.id) ?? EMPTY_ATTACHMENTS}
      backlinks={backlinksByNode.get(row.node.id) ?? EMPTY_BACKLINKS}
      noteOpen={openNotes.has(row.placement.id)}
      searchQuery={rowSearchQuery}
      searchHit={rowSearchHit}
      chrome={chrome}
      mirrorMenuOpen={mirrorMenuFor === row.placement.id}
      suggestions={suggestionState}
      {...rowHandlers}
    />
  }

  function renderNodeRow(row: Row, chrome: NodeRowChrome = {}) {
    return renderNodeRowWithContext(row, chrome)
  }

  renderNodeRowRef.current = renderNodeRow
  actionsRef.current = {
    toggleCollapse: placementId => {
      const latest = current.current
      const target = latest.placements.find(placement => placement.id === placementId)
      if (target) {
        const now = Date.now()
        if (!lastToggleRef.current || lastToggleRef.current.placementId !== placementId || (now - lastToggleRef.current.at) > 450) {
          lastToggleRef.current = { placementId, prevCollapsed: target.collapsed, at: now }
        }
        commit({ op: 'setCollapsed', placementId, value: !target.collapsed })
      }
    },
    zoom: placementId => {
      if (suppressBulletClickRef.current === placementId) {
        suppressBulletClickRef.current = null
        return
      }
      suppressBulletClickRef.current = null
      go(placementId)
    },
    openInPane: placementId => openPlacementInNewPane(placementId),
    openSettings: () => setSettingsOpen(true),
    toggleMirrorMenu: placementId => setMirrorMenuFor(previous => previous === placementId ? null : placementId),
    createMirror: openMirrorPicker,
    copyMirror: copyMirrorToClipboard,
    detachMirror: detachMirrorRow,
    removeOccurrence,
    deleteAllMirrors: confirmDeleteAll,
    duplicateRow,
    expandCollapseAll,
    sortChildrenRow,
    exportRow,
    toggleTemplateTag,
    instantiateTemplateFromRow,
    openMirrorLocations: row => {
      setMirrorMenuFor(null)
      setMirrorLocationsFor(row)
    },
    openLinkPopover: (placementId, nodeId, mark, rect) => setLinkPopover({ placementId, nodeId, mark, rect }),
    toggleCompleteRow: row => {
      setMirrorMenuFor(null)
      if (selectedIdsRef.current.size > 1 && selectedIdsRef.current.has(row.placement.id)) {
        batchCompleteSelected()
        return
      }
      const currentNode = effectiveNodeById(row.node.id) ?? row.node
      if (!currentNode.completedAt && !showCompleted) {
        showToast(IS_MAC ? 'Completed item hidden (⌘O to show)' : 'Completed item hidden (Ctrl+O to show)')
      }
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
    setRowLayoutMode,
    setCodeLanguage: (nodeId, codeLanguage) => {
      const version = ++localVersion.current
      setPendingCodeLanguage(nodeId, codeLanguage, version)
      commit(
        { op: 'setCodeLanguage', nodeId, codeLanguage },
        { placementId: null, start: 0, end: 0, target: 'content' },
        { restore: false },
      )
    },
    openDatePickerForRow,
    addNoteRow: row => {
      setMirrorMenuFor(null)
      openNote(row.placement.id, effectiveNodeById(row.node.id) ?? row.node)
    },
    openMovePicker: row => {
      setMirrorMenuFor(null)
      setMovePicker(row)
    },
    openMovePickerForFocused: () => {
      const activeEl = document.activeElement instanceof Element ? document.activeElement : null
      const activePid = (activeEl?.closest<HTMLElement>('[data-placement-id]')?.dataset.placementId as PlacementId | undefined)
        ?? editingPlacementId
        ?? lastOutlineFocusRef.current
      if (!activePid) return
      const focusedRow = displayRows.find(r => r.placement.id === activePid)
      if (focusedRow) setMovePicker(focusedRow)
    },
    moveToDateQuick: (row, kind) => {
      const iso = resolveCalendarQuickDate(kind, new Date(), activeWeekStart)
      movePlacementsToCalendarDate([row.placement.id], iso)
    },
    openMoveToDatePicker: (row, rect) => {
      setMoveToDateTarget({ placementIds: [row.placement.id], rect })
    },
    bulletPointerDown: startBulletDrag,
    uploadFileRequest: requestUploadForNode,
    uploadFiles: (nodeId, files, position, placementId) => { void uploadFilesToNode(nodeId, files, position, placementId) },
    pasteClipboard: handlePasteClipboard,
    pasteStructured: handlePasteStructured,
    pasteLines: handlePasteLines,
    pasteText: handlePasteText,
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
    rowFocus: placementId => {
      const focusedPaneId = activePaneIdForElement(document.activeElement)
      if (focusedPaneId && focusedPaneId !== activePaneIdRef.current) {
        activatePane(focusedPaneId)
      }
      focusVersionRef.current += 1
      lastOutlineFocusRef.current = placementId
      setEditingPlacementId(placementId)
    },
    rowBlur: placementId => setEditingPlacementId(previous => previous === placementId ? null : previous),
    toggleTag: toggleTagFilter,
    openTagColor: (tag, rect) => setTagColorMenu({ tag, rect }),
    editDate: (placementId, nodeId, mark, rect) => {
      setDateSuggest(null)
      fetchFoundDates().then(setFoundDates).catch(() => {})
      setDatePicker({ mode: 'edit', placementId, nodeId, mark, rect })
    },
    searchDate: searchDateTag,
    removeDate: removeDateTag,
    noteChange: handleNoteInput,
    noteExit: (placementId, node) => closeNote(placementId, node),
    noteNavigate: navigateFromNote,
    noteBlur: blurNote,
    noteFormat: handleNoteFormat,
    noteColorLast: handleNoteColorLast,
    noteRequestLink: () => setLinkTriggerToken(previous => previous + 1),
    noteLinkQuery: handleNoteLinkQuery,
    noteSuggest: handleNoteSuggest,
    notePasteText: (placementId, node, value, selection) => handleNotePasteText(placementId, node, value, selection, 'note'),
    noteKeyDownExtra: handleNoteKeyDownExtra,
    openNoteLinkPopover: (placementId, nodeId, mark, rect) => setLinkPopover({ placementId, nodeId, mark, rect, target: 'note' }),
    noteDateQuery: handleNoteDateQuery,
    editNoteDate: (placementId, nodeId, mark, rect) => {
      setDateSuggest(null)
      fetchFoundDates().then(setFoundDates).catch(() => {})
      setDatePicker({ mode: 'edit', placementId, nodeId, mark, rect, target: 'note' })
    },
    removeNoteDate: (placementId, nodeId, mark) => removeDateTag(placementId, nodeId, mark, 'note'),
    navigate: navigateToLink,
    navigateDeepLink,
    copyInternalLink,
    openBacklinkSource,
    editBacklink: handleEditBacklink,
    suggestionPick: pickSuggestion,
    suggestionHover: (placementId, index) => setEditorSuggestions(previous => previous && previous.placementId === placementId ? { ...previous, index } : previous),
    dragStart: startDrag,
    addChild,
    resizeColumn,
    startColumnDrag,
    startCardBulletDrag,
    movePlacement,
    dropResolvedMove,
    hoverExpandCollapsed,
    batchCompleteSelected,
    batchToggleFormat,
    batchIndentSelected,
    batchOutdentSelected,
    batchReorderSelected,
    batchDuplicateSelected,
    batchMirrorSelected,
    batchExpandAllSelected,
    batchCollapseAllSelected,
    batchExportSelected,
    batchConvertToCodeBlock,
    batchConvertToQuoteBlock,
    batchSetLayoutMode,
    batchDeleteSelected,
    clearSelection,
    zoomHome: () => {
      if (root !== workspace.rootPlacementId) go(workspace.rootPlacementId)
    },
    zoomOut: () => {
      if (root !== workspace.rootPlacementId) {
        go(rootPlacement?.parentPlacementId ?? workspace.rootPlacementId)
      }
    },
    zoomSiblingPage: direction => {
      if (root === workspace.rootPlacementId || !rootPlacement?.parentPlacementId) return
      const siblings = children(effectiveWorkspace, rootPlacement.parentPlacementId).filter(sibling => {
        const siblingNode = sibling.nodeId ? effectiveNodes.get(sibling.nodeId) : undefined
        return Boolean(siblingNode && (showCompleted || !siblingNode.completedAt))
      })
      const idx = siblings.findIndex(s => s.id === root)
      if (idx < 0) return
      const target = direction === 'prev' ? siblings[idx - 1] : siblings[idx + 1]
      if (target) go(target.id)
    },
    focusSiblingRow: direction => {
      const activeEl = document.activeElement instanceof Element ? document.activeElement : null
      const activePid = (activeEl?.closest<HTMLElement>('[data-placement-id]')?.dataset.placementId as PlacementId | undefined)
        ?? editingPlacementId
        ?? lastOutlineFocusRef.current
      if (!activePid) return
      const rows = displayRows
      const currentIdx = rows.findIndex(r => r.placement.id === activePid)
      if (currentIdx < 0) return
      const currentRow = rows[currentIdx]
      const targetParent = currentRow.placement.parentPlacementId
      const step = direction === 'prev' ? -1 : 1
      for (let i = currentIdx + step; i >= 0 && i < rows.length; i += step) {
        if (rows[i].placement.parentPlacementId === targetParent) {
          const targetRow = rows[i]
          const offset = Math.min(selectionOffset().start, targetRow.node.text.text.length)
          restoreCaret(targetRow.placement.id, offset, offset)
          return
        }
      }
    },
    toggleShowCompleted: () => {
      setShowCompleted(previous => {
        const next = !previous
        saveShowCompleted(next)
        return next
      })
    },
    toggleStarPage: () => { void toggleStarPage() },
    toggleSidebar: () => setSidebarOpenPersisted(!sidebarOpenRef.current),
    openCalendarToday: () => openCalendarToday(activePaneIdRef.current),
    splitNewPane: () => splitNewPane(),
    focusOrOpenPane: paneNumber => focusOrOpenPaneByNumber(paneNumber),
    openFocusedInPane: paneNumber => openFocusedInPaneByNumber(paneNumber),
    closeActivePane: () => closePane(activePaneIdRef.current),
    returnFocusToOutline: () => {
      const preferredId = lastOutlineFocusRef.current
      const rows = baseRows
      const target = (preferredId ? rows.find(r => r.placement.id === preferredId) : undefined) ?? rows[0]
      if (target) {
        const textLen = (effectiveNodeById(target.node.id) ?? target.node).text.text.length
        setPendingFocus({ placementId: target.placement.id, start: textLen, end: textLen, target: 'content' })
      }
    },
  }

  const templateOptions = useMemo<TemplateOption[]>(() => {
    if (!templatePicker) return []
    const result: TemplateOption[] = []
    const seen = new Set<NodeId>()
    for (const node of effectiveNodeList) {
      if (seen.has(node.id)) continue
      if (!hasTemplateTag(node.text.text)) continue
      seen.add(node.id)
      const pId = placementByNode.get(node.id)
      const p = pId ? derived.index.placements.get(pId) : undefined
      const crumbs = buildBreadcrumbs(effectiveWorkspace, effectiveNodes, p?.parentPlacementId ?? null)
      result.push({
        nodeId: node.id,
        title: cleanTemplateTitle(node.text.text),
        rawTitle: node.text.text,
        breadcrumbs: crumbs,
      })
    }
    result.sort((a, b) => a.title.localeCompare(b.title))
    return result
  }, [templatePicker, effectiveNodeList, placementByNode, derived.index.placements, effectiveWorkspace, effectiveNodes])

  const mirrorLocationItems = useMemo<MirrorLocationItem[]>(() => {
    if (!mirrorLocationsFor) return []
    const nodeId = mirrorLocationsFor.node.id
    const placements = effectiveWorkspace.placements.filter(p => p.nodeId === nodeId && p.kind !== 'root')
    const primaryId = placementByNode.get(nodeId) ?? placements[0]?.id
    const ordered = [...placements].sort((a, b) => {
      if (a.id === primaryId && b.id !== primaryId) return -1
      if (b.id === primaryId && a.id !== primaryId) return 1
      return 0
    })
    return ordered.map((p, idx) => ({
      placementId: p.id,
      breadcrumbs: ['Home', ...buildBreadcrumbs(effectiveWorkspace, effectiveNodes, p.id)],
      isCurrent: p.id === mirrorLocationsFor.placement.id,
      isSource: p.id === primaryId || idx === 0,
    }))
  }, [mirrorLocationsFor, effectiveWorkspace, effectiveNodes, placementByNode])

  const effectiveTagIndex = useMemo<TagIndexEntry[]>(() => {
    if (!tagManagerOpen) return tagIndex
    const counts = new Map<string, { display: string; count: number }>()
    for (const node of effectiveNodeList) {
      for (const field of [node.text.text, node.note.text]) {
        if (!field) continue
        const extracted = extractTokens(field)
        for (const tok of extracted.tokens) {
          const raw = (tok.kind === 'tag' ? '#' : '@') + tok.value
          const key = raw.toLowerCase()
          const existing = counts.get(key)
          if (existing) existing.count += 1
          else counts.set(key, { display: raw, count: 1 })
        }
      }
    }
    if (counts.size === 0 && tagIndex.length > 0) {
      return tagIndex.map(entry => ({
        ...entry,
        color: tagColorMap[entry.tag.toLowerCase()] ?? entry.color ?? null,
      }))
    }
    return [...counts.entries()]
      .map(([key, info]) => ({
        tag: info.display,
        count: info.count,
        color: tagColorMap[key] ?? null,
      }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
  }, [tagManagerOpen, tagIndex, effectiveNodeList, tagColorMap])

  const effectiveExportScope: ExportScope | null = exportScope
    ?? (root !== workspace.rootPlacementId && rootNode
      ? { label: rootNode.text.text.trim() || 'Untitled', placementId: root }
      : null)

  function toggleSidebarNode(placementId: PlacementId) {
    setSidebarExpanded(previous => {
      const next = new Set(previous)
      if (next.has(placementId)) {
        next.delete(placementId)
      } else {
        next.add(placementId)
      }
      saveSidebarExpanded(next)
      return next
    })
  }

  function renderSidebarInlineCreateRow(parentId: PlacementId, depth: number) {
    if (sidebarInlineCreateParent !== parentId) return null
    return (
      <div
        key={`sidebar-inline-${parentId}`}
        className="wf-sidebar-inline-create"
        data-testid="sidebar-inline-create"
        data-parent-placement-id={parentId}
        style={{ paddingLeft: (depth + 1) * 12 + 22 }}
      >
        <input
          type="text"
          className="wf-sidebar-inline-input"
          data-testid="sidebar-inline-create-input"
          aria-label="New child node title"
          placeholder="New item…"
          autoFocus
          value={sidebarInlineCreateText}
          onChange={event => setSidebarInlineCreateText(event.target.value)}
          onCompositionStart={() => { sidebarInlineComposingRef.current = true }}
          onCompositionEnd={() => { sidebarInlineComposingRef.current = false }}
          onBlur={() => {
            if (sidebarInlineComposingRef.current) return
            commitSidebarInlineCreate(parentId, sidebarInlineCreateText)
          }}
          onKeyDown={event => {
            if (sidebarInlineComposingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key === 'Enter') {
              event.preventDefault()
              event.stopPropagation()
              commitSidebarInlineCreate(parentId, sidebarInlineCreateText)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setSidebarInlineCreateParent(null)
              setSidebarInlineCreateText('')
            }
          }}
        />
      </div>
    )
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
      const isCreatingHere = sidebarInlineCreateParent === child.id
      const isExpanded = (hasVisibleChildren && sidebarExpanded.has(child.id)) || isCreatingHere
      const isActive = root === child.id
      const text = singleLineNodeTitle(childNode)
      const isMirrored = (derived.occurrenceCounts.get(childNode.id) ?? 0) > 1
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
            + (isMirrored ? ' mirrored' : '')
          }
          data-testid="sidebar-tree-item"
          data-placement-id={child.id}
          data-sidebar-placement-id={child.id}
          data-mirror={isMirrored ? 'true' : undefined}
          data-collapsed={hasVisibleChildren && !isExpanded ? 'true' : 'false'}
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
              if (event.altKey) openPlacementInNewPane(child.id)
              else go(child.id)
            }}
          >
            {isMirrored && <span className="sidebar-mirror-diamond" aria-hidden="true" />}
            <span>{text}</span>
          </a>
          <button
            type="button"
            className="wf-sidebar-add-btn"
            data-testid="sidebar-add-child"
            aria-label={`Add child under ${text}`}
            title="Add child node"
            onClick={event => {
              event.preventDefault()
              event.stopPropagation()
              openSidebarInlineCreate(child.id)
            }}
          >
            <Icon name="plus" size={12} />
          </button>
        </div>,
      )
      if (isExpanded) {
        if (hasVisibleChildren) {
          items.push(...renderSidebarTree(child.id, depth + 1))
        }
        if (isCreatingHere) {
          const inlineRow = renderSidebarInlineCreateRow(child.id, depth + 1)
          if (inlineRow) items.push(inlineRow)
        }
      }
    }
    return items
  }

  function renderPane(pane: PaneState, paneIndex: number, totalPanes: number) {
    const isMultiPane = totalPanes > 1
    const isActivePane = pane.id === activePane.id
    const paneRoutedRoot = pane.rootId === ('root-placement' as PlacementId) ? workspace.rootPlacementId : pane.rootId
    const paneRoot = paneRoutedRoot === workspace.rootPlacementId || serverIndex.placements.has(paneRoutedRoot)
      ? paneRoutedRoot
      : workspace.rootPlacementId
    const paneRootPlacement = serverIndex.placements.get(paneRoot)
    const paneRootNode = paneRoot === workspace.rootPlacementId || !paneRootPlacement?.nodeId
      ? null
      : effectiveNodes.get(paneRootPlacement.nodeId) ?? null
    const paneQuery = pane.query
    const paneShowCompleted = pane.showCompleted
    const paneParsedQuery = isActivePane ? parsedQuery : parseQuery(paneQuery, undefined, activeWeekStart)
    const paneBaseRows = isActivePane ? baseRows : visible(effectiveWorkspace, paneRoot, { showCompleted: paneShowCompleted })
    const paneFiltered = isActivePane
      ? filtered
      : (paneQuery.trim()
          ? searchRows(effectiveWorkspace, paneRoot, paneQuery, {
              showCompleted: paneShowCompleted,
              attachmentNodeIds,
              imageNodeIds,
              videoNodeIds,
              backlinkTargetIds,
              backlinks: allBacklinks,
              tagColors,
              weekStart: activeWeekStart,
            })
          : null)
    const paneDisplayRows = paneFiltered ? paneFiltered.rows : paneBaseRows
    const paneNumberedIndices = isActivePane ? numberedIndices : computeNumberedIndices(paneDisplayRows)
    const paneFilteredIncludedIds = isActivePane
      ? filteredIncludedIds
      : (paneFiltered ? new Set(paneFiltered.rows.map(row => row.placement.id)) : undefined)
    const paneLayoutMode: LayoutMode = paneRootNode
      ? paneRootNode.layoutMode
      : (settings.homeLayoutMode ?? 'list')
    const paneIsBoard = Boolean(paneRootPlacement && paneLayoutMode === 'board')
    const paneBoardMode: BoardMode = paneLayoutMode === 'board' ? 'board' : 'list'
    const paneBoardView: BoardRowView = isActivePane
      ? boardView
      : {
          openNotes,
          mirrorMenuFor,
          editorSuggestions: null,
          searchQuery: paneParsedQuery,
          selectedIds,
          attachmentsByNode,
          backlinksByNode,
          tagColors,
        }
    const paneRenderRow = isActivePane
      ? renderRowStable
      : (row: Row, chrome?: NodeRowChrome) => renderNodeRowWithContext(row, chrome, {
          searchQuery: paneParsedQuery,
          hits: paneFiltered?.hits,
          numberedIndices: paneNumberedIndices,
        })
    const paneTrimmedQuery = paneQuery.trim()
    const panePageStar = starred.find(item => item.kind === 'page' && item.placementId === paneRoot)
    const paneSearchStar = paneTrimmedQuery
      ? starred.find(item =>
          item.kind === 'search'
          && item.query === paneTrimmedQuery
          && (item.placementId ?? workspace.rootPlacementId) === paneRoot,
        )
      : undefined
    const paneSearchShortcut = paneTrimmedQuery
      ? shortcuts.find(sc =>
          sc.targetType === 'search'
          && (sc.query ?? '') === paneTrimmedQuery
          && (sc.placementId ?? workspace.rootPlacementId) === paneRoot,
        )
      : undefined
    const titleSuggestionState = isActivePane && paneRootNode
      && editorSuggestions?.placementId === paneRoot
      && editorSuggestions.target === 'page-title'
      ? {
          items: editorSuggestions.items,
          activeIndex: Math.min(editorSuggestions.index, editorSuggestions.items.length - 1),
          rect: editorSuggestions.rect,
          onPick: (item: string) => applyPageHeadingSuggestion(paneRoot, paneRootNode.id, 'page-title', item),
          onHover: (index: number) => setEditorSuggestions(prev => prev ? { ...prev, index } : prev),
        }
      : undefined
    const noteSuggestionState = isActivePane && paneRootNode
      && editorSuggestions?.placementId === paneRoot
      && editorSuggestions.target === 'page-note'
      ? {
          items: editorSuggestions.items,
          activeIndex: Math.min(editorSuggestions.index, editorSuggestions.items.length - 1),
          rect: editorSuggestions.rect,
          onPick: (item: string) => applyPageHeadingSuggestion(paneRoot, paneRootNode.id, 'page-note', item),
          onHover: (index: number) => setEditorSuggestions(prev => prev ? { ...prev, index } : prev),
        }
      : undefined

    const togglePaneStarPage = async () => {
      if (panePageStar) {
        const removed = panePageStar
        setStarred(previous => previous.filter(item => item.id !== removed.id))
        try {
          await deleteStarred(removed.id)
        } catch (caught) {
          setStarred(previous => previous.some(item => item.id === removed.id) ? previous : [...previous, removed])
          setError(caught instanceof Error ? caught.message : 'Unstar failed')
        }
        return
      }
      try {
        const created = await createStarred({ kind: 'page', placementId: paneRoot, query: '', label: '' })
        setStarred(previous => previous.some(item => item.id === created.id) ? previous : [...previous, created])
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Star page failed')
      }
    }

    const togglePaneStarSearch = async () => {
      const q = paneQuery.trim()
      if (!q) return
      if (paneSearchStar) {
        const removed = paneSearchStar
        setStarred(previous => previous.filter(item => item.id !== removed.id))
        try {
          await deleteStarred(removed.id)
        } catch (caught) {
          setStarred(previous => previous.some(item => item.id === removed.id) ? previous : [...previous, removed])
          setError(caught instanceof Error ? caught.message : 'Unstar search failed')
        }
        return
      }
      try {
        const created = await createStarred({ kind: 'search', placementId: paneRoot, query: q, label: '' })
        setStarred(previous => previous.some(item => item.id === created.id) ? previous : [...previous, created])
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Star search failed')
      }
    }

    const togglePaneBoard = () => {
      if (!paneRootNode) {
        const next: 'list' | 'board' = paneLayoutMode === 'board' ? 'list' : 'board'
        void handleUpdateSettings({ homeLayoutMode: next })
        return
      }
      const next: LayoutMode = paneRootNode.layoutMode === 'board' ? 'list' : 'board'
      const version = ++localVersion.current
      setPendingLayoutMode(paneRootNode.id, next, version)
      commit({ op: 'setLayoutMode', nodeId: paneRootNode.id, layoutMode: next }, { placementId: paneRoot, start: 0, end: 0 })
    }

    const paneTodayIso = formatIsoDate(new Date())
    const paneCalContext = calendarEnabled
      ? getCalendarContext(effectiveWorkspace, effectiveNodes, paneRoot, calendarRootPlacement?.id ?? null, new Date(), activeWeekStart)
      : null
    const paneIsToday = paneCalContext?.kind === 'day' && paneCalContext.date === paneTodayIso
    const paneFoundDateGroups = paneCalContext?.kind === 'day' && calendarFoundDates && !paneFiltered
      ? findCalendarFoundDates(effectiveWorkspace, effectiveNodes, paneCalContext.date, {
          calendarRootId: paneCalContext.calendarRootId,
          dayPlacementId: paneRoot,
          showCompleted: paneShowCompleted,
        })
      : []

    const mainContent = (
      <>
        <header className="toolbar">
          <div className="wf-header-left">
            {paneIndex === 0 && (
              <button
                type="button"
                className={'wf-icon-btn' + (sidebarOpen ? ' wf-sidebar-open-btn-active' : '')}
                aria-label="Open sidebar"
                title={sidebarOpen ? 'Sidebar open (Ctrl+L)' : 'Open sidebar (Ctrl+L)'}
                onClick={() => setSidebarOpenPersisted(true)}
              >
                <Icon name="menu" size={18} />
              </button>
            )}
            <button
              type="button"
              className="wf-icon-btn"
              data-testid="nav-back"
              aria-label="Back"
              title="Back"
              disabled={pane.historyIndex <= 0}
              onClick={() => navigateBackInPane(pane.id)}
            >
              <Icon name="left" size={15} />
            </button>
            <button
              type="button"
              className="wf-icon-btn"
              data-testid="nav-forward"
              aria-label="Forward"
              title="Forward"
              disabled={pane.historyIndex >= pane.historyStack.length - 1}
              onClick={() => navigateForwardInPane(pane.id)}
            >
              <Icon name="right" size={15} />
            </button>
            <nav className="crumbs" data-testid="breadcrumbs" aria-label="Breadcrumbs">
              <a
                href="#/root-placement"
                data-testid="breadcrumb-item"
                data-placement-id={workspace.rootPlacementId}
                aria-label="Home"
                title="Home"
                onClick={event => {
                  event.preventDefault()
                  if (event.altKey) openPlacementInNewPane(workspace.rootPlacementId, pane.id)
                  else goInPane(pane.id, workspace.rootPlacementId)
                }}
              >
                <Icon name="home" size={16} />
              </a>
              {paneRoot !== workspace.rootPlacementId && path(effectiveWorkspace, paneRoot).map(id => {
                const crumbNode = effectiveNodes.get(derived.index.placements.get(id)?.nodeId as NodeId)
                return (
                  <span key={id} className="crumb-seg">
                    <CrumbChevron />
                    <a
                      href={'#/' + id}
                      data-testid="breadcrumb-item"
                      data-placement-id={id}
                      onClick={event => {
                        event.preventDefault()
                        if (event.altKey) openPlacementInNewPane(id, pane.id)
                        else goInPane(pane.id, id)
                      }}
                    >
                      {crumbNode?.layoutMode === 'code'
                        ? singleLineNodeTitle(crumbNode)
                        : crumbNode?.text.marks.length
                          ? renderInlineRichText(crumbNode.text, effectiveNodes)
                          : (crumbNode?.text.text || 'Untitled')}
                    </a>
                  </span>
                )
              })}
            </nav>
          </div>
          <div className="wf-header-right">
            <SearchControls
              value={paneQuery}
              onChange={value => {
                updatePaneQuery(pane.id, value)
                setEditingPlacementId(null)
                setEditorSuggestions(null)
                setPicker(null)
                setMirrorTrigger(null)
                setSlashTrigger(null)
                setMirrorMenuFor(null)
              }}
              workspace={effectiveWorkspace}
              query={paneParsedQuery}
              showCompleted={paneShowCompleted}
              onShowCompletedChange={value => setShowCompletedForPane(pane.id, value)}
              isZoomed={paneRoot !== workspace.rootPlacementId}
              onSearchEverywhere={() => goInPane(pane.id, workspace.rootPlacementId, { clearQuery: false })}
              isStarredSearch={Boolean(paneSearchStar)}
              renderCompletedToggle={false}
              onToggleStarSearch={() => void togglePaneStarSearch()}
              hasSearchShortcut={Boolean(paneSearchShortcut)}
              onAddSearchShortcut={q => {
                const trimmed = q.trim()
                if (!trimmed) return
                setShortcutPrompt({
                  title: `Search: ${trimmed}`,
                  targetType: 'search',
                  placementId: paneRoot,
                  query: trimmed,
                  label: trimmed,
                  existingId: paneSearchShortcut?.id,
                  initialCode: paneSearchShortcut?.code ?? '',
                })
              }}
            />
            {calendarEnabled && (
              <button
                type="button"
                className={'wf-icon-btn wf-cal-today-btn' + (paneIsToday ? ' active' : '')}
                data-testid="calendar-today-button"
                aria-pressed={paneIsToday}
                aria-label="Today"
                title={IS_MAC ? 'Today (⌃T)' : 'Today (Alt+T)'}
                onClick={() => openCalendarToday(pane.id)}
              >
                <Icon name="calendarDay" size={16} />
              </button>
            )}
            <button
              type="button"
              className={'wf-icon-btn wf-star-btn' + (panePageStar ? ' starred' : '')}
              data-testid="star-page-button"
              aria-pressed={Boolean(panePageStar)}
              aria-label={panePageStar ? 'Unstar page' : 'Star page'}
              title={panePageStar ? 'Unstar page' : 'Star page'}
              onClick={() => void togglePaneStarPage()}
            >
              <Icon name="star" size={16} filled={Boolean(panePageStar)} />
            </button>
            <button
              type="button"
              className={'wf-icon-btn completion-pill' + (paneShowCompleted ? ' active' : '')}
              data-testid="completed-visibility-toggle"
              data-state={paneShowCompleted ? 'shown' : 'hidden'}
              aria-pressed={paneShowCompleted}
              aria-label={paneShowCompleted ? 'Hide completed' : 'Show completed'}
              title={paneShowCompleted ? 'Hide completed' : 'Show completed'}
              onClick={() => setShowCompletedForPane(pane.id, !paneShowCompleted)}
            >
              <Icon name="check" size={16} />
            </button>
            <button
              type="button"
              className={'wf-icon-btn' + (paneIsBoard ? ' active' : '')}
              data-testid="layout-toggle-board"
              aria-label={paneIsBoard ? 'List' : 'Board'}
              title={paneIsBoard ? 'Switch to List' : 'Switch to Board'}
              onClick={togglePaneBoard}
            >
              <Icon name={paneIsBoard ? 'board' : 'list'} size={16} />
            </button>
            {isMultiPane && (
              <button
                type="button"
                className="wf-icon-btn wf-pane-close-btn"
                data-testid="pane-close-button"
                aria-label="Close pane"
                title="Close pane"
                onClick={() => closePane(pane.id)}
              >
                <Icon name="close" size={15} />
              </button>
            )}
            {(!isMultiPane || paneIndex === totalPanes - 1) && (
              <>
                <Interchange
                  hideTrigger
                  open={interchangeOpen}
                  onOpenChange={open => {
                    setInterchangeOpen(open)
                    if (!open) {
                      setExportScope(null)
                    }
                  }}
                  fallbackFocus={() => exportScope?.placementId ? mirrorMenuButton(exportScope.placementId) : moreMenuBtnRef.current}
                  exportScope={effectiveExportScope}
                  currentRootId={paneRoot}
                  hasItems={workspace.placements.length > 1}
                  onImported={handleImported}
                />
                <div className="wf-more-menu-wrap">
                  <button
                    ref={moreMenuBtnRef}
                    type="button"
                    className={'wf-icon-btn' + (moreMenuOpen ? ' active' : '')}
                    data-testid="more-menu-button"
                    aria-haspopup="menu"
                    aria-expanded={moreMenuOpen}
                    aria-label="More options"
                    title="More options"
                    onClick={() => setMoreMenuOpen(previous => !previous)}
                  >
                    <Icon name="moreVertical" size={16} />
                  </button>
                  {moreMenuOpen && (
                    <div
                      ref={moreMenuRef}
                      className="wf-more-menu"
                      role="menu"
                      aria-label="More options"
                      data-testid="more-menu"
                      onKeyDown={event => {
                        const items = [...(moreMenuRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])]
                        const idx = items.indexOf(document.activeElement as HTMLButtonElement)
                        if (event.key === 'ArrowDown') {
                          event.preventDefault()
                          items[(idx + 1 + items.length) % items.length]?.focus()
                        } else if (event.key === 'ArrowUp') {
                          event.preventDefault()
                          items[(idx - 1 + items.length) % items.length]?.focus()
                        } else if (event.key === 'Home') {
                          event.preventDefault()
                          items[0]?.focus()
                        } else if (event.key === 'End') {
                          event.preventDefault()
                          items[items.length - 1]?.focus()
                        } else if (event.key === 'Escape') {
                          event.preventDefault()
                          event.stopPropagation()
                          setMoreMenuOpen(false)
                          moreMenuBtnRef.current?.focus()
                        } else if (event.key === 'Tab') {
                          trapTabKey(event, moreMenuRef.current)
                        }
                      }}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        className="wf-more-menu-item"
                        data-testid="more-menu-settings"
                        onClick={() => {
                          setMoreMenuOpen(false)
                          setSettingsOpen(true)
                        }}
                      >
                        <Icon name="settings" size={14} />
                        <span>Settings</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="wf-more-menu-item"
                        data-testid="more-menu-interchange"
                        onClick={() => {
                          setMoreMenuOpen(false)
                          setInterchangeOpen(true)
                        }}
                      >
                        <Icon name="download" size={14} />
                        <span>Import &amp; Export…</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="wf-more-menu-item"
                        data-testid="more-menu-tag-manager"
                        onClick={openTagManager}
                      >
                        <Icon name="tag" size={14} />
                        <span>Manage tags</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="wf-more-menu-item"
                        data-testid="more-menu-shortcuts"
                        onClick={() => {
                          setMoreMenuOpen(false)
                          setShortcutsOpen(previous => !previous)
                        }}
                      >
                        <Icon name="keyboard" size={14} />
                        <span>Keyboard shortcuts</span>
                      </button>
                      <hr className="wf-more-menu-sep" />
                      <button
                        type="button"
                        role="menuitem"
                        className="wf-more-menu-item"
                        data-testid="more-menu-expand-all"
                        onClick={() => setCollapsedUnderRoot(false)}
                      >
                        <Icon name="expandFull" size={14} />
                        <span>Expand all</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="wf-more-menu-item"
                        data-testid="more-menu-collapse-all"
                        onClick={() => setCollapsedUnderRoot(true)}
                      >
                        <Icon name="layers" size={14} />
                        <span>Collapse all</span>
                      </button>
                      <hr className="wf-more-menu-sep" />
                      <button
                        type="button"
                        role="menuitem"
                        className="wf-more-menu-item"
                        data-testid="more-menu-sort-az"
                        onClick={() => sortChildrenRow(paneRoot, 'az')}
                      >
                        <Icon name="sliders" size={14} />
                        <span>Sort A → Z</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="wf-more-menu-item"
                        data-testid="more-menu-sort-za"
                        onClick={() => sortChildrenRow(paneRoot, 'za')}
                      >
                        <Icon name="sliders" size={14} />
                        <span>Sort Z → A</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="wf-more-menu-item"
                        data-testid="more-menu-sort-date"
                        onClick={() => sortChildrenRow(paneRoot, 'date')}
                      >
                        <Icon name="calendar" size={14} />
                        <span>Sort by date</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="wf-more-menu-item"
                        data-testid="more-menu-sort-incomplete"
                        onClick={() => sortChildrenRow(paneRoot, 'incomplete')}
                      >
                        <Icon name="check" size={14} />
                        <span>Sort incomplete first</span>
                      </button>
                      <hr className="wf-more-menu-sep" />
                      <button
                        type="button"
                        role="menuitem"
                        className="wf-more-menu-item"
                        data-testid="more-menu-completed"
                        onClick={() => {
                          setMoreMenuOpen(false)
                          setShowCompletedForPane(pane.id, !paneShowCompleted)
                        }}
                      >
                        <Icon name="check" size={14} />
                        <span>{paneShowCompleted ? 'Hide completed' : 'Show completed'}</span>
                      </button>
                    </div>
                  )}
                </div>
                <span className="wf-header-divider" aria-hidden="true" />
                <button
                  type="button"
                  className="wf-icon-btn wf-pane-split-btn"
                  data-testid="pane-split-button"
                  aria-label="Open new pane"
                  title={IS_MAC ? 'Open new pane (Ctrl+R)' : 'Open new pane (Alt+R)'}
                  onClick={() => splitNewPane(pane.id)}
                >
                  <Icon name="newPane" size={16} />
                </button>
              </>
            )}
          </div>
        </header>
        {isActivePane && error && (
          <div role="alert" className="wf-alert">
            <span>{error}</span>
            <button
              type="button"
              className="wf-alert-close"
              aria-label="Dismiss error"
              title="Dismiss"
              onClick={() => setError('')}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        <article className={paneIsBoard ? 'wf-page wf-page-board' : 'wf-page'}>
          {paneRootNode ? (
            <div
              className={
                'wf-cal-heading-row'
                + (paneCalContext?.kind === 'day' && calendarFriendlyNames && paneCalContext.friendlyPrefix ? ' has-friendly' : '')
              }
            >
              {paneCalContext?.kind === 'day' && calendarFriendlyNames && paneCalContext.friendlyPrefix && (
                <span className="wf-cal-friendly-prefix" data-testid="calendar-friendly-prefix">
                  {paneCalContext.friendlyPrefix}
                </span>
              )}
              <EditablePageHeading
                placementId={paneRoot}
                node={paneRootNode}
              displayDoc={derived.displayDocs.get(paneRootNode.id) ?? paneRootNode.text}
              nodes={effectiveNodes}
              placementByNode={placementByNode}
              tagColors={tagColors}
              dateFormat={activeDateFormat}
              timeFormat={activeTimeFormat}
              searchQuery={paneParsedQuery}
              mirrorCount={derived.occurrenceCounts.get(paneRootNode.id) ?? 1}
              onOpenMirrorLocations={paneRootPlacement ? () => setMirrorLocationsFor({ placement: paneRootPlacement, node: paneRootNode, depth: 0 }) : undefined}
              titleSuggestions={titleSuggestionState}
              noteSuggestions={noteSuggestionState}
              onEditTitle={(value, before, after) => handleTextInput(paneRoot, paneRootNode, value, before, after)}
              onEnterTitle={() => {
                const existingChildren = children(effectiveWorkspace, paneRoot)
                const firstChild = existingChildren[0]
                const rank = rankBetween(undefined, firstChild?.rank)
                commit(
                  { op: 'createPlacement', parentPlacementId: paneRoot, rank, text: { text: '', marks: [] } },
                  { placementId: paneRoot, start: 0, end: 0, target: 'content' },
                )
              }}
              onShiftEnterTitle={() => typing.current.boundary()}
              onEditNote={(value, after) => handleNoteInput(paneRoot, paneRootNode, value, after)}
              onFormat={(target, kind, range) => applyFormat({ placementId: paneRoot, nodeId: paneRootNode.id, start: range.start, end: range.end, target }, kind)}
              onColorLast={(target, range) => {
                const lastColor = lastHighlightColorRef.current
                const baseDoc = target === 'page-note' ? paneRootNode.note : paneRootNode.text
                const activeHl = activeColorInRange(baseDoc, 'highlight', range.start, range.end)
                applyColorSelection(
                  { placementId: paneRoot, nodeId: paneRootNode.id, start: range.start, end: range.end, target },
                  'highlight',
                  activeHl === lastColor ? null : lastColor,
                )
              }}
              onRequestLink={() => setLinkTriggerToken(previous => previous + 1)}
              onPasteText={(target, pasted, sel) => (
                target === 'page-note'
                  ? handleNotePasteText(paneRoot, paneRootNode, pasted, sel, 'page-note')
                  : handlePasteText(paneRoot, paneRootNode, pasted, sel)
              )}
              onLinkQuery={handlePageHeadingLinkQuery}
              onSuggest={(target, text, caret, rect) => handlePageHeadingSuggest(paneRoot, paneRootNode.id, target, text, caret, rect)}
              onKeyDownExtra={(target, event) => handlePageHeadingKeyDownExtra(paneRoot, paneRootNode.id, target, event)}
              onToggleTag={toggleTagFilter}
              onOpenTagColor={(tag, rect) => setTagColorMenu({ tag, rect })}
              onNavigate={navigateToLink}
              onNavigateDeepLink={navigateDeepLink}
              onOpenLinkPopover={(target, mark, rect) => setLinkPopover({ placementId: paneRoot, nodeId: paneRootNode.id, mark, rect, target })}
              onEditDate={(mark, rect) => {
                setDateSuggest(null)
                fetchFoundDates().then(setFoundDates).catch(() => {})
                setDatePicker({ mode: 'edit', placementId: paneRoot, nodeId: paneRootNode.id, mark, rect })
              }}
              onSearchDate={searchDateTag}
              onRemoveDate={mark => removeDateTag(paneRoot, paneRootNode.id, mark)}
              onChangeCodeLanguage={lang => actionsRef.current!.setCodeLanguage(paneRootNode.id, lang)}
            />
            </div>
          ) : (
            <h1 className="sr-only">Home</h1>
          )}
          {paneCalContext && !paneFiltered && (
            <CalendarBar
              context={paneCalContext}
              dotDates={calendarDotDates}
              weekStart={activeWeekStart}
              showFoundDates={calendarFoundDates}
              friendlyNames={calendarFriendlyNames}
              onNavigateDay={iso => openCalendarDay(iso, pane.id)}
              onNavigateMonth={(y, m) => openCalendarMonth(y, m, pane.id)}
              onNavigateYear={y => openCalendarYear(y, pane.id)}
              onToggleFoundDates={value => void handleUpdateSettings({ calendarFoundDates: value ? 'true' : 'false' })}
              onToggleFriendlyNames={value => void handleUpdateSettings({ calendarFriendlyNames: value ? 'true' : 'false' })}
              onOpenLayoutModal={() => setCalendarLayoutOpen(true)}
              onDropPlacementOnDay={(pid, iso) => movePlacementsToCalendarDate([pid], iso)}
            />
          )}
          <div
            className={
              (paneIsBoard ? 'outline board' : 'outline')
              + (paneCalContext?.kind === 'day' && outlineCalDropOver ? ' wf-cal-outline-drop-active' : '')
            }
            onDragOver={event => {
              if (paneCalContext?.kind !== 'day') return
              if (event.dataTransfer.types.includes(CALENDAR_DRAG_MIME)) {
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                if (!outlineCalDropOver) setOutlineCalDropOver(true)
              }
            }}
            onDragLeave={event => {
              if (!event.currentTarget.contains(event.relatedTarget as globalThis.Node | null)) {
                if (outlineCalDropOver) setOutlineCalDropOver(false)
              }
            }}
            onDrop={event => {
              if (paneCalContext?.kind !== 'day') return
              const rawId = event.dataTransfer.getData(CALENDAR_DRAG_MIME)
              setOutlineCalDropOver(false)
              if (!rawId) return
              event.preventDefault()
              event.stopPropagation()
              movePlacementsToCalendarDate([rawId as PlacementId], paneCalContext.date)
            }}
          >
            {paneRootPlacement && <Board
              derived={derived}
              boardPlacement={paneRootPlacement}
              baseDepth={0}
              showCompleted={paneShowCompleted}
              includedIds={paneFilteredIncludedIds}
              mode={paneBoardMode}
              renderRow={paneRenderRow}
              view={paneBoardView}
              onAddChild={addChildStable}
              onResizeColumn={resizeColumnStable}
              onColumnDragStart={columnDragStartStable}
              onCardBulletDragStart={cardBulletDragStartStable}
            />}
          </div>
          {paneFiltered && paneFiltered.rows.length === 0 && (
            <div className="wf-empty-state" data-testid="search-empty-state">
              <h2 className="wf-empty-state-title">No matching bullets</h2>
              <p className="wf-empty-state-text">Try adjusting your query or clearing active filters.</p>
              <button type="button" onClick={() => updatePaneQuery(pane.id, '')}>Clear search</button>
            </div>
          )}
          {!paneFiltered && !paneIsBoard && paneRootNode && paneRootNode.layoutMode !== 'code' && paneDisplayRows.length === 0 && (
            <div className="wf-empty-state" data-testid="empty-page-state">
              <p className="wf-empty-state-text">This page has no items yet.</p>
            </div>
          )}
          {!paneIsBoard && !paneFiltered && (
            <button
              type="button"
              className="wf-add-child"
              aria-label="Add bullet"
              title="Add bullet"
              onClick={() => addChild(paneRoot)}
            >
              <Icon name="plus" size={16} />
            </button>
          )}
          {paneCalContext?.kind === 'day' && calendarFoundDates && !paneFiltered && paneFoundDateGroups.length > 0 && (
            <CalendarFoundDatesPanel
              isoDate={paneCalContext.date}
              groups={paneFoundDateGroups}
              dateFormat={activeDateFormat}
              onZoom={id => goInPane(pane.id, id)}
              onMoveToDay={(pid, iso) => movePlacementsToCalendarDate([pid], iso)}
            />
          )}
          {paneRootNode && (
            <BacklinksPanel
              nodeId={paneRootNode.id}
              workspace={effectiveWorkspace}
              nodes={effectiveNodes}
              placementsById={derived.index.placements}
              placementByNode={placementByNode}
              prefetched={allBacklinksLoaded ? (backlinksByNode.get(paneRootNode.id) ?? EMPTY_BACKLINKS) : undefined}
              onOpenSource={openBacklinkSource}
              onZoom={id => goInPane(pane.id, id)}
              onEditBacklink={handleEditBacklink}
            />
          )}
        </article>
        {paneFiltered && (() => {
          const matchCount = paneFiltered.hits.size
          const completedMatches = paneFiltered.rows.filter(
            row => paneFiltered.hits.has(row.placement.id) && Boolean(row.node.completedAt),
          ).length
          const mirroredMatches = paneFiltered.rows.filter(
            row => paneFiltered.hits.has(row.placement.id) && (derived.occurrenceCounts.get(row.node.id) ?? 0) > 1,
          ).length
          return (
            <div className="wf-search-summary" data-testid="search-summary" aria-live="polite">
              <span>{matchCount} {matchCount === 1 ? 'Match' : 'Matches'}</span>
              {(completedMatches > 0 || !paneShowCompleted) && (
                <>
                  <span className="wf-summary-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="wf-summary-completed"
                    onClick={() => setShowCompletedForPane(pane.id, !paneShowCompleted)}
                  >
                    {paneShowCompleted ? `${completedMatches} completed` : 'Show completed'}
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
      </>
    )

    if (!isMultiPane) {
      return (
        <main
          key={pane.id}
          data-testid="outliner-root"
          data-root-placement-id={paneRoot}
          data-pane-id={pane.id}
          data-pane-active="true"
        >
          {mainContent}
        </main>
      )
    }

    return (
      <section
        key={pane.id}
        className={'wf-pane' + (isActivePane ? ' wf-pane-active' : '')}
        data-testid="workspace-pane"
        data-pane-id={pane.id}
        data-pane-index={paneIndex}
        data-pane-active={isActivePane ? 'true' : 'false'}
        data-root-placement-id={paneRoot}
        style={pane.widthPx ? { flex: `0 0 ${pane.widthPx}px`, width: `${pane.widthPx}px` } : undefined}
        onPointerDownCapture={() => {
          if (activePaneIdRef.current !== pane.id) activatePane(pane.id)
        }}
        onFocusCapture={() => {
          if (activePaneIdRef.current !== pane.id) activatePane(pane.id)
        }}
      >
        <main
          className="wf-pane-main"
          data-testid={isActivePane ? 'outliner-root' : undefined}
          data-pane-id={pane.id}
          data-root-placement-id={paneRoot}
        >
          {mainContent}
        </main>
      </section>
    )
  }

  return <div className={sidebarOpen ? 'app open' : 'app'}>
    <aside
      className="wf-sidebar"
      aria-label="Sidebar"
      aria-hidden={!sidebarOpen}
      inert={!sidebarOpen}
    >
      <div className="wf-sidebar-top">
        <div className="wf-sidebar-brand">
          <span className="wf-sidebar-brand-mark" aria-hidden="true" />
          <span>OneList</span>
        </div>
        <button
          type="button"
          className="wf-icon-btn"
          aria-label="Close sidebar"
          title="Close sidebar"
          onClick={() => setSidebarOpenPersisted(false)}
        >
          <Icon name="arrowLeft" size={17} />
        </button>
      </div>
      <nav className="wf-sidebar-nav" aria-label="Workspace tree">
        {calendarEnabled && (
          <button
            type="button"
            className={
              'wf-sidebar-today-row'
              + (activePaneCalContext?.kind === 'day' && activePaneCalContext.date === formatIsoDate(new Date()) ? ' active' : '')
              + (sidebarTodayDragOver ? ' drag-over' : '')
            }
            data-testid="sidebar-today-button"
            title={IS_MAC ? 'Today (⌃T)' : 'Today (Alt+T)'}
            onClick={() => openCalendarToday(activePaneIdRef.current)}
            onDragOver={event => {
              if (
                event.dataTransfer.types.includes(CALENDAR_DRAG_MIME)
                || event.dataTransfer.types.includes('text/plain')
              ) {
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                if (!sidebarTodayDragOver) setSidebarTodayDragOver(true)
              }
            }}
            onDragLeave={() => {
              if (sidebarTodayDragOver) setSidebarTodayDragOver(false)
            }}
            onDrop={event => {
              const rawId = event.dataTransfer.getData(CALENDAR_DRAG_MIME) || event.dataTransfer.getData('text/plain')
              setSidebarTodayDragOver(false)
              if (!rawId || !derived.index.placements.has(rawId as PlacementId)) return
              event.preventDefault()
              event.stopPropagation()
              movePlacementsToCalendarDate([rawId as PlacementId], formatIsoDate(new Date()))
            }}
          >
            <span className="wf-sidebar-today-icon" aria-hidden="true">
              <Icon name="calendarDay" size={14} />
            </span>
            <span>Today</span>
            <span className="wf-sidebar-today-kbd" aria-hidden="true">{IS_MAC ? '⌃T' : 'Alt+T'}</span>
          </button>
        )}
        {starred.length > 0 && (
          <div className="wf-sidebar-section" data-testid="sidebar-starred">
            <div className="wf-sidebar-home-row">
              <button
                type="button"
                className="wf-sidebar-toggle-caret"
                aria-label={sidebarStarredOpen ? 'Collapse Starred' : 'Expand Starred'}
                onClick={() => setSidebarStarredOpen(previous => {
                  const next = !previous
                  saveSidebarBool(SIDEBAR_STARRED_OPEN_KEY, next)
                  return next
                })}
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
                    ? derived.index.placements.get(star.placementId)
                    : undefined
                  const targetNode = targetPlacement?.nodeId ? effectiveNodes.get(targetPlacement.nodeId) : undefined
                  const scopeLabel = !star.placementId || star.placementId === workspace.rootPlacementId
                    ? 'Home'
                    : targetNode?.text.text || 'Untitled'
                  const displayTitle = isSearch
                    ? (star.label || star.query)
                    : (star.label || scopeLabel)
                  const isEditing = editingStarId === star.id
                  const isDragging = draggingStarId === star.id
                  const dropClass = starDropTarget?.id === star.id
                    ? (starDropTarget.position === 'before' ? ' wf-star-drop-before' : ' wf-star-drop-after')
                    : ''
                  return (
                    <div
                      key={star.id}
                      className={'wf-sidebar-star-row' + (isDragging ? ' wf-star-dragging' : '') + dropClass}
                      data-testid="starred-item"
                      data-star-id={star.id}
                      data-star-kind={star.kind}
                      draggable={!isEditing}
                      onDragStart={event => {
                        if (isEditing) return
                        setDraggingStarId(star.id)
                        event.dataTransfer.effectAllowed = 'move'
                        event.dataTransfer.setData('text/plain', star.id)
                      }}
                      onDragOver={event => {
                        if (!draggingStarId || draggingStarId === star.id) return
                        event.preventDefault()
                        event.dataTransfer.dropEffect = 'move'
                        const rect = event.currentTarget.getBoundingClientRect()
                        const pos: 'before' | 'after' = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
                        if (starDropTarget?.id !== star.id || starDropTarget.position !== pos) {
                          setStarDropTarget({ id: star.id, position: pos })
                        }
                      }}
                      onDragLeave={event => {
                        if (!event.currentTarget.contains(event.relatedTarget as globalThis.Node | null)) {
                          if (starDropTarget?.id === star.id) setStarDropTarget(null)
                        }
                      }}
                      onDrop={event => {
                        event.preventDefault()
                        const sourceId = draggingStarId || event.dataTransfer.getData('text/plain')
                        const rect = event.currentTarget.getBoundingClientRect()
                        const pos: 'before' | 'after' = starDropTarget?.id === star.id
                          ? starDropTarget.position
                          : (event.clientY < rect.top + rect.height / 2 ? 'before' : 'after')
                        setDraggingStarId(null)
                        setStarDropTarget(null)
                        if (sourceId && sourceId !== star.id) {
                          void handleReorderStarred(sourceId, star.id, pos)
                        }
                      }}
                      onDragEnd={() => {
                        setDraggingStarId(null)
                        setStarDropTarget(null)
                      }}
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
                          draggable={false}
                          onClick={event => {
                            event.preventDefault()
                            if (isSearch) openStarredSearch(star)
                            else if (event.altKey) openPlacementInNewPane((star.placementId ?? workspace.rootPlacementId) as PlacementId)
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
                      {!isEditing && (
                        <button
                          type="button"
                          className="wf-star-action"
                          data-testid={isSearch ? 'starred-rename-button' : 'starred-page-rename-button'}
                          aria-label={`Rename ${displayTitle}`}
                          title={isSearch ? 'Rename starred search' : 'Rename starred page'}
                          onClick={event => {
                            event.stopPropagation()
                            setEditingStarId(star.id)
                            setEditingStarLabel(star.label || (isSearch ? star.query : scopeLabel))
                          }}
                        >
                          <Icon name="edit" size={12} />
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
        <div
          className={'wf-sidebar-home-row' + (root === workspace.rootPlacementId ? ' active' : '')}
          data-sidebar-placement-id={workspace.rootPlacementId}
          data-sidebar-root="true"
        >
          <button
            type="button"
            className="wf-sidebar-toggle-caret"
            aria-label={sidebarHomeOpen ? 'Collapse Home' : 'Expand Home'}
            onClick={() => setSidebarHomeOpen(previous => {
              const next = !previous
              saveSidebarBool(SIDEBAR_HOME_OPEN_KEY, next)
              return next
            })}
          >
            <ExpandTriangle open={sidebarHomeOpen} />
          </button>
          <a
            href="#/root-placement"
            className="wf-sidebar-link"
            title="Workspace"
            onClick={event => {
              event.preventDefault()
              if (event.altKey) openPlacementInNewPane(workspace.rootPlacementId)
              else go(workspace.rootPlacementId)
            }}
          >
            <span>Home</span>
          </a>
          <button
            type="button"
            className="wf-sidebar-add-btn"
            data-testid="sidebar-add-child"
            aria-label="Add child under Home"
            title="Add child node"
            onClick={event => {
              event.preventDefault()
              event.stopPropagation()
              openSidebarInlineCreate(workspace.rootPlacementId)
            }}
          >
            <Icon name="plus" size={12} />
          </button>
        </div>
        {sidebarHomeOpen && (
          <div className="wf-sidebar-tree" data-testid="sidebar-tree">
            {renderSidebarTree(workspace.rootPlacementId, 0)}
            {renderSidebarInlineCreateRow(workspace.rootPlacementId, 0)}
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
    <div
      className="wf-sidebar-backdrop"
      aria-hidden="true"
      onClick={() => setSidebarOpenPersisted(false)}
    />
    {panes.length === 1 ? (
      renderPane(panes[0], 0, 1)
    ) : (
      <div className="wf-panes-container" data-testid="workspace-panes">
        {panes.map((pane, idx) => (
          <Fragment key={pane.id}>
            {idx > 0 && (
              <div
                className={'wf-pane-resizer' + (resizingPaneIndex === idx - 1 ? ' resizing' : '')}
                data-testid="pane-resizer"
                data-pane-index={idx - 1}
                role="separator"
                aria-orientation="vertical"
                aria-label={`Resize pane ${idx}`}
                onPointerDown={event => startPaneResize(event, idx - 1)}
              />
            )}
            {renderPane(pane, idx, panes.length)}
          </Fragment>
        ))}
      </div>
    )}
    {picker && (
      <InternalLinkPicker
        query={picker}
        activeIndex={activePickerIndex}
        nodes={effectiveNodeList}
        defaultParentLabel={defaultLinkParentLabel}
        breadcrumbsFor={nodeId => {
          const pId = placementByNode.get(nodeId)
          const p = pId ? derived.index.placements.get(pId) : undefined
          return buildBreadcrumbs(effectiveWorkspace, effectiveNodes, p?.parentPlacementId ?? null)
        }}
        onActive={index => setPicker(previous => previous ? { ...previous, active: index } : previous)}
        onChoose={chooseReference}
        onCreateInDefault={title => createAndLinkReference(title, defaultLinkParentId)}
        onCreateInDestination={title => {
          setCreateLinkDest({
            placementId: picker.placementId,
            nodeId: picker.nodeId,
            tokenStart: picker.tokenStart,
            tokenEnd: picker.tokenEnd,
            title,
            target: picker.target,
          })
          setPicker(null)
        }}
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
        dateFormat={activeDateFormat}
        rect={{ left: dateSuggest.rect.left, bottom: dateSuggest.rect.bottom }}
        onAccept={() => acceptDateSuggestion(dateSuggest)}
        onOpenPicker={openDatePickerFromSuggestion}
      />
    )}
    {datePicker && (
      <DatePickerPopover
        initialDate={datePicker.mode === 'insert' ? datePicker.initialDate : datePicker.mark.date}
        initialEndDate={datePicker.mode === 'insert' ? datePicker.initialEndDate : datePicker.mark.endDate}
        initialTime={datePicker.mode === 'insert' ? datePicker.initialTime : datePicker.mark.time}
        initialEndTime={datePicker.mode === 'insert' ? datePicker.initialEndTime : datePicker.mark.endTime}
        canRemove={datePicker.mode === 'edit'}
        dateFormat={activeDateFormat}
        timeFormat={activeTimeFormat}
        weekStart={activeWeekStart}
        foundDates={foundDates}
        rect={datePicker.rect}
        onConfirm={confirmDatePicker}
        onRemove={
          datePicker.mode === 'edit'
            ? () => removeDateTag(datePicker.placementId, datePicker.nodeId, datePicker.mark, datePicker.target ?? 'content')
            : undefined
        }
        onChangeDateFormat={nextFormat => void handleUpdateSettings({ dateFormat: nextFormat })}
        onOpenFormatSettings={() => {
          setDatePicker(null)
          setSettingsOpen(true)
        }}
        onJumpToFoundDate={targetPlacementId => {
          setDatePicker(null)
          go(targetPlacementId)
        }}
        onClose={reason => {
          const returnPlacementId = datePicker.placementId
          const returnOffset = datePicker.mode === 'insert' ? datePicker.tokenEnd : datePicker.mark.end
          const returnTarget = datePicker.target ?? 'content'
          setDatePicker(null)
          if (reason === 'escape') {
            if (returnTarget === 'note') restoreNoteCaret(returnPlacementId, returnOffset, returnOffset)
            else restoreCaret(returnPlacementId, returnOffset, returnOffset)
          }
        }}
      />
    )}
    <MultiSelectMenu
      count={selectedIds.size}
      shortcutsOpen={shortcutsOpen}
      onComplete={batchCompleteSelected}
      onToggleBold={() => batchToggleFormat('bold')}
      onIndent={batchIndentSelected}
      onOutdent={batchOutdentSelected}
      onConvertToCodeBlock={batchConvertToCodeBlock}
      onSetLayoutMode={batchSetLayoutMode}
      onMove={() => setBatchMoveOpen(true)}
      onMoveToday={() => movePlacementsToCalendarDate([...selectedIds], resolveCalendarQuickDate('today', new Date(), activeWeekStart))}
      onMoveTomorrow={() => movePlacementsToCalendarDate([...selectedIds], resolveCalendarQuickDate('tomorrow', new Date(), activeWeekStart))}
      onMoveNextWeek={() => movePlacementsToCalendarDate([...selectedIds], resolveCalendarQuickDate('next-week', new Date(), activeWeekStart))}
      onMoveDate={rect => setMoveToDateTarget({ placementIds: [...selectedIds], rect })}
      onDuplicate={batchDuplicateSelected}
      onMirror={batchMirrorSelected}
      onExpandAll={batchExpandAllSelected}
      onCollapseAll={batchCollapseAllSelected}
      onExport={batchExportSelected}
      onDelete={batchDeleteSelected}
      onClear={clearSelection}
    />
    <SelectionToolbar
      nodes={effectiveNodes}
      linkTriggerToken={linkTriggerToken}
      onFormat={applyFormat}
      onLink={applyLinkSelection}
      onSetNodeType={setNodeTypeFromToolbar}
      onColor={applyColorSelection}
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
    {quickJumpOpen && (
      <QuickJumpModal
        workspace={effectiveWorkspace}
        nodes={effectiveNodes}
        starred={starred}
        shortcuts={shortcuts}
        onJumpPlacement={placementId => go(placementId)}
        onOpenStarredSearch={openStarredSearch}
        onOpenShortcut={handleOpenShortcut}
        onSaveShortcut={handleSaveShortcut}
        onDeleteShortcut={handleDeleteShortcut}
        onClose={() => setQuickJumpOpen(false)}
      />
    )}
    {shortcutPrompt && (
      <ShortcutPromptModal
        title={shortcutPrompt.title}
        initialCode={shortcutPrompt.initialCode}
        existingId={shortcutPrompt.existingId}
        onSave={code => handleSaveShortcut({
          existingId: shortcutPrompt.existingId,
          code,
          targetType: shortcutPrompt.targetType,
          placementId: shortcutPrompt.placementId,
          query: shortcutPrompt.query,
          label: shortcutPrompt.label,
        })}
        onDelete={shortcutPrompt.existingId ? handleDeleteShortcut : undefined}
        onClose={() => setShortcutPrompt(null)}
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
    {tagManagerOpen && (
      <TagManagerModal
        tags={effectiveTagIndex}
        onRenameTag={handleRenameTag}
        onSelectColor={async (tag, color) => {
          await handleSelectTagColor(tag, color)
          fetchTags().then(setTagIndex).catch(() => {})
        }}
        onFilterTag={tag => updateQuery(tag)}
        onClose={() => setTagManagerOpen(false)}
        fallbackFocus={() => moreMenuBtnRef.current}
      />
    )}
    {shortcutsOpen && (
      <ShortcutsDrawer
        onClose={() => setShortcutsOpen(false)}
        fallbackFocus={() => moreMenuBtnRef.current}
      />
    )}
    {settingsOpen && (
      <SettingsModal
        settings={settings}
        onUpdate={patch => void handleUpdateSettings(patch)}
        onClose={() => setSettingsOpen(false)}
        fallbackFocus={() => moreMenuBtnRef.current}
      />
    )}
    {calendarLayoutOpen && (
      <CalendarLayoutModal
        layout={calendarLayout}
        onSave={handleSaveCalendarLayout}
        onOpenDateOptions={() => setSettingsOpen(true)}
        onClose={() => setCalendarLayoutOpen(false)}
        fallbackFocus={() =>
          document.querySelector<HTMLElement>('[data-testid="calendar-picker-btn"]')
          ?? document.querySelector<HTMLElement>('[data-testid="calendar-today-button"]')
        }
      />
    )}
    {moveToDateTarget && (
      <MoveToDatePopover
        rect={moveToDateTarget.rect}
        dotDates={calendarDotDates}
        weekStart={activeWeekStart}
        count={moveToDateTarget.placementIds.length}
        onSelectDate={iso => movePlacementsToCalendarDate(
          moveToDateTarget.placementIds,
          iso,
          moveToDateTarget.editCmd,
          moveToDateTarget.beforeCursor,
        )}
        onClose={() => setMoveToDateTarget(null)}
      />
    )}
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
      onChoose={destinationId => moveRowToDestination(movePicker, destinationId, 'bottom')}
      onChooseWithPosition={(destinationId, pos) => moveRowToDestination(movePicker, destinationId, pos)}
      onClose={() => setMovePicker(null)}
      fallbackFocus={() => mirrorMenuButton(movePicker.placement.id)}
    />}
    {batchMoveOpen && selectedIds.size > 0 && <MovePickerModal
      sourceTitle={`${selectedIds.size} selected ${selectedIds.size === 1 ? 'item' : 'items'}`}
      destinations={batchMoveDestinations()}
      onChoose={destinationId => batchMoveSelectedTo(destinationId, 'bottom')}
      onChooseWithPosition={(destinationId, pos) => batchMoveSelectedTo(destinationId, pos)}
      onClose={() => setBatchMoveOpen(false)}
    />}
    {templatePicker && (
      <TemplatePickerModal
        templates={templateOptions}
        onChoose={chooseTemplateFromPicker}
        onClose={closeTemplatePicker}
      />
    )}
    {mirrorLocationsFor && (
      <MirrorLocationsModal
        title={mirrorLocationsFor.node.text.text || 'Untitled'}
        locations={mirrorLocationItems}
        onJump={placementId => {
          setMirrorLocationsFor(null)
          const hadQuery = Boolean(query.trim())
          if (hadQuery) updateQuery('')
          go(placementId, { clearQuery: hadQuery })
        }}
        onDeleteAll={() => {
          const targetRow = mirrorLocationsFor
          setMirrorLocationsFor(null)
          setConfirmDelete(targetRow)
        }}
        onClose={() => setMirrorLocationsFor(null)}
      />
    )}
    {linkPopover && (
      <LinkPopover
        text={(
          (linkPopover.target === 'note' || linkPopover.target === 'page-note'
            ? effectiveNodeById(linkPopover.nodeId)?.note.text
            : effectiveNodeById(linkPopover.nodeId)?.text.text) ?? ''
        ).slice(linkPopover.mark.start, linkPopover.mark.end)}
        href={linkPopover.mark.href}
        rect={linkPopover.rect}
        onApply={handleApplyLinkPopover}
        onUnlink={handleUnlinkPopover}
        onClose={() => setLinkPopover(null)}
      />
    )}
    {createLinkDest && <MovePickerModal
      sourceTitle={createLinkDest.title}
      placeholder={`Create "${createLinkDest.title}" in…`}
      ariaLabel={`Create "${createLinkDest.title}" in`}
      destinations={mirrorDestinations(createLinkDest.nodeId)}
      onChoose={destinationId => createAndLinkReference(createLinkDest.title, destinationId, createLinkDest)}
      onClose={() => setCreateLinkDest(null)}
    />}
    {uploadProgress && (
      <div
        className="wf-upload-progress"
        data-testid="upload-progress"
        role="status"
        aria-live="polite"
      >
        Uploading {uploadProgress.filename} ({uploadProgress.index}/{uploadProgress.total})…
      </div>
    )}
    <button
      type="button"
      className="wf-mobile-quick-add"
      data-testid="mobile-quick-add"
      aria-label="Quick add"
      title="Quick add bullet"
      onClick={() => addChild(root)}
    >
      <Icon name="plus" size={18} />
    </button>
    {toastMessage && (
      <div
        className={'wf-toast' + (toastVariant === 'success' ? ' wf-toast-success' : '')}
        data-testid="toast"
        role="status"
        aria-live="polite"
      >
        <span>{toastMessage}</span>
        {toastAction && (
          <button
            type="button"
            className="wf-toast-action-btn"
            data-testid="toast-view-btn"
            onClick={toastAction.onClick}
          >
            {toastAction.label}
          </button>
        )}
        {toastAction?.showUndo && (
          <button
            type="button"
            className="wf-toast-action-btn"
            data-testid="toast-undo-btn"
            onClick={() => {
              setToastMessage(null)
              setToastAction(null)
              enqueue(() => historyCommand('undo'), { restore: false, refreshMeta: true })
            }}
          >
            Undo
          </button>
        )}
      </div>
    )}
    {confirmDelete && <ConfirmDelete
      row={confirmDelete}
      onCancel={() => setConfirmDelete(null)}
      onConfirm={() => deleteAllMirrors(confirmDelete)}
    />}
  </div>
}

function Bootstrap() {
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; db: Awaited<ReturnType<typeof connect>>; meta: InitialAppMeta }
    | { status: 'error'; message: string }
  >({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setState({ status: 'loading' })
    Promise.all([
      connect(),
      loadAttachments().catch(() => [] as Attachment[]),
      loadStarred().catch(() => [] as StarredItem[]),
      listShortcuts().catch(() => [] as ShortcutItem[]),
      fetchFoundDates().catch(() => [] as FoundDateItem[]),
      loadTagColors().catch(() => ({} as Record<string, string>)),
      loadSettings().catch(() => ({} as AppSettings)),
      loadAllBacklinks().catch(() => [] as BacklinkEntry[]),
    ])
      .then(([db, attachments, starred, shortcuts, foundDates, tagColorMap, settings, allBacklinks]) => {
        if (active) {
          setState({
            status: 'ready',
            db,
            meta: { attachments, starred, shortcuts, foundDates, tagColorMap, settings, allBacklinks },
          })
        }
      })
      .catch(caught => {
        if (active) setState({ status: 'error', message: caught instanceof Error ? caught.message : String(caught) })
      })
    return () => { active = false }
  }, [attempt])

  if (state.status === 'loading') {
    return (
      <div className="wf-loading" role="status" aria-live="polite">
        Loading OneList…
      </div>
    )
  }
  if (state.status === 'error') {
    return (
      <div className="wf-fatal-error">
        <article className="wf-fatal-error-card" role="alert">
          <h1>Storage unavailable</h1>
          <p>{state.message}</p>
          <button type="button" className="primary" onClick={() => setAttempt(n => n + 1)}>
            Retry
          </button>
        </article>
      </div>
    )
  }
  return <App db={state.db} initialMeta={state.meta} />
}

const mount = createRoot(document.getElementById('root')!)
mount.render(<Bootstrap />)
