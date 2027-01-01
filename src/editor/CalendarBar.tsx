import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PlacementId } from '../domain'
import {
  addDays,
  buildCalendarMonth,
  DEFAULT_DATE_FORMAT,
  formatDateRange,
  formatIsoDate,
  parseDateInput,
  parseIsoDate,
  weekdayHeaders,
  type WeekStart,
} from '../dates'
import {
  buildCalendarDayStrip,
  buildCalendarMonthStrip,
  resolveCalendarQuickDate,
  type CalendarContext,
  type CalendarFoundDateGroup,
  type CalendarLayoutConfig,
} from '../calendar'
import { ExpandTriangle, Icon } from '../icons'
import { ModalFrame, trapTabKey } from '../Modal'
import './calendar.css'

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export const CALENDAR_DRAG_MIME = 'application/x-onelist-placement'

function CalendarMonthGrid({
  viewYear,
  viewMonth,
  activeIso,
  dotDates,
  weekStart,
  onPrevMonth,
  onNextMonth,
  onSelectDate,
}: {
  viewYear: number
  viewMonth: number
  activeIso?: string | null
  dotDates: ReadonlySet<string>
  weekStart: WeekStart
  onPrevMonth: () => void
  onNextMonth: () => void
  onSelectDate: (iso: string) => void
}) {
  const cells = useMemo(
    () => buildCalendarMonth(viewYear, viewMonth, new Date(), weekStart),
    [viewYear, viewMonth, weekStart],
  )
  const headers = useMemo(() => weekdayHeaders(weekStart), [weekStart])

  return (
    <div className="wf-cal-grid-wrap">
      <div className="wf-cal-grid-header">
        <button
          type="button"
          className="wf-cal-nav-btn"
          data-testid="calendar-grid-prev-month"
          aria-label="Previous month"
          onClick={onPrevMonth}
        >
          <Icon name="left" size={14} />
        </button>
        <span className="wf-cal-grid-month" data-testid="calendar-grid-month-label">
          {MONTH_NAMES[viewMonth]} {viewYear}
        </span>
        <button
          type="button"
          className="wf-cal-nav-btn"
          data-testid="calendar-grid-next-month"
          aria-label="Next month"
          onClick={onNextMonth}
        >
          <Icon name="right" size={14} />
        </button>
      </div>
      <div className="wf-cal-weekdays" aria-hidden="true">
        {headers.map(h => (
          <span key={h}>{h}</span>
        ))}
      </div>
      <div className="wf-cal-grid" role="grid" aria-label={`${MONTH_NAMES[viewMonth]} ${viewYear}`}>
        {cells.map(cell => {
          const isSelected = Boolean(activeIso && cell.iso === activeIso)
          const hasDot = dotDates.has(cell.iso)
          return (
            <button
              key={cell.iso}
              type="button"
              className={
                'wf-cal-cell'
                + (cell.inMonth ? '' : ' muted')
                + (cell.isToday ? ' today' : '')
                + (isSelected ? ' selected' : '')
              }
              data-testid="calendar-grid-day"
              data-date={cell.iso}
              data-has-dot={hasDot ? 'true' : 'false'}
              aria-current={isSelected ? 'date' : undefined}
              onClick={() => onSelectDate(cell.iso)}
            >
              <span>{cell.day}</span>
              {hasDot && <span className="wf-cal-dot" data-testid="calendar-grid-dot" aria-hidden="true" />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function CalendarBar({
  context,
  dotDates,
  weekStart = 'sunday',
  showFoundDates,
  friendlyNames,
  onNavigateDay,
  onNavigateMonth,
  onNavigateYear,
  onToggleFoundDates,
  onToggleFriendlyNames,
  onOpenLayoutModal,
  onDropPlacementOnDay,
}: {
  context: CalendarContext
  dotDates: ReadonlySet<string>
  weekStart?: WeekStart
  showFoundDates: boolean
  friendlyNames: boolean
  onNavigateDay: (isoDate: string) => void
  onNavigateMonth?: (year: number, month: number) => void
  onNavigateYear?: (year: number) => void
  onToggleFoundDates: (value: boolean) => void
  onToggleFriendlyNames: (value: boolean) => void
  onOpenLayoutModal: () => void
  onDropPlacementOnDay?: (placementId: PlacementId, isoDate: string) => void
}) {
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [dragOverIso, setDragOverIso] = useState<string | null>(null)
  const [jumpText, setJumpText] = useState('')
  const [jumpError, setJumpError] = useState('')
  const pickerBtnRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const jumpInputRef = useRef<HTMLInputElement>(null)
  const stripRef = useRef<HTMLDivElement>(null)

  const todayIso = formatIsoDate(new Date())
  const anchorIso =
    context.kind === 'day'
      ? context.date
      : context.kind === 'month'
        ? `${String(context.year).padStart(4, '0')}-${String(context.month + 1).padStart(2, '0')}-01`
        : context.kind === 'week'
          ? context.startIso
          : context.kind === 'year'
            ? `${String(context.year).padStart(4, '0')}-01-01`
            : todayIso

  const anchorDate = parseIsoDate(anchorIso) ?? new Date()
  const [viewYear, setViewYear] = useState(anchorDate.getFullYear())
  const [viewMonth, setViewMonth] = useState(anchorDate.getMonth())

  useEffect(() => {
    const parsed = parseIsoDate(anchorIso)
    if (parsed) {
      setViewYear(parsed.getFullYear())
      setViewMonth(parsed.getMonth())
    }
  }, [anchorIso])

  useEffect(() => {
    if (!popoverOpen) return
    setJumpText('')
    setJumpError('')
    requestAnimationFrame(() => jumpInputRef.current?.focus())
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (
        target instanceof globalThis.Node
        && (popoverRef.current?.contains(target) || pickerBtnRef.current?.contains(target))
      ) {
        return
      }
      setPopoverOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setPopoverOpen(false)
        pickerBtnRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [popoverOpen])

  const dayStrip = useMemo(() => {
    if (context.kind === 'year') return null
    if (context.kind === 'month') {
      return buildCalendarDayStrip(anchorIso, dotDates, { mode: 'month' })
    }
    return buildCalendarDayStrip(anchorIso, dotDates, { mode: 'around', daysBefore: 7, daysAfter: 14 })
  }, [context.kind, anchorIso, dotDates])

  const monthStrip = useMemo(() => {
    if (context.kind !== 'year') return null
    return buildCalendarMonthStrip(context.year, null, dotDates)
  }, [context, dotDates])

  // Center active day in the horizontal strip when navigating
  useLayoutEffect(() => {
    const container = stripRef.current
    if (!container) return
    const active = container.querySelector<HTMLElement>('.wf-cal-strip-pill.active')
    if (active) {
      const targetLeft = active.offsetLeft - container.clientWidth / 2 + active.clientWidth / 2
      container.scrollLeft = Math.max(0, targetLeft)
    }
  }, [anchorIso, context.kind])

  function handlePrev() {
    if (context.kind === 'year' && onNavigateYear) {
      onNavigateYear(context.year - 1)
      return
    }
    if (context.kind === 'month' && onNavigateMonth) {
      const d = new Date(context.year, context.month - 1, 1)
      onNavigateMonth(d.getFullYear(), d.getMonth())
      return
    }
    const base = parseIsoDate(anchorIso) ?? new Date()
    onNavigateDay(formatIsoDate(addDays(base, -1)))
  }

  function handleNext() {
    if (context.kind === 'year' && onNavigateYear) {
      onNavigateYear(context.year + 1)
      return
    }
    if (context.kind === 'month' && onNavigateMonth) {
      const d = new Date(context.year, context.month + 1, 1)
      onNavigateMonth(d.getFullYear(), d.getMonth())
      return
    }
    const base = parseIsoDate(anchorIso) ?? new Date()
    onNavigateDay(formatIsoDate(addDays(base, 1)))
  }

  function handleJumpSubmit(event: React.FormEvent) {
    event.preventDefault()
    const trimmed = jumpText.trim()
    if (!trimmed) return
    const parsed = parseDateInput(trimmed, new Date(), weekStart)
    if (!parsed) {
      setJumpError('Unrecognized date')
      return
    }
    setPopoverOpen(false)
    onNavigateDay(parsed.date)
  }

  function selectDate(iso: string) {
    setPopoverOpen(false)
    onNavigateDay(iso)
  }

  const prevLabel = context.kind === 'year' ? 'Previous year' : context.kind === 'month' ? 'Previous month' : 'Previous day'
  const nextLabel = context.kind === 'year' ? 'Next year' : context.kind === 'month' ? 'Next month' : 'Next day'

  return (
    <div className="wf-cal-bar" data-testid="calendar-bar" data-calendar-kind={context.kind}>
      <div className="wf-cal-bar-controls">
        <button
          type="button"
          className="wf-cal-sq-btn"
          data-testid="calendar-prev-btn"
          aria-label={prevLabel}
          title={prevLabel}
          onClick={handlePrev}
        >
          <Icon name="left" size={14} />
        </button>
        <div className="wf-cal-picker-anchor">
          <button
            ref={pickerBtnRef}
            type="button"
            className={'wf-cal-sq-btn' + (popoverOpen ? ' active' : '')}
            data-testid="calendar-picker-btn"
            aria-label="Open calendar"
            aria-expanded={popoverOpen}
            aria-haspopup="dialog"
            title="Open calendar"
            onClick={() => setPopoverOpen(prev => !prev)}
          >
            <Icon name="calendar" size={14} />
          </button>
          {popoverOpen && (
            <div
              ref={popoverRef}
              className="wf-cal-popover"
              data-testid="calendar-popover"
              role="dialog"
              aria-label="Calendar navigation"
              onKeyDown={event => trapTabKey(event, popoverRef.current)}
            >
              <form className="wf-cal-jump-form" onSubmit={handleJumpSubmit}>
                <input
                  ref={jumpInputRef}
                  type="text"
                  className="wf-cal-jump-input"
                  data-testid="calendar-jump-input"
                  placeholder="Type date"
                  aria-label="Type date"
                  value={jumpText}
                  onChange={event => {
                    setJumpText(event.target.value)
                    if (jumpError) setJumpError('')
                  }}
                />
                {jumpError && <div className="wf-cal-jump-error" role="alert">{jumpError}</div>}
              </form>

              <div className="wf-cal-quick-list">
                <button
                  type="button"
                  className="wf-cal-quick-btn"
                  data-testid="calendar-quick-today"
                  onClick={() => selectDate(resolveCalendarQuickDate('today', new Date(), weekStart))}
                >
                  <Icon name="sun" size={14} />
                  <span>Today</span>
                </button>
                <button
                  type="button"
                  className="wf-cal-quick-btn"
                  data-testid="calendar-quick-tomorrow"
                  onClick={() => selectDate(resolveCalendarQuickDate('tomorrow', new Date(), weekStart))}
                >
                  <Icon name="moon" size={14} />
                  <span>Tomorrow</span>
                </button>
                <button
                  type="button"
                  className="wf-cal-quick-btn"
                  data-testid="calendar-quick-next-week"
                  onClick={() => selectDate(resolveCalendarQuickDate('next-week', new Date(), weekStart))}
                >
                  <Icon name="calendar" size={14} />
                  <span>Next week</span>
                </button>
              </div>

              <CalendarMonthGrid
                viewYear={viewYear}
                viewMonth={viewMonth}
                activeIso={context.kind === 'day' ? context.date : null}
                dotDates={dotDates}
                weekStart={weekStart}
                onPrevMonth={() => {
                  const d = new Date(viewYear, viewMonth - 1, 1)
                  setViewYear(d.getFullYear())
                  setViewMonth(d.getMonth())
                }}
                onNextMonth={() => {
                  const d = new Date(viewYear, viewMonth + 1, 1)
                  setViewYear(d.getFullYear())
                  setViewMonth(d.getMonth())
                }}
                onSelectDate={selectDate}
              />

              <hr className="wf-cal-sep" />
              <div className="wf-cal-settings-list">
                <label className="wf-cal-toggle-row">
                  <span className="wf-cal-toggle-copy">
                    <span className="wf-cal-toggle-title">Found Dates</span>
                    <span className="wf-cal-toggle-sub">Shows all matching dates</span>
                  </span>
                  <input
                    type="checkbox"
                    className="wf-cal-switch"
                    data-testid="calendar-toggle-found-dates"
                    checked={showFoundDates}
                    onChange={event => onToggleFoundDates(event.target.checked)}
                  />
                </label>
                <label className="wf-cal-toggle-row">
                  <span className="wf-cal-toggle-copy">
                    <span className="wf-cal-toggle-title">Friendly day names</span>
                    <span className="wf-cal-toggle-sub">Yesterday, Today, Tomorrow</span>
                  </span>
                  <input
                    type="checkbox"
                    className="wf-cal-switch"
                    data-testid="calendar-toggle-friendly-names"
                    checked={friendlyNames}
                    onChange={event => onToggleFriendlyNames(event.target.checked)}
                  />
                </label>
                <button
                  type="button"
                  className="wf-cal-layout-trigger"
                  data-testid="calendar-layout-btn"
                  onClick={() => {
                    setPopoverOpen(false)
                    onOpenLayoutModal()
                  }}
                >
                  <Icon name="settings" size={14} />
                  <span>Calendar Layout</span>
                </button>
              </div>
            </div>
          )}
        </div>
        <button
          type="button"
          className="wf-cal-sq-btn"
          data-testid="calendar-next-btn"
          aria-label={nextLabel}
          title={nextLabel}
          onClick={handleNext}
        >
          <Icon name="right" size={14} />
        </button>
      </div>

      {dayStrip && (
        <div ref={stripRef} className="wf-cal-strip" data-testid="calendar-strip" aria-label="Calendar day strip">
          {dayStrip.map(item => (
            <div key={item.iso} className="wf-cal-strip-slot">
              <span className="wf-cal-strip-month" aria-hidden={!item.monthLabel}>
                {item.monthLabel ?? ''}
              </span>
              <button
                type="button"
                className={
                  'wf-cal-strip-pill'
                  + (item.isActive ? ' active' : '')
                  + (item.isToday ? ' today' : '')
                  + (dragOverIso === item.iso ? ' drag-over' : '')
                }
                data-testid="calendar-strip-day"
                data-date={item.iso}
                data-has-dot={item.hasDot ? 'true' : 'false'}
                aria-current={item.isActive ? 'date' : undefined}
                onClick={() => onNavigateDay(item.iso)}
                onDragOver={event => {
                  if (!onDropPlacementOnDay) return
                  if (
                    event.dataTransfer.types.includes(CALENDAR_DRAG_MIME)
                    || event.dataTransfer.types.includes('text/plain')
                  ) {
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'move'
                    if (dragOverIso !== item.iso) setDragOverIso(item.iso)
                  }
                }}
                onDragLeave={() => {
                  if (dragOverIso === item.iso) setDragOverIso(null)
                }}
                onDrop={event => {
                  if (!onDropPlacementOnDay) return
                  const rawId =
                    event.dataTransfer.getData(CALENDAR_DRAG_MIME)
                    || event.dataTransfer.getData('text/plain')
                  setDragOverIso(null)
                  if (!rawId) return
                  event.preventDefault()
                  event.stopPropagation()
                  onDropPlacementOnDay(rawId as PlacementId, item.iso)
                }}
              >
                <span className="wf-cal-strip-wd">{item.weekdayShort}</span>
                <span className="wf-cal-strip-num">{item.dayNum}</span>
                {item.hasDot && <span className="wf-cal-dot" data-testid="calendar-day-dot" aria-hidden="true" />}
              </button>
            </div>
          ))}
        </div>
      )}

      {monthStrip && (
        <div ref={stripRef} className="wf-cal-strip wf-cal-month-strip" data-testid="calendar-month-strip" aria-label="Calendar month strip">
          {monthStrip.map(item => (
            <button
              key={item.month}
              type="button"
              className={
                'wf-cal-strip-pill wf-cal-month-pill'
                + (item.isActive ? ' active' : '')
                + (item.isCurrentMonth ? ' today' : '')
              }
              data-testid="calendar-strip-month"
              data-month={item.month + 1}
              data-has-dot={item.hasDot ? 'true' : 'false'}
              onClick={() => {
                if (onNavigateMonth) onNavigateMonth(item.year, item.month)
                else onNavigateDay(item.firstIso)
              }}
            >
              <span className="wf-cal-strip-num">{item.label}</span>
              {item.hasDot && <span className="wf-cal-dot" data-testid="calendar-day-dot" aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function CalendarLayoutModal({
  layout,
  onSave,
  onOpenDateOptions,
  onClose,
  fallbackFocus,
}: {
  layout: CalendarLayoutConfig
  onSave: (next: CalendarLayoutConfig) => void
  onOpenDateOptions: () => void
  onClose: () => void
  fallbackFocus?: () => HTMLElement | null
}) {
  const [year, setYear] = useState(layout.year)
  const [month, setMonth] = useState(layout.month)
  const [week, setWeek] = useState(layout.week)

  return (
    <ModalFrame
      role="dialog"
      ariaLabel="Calendar Layout"
      testId="calendar-layout-modal"
      className="confirm-dialog wf-cal-layout-modal"
      onClose={onClose}
      fallbackFocus={fallbackFocus}
    >
      <header className="wf-settings-header">
        <span>Calendar Layout</span>
        <div className="wf-cal-layout-header-actions">
          <button
            type="button"
            className="wf-icon-btn"
            data-testid="calendar-layout-date-options"
            aria-label="Date options"
            title="Date options"
            onClick={() => {
              onClose()
              onOpenDateOptions()
            }}
          >
            <Icon name="calendar" size={15} />
          </button>
          <button
            type="button"
            className="wf-icon-btn"
            aria-label="Close"
            title="Close"
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      </header>
      <div className="wf-cal-layout-body">
        <p className="wf-cal-layout-desc">Choose which calendar levels are shown.</p>
        <p className="wf-cal-layout-note">
          Note: Bullets with date tags under Calendar will be automatically organized.
        </p>
        <div className="wf-cal-layout-checks">
          <label className="wf-cal-check-row">
            <input
              type="checkbox"
              data-testid="calendar-level-year"
              checked={year}
              onChange={event => setYear(event.target.checked)}
            />
            <span>Year</span>
          </label>
          <label className="wf-cal-check-row">
            <input
              type="checkbox"
              data-testid="calendar-level-month"
              checked={month}
              onChange={event => setMonth(event.target.checked)}
            />
            <span>Month</span>
          </label>
          <label className="wf-cal-check-row">
            <input
              type="checkbox"
              data-testid="calendar-level-week"
              checked={week}
              onChange={event => setWeek(event.target.checked)}
            />
            <span>Week</span>
          </label>
        </div>
        <div className="wf-cal-layout-actions">
          <button type="button" className="wf-cal-btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="wf-cal-btn-primary"
            data-testid="calendar-layout-save"
            onClick={() => {
              onSave({ year, month, week })
              onClose()
            }}
          >
            Update Layout
          </button>
        </div>
      </div>
    </ModalFrame>
  )
}

export function MoveToDatePopover({
  rect,
  dotDates,
  weekStart = 'sunday',
  count = 1,
  onSelectDate,
  onClose,
}: {
  rect: { left: number; bottom: number }
  dotDates: ReadonlySet<string>
  weekStart?: WeekStart
  count?: number
  onSelectDate: (isoDate: string) => void
  onClose: () => void
}) {
  const popoverRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const now = new Date()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [viewYear, setViewYear] = useState(now.getFullYear())
  const [viewMonth, setViewMonth] = useState(now.getMonth())

  useEffect(() => {
    inputRef.current?.focus()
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
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  const left = Math.max(12, Math.min(rect.left, window.innerWidth - 284))
  const top = Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - 390))

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    const trimmed = text.trim()
    if (!trimmed) return
    const parsed = parseDateInput(trimmed, new Date(), weekStart)
    if (!parsed) {
      setError('Unrecognized date')
      return
    }
    onSelectDate(parsed.date)
  }

  return (
    <div
      ref={popoverRef}
      className="wf-cal-popover wf-move-date-popover"
      data-testid="move-to-date-popover"
      role="dialog"
      aria-label="Move to date"
      style={{ position: 'fixed', left: `${left}px`, top: `${top}px`, zIndex: 1200 }}
      onKeyDown={event => trapTabKey(event, popoverRef.current)}
    >
      <div className="wf-move-date-title">
        MOVE {count > 1 ? `${count} ITEMS ` : ''}TO DATE…
      </div>
      <form className="wf-cal-jump-form" onSubmit={handleSubmit}>
        <input
          ref={inputRef}
          type="text"
          className="wf-cal-jump-input"
          data-testid="move-to-date-input"
          placeholder="Type date"
          aria-label="Type target date"
          value={text}
          onChange={event => {
            setText(event.target.value)
            if (error) setError('')
          }}
        />
        {error && <div className="wf-cal-jump-error" role="alert">{error}</div>}
      </form>
      <div className="wf-cal-quick-list">
        <button
          type="button"
          className="wf-cal-quick-btn"
          data-testid="move-to-date-today"
          onClick={() => onSelectDate(resolveCalendarQuickDate('today', new Date(), weekStart))}
        >
          <Icon name="sun" size={14} />
          <span>Today</span>
        </button>
        <button
          type="button"
          className="wf-cal-quick-btn"
          data-testid="move-to-date-tomorrow"
          onClick={() => onSelectDate(resolveCalendarQuickDate('tomorrow', new Date(), weekStart))}
        >
          <Icon name="moon" size={14} />
          <span>Tomorrow</span>
        </button>
        <button
          type="button"
          className="wf-cal-quick-btn"
          data-testid="move-to-date-next-week"
          onClick={() => onSelectDate(resolveCalendarQuickDate('next-week', new Date(), weekStart))}
        >
          <Icon name="calendar" size={14} />
          <span>Next week</span>
        </button>
      </div>
      <CalendarMonthGrid
        viewYear={viewYear}
        viewMonth={viewMonth}
        dotDates={dotDates}
        weekStart={weekStart}
        onPrevMonth={() => {
          const d = new Date(viewYear, viewMonth - 1, 1)
          setViewYear(d.getFullYear())
          setViewMonth(d.getMonth())
        }}
        onNextMonth={() => {
          const d = new Date(viewYear, viewMonth + 1, 1)
          setViewYear(d.getFullYear())
          setViewMonth(d.getMonth())
        }}
        onSelectDate={onSelectDate}
      />
    </div>
  )
}

export function CalendarFoundDatesPanel({
  isoDate,
  groups,
  dateFormat = DEFAULT_DATE_FORMAT,
  onZoom,
  onMoveToDay,
}: {
  isoDate: string
  groups: readonly CalendarFoundDateGroup[]
  dateFormat?: string
  onZoom: (placementId: PlacementId) => void
  onMoveToDay: (placementId: PlacementId, targetIso: string) => void
}) {
  const [open, setOpen] = useState(true)
  const totalCount = useMemo(
    () => groups.reduce((acc, group) => acc + group.items.length, 0),
    [groups],
  )
  if (totalCount === 0) return null

  return (
    <section
      className="wf-cal-found-section"
      data-testid="calendar-found-dates"
      aria-label="Found Dates"
    >
      <button
        type="button"
        className="wf-cal-found-header"
        data-testid="calendar-found-dates-toggle"
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
      >
        <ExpandTriangle open={open} />
        <span>Found Dates</span>
        <span className="wf-cal-found-count">{totalCount}</span>
      </button>

      {open && (
        <div className="wf-cal-found-groups">
          {groups.map(group => (
            <div key={group.parentPlacementId} className="wf-cal-found-card" data-testid="found-date-group">
              <div className="wf-cal-found-crumb">
                {group.breadcrumb.map((seg, i) => (
                  <span key={`${seg.placementId}-${i}`} className="wf-cal-found-crumb-seg">
                    {i > 0 && <span className="wf-cal-found-crumb-sep" aria-hidden="true">›</span>}
                    <button
                      type="button"
                      className="wf-cal-found-crumb-btn"
                      onClick={() => onZoom(seg.placementId)}
                    >
                      {seg.label}
                    </button>
                  </span>
                ))}
              </div>
              <div className="wf-cal-found-rows">
                {group.items.map(item => (
                  <div
                    key={item.placementId}
                    className={'wf-cal-found-row' + (item.node.completedAt ? ' completed' : '')}
                    data-testid="found-date-row"
                    data-placement-id={item.placementId}
                    draggable
                    onDragStart={event => {
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData(CALENDAR_DRAG_MIME, item.placementId)
                      event.dataTransfer.setData('text/plain', item.placementId)
                    }}
                  >
                    <span className="wf-cal-found-bullet" aria-hidden="true" />
                    <button
                      type="button"
                      className="wf-cal-found-title"
                      onClick={() => onZoom(item.placementId)}
                    >
                      <span className="wf-cal-found-text">{item.node.text.text || 'Untitled'}</span>
                      {item.source === 'note' && (
                        <span className="wf-cal-found-date-chip">
                          {formatDateRange(item.date, item.endDate, dateFormat)}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      className="wf-cal-found-move-btn"
                      data-testid="found-date-move-btn"
                      title="Move into this day"
                      onClick={() => onMoveToDay(item.placementId, isoDate)}
                    >
                      Move here
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
