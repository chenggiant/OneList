import { useLayoutEffect, useRef } from 'react'
import { EditorView, keymap } from '@codemirror/view'
import { EditorState, Compartment } from '@codemirror/state'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import {
  defaultHighlightStyle,
  syntaxHighlighting,
  StreamLanguage,
  indentUnit,
} from '@codemirror/language'
import { javascript } from '@codemirror/lang-javascript'
import { java } from '@codemirror/lang-java'
import { python } from '@codemirror/lang-python'
import { json } from '@codemirror/lang-json'
import { sql } from '@codemirror/lang-sql'
import { yaml } from '@codemirror/lang-yaml'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { languages, type Item, type Language } from './tree.ts'
import { Icon } from './icons'

const parsers = {
  TypeScript: () => javascript({ typescript: true }),
  JavaScript: () => javascript(),
  Java: java,
  Python: python,
  JSON: json,
  SQL: sql,
  YAML: yaml,
  Bash: () => StreamLanguage.define(shell),
  'Plain text': () => [],
}
type Props = {
  node: Item
  write: (text: string) => void
  setLang: (lang: Language) => void
  exit: () => void
  copy: () => void
}
export function Code({ node, write, setLang, exit, copy }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const callbacks = useRef({ write, exit })
  callbacks.current = { write, exit }
  const view = useRef<EditorView | null>(null)
  const compartment = useRef(new Compartment())
  const syncing = useRef(false)
  useLayoutEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: node.text,
        extensions: [
          compartment.current.of([]),
          syntaxHighlighting(defaultHighlightStyle),
          indentUnit.of('  '),
          EditorView.contentAttributes.of({ 'aria-label': 'Edit code', spellcheck: 'false' }),
          keymap.of([
            {
              key: 'Escape',
              run: () => {
                callbacks.current.exit()
                return true
              },
            },
            indentWithTab,
            ...defaultKeymap,
          ]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !syncing.current) callbacks.current.write(u.state.doc.toString())
          }),
        ],
      }),
    })
    view.current = editor
    return () => {
      view.current = null
      editor.destroy()
    }
  }, [])
  useLayoutEffect(() => {
    view.current!.dispatch({ effects: compartment.current.reconfigure(parsers[node.lang!]()) })
  }, [node.lang])
  useLayoutEffect(() => {
    const v = view.current!
    if (v.state.doc.toString() === node.text) return
    syncing.current = true
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: node.text } })
    syncing.current = false
  }, [node.text])
  return (
    <div className="code">
      <div className="codebar">
        <Icon name="code" size={15} />
        <select
          aria-label="Language"
          value={node.lang}
          onChange={(e) => setLang(e.target.value as Language)}
        >
          {languages.map((l) => (
            <option key={l}>{l}</option>
          ))}
        </select>
        <button onClick={copy}>
          <Icon name="copy" size={14} />
          Copy
        </button>
      </div>
      <div ref={host} />
      <button className="leave" onClick={exit}>
        Esc · Exit code
      </button>
    </div>
  )
}
