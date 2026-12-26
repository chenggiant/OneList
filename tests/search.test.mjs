import test from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import {
  dateMarkMatchesQuery,
  extractTokens,
  findTextTermMatches,
  highlight,
  matchesTextTerm,
  parseQuery,
  resolveHighlightTerms,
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

test('quoted operators search literal text instead of acting as search operators', () => {
  const q1 = parseQuery('"-foo" "is:completed" "has:note" "#tag" "@bob" "in:note:secret" "-is:completed" "date:today"')
  assert.deepEqual(q1.text, ['-foo', 'is:completed', 'has:note', '#tag', '@bob', 'in:note:secret', '-is:completed', 'date:today'])
  assert.deepEqual(q1.excluded, [])
  assert.deepEqual(q1.completion, [])
  assert.deepEqual(q1.excludedCompletion, [])
  assert.deepEqual(q1.properties, [])
  assert.deepEqual(q1.tags, [])
  assert.deepEqual(q1.mentions, [])
  assert.deepEqual(q1.noteText, [])
  assert.deepEqual(q1.dateFilters, [])
  assert.ok(q1.tokens.every(t => t.kind === 'text'))

  const workspace = makeWorkspace(
    [
      makeNode('a', 'Flag -foo and is:completed literal'),
      makeNode('b', 'Normal item'),
    ],
    [
      makePlacement('home', null, null, 'a'),
      makePlacement('pa', 'home', 'a', 'a'),
      makePlacement('pb', 'home', 'b', 'b'),
    ],
  )
  assert.deepEqual([...searchRows(workspace, 'home', '"-foo"').hits], ['pa'])
  assert.deepEqual([...searchRows(workspace, 'home', '"is:completed"').hits], ['pa'])
})

test('in:note: and -in:note: scope strictly to notes and highlight only note field', () => {
  const query = parseQuery('in:note:secret')
  assert.deepEqual(query.noteText, ['secret'])
  assert.deepEqual(query.text, [])
  assert.deepEqual(query.excludedNoteText, [])

  const negQuery = parseQuery('-in:note:secret')
  assert.deepEqual(negQuery.excludedNoteText, ['secret'])
  assert.deepEqual(negQuery.excluded, [])
  assert.equal(negQuery.tokens[0].kind, 'excludedInNote')

  const workspace = makeWorkspace(
    [
      makeNode('titleOnly', 'secret in title only', 'ordinary note'),
      makeNode('noteOnly', 'Ordinary title', 'contains secret detail'),
      makeNode('both', 'secret title', 'secret note'),
    ],
    [
      makePlacement('home', null, null, 'a'),
      makePlacement('p1', 'home', 'titleOnly', 'a'),
      makePlacement('p2', 'home', 'noteOnly', 'b'),
      makePlacement('p3', 'home', 'both', 'c'),
    ],
  )

  const res = searchRows(workspace, 'home', 'in:note:secret')
  assert.deepEqual([...res.hits], ['p2', 'p3'])
  assert.deepEqual(res.matchedFields.get('p3'), { text: false, note: true })

  // Default highlight ('text') must NOT highlight in:note: terms
  assert.deepEqual(highlight('secret title', query), [{ text: 'secret title', hit: false }])
  assert.deepEqual(highlight('secret title', query, 'text'), [{ text: 'secret title', hit: false }])
  // Note highlight ('note') MUST highlight in:note: terms
  const noteParts = highlight('contains secret detail', query, 'note')
  assert.deepEqual(noteParts.filter(p => p.hit).map(p => p.text), ['secret'])

  // -in:note:secret excludes nodes whose note contains secret, keeping title-only match
  assert.deepEqual([...searchRows(workspace, 'home', '-in:note:secret').hits], ['p1'])
})

test('negated bare dates require a date without highlighting all date marks, and date ranges preserve max end', () => {
  const NOW = new Date(2026, 11, 23)
  const negToday = parseQuery('-today', NOW)
  assert.ok(!negToday.properties.includes('hasDate'))
  assert.equal(dateMarkMatchesQuery({ date: '2026-12-25' }, negToday), false)
  assert.equal(dateMarkMatchesQuery({ date: '2026-12-25' }, parseQuery('has:date', NOW)), true)

  // OR branch with negated bare date still matches non-date items in the other branch
  const workspace = makeWorkspace(
    [
      { ...makeNode('d1', 'Today 2026-12-23'), text: { text: 'Today 2026-12-23', marks: [{ kind: 'date', start: 6, end: 16, date: '2026-12-23' }] } },
      { ...makeNode('d2', 'Later 2026-12-25'), text: { text: 'Later 2026-12-25', marks: [{ kind: 'date', start: 6, end: 16, date: '2026-12-25' }] } },
      makeNode('plain', 'Undated alpha'),
    ],
    [
      makePlacement('home', null, null, 'a'),
      makePlacement('p1', 'home', 'd1', 'a'),
      makePlacement('p2', 'home', 'd2', 'b'),
      makePlacement('p3', 'home', 'plain', 'c'),
    ],
  )
  assert.deepEqual([...searchRows(workspace, 'home', '-today', { now: NOW }).hits], ['p2'])
  assert.deepEqual([...searchRows(workspace, 'home', '-today OR alpha', { now: NOW }).hits], ['p2', 'p3'])

  // Wide left range + narrower right date preserves max(leftEnd, rightEnd)
  const rangeQuery = parseQuery('this year - Dec 1', NOW)
  assert.deepEqual(rangeQuery.dateFilters, [{ op: 'range', start: '2026-01-01', end: '2026-12-31' }])
})

test('nested > search ancestor stack isolates sibling branches accurately', () => {
  const workspace = makeWorkspace(
    [
      makeNode('a', 'BranchA'),
      makeNode('a1', 'SubA'),
      makeNode('a1x', 'Target #x'),
      makeNode('b', 'BranchB'),
      makeNode('b1', 'Target #x'),
    ],
    [
      makePlacement('home', null, null, 'a'),
      makePlacement('pa', 'home', 'a', 'a'),
      makePlacement('pa1', 'pa', 'a1', 'a'),
      makePlacement('pa1x', 'pa1', 'a1x', 'a'),
      makePlacement('pb', 'home', 'b', 'b'),
      makePlacement('pb1', 'pb', 'b1', 'a'),
    ],
  )
  assert.deepEqual([...searchRows(workspace, 'home', 'BranchA > #x').hits], ['pa1x'])
  assert.deepEqual([...searchRows(workspace, 'home', 'BranchB > #x').hits], ['pb1'])
  assert.deepEqual([...searchRows(workspace, 'home', 'SubA > BranchB').hits], [])
})

test('unquoted terms match word-prefix boundaries while quoted terms match exact substrings', () => {
  const nodes = [
    makeNode('read', 'read book'),
    makeNode('hyphen', 'my-re task'),
    makeNode('fire', 'catch fire'),
    makeNode('story', 'story time'),
    makeNode('cafe', 'my-café latte'),
    makeNode('decaf', 'decafé drink'),
    makeNode('cjk', '明天今天计划'),
  ]
  const placements = [
    makePlacement('home', null, null, 'a'),
    makePlacement('p-read', 'home', 'read', 'a'),
    makePlacement('p-hyphen', 'home', 'hyphen', 'b'),
    makePlacement('p-fire', 'home', 'fire', 'c'),
    makePlacement('p-story', 'home', 'story', 'd'),
    makePlacement('p-cafe', 'home', 'cafe', 'e'),
    makePlacement('p-decaf', 'home', 'decaf', 'f'),
    makePlacement('p-cjk', 'home', 'cjk', 'g'),
  ]
  const workspace = makeWorkspace(nodes, placements)

  // Unquoted `re` matches word starts (`read`, `my-re`), NOT `fire`
  assert.deepEqual([...searchRows(workspace, 'home', 're').hits], ['p-read', 'p-hyphen'])
  // Quoted `"re"` matches exact substring anywhere, including `fire`
  assert.deepEqual([...searchRows(workspace, 'home', '"re"').hits], ['p-read', 'p-hyphen', 'p-fire'])
  // Quoted phrase across word boundary
  assert.deepEqual([...searchRows(workspace, 'home', '"ry ti"').hits], ['p-story'])
  // Accented Unicode word-prefix boundary
  assert.deepEqual([...searchRows(workspace, 'home', 'café').hits], ['p-cafe'])
  assert.deepEqual([...searchRows(workspace, 'home', '"café"').hits], ['p-cafe', 'p-decaf'])
  // CJK unquoted fallback matches within continuous CJK text
  assert.deepEqual([...searchRows(workspace, 'home', '今天').hits], ['p-cjk'])

  // Unquoted exclusion `-re` keeps `fire` while excluding `read` and `my-re`
  const exclUnquoted = searchRows(workspace, 'home', '-re').hits
  assert.equal(exclUnquoted.has('p-fire'), true)
  assert.equal(exclUnquoted.has('p-read'), false)
  assert.equal(exclUnquoted.has('p-hyphen'), false)

  // Quoted exclusion `-"re"` excludes `fire` too
  const exclQuoted = searchRows(workspace, 'home', '-"re"').hits
  assert.equal(exclQuoted.has('p-fire'), false)
  assert.equal(exclQuoted.has('p-read'), false)
  assert.equal(exclQuoted.has('p-story'), true)

  assert.equal(matchesTextTerm('catch fire', { value: 're', exact: false }), false)
  assert.equal(matchesTextTerm('catch fire', { value: 're', exact: true }), true)
  assert.equal(matchesTextTerm('my-re', { value: 're', exact: false }), true)
})

test('quoted exclusions and quoted in:note: operators tokenize as single tokens', () => {
  const q1 = parseQuery('alpha -"foo bar" beta')
  assert.equal(q1.tokens.length, 3)
  assert.deepEqual(q1.tokens[1], {
    raw: '-"foo bar"',
    value: 'foo bar',
    kind: 'excluded',
    start: 6,
    end: 16,
  })
  assert.deepEqual(q1.excluded, ['foo bar'])
  assert.deepEqual(q1.excludedTerms, [{ value: 'foo bar', exact: true }])
  assert.equal(removeQueryToken('alpha -"foo bar" beta', 1), 'alpha beta')

  const q2 = parseQuery('in:note:"meeting agenda" -in:note:"secret plan"')
  assert.equal(q2.tokens.length, 2)
  assert.equal(q2.tokens[0].kind, 'inNote')
  assert.equal(q2.tokens[0].raw, 'in:note:"meeting agenda"')
  assert.equal(q2.tokens[0].value, 'meeting agenda')
  assert.equal(q2.tokens[1].kind, 'excludedInNote')
  assert.equal(q2.tokens[1].raw, '-in:note:"secret plan"')
  assert.equal(q2.tokens[1].value, 'secret plan')

  const workspace = makeWorkspace(
    [
      makeNode('n1', 'Weekly sync', 'Review meeting agenda items'),
      makeNode('n2', 'meeting agenda in title', 'ordinary note'),
      makeNode('n3', 'Other sync', 'meeting agenda with secret plan'),
      makeNode('n4', 'Note fire', 'catch fire'),
      makeNode('n5', 'Note read', 'read fast'),
    ],
    [
      makePlacement('home', null, null, 'a'),
      makePlacement('p1', 'home', 'n1', 'a'),
      makePlacement('p2', 'home', 'n2', 'b'),
      makePlacement('p3', 'home', 'n3', 'c'),
      makePlacement('p4', 'home', 'n4', 'd'),
      makePlacement('p5', 'home', 'n5', 'e'),
    ],
  )

  assert.deepEqual([...searchRows(workspace, 'home', 'in:note:"meeting agenda"').hits], ['p1', 'p3'])
  assert.deepEqual([...searchRows(workspace, 'home', 'in:note:"meeting agenda" -in:note:"secret plan"').hits], ['p1'])
  assert.deepEqual([...searchRows(workspace, 'home', '-"meeting agenda"').hits], ['p4', 'p5'])
  // Unquoted in:note: uses word-prefix matching
  assert.deepEqual([...searchRows(workspace, 'home', 'in:note:re').hits], ['p1', 'p5'])
  assert.deepEqual([...searchRows(workspace, 'home', 'in:note:"re"').hits], ['p1', 'p3', 'p4', 'p5'])
})

test('timestamp timeframe operators (created:, changed:/last-changed:, completed:) support relative windows, named periods, ISO dates, ranges, and negation', () => {
  // Fixed UTC anchor: Saturday 2026-12-26T12:00:00Z
  const NOW = new Date('2026-12-26T12:00:00Z')
  const makeTimedNode = (id, text, { createdAt, updatedAt, completedAt = null }) => ({
    ...makeNode(id, text, '', completedAt),
    createdAt,
    updatedAt,
  })
  const nodes = [
    makeTimedNode('recent', 'Recent edit', {
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: '2026-12-26T11:30:00Z', // 30m ago
    }),
    makeTimedNode('today', 'Created today', {
      createdAt: '2026-12-26T02:00:00Z', // 10h ago
      updatedAt: '2026-12-26T02:00:00Z',
    }),
    makeTimedNode('yesterday', 'Done yesterday', {
      createdAt: '2026-12-24T12:00:00Z', // 2d ago
      updatedAt: '2026-12-25T15:00:00Z', // yesterday
      completedAt: '2026-12-25T15:00:00Z',
    }),
    makeTimedNode('lastWeek', 'Last week item', {
      createdAt: '2026-12-15T09:00:00Z', // last week (Sun Dec 13 - Sat Dec 19)
      updatedAt: '2026-12-16T09:00:00Z',
      completedAt: '2026-12-16T09:00:00Z',
    }),
    makeTimedNode('ancient', 'Old archive', {
      createdAt: '2025-06-01T00:00:00Z',
      updatedAt: '2025-06-01T00:00:00Z',
    }),
    makeNode('noTs', 'Missing timestamps'),
  ]
  const placements = [
    makePlacement('home', null, null, 'a'),
    makePlacement('p-recent', 'home', 'recent', 'a'),
    makePlacement('p-today', 'home', 'today', 'b'),
    makePlacement('p-yesterday', 'home', 'yesterday', 'c'),
    makePlacement('p-lastWeek', 'home', 'lastWeek', 'd'),
    makePlacement('p-ancient', 'home', 'ancient', 'e'),
    makePlacement('p-noTs', 'home', 'noTs', 'f'),
  ]
  const workspace = makeWorkspace(nodes, placements)

  assert.deepEqual([...searchRows(workspace, 'home', 'changed:1h', { now: NOW }).hits], ['p-recent'])
  assert.deepEqual([...searchRows(workspace, 'home', 'last-changed:1h', { now: NOW }).hits], ['p-recent'])
  assert.deepEqual([...searchRows(workspace, 'home', 'changed:24h', { now: NOW }).hits], ['p-recent', 'p-today', 'p-yesterday'])
  assert.deepEqual([...searchRows(workspace, 'home', 'created:7d', { now: NOW }).hits], ['p-today', 'p-yesterday'])
  assert.deepEqual([...searchRows(workspace, 'home', 'created:2w', { now: NOW }).hits], ['p-today', 'p-yesterday', 'p-lastWeek'])
  assert.deepEqual([...searchRows(workspace, 'home', 'created:1m', { now: NOW }).hits], ['p-recent', 'p-today', 'p-yesterday', 'p-lastWeek'])
  assert.deepEqual([...searchRows(workspace, 'home', 'created:1y', { now: NOW }).hits], ['p-recent', 'p-today', 'p-yesterday', 'p-lastWeek'])
  assert.deepEqual([...searchRows(workspace, 'home', 'created:2y', { now: NOW }).hits], ['p-recent', 'p-today', 'p-yesterday', 'p-lastWeek', 'p-ancient'])

  // Named calendar windows
  assert.deepEqual([...searchRows(workspace, 'home', 'created:today', { now: NOW }).hits], ['p-today'])
  assert.deepEqual([...searchRows(workspace, 'home', 'changed:yesterday', { now: NOW }).hits], ['p-yesterday'])
  assert.deepEqual([...searchRows(workspace, 'home', 'changed:this-week', { now: NOW }).hits], ['p-recent', 'p-today', 'p-yesterday'])
  assert.deepEqual([...searchRows(workspace, 'home', 'changed:last-week', { now: NOW }).hits], ['p-lastWeek'])
  assert.deepEqual([...searchRows(workspace, 'home', 'created:this-month', { now: NOW }).hits], ['p-recent', 'p-today', 'p-yesterday', 'p-lastWeek'])

  // Explicit ISO date and range
  assert.deepEqual([...searchRows(workspace, 'home', 'created:2026-12-15', { now: NOW }).hits], ['p-lastWeek'])
  assert.deepEqual([...searchRows(workspace, 'home', 'created:2026-12-10..2026-12-20', { now: NOW }).hits], ['p-recent', 'p-lastWeek'])

  // completed: reveals completed items even when showCompleted=false
  assert.deepEqual([...searchRows(workspace, 'home', 'completed:24h', { now: NOW, showCompleted: false }).hits], ['p-yesterday'])
  assert.deepEqual([...searchRows(workspace, 'home', 'completed:7d', { now: NOW, showCompleted: false }).hits], ['p-yesterday'])
  assert.deepEqual([...searchRows(workspace, 'home', 'completed:1m', { now: NOW, showCompleted: false }).hits], ['p-yesterday', 'p-lastWeek'])

  // Negation
  const notChanged7d = searchRows(workspace, 'home', '-changed:7d', { now: NOW }).hits
  assert.deepEqual([...notChanged7d], ['p-lastWeek', 'p-ancient', 'p-noTs'])
  assert.equal(parseQuery('-changed:7d', NOW).tokens[0].kind, 'excludedTime')
  assert.equal(parseQuery('created:7d', NOW).tokens[0].kind, 'time')
})

test('clause-scoped highlighting respects word-prefix vs quoted terms and avoids OR / > ancestor leakage', () => {
  // Word-prefix vs quoted in highlight()
  const prefixParts = highlight('fire read my-re', 're')
  assert.deepEqual(prefixParts.filter(p => p.hit).map(p => p.text), ['re', 're'])
  assert.equal(prefixParts[0].text, 'fire ')
  assert.equal(prefixParts[0].hit, false)

  const exactParts = highlight('fire read my-re', '"re"')
  assert.deepEqual(exactParts.filter(p => p.hit).map(p => p.text), ['re', 're', 're'])

  // Nested > search: leaf row does not highlight ancestor-only terms; ancestor row highlights ancestor terms
  const nestedQuery = parseQuery('Projects > @sam')
  const leafParts = highlight('Review Projects @sam', nestedQuery)
  assert.deepEqual(leafParts.filter(p => p.hit).map(p => p.text), ['@sam'])
  const ancestorParts = highlight('Projects', nestedQuery)
  assert.deepEqual(ancestorParts.filter(p => p.hit).map(p => p.text), ['Projects'])

  // OR search: only matching branch's terms are highlighted
  const orQuery = parseQuery('alpha #p1 OR beta #p2')
  const orParts = highlight('alpha beta #p1', orQuery)
  assert.deepEqual(orParts.filter(p => p.hit).map(p => p.text), ['alpha', '#p1'])

  // Segment-offset boundary check prevents false word-prefix highlights inside bold/mark slices
  assert.deepEqual(findTextTermMatches('fire', { value: 'fi', exact: false }, 'myfire', 2), [])
  assert.deepEqual(findTextTermMatches('read', { value: 're', exact: false }, 'my-read', 3), [{ start: 0, end: 2 }])
  assert.deepEqual(resolveHighlightTerms('Review Projects @sam', nestedQuery, 'text').textTerms, [])
})

test('is:todo matches layoutMode=todo (not incomplete bullets) and all node-type search operators support negation', () => {
  const qTodo = parseQuery('is:todo')
  assert.deepEqual(qTodo.completion, [])
  assert.deepEqual(qTodo.properties, ['isTodo'])
  assert.deepEqual(parseQuery('-is:todo').excludedProperties, ['isTodo'])
  assert.deepEqual(parseQuery('is:incomplete').completion, ['incomplete'])
  assert.deepEqual(parseQuery('"is:todo" "is:quote"').properties, [])
  assert.deepEqual(parseQuery('"is:todo" "is:quote"').text, ['is:todo', 'is:quote'])

  const typedNode = (id, text, layoutMode, completedAt = null) => ({
    ...makeNode(id, text, '', completedAt),
    layoutMode,
  })
  const nodes = [
    typedNode('bullet', 'Regular bullet', 'list'),
    typedNode('todoOpen', 'Open task', 'todo'),
    typedNode('todoDone', 'Done task', 'todo', '2026-12-26T00:00:00Z'),
    typedNode('numbered', 'Step one', 'numbered'),
    typedNode('h1', 'Heading One', 'h1'),
    typedNode('childTodo', 'Nested todo', 'todo'),
    typedNode('h2', 'Heading Two', 'h2'),
    typedNode('h3', 'Heading Three', 'h3'),
    typedNode('para', 'Paragraph text', 'paragraph'),
    typedNode('quote', 'Wise quote', 'quote'),
    typedNode('divider', 'Section divider', 'divider'),
    typedNode('code', 'const x = 1', 'code'),
    typedNode('board', 'Kanban board', 'board'),
    typedNode('table', 'Grid table', 'table'),
  ]
  const placements = [
    makePlacement('home', null, null, 'a'),
    makePlacement('p-bullet', 'home', 'bullet', 'a'),
    makePlacement('p-todo-open', 'home', 'todoOpen', 'b'),
    makePlacement('p-todo-done', 'home', 'todoDone', 'c'),
    makePlacement('p-numbered', 'home', 'numbered', 'd'),
    makePlacement('p-h1', 'home', 'h1', 'e'),
    makePlacement('p-child-todo', 'p-h1', 'childTodo', 'a'),
    makePlacement('p-h2', 'home', 'h2', 'f'),
    makePlacement('p-h3', 'home', 'h3', 'g'),
    makePlacement('p-para', 'home', 'para', 'h'),
    makePlacement('p-quote', 'home', 'quote', 'i'),
    makePlacement('p-divider', 'home', 'divider', 'j'),
    makePlacement('p-code', 'home', 'code', 'k'),
    makePlacement('p-board', 'home', 'board', 'l'),
    makePlacement('p-table', 'home', 'table', 'm'),
  ]
  const workspace = makeWorkspace(nodes, placements)
  const hits = (q, opts) => [...searchRows(workspace, 'home', q, opts).hits]

  // is:todo strictly matches layoutMode === 'todo', never regular incomplete bullets
  assert.deepEqual(hits('is:todo'), ['p-todo-open', 'p-todo-done', 'p-child-todo'])
  assert.deepEqual(hits('is:todo', { showCompleted: false }), ['p-todo-open', 'p-child-todo'])
  assert.deepEqual(hits('is:todo -is:complete'), ['p-todo-open', 'p-child-todo'])
  assert.deepEqual(hits('is:todo is:complete', { showCompleted: false }), ['p-todo-done'])
  assert.equal(hits('-is:todo').includes('p-bullet'), true)
  assert.equal(hits('-is:todo').includes('p-todo-open'), false)
  assert.equal(hits('-is:todo').includes('p-todo-done'), false)
  assert.equal(hits('is:incomplete').includes('p-bullet'), true)
  assert.equal(hits('is:incomplete').includes('p-todo-done'), false)

  // All node-type operators and aliases
  assert.deepEqual(hits('is:numbered'), ['p-numbered'])
  assert.deepEqual(hits('is:number'), ['p-numbered'])
  assert.deepEqual(hits('is:h1'), ['p-h1'])
  assert.deepEqual(hits('is:h2'), ['p-h2'])
  assert.deepEqual(hits('is:h3'), ['p-h3'])
  assert.deepEqual(hits('is:heading'), ['p-h1', 'p-h2', 'p-h3'])
  assert.deepEqual(hits('is:paragraph'), ['p-para'])
  assert.deepEqual(hits('is:p'), ['p-para'])
  assert.deepEqual(hits('is:quote'), ['p-quote'])
  assert.deepEqual(hits('is:divider'), ['p-divider'])
  assert.deepEqual(hits('is:code'), ['p-code'])
  assert.deepEqual(hits('is:code-block'), ['p-code'])
  assert.deepEqual(hits('is:board'), ['p-board'])
  assert.deepEqual(hits('is:table'), ['p-table'])
  assert.deepEqual(hits('is:bullet'), ['p-bullet'])
  assert.deepEqual(hits('is:list'), ['p-bullet'])

  // Negation, OR union, and nested > chains
  const nonHeadings = hits('-is:heading')
  assert.equal(nonHeadings.includes('p-h1'), false)
  assert.equal(nonHeadings.includes('p-h2'), false)
  assert.equal(nonHeadings.includes('p-h3'), false)
  assert.equal(nonHeadings.includes('p-para'), true)
  assert.equal(hits('-is:quote').includes('p-quote'), false)
  assert.equal(hits('-is:divider').includes('p-divider'), false)
  assert.deepEqual(hits('is:h1 OR is:quote'), ['p-h1', 'p-quote'])
  assert.deepEqual(hits('is:heading > is:todo'), ['p-child-todo'])
})

test('Wave 4 search operators: text:, highlight:, color:, has:link, has:video, and in:backlink: with negation', () => {
  const mkNode = (id, text, textMarks = [], note = '', noteMarks = []) => ({
    id,
    text: { text, marks: textMarks },
    note: { text: note, marks: noteMarks },
    completedAt: null,
    layoutMode: 'list',
  })

  const nodes = [
    mkNode('n-bold', 'Bold title', [{ kind: 'bold', start: 0, end: 4 }]),
    mkNode('n-note-strike', 'Plain title', [], 'Struck note', [{ kind: 'strike', start: 0, end: 6 }]),
    mkNode('n-red', 'Red text', [{ kind: 'color', start: 0, end: 3, color: 'red' }]),
    mkNode('n-hl', 'Highlighted', [{ kind: 'highlight', start: 0, end: 11, color: 'yellow' }]),
    mkNode('n-tag', 'Tagged #wf item'),
    mkNode('n-link', 'Docs site', [{ kind: 'link', start: 0, end: 4, href: 'https://example.com' }]),
    mkNode('n-raw-url', 'See https://example.org/spec'),
    mkNode('n-yt', 'Watch https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
    mkNode('n-vid-file', 'Uploaded demo clip'),
    mkNode('n-target', 'Target Specification'),
    mkNode('n-source', 'Sprint review mentions Target', [{ kind: 'reference', start: 23, end: 29, target: 'n-target' }]),
  ]

  const workspace = makeWorkspace(nodes, [
    makePlacement('home', null, null, 'a'),
    ...nodes.map((n, idx) => makePlacement(`p-${n.id}`, 'home', n.id, String(idx).padStart(2, '0'))),
  ])

  const opts = {
    tagColors: new Map([['#wf', 'blue']]),
    videoNodeIds: new Set(['n-vid-file']),
  }
  const hits = (q) => [...searchRows(workspace, 'home', q, opts).hits]

  // text: styles & colors
  assert.deepEqual(hits('text:bold'), ['p-n-bold'])
  assert.deepEqual(hits('text:strikethrough'), ['p-n-note-strike'])
  assert.deepEqual(hits('text:strike'), ['p-n-note-strike'])
  assert.deepEqual(hits('text:red'), ['p-n-red'])
  assert.deepEqual(hits('text:any'), ['p-n-red'])
  assert.equal(hits('-text:bold').includes('p-n-bold'), false)
  assert.equal(hits('-text:bold').includes('p-n-red'), true)

  // highlight:
  assert.deepEqual(hits('highlight:yellow'), ['p-n-hl'])
  assert.deepEqual(hits('highlight:any'), ['p-n-hl'])
  assert.equal(hits('-highlight:yellow').includes('p-n-hl'), false)

  // color: matches text color, highlight, and tagColors
  assert.deepEqual(hits('color:red'), ['p-n-red'])
  assert.deepEqual(hits('color:yellow'), ['p-n-hl'])
  assert.deepEqual(hits('color:blue'), ['p-n-tag'])
  assert.deepEqual(hits('color:any'), ['p-n-red', 'p-n-hl', 'p-n-tag'])
  assert.equal(hits('-color:blue').includes('p-n-tag'), false)

  // has:link & has:video
  assert.deepEqual(hits('has:link'), ['p-n-link', 'p-n-raw-url', 'p-n-yt', 'p-n-source'])
  assert.equal(hits('-has:link').includes('p-n-link'), false)
  assert.equal(hits('-has:link').includes('p-n-bold'), true)
  assert.deepEqual(hits('has:video'), ['p-n-yt', 'p-n-vid-file'])
  assert.equal(hits('-has:video').includes('p-n-yt'), false)

  // in:backlink: & quoted phrase & bare in:backlink
  assert.deepEqual(hits('in:backlink:sprint'), ['p-n-target'])
  assert.deepEqual(hits('in:backlink:"sprint review"'), ['p-n-target'])
  assert.deepEqual(hits('in:backlink:nonexistent'), [])
  assert.deepEqual(hits('in:backlink'), ['p-n-target'])
  assert.equal(hits('-in:backlink:sprint').includes('p-n-target'), false)
  assert.equal(hits('-in:backlink:sprint').includes('p-n-bold'), true)
})
