export function contentFor(id: string) {
  const row = document.getElementById('item-' + id)
  return row?.querySelector<HTMLElement>('[data-testid="node-content"]')
}

export function selectionOffset() {
  const selection = window.getSelection()
  if (!selection?.rangeCount || !selection.anchorNode) return { start: 0, end: 0 }
  const element = selection.anchorNode instanceof Element
    ? selection.anchorNode
    : selection.anchorNode.parentElement
  const content = element?.closest('[data-testid="node-content"]')
  if (!content?.contains(selection.anchorNode) || !content.contains(selection.focusNode)) {
    return { start: 0, end: 0 }
  }
  const offset = (node: Node, at: number) => {
    const range = document.createRange()
    range.selectNodeContents(content)
    range.setEnd(node, at)
    return range.toString().length
  }
  const a = offset(selection.anchorNode, selection.anchorOffset)
  const b = offset(selection.focusNode!, selection.focusOffset)
  return { start: Math.min(a, b), end: Math.max(a, b) }
}

export function restoreCaret(id: string, offset?: number, end?: number) {
  const content = contentFor(id)
  if (!content) {
    document.getElementById('item-' + id)?.querySelector<HTMLElement>('.cm-content')?.focus()
    return
  }
  content.focus({ preventScroll: true })
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
  const length = nodes.reduce((sum, node) => sum + node.length, 0)
  let remaining = Math.max(0, Math.min(offset ?? length, length))
  const range = document.createRange()
  if (!nodes.length) range.setStart(content, 0)
  else {
    let node = nodes[nodes.length - 1]
    for (const candidate of nodes) {
      node = candidate
      if (remaining <= candidate.length) break
      remaining -= candidate.length
    }
    range.setStart(node, remaining)
  }
  const startNode = range.startContainer
  const startOffset = range.startOffset
  if (end !== undefined && end !== offset) {
    remaining = Math.max(0, Math.min(end, length))
    if (!nodes.length) range.setStart(content, 0)
    else {
      let node = nodes[nodes.length - 1]
      for (const candidate of nodes) {
        node = candidate
        if (remaining <= candidate.length) break
        remaining -= candidate.length
      }
      range.setStart(node, remaining)
    }
    range.collapse(true)
    range.setEnd(startNode, startOffset)
  } else range.collapse(true)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  document.getElementById('item-' + id)?.scrollIntoView({ block: 'nearest' })
}
