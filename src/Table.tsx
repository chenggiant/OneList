import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { Node, NodeId, Placement, PlacementId } from './domain'
import type { Row } from './workspace'
import type { WorkspaceDerived } from './derived'
import { samePlacement } from './derived'
import { rankBetween } from './rank'
import { selectionOffset } from './caret'
import { beginPointerDrag, beginTableColumnDrag, type DragSelection } from './drag'
import { Icon } from './icons'
import { ModalFrame } from './Modal'
import type { BoardRowView, RenderRow } from './Board'
import './table.css'

// --- Pure table grid helpers (unit-tested directly by tests/table.test.mjs) ---

export const DEFAULT_BOARD_COLUMN_WIDTH = 310
export const MIN_BOARD_COLUMN_WIDTH = 180
export const MAX_BOARD_COLUMN_WIDTH = 800

export const DEFAULT_TABLE_COLUMN_WIDTH = 180
export const MIN_TABLE_COLUMN_WIDTH = 80
export const MAX_TABLE_COLUMN_WIDTH = 800

export type TableCellSlot = {
  rowIndex: number // -1 for header row, 0..dataRows.length-1 for data rows
  visualRowIndex: number // 0..allRows.length-1
  colIndex: number
  isHeader: boolean
  rowPlacementId: PlacementId
  cell: Row | null
  hasNested: boolean
}

export type ProjectedTableRow = {
  rowIndex: number // -1 for header row, 0..dataRows.length-1 for data rows
  visualRowIndex: number // 0..allRows.length-1
  isHeader: boolean
  row: Row
  cells: TableCellSlot[]
}

export type TableGrid = {
  tablePlacementId: PlacementId
  headerRow: ProjectedTableRow | null
  dataRows: ProjectedTableRow[]
  allRows: ProjectedTableRow[]
  columnCount: number
}

export type TableNavDirection = 'next' | 'prev' | 'up' | 'down' | 'left' | 'right'

export function clampColumnWidth(width: number, kind: 'board' | 'table'): number {
  const min = kind === 'board' ? MIN_BOARD_COLUMN_WIDTH : MIN_TABLE_COLUMN_WIDTH
  const max = kind === 'board' ? MAX_BOARD_COLUMN_WIDTH : MAX_TABLE_COLUMN_WIDTH
  if (!Number.isFinite(width)) return kind === 'board' ? DEFAULT_BOARD_COLUMN_WIDTH : DEFAULT_TABLE_COLUMN_WIDTH
  return Math.max(min, Math.min(max, Math.round(width)))
}

export function isHeaderRowNode(node: Pick<Node, 'text'>): boolean {
  return node.text.text.trim().toLowerCase() === 'header'
}

function rawChildRows(derived: WorkspaceDerived, parentId: PlacementId, depth: number): Row[] {
  const placements = derived.index.childrenByParent.get(parentId) ?? []
  const rows: Row[] = []
  for (const placement of placements) {
    const node = placement.nodeId ? derived.index.nodes.get(placement.nodeId) : undefined
    if (!node) continue
    rows.push({ placement, node, depth })
  }
  return rows
}

export function projectTableGrid(
  derived: WorkspaceDerived,
  tablePlacementId: PlacementId,
  baseDepth: number,
  showCompleted: boolean,
  includedIds?: ReadonlySet<PlacementId>,
): TableGrid {
  const allTopRows = rawChildRows(derived, tablePlacementId, baseDepth)
  let headerSource: Row | null = null
  let dataSources: Row[] = []

  if (allTopRows.length > 0 && isHeaderRowNode(allTopRows[0].node)) {
    headerSource = allTopRows[0]
    dataSources = allTopRows.slice(1)
  } else {
    dataSources = allTopRows
  }

  const visibleDataSources = dataSources.filter(row => {
    if (includedIds && !includedIds.has(row.placement.id)) return false
    if (!includedIds && !showCompleted && row.node.completedAt) return false
    return true
  })

  const includeHeader = Boolean(
    headerSource && (
      !includedIds
      || includedIds.has(headerSource.placement.id)
      || visibleDataSources.length > 0
    ),
  )

  const headerRawCells = includeHeader && headerSource
    ? rawChildRows(derived, headerSource.placement.id, baseDepth + 1)
    : []
  const dataRawCells = visibleDataSources.map(row => rawChildRows(derived, row.placement.id, baseDepth + 1))

  const hasAnyRows = includeHeader || visibleDataSources.length > 0
  let columnCount = 0
  if (hasAnyRows) {
    columnCount = Math.max(1, headerRawCells.length)
    for (const cells of dataRawCells) {
      if (cells.length > columnCount) columnCount = cells.length
    }
  }

  const buildRow = (
    row: Row,
    rawCells: Row[],
    rowIndex: number,
    visualRowIndex: number,
    isHeader: boolean,
  ): ProjectedTableRow => {
    const slots: TableCellSlot[] = []
    for (let colIndex = 0; colIndex < columnCount; colIndex++) {
      const cell = rawCells[colIndex] ?? null
      const hasNested = cell ? (derived.childCounts.get(cell.placement.id) ?? 0) > 0 : false
      slots.push({
        rowIndex,
        visualRowIndex,
        colIndex,
        isHeader,
        rowPlacementId: row.placement.id,
        cell,
        hasNested,
      })
    }
    return {
      rowIndex,
      visualRowIndex,
      isHeader,
      row,
      cells: slots,
    }
  }

  const allRows: ProjectedTableRow[] = []
  let headerRow: ProjectedTableRow | null = null
  if (includeHeader && headerSource) {
    headerRow = buildRow(headerSource, headerRawCells, -1, 0, true)
    allRows.push(headerRow)
  }

  const dataRows: ProjectedTableRow[] = visibleDataSources.map((row, idx) => {
    const visualRowIndex = allRows.length
    const projected = buildRow(row, dataRawCells[idx], idx, visualRowIndex, false)
    allRows.push(projected)
    return projected
  })

  return {
    tablePlacementId,
    headerRow,
    dataRows,
    allRows,
    columnCount,
  }
}

export function columnHasNestedNodes(grid: TableGrid, colIndex: number): boolean {
  if (colIndex < 0 || colIndex >= grid.columnCount) return false
  for (const row of grid.allRows) {
    if (row.cells[colIndex]?.hasNested) return true
  }
  return false
}

export function computeTargetColumnIndex(
  fromIndex: number,
  targetIndex: number,
  position: 'before' | 'after',
  columnCount: number,
): number | null {
  if (columnCount <= 1) return null
  if (fromIndex < 0 || fromIndex >= columnCount || targetIndex < 0 || targetIndex >= columnCount) return null
  const rawSlot = position === 'before' ? targetIndex : targetIndex + 1
  const toIndex = fromIndex < rawSlot ? rawSlot - 1 : rawSlot
  if (toIndex < 0 || toIndex >= columnCount || toIndex === fromIndex) return null
  return toIndex
}

export function resolveTableCellNav(
  grid: TableGrid,
  current: { rowIndex: number; colIndex: number },
  direction: TableNavDirection,
): TableCellSlot | null {
  if (grid.allRows.length === 0 || grid.columnCount === 0) return null
  const visualRow = grid.allRows.findIndex(r => r.rowIndex === current.rowIndex)
  if (visualRow < 0) return null
  const col = current.colIndex
  if (col < 0 || col >= grid.columnCount) return null

  let nextVisualRow = visualRow
  let nextCol = col

  switch (direction) {
    case 'next':
      nextCol = col + 1
      if (nextCol >= grid.columnCount) {
        nextCol = 0
        nextVisualRow = visualRow + 1
      }
      break
    case 'prev':
      nextCol = col - 1
      if (nextCol < 0) {
        nextCol = grid.columnCount - 1
        nextVisualRow = visualRow - 1
      }
      break
    case 'right':
      nextCol = col + 1
      break
    case 'left':
      nextCol = col - 1
      break
    case 'down':
      nextVisualRow = visualRow + 1
      break
    case 'up':
      nextVisualRow = visualRow - 1
      break
  }

  if (nextVisualRow < 0 || nextVisualRow >= grid.allRows.length) return null
  if (nextCol < 0 || nextCol >= grid.columnCount) return null
  return grid.allRows[nextVisualRow]?.cells[nextCol] ?? null
}

export function computeTableSelectionRange(
  grid: TableGrid,
  anchor: { visualRow: number; col: number },
  focus: { visualRow: number; col: number },
): PlacementId[] {
  if (grid.allRows.length === 0 || grid.columnCount === 0) return []
  const minRow = Math.max(0, Math.min(anchor.visualRow, focus.visualRow))
  const maxRow = Math.min(grid.allRows.length - 1, Math.max(anchor.visualRow, focus.visualRow))
  const minCol = Math.max(0, Math.min(anchor.col, focus.col))
  const maxCol = Math.min(grid.columnCount - 1, Math.max(anchor.col, focus.col))
  const selected: PlacementId[] = []
  for (let r = minRow; r <= maxRow; r++) {
    const row = grid.allRows[r]
    if (!row) continue
    for (let c = minCol; c <= maxCol; c++) {
      const cell = row.cells[c]?.cell
      if (cell) selected.push(cell.placement.id)
    }
  }
  return selected
}

export function getTableColumnWidths(
  grid: TableGrid,
  liveWidths?: ReadonlyMap<number, number>,
): number[] {
  const widths: number[] = []
  const referenceRow = grid.allRows[0] ?? null
  for (let col = 0; col < grid.columnCount; col++) {
    const live = liveWidths?.get(col)
    if (live !== undefined) {
      widths.push(clampColumnWidth(live, 'table'))
      continue
    }
    const persisted = referenceRow?.cells[col]?.cell?.node.columnWidth
    if (typeof persisted === 'number' && Number.isFinite(persisted) && persisted > 0) {
      widths.push(clampColumnWidth(persisted, 'table'))
    } else {
      widths.push(DEFAULT_TABLE_COLUMN_WIDTH)
    }
  }
  return widths
}

export function getTableColumnWidthTarget(
  grid: TableGrid,
  colIndex: number,
): { nodeId: NodeId; placementId: PlacementId } | null {
  const cell = grid.allRows[0]?.cells[colIndex]?.cell
  if (!cell) return null
  return { nodeId: cell.node.id, placementId: cell.placement.id }
}

export function resolveTableRowDrop(
  derived: WorkspaceDerived,
  tablePlacementId: PlacementId,
  movingRowId: PlacementId,
  targetRowId: PlacementId,
  position: 'before' | 'after',
  hasHeaderRow: boolean,
): { parentPlacementId: PlacementId; rank: string } | null {
  if (movingRowId === targetRowId) return null
  const siblings = derived.index.childrenByParent.get(tablePlacementId) ?? []
  const movingIndex = siblings.findIndex(p => p.id === movingRowId)
  const targetIndex = siblings.findIndex(p => p.id === targetRowId)
  if (movingIndex < 0 || targetIndex < 0) return null
  if (hasHeaderRow && (movingIndex === 0 || targetIndex === 0)) return null
  if (position === 'before' && movingIndex === targetIndex - 1) return null
  if (position === 'after' && movingIndex === targetIndex + 1) return null
  const pool = siblings.filter(p => p.id !== movingRowId)
  const idx = pool.findIndex(p => p.id === targetRowId)
  if (idx < 0) return null
  const before = position === 'before' ? pool[idx - 1]?.rank : pool[idx].rank
  const after = position === 'before' ? pool[idx].rank : pool[idx + 1]?.rank
  return { parentPlacementId: tablePlacementId, rank: rankBetween(before, after) }
}

// --- End pure table grid helpers ---

export type TableResizeTarget = {
  nodeId: NodeId
  placementId: PlacementId
  tablePlacementId: PlacementId
  colIndex: number
}

export type TableCallbacks = {
  onAddRow?: (tablePlacementId: PlacementId, afterRowPlacementId?: PlacementId, columnCount?: number) => void
  onAddColumn?: (tablePlacementId: PlacementId) => void
  onMaterializeCell?: (tablePlacementId: PlacementId, rowPlacementId: PlacementId, colIndex: number) => void
  onNavigateCell?: (tablePlacementId: PlacementId, target: TableCellSlot, edge: 'start' | 'end') => void
  onEnterCell?: (tablePlacementId: PlacementId, rowPlacementId: PlacementId, colIndex: number, columnCount: number) => void
  onMoveRow?: (rowPlacementId: PlacementId, parentPlacementId: PlacementId, rank: string, selection: DragSelection) => void
  onMoveColumn?: (tablePlacementId: PlacementId, fromIndex: number, toIndex: number) => void
  onResizeColumn?: (target: TableResizeTarget, width: number | null) => void
  onDuplicateColumn?: (tablePlacementId: PlacementId, colIndex: number) => void
  onDeleteColumn?: (tablePlacementId: PlacementId, colIndex: number) => void
  onSelectCells?: (placementIds: PlacementId[]) => void
}

export type TableProps = {
  derived: WorkspaceDerived
  tablePlacement: Placement
  baseDepth: number
  showCompleted: boolean
  includedIds?: ReadonlySet<PlacementId>
  inline?: boolean
  renderRow: RenderRow
  view: BoardRowView
  callbacks?: TableCallbacks
} & TableCallbacks

export function DeleteColumnConfirmDialog({
  columnLabel,
  onCancel,
  onConfirm,
}: {
  columnLabel?: string
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <ModalFrame
      role="alertdialog"
      ariaLabel="Delete column"
      testId="confirm-delete-column-dialog"
      className="confirm-dialog"
      onClose={onCancel}
    >
      <header>
        <span>Delete column{columnLabel ? ` “${columnLabel}”` : ''}?</span>
      </header>
      <p>
        One or more cells in this column contain nested items. Deleting the column will remove those cells and all of their nested items. You can still undo this action.
      </p>
      <footer>
        <button type="button" data-testid="confirm-delete-column-cancel" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="danger" data-testid="confirm-delete-column-confirm" onClick={onConfirm}>
          Delete column
        </button>
      </footer>
    </ModalFrame>
  )
}

const POPUP_SELECTOR = [
  '[data-testid="slash-menu"]',
  '[data-testid="mirror-menu"]',
  '[data-testid="link-suggestions"]',
  '[data-testid="mirror-suggestions"]',
  '[data-testid="date-picker"]',
  '.wf-editor-suggestions',
].join(',')

function hasOpenEditorPopup(): boolean {
  return Boolean(document.querySelector(POPUP_SELECTOR))
}

function swallowNextClickOnce() {
  let done = false
  const listener = (e: MouseEvent) => {
    if (done) return
    done = true
    e.preventDefault()
    e.stopPropagation()
  }
  window.addEventListener('click', listener, true)
  window.setTimeout(() => {
    if (!done) {
      done = true
      window.removeEventListener('click', listener, true)
    }
  }, 80)
}

function isCaretAtVerticalEdge(contentEl: HTMLElement, edge: 'top' | 'bottom'): boolean {
  const text = contentEl.textContent ?? ''
  if (!text) return true
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return true
  const range = sel.getRangeAt(0).cloneRange()
  range.collapse(edge === 'top')
  const rects = range.getClientRects()
  const caretRect = rects.length > 0 ? rects[0] : range.getBoundingClientRect()
  const elRect = contentEl.getBoundingClientRect()
  if (!caretRect || (caretRect.width === 0 && caretRect.height === 0 && caretRect.top === 0)) {
    return !text.includes('\n')
  }
  return edge === 'top'
    ? caretRect.top <= elRect.top + 8
    : caretRect.bottom >= elRect.bottom - 8
}

function tablePropsEqual(prev: TableProps, next: TableProps): boolean {
  return prev.derived === next.derived
    && samePlacement(prev.tablePlacement, next.tablePlacement)
    && prev.baseDepth === next.baseDepth
    && prev.showCompleted === next.showCompleted
    && prev.includedIds === next.includedIds
    && prev.inline === next.inline
    && prev.renderRow === next.renderRow
    && prev.view === next.view
    && prev.callbacks === next.callbacks
    && prev.onAddRow === next.onAddRow
    && prev.onAddColumn === next.onAddColumn
    && prev.onMaterializeCell === next.onMaterializeCell
    && prev.onNavigateCell === next.onNavigateCell
    && prev.onEnterCell === next.onEnterCell
    && prev.onMoveRow === next.onMoveRow
    && prev.onMoveColumn === next.onMoveColumn
    && prev.onResizeColumn === next.onResizeColumn
    && prev.onDuplicateColumn === next.onDuplicateColumn
    && prev.onDeleteColumn === next.onDeleteColumn
    && prev.onSelectCells === next.onSelectCells
}

const ROW_HANDLE_WIDTH = 28
const ADD_COL_WIDTH = 36

export const Table = memo(function Table({
  derived,
  tablePlacement,
  baseDepth,
  showCompleted,
  includedIds,
  inline = false,
  renderRow,
  view,
  callbacks,
  onAddRow,
  onAddColumn,
  onMaterializeCell,
  onNavigateCell,
  onEnterCell,
  onMoveRow,
  onMoveColumn,
  onResizeColumn,
  onDuplicateColumn,
  onDeleteColumn,
  onSelectCells,
}: TableProps) {
  const cb = useMemo<TableCallbacks>(() => ({
    onAddRow: onAddRow ?? callbacks?.onAddRow,
    onAddColumn: onAddColumn ?? callbacks?.onAddColumn,
    onMaterializeCell: onMaterializeCell ?? callbacks?.onMaterializeCell,
    onNavigateCell: onNavigateCell ?? callbacks?.onNavigateCell,
    onEnterCell: onEnterCell ?? callbacks?.onEnterCell,
    onMoveRow: onMoveRow ?? callbacks?.onMoveRow,
    onMoveColumn: onMoveColumn ?? callbacks?.onMoveColumn,
    onResizeColumn: onResizeColumn ?? callbacks?.onResizeColumn,
    onDuplicateColumn: onDuplicateColumn ?? callbacks?.onDuplicateColumn,
    onDeleteColumn: onDeleteColumn ?? callbacks?.onDeleteColumn,
    onSelectCells: onSelectCells ?? callbacks?.onSelectCells,
  }), [
    callbacks,
    onAddRow,
    onAddColumn,
    onMaterializeCell,
    onNavigateCell,
    onEnterCell,
    onMoveRow,
    onMoveColumn,
    onResizeColumn,
    onDuplicateColumn,
    onDeleteColumn,
    onSelectCells,
  ])

  const rootRef = useRef<HTMLDivElement>(null)
  const [liveWidths, setLiveWidths] = useState<Map<number, number>>(new Map())
  const [resizingCol, setResizingCol] = useState<number | null>(null)
  const [pendingDeleteCol, setPendingDeleteCol] = useState<{ colIndex: number; label: string } | null>(null)

  const grid = useMemo(
    () => projectTableGrid(derived, tablePlacement.id, baseDepth, showCompleted, includedIds),
    [derived, tablePlacement.id, baseDepth, showCompleted, includedIds],
  )

  const colWidths = useMemo(() => getTableColumnWidths(grid, liveWidths), [grid, liveWidths])
  const totalWidth = useMemo(
    () => ROW_HANDLE_WIDTH + colWidths.reduce((sum, w) => sum + w, 0) + (!includedIds ? ADD_COL_WIDTH : 0),
    [colWidths, includedIds],
  )

  // Clear live width override once persisted width updates.
  const persistedSignature = useMemo(
    () => grid.allRows[0]?.cells.map(c => c.cell?.node.columnWidth ?? 'd').join(',') ?? '',
    [grid],
  )
  useEffect(() => {
    if (resizingCol === null && liveWidths.size > 0) {
      setLiveWidths(new Map())
    }
  }, [persistedSignature])

  const handleRequestDeleteColumn = useCallback((colIndex: number) => {
    if (!cb.onDeleteColumn) return
    if (columnHasNestedNodes(grid, colIndex)) {
      const label = grid.headerRow?.cells[colIndex]?.cell?.node.text.text.trim()
        || grid.allRows[0]?.cells[colIndex]?.cell?.node.text.text.trim()
        || `Column ${colIndex + 1}`
      setPendingDeleteCol({ colIndex, label })
      return
    }
    cb.onDeleteColumn(tablePlacement.id, colIndex)
  }, [cb, grid, tablePlacement.id])

  const startColumnResize = useCallback((event: ReactPointerEvent<HTMLDivElement>, colIndex: number) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startWidth = colWidths[colIndex] ?? DEFAULT_TABLE_COLUMN_WIDTH
    const pointerId = event.pointerId
    let latestWidth = startWidth
    setResizingCol(colIndex)
    document.body.classList.add('wf-col-resizing')

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      moveEvent.preventDefault()
      latestWidth = clampColumnWidth(startWidth + (moveEvent.clientX - startX), 'table')
      setLiveWidths(prev => {
        const next = new Map(prev)
        next.set(colIndex, latestWidth)
        return next
      })
    }

    const cleanup = (commitChange: boolean) => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onCancel, true)
      document.body.classList.remove('wf-col-resizing')
      setResizingCol(null)
      if (commitChange && latestWidth !== startWidth) {
        const target = getTableColumnWidthTarget(grid, colIndex)
        if (target && cb.onResizeColumn) {
          cb.onResizeColumn({ ...target, tablePlacementId: tablePlacement.id, colIndex }, latestWidth)
        }
      } else {
        setLiveWidths(prev => {
          if (!prev.has(colIndex)) return prev
          const next = new Map(prev)
          next.delete(colIndex)
          return next
        })
      }
    }

    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return
      cleanup(true)
    }

    const onCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== pointerId) return
      cleanup(false)
    }

    window.addEventListener('pointermove', onMove, { capture: true, passive: false })
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)
  }, [cb, colWidths, grid, tablePlacement.id])

  const resetColumnWidth = useCallback((colIndex: number) => {
    const target = getTableColumnWidthTarget(grid, colIndex)
    setLiveWidths(prev => {
      if (!prev.has(colIndex)) return prev
      const next = new Map(prev)
      next.delete(colIndex)
      return next
    })
    if (target && cb.onResizeColumn) {
      cb.onResizeColumn({ ...target, tablePlacementId: tablePlacement.id, colIndex }, null)
    }
  }, [cb, grid, tablePlacement.id])

  const startRowDrag = useCallback((event: ReactPointerEvent<HTMLButtonElement>, rowPlacementId: PlacementId) => {
    if (!cb.onMoveRow) return
    const tr = event.currentTarget.closest<HTMLElement>('tr[data-drag-kind="table-row"]')
    if (!tr) return
    beginPointerDrag({
      kind: 'table-row',
      placementId: rowPlacementId,
      source: tr,
      event,
      getMove: target => {
        if (target.kind !== 'table-row' || (target.position !== 'before' && target.position !== 'after')) return null
        return resolveTableRowDrop(
          derived,
          tablePlacement.id,
          rowPlacementId,
          target.placementId,
          target.position,
          Boolean(grid.headerRow),
        )
      },
      onDrop: (move, selection) => {
        cb.onMoveRow?.(rowPlacementId, move.parentPlacementId, move.rank, selection)
      },
    })
  }, [cb, derived, grid.headerRow, tablePlacement.id])

  const startColumnDrag = useCallback((event: ReactPointerEvent<HTMLAnchorElement>, colIndex: number) => {
    if (!cb.onMoveColumn) return
    const th = event.currentTarget.closest<HTMLElement>('th[data-drag-kind="table-column"]')
    if (!th) return
    beginTableColumnDrag({
      tablePlacementId: tablePlacement.id,
      fromIndex: colIndex,
      columnCount: grid.columnCount,
      source: th,
      event,
      thresholdPx: 6,
      resolveTargetIndex: computeTargetColumnIndex,
      onDragActivated: () => {
        swallowNextClickOnce()
      },
      onDropColumn: (fromIndex, toIndex) => {
        cb.onMoveColumn?.(tablePlacement.id, fromIndex, toIndex)
      },
    })
  }, [cb, grid.columnCount, tablePlacement.id])

  const handleCellPointerDown = useCallback((
    event: ReactPointerEvent<HTMLTableCellElement>,
    visualRow: number,
    col: number,
  ) => {
    if (!cb.onSelectCells || event.button !== 0) return
    const targetEl = event.target instanceof Element ? event.target : null
    if (!targetEl) return
    if (targetEl.closest('button, a, .table-col-resizer, .row-menu, .wf-todo-checkbox')) return

    const pointerId = event.pointerId
    const anchor = { visualRow, col }
    let selecting = false
    let lastKey = ''

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId || (moveEvent.buttons & 1) === 0) return
      const hit = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)
      const cellEl = hit instanceof Element ? hit.closest<HTMLElement>('[data-testid="table-cell"]') : null
      if (!cellEl) return
      const tableRoot = cellEl.closest<HTMLElement>('[data-table-placement-id]')
      if (tableRoot?.dataset.tablePlacementId !== tablePlacement.id) return
      const vRow = Number(cellEl.dataset.visualRow)
      const cIdx = Number(cellEl.dataset.colIndex)
      if (!Number.isInteger(vRow) || !Number.isInteger(cIdx)) return

      if (!selecting) {
        if (vRow === anchor.visualRow && cIdx === anchor.col) return
        selecting = true
        rootRef.current?.setAttribute('data-selecting-cells', 'true')
      }
      moveEvent.preventDefault()
      moveEvent.stopPropagation()
      window.getSelection()?.removeAllRanges()
      const key = `${vRow}:${cIdx}`
      if (key === lastKey) return
      lastKey = key
      const ids = computeTableSelectionRange(grid, anchor, { visualRow: vRow, col: cIdx })
      cb.onSelectCells?.(ids)
    }

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
      rootRef.current?.removeAttribute('data-selecting-cells')
      if (selecting) swallowNextClickOnce()
    }

    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return
      cleanup()
    }

    window.addEventListener('pointermove', onMove, { capture: true, passive: false })
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
  }, [cb, grid, tablePlacement.id])

  const handleCellKeyDownCapture = useCallback((
    event: ReactKeyboardEvent<HTMLTableCellElement>,
    slot: TableCellSlot,
  ) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const targetEl = event.target instanceof HTMLElement ? event.target : null
    if (!targetEl) return
    const contentEl = targetEl.closest<HTMLElement>('[data-testid="node-content"]')
    if (!contentEl) return
    if (hasOpenEditorPopup()) return

    if (event.key === 'Tab' && cb.onNavigateCell) {
      const nextSlot = resolveTableCellNav(grid, { rowIndex: slot.rowIndex, colIndex: slot.colIndex }, event.shiftKey ? 'prev' : 'next')
      if (nextSlot) {
        event.preventDefault()
        event.stopPropagation()
        cb.onNavigateCell(tablePlacement.id, nextSlot, event.shiftKey ? 'end' : 'start')
      }
      return
    }

    if (event.key === 'Enter' && !event.shiftKey && cb.onEnterCell) {
      const mode = slot.cell?.node.layoutMode
      if (mode === 'code' || mode === 'quote') return
      event.preventDefault()
      event.stopPropagation()
      cb.onEnterCell(tablePlacement.id, slot.rowPlacementId, slot.colIndex, grid.columnCount)
      return
    }

    if (event.shiftKey || !cb.onNavigateCell) return

    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const atEdge = isCaretAtVerticalEdge(contentEl, event.key === 'ArrowUp' ? 'top' : 'bottom')
      if (!atEdge) return
      const nextSlot = resolveTableCellNav(
        grid,
        { rowIndex: slot.rowIndex, colIndex: slot.colIndex },
        event.key === 'ArrowUp' ? 'up' : 'down',
      )
      if (nextSlot) {
        event.preventDefault()
        event.stopPropagation()
        cb.onNavigateCell(tablePlacement.id, nextSlot, 'end')
      }
      return
    }

    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const sel = selectionOffset()
      if (sel.start !== sel.end) return
      const textLen = contentEl.textContent?.length ?? 0
      if (event.key === 'ArrowLeft' && sel.start === 0) {
        const nextSlot = resolveTableCellNav(grid, { rowIndex: slot.rowIndex, colIndex: slot.colIndex }, 'left')
        if (nextSlot) {
          event.preventDefault()
          event.stopPropagation()
          cb.onNavigateCell(tablePlacement.id, nextSlot, 'end')
        }
      } else if (event.key === 'ArrowRight' && sel.end >= textLen) {
        const nextSlot = resolveTableCellNav(grid, { rowIndex: slot.rowIndex, colIndex: slot.colIndex }, 'right')
        if (nextSlot) {
          event.preventDefault()
          event.stopPropagation()
          cb.onNavigateCell(tablePlacement.id, nextSlot, 'start')
        }
      }
    }
  }, [cb, grid, tablePlacement.id])

  const renderCellContent = (slot: TableCellSlot) => {
    if (!slot.cell) {
      return (
        <button
          type="button"
          className="table-cell-placeholder"
          data-testid="table-cell-placeholder"
          aria-label={`Add cell at row ${slot.rowIndex + 1}, column ${slot.colIndex + 1}`}
          onClick={() => cb.onMaterializeCell?.(tablePlacement.id, slot.rowPlacementId, slot.colIndex)}
        />
      )
    }
    const colIndex = slot.colIndex
    const isHeader = slot.isHeader
    return renderRow(slot.cell, {
      className: isHeader ? 'table-cell-row table-header-cell-row' : 'table-cell-row',
      indent: 0,
      tableRole: isHeader ? 'header-cell' : 'cell',
      tableColIndex: colIndex,
      onBulletPointerDown: isHeader && cb.onMoveColumn
        ? (event) => startColumnDrag(event, colIndex)
        : undefined,
      onDuplicateTableColumn: cb.onDuplicateColumn
        ? () => cb.onDuplicateColumn?.(tablePlacement.id, colIndex)
        : undefined,
      onDeleteTableColumn: (isHeader || (!grid.headerRow && slot.rowIndex === 0)) && cb.onDeleteColumn
        ? () => handleRequestDeleteColumn(colIndex)
        : undefined,
    })
  }

  return (
    <div
      ref={rootRef}
      className={inline ? 'wf-table-root inline-table' : 'wf-table-root'}
      data-testid="table-root"
      data-table-placement-id={tablePlacement.id}
    >
      <div className="table-scroll-container">
        {grid.columnCount === 0 && !grid.headerRow && grid.dataRows.length === 0 ? (
          <div className="wf-table-empty">
            {!includedIds && (
              <>
                <button
                  type="button"
                  className="table-add-column table-add-column-empty"
                  data-testid="table-add-column"
                  aria-label="Add column"
                  onClick={() => cb.onAddColumn?.(tablePlacement.id)}
                >
                  <Icon name="plus" size={14} />
                  <span>Add column</span>
                </button>
                <button
                  type="button"
                  className="table-add-row"
                  data-testid="table-add-row"
                  aria-label="Add row"
                  onClick={() => cb.onAddRow?.(tablePlacement.id, undefined, 1)}
                >
                  <Icon name="plus" size={14} />
                  <span>Add row</span>
                </button>
              </>
            )}
          </div>
        ) : (
          <table className="wf-table" style={{ width: `${totalWidth}px` }}>
            <colgroup>
              <col style={{ width: `${ROW_HANDLE_WIDTH}px` }} />
              {colWidths.map((width, colIndex) => (
                <col key={colIndex} style={{ width: `${width}px` }} />
              ))}
              {!includedIds && <col style={{ width: `${ADD_COL_WIDTH}px` }} />}
            </colgroup>
            <thead>
              {grid.headerRow ? (
                <tr
                  className="wf-table-header-row"
                  data-testid="table-header-row"
                  data-table-role="header-row"
                  data-row-placement-id={grid.headerRow.row.placement.id}
                >
                  <th className="wf-table-gutter-cell wf-table-header-gutter" aria-hidden="true" />
                  {grid.headerRow.cells.map(slot => {
                    const isSelected = Boolean(slot.cell && view.selectedIds.has(slot.cell.placement.id))
                    return (
                      <th
                        key={slot.cell?.placement.id ?? `h-${slot.colIndex}`}
                        scope="col"
                        className={
                          'wf-table-cell wf-table-header-cell'
                          + (slot.hasNested ? ' has-nested' : '')
                          + (isSelected ? ' is-selected' : '')
                          + (resizingCol === slot.colIndex ? ' is-resizing' : '')
                        }
                        data-testid="table-cell"
                        data-table-role="header-cell"
                        data-row-index={slot.rowIndex}
                        data-visual-row={slot.visualRowIndex}
                        data-col-index={slot.colIndex}
                        data-has-nested={slot.hasNested ? 'true' : undefined}
                        data-selected={isSelected ? 'true' : undefined}
                        data-drag-kind="table-column"
                        data-drag-id={slot.cell?.placement.id ?? `${tablePlacement.id}:col:${slot.colIndex}`}
                        data-table-parent-id={tablePlacement.id}
                        onPointerDown={event => handleCellPointerDown(event, slot.visualRowIndex, slot.colIndex)}
                        onKeyDownCapture={event => handleCellKeyDownCapture(event, slot)}
                      >
                        {renderCellContent(slot)}
                        <div
                          className="table-col-resizer"
                          data-testid="table-col-resizer"
                          data-col-index={slot.colIndex}
                          role="separator"
                          aria-orientation="vertical"
                          aria-label={`Resize column ${slot.colIndex + 1}`}
                          onPointerDown={event => startColumnResize(event, slot.colIndex)}
                          onDoubleClick={event => {
                            event.preventDefault()
                            event.stopPropagation()
                            resetColumnWidth(slot.colIndex)
                          }}
                        />
                      </th>
                    )
                  })}
                  {!includedIds && (
                    <th className="wf-table-add-col-cell">
                      <button
                        type="button"
                        className="table-add-column"
                        data-testid="table-add-column"
                        aria-label="Add column"
                        title="Add column"
                        onClick={() => cb.onAddColumn?.(tablePlacement.id)}
                      >
                        <Icon name="plus" size={14} />
                      </button>
                    </th>
                  )}
                </tr>
              ) : (
                <tr className="wf-table-header-row wf-table-synthetic-header" data-table-role="synthetic-header-row">
                  <th className="wf-table-gutter-cell" aria-hidden="true" />
                  {colWidths.map((_, colIndex) => (
                    <th
                      key={`sh-${colIndex}`}
                      scope="col"
                      className={'wf-table-synthetic-header-cell' + (resizingCol === colIndex ? ' is-resizing' : '')}
                      data-drag-kind="table-column"
                      data-drag-id={`${tablePlacement.id}:col:${colIndex}`}
                      data-col-index={colIndex}
                      data-table-parent-id={tablePlacement.id}
                    >
                      <div
                        className="table-col-resizer"
                        data-testid="table-col-resizer"
                        data-col-index={colIndex}
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={`Resize column ${colIndex + 1}`}
                        onPointerDown={event => startColumnResize(event, colIndex)}
                        onDoubleClick={event => {
                          event.preventDefault()
                          event.stopPropagation()
                          resetColumnWidth(colIndex)
                        }}
                      />
                    </th>
                  ))}
                  {!includedIds && (
                    <th className="wf-table-add-col-cell">
                      <button
                        type="button"
                        className="table-add-column"
                        data-testid="table-add-column"
                        aria-label="Add column"
                        title="Add column"
                        onClick={() => cb.onAddColumn?.(tablePlacement.id)}
                      >
                        <Icon name="plus" size={14} />
                      </button>
                    </th>
                  )}
                </tr>
              )}
            </thead>
            <tbody>
              {grid.dataRows.map(dataRow => (
                <tr
                  key={dataRow.row.placement.id}
                  className={'wf-table-row' + (dataRow.row.node.completedAt ? ' done' : '')}
                  data-testid="table-row"
                  data-table-role="data-row"
                  data-row-index={dataRow.rowIndex}
                  data-row-placement-id={dataRow.row.placement.id}
                  data-drag-kind="table-row"
                  data-drag-id={dataRow.row.placement.id}
                  data-table-parent-id={tablePlacement.id}
                >
                  <td className="wf-table-gutter-cell">
                    {!includedIds && (
                      <button
                        type="button"
                        className="table-row-handle"
                        data-testid="table-row-handle"
                        aria-label="Drag row"
                        title="Drag row"
                        draggable={false}
                        onPointerDown={event => startRowDrag(event, dataRow.row.placement.id)}
                        onClick={event => event.preventDefault()}
                      >
                        ⋮⋮
                      </button>
                    )}
                  </td>
                  {dataRow.cells.map(slot => {
                    const isSelected = Boolean(slot.cell && view.selectedIds.has(slot.cell.placement.id))
                    return (
                      <td
                        key={slot.cell?.placement.id ?? `${dataRow.row.placement.id}-c${slot.colIndex}`}
                        className={
                          'wf-table-cell'
                          + (slot.hasNested ? ' has-nested' : '')
                          + (isSelected ? ' is-selected' : '')
                          + (!slot.cell ? ' is-placeholder' : '')
                        }
                        data-testid="table-cell"
                        data-table-role="cell"
                        data-row-index={slot.rowIndex}
                        data-visual-row={slot.visualRowIndex}
                        data-col-index={slot.colIndex}
                        data-has-nested={slot.hasNested ? 'true' : undefined}
                        data-selected={isSelected ? 'true' : undefined}
                        onPointerDown={event => handleCellPointerDown(event, slot.visualRowIndex, slot.colIndex)}
                        onKeyDownCapture={event => handleCellKeyDownCapture(event, slot)}
                      >
                        {renderCellContent(slot)}
                      </td>
                    )
                  })}
                  {!includedIds && <td className="wf-table-trailing-cell" aria-hidden="true" />}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {!includedIds && (grid.columnCount > 0 || grid.headerRow || grid.dataRows.length > 0) && (
        <div className="wf-table-footer">
          <button
            type="button"
            className="table-add-row"
            data-testid="table-add-row"
            aria-label="Add row"
            title="Add row"
            onClick={() => cb.onAddRow?.(tablePlacement.id, undefined, Math.max(1, grid.columnCount))}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
      )}
      {pendingDeleteCol && (
        <DeleteColumnConfirmDialog
          columnLabel={pendingDeleteCol.label}
          onCancel={() => setPendingDeleteCol(null)}
          onConfirm={() => {
            const idx = pendingDeleteCol.colIndex
            setPendingDeleteCol(null)
            cb.onDeleteColumn?.(tablePlacement.id, idx)
          }}
        />
      )}
    </div>
  )
}, tablePropsEqual)
