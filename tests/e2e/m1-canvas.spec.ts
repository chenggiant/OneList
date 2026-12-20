import { test, expect } from './fixtures/outliner.fixture'
import { M1_KEYBOARD_TREE } from './fixtures/trees'
import { nodeContent, nodeRow, setCaret } from './helpers/caret'
import { expectCaretAt } from './helpers/assertions'

test('collapse controls hide and reveal descendants, and Zoom derives breadcrumbs', async ({ outlinerPage: page, seedTree }) => {
  const ids = await seedTree(M1_KEYBOARD_TREE)
  const expanded = nodeRow(page, ids.expandedParent)
  await expanded.getByTestId('node-toggle').click()
  await expect(page.locator(`[data-placement-id="${ids.leafAlpha}"]`)).toHaveCount(0)
  await expect(expanded).toHaveAttribute('data-collapsed', 'true')
  await expanded.getByTestId('node-toggle').click()
  await nodeContent(page, ids.leafAlpha).waitFor()
  await expanded.getByTestId('node-bullet').click()
  await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.expandedParent)
  await expect(page.getByTestId('breadcrumb-item').last()).toHaveAttribute('data-placement-id', ids.expandedParent)
  await page.getByTestId('breadcrumb-item').first().click()
  await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', 'home')
})

test('first child Tab is a no-op and arrow navigation preserves the horizontal offset', async ({ outlinerPage: page, seedTree }) => {
  const ids = await seedTree(M1_KEYBOARD_TREE)
  await setCaret(page, ids.leafAlpha, 5)
  await page.keyboard.press('Tab')
  await expect(page.locator(`[data-placement-id="${ids.leafAlpha}"]`)).toHaveAttribute('data-depth', '1')
  await expectCaretAt(page, { placementId: ids.leafAlpha, offset: 5 })
  await page.keyboard.press('ArrowDown')
  await expectCaretAt(page, { placementId: ids.emptyLeaf, offset: 0 })
  await setCaret(page, ids.lastSibling, 4)
  await page.keyboard.press('ArrowUp')
  await expectCaretAt(page, { placementId: ids.emptyParentChild, offset: 4 })
})
