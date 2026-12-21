import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import { selectionOffset, selectionRect } from '../caret'

export type LinkQueryState = {
  placementId: string
  nodeId: string
  tokenStart: number
  tokenEnd: number
  query: string
  rect: { left: number; top: number; bottom: number; right: number; width: number; height: number }
}

type Props = {
  placementId: string
  nodeId: string
  text: string
  onInput: (value: string, before: { start: number; end: number } | undefined, after: { start: number; end: number }) => void
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>, composing: boolean, currentText: string) => void
  onLinkQuery: (state: LinkQueryState | null) => void
  onSuggest?: (text: string, caret: number) => void
  onBlur?: () => void
}

export function linkQuery(text: string, caret: number) {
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
    if ((nextOpen < 0 || close < nextOpen) && (newline < 0 || close < newline)) return null
  }
  return { tokenStart, tokenEnd: caret, query }
}

export function PlainTextEditor({ placementId, nodeId, text, onInput, onKeyDown, onLinkQuery, onSuggest, onBlur }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const before = useRef<{ start: number; end: number } | undefined>(undefined)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element || composing.current) return
    if (element.textContent !== text) element.textContent = text
  }, [text])

  function publishLinkQuery(value: string, caret: number) {
    const query = linkQuery(value, caret)
    if (!query) {
      onLinkQuery(null)
      return
    }
    const rect = selectionRect()
    if (!rect) {
      onLinkQuery(null)
      return
    }
    onLinkQuery({
      placementId,
      nodeId,
      ...query,
      rect: { left: rect.left, top: rect.top, bottom: rect.bottom, right: rect.right, width: rect.width, height: rect.height },
    })
  }

  function publishTextState(value: string, caret: number) {
    publishLinkQuery(value, caret)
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
        onKeyDown(event, composing.current, event.currentTarget.textContent ?? '')
      }}
      onKeyUp={event => {
        if (composing.current || event.nativeEvent.isComposing || event.key === 'Escape') return
        onSuggest?.(event.currentTarget.textContent ?? '', selectionOffset().end)
      }}
      onBlur={() => onBlur?.()}
      onCompositionStart={() => {
        composing.current = true
        onLinkQuery(null)
        onSuggest?.('', 0)
      }}
      onCompositionEnd={event => {
        composing.current = false
        const value = event.currentTarget.textContent ?? ''
        const after = selectionOffset()
        onInput(value, before.current, after)
        before.current = after
        publishTextState(value, after.end)
      }}
      onInput={event => {
        if (composing.current) return
        const value = event.currentTarget.textContent ?? ''
        const after = selectionOffset()
        onInput(value, before.current, after)
        before.current = after
        publishTextState(value, after.end)
      }}
    />
  )
}
