import { test, expect, type Page } from './fixtures/outliner.fixture'
import { getVisibleTree, nodeContent, nodeRow, setCaret } from './helpers/caret'
import { expectCaretAt } from './helpers/assertions'

const API = process.env.E2E_API_URL ?? 'http://127.0.0.1:8000'

async function handleBox(page: Page, placementId: string) {
  const handle = nodeRow(page, placementId).getByTestId('drag-handle')
  await handle.scrollIntoViewIfNeeded()
  const box = await handle.boundingBox()
  expect(box).not.toBeNull()
  return box!
}

test.describe('P4 placement drag, keyboard moves, navigation and mirrors', () => {
  test('list drag reparents across levels with 1:1 tracking, caret restore, stable IDs and collapse state', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([
      { key: 'alpha', text: 'Alpha', children: [{ key: 'alphaChild', text: 'Alpha child' }] },
      { key: 'beta', text: 'Beta', collapsed: true, children: [{ key: 'betaChild', text: 'Beta child' }] },
      { key: 'gamma', text: 'Gamma' },
    ])
    await setCaret(page, ids.gamma, 2)
    const start = await handleBox(page, ids.gamma)
    const gammaRow = await nodeRow(page, ids.gamma).boundingBox()
    const alphaRow = await nodeRow(page, ids.alpha).boundingBox()
    expect(gammaRow).not.toBeNull()
    expect(alphaRow).not.toBeNull()
    const offsetX = start.x + start.width / 2 - gammaRow!.x
    const offsetY = start.y + start.height / 2 - gammaRow!.y
    const targetX = alphaRow!.x + alphaRow!.width / 2
    const targetY = alphaRow!.y + alphaRow!.height / 2

    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(targetX, targetY, { steps: 5 })
    const preview = await page.locator('.drag-preview').boundingBox()
    expect(preview).not.toBeNull()
    expect(Math.abs(preview!.x - (targetX - offsetX))).toBeLessThanOrEqual(3)
    expect(Math.abs(preview!.y - (targetY - offsetY))).toBeLessThanOrEqual(3)
    await expect(nodeRow(page, ids.alpha)).toHaveAttribute('data-drop', 'inside')
    await page.mouse.up()

    await expect.poll(async () => (await getVisibleTree(page)).map(row => [row.placementId, row.depth, row.text])).toEqual([
      [ids.alpha, 0, 'Alpha'],
      [ids.alphaChild, 1, 'Alpha child'],
      [ids.gamma, 1, 'Gamma'],
      [ids.beta, 0, 'Beta'],
    ])
    await expectCaretAt(page, { placementId: ids.gamma, offset: 2 })
    await expect(nodeRow(page, ids.beta)).toHaveAttribute('data-collapsed', 'true')
    await expect(nodeRow(page, ids.betaChild)).toHaveCount(0)

    await reloadAndWait()
    await expect.poll(async () => (await getVisibleTree(page)).map(row => [row.placementId, row.depth])).toEqual([
      [ids.alpha, 0],
      [ids.alphaChild, 1],
      [ids.gamma, 1],
      [ids.beta, 0],
    ])
    await nodeRow(page, ids.beta).getByTestId('node-toggle').click()
    await expect(nodeRow(page, ids.betaChild)).toBeVisible()
  })

  test('list drag reorders siblings and Escape cancels without mutation', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'alpha', text: 'Alpha' },
      { key: 'beta', text: 'Beta' },
      { key: 'gamma', text: 'Gamma' },
    ])
    const start = await handleBox(page, ids.gamma)
    const alphaRow = await nodeRow(page, ids.alpha).boundingBox()
    expect(alphaRow).not.toBeNull()
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(alphaRow!.x + alphaRow!.width / 2, alphaRow!.y + 4, { steps: 4 })
    await expect(nodeRow(page, ids.alpha)).toHaveAttribute('data-drop', 'before')
    await page.mouse.up()
    await expect.poll(async () => (await getVisibleTree(page)).map(row => row.placementId)).toEqual([
      ids.gamma,
      ids.alpha,
      ids.beta,
    ])
    expect((await getVisibleTree(page)).find(row => row.placementId === ids.gamma)?.depth).toBe(0)

    const commands: unknown[] = []
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/api/commands')) commands.push(request.postDataJSON())
    })
    const betaHandle = await handleBox(page, ids.beta)
    const gammaRow = await nodeRow(page, ids.gamma).boundingBox()
    expect(gammaRow).not.toBeNull()
    await page.mouse.move(betaHandle.x + betaHandle.width / 2, betaHandle.y + betaHandle.height / 2)
    await page.mouse.down()
    await page.mouse.move(gammaRow!.x + gammaRow!.width / 2, gammaRow!.y + gammaRow!.height / 2, { steps: 4 })
    await expect(nodeRow(page, ids.gamma)).toHaveAttribute('data-drop', 'inside')
    await page.keyboard.press('Escape')
    await expect(page.locator('.drag-preview')).toHaveCount(0)
    await page.mouse.up()
    await page.waitForTimeout(150)
    expect(commands).toHaveLength(0)
    expect((await getVisibleTree(page)).map(row => row.placementId)).toEqual([ids.gamma, ids.alpha, ids.beta])
  })

  test('Tab indents the last sibling and Shift+Tab outdents immediately after its parent', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'p1', text: 'P1', children: [{ key: 'c1', text: 'C1' }] },
      { key: 'p2', text: 'P2' },
      { key: 'p3', text: 'P3' },
    ])
    await setCaret(page, ids.c1, 1)
    await page.keyboard.press('Shift+Tab')
    await expect.poll(async () => (await getVisibleTree(page)).map(row => [row.placementId, row.depth])).toEqual([
      [ids.p1, 0],
      [ids.c1, 0],
      [ids.p2, 0],
      [ids.p3, 0],
    ])
    await expectCaretAt(page, { placementId: ids.c1, offset: 1 })

    await setCaret(page, ids.p3, 2)
    await page.keyboard.press('Tab')
    await expect.poll(async () => (await getVisibleTree(page)).map(row => [row.placementId, row.depth])).toEqual([
      [ids.p1, 0],
      [ids.c1, 0],
      [ids.p2, 0],
      [ids.p3, 1],
    ])
    await expectCaretAt(page, { placementId: ids.p3, offset: 2 })
  })

  test('hash history supports browser back and forward navigation', async ({ outlinerPage: page, seedTree }) => {
    const ids = await seedTree([
      { key: 'one', text: 'One' },
      { key: 'two', text: 'Two' },
    ])
    const homeId = await page.getByTestId('breadcrumb-item').first().getAttribute('data-placement-id')
    await nodeRow(page, ids.one).getByTestId('node-bullet').click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.one)
    await page.getByTestId('breadcrumb-item').first().click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', homeId!)
    await nodeRow(page, ids.two).getByTestId('node-bullet').click()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.two)
    await page.goBack()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', homeId!)
    await page.goBack()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', ids.one)
    await page.goForward()
    await expect(page.getByTestId('outliner-root')).toHaveAttribute('data-root-placement-id', homeId!)
  })

  test('mirror picker creates a location, shares edits, detaches and removes one occurrence', async ({ outlinerPage: page, seedTree, reloadAndWait }) => {
    const ids = await seedTree([
      { key: 'source', text: 'Source' },
      { key: 'destination', text: 'Destination' },
    ])
    const sourceNodeId = await nodeRow(page, ids.source).getAttribute('data-node-id')
    await nodeRow(page, ids.source).getByTestId('mirror-menu-button').click()
    await page.getByRole('button', { name: 'Create mirror', exact: true }).click()
    const picker = page.getByTestId('mirror-picker')
    await expect(picker).toBeVisible()
    await expect(picker.locator(`[data-placement-id="${ids.source}"]`)).toHaveCount(0)
    await picker.locator(`[data-testid="mirror-destination"][data-placement-id="${ids.destination}"]`).click()
    await expect.poll(async () => page.locator(`[data-testid="node-row"][data-node-id="${sourceNodeId}"]`).count()).toBe(2)
    const sourceRows = (await getVisibleTree(page)).filter(row => row.nodeId === sourceNodeId)
    const mirror = sourceRows.find(row => row.placementId !== ids.source)
    expect(mirror).toBeTruthy()
    expect(mirror!.depth).toBe(1)

    await nodeContent(page, ids.source).fill('Shared text')
    await expect.poll(async () => (await getVisibleTree(page)).filter(row => row.nodeId === sourceNodeId).map(row => row.text)).toEqual(['Shared text', 'Shared text'])
    await reloadAndWait()
    await expect.poll(async () => page.locator(`[data-testid="node-row"][data-node-id="${sourceNodeId}"]`).count()).toBe(2)

    await nodeRow(page, mirror!.placementId).getByTestId('mirror-menu-button').click()
    await page.getByRole('button', { name: 'Detach mirror', exact: true }).click()
    await expect.poll(async () => page.locator(`[data-testid="node-row"][data-node-id="${sourceNodeId}"]`).count()).toBe(1)
    const mirrorNodeId = await nodeRow(page, mirror!.placementId).getAttribute('data-node-id')
    expect(mirrorNodeId).not.toBe(sourceNodeId)
    await nodeContent(page, mirror!.placementId).fill('Detached text')
    await expect(nodeContent(page, ids.source)).toHaveText('Shared text')
    await expect(nodeContent(page, mirror!.placementId)).toHaveText('Detached text')

    await nodeRow(page, mirror!.placementId).getByTestId('mirror-menu-button').click()
    await page.getByRole('button', { name: 'Remove occurrence', exact: true }).click()
    await expect(nodeRow(page, mirror!.placementId)).toHaveCount(0)
    await expect(nodeRow(page, ids.source)).toBeVisible()
    await expect(nodeContent(page, ids.source)).toHaveText('Shared text')
    await reloadAndWait()
    await expect(page.locator(`[data-testid="node-row"][data-node-id="${sourceNodeId}"]`)).toHaveCount(1)
  })

  test('delete all mirrors requires explicit confirmation and sends allMirrors mode', async ({ outlinerPage: page, seedTree, request }) => {
    const ids = await seedTree([{ key: 'source', text: 'Source' }])
    const sourceNodeId = await nodeRow(page, ids.source).getAttribute('data-node-id')
    await nodeRow(page, ids.source).getByTestId('mirror-menu-button').click()
    await page.getByRole('button', { name: 'Create mirror', exact: true }).click()
    await page.getByTestId('mirror-picker').locator(`[data-testid="mirror-destination"][data-placement-id="home"]`).click()
    await expect.poll(async () => page.locator(`[data-testid="node-row"][data-node-id="${sourceNodeId}"]`).count()).toBe(2)

    const commands: Array<{ op?: string; mode?: string }> = []
    page.on('request', event => {
      if (event.method() === 'POST' && event.url().endsWith('/api/commands')) commands.push(event.postDataJSON() as { op?: string; mode?: string })
    })
    await nodeRow(page, ids.source).getByTestId('mirror-menu-button').click()
    await page.getByRole('button', { name: 'Delete all mirrors', exact: true }).click()
    const dialog = page.getByTestId('delete-mirrors-dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(commands).toHaveLength(0)
    expect((await request.get(`${API}/api/workspace`).then(response => response.json())).placements.filter((placement: { nodeId: string | null }) => placement.nodeId === sourceNodeId)).toHaveLength(2)

    await nodeRow(page, ids.source).getByTestId('mirror-menu-button').click()
    await page.getByRole('button', { name: 'Delete all mirrors', exact: true }).click()
    await page.getByTestId('delete-mirrors-dialog').getByRole('button', { name: 'Delete all mirrors', exact: true }).click()
    await expect.poll(() => commands.filter(command => command.op === 'deletePlacement').length).toBe(1)
    expect(commands.find(command => command.op === 'deletePlacement')?.mode).toBe('allMirrors')
    await expect.poll(async () => page.locator(`[data-testid="node-row"][data-node-id="${sourceNodeId}"]`).count()).toBe(0)
  })
})
