import { test, expect, type Page } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'
import { expectCaretAt } from './helpers/assertions'

const BOARD_TREE = [
  {
    key: 'board', text: 'Board', children: [
      {
        key: 'todo', text: 'Todo', children: [
          { key: 'cardA', text: 'Card A', children: [{ key: 'subtask', text: 'Subtask' }] },
          { key: 'cardB', text: 'Card B' },
        ],
      },
      { key: 'doing', text: 'Doing', children: [{ key: 'cardC', text: 'Card C' }] },
    ],
  },
]

async function openBoard(page: Page, boardPlacementId: string) {
  await nodeRow(page, boardPlacementId).getByTestId('node-bullet').click()
  await page.getByRole('button', { name: 'Board', exact: true }).click()
  await expect(page.locator('.outline')).toHaveClass(/board/)
}

async function handleBox(page: Page, placementId: string) {
  const handle = nodeRow(page, placementId).getByTestId('drag-handle')
  await handle.scrollIntoViewIfNeeded()
  const box = await handle.boundingBox()
  expect(box).not.toBeNull()
  return box!
}

test.describe('P6 Board projection and card drag', () => {
  test('board renders columns and cards, edits, toggles, adds, drags cards across columns, reloads and toggles to list', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree(BOARD_TREE)
    await openBoard(page, ids.board)
    await expect(page.locator('.board-column')).toHaveCount(2)
    await expect(page.locator('.board-card')).toHaveCount(3)
    await expect(nodeRow(page, ids.todo)).toHaveClass(/board-column-row/)
    await expect(nodeRow(page, ids.cardA)).toHaveClass(/board-card-row/)
    await expect(page.locator(`.board-column[data-board-placement-id="${ids.todo}"]`)).toBeVisible()
    await expect(page.locator(`.board-card[data-board-placement-id="${ids.cardA}"]`)).toBeVisible()
    await expect(nodeContent(page, ids.todo)).toHaveText('Todo')
    await expect(nodeRow(page, ids.subtask)).toBeVisible()

    await nodeRow(page, ids.cardA).getByTestId('node-toggle').click()
    await expect(nodeRow(page, ids.cardA)).toHaveAttribute('data-collapsed', 'true')
    await expect(nodeRow(page, ids.subtask)).toHaveCount(0)
    await nodeRow(page, ids.cardA).getByTestId('node-toggle').click()
    await expect(nodeRow(page, ids.subtask)).toBeVisible()

    await nodeRow(page, ids.todo).getByTestId('node-toggle').click()
    await expect(nodeRow(page, ids.todo)).toHaveAttribute('data-collapsed', 'true')
    await expect(nodeRow(page, ids.cardA)).toHaveCount(0)
    await expect(nodeRow(page, ids.cardC)).toBeVisible()
    await nodeRow(page, ids.todo).getByTestId('node-toggle').click()
    await expect(nodeRow(page, ids.cardA)).toBeVisible()

    const doingColumn = page.locator(`.board-column[data-board-placement-id="${ids.doing}"]`)
    await doingColumn.getByTestId('add-card').click()
    await expect(doingColumn.locator('.board-card')).toHaveCount(2)
    const newCard = doingColumn.locator('.board-card').last()
    const newCardId = await newCard.getAttribute('data-board-placement-id')
    await newCard.locator('[data-testid="node-content"]').fill('New card')
    await expect(newCard.locator('[data-testid="node-content"]')).toHaveText('New card')

    await page.getByTestId('add-column').click()
    await expect(page.locator('.board-column')).toHaveCount(3)
    const newColumn = page.locator('.board-column').last()
    await newColumn.locator('[data-testid="node-content"]').fill('Backlog')
    await expect(newColumn.locator('[data-testid="node-content"]')).toHaveText('Backlog')

    await setCaret(page, ids.cardA, 2)
    const start = await handleBox(page, ids.cardA)
    const target = await doingColumn.getByTestId('add-card').boundingBox()
    expect(target).not.toBeNull()
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(target!.x + target!.width / 2, target!.y + target!.height / 2, { steps: 6 })
    await expect(doingColumn).toHaveAttribute('data-drop', 'end')
    await page.mouse.up()
    await expect(doingColumn.locator(`[data-placement-id="${ids.cardA}"]`)).toHaveCount(1)
    await expect(page.locator(`.board-column[data-board-placement-id="${ids.todo}"]`).locator(`[data-placement-id="${ids.cardA}"]`)).toHaveCount(0)
    await expectCaretAt(page, { placementId: ids.cardA, offset: 2 })

    await reloadAndWait()
    await expect(page.locator('.outline')).toHaveClass(/board/)
    await expect(page.locator(`.board-column[data-board-placement-id="${ids.doing}"]`).locator(`[data-placement-id="${ids.cardA}"]`)).toHaveCount(1)
    await expect(nodeContent(page, newCardId!)).toHaveText('New card')
    await expect(page.locator('.board-column')).toHaveCount(3)

    await page.getByRole('button', { name: 'List', exact: true }).click()
    await expect(page.locator('.outline')).not.toHaveClass(/board/)
    const listRows = await getVisibleTree(page)
    expect(listRows.find(row => row.placementId === ids.cardA)?.depth).toBe(1)
    expect(listRows.find(row => row.placementId === newCardId)?.text).toBe('New card')
  })

  test('inline board renders expanded board nodes in list view with 310px columns and 10px gaps', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([
      {
        key: 'boardNode', text: 'Inline Board', children: [
          { key: 'col1', text: 'Columns A', children: [{ key: 'card1', text: 'Card One' }] },
          { key: 'col2', text: 'Columns B', children: [{ key: 'card2', text: 'Card Two' }] },
        ],
      },
      { key: 'after', text: 'After' },
    ])
    await nodeRow(page, ids.boardNode).getByTestId('node-bullet').click()
    await page.getByRole('button', { name: 'Board', exact: true }).click()
    await expect(page.locator('.outline')).toHaveClass(/board/)
    await page.getByTestId('breadcrumb-item').first().click()
    await expect(nodeRow(page, ids.boardNode)).toBeVisible()
    const inline = page.locator('.inline-board')
    await expect(inline).toBeVisible()
    await expect(inline.locator('.board-column')).toHaveCount(2)
    await expect(inline.locator('.board-card')).toHaveCount(2)
    await expect(nodeContent(page, ids.card1)).toHaveText('Card One')

    const first = await inline.locator(`.board-column[data-board-placement-id="${ids.col1}"]`).boundingBox()
    const second = await inline.locator(`.board-column[data-board-placement-id="${ids.col2}"]`).boundingBox()
    const label = await nodeRow(page, ids.col1).locator('[data-testid="node-content"]').boundingBox()
    const card = await inline.locator(`.board-card[data-board-placement-id="${ids.card1}"]`).boundingBox()
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(Math.abs(first!.width - 310)).toBeLessThanOrEqual(2)
    expect(Math.abs(second!.x - (first!.x + first!.width) - 10)).toBeLessThanOrEqual(2)
    expect(label).not.toBeNull()
    expect(card).not.toBeNull()
    expect(card!.y).toBeGreaterThan(label!.y)

    await nodeContent(page, ids.card1).fill('Card One edited')
    await reloadAndWait()
    await expect(page.locator('.inline-board')).toBeVisible()
    await expect(nodeContent(page, ids.card1)).toHaveText('Card One edited')

    await nodeRow(page, ids.boardNode).getByTestId('node-toggle').click()
    await expect(page.locator('.inline-board')).toHaveCount(0)
    await nodeRow(page, ids.boardNode).getByTestId('node-toggle').click()
    await expect(page.locator('.inline-board')).toBeVisible()
  })
})
