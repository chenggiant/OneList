import type { Node, PlacementId, Workspace } from './domain.ts'
import { workspaceIndex, type Row } from './workspace.ts'

export type CompletionOperator = 'completed' | 'incomplete'
export type QueryTokenKind =
  | 'text'
  | 'tag'
  | 'mention'
  | 'completed'
  | 'incomplete'
  | 'excluded'
  | 'excludedTag'
  | 'excludedMention'
  | 'excludedCompletion'
  | 'or'

export type QueryToken = { raw: string; value: string; kind: QueryTokenKind; start: number; end: number }
export type QueryClause = {
  text: string[]
  tags: string[]
  mentions: string[]
  completion: CompletionOperator[]
  excludedCompletion: CompletionOperator[]
  excluded: string[]
  excludedTags: string[]
  excludedMentions: string[]
}
export type Query = QueryClause & {
  raw: string
  tokens: QueryToken[]
  branches: QueryClause[]
}

export type RawQueryToken = { raw: string; value: string; start: number; end: number }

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

export type SearchOptions = { showCompleted?: boolean; keepPlacementId?: PlacementId }
export type MatchedFields = { text: boolean; note: boolean }
export type SearchResult = {
  query: Query
  rows: Row[]
  hits: Set<PlacementId>
  matchedFields: Map<PlacementId, MatchedFields>
}

const IGNORED_PATTERN =
  /(?:https?:\/\/|www\.)[^\s<>()]+|`[^`\n]*`|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu
const TAG_TOKEN_PATTERN = /(?<![\p{L}\p{N}\p{M}_#/])#([\p{L}\p{N}\p{M}_-]+)/gu
const MENTION_TOKEN_PATTERN = /(?<![\p{L}\p{N}\p{M}_@./+-])@([\p{L}\p{N}\p{M}_-]+)/gu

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
      tokens.push({ raw: raw.slice(start, index), value, start, end: index })
    } else {
      while (index < raw.length && !/\s/.test(raw[index])) index++
      const rawToken = raw.slice(start, index)
      tokens.push({ raw: rawToken, value: rawToken, start, end: index })
    }
  }
  return tokens
}

function emptyClause(): QueryClause {
  return {
    text: [],
    tags: [],
    mentions: [],
    completion: [],
    excludedCompletion: [],
    excluded: [],
    excludedTags: [],
    excludedMentions: [],
  }
}

function clauseHasTerms(clause: QueryClause): boolean {
  return (
    clause.text.length > 0
    || clause.tags.length > 0
    || clause.mentions.length > 0
    || clause.completion.length > 0
    || clause.excludedCompletion.length > 0
    || clause.excluded.length > 0
    || clause.excludedTags.length > 0
    || clause.excludedMentions.length > 0
  )
}

function pushUnique<T>(list: T[], value: T) {
  if (!list.includes(value)) list.push(value)
}

export function parseQuery(raw: string): Query {
  const query: Query = {
    raw,
    ...emptyClause(),
    tokens: [],
    branches: [],
  }
  const rawTokens = tokenizeQuery(raw)
  let current = emptyClause()
  for (let index = 0; index < rawTokens.length; index++) {
    const token = rawTokens[index]
    if (!token.value) continue
    const isUnquotedOr = token.raw === 'OR' && token.value === 'OR'
    const hasNextTerm = rawTokens.slice(index + 1).some((next) => next.value && !(next.raw === 'OR' && next.value === 'OR'))
    if (isUnquotedOr && clauseHasTerms(current) && hasNextTerm) {
      query.branches.push(current)
      current = emptyClause()
      query.tokens.push({ ...token, kind: 'or', value: 'OR' })
      continue
    }
    const lower = token.value.toLowerCase()
    let kind: QueryTokenKind = 'text'
    let value = token.value
    if (lower === 'is:completed' || lower === 'is:complete') {
      kind = 'completed'
      pushUnique(current.completion, 'completed')
      pushUnique(query.completion, 'completed')
    } else if (lower === 'is:incomplete' || lower === 'is:open' || lower === 'is:todo') {
      kind = 'incomplete'
      pushUnique(current.completion, 'incomplete')
      pushUnique(query.completion, 'incomplete')
    } else if (lower === '-is:completed' || lower === '-is:complete') {
      kind = 'excludedCompletion'
      pushUnique(current.excludedCompletion, 'completed')
      pushUnique(query.excludedCompletion, 'completed')
    } else if (lower === '-is:incomplete') {
      kind = 'excludedCompletion'
      pushUnique(current.excludedCompletion, 'incomplete')
      pushUnique(query.excludedCompletion, 'incomplete')
    } else if (token.value.startsWith('-') && token.value.length > 1) {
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
        current.excluded.push(normalized)
        query.excluded.push(normalized)
      }
    } else if (token.value.startsWith('#') && token.value.length > 1) {
      kind = 'tag'
      value = token.value.slice(1)
      const normalized = value.toLowerCase()
      current.tags.push(normalized)
      query.tags.push(normalized)
    } else if (token.value.startsWith('@') && token.value.length > 1) {
      kind = 'mention'
      value = token.value.slice(1)
      const normalized = value.toLowerCase()
      current.mentions.push(normalized)
      query.mentions.push(normalized)
    } else {
      current.text.push(lower)
      query.text.push(lower)
    }
    query.tokens.push({ ...token, kind, value })
  }
  if (clauseHasTerms(current)) query.branches.push(current)
  return query
}

export function toggleQueryToken(raw: string, token: string): string {
  const target = token.trim()
  if (!target) return raw
  const normalizedTarget = target.toLowerCase()
  const tokens = tokenizeQuery(raw)
  const matching = tokens.filter((item) => item.value.toLowerCase() === normalizedTarget)
  if (matching.length > 0) {
    const remaining = tokens.filter((item) => item.value.toLowerCase() !== normalizedTarget).map((item) => item.raw)
    return remaining.length ? remaining.join(' ') + ' ' : ''
  }
  const trimmed = raw.trim()
  return trimmed ? `${trimmed} ${target} ` : `${target} `
}

export function hasPositiveTerms(query: Query): boolean {
  return query.text.length > 0 || query.tags.length > 0 || query.mentions.length > 0
}

export function removeQueryToken(raw: string, index: number): string {
  const tokens = tokenizeQuery(raw)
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
  while (end < raw.length && /[\p{L}\p{N}\p{M}_-]/u.test(raw[end])) end++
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
  const match = /([#@])([\p{L}\p{N}\p{M}_-]*)$/u.exec(textBeforeCaret)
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

function matchesClause(node: Node, doc: NodeDoc, clause: QueryClause): boolean {
  if (!matchesCompletion(node, clause)) return false
  if (clause.tags.some((tag) => !doc.tags.has(tag))) return false
  if (clause.mentions.some((mention) => !doc.mentions.has(mention))) return false
  if (clause.text.some((term) => !doc.combinedLower.includes(term))) return false
  if (clause.excluded.some((term) => doc.combinedLower.includes(term))) return false
  if (clause.excludedTags.some((tag) => doc.tags.has(tag))) return false
  if (clause.excludedMentions.some((mention) => doc.mentions.has(mention))) return false
  return true
}

function matchesNode(node: Node, doc: NodeDoc, query: Query): boolean {
  if (!query.branches.length) return false
  return query.branches.some((clause) => matchesClause(node, doc, clause))
}

function fieldHasMatch(doc: NodeDoc, field: 'text' | 'note', query: Query): boolean {
  const lower = field === 'text' ? doc.textLower : doc.noteLower
  const tokens = field === 'text' ? doc.textTokens : doc.noteTokens
  if (query.text.some((term) => lower.includes(term))) return true
  if (query.tags.some((tag) => tokens.tags.has(tag))) return true
  if (query.mentions.some((mention) => tokens.mentions.has(mention))) return true
  return false
}

export function searchRows(
  workspace: Workspace,
  rootId: PlacementId,
  raw: string,
  options: SearchOptions = {},
): SearchResult {
  const query = parseQuery(raw)
  const empty: SearchResult = { query, rows: [], hits: new Set(), matchedFields: new Map() }
  if (!raw.trim() || query.tokens.length === 0) return empty
  const index = workspaceIndex(workspace)
  const showCompleted = options.showCompleted ?? true
  const explicitCompletion = query.completion.length > 0 || query.excludedCompletion.length > 0
  const keepId = options.keepPlacementId
  const keepPath = new Set<PlacementId>()
  let keepCurrent: PlacementId | null = keepId ?? null
  while (keepCurrent && keepCurrent !== rootId && index.placements.has(keepCurrent) && !keepPath.has(keepCurrent)) {
    keepPath.add(keepCurrent)
    keepCurrent = index.placements.get(keepCurrent)!.parentPlacementId
  }
  const order: Row[] = []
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
    order.push(row)
    const kids = index.childrenByParent.get(row.placement.id) ?? []
    for (let i = kids.length - 1; i >= 0; i--) {
      const placement = kids[i]
      const node = placement.nodeId ? index.nodes.get(placement.nodeId) : undefined
      if (node) stack.push({ placement, node, depth: row.depth + 1 })
    }
  }
  const hits = new Set<PlacementId>()
  const matchedFields = new Map<PlacementId, MatchedFields>()
  for (const row of order) {
    const doc = nodeDoc(row.node)
    if (!matchesNode(row.node, doc, query)) continue
    hits.add(row.placement.id)
    matchedFields.set(row.placement.id, {
      text: fieldHasMatch(doc, 'text', query),
      note: fieldHasMatch(doc, 'note', query),
    })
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
  if (keepId && index.placements.has(keepId)) includePath(keepId)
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

export function highlight(text: string, rawOrQuery: string | Query): HighlightPart[] {
  const query = typeof rawOrQuery === 'string' ? parseQuery(rawOrQuery) : rawOrQuery
  if (!hasPositiveTerms(query)) return [{ text, hit: false }]
  const extracted = text ? extractTokens(text) : { tokens: [], tags: new Set<string>(), mentions: new Set<string>() }
  const hitSpans: Array<{ start: number; end: number; kind: 'text' | 'tag' | 'mention'; token: string }> = []
  for (const token of extracted.tokens) {
    if (token.kind === 'tag' && query.tags.includes(token.normalized)) {
      hitSpans.push({ start: token.start, end: token.end, kind: 'tag', token: token.raw })
    } else if (token.kind === 'mention' && query.mentions.includes(token.normalized)) {
      hitSpans.push({ start: token.start, end: token.end, kind: 'mention', token: token.raw })
    }
  }
  for (const term of query.text) {
    if (!term) continue
    const pattern = new RegExp(escapeRegExp(term), 'giu')
    for (const match of text.matchAll(pattern)) {
      const start = match.index
      hitSpans.push({ start, end: start + match[0].length, kind: 'text', token: match[0] })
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
