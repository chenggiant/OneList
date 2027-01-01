import { test, expect, type Page } from './fixtures/outliner.fixture'
import { nodeContent, nodeRow, setCaret } from './helpers/caret'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

async function activeSummary(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body || el === document.documentElement) {
      return { lost: true, tag: el?.tagName ?? 'NONE', testId: '', invisible: false, hasFocusRing: false, unlabeled: false }
    }
    const cs = getComputedStyle(el)
    let invisible = false
    for (let cur: Element | null = el; cur && cur !== document.body; cur = cur.parentElement) {
      if (parseFloat(getComputedStyle(cur).opacity) < 0.05) {
        invisible = true
        break
      }
    }
    const hasOutline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0
    const hasRingShadow = cs.boxShadow !== 'none' && cs.boxShadow.includes('px')
    const isEditable = el.matches('input, textarea, [contenteditable="true"]')
    const text = (el.textContent || '').trim()
    const ariaLabel = el.getAttribute('aria-label') || ''
    const title = el.getAttribute('title') || ''
    const isBtnOrLink = el.tagName === 'BUTTON' || el.tagName === 'A' || el.getAttribute('role') === 'button'
    return {
      lost: false,
      tag: el.tagName,
      testId: el.getAttribute('data-testid') || '',
      ariaLabel,
      invisible,
      hasFocusRing: hasOutline || hasRingShadow || isEditable,
      unlabeled: isBtnOrLink && !text && !ariaLabel && !title,
    }
  })
}

async function assertContainerTabTrap(page: Page, selector: string, steps = 12) {
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press('Tab')
    const state = await page.evaluate((sel) => {
      const container = document.querySelector(sel)
      const active = document.activeElement
      if (!active || active === document.body) return { inside: false, lost: true, invisible: false, hasRing: false, unlabeled: false }
      const cs = getComputedStyle(active)
      let invisible = false
      for (let cur: Element | null = active; cur && cur !== document.body; cur = cur.parentElement) {
        if (parseFloat(getComputedStyle(cur).opacity) < 0.05) {
          invisible = true
          break
        }
      }
      const isEditable = active.matches('input, textarea, [contenteditable="true"]')
      const hasRing = isEditable || (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow !== 'none' && cs.boxShadow.includes('px'))
      const isBtn = active.tagName === 'BUTTON' || active.tagName === 'A' || active.getAttribute('role') === 'button'
      const unlabeled = isBtn && !(active.textContent || '').trim() && !active.getAttribute('aria-label') && !active.getAttribute('title')
      return {
        inside: Boolean(container && container.contains(active)),
        lost: false,
        invisible,
        hasRing,
        unlabeled,
      }
    }, selector)
    expect(state.lost, `Step ${i + 1} in ${selector}: focus lost to body`).toBe(false)
    expect(state.inside, `Step ${i + 1} in ${selector}: Tab escaped container`).toBe(true)
    expect(state.invisible, `Step ${i + 1} in ${selector}: focused element is invisible`).toBe(false)
    expect(state.hasRing, `Step ${i + 1} in ${selector}: focused element lacks visible focus ring`).toBe(true)
    expect(state.unlabeled, `Step ${i + 1} in ${selector}: focused button/link lacks accessible label`).toBe(false)
  }
}

test.describe('Keyboard-only accessibility and focus management', () => {
  test('tabbing through Home, Sidebar, and hover-revealed row controls never lands on invisible or ringless controls', async ({ outlinerPage: page, seedTree }) => {
    await seedTree([
      { key: 'parent', text: 'Parent item #work', children: [{ key: 'child', text: 'Child item' }] },
      { key: 'heading', text: 'Heading item', layoutMode: 'h2' },
    ])

    // Open sidebar via keyboard
    await page.locator('button[aria-label="Open sidebar"]').focus()
    await page.keyboard.press('Enter')

    // Tab across sidebar, topbar, and outline rows (including hover-revealed gutter controls)
    await page.locator('aside button, aside a').first().focus()
    for (let i = 0; i < 45; i++) {
      await page.keyboard.press('Tab')
      const active = await activeSummary(page)
      expect(active.lost, `Tab step ${i + 1}: focus lost to body`).toBe(false)
      expect(active.invisible, `Tab step ${i + 1} (${active.tag}[${active.testId}]): invisible opacity`).toBe(false)
      expect(active.hasFocusRing, `Tab step ${i + 1} (${active.tag}[${active.testId}]): missing focus ring`).toBe(true)
      expect(active.unlabeled, `Tab step ${i + 1} (${active.tag}[${active.testId}]): missing label`).toBe(false)
    }

    // Inline tag color trigger is a real <button> (not a <span role="button">)
    const tagTrigger = page.getByTestId('tag-color-trigger').first()
    expect(await tagTrigger.evaluate(el => el.tagName)).toBe('BUTTON')
  })

  test('menus, modals, and drawers enter focus, trap Tab, submit via keyboard, and restore focus on Escape', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'a', text: 'Alpha item #focus' },
      { key: 'b', text: 'Beta destination' },
    ])

    // 1. Topbar More menu: Enter focuses first item, Tab stays trapped, Escape returns to trigger
    await page.getByTestId('more-menu-button').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('more-menu')).toBeVisible()
    expect((await activeSummary(page)).testId).toBe('more-menu-settings')
    await assertContainerTabTrap(page, '[data-testid="more-menu"]', 8)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('more-menu')).toBeHidden()
    expect((await activeSummary(page)).testId).toBe('more-menu-button')

    // 2. Settings modal opened from More menu: traps Tab, Escape restores focus to More button (not body)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter') // first item is Settings
    await expect(page.getByTestId('settings-modal')).toBeVisible()
    await assertContainerTabTrap(page, '[data-testid="settings-modal"]', 15)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('settings-modal')).toBeHidden()
    expect((await activeSummary(page)).testId).toBe('more-menu-button')

    // 3. Interchange (Import & Export) modal: traps Tab, Escape restores focus (not body)
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('interchange-dialog')).toBeVisible()
    await assertContainerTabTrap(page, '[data-testid="interchange-dialog"]', 10)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('interchange-dialog')).toBeHidden()
    expect((await activeSummary(page)).testId).toBe('more-menu-button')

    // 4. Tag Manager modal: traps Tab, Escape restores focus to More button (not body)
    await page.getByTestId('more-menu-button').focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tag-manager-modal')).toBeVisible()
    await assertContainerTabTrap(page, '[data-testid="tag-manager-modal"]', 10)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('tag-manager-modal')).toBeHidden()
    expect((await activeSummary(page)).testId).toBe('more-menu-button')

    // 5. Shortcuts Drawer: traps Tab (never escapes to background), Escape restores focus
    await page.keyboard.press(`${MOD}+/`)
    await expect(page.getByTestId('shortcuts-drawer')).toBeVisible()
    await assertContainerTabTrap(page, '[data-testid="shortcuts-drawer"]', 6)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('shortcuts-drawer')).toBeHidden()
    expect((await activeSummary(page)).lost).toBe(false)

    // 6. Search filter menu: focuses first control, traps Tab, Escape returns to filter button (not body)
    await page.getByTestId('search-filters-button').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('search-filter-menu')).toBeVisible()
    await assertContainerTabTrap(page, '[data-testid="search-filter-menu"]', 10)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('search-filter-menu')).toBeHidden()
    expect((await activeSummary(page)).testId).toBe('search-filters-button')

    // 7. Row 3-dots menu: Enter focuses inside menu, Tab traps inside menu, Move picker traps Tab & restores focus
    const dotsBtn = nodeRow(page, ids.a).getByTestId('mirror-menu-button')
    await dotsBtn.focus()
    expect((await activeSummary(page)).invisible).toBe(false)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('mirror-menu')).toBeVisible()
    await assertContainerTabTrap(page, '[data-testid="mirror-menu"]', 10)
    await page.getByTestId('row-menu-move').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('move-picker')).toBeVisible()
    await assertContainerTabTrap(page, '[data-testid="move-picker"]', 8)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('move-picker')).toBeHidden()
    expect((await activeSummary(page)).testId).toBe('mirror-menu-button')

    // 8. Date Picker popover: labeled switch, traps Tab, submits with Enter, restores caret
    await setCaret(page, ids.a, 'end')
    await page.keyboard.type(' !!')
    await expect(page.getByTestId('date-picker')).toBeVisible()
    await assertContainerTabTrap(page, '[data-testid="date-picker"]', 16)
    await page.getByTestId('date-picker-input').focus()
    await page.getByTestId('date-picker-input').fill('2027-01-15')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('date-picker')).toBeHidden()
    await expect(nodeRow(page, ids.a).getByTestId('date-tag')).toHaveText('2027-01-15')
    expect((await activeSummary(page)).testId).toBe('node-content')

    // 9. Calendar Today -> Calendar popover -> Calendar Layout modal restores focus cleanly
    await page.getByTestId('calendar-today-button').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('calendar-bar')).toBeVisible()
    await page.getByTestId('calendar-picker-btn').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('calendar-popover')).toBeVisible()
    await assertContainerTabTrap(page, '[data-testid="calendar-popover"]', 12)
    await page.getByTestId('calendar-layout-btn').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('calendar-layout-modal')).toBeVisible()
    await assertContainerTabTrap(page, '[data-testid="calendar-layout-modal"]', 10)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('calendar-layout-modal')).toBeHidden()
    expect((await activeSummary(page)).testId).toBe('calendar-picker-btn')
  })

  test('code block gutter region fold buttons are keyboard reachable without tabindex hacks', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'code', text: '' }])
    await setCaret(page, ids.code, 0)
    await page.keyboard.type('```')
    const row = nodeRow(page, ids.code)
    await expect(row).toHaveAttribute('data-node-type', 'code-block')
    await page.keyboard.type('function demo() {')
    await page.keyboard.press('Enter')
    await page.keyboard.type('  const x = 1')
    await page.keyboard.press('Enter')
    await page.keyboard.type('  return x')
    await page.keyboard.press('Enter')
    await page.keyboard.type('}')

    const gutterBtn = row.locator('[data-testid="code-fold-gutter-btn"][data-fold-line="0"]')
    await expect(gutterBtn).toBeAttached()
    expect(await gutterBtn.getAttribute('tabindex')).toBeNull()

    await gutterBtn.focus()
    expect((await activeSummary(page)).invisible).toBe(false)
    await page.keyboard.press('Enter')
    await expect(row.getByTestId('code-folded-view')).toBeVisible()

    // Unfold via keyboard on the real fold pill button
    const pill = row.getByTestId('code-fold-pill')
    expect(await pill.evaluate(el => el.tagName)).toBe('BUTTON')
    await pill.focus()
    await page.keyboard.press('Enter')
    await expect(row.getByTestId('code-folded-view')).toHaveCount(0)
  })
})
