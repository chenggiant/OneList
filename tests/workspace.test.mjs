import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyRichText, isWorkspace, text } from '../src/domain.ts'
import { children, descendants, edgeForPlacement, findPlacement, nodeMap, path, placementMap, visible } from '../src/workspace.ts'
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
