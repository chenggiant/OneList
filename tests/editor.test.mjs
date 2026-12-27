import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import {
  activeColorInRange,
  applyInlineMarkdownTrigger,
  applyInternalLink,
  applyLink,
  applyTextEdit,
  diffText,
  hasActiveFormat,
  insertDateMark,
  insertExternalLink,
  insertReference,
  mergeRichText,
  normalizeMarks,
  parseDeepLinkPlacementId,
  parseExternalUrl,
  parseInternalLinkTarget,
  reconcileExternalLinks,
  reconcileReferences,
  reformatDocDates,
  replaceDateMark,
  replaceLinkLabel,
  safeHref,
  setFormat,
  setTextColor,
  splitRichText,
  TEXT_COLORS,
  toggleFormat,
} from '../src/editor/richText.ts'
import { computeNumberedIndices } from '../src/derived.ts'
import { TYPING_IDLE_MS, TypingGroupTracker } from '../src/editor/typing.ts'
import {
  hasStructuredMarkdown,
  parseHtmlPaste,
  parseInlineMarkdown,
  parseMarkdownPaste,
} from '../src/editor/pasteParser.ts'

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

test('clean internal links replace brackets, add trailing space, survive edits, and support legacy [[Title]]', () => {
  const target = node('n_target', 'Target')
  const source = node('n_source', 'Source')
  const resolved = reconcileReferences({ text: 'See [[Target]]', marks: [] }, [target, source])
  assert.deepEqual(resolved.marks, [{ kind: 'reference', start: 4, end: 14, target: 'n_target' }])
  const brokenLegacy = applyTextEdit(resolved, 'See [[Target')
  assert.deepEqual(brokenLegacy.marks, [])

  const inserted = insertReference({ text: 'See [[]]', marks: [] }, 4, 8, 'n_target', 'Target')
  assert.equal(inserted.doc.text, 'See Target ')
  assert.equal(inserted.caret, 11)
  assert.deepEqual(inserted.doc.marks, [{ kind: 'reference', start: 4, end: 10, target: 'n_target' }])

  const shifted = applyTextEdit(inserted.doc, 'Hi! See Target ')
  assert.deepEqual(shifted.marks, [{ kind: 'reference', start: 8, end: 14, target: 'n_target' }])

  const typingAfter = applyTextEdit(inserted.doc, 'See Target more', { start: 11, end: 11 })
  assert.deepEqual(typingAfter.marks, [{ kind: 'reference', start: 4, end: 10, target: 'n_target' }])

  const editedInside = applyTextEdit(inserted.doc, 'See Targe ', { start: 10, end: 10 })
  assert.deepEqual(editedInside.marks, [{ kind: 'reference', start: 4, end: 9, target: 'n_target' }])

  const deletedAll = applyTextEdit(inserted.doc, 'See  ', { start: 4, end: 10 })
  assert.deepEqual(deletedAll.marks, [])
})

test('parseInternalLinkTarget and reconcileReferences recognize same-origin internal URLs only', () => {
  const target = node('n_target', 'Target')
  const placements = new Map([
    ['p_target', { id: 'p_target', parentPlacementId: 'home', nodeId: 'n_target', childEdgeId: null, kind: 'mirror', rank: 'a', collapsed: false }],
  ])
  assert.deepEqual(
    parseInternalLinkTarget('http://127.0.0.1:5173/#/p_target', placements, 'http://127.0.0.1:5173'),
    { placementId: 'p_target', nodeId: 'n_target' },
  )
  assert.deepEqual(
    parseInternalLinkTarget('#/p_target', placements, 'http://127.0.0.1:5173'),
    { placementId: 'p_target', nodeId: 'n_target' },
  )
  assert.equal(
    parseInternalLinkTarget('https://other.example/#/p_target', placements, 'http://127.0.0.1:5173'),
    null,
  )
  assert.equal(
    parseInternalLinkTarget('http://127.0.0.1:5173/#/missing', placements, 'http://127.0.0.1:5173'),
    null,
  )

  const doc = reconcileReferences(
    { text: 'Check http://127.0.0.1:5173/#/p_target. External https://other.example/#/p_target', marks: [] },
    [target],
    placements,
    'http://127.0.0.1:5173',
  )
  assert.deepEqual(doc.marks, [{ kind: 'reference', start: 6, end: 38, target: 'n_target' }])

  const manual = applyInternalLink({ text: 'Open Target here', marks: [] }, 5, 11, 'n_target')
  assert.deepEqual(manual.marks, [{ kind: 'reference', start: 5, end: 11, target: 'n_target' }])
})

test('external URL detection, insertExternalLink, replaceLinkLabel, and reconcileExternalLinks', () => {
  assert.equal(parseExternalUrl('https://www.youtube.com/watch?v=DGI4vucR71w&list=PLPRcF5HR02_U&index=19'), 'https://www.youtube.com/watch?v=DGI4vucR71w&list=PLPRcF5HR02_U&index=19')
  assert.equal(parseExternalUrl('example.com'), null)
  assert.equal(parseExternalUrl('https://example.com hello'), null)
  assert.equal(parseExternalUrl('javascript:alert(1)'), null)

  const inserted = insertExternalLink({ text: 'Watch ', marks: [] }, 6, 6, 'https://youtu.be/abc')
  assert.equal(inserted.doc.text, 'Watch https://youtu.be/abc ')
  assert.equal(inserted.caret, 27)
  assert.deepEqual(inserted.doc.marks, [{ kind: 'link', start: 6, end: 26, href: 'https://youtu.be/abc' }])

  const withBold = {
    text: 'Watch https://youtu.be/abc now',
    marks: [
      { kind: 'link', start: 6, end: 26, href: 'https://youtu.be/abc' },
      { kind: 'bold', start: 27, end: 30 },
    ],
  }
  const upgraded = replaceLinkLabel(withBold, 'https://youtu.be/abc', 'https://youtu.be/abc', 'Stanford AI')
  assert.ok(upgraded)
  assert.equal(upgraded.doc.text, 'Watch Stanford AI now')
  assert.deepEqual(upgraded.doc.marks, [
    { kind: 'link', start: 6, end: 17, href: 'https://youtu.be/abc' },
    { kind: 'bold', start: 18, end: 21 },
  ])
  assert.equal(replaceLinkLabel(upgraded.doc, 'https://youtu.be/abc', 'https://youtu.be/abc', 'Other'), null)

  const placements = new Map([
    ['p_target', { id: 'p_target', parentPlacementId: 'home', nodeId: 'n_target', childEdgeId: null, kind: 'mirror', rank: 'a', collapsed: false }],
  ])
  const scanned = reconcileExternalLinks(
    { text: 'Wiki https://en.wikipedia.org/wiki/Agent_(AI). Internal http://127.0.0.1:5173/#/p_target and https://example.com ', marks: [] },
    placements,
    'http://127.0.0.1:5173',
    { onlyBeforeOffset: 112 },
  )
  assert.equal(scanned.added.length, 1)
  assert.equal(scanned.added[0].href, 'https://en.wikipedia.org/wiki/Agent_(AI)')
  assert.deepEqual(scanned.doc.marks, [
    { kind: 'link', start: 5, end: 45, href: 'https://en.wikipedia.org/wiki/Agent_(AI)' },
  ])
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

test('slashQuery allows digits and hyphens for commands like /h1, /h2, /h3, /1, /heading 1', () => {
  const source = readFileSync(new URL('../src/editor/PlainTextEditor.tsx', import.meta.url), 'utf8')
  const fnMatch = /export function slashQuery\([\s\S]*?\n\}/.exec(source)
  assert.ok(fnMatch, 'slashQuery export not found in PlainTextEditor.tsx')
  const transpiled = ts.transpileModule(fnMatch[0].replace(/^export /, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText
  const slashQuery = new Function(`${transpiled}\nreturn slashQuery`)()

  assert.deepEqual(slashQuery('/', 1), { tokenStart: 0, tokenEnd: 1, query: '' })
  assert.deepEqual(slashQuery('/h1', 3), { tokenStart: 0, tokenEnd: 3, query: 'h1' })
  assert.deepEqual(slashQuery('Plan /h2', 8), { tokenStart: 5, tokenEnd: 8, query: 'h2' })
  assert.deepEqual(slashQuery('/h3', 3), { tokenStart: 0, tokenEnd: 3, query: 'h3' })
  assert.deepEqual(slashQuery('/1', 2), { tokenStart: 0, tokenEnd: 2, query: '1' })
  assert.deepEqual(slashQuery('/heading 1', 10), { tokenStart: 0, tokenEnd: 10, query: 'heading 1' })
  assert.deepEqual(slashQuery('/to-do', 6), { tokenStart: 0, tokenEnd: 6, query: 'to-do' })
  assert.equal(slashQuery('https://example.com/h1', 22), null)
  assert.equal(slashQuery('1/2', 3), null)
})

test('strike format toggles, splits, merges, and shifts across edits', () => {
  const doc = { text: 'Ship legacy endpoint', marks: [] }
  const struck = toggleFormat(doc, 'strike', 5, 11)
  assert.deepEqual(struck.marks, [{ kind: 'strike', start: 5, end: 11 }])
  assert.equal(hasActiveFormat(struck, 'strike', 5, 11), true)
  assert.equal(hasActiveFormat(struck, 'strike', 0, 11), false)

  const [left, right] = splitRichText(struck, 8)
  assert.deepEqual(left.marks, [{ kind: 'strike', start: 5, end: 8 }])
  assert.deepEqual(right.marks, [{ kind: 'strike', start: 0, end: 3 }])

  const merged = mergeRichText(left, right)
  assert.deepEqual(merged.marks, [{ kind: 'strike', start: 5, end: 11 }])

  const edited = applyTextEdit(struck, 'Ship old legacy endpoint', { start: 5, end: 5 })
  assert.deepEqual(edited.marks, [{ kind: 'strike', start: 9, end: 15 }])

  const off = toggleFormat(struck, 'strike', 5, 11)
  assert.deepEqual(off.marks, [])
})

test('TEXT_COLORS, setTextColor, activeColorInRange, normalizeMarks, split, and merge', () => {
  assert.deepEqual(
    TEXT_COLORS.map(c => c.id),
    ['red', 'orange', 'yellow', 'green', 'teal', 'sky', 'blue', 'purple', 'pink', 'gray'],
  )

  const doc = { text: 'Meet with sales team today', marks: [] }
  const red = setTextColor(doc, 'color', 10, 20, 'red')
  assert.deepEqual(red.marks, [{ kind: 'color', start: 10, end: 20, color: 'red' }])
  assert.equal(activeColorInRange(red, 'color', 10, 20), 'red')
  assert.equal(activeColorInRange(red, 'color', 12, 18), 'red')
  assert.equal(activeColorInRange(red, 'color', 8, 20), null)
  assert.equal(activeColorInRange(red, 'highlight', 10, 20), null)

  // Highlight coexists with text color
  const both = setTextColor(red, 'highlight', 10, 20, 'yellow')
  assert.equal(activeColorInRange(both, 'color', 10, 20), 'red')
  assert.equal(activeColorInRange(both, 'highlight', 10, 20), 'yellow')

  // Overlapping color change subtracts previous color cleanly
  const replacedMid = setTextColor(both, 'color', 13, 17, 'blue')
  assert.deepEqual(
    replacedMid.marks.filter(m => m.kind === 'color'),
    [
      { kind: 'color', start: 10, end: 13, color: 'red' },
      { kind: 'color', start: 13, end: 17, color: 'blue' },
      { kind: 'color', start: 17, end: 20, color: 'red' },
    ],
  )
  assert.equal(activeColorInRange(replacedMid, 'color', 10, 20), null)
  assert.equal(activeColorInRange(replacedMid, 'color', 13, 17), 'blue')

  // Adjacent identical color ranges merge automatically in normalizeMarks and mergeRichText
  const mergedAdjacent = normalizeMarks(
    [
      { kind: 'color', start: 0, end: 4, color: 'green' },
      { kind: 'color', start: 4, end: 9, color: 'green' },
      { kind: 'highlight', start: 0, end: 3, color: 'sky' },
      { kind: 'highlight', start: 3, end: 6, color: 'sky' },
    ],
    20,
  )
  assert.deepEqual(mergedAdjacent, [
    { kind: 'highlight', start: 0, end: 6, color: 'sky' },
    { kind: 'color', start: 0, end: 9, color: 'green' },
  ])

  const [left, right] = splitRichText(both, 15)
  assert.deepEqual(left.marks, [
    { kind: 'color', start: 10, end: 15, color: 'red' },
    { kind: 'highlight', start: 10, end: 15, color: 'yellow' },
  ])
  assert.deepEqual(right.marks, [
    { kind: 'color', start: 0, end: 5, color: 'red' },
    { kind: 'highlight', start: 0, end: 5, color: 'yellow' },
  ])
  const rejoined = mergeRichText(left, right)
  assert.deepEqual(rejoined.marks, [
    { kind: 'color', start: 10, end: 20, color: 'red' },
    { kind: 'highlight', start: 10, end: 20, color: 'yellow' },
  ])

  // Clearing color only removes that channel
  const clearedText = setTextColor(both, 'color', 10, 20, null)
  assert.deepEqual(clearedText.marks, [{ kind: 'highlight', start: 10, end: 20, color: 'yellow' }])
})

test('applyInlineMarkdownTrigger converts bold, italic, strike, code, and safe links', () => {
  // Bold
  const bold = applyInlineMarkdownTrigger({ text: 'Make **bold**', marks: [] }, 13)
  assert.ok(bold)
  assert.equal(bold.doc.text, 'Make bold')
  assert.equal(bold.caret, 9)
  assert.deepEqual(bold.doc.marks, [{ kind: 'bold', start: 5, end: 9 }])

  // Partial bold (**bold*) must NOT prematurely trigger italic
  assert.equal(applyInlineMarkdownTrigger({ text: 'Make **bold*', marks: [] }, 12), null)

  // Italic
  const italic = applyInlineMarkdownTrigger({ text: 'Use *italic* here', marks: [{ kind: 'bold', start: 13, end: 17 }] }, 12)
  assert.ok(italic)
  assert.equal(italic.doc.text, 'Use italic here')
  assert.equal(italic.caret, 10)
  assert.deepEqual(italic.doc.marks, [
    { kind: 'italic', start: 4, end: 10 },
    { kind: 'bold', start: 11, end: 15 },
  ])

  // Math spacing should not trigger italic
  assert.equal(applyInlineMarkdownTrigger({ text: '2 * 3 *', marks: [] }, 7), null)

  // Strikethrough
  const strike = applyInlineMarkdownTrigger({ text: 'Remove ~~old~~', marks: [] }, 14)
  assert.ok(strike)
  assert.equal(strike.doc.text, 'Remove old')
  assert.equal(strike.caret, 10)
  assert.deepEqual(strike.doc.marks, [{ kind: 'strike', start: 7, end: 10 }])

  // Inline code
  const code = applyInlineMarkdownTrigger({ text: 'Run `npm test`', marks: [] }, 14)
  assert.ok(code)
  assert.equal(code.doc.text, 'Run npm test')
  assert.equal(code.caret, 12)
  assert.deepEqual(code.doc.marks, [{ kind: 'code', start: 4, end: 12 }])

  // Triple backtick must not trigger inline code
  assert.equal(applyInlineMarkdownTrigger({ text: '```', marks: [] }, 3), null)

  // Link with safe URL (and balanced parens)
  const link = applyInlineMarkdownTrigger({ text: 'Read [Docs](https://en.wikipedia.org/wiki/Agent_(AI)) now', marks: [] }, 53)
  assert.ok(link)
  assert.equal(link.doc.text, 'Read Docs now')
  assert.equal(link.caret, 9)
  assert.deepEqual(link.doc.marks, [
    { kind: 'link', start: 5, end: 9, href: 'https://en.wikipedia.org/wiki/Agent_(AI)' },
  ])

  // Unsafe link rejected
  assert.equal(applyInlineMarkdownTrigger({ text: '[xss](javascript:alert(1))', marks: [] }, 26), null)

  // Escaped delimiters ignored
  assert.equal(applyInlineMarkdownTrigger({ text: 'Keep \\*literal\\*', marks: [] }, 16), null)

  // Inside existing code mark ignored
  assert.equal(
    applyInlineMarkdownTrigger({ text: '**code**', marks: [{ kind: 'code', start: 0, end: 8 }] }, 8),
    null,
  )
})

test('computeNumberedIndices handles contiguous runs, breaks, nesting, and independent parents', () => {
  const row = (id, parentPlacementId, layoutMode, depth = 0) => ({
    depth,
    placement: {
      id,
      parentPlacementId,
      nodeId: `n_${id}`,
      childEdgeId: null,
      kind: 'edge',
      rank: id,
      collapsed: false,
    },
    node: {
      id: `n_${id}`,
      text: { text: id, marks: [] },
      note: { text: '', marks: [] },
      completedAt: null,
      layoutMode,
    },
  })

  const rows = [
    row('a', 'root', 'numbered', 0),
    row('a1', 'a', 'numbered', 1),
    row('a2', 'a', 'numbered', 1),
    row('b', 'root', 'numbered', 0),
    row('break', 'root', 'list', 0),
    row('c', 'root', 'numbered', 0),
    row('d', 'root', 'numbered', 0),
    row('t', 'root', 'todo', 0),
    row('e', 'root', 'numbered', 0),
  ]

  const indices = computeNumberedIndices(rows)
  assert.equal(indices.get('a'), 1)
  assert.equal(indices.get('a1'), 1)
  assert.equal(indices.get('a2'), 2)
  assert.equal(indices.get('b'), 2)
  assert.equal(indices.has('break'), false)
  assert.equal(indices.get('c'), 1)
  assert.equal(indices.get('d'), 2)
  assert.equal(indices.has('t'), false)
  assert.equal(indices.get('e'), 1)
})

test('parseMarkdownPaste handles headings, todos, numbered, quotes, dividers, fenced code blocks, nested indents, and inline marks', () => {
  const md = [
    '# Heading 1',
    '## Heading 2',
    '### Heading 3',
    '- [ ] Unchecked task with **bold** and *italic*',
    '- [x] Checked task with ~~old~~ and `code`',
    '  - Nested child with ***bold italic*** and [Docs](https://example.com/docs)',
    '    - Deep child',
    '1. First ordered item',
    '2. Second ordered item',
    '> Wise quote with [bad](javascript:alert(1)) link',
    '---',
    '```ts',
    'const x = 1',
    'console.log(x)',
    '```',
  ].join('\n')

  const items = parseMarkdownPaste(md)
  assert.equal(items.length, 12)

  assert.equal(items[0].layoutMode, 'h1')
  assert.equal(items[0].text.text, 'Heading 1')
  assert.equal(items[0].indent, 0)

  assert.equal(items[1].layoutMode, 'h2')
  assert.equal(items[1].text.text, 'Heading 2')

  assert.equal(items[2].layoutMode, 'h3')
  assert.equal(items[2].text.text, 'Heading 3')

  assert.equal(items[3].layoutMode, 'todo')
  assert.equal(items[3].completed, false)
  assert.equal(items[3].text.text, 'Unchecked task with bold and italic')
  assert.deepEqual(items[3].text.marks, [
    { kind: 'bold', start: 20, end: 24 },
    { kind: 'italic', start: 29, end: 35 },
  ])

  assert.equal(items[4].layoutMode, 'todo')
  assert.equal(items[4].completed, true)
  assert.equal(items[4].text.text, 'Checked task with old and code')
  assert.deepEqual(items[4].text.marks, [
    { kind: 'strike', start: 18, end: 21 },
    { kind: 'code', start: 26, end: 30 },
  ])

  assert.equal(items[5].layoutMode, 'list')
  assert.equal(items[5].indent, 1)
  assert.equal(items[5].text.text, 'Nested child with bold italic and Docs')
  assert.deepEqual(items[5].text.marks, [
    { kind: 'bold', start: 18, end: 29 },
    { kind: 'italic', start: 18, end: 29 },
    { kind: 'link', start: 34, end: 38, href: 'https://example.com/docs' },
  ])

  assert.equal(items[6].layoutMode, 'list')
  assert.equal(items[6].indent, 2)
  assert.equal(items[6].text.text, 'Deep child')

  assert.equal(items[7].layoutMode, 'numbered')
  assert.equal(items[7].indent, 0)
  assert.equal(items[7].text.text, 'First ordered item')

  assert.equal(items[8].layoutMode, 'numbered')
  assert.equal(items[8].text.text, 'Second ordered item')

  // Unsafe javascript: href is stripped while label text remains
  assert.equal(items[9].layoutMode, 'quote')
  assert.equal(items[9].text.text, 'Wise quote with bad link')
  assert.deepEqual(items[9].text.marks, [])

  assert.equal(items[10].layoutMode, 'divider')
  assert.equal(items[10].text.text, '')

  assert.equal(items[11].layoutMode, 'code')
  assert.equal(items[11].text.text, 'const x = 1\nconsole.log(x)')
  assert.deepEqual(items[11].text.marks, [])
})

test('parseInlineMarkdown preserves snake_case identifiers and escaped punctuation', () => {
  const snake = parseInlineMarkdown('Keep user_name and user_email intact, _italic_ works')
  assert.equal(snake.text, 'Keep user_name and user_email intact, italic works')
  assert.deepEqual(snake.marks, [{ kind: 'italic', start: 38, end: 44 }])

  const escaped = parseInlineMarkdown('Literal \\*stars\\* and `code *raw*`')
  assert.equal(escaped.text, 'Literal *stars* and code *raw*')
  assert.deepEqual(escaped.marks, [{ kind: 'code', start: 20, end: 30 }])

  assert.equal(hasStructuredMarkdown('plain text without formatting'), false)
  assert.equal(hasStructuredMarkdown('keep user_name literal'), false)
  assert.equal(hasStructuredMarkdown('**bold** text'), true)
  assert.equal(hasStructuredMarkdown('# Heading'), true)
  assert.equal(hasStructuredMarkdown('Line 1\nLine 2'), true)
})

test('parseHtmlPaste converts headings, lists, inline styles, links, code blocks, quotes, dividers, checkboxes, and strips scripts', () => {
  const html = `
    <script>alert('xss')</script>
    <style>.bad { color: red; }</style>
    <h1>Project Title</h1>
    <p><b>Hello</b> <em>world</em> <u>under</u> <del>gone</del> <code>fn()</code> <a href="https://example.com">Site</a> <a href="javascript:evil()">Nope</a></p>
    <blockquote><p>Quoted line</p></blockquote>
    <hr />
    <pre><code>line 1\nline 2</code></pre>
    <ul>
      <li>Parent item
        <ul>
          <li>Nested child</li>
        </ul>
      </li>
      <li><input type="checkbox" checked />Done task</li>
      <li><input type="checkbox" />Open task</li>
    </ul>
    <ol>
      <li>Step one</li>
      <li>Step two</li>
    </ol>
  `
  const items = parseHtmlPaste(html)
  assert.equal(items.length, 11)

  assert.equal(items[0].layoutMode, 'h1')
  assert.equal(items[0].text.text, 'Project Title')

  assert.equal(items[1].layoutMode, 'list')
  assert.equal(items[1].text.text, 'Hello world under gone fn() Site Nope')
  assert.deepEqual(items[1].text.marks, [
    { kind: 'bold', start: 0, end: 5 },
    { kind: 'italic', start: 6, end: 11 },
    { kind: 'underline', start: 12, end: 17 },
    { kind: 'strike', start: 18, end: 22 },
    { kind: 'code', start: 23, end: 27 },
    { kind: 'link', start: 28, end: 32, href: 'https://example.com' },
  ])

  assert.equal(items[2].layoutMode, 'quote')
  assert.equal(items[2].text.text, 'Quoted line')

  assert.equal(items[3].layoutMode, 'divider')
  assert.equal(items[3].text.text, '')

  assert.equal(items[4].layoutMode, 'code')
  assert.equal(items[4].text.text, 'line 1\nline 2')

  assert.equal(items[5].layoutMode, 'list')
  assert.equal(items[5].indent, 0)
  assert.equal(items[5].text.text, 'Parent item')

  assert.equal(items[6].layoutMode, 'list')
  assert.equal(items[6].indent, 1)
  assert.equal(items[6].text.text, 'Nested child')

  assert.equal(items[7].layoutMode, 'todo')
  assert.equal(items[7].completed, true)
  assert.equal(items[7].text.text, 'Done task')

  assert.equal(items[8].layoutMode, 'todo')
  assert.equal(items[8].completed, false)
  assert.equal(items[8].text.text, 'Open task')

  assert.equal(items[9].layoutMode, 'numbered')
  assert.equal(items[9].text.text, 'Step one')

  assert.equal(items[10].layoutMode, 'numbered')
  assert.equal(items[10].text.text, 'Step two')
})

test('parseHtmlPaste handles inline style attributes and <br> line splits', () => {
  const html = '<p><span style="font-weight: 700; font-style: italic">Styled</span><br><span style="text-decoration: underline line-through">Both</span></p>'
  const items = parseHtmlPaste(html)
  assert.equal(items.length, 2)
  assert.equal(items[0].text.text, 'Styled')
  assert.deepEqual(items[0].text.marks, [
    { kind: 'bold', start: 0, end: 6 },
    { kind: 'italic', start: 0, end: 6 },
  ])
  assert.equal(items[1].text.text, 'Both')
  assert.deepEqual(items[1].text.marks, [
    { kind: 'strike', start: 0, end: 4 },
    { kind: 'underline', start: 0, end: 4 },
  ])
})

test('custom dateFormat works across insertDateMark, reformatDocDates, and applyTextEdit', () => {
  const inserted = insertDateMark({ text: 'Ship ', marks: [] }, 5, 5, '2026-12-25', undefined, 'MMM D, YYYY')
  assert.equal(inserted.doc.text, 'Ship Dec 25, 2026 ')
  assert.deepEqual(inserted.doc.marks, [{ kind: 'date', start: 5, end: 17, date: '2026-12-25' }])

  // Editing outside the formatted date preserves the date mark
  const editedOutside = applyTextEdit(inserted.doc, 'Launch Dec 25, 2026 ', { start: 0, end: 4 }, 'MMM D, YYYY')
  assert.deepEqual(editedOutside.marks, [{ kind: 'date', start: 7, end: 19, date: '2026-12-25' }])

  // Editing inside the formatted date drops the date mark
  const editedInside = applyTextEdit(editedOutside, 'Launch Dec 25, 202 ', { start: 18, end: 19 }, 'MMM D, YYYY')
  assert.deepEqual(editedInside.marks, [])

  // reformatDocDates updates all date marks live when dateFormat changes
  const reformatted = reformatDocDates(editedOutside, 'DD/MM/YYYY')
  assert.equal(reformatted.text, 'Launch 25/12/2026 ')
  assert.deepEqual(reformatted.marks, [{ kind: 'date', start: 7, end: 17, date: '2026-12-25' }])

  // replaceDateMark respects custom format too
  const replaced = replaceDateMark(reformatted, reformatted.marks[0], '2026-12-31', undefined, 'ddd, MMM D, YYYY')
  assert.equal(replaced.doc.text, 'Launch Thu, Dec 31, 2026 ')
  assert.deepEqual(replaced.doc.marks, [{ kind: 'date', start: 7, end: 24, date: '2026-12-31' }])
})

test('Wave 5 date time-of-day marks and custom protocol deep links (onelist://, workflowy://)', () => {
  // Date marks with time & reformatting between 24h and 12h
  const withTime = insertDateMark(
    { text: 'Call ', marks: [] },
    5,
    5,
    '2026-12-25',
    undefined,
    'YYYY-MM-DD',
    '14:30',
    undefined,
    '24h',
  )
  assert.equal(withTime.doc.text, 'Call 2026-12-25 14:30 ')
  assert.deepEqual(withTime.doc.marks, [{ kind: 'date', start: 5, end: 21, date: '2026-12-25', time: '14:30' }])

  const reformatted12h = reformatDocDates(withTime.doc, 'YYYY-MM-DD', '12h')
  assert.equal(reformatted12h.text, 'Call 2026-12-25 2:30 PM ')
  assert.deepEqual(reformatted12h.marks, [{ kind: 'date', start: 5, end: 23, date: '2026-12-25', time: '14:30' }])

  // Deep link protocol allowlist & parser
  assert.equal(safeHref('onelist://node/abc-123'), 'onelist://node/abc-123')
  assert.equal(safeHref('workflowy://#/xyz-789'), 'workflowy://#/xyz-789')
  assert.equal(safeHref('javascript:alert(1)'), null)
  assert.equal(safeHref('data:text/html,hi'), null)
  assert.equal(safeHref('vbscript:msgbox(1)'), null)

  assert.equal(parseDeepLinkPlacementId('onelist://node/abc-123'), 'abc-123')
  assert.equal(parseDeepLinkPlacementId('workflowy://#/xyz-789'), 'xyz-789')
  assert.equal(parseDeepLinkPlacementId('https://example.com/#/abc'), null)

  const autoLinked = reconcileExternalLinks({ text: 'Open onelist://node/p-42 now', marks: [] })
  assert.equal(autoLinked.added.length, 1)
  assert.deepEqual(autoLinked.doc.marks, [{ kind: 'link', start: 5, end: 24, href: 'onelist://node/p-42' }])
})
