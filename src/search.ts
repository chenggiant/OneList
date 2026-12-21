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

export type QueryToken = { raw: string; value: string; kind: QueryTokenKind; start: number; end: number }
export type Query = {
  raw: string
  text: string[]
  tags: string[]
  mentions: string[]
  completion: CompletionOperator[]
  excludedCompletion: CompletionOperator[]
  excluded: string[]
  excludedTags: string[]
  excludedMentions: string[]
  tokens: QueryToken[]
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

export function parseQuery(raw: string): Query {
  const query: Query = {
    raw,
    text: [],
    tags: [],
    mentions: [],
    completion: [],
    excludedCompletion: [],
    excluded: [],
    excludedTags: [],
    excludedMentions: [],
    tokens: [],
  }
  for (const token of tokenizeQuery(raw)) {
    if (!token.value) continue
    const lower = token.value.toLowerCase()
    let kind: QueryTokenKind = 'text'
    let value = token.value
    if (lower === 'is:completed') {
      kind = 'completed'
      if (!query.completion.includes('completed')) query.completion.push('completed')
    } else if (lower === 'is:incomplete' || lower === 'is:open' || lower === 'is:todo') {
      kind = 'incomplete'
      if (!query.completion.includes('incomplete')) query.completion.push('incomplete')
    } else if (lower === '-is:completed') {
      kind = 'excludedCompletion'
      if (!query.excludedCompletion.includes('completed')) query.excludedCompletion.push('completed')
    } else if (lower === '-is:incomplete') {
      kind = 'excludedCompletion'
      if (!query.excludedCompletion.includes('incomplete')) query.excludedCompletion.push('incomplete')
    } else if (token.value.startsWith('-') && token.value.length > 1) {
      const body = token.value.slice(1)
      if (body.startsWith('#') && body.length > 1) {
        kind = 'excludedTag'
        value = body.slice(1)
        query.excludedTags.push(value.toLowerCase())
      } else if (body.startsWith('@') && body.length > 1) {
        kind = 'excludedMention'
        value = body.slice(1)
        query.excludedMentions.push(value.toLowerCase())
      } else {
        kind = 'excluded'
        value = body
        query.excluded.push(body.toLowerCase())
      }
    } else if (token.value.startsWith('#') && token.value.length > 1) {
      kind = 'tag'
      value = token.value.slice(1)
      query.tags.push(value.toLowerCase())
    } else if (token.value.startsWith('@') && token.value.length > 1) {
      kind = 'mention'
      value = token.value.slice(1)
      query.mentions.push(value.toLowerCase())
    } else {
      query.text.push(lower)
    }
    query.tokens.push({ ...token, kind, value })
  }
  return query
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

function matchesCompletion(node: Node, query: Query): boolean {
  const completed = Boolean(node.completedAt)
  for (const op of query.completion) {
    if (op === 'completed' && !completed) return false
    if (op === 'incomplete' && completed) return false
  }
  for (const op of query.excludedCompletion) {
    if (op === 'completed' && completed) return false
    if (op === 'incomplete' && !completed) return false
  }
  return true
}

function matchesNode(node: Node, doc: NodeDoc, query: Query): boolean {
  if (!matchesCompletion(node, query)) return false
  if (query.tags.some((tag) => !doc.tags.has(tag))) return false
  if (query.mentions.some((mention) => !doc.mentions.has(mention))) return false
  if (query.text.some((term) => !doc.combinedLower.includes(term))) return false
  if (query.excluded.some((term) => doc.combinedLower.includes(term))) return false
  if (query.excludedTags.some((tag) => doc.tags.has(tag))) return false
  if (query.excludedMentions.some((mention) => doc.mentions.has(mention))) return false
  return true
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
  const tags = new Map<string, string>()
  const mentions = new Map<string, string>()
  for (const node of workspace.nodes) {
    const doc = nodeDoc(node)
    for (const token of [...doc.textTokens.tokens, ...doc.noteTokens.tokens]) {
      const target = token.kind === 'tag' ? tags : mentions
      if (!target.has(token.normalized)) target.set(token.normalized, token.raw)
    }
  }
  const sortValues = (values: Iterable<string>) => Array.from(values).sort((a, b) => a.localeCompare(b))
  const result = { tags: sortValues(tags.values()), mentions: sortValues(mentions.values()) }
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
