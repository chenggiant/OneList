import type { Mark, Node, NodeId, Placement, PlacementId, RichText, Workspace } from './domain'
import { workspaceIndex, type Row, type WorkspaceIndex } from './workspace'
import { buildTitleIndex, normalizeMarks, reconcileReferencesWithIndex } from './editor/richText'
import { extractTokens } from './search'

export type WorkspaceDerived = {
  index: WorkspaceIndex
  titleIndex: Map<string, Node>
  occurrenceCounts: Map<NodeId, number>
  childCounts: Map<PlacementId, number>
  displayDocs: Map<NodeId, RichText>
}

export function deriveWorkspace(workspace: Workspace): WorkspaceDerived {
  const index = workspaceIndex(workspace)
  const titleIndex = buildTitleIndex(index.nodes.values())
  const occurrenceCounts = new Map<NodeId, number>()
  for (const placement of workspace.placements) {
    if (!placement.nodeId) continue
    occurrenceCounts.set(placement.nodeId, (occurrenceCounts.get(placement.nodeId) ?? 0) + 1)
  }
  const childCounts = new Map<PlacementId, number>()
  for (const [parentId, kids] of index.childrenByParent) childCounts.set(parentId, kids.length)
  const displayDocs = new Map<NodeId, RichText>()
  for (const node of index.nodes.values()) {
    let doc = node.text
    if (doc.marks.length > 0 || doc.text.includes('[[')) {
      doc = reconcileReferencesWithIndex(doc, titleIndex)
    }
    if (doc.text.includes('#') || doc.text.includes('@')) {
      const extracted = extractTokens(doc.text)
      if (extracted.tokens.length > 0) {
        const extra: Mark[] = extracted.tokens.map(token => ({
          kind: token.kind,
          start: token.start,
          end: token.end,
          value: token.raw,
        }))
        doc = { text: doc.text, marks: normalizeMarks([...doc.marks, ...extra], doc.text.length) }
      }
    }
    displayDocs.set(node.id, doc)
  }
  return { index, titleIndex, occurrenceCounts, childCounts, displayDocs }
}

function sameMark(a: Mark, b: Mark): boolean {
  if (a === b) return true
  if (a.kind !== b.kind || a.start !== b.start || a.end !== b.end) return false
  switch (a.kind) {
    case 'bold':
    case 'italic':
    case 'underline':
    case 'code':
      return true
    case 'link':
      return b.kind === 'link' && a.href === b.href
    case 'tag':
    case 'mention':
      return b.kind === a.kind && a.value === b.value
    case 'reference':
      return b.kind === 'reference' && a.target === b.target
    case 'date':
      return b.kind === 'date' && a.date === b.date && a.endDate === b.endDate
  }
}

export function sameRichText(a: RichText, b: RichText): boolean {
  if (a === b) return true
  if (a.text !== b.text || a.marks.length !== b.marks.length) return false
  for (let index = 0; index < a.marks.length; index++) {
    if (!sameMark(a.marks[index], b.marks[index])) return false
  }
  return true
}

export function samePlacement(a: Placement, b: Placement): boolean {
  if (a === b) return true
  return a.id === b.id
    && a.parentPlacementId === b.parentPlacementId
    && a.nodeId === b.nodeId
    && a.childEdgeId === b.childEdgeId
    && a.kind === b.kind
    && a.rank === b.rank
    && a.collapsed === b.collapsed
}

export function sameNode(a: Node, b: Node): boolean {
  if (a === b) return true
  return a.id === b.id
    && a.completedAt === b.completedAt
    && a.layoutMode === b.layoutMode
    && sameRichText(a.text, b.text)
    && sameRichText(a.note, b.note)
}

export function sameRow(a: Row, b: Row): boolean {
  if (a === b) return true
  return a.depth === b.depth && samePlacement(a.placement, b.placement) && sameNode(a.node, b.node)
}
