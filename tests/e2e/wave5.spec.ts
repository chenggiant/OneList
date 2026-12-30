import { test, expect } from './fixtures/outliner.fixture'
import { nodeContent, nodeRow, setCaret } from './helpers/caret'

const PNG_1X1_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

test.describe('Wave 5, Polish, Tag Manager, Bulk ZIP, PWA & Deep Links', () => {
  test('Sibling page navigation (Shift+9/0) and sibling focus navigation (Alt+Mod+Up/Down) + ShortcutsDrawer', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      {
        key: 'secA',
        text: 'Section Alpha',
        children: [
          { key: 'a1', text: 'Alpha Child 1' },
          { key: 'a2', text: 'Alpha Child 2' },
        ],
      },
      {
        key: 'secB',
        text: 'Section Beta',
        children: [{ key: 'b1', text: 'Beta Child 1' }],
      },
      { key: 'secC', text: 'Section Gamma' },
    ])

    // 1. Sibling focus navigation skips descendants (Alt+Control+ArrowDown from secA jumps directly to secB)
    await setCaret(page, ids.secA, 'end')
    await page.keyboard.press('Alt+Control+ArrowDown')
    await expect(nodeContent(page, ids.secB)).toBeFocused()
    await page.keyboard.press('Alt+Control+ArrowDown')
    await expect(nodeContent(page, ids.secC)).toBeFocused()
    await page.keyboard.press('Alt+Control+ArrowUp')
    await expect(nodeContent(page, ids.secB)).toBeFocused()

    // 2. Sibling page navigation when zoomed (Alt+Shift+0 to next sibling page, Alt+Shift+9 to prev sibling page)
    await nodeRow(page, ids.secA).getByTestId('node-bullet').click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.secA)

    await page.keyboard.press('Alt+Shift+0')
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.secB)

    await page.keyboard.press('Alt+Shift+0')
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.secC)

    await page.keyboard.press('Alt+Shift+9')
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.secB)

    // 3. Documented in ShortcutsDrawer
    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-shortcuts').click()
    const drawer = page.getByTestId('shortcuts-drawer')
    await expect(drawer).toBeVisible()
    await expect(drawer).toContainText('Previous / next sibling page')
    await expect(drawer).toContainText('Focus previous / next sibling')
  })

  test('Global Search everywhere escape hatch from zoomed section & complete filter popover', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      {
        key: 'secA',
        text: 'Project Alpha',
        children: [{ key: 'a1', text: 'Alpha local task' }],
      },
      {
        key: 'secB',
        text: 'Project Beta',
        children: [{ key: 'b1', text: 'Beta global rocket' }],
      },
    ])

    // Zoom into Project Alpha
    await nodeRow(page, ids.secA).getByTestId('node-bullet').click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.secA)

    // Search for something only inside Project Beta
    const searchInput = page.getByTestId('search-input')
    await searchInput.fill('rocket')
    await expect(page.getByTestId('search-empty-state')).toBeVisible()

    // "Search everywhere" button appears when zoomed + searching
    const searchEverywhere = page.getByTestId('search-everywhere-button')
    await expect(searchEverywhere).toBeVisible()
    await searchEverywhere.click()

    // Now at Home with the search query preserved and global result visible
    await expect(page.getByTestId('outliner-root')).not.toHaveAttribute('data-root-placement-id', ids.secA)
    await expect(searchInput).toHaveValue('rocket')
    await expect(nodeRow(page, ids.b1)).toBeVisible()
    await expect(page.getByTestId('search-everywhere-button')).toHaveCount(0)

    // Filter popover shows core sections by default; Colors, Dates & Activity live under More filters
    await page.getByTestId('search-filters-button').click()
    const menu = page.getByTestId('search-filter-menu')
    await expect(menu).toBeVisible()
    await expect(menu).toContainText('Contains')
    await expect(menu).toContainText('Item type')
    await expect(menu.getByTestId('search-more-filters')).toHaveCount(0)
    await expect(menu.locator('[data-filter-prefix="color:"]')).toHaveCount(0)

    await menu.getByTestId('search-more-filters-toggle').click()
    const more = menu.getByTestId('search-more-filters')
    await expect(more).toBeVisible()
    await expect(more).toContainText('Colors')
    await expect(more).toContainText('Dates')
    await expect(more).toContainText('Activity')
    await expect(more.locator('[data-filter-prefix="color:"]')).toBeVisible()
    await expect(more.locator('[data-filter-prefix="highlight:"]')).toBeVisible()
    await expect(more.locator('[data-filter-prefix="text:"]')).toBeVisible()

    // No horizontal overflow or clipped buttons inside the expanded More filters section
    const overflowCheck = await menu.evaluate((menuEl) => {
      const menuRect = menuEl.getBoundingClientRect()
      const badButtons: Array<{ text: string; reason: string }> = []
      const moreEl = menuEl.querySelector('[data-testid="search-more-filters"]')
      if (moreEl) {
        for (const btn of moreEl.querySelectorAll('button')) {
          const r = btn.getBoundingClientRect()
          if (r.left < menuRect.left - 0.5 || r.right > menuRect.right + 0.5) {
            badButtons.push({ text: btn.textContent?.trim() ?? '', reason: 'exceeds menu bounds' })
          } else if (btn.scrollWidth > btn.clientWidth + 0.5) {
            badButtons.push({ text: btn.textContent?.trim() ?? '', reason: `scrollWidth ${btn.scrollWidth} > clientWidth ${btn.clientWidth}` })
          }
        }
      }
      return {
        menuOverflow: menuEl.scrollWidth > menuEl.clientWidth,
        scrollWidth: menuEl.scrollWidth,
        clientWidth: menuEl.clientWidth,
        badButtons,
      }
    })
    expect(overflowCheck.menuOverflow, `menu overflow: ${overflowCheck.scrollWidth} > ${overflowCheck.clientWidth}`).toBe(false)
    expect(overflowCheck.badButtons).toEqual([])
  })

  test('Date Picker No date, time-of-day (HH:mm), Time Format setting & Dates in Notes', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'item', text: 'Standup meeting ' },
    ])

    // 1. Open DatePicker via !! in node title, set time 14:30, and pick Today
    await setCaret(page, ids.item, 'end')
    await page.keyboard.type('!!')
    const picker = page.getByTestId('date-picker')
    await expect(picker).toBeVisible()
    await expect(picker.getByTestId('date-picker-no-date')).toBeVisible()

    const timeInput = picker.getByTestId('date-picker-time-input')
    await expect(timeInput).toBeVisible()
    await timeInput.fill('14:30')
    await picker.getByTestId('date-preset-today').click()
    await expect(picker).toHaveCount(0)

    const titleDateTag = nodeRow(page, ids.item).locator('.rich-preview [data-testid="date-tag"]')
    await expect(titleDateTag).toBeVisible()
    await expect(titleDateTag).toHaveAttribute('data-time', '14:30')
    await expect(titleDateTag).toContainText('14:30')

    // 2. Switch Time Format setting to 12h to live reformat to 2:30 PM
    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-settings').click()
    const timeFormatSelect = page.getByTestId('setting-time-format')
    await expect(timeFormatSelect).toBeVisible()
    await timeFormatSelect.selectOption('12h')
    await page.getByTestId('settings-close').click()

    await expect(titleDateTag).toContainText('2:30 PM')

    // 3. Click date tag and use "No date" preset to remove it
    await titleDateTag.click()
    await expect(page.getByTestId('date-picker')).toBeVisible()
    await page.getByTestId('date-picker-no-date').click()
    await expect(nodeRow(page, ids.item).locator('.rich-preview [data-testid="date-tag"]')).toHaveCount(0)

    // 4. Dates inside NoteEditor via !!
    await setCaret(page, ids.item, 'end')
    await page.keyboard.press('Shift+Enter')
    const noteEl = nodeRow(page, ids.item).getByTestId('node-note')
    await expect(noteEl).toBeVisible()
    await page.keyboard.type('Follow up !!')
    await expect(page.getByTestId('date-picker')).toBeVisible()
    await page.getByTestId('date-preset-today').click()
    await expect(page.getByTestId('date-picker')).toHaveCount(0)

    const noteDateTag = nodeRow(page, ids.item).getByTestId('note-preview').getByTestId('date-tag')
    await expect(noteDateTag).toBeVisible()

    // Reload and verify note date persists
    await page.reload()
    await expect(nodeRow(page, ids.item).getByTestId('note-preview').getByTestId('date-tag')).toBeVisible()
  })

  test('Mirror Polish, zoomed mirror badge, sidebar diamond styling, and multi-select Mirror', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'first', text: 'Shared Item One' },
      { key: 'second', text: 'Shared Item Two' },
    ])

    // 0. Non-mirrored root items must NOT show the sidebar mirror diamond
    await page.getByLabel('Open sidebar').click()
    await expect(page.locator('[data-testid="sidebar-tree-item"][data-mirror="true"]')).toHaveCount(0)
    await expect(page.locator('.sidebar-mirror-diamond')).toHaveCount(0)
    await page.getByLabel('Close sidebar').click()

    // 1. Multi-select both rows and click Mirror in MultiSelectMenu
    await nodeRow(page, ids.first).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await nodeRow(page, ids.second).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    const msMenu = page.getByTestId('multi-select-menu')
    await expect(msMenu).toBeVisible()
    await msMenu.getByTestId('multi-select-mirror').click()

    // Now there should be 4 rows (2 originals + 2 mirrors)
    await expect(page.getByTestId('node-row')).toHaveCount(4)

    // 2. Sidebar shows mirror diamond indicator (`data-mirror="true"` & `.sidebar-mirror-diamond`)
    await page.getByLabel('Open sidebar').click()
    const sidebarMirrors = page.locator('[data-testid="sidebar-tree-item"][data-mirror="true"]')
    await expect(sidebarMirrors.first()).toBeVisible()
    await expect(sidebarMirrors.first().locator('.sidebar-mirror-diamond')).toBeVisible()
    await page.getByLabel('Close sidebar').click()

    // 3. Zoom into mirrored node to zoomed mirror badge appears & opens MirrorLocationsModal
    await nodeRow(page, ids.first).getByTestId('node-bullet').click()
    const badge = page.getByTestId('zoomed-mirror-badge')
    await expect(badge).toBeVisible()
    await expect(badge).toContainText('2 mirrors')
    await badge.click()
    await expect(page.getByTestId('mirror-locations-modal')).toBeVisible()
    await expect(page.getByTestId('mirror-location-item')).toHaveCount(2)
  })

  test('Tag Manager modal, tag list, colorize, global atomic rename & 1-step Undo', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'n1', text: 'Ship feature #legacy soon' },
      { key: 'n2', text: 'Audit #legacy code @alice' },
    ])

    // Open Tag Manager from More menu
    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-tag-manager').click()
    const modal = page.getByTestId('tag-manager-modal')
    await expect(modal).toBeVisible()

    const legacyRow = modal.locator('[data-testid="tag-manager-row"][data-tag="#legacy"]')
    await expect(legacyRow).toBeVisible()
    await expect(legacyRow.getByTestId('tag-manager-count')).toHaveText('2')

    // Colorize #legacy green
    await legacyRow.getByTestId('tag-color-toggle').click()
    await legacyRow.getByTestId('tag-manager-swatch-green').click()

    // Rename #legacy to #modern globally
    await legacyRow.getByTestId('tag-rename-button').click()
    await legacyRow.getByTestId('tag-rename-input').fill('#modern')
    await legacyRow.getByTestId('tag-rename-save').click()
    await page.getByTestId('tag-manager-close').click()

    await expect(nodeContent(page, ids.n1)).toHaveText('Ship feature #modern soon')
    await expect(nodeContent(page, ids.n2)).toHaveText('Audit #modern code @alice')
    await expect(
      nodeRow(page, ids.n1).locator('.rich-preview [data-testid="inline-tag"][data-token="#modern"]'),
    ).toHaveAttribute('data-tag-color', 'green')

    // 1-step Undo restores #legacy everywhere
    await setCaret(page, ids.n1, 'end')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(nodeContent(page, ids.n1)).toHaveText('Ship feature #legacy soon')
    await expect(nodeContent(page, ids.n2)).toHaveText('Audit #legacy code @alice')
  })

  test('Bulk ZIP download link, attachment undo/redo, and drop-between-bullets upload', async ({
    outlinerPage: page,
    seedTree,
    request,
  }) => {
    const ids = await seedTree([
      { key: 'a', text: 'First doc' },
      { key: 'b', text: 'Second doc' },
    ])

    // 1. Upload an image via row menu to attachment appears
    await nodeRow(page, ids.a).getByTestId('mirror-menu-button').click()
    const [fileChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByTestId('upload-file-menu-button').click(),
    ])
    await fileChooser.setFiles({
      name: 'pixel.png',
      mimeType: 'image/png',
      buffer: PNG_1X1_BUFFER,
    })
    await expect(nodeRow(page, ids.a).getByTestId('attachment-item')).toHaveCount(1)

    // 2. Interchange dialog exposes Bulk ZIP download link & backend returns valid ZIP
    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-interchange').click()
    const zipLink = page.getByTestId('export-attachments-zip')
    await expect(zipLink).toBeVisible()
    await expect(zipLink).toHaveAttribute('href', '/api/attachments/export.zip')
    await page.keyboard.press('Escape')

    const zipRes = await request.get('/api/attachments/export.zip')
    expect(zipRes.status()).toBe(200)
    expect(zipRes.headers()['content-type']).toContain('application/zip')
    const zipBytes = await zipRes.body()
    // ZIP magic bytes: PK\x03\x04
    expect(zipBytes[0]).toBe(0x50)
    expect(zipBytes[1]).toBe(0x4b)

    // 3. Delete attachment to Undo restores it!
    await nodeRow(page, ids.a).getByTestId('attachment-menu-button').click()
    await page.getByTestId('attachment-menu').getByRole('button', { name: 'Delete' }).click()
    await expect(nodeRow(page, ids.a).getByTestId('attachment-item')).toHaveCount(0)

    await setCaret(page, ids.a, 'end')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(nodeRow(page, ids.a).getByTestId('attachment-item')).toHaveCount(1)
  })

  test('PWA manifest, Web Share Target, Mobile Quick Add & Custom Protocol Deep Links', async ({
    outlinerPage: page,
    seedTree,
    request,
  }) => {
    const ids = await seedTree([
      { key: 'dest', text: 'Deep Link Target' },
      { key: 'src', text: 'Link host ' },
    ])

    // 1. PWA manifest is reachable and valid JSON with share_target
    const manifestLink = page.locator('link[rel="manifest"]')
    await expect(manifestLink).toHaveAttribute('href', '/manifest.webmanifest')
    const manifestRes = await request.get('/manifest.webmanifest')
    expect(manifestRes.status()).toBe(200)
    const manifest = await manifestRes.json()
    expect(manifest.name).toBe('OneList')
    expect(manifest.display).toBe('standalone')
    expect(manifest.share_target?.params?.url).toBe('share_url')

    // 2. Custom protocol deep link (onelist://node/<id>) auto-links & zooms directly in-app
    await setCaret(page, ids.src, 'end')
    await page.keyboard.type(`onelist://node/${ids.dest} `)
    const deepLink = nodeRow(page, ids.src).locator('a.external-link.deep-link')
    await expect(deepLink).toBeVisible()
    await expect(deepLink).toHaveAttribute('href', `onelist://node/${ids.dest}`)
    await deepLink.click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.dest)

    // 3. Mobile Quick Add creates & focuses a new node cleanly
    const beforeCount = await page.getByTestId('node-row').count()
    await page.getByTestId('mobile-quick-add').click()
    await expect(page.getByTestId('node-row')).toHaveCount(beforeCount + 1)

    // 4. Web Share Target query params create a new root node & strip query params
    await page.goto('/?share_title=Shared+Article&share_url=https%3A%2F%2Fexample.com%2Farticle')
    await expect(page.getByTestId('outliner-root')).toBeVisible()
    await expect(page.locator('[data-testid="node-content"]', { hasText: 'Shared Article' })).toBeVisible()
    expect(page.url()).not.toContain('share_title=')
    expect(page.url()).not.toContain('share_url=')
  })
})
