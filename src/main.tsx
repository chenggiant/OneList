import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { restoreCaret, selectionOffset } from './caret'
import { connect, saveCommand, historyCommand } from './storage'
import { type Node, type NodeId, type PlacementId, type Workspace } from './domain'
import { children, nodeMap, path, visible, type Row } from './workspace'
import { rankBetween } from './rank'
import { highlight, searchRows } from './search'

let commandQueue = Promise.resolve()
import { Brand, Icon, Landscape } from './icons'
import './board.css'

const getRoute = () => (location.hash.slice(2) || 'root-placement') as PlacementId
function PlainTextEditor({ node, onChange, onCommand }: { node: Node; onChange: (text: string) => void; onCommand: (e: KeyboardEvent<HTMLDivElement>, composing: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const text = node.text.text
  useLayoutEffect(() => {
    if (ref.current && !composing.current && ref.current.textContent !== text) ref.current.textContent = text
  }, [text])
  return <div ref={ref} className="plain-content" contentEditable role="textbox" aria-label={'Edit ' + (text || 'Untitled')} data-testid="node-content" suppressContentEditableWarning spellCheck={false}
    onCompositionStart={() => { composing.current = true }}
    onCompositionEnd={e => { composing.current = false; onChange(e.currentTarget.textContent ?? '') }}
    onInput={e => onChange(e.currentTarget.textContent ?? '')}
    onKeyDown={e => onCommand(e, composing.current)} />
}

function RichPreview({ node }: { node: Node }) {
  const marks = node.text.marks
  return <div className="rich-preview" aria-label="Formatted preview">
    {marks.length ? marks.map((mark, index) => {
      const before = node.text.text.slice(0, mark.start)
      const value = node.text.text.slice(mark.start, mark.end)
      const after = node.text.text.slice(mark.end)
      const content = mark.kind === 'bold' ? <b>{value}</b> : mark.kind === 'italic' ? <i>{value}</i> : mark.kind === 'underline' ? <u>{value}</u> : mark.kind === 'link' ? <a href={mark.href}>{value}</a> : value
      return <span key={index}>{before}{content}{after}</span>
    }) : node.text.text}
  </div>
}

function App({ db }: { db: Awaited<ReturnType<typeof connect>> }) {
  const [workspace, setWorkspace] = useState<Workspace>(db.initial)
  const current = useRef(workspace)
  current.current = workspace
  const [rootId, setRootId] = useState<PlacementId>(getRoute())
  const [pendingCaret, setPendingCaret] = useState<{ placementId: PlacementId; start?: number; end?: number } | null>(null)
  const [error, setError] = useState('')
  const [openNotes, setOpenNotes] = useState<Set<PlacementId>>(new Set())
  const [query, setQuery] = useState('')
  const nodes = useMemo(() => nodeMap(workspace), [workspace])
  const root = rootId === 'root-placement' ? workspace.rootPlacementId : rootId
  const rows = visible(workspace, root)
  const filtered = query.trim() ? searchRows(workspace, root, query) : { rows, hits: new Set<string>() }
  const displayRows = query.trim() ? filtered.rows : rows
  const rootNode = root === workspace.rootPlacementId ? null : nodes.get(workspace.placements.find(p => p.id === root)?.nodeId as NodeId)

  async function commit(command: Parameters<typeof saveCommand>[0], caret?: { placementId: PlacementId; start?: number; end?: number }) {
    const run = commandQueue.then(() => commitNow(command, caret))
    commandQueue = run.then(() => undefined, () => undefined)
    return run
  }

  async function commitNow(command: Parameters<typeof saveCommand>[0], caret?: { placementId: PlacementId; start?: number; end?: number }) {
    try {
      const result = await saveCommand(command, caret ? { placementId: caret.placementId, start: caret.start ?? 0, end: caret.end ?? caret.start ?? 0 } : { placementId: null, start: 0, end: 0 })
      current.current = result.snapshot
      setWorkspace(result.snapshot)
      const nextPlacement = result.cursor.placementId
      if (nextPlacement) setPendingCaret({ placementId: nextPlacement, start: result.cursor.start, end: result.cursor.end })
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Command failed')
    }
  }

  useLayoutEffect(() => {
    if (!pendingCaret) return
    setPendingCaret(null)
    restoreCaret(pendingCaret.placementId, pendingCaret.start, pendingCaret.end)
  }, [workspace, pendingCaret])

  useLayoutEffect(() => {
    const note = document.querySelector<HTMLTextAreaElement>(`[data-testid="node-note"][data-note-placement-id="${Array.from(openNotes).at(-1) ?? ''}"]`)
    if (note && document.activeElement !== note) note.focus()
  }, [openNotes])

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || !(event.metaKey || event.ctrlKey)) return
      if (event.key.toLowerCase() === 'z') {
        event.preventDefault()
        void applyHistory(event.shiftKey)
      }
      if (event.key.toLowerCase() === 'y') {
        event.preventDefault()
        void applyHistory(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  async function applyHistory(redo: boolean) {
    const result = await historyCommand(redo ? 'redo' : 'undo')
    current.current = result.snapshot
    setWorkspace(result.snapshot)
    if (result.cursor.placementId) setPendingCaret({ placementId: result.cursor.placementId, start: result.cursor.start, end: result.cursor.end })
  }

  function go(id: PlacementId) {
    location.hash = '/' + id
    setRootId(id)
  }

  function editNote(node: Node, text: string) {
    const placementId = workspace.placements.find(p => p.nodeId === node.id)?.id
    void commit({ op: 'editNote', nodeId: node.id, note: { ...node.note, text }, placementId }, placementId ? { placementId, start: text.length, end: text.length } : undefined)
  }

  function editText(node: Node, text: string) {
    const placementId = workspace.placements.find(p => p.nodeId === node.id)?.id
    const caret = placementId ? { placementId, start: selectionOffset().end, end: selectionOffset().end } : undefined
    void commit({ op: 'editText', nodeId: node.id, text: { ...node.text, text }, placementId }, caret)
  }

  function addChild(parentId: PlacementId) {
    void commit({ op: 'createPlacement', parentPlacementId: parentId, rank: 'z' }, { placementId: parentId, start: 0 })
  }


  function toggleMirror(row: Row) {
    const occurrences = workspace.placements.filter(p => p.nodeId === row.node.id)
    if (occurrences.length > 1) void commit({ op: 'detachMirror', placementId: row.placement.id }, { placementId: row.placement.id, start: 0 })
    else void commit({ op: 'createMirror', nodeId: row.node.id, parentPlacementId: workspace.rootPlacementId, rank: 'z' }, { placementId: row.placement.id, start: 0 })
  }

  function toggleBoard() {
    if (!rootNode) return
    void commit({ op: 'setLayoutMode', nodeId: rootNode.id, layoutMode: rootNode.layoutMode === 'board' ? 'list' : 'board' }, { placementId: root, start: 0 })
  }



  function rowCommand(e: KeyboardEvent<HTMLDivElement>, row: Row, composing: boolean) {
    if (composing || e.nativeEvent.isComposing || e.keyCode === 229) return
    const { placement, node } = row
    const selection = selectionOffset()
    if ((e.metaKey || e.ctrlKey) && ['b', 'i', 'u'].includes(e.key.toLowerCase())) {
      e.preventDefault()
      if (selection.start === selection.end) return
      const kind = e.key.toLowerCase() === 'b' ? 'bold' : e.key.toLowerCase() === 'i' ? 'italic' : 'underline'
      const marks = [...node.text.marks, { kind, start: selection.start, end: selection.end } as const]
      void commit({ op: 'editText', nodeId: node.id, text: { ...node.text, marks }, placementId: placement.id }, { placementId: placement.id, start: selection.start, end: selection.end })
      return
    }
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault()
      setOpenNotes(previous => new Set(previous).add(placement.id))
      document.querySelector<HTMLTextAreaElement>(`[data-testid="node-note"][data-note-placement-id="${placement.id}"]`)?.focus()
      return
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      void commit({ op: 'toggleCompleted', nodeId: node.id }, { placementId: placement.id, start: selection.start, end: selection.start })
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      const offset = selection.start
      const text = e.currentTarget.textContent ?? node.text.text
      const hasChildren = children(workspace, placement.id).length > 0
      const atEnd = offset === text.length
      const parentId = placement.collapsed || !hasChildren || !atEnd ? placement.parentPlacementId ?? workspace.rootPlacementId : placement.id
      const siblings = children(workspace, parentId)
      const index = siblings.findIndex(p => p.id === placement.id)
      const before = parentId === placement.id ? undefined : siblings[index]?.rank
      const after = parentId === placement.id ? siblings[0]?.rank : siblings[index + 1]?.rank
      const rank = rankBetween(before, after)
      const newPlacementId = `p_local_${crypto.randomUUID()}` as PlacementId
      const newNodeId = `n_local_${crypto.randomUUID()}` as NodeId
      const optimistic = structuredClone(workspace)
      optimistic.nodes.push({ id: newNodeId, text: { text: text.slice(offset), marks: [] }, note: { text: '', marks: [] }, completedAt: null, layoutMode: 'list' })
      optimistic.placements.push({ id: newPlacementId, parentPlacementId: parentId, nodeId: newNodeId, childEdgeId: null, kind: 'mirror', rank, collapsed: false })
      current.current = optimistic
      setWorkspace(optimistic)
      setPendingCaret({ placementId: newPlacementId, start: 0, end: 0 })
      void commit({ op: 'splitPlacement', placementId: placement.id, offset, parentPlacementId: parentId, rank, newNodeId, newPlacementId })
      return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      const parentId = placement.parentPlacementId ?? workspace.rootPlacementId
      const siblings = children(workspace, parentId)
      const index = siblings.findIndex(p => p.id === placement.id)
      const previous = siblings[index - 1]
      if (!e.shiftKey && previous) {
        void commit({ op: 'movePlacement', placementId: placement.id, parentPlacementId: previous.id, rank: 'z' }, { placementId: placement.id, start: selection.start })
      } else if (e.shiftKey) {
        const grandparent = workspace.placements.find(p => p.id === parentId)?.parentPlacementId
        if (grandparent) void commit({ op: 'movePlacement', placementId: placement.id, parentPlacementId: grandparent, rank: 'z' }, { placementId: placement.id, start: selection.start })
      }
      return
    }
    if (e.key === 'Backspace' && selection.start === 0 && selection.end === 0) {
      e.preventDefault()
      const siblings = displayRows
      const index = siblings.findIndex(r => r.placement.id === placement.id)
      const previous = siblings[index - 1]
      if (previous && !node.text.text && children(workspace, placement.id).length === 0) {
        void commit({ op: 'deletePlacement', placementId: placement.id }, { placementId: previous.placement.id, start: previous.node.text.text.length })
      }
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const index = displayRows.findIndex(r => r.placement.id === placement.id)
      const next = displayRows[index + (e.key === 'ArrowDown' ? 1 : -1)]
      if (next) {
        e.preventDefault()
        restoreCaret(next.placement.id, selection.start)
      }
    }
  }

  return <div className="app open">
    <aside><header><Brand />LoomTree</header><button title="Workspace" onClick={() => go(workspace.rootPlacementId)}><Icon name="home" size={18} /> Home</button></aside>
    <main data-testid="outliner-root" data-root-placement-id={root}>
      <div className="toolbar">
        <input data-testid="search-input" type="search" aria-label="Search" placeholder="Search" value={query} onChange={e => setQuery(e.target.value)} />
        {rootNode && <button title="Toggle Board" onClick={toggleBoard}>{rootNode.layoutMode === 'board' ? 'List' : 'Board'}</button>}
        <nav data-testid="breadcrumbs" aria-label="Breadcrumbs">
          <a href="#/root-placement" data-testid="breadcrumb-item" data-placement-id={workspace.rootPlacementId} onClick={e => { e.preventDefault(); go(workspace.rootPlacementId) }}><Icon name="home" size={15} />Home</a>
          {root !== workspace.rootPlacementId && path(workspace, root).map(id => <span key={id}><Icon name="right" size={12} /><a href={'#/' + id} data-testid="breadcrumb-item" data-placement-id={id} onClick={e => { e.preventDefault(); go(id) }}>{nodes.get(workspace.placements.find(p => p.id === id)?.nodeId as NodeId)?.text.text || 'Untitled'}</a></span>)}
        </nav>
      </div>
      {error && <div role="alert">{error}</div>}
      <article>
        {root === workspace.rootPlacementId && <Landscape />}
        {rootNode && <h1>{rootNode.text.text || 'Untitled'}</h1>}
        <div className={rootNode?.layoutMode === 'board' ? 'outline board' : 'outline'}>
          {displayRows.map(row => <div className={'row' + (row.node.completedAt ? ' done' : '')} key={row.placement.id} id={'item-' + row.placement.id} data-testid="node-row" data-placement-id={row.placement.id} data-node-id={row.node.id} data-depth={row.depth} data-collapsed={row.placement.collapsed}>
            <div className="line" style={{ marginLeft: row.depth * 30 }}>
              {children(workspace, row.placement.id).length ? <button className="expand" data-testid="node-toggle" aria-label="Toggle collapse" onClick={() => void commit({ op: 'setCollapsed', placementId: row.placement.id, value: !row.placement.collapsed })}><Icon name={row.placement.collapsed ? 'right' : 'down'} size={14} /></button> : <span className="expand" />}
              <a className="dot" href={'#/' + row.placement.id} data-testid="node-bullet" aria-label="Zoom" onClick={e => { e.preventDefault(); go(row.placement.id) }}><i /></a>
              <button title={workspace.placements.filter(p => p.nodeId === row.node.id).length > 1 ? 'Detach Mirror' : 'Mirror'} onClick={() => toggleMirror(row)}>{workspace.placements.filter(p => p.nodeId === row.node.id).length > 1 ? 'Detach' : 'Mirror'}</button>
              <div className="body"><PlainTextEditor node={row.node} onChange={text => editText(row.node, text)} onCommand={(e, composing) => rowCommand(e, row, composing)} />
                {(row.node.note.text || openNotes.has(row.placement.id)) && <textarea data-testid="node-note" data-note-placement-id={row.placement.id} aria-label="Edit note" value={row.node.note.text} onChange={e => editNote(row.node, e.target.value)} />}
                {query.trim() && filtered.hits.has(row.placement.id) && <div className="search-preview">{highlight(row.node.text.text, query).map((part, index) => part.hit ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>)}</div>}
                {row.node.text.marks.length > 0 && <RichPreview node={row.node} />}
              </div>
            </div>
          </div>)}
        </div>
        <button onClick={() => addChild(root)}><Icon name="plus" size={17} /> Add bullet</button>
      </article>
    </main>
  </div>
}

const mount = createRoot(document.getElementById('root')!)
connect().then(db => mount.render(<App db={db} />)).catch(e => mount.render(<article><h1>Storage unavailable</h1><p>{String(e)}</p></article>))
