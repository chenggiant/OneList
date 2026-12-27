import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import type { Mark, Node, NodeId, PlacementId, RichText } from '../domain'
import {
  dateMarkMatchesQuery,
  findTextTermMatches,
  matchesTextTerm,
  resolveHighlightTerms,
  type HighlightTerms,
  type Query,
  type TextTerm,
} from '../search'
import { parseDeepLinkPlacementId, referenceTitle, safeHref } from './richText'
import { formatDateRange, type TimeFormat } from '../dates'

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)

type VElement = {
  tag: 'b' | 'i' | 'u' | 's' | 'code' | 'a' | 'span' | 'mark' | 'time'
  props: Record<string, unknown>
  children: VChild[]
}
type VChild = string | VElement

const KIND_ORDER: Record<Mark['kind'], number> = {
  reference: 0,
  date: 1,
  link: 2,
  color: 3,
  highlight: 4,
  bold: 5,
  italic: 6,
  underline: 7,
  strike: 8,
  code: 9,
  tag: 10,
  mention: 11,
}

function isInlineStyleMark(mark: Mark): boolean {
  return mark.kind === 'bold'
    || mark.kind === 'italic'
    || mark.kind === 'underline'
    || mark.kind === 'strike'
    || mark.kind === 'code'
    || mark.kind === 'color'
    || mark.kind === 'highlight'
}

function wrapStyleMark(content: VChild, mark: Mark): VChild {
  if (mark.kind === 'bold') return wrap(content, 'b')
  if (mark.kind === 'italic') return wrap(content, 'i')
  if (mark.kind === 'underline') return wrap(content, 'u')
  if (mark.kind === 'strike') return wrap(content, 's')
  if (mark.kind === 'code') return wrap(content, 'code', { className: 'inline-code' })
  if (mark.kind === 'color') {
    return wrap(content, 'span', {
      className: `wf-text-color wf-tc-${mark.color}`,
      'data-text-color': mark.color,
    })
  }
  if (mark.kind === 'highlight') {
    return wrap(content, 'span', {
      className: `wf-highlight wf-hl-${mark.color}`,
      'data-highlight': mark.color,
    })
  }
  return content
}

function sameProps(a: Record<string, unknown>, b: Record<string, unknown>) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (key === 'onClick' || key === 'onMouseDown') continue
    if (a[key] !== b[key]) return false
  }
  return true
}

function appendChild(children: VChild[], node: VChild) {
  if (typeof node === 'string') {
    if (!node) return
    const last = children.at(-1)
    if (typeof last === 'string') children[children.length - 1] = last + node
    else children.push(node)
    return
  }
  const last = children.at(-1)
  if (
    last
    && typeof last !== 'string'
    && last.tag === node.tag
    && last.tag !== 'span'
    && sameProps(last.props, node.props)
  ) {
    for (const child of node.children) appendChild(last.children, child)
    return
  }
  children.push(node)
}

function wrap(child: VChild, tag: VElement['tag'], props: Record<string, unknown> = {}): VElement {
  return { tag, props, children: [child] }
}

function toReact(children: VChild[], prefix: string): ReactNode[] {
  return children.map((child, index) => {
    if (typeof child === 'string') return child
    const key = `${prefix}-${index}`
    const props = child.props
    if (child.tag === 'a') return <a key={key} {...props}>{toReact(child.children, key)}</a>
    if (child.tag === 'b') return <b key={key} {...props}>{toReact(child.children, key)}</b>
    if (child.tag === 'i') return <i key={key} {...props}>{toReact(child.children, key)}</i>
    if (child.tag === 'u') return <u key={key} {...props}>{toReact(child.children, key)}</u>
    if (child.tag === 's') return <s key={key} {...props}>{toReact(child.children, key)}</s>
    if (child.tag === 'code') return <code key={key} {...props}>{toReact(child.children, key)}</code>
    if (child.tag === 'time') return <time key={key} {...props}>{toReact(child.children, key)}</time>
    if (child.tag === 'mark') return <mark key={key} {...props}>{toReact(child.children, key)}</mark>
    return <span key={key} {...props}>{toReact(child.children, key)}</span>
  })
}

function anchorForReference(
  doc: RichText,
  mark: Extract<Mark, { kind: 'reference' }>,
  nodes: ReadonlyMap<NodeId, Node>,
  placementByNode?: ReadonlyMap<NodeId, PlacementId>,
  onNavigate?: (nodeId: NodeId) => void,
  staticOnly = false,
  highlightTerms?: HighlightTerms,
): VElement {
  const title = referenceTitle(doc, mark, nodes)
  if (staticOnly) {
    return { tag: 'span', props: { className: 'internal-link' }, children: [title] }
  }
  const targetPlacementId = placementByNode?.get(mark.target)
  const lowerTitle = title.toLowerCase()
  const matched = Boolean(highlightTerms?.textTerms.length && highlightTerms.textTerms.some(term => matchesTextTerm(lowerTitle, term)))
  const props: Record<string, unknown> = {
    className: 'internal-link' + (matched ? ' link-match' : ''),
    'data-testid': 'internal-link',
    'data-node-id': mark.target,
    href: targetPlacementId ? '#/' + targetPlacementId : '#/',
  }
  if (onNavigate) {
    props.onMouseDown = (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
    }
    props.onClick = (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      event.stopPropagation()
      onNavigate(mark.target)
    }
  }
  return { tag: 'a', props, children: [title] }
}

function highlightTextSegment(text: string, terms: readonly TextTerm[], fullText: string, segmentOffset: number): VChild[] {
  if (!text || !terms.length) return [text]
  const spans: Array<{ start: number; end: number }> = []
  for (const term of terms) {
    for (const match of findTextTermMatches(text, term, fullText, segmentOffset)) {
      spans.push(match)
    }
  }
  if (!spans.length) return [text]
  spans.sort((a, b) => a.start - b.start || b.end - a.end)
  const result: VChild[] = []
  let cursor = 0
  for (const span of spans) {
    if (span.start < cursor) continue
    if (span.start > cursor) result.push(text.slice(cursor, span.start))
    result.push({ tag: 'mark', props: { className: 'wf-inline-match' }, children: [text.slice(span.start, span.end)] })
    cursor = span.end
  }
  if (cursor < text.length) result.push(text.slice(cursor))
  return result
}

function tagElement(
  raw: string,
  kind: 'tag' | 'mention',
  matched: boolean,
  onToggleTag?: (token: string) => void,
  tagColors?: ReadonlyMap<string, string>,
  onOpenTagColor?: (tag: string, rect: { left: number; bottom: number }) => void,
): VElement {
  const sigil = raw[0] ?? (kind === 'tag' ? '#' : '@')
  const body = raw.slice(1)
  const color = tagColors?.get(raw.toLowerCase())
  const props: Record<string, unknown> = {
    className: `${kind} inline-tag${color ? ` tag-colored tag-color-${color}` : ''}${matched ? ' tag-match' : ''}`,
    'data-testid': 'inline-tag',
    'data-token': raw,
    'data-tag-color': color || undefined,
    title: `Filter ${raw}`,
  }
  if (onToggleTag) {
    props.onMouseDown = (event: MouseEvent<HTMLSpanElement>) => {
      if (event.ctrlKey || event.metaKey || event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
    }
    props.onClick = (event: MouseEvent<HTMLSpanElement>) => {
      if (event.ctrlKey || event.metaKey) return
      event.preventDefault()
      event.stopPropagation()
      onToggleTag(raw)
    }
  }
  if (onOpenTagColor) {
    props.onContextMenu = (event: MouseEvent<HTMLSpanElement>) => {
      event.preventDefault()
      event.stopPropagation()
      const rect = event.currentTarget.getBoundingClientRect()
      onOpenTagColor(raw, { left: rect.left, bottom: rect.bottom })
    }
  }
  const children: VChild[] = [
    { tag: 'span', props: { className: 'tag-sigil' }, children: [sigil] },
    { tag: 'span', props: { className: 'tag-text' }, children: [body] },
  ]
  if (onOpenTagColor) {
    children.push({
      tag: 'span',
      props: {
        className: 'tag-color-trigger',
        'data-testid': 'tag-color-trigger',
        role: 'button',
        tabIndex: 0,
        'aria-label': `Colorize ${raw}`,
        title: `Colorize ${raw}`,
        onMouseDown: (event: MouseEvent<HTMLSpanElement>) => {
          event.preventDefault()
          event.stopPropagation()
        },
        onClick: (event: MouseEvent<HTMLSpanElement>) => {
          event.preventDefault()
          event.stopPropagation()
          const rect = event.currentTarget.getBoundingClientRect()
          onOpenTagColor(raw, { left: rect.left, bottom: rect.bottom })
        },
        onKeyDown: (event: KeyboardEvent<HTMLSpanElement>) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          event.stopPropagation()
          const rect = event.currentTarget.getBoundingClientRect()
          onOpenTagColor(raw, { left: rect.left, bottom: rect.bottom })
        },
      },
      children: [],
    })
  }
  return {
    tag: 'span',
    props,
    children,
  }
}

function dateElement(
  raw: string,
  mark: Extract<Mark, { kind: 'date' }>,
  matched: boolean,
  onEditDate?: (mark: Extract<Mark, { kind: 'date' }>, rect: { left: number; bottom: number }) => void,
  onSearchDate?: (mark: Extract<Mark, { kind: 'date' }>) => void,
  onRemoveDate?: (mark: Extract<Mark, { kind: 'date' }>) => void,
  staticOnly = false,
): VElement {
  if (staticOnly) {
    return {
      tag: 'time',
      props: {
        className: 'date-tag',
        'data-date': mark.date,
        'data-end-date': mark.endDate,
        'data-time': mark.time,
        'data-end-time': mark.endTime,
      },
      children: [raw],
    }
  }
  const removeHint = IS_MAC ? '⌘Click to remove' : 'Ctrl+Click to remove'
  const searchHint = IS_MAC ? '⌥Click to search' : 'Alt+Click to search'
  const props: Record<string, unknown> = {
    className: 'date-tag' + (matched ? ' date-match' : ''),
    'data-testid': 'date-tag',
    'data-date': mark.date,
    'data-end-date': mark.endDate,
    'data-time': mark.time,
    'data-end-time': mark.endTime,
    title: `Click to edit · ${searchHint} · ${removeHint}`,
    onMouseDown: (event: MouseEvent<HTMLElement>) => {
      event.preventDefault()
      event.stopPropagation()
    },
    onClick: (event: MouseEvent<HTMLElement>) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.metaKey || event.ctrlKey) {
        onRemoveDate?.(mark)
        return
      }
      if (event.altKey) {
        onSearchDate?.(mark)
        return
      }
      const rect = event.currentTarget.getBoundingClientRect()
      onEditDate?.(mark, { left: rect.left, bottom: rect.bottom })
    },
  }
  return { tag: 'time', props, children: [raw] }
}

function wrapCoveringFormats(
  content: VChild,
  marks: readonly Mark[],
  tokenStart: number,
  tokenEnd: number,
): VChild {
  const covering = marks
    .filter(
      mark =>
        isInlineStyleMark(mark)
        && mark.start <= tokenStart
        && mark.end >= tokenEnd,
    )
    .sort((a, b) => {
      const bySpan = (a.end - a.start) - (b.end - b.start)
      if (bySpan) return bySpan
      return KIND_ORDER[b.kind] - KIND_ORDER[a.kind] || b.end - a.end || a.start - b.start
    })
  let result = content
  for (const mark of covering) {
    result = wrapStyleMark(result, mark)
  }
  return result
}

export function buildPreviewNodes(
  doc: RichText,
  nodes: ReadonlyMap<NodeId, Node>,
  onNavigate?: (nodeId: NodeId) => void,
  searchQuery?: Query,
  onToggleTag?: (token: string) => void,
  placementByNode?: ReadonlyMap<NodeId, PlacementId>,
  staticOnly = false,
  tagColors?: ReadonlyMap<string, string>,
  onOpenTagColor?: (tag: string, rect: { left: number; bottom: number }) => void,
  onEditDate?: (mark: Extract<Mark, { kind: 'date' }>, rect: { left: number; bottom: number }) => void,
  onSearchDate?: (mark: Extract<Mark, { kind: 'date' }>) => void,
  onRemoveDate?: (mark: Extract<Mark, { kind: 'date' }>) => void,
  onOpenLinkPopover?: (mark: Extract<Mark, { kind: 'link' }>, rect: { left: number; bottom: number }) => void,
  dateFormat?: string,
  highlightField: 'text' | 'note' = 'text',
  timeFormat?: TimeFormat,
  onNavigateDeepLink?: (placementId: PlacementId) => void,
) {
  const boundaries = new Set<number>([0, doc.text.length])
  for (const mark of doc.marks) {
    boundaries.add(Math.max(0, Math.min(mark.start, doc.text.length)))
    boundaries.add(Math.max(0, Math.min(mark.end, doc.text.length)))
  }
  const points = [...boundaries].sort((a, b) => a - b)
  const children: VChild[] = []
  const docDates = searchQuery
    ? doc.marks
        .filter((mark): mark is Extract<Mark, { kind: 'date' }> => mark.kind === 'date')
        .map((mark) => ({ date: mark.date, endDate: mark.endDate }))
    : undefined
  const highlightTerms = searchQuery ? resolveHighlightTerms(doc.text, searchQuery, highlightField, docDates) : undefined
  const textTerms = highlightTerms?.textTerms ?? []
  for (let index = 0; index < points.length - 1; index++) {
    const start = points[index]
    const end = points[index + 1]
    if (end <= start) continue
    const category = (mark: Mark) =>
      mark.kind === 'reference' || mark.kind === 'date' ? 3 : mark.kind === 'link' ? 2 : isInlineStyleMark(mark) ? 0 : 1
    const active = doc.marks
      .filter(mark => mark.start <= start && mark.end >= end)
      .sort((a, b) => {
        const byCategory = category(a) - category(b)
        if (byCategory) return byCategory
        const bySpan = (a.end - a.start) - (b.end - b.start)
        if (bySpan) return bySpan
        return KIND_ORDER[b.kind] - KIND_ORDER[a.kind] || b.end - a.end || a.start - b.start
      })
    const reference = active.find((mark): mark is Extract<Mark, { kind: 'reference' }> => mark.kind === 'reference')
    const dateMark = !reference
      ? active.find((mark): mark is Extract<Mark, { kind: 'date' }> => mark.kind === 'date')
      : undefined
    const tagMark = !reference && !dateMark
      ? active.find((mark): mark is Extract<Mark, { kind: 'tag' | 'mention' }> => mark.kind === 'tag' || mark.kind === 'mention')
      : undefined
    const linkMark = !reference && !dateMark && !tagMark
      ? active.find((mark): mark is Extract<Mark, { kind: 'link' }> => mark.kind === 'link')
      : undefined

    if (reference) {
      if (start !== reference.start) continue
      const content = wrapCoveringFormats(
        anchorForReference(doc, reference, nodes, placementByNode, onNavigate, staticOnly, highlightTerms),
        doc.marks,
        reference.start,
        reference.end,
      )
      appendChild(children, content)
      continue
    }

    if (dateMark) {
      if (start !== dateMark.start) continue
      const raw = dateFormat || timeFormat
        ? formatDateRange(dateMark.date, dateMark.endDate, dateFormat, dateMark.time, dateMark.endTime, timeFormat)
        : doc.text.slice(dateMark.start, dateMark.end)
      const matched = highlightTerms
        ? dateMarkMatchesQuery(dateMark, {
            ...searchQuery!,
            dateFilters: highlightTerms.dateFilters,
            properties: highlightTerms.hasDateProperty ? ['hasDate'] : [],
          })
        : false
      const content = wrapCoveringFormats(
        dateElement(raw, dateMark, matched, onEditDate, onSearchDate, onRemoveDate, staticOnly),
        doc.marks,
        dateMark.start,
        dateMark.end,
      )
      appendChild(children, content)
      continue
    }

    if (tagMark) {
      if (start !== tagMark.start) continue
      const raw = doc.text.slice(tagMark.start, tagMark.end)
      const normalized = raw.slice(1).toLowerCase()
      const matched = Boolean(
        (tagMark.kind === 'tag' && highlightTerms?.tags.includes(normalized))
        || (tagMark.kind === 'mention' && highlightTerms?.mentions.includes(normalized))
        || textTerms.some(term => matchesTextTerm(raw.toLowerCase(), term)),
      )
      const content = wrapCoveringFormats(
        tagElement(raw, tagMark.kind, matched, onToggleTag, tagColors, onOpenTagColor),
        doc.marks,
        tagMark.start,
        tagMark.end,
      )
      appendChild(children, content)
      continue
    }

    if (linkMark) {
      const href = safeHref(linkMark.href)
      if (href) {
        if (start !== linkMark.start) continue
        const subPoints = points.filter(pt => pt >= linkMark.start && pt <= linkMark.end)
        const anchorChildren: VChild[] = []
        for (let si = 0; si < subPoints.length - 1; si++) {
          const sStart = subPoints[si]
          const sEnd = subPoints[si + 1]
          if (sEnd <= sStart) continue
          const subActive = doc.marks
            .filter(mark => isInlineStyleMark(mark) && mark.start <= sStart && mark.end >= sEnd)
            .sort((a, b) => {
              const bySpan = (a.end - a.start) - (b.end - b.start)
              if (bySpan) return bySpan
              return KIND_ORDER[b.kind] - KIND_ORDER[a.kind] || b.end - a.end || a.start - b.start
            })
          const subText = doc.text.slice(sStart, sEnd)
          const subPieces = textTerms.length ? highlightTextSegment(subText, textTerms, doc.text, sStart) : [subText]
          for (const piece of subPieces) {
            let subContent: VChild = piece
            for (const styleMark of subActive) {
              subContent = wrapStyleMark(subContent, styleMark)
            }
            appendChild(anchorChildren, subContent)
          }
        }
        const deepLinkTarget = parseDeepLinkPlacementId(href)
        const anchorProps: Record<string, unknown> = {
          className: 'external-link' + (deepLinkTarget ? ' deep-link' : ''),
          'data-testid': 'external-link',
          href,
          title: href,
        }
        if (deepLinkTarget && onNavigateDeepLink) {
          anchorProps['data-deep-link-placement-id'] = deepLinkTarget
          anchorProps.onMouseDown = (event: MouseEvent<HTMLAnchorElement>) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
            event.preventDefault()
            event.stopPropagation()
          }
          anchorProps.onClick = (event: MouseEvent<HTMLAnchorElement>) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            event.stopPropagation()
            onNavigateDeepLink(deepLinkTarget)
          }
        } else {
          anchorProps.target = '_blank'
          anchorProps.rel = 'noopener noreferrer'
        }
        const anchorNode: VElement = staticOnly
          ? { tag: 'span', props: { className: 'external-link' }, children: anchorChildren }
          : {
              tag: 'a',
              props: anchorProps,
              children: anchorChildren,
            }
        if (!staticOnly && onOpenLinkPopover) {
          const editBtn: VElement = {
            tag: 'span',
            props: {
              className: 'external-link-edit',
              'data-testid': 'external-link-edit',
              role: 'button',
              tabIndex: 0,
              'aria-label': 'Edit link',
              title: 'Edit link',
              onMouseDown: (event: MouseEvent<HTMLSpanElement>) => {
                event.preventDefault()
                event.stopPropagation()
              },
              onClick: (event: MouseEvent<HTMLSpanElement>) => {
                event.preventDefault()
                event.stopPropagation()
                const rect = event.currentTarget.getBoundingClientRect()
                onOpenLinkPopover(linkMark, { left: rect.left, bottom: rect.bottom })
              },
              onKeyDown: (event: KeyboardEvent<HTMLSpanElement>) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                event.stopPropagation()
                const rect = event.currentTarget.getBoundingClientRect()
                onOpenLinkPopover(linkMark, { left: rect.left, bottom: rect.bottom })
              },
            },
            children: [],
          }
          appendChild(children, {
            tag: 'span',
            props: { className: 'wf-link-wrap' },
            children: [anchorNode, editBtn],
          })
        } else {
          appendChild(children, anchorNode)
        }
        continue
      }
    }

    const segmentText = doc.text.slice(start, end)
    const pieces = textTerms.length ? highlightTextSegment(segmentText, textTerms, doc.text, start) : [segmentText]
    for (const piece of pieces) {
      let content: VChild = piece
      for (const mark of active) {
        if (isInlineStyleMark(mark)) {
          content = wrapStyleMark(content, mark)
        }
      }
      appendChild(children, content)
    }
  }
  return children
}

type Props = {
  doc: RichText
  nodes: ReadonlyMap<NodeId, Node>
  placementByNode?: ReadonlyMap<NodeId, PlacementId>
  tagColors?: ReadonlyMap<string, string>
  searchQuery?: Query
  dateFormat?: string
  timeFormat?: TimeFormat
  highlightField?: 'text' | 'note'
  onNavigate?: (nodeId: NodeId) => void
  onNavigateDeepLink?: (placementId: PlacementId) => void
  onToggleTag?: (token: string) => void
  onOpenTagColor?: (tag: string, rect: { left: number; bottom: number }) => void
  onEditDate?: (mark: Extract<Mark, { kind: 'date' }>, rect: { left: number; bottom: number }) => void
  onSearchDate?: (mark: Extract<Mark, { kind: 'date' }>) => void
  onRemoveDate?: (mark: Extract<Mark, { kind: 'date' }>) => void
  onOpenLinkPopover?: (mark: Extract<Mark, { kind: 'link' }>, rect: { left: number; bottom: number }) => void
}

export function RichPreview({
  doc,
  nodes,
  placementByNode,
  tagColors,
  searchQuery,
  dateFormat,
  timeFormat,
  highlightField = 'text',
  onNavigate,
  onNavigateDeepLink,
  onToggleTag,
  onOpenTagColor,
  onEditDate,
  onSearchDate,
  onRemoveDate,
  onOpenLinkPopover,
}: Props) {
  const hasSearchText = Boolean(
    searchQuery?.text.length || (highlightField === 'note' && searchQuery?.noteText.length),
  )
  if (!doc.marks.length && !hasSearchText) return null
  return (
    <div className="rich-preview" data-testid="rich-preview" aria-label="Formatted preview">
      {toReact(buildPreviewNodes(doc, nodes, onNavigate, searchQuery, onToggleTag, placementByNode, false, tagColors, onOpenTagColor, onEditDate, onSearchDate, onRemoveDate, onOpenLinkPopover, dateFormat, highlightField, timeFormat, onNavigateDeepLink), 'rich')}
    </div>
  )
}

export function previewToReact(children: VChild[], prefix: string): ReactNode[] {
  return toReact(children, prefix)
}

export function CodeSearchPreview({
  text,
  searchQuery,
}: {
  text: string
  searchQuery: Query
}) {
  if (!searchQuery.text.length || !text) return null
  const highlightTerms = resolveHighlightTerms(text, searchQuery, 'text')
  if (!highlightTerms.textTerms.length) return null
  const pieces = highlightTextSegment(text, highlightTerms.textTerms, text, 0)
  return (
    <div className="rich-preview code-search-preview" data-testid="code-search-preview" aria-hidden="true">
      {toReact(pieces, 'code-match')}
    </div>
  )
}

export function renderInlineRichText(doc: RichText, nodes: ReadonlyMap<NodeId, Node>, dateFormat?: string): ReactNode[] {
  return toReact(buildPreviewNodes(doc, nodes, undefined, undefined, undefined, undefined, true, undefined, undefined, undefined, undefined, undefined, undefined, dateFormat), 'inline')
}
