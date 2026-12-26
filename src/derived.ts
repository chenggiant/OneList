import type { Mark, Node, NodeId, Placement, PlacementId, RichText, Workspace } from './domain.ts'
import { placementStats, workspaceIndex, type Row, type WorkspaceIndex } from './workspace.ts'
import { buildTitleIndex, normalizeMarks, reconcileReferencesWithIndex } from './editor/richText.ts'
import { extractTokens } from './search.ts'

export type DisplayDocLookup = Pick<ReadonlyMap<NodeId, RichText>, 'get' | 'has'>

export type WorkspaceDerived = {
  index: WorkspaceIndex
  readonly titleIndex: Map<string, Node>
  occurrenceCounts: Map<NodeId, number>
  childCounts: Map<PlacementId, number>
  displayDocs: DisplayDocLookup
}

const plainDisplayDocCache = new WeakMap<RichText, RichText>()
const titleIndexCache = new WeakMap<Node[], Map<string, Node>>()

function getTitleIndex(nodes: Node[]): Map<string, Node> {
  const cached = titleIndexCache.get(nodes)
  if (cached) return cached
  const built = buildTitleIndex(nodes)
  titleIndexCache.set(nodes, built)
  return built
}

function appendInlineTokenMarks(doc: RichText): RichText {
  if (!doc.text.includes('#') && !doc.text.includes('@')) return doc
  const extracted = extractTokens(doc.text)
  if (extracted.tokens.length === 0) return doc
  const extra: Mark[] = extracted.tokens.map(token => ({
    kind: token.kind,
    start: token.start,
    end: token.end,
    value: token.raw,
  }))
  return { text: doc.text, marks: normalizeMarks([...doc.marks, ...extra], doc.text.length) }
}

function needsReferenceReconcile(doc: RichText): boolean {
  if (doc.text.includes('[[')) return true
  for (let i = 0; i < doc.marks.length; i++) {
    if (doc.marks[i].kind === 'reference') return true
  }
  return false
}

export function deriveWorkspace(workspace: Workspace): WorkspaceDerived {
  const index = workspaceIndex(workspace)
  const stats = placementStats(workspace)
  const nodesList = workspace.nodes
  let lazyTitleIndex: Map<string, Node> | null = null
  const resolveTitleIndex = () => {
    if (!lazyTitleIndex) lazyTitleIndex = getTitleIndex(nodesList)
    return lazyTitleIndex
  }
  const perDerivedCache = new Map<NodeId, RichText>()
  const displayDocs: DisplayDocLookup = {
    has(nodeId: NodeId): boolean {
      return index.nodes.has(nodeId)
    },
    get(nodeId: NodeId): RichText | undefined {
      const hit = perDerivedCache.get(nodeId)
      if (hit !== undefined) return hit
      const node = index.nodes.get(nodeId)
      if (!node) return undefined
      const rawDoc = node.text
      let doc: RichText
      if (needsReferenceReconcile(rawDoc)) {
        doc = appendInlineTokenMarks(reconcileReferencesWithIndex(rawDoc, resolveTitleIndex()))
      } else {
        const plainCached = plainDisplayDocCache.get(rawDoc)
        if (plainCached !== undefined) {
          doc = plainCached
        } else {
          doc = appendInlineTokenMarks(rawDoc)
          plainDisplayDocCache.set(rawDoc, doc)
        }
      }
      perDerivedCache.set(nodeId, doc)
      return doc
    },
  }
  return {
    index,
    get titleIndex() {
      return resolveTitleIndex()
    },
    occurrenceCounts: stats.occurrenceCounts,
    childCounts: stats.childCounts,
    displayDocs,
  }
}

function sameMark(a: Mark, b: Mark): boolean {
  if (a === b) return true
  if (a.kind !== b.kind || a.start !== b.start || a.end !== b.end) return false
  switch (a.kind) {
    case 'bold':
    case 'italic':
    case 'underline':
    case 'strike':
    case 'code':
      return true
    case 'color':
    case 'highlight':
      return b.kind === a.kind && a.color === b.color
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

export function computeNumberedIndices(rows: readonly Row[]): Map<PlacementId, number> {
  const result = new Map<PlacementId, number>()
  const counters = new Map<string, number>()
  for (const row of rows) {
    const parentKey = row.placement.parentPlacementId ?? '__root__'
    if (row.node.layoutMode === 'numbered') {
      const next = (counters.get(parentKey) ?? 0) + 1
      counters.set(parentKey, next)
      result.set(row.placement.id, next)
    } else {
      counters.set(parentKey, 0)
    }
  }
  return result
}
