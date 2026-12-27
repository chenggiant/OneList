import { test, expect, type Page } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, nodeRow } from './helpers/caret'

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

test.describe('Wave 3: Boards Parity', () => {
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
})
