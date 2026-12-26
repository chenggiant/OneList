import type { BacklinkEntry, Mark, Node, NodeId, PlacementId, TextColorId, Workspace } from './domain.ts'
import { placementStats, workspaceIndex, type Row } from './workspace.ts'
import {
  dateRangeHasMonth,
  dateRangeHasWeekday,
  dateRangesOverlap,
  isValidIsoDate,
  parseMonthName,
  parseNumericDate,
  parseSingleDateExpression,
  parseWeekdayName,
  parseYearToken,
  type WeekStart,
} from './dates.ts'

export type CompletionOperator = 'completed' | 'incomplete'
export type PropertyOperator =
  | 'hasNote'
  | 'hasFile'
  | 'hasImage'
  | 'hasDate'
  | 'hasLink'
  | 'hasVideo'
  | 'isMirror'
  | 'isBacklinks'
  | 'isTodo'
  | 'isNumbered'
  | 'isH1'
  | 'isH2'
  | 'isH3'
  | 'isHeading'
  | 'isParagraph'
  | 'isQuote'
  | 'isDivider'
  | 'isBoard'
  | 'isTable'
  | 'isCodeBlock'
  | 'isBullet'
export type FormatStyleValue = 'bold' | 'italic' | 'underline' | 'strike' | 'code'
export type FormatFilter =
  | { kind: 'textStyle'; style: FormatStyleValue }
  | { kind: 'textColor'; color: TextColorId | 'any' }
  | { kind: 'highlight'; color: TextColorId | 'any' }
  | { kind: 'color'; color: TextColorId | 'any' }
export type TextTerm = { value: string; exact: boolean }
export type TimeFilterField = 'createdAt' | 'updatedAt' | 'completedAt'
export type TimeFilter = {
  field: TimeFilterField
  startMs: number
  endMs: number | null
}
export type DateFilter = (
  | { op: 'range'; start: string; end: string; allowTextFallback?: string }
  | { op: 'month'; month: number }
  | { op: 'before'; date: string }
  | { op: 'after'; date: string }
  | { op: 'weekday'; weekday: number }
) & { requireDate?: boolean }
export type QueryTokenKind =
  | 'text'
  | 'tag'
  | 'mention'
  | 'completed'
  | 'incomplete'
  | 'property'
  | 'format'
  | 'date'
  | 'time'
  | 'excluded'
  | 'excludedTag'
  | 'excludedMention'
  | 'excludedCompletion'
  | 'excludedProperty'
  | 'excludedFormat'
  | 'excludedDate'
  | 'excludedTime'
  | 'inNote'
  | 'excludedInNote'
  | 'inBacklink'
  | 'excludedInBacklink'
  | 'or'
  | 'nested'

export type QueryToken = { raw: string; value: string; kind: QueryTokenKind; start: number; end: number }
export type QueryClause = {
  text: string[]
  textTerms: TextTerm[]
  noteText: string[]
  noteTerms: TextTerm[]
  excludedNoteText: string[]
  excludedNoteTerms: TextTerm[]
  backlinkText: string[]
  backlinkTerms: TextTerm[]
  excludedBacklinkText: string[]
  excludedBacklinkTerms: TextTerm[]
  tags: string[]
  mentions: string[]
  completion: CompletionOperator[]
  excludedCompletion: CompletionOperator[]
  properties: PropertyOperator[]
  excludedProperties: PropertyOperator[]
  formatFilters: FormatFilter[]
  excludedFormatFilters: FormatFilter[]
  dateFilters: DateFilter[]
  excludedDateFilters: DateFilter[]
  timeFilters: TimeFilter[]
  excludedTimeFilters: TimeFilter[]
  excluded: string[]
  excludedTerms: TextTerm[]
  excludedTags: string[]
  excludedMentions: string[]
  ancestors: QueryClause[]
}
export type Query = QueryClause & {
  raw: string
  tokens: QueryToken[]
  branches: QueryClause[]
}

export type RawQueryToken = {
  raw: string
  value: string
  start: number
  end: number
  quoted?: boolean
  quotedPrefix?: string
  quotedValue?: string
}

export type HighlightTerms = {
  textTerms: TextTerm[]
  tags: string[]
  mentions: string[]
  dateFilters: DateFilter[]
  hasDateProperty: boolean
}

export type ExtractedToken = {
  kind: 'tag' | 'mention'
  value: string
  normalized: string
  raw: string
  start: number
  end: number
}

export type Extracted = { tokens: ExtractedToken[]; tags: Set<string>; mentions: Set<string> }

export type HighlightPart = {
  text: string
  hit: boolean
  kind?: 'text' | 'tag' | 'mention'
  token?: string
}

export type SearchOptions = {
  showCompleted?: boolean
  keepPlacementId?: PlacementId
  keepPlacementIds?: ReadonlySet<PlacementId>
  attachmentNodeIds?: ReadonlySet<NodeId>
  imageNodeIds?: ReadonlySet<NodeId>
  videoNodeIds?: ReadonlySet<NodeId>
  backlinkTargetIds?: ReadonlySet<NodeId>
  backlinks?: readonly BacklinkEntry[]
  tagColors?: ReadonlyMap<string, string> | Readonly<Record<string, string>>
  weekStart?: WeekStart
  now?: Date
}
export type MatchedFields = { text: boolean; note: boolean }
export type SearchResult = {
  query: Query
  rows: Row[]
  hits: Set<PlacementId>
  matchedFields: Map<PlacementId, MatchedFields>
}

const IGNORED_PATTERN =
  /(?:https?:\/\/|www\.)[^\s<>()]+|`[^`\n]*`|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu
const TAG_BODY_CHAR = /[\p{L}\p{N}\p{M}_\-\p{Extended_Pictographic}\uFE0F\u200D\u20E3]/u
const TAG_TOKEN_PATTERN =
  /(?<![\p{L}\p{N}\p{M}_#/])#([\p{L}\p{N}\p{M}_\-\p{Extended_Pictographic}\uFE0F\u200D\u20E3]+)/gu
const MENTION_TOKEN_PATTERN =
  /(?<![\p{L}\p{N}\p{M}_@./+-])@([\p{L}\p{N}\p{M}_\-\p{Extended_Pictographic}\uFE0F\u200D\u20E3]+)/gu

function hasTagContent(value: string): boolean {
  return [...value].some(ch => ch !== '\uFE0F' && ch !== '\u200D')
}

function maskIgnored(text: string): string {
  let masked = ''
  let cursor = 0
  for (const match of text.matchAll(IGNORED_PATTERN)) {
    const start = match.index
    const end = start + match[0].length
    masked += text.slice(cursor, start) + ' '.repeat(end - start)
    cursor = end
  }
  return masked + text.slice(cursor)
}

export function extractTokens(text: string): Extracted {
  const masked = maskIgnored(text)
  const tokens: ExtractedToken[] = []
  for (const pattern of [TAG_TOKEN_PATTERN, MENTION_TOKEN_PATTERN]) {
    const kind = pattern === TAG_TOKEN_PATTERN ? 'tag' : 'mention'
    pattern.lastIndex = 0
    for (const match of masked.matchAll(pattern)) {
      const value = text.slice(match.index + 1, match.index + match[0].length)
      if (!hasTagContent(value)) continue
      tokens.push({
        kind,
        value,
        normalized: value.toLowerCase(),
        raw: text.slice(match.index, match.index + match[0].length),
        start: match.index,
        end: match.index + match[0].length,
      })
    }
  }
  tokens.sort((a, b) => a.start - b.start)
  const tags = new Set<string>()
  const mentions = new Set<string>()
  for (const token of tokens) {
    if (token.kind === 'tag') tags.add(token.normalized)
    else mentions.add(token.normalized)
  }
  return { tokens, tags, mentions }
}

export function tokenizeQuery(raw: string): RawQueryToken[] {
  const tokens: RawQueryToken[] = []
  let index = 0
  while (index < raw.length) {
    while (index < raw.length && /\s/.test(raw[index])) index++
    if (index >= raw.length) break
    const start = index
    if (raw[index] === '"') {
      index++
      let value = ''
      while (index < raw.length && raw[index] !== '"') {
        if (raw[index] === '\\' && index + 1 < raw.length) {
          value += raw[index + 1]
          index += 2
        } else {
          value += raw[index]
          index++
        }
      }
      if (index < raw.length && raw[index] === '"') index++
      tokens.push({ raw: raw.slice(start, index), value, start, end: index, quoted: true })
    } else {
      let value = ''
      let hasQuotedSegment = false
      let quotedPrefix: string | undefined
      let quotedValue: string | undefined
      while (index < raw.length && !/\s/.test(raw[index])) {
        if (raw[index] === '"') {
          if (!hasQuotedSegment) {
            quotedPrefix = raw.slice(start, index)
          }
          hasQuotedSegment = true
          index++
          let seg = ''
          while (index < raw.length && raw[index] !== '"') {
            if (raw[index] === '\\' && index + 1 < raw.length) {
              seg += raw[index + 1]
              index += 2
            } else {
              seg += raw[index]
              index++
            }
          }
          if (index < raw.length && raw[index] === '"') index++
          quotedValue = (quotedValue ?? '') + seg
          value += seg
        } else {
          value += raw[index]
          index++
        }
      }
      const rawToken = raw.slice(start, index)
      if (hasQuotedSegment) {
        tokens.push({ raw: rawToken, value, start, end: index, quoted: true, quotedPrefix, quotedValue })
      } else {
        tokens.push({ raw: rawToken, value: rawToken, start, end: index })
      }
    }
  }
  return tokens
}

function emptyClause(): QueryClause {
  return {
    text: [],
    textTerms: [],
    noteText: [],
    noteTerms: [],
    excludedNoteText: [],
    excludedNoteTerms: [],
    backlinkText: [],
    backlinkTerms: [],
    excludedBacklinkText: [],
    excludedBacklinkTerms: [],
    tags: [],
    mentions: [],
    completion: [],
    excludedCompletion: [],
    properties: [],
    excludedProperties: [],
    formatFilters: [],
    excludedFormatFilters: [],
    dateFilters: [],
    excludedDateFilters: [],
    timeFilters: [],
    excludedTimeFilters: [],
    excluded: [],
    excludedTerms: [],
    excludedTags: [],
    excludedMentions: [],
    ancestors: [],
  }
}

function clauseHasTerms(clause: QueryClause): boolean {
  return (
    clause.text.length > 0
    || clause.noteText.length > 0
    || clause.excludedNoteText.length > 0
    || clause.backlinkText.length > 0
    || clause.excludedBacklinkText.length > 0
    || clause.tags.length > 0
    || clause.mentions.length > 0
    || clause.completion.length > 0
    || clause.excludedCompletion.length > 0
    || clause.properties.length > 0
    || clause.excludedProperties.length > 0
    || clause.formatFilters.length > 0
    || clause.excludedFormatFilters.length > 0
    || clause.dateFilters.length > 0
    || clause.excludedDateFilters.length > 0
    || clause.timeFilters.length > 0
    || clause.excludedTimeFilters.length > 0
    || clause.excluded.length > 0
    || clause.excludedTags.length > 0
    || clause.excludedMentions.length > 0
  )
}

function propertyFor(lower: string): PropertyOperator | null {
  if (lower === 'has:note' || lower === 'in:note') return 'hasNote'
  if (lower === 'has:file' || lower === 'has:attachment') return 'hasFile'
  if (lower === 'has:image') return 'hasImage'
  if (lower === 'has:date') return 'hasDate'
  if (lower === 'has:link' || lower === 'has:links') return 'hasLink'
  if (lower === 'has:video' || lower === 'has:videos') return 'hasVideo'
  if (lower === 'is:mirror' || lower === 'is:mirrored') return 'isMirror'
  if (lower === 'is:backlinks' || lower === 'is:backlink' || lower === 'in:backlink' || lower === 'has:backlink' || lower === 'has:backlinks') return 'isBacklinks'
  if (lower === 'is:todo' || lower === 'is:to-do') return 'isTodo'
  if (lower === 'is:numbered' || lower === 'is:number') return 'isNumbered'
  if (lower === 'is:h1') return 'isH1'
  if (lower === 'is:h2') return 'isH2'
  if (lower === 'is:h3') return 'isH3'
  if (lower === 'is:heading') return 'isHeading'
  if (lower === 'is:paragraph' || lower === 'is:p') return 'isParagraph'
  if (lower === 'is:quote' || lower === 'is:blockquote') return 'isQuote'
  if (lower === 'is:divider') return 'isDivider'
  if (lower === 'is:board') return 'isBoard'
  if (lower === 'is:table') return 'isTable'
  if (lower === 'is:code-block' || lower === 'is:codeblock' || lower === 'is:code') return 'isCodeBlock'
  if (lower === 'is:bullet' || lower === 'is:bullets' || lower === 'is:list') return 'isBullet'
  return null
}

const VALID_COLOR_MAP: Record<string, TextColorId> = {
  red: 'red',
  orange: 'orange',
  yellow: 'yellow',
  green: 'green',
  teal: 'teal',
  cyan: 'teal',
  sky: 'sky',
  blue: 'blue',
  purple: 'purple',
  pink: 'pink',
  gray: 'gray',
  grey: 'gray',
}

const FORMAT_STYLE_MAP: Record<string, FormatStyleValue> = {
  bold: 'bold',
  italic: 'italic',
  underline: 'underline',
  strike: 'strike',
  strikethrough: 'strike',
  code: 'code',
}

function parseColorValue(raw: string): TextColorId | 'any' | null {
  if (raw === 'any') return 'any'
  return VALID_COLOR_MAP[raw] ?? null
}

function parseFormatFilter(lower: string): FormatFilter | null {
  if (lower.startsWith('text:') && lower.length > 5) {
    const spec = lower.slice(5)
    if (spec in FORMAT_STYLE_MAP) {
      return { kind: 'textStyle', style: FORMAT_STYLE_MAP[spec] }
    }
    const color = parseColorValue(spec)
    if (color) return { kind: 'textColor', color }
    return null
  }
  if (lower.startsWith('highlight:') && lower.length > 10) {
    const color = parseColorValue(lower.slice(10))
    if (color) return { kind: 'highlight', color }
    return null
  }
  if (lower.startsWith('color:') && lower.length > 6) {
    const color = parseColorValue(lower.slice(6))
    if (color) return { kind: 'color', color }
    return null
  }
  return null
}

function parsePrefixedDateFilter(lower: string, now: Date, weekStart: WeekStart = 'sunday'): DateFilter | null {
  if (lower.startsWith('date:') && lower.length > 5) {
    const parsed = parseSingleDateExpression(lower.slice(5), now, weekStart)
    if (parsed) return { op: 'range', start: parsed.date, end: parsed.endDate ?? parsed.date }
    return null
  }
  if (lower.startsWith('date-before:') && lower.length > 12) {
    const parsed = parseSingleDateExpression(lower.slice(12), now, weekStart)
    if (parsed) return { op: 'before', date: parsed.date }
    return null
  }
  if (lower.startsWith('date-after:') && lower.length > 11) {
    const parsed = parseSingleDateExpression(lower.slice(11), now, weekStart)
    if (parsed) return { op: 'after', date: parsed.endDate ?? parsed.date }
    return null
  }
  if (lower.startsWith('day-of-week:') && lower.length > 12) {
    const weekday = parseWeekdayName(lower.slice(12))
    if (weekday !== null) return { op: 'weekday', weekday }
    return null
  }
  return null
}

function parseIsoUtcBounds(iso: string): { startMs: number; endMs: number } | null {
  if (!isValidIsoDate(iso)) return null
  const y = Number(iso.slice(0, 4))
  const m = Number(iso.slice(5, 7))
  const d = Number(iso.slice(8, 10))
  return {
    startMs: Date.UTC(y, m - 1, d, 0, 0, 0, 0),
    endMs: Date.UTC(y, m - 1, d, 23, 59, 59, 999),
  }
}

function parseTimeframeSpec(spec: string, now: Date, weekStart: WeekStart = 'sunday'): { startMs: number; endMs: number | null } | null {
  if (!spec) return null
  const rel = /^(\d+)(mins|min|mo|m|hrs|hr|h|d|w|y)$/.exec(spec)
  if (rel) {
    const amount = Number(rel[1])
    const unit = rel[2]
    if (!Number.isFinite(amount) || amount <= 0) return null
    let deltaMs = 0
    if (unit === 'min' || unit === 'mins') deltaMs = amount * 60_000
    else if (unit === 'h' || unit === 'hr' || unit === 'hrs') deltaMs = amount * 3_600_000
    else if (unit === 'd') deltaMs = amount * 86_400_000
    else if (unit === 'w') deltaMs = amount * 7 * 86_400_000
    else if (unit === 'm' || unit === 'mo') deltaMs = amount * 30 * 86_400_000
    else if (unit === 'y') deltaMs = amount * 365 * 86_400_000
    else return null
    return { startMs: now.getTime() - deltaMs, endMs: null }
  }

  const y = now.getUTCFullYear()
  const m = now.getUTCMonth()
  const d = now.getUTCDate()
  if (spec === 'today') {
    return { startMs: Date.UTC(y, m, d, 0, 0, 0, 0), endMs: Date.UTC(y, m, d, 23, 59, 59, 999) }
  }
  if (spec === 'yesterday') {
    return { startMs: Date.UTC(y, m, d - 1, 0, 0, 0, 0), endMs: Date.UTC(y, m, d - 1, 23, 59, 59, 999) }
  }
  if (spec === 'this-week') {
    const dow = now.getUTCDay()
    const offsetFromStart = weekStart === 'monday' ? (dow + 6) % 7 : dow
    const startDay = d - offsetFromStart
    return {
      startMs: Date.UTC(y, m, startDay, 0, 0, 0, 0),
      endMs: Date.UTC(y, m, startDay + 6, 23, 59, 59, 999),
    }
  }
  if (spec === 'last-week') {
    const dow = now.getUTCDay()
    const offsetFromStart = weekStart === 'monday' ? (dow + 6) % 7 : dow
    const startDay = d - offsetFromStart - 7
    return {
      startMs: Date.UTC(y, m, startDay, 0, 0, 0, 0),
      endMs: Date.UTC(y, m, startDay + 6, 23, 59, 59, 999),
    }
  }
  if (spec === 'this-month') {
    return {
      startMs: Date.UTC(y, m, 1, 0, 0, 0, 0),
      endMs: Date.UTC(y, m + 1, 0, 23, 59, 59, 999),
    }
  }
  if (spec === 'last-month') {
    return {
      startMs: Date.UTC(y, m - 1, 1, 0, 0, 0, 0),
      endMs: Date.UTC(y, m, 0, 23, 59, 59, 999),
    }
  }
  if (spec === 'this-year') {
    return {
      startMs: Date.UTC(y, 0, 1, 0, 0, 0, 0),
      endMs: Date.UTC(y, 11, 31, 23, 59, 59, 999),
    }
  }
  if (spec === 'last-year') {
    return {
      startMs: Date.UTC(y - 1, 0, 1, 0, 0, 0, 0),
      endMs: Date.UTC(y - 1, 11, 31, 23, 59, 59, 999),
    }
  }

  const rangeParts = spec.split('..')
  if (rangeParts.length === 2 && rangeParts[0] && rangeParts[1]) {
    const left = parseIsoUtcBounds(rangeParts[0])
    const right = parseIsoUtcBounds(rangeParts[1])
    if (left && right) {
      return {
        startMs: Math.min(left.startMs, right.startMs),
        endMs: Math.max(left.endMs, right.endMs),
      }
    }
    return null
  }

  const single = parseIsoUtcBounds(spec)
  if (single) return single
  return null
}

function parsePrefixedTimeFilter(lower: string, now: Date, weekStart: WeekStart = 'sunday'): TimeFilter | null {
  let field: TimeFilterField | null = null
  let spec = ''
  if (lower.startsWith('created:') && lower.length > 8) {
    field = 'createdAt'
    spec = lower.slice(8)
  } else if (lower.startsWith('changed:') && lower.length > 8) {
    field = 'updatedAt'
    spec = lower.slice(8)
  } else if (lower.startsWith('last-changed:') && lower.length > 13) {
    field = 'updatedAt'
    spec = lower.slice(13)
  } else if (lower.startsWith('completed:') && lower.length > 10) {
    field = 'completedAt'
    spec = lower.slice(10)
  }
  if (!field) return null
  const bounds = parseTimeframeSpec(spec, now, weekStart)
  if (!bounds) return null
  return { field, startMs: bounds.startMs, endMs: bounds.endMs }
}

function pushUnique<T>(list: T[], value: T) {
  if (!list.includes(value)) list.push(value)
}

const SINGLE_NATURAL_DATES = new Set(['today', 'tomorrow', 'yesterday'])

type BareDateMatch = {
  filter: DateFilter
  consumed: number
  negated: boolean
}

function matchBareDatePhrase(
  rawTokens: RawQueryToken[],
  index: number,
  now: Date,
  weekStart: WeekStart = 'sunday',
): BareDateMatch | null {
  const first = rawTokens[index]
  if (!first || first.quoted || first.raw.startsWith('"')) return null
  const negated = first.value.startsWith('-') && first.value.length > 1
  const firstWord = negated ? first.value.slice(1) : first.value
  const isUnquoted = (idx: number) =>
    idx < rawTokens.length && !rawTokens[idx].quoted && !rawTokens[idx].raw.startsWith('"')

  // Bare range `<left> - <right>` or `<left> to <right>` (1-, 2-, or 3-token endpoints, unnegated)
  if (!negated) {
    for (const leftLen of [3, 2, 1]) {
      const sepIdx = index + leftLen
      if (sepIdx >= rawTokens.length) continue
      const sepToken = rawTokens[sepIdx]
      if (sepToken.quoted || sepToken.raw.startsWith('"')) continue
      const sepLower = sepToken.raw.toLowerCase()
      if (sepToken.raw !== '-' && sepLower !== 'to') continue
      let leftUnquoted = true
      for (let k = index; k < sepIdx; k++) {
        if (!isUnquoted(k)) { leftUnquoted = false; break }
      }
      if (!leftUnquoted) continue
      const leftText = rawTokens.slice(index, sepIdx).map(t => t.value).join(' ')
      const leftDate = parseSingleDateExpression(leftText, now, weekStart)
      if (!leftDate) continue
      for (const rightLen of [3, 2, 1]) {
        const rightEnd = sepIdx + 1 + rightLen
        if (rightEnd > rawTokens.length) continue
        let allUnquoted = true
        for (let k = sepIdx + 1; k < rightEnd; k++) {
          if (!isUnquoted(k)) { allUnquoted = false; break }
        }
        if (!allUnquoted) continue
        const rightText = rawTokens.slice(sepIdx + 1, rightEnd).map(t => t.value).join(' ')
        const rightDate = parseSingleDateExpression(rightText, now, weekStart)
        if (!rightDate) continue
        const leftEndIso = leftDate.endDate ?? leftDate.date
        const rightEndIso = rightDate.endDate ?? rightDate.date
        const startIso = leftDate.date <= rightDate.date ? leftDate.date : rightDate.date
        const endIso = leftEndIso >= rightEndIso ? leftEndIso : rightEndIso
        return { filter: { op: 'range', start: startIso, end: endIso }, consumed: leftLen + 1 + rightLen, negated: false }
      }
    }
  }

  // 3-token phrases: `in 2 days`, `2 days ago`, `next 7 days`, `last 7 days`, `Dec 25, 2026`, `25 Dec 2026`
  if (isUnquoted(index + 1) && isUnquoted(index + 2)) {
    const phrase3 = `${firstWord} ${rawTokens[index + 1].value} ${rawTokens[index + 2].value}`
    const parsed3 = parseSingleDateExpression(phrase3, now, weekStart)
    if (parsed3) {
      return {
        filter: { op: 'range', start: parsed3.date, end: parsed3.endDate ?? parsed3.date },
        consumed: 3,
        negated,
      }
    }
  }

  // 2-token phrases: `this week`, `next month`, `next friday`, `Dec 25`, `25 Dec`, `Dec 2026`
  if (isUnquoted(index + 1)) {
    const phrase2 = `${firstWord} ${rawTokens[index + 1].value}`
    const parsed2 = parseSingleDateExpression(phrase2, now, weekStart)
    if (parsed2) {
      return {
        filter: { op: 'range', start: parsed2.date, end: parsed2.endDate ?? parsed2.date },
        consumed: 2,
        negated,
      }
    }
  }

  // 1-token semantic date expressions
  const lower = firstWord.toLowerCase()
  if (SINGLE_NATURAL_DATES.has(lower)) {
    const parsed = parseSingleDateExpression(lower, now, weekStart)!
    return { filter: { op: 'range', start: parsed.date, end: parsed.endDate ?? parsed.date }, consumed: 1, negated }
  }
  const month = parseMonthName(firstWord)
  if (month !== null) {
    return { filter: { op: 'month', month }, consumed: 1, negated }
  }
  const weekday = parseWeekdayName(firstWord)
  if (weekday !== null) {
    const parsed = parseSingleDateExpression(lower, now, weekStart)!
    return { filter: { op: 'range', start: parsed.date, end: parsed.date }, consumed: 1, negated }
  }
  const numeric = parseNumericDate(firstWord, now)
  if (numeric) {
    return { filter: { op: 'range', start: numeric, end: numeric }, consumed: 1, negated }
  }
  if (!negated) {
    const year = parseYearToken(firstWord)
    if (year !== null) {
      return {
        filter: { op: 'range', start: `${year}-01-01`, end: `${year}-12-31`, allowTextFallback: String(year) },
        consumed: 1,
        negated: false,
      }
    }
  }
  return null
}

export function parseQuery(raw: string, now: Date = new Date(), weekStart: WeekStart = 'sunday'): Query {
  const query: Query = {
    raw,
    ...emptyClause(),
    tokens: [],
    branches: [],
  }
  const rawTokens = tokenizeQuery(raw)
  let current = emptyClause()
  let pendingAncestors: QueryClause[] = []
  const flushBranch = () => {
    if (!clauseHasTerms(current)) {
      pendingAncestors = []
      return
    }
    if (pendingAncestors.length) {
      current.ancestors = pendingAncestors
      pendingAncestors = []
    }
    query.branches.push(current)
    current = emptyClause()
  }

  for (let index = 0; index < rawTokens.length; index++) {
    const token = rawTokens[index]
    if (!token.value) continue
    const isQuoted = Boolean(token.quoted || token.raw.startsWith('"'))
    const isFullyQuoted = token.raw.startsWith('"')
    const qpLower = token.quotedPrefix?.toLowerCase()
    const isUnquotedOr = !isQuoted && token.raw === 'OR' && token.value === 'OR'
    const isUnquotedNested = !isQuoted && token.raw === '>' && token.value === '>'
    const hasNextTerm = rawTokens
      .slice(index + 1)
      .some((next) => next.value && !(next.raw === 'OR' && next.value === 'OR') && !(next.raw === '>' && next.value === '>'))
    if (isUnquotedOr && clauseHasTerms(current) && hasNextTerm) {
      flushBranch()
      query.tokens.push({ ...token, kind: 'or', value: 'OR' })
      continue
    }
    if (isUnquotedNested && clauseHasTerms(current) && hasNextTerm) {
      pendingAncestors.push(current)
      current = emptyClause()
      query.tokens.push({ ...token, kind: 'nested', value: '>' })
      continue
    }

    const lower = token.value.toLowerCase()
    let kind: QueryTokenKind = 'text'
    let value = token.value

    if (qpLower === 'in:note:') {
      const qv = token.quotedValue ?? ''
      if (!qv) continue
      kind = 'inNote'
      value = qv
      const normalized = qv.toLowerCase()
      const term: TextTerm = { value: normalized, exact: true }
      current.noteText.push(normalized)
      current.noteTerms.push(term)
      query.noteText.push(normalized)
      query.noteTerms.push(term)
      query.tokens.push({ raw: token.raw, value, kind, start: token.start, end: token.end })
      continue
    }
    if (qpLower === '-in:note:') {
      const qv = token.quotedValue ?? ''
      if (!qv) continue
      kind = 'excludedInNote'
      value = qv
      const normalized = qv.toLowerCase()
      const term: TextTerm = { value: normalized, exact: true }
      current.excludedNoteText.push(normalized)
      current.excludedNoteTerms.push(term)
      query.excludedNoteText.push(normalized)
      query.excludedNoteTerms.push(term)
      query.tokens.push({ raw: token.raw, value, kind, start: token.start, end: token.end })
      continue
    }
    if (qpLower === 'in:backlink:') {
      const qv = token.quotedValue ?? ''
      if (!qv) continue
      kind = 'inBacklink'
      value = qv
      const normalized = qv.toLowerCase()
      const term: TextTerm = { value: normalized, exact: true }
      current.backlinkText.push(normalized)
      current.backlinkTerms.push(term)
      query.backlinkText.push(normalized)
      query.backlinkTerms.push(term)
      query.tokens.push({ raw: token.raw, value, kind, start: token.start, end: token.end })
      continue
    }
    if (qpLower === '-in:backlink:') {
      const qv = token.quotedValue ?? ''
      if (!qv) continue
      kind = 'excludedInBacklink'
      value = qv
      const normalized = qv.toLowerCase()
      const term: TextTerm = { value: normalized, exact: true }
      current.excludedBacklinkText.push(normalized)
      current.excludedBacklinkTerms.push(term)
      query.excludedBacklinkText.push(normalized)
      query.excludedBacklinkTerms.push(term)
      query.tokens.push({ raw: token.raw, value, kind, start: token.start, end: token.end })
      continue
    }
    if (qpLower === '-') {
      const qv = token.quotedValue ?? ''
      if (!qv) continue
      kind = 'excluded'
      value = qv
      const normalized = qv.toLowerCase()
      const term: TextTerm = { value: normalized, exact: true }
      current.excluded.push(normalized)
      current.excludedTerms.push(term)
      query.excluded.push(normalized)
      query.excludedTerms.push(term)
      query.tokens.push({ raw: token.raw, value, kind, start: token.start, end: token.end })
      continue
    }
    if (isFullyQuoted) {
      const term: TextTerm = { value: lower, exact: true }
      current.text.push(lower)
      current.textTerms.push(term)
      query.text.push(lower)
      query.textTerms.push(term)
      query.tokens.push({ raw: token.raw, value, kind: 'text', start: token.start, end: token.end })
      continue
    }

    const prop = !isQuoted ? propertyFor(lower) : null
    const negProp = !isQuoted && lower.startsWith('-') ? propertyFor(lower.slice(1)) : null
    const fmtFilter = !isQuoted ? parseFormatFilter(lower) : null
    const negFmtFilter = !isQuoted && lower.startsWith('-') ? parseFormatFilter(lower.slice(1)) : null
    const prefixedDate = !isQuoted ? parsePrefixedDateFilter(lower, now, weekStart) : null
    const negPrefixedDate = !isQuoted && lower.startsWith('-') ? parsePrefixedDateFilter(lower.slice(1), now, weekStart) : null
    const prefixedTime = !isQuoted ? parsePrefixedTimeFilter(lower, now, weekStart) : null
    const negPrefixedTime = !isQuoted && lower.startsWith('-') ? parsePrefixedTimeFilter(lower.slice(1), now, weekStart) : null

    if (!isQuoted && (lower === 'is:completed' || lower === 'is:complete')) {
      kind = 'completed'
      pushUnique(current.completion, 'completed')
      pushUnique(query.completion, 'completed')
    } else if (!isQuoted && (lower === 'is:incomplete' || lower === 'is:open')) {
      kind = 'incomplete'
      pushUnique(current.completion, 'incomplete')
      pushUnique(query.completion, 'incomplete')
    } else if (!isQuoted && (lower === '-is:completed' || lower === '-is:complete')) {
      kind = 'excludedCompletion'
      pushUnique(current.excludedCompletion, 'completed')
      pushUnique(query.excludedCompletion, 'completed')
    } else if (!isQuoted && lower === '-is:incomplete') {
      kind = 'excludedCompletion'
      pushUnique(current.excludedCompletion, 'incomplete')
      pushUnique(query.excludedCompletion, 'incomplete')
    } else if (prop) {
      kind = 'property'
      pushUnique(current.properties, prop)
      pushUnique(query.properties, prop)
    } else if (negProp) {
      kind = 'excludedProperty'
      pushUnique(current.excludedProperties, negProp)
      pushUnique(query.excludedProperties, negProp)
    } else if (fmtFilter) {
      kind = 'format'
      current.formatFilters.push(fmtFilter)
      query.formatFilters.push(fmtFilter)
    } else if (negFmtFilter) {
      kind = 'excludedFormat'
      current.excludedFormatFilters.push(negFmtFilter)
      query.excludedFormatFilters.push(negFmtFilter)
    } else if (prefixedDate) {
      kind = 'date'
      current.dateFilters.push(prefixedDate)
      query.dateFilters.push(prefixedDate)
    } else if (negPrefixedDate) {
      kind = 'excludedDate'
      current.excludedDateFilters.push(negPrefixedDate)
      query.excludedDateFilters.push(negPrefixedDate)
    } else if (prefixedTime) {
      kind = 'time'
      current.timeFilters.push(prefixedTime)
      query.timeFilters.push(prefixedTime)
    } else if (negPrefixedTime) {
      kind = 'excludedTime'
      current.excludedTimeFilters.push(negPrefixedTime)
      query.excludedTimeFilters.push(negPrefixedTime)
    } else if (!isQuoted && lower.startsWith('in:note:') && lower.length > 'in:note:'.length) {
      kind = 'inNote'
      value = token.value.slice('in:note:'.length)
      const normalized = value.toLowerCase()
      const term: TextTerm = { value: normalized, exact: false }
      current.noteText.push(normalized)
      current.noteTerms.push(term)
      query.noteText.push(normalized)
      query.noteTerms.push(term)
    } else if (!isQuoted && lower.startsWith('-in:note:') && lower.length > '-in:note:'.length) {
      kind = 'excludedInNote'
      value = token.value.slice('-in:note:'.length)
      const normalized = value.toLowerCase()
      const term: TextTerm = { value: normalized, exact: false }
      current.excludedNoteText.push(normalized)
      current.excludedNoteTerms.push(term)
      query.excludedNoteText.push(normalized)
      query.excludedNoteTerms.push(term)
    } else if (!isQuoted && lower.startsWith('in:backlink:') && lower.length > 'in:backlink:'.length) {
      kind = 'inBacklink'
      value = token.value.slice('in:backlink:'.length)
      const normalized = value.toLowerCase()
      const term: TextTerm = { value: normalized, exact: false }
      current.backlinkText.push(normalized)
      current.backlinkTerms.push(term)
      query.backlinkText.push(normalized)
      query.backlinkTerms.push(term)
    } else if (!isQuoted && lower.startsWith('-in:backlink:') && lower.length > '-in:backlink:'.length) {
      kind = 'excludedInBacklink'
      value = token.value.slice('-in:backlink:'.length)
      const normalized = value.toLowerCase()
      const term: TextTerm = { value: normalized, exact: false }
      current.excludedBacklinkText.push(normalized)
      current.excludedBacklinkTerms.push(term)
      query.excludedBacklinkText.push(normalized)
      query.excludedBacklinkTerms.push(term)
    } else {
      const bare = !isQuoted ? matchBareDatePhrase(rawTokens, index, now, weekStart) : null
      if (bare) {
        const endToken = rawTokens[index + bare.consumed - 1]
        const spanRaw = raw.slice(token.start, endToken.end)
        if (bare.negated) {
          // Matches Workflowy: bare negated dates (-Dec, -today, -this week) implicitly require hasDate
          // without adding 'hasDate' to query.properties (so dateMarkMatchesQuery does not highlight every date).
          const filter: DateFilter = { ...bare.filter, requireDate: true }
          current.excludedDateFilters.push(filter)
          query.excludedDateFilters.push(filter)
          query.tokens.push({ raw: spanRaw, value: spanRaw, kind: 'excludedDate', start: token.start, end: endToken.end })
        } else {
          current.dateFilters.push(bare.filter)
          query.dateFilters.push(bare.filter)
          query.tokens.push({ raw: spanRaw, value: spanRaw, kind: 'date', start: token.start, end: endToken.end })
        }
        index += bare.consumed - 1
        continue
      }
      if (!isQuoted && token.value.startsWith('-') && token.value.length > 1) {
        const body = token.value.slice(1)
        if (body.startsWith('#') && body.length > 1) {
          kind = 'excludedTag'
          value = body.slice(1)
          const normalized = value.toLowerCase()
          current.excludedTags.push(normalized)
          query.excludedTags.push(normalized)
        } else if (body.startsWith('@') && body.length > 1) {
          kind = 'excludedMention'
          value = body.slice(1)
          const normalized = value.toLowerCase()
          current.excludedMentions.push(normalized)
          query.excludedMentions.push(normalized)
        } else {
          kind = 'excluded'
          value = body
          const normalized = body.toLowerCase()
          const term: TextTerm = { value: normalized, exact: false }
          current.excluded.push(normalized)
          current.excludedTerms.push(term)
          query.excluded.push(normalized)
          query.excludedTerms.push(term)
        }
      } else if (!isQuoted && token.value.startsWith('#') && token.value.length > 1) {
        kind = 'tag'
        value = token.value.slice(1)
        const normalized = value.toLowerCase()
        current.tags.push(normalized)
        query.tags.push(normalized)
      } else if (!isQuoted && token.value.startsWith('@') && token.value.length > 1) {
        kind = 'mention'
        value = token.value.slice(1)
        const normalized = value.toLowerCase()
        current.mentions.push(normalized)
        query.mentions.push(normalized)
      } else {
        const term: TextTerm = { value: lower, exact: isQuoted }
        current.text.push(lower)
        current.textTerms.push(term)
        query.text.push(lower)
        query.textTerms.push(term)
      }
    }
    query.tokens.push({ raw: token.raw, value, kind, start: token.start, end: token.end })
  }
  flushBranch()
  return query
}

export function toggleQueryToken(raw: string, token: string): string {
  const target = token.trim()
  if (!target) return raw
  const normalizedTarget = target.toLowerCase()
  const parsedTokens = parseQuery(raw).tokens
  const matchIdx = parsedTokens.findIndex((item) => item.raw.toLowerCase() === normalizedTarget || item.value.toLowerCase() === normalizedTarget)
  if (matchIdx >= 0) {
    const next = removeQueryToken(raw, matchIdx).trim()
    return next ? next + ' ' : ''
  }
  const trimmed = raw.trim()
  return trimmed ? `${trimmed} ${target} ` : `${target} `
}

export function hasPositiveTerms(query: Query): boolean {
  return query.text.length > 0 || query.noteText.length > 0 || query.tags.length > 0 || query.mentions.length > 0
}

export function removeQueryToken(raw: string, index: number): string {
  const tokens = parseQuery(raw).tokens
  const target = tokens[index]
  if (!target) return raw
  const before = raw.slice(0, target.start).replace(/\s+$/, '')
  const after = raw.slice(target.end).replace(/^\s+/, '')
  if (!before) return after
  if (!after) return before
  return before + ' ' + after
}

export function replaceTrailingToken(raw: string, replacement: string): string {
  const trailing = trailingToken(raw)
  if (!trailing) return raw.trim() ? raw.replace(/\s+$/, '') + ' ' + replacement + ' ' : replacement + ' '
  const before = raw.slice(0, trailing.start)
  return before + replacement + ' '
}

export function tokenAtCaret(raw: string, caret: number) {
  const position = Math.max(0, Math.min(caret, raw.length))
  const token = trailingToken(raw.slice(0, position))
  if (!token) return null
  let end = position
  while (end < raw.length && TAG_BODY_CHAR.test(raw[end])) end++
  return { ...token, end }
}

export function replaceTokenAtCaret(raw: string, caret: number, replacement: string) {
  const token = tokenAtCaret(raw, caret)
  if (!token) {
    const value = raw.trim() ? raw.replace(/\s+$/, '') + ' ' + replacement + ' ' : replacement + ' '
    return { value, caret: value.length }
  }
  const before = raw.slice(0, token.start)
  const after = raw.slice(token.end)
  const separator = after.length === 0 || !/^\s/.test(after)
  const value = before + replacement + (separator ? ' ' : '') + after
  const nextCaret = before.length + replacement.length + (separator ? 1 : 0)
  return { value, caret: nextCaret }
}

export function trailingToken(textBeforeCaret: string): {
  kind: 'tag' | 'mention'
  symbol: '#' | '@'
  prefix: string
  start: number
  end: number
} | null {
  const match = /([#@])([\p{L}\p{N}\p{M}_\-\p{Extended_Pictographic}\uFE0F\u200D\u20E3]*)$/u.exec(textBeforeCaret)
  if (!match || match.index === undefined) return null
  const symbol = match[1] as '#' | '@'
  const start = match.index
  const before = start > 0 ? textBeforeCaret[start - 1] : ''
  if (symbol === '#') {
    if (before && /[\p{L}\p{N}\p{M}_#/]/u.test(before)) return null
  } else if (before && /[\p{L}\p{N}\p{M}_@./+-]/u.test(before)) {
    return null
  }
  return {
    kind: symbol === '#' ? 'tag' : 'mention',
    symbol,
    prefix: match[2],
    start,
    end: textBeforeCaret.length,
  }
}

const RAW_URL_RE = /https?:\/\/[^\s<>()]+/i
const VIDEO_URL_RE = /(?:https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch|shorts|embed|live)|youtu\.be\/|vimeo\.com\/|player\.vimeo\.com\/|loom\.com\/share\/|dailymotion\.com\/video\/)[^\s<>()]*|https?:\/\/[^\s<>()]+\.(?:mp4|webm|mov|m4v|ogv|ogg)(?:[?#][^\s<>()]*)?)/i

type NodeDoc = {
  text: string
  note: string
  textLower: string
  noteLower: string
  combinedLower: string
  textTokens: Extracted
  noteTokens: Extracted
  tags: Set<string>
  mentions: Set<string>
  rawTagTokens: Set<string>
  dates: Array<{ date: string; endDate?: string }>
  styles: Set<FormatStyleValue>
  textColors: Set<TextColorId>
  highlights: Set<TextColorId>
  hasLink: boolean
  hasVideoUrl: boolean
}

const nodeDocs = new WeakMap<Node, NodeDoc>()

function nodeDoc(node: Node): NodeDoc {
  const cached = nodeDocs.get(node)
  if (cached) return cached
  const text = node.text.text
  const note = node.note.text
  const textTokens = extractTokens(text)
  const noteTokens = extractTokens(note)
  const tags = new Set([...textTokens.tags, ...noteTokens.tags])
  const mentions = new Set([...textTokens.mentions, ...noteTokens.mentions])
  const rawTagTokens = new Set<string>()
  for (const t of [...textTokens.tokens, ...noteTokens.tokens]) {
    rawTagTokens.add(t.raw.toLowerCase())
  }
  const dates: Array<{ date: string; endDate?: string }> = []
  const styles = new Set<FormatStyleValue>()
  const textColors = new Set<TextColorId>()
  const highlights = new Set<TextColorId>()
  let hasLink = RAW_URL_RE.test(text) || RAW_URL_RE.test(note)
  let hasVideoUrl = VIDEO_URL_RE.test(text) || VIDEO_URL_RE.test(note)
  for (const mark of [...node.text.marks, ...node.note.marks]) {
    if (mark.kind === 'date') {
      const dm = mark as Extract<Mark, { kind: 'date' }>
      dates.push({ date: dm.date, endDate: dm.endDate })
    } else if (
      mark.kind === 'bold'
      || mark.kind === 'italic'
      || mark.kind === 'underline'
      || mark.kind === 'strike'
      || mark.kind === 'code'
    ) {
      if (mark.end > mark.start) styles.add(mark.kind)
    } else if (mark.kind === 'color') {
      if (mark.end > mark.start && mark.color) textColors.add(mark.color)
    } else if (mark.kind === 'highlight') {
      if (mark.end > mark.start && mark.color) highlights.add(mark.color)
    } else if (mark.kind === 'link') {
      hasLink = true
      if (VIDEO_URL_RE.test(mark.href)) hasVideoUrl = true
    } else if (mark.kind === 'reference') {
      hasLink = true
    }
  }
  const textLower = text.toLowerCase()
  const noteLower = note.toLowerCase()
  const doc: NodeDoc = {
    text,
    note,
    textLower,
    noteLower,
    combinedLower: textLower + '\n' + noteLower,
    textTokens,
    noteTokens,
    tags,
    mentions,
    rawTagTokens,
    dates,
    styles,
    textColors,
    highlights,
    hasLink,
    hasVideoUrl,
  }
  nodeDocs.set(node, doc)
  return doc
}

function matchesCompletion(node: Node, clause: QueryClause): boolean {
  const completed = Boolean(node.completedAt)
  for (const op of clause.completion) {
    if (op === 'completed' && !completed) return false
    if (op === 'incomplete' && completed) return false
  }
  for (const op of clause.excludedCompletion) {
    if (op === 'completed' && completed) return false
    if (op === 'incomplete' && !completed) return false
  }
  return true
}

type MatchContext = {
  occurrenceCounts: ReadonlyMap<NodeId, number>
  attachmentNodeIds?: ReadonlySet<NodeId>
  imageNodeIds?: ReadonlySet<NodeId>
  videoNodeIds?: ReadonlySet<NodeId>
  backlinkTargetIds?: ReadonlySet<NodeId>
  backlinkTextsByTarget?: ReadonlyMap<NodeId, readonly string[]>
  tagColors?: ReadonlyMap<string, string>
}

function hasProperty(node: Node, doc: NodeDoc, prop: PropertyOperator, ctx: MatchContext): boolean {
  switch (prop) {
    case 'hasNote':
      return node.note.text.trim().length > 0
    case 'hasFile':
      return Boolean(ctx.attachmentNodeIds?.has(node.id))
    case 'hasImage':
      return Boolean(ctx.imageNodeIds?.has(node.id))
    case 'hasDate':
      return doc.dates.length > 0
    case 'hasLink':
      return doc.hasLink
    case 'hasVideo':
      return doc.hasVideoUrl || Boolean(ctx.videoNodeIds?.has(node.id))
    case 'isMirror':
      return (ctx.occurrenceCounts.get(node.id) ?? 0) > 1
    case 'isBacklinks':
      return Boolean(ctx.backlinkTargetIds?.has(node.id) || (ctx.backlinkTextsByTarget?.get(node.id)?.length ?? 0) > 0)
    case 'isTodo':
      return node.layoutMode === 'todo'
    case 'isNumbered':
      return node.layoutMode === 'numbered'
    case 'isH1':
      return node.layoutMode === 'h1'
    case 'isH2':
      return node.layoutMode === 'h2'
    case 'isH3':
      return node.layoutMode === 'h3'
    case 'isHeading':
      return node.layoutMode === 'h1' || node.layoutMode === 'h2' || node.layoutMode === 'h3'
    case 'isParagraph':
      return node.layoutMode === 'paragraph'
    case 'isQuote':
      return node.layoutMode === 'quote'
    case 'isDivider':
      return node.layoutMode === 'divider'
    case 'isBoard':
      return node.layoutMode === 'board'
    case 'isTable':
      return node.layoutMode === 'table'
    case 'isCodeBlock':
      return node.layoutMode === 'code'
    case 'isBullet':
      return (node.layoutMode ?? 'list') === 'list'
  }
}

function matchesTagColor(doc: NodeDoc, color: TextColorId | 'any', tagColors?: ReadonlyMap<string, string>): boolean {
  if (!tagColors || tagColors.size === 0 || doc.rawTagTokens.size === 0) return false
  for (const token of doc.rawTagTokens) {
    const c = tagColors.get(token)
    if (!c) continue
    if (color === 'any') return true
    const normalized = VALID_COLOR_MAP[c.toLowerCase()] ?? c.toLowerCase()
    if (normalized === color) return true
  }
  return false
}

function matchesFormatFilter(doc: NodeDoc, filter: FormatFilter, ctx: MatchContext): boolean {
  if (filter.kind === 'textStyle') {
    return doc.styles.has(filter.style)
  }
  if (filter.kind === 'textColor') {
    return filter.color === 'any' ? doc.textColors.size > 0 : doc.textColors.has(filter.color)
  }
  if (filter.kind === 'highlight') {
    return filter.color === 'any' ? doc.highlights.size > 0 : doc.highlights.has(filter.color)
  }
  // color: matches text color, highlight color, or tag_colors
  if (filter.color === 'any') {
    return doc.textColors.size > 0 || doc.highlights.size > 0 || matchesTagColor(doc, 'any', ctx.tagColors)
  }
  return (
    doc.textColors.has(filter.color)
    || doc.highlights.has(filter.color)
    || matchesTagColor(doc, filter.color, ctx.tagColors)
  )
}

function matchesBacklinkTerm(node: Node, term: TextTerm, ctx: MatchContext): boolean {
  const texts = ctx.backlinkTextsByTarget?.get(node.id)
  if (!texts || texts.length === 0) return false
  return texts.some((haystack) => matchesTextTerm(haystack, term))
}

function dateEntryMatchesFilter(entry: { date: string; endDate?: string }, filter: DateFilter): boolean {
  if (filter.op === 'range') {
    return dateRangesOverlap(entry.date, entry.endDate, filter.start, filter.end)
  }
  if (filter.op === 'month') {
    return dateRangeHasMonth(entry.date, entry.endDate, filter.month)
  }
  if (filter.op === 'before') {
    return entry.date < filter.date
  }
  if (filter.op === 'after') {
    return (entry.endDate ?? entry.date) > filter.date
  }
  return dateRangeHasWeekday(entry.date, entry.endDate, filter.weekday)
}

export function dateMarkMatchesQuery(mark: { date: string; endDate?: string }, query: Query | undefined): boolean {
  if (!query) return false
  if (query.dateFilters.some((filter) => dateEntryMatchesFilter(mark, filter))) return true
  if (query.properties.includes('hasDate')) return true
  return false
}

const WORD_BOUNDARY_PREV_RE = /[\p{L}\p{N}\p{M}]/u
const NON_CJK_ALNUM_START_RE = /^(?!\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana})[\p{L}\p{N}]/u

function charBefore(text: string, index: number): string {
  if (index <= 0) return ''
  const code = text.charCodeAt(index - 1)
  if (code >= 0xdc00 && code <= 0xdfff && index >= 2) {
    const hi = text.charCodeAt(index - 2)
    if (hi >= 0xd800 && hi <= 0xdbff) return text.slice(index - 2, index)
  }
  return text[index - 1]
}

export function matchesTextTerm(haystackLower: string, term: TextTerm): boolean {
  if (!term.value) return true
  if (term.exact || !NON_CJK_ALNUM_START_RE.test(term.value)) {
    return haystackLower.includes(term.value)
  }
  let idx = haystackLower.indexOf(term.value)
  while (idx >= 0) {
    if (idx === 0 || !WORD_BOUNDARY_PREV_RE.test(charBefore(haystackLower, idx))) {
      return true
    }
    idx = haystackLower.indexOf(term.value, idx + 1)
  }
  return false
}

function parseTimestampMs(raw: string | null | undefined): number | null {
  if (!raw) return null
  const ms = Date.parse(raw)
  return Number.isNaN(ms) ? null : ms
}

function matchesTimeFilter(node: Node, filter: TimeFilter): boolean {
  const ts = parseTimestampMs(node[filter.field])
  if (ts === null) return false
  if (ts < filter.startMs) return false
  if (filter.endMs !== null && ts > filter.endMs) return false
  return true
}

function clauseTextTerms(clause: QueryClause): TextTerm[] {
  return clause.textTerms.length ? clause.textTerms : clause.text.map(value => ({ value, exact: false }))
}

function clauseNoteTerms(clause: QueryClause): TextTerm[] {
  return clause.noteTerms.length ? clause.noteTerms : clause.noteText.map(value => ({ value, exact: false }))
}

function clauseExcludedTerms(clause: QueryClause): TextTerm[] {
  return clause.excludedTerms.length ? clause.excludedTerms : clause.excluded.map(value => ({ value, exact: false }))
}

function clauseExcludedNoteTerms(clause: QueryClause): TextTerm[] {
  return clause.excludedNoteTerms.length ? clause.excludedNoteTerms : clause.excludedNoteText.map(value => ({ value, exact: false }))
}

function clauseBacklinkTerms(clause: QueryClause): TextTerm[] {
  return clause.backlinkTerms.length ? clause.backlinkTerms : clause.backlinkText.map(value => ({ value, exact: false }))
}

function clauseExcludedBacklinkTerms(clause: QueryClause): TextTerm[] {
  return clause.excludedBacklinkTerms.length ? clause.excludedBacklinkTerms : clause.excludedBacklinkText.map(value => ({ value, exact: false }))
}

function matchesDateFilter(doc: NodeDoc, filter: DateFilter): boolean {
  if (doc.dates.some((entry) => dateEntryMatchesFilter(entry, filter))) return true
  if (filter.op === 'range' && filter.allowTextFallback && doc.combinedLower.includes(filter.allowTextFallback)) {
    return true
  }
  return false
}

function matchesClause(node: Node, doc: NodeDoc, clause: QueryClause, ctx: MatchContext): boolean {
  if (!matchesCompletion(node, clause)) return false
  if (clause.properties.some((prop) => !hasProperty(node, doc, prop, ctx))) return false
  if (clause.excludedProperties.some((prop) => hasProperty(node, doc, prop, ctx))) return false
  if (clause.formatFilters.some((filter) => !matchesFormatFilter(doc, filter, ctx))) return false
  if (clause.excludedFormatFilters.some((filter) => matchesFormatFilter(doc, filter, ctx))) return false
  if (clause.dateFilters.some((filter) => !matchesDateFilter(doc, filter))) return false
  if (clause.excludedDateFilters.some((filter) => (filter.requireDate && doc.dates.length === 0) || matchesDateFilter(doc, filter))) return false
  if (clause.timeFilters.some((filter) => !matchesTimeFilter(node, filter))) return false
  if (clause.excludedTimeFilters.some((filter) => matchesTimeFilter(node, filter))) return false
  if (clause.tags.some((tag) => !doc.tags.has(tag))) return false
  if (clause.mentions.some((mention) => !doc.mentions.has(mention))) return false
  if (clauseTextTerms(clause).some((term) => !matchesTextTerm(doc.combinedLower, term))) return false
  if (clauseNoteTerms(clause).some((term) => !matchesTextTerm(doc.noteLower, term))) return false
  if (clauseExcludedNoteTerms(clause).some((term) => matchesTextTerm(doc.noteLower, term))) return false
  if (clauseBacklinkTerms(clause).some((term) => !matchesBacklinkTerm(node, term, ctx))) return false
  if (clauseExcludedBacklinkTerms(clause).some((term) => matchesBacklinkTerm(node, term, ctx))) return false
  if (clauseExcludedTerms(clause).some((term) => matchesTextTerm(doc.combinedLower, term))) return false
  if (clause.excludedTags.some((tag) => doc.tags.has(tag))) return false
  if (clause.excludedMentions.some((mention) => doc.mentions.has(mention))) return false
  return true
}

function matchesAncestors(
  ancestorNodes: readonly Node[],
  required: readonly QueryClause[],
  ctx: MatchContext,
): boolean {
  if (!required.length) return true
  let reqIdx = 0
  for (const anc of ancestorNodes) {
    if (matchesClause(anc, nodeDoc(anc), required[reqIdx], ctx)) {
      reqIdx += 1
      if (reqIdx === required.length) return true
    }
  }
  return false
}

function matchingBranches(
  node: Node,
  doc: NodeDoc,
  query: Query,
  ctx: MatchContext,
  ancestorNodes: readonly Node[],
): QueryClause[] {
  if (!query.branches.length) return []
  return query.branches.filter(
    (clause) =>
      matchesClause(node, doc, clause, ctx)
      && matchesAncestors(ancestorNodes, clause.ancestors, ctx),
  )
}

function fieldHasMatchInClauses(doc: NodeDoc, field: 'text' | 'note', clauses: readonly QueryClause[]): boolean {
  const lower = field === 'text' ? doc.textLower : doc.noteLower
  const tokens = field === 'text' ? doc.textTokens : doc.noteTokens
  for (const clause of clauses) {
    if (clauseTextTerms(clause).some((term) => matchesTextTerm(lower, term))) return true
    if (field === 'note' && clauseNoteTerms(clause).some((term) => matchesTextTerm(lower, term))) return true
    if (clause.tags.some((tag) => tokens.tags.has(tag))) return true
    if (clause.mentions.some((mention) => tokens.mentions.has(mention))) return true
  }
  return false
}

function normalizeTagColors(
  input?: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): ReadonlyMap<string, string> | undefined {
  if (!input) return undefined
  if (input instanceof Map) {
    const normalized = new Map<string, string>()
    for (const [k, v] of input.entries()) normalized.set(k.toLowerCase(), v)
    return normalized
  }
  const normalized = new Map<string, string>()
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === 'string') normalized.set(k.toLowerCase(), v)
  }
  return normalized
}

function buildBacklinkTextsByTarget(
  workspace: Workspace,
  nodesById: ReadonlyMap<NodeId, Node>,
  backlinks?: readonly BacklinkEntry[],
): Map<NodeId, string[]> {
  const byTarget = new Map<NodeId, Set<string>>()
  const addText = (targetId: NodeId, text: string) => {
    if (!text) return
    let bucket = byTarget.get(targetId)
    if (!bucket) {
      bucket = new Set<string>()
      byTarget.set(targetId, bucket)
    }
    bucket.add(text)
  }
  for (const node of workspace.nodes) {
    for (const mark of [...node.text.marks, ...node.note.marks]) {
      if (mark.kind === 'reference') {
        addText(mark.target, nodeDoc(node).combinedLower)
      }
    }
  }
  if (backlinks) {
    for (const entry of backlinks) {
      const source = nodesById.get(entry.source_node_id)
      if (source) addText(entry.target_node_id, nodeDoc(source).combinedLower)
      if (entry.display_text) addText(entry.target_node_id, entry.display_text.toLowerCase())
    }
  }
  const result = new Map<NodeId, string[]>()
  for (const [targetId, bucket] of byTarget.entries()) {
    result.set(targetId, [...bucket])
  }
  return result
}

export function searchRows(
  workspace: Workspace,
  rootId: PlacementId,
  raw: string,
  options: SearchOptions = {},
): SearchResult {
  const query = parseQuery(raw, options.now, options.weekStart ?? 'sunday')
  const empty: SearchResult = { query, rows: [], hits: new Set(), matchedFields: new Map() }
  if (!raw.trim() || query.tokens.length === 0) return empty
  const index = workspaceIndex(workspace)
  const showCompleted = options.showCompleted ?? true
  const explicitCompletion =
    query.completion.length > 0
    || query.excludedCompletion.length > 0
    || query.timeFilters.some((f) => f.field === 'completedAt')
  const { occurrenceCounts } = placementStats(workspace)
  const needsBacklinkIndex =
    query.backlinkText.length > 0
    || query.excludedBacklinkText.length > 0
    || query.properties.includes('isBacklinks')
    || query.excludedProperties.includes('isBacklinks')
    || query.branches.some(
      (b) =>
        b.ancestors.some(
          (a) =>
            a.backlinkText.length > 0
            || a.excludedBacklinkText.length > 0
            || a.properties.includes('isBacklinks')
            || a.excludedProperties.includes('isBacklinks'),
        ),
    )
  const ctx: MatchContext = {
    occurrenceCounts,
    attachmentNodeIds: options.attachmentNodeIds,
    imageNodeIds: options.imageNodeIds,
    videoNodeIds: options.videoNodeIds,
    backlinkTargetIds: options.backlinkTargetIds,
    backlinkTextsByTarget: needsBacklinkIndex
      ? buildBacklinkTextsByTarget(workspace, index.nodes, options.backlinks)
      : undefined,
    tagColors: normalizeTagColors(options.tagColors),
  }
  const keepIds = new Set<PlacementId>()
  if (options.keepPlacementId) keepIds.add(options.keepPlacementId)
  if (options.keepPlacementIds) {
    for (const id of options.keepPlacementIds) keepIds.add(id)
  }
  const keepPath = new Set<PlacementId>()
  for (const id of keepIds) {
    let keepCurrent: PlacementId | null = id
    while (keepCurrent && keepCurrent !== rootId && index.placements.has(keepCurrent) && !keepPath.has(keepCurrent)) {
      keepPath.add(keepCurrent)
      keepCurrent = index.placements.get(keepCurrent)!.parentPlacementId
    }
  }
  const needsAncestors = query.branches.some(branch => branch.ancestors.length > 0)
  const ancestorStack: Node[] = []
  const order: Row[] = []
  const hits = new Set<PlacementId>()
  const matchedFields = new Map<PlacementId, MatchedFields>()
  const seen = new Set<PlacementId>()
  const stack: Row[] = []
  const roots = index.childrenByParent.get(rootId) ?? []
  for (let i = roots.length - 1; i >= 0; i--) {
    const placement = roots[i]
    const node = placement.nodeId ? index.nodes.get(placement.nodeId) : undefined
    if (node) stack.push({ placement, node, depth: 0 })
  }
  while (stack.length) {
    const row = stack.pop()!
    if (seen.has(row.placement.id)) continue
    seen.add(row.placement.id)
    const completed = Boolean(row.node.completedAt)
    if (completed && !showCompleted && !explicitCompletion && !keepPath.has(row.placement.id)) continue
    if (needsAncestors) ancestorStack.length = row.depth
    order.push(row)
    const doc = nodeDoc(row.node)
    const matched = matchingBranches(row.node, doc, query, ctx, ancestorStack)
    if (matched.length > 0) {
      hits.add(row.placement.id)
      matchedFields.set(row.placement.id, {
        text: fieldHasMatchInClauses(doc, 'text', matched),
        note: fieldHasMatchInClauses(doc, 'note', matched),
      })
    }
    const kids = index.childrenByParent.get(row.placement.id) ?? []
    if (kids.length) {
      if (needsAncestors) ancestorStack[row.depth] = row.node
      for (let i = kids.length - 1; i >= 0; i--) {
        const placement = kids[i]
        const node = placement.nodeId ? index.nodes.get(placement.nodeId) : undefined
        if (node) stack.push({ placement, node, depth: row.depth + 1 })
      }
    }
  }
  const included = new Set<PlacementId>()
  const includePath = (start: PlacementId) => {
    let current: PlacementId | null = start
    while (current && current !== rootId && index.placements.has(current)) {
      if (included.has(current)) break
      included.add(current)
      current = index.placements.get(current)!.parentPlacementId
    }
  }
  for (const hitId of hits) includePath(hitId)
  for (const id of keepIds) {
    if (index.placements.has(id)) includePath(id)
  }
  return {
    query,
    rows: order.filter((row) => included.has(row.placement.id)),
    hits,
    matchedFields,
  }
}

const vocabularies = new WeakMap<Workspace, { tags: string[]; mentions: string[] }>()

function vocabulary(workspace: Workspace): { tags: string[]; mentions: string[] } {
  const cached = vocabularies.get(workspace)
  if (cached) return cached
  const tags = new Map<string, { raw: string; count: number }>()
  const mentions = new Map<string, { raw: string; count: number }>()
  for (const node of workspace.nodes) {
    const doc = nodeDoc(node)
    for (const token of [...doc.textTokens.tokens, ...doc.noteTokens.tokens]) {
      const target = token.kind === 'tag' ? tags : mentions
      const existing = target.get(token.normalized)
      if (existing) existing.count += 1
      else target.set(token.normalized, { raw: token.raw, count: 1 })
    }
  }
  const sortEntries = (entries: Iterable<{ raw: string; count: number }>) =>
    Array.from(entries)
      .sort((a, b) => b.count - a.count || a.raw.localeCompare(b.raw))
      .map((entry) => entry.raw)
  const result = { tags: sortEntries(tags.values()), mentions: sortEntries(mentions.values()) }
  vocabularies.set(workspace, result)
  return result
}

export function suggestionsFor(workspace: Workspace, kind: 'tag' | 'mention', prefix: string): string[] {
  const values = kind === 'tag' ? vocabulary(workspace).tags : vocabulary(workspace).mentions
  const normalizedPrefix = prefix.toLowerCase()
  return values.filter((value) => value.slice(1).toLowerCase().startsWith(normalizedPrefix)).slice(0, 8)
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function findTextTermMatches(
  segmentText: string,
  term: TextTerm,
  fullText: string = segmentText,
  segmentOffset = 0,
): Array<{ start: number; end: number }> {
  if (!segmentText || !term.value) return []
  const spans: Array<{ start: number; end: number }> = []
  const checkBoundary = !term.exact && NON_CJK_ALNUM_START_RE.test(term.value)
  const pattern = new RegExp(escapeRegExp(term.value), 'giu')
  for (const match of segmentText.matchAll(pattern)) {
    const start = match.index
    const absStart = segmentOffset + start
    if (checkBoundary && absStart > 0 && WORD_BOUNDARY_PREV_RE.test(charBefore(fullText, absStart))) {
      continue
    }
    spans.push({ start, end: start + match[0].length })
  }
  return spans
}

function clauseMatchesTextPreview(
  clause: QueryClause,
  textLower: string,
  extracted: Extracted,
  field: 'text' | 'note',
  dates?: ReadonlyArray<{ date: string; endDate?: string }>,
): boolean {
  if (clauseTextTerms(clause).some((term) => !matchesTextTerm(textLower, term))) return false
  if (field === 'note' && clauseNoteTerms(clause).some((term) => !matchesTextTerm(textLower, term))) return false
  if (clause.tags.some((tag) => !extracted.tags.has(tag))) return false
  if (clause.mentions.some((mention) => !extracted.mentions.has(mention))) return false
  if (clauseExcludedTerms(clause).some((term) => matchesTextTerm(textLower, term))) return false
  if (field === 'note' && clauseExcludedNoteTerms(clause).some((term) => matchesTextTerm(textLower, term))) return false
  if (clause.excludedTags.some((tag) => extracted.tags.has(tag))) return false
  if (clause.excludedMentions.some((mention) => extracted.mentions.has(mention))) return false
  if (dates && clause.dateFilters.length > 0) {
    const ok = clause.dateFilters.every(
      (filter) =>
        dates.some((entry) => dateEntryMatchesFilter(entry, filter))
        || (filter.op === 'range' && Boolean(filter.allowTextFallback) && textLower.includes(filter.allowTextFallback!)),
    )
    if (!ok) return false
  }
  return true
}

function collectHighlightTerms(clauses: readonly QueryClause[], field: 'text' | 'note'): HighlightTerms {
  const textTerms: TextTerm[] = []
  const seenText = new Set<string>()
  const tags: string[] = []
  const mentions: string[] = []
  const dateFilters: DateFilter[] = []
  let hasDateProperty = false
  const addTerm = (term: TextTerm) => {
    const key = `${term.exact ? '1' : '0'}:${term.value}`
    if (!seenText.has(key)) {
      seenText.add(key)
      textTerms.push(term)
    }
  }
  for (const clause of clauses) {
    for (const term of clauseTextTerms(clause)) addTerm(term)
    if (field === 'note') {
      for (const term of clauseNoteTerms(clause)) addTerm(term)
    }
    for (const tag of clause.tags) pushUnique(tags, tag)
    for (const mention of clause.mentions) pushUnique(mentions, mention)
    for (const df of clause.dateFilters) dateFilters.push(df)
    if (clause.properties.includes('hasDate')) hasDateProperty = true
  }
  return { textTerms, tags, mentions, dateFilters, hasDateProperty }
}

export function resolveHighlightTerms(
  text: string,
  query: Query | undefined,
  field: 'text' | 'note' = 'text',
  dates?: ReadonlyArray<{ date: string; endDate?: string }>,
): HighlightTerms {
  if (!query) {
    return { textTerms: [], tags: [], mentions: [], dateFilters: [], hasDateProperty: false }
  }
  const branches = query.branches.length ? query.branches : [query]
  const textLower = text.toLowerCase()
  const extracted = text ? extractTokens(text) : { tokens: [], tags: new Set<string>(), mentions: new Set<string>() }

  // 1. Prefer leaf branches that match this text directly (prevents OR / > ancestor leakage).
  const matchedLeaves = branches.filter((clause) => clauseMatchesTextPreview(clause, textLower, extracted, field, dates))
  if (matchedLeaves.length > 0) {
    return collectHighlightTerms(matchedLeaves, field)
  }

  // 2. If no leaf branch matched directly, check if this text matches an ancestor clause (for `A > B` ancestor rows).
  const ancestorClauses: QueryClause[] = []
  for (const branch of branches) {
    for (const anc of branch.ancestors) {
      if (clauseMatchesTextPreview(anc, textLower, extracted, field, dates)) {
        ancestorClauses.push(anc)
      }
    }
  }
  if (ancestorClauses.length > 0) {
    return collectHighlightTerms(ancestorClauses, field)
  }

  // 3. Fallback: collect leaf-branch terms (e.g. when match spans title + note), still excluding ancestor-only terms.
  return collectHighlightTerms(branches, field)
}

export function highlight(text: string, rawOrQuery: string | Query, field: 'text' | 'note' = 'text'): HighlightPart[] {
  const query = typeof rawOrQuery === 'string' ? parseQuery(rawOrQuery) : rawOrQuery
  const resolved = resolveHighlightTerms(text, query, field)
  if (resolved.textTerms.length === 0 && resolved.tags.length === 0 && resolved.mentions.length === 0) {
    return [{ text, hit: false }]
  }
  const extracted = text ? extractTokens(text) : { tokens: [], tags: new Set<string>(), mentions: new Set<string>() }
  const hitSpans: Array<{ start: number; end: number; kind: 'text' | 'tag' | 'mention'; token: string }> = []
  for (const token of extracted.tokens) {
    if (token.kind === 'tag' && resolved.tags.includes(token.normalized)) {
      hitSpans.push({ start: token.start, end: token.end, kind: 'tag', token: token.raw })
    } else if (token.kind === 'mention' && resolved.mentions.includes(token.normalized)) {
      hitSpans.push({ start: token.start, end: token.end, kind: 'mention', token: token.raw })
    }
  }
  for (const term of resolved.textTerms) {
    for (const match of findTextTermMatches(text, term)) {
      hitSpans.push({ start: match.start, end: match.end, kind: 'text', token: text.slice(match.start, match.end) })
    }
  }
  if (!hitSpans.length && !extracted.tokens.length) return [{ text, hit: false }]
  const spans: Array<{ start: number; end: number; kind: 'text' | 'tag' | 'mention'; token: string; hit: boolean }> = hitSpans.map((span) => ({ ...span, hit: true }))
  for (const token of extracted.tokens) {
    const overlaps = spans.some((span) => token.start < span.end && token.end > span.start)
    if (!overlaps) spans.push({ start: token.start, end: token.end, kind: token.kind, token: token.raw, hit: false })
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end)
  const parts: HighlightPart[] = []
  let cursor = 0
  for (const span of spans) {
    if (span.start < cursor) continue
    if (span.start > cursor) parts.push({ text: text.slice(cursor, span.start), hit: false })
    parts.push({
      text: text.slice(span.start, span.end),
      hit: span.hit,
      kind: span.kind,
      token: span.token,
    })
    cursor = span.end
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), hit: false })
  return parts.length ? parts : [{ text, hit: false }]
}
