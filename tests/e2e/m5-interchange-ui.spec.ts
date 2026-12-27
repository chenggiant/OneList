import { readFile } from 'node:fs/promises'
import { test, expect } from './fixtures/outliner.fixture'

const API = process.env.E2E_API_URL ?? 'http://127.0.0.1:8000'

test.describe('M5 interchange dialog', () => {
  test('downloads and copies OPML and plain text from the toolbar dialog', async ({ outlinerPage: page, seedTree }) => {
    await seedTree([{ key: 'root', text: 'UI Root', children: [{ key: 'child', text: 'UI Child' }] }])
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined)

    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-interchange').click()
    const dialog = page.getByRole('dialog', { name: 'Import and export' })
    await expect(dialog).toBeVisible()

    const [opmlDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download OPML' }).click(),
    ])
    expect(opmlDownload.suggestedFilename()).toBe('LoomTree.opml')
    const opmlPath = await opmlDownload.path()
    if (!opmlPath) throw new Error('Missing OPML download path')
    const opml = await readFile(opmlPath, 'utf8')
    expect(opml).toContain('<opml')
    expect(opml).toContain('UI Root')
    expect(opml).toContain('UI Child')

    const [plainDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download plain text' }).click(),
    ])
    expect(plainDownload.suggestedFilename()).toBe('LoomTree.txt')
    const plainPath = await plainDownload.path()
    if (!plainPath) throw new Error('Missing plain text download path')
    const plain = await readFile(plainPath, 'utf8')
    expect(plain).toBe('UI Root\n  UI Child\n')

    await page.getByRole('button', { name: 'Copy plain text' }).click()
    await expect(dialog.getByRole('status')).toHaveText('Copied plain text')
    const copiedPlain = await page.evaluate(async () => {
      try {
        return await navigator.clipboard.readText()
      } catch {
        return ''
      }
    })
    expect(copiedPlain).toBe('UI Root\n  UI Child\n')

    await page.getByRole('button', { name: 'Copy OPML' }).click()
    await expect(dialog.getByRole('status')).toHaveText('Copied OPML')
    const copiedOpml = await page.evaluate(async () => {
      try {
        return await navigator.clipboard.readText()
      } catch {
        return ''
      }
    })
    expect(copiedOpml).toContain('<opml')
  })

  test('imports pasted plain text and an OPML file into a clean workspace', async ({ outlinerPage: page, seedTree, request }) => {
    const seeded = await seedTree([{ key: 'root', text: 'Imported root & <x>', children: [{ key: 'child', text: 'Imported child' }] }])
    const workspace = await (await request.get(`${API}/api/workspace`)).json()
    const rootNodeId = workspace.placements.find((placement: { id: string }) => placement.id === seeded.root).nodeId
    const rootPlacementId = seeded.root

    const editText = await request.post(`${API}/api/commands`, {
      data: {
        op: 'editText',
        nodeId: rootNodeId,
        text: { text: 'Imported root & <x>', marks: [{ kind: 'bold', start: 0, end: 8 }] },
      },
    })
    expect(editText.ok()).toBeTruthy()
    const editNote = await request.post(`${API}/api/commands`, {
      data: { op: 'editNote', nodeId: rootNodeId, note: { text: 'Line 1\nLine 2', marks: [] } },
    })
    expect(editNote.ok()).toBeTruthy()
    const complete = await request.post(`${API}/api/commands`, { data: { op: 'toggleCompleted', nodeId: rootNodeId } })
    expect(complete.ok()).toBeTruthy()
    const board = await request.post(`${API}/api/commands`, { data: { op: 'setLayoutMode', nodeId: rootNodeId, layoutMode: 'board' } })
    expect(board.ok()).toBeTruthy()
    const collapse = await request.post(`${API}/api/commands`, { data: { op: 'setCollapsed', placementId: rootPlacementId, value: true } })
    expect(collapse.ok()).toBeTruthy()
    const opml = await (await request.get(`${API}/api/export/opml`)).text()

    await request.post(`${API}/api/test/reset`)
    await page.reload()
    await page.getByTestId('outliner-root').waitFor({ state: 'visible' })

    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-interchange').click()
    const dialog = page.getByRole('dialog', { name: 'Import and export' })
    await page.getByLabel('Import file').setInputFiles({
      name: 'workspace.opml',
      mimeType: 'text/x-opml',
      buffer: Buffer.from(opml),
    })
    await expect(page.getByLabel('Import content')).toHaveValue(opml)
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(dialog).toBeHidden()

    const importedRow = page.locator('[data-testid="node-row"]', { hasText: 'Imported root & <x>' })
    await expect(importedRow).toBeVisible()
    await expect(importedRow).toHaveClass(/done/)
    await expect(importedRow).toHaveAttribute('data-collapsed', 'true')
    await expect(importedRow.getByTestId('node-note')).toHaveValue('Line 1\nLine 2')
    await expect(importedRow.locator('.rich-preview b')).toHaveText('Imported')
    await importedRow.getByTestId('node-bullet').click()
    await expect(page.locator('.outline')).toHaveClass(/board/)
    await expect(page.getByRole('button', { name: 'List', exact: true })).toBeVisible()

    await request.post(`${API}/api/test/reset`)
    await page.goto('/')
    await page.getByTestId('outliner-root').waitFor({ state: 'visible' })
    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-interchange').click()
    const plainDialog = page.getByRole('dialog', { name: 'Import and export' })
    await page.getByLabel('Import format').selectOption('plain')
    await page.getByLabel('Import content').fill('Pasted root\n  Pasted child\n    Pasted grandchild')
    await plainDialog.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(plainDialog).toBeHidden()
    const rows = page.locator('[data-testid="node-row"]')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('Pasted root')
    await expect(rows.nth(0)).toHaveAttribute('data-depth', '0')
    await expect(rows.nth(1)).toContainText('Pasted child')
    await expect(rows.nth(1)).toHaveAttribute('data-depth', '1')
    await expect(rows.nth(2)).toContainText('Pasted grandchild')
    await expect(rows.nth(2)).toHaveAttribute('data-depth', '2')
  })
})
