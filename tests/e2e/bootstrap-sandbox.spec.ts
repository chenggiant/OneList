import { test, expect } from './fixtures/outliner.fixture'
import { BOOTSTRAP_IDS, bootstrapWorkspace } from './bootstrap'
import { nodeContent, nodeRow } from './helpers/caret'

test.describe('E2E bootstrap workspace snapshot', () => {
  test('restores the full Workflowy Spec Probe sandbox from workspace.opml', async ({ outlinerPage: page, request }) => {
    await bootstrapWorkspace(page, request, { zoomToSandbox: true })

    await expect(page.getByTestId('outliner-root')).toHaveAttribute(
      'data-root-placement-id',
      BOOTSTRAP_IDS.placements.sandbox,
    )
    await expect(page.locator('h1')).toHaveText('[SANDBOX] Workflowy Spec Probe')

    // 01-Hierarchy + collapsed branch
    await expect(nodeContent(page, BOOTSTRAP_IDS.placements.hierarchy)).toHaveText('01-Hierarchy')
    await expect(nodeContent(page, BOOTSTRAP_IDS.placements.leafAlpha)).toHaveText(
      'Leaf Node Alpha - split cursor right here',
    )
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.collapsedParent)).toHaveAttribute('data-collapsed', 'true')
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.hiddenChild)).toHaveCount(0)

    // 02-RichText & Note
    const richRow = nodeRow(page, BOOTSTRAP_IDS.placements.richTextAndNote)
    await expect(richRow.locator('.rich-preview b')).toHaveText('bold')
    await expect(richRow.locator('.rich-preview i')).toHaveText('italic')
    await expect(richRow.locator('.rich-preview .external-link')).toHaveAttribute('href', 'https://example.com')
    await expect(richRow.getByTestId('node-note')).toHaveValue('Line 1 of node note\nLine 2 with #note-tag')

    // 03-Completed Task
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.completedTask)).toHaveClass(/done/)

    // 05-Mirror Source + 06-Mirror & Backlink Target
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.mirrorSource)).toHaveClass(/mirrored/)
    const targetRow = nodeRow(page, BOOTSTRAP_IDS.placements.mirrorAndBacklinkTarget)
    await expect(targetRow).toHaveAttribute('data-collapsed', 'true')
    await expect(targetRow.locator('.rich-preview .internal-link')).toHaveText('05-Mirror Source (Original)')

    // Expand collapsed mirror container and verify mirrored occurrence shares nodeId
    await targetRow.getByTestId('node-toggle').click()
    await expect(nodeRow(page, BOOTSTRAP_IDS.placements.mirrorOccurrence)).toHaveAttribute(
      'data-node-id',
      BOOTSTRAP_IDS.nodes.mirrorSource,
    )

    // 07-Board View inline board
    const inlineBoard = page.locator('.inline-board')
    await expect(inlineBoard).toBeVisible()
    await expect(inlineBoard.locator('.board-column')).toHaveCount(2)
    await expect(nodeContent(page, BOOTSTRAP_IDS.placements.cardA)).toHaveText('Card A: Drag to Doing #p1')
    await expect(nodeContent(page, BOOTSTRAP_IDS.placements.cardB)).toHaveText('Card B: Edit inside board')

    // Zoom into 05-Mirror Source and verify restored backlink
    await nodeRow(page, BOOTSTRAP_IDS.placements.mirrorSource).getByTestId('node-bullet').click()
    await expect(page.getByTestId('backlinks')).toContainText('06-Mirror & Backlink Target')
  })
})
