import { test, expect } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, setCaret } from './helpers/caret'

const SEARCH_TREE = [
  {
    key: 'projects',
    text: 'Projects #high',
    children: [
      {
        key: 'seo',
        text: 'SEO checklist #wf',
        children: [
          { key: 'audit', text: 'Audit landing @sam #p1' },
        ],
      },
      { key: 'launch', text: 'Launch workflowy guide #wf' },
    ],
  },
  {
    key: 'ideas',
    text: 'Ideas',
    children: [
      { key: 'ideaA', text: 'Draft #wf article' },
      { key: 'ideaB', text: 'Buy groceries #p1' },
    ],
  },
]

test.describe('Workflowy Search behaviors', () => {
  test('Esc opens search from anywhere, filters in real time, and Esc clears and blurs', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(SEARCH_TREE)
    await setCaret(page, ids.ideaA, 'end')
    const searchInput = page.getByTestId('search-input')
    await expect(searchInput).not.toBeFocused()

    // Esc anywhere opens search when no modal/selection/query is open
    await page.keyboard.press('Escape')
    await expect(searchInput).toBeFocused()

    // Real-time filtering across the outline
    await page.keyboard.type('workflowy')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([
      ids.projects,
      ids.launch,
    ])
    await expect(page.getByTestId('search-summary')).toContainText('1 Match')

    // Esc inside search input clears and blurs without re-focusing
    await page.keyboard.press('Escape')
    await expect(searchInput).toHaveValue('')
    await expect(searchInput).not.toBeFocused()
    await expect.poll(async () => (await getVisibleTree(page)).length).toBe(7)
  })

  test('adding new bullets and notes directly inside active search results persists them', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(SEARCH_TREE)
    const searchInput = page.getByTestId('search-input')
    await searchInput.fill('#wf')

    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toContain(ids.launch)

    // Press Enter on a search match to create a new bullet directly inside search results
    await setCaret(page, ids.launch, 'end')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Follow-up bullet inside search')

    // Newly created bullet stays visible inside active search even though it does not contain #wf
    await expect.poll(async () =>
      (await getVisibleTree(page)).some(r => r.text === 'Follow-up bullet inside search'),
    ).toBe(true)

    // Add a note to the newly created bullet with Shift+Enter inside search results
    await page.keyboard.press('Shift+Enter')
    const activeNote = page.locator('[data-testid="node-note"]:focus')
    await expect(activeNote).toBeVisible()
    await activeNote.fill('Note captured while searching')
    await page.keyboard.press('Escape')

    // Clear search and verify both the new bullet and its note persisted in place
    await page.getByTestId('search-clear').click()
    await expect.poll(async () =>
      (await getVisibleTree(page)).some(r => r.text === 'Follow-up bullet inside search'),
    ).toBe(true)

    await searchInput.fill('in:note:captured')
    await expect.poll(async () =>
      (await getVisibleTree(page)).some(r => r.text === 'Follow-up bullet inside search'),
    ).toBe(true)
  })

  test('search scopes to zoomed section and expands when returning to Home', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(SEARCH_TREE)
    // Zoom into Ideas
    await page.locator(`[data-placement-id="${ids.ideas}"] [data-testid="node-bullet"]`).click()
    await expect(page.locator('h1.wf-page-title')).toHaveText('Ideas')

    // Search #wf inside Ideas — only ideaA should appear, not Projects/seo or launch
    const searchInput = page.getByTestId('search-input')
    await searchInput.fill('#wf')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([ids.ideaA])

    // Zoom back to Home while keeping query — matches across full outline
    await page.locator('[data-testid="breadcrumb-item"]').first().click()
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([
      ids.projects,
      ids.seo,
      ids.launch,
      ids.ideas,
      ids.ideaA,
    ])
  })

  test('clickable Search Filters menu, operator autocomplete, exclusions, and nested > hierarchy search', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(SEARCH_TREE)

    // Add a note to SEO checklist so has:note has a deterministic match
    await setCaret(page, ids.seo, 'end')
    await page.keyboard.press('Shift+Enter')
    const note = page.locator(`[data-placement-id="${ids.seo}"] [data-testid="node-note"]`)
    await note.fill('Detailed SEO notes')
    await page.keyboard.press('Escape')

    // Click Search Filters button and toggle Has note
    await page.getByTestId('search-filters-button').click()
    const menu = page.getByTestId('search-filter-menu')
    await expect(menu).toBeVisible()
    await menu.locator('[data-filter-token="has:note"]').click()
    await expect(page.getByTestId('search-input')).toHaveValue('has:note ')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([
      ids.projects,
      ids.seo,
    ])

    // Click Has note again to remove it
    await menu.locator('[data-filter-token="has:note"]').click()
    await expect(page.getByTestId('search-input')).toHaveValue('')

    // Close menu with Escape
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()

    // Operator autocomplete when typing has:
    const searchInput = page.getByTestId('search-input')
    await searchInput.click()
    await searchInput.fill('has:')
    const suggestions = page.getByTestId('search-suggestions')
    await expect(suggestions).toBeVisible()
    await expect(suggestions.getByTestId('search-suggestion').first()).toHaveText('has:note')
    await page.keyboard.press('Enter')
    await expect(searchInput).toHaveValue('has:note ')

    // Nested hierarchical search (`>`)
    await searchInput.fill('Projects > #p1')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([
      ids.projects,
      ids.seo,
      ids.audit,
    ])
    // `>` itself is not rendered as a removable pill
    const pills = await page.getByTestId('query-pill').evaluateAll(els => els.map(e => e.getAttribute('data-token')))
    expect(pills).toEqual(['Projects', '#p1'])

    // Multi-level nested search
    await searchInput.fill('#high > SEO > @sam')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([
      ids.projects,
      ids.seo,
      ids.audit,
    ])

    // Exclusion operator `-`
    await searchInput.fill('#wf -guide')
    await expect.poll(async () => (await getVisibleTree(page)).map(r => r.placementId)).toEqual([
      ids.projects,
      ids.seo,
      ids.ideas,
      ids.ideaA,
    ])
  })
})
