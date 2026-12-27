import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from './fixtures/outliner.fixture'
import { nodeContent, nodeRow, setCaret } from './helpers/caret'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

async function openSettings(page: Page) {
  await page.getByTestId('more-menu-button').click()
  await expect(page.getByTestId('more-menu')).toBeVisible()
  await page.getByTestId('more-menu-settings').click()
  const modal = page.getByTestId('settings-modal')
  await expect(modal).toBeVisible()
  return modal
}

async function selectRange(page: Page, placementId: string, start: number, end: number) {
  const content = nodeContent(page, placementId)
  await content.waitFor({ state: 'visible' })
  await content.click()
  await content.evaluate(
    (el, [from, to]) => {
      const htmlEl = el as HTMLElement
      htmlEl.focus()
      const walker = document.createTreeWalker(htmlEl, NodeFilter.SHOW_TEXT)
      const nodes: Text[] = []
      for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
      const locate = (offset: number) => {
        let rem = offset
        for (const tn of nodes) {
          const len = tn.textContent?.length ?? 0
          if (rem <= len) return { node: tn, offset: rem }
          rem -= len
        }
        const last = nodes[nodes.length - 1]
        return last ? { node: last, offset: last.length } : { node: htmlEl, offset: 0 }
      }
      const a = locate(from)
      const b = locate(to)
      const range = document.createRange()
      range.setStart(a.node, a.offset)
      range.setEnd(b.node, b.offset)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
    },
    [start, end] as const,
  )
}

async function measureLastCharRight(page: Page, placementId: string) {
  return nodeRow(page, placementId).evaluate((row) => {
    const plain = row.querySelector('.plain-content') as HTMLElement
    const rich = row.querySelector('.rich-preview') as HTMLElement
    const getLastCharRect = (root: HTMLElement) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let lastText: Text | null = null
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if ((n.textContent?.length ?? 0) > 0) lastText = n as Text
      }
      if (!lastText) return null
      const len = lastText.textContent!.length
      const range = document.createRange()
      range.setStart(lastText, len - 1)
      range.setEnd(lastText, len)
      const r = range.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    }
    const pStyle = getComputedStyle(plain)
    const rStyle = getComputedStyle(rich)
    const pRect = plain.getBoundingClientRect()
    const rRect = rich.getBoundingClientRect()
    return {
      styleEqual:
        pStyle.fontFamily === rStyle.fontFamily &&
        pStyle.fontSize === rStyle.fontSize &&
        pStyle.lineHeight === rStyle.lineHeight &&
        pStyle.fontWeight === rStyle.fontWeight &&
        pStyle.letterSpacing === rStyle.letterSpacing,
      pStyle: {
        fontFamily: pStyle.fontFamily,
        fontSize: pStyle.fontSize,
        lineHeight: pStyle.lineHeight,
        fontWeight: pStyle.fontWeight,
        letterSpacing: pStyle.letterSpacing,
      },
      rStyle: {
        fontFamily: rStyle.fontFamily,
        fontSize: rStyle.fontSize,
        lineHeight: rStyle.lineHeight,
        fontWeight: rStyle.fontWeight,
        letterSpacing: rStyle.letterSpacing,
      },
      plainBox: { width: pRect.width, height: pRect.height },
      richBox: { width: rRect.width, height: rRect.height },
      plainLast: getLastCharRect(plain),
      richLast: getLastCharRect(rich),
    }
  })
}

test.describe('Typography principles verification', () => {
  test('Inter Variable loads, type scale & optical rhythm hold, density & font x-height scaling work', async ({ outlinerPage: page, seedTree }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const ids = await seedTree([
      { key: 'intro', text: 'Intro bullet for asymmetric spacing' },
      { key: 'h1', text: 'Heading One Typography' },
      { key: 'body1', text: 'Body paragraph line with comfortable reading measure and balanced optical weight.' },
      { key: 'h2', text: 'Heading Two Section' },
      { key: 'h3', text: 'Heading Three Subsection' },
      { key: 'para', text: 'Paragraph text inherits the body scale seamlessly.' },
      { key: 'code', text: 'const measure = 660;' },
      { key: 'num1', text: 'First numbered item' },
    ])

    // Apply node types and note using real editor shortcuts
    await setCaret(page, ids.h1, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit1`)
    await expect(nodeRow(page, ids.h1)).toHaveAttribute('data-node-type', 'h1')

    await setCaret(page, ids.body1, 'end')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('Secondary note line with generous 19px leading for multi-line readability.')
    await page.keyboard.press('Escape')
    await expect(nodeRow(page, ids.body1).locator('.note-editor')).toBeVisible()

    await setCaret(page, ids.h2, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit2`)
    await expect(nodeRow(page, ids.h2)).toHaveAttribute('data-node-type', 'h2')

    await setCaret(page, ids.h3, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit3`)
    await expect(nodeRow(page, ids.h3)).toHaveAttribute('data-node-type', 'h3')

    await setCaret(page, ids.para, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit4`)
    await expect(nodeRow(page, ids.para)).toHaveAttribute('data-node-type', 'paragraph')

    await setCaret(page, ids.code, 'end')
    await page.keyboard.press(`Alt+${MOD}+Digit6`)
    await expect(nodeRow(page, ids.code)).toHaveAttribute('data-node-type', 'code-block')

    await setCaret(page, ids.num1, 0)
    await page.keyboard.type('1. ')
    await expect(nodeRow(page, ids.num1)).toHaveAttribute('data-node-type', 'numbered')

    // 1. Webfont loaded
    await page.evaluate(() => document.fonts.ready)
    const fontInfo = await page.evaluate(() => ({
      rootFamily: getComputedStyle(document.documentElement).fontFamily,
      loadedInter: [...document.fonts].some((f) => f.family.includes('Inter Variable') && f.status === 'loaded'),
    }))
    expect(fontInfo.rootFamily).toContain('Inter Variable')
    expect(fontInfo.loadedInter).toBe(true)

    // 2. Type scale, optical tracking & leading ratios, asymmetric heading spacing
    const metrics = await page.evaluate((map) => {
      const read = (id: string) => {
        const row = document.querySelector(`[data-testid="node-row"][data-placement-id="${id}"]`) as HTMLElement
        const content = row.querySelector('[data-testid="node-content"]') as HTMLElement
        const rs = getComputedStyle(row)
        const cs = getComputedStyle(content)
        return {
          fontSize: parseFloat(cs.fontSize),
          lineHeight: parseFloat(cs.lineHeight),
          letterSpacing: cs.letterSpacing === 'normal' ? 0 : parseFloat(cs.letterSpacing),
          paddingTop: parseFloat(rs.paddingTop),
          paddingBottom: parseFloat(rs.paddingBottom),
          fontWeight: cs.fontWeight,
        }
      }
      const noteEl = document.querySelector(`[data-testid="node-row"][data-placement-id="${map.body1}"] .note-editor`) as HTMLElement
      const ns = getComputedStyle(noteEl)
      const pageEl = document.querySelector('article.wf-page') as HTMLElement
      const ps = getComputedStyle(pageEl)
      const searchInput = document.querySelector('.search-field input') as HTMLElement
      const ss = getComputedStyle(searchInput)
      const numMarker = document.querySelector(`[data-testid="node-row"][data-placement-id="${map.num1}"] .wf-numbered-marker`) as HTMLElement

      return {
        h1: read(map.h1),
        h2: read(map.h2),
        h3: read(map.h3),
        body: read(map.body1),
        para: read(map.para),
        note: { fontSize: parseFloat(ns.fontSize), lineHeight: parseFloat(ns.lineHeight) },
        measure: pageEl.clientWidth - parseFloat(ps.paddingLeft) - parseFloat(ps.paddingRight),
        searchInput: { fontSize: parseFloat(ss.fontSize), lineHeight: parseFloat(ss.lineHeight) },
        numTabular: getComputedStyle(numMarker).fontVariantNumeric,
      }
    }, ids)

    expect(metrics.h1.fontSize).toBe(24)
    expect(metrics.h2.fontSize).toBe(20)
    expect(metrics.h3.fontSize).toBe(17)
    expect(metrics.body.fontSize).toBe(15)
    expect(metrics.para.fontSize).toBe(15)
    expect(metrics.note.fontSize).toBe(13)
    expect(metrics.note.lineHeight).toBe(19)
    expect(metrics.body.fontWeight).toBe('440')

    // Optical heading line-height ratio tighter than body (1.60), negative tracking on headings
    const bodyRatio = metrics.body.lineHeight / metrics.body.fontSize
    expect(metrics.h1.lineHeight / metrics.h1.fontSize).toBeLessThan(bodyRatio)
    expect(metrics.h2.lineHeight / metrics.h2.fontSize).toBeLessThan(bodyRatio)
    expect(metrics.h3.lineHeight / metrics.h3.fontSize).toBeLessThan(bodyRatio)
    expect(metrics.h1.letterSpacing).toBeLessThan(0)
    expect(metrics.h2.letterSpacing).toBeLessThan(0)
    expect(metrics.h3.letterSpacing).toBeLessThan(0)

    // Asymmetric vertical rhythm ("收紧标题下方、放宽标题上方")
    expect(metrics.h1.paddingTop).toBeGreaterThanOrEqual(metrics.h1.paddingBottom * 3)
    expect(metrics.h2.paddingTop).toBeGreaterThanOrEqual(metrics.h2.paddingBottom * 3)
    expect(metrics.h3.paddingTop).toBeGreaterThanOrEqual(metrics.h3.paddingBottom * 3)

    // Measure <= 680px, descender-safe search input, tabular numerals
    expect(metrics.measure).toBeLessThanOrEqual(680)
    expect(metrics.searchInput.lineHeight).toBeGreaterThanOrEqual(metrics.searchInput.fontSize * 1.35)
    expect(metrics.numTabular).toContain('tabular-nums')

    // 3. Density bug fix + Settings modal proximity
    const modal = await openSettings(page)
    const proximity = await page.evaluate(() => {
      const body = document.querySelector('.wf-settings-body') as HTMLElement
      const labelRow = document.querySelector('.wf-settings-label-row') as HTMLElement
      return {
        outerGap: parseFloat(getComputedStyle(body).rowGap),
        innerGap: parseFloat(getComputedStyle(labelRow).rowGap),
      }
    })
    expect(proximity.outerGap).toBeGreaterThanOrEqual(proximity.innerGap * 4)

    await page.getByTestId('setting-density-compact').click()
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
    const compact = await nodeContent(page, ids.body1).evaluate((el) => ({
      fontSize: parseFloat(getComputedStyle(el).fontSize),
      lineHeight: parseFloat(getComputedStyle(el).lineHeight),
    }))
    expect(compact.fontSize).toBe(14)
    expect(compact.lineHeight).toBe(21)

    await openSettings(page)
    await page.getByTestId('setting-density-comfortable').click()
    await page.keyboard.press('Escape')
    const comfortable = await nodeContent(page, ids.body1).evaluate((el) => ({
      fontSize: parseFloat(getComputedStyle(el).fontSize),
      lineHeight: parseFloat(getComputedStyle(el).lineHeight),
    }))
    expect(comfortable.fontSize).toBe(16)
    expect(comfortable.lineHeight).toBe(26)

    // 4. Font x-height optical scaling (serif larger, mono smaller, both reset tracking)
    await openSettings(page)
    await page.getByTestId('setting-density-default').click()
    await page.getByTestId('setting-font-serif').click()
    await page.keyboard.press('Escape')
    const serif = await nodeContent(page, ids.body1).evaluate((el) => ({
      fontSize: parseFloat(getComputedStyle(el).fontSize),
      letterSpacing: getComputedStyle(el).letterSpacing,
    }))
    expect(serif.fontSize).toBeGreaterThan(15)
    expect(serif.letterSpacing).toBe('normal')

    await openSettings(page)
    await page.getByTestId('setting-font-mono').click()
    await page.keyboard.press('Escape')
    const mono = await nodeContent(page, ids.body1).evaluate((el) => ({
      fontSize: parseFloat(getComputedStyle(el).fontSize),
      letterSpacing: getComputedStyle(el).letterSpacing,
    }))
    expect(mono.fontSize).toBeLessThan(15)
    expect(mono.letterSpacing).toBe('normal')

    // Restore sans
    await openSettings(page)
    await page.getByTestId('setting-font-sans').click()
    await page.keyboard.press('Escape')

    // Optional screenshot capture
    const shotsDir = process.env.TYPO_SHOTS_DIR
    if (shotsDir) {
      mkdirSync(shotsDir, { recursive: true })
      await page.mouse.move(5, 5)
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.screenshot({ path: join(shotsDir, 'outline-light.png'), fullPage: true })
      await openSettings(page)
      await page.screenshot({ path: join(shotsDir, 'settings-modal.png') })
      await page.getByTestId('setting-theme-dark').click()
      await page.keyboard.press('Escape')
      await page.waitForTimeout(100)
      await page.screenshot({ path: join(shotsDir, 'outline-dark.png'), fullPage: true })
    }
  })

  test('dual-layer plain-content and rich-preview stay pixel-aligned across Latin bold/italic and CJK+Latin text', async ({ outlinerPage: page, seedTree }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const ids = await seedTree([
      { key: 'latin', text: 'Ship bold italic and link text cleanly' },
      { key: 'cjk', text: '导出PNG文件 128GB 完成' },
    ])

    // Apply bold + italic on Latin row
    await selectRange(page, ids.latin, 5, 9)
    await page.keyboard.press(`${MOD}+b`)
    await expect(nodeRow(page, ids.latin).locator('.rich-preview b')).toHaveText('bold')

    await selectRange(page, ids.latin, 10, 16)
    await page.keyboard.press(`${MOD}+i`)
    await expect(nodeRow(page, ids.latin).locator('.rich-preview i')).toHaveText('italic')

    // Apply bold on "PNG" inside mixed CJK+Latin row
    await selectRange(page, ids.cjk, 2, 5)
    await page.keyboard.press(`${MOD}+b`)
    await expect(nodeRow(page, ids.cjk).locator('.rich-preview b')).toHaveText('PNG')

    await setCaret(page, ids.cjk, 'end')
    await page.evaluate(() => document.fonts.ready)

    const latinMeasure = await measureLastCharRight(page, ids.latin)
    expect(latinMeasure.styleEqual).toBe(true)
    expect(Math.abs(latinMeasure.plainBox.width - latinMeasure.richBox.width)).toBeLessThan(0.5)
    expect(Math.abs(latinMeasure.plainBox.height - latinMeasure.richBox.height)).toBeLessThan(0.5)
    expect(latinMeasure.plainLast).not.toBeNull()
    expect(latinMeasure.richLast).not.toBeNull()
    expect(Math.abs(latinMeasure.plainLast!.right - latinMeasure.richLast!.right)).toBeLessThan(1.5)

    const cjkMeasure = await measureLastCharRight(page, ids.cjk)
    expect(cjkMeasure.styleEqual).toBe(true)
    expect(Math.abs(cjkMeasure.plainBox.width - cjkMeasure.richBox.width)).toBeLessThan(0.5)
    expect(Math.abs(cjkMeasure.plainBox.height - cjkMeasure.richBox.height)).toBeLessThan(0.5)
    expect(cjkMeasure.plainLast).not.toBeNull()
    expect(cjkMeasure.richLast).not.toBeNull()
    const cjkDrift = Math.abs(cjkMeasure.plainLast!.right - cjkMeasure.richLast!.right)
    expect(cjkDrift, `CJK+Latin dual-layer drift: plain=${cjkMeasure.plainLast?.right}, rich=${cjkMeasure.richLast?.right}`).toBeLessThan(1.5)

    // Verify dark mode body weight adjustment
    const lightWeight = await nodeContent(page, ids.latin).evaluate((el) => getComputedStyle(el).fontWeight)
    expect(lightWeight).toBe('440')
    await openSettings(page)
    await page.getByTestId('setting-theme-dark').click()
    await page.keyboard.press('Escape')
    const darkWeight = await nodeContent(page, ids.latin).evaluate((el) => getComputedStyle(el).fontWeight)
    expect(darkWeight).toBe('400')
  })

  test('tabular numerals on date tags', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([{ key: 'd', text: 'Ship ' }])
    await setCaret(page, ids.d, 'end')
    await page.keyboard.type('2026-12-27')
    const suggest = page.getByTestId('date-suggestion-popup')
    await expect(suggest).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(nodeRow(page, ids.d).locator('time.date-tag')).toBeVisible()
    const fvn = await nodeRow(page, ids.d).locator('time.date-tag').evaluate((el) => getComputedStyle(el).fontVariantNumeric)
    expect(fvn).toContain('tabular-nums')
  })

  test('accent alias, full-width Date format select, and inline board breakout without horizontal overflow', async ({ outlinerPage: page, seedTree }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const ids = await seedTree([
      {
        key: 'board',
        text: 'Inline Board',
        children: [
          { key: 'col1', text: 'Todo', children: [{ key: 'c1', text: 'Task 1' }] },
          { key: 'col2', text: 'Doing', children: [{ key: 'c2', text: 'Task 2' }] },
          { key: 'col3', text: 'Done', children: [{ key: 'c3', text: 'Task 3' }] },
        ],
      },
    ])

    // 1. Mobile quick-add FAB uses defined --accent token (visible blue in light mode)
    const fabBg = await page.locator('.wf-mobile-quick-add').evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(fabBg).toBe('rgb(0, 122, 184)')

    // 2. Settings Date format select spans full width (wider than Time format)
    await openSettings(page)
    const selectWidths = await page.evaluate(() => {
      const dateEl = document.querySelector('#setting-date-format') as HTMLElement
      const timeEl = document.querySelector('#setting-time-format') as HTMLElement
      return {
        dateWidth: dateEl.getBoundingClientRect().width,
        timeWidth: timeEl.getBoundingClientRect().width,
      }
    })
    expect(selectWidths.dateWidth).toBeGreaterThan(selectWidths.timeWidth * 1.5)
    await page.keyboard.press('Escape')

    // 3. Inline board breaks out wider than the 660px prose column without scrolling <main>
    const row = nodeRow(page, ids.board)
    await row.hover()
    await row.getByTestId('mirror-menu-button').click()
    const menu = page.getByTestId('mirror-menu')
    await expect(menu).toBeVisible()
    await menu.getByRole('button', { name: 'Board', exact: true }).click()
    const boardEl = page.locator('.inline-board')
    await expect(boardEl).toBeVisible()

    const layout = await page.evaluate(() => {
      const main = document.querySelector('main') as HTMLElement
      const article = document.querySelector('article.wf-page') as HTMLElement
      const as = getComputedStyle(article)
      const proseWidth = article.clientWidth - parseFloat(as.paddingLeft) - parseFloat(as.paddingRight)
      const inlineBoard = document.querySelector('.inline-board') as HTMLElement
      return {
        proseWidth,
        boardWidth: inlineBoard.getBoundingClientRect().width,
        mainScrollWidth: main.scrollWidth,
        mainClientWidth: main.clientWidth,
      }
    })
    expect(layout.boardWidth).toBeGreaterThan(layout.proseWidth)
    expect(layout.mainScrollWidth).toBeLessThanOrEqual(layout.mainClientWidth)
  })
})
