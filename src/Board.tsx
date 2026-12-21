import { memo, type ReactNode } from 'react'
import type { Placement, PlacementId } from './domain'
import type { Row } from './workspace'
import type { WorkspaceDerived } from './derived'
import { samePlacement, sameRow } from './derived'
import type { Query } from './search'
import type { NodeRowChrome } from './editor/NodeRow'

export type RenderRow = (row: Row, chrome?: NodeRowChrome) => ReactNode

export type BoardRowView = {
  openNotes: ReadonlySet<PlacementId>
  mirrorMenuFor: PlacementId | null
  editorSuggestions: { placementId: PlacementId; items: string[]; index: number } | null
  searchQuery: Query
}

export type BoardProps = {
  derived: WorkspaceDerived
  boardPlacement: Placement
  baseDepth: number
  showCompleted: boolean
  inline?: boolean
  renderRow: RenderRow
  view: BoardRowView
  onAddChild: (parentId: PlacementId) => void
}

function rowsFor(
  derived: WorkspaceDerived,
  parentId: PlacementId,
  depth: number,
  showCompleted: boolean,
): Row[] {
  const placements = derived.index.childrenByParent.get(parentId) ?? []
  const rows: Row[] = []
  for (const placement of placements) {
    const node = placement.nodeId ? derived.index.nodes.get(placement.nodeId) : undefined
    if (!node || (!showCompleted && node.completedAt)) continue
    rows.push({ placement, node, depth })
  }
  return rows
}

function renderNestedRows(
  derived: WorkspaceDerived,
  parentId: PlacementId,
  depth: number,
  indent: number,
  showCompleted: boolean,
  renderRow: RenderRow,
  view: BoardRowView,
  onAddChild: (parentId: PlacementId) => void,
): ReactNode[] {
  return rowsFor(derived, parentId, depth, showCompleted).flatMap(row => {
    const rowElement = renderRow(row, {
      className: 'board-nested-row',
      indent: 0,
      style: { paddingLeft: indent * 14 },
    })
    if (row.placement.collapsed) return [rowElement]
    if (row.node.layoutMode === 'board') {
      return [
        rowElement,
        <Board
          key={`${row.placement.id}-board`}
          derived={derived}
          boardPlacement={row.placement}
          baseDepth={depth + 1}
          showCompleted={showCompleted}
          inline
          renderRow={renderRow}
          view={view}
          onAddChild={onAddChild}
        />,
      ]
    }
    return [
      rowElement,
      ...renderNestedRows(derived, row.placement.id, depth + 1, indent + 1, showCompleted, renderRow, view, onAddChild),
    ]
  })
}

type CardProps = {
  row: Row
  derived: WorkspaceDerived
  depth: number
  showCompleted: boolean
  renderRow: RenderRow
  view: BoardRowView
  onAddChild: (parentId: PlacementId) => void
}

function cardPropsEqual(prev: CardProps, next: CardProps): boolean {
  if (!sameRow(prev.row, next.row)
    || prev.depth !== next.depth
    || prev.showCompleted !== next.showCompleted
    || prev.view !== next.view
    || prev.renderRow !== next.renderRow
    || prev.onAddChild !== next.onAddChild) return false
  if (prev.row.placement.collapsed) return true
  const nested = prev.row.node.layoutMode === 'board'
    || (prev.derived.childCounts.get(prev.row.placement.id) ?? 0) > 0
  return !nested || prev.derived === next.derived
}

const BoardCard = memo(function BoardCard({
  row,
  derived,
  depth,
  showCompleted,
  renderRow,
  view,
  onAddChild,
}: CardProps) {
  const { placement, node } = row
  return (
    <div
      className={`board-card${node.completedAt ? ' done' : ''}`}
      data-board-role="card"
      data-board-placement-id={placement.id}
      data-drag-kind="card"
      data-drag-id={placement.id}
    >
      {renderRow(row, {
        className: 'board-card-row',
        indent: 0,
        handleKind: 'card',
        handleLabel: 'Drag card',
        boardRole: 'card',
      })}
      {!placement.collapsed && (
        node.layoutMode === 'board' ? (
          <Board
            derived={derived}
            boardPlacement={placement}
            baseDepth={depth + 1}
            showCompleted={showCompleted}
            inline
            renderRow={renderRow}
            view={view}
            onAddChild={onAddChild}
          />
        ) : (
          <div className="board-card-children">
            {renderNestedRows(derived, placement.id, depth + 1, 1, showCompleted, renderRow, view, onAddChild)}
          </div>
        )
      )}
    </div>
  )
}, cardPropsEqual)

type ColumnProps = {
  column: Row
  cards: Row[]
  derived: WorkspaceDerived
  baseDepth: number
  showCompleted: boolean
  renderRow: RenderRow
  view: BoardRowView
  onAddChild: (parentId: PlacementId) => void
}

function columnPropsEqual(prev: ColumnProps, next: ColumnProps): boolean {
  if (!sameRow(prev.column, next.column)
    || prev.baseDepth !== next.baseDepth
    || prev.showCompleted !== next.showCompleted
    || prev.view !== next.view
    || prev.renderRow !== next.renderRow
    || prev.onAddChild !== next.onAddChild) return false
  if (prev.cards.length !== next.cards.length) return false
  for (let index = 0; index < prev.cards.length; index++) {
    if (!sameRow(prev.cards[index], next.cards[index])) return false
  }
  if (prev.column.placement.collapsed) return true
  const nested = prev.cards.some(card => !card.placement.collapsed && (
    card.node.layoutMode === 'board'
    || (prev.derived.childCounts.get(card.placement.id) ?? 0) > 0
  ))
  return !nested || prev.derived === next.derived
}

const BoardColumn = memo(function BoardColumn({
  column,
  cards,
  derived,
  baseDepth,
  showCompleted,
  renderRow,
  view,
  onAddChild,
}: ColumnProps) {
  const { placement, node } = column
  return (
    <div
      className={`board-column${node.completedAt ? ' done' : ''}`}
      data-board-role="column"
      data-board-placement-id={placement.id}
      data-drag-kind="column"
      data-drag-id={placement.id}
    >
      {renderRow(column, { className: 'board-column-row', indent: 0, boardRole: 'column' })}
      {!placement.collapsed && (
        <div className="board-cards">
          {cards.map(card => (
            <BoardCard
              key={card.placement.id}
              row={card}
              derived={derived}
              depth={baseDepth + 1}
              showCompleted={showCompleted}
              renderRow={renderRow}
              view={view}
              onAddChild={onAddChild}
            />
          ))}
          <button
            type="button"
            className="board-add-card"
            data-testid="add-card"
            title="Add card"
            onClick={() => onAddChild(placement.id)}
          >
            + Add card
          </button>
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
    && prev.inline === next.inline
    && prev.view === next.view
    && prev.renderRow === next.renderRow
    && prev.onAddChild === next.onAddChild
}

export const Board = memo(function Board({
  derived,
  boardPlacement,
  baseDepth,
  showCompleted,
  inline = false,
  renderRow,
  view,
  onAddChild,
}: BoardProps) {
  const columns = rowsFor(derived, boardPlacement.id, baseDepth, showCompleted)
  return (
    <div className={inline ? 'board inline-board' : 'board'} data-testid="board" data-board-placement-id={boardPlacement.id}>
      {columns.map(column => (
        <BoardColumn
          key={column.placement.id}
          column={column}
          cards={column.placement.collapsed ? [] : rowsFor(derived, column.placement.id, baseDepth + 1, showCompleted)}
          derived={derived}
          baseDepth={baseDepth}
          showCompleted={showCompleted}
          renderRow={renderRow}
          view={view}
          onAddChild={onAddChild}
        />
      ))}
      <button
        type="button"
        className="board-add-column"
        data-testid="add-column"
        title="Add column"
        onClick={() => onAddChild(boardPlacement.id)}
      >
        + Add column
      </button>
    </div>
  )
}, boardPropsEqual)
