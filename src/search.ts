import type { Mark, Node, NodeId, PlacementId, Workspace } from './domain.ts'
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
} from './dates.ts'

export type CompletionOperator = 'completed' | 'incomplete'
export type PropertyOperator =
  | 'hasNote'
  | 'hasFile'
  | 'hasImage'
  | 'hasDate'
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
  | 'date'
  | 'time'
  | 'excluded'
  | 'excludedTag'
  | 'excludedMention'
  | 'excludedCompletion'
  | 'excludedProperty'
  | 'excludedDate'
  | 'excludedTime'
  | 'inNote'
  | 'excludedInNote'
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
  tags: string[]
  mentions: string[]
  completion: CompletionOperator[]
  excludedCompletion: CompletionOperator[]
  properties: PropertyOperator[]
  excludedProperties: PropertyOperator[]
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
  backlinkTargetIds?: ReadonlySet<NodeId>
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
    tags: [],
    mentions: [],
    completion: [],
    excludedCompletion: [],
    properties: [],
    excludedProperties: [],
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
    || clause.tags.length > 0
    || clause.mentions.length > 0
    || clause.completion.length > 0
    || clause.excludedCompletion.length > 0
    || clause.properties.length > 0
    || clause.excludedProperties.length > 0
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
  if (lower === 'is:mirror' || lower === 'is:mirrored') return 'isMirror'
  if (lower === 'is:backlinks' || lower === 'is:backlink') return 'isBacklinks'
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

function parsePrefixedDateFilter(lower: string, now: Date): DateFilter | null {
  if (lower.startsWith('date:') && lower.length > 5) {
    const parsed = parseSingleDateExpression(lower.slice(5), now)
    if (parsed) return { op: 'range', start: parsed.date, end: parsed.endDate ?? parsed.date }
    return null
  }
  if (lower.startsWith('date-before:') && lower.length > 12) {
    const parsed = parseSingleDateExpression(lower.slice(12), now)
    if (parsed) return { op: 'before', date: parsed.date }
    return null
  }
  if (lower.startsWith('date-after:') && lower.length > 11) {
    const parsed = parseSingleDateExpression(lower.slice(11), now)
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

function parseTimeframeSpec(spec: string, now: Date): { startMs: number; endMs: number | null } | null {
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
    const startDay = d - dow
    return {
      startMs: Date.UTC(y, m, startDay, 0, 0, 0, 0),
      endMs: Date.UTC(y, m, startDay + 6, 23, 59, 59, 999),
    }
  }
  if (spec === 'last-week') {
    const dow = now.getUTCDay()
    const startDay = d - dow - 7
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

function parsePrefixedTimeFilter(lower: string, now: Date): TimeFilter | null {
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
  const bounds = parseTimeframeSpec(spec, now)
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

function matchBareDatePhrase(rawTokens: RawQueryToken[], index: number, now: Date): BareDateMatch | null {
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
      const leftDate = parseSingleDateExpression(leftText, now)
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
        const rightDate = parseSingleDateExpression(rightText, now)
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
    const parsed3 = parseSingleDateExpression(phrase3, now)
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
    const parsed2 = parseSingleDateExpression(phrase2, now)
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
    const parsed = parseSingleDateExpression(lower, now)!
    return { filter: { op: 'range', start: parsed.date, end: parsed.endDate ?? parsed.date }, consumed: 1, negated }
  }
  const month = parseMonthName(firstWord)
  if (month !== null) {
    return { filter: { op: 'month', month }, consumed: 1, negated }
  }
  const weekday = parseWeekdayName(firstWord)
  if (weekday !== null) {
    const parsed = parseSingleDateExpression(lower, now)!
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

export function parseQuery(raw: string, now: Date = new Date()): Query {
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
    const prefixedDate = !isQuoted ? parsePrefixedDateFilter(lower, now) : null
    const negPrefixedDate = !isQuoted && lower.startsWith('-') ? parsePrefixedDateFilter(lower.slice(1), now) : null
    const prefixedTime = !isQuoted ? parsePrefixedTimeFilter(lower, now) : null
    const negPrefixedTime = !isQuoted && lower.startsWith('-') ? parsePrefixedTimeFilter(lower.slice(1), now) : null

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
    } else {
      const bare = !isQuoted ? matchBareDatePhrase(rawTokens, index, now) : null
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
  dates: Array<{ date: string; endDate?: string }>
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
  const dates: Array<{ date: string; endDate?: string }> = []
  for (const mark of [...node.text.marks, ...node.note.marks]) {
    if (mark.kind === 'date') {
      const dm = mark as Extract<Mark, { kind: 'date' }>
      dates.push({ date: dm.date, endDate: dm.endDate })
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
    dates,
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
  backlinkTargetIds?: ReadonlySet<NodeId>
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
    case 'isMirror':
      return (ctx.occurrenceCounts.get(node.id) ?? 0) > 1
    case 'isBacklinks':
      return Boolean(ctx.backlinkTargetIds?.has(node.id))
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
  if (clause.dateFilters.some((filter) => !matchesDateFilter(doc, filter))) return false
  if (clause.excludedDateFilters.some((filter) => (filter.requireDate && doc.dates.length === 0) || matchesDateFilter(doc, filter))) return false
  if (clause.timeFilters.some((filter) => !matchesTimeFilter(node, filter))) return false
  if (clause.excludedTimeFilters.some((filter) => matchesTimeFilter(node, filter))) return false
  if (clause.tags.some((tag) => !doc.tags.has(tag))) return false
  if (clause.mentions.some((mention) => !doc.mentions.has(mention))) return false
  if (clauseTextTerms(clause).some((term) => !matchesTextTerm(doc.combinedLower, term))) return false
  if (clauseNoteTerms(clause).some((term) => !matchesTextTerm(doc.noteLower, term))) return false
  if (clauseExcludedNoteTerms(clause).some((term) => matchesTextTerm(doc.noteLower, term))) return false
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

export function searchRows(
  workspace: Workspace,
  rootId: PlacementId,
  raw: string,
  options: SearchOptions = {},
): SearchResult {
  const query = parseQuery(raw, options.now)
  const empty: SearchResult = { query, rows: [], hits: new Set(), matchedFields: new Map() }
  if (!raw.trim() || query.tokens.length === 0) return empty
  const index = workspaceIndex(workspace)
  const showCompleted = options.showCompleted ?? true
  const explicitCompletion =
    query.completion.length > 0
    || query.excludedCompletion.length > 0
    || query.timeFilters.some((f) => f.field === 'completedAt')
  const { occurrenceCounts } = placementStats(workspace)
  const ctx: MatchContext = {
    occurrenceCounts,
    attachmentNodeIds: options.attachmentNodeIds,
    imageNodeIds: options.imageNodeIds,
    backlinkTargetIds: options.backlinkTargetIds,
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
