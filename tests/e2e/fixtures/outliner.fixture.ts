import { test as base, expect, type Page } from '@playwright/test';
import { getFocusState, getVisibleTree } from '../helpers/caret';
import type { SeedNodeInput } from './trees';

export type PlacementMap = Record<string, string>;
export interface OutlinerFixtures {
  seedTree: (tree: SeedNodeInput[]) => Promise<PlacementMap>;
  reloadAndWait: () => Promise<void>;
  outlinerPage: Page;
}
const API_BASE = process.env.E2E_API_URL ?? 'http://127.0.0.1:8000';
export const test = base.extend<OutlinerFixtures>({
  seedTree: async ({ request, page }, use) => {
    const seed = async (tree: SeedNodeInput[]): Promise<PlacementMap> => {
      const resetRes = await request.post(`${API_BASE}/api/test/reset`);
      expect(resetRes.ok(), 'POST /api/test/reset failed (is APP_ENV=test set?)').toBeTruthy();
      const seedRes = await request.post(`${API_BASE}/api/test/seed`, { data: { nodes: tree } });
      expect(seedRes.ok(), 'POST /api/test/seed failed').toBeTruthy();
      const body = (await seedRes.json()) as { placementIds: PlacementMap };
      await page.goto('/');
      await page.getByTestId('outliner-root').waitFor({ state: 'visible' });
      return body.placementIds;
    };
    await use(seed);
  },
  reloadAndWait: async ({ page }, use) => {
    await use(async () => {
      await page.reload();
      await page.getByTestId('outliner-root').waitFor({ state: 'visible' });
    });
  },
  outlinerPage: async ({ page }, use, testInfo) => {
    await use(page);
    if (testInfo.status !== testInfo.expectedStatus && !page.isClosed()) {
      try {
        const diagnostics = { focusState: await getFocusState(page), visibleTree: await getVisibleTree(page) };
        await testInfo.attach('outliner-diagnostics.json', { body: JSON.stringify(diagnostics, null, 2), contentType: 'application/json' });
      } catch { /* Keep the original browser failure. */ }
    }
  },
});
export { expect };
