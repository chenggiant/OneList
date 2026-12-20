import type { CDPSession, Page } from '@playwright/test';
import { nodeContent } from './caret';

export interface ComposingKeyOptions {
  key: 'Enter' | 'Backspace' | 'Tab' | 'Escape' | 'ArrowDown' | 'ArrowUp';
  code?: string; shiftKey?: boolean; isComposing?: boolean; legacyKeyCode229?: boolean;
}
export async function startSyntheticComposition(page: Page, placementId: string, draftText: string): Promise<void> {
  await nodeContent(page, placementId).evaluate((target, text) => {
    target.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    target.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: text }));
  }, draftText);
}
export async function dispatchKeyDuringComposition(page: Page, opts: ComposingKeyOptions): Promise<{ defaultPrevented: boolean }> {
  return page.evaluate((o) => {
    const target = document.activeElement ?? document.body;
    const ev = new KeyboardEvent('keydown', {
      key: o.key, code: o.code ?? o.key, shiftKey: o.shiftKey ?? false,
      isComposing: o.isComposing ?? true, bubbles: true, cancelable: true,
    });
    if (o.legacyKeyCode229) {
      Object.defineProperty(ev, 'keyCode', { get: () => 229 });
      Object.defineProperty(ev, 'which', { get: () => 229 });
    }
    target.dispatchEvent(ev); return { defaultPrevented: ev.defaultPrevented };
  }, opts);
}
export async function endSyntheticComposition(page: Page, placementId: string, committedText: string): Promise<void> {
  await nodeContent(page, placementId).evaluate((target, text) => {
    target.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }));
  }, committedText);
}
export async function createImeCdp(page: Page): Promise<{
  session: CDPSession; setComposition: (text: string, cursor?: number) => Promise<void>;
  commitText: (text: string) => Promise<void>; pressRawKey229: (key: 'Enter' | 'Backspace' | 'Tab') => Promise<void>;
  cancel: () => Promise<void>; dispose: () => Promise<void>;
}> {
  const session = await page.context().newCDPSession(page);
  return {
    session,
    async setComposition(text: string, cursor = text.length) {
      await session.send('Input.imeSetComposition', { text, selectionStart: cursor, selectionEnd: cursor });
    },
    async commitText(text: string) { await session.send('Input.insertText', { text }); },
    async pressRawKey229(key) {
      await session.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Process', code: key, windowsVirtualKeyCode: 229 });
      await session.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: 229 });
    },
    async cancel() { await session.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 }); },
    async dispose() { await session.detach().catch(() => {}); },
  };
}
