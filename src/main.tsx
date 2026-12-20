import {
  useEffect,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { createRoot } from 'react-dom/client'
import { restoreCaret, selectionOffset } from './caret'
import {
  capture,
  create,
  indexTree,
  insert,
  label,
  language,
  matches,
  move,
  paste,
  path,
  remove,
  restore,
  shift,
  starter,
  validate,
  visible,
  type Item,
  type Outline,
} from './tree.ts'
import { connect, download } from './storage'
import { Brand, Icon, Landscape, type Glyph } from './icons'
import { Code } from './Code'
import { Find, Help, Modal, Quick } from './dialogs'

type Session = Awaited<ReturnType<typeof connect>>
type Sheet =
  | 'Quick add'
  | 'Search'
  | 'Keyboard shortcuts'
  | 'Move to'
  | 'Choose inbox'
  | 'Restore backup'
  | 'Remove examples'
const special = ['today', 'trash']
const getRoute = () => location.hash.slice(2) || 'home'
const glyphs: Record<string, Glyph> = {
  home: 'home',
  projects: 'folder',
  areas: 'layers',
  resources: 'book',
  archive: 'archive',
  today: 'sun',
  trash: 'trash',
}
const cmd = (e: { metaKey: boolean; ctrlKey: boolean }) => e.metaKey || e.ctrlKey
const byId = (id: string) => document.getElementById('item-' + id)

function PlainTextEditor({
  node,
  heading = false,
  change,
  command,
  pasteText,
}: {
  node: Item
  heading?: boolean
  change: (id: string, text: string) => void
  command: (e: KeyboardEvent<HTMLElement>, node: Item, composing: boolean) => void
  pasteText: (e: ClipboardEvent<HTMLElement>, node: Item, start: number, end: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const latestText = useRef(node.text)
  latestText.current = node.text
  useLayoutEffect(() => {
    if (ref.current && !composing.current && ref.current.textContent !== node.text) {
      ref.current.textContent = node.text
    }
  }, [node.text])
  const setHost = useCallback((element: HTMLDivElement | null) => {
    ref.current = element
    if (element) element.textContent = latestText.current
  }, [])
  return (
    <div
      ref={setHost}
      className={heading ? 'heading' : 'plain-content'}
      contentEditable
      role="textbox"
      aria-label={heading ? 'Page title' : 'Edit ' + label(node)}
      data-testid="node-content"
      data-placeholder={heading ? 'Untitled' : 'Type something…'}
      spellCheck={false}
      suppressContentEditableWarning
      onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={(e) => {
        composing.current = false
        change(node.id, e.currentTarget.textContent ?? '')
      }}
      onInput={(e) => change(node.id, e.currentTarget.textContent ?? '')}
      onKeyDown={(e) => command(e, node, composing.current)}
      onPaste={(e) => {
        const raw = e.clipboardData.getData('text/plain')
        if (!raw.includes('\n') && !raw.startsWith('```')) return
        e.preventDefault()
        const { start, end } = selectionOffset()
        pasteText(e, node, start, end)
      }}
    />
  )
}

function App({ db }: { db: Session }) {
  const [t, setTree] = useState(db.initial),
    current = useRef(t)
  const [route, setRoute] = useState(getRoute)
  const [side, setSide] = useState(innerWidth > 760)
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [filter, setFilter] = useState('')
  const [target, setTarget] = useState('')
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [message, setMessage] = useState(''),
    timer = useRef(0)
  const [status, setStatus] = useState('Saved locally'),
    [error, setError] = useState('')
  const [incoming, setIncoming] = useState<Outline>()
  const startClean = !!menu && JSON.stringify(t) === JSON.stringify(starter())
  const scroll = useRef<HTMLElement>(null),
    file = useRef<HTMLInputElement>(null)
  const { ids, parent } = useMemo(() => indexTree(t), [t])
  // Resolve the parent by ID so a moved result can still be shown in context.
  const hit = route.startsWith('locate/') ? route.slice('locate/'.length) : ''
  const root = parent.get(hit) ?? (parent.has(route) ? route : 'home'),
    page = special.includes(route) ? route : root
  const title = page === 'today' ? 'Today' : page === 'trash' ? 'Trash' : label(t.nodes[root])
  const trail = path(parent, root)
  const rows = visible(t, root, hit)
  const today = ids.filter(
    (id) =>
      id !== 'home' && matches(t.nodes[id], '#today') && !path(parent, id).some((x) => t.nodes[x].done),
  )
  const groups = new Map<string, string[]>()
  for (const id of today) {
    const p = parent.get(id)!
    if (!groups.has(p)) groups.set(p, [])
    groups.get(p)!.push(id)
  }
  const stars = ids.filter((id) => t.nodes[id].star)
  const past = useRef<Outline[]>([]),
    future = useRef<Outline[]>([])
  const batch = useRef({ id: '', time: 0 })
  const pending = useRef(0)
  const positions = useRef(new Map<string, number>())
  const pendingCaret = useRef<{ id: string; offset?: number; end?: number } | undefined>(undefined)
  const anchor = useRef<
    { id: string; start: number; end: number; scroll: number } | undefined
  >(undefined)
  const [selected, setSelected] = useState('')
  function notify(text: string) {
    setMessage(text)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setMessage(''), 2400)
  }
  function persist(next: Outline) {
    current.current = next
    setTree(next)
    const ticket = ++pending.current
    setStatus('Saving…')
    db.save(next)
      .then(() => {
        if (ticket === pending.current) {
          setStatus('Saved locally')
          setError('')
        }
      })
      .catch((e) => {
        if (ticket === pending.current) {
          setError(e.message)
          setStatus('Unsaved changes')
        }
      })
  }
  function commit(next: Outline, typing = '') {
    const now = Date.now()
    if (!typing || typing !== batch.current.id || now - batch.current.time > 700) {
      past.current.push(current.current)
      if (past.current.length > 100) past.current.shift()
    }
    batch.current = { id: typing, time: now }
    future.current = []
    persist(next)
  }
  function edit(fn: (draft: Outline) => unknown) {
    const draft = structuredClone(current.current)
    if (fn(draft) !== false) commit(draft)
  }
  function update(id: string, props: Partial<Item>, typing = false) {
    const state = current.current
    commit(
      { ...state, nodes: { ...state.nodes, [id]: { ...state.nodes[id], ...props } } },
      typing ? id : '',
    )
  }
  function undo(redo = false) {
    const state = (redo ? future : past).current.pop()
    if (!state) return
    ;(redo ? past : future).current.push(current.current)
    batch.current.id = ''
    persist(state)
  }
  function focus(id: string, pos?: number) {
    pendingCaret.current = { id, offset: pos }
  }
  useLayoutEffect(() => {
    const caret = pendingCaret.current
    if (!caret) return
    pendingCaret.current = undefined
    restoreCaret(caret.id, caret.offset, caret.end)
  })
  function go(id: string) {
    setMenu(null)
    setSheet(null)
    if (innerWidth <= 760) setSide(false)
    if (route !== id) positions.current.set(route, scroll.current?.scrollTop ?? 0)
    positions.current.delete(id)
    location.hash = '/' + id
    setRoute(id)
    setSelected('')
    if (route === id) {
      if (hit) revealHit(hit)
      else scroll.current?.scrollTo(0, 0)
    }
  }
  function revealHit(id: string) {
    const el = byId(id)
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'center' })
  }
  useLayoutEffect(() => {
    const top = positions.current.get(route)
    if (hit && parent.has(hit)) revealHit(hit)
    else scroll.current?.scrollTo(0, top ?? 0)
  }, [route, root])
  function show(dialog: Sheet, id = '', q = '') {
    setMenu(null)
    setSheet(dialog)
    setTarget(id)
    setFilter(q)
    const input = document.activeElement
    if (input instanceof HTMLElement && input.isContentEditable) {
      const id = input.closest('[data-placement-id]')?.getAttribute('data-placement-id')
      if (!id) return
      const { start, end } = selectionOffset()
      anchor.current = {
        id,
        start,
        end,
        scroll: scroll.current!.scrollTop,
      }
    } else anchor.current = undefined
  }
  function close() {
    setSheet(null)
    const a = anchor.current
    if (a) {
      pendingCaret.current = { id: a.id, offset: a.start, end: a.end }
      scroll.current!.scrollTop = a.scroll
    }
  }
  function add(p: string, after?: string, code = false) {
    const n = create()
    if (code) n.lang = 'Plain text'
    edit((d) => {
      insert(d, p, n, after ? d.nodes[p].children.indexOf(after) + 1 : undefined)
      d.nodes[p].collapsed = false
    })
    pendingCaret.current = { id: n.id, offset: 0 }
  }
  function discard(id: string) {
    if (path(parent, t.inbox).includes(id)) {
      notify('Choose a different inbox before deleting this branch')
      return
    }
    const i = rows.findIndex((r) => r.id === id)
    edit((d) => remove(d, id))
    if (id === hit) go(root)
    else if (id === root) go(parent.get(id)!)
    else if (i >= 0) pendingCaret.current = { id: rows[i - 1]?.id ?? rows[i + 1]?.id ?? root }
    notify('Moved to Trash')
  }
  function done(id: string) {
    update(id, { done: !t.nodes[id].done })
    if (!t.nodes[id].done && (!t.showDone || page === 'today')) notify('Completed · ⌘Z to undo')
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      notify('Copied')
    } catch {
      window.prompt('Copy with ⌘C', value)
    }
  }
  function popup(e: MouseEvent, id = '') {
    e.preventDefault()
    const b = e.currentTarget.getBoundingClientRect()
    const x = e.type === 'contextmenu' ? e.clientX : b.right
    const y = e.type === 'contextmenu' ? e.clientY : b.bottom
    setMenu({
      id,
      x: Math.min(innerWidth - 238, Math.max(8, x - 212)),
      y: Math.min(innerHeight - 12, y + 6),
    })
  }
  useLayoutEffect(() => {
    document.title = title + ' · Folio'
    const m = document.querySelector<HTMLElement>('.menu')
    if (m && menu) m.style.top = Math.max(8, Math.min(menu.y, innerHeight - m.offsetHeight - 10)) + 'px'
  }, [menu, title])
  useEffect(() => {
    function change() {
      setRoute(getRoute())
      setSheet(null)
      setMenu(null)
    }
    function away(e: Event) {
      if (!(e.target as Element).closest('.menu')) setMenu(null)
    }
    window.addEventListener('hashchange', change)
    document.addEventListener('pointerdown', away)
    return () => {
      window.removeEventListener('hashchange', change)
      document.removeEventListener('pointerdown', away)
    }
  }, [])
  useEffect(() => {
    function key(e: globalThis.KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229 || sheet) return
      if (e.key === 'Escape') {
        setMenu(null)
        if (innerWidth <= 760) setSide(false)
      }
      if (!cmd(e)) return
      switch (e.key.toLowerCase()) {
        case 'k':
          show(e.shiftKey ? 'Quick add' : 'Search')
          break
        case 'z':
          undo(e.shiftKey)
          break
        case 'y':
          undo(true)
          break
        case ',':
          go(parent.get(root) ?? 'home')
          break
        case '.':
          if (selected) go(selected)
          break
        case '/':
          show('Keyboard shortcuts')
          break
        default:
          return
      }
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (status !== 'Saved locally') {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [status])
  function keys(e: KeyboardEvent<HTMLElement>, n: Item, composing: boolean) {
    if (composing || e.nativeEvent.isComposing || e.keyCode === 229) return
    const { id } = n
    const text = e.currentTarget.textContent ?? n.text,
      p = parent.get(id)!
    const { start: a, end: b } = selectionOffset()
    const arrow = e.key === 'ArrowDown' || e.key === 'ArrowUp',
      down = e.key === 'ArrowDown'
    if (e.key === 'Enter' && cmd(e)) done(id)
    else if (e.key === 'Enter' && e.altKey) {
      if (page === 'today') go(id)
      add(id)
    } else if (e.key === 'Enter' && !e.shiftKey) {
      const fence = text.match(/^```([\w+-]*)\s*$/)
      if (fence) {
        update(id, { text: '', lang: language(fence[1]) })
        pendingCaret.current = { id, offset: 0 }
      } else {
        const next = create(text.slice(b))
        edit((d) => {
          if (a === 0 && b === 0) insert(d, p, next, d.nodes[p].children.indexOf(id))
          else if (a === b && a === text.length && n.children.length && !n.collapsed)
            insert(d, id, next, 0)
          else {
            d.nodes[id].text = text.slice(0, a)
            insert(d, p, next, d.nodes[p].children.indexOf(id) + 1)
          }
        })
        if (page === 'today') go(p)
        pendingCaret.current = { id: next.id, offset: 0 }
      }
    } else if (e.key === 'Tab' || (cmd(e) && e.shiftKey && arrow)) {
      edit((d) =>
        shift(d, id, e.key === 'Tab' ? (e.shiftKey ? 'out' : 'in') : down ? 'down' : 'up', root),
      )
      pendingCaret.current = { id, offset: a }
    } else if (cmd(e) && arrow) update(id, { collapsed: !down })
    else if (arrow && !e.shiftKey && !e.altKey && a === b) {
      if (down ? text.slice(a).includes('\n') : text.slice(0, a).includes('\n')) return
      const seq = page === 'today' ? Array.from(groups.values()).flat() : rows.map((r) => r.id)
      const next = seq[seq.indexOf(id) + (down ? 1 : -1)]
      if (!next) {
        if (!down && root !== 'home' && rows[0]?.id === id)
          document.querySelector<HTMLElement>('.heading')?.focus()
        return
      }
      e.preventDefault()
      pendingCaret.current = undefined
      restoreCaret(next, a)
    } else if (e.key === 'Backspace' && a === 0 && b === 0) {
      if (cmd(e) && e.shiftKey) discard(id)
      else if (n.children.length) {
        e.preventDefault()
        return
      } else {
        const index = rows.findIndex((r) => r.id === id)
        const previous = rows[index - 1]
        if (text) {
          if (previous) {
            const offset = t.nodes[previous.id].text.length
            edit((d) => {
              d.nodes[previous.id].text += text
              return remove(d, id)
            })
            pendingCaret.current = { id: previous.id, offset }
          }
        } else discard(id)
      }
    } else if (e.key === 'Escape') e.currentTarget.blur()
    else return
    e.preventDefault()
  }
  const changeText = (id: string, text: string) => update(id, { text }, true)
  const pasteText = (e: ClipboardEvent<HTMLElement>, node: Item, a: number, b: number) => {
    const raw = e.clipboardData.getData('text/plain')
    let last = node.id
    edit((d) => { last = paste(d, node.id, raw, a, b) })
    pendingCaret.current = { id: last }
  }
  const headingCommand = (e: KeyboardEvent<HTMLElement>, node: Item, composing: boolean) => {
    if (composing || e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (cmd(e)) done(node.id)
      else add(node.id)
    }
    if (e.key === 'ArrowDown' && rows.length) {
      e.preventDefault()
      pendingCaret.current = { id: rows[0].id, offset: 0 }
    }
  }
  function editor(n: Item) {
    const { id, text } = n
    if (n.lang)
      return (
        <Code
          node={n}
          write={(value) => update(id, { text: value }, true)}
          copy={() => copy(text)}
          setLang={(lang) => update(id, { lang })}
          exit={() => {
            if (id === root || page === 'today') {
              if (page === 'today') go(id)
              add(id)
              return
            }
            const siblings = t.nodes[parent.get(id)!].children,
              next = siblings[siblings.indexOf(id) + 1]
            if (next && (!t.nodes[next].done || t.showDone)) focus(next, 0)
            else add(parent.get(id)!, id)
          }}
        />
      )
    return (
      <div className="editor">
        <PlainTextEditor node={n} change={changeText} command={keys} pasteText={pasteText} />
      </div>
    )
  }
  function row(id: string, depth: number) {
    const n = t.nodes[id],
      branch = !!n.children.length
    return (
      <div
        className={
          'row' +
          (depth === 0 ? ' top' : '') +
          (n.done ? ' done' : '') +
          (n.collapsed && branch ? ' folded' : '')
        }
        key={id}
        id={'item-' + id}
        data-testid="node-row"
        data-placement-id={id}
        data-node-id={id}
        data-depth={depth}
        data-collapsed={!!n.collapsed}
        tabIndex={hit === id ? -1 : undefined}
        aria-current={hit === id ? 'location' : undefined}
        onFocus={() => setSelected(id)}
        onContextMenu={(e) => {
          if (!(e.target as HTMLElement).closest('.code,a')) popup(e, id)
        }}
      >
        {Array.from({ length: depth }, (_, i) => (
          <i key={i} className="guide" style={{ left: 36 + i * 30 }} />
        ))}
        <div className="line" style={{ marginLeft: depth * 30 }}>
          {branch ? (
            <button
              className="expand"
              data-testid="node-toggle"
              aria-label="Toggle collapse"
              title={n.collapsed ? 'Expand' : 'Collapse'}
              onClick={() => update(id, { collapsed: !n.collapsed })}
            >
              <Icon name={n.collapsed ? 'right' : 'down'} size={14} />
            </button>
          ) : (
            <span className="expand" />
          )}
          <a
            className="dot"
            href={'#/' + id}
            data-testid="node-bullet"
            aria-label="Zoom"
            title="Zoom in"
            onClick={(e) => { e.preventDefault(); go(id) }}
          >
            <i />
          </a>
          <div className="body">
            {editor(n)}
            {n.source && (
              <a className="source" href={n.source} target="_blank" rel="noreferrer">
                {n.source}
              </a>
            )}
          </div>
          <div className="actions">
            <button title={n.done ? 'Reopen' : 'Complete'} onClick={() => done(id)}>
              <Icon name="circle" size={16} />
            </button>
            <button title="Bullet actions" onClick={(e) => popup(e, id)}>
              <Icon name="more" size={17} />
            </button>
          </div>
        </div>
      </div>
    )
  }
  function nav(id: string, icon: Glyph, name: string, count?: number, star = false) {
    return (
      <button
        key={id}
        onClick={() => go(id)}
        className={'nav' + (page === id ? ' active' : '') + (star ? ' starred' : '')}
        title={name}
      >
        <Icon name={icon} size={star ? 16 : 18} filled={star} />
        <span>{name}</span>
        {!!count && <small>{count}</small>}
      </button>
    )
  }
  function action(icon: Glyph, text: string, fn: () => void, disabled = false) {
    return (
      <button
        disabled={disabled}
        onClick={() => {
          setMenu(null)
          fn()
        }}
      >
        <Icon name={icon} size={16} />
        {text}
      </button>
    )
  }
  function options() {
    const id = menu!.id,
      n = t.nodes[id]
    return (
      <div className="menu" style={{ left: menu!.x, top: menu!.y }}>
        {n ? (
          <>
            {action('star', n.star ? 'Unstar' : 'Star', () => update(id, { star: !n.star }))}
            {action('circle', n.done ? 'Reopen' : 'Complete', () => done(id))}
            {action('link', 'Copy link', () => copy(location.href.split('#')[0] + '#/' + id))}
            {action('move', 'Move to…', () => show('Move to', id))}
            {action('plus', 'Add child', () => {
              if (page === 'today') go(id)
              add(id)
            })}
            {action('code', n.lang ? 'Convert to text' : 'Convert to code', () => {
              update(id, { lang: n.lang ? undefined : 'Plain text' })
              focus(id)
            })}
            <hr />
            {action('trash', 'Move to Trash', () => discard(id))}
          </>
        ) : (
          <>
            {action('undo', 'Undo', () => undo(), !past.current.length)}
            {action('redo', 'Redo', () => undo(true), !future.current.length)}
            {action('inbox', 'Choose inbox', () => show('Choose inbox'))}
            {action('circle', t.showDone ? 'Hide completed' : 'Show completed', () =>
              edit((d) => {
                d.showDone = !d.showDone
              }),
            )}
            <hr />
            {action('download', 'Export backup', () => download(t))}
            {action('upload', 'Restore backup…', () => file.current?.click())}
            {action('keyboard', 'Keyboard shortcuts', () => show('Keyboard shortcuts'))}
            {startClean && action('trash', 'Remove examples…', () => show('Remove examples'))}
          </>
        )}
      </div>
    )
  }
  function content(): ReactNode {
    if (sheet === 'Keyboard shortcuts') return <Help />
    if (sheet === 'Quick add')
      return (
        <Quick
          save={(text, url, clip) => {
            edit((d) => capture(d, text, url, clip))
            close()
            notify('Saved to ' + label(t.nodes[t.inbox]))
          }}
        />
      )
    if (sheet === 'Remove examples' || sheet === 'Restore backup') {
      const clean = sheet === 'Remove examples'
      return (
        <>
          <p>
            {clean
              ? 'Remove the sample notes and keep five empty sections?'
              : 'This replaces your entire outline and Trash with the selected backup.'}{' '}
            You can undo this until you reload.
          </p>
          <footer>
            <button onClick={close}>Cancel</button>
            <button
              className="primary"
              onClick={() => {
                commit(clean ? starter(true) : incoming!)
                go('home')
              }}
            >
              {clean ? 'Start fresh' : 'Replace workspace'}
            </button>
          </footer>
        </>
      )
    }
    return (
      <Find
        t={t}
        ids={sheet === 'Choose inbox' ? ids.slice(1) : ids}
        parent={parent}
        root={root}
        initial={filter}
        origin={sheet === 'Search' ? target : undefined}
        moving={sheet === 'Move to' ? target : undefined}
        choose={(id, tagSearch) => {
          if (sheet === 'Move to') {
            edit((d) => move(d, target, id))
            notify('Moved to ' + label(t.nodes[id]))
            setSheet(null)
          } else if (sheet === 'Choose inbox') {
            edit((d) => {
              d.inbox = id
            })
            close()
            notify('Inbox updated')
          } else go(tagSearch ? 'locate/' + id : id)
        }}
      />
    )
  }
  return (
    <div className={side ? 'app open' : 'app'}>
      {side && <div className="scrim" onClick={() => setSide(false)} />}
      <aside>
        <header>
          <Brand />
          Folio
          <button title="Hide sidebar" onClick={() => setSide(false)}>
            <Icon name="panel" size={17} />
          </button>
        </header>
        <button
          className="quick"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => show('Quick add')}
        >
          <Icon name="plus" size={19} />
          Quick add<kbd>⇧⌘K</kbd>
        </button>
        <button
          className="nav find"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => show('Search')}
        >
          <Icon name="search" />
          Search<kbd>⌘K</kbd>
        </button>
        <nav>
          {nav('home', 'home', 'Home')}
          {nav(
            t.inbox,
            'inbox',
            'Inbox',
            t.nodes[t.inbox].children.filter((x) => !t.nodes[x].done).length,
          )}
          {nav('today', 'sun', 'Today', today.length)}
          {!!stars.length && <h2>Starred</h2>}
          {stars.map((id) => nav(id, 'star', label(t.nodes[id]), 0, true))}
          <h2>Workspace</h2>
          {t.nodes.home.children
            .filter((id) => id !== t.inbox)
            .map((id) => nav(id, glyphs[id] ?? 'folder', label(t.nodes[id])))}
        </nav>
        <div className="bottom">
          {nav('trash', 'trash', 'Trash', t.trash.length)}
          <button className="nav" onClick={() => show('Keyboard shortcuts')}>
            <Icon name="keyboard" />
            Shortcuts<kbd>⌘/</kbd>
          </button>
        </div>
      </aside>
      <main
        ref={scroll}
        onScroll={() => menu && setMenu(null)}
        data-testid="outliner-root"
        data-root-placement-id={root}
      >
        <div className="toolbar">
          {!side && (
            <button title="Show sidebar" onClick={() => setSide(true)}>
              <Icon name="panel" />
            </button>
          )}
          <button title="Back" onClick={() => history.back()}>
            <Icon name="left" size={16} />
          </button>
          <button title="Forward" onClick={() => history.forward()}>
            <Icon name="right" size={16} />
          </button>
          <nav className="crumbs" data-testid="breadcrumbs" aria-label="Breadcrumbs">
            <a
              href="#/home"
              data-testid="breadcrumb-item"
              data-placement-id="home"
              onClick={(e) => { e.preventDefault(); go('home') }}
            >
              <Icon name="home" size={15} />
              Home
            </a>
            {(special.includes(page) ? [page] : trail).map((id) => (
              <span key={id}>
                <Icon name="right" size={12} />
                <a
                  href={'#/' + id}
                  data-testid="breadcrumb-item"
                  data-placement-id={id}
                  onClick={(e) => { e.preventDefault(); go(id) }}
                >
                  {t.nodes[id] ? label(t.nodes[id]) : title}
                </a>
              </span>
            ))}
          </nav>
          <span className="status" data-state={status}>
            <i />
            {status}
          </span>
          {!special.includes(page) && (
            <button
              className="toggle"
              onClick={() =>
                edit((d) => {
                  d.showDone = !d.showDone
                })
              }
              aria-pressed={t.showDone}
              title="Show completed"
            >
              <Icon name="circle" size={16} />
              Completed
              <i />
            </button>
          )}
          <button title="Workspace menu" onClick={(e) => popup(e)}>
            <Icon name="more" />
          </button>
        </div>
        {error && (
          <div role="alert">
            {error} <button onClick={() => persist(t)}>Retry</button>
            <button onClick={() => download(t)}>Export</button>
          </div>
        )}
        <article>
          <div className="hero">
            {page === 'home' && <Landscape />}
            {root !== 'home' ? (
              <>
                {t.nodes[root].lang ? (
                  <h1>{title}</h1>
                ) : (
                  <PlainTextEditor key={root} node={t.nodes[root]} heading change={changeText} command={headingCommand} pasteText={pasteText} />
                )}
                <button
                  title={t.nodes[root].star ? 'Unstar' : 'Star'}
                  className={t.nodes[root].star ? 'gold' : ''}
                  onClick={() => update(root, { star: !t.nodes[root].star })}
                >
                  <Icon name="star" filled={t.nodes[root].star} />
                </button>
                <button title="Page actions" onClick={(e) => popup(e, root)}>
                  <Icon name="more" />
                </button>
              </>
            ) : (
              <h1>{title}</h1>
            )}
          </div>
          {page === 'trash' ? (
            <>
              {!t.trash.length && <p>Trash is empty.</p>}
              {t.trash.map(({ id }) => (
                <div className="restore" key={id}>
                  <span>{label(t.nodes[id])}</span>
                  <button onClick={() => edit((d) => restore(d, id))}>Restore</button>
                </div>
              ))}
            </>
          ) : page === 'today' ? (
            <>
              {!today.length && (
                <p>
                  Add <code>#today</code> to a bullet to see it here.
                </p>
              )}
              {Array.from(groups, ([p, list]) => (
                <section key={p}>
                  <button className="sub" onClick={() => go(p)}>
                    {['Home', ...path(parent, p).map((id) => label(t.nodes[id]))].join(' / ')}
                  </button>
                  {list.map((id) => row(id, 0))}
                </section>
              ))}
            </>
          ) : (
            <>
              {t.nodes[root].source && (
                <a href={t.nodes[root].source} target="_blank" rel="noreferrer">
                  {t.nodes[root].source}
                </a>
              )}
              {t.nodes[root].lang && <div id={'item-' + root}>{editor(t.nodes[root])}</div>}
              <div className={root === 'home' ? 'outline home' : 'outline'}>
                {rows.map((r) => row(r.id, r.depth))}
              </div>
              <div className="addline">
                <button onClick={() => add(root)}>
                  <Icon name="plus" size={17} />
                  Add bullet
                </button>
                <button onClick={() => add(root, undefined, true)}>
                  <Icon name="code" size={16} />
                  Code block
                </button>
              </div>
            </>
          )}
        </article>
      </main>
      {menu && options()}
      {sheet && (
        <Modal title={sheet} close={close}>
          {content()}
        </Modal>
      )}
      {message && (
        <div role="status" className="toast">
          {message}
        </div>
      )}
      <input
        hidden
        type="file"
        accept=".json"
        ref={file}
        onChange={async (e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (!f) return
          try {
            setIncoming(validate(JSON.parse(await f.text())))
            show('Restore backup')
          } catch {
            notify('Invalid backup. No changes made.')
          }
        }}
      />
    </div>
  )
}

const mount = createRoot(document.getElementById('root')!)
connect()
  .then((db) => mount.render(<App db={db} />))
  .catch((e) => {
    mount.render(
      <article>
        <h1>Storage unavailable</h1>
        <p>{String(e)}</p>
        <p>Enable local site data and reopen Folio. Your saved workspace has not been overwritten.</p>
      </article>,
    )
  })
if (!import.meta.env.DEV && location.protocol !== 'file:' && 'serviceWorker' in navigator)
  navigator.serviceWorker.register('./sw.js').catch(console.error)
