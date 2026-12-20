import type { Locator, Page } from '@playwright/test';
import type { FocusState, VisibleRowSnapshot } from './types';

export function nodeRow(page: Page, placementId: string): Locator {
  return page.locator(`[data-testid="node-row"][data-placement-id="${placementId}"]`);
}
export function nodeContent(page: Page, placementId: string): Locator {
  return nodeRow(page, placementId).locator('[data-testid="node-content"]');
}
export async function getFocusState(page: Page): Promise<FocusState> {
  return page.evaluate(() => {
    const toElement = (node: Node | null): Element | null => {
      if (!node) return null;
      return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    };
    const getGlobalOffset = (container: Element, target: Node, offset: number): number | null => {
      if (!container.contains(target)) return null;
      const range = document.createRange();
      range.selectNodeContents(container);
      range.setEnd(target, offset);
      return range.toString().length;
    };
    const activeEl = document.activeElement;
    const activeRow = activeEl?.closest?.('[data-placement-id]') ?? null;
    const active = activeEl ? {
      tagName: activeEl.tagName.toLowerCase(),
      testId: activeEl.getAttribute('data-testid'),
      placementId: activeRow?.getAttribute('data-placement-id') ?? null,
      nodeId: activeRow?.getAttribute('data-node-id') ?? null,
      isContentEditable: (activeEl as HTMLElement).isContentEditable === true,
      text: activeEl.textContent ?? '',
    } : null;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !sel.focusNode) {
      return { active, selection: {
        exists: false, rangeCount: sel?.rangeCount ?? 0, isCollapsed: true, isBackward: false,
        placementId: null, startOffset: null, endOffset: null, selectedText: '',
        anchorNodeType: null, focusNodeType: null, insideActiveElement: false, crossesNodes: false,
      } };
    }
    const anchorEl = toElement(sel.anchorNode);
    const focusEl = toElement(sel.focusNode);
    const anchorContent = anchorEl?.closest('[data-testid="node-content"]') ?? null;
    const focusContent = focusEl?.closest('[data-testid="node-content"]') ?? null;
    const crossesNodes = anchorContent !== focusContent;
    const placementId = anchorContent?.closest('[data-placement-id]')?.getAttribute('data-placement-id') ?? null;
    let startOffset: number | null = null;
    let endOffset: number | null = null;
    let isBackward = false;
    if (anchorContent && !crossesNodes) {
      const a = getGlobalOffset(anchorContent, sel.anchorNode, sel.anchorOffset);
      const f = getGlobalOffset(anchorContent, sel.focusNode, sel.focusOffset);
      if (a !== null && f !== null) {
        startOffset = Math.min(a, f); endOffset = Math.max(a, f); isBackward = a > f;
      }
    }
    const insideActiveElement = Boolean(activeEl && activeEl.contains(sel.anchorNode) && activeEl.contains(sel.focusNode));
    return { active, selection: {
      exists: true, rangeCount: sel.rangeCount, isCollapsed: sel.isCollapsed, isBackward,
      placementId, startOffset, endOffset, selectedText: sel.toString(),
      anchorNodeType: sel.anchorNode.nodeType, focusNodeType: sel.focusNode.nodeType,
      insideActiveElement, crossesNodes,
    } };
  });
}
export async function setCaret(page: Page, placementId: string, offset: number | 'start' | 'end'): Promise<void> {
  const target = nodeContent(page, placementId);
  await target.waitFor({ state: 'visible' });
  await target.evaluate((el, targetOffset) => {
    const htmlEl = el as HTMLElement;
    htmlEl.focus();
    const textNodes: Text[] = [];
    const walker = document.createTreeWalker(htmlEl, NodeFilter.SHOW_TEXT);
    let current = walker.nextNode();
    while (current) { textNodes.push(current as Text); current = walker.nextNode(); }
    const totalLen = textNodes.reduce((sum, n) => sum + (n.textContent?.length ?? 0), 0);
    const desired = targetOffset === 'start' ? 0 : targetOffset === 'end' ? totalLen : Math.max(0, Math.min(targetOffset, totalLen));
    const range = document.createRange();
    if (textNodes.length === 0) { range.setStart(htmlEl, 0); range.collapse(true); }
    else {
      let acc = 0, placed = false;
      for (const tn of textNodes) {
        const len = tn.textContent?.length ?? 0;
        if (acc + len >= desired) {
          range.setStart(tn, desired - acc); range.collapse(true); placed = true; break;
        }
        acc += len;
      }
      if (!placed) {
        const last = textNodes[textNodes.length - 1];
        range.setStart(last, last.textContent?.length ?? 0); range.collapse(true);
      }
    }
    const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(range);
  }, offset);
}
export async function getVisibleTree(page: Page): Promise<VisibleRowSnapshot[]> {
  return page.locator('[data-testid="node-row"]').evaluateAll((rows) => rows.map((row) => ({
    placementId: row.getAttribute('data-placement-id') ?? '',
    nodeId: row.getAttribute('data-node-id') ?? '',
    depth: Number(row.getAttribute('data-depth') ?? '0'),
    collapsed: row.getAttribute('data-collapsed') === 'true',
    text: row.querySelector('[data-testid="node-content"]')?.textContent ?? '',
  })));
}
