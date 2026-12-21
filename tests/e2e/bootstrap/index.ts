import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, type APIRequestContext, type Page } from '@playwright/test'

const API_BASE = process.env.E2E_API_URL ?? 'http://127.0.0.1:8000'

export const BOOTSTRAP_OPML_PATH = fileURLToPath(new URL('./workspace.opml', import.meta.url))

export const BOOTSTRAP_IDS = {
  placements: {
    sandbox: '5ba3f938197e4f768b3aaa613200090c',
    hierarchy: '9a1e1822c85e4542879c77c2d90497e6',
    expandedParent: 'p_local_f26441b8-75ec-42bc-85dc-17411ad6f5d6',
    leafAlpha: 'p_local_70865b9c-ba02-4e8b-ab71-e4bf70d7f525',
    collapsedParent: 'p_local_71d681c4-f5d7-48d4-8283-17ee854552d0',
    hiddenChild: 'p_local_f1001cf6-1b48-4a5e-8f9a-e593873f24fa',
    richTextAndNote: 'e4f84995c19a4c329c7b104f3f6b6a34',
    completedTask: '0eb73e23e6a943fab1c713398126079d',
    searchTarget: 'e7c11d20946644f7a9685308f3e37554',
    mirrorSource: '276452bba35d40e281089891605d0107',
    mirrorAndBacklinkTarget: '058fd305072d4d1da3e51d00d8c0fcf0',
    mirrorOccurrence: '5d601644aecf4ed38f7bb2c5b892c98b',
    boardView: 'be9c51e401b64743b437a44654e34b98',
    columnTodo: '097c960efa2940799a521b4ba5578022',
    cardA: 'a864928042474139b0c2be87dcf415de',
    columnDoing: '285a3e451b064c21b55b562f96f93d74',
    cardB: '5d0e94bc8b454016a314c5cf75416ac5',
  },
  nodes: {
    sandbox: 'e5e26dc68cf04a7f8455a332f8e61ee5',
    mirrorSource: '758699f3b4da47a4920a3f09c10b1086',
    mirrorAndBacklinkTarget: '7dec3d250475472cac565479b71df757',
    boardView: 'e8c19e17adbb4c9ca00b62ef55e8d0a3',
  },
} as const

export async function loadBootstrapOpml(): Promise<string> {
  return readFile(BOOTSTRAP_OPML_PATH, 'utf8')
}

export async function bootstrapWorkspace(
  page: Page,
  request: APIRequestContext,
  options: { zoomToSandbox?: boolean } = {},
): Promise<void> {
  const opml = await loadBootstrapOpml()
  const resetRes = await request.post(`${API_BASE}/api/test/reset`)
  expect(resetRes.ok(), 'POST /api/test/reset failed (is APP_ENV=test set?)').toBeTruthy()
  const importRes = await request.post(`${API_BASE}/api/import/opml`, { data: { opml } })
  expect(importRes.ok(), 'POST /api/import/opml failed for bootstrap workspace').toBeTruthy()
  const target = options.zoomToSandbox ? `/#/${BOOTSTRAP_IDS.placements.sandbox}` : '/'
  await page.goto(target)
  await page.getByTestId('outliner-root').waitFor({ state: 'visible' })
}
