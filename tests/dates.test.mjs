import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCalendarMonth,
  dateQuery,
  dateRangeHasMonth,
  dateRangeHasWeekday,
  dateRangesOverlap,
  formatDateRange,
  formatDateWithPattern,
  formatTime,
  isValidTime,
  parseDateInput,
  parseNumericDate,
  parseSingleDateExpression,
  weekdayHeaders,
} from '../src/dates.ts'
import { parseQuery, searchRows } from '../src/search.ts'
import {
  atomicDateDeletionRange,
  removeDateMark,
  snapOffsetOutOfDate,
  stepOffsetAcrossDate,
} from '../src/editor/richText.ts'

// Fixed anchor date: Wednesday, 2026-12-23
const NOW = new Date(2026, 11, 23)

function makeDateNode(id, text, marks = [], note = '', noteMarks = []) {
  return {
    id,
    text: { text, marks },
    note: { text: note, marks: noteMarks },
    completedAt: null,
    layoutMode: 'list',
  }
}

function makePlacement(id, parent, nodeId, rank) {
  return {
    id,
    parentPlacementId: parent,
    nodeId,
    childEdgeId: null,
    kind: nodeId === null ? 'root' : 'mirror',
    rank,
    collapsed: false,
  }
}

test('date parsing resolves YYYY-MM-DD, US numeric formats, natural language, month+day, weekdays, relative offsets, and ranges', () => {
  assert.equal(parseNumericDate('2026-12-25', NOW), '2026-12-25')
  assert.equal(parseNumericDate('2026/12/25', NOW), '2026-12-25')
  assert.equal(parseNumericDate('12/25/2026', NOW), '2026-12-25')
  assert.equal(parseNumericDate('12-25-26', NOW), '2026-12-25')
  assert.equal(parseNumericDate('12/25', NOW), '2026-12-25')
  assert.equal(parseNumericDate('2026-02-30', NOW), null)

  assert.deepEqual(parseSingleDateExpression('today', NOW), { date: '2026-12-23' })
  assert.deepEqual(parseSingleDateExpression('tomorrow', NOW), { date: '2026-12-24' })
  assert.deepEqual(parseSingleDateExpression('yesterday', NOW), { date: '2026-12-22' })
  assert.deepEqual(parseSingleDateExpression('this week', NOW), { date: '2026-12-20', endDate: '2026-12-26' })
  assert.deepEqual(parseSingleDateExpression('next week', NOW), { date: '2026-12-27', endDate: '2027-01-02' })
  assert.deepEqual(parseSingleDateExpression('last week', NOW), { date: '2026-12-13', endDate: '2026-12-19' })
  assert.deepEqual(parseSingleDateExpression('this month', NOW), { date: '2026-12-01', endDate: '2026-12-31' })
  assert.deepEqual(parseSingleDateExpression('next month', NOW), { date: '2027-01-01', endDate: '2027-01-31' })
  assert.deepEqual(parseSingleDateExpression('next friday', NOW), { date: '2027-01-01' })
  assert.deepEqual(parseSingleDateExpression('Dec 25', NOW), { date: '2026-12-25' })
  assert.deepEqual(parseSingleDateExpression('December 25th', NOW), { date: '2026-12-25' })
  assert.deepEqual(parseSingleDateExpression('Jan 5', NOW), { date: '2027-01-05' })
  assert.deepEqual(parseSingleDateExpression('Dec 2026', NOW), { date: '2026-12-01', endDate: '2026-12-31' })
  assert.deepEqual(parseSingleDateExpression('in 2 days', NOW), { date: '2026-12-25' })
  assert.deepEqual(parseSingleDateExpression('1 day ago', NOW), { date: '2026-12-22' })

  assert.deepEqual(parseDateInput('today - tomorrow', NOW), { date: '2026-12-23', endDate: '2026-12-24' })
  assert.deepEqual(parseDateInput('2026-12-28 - 2026-12-23', NOW), { date: '2026-12-23', endDate: '2026-12-28' })
  assert.equal(formatDateRange('2026-12-23', '2026-12-24'), '2026-12-23 - 2026-12-24')
  assert.equal(formatDateRange('2026-12-23'), '2026-12-23')
})

test('dateQuery detects !! picker trigger and inline date phrases while ignoring existing date marks', () => {
  const picker = dateQuery('Meeting !!', 10, [], NOW)
  assert.equal(picker?.trigger, 'picker')
  assert.equal(picker?.tokenStart, 8)

  const today = dateQuery('Meet today', 10, [], NOW)
  assert.equal(today?.trigger, 'inline')
  assert.equal(today?.date, '2026-12-23')
  assert.equal(today?.tokenStart, 5)

  const monthDay = dateQuery('Meet Dec 25', 11, [], NOW)
  assert.equal(monthDay?.trigger, 'inline')
  assert.equal(monthDay?.date, '2026-12-25')

  const rel = dateQuery('Follow up in 2 days', 19, [], NOW)
  assert.equal(rel?.trigger, 'inline')
  assert.equal(rel?.date, '2026-12-25')

  const iso = dateQuery('Deadline 2026-12-25', 19, [], NOW)
  assert.equal(iso?.trigger, 'inline')
  assert.equal(iso?.date, '2026-12-25')

  const range = dateQuery('Trip today - tomorrow', 21, [], NOW)
  assert.equal(range?.trigger, 'inline')
  assert.equal(range?.date, '2026-12-23')
  assert.equal(range?.endDate, '2026-12-24')

  // Suppress inside an already-converted date mark
  assert.equal(dateQuery('Deadline 2026-12-25', 19, [{ start: 9, end: 19 }], NOW), null)
})

test('dateQuery recognizes day-month, month-day ranges, "to" ranges, and rolling next/last N days', () => {
  const dayMonth = dateQuery('Meet 25 Dec', 11, [], NOW)
  assert.equal(dayMonth?.trigger, 'inline')
  assert.equal(dayMonth?.date, '2026-12-25')
  assert.equal(dayMonth?.raw, '25 Dec')

  const monthRange = dateQuery('Holiday Dec 25 - Dec 30', 23, [], NOW)
  assert.equal(monthRange?.trigger, 'inline')
  assert.equal(monthRange?.date, '2026-12-25')
  assert.equal(monthRange?.endDate, '2026-12-30')
  assert.equal(monthRange?.raw, 'Dec 25 - Dec 30')

  const toRange = dateQuery('Trip today to tomorrow', 22, [], NOW)
  assert.equal(toRange?.trigger, 'inline')
  assert.equal(toRange?.date, '2026-12-23')
  assert.equal(toRange?.endDate, '2026-12-24')
  assert.equal(toRange?.raw, 'today to tomorrow')

  const next7 = dateQuery('Plan next 7 days', 16, [], NOW)
  assert.equal(next7?.trigger, 'inline')
  assert.equal(next7?.date, '2026-12-23')
  assert.equal(next7?.endDate, '2026-12-30')
  assert.equal(next7?.raw, 'next 7 days')

  const last7 = dateQuery('Review last 7 days', 18, [], NOW)
  assert.equal(last7?.trigger, 'inline')
  assert.equal(last7?.date, '2026-12-16')
  assert.equal(last7?.endDate, '2026-12-23')

  // next <weekday> when today is the day before resolves to next week (+8), not tomorrow (+1)
  const saturday = new Date(2026, 11, 26) // Saturday 2026-12-26
  assert.deepEqual(parseSingleDateExpression('next sunday', saturday), { date: '2027-01-03' })
  // Wide left range preserves max(leftEnd, rightEnd)
  assert.deepEqual(parseDateInput('this year - Dec 1', NOW), { date: '2026-01-01', endDate: '2026-12-31' })
})

test('semantic date search matches Workflowy behavior for months, month+day, years, weekdays, relative offsets, and negated dates', () => {
  // Mirrors the exact live Workflowy experiment T1..T5 on Wed 2026-12-23
  const nodes = [
    makeDateNode('t1', 'DT1 2026-12-23', [{ kind: 'date', start: 4, end: 14, date: '2026-12-23' }]),
    makeDateNode('t2', 'DT2 2026-12-25', [{ kind: 'date', start: 4, end: 14, date: '2026-12-25' }]),
    makeDateNode('t3', 'DT3 2027-01-05', [{ kind: 'date', start: 4, end: 14, date: '2027-01-05' }]),
    makeDateNode('t4', 'DT4 2026-12-28 - 2027-01-02', [
      { kind: 'date', start: 4, end: 27, date: '2026-12-28', endDate: '2027-01-02' },
    ]),
    makeDateNode('t5', 'DT5 plain December 2026-12-25 text'),
  ]
  const workspace = {
    version: 2,
    rootPlacementId: 'home',
    nodes,
    placements: [
      makePlacement('home', null, null, 'a'),
      makePlacement('p1', 'home', 't1', 'a'),
      makePlacement('p2', 'home', 't2', 'b'),
      makePlacement('p3', 'home', 't3', 'c'),
      makePlacement('p4', 'home', 't4', 'd'),
      makePlacement('p5', 'home', 't5', 'e'),
    ],
    edges: [],
  }

  // Months (semantic, matches date tags even when rendered as YYYY-MM-DD, skips plain text T5)
  assert.deepEqual([...searchRows(workspace, 'home', 'Dec', { now: NOW }).hits], ['p1', 'p2', 'p4'])
  assert.deepEqual([...searchRows(workspace, 'home', 'December', { now: NOW }).hits], ['p1', 'p2', 'p4'])
  assert.deepEqual([...searchRows(workspace, 'home', 'Jan', { now: NOW }).hits], ['p3', 'p4'])
  assert.deepEqual([...searchRows(workspace, 'home', 'January', { now: NOW }).hits], ['p3', 'p4'])
  // Quoted "December" searches literal text
  assert.deepEqual([...searchRows(workspace, 'home', '"December"', { now: NOW }).hits], ['p5'])

  // Month+Day, Month+Year, Years
  assert.deepEqual([...searchRows(workspace, 'home', 'Dec 25', { now: NOW }).hits], ['p2'])
  assert.deepEqual([...searchRows(workspace, 'home', 'December 25', { now: NOW }).hits], ['p2'])
  assert.deepEqual([...searchRows(workspace, 'home', 'Jan 5', { now: NOW }).hits], ['p3'])
  assert.deepEqual([...searchRows(workspace, 'home', 'Dec 2026', { now: NOW }).hits], ['p1', 'p2', 'p4'])
  assert.deepEqual([...searchRows(workspace, 'home', 'Jan 2027', { now: NOW }).hits], ['p3', 'p4'])
  assert.deepEqual([...searchRows(workspace, 'home', '2026', { now: NOW }).hits], ['p1', 'p2', 'p4', 'p5'])
  assert.deepEqual([...searchRows(workspace, 'home', '2027', { now: NOW }).hits], ['p3', 'p4'])

  // Bare weekdays resolve to current/upcoming weekday (matching Workflowy)
  assert.deepEqual([...searchRows(workspace, 'home', 'Wed', { now: NOW }).hits], ['p1'])
  assert.deepEqual([...searchRows(workspace, 'home', 'Fri', { now: NOW }).hits], ['p2'])
  assert.deepEqual([...searchRows(workspace, 'home', 'Tue', { now: NOW }).hits], ['p4'])
  assert.deepEqual([...searchRows(workspace, 'home', 'day-of-week:wednesday', { now: NOW }).hits], ['p1', 'p4'])

  // Natural periods & relative offsets
  assert.deepEqual([...searchRows(workspace, 'home', 'today', { now: NOW }).hits], ['p1'])
  assert.deepEqual([...searchRows(workspace, 'home', 'in 2 days', { now: NOW }).hits], ['p2'])
  assert.deepEqual([...searchRows(workspace, 'home', 'this week', { now: NOW }).hits], ['p1', 'p2'])
  assert.deepEqual([...searchRows(workspace, 'home', 'next week', { now: NOW }).hits], ['p4'])
  assert.deepEqual([...searchRows(workspace, 'home', 'this month', { now: NOW }).hits], ['p1', 'p2', 'p4'])
  assert.deepEqual([...searchRows(workspace, 'home', 'next month', { now: NOW }).hits], ['p3', 'p4'])

  // Numeric & range queries
  assert.deepEqual([...searchRows(workspace, 'home', '2026-12-25', { now: NOW }).hits], ['p2'])
  assert.deepEqual([...searchRows(workspace, 'home', '12/25', { now: NOW }).hits], ['p2'])
  assert.deepEqual([...searchRows(workspace, 'home', '12/23 - 12/26', { now: NOW }).hits], ['p1', 'p2'])
  assert.deepEqual([...searchRows(workspace, 'home', 'Dec 23 - Dec 26', { now: NOW }).hits], ['p1', 'p2'])

  // Operators
  assert.deepEqual([...searchRows(workspace, 'home', 'has:date', { now: NOW }).hits], ['p1', 'p2', 'p3', 'p4'])
  assert.deepEqual([...searchRows(workspace, 'home', '-has:date', { now: NOW }).hits], ['p5'])
  assert.deepEqual([...searchRows(workspace, 'home', 'date-before:2026-12-25', { now: NOW }).hits], ['p1'])
  assert.deepEqual([...searchRows(workspace, 'home', 'date-after:2026-12-25', { now: NOW }).hits], ['p3', 'p4'])

  // Negated bare date expressions implicitly require has:date (matching Workflowy!), while -date: includes non-date nodes
  assert.deepEqual([...searchRows(workspace, 'home', '-Dec', { now: NOW }).hits], ['p3'])
  assert.deepEqual([...searchRows(workspace, 'home', '-today', { now: NOW }).hits], ['p2', 'p3', 'p4'])
  assert.deepEqual([...searchRows(workspace, 'home', '-this week', { now: NOW }).hits], ['p3', 'p4'])
  assert.deepEqual([...searchRows(workspace, 'home', '-date:2026-12-25', { now: NOW }).hits], ['p1', 'p3', 'p4', 'p5'])

  assert.equal(parseQuery('this week', NOW).tokens.length, 1)
  assert.equal(parseQuery('-this week', NOW).tokens.length, 1)
  assert.equal(dateRangesOverlap('2026-12-23', '2026-12-25', '2026-12-25', '2026-12-27'), true)
  assert.equal(dateRangeHasWeekday('2026-12-23', undefined, 3), true)
  assert.equal(dateRangeHasMonth('2026-12-28', '2027-01-02', 12), true)
  assert.equal(dateRangeHasMonth('2026-12-28', '2027-01-02', 1), true)

  // 3-token & `to` bare date ranges
  const toQuery = parseQuery('Dec 1 to Dec 10', NOW)
  assert.equal(toQuery.tokens.length, 1)
  assert.deepEqual(toQuery.dateFilters, [{ op: 'range', start: '2026-12-01', end: '2026-12-10' }])

  const threeTokDash = parseQuery('Dec 25, 2026 - Jan 5, 2027', NOW)
  assert.equal(threeTokDash.tokens.length, 1)
  assert.deepEqual(threeTokDash.dateFilters, [{ op: 'range', start: '2026-12-25', end: '2027-01-05' }])
  assert.deepEqual([...searchRows(workspace, 'home', 'Dec 25, 2026 - Jan 5, 2027', { now: NOW }).hits], ['p2', 'p3', 'p4'])

  const threeTokTo = parseQuery('Dec 25, 2026 to Jan 5, 2027', NOW)
  assert.equal(threeTokTo.tokens.length, 1)
  assert.deepEqual(threeTokTo.dateFilters, [{ op: 'range', start: '2026-12-25', end: '2027-01-05' }])
  assert.deepEqual([...searchRows(workspace, 'home', 'Dec 25, 2026 to Jan 5, 2027', { now: NOW }).hits], ['p2', 'p3', 'p4'])

  const relTo = parseQuery('in 2 days to in 5 days', NOW)
  assert.equal(relTo.tokens.length, 1)
  assert.deepEqual(relTo.dateFilters, [{ op: 'range', start: '2026-12-25', end: '2026-12-28' }])

  // Non-date trailing words after `to` must not form a range
  const nonRange = parseQuery('today to do list', NOW)
  assert.equal(nonRange.tokens.length, 4)
  assert.equal(nonRange.tokens[0].kind, 'date')
  assert.deepEqual(nonRange.text, ['to', 'do', 'list'])
})

test('custom date formats and weekStart preference (sunday vs monday) sync across formatting, calendar, and search', () => {
  // Custom date format presets
  assert.equal(formatDateWithPattern('2026-12-25'), '2026-12-25')
  assert.equal(formatDateWithPattern('2026-12-25', 'YYYY-MM-DD'), '2026-12-25')
  assert.equal(formatDateWithPattern('2026-12-25', 'MMM D, YYYY'), 'Dec 25, 2026')
  assert.equal(formatDateWithPattern('2026-12-25', 'ddd, MMM D, YYYY'), 'Fri, Dec 25, 2026')
  assert.equal(formatDateWithPattern('2026-12-25', 'MM/DD/YYYY'), '12/25/2026')
  assert.equal(formatDateWithPattern('2026-12-25', 'DD/MM/YYYY'), '25/12/2026')
  assert.equal(
    formatDateRange('2026-12-25', '2026-12-30', 'MMM D, YYYY'),
    'Dec 25, 2026 - Dec 30, 2026',
  )

  // Week start preference: Sunday 2026-12-27
  const sundayAnchor = new Date(2026, 11, 27)
  assert.deepEqual(weekdayHeaders('sunday'), ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'])
  assert.deepEqual(weekdayHeaders('monday'), ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'])

  assert.deepEqual(parseSingleDateExpression('this week', sundayAnchor, 'sunday'), {
    date: '2026-12-27',
    endDate: '2027-01-02',
  })
  assert.deepEqual(parseSingleDateExpression('this week', sundayAnchor, 'monday'), {
    date: '2026-12-21',
    endDate: '2026-12-27',
  })
  assert.deepEqual(parseSingleDateExpression('next week', sundayAnchor, 'monday'), {
    date: '2026-12-28',
    endDate: '2027-01-03',
  })
  assert.deepEqual(parseSingleDateExpression('last week', sundayAnchor, 'monday'), {
    date: '2026-12-14',
    endDate: '2026-12-20',
  })

  // Calendar grid leading day aligns with weekStart (Dec 2026 starts on Tuesday Dec 1)
  const sunGrid = buildCalendarMonth(2026, 11, sundayAnchor, 'sunday')
  const monGrid = buildCalendarMonth(2026, 11, sundayAnchor, 'monday')
  assert.equal(sunGrid[0].iso, '2026-11-29') // Sunday
  assert.equal(monGrid[0].iso, '2026-11-30') // Monday

  // Search `this week` honors weekStart
  const nodes = [
    makeDateNode('d-mon', 'Task Mon 2026-12-21', [{ kind: 'date', start: 9, end: 19, date: '2026-12-21' }]),
    makeDateNode('d-sun', 'Task Sun 2026-12-27', [{ kind: 'date', start: 9, end: 19, date: '2026-12-27' }]),
    makeDateNode('d-next-mon', 'Task Next Mon 2026-12-28', [{ kind: 'date', start: 14, end: 24, date: '2026-12-28' }]),
  ]
  const workspace = {
    version: 2,
    rootPlacementId: 'home',
    nodes,
    placements: [
      makePlacement('home', null, null, 'a'),
      makePlacement('p-mon', 'home', 'd-mon', 'a'),
      makePlacement('p-sun', 'home', 'd-sun', 'b'),
      makePlacement('p-next-mon', 'home', 'd-next-mon', 'c'),
    ],
    edges: [],
  }
  assert.deepEqual([...searchRows(workspace, 'home', 'this week', { now: sundayAnchor, weekStart: 'sunday' }).hits], ['p-sun', 'p-next-mon'])
  assert.deepEqual([...searchRows(workspace, 'home', 'this week', { now: sundayAnchor, weekStart: 'monday' }).hits], ['p-mon', 'p-sun'])
})

test('Wave 5 time-of-day formatting supports 24h and 12h while preserving date-only default', () => {
  assert.equal(isValidTime('09:30'), true)
  assert.equal(isValidTime('23:59'), true)
  assert.equal(isValidTime('24:00'), false)
  assert.equal(isValidTime('9:30'), false)

  assert.equal(formatTime('00:05', '24h'), '00:05')
  assert.equal(formatTime('00:05', '12h'), '12:05 AM')
  assert.equal(formatTime('12:00', '12h'), '12:00 PM')
  assert.equal(formatTime('14:30', '24h'), '14:30')
  assert.equal(formatTime('14:30', '12h'), '2:30 PM')

  // Date-only rendering remains unchanged
  assert.equal(formatDateRange('2026-12-25'), '2026-12-25')
  assert.equal(formatDateRange('2026-12-25', undefined, 'YYYY-MM-DD', '14:30', undefined, '24h'), '2026-12-25 14:30')
  assert.equal(formatDateRange('2026-12-25', undefined, 'YYYY-MM-DD', '14:30', undefined, '12h'), '2026-12-25 2:30 PM')
  assert.equal(
    formatDateRange('2026-12-25', '2026-12-26', 'MMM D, YYYY', '09:00', '17:30', '12h'),
    'Dec 25, 2026 9:00 AM - Dec 26, 2026 5:30 PM',
  )
})

test('atomic date cursor helpers jump, snap, and expand deletions cleanly around date marks', () => {
  const text = 'Standup 2027-01-01 ('
  const marks = [{ start: 8, end: 18 }]

  // ArrowLeft / ArrowRight step across the date in one jump
  assert.equal(stepOffsetAcrossDate(marks, 19, 'left'), null)
  assert.equal(stepOffsetAcrossDate(marks, 18, 'left'), 8)
  assert.equal(stepOffsetAcrossDate(marks, 13, 'left'), 8)
  assert.equal(stepOffsetAcrossDate(marks, 8, 'left'), null)

  assert.equal(stepOffsetAcrossDate(marks, 7, 'right'), null)
  assert.equal(stepOffsetAcrossDate(marks, 8, 'right'), 18)
  assert.equal(stepOffsetAcrossDate(marks, 13, 'right'), 18)
  assert.equal(stepOffsetAcrossDate(marks, 18, 'right'), null)

  // Snap offsets out of date interior
  assert.equal(snapOffsetOutOfDate(marks, 8), 8)
  assert.equal(snapOffsetOutOfDate(marks, 18), 18)
  assert.equal(snapOffsetOutOfDate(marks, 11, 'nearest'), 8)
  assert.equal(snapOffsetOutOfDate(marks, 15, 'nearest'), 18)
  assert.equal(snapOffsetOutOfDate(marks, 15, 'left'), 8)
  assert.equal(snapOffsetOutOfDate(marks, 11, 'right'), 18)

  // Atomic Backspace / Delete (collapsed, inside, range-overlap, word-delete)
  assert.equal(atomicDateDeletionRange(text, marks, 20, 20, 'Backspace'), null)
  assert.equal(atomicDateDeletionRange(text, marks, 19, 19, 'Backspace'), null)
  assert.deepEqual(atomicDateDeletionRange(text, marks, 18, 18, 'Backspace'), { start: 8, end: 18 })
  assert.deepEqual(atomicDateDeletionRange(text, marks, 14, 14, 'Backspace'), { start: 8, end: 18 })
  assert.deepEqual(atomicDateDeletionRange(text, marks, 19, 19, 'Backspace', true), { start: 8, end: 19 })

  assert.equal(atomicDateDeletionRange(text, marks, 7, 7, 'Delete'), null)
  assert.deepEqual(atomicDateDeletionRange(text, marks, 8, 8, 'Delete'), { start: 8, end: 18 })
  assert.deepEqual(atomicDateDeletionRange(text, marks, 14, 14, 'Delete'), { start: 8, end: 18 })
  assert.deepEqual(atomicDateDeletionRange(text, marks, 7, 7, 'Delete', true), { start: 7, end: 18 })

  // Partial selection overlapping date expands to include the full date
  assert.deepEqual(atomicDateDeletionRange(text, marks, 15, 20, 'Backspace'), { start: 8, end: 20 })
  assert.deepEqual(atomicDateDeletionRange(text, marks, 4, 12, 'Delete'), { start: 4, end: 18 })
  assert.equal(atomicDateDeletionRange(text, marks, 0, 7, 'Backspace'), null)

  // removeDateMark uses exact anchor even when duplicate dates exist
  const dupDoc = {
    text: '2027-01-01 and 2027-01-01',
    marks: [
      { kind: 'date', start: 0, end: 10, date: '2027-01-01' },
      { kind: 'date', start: 15, end: 25, date: '2027-01-01' },
    ],
  }
  const removedSecond = removeDateMark(dupDoc, dupDoc.marks[1])
  assert.equal(removedSecond.doc.text, '2027-01-01 and ')
  assert.equal(removedSecond.caret, 15)
  assert.deepEqual(removedSecond.doc.marks, [{ kind: 'date', start: 0, end: 10, date: '2027-01-01' }])
})
