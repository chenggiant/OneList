import { test, expect } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'

test.describe('M3 search projection, tags, mentions and completion visibility', () => {
  test('searches notes and Unicode tokens, ignores URL/email false positives, retains collapsed ancestors and duplicate mirrors', async ({ outlinerPage: page, seedTree, request }) => {
    const ids = await seedTree([
      { key: 'folder', text: 'Folder #work', collapsed: false, children: [
        { key: 'hit', text: 'Plan https://example.com/#p1 bob@example.com `#p1`' },
        { key: 'unicode', text: '任务 #今天 @alice' },
      ] },
      { key: 'other', text: 'Other #work' },
    ])
    await setCaret(page, ids.hit, 'end')
    await page.keyboard.press('Shift+Enter')
    const note = page.getByTestId('node-note')
    await expect(note).toBeVisible()
    await note.fill('Secret #p2 @bob')
    await expect(note).toHaveValue('Secret #p2 @bob')
    await nodeRow(page, ids.folder).getByTestId('node-toggle').click()
    await expect(nodeRow(page, ids.folder)).toHaveAttribute('data-collapsed', 'true')

    const search = page.getByTestId('search-input')
    await search.fill('#p2')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.folder, ids.hit])
    expect((await getVisibleTree(page))[0].collapsed).toBe(true)
    await expect(nodeRow(page, ids.hit).locator('[data-testid="note-preview"] .inline-tag.tag-match')).toHaveText('#p2')
    await expect(page.locator('[data-testid="search-note-preview"]')).toHaveCount(0)

    await search.fill('#p1')
    expect(await getVisibleTree(page)).toEqual([])
    await search.fill('#今天')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.folder, ids.unicode])
    await expect(nodeRow(page, ids.unicode).locator('.rich-preview .inline-tag.tag-match')).toHaveText('#今天')
    await expect(page.locator('[data-testid="search-preview"]')).toHaveCount(0)
    await search.fill('#今')
    expect(await getVisibleTree(page)).toEqual([])
    await search.fill('@bob')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.folder, ids.hit])
    await search.fill('@example')
    expect(await getVisibleTree(page)).toEqual([])

    await search.fill('@bob')
    const hitNodeId = await nodeRow(page, ids.hit).getAttribute('data-node-id')
    await nodeRow(page, ids.hit).getByTestId('mirror-menu-button').click()
    await page.getByRole('button', { name: 'Create mirror', exact: true }).click()
    await page.getByTestId('mirror-picker').locator('[data-testid="mirror-destination"][data-placement-id="home"]').click()
    await expect.poll(async () => {
      const workspace = await (await request.get('/api/workspace')).json() as {
        placements: Array<{ id: string; nodeId: string | null }>
      }
      return workspace.placements.find(placement => placement.nodeId === hitNodeId && placement.id !== ids.hit)?.id
    }).toBeTruthy()
    const workspace = await (await request.get('/api/workspace')).json() as {
      placements: Array<{ id: string; nodeId: string | null }>
    }
    const mirrorId = workspace.placements.find(placement => placement.nodeId === hitNodeId && placement.id !== ids.hit)?.id
    expect(mirrorId).toBeTruthy()
    await expect(nodeRow(page, mirrorId!)).toHaveCount(1)
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.folder, ids.hit, mirrorId])

    await nodeContent(page, mirrorId!).fill('Plan Changed #p2')
    await search.fill('Changed')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.folder, ids.hit, mirrorId])
    await expect(nodeContent(page, ids.hit)).toHaveText('Plan Changed #p2')
    await expect(nodeContent(page, mirrorId!)).toHaveText('Plan Changed #p2')
  })

  test('completion visibility defaults to shown and persists show/hide across reloads', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([
      { key: 'active', text: 'Task Alpha #p1' },
      { key: 'done', text: 'Task Beta #p1' },
      { key: 'other', text: 'Task Gamma #p2' },
    ])
    await setCaret(page, ids.done, 'end')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect(nodeRow(page, ids.done)).toHaveClass(/done/)

    const search = page.getByTestId('search-input')
    const toggle = page.getByTestId('completed-visibility-toggle')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.active, ids.done, ids.other])
    await search.fill('#p1 -Beta')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.active])
    await search.fill('#p1')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.active, ids.done])

    await search.fill('')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(nodeRow(page, ids.done)).toHaveCount(0)
    await reloadAndWait()
    await expect(page.getByTestId('completed-visibility-toggle')).toHaveAttribute('aria-pressed', 'false')
    await expect(nodeRow(page, ids.done)).toHaveCount(0)

    await search.fill('#p1')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.active])
    await search.fill('#p1 is:completed')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.done])
    await search.fill('')
    await page.getByTestId('completed-visibility-toggle').click()
    await expect(nodeRow(page, ids.done)).toHaveCount(1)
    await reloadAndWait()
    await expect(nodeRow(page, ids.done)).toHaveCount(1)
  })

  test('filter pills are clickable and tag/mention suggestions complete the query', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'alpha', text: 'Alpha #project @alice' },
      { key: 'beta', text: 'Beta #plan @bob' },
      { key: 'gamma', text: 'Gamma #project @bob' },
    ])
    const search = page.getByTestId('search-input')
    await search.focus()
    await search.fill('#pr')
    await expect(page.getByTestId('search-suggestion')).toHaveText(['#project'])
    await page.getByTestId('search-suggestion').click()
    await expect(search).toHaveValue('#project ')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.alpha, ids.gamma])

    await search.fill('#project @b')
    await expect(page.getByTestId('search-suggestion')).toHaveText(['@bob'])
    await page.getByTestId('search-suggestion').click()
    await expect(search).toHaveValue('#project @bob ')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.gamma])
    await expect(page.getByTestId('query-pill')).toHaveCount(2)

    await page.locator('[data-testid="query-pill"][data-token="#project"]').click()
    await expect(search).toHaveValue('@bob ')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.beta, ids.gamma])

    await search.fill('Alpha')
    await nodeRow(page, ids.alpha).locator('[data-testid="inline-tag"][data-token="#project"]').click()
    await expect(search).toHaveValue('Alpha #project ')
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.alpha])
  })

  test('tag and mention autocomplete composes with the plain text editor', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'seed', text: 'Reference #project @alice' },
      { key: 'draft', text: '' },
    ])
    const draft = nodeContent(page, ids.draft)
    await draft.focus()
    await page.keyboard.type('Alpha #pr')
    await expect(page.getByTestId('editor-suggestion')).toHaveText(['#project'])
    await page.getByTestId('editor-suggestion').click()
    await expect(draft).toHaveText('Alpha #project')
    await page.keyboard.type(' @al')
    await expect(page.getByTestId('editor-suggestion')).toHaveText(['@alice'])
    await page.getByTestId('editor-suggestion').click()
    await expect(draft).toHaveText('Alpha #project @alice')
    await expect(page.getByTestId('editor-suggestions')).toHaveCount(0)
  })
})
