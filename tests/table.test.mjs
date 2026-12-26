import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { emptyRichText } from '../src/domain.ts'
import { deriveWorkspace } from '../src/derived.ts'
import { rankBetween } from '../src/rank.ts'
import { searchRows } from '../src/search.ts'

function loadPureTableHelpers() {
  const source = readFileSync(new URL('../src/Table.tsx', import.meta.url), 'utf8')
  const startMarker = '// --- Pure table grid helpers'
  const endMarker = '// --- End pure table grid helpers ---'
  const start = source.indexOf(startMarker)
  const end = source.indexOf(endMarker)
  assert.ok(start >= 0 && end > start, 'Pure table helpers block not found in src/Table.tsx')
  const block = source.slice(start, end).replace(/^export\s+/gm, '')
  const transpiled = ts.transpileModule(block, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText
  return new Function(
    'rankBetween',
    `${transpiled}
    return {
      DEFAULT_BOARD_COLUMN_WIDTH,
      MIN_BOARD_COLUMN_WIDTH,
      MAX_BOARD_COLUMN_WIDTH,
      DEFAULT_TABLE_COLUMN_WIDTH,
      MIN_TABLE_COLUMN_WIDTH,
      MAX_TABLE_COLUMN_WIDTH,
      clampColumnWidth,
      isHeaderRowNode,
      projectTableGrid,
      columnHasNestedNodes,
      computeTargetColumnIndex,
      resolveTableCellNav,
      computeTableSelectionRange,
      getTableColumnWidths,
      getTableColumnWidthTarget,
      resolveTableRowDrop,
    }`,
  )(rankBetween)
}

function loadResolveDrop() {
  const source = readFileSync(new URL('../src/drag.tsx', import.meta.url), 'utf8')
  const start = source.indexOf('const byRank =')
  const end = source.indexOf('export function captureSelectionFor')
  assert.ok(start >= 0 && end > start, 'resolveDrop section not found in src/drag.tsx')
  const block = source.slice(start, end).replace(/^export\s+/gm, '')
  const transpiled = ts.transpileModule(block, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText
  return new Function('rankBetween', `${transpiled}\nreturn resolveDrop`)(rankBetween)
}

function loadSlashCommandsFor() {
  const source = readFileSync(new URL('../src/ProductivityModals.tsx', import.meta.url), 'utf8')
  const fnMatch = /export function slashCommandsFor\([\s\S]*?\n\}/.exec(source)
  assert.ok(fnMatch, 'slashCommandsFor not found in src/ProductivityModals.tsx')
  const transpiled = ts.transpileModule(fnMatch[0].replace(/^export /, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText
  return new Function(`${transpiled}\nreturn slashCommandsFor`)()
}

const makeNode = (id, value, patch = {}) => ({
  id,
  text: emptyRichText(value),
  note: emptyRichText(),
  completedAt: null,
  layoutMode: 'list',
  columnWidth: null,
  ...patch,
})

const makePlacement = (id, parentPlacementId, nodeId, rank, patch = {}) => ({
  id,
  parentPlacementId,
  nodeId,
  childEdgeId: null,
  kind: 'edge',
  rank,
  collapsed: false,
  ...patch,
})

function buildSampleTableWorkspace() {
  return {
    version: 2,
    rootPlacementId: 'root',
    nodes: [
      makeNode('n-table', 'Camping', { layoutMode: 'table' }),
      makeNode('n-hdr', 'Header'),
      makeNode('n-h0', 'Category', { columnWidth: 240 }),
      makeNode('n-h1', 'Item'),
      makeNode('n-h2', 'Quantity'),
      makeNode('n-r0', 'Row 1'),
      makeNode('n-r0c0', 'Shelter'),
      makeNode('n-r0c1', 'Tent'),
      makeNode('n-r0c1-sub', 'Stakes and poles'),
      makeNode('n-r0c2', '1'),
      makeNode('n-r1', 'Row 2'),
      makeNode('n-r1c0', 'Shelter'),
      makeNode('n-r1c1', 'Sleeping bag', { completedAt: '2026-01-01T00:00:00Z' }),
      // Row 2 is ragged: missing cell at col 2!
      makeNode('n-r2', 'Row 3'),
      makeNode('n-r2c0', 'Food'),
      makeNode('n-r2c1', 'Stove'),
      makeNode('n-r2c2', '1'),
    ],
    placements: [
      makePlacement('root', null, null, 'a', { kind: 'root' }),
      makePlacement('p-table', 'root', 'n-table', 'a'),
      makePlacement('p-hdr', 'p-table', 'n-hdr', 'a'),
      makePlacement('p-h0', 'p-hdr', 'n-h0', 'a'),
      makePlacement('p-h1', 'p-hdr', 'n-h1', 'b'),
      makePlacement('p-h2', 'p-hdr', 'n-h2', 'c'),
      makePlacement('p-r0', 'p-table', 'n-r0', 'b'),
      makePlacement('p-r0c0', 'p-r0', 'n-r0c0', 'a'),
      makePlacement('p-r0c1', 'p-r0', 'n-r0c1', 'b'),
      makePlacement('p-r0c1-sub', 'p-r0c1', 'n-r0c1-sub', 'a'),
      makePlacement('p-r0c2', 'p-r0', 'n-r0c2', 'c'),
      makePlacement('p-r1', 'p-table', 'n-r1', 'c'),
      makePlacement('p-r1c0', 'p-r1', 'n-r1c0', 'a'),
      makePlacement('p-r1c1', 'p-r1', 'n-r1c1', 'b'),
      makePlacement('p-r2', 'p-table', 'n-r2', 'd'),
      makePlacement('p-r2c0', 'p-r2', 'n-r2c0', 'a'),
      makePlacement('p-r2c1', 'p-r2', 'n-r2c1', 'b'),
      makePlacement('p-r2c2', 'p-r2', 'n-r2c2', 'c'),
    ],
    edges: [],
  }
}

const tableHelpers = loadPureTableHelpers()
const resolveDrop = loadResolveDrop()
const slashCommandsFor = loadSlashCommandsFor()

test('projectTableGrid maps Header row, data rows, ragged placeholder slots, nested indicators, and preserves completed cells', () => {
  const ws = buildSampleTableWorkspace()
  const derived = deriveWorkspace(ws)
  const grid = tableHelpers.projectTableGrid(derived, 'p-table', 1, false)

  assert.equal(grid.columnCount, 3)
  assert.ok(grid.headerRow)
  assert.equal(grid.headerRow.rowIndex, -1)
  assert.equal(grid.headerRow.visualRowIndex, 0)
  assert.deepEqual(grid.headerRow.cells.map(c => c.cell?.node.text.text), ['Category', 'Item', 'Quantity'])

  assert.equal(grid.dataRows.length, 3)
  assert.equal(grid.allRows.length, 4)
  // Row 0 col 1 has nested child 'Stakes and poles'
  assert.equal(grid.dataRows[0].cells[1].hasNested, true)
  assert.equal(grid.dataRows[0].cells[0].hasNested, false)
  // Row 1 col 1 is completed, must still appear in col 1 so column alignment stays intact
  assert.equal(grid.dataRows[1].cells[1].cell?.placement.id, 'p-r1c1')
  // Row 1 col 2 is ragged -> null placeholder slot
  assert.equal(grid.dataRows[1].cells[2].cell, null)
  assert.equal(grid.dataRows[1].cells[2].rowPlacementId, 'p-r1')

  // Nested column detection for Delete column confirmation guard
  assert.equal(tableHelpers.columnHasNestedNodes(grid, 0), false)
  assert.equal(tableHelpers.columnHasNestedNodes(grid, 1), true)
  assert.equal(tableHelpers.columnHasNestedNodes(grid, 2), false)
  assert.equal(tableHelpers.columnHasNestedNodes(grid, 9), false)
})

test('projectTableGrid handles empty tables, headerless tables, and search includedIds retaining Header', () => {
  const emptyWs = {
    version: 2,
    rootPlacementId: 'root',
    nodes: [makeNode('n-t', 'Empty', { layoutMode: 'table' })],
    placements: [
      makePlacement('root', null, null, 'a', { kind: 'root' }),
      makePlacement('p-t', 'root', 'n-t', 'a'),
    ],
    edges: [],
  }
  const emptyGrid = tableHelpers.projectTableGrid(deriveWorkspace(emptyWs), 'p-t', 0, true)
  assert.equal(emptyGrid.columnCount, 0)
  assert.equal(emptyGrid.headerRow, null)
  assert.equal(emptyGrid.dataRows.length, 0)

  const headerlessWs = {
    version: 2,
    rootPlacementId: 'root',
    nodes: [
      makeNode('n-t', 'NoHeader', { layoutMode: 'table' }),
      makeNode('n-a', 'First'),
      makeNode('n-b', 'Second'),
    ],
    placements: [
      makePlacement('root', null, null, 'a', { kind: 'root' }),
      makePlacement('p-t', 'root', 'n-t', 'a'),
      makePlacement('p-a', 'p-t', 'n-a', 'a'),
      makePlacement('p-b', 'p-t', 'n-b', 'b'),
    ],
    edges: [],
  }
  const hlGrid = tableHelpers.projectTableGrid(deriveWorkspace(headerlessWs), 'p-t', 0, true)
  assert.equal(hlGrid.headerRow, null)
  assert.equal(hlGrid.dataRows.length, 2)
  assert.equal(hlGrid.columnCount, 1)
  assert.equal(hlGrid.dataRows[0].cells[0].cell, null)

  // Search filtering retains Header when at least one data row matches
  const sampleDerived = deriveWorkspace(buildSampleTableWorkspace())
  const filteredGrid = tableHelpers.projectTableGrid(
    sampleDerived,
    'p-table',
    1,
    true,
    new Set(['p-table', 'p-r2', 'p-r2c1']),
  )
  assert.ok(filteredGrid.headerRow)
  assert.equal(filteredGrid.dataRows.length, 1)
  assert.equal(filteredGrid.dataRows[0].row.placement.id, 'p-r2')
})

test('clampColumnWidth and getTableColumnWidths enforce bounds and persisted/live precedence', () => {
  assert.equal(tableHelpers.clampColumnWidth(50, 'board'), 180)
  assert.equal(tableHelpers.clampColumnWidth(999, 'board'), 800)
  assert.equal(tableHelpers.clampColumnWidth(430.4, 'board'), 430)
  assert.equal(tableHelpers.clampColumnWidth(40, 'table'), 80)
  assert.equal(tableHelpers.clampColumnWidth(1200, 'table'), 800)
  assert.equal(tableHelpers.clampColumnWidth(Number.NaN, 'table'), 180)

  const grid = tableHelpers.projectTableGrid(deriveWorkspace(buildSampleTableWorkspace()), 'p-table', 1, true)
  assert.deepEqual(tableHelpers.getTableColumnWidths(grid), [240, 180, 180])
  assert.deepEqual(tableHelpers.getTableColumnWidths(grid, new Map([[1, 260]])), [240, 260, 180])
  assert.deepEqual(tableHelpers.getTableColumnWidthTarget(grid, 0), { nodeId: 'n-h0', placementId: 'p-h0' })
})

test('computeTargetColumnIndex resolves left/right column reorders and rejects no-ops', () => {
  // [0, 1, 2] -> drag 2 before 1 => [0, 2, 1] (toIndex = 1)
  assert.equal(tableHelpers.computeTargetColumnIndex(2, 1, 'before', 3), 1)
  // [0, 1, 2] -> drag 2 before 0 => [2, 0, 1] (toIndex = 0)
  assert.equal(tableHelpers.computeTargetColumnIndex(2, 0, 'before', 3), 0)
  // [0, 1, 2] -> drag 0 after 1 => [1, 0, 2] (toIndex = 1)
  assert.equal(tableHelpers.computeTargetColumnIndex(0, 1, 'after', 3), 1)
  // [0, 1, 2] -> drag 0 after 2 => [1, 2, 0] (toIndex = 2)
  assert.equal(tableHelpers.computeTargetColumnIndex(0, 2, 'after', 3), 2)
  // No-ops: dropping right next to self
  assert.equal(tableHelpers.computeTargetColumnIndex(0, 1, 'before', 3), null)
  assert.equal(tableHelpers.computeTargetColumnIndex(1, 0, 'after', 3), null)
  assert.equal(tableHelpers.computeTargetColumnIndex(1, 1, 'before', 3), null)
  assert.equal(tableHelpers.computeTargetColumnIndex(1, 1, 'after', 3), null)
  assert.equal(tableHelpers.computeTargetColumnIndex(0, 0, 'after', 1), null)
})

test('resolveTableCellNav handles Tab wrapping, Shift+Tab wrapping, and arrow navigation across header and data rows', () => {
  const grid = tableHelpers.projectTableGrid(deriveWorkspace(buildSampleTableWorkspace()), 'p-table', 1, true)

  // Header [rowIndex -1, col 2] -> next wraps to data row 0 col 0
  const wrapDown = tableHelpers.resolveTableCellNav(grid, { rowIndex: -1, colIndex: 2 }, 'next')
  assert.equal(wrapDown?.rowIndex, 0)
  assert.equal(wrapDown?.colIndex, 0)
  assert.equal(wrapDown?.cell?.placement.id, 'p-r0c0')

  // Data row 0 col 0 -> prev wraps back to header col 2
  const wrapUp = tableHelpers.resolveTableCellNav(grid, { rowIndex: 0, colIndex: 0 }, 'prev')
  assert.equal(wrapUp?.rowIndex, -1)
  assert.equal(wrapUp?.colIndex, 2)
  assert.equal(wrapUp?.cell?.placement.id, 'p-h2')

  // ArrowDown from header col 1 -> data row 0 col 1
  const downFromHeader = tableHelpers.resolveTableCellNav(grid, { rowIndex: -1, colIndex: 1 }, 'down')
  assert.equal(downFromHeader?.cell?.placement.id, 'p-r0c1')

  // ArrowRight stays bounded to row (no wrap)
  assert.equal(tableHelpers.resolveTableCellNav(grid, { rowIndex: 0, colIndex: 2 }, 'right'), null)
  assert.equal(tableHelpers.resolveTableCellNav(grid, { rowIndex: 0, colIndex: 0 }, 'left'), null)

  // Boundary edges return null
  assert.equal(tableHelpers.resolveTableCellNav(grid, { rowIndex: -1, colIndex: 0 }, 'prev'), null)
  assert.equal(tableHelpers.resolveTableCellNav(grid, { rowIndex: 2, colIndex: 2 }, 'next'), null)
})

test('computeTableSelectionRange selects vertical single-column and 2D rectangular cell slices', () => {
  const grid = tableHelpers.projectTableGrid(deriveWorkspace(buildSampleTableWorkspace()), 'p-table', 1, true)

  // Vertical single column: data rows 0..2 (visualRows 1..3), col 1
  const colSlice = tableHelpers.computeTableSelectionRange(
    grid,
    { visualRow: 1, col: 1 },
    { visualRow: 3, col: 1 },
  )
  assert.deepEqual(colSlice, ['p-r0c1', 'p-r1c1', 'p-r2c1'])

  // Reverse drag (bottom-right to top-left) 2x2 across data rows 0..1, cols 0..1
  const rectSlice = tableHelpers.computeTableSelectionRange(
    grid,
    { visualRow: 2, col: 1 },
    { visualRow: 1, col: 0 },
  )
  assert.deepEqual(rectSlice, ['p-r0c0', 'p-r0c1', 'p-r1c0', 'p-r1c1'])

  // Selection across ragged slot skips null cleanly
  const raggedSlice = tableHelpers.computeTableSelectionRange(
    grid,
    { visualRow: 1, col: 2 },
    { visualRow: 3, col: 2 },
  )
  assert.deepEqual(raggedSlice, ['p-r0c2', 'p-r2c2'])
})

test('resolveTableRowDrop pins Header row and reorders data rows cleanly', () => {
  const ws = buildSampleTableWorkspace()
  const derived = deriveWorkspace(ws)

  // Cannot drop before Header row
  assert.equal(tableHelpers.resolveTableRowDrop(derived, 'p-table', 'p-r2', 'p-hdr', 'before', true), null)
  assert.equal(tableHelpers.resolveTableRowDrop(derived, 'p-table', 'p-r2', 'p-hdr', 'after', true), null)
  // Cannot drag Header row
  assert.equal(tableHelpers.resolveTableRowDrop(derived, 'p-table', 'p-hdr', 'p-r1', 'after', true), null)

  // Drag row 2 before row 0 -> rank strictly between Header ('a') and row 0 ('b')
  const move = tableHelpers.resolveTableRowDrop(derived, 'p-table', 'p-r2', 'p-r0', 'before', true)
  assert.ok(move)
  assert.equal(move.parentPlacementId, 'p-table')
  assert.ok(move.rank > 'a' && move.rank < 'b', `expected rank between 'a' and 'b', got ${move.rank}`)

  // Adjacent no-op
  assert.equal(tableHelpers.resolveTableRowDrop(derived, 'p-table', 'p-r0', 'p-r1', 'before', true), null)
})

test('resolveDrop supports board column sibling reorder, card-into-column end drop, and rejects self/descendant', () => {
  const boardWs = {
    version: 2,
    rootPlacementId: 'root',
    nodes: [
      makeNode('n-board', 'Board', { layoutMode: 'board' }),
      makeNode('n-c1', 'Todo'),
      makeNode('n-c2', 'Doing'),
      makeNode('n-c3', 'Done'),
      makeNode('n-card', 'Task 1'),
    ],
    placements: [
      makePlacement('root', null, null, 'a', { kind: 'root' }),
      makePlacement('p-board', 'root', 'n-board', 'a'),
      makePlacement('p-c1', 'p-board', 'n-c1', 'a'),
      makePlacement('p-c2', 'p-board', 'n-c2', 'b'),
      makePlacement('p-c3', 'p-board', 'n-c3', 'c'),
      makePlacement('p-card', 'p-c1', 'n-card', 'a'),
    ],
    edges: [],
  }

  // Drag Todo column after Done column
  const colMove = resolveDrop(boardWs, 'p-c1', { kind: 'column', placementId: 'p-c3', position: 'after' })
  assert.ok(colMove)
  assert.equal(colMove.parentPlacementId, 'p-board')
  assert.ok(colMove.rank > 'c')

  // Drag Done column before Doing column
  const colBefore = resolveDrop(boardWs, 'p-c3', { kind: 'column', placementId: 'p-c2', position: 'before' })
  assert.ok(colBefore)
  assert.equal(colBefore.parentPlacementId, 'p-board')
  assert.ok(colBefore.rank > 'a' && colBefore.rank < 'b')

  // Card dropped at end of Doing column still appends as child of p-c2
  const cardIntoCol = resolveDrop(boardWs, 'p-card', { kind: 'column', placementId: 'p-c2', position: 'end' })
  assert.ok(cardIntoCol)
  assert.equal(cardIntoCol.parentPlacementId, 'p-c2')

  // Self drop rejected
  assert.equal(resolveDrop(boardWs, 'p-c1', { kind: 'column', placementId: 'p-c1', position: 'after' }), null)
})

test('slashCommandsFor exposes /table command and searchRows matches is:table / -is:table', () => {
  const listHits = slashCommandsFor('table', makeNode('n1', 'Test'))
  assert.equal(listHits[0]?.id, 'table')
  assert.equal(listHits[0]?.testId, 'slash-table')
  assert.equal(listHits[0]?.label, 'Turn into Table')

  const tableHits = slashCommandsFor('table', makeNode('n2', 'Grid', { layoutMode: 'table' }))
  assert.equal(tableHits[0]?.id, 'table')
  assert.equal(tableHits[0]?.label, 'Turn into List')

  const ws = buildSampleTableWorkspace()
  const matched = searchRows(ws, 'root', 'is:table', { showCompleted: true })
  assert.deepEqual([...matched.hits], ['p-table'])
  const excluded = searchRows(ws, 'root', '-is:table', { showCompleted: true })
  assert.equal(excluded.hits.has('p-table'), false)
})
