import { test, expect } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'

function todayIso(): string {
  const now = new Date()
  const pad = (n: number) => (n < 10 ? '0' + n : String(n))
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

test.describe('Workflowy Date Tags (YYYY-MM-DD default) & Date Search', () => {
  test('inline date suggestions accept via Tab, render <time> pills, persist on reload, and delete atomically with Backspace', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'a', text: '' },
      { key: 'b', text: '' },
      { key: 'c', text: 'No date item' },
    ])
    const today = todayIso()

    // 1. Type `Meet today` to suggestion popup shows today's YYYY-MM-DD to press Tab to accept
    await setCaret(page, ids.a, 0)
    await page.keyboard.type('Meet today')
    const suggest = page.getByTestId('date-suggestion-popup')
    await expect(suggest).toBeVisible()
    await expect(suggest).toContainText(today)
    await page.keyboard.press('Tab')
    await expect(suggest).toBeHidden()

    const tagA = nodeRow(page, ids.a).getByTestId('date-tag')
    await expect(tagA).toHaveText(today)
    await expect(tagA).toHaveAttribute('data-date', today)

    // 2. Type ISO date `Ship 2026-12-25` to accept via Tab
    await setCaret(page, ids.b, 0)
    await page.keyboard.type('Ship 2026-12-25')
    await expect(suggest).toBeVisible()
    await expect(suggest).toContainText('2026-12-25')
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/commands') && r.status() === 200),
      page.keyboard.press('Tab'),
    ])
    const tagB = nodeRow(page, ids.b).getByTestId('date-tag')
    await expect(tagB).toHaveText('2026-12-25')
    await page.waitForTimeout(100)

    // 3. Reload persists structured <time> date tags
    await page.reload()
    await expect(nodeRow(page, ids.a).getByTestId('date-tag')).toHaveText(today)
    await expect(nodeRow(page, ids.b).getByTestId('date-tag')).toHaveText('2026-12-25')

    // 4. Atomic Backspace deletion right after a date tag (1st removes trailing space, 2nd removes entire tag)
    await setCaret(page, ids.b, 'end')
    await page.keyboard.press('Backspace') // deletes trailing space
    await expect(nodeRow(page, ids.b).getByTestId('date-tag')).toHaveText('2026-12-25')
    await page.keyboard.press('Backspace') // atomically deletes entire date tag
    await expect(nodeRow(page, ids.b).getByTestId('date-tag')).toHaveCount(0)
    await expect(nodeContent(page, ids.b)).toHaveText('Ship ')
  })

  test('!! and /date open Calendar Date Picker, support ranges, click-to-edit, Alt+Click search, and Cmd/Ctrl+Click remove', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'a', text: 'Launch ' },
      { key: 'b', text: 'Sprint ' },
    ])

    // 1. Type `!!` to open Date Picker, type `2026-12-24` and press Enter
    await setCaret(page, ids.a, 'end')
    await page.keyboard.type('!!')
    const picker = page.getByTestId('date-picker')
    await expect(picker).toBeVisible()
    const pickerInput = page.getByTestId('date-picker-input')
    await pickerInput.fill('2026-12-24')
    await pickerInput.press('Enter')
    await expect(picker).toBeHidden()

    const tagA = nodeRow(page, ids.a).getByTestId('date-tag')
    await expect(tagA).toHaveText('2026-12-24')

    // 2. Click existing date tag to opens Date Picker to enable Range to type range & confirm
    await tagA.click()
    await expect(picker).toBeVisible()
    await page.getByTestId('date-picker-range-toggle').click()
    await page.getByTestId('date-picker-input').fill('2026-12-24 - 2026-12-28')
    await page.getByTestId('date-picker-input').press('Enter')
    await expect(tagA).toHaveText('2026-12-24 - 2026-12-28')
    await expect(tagA).toHaveAttribute('data-end-date', '2026-12-28')

    // 3. Slash command `/date` opens Date Picker and inserts a date
    await setCaret(page, ids.b, 'end')
    await page.keyboard.type('/date')
    await expect(page.getByTestId('slash-add-date')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(picker).toBeVisible()
    await page.getByTestId('date-picker-input').fill('2026-12-30')
    await page.getByTestId('date-picker-input').press('Enter')
    const tagB = nodeRow(page, ids.b).getByTestId('date-tag')
    await expect(tagB).toHaveText('2026-12-30')

    // 4. Alt+Click a date tag filters Search to that date
    await tagB.click({ modifiers: ['Alt'] })
    await expect(page.getByTestId('search-input')).toHaveValue('date:2026-12-30')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.b])
    await page.getByTestId('search-clear').click()

    // 5. Cmd+Click (macOS) / Ctrl+Click (other) removes the date tag
    const removeMod = process.platform === 'darwin' ? 'Meta' : 'Control'
    await tagB.click({ modifiers: [removeMod] })
    await expect(nodeRow(page, ids.b).getByTestId('date-tag')).toHaveCount(0)
  })

  test('date search operators (has:date, date:, date-before:, date-after:, day-of-week:, ranges) and Search Filters UI work end-to-end', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'd1', text: 'Standup ' },
      { key: 'd2', text: 'Release ' },
      { key: 'd3', text: 'Sprint ' },
      { key: 'plain', text: 'Undated task' },
    ])

    // Insert 3 date tags via inline Tab completion
    await setCaret(page, ids.d1, 'end')
    await page.keyboard.type('2026-12-23')
    await expect(page.getByTestId('date-suggestion-popup')).toBeVisible()
    await page.keyboard.press('Tab')

    await setCaret(page, ids.d2, 'end')
    await page.keyboard.type('2026-12-25')
    await expect(page.getByTestId('date-suggestion-popup')).toBeVisible()
    await page.keyboard.press('Tab')

    await setCaret(page, ids.d3, 'end')
    await page.keyboard.type('2026-12-28 - 2027-01-01')
    await expect(page.getByTestId('date-suggestion-popup')).toBeVisible()
    await page.keyboard.press('Tab')

    const searchInput = page.getByTestId('search-input')

    // has:date via Search Filters button
    await page.getByTestId('search-filters-button').click()
    await page.getByTestId('search-filter-menu').locator('[data-filter-token="has:date"]').click()
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.d1, ids.d2, ids.d3])
    await page.keyboard.press('Escape')

    // date: exact & range containment
    await searchInput.fill('date:2026-12-25')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.d2])

    await searchInput.fill('date:2026-12-30')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.d3])

    // date-before: & date-after:
    await searchInput.fill('date-before:2026-12-25')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.d1])

    await searchInput.fill('date-after:2026-12-25')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.d3])

    // day-of-week:friday (2026-12-25 is Friday; 2026-12-28..2027-01-01 includes Fri 2027-01-01)
    await searchInput.fill('day-of-week:friday')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.d2, ids.d3])

    // Date range search
    await searchInput.fill('2026-12-23 - 2026-12-26')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.d1, ids.d2])

    // Semantic month, month+day, year, and negated date searches (matching Workflowy even with YYYY-MM-DD display!)
    await searchInput.fill('Dec')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.d1, ids.d2, ids.d3])
    await expect(nodeRow(page, ids.d1).locator('time.date-tag.date-match')).toHaveText('2026-12-23')

    await searchInput.fill('Jan')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.d3])

    await searchInput.fill('Dec 25, 2026')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.d2])

    await searchInput.fill('-Jan')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.d1, ids.d2])

    // Operator autocomplete for date:
    await searchInput.click()
    await searchInput.fill('date:')
    await expect(page.getByTestId('search-suggestions')).toBeVisible()
    await expect(page.getByTestId('search-suggestions').getByTestId('search-suggestion').first()).toContainText('date:')
  })

  test('date tag aligns pixel-for-pixel with caret and supports atomic arrow navigation, range deletion, and mid-line Backspace/Delete', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'a', text: 'Standup ' },
      { key: 'b', text: 'Yesterday progress line' },
    ])

    // Insert 2027-01-01 (three narrow `1`s) followed by trailing text `(`
    await setCaret(page, ids.a, 'end')
    await page.keyboard.type('2027-01-01')
    await expect(page.getByTestId('date-suggestion-popup')).toBeVisible()
    await page.keyboard.press('Tab')
    await page.keyboard.type('(')
    await expect(nodeContent(page, ids.a)).toHaveText('Standup 2027-01-01 (')
    await expect(nodeRow(page, ids.a).getByTestId('date-tag')).toHaveText('2027-01-01')

    // 1. Visual alignment: `.rich-preview` width matches `.plain-content` text width within 1px (no tabular-nums drift)
    const alignment = await nodeRow(page, ids.a).evaluate((rowEl) => {
      const plain = rowEl.querySelector<HTMLElement>('[data-testid="node-content"]')!
      const preview = rowEl.querySelector<HTMLElement>('[data-testid="rich-preview"]')!
      const plainRange = document.createRange()
      plainRange.selectNodeContents(plain)
      const previewRange = document.createRange()
      previewRange.selectNodeContents(preview)
      return {
        plainRight: plainRange.getBoundingClientRect().right,
        previewRight: previewRange.getBoundingClientRect().right,
      }
    })
    expect(Math.abs(alignment.plainRight - alignment.previewRight)).toBeLessThanOrEqual(1.0)

    const getCaret = () => page.evaluate(() => {
      const sel = window.getSelection()!
      const content = document.activeElement?.closest<HTMLElement>('[data-testid="node-content"]')!
      const r1 = document.createRange()
      r1.selectNodeContents(content)
      r1.setEnd(sel.anchorNode!, sel.anchorOffset)
      const r2 = document.createRange()
      r2.selectNodeContents(content)
      r2.setEnd(sel.focusNode!, sel.focusOffset)
      return { anchor: r1.toString().length, focus: r2.toString().length }
    })

    // 2. ArrowLeft / ArrowRight step cleanly across the entire date tag in 1 keypress
    await setCaret(page, ids.a, 18) // right after `2027-01-01`, before ` (`
    await page.keyboard.press('ArrowLeft')
    expect(await getCaret()).toEqual({ anchor: 8, focus: 8 })
    await page.keyboard.press('ArrowRight')
    expect(await getCaret()).toEqual({ anchor: 18, focus: 18 })

    // 3. Shift+ArrowLeft selects the whole date tag in 1 keypress
    await page.keyboard.press('Shift+ArrowLeft')
    expect(await getCaret()).toEqual({ anchor: 18, focus: 8 })
    await page.keyboard.press('Shift+ArrowRight')
    expect(await getCaret()).toEqual({ anchor: 18, focus: 18 })

    // 4. ArrowUp from the row below snaps out of the date interior (never traps caret inside `2027-01-01`)
    await setCaret(page, ids.b, 13)
    await page.keyboard.press('ArrowUp')
    const afterUp = await getCaret()
    expect(afterUp.anchor === 8 || afterUp.anchor === 18).toBe(true)

    // 5. Mid-line Backspace right after date tag deletes it atomically and keeps caret at offset 8 (not end of line)
    await setCaret(page, ids.a, 18)
    await page.keyboard.press('Backspace')
    await expect(nodeRow(page, ids.a).getByTestId('date-tag')).toHaveCount(0)
    await expect(nodeContent(page, ids.a)).toHaveText('Standup  (')
    expect(await getCaret()).toEqual({ anchor: 8, focus: 8 })

    // Pressing ArrowRight immediately after atomic delete must NOT get yanked back by async commit completion
    await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(150)
    expect(await getCaret()).toEqual({ anchor: 9, focus: 9 })

    // 6. Forward Delete at start of date tag deletes it atomically
    await setCaret(page, ids.b, 0)
    await page.keyboard.type('2027-01-02')
    await expect(page.getByTestId('date-suggestion-popup')).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(nodeRow(page, ids.b).getByTestId('date-tag')).toHaveText('2027-01-02')
    await setCaret(page, ids.b, 0)
    await page.keyboard.press('Delete')
    await expect(nodeRow(page, ids.b).getByTestId('date-tag')).toHaveCount(0)
    await expect(nodeContent(page, ids.b)).toHaveText(' Yesterday progress line')
    expect(await getCaret()).toEqual({ anchor: 0, focus: 0 })
  })
})
