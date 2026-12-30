import type { Cursor, LayoutMode, Mark, NodeId, RichText, TextColorId } from '../src/domain.ts'
import { isValidIsoDate, isValidTime } from '../src/dates.ts'
import { extractTokens } from '../src/search.ts'
import { CoreError } from './driver.ts'

export const MARK_KINDS: ReadonlySet<string> = new Set([
  'bold',
  'italic',
  'underline',
  'strike',
  'code',
  'color',
  'highlight',
  'link',
  'tag',
  'mention',
  'reference',
  'date',
])

export const SIMPLE_MARKS: ReadonlySet<string> = new Set([
  'bold',
  'italic',
  'underline',
  'strike',
  'code',
])

export const ATOMIC_MARK_KINDS: ReadonlySet<string> = new Set([
  'date',
  'reference',
  'tag',
  'mention',
])

export const ALL_TEXT_COLORS: readonly TextColorId[] = [
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'sky',
  'blue',
  'purple',
  'pink',
  'gray',
] as const

export const VALID_TEXT_COLORS: ReadonlySet<string> = new Set<string>(ALL_TEXT_COLORS)

export const ALL_LAYOUT_MODES: readonly LayoutMode[] = [
  'list',
  'numbered',
  'todo',
  'h1',
  'h2',
  'h3',
  'paragraph',
  'quote',
  'divider',
  'code',
  'board',
] as const

export const LAYOUT_MODES: ReadonlySet<LayoutMode> = new Set<LayoutMode>(ALL_LAYOUT_MODES)

export const CURSOR_TARGETS: ReadonlySet<string> = new Set(['content', 'note'])

export const SAFE_LINK_SCHEMES: ReadonlySet<string> = new Set([
  'http',
  'https',
  'mailto',
  'onelist',
  'workflowy',
])

const MARK_FIELDS: Record<string, ReadonlySet<string>> = {
  bold: new Set(['kind', 'start', 'end']),
  italic: new Set(['kind', 'start', 'end']),
  underline: new Set(['kind', 'start', 'end']),
  strike: new Set(['kind', 'start', 'end']),
  code: new Set(['kind', 'start', 'end']),
  color: new Set(['kind', 'start', 'end', 'color']),
  highlight: new Set(['kind', 'start', 'end', 'color']),
  link: new Set(['kind', 'start', 'end', 'href']),
  tag: new Set(['kind', 'start', 'end', 'value']),
  mention: new Set(['kind', 'start', 'end', 'value']),
  reference: new Set(['kind', 'start', 'end', 'target']),
  date: new Set(['kind', 'start', 'end', 'date']),
}

const DATE_REQUIRED_FIELDS = new Set(['kind', 'start', 'end', 'date'])
const DATE_ALLOWED_FIELDS = new Set(['kind', 'start', 'end', 'date', 'endDate', 'time', 'endTime'])

export const TITLE_LINK_PATTERN = /\[\[([^\[\]\r\n]+)\]\]/g

export class DocumentError extends CoreError {
  constructor(message: string) {
    super(400, message)
    this.name = 'DocumentError'
  }
}

function isStrictInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && Number.isSafeInteger(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasSameKeys(actual: string[], expected: ReadonlySet<string>): boolean {
  if (actual.length !== expected.size) return false
  for (const key of actual) {
    if (!expected.has(key)) return false
  }
  return true
}

function validateText(text: unknown, label = 'document'): string {
  if (typeof text !== 'string') {
    throw new DocumentError(`${label} text must be a string`)
  }
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1
        continue
      }
      throw new DocumentError(`${label} contains an invalid surrogate`)
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      throw new DocumentError(`${label} contains an invalid surrogate`)
    }
  }
  return text
}

export function utf16Length(text: string): number {
  return text.length
}

export function assertUtf16Offset(text: string, offset: unknown, label = 'offset'): number {
  if (!isStrictInt(offset)) {
    throw new DocumentError(`${label} must be an integer`)
  }
  if (offset < 0) {
    throw new DocumentError(`${label} must not be negative`)
  }
  if (offset > text.length) {
    throw new DocumentError(`${label} is outside the text range`)
  }
  if (offset > 0 && offset < text.length) {
    const prev = text.charCodeAt(offset - 1)
    const curr = text.charCodeAt(offset)
    if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
      throw new DocumentError(`${label} splits a UTF-16 surrogate pair`)
    }
  }
  return offset
}

export function utf16ToIndex(text: string, offset: number, label = 'offset'): number {
  validateText(text)
  return assertUtf16Offset(text, offset, label)
}

export function utf16Slice(text: string, start: number, end: number): string {
  validateText(text)
  const startIdx = assertUtf16Offset(text, start, 'start')
  const endIdx = assertUtf16Offset(text, end, 'end')
  if (startIdx > endIdx) {
    throw new DocumentError('start must not be after end')
  }
  return text.slice(startIdx, endIdx)
}

export function validateHref(href: unknown): string {
  if (typeof href !== 'string' || !href) {
    throw new DocumentError('link href must be a non-empty string')
  }
  if (href !== href.trim() || /[\s\x00-\x1f\x7f]/.test(href)) {
    throw new DocumentError('link href contains unsafe whitespace or control characters')
  }
  let parsed: URL
  try {
    parsed = new URL(href)
  } catch {
    throw new DocumentError('link href is not a valid URL')
  }
  const scheme = parsed.protocol.endsWith(':')
    ? parsed.protocol.slice(0, -1).toLowerCase()
    : parsed.protocol.toLowerCase()
  if (!SAFE_LINK_SCHEMES.has(scheme)) {
    throw new DocumentError('link href must use http, https, mailto, onelist, or workflowy')
  }
  if (scheme === 'http' || scheme === 'https') {
    if (!parsed.host || !parsed.hostname) {
      throw new DocumentError('link href must include a host')
    }
  } else if (scheme === 'onelist' || scheme === 'workflowy') {
    const fragment = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash
    if (!parsed.host && !parsed.pathname.trim() && !fragment.trim()) {
      throw new DocumentError(`${scheme} link href must include a target`)
    }
  } else if (!parsed.pathname.trim()) {
    throw new DocumentError('mailto link href must include an address')
  }
  return href
}

export function isSafeHref(href: unknown): boolean {
  try {
    validateHref(href)
    return true
  } catch {
    return false
  }
}

export function normalizeLayoutMode(value: unknown, fallback: LayoutMode = 'list'): LayoutMode {
  if (typeof value === 'string' && LAYOUT_MODES.has(value as LayoutMode)) {
    return value as LayoutMode
  }
  return fallback
}

export function validateLayoutMode(value: unknown): LayoutMode {
  if (typeof value === 'string' && LAYOUT_MODES.has(value as LayoutMode)) {
    return value as LayoutMode
  }
  throw new CoreError(400, 'Invalid layoutMode')
}

export function plainText(doc: RichText | string | null | undefined): string {
  if (typeof doc === 'string') return doc
  if (doc && typeof doc.text === 'string') return doc.text
  return ''
}

function validateMark(mark: unknown, text: string, utf16Len: number, index: number): Mark {
  if (!isPlainObject(mark)) {
    throw new DocumentError(`mark ${index} must be an object`)
  }
  const kind = mark.kind
  if (typeof kind !== 'string' || !MARK_KINDS.has(kind)) {
    throw new DocumentError(`mark ${index} has an unsupported kind`)
  }
  const keys = Object.keys(mark)
  if (kind === 'date') {
    for (const req of DATE_REQUIRED_FIELDS) {
      if (!(req in mark)) {
        throw new DocumentError(`mark ${index} has invalid fields`)
      }
    }
    for (const key of keys) {
      if (!DATE_ALLOWED_FIELDS.has(key)) {
        throw new DocumentError(`mark ${index} has invalid fields`)
      }
    }
  } else if (!hasSameKeys(keys, MARK_FIELDS[kind])) {
    throw new DocumentError(`mark ${index} has invalid fields`)
  }

  const start = mark.start
  const end = mark.end
  if (!isStrictInt(start) || !isStrictInt(end)) {
    throw new DocumentError(`mark ${index} offsets must be integers`)
  }
  if (start < 0 || end > utf16Len || start >= end) {
    throw new DocumentError(`mark ${index} offsets are outside the text range`)
  }
  assertUtf16Offset(text, start, `mark ${index} start`)
  assertUtf16Offset(text, end, `mark ${index} end`)

  if (SIMPLE_MARKS.has(kind)) {
    return { kind: kind as 'bold' | 'italic' | 'underline' | 'strike' | 'code', start, end }
  }
  if (kind === 'color' || kind === 'highlight') {
    const color = mark.color
    if (typeof color !== 'string' || !VALID_TEXT_COLORS.has(color)) {
      throw new DocumentError(`mark ${index} color must be a supported color`)
    }
    return { kind, start, end, color: color as TextColorId }
  }
  if (kind === 'link') {
    return { kind: 'link', start, end, href: validateHref(mark.href) }
  }
  if (kind === 'tag' || kind === 'mention') {
    const value = mark.value
    if (typeof value !== 'string' || !value.trim()) {
      throw new DocumentError(`mark ${index} value must be a non-empty string`)
    }
    return { kind, start, end, value }
  }
  if (kind === 'date') {
    const dateVal = mark.date
    if (typeof dateVal !== 'string' || !isValidIsoDate(dateVal)) {
      throw new DocumentError(`mark ${index} date must be a valid YYYY-MM-DD string`)
    }
    const result: Extract<Mark, { kind: 'date' }> = {
      kind: 'date',
      start,
      end,
      date: dateVal,
    }
    if ('endDate' in mark) {
      const endVal = mark.endDate
      if (typeof endVal !== 'string' || !isValidIsoDate(endVal) || endVal < dateVal) {
        throw new DocumentError(`mark ${index} endDate must be a valid YYYY-MM-DD string >= date`)
      }
      result.endDate = endVal
    }
    if ('time' in mark) {
      const timeVal = mark.time
      if (typeof timeVal !== 'string' || !isValidTime(timeVal)) {
        throw new DocumentError(`mark ${index} time must be a valid HH:MM string`)
      }
      result.time = timeVal
    }
    if ('endTime' in mark) {
      const endTimeVal = mark.endTime
      if (typeof endTimeVal !== 'string' || !isValidTime(endTimeVal)) {
        throw new DocumentError(`mark ${index} endTime must be a valid HH:MM string`)
      }
      result.endTime = endTimeVal
    }
    return result
  }
  const target = mark.target
  if (typeof target !== 'string' || !target.trim()) {
    throw new DocumentError(`mark ${index} target must be a non-empty string`)
  }
  return { kind: 'reference', start, end, target: target as NodeId }
}

export function parseRichText(
  value: unknown,
  opts: { allowString?: boolean; label?: string } = {},
): RichText {
  const allowString = opts.allowString ?? false
  const label = opts.label ?? 'document'
  if (typeof value === 'string' && allowString) {
    const text = validateText(value, label)
    return { text, marks: [] }
  }
  if (!isPlainObject(value)) {
    throw new DocumentError(`${label} must be an object with text and marks`)
  }
  const keys = Object.keys(value)
  if (keys.length !== 2 || !('text' in value) || !('marks' in value)) {
    throw new DocumentError(`${label} must contain only text and marks`)
  }
  const text = validateText(value.text, label)
  const marks = value.marks
  if (!Array.isArray(marks)) {
    throw new DocumentError(`${label} marks must be an array`)
  }
  const utf16Len = utf16Length(text)
  const parsedMarks = marks.map((mark, index) => validateMark(mark, text, utf16Len, index))
  return { text, marks: parsedMarks }
}

export function sanitizeRichText(
  value: unknown,
  opts: { allowString?: boolean; label?: string } = {},
): RichText {
  return parseRichText(value, opts)
}

export function sanitizeDocument(
  value: unknown,
  opts: { allowString?: boolean; label?: string } = {},
): RichText {
  return parseRichText(value, opts)
}

export function parseRichTextSafe(rawJson: string | null | undefined): RichText | null {
  if (!rawJson) return null
  try {
    const raw: unknown = JSON.parse(rawJson)
    return parseRichText(raw)
  } catch {
    return null
  }
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJson)
  }
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalizeJson(value[key])
    }
    return sorted
  }
  return value
}

export function serializeRichText(document: RichText): string {
  const parsed = parseRichText(document)
  return JSON.stringify(canonicalizeJson(parsed))
}

export function validateCursor(cursor: unknown, text: string, label = 'cursor'): Cursor {
  if (!isPlainObject(cursor)) {
    throw new DocumentError(`${label} must be an object`)
  }
  const placementId = cursor.placementId
  if (placementId !== undefined && placementId !== null && typeof placementId !== 'string') {
    throw new DocumentError(`${label} placementId must be a string or null`)
  }
  if ('target' in cursor && cursor.target !== undefined && cursor.target !== null) {
    if (typeof cursor.target !== 'string' || !CURSOR_TARGETS.has(cursor.target)) {
      throw new DocumentError(`${label} target must be 'content' or 'note'`)
    }
  }
  const start = 'start' in cursor && cursor.start !== undefined ? cursor.start : 0
  const end = 'end' in cursor && cursor.end !== undefined ? cursor.end : 0
  const utf16Len = utf16Length(text)
  if (!isStrictInt(start) || !isStrictInt(end)) {
    throw new DocumentError(`${label} offsets must be integers`)
  }
  if (start < 0 || end < start || end > utf16Len) {
    throw new DocumentError(`${label} offsets are outside the text range`)
  }
  assertUtf16Offset(text, start, `${label} start`)
  assertUtf16Offset(text, end, `${label} end`)
  return cursor as unknown as Cursor
}

export function splitRichText(document: RichText, offset: number): [RichText, RichText] {
  const parsed = parseRichText(document)
  const text = parsed.text
  const utf16Len = utf16Length(text)
  if (!isStrictInt(offset)) {
    throw new DocumentError('split offset must be an integer')
  }
  if (offset < 0 || offset > utf16Len) {
    throw new DocumentError('split offset is outside the text range')
  }
  const index = assertUtf16Offset(text, offset, 'split offset')
  const leftMarks: Mark[] = []
  const rightMarks: Mark[] = []
  for (const mark of parsed.marks) {
    const { start, end } = mark
    if (ATOMIC_MARK_KINDS.has(mark.kind) && start < offset && offset < end) {
      continue
    }
    if (start < offset) {
      const clippedEnd = Math.min(end, offset)
      if (clippedEnd > start) {
        leftMarks.push({ ...mark, start, end: clippedEnd })
      }
    }
    if (end > offset) {
      const shiftedStart = Math.max(start, offset) - offset
      const shiftedEnd = end - offset
      if (shiftedEnd > shiftedStart) {
        rightMarks.push({ ...mark, start: shiftedStart, end: shiftedEnd })
      }
    }
  }
  return [
    { text: text.slice(0, index), marks: leftMarks },
    { text: text.slice(index), marks: rightMarks },
  ]
}

export function extractTags(doc: RichText | string): string[] {
  const text = plainText(doc)
  const seen = new Set<string>()
  const result: string[] = []
  if (text) {
    const { tokens } = extractTokens(text)
    for (const token of tokens) {
      if (token.kind === 'tag' && !seen.has(token.normalized)) {
        seen.add(token.normalized)
        result.push(token.normalized)
      }
    }
  }
  if (typeof doc !== 'string' && Array.isArray(doc.marks)) {
    for (const mark of doc.marks) {
      if (mark.kind === 'tag') {
        const normalized = mark.value.replace(/^#/, '').toLowerCase()
        if (normalized && !seen.has(normalized)) {
          seen.add(normalized)
          result.push(normalized)
        }
      }
    }
  }
  return result
}

export function extractMentions(doc: RichText | string): string[] {
  const text = plainText(doc)
  const seen = new Set<string>()
  const result: string[] = []
  if (text) {
    const { tokens } = extractTokens(text)
    for (const token of tokens) {
      if (token.kind === 'mention' && !seen.has(token.normalized)) {
        seen.add(token.normalized)
        result.push(token.normalized)
      }
    }
  }
  if (typeof doc !== 'string' && Array.isArray(doc.marks)) {
    for (const mark of doc.marks) {
      if (mark.kind === 'mention') {
        const normalized = mark.value.replace(/^@/, '').toLowerCase()
        if (normalized && !seen.has(normalized)) {
          seen.add(normalized)
          result.push(normalized)
        }
      }
    }
  }
  return result
}

export interface ExtractedBacklinkTargets {
  referenceIds: string[]
  titleLinks: string[]
}

export function extractBacklinkTargets(doc: RichText | string): ExtractedBacklinkTargets {
  const text = plainText(doc)
  const marks = typeof doc === 'string' ? [] : (doc.marks ?? [])
  const referenceIds: string[] = []
  const seenRefs = new Set<string>()
  const referenceRanges: Array<[number, number]> = []

  for (const mark of marks) {
    if (mark.kind !== 'reference') continue
    referenceRanges.push([mark.start, mark.end])
    if (!seenRefs.has(mark.target)) {
      seenRefs.add(mark.target)
      referenceIds.push(mark.target)
    }
  }

  const titleLinks: string[] = []
  const seenTitles = new Set<string>()
  if (text.includes('[[')) {
    const re = new RegExp(TITLE_LINK_PATTERN.source, 'g')
    let match: RegExpExecArray | null
    while ((match = re.exec(text)) !== null) {
      const title = match[1]
      if (!title || !title.trim()) continue
      const start = match.index
      const end = start + match[0].length
      if (referenceRanges.some(([rs, reEnd]) => rs < end && start < reEnd)) {
        continue
      }
      if (!seenTitles.has(title)) {
        seenTitles.add(title)
        titleLinks.push(title)
      }
    }
  }

  return { referenceIds, titleLinks }
}

export interface DocumentBacklinkEntry {
  target_node_id: string
  start_offset: number
  end_offset: number
  display_text: string
}

export function backlinkEntries(
  document: RichText,
  resolvers: {
    targetExists: (targetNodeId: string) => boolean
    resolveTitle: (title: string) => string | null | undefined
  },
): DocumentBacklinkEntry[] {
  const parsed = parseRichText(document)
  const text = parsed.text
  const entries: DocumentBacklinkEntry[] = []
  const seen = new Set<string>()
  const referenceRanges: Array<[number, number]> = []

  for (const mark of parsed.marks) {
    if (mark.kind !== 'reference') continue
    const { start, end, target } = mark
    referenceRanges.push([start, end])
    if (!resolvers.targetExists(target)) continue
    const key = `${target}\0${start}`
    if (seen.has(key)) continue
    seen.add(key)
    entries.push({
      target_node_id: target,
      start_offset: start,
      end_offset: end,
      display_text: utf16Slice(text, start, end),
    })
  }

  if (text.includes('[[')) {
    const re = new RegExp(TITLE_LINK_PATTERN.source, 'g')
    let match: RegExpExecArray | null
    while ((match = re.exec(text)) !== null) {
      const title = match[1]
      if (!title || !title.trim()) continue
      const start = match.index
      const end = start + match[0].length
      if (referenceRanges.some(([rs, reEnd]) => rs < end && start < reEnd)) {
        continue
      }
      const target = resolvers.resolveTitle(title)
      if (!target) continue
      const key = `${target}\0${start}`
      if (seen.has(key)) continue
      seen.add(key)
      entries.push({
        target_node_id: target,
        start_offset: start,
        end_offset: end,
        display_text: match[0],
      })
    }
  }

  entries.sort((a, b) => {
    if (a.start_offset !== b.start_offset) return a.start_offset - b.start_offset
    if (a.end_offset !== b.end_offset) return a.end_offset - b.end_offset
    return a.target_node_id < b.target_node_id ? -1 : a.target_node_id > b.target_node_id ? 1 : 0
  })

  return entries
}
