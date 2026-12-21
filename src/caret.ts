function escapeAttribute(value: string) {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

export function contentFor(id: string) {
  const row = document.getElementById('item-' + id)
  return row?.querySelector<HTMLElement>('[data-testid="node-content"]')
}

export function noteFor(id: string) {
  return document.querySelector<HTMLTextAreaElement>(
    `[data-testid="node-note"][data-note-placement-id="${escapeAttribute(id)}"]`,
  )
}

export function selectionOffset() {
  const selection = window.getSelection()
  if (!selection?.rangeCount || !selection.anchorNode) return { start: 0, end: 0 }
  const element = selection.anchorNode instanceof Element
    ? selection.anchorNode
    : selection.anchorNode.parentElement
  const content = element?.closest<HTMLElement>('[data-testid="node-content"]')
  if (!content || !content.contains(selection.anchorNode) || !selection.focusNode || !content.contains(selection.focusNode)) {
    return { start: 0, end: 0 }
  }
  const offset = (node: Node, at: number) => {
    const range = document.createRange()
    range.selectNodeContents(content)
    range.setEnd(node, at)
    return range.toString().length
  }
  const a = offset(selection.anchorNode, selection.anchorOffset)
  const b = offset(selection.focusNode, selection.focusOffset)
  return { start: Math.min(a, b), end: Math.max(a, b) }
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

export function restoreCaret(id: string, offset?: number, end?: number) {
  const content = contentFor(id)
  if (!content) {
    const note = noteFor(id)
    if (note) restoreNoteCaret(id, offset, end)
    return false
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
  document.getElementById('item-' + id)?.scrollIntoView({ block: 'nearest' })
  return true
}

export function restoreNoteCaret(id: string, start?: number, end?: number) {
  const note = noteFor(id)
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
