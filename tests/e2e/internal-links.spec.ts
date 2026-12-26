import { test, expect } from './fixtures/outliner.fixture'
import { nodeContent, nodeRow, setCaret } from './helpers/caret'
import { expectCaretAt } from './helpers/assertions'

const API = process.env.E2E_API_URL ?? 'http://127.0.0.1:8000'
const modifier = 'ControlOrMeta'

test.describe('Workflowy-style internal links', () => {
  test('auto-closes [[]], cancels cleanly on Backspace, highlights matches, and shows breadcrumbs', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'source', text: 'See ' },
      {
        key: 'folder',
        text: 'Projects',
        children: [{ key: 'target', text: 'Alpha Roadmap' }],
      },
    ])

    await setCaret(page, ids.source, 'end')
    await page.keyboard.type('[[')
    await expect(nodeContent(page, ids.source)).toHaveText('See [[]]')
    await expectCaretAt(page, { placementId: ids.source, offset: 'See [['.length })
    await expect(page.getByTestId('internal-link-picker')).toBeVisible()
    await expect(page.getByTestId('internal-link-picker')).toContainText('LINK TO')

    // Backspace inside empty [[]] cancels cleanly
    await page.keyboard.press('Backspace')
    await expect(nodeContent(page, ids.source)).toHaveText('See [')
    await expect(page.getByTestId('internal-link-picker')).toHaveCount(0)

    // Re-open and verify bold+underlined match highlight and breadcrumbs
    await page.keyboard.type('[Road')
    await expect(nodeContent(page, ids.source)).toHaveText('See [[Road]]')
    const option = page.getByTestId('internal-link-option').first()
    await expect(option.locator('b.picker-match u')).toHaveText('Road')
    await expect(option.locator('.picker-option-crumbs')).toContainText('Projects')
  })

  test('clean internal link stays visible while focused, supports char-by-char editing, and zooms on click', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'source', text: 'Ref ' },
      { key: 'target', text: 'Spec Doc' },
    ])

    await setCaret(page, ids.source, 'end')
    await page.keyboard.type('[[Spec')
    await page.keyboard.press('Enter')
    await expect(nodeContent(page, ids.source)).toHaveText('Ref Spec Doc ')

    const editor = nodeRow(page, ids.source).locator('.editor')
    const preview = editor.locator('.rich-preview')
    const link = preview.locator('a.internal-link')
    await expect(editor).not.toHaveClass(/has-reference/)
    await expect(preview).toHaveCSS('opacity', '1')
    await expect(link).toHaveText('Spec Doc')

    // Step left past trailing space and delete one char inside the link
    await expectCaretAt(page, { placementId: ids.source, offset: 'Ref Spec Doc '.length })
    await page.keyboard.press('ArrowLeft')
    await expectCaretAt(page, { placementId: ids.source, offset: 'Ref Spec Doc'.length })
    await page.keyboard.press('Backspace')
    await expect(nodeContent(page, ids.source)).toHaveText('Ref Spec Do ')
    await expect(link).toHaveText('Spec Do')

    // Clicking the link while focused zooms directly to target
    await link.click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.target)
  })

  test('New "<query>" in default parent creates target node, links it, adds backlink, and Undo reverts both', async ({ outlinerPage: page, seedTree, request }) => {
    const ids = await seedTree([{ key: 'source', text: 'Idea ' }])

    await setCaret(page, ids.source, 'end')
    await page.keyboard.type('[[Brand New')
    const createRow = page.getByTestId('internal-link-create')
    await expect(createRow).toContainText('New “Brand New” in: Home')
    await createRow.click()

    await expect(nodeContent(page, ids.source)).toHaveText('Idea Brand New ')
    await expect(nodeRow(page, ids.source).locator('a.internal-link')).toHaveText('Brand New')

    const createdRow = page.locator('[data-testid="node-row"]').filter({
      has: page.locator('[data-testid="node-content"]', { hasText: /^Brand New$/ }),
    })
    await expect(createdRow).toHaveCount(1)
    const createdNodeId = await createdRow.getAttribute('data-node-id')

    await expect.poll(async () => {
      const links = await (await request.get(`${API}/api/nodes/${createdNodeId}/backlinks`)).json()
      return links.length
    }).toBe(1)

    // Undo reverts both the link edit and the newly created node atomically
    await page.getByTestId('node-content').first().blur()
    await page.keyboard.press(modifier + '+z')
    await expect(createdRow).toHaveCount(0)
    await expect(nodeContent(page, ids.source)).toHaveText('Idea [[Brand New]]')
  })

  test('New "<query>" in… opens destination modal and creates target under chosen parent', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'source', text: 'See ' },
      { key: 'bucket', text: 'Inbox' },
    ])

    await setCaret(page, ids.source, 'end')
    await page.keyboard.type('[[Later Task')
    await page.getByTestId('internal-link-create-in').click()

    const dialog = page.getByTestId('move-picker')
    await expect(dialog).toBeVisible()
    await dialog.getByTestId('move-destination').filter({ hasText: 'Inbox' }).click()

    await expect(nodeContent(page, ids.source)).toHaveText('See Later Task ')
    const createdRow = page.locator('[data-testid="node-row"][data-depth="1"]').filter({ hasText: 'Later Task' })
    await expect(createdRow).toHaveCount(1)
  })

  test('Copy internal link and pasting URL resolves to target title (or wraps selection) and creates a backlink', async ({ outlinerPage: page, seedTree, request }) => {
    const ids = await seedTree([
      { key: 'source', text: 'URL ' },
      { key: 'wrapped', text: 'read spec' },
      { key: 'target', text: 'Linked Target' },
    ])
    const targetNodeId = await nodeRow(page, ids.target).getAttribute('data-node-id')

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await nodeRow(page, ids.target).hover()
    await nodeRow(page, ids.target).getByTestId('mirror-menu-button').click()
    await page.getByTestId('row-menu-copy-link').click()
    await expect(page.getByTestId('toast')).toHaveText('Internal link copied')

    const copiedUrl = await page.evaluate(() => navigator.clipboard.readText())
    expect(copiedUrl).toContain(`/#/${ids.target}`)

    // Pasting into collapsed caret inserts the target node's clean title (not the raw URL)
    await setCaret(page, ids.source, 'end')
    await page.keyboard.press(modifier + '+v')
    await expect(nodeContent(page, ids.source)).toHaveText('URL Linked Target ')
    const link = nodeRow(page, ids.source).locator('a.internal-link')
    await expect(link).toHaveAttribute('href', `#/${ids.target}`)
    await expect(link).toHaveText('Linked Target')

    // Pasting onto selected text links that text without replacing it
    await nodeContent(page, ids.wrapped).evaluate(element => {
      element.focus()
      const textNode = element.firstChild
      if (!textNode) return
      const range = document.createRange()
      range.setStart(textNode, 0)
      range.setEnd(textNode, 9)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    })
    await page.keyboard.press(modifier + '+v')
    await expect(nodeContent(page, ids.wrapped)).toHaveText('read spec')
    const wrappedLink = nodeRow(page, ids.wrapped).locator('a.internal-link')
    await expect(wrappedLink).toHaveAttribute('href', `#/${ids.target}`)
    await expect(wrappedLink).toHaveText('read spec')

    await expect.poll(async () => {
      const links = await (await request.get(`${API}/api/nodes/${targetNodeId}/backlinks`)).json()
      return links.length
    }).toBe(2)

    // Collapse selection so the floating formatting toolbar dismisses, then zoom via the first link
    await page.keyboard.press('ArrowRight')
    await expect(page.getByTestId('selection-toolbar')).toHaveCount(0)

    // Verify zoomed target shows clean titled backlink (no raw http:// URL)
    await link.click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.target)
    await expect(page.getByTestId('backlinks')).toContainText('URL Linked Target')
    await expect(page.getByTestId('backlinks')).not.toContainText('http://')
  })

  test('new items created with Enter use short hex IDs without p_local_ prefix', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'first', text: 'First' }])
    await setCaret(page, ids.first, 'end')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('node-row')).toHaveCount(2)
    const createdPid = await page.getByTestId('node-row').nth(1).getAttribute('data-placement-id')
    const createdNid = await page.getByTestId('node-row').nth(1).getAttribute('data-node-id')
    expect(createdPid).toMatch(/^[0-9a-f]{12}$/)
    expect(createdNid).toMatch(/^[0-9a-f]{12}$/)
  })

  test('/link slash command inserts [[]] and opens LINK TO picker', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'source', text: 'Go ' },
      { key: 'target', text: 'Destination' },
    ])

    await setCaret(page, ids.source, 'end')
    await page.keyboard.type('/link')
    await expect(page.getByTestId('slash-link')).toBeVisible()
    await page.keyboard.press('Enter')

    await expect(nodeContent(page, ids.source)).toHaveText('Go [[]]')
    await expect(page.getByTestId('internal-link-picker')).toBeVisible()
    await page.keyboard.type('Dest')
    await page.keyboard.press('Enter')
    await expect(nodeContent(page, ids.source)).toHaveText('Go Destination ')
  })
})
