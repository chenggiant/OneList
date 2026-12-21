import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function focusableElements(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)]
    .filter(element => element.getClientRects().length > 0)
}

export function focusFirstFocusable(container: HTMLElement | null): boolean {
  if (!container) return false
  const focusables = focusableElements(container)
  if (focusables.length) {
    focusables[0].focus()
    return true
  }
  container.tabIndex = -1
  container.focus()
  return true
}

export function trapTabKey(event: KeyboardEvent | globalThis.KeyboardEvent, container: HTMLElement | null) {
  if (event.key !== 'Tab' || !container) return
  const focusables = focusableElements(container)
  if (!focusables.length) {
    event.preventDefault()
    container.focus()
    return
  }
  const active = document.activeElement
  const index = active instanceof HTMLElement ? focusables.indexOf(active) : -1
  if (event.shiftKey) {
    if (index <= 0) {
      event.preventDefault()
      focusables[focusables.length - 1].focus()
    }
    return
  }
  if (index < 0 || index === focusables.length - 1) {
    event.preventDefault()
    focusables[0].focus()
  }
}

type ModalFrameProps = {
  role: 'dialog' | 'alertdialog'
  ariaLabel: string
  testId: string
  className: string
  onClose: () => void
  fallbackFocus?: () => HTMLElement | null
  children: ReactNode
}

export function ModalFrame({ role, ariaLabel, testId, className, onClose, fallbackFocus, children }: ModalFrameProps) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    focusFirstFocusable(ref.current)
    return () => {
      if (previous && previous !== document.body && previous.isConnected) previous.focus()
      else fallbackFocus?.()?.focus()
    }
  }, [])

  return <div className="modal-backdrop" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div
      ref={ref}
      className={className}
      role={role}
      aria-modal="true"
      aria-label={ariaLabel}
      data-testid={testId}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
          return
        }
        trapTabKey(event, ref.current)
      }}
    >
      {children}
    </div>
  </div>
}
