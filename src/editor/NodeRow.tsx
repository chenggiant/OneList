import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import type { Node, NodeId, PlacementId } from '../domain'
import type { Row } from '../workspace'
import type { Query } from '../search'
import { Icon } from '../icons'
import { EditorSuggestions, SearchPreview } from '../SearchControls'
import { reconcileReferences } from './richText'
import { RichPreview } from './RichPreview'
import { PlainTextEditor, type LinkQueryState } from './PlainTextEditor'
import { NoteEditor } from './NoteEditor'

export type NodeRowChrome = {
  className?: string
  indent?: number
  handle?: ReactNode
  boardRole?: 'column' | 'card'
  dragKind?: string
  dragId?: string
  style?: CSSProperties
}

export type RowSuggestions = {
  items: string[]
  activeIndex: number
  onPick: (item: string) => void
  onHover: (index: number) => void
}

type Props = {
  row: Row
  nodes: ReadonlyMap<NodeId, Node>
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
  onNoteChange: (placementId: PlacementId, node: Node, value: string, after: { start: number; end: number }) => void
  onNoteExit: (placementId: PlacementId, node: Node, reason: 'escape' | 'shiftEnter') => void
  onNavigate: (nodeId: NodeId) => void
}

export function NodeRow({
  row,
  nodes,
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
  onNoteChange,
  onNoteExit,
  onNavigate,
}: Props) {
  const { placement, node } = row
  const displayDoc = reconcileReferences(node.text, [...nodes.values()])
  const hasPreview = displayDoc.marks.length > 0
  const noteVisible = Boolean(node.note.text) || noteOpen
  const indent = chrome.indent ?? row.depth
  return (
    <div
      className={'row' + (node.completedAt ? ' done' : '') + (chrome.className ? ' ' + chrome.className : '')}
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
      <div className="line" style={{ marginLeft: indent * 30 }}>
        {hasChildren
          ? <button type="button" className="expand" data-testid="node-toggle" aria-label="Toggle collapse" onClick={() => onToggleCollapse(placement.id)}><Icon name={placement.collapsed ? 'right' : 'down'} size={14} /></button>
          : <span className="expand" />}
        <a
          className="dot"
          href={'#/' + placement.id}
          data-testid="node-bullet"
          aria-label="Zoom"
          onClick={event => { event.preventDefault(); onZoom(placement.id) }}
        ><i /></a>
        {chrome.handle}
        <div className="mirror-controls">
          <button
            type="button"
            title="Mirror options"
            data-testid="mirror-menu-button"
            aria-haspopup="true"
            aria-expanded={mirrorMenuOpen}
            onClick={event => {
              event.stopPropagation()
              onToggleMirrorMenu(placement.id)
            }}
          >Mirror</button>
          {mirrorMenuOpen && <div className="row-menu" data-testid="mirror-menu">
            <button type="button" onClick={() => onCreateMirror(row)}>Create mirror</button>
            {occurrenceCount > 1 && <button type="button" onClick={() => onDetachMirror(row)}>Detach mirror</button>}
            <button type="button" onClick={() => onRemoveOccurrence(row)}>Remove occurrence</button>
            <button type="button" className="danger" onClick={() => onDeleteAllMirrors(row)}>Delete all mirrors</button>
          </div>}
        </div>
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
            {hasPreview && <RichPreview doc={node.text} nodes={nodes} onNavigate={onNavigate} />}
          </div>
          {noteVisible && (
            <NoteEditor
              placementId={placement.id}
              text={node.note.text}
              onChange={(value, after) => onNoteChange(placement.id, node, value, after)}
              onExit={reason => onNoteExit(placement.id, node, reason)}
            />
          )}
          {searchHit && <SearchPreview node={node} query={searchQuery} onFilter={onFilterToken} />}
          {suggestions && <EditorSuggestions {...suggestions} />}
        </div>
      </div>
    </div>
  )
}
