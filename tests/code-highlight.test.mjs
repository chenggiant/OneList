import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CODE_LANGUAGES,
  computeFoldRanges,
  detectCodeLanguage,
  normalizeCodeLanguage,
  resolveEffectiveLanguage,
  splitTokensByLine,
  tokenizeCode,
} from '../src/editor/codeHighlight.ts'

const SAMPLES = {
  typescript: `interface User {\n  id: number\n  name: string\n}\n\nexport function greet(user: User): string {\n  // Say hi\n  return \`Hello, \${user.name}!\`\n}`,
  javascript: `const items = [1, 2, 3]\nfunction sum(arr) {\n  return arr.reduce((a, b) => a + b, 0)\n}`,
  python: `def fib(n: int) -> int:\n    # Recursive fibonacci\n    if n <= 1:\n        return n\n    return fib(n - 1) + fib(n - 2)`,
  json: `{\n  "name": "OneList",\n  "version": 3,\n  "enabled": true,\n  "tags": ["a", "b"]\n}`,
  sql: `SELECT id, layout_mode\nFROM nodes\nWHERE code_language IS NOT NULL\nORDER BY updated_at DESC;`,
  bash: `#!/bin/bash\nexport NODE_ENV=production\nnpm run build && echo "done $NODE_ENV"`,
  html: `<!DOCTYPE html>\n<div class="card" data-id="1">\n  <!-- note -->\n  <span>Hi</span>\n</div>`,
  css: `.code-block {\n  color: #1f2328;\n  padding: 10px 12px;\n}`,
  go: `package main\n\nfunc add(a int, b int) int {\n\tresult := a + b\n\treturn result\n}`,
  rust: `pub fn main() {\n    let mut count: usize = 0;\n    count += 1;\n}`,
  java: `public class App {\n  public static void main(String[] args) {\n    System.out.println("ok");\n  }\n}`,
  c: `#include <stdio.h>\nint main() {\n  /* greet */\n  return 0;\n}`,
  swift: `struct Item {\n    let id: Int\n    func label() -> String {\n        guard let x = Optional(id) else { return "" }\n        return "\\(x)"\n    }\n}`,
  yaml: `app:\n  name: OneList\n  port: 8000\n  enabled: true`,
  markdown: `# Heading\n- bullet item\n> quote line`,
  plaintext: `Just plain text\nwith two lines`,
}

test('tokenizeCode preserves exact source characters across all supported languages', () => {
  for (const lang of CODE_LANGUAGES) {
    if (lang.id === 'auto') continue
    const sample = SAMPLES[lang.id]
    assert.ok(sample !== undefined, `missing sample for ${lang.id}`)
    const tokens = tokenizeCode(sample, lang.id)
    assert.equal(tokens.map(t => t.value).join(''), sample, `lossless invariant failed for ${lang.id}`)

    const lineCount = sample.split('\n').length
    const byLine = splitTokensByLine(tokens, lineCount)
    assert.equal(byLine.length, lineCount)
    assert.equal(
      byLine.map(line => line.map(t => t.value).join('')).join('\n'),
      sample,
      `splitTokensByLine lossless invariant failed for ${lang.id}`,
    )
  }
})

test('detectCodeLanguage and normalizeCodeLanguage resolve common languages and aliases', () => {
  assert.equal(normalizeCodeLanguage(null), 'auto')
  assert.equal(normalizeCodeLanguage('ts'), 'typescript')
  assert.equal(normalizeCodeLanguage('PY'), 'python')
  assert.equal(normalizeCodeLanguage('sh'), 'bash')
  assert.equal(normalizeCodeLanguage('yml'), 'yaml')
  assert.equal(normalizeCodeLanguage('unknown-xyz'), 'plaintext')

  assert.equal(detectCodeLanguage(SAMPLES.typescript), 'typescript')
  assert.equal(detectCodeLanguage(SAMPLES.python), 'python')
  assert.equal(detectCodeLanguage(SAMPLES.json), 'json')
  assert.equal(detectCodeLanguage(SAMPLES.sql), 'sql')
  assert.equal(detectCodeLanguage(SAMPLES.bash), 'bash')
  assert.equal(detectCodeLanguage(SAMPLES.html), 'html')
  assert.equal(detectCodeLanguage(SAMPLES.go), 'go')
  assert.equal(detectCodeLanguage(SAMPLES.rust), 'rust')
  assert.equal(detectCodeLanguage(SAMPLES.c), 'c')
  assert.equal(detectCodeLanguage(SAMPLES.swift), 'swift')

  assert.equal(resolveEffectiveLanguage(SAMPLES.python, null), 'python')
  assert.equal(resolveEffectiveLanguage(SAMPLES.python, 'plaintext'), 'plaintext')
})

test('tokenizeCode classifies keywords, strings, comments, numbers, functions, and JSON keys', () => {
  const tsTokens = tokenizeCode(SAMPLES.typescript, 'typescript')
  assert.ok(tsTokens.some(t => t.type === 'keyword' && t.value === 'interface'))
  assert.ok(tsTokens.some(t => t.type === 'keyword' && t.value === 'function'))
  assert.ok(tsTokens.some(t => t.type === 'function' && t.value === 'greet'))
  assert.ok(tsTokens.some(t => t.type === 'comment' && t.value.includes('Say hi')))
  assert.ok(tsTokens.some(t => t.type === 'string' && t.value.startsWith('`')))

  const jsonTokens = tokenizeCode(SAMPLES.json, 'json')
  assert.ok(jsonTokens.some(t => t.type === 'attr' && t.value === '"name"'))
  assert.ok(jsonTokens.some(t => t.type === 'string' && t.value === '"OneList"'))
  assert.ok(jsonTokens.some(t => t.type === 'number' && t.value === '3'))
  assert.ok(jsonTokens.some(t => t.type === 'keyword' && t.value === 'true'))
})

test('computeFoldRanges detects brace blocks, multi-line comments, and Python/YAML indentation blocks', () => {
  const tsFolds = computeFoldRanges(SAMPLES.typescript, 'typescript')
  assert.equal(tsFolds.get(0), 3) // interface User { ... }
  assert.equal(tsFolds.get(5), 8) // export function greet(...) { ... }

  const pyFolds = computeFoldRanges(SAMPLES.python, 'python')
  assert.equal(pyFolds.get(0), 4) // def fib(...) -> lines 0..4
  assert.equal(pyFolds.get(2), 3) // if n <= 1: -> lines 2..3

  const yamlFolds = computeFoldRanges(SAMPLES.yaml, 'yaml')
  assert.equal(yamlFolds.get(0), 3) // app: -> lines 0..3

  const commentFolds = computeFoldRanges('/*\n * multi\n */\nconst x = 1', 'javascript')
  assert.equal(commentFolds.get(0), 2)
})
