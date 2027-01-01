import type { Mark, Node, NodeId, Placement, PlacementId, RichText, TextColorId } from '../domain'
import { formatDateRange, isValidIsoDate, isValidTime, normalizeDateRange, type TimeFormat } from '../dates.ts'

export type FormatKind = 'bold' | 'italic' | 'underline' | 'strike' | 'code'
export type TextRange = { start: number; end: number }
export type TextDiff = { start: number; oldEnd: number; newEnd: number }

export const TEXT_COLORS: ReadonlyArray<{ id: TextColorId; label: string }> = [
  { id: 'red', label: 'Red' },
  { id: 'orange', label: 'Orange' },
  { id: 'yellow', label: 'Yellow' },
  { id: 'green', label: 'Green' },
  { id: 'teal', label: 'Teal' },
  { id: 'sky', label: 'Sky' },
  { id: 'blue', label: 'Blue' },
  { id: 'purple', label: 'Purple' },
  { id: 'pink', label: 'Pink' },
  { id: 'gray', label: 'Gray' },
]

const VALID_TEXT_COLORS = new Set<TextColorId>(TEXT_COLORS.map(entry => entry.id))
const FORMAT_KINDS: FormatKind[] = ['bold', 'italic', 'underline', 'strike', 'code']
const COLOR_KINDS: ReadonlyArray<'color' | 'highlight'> = ['color', 'highlight']
const ATOMIC_MARK_KINDS = new Set<Mark['kind']>(['date', 'reference', 'tag', 'mention'])

export function diffText(oldText: string, newText: string, anchor?: TextRange): TextDiff {
  if (anchor) {
    const start = Math.max(0, Math.min(anchor.start, oldText.length))
    const end = Math.max(start, Math.min(anchor.end, oldText.length))
    const prefix = oldText.slice(0, start)
    const suffix = oldText.slice(end)
    if (
      newText.length >= prefix.length + suffix.length
      && newText.startsWith(prefix)
      && newText.endsWith(suffix)
    ) {
      return { start, oldEnd: end, newEnd: newText.length - suffix.length }
    }
    if (start === end && newText.length < oldText.length) {
      const deleted = oldText.length - newText.length
      if (
        start >= deleted
        && newText.startsWith(oldText.slice(0, start - deleted))
        && newText.endsWith(suffix)
      ) {
        return { start: start - deleted, oldEnd: end, newEnd: start - deleted }
      }
      if (
        newText.startsWith(prefix)
        && oldText.slice(end + deleted) === newText.slice(start)
      ) {
        return { start, oldEnd: end + deleted, newEnd: start }
      }
    }
  }
  const min = Math.min(oldText.length, newText.length)
  let start = 0
  while (start < min && oldText[start] === newText[start]) start++
  let suffix = 0
  while (suffix < min - start && oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]) suffix++
  return { start, oldEnd: oldText.length - suffix, newEnd: newText.length - suffix }
}

export function safeHref(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  if (/[\u0000-\u001f\u007f]/.test(value)) return null
  let candidate = value
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)
  if (!hasScheme) {
    if (!/^[\w.-]+\.[a-zA-Z]{2,}(?:[/?#:].*)?$/.test(candidate)) return null
    candidate = 'https://' + candidate
  }
  try {
    const url = new URL(candidate)
    if (
      url.protocol !== 'http:'
      && url.protocol !== 'https:'
      && url.protocol !== 'mailto:'
      && url.protocol !== 'onelist:'
      && url.protocol !== 'workflowy:'
    ) return null
    if (url.protocol === 'mailto:' && !url.pathname.trim()) return null
    return candidate
  } catch {
    return null
  }
}

export function parseDeepLinkPlacementId(raw: string): PlacementId | null {
  const value = raw.trim()
  if (!value) return null
  if (!/^(?:onelist|workflowy):\/\//i.test(value)) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'onelist:' && url.protocol !== 'workflowy:') return null
    // Formats: onelist://node/<id>, onelist://#/<id>, workflowy://#/<id>, workflowy://node/<id>
    if (url.hash) {
      const hashMatch = /^#\/([^/?#\s]+)$/.exec(url.hash)
      if (hashMatch) {
        try {
          return decodeURIComponent(hashMatch[1]) as PlacementId
        } catch {
          return hashMatch[1] as PlacementId
        }
      }
    }
    const host = url.hostname.toLowerCase()
    const pathParts = url.pathname.split('/').filter(Boolean)
    if (host === 'node' && pathParts.length >= 1) {
      try {
        return decodeURIComponent(pathParts[0]) as PlacementId
      } catch {
        return pathParts[0] as PlacementId
      }
    }
    if (pathParts.length >= 2 && pathParts[0].toLowerCase() === 'node') {
      try {
        return decodeURIComponent(pathParts[1]) as PlacementId
      } catch {
        return pathParts[1] as PlacementId
      }
    }
    return null
  } catch {
    return null
  }
}

function mergeRanges(ranges: TextRange[]) {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: TextRange[] = []
  for (const range of sorted) {
    const last = merged.at(-1)
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else merged.push({ ...range })
  }
  return merged
}

function subtractRange(ranges: TextRange[], start: number, end: number) {
  const result: TextRange[] = []
  for (const range of ranges) {
    if (range.end <= start || range.start >= end) {
      result.push({ ...range })
      continue
    }
    if (range.start < start) result.push({ start: range.start, end: start })
    if (range.end > end) result.push({ start: end, end: range.end })
  }
  return result
}

function normalizeColorChannel(
  marks: readonly Mark[],
  kind: 'color' | 'highlight',
  length: number,
): Array<Extract<Mark, { kind: 'color' | 'highlight' }>> {
  let segments: Array<{ start: number; end: number; color: TextColorId }> = []
  for (const mark of marks) {
    if (mark.kind !== kind) continue
    if (!VALID_TEXT_COLORS.has(mark.color)) continue
    const start = Math.max(0, Math.min(mark.start, length))
    const end = Math.max(0, Math.min(mark.end, length))
    if (end <= start) continue
    const next: Array<{ start: number; end: number; color: TextColorId }> = []
    for (const seg of segments) {
      if (seg.end <= start || seg.start >= end) {
        next.push(seg)
      } else {
        if (seg.start < start) next.push({ start: seg.start, end: start, color: seg.color })
        if (seg.end > end) next.push({ start: end, end: seg.end, color: seg.color })
      }
    }
    next.push({ start, end, color: mark.color })
    next.sort((a, b) => a.start - b.start || a.end - b.end)
    segments = []
    for (const seg of next) {
      const last = segments.at(-1)
      if (last && seg.start <= last.end && last.color === seg.color) {
        last.end = Math.max(last.end, seg.end)
      } else {
        segments.push({ ...seg })
      }
    }
  }
  return segments.map(seg => ({ kind, start: seg.start, end: seg.end, color: seg.color }))
}

export function normalizeMarks(marks: Mark[], length: number): Mark[] {
  const result: Mark[] = []
  for (const kind of FORMAT_KINDS) {
    const ranges = marks
      .filter((mark): mark is Extract<Mark, { kind: FormatKind }> => mark.kind === kind)
      .map(mark => ({ start: Math.max(0, Math.min(mark.start, length)), end: Math.max(0, Math.min(mark.end, length)) }))
      .filter(range => range.end > range.start)
    for (const range of mergeRanges(ranges)) result.push({ kind, start: range.start, end: range.end })
  }
  for (const kind of COLOR_KINDS) {
    for (const mark of normalizeColorChannel(marks, kind, length)) result.push(mark)
  }
  const seen = new Set<string>()
  for (const mark of marks) {
    if (FORMAT_KINDS.includes(mark.kind as FormatKind) || mark.kind === 'color' || mark.kind === 'highlight') continue
    const start = Math.max(0, Math.min(mark.start, length))
    const end = Math.max(0, Math.min(mark.end, length))
    if (end <= start) continue
    if (mark.kind === 'link') {
      const href = safeHref(mark.href)
      if (!href) continue
      const key = `link:${start}:${end}:${href}`
      if (seen.has(key)) continue
      seen.add(key)
      result.push({ kind: 'link', start, end, href })
    } else if (mark.kind === 'reference') {
      const key = `reference:${start}:${end}:${mark.target}`
      if (seen.has(key)) continue
      seen.add(key)
      result.push({ kind: 'reference', start, end, target: mark.target })
    } else if (mark.kind === 'tag' || mark.kind === 'mention') {
      const key = `${mark.kind}:${start}:${end}:${mark.value}`
      if (seen.has(key)) continue
      seen.add(key)
      result.push({ kind: mark.kind, start, end, value: mark.value })
    } else if (mark.kind === 'date') {
      if (!isValidIsoDate(mark.date)) continue
      const endDate = mark.endDate && isValidIsoDate(mark.endDate) && mark.endDate >= mark.date && mark.endDate !== mark.date
        ? mark.endDate
        : undefined
      const time = isValidTime(mark.time) ? mark.time : undefined
      const endTime = endDate && isValidTime(mark.endTime) ? mark.endTime : undefined
      const key = `date:${start}:${end}:${mark.date}:${endDate ?? ''}:${time ?? ''}:${endTime ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      const normalizedMark: Extract<Mark, { kind: 'date' }> = { kind: 'date', start, end, date: mark.date }
      if (endDate) normalizedMark.endDate = endDate
      if (time) normalizedMark.time = time
      if (endTime) normalizedMark.endTime = endTime
      result.push(normalizedMark)
    }
  }
  return result.sort((a, b) => a.start - b.start || a.end - b.end || a.kind.localeCompare(b.kind))
}

export function applyTextEdit(doc: RichText, newText: string, anchor?: TextRange, dateFormat?: string, timeFormat?: TimeFormat): RichText {
  const { start: changeStart, oldEnd: changeEnd, newEnd } = diffText(doc.text, newText, anchor)
  const delta = newText.length - doc.text.length
  const insertion = changeStart === changeEnd
  const mapStart = (position: number) => {
    if (insertion) return position >= changeStart ? position + delta : position
    if (position < changeStart) return position
    if (position >= changeEnd) return position + delta
    return changeStart
  }
  const mapEnd = (position: number) => {
    if (insertion) return position > changeStart ? position + delta : position
    if (position <= changeStart) return position
    if (position >= changeEnd) return position + delta
    return newEnd
  }
  const marks = doc.marks.map(mark => {
    const start = mapStart(mark.start)
    const end = mapEnd(mark.end)
    if (end <= start) return null
    if (mark.kind === 'reference') {
      const oldRaw = doc.text.slice(mark.start, mark.end)
      const wasBracketed = oldRaw.startsWith('[[') && oldRaw.endsWith(']]')
      if (wasBracketed) {
        const raw = newText.slice(start, end)
        if (!raw.startsWith('[[') || !raw.endsWith(']]')) return null
      }
    }
    if (mark.kind === 'date') {
      const oldRaw = doc.text.slice(mark.start, mark.end)
      const newRaw = newText.slice(start, end)
      const expected = formatDateRange(mark.date, mark.endDate, dateFormat, mark.time, mark.endTime, timeFormat)
      if (
        newRaw !== oldRaw
        && newRaw !== expected
        && newRaw !== formatDateRange(mark.date, mark.endDate, undefined, mark.time, mark.endTime, '24h')
        && newRaw !== formatDateRange(mark.date, mark.endDate, undefined, mark.time, mark.endTime, '12h')
      ) return null
    }
    return { ...mark, start, end }
  }).filter((mark): mark is Mark => mark !== null)
  return { text: newText, marks: normalizeMarks(marks, newText.length) }
}

export function splitRichText(doc: RichText, offset: number): [RichText, RichText] {
  const position = Math.max(0, Math.min(offset, doc.text.length))
  const leftText = doc.text.slice(0, position)
  const rightText = doc.text.slice(position)
  const leftMarks: Mark[] = []
  const rightMarks: Mark[] = []
  for (const mark of doc.marks) {
    if (ATOMIC_MARK_KINDS.has(mark.kind) && mark.start < position && mark.end > position) continue
    if (mark.start < position) {
      const end = Math.min(mark.end, position)
      if (end > mark.start) leftMarks.push({ ...mark, start: mark.start, end })
    }
    if (mark.end > position) {
      const start = Math.max(mark.start, position) - position
      const end = mark.end - position
      if (end > start) rightMarks.push({ ...mark, start, end })
    }
  }
  return [
    { text: leftText, marks: normalizeMarks(leftMarks, leftText.length) },
    { text: rightText, marks: normalizeMarks(rightMarks, rightText.length) },
  ]
}

export function mergeRichText(left: RichText, right: RichText): RichText {
  const offset = left.text.length
  const text = left.text + right.text
  const shifted = right.marks.map(mark => ({ ...mark, start: mark.start + offset, end: mark.end + offset }))
  return { text, marks: normalizeMarks([...left.marks, ...shifted], text.length) }
}

export function buildTitleIndex(nodes: Iterable<Node>): Map<string, Node> {
  const byTitle = new Map<string, Node>()
  for (const node of nodes) {
    const key = node.text.text.trim().toLowerCase()
    if (key && !byTitle.has(key)) byTitle.set(key, node)
  }
  return byTitle
}

export function parseInternalLinkTarget(
  raw: string,
  placementsById: ReadonlyMap<PlacementId, Placement>,
  origin?: string,
  stripTrailingPunctuation = false,
): { placementId: PlacementId; nodeId: NodeId } | null {
  let candidate = raw.trim()
  if (stripTrailingPunctuation) {
    candidate = candidate.replace(/[.,);:!?]+$/, '')
  }
  if (!candidate) return null
  let hashPart: string | null = null
  if (candidate.startsWith('#/')) {
    hashPart = candidate
  } else if (/^https?:\/\//i.test(candidate)) {
    const expectedOrigin = origin ?? (typeof window !== 'undefined' ? window.location.origin : undefined)
    if (!expectedOrigin) return null
    try {
      const url = new URL(candidate)
      if (url.origin !== expectedOrigin) return null
      hashPart = url.hash
    } catch {
      return null
    }
  }
  if (!hashPart) return null
  const match = /^#\/([^/?#\s]+)$/.exec(hashPart)
  if (!match) return null
  let placementKey: string
  try {
    placementKey = decodeURIComponent(match[1])
  } catch {
    placementKey = match[1]
  }
  const placement = placementsById.get(placementKey as PlacementId)
  if (!placement?.nodeId) return null
  return { placementId: placement.id, nodeId: placement.nodeId }
}

const INTERNAL_URL_PATTERN = /(?:https?:\/\/[^\s]+|(?:^|(?<=\s))#\/[^\s]+)/g

export function reconcileReferencesWithIndex(
  doc: RichText,
  byTitle: ReadonlyMap<string, Node>,
  placementsById?: ReadonlyMap<PlacementId, Placement>,
  origin?: string,
): RichText {
  const mayHaveInternalUrl = Boolean(placementsById && (doc.text.includes('http://') || doc.text.includes('https://') || doc.text.includes('#/')))
  if (doc.marks.length === 0 && !doc.text.includes('[[') && !mayHaveInternalUrl) return doc
  const marks = normalizeMarks(doc.marks, doc.text.length)
  if (!doc.text.includes('[[') && !mayHaveInternalUrl && !marks.some(mark => mark.kind === 'reference')) {
    return { text: doc.text, marks }
  }
  const references = marks.filter((mark): mark is Extract<Mark, { kind: 'reference' }> => {
    return mark.kind === 'reference' && mark.end > mark.start
  })
  const result: Mark[] = marks.filter(mark => mark.kind !== 'reference')
  for (const mark of references) {
    if (!result.some(existing => existing.kind === 'reference' && existing.start === mark.start && existing.end === mark.end)) {
      result.push(mark)
    }
  }
  const pattern = /\[\[([^\[\]\n]+)\]\]/g
  for (const match of doc.text.matchAll(pattern)) {
    const start = match.index
    const end = start + match[0].length
    if (result.some(mark => mark.kind === 'reference' && mark.start < end && start < mark.end)) continue
    const target = byTitle.get(match[1].trim().toLowerCase())
    if (target) result.push({ kind: 'reference', start, end, target: target.id })
  }
  if (mayHaveInternalUrl && placementsById) {
    for (const match of doc.text.matchAll(INTERNAL_URL_PATTERN)) {
      const raw = match[0]
      const trimmed = raw.replace(/[.,);:!?]+$/, '')
      if (!trimmed) continue
      const start = match.index
      const end = start + trimmed.length
      if (result.some(mark => mark.kind === 'reference' && mark.start < end && start < mark.end)) continue
      const resolved = parseInternalLinkTarget(trimmed, placementsById, origin, false)
      if (resolved) {
        result.push({ kind: 'reference', start, end, target: resolved.nodeId })
      }
    }
  }
  return { text: doc.text, marks: normalizeMarks(result, doc.text.length) }
}

export function reconcileReferences(
  doc: RichText,
  nodes: readonly Node[],
  placementsById?: ReadonlyMap<PlacementId, Placement>,
  origin?: string,
): RichText {
  return reconcileReferencesWithIndex(doc, buildTitleIndex(nodes), placementsById, origin)
}

function formatRanges(doc: RichText, kind: FormatKind) {
  return mergeRanges(doc.marks
    .filter((mark): mark is Extract<Mark, { kind: FormatKind }> => mark.kind === kind)
    .map(mark => ({ start: mark.start, end: mark.end })))
}

function covers(ranges: TextRange[], start: number, end: number) {
  let position = start
  for (const range of ranges) {
    if (range.end <= position) continue
    if (range.start > position) return false
    position = Math.max(position, range.end)
    if (position >= end) return true
  }
  return position >= end
}

export function hasActiveFormat(doc: RichText, kind: FormatKind, start: number, end: number): boolean {
  const from = Math.max(0, Math.min(start, doc.text.length))
  const to = Math.max(from, Math.min(end, doc.text.length))
  if (to <= from) return false
  return covers(formatRanges(doc, kind), from, to)
}

export function activeLinkInRange(doc: RichText, start: number, end: number): Extract<Mark, { kind: 'link' }> | null {
  const from = Math.max(0, Math.min(start, doc.text.length))
  const to = Math.max(from, Math.min(end, doc.text.length))
  if (to <= from) return null
  for (const mark of doc.marks) {
    if (mark.kind === 'link' && mark.start < to && mark.end > from) return mark
  }
  return null
}

export function setFormat(doc: RichText, kind: FormatKind, start: number, end: number, enabled: boolean): RichText {
  const from = Math.max(0, Math.min(start, doc.text.length))
  const to = Math.max(from, Math.min(end, doc.text.length))
  if (to <= from) return doc
  const ranges = formatRanges(doc, kind)
  const nextRanges = enabled
    ? mergeRanges([...ranges, { start: from, end: to }])
    : subtractRange(ranges, from, to)
  const marks = doc.marks.filter(mark => mark.kind !== kind)
  for (const range of nextRanges) marks.push({ kind, start: range.start, end: range.end })
  return { text: doc.text, marks: normalizeMarks(marks, doc.text.length) }
}

export function toggleFormat(doc: RichText, kind: FormatKind, start: number, end: number): RichText {
  const from = Math.max(0, Math.min(start, doc.text.length))
  const to = Math.max(from, Math.min(end, doc.text.length))
  if (to <= from) return doc
  const ranges = formatRanges(doc, kind)
  return setFormat(doc, kind, from, to, !covers(ranges, from, to))
}

export function setTextColor(
  doc: RichText,
  kind: 'color' | 'highlight',
  start: number,
  end: number,
  color: TextColorId | null,
): RichText {
  const from = Math.max(0, Math.min(start, doc.text.length))
  const to = Math.max(from, Math.min(end, doc.text.length))
  if (to <= from) return doc
  if (color !== null && !VALID_TEXT_COLORS.has(color)) return doc
  const marks: Mark[] = doc.marks.filter(mark => mark.kind !== kind)
  for (const mark of doc.marks) {
    if (mark.kind !== kind) continue
    if (mark.end <= from || mark.start >= to) {
      marks.push(mark)
    } else {
      if (mark.start < from) marks.push({ ...mark, start: mark.start, end: from })
      if (mark.end > to) marks.push({ ...mark, start: to, end: mark.end })
    }
  }
  if (color !== null) marks.push({ kind, start: from, end: to, color })
  return { text: doc.text, marks: normalizeMarks(marks, doc.text.length) }
}

export function activeColorInRange(
  doc: RichText,
  kind: 'color' | 'highlight',
  start: number,
  end: number,
): TextColorId | null {
  const from = Math.max(0, Math.min(start, doc.text.length))
  const to = Math.max(from, Math.min(end, doc.text.length))
  if (to <= from) return null
  const overlapping = doc.marks.filter(
    (mark): mark is Extract<Mark, { kind: 'color' | 'highlight' }> =>
      mark.kind === kind && mark.start < to && mark.end > from,
  )
  if (overlapping.length === 0) return null
  const candidate = overlapping[0].color
  if (overlapping.some(mark => mark.color !== candidate)) return null
  const ranges = mergeRanges(overlapping.map(mark => ({ start: mark.start, end: mark.end })))
  return covers(ranges, from, to) ? candidate : null
}

function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) backslashes++
  return backslashes % 2 === 1
}

function findUnescapedDelimiter(
  prefix: string,
  delimiter: string,
  closeStart: number,
  disallowAdjacentChar?: string,
): number {
  const lineStart = prefix.lastIndexOf('\n', closeStart - 1) + 1
  const delimLen = delimiter.length
  for (let i = closeStart - delimLen; i >= lineStart; i--) {
    if (prefix.slice(i, i + delimLen) !== delimiter) continue
    if (isEscapedAt(prefix, i)) continue
    if (disallowAdjacentChar) {
      if (i > 0 && prefix[i - 1] === disallowAdjacentChar) continue
      if (i + delimLen < prefix.length && prefix[i + delimLen] === disallowAdjacentChar) continue
    }
    return i
  }
  return -1
}

function replaceSpanWithMark(
  doc: RichText,
  openIdx: number,
  innerStart: number,
  innerEnd: number,
  closeEnd: number,
  newMark: Mark,
): { doc: RichText; caret: number } {
  const inner = doc.text.slice(innerStart, innerEnd)
  const newText = doc.text.slice(0, openIdx) + inner + doc.text.slice(closeEnd)
  const spanLen = closeEnd - openIdx
  const innerLen = inner.length
  const delta = innerLen - spanLen

  const mapOffset = (offset: number): number => {
    if (offset <= openIdx) return offset
    if (offset <= innerStart) return openIdx
    if (offset <= innerEnd) return openIdx + (offset - innerStart)
    if (offset <= closeEnd) return openIdx + innerLen
    return offset + delta
  }

  const adjustedMarks: Mark[] = []
  for (const mark of doc.marks) {
    const start = mapOffset(mark.start)
    const end = mapOffset(mark.end)
    if (end <= start) continue
    if (mark.kind === 'date') {
      const oldRaw = doc.text.slice(mark.start, mark.end)
      const newRaw = newText.slice(start, end)
      if (newRaw !== oldRaw && newRaw !== formatDateRange(mark.date, mark.endDate)) continue
    }
    if (mark.kind === 'reference') {
      const oldRaw = doc.text.slice(mark.start, mark.end)
      if (oldRaw.startsWith('[[') && oldRaw.endsWith(']]')) {
        const raw = newText.slice(start, end)
        if (!raw.startsWith('[[') || !raw.endsWith(']]')) continue
      }
    }
    if (newMark.kind === 'link' && mark.kind === 'link') {
      if (start < newMark.end && end > newMark.start) {
        if (start < newMark.start) adjustedMarks.push({ ...mark, start, end: newMark.start })
        if (end > newMark.end) adjustedMarks.push({ ...mark, start: newMark.end, end })
        continue
      }
    }
    adjustedMarks.push({ ...mark, start, end })
  }
  adjustedMarks.push(newMark)
  return {
    doc: { text: newText, marks: normalizeMarks(adjustedMarks, newText.length) },
    caret: openIdx + innerLen,
  }
}

export function applyInlineMarkdownTrigger(
  doc: RichText,
  caret: number,
): { doc: RichText; caret: number } | null {
  const pos = Math.max(0, Math.min(caret, doc.text.length))
  if (pos < 3) return null
  const prefix = doc.text.slice(0, pos)
  const inCode = (start: number, end: number) =>
    doc.marks.some(mark => mark.kind === 'code' && mark.start < end && mark.end > start)

  // 1. Bold: **text**
  if (prefix.endsWith('**') && !isEscapedAt(prefix, pos - 2)) {
    const closeStart = pos - 2
    const openIdx = findUnescapedDelimiter(prefix, '**', closeStart, '*')
    if (openIdx !== -1 && openIdx + 2 < closeStart) {
      const innerStart = openIdx + 2
      const inner = prefix.slice(innerStart, closeStart)
      if (
        inner.trim().length > 0
        && !inner.startsWith('*')
        && !inner.endsWith('*')
        && !inner.includes('\n')
        && !inner.includes('**')
        && !inCode(openIdx, pos)
      ) {
        return replaceSpanWithMark(doc, openIdx, innerStart, closeStart, pos, {
          kind: 'bold',
          start: openIdx,
          end: openIdx + inner.length,
        })
      }
    }
  }

  // 2. Strikethrough: ~~text~~
  if (prefix.endsWith('~~') && !isEscapedAt(prefix, pos - 2)) {
    const closeStart = pos - 2
    const openIdx = findUnescapedDelimiter(prefix, '~~', closeStart, '~')
    if (openIdx !== -1 && openIdx + 2 < closeStart) {
      const innerStart = openIdx + 2
      const inner = prefix.slice(innerStart, closeStart)
      if (
        inner.trim().length > 0
        && !inner.startsWith('~')
        && !inner.endsWith('~')
        && !inner.includes('\n')
        && !inner.includes('~~')
        && !inCode(openIdx, pos)
      ) {
        return replaceSpanWithMark(doc, openIdx, innerStart, closeStart, pos, {
          kind: 'strike',
          start: openIdx,
          end: openIdx + inner.length,
        })
      }
    }
  }

  // 3. Inline code: `text` (avoid `` and ```)
  if (
    prefix.endsWith('`')
    && (pos < 2 || prefix[pos - 2] !== '`')
    && !isEscapedAt(prefix, pos - 1)
  ) {
    const closeStart = pos - 1
    const openIdx = findUnescapedDelimiter(prefix, '`', closeStart, '`')
    if (openIdx !== -1 && openIdx + 1 < closeStart) {
      const innerStart = openIdx + 1
      const inner = prefix.slice(innerStart, closeStart)
      if (inner.length > 0 && !inner.includes('\n') && !inner.includes('`') && !inCode(openIdx, pos)) {
        return replaceSpanWithMark(doc, openIdx, innerStart, closeStart, pos, {
          kind: 'code',
          start: openIdx,
          end: openIdx + inner.length,
        })
      }
    }
  }

  // 4. Italic: *text* (avoiding **)
  if (
    prefix.endsWith('*')
    && (pos < 2 || prefix[pos - 2] !== '*')
    && !isEscapedAt(prefix, pos - 1)
  ) {
    const closeStart = pos - 1
    const openIdx = findUnescapedDelimiter(prefix, '*', closeStart, '*')
    if (openIdx !== -1 && openIdx + 1 < closeStart) {
      const innerStart = openIdx + 1
      const inner = prefix.slice(innerStart, closeStart)
      if (
        inner.trim().length > 0
        && !inner.startsWith(' ')
        && !inner.endsWith(' ')
        && !inner.includes('\n')
        && !inner.includes('*')
        && !inCode(openIdx, pos)
      ) {
        return replaceSpanWithMark(doc, openIdx, innerStart, closeStart, pos, {
          kind: 'italic',
          start: openIdx,
          end: openIdx + inner.length,
        })
      }
    }
  }

  // 5. Markdown link: [label](url)
  if (prefix.endsWith(')') && !isEscapedAt(prefix, pos - 1)) {
    const lineStart = prefix.lastIndexOf('\n') + 1
    const line = prefix.slice(lineStart)
    // Walk backwards from closing ')' to find matching '(' with balanced parens
    let depth = 0
    let urlOpenInLine = -1
    for (let i = line.length - 1; i >= 0; i--) {
      const ch = line[i]
      if (ch === ')') depth++
      else if (ch === '(') {
        depth--
        if (depth === 0) {
          urlOpenInLine = i
          break
        }
      } else if (/\s/.test(ch)) {
        break
      }
    }
    if (urlOpenInLine >= 3 && line[urlOpenInLine - 1] === ']') {
      const labelCloseInLine = urlOpenInLine - 1
      const labelOpenInLine = line.lastIndexOf('[', labelCloseInLine - 1)
      if (
        labelOpenInLine !== -1
        && (labelOpenInLine === 0 || line[labelOpenInLine - 1] !== '[')
        && !isEscapedAt(line, labelOpenInLine)
      ) {
        const label = line.slice(labelOpenInLine + 1, labelCloseInLine)
        const rawUrl = line.slice(urlOpenInLine + 1, line.length - 1)
        const openIdx = lineStart + labelOpenInLine
        if (
          label.trim().length > 0
          && !label.includes('[')
          && !label.includes(']')
          && !inCode(openIdx, pos)
        ) {
          const href = safeHref(rawUrl)
          if (href) {
            return replaceSpanWithMark(
              doc,
              openIdx,
              openIdx + 1,
              openIdx + 1 + label.length,
              pos,
              { kind: 'link', start: openIdx, end: openIdx + label.length, href },
            )
          }
        }
      }
    }
  }

  return null
}

export function applyLink(doc: RichText, start: number, end: number, rawHref: string | null): RichText | null {
  const from = Math.max(0, Math.min(start, doc.text.length))
  const to = Math.max(from, Math.min(end, doc.text.length))
  if (to <= from) return null
  const href = rawHref === null ? null : safeHref(rawHref)
  if (rawHref !== null && !href) return null
  const marks: Mark[] = doc.marks.filter(mark => mark.kind !== 'link')
  for (const mark of doc.marks) {
    if (mark.kind !== 'link') continue
    if (mark.end <= from || mark.start >= to) {
      marks.push(mark)
    } else {
      if (mark.start < from) marks.push({ ...mark, start: mark.start, end: from })
      if (mark.end > to) marks.push({ ...mark, start: to, end: mark.end })
    }
  }
  if (href) marks.push({ kind: 'link', start: from, end: to, href })
  return { text: doc.text, marks: normalizeMarks(marks, doc.text.length) }
}

export function applyInternalLink(doc: RichText, start: number, end: number, target: NodeId): RichText {
  const from = Math.max(0, Math.min(start, doc.text.length))
  const to = Math.max(from, Math.min(end, doc.text.length))
  if (to <= from) return doc
  const marks: Mark[] = doc.marks.filter(mark => {
    if (mark.kind !== 'link' && mark.kind !== 'reference') return true
    return mark.end <= from || mark.start >= to
  })
  for (const mark of doc.marks) {
    if (mark.kind !== 'link') continue
    if (mark.end <= from || mark.start >= to) continue
    if (mark.start < from) marks.push({ ...mark, start: mark.start, end: from })
    if (mark.end > to) marks.push({ ...mark, start: to, end: mark.end })
  }
  marks.push({ kind: 'reference', start: from, end: to, target })
  return { text: doc.text, marks: normalizeMarks(marks, doc.text.length) }
}

export function parseExternalUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || !/^(?:https?|onelist|workflowy):\/\//i.test(trimmed) || /\s/.test(trimmed)) return null
  return safeHref(trimmed)
}

function stripTrailingUrlPunctuation(raw: string): string {
  let result = raw.replace(/[.,;:!?]+$/, '')
  while (result.endsWith(')') || result.endsWith(']')) {
    const close = result[result.length - 1]
    const open = close === ')' ? '(' : '['
    let openCount = 0
    let closeCount = 0
    for (const ch of result) {
      if (ch === open) openCount++
      else if (ch === close) closeCount++
    }
    if (closeCount > openCount) result = result.slice(0, -1).replace(/[.,;:!?]+$/, '')
    else break
  }
  return result
}

export function insertExternalLink(
  doc: RichText,
  start: number,
  end: number,
  href: string,
  label?: string,
): { doc: RichText; caret: number; linkStart: number; linkEnd: number } {
  const display = label?.trim() || href
  const from = Math.max(0, Math.min(start, doc.text.length))
  const to = Math.max(from, Math.min(end, doc.text.length))
  const tail = doc.text.slice(to)
  const needsTrailingSpace = tail.length === 0 || !/^[\s.,!?;:)\]}]/.test(tail)
  const insertedText = needsTrailingSpace ? display + ' ' : display
  const newText = doc.text.slice(0, from) + insertedText + tail
  const adjusted = applyTextEdit(doc, newText, { start: from, end: to })
  const linkEnd = from + display.length
  const marks: Mark[] = []
  for (const mark of adjusted.marks) {
    if (mark.kind !== 'link' && mark.kind !== 'reference') {
      marks.push(mark)
      continue
    }
    if (mark.end <= from || mark.start >= linkEnd) {
      marks.push(mark)
      continue
    }
    if (mark.kind === 'link') {
      if (mark.start < from) marks.push({ ...mark, start: mark.start, end: from })
      if (mark.end > linkEnd) marks.push({ ...mark, start: linkEnd, end: mark.end })
    }
  }
  marks.push({ kind: 'link', start: from, end: linkEnd, href })
  return {
    doc: { text: newText, marks: normalizeMarks(marks, newText.length) },
    caret: from + insertedText.length,
    linkStart: from,
    linkEnd,
  }
}

export function replaceLinkLabel(
  doc: RichText,
  href: string,
  expectedText: string,
  newLabel: string,
): { doc: RichText; oldStart: number; oldEnd: number; newEnd: number } | null {
  const label = newLabel.trim()
  if (!label || label === expectedText) return null
  const targetMark = doc.marks.find(
    (mark): mark is Extract<Mark, { kind: 'link' }> =>
      mark.kind === 'link'
      && mark.href === href
      && doc.text.slice(mark.start, mark.end) === expectedText,
  )
  if (!targetMark) return null
  const oldStart = targetMark.start
  const oldEnd = targetMark.end
  const newEnd = oldStart + label.length
  const newText = doc.text.slice(0, oldStart) + label + doc.text.slice(oldEnd)
  const adjusted = applyTextEdit(doc, newText, { start: oldStart, end: oldEnd })
  const marks = adjusted.marks.filter(mark => {
    if (mark.kind !== 'link') return true
    return mark.end <= oldStart || mark.start >= newEnd
  })
  marks.push({ kind: 'link', start: oldStart, end: newEnd, href })
  return {
    doc: { text: newText, marks: normalizeMarks(marks, newText.length) },
    oldStart,
    oldEnd,
    newEnd,
  }
}

const EXTERNAL_URL_SCAN = /(?:https?|onelist|workflowy):\/\/[^\s]+/gi

export function reconcileExternalLinks(
  doc: RichText,
  placementsById?: ReadonlyMap<PlacementId, Placement>,
  origin?: string,
  options?: { onlyBeforeOffset?: number; rangeStart?: number; rangeEnd?: number },
): { doc: RichText; added: Array<{ start: number; end: number; href: string }> } {
  if (!doc.text.includes('://')) return { doc, added: [] }
  const added: Array<{ start: number; end: number; href: string }> = []
  const marks: Mark[] = [...doc.marks]
  for (const match of doc.text.matchAll(EXTERNAL_URL_SCAN)) {
    const start = match.index
    const cleaned = stripTrailingUrlPunctuation(match[0])
    if (!cleaned) continue
    const end = start + cleaned.length
    if (options?.onlyBeforeOffset !== undefined && end >= options.onlyBeforeOffset) continue
    if (options?.rangeStart !== undefined && end <= options.rangeStart) continue
    if (options?.rangeEnd !== undefined && start >= options.rangeEnd) continue
    if (marks.some(mark => (mark.kind === 'link' || mark.kind === 'reference') && mark.start < end && start < mark.end)) continue
    if (placementsById && parseInternalLinkTarget(cleaned, placementsById, origin, false)) continue
    const href = safeHref(cleaned)
    if (!href) continue
    marks.push({ kind: 'link', start, end, href })
    added.push({ start, end, href })
  }
  if (added.length === 0) return { doc, added }
  return {
    doc: { text: doc.text, marks: normalizeMarks(marks, doc.text.length) },
    added,
  }
}

export function insertReference(doc: RichText, start: number, end: number, target: NodeId, title: string): { doc: RichText; caret: number; raw: string } {
  const label = title.trim() || 'Untitled'
  const from = Math.max(0, Math.min(start, doc.text.length))
  const to = Math.max(from, Math.min(end, doc.text.length))
  const tail = doc.text.slice(to)
  const needsTrailingSpace = tail.length === 0 || !/^[\s.,!?;:)\]}]/.test(tail)
  const insertedText = needsTrailingSpace ? label + ' ' : label
  const newText = doc.text.slice(0, from) + insertedText + tail
  const adjusted = applyTextEdit(doc, newText, { start: from, end: to })
  const marks = adjusted.marks.filter(mark => {
    if (mark.kind !== 'reference') return true
    return mark.end <= from || mark.start >= from + label.length
  })
  marks.push({ kind: 'reference', start: from, end: from + label.length, target })
  return { doc: { text: newText, marks: normalizeMarks(marks, newText.length) }, caret: from + insertedText.length, raw: label }
}

export function referenceTitle(doc: RichText, mark: Extract<Mark, { kind: 'reference' }>, nodes: ReadonlyMap<NodeId, Node>) {
  const raw = doc.text.slice(mark.start, mark.end)
  if (raw.startsWith('[[') && raw.endsWith(']]')) {
    const target = nodes.get(mark.target)
    if (target?.text.text.trim()) return target.text.text
    return raw.slice(2, -2)
  }
  return raw
}

export function insertDateMark(
  doc: RichText,
  start: number,
  end: number,
  rawDate: string,
  rawEndDate?: string,
  dateFormat?: string,
  rawTime?: string,
  rawEndTime?: string,
  timeFormat?: TimeFormat,
): { doc: RichText; caret: number; label: string } {
  const normalized = normalizeDateRange(rawDate, rawEndDate)
  const time = isValidTime(rawTime) ? rawTime : undefined
  const endTime = normalized.endDate && isValidTime(rawEndTime) ? rawEndTime : undefined
  const label = formatDateRange(normalized.date, normalized.endDate, dateFormat, time, endTime, timeFormat)
  const from = Math.max(0, Math.min(start, doc.text.length))
  const to = Math.max(from, Math.min(end, doc.text.length))
  const before = doc.text.slice(0, from)
  const after = doc.text.slice(to)
  const addLeadSpace = from > 0 && !/\s/.test(doc.text[from - 1])
  const addTrailSpace = after.length === 0 || !/^\s/.test(after)
  const lead = addLeadSpace ? ' ' : ''
  const trail = addTrailSpace ? ' ' : ''
  const markStart = from + lead.length
  const markEnd = markStart + label.length
  const replacement = lead + label + trail
  const newText = before + replacement + after
  const adjusted = applyTextEdit(doc, newText, { start: from, end: to }, dateFormat, timeFormat)
  const marks = adjusted.marks.filter(mark => {
    if (mark.kind !== 'date') return true
    return mark.end <= markStart || mark.start >= markEnd
  })
  const newMark: Extract<Mark, { kind: 'date' }> = {
    kind: 'date',
    start: markStart,
    end: markEnd,
    date: normalized.date,
  }
  if (normalized.endDate) newMark.endDate = normalized.endDate
  if (time) newMark.time = time
  if (endTime) newMark.endTime = endTime
  marks.push(newMark)
  return {
    doc: { text: newText, marks: normalizeMarks(marks, newText.length) },
    caret: from + replacement.length,
    label,
  }
}

export function replaceDateMark(
  doc: RichText,
  target: Extract<Mark, { kind: 'date' }>,
  rawDate: string,
  rawEndDate?: string,
  dateFormat?: string,
  rawTime?: string,
  rawEndTime?: string,
  timeFormat?: TimeFormat,
): { doc: RichText; caret: number; label: string } {
  const normalized = normalizeDateRange(rawDate, rawEndDate)
  const time = isValidTime(rawTime) ? rawTime : undefined
  const endTime = normalized.endDate && isValidTime(rawEndTime) ? rawEndTime : undefined
  const label = formatDateRange(normalized.date, normalized.endDate, dateFormat, time, endTime, timeFormat)
  const from = Math.max(0, Math.min(target.start, doc.text.length))
  const to = Math.max(from, Math.min(target.end, doc.text.length))
  const newText = doc.text.slice(0, from) + label + doc.text.slice(to)
  const adjusted = applyTextEdit(doc, newText, { start: from, end: to }, dateFormat, timeFormat)
  const marks = adjusted.marks.filter(mark => {
    if (mark.kind !== 'date') return true
    return mark.end <= from || mark.start >= from + label.length
  })
  const newMark: Extract<Mark, { kind: 'date' }> = {
    kind: 'date',
    start: from,
    end: from + label.length,
    date: normalized.date,
  }
  if (normalized.endDate) newMark.endDate = normalized.endDate
  if (time) newMark.time = time
  if (endTime) newMark.endTime = endTime
  marks.push(newMark)
  return {
    doc: { text: newText, marks: normalizeMarks(marks, newText.length) },
    caret: from + label.length,
    label,
  }
}

export function reformatDocDates(doc: RichText, dateFormat?: string, timeFormat?: TimeFormat): RichText {
  const dateMarks = doc.marks
    .filter((mark): mark is Extract<Mark, { kind: 'date' }> => mark.kind === 'date')
    .sort((a, b) => b.start - a.start)
  if (!dateMarks.length) return doc
  let current = doc
  let changed = false
  for (const mark of dateMarks) {
    const nextLabel = formatDateRange(mark.date, mark.endDate, dateFormat, mark.time, mark.endTime, timeFormat)
    const raw = current.text.slice(mark.start, mark.end)
    if (raw === nextLabel) continue
    changed = true
    current = replaceDateMark(current, mark, mark.date, mark.endDate, dateFormat, mark.time, mark.endTime, timeFormat).doc
  }
  return changed ? current : doc
}

export function removeDateMark(
  doc: RichText,
  target: Extract<Mark, { kind: 'date' }>,
  dateFormat?: string,
  timeFormat?: TimeFormat,
): { doc: RichText; caret: number } {
  const from = Math.max(0, Math.min(target.start, doc.text.length))
  let to = Math.max(from, Math.min(target.end, doc.text.length))
  if (doc.text[to] === ' ' && (from === 0 || doc.text[from - 1] === ' ')) to += 1
  const newText = doc.text.slice(0, from) + doc.text.slice(to)
  const adjusted = applyTextEdit(doc, newText, { start: from, end: to }, dateFormat, timeFormat)
  return { doc: adjusted, caret: from }
}

export type DateRangeSpan = { start: number; end: number }

export function dateMarksOf(marks: readonly Mark[]): Array<Extract<Mark, { kind: 'date' }>> {
  return marks.filter((mark): mark is Extract<Mark, { kind: 'date' }> => mark.kind === 'date')
}

export function snapOffsetOutOfDate(
  ranges: ReadonlyArray<DateRangeSpan>,
  offset: number,
  bias: 'left' | 'right' | 'nearest' = 'nearest',
): number {
  for (const mark of ranges) {
    if (offset > mark.start && offset < mark.end) {
      if (bias === 'left') return mark.start
      if (bias === 'right') return mark.end
      return (offset - mark.start) <= (mark.end - offset) ? mark.start : mark.end
    }
  }
  return offset
}

export function stepOffsetAcrossDate(
  ranges: ReadonlyArray<DateRangeSpan>,
  offset: number,
  direction: 'left' | 'right',
): number | null {
  if (direction === 'left') {
    for (const mark of ranges) {
      if (offset > mark.start && offset <= mark.end) return mark.start
    }
    return null
  }
  for (const mark of ranges) {
    if (offset >= mark.start && offset < mark.end) return mark.end
  }
  return null
}

export function atomicDateDeletionRange(
  text: string,
  ranges: ReadonlyArray<DateRangeSpan>,
  start: number,
  end: number,
  key: 'Backspace' | 'Delete',
  wordDelete = false,
): DateRangeSpan | null {
  if (!ranges.length) return null
  const from = Math.max(0, Math.min(start, text.length))
  const to = Math.max(from, Math.min(end, text.length))
  if (to > from) {
    let expandedStart = from
    let expandedEnd = to
    let touched = false
    for (const mark of ranges) {
      if (mark.start < expandedEnd && mark.end > expandedStart) {
        expandedStart = Math.min(expandedStart, mark.start)
        expandedEnd = Math.max(expandedEnd, mark.end)
        touched = true
      }
    }
    return touched ? { start: expandedStart, end: expandedEnd } : null
  }
  if (key === 'Backspace') {
    if (from <= 0) return null
    for (const mark of ranges) {
      if (from > mark.start && from <= mark.end) {
        return { start: mark.start, end: mark.end }
      }
    }
    if (wordDelete) {
      let probe = from
      while (probe > 0 && /\s/.test(text[probe - 1])) probe -= 1
      for (const mark of ranges) {
        if (probe > mark.start && probe <= mark.end) {
          return { start: mark.start, end: from }
        }
      }
    }
    return null
  }
  if (from >= text.length) return null
  for (const mark of ranges) {
    if (from >= mark.start && from < mark.end) {
      return { start: mark.start, end: mark.end }
    }
  }
  if (wordDelete) {
    let probe = from
    while (probe < text.length && /\s/.test(text[probe])) probe += 1
    for (const mark of ranges) {
      if (probe >= mark.start && probe < mark.end) {
        return { start: from, end: mark.end }
      }
    }
  }
  return null
}
