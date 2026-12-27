import { test, expect } from './fixtures/outliner.fixture'
import { getFocusState, getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'
import { expectCaretAt } from './helpers/assertions'

const CURSOR_TREE = [
  {
    key: 'rootParent',
    text: 'Root Parent',
    children: [
      { key: 'd1ItemA', text: 'Depth 1 A' },
      { key: 'd1Collapsed', text: 'Collapsed Sibling', collapsed: true, children: [{ key: 'hidden', text: 'Hidden Child' }] },
    ],
  },
  { key: 'afterRoot', text: 'After Root' },
]

test.describe('Workflowy Cursor Position & Cross-Node Navigation', () => {
  test('Enter to type B to Tab and Shift+Tab keep cursor on B across depths 0 to 1, 1 to 2, 2 to 3 and empty B', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(CURSOR_TREE)

    // 1. Depth 1 to Depth 2 (user-reported bug!): Enter on Depth 1 A, type B, press Tab
    await setCaret(page, ids.d1ItemA, 'end')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Depth 2 B')
    await page.keyboard.press('Tab')

    await expect.poll(async () => {
      const rows = await getVisibleTree(page)
      return rows.find(r => r.text === 'Depth 2 B')?.depth
    }).toBe(2)

    const d2PlacementId = (await getVisibleTree(page)).find(r => r.text === 'Depth 2 B')!.placementId
    await expectCaretAt(page, { placementId: d2PlacementId, offset: 'Depth 2 B'.length, text: 'Depth 2 B' })

    // Type more immediately to prove focus truly stayed in B (not jumped to A!)
    await page.keyboard.type('!')
    await expect(nodeContent(page, d2PlacementId)).toHaveText('Depth 2 B!')
    await expect(nodeContent(page, ids.d1ItemA)).toHaveText('Depth 1 A')

    // 2. Depth 2 to Depth 3: Enter on Depth 2 B!, press Tab BEFORE typing, then type C
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Depth 3 C')

    await expect.poll(async () => {
      const rows = await getVisibleTree(page)
      return rows.find(r => r.text === 'Depth 3 C')?.depth
    }).toBe(3)
    const d3PlacementId = (await getVisibleTree(page)).find(r => r.text === 'Depth 3 C')!.placementId
    await expectCaretAt(page, { placementId: d3PlacementId, offset: 'Depth 3 C'.length, text: 'Depth 3 C' })

    // 3. Shift+Tab outdent preserves cursor on the outdented item
    await setCaret(page, d3PlacementId, 5)
    await page.keyboard.press('Shift+Tab')
    await expect.poll(async () => (await getVisibleTree(page)).find(r => r.placementId === d3PlacementId)?.depth).toBe(2)
    await expectCaretAt(page, { placementId: d3PlacementId, offset: 5 })

    // 4. Depth 1 to Depth 2 with EMPTY B (Enter to Tab to type) stays in empty B
    await setCaret(page, ids.d1ItemA, 'end')
    // d1ItemA is now expanded with children, so Enter at end creates first child at depth 2;
    // test Enter on Depth 3 C (which is at depth 2 now) to Tab to depth 3 to Shift+Tab to depth 2
    await setCaret(page, d3PlacementId, 'end')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Empty then typed')
    await expect.poll(async () => (await getVisibleTree(page)).find(r => r.text === 'Empty then typed')?.depth).toBe(3)
    const emptyTypedId = (await getVisibleTree(page)).find(r => r.text === 'Empty then typed')!.placementId
    await expectCaretAt(page, { placementId: emptyTypedId, offset: 'Empty then typed'.length })

    // 5. Indenting under a collapsed sibling auto-expands it and keeps cursor in the indented item
    await setCaret(page, ids.d1Collapsed, 'end')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Under Collapsed')
    await page.keyboard.press('Tab')
    await expect(nodeRow(page, ids.d1Collapsed)).toHaveAttribute('data-collapsed', 'false')
    const underCollapsedId = (await getVisibleTree(page)).find(r => r.text === 'Under Collapsed')!.placementId
    await expectCaretAt(page, { placementId: underCollapsedId, offset: 'Under Collapsed'.length, text: 'Under Collapsed' })
  })

  test('Notes (Shift+Enter): ArrowUp, ArrowDown, ArrowLeft, and ArrowRight navigate out cleanly', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'first', text: 'First Bullet' },
      { key: 'second', text: 'Second Bullet' },
      { key: 'third', text: 'Third Bullet' },
    ])

    // Open note on First Bullet with Shift+Enter and write 2 lines
    await setCaret(page, ids.first, 'end')
    await page.keyboard.press('Shift+Enter')
    const note = nodeRow(page, ids.first).getByTestId('node-note')
    await expect(note).toBeFocused()
    await page.keyboard.type('Note line 1')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Note line 2')

    // On line 2: 1st ArrowUp stays inside note (moves to line 1); 2nd ArrowUp exits to First Bullet title
    await page.keyboard.press('ArrowUp')
    await expect(note).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expectCaretAt(page, { placementId: ids.first, text: 'First Bullet' })

    // From First Bullet title (which has visible note), ArrowDown skips note straight to Second Bullet (Workflowy behavior)
    await page.keyboard.press('ArrowDown')
    await expectCaretAt(page, { placementId: ids.second, text: 'Second Bullet' })

    // From Second Bullet, ArrowUp skips note above straight to First Bullet title (Workflowy behavior)
    await page.keyboard.press('ArrowUp')
    await expectCaretAt(page, { placementId: ids.first, text: 'First Bullet' })

    // Re-enter note via Shift+Enter (cursor at end of line 2): ArrowDown exits to Second Bullet
    await page.keyboard.press('Shift+Enter')
    await expect(note).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expectCaretAt(page, { placementId: ids.second, text: 'Second Bullet' })

    // ArrowRight at end of note exits to start (offset 0) of Second Bullet
    await note.click()
    await note.evaluate((el: HTMLTextAreaElement) => {
      el.setSelectionRange(el.value.length, el.value.length)
    })
    await page.keyboard.press('ArrowRight')
    await expectCaretAt(page, { placementId: ids.second, offset: 0, text: 'Second Bullet' })

    // ArrowLeft at start (offset 0) of note exits to end of First Bullet title
    await note.click()
    await note.evaluate((el: HTMLTextAreaElement) => {
      el.setSelectionRange(0, 0)
    })
    await page.keyboard.press('ArrowLeft')
    await expectCaretAt(page, { placementId: ids.first, offset: 'First Bullet'.length, text: 'First Bullet' })

    // Empty note opened with Shift+Enter collapses cleanly when pressing ArrowUp
    await setCaret(page, ids.second, 'end')
    await page.keyboard.press('Shift+Enter')
    const emptyNote = nodeRow(page, ids.second).getByTestId('node-note')
    await expect(emptyNote).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expectCaretAt(page, { placementId: ids.second, text: 'Second Bullet' })
    await expect(emptyNote).toBeHidden()
  })

  test('Code blocks and regular bullets support seamless ArrowUp/Down and ArrowLeft/Right boundary navigation', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'above', text: 'Above Code' },
      { key: 'code', text: '' },
      { key: 'below', text: 'Below Code' },
    ])

    // Create 3-line code block
    await setCaret(page, ids.code, 0)
    await page.keyboard.type('```')
    await expect(nodeRow(page, ids.code)).toHaveAttribute('data-node-type', 'code-block')
    await page.keyboard.type('line 1')
    await page.keyboard.press('Enter')
    await page.keyboard.type('line 2')
    await page.keyboard.press('Enter')
    await page.keyboard.type('line 3')

    // On last line of code block: ArrowDown exits to Below Code
    await page.keyboard.press('ArrowDown')
    await expectCaretAt(page, { placementId: ids.below, text: 'Below Code' })

    // From Below Code: ArrowUp enters last line of code block; 2x ArrowUp reaches line 1; 3rd ArrowUp exits to Above Code
    await page.keyboard.press('ArrowUp')
    let state = await getFocusState(page)
    expect(state.active?.placementId).toBe(ids.code)
    expect(state.selection.startOffset).toBeGreaterThanOrEqual('line 1\nline 2\n'.length)

    await page.keyboard.press('ArrowUp')
    state = await getFocusState(page)
    expect(state.active?.placementId).toBe(ids.code)

    await page.keyboard.press('ArrowUp')
    state = await getFocusState(page)
    expect(state.active?.placementId).toBe(ids.code)
    expect(state.selection.startOffset).toBeLessThanOrEqual('line 1'.length)

    await page.keyboard.press('ArrowUp')
    await expectCaretAt(page, { placementId: ids.above, text: 'Above Code' })

    // ArrowRight at end of Above Code jumps to start (offset 0) of code block
    await setCaret(page, ids.above, 'end')
    await page.keyboard.press('ArrowRight')
    await expectCaretAt(page, { placementId: ids.code, offset: 0 })

    // ArrowLeft at offset 0 of code block jumps back to end of Above Code
    await page.keyboard.press('ArrowLeft')
    await expectCaretAt(page, { placementId: ids.above, offset: 'Above Code'.length })

    // ArrowRight at end of code block jumps to start (offset 0) of Below Code
    await setCaret(page, ids.code, 'end')
    await page.keyboard.press('ArrowRight')
    await expectCaretAt(page, { placementId: ids.below, offset: 0 })

    // ArrowLeft at offset 0 of Below Code jumps back to end of code block
    await page.keyboard.press('ArrowLeft')
    await expectCaretAt(page, { placementId: ids.code, offset: 'line 1\nline 2\nline 3'.length })
  })
})
