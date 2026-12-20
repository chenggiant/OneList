export const languages = [
  'Plain text',
  'TypeScript',
  'JavaScript',
  'Python',
  'Java',
  'SQL',
  'Bash',
  'JSON',
  'YAML',
] as const
export type Language = (typeof languages)[number]
export type Item = {
  id: string
  text: string
  children: string[]
  lang?: Language
  source?: string
  collapsed?: boolean
  done?: boolean
  star?: boolean
}
export type Outline = {
  version: 1
  nodes: Record<string, Item>
  inbox: string
  trash: { id: string; parent: string; index: number }[]
  showDone: boolean
}
export const freshId = () => crypto.randomUUID()
export const label = (n: Item) => (n.lang ? n.lang + ' snippet' : n.text.split('\n')[0] || 'Untitled')
export const create = (text = '', id: string = freshId()): Item => ({ id, text, children: [] })

export function starter(blank = false): Outline {
  const tree: Outline = {
    version: 1,
    nodes: { home: create('Home', 'home') },
    trash: [],
    inbox: 'inbox',
    showDone: false,
  }
  function add(parent: string, id: string, text: string, extra: Partial<Item> = {}) {
    tree.nodes[parent].children.push(id)
    tree.nodes[id] = { ...create(text, id), ...extra }
  }
  add('home', 'inbox', 'Inbox')
  add('home', 'projects', 'Projects')
  add('home', 'areas', 'Areas')
  add('home', 'resources', 'Resources', { collapsed: true })
  add('home', 'archive', 'Archive', { collapsed: true })
  if (blank) return tree
  add('inbox', 'review', 'Try a Friday afternoon weekly review #idea')
  add('inbox', 'notes', '整理这周的读书笔记 #today')
  add('projects', 'side', 'Personal outliner', { star: true })
  add('side', 'shortcuts', 'Map out keyboard shortcuts #today')
  add('side', 'import', 'Test importing a nested list')
  add('side', 'backup', 'Sketch the backup format', { done: true })
  add('projects', 'prep', 'Interview prep', { star: true, collapsed: true })
  add('prep', 'graph', '图的遍历 · BFS and DFS')
  add('prep', 'sort', 'Topological sort')
  add('areas', 'engineering', 'Engineering', { collapsed: true })
  add('engineering', 'snippets', 'Code snippets', { star: true })
  add('snippets', 'ts', 'const unique = <T>(items: T[]): T[] => {\n  return [...new Set(items)]\n}', {
    lang: 'TypeScript',
  })
  add('areas', 'writing', 'Writing')
  add('areas', 'finance', 'Finances')
  add('resources', 'reading', 'Reading list', { star: true })
  add('reading', 'book', 'Designing Data-Intensive Applications')
  add('archive', 'last', 'Past projects')
  return tree
}

export function indexTree(t: Outline) {
  const parent = new Map<string, string>(),
    ids: string[] = []
  const todo = ['home']
  while (todo.length) {
    const id = todo.pop()!
    ids.push(id)
    for (let i = t.nodes[id].children.length - 1; i >= 0; i--) {
      const c = t.nodes[id].children[i]
      parent.set(c, id)
      todo.push(c)
    }
  }
  return { parent, ids }
}
export function path(parent: Map<string, string>, id: string) {
  const ids = []
  while (parent.has(id)) {
    ids.push(id)
    id = parent.get(id)!
  }
  return ids.reverse()
}
export function visible(t: Outline, root: string, reveal?: string) {
  const rows: { id: string; depth: number }[] = []
  const stack = t.nodes[root].children.map((id) => ({ id, depth: 0 })).reverse()
  while (stack.length) {
    const row = stack.pop()!,
      n = t.nodes[row.id]
    if (n.done && !t.showDone && n.id !== reveal) continue
    rows.push(row)
    if (!n.collapsed)
      for (let i = n.children.length - 1; i >= 0; i--)
        stack.push({ id: n.children[i], depth: row.depth + 1 })
  }
  return rows
}
export function insert(t: Outline, p: string, n: Item, at = t.nodes[p].children.length) {
  t.nodes[n.id] = n
  t.nodes[p].children.splice(at, 0, n.id)
  t.nodes[p].collapsed = false
  return n.id
}
export function move(t: Outline, id: string, to: string, at?: number) {
  const { parent } = indexTree(t)
  const from = parent.get(id)
  if (!from || (!parent.has(to) && to !== 'home') || path(parent, to).includes(id)) return false
  const siblings = t.nodes[from].children
  siblings.splice(siblings.indexOf(id), 1)
  insert(t, to, t.nodes[id], at)
  return true
}
export function shift(t: Outline, id: string, action: 'up' | 'down' | 'in' | 'out', root = 'home') {
  const { parent } = indexTree(t)
  const p = parent.get(id)
  if (!p) return false
  const siblings = t.nodes[p].children,
    i = siblings.indexOf(id),
    gp = parent.get(p)
  if (action === 'in') return i > 0 && move(t, id, siblings[i - 1])
  if (action === 'out') return p !== root && !!gp && move(t, id, gp, t.nodes[gp].children.indexOf(p) + 1)
  const target = i + (action === 'up' ? -1 : 1)
  return !!siblings[target] && move(t, id, p, target)
}
export function remove(t: Outline, id: string) {
  const { parent } = indexTree(t),
    p = parent.get(id)
  if (!p || path(parent, t.inbox).includes(id)) return false
  const index = t.nodes[p].children.indexOf(id)
  t.nodes[p].children.splice(index, 1)
  t.trash.unshift({ id, parent: p, index })
  return true
}
export function restore(t: Outline, id: string) {
  const i = t.trash.findIndex((x) => x.id === id)
  if (i < 0) return
  const entry = t.trash.splice(i, 1)[0]
  const p = indexTree(t).parent.has(entry.parent) ? entry.parent : 'home'
  insert(t, p, t.nodes[id], entry.index)
}
// Rendering and lookup must agree on every clickable tag, including mixed inline code and URLs.
export const inlinePattern = /(`[^`\n]+`|https?:\/\/[^\s]+|(?<![\p{L}\p{N}_#])#[\p{L}\p{N}_-]+)/gu
export function matches(n: Item, q: string) {
  const query = q.toLowerCase().trim()
  if (query.startsWith('#')) {
    if (n.lang) return false
    return Array.from(n.text.matchAll(inlinePattern)).some((m) => m[0].toLowerCase() === query)
  }
  return [n.text, n.source, n.lang].some((s) => s?.toLowerCase().includes(query))
}
export function language(raw: string): Language {
  const key = raw.toLowerCase()
  const aliases: Record<string, Language> = {
    ts: 'TypeScript',
    js: 'JavaScript',
    py: 'Python',
    sh: 'Bash',
    shell: 'Bash',
    yml: 'YAML',
  }
  return (
    languages.find((x) => x.toLowerCase() === key) ??
    (Object.hasOwn(aliases, key) ? aliases[key] : 'Plain text')
  )
}
export function parsePaste(raw: string) {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
  const result: { level: number; item: Item }[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      text = line.trimStart()
    if (!text) continue
    const level = line.slice(0, line.length - text.length).replaceAll('\t', '    ').length
    const fence = text.match(/^```([\w+-]*)\s*$/)
    if (fence) {
      const code = []
      while (++i < lines.length && lines[i].trim() !== '```') code.push(lines[i])
      result.push({ level, item: { ...create(code.join('\n')), lang: language(fence[1]) } })
    } else result.push({ level, item: create(text.replace(/^([-*+•]|\d+\.)\s+/, '')) })
  }
  return result
}
export function paste(t: Outline, id: string, raw: string, start: number, end: number) {
  const n = t.nodes[id],
    p = indexTree(t).parent.get(id)!
  const list = parsePaste(raw)
  if (!list.length) return id
  const prefix = n.text.slice(0, start),
    suffix = n.text.slice(end)
  let at = t.nodes[p].children.indexOf(id) + 1
  const stack: typeof list = []
  const replace = list[0].item.lang === undefined || (!prefix && !suffix)
  if (replace) {
    const first = list.shift()!
    n.text = prefix + first.item.text
    n.lang = first.item.lang
    stack.push({ level: first.level, item: n })
  } else if (suffix) {
    n.text = prefix
    list.push({ level: 0, item: create(suffix) })
  }
  for (const row of list) {
    while (stack.length && stack.at(-1)!.level >= row.level) stack.pop()
    if (stack.length) insert(t, stack.at(-1)!.item.id, row.item)
    else insert(t, p, row.item, at++)
    stack.push(row)
  }
  const last = stack.at(-1)!.item
  if (suffix && replace) {
    if (last.lang) insert(t, p, create(suffix), at)
    else last.text += suffix
  }
  return last.id
}
export function capture(t: Outline, text: string, url: string, clip: boolean) {
  const [first, ...rest] = text.trim().split(/\r?\n/)
  const parts = rest
    .join('\n')
    .trim()
    .split(/\n\s*\n/)
    .filter(Boolean)
  const title = clip ? first : text.trim()
  const id = insert(t, t.inbox, { ...create(title || url), source: url || undefined }, 0)
  if (clip) for (const paragraph of parts) insert(t, id, create(paragraph))
  return id
}

// Reject malformed or cyclic backups before touching the active workspace.
export function validate(raw: unknown): Outline {
  const t = raw as Outline
  function check(ok: unknown): asserts ok {
    if (!ok) throw Error('Invalid or unsupported Folio backup')
  }
  check(
    t?.version === 1 &&
      typeof t.showDone === 'boolean' &&
      t.nodes &&
      typeof t.nodes === 'object' &&
      !Array.isArray(t.nodes) &&
      Array.isArray(t.trash),
  )
  const valid = (id: string) =>
    typeof id === 'string' &&
    /^[a-zA-Z0-9_-]+$/.test(id) &&
    !['today', 'trash'].includes(id) &&
    !Object.hasOwn(Object.prototype, id) &&
    Object.hasOwn(t.nodes, id)
  const seen = new Set<string>()
  function scan(root: string) {
    const stack = [root]
    while (stack.length) {
      const id = stack.pop()!
      check(valid(id) && !seen.has(id))
      seen.add(id)
      const n = t.nodes[id]
      check(n?.id === id && typeof n.text === 'string' && Array.isArray(n.children))
      for (const k of ['star', 'done', 'collapsed'] as const)
        check(n[k] === undefined || typeof n[k] === 'boolean')
      check(n.lang === undefined || languages.includes(n.lang))
      check(n.source === undefined || (typeof n.source === 'string' && /^https?:\/\//i.test(n.source)))
      for (const child of n.children) stack.push(child)
    }
  }
  scan('home')
  check(t.inbox !== 'home' && seen.has(t.inbox))
  for (const x of t.trash) {
    check(x && Number.isSafeInteger(x.index) && x.index >= 0 && valid(x.parent))
    scan(x.id)
  }
  check(Object.keys(t.nodes).length === seen.size)
  return t
}
