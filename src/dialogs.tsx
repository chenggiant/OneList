import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { label, matches, path, type Outline } from './tree.ts'
import { Icon } from './icons'

export function Modal({
  children,
  close,
  title,
}: {
  children: ReactNode
  close: () => void
  title: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector('.results .selected')?.scrollIntoView({ block: 'nearest' })
    dialog.querySelector<HTMLElement>('[data-focus]')?.focus()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="sheet">
        <header>
          <strong>{title}</strong>
          <button title="Close" onClick={close}>
            <Icon name="close" />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}

export function Quick({ save }: { save: (text: string, url: string, clip: boolean) => void }) {
  const [clip, setClip] = useState(false)
  const [text, set] = useState(''),
    [url, setUrl] = useState('')
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (text.trim() || url.trim()) save(text, url.trim(), clip)
      }}
    >
      <div className="switch">
        {['Note', 'Paste as clipping'].map((v, i) => (
          <button type="button" aria-pressed={clip === !!i} key={v} onClick={() => setClip(!!i)}>
            {v}
          </button>
        ))}
      </div>
      <textarea
        data-focus
        rows={6}
        value={text}
        onChange={(e) => set(e.target.value)}
        aria-label="Capture text"
        placeholder={
          clip
            ? 'Title on the first line. Separate paragraphs with a blank line.'
            : 'What’s on your mind?'
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing)
            e.currentTarget.form?.requestSubmit()
        }}
      />
      <input
        type="url"
        aria-label="Source URL"
        pattern="https?://.+"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="Source URL (optional)"
      />
      <footer>
        <span>⌘ Enter to save</span>
        <button className="primary" disabled={!text.trim() && !url.trim()}>
          Save to inbox
        </button>
      </footer>
    </form>
  )
}

type FindProps = {
  t: Outline
  ids: string[]
  parent: Map<string, string>
  root: string
  moving?: string
  initial: string
  origin?: string
  choose: (id: string, tagSearch: boolean) => void
}
export function Find({ t, ids, parent, root, moving, initial, origin, choose }: FindProps) {
  const [q, query] = useState(initial),
    [scope, limit] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const results = ids.filter((id) => {
    if (moving && path(parent, id).includes(moving)) return false
    if (scope && !path(parent, id).includes(root)) return false
    return matches(t.nodes[id], q)
  })
  if (!moving && !q) results.sort((a, b) => Number(!!t.nodes[b].star) - Number(!!t.nodes[a].star))
  // Keep document order, but start on the exact bullet that opened the tag search.
  const [selection, select] = useState<number | null>(null)
  const active = selection ?? (origin && q === initial ? Math.max(0, results.indexOf(origin)) : 0)
  const tagSearch = q.trim().startsWith('#')
  useLayoutEffect(
    () => ref.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' }),
    [active, q, scope],
  )
  return (
    <>
      <input
        type="search"
        data-focus
        aria-label="Search"
        placeholder={moving ? 'Find a destination…' : 'Search notes, code or #tags…'}
        value={q}
        onChange={(e) => {
          query(e.target.value)
          select(0)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || !results.length) return
          if (e.key === 'Enter') {
            e.preventDefault()
            choose(results[active], tagSearch)
          }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            select((active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
          }
        }}
      />
      {root !== 'home' && !moving && (
        <label>
          <input
            type="checkbox"
            checked={scope}
            onChange={(e) => {
              limit(e.target.checked)
              select(null)
            }}
          />{' '}
          Only in {label(t.nodes[root])}
        </label>
      )}
      <div className="results" ref={ref}>
        {results.slice(0, tagSearch ? results.length : Math.max(100, active + 1)).map((id, i) => {
          const n = t.nodes[id]
          return (
            <button
              key={id}
              className={active === i ? 'selected' : ''}
              onClick={() => choose(id, tagSearch)}
            >
              <Icon name={n.lang ? 'code' : n.star ? 'star' : id === 'home' ? 'home' : 'bullet'} />
              <span>
                <b>{label(n)}</b>
                <small>
                  {[
                    'Home',
                    ...path(parent, id)
                      .slice(0, -1)
                      .map((x) => label(t.nodes[x])),
                  ].join(' / ')}
                </small>
                {n.lang && q && (
                  <small>
                    {n.text.split('\n').find((line) => line.toLowerCase().includes(q.toLowerCase()))}
                  </small>
                )}
              </span>
            </button>
          )
        })}
        {!results.length && <p>No matching bullets</p>}
      </div>
      <footer>
        {results.length} results <span>↑ ↓ Navigate &nbsp; ↵ Select</span>
      </footer>
    </>
  )
}

export function Help() {
  const keys = [
    ['Quick add', '⌘ ⇧ K'],
    ['Search and jump', '⌘ K'],
    ['New sibling / split', 'Enter'],
    ['New child', '⌥ Enter'],
    ['Indent / outdent', 'Tab / ⇧ Tab'],
    ['Move up / down', '⌘ ⇧ ↑ / ↓'],
    ['Expand / collapse', '⌘ ↓ / ↑'],
    ['Zoom in / out', '⌘ . / ,'],
    ['Complete / reopen', '⌘ Enter'],
    ['Move to trash', '⌘ ⇧ Backspace'],
    ['Undo / redo', '⌘ Z / ⌘ ⇧ Z'],
    ['Inline code', '`text`'],
    ['Code block', '```ts then Enter'],
    ['Leave code block', 'Esc'],
  ]
  return (
    <div className="help">
      {keys.map(([k, v]) => (
        <div key={k}>
          {k}
          <kbd>{v}</kbd>
        </div>
      ))}
      <p>
        Use Ctrl for ⌘ on Windows. Click a bullet dot to zoom in. Right-click a row for more actions.
      </p>
    </div>
  )
}
