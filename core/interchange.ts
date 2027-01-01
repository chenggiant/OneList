/**
 * Safe OPML 2.0, Markdown, HTML, Plain-Text interchange, pure-TS ZIP archive
 * builder, and bootstrap seeding for OneList.
 *
 * Pure TypeScript + standard Web APIs (zero node:* imports).
 */

import type {
  BacklinkEntry,
  ChildEdge,
  ExportFormat,
  LayoutMode,
  Mark,
  Node,
  NodeId,
  Placement,
  PlacementId,
  RichText,
  Workspace,
} from '../src/domain.ts'
import { isValidTime } from '../src/dates.ts'
import {
  CoreError,
  ROOT_PLACEMENT_ID,
  WORKSPACE_VERSION,
  newId,
  nowIso,
} from './driver.ts'
import type { BlobStore, SqlParam, SqliteDriver } from './driver.ts'
import {
  DocumentError,
  LAYOUT_MODES,
  MARK_KINDS,
  SIMPLE_MARKS,
  VALID_TEXT_COLORS,
  parseRichText,
  utf16Length,
  validateCursor,
  validateHref,
} from './documents.ts'
import { rebuildBacklinksForNode } from './backlinks.ts'
import { captureDelta, pruneHistory, unlinkOrphanBlobs } from './history.ts'

export const MAX_IMPORT_BYTES = 50 * 1024 * 1024
export const MIN_COLUMN_WIDTH = 40
export const MAX_COLUMN_WIDTH = 2400

const XML_DTD_ENTITY_RE = /<!\s*(?:DOCTYPE|ENTITY)\b/i
const ILLEGAL_XML_CHARS_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/
const ILLEGAL_XML_CHARS_GLOBAL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/g

// Native OPML metadata attributes
export const NODE_ATTR = '_loomtree_node_id'
export const PLACEMENT_ATTR = '_loomtree_placement_id'
export const EDGE_ATTR = '_loomtree_child_edge_id'
export const EDGE_RANK_ATTR = '_loomtree_child_edge_rank'
export const KIND_ATTR = '_loomtree_kind'
export const RANK_ATTR = '_loomtree_rank'
export const COLLAPSED_ATTR = '_loomtree_collapsed'
export const COMPLETED_ATTR = '_loomtree_completed_at'
export const CREATED_ATTR = '_loomtree_created_at'
export const UPDATED_ATTR = '_loomtree_updated_at'
export const LAYOUT_ATTR = '_loomtree_layout_mode'
export const COLUMN_WIDTH_ATTR = '_loomtree_column_width'
export const CODE_LANGUAGE_ATTR = '_loomtree_code_language'
export const TEXT_MARKS_ATTR = '_loomtree_text_marks'
export const NOTE_ATTR = '_loomtree_note'
export const NOTE_MARKS_ATTR = '_loomtree_note_marks'
export const BACKLINKS_ATTR = '_loomtree_backlinks'

export const FOREIGN_LAYOUT_ALIASES: Readonly<Record<string, LayoutMode>> = {
  bullet: 'list',
  bullets: 'list',
  number: 'numbered',
  ordered: 'numbered',
  'to-do': 'todo',
  checkbox: 'todo',
  p: 'paragraph',
  blockquote: 'quote',
  hr: 'divider',
  'code-block': 'code',
  codeblock: 'code',
}

const RANK_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const SEED_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'
const INSERT_CHUNK_SIZE = 100

const textEncoder = new TextEncoder()

export interface PlanNode {
  id: string
  text: RichText
  note: RichText
  completedAt: string | null
  layoutMode: LayoutMode
  columnWidth: number | null
  codeLanguage?: string | null
  createdAt?: string
  updatedAt?: string
}

export interface PlanEdge {
  id: string
  parentNodeId: string
  childNodeId: string
  rank: string
}

export interface PlanPlacement {
  id: string
  parentPlacementId: string | null
  nodeId: string
  childEdgeId: string | null
  kind: 'edge' | 'mirror'
  rank: string
  collapsed: boolean
}

export interface PlanBacklink {
  target_node_id: string
  start_offset: number
  end_offset: number
  display_text: string
}

export interface ImportPlan {
  nodes: PlanNode[]
  edges: PlanEdge[]
  placements: PlanPlacement[]
  backlinks: Record<string, PlanBacklink[]> | null
}

export type ImportMode = 'clean' | 'replace' | 'append'

export interface ImportOptions {
  mode?: ImportMode
  parentPlacementId?: string | null
  resetHistory?: boolean
  rootId?: string
  maxHistory?: number
  blobStore?: BlobStore
  maxImportBytes?: number
}

export interface ExportOptions {
  placementId?: string | null
  placementIds?: string[] | null
  rootPlacementId?: string | null
}

export interface ExportResult {
  format: ExportFormat
  content: string
  filename: string
}

export interface ZipEntry {
  name: string
  data: Uint8Array
}

// ---------------------------------------------------------------------------
// Local rank & graph helpers
// ---------------------------------------------------------------------------

function isValidRank(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 33 || code > 126) return false
  }
  return true
}

function resolveRank(used: Iterable<string>, requested: string): string {
  if (!isValidRank(requested)) {
    throw new CoreError(400, 'Invalid rank')
  }
  const usedSet = new Set(used)
  if (!usedSet.has(requested)) return requested
  let index = usedSet.size
  for (;;) {
    const block = Math.floor(index / RANK_ALPHABET.length)
    const position = index % RANK_ALPHABET.length
    const candidate = requested + 'z'.repeat(block) + RANK_ALPHABET[position]
    if (!usedSet.has(candidate)) return candidate
    index += 1
  }
}

function baseEncode(value: number, width: number, alphabet: string): string {
  if (value <= 0) return alphabet[0].repeat(Math.max(1, width))
  const digits: string[] = []
  const base = alphabet.length
  let cur = value
  while (cur > 0) {
    digits.push(alphabet[cur % base])
    cur = Math.floor(cur / base)
  }
  return digits.reverse().join('').padStart(width, alphabet[0])
}

function sequenceRank(index: number, count: number): string {
  const width = Math.max(1, baseEncode(Math.max(0, count - 1), 1, SEED_ALPHABET).length)
  return 'a' + baseEncode(index, width, SEED_ALPHABET)
}

function appendRanks(existingRanks: Set<string>, count: number): string[] {
  if (count <= 0) return []
  let maxRank = ''
  for (const r of existingRanks) {
    if (!maxRank || r > maxRank) maxRank = r
  }
  const prefix = existingRanks.size > 0 ? maxRank + 'z' : ''
  const used = new Set(existingRanks)
  const result: string[] = []
  for (let index = 0; index < count; index += 1) {
    let candidate = prefix + sequenceRank(index, count)
    if (used.has(candidate)) {
      candidate = resolveRank(used, candidate)
    }
    used.add(candidate)
    result.push(candidate)
  }
  return result
}

async function materializeChildrenInDb(
  db: SqliteDriver,
  nodeId: string,
  parentPlacementId: string,
  timestamp: string,
): Promise<void> {
  const stack: Array<[string, string]> = [[nodeId, parentPlacementId]]
  const seen = new Set<string>()
  while (stack.length > 0) {
    const [currentNode, currentPlacement] = stack.pop()!
    const key = `${currentNode}\0${currentPlacement}`
    if (seen.has(key)) continue
    seen.add(key)
    const edges = await db.all<{
      id: string
      child_node_id: string
      rank: string
    }>(
      'SELECT id, child_node_id, rank FROM child_edges WHERE parent_node_id = ? ORDER BY rank COLLATE BINARY, id',
      [currentNode],
    )
    for (const edge of edges) {
      const existing = await db.get<{ id: string }>(
        'SELECT id FROM placements WHERE parent_placement_id = ? AND child_edge_id = ?',
        [currentPlacement, edge.id],
      )
      let childPlacementId: string
      if (existing) {
        childPlacementId = existing.id
      } else {
        childPlacementId = newId()
        await db.run(
          'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed, created_at, updated_at) ' +
            "VALUES (?, ?, ?, ?, 'edge', ?, 0, ?, ?)",
          [childPlacementId, currentPlacement, edge.child_node_id, edge.id, edge.rank, timestamp, timestamp],
        )
      }
      stack.push([edge.child_node_id, childPlacementId])
    }
  }
}

// ---------------------------------------------------------------------------
// Strict Pure-TS XML 1.0 Parser (zero recursion, XXE-safe)
// ---------------------------------------------------------------------------

interface XmlElement {
  tag: string
  attrs: Record<string, string>
  children: XmlElement[]
}

function localName(tag: string): string {
  const braceIdx = tag.lastIndexOf('}')
  const stripped = braceIdx !== -1 ? tag.slice(braceIdx + 1) : tag
  const colonIdx = stripped.indexOf(':')
  return colonIdx !== -1 ? stripped.slice(colonIdx + 1) : stripped
}

function isXmlWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d
}

function isValidXml10CodePoint(cp: number): boolean {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  )
}

function isXmlNameStart(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x5f || // _
    code === 0x3a || // :
    code >= 0xc0
  )
}

function isXmlNameChar(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    isXmlNameStart(ch) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x2d || // -
    code === 0x2e // .
  )
}

function decodeXmlAttrValue(raw: string): string {
  let out = ''
  let i = 0
  const n = raw.length
  while (i < n) {
    const ch = raw[i]
    if (ch === '<') {
      throw new CoreError(422, 'Invalid OPML')
    }
    if (ch === '\t' || ch === '\n' || ch === '\r') {
      // XML 1.0 attribute-value normalization: literal whitespace -> space
      out += ' '
      i += 1
      continue
    }
    if (ch === '&') {
      const semi = raw.indexOf(';', i + 1)
      if (semi === -1) {
        throw new CoreError(422, 'Invalid OPML')
      }
      const entity = raw.slice(i + 1, semi)
      if (entity === 'amp') {
        out += '&'
      } else if (entity === 'lt') {
        out += '<'
      } else if (entity === 'gt') {
        out += '>'
      } else if (entity === 'quot') {
        out += '"'
      } else if (entity === 'apos') {
        out += "'"
      } else if (entity.startsWith('#x') || entity.startsWith('#X')) {
        const hex = entity.slice(2)
        if (!/^[0-9a-fA-F]+$/.test(hex)) {
          throw new CoreError(422, 'Invalid OPML')
        }
        const cp = parseInt(hex, 16)
        if (!isValidXml10CodePoint(cp)) {
          throw new CoreError(422, 'Invalid OPML')
        }
        out += String.fromCodePoint(cp)
      } else if (entity.startsWith('#')) {
        const dec = entity.slice(1)
        if (!/^\d+$/.test(dec)) {
          throw new CoreError(422, 'Invalid OPML')
        }
        const cp = parseInt(dec, 10)
        if (!isValidXml10CodePoint(cp)) {
          throw new CoreError(422, 'Invalid OPML')
        }
        out += String.fromCodePoint(cp)
      } else {
        throw new CoreError(422, 'Invalid OPML')
      }
      i = semi + 1
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function validateXmlTextContent(raw: string): void {
  let i = 0
  const n = raw.length
  while (i < n) {
    if (raw[i] === '&') {
      const semi = raw.indexOf(';', i + 1)
      if (semi === -1) throw new CoreError(422, 'Invalid OPML')
      const entity = raw.slice(i + 1, semi)
      if (
        entity === 'amp' ||
        entity === 'lt' ||
        entity === 'gt' ||
        entity === 'quot' ||
        entity === 'apos'
      ) {
        i = semi + 1
        continue
      }
      if (entity.startsWith('#x') || entity.startsWith('#X')) {
        const hex = entity.slice(2)
        if (!/^[0-9a-fA-F]+$/.test(hex) || !isValidXml10CodePoint(parseInt(hex, 16))) {
          throw new CoreError(422, 'Invalid OPML')
        }
        i = semi + 1
        continue
      }
      if (entity.startsWith('#')) {
        const dec = entity.slice(1)
        if (!/^\d+$/.test(dec) || !isValidXml10CodePoint(parseInt(dec, 10))) {
          throw new CoreError(422, 'Invalid OPML')
        }
        i = semi + 1
        continue
      }
      throw new CoreError(422, 'Invalid OPML')
    }
    if (raw[i] === ']' && raw.startsWith(']]>', i)) {
      throw new CoreError(422, 'Invalid OPML')
    }
    i += 1
  }
}

function parseStrictXml(rawXml: string): XmlElement {
  // Strip optional BOM and normalize line endings per XML 1.0 §2.11
  let xml = rawXml.startsWith('\ufeff') ? rawXml.slice(1) : rawXml
  xml = xml.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

  const n = xml.length
  let pos = 0
  let root: XmlElement | null = null
  const stack: XmlElement[] = []

  const skipWs = (): void => {
    while (pos < n && isXmlWhitespace(xml.charCodeAt(pos))) {
      pos += 1
    }
  }

  const readName = (): string => {
    if (pos >= n || !isXmlNameStart(xml[pos])) {
      throw new CoreError(422, 'Invalid OPML')
    }
    const start = pos
    pos += 1
    while (pos < n && isXmlNameChar(xml[pos])) {
      pos += 1
    }
    return xml.slice(start, pos)
  }

  while (pos < n) {
    if (xml[pos] !== '<') {
      const nextLt = xml.indexOf('<', pos)
      const end = nextLt === -1 ? n : nextLt
      const textChunk = xml.slice(pos, end)
      if (stack.length === 0) {
        if (textChunk.trim() !== '') {
          throw new CoreError(422, 'Invalid OPML')
        }
      } else {
        validateXmlTextContent(textChunk)
      }
      pos = end
      continue
    }

    // Comment <!-- ... -->
    if (xml.startsWith('<!--', pos)) {
      const endComment = xml.indexOf('-->', pos + 4)
      if (endComment === -1) {
        throw new CoreError(422, 'Invalid OPML')
      }
      const body = xml.slice(pos + 4, endComment)
      if (body.includes('--') || body.endsWith('-')) {
        throw new CoreError(422, 'Invalid OPML')
      }
      pos = endComment + 3
      continue
    }

    // CDATA <![CDATA[ ... ]]>
    if (xml.startsWith('<![CDATA[', pos)) {
      if (stack.length === 0) {
        throw new CoreError(422, 'Invalid OPML')
      }
      const endCdata = xml.indexOf(']]>', pos + 9)
      if (endCdata === -1) {
        throw new CoreError(422, 'Invalid OPML')
      }
      pos = endCdata + 3
      continue
    }

    // Processing Instruction / XML declaration <? ... ?>
    if (xml.startsWith('<?', pos)) {
      const endPi = xml.indexOf('?>', pos + 2)
      if (endPi === -1) {
        throw new CoreError(422, 'Invalid OPML')
      }
      pos = endPi + 2
      continue
    }

    // Any other <! declaration (DOCTYPE / ENTITY / etc.) is rejected
    if (xml.startsWith('<!', pos)) {
      throw new CoreError(422, 'Invalid OPML')
    }

    // End tag </name>
    if (xml.startsWith('</', pos)) {
      pos += 2
      const closeTag = readName()
      skipWs()
      if (pos >= n || xml[pos] !== '>') {
        throw new CoreError(422, 'Invalid OPML')
      }
      pos += 1
      const open = stack.pop()
      if (!open || open.tag !== closeTag) {
        throw new CoreError(422, 'Invalid OPML')
      }
      continue
    }

    // Start tag <name attr="val" ...> or <name .../>
    if (stack.length === 0 && root !== null) {
      // Multiple root elements
      throw new CoreError(422, 'Invalid OPML')
    }
    pos += 1
    const tagName = readName()
    const attrs: Record<string, string> = Object.create(null) as Record<string, string>
    let selfClosing = false

    for (;;) {
      const hadWs = pos < n && isXmlWhitespace(xml.charCodeAt(pos))
      skipWs()
      if (pos >= n) {
        throw new CoreError(422, 'Invalid OPML')
      }
      if (xml[pos] === '>') {
        pos += 1
        break
      }
      if (xml[pos] === '/' && pos + 1 < n && xml[pos + 1] === '>') {
        selfClosing = true
        pos += 2
        break
      }
      if (!hadWs) {
        throw new CoreError(422, 'Invalid OPML')
      }
      const attrName = readName()
      if (Object.prototype.hasOwnProperty.call(attrs, attrName)) {
        throw new CoreError(422, 'Invalid OPML')
      }
      skipWs()
      if (pos >= n || xml[pos] !== '=') {
        throw new CoreError(422, 'Invalid OPML')
      }
      pos += 1
      skipWs()
      if (pos >= n || (xml[pos] !== '"' && xml[pos] !== "'")) {
        throw new CoreError(422, 'Invalid OPML')
      }
      const quote = xml[pos]
      pos += 1
      const valStart = pos
      const valEnd = xml.indexOf(quote, valStart)
      if (valEnd === -1) {
        throw new CoreError(422, 'Invalid OPML')
      }
      attrs[attrName] = decodeXmlAttrValue(xml.slice(valStart, valEnd))
      pos = valEnd + 1
    }

    const elem: XmlElement = { tag: tagName, attrs, children: [] }
    if (stack.length === 0) {
      root = elem
    } else {
      stack[stack.length - 1].children.push(elem)
    }
    if (!selfClosing) {
      stack.push(elem)
    }
  }

  if (root === null || stack.length !== 0) {
    throw new CoreError(422, 'Invalid OPML')
  }
  return root
}

// ---------------------------------------------------------------------------
// Formatting / Validation Helpers
// ---------------------------------------------------------------------------

function xmlAttr(name: string, value: string): string {
  const cleaned = value.replace(ILLEGAL_XML_CHARS_GLOBAL_RE, '')
  const escaped = cleaned
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;')
    .replace(/\t/g, '&#9;')
  return ` ${name}="${escaped}"`
}

function escapeHtml(value: string, quote = false): string {
  let out = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  if (quote) {
    out = out.replace(/"/g, '&quot;').replace(/'/g, '&#x27;')
  }
  return out
}

function parseBoolAttr(value: string | undefined, label: string, strict = true): boolean {
  if (value === undefined) return false
  const normalized = value.trim().toLowerCase()
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === '') {
    return false
  }
  if (strict) {
    throw new CoreError(422, `Invalid ${label}`)
  }
  return false
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStrictInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && Number.isSafeInteger(value)
}

function validateMarksForImport(raw: unknown, text: string, label: string): Mark[] {
  if (raw === null || raw === undefined) return []
  if (!Array.isArray(raw)) {
    throw new CoreError(422, `Invalid ${label}`)
  }
  const limit = utf16Length(text)
  const marks: Mark[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      throw new CoreError(422, `Invalid ${label}`)
    }
    const kind = item.kind
    const start = item.start
    const end = item.end
    if (typeof kind !== 'string' || !MARK_KINDS.has(kind)) {
      throw new CoreError(422, `Invalid ${label} kind`)
    }
    if (!isStrictInt(start) || !isStrictInt(end) || start < 0 || end < start || end > limit) {
      throw new CoreError(422, `Invalid ${label} range`)
    }
    if (SIMPLE_MARKS.has(kind)) {
      marks.push({ kind: kind as 'bold' | 'italic' | 'underline' | 'strike' | 'code', start, end })
    } else if (kind === 'color' || kind === 'highlight') {
      const color = item.color
      if (typeof color !== 'string' || !VALID_TEXT_COLORS.has(color)) {
        throw new CoreError(422, `Invalid ${label} color`)
      }
      marks.push({ kind, start, end, color: color as Extract<Mark, { kind: 'color' }>['color'] })
    } else if (kind === 'link') {
      const href = item.href
      if (typeof href !== 'string') {
        throw new CoreError(422, `Invalid ${label} link`)
      }
      marks.push({ kind: 'link', start, end, href })
    } else if (kind === 'tag' || kind === 'mention') {
      const value = item.value
      if (typeof value !== 'string') {
        throw new CoreError(422, `Invalid ${label} value`)
      }
      marks.push({ kind, start, end, value })
    } else if (kind === 'date') {
      const dateVal = item.date
      if (typeof dateVal !== 'string' || !dateVal) {
        throw new CoreError(422, `Invalid ${label} date`)
      }
      const entry: Extract<Mark, { kind: 'date' }> = { kind: 'date', start, end, date: dateVal }
      if ('endDate' in item) {
        const endVal = item.endDate
        if (typeof endVal !== 'string' || !endVal) {
          throw new CoreError(422, `Invalid ${label} endDate`)
        }
        entry.endDate = endVal
      }
      if ('time' in item) {
        const timeVal = item.time
        if (typeof timeVal !== 'string' || !isValidTime(timeVal)) {
          throw new CoreError(422, `Invalid ${label} time`)
        }
        entry.time = timeVal
      }
      if ('endTime' in item) {
        const endTimeVal = item.endTime
        if (typeof endTimeVal !== 'string' || !isValidTime(endTimeVal)) {
          throw new CoreError(422, `Invalid ${label} endTime`)
        }
        entry.endTime = endTimeVal
      }
      marks.push(entry)
    } else {
      const target = item.target
      if (typeof target !== 'string' || !target) {
        throw new CoreError(422, `Invalid ${label} reference`)
      }
      marks.push({ kind: 'reference', start, end, target: target as NodeId })
    }
  }
  return marks
}

function parseMarksAttr(value: string | undefined, text: string, label: string): Mark[] {
  if (value === undefined) return []
  let raw: unknown
  try {
    raw = JSON.parse(value)
  } catch {
    throw new CoreError(422, `Invalid ${label}`)
  }
  return validateMarksForImport(raw, text, label)
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aObj = a as Record<string, unknown>
    const bObj = b as Record<string, unknown>
    const aKeys = Object.keys(aObj).filter((k) => aObj[k] !== undefined)
    const bKeys = Object.keys(bObj).filter((k) => bObj[k] !== undefined)
    if (aKeys.length !== bKeys.length) return false
    for (const key of aKeys) {
      if (!Object.prototype.hasOwnProperty.call(bObj, key)) return false
      if (!deepEqual(aObj[key], bObj[key])) return false
    }
    return true
  }
  return false
}

function pad8(n: number): string {
  return String(n).padStart(8, '0')
}

function assertPayloadSize(raw: string, maxBytes: number): void {
  if (raw.length > maxBytes || textEncoder.encode(raw).length > maxBytes) {
    throw new CoreError(413, 'Import payload exceeds 50 MB limit')
  }
}

// ---------------------------------------------------------------------------
// Plan validation
// ---------------------------------------------------------------------------

export function validatePlan(plan: ImportPlan, rootId = ROOT_PLACEMENT_ID): void {
  const nodes = new Map<string, PlanNode>()
  for (const node of plan.nodes) {
    const nodeId = node.id
    if (typeof nodeId !== 'string' || !nodeId || nodes.has(nodeId)) {
      throw new CoreError(422, 'Invalid or duplicate node ID')
    }
    validateMarksForImport(node.text.marks, node.text.text, 'text marks')
    validateMarksForImport(node.note.marks, node.note.text, 'note marks')
    if (!LAYOUT_MODES.has(node.layoutMode)) {
      throw new CoreError(422, 'Invalid layout mode')
    }
    const cw = node.columnWidth
    if (
      cw !== null &&
      cw !== undefined &&
      (!isStrictInt(cw) || cw < MIN_COLUMN_WIDTH || cw > MAX_COLUMN_WIDTH)
    ) {
      throw new CoreError(422, 'Invalid column width')
    }
    if (node.completedAt !== null && typeof node.completedAt !== 'string') {
      throw new CoreError(422, 'Invalid completion state')
    }
    try {
      parseRichText(node.text, { label: 'text' })
      parseRichText(node.note, { label: 'note' })
    } catch (err) {
      if (err instanceof DocumentError || err instanceof CoreError) {
        throw new CoreError(422, err.message)
      }
      throw new CoreError(422, 'Invalid document')
    }
    nodes.set(nodeId, node)
  }

  const edges = new Map<string, PlanEdge>()
  const nodeAdjacency = new Map<string, string[]>()
  const nodeIndegree = new Map<string, number>()
  for (const nodeId of nodes.keys()) {
    nodeAdjacency.set(nodeId, [])
    nodeIndegree.set(nodeId, 0)
  }
  const parentChildPairs = new Set<string>()
  const parentRanks = new Set<string>()

  for (const edge of plan.edges) {
    const edgeId = edge.id
    if (typeof edgeId !== 'string' || !edgeId || edges.has(edgeId)) {
      throw new CoreError(422, 'Invalid or duplicate child edge ID')
    }
    if (!isValidRank(edge.rank)) {
      throw new CoreError(422, 'Invalid child edge rank')
    }
    const parentId = edge.parentNodeId
    const childId = edge.childNodeId
    if (!nodes.has(parentId) || !nodes.has(childId)) {
      throw new CoreError(422, 'Child edge references an unknown node')
    }
    if (parentId === childId) {
      throw new CoreError(400, 'Import contains a cycle')
    }
    const pairKey = `${parentId}\0${childId}`
    if (parentChildPairs.has(pairKey)) {
      throw new CoreError(422, 'Duplicate parent and child edge')
    }
    const rankKey = `${parentId}\0${edge.rank}`
    if (parentRanks.has(rankKey)) {
      throw new CoreError(422, 'Duplicate child edge rank')
    }
    parentChildPairs.add(pairKey)
    parentRanks.add(rankKey)
    edges.set(edgeId, edge)
    nodeAdjacency.get(parentId)!.push(childId)
    nodeIndegree.set(childId, (nodeIndegree.get(childId) ?? 0) + 1)
  }

  // Kahn topological sort on node graph
  const readyNodes: string[] = []
  for (const [nodeId, degree] of nodeIndegree.entries()) {
    if (degree === 0) readyNodes.push(nodeId)
  }
  let visitedNodes = 0
  while (readyNodes.length > 0) {
    const current = readyNodes.pop()!
    visitedNodes += 1
    for (const childId of nodeAdjacency.get(current)!) {
      const nextDeg = nodeIndegree.get(childId)! - 1
      nodeIndegree.set(childId, nextDeg)
      if (nextDeg === 0) readyNodes.push(childId)
    }
  }
  if (visitedNodes !== nodes.size) {
    throw new CoreError(400, 'Import contains a cycle')
  }

  const placements = new Map<string, PlanPlacement>()
  const rankingKeys = new Set<string>()
  for (const placement of plan.placements) {
    const pid = placement.id
    if (typeof pid !== 'string' || !pid || pid === rootId || placements.has(pid)) {
      throw new CoreError(422, 'Invalid or duplicate placement ID')
    }
    if (!nodes.has(placement.nodeId)) {
      throw new CoreError(422, 'Placement references an unknown node')
    }
    if (placement.kind !== 'edge' && placement.kind !== 'mirror') {
      throw new CoreError(422, 'Invalid placement kind')
    }
    if (!isValidRank(placement.rank)) {
      throw new CoreError(422, 'Invalid placement rank')
    }
    const rKey = `${placement.parentPlacementId ?? '\x01ROOT'}\0${placement.rank}`
    if (rankingKeys.has(rKey)) {
      throw new CoreError(422, 'Duplicate placement rank')
    }
    rankingKeys.add(rKey)
    placements.set(pid, placement)
  }

  for (const placement of plan.placements) {
    const parentId = placement.parentPlacementId
    if (parentId !== null && !placements.has(parentId)) {
      throw new CoreError(422, 'Placement references an unknown parent')
    }
  }

  for (const placement of plan.placements) {
    const parentId = placement.parentPlacementId
    if (parentId === null) {
      if (placement.kind !== 'mirror' || placement.childEdgeId !== null) {
        throw new CoreError(422, 'Top-level placement must be a root occurrence')
      }
    } else {
      const parent = placements.get(parentId)!
      if (placement.kind === 'edge') {
        const edgeId = placement.childEdgeId
        if (!edgeId || !edges.has(edgeId)) {
          throw new CoreError(422, 'Edge placement references an unknown child edge')
        }
        const edge = edges.get(edgeId)!
        if (
          parent.nodeId !== edge.parentNodeId ||
          placement.nodeId !== edge.childNodeId ||
          placement.rank !== edge.rank
        ) {
          throw new CoreError(422, 'Child edge does not match its placement')
        }
      } else if (placement.childEdgeId !== null) {
        throw new CoreError(422, 'Mirror placement cannot reference a child edge')
      }
    }
  }

  const edgesByParent = new Map<string, PlanEdge[]>()
  for (const edge of plan.edges) {
    let list = edgesByParent.get(edge.parentNodeId)
    if (!list) {
      list = []
      edgesByParent.set(edge.parentNodeId, list)
    }
    list.push(edge)
  }
  const childPlacements = new Map<string, PlanPlacement[]>()
  for (const placement of plan.placements) {
    if (placement.parentPlacementId !== null) {
      let list = childPlacements.get(placement.parentPlacementId)
      if (!list) {
        list = []
        childPlacements.set(placement.parentPlacementId, list)
      }
      list.push(placement)
    }
  }
  const materializedEdges = new Set<string>()
  for (const placement of plan.placements) {
    const expected = new Set((edgesByParent.get(placement.nodeId) ?? []).map((e) => e.id))
    const actualCounts = new Map<string, number>()
    for (const child of childPlacements.get(placement.id) ?? []) {
      if (child.kind === 'edge' && child.childEdgeId !== null) {
        actualCounts.set(child.childEdgeId, (actualCounts.get(child.childEdgeId) ?? 0) + 1)
      }
    }
    for (const [edgeId, count] of actualCounts.entries()) {
      if (!expected.has(edgeId)) {
        throw new CoreError(422, 'Placement materializes a non-child logical edge')
      }
      if (count !== 1) {
        throw new CoreError(422, 'Logical child edge is materialized more than once')
      }
      materializedEdges.add(edgeId)
    }
  }
  if (materializedEdges.size !== edges.size) {
    throw new CoreError(422, 'Logical child edge is not materialized')
  }

  if (plan.backlinks !== null) {
    const seenBacklinks = new Set<string>()
    for (const [sourceId, entries] of Object.entries(plan.backlinks)) {
      const sourceNode = nodes.get(sourceId)
      if (!sourceNode) {
        throw new CoreError(422, 'Backlink references an unknown source node')
      }
      const sourceText = sourceNode.text.text
      const sourceNote = sourceNode.note.text
      const combinedSource = sourceNote ? `${sourceText}\n${sourceNote}` : sourceText
      for (const entry of entries) {
        if (!isPlainRecord(entry)) {
          throw new CoreError(422, 'Invalid backlink metadata')
        }
        const keys = Object.keys(entry)
        if (
          keys.length !== 4 ||
          !('target_node_id' in entry) ||
          !('start_offset' in entry) ||
          !('end_offset' in entry) ||
          !('display_text' in entry)
        ) {
          throw new CoreError(422, 'Invalid backlink metadata')
        }
        const targetId = entry.target_node_id
        if (typeof targetId !== 'string' || !nodes.has(targetId)) {
          throw new CoreError(422, 'Backlink references an unknown target node')
        }
        const start = entry.start_offset
        const end = entry.end_offset
        if (!isStrictInt(start) || !isStrictInt(end) || start < 0 || end <= start) {
          throw new CoreError(422, 'Invalid backlink range')
        }
        if (typeof entry.display_text !== 'string') {
          throw new CoreError(422, 'Invalid backlink display text')
        }
        try {
          validateCursor({ placementId: null, start, end }, combinedSource, 'backlink range')
        } catch (err) {
          throw new CoreError(422, err instanceof Error ? err.message : 'Invalid backlink range')
        }
        const blKey = `${sourceId}\0${targetId}\0${start}`
        if (seenBacklinks.has(blKey)) {
          throw new CoreError(422, 'Duplicate backlink')
        }
        seenBacklinks.add(blKey)
      }
    }
  }

  // Kahn topological sort on placement graph
  const placementAdjacency = new Map<string, string[]>()
  const placementIndegree = new Map<string, number>()
  for (const pid of placements.keys()) {
    placementAdjacency.set(pid, [])
    placementIndegree.set(pid, 0)
  }
  for (const placement of plan.placements) {
    if (placement.parentPlacementId !== null) {
      placementAdjacency.get(placement.parentPlacementId)!.push(placement.id)
      placementIndegree.set(placement.id, (placementIndegree.get(placement.id) ?? 0) + 1)
    }
  }
  const readyPlacements: string[] = []
  for (const [pid, degree] of placementIndegree.entries()) {
    if (degree === 0) readyPlacements.push(pid)
  }
  let visitedPlacements = 0
  while (readyPlacements.length > 0) {
    const current = readyPlacements.pop()!
    visitedPlacements += 1
    for (const childId of placementAdjacency.get(current)!) {
      const nextDeg = placementIndegree.get(childId)! - 1
      placementIndegree.set(childId, nextDeg)
      if (nextDeg === 0) readyPlacements.push(childId)
    }
  }
  if (visitedPlacements !== placements.size) {
    throw new CoreError(400, 'Import contains a placement cycle')
  }
}

// ---------------------------------------------------------------------------
// Plain-Text Parser
// ---------------------------------------------------------------------------

export function parsePlain(
  text: string,
  rootId = ROOT_PLACEMENT_ID,
  maxImportBytes = MAX_IMPORT_BYTES,
): ImportPlan {
  if (typeof text !== 'string') {
    throw new CoreError(422, 'Plain text is required')
  }
  assertPayloadSize(text, maxImportBytes)
  const cleaned = text.replace(ILLEGAL_XML_CHARS_GLOBAL_RE, '')
  const normalized = (cleaned.startsWith('\ufeff') ? cleaned.slice(1) : cleaned)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')

  // Split on all Unicode line breaks while preserving empty middle lines
  const rawLines =
    normalized === ''
      ? []
      : (normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized).split('\n')

  const items: Array<[number, string]> = []
  for (const rawLine of rawLines) {
    let index = 0
    let width = 0
    while (index < rawLine.length && (rawLine[index] === ' ' || rawLine[index] === '\t')) {
      width += rawLine[index] === '\t' ? 2 : 1
      index += 1
    }
    const content = rawLine.slice(index).replace(/[ \t]+$/, '')
    items.push([width, content])
  }

  if (items.length === 0) {
    return { nodes: [], edges: [], placements: [], backlinks: null }
  }

  let minimum = items[0][0]
  for (let i = 1; i < items.length; i += 1) {
    if (items[i][0] < minimum) minimum = items[i][0]
  }

  const stack: number[] = []
  const path: Array<[string, string]> = []
  const childCounts = new Map<string | null, number>()
  const nodes: PlanNode[] = []
  const edges: PlanEdge[] = []
  const placements: PlanPlacement[] = []

  for (const [rawWidth, content] of items) {
    const width = rawWidth - minimum
    while (stack.length > 0 && width < stack[stack.length - 1]) {
      stack.pop()
    }
    let depth: number
    if (stack.length === 0) {
      stack.push(width)
      depth = 0
    } else if (width === stack[stack.length - 1]) {
      depth = stack.length - 1
    } else {
      stack.push(width)
      depth = stack.length - 1
    }

    let parentPlacementId: string | null = null
    let parentNodeId: string | null = null
    if (depth > 0) {
      ;[parentPlacementId, parentNodeId] = path[depth - 1]
    }

    const siblingIndex = childCounts.get(parentPlacementId) ?? 0
    childCounts.set(parentPlacementId, siblingIndex + 1)
    const rank = pad8(siblingIndex)

    const nodeId = newId()
    const placementId = newId()
    nodes.push({
      id: nodeId,
      text: { text: content, marks: [] },
      note: { text: '', marks: [] },
      completedAt: null,
      layoutMode: 'list',
      columnWidth: null,
    })

    let childEdgeId: string | null = null
    let kind: 'edge' | 'mirror' = 'mirror'
    if (parentPlacementId !== null) {
      const edgeId = newId()
      childEdgeId = edgeId
      kind = 'edge'
      edges.push({
        id: edgeId,
        parentNodeId: parentNodeId!,
        childNodeId: nodeId,
        rank,
      })
    }

    placements.push({
      id: placementId,
      parentPlacementId,
      nodeId,
      childEdgeId,
      kind,
      rank,
      collapsed: false,
    })
    path.length = depth
    path.push([placementId, nodeId])
  }

  const plan: ImportPlan = { nodes, edges, placements, backlinks: null }
  validatePlan(plan, rootId)
  return plan
}

// ---------------------------------------------------------------------------
// OPML 2.0 Parser
// ---------------------------------------------------------------------------

export function parseOpml(
  xml: string,
  rootId = ROOT_PLACEMENT_ID,
  maxImportBytes = MAX_IMPORT_BYTES,
): ImportPlan {
  if (typeof xml !== 'string') {
    throw new CoreError(422, 'OPML is required')
  }
  assertPayloadSize(xml, maxImportBytes)
  if (XML_DTD_ENTITY_RE.test(xml)) {
    throw new CoreError(422, 'XML DTD and entity declarations are not allowed')
  }
  if (ILLEGAL_XML_CHARS_RE.test(xml)) {
    throw new CoreError(422, 'OPML contains illegal XML control characters')
  }

  const root = parseStrictXml(xml)
  if (localName(root.tag) !== 'opml') {
    throw new CoreError(422, 'Expected OPML document')
  }
  const body = root.children.find((child) => localName(child.tag) === 'body')
  if (!body) {
    throw new CoreError(422, 'Expected OPML body')
  }

  const topOutlines = body.children.filter((child) => localName(child.tag) === 'outline')
  const nodesById = new Map<string, PlanNode>()
  const nodeOrder: string[] = []
  const edgesById = new Map<string, PlanEdge>()
  const edgeOrder: PlanEdge[] = []
  const edgeByParentChild = new Map<string, string>()
  const edgeRankByParent = new Map<string, string>()
  const placements: PlanPlacement[] = []
  const placementIds = new Set<string>()
  const placementRanks = new Set<string>()
  const nodeConflicts: string[] = []
  const backlinkValues = new Map<string, string | undefined>()
  const backlinkConflicts: string[] = []
  const backlinksBySource: Record<string, PlanBacklink[]> = {}
  let hasBacklinks = false

  // Iterative preorder traversal
  const stack: Array<[XmlElement, string | null, string | null, number]> = []
  for (let index = topOutlines.length - 1; index >= 0; index -= 1) {
    stack.push([topOutlines[index], null, null, index])
  }

  while (stack.length > 0) {
    const [element, parentPlacementId, parentNodeId, siblingIndex] = stack.pop()!
    const attrs = element.attrs

    const text = attrs.text ?? attrs._text ?? attrs.title ?? ''
    const marks = parseMarksAttr(attrs[TEXT_MARKS_ATTR], text, 'text marks')

    let nodeId = attrs[NODE_ATTR]
    if (nodeId !== undefined) {
      if (!nodeId.trim()) {
        throw new CoreError(422, 'Invalid node ID')
      }
    } else {
      nodeId = newId()
    }

    const noteText = attrs[NOTE_ATTR] ?? attrs._note ?? attrs.note ?? ''
    const noteMarks = parseMarksAttr(attrs[NOTE_MARKS_ATTR], noteText, 'note marks')

    let completedAt: string | null = null
    if (COMPLETED_ATTR in attrs) {
      const completedRaw = attrs[COMPLETED_ATTR]
      if (completedRaw) completedAt = completedRaw
    } else {
      for (const flag of ['_complete', 'complete', 'completed']) {
        const val = (attrs[flag] ?? '').trim().toLowerCase()
        if (val === 'true' || val === '1' || val === 'yes') {
          completedAt = nowIso()
          break
        }
      }
    }

    let layout: LayoutMode = 'list'
    if (LAYOUT_ATTR in attrs) {
      const layoutRaw = attrs[LAYOUT_ATTR]
      if (!LAYOUT_MODES.has(layoutRaw as LayoutMode)) {
        throw new CoreError(422, 'Invalid layout mode')
      }
      layout = layoutRaw as LayoutMode
    } else if ('layoutMode' in attrs || '_layout' in attrs || 'layout' in attrs) {
      const layoutRaw = (attrs.layoutMode ?? attrs._layout ?? attrs.layout ?? '').trim().toLowerCase()
      const mapped = FOREIGN_LAYOUT_ALIASES[layoutRaw] ?? layoutRaw
      layout = LAYOUT_MODES.has(mapped as LayoutMode) ? (mapped as LayoutMode) : 'list'
    }

    let columnWidth: number | null = null
    if (COLUMN_WIDTH_ATTR in attrs) {
      const rawCw = attrs[COLUMN_WIDTH_ATTR].trim()
      if (rawCw) {
        if (!/^-?\d+$/.test(rawCw)) {
          throw new CoreError(422, 'Invalid column width')
        }
        const parsedCw = Number(rawCw)
        if (!Number.isSafeInteger(parsedCw) || parsedCw < MIN_COLUMN_WIDTH || parsedCw > MAX_COLUMN_WIDTH) {
          throw new CoreError(422, 'Invalid column width')
        }
        columnWidth = parsedCw
      }
    } else {
      for (const flag of ['columnWidth', '_column_width', 'column_width']) {
        if (flag in attrs && attrs[flag].trim()) {
          const num = Number(attrs[flag].trim())
          const parsedCw = Number.isFinite(num) ? Math.round(num) : -1
          if (parsedCw >= MIN_COLUMN_WIDTH && parsedCw <= MAX_COLUMN_WIDTH) {
            columnWidth = parsedCw
          }
          break
        }
      }
    }

    const createdAt = attrs[CREATED_ATTR] || undefined
    const updatedAt = attrs[UPDATED_ATTR] || undefined

    let collapsed = false
    if (COLLAPSED_ATTR in attrs) {
      collapsed = parseBoolAttr(attrs[COLLAPSED_ATTR], 'collapsed state', true)
    } else {
      for (const flag of ['_collapse', '_collapsed', 'collapsed', 'isCollapsed']) {
        if (flag in attrs) {
          collapsed = parseBoolAttr(attrs[flag], 'collapsed state', false)
          break
        }
      }
    }

    const rawCodeLang = (attrs[CODE_LANGUAGE_ATTR] ?? attrs.codeLanguage ?? attrs.language ?? '').trim().toLowerCase()
    const codeLanguage = rawCodeLang ? rawCodeLang.slice(0, 32) : null

    const node: PlanNode = {
      id: nodeId,
      text: { text, marks },
      note: { text: noteText, marks: noteMarks },
      completedAt,
      layoutMode: layout,
      columnWidth,
      codeLanguage,
    }
    if (createdAt !== undefined) node.createdAt = createdAt
    if (updatedAt !== undefined) node.updatedAt = updatedAt

    const existingNode = nodesById.get(nodeId)
    if (existingNode !== undefined) {
      if (!deepEqual(existingNode, node)) {
        nodeConflicts.push(nodeId)
      }
    } else {
      nodesById.set(nodeId, node)
      nodeOrder.push(nodeId)
    }

    const rawBacklinks = attrs[BACKLINKS_ATTR]
    if (backlinkValues.has(nodeId)) {
      if (backlinkValues.get(nodeId) !== rawBacklinks) {
        backlinkConflicts.push(nodeId)
      }
    } else {
      backlinkValues.set(nodeId, rawBacklinks)
    }
    if (rawBacklinks !== undefined) {
      let parsedBacklinks: unknown
      try {
        parsedBacklinks = JSON.parse(rawBacklinks)
      } catch {
        throw new CoreError(422, 'Invalid backlink metadata')
      }
      if (!Array.isArray(parsedBacklinks)) {
        throw new CoreError(422, 'Invalid backlink metadata')
      }
      backlinksBySource[nodeId] = parsedBacklinks as PlanBacklink[]
      hasBacklinks = true
    }

    let placementId = attrs[PLACEMENT_ATTR]
    if (placementId === undefined) {
      placementId = newId()
    } else if (!placementId.trim()) {
      throw new CoreError(422, 'Invalid placement ID')
    }
    if (placementId === rootId || placementIds.has(placementId)) {
      throw new CoreError(422, `Invalid or duplicate placement ID ${placementId}`)
    }
    placementIds.add(placementId)

    let rank = attrs[RANK_ATTR]
    if (rank === undefined) {
      rank = pad8(siblingIndex)
    } else if (!rank.trim()) {
      throw new CoreError(422, 'Invalid placement rank')
    }
    const pRankKey = `${parentPlacementId ?? '\x01ROOT'}\0${rank}`
    if (placementRanks.has(pRankKey)) {
      throw new CoreError(422, 'Duplicate placement rank')
    }
    placementRanks.add(pRankKey)

    const kindRaw = attrs[KIND_ATTR]
    const edgeIdAttr = attrs[EDGE_ATTR]
    let kind: 'edge' | 'mirror'
    if (kindRaw !== undefined) {
      if (kindRaw !== 'edge' && kindRaw !== 'mirror') {
        throw new CoreError(422, 'Invalid placement kind')
      }
      kind = kindRaw
    } else if (parentPlacementId === null) {
      kind = 'mirror'
    } else {
      kind = 'edge'
    }

    let childEdgeId: string | null = null
    if (kind === 'mirror') {
      if (edgeIdAttr) {
        throw new CoreError(422, 'Mirror placement cannot reference a child edge')
      }
    } else {
      if (parentPlacementId === null || parentNodeId === null) {
        throw new CoreError(422, 'Top-level placement cannot be an edge')
      }
      if (edgeIdAttr !== undefined && !edgeIdAttr.trim()) {
        throw new CoreError(422, 'Invalid child edge ID')
      }
      const pairKey = `${parentNodeId}\0${nodeId}`
      const edgeId = edgeIdAttr || edgeByParentChild.get(pairKey) || newId()
      let edgeRank = attrs[EDGE_RANK_ATTR]
      if (edgeRank === undefined) {
        edgeRank = rank
      } else if (!edgeRank.trim()) {
        throw new CoreError(422, 'Invalid child edge rank')
      }
      const edge: PlanEdge = {
        id: edgeId,
        parentNodeId,
        childNodeId: nodeId,
        rank: edgeRank,
      }
      const existingEdge = edgesById.get(edgeId)
      if (existingEdge !== undefined) {
        if (!deepEqual(existingEdge, edge)) {
          throw new CoreError(422, `Conflicting edge metadata for ${edgeId}`)
        }
      } else {
        if (edgeByParentChild.has(pairKey)) {
          throw new CoreError(422, 'Duplicate parent and child edge')
        }
        const edgeRankKey = `${parentNodeId}\0${edgeRank}`
        if (edgeRankByParent.has(edgeRankKey)) {
          throw new CoreError(422, 'Duplicate child edge rank')
        }
        edgesById.set(edgeId, edge)
        edgeOrder.push(edge)
        edgeByParentChild.set(pairKey, edgeId)
        edgeRankByParent.set(edgeRankKey, edgeId)
      }
      childEdgeId = edgeId
    }

    placements.push({
      id: placementId,
      parentPlacementId,
      nodeId,
      childEdgeId,
      kind,
      rank,
      collapsed,
    })

    const children = element.children.filter((child) => localName(child.tag) === 'outline')
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push([children[index], placementId, nodeId, index])
    }
  }

  const plan: ImportPlan = {
    nodes: nodeOrder.map((id) => nodesById.get(id)!),
    edges: edgeOrder,
    placements,
    backlinks: hasBacklinks ? backlinksBySource : null,
  }
  validatePlan(plan, rootId)
  if (nodeConflicts.length > 0) {
    throw new CoreError(422, `Conflicting metadata for node ${nodeConflicts[0]}`)
  }
  if (backlinkConflicts.length > 0) {
    throw new CoreError(422, `Conflicting backlink metadata for node ${backlinkConflicts[0]}`)
  }
  return plan
}

// ---------------------------------------------------------------------------
// Markdown Parser
// ---------------------------------------------------------------------------

const MD_FENCE_RE = /^([ \t]*)```(.*)$/
const MD_DIVIDER_RE = /^([ \t]*)(?:---+|\*\*\*+|___+)\s*$/
const MD_HEADING_RE = /^([ \t]*)(#{1,6})\s+(.*)$/
const MD_TODO_RE = /^([ \t]*)[-*+]\s+\[([ xX])\]\s*(.*)$/
const MD_UL_RE = /^([ \t]*)[-*+]\s+(.*)$/
const MD_OL_RE = /^([ \t]*)\d+[.)]\s+(.*)$/
const MD_QUOTE_RE = /^([ \t]*)>\s?(.*)$/
const ALNUM_RE = /[\p{L}\p{N}]/u
const ESCAPABLE_MD_CHARS = '\\`*_{}[]()#+-.!~'

function indentWidth(prefix: string): number {
  let width = 0
  for (let i = 0; i < prefix.length; i += 1) {
    width += prefix[i] === '\t' ? 2 : 1
  }
  return width
}

function parseMarkdownInline(raw: string): RichText {
  const chars: string[] = []
  const marks: Mark[] = []
  let uLen = 0

  const emitPlain = (segment: string): [number, number] => {
    const start = uLen
    chars.push(segment)
    uLen += utf16Length(segment)
    return [start, uLen]
  }

  const parseSegment = (src: string): void => {
    let i = 0
    const n = src.length
    while (i < n) {
      const ch = src[i]
      // Escaped punctuation
      if (ch === '\\' && i + 1 < n && ESCAPABLE_MD_CHARS.includes(src[i + 1])) {
        emitPlain(src[i + 1])
        i += 2
        continue
      }
      // Inline code span (`...` or ``...``)
      if (ch === '`') {
        let ticks = 1
        while (i + ticks < n && src[i + ticks] === '`') ticks += 1
        const delim = '`'.repeat(ticks)
        const close = src.indexOf(delim, i + ticks)
        if (close !== -1) {
          let inner = src.slice(i + ticks, close)
          if (ticks > 1 && inner.length >= 2 && inner[0] === ' ' && inner[inner.length - 1] === ' ') {
            inner = inner.slice(1, -1)
          }
          if (inner) {
            const [s, e] = emitPlain(inner)
            marks.push({ kind: 'code', start: s, end: e })
          }
          i = close + ticks
          continue
        }
      }
      // Link [label](url)
      if (ch === '[') {
        const closeBracket = src.indexOf(']', i + 1)
        if (closeBracket !== -1 && closeBracket + 1 < n && src[closeBracket + 1] === '(') {
          const closeParen = src.indexOf(')', closeBracket + 2)
          if (closeParen !== -1) {
            const label = src.slice(i + 1, closeBracket)
            const href = src.slice(closeBracket + 2, closeParen).trim()
            let validHref: string | null = null
            try {
              validHref = validateHref(href)
            } catch {
              validHref = null
            }
            if (validHref !== null && label) {
              const start = uLen
              parseSegment(label)
              const end = uLen
              if (end > start) {
                marks.push({ kind: 'link', start, end, href: validHref })
              }
              i = closeParen + 1
              continue
            }
          }
        }
      }
      // Bold + italic ***...***
      if (src.startsWith('***', i)) {
        const close = src.indexOf('***', i + 3)
        if (close !== -1 && close > i + 3) {
          const start = uLen
          parseSegment(src.slice(i + 3, close))
          const end = uLen
          if (end > start) {
            marks.push({ kind: 'bold', start, end })
            marks.push({ kind: 'italic', start, end })
          }
          i = close + 3
          continue
        }
      }
      // Bold **...** or __...__
      if (src.startsWith('**', i) || src.startsWith('__', i)) {
        const delim = src.slice(i, i + 2)
        const close = src.indexOf(delim, i + 2)
        if (close !== -1 && close > i + 2) {
          const start = uLen
          parseSegment(src.slice(i + 2, close))
          const end = uLen
          if (end > start) {
            marks.push({ kind: 'bold', start, end })
          }
          i = close + 2
          continue
        }
      }
      // Strikethrough ~~...~~
      if (src.startsWith('~~', i)) {
        const close = src.indexOf('~~', i + 2)
        if (close !== -1 && close > i + 2) {
          const start = uLen
          parseSegment(src.slice(i + 2, close))
          const end = uLen
          if (end > start) {
            marks.push({ kind: 'strike', start, end })
          }
          i = close + 2
          continue
        }
      }
      // Italic *...* or word-bounded _..._
      if ((ch === '*' || ch === '_') && !src.startsWith(ch + ch, i)) {
        const prevAlnum = i > 0 && ALNUM_RE.test(src[i - 1])
        if (!(ch === '_' && prevAlnum)) {
          let searchFrom = i + 1
          let close = -1
          for (;;) {
            const pos = src.indexOf(ch, searchFrom)
            if (pos === -1) break
            if (pos > i + 1 && !/\s/.test(src[pos - 1])) {
              const nextAlnum = pos + 1 < n && ALNUM_RE.test(src[pos + 1])
              if (!(ch === '_' && nextAlnum)) {
                close = pos
                break
              }
            }
            searchFrom = pos + 1
          }
          if (close !== -1) {
            const start = uLen
            parseSegment(src.slice(i + 1, close))
            const end = uLen
            if (end > start) {
              marks.push({ kind: 'italic', start, end })
            }
            i = close + 1
            continue
          }
        }
      }
      emitPlain(ch)
      i += 1
    }
  }

  parseSegment(raw)
  return parseRichText({ text: chars.join(''), marks })
}

export function parseMarkdown(
  markdown: string,
  rootId = ROOT_PLACEMENT_ID,
  maxImportBytes = MAX_IMPORT_BYTES,
): ImportPlan {
  if (typeof markdown !== 'string') {
    throw new CoreError(422, 'Markdown is required')
  }
  assertPayloadSize(markdown, maxImportBytes)
  const cleaned = markdown.replace(ILLEGAL_XML_CHARS_GLOBAL_RE, '')
  const normalized = (cleaned.startsWith('\ufeff') ? cleaned.slice(1) : cleaned)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
  const rawLines = normalized.split('\n')

  const parsedItems: Array<[number, RichText, LayoutMode, string | null, string | null]> = []
  const timestamp = nowIso()
  let idx = 0
  const total = rawLines.length

  while (idx < total) {
    const line = rawLines[idx]
    const fence = MD_FENCE_RE.exec(line)
    if (fence) {
      const indentPrefix = fence[1]
      const fenceLang = fence[2].trim().split(/\s+/)[0]?.toLowerCase().slice(0, 32) || null
      const width = indentWidth(indentPrefix)
      const codeLines: string[] = []
      idx += 1
      while (idx < total) {
        const cur = rawLines[idx]
        const closeM = MD_FENCE_RE.exec(cur)
        if (closeM && closeM[2].trim() === '') {
          idx += 1
          break
        }
        if (indentPrefix && cur.startsWith(indentPrefix)) {
          codeLines.push(cur.slice(indentPrefix.length))
        } else {
          codeLines.push(cur)
        }
        idx += 1
      }
      parsedItems.push([width, { text: codeLines.join('\n'), marks: [] }, 'code', null, fenceLang])
      continue
    }

    if (!line.trim()) {
      idx += 1
      continue
    }

    const divider = MD_DIVIDER_RE.exec(line)
    if (divider) {
      parsedItems.push([indentWidth(divider[1]), { text: '', marks: [] }, 'divider', null, null])
      idx += 1
      continue
    }

    const heading = MD_HEADING_RE.exec(line)
    if (heading) {
      const level = Math.min(3, heading[2].length)
      const doc = parseMarkdownInline(heading[3].replace(/[ \t]+$/, ''))
      parsedItems.push([indentWidth(heading[1]), doc, `h${level}` as LayoutMode, null, null])
      idx += 1
      continue
    }

    const todo = MD_TODO_RE.exec(line)
    if (todo) {
      const done = todo[2].toLowerCase() === 'x'
      const doc = parseMarkdownInline(todo[3].replace(/[ \t]+$/, ''))
      parsedItems.push([indentWidth(todo[1]), doc, 'todo', done ? timestamp : null, null])
      idx += 1
      continue
    }

    const ul = MD_UL_RE.exec(line)
    if (ul) {
      const doc = parseMarkdownInline(ul[2].replace(/[ \t]+$/, ''))
      parsedItems.push([indentWidth(ul[1]), doc, 'list', null, null])
      idx += 1
      continue
    }

    const ol = MD_OL_RE.exec(line)
    if (ol) {
      const doc = parseMarkdownInline(ol[2].replace(/[ \t]+$/, ''))
      parsedItems.push([indentWidth(ol[1]), doc, 'numbered', null, null])
      idx += 1
      continue
    }

    const quote = MD_QUOTE_RE.exec(line)
    if (quote) {
      const doc = parseMarkdownInline(quote[2].replace(/[ \t]+$/, ''))
      parsedItems.push([indentWidth(quote[1]), doc, 'quote', null, null])
      idx += 1
      continue
    }

    let leadLen = 0
    while (leadLen < line.length && (line[leadLen] === ' ' || line[leadLen] === '\t')) {
      leadLen += 1
    }
    const width = indentWidth(line.slice(0, leadLen))
    const doc = parseMarkdownInline(line.slice(leadLen).replace(/[ \t]+$/, ''))
    parsedItems.push([width, doc, 'paragraph', null, null])
    idx += 1
  }

  if (parsedItems.length === 0) {
    return { nodes: [], edges: [], placements: [], backlinks: null }
  }

  let minimum = parsedItems[0][0]
  for (let i = 1; i < parsedItems.length; i += 1) {
    if (parsedItems[i][0] < minimum) minimum = parsedItems[i][0]
  }

  const stack: number[] = []
  const path: Array<[string, string]> = []
  const childCounts = new Map<string | null, number>()
  const nodes: PlanNode[] = []
  const edges: PlanEdge[] = []
  const placements: PlanPlacement[] = []

  for (const [rawWidth, doc, layoutMode, completedAt, codeLanguage] of parsedItems) {
    const width = rawWidth - minimum
    while (stack.length > 0 && width < stack[stack.length - 1]) {
      stack.pop()
    }
    let depth: number
    if (stack.length === 0) {
      stack.push(width)
      depth = 0
    } else if (width === stack[stack.length - 1]) {
      depth = stack.length - 1
    } else {
      stack.push(width)
      depth = stack.length - 1
    }

    let parentPlacementId: string | null = null
    let parentNodeId: string | null = null
    if (depth > 0) {
      ;[parentPlacementId, parentNodeId] = path[depth - 1]
    }

    const siblingIndex = childCounts.get(parentPlacementId) ?? 0
    childCounts.set(parentPlacementId, siblingIndex + 1)
    const rank = pad8(siblingIndex)

    const nodeId = newId()
    const placementId = newId()
    nodes.push({
      id: nodeId,
      text: doc,
      note: { text: '', marks: [] },
      completedAt,
      layoutMode,
      columnWidth: null,
      codeLanguage,
    })

    let childEdgeId: string | null = null
    let kind: 'edge' | 'mirror' = 'mirror'
    if (parentPlacementId !== null) {
      const edgeId = newId()
      childEdgeId = edgeId
      kind = 'edge'
      edges.push({
        id: edgeId,
        parentNodeId: parentNodeId!,
        childNodeId: nodeId,
        rank,
      })
    }

    placements.push({
      id: placementId,
      parentPlacementId,
      nodeId,
      childEdgeId,
      kind,
      rank,
      collapsed: false,
    })
    path.length = depth
    path.push([placementId, nodeId])
  }

  const plan: ImportPlan = { nodes, edges, placements, backlinks: null }
  validatePlan(plan, rootId)
  return plan
}

// ---------------------------------------------------------------------------
// Snapshot & DB Insert Helpers
// ---------------------------------------------------------------------------

async function loadSnapshotFromDb(db: SqliteDriver): Promise<Workspace> {
  const wsRow = await db.get<{ root_placement_id: string }>(
    'SELECT root_placement_id FROM workspace WHERE singleton = 1',
  )
  const root = (wsRow?.root_placement_id ?? ROOT_PLACEMENT_ID) as PlacementId

  const nodeRows = await db.all<{
    id: string
    text_json: string
    note_json: string
    completed_at: string | null
    layout_mode: LayoutMode
    column_width: number | null
    code_language: string | null
    created_at: string
    updated_at: string
  }>('SELECT * FROM nodes ORDER BY id')

  const nodes: Node[] = nodeRows.map((row) => ({
    id: row.id as NodeId,
    text: JSON.parse(row.text_json) as RichText,
    note: JSON.parse(row.note_json) as RichText,
    completedAt: row.completed_at,
    layoutMode: row.layout_mode,
    columnWidth: row.column_width,
    codeLanguage: row.code_language ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }))

  const placementRows = await db.all<{
    id: string
    parent_placement_id: string | null
    node_id: string | null
    child_edge_id: string | null
    kind: 'root' | 'edge' | 'mirror'
    rank: string
    is_collapsed: number
  }>('SELECT * FROM placements ORDER BY parent_placement_id, rank, id')

  const placements: Placement[] = placementRows.map((row) => ({
    id: row.id as PlacementId,
    parentPlacementId: row.parent_placement_id as PlacementId | null,
    nodeId: row.node_id as NodeId | null,
    childEdgeId: row.child_edge_id,
    kind: row.kind,
    rank: row.rank,
    collapsed: Boolean(row.is_collapsed),
  }))

  const edgeRows = await db.all<{
    id: string
    parent_node_id: string
    child_node_id: string
    rank: string
  }>('SELECT * FROM child_edges ORDER BY parent_node_id, rank, id')

  const edges: ChildEdge[] = edgeRows.map((row) => ({
    id: row.id,
    parentNodeId: row.parent_node_id as NodeId,
    childNodeId: row.child_node_id as NodeId,
    rank: row.rank,
  }))

  return {
    version: WORKSPACE_VERSION,
    rootPlacementId: root,
    nodes,
    placements,
    edges,
  }
}

async function loadBacklinksForExport(db: SqliteDriver): Promise<BacklinkEntry[]> {
  return db.all<BacklinkEntry>(
    'SELECT source_node_id, target_node_id, start_offset, end_offset, display_text ' +
      'FROM backlinks ORDER BY source_node_id, target_node_id, start_offset',
  )
}

async function bulkInsert(
  db: SqliteDriver,
  prefix: string,
  colCount: number,
  rows: SqlParam[][],
): Promise<void> {
  if (rows.length === 0) return
  const tuplePlaceholder = `(${Array(colCount).fill('?').join(',')})`
  for (let i = 0; i < rows.length; i += INSERT_CHUNK_SIZE) {
    const chunk = rows.slice(i, i + INSERT_CHUNK_SIZE)
    const valuesSql = chunk.map(() => tuplePlaceholder).join(',')
    const params: SqlParam[] = []
    for (const row of chunk) {
      for (const val of row) params.push(val)
    }
    await db.run(`${prefix} VALUES ${valuesSql}`, params)
  }
}

async function remapCollidingIds(
  db: SqliteDriver,
  plan: ImportPlan,
  rootId: string,
): Promise<ImportPlan> {
  const existingNodes = new Set(
    (await db.all<{ id: string }>('SELECT id FROM nodes')).map((r) => r.id),
  )
  const existingEdges = new Set(
    (await db.all<{ id: string }>('SELECT id FROM child_edges')).map((r) => r.id),
  )
  const existingPlacements = new Set(
    (await db.all<{ id: string }>('SELECT id FROM placements')).map((r) => r.id),
  )

  const nodeMap = new Map<string, string>()
  const usedNodes = new Set(existingNodes)
  for (const node of plan.nodes) {
    const oldId = node.id
    if (usedNodes.has(oldId)) {
      let fresh = newId()
      while (usedNodes.has(fresh)) fresh = newId()
      nodeMap.set(oldId, fresh)
      usedNodes.add(fresh)
    } else {
      nodeMap.set(oldId, oldId)
      usedNodes.add(oldId)
    }
  }

  const edgeMap = new Map<string, string>()
  const usedEdges = new Set(existingEdges)
  for (const edge of plan.edges) {
    const oldId = edge.id
    if (usedEdges.has(oldId)) {
      let fresh = newId()
      while (usedEdges.has(fresh)) fresh = newId()
      edgeMap.set(oldId, fresh)
      usedEdges.add(fresh)
    } else {
      edgeMap.set(oldId, oldId)
      usedEdges.add(oldId)
    }
  }

  const placementMap = new Map<string, string>()
  const usedPlacements = new Set(existingPlacements)
  usedPlacements.add(rootId)
  for (const placement of plan.placements) {
    const oldId = placement.id
    if (usedPlacements.has(oldId)) {
      let fresh = newId()
      while (usedPlacements.has(fresh)) fresh = newId()
      placementMap.set(oldId, fresh)
      usedPlacements.add(fresh)
    } else {
      placementMap.set(oldId, oldId)
      usedPlacements.add(oldId)
    }
  }

  const remapMarks = (doc: RichText): RichText => ({
    text: doc.text,
    marks: doc.marks.map((mark) => {
      if (mark.kind === 'reference') {
        const mapped = nodeMap.get(mark.target)
        if (mapped) {
          return { ...mark, target: mapped as NodeId }
        }
      }
      return { ...mark }
    }),
  })

  const newNodes: PlanNode[] = plan.nodes.map((node) => ({
    ...node,
    id: nodeMap.get(node.id)!,
    text: remapMarks(node.text),
    note: remapMarks(node.note),
  }))

  const newEdges: PlanEdge[] = plan.edges.map((edge) => ({
    ...edge,
    id: edgeMap.get(edge.id)!,
    parentNodeId: nodeMap.get(edge.parentNodeId)!,
    childNodeId: nodeMap.get(edge.childNodeId)!,
  }))

  const newPlacements: PlanPlacement[] = plan.placements.map((placement) => ({
    ...placement,
    id: placementMap.get(placement.id)!,
    parentPlacementId:
      placement.parentPlacementId !== null
        ? placementMap.get(placement.parentPlacementId)!
        : null,
    nodeId: nodeMap.get(placement.nodeId)!,
    childEdgeId:
      placement.childEdgeId !== null ? edgeMap.get(placement.childEdgeId)! : null,
  }))

  let newBacklinks: Record<string, PlanBacklink[]> | null = null
  if (plan.backlinks !== null) {
    newBacklinks = {}
    for (const [sourceId, entries] of Object.entries(plan.backlinks)) {
      const mappedSource = nodeMap.get(sourceId) ?? sourceId
      newBacklinks[mappedSource] = entries.map((entry) => ({
        ...entry,
        target_node_id: nodeMap.get(entry.target_node_id) ?? entry.target_node_id,
      }))
    }
  }

  return {
    nodes: newNodes,
    edges: newEdges,
    placements: newPlacements,
    backlinks: newBacklinks,
  }
}

export async function insertCleanPlanInDb(
  db: SqliteDriver,
  plan: ImportPlan,
  rootId = ROOT_PLACEMENT_ID,
  timestamp?: string,
): Promise<void> {
  const ts = timestamp ?? nowIso()

  await bulkInsert(
    db,
    'INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, column_width, code_language, created_at, updated_at)',
    9,
    plan.nodes.map((node) => [
      node.id,
      JSON.stringify(node.text),
      JSON.stringify(node.note),
      node.completedAt,
      node.layoutMode,
      node.columnWidth ?? null,
      node.codeLanguage ?? null,
      node.createdAt ?? ts,
      node.updatedAt ?? ts,
    ]),
  )

  await bulkInsert(
    db,
    'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at)',
    6,
    plan.edges.map((edge) => [
      edge.id,
      edge.parentNodeId,
      edge.childNodeId,
      edge.rank,
      ts,
      ts,
    ]),
  )

  await bulkInsert(
    db,
    'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed, created_at, updated_at)',
    9,
    plan.placements.map((placement) => [
      placement.id,
      placement.parentPlacementId !== null ? placement.parentPlacementId : rootId,
      placement.nodeId,
      placement.childEdgeId,
      placement.kind,
      placement.rank,
      placement.collapsed ? 1 : 0,
      ts,
      ts,
    ]),
  )

  await db.run('DELETE FROM backlinks')
  const explicitBacklinkRows: SqlParam[][] = []
  const rebuildNodeIds: string[] = []
  for (const node of plan.nodes) {
    const nodeId = node.id
    if (plan.backlinks !== null && Object.prototype.hasOwnProperty.call(plan.backlinks, nodeId)) {
      for (const entry of plan.backlinks[nodeId]) {
        explicitBacklinkRows.push([
          nodeId,
          entry.target_node_id,
          entry.start_offset,
          entry.end_offset,
          entry.display_text,
        ])
      }
    } else {
      const text = node.text.text
      const noteText = node.note.text
      if (
        text.includes('[[') ||
        noteText.includes('[[') ||
        node.text.marks.some((m) => m.kind === 'reference') ||
        node.note.marks.some((m) => m.kind === 'reference')
      ) {
        rebuildNodeIds.push(nodeId)
      }
    }
  }

  await bulkInsert(
    db,
    'INSERT INTO backlinks(source_node_id, target_node_id, start_offset, end_offset, display_text)',
    5,
    explicitBacklinkRows,
  )

  for (const nodeId of rebuildNodeIds) {
    await rebuildBacklinksForNode(db, nodeId)
  }
}

async function executeImport(
  db: SqliteDriver,
  plan: ImportPlan,
  commandName: string,
  opts: ImportOptions = {},
): Promise<Workspace> {
  const mode: ImportMode = opts.mode ?? 'clean'
  if (mode !== 'clean' && mode !== 'replace' && mode !== 'append') {
    throw new CoreError(422, 'Invalid import mode')
  }
  const parentPlacementId = opts.parentPlacementId ?? null
  if (
    parentPlacementId !== null &&
    (typeof parentPlacementId !== 'string' || !parentPlacementId.trim())
  ) {
    throw new CoreError(422, 'Invalid parentPlacementId')
  }
  const rootId = opts.rootId ?? ROOT_PLACEMENT_ID
  const resetHistory = opts.resetHistory ?? false
  const timestamp = nowIso()
  let orphanStorageNames: string[] = []

  const afterSnapshot = await db.transaction(async () => {
    let forwardDelta: unknown
    let inverseDelta: unknown
    let beforeCursor: { placementId: string | null; start: number; end: number }
    let afterCursor: { placementId: string | null; start: number; end: number }
    let resultSnapshot: Workspace

    if (mode === 'clean') {
      const hasContent =
        (await db.get('SELECT 1 FROM nodes LIMIT 1')) ||
        (await db.get('SELECT 1 FROM child_edges LIMIT 1')) ||
        (await db.get("SELECT 1 FROM placements WHERE kind <> 'root' LIMIT 1"))
      if (hasContent) {
        throw new CoreError(409, 'Import requires a clean workspace')
      }

      await insertCleanPlanInDb(db, plan, rootId, timestamp)

      resultSnapshot = await loadSnapshotFromDb(db)
      const snapshotPlacements = new Map(resultSnapshot.placements.map((p) => [p.id, p]))
      const orderedPlacements: Placement[] = []
      for (const p of plan.placements) {
        const hit = snapshotPlacements.get(p.id as PlacementId)
        if (hit) {
          orderedPlacements.push(hit)
          snapshotPlacements.delete(p.id as PlacementId)
        }
      }
      for (const leftover of snapshotPlacements.values()) {
        orderedPlacements.push(leftover)
      }
      const nonRootPlacements = orderedPlacements.filter((p) => p.kind !== 'root')
      const links = await db.all<BacklinkEntry>(
        'SELECT source_node_id, target_node_id, start_offset, end_offset, display_text FROM backlinks',
      )

      forwardDelta = {
        format: 'delta',
        nodes: { upsert: resultSnapshot.nodes, delete: [] },
        edges: { upsert: resultSnapshot.edges, delete: [] },
        placements: { upsert: nonRootPlacements, delete: [] },
        backlinks: { deleteSources: [], delete: [], insert: links },
        attachments: { upsert: [], delete: [] },
        starredItems: { upsert: [], delete: [] },
        tagColors: { upsert: [], delete: [] },
      }
      inverseDelta = {
        format: 'delta',
        nodes: { upsert: [], delete: resultSnapshot.nodes.map((n) => n.id) },
        edges: { upsert: [], delete: resultSnapshot.edges.map((e) => e.id) },
        placements: {
          upsert: [],
          delete: [...nonRootPlacements].reverse().map((p) => p.id),
        },
        backlinks: {
          deleteSources: resultSnapshot.nodes.map((n) => n.id),
          delete: [],
          insert: [],
        },
        attachments: { upsert: [], delete: [] },
        starredItems: { upsert: [], delete: [] },
        tagColors: { upsert: [], delete: [] },
      }
      const firstTopLevel =
        plan.placements.find((p) => p.parentPlacementId === null)?.id ?? rootId
      beforeCursor = { placementId: rootId, start: 0, end: 0 }
      afterCursor = { placementId: firstTopLevel, start: 0, end: 0 }
    } else if (mode === 'replace') {
      const captured = await captureDelta(db, async () => {
        await db.run('DELETE FROM backlinks')
        await db.run("DELETE FROM placements WHERE kind <> 'root'")
        await db.run('DELETE FROM child_edges')
        await db.run('DELETE FROM nodes')
        await insertCleanPlanInDb(db, plan, rootId, timestamp)
      })
      forwardDelta = captured.forward
      inverseDelta = captured.inverse
      resultSnapshot = await loadSnapshotFromDb(db)
      const firstTopLevel =
        plan.placements.find((p) => p.parentPlacementId === null)?.id ?? rootId
      beforeCursor = { placementId: rootId, start: 0, end: 0 }
      afterCursor = { placementId: firstTopLevel, start: 0, end: 0 }
    } else {
      // mode === 'append'
      const targetParentId = parentPlacementId ?? rootId
      const targetParent = await db.get<{
        id: string
        kind: string
        node_id: string | null
      }>('SELECT id, kind, node_id FROM placements WHERE id = ?', [targetParentId])
      if (!targetParent) {
        throw new CoreError(400, 'Unknown parent placement')
      }

      const remapped = await remapCollidingIds(db, plan, rootId)
      const topIndices: number[] = []
      for (let i = 0; i < remapped.placements.length; i += 1) {
        if (remapped.placements[i].parentPlacementId === null) {
          topIndices.push(i)
        }
      }
      const firstTopLevel =
        topIndices.length > 0 ? remapped.placements[topIndices[0]].id : targetParentId

      const captured = await captureDelta(db, async () => {
        if (remapped.nodes.length > 0) {
          await bulkInsert(
            db,
            'INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, column_width, code_language, created_at, updated_at)',
            9,
            remapped.nodes.map((node) => [
              node.id,
              JSON.stringify(node.text),
              JSON.stringify(node.note),
              node.completedAt,
              node.layoutMode,
              node.columnWidth ?? null,
              node.codeLanguage ?? null,
              node.createdAt ?? timestamp,
              node.updatedAt ?? timestamp,
            ]),
          )
        }

        const extraEdges: PlanEdge[] = []
        const placementsToInsert: PlanPlacement[] = remapped.placements.map((p) => ({ ...p }))

        if (targetParent.kind === 'root') {
          const existingRanks = new Set(
            (
              await db.all<{ rank: string }>(
                'SELECT rank FROM placements WHERE parent_placement_id = ?',
                [targetParentId],
              )
            ).map((r) => r.rank),
          )
          const newRanks = appendRanks(existingRanks, topIndices.length)
          for (let j = 0; j < topIndices.length; j += 1) {
            const idx = topIndices[j]
            placementsToInsert[idx].parentPlacementId = targetParentId
            placementsToInsert[idx].kind = 'mirror'
            placementsToInsert[idx].childEdgeId = null
            placementsToInsert[idx].rank = newRanks[j]
          }
        } else {
          const parentNodeId = targetParent.node_id
          if (!parentNodeId) {
            throw new CoreError(400, 'Invalid parent placement')
          }
          const existingRanks = new Set<string>(
            (
              await db.all<{ rank: string }>(
                'SELECT rank FROM child_edges WHERE parent_node_id = ?',
                [parentNodeId],
              )
            ).map((r) => r.rank),
          )
          const childPlacementRanks = await db.all<{ rank: string }>(
            'SELECT child.rank FROM placements child ' +
              'JOIN placements parent ON parent.id = child.parent_placement_id ' +
              'WHERE parent.node_id = ?',
            [parentNodeId],
          )
          for (const r of childPlacementRanks) existingRanks.add(r.rank)

          const newRanks = appendRanks(existingRanks, topIndices.length)
          const seenParentChild = new Set<string>()
          for (let j = 0; j < topIndices.length; j += 1) {
            const idx = topIndices[j]
            const rankVal = newRanks[j]
            const childNodeId = placementsToInsert[idx].nodeId
            if (seenParentChild.has(childNodeId)) {
              placementsToInsert[idx].parentPlacementId = targetParentId
              placementsToInsert[idx].kind = 'mirror'
              placementsToInsert[idx].childEdgeId = null
              placementsToInsert[idx].rank = rankVal
            } else {
              seenParentChild.add(childNodeId)
              const edgeId = newId()
              extraEdges.push({
                id: edgeId,
                parentNodeId,
                childNodeId,
                rank: rankVal,
              })
              placementsToInsert[idx].parentPlacementId = targetParentId
              placementsToInsert[idx].kind = 'edge'
              placementsToInsert[idx].childEdgeId = edgeId
              placementsToInsert[idx].rank = rankVal
            }
          }
        }

        const allEdges = [...remapped.edges, ...extraEdges]
        if (allEdges.length > 0) {
          await bulkInsert(
            db,
            'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at)',
            6,
            allEdges.map((edge) => [
              edge.id,
              edge.parentNodeId,
              edge.childNodeId,
              edge.rank,
              timestamp,
              timestamp,
            ]),
          )
        }

        if (placementsToInsert.length > 0) {
          await bulkInsert(
            db,
            'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed, created_at, updated_at)',
            9,
            placementsToInsert.map((placement) => [
              placement.id,
              placement.parentPlacementId,
              placement.nodeId,
              placement.childEdgeId,
              placement.kind,
              placement.rank,
              placement.collapsed ? 1 : 0,
              timestamp,
              timestamp,
            ]),
          )
        }

        if (targetParent.kind !== 'root' && targetParent.node_id) {
          const parentNodeId = targetParent.node_id
          const otherOccs = await db.all<{ id: string }>(
            'SELECT id FROM placements WHERE node_id = ? AND id <> ? ORDER BY id',
            [parentNodeId, targetParentId],
          )
          for (const occ of otherOccs) {
            await materializeChildrenInDb(db, parentNodeId, occ.id, timestamp)
          }
        }

        const explicitBacklinkRows: SqlParam[][] = []
        const rebuildNodeIds: string[] = []
        for (const node of remapped.nodes) {
          const nodeId = node.id
          if (
            remapped.backlinks !== null &&
            Object.prototype.hasOwnProperty.call(remapped.backlinks, nodeId)
          ) {
            for (const entry of remapped.backlinks[nodeId]) {
              explicitBacklinkRows.push([
                nodeId,
                entry.target_node_id,
                entry.start_offset,
                entry.end_offset,
                entry.display_text,
              ])
            }
          } else {
            const text = node.text.text
            const noteText = node.note.text
            if (
              text.includes('[[') ||
              noteText.includes('[[') ||
              node.text.marks.some((m) => m.kind === 'reference') ||
              node.note.marks.some((m) => m.kind === 'reference')
            ) {
              rebuildNodeIds.push(nodeId)
            }
          }
        }

        await bulkInsert(
          db,
          'INSERT OR REPLACE INTO backlinks(source_node_id, target_node_id, start_offset, end_offset, display_text)',
          5,
          explicitBacklinkRows,
        )

        for (const nodeId of rebuildNodeIds) {
          await rebuildBacklinksForNode(db, nodeId)
        }
      })

      forwardDelta = captured.forward
      inverseDelta = captured.inverse
      resultSnapshot = await loadSnapshotFromDb(db)
      beforeCursor = { placementId: targetParentId, start: 0, end: 0 }
      afterCursor = { placementId: firstTopLevel, start: 0, end: 0 }
    }

    if (resetHistory) {
      await db.run('DELETE FROM operation_typing')
      await db.run('DELETE FROM operations')
      await db.run('UPDATE history_state SET applied_sequence = 0 WHERE singleton = 1')
    } else {
      const stateRow = await db.get<{ applied_sequence: number }>(
        'SELECT applied_sequence FROM history_state WHERE singleton = 1',
      )
      const lastSequence = stateRow?.applied_sequence ?? 0
      await db.run('DELETE FROM operation_typing WHERE sequence > ?', [lastSequence])
      await db.run('DELETE FROM operations WHERE sequence > ?', [lastSequence])
      const insertResult = await db.run(
        'INSERT INTO operations(id, command_name, forward_ops_json, inverse_ops_json, before_cursor_json, after_cursor_json, created_at) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?)',
        [
          newId(),
          commandName,
          JSON.stringify(forwardDelta),
          JSON.stringify(inverseDelta),
          JSON.stringify(beforeCursor),
          JSON.stringify(afterCursor),
          timestamp,
        ],
      )
      let sequence: number
      if (insertResult.lastInsertRowid !== undefined) {
        sequence = Number(insertResult.lastInsertRowid)
      } else {
        const seqRow = await db.get<{ seq: number }>('SELECT last_insert_rowid() AS seq')
        sequence = seqRow?.seq ?? 0
      }
      await db.run('UPDATE history_state SET applied_sequence = ? WHERE singleton = 1', [sequence])
      orphanStorageNames = await pruneHistory(db, opts.maxHistory)
    }

    return resultSnapshot
  })

  if (orphanStorageNames.length > 0 && opts.blobStore) {
    await unlinkOrphanBlobs(opts.blobStore, orphanStorageNames)
  }

  return afterSnapshot
}

export async function importOpml(
  db: SqliteDriver,
  opmlText: string,
  opts: ImportOptions = {},
): Promise<Workspace> {
  if (typeof opmlText !== 'string') {
    throw new CoreError(422, 'OPML is required')
  }
  const rootId = opts.rootId ?? ROOT_PLACEMENT_ID
  const plan = parseOpml(opmlText, rootId, opts.maxImportBytes ?? MAX_IMPORT_BYTES)
  return executeImport(db, plan, 'importOpml', opts)
}

export async function importPlain(
  db: SqliteDriver,
  text: string,
  opts: ImportOptions = {},
): Promise<Workspace> {
  if (typeof text !== 'string') {
    throw new CoreError(422, 'Plain text is required')
  }
  const rootId = opts.rootId ?? ROOT_PLACEMENT_ID
  const plan = parsePlain(text, rootId, opts.maxImportBytes ?? MAX_IMPORT_BYTES)
  return executeImport(db, plan, 'importPlain', opts)
}

export const importPlainText = importPlain

export async function importMarkdown(
  db: SqliteDriver,
  markdown: string,
  opts: ImportOptions = {},
): Promise<Workspace> {
  if (typeof markdown !== 'string') {
    throw new CoreError(422, 'Markdown is required')
  }
  const rootId = opts.rootId ?? ROOT_PLACEMENT_ID
  const plan = parseMarkdown(markdown, rootId, opts.maxImportBytes ?? MAX_IMPORT_BYTES)
  return executeImport(db, plan, 'importMarkdown', opts)
}

// ---------------------------------------------------------------------------
// Export Helpers (OPML 2.0, Markdown, HTML, Plain Text)
// ---------------------------------------------------------------------------

function buildChildrenMap(data: Workspace): {
  children: Map<string, Placement[]>
  nodes: Map<string, Node>
} {
  const nodes = new Map<string, Node>()
  for (const node of data.nodes) {
    nodes.set(node.id, node)
  }
  const children = new Map<string, Placement[]>()
  for (const placement of data.placements) {
    if (placement.parentPlacementId === null) continue
    let list = children.get(placement.parentPlacementId)
    if (!list) {
      list = []
      children.set(placement.parentPlacementId, list)
    }
    list.push(placement)
  }
  for (const siblings of children.values()) {
    siblings.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank < b.rank ? -1 : 1
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
  }
  return { children, nodes }
}

function resolveExportRoots(
  data: Workspace,
  children: Map<string, Placement[]>,
  opts: ExportOptions = {},
): { roots: Placement[]; isScoped: boolean } {
  const rootId = data.rootPlacementId
  const placementsById = new Map<string, Placement>()
  for (const p of data.placements) {
    placementsById.set(p.id, p)
  }

  const placementIds = opts.placementIds ?? null
  if (placementIds !== null) {
    if (!Array.isArray(placementIds) || placementIds.length === 0) {
      throw new CoreError(400, 'placementIds must be a non-empty list')
    }
    const wanted = new Set<string>()
    for (const pid of placementIds) {
      if (typeof pid !== 'string' || !pid || !placementsById.has(pid)) {
        throw new CoreError(400, 'Unknown placement')
      }
      const p = placementsById.get(pid)!
      if (pid === rootId || p.kind === 'root') {
        throw new CoreError(400, 'Cannot export root placement in placementIds')
      }
      wanted.add(pid)
    }
    // Drop any placement whose ancestor is already selected, and order in outline preorder.
    const filtered = new Set<string>()
    for (const pid of wanted) {
      let ancestor = placementsById.get(pid)?.parentPlacementId ?? null
      let hasSelectedAncestor = false
      const seenAnc = new Set<string>()
      while (ancestor && !seenAnc.has(ancestor)) {
        seenAnc.add(ancestor)
        if (wanted.has(ancestor)) {
          hasSelectedAncestor = true
          break
        }
        ancestor = placementsById.get(ancestor)?.parentPlacementId ?? null
      }
      if (!hasSelectedAncestor) filtered.add(pid)
    }
    const ordered: Placement[] = []
    const seenWalk = new Set<string>()
    const stack = [...(children.get(rootId) ?? [])].reverse()
    while (stack.length > 0) {
      const item = stack.pop()!
      if (seenWalk.has(item.id)) continue
      seenWalk.add(item.id)
      if (filtered.has(item.id)) {
        ordered.push(item)
        continue
      }
      const kids = children.get(item.id) ?? []
      for (let i = kids.length - 1; i >= 0; i -= 1) {
        stack.push(kids[i])
      }
    }
    return { roots: ordered, isScoped: true }
  }

  const singlePlacementId = opts.placementId ?? opts.rootPlacementId ?? null
  if (singlePlacementId !== null && singlePlacementId !== rootId) {
    if (typeof singlePlacementId !== 'string' || !placementsById.has(singlePlacementId)) {
      throw new CoreError(400, 'Unknown placement')
    }
    return { roots: [placementsById.get(singlePlacementId)!], isScoped: true }
  }

  return { roots: [...(children.get(rootId) ?? [])], isScoped: false }
}

export function formatPlainText(data: Workspace, opts: ExportOptions = {}): string {
  const { children, nodes } = buildChildrenMap(data)
  const { roots } = resolveExportRoots(data, children, opts)
  const lines: string[] = []
  const seen = new Set<string>()
  const stack: Array<[Placement, number]> = []
  for (let i = roots.length - 1; i >= 0; i -= 1) {
    stack.push([roots[i], 0])
  }

  while (stack.length > 0) {
    const [placement, depth] = stack.pop()!
    if (seen.has(placement.id)) continue
    seen.add(placement.id)
    const node = placement.nodeId ? nodes.get(placement.nodeId) : undefined
    if (!node) continue
    const rawText = node.text.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const indent = '  '.repeat(depth)
    if (node.layoutMode === 'code' && rawText.includes('\n')) {
      lines.push(indent + '```')
      for (const codeLine of rawText.split('\n')) {
        lines.push(indent + codeLine)
      }
      lines.push(indent + '```')
    } else {
      lines.push(indent + rawText.replace(/\n/g, ' '))
    }
    const kids = children.get(placement.id) ?? []
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      stack.push([kids[i], depth + 1])
    }
  }
  return lines.length > 0 ? lines.join('\n') + '\n' : ''
}

export function formatOpml(
  data: Workspace,
  backlinks: readonly BacklinkEntry[] = [],
  opts: ExportOptions = {},
): string {
  const { children, nodes } = buildChildrenMap(data)
  const { roots, isScoped } = resolveExportRoots(data, children, opts)
  const edges = new Map<string, ChildEdge>()
  for (const edge of data.edges) {
    edges.set(edge.id, edge)
  }

  let exportedNodeIds: Set<string> | null = null
  if (isScoped) {
    exportedNodeIds = new Set<string>()
    const walk = [...roots]
    const seenSub = new Set<string>()
    while (walk.length > 0) {
      const item = walk.pop()!
      if (seenSub.has(item.id)) continue
      seenSub.add(item.id)
      if (item.nodeId) exportedNodeIds.add(item.nodeId)
      for (const child of children.get(item.id) ?? []) {
        walk.push(child)
      }
    }
  }

  const linksBySource = new Map<string, PlanBacklink[]>()
  for (const row of backlinks) {
    if (
      exportedNodeIds !== null &&
      (!exportedNodeIds.has(row.source_node_id) || !exportedNodeIds.has(row.target_node_id))
    ) {
      continue
    }
    let list = linksBySource.get(row.source_node_id)
    if (!list) {
      list = []
      linksBySource.set(row.source_node_id, list)
    }
    list.push({
      target_node_id: row.target_node_id,
      start_offset: row.start_offset,
      end_offset: row.end_offset,
      display_text: row.display_text,
    })
  }

  const rootId = data.rootPlacementId
  const scopedRootIds = isScoped ? new Set(roots.map((p) => p.id)) : new Set<string>()
  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '<head><title>OneList</title></head>',
    '<body>',
  ]

  const seen = new Set<string>()
  const events: Array<['enter', Placement] | ['exit', null]> = []
  for (let i = roots.length - 1; i >= 0; i -= 1) {
    events.push(['enter', roots[i]])
  }

  while (events.length > 0) {
    const [event, placement] = events.pop()!
    if (event === 'exit') {
      parts.push('</outline>')
      continue
    }
    if (seen.has(placement.id)) continue
    seen.add(placement.id)
    const node = placement.nodeId ? nodes.get(placement.nodeId) : undefined
    if (!node) continue

    let attrs =
      xmlAttr('text', node.text.text) +
      xmlAttr(NODE_ATTR, node.id) +
      xmlAttr(PLACEMENT_ATTR, placement.id) +
      xmlAttr(RANK_ATTR, placement.rank)

    const isTopLevel =
      placement.parentPlacementId === rootId || scopedRootIds.has(placement.id)
    const edgeId = placement.childEdgeId
    if (!isTopLevel) {
      if (edgeId) {
        attrs += xmlAttr(EDGE_ATTR, edgeId)
        const edge = edges.get(edgeId)
        if (edge && edge.rank !== placement.rank) {
          attrs += xmlAttr(EDGE_RANK_ATTR, edge.rank)
        }
      } else {
        attrs += xmlAttr(KIND_ATTR, 'mirror')
      }
    }
    if (placement.collapsed) {
      attrs += xmlAttr(COLLAPSED_ATTR, 'true')
    }
    if (node.completedAt !== null && node.completedAt !== undefined) {
      attrs += xmlAttr(COMPLETED_ATTR, node.completedAt)
    }
    if (node.createdAt) {
      attrs += xmlAttr(CREATED_ATTR, node.createdAt)
    }
    if (node.updatedAt) {
      attrs += xmlAttr(UPDATED_ATTR, node.updatedAt)
    }
    if (node.layoutMode && node.layoutMode !== 'list') {
      attrs += xmlAttr(LAYOUT_ATTR, node.layoutMode)
    }
    if (node.columnWidth !== null && node.columnWidth !== undefined) {
      attrs += xmlAttr(COLUMN_WIDTH_ATTR, String(node.columnWidth))
    }
    if (node.codeLanguage) {
      attrs += xmlAttr(CODE_LANGUAGE_ATTR, node.codeLanguage)
    }
    const marks = node.text.marks ?? []
    if (marks.length > 0) {
      attrs += xmlAttr(TEXT_MARKS_ATTR, JSON.stringify(marks))
    }
    const note = node.note ?? { text: '', marks: [] }
    if (note.text) {
      attrs += xmlAttr(NOTE_ATTR, note.text)
    }
    const noteMarks = note.marks ?? []
    if (noteMarks.length > 0) {
      attrs += xmlAttr(NOTE_MARKS_ATTR, JSON.stringify(noteMarks))
    }
    const sourceBacklinks = linksBySource.get(node.id)
    if (sourceBacklinks && sourceBacklinks.length > 0) {
      attrs += xmlAttr(BACKLINKS_ATTR, JSON.stringify(sourceBacklinks))
    }

    const kids = children.get(placement.id) ?? []
    if (kids.length > 0) {
      parts.push(`<outline${attrs}>`)
      events.push(['exit', null])
      for (let i = kids.length - 1; i >= 0; i -= 1) {
        events.push(['enter', kids[i]])
      }
    } else {
      parts.push(`<outline${attrs}/>`)
    }
  }

  parts.push('</body>', '</opml>')
  return parts.join('')
}

const MD_MARK_PRIORITY: Readonly<Record<string, number>> = {
  link: 0,
  bold: 1,
  italic: 2,
  strike: 3,
  code: 4,
}

const HTML_MARK_PRIORITY: Readonly<Record<string, number>> = {
  link: 0,
  highlight: 1,
  color: 2,
  bold: 3,
  italic: 4,
  underline: 5,
  strike: 6,
  code: 7,
  date: 8,
}

function isValidBoundary(text: string, offset: number): boolean {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return false
  if (offset > 0 && offset < text.length) {
    const prev = text.charCodeAt(offset - 1)
    const curr = text.charCodeAt(offset)
    if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
      return false
    }
  }
  return true
}

function convertMarksToSpans(
  text: string,
  marks: readonly Mark[],
  allowedKinds: Readonly<Record<string, number>>,
): Array<[number, number, Mark]> {
  const spans: Array<[number, number, Mark]> = []
  for (const mark of marks) {
    if (!(mark.kind in allowedKinds)) continue
    if (!isValidBoundary(text, mark.start) || !isValidBoundary(text, mark.end)) continue
    if (mark.start < mark.end) {
      spans.push([mark.start, mark.end, mark])
    }
  }
  return spans
}

function renderMarkdownInline(doc: RichText | null | undefined): string {
  const text = doc?.text ?? ''
  if (!text) return ''
  const spans = convertMarksToSpans(text, doc?.marks ?? [], MD_MARK_PRIORITY)
  if (spans.length === 0) return text

  const boundarySet = new Set<number>([0, text.length])
  for (const [s, e] of spans) {
    boundarySet.add(s)
    boundarySet.add(e)
  }
  const boundaries = [...boundarySet].sort((a, b) => a - b)
  const active: Array<[number, number, Mark]> = []
  const out: string[] = []

  const openToken = (mark: Mark, s: number, e: number): string => {
    switch (mark.kind) {
      case 'bold':
        return '**'
      case 'italic':
        return '*'
      case 'strike':
        return '~~'
      case 'code':
        return text.slice(s, e).includes('`') ? '`` ' : '`'
      case 'link':
        return '['
      default:
        return ''
    }
  }

  const closeToken = (mark: Mark, s: number, e: number): string => {
    switch (mark.kind) {
      case 'bold':
        return '**'
      case 'italic':
        return '*'
      case 'strike':
        return '~~'
      case 'code':
        return text.slice(s, e).includes('`') ? ' ``' : '`'
      case 'link':
        return `](${mark.href ?? ''})`
      default:
        return ''
    }
  }

  for (let idx = 0; idx < boundaries.length - 1; idx += 1) {
    const pos = boundaries[idx]
    const nxt = boundaries[idx + 1]
    const deepest = active.findIndex(([, e]) => e === pos)
    if (deepest !== -1) {
      const reopen: Array<[number, number, Mark]> = []
      while (active.length > deepest) {
        const item = active.pop()!
        out.push(closeToken(item[2], item[0], item[1]))
        if (item[1] !== pos) reopen.push(item)
      }
      for (let i = reopen.length - 1; i >= 0; i -= 1) {
        const item = reopen[i]
        active.push(item)
        out.push(openToken(item[2], item[0], item[1]))
      }
    }

    const inCode = active.some(([, , m]) => m.kind === 'code')
    const starting = spans.filter(
      (item) => item[0] === pos && (!inCode || item[2].kind === 'code'),
    )
    starting.sort((a, b) => {
      const lenDiff = b[1] - b[0] - (a[1] - a[0])
      if (lenDiff !== 0) return lenDiff
      return MD_MARK_PRIORITY[a[2].kind] - MD_MARK_PRIORITY[b[2].kind]
    })
    for (const item of starting) {
      if (active.some(([, , m]) => m.kind === 'code')) continue
      active.push(item)
      out.push(openToken(item[2], item[0], item[1]))
    }

    out.push(text.slice(pos, nxt))
  }

  while (active.length > 0) {
    const item = active.pop()!
    out.push(closeToken(item[2], item[0], item[1]))
  }
  return out.join('')
}

export function formatMarkdown(data: Workspace, opts: ExportOptions = {}): string {
  const { children, nodes } = buildChildrenMap(data)
  const { roots } = resolveExportRoots(data, children, opts)
  const lines: string[] = []
  const seen = new Set<string>()

  const emitSiblings = (siblings: Placement[], depth: number): void => {
    let numberedIndex = 0
    for (const placement of siblings) {
      if (seen.has(placement.id)) continue
      seen.add(placement.id)
      const node = placement.nodeId ? nodes.get(placement.nodeId) : undefined
      if (!node) continue
      const mode = node.layoutMode ?? 'list'
      if (mode === 'numbered') {
        numberedIndex += 1
      } else {
        numberedIndex = 0
      }

      const indent = '  '.repeat(depth)
      const rawText = node.text.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      if (mode === 'code') {
        const lang = node.codeLanguage && node.codeLanguage !== 'auto' && node.codeLanguage !== 'plaintext' ? node.codeLanguage : ''
        lines.push(`${indent}\`\`\`${lang}`)
        for (const codeLine of rawText.split('\n')) {
          lines.push(`${indent}${codeLine}`)
        }
        lines.push(`${indent}\`\`\``)
      } else if (mode === 'divider') {
        lines.push(`${indent}---`)
      } else {
        const rendered = renderMarkdownInline(node.text)
          .replace(/\r\n/g, '\n')
          .replace(/\r/g, '\n')
          .replace(/\n/g, ' ')
        if (mode === 'h1') {
          lines.push(`${indent}# ${rendered}`.trimEnd())
        } else if (mode === 'h2') {
          lines.push(`${indent}## ${rendered}`.trimEnd())
        } else if (mode === 'h3') {
          lines.push(`${indent}### ${rendered}`.trimEnd())
        } else if (mode === 'todo') {
          const checked = node.completedAt !== null ? 'x' : ' '
          lines.push(`${indent}- [${checked}] ${rendered}`.trimEnd())
        } else if (mode === 'numbered') {
          lines.push(`${indent}${numberedIndex}. ${rendered}`.trimEnd())
        } else if (mode === 'quote') {
          lines.push(`${indent}> ${rendered}`.trimEnd())
        } else if (mode === 'paragraph') {
          lines.push(`${indent}${rendered}`.trimEnd())
        } else {
          lines.push(`${indent}- ${rendered}`.trimEnd())
        }
      }

      const note = node.note ?? { text: '', marks: [] }
      if (note.text) {
        const renderedNote = renderMarkdownInline(note)
          .replace(/\r\n/g, '\n')
          .replace(/\r/g, '\n')
        for (const noteLine of renderedNote.split('\n')) {
          lines.push(`${indent}  ${noteLine}`.trimEnd())
        }
      }

      const kids = children.get(placement.id) ?? []
      if (kids.length > 0) {
        emitSiblings(kids, depth + 1)
      }
    }
  }

  emitSiblings(roots, 0)
  return lines.length > 0 ? lines.join('\n') + '\n' : ''
}

function renderHtmlInline(doc: RichText | null | undefined): string {
  const text = doc?.text ?? ''
  if (!text) return ''
  const spans = convertMarksToSpans(text, doc?.marks ?? [], HTML_MARK_PRIORITY)
  if (spans.length === 0) return escapeHtml(text, false)

  const boundarySet = new Set<number>([0, text.length])
  for (const [s, e] of spans) {
    boundarySet.add(s)
    boundarySet.add(e)
  }
  const boundaries = [...boundarySet].sort((a, b) => a - b)
  const active: Array<[number, number, Mark]> = []
  const out: string[] = []

  const openTag = (mark: Mark): string => {
    switch (mark.kind) {
      case 'bold':
        return '<strong>'
      case 'italic':
        return '<em>'
      case 'underline':
        return '<u>'
      case 'strike':
        return '<s>'
      case 'code':
        return '<code>'
      case 'link':
        return `<a href="${escapeHtml(mark.href ?? '', true)}">`
      case 'color':
        return `<span data-color="${escapeHtml(mark.color ?? '', true)}">`
      case 'highlight':
        return `<mark data-highlight="${escapeHtml(mark.color ?? '', true)}">`
      case 'date':
        return `<time datetime="${escapeHtml(mark.date ?? '', true)}">`
      default:
        return ''
    }
  }

  const closeTag = (mark: Mark): string => {
    switch (mark.kind) {
      case 'bold':
        return '</strong>'
      case 'italic':
        return '</em>'
      case 'underline':
        return '</u>'
      case 'strike':
        return '</s>'
      case 'code':
        return '</code>'
      case 'link':
        return '</a>'
      case 'color':
        return '</span>'
      case 'highlight':
        return '</mark>'
      case 'date':
        return '</time>'
      default:
        return ''
    }
  }

  for (let idx = 0; idx < boundaries.length - 1; idx += 1) {
    const pos = boundaries[idx]
    const nxt = boundaries[idx + 1]
    const deepest = active.findIndex(([, e]) => e === pos)
    if (deepest !== -1) {
      const reopen: Array<[number, number, Mark]> = []
      while (active.length > deepest) {
        const item = active.pop()!
        out.push(closeTag(item[2]))
        if (item[1] !== pos) reopen.push(item)
      }
      for (let i = reopen.length - 1; i >= 0; i -= 1) {
        const item = reopen[i]
        active.push(item)
        out.push(openTag(item[2]))
      }
    }

    const starting = spans.filter((item) => item[0] === pos)
    starting.sort((a, b) => {
      const lenDiff = b[1] - b[0] - (a[1] - a[0])
      if (lenDiff !== 0) return lenDiff
      return HTML_MARK_PRIORITY[a[2].kind] - HTML_MARK_PRIORITY[b[2].kind]
    })
    for (const item of starting) {
      active.push(item)
      out.push(openTag(item[2]))
    }

    out.push(escapeHtml(text.slice(pos, nxt), false))
  }

  while (active.length > 0) {
    const item = active.pop()!
    out.push(closeTag(item[2]))
  }
  return out.join('')
}

export function formatHtml(data: Workspace, opts: ExportOptions = {}): string {
  const { children, nodes } = buildChildrenMap(data)
  const { roots } = resolveExportRoots(data, children, opts)
  const seen = new Set<string>()

  const renderNote = (node: Node): string => {
    const note = node.note ?? { text: '', marks: [] }
    if (!note.text) return ''
    const rendered = renderHtmlInline(note)
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\n/g, '<br />')
    return `<div class="note">${rendered}</div>`
  }

  const listGroup = (mode: LayoutMode): 'ol' | 'todo' | 'ul' | null => {
    if (mode === 'numbered') return 'ol'
    if (mode === 'todo') return 'todo'
    if (mode === 'list' || mode === 'board') return 'ul'
    return null
  }

  const renderSiblings = (siblings: Placement[]): string => {
    const parts: string[] = []
    let currentGroup: 'ol' | 'todo' | 'ul' | null = null

    const closeGroup = (): void => {
      if (currentGroup === 'ol') parts.push('</ol>')
      else if (currentGroup === 'ul' || currentGroup === 'todo') parts.push('</ul>')
      currentGroup = null
    }

    for (const placement of siblings) {
      if (seen.has(placement.id)) continue
      seen.add(placement.id)
      const node = placement.nodeId ? nodes.get(placement.nodeId) : undefined
      if (!node) continue
      const mode = node.layoutMode ?? 'list'
      const group = listGroup(mode)
      if (group !== currentGroup) {
        closeGroup()
        if (group === 'ol') parts.push('<ol>')
        else if (group === 'todo') parts.push('<ul class="todo-list">')
        else if (group === 'ul') parts.push('<ul>')
        currentGroup = group
      }

      const noteHtml = renderNote(node)
      const kids = children.get(placement.id) ?? []
      const kidsHtml = kids.length > 0 ? renderSiblings(kids) : ''

      if (group !== null) {
        const inline = renderHtmlInline(node.text)
        if (mode === 'todo') {
          const completed = node.completedAt !== null
          const checked = completed ? ' checked' : ''
          const state = completed ? 'true' : 'false'
          parts.push(
            `<li data-completed="${state}"><input type="checkbox" disabled${checked} /> ${inline}${noteHtml}${kidsHtml}</li>`,
          )
        } else {
          parts.push(`<li>${inline}${noteHtml}${kidsHtml}</li>`)
        }
      } else if (mode === 'h1' || mode === 'h2' || mode === 'h3') {
        const inline = renderHtmlInline(node.text)
        parts.push(`<${mode}>${inline}</${mode}>${noteHtml}${kidsHtml}`)
      } else if (mode === 'quote') {
        const inline = renderHtmlInline(node.text)
        parts.push(`<blockquote>${inline}${noteHtml}${kidsHtml}</blockquote>`)
      } else if (mode === 'divider') {
        parts.push(`<hr />${noteHtml}${kidsHtml}`)
      } else if (mode === 'code') {
        const escapedCode = escapeHtml(node.text.text, false)
        const langAttr = node.codeLanguage && node.codeLanguage !== 'auto' && node.codeLanguage !== 'plaintext'
          ? ` class="language-${escapeHtml(node.codeLanguage, true)}"`
          : ''
        parts.push(`<pre><code${langAttr}>${escapedCode}</code></pre>${noteHtml}${kidsHtml}`)
      } else {
        const inline = renderHtmlInline(node.text)
        parts.push(`<p>${inline}</p>${noteHtml}${kidsHtml}`)
      }
    }

    closeGroup()
    return parts.join('')
  }

  const body = renderSiblings(roots)
  return (
    '<!DOCTYPE html><html><head><meta charset="UTF-8">' +
    '<title>OneList</title></head><body>' +
    body +
    '</body></html>'
  )
}

export async function exportOpml(db: SqliteDriver, opts: ExportOptions = {}): Promise<string> {
  const data = await loadSnapshotFromDb(db)
  const links = await loadBacklinksForExport(db)
  return formatOpml(data, links, opts)
}

export async function exportMarkdown(db: SqliteDriver, opts: ExportOptions = {}): Promise<string> {
  const data = await loadSnapshotFromDb(db)
  return formatMarkdown(data, opts)
}

export async function exportHtml(db: SqliteDriver, opts: ExportOptions = {}): Promise<string> {
  const data = await loadSnapshotFromDb(db)
  return formatHtml(data, opts)
}

export const exportFormattedHtml = exportHtml

export async function exportPlainText(db: SqliteDriver, opts: ExportOptions = {}): Promise<string> {
  const data = await loadSnapshotFromDb(db)
  return formatPlainText(data, opts)
}

export const exportPlain = exportPlainText

const EXPORT_EXT: Readonly<Record<ExportFormat, string>> = {
  opml: 'opml',
  markdown: 'md',
  plain: 'txt',
  html: 'html',
}

export async function exportWorkspace(
  db: SqliteDriver,
  format: string,
  opts: ExportOptions = {},
): Promise<ExportResult> {
  if (format !== 'opml' && format !== 'markdown' && format !== 'plain' && format !== 'html') {
    throw new CoreError(400, 'Invalid export format')
  }
  const placementId = opts.placementId ?? opts.rootPlacementId ?? null
  if (placementId !== null && (typeof placementId !== 'string' || !placementId.trim())) {
    throw new CoreError(400, 'Invalid placementId')
  }
  const placementIds = opts.placementIds ?? null
  if (placementIds !== null) {
    if (
      !Array.isArray(placementIds) ||
      placementIds.length === 0 ||
      !placementIds.every((pid) => typeof pid === 'string' && pid.trim().length > 0)
    ) {
      throw new CoreError(400, 'Invalid placementIds')
    }
  }

  const data = await loadSnapshotFromDb(db)
  let content: string
  if (format === 'opml') {
    const links = await loadBacklinksForExport(db)
    content = formatOpml(data, links, { placementId, placementIds })
  } else if (format === 'markdown') {
    content = formatMarkdown(data, { placementId, placementIds })
  } else if (format === 'plain') {
    content = formatPlainText(data, { placementId, placementIds })
  } else {
    content = formatHtml(data, { placementId, placementIds })
  }

  let base = 'onelist-export'
  if (placementId && placementId !== data.rootPlacementId && !placementIds) {
    const pRow = data.placements.find((p) => p.id === placementId)
    const nRow = pRow?.nodeId ? data.nodes.find((n) => n.id === pRow.nodeId) : undefined
    if (nRow) {
      const slug = nRow.text.text
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .toLowerCase()
        .slice(0, 48)
      if (slug) base = slug
    }
  }

  return {
    format,
    content,
    filename: `${base}.${EXPORT_EXT[format]}`,
  }
}

// ---------------------------------------------------------------------------
// Pure-TS ZIP Archive Builder (Store method 0 + IEEE CRC32 + UTF-8 flag bit 11)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export function safeFilename(raw: string): string {
  let decoded = raw || ''
  try {
    decoded = decodeURIComponent(decoded)
  } catch {
    // Keep raw if percent-decoding fails
  }
  const slashNormalized = decoded.replace(/\\/g, '/')
  const base = slashNormalized.split('/').pop() ?? ''
  const cleaned = base
    .trim()
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
    .slice(0, 180)
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'attachment.bin'
  }
  return cleaned
}

function splitStemSuffix(filename: string): [string, string] {
  const dot = filename.lastIndexOf('.')
  if (dot <= 0) return [filename || 'attachment', '']
  return [filename.slice(0, dot) || 'attachment', filename.slice(dot)]
}

function dosDateTime(now: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, now.getUTCFullYear()))
  const month = now.getUTCMonth() + 1
  const day = now.getUTCDate()
  const hours = now.getUTCHours()
  const minutes = now.getUTCMinutes()
  const seconds = now.getUTCSeconds()
  const dosTime = (hours << 11) | (minutes << 5) | (seconds >> 1)
  const dosDate = ((year - 1980) << 9) | (month << 5) | day
  return { dosTime, dosDate }
}

export function buildAttachmentsZip(entries: ReadonlyArray<ZipEntry>): Uint8Array {
  const { dosTime, dosDate } = dosDateTime(new Date())
  const usedNames = new Set<string>()

  interface PreparedEntry {
    nameBytes: Uint8Array
    data: Uint8Array
    crc: number
    localOffset: number
  }

  const prepared: PreparedEntry[] = []
  let localSectionSize = 0
  let centralSectionSize = 0

  for (const entry of entries) {
    const safeName = safeFilename(entry.name)
    const [stem, suffix] = splitStemSuffix(safeName)
    let candidate = safeName
    let counter = 2
    while (usedNames.has(candidate.toLowerCase())) {
      candidate = `${stem} (${counter})${suffix}`
      counter += 1
    }
    usedNames.add(candidate.toLowerCase())

    const nameBytes = textEncoder.encode(candidate)
    const data = entry.data
    const crc = crc32(data)
    prepared.push({
      nameBytes,
      data,
      crc,
      localOffset: localSectionSize,
    })
    localSectionSize += 30 + nameBytes.length + data.length
    centralSectionSize += 46 + nameBytes.length
  }

  const totalSize = localSectionSize + centralSectionSize + 22
  const output = new Uint8Array(totalSize)
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength)

  const UTF8_FLAG = 0x0800
  const VERSION_NEEDED = 20
  const VERSION_MADE_BY = 20
  const METHOD_STORE = 0

  let offset = 0
  for (const item of prepared) {
    // Local file header
    view.setUint32(offset, 0x04034b50, true)
    view.setUint16(offset + 4, VERSION_NEEDED, true)
    view.setUint16(offset + 6, UTF8_FLAG, true)
    view.setUint16(offset + 8, METHOD_STORE, true)
    view.setUint16(offset + 10, dosTime, true)
    view.setUint16(offset + 12, dosDate, true)
    view.setUint32(offset + 14, item.crc, true)
    view.setUint32(offset + 18, item.data.length, true)
    view.setUint32(offset + 22, item.data.length, true)
    view.setUint16(offset + 26, item.nameBytes.length, true)
    view.setUint16(offset + 28, 0, true)
    offset += 30

    output.set(item.nameBytes, offset)
    offset += item.nameBytes.length

    output.set(item.data, offset)
    offset += item.data.length
  }

  const centralDirOffset = offset
  for (const item of prepared) {
    // Central directory file header
    view.setUint32(offset, 0x02014b50, true)
    view.setUint16(offset + 4, VERSION_MADE_BY, true)
    view.setUint16(offset + 6, VERSION_NEEDED, true)
    view.setUint16(offset + 8, UTF8_FLAG, true)
    view.setUint16(offset + 10, METHOD_STORE, true)
    view.setUint16(offset + 12, dosTime, true)
    view.setUint16(offset + 14, dosDate, true)
    view.setUint32(offset + 16, item.crc, true)
    view.setUint32(offset + 20, item.data.length, true)
    view.setUint32(offset + 24, item.data.length, true)
    view.setUint16(offset + 28, item.nameBytes.length, true)
    view.setUint16(offset + 30, 0, true) // extra len
    view.setUint16(offset + 32, 0, true) // comment len
    view.setUint16(offset + 34, 0, true) // disk number start
    view.setUint16(offset + 36, 0, true) // internal attrs
    view.setUint32(offset + 38, 0, true) // external attrs
    view.setUint32(offset + 42, item.localOffset, true)
    offset += 46

    output.set(item.nameBytes, offset)
    offset += item.nameBytes.length
  }

  // End of central directory record (22 bytes)
  view.setUint32(offset, 0x06054b50, true)
  view.setUint16(offset + 4, 0, true) // disk number
  view.setUint16(offset + 6, 0, true) // central dir start disk
  view.setUint16(offset + 8, prepared.length, true)
  view.setUint16(offset + 10, prepared.length, true)
  view.setUint32(offset + 12, centralSectionSize, true)
  view.setUint32(offset + 16, centralDirOffset, true)
  view.setUint16(offset + 20, 0, true) // comment length

  return output
}

export async function exportAttachmentsZip(
  db: SqliteDriver,
  blobStore: BlobStore,
): Promise<Uint8Array> {
  const rows = await db.all<{
    id: string
    filename: string
    storage_name: string
  }>('SELECT id, filename, storage_name FROM attachments ORDER BY created_at ASC, id ASC')

  const entries: ZipEntry[] = []
  for (const row of rows) {
    const data = await blobStore.get(row.storage_name)
    if (data === null) continue
    entries.push({ name: row.filename, data })
  }
  return buildAttachmentsZip(entries)
}

// ---------------------------------------------------------------------------
// Bootstrap seeding
// ---------------------------------------------------------------------------

interface BootstrapMeta {
  starredItems?: Array<{
    id: string
    kind: string
    placementId?: string | null
    query?: string
    label?: string
    rank?: number
    createdAt?: string
  }>
  tagColors?: Record<string, string>
  shortcuts?: Array<{
    id: string
    code: string
    targetType: string
    placementId?: string | null
    query?: string | null
    label?: string
    createdAt?: string
  }>
}

export async function seedBootstrapIfEmpty(
  db: SqliteDriver,
  opmlText: string,
  metaJsonText?: string | null,
): Promise<boolean> {
  const plan = parseOpml(opmlText, ROOT_PLACEMENT_ID)
  const meta: BootstrapMeta | null = metaJsonText
    ? (JSON.parse(metaJsonText) as BootstrapMeta)
    : null

  return db.transaction(async () => {
    const countRow = await db.get<{ count: number }>('SELECT COUNT(*) AS count FROM nodes')
    if ((countRow?.count ?? 0) > 0) {
      return false
    }
    const timestamp = nowIso()
    await insertCleanPlanInDb(db, plan, ROOT_PLACEMENT_ID, timestamp)

    if (meta) {
      const starredItems = meta.starredItems ?? []
      for (let idx = 0; idx < starredItems.length; idx += 1) {
        const item = starredItems[idx]
        await db.run(
          'INSERT OR IGNORE INTO starred_items(id, kind, placement_id, query, label, rank, created_at) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?)',
          [
            item.id,
            item.kind,
            item.placementId ?? null,
            item.query ?? '',
            item.label ?? '',
            item.rank ?? idx,
            item.createdAt || timestamp,
          ],
        )
      }

      const tagColors = meta.tagColors ?? {}
      for (const [tag, color] of Object.entries(tagColors)) {
        await db.run(
          'INSERT OR IGNORE INTO tag_colors(tag, color, updated_at) VALUES (?, ?, ?)',
          [tag, color, timestamp],
        )
      }

      const shortcuts = meta.shortcuts ?? []
      for (const sc of shortcuts) {
        await db.run(
          'INSERT OR IGNORE INTO shortcuts(id, code, target_type, placement_id, query, label, created_at) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?)',
          [
            sc.id,
            sc.code,
            sc.targetType,
            sc.placementId ?? null,
            sc.query ?? null,
            sc.label ?? '',
            sc.createdAt || timestamp,
          ],
        )
      }
    }

    await db.run('DELETE FROM operation_typing')
    await db.run('DELETE FROM operations')
    await db.run('UPDATE history_state SET applied_sequence = 0 WHERE singleton = 1')
    return true
  })
}
