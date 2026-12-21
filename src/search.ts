import type { Node, PlacementId, Workspace } from './domain'
import { children, nodeMap, type Row } from './workspace.ts'

type Query = { text: string[]; tags: string[]; mentions: string[]; completed: boolean; excluded: string[] }

export function parseQuery(raw: string): Query {
  const query: Query = { text: [], tags: [], mentions: [], completed: false, excluded: [] }
  for (const token of raw.toLowerCase().trim().split(/\s+/).filter(Boolean)) {
    if (token === 'is:completed') query.completed = true
    else if (token.startsWith('#') && token.length > 1) query.tags.push(token.slice(1))
    else if (token.startsWith('@') && token.length > 1) query.mentions.push(token.slice(1))
    else if (token.startsWith('-') && token.length > 1) query.excluded.push(token.slice(1))
    else query.text.push(token)
  }
  return query
}

function matches(node: Node, query: Query): boolean {
  const text = node.text.text.toLowerCase()
  if (query.completed !== Boolean(node.completedAt)) return false
  if (query.tags.some(tag => !text.includes('#' + tag))) return false
  if (query.mentions.some(mention => !text.includes('@' + mention))) return false
  if (query.excluded.some(term => text.includes(term))) return false
  return query.text.every(term => text.includes(term))
}

export function searchRows(workspace: Workspace, rootId: PlacementId, raw: string): { rows: Row[]; hits: Set<string> } {
  const query = parseQuery(raw)
  if (!raw.trim()) return { rows: [], hits: new Set() }
  const nodes = nodeMap(workspace)
  const hits = new Set<string>()
  const included = new Set<string>()
  const rows: Row[] = []
  function walk(parentId: PlacementId, depth: number): boolean {
    let subtreeHit = false
    for (const placement of children(workspace, parentId)) {
      if (!placement.nodeId) continue
      const node = nodes.get(placement.nodeId)
      if (!node) continue
      const childHit = walk(placement.id, depth + 1)
      const hit = matches(node, query)
      if (hit) hits.add(placement.id)
      if (hit || childHit) {
        included.add(placement.id)
        rows.push({ placement, node, depth })
        subtreeHit = true
      }
    }
    return subtreeHit
  }
  walk(rootId, 0)
  const order: string[] = []
  function collect(parentId: PlacementId) {
    for (const placement of children(workspace, parentId)) {
      order.push(placement.id)
      collect(placement.id)
    }
  }
  collect(rootId)
  rows.sort((a, b) => order.indexOf(a.placement.id) - order.indexOf(b.placement.id))
  return { rows: rows.filter(row => included.has(row.placement.id)), hits }
}

export function highlight(text: string, raw: string) {
  const query = parseQuery(raw)
  const terms = [...query.text, ...query.tags.map(x => '#' + x), ...query.mentions.map(x => '@' + x)].filter(Boolean)
  if (!terms.length) return [{ text, hit: false }]
  const pattern = new RegExp('(' + terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi')
  return text.split(pattern).filter(Boolean).map(part => ({ text: part, hit: terms.some(term => part.toLowerCase() === term.toLowerCase()) }))
}
