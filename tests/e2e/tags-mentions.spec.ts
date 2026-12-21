import { test, expect } from './fixtures/outliner.fixture'
import { BOOTSTRAP_IDS, bootstrapWorkspace } from './bootstrap'
import { nodeContent, nodeRow } from './helpers/caret'

test.describe('Workflowy #tag and @mention behaviors', () => {
  test('renders non-underlined sigils and click-to-toggle filters across list, notes, and board cards', async ({ outlinerPage: page, request }) => {
    await bootstrapWorkspace(page, request, { zoomToSandbox: true })

    const richRow = nodeRow(page, BOOTSTRAP_IDS.placements.richTextAndNote)
    const p1Tag = richRow.locator('[data-testid="rich-preview"] [data-testid="inline-tag"][data-token="#p1"]')
    const aliceTag = richRow.locator('[data-testid="rich-preview"] [data-testid="inline-tag"][data-token="@alice"]')
    await expect(p1Tag).toBeVisible()
    await expect(aliceTag).toBeVisible()
    await expect(p1Tag).toHaveAttribute('title', 'Filter #p1')
    await expect(aliceTag).toHaveAttribute('title', 'Filter @alice')

    // Sigil (# / @) is not underlined; tag name (p1 / alice) is underlined
    const underlineCheck = await p1Tag.evaluate(element => {
      const sigil = element.querySelector('.tag-sigil')
      const text = element.querySelector('.tag-text')
      return {
        sigilText: sigil?.textContent,
        bodyText: text?.textContent,
        sigilDecoration: sigil ? getComputedStyle(sigil).textDecorationLine : '',
        bodyDecoration: text ? getComputedStyle(text).textDecorationLine : '',
      }
    })
    expect(underlineCheck).toEqual({
      sigilText: '#',
      bodyText: 'p1',
      sigilDecoration: 'none',
      bodyDecoration: 'underline',
    })

    // Click #p1 directly -> filters without focusing search input, syncs ?q=, keeps inline board
    const search = page.getByTestId('search-input')
    await p1Tag.click()
    await expect(search).toHaveValue('#p1 ')
    await expect(search).not.toBeFocused()
    expect(new URL(page.url()).searchParams.get('q')).toBe('#p1 ')
    await expect(page.getByTestId('search-summary')).toContainText('3 Matches')
    await expect(page.getByTestId('search-summary')).toContainText('1 completed')
    await expect(p1Tag).toHaveClass(/tag-match/)
    await expect(page.locator('.inline-board')).toBeVisible()
    await expect(nodeContent(page, BOOTSTRAP_IDS.placements.cardA)).toHaveText('Card A: Drag to Doing #p1')
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.searchTarget)).toHaveCount(0)

    // Click @alice while #p1 is active -> appends (AND filter)
    await aliceTag.click()
    await expect(search).toHaveValue('#p1 @alice ')
    await expect(page.getByTestId('search-summary')).toContainText('1 Match')
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.completedTask)).toHaveCount(0)

    // Click #p1 again -> toggles #p1 off, leaving @alice
    await p1Tag.click()
    await expect(search).toHaveValue('@alice ')
    await expect(page.getByTestId('search-summary')).toContainText('1 Match')

    // Click @alice again -> clears search completely
    await aliceTag.click()
    await expect(search).toHaveValue('')
    expect(new URL(page.url()).searchParams.get('q')).toBeNull()
    await expect(page.getByTestId('search-summary')).toHaveCount(0)

    // Click #note-tag inside the note of 02-RichText & Note
    const noteTag = richRow.locator('[data-testid="note-preview"] [data-testid="inline-tag"][data-token="#note-tag"]')
    await expect(noteTag).toBeVisible()
    await noteTag.click()
    await expect(search).toHaveValue('#note-tag ')
    await expect(noteTag).toHaveClass(/tag-match/)
    await expect(page.getByTestId('search-summary')).toContainText('1 Match')

    // Clear with search clear button, then click #p1 inside a board card
    await page.getByTestId('search-clear').click()
    await expect(search).toHaveValue('')
    const cardTag = nodeRow(page, BOOTSTRAP_IDS.placements.cardA).locator('[data-testid="inline-tag"][data-token="#p1"]')
    await cardTag.click()
    await expect(search).toHaveValue('#p1 ')
    await expect(page.getByTestId('search-summary')).toContainText('3 Matches')
  })

  test('supports OR union, is:complete alias, -#p1 exclusion, and frequency-ordered #/@ autocomplete', async ({ outlinerPage: page, request }) => {
    await bootstrapWorkspace(page, request, { zoomToSandbox: true })

    const search = page.getByTestId('search-input')
    await search.focus()

    // Bare '#' triggers frequency-ordered tag autocomplete (#p1 used 3x -> first)
    await search.fill('#')
    await expect(page.getByTestId('search-suggestion')).toHaveText(['#p1', '#note-tag', '#p2'])

    // Bare '@' triggers mention autocomplete
    await search.fill('@')
    await expect(page.getByTestId('search-suggestion')).toHaveText(['@alice', '@bob'])

    // OR union matches both #p1 and #p2 (4 matches, 1 completed)
    await search.fill('#p1 OR #p2')
    await expect(page.getByTestId('search-summary')).toContainText('4 Matches')
    await expect(page.getByTestId('search-summary')).toContainText('1 completed')
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.searchTarget)).toBeVisible()
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.richTextAndNote)).toBeVisible()

    // Case-insensitive #P1
    await search.fill('#P1')
    await expect(page.getByTestId('search-summary')).toContainText('3 Matches')

    // Exclusion -#p1 hides #p1 nodes
    await search.fill('-#p1')
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.richTextAndNote)).toHaveCount(0)
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.searchTarget)).toBeVisible()

    // Workflowy is:complete alias
    await search.fill('is:complete')
    await expect(page.getByTestId('search-summary')).toContainText('1 Match')
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.completedTask)).toBeVisible()

    // Escape clears and blurs search
    await search.press('Escape')
    await expect(search).toHaveValue('')
    await expect(search).not.toBeFocused()

    // Inline editor bare '#' triggers frequency-ordered autocomplete anchored near caret
    const targetContent = nodeContent(page, BOOTSTRAP_IDS.placements.searchTarget)
    await targetContent.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' #')
    await expect(page.getByTestId('editor-suggestion')).toHaveText(['#p1', '#note-tag', '#p2'])
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('editor-suggestions')).toHaveCount(0)
  })
})
