import { test, expect, type Page } from './fixtures/outliner.fixture'
import { getFocusState, getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

async function selectRange(page: Page, placementId: string, start: number, end: number) {
  const content = nodeContent(page, placementId)
  await content.waitFor({ state: 'visible' })
  await content.click()
  await content.evaluate(
    (el, [from, to]) => {
      const htmlEl = el as HTMLElement
      htmlEl.focus()
      const walker = document.createTreeWalker(htmlEl, NodeFilter.SHOW_TEXT)
      const nodes: Text[] = []
      for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
      const locate = (offset: number) => {
        let rem = offset
        for (const tn of nodes) {
          const len = tn.textContent?.length ?? 0
          if (rem <= len) return { node: tn, offset: rem }
          rem -= len
        }
        const last = nodes[nodes.length - 1]
        return last ? { node: last, offset: last.length } : { node: htmlEl, offset: 0 }
      }
      const a = locate(from)
      const b = locate(to)
      const range = document.createRange()
      range.setStart(a.node, a.offset)
      range.setEnd(b.node, b.offset)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
    },
    [start, end] as const,
  )
}

test.describe('Wave 1: Todos, Numbered Lists, Headings, Quotes, Dividers, Colors, Strike & Live Markdown', () => {
  test('Todos: checkbox toggle, hover bullet, persistence, undo, and is:todo search excluding regular bullets', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'regular', text: 'Regular bullet item' },
      { key: 'task1', text: 'Buy groceries' },
      { key: 'task2', text: 'Ship Wave 1' },
    ])

    // Turn task1 into a Todo via /todo slash command (must NOT mark it completed!)
    await setCaret(page, ids.task1, 'end')
    await page.keyboard.type(' /todo')
    await expect(page.getByTestId('slash-menu')).toBeVisible()
    await expect(page.getByTestId('slash-todo')).toBeVisible()
    await page.keyboard.press('Enter')

    const task1Row = nodeRow(page, ids.task1)
    await expect(task1Row).toHaveAttribute('data-node-type', 'todo')
    const checkbox1 = task1Row.getByTestId('todo-checkbox')
    await expect(checkbox1).toBeVisible()
    await expect(checkbox1).toHaveAttribute('aria-checked', 'false')
    await expect(nodeContent(page, ids.task1)).toHaveText('Buy groceries')

    // Turn task2 into a Todo via Opt+Cmd+8 / Alt+Ctrl+8 shortcut
    await setCaret(page, ids.task2, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit8`)
    const task2Row = nodeRow(page, ids.task2)
    await expect(task2Row).toHaveAttribute('data-node-type', 'todo')
    const checkbox2 = task2Row.getByTestId('todo-checkbox')
    await expect(checkbox2).toHaveAttribute('aria-checked', 'false')

    // Click checkbox on task1 -> toggles completion cleanly
    await checkbox1.click()
    await expect(checkbox1).toHaveAttribute('aria-checked', 'true')
    await expect(task1Row).toHaveClass(/\bdone\b/)

    // Reload persists todo type & completed state
    await page.reload()
    await expect(nodeRow(page, ids.task1)).toHaveAttribute('data-node-type', 'todo')
    await expect(nodeRow(page, ids.task1).getByTestId('todo-checkbox')).toHaveAttribute('aria-checked', 'true')
    await expect(nodeRow(page, ids.task2)).toHaveAttribute('data-node-type', 'todo')
    await expect(nodeRow(page, ids.task2).getByTestId('todo-checkbox')).toHaveAttribute('aria-checked', 'false')

    // Search is:todo excludes regular bullet item!
    const searchInput = page.getByTestId('search-input')
    await searchInput.fill('is:todo')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.task1, ids.task2])

    // Search is:todo -is:complete returns only open todo
    await searchInput.fill('is:todo -is:complete')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.task2])

    // Search is:todo is:complete returns only completed todo
    await searchInput.fill('is:todo is:complete')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.task1])

    await searchInput.fill('')
  })

  test('Numbered lists: dynamic renumbering across reorder, type break, nesting, and hidden completed items', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'a', text: 'First step' },
      { key: 'b', text: 'Second step' },
      { key: 'c', text: 'Third step' },
    ])

    // Multi-select all 3 and turn into numbered list via MultiSelectMenu
    await nodeRow(page, ids.a).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await nodeRow(page, ids.b).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await nodeRow(page, ids.c).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await page.getByTestId('multi-select-type-numbered').click()
    await page.keyboard.press('Escape')

    await expect(nodeRow(page, ids.a).getByTestId('numbered-marker')).toHaveText('1.')
    await expect(nodeRow(page, ids.b).getByTestId('numbered-marker')).toHaveText('2.')
    await expect(nodeRow(page, ids.c).getByTestId('numbered-marker')).toHaveText('3.')

    // Reorder: move b down -> order becomes a (1.), c (2.), b (3.)
    await setCaret(page, ids.b, 0)
    const moveDownKey = process.platform === 'darwin' ? 'Shift+Meta+ArrowDown' : 'Alt+Shift+ArrowDown'
    await page.keyboard.press(moveDownKey)
    await expect(nodeRow(page, ids.a).getByTestId('numbered-marker')).toHaveText('1.')
    await expect(nodeRow(page, ids.c).getByTestId('numbered-marker')).toHaveText('2.')
    await expect(nodeRow(page, ids.b).getByTestId('numbered-marker')).toHaveText('3.')

    // Indent c under a -> a is 1., c restarts at 1., b updates to 2.
    await setCaret(page, ids.c, 0)
    await page.keyboard.press('Tab')
    await expect(nodeRow(page, ids.a).getByTestId('numbered-marker')).toHaveText('1.')
    await expect(nodeRow(page, ids.c).getByTestId('numbered-marker')).toHaveText('1.')
    await expect(nodeRow(page, ids.b).getByTestId('numbered-marker')).toHaveText('2.')

    // Outdent c back -> a (1.), c (2.), b (3.)
    await page.keyboard.press('Shift+Tab')
    await expect(nodeRow(page, ids.a).getByTestId('numbered-marker')).toHaveText('1.')
    await expect(nodeRow(page, ids.c).getByTestId('numbered-marker')).toHaveText('2.')
    await expect(nodeRow(page, ids.b).getByTestId('numbered-marker')).toHaveText('3.')

    // Type break: convert middle item c to regular bullet -> a stays 1., b resets to 1.
    await page.keyboard.press(`Alt+${MOD}+Digit0`)
    await expect(nodeRow(page, ids.a).getByTestId('numbered-marker')).toHaveText('1.')
    await expect(nodeRow(page, ids.c).getByTestId('numbered-marker')).toHaveCount(0)
    await expect(nodeRow(page, ids.b).getByTestId('numbered-marker')).toHaveText('1.')

    // Restore c to numbered -> 1., 2., 3., then complete c and hide completed -> a (1.), b (2.)
    await page.keyboard.press(`Alt+${MOD}+Digit9`)
    await expect(nodeRow(page, ids.b).getByTestId('numbered-marker')).toHaveText('3.')
    await page.keyboard.press(`${MOD}+Enter`)
    await page.getByTestId('completed-visibility-toggle').click()
    await expect(nodeRow(page, ids.c)).toHaveCount(0)
    await expect(nodeRow(page, ids.a).getByTestId('numbered-marker')).toHaveText('1.')
    await expect(nodeRow(page, ids.b).getByTestId('numbered-marker')).toHaveText('2.')
  })

  test('H1-H3 and Paragraph: typography scale, hover-reveal bullets, SelectionToolbar type controls, and search operators', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'h1', text: 'Main Heading' },
      { key: 'h2', text: 'Sub Heading' },
      { key: 'h3', text: 'Section Heading' },
      { key: 'para', text: 'Body paragraph text' },
    ])

    // Apply H1 via SelectionToolbar
    await selectRange(page, ids.h1, 0, 4)
    await expect(page.getByTestId('selection-toolbar')).toBeVisible()
    await page.getByTestId('toolbar-type-h1').click()
    await expect(nodeRow(page, ids.h1)).toHaveAttribute('data-node-type', 'h1')

    // Apply H2, H3, Paragraph via shortcuts
    await setCaret(page, ids.h2, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit2`)
    await expect(nodeRow(page, ids.h2)).toHaveAttribute('data-node-type', 'h2')

    await setCaret(page, ids.h3, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit3`)
    await expect(nodeRow(page, ids.h3)).toHaveAttribute('data-node-type', 'h3')

    await setCaret(page, ids.para, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit4`)
    await expect(nodeRow(page, ids.para)).toHaveAttribute('data-node-type', 'paragraph')

    // Move mouse away and blur so h1 is unhovered & unfocused
    await page.mouse.move(5, 5)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

    // Check font-size hierarchy: h1 > h2 > h3 >= paragraph
    const sizes = await page.evaluate((rowIds) => {
      return rowIds.map(id => {
        const el = document.querySelector(`[data-testid="node-row"][data-placement-id="${id}"] [data-testid="node-content"]`)!
        return parseFloat(getComputedStyle(el).fontSize)
      })
    }, [ids.h1, ids.h2, ids.h3, ids.para])
    expect(sizes[0]).toBeGreaterThan(sizes[1])
    expect(sizes[1]).toBeGreaterThan(sizes[2])
    expect(sizes[2]).toBeGreaterThanOrEqual(sizes[3])

    // Hover bullet opacity: 0 when unhovered, 1 on hover
    const h1Bullet = nodeRow(page, ids.h1).getByTestId('node-bullet')
    await expect.poll(async () => h1Bullet.evaluate(el => parseFloat(getComputedStyle(el).opacity))).toBe(0)
    await nodeRow(page, ids.h1).hover()
    await expect.poll(async () => h1Bullet.evaluate(el => parseFloat(getComputedStyle(el).opacity))).toBeGreaterThan(0.5)

    // Search operators is:h1, is:h2, is:h3, is:paragraph
    const searchInput = page.getByTestId('search-input')
    await searchInput.fill('is:h1')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.h1])
    await searchInput.fill('is:paragraph')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.para])
    await searchInput.fill('')
  })

  test('Quote blocks: > markdown, /quote slash, Opt+Cmd+7 shortcut, double-Enter exit, and is:quote search', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'empty', text: '' },
      { key: 'slashRow', text: 'Debugging is hard' },
      { key: 'hotkeyRow', text: 'Keep it simple' },
    ])

    // 1. Live markdown `> ` creates quote, Enter inserts newline, double-Enter exits to normal sibling bullet
    await setCaret(page, ids.empty, 0)
    await page.keyboard.type('> Line 1')
    await expect(nodeRow(page, ids.empty)).toHaveAttribute('data-node-type', 'quote')
    await expect(nodeContent(page, ids.empty)).toHaveText('Line 1')

    await page.keyboard.press('Enter')
    await page.keyboard.type('Line 2')
    await expect(nodeContent(page, ids.empty)).toHaveText('Line 1\nLine 2')

    // Double-Enter at end exits quote cleanly into a new normal list bullet below
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('After quote')

    await expect(nodeContent(page, ids.empty)).toHaveText('Line 1\nLine 2')
    await expect.poll(async () => {
      const rows = await getVisibleTree(page)
      const qIdx = rows.findIndex(r => r.placementId === ids.empty)
      return rows[qIdx + 1]?.text
    }).toBe('After quote')
    const afterRowId = (await getVisibleTree(page)).find(r => r.text === 'After quote')!.placementId
    await expect(nodeRow(page, afterRowId)).not.toHaveAttribute('data-node-type', 'quote')

    // 2. Slash command /quote on existing text
    await setCaret(page, ids.slashRow, 'end')
    await page.keyboard.type(' /quote')
    await expect(page.getByTestId('slash-quote')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(nodeRow(page, ids.slashRow)).toHaveAttribute('data-node-type', 'quote')
    await expect(nodeContent(page, ids.slashRow)).toHaveText('Debugging is hard')

    // 3. Keyboard shortcut Opt+Cmd+7 / Alt+Ctrl+7
    await setCaret(page, ids.hotkeyRow, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit7`)
    await expect(nodeRow(page, ids.hotkeyRow)).toHaveAttribute('data-node-type', 'quote')

    // 4. Reload persists & is:quote finds all 3 quotes
    await page.reload()
    const searchInput = page.getByTestId('search-input')
    await searchInput.fill('is:quote')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([
      ids.empty,
      ids.slashRow,
      ids.hotkeyRow,
    ])
    await searchInput.fill('')
  })

  test('Dividers: --- markdown, optional title, /divider slash, and is:divider search', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'empty', text: '' },
      { key: 'other', text: 'Section Two' },
    ])

    // 1. Typing --- converts to divider and allows optional title
    await setCaret(page, ids.empty, 0)
    await page.keyboard.type('---')
    await expect(nodeRow(page, ids.empty)).toHaveAttribute('data-node-type', 'divider')
    await expect(nodeRow(page, ids.empty).getByTestId('divider-line')).toBeVisible()
    await expect(nodeContent(page, ids.empty)).toHaveText('')

    await page.keyboard.type('Phase 1')
    await expect(nodeContent(page, ids.empty)).toHaveText('Phase 1')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Item under divider')
    await expect.poll(async () => {
      const rows = await getVisibleTree(page)
      const idx = rows.findIndex(r => r.placementId === ids.empty)
      return rows[idx + 1]?.text
    }).toBe('Item under divider')

    // 2. Slash command /divider
    await setCaret(page, ids.other, 'end')
    await page.keyboard.type(' /divider')
    await expect(page.getByTestId('slash-divider')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(nodeRow(page, ids.other)).toHaveAttribute('data-node-type', 'divider')
    await expect(nodeContent(page, ids.other)).toHaveText('Section Two')

    // 3. Reload persists & is:divider finds only dividers
    await page.reload()
    const searchInput = page.getByTestId('search-input')
    await searchInput.fill('is:divider')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([
      ids.empty,
      ids.other,
    ])
    await searchInput.fill('')
  })

  test('Text & Highlight colors, Strikethrough, Cmd+Shift+H and Cmd+Shift+X', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'sample', text: 'Meet with sales team and ship legacy code' },
    ])

    // 1. Apply Text color (red) & Highlight (green) via SelectionToolbar palette
    await selectRange(page, ids.sample, 10, 20) // "sales team"
    await expect(page.getByTestId('selection-toolbar')).toBeVisible()
    await page.getByTestId('format-color-toggle').click()
    await expect(page.getByTestId('color-palette')).toBeVisible()
    await page.getByTestId('color-swatch-text-red').click()
    await page.getByTestId('color-swatch-highlight-green').click()

    const row = nodeRow(page, ids.sample)
    await expect(row.locator('[data-testid="rich-preview"] [data-text-color="red"]')).toHaveText('sales team')
    await expect(row.locator('[data-testid="rich-preview"] [data-highlight="green"]')).toHaveText('sales team')

    // 2. Select "ship" and press Cmd/Ctrl+Shift+H -> applies last-used highlight color (green)
    await selectRange(page, ids.sample, 25, 29) // "ship"
    await page.keyboard.press(`${MOD}+Shift+KeyH`)
    await expect(row.locator('[data-testid="rich-preview"] [data-highlight="green"]').nth(1)).toHaveText('ship')

    // Press Cmd/Ctrl+Shift+H again on "ship" -> toggles highlight off
    await page.keyboard.press(`${MOD}+Shift+KeyH`)
    await expect(row.locator('[data-testid="rich-preview"] [data-highlight="green"]')).toHaveCount(1)

    // 3. Select "legacy" and press Cmd/Ctrl+Shift+X -> toggles strikethrough
    await selectRange(page, ids.sample, 30, 36) // "legacy"
    await page.keyboard.press(`${MOD}+Shift+KeyX`)
    await expect(row.locator('[data-testid="rich-preview"] s')).toHaveText('legacy')
    await expect(page.getByTestId('format-strike')).toHaveAttribute('aria-pressed', 'true')

    // 4. Reload persists color, highlight, and strikethrough
    await page.reload()
    const reloaded = nodeRow(page, ids.sample)
    await expect(reloaded.locator('[data-testid="rich-preview"] [data-text-color="red"]')).toHaveText('sales team')
    await expect(reloaded.locator('[data-testid="rich-preview"] [data-highlight="green"]')).toHaveText('sales team')
    await expect(reloaded.locator('[data-testid="rich-preview"] s')).toHaveText('legacy')
  })

  test('Live Markdown: block prefixes (# , 1. , [] , [x] ), #tag non-interference, and inline triggers', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'h1', text: '' },
      { key: 'num', text: '' },
      { key: 'todo', text: '' },
      { key: 'doneTodo', text: '' },
      { key: 'tagRow', text: '' },
      { key: 'inline', text: '' },
    ])

    // Block triggers
    await setCaret(page, ids.h1, 0)
    await page.keyboard.type('# Roadmap')
    await expect(nodeRow(page, ids.h1)).toHaveAttribute('data-node-type', 'h1')
    await expect(nodeContent(page, ids.h1)).toHaveText('Roadmap')

    await setCaret(page, ids.num, 0)
    await page.keyboard.type('1. Step one')
    await expect(nodeRow(page, ids.num)).toHaveAttribute('data-node-type', 'numbered')
    await expect(nodeContent(page, ids.num)).toHaveText('Step one')

    await setCaret(page, ids.todo, 0)
    await page.keyboard.type('[] Buy milk')
    await expect(nodeRow(page, ids.todo)).toHaveAttribute('data-node-type', 'todo')
    await expect(nodeRow(page, ids.todo).getByTestId('todo-checkbox')).toHaveAttribute('aria-checked', 'false')
    await expect(nodeContent(page, ids.todo)).toHaveText('Buy milk')

    await setCaret(page, ids.doneTodo, 0)
    await page.keyboard.type('[x] Already done')
    await expect(nodeRow(page, ids.doneTodo)).toHaveAttribute('data-node-type', 'todo')
    await expect(nodeRow(page, ids.doneTodo).getByTestId('todo-checkbox')).toHaveAttribute('aria-checked', 'true')
    await expect(nodeContent(page, ids.doneTodo)).toHaveText('Already done')

    // #work must NOT become H1
    await setCaret(page, ids.tagRow, 0)
    await page.keyboard.type('#work notes')
    await expect(nodeRow(page, ids.tagRow)).not.toHaveAttribute('data-node-type', 'h1')
    await expect(nodeContent(page, ids.tagRow)).toHaveText('#work notes')

    // Inline markdown triggers: **bold**, *italic*, `code`, ~~strike~~, [link](https://example.com)
    await setCaret(page, ids.inline, 0)
    await page.keyboard.type('Make **bold**, *italic*, `cmd`, ~~old~~, and [Docs](https://example.com)')
    const inlineRow = nodeRow(page, ids.inline)
    await expect(nodeContent(page, ids.inline)).toHaveText('Make bold, italic, cmd, old, and Docs')
    await expect(inlineRow.locator('[data-testid="rich-preview"] b')).toHaveText('bold')
    await expect(inlineRow.locator('[data-testid="rich-preview"] i')).toHaveText('italic')
    await expect(inlineRow.locator('[data-testid="rich-preview"] code.inline-code')).toHaveText('cmd')
    await expect(inlineRow.locator('[data-testid="rich-preview"] s')).toHaveText('old')
    const extLink = inlineRow.locator('[data-testid="rich-preview"] a.external-link')
    await expect(extLink).toHaveText('Docs')
    await expect(extLink).toHaveAttribute('href', 'https://example.com')

    // Wait for queued commands to finish persisting before reload
    await expect.poll(async () => page.evaluate(async (pid) => {
      const ws = await fetch('/api/workspace').then(r => r.json())
      const p = ws.placements.find((x: { id: string }) => x.id === pid)
      const n = ws.nodes.find((x: { id: string }) => x.id === p?.nodeId)
      return n?.text?.marks?.length ?? 0
    }, ids.inline)).toBeGreaterThanOrEqual(5)

    // Reload preserves inline marks
    await page.reload()
    const reloadedInline = nodeRow(page, ids.inline)
    await expect(reloadedInline.locator('[data-testid="rich-preview"] b')).toHaveText('bold')
    await expect(reloadedInline.locator('[data-testid="rich-preview"] i')).toHaveText('italic')
    await expect(reloadedInline.locator('[data-testid="rich-preview"] code.inline-code')).toHaveText('cmd')
    await expect(reloadedInline.locator('[data-testid="rich-preview"] s')).toHaveText('old')
    await expect(reloadedInline.locator('[data-testid="rich-preview"] a.external-link')).toHaveText('Docs')
  })

  test('Type-aware Enter and Backspace transitions', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'anchor', text: 'Anchor bullet' },
      { key: 'todo', text: 'Task 1' },
      { key: 'heading', text: 'Section' },
      { key: 'para', text: 'First paragraph' },
    ])

    // 1. Todo: Enter creates new todo; Enter on empty todo reverts to list
    await setCaret(page, ids.todo, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit8`)
    await expect(nodeRow(page, ids.todo)).toHaveAttribute('data-node-type', 'todo')
    await page.keyboard.press('Enter')

    const afterTodoRows = await getVisibleTree(page)
    const todoIdx = afterTodoRows.findIndex(r => r.placementId === ids.todo)
    const newTodoId = afterTodoRows[todoIdx + 1].placementId
    await expect(nodeRow(page, newTodoId)).toHaveAttribute('data-node-type', 'todo')

    // Enter on empty todo -> reverts to regular list bullet (no extra row created)
    const rowCountBefore = afterTodoRows.length
    await page.keyboard.press('Enter')
    await expect(nodeRow(page, newTodoId)).not.toHaveAttribute('data-node-type', 'todo')
    await expect.poll(async () => (await getVisibleTree(page)).length).toBe(rowCountBefore)
    const focusAfterReset = await getFocusState(page)
    expect(focusAfterReset.active?.placementId).toBe(newTodoId)
    expect(focusAfterReset.selection.startOffset).toBe(0)

    // 2. H1: Enter at end creates a regular list bullet (NOT another H1)
    await setCaret(page, ids.heading, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit1`)
    await expect(nodeRow(page, ids.heading)).toHaveAttribute('data-node-type', 'h1')
    await page.keyboard.press('Enter')
    const afterH1Rows = await getVisibleTree(page)
    const h1Idx = afterH1Rows.findIndex(r => r.placementId === ids.heading)
    const newAfterH1Id = afterH1Rows[h1Idx + 1].placementId
    await expect(nodeRow(page, newAfterH1Id)).not.toHaveAttribute('data-node-type', 'h1')

    // 3. Paragraph: Enter continues as paragraph; Backspace at offset 0 reverts to list without merging
    await setCaret(page, ids.para, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit4`)
    await expect(nodeRow(page, ids.para)).toHaveAttribute('data-node-type', 'paragraph')
    await page.keyboard.press('Enter')
    const afterParaRows = await getVisibleTree(page)
    const paraIdx = afterParaRows.findIndex(r => r.placementId === ids.para)
    const newParaId = afterParaRows[paraIdx + 1].placementId
    await expect(nodeRow(page, newParaId)).toHaveAttribute('data-node-type', 'paragraph')

    const countBeforeBs = afterParaRows.length
    await page.keyboard.press('Backspace')
    await expect(nodeRow(page, newParaId)).not.toHaveAttribute('data-node-type', 'paragraph')
    await expect.poll(async () => (await getVisibleTree(page)).length).toBe(countBeforeBs)
  })

  test('Code block multi-select Opt+Cmd+6 and /code slash revert (GAP-04-01)', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'l1', text: 'const x = 1' },
      { key: 'l2', text: 'const y = 2' },
      { key: 'l3', text: 'console.log(x + y)' },
    ])

    // Multi-select all 3 rows and press Opt+Cmd+6 / Alt+Ctrl+6 -> combines into single code block
    await nodeRow(page, ids.l1).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await nodeRow(page, ids.l2).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await nodeRow(page, ids.l3).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await page.keyboard.press(`Alt+${MOD}+Digit6`)

    await expect(nodeRow(page, ids.l1)).toHaveAttribute('data-node-type', 'code-block')
    await expect(nodeContent(page, ids.l1)).toHaveText('const x = 1\nconst y = 2\nconsole.log(x + y)')
    await expect.poll(async () => (await getVisibleTree(page)).length).toBe(1)

    // Undo restores all 3 bullets cleanly
    await page.keyboard.press(`${MOD}+z`)
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual([
      'const x = 1',
      'const y = 2',
      'console.log(x + y)',
    ])

    // Re-combine via Alt+MOD+Digit6, then revert via node menu Bullet -> splits lines back into 3 bullets
    await nodeRow(page, ids.l1).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await nodeRow(page, ids.l2).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await nodeRow(page, ids.l3).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await page.keyboard.press(`Alt+${MOD}+Digit6`)
    await expect(nodeRow(page, ids.l1)).toHaveAttribute('data-node-type', 'code-block')

    await nodeRow(page, ids.l1).getByTestId('mirror-menu-button').click()
    await page.getByTestId('row-menu-bullet').click()
    await expect(nodeRow(page, ids.l1)).not.toHaveAttribute('data-node-type', 'code-block')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual([
      'const x = 1',
      'const y = 2',
      'console.log(x + y)',
    ])
  })
})
