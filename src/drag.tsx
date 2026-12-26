import type { PointerEvent as ReactPointerEvent } from 'react'
import type { NodeId, Placement, PlacementId, Workspace } from './domain'
import { selectionOffset } from './caret'
import { rankBetween } from './rank'

export type DragKind = 'row' | 'card'
export type DropPosition = 'before' | 'after' | 'inside' | 'end'
export type DropTarget = {
  kind: 'row' | 'card' | 'column' | 'sidebar' | 'breadcrumb'
  placementId: PlacementId
  position: DropPosition
  indentDelta?: -1 | 0 | 1
  mirror?: boolean
}
export type DragSelection = { start: number; end: number }
export type ResolvedMove = {
  parentPlacementId: PlacementId
  rank: string
  mirror?: boolean
}

const byRank = (a: Placement, b: Placement) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0)
const INDENT_THRESHOLD_PX = 28
const HOVER_EXPAND_DELAY_MS = 500

function sortedChildren(workspace: Workspace, parentId: PlacementId): Placement[] {
  return workspace.placements.filter(placement => placement.parentPlacementId === parentId).sort(byRank)
}

function hasInvalidParent(workspace: Workspace, movingId: PlacementId, parentId: PlacementId): boolean {
  if (parentId === movingId) return true
  const placements = new Map(workspace.placements.map(placement => [placement.id, placement]))
  const seen = new Set<PlacementId>()
  let current = placements.get(parentId)
  while (current && !seen.has(current.id)) {
    if (current.id === movingId) return true
    seen.add(current.id)
    current = current.parentPlacementId ? placements.get(current.parentPlacementId) : undefined
  }
  const movingNodeId = placements.get(movingId)?.nodeId
  const parentNodeId = placements.get(parentId)?.nodeId
  if (!movingNodeId || !parentNodeId) return false
  if (movingNodeId === parentNodeId) return true
  const childrenByNode = new Map<NodeId, NodeId[]>()
  for (const edge of workspace.edges) {
    const list = childrenByNode.get(edge.parentNodeId)
    if (list) list.push(edge.childNodeId)
    else childrenByNode.set(edge.parentNodeId, [edge.childNodeId])
  }
  const visited = new Set<NodeId>([movingNodeId])
  const stack: NodeId[] = [movingNodeId]
  while (stack.length) {
    const nodeId = stack.pop()!
    for (const childId of childrenByNode.get(nodeId) ?? []) {
      if (childId === parentNodeId) return true
      if (visited.has(childId)) continue
      visited.add(childId)
      stack.push(childId)
    }
  }
  return false
}

function siblingMove(
  workspace: Workspace,
  movingId: PlacementId,
  target: Placement,
  position: 'before' | 'after',
  mirror = false,
): ResolvedMove | null {
  const parentId = target.parentPlacementId
  if (!parentId || hasInvalidParent(workspace, movingId, parentId)) return null
  const siblings = sortedChildren(workspace, parentId)
  const movingIndex = siblings.findIndex(placement => placement.id === movingId)
  const targetIndex = siblings.findIndex(placement => placement.id === target.id)
  if (targetIndex < 0) return null
  if (!mirror && movingIndex >= 0) {
    if (position === 'before' && movingIndex === targetIndex - 1) return null
    if (position === 'after' && movingIndex === targetIndex + 1) return null
  }
  const pool = mirror ? siblings : siblings.filter(placement => placement.id !== movingId)
  const index = pool.findIndex(placement => placement.id === target.id)
  const before = position === 'before' ? pool[index - 1]?.rank : target.rank
  const after = position === 'before' ? target.rank : pool[index + 1]?.rank
  return {
    parentPlacementId: parentId,
    rank: rankBetween(before, after),
    ...(mirror ? { mirror: true } : {}),
  }
}

function childMove(
  workspace: Workspace,
  movingId: PlacementId,
  parentId: PlacementId,
  mirror = false,
): ResolvedMove | null {
  if (hasInvalidParent(workspace, movingId, parentId)) return null
  const current = sortedChildren(workspace, parentId)
  if (!mirror) {
    const moving = current.find(placement => placement.id === movingId)
    if (moving && current[current.length - 1]?.id === movingId) return null
  }
  const last = (mirror ? current : current.filter(placement => placement.id !== movingId)).at(-1)
  return {
    parentPlacementId: parentId,
    rank: rankBetween(last?.rank, undefined),
    ...(mirror ? { mirror: true } : {}),
  }
}

export function resolveDrop(workspace: Workspace, movingId: PlacementId, target: DropTarget): ResolvedMove | null {
  const mirror = Boolean(target.mirror)
  if (target.placementId === movingId) return null
  if (!workspace.placements.some(placement => placement.id === movingId)) return null
  if (target.kind === 'column' || target.kind === 'breadcrumb') {
    if (!workspace.placements.some(placement => placement.id === target.placementId)) return null
    return childMove(workspace, movingId, target.placementId, mirror)
  }
  const targetPlacement = workspace.placements.find(placement => placement.id === target.placementId)
  if (!targetPlacement) return null
  if (target.kind === 'sidebar') {
    if (target.position === 'inside' || target.position === 'end' || targetPlacement.kind === 'root') {
      return childMove(workspace, movingId, target.placementId, mirror)
    }
    return siblingMove(workspace, movingId, targetPlacement, target.position, mirror)
  }
  if (target.kind === 'row' && target.position === 'after' && target.indentDelta === -1) {
    const parentPlacement = targetPlacement.parentPlacementId
      ? workspace.placements.find(placement => placement.id === targetPlacement.parentPlacementId)
      : undefined
    if (parentPlacement && parentPlacement.parentPlacementId) {
      const outdented = siblingMove(workspace, movingId, parentPlacement, 'after', mirror)
      if (outdented) return outdented
    }
  }
  if (target.position === 'before' || target.position === 'after') {
    return siblingMove(workspace, movingId, targetPlacement, target.position, mirror)
  }
  if (target.kind === 'row' && target.position === 'inside') {
    return childMove(workspace, movingId, target.placementId, mirror)
  }
  return null
}

export function captureSelectionFor(placementId: PlacementId): DragSelection {
  const active = document.activeElement
  const row = active instanceof Element ? active.closest<HTMLElement>('[data-placement-id]') : null
  if (!row || row.getAttribute('data-placement-id') !== placementId) return { start: 0, end: 0 }
  return selectionOffset()
}

type Hit = { target: DropTarget; element: HTMLElement }

function findDropTarget(kind: DragKind, x: number, y: number, startX: number, mirror: boolean): Hit | null {
  const hit = document.elementFromPoint(x, y)
  if (!(hit instanceof Element)) return null
  if (kind === 'row') {
    const sidebar = hit.closest<HTMLElement>('[data-sidebar-placement-id]')
    const sidebarId = sidebar?.dataset.sidebarPlacementId as PlacementId | undefined
    if (sidebar && sidebarId) {
      const rect = sidebar.getBoundingClientRect()
      const ratio = rect.height ? (y - rect.top) / rect.height : 0.5
      const isRoot = sidebarId === 'home' || sidebar.dataset.sidebarRoot === 'true'
      const position: DropPosition = isRoot
        ? 'inside'
        : ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside'
      return {
        element: sidebar,
        target: { kind: 'sidebar', placementId: sidebarId, position, ...(mirror ? { mirror: true } : {}) },
      }
    }

    const crumb = hit.closest<HTMLElement>('[data-testid="breadcrumb-item"]')
    const crumbId = crumb?.dataset.placementId as PlacementId | undefined
    if (crumb && crumbId) {
      return {
        element: crumb,
        target: { kind: 'breadcrumb', placementId: crumbId, position: 'inside', ...(mirror ? { mirror: true } : {}) },
      }
    }

    const row = hit.closest<HTMLElement>('[data-drag-kind="row"]')
    const id = row?.dataset.dragId as PlacementId | undefined
    if (!row || !id) return null
    const line = row.querySelector<HTMLElement>(':scope > .line') ?? row
    const rect = line.getBoundingClientRect()
    const ratio = rect.height ? (y - rect.top) / rect.height : 0.5
    let position: DropPosition = ratio < 0.28 ? 'before' : ratio > 0.72 ? 'after' : 'inside'
    let indentDelta: -1 | 0 | 1 = 0
    const deltaX = x - startX
    if (position === 'after') {
      if (deltaX > INDENT_THRESHOLD_PX) {
        position = 'inside'
        indentDelta = 1
      } else if (deltaX < -INDENT_THRESHOLD_PX) {
        indentDelta = -1
      }
    } else if (position === 'inside' && deltaX < -INDENT_THRESHOLD_PX) {
      position = 'after'
      indentDelta = -1
    }
    return {
      element: row,
      target: {
        kind: 'row',
        placementId: id,
        position,
        indentDelta,
        ...(mirror ? { mirror: true } : {}),
      },
    }
  }
  const card = hit.closest<HTMLElement>('[data-drag-kind="card"]')
  const cardId = card?.dataset.dragId as PlacementId | undefined
  if (card && cardId) {
    const rect = card.getBoundingClientRect()
    const position = y < rect.top + rect.height / 2 ? 'before' : 'after'
    return {
      element: card,
      target: { kind: 'card', placementId: cardId, position, ...(mirror ? { mirror: true } : {}) },
    }
  }
  const column = hit.closest<HTMLElement>('[data-drag-kind="column"]')
  const columnId = column?.dataset.dragId as PlacementId | undefined
  if (column && columnId) {
    return {
      element: column,
      target: { kind: 'column', placementId: columnId, position: 'end', ...(mirror ? { mirror: true } : {}) },
    }
  }
  return null
}

export function beginPointerDrag(options: {
  kind: DragKind
  placementId: PlacementId
  source: HTMLElement
  event: ReactPointerEvent
  thresholdPx?: number
  onDragActivated?: () => void
  onEnd?: (dropped: boolean) => void
  onHoverCollapsed?: (placementId: PlacementId) => void
  getMove: (target: DropTarget) => ResolvedMove | null
  onDrop: (move: ResolvedMove, selection: DragSelection) => void
}): void {
  const { kind, placementId, source, event, thresholdPx = 0, onDragActivated, onEnd, onHoverCollapsed, getMove, onDrop } = options
  if (event.button !== 0) return
  const selection = captureSelectionFor(placementId)
  const pointerId = event.pointerId
  const startX = event.clientX
  const startY = event.clientY
  const rect = source.getBoundingClientRect()
  const offsetX = startX - rect.left
  const offsetY = startY - rect.top

  let activated = thresholdPx <= 0
  let preview: HTMLElement | null = null
  let lastX = startX
  let lastY = startY
  let shiftHeld = event.shiftKey

  function mountPreview() {
    const clone = source.cloneNode(true) as HTMLElement
    for (const element of [clone, ...clone.querySelectorAll<HTMLElement>('*')]) {
      for (const attribute of [
        'id',
        'data-testid',
        'data-placement-id',
        'data-node-id',
        'data-depth',
        'data-collapsed',
        'data-drag-kind',
        'data-drag-id',
        'data-drop',
        'data-drop-indent',
        'data-drop-mirror',
        'data-dragging',
        'contenteditable',
        'role',
        'tabindex',
      ]) element.removeAttribute(attribute)
    }
    clone.classList.add('drag-preview')
    clone.setAttribute('aria-hidden', 'true')
    if (shiftHeld) clone.setAttribute('data-mirror', 'true')
    clone.style.position = 'fixed'
    clone.style.left = '0'
    clone.style.top = '0'
    clone.style.width = `${rect.width}px`
    clone.style.margin = '0'
    clone.style.pointerEvents = 'none'
    clone.style.transition = 'none'
    clone.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`
    document.body.appendChild(clone)
    source.setAttribute('data-dragging', 'true')
    preview = clone
  }

  if (activated) {
    event.preventDefault()
    event.stopPropagation()
    mountPreview()
  }

  let finished = false
  let currentKey = ''
  let currentElement: HTMLElement | null = null
  let currentMove: ResolvedMove | null = null
  let hoverExpandId: PlacementId | null = null
  let hoverExpandTimer: number | null = null

  function clearHoverTimer() {
    if (hoverExpandTimer !== null) {
      window.clearTimeout(hoverExpandTimer)
      hoverExpandTimer = null
    }
    hoverExpandId = null
  }

  function clearHighlight() {
    if (currentElement) {
      currentElement.removeAttribute('data-drop')
      currentElement.removeAttribute('data-drop-indent')
      currentElement.removeAttribute('data-drop-mirror')
    }
    currentElement = null
  }

  function clearTarget() {
    currentKey = ''
    currentMove = null
    clearHighlight()
    clearHoverTimer()
  }

  function updateHoverExpand(hit: Hit | null) {
    if (!onHoverCollapsed || !hit) {
      clearHoverTimer()
      return
    }
    const isCollapsed = hit.element.getAttribute('data-collapsed') === 'true'
    if (!isCollapsed) {
      clearHoverTimer()
      return
    }
    if (hoverExpandId === hit.target.placementId) return
    clearHoverTimer()
    hoverExpandId = hit.target.placementId
    hoverExpandTimer = window.setTimeout(() => {
      const targetId = hoverExpandId
      hoverExpandTimer = null
      if (!finished && targetId) onHoverCollapsed(targetId)
    }, HOVER_EXPAND_DELAY_MS)
  }

  function evaluateTargetAt(x: number, y: number, mirror: boolean) {
    if (preview) {
      if (mirror) preview.setAttribute('data-mirror', 'true')
      else preview.removeAttribute('data-mirror')
    }
    const hit = findDropTarget(kind, x, y, startX, mirror)
    updateHoverExpand(hit)
    if (!hit) {
      if (currentKey) clearTarget()
      return
    }
    const key = `${hit.target.kind}:${hit.target.placementId}:${hit.target.position}:${hit.target.indentDelta ?? 0}:${mirror ? 1 : 0}`
    if (key === currentKey) return
    const move = getMove(hit.target)
    if (!move) {
      clearTarget()
      return
    }
    clearHighlight()
    currentElement = hit.element
    currentElement.setAttribute('data-drop', hit.target.position === 'end' ? 'end' : hit.target.position)
    if (hit.target.indentDelta === 1) currentElement.setAttribute('data-drop-indent', 'in')
    else if (hit.target.indentDelta === -1) currentElement.setAttribute('data-drop-indent', 'out')
    if (mirror) currentElement.setAttribute('data-drop-mirror', 'true')
    currentKey = key
    currentMove = mirror ? { ...move, mirror: true } : move
  }

  function cleanup() {
    window.removeEventListener('pointermove', onMove, true)
    window.removeEventListener('pointerup', onUp, true)
    window.removeEventListener('pointercancel', onCancel, true)
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('keyup', onKeyUp, true)
    window.removeEventListener('blur', onCancel)
    clearHoverTimer()
    preview?.remove()
    preview = null
    source.removeAttribute('data-dragging')
    clearHighlight()
  }

  function finish(drop: boolean) {
    if (finished) return
    finished = true
    cleanup()
    const didDrop = Boolean(drop && activated && currentMove)
    if (didDrop && currentMove) onDrop(currentMove, selection)
    onEnd?.(didDrop)
  }

  function onMove(moveEvent: PointerEvent) {
    if (moveEvent.pointerId !== pointerId) return
    lastX = moveEvent.clientX
    lastY = moveEvent.clientY
    shiftHeld = moveEvent.shiftKey
    if (!activated) {
      const dist = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY)
      if (dist < thresholdPx) return
      activated = true
      onDragActivated?.()
      mountPreview()
    }
    moveEvent.preventDefault()
    if (preview) {
      preview.style.transform = `translate3d(${moveEvent.clientX - offsetX}px, ${moveEvent.clientY - offsetY}px, 0)`
    }
    const edgeThreshold = 56
    if (moveEvent.clientY < edgeThreshold) {
      const scroller = source.closest<HTMLElement>('main')
      if (scroller) scroller.scrollTop -= 12
      else window.scrollBy(0, -12)
    } else if (moveEvent.clientY > window.innerHeight - edgeThreshold) {
      const scroller = source.closest<HTMLElement>('main')
      if (scroller) scroller.scrollTop += 12
      else window.scrollBy(0, 12)
    }
    evaluateTargetAt(moveEvent.clientX, moveEvent.clientY, shiftHeld)
  }

  function onUp(upEvent: PointerEvent) {
    if (upEvent.pointerId !== pointerId) return
    if (activated) {
      upEvent.preventDefault()
      if (upEvent.shiftKey !== shiftHeld) {
        shiftHeld = upEvent.shiftKey
        evaluateTargetAt(upEvent.clientX, upEvent.clientY, shiftHeld)
      }
    }
    finish(true)
  }

  function onCancel(cancelEvent?: PointerEvent | Event) {
    if (cancelEvent instanceof PointerEvent && cancelEvent.pointerId !== pointerId) return
    finish(false)
  }

  function onKeyDown(keyEvent: KeyboardEvent) {
    if (keyEvent.key === 'Escape') {
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      finish(false)
      return
    }
    if (keyEvent.key === 'Shift' && activated && !shiftHeld) {
      shiftHeld = true
      evaluateTargetAt(lastX, lastY, true)
    }
  }

  function onKeyUp(keyEvent: KeyboardEvent) {
    if (keyEvent.key === 'Shift' && activated && shiftHeld) {
      shiftHeld = false
      evaluateTargetAt(lastX, lastY, false)
    }
  }

  window.addEventListener('pointermove', onMove, { capture: true, passive: false })
  window.addEventListener('pointerup', onUp, true)
  window.addEventListener('pointercancel', onCancel, true)
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('keyup', onKeyUp, true)
  window.addEventListener('blur', onCancel)
}

export function DragHandle({
  onPointerDown,
  label = 'Drag to move',
}: {
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void
  label?: string
}) {
  return (
    <button
      type="button"
      className="drag-handle"
      data-testid="drag-handle"
      aria-label={label}
      title={label}
      draggable={false}
      onPointerDown={onPointerDown}
      onClick={event => event.preventDefault()}
    >
      ⋮⋮
    </button>
  )
}
