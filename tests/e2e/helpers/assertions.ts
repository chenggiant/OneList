import { expect, type Page } from '@playwright/test';
import { getFocusState, getVisibleTree } from './caret';
import type { ExpectedCaret, VisibleRowSnapshot } from './types';

export async function expectCaretAt(page: Page, expected: ExpectedCaret, options: { timeout?: number; message?: string } = {}): Promise<void> {
  const { timeout = 3000, message } = options;
  const wantCollapsed = expected.collapsed ?? expected.endOffset === undefined;
  await expect.poll(async () => {
    const state = await getFocusState(page);
    return {
      activePlacementId: state.active?.placementId ?? null,
      activeIsEditable: state.active?.isContentEditable ?? false,
      selectionPlacementId: state.selection.placementId,
      insideActiveElement: state.selection.insideActiveElement,
      isCollapsed: state.selection.isCollapsed,
      crossesNodes: state.selection.crossesNodes,
      ...(expected.offset !== undefined ? { startOffset: state.selection.startOffset } : {}),
      ...(expected.endOffset !== undefined ? { endOffset: state.selection.endOffset } : expected.offset !== undefined && wantCollapsed ? { endOffset: state.selection.endOffset } : {}!),
      ...(expected.text !== undefined ? { text: state.active?.text ?? '' } : {}),
    };
  }, {
    timeout,
    message: message ?? `Expected caret at placement="${expected.placementId}"` + (expected.offset !== undefined ? ` offset=${expected.offset}` : '') + (expected.text !== undefined ? ` text=${JSON.stringify(expected.text)}` : ''),
  }).toEqual({
    activePlacementId: expected.placementId, activeIsEditable: true,
    selectionPlacementId: expected.placementId, insideActiveElement: true,
    isCollapsed: wantCollapsed, crossesNodes: false,
    ...(expected.offset !== undefined ? { startOffset: expected.offset } : {}),
    ...(expected.endOffset !== undefined ? { endOffset: expected.endOffset } : expected.offset !== undefined && wantCollapsed ? { endOffset: expected.offset } : {}),
    ...(expected.text !== undefined ? { text: expected.text } : {}),
  });
}
export async function expectFocusRetained(page: Page, placementId: string): Promise<void> {
  await expectCaretAt(page, { placementId }, { message: `Focus escaped from "${placementId}"` });
}
export async function expectVisibleTreeMatches(page: Page, expected: Array<Partial<VisibleRowSnapshot> & { text: string }>, options: { timeout?: number } = {}): Promise<void> {
  await expect.poll(async () => {
    const rows = await getVisibleTree(page);
    return rows.map((row, i) => {
      const spec = expected[i];
      if (!spec) return row;
      return { text: row.text,
        ...(spec.placementId !== undefined ? { placementId: row.placementId } : {}),
        ...(spec.depth !== undefined ? { depth: row.depth } : {}),
        ...(spec.collapsed !== undefined ? { collapsed: row.collapsed } : {}) };
    });
  }, { timeout: options.timeout ?? 3000, message: 'Visible outline tree mismatch' }).toEqual(expected);
}
