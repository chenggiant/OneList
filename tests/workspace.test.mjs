import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyRichText, isWorkspace, text } from '../src/domain.ts'
import { applyWorkspaceDelta, children, descendants, edgeForPlacement, findPlacement, nodeMap, path, placementMap, visible } from '../src/workspace.ts'
import { deriveWorkspace } from '../src/derived.ts'
import { rankBetween } from '../src/rank.ts'
import { highlight, parseQuery, searchRows } from '../src/search.ts'

const makeNode = (id, value, patch = {}) => ({
  id, text: emptyRichText(value), note: emptyRichText(), completedAt: null, layoutMode: 'list', ...patch,
})
const makePlacement = (id, parentPlacementId, nodeId, rank, patch = {}) => ({
  id, parentPlacementId, nodeId, childEdgeId: null, kind: 'edge', rank, collapsed: false, ...patch,
})
function workspace() {
  return {
    version: 2,
    rootPlacementId: 'root',
    nodes: [
      makeNode('n-a', 'Alpha'),
      makeNode('n-b', 'Beta'),
      makeNode('n-a1', 'Alpha child'),
      makeNode('n-b1', 'Beta child'),
    ],
    placements: [
      makePlacement('root', null, null, 'a', { kind: 'root' }),
      makePlacement('p-b', 'root', 'n-b', 'b', { collapsed: true }),
      makePlacement('p-a', 'root', 'n-a', 'a', { childEdgeId: 'e-a' }),
      makePlacement('p-a1', 'p-a', 'n-a1', 'a'),
      makePlacement('p-b1', 'p-b', 'n-b1', 'a'),
      makePlacement('p-am', 'p-b', 'n-a', 'b', { kind: 'mirror' }),
    ],
    edges: [{ id: 'e-a', parentNodeId: 'n-b', childNodeId: 'n-a', rank: 'a' }],
  }
}
function searchWorkspace() {
  return {
    version: 2,
    rootPlacementId: 'root',
    nodes: [
      makeNode('n-group', 'Group'),
      makeNode('n-hit', 'Alpha #idea'),
      makeNode('n-other', 'Other #idea'),
      makeNode('n-child', 'Child @sam'),
    ],
    placements: [
      makePlacement('root', null, null, 'a', { kind: 'root' }),
      makePlacement('p-group', 'root', 'n-group', 'a', { collapsed: true }),
      makePlacement('p-hit', 'p-group', 'n-hit', 'a'),
      makePlacement('p-mirror', 'root', 'n-hit', 'b', { kind: 'mirror' }),
      makePlacement('p-other', 'root', 'n-other', 'c'),
      makePlacement('p-child', 'p-other', 'n-child', 'a'),
    ],
    edges: [],
  }
}

test('workspace guard accepts version 2 snapshots and rejects malformed shapes', () => {
  const w = workspace()
  assert.equal(isWorkspace(w), true)
  for (const invalid of [
    null,
    { ...w, version: 1 },
    { ...w, nodes: {} },
    { ...w, placements: null },
    { ...w, edges: undefined },
  ]) assert.equal(isWorkspace(invalid), false)
  assert.deepEqual(emptyRichText('hello'), { text: 'hello', marks: [] })
  assert.equal(text(emptyRichText('hello')), 'hello')
})

test('mirrored placements share one node while collapse stays placement-local', () => {
  const w = workspace()
  const nodes = nodeMap(w)
  assert.equal(nodes.size, 4)
  assert.equal(nodes.get('n-a').text.text, 'Alpha')
  assert.equal(findPlacement(w, 'n-a').id, 'p-a')
  assert.equal(findPlacement(w, 'n-a', 'p-b').id, 'p-am')
  assert.deepEqual(visible(w, 'root').map(row => row.placement.id), ['p-a', 'p-a1', 'p-b'])
  w.placements.find(p => p.id === 'p-b').collapsed = false
  const rows = visible(w, 'root')
  const primary = rows.find(row => row.placement.id === 'p-a')
  const mirror = rows.find(row => row.placement.id === 'p-am')
  assert.equal(primary.node.id, mirror.node.id)
  primary.node.text.text = 'Alpha edited'
  assert.equal(mirror.node.text.text, 'Alpha edited')
  assert.equal(nodes.get('n-a').text.text, 'Alpha edited')
  assert.equal(placementMap(w).size, 6)
})

test('placement paths follow each placement and visibility walks depth-first', () => {
  const w = workspace()
  assert.deepEqual(path(w, 'root'), [])
  assert.deepEqual(path(w, 'p-a'), ['p-a'])
  assert.deepEqual(path(w, 'p-a1'), ['p-a', 'p-a1'])
  assert.deepEqual(path(w, 'p-am'), ['p-b', 'p-am'])
  assert.deepEqual(children(w, 'root').map(p => p.id), ['p-a', 'p-b'])
  assert.deepEqual(children(w, 'p-b').map(p => p.id), ['p-b1', 'p-am'])
  w.placements.find(p => p.id === 'p-b').collapsed = false
  assert.deepEqual(visible(w, 'root').map(row => [row.placement.id, row.depth]), [
    ['p-a', 0], ['p-a1', 1], ['p-b', 0], ['p-b1', 1], ['p-am', 1],
  ])
  w.placements.find(p => p.id === 'p-b').collapsed = true
  assert.deepEqual(visible(w, 'root', 'p-b').map(row => row.placement.id), ['p-a', 'p-a1', 'p-b', 'p-b1', 'p-am'])
  assert.deepEqual(visible(w, 'p-a').map(row => [row.placement.id, row.depth]), [['p-a1', 0]])
  const branch = descendants(w, 'p-a')
  assert.ok(branch.has('p-a1'))
  assert.ok(!branch.has('p-b'))
  assert.equal(edgeForPlacement(w, w.placements.find(p => p.id === 'p-a')).id, 'e-a')
  assert.equal(edgeForPlacement(w, w.placements.find(p => p.id === 'p-am')), undefined)
})

test('children order by rank and rankBetween inserts between neighbors', () => {
  const w = workspace()
  w.placements.push(makePlacement('p-c', 'root', 'n-a', 'c'))
  assert.deepEqual(children(w, 'root').map(p => p.id), ['p-a', 'p-b', 'p-c'])
  const reordered = workspace()
  reordered.placements.push(makePlacement('p-c', 'root', 'n-a', 'c'))
  reordered.placements.find(p => p.id === 'p-b').rank = '0'
  assert.deepEqual(children(reordered, 'root').map(p => p.id), ['p-b', 'p-a', 'p-c'])
  const middle = rankBetween('a', 'b')
  assert.ok('a'.localeCompare(middle) < 0)
  assert.ok(middle.localeCompare('b') < 0)
  let key = rankBetween(undefined, undefined)
  assert.equal(key, 'a')
  for (let i = 0; i < 20; i++) {
    const next = rankBetween(key, undefined)
    assert.ok(key.localeCompare(next) < 0)
    key = next
  }
})

test('search retains ancestor paths, matches mirrors, and traverses collapsed placements', () => {
  const w = searchWorkspace()
  const { rows, hits } = searchRows(w, 'root', '#idea')
  assert.deepEqual([...hits].sort(), ['p-hit', 'p-mirror', 'p-other'])
  assert.deepEqual(rows.map(row => row.placement.id), ['p-group', 'p-hit', 'p-mirror', 'p-other'])
  assert.deepEqual(rows.map(row => row.depth), [0, 1, 0, 0])
  const query = parseQuery('Alpha #idea @sam is:completed -draft')
  assert.deepEqual(query.text, ['alpha'])
  assert.deepEqual(query.tags, ['idea'])
  assert.deepEqual(query.mentions, ['sam'])
  assert.deepEqual(query.completion, ['completed'])
  assert.deepEqual(query.excluded, ['draft'])
  assert.deepEqual(highlight('Alpha beta', 'alpha').map(({ text, hit }) => ({ text, hit })), [
    { text: 'Alpha', hit: true }, { text: ' beta', hit: false },
  ])
})

test('applyWorkspaceDelta preserves untouched arrays and scales incrementally on 50k nodes', () => {
  const nodes = []
  const edges = []
  const placements = [{ id: 'root', parentPlacementId: null, nodeId: null, childEdgeId: null, kind: 'root', rank: '', collapsed: false }]
  for (let i = 0; i < 100; i++) {
    const nid = `f-${i}`
    const pid = `pf-${i}`
    nodes.push(makeNode(nid, `Folder ${i}`))
    placements.push(makePlacement(pid, 'root', nid, `a${String(i).padStart(6, '0')}`, { kind: 'mirror', collapsed: true }))
    for (let j = 0; j < 500; j++) {
      const cid = `n-${i}-${j}`
      const eid = `e-${i}-${j}`
      const cpid = `p-${i}-${j}`
      const rank = `a${String(j).padStart(6, '0')}`
      nodes.push(makeNode(cid, `Item ${i}-${j} #work`))
      edges.push({ id: eid, parentNodeId: nid, childNodeId: cid, rank })
      placements.push(makePlacement(cpid, pid, cid, rank, { childEdgeId: eid }))
    }
  }
  let ws = { version: 2, rootPlacementId: 'root', nodes, placements, edges }
  const initialPlacementsRef = ws.placements
  const initialEdgesRef = ws.edges

  // Warm initial index.
  const d0 = deriveWorkspace(ws)
  assert.equal(d0.occurrenceCounts.get('f-0'), 1)
  assert.equal(d0.childCounts.get('pf-0'), 500)

  // Apply 80 edits (crossing overlay compaction threshold of 64) and verify speed + correctness.
  const start = performance.now()
  for (let k = 0; k < 80; k++) {
    const targetId = `f-${k}`
    ws = applyWorkspaceDelta(ws, {
      nodes: { upsert: [makeNode(targetId, `Folder ${k} updated #tag`)], delete: [] },
      edges: { upsert: [], delete: [] },
      placements: { upsert: [], delete: [] },
    })
    assert.equal(ws.placements, initialPlacementsRef)
    assert.equal(ws.edges, initialEdgesRef)
    const dk = deriveWorkspace(ws)
    assert.equal(dk.index.nodes.get(targetId)?.text.text, `Folder ${k} updated #tag`)
    assert.equal(dk.displayDocs.get(targetId)?.marks.some(m => m.kind === 'tag' && m.value === '#tag'), true)
  }
  const elapsedMs = performance.now() - start
  assert.ok(elapsedMs < 500, `80 incremental 50k-node updates took ${elapsedMs.toFixed(1)}ms`)

  // Delete + insert delta updates collections cleanly.
  const afterDelete = applyWorkspaceDelta(ws, {
    nodes: { upsert: [makeNode('n-new', 'Brand new')], delete: ['f-99'] },
    edges: { upsert: [], delete: ['e-99-0'] },
    placements: { upsert: [makePlacement('p-new', 'root', 'n-new', 'z', { kind: 'mirror' })], delete: ['pf-99'] },
  })
  assert.equal(nodeMap(afterDelete).has('f-99'), false)
  assert.equal(nodeMap(afterDelete).get('n-new')?.text.text, 'Brand new')
  assert.equal(placementMap(afterDelete).has('pf-99'), false)
  assert.equal(placementMap(afterDelete).has('p-new'), true)
})
