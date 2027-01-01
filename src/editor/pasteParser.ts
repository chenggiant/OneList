import type { LayoutMode, Mark, RichText } from '../domain'
import { normalizeMarks, safeHref } from './richText.ts'

export type ParsedPasteItem = {
  text: RichText
  layoutMode: LayoutMode
  codeLanguage?: string
  completed?: boolean
  indent: number
}

function emptyDoc(): RichText {
  return { text: '', marks: [] }
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) backslashes++
  return backslashes % 2 === 1
}

function findMatchingDelim(
  raw: string,
  start: number,
  delim: string,
  opts?: { disallowAdjacent?: string; wordBoundaryEnd?: boolean },
): number {
  const dLen = delim.length
  for (let i = start; i <= raw.length - dLen; i++) {
    if (raw.slice(i, i + dLen) !== delim) continue
    if (isEscaped(raw, i)) continue
    if (opts?.disallowAdjacent) {
      if (i > start && raw[i - 1] === opts.disallowAdjacent) continue
      if (i + dLen < raw.length && raw[i + dLen] === opts.disallowAdjacent) continue
    }
    if (opts?.wordBoundaryEnd && i + dLen < raw.length && /[\p{L}\p{N}_]/u.test(raw[i + dLen])) {
      continue
    }
    return i
  }
  return -1
}

function parseMarkdownLinkAt(
  raw: string,
  index: number,
): { label: string; href: string | null; end: number } | null {
  if (raw[index] !== '[' || isEscaped(raw, index)) return null
  if (raw[index + 1] === '[') return null // leave [[internal]] untouched
  // Find matching ']' supporting nested formatting but not unescaped '['
  let closeBracket = -1
  for (let i = index + 1; i < raw.length; i++) {
    if (raw[i] === '\\') {
      i++
      continue
    }
    if (raw[i] === '\n') return null
    if (raw[i] === '[') return null
    if (raw[i] === ']') {
      closeBracket = i
      break
    }
  }
  if (closeBracket < 0 || raw[closeBracket + 1] !== '(') return null
  let depth = 0
  let closeParen = -1
  for (let i = closeBracket + 1; i < raw.length; i++) {
    const ch = raw[i]
    if (ch === '\n' || /\s/.test(ch)) return null
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) {
        closeParen = i
        break
      }
    }
  }
  if (closeParen < 0) return null
  const label = raw.slice(index + 1, closeBracket)
  if (!label) return null
  const rawUrl = raw.slice(closeBracket + 2, closeParen)
  return { label, href: safeHref(rawUrl), end: closeParen + 1 }
}

export function parseInlineMarkdown(raw: string): RichText {
  if (!raw) return emptyDoc()
  let out = ''
  const marks: Mark[] = []

  function walk(segment: string) {
    let i = 0
    while (i < segment.length) {
      const ch = segment[i]

      // Backslash escape for punctuation
      if (ch === '\\' && i + 1 < segment.length && /[\\*_~`[\]()#>-]/.test(segment[i + 1])) {
        out += segment[i + 1]
        i += 2
        continue
      }

      // Inline code: `code` (avoid triple backtick)
      if (ch === '`' && segment[i + 1] !== '`') {
        const close = findMatchingDelim(segment, i + 1, '`', { disallowAdjacent: '`' })
        if (close > i + 1) {
          const inner = segment.slice(i + 1, close)
          const start = out.length
          out += inner
          marks.push({ kind: 'code', start, end: out.length })
          i = close + 1
          continue
        }
      }

      // Markdown link: [label](url)
      if (ch === '[') {
        const link = parseMarkdownLinkAt(segment, i)
        if (link) {
          const start = out.length
          walk(link.label)
          const end = out.length
          if (link.href && end > start) {
            marks.push({ kind: 'link', start, end, href: link.href })
          }
          i = link.end
          continue
        }
      }

      // Bold + Italic: ***text*** or ___text___
      if (
        (segment.startsWith('***', i) && segment[i + 3] !== '*')
        || (segment.startsWith('___', i) && segment[i + 3] !== '_' && (i === 0 || !/[\p{L}\p{N}_]/u.test(segment[i - 1])))
      ) {
        const delim = segment.slice(i, i + 3)
        const close = findMatchingDelim(segment, i + 3, delim, {
          disallowAdjacent: delim[0],
          wordBoundaryEnd: delim[0] === '_',
        })
        if (close > i + 3) {
          const inner = segment.slice(i + 3, close)
          if (inner.trim().length > 0) {
            const start = out.length
            walk(inner)
            const end = out.length
            if (end > start) {
              marks.push({ kind: 'bold', start, end })
              marks.push({ kind: 'italic', start, end })
            }
            i = close + 3
            continue
          }
        }
      }

      // Bold: **text** or __text__
      if (
        (segment.startsWith('**', i) && segment[i + 2] !== '*')
        || (segment.startsWith('__', i) && segment[i + 2] !== '_' && (i === 0 || !/[\p{L}\p{N}_]/u.test(segment[i - 1])))
      ) {
        const delim = segment.slice(i, i + 2)
        const close = findMatchingDelim(segment, i + 2, delim, {
          disallowAdjacent: delim[0],
          wordBoundaryEnd: delim[0] === '_',
        })
        if (close > i + 2) {
          const inner = segment.slice(i + 2, close)
          if (inner.trim().length > 0) {
            const start = out.length
            walk(inner)
            const end = out.length
            if (end > start) marks.push({ kind: 'bold', start, end })
            i = close + 2
            continue
          }
        }
      }

      // Strikethrough: ~~text~~
      if (segment.startsWith('~~', i) && segment[i + 2] !== '~') {
        const close = findMatchingDelim(segment, i + 2, '~~', { disallowAdjacent: '~' })
        if (close > i + 2) {
          const inner = segment.slice(i + 2, close)
          if (inner.trim().length > 0) {
            const start = out.length
            walk(inner)
            const end = out.length
            if (end > start) marks.push({ kind: 'strike', start, end })
            i = close + 2
            continue
          }
        }
      }

      // Italic: *text* or _text_
      if (
        (ch === '*' && segment[i + 1] !== '*' && segment[i + 1] !== ' ')
        || (ch === '_' && segment[i + 1] !== '_' && segment[i + 1] !== ' ' && (i === 0 || !/[\p{L}\p{N}_]/u.test(segment[i - 1])))
      ) {
        const close = findMatchingDelim(segment, i + 1, ch, {
          disallowAdjacent: ch,
          wordBoundaryEnd: ch === '_',
        })
        if (close > i + 1) {
          const inner = segment.slice(i + 1, close)
          if (inner.trim().length > 0 && !inner.endsWith(' ')) {
            const start = out.length
            walk(inner)
            const end = out.length
            if (end > start) marks.push({ kind: 'italic', start, end })
            i = close + 1
            continue
          }
        }
      }

      out += ch
      i++
    }
  }

  walk(raw)
  return { text: out, marks: normalizeMarks(marks, out.length) }
}

function measureIndentSpaces(line: string): number {
  let spaces = 0
  for (const ch of line) {
    if (ch === '\t') spaces += 2
    else if (ch === ' ') spaces += 1
    else break
  }
  return spaces
}

function normalizeIndentLevels(rawItems: Array<Omit<ParsedPasteItem, 'indent'> & { spaces: number }>): ParsedPasteItem[] {
  const stack: number[] = []
  return rawItems.map((item) => {
    while (stack.length > 0 && item.spaces <= stack[stack.length - 1]) {
      stack.pop()
    }
    const indent = stack.length
    stack.push(item.spaces)
    return {
      text: item.text,
      layoutMode: item.layoutMode,
      ...(item.codeLanguage ? { codeLanguage: item.codeLanguage } : {}),
      ...(item.completed !== undefined ? { completed: item.completed } : {}),
      indent,
    }
  })
}

export function parseMarkdownPaste(raw: string): ParsedPasteItem[] {
  const normalized = raw.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const rawItems: Array<Omit<ParsedPasteItem, 'indent'> & { spaces: number }> = []

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) {
      i++
      continue
    }

    const spaces = measureIndentSpaces(line)

    // Fenced code block: ``` or ~~~
    const fenceMatch = /^(`{3,}|~{3,})([^\n]*)$/.exec(trimmed)
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0]
      const fenceLen = fenceMatch[1].length
      const closeRe = new RegExp(`^${fenceChar === '`' ? '`' : '~'}{${fenceLen},}\\s*$`)
      const codeLines: string[] = []
      i++
      while (i < lines.length && !closeRe.test(lines[i].trim())) {
        // Strip at most the opening fence's leading indent from each code line
        let stripCount = 0
        let strippedCols = 0
        while (stripCount < lines[i].length && strippedCols < spaces) {
          if (lines[i][stripCount] === '\t') {
            strippedCols += 2
            stripCount++
          } else if (lines[i][stripCount] === ' ') {
            strippedCols += 1
            stripCount++
          } else {
            break
          }
        }
        codeLines.push(lines[i].slice(stripCount))
        i++
      }
      if (i < lines.length) i++ // consume closing fence
      const fenceLang = fenceMatch[2].trim().split(/\s+/)[0]?.toLowerCase() || undefined
      rawItems.push({
        text: { text: codeLines.join('\n'), marks: [] },
        layoutMode: 'code',
        ...(fenceLang ? { codeLanguage: fenceLang } : {}),
        spaces,
      })
      continue
    }

    // Horizontal divider: ---, ***, ___
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      rawItems.push({
        text: emptyDoc(),
        layoutMode: 'divider',
        spaces,
      })
      i++
      continue
    }

    // Headings: #, ##, ###
    const h3 = /^###\s+(.*)$/.exec(trimmed)
    if (h3) {
      rawItems.push({ text: parseInlineMarkdown(h3[1].trim()), layoutMode: 'h3', spaces })
      i++
      continue
    }
    const h2 = /^##\s+(.*)$/.exec(trimmed)
    if (h2) {
      rawItems.push({ text: parseInlineMarkdown(h2[1].trim()), layoutMode: 'h2', spaces })
      i++
      continue
    }
    const h1 = /^#\s+(.*)$/.exec(trimmed)
    if (h1) {
      rawItems.push({ text: parseInlineMarkdown(h1[1].trim()), layoutMode: 'h1', spaces })
      i++
      continue
    }

    // Task / To-do: - [ ] / - [x] / * [ ] / [ ]
    const todo = /^(?:[-*+•]\s+)?\[([ xX])\]\s+(.*)$/.exec(trimmed)
    if (todo) {
      const checked = todo[1].toLowerCase() === 'x'
      rawItems.push({
        text: parseInlineMarkdown(todo[2]),
        layoutMode: 'todo',
        completed: checked,
        spaces,
      })
      i++
      continue
    }

    // Blockquote: > ...
    const quote = /^>\s?(.*)$/.exec(trimmed)
    if (quote) {
      rawItems.push({
        text: parseInlineMarkdown(quote[1]),
        layoutMode: 'quote',
        spaces,
      })
      i++
      continue
    }

    // Numbered list: 1. ... or 1) ...
    const numbered = /^\d+[.)]\s+(.*)$/.exec(trimmed)
    if (numbered) {
      rawItems.push({
        text: parseInlineMarkdown(numbered[1]),
        layoutMode: 'numbered',
        spaces,
      })
      i++
      continue
    }

    // Unordered bullet: - ..., * ..., + ..., • ...
    const bullet = /^[-*+•]\s+(.*)$/.exec(trimmed)
    if (bullet) {
      rawItems.push({
        text: parseInlineMarkdown(bullet[1]),
        layoutMode: 'list',
        spaces,
      })
      i++
      continue
    }

    // Plain paragraph / bullet line
    rawItems.push({
      text: parseInlineMarkdown(trimmed),
      layoutMode: 'list',
      spaces,
    })
    i++
  }

  return normalizeIndentLevels(rawItems)
}

export function hasStructuredMarkdown(raw: string): boolean {
  const normalized = raw.replace(/\r\n?/g, '\n')
  const trimmed = normalized.trim()
  if (!trimmed) return false
  const nonEmptyLines = normalized.split('\n').filter(line => line.trim().length > 0)
  if (nonEmptyLines.length >= 2) return true
  if (/^(?:`{3,}|~{3,})/.test(trimmed)) return true
  if (/^(?:#{1,3}\s+|(?:[-*+•]\s+)?\[[ xX]\]\s+|>\s?|---+|\*\*\*+|___+|\d+[.)]\s+|[-*+•]\s+)/.test(trimmed)) {
    return true
  }
  const inlineParsed = parseInlineMarkdown(trimmed)
  return inlineParsed.marks.length > 0
}

/* ==========================================================================
   HTML Paste Parser (DOMParser in browser + pure-TS safe fallback in Node)
   ========================================================================== */

type HtmlNode =
  | { kind: 'text'; text: string }
  | { kind: 'element'; tag: string; attrs: Record<string, string>; children: HtmlNode[] }

const SKIP_TAGS = new Set(['script', 'style', 'head', 'noscript', 'template', 'meta', 'link', 'title', 'svg', 'iframe', 'object', 'embed'])
const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'area', 'base', 'col', 'source', 'track', 'wbr'])
const BLOCK_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav',
  'blockquote', 'pre', 'hr', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'dt', 'dd', 'dl', 'figure', 'figcaption',
])

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([a-zA-Z0-9:_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let match: RegExpExecArray | null
  while ((match = re.exec(rawAttrs)) !== null) {
    const name = match[1].toLowerCase()
    const val = match[2] ?? match[3] ?? match[4] ?? ''
    attrs[name] = decodeHtmlEntities(val)
  }
  return attrs
}

function parseHtmlFallback(html: string): HtmlNode[] {
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, '')
  const root: { kind: 'element'; tag: string; attrs: Record<string, string>; children: HtmlNode[] } = {
    kind: 'element',
    tag: 'body',
    attrs: {},
    children: [],
  }
  const stack = [root]
  const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>|([^<]+)/g
  let match: RegExpExecArray | null
  let skipDepth = 0
  let skipTag = ''

  while ((match = tokenRe.exec(cleaned)) !== null) {
    const [, closing, rawTag, rawAttrs, selfClosing, textChunk] = match
    if (textChunk !== undefined) {
      if (skipDepth === 0) {
        stack[stack.length - 1].children.push({ kind: 'text', text: decodeHtmlEntities(textChunk) })
      }
      continue
    }
    const tag = rawTag.toLowerCase()
    if (skipDepth > 0) {
      if (closing && tag === skipTag) {
        skipDepth--
        if (skipDepth === 0) skipTag = ''
      } else if (!closing && !selfClosing && tag === skipTag) {
        skipDepth++
      }
      continue
    }
    if (!closing && SKIP_TAGS.has(tag)) {
      if (!selfClosing && !VOID_TAGS.has(tag)) {
        skipDepth = 1
        skipTag = tag
      }
      continue
    }
    if (closing) {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tag === tag) {
          stack.length = i
          break
        }
      }
      continue
    }
    // Auto-close implicit <li> or <p> siblings
    if (tag === 'li' && stack[stack.length - 1].tag === 'li') {
      stack.pop()
    } else if (tag === 'p' && stack[stack.length - 1].tag === 'p') {
      stack.pop()
    }
    const element: Extract<HtmlNode, { kind: 'element' }> = {
      kind: 'element',
      tag,
      attrs: parseAttributes(rawAttrs || ''),
      children: [],
    }
    stack[stack.length - 1].children.push(element)
    if (!selfClosing && !VOID_TAGS.has(tag)) {
      stack.push(element)
    }
  }

  return root.children
}

function domToHtmlNodes(domNode: globalThis.Node): HtmlNode | null {
  if (domNode.nodeType === 3) {
    return { kind: 'text', text: domNode.textContent ?? '' }
  }
  if (domNode.nodeType !== 1) return null
  const el = domNode as Element
  const tag = el.tagName.toLowerCase()
  if (SKIP_TAGS.has(tag)) return null
  const attrs: Record<string, string> = {}
  for (const attr of Array.from(el.attributes)) {
    attrs[attr.name.toLowerCase()] = attr.value
  }
  const children: HtmlNode[] = []
  for (const child of Array.from(el.childNodes)) {
    const converted = domToHtmlNodes(child)
    if (converted) children.push(converted)
  }
  return { kind: 'element', tag, attrs, children }
}

function parseHtmlToTree(html: string): HtmlNode[] {
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const out: HtmlNode[] = []
    for (const child of Array.from(doc.body.childNodes)) {
      const converted = domToHtmlNodes(child)
      if (converted) out.push(converted)
    }
    return out
  }
  return parseHtmlFallback(html)
}

function collectRawText(nodes: readonly HtmlNode[]): string {
  let out = ''
  for (const node of nodes) {
    if (node.kind === 'text') out += node.text
    else if (node.tag === 'br') out += '\n'
    else out += collectRawText(node.children)
  }
  return out
}

type InlineBuilder = {
  text: string
  marks: Mark[]
}

function trimRichText(builder: InlineBuilder): RichText {
  const raw = builder.text
  let lead = 0
  while (lead < raw.length && raw[lead] === ' ') lead++
  let trail = raw.length
  while (trail > lead && raw[trail - 1] === ' ') trail--
  const trimmed = raw.slice(lead, trail)
  const shifted: Mark[] = []
  for (const mark of builder.marks) {
    const start = Math.max(0, mark.start - lead)
    const end = Math.min(trimmed.length, mark.end - lead)
    if (end > start) shifted.push({ ...mark, start, end })
  }
  return { text: trimmed, marks: normalizeMarks(shifted, trimmed.length) }
}

function styleMarksForElement(el: Extract<HtmlNode, { kind: 'element' }>): Array<Mark['kind']> {
  const kinds: Array<Mark['kind']> = []
  const tag = el.tag
  if (tag === 'b' || tag === 'strong') kinds.push('bold')
  if (tag === 'i' || tag === 'em') kinds.push('italic')
  if (tag === 'u' || tag === 'ins') kinds.push('underline')
  if (tag === 's' || tag === 'del' || tag === 'strike') kinds.push('strike')
  if (tag === 'code' || tag === 'kbd' || tag === 'samp') kinds.push('code')

  const style = (el.attrs.style || '').toLowerCase()
  if (style) {
    const fwMatch = /font-weight\s*:\s*([^;]+)/.exec(style)
    if (fwMatch) {
      const fw = fwMatch[1].trim()
      if (fw === 'bold' || fw === 'bolder' || Number.parseInt(fw, 10) >= 600) {
        if (!kinds.includes('bold')) kinds.push('bold')
      }
    }
    if (/font-style\s*:\s*italic/.test(style) && !kinds.includes('italic')) {
      kinds.push('italic')
    }
    const tdMatch = /text-decoration(?:-line)?\s*:\s*([^;]+)/.exec(style)
    if (tdMatch) {
      const td = tdMatch[1]
      if (td.includes('underline') && !kinds.includes('underline')) kinds.push('underline')
      if (td.includes('line-through') && !kinds.includes('strike')) kinds.push('strike')
    }
  }
  return kinds
}

function extractInlineLines(nodes: readonly HtmlNode[]): InlineBuilder[] {
  const lines: InlineBuilder[] = [{ text: '', marks: [] }]

  function appendText(raw: string) {
    const normalized = raw.replace(/\s+/g, ' ')
    if (!normalized) return
    const current = lines[lines.length - 1]
    if (normalized === ' ' && (!current.text || current.text.endsWith(' '))) return
    current.text += normalized
  }

  function walk(list: readonly HtmlNode[]) {
    for (const node of list) {
      if (node.kind === 'text') {
        appendText(node.text)
        continue
      }
      if (node.tag === 'br') {
        lines.push({ text: '', marks: [] })
        continue
      }
      if (node.tag === 'input') continue
      if (BLOCK_TAGS.has(node.tag)) continue

      const startLineIdx = lines.length - 1
      const startOffset = lines[startLineIdx].text.length
      const kinds = styleMarksForElement(node)
      const href = node.tag === 'a' && node.attrs.href ? safeHref(node.attrs.href) : null

      walk(node.children)

      const endLineIdx = lines.length - 1
      for (let li = startLineIdx; li <= endLineIdx; li++) {
        const line = lines[li]
        const segStart = li === startLineIdx ? startOffset : 0
        const segEnd = line.text.length
        if (segEnd <= segStart) continue
        for (const kind of kinds) {
          if (kind === 'bold' || kind === 'italic' || kind === 'underline' || kind === 'strike' || kind === 'code') {
            line.marks.push({ kind, start: segStart, end: segEnd })
          }
        }
        if (href) {
          line.marks.push({ kind: 'link', start: segStart, end: segEnd, href })
        }
      }
    }
  }

  walk(nodes)
  return lines
}

function findLeadingCheckbox(nodes: readonly HtmlNode[]): { checked: boolean } | null {
  for (const node of nodes) {
    if (node.kind === 'text') {
      if (node.text.trim() === '') continue
      return null
    }
    if (node.tag === 'input' && (node.attrs.type || '').toLowerCase() === 'checkbox') {
      return { checked: 'checked' in node.attrs && node.attrs.checked !== 'false' }
    }
    if (node.tag === 'label' || node.tag === 'p' || node.tag === 'span') {
      const nested = findLeadingCheckbox(node.children)
      if (nested) return nested
    }
    return null
  }
  return null
}

function hasDirectBlockChildren(nodes: readonly HtmlNode[]): boolean {
  return nodes.some(node => node.kind === 'element' && BLOCK_TAGS.has(node.tag))
}

export function parseHtmlPaste(html: string): ParsedPasteItem[] {
  if (!html || !html.trim()) return []
  const tree = parseHtmlToTree(html)
  const items: ParsedPasteItem[] = []

  function emitInlineGroup(
    inlineNodes: readonly HtmlNode[],
    layoutMode: LayoutMode,
    indent: number,
    completed?: boolean,
  ) {
    const lines = extractInlineLines(inlineNodes)
    for (const builder of lines) {
      const doc = trimRichText(builder)
      if (!doc.text) continue
      items.push({
        text: doc,
        layoutMode,
        ...(completed !== undefined ? { completed } : {}),
        indent,
      })
    }
  }

  function walkBlockList(nodes: readonly HtmlNode[], indent: number, listKind: 'list' | 'numbered' = 'list') {
    let inlineBuffer: HtmlNode[] = []

    const flushInline = () => {
      if (inlineBuffer.length === 0) return
      emitInlineGroup(inlineBuffer, listKind, indent)
      inlineBuffer = []
    }

    for (const node of nodes) {
      if (node.kind === 'text') {
        if (node.text.trim() || inlineBuffer.length > 0) inlineBuffer.push(node)
        continue
      }
      if (!BLOCK_TAGS.has(node.tag)) {
        inlineBuffer.push(node)
        continue
      }

      flushInline()
      const tag = node.tag

      if (tag === 'hr') {
        items.push({ text: emptyDoc(), layoutMode: 'divider', indent })
        continue
      }

      if (tag === 'pre') {
        const rawCode = collectRawText(node.children).replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '')
        items.push({ text: { text: rawCode, marks: [] }, layoutMode: 'code', indent })
        continue
      }

      if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
        const mode: LayoutMode = tag === 'h1' ? 'h1' : tag === 'h2' ? 'h2' : 'h3'
        emitInlineGroup(node.children, mode, indent)
        continue
      }

      if (tag === 'blockquote') {
        if (hasDirectBlockChildren(node.children)) {
          // Flatten direct block children inside blockquote as quote items
          for (const child of node.children) {
            if (child.kind === 'element' && (child.tag === 'p' || child.tag === 'div')) {
              emitInlineGroup(child.children, 'quote', indent)
            } else if (child.kind === 'element' && (child.tag === 'ul' || child.tag === 'ol')) {
              walkBlockList(child.children, indent + 1, child.tag === 'ol' ? 'numbered' : 'list')
            } else {
              emitInlineGroup([child], 'quote', indent)
            }
          }
        } else {
          emitInlineGroup(node.children, 'quote', indent)
        }
        continue
      }

      if (tag === 'ul' || tag === 'ol') {
        const childListKind = tag === 'ol' ? 'numbered' : 'list'
        for (const child of node.children) {
          if (child.kind === 'element' && child.tag === 'li') {
            handleListItem(child, indent, childListKind)
          } else if (child.kind === 'element' && (child.tag === 'ul' || child.tag === 'ol')) {
            walkBlockList([child], indent + 1, child.tag === 'ol' ? 'numbered' : 'list')
          }
        }
        continue
      }

      if (tag === 'li') {
        handleListItem(node, indent, listKind)
        continue
      }

      if (tag === 'table' || tag === 'thead' || tag === 'tbody' || tag === 'tfoot' || tag === 'dl') {
        walkBlockList(node.children, indent, listKind)
        continue
      }

      if (tag === 'tr') {
        const cellTexts: HtmlNode[] = []
        let first = true
        for (const cell of node.children) {
          if (cell.kind === 'element' && (cell.tag === 'td' || cell.tag === 'th')) {
            if (!first) cellTexts.push({ kind: 'text', text: ' | ' })
            cellTexts.push(...cell.children)
            first = false
          }
        }
        emitInlineGroup(cellTexts, 'list', indent)
        continue
      }

      // Generic block containers (<p>, <div>, <section>, <article>, etc.)
      if (hasDirectBlockChildren(node.children)) {
        walkBlockList(node.children, indent, listKind)
      } else {
        emitInlineGroup(node.children, 'list', indent)
      }
    }

    flushInline()
  }

  function handleListItem(
    li: Extract<HtmlNode, { kind: 'element' }>,
    indent: number,
    listKind: 'list' | 'numbered',
  ) {
    const checkbox = findLeadingCheckbox(li.children)
    const itemMode: LayoutMode = checkbox ? 'todo' : listKind
    const completed = checkbox ? checkbox.checked : undefined

    const inlineParts: HtmlNode[] = []
    const nestedBlocks: HtmlNode[] = []

    for (const child of li.children) {
      if (child.kind === 'element' && (child.tag === 'ul' || child.tag === 'ol')) {
        nestedBlocks.push(child)
      } else if (child.kind === 'element' && (child.tag === 'p' || child.tag === 'div') && !hasDirectBlockChildren(child.children)) {
        if (inlineParts.length > 0) inlineParts.push({ kind: 'element', tag: 'br', attrs: {}, children: [] })
        inlineParts.push(...child.children)
      } else if (child.kind === 'element' && BLOCK_TAGS.has(child.tag)) {
        nestedBlocks.push(child)
      } else {
        inlineParts.push(child)
      }
    }

    if (inlineParts.length > 0) {
      emitInlineGroup(inlineParts, itemMode, indent, completed)
    }
    if (nestedBlocks.length > 0) {
      for (const block of nestedBlocks) {
        if (block.kind === 'element' && (block.tag === 'ul' || block.tag === 'ol')) {
          walkBlockList([block], indent + 1, block.tag === 'ol' ? 'numbered' : 'list')
        } else {
          walkBlockList([block], indent + 1, 'list')
        }
      }
    }
  }

  walkBlockList(tree, 0, 'list')
  return items
}
