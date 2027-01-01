import { expect, test } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeRow, setCaret } from './helpers/caret'

const IS_MAC = process.platform === 'darwin'

function localIso(offsetDays = 0): string {
  const d = new Date()
  d.setDate(d.getDate() + offsetDays)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

test.describe('Plan with Calendar (Daily Notes, Found Dates, /Move to date, Layout & Dots)', () => {
  test('Today button, sidebar Today, and Ctrl/Alt+T open Today daily note with Year -> Month -> Day breadcrumbs and friendly prefix', async ({ outlinerPage: page, seedTree }) => {
    await seedTree([{ key: 'inbox', text: 'Inbox' }])
    const todayIso = localIso(0)
    const tomorrowIso = localIso(1)

    // 1. Click top bar Today calendar icon
    const todayBtn = page.getByTestId('calendar-today-button')
    await expect(todayBtn).toBeVisible()
    await todayBtn.click()

    // Calendar bar, friendly "Today," prefix, and Today's ISO title appear
    await expect(page.getByTestId('calendar-bar')).toBeVisible()
    await expect(page.getByTestId('calendar-friendly-prefix')).toHaveText('Today,')
    await expect(page.getByTestId('page-title')).toHaveText(todayIso)
    await expect(todayBtn).toHaveAttribute('aria-pressed', 'true')

    // Breadcrumbs reflect Home > 📆 Calendar > YYYY > Mon > YYYY-MM-DD
    const crumbs = await page.getByTestId('breadcrumb-item').allTextContents()
    expect(crumbs.some(t => t.includes('Calendar'))).toBe(true)
    expect(crumbs).toContain(String(new Date().getFullYear()))

    // 2. Navigate to Tomorrow via Next day arrow -> prefix updates to "Tomorrow,"
    await page.getByTestId('calendar-next-btn').click()
    await expect(page.getByTestId('page-title')).toHaveText(tomorrowIso)
    await expect(page.getByTestId('calendar-friendly-prefix')).toHaveText('Tomorrow,')

    // 3. Toggle Friendly day names OFF in mini-calendar popover -> prefix hides
    await page.getByTestId('calendar-picker-btn').click()
    await expect(page.getByTestId('calendar-popover')).toBeVisible()
    await page.getByTestId('calendar-toggle-friendly-names').uncheck()
    await expect(page.getByTestId('calendar-friendly-prefix')).toHaveCount(0)
    await page.getByTestId('calendar-toggle-friendly-names').check()
    await expect(page.getByTestId('calendar-friendly-prefix')).toHaveText('Tomorrow,')
    await page.keyboard.press('Escape')

    // 4. Jump back to Home, then use Ctrl+T (Mac) / Alt+T (Win/Linux) to return to Today
    await page.getByTestId('breadcrumb-item').first().click()
    await expect(page.getByTestId('calendar-bar')).toHaveCount(0)
    await page.keyboard.press(IS_MAC ? 'Control+t' : 'Alt+t')
    await expect(page.getByTestId('calendar-bar')).toBeVisible()
    await expect(page.getByTestId('page-title')).toHaveText(todayIso)
    await expect(page.getByTestId('calendar-friendly-prefix')).toHaveText('Today,')

    // 5. Add a child bullet to Today, reload, and confirm persistence + Calendar dot
    await page.getByRole('button', { name: 'Add bullet' }).click()
    await expect(page.getByTestId('node-row')).toHaveCount(1)
    const createdId = await page.getByTestId('node-row').first().getAttribute('data-placement-id')
    await setCaret(page, createdId!, 'end')
    await page.keyboard.type('Morning standup notes')
    await expect.poll(async () => (await getVisibleTree(page)).some(r => r.text === 'Morning standup notes')).toBe(true)

    await page.reload()
    await expect(page.getByTestId('calendar-bar')).toBeVisible()
    await expect(page.getByTestId('page-title')).toHaveText(todayIso)
    await expect.poll(async () => (await getVisibleTree(page)).some(r => r.text === 'Morning standup notes')).toBe(true)

    // Today has a dot in both the horizontal strip and the mini-calendar grid; empty Tomorrow has no dot
    await expect(page.locator(`[data-testid="calendar-strip-day"][data-date="${todayIso}"]`)).toHaveAttribute('data-has-dot', 'true')
    await expect(page.locator(`[data-testid="calendar-strip-day"][data-date="${tomorrowIso}"]`)).toHaveAttribute('data-has-dot', 'false')

    await page.getByTestId('calendar-picker-btn').click()
    await expect(page.locator(`[data-testid="calendar-grid-day"][data-date="${todayIso}"]`)).toHaveAttribute('data-has-dot', 'true')
    await expect(page.locator(`[data-testid="calendar-grid-day"][data-date="${tomorrowIso}"]`)).toHaveAttribute('data-has-dot', 'false')
  })

  test('Found Dates surfaces externally date-tagged items inside the daily note and lets you move them in', async ({ outlinerPage: page, seedTree }) => {
    const todayIso = localIso(0)
    const ids = await seedTree([
      {
        key: 'inbox',
        text: 'Inbox',
        children: [
          { key: 'task', text: 'Design calendar screen ' },
        ],
      },
    ])

    // Attach today's date tag to the Inbox task
    await setCaret(page, ids.task, 'end')
    await page.keyboard.type(todayIso)
    await expect(page.getByTestId('date-suggestion-popup')).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(nodeRow(page, ids.task).getByTestId('date-tag')).toHaveText(todayIso)

    // Open Today's daily note -> Found Dates panel appears with Inbox breadcrumb and the task
    await page.getByTestId('calendar-today-button').click()
    await expect(page.getByTestId('calendar-bar')).toBeVisible()

    const foundSection = page.getByTestId('calendar-found-dates')
    await expect(foundSection).toBeVisible()
    await expect(foundSection).toContainText('Inbox')
    await expect(foundSection).toContainText('Design calendar screen')

    // Toggle Found Dates OFF in Calendar popover -> panel hides; toggle ON -> panel returns
    await page.getByTestId('calendar-picker-btn').click()
    await page.getByTestId('calendar-toggle-found-dates').uncheck()
    await expect(page.getByTestId('calendar-found-dates')).toHaveCount(0)
    await page.getByTestId('calendar-toggle-found-dates').check()
    await expect(page.getByTestId('calendar-found-dates')).toBeVisible()
    await page.keyboard.press('Escape')

    // Move the Found Date directly into Today's daily note
    await foundSection.getByTestId('found-date-move-btn').first().click()
    await expect.poll(async () => (await getVisibleTree(page)).some(r => r.text.includes('Design calendar screen'))).toBe(true)
    await expect(page.getByTestId('calendar-found-dates')).toHaveCount(0)
  })

  test('/Move to today, /Move to tomorrow, /Move to date, 3-dots menu, and multi-select batch move with View & Undo toast', async ({ outlinerPage: page, seedTree }) => {
    const todayIso = localIso(0)
    const tomorrowIso = localIso(1)
    const customIso = localIso(5)

    const ids = await seedTree([
      { key: 'a', text: 'Slash today item ' },
      { key: 'b', text: 'Menu tomorrow item' },
      { key: 'c', text: 'Batch item one' },
      { key: 'd', text: 'Batch item two' },
    ])

    // 1. Slash command `/move to today`
    await setCaret(page, ids.a, 'end')
    await page.keyboard.type('/move to today')
    await expect(page.getByTestId('slash-move-today')).toBeVisible()
    await page.getByTestId('slash-move-today').click()

    await expect(page.getByTestId('toast')).toContainText(`Moved to '${todayIso}'`)
    await expect(nodeRow(page, ids.a)).toHaveCount(0)

    // Click View in toast to jump to Today and verify item arrived with slash token stripped
    await page.getByTestId('toast-view-btn').click()
    await expect(page.getByTestId('page-title')).toHaveText(todayIso)
    await expect.poll(async () => (await getVisibleTree(page)).some(r => r.text === 'Slash today item')).toBe(true)

    // Return Home
    await page.getByTestId('breadcrumb-item').first().click()

    // 2. Row 3-dots menu -> Move to tomorrow
    await nodeRow(page, ids.b).hover()
    await nodeRow(page, ids.b).getByRole('button', { name: 'Node options' }).click()
    await expect(page.getByTestId('row-menu-move-tomorrow')).toBeVisible()
    await page.getByTestId('row-menu-move-tomorrow').click()
    await expect(page.getByTestId('toast')).toContainText(`Moved to '${tomorrowIso}'`)
    await expect(nodeRow(page, ids.b)).toHaveCount(0)

    // 3. Multi-select two items -> Move to date… popover -> type custom date
    await nodeRow(page, ids.c).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await nodeRow(page, ids.d).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await expect(page.getByTestId('multi-select-menu')).toBeVisible()
    await page.getByTestId('multi-select-move-date').click()
    await expect(page.getByTestId('move-to-date-popover')).toBeVisible()

    await page.getByTestId('move-to-date-input').fill(customIso)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('toast')).toContainText(`Moved 2 items to '${customIso}'`)
    await expect(nodeRow(page, ids.c)).toHaveCount(0)
    await expect(nodeRow(page, ids.d)).toHaveCount(0)

    // Click Undo in toast -> both items return to Home
    await page.getByTestId('toast-undo-btn').click()
    await expect(nodeRow(page, ids.c)).toHaveCount(1)
    await expect(nodeRow(page, ids.d)).toHaveCount(1)
  })

  test('Calendar Layout modal reorganizes hierarchy (Year-only) and Calendar popover Type date jumps cleanly', async ({ outlinerPage: page, seedTree }) => {
    await seedTree([{ key: 'note', text: 'Scratch' }])
    const todayIso = localIso(0)
    const targetIso = localIso(3)

    // Open Today (creates Year -> Month -> Day)
    await page.getByTestId('calendar-today-button').click()
    await expect(page.getByTestId('page-title')).toHaveText(todayIso)

    // Use Calendar popover Type date to jump 3 days ahead
    await page.getByTestId('calendar-picker-btn').click()
    await page.getByTestId('calendar-jump-input').fill(targetIso)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('page-title')).toHaveText(targetIso)

    // Open Calendar Layout modal and disable Month (keep Year only)
    await page.getByTestId('calendar-picker-btn').click()
    await page.getByTestId('calendar-layout-btn').click()
    await expect(page.getByTestId('calendar-layout-modal')).toBeVisible()
    await page.getByTestId('calendar-level-month').uncheck()
    await page.getByTestId('calendar-layout-save').click()
    await expect(page.getByTestId('toast')).toContainText('Calendar layout updated')

    // Breadcrumbs should now be Home > 📆 Calendar > YYYY > targetIso (4 crumbs, no Month level)
    await expect.poll(async () => (await page.getByTestId('breadcrumb-item').allTextContents()).length).toBe(4)
  })
})
