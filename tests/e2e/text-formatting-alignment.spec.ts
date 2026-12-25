import { test, expect, type Page } from './fixtures/outliner.fixture'
import { nodeContent, nodeRow } from './helpers/caret'

async function selectSubstring(page: Page, placementId: string, needle: string) {
  const found = await nodeContent(page, placementId).evaluate((element, targetText) => {
    const el = element as HTMLElement
    el.focus()
    const full = el.textContent ?? ''
    const start = full.indexOf(targetText)
    if (start < 0) return null
    const end = start + targetText.length
    const textNode = el.firstChild
    if (!textNode) return null
    const range = document.createRange()
    range.setStart(textNode, start)
    range.setEnd(textNode, end)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
    const rect = range.getBoundingClientRect()
    return { start, end, width: rect.width, left: rect.left, top: rect.top, height: rect.height }
  }, needle)
  expect(found).not.toBeNull()
  return found!
}

async function previewSubstringRect(page: Page, placementId: string, needle: string) {
  return nodeRow(page, placementId).locator('.rich-preview').evaluate((root, targetText) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    let combined = ''
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const t = node as Text
      nodes.push(t)
      combined += t.data
    }
    const start = combined.indexOf(targetText)
    if (start < 0) return null
    const end = start + targetText.length
    const locate = (offset: number) => {
      let rem = offset
      for (const n of nodes) {
        if (rem <= n.data.length) return { node: n, offset: rem }
        rem -= n.data.length
      }
      const last = nodes[nodes.length - 1]
      return { node: last, offset: last.data.length }
    }
    const s = locate(start)
    const e = locate(end)
    const range = document.createRange()
    range.setStart(s.node, s.offset)
    range.setEnd(e.node, e.offset)
    const rect = range.getBoundingClientRect()
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }
  }, needle)
}

test('bold, italic, and inline code match plain-content selection width with zero overhang', async ({ outlinerPage: page, seedTree }) => {
  const sample = 'In Workflowy, you can use rich text tools to adjust how your texts look every single day #work 2026-12-25'
  const ids = await seedTree([{ key: 'line', text: sample }])
  const row = nodeRow(page, ids.line)
  const preview = row.locator('.rich-preview')

  // 1. Bold a long substring and verify exact bounding width matches plain-content selection
  const boldPhrase = 'rich text tools to adjust how your texts'
  const boldSel = await selectSubstring(page, ids.line, boldPhrase)
  await page.getByTestId('format-bold').click()
  const boldEl = preview.locator('b').first()
  await expect(boldEl).toHaveText(boldPhrase)
  const boldWidth = await boldEl.evaluate(el => {
    const r = document.createRange()
    r.selectNodeContents(el)
    return r.getBoundingClientRect().width
  })
  expect(Math.abs(boldWidth - boldSel.width)).toBeLessThanOrEqual(1.0)

  // 2. Visually mouse-drag over "every single" AFTER the bold span using .rich-preview coordinates
  const dragTarget = await previewSubstringRect(page, ids.line, 'every single')
  expect(dragTarget).not.toBeNull()
  const y = dragTarget!.top + dragTarget!.height / 2
  await page.mouse.move(dragTarget!.left + 1, y)
  await page.mouse.down()
  await page.mouse.move(dragTarget!.right - 1, y, { steps: 8 })
  await page.mouse.up()
  await expect(page.getByTestId('selection-toolbar')).toBeVisible()
  await page.getByTestId('format-bold').click()
  await expect(preview.locator('b')).toHaveText([boldPhrase, 'every single'])

  // 3. Italicize "#work 2026-12-25" and verify tag + date are wrapped in <i> and aligned
  const tailPhrase = '#work 2026-12-25'
  const tailSel = await selectSubstring(page, ids.line, tailPhrase)
  await page.getByTestId('format-italic').click()
  const italicEl = preview.locator('i').first()
  await expect(italicEl).toHaveText(tailPhrase)
  const italicWidth = await italicEl.evaluate(el => {
    const r = document.createRange()
    r.selectNodeContents(el)
    return r.getBoundingClientRect().width
  })
  expect(Math.abs(italicWidth - tailSel.width)).toBeLessThanOrEqual(1.0)

  // 4. Inline code on "tools" matches selection width within 1px
  const codeSel = await selectSubstring(page, ids.line, 'tools')
  await page.getByTestId('format-code').click()
  const codeEl = preview.locator('code.inline-code').first()
  await expect(codeEl).toHaveText('tools')
  const codeWidth = await codeEl.evaluate(el => {
    const r = document.createRange()
    r.selectNodeContents(el)
    return r.getBoundingClientRect().width
  })
  expect(Math.abs(codeWidth - codeSel.width)).toBeLessThanOrEqual(1.0)
})
