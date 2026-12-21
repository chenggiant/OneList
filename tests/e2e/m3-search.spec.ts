import { test, expect } from './fixtures/outliner.fixture'
import { M1_KEYBOARD_TREE } from './fixtures/trees'
import { nodeContent, getVisibleTree, setCaret } from './helpers/caret'

test.describe('M3 search projection', () => {
  test('tags, mentions and exclusions keep the matching node and ancestor path', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE)
    await nodeContent(page, ids.leafAlpha).fill('Alpha #p1 @bob')
    await page.getByTestId('search-input').fill('#p1')
    const rows = await getVisibleTree(page)
    expect(rows.map(row => row.placementId)).toEqual([ids.expandedParent, ids.leafAlpha])
    await expect(page.locator('.search-preview mark')).toHaveText('#p1')
    await page.getByTestId('search-input').fill('-p1')
    expect((await getVisibleTree(page)).some(row => row.placementId === ids.leafAlpha)).toBe(false)
  })

  test('editing a filtered hit changes the source node', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE)
    await nodeContent(page, ids.leafAlpha).fill('Alpha #p2')
    await page.getByTestId('search-input').fill('#p2')
    const hit = nodeContent(page, ids.leafAlpha)
    await hit.fill('Updated #p2')
    await page.getByTestId('search-input').fill('Updated')
    await expect(nodeContent(page, ids.leafAlpha)).toHaveText('Updated #p2')
  })

  test('is:completed filters completed nodes', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE)
    await setCaret(page, ids.leafAlpha, 'end')
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
    await page.getByTestId('search-input').fill('is:completed')
    await expect.poll(async () => (await getVisibleTree(page)).some(row => row.placementId === ids.leafAlpha)).toBe(true)
  })
})
