import { test, expect } from './fixtures/outliner.fixture'
const API = process.env.E2E_API_URL ?? 'http://127.0.0.1:8000'
import { nodeRow } from './helpers/caret'

test.describe('M5 Board and interchange', () => {
  test('Board is a projection of existing placements and toggles back to list', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'parent', text: 'Parent', children: [{ key: 'column', text: 'Todo', children: [{ key: 'card', text: 'Card' }] }] }])
    await nodeRow(page, ids.parent).getByTestId('node-bullet').click()
    await page.getByRole('button', { name: 'Board', exact: true }).click()
    await expect(page.locator('.outline')).toHaveClass(/board/)
    await expect(page.locator('[data-testid="node-content"]').first()).toHaveText('Todo')
    await page.getByRole('button', { name: 'List', exact: true }).click()
    await expect(page.locator('.outline')).not.toHaveClass(/board/)
  })

  test('plain text and OPML exports include outline content and imports parse into clean data', async ({ outlinerPage: page, request, seedTree }) => {
    await seedTree([{ key: 'root', text: 'Exported root', children: [{ key: 'child', text: 'Child' }] }])
    const plain = await request.get(`${API}/api/export/plain`)
    expect(plain.ok()).toBeTruthy()
    expect(await plain.text()).toContain('Exported root')
    const opml = await request.get(`${API}/api/export/opml`)
    expect(opml.ok()).toBeTruthy()
    expect(await opml.text()).toContain('Exported root')

    await request.post(`${API}/api/test/reset`)
    const imported = await request.post(`${API}/api/import/plain`, { data: { text: 'Imported root\n  Child' } })
    expect(imported.ok()).toBeTruthy()
    expect((await imported.json()).nodes.some((n: { text: { text: string } }) => n.text.text === 'Imported root')).toBe(true)

    await request.post(`${API}/api/test/reset`)
    const opmlImport = await request.post(`${API}/api/import/opml`, { data: { opml: await opml.text() } })
    expect(opmlImport.ok()).toBeTruthy()
    expect((await opmlImport.json()).nodes.some((n: { text: { text: string } }) => n.text.text === 'Exported root')).toBe(true)
  })
})
