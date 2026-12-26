import { test, expect, type Page } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'
import { expectCaretAt } from './helpers/assertions'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
const API_BASE = process.env.E2E_API_URL ?? 'http://127.0.0.1:8000'

async function openRowMenu(page: Page, placementId: string) {
  const row = nodeRow(page, placementId)
  await row.hover()
  await row.getByTestId('mirror-menu-button').click()
  const menu = page.getByTestId('mirror-menu')
  await expect(menu).toBeVisible()
  return menu
}

async function openBoardPage(page: Page, boardPlacementId: string) {
  await nodeRow(page, boardPlacementId).getByTestId('node-bullet').click()
  await page.getByRole('button', { name: 'Board', exact: true }).click()
  await expect(page.locator('.outline')).toHaveClass(/board/)
}

async function boardColumnTitles(page: Page): Promise<string[]> {
  return page.locator('.board-column > .board-column-row [data-testid="node-content"]').allTextContents()
}

function tableCell(page: Page, tableSelector: string, rowIndex: number, colIndex: number) {
  return page.locator(
    `${tableSelector} [data-testid="table-cell"][data-row-index="${rowIndex}"][data-col-index="${colIndex}"]`,
  )
}

async function readTableMatrix(page: Page, tableSelector = '[data-testid="table-root"]') {
  const headerTexts = await page
    .locator(`${tableSelector} [data-testid="table-header-row"] [data-testid="table-cell"] [data-testid="node-content"]`)
    .allTextContents()
  const dataRowLoc = page.locator(`${tableSelector} [data-testid="table-row"]`)
  const rowCount = await dataRowLoc.count()
  const rows: string[][] = []
  for (let i = 0; i < rowCount; i++) {
    const cells = await dataRowLoc.nth(i).locator('[data-testid="table-cell"] [data-testid="node-content"]').allTextContents()
    rows.push(cells)
  }
  return { headerTexts, rows }
}

const CAMPING_TABLE_TREE = [
  {
    key: 'camping',
    text: 'Camping',
    children: [
      {
        key: 'header',
        text: 'Header',
        children: [
          { key: 'hCategory', text: 'Category' },
          { key: 'hItem', text: 'Item' },
          { key: 'hQty', text: 'Quantity' },
        ],
      },
      {
        key: 'row1',
        text: 'Row 1',
        children: [
          { key: 'r1c0', text: 'Shelter' },
          { key: 'r1c1', text: 'Tent' },
          { key: 'r1c2', text: '1' },
        ],
      },
      {
        key: 'row2',
        text: 'Row 2',
        children: [
          { key: 'r2c0', text: 'Shelter' },
          { key: 'r2c1', text: 'Sleeping bag' },
          { key: 'r2c2', text: '1 per person' },
        ],
      },
    ],
  },
  { key: 'after', text: 'After' },
]

test.describe('Wave 3: Boards Parity & Full Tables Layout', () => {
  test('GAP-04-05: Board column drag-reorder with vertical drop bar, card retention, reload & undo', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([
      {
        key: 'board',
        text: 'Sprint Board',
        children: [
          { key: 'todo', text: 'Todo', children: [{ key: 'task1', text: 'Task 1' }] },
          { key: 'doing', text: 'Doing', children: [{ key: 'task2', text: 'Task 2' }] },
          { key: 'done', text: 'Done', children: [{ key: 'task3', text: 'Task 3' }] },
        ],
      },
    ])

    await openBoardPage(page, ids.board)
    await expect.poll(() => boardColumnTitles(page)).toEqual(['Todo', 'Doing', 'Done'])

    const todoCol = page.locator(`.board-column[data-board-placement-id="${ids.todo}"]`)
    const doneCol = page.locator(`.board-column[data-board-placement-id="${ids.done}"]`)
    const handle = nodeRow(page, ids.todo).getByTestId('drag-handle')
    await todoCol.hover()
    const start = (await handle.boundingBox())!
    const doneBox = (await doneCol.boundingBox())!

    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(doneBox.x + doneBox.width * 0.85, doneBox.y + 40, { steps: 10 })

    await expect(doneCol).toHaveAttribute('data-drop', 'after')
    await expect(page.getByTestId('board-drop-bar')).toBeVisible()
    await page.mouse.up()

    await expect.poll(() => boardColumnTitles(page)).toEqual(['Doing', 'Done', 'Todo'])
    await expect(
      page.locator(`.board-column[data-board-placement-id="${ids.todo}"] [data-placement-id="${ids.task1}"]`),
    ).toHaveCount(1)

    // Reload preserves column order
    await reloadAndWait()
    await expect(page.locator('.outline')).toHaveClass(/board/)
    await expect.poll(() => boardColumnTitles(page)).toEqual(['Doing', 'Done', 'Todo'])
    await expect(
      page.locator(`.board-column[data-board-placement-id="${ids.todo}"] [data-placement-id="${ids.task1}"]`),
    ).toHaveCount(1)

    // Switch back to List -> list order matches reordered columns
    await page.getByRole('button', { name: 'List', exact: true }).click()
    await expect(page.locator('.outline')).not.toHaveClass(/board/)
    const listRows = await getVisibleTree(page)
    const topTitles = listRows.filter(r => r.depth === 0).map(r => r.text)
    expect(topTitles).toEqual(['Doing', 'Done', 'Todo'])

    // Switch back to Board, reorder Done before Doing, then Undo restores previous order
    await page.getByRole('button', { name: 'Board', exact: true }).click()
    await expect(page.locator('.outline')).toHaveClass(/board/)
    const doneHandle = nodeRow(page, ids.done).getByTestId('drag-handle')
    await doneCol.hover()
    const doneStart = (await doneHandle.boundingBox())!
    const doingCol = page.locator(`.board-column[data-board-placement-id="${ids.doing}"]`)
    const doingBox = (await doingCol.boundingBox())!
    await page.mouse.move(doneStart.x + doneStart.width / 2, doneStart.y + doneStart.height / 2)
    await page.mouse.down()
    await page.mouse.move(doingBox.x + doingBox.width * 0.15, doingBox.y + 40, { steps: 10 })
    await expect(doingCol).toHaveAttribute('data-drop', 'before')
    await page.mouse.up()
    await expect.poll(() => boardColumnTitles(page)).toEqual(['Done', 'Doing', 'Todo'])

    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(() => boardColumnTitles(page)).toEqual(['Doing', 'Done', 'Todo'])
  })

  test('GAP-04-06: Board column resizing persists across reload, undoes, and double-click resets', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([
      {
        key: 'board',
        text: 'Resize Board',
        children: [
          { key: 'todo', text: 'Todo', children: [{ key: 'c1', text: 'Card 1' }] },
          { key: 'doing', text: 'Doing', children: [{ key: 'c2', text: 'Card 2' }] },
        ],
      },
    ])

    await openBoardPage(page, ids.board)
    const todoCol = page.locator(`.board-column[data-board-placement-id="${ids.todo}"]`)
    const doingCol = page.locator(`.board-column[data-board-placement-id="${ids.doing}"]`)
    const resizer = todoCol.getByTestId('board-column-resizer')

    const beforeTodo = (await todoCol.boundingBox())!
    const beforeDoing = (await doingCol.boundingBox())!
    expect(Math.abs(beforeTodo.width - 310)).toBeLessThanOrEqual(4)
    expect(Math.abs(beforeDoing.width - 310)).toBeLessThanOrEqual(4)

    await resizer.hover()
    const cursor = await resizer.evaluate(el => getComputedStyle(el).cursor)
    expect(cursor).toBe('col-resize')

    const rBox = (await resizer.boundingBox())!
    await page.mouse.move(rBox.x + rBox.width / 2, rBox.y + rBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(rBox.x + rBox.width / 2 + 120, rBox.y + rBox.height / 2, { steps: 8 })
    await page.mouse.up()

    await expect.poll(async () => Math.round((await todoCol.boundingBox())!.width)).toBeGreaterThanOrEqual(424)
    const afterTodo = (await todoCol.boundingBox())!
    const afterDoing = (await doingCol.boundingBox())!
    expect(Math.abs(afterTodo.width - 430)).toBeLessThanOrEqual(6)
    expect(Math.abs(afterDoing.width - 310)).toBeLessThanOrEqual(4)

    // Persists across reload
    await reloadAndWait()
    const reloadedTodo = (await todoCol.boundingBox())!
    expect(Math.abs(reloadedTodo.width - 430)).toBeLessThanOrEqual(6)

    // Undo reverts width to default 310px
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => Math.abs((await todoCol.boundingBox())!.width - 310)).toBeLessThanOrEqual(6)

    // Redo restores 430px, then double-click resets to 310px
    await page.keyboard.press(`${MOD}+Shift+z`)
    await expect.poll(async () => Math.abs((await todoCol.boundingBox())!.width - 430)).toBeLessThanOrEqual(6)
    await resizer.dblclick()
    await expect.poll(async () => Math.abs((await todoCol.boundingBox())!.width - 310)).toBeLessThanOrEqual(6)
  })

  test('GAP-04-07: Board right-side hover bullet zooms & drags cards/columns + horizontal board auto-scroll', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      {
        key: 'board',
        text: 'Wide Board',
        children: [
          { key: 'col1', text: 'Col 1', children: [{ key: 'cardA', text: 'Card A' }] },
          { key: 'col2', text: 'Col 2', children: [{ key: 'cardB', text: 'Card B' }] },
          { key: 'col3', text: 'Col 3' },
          { key: 'col4', text: 'Col 4' },
          { key: 'col5', text: 'Col 5' },
          { key: 'col6', text: 'Col 6' },
          { key: 'col7', text: 'Col 7' },
        ],
      },
    ])

    await openBoardPage(page, ids.board)

    // Hover card -> right-side node-bullet visible & click zooms in
    const cardRow = nodeRow(page, ids.cardA)
    await cardRow.hover()
    const cardBullet = cardRow.getByTestId('node-bullet')
    await expect(cardBullet).toBeVisible()
    await cardBullet.click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.cardA)

    // Go back to Board via breadcrumb
    await page.getByTestId('breadcrumb-item').nth(1).click()
    await expect(page.locator('.outline')).toHaveClass(/board/)

    // Pointer-drag Card A's node-bullet to Col 2 -> moves card without zooming
    const col2 = page.locator(`.board-column[data-board-placement-id="${ids.col2}"]`)
    await cardRow.hover()
    const bulletBox = (await cardBullet.boundingBox())!
    const col2Target = (await col2.getByTestId('add-card').boundingBox())!
    await page.mouse.move(bulletBox.x + bulletBox.width / 2, bulletBox.y + bulletBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(col2Target.x + col2Target.width / 2, col2Target.y + col2Target.height / 2, { steps: 10 })
    await page.mouse.up()

    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.board)
    await expect(col2.locator(`[data-placement-id="${ids.cardA}"]`)).toHaveCount(1)

    // Horizontal auto-scroll when dragging near right edge of wide .board
    const boardEl = page.getByTestId('board')
    const canScrollHorizontally = await boardEl.evaluate(el => el.scrollWidth > el.clientWidth)
    expect(canScrollHorizontally).toBe(true)

    const col1 = page.locator(`.board-column[data-board-placement-id="${ids.col1}"]`)
    await col1.hover()
    const col1Bullet = nodeRow(page, ids.col1).getByTestId('node-bullet')
    await expect(col1Bullet).toBeVisible()
    const c1Box = (await col1Bullet.boundingBox())!
    const boardBox = (await boardEl.boundingBox())!

    await page.mouse.move(c1Box.x + c1Box.width / 2, c1Box.y + c1Box.height / 2)
    await page.mouse.down()
    // Move near right edge of board container to engage horizontal auto-scroll
    await page.mouse.move(boardBox.x + boardBox.width - 10, boardBox.y + 50, { steps: 12 })
    await expect.poll(async () => boardEl.evaluate(el => el.scrollLeft), { timeout: 3000 }).toBeGreaterThan(0)
    await page.keyboard.press('Escape')
    await page.mouse.up()
  })

  test('GAP-04-08: Empty board column "Untitled" placeholder & Home root Board layout toggle', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    await seedTree([
      { key: 'homeA', text: 'Backlog', children: [{ key: 'h1', text: 'Item 1' }] },
      { key: 'homeB', text: 'Active', children: [{ key: 'h2', text: 'Item 2' }] },
    ])

    // Toggle Home root to Board layout
    await page.getByTestId('layout-toggle-board').click()
    await expect(page.locator('.outline')).toHaveClass(/board/)
    await expect(page.locator('.board-column')).toHaveCount(2)

    // Persists across reload at Home
    await reloadAndWait()
    await expect(page.locator('.outline')).toHaveClass(/board/)
    await expect(page.locator('.board-column')).toHaveCount(2)

    // Add empty column -> shows CSS "Untitled" placeholder while node-content text stays ""
    await page.getByTestId('add-column').click()
    await expect(page.locator('.board-column')).toHaveCount(3)
    const newCol = page.locator('.board-column').last()
    const editorWrap = newCol.locator('.board-column-row .editor')
    const content = newCol.locator('.board-column-row [data-testid="node-content"]')
    await expect(editorWrap).toHaveAttribute('data-placeholder', 'Untitled')
    await expect(editorWrap).toHaveClass(/is-empty/)
    await expect(content).toHaveText('')

    // Typing clears empty placeholder class
    await page.keyboard.type('Thursday')
    await expect(content).toHaveText('Thursday')
    await expect(editorWrap).not.toHaveClass(/is-empty/)

    // Toggle Home back to List
    await page.getByTestId('layout-toggle-board').click()
    await expect(page.locator('.outline')).not.toHaveClass(/board/)
  })

  test('GAP-04-09: Tables inline & zoomed projection, node menu + /table slash, is:table search, reload & undo', async ({ outlinerPage: page, seedTree, reloadAndWait, request }) => {
    const ids = await seedTree(CAMPING_TABLE_TREE)

    // Convert "Camping" to Table via node menu
    const menu = await openRowMenu(page, ids.camping)
    await menu.getByTestId('row-menu-table').click()

    const inlineTable = page.locator('[data-testid="table-root"].inline-table')
    await expect(inlineTable).toBeVisible()
    const matrix = await readTableMatrix(page, '[data-testid="table-root"].inline-table')
    expect(matrix.headerTexts).toEqual(['Category', 'Item', 'Quantity'])
    expect(matrix.rows).toEqual([
      ['Shelter', 'Tent', '1'],
      ['Shelter', 'Sleeping bag', '1 per person'],
    ])

    // Reload preserves inline table
    await reloadAndWait()
    await expect(page.locator('[data-testid="table-root"].inline-table')).toBeVisible()

    // Collapse table bullet hides inline table
    await nodeRow(page, ids.camping).getByTestId('node-toggle').click()
    await expect(page.locator('[data-testid="table-root"].inline-table')).toHaveCount(0)
    await nodeRow(page, ids.camping).getByTestId('node-toggle').click()
    await expect(page.locator('[data-testid="table-root"].inline-table')).toBeVisible()

    // Zoom into "Camping" -> renders as full-page zoomed table
    await nodeRow(page, ids.camping).getByTestId('node-bullet').click()
    await expect(page.locator('.outline')).toHaveClass(/table/)
    await expect(page.getByTestId('table-root')).toBeVisible()
    await expect(page.locator('[data-testid="table-root"].inline-table')).toHaveCount(0)

    // Switch back to List -> all 3 rows and 9 cells intact
    await page.getByRole('button', { name: 'List', exact: true }).click()
    await expect(page.locator('.outline')).not.toHaveClass(/table/)
    const listTree = await getVisibleTree(page)
    expect(listTree.filter(r => r.depth === 0).map(r => r.text)).toEqual(['Header', 'Row 1', 'Row 2'])
    expect(listTree.filter(r => r.depth === 1).map(r => r.text)).toEqual([
      'Category', 'Item', 'Quantity',
      'Shelter', 'Tent', '1',
      'Shelter', 'Sleeping bag', '1 per person',
    ])

    // Go back Home and convert via /table slash command, then verify is:table search + Undo
    await page.getByTestId('breadcrumb-item').first().click()
    await setCaret(page, ids.camping, 'end')
    await page.keyboard.type(' /table')
    await expect(page.getByTestId('slash-table')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-testid="table-root"].inline-table')).toBeVisible()

    // Verify backend /api/search?q=is:table
    const searchRes = await request.get(`${API_BASE}/api/search?q=${encodeURIComponent('is:table')}`)
    expect(searchRes.ok()).toBeTruthy()
    const searchJson = (await searchRes.json()) as { matches?: Array<{ placementId?: string; nodeId?: string }> }
    expect((searchJson.matches ?? []).length).toBeGreaterThanOrEqual(1)

    // Client search is:table
    const searchInput = page.getByTestId('search-input')
    await searchInput.fill('is:table')
    await expect(nodeRow(page, ids.camping)).toBeVisible()
    await expect(nodeRow(page, ids.after)).toHaveCount(0)
    await searchInput.fill('')
    await expect(nodeRow(page, ids.after)).toBeVisible()

    // Single Undo reverts /table back to list
    await setCaret(page, ids.camping, 'end')
    await page.keyboard.press(`${MOD}+z`)
    await expect(page.locator('[data-testid="table-root"].inline-table')).toHaveCount(0)
  })

  test('GAP-04-10: Table cell editing, Tab/Shift+Tab/Arrow nav, +/Enter add row, + add column & nested indicator', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([
      {
        key: 'camping',
        text: 'Camping',
        children: [
          {
            key: 'header',
            text: 'Header',
            children: [
              { key: 'h0', text: 'Category' },
              { key: 'h1', text: 'Item' },
              { key: 'h2', text: 'Quantity' },
            ],
          },
          {
            key: 'row1',
            text: 'Row 1',
            children: [
              { key: 'r1c0', text: 'Shelter', children: [{ key: 'subItem', text: 'Sub-item' }] },
              { key: 'r1c1', text: 'Tent' },
              { key: 'r1c2', text: '1' },
            ],
          },
          {
            key: 'row2',
            text: 'Row 2',
            children: [
              { key: 'r2c0', text: 'Sleep' },
              { key: 'r2c1', text: 'Pad' },
              { key: 'r2c2', text: '2' },
            ],
          },
        ],
      },
    ])

    await nodeRow(page, ids.camping).getByTestId('node-bullet').click()
    await page.getByRole('button', { name: 'Table', exact: true }).click()
    await expect(page.getByTestId('table-root')).toBeVisible()

    // Nested-node left-border indicator (Sub-item NOT rendered inline)
    await expect(nodeRow(page, ids.subItem)).toHaveCount(0)
    const nestedCell = tableCell(page, '[data-testid="table-root"]', 0, 0)
    await expect(nestedCell).toHaveAttribute('data-has-nested', 'true')

    // Click cell [0,0]'s node-bullet -> zooms in showing Sub-item
    await nestedCell.hover()
    await nestedCell.getByTestId('node-bullet').click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.r1c0)
    await expect(nodeRow(page, ids.subItem)).toBeVisible()

    // Navigate back to Camping table
    await page.getByTestId('breadcrumb-item').nth(1).click()
    await expect(page.getByTestId('table-root')).toBeVisible()

    // Keyboard nav: Tab, Shift+Tab, ArrowDown, ArrowUp, ArrowLeft, ArrowRight
    await setCaret(page, ids.r1c1, 'end')
    await page.keyboard.press('Tab')
    await expectCaretAt(page, { placementId: ids.r1c2, offset: 0 })

    await page.keyboard.press('Shift+Tab')
    await expectCaretAt(page, { placementId: ids.r1c1, offset: 4 })

    await page.keyboard.press('ArrowDown')
    await expectCaretAt(page, { placementId: ids.r2c1, offset: 3 })

    await page.keyboard.press('ArrowUp')
    await expectCaretAt(page, { placementId: ids.r1c1, offset: 4 })

    await page.keyboard.press('ArrowRight')
    await expectCaretAt(page, { placementId: ids.r1c2, offset: 0 })

    await page.keyboard.press('ArrowLeft')
    await expectCaretAt(page, { placementId: ids.r1c1, offset: 4 })

    // Add row via '+' button -> 3rd data row with 3 empty cells, caret in [2,0], Undo removes atomically
    await page.getByTestId('table-add-row').click()
    await expect(page.locator('[data-testid="table-row"]')).toHaveCount(3)
    const newCell0Id = await tableCell(page, '[data-testid="table-root"]', 2, 0)
      .locator('[data-testid="node-row"]')
      .getAttribute('data-placement-id')
    expect(newCell0Id).toBeTruthy()
    await expectCaretAt(page, { placementId: newCell0Id!, offset: 0 })
    await page.keyboard.press(`${MOD}+z`)
    await expect(page.locator('[data-testid="table-row"]')).toHaveCount(2)

    // Add row via Enter inside a cell -> inserts row right below row 0
    await setCaret(page, ids.r1c1, 'end')
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-testid="table-row"]')).toHaveCount(3)
    const insertedCellId = await tableCell(page, '[data-testid="table-root"]', 1, 0)
      .locator('[data-testid="node-row"]')
      .getAttribute('data-placement-id')
    expect(insertedCellId).toBeTruthy()
    await expectCaretAt(page, { placementId: insertedCellId!, offset: 0 })
    await page.keyboard.type('Cooking')
    await expect(nodeContent(page, insertedCellId!)).toHaveText('Cooking')

    // Add column via '+' button -> header + all 3 data rows gain 4th cell, focus in new header cell, Undo removes atomically
    await page.getByTestId('table-add-column').click()
    await expect(page.locator('[data-testid="table-header-row"] [data-testid="table-cell"]')).toHaveCount(4)
    await expect(page.locator('[data-testid="table-row"]').first().locator('[data-testid="table-cell"]')).toHaveCount(4)
    const newHeaderId = await tableCell(page, '[data-testid="table-root"]', -1, 3)
      .locator('[data-testid="node-row"]')
      .getAttribute('data-placement-id')
    expect(newHeaderId).toBeTruthy()
    await expectCaretAt(page, { placementId: newHeaderId!, offset: 0 })

    // Persist check before undo
    await page.keyboard.type('Packed?')
    await expect(nodeContent(page, newHeaderId!)).toHaveText('Packed?')
    await reloadAndWait()
    await expect(page.locator('[data-testid="table-header-row"] [data-testid="table-cell"]')).toHaveCount(4)
    await expect(nodeContent(page, newHeaderId!)).toHaveText('Packed?')

    // Add another column and immediately undo in 1 step
    await page.getByTestId('table-add-column').click()
    await expect(page.locator('[data-testid="table-header-row"] [data-testid="table-cell"]')).toHaveCount(5)
    await page.keyboard.press(`${MOD}+z`)
    await expect(page.locator('[data-testid="table-header-row"] [data-testid="table-cell"]')).toHaveCount(4)
  })

  test('GAP-04-11: Table row drag-reorder (Header pinned) & atomic column drag-reorder with reload & undo', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([
      {
        key: 'table',
        text: 'Gear Table',
        children: [
          {
            key: 'header',
            text: 'Header',
            children: [
              { key: 'hCat', text: 'Category' },
              { key: 'hItem', text: 'Item' },
              { key: 'hQty', text: 'Quantity' },
            ],
          },
          {
            key: 'r1',
            text: 'Row 1',
            children: [
              { key: 'r1c0', text: 'Sleep' },
              { key: 'r1c1', text: 'Sleeping bag' },
              { key: 'r1c2', text: '1' },
            ],
          },
          {
            key: 'r2',
            text: 'Row 2',
            children: [
              { key: 'r2c0', text: 'Sleep' },
              { key: 'r2c1', text: 'Sleeping pad' },
              { key: 'r2c2', text: '2' },
            ],
          },
          {
            key: 'r3',
            text: 'Row 3',
            children: [
              { key: 'r3c0', text: 'Shelter' },
              { key: 'r3c1', text: 'Tent' },
              { key: 'r3c2', text: '3' },
            ],
          },
        ],
      },
    ])

    await nodeRow(page, ids.table).getByTestId('node-bullet').click()
    await page.getByRole('button', { name: 'Table', exact: true }).click()
    await expect(page.getByTestId('table-root')).toBeVisible()

    // Drag Row 3 ("Tent") handle above Row 1 ("Sleeping bag")
    const r3Tr = page.locator(`tr[data-row-placement-id="${ids.r3}"]`)
    const r1Tr = page.locator(`tr[data-row-placement-id="${ids.r1}"]`)
    await r3Tr.hover()
    const handleBox = (await r3Tr.getByTestId('table-row-handle').boundingBox())!
    const r1Box = (await r1Tr.boundingBox())!

    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(r1Box.x + r1Box.width / 2, r1Box.y + 4, { steps: 10 })
    await page.mouse.up()

    await expect.poll(async () => (await readTableMatrix(page)).rows.map(r => r[1])).toEqual([
      'Tent',
      'Sleeping bag',
      'Sleeping pad',
    ])
    // Header stays pinned at top
    expect((await readTableMatrix(page)).headerTexts).toEqual(['Category', 'Item', 'Quantity'])

    await reloadAndWait()
    expect((await readTableMatrix(page)).rows.map(r => r[1])).toEqual([
      'Tent',
      'Sleeping bag',
      'Sleeping pad',
    ])

    // Undo restores row order
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => (await readTableMatrix(page)).rows.map(r => r[1])).toEqual([
      'Sleeping bag',
      'Sleeping pad',
      'Tent',
    ])

    // Column drag-reorder: drag Quantity header bullet left of Item
    const qtyTh = tableCell(page, '[data-testid="table-root"]', -1, 2)
    const itemTh = tableCell(page, '[data-testid="table-root"]', -1, 1)
    await qtyTh.hover()
    const qtyBullet = qtyTh.getByTestId('node-bullet')
    await expect(qtyBullet).toBeVisible()
    const qBox = (await qtyBullet.boundingBox())!
    const iBox = (await itemTh.boundingBox())!

    await page.mouse.move(qBox.x + qBox.width / 2, qBox.y + qBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(iBox.x + iBox.width * 0.2, iBox.y + iBox.height / 2, { steps: 12 })
    await page.mouse.up()

    await expect.poll(async () => (await readTableMatrix(page)).headerTexts).toEqual([
      'Category',
      'Quantity',
      'Item',
    ])
    expect((await readTableMatrix(page)).rows).toEqual([
      ['Sleep', '1', 'Sleeping bag'],
      ['Sleep', '2', 'Sleeping pad'],
      ['Shelter', '3', 'Tent'],
    ])

    // Persists on reload
    await reloadAndWait()
    expect((await readTableMatrix(page)).headerTexts).toEqual(['Category', 'Quantity', 'Item'])
    expect((await readTableMatrix(page)).rows[0]).toEqual(['Sleep', '1', 'Sleeping bag'])

    // Single Undo reverts column across header & all rows atomically
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => (await readTableMatrix(page)).headerTexts).toEqual([
      'Category',
      'Item',
      'Quantity',
    ])
    expect((await readTableMatrix(page)).rows[0]).toEqual(['Sleep', 'Sleeping bag', '1'])
  })

  test('GAP-04-12: Table column resizing aligns header & data cells, persists across reload & undoes', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree(CAMPING_TABLE_TREE)

    await nodeRow(page, ids.camping).getByTestId('node-bullet').click()
    await page.getByRole('button', { name: 'Table', exact: true }).click()
    await expect(page.getByTestId('table-root')).toBeVisible()

    const headerCol0 = tableCell(page, '[data-testid="table-root"]', -1, 0)
    const dataCol0 = tableCell(page, '[data-testid="table-root"]', 0, 0)
    const resizer0 = page.locator('[data-testid="table-col-resizer"][data-col-index="0"]')

    const beforeH = (await headerCol0.boundingBox())!
    const beforeD = (await dataCol0.boundingBox())!
    expect(Math.abs(beforeH.width - beforeD.width)).toBeLessThanOrEqual(2)

    await resizer0.hover()
    const rBox = (await resizer0.boundingBox())!
    await page.mouse.move(rBox.x + rBox.width / 2, rBox.y + rBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(rBox.x + rBox.width / 2 + 100, rBox.y + rBox.height / 2, { steps: 8 })
    await page.mouse.up()

    const expectedWidth = beforeH.width + 100
    await expect.poll(async () => Math.abs((await headerCol0.boundingBox())!.width - expectedWidth)).toBeLessThanOrEqual(6)
    const afterH = (await headerCol0.boundingBox())!
    const afterD = (await dataCol0.boundingBox())!
    expect(Math.abs(afterH.width - afterD.width)).toBeLessThanOrEqual(2)

    // Reload preserves width
    await reloadAndWait()
    const reloadedH = (await headerCol0.boundingBox())!
    const reloadedD = (await dataCol0.boundingBox())!
    expect(Math.abs(reloadedH.width - expectedWidth)).toBeLessThanOrEqual(6)
    expect(Math.abs(reloadedH.width - reloadedD.width)).toBeLessThanOrEqual(2)

    // Undo reverts width
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => Math.abs((await headerCol0.boundingBox())!.width - beforeH.width)).toBeLessThanOrEqual(6)
  })

  test('GAP-04-13: Table Duplicate column & Delete column (with nested-node confirmation dialog)', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      {
        key: 'table',
        text: 'Dup/Del Table',
        children: [
          {
            key: 'header',
            text: 'Header',
            children: [
              { key: 'hCat', text: 'Category' },
              { key: 'hItem', text: 'Item' },
              { key: 'hQty', text: 'Quantity' },
            ],
          },
          {
            key: 'r1',
            text: 'Row 1',
            children: [
              { key: 'r1c0', text: 'Shelter' },
              { key: 'r1c1', text: 'Tent' },
              { key: 'r1c2', text: '1', children: [{ key: 'notes', text: 'Notes' }] },
            ],
          },
          {
            key: 'r2',
            text: 'Row 2',
            children: [
              { key: 'r2c0', text: 'Sleep' },
              { key: 'r2c1', text: 'Bag' },
              { key: 'r2c2', text: '2' },
            ],
          },
        ],
      },
    ])

    await nodeRow(page, ids.table).getByTestId('node-bullet').click()
    await page.getByRole('button', { name: 'Table', exact: true }).click()
    await expect(page.getByTestId('table-root')).toBeVisible()

    // Duplicate column from a data cell in Item column (col 1)
    const itemMenu = await openRowMenu(page, ids.r1c1)
    await expect(itemMenu.getByTestId('table-column-menu')).toBeVisible()
    await itemMenu.getByTestId('row-menu-duplicate-column').click()

    await expect.poll(async () => (await readTableMatrix(page)).headerTexts).toEqual([
      'Category', 'Item', 'Item', 'Quantity',
    ])
    expect((await readTableMatrix(page)).rows).toEqual([
      ['Shelter', 'Tent', 'Tent', '1'],
      ['Sleep', 'Bag', 'Bag', '2'],
    ])

    // Single Undo removes duplicated column
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => (await readTableMatrix(page)).headerTexts).toEqual([
      'Category', 'Item', 'Quantity',
    ])

    // Delete column WITHOUT nested children (Item, col 1) -> deletes immediately without confirm dialog
    const itemHeaderMenu = await openRowMenu(page, ids.hItem)
    await itemHeaderMenu.getByTestId('row-menu-delete-column').click()
    await expect(page.getByTestId('confirm-delete-column-dialog')).toHaveCount(0)
    await expect.poll(async () => (await readTableMatrix(page)).headerTexts).toEqual([
      'Category', 'Quantity',
    ])
    // Undo restores Item column
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => (await readTableMatrix(page)).headerTexts).toEqual([
      'Category', 'Item', 'Quantity',
    ])

    // Delete column WITH nested child ("Notes" in Quantity, col 2) -> confirmation dialog appears
    const qtyHeaderMenu = await openRowMenu(page, ids.hQty)
    await qtyHeaderMenu.getByTestId('row-menu-delete-column').click()
    const dialog = page.getByTestId('confirm-delete-column-dialog')
    await expect(dialog).toBeVisible()

    // Cancel preserves column
    await dialog.getByTestId('confirm-delete-column-cancel').click()
    await expect(dialog).toHaveCount(0)
    expect((await readTableMatrix(page)).headerTexts).toEqual(['Category', 'Item', 'Quantity'])

    // Confirm deletes column across all rows
    const qtyHeaderMenu2 = await openRowMenu(page, ids.hQty)
    await qtyHeaderMenu2.getByTestId('row-menu-delete-column').click()
    await expect(dialog).toBeVisible()
    await dialog.getByTestId('confirm-delete-column-confirm').click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(async () => (await readTableMatrix(page)).headerTexts).toEqual([
      'Category', 'Item',
    ])

    // Single Undo restores column
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => (await readTableMatrix(page)).headerTexts).toEqual([
      'Category', 'Item', 'Quantity',
    ])
  })

  test('GAP-04-14: Table vertical column multi-cell drag selection & atomic batch convert to To-dos + reload + undo', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([
      {
        key: 'table',
        text: 'Checklist Table',
        children: [
          {
            key: 'header',
            text: 'Header',
            children: [
              { key: 'h0', text: 'Category' },
              { key: 'h1', text: 'Item' },
              { key: 'h2', text: 'Qty' },
              { key: 'h3', text: 'Packed?' },
            ],
          },
          {
            key: 'r0',
            text: 'Row 0',
            children: [
              { key: 'r0c0', text: 'Shelter' },
              { key: 'r0c1', text: 'Tent' },
              { key: 'r0c2', text: '1' },
              { key: 'r0c3', text: 'Yes' },
            ],
          },
          {
            key: 'r1',
            text: 'Row 1',
            children: [
              { key: 'r1c0', text: 'Sleep' },
              { key: 'r1c1', text: 'Bag' },
              { key: 'r1c2', text: '1' },
              { key: 'r1c3', text: 'No' },
            ],
          },
          {
            key: 'r2',
            text: 'Row 2',
            children: [
              { key: 'r2c0', text: 'Sleep' },
              { key: 'r2c1', text: 'Pad' },
              { key: 'r2c2', text: '2' },
              { key: 'r2c3', text: 'No' },
            ],
          },
          {
            key: 'r3',
            text: 'Row 3',
            children: [
              { key: 'r3c0', text: 'Cook' },
              { key: 'r3c1', text: 'Stove' },
              { key: 'r3c2', text: '1' },
              { key: 'r3c3', text: 'No' },
            ],
          },
        ],
      },
    ])

    await nodeRow(page, ids.table).getByTestId('node-bullet').click()
    await page.getByRole('button', { name: 'Table', exact: true }).click()
    await expect(page.getByTestId('table-root')).toBeVisible()

    // Drag vertically from cell [0,3] down to cell [3,3]
    const startCell = tableCell(page, '[data-testid="table-root"]', 0, 3)
    const endCell = tableCell(page, '[data-testid="table-root"]', 3, 3)
    const startBox = (await startCell.boundingBox())!
    const endBox = (await endCell.boundingBox())!

    await page.mouse.move(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(endBox.x + endBox.width / 2, endBox.y + endBox.height / 2, { steps: 10 })
    await page.mouse.up()

    // ONLY the 4 cells in column 3 are selected
    const selectedCells = page.locator('[data-testid="table-cell"][data-selected="true"]')
    await expect(selectedCells).toHaveCount(4)
    for (let r = 0; r < 4; r++) {
      await expect(tableCell(page, '[data-testid="table-root"]', r, 3)).toHaveAttribute('data-selected', 'true')
      await expect(tableCell(page, '[data-testid="table-root"]', r, 0)).not.toHaveAttribute('data-selected', 'true')
      await expect(tableCell(page, '[data-testid="table-root"]', r, 1)).not.toHaveAttribute('data-selected', 'true')
      await expect(tableCell(page, '[data-testid="table-root"]', r, 2)).not.toHaveAttribute('data-selected', 'true')
    }

    // Batch convert selected column cells to To-dos via MultiSelectMenu
    await page.getByTestId('multi-select-type-todo').click()
    const col3Ids = [ids.r0c3, ids.r1c3, ids.r2c3, ids.r3c3]
    for (const id of col3Ids) {
      await expect(nodeRow(page, id)).toHaveAttribute('data-node-type', 'todo')
    }
    // Other columns untouched
    await expect(nodeRow(page, ids.r0c1)).not.toHaveAttribute('data-node-type', 'todo')

    // Persists across reload
    await reloadAndWait()
    for (const id of col3Ids) {
      await expect(nodeRow(page, id)).toHaveAttribute('data-node-type', 'todo')
    }

    // Single Undo reverts all 4 cells together
    await page.keyboard.press(`${MOD}+z`)
    for (const id of col3Ids) {
      await expect(nodeRow(page, id)).not.toHaveAttribute('data-node-type', 'todo')
    }

    // Re-select and test Escape clears cell selection
    await page.mouse.move(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(endBox.x + endBox.width / 2, endBox.y + endBox.height / 2, { steps: 10 })
    await page.mouse.up()
    await expect(selectedCells).toHaveCount(4)
    await page.keyboard.press('Escape')
    await expect(selectedCells).toHaveCount(0)
  })
})
