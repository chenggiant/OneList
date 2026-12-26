import type { Mark, Node, NodeId, Placement, PlacementId, RichText } from '../domain'
import { formatDateRange, isValidIsoDate, normalizeDateRange } from '../dates.ts'

export type FormatKind = 'bold' | 'italic' | 'underline' | 'code'
export type TextRange = { start: number; end: number }
export type TextDiff = { start: number; oldEnd: number; newEnd: number }

const FORMAT_KINDS: FormatKind[] = ['bold', 'italic', 'underline', 'code']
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
    if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:') return null
    if (url.protocol === 'mailto:' && !url.pathname.trim()) return null
    return candidate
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

export function normalizeMarks(marks: Mark[], length: number): Mark[] {
  const result: Mark[] = []
  for (const kind of FORMAT_KINDS) {
    const ranges = marks
      .filter((mark): mark is Extract<Mark, { kind: FormatKind }> => mark.kind === kind)
      .map(mark => ({ start: Math.max(0, Math.min(mark.start, length)), end: Math.max(0, Math.min(mark.end, length)) }))
      .filter(range => range.end > range.start)
    for (const range of mergeRanges(ranges)) result.push({ kind, start: range.start, end: range.end })
  }
  const seen = new Set<string>()
  for (const mark of marks) {
    if (FORMAT_KINDS.includes(mark.kind as FormatKind)) continue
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
      const key = `date:${start}:${end}:${mark.date}:${endDate ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      result.push(endDate ? { kind: 'date', start, end, date: mark.date, endDate } : { kind: 'date', start, end, date: mark.date })
    }
  }
  return result.sort((a, b) => a.start - b.start || a.end - b.end || a.kind.localeCompare(b.kind))
}

export function applyTextEdit(doc: RichText, newText: string, anchor?: TextRange): RichText {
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
      const expected = formatDateRange(mark.date, mark.endDate)
      if (newText.slice(start, end) !== expected) return null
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
  if (!trimmed || !/^https?:\/\//i.test(trimmed) || /\s/.test(trimmed)) return null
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

const EXTERNAL_URL_SCAN = /https?:\/\/[^\s]+/gi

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
): { doc: RichText; caret: number; label: string } {
  const normalized = normalizeDateRange(rawDate, rawEndDate)
  const label = formatDateRange(normalized.date, normalized.endDate)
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
  const adjusted = applyTextEdit(doc, newText, { start: from, end: to })
  const marks = adjusted.marks.filter(mark => {
    if (mark.kind !== 'date') return true
    return mark.end <= markStart || mark.start >= markEnd
  })
  marks.push(
    normalized.endDate
      ? { kind: 'date', start: markStart, end: markEnd, date: normalized.date, endDate: normalized.endDate }
      : { kind: 'date', start: markStart, end: markEnd, date: normalized.date },
  )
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
): { doc: RichText; caret: number; label: string } {
  const normalized = normalizeDateRange(rawDate, rawEndDate)
  const label = formatDateRange(normalized.date, normalized.endDate)
  const from = Math.max(0, Math.min(target.start, doc.text.length))
  const to = Math.max(from, Math.min(target.end, doc.text.length))
  const newText = doc.text.slice(0, from) + label + doc.text.slice(to)
  const adjusted = applyTextEdit(doc, newText)
  const marks = adjusted.marks.filter(mark => {
    if (mark.kind !== 'date') return true
    return mark.end <= from || mark.start >= from + label.length
  })
  marks.push(
    normalized.endDate
      ? { kind: 'date', start: from, end: from + label.length, date: normalized.date, endDate: normalized.endDate }
      : { kind: 'date', start: from, end: from + label.length, date: normalized.date },
  )
  return {
    doc: { text: newText, marks: normalizeMarks(marks, newText.length) },
    caret: from + label.length,
    label,
  }
}

export function removeDateMark(
  doc: RichText,
  target: Extract<Mark, { kind: 'date' }>,
): { doc: RichText; caret: number } {
  const from = Math.max(0, Math.min(target.start, doc.text.length))
  let to = Math.max(from, Math.min(target.end, doc.text.length))
  if (doc.text[to] === ' ' && (from === 0 || doc.text[from - 1] === ' ')) to += 1
  const newText = doc.text.slice(0, from) + doc.text.slice(to)
  const adjusted = applyTextEdit(doc, newText)
  return { doc: adjusted, caret: from }
}
