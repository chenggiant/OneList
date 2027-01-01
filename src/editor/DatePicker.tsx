import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FoundDateItem, PlacementId } from '../domain'
import {
  addDays,
  buildCalendarMonth,
  DATE_FORMAT_PRESETS,
  DEFAULT_DATE_FORMAT,
  formatDateRange,
  formatIsoDate,
  normalizeDateRange,
  parseDateInput,
  parseIsoDate,
  weekdayHeaders,
  type TimeFormat,
  type WeekStart,
} from '../dates'
import { Icon } from '../icons'
import { trapTabKey } from '../Modal'

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const FULL_MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]
const FULL_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

function formatFullDateLabel(iso: string): string {
  const parsed = parseIsoDate(iso)
  if (!parsed) return iso
  return `${FULL_WEEKDAYS[parsed.getDay()]}, ${FULL_MONTH_NAMES[parsed.getMonth()]} ${parsed.getDate()}, ${parsed.getFullYear()}`
}

export function DateSuggestionPopup({
  date,
  endDate,
  dateFormat,
  rect,
  onAccept,
  onOpenPicker,
}: {
  date: string
  endDate?: string
  dateFormat?: string
  rect: { left: number; bottom: number }
  onAccept: () => void
  onOpenPicker: () => void
}) {
  const label = formatDateRange(date, endDate, dateFormat)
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
        Press <kbd className="wf-keycap">Enter</kbd> or <kbd className="wf-keycap">Tab</kbd> to insert
      </button>
    </div>
  )
}

export function FoundDatesList({
  items,
  dateFormat,
  onSelect,
}: {
  items: readonly FoundDateItem[]
  dateFormat?: string
  onSelect?: (placementId: PlacementId) => void
}) {
  if (!items.length) return null
  return (
    <div className="wf-found-dates" data-testid="found-dates-list">
      <div className="wf-found-dates-header">Found Dates ({items.length})</div>
      <div className="wf-found-dates-items">
        {items.slice(0, 8).map((item, idx) => (
          <button
            key={`${item.placementId}-${item.date}-${item.source}-${idx}`}
            type="button"
            className={'wf-found-date-item' + (item.completed ? ' done' : '')}
            data-testid="found-date-item"
            data-placement-id={item.placementId}
            onClick={() => onSelect?.(item.placementId)}
          >
            <span className="wf-found-date-label">
              {formatDateRange(item.date, item.endDate ?? undefined, dateFormat)}
            </span>
            <span className="wf-found-date-title">{item.title || 'Untitled'}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export function DatePickerPopover({
  initialDate,
  initialEndDate,
  initialTime,
  initialEndTime,
  canRemove,
  dateFormat = DEFAULT_DATE_FORMAT,
  timeFormat = '24h',
  weekStart = 'sunday',
  foundDates,
  rect,
  onConfirm,
  onRemove,
  onChangeDateFormat,
  onOpenFormatSettings,
  onJumpToFoundDate,
  onClose,
}: {
  initialDate: string
  initialEndDate?: string
  initialTime?: string
  initialEndTime?: string
  canRemove?: boolean
  dateFormat?: string
  timeFormat?: TimeFormat
  weekStart?: WeekStart
  foundDates?: readonly FoundDateItem[]
  rect: { left: number; bottom: number }
  onConfirm: (date: string, endDate?: string, time?: string, endTime?: string) => void
  onRemove?: () => void
  onChangeDateFormat?: (format: string) => void
  onOpenFormatSettings?: () => void
  onJumpToFoundDate?: (placementId: PlacementId) => void
  onClose: (reason?: 'escape' | 'outside') => void
}) {
  const popoverRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const initial = parseIsoDate(initialDate) ?? new Date()
  const [text, setText] = useState(() => formatDateRange(initialDate, initialEndDate))
  const [inputError, setInputError] = useState('')
  const [rangeMode, setRangeMode] = useState(Boolean(initialEndDate && initialEndDate !== initialDate))
  const [startIso, setStartIso] = useState<string>(initialDate)
  const [endIso, setEndIso] = useState<string | undefined>(initialEndDate)
  const [timeValue, setTimeValue] = useState<string>(initialTime ?? '')
  const [awaitingEnd, setAwaitingEnd] = useState(false)
  const [focusedIso, setFocusedIso] = useState<string>(initialDate)
  const [viewYear, setViewYear] = useState(initial.getFullYear())
  const [viewMonth, setViewMonth] = useState(initial.getMonth())
  const [selectedFormat, setSelectedFormat] = useState(dateFormat)
  void timeFormat

  useEffect(() => {
    setSelectedFormat(dateFormat)
  }, [dateFormat])

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof globalThis.Node && popoverRef.current?.contains(target)) return
      onClose('outside')
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose('escape')
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  const headers = useMemo(() => weekdayHeaders(weekStart), [weekStart])
  const cells = useMemo(() => buildCalendarMonth(viewYear, viewMonth, new Date(), weekStart), [viewYear, viewMonth, weekStart])

  function stepMonth(delta: number) {
    const d = new Date(viewYear, viewMonth + delta, 1)
    setViewYear(d.getFullYear())
    setViewMonth(d.getMonth())
  }

  function moveCalendarFocus(targetIso: string) {
    const parsed = parseIsoDate(targetIso)
    if (!parsed) return
    setFocusedIso(targetIso)
    setViewYear(parsed.getFullYear())
    setViewMonth(parsed.getMonth())
    requestAnimationFrame(() => {
      gridRef.current?.querySelector<HTMLButtonElement>(`button[data-date="${targetIso}"]`)?.focus()
    })
  }

  function handleTextChange(next: string) {
    setText(next)
    setInputError('')
    const parsed = parseDateInput(next, new Date(), weekStart)
    if (parsed) {
      setStartIso(parsed.date)
      setEndIso(parsed.endDate)
      setFocusedIso(parsed.date)
      if (parsed.endDate) setRangeMode(true)
      const d = parseIsoDate(parsed.date)
      if (d) {
        setViewYear(d.getFullYear())
        setViewMonth(d.getMonth())
      }
    }
  }

  function submitText() {
    if (!text.trim()) {
      setInputError('Enter a valid date (e.g. 2026-12-25 or tomorrow)')
      return
    }
    const parsed = parseDateInput(text, new Date(), weekStart)
    if (!parsed) {
      setInputError('Unrecognized date format')
      return
    }
    setInputError('')
    const normalizedTime = timeValue.trim() || undefined
    onConfirm(parsed.date, rangeMode ? parsed.endDate : undefined, normalizedTime, rangeMode ? initialEndTime : undefined)
  }

  function pickPreset(kind: 'today' | 'tomorrow' | 'nextWeek') {
    const now = new Date()
    const normalizedTime = timeValue.trim() || undefined
    if (kind === 'today') {
      onConfirm(formatIsoDate(now), undefined, normalizedTime)
    } else if (kind === 'tomorrow') {
      onConfirm(formatIsoDate(addDays(now, 1)), undefined, normalizedTime)
    } else {
      const nextWeek = parseDateInput('next week', now, weekStart)
      if (nextWeek) onConfirm(nextWeek.date, nextWeek.endDate, normalizedTime)
    }
  }

  function pickDay(iso: string) {
    setInputError('')
    setFocusedIso(iso)
    const normalizedTime = timeValue.trim() || undefined
    if (!rangeMode) {
      onConfirm(iso, undefined, normalizedTime)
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
    onConfirm(normalized.date, normalized.endDate, normalizedTime, initialEndTime)
  }

  const extraFoundHeight = foundDates && foundDates.length > 0 ? Math.min(140, 32 + foundDates.length * 26) : 0
  const estimatedHeight = (canRemove ? 450 : 410) + extraFoundHeight
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - 268))
  const [measuredHeight, setMeasuredHeight] = useState<number>(estimatedHeight)

  useLayoutEffect(() => {
    const el = popoverRef.current
    if (!el) return
    const h = el.scrollHeight
    if (h > 0 && h !== measuredHeight) setMeasuredHeight(h)
  }, [canRemove, rangeMode, awaitingEnd, foundDates?.length, inputError, timeValue, measuredHeight])

  const effectiveHeight = Math.min(measuredHeight, window.innerHeight - 24)
  const fitsBelow = rect.bottom + 6 + effectiveHeight <= window.innerHeight - 12
  const top = fitsBelow
    ? Math.max(12, rect.bottom + 6)
    : Math.max(12, Math.min(rect.bottom - effectiveHeight - 28, window.innerHeight - effectiveHeight - 12))
  const maxHeightPx = Math.max(180, window.innerHeight - top - 12)
  const rangeHi = endIso ?? startIso
  const activeGridIso = cells.some(c => c.iso === focusedIso) ? focusedIso : (cells.find(c => c.inMonth)?.iso ?? cells[0]?.iso ?? initialDate)

  return (
    <div
      ref={popoverRef}
      className="wf-date-picker"
      data-testid="date-picker"
      role="dialog"
      aria-modal="true"
      aria-label="Date picker"
      style={{ left: `${left}px`, top: `${top}px`, maxHeight: `${maxHeightPx}px`, overflowY: 'auto' }}
      onKeyDown={event => {
        if (event.key === 'Tab') {
          trapTabKey(event, popoverRef.current)
        }
      }}
    >
      <div className="wf-date-picker-input-wrap">
        <input
          ref={inputRef}
          type="text"
          className="wf-date-picker-input"
          data-testid="date-picker-input"
          placeholder="YYYY-MM-DD or today"
          aria-label="Type date"
          aria-invalid={Boolean(inputError)}
          value={text}
          onChange={event => handleTextChange(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault()
              submitText()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              onClose('escape')
            }
          }}
        />
        {inputError && <div className="wf-date-picker-error" role="alert">{inputError}</div>}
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
        <button
          type="button"
          data-testid="date-picker-no-date"
          onClick={() => {
            if (canRemove && onRemove) onRemove()
            else onClose('outside')
          }}
        >
          <Icon name="close" size={14} /> No date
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
        <div className="wf-date-picker-weekdays" data-testid="date-picker-weekdays" data-week-start={weekStart}>
          {headers.map(day => <span key={day}>{day}</span>)}
        </div>
        <div
          ref={gridRef}
          className="wf-date-picker-grid"
          role="grid"
          aria-label={`${FULL_MONTH_NAMES[viewMonth]} ${viewYear}`}
        >
          {cells.map(cell => {
            const isStart = cell.iso === startIso
            const isEnd = Boolean(endIso && cell.iso === endIso)
            const inRange = Boolean(endIso && cell.iso >= startIso && cell.iso <= rangeHi)
            return (
              <button
                key={cell.iso}
                type="button"
                tabIndex={cell.iso === activeGridIso ? 0 : -1}
                data-testid="date-picker-day"
                data-date={cell.iso}
                aria-label={formatFullDateLabel(cell.iso)}
                aria-pressed={isStart || isEnd}
                className={
                  'wf-date-day'
                  + (!cell.inMonth ? ' muted' : '')
                  + (cell.isToday ? ' today' : '')
                  + (isStart || isEnd ? ' selected' : '')
                  + (inRange && !isStart && !isEnd ? ' in-range' : '')
                }
                onFocus={() => setFocusedIso(cell.iso)}
                onClick={() => pickDay(cell.iso)}
                onKeyDown={event => {
                  const base = parseIsoDate(cell.iso)
                  if (!base) return
                  if (event.key === 'ArrowRight') {
                    event.preventDefault()
                    moveCalendarFocus(formatIsoDate(addDays(base, 1)))
                  } else if (event.key === 'ArrowLeft') {
                    event.preventDefault()
                    moveCalendarFocus(formatIsoDate(addDays(base, -1)))
                  } else if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    moveCalendarFocus(formatIsoDate(addDays(base, 7)))
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault()
                    moveCalendarFocus(formatIsoDate(addDays(base, -7)))
                  } else if (event.key === 'PageUp') {
                    event.preventDefault()
                    const prev = new Date(base.getFullYear(), base.getMonth() - 1, Math.min(base.getDate(), 28))
                    moveCalendarFocus(formatIsoDate(prev))
                  } else if (event.key === 'PageDown') {
                    event.preventDefault()
                    const next = new Date(base.getFullYear(), base.getMonth() + 1, Math.min(base.getDate(), 28))
                    moveCalendarFocus(formatIsoDate(next))
                  } else if (event.key === 'Home') {
                    event.preventDefault()
                    const offset = weekStart === 'monday' ? (base.getDay() + 6) % 7 : base.getDay()
                    moveCalendarFocus(formatIsoDate(addDays(base, -offset)))
                  } else if (event.key === 'End') {
                    event.preventDefault()
                    const offset = weekStart === 'monday' ? (base.getDay() + 6) % 7 : base.getDay()
                    moveCalendarFocus(formatIsoDate(addDays(base, 6 - offset)))
                  }
                }}
              >
                {cell.day}
              </button>
            )
          })}
        </div>
        {rangeMode && awaitingEnd && (
          <div className="wf-date-picker-hint" aria-live="polite">Select end date</div>
        )}
      </div>
      <div className="wf-date-picker-footer">
        <label className="wf-date-range-row">
          <span>Range</span>
          <button
            type="button"
            role="switch"
            aria-label="Date range"
            aria-checked={rangeMode}
            className={'wf-switch' + (rangeMode ? ' on' : '')}
            data-testid="date-picker-range-toggle"
            onClick={() => {
              const next = !rangeMode
              setRangeMode(next)
              setAwaitingEnd(false)
              setInputError('')
              if (!next) {
                setEndIso(undefined)
                setText(startIso)
              }
            }}
          >
            <span className="wf-switch-thumb" />
          </button>
        </label>
        <div className="wf-date-format-row">
          <label className="wf-date-format-label" htmlFor="wf-date-picker-time">Time</label>
          <input
            id="wf-date-picker-time"
            type="time"
            className="wf-date-format-select"
            data-testid="date-picker-time-input"
            aria-label="Time of day"
            value={timeValue}
            onChange={event => setTimeValue(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault()
                submitText()
              }
            }}
          />
          {timeValue && (
            <button
              type="button"
              className="wf-date-format-settings-btn"
              aria-label="Clear time"
              title="Clear time"
              onClick={() => setTimeValue('')}
            >
              <Icon name="close" size={11} />
            </button>
          )}
        </div>
        <div className="wf-date-format-row">
          <label className="wf-date-format-label" htmlFor="wf-date-picker-format">Format</label>
          <select
            id="wf-date-picker-format"
            className="wf-date-format-select"
            data-testid="date-picker-format-select"
            aria-label="Date format"
            value={selectedFormat}
            onChange={event => {
              const next = event.target.value
              setSelectedFormat(next)
              onChangeDateFormat?.(next)
            }}
          >
            {DATE_FORMAT_PRESETS.map(preset => (
              <option key={preset.value} value={preset.value}>{preset.example}</option>
            ))}
          </select>
          {onOpenFormatSettings && (
            <button
              type="button"
              className="wf-date-format-settings-btn"
              data-testid="date-picker-format-settings"
              aria-label="Date settings"
              title="Open date settings"
              onClick={onOpenFormatSettings}
            >
              <Icon name="sliders" size={12} />
            </button>
          )}
        </div>
        {((canRemove && !rangeMode && Boolean(initialEndDate)) || timeValue !== (initialTime ?? '')) && (
          <button
            type="button"
            className="primary wf-date-apply-btn"
            data-testid="date-picker-apply"
            onClick={() => onConfirm(startIso, rangeMode ? endIso : undefined, timeValue.trim() || undefined, rangeMode ? initialEndTime : undefined)}
          >
            Apply
          </button>
        )}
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
        {foundDates && foundDates.length > 0 && (
          <FoundDatesList
            items={foundDates}
            dateFormat={selectedFormat}
            onSelect={onJumpToFoundDate}
          />
        )}
      </div>
    </div>
  )
}
