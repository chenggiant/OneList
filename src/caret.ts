function escapeAttribute(value: string) {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

export type CaretScope = ParentNode | string | null | undefined

export function activePaneIdForElement(el: Element | null): string | null {
  const pane = el?.closest<HTMLElement>('[data-pane-id]')
  return pane?.dataset.paneId ?? null
}

function resolveScope(scope?: CaretScope): ParentNode {
  if (typeof scope === 'string' && scope) {
    const pane = document.querySelector<HTMLElement>(`[data-pane-id="${escapeAttribute(scope)}"]`)
    if (pane) return pane
  } else if (scope && typeof scope !== 'string') {
    return scope
  }
  const activePane = document.querySelector<HTMLElement>('[data-testid="workspace-pane"][data-pane-active="true"]')
  if (activePane) return activePane
  return document
}

export function rowFor(id: string, scope?: CaretScope): HTMLElement | null {
  const root = resolveScope(scope)
  if (root !== document) {
    return root.querySelector<HTMLElement>(`[data-testid="node-row"][data-placement-id="${escapeAttribute(id)}"]`)
  }
  const multiPane = Boolean(document.querySelector('[data-testid="workspace-pane"]'))
  if (!multiPane) {
    const byId = document.getElementById('item-' + id)
    if (byId) return byId
  }
  return document.querySelector<HTMLElement>(`[data-testid="node-row"][data-placement-id="${escapeAttribute(id)}"]`)
}

export function contentFor(id: string, scope?: CaretScope) {
  const row = rowFor(id, scope)
  return row?.querySelector<HTMLElement>('[data-testid="node-content"]') ?? null
}

export function noteFor(id: string, scope?: CaretScope) {
  const root = resolveScope(scope)
  return root.querySelector<HTMLTextAreaElement>(
    `[data-testid="node-note"][data-note-placement-id="${escapeAttribute(id)}"]`,
  )
}

export function directedSelectionOffset() {
  const selection = window.getSelection()
  if (!selection?.rangeCount || !selection.anchorNode) return { anchor: 0, focus: 0, start: 0, end: 0 }
  const element = selection.anchorNode instanceof Element
    ? selection.anchorNode
    : selection.anchorNode.parentElement
  const content = element?.closest<HTMLElement>('[data-testid="node-content"]')
  if (!content || !content.contains(selection.anchorNode) || !selection.focusNode || !content.contains(selection.focusNode)) {
    return { anchor: 0, focus: 0, start: 0, end: 0 }
  }
  const offset = (node: Node, at: number) => {
    const range = document.createRange()
    range.selectNodeContents(content)
    range.setEnd(node, at)
    return range.toString().length
  }
  const anchor = offset(selection.anchorNode, selection.anchorOffset)
  const focus = offset(selection.focusNode, selection.focusOffset)
  return { anchor, focus, start: Math.min(anchor, focus), end: Math.max(anchor, focus) }
}

export function selectionOffset() {
  const { start, end } = directedSelectionOffset()
  return { start, end }
}

function textNodes(root: Node) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
  return nodes
}

function locate(root: HTMLElement, nodes: Text[], offset: number): { node: Node; offset: number } {
  const total = nodes.reduce((sum, node) => sum + node.length, 0)
  let remaining = Math.max(0, Math.min(offset, total))
  if (!nodes.length) return { node: root, offset: 0 }
  for (const candidate of nodes) {
    if (remaining <= candidate.length) return { node: candidate, offset: remaining }
    remaining -= candidate.length
  }
  const last = nodes[nodes.length - 1]
  return { node: last, offset: last.length }
}

export function restoreCaret(id: string, offset?: number, end?: number, scope?: CaretScope) {
  const content = contentFor(id, scope)
  if (!content) {
    return restoreNoteCaret(id, offset, end, scope)
  }
  content.focus({ preventScroll: true })
  const nodes = textNodes(content)
  const total = nodes.reduce((sum, node) => sum + node.length, 0)
  const startOffset = Math.max(0, Math.min(offset ?? total, total))
  const endOffset = Math.max(startOffset, Math.min(end ?? startOffset, total))
  const start = locate(content, nodes, startOffset)
  const finish = locate(content, nodes, endOffset)
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  if (endOffset > startOffset) range.setEnd(finish.node, finish.offset)
  else range.collapse(true)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  const rowEl = rowFor(id, scope)
  rowEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  return true
}

export function restoreDirectedSelection(id: string, anchor: number, focus: number, scope?: CaretScope) {
  if (anchor === focus) return restoreCaret(id, anchor, anchor, scope)
  const content = contentFor(id, scope)
  if (!content) {
    return restoreNoteCaret(id, Math.min(anchor, focus), Math.max(anchor, focus), scope)
  }
  content.focus({ preventScroll: true })
  const nodes = textNodes(content)
  const total = nodes.reduce((sum, node) => sum + node.length, 0)
  const clampedAnchor = Math.max(0, Math.min(anchor, total))
  const clampedFocus = Math.max(0, Math.min(focus, total))
  const start = locate(content, nodes, clampedAnchor)
  const finish = locate(content, nodes, clampedFocus)
  const selection = window.getSelection()
  if (selection && typeof selection.setBaseAndExtent === 'function') {
    selection.setBaseAndExtent(start.node, start.offset, finish.node, finish.offset)
  } else {
    const lo = Math.min(clampedAnchor, clampedFocus)
    const hi = Math.max(clampedAnchor, clampedFocus)
    return restoreCaret(id, lo, hi, scope)
  }
  const rowEl = rowFor(id, scope)
  rowEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  return true
}

export function focusPlacementEdge(id: string, edge: 'start' | 'end' = 'start', scope?: CaretScope) {
  return edge === 'start' ? restoreCaret(id, 0, 0, scope) : restoreCaret(id, undefined, undefined, scope)
}

export function restoreNoteCaret(id: string, start?: number, end?: number, scope?: CaretScope) {
  const note = noteFor(id, scope)
  if (!note) return false
  note.focus({ preventScroll: true })
  const length = note.value.length
  const from = Math.max(0, Math.min(start ?? length, length))
  const to = Math.max(from, Math.min(end ?? from, length))
  note.setSelectionRange(from, to)
  note.scrollIntoView({ block: 'nearest' })
  return true
}

export function selectionRect() {
  const selection = window.getSelection()
  if (!selection?.rangeCount) return null
  const range = selection.getRangeAt(0)
  const rect = range.getBoundingClientRect()
  if (rect.width || rect.height) return rect
  const node = selection.anchorNode
  const element = node instanceof Element ? node : node?.parentElement
  return element?.closest<HTMLElement>('[data-testid="node-content"]')?.getBoundingClientRect() ?? null
}

function caretVisualRect(): DOMRect | null {
  const selection = window.getSelection()
  if (!selection?.rangeCount) return null
  const range = selection.getRangeAt(0)
  const rects = range.getClientRects()
  if (rects.length > 0 && (rects[0].height > 0 || rects[0].top > 0 || rects[0].bottom > 0)) {
    return rects[0]
  }
  const rect = range.getBoundingClientRect()
  if (rect.height > 0 || rect.top > 0 || rect.bottom > 0) return rect
  return null
}

export function isCaretOnVisualEdge(element: HTMLElement, edge: 'first' | 'last'): boolean {
  const elRect = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  const fontSize = parseFloat(style.fontSize) || 15
  const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.4
  const padTop = parseFloat(style.paddingTop) || 0
  const padBottom = parseFloat(style.paddingBottom) || 0
  const innerHeight = elRect.height - padTop - padBottom
  const text = element.textContent ?? ''
  const sel = selectionOffset()
  if (edge === 'first' && text.slice(0, sel.start).includes('\n')) return false
  if (edge === 'last' && text.slice(sel.end).includes('\n')) return false
  if (innerHeight <= lineHeight * 1.5) return true
  const caretRect = caretVisualRect()
  if (!caretRect) return true
  if (edge === 'first') return caretRect.top <= elRect.top + padTop + lineHeight * 0.65
  return caretRect.bottom >= elRect.bottom - padBottom - lineHeight * 0.65
}
