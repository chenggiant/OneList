import { useEffect, useMemo, useRef, useState } from 'react'
import {
  addDays,
  buildCalendarMonth,
  formatDateRange,
  formatIsoDate,
  normalizeDateRange,
  parseDateInput,
  parseIsoDate,
} from '../dates'
import { Icon } from '../icons'

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAY_HEADERS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']

export function DateSuggestionPopup({
  date,
  endDate,
  rect,
  onAccept,
  onOpenPicker,
}: {
  date: string
  endDate?: string
  rect: { left: number; bottom: number }
  onAccept: () => void
  onOpenPicker: () => void
}) {
  const label = formatDateRange(date, endDate)
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - 230))
  const top = Math.min(rect.bottom + 6, window.innerHeight - 90)
  return (
    <div
      className="wf-date-suggest"
      data-testid="date-suggestion-popup"
      role="dialog"
      aria-label="Date suggestion"
      style={{ left: `${left}px`, top: `${top}px` }}
    >
      <div className="wf-date-suggest-top">
        <button
          type="button"
          className="wf-date-suggest-label"
          data-testid="date-suggestion-accept"
          onMouseDown={event => event.preventDefault()}
          onClick={onAccept}
        >
          {label}
        </button>
        <button
          type="button"
          className="wf-date-suggest-cal"
          data-testid="date-suggestion-open-picker"
          aria-label="Open date picker"
          title="Open date picker"
          onMouseDown={event => event.preventDefault()}
          onClick={onOpenPicker}
        >
          <Icon name="calendar" size={14} />
        </button>
      </div>
      <button
        type="button"
        className="wf-date-suggest-hint"
        onMouseDown={event => event.preventDefault()}
        onClick={onAccept}
      >
        Press <kbd className="wf-keycap">Tab</kbd> or click here
      </button>
    </div>
  )
}

export function DatePickerPopover({
  initialDate,
  initialEndDate,
  canRemove,
  rect,
  onConfirm,
  onRemove,
  onClose,
}: {
  initialDate: string
  initialEndDate?: string
  canRemove?: boolean
  rect: { left: number; bottom: number }
  onConfirm: (date: string, endDate?: string) => void
  onRemove?: () => void
  onClose: () => void
}) {
  const popoverRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const initial = parseIsoDate(initialDate) ?? new Date()
  const [text, setText] = useState(() => formatDateRange(initialDate, initialEndDate))
  const [rangeMode, setRangeMode] = useState(Boolean(initialEndDate && initialEndDate !== initialDate))
  const [startIso, setStartIso] = useState<string>(initialDate)
  const [endIso, setEndIso] = useState<string | undefined>(initialEndDate)
  const [awaitingEnd, setAwaitingEnd] = useState(false)
  const [viewYear, setViewYear] = useState(initial.getFullYear())
  const [viewMonth, setViewMonth] = useState(initial.getMonth())

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof globalThis.Node && popoverRef.current?.contains(target)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  const cells = useMemo(() => buildCalendarMonth(viewYear, viewMonth), [viewYear, viewMonth])

  function stepMonth(delta: number) {
    const d = new Date(viewYear, viewMonth + delta, 1)
    setViewYear(d.getFullYear())
    setViewMonth(d.getMonth())
  }

  function handleTextChange(next: string) {
    setText(next)
    const parsed = parseDateInput(next)
    if (parsed) {
      setStartIso(parsed.date)
      setEndIso(parsed.endDate)
      if (parsed.endDate) setRangeMode(true)
      const d = parseIsoDate(parsed.date)
      if (d) {
        setViewYear(d.getFullYear())
        setViewMonth(d.getMonth())
      }
    }
  }

  function submitText() {
    const parsed = parseDateInput(text)
    if (parsed) {
      onConfirm(parsed.date, parsed.endDate)
      return
    }
    onConfirm(startIso, rangeMode ? endIso : undefined)
  }

  function pickPreset(kind: 'today' | 'tomorrow' | 'nextWeek') {
    const now = new Date()
    if (kind === 'today') {
      onConfirm(formatIsoDate(now))
    } else if (kind === 'tomorrow') {
      onConfirm(formatIsoDate(addDays(now, 1)))
    } else {
      const nextWeek = parseDateInput('next week', now)
      if (nextWeek) onConfirm(nextWeek.date, nextWeek.endDate)
    }
  }

  function pickDay(iso: string) {
    if (!rangeMode) {
      onConfirm(iso)
      return
    }
    if (!awaitingEnd) {
      setStartIso(iso)
      setEndIso(undefined)
      setText(iso)
      setAwaitingEnd(true)
      return
    }
    const normalized = normalizeDateRange(startIso, iso)
    onConfirm(normalized.date, normalized.endDate)
  }

  const left = Math.max(12, Math.min(rect.left, window.innerWidth - 268))
  const top = Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - 388))
  const rangeHi = endIso ?? startIso

  return (
    <div
      ref={popoverRef}
      className="wf-date-picker"
      data-testid="date-picker"
      role="dialog"
      aria-label="Date picker"
      style={{ left: `${left}px`, top: `${top}px` }}
    >
      <div className="wf-date-picker-input-wrap">
        <input
          ref={inputRef}
          type="text"
          className="wf-date-picker-input"
          data-testid="date-picker-input"
          placeholder="YYYY-MM-DD or today"
          aria-label="Type date"
          value={text}
          onChange={event => handleTextChange(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault()
              submitText()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              onClose()
            }
          }}
        />
      </div>
      <div className="wf-date-picker-presets">
        <button type="button" data-testid="date-preset-today" onClick={() => pickPreset('today')}>
          <Icon name="sun" size={14} /> Today
        </button>
        <button type="button" data-testid="date-preset-tomorrow" onClick={() => pickPreset('tomorrow')}>
          <Icon name="right" size={14} /> Tomorrow
        </button>
        <button type="button" data-testid="date-preset-next-week" onClick={() => pickPreset('nextWeek')}>
          <Icon name="calendar" size={14} /> Next week
        </button>
      </div>
      <div className="wf-date-picker-cal">
        <div className="wf-date-picker-month">
          <span>{MONTH_NAMES[viewMonth]} {viewYear}</span>
          <div className="wf-date-picker-nav">
            <button type="button" aria-label="Previous month" onClick={() => stepMonth(-1)}>
              <Icon name="left" size={13} />
            </button>
            <button type="button" aria-label="Next month" onClick={() => stepMonth(1)}>
              <Icon name="right" size={13} />
            </button>
          </div>
        </div>
        <div className="wf-date-picker-weekdays">
          {WEEKDAY_HEADERS.map(day => <span key={day}>{day}</span>)}
        </div>
        <div className="wf-date-picker-grid">
          {cells.map(cell => {
            const isStart = cell.iso === startIso
            const isEnd = Boolean(endIso && cell.iso === endIso)
            const inRange = Boolean(endIso && cell.iso >= startIso && cell.iso <= rangeHi)
            return (
              <button
                key={cell.iso}
                type="button"
                data-testid="date-picker-day"
                data-date={cell.iso}
                className={
                  'wf-date-day'
                  + (!cell.inMonth ? ' muted' : '')
                  + (cell.isToday ? ' today' : '')
                  + (isStart || isEnd ? ' selected' : '')
                  + (inRange && !isStart && !isEnd ? ' in-range' : '')
                }
                onClick={() => pickDay(cell.iso)}
              >
                {cell.day}
              </button>
            )
          })}
        </div>
      </div>
      <div className="wf-date-picker-footer">
        <label className="wf-date-range-row">
          <span>Range</span>
          <button
            type="button"
            role="switch"
            aria-checked={rangeMode}
            className={'wf-switch' + (rangeMode ? ' on' : '')}
            data-testid="date-picker-range-toggle"
            onClick={() => {
              const next = !rangeMode
              setRangeMode(next)
              setAwaitingEnd(false)
              if (!next) {
                setEndIso(undefined)
                setText(startIso)
              }
            }}
          >
            <span className="wf-switch-thumb" />
          </button>
        </label>
        {canRemove && onRemove && (
          <button
            type="button"
            className="wf-date-remove-btn"
            data-testid="date-picker-remove"
            onClick={onRemove}
          >
            Remove date
          </button>
        )}
      </div>
    </div>
  )
}
