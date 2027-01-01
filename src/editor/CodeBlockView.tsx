import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { findTextTermMatches, resolveHighlightTerms, type Query } from '../search'
import {
  CODE_LANGUAGES,
  codeLanguageLabel,
  computeFoldRanges,
  normalizeCodeLanguage,
  resolveEffectiveLanguage,
  splitTokensByLine,
  tokenizeCode,
  type CodeToken,
} from './codeHighlight'
import { Icon } from '../icons'
import './code-block.css'

function renderTokenWithSearch(
  token: CodeToken,
  searchTerms: ReturnType<typeof resolveHighlightTerms>['textTerms'],
  fullText: string,
  tokenOffset: number,
  keyPrefix: string,
): ReactNode {
  const cls = token.type === 'plain' ? undefined : `tok-${token.type}`
  if (!searchTerms.length || !token.value) {
    return cls ? <span key={keyPrefix} className={cls}>{token.value}</span> : token.value
  }
  const rawMatches: Array<{ start: number; end: number }> = []
  for (const term of searchTerms) {
    for (const m of findTextTermMatches(token.value, term, fullText, tokenOffset)) {
      rawMatches.push(m)
    }
  }
  if (!rawMatches.length) {
    return cls ? <span key={keyPrefix} className={cls}>{token.value}</span> : token.value
  }
  rawMatches.sort((a, b) => a.start - b.start || b.end - a.end)
  const matches: Array<{ start: number; end: number }> = []
  for (const m of rawMatches) {
    const prev = matches[matches.length - 1]
    if (!prev || m.start >= prev.end) matches.push({ ...m })
    else if (m.end > prev.end) prev.end = m.end
  }
  const parts: ReactNode[] = []
  let cursor = 0
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]
    if (m.start > cursor) {
      parts.push(token.value.slice(cursor, m.start))
    }
    parts.push(
      <mark key={`${keyPrefix}-m-${i}`} className="wf-inline-match">
        {token.value.slice(m.start, m.end)}
      </mark>,
    )
    cursor = m.end
  }
  if (cursor < token.value.length) {
    parts.push(token.value.slice(cursor))
  }
  return <span key={keyPrefix} className={cls}>{parts}</span>
}

export function CodeBlockView({
  text,
  codeLanguage,
  searchQuery,
  searchHit,
  copied,
  onCopy,
  onChangeLanguage,
  editorElement,
}: {
  text: string
  codeLanguage: string | null | undefined
  searchQuery?: Query
  searchHit?: boolean
  copied: boolean
  onCopy: () => void
  onChangeLanguage?: (lang: string | null) => void
  editorElement: ReactNode
}) {
  const [blockFolded, setBlockFolded] = useState(false)
  const [foldedStarts, setFoldedStarts] = useState<Set<number>>(() => new Set())

  const selectedLang = normalizeCodeLanguage(codeLanguage)
  const effectiveLang = useMemo(
    () => resolveEffectiveLanguage(text, codeLanguage),
    [text, codeLanguage],
  )
  const lines = useMemo(() => (text.length === 0 ? [''] : text.split('\n')), [text])
  const lineCount = lines.length

  const tokens = useMemo(() => tokenizeCode(text, effectiveLang), [text, effectiveLang])
  const lineTokens = useMemo(() => splitTokensByLine(tokens, lineCount), [tokens, lineCount])
  const foldRanges = useMemo(() => computeFoldRanges(text, effectiveLang), [text, effectiveLang])

  // Prune any folded start lines that no longer have a valid fold range after edits
  useEffect(() => {
    setFoldedStarts(prev => {
      if (prev.size === 0) return prev
      let changed = false
      const next = new Set<number>()
      for (const startLine of prev) {
        if (foldRanges.has(startLine)) next.add(startLine)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [foldRanges])

  // Compute hidden lines from active region folds
  const hiddenLines = useMemo(() => {
    const hidden = new Set<number>()
    for (const startLine of foldedStarts) {
      const endLine = foldRanges.get(startLine)
      if (endLine === undefined) continue
      for (let i = startLine + 1; i <= endLine; i++) {
        hidden.add(i)
      }
    }
    return hidden
  }, [foldedStarts, foldRanges])

  const hasRegionFold = hiddenLines.size > 0

  // Line start offsets for search highlighting
  const lineOffsets = useMemo(() => {
    const offsets: number[] = []
    let pos = 0
    for (let i = 0; i < lines.length; i++) {
      offsets.push(pos)
      pos += lines[i].length + 1
    }
    return offsets
  }, [lines])

  const searchTerms = useMemo(() => {
    if (!searchHit || !searchQuery?.text.length || !text) return []
    return resolveHighlightTerms(text, searchQuery, 'text').textTerms
  }, [searchHit, searchQuery, text])

  const autoLabel = selectedLang === 'auto'
    ? (effectiveLang === 'plaintext' ? 'Auto' : `Auto (${codeLanguageLabel(effectiveLang)})`)
    : codeLanguageLabel(selectedLang)

  function toggleRegionFold(startLine: number) {
    setFoldedStarts(prev => {
      const next = new Set(prev)
      if (next.has(startLine)) next.delete(startLine)
      else next.add(startLine)
      return next
    })
  }

  function renderSyntaxLine(lineIdx: number): ReactNode {
    const toks = lineTokens[lineIdx] ?? []
    if (toks.length === 0) return '\u200b'
    let offset = lineOffsets[lineIdx] ?? 0
    return toks.map((tok, ti) => {
      const node = renderTokenWithSearch(tok, searchTerms, text, offset, `l${lineIdx}-t${ti}`)
      offset += tok.value.length
      return node
    })
  }

  // First non-empty line index for whole-block folded summary
  const previewLineIdx = useMemo(() => {
    const idx = lines.findIndex(l => l.trim().length > 0)
    return idx >= 0 ? idx : 0
  }, [lines])

  return (
    <div
      className={
        'code-block-shell'
        + (blockFolded ? ' is-block-folded' : '')
        + (hasRegionFold ? ' has-region-fold' : '')
      }
      data-testid="code-block-shell"
      data-code-language={effectiveLang}
      data-code-folded={blockFolded ? 'true' : 'false'}
      onFocusCapture={() => {
        if (blockFolded) setBlockFolded(false)
        if (hasRegionFold) setFoldedStarts(new Set())
      }}
    >
      <div className="code-block-header" data-testid="code-block-header">
        <div className="code-block-header-left">
          <button
            type="button"
            className="code-block-fold-btn"
            data-testid="code-block-fold-toggle"
            aria-expanded={!blockFolded}
            aria-label={blockFolded ? 'Expand code block' : 'Fold code block'}
            title={blockFolded ? 'Expand code block' : 'Fold code block'}
            onMouseDown={event => event.preventDefault()}
            onClick={() => setBlockFolded(prev => !prev)}
          >
            <Icon name={blockFolded ? 'right' : 'down'} size={12} />
          </button>

          <select
            className="code-block-lang-select"
            data-testid="code-block-lang-select"
            aria-label="Code language"
            value={selectedLang}
            onMouseDown={event => event.stopPropagation()}
            onClick={event => event.stopPropagation()}
            onChange={event => {
              const next = event.target.value
              onChangeLanguage?.(next === 'auto' ? null : next)
            }}
          >
            <option value="auto">{autoLabel}</option>
            {CODE_LANGUAGES.filter(l => l.id !== 'auto').map(lang => (
              <option key={lang.id} value={lang.id}>
                {lang.label}
              </option>
            ))}
          </select>

          <span className="code-block-meta" data-testid="code-block-line-count">
            {lineCount} {lineCount === 1 ? 'line' : 'lines'}
          </span>
        </div>

        <div className="code-block-header-right">
          {hasRegionFold && !blockFolded && (
            <button
              type="button"
              className="code-block-action-btn"
              data-testid="code-block-unfold-all"
              onMouseDown={event => event.preventDefault()}
              onClick={() => setFoldedStarts(new Set())}
            >
              Unfold all
            </button>
          )}
          <button
            type="button"
            className="code-block-copy"
            data-testid="code-block-copy"
            aria-label="Copy code"
            title="Copy code"
            onMouseDown={event => event.preventDefault()}
            onClick={onCopy}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>

      {blockFolded && (
        <button
          type="button"
          className="code-block-folded-preview"
          data-testid="code-block-folded-preview"
          onClick={() => setBlockFolded(false)}
        >
          <span className="code-block-folded-snippet">{renderSyntaxLine(previewLineIdx)}</span>
          {lineCount > 1 && (
            <span className="code-fold-pill">+{lineCount - 1} {lineCount - 1 === 1 ? 'line' : 'lines'}</span>
          )}
        </button>
      )}

      <div className={'code-block-body' + (blockFolded ? ' is-hidden' : '')}>
        <div className="code-block-scroller">
          <div className="code-gutter" data-testid="code-block-gutter" aria-hidden="true">
            {lines.map((_, lineIdx) => {
              if (hiddenLines.has(lineIdx)) return null
              const foldEnd = foldRanges.get(lineIdx)
              const isFolded = foldedStarts.has(lineIdx)
              return (
                <div key={lineIdx} className="code-gutter-line">
                  <span className="code-line-num" data-testid="code-line-number">
                    {lineIdx + 1}
                  </span>
                  {foldEnd !== undefined ? (
                    <button
                      type="button"
                      className={'code-gutter-fold' + (isFolded ? ' is-folded' : '')}
                      data-testid="code-fold-gutter-btn"
                      data-fold-line={lineIdx}
                      aria-expanded={!isFolded}
                      aria-label={isFolded ? `Unfold lines ${lineIdx + 1} to ${foldEnd + 1}` : `Fold lines ${lineIdx + 1} to ${foldEnd + 1}`}
                      tabIndex={-1}
                      onMouseDown={event => {
                        event.preventDefault()
                        event.stopPropagation()
                      }}
                      onClick={event => {
                        event.stopPropagation()
                        toggleRegionFold(lineIdx)
                      }}
                    >
                      <Icon name={isFolded ? 'right' : 'down'} size={10} />
                    </button>
                  ) : (
                    <span className="code-gutter-fold-spacer" />
                  )}
                </div>
              )
            })}
          </div>

          <div className="code-surface">
            <div className={'code-editor-layer' + (hasRegionFold ? ' is-region-folded' : '')}>
              {editorElement}
            </div>

            {!hasRegionFold ? (
              <div
                className="code-syntax-preview"
                data-testid="code-syntax-preview"
                aria-hidden="true"
              >
                {text.length > 0 ? (
                  lines.map((_, lineIdx) => (
                    <span key={lineIdx} className="code-syntax-line">
                      {lineIdx > 0 ? '\n' : null}
                      {renderSyntaxLine(lineIdx)}
                    </span>
                  ))
                ) : (
                  '\u200b'
                )}
              </div>
            ) : (
              <div
                className="code-syntax-preview code-folded-view"
                data-testid="code-folded-view"
                onClick={event => {
                  if ((event.target as HTMLElement).closest('[data-testid="code-fold-pill"]')) return
                  setFoldedStarts(new Set())
                  const surface = event.currentTarget.parentElement
                  const editable = surface?.querySelector<HTMLElement>('[data-testid="node-content"]')
                  requestAnimationFrame(() => editable?.focus())
                }}
              >
                {lines.map((_, lineIdx) => {
                  if (hiddenLines.has(lineIdx)) return null
                  const foldEnd = foldRanges.get(lineIdx)
                  const isFolded = foldEnd !== undefined && foldedStarts.has(lineIdx)
                  const hiddenCount = isFolded ? foldEnd - lineIdx : 0
                  return (
                    <div key={lineIdx} className="code-folded-line">
                      <span>{renderSyntaxLine(lineIdx)}</span>
                      {isFolded && (
                        <button
                          type="button"
                          className="code-fold-pill"
                          data-testid="code-fold-pill"
                          data-fold-line={lineIdx}
                          onMouseDown={event => event.preventDefault()}
                          onClick={event => {
                            event.stopPropagation()
                            toggleRegionFold(lineIdx)
                          }}
                        >
                          ··· {hiddenCount} {hiddenCount === 1 ? 'line' : 'lines'}
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
