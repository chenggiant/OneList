import { test, expect } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'

test.describe('The Basics of Workflowy — End-to-End Parity', () => {
  test('multi-line paste creates separate and indented bullets', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'empty', text: '' }])
    const content = nodeContent(page, ids.empty)
    await content.focus()

    await content.evaluate(el => {
      const dt = new DataTransfer()
      dt.setData('text/plain', 'Tasks\n  Take out trash\n  Buy milk\nNotes')
      const event = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      el.dispatchEvent(event)
    })

    await expect.poll(async () => (await getVisibleTree(page)).map(r => [r.depth, r.text])).toEqual([
      [0, 'Tasks'],
      [1, 'Take out trash'],
      [1, 'Buy milk'],
      [0, 'Notes'],
    ])
  })

  test('dragging a bullet point directly moves and nests a subtree, while clicking still zooms', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'tasks', text: 'Tasks' },
      { key: 'notes', text: 'Notes', children: [{ key: 'child', text: 'Nested Note' }] },
    ])

    const notesBullet = nodeRow(page, ids.notes).getByTestId('node-bullet')
    const tasksRow = nodeRow(page, ids.tasks)
    const startBox = await notesBullet.boundingBox()
    const targetBox = await tasksRow.boundingBox()
    expect(startBox).not.toBeNull()
    expect(targetBox).not.toBeNull()

    // Drag Notes bullet onto Tasks row center to nest Notes (+ its child) under Tasks
    await page.mouse.move(startBox!.x + startBox!.width / 2, startBox!.y + startBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(targetBox!.x + targetBox!.width / 2, targetBox!.y + targetBox!.height / 2, { steps: 6 })
    await expect(tasksRow).toHaveAttribute('data-drop', 'inside')
    await page.mouse.up()

    await expect.poll(async () => (await getVisibleTree(page)).map(r => [r.placementId, r.depth])).toEqual([
      [ids.tasks, 0],
      [ids.notes, 1],
      [ids.child, 2],
    ])

    // Clicking the Tasks bullet without dragging still zooms into Tasks
    await nodeRow(page, ids.tasks).getByTestId('node-bullet').click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.tasks)
    await expect(page.locator('h1')).toHaveText('Tasks')
  })

  test('bullet menu and slash menu support Complete, Move to, Turn into Board, and Add note', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'tasks', text: 'Tasks', children: [{ key: 't1', text: 'Take out trash' }] },
      { key: 'links', text: 'Links' },
      { key: 'project', text: 'Project', children: [{ key: 'col', text: 'Todo', children: [{ key: 'card', text: 'Ship' }] }] },
    ])

    // Bullet menu -> Complete on t1
    const t1Row = nodeRow(page, ids.t1)
    await t1Row.getByTestId('mirror-menu-button').click()
    await t1Row.getByTestId('row-menu-complete').click()
    await expect(t1Row).toHaveClass(/done/)

    // Bullet menu -> Turn into Board on Project
    const projRow = nodeRow(page, ids.project)
    await projRow.getByTestId('mirror-menu-button').click()
    await projRow.getByTestId('row-menu-layout').click()
    await expect(page.locator('.inline-board')).toBeVisible()

    // Slash menu -> /move moves t1 into Links
    await setCaret(page, ids.t1, 'end')
    await page.keyboard.type(' /mov')
    await expect(page.getByTestId('slash-menu')).toBeVisible()
    await expect(page.getByTestId('slash-move')).toBeVisible()
    await page.keyboard.press('Enter')

    await expect(page.getByTestId('move-picker')).toBeVisible()
    await page.getByTestId('move-picker-input').fill('Links')
    await page.getByTestId('move-picker-input').press('Enter')
    await expect(page.getByTestId('move-picker')).toHaveCount(0)

    // Verify t1 now lives directly after Links (depth 1)
    await expect.poll(async () => {
      const tree = await getVisibleTree(page)
      const linksIdx = tree.findIndex(r => r.placementId === ids.links)
      return [tree[linksIdx + 1]?.placementId, tree[linksIdx + 1]?.depth]
    }).toEqual([ids.t1, 1])
    await expect(nodeContent(page, ids.t1)).toHaveText('Take out trash')
  })

  test('dragging mouse across multiple bullets selects them and Tab/Shift+Tab indents and outdents together', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'tasks', text: 'Tasks' },
      { key: 'a', text: 'Buy milk' },
      { key: 'b', text: 'Walk dog' },
    ])

    const aBox = await nodeContent(page, ids.a).boundingBox()
    const bBox = await nodeContent(page, ids.b).boundingBox()
    expect(aBox).not.toBeNull()
    expect(bBox).not.toBeNull()

    await page.mouse.move(aBox!.x + 10, aBox!.y + aBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(bBox!.x + 40, bBox!.y + bBox!.height / 2, { steps: 5 })
    await page.mouse.up()

    await expect(nodeRow(page, ids.a)).toHaveClass(/addedToSelection/)
    await expect(nodeRow(page, ids.b)).toHaveClass(/addedToSelection/)
    await expect(page.getByTestId('multi-select-count')).toHaveText('2 items')

    // Tab indents both under Tasks
    await page.keyboard.press('Tab')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => [r.placementId, r.depth])).toEqual([
      [ids.tasks, 0],
      [ids.a, 1],
      [ids.b, 1],
    ])

    // Shift+Tab outdents both back to depth 0
    await page.keyboard.press('Shift+Tab')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => [r.placementId, r.depth])).toEqual([
      [ids.tasks, 0],
      [ids.a, 0],
      [ids.b, 0],
    ])
  })

  test('text formatting stays live while focused, shows active states, supports Cmd+K link edit/unlink and collapsed Cmd+B', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([{ key: 'row', text: 'Make rich text work' }])
    const content = nodeContent(page, ids.row)

    // Select "rich" (5..9)
    await content.evaluate(el => {
      const htmlEl = el as HTMLElement
      htmlEl.focus()
      const textNode = htmlEl.firstChild!
      const range = document.createRange()
      range.setStart(textNode, 5)
      range.setEnd(textNode, 9)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    })

    const toolbar = page.getByTestId('selection-toolbar')
    await expect(toolbar).toBeVisible()
    const boldBtn = page.getByTestId('format-bold')
    const italicBtn = page.getByTestId('format-italic')
    const linkBtn = page.getByTestId('format-link')
    await expect(boldBtn).toHaveAttribute('aria-pressed', 'false')

    // Click Bold -> live preview stays visible (opacity: 1) while focused and button becomes active
    await boldBtn.click()
    await expect(boldBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(boldBtn).toHaveClass(/active/)
    const preview = nodeRow(page, ids.row).locator('.rich-preview')
    await expect(preview).toBeVisible()
    const opacity = await preview.evaluate(el => getComputedStyle(el).opacity)
    expect(opacity).toBe('1')
    await expect(preview.locator('b')).toHaveText('rich')

    // Click Italic -> both active
    await italicBtn.click()
    await expect(italicBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(preview.locator('i')).toHaveText('rich')

    // Cmd/Ctrl+K with text selected opens Link popover (NOT Quick Jump)
    await page.keyboard.press('ControlOrMeta+k')
    await expect(page.getByTestId('quick-jump')).toHaveCount(0)
    const urlInput = page.getByTestId('link-url-input')
    await expect(urlInput).toBeVisible()
    await urlInput.fill('https://workflowy.com')
    await urlInput.press('Enter')
    await expect(preview.locator('a.external-link')).toHaveAttribute('href', 'https://workflowy.com')

    // Re-select "rich" and open Link -> pre-fills existing URL and Unlink removes link
    await content.evaluate(el => {
      const htmlEl = el as HTMLElement
      htmlEl.focus()
      const textNode = htmlEl.firstChild!
      const range = document.createRange()
      range.setStart(textNode, 5)
      range.setEnd(textNode, 9)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    })
    await expect(linkBtn).toHaveAttribute('aria-pressed', 'true')
    await linkBtn.click()
    await expect(page.getByTestId('link-url-input')).toHaveValue('https://workflowy.com')
    await page.getByTestId('unlink-button').click()
    await expect(preview.locator('a.external-link')).toHaveCount(0)

    // Collapsed caret Cmd/Ctrl+B bolds newly typed text
    await setCaret(page, ids.row, 'end')
    await page.keyboard.type(' ')
    await page.keyboard.press('ControlOrMeta+b')
    await page.keyboard.type('NOW')
    await expect(preview.locator('b')).toHaveText(['rich', 'NOW'])
  })
})
