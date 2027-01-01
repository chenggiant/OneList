import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import { restoreCaret, selectionOffset, selectionRect } from '../caret'
import { dateQuery, type InlineDateMatch } from '../dates'
import { snapOffsetOutOfDate } from './richText'
import {
  hasStructuredMarkdown,
  parseHtmlPaste,
  parseMarkdownPaste,
  type ParsedPasteItem,
} from './pasteParser'

export type { ParsedPasteItem }

export type LinkQueryState = {
  placementId: string
  nodeId: string
  tokenStart: number
  tokenEnd: number
  query: string
  rect: { left: number; top: number; bottom: number; right: number; width: number; height: number }
}

export type MirrorQueryState = LinkQueryState
export type SlashQueryState = LinkQueryState
export type DateQueryState = InlineDateMatch & {
  placementId: string
  nodeId: string
  rect: { left: number; top: number; bottom: number; right: number; width: number; height: number }
}
export type PastedLine = { text: string; indent: number }

export function parsePastedLines(raw: string): PastedLine[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
  const nonEmpty: Array<{ text: string; spaces: number }> = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let spaces = 0
    for (const ch of line) {
      if (ch === '\t') spaces += 2
      else if (ch === ' ') spaces += 1
      else break
    }
    const stripped = trimmed.replace(/^(?:[-*•]\s+)/, '')
    nonEmpty.push({ text: stripped || trimmed, spaces })
  }
  if (nonEmpty.length < 2) return []
  const stops = [...new Set(nonEmpty.map(item => item.spaces))].sort((a, b) => a - b)
  return nonEmpty.map(item => ({
    text: item.text,
    indent: stops.indexOf(item.spaces),
  }))
}

type Props = {
  placementId: string
  nodeId: string
  text: string
  isCodeBlock?: boolean
  existingDateRanges?: ReadonlyArray<{ start: number; end: number }>
  existingReferenceRanges?: ReadonlyArray<{ start: number; end: number }>
  onInput: (value: string, before: { start: number; end: number } | undefined, after: { start: number; end: number }) => void
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>, composing: boolean, currentText: string) => void
  onLinkQuery: (state: LinkQueryState | null) => void
  onMirrorQuery?: (state: MirrorQueryState | null) => void
  onSlashQuery?: (state: SlashQueryState | null) => void
  onDateQuery?: (state: DateQueryState | null) => void
  onPasteFiles?: (files: File[]) => void
  onPasteClipboard?: (clipboard: DataTransfer, selection: { start: number; end: number }) => boolean
  onPasteStructured?: (items: ParsedPasteItem[]) => void
  onPasteLines?: (lines: PastedLine[]) => void
  onPasteText?: (text: string, selection: { start: number; end: number }) => boolean
  onSuggest?: (text: string, caret: number) => void
  onBlur?: () => void
}

export function linkQuery(
  text: string,
  caret: number,
  existingReferenceRanges?: ReadonlyArray<{ start: number; end: number }>,
) {
  const prefix = text.slice(0, caret)
  const tokenStart = prefix.lastIndexOf('[[')
  if (tokenStart < 0) return null
  const query = text.slice(tokenStart + 2, caret)
  if (query.includes(']]') || query.includes('[[') || query.includes('\n')) return null
  const tail = text.slice(caret)
  const close = tail.indexOf(']]')
  if (close >= 0) {
    const nextOpen = tail.indexOf('[[')
    const newline = tail.indexOf('\n')
    if ((nextOpen < 0 || close < nextOpen) && (newline < 0 || close < newline)) {
      const closeEnd = caret + close + 2
      if (existingReferenceRanges?.some(range => range.start === tokenStart && range.end >= tokenStart + 4 && caret <= range.end + 1)) {
        return null
      }
      return { tokenStart, tokenEnd: closeEnd, query: text.slice(tokenStart + 2, caret + close) }
    }
  }
  return { tokenStart, tokenEnd: caret, query }
}

export function mirrorQuery(text: string, caret: number) {
  const prefix = text.slice(0, caret)
  const tokenStart = prefix.lastIndexOf('((')
  if (tokenStart < 0) return null
  const query = text.slice(tokenStart + 2, caret)
  if (query.includes('))') || query.includes('((') || query.includes('\n')) return null
  const tail = text.slice(caret)
  const close = tail.indexOf('))')
  if (close >= 0) {
    const nextOpen = tail.indexOf('((')
    const newline = tail.indexOf('\n')
    if ((nextOpen < 0 || close < nextOpen) && (newline < 0 || close < newline)) return null
  }
  return { tokenStart, tokenEnd: caret, query }
}

export function slashQuery(text: string, caret: number) {
  const prefix = text.slice(0, caret)
  const match = /(?:^|\s)(\/((?:[a-zA-Z0-9-]+(?: [a-zA-Z0-9-]*){0,3})?))$/.exec(prefix)
  if (!match) return null
  const raw = match[1]
  const cmd = match[2]
  const tokenStart = caret - raw.length
  return { tokenStart, tokenEnd: caret, query: cmd }
}

export function syncPlainContentDom(element: HTMLElement, text: string, isCodeBlock: boolean) {
  if (!isCodeBlock && !text.endsWith('\n')) {
    if (element.textContent === text && element.children.length === 0) return
    const focused = document.activeElement === element
    const saved = focused ? selectionOffset() : null
    element.textContent = text
    if (saved) {
      const placementId = element.closest<HTMLElement>('[data-placement-id]')?.dataset.placementId
      if (placementId) restoreCaret(placementId, saved.start, saved.end)
    }
    return
  }
  const needsSentinel = text.endsWith('\n')
  const last = element.lastChild
  const hasSentinel = Boolean(last instanceof HTMLBRElement && last.dataset.codeSentinel === 'true')
  if (element.textContent === text) {
    if (needsSentinel && !hasSentinel) {
      const br = document.createElement('br')
      br.dataset.codeSentinel = 'true'
      element.appendChild(br)
    } else if (!needsSentinel && hasSentinel && last) {
      last.remove()
    }
    return
  }
  const focused = document.activeElement === element
  const saved = focused ? selectionOffset() : null
  element.textContent = text
  if (needsSentinel) {
    const br = document.createElement('br')
    br.dataset.codeSentinel = 'true'
    element.appendChild(br)
  }
  if (saved) {
    const placementId = element.closest<HTMLElement>('[data-placement-id]')?.dataset.placementId
    if (placementId) restoreCaret(placementId, saved.start, saved.end)
  }
}

export function PlainTextEditor({
  placementId,
  nodeId,
  text,
  isCodeBlock = false,
  existingDateRanges,
  existingReferenceRanges,
  onInput,
  onKeyDown,
  onLinkQuery,
  onMirrorQuery,
  onSlashQuery,
  onDateQuery,
  onPasteFiles,
  onPasteClipboard,
  onPasteStructured,
  onPasteLines,
  onPasteText,
  onSuggest,
  onBlur,
}: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const lastCompositionEndRef = useRef(0)
  const preCompositionTextRef = useRef(text)
  const before = useRef<{ start: number; end: number } | undefined>(undefined)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element || composing.current) return
    syncPlainContentDom(element, text, isCodeBlock)
  }, [text, isCodeBlock])

  function publishTrigger(
    parsed: { tokenStart: number; tokenEnd: number; query: string } | null,
    emit: ((state: LinkQueryState | null) => void) | undefined,
  ) {
    if (!emit) return
    if (!parsed) {
      emit(null)
      return
    }
    const rect = selectionRect()
    if (!rect) {
      emit(null)
      return
    }
    emit({
      placementId,
      nodeId,
      ...parsed,
      rect: { left: rect.left, top: rect.top, bottom: rect.bottom, right: rect.right, width: rect.width, height: rect.height },
    })
  }

  function publishDateTrigger(value: string, caret: number) {
    if (!onDateQuery) return
    const parsed = dateQuery(value, caret, existingDateRanges)
    if (!parsed) {
      onDateQuery(null)
      return
    }
    const rect = selectionRect()
    if (!rect) {
      onDateQuery(null)
      return
    }
    onDateQuery({
      placementId,
      nodeId,
      ...parsed,
      rect: { left: rect.left, top: rect.top, bottom: rect.bottom, right: rect.right, width: rect.width, height: rect.height },
    })
  }

  function publishTextState(value: string, caret: number) {
    if (isCodeBlock) {
      onLinkQuery(null)
      onMirrorQuery?.(null)
      onSlashQuery?.(null)
      onDateQuery?.(null)
      onSuggest?.('', 0)
      return
    }
    publishTrigger(linkQuery(value, caret, existingReferenceRanges), onLinkQuery)
    publishTrigger(mirrorQuery(value, caret), onMirrorQuery)
    const activeSlash = slashQuery(value, caret)
    publishTrigger(activeSlash, onSlashQuery)
    if (activeSlash) {
      onDateQuery?.(null)
    } else {
      publishDateTrigger(value, caret)
    }
    onSuggest?.(value, caret)
  }

  return (
    <div
      ref={ref}
      className="plain-content"
      contentEditable
      role="textbox"
      aria-label={'Edit ' + (text || 'Untitled')}
      data-testid="node-content"
      suppressContentEditableWarning
      spellCheck={false}
      onBeforeInput={() => { if (!composing.current) before.current = selectionOffset() }}
      onKeyDown={event => {
        if (!composing.current) before.current = selectionOffset()
        const safariPostCompEnter = event.key === 'Enter'
          && !composing.current
          && !event.nativeEvent.isComposing
          && performance.now() - lastCompositionEndRef.current < 80
        const currentText = event.currentTarget.textContent ?? ''
        const isComposingEvent = composing.current || event.nativeEvent.isComposing || safariPostCompEnter
        if (!isComposingEvent && !isCodeBlock && !event.metaKey && !event.ctrlKey && !event.altKey) {
          if (event.key === 'Backspace') {
            const sel = selectionOffset()
            if (
              sel.start === sel.end
              && currentText.slice(sel.start - 2, sel.start) === '[['
              && currentText.slice(sel.start, sel.start + 2) === ']]'
            ) {
              event.preventDefault()
              const nextValue = currentText.slice(0, sel.start - 1) + currentText.slice(sel.start + 2)
              const nextCaret = sel.start - 1
              syncPlainContentDom(event.currentTarget, nextValue, false)
              restoreCaret(placementId, nextCaret, nextCaret)
              const after = { start: nextCaret, end: nextCaret }
              onInput(nextValue, sel, after)
              before.current = after
              publishTextState(nextValue, nextCaret)
              return
            }
          } else if (event.key === ']') {
            const sel = selectionOffset()
            if (
              sel.start === sel.end
              && currentText[sel.start] === ']'
              && linkQuery(currentText, sel.start, existingReferenceRanges)
            ) {
              event.preventDefault()
              const nextCaret = sel.start + 1
              restoreCaret(placementId, nextCaret, nextCaret)
              before.current = { start: nextCaret, end: nextCaret }
              publishTextState(currentText, nextCaret)
              return
            }
          }
        }
        onKeyDown(event, isComposingEvent, currentText)
      }}
      onKeyUp={event => {
        if (composing.current || event.nativeEvent.isComposing || event.key === 'Escape' || isCodeBlock) return
        const value = event.currentTarget.textContent ?? ''
        const caret = selectionOffset().end
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
          publishTrigger(linkQuery(value, caret, existingReferenceRanges), onLinkQuery)
          publishTrigger(mirrorQuery(value, caret), onMirrorQuery)
          publishTrigger(slashQuery(value, caret), onSlashQuery)
          publishDateTrigger(value, caret)
        }
        onSuggest?.(value, caret)
      }}
      onMouseUp={event => {
        if (composing.current || isCodeBlock) return
        const value = event.currentTarget.textContent ?? ''
        const sel = selectionOffset()
        let caret = sel.end
        if (sel.start === sel.end && existingDateRanges?.length) {
          const snapped = snapOffsetOutOfDate(existingDateRanges, sel.start, 'nearest')
          if (snapped !== sel.start) {
            restoreCaret(placementId, snapped, snapped)
            caret = snapped
          }
        }
        before.current = { start: sel.start === sel.end ? caret : sel.start, end: caret }
        publishTextState(value, caret)
      }}
      onPaste={event => {
        const files = event.clipboardData?.files
        if (files && files.length > 0 && onPasteFiles) {
          event.preventDefault()
          onPasteFiles(Array.from(files))
          return
        }
        if (!event.clipboardData) return
        if (isCodeBlock) {
          const raw = (event.clipboardData.getData('text/plain') ?? '').replace(/\r\n?/g, '\n')
          event.preventDefault()
          const element = event.currentTarget
          const currentValue = element.textContent ?? ''
          const sel = selectionOffset()
          const nextValue = currentValue.slice(0, sel.start) + raw + currentValue.slice(sel.end)
          const nextCaret = sel.start + raw.length
          syncPlainContentDom(element, nextValue, true)
          restoreCaret(placementId, nextCaret, nextCaret)
          const after = { start: nextCaret, end: nextCaret }
          onInput(nextValue, sel, after)
          before.current = after
          return
        }
        const sel = selectionOffset()
        if (onPasteClipboard?.(event.clipboardData, sel)) {
          event.preventDefault()
          return
        }
        const raw = event.clipboardData.getData('text/plain') ?? ''
        const html = event.clipboardData.getData('text/html') ?? ''
        const single = raw.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '').replace(/\n+/g, ' ')
        const isSingleLine = !raw.replace(/\r\n?/g, '\n').trim().includes('\n')
        if (isSingleLine && onPasteText && single && onPasteText(single, sel)) {
          event.preventDefault()
          return
        }
        if (onPasteStructured) {
          if (html.trim()) {
            const htmlItems = parseHtmlPaste(html)
            const htmlIsRich = htmlItems.length >= 2
              || htmlItems.some(item => item.layoutMode !== 'list' || item.text.marks.length > 0 || item.completed)
            if (htmlIsRich) {
              event.preventDefault()
              onPasteStructured(htmlItems)
              return
            }
          }
          if (hasStructuredMarkdown(raw)) {
            const mdItems = parseMarkdownPaste(raw)
            if (mdItems.length > 0) {
              event.preventDefault()
              onPasteStructured(mdItems)
              return
            }
          }
        }
        if (onPasteLines && raw.includes('\n')) {
          const parsed = parsePastedLines(raw)
          if (parsed.length >= 2) {
            event.preventDefault()
            onPasteLines(parsed)
            return
          }
        }
        event.preventDefault()
        const element = event.currentTarget
        const currentValue = element.textContent ?? ''
        if (!isSingleLine && onPasteText?.(single, sel)) {
          return
        }
        const nextValue = currentValue.slice(0, sel.start) + single + currentValue.slice(sel.end)
        const nextCaret = sel.start + single.length
        syncPlainContentDom(element, nextValue, false)
        restoreCaret(placementId, nextCaret, nextCaret)
        const after = { start: nextCaret, end: nextCaret }
        onInput(nextValue, sel, after)
        before.current = after
        publishTextState(nextValue, nextCaret)
      }}
      onBlur={() => onBlur?.()}
      onCompositionStart={event => {
        composing.current = true
        preCompositionTextRef.current = event.currentTarget.textContent ?? text
        onLinkQuery(null)
        onMirrorQuery?.(null)
        onSlashQuery?.(null)
        onDateQuery?.(null)
        onSuggest?.('', 0)
      }}
      onCompositionEnd={event => {
        composing.current = false
        lastCompositionEndRef.current = performance.now()
        const value = event.currentTarget.textContent ?? ''
        const after = selectionOffset()
        if (value !== preCompositionTextRef.current || value !== text) {
          onInput(value, before.current, after)
        }
        before.current = after
        publishTextState(value, after.end)
      }}
      onInput={event => {
        if (composing.current) return
        const value = event.currentTarget.textContent ?? ''
        const after = selectionOffset()
        const prev = before.current
        if (
          !isCodeBlock
          && prev
          && prev.start === prev.end
          && after.start === after.end
          && after.end === prev.start + 1
          && value.slice(after.end - 2, after.end) === '[['
          && value.slice(after.end, after.end + 1) !== ']'
        ) {
          const closed = value.slice(0, after.end) + ']]' + value.slice(after.end)
          syncPlainContentDom(event.currentTarget, closed, false)
          restoreCaret(placementId, after.end, after.end)
          onInput(closed, prev, after)
          before.current = after
          publishTextState(closed, after.end)
          return
        }
        onInput(value, prev, after)
        before.current = after
        publishTextState(value, after.end)
      }}
    />
  )
}
