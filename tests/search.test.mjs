import test from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import {
  extractTokens,
  highlight,
  parseQuery,
  searchRows,
  suggestionsFor,
  toggleQueryToken,
  trailingToken,
  removeQueryToken,
  replaceTokenAtCaret,
  tokenAtCaret,
} from '../src/search.ts'
import { children, visible } from '../src/workspace.ts'

function makeNode(id, text, note = '', completedAt = null) {
  return { id, text: { text, marks: [] }, note: { text: note, marks: [] }, completedAt, layoutMode: 'list' }
}

function makePlacement(id, parent, nodeId, rank, collapsed = false) {
  return {
    id,
    parentPlacementId: parent,
    nodeId,
    childEdgeId: null,
    kind: nodeId === null ? 'root' : 'mirror',
    rank,
    collapsed,
  }
}

function makeWorkspace(nodes, placements) {
  return { version: 2, rootPlacementId: 'home', nodes, placements, edges: [] }
}

test('query parser separates required operators, exclusions and contradicting completion filters', () => {
  const query = parseQuery('#Today @Bob is:completed -is:incomplete -draft -#old -@eve "two words"')
  assert.deepEqual(query.tags, ['today'])
  assert.deepEqual(query.mentions, ['bob'])
  assert.deepEqual(query.completion, ['completed'])
  assert.deepEqual(query.excludedCompletion, ['incomplete'])
  assert.deepEqual(query.excluded, ['draft'])
  assert.deepEqual(query.excludedTags, ['old'])
  assert.deepEqual(query.excludedMentions, ['eve'])
  assert.deepEqual(query.text, ['two words'])
  assert.equal(parseQuery('is:completed').completion[0], 'completed')
  assert.deepEqual(parseQuery('-keyword').tokens[0].kind, 'excluded')
})

test('exact Unicode tags and mentions ignore URLs, emails and inline code', () => {
  const node = makeNode('n', 'Alpha #今天 #café @alice @用户_一 https://example.com/#今天 bob@example.com `#今天`')
  const doc = extractTokens(node.text.text)
  assert.ok(doc.tags.has('今天'))
  assert.ok(doc.tags.has('café'))
  assert.ok(doc.mentions.has('alice'))
  assert.ok(doc.mentions.has('用户_一'))
  assert.ok(!doc.tags.has('example'))
  assert.ok(!doc.mentions.has('example'))
  const workspace = makeWorkspace([node], [makePlacement('home', null, null, 'a'), makePlacement('p', 'home', 'n', 'a')])
  assert.deepEqual([...searchRows(workspace, 'home', '#今天').hits], ['p'])
  assert.deepEqual([...searchRows(workspace, 'home', '@alice').hits], ['p'])
  assert.deepEqual([...searchRows(workspace, 'home', '#example').hits], [])
  assert.deepEqual([...searchRows(workspace, 'home', '@example').hits], [])
  assert.deepEqual([...searchRows(workspace, 'home', '#今').hits], [])
  assert.deepEqual([...searchRows(workspace, 'home', '#CAFÉ').hits], ['p'])
})

test('searches notes and text with exclusions, completion operators and visibility', () => {
  const nodes = [
    makeNode('a', 'Alpha #p1', 'secret note @bob'),
    makeNode('b', 'Alpha #p1 #p2', '', '2025-01-01T00:00:00Z'),
    makeNode('c', 'Gamma', 'hidden detail #p1'),
  ]
  const placements = [
    makePlacement('home', null, null, 'a'),
    makePlacement('pa', 'home', 'a', 'a'),
    makePlacement('pb', 'home', 'b', 'b'),
    makePlacement('pc', 'home', 'c', 'c'),
  ]
  const workspace = makeWorkspace(nodes, placements)
  assert.deepEqual(searchRows(workspace, 'home', 'secret').rows.map(row => row.placement.id), ['pa'])
  assert.deepEqual(searchRows(workspace, 'home', '@bob').rows.map(row => row.placement.id), ['pa'])
  assert.deepEqual(searchRows(workspace, 'home', 'Alpha -p2').rows.map(row => row.placement.id), ['pa'])
  assert.deepEqual(searchRows(workspace, 'home', 'is:completed').rows.map(row => row.placement.id), ['pb'])
  assert.deepEqual(searchRows(workspace, 'home', '-is:completed').rows.map(row => row.placement.id), ['pa', 'pc'])
  assert.deepEqual(searchRows(workspace, 'home', 'Alpha', { showCompleted: false }).rows.map(row => row.placement.id), ['pa'])
  assert.deepEqual(searchRows(workspace, 'home', 'Alpha is:completed', { showCompleted: false }).rows.map(row => row.placement.id), ['pb'])
  assert.deepEqual(searchRows(workspace, 'home', 'detail', { showCompleted: false }).rows.map(row => row.placement.id), ['pc'])
})

test('retains complete ancestor paths through collapsed and completed branches', () => {
  const nodes = [
    makeNode('parent', 'Parent'),
    makeNode('child', 'Child #needle'),
    makeNode('sibling', 'Sibling'),
    makeNode('doneparent', 'Done parent', '', '2025-01-01T00:00:00Z'),
    makeNode('donechild', 'Done child #needle', '', '2025-01-01T00:00:00Z'),
  ]
  const placements = [
    makePlacement('home', null, null, 'a'),
    makePlacement('p', 'home', 'parent', 'a', true),
    makePlacement('c', 'p', 'child', 'a'),
    makePlacement('s', 'home', 'sibling', 'b'),
    makePlacement('dp', 'home', 'doneparent', 'c', true),
    makePlacement('dc', 'dp', 'donechild', 'a'),
  ]
  const workspace = makeWorkspace(nodes, placements)
  const result = searchRows(workspace, 'home', '#needle')
  assert.deepEqual(result.rows.map(row => [row.placement.id, row.depth, row.placement.collapsed]), [
    ['p', 0, true],
    ['c', 1, false],
    ['dp', 0, true],
    ['dc', 1, false],
  ])
  assert.deepEqual([...result.hits], ['c', 'dc'])
  assert.deepEqual(searchRows(workspace, 'home', '#needle', { showCompleted: false }).rows.map(row => row.placement.id), ['p', 'c'])
  assert.deepEqual(searchRows(workspace, 'home', '#needle is:completed', { showCompleted: false }).rows.map(row => row.placement.id), ['dp', 'dc'])
})

test('mirror duplicates each appear with independent placement context', () => {
  const workspace = makeWorkspace(
    [makeNode('n', 'Shared #dup'), makeNode('a', 'Section A'), makeNode('b', 'Section B')],
    [
      makePlacement('home', null, null, 'a'),
      makePlacement('pa', 'home', 'a', 'a'),
      makePlacement('pb', 'home', 'b', 'b'),
      makePlacement('m1', 'pa', 'n', 'a'),
      makePlacement('m2', 'pb', 'n', 'a'),
    ],
  )
  const result = searchRows(workspace, 'home', '#dup')
  assert.deepEqual([...result.hits], ['m1', 'm2'])
  assert.deepEqual(result.rows.map(row => [row.placement.id, row.node.id, row.depth]), [
    ['pa', 'a', 0],
    ['m1', 'n', 1],
    ['pb', 'b', 0],
    ['m2', 'n', 1],
  ])
})

test('search autocomplete replaces the token at the caret and preserves the suffix and caret position', () => {
  assert.deepEqual(tokenAtCaret('#pr Alpha', 3), { kind: 'tag', symbol: '#', prefix: 'pr', start: 0, end: 3 })
  assert.deepEqual(tokenAtCaret('#project Alpha', 3), { kind: 'tag', symbol: '#', prefix: 'pr', start: 0, end: 8 })
  assert.equal(tokenAtCaret('Alpha #pr Beta', 9)?.kind, 'tag')
  assert.equal(tokenAtCaret('Pr #pr Alpha', 3), null)
  assert.deepEqual(replaceTokenAtCaret('#pr Alpha', 3, '#project'), { value: '#project Alpha', caret: 8 })
  assert.deepEqual(replaceTokenAtCaret('#project Alpha', 3, '#project'), { value: '#project Alpha', caret: 8 })
  assert.deepEqual(replaceTokenAtCaret('Alpha #pr', 9, '#project'), { value: 'Alpha #project ', caret: 15 })
  assert.deepEqual(replaceTokenAtCaret('Alpha #pr Beta', 9, '#project'), { value: 'Alpha #project Beta', caret: 14 })
})

test('search projection can keep an editing placement and its hidden ancestor path mounted', () => {
  const workspace = makeWorkspace(
    [
      makeNode('group', 'Group', '', '2025-01-01T00:00:00Z'),
      makeNode('hit', 'Alpha #idea', '', '2025-01-01T00:00:00Z'),
      makeNode('other', 'Other #idea'),
    ],
    [
      makePlacement('home', null, null, 'a'),
      makePlacement('p-group', 'home', 'group', 'a', true),
      makePlacement('p-hit', 'p-group', 'hit', 'a'),
      makePlacement('p-other', 'home', 'other', 'b'),
    ],
  )
  assert.deepEqual(searchRows(workspace, 'home', '#idea', { showCompleted: false }).rows.map(row => row.placement.id), ['p-other'])
  const kept = searchRows(workspace, 'home', '#idea', { showCompleted: false, keepPlacementId: 'p-hit' })
  assert.deepEqual(kept.rows.map(row => row.placement.id), ['p-group', 'p-hit', 'p-other'])
  assert.deepEqual(kept.rows.map(row => row.depth), [0, 1, 0])
})

test('traversal uses binary ASCII rank order and vocabulary suggestions stay exact', () => {
  const ranks = ['a', 'B', 'A', '10', '2']
  const nodes = ranks.map((rank, index) => makeNode(`n${index}`, `Item ${rank}`))
  const placements = [makePlacement('home', null, null, 'a')]
  ranks.forEach((rank, index) => placements.push(makePlacement(`p${index}`, 'home', `n${index}`, rank)))
  const workspace = makeWorkspace(nodes, placements)
  assert.deepEqual(children(workspace, 'home').map(placement => placement.rank), ['10', '2', 'A', 'B', 'a'])
  assert.deepEqual(visible(workspace, 'home').map(row => row.node.text.text), ['Item 10', 'Item 2', 'Item A', 'Item B', 'Item a'])
  assert.deepEqual(searchRows(workspace, 'home', 'Item').rows.map(row => row.placement.rank), ['10', '2', 'A', 'B', 'a'])
  const tagWorkspace = makeWorkspace(
    [makeNode('x', 'Alpha #Project #计划 @alice'), makeNode('y', 'Beta #project #Plan @bob')],
    [makePlacement('home', null, null, 'a'), makePlacement('px', 'home', 'x', 'a'), makePlacement('py', 'home', 'y', 'b')],
  )
  assert.deepEqual(suggestionsFor(tagWorkspace, 'tag', 'pro'), ['#Project'])
  assert.deepEqual(suggestionsFor(tagWorkspace, 'tag', '计'), ['#计划'])
  assert.deepEqual(suggestionsFor(tagWorkspace, 'mention', 'a'), ['@alice'])
  assert.deepEqual(trailingToken('hello #Pr'), { kind: 'tag', symbol: '#', prefix: 'Pr', start: 6, end: 9 })
  assert.equal(trailingToken('bob@example'), null)
  assert.equal(removeQueryToken('#p1 @bob -x', 1), '#p1 -x')
})

test('highlights preserve Unicode ranges and ignore URL and email false positives', () => {
  const text = 'Alpha #p1 @bob café #今天 https://example.com/#今天 bob@example.com'
  const parts = highlight(text, 'alpha #p1 @bob #今天 #example @example')
  assert.equal(parts.map(part => part.text).join(''), text)
  assert.deepEqual(parts.filter(part => part.hit).map(part => part.text), ['Alpha', '#p1', '@bob', '#今天'])
  assert.deepEqual(highlight('no match', '#absent'), [{ text: 'no match', hit: false }])
})

test('benchmark projection over 10,000 nodes with 1,000 matches stays within budget', () => {
  const nodes = []
  const placements = [makePlacement('home', null, null, 'a')]
  for (let parent = 0; parent < 100; parent++) {
    const parentId = `parent-${parent}`
    const nodeId = `node-parent-${parent}`
    nodes.push(makeNode(nodeId, `Bucket ${parent}`))
    placements.push(makePlacement(parentId, 'home', nodeId, `r${String(parent).padStart(3, '0')}`))
    for (let child = 0; child < 100; child++) {
      const childIndex = parent * 100 + child
      const match = child < 10
      const childNodeId = `node-${childIndex}`
      nodes.push(makeNode(childNodeId, `Item ${childIndex} ${match ? '#needle' : '#other'}`))
      placements.push(
        makePlacement(
          `child-${childIndex}`,
          parentId,
          childNodeId,
          `c${String(child).padStart(3, '0')}`,
        ),
      )
    }
  }
  const workspace = makeWorkspace(nodes, placements)
  assert.equal(workspace.nodes.length, 10100)
  const timings = []
  for (let run = 0; run < 25; run++) {
    const start = performance.now()
    const result = searchRows(workspace, 'home', '#needle')
    timings.push(performance.now() - start)
    assert.equal(result.hits.size, 1000)
    assert.equal(result.rows.length, 1100)
  }
  timings.sort((a, b) => a - b)
  const p95 = timings[Math.floor(timings.length * 0.95)]
  console.log(`search projection 10k+1k p95: ${p95.toFixed(2)}ms`)
  assert.ok(p95 < 750, `search projection p95 ${p95.toFixed(2)}ms exceeded 750ms budget`)
})

test('OR union, is:complete alias, frequency-ordered suggestions, and toggleQueryToken match Workflowy', () => {
  const nodes = [
    makeNode('a', 'Alpha #p1 @alice', 'note #note-tag'),
    makeNode('b', 'Beta #p1', '', '2026-12-21T00:00:00Z'),
    makeNode('c', 'Gamma #p2 @bob'),
    makeNode('d', 'Card #p1'),
  ]
  const placements = [
    makePlacement('home', null, null, 'a'),
    makePlacement('pa', 'home', 'a', 'a'),
    makePlacement('pb', 'home', 'b', 'b'),
    makePlacement('pc', 'home', 'c', 'c'),
    makePlacement('pd', 'home', 'd', 'd'),
  ]
  const workspace = makeWorkspace(nodes, placements)

  assert.deepEqual([...searchRows(workspace, 'home', '#p1 OR #p2').hits], ['pa', 'pb', 'pc', 'pd'])
  assert.deepEqual([...searchRows(workspace, 'home', '@alice OR @bob').hits], ['pa', 'pc'])
  assert.deepEqual([...searchRows(workspace, 'home', 'is:complete').hits], ['pb'])
  assert.deepEqual([...searchRows(workspace, 'home', '-is:complete').hits], ['pa', 'pc', 'pd'])
  assert.deepEqual([...searchRows(workspace, 'home', '-#p1').hits], ['pc'])
  assert.deepEqual(suggestionsFor(workspace, 'tag', ''), ['#p1', '#note-tag', '#p2'])
  assert.deepEqual(suggestionsFor(workspace, 'mention', ''), ['@alice', '@bob'])

  assert.equal(toggleQueryToken('', '#p1'), '#p1 ')
  assert.equal(toggleQueryToken('#p1 ', '@alice'), '#p1 @alice ')
  assert.equal(toggleQueryToken('#p1 @alice ', '#p1'), '@alice ')
  assert.equal(toggleQueryToken('#P1 @alice ', '#p1'), '@alice ')
  assert.equal(toggleQueryToken('@alice ', '@alice'), '')
})

test('emoji tags and mentions parse, match, highlight, and autocomplete', () => {
  const nodes = [
    makeNode('e1', 'Urgent #🔥 task for @Patrick🦊'),
    makeNode('e2', 'Brainstorm #idea💡 notes'),
    makeNode('e3', 'Plain text only'),
  ]
  const placements = [
    makePlacement('home', null, null, 'a'),
    makePlacement('pe1', 'home', 'e1', 'a'),
    makePlacement('pe2', 'home', 'e2', 'b'),
    makePlacement('pe3', 'home', 'e3', 'c'),
  ]
  const workspace = makeWorkspace(nodes, placements)

  assert.deepEqual([...searchRows(workspace, 'home', '#🔥').hits], ['pe1'])
  assert.deepEqual([...searchRows(workspace, 'home', '#idea💡').hits], ['pe2'])
  assert.deepEqual([...searchRows(workspace, 'home', '@Patrick🦊').hits], ['pe1'])
  assert.deepEqual(suggestionsFor(workspace, 'tag', ''), ['#🔥', '#idea💡'])
  assert.deepEqual(suggestionsFor(workspace, 'mention', ''), ['@Patrick🦊'])

  const parts = highlight('Urgent #🔥 task', parseQuery('#🔥'))
  assert.ok(parts.some(p => p.hit && p.kind === 'tag' && p.text === '#🔥'))
})

test('property operators (has:note, has:file, has:image, is:mirror, is:backlinks, is:board), in:note:, and nested > search', () => {
  const boardNode = { ...makeNode('proj', 'Projects #high'), layoutMode: 'board' }
  const nodes = [
    boardNode,
    makeNode('seo', 'SEO checklist', 'contains keyword secret'),
    makeNode('sam', 'Audit landing page @sam #p1'),
    makeNode('other', 'Personal'),
    makeNode('otherTask', 'Buy milk #p1'),
    makeNode('shared', 'Shared spec', 'note body'),
  ]
  const placements = [
    makePlacement('home', null, null, 'a'),
    makePlacement('p-proj', 'home', 'proj', 'a'),
    makePlacement('p-seo', 'p-proj', 'seo', 'a'),
    makePlacement('p-sam', 'p-seo', 'sam', 'a'),
    makePlacement('p-other', 'home', 'other', 'b'),
    makePlacement('p-other-task', 'p-other', 'otherTask', 'a'),
    makePlacement('p-shared-1', 'p-proj', 'shared', 'b'),
    makePlacement('p-shared-2', 'p-other', 'shared', 'b'),
  ]
  const workspace = makeWorkspace(nodes, placements)
  const opts = {
    attachmentNodeIds: new Set(['sam', 'otherTask']),
    imageNodeIds: new Set(['sam']),
    backlinkTargetIds: new Set(['seo']),
  }

  assert.deepEqual([...searchRows(workspace, 'home', 'has:note', opts).hits], ['p-seo', 'p-shared-1', 'p-shared-2'])
  assert.deepEqual([...searchRows(workspace, 'home', '-has:note', opts).hits], ['p-proj', 'p-sam', 'p-other', 'p-other-task'])
  assert.deepEqual([...searchRows(workspace, 'home', 'has:file', opts).hits], ['p-sam', 'p-other-task'])
  assert.deepEqual([...searchRows(workspace, 'home', 'has:image', opts).hits], ['p-sam'])
  assert.deepEqual([...searchRows(workspace, 'home', 'is:mirror', opts).hits], ['p-shared-1', 'p-shared-2'])
  assert.deepEqual([...searchRows(workspace, 'home', 'is:backlinks', opts).hits], ['p-seo'])
  assert.deepEqual([...searchRows(workspace, 'home', 'is:board', opts).hits], ['p-proj'])
  assert.deepEqual([...searchRows(workspace, 'home', 'in:note:secret', opts).hits], ['p-seo'])

  // Nested hierarchical search (`>`)
  assert.deepEqual([...searchRows(workspace, 'home', 'Projects > #p1', opts).hits], ['p-sam'])
  assert.deepEqual([...searchRows(workspace, 'home', '#high > SEO > @sam', opts).hits], ['p-sam'])
  assert.deepEqual([...searchRows(workspace, 'home', 'Personal > #p1', opts).hits], ['p-other-task'])
  assert.deepEqual([...searchRows(workspace, 'home', 'Projects > #p1 OR Personal > #p1', opts).hits], ['p-sam', 'p-other-task'])
  assert.deepEqual([...searchRows(workspace, 'home', 'Personal > @sam', opts).hits], [])

  // keepPlacementIds keeps newly created bullets mounted inside active search
  const kept = searchRows(workspace, 'home', 'Projects > #p1', { ...opts, keepPlacementIds: new Set(['p-other-task']) })
  assert.ok(kept.rows.some(r => r.placement.id === 'p-other-task'))

  // is:code-block operator
  const codeNode = { ...makeNode('snippet', 'function add(a, b) {\n  return a + b\n}'), layoutMode: 'code' }
  const codeWorkspace = makeWorkspace(
    [...nodes, codeNode],
    [...placements, makePlacement('p-code', 'home', 'snippet', 'z')],
  )
  assert.deepEqual([...searchRows(codeWorkspace, 'home', 'is:code-block').hits], ['p-code'])
  assert.deepEqual([...searchRows(codeWorkspace, 'home', 'is:code-block return').hits], ['p-code'])
  assert.ok(!searchRows(codeWorkspace, 'home', '-is:code-block').hits.has('p-code'))
})
