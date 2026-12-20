import test from 'node:test'
import assert from 'node:assert/strict'
import {
  starter,
  validate,
  indexTree,
  path,
  paste,
  capture,
  move,
  remove,
  restore,
  shift,
  visible,
  matches,
  create,
  language,
} from '../src/tree.ts'

test('bilingual clipping, stable ID and star survive filing, moving and JSON restore', () => {
  const t = starter()
  const id = capture(t, 'Reading notes\n第一段\n\nSecond paragraph', 'https://example.com', true)
  assert.equal(t.nodes.inbox.children[0], id)
  assert.equal(t.nodes[id].children.length, 2)
  const star = t.nodes[id].children[0]
  assert.ok(move(t, id, 'resources'))
  t.nodes[star].star = true
  assert.ok(move(t, id, 'engineering'))
  const saved = validate(JSON.parse(JSON.stringify(t)))
  assert.deepEqual(path(indexTree(saved).parent, star), ['areas', 'engineering', id, star])
  assert.equal(saved.nodes[star].text, '第一段')
  assert.equal(saved.nodes[star].star, true)
  assert.equal(saved.nodes[id].source, 'https://example.com')
})
test('tree invariants and zoom boundary', () => {
  const t = starter()
  assert.equal(move(t, 'side', 'shortcuts'), false)
  assert.equal(move(t, 'areas', 'areas'), false)
  assert.equal(move(t, 'home', 'areas'), false)
  assert.equal(shift(t, 'side', 'out', 'projects'), false)
  assert.equal(shift(t, 'side', 'up'), false)
  assert.ok(shift(t, 'side', 'down'))
  assert.ok(shift(t, 'side', 'in'))
  assert.deepEqual(t.nodes.prep.children, ['graph', 'sort', 'side'])
  assert.ok(shift(t, 'side', 'out'))
  assert.deepEqual(t.nodes.projects.children, ['prep', 'side'])
  assert.equal(t.nodes.side.children[0], 'shortcuts')
  validate(t)
})
test('deletion restores the original subtree and order even if a parent is in Trash', () => {
  const t = starter()
  assert.equal(remove(t, 'inbox'), false)
  assert.ok(remove(t, 'side'))
  assert.ok(!indexTree(t).parent.has('shortcuts'))
  restore(t, 'side')
  assert.deepEqual(t.nodes.projects.children, ['side', 'prep'])
  remove(t, 'side')
  remove(t, 'projects')
  restore(t, 'side')
  assert.equal(indexTree(t).parent.get('side'), 'home')
  validate(t)
})
test('paste creates nested bullets and preserves fenced code verbatim', () => {
  const t = starter()
  const raw = '- Data\n  - 算法\n    ```ts\n  const x = 1\n\n  x++\n    ```\n- Other'
  paste(t, 'review', raw, 0, t.nodes.review.text.length)
  const ch = t.nodes[t.nodes.review.children[0]]
  assert.equal(ch.text, '算法')
  const block = t.nodes[ch.children[0]]
  assert.equal(block.lang, 'TypeScript')
  assert.equal(block.text, '  const x = 1\n\n  x++')
  assert.equal(t.nodes[t.nodes.inbox.children[1]].text, 'Other')
  assert.ok(matches(block, 'CONST'))
  validate(t)
})
test('pasting over a range never drops surrounding text', () => {
  const t = starter()
  t.nodes.review.text = 'beforeXYZafter'
  const end = paste(t, 'review', 'A\nB', 6, 9)
  assert.equal(t.nodes.review.text, 'beforeA')
  assert.equal(t.nodes[end].text, 'Bafter')
})
test('exact tags skip code, inline code and URLs', () => {
  assert.ok(matches(create('周五 #Today!'), '#today'))
  for (const text of ['#todayish', '`#today`', 'https://example.com/#today', 'foo#today'])
    assert.ok(!matches(create(text), '#today'))
  assert.ok(!matches({ ...create('#today'), lang: 'Bash' }, '#today'))
  assert.ok(matches(create('项目 #今天'), '#今天'))
  assert.equal(language('sh'), 'Bash')
  assert.equal(language('yml'), 'YAML')
})
test('completed and collapsed nodes keep descendants searchable', () => {
  const t = starter()
  t.nodes.side.done = true
  const ids = () => visible(t, 'home').map((r) => r.id)
  assert.ok(!ids().includes('shortcuts'))
  assert.ok(!ids().includes('graph'))
  assert.ok(indexTree(t).ids.includes('graph'))
  t.showDone = true
  assert.ok(ids().includes('shortcuts'))
})
test('reject invalid restore data, including duplicate and unsafe fields', () => {
  for (const mutate of [
    (t) => t.nodes.projects.children.push('projects'),
    (t) => t.nodes.areas.children.push('notes'),
    (t) => (t.nodes.side.source = 'javascript:bad'),
    (t) => (t.inbox = 'missing'),
    (t) => (t.nodes.ts.lang = 'foo'),
    (t) => (t.version = 2),
  ]) {
    const t = starter()
    mutate(t)
    assert.throws(() => validate(t))
  }
})
test('repeated arbitrary moves preserve every node', () => {
  const t = starter(),
    ids = indexTree(t).ids
  let seed = 3
  const pick = () => ids[(seed = (seed * 48271) % 2147483647) % ids.length]
  for (let i = 0; i < 500; i++) {
    move(t, pick(), pick())
    validate(t)
    assert.equal(indexTree(t).ids.length, ids.length)
  }
})
