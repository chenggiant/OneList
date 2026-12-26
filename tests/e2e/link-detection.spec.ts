import { test, expect } from './fixtures/outliner.fixture'
import { nodeContent, nodeRow, setCaret } from './helpers/caret'

const modifier = 'ControlOrMeta'
const YT_URL = 'https://www.youtube.com/watch?v=DGI4vucR71w&list=PLPRcF5HR02_U&index=19'
const YT_TITLE = 'What Are AI Agents? Agentic Systems Explained | Stanford CS329Z Lecture 1 with Diyi Yang'

test.describe('Smart external link detection and auto-title', () => {
  test('pasting a YouTube URL links immediately, upgrades to captured title, and Undo reverts cleanly', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'row', text: 'Lecture: ' }])
    await page.route('**/api/link-title*', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ url: YT_URL, title: YT_TITLE }),
      })
    })

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.evaluate(url => navigator.clipboard.writeText(url), YT_URL)

    await setCaret(page, ids.row, 'end')
    await page.keyboard.press(modifier + '+v')

    const link = nodeRow(page, ids.row).locator('a.external-link')
    await expect(link).toHaveText(YT_TITLE)
    await expect(link).toHaveAttribute('href', YT_URL)
    await expect(link).toHaveAttribute('title', YT_URL)
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    await expect(nodeContent(page, ids.row)).toHaveText(`Lecture: ${YT_TITLE} `)

    // Undo reverts title upgrade back to raw linked URL
    await nodeContent(page, ids.row).blur()
    await page.keyboard.press(modifier + '+z')
    await expect(nodeContent(page, ids.row)).toHaveText(`Lecture: ${YT_URL} `)
    await expect(link).toHaveAttribute('href', YT_URL)
  })

  test('pasting an external URL over selected text wraps selection without fetching title', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'row', text: 'Watch Stanford lecture' }])
    let fetchCount = 0
    await page.route('**/api/link-title*', async route => {
      fetchCount++
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ url: YT_URL, title: YT_TITLE }) })
    })

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.evaluate(url => navigator.clipboard.writeText(url), YT_URL)

    await nodeContent(page, ids.row).evaluate(el => {
      el.focus()
      const textNode = el.firstChild
      if (!textNode) return
      const range = document.createRange()
      range.setStart(textNode, 6)
      range.setEnd(textNode, 14)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    })
    await page.keyboard.press(modifier + '+v')

    const link = nodeRow(page, ids.row).locator('a.external-link')
    await expect(link).toHaveText('Stanford')
    await expect(link).toHaveAttribute('href', YT_URL)
    await expect(nodeContent(page, ids.row)).toHaveText('Watch Stanford lecture')
    expect(fetchCount).toBe(0)
  })

  test('pasting a sentence with a URL auto-links and upgrades its title', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'row', text: '' }])
    await page.route('**/api/link-title*', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ url: 'https://example.com/guide', title: 'Example Guide' }),
      })
    })

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.evaluate(() => navigator.clipboard.writeText('Read https://example.com/guide today'))

    await setCaret(page, ids.row, 0)
    await page.keyboard.press(modifier + '+v')

    const link = nodeRow(page, ids.row).locator('a.external-link')
    await expect(link).toHaveText('Example Guide')
    await expect(link).toHaveAttribute('href', 'https://example.com/guide')
    await expect(nodeContent(page, ids.row)).toHaveText('Read Example Guide today')
  })

  test('typing an external URL followed by Space auto-links it immediately', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'row', text: '' }])
    await setCaret(page, ids.row, 0)
    await page.keyboard.type('See https://example.com ')
    const link = nodeRow(page, ids.row).locator('a.external-link')
    await expect(link).toHaveText('https://example.com')
    await expect(link).toHaveAttribute('href', 'https://example.com')
  })

  test('delayed auto-title update does not steal focus from another row', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'first', text: '' },
      { key: 'second', text: 'Working here' },
    ])
    let releaseTitle!: () => void
    const gate = new Promise<void>(resolve => { releaseTitle = resolve })
    await page.route('**/api/link-title*', async route => {
      await gate
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ url: YT_URL, title: YT_TITLE }),
      })
    })

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.evaluate(url => navigator.clipboard.writeText(url), YT_URL)

    await setCaret(page, ids.first, 0)
    await page.keyboard.press(modifier + '+v')
    await expect(nodeRow(page, ids.first).locator('a.external-link')).toHaveText(YT_URL)

    // Switch focus to second row before title resolves
    await setCaret(page, ids.second, 'end')
    await expect(nodeContent(page, ids.second)).toBeFocused()
    releaseTitle()

    await expect(nodeRow(page, ids.first).locator('a.external-link')).toHaveText(YT_TITLE)
    await expect(nodeContent(page, ids.second)).toBeFocused()
  })
})
