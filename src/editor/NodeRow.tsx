import { memo, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { Mark, Node, NodeId, PlacementId, RichText } from '../domain'
import type { Row } from '../workspace'
import type { Query } from '../search'
import { BulletMark, ExpandTriangle, RowDotsIcon } from '../icons'
import { EditorSuggestions, SearchPreview } from '../SearchControls'
import { referenceTitle } from './richText'
import { RichPreview } from './RichPreview'
import { PlainTextEditor, type LinkQueryState } from './PlainTextEditor'
import { NoteEditor } from './NoteEditor'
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
  nodes: ReadonlyMap<NodeId, Node>
  displayDoc: RichText
  hasChildren: boolean
  occurrenceCount: number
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
    || prev.noteOpen !== next.noteOpen
    || prev.mirrorMenuOpen !== next.mirrorMenuOpen
    || prev.searchHit !== next.searchHit
    || prev.searchQuery !== next.searchQuery) return false
  if (!sameChrome(prev.chrome, next.chrome) || !sameSuggestions(prev.suggestions, next.suggestions)) return false
  return prev.onToggleCollapse === next.onToggleCollapse
    && prev.onZoom === next.onZoom
    && prev.onToggleMirrorMenu === next.onToggleMirrorMenu
    && prev.onCreateMirror === next.onCreateMirror
    && prev.onDetachMirror === next.onDetachMirror
    && prev.onRemoveOccurrence === next.onRemoveOccurrence
    && prev.onDeleteAllMirrors === next.onDeleteAllMirrors
    && prev.onTextInput === next.onTextInput
    && prev.onTextKeyDown === next.onTextKeyDown
    && prev.onLinkQuery === next.onLinkQuery
    && prev.onSuggest === next.onSuggest
    && prev.onTextBlur === next.onTextBlur
    && prev.onRowFocus === next.onRowFocus
    && prev.onRowBlur === next.onRowBlur
    && prev.onFilterToken === next.onFilterToken
    && prev.onToggleTag === next.onToggleTag
    && prev.onNoteChange === next.onNoteChange
    && prev.onNoteExit === next.onNoteExit
    && prev.onNavigate === next.onNavigate
    && prev.onDragStart === next.onDragStart
}

export const NodeRow = memo(function NodeRow({
  row,
  nodes,
  displayDoc,
  hasChildren,
  occurrenceCount,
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
  onTextInput,
  onTextKeyDown,
  onLinkQuery,
  onSuggest,
  onTextBlur,
  onRowFocus,
  onRowBlur,
  onFilterToken,
  onToggleTag,
  onNoteChange,
  onNoteExit,
  onNavigate,
  onDragStart,
}: Props) {
  const { placement, node } = row
  const hasPreview = displayDoc.marks.length > 0 || (searchHit && searchQuery.text.length > 0)
  const noteVisible = Boolean(node.note.text) || noteOpen
  const indent = chrome.indent ?? row.depth
  const isBoardItem = Boolean(chrome.boardRole) || Boolean(chrome.className?.includes('board-'))
  const isFolded = placement.collapsed && hasChildren
  const isMirrored = occurrenceCount > 1
  return (
    <div
      className={
        'row'
        + (node.completedAt ? ' done' : '')
        + (isFolded ? ' folded' : '')
        + (isMirrored ? ' mirrored' : '')
        + (chrome.className ? ' ' + chrome.className : '')
      }
      id={'item-' + placement.id}
      style={chrome.style}
      data-testid="node-row"
      data-placement-id={placement.id}
      data-node-id={node.id}
      data-depth={row.depth}
      data-collapsed={placement.collapsed}
      data-board-role={chrome.boardRole}
      data-drag-kind={chrome.dragKind}
      data-drag-id={chrome.dragId}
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
          style={{ left: level * 36 + 9 }}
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
          onClick={event => { event.preventDefault(); onZoom(placement.id) }}
        >
          <span className="bullet-halo">
            <BulletMark mirrored={isMirrored} />
          </span>
        </a>
        <div className="body">
          <div className={'editor' + (hasPreview ? ' has-preview' : '')}>
            <PlainTextEditor
              placementId={placement.id}
              nodeId={node.id}
              text={node.text.text}
              onInput={(value, before, after) => onTextInput(placement.id, node, value, before, after)}
              onKeyDown={(event, composing, currentText) => onTextKeyDown(event, row, composing, currentText)}
              onLinkQuery={onLinkQuery}
              onSuggest={(text, caret) => onSuggest(placement.id, text, caret)}
              onBlur={() => onTextBlur(placement.id)}
            />
            {hasPreview && (
              <RichPreview
                doc={displayDoc}
                nodes={nodes}
                searchQuery={searchHit ? searchQuery : undefined}
                onNavigate={onNavigate}
                onToggleTag={onToggleTag}
              />
            )}
          </div>
          {noteVisible && (
            <NoteEditor
              placementId={placement.id}
              text={node.note.text}
              searchQuery={searchHit ? searchQuery : undefined}
              onChange={(value, after) => onNoteChange(placement.id, node, value, after)}
              onExit={reason => onNoteExit(placement.id, node, reason)}
              onToggleTag={onToggleTag}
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
    </div>
  )
}, propsEqual)
