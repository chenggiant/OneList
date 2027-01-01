import { test, expect } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'

const CODE_TREE = [
  { key: 'empty', text: '' },
  { key: 'line1', text: 'const a = 1' },
  { key: 'line2', text: 'const b = 2' },
  { key: 'line3', text: 'console.log(a + b)' },
  { key: 'inline', text: 'Run npm test locally' },
]

test.describe('Workflowy Code Blocks & Inline Code', () => {
  test('triple backticks create a code block, Enter preserves newlines, Tab indents, and triple Enter exits to a new bullet', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(CODE_TREE)
    await setCaret(page, ids.empty, 0)

    // 1. Type triple backticks on empty bullet to converts to code block
    await page.keyboard.type('```')
    const codeRow = nodeRow(page, ids.empty)
    await expect(codeRow).toHaveAttribute('data-node-type', 'code-block')
    await expect(nodeContent(page, ids.empty)).toHaveText('')

    // 2. Type multiline code with Enter and Tab indentation
    await page.keyboard.type('function greet() {')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await page.keyboard.type('return "hi"')
    await page.keyboard.press('Enter')
    await page.keyboard.type('}')

    await expect(nodeContent(page, ids.empty)).toHaveText('function greet() {\n  return "hi"\n}')
    await expect(codeRow.getByTestId('code-block-copy')).toBeAttached()

    // 3. Press Enter three times at end to leaves code block and creates a normal sibling bullet below
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('After code block')

    // Trailing blank lines stripped from code block
    await expect(nodeContent(page, ids.empty)).toHaveText('function greet() {\n  return "hi"\n}')

    // New normal sibling bullet created right after the code block
    await expect.poll(async () => {
      const rows = await getVisibleTree(page)
      const codeIdx = rows.findIndex(r => r.placementId === ids.empty)
      return rows[codeIdx + 1]?.text
    }).toBe('After code block')

    // 4. Reload persists code block layout and newlines
    await page.reload()
    await expect(nodeRow(page, ids.empty)).toHaveAttribute('data-node-type', 'code-block')
    await expect(nodeContent(page, ids.empty)).toHaveText('function greet() {\n  return "hi"\n}')

    // 5. Search with is:code-block finds the code block and text inside it
    const searchInput = page.getByTestId('search-input')
    await searchInput.fill('is:code-block greet')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.empty])
    await searchInput.fill('')
  })

  test('slash command /code block and node menu toggle code blocks, and converting multiple bullets combines & splits lines', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(CODE_TREE)

    // 1. Slash command `/code block` converts a bullet into a code block
    await setCaret(page, ids.empty, 0)
    await page.keyboard.type('/code block')
    await expect(page.getByTestId('slash-menu')).toBeVisible()
    await expect(page.getByTestId('slash-code-block')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(nodeRow(page, ids.empty)).toHaveAttribute('data-node-type', 'code-block')

    // 2. Multi-select three bullets and convert them into one combined code block
    await nodeRow(page, ids.line1).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await nodeRow(page, ids.line2).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await nodeRow(page, ids.line3).getByTestId('node-bullet').click({ modifiers: ['Alt'] })
    await expect(page.getByTestId('multi-select-code-block')).toBeVisible()
    await page.getByTestId('multi-select-code-block').click()

    await expect(nodeRow(page, ids.line1)).toHaveAttribute('data-node-type', 'code-block')
    await expect(nodeContent(page, ids.line1)).toHaveText('const a = 1\nconst b = 2\nconsole.log(a + b)')

    // 3. Reverting multi-line code block via node menu separates lines back into individual bullets
    await nodeRow(page, ids.line1).getByTestId('mirror-menu-button').click()
    await page.getByTestId('row-menu-code-block').click()

    await expect(nodeRow(page, ids.line1)).not.toHaveAttribute('data-node-type', 'code-block')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.text)).toEqual([
      '',
      'const a = 1',
      'const b = 2',
      'console.log(a + b)',
      'Run npm test locally',
    ])
  })

  test('inline code formatting works via SelectionToolbar and keyboard shortcut', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(CODE_TREE)
    const content = nodeContent(page, ids.inline)
    await content.click()
    await content.evaluate((el) => {
      const textNode = el.firstChild!
      const range = document.createRange()
      range.setStart(textNode, 4)
      range.setEnd(textNode, 12) // "npm test"
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
    })

    const toolbar = page.getByTestId('selection-toolbar')
    await expect(toolbar).toBeVisible()
    await page.getByTestId('format-code').click()

    await expect(nodeRow(page, ids.inline).locator('[data-testid="rich-preview"] code.inline-code')).toHaveText('npm test')
    await expect(page.getByTestId('format-code')).toHaveAttribute('aria-pressed', 'true')

    // Reload preserves inline code mark
    await page.reload()
    await expect(nodeRow(page, ids.inline).locator('[data-testid="rich-preview"] code.inline-code')).toHaveText('npm test')
  })

  test('code blocks display line numbers, syntax highlighting, persisted language selection, and gutter + whole-block folding', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'code', text: '' }])
    await setCaret(page, ids.code, 0)
    await page.keyboard.type('```')

    const codeRow = nodeRow(page, ids.code)
    await expect(codeRow).toHaveAttribute('data-node-type', 'code-block')

    // Type a 5-line TypeScript function
    await page.keyboard.type('function add(a: number, b: number) {')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await page.keyboard.type('const total = a + b')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await page.keyboard.type('return total')
    await page.keyboard.press('Enter')
    await page.keyboard.type('}')
    await page.keyboard.press('Enter')
    await page.keyboard.type('add(1, 2)')

    // 1. Line numbers 1..5 render in the gutter
    await expect(codeRow.getByTestId('code-line-number')).toHaveText(['1', '2', '3', '4', '5'])
    await expect(codeRow.getByTestId('code-block-line-count')).toHaveText('5 lines')

    // 2. Auto-detected TypeScript syntax tokens render in the highlight overlay
    await expect(codeRow.getByTestId('code-block-shell')).toHaveAttribute('data-code-language', 'typescript')
    await expect(codeRow.locator('[data-testid="code-syntax-preview"] .tok-keyword').first()).toHaveText('function')
    await expect(codeRow.locator('[data-testid="code-syntax-preview"] .tok-type').first()).toHaveText('number')

    // 3. Language selector switches language and persists across reload
    const langSelect = codeRow.getByTestId('code-block-lang-select')
    await langSelect.selectOption('javascript')
    await expect(langSelect).toHaveValue('javascript')
    await expect(codeRow.getByTestId('code-block-shell')).toHaveAttribute('data-code-language', 'javascript')

    await page.reload()
    const reloadedRow = nodeRow(page, ids.code)
    await expect(reloadedRow.getByTestId('code-block-lang-select')).toHaveValue('javascript')
    await expect(reloadedRow.getByTestId('code-block-shell')).toHaveAttribute('data-code-language', 'javascript')
    await expect(reloadedRow.getByTestId('code-line-number')).toHaveText(['1', '2', '3', '4', '5'])

    // 4. Gutter region fold collapses lines 2..4 inside `function add(...) { ... }`
    const gutterFoldBtn = reloadedRow.locator('[data-testid="code-fold-gutter-btn"][data-fold-line="0"]')
    await expect(gutterFoldBtn).toBeAttached()
    await gutterFoldBtn.click({ force: true })

    await expect(reloadedRow.getByTestId('code-folded-view')).toBeVisible()
    await expect(reloadedRow.getByTestId('code-fold-pill')).toContainText('3 lines')
    // Gutter skips folded lines 2..4, showing lines 1 and 5
    await expect(reloadedRow.getByTestId('code-line-number')).toHaveText(['1', '5'])

    // Unfold via inline fold pill
    await reloadedRow.getByTestId('code-fold-pill').click()
    await expect(reloadedRow.getByTestId('code-folded-view')).toHaveCount(0)
    await expect(reloadedRow.getByTestId('code-line-number')).toHaveText(['1', '2', '3', '4', '5'])

    // 5. Whole-block fold collapses into a compact summary bar and expands on click
    await reloadedRow.getByTestId('code-block-fold-toggle').click()
    await expect(reloadedRow.getByTestId('code-block-shell')).toHaveAttribute('data-code-folded', 'true')
    const foldedPreview = reloadedRow.getByTestId('code-block-folded-preview')
    await expect(foldedPreview).toBeVisible()
    await expect(foldedPreview).toContainText('function add')
    await expect(foldedPreview).toContainText('+4 lines')

    await foldedPreview.click()
    await expect(reloadedRow.getByTestId('code-block-shell')).toHaveAttribute('data-code-folded', 'false')
    await expect(reloadedRow.getByTestId('code-block-folded-preview')).toHaveCount(0)

    // 6. Zooming into the code block renders the full CodeBlockView (not an H1 heading) without the empty-page box
    await reloadedRow.getByTestId('node-bullet').click()
    const zoomedCode = page.getByTestId('zoomed-code-block')
    await expect(zoomedCode).toBeVisible()
    await expect(zoomedCode.getByTestId('code-line-number')).toHaveText(['1', '2', '3', '4', '5'])
    await expect(zoomedCode.getByTestId('code-block-lang-select')).toHaveValue('javascript')
    await expect(page.getByTestId('empty-page-state')).toHaveCount(0)
    await expect(page.getByTestId('breadcrumb-item').last()).toHaveText('function add(a: number, b: number) {')
  })
})
