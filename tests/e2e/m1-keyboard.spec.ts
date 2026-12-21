import { test, expect } from './fixtures/outliner.fixture';
import { M1_KEYBOARD_TREE } from './fixtures/trees';
import { getFocusState, getVisibleTree, setCaret } from './helpers/caret';
import { expectCaretAt, expectVisibleTreeMatches } from './helpers/assertions';

test.describe('M1 Keyboard & Caret State Machine', () => {
  test('Enter at end of EXPANDED parent creates FIRST child (not sibling)', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE);
    await setCaret(page, ids.expandedParent, 'end');
    await page.keyboard.press('Enter');
    await expectVisibleTreeMatches(page, [
      { placementId: ids.expandedParent, depth: 0, text: 'Expanded Parent' },
      { depth: 1, text: '' },
      { placementId: ids.leafAlpha, depth: 1, text: 'Alpha Beta' },
      { placementId: ids.emptyLeaf, depth: 1, text: '' },
      { placementId: ids.collapsedParent, depth: 0, collapsed: true, text: 'Collapsed Parent' },
      { placementId: ids.emptyParent, depth: 0, text: '' },
      { placementId: ids.emptyParentChild, depth: 1, text: 'Must Survive' },
      { placementId: ids.lastSibling, depth: 0, text: 'Last Sibling' },
    ]);
    const rows = await getVisibleTree(page);
    await expectCaretAt(page, { placementId: rows[1].placementId, offset: 0, text: '' });
    await reloadAndWait();
    const afterReload = await getVisibleTree(page);
    expect(afterReload[1].depth).toBe(1);
    expect(afterReload[1].text).toBe('');
  });
  test('Enter at end of COLLAPSED parent creates NEXT sibling (does not expand)', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE);
    await setCaret(page, ids.collapsedParent, 'end');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await getVisibleTree(page)).length).toBe(8);
    const rows = await getVisibleTree(page);
    const collapsedIdx = rows.findIndex((r) => r.placementId === ids.collapsedParent);
    expect(rows[collapsedIdx].collapsed).toBe(true);
    expect(rows[collapsedIdx + 1].depth).toBe(0);
    expect(rows[collapsedIdx + 1].text).toBe('');
    await expectCaretAt(page, { placementId: rows[collapsedIdx + 1].placementId, offset: 0 });
  });
  test('Enter in middle of node splits text and places caret at offset 0 of new node', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE);
    await setCaret(page, ids.leafAlpha, 5);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await getVisibleTree(page)).find((r) => r.placementId === ids.leafAlpha)?.text).toBe('Alpha');
    const rows = await getVisibleTree(page);
    const alphaIdx = rows.findIndex((r) => r.placementId === ids.leafAlpha);
    expect(rows[alphaIdx + 1].text).toBe(' Beta');
    await expectCaretAt(page, { placementId: rows[alphaIdx + 1].placementId, offset: 0, text: ' Beta' });
  });
  test('Backspace on EMPTY parent with children MUST NOT delete node or children', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE);
    await setCaret(page, ids.emptyParent, 0);
    await page.keyboard.press('Backspace');
    const rows = await getVisibleTree(page);
    expect(rows.some((r) => r.placementId === ids.emptyParent)).toBe(true);
    expect(rows.some((r) => r.placementId === ids.emptyParentChild)).toBe(true);
    await expectCaretAt(page, { placementId: ids.emptyParent, offset: 0 });
  });
  test('Backspace on EMPTY leaf deletes it and places caret at end of previous visible node', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE);
    await setCaret(page, ids.emptyLeaf, 0);
    await page.keyboard.press('Backspace');
    await expect.poll(async () => (await getVisibleTree(page)).some((r) => r.placementId === ids.emptyLeaf)).toBe(false);
    await expectCaretAt(page, { placementId: ids.leafAlpha, offset: 'Alpha Beta'.length, text: 'Alpha Beta' });
  });
  test('Tab / Shift+Tab indents and outdents while preserving caret offset', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE);
    await setCaret(page, ids.lastSibling, 4);
    await page.keyboard.press('Tab');
    await expect.poll(async () => (await getVisibleTree(page)).find((r) => r.placementId === ids.lastSibling)?.depth).toBe(1);
    await expectCaretAt(page, { placementId: ids.lastSibling, offset: 4 });
    await page.keyboard.press('Shift+Tab');
    await expect.poll(async () => (await getVisibleTree(page)).find((r) => r.placementId === ids.lastSibling)?.depth).toBe(0);
    await expectCaretAt(page, { placementId: ids.lastSibling, offset: 4 });
  });
  test('ArrowUp from node after collapsed parent skips hidden children', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE);
    await setCaret(page, ids.emptyParent, 0);
    await page.keyboard.press('ArrowUp');
    const state = await getFocusState(page);
    expect(state.active?.placementId).toBe(ids.collapsedParent);
    expect(state.selection.insideActiveElement).toBe(true);
  });
});
