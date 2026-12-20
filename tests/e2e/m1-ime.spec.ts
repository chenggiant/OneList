import { test, expect } from './fixtures/outliner.fixture';
import { M1_KEYBOARD_TREE } from './fixtures/trees';
import { getVisibleTree, setCaret } from './helpers/caret';
import { expectCaretAt, expectFocusRetained } from './helpers/assertions';
import { createImeCdp, dispatchKeyDuringComposition, endSyntheticComposition, startSyntheticComposition } from './helpers/ime';

test.describe('M1 IME Composition Protection', () => {
  test('Synthetic: Enter / Tab / Backspace with isComposing=true do not mutate outline', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE);
    const beforeCount = (await getVisibleTree(page)).length;
    await setCaret(page, ids.leafAlpha, 5);
    await startSyntheticComposition(page, ids.leafAlpha, 'nihao');
    const enterRes = await dispatchKeyDuringComposition(page, { key: 'Enter', isComposing: true });
    const tabRes = await dispatchKeyDuringComposition(page, { key: 'Tab', isComposing: true });
    const bsRes = await dispatchKeyDuringComposition(page, { key: 'Backspace', isComposing: true });
    expect(enterRes.defaultPrevented).toBe(false);
    expect(tabRes.defaultPrevented).toBe(false);
    expect(bsRes.defaultPrevented).toBe(false);
    await endSyntheticComposition(page, ids.leafAlpha, '你好');
    const after = await getVisibleTree(page);
    expect(after).toHaveLength(beforeCount);
    expect(after.find((r) => r.placementId === ids.leafAlpha)?.depth).toBe(1);
    await expectFocusRetained(page, ids.leafAlpha);
  });
  test('Synthetic: legacy keyCode === 229 guard protects Safari/WebKit confirming Enter', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree(M1_KEYBOARD_TREE);
    const beforeCount = (await getVisibleTree(page)).length;
    await setCaret(page, ids.emptyLeaf, 0);
    await startSyntheticComposition(page, ids.emptyLeaf, 'ceshi');
    await dispatchKeyDuringComposition(page, { key: 'Enter', isComposing: false, legacyKeyCode229: true });
    await dispatchKeyDuringComposition(page, { key: 'Backspace', isComposing: false, legacyKeyCode229: true });
    await endSyntheticComposition(page, ids.emptyLeaf, '测试');
    expect((await getVisibleTree(page)).length).toBe(beforeCount);
    await expectFocusRetained(page, ids.emptyLeaf);
  });
  test('Chromium CDP: real composition commits cleanly without split or duplicate text', async ({ outlinerPage: page, browserName, seedTree }) => {
    test.skip(browserName !== 'chromium', 'CDP Input.imeSetComposition is Chromium-only');
    const ids = await seedTree(M1_KEYBOARD_TREE);
    const beforeCount = (await getVisibleTree(page)).length;
    await setCaret(page, ids.leafAlpha, 'Alpha Beta'.length);
    const ime = await createImeCdp(page);
    try {
      await ime.setComposition('ni');
      await ime.pressRawKey229('Enter');
      await ime.pressRawKey229('Backspace');
      await ime.commitText('你好');
    } finally { await ime.dispose(); }
    const rows = await getVisibleTree(page);
    expect(rows).toHaveLength(beforeCount);
    await expectCaretAt(page, { placementId: ids.leafAlpha, text: 'Alpha Beta你好', offset: 'Alpha Beta你好'.length });
  });
});
