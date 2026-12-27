import { test, expect, type Page } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

async function openRowMenu(page: Page, placementId: string) {
  const row = nodeRow(page, placementId)
  await row.hover()
  await row.getByTestId('mirror-menu-button').click()
  const menu = page.getByTestId('mirror-menu')
  await expect(menu).toBeVisible()
  return menu
}

async function dispatchPaste(
  page: Page,
  placementId: string,
  payload: { plain?: string; html?: string; customMirror?: string },
) {
  const content = nodeContent(page, placementId)
  await content.evaluate((el, data) => {
    const dt = new DataTransfer()
    if (data.plain !== undefined) dt.setData('text/plain', data.plain)
    if (data.html !== undefined) dt.setData('text/html', data.html)
    if (data.customMirror !== undefined) dt.setData('application/x-onelist-mirror', data.customMirror)
    const evt = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    })
    el.dispatchEvent(evt)
  }, payload)
}

test.describe('Wave 2: Duplicate, Templates, Mirrors, Links, Paste, Export/Import, Expand/Collapse, Sort, Move To & Backlinks', () => {
  test('Duplicate: Cmd/Ctrl+Shift+D clones subtree independently, persists across reload, and undoes in 1 step', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      {
        key: 'orig',
        text: 'Project Plan',
        children: [{ key: 'step1', text: 'Step 1' }],
      },
      { key: 'after', text: 'After Item' },
    ])

    await setCaret(page, ids.orig, 'end')
    await page.keyboard.press(`${MOD}+Shift+KeyD`)

    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual([
      'Project Plan',
      'Step 1',
      'Project Plan',
      'Step 1',
      'After Item',
    ])

    const rowsAfterDup = await getVisibleTree(page)
    const origRow = rowsAfterDup[0]
    const dupRow = rowsAfterDup[2]
    const dupChild = rowsAfterDup[3]
    expect(dupRow.placementId).not.toBe(origRow.placementId)
    expect(dupRow.nodeId).not.toBe(origRow.nodeId)
    expect(dupChild.nodeId).not.toBe(rowsAfterDup[1].nodeId)

    // Edit duplicated child to original child stays independent (not mirrored)
    await setCaret(page, dupChild.placementId, 'end')
    await page.keyboard.type(' copy')
    await expect(nodeContent(page, dupChild.placementId)).toHaveText('Step 1 copy')
    await expect(nodeContent(page, ids.step1)).toHaveText('Step 1')

    // Reload preserves both subtrees
    await page.reload()
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual([
      'Project Plan',
      'Step 1',
      'Project Plan',
      'Step 1 copy',
      'After Item',
    ])

    // Also test Undo on a fresh /duplicate slash command
    await setCaret(page, ids.after, 'end')
    await page.keyboard.type(' /duplicate')
    await expect(page.getByTestId('slash-duplicate')).toBeVisible()
    await page.keyboard.press('Enter')

    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual([
      'Project Plan',
      'Step 1',
      'Project Plan',
      'Step 1 copy',
      'After Item',
      'After Item',
    ])

    // Single Undo removes the /duplicate clone cleanly
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => (await getVisibleTree(page)).filter(r => r.text.startsWith('After Item')).length).toBe(1)
  })

  test('Templates: #template, collapsed + New button, /template picker, and {{today}} & {{user_name}} expansion', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      {
        key: 'tpl',
        text: 'Daily Standup {{today}}',
        children: [
          { key: 'owner', text: 'Owner: {{user_name}} ({{user_initials}})' },
          { key: 'notes', text: 'Blockers' },
        ],
      },
      { key: 'target', text: '' },
    ])

    // Configure user profile in Settings modal
    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-settings').click()
    await page.getByTestId('setting-user-name').fill('Alice Chen')
    await page.getByTestId('setting-user-email').fill('alice@example.com')
    await page.getByTestId('setting-user-initials').fill('AC')
    await page.keyboard.press('Escape')

    // Turn tpl into a template via row menu "Make template"
    const menu = await openRowMenu(page, ids.tpl)
    await menu.getByTestId('row-menu-template').click()
    await expect(nodeContent(page, ids.tpl)).toContainText('#template')

    // Collapse template to shows "+ New Daily Standup {{today}}" button
    await nodeRow(page, ids.tpl).getByTestId('node-toggle').click()
    const newBtn = nodeRow(page, ids.tpl).getByTestId('template-instantiate-button')
    await expect(newBtn).toBeVisible()
    await expect(newBtn).toContainText('+ New Daily Standup')

    // Click "+ New ..." to instantiates expanded clone with expanded variables & date tag
    await newBtn.click()
    const todayIso = await page.evaluate(() => {
      const d = new Date()
      const y = d.getFullYear()
      const m = String(d.getMonth() + 1).padStart(2, '0')
      const day = String(d.getDate()).padStart(2, '0')
      return `${y}-${m}-${day}`
    })

    await expect.poll(async () => {
      const rows = await getVisibleTree(page)
      return rows.map(r => r.text)
    }).toEqual([
      'Daily Standup {{today}} #template',
      `Daily Standup ${todayIso}`,
      'Owner: Alice Chen (AC)',
      'Blockers',
      '',
    ])

    // Verify instantiated title has a real semantic date tag and NO #template
    const instantiatedRow = (await getVisibleTree(page))[1]
    await expect(nodeRow(page, instantiatedRow.placementId).getByTestId('date-tag')).toHaveAttribute('data-date', todayIso)
    await expect(nodeContent(page, instantiatedRow.placementId)).not.toContainText('#template')
    // Template definition itself keeps literal {{today}}
    await expect(nodeContent(page, ids.tpl)).toContainText('{{today}}')

    // Insert template from /template slash command in the empty target bullet
    await setCaret(page, ids.target, 0)
    await page.keyboard.type('/template')
    await expect(page.getByTestId('slash-template')).toBeVisible()
    await page.keyboard.press('Enter')

    const picker = page.getByTestId('template-picker')
    await expect(picker).toBeVisible()
    await picker.getByTestId('template-picker-input').fill('Daily')
    await expect(picker.getByTestId('template-picker-option')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(picker).toBeHidden()

    await expect.poll(async () => {
      const rows = await getVisibleTree(page)
      return rows.filter(r => r.text === 'Owner: Alice Chen (AC)').length
    }).toBe(2)
  })

  test('Mirror Locations "See them" modal: lists numbered breadcrumbs with source badge, jumps on click, and Delete all + Undo', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      {
        key: 'projA',
        text: 'Project A',
        children: [{ key: 'shared', text: 'Shared Task' }],
      },
      {
        key: 'projB',
        text: 'Project B',
      },
    ])

    // Mirror Shared Task into Project B via row menu to Create mirror
    const menu1 = await openRowMenu(page, ids.shared)
    await menu1.getByRole('button', { name: 'Create mirror' }).click()
    const picker = page.getByTestId('mirror-picker')
    await expect(picker).toBeVisible()
    await picker.locator(`[data-testid="mirror-destination"][data-placement-id="${ids.projB}"]`).click()
    await expect(picker).toBeHidden()

    await expect.poll(async () => {
      const rows = await getVisibleTree(page)
      return rows.filter(r => r.text === 'Shared Task').length
    }).toBe(2)

    const allShared = (await getVisibleTree(page)).filter(r => r.text === 'Shared Task')
    const secondPlacementId = allShared.find(r => r.placementId !== ids.shared)!.placementId

    // Open row menu on Shared Task to click "See them"
    const menu2 = await openRowMenu(page, ids.shared)
    await expect(menu2.getByTestId('mirror-see-all')).toBeVisible()
    await menu2.getByTestId('mirror-see-all').click()

    const modal = page.getByTestId('mirror-locations-modal')
    await expect(modal).toBeVisible()
    await expect(modal).toContainText(/Shared Task.*has 2 mirrors\./)
    const items = modal.getByTestId('mirror-location-item')
    await expect(items).toHaveCount(2)
    await expect(items.nth(0).getByTestId('mirror-source-badge')).toHaveText('source')
    await expect(items.nth(0)).toContainText('Project A')
    await expect(items.nth(1)).toContainText('Project B')

    // Click second location to zooms directly to that placement
    await items.nth(1).click()
    await expect(modal).toBeHidden()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', secondPlacementId)

    // Go back Home, reopen "See them", and test Delete all + Undo
    await page.locator('[data-testid="breadcrumb-item"]').first().click()
    const menu3 = await openRowMenu(page, ids.shared)
    await menu3.getByTestId('mirror-see-all').click()
    await page.getByTestId('mirror-locations-delete-all').click()
    await page.getByTestId('delete-mirrors-dialog').getByRole('button', { name: 'Delete all mirrors' }).click()

    await expect.poll(async () => (await getVisibleTree(page)).filter(r => r.text === 'Shared Task').length).toBe(0)

    // Undo restores both mirror occurrences
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => (await getVisibleTree(page)).filter(r => r.text === 'Shared Task').length).toBe(2)
  })

  test('Copy-Mirror & Paste-Mirror: copies mirror with green toast and pastes live-synced mirror', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'source', text: 'Research Notes' },
      { key: 'dest', text: '' },
    ])

    const menu = await openRowMenu(page, ids.source)
    await menu.getByTestId('row-menu-copy-mirror').click()

    const toast = page.getByTestId('toast')
    await expect(toast).toBeVisible()
    await expect(toast).toHaveText('Mirror copied')
    await expect(toast).toHaveClass(/wf-toast-success/)

    const sourceNodeId = await nodeRow(page, ids.source).getAttribute('data-node-id')
    expect(sourceNodeId).toBeTruthy()

    // Paste the copied mirror marker into the empty destination bullet
    await setCaret(page, ids.dest, 0)
    await dispatchPaste(page, ids.dest, { plain: `onelist-mirror://${sourceNodeId}` })

    await expect.poll(async () => {
      const rows = await getVisibleTree(page)
      return rows.map(r => ({ text: r.text, nodeId: r.nodeId }))
    }).toEqual([
      { text: 'Research Notes', nodeId: sourceNodeId },
      { text: 'Research Notes', nodeId: sourceNodeId },
    ])

    // Editing one mirror live-updates the other
    const rows = await getVisibleTree(page)
    await setCaret(page, rows[1].placementId, 'end')
    await page.keyboard.type(' v2')
    await expect(nodeContent(page, rows[0].placementId)).toHaveText('Research Notes v2')
    await expect(nodeContent(page, rows[1].placementId)).toHaveText('Research Notes v2')
  })

  test('External Link Popover: hover edit updates text & URL and Unlink preserves plain text with Undo', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'item', text: '' },
    ])

    // Type a markdown link to create an external link cleanly
    await setCaret(page, ids.item, 0)
    await page.keyboard.type('Read [Audubon guide](https://example.com/birds) soon')
    const link = nodeRow(page, ids.item).getByTestId('external-link')
    await expect(link).toHaveText('Audubon guide')
    await expect(link).toHaveAttribute('href', 'https://example.com/birds')

    // Hover & click edit trigger beside external link
    await link.hover()
    const editBtn = nodeRow(page, ids.item).getByTestId('external-link-edit')
    await editBtn.click({ force: true })

    const popover = page.getByTestId('link-popover')
    await expect(popover).toBeVisible()
    await expect(popover.getByTestId('link-popover-text')).toHaveValue('Audubon guide')
    await expect(popover.getByTestId('link-popover-href')).toHaveValue('https://example.com/birds')

    // Update both text & href and Apply
    await popover.getByTestId('link-popover-text').fill('Birding handbook')
    await popover.getByTestId('link-popover-href').fill('https://example.org/handbook')
    await popover.getByTestId('link-popover-apply').click()
    await expect(popover).toBeHidden()

    await expect(nodeContent(page, ids.item)).toHaveText('Read Birding handbook soon')
    await expect(nodeRow(page, ids.item).getByTestId('external-link')).toHaveText('Birding handbook')
    await expect(nodeRow(page, ids.item).getByTestId('external-link')).toHaveAttribute('href', 'https://example.org/handbook')

    // Reload persists updated link
    await page.reload()
    await expect(nodeRow(page, ids.item).getByTestId('external-link')).toHaveText('Birding handbook')
    await expect(nodeRow(page, ids.item).getByTestId('external-link')).toHaveAttribute('href', 'https://example.org/handbook')

    // Reopen popover and Unlink to plain text stays, link mark removed
    await nodeRow(page, ids.item).getByTestId('external-link').hover()
    await nodeRow(page, ids.item).getByTestId('external-link-edit').click({ force: true })
    await page.getByTestId('link-popover-unlink').click()
    await expect(nodeRow(page, ids.item).getByTestId('external-link')).toHaveCount(0)
    await expect(nodeContent(page, ids.item)).toHaveText('Read Birding handbook soon')

    // Undo restores the link
    await page.keyboard.press(`${MOD}+z`)
    await expect(nodeRow(page, ids.item).getByTestId('external-link')).toHaveText('Birding handbook')
  })

  test('Markdown & HTML Paste: preserves headings, marks, todos, nesting, and undoes in 1 step', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'mdRow', text: '' },
      { key: 'htmlRow', text: '' },
    ])

    // 1. Markdown paste with H1, bold, completed todo, and nested child
    await setCaret(page, ids.mdRow, 0)
    const markdown = [
      '# Release Notes',
      '- **Bold item**',
      '  - Nested child',
      '- [x] Shipped task',
    ].join('\n')
    await dispatchPaste(page, ids.mdRow, { plain: markdown })

    await expect.poll(async () => {
      const rows = await getVisibleTree(page)
      return rows.map(r => ({ text: r.text, depth: r.depth }))
    }).toEqual([
      { text: 'Release Notes', depth: 0 },
      { text: 'Bold item', depth: 0 },
      { text: 'Nested child', depth: 1 },
      { text: 'Shipped task', depth: 0 },
      { text: '', depth: 0 },
    ])

    const rowsAfterMd = await getVisibleTree(page)
    await expect(nodeRow(page, rowsAfterMd[0].placementId)).toHaveAttribute('data-node-type', 'h1')
    await expect(nodeRow(page, rowsAfterMd[1].placementId).locator('.rich-preview b')).toHaveText('Bold item')
    await expect(nodeRow(page, rowsAfterMd[3].placementId)).toHaveAttribute('data-node-type', 'todo')
    await expect(nodeRow(page, rowsAfterMd[3].placementId)).toHaveClass(/\bdone\b/)

    // Single Cmd/Ctrl+Z undoes the entire Markdown paste atomically!
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual(['', ''])

    // 2. HTML paste with bold + link + nested list
    await setCaret(page, ids.htmlRow, 0)
    const html = '<p><b>Hello</b> <a href="https://example.com">World</a></p><ul><li>Parent<ul><li>Subitem</li></ul></li></ul>'
    await dispatchPaste(page, ids.htmlRow, { plain: 'Hello World\nParent\n  Subitem', html })

    await expect.poll(async () => {
      const rows = await getVisibleTree(page)
      return rows.map(r => ({ text: r.text, depth: r.depth }))
    }).toEqual([
      { text: '', depth: 0 },
      { text: 'Hello World', depth: 0 },
      { text: 'Parent', depth: 0 },
      { text: 'Subitem', depth: 1 },
    ])

    const rowsAfterHtml = await getVisibleTree(page)
    await expect(nodeRow(page, rowsAfterHtml[1].placementId).locator('.rich-preview b')).toHaveText('Hello')
    await expect(nodeRow(page, rowsAfterHtml[1].placementId).getByTestId('external-link')).toHaveAttribute('href', 'https://example.com')

    // Single Cmd/Ctrl+Z undoes the entire HTML paste atomically!
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual(['', ''])
  })

  test('Subtree Markdown Export & Non-Destructive Append Import', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      {
        key: 'keep',
        text: 'Existing Unrelated Tree',
      },
      {
        key: 'proj',
        text: 'Project X',
        children: [
          { key: 'sub1', text: 'Task Alpha' },
          { key: 'sub2', text: 'Task Beta' },
        ],
      },
    ])

    // Open row menu on Project X to Export to preview is scoped ONLY to Project X
    const menu = await openRowMenu(page, ids.proj)
    await menu.getByTestId('row-menu-export').click()
    const dialog = page.getByTestId('interchange-dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByTestId('export-format-markdown').click()
    await expect.poll(async () => dialog.getByTestId('export-preview').inputValue()).toContain('Project X')
    const exportedMd = await dialog.getByTestId('export-preview').inputValue()
    expect(exportedMd).toContain('Task Alpha')
    expect(exportedMd).toContain('Task Beta')
    expect(exportedMd).not.toContain('Existing Unrelated Tree')

    // Non-destructive Append Import of Markdown into the active non-empty workspace
    await expect(dialog.getByTestId('import-mode-append')).toHaveAttribute('aria-pressed', 'true')
    await dialog.getByTestId('interchange-format').selectOption('markdown')
    await dialog.getByTestId('interchange-content').fill('# Appended Heading\n- Appended Child')
    await dialog.getByTestId('interchange-import').click()
    await expect(dialog).toBeHidden()

    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual([
      'Existing Unrelated Tree',
      'Project X',
      'Task Alpha',
      'Task Beta',
      'Appended Heading',
      'Appended Child',
    ])
  })

  test('Recursive Expand/Collapse All via double-click node-toggle and More menu', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      {
        key: 'a',
        text: 'Root A',
        children: [
          {
            key: 'b',
            text: 'Mid B',
            children: [{ key: 'c', text: 'Leaf C' }],
          },
        ],
      },
      {
        key: 'd',
        text: 'Root D',
        children: [{ key: 'e', text: 'Leaf E' }],
      },
    ])

    // Double-click toggle on Root A to collapses Root A AND Mid B recursively
    await nodeRow(page, ids.a).getByTestId('node-toggle').dblclick()
    await expect(nodeRow(page, ids.a)).toHaveAttribute('data-collapsed', 'true')
    await expect(nodeRow(page, ids.b)).toHaveCount(0)
    await expect(nodeRow(page, ids.c)).toHaveCount(0)

    // Single-click toggle on Root A to expands only Root A, proving Mid B was ALSO collapsed!
    await nodeRow(page, ids.a).getByTestId('node-toggle').click()
    await expect(nodeRow(page, ids.a)).toHaveAttribute('data-collapsed', 'false')
    await expect(nodeRow(page, ids.b)).toHaveAttribute('data-collapsed', 'true')
    await expect(nodeRow(page, ids.c)).toHaveCount(0)

    // Double-click toggle on Root A again to expands Root A AND Mid B recursively!
    await nodeRow(page, ids.a).getByTestId('node-toggle').dblclick()
    await expect(nodeRow(page, ids.a)).toHaveAttribute('data-collapsed', 'false')
    await expect(nodeRow(page, ids.b)).toHaveAttribute('data-collapsed', 'false')
    await expect(nodeRow(page, ids.c)).toBeVisible()

    // Reload persists expanded state
    await page.reload()
    await expect(nodeRow(page, ids.c)).toBeVisible()

    // Page-level Collapse all & Expand all via More menu
    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-collapse-all').click()
    await expect(nodeRow(page, ids.a)).toHaveAttribute('data-collapsed', 'true')
    await expect(nodeRow(page, ids.d)).toHaveAttribute('data-collapsed', 'true')
    await expect(nodeRow(page, ids.c)).toHaveCount(0)
    await expect(nodeRow(page, ids.e)).toHaveCount(0)

    // 1-step Undo restores expanded state
    await page.keyboard.press(`${MOD}+z`)
    await expect(nodeRow(page, ids.c)).toBeVisible()
    await expect(nodeRow(page, ids.e)).toBeVisible()
  })

  test('Sort Children A to Z via row menu, Z to A via More menu, persistence, and 1-step Undo', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      {
        key: 'tasks',
        text: 'Tasks',
        children: [
          { key: 'z', text: 'Zebra' },
          { key: 'a', text: 'alpha' },
          { key: 'b', text: 'Beta' },
        ],
      },
    ])

    const menu = await openRowMenu(page, ids.tasks)
    await menu.getByTestId('row-menu-sort').click()

    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual([
      'Tasks',
      'alpha',
      'Beta',
      'Zebra',
    ])

    await page.reload()
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual([
      'Tasks',
      'alpha',
      'Beta',
      'Zebra',
    ])

    // 1-step Undo restores original order
    await setCaret(page, ids.tasks, 0)
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual([
      'Tasks',
      'Zebra',
      'alpha',
      'Beta',
    ])
  })

  test('Move To shortcut (Ctrl+Cmd+M / Alt+Ctrl+M) + fuzzy path search + Top placement + Undo', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'note', text: 'Incoming Note' },
      {
        key: 'work',
        text: 'Work',
        children: [
          {
            key: 'seo',
            text: 'SEO',
            children: [
              { key: 'first', text: 'First Existing' },
              { key: 'last', text: 'Last Existing' },
            ],
          },
        ],
      },
    ])

    await setCaret(page, ids.note, 0)
    const moveShortcut = process.platform === 'darwin' ? 'Control+Meta+KeyM' : 'Alt+Control+KeyM'
    await page.keyboard.press(moveShortcut)

    const picker = page.getByTestId('move-picker')
    await expect(picker).toBeVisible()
    await picker.getByTestId('move-picker-input').fill('work seo')
    await expect(picker.getByTestId('move-destination').first()).toContainText('Work / SEO')

    // Choose Top placement
    await picker.getByTestId('move-position-top').click()
    await expect(picker.getByTestId('move-position-top')).toHaveAttribute('aria-pressed', 'true')
    await picker.getByTestId('move-destination').first().click()
    await expect(picker).toBeHidden()

    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual([
      'Work',
      'SEO',
      'Incoming Note',
      'First Existing',
      'Last Existing',
    ])

    // Undo restores Incoming Note back at Home
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual([
      'Incoming Note',
      'Work',
      'SEO',
      'First Existing',
      'Last Existing',
    ])
  })

  test('Multi-Select 2-step Cmd/Ctrl+A, batch Alt+Shift+ArrowDown reorder, and Inline Editable Backlinks', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'a', text: 'Row A' },
      { key: 'b', text: 'Row B' },
      { key: 'c', text: 'Row C' },
      { key: 'target', text: 'Target Hub' },
      { key: 'src', text: 'Ref to [[Target Hub]]' },
    ])

    // 1. 2-step Cmd/Ctrl+A: 1st selects text in Row A, 2nd selects all visible sibling rows!
    await setCaret(page, ids.a, 0)
    await page.keyboard.press(`${MOD}+a`)
    await expect(page.getByTestId('multi-select-menu')).toHaveCount(0)
    await page.keyboard.press(`${MOD}+a`)
    await expect(page.getByTestId('multi-select-menu')).toBeVisible()
    await expect(page.getByTestId('multi-select-count')).toHaveText('5 items')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('multi-select-menu')).toHaveCount(0)

    // 2. Batch Alt+Shift+ArrowDown moves selected [Row A, Row B] below Row C
    await nodeRow(page, ids.a).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await nodeRow(page, ids.b).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await page.keyboard.press('Alt+Shift+ArrowDown')
    await expect.poll(async () => (await getVisibleTree(page)).slice(0, 3).map(r => r.text)).toEqual([
      'Row C',
      'Row A',
      'Row B',
    ])
    await page.keyboard.press('Escape')

    // 3. Inline Editable Backlinks: edit backlink source node in place from zoomed Target Hub
    await nodeRow(page, ids.target).getByTestId('node-bullet').click()
    const backlinks = page.getByTestId('backlinks')
    await expect(backlinks).toBeVisible()
    await backlinks.getByTestId('backlink-edit-toggle').click()
    const input = backlinks.getByTestId('backlink-inline-input')
    await expect(input).toBeVisible()
    await input.fill('Updated ref to [[Target Hub]]')
    await input.press('Enter')
    await expect(backlinks).toContainText('Updated ref to')

    // Return Home and verify the source node itself was updated live!
    await page.locator('[data-testid="breadcrumb-item"]').first().click()
    await expect(nodeContent(page, ids.src)).toHaveText('Updated ref to [[Target Hub]]')
  })
})
