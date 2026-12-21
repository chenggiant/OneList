import type { Page } from '@playwright/test'
import { test, expect, type PlacementMap } from './fixtures/outliner.fixture'
import { nodeRow } from './helpers/caret'

const API = process.env.E2E_API_URL ?? 'http://127.0.0.1:8000'

async function seedSharedParent(
  page: Page,
  seedTree: (tree: Array<{ key: string; text: string; children?: Array<{ key: string; text: string }> }>) => Promise<PlacementMap>,
) {
  const ids = await seedTree([
    { key: 'source', text: 'Source', children: [{ key: 'child', text: 'Child' }] },
    { key: 'destination', text: 'Destination' },
  ])
  const sourceNodeId = await nodeRow(page, ids.source).getAttribute('data-node-id')
  const childNodeId = await nodeRow(page, ids.child).getAttribute('data-node-id')
  await nodeRow(page, ids.source).getByTestId('mirror-menu-button').click()
  await page.getByRole('button', { name: 'Create mirror', exact: true }).click()
  await page.getByTestId('mirror-picker').locator('[data-testid="mirror-destination"][data-placement-id="home"]').click()
  await expect.poll(async () => page.locator(`[data-testid="node-row"][data-node-id="${sourceNodeId}"]`).count()).toBe(2)
  const workspace = await (await page.request.get(`${API}/api/workspace`)).json() as {
    placements: Array<{ id: string; nodeId: string | null; parentPlacementId: string | null }>
  }
  const children = workspace.placements.filter(placement => placement.nodeId === childNodeId)
  expect(children).toHaveLength(2)
  return { ids, sourceNodeId: sourceNodeId!, childNodeId: childNodeId!, children }
}

test.describe('nested mirrored edge occurrence actions (pending backend occurrence-local fix)', () => {
  test('detaching a nested mirrored edge detaches only that occurrence', async ({ outlinerPage: page, seedTree, request }) => {
    const { ids, childNodeId, children } = await seedSharedParent(page, seedTree)
    const target = children.find(placement => placement.parentPlacementId === ids.source) ?? children[0]
    const sibling = children.find(placement => placement.id !== target.id)!
    await nodeRow(page, target.id).getByTestId('mirror-menu-button').click()
    await expect(page.getByRole('button', { name: 'Detach mirror', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Detach mirror', exact: true }).click()
    await expect.poll(async () => {
      const workspace = await (await request.get(`${API}/api/workspace`)).json() as {
        placements: Array<{ id: string; nodeId: string | null }>
      }
      const detached = workspace.placements.find(placement => placement.id === target.id)
      const kept = workspace.placements.find(placement => placement.id === sibling.id)
      return {
        targetDetached: Boolean(detached?.nodeId) && detached?.nodeId !== childNodeId,
        siblingKept: kept?.nodeId === childNodeId,
        distinct: Boolean(detached?.nodeId) && detached?.nodeId !== kept?.nodeId,
      }
    }).toEqual({ targetDetached: true, siblingKept: true, distinct: true })
  })

  test('removing a nested mirrored edge removes only that occurrence', async ({ outlinerPage: page, seedTree, request }) => {
    const { children } = await seedSharedParent(page, seedTree)
    const target = children[0]
    const sibling = children.find(placement => placement.id !== target.id)!
    const childNodeId = target.nodeId
    await nodeRow(page, target.id).getByTestId('mirror-menu-button').click()
    await expect(page.getByRole('button', { name: 'Remove occurrence', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Remove occurrence', exact: true }).click()
    await expect.poll(async () => {
      const workspace = await (await request.get(`${API}/api/workspace`)).json() as {
        placements: Array<{ id: string; nodeId: string | null }>
      }
      return {
        targetRemoved: !workspace.placements.some(placement => placement.id === target.id),
        siblingKept: workspace.placements.some(placement => placement.id === sibling.id && placement.nodeId === childNodeId),
      }
    }).toEqual({ targetRemoved: true, siblingKept: true })
  })
})
