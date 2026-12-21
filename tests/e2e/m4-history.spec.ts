import { test, expect } from './fixtures/outliner.fixture'
import { nodeContent, nodeRow } from './helpers/caret'

const tree = [{ key: 'source', text: 'Source' }, { key: 'target', text: 'Target' }]
const linked = 'Source [[Target]]'
const modifier = 'ControlOrMeta'

test('undo and redo restore reference text and backlinks across reloads', async ({ outlinerPage: page, seedTree, request, reloadAndWait }) => {
  const ids = await seedTree(tree)
  const source = nodeContent(page, ids.source)
  const sourceId = await nodeRow(page, ids.source).getAttribute('data-node-id')
  const targetId = await nodeRow(page, ids.target).getAttribute('data-node-id')
  const links = [{ source_node_id: sourceId, target_node_id: targetId, display_text: '[[Target]]', start_offset: 7, end_offset: 17 }]
  async function backlinks() {
    const response = await request.get(`/api/nodes/${targetId}/backlinks`)
    expect(response.ok()).toBeTruthy()
    return response.json()
  }

  await source.fill(linked)
  await expect.poll(backlinks).toEqual(links)
  await source.press(modifier + '+z')
  await expect(source).toHaveText('Source')
  expect(await backlinks()).toEqual([])
  await reloadAndWait()
  await expect(source).toHaveText('Source')
  expect(await backlinks()).toEqual([])

  await source.press(modifier + '+Shift+z')
  await expect(source).toHaveText(linked)
  expect(await backlinks()).toEqual(links)
  await reloadAndWait()
  await expect(source).toHaveText(linked)
  expect(await backlinks()).toEqual(links)
})

test('immediate undo waits for an in-flight save', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
  const ids = await seedTree(tree)
  const source = nodeContent(page, ids.source)
  const pending = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route('**/api/commands', async route => {
    pending.resolve()
    await release.promise
    await route.continue()
  })
  const saved = page.waitForResponse('**/api/commands')
  const undone = page.waitForResponse('**/api/history/undo')
  try {
    await source.fill(linked)
    await pending.promise
    await source.press(modifier + '+z')
  } finally {
    release.resolve()
  }
  expect((await saved).ok()).toBeTruthy()
  expect((await undone).ok()).toBeTruthy()
  await expect(source).toHaveText('Source')
  await reloadAndWait()
  await expect(source).toHaveText('Source')
})

test('history errors appear in the outliner', async ({ outlinerPage: page, seedTree }) => {
  const ids = await seedTree(tree)
  await page.route('**/api/history/undo', route => route.fulfill({ status: 500 }))
  await nodeContent(page, ids.source).press(modifier + '+z')
  await expect(page.getByRole('alert')).toHaveText('History command failed')
})

test('search keeps native undo', async ({ outlinerPage: page, seedTree }) => {
  await seedTree(tree)
  const search = page.getByTestId('search-input')
  await search.focus()
  await page.keyboard.insertText('Source')
  await expect(search).toHaveValue('Source')
  await search.press(modifier + '+z')
  await expect(search).toHaveValue('')
})
