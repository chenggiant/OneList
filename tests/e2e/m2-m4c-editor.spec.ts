import { test, expect } from './fixtures/outliner.fixture'
import { getFocusState, nodeContent, nodeRow, setCaret } from './helpers/caret'
import { expectCaretAt } from './helpers/assertions'

const API = process.env.E2E_API_URL ?? 'http://127.0.0.1:8000'
const modifier = 'ControlOrMeta'

async function selectText(page: import('@playwright/test').Page, placementId: string, start: number, end: number) {
  await nodeContent(page, placementId).evaluate((element, [from, to]) => {
    const target = element as HTMLElement
    target.focus()
    const textNode = target.firstChild
    if (!textNode) return
    const range = document.createRange()
    range.setStart(textNode, from)
    range.setEnd(textNode, to)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }, [start, end])
}

test('note mode supports multiline typing, Escape exits to main text, and reload persists', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
  const ids = await seedTree([{ key: 'note', text: 'Note Node' }, { key: 'other', text: 'Other' }])
  await setCaret(page, ids.note, 'end')
  await page.keyboard.press('Shift+Enter')
  const note = page.getByTestId('node-note')
  await expect(note).toBeVisible()
  await expect(note).toBeFocused()
  await page.keyboard.type('Line 1')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Line 2')
  await expect(note).toHaveValue('Line 1\nLine 2')
  await page.keyboard.press('Escape')
  await expectCaretAt(page, { placementId: ids.note, offset: 'Note Node'.length })
  await expect(note).toHaveValue('Line 1\nLine 2')
  await reloadAndWait()
  await expect(page.getByTestId('node-note')).toHaveValue('Line 1\nLine 2')
})

test('selection toolbar toggles overlapping marks, keeps text once, and applies only safe links', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
  const ids = await seedTree([{ key: 'node', text: 'Alpha Beta Gamma' }])
  const content = nodeContent(page, ids.node)

  await selectText(page, ids.node, 0, 5)
  await expect(page.getByTestId('selection-toolbar')).toBeVisible()
  await page.getByRole('button', { name: 'Bold', exact: true }).click()
  await expect(page.locator('.rich-preview b')).toHaveText('Alpha')
  let focus = await getFocusState(page)
  expect(focus.selection.startOffset).toBe(0)
  expect(focus.selection.endOffset).toBe(5)

  await selectText(page, ids.node, 1, 4)
  await page.getByRole('button', { name: 'Italic', exact: true }).click()
  await expect(page.locator('.rich-preview b')).toHaveText('Alpha')
  await expect(page.locator('.rich-preview i')).toHaveText('lph')
  await expect(page.locator('.rich-preview')).toHaveText('Alpha Beta Gamma')
  await expect(content).toHaveText('Alpha Beta Gamma')

  await selectText(page, ids.node, 0, 5)
  await page.keyboard.press(modifier + '+b')
  await expect(page.locator('.rich-preview b')).toHaveCount(0)
  await expect(page.locator('.rich-preview i')).toHaveText('lph')
  await selectText(page, ids.node, 0, 5)
  await page.keyboard.press(modifier + '+b')
  await expect(page.locator('.rich-preview b')).toHaveText('Alpha')

  await selectText(page, ids.node, 6, 10)
  await page.getByRole('button', { name: 'Link', exact: true }).click()
  const urlInput = page.getByTestId('link-url-input')
  await urlInput.fill('javascript:alert(1)')
  await urlInput.press('Enter')
  await expect(page.locator('.rich-preview .external-link')).toHaveCount(0)
  await expect(page.getByTestId('selection-toolbar').getByRole('alert')).toBeVisible()
  await urlInput.fill('https://example.com')
  await urlInput.press('Enter')
  const link = page.locator('.rich-preview .external-link')
  await expect(link).toHaveText('Beta')
  await expect(link).toHaveAttribute('href', 'https://example.com')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  await reloadAndWait()
  await expect(page.locator('.rich-preview .external-link')).toHaveAttribute('href', 'https://example.com')
})

test('double bracket picker creates a clean internal link, preview stays visible and zooms, and backlinks return to source', async ({ outlinerPage: page, seedTree, request, reloadAndWait }) => {
  const ids = await seedTree([{ key: 'source', text: 'Source' }, { key: 'target', text: 'Target' }])
  const targetNodeId = await nodeRow(page, ids.target).getAttribute('data-node-id')
  const sourceNodeId = await nodeRow(page, ids.source).getAttribute('data-node-id')
  await setCaret(page, ids.source, 'end')
  await page.keyboard.type(' [[')
  await expect(nodeContent(page, ids.source)).toHaveText('Source [[]]')
  await expect(page.getByTestId('internal-link-picker')).toBeVisible()
  await page.keyboard.type('Tar')
  await expect(page.getByTestId('internal-link-option')).toHaveText(['Target'])
  await page.keyboard.press('Enter')
  await expect(nodeContent(page, ids.source)).toHaveText('Source Target ')
  await expect(page.getByTestId('internal-link-picker')).toHaveCount(0)

  const expectedMark = { kind: 'reference', target: targetNodeId, start: 7, end: 13 }
  await expect.poll(async () => {
    const workspace = await (await request.get(`${API}/api/workspace`)).json()
    return workspace.nodes.find((node: { id: string }) => node.id === sourceNodeId)?.text.marks
  }).toContainEqual(expectedMark)

  const previewLink = page.locator('.rich-preview .internal-link')
  await expect(previewLink).toHaveText('Target')
  await expect(nodeRow(page, ids.source).locator('.editor')).not.toHaveClass(/has-reference/)
  await previewLink.click()
  await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.target)
  await reloadAndWait()
  await expect(page.getByTestId('backlinks')).toContainText('Source')
  await page.getByTestId('backlink-item').click()
  await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', 'home')
  await expectCaretAt(page, { placementId: ids.source, offset: 'Source Target '.length })
})

test('picker and rich preview work inside the Board wrapper', async ({ outlinerPage: page, seedTree }) => {
  const ids = await seedTree([{
    key: 'parent',
    text: 'Parent',
    children: [{ key: 'child', text: 'Child' }, { key: 'target', text: 'Target' }],
  }])
  await nodeRow(page, ids.parent).getByTestId('node-bullet').click()
  await page.getByRole('button', { name: 'Board', exact: true }).click()
  await expect(page.locator('.outline')).toHaveClass(/board/)
  await setCaret(page, ids.child, 'end')
  await page.keyboard.type(' [[Tar')
  await expect(page.getByTestId('internal-link-picker')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(nodeContent(page, ids.child)).toHaveText('Child Target ')
  await expect(page.locator('.rich-preview .internal-link')).toHaveText('Target')
  const margin = await page.locator('.rich-preview').evaluate(element => getComputedStyle(element).marginLeft)
  expect(margin).toBe('0px')
})

test('rapid typing keeps the latest text and caret while a save is in flight', async ({ outlinerPage: page, seedTree, request, reloadAndWait }) => {
  const ids = await seedTree([{ key: 'fast', text: 'Start' }])
  const nodeId = await nodeRow(page, ids.fast).getAttribute('data-node-id')
  let delayed = false
  await page.route('**/api/commands', async route => {
    if (!delayed) {
      delayed = true
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    await route.continue()
  })
  await setCaret(page, ids.fast, 'end')
  await page.keyboard.type(' typing fast')
  await expect(nodeContent(page, ids.fast)).toHaveText('Start typing fast')
  await expectCaretAt(page, { placementId: ids.fast, offset: 'Start typing fast'.length })
  await expect.poll(async () => {
    const workspace = await (await request.get(`${API}/api/workspace`)).json()
    return workspace.nodes.find((node: { id: string }) => node.id === nodeId)?.text.text
  }).toBe('Start typing fast')
  await reloadAndWait()
  await expect(nodeContent(page, ids.fast)).toHaveText('Start typing fast')
})

test('typing requests share one contiguous typingGroup with beforeCursor and break at boundaries', async ({ outlinerPage: page, seedTree }) => {
  const commands: Array<Record<string, unknown>> = []
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/api/commands')) {
      try { commands.push(request.postDataJSON() as Record<string, unknown>) } catch { /* Ignore malformed capture. */ }
    }
  })
  const ids = await seedTree([{ key: 'typed', text: '' }])
  await nodeContent(page, ids.typed).focus()
  await page.keyboard.type('abc', { delay: 80 })
  await expect.poll(() => commands.filter(command => command.op === 'editText' && command.typingGroup).length).toBeGreaterThanOrEqual(3)
  const textEdits = commands.filter(command => command.op === 'editText' && command.typingGroup)
  const groups = new Set(textEdits.map(command => command.typingGroup))
  expect(groups.size).toBe(1)
  expect(textEdits.every(command => command.beforeCursor && typeof command.beforeCursor === 'object')).toBeTruthy()

  await page.keyboard.press('Shift+Enter')
  const note = page.getByTestId('node-note')
  await expect(note).toBeFocused()
  await note.pressSequentially('xy', { delay: 80 })
  await expect.poll(() => commands.filter(command => command.op === 'editNote' && command.typingGroup).length).toBeGreaterThanOrEqual(2)
  const noteEdits = commands.filter(command => command.op === 'editNote' && command.typingGroup)
  expect(new Set(noteEdits.map(command => command.typingGroup)).size).toBe(1)
  expect(noteEdits[0].typingGroup).not.toBe(textEdits[0].typingGroup)
  expect(noteEdits.every(command => command.beforeCursor && typeof command.beforeCursor === 'object')).toBeTruthy()

  await selectText(page, ids.typed, 0, 2)
  await page.keyboard.press(modifier + '+b')
  await expect.poll(() => commands.filter(command => command.op === 'editText').length).toBeGreaterThan(textEdits.length)
  const formatEdit = commands.filter(command => command.op === 'editText').at(-1)
  expect(formatEdit?.typingGroup).toBeUndefined()
})
