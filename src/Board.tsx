import type { ReactNode } from 'react'
import type { Node, NodeId, Placement, PlacementId, Workspace } from './domain'
import { children, type Row } from './workspace'
import { beginPointerDrag, DragHandle, resolveDrop, type DragSelection } from './drag'
import type { NodeRowChrome } from './editor/NodeRow'

export type BoardProps = {
  workspace: Workspace
  boardPlacement: Placement
  nodes: Map<NodeId, Node>
  baseDepth: number
  showCompleted: boolean
  inline?: boolean
  renderRow: (row: Row, chrome?: NodeRowChrome) => ReactNode
  onAddChild: (parentId: PlacementId) => void
  onMovePlacement: (placementId: PlacementId, parentPlacementId: PlacementId, rank: string, selection: DragSelection) => void
}

function rowsFor(
  workspace: Workspace,
  nodes: Map<NodeId, Node>,
  parentId: PlacementId,
  depth: number,
  showCompleted: boolean,
): Row[] {
  return children(workspace, parentId).flatMap(placement => {
    const node = placement.nodeId ? nodes.get(placement.nodeId) : undefined
    if (!node || (!showCompleted && node.completedAt)) return []
    return [{ placement, node, depth }]
  })
}

export function Board({
  workspace,
  boardPlacement,
  nodes,
  baseDepth,
  showCompleted,
  inline = false,
  renderRow,
  onAddChild,
  onMovePlacement,
}: BoardProps) {
  const columns = rowsFor(workspace, nodes, boardPlacement.id, baseDepth, showCompleted)

  function renderNested(parentId: PlacementId, depth: number, indent: number): ReactNode[] {
    return rowsFor(workspace, nodes, parentId, depth, showCompleted).flatMap(row => {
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
            workspace={workspace}
            boardPlacement={row.placement}
            nodes={nodes}
            baseDepth={depth + 1}
            showCompleted={showCompleted}
            inline
            renderRow={renderRow}
            onAddChild={onAddChild}
            onMovePlacement={onMovePlacement}
          />,
        ]
      }
      return [rowElement, ...renderNested(row.placement.id, depth + 1, indent + 1)]
    })
  }

  function renderCard(row: Row): ReactNode {
    const { placement, node, depth } = row
    const handle = (
      <DragHandle
        label="Drag card"
        onPointerDown={event => {
          const source = event.currentTarget.closest<HTMLElement>('.board-card')
            ?? event.currentTarget.closest<HTMLElement>('[data-testid="node-row"]')
          if (!source) return
          beginPointerDrag({
            kind: 'card',
            placementId: placement.id,
            source,
            event,
            getMove: target => resolveDrop(workspace, placement.id, target),
            onDrop: (move, selection) => onMovePlacement(placement.id, move.parentPlacementId, move.rank, selection),
          })
        }}
      />
    )
    return (
      <div
        key={placement.id}
        className={`board-card${node.completedAt ? ' done' : ''}`}
        data-board-role="card"
        data-board-placement-id={placement.id}
        data-drag-kind="card"
        data-drag-id={placement.id}
      >
        {renderRow(row, { className: 'board-card-row', indent: 0, handle, boardRole: 'card' })}
        {!placement.collapsed && (
          node.layoutMode === 'board' ? (
            <Board
              workspace={workspace}
              boardPlacement={placement}
              nodes={nodes}
              baseDepth={depth + 1}
              showCompleted={showCompleted}
              inline
              renderRow={renderRow}
              onAddChild={onAddChild}
              onMovePlacement={onMovePlacement}
            />
          ) : (
            <div className="board-card-children">{renderNested(placement.id, depth + 1, 1)}</div>
          )
        )}
      </div>
    )
  }

  return (
    <div className={inline ? 'board inline-board' : 'board'} data-testid="board" data-board-placement-id={boardPlacement.id}>
      {columns.map(column => {
        const cards = rowsFor(workspace, nodes, column.placement.id, baseDepth + 1, showCompleted)
        return (
          <div
            key={column.placement.id}
            className={`board-column${column.node.completedAt ? ' done' : ''}`}
            data-board-role="column"
            data-board-placement-id={column.placement.id}
            data-drag-kind="column"
            data-drag-id={column.placement.id}
          >
            {renderRow(column, { className: 'board-column-row', indent: 0, boardRole: 'column' })}
            {!column.placement.collapsed && (
              <div className="board-cards">
                {cards.map(renderCard)}
                <button
                  type="button"
                  className="board-add-card"
                  data-testid="add-card"
                  title="Add card"
                  onClick={() => onAddChild(column.placement.id)}
                >
                  + Add card
                </button>
              </div>
            )}
          </div>
        )
      })}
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
}
