import { memo, useEffect, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Icon } from './icons'
import type { Attachment, BacklinkEntry, NodeId, Placement, PlacementId } from './domain'
import type { Row } from './workspace'
import type { WorkspaceDerived } from './derived'
import { computeNumberedIndices, samePlacement, sameRow } from './derived'
import type { Query } from './search'
import type { NodeRowChrome } from './editor/NodeRow'
import {
  clampColumnWidth,
  DEFAULT_BOARD_COLUMN_WIDTH,
  Table,
  type TableCallbacks,
} from './Table'

export type RenderRow = (row: Row, chrome?: NodeRowChrome) => ReactNode
export type BoardMode = 'board' | 'list' | 'table'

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
  onResizeColumn?: (columnPlacementId: PlacementId, width: number | null, columnNodeId: NodeId) => void
  onColumnDragStart?: (event: ReactPointerEvent<HTMLElement>, placementId: PlacementId, sourceKind?: 'handle' | 'bullet') => void
  onCardBulletDragStart?: (event: ReactPointerEvent<HTMLAnchorElement>, placementId: PlacementId) => void
  tableCallbacks?: TableCallbacks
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
  mode: 'board' | 'list',
  onResizeColumn?: BoardProps['onResizeColumn'],
  onColumnDragStart?: BoardProps['onColumnDragStart'],
  onCardBulletDragStart?: BoardProps['onCardBulletDragStart'],
  tableCallbacks?: TableCallbacks,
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
          onResizeColumn={onResizeColumn}
          onColumnDragStart={onColumnDragStart}
          onCardBulletDragStart={onCardBulletDragStart}
          tableCallbacks={tableCallbacks}
        />,
      ]
    }
    if (row.node.layoutMode === 'table') {
      return [
        rowElement,
        <Table
          key={`${row.placement.id}-table`}
          derived={derived}
          tablePlacement={row.placement}
          baseDepth={depth + 1}
          showCompleted={showCompleted}
          includedIds={includedIds}
          inline
          renderRow={renderRow}
          view={view}
          callbacks={tableCallbacks}
        />,
      ]
    }
    return [
      rowElement,
      ...renderNestedRows(
        derived,
        row.placement.id,
        depth + 1,
        indent + 1,
        showCompleted,
        includedIds,
        renderRow,
        view,
        onAddChild,
        mode,
        onResizeColumn,
        onColumnDragStart,
        onCardBulletDragStart,
        tableCallbacks,
      ),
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
  mode: 'board' | 'list'
  renderRow: RenderRow
  view: BoardRowView
  onAddChild: (parentId: PlacementId) => void
  onResizeColumn?: BoardProps['onResizeColumn']
  onColumnDragStart?: BoardProps['onColumnDragStart']
  onCardBulletDragStart?: BoardProps['onCardBulletDragStart']
  tableCallbacks?: TableCallbacks
}

function cardPropsEqual(prev: CardProps, next: CardProps): boolean {
  if (!sameRow(prev.row, next.row)
    || prev.row.node.columnWidth !== next.row.node.columnWidth
    || prev.numberedIndex !== next.numberedIndex
    || prev.depth !== next.depth
    || prev.showCompleted !== next.showCompleted
    || prev.includedIds !== next.includedIds
    || prev.mode !== next.mode
    || prev.view !== next.view
    || prev.renderRow !== next.renderRow
    || prev.onAddChild !== next.onAddChild
    || prev.onResizeColumn !== next.onResizeColumn
    || prev.onColumnDragStart !== next.onColumnDragStart
    || prev.onCardBulletDragStart !== next.onCardBulletDragStart
    || prev.tableCallbacks !== next.tableCallbacks) return false
  if (prev.row.placement.collapsed && !prev.includedIds) return true
  const nested = prev.row.node.layoutMode === 'board'
    || next.row.node.layoutMode === 'board'
    || prev.row.node.layoutMode === 'table'
    || next.row.node.layoutMode === 'table'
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
  onResizeColumn,
  onColumnDragStart,
  onCardBulletDragStart,
  tableCallbacks,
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
        ? {
            className: 'board-card-row',
            indent: 0,
            handleKind: 'card',
            handleLabel: 'Drag card',
            boardRole: 'card',
            numberedIndex,
            onBulletPointerDown: onCardBulletDragStart,
          }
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
            onResizeColumn={onResizeColumn}
            onColumnDragStart={onColumnDragStart}
            onCardBulletDragStart={onCardBulletDragStart}
            tableCallbacks={tableCallbacks}
          />
        ) : node.layoutMode === 'table' ? (
          <Table
            derived={derived}
            tablePlacement={placement}
            baseDepth={depth + 1}
            showCompleted={showCompleted}
            includedIds={includedIds}
            inline
            renderRow={renderRow}
            view={view}
            callbacks={tableCallbacks}
          />
        ) : (
          <div className={boardMode ? 'board-card-children' : 'projection-children'}>
            {renderNestedRows(
              derived,
              placement.id,
              depth + 1,
              1,
              showCompleted,
              includedIds,
              renderRow,
              view,
              onAddChild,
              mode,
              onResizeColumn,
              onColumnDragStart,
              onCardBulletDragStart,
              tableCallbacks,
            )}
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
  mode: 'board' | 'list'
  renderRow: RenderRow
  view: BoardRowView
  onAddChild: (parentId: PlacementId) => void
  onResizeColumn?: BoardProps['onResizeColumn']
  onColumnDragStart?: BoardProps['onColumnDragStart']
  onCardBulletDragStart?: BoardProps['onCardBulletDragStart']
  tableCallbacks?: TableCallbacks
}

function columnPropsEqual(prev: ColumnProps, next: ColumnProps): boolean {
  if (!sameRow(prev.column, next.column)
    || prev.column.node.columnWidth !== next.column.node.columnWidth
    || prev.numberedIndex !== next.numberedIndex
    || prev.baseDepth !== next.baseDepth
    || prev.showCompleted !== next.showCompleted
    || prev.includedIds !== next.includedIds
    || prev.mode !== next.mode
    || prev.view !== next.view
    || prev.renderRow !== next.renderRow
    || prev.onAddChild !== next.onAddChild
    || prev.onResizeColumn !== next.onResizeColumn
    || prev.onColumnDragStart !== next.onColumnDragStart
    || prev.onCardBulletDragStart !== next.onCardBulletDragStart
    || prev.tableCallbacks !== next.tableCallbacks) return false
  if (prev.cards.length !== next.cards.length) return false
  for (let index = 0; index < prev.cards.length; index++) {
    if (!sameRow(prev.cards[index], next.cards[index])) return false
    if (prev.cards[index].node.columnWidth !== next.cards[index].node.columnWidth) return false
  }
  if (prev.column.placement.collapsed && !prev.includedIds) return true
  const nested = (prev.mode === 'list' && (
    prev.column.node.layoutMode === 'board'
    || next.column.node.layoutMode === 'board'
    || prev.column.node.layoutMode === 'table'
    || next.column.node.layoutMode === 'table'
  ))
    || prev.cards.some(card => (!card.placement.collapsed || Boolean(prev.includedIds)) && (
      card.node.layoutMode === 'board'
      || card.node.layoutMode === 'table'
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
  onResizeColumn,
  onColumnDragStart,
  onCardBulletDragStart,
  tableCallbacks,
}: ColumnProps) {
  const { placement, node } = column
  const boardMode = mode === 'board'
  const showChildren = !placement.collapsed || Boolean(includedIds)
  const cardNumberedIndices = computeNumberedIndices(cards)

  const persistedWidth = typeof node.columnWidth === 'number' && Number.isFinite(node.columnWidth) && node.columnWidth > 0
    ? clampColumnWidth(node.columnWidth, 'board')
    : null
  const [liveWidth, setLiveWidth] = useState<number | null>(null)
  const [resizing, setResizing] = useState(false)

  useEffect(() => {
    if (!resizing) setLiveWidth(null)
  }, [persistedWidth, resizing])

  const effectiveWidth = liveWidth ?? persistedWidth
  const columnStyle = boardMode && effectiveWidth !== null
    ? { flex: `0 0 ${effectiveWidth}px`, width: `${effectiveWidth}px`, minWidth: `${effectiveWidth}px` }
    : undefined

  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const columnEl = event.currentTarget.closest<HTMLElement>('.board-column')
    const startWidth = columnEl ? Math.round(columnEl.getBoundingClientRect().width) : (effectiveWidth ?? DEFAULT_BOARD_COLUMN_WIDTH)
    const startX = event.clientX
    const pointerId = event.pointerId
    let latestWidth = startWidth
    setResizing(true)
    document.body.classList.add('wf-col-resizing')

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      moveEvent.preventDefault()
      latestWidth = clampColumnWidth(startWidth + (moveEvent.clientX - startX), 'board')
      setLiveWidth(latestWidth)
    }

    const finish = (commitChange: boolean) => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onCancel, true)
      document.body.classList.remove('wf-col-resizing')
      setResizing(false)
      if (commitChange && latestWidth !== startWidth) {
        onResizeColumn?.(placement.id, latestWidth, node.id)
      } else {
        setLiveWidth(null)
      }
    }

    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return
      finish(true)
    }

    const onCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== pointerId) return
      finish(false)
    }

    window.addEventListener('pointermove', onMove, { capture: true, passive: false })
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)
  }

  return (
    <div
      className={`${boardMode ? 'board-column' : 'projection-column'}${node.completedAt ? ' done' : ''}${resizing ? ' is-resizing' : ''}`}
      style={columnStyle}
      data-board-role={boardMode ? 'column' : undefined}
      data-board-placement-id={boardMode ? placement.id : undefined}
      data-drag-kind={boardMode ? 'column' : undefined}
      data-drag-id={boardMode ? placement.id : undefined}
    >
      {renderRow(column, boardMode
        ? {
            className: 'board-column-row',
            indent: 0,
            boardRole: 'column',
            handleKind: 'column',
            handleLabel: 'Drag column',
            placeholder: 'Untitled',
            numberedIndex,
            onDragHandlePointerDown: onColumnDragStart
              ? event => onColumnDragStart(event, placement.id, 'handle')
              : undefined,
            onBulletPointerDown: onColumnDragStart
              ? event => onColumnDragStart(event, placement.id, 'bullet')
              : undefined,
          }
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
                onResizeColumn={onResizeColumn}
                onColumnDragStart={onColumnDragStart}
                onCardBulletDragStart={onCardBulletDragStart}
                tableCallbacks={tableCallbacks}
              />
            : !boardMode && node.layoutMode === 'table'
              ? <Table
                  derived={derived}
                  tablePlacement={placement}
                  baseDepth={baseDepth + 1}
                  showCompleted={showCompleted}
                  includedIds={includedIds}
                  inline
                  renderRow={renderRow}
                  view={view}
                  callbacks={tableCallbacks}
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
                    onResizeColumn={onResizeColumn}
                    onColumnDragStart={onColumnDragStart}
                    onCardBulletDragStart={onCardBulletDragStart}
                    tableCallbacks={tableCallbacks}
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
      {boardMode && (
        <div
          className="board-column-resizer"
          data-testid="board-column-resizer"
          data-column-placement-id={placement.id}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize column"
          onPointerDown={startResize}
          onDoubleClick={event => {
            event.preventDefault()
            event.stopPropagation()
            setLiveWidth(null)
            onResizeColumn?.(placement.id, null, node.id)
          }}
        />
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
    && prev.onResizeColumn === next.onResizeColumn
    && prev.onColumnDragStart === next.onColumnDragStart
    && prev.onCardBulletDragStart === next.onCardBulletDragStart
    && prev.tableCallbacks === next.tableCallbacks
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
  onResizeColumn,
  onColumnDragStart,
  onCardBulletDragStart,
  tableCallbacks,
}: BoardProps) {
  if (mode === 'table') {
    return (
      <Table
        derived={derived}
        tablePlacement={boardPlacement}
        baseDepth={baseDepth}
        showCompleted={showCompleted}
        includedIds={includedIds}
        inline={inline}
        renderRow={renderRow}
        view={view}
        callbacks={tableCallbacks}
      />
    )
  }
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
          onResizeColumn={onResizeColumn}
          onColumnDragStart={onColumnDragStart}
          onCardBulletDragStart={onCardBulletDragStart}
          tableCallbacks={tableCallbacks}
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
