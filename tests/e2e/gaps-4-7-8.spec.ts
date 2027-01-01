import { test, expect } from './fixtures/outliner.fixture'
import { BOOTSTRAP_IDS, bootstrapWorkspace } from './bootstrap'
import { setCaret, nodeContent, nodeRow } from './helpers/caret'

const PNG_1X1_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

test.describe('Gaps 4, 7, 8, Workflowy Parity Suite', () => {
  test('Gap 4: upload image & file via menu and /upload, resize persists, lightbox opens/closes, and delete', async ({
    outlinerPage: page,
    request,
  }) => {
    await bootstrapWorkspace(page, request, { zoomToSandbox: true })

    const targetRow = nodeRow(page, BOOTSTRAP_IDS.placements.leafAlpha)

    // Upload a PNG image via the row ••• menu to Upload file
    await targetRow.getByTestId('mirror-menu-button').click()
    await expect(targetRow.getByTestId('upload-file-menu-button')).toBeVisible()
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      targetRow.getByTestId('upload-file-menu-button').click(),
    ])
    await chooser.setFiles({
      name: 'demo.png',
      mimeType: 'image/png',
      buffer: PNG_1X1_BUFFER,
    })

    const preview = targetRow.getByTestId('file-preview')
    await expect(preview).toBeVisible()
    const image = preview.getByTestId('attachment-image')
    await expect(image).toBeVisible()
    await expect(image).toHaveAttribute('alt', 'demo.png')

    // Drag the right-edge resize handle and verify width persists across reload
    const handle = preview.getByTestId('attachment-resize-handle')
    const box = await handle.boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await page.mouse.down()
    await page.mouse.move(box!.x + box!.width / 2 - 120, box!.y + box!.height / 2, { steps: 6 })
    await page.mouse.up()

    const slot = preview.getByTestId('attachment-item').first()
    await expect(slot).toHaveAttribute('style', /360px/)

    await page.reload()
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.leafAlpha).getByTestId('attachment-item').first()).toHaveAttribute(
      'style',
      /360px/,
    )

    // Open image menu to Show full-screen lightbox, then close via Escape
    const reloadedRow = nodeRow(page, BOOTSTRAP_IDS.placements.leafAlpha)
    await reloadedRow.getByTestId('attachment-menu-button').click({ force: true })
    await expect(reloadedRow.getByTestId('attachment-menu')).toBeVisible()
    await reloadedRow.getByRole('button', { name: /Show full-screen/i }).click()
    await expect(page.getByTestId('image-lightbox')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('image-lightbox')).toHaveCount(0)

    // Upload a non-image text file via inline /upload slash command
    const betaRow = nodeRow(page, BOOTSTRAP_IDS.placements.searchTarget)
    await setCaret(page, BOOTSTRAP_IDS.placements.searchTarget, 'end')
    await page.keyboard.type(' /upload')
    await expect(page.getByTestId('slash-menu')).toBeVisible()
    const [slashChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByTestId('slash-upload-file').click(),
    ])
    await slashChooser.setFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('hello attachment'),
    })
    await expect(betaRow.getByTestId('file-preview')).toContainText('notes.txt')
    await expect(nodeContent(page, BOOTSTRAP_IDS.placements.searchTarget)).not.toContainText('/upload')

    // Delete the text file attachment
    await betaRow.getByTestId('attachment-delete-button').click()
    await expect(betaRow.getByTestId('file-preview')).toHaveCount(0)
  })

  test('Gap 7: inline backlinks section expands with clickable ancestor breadcrumbs and mirror-root diamond rule', async ({
    outlinerPage: page,
    request,
  }) => {
    await bootstrapWorkspace(page, request, { zoomToSandbox: true })

    // 05-Mirror Source has an inline "1 Backlink" section (collapsed by default)
    const mirrorSourceRow = nodeRow(page, BOOTSTRAP_IDS.placements.mirrorSource)
    const inlineBacklinks = mirrorSourceRow.getByTestId('inline-backlinks')
    await expect(inlineBacklinks).toBeVisible()
    await expect(inlineBacklinks).toHaveAttribute('data-open', 'false')
    await expect(inlineBacklinks).toContainText('1 Backlink')

    // Expand inline backlinks and verify breadcrumb trail + formatted referencing row (no raw [[...]])
    await inlineBacklinks.getByTestId('inline-backlinks-toggle').click()
    await expect(inlineBacklinks).toHaveAttribute('data-open', 'true')
    await expect(inlineBacklinks.getByTestId('backlink-breadcrumbs')).toContainText('[SANDBOX] Workflowy Spec Probe')
    await expect(inlineBacklinks.getByTestId('backlink-item')).toContainText('06-Mirror & Backlink Target 05-Mirror Source (Original)')
    await expect(inlineBacklinks.getByTestId('backlink-item')).not.toContainText('[[')

    // Click the backlink item to jump/focus its source node
    await inlineBacklinks.getByTestId('backlink-item').click()
    await expect(nodeContent(page, BOOTSTRAP_IDS.placements.mirrorAndBacklinkTarget)).toBeFocused()

    // Internal link has real target href and clicking an off-page internal link zooms directly to target
    const internalLink = nodeRow(page, BOOTSTRAP_IDS.placements.mirrorAndBacklinkTarget).locator('.rich-preview .internal-link')
    await expect(internalLink).toHaveAttribute('href', `#/${BOOTSTRAP_IDS.placements.mirrorSource}`)
    await page.goto(`/?v=7#/${BOOTSTRAP_IDS.placements.mirrorAndBacklinkTarget}`)
    await expect(page.locator('h1')).toHaveText('06-Mirror & Backlink Target [[05-Mirror Source (Original)]]')
    // Stray pre-hash query param ?v=7 is stripped cleanly
    expect(new URL(page.url()).search).toBe('')
    await page.goto(`/#/${BOOTSTRAP_IDS.placements.sandbox}`)

    // Mirror-root diamond rule: create a child under 05-Mirror Source and verify child does NOT get .mirrored class
    const depthOneBefore = await page.locator('[data-testid="node-row"][data-depth="1"]').count()
    await setCaret(page, BOOTSTRAP_IDS.placements.mirrorSource, 'end')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await expect(page.locator('[data-testid="node-row"][data-depth="1"]')).toHaveCount(depthOneBefore + 1)
    await page.keyboard.type('Materialized mirror child')
    const childRow = page.locator('[data-testid="node-row"]', { hasText: 'Materialized mirror child' }).first()
    await expect(childRow).toBeVisible()
    await expect(mirrorSourceRow).toHaveClass(/mirrored/)
    await expect(childRow).not.toHaveClass(/mirrored/)
  })

  test('Gap 8: Starred pages & searches, Cmd+K Quick Jump, Cmd+/ Shortcuts, (( mirror trigger, multi-select, and emoji tags', async ({
    outlinerPage: page,
    request,
  }) => {
    await bootstrapWorkspace(page, request, { zoomToSandbox: true })

    // 1. Star current page and star a search to verify sidebar Starred section + rename + reload persistence
    await page.getByTestId('star-page-button').click()
    await expect(page.getByTestId('star-page-button')).toHaveAttribute('aria-pressed', 'true')

    await page.getByTestId('search-input').fill('#p1')
    await expect(page.getByTestId('star-search-button')).toBeVisible()
    await page.getByTestId('star-search-button').click()
    await expect(page.getByTestId('star-search-button')).toHaveAttribute('aria-pressed', 'true')

    // Open sidebar and verify Starred section appears above Home with both entries,
    // AND verify recursive sidebar tree shows zoomed sandbox children independently of canvas collapse
    await page.getByRole('button', { name: 'Open sidebar' }).click()
    const starredSection = page.getByTestId('sidebar-starred')
    await expect(starredSection).toBeVisible()
    await expect(starredSection).toContainText('[SANDBOX] Workflowy Spec Probe')
    await expect(starredSection).toContainText('#p1')

    // Sidebar stays independent of main-canvas zoom: [SANDBOX] starts collapsed in sidebar until expanded manually
    const sidebarTree = page.getByTestId('sidebar-tree')
    await expect(sidebarTree).not.toContainText('01-Hierarchy')
    const sandboxSidebarItem = sidebarTree.locator(
      `[data-testid="sidebar-tree-item"][data-placement-id="${BOOTSTRAP_IDS.placements.sandbox}"]`,
    )
    await sandboxSidebarItem.getByTestId('sidebar-tree-toggle').click()
    await expect(sidebarTree).toContainText('01-Hierarchy')
    await expect(sidebarTree).toContainText('05-Mirror Source (Original)')
    const hierarchySidebarItem = sidebarTree.locator(
      `[data-testid="sidebar-tree-item"][data-placement-id="${BOOTSTRAP_IDS.placements.hierarchy}"]`,
    )
    await hierarchySidebarItem.getByTestId('sidebar-tree-toggle').click()
    await expect(sidebarTree).toContainText('Expanded Parent')
    await expect(sidebarTree).toContainText('Collapsed Parent')
    // Collapsing in sidebar does NOT collapse the main canvas row
    await hierarchySidebarItem.getByTestId('sidebar-tree-toggle').click()
    await expect(sidebarTree).not.toContainText('Expanded Parent')

    // Rename the starred search
    await starredSection.getByTestId('starred-rename-button').click({ force: true })
    const renameInput = starredSection.getByTestId('starred-rename-input')
    await renameInput.fill('Priority Tasks')
    await renameInput.press('Enter')
    await expect(starredSection).toContainText('Priority Tasks')

    // Reload and verify starred items persist
    await page.reload()
    await page.getByRole('button', { name: 'Open sidebar' }).click()
    await expect(page.getByTestId('sidebar-starred')).toContainText('Priority Tasks')
    await page.getByRole('button', { name: 'Close sidebar' }).click()

    // Clear active search and confirm 01-Hierarchy stayed expanded on main canvas
    await page.getByTestId('search-clear').click()
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.hierarchy)).toHaveAttribute('data-collapsed', 'false')

    // 2. Cmd+K Quick Jump searches starred searches and all placements
    await page.keyboard.press('Control+k')
    await expect(page.getByTestId('quick-jump')).toBeVisible()
    await expect(page.getByTestId('quick-jump')).toContainText('Priority Tasks')

    await page.getByTestId('quick-jump-input').fill('01-Hierarchy')
    await expect(page.getByTestId('quick-jump-option').first()).toContainText('01-Hierarchy')
    await page.getByTestId('quick-jump-input').press('Enter')
    await expect(page.getByTestId('quick-jump')).toHaveCount(0)
    await expect(page.locator('h1')).toHaveText('01-Hierarchy')

    // Navigate back to sandbox root via breadcrumb
    await page.locator('[data-testid="breadcrumb-item"]', { hasText: '[SANDBOX] Workflowy Spec Probe' }).click()
    await expect(page.locator('h1')).toHaveText('[SANDBOX] Workflowy Spec Probe')

    // 3. Cmd+/ Keyboard Shortcuts drawer opens and closes
    await page.keyboard.press('Control+/')
    await expect(page.getByTestId('shortcuts-drawer')).toBeVisible()
    await expect(page.getByTestId('shortcuts-drawer')).toContainText('Jump to menu')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('shortcuts-drawer')).toHaveCount(0)

    // 4. Inline (( mirror trigger creates a live mirror
    await setCaret(page, BOOTSTRAP_IDS.placements.leafAlpha, 'end')
    await page.keyboard.press('Enter')
    await page.keyboard.type('((05-Mirror')
    await expect(page.getByTestId('inline-mirror-picker')).toBeVisible()
    await expect(page.getByTestId('inline-mirror-option').first()).toContainText('05-Mirror Source')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('inline-mirror-picker')).toHaveCount(0)
    // Two visible placements of 05-Mirror Source node now exist on the page
    await expect(page.locator(`[data-testid="node-row"][data-node-id="${BOOTSTRAP_IDS.nodes.mirrorSource}"]`)).toHaveCount(2)

    // 5. Multi-node selection via Alt+Click bullets + floating menu batch complete
    const alphaRow = nodeRow(page, BOOTSTRAP_IDS.placements.leafAlpha)
    const searchRow = nodeRow(page, BOOTSTRAP_IDS.placements.searchTarget)
    await alphaRow.getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await searchRow.getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await expect(alphaRow).toHaveClass(/addedToSelection/)
    await expect(searchRow).toHaveClass(/addedToSelection/)
    await expect(page.getByTestId('multi-select-menu')).toBeVisible()
    await expect(page.getByTestId('multi-select-count')).toHaveText('2 items')

    await page.getByTestId('multi-select-complete').click()
    await expect(alphaRow).toHaveClass(/done/)
    await expect(searchRow).toHaveClass(/done/)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('multi-select-menu')).toHaveCount(0)

    // 6. Emoji tag rendering and click-to-filter
    await setCaret(page, BOOTSTRAP_IDS.placements.expandedParent, 'end')
    await page.keyboard.type(' #🔥')
    // Blur so RichPreview is visible and interactive
    await page.locator('h1').click()
    const emojiTag = nodeRow(page, BOOTSTRAP_IDS.placements.expandedParent).locator('.inline-tag', { hasText: '#🔥' })
    await expect(emojiTag).toBeVisible()
    await emojiTag.click()
    await expect(page.getByTestId('search-input')).toHaveValue('#🔥 ')
    await expect(page.getByTestId('search-summary')).toContainText('1 Match')
  })
})
