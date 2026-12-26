import { memo, type ReactNode } from 'react'
import { Icon } from './icons'
import type { Attachment, BacklinkEntry, NodeId, Placement, PlacementId } from './domain'
import type { Row } from './workspace'
import type { WorkspaceDerived } from './derived'
import { computeNumberedIndices, samePlacement, sameRow } from './derived'
import type { Query } from './search'
import type { NodeRowChrome } from './editor/NodeRow'

export type RenderRow = (row: Row, chrome?: NodeRowChrome) => ReactNode
export type BoardMode = 'board' | 'list'

export type BoardRowView = {
  openNotes: ReadonlySet<PlacementId>
  mirrorMenuFor: PlacementId | null
  editorSuggestions: { placementId: PlacementId; items: string[]; index: number } | null
  searchQuery: Query
  selectedIds: ReadonlySet<PlacementId>
  attachmentsByNode: ReadonlyMap<NodeId, readonly Attachment[]>
  backlinksByNode: ReadonlyMap<NodeId, readonly BacklinkEntry[]>
  tagColors: ReadonlyMap<string, string>
}

export type BoardProps = {
  derived: WorkspaceDerived
  boardPlacement: Placement
  baseDepth: number
  showCompleted: boolean
  includedIds?: ReadonlySet<PlacementId>
  inline?: boolean
  mode: BoardMode
  renderRow: RenderRow
  view: BoardRowView
  onAddChild: (parentId: PlacementId) => void
}

function rowsFor(
  derived: WorkspaceDerived,
  parentId: PlacementId,
  depth: number,
  showCompleted: boolean,
  includedIds?: ReadonlySet<PlacementId>,
): Row[] {
  const placements = derived.index.childrenByParent.get(parentId) ?? []
  const rows: Row[] = []
  for (const placement of placements) {
    if (includedIds && !includedIds.has(placement.id)) continue
    const node = placement.nodeId ? derived.index.nodes.get(placement.nodeId) : undefined
    if (!node || (!includedIds && !showCompleted && node.completedAt)) continue
    rows.push({ placement, node, depth })
  }
  return rows
}

function listChrome(row: Row, numberedIndex?: number): NodeRowChrome {
  return { dragKind: 'row', dragId: row.placement.id, handleKind: 'row', numberedIndex }
}

function renderNestedRows(
  derived: WorkspaceDerived,
  parentId: PlacementId,
  depth: number,
  indent: number,
  showCompleted: boolean,
  includedIds: ReadonlySet<PlacementId> | undefined,
  renderRow: RenderRow,
  view: BoardRowView,
  onAddChild: (parentId: PlacementId) => void,
  mode: BoardMode,
): ReactNode[] {
  const siblings = rowsFor(derived, parentId, depth, showCompleted, includedIds)
  const numberedIndices = computeNumberedIndices(siblings)
  return siblings.flatMap(row => {
    const numberedIndex = numberedIndices.get(row.placement.id)
    const rowElement = renderRow(row, mode === 'board'
      ? { className: 'board-nested-row', indent: 0, style: { paddingLeft: indent * 14 }, numberedIndex }
      : listChrome(row, numberedIndex))
    if (row.placement.collapsed && !includedIds) return [rowElement]
    if (row.node.layoutMode === 'board') {
      return [
        rowElement,
        <Board
          key={`${row.placement.id}-board`}
          derived={derived}
          boardPlacement={row.placement}
          baseDepth={depth + 1}
          showCompleted={showCompleted}
          includedIds={includedIds}
          inline
          mode="board"
          renderRow={renderRow}
          view={view}
          onAddChild={onAddChild}
        />,
      ]
    }
    return [
      rowElement,
      ...renderNestedRows(derived, row.placement.id, depth + 1, indent + 1, showCompleted, includedIds, renderRow, view, onAddChild, mode),
    ]
  })
}

type CardProps = {
  row: Row
  numberedIndex?: number
  derived: WorkspaceDerived
  depth: number
  showCompleted: boolean
  includedIds?: ReadonlySet<PlacementId>
  mode: BoardMode
  renderRow: RenderRow
  view: BoardRowView
  onAddChild: (parentId: PlacementId) => void
}

function cardPropsEqual(prev: CardProps, next: CardProps): boolean {
  if (!sameRow(prev.row, next.row)
    || prev.numberedIndex !== next.numberedIndex
    || prev.depth !== next.depth
    || prev.showCompleted !== next.showCompleted
    || prev.includedIds !== next.includedIds
    || prev.mode !== next.mode
    || prev.view !== next.view
    || prev.renderRow !== next.renderRow
    || prev.onAddChild !== next.onAddChild) return false
  if (prev.row.placement.collapsed && !prev.includedIds) return true
  const nested = prev.row.node.layoutMode === 'board'
    || next.row.node.layoutMode === 'board'
    || (prev.derived.childCounts.get(prev.row.placement.id) ?? 0) > 0
    || (next.derived.childCounts.get(next.row.placement.id) ?? 0) > 0
  return !nested || prev.derived === next.derived
}

const BoardCard = memo(function BoardCard({
  row,
  numberedIndex,
  derived,
  depth,
  showCompleted,
  includedIds,
  mode,
  renderRow,
  view,
  onAddChild,
}: CardProps) {
  const { placement, node } = row
  const boardMode = mode === 'board'
  const showChildren = !placement.collapsed || Boolean(includedIds)
  return (
    <div
      className={`${boardMode ? 'board-card' : 'projection-card'}${node.completedAt ? ' done' : ''}`}
      data-board-role={boardMode ? 'card' : undefined}
      data-board-placement-id={boardMode ? placement.id : undefined}
      data-drag-kind={boardMode ? 'card' : undefined}
      data-drag-id={boardMode ? placement.id : undefined}
    >
      {renderRow(row, boardMode
        ? { className: 'board-card-row', indent: 0, handleKind: 'card', handleLabel: 'Drag card', boardRole: 'card', numberedIndex }
        : listChrome(row, numberedIndex))}
      {showChildren && (
        node.layoutMode === 'board' ? (
          <Board
            derived={derived}
            boardPlacement={placement}
            baseDepth={depth + 1}
            showCompleted={showCompleted}
            includedIds={includedIds}
            inline
            mode="board"
            renderRow={renderRow}
            view={view}
            onAddChild={onAddChild}
          />
        ) : (
          <div className={boardMode ? 'board-card-children' : 'projection-children'}>
            {renderNestedRows(derived, placement.id, depth + 1, 1, showCompleted, includedIds, renderRow, view, onAddChild, mode)}
          </div>
        )
      )}
    </div>
  )
}, cardPropsEqual)

type ColumnProps = {
  column: Row
  numberedIndex?: number
  cards: Row[]
  derived: WorkspaceDerived
  baseDepth: number
  showCompleted: boolean
  includedIds?: ReadonlySet<PlacementId>
  mode: BoardMode
  renderRow: RenderRow
  view: BoardRowView
  onAddChild: (parentId: PlacementId) => void
}

function columnPropsEqual(prev: ColumnProps, next: ColumnProps): boolean {
  if (!sameRow(prev.column, next.column)
    || prev.numberedIndex !== next.numberedIndex
    || prev.baseDepth !== next.baseDepth
    || prev.showCompleted !== next.showCompleted
    || prev.includedIds !== next.includedIds
    || prev.mode !== next.mode
    || prev.view !== next.view
    || prev.renderRow !== next.renderRow
    || prev.onAddChild !== next.onAddChild) return false
  if (prev.cards.length !== next.cards.length) return false
  for (let index = 0; index < prev.cards.length; index++) {
    if (!sameRow(prev.cards[index], next.cards[index])) return false
  }
  if (prev.column.placement.collapsed && !prev.includedIds) return true
  const nested = (prev.mode === 'list' && (prev.column.node.layoutMode === 'board' || next.column.node.layoutMode === 'board'))
    || prev.cards.some(card => (!card.placement.collapsed || Boolean(prev.includedIds)) && (
      card.node.layoutMode === 'board'
      || (prev.derived.childCounts.get(card.placement.id) ?? 0) > 0
      || (next.derived.childCounts.get(card.placement.id) ?? 0) > 0
    ))
  return !nested || prev.derived === next.derived
}

const BoardColumn = memo(function BoardColumn({
  column,
  numberedIndex,
  cards,
  derived,
  baseDepth,
  showCompleted,
  includedIds,
  mode,
  renderRow,
  view,
  onAddChild,
}: ColumnProps) {
  const { placement, node } = column
  const boardMode = mode === 'board'
  const showChildren = !placement.collapsed || Boolean(includedIds)
  const cardNumberedIndices = computeNumberedIndices(cards)
  return (
    <div
      className={`${boardMode ? 'board-column' : 'projection-column'}${node.completedAt ? ' done' : ''}`}
      data-board-role={boardMode ? 'column' : undefined}
      data-board-placement-id={boardMode ? placement.id : undefined}
      data-drag-kind={boardMode ? 'column' : undefined}
      data-drag-id={boardMode ? placement.id : undefined}
    >
      {renderRow(column, boardMode
        ? { className: 'board-column-row', indent: 0, boardRole: 'column', numberedIndex }
        : listChrome(column, numberedIndex))}
      {showChildren && (
        <div className={boardMode ? 'board-cards' : 'projection-cards'}>
          {!boardMode && node.layoutMode === 'board'
            ? <Board
                derived={derived}
                boardPlacement={placement}
                baseDepth={baseDepth + 1}
                showCompleted={showCompleted}
                includedIds={includedIds}
                inline
                mode="board"
                renderRow={renderRow}
                view={view}
                onAddChild={onAddChild}
              />
            : cards.map(card => (
                <BoardCard
                  key={card.placement.id}
                  row={card}
                  numberedIndex={cardNumberedIndices.get(card.placement.id)}
                  derived={derived}
                  depth={baseDepth + 1}
                  showCompleted={showCompleted}
                  includedIds={includedIds}
                  mode={mode}
                  renderRow={renderRow}
                  view={view}
                  onAddChild={onAddChild}
                />
              ))}
          {boardMode && !includedIds && (
            <button
              type="button"
              className="board-add-card"
              data-testid="add-card"
              aria-label="Add card"
              title="Add card"
              onClick={() => onAddChild(placement.id)}
            >
              <Icon name="plus" size={16} />
            </button>
          )}
        </div>
      )}
    </div>
  )
}, columnPropsEqual)

function boardPropsEqual(prev: BoardProps, next: BoardProps): boolean {
  return prev.derived === next.derived
    && samePlacement(prev.boardPlacement, next.boardPlacement)
    && prev.baseDepth === next.baseDepth
    && prev.showCompleted === next.showCompleted
    && prev.includedIds === next.includedIds
    && prev.inline === next.inline
    && prev.mode === next.mode
    && prev.view === next.view
    && prev.renderRow === next.renderRow
    && prev.onAddChild === next.onAddChild
}

export const Board = memo(function Board({
  derived,
  boardPlacement,
  baseDepth,
  showCompleted,
  includedIds,
  inline = false,
  mode,
  renderRow,
  view,
  onAddChild,
}: BoardProps) {
  const boardMode = mode === 'board'
  const columns = rowsFor(derived, boardPlacement.id, baseDepth, showCompleted, includedIds)
  const columnNumberedIndices = computeNumberedIndices(columns)
  return (
    <div
      className={inline ? (boardMode ? 'board inline-board' : 'projection inline-board') : (boardMode ? 'board' : 'projection')}
      data-testid={boardMode ? 'board' : undefined}
      data-board-placement-id={boardMode ? boardPlacement.id : undefined}
    >
      {columns.map(column => (
        <BoardColumn
          key={column.placement.id}
          column={column}
          numberedIndex={columnNumberedIndices.get(column.placement.id)}
          cards={column.placement.collapsed && !includedIds ? [] : rowsFor(derived, column.placement.id, baseDepth + 1, showCompleted, includedIds)}
          derived={derived}
          baseDepth={baseDepth}
          showCompleted={showCompleted}
          includedIds={includedIds}
          mode={mode}
          renderRow={renderRow}
          view={view}
          onAddChild={onAddChild}
        />
      ))}
      {boardMode && !includedIds && (
        <button
          type="button"
          className={columns.length === 0 ? 'board-add-column board-add-column-empty' : 'board-add-column'}
          data-testid="add-column"
          aria-label="Add column"
          title="Add column"
          onClick={() => onAddChild(boardPlacement.id)}
        >
          <Icon name="plus" size={18} />
          {columns.length === 0 && <span>Add column</span>}
        </button>
      )}
    </div>
  )
}, boardPropsEqual)
