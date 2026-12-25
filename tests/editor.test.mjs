import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyLink,
  applyTextEdit,
  diffText,
  insertDateMark,
  insertReference,
  mergeRichText,
  reconcileReferences,
  safeHref,
  setFormat,
  splitRichText,
  toggleFormat,
} from '../src/editor/richText.ts'
import { TYPING_IDLE_MS, TypingGroupTracker } from '../src/editor/typing.ts'

const node = (id, text) => ({
  id,
  text: { text, marks: [] },
  note: { text: '', marks: [] },
  completedAt: null,
  layoutMode: 'list',
})

test('formatting toggles, overlaps, and splits marks across UTF-16 ranges', () => {
  const doc = { text: 'Alpha Beta', marks: [] }
  const bold = toggleFormat(doc, 'bold', 0, 5)
  assert.deepEqual(bold.marks, [{ kind: 'bold', start: 0, end: 5 }])
  const overlap = toggleFormat(bold, 'italic', 2, 8)
  assert.deepEqual(overlap.marks, [
    { kind: 'bold', start: 0, end: 5 },
    { kind: 'italic', start: 2, end: 8 },
  ])
  const split = toggleFormat(overlap, 'bold', 2, 4)
  assert.deepEqual(split.marks.filter(mark => mark.kind === 'bold'), [
    { kind: 'bold', start: 0, end: 2 },
    { kind: 'bold', start: 4, end: 5 },
  ])
  const merged = toggleFormat(split, 'bold', 0, 5)
  assert.deepEqual(merged.marks.filter(mark => mark.kind === 'bold'), [{ kind: 'bold', start: 0, end: 5 }])
  const off = toggleFormat(merged, 'bold', 0, 5)
  assert.deepEqual(off.marks.filter(mark => mark.kind === 'bold'), [])

  const emoji = { text: 'A😀 Beta', marks: [{ kind: 'bold', start: 4, end: 8 }] }
  assert.deepEqual(applyTextEdit(emoji, 'XA😀 Beta').marks, [{ kind: 'bold', start: 5, end: 9 }])
  assert.deepEqual(applyTextEdit(emoji, 'A😀 BeZta').marks, [{ kind: 'bold', start: 4, end: 9 }])
  assert.deepEqual(applyTextEdit(emoji, 'A😀 BetaX').marks, [{ kind: 'bold', start: 4, end: 8 }])
})

test('link marks validate safe protocols and unlink cleanly', () => {
  assert.equal(safeHref('https://example.com'), 'https://example.com')
  assert.equal(safeHref('example.com/path'), 'https://example.com/path')
  assert.equal(safeHref('mailto:team@example.com'), 'mailto:team@example.com')
  assert.equal(safeHref('javascript:alert(1)'), null)
  assert.equal(safeHref('data:text/html,hi'), null)
  assert.equal(safeHref('//evil.example'), null)
  const doc = { text: 'Alpha Beta', marks: [] }
  assert.equal(applyLink(doc, 0, 5, 'javascript:alert(1)'), null)
  const linked = applyLink(doc, 0, 5, 'https://example.com')
  assert.deepEqual(linked.marks, [{ kind: 'link', start: 0, end: 5, href: 'https://example.com' }])
  const unlinked = applyLink(linked, 0, 5, null)
  assert.equal(unlinked.marks.length, 0)
})

test('references cover raw delimiters with stable target ids and shift with edits', () => {
  const target = node('n_target', 'Target')
  const source = node('n_source', 'Source')
  const resolved = reconcileReferences({ text: 'See [[Target]]', marks: [] }, [target, source])
  assert.deepEqual(resolved.marks, [{ kind: 'reference', start: 4, end: 14, target: 'n_target' }])
  const inserted = insertReference({ text: 'See [[', marks: [] }, 4, 6, 'n_target', 'Target')
  assert.equal(inserted.doc.text, 'See [[Target]]')
  assert.equal(inserted.caret, 14)
  assert.deepEqual(inserted.doc.marks, [{ kind: 'reference', start: 4, end: 14, target: 'n_target' }])
  const shifted = applyTextEdit(inserted.doc, 'Hi! See [[Target]]')
  assert.deepEqual(shifted.marks, [{ kind: 'reference', start: 8, end: 18, target: 'n_target' }])
  const broken = applyTextEdit(inserted.doc, 'See [[Target')
  assert.deepEqual(broken.marks, [])
})

test('splitRichText slices text and clips marks into both sides', () => {
  const doc = { text: 'Hello World', marks: [{ kind: 'bold', start: 0, end: 8 }, { kind: 'italic', start: 6, end: 11 }] }
  const [left, right] = splitRichText(doc, 5)
  assert.equal(left.text, 'Hello')
  assert.equal(right.text, ' World')
  assert.deepEqual(left.marks, [{ kind: 'bold', start: 0, end: 5 }])
  assert.deepEqual(right.marks, [
    { kind: 'bold', start: 0, end: 3 },
    { kind: 'italic', start: 1, end: 6 },
  ])
})

test('text diff reports UTF-16 offsets', () => {
  const diff = diffText('A😀Beta', 'A😀X Beta')
  assert.deepEqual(diff, { start: 3, oldEnd: 3, newEnd: 5 })
})

test('typing groups share contiguous edits and break on idle or command boundaries', () => {
  let now = 0
  let next = 0
  const tracker = new TypingGroupTracker({ now: () => now, makeId: () => 'g' + (++next) })
  const first = tracker.next('node', 'text')
  now += 400
  assert.equal(tracker.next('node', 'text'), first)
  now += TYPING_IDLE_MS + 1
  const afterIdle = tracker.next('node', 'text')
  assert.notEqual(afterIdle, first)
  assert.notEqual(tracker.next('node', 'note'), afterIdle)
  tracker.boundary()
  assert.notEqual(tracker.next('node', 'note'), afterIdle)
})

test('splitRichText drops split atomic marks while keeping intact atomic marks and splitting formatting marks', () => {
  const doc = {
    text: 'Meet 2026-12-25 [[Target]] #tag @bob',
    marks: [
      { kind: 'bold', start: 0, end: 15 },
      { kind: 'date', start: 5, end: 15, date: '2026-12-25' },
      { kind: 'reference', start: 16, end: 26, target: 'n_target' },
      { kind: 'tag', start: 27, end: 31, value: 'tag' },
      { kind: 'mention', start: 32, end: 36, value: 'bob' },
    ],
  }
  // Split inside the date mark (offset 10 -> "Meet 2026-" | "12-25 [[Target]] #tag @bob")
  const [leftDate, rightDate] = splitRichText(doc, 10)
  assert.equal(leftDate.marks.some(m => m.kind === 'date'), false)
  assert.equal(rightDate.marks.some(m => m.kind === 'date'), false)
  assert.deepEqual(leftDate.marks, [{ kind: 'bold', start: 0, end: 10 }])
  assert.equal(rightDate.marks.some(m => m.kind === 'reference' && m.start === 6 && m.end === 16), true)
  assert.equal(rightDate.marks.some(m => m.kind === 'tag' && m.start === 17 && m.end === 21), true)
  assert.equal(rightDate.marks.some(m => m.kind === 'mention' && m.start === 22 && m.end === 26), true)

  // Split inside the reference mark (offset 20)
  const [leftRef, rightRef] = splitRichText(doc, 20)
  assert.equal(leftRef.marks.some(m => m.kind === 'date' && m.start === 5 && m.end === 15), true)
  assert.equal(leftRef.marks.some(m => m.kind === 'reference'), false)
  assert.equal(rightRef.marks.some(m => m.kind === 'reference'), false)

  // Split inside #tag (offset 29) and @mention (offset 34)
  const [leftTag, rightTag] = splitRichText(doc, 29)
  assert.equal(leftTag.marks.some(m => m.kind === 'tag'), false)
  assert.equal(rightTag.marks.some(m => m.kind === 'tag'), false)
  const [leftMention, rightMention] = splitRichText(doc, 34)
  assert.equal(leftMention.marks.some(m => m.kind === 'mention'), false)
  assert.equal(rightMention.marks.some(m => m.kind === 'mention'), false)
})

test('safeHref rejects empty mailto and ASCII control characters', () => {
  assert.equal(safeHref('mailto:'), null)
  assert.equal(safeHref('mailto:   '), null)
  assert.equal(safeHref('https://example.com/\x00evil'), null)
  assert.equal(safeHref('https://example.com/\nfoo'), null)
  assert.equal(safeHref('https://example.com/\x7fbar'), null)
  assert.equal(safeHref('mailto:hello@onelist.app'), 'mailto:hello@onelist.app')
})

test('applyTextEdit and diffText anchor duplicate-character edits accurately', () => {
  const doc = { text: 'ab', marks: [{ kind: 'bold', start: 0, end: 2 }] }
  // Without anchor, diffText('ab', 'aab') matches prefix 'a' and reports insertion at 1;
  // with anchor { start: 0, end: 0 }, insertion is anchored at 0 so bold shifts to [1, 3].
  assert.deepEqual(diffText('ab', 'aab', { start: 0, end: 0 }), { start: 0, oldEnd: 0, newEnd: 1 })
  const edited = applyTextEdit(doc, 'aab', { start: 0, end: 0 })
  assert.deepEqual(edited.marks, [{ kind: 'bold', start: 1, end: 3 }])

  // Backspace anchor at offset 1 of 'aab' removes index 0, shifting bold [1, 3] back to [0, 2]
  const backspaced = applyTextEdit(edited, 'ab', { start: 1, end: 1 })
  assert.deepEqual(backspaced.marks, [{ kind: 'bold', start: 0, end: 2 }])

  // setFormat explicitly disables or enables without flipping unexpectedly
  const unbolded = setFormat(edited, 'bold', 0, 1, false)
  assert.deepEqual(unbolded.marks, [{ kind: 'bold', start: 1, end: 3 }])
  const rebolded = setFormat(unbolded, 'bold', 0, 1, true)
  assert.deepEqual(rebolded.marks, [{ kind: 'bold', start: 0, end: 3 }])
})

test('insertDateMark preserves leading space after non-whitespace and mergeRichText shifts marks', () => {
  const doc = { text: 'Call Bob', marks: [] }
  const inserted = insertDateMark(doc, 8, 8, '2026-12-25')
  assert.equal(inserted.doc.text, 'Call Bob 2026-12-25 ')
  assert.deepEqual(inserted.doc.marks, [{ kind: 'date', start: 9, end: 19, date: '2026-12-25' }])

  const merged = mergeRichText(
    { text: 'Hello ', marks: [{ kind: 'bold', start: 0, end: 5 }] },
    { text: 'World', marks: [{ kind: 'italic', start: 0, end: 5 }] },
  )
  assert.equal(merged.text, 'Hello World')
  assert.deepEqual(merged.marks, [
    { kind: 'bold', start: 0, end: 5 },
    { kind: 'italic', start: 6, end: 11 },
  ])
})
