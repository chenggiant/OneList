import { test, expect } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'

const PNG_1X1_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

const MINIMAL_PDF_BUFFER = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 200 200]/Parent 2 0 R>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000052 00000 n \n0000000101 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n163\n%%EOF\n',
  'utf-8',
)

test.describe('Wave 4, Rich Notes, Advanced Search, Sidebar, JumpTo Shortcuts, Dates, Files & Multi-Pane', () => {
  test('Rich notes, zoomed page header, tag autocomplete in notes/header, and left-aligned tag color trigger', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'target', text: 'Target Spec #p1' },
      { key: 'noteHost', text: 'Roadmap #p1' },
    ])

    // 1. Left-aligned tag color hover trigger on node title tag
    const titleTag = nodeRow(page, ids.noteHost).locator('.rich-preview [data-testid="inline-tag"]').first()
    await titleTag.hover()
    const trigger = titleTag.getByTestId('tag-color-trigger')
    await expect(trigger).toBeVisible()
    const tagBox = await titleTag.boundingBox()
    const trigBox = await trigger.boundingBox()
    expect(tagBox).not.toBeNull()
    expect(trigBox).not.toBeNull()
    expect(trigBox!.x + trigBox!.width).toBeLessThanOrEqual(tagBox!.x + 6)
    await trigger.click()
    await expect(page.getByTestId('tag-color-menu')).toBeVisible()
    await page.getByTestId('tag-color-blue').click()
    await expect(titleTag).toHaveAttribute('data-tag-color', 'blue')

    // 2. Open note with Shift+Enter, type text, format via SelectionToolbar + auto-link external URL + [[ internal link + #tag autocomplete
    await setCaret(page, ids.noteHost, 'end')
    await page.keyboard.press('Shift+Enter')
    const noteEl = nodeRow(page, ids.noteHost).getByTestId('node-note')
    await expect(noteEl).toBeVisible()
    await page.keyboard.type('Review details')
    await noteEl.evaluate((el: HTMLTextAreaElement) => {
      el.focus()
      el.setSelectionRange(0, 6) // "Review"
      document.dispatchEvent(new Event('selectionchange'))
    })
    const toolbar = page.getByTestId('selection-toolbar')
    await expect(toolbar).toBeVisible()
    await toolbar.getByTestId('format-bold').click()
    await expect(nodeRow(page, ids.noteHost).getByTestId('note-preview').locator('b')).toHaveText('Review')

    // Type space + URL + space inside note to auto-links external URL
    await noteEl.evaluate((el: HTMLTextAreaElement) => {
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    })
    await page.keyboard.type(' https://example.com/spec ')
    await expect(nodeRow(page, ids.noteHost).getByTestId('note-preview').locator('a.external-link')).toHaveAttribute(
      'href',
      'https://example.com/spec',
    )

    // Type [[Target in note to InternalLinkPicker inserts internal link
    await page.keyboard.type('[[Target')
    await expect(page.getByTestId('internal-link-picker')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('internal-link-picker')).toHaveCount(0)
    await expect(nodeRow(page, ids.noteHost).getByTestId('note-preview').locator('[data-testid="internal-link"]')).toBeVisible()

    // Type #p in note to EditorSuggestions autocomplete inserts #p1
    await page.keyboard.type(' #p')
    const suggestions = nodeRow(page, ids.noteHost).getByTestId('editor-suggestions')
    await expect(suggestions).toBeVisible()
    await expect(suggestions).toContainText('#p1')
    await page.keyboard.press('Enter')
    await expect(noteEl).toHaveValue(/#p1/)

    // Reload and verify rich note formatting & links persist
    await page.reload()
    const reloadedNotePreview = nodeRow(page, ids.noteHost).getByTestId('note-preview')
    await expect(reloadedNotePreview.locator('b')).toHaveText('Review')
    await expect(reloadedNotePreview.locator('a.external-link')).toHaveAttribute('href', 'https://example.com/spec')
    await expect(reloadedNotePreview.locator('[data-testid="internal-link"]')).toBeVisible()
    await expect(reloadedNotePreview.locator('[data-testid="inline-tag"]').first()).toHaveAttribute('data-tag-color', 'blue')

    // 3. Zoom into noteHost to Zoomed Page Header renders rich title & rich note with colored tag & SelectionToolbar
    await nodeRow(page, ids.noteHost).getByTestId('node-bullet').click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.noteHost)
    const pageTitlePreview = page.getByTestId('page-title-preview')
    await expect(pageTitlePreview.locator('[data-testid="inline-tag"]')).toHaveAttribute('data-tag-color', 'blue')
    const pageNotePreview = page.getByTestId('page-note-preview')
    await expect(pageNotePreview.locator('b')).toHaveText('Review')
    await expect(pageNotePreview.locator('a.external-link')).toHaveAttribute('href', 'https://example.com/spec')

    // Format zoomed page title via SelectionToolbar
    const pageTitleEl = page.getByTestId('page-title')
    await pageTitleEl.evaluate((el: HTMLElement) => {
      el.focus()
      const textNode = el.firstChild
      if (textNode && textNode.nodeType === Node.TEXT_NODE) {
        const range = document.createRange()
        range.setStart(textNode, 0)
        range.setEnd(textNode, 7) // "Roadmap"
        const sel = window.getSelection()
        sel?.removeAllRanges()
        sel?.addRange(range)
        document.dispatchEvent(new Event('selectionchange'))
      }
    })
    await expect(page.getByTestId('selection-toolbar')).toBeVisible()
    await page.getByTestId('selection-toolbar').getByTestId('format-bold').click()
    await expect(pageTitlePreview.locator('b')).toHaveText('Roadmap')
  })

  test('text:, highlight:, color:, has:link, has:video, and in:backlink: search operators', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'styled', text: 'Important bold red highlighted item' },
      { key: 'tagged', text: 'Tagged task #bluecat' },
      { key: 'linked', text: 'Check docs ' },
      { key: 'video', text: 'Demo https://www.youtube.com/watch?v=dQw4w9WgXcQ ' },
      { key: 'target', text: 'Architecture Doc' },
      { key: 'referrer', text: 'Sprint review references ' },
      { key: 'plain', text: 'Plain unstyled bullet' },
    ])

    // Apply bold + text red + highlight yellow to `styled`
    const styledContent = nodeContent(page, ids.styled)
    await styledContent.click()
    await styledContent.evaluate((el: HTMLElement) => {
      const textNode = el.firstChild!
      const range = document.createRange()
      range.setStart(textNode, 10)
      range.setEnd(textNode, 14) // "bold"
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
    })
    await page.getByTestId('format-bold').click()
    await page.getByTestId('format-color-toggle').click()
    await page.getByTestId('color-swatch-text-red').click()
    await page.getByTestId('color-swatch-highlight-yellow').click()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('selection-toolbar')).toHaveCount(0)

    // Colorize #bluecat blue
    const blueTag = nodeRow(page, ids.tagged).locator('[data-testid="inline-tag"]').first()
    await blueTag.hover()
    await blueTag.getByTestId('tag-color-trigger').click()
    await page.getByTestId('tag-color-blue').click()

    // Add external link to `linked`
    await setCaret(page, ids.linked, 'end')
    await page.keyboard.type('https://example.com ')

    // Add internal [[Architecture Doc]] link in `referrer` so `target` has an incoming backlink from "Sprint review"
    await setCaret(page, ids.referrer, 'end')
    await page.keyboard.type('[[Architecture')
    await expect(page.getByTestId('internal-link-picker')).toBeVisible()
    await page.keyboard.press('Enter')
    await page.waitForTimeout(250) // allow backlinks debounce to refresh

    const search = page.getByTestId('search-input')

    // text:bold and -text:bold
    await search.fill('text:bold')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.styled])

    await search.fill('text:red')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.styled])

    await search.fill('highlight:yellow')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.styled])

    // color:blue matches colored tag #bluecat; color:red matches text color red
    await search.fill('color:blue')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.tagged])

    await search.fill('color:red')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.styled])

    // has:link matches linked, video (YouTube URL), and referrer (internal link)
    await search.fill('has:link')
    await expect.poll(async () => {
      const visible = (await getVisibleTree(page)).map(r => r.placementId)
      return [ids.linked, ids.video, ids.referrer].every(id => visible.includes(id)) && !visible.includes(ids.plain)
    }).toBe(true)

    // has:video matches only video
    await search.fill('has:video')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.video])

    // in:backlink:sprint matches Architecture Doc (`target`)
    await search.fill('in:backlink:sprint')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.target])

    // Verify backend /api/search agrees with frontend
    const apiRes = await page.request.get('/api/search?q=' + encodeURIComponent('in:backlink:sprint'))
    expect(apiRes.ok()).toBe(true)
    const apiBody = (await apiRes.json()) as { hits: string[] }
    expect(apiBody.hits).toEqual([ids.target])

    await search.fill('')
  })

  test('Sidebar Ctrl+L/Alt+L toggle, desktop reload persistence, mobile closed default, and inline hover + child creation', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'projects', text: 'Projects' },
      { key: 'inbox', text: 'Inbox', children: [{ key: 'inboxItem', text: 'Triage mail' }] },
    ])

    await page.setViewportSize({ width: 1280, height: 800 })
    const sidebar = page.locator('aside.wf-sidebar')
    await expect(sidebar).toHaveAttribute('aria-hidden', 'true')

    // Ctrl+L opens sidebar on desktop
    await page.keyboard.press('Control+l')
    await expect(sidebar).toHaveAttribute('aria-hidden', 'false')
    await expect(page.locator('div.app')).toHaveClass(/open/)

    // Reload keeps sidebar open on desktop
    await page.reload()
    await expect(page.locator('aside.wf-sidebar')).toHaveAttribute('aria-hidden', 'false')

    // Zoom into Inbox, then hover Projects in sidebar and click + to create child without changing zoomed root
    await nodeRow(page, ids.inbox).getByTestId('node-bullet').click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.inbox)

    // Sidebar stays independent of main-canvas zoom (Inbox is NOT auto-expanded in sidebar)
    const inboxSidebarRow = page.locator(`[data-testid="sidebar-tree-item"][data-placement-id="${ids.inbox}"]`)
    await expect(inboxSidebarRow).toHaveAttribute('data-collapsed', 'true')
    await expect(page.getByTestId('sidebar-tree')).not.toContainText('Triage mail')

    const projectsSidebarRow = page.locator(`[data-testid="sidebar-tree-item"][data-placement-id="${ids.projects}"]`)
    await projectsSidebarRow.hover()
    await projectsSidebarRow.getByTestId('sidebar-add-child').click()
    const inlineInput = page.getByTestId('sidebar-inline-create-input')
    await expect(inlineInput).toBeVisible()
    await inlineInput.fill('Launch plan')
    await inlineInput.press('Enter')
    await expect(inlineInput).toHaveCount(0)

    // Root remained zoomed on Inbox while Launch plan appeared under Projects in sidebar
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.inbox)
    await expect(page.getByTestId('sidebar-tree')).toContainText('Launch plan')

    // Sidebar expand state persists independently across reload
    await page.reload()
    await expect(page.getByTestId('sidebar-tree')).toContainText('Launch plan')
    await expect(page.locator(`[data-testid="sidebar-tree-item"][data-placement-id="${ids.inbox}"]`)).toHaveAttribute('data-collapsed', 'true')

    // Escape cancels inline creation without mutating
    await projectsSidebarRow.hover()
    await projectsSidebarRow.getByTestId('sidebar-add-child').click()
    await page.getByTestId('sidebar-inline-create-input').fill('Cancelled draft')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('sidebar-tree')).not.toContainText('Cancelled draft')

    // Mobile viewport loads closed even though desktop saved open=true
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await expect(page.locator('aside.wf-sidebar')).toHaveAttribute('aria-hidden', 'true')

    // Restore desktop viewport & close sidebar cleanly with Alt+L
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.reload()
    await expect(page.locator('aside.wf-sidebar')).toHaveAttribute('aria-hidden', 'false')
    await page.keyboard.press('Alt+l')
    await expect(page.locator('aside.wf-sidebar')).toHaveAttribute('aria-hidden', 'true')
  })

  test('Drag-and-drop reordering of Starred entries persists across reload and JumpTo', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'a', text: 'Alpha Page' },
      { key: 'b', text: 'Beta Page' },
      { key: 'c', text: 'Gamma Page' },
    ])

    // Star A, B, C in order
    for (const pid of [ids.a, ids.b, ids.c]) {
      await nodeRow(page, pid).getByTestId('node-bullet').click()
      await page.getByTestId('star-page-button').click()
      await page.locator('[data-testid="breadcrumb-item"]').first().click()
    }

    await page.getByRole('button', { name: 'Open sidebar' }).click()
    const starredItems = page.locator('[data-testid="sidebar-starred"] [data-testid="starred-item"]')
    await expect(starredItems).toHaveCount(3)
    await expect(starredItems.nth(0)).toContainText('Alpha Page')
    await expect(starredItems.nth(2)).toContainText('Gamma Page')

    // Drag Gamma Page above Alpha Page
    const boxA = await starredItems.nth(0).boundingBox()
    const boxC = await starredItems.nth(2).boundingBox()
    expect(boxA && boxC).toBeTruthy()
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/starred/reorder') && r.status() === 200),
      starredItems.nth(2).dragTo(starredItems.nth(0), {
        targetPosition: { x: boxA!.width / 2, y: 2 },
      }),
    ])

    await expect(starredItems.nth(0)).toContainText('Gamma Page')
    await expect(starredItems.nth(1)).toContainText('Alpha Page')
    await expect(starredItems.nth(2)).toContainText('Beta Page')

    // Reload and verify persisted order
    await page.reload()
    const reloadedStarred = page.locator('[data-testid="sidebar-starred"] [data-testid="starred-item"]')
    await expect(reloadedStarred.nth(0)).toContainText('Gamma Page')
    await expect(reloadedStarred.nth(1)).toContainText('Alpha Page')
    await expect(reloadedStarred.nth(2)).toContainText('Beta Page')

    // JumpTo lists starred items in the new custom order
    await page.keyboard.press('Control+k')
    const jumpOptions = page.getByTestId('quick-jump-option')
    await expect(jumpOptions.nth(0)).toContainText('Gamma Page')
    await expect(jumpOptions.nth(1)).toContainText('Alpha Page')
    await expect(jumpOptions.nth(2)).toContainText('Beta Page')
    await page.keyboard.press('Escape')
  })

  test('Custom JumpTo shortcuts via JumpTo hover, /shortcut slash command, and search-box button', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'weekly', text: 'Weekly meeting' },
      { key: 'reading', text: 'Reading list' },
      { key: 'work', text: 'Work', children: [{ key: 'urgent', text: 'Fix prod #urgent' }] },
    ])

    // 1. Add shortcut `wm` from JumpTo hover button
    await page.keyboard.press('Control+k')
    await page.getByTestId('quick-jump-input').fill('Weekly')
    const weeklyOpt = page.getByTestId('quick-jump-option').first()
    await weeklyOpt.hover()
    await page.getByTestId('jumpto-add-shortcut').first().click()
    await page.getByTestId('jumpto-shortcut-input').fill('wm')
    await page.getByTestId('jumpto-shortcut-save').click()
    await expect(page.getByTestId('jumpto-shortcut-badge')).toContainText('wm')
    await page.keyboard.press('Escape')

    // Navigate via `wm` in JumpTo
    await page.keyboard.press('Control+k')
    await page.getByTestId('quick-jump-input').fill('wm')
    await expect(page.getByTestId('quick-jump-option').first()).toContainText('Weekly meeting')
    await page.getByTestId('quick-jump-input').press('Enter')
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.weekly)
    await page.locator('[data-testid="breadcrumb-item"]').first().click()

    // 2. Add shortcut `rd` via /shortcut slash command
    await setCaret(page, ids.reading, 'end')
    await page.keyboard.type(' /shortcut')
    await expect(page.getByTestId('slash-shortcut')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('shortcut-prompt-modal')).toBeVisible()
    await page.getByTestId('shortcut-prompt-input').fill('rd')
    await page.getByTestId('shortcut-prompt-save').click()
    await expect(page.getByTestId('shortcut-prompt-modal')).toHaveCount(0)
    await expect(nodeContent(page, ids.reading)).toHaveText('Reading list')

    // Navigate via `rd` in JumpTo
    await page.keyboard.press('Control+k')
    await page.getByTestId('quick-jump-input').fill('rd')
    await page.getByTestId('quick-jump-input').press('Enter')
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.reading)

    // 3. Add search shortcut `urg` while zoomed into Work searching #urgent
    await page.locator('[data-testid="breadcrumb-item"]').first().click()
    await nodeRow(page, ids.work).getByTestId('node-bullet').click()
    await page.getByTestId('search-input').fill('#urgent')
    await page.getByTestId('search-shortcut-button').click()
    await expect(page.getByTestId('shortcut-prompt-modal')).toBeVisible()
    await page.getByTestId('shortcut-prompt-input').fill('urg')
    await page.getByTestId('shortcut-prompt-save').click()
    await expect(page.getByTestId('shortcut-prompt-modal')).toHaveCount(0)

    // Reload, go Home, clear search, then trigger `urg` from JumpTo to jumps to Work + #urgent
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/shortcuts') && r.status() === 200),
      page.goto('/'),
    ])
    await page.getByTestId('outliner-root').waitFor({ state: 'visible' })
    await page.keyboard.press('Control+k')
    const jumpInput = page.getByTestId('quick-jump-input')
    await jumpInput.click()
    await jumpInput.fill('urg')
    await expect(page.getByTestId('quick-jump-option').first()).toContainText('urg')
    await jumpInput.press('Enter')
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.work)
    await expect(page.getByTestId('search-input')).toHaveValue('#urgent')
  })

  test('Date format live reformatting, Week Start Sunday/Monday sync, and Found Dates', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'd1', text: 'Holiday ' },
      { key: 'd2', text: 'Sprint ' },
    ])

    // Insert date tag 2026-12-25 via !! DatePicker
    await setCaret(page, ids.d1, 'end')
    await page.keyboard.type('!!')
    await expect(page.getByTestId('date-picker')).toBeVisible()
    await expect(page.getByTestId('date-picker-weekdays')).toHaveAttribute('data-week-start', 'sunday')
    await page.getByTestId('date-picker-input').fill('2026-12-25')
    await page.getByTestId('date-picker-input').press('Enter')
    await expect(nodeRow(page, ids.d1).getByTestId('date-tag')).toHaveText('2026-12-25')

    // Verify Found Dates API returns 2026-12-25
    const foundRes = await page.request.get('/api/dates/found?from=2026-12-01&to=2026-12-31')
    expect(foundRes.ok()).toBe(true)
    const foundBody = (await foundRes.json()) as { dates: Array<{ placementId: string; date: string }> }
    expect(foundBody.dates.some(item => item.placementId === ids.d1 && item.date === '2026-12-25')).toBe(true)

    // Switch Date Format via DatePicker Format dropdown to `ddd, MMM D, YYYY` to live reformats to Fri, Dec 25, 2026
    await nodeRow(page, ids.d1).getByTestId('date-tag').click()
    await expect(page.getByTestId('date-picker')).toBeVisible()
    await expect(page.getByTestId('found-dates-list')).toContainText('Holiday')
    await page.getByTestId('date-picker-format-select').selectOption('ddd, MMM D, YYYY')
    await page.keyboard.press('Escape')
    await expect(nodeRow(page, ids.d1).getByTestId('date-tag')).toHaveText('Fri, Dec 25, 2026')
    await expect(nodeRow(page, ids.d1).getByTestId('date-tag')).toHaveAttribute('data-date', '2026-12-25')

    // Semantic search `date:2026-12-25` still matches after reformat
    await page.getByTestId('search-input').fill('date:2026-12-25')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.d1])
    await page.getByTestId('search-clear').click()

    // Open Settings to switch Week Start to Monday to verify DatePicker calendar headers switch to Mo..Su
    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-settings').click()
    await expect(page.getByTestId('setting-date-format')).toHaveValue('ddd, MMM D, YYYY')
    await page.getByTestId('setting-week-start').selectOption('monday')
    await page.keyboard.press('Escape')

    // Reload and verify both dateFormat & weekStart persisted
    await page.reload()
    await expect(nodeRow(page, ids.d1).getByTestId('date-tag')).toHaveText('Fri, Dec 25, 2026')
    await nodeRow(page, ids.d1).getByTestId('date-tag').click()
    const weekdays = page.getByTestId('date-picker-weekdays')
    await expect(weekdays).toHaveAttribute('data-week-start', 'monday')
    await expect(weekdays).toContainText('Mo')
    // Clicking Found Date item navigates to d1
    await page.getByTestId('found-date-item').first().click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.d1)
  })

  test('Inline PDF preview/fullscreen viewer and Default Image Thumbnail Size (Big/Small) + image menu Settings', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      { key: 'pdfRow', text: 'Quarterly Report' },
      { key: 'imgRow', text: 'Mockup Image' },
      { key: 'smallImgRow', text: 'Compact Thumbnail' },
    ])

    // 1. Upload valid PDF to renders inline cover card to clicking opens full-screen viewer modal with iframe
    const pdfRow = nodeRow(page, ids.pdfRow)
    await pdfRow.getByTestId('mirror-menu-button').click()
    const [pdfChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      pdfRow.getByTestId('upload-file-menu-button').click(),
    ])
    await pdfChooser.setFiles({
      name: 'report.pdf',
      mimeType: 'application/pdf',
      buffer: MINIMAL_PDF_BUFFER,
    })

    const pdfCard = pdfRow.getByTestId('pdf-preview-card')
    await expect(pdfCard).toBeVisible()
    await pdfCard.getByTestId('pdf-cover-trigger').click()
    const pdfModal = page.getByTestId('pdf-viewer-modal')
    await expect(pdfModal).toBeVisible()
    const frame = pdfModal.getByTestId('pdf-viewer-frame')
    await expect(frame).toHaveAttribute('src', /\/api\/attachments\/.+\/file\?inline=1/)

    // Verify inline PDF endpoint headers (Content-Disposition: inline + application/pdf + nosniff)
    const frameSrc = await frame.getAttribute('src')
    const pdfResp = await page.request.get(frameSrc!)
    expect(pdfResp.status()).toBe(200)
    expect(pdfResp.headers()['content-type']).toContain('application/pdf')
    expect(pdfResp.headers()['content-disposition']).toContain('inline')
    expect(pdfResp.headers()['x-content-type-options']).toBe('nosniff')

    await page.keyboard.press('Escape')
    await expect(pdfModal).toHaveCount(0)

    // 2. Upload image with default Big thumbnail size to open image menu to Settings to switch to Small
    const imgRow = nodeRow(page, ids.imgRow)
    await imgRow.getByTestId('mirror-menu-button').click()
    const [imgChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      imgRow.getByTestId('upload-file-menu-button').click(),
    ])
    await imgChooser.setFiles({
      name: 'hero.png',
      mimeType: 'image/png',
      buffer: PNG_1X1_BUFFER,
    })
    await expect(imgRow.getByTestId('attachment-item').first()).toHaveAttribute('data-thumbnail-size', 'big')
    await expect(imgRow.getByTestId('attachment-item').first()).toHaveAttribute('style', /480px/)

    await imgRow.getByTestId('attachment-menu-button').click({ force: true })
    await imgRow.getByTestId('image-menu-settings').click()
    await expect(page.getByTestId('setting-image-thumbnail-size')).toBeVisible()
    await page.getByTestId('setting-image-thumbnail-size').selectOption('small')
    await page.keyboard.press('Escape')

    // Upload a new image to inherits Small (200px) default width & persists across reload
    const smallImgRow = nodeRow(page, ids.smallImgRow)
    await smallImgRow.getByTestId('mirror-menu-button').click()
    const [smallChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      smallImgRow.getByTestId('upload-file-menu-button').click(),
    ])
    await smallChooser.setFiles({
      name: 'thumb.png',
      mimeType: 'image/png',
      buffer: PNG_1X1_BUFFER,
    })
    await expect(smallImgRow.getByTestId('attachment-item').first()).toHaveAttribute('data-thumbnail-size', 'small')
    await expect(smallImgRow.getByTestId('attachment-item').first()).toHaveAttribute('style', /200px/)

    await page.reload()
    await expect(nodeRow(page, ids.smallImgRow).getByTestId('attachment-item').first()).toHaveAttribute('style', /200px/)
  })

  test('Multi-pane workspace, live synced editing, independent search, resize divider, shortcuts, and Alt+Click multi-select compatibility', async ({
    outlinerPage: page,
    seedTree,
  }) => {
    const ids = await seedTree([
      {
        key: 'projA',
        text: 'Project A',
        children: [{ key: 'taskA', text: 'Shared Task' }],
      },
      {
        key: 'projB',
        text: 'Project B',
        children: [{ key: 'taskB', text: 'Design Mockups #design' }],
      },
    ])

    await page.setViewportSize({ width: 1400, height: 860 })

    // 1. Compatibility check: Alt+Click on node-bullet STILL toggles multi-select (does NOT open pane)
    await nodeRow(page, ids.projA).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await expect(nodeRow(page, ids.projA)).toHaveClass(/addedToSelection/)
    await expect(page.getByTestId('workspace-pane')).toHaveCount(0)
    await page.keyboard.press('Escape')

    // 2. Open Project B in a new pane via row ••• menu "Open in new pane"
    await nodeRow(page, ids.projB).getByTestId('mirror-menu-button').click()
    await nodeRow(page, ids.projB).getByTestId('row-menu-open-pane').click()

    const panes = page.getByTestId('workspace-pane')
    await expect(panes).toHaveCount(2)
    await expect(panes.nth(0)).toHaveAttribute('data-root-placement-id', 'home')
    await expect(panes.nth(1)).toHaveAttribute('data-root-placement-id', ids.projB)
    await expect(panes.nth(1)).toHaveAttribute('data-pane-active', 'true')

    // 3. Independent search in Pane 2 does not filter Pane 1
    await panes.nth(1).getByTestId('search-input').fill('#design')
    await expect(panes.nth(1)).toContainText('Design Mockups')
    await expect(panes.nth(0)).toContainText('Project A')
    await panes.nth(1).getByTestId('search-clear').click()

    // 4. Live synchronized editing: open Project A in Pane 2 via Shift+Alt+Click on node-bullet in Pane 1 to edit Shared Task in Pane 2 to Pane 1 updates live & caret stays in Pane 2
    await panes.nth(1).getByTestId('pane-close-button').click()
    await expect(panes).toHaveCount(0) // back to single-pane mode
    await nodeRow(page, ids.projA).getByTestId('node-bullet').click({ modifiers: ['Shift', 'Alt'] })
    await expect(panes).toHaveCount(2)
    await expect(panes.nth(1)).toHaveAttribute('data-root-placement-id', ids.projA)

    const pane2Task = panes.nth(1).locator(`[data-testid="node-row"][data-placement-id="${ids.taskA}"] [data-testid="node-content"]`)
    await pane2Task.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' Live Sync')
    await expect(pane2Task).toBeFocused()
    const pane1Task = panes.nth(0).locator(`[data-testid="node-row"][data-placement-id="${ids.taskA}"] [data-testid="node-content"]`)
    await expect(pane1Task).toContainText('Shared Task Live Sync')

    // 5. Drag pane resizer changes Pane 1 & Pane 2 widths
    const resizer = page.getByTestId('pane-resizer').first()
    const leftBefore = (await panes.nth(0).boundingBox())!.width
    const rBox = (await resizer.boundingBox())!
    await page.mouse.move(rBox.x + rBox.width / 2, rBox.y + rBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(rBox.x + rBox.width / 2 + 120, rBox.y + rBox.height / 2, { steps: 6 })
    await page.mouse.up()
    const leftAfter = (await panes.nth(0).boundingBox())!.width
    expect(leftAfter).toBeGreaterThan(leftBefore + 60)

    // 6. Keyboard shortcuts: Ctrl+R splits Pane 3, Ctrl+1 focuses Pane 1, Ctrl+Shift+2 opens focused item in Pane 2, close Pane 1 promotes Pane 2
    await page.keyboard.press('Control+r')
    await expect(panes).toHaveCount(3)
    await expect(panes.nth(2)).toHaveAttribute('data-pane-active', 'true')

    await page.keyboard.press('Control+1')
    await expect(panes.nth(0)).toHaveAttribute('data-pane-active', 'true')

    // Focus Project B in Pane 1 and press Ctrl+Shift+2 to Pane 2 navigates to Project B
    const pane1ProjB = panes.nth(0).locator(`[data-testid="node-row"][data-placement-id="${ids.projB}"] [data-testid="node-content"]`)
    await pane1ProjB.click()
    await page.keyboard.press('Control+Shift+2')
    await expect(panes.nth(1)).toHaveAttribute('data-root-placement-id', ids.projB)
    await expect(panes.nth(1)).toHaveAttribute('data-pane-active', 'true')

    // Close Pane 3 via pane-close-button, then close Pane 1 to Pane 2 (Project B) becomes sole main view
    await panes.nth(2).getByTestId('pane-close-button').click()
    await expect(panes).toHaveCount(2)
    await panes.nth(0).getByTestId('pane-close-button').click()
    await expect(panes).toHaveCount(0)
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.projB)

    // 7. Sidebar Alt+Click opens a new pane & split button opens a new pane
    await page.getByRole('button', { name: 'Open sidebar' }).click()
    const sidebarProjA = page.locator(`[data-testid="sidebar-tree-item"][data-placement-id="${ids.projA}"] a`)
    await sidebarProjA.click({ modifiers: ['Alt'] })
    await expect(panes).toHaveCount(2)
    await expect(panes.nth(1)).toHaveAttribute('data-root-placement-id', ids.projA)
    await page.getByTestId('pane-split-button').click()
    await expect(panes).toHaveCount(3)
  })
})
