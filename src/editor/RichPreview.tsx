import { useMemo, type MouseEvent, type ReactNode } from 'react'
import type { Mark, Node, NodeId, RichText } from '../domain'
import { referenceTitle, reconcileReferences, safeHref } from './richText'

type VElement = {
  tag: 'b' | 'i' | 'u' | 'a' | 'span'
  props: Record<string, unknown>
  children: VChild[]
}
type VChild = string | VElement

const KIND_ORDER: Record<Mark['kind'], number> = {
  reference: 0,
  link: 1,
  bold: 2,
  italic: 3,
  underline: 4,
  tag: 5,
  mention: 6,
}

function sameProps(a: Record<string, unknown>, b: Record<string, unknown>) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (key === 'onClick') continue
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
  if (last && typeof last !== 'string' && last.tag === node.tag && sameProps(last.props, node.props)) {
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
    return <span key={key} {...props}>{toReact(child.children, key)}</span>
  })
}

function anchorForReference(
  doc: RichText,
  mark: Extract<Mark, { kind: 'reference' }>,
  nodes: ReadonlyMap<NodeId, Node>,
  onNavigate?: (nodeId: NodeId) => void,
): VElement {
  const title = referenceTitle(doc, mark, nodes)
  const raw = doc.text.slice(mark.start, mark.end)
  const props: Record<string, unknown> = {
    className: 'internal-link',
    'data-testid': 'internal-link',
    'data-node-id': mark.target,
    href: '#/',
    title: raw,
  }
  if (onNavigate) {
    props.onClick = (event: MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault()
      event.stopPropagation()
      onNavigate(mark.target)
    }
  }
  return { tag: 'a', props, children: [title] }
}

export function buildPreviewNodes(
  doc: RichText,
  nodes: ReadonlyMap<NodeId, Node>,
  onNavigate?: (nodeId: NodeId) => void,
) {
  const boundaries = new Set<number>([0, doc.text.length])
  for (const mark of doc.marks) {
    boundaries.add(Math.max(0, Math.min(mark.start, doc.text.length)))
    boundaries.add(Math.max(0, Math.min(mark.end, doc.text.length)))
  }
  const points = [...boundaries].sort((a, b) => a - b)
  const children: VChild[] = []
  for (let index = 0; index < points.length - 1; index++) {
    const start = points[index]
    const end = points[index + 1]
    if (end <= start) continue
    const category = (mark: Mark) => mark.kind === 'reference' ? 3 : mark.kind === 'link' ? 2 : (mark.kind === 'bold' || mark.kind === 'italic' || mark.kind === 'underline') ? 0 : 1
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
    let content: VChild = doc.text.slice(start, end)
    if (reference) {
      if (start !== reference.start) continue
      content = anchorForReference(doc, reference, nodes, onNavigate)
    }
    for (const mark of active) {
      if (mark.kind === 'bold') content = wrap(content, 'b')
      else if (mark.kind === 'italic') content = wrap(content, 'i')
      else if (mark.kind === 'underline') content = wrap(content, 'u')
      else if (mark.kind === 'link' && !reference) {
        const href = safeHref(mark.href)
        if (href) {
          content = wrap(content, 'a', {
            className: 'external-link',
            'data-testid': 'external-link',
            href,
            target: '_blank',
            rel: 'noopener noreferrer',
          })
        }
      } else if ((mark.kind === 'tag' || mark.kind === 'mention') && !reference) {
        content = wrap(content, 'span', { className: mark.kind })
      }
    }
    appendChild(children, content)
  }
  return children
}

type Props = {
  doc: RichText
  nodes: ReadonlyMap<NodeId, Node>
  onNavigate?: (nodeId: NodeId) => void
}

export function RichPreview({ doc: rawDoc, nodes, onNavigate }: Props) {
  const doc = useMemo(() => reconcileReferences(rawDoc, [...nodes.values()]), [rawDoc, nodes])
  if (!doc.marks.length) return null
  return (
    <div className="rich-preview" data-testid="rich-preview" aria-label="Formatted preview">
      {toReact(buildPreviewNodes(doc, nodes, onNavigate), 'rich')}
    </div>
  )
}
