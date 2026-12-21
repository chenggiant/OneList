import { test, expect } from './fixtures/outliner.fixture'
import { M1_KEYBOARD_TREE } from './fixtures/trees'
import { nodeContent, nodeRow, setCaret } from './helpers/caret'
import { expectCaretAt } from './helpers/assertions'

async function selectRange(page: import('@playwright/test').Page, placementId: string, start: number, end: number) {
  await nodeRow(page, placementId).locator('[data-testid="node-content"]').evaluate((element, [start, end]) => {
    const target = element as HTMLElement
    target.focus()
    const textNode = target.firstChild
    if (!textNode) return
    const range = document.createRange()
    range.setStart(textNode, start)
    range.setEnd(textNode, end)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }, [start, end])
}

test.describe('M2 Notes, completion and inline marks', () => {
  test('Shift+Enter opens a note, edits persist after reload, and completion toggles with Cmd/Ctrl+Enter', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE)
    await setCaret(page, ids.leafAlpha, 'end')
    await page.keyboard.press('Shift+Enter')
    const note = page.getByTestId('node-note')
    await expect(note).toBeVisible()
    await note.fill('Line 1 of note')
    await expect(note).toHaveValue('Line 1 of note')
    await reloadAndWait()
    await expect(page.getByTestId('node-note')).toHaveValue('Line 1 of note')

    const row = nodeRow(page, ids.leafAlpha)
    await nodeContent(page, ids.leafAlpha).focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
    await expect(row).toHaveClass(/done/)
    await reloadAndWait()
    await expect(nodeRow(page, ids.leafAlpha)).toHaveClass(/done/)
  })

  test('Selection formatting persists a bold mark, and undo removes it while preserving text', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE)
    await selectRange(page, ids.leafAlpha, 0, 5)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+b' : 'Control+b')
    await expect(page.locator('.rich-preview b')).toHaveText('Alpha')
    await reloadAndWait()
    await expect(page.locator('.rich-preview b')).toHaveText('Alpha')

    await nodeContent(page, ids.leafAlpha).focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    await expect(page.locator('.rich-preview b')).toHaveCount(0)
    await expect(nodeContent(page, ids.leafAlpha)).toHaveText('Alpha Beta')
    await expectCaretAt(page, { placementId: ids.leafAlpha })
  })
})
