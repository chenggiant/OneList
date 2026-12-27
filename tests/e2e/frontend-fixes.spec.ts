import { test, expect, type Page } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'
import { expectCaretAt } from './helpers/assertions'

const API = process.env.E2E_API_URL ?? 'http://127.0.0.1:8000'
const modifier = 'ControlOrMeta'

async function handleBox(page: Page, placementId: string) {
  const handle = nodeRow(page, placementId).getByTestId('drag-handle')
  await handle.scrollIntoViewIfNeeded()
  const box = await handle.boundingBox()
  expect(box).not.toBeNull()
  return box!
}

async function selectText(page: Page, placementId: string, start: number, end: number) {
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

async function createMirrorAtHome(page: Page, placementId: string, nodeId: string) {
  await nodeRow(page, placementId).getByTestId('mirror-menu-button').click()
  await page.getByRole('button', { name: 'Create mirror', exact: true }).click()
  await page.getByTestId('mirror-picker').locator('[data-testid="mirror-destination"][data-placement-id="home"]').click()
  await expect.poll(async () => page.locator(`[data-testid="node-row"][data-node-id="${nodeId}"]`).count()).toBe(2)
}

test.describe('frontend review fixes', () => {
  test('cross-parent drag before first child and first card resolves a move', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'alpha', text: 'Alpha', children: [{ key: 'child', text: 'Child' }] },
      { key: 'beta', text: 'Beta' },
    ])
    await setCaret(page, ids.beta, 1)
    const start = await handleBox(page, ids.beta)
    const child = await nodeRow(page, ids.child).boundingBox()
    expect(child).not.toBeNull()
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(child!.x + child!.width / 2, child!.y + child!.height * 0.1, { steps: 6 })
    await expect(nodeRow(page, ids.child)).toHaveAttribute('data-drop', 'before')
    await page.mouse.up()
    await expect.poll(async () => (await getVisibleTree(page)).map(row => [row.placementId, row.depth, row.text])).toEqual([
      [ids.alpha, 0, 'Alpha'],
      [ids.beta, 1, 'Beta'],
      [ids.child, 1, 'Child'],
    ])
    await expectCaretAt(page, { placementId: ids.beta, offset: 1 })

    const boardIds = await seedTree([{
      key: 'board', text: 'Board', children: [
        { key: 'col1', text: 'Col 1', children: [{ key: 'cardA', text: 'Card A' }] },
        { key: 'col2', text: 'Col 2', children: [{ key: 'cardB', text: 'Card B' }] },
      ],
    }])
    await nodeRow(page, boardIds.board).getByTestId('node-bullet').click()
    await page.getByRole('button', { name: 'Board', exact: true }).click()
    await expect(page.locator('.outline')).toHaveClass(/board/)
    const cardStart = await handleBox(page, boardIds.cardB)
    const targetCard = page.locator(`.board-card[data-board-placement-id="${boardIds.cardA}"]`)
    const cardBox = await targetCard.boundingBox()
    expect(cardBox).not.toBeNull()
    await page.mouse.move(cardStart.x + cardStart.width / 2, cardStart.y + cardStart.height / 2)
    await page.mouse.down()
    await page.mouse.move(cardBox!.x + cardBox!.width / 2, cardBox!.y + cardBox!.height * 0.2, { steps: 6 })
    await expect(targetCard).toHaveAttribute('data-drop', 'before')
    await page.mouse.up()
    await expect.poll(async () => page.locator('.board-card').evaluateAll(cards => cards.map(card => card.getAttribute('data-board-placement-id')))).toEqual([
      boardIds.cardB,
      boardIds.cardA,
    ])
  })

  test('undo restores focus for structural split and delete', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'source', text: 'Hello World' }, { key: 'empty', text: '' }])
    await setCaret(page, ids.source, 5)
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await getVisibleTree(page)).map(row => row.text)).toEqual(['Hello', ' World', ''])
    const splitRows = await getVisibleTree(page)
    await expectCaretAt(page, { placementId: splitRows[1].placementId, offset: 0, text: ' World' })
    await page.keyboard.press(modifier + '+z')
    await expect.poll(async () => (await getVisibleTree(page)).map(row => [row.placementId, row.text])).toEqual([
      [ids.source, 'Hello World'],
      [ids.empty, ''],
    ])
    await expectCaretAt(page, { placementId: ids.source, offset: 5, text: 'Hello World' })

    await setCaret(page, ids.empty, 0)
    await page.keyboard.press('Backspace')
    await expect(nodeRow(page, ids.empty)).toHaveCount(0)
    await expectCaretAt(page, { placementId: ids.source, offset: 'Hello World'.length })
    await page.keyboard.press(modifier + '+z')
    await expect(nodeRow(page, ids.empty)).toBeVisible()
    await expectCaretAt(page, { placementId: ids.empty, offset: 0, text: '' })
  })

  test('split rolls back on 500 and survives an in-flight save without dropping focus', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([{ key: 'source', text: 'Hello' }])
    const sawSplitFailure = Promise.withResolvers<void>()
    const releaseSplitFailure = Promise.withResolvers<void>()
    let delayedFailure = false
    await page.route('**/api/commands', async route => {
      const body = route.request().postDataJSON() as { op?: string }
      if (body.op === 'splitPlacement' && !delayedFailure) {
        delayedFailure = true
        sawSplitFailure.resolve()
        await releaseSplitFailure.promise
        await route.fulfill({ status: 500, contentType: 'text/plain', body: 'Split failed' })
        return
      }
      await route.continue()
    })
    try {
      await setCaret(page, ids.source, 2)
      await page.keyboard.press('Enter')
      await expect.poll(async () => (await getVisibleTree(page)).map(row => row.text)).toEqual(['He', 'llo'])
      const optimisticRows = await getVisibleTree(page)
      await expectCaretAt(page, { placementId: optimisticRows[1].placementId, offset: 0, text: 'llo' })
      await sawSplitFailure.promise
      releaseSplitFailure.resolve()
      await expect(page.getByRole('alert')).toHaveText('Split failed')
      await expect.poll(async () => (await getVisibleTree(page)).map(row => [row.placementId, row.text])).toEqual([
        [ids.source, 'Hello'],
      ])
      await expectCaretAt(page, { placementId: ids.source, offset: 2, text: 'Hello' })
    } finally {
      releaseSplitFailure.resolve()
      await page.unroute('**/api/commands')
    }
    await reloadAndWait()
    await expect.poll(async () => (await getVisibleTree(page)).map(row => row.text)).toEqual(['Hello'])

    const switched = await seedTree([{ key: 'source', text: 'Start' }])
    const sawSave = Promise.withResolvers<void>()
    const releaseSave = Promise.withResolvers<void>()
    const sawSplitSuccess = Promise.withResolvers<void>()
    const releaseSplitSuccess = Promise.withResolvers<void>()
    let delayedSave = false
    let delayedSplit = false
    await page.route('**/api/commands', async route => {
      const body = route.request().postDataJSON() as { op?: string }
      if (body.op === 'editText' && !delayedSave) {
        delayedSave = true
        sawSave.resolve()
        await releaseSave.promise
      } else if (body.op === 'splitPlacement' && !delayedSplit) {
        delayedSplit = true
        sawSplitSuccess.resolve()
        await releaseSplitSuccess.promise
      }
      await route.continue()
    })
    try {
      await setCaret(page, switched.source, 'end')
      await page.keyboard.type(' more')
      await sawSave.promise
      await page.keyboard.press('Enter')
      await expect.poll(async () => (await getVisibleTree(page)).map(row => row.text)).toEqual(['Start more', ''])
      let rows = await getVisibleTree(page)
      await expectCaretAt(page, { placementId: rows[1].placementId, offset: 0, text: '' })
      releaseSave.resolve()
      await sawSplitSuccess.promise
      expect((await getVisibleTree(page)).map(row => row.text)).toEqual(['Start more', ''])
      rows = await getVisibleTree(page)
      await expectCaretAt(page, { placementId: rows[1].placementId, offset: 0, text: '' })
      releaseSplitSuccess.resolve()
      await expect.poll(async () => (await getVisibleTree(page)).map(row => row.text)).toEqual(['Start more', ''])
      await expectCaretAt(page, { placementId: rows[1].placementId, offset: 0, text: '' })
    } finally {
      releaseSave.resolve()
      releaseSplitSuccess.resolve()
      await page.unroute('**/api/commands')
    }
    await reloadAndWait()
    await expect.poll(async () => (await getVisibleTree(page)).map(row => row.text)).toEqual(['Start more', ''])
  })

  test('editing a search hit keeps the row mounted and focused until blur', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'hit', text: 'Needle' }, { key: 'other', text: 'Other' }])
    const search = page.getByTestId('search-input')
    await search.fill('Needle')
    await expect(nodeRow(page, ids.hit)).toBeVisible()
    await expect(nodeRow(page, ids.other)).toHaveCount(0)
    await setCaret(page, ids.hit, 'end')
    const content = nodeContent(page, ids.hit)
    for (const expected of ['Needl', 'Need', 'Nee', 'Ne', 'N']) {
      await page.keyboard.press('Backspace')
      await expect(content).toHaveText(expected)
      await expect(nodeRow(page, ids.hit)).toBeVisible()
      await expect(content).toBeFocused()
    }
    await search.focus()
    await expect(nodeRow(page, ids.hit)).toHaveCount(0)
  })

  test('focus falls to the next visible row when completion filtering hides the active row', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'one', text: 'One' }, { key: 'two', text: 'Two' }])
    await page.getByTestId('completed-visibility-toggle').click()
    await expect(page.getByTestId('completed-visibility-toggle')).toHaveAttribute('aria-pressed', 'false')
    await setCaret(page, ids.one, 'end')
    await page.keyboard.press(modifier + '+Enter')
    await expect(nodeRow(page, ids.one)).toHaveCount(0)
    await expectCaretAt(page, { placementId: ids.two })
  })

  test('explicit internal link and backlink navigation clears filters and reveals completed targets', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([{ key: 'source', text: 'Source' }, { key: 'target', text: 'Target' }])
    await nodeContent(page, ids.source).fill('Source [[Target]]')
    await expect(page.locator('.rich-preview .internal-link')).toHaveText('Target')
    await setCaret(page, ids.target, 'end')
    await page.keyboard.press(modifier + '+Enter')
    await expect(nodeRow(page, ids.target)).toHaveClass(/done/)
    await page.getByTestId('completed-visibility-toggle').click()
    await expect(nodeRow(page, ids.target)).toHaveCount(0)
    const search = page.getByTestId('search-input')
    await search.fill('Source')
    await expect(nodeRow(page, ids.source)).toBeVisible()
    await expect(nodeRow(page, ids.target)).toHaveCount(0)
    await nodeRow(page, ids.source).locator('.rich-preview .internal-link').click()
    await expect(search).toHaveValue('')
    await expect(page.getByTestId('completed-visibility-toggle')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.target)

    await reloadAndWait()
    await expect(page.getByTestId('backlinks')).toContainText('Source')
    await page.getByTestId('search-input').fill('does-not-match')
    await expect(nodeRow(page, ids.source)).toHaveCount(0)
    await page.getByTestId('backlink-item').click()
    await expect(page.getByTestId('search-input')).toHaveValue('')
    await expectCaretAt(page, { placementId: ids.source, offset: 'Source [[Target]]'.length })
  })

  test('switching rows blurs away the source picker and tag suggestions', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'source', text: '' },
      { key: 'other', text: 'Other' },
      { key: 'target', text: 'Target' },
      { key: 'tagged', text: 'Tagged #project' },
    ])
    await setCaret(page, ids.source, 0)
    await page.keyboard.type('[[')
    await expect(page.getByTestId('internal-link-picker')).toBeVisible()
    const otherContent = nodeContent(page, ids.other)
    const otherBox = await otherContent.boundingBox()
    await otherContent.click({ position: { x: Math.max(10, (otherBox?.width ?? 600) - 20), y: Math.max(6, (otherBox?.height ?? 24) / 2) } })
    await expect(page.getByTestId('internal-link-picker')).toHaveCount(0)

    await nodeContent(page, ids.other).fill('')
    await page.keyboard.type('#pr')
    await expect(page.getByTestId('editor-suggestion')).toHaveText(['#project'])
    await nodeContent(page, ids.target).click()
    await expect(page.getByTestId('editor-suggestions')).toHaveCount(0)
  })

  test('global undo shortcuts stay native in text controls and still work outside editors', async ({ outlinerPage: page, seedTree, request }) => {
    const ids = await seedTree([{ key: 'source', text: 'Start' }])
    const nodeId = await nodeRow(page, ids.source).getAttribute('data-node-id')
    await nodeContent(page, ids.source).fill('Changed')
    await expect.poll(async () => {
      const workspace = await (await request.get(`${API}/api/workspace`)).json() as { nodes: Array<{ id: string; text: { text: string } }> }
      return workspace.nodes.find(node => node.id === nodeId)?.text.text
    }).toBe('Changed')
    const historyCalls: string[] = []
    page.on('request', requestEvent => {
      if (requestEvent.method() === 'POST' && requestEvent.url().includes('/api/history/')) historyCalls.push(requestEvent.url())
    })

    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-interchange').click()
    const dialog = page.getByTestId('interchange-dialog')
    await expect(dialog).toBeVisible()
    const area = dialog.getByTestId('interchange-content')
    await area.fill('draft content')
    await area.press(modifier + '+z')
    expect(historyCalls).toHaveLength(0)
    await expect(nodeContent(page, ids.source)).toHaveText('Changed')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)

    await selectText(page, ids.source, 0, 7)
    await page.getByRole('button', { name: 'Link', exact: true }).click()
    const urlInput = page.getByTestId('link-url-input')
    await urlInput.fill('https://example.com')
    await urlInput.press(modifier + '+z')
    expect(historyCalls).toHaveLength(0)
    await expect(nodeContent(page, ids.source)).toHaveText('Changed')
    await urlInput.press('Escape')
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    })
    await page.keyboard.press(modifier + '+z')
    await expect(nodeContent(page, ids.source)).toHaveText('Start')
    expect(historyCalls).toHaveLength(1)
  })

  test('search autocomplete completes the token at the caret and preserves the suffix and caret', async ({ outlinerPage: page, seedTree }) => {
    await seedTree([
      { key: 'alpha', text: 'Alpha #project #plan @alice' },
      { key: 'beta', text: 'Beta #plan' },
    ])
    const search = page.getByTestId('search-input')
    await search.fill('#pr Alpha')
    await search.evaluate(element => {
      const input = element as HTMLInputElement
      input.focus()
      input.setSelectionRange(3, 3)
      input.dispatchEvent(new Event('select', { bubbles: true }))
    })
    await expect(page.getByTestId('search-suggestion')).toHaveText(['#project'])
    await page.getByTestId('search-suggestion').click()
    await expect(search).toHaveValue('#project Alpha')
    await expect.poll(async () => search.evaluate(element => {
      const input = element as HTMLInputElement
      return { start: input.selectionStart, end: input.selectionEnd }
    })).toEqual({ start: 8, end: 8 })
    await expect(page.getByTestId('search-suggestions')).toHaveCount(0)
  })

  test('drag rejects logical descendants reached through mirrored edges', async ({ outlinerPage: page, seedTree, request }) => {
    const ids = await seedTree([
      { key: 'source', text: 'Source', children: [{ key: 'child', text: 'Child' }] },
      { key: 'other', text: 'Other' },
    ])
    const sourceNodeId = await nodeRow(page, ids.source).getAttribute('data-node-id')
    await createMirrorAtHome(page, ids.source, sourceNodeId!)
    const workspace = await (await request.get(`${API}/api/workspace`)).json() as {
      placements: Array<{ id: string; nodeId: string | null }>
    }
    const mirror = workspace.placements.find(placement => placement.nodeId === sourceNodeId && placement.id !== ids.source)
    expect(mirror).toBeTruthy()
    const moves: unknown[] = []
    page.on('request', requestEvent => {
      if (requestEvent.method() === 'POST' && requestEvent.url().endsWith('/api/commands')) {
        const body = requestEvent.postDataJSON() as { op?: string }
        if (body.op === 'movePlacement') moves.push(body)
      }
    })
    const before = await getVisibleTree(page)
    const start = await handleBox(page, mirror!.id)
    const target = await nodeRow(page, ids.child).boundingBox()
    expect(target).not.toBeNull()
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(target!.x + target!.width / 2, target!.y + target!.height * 0.5, { steps: 6 })
    await expect(nodeRow(page, ids.child)).not.toHaveAttribute('data-drop', 'inside')
    await page.mouse.up()
    await page.waitForTimeout(150)
    expect(moves).toHaveLength(0)
    expect(await getVisibleTree(page)).toEqual(before)
  })

  test('mirror picker and delete-all dialog trap focus, close with Escape, and restore focus', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'source', text: 'Source' }, { key: 'destination', text: 'Destination' }])
    const trigger = nodeRow(page, ids.source).getByTestId('mirror-menu-button')
    await trigger.click()
    await page.getByRole('button', { name: 'Create mirror', exact: true }).click()
    const picker = page.getByTestId('mirror-picker')
    await expect(picker).toBeVisible()
    await expect.poll(async () => picker.evaluate(element => element.contains(document.activeElement))).toBe(true)
    for (let index = 0; index < 5; index++) {
      await page.keyboard.press('Tab')
      expect(await picker.evaluate(element => element.contains(document.activeElement))).toBe(true)
    }
    await page.keyboard.press('Shift+Tab')
    expect(await picker.evaluate(element => element.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)
    await expect(trigger).toBeFocused()

    await trigger.click()
    await page.getByRole('button', { name: 'Delete all mirrors', exact: true }).click()
    const dialog = page.getByTestId('delete-mirrors-dialog')
    await expect(dialog).toBeVisible()
    await expect.poll(async () => dialog.evaluate(element => element.contains(document.activeElement))).toBe(true)
    for (let index = 0; index < 5; index++) {
      await page.keyboard.press('Tab')
      expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toBeFocused()
  })

  test('interchange dialog takes focus and Escape returns focus to its trigger', async ({ outlinerPage: page, seedTree }) => {
    await seedTree([{ key: 'source', text: 'Source' }])
    const toggle = page.getByTestId('more-menu-button')
    await toggle.click()
    await page.getByTestId('more-menu-interchange').click()
    const dialog = page.getByTestId('interchange-dialog')
    await expect(dialog).toBeVisible()
    await expect.poll(async () => dialog.evaluate(element => element.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(toggle).toBeFocused()
  })

  test('editing inside a completed internal reference does not open a picker or leave stray brackets', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'source', text: 'Source' }, { key: 'target', text: 'Target' }])
    await nodeContent(page, ids.source).fill('See [[Target]]')
    await expect(page.locator('.rich-preview .internal-link')).toHaveText('Target')
    await setCaret(page, ids.source, 'See [[Tar'.length)
    await page.keyboard.type('X')
    await expect(page.getByTestId('internal-link-picker')).toHaveCount(0)
    await expect(nodeContent(page, ids.source)).toHaveText('See [[TarXget]]')
    await page.keyboard.press('Backspace')
    await expect(page.getByTestId('internal-link-picker')).toHaveCount(0)
    await expect(nodeContent(page, ids.source)).toHaveText('See [[Target]]')
  })
})
