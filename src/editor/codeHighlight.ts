/**
 * Zero-dependency syntax highlighter, language auto-detector, and fold-range
 * analyzer for OneList code blocks.
 *
 * Invariant: `tokenizeCode(text, lang).map(t => t.value).join('') === text`
 * so the highlighted overlay aligns 1:1 with the editable plain-text layer.
 */

export type CodeLanguageId =
  | 'auto'
  | 'plaintext'
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'json'
  | 'bash'
  | 'sql'
  | 'html'
  | 'css'
  | 'go'
  | 'rust'
  | 'java'
  | 'c'
  | 'swift'
  | 'yaml'
  | 'markdown'

export type CodeLanguageOption = {
  id: CodeLanguageId
  label: string
  aliases: readonly string[]
}

export const CODE_LANGUAGES: readonly CodeLanguageOption[] = [
  { id: 'auto', label: 'Auto', aliases: ['auto'] },
  { id: 'plaintext', label: 'Plain text', aliases: ['plain', 'text', 'txt', 'plaintext', 'none'] },
  { id: 'typescript', label: 'TypeScript', aliases: ['ts', 'tsx', 'typescript'] },
  { id: 'javascript', label: 'JavaScript', aliases: ['js', 'jsx', 'mjs', 'cjs', 'javascript'] },
  { id: 'python', label: 'Python', aliases: ['py', 'python', 'python3'] },
  { id: 'json', label: 'JSON', aliases: ['json', 'jsonc'] },
  { id: 'bash', label: 'Shell / Bash', aliases: ['sh', 'bash', 'zsh', 'shell', 'console'] },
  { id: 'sql', label: 'SQL', aliases: ['sql', 'sqlite', 'postgres', 'postgresql', 'mysql'] },
  { id: 'html', label: 'HTML / XML', aliases: ['html', 'htm', 'xml', 'svg'] },
  { id: 'css', label: 'CSS / SCSS', aliases: ['css', 'scss', 'less'] },
  { id: 'go', label: 'Go', aliases: ['go', 'golang'] },
  { id: 'rust', label: 'Rust', aliases: ['rs', 'rust'] },
  { id: 'java', label: 'Java', aliases: ['java', 'kotlin', 'kt'] },
  { id: 'c', label: 'C / C++', aliases: ['c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'c++'] },
  { id: 'swift', label: 'Swift', aliases: ['swift'] },
  { id: 'yaml', label: 'YAML', aliases: ['yaml', 'yml'] },
  { id: 'markdown', label: 'Markdown', aliases: ['md', 'markdown'] },
]

const ALIAS_MAP = new Map<string, CodeLanguageId>()
const LABEL_MAP = new Map<CodeLanguageId, string>()
for (const opt of CODE_LANGUAGES) {
  LABEL_MAP.set(opt.id, opt.label)
  ALIAS_MAP.set(opt.id, opt.id)
  for (const alias of opt.aliases) ALIAS_MAP.set(alias.toLowerCase(), opt.id)
}

export function normalizeCodeLanguage(raw: string | null | undefined): CodeLanguageId {
  if (!raw) return 'auto'
  const cleaned = raw.trim().toLowerCase()
  return ALIAS_MAP.get(cleaned) ?? 'plaintext'
}

export function codeLanguageLabel(lang: CodeLanguageId): string {
  return LABEL_MAP.get(lang) ?? 'Plain text'
}

export function detectCodeLanguage(code: string): Exclude<CodeLanguageId, 'auto'> {
  const sample = code.trim()
  if (!sample) return 'plaintext'

  // JSON: starts with { or [ and has quoted key or JSON structure
  if (/^[\[{]/.test(sample) && /"[^"\n]*"\s*:/.test(sample) && !/\b(?:function|const|let|var|import|export)\b/.test(sample)) {
    return 'json'
  }
  // HTML / XML
  if (/^<!doctype\s+html/i.test(sample) || /<\/[a-z][a-z0-9-]*>/i.test(sample)) {
    if (!/\b(?:import|export|function|const|return)\b/.test(sample)) return 'html'
  }
  // SQL
  if (/^\s*(?:SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+(?:TABLE|INDEX|VIEW)|ALTER\s+TABLE|WITH\s+\w+\s+AS)\b/im.test(sample)) {
    return 'sql'
  }
  // Shell / Bash
  if (/^#!\/(?:usr\/bin\/env\s+)?(?:ba|z)?sh\b/.test(sample) || /^(?:\$\s+)?(?:(?:npm|npx|git|curl|cd|ls|mkdir|rm|cp|mv|echo|brew|docker|kubectl)\s+|export\s+[A-Za-z_]\w*=)/m.test(sample)) {
    return 'bash'
  }
  // C / C++
  if (/^\s*#include\s+[<"]/m.test(sample) || /\bstd::\w+/.test(sample)) {
    return 'c'
  }
  // Rust
  if (/\b(?:pub\s+)?fn\s+\w+/.test(sample) || /\blet\s+mut\b/.test(sample) || /\bimpl\s+\w+/.test(sample)) {
    return 'rust'
  }
  // Go
  if (/^\s*package\s+\w+/m.test(sample) || /\bfunc\s+(?:\([^)]+\)\s*)?\w+\s*\(/.test(sample) && /:=/.test(sample)) {
    return 'go'
  }
  // Swift
  if (/\b(?:guard\s+let|if\s+let|func\s+\w+\([^)]*\)\s*->|@MainActor|@Observable)\b/.test(sample)) {
    return 'swift'
  }
  // Python
  if (/^\s*(?:def\s+\w+\s*\(|class\s+\w+.*:|from\s+[\w.]+\s+import\b|elif\b)/m.test(sample)) {
    return 'python'
  }
  // TypeScript
  if (/\b(?:interface\s+\w+|type\s+\w+\s*=|import\s+type\b|readonly\s+\w+)/.test(sample) || /:\s*(?:string|number|boolean|unknown|void|Promise<|Record<)/.test(sample)) {
    return 'typescript'
  }
  // JavaScript
  if (/\b(?:const|let|var|function|async|await|export|import)\b/.test(sample) || /=>/.test(sample) || /\bconsole\.\w+\(/.test(sample)) {
    return 'javascript'
  }
  // Java
  if (/\b(?:public|private|protected)\s+(?:static\s+)?(?:class|interface|void|int|String)\b/.test(sample)) {
    return 'java'
  }
  // CSS
  if (/(?:^|\n)\s*(?:[.#@]?[\w-][^{}\n]*)\s*\{[^}]*:\s*[^;]+;/m.test(sample)) {
    return 'css'
  }
  // YAML
  if (/^[a-zA-Z_][\w-]*:\s*(?:\S.*)?$/m.test(sample) && !/[{};]/.test(sample) && sample.includes('\n')) {
    return 'yaml'
  }
  return 'plaintext'
}

export function resolveEffectiveLanguage(
  code: string,
  selected: string | null | undefined,
): Exclude<CodeLanguageId, 'auto'> {
  const norm = normalizeCodeLanguage(selected)
  if (norm === 'auto') return detectCodeLanguage(code)
  return norm
}

export type CodeTokenType =
  | 'plain'
  | 'comment'
  | 'keyword'
  | 'type'
  | 'string'
  | 'number'
  | 'function'
  | 'property'
  | 'operator'
  | 'punctuation'
  | 'tag'
  | 'attr'

export type CodeToken = {
  type: CodeTokenType
  value: string
}

const JS_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'from', 'function', 'get', 'if', 'implements', 'import', 'in', 'instanceof', 'interface',
  'keyof', 'let', 'new', 'null', 'of', 'override', 'package', 'private', 'protected', 'public',
  'readonly', 'return', 'satisfies', 'set', 'static', 'super', 'switch', 'this', 'throw',
  'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield',
])

const JS_TYPES = new Set([
  'string', 'number', 'boolean', 'any', 'unknown', 'never', 'object', 'symbol', 'bigint',
  'Array', 'Map', 'Set', 'Promise', 'Record', 'Partial', 'Readonly', 'Date', 'Error', 'RegExp', 'JSON', 'Math', 'Object', 'Number', 'String', 'Boolean',
])

const PY_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class',
  'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global',
  'if', 'import', 'in', 'is', 'lambda', 'match', 'case', 'nonlocal', 'not', 'or', 'pass',
  'raise', 'return', 'try', 'while', 'with', 'yield', 'self',
])

const PY_TYPES = new Set([
  'int', 'float', 'str', 'bool', 'list', 'dict', 'set', 'tuple', 'bytes', 'object', 'type',
  'Optional', 'Union', 'Any', 'List', 'Dict', 'Set', 'Tuple', 'Callable', 'Iterable',
])

const BASH_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case',
  'esac', 'function', 'select', 'return', 'exit', 'export', 'local', 'readonly', 'unset',
  'set', 'shift', 'source', 'true', 'false', 'echo', 'printf', 'cd', 'pwd', 'test',
])

const SQL_KEYWORDS = new Set([
  'select', 'from', 'where', 'join', 'inner', 'left', 'right', 'outer', 'full', 'cross', 'on',
  'group', 'by', 'order', 'asc', 'desc', 'having', 'limit', 'offset', 'insert', 'into',
  'values', 'update', 'set', 'delete', 'create', 'table', 'index', 'view', 'trigger', 'drop',
  'alter', 'add', 'column', 'primary', 'key', 'foreign', 'references', 'unique', 'not', 'null',
  'default', 'check', 'constraint', 'and', 'or', 'in', 'is', 'like', 'between', 'exists',
  'case', 'when', 'then', 'else', 'end', 'as', 'distinct', 'union', 'all', 'with', 'recursive',
  'begin', 'commit', 'rollback', 'transaction', 'pragma', 'conflict', 'returning', 'if', 'cascade',
])

const SQL_TYPES = new Set([
  'int', 'integer', 'bigint', 'smallint', 'text', 'varchar', 'char', 'boolean', 'bool',
  'real', 'float', 'double', 'numeric', 'decimal', 'blob', 'date', 'timestamp', 'json', 'jsonb', 'uuid',
])

const GO_KEYWORDS = new Set([
  'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough',
  'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range',
  'return', 'select', 'struct', 'switch', 'type', 'var', 'true', 'false', 'nil', 'iota',
])

const GO_TYPES = new Set([
  'bool', 'byte', 'complex64', 'complex128', 'error', 'float32', 'float64', 'int', 'int8',
  'int16', 'int32', 'int64', 'rune', 'string', 'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uintptr', 'any',
])

const RUST_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
  'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move',
  'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super', 'trait', 'true',
  'type', 'unsafe', 'use', 'where', 'while',
])

const RUST_TYPES = new Set([
  'bool', 'char', 'str', 'u8', 'u16', 'u32', 'u64', 'u128', 'usize', 'i8', 'i16', 'i32', 'i64',
  'i128', 'isize', 'f32', 'f64', 'String', 'Vec', 'Option', 'Result', 'Box', 'Arc', 'Rc', 'HashMap', 'HashSet',
])

const JAVA_KEYWORDS = new Set([
  'abstract', 'assert', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default',
  'do', 'else', 'enum', 'extends', 'final', 'finally', 'for', 'if', 'implements', 'import',
  'instanceof', 'interface', 'native', 'new', 'null', 'package', 'private', 'protected',
  'public', 'record', 'return', 'sealed', 'static', 'super', 'switch', 'synchronized', 'this',
  'throw', 'throws', 'transient', 'true', 'false', 'try', 'var', 'void', 'volatile', 'while',
])

const JAVA_TYPES = new Set([
  'boolean', 'byte', 'char', 'short', 'int', 'long', 'float', 'double', 'String', 'Object', 'List', 'Map', 'Set', 'Optional',
])

const C_KEYWORDS = new Set([
  'auto', 'break', 'case', 'class', 'const', 'constexpr', 'continue', 'default', 'delete',
  'do', 'else', 'enum', 'explicit', 'extern', 'false', 'for', 'goto', 'if', 'inline',
  'namespace', 'new', 'noexcept', 'nullptr', 'NULL', 'operator', 'private', 'protected',
  'public', 'register', 'return', 'sizeof', 'static', 'struct', 'switch', 'template', 'this',
  'throw', 'true', 'try', 'catch', 'typedef', 'typename', 'union', 'using', 'virtual', 'void', 'volatile', 'while',
])

const C_TYPES = new Set([
  'bool', 'char', 'short', 'int', 'long', 'float', 'double', 'signed', 'unsigned', 'size_t',
  'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t', 'string', 'vector',
])

const SWIFT_KEYWORDS = new Set([
  'actor', 'as', 'associatedtype', 'async', 'await', 'break', 'case', 'catch', 'class',
  'continue', 'default', 'defer', 'deinit', 'do', 'else', 'enum', 'extension', 'fallthrough',
  'false', 'fileprivate', 'for', 'func', 'guard', 'if', 'import', 'in', 'init', 'inout',
  'internal', 'is', 'let', 'nil', 'open', 'operator', 'private', 'protocol', 'public',
  'repeat', 'rethrows', 'return', 'self', 'Self', 'some', 'any', 'static', 'struct',
  'subscript', 'super', 'switch', 'throw', 'throws', 'true', 'try', 'typealias', 'var', 'where', 'while',
])

const SWIFT_TYPES = new Set([
  'Int', 'Double', 'Float', 'Bool', 'String', 'Character', 'Array', 'Dictionary', 'Set', 'Optional', 'Result', 'Task', 'Void', 'Error',
])

function pushToken(out: CodeToken[], type: CodeTokenType, value: string) {
  if (!value) return
  const last = out[out.length - 1]
  if (last && last.type === type) {
    last.value += value
  } else {
    out.push({ type, value })
  }
}

function readQuoted(src: string, start: number, quote: string, multiline: boolean): number {
  let i = start + 1
  const n = src.length
  while (i < n) {
    const ch = src[i]
    if (ch === '\\' && i + 1 < n) {
      i += 2
      continue
    }
    if (ch === quote) return i + 1
    if (!multiline && ch === '\n') return i
    i += 1
  }
  return n
}

function tokenizeJson(src: string): CodeToken[] {
  const out: CodeToken[] = []
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]
    if (ch === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i)
      const next = end === -1 ? n : end
      pushToken(out, 'comment', src.slice(i, next))
      i = next
      continue
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      const next = end === -1 ? n : end + 2
      pushToken(out, 'comment', src.slice(i, next))
      i = next
      continue
    }
    if (ch === '"') {
      const next = readQuoted(src, i, '"', false)
      let look = next
      while (look < n && (src[look] === ' ' || src[look] === '\t')) look += 1
      const isKey = src[look] === ':'
      pushToken(out, isKey ? 'attr' : 'string', src.slice(i, next))
      i = next
      continue
    }
    if (/[0-9-]/.test(ch)) {
      const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(i))
      if (m && !(ch === '-' && m[0] === '-')) {
        pushToken(out, 'number', m[0])
        i += m[0].length
        continue
      }
    }
    if (/[a-zA-Z]/.test(ch)) {
      const m = /^(?:true|false|null)\b/.exec(src.slice(i))
      if (m) {
        pushToken(out, 'keyword', m[0])
        i += m[0].length
        continue
      }
    }
    if ('{}[]:,'.includes(ch)) {
      pushToken(out, 'punctuation', ch)
      i += 1
      continue
    }
    pushToken(out, 'plain', ch)
    i += 1
  }
  return out
}

function tokenizeHtml(src: string): CodeToken[] {
  const out: CodeToken[] = []
  let i = 0
  const n = src.length
  while (i < n) {
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4)
      const next = end === -1 ? n : end + 3
      pushToken(out, 'comment', src.slice(i, next))
      i = next
      continue
    }
    if (src[i] === '<') {
      const tagMatch = /^<(\/?)([a-zA-Z!][a-zA-Z0-9:-]*)/.exec(src.slice(i))
      if (tagMatch) {
        pushToken(out, 'punctuation', '<' + tagMatch[1])
        pushToken(out, 'tag', tagMatch[2])
        i += tagMatch[0].length
        while (i < n && src[i] !== '>') {
          if (src[i] === '/' && src[i + 1] === '>') {
            pushToken(out, 'punctuation', '/>')
            i += 2
            break
          }
          if (src[i] === '"' || src[i] === "'") {
            const next = readQuoted(src, i, src[i], true)
            pushToken(out, 'string', src.slice(i, next))
            i = next
            continue
          }
          const attrM = /^([a-zA-Z_:][a-zA-Z0-9_.:-]*)/.exec(src.slice(i))
          if (attrM) {
            pushToken(out, 'attr', attrM[0])
            i += attrM[0].length
            continue
          }
          if (src[i] === '=') {
            pushToken(out, 'operator', '=')
            i += 1
            continue
          }
          pushToken(out, 'plain', src[i])
          i += 1
        }
        if (i < n && src[i] === '>') {
          pushToken(out, 'punctuation', '>')
          i += 1
        }
        continue
      }
    }
    pushToken(out, 'plain', src[i])
    i += 1
  }
  return out
}

function tokenizeCss(src: string): CodeToken[] {
  const out: CodeToken[] = []
  let i = 0
  const n = src.length
  let inBlock = 0
  while (i < n) {
    const ch = src[i]
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      const next = end === -1 ? n : end + 2
      pushToken(out, 'comment', src.slice(i, next))
      i = next
      continue
    }
    if (ch === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i)
      const next = end === -1 ? n : end
      pushToken(out, 'comment', src.slice(i, next))
      i = next
      continue
    }
    if (ch === '"' || ch === "'") {
      const next = readQuoted(src, i, ch, false)
      pushToken(out, 'string', src.slice(i, next))
      i = next
      continue
    }
    if (ch === '{') {
      inBlock += 1
      pushToken(out, 'punctuation', ch)
      i += 1
      continue
    }
    if (ch === '}') {
      inBlock = Math.max(0, inBlock - 1)
      pushToken(out, 'punctuation', ch)
      i += 1
      continue
    }
    if (ch === '@') {
      const m = /^@[a-zA-Z-]+/.exec(src.slice(i))
      if (m) {
        pushToken(out, 'keyword', m[0])
        i += m[0].length
        continue
      }
    }
    if (ch === '#' && inBlock > 0) {
      const m = /^#[0-9a-fA-F]{3,8}\b/.exec(src.slice(i))
      if (m) {
        pushToken(out, 'number', m[0])
        i += m[0].length
        continue
      }
    }
    if (inBlock > 0 && /[a-zA-Z-]/.test(ch)) {
      const m = /^([a-zA-Z-]+)(\s*:)/.exec(src.slice(i))
      if (m) {
        pushToken(out, 'property', m[1])
        pushToken(out, 'punctuation', m[2])
        i += m[0].length
        continue
      }
    }
    if (/[0-9]/.test(ch)) {
      const m = /^\d+(?:\.\d+)?(?:px|rem|em|vh|vw|dvh|%|ms|s|deg|fr)?\b/.exec(src.slice(i))
      if (m) {
        pushToken(out, 'number', m[0])
        i += m[0].length
        continue
      }
    }
    if (inBlock === 0 && (ch === '.' || ch === '#')) {
      const m = /^[.#][a-zA-Z_-][\w-]*/.exec(src.slice(i))
      if (m) {
        pushToken(out, 'tag', m[0])
        i += m[0].length
        continue
      }
    }
    if (':;,()'.includes(ch)) {
      pushToken(out, 'punctuation', ch)
      i += 1
      continue
    }
    pushToken(out, 'plain', ch)
    i += 1
  }
  return out
}

function tokenizeYaml(src: string): CodeToken[] {
  const out: CodeToken[] = []
  const lines = src.split('\n')
  for (let li = 0; li < lines.length; li++) {
    if (li > 0) pushToken(out, 'plain', '\n')
    const line = lines[li]
    const commentIdx = /(?:^|\s)#/.exec(line)
    const codePart = commentIdx ? line.slice(0, commentIdx.index + (commentIdx[0].startsWith('#') ? 0 : 1)) : line
    const commentPart = commentIdx ? line.slice(codePart.length) : ''

    const kv = /^(\s*(?:-\s+)?)([a-zA-Z0-9_.-]+)(:)(\s*)(.*)$/.exec(codePart)
    if (kv) {
      pushToken(out, 'punctuation', kv[1])
      pushToken(out, 'attr', kv[2])
      pushToken(out, 'punctuation', kv[3])
      pushToken(out, 'plain', kv[4])
      const val = kv[5]
      if (/^(?:true|false|null|~)$/i.test(val.trim())) {
        pushToken(out, 'keyword', val)
      } else if (/^-?\d+(?:\.\d+)?$/.test(val.trim())) {
        pushToken(out, 'number', val)
      } else if (val.startsWith('"') || val.startsWith("'")) {
        pushToken(out, 'string', val)
      } else {
        pushToken(out, 'string', val)
      }
    } else {
      pushToken(out, 'plain', codePart)
    }
    if (commentPart) pushToken(out, 'comment', commentPart)
  }
  return out
}

function tokenizeMarkdown(src: string): CodeToken[] {
  const out: CodeToken[] = []
  const lines = src.split('\n')
  for (let li = 0; li < lines.length; li++) {
    if (li > 0) pushToken(out, 'plain', '\n')
    const line = lines[li]
    if (/^\s*#{1,6}\s/.test(line)) {
      pushToken(out, 'keyword', line)
    } else if (/^\s*>/.test(line)) {
      pushToken(out, 'comment', line)
    } else if (/^\s*[-*+]\s/.test(line) || /^\s*\d+\.\s/.test(line)) {
      const m = /^(\s*(?:[-*+]|\d+\.)\s+)(.*)$/.exec(line)!
      pushToken(out, 'punctuation', m[1])
      pushToken(out, 'plain', m[2])
    } else {
      pushToken(out, 'plain', line)
    }
  }
  return out
}

function tokenizeGeneric(
  src: string,
  opts: {
    keywords: ReadonlySet<string>
    types?: ReadonlySet<string>
    caseInsensitive?: boolean
    hashComments?: boolean
    dashComments?: boolean
    slashComments?: boolean
    blockComments?: boolean
    backtickStrings?: boolean
    tripleQuotes?: boolean
    preprocessor?: boolean
  },
): CodeToken[] {
  const out: CodeToken[] = []
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]

    // Line comments
    if (opts.slashComments && ch === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i)
      const next = end === -1 ? n : end
      pushToken(out, 'comment', src.slice(i, next))
      i = next
      continue
    }
    if (opts.hashComments && ch === '#') {
      const end = src.indexOf('\n', i)
      const next = end === -1 ? n : end
      pushToken(out, 'comment', src.slice(i, next))
      i = next
      continue
    }
    if (opts.dashComments && ch === '-' && src[i + 1] === '-') {
      const end = src.indexOf('\n', i)
      const next = end === -1 ? n : end
      pushToken(out, 'comment', src.slice(i, next))
      i = next
      continue
    }
    // Block comments /* ... */
    if (opts.blockComments && ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      const next = end === -1 ? n : end + 2
      pushToken(out, 'comment', src.slice(i, next))
      i = next
      continue
    }
    // C preprocessor directives (#include, #define, ...)
    if (opts.preprocessor && ch === '#' && (i === 0 || src[i - 1] === '\n')) {
      const m = /^#\s*[a-zA-Z_]\w*/.exec(src.slice(i))
      if (m) {
        pushToken(out, 'keyword', m[0])
        i += m[0].length
        continue
      }
    }
    // Triple-quoted strings (Python)
    if (opts.tripleQuotes && (src.startsWith('"""', i) || src.startsWith("'''", i))) {
      const delim = src.slice(i, i + 3)
      const end = src.indexOf(delim, i + 3)
      const next = end === -1 ? n : end + 3
      pushToken(out, 'string', src.slice(i, next))
      i = next
      continue
    }
    // Strings
    if (ch === '"' || ch === "'" || (opts.backtickStrings && ch === '`')) {
      const next = readQuoted(src, i, ch, ch === '`')
      pushToken(out, 'string', src.slice(i, next))
      i = next
      continue
    }
    // Decorators / attributes (@decorator)
    if (ch === '@' && /[a-zA-Z_]/.test(src[i + 1] ?? '')) {
      const m = /^@[a-zA-Z_][\w.]*/.exec(src.slice(i))
      if (m) {
        pushToken(out, 'attr', m[0])
        i += m[0].length
        continue
      }
    }
    // Shell variables ($VAR, ${VAR})
    if (opts.hashComments && ch === '$' && /[{a-zA-Z_0-9@#?*]/.test(src[i + 1] ?? '')) {
      const m = /^\$(?:\{[^}\n]+\}|[a-zA-Z_]\w*|[0-9@#?*])/.exec(src.slice(i))
      if (m) {
        pushToken(out, 'property', m[0])
        i += m[0].length
        continue
      }
    }
    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[a-zA-Z_$]/.test(src[i - 1]))) {
      const m = /^(?:0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?n?)/.exec(src.slice(i))
      if (m) {
        pushToken(out, 'number', m[0])
        i += m[0].length
        continue
      }
    }
    // Identifiers / keywords / types / function calls
    if (/[a-zA-Z_$]/.test(ch)) {
      const m = /^[a-zA-Z_$][\w$]*/.exec(src.slice(i))!
      const word = m[0]
      const lookup = opts.caseInsensitive ? word.toLowerCase() : word
      const after = i + word.length
      if (opts.keywords.has(lookup)) {
        pushToken(out, 'keyword', word)
      } else if (opts.types?.has(lookup)) {
        pushToken(out, 'type', word)
      } else if (src[after] === '(') {
        pushToken(out, 'function', word)
      } else if (i > 0 && src[i - 1] === '.') {
        pushToken(out, 'property', word)
      } else if (/^[A-Z][a-zA-Z0-9]*$/.test(word) && word.length > 1 && /[a-z]/.test(word)) {
        pushToken(out, 'type', word)
      } else {
        pushToken(out, 'plain', word)
      }
      i = after
      continue
    }
    // Operators
    if ('=+-*/%&|^!<>?:~'.includes(ch)) {
      pushToken(out, 'operator', ch)
      i += 1
      continue
    }
    // Punctuation
    if ('{}[]().,;'.includes(ch)) {
      pushToken(out, 'punctuation', ch)
      i += 1
      continue
    }
    pushToken(out, 'plain', ch)
    i += 1
  }
  return out
}

export function tokenizeCode(code: string, language: Exclude<CodeLanguageId, 'auto'>): CodeToken[] {
  if (!code) return []
  switch (language) {
    case 'plaintext':
      return [{ type: 'plain', value: code }]
    case 'json':
      return tokenizeJson(code)
    case 'html':
      return tokenizeHtml(code)
    case 'css':
      return tokenizeCss(code)
    case 'yaml':
      return tokenizeYaml(code)
    case 'markdown':
      return tokenizeMarkdown(code)
    case 'typescript':
    case 'javascript':
      return tokenizeGeneric(code, {
        keywords: JS_KEYWORDS,
        types: JS_TYPES,
        slashComments: true,
        blockComments: true,
        backtickStrings: true,
      })
    case 'python':
      return tokenizeGeneric(code, {
        keywords: PY_KEYWORDS,
        types: PY_TYPES,
        hashComments: true,
        tripleQuotes: true,
      })
    case 'bash':
      return tokenizeGeneric(code, {
        keywords: BASH_KEYWORDS,
        hashComments: true,
        backtickStrings: true,
      })
    case 'sql':
      return tokenizeGeneric(code, {
        keywords: SQL_KEYWORDS,
        types: SQL_TYPES,
        caseInsensitive: true,
        dashComments: true,
        blockComments: true,
      })
    case 'go':
      return tokenizeGeneric(code, {
        keywords: GO_KEYWORDS,
        types: GO_TYPES,
        slashComments: true,
        blockComments: true,
        backtickStrings: true,
      })
    case 'rust':
      return tokenizeGeneric(code, {
        keywords: RUST_KEYWORDS,
        types: RUST_TYPES,
        slashComments: true,
        blockComments: true,
      })
    case 'java':
      return tokenizeGeneric(code, {
        keywords: JAVA_KEYWORDS,
        types: JAVA_TYPES,
        slashComments: true,
        blockComments: true,
      })
    case 'c':
      return tokenizeGeneric(code, {
        keywords: C_KEYWORDS,
        types: C_TYPES,
        slashComments: true,
        blockComments: true,
        preprocessor: true,
      })
    case 'swift':
      return tokenizeGeneric(code, {
        keywords: SWIFT_KEYWORDS,
        types: SWIFT_TYPES,
        slashComments: true,
        blockComments: true,
      })
  }
}

/**
 * Split a flat token array into per-line token arrays (`lines.length === code.split('\n').length`).
 */
export function splitTokensByLine(tokens: readonly CodeToken[], lineCount: number): CodeToken[][] {
  const lines: CodeToken[][] = [[]]
  for (const token of tokens) {
    if (!token.value.includes('\n')) {
      lines[lines.length - 1].push(token)
      continue
    }
    const parts = token.value.split('\n')
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) lines.push([])
      if (parts[i]) lines[lines.length - 1].push({ type: token.type, value: parts[i] })
    }
  }
  while (lines.length < lineCount) lines.push([])
  return lines
}

function lineIndent(line: string): number {
  let w = 0
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') w += 1
    else if (line[i] === '\t') w += 2
    else break
  }
  return w
}

/**
 * Compute foldable multi-line regions (`startLine -> endLine`, 0-based inclusive).
 * Supports brace/bracket/paren blocks, multi-line comments, and indentation blocks
 * (for Python, YAML, Markdown, Bash, etc.).
 */
export function computeFoldRanges(code: string, language: Exclude<CodeLanguageId, 'auto'>): Map<number, number> {
  const ranges = new Map<number, number>()
  const lines = code.split('\n')
  if (lines.length < 2) return ranges

  const indentBased = language === 'python' || language === 'yaml' || language === 'markdown'

  // 1. Brace / bracket / comment folding (skipping strings and single-line comments)
  if (!indentBased) {
    const tokens = tokenizeCode(code, language)
    const stack: Array<{ ch: string; line: number }> = []
    let line = 0
    for (const token of tokens) {
      if (token.type === 'comment' && token.value.includes('\n')) {
        const span = token.value.split('\n').length - 1
        if (span >= 1 && !ranges.has(line)) {
          ranges.set(line, line + span)
        }
        line += span
        continue
      }
      if (token.type === 'punctuation') {
        for (let k = 0; k < token.value.length; k++) {
          const ch = token.value[k]
          if (ch === '{' || ch === '[' || ch === '(') {
            stack.push({ ch, line })
          } else if (ch === '}' || ch === ']' || ch === ')') {
            const matchOpen = ch === '}' ? '{' : ch === ']' ? '[' : '('
            for (let s = stack.length - 1; s >= 0; s--) {
              if (stack[s].ch === matchOpen) {
                const startLine = stack[s].line
                stack.splice(s)
                if (line > startLine && !ranges.has(startLine)) {
                  ranges.set(startLine, line)
                }
                break
              }
            }
          }
        }
      }
      for (let k = 0; k < token.value.length; k++) {
        if (token.value[k] === '\n') line += 1
      }
    }
  }

  // 2. Indentation-based folding (for Python/YAML/Markdown, or as fallback when no brace range on that line)
  if (indentBased || ranges.size === 0) {
    for (let i = 0; i < lines.length - 1; i++) {
      if (ranges.has(i)) continue
      const cur = lines[i]
      if (!cur.trim()) continue
      const curIndent = lineIndent(cur)
      // Find next non-empty line
      let j = i + 1
      while (j < lines.length && !lines[j].trim()) j += 1
      if (j >= lines.length) continue
      if (lineIndent(lines[j]) <= curIndent) continue
      let endLine = j
      for (let k = j + 1; k < lines.length; k++) {
        if (!lines[k].trim()) continue
        if (lineIndent(lines[k]) > curIndent) {
          endLine = k
        } else {
          break
        }
      }
      if (endLine > i) {
        ranges.set(i, endLine)
      }
    }
  }

  return ranges
}
