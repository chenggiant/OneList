import { useLayoutEffect, useRef } from 'react'

type Props = {
  placementId: string
  text: string
  onChange: (value: string, after: { start: number; end: number }) => void
  onExit: (reason: 'escape' | 'shiftEnter') => void
}

function resize(textarea: HTMLTextAreaElement) {
  textarea.style.height = 'auto'
  textarea.style.height = `${textarea.scrollHeight}px`
}

export function NoteEditor({ placementId, text, onChange, onExit }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element || composing.current) return
    if (element.value !== text) element.value = text
    resize(element)
  }, [text])

  return (
    <textarea
      ref={ref}
      className="note-editor"
      data-testid="node-note"
      data-note-placement-id={placementId}
      aria-label="Edit note"
      rows={1}
      spellCheck={false}
      onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={event => {
        composing.current = false
        resize(event.currentTarget)
        const element = event.currentTarget
        onChange(element.value, { start: element.selectionStart, end: element.selectionEnd })
      }}
      onInput={event => {
        if (composing.current) return
        const element = event.currentTarget
        resize(element)
        onChange(element.value, { start: element.selectionStart, end: element.selectionEnd })
      }}
      onKeyDown={event => {
        if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onExit('escape')
          return
        }
        if (event.key === 'Enter' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault()
          event.stopPropagation()
          onExit('shiftEnter')
        }
      }}
    />
  )
}
