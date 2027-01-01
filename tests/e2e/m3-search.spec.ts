import { test, expect } from './fixtures/outliner.fixture'
import { M1_KEYBOARD_TREE } from './fixtures/trees'
import { nodeContent, nodeRow, getVisibleTree, setCaret } from './helpers/caret'

test.describe('M3 search projection', () => {
  test('tags, mentions and exclusions keep the matching node and ancestor path', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE)
    await nodeContent(page, ids.leafAlpha).fill('Alpha #p1 @bob')
    await page.getByTestId('search-input').fill('#p1')
    const rows = await getVisibleTree(page)
    expect(rows.map(row => row.placementId)).toEqual([ids.expandedParent, ids.leafAlpha])
    await expect(nodeRow(page, ids.leafAlpha).locator('.rich-preview .inline-tag.tag-match')).toHaveText('#p1')
    await expect(page.locator('[data-testid="search-preview"]')).toHaveCount(0)
    await page.getByTestId('search-input').fill('-p1')
    expect((await getVisibleTree(page)).some(row => row.placementId === ids.leafAlpha)).toBe(false)
  })

  test('plain text search highlights inline once without a duplicate search-preview description', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'title', text: 'Alpha roadmap' },
      { key: 'note', text: 'Notes with secret detail' },
      { key: 'other', text: 'Unrelated item' },
    ])
    await setCaret(page, ids.note, 'end')
    await page.keyboard.press('Shift+Enter')
    await page.getByTestId('node-note').fill('Hidden secret in the note')
    await page.keyboard.press('Escape')

    const search = page.getByTestId('search-input')
    await search.fill('Alpha')
    const titleRow = nodeRow(page, ids.title)
    await expect(titleRow.locator('.rich-preview mark.wf-inline-match')).toHaveText('Alpha')
    await expect(titleRow.locator('[data-testid="search-preview"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="search-preview"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="search-note-preview"]')).toHaveCount(0)

    await search.fill('secret')
    const noteRow = nodeRow(page, ids.note)
    await expect(noteRow.locator('[data-testid="note-preview"] mark.wf-inline-match')).toHaveText('secret')
    await expect(page.locator('[data-testid="search-preview"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="search-note-preview"]')).toHaveCount(0)
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.note])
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
