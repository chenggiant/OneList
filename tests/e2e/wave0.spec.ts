import { test, expect } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'

const mod = 'ControlOrMeta'
const zoomMod = process.platform === 'darwin' ? 'Meta' : 'Alt'
const moveMod = process.platform === 'darwin' ? 'Meta+Shift' : 'Alt+Shift'

test.describe('Wave 0 UI, Shortcuts, History, Settings & Linking', () => {
  test('GAP-01-01: true Back and Forward visit history traverses stack and trims forward branch', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      {
        key: 'alpha',
        text: 'Alpha',
        children: [{ key: 'alphaChild', text: 'Alpha Child' }],
      },
      { key: 'beta', text: 'Beta' },
    ])

    const backBtn = page.getByTestId('nav-back')
    const fwdBtn = page.getByTestId('nav-forward')
    const root = page.getByTestId('outliner-root')

    await expect(backBtn).toBeDisabled()
    await expect(fwdBtn).toBeDisabled()

    // Visit Alpha via bullet click
    await nodeRow(page, ids.alpha).getByTestId('node-bullet').click()
    await expect(root).toHaveAttribute('data-root-placement-id', ids.alpha)
    await expect(backBtn).toBeEnabled()
    await expect(fwdBtn).toBeDisabled()

    // Jump directly to Beta via QuickJump (NOT a child of Alpha)
    await page.keyboard.press(`${mod}+k`)
    await page.getByTestId('quick-jump-input').fill('Beta')
    await page.keyboard.press('Enter')
    await expect(root).toHaveAttribute('data-root-placement-id', ids.beta)
    await expect(backBtn).toBeEnabled()
    await expect(fwdBtn).toBeDisabled()

    // Back returns to Alpha (true history, NOT Home)
    await backBtn.click()
    await expect(root).toHaveAttribute('data-root-placement-id', ids.alpha)
    await expect(backBtn).toBeEnabled()
    await expect(fwdBtn).toBeEnabled()

    // Forward returns to Beta
    await fwdBtn.click()
    await expect(root).toHaveAttribute('data-root-placement-id', ids.beta)
    await expect(fwdBtn).toBeDisabled()

    // Back to Alpha, then zoom into Alpha Child -> trims Forward branch
    await backBtn.click()
    await expect(root).toHaveAttribute('data-root-placement-id', ids.alpha)
    await expect(fwdBtn).toBeEnabled()

    await nodeRow(page, ids.alphaChild).getByTestId('node-bullet').click()
    await expect(root).toHaveAttribute('data-root-placement-id', ids.alphaChild)
    await expect(fwdBtn).toBeDisabled()

    // Back -> Alpha -> Home
    await backBtn.click()
    await expect(root).toHaveAttribute('data-root-placement-id', ids.alpha)
    await backBtn.click()
    await expect(root).not.toHaveAttribute('data-root-placement-id', ids.alpha)
    await expect(backBtn).toBeDisabled()
  })

  test('GAP-01-02 / 03-11 / 05-14: keyboard nav, folding, sibling move, Cmd+O + hidden-completion toast, star & Cmd+;', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      {
        key: 'parent',
        text: 'Parent',
        children: [
          {
            key: 'childA',
            text: 'Child A',
            children: [{ key: 'grand', text: 'Grandchild' }],
          },
          { key: 'childB', text: 'Child B' },
        ],
      },
      { key: 'task', text: 'Task item' },
    ])

    const root = page.getByTestId('outliner-root')

    // Collapse / Expand with Cmd/Ctrl+ArrowUp, Cmd/Ctrl+ArrowDown, and Ctrl+Space
    await setCaret(page, ids.parent, 3)
    await page.keyboard.press(`${mod}+ArrowUp`)
    await expect(nodeRow(page, ids.parent)).toHaveAttribute('data-collapsed', 'true')
    await expect(nodeRow(page, ids.childA)).toHaveCount(0)

    await page.keyboard.press(`${mod}+ArrowDown`)
    await expect(nodeRow(page, ids.parent)).toHaveAttribute('data-collapsed', 'false')
    await expect(nodeRow(page, ids.childA)).toBeVisible()

    await page.keyboard.press('Control+Space')
    await expect(nodeRow(page, ids.parent)).toHaveAttribute('data-collapsed', 'true')
    await page.keyboard.press('Control+Space')
    await expect(nodeRow(page, ids.parent)).toHaveAttribute('data-collapsed', 'false')

    // Move sibling up/down with Cmd+Shift+ArrowUp/Down (Mac) or Alt+Shift+ArrowUp/Down
    await setCaret(page, ids.childB, 0)
    await page.keyboard.press(`${moveMod}+ArrowUp`)
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([
      ids.parent,
      ids.childB,
      ids.childA,
      ids.grand,
      ids.task,
    ])
    await page.keyboard.press(`${moveMod}+ArrowDown`)
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([
      ids.parent,
      ids.childA,
      ids.grand,
      ids.childB,
      ids.task,
    ])

    // Zoom in with Cmd+. (Mac) / Alt+. (Win/Linux), deeper, zoom out with Cmd+, / Alt+,, Home with Cmd/Ctrl+'
    await setCaret(page, ids.parent, 0)
    await page.keyboard.press(`${zoomMod}+Period`)
    await expect(root).toHaveAttribute('data-root-placement-id', ids.parent)

    await setCaret(page, ids.childA, 0)
    await page.keyboard.press(`${zoomMod}+Period`)
    await expect(root).toHaveAttribute('data-root-placement-id', ids.childA)

    // Star / unstar current page with Cmd/Ctrl+Shift+8
    const starBtn = page.getByTestId('star-page-button')
    await expect(starBtn).toHaveAttribute('aria-pressed', 'false')
    await page.keyboard.press(`${mod}+Shift+Digit8`)
    await expect(starBtn).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press(`${mod}+Shift+Digit8`)
    await expect(starBtn).toHaveAttribute('aria-pressed', 'false')

    // Zoom out one level
    await page.keyboard.press(`${zoomMod}+Comma`)
    await expect(root).toHaveAttribute('data-root-placement-id', ids.parent)

    // Zoom back into childA then jump straight Home with Cmd/Ctrl+'
    await setCaret(page, ids.childA, 0)
    await page.keyboard.press(`${zoomMod}+Period`)
    await expect(root).toHaveAttribute('data-root-placement-id', ids.childA)
    await page.keyboard.press(`${mod}+Quote`)
    await expect(root).not.toHaveAttribute('data-root-placement-id', ids.childA)
    await expect(root).not.toHaveAttribute('data-root-placement-id', ids.parent)

    // Cmd/Ctrl+O hides completed; completing an item while hidden shows helpful toast
    const toggleCompleted = page.getByTestId('completed-visibility-toggle')
    const initialState = await toggleCompleted.getAttribute('data-state')
    if (initialState === 'shown') {
      await page.keyboard.press(`${mod}+o`)
    }
    await expect(toggleCompleted).toHaveAttribute('data-state', 'hidden')

    await setCaret(page, ids.task, 'end')
    await page.keyboard.press(`${mod}+Enter`)
    await expect(page.getByTestId('toast')).toContainText('Completed item hidden')
    await expect(nodeRow(page, ids.task)).toHaveCount(0)

    await page.keyboard.press(`${mod}+o`)
    await expect(toggleCompleted).toHaveAttribute('data-state', 'shown')
    await expect(nodeRow(page, ids.task)).toBeVisible()

    // Cmd/Ctrl+; opens QuickJump
    await page.keyboard.press(`${mod}+Semicolon`)
    await expect(page.getByTestId('quick-jump')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('quick-jump')).toHaveCount(0)

    // Shortcuts drawer lists updated shortcuts
    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-shortcuts').click()
    const drawer = page.getByTestId('shortcuts-drawer')
    await expect(drawer).toBeVisible()
    await expect(drawer).toContainText('Ctrl+Space')
    await expect(drawer).toContainText('Show / hide completed')
    await expect(drawer).toContainText('Go to Home')
    await page.keyboard.press('Escape')
  })

  test('GAP-03-06: slash commands /h1 and /todo convert node types cleanly without marking todo completed', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([
      { key: 'heading', text: 'Roadmap' },
      { key: 'todo', text: 'Buy milk' },
    ])

    await setCaret(page, ids.heading, 'end')
    await page.keyboard.type(' /h1')
    await expect(page.getByTestId('slash-menu')).toBeVisible()
    await expect(page.getByTestId('slash-h1')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(nodeRow(page, ids.heading)).toHaveAttribute('data-node-type', 'h1')
    await expect(nodeContent(page, ids.heading)).toHaveText('Roadmap')

    await setCaret(page, ids.todo, 'end')
    await page.keyboard.type(' /todo')
    await expect(page.getByTestId('slash-menu')).toBeVisible()
    await expect(page.getByTestId('slash-todo')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(nodeRow(page, ids.todo)).toHaveAttribute('data-node-type', 'todo')
    await expect(nodeRow(page, ids.todo)).not.toHaveClass(/done/)
    await expect(nodeContent(page, ids.todo)).toHaveText('Buy milk')

    await reloadAndWait()
    await expect(nodeRow(page, ids.heading)).toHaveAttribute('data-node-type', 'h1')
    await expect(nodeRow(page, ids.todo)).toHaveAttribute('data-node-type', 'todo')

    // /bullet resets back to list
    await setCaret(page, ids.todo, 'end')
    await page.keyboard.type(' /bullet')
    await expect(page.getByTestId('slash-bullet')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(nodeRow(page, ids.todo)).not.toHaveAttribute('data-node-type', 'todo')
  })

  test('GAP-01-12: More menu opens SettingsModal and theme/font/density persist across reload', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    await seedTree([{ key: 'a', text: 'Settings item' }])

    // Import & Export remains accessible from the More menu and returns focus
    await page.getByTestId('more-menu-button').click()
    await page.getByTestId('more-menu-interchange').click()
    await expect(page.getByTestId('interchange-dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('interchange-dialog')).toHaveCount(0)
    await expect(page.getByTestId('more-menu-button')).toBeFocused()

    // Open More menu -> Settings
    await page.getByTestId('more-menu-button').click()
    await expect(page.getByTestId('more-menu')).toBeVisible()
    await page.getByTestId('more-menu-settings').click()

    const modal = page.getByTestId('settings-modal')
    await expect(modal).toBeVisible()

    await page.getByTestId('setting-theme-dark').click()
    await page.getByTestId('setting-font-serif').click()
    await page.getByTestId('setting-density-compact').click()

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-font', 'serif')
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact')

    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
    await expect(page.getByTestId('more-menu-button')).toBeFocused()

    // Reload and verify persistence from /api/settings
    await reloadAndWait()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-font', 'serif')
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact')
  })

  test('GAP-01-07: starred page rename and QuickJumpModal starred-first sorting beyond 25 matches', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const nodes = Array.from({ length: 30 }, (_, i) => ({
      key: `m${i + 1}`,
      text: `Meeting ${String(i + 1).padStart(2, '0')}`,
    }))
    const ids = await seedTree(nodes)

    // Zoom into Meeting 30 and star it
    await nodeRow(page, ids.m30).getByTestId('node-bullet').click()
    await page.getByTestId('star-page-button').click()
    await expect(page.getByTestId('star-page-button')).toHaveAttribute('aria-pressed', 'true')

    // Go Home, open sidebar, rename starred page to "Executive Sync"
    await page.getByTestId('breadcrumb-item').first().click()
    await page.getByRole('button', { name: 'Open sidebar' }).click()
    const starRow = page.getByTestId('starred-item').first()
    await starRow.hover()
    await starRow.getByTestId('starred-page-rename-button').click()
    const renameInput = page.getByTestId('starred-rename-input')
    await renameInput.fill('Executive Sync')
    await renameInput.press('Enter')
    await expect(starRow).toContainText('Executive Sync')

    await reloadAndWait()

    // QuickJump "Meeting" must rank starred Meeting 30 (#1) ahead of all 29 other meetings
    await page.keyboard.press(`${mod}+k`)
    const jumpInput = page.getByTestId('quick-jump-input')
    await jumpInput.fill('Meeting')
    const firstOption = page.getByTestId('quick-jump-option').first()
    await expect(firstOption).toContainText('Executive Sync')

    // QuickJump matches custom star.label ("Executive") and navigates to Meeting 30
    await jumpInput.fill('Executive')
    await expect(page.getByTestId('quick-jump-option').first()).toContainText('Executive Sync')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.m30)
  })

  test('GAP-06-09: inline date suggestion accepts on Enter without splitting, and Escape+Enter splits normally', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'a', text: '' },
      { key: 'b', text: '' },
    ])

    await setCaret(page, ids.a, 0)
    await page.keyboard.type('Ship tomorrow')
    await expect(page.getByTestId('date-suggestion-popup')).toBeVisible()
    await page.keyboard.press('Enter')

    await expect(page.getByTestId('date-suggestion-popup')).toBeHidden()
    await expect(nodeRow(page, ids.a).getByTestId('date-tag')).toHaveCount(1)
    await expect(page.getByTestId('node-row')).toHaveCount(2)

    // Escape dismisses popup, then Enter splits normally
    await setCaret(page, ids.b, 0)
    await page.keyboard.type('Plan tomorrow')
    await expect(page.getByTestId('date-suggestion-popup')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('date-suggestion-popup')).toBeHidden()
    await page.keyboard.press('Enter')
    await expect(nodeRow(page, ids.b).getByTestId('date-tag')).toHaveCount(0)
    await expect(page.getByTestId('node-row')).toHaveCount(3)
  })

  test('GAP-06-11: [[ remembers last linked parent across creations and reload', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([
      { key: 'notes', text: 'Notes ' },
      { key: 'glossary', text: 'Glossary' },
    ])

    await setCaret(page, ids.notes, 'end')
    await page.keyboard.type('[[Term A')
    await page.getByTestId('internal-link-create-in').click()
    const moveDialog = page.getByTestId('move-picker')
    await moveDialog.getByTestId('move-destination').filter({ hasText: 'Glossary' }).click()

    await expect(page.locator('[data-testid="node-row"][data-depth="1"]').filter({ hasText: 'Term A' })).toHaveCount(1)

    // Next [[ should remember Glossary as first option
    await setCaret(page, ids.notes, 'end')
    await page.keyboard.type('[[Term B')
    const createDefault = page.getByTestId('internal-link-create')
    await expect(createDefault).toContainText('in: Glossary')
    await createDefault.click()
    await expect(page.locator('[data-testid="node-row"][data-depth="1"]').filter({ hasText: 'Term B' })).toHaveCount(1)

    // Survives reload
    await reloadAndWait()
    await setCaret(page, ids.notes, 'end')
    await page.keyboard.type('[[Term C')
    await expect(page.getByTestId('internal-link-create')).toContainText('in: Glossary')
    await page.keyboard.press('Escape')
  })

  test('GAP-05-09: Cmd/Ctrl+F focuses and selects search, Escape clears and returns focus to outline', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'alpha', text: 'Alpha roadmap' },
      { key: 'beta', text: 'Beta notes' },
    ])

    await setCaret(page, ids.alpha, 'end')
    await page.keyboard.press(`${mod}+f`)
    const searchInput = page.getByTestId('search-input')
    await expect(searchInput).toBeFocused()

    await page.keyboard.type('Alpha')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.alpha])

    // Focus outline, press Cmd/Ctrl+F again -> focuses and selects existing query
    await setCaret(page, ids.alpha, 0)
    await page.keyboard.press(`${mod}+f`)
    await expect(searchInput).toBeFocused()
    const selectedText = await searchInput.evaluate(el => {
      const input = el as HTMLInputElement
      return input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)
    })
    expect(selectedText).toBe('Alpha')

    // Escape inside search clears query and returns focus cleanly to the outline
    await page.keyboard.press('Escape')
    await expect(searchInput).toHaveValue('')
    await expect(searchInput).not.toBeFocused()
    await expect(nodeContent(page, ids.alpha)).toBeFocused()
  })
})
