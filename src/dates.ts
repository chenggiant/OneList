/**
 * Date tag parsing, formatting (YYYY-MM-DD default), natural-language resolution,
 * and calendar helpers for OneList.
 */

export type WeekStart = 'sunday' | 'monday'
export type TimeFormat = '12h' | '24h'

export const DEFAULT_DATE_FORMAT = 'YYYY-MM-DD'
export const DEFAULT_TIME_FORMAT: TimeFormat = '24h'

export const DATE_FORMAT_PRESETS: ReadonlyArray<{ value: string; label: string; example: string }> = [
  { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD', example: '2026-12-25' },
  { value: 'MMM D, YYYY', label: 'MMM D, YYYY', example: 'Dec 25, 2026' },
  { value: 'ddd, MMM D, YYYY', label: 'ddd, MMM D, YYYY', example: 'Fri, Dec 25, 2026' },
  { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY', example: '12/25/2026' },
  { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY', example: '25/12/2026' },
]

export type DateRange = {
  date: string
  endDate?: string
}

export type InlineDateMatch = {
  tokenStart: number
  tokenEnd: number
  raw: string
  trigger: 'inline' | 'picker'
  date: string
  endDate?: string
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const WEEKDAYS: Record<string, number> = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
}

export function parseMonthName(raw: string): number | null {
  const key = raw.trim().toLowerCase().replace(/\.$/, '')
  return key in MONTHS ? MONTHS[key] : null
}

export function parseYearToken(raw: string): number | null {
  if (!/^\d{4}$/.test(raw.trim())) return null
  const year = Number(raw.trim())
  return year >= 1900 && year <= 2199 ? year : null
}

function stripOrdinal(raw: string): string {
  return raw.replace(/(\d+)(?:st|nd|rd|th)$/i, '$1')
}

export function resolveMonthDay(month: number, day: number, explicitYear: number | null, now: Date = new Date()): string | null {
  if (explicitYear !== null) return makeIso(explicitYear, month, day)
  const thisYear = now.getFullYear()
  const candidate = new Date(thisYear, month - 1, day)
  if (candidate.getFullYear() !== thisYear || candidate.getMonth() !== month - 1 || candidate.getDate() !== day) {
    return null
  }
  // If more than ~6 months in the past (e.g. searching "Jan 5" on Dec 23), resolve to next year like Workflowy
  const sixMonthsAgo = addDays(now, -180)
  const resolvedYear = candidate < sixMonthsAgo ? thisYear + 1 : thisYear
  return makeIso(resolvedYear, month, day)
}

export function monthYearBounds(year: number, month: number): DateRange | null {
  if (month < 1 || month > 12 || year < 1900 || year > 2199) return null
  const lastDay = new Date(year, month, 0).getDate()
  return {
    date: `${year}-${pad2(month)}-01`,
    endDate: `${year}-${pad2(month)}-${pad2(lastDay)}`,
  }
}

export function dateRangeHasMonth(startIso: string, endIso: string | undefined, targetMonth: number): boolean {
  const start = parseIsoDate(startIso)
  if (!start) return false
  const end = endIso ? parseIsoDate(endIso) : start
  if (!end) return start.getMonth() + 1 === targetMonth
  let y = start.getFullYear()
  let m = start.getMonth() + 1
  const endY = end.getFullYear()
  const endM = end.getMonth() + 1
  if ((endY - y) * 12 + (endM - m) >= 11) return true
  while (y < endY || (y === endY && m <= endM)) {
    if (m === targetMonth) return true
    m += 1
    if (m > 12) {
      m = 1
      y += 1
    }
  }
  return false
}

export const DAY_OF_WEEK_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const

const SHORT_WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const SHORT_MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
const FULL_MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const

export function weekdayHeaders(weekStart: WeekStart = 'sunday'): readonly string[] {
  return weekStart === 'monday'
    ? ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']
    : ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
}

export function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

export function formatIsoDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

export function parseIsoDate(iso: string): Date | null {
  const m = ISO_RE.exec(iso)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const d = new Date(year, month - 1, day)
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null
  return d
}

export function isValidIsoDate(iso: string): boolean {
  return parseIsoDate(iso) !== null
}

export function addDays(base: Date, days: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days)
}

export function formatDateWithPattern(iso: string, format: string = DEFAULT_DATE_FORMAT): string {
  const pattern = format?.trim() || DEFAULT_DATE_FORMAT
  if (pattern === 'YYYY-MM-DD') return iso
  const parsed = parseIsoDate(iso)
  if (!parsed) return iso
  const year = parsed.getFullYear()
  const monthIdx = parsed.getMonth()
  const month = monthIdx + 1
  const day = parsed.getDate()
  const dow = parsed.getDay()
  return pattern.replace(/YYYY|YY|MMMM|MMM|MM|M|dddd|ddd|DD|D/g, (token) => {
    switch (token) {
      case 'YYYY': return String(year)
      case 'YY': return pad2(year % 100)
      case 'MMMM': return FULL_MONTH_NAMES[monthIdx]
      case 'MMM': return SHORT_MONTH_NAMES[monthIdx]
      case 'MM': return pad2(month)
      case 'M': return String(month)
      case 'dddd': return DAY_OF_WEEK_NAMES[dow]
      case 'ddd': return SHORT_WEEKDAY_NAMES[dow]
      case 'DD': return pad2(day)
      case 'D': return String(day)
      default: return token
    }
  })
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

export function isValidTime(raw: string | undefined | null): raw is string {
  return typeof raw === 'string' && TIME_RE.test(raw)
}

export function formatTime(time: string, timeFormat: TimeFormat = DEFAULT_TIME_FORMAT): string {
  const match = TIME_RE.exec(time)
  if (!match) return time
  const hours = Number(match[1])
  const minutes = match[2]
  if (timeFormat === '12h') {
    const suffix = hours >= 12 ? 'PM' : 'AM'
    const hour12 = hours % 12 === 0 ? 12 : hours % 12
    return `${hour12}:${minutes} ${suffix}`
  }
  return `${match[1]}:${minutes}`
}

export function formatDateRange(
  date: string,
  endDate?: string,
  dateFormat: string = DEFAULT_DATE_FORMAT,
  time?: string,
  endTime?: string,
  timeFormat: TimeFormat = DEFAULT_TIME_FORMAT,
): string {
  const startBase = formatDateWithPattern(date, dateFormat)
  const startLabel = isValidTime(time) ? `${startBase} ${formatTime(time, timeFormat)}` : startBase
  if (endDate && endDate !== date) {
    const endBase = formatDateWithPattern(endDate, dateFormat)
    const endLabel = isValidTime(endTime) ? `${endBase} ${formatTime(endTime, timeFormat)}` : endBase
    return `${startLabel} - ${endLabel}`
  }
  return startLabel
}

export function normalizeDateRange(a: string, b?: string): DateRange {
  if (!b || b === a) return { date: a }
  return a <= b ? { date: a, endDate: b } : { date: b, endDate: a }
}

function makeIso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const d = new Date(year, month - 1, day)
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null
  return formatIsoDate(d)
}

function expandTwoDigitYear(yy: number): number {
  return yy >= 70 ? 1900 + yy : 2000 + yy
}

/** Parse numeric date formats: YYYY-MM-DD, YYYY/MM/DD, MM-DD-YYYY, MM/DD/YYYY, MM-DD-YY, MM/DD/YY, MM-DD, MM/DD */
export function parseNumericDate(raw: string, now: Date = new Date()): string | null {
  const s = raw.trim()
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s)
  if (m) return makeIso(Number(m[1]), Number(m[2]), Number(m[3]))

  m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s)
  if (m) return makeIso(Number(m[3]), Number(m[1]), Number(m[2]))

  m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2})$/.exec(s)
  if (m) return makeIso(expandTwoDigitYear(Number(m[3])), Number(m[1]), Number(m[2]))

  m = /^(\d{1,2})[-/](\d{1,2})$/.exec(s)
  if (m) return makeIso(now.getFullYear(), Number(m[1]), Number(m[2]))

  return null
}

function weekBounds(base: Date, offsetWeeks: number, weekStart: WeekStart = 'sunday'): DateRange {
  const dayOfWeek = base.getDay() // 0 = Sunday .. 6 = Saturday
  const offsetFromStart = weekStart === 'monday' ? (dayOfWeek + 6) % 7 : dayOfWeek
  const start = addDays(base, -offsetFromStart + offsetWeeks * 7)
  const end = addDays(start, 6)
  return { date: formatIsoDate(start), endDate: formatIsoDate(end) }
}

function monthBounds(base: Date, offsetMonths: number): DateRange {
  const start = new Date(base.getFullYear(), base.getMonth() + offsetMonths, 1)
  const end = new Date(start.getFullYear(), start.getMonth() + 1, 0)
  return { date: formatIsoDate(start), endDate: formatIsoDate(end) }
}

function yearBounds(base: Date, offsetYears: number): DateRange {
  const year = base.getFullYear() + offsetYears
  return { date: `${year}-01-01`, endDate: `${year}-12-31` }
}

function resolveWeekday(targetDay: number, modifier: '' | 'next' | 'last', base: Date): string {
  const current = base.getDay()
  if (modifier === 'last') {
    const diff = ((current - targetDay) + 7) % 7 || 7
    return formatIsoDate(addDays(base, -diff))
  }
  if (modifier === 'next') {
    // Upcoming week's occurrence; if today is the day before (e.g. Saturday -> "next sunday"),
    // skip tomorrow (+1) and advance to the following week (+8).
    const daysUntilSunday = 7 - current
    let offset = daysUntilSunday + targetDay
    if (offset <= 1) offset += 7
    return formatIsoDate(addDays(base, offset))
  }
  const diff = (targetDay - current + 7) % 7
  return formatIsoDate(addDays(base, diff))
}

/**
 * Parse a single date expression (natural language OR numeric) into a DateRange.
 * Does NOT match ranges with ` - `; use `parseDateInput` for single OR range.
 */
export function parseSingleDateExpression(
  raw: string,
  now: Date = new Date(),
  weekStart: WeekStart = 'sunday',
): DateRange | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const lower = trimmed.toLowerCase().replace(/\s+/g, ' ')

  if (lower === 'today') return { date: formatIsoDate(now) }
  if (lower === 'tomorrow') return { date: formatIsoDate(addDays(now, 1)) }
  if (lower === 'yesterday') return { date: formatIsoDate(addDays(now, -1)) }

  if (lower === 'this week') return weekBounds(now, 0, weekStart)
  if (lower === 'next week') return weekBounds(now, 1, weekStart)
  if (lower === 'last week') return weekBounds(now, -1, weekStart)

  if (lower === 'this month') return monthBounds(now, 0)
  if (lower === 'next month') return monthBounds(now, 1)
  if (lower === 'last month') return monthBounds(now, -1)

  if (lower === 'this year') return yearBounds(now, 0)
  if (lower === 'next year') return yearBounds(now, 1)
  if (lower === 'last year') return yearBounds(now, -1)

  const weekdayMatch = /^(?:(next|last)\s+)?([a-z]+)$/.exec(lower)
  if (weekdayMatch && weekdayMatch[2] in WEEKDAYS) {
    const mod = (weekdayMatch[1] ?? '') as '' | 'next' | 'last'
    const iso = resolveWeekday(WEEKDAYS[weekdayMatch[2]], mod, now)
    return { date: iso }
  }

  // Relative day/week offsets: `in 2 days`, `2 days ago`, `next 7 days`, `last 7 days`
  const inDays = /^in\s+(\d{1,3})\s+days?$/.exec(lower)
  if (inDays) return { date: formatIsoDate(addDays(now, Number(inDays[1]))) }
  const daysAgo = /^(\d{1,3})\s+days?\s+ago$/.exec(lower)
  if (daysAgo) return { date: formatIsoDate(addDays(now, -Number(daysAgo[1]))) }
  const nextDays = /^next\s+(\d{1,3})\s+days?$/.exec(lower)
  if (nextDays) {
    const n = Number(nextDays[1])
    return { date: formatIsoDate(now), endDate: formatIsoDate(addDays(now, n)) }
  }
  const lastDays = /^last\s+(\d{1,3})\s+days?$/.exec(lower)
  if (lastDays) {
    const n = Number(lastDays[1])
    return { date: formatIsoDate(addDays(now, -n)), endDate: formatIsoDate(now) }
  }

  // Month + Day (+ optional Year): `Dec 25`, `December 25th`, `Dec 25, 2026`, `Jan 5 2027`
  const monthDayMatch = /^([a-z]+)\.?\s+(\d{1,2}(?:st|nd|rd|th)?)(?:,?\s+(\d{4}))?$/.exec(lower)
  if (monthDayMatch && monthDayMatch[1] in MONTHS) {
    const month = MONTHS[monthDayMatch[1]]
    const day = Number(stripOrdinal(monthDayMatch[2]))
    const year = monthDayMatch[3] ? Number(monthDayMatch[3]) : null
    const iso = resolveMonthDay(month, day, year, now)
    if (iso) return { date: iso }
  }

  // Day + Month (+ optional Year): `25 Dec`, `25th December 2026`
  const dayMonthMatch = /^(\d{1,2}(?:st|nd|rd|th)?)\s+([a-z]+)\.?(?:,?\s+(\d{4}))?$/.exec(lower)
  if (dayMonthMatch && dayMonthMatch[2] in MONTHS) {
    const day = Number(stripOrdinal(dayMonthMatch[1]))
    const month = MONTHS[dayMonthMatch[2]]
    const year = dayMonthMatch[3] ? Number(dayMonthMatch[3]) : null
    const iso = resolveMonthDay(month, day, year, now)
    if (iso) return { date: iso }
  }

  // Month + Year: `Dec 2026`, `January 2027`
  const monthYearMatch = /^([a-z]+)\.?\s+(\d{4})$/.exec(lower)
  if (monthYearMatch && monthYearMatch[1] in MONTHS) {
    const bounds = monthYearBounds(Number(monthYearMatch[2]), MONTHS[monthYearMatch[1]])
    if (bounds) return bounds
  }

  const numeric = parseNumericDate(trimmed, now)
  if (numeric) return { date: numeric }
  return null
}

/** Parse either a single date expression or a range separated by ` - ` (or ` to `). */
export function parseDateInput(
  raw: string,
  now: Date = new Date(),
  weekStart: WeekStart = 'sunday',
): DateRange | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const rangeSep = /\s+(?:-|to)\s+/i.exec(trimmed)
  if (rangeSep && rangeSep.index !== undefined) {
    const leftRaw = trimmed.slice(0, rangeSep.index)
    const rightRaw = trimmed.slice(rangeSep.index + rangeSep[0].length)
    const left = parseSingleDateExpression(leftRaw, now, weekStart)
    const right = parseSingleDateExpression(rightRaw, now, weekStart)
    if (left && right) {
      const leftEnd = left.endDate ?? left.date
      const rightEnd = right.endDate ?? right.date
      const startIso = left.date <= right.date ? left.date : right.date
      const endIso = leftEnd >= rightEnd ? leftEnd : rightEnd
      return normalizeDateRange(startIso, endIso)
    }
  }
  return parseSingleDateExpression(trimmed, now, weekStart)
}

export function parseWeekdayName(raw: string): number | null {
  const key = raw.trim().toLowerCase()
  return key in WEEKDAYS ? WEEKDAYS[key] : null
}

/** Check whether two closed ISO date ranges overlap. */
export function dateRangesOverlap(
  aStart: string,
  aEnd: string | undefined,
  bStart: string,
  bEnd: string | undefined,
): boolean {
  const aHi = aEnd ?? aStart
  const bHi = bEnd ?? bStart
  return aStart <= bHi && bStart <= aHi
}

/** Check whether a date range includes any day falling on the target weekday (0=Sun..6=Sat). */
export function dateRangeHasWeekday(startIso: string, endIso: string | undefined, weekday: number): boolean {
  const start = parseIsoDate(startIso)
  if (!start) return false
  const end = endIso ? parseIsoDate(endIso) : start
  if (!end) return start.getDay() === weekday
  const diffDays = Math.round((end.getTime() - start.getTime()) / 86_400_000)
  if (diffDays >= 6) return true
  for (let i = 0; i <= Math.max(0, diffDays); i++) {
    if (addDays(start, i).getDay() === weekday) return true
  }
  return false
}

const MONTH_RE_SRC =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?'
const NUMERIC_RE_SRC = '(?:\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}|\\d{1,2}[-/]\\d{1,2}(?:[-/]\\d{2,4})?)'
const MONTH_DAY_RE_SRC = `(?:${MONTH_RE_SRC}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?)`
const DAY_MONTH_RE_SRC = `(?:\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH_RE_SRC}(?:,?\\s+\\d{4})?)`
const RANGE_ENDPOINT_RE_SRC = `(?:${NUMERIC_RE_SRC}|${MONTH_DAY_RE_SRC}|${DAY_MONTH_RE_SRC}|today|tomorrow|yesterday)`

const INLINE_PATTERNS: RegExp[] = [
  // Date range: `<single> - <single>` or `<single> to <single>` (e.g. `today - tomorrow`, `today to tomorrow`, `Dec 25 - Dec 30`, `25 Dec - 30 Dec`, `2026-12-23 - 2026-12-30`)
  new RegExp(`(?:^|\\s)(${RANGE_ENDPOINT_RE_SRC}\\s+(?:-|to)\\s+${RANGE_ENDPOINT_RE_SRC})$`, 'i'),
  // Relative day offsets & rolling ranges: `in 2 days`, `2 days ago`, `next 7 days`, `last 7 days`
  /(?:^|\s)(in\s+\d{1,3}\s+days?|\d{1,3}\s+days?\s+ago|(?:next|last)\s+\d{1,3}\s+days?)$/i,
  // Month + Day (+ optional Year): `Dec 25`, `December 25, 2026`, `Jan 5`
  new RegExp(`(?:^|\\s)(${MONTH_DAY_RE_SRC})$`, 'i'),
  // Day + Month (+ optional Year): `25 Dec`, `25th December 2026`
  new RegExp(`(?:^|\\s)(${DAY_MONTH_RE_SRC})$`, 'i'),
  // Two-word natural periods / weekdays: `this week`, `next monday`, `last month`, etc.
  /(?:^|\s)((?:this|next|last)\s+(?:week|month|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sun))$/i,
  // Single-word natural dates: `today`, `tomorrow`, `yesterday`
  /(?:^|\s)(today|tomorrow|yesterday)$/i,
  // Numeric dates: `YYYY-MM-DD`, `YYYY/MM/DD`, `MM/DD/YYYY`, `MM-DD-YYYY`, `MM/DD/YY`, `MM-DD-YY`, `MM/DD`, `MM-DD`
  new RegExp(`(?:^|\\s)(${NUMERIC_RE_SRC})$`),
]

/**
 * Detect either `!!` (open calendar picker) or an inline date phrase right before the caret.
 * Returns null if the caret is inside an existing date mark range or does not end with a trigger.
 */
export function dateQuery(
  text: string,
  caret: number,
  existingDateRanges?: ReadonlyArray<{ start: number; end: number }>,
  now: Date = new Date(),
  weekStart: WeekStart = 'sunday',
): InlineDateMatch | null {
  if (caret <= 0) return null
  if (existingDateRanges?.some(range => caret > range.start && caret <= range.end)) {
    return null
  }
  const prefix = text.slice(0, caret)
  const pickerMatch = /(?:^|\s)(!!)$/.exec(prefix)
  if (pickerMatch) {
    const raw = pickerMatch[1]
    return {
      tokenStart: caret - raw.length,
      tokenEnd: caret,
      raw,
      trigger: 'picker',
      date: formatIsoDate(now),
    }
  }
  for (const pattern of INLINE_PATTERNS) {
    const match = pattern.exec(prefix)
    if (!match) continue
    const raw = match[1]
    const tokenStart = caret - raw.length
    if (existingDateRanges?.some(range => tokenStart < range.end && caret > range.start)) {
      return null
    }
    const parsed = parseDateInput(raw, now, weekStart)
    if (!parsed) continue
    return {
      tokenStart,
      tokenEnd: caret,
      raw,
      trigger: 'inline',
      date: parsed.date,
      endDate: parsed.endDate,
    }
  }
  return null
}

export type CalendarCell = {
  iso: string
  day: number
  inMonth: boolean
  isToday: boolean
}

export function buildCalendarMonth(
  year: number,
  monthIndex: number,
  now: Date = new Date(),
  weekStart: WeekStart = 'sunday',
): CalendarCell[] {
  const todayIso = formatIsoDate(now)
  const firstOfMonth = new Date(year, monthIndex, 1)
  const startOffset = weekStart === 'monday' ? (firstOfMonth.getDay() + 6) % 7 : firstOfMonth.getDay()
  const startDate = addDays(firstOfMonth, -startOffset)
  const cells: CalendarCell[] = []
  for (let i = 0; i < 42; i++) {
    const d = addDays(startDate, i)
    const iso = formatIsoDate(d)
    cells.push({
      iso,
      day: d.getDate(),
      inMonth: d.getMonth() === monthIndex,
      isToday: iso === todayIso,
    })
  }
  return cells
}
