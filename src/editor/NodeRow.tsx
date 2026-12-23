import { memo, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { Attachment, BacklinkEntry, Mark, Node, NodeId, PlacementId, RichText, Workspace } from '../domain'
import type { Row } from '../workspace'
import type { Query } from '../search'
import { BulletMark, ExpandTriangle, RowDotsIcon } from '../icons'
import { EditorSuggestions, SearchPreview } from '../SearchControls'
import { referenceTitle } from './richText'
import { RichPreview } from './RichPreview'
import { PlainTextEditor, type DateQueryState, type LinkQueryState, type MirrorQueryState, type PastedLine, type SlashQueryState } from './PlainTextEditor'
import { NoteEditor } from './NoteEditor'
import { AttachmentsView } from './AttachmentsView'
import { InlineBacklinks } from './InlineBacklinks'
import { DragHandle } from '../drag'
import { samePlacement, sameRichText } from '../derived'

export type NodeRowChrome = {
  className?: string
  indent?: number
  boardRole?: 'column' | 'card'
  dragKind?: string
  dragId?: string
  handleKind?: 'row' | 'card'
  handleLabel?: string
  style?: CSSProperties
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
  mirrorMenuOpen: boolean
  suggestions?: RowSuggestions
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
  if (!a || !b) {
    const left = a ?? {}
    const right = b ?? {}
    return left.className === right.className
      && left.indent === right.indent
      && left.boardRole === right.boardRole
      && left.dragKind === right.dragKind
      && left.dragId === right.dragId
      && left.handleKind === right.handleKind
      && left.handleLabel === right.handleLabel
      && sameStyle(left.style, right.style)
  }
  return a.className === b.className
    && a.indent === b.indent
    && a.boardRole === b.boardRole
    && a.dragKind === b.dragKind
    && a.dragId === b.dragId
    && a.handleKind === b.handleKind
    && a.handleLabel === b.handleLabel
    && sameStyle(a.style, b.style)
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

function propsEqual(prev: Props, next: Props): boolean {
  if (!samePlacement(prev.row.placement, next.row.placement) || prev.row.depth !== next.row.depth) return false
  if (prev.row.node.id !== next.row.node.id
    || prev.row.node.completedAt !== next.row.node.completedAt
    || prev.row.node.layoutMode !== next.row.node.layoutMode) return false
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
    || prev.tagColors !== next.tagColors) return false
  if (next.backlinks.length > 0 && (prev.workspace !== next.workspace || prev.nodes !== next.nodes)) return false
  if (!sameChrome(prev.chrome, next.chrome) || !sameSuggestions(prev.suggestions, next.suggestions)) return false
  return prev.onToggleCollapse === next.onToggleCollapse
    && prev.onZoom === next.onZoom
    && prev.onToggleMirrorMenu === next.onToggleMirrorMenu
    && prev.onCreateMirror === next.onCreateMirror
    && prev.onDetachMirror === next.onDetachMirror
    && prev.onRemoveOccurrence === next.onRemoveOccurrence
    && prev.onDeleteAllMirrors === next.onDeleteAllMirrors
    && prev.onToggleComplete === next.onToggleComplete
    && prev.onToggleLayout === next.onToggleLayout
    && prev.onToggleCodeBlock === next.onToggleCodeBlock
    && prev.onAddNote === next.onAddNote
    && prev.onOpenMovePicker === next.onOpenMovePicker
    && prev.onBulletPointerDown === next.onBulletPointerDown
    && prev.onUploadFileRequest === next.onUploadFileRequest
    && prev.onDropFiles === next.onDropFiles
    && prev.onPasteFiles === next.onPasteFiles
    && prev.onPasteLines === next.onPasteLines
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
    && prev.onFilterToken === next.onFilterToken
    && prev.onToggleTag === next.onToggleTag
    && prev.onOpenTagColor === next.onOpenTagColor
    && prev.onEditDate === next.onEditDate
    && prev.onSearchDate === next.onSearchDate
    && prev.onRemoveDate === next.onRemoveDate
    && prev.onNoteChange === next.onNoteChange
    && prev.onNoteExit === next.onNoteExit
    && prev.onNoteNavigate === next.onNoteNavigate
    && prev.onNavigate === next.onNavigate
    && prev.onOpenBacklinkSource === next.onOpenBacklinkSource
    && prev.onDragStart === next.onDragStart
}

export const NodeRow = memo(function NodeRow({
  row,
  workspace,
  nodes,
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
  mirrorMenuOpen,
  suggestions,
  onToggleCollapse,
  onZoom,
  onToggleMirrorMenu,
  onCreateMirror,
  onDetachMirror,
  onRemoveOccurrence,
  onDeleteAllMirrors,
  onToggleComplete,
  onToggleLayout,
  onToggleCodeBlock,
  onAddNote,
  onOpenMovePicker,
  onBulletPointerDown,
  onUploadFileRequest,
  onDropFiles,
  onPasteFiles,
  onPasteLines,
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
  onFilterToken,
  onToggleTag,
  onOpenTagColor,
  onEditDate,
  onSearchDate,
  onRemoveDate,
  onNoteChange,
  onNoteExit,
  onNoteNavigate,
  onNavigate,
  onOpenBacklinkSource,
  onDragStart,
}: Props) {
  const [dragOverFiles, setDragOverFiles] = useState(false)
  const [copiedCode, setCopiedCode] = useState(false)
  const { placement, node } = row
  const isCodeBlock = node.layoutMode === 'code'
  const existingDateRanges = node.text.marks.filter((m): m is Extract<Mark, { kind: 'date' }> => m.kind === 'date')
  const hasPreview = !isCodeBlock && (displayDoc.marks.length > 0 || (searchHit && searchQuery.text.length > 0))
  const hasReference = !isCodeBlock && displayDoc.marks.some(mark => mark.kind === 'reference')
  const noteVisible = Boolean(node.note.text) || noteOpen
  const indent = chrome.indent ?? row.depth
  const isBoardItem = Boolean(chrome.boardRole) || Boolean(chrome.className?.includes('board-'))
  const isFolded = placement.collapsed && hasChildren
  return (
    <div
      className={
        'row'
        + (node.completedAt ? ' done' : '')
        + (isFolded ? ' folded' : '')
        + (isMirrorRoot ? ' mirrored' : '')
        + (isCodeBlock ? ' code-block-row' : '')
        + (selected ? ' addedToSelection' : '')
        + (dragOverFiles ? ' wf-file-drop-target' : '')
        + (chrome.className ? ' ' + chrome.className : '')
      }
      id={'item-' + placement.id}
      style={chrome.style}
      data-testid="node-row"
      data-placement-id={placement.id}
      data-node-id={node.id}
      data-depth={row.depth}
      data-collapsed={placement.collapsed}
      data-node-type={isCodeBlock ? 'code-block' : undefined}
      data-selected={selected ? 'true' : undefined}
      data-board-role={chrome.boardRole}
      data-drag-kind={chrome.dragKind}
      data-drag-id={chrome.dragId}
      onDragOver={event => {
        if (event.dataTransfer?.types?.includes('Files')) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          if (!dragOverFiles) setDragOverFiles(true)
        }
      }}
      onDragLeave={event => {
        if (dragOverFiles && (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget as globalThis.Node))) {
          setDragOverFiles(false)
        }
      }}
      onDrop={event => {
        if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
          event.preventDefault()
          event.stopPropagation()
          setDragOverFiles(false)
          onDropFiles(node.id, Array.from(event.dataTransfer.files))
        } else if (dragOverFiles) {
          setDragOverFiles(false)
        }
      }}
      onFocus={() => onRowFocus(placement.id)}
      onBlur={event => {
        const next = event.relatedTarget
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) onRowBlur(placement.id)
      }}
    >
      {!isBoardItem && indent > 0 && Array.from({ length: indent }, (_, level) => (
        <span
          key={level}
          className="guide"
          aria-hidden="true"
          style={{ left: level * 36 + 10 }}
        />
      ))}
      <div className="line" style={!isBoardItem && indent > 0 ? { marginLeft: indent * 36 } : undefined}>
        <div className="row-gutter">
          {chrome.handleKind && (
            <DragHandle
              label={chrome.handleLabel ?? (chrome.handleKind === 'card' ? 'Drag card' : 'Drag to move')}
              onPointerDown={event => onDragStart(event, placement.id, chrome.handleKind!)}
            />
          )}
          <div className="mirror-controls">
            <button
              type="button"
              className="row-dots-btn"
              title="Mirror options"
              aria-label="Mirror options"
              data-testid="mirror-menu-button"
              aria-haspopup="true"
              aria-expanded={mirrorMenuOpen}
              onClick={event => {
                event.stopPropagation()
                onToggleMirrorMenu(placement.id)
              }}
            >
              <RowDotsIcon />
            </button>
            {mirrorMenuOpen && <div className="row-menu" data-testid="mirror-menu">
              <button
                type="button"
                data-testid="row-menu-complete"
                onClick={() => onToggleComplete(row)}
              >{node.completedAt ? 'Uncomplete' : 'Complete'}</button>
              <button
                type="button"
                data-testid="row-menu-note"
                onClick={() => onAddNote(row)}
              >{node.note.text ? 'Edit note' : 'Add note'}</button>
              <button
                type="button"
                data-testid="row-menu-layout"
                onClick={() => onToggleLayout(row)}
              >{node.layoutMode === 'board' ? 'Turn into List' : 'Turn into Board'}</button>
              <button
                type="button"
                data-testid="row-menu-code-block"
                onClick={() => onToggleCodeBlock(row)}
              >{isCodeBlock ? 'Turn into Bullet' : 'Turn into Code block'}</button>
              <button
                type="button"
                data-testid="row-menu-move"
                onClick={() => onOpenMovePicker(row)}
              >Move to…</button>
              <button
                type="button"
                data-testid="upload-file-menu-button"
                onClick={() => onUploadFileRequest(node.id)}
              >Upload file</button>
              <hr className="wf-menu-divider" />
              <button type="button" onClick={() => onCreateMirror(row)}>Create mirror</button>
              {occurrenceCount > 1 && <button type="button" onClick={() => onDetachMirror(row)}>Detach mirror</button>}
              <button type="button" onClick={() => onRemoveOccurrence(row)}>Remove occurrence</button>
              <button type="button" className="danger" onClick={() => onDeleteAllMirrors(row)}>Delete all mirrors</button>
            </div>}
          </div>
          {hasChildren && (
            <button
              type="button"
              className="expand"
              data-testid="node-toggle"
              aria-label="Toggle collapse"
              onClick={() => onToggleCollapse(placement.id)}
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
            if (!isBoardItem && !event.altKey && !event.shiftKey) {
              onBulletPointerDown(event, placement.id)
            }
          }}
          onClick={event => {
            event.preventDefault()
            if (event.altKey) onSelectRow(placement.id, 'toggle')
            else if (event.shiftKey) onSelectRow(placement.id, 'range')
            else onZoom(placement.id)
          }}
        >
          <span className="bullet-halo">
            <BulletMark mirrored={isMirrorRoot} />
          </span>
        </a>
        <div className="body">
          <div className={'editor' + (hasPreview ? ' has-preview' : '') + (hasReference ? ' has-reference' : '') + (isCodeBlock ? ' code-block' : '')}>
            <PlainTextEditor
              placementId={placement.id}
              nodeId={node.id}
              text={node.text.text}
              isCodeBlock={isCodeBlock}
              existingDateRanges={existingDateRanges}
              onInput={(value, before, after) => onTextInput(placement.id, node, value, before, after)}
              onKeyDown={(event, composing, currentText) => onTextKeyDown(event, row, composing, currentText)}
              onLinkQuery={onLinkQuery}
              onMirrorQuery={onMirrorQuery}
              onSlashQuery={onSlashQuery}
              onDateQuery={onDateQuery}
              onPasteFiles={files => onPasteFiles(node.id, files)}
              onPasteLines={lines => onPasteLines(placement.id, node, lines)}
              onSuggest={(text, caret) => onSuggest(placement.id, text, caret)}
              onBlur={() => onTextBlur(placement.id)}
            />
            {isCodeBlock && (
              <button
                type="button"
                className="code-block-copy"
                data-testid="code-block-copy"
                aria-label="Copy code"
                title="Copy code"
                onMouseDown={event => event.preventDefault()}
                onClick={() => {
                  void navigator.clipboard?.writeText(node.text.text).catch(() => {})
                  setCopiedCode(true)
                  setTimeout(() => setCopiedCode(false), 1500)
                }}
              >
                {copiedCode ? 'Copied' : 'Copy'}
              </button>
            )}
            {hasPreview && (
              <RichPreview
                doc={displayDoc}
                nodes={nodes}
                placementByNode={placementByNode}
                tagColors={tagColors}
                searchQuery={searchHit ? searchQuery : undefined}
                onNavigate={onNavigate}
                onToggleTag={onToggleTag}
                onOpenTagColor={onOpenTagColor}
                onEditDate={(mark, rect) => onEditDate(placement.id, node.id, mark, rect)}
                onSearchDate={onSearchDate}
                onRemoveDate={mark => onRemoveDate(placement.id, node.id, mark)}
              />
            )}
          </div>
          {noteVisible && (
            <NoteEditor
              placementId={placement.id}
              text={node.note.text}
              searchQuery={searchHit ? searchQuery : undefined}
              tagColors={tagColors}
              onChange={(value, after) => onNoteChange(placement.id, node, value, after)}
              onExit={reason => onNoteExit(placement.id, node, reason)}
              onNavigate={(direction, column) => onNoteNavigate(placement.id, node, direction, column)}
              onToggleTag={onToggleTag}
              onOpenTagColor={onOpenTagColor}
            />
          )}
          {attachments.length > 0 && (
            <AttachmentsView
              attachments={attachments}
              onResize={onResizeAttachment}
              onDelete={onDeleteAttachment}
              onOpenLightbox={onOpenLightbox}
            />
          )}
          {searchHit && <SearchPreview node={node} query={searchQuery} onFilter={onFilterToken} />}
          {suggestions && <EditorSuggestions
            items={suggestions.items}
            activeIndex={suggestions.activeIndex}
            rect={suggestions.rect}
            onPick={item => suggestions.onPick(placement.id, item)}
            onHover={index => suggestions.onHover(placement.id, index)}
          />}
        </div>
      </div>
      {!isBoardItem && !placement.collapsed && backlinks.length > 0 && (
        <InlineBacklinks
          entries={backlinks}
          workspace={workspace}
          nodes={nodes}
          depth={indent + 1}
          onOpenSource={onOpenBacklinkSource}
          onZoom={onZoom}
        />
      )}
    </div>
  )
}, propsEqual)
