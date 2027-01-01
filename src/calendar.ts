/**
 * Plan with Calendar engine:
 * - Native outline hierarchy under `📆 Calendar` (Year -> Month -> Week -> Day, configurable)
 * - Idempotent daily note lookup & chronological creation (`buildEnsureCalendarDayPlan`)
 * - Layout migration (`buildCalendarMigrationPlan`) for existing calendar nodes & dated items
 * - Inline Found Dates discovery for any day (`findCalendarFoundDates`)
 * - Dots on the Calendar (`computeCalendarDotDates`)
 * - Horizontal Day / Month / Year strip generation
 */

import type { Command, Node, NodeId, Placement, PlacementId, RichText, Workspace } from './domain.ts'
import {
  addDays,
  DEFAULT_DATE_FORMAT,
  formatDateWithPattern,
  formatIsoDate,
  isValidIsoDate,
  parseIsoDate,
  parseMonthName,
  parseYearToken,
  type WeekStart,
} from './dates.ts'
import { children, path, workspaceIndex as index } from './workspace.ts'
import { rankBetween } from './rank.ts'

export const CALENDAR_ROOT_TITLE = '📆 Calendar'

export type CalendarLayoutConfig = {
  year: boolean
  month: boolean
  week: boolean
}

export const DEFAULT_CALENDAR_LAYOUT: CalendarLayoutConfig = {
  year: true,
  month: true,
  week: false,
}

export type CalendarContext =
  | { kind: 'root'; calendarRootId: PlacementId }
  | { kind: 'year'; calendarRootId: PlacementId; year: number }
  | { kind: 'month'; calendarRootId: PlacementId; year: number; month: number } // month: 0..11
  | { kind: 'week'; calendarRootId: PlacementId; startIso: string; endIso: string }
  | {
      kind: 'day'
      calendarRootId: PlacementId
      date: string
      friendlyPrefix: 'Today,' | 'Tomorrow,' | 'Yesterday,' | null
    }

export type CalendarFoundDateItem = {
  placementId: PlacementId
  nodeId: NodeId
  node: Node
  parentPlacementId: PlacementId
  breadcrumb: Array<{ placementId: PlacementId; label: string }>
  date: string
  endDate?: string
  source: 'text' | 'note'
}

export type CalendarFoundDateGroup = {
  parentPlacementId: PlacementId
  breadcrumb: Array<{ placementId: PlacementId; label: string }>
  items: CalendarFoundDateItem[]
}

export type CalendarDayStripItem = {
  iso: string
  dayNum: number
  weekdayShort: string
  monthLabel: string | null // set on first visible item and month boundaries
  isToday: boolean
  isActive: boolean
  hasDot: boolean
}

export type CalendarMonthStripItem = {
  year: number
  month: number // 0..11
  label: string
  firstIso: string
  isCurrentMonth: boolean
  isActive: boolean
  hasDot: boolean
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
const SHORT_WEEKDAYS_2 = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const

function randomHex12(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(6)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  }
  return Math.random().toString(16).slice(2, 14).padEnd(12, '0').slice(0, 12)
}

export function parseCalendarLevels(raw?: string): CalendarLayoutConfig {
  if (raw === undefined || raw === null || raw === '') return { ...DEFAULT_CALENDAR_LAYOUT }
  if (raw.trim().toLowerCase() === 'flat' || raw.trim().toLowerCase() === 'none') {
    return { year: false, month: false, week: false }
  }
  const parts = new Set(
    raw
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean),
  )
  return {
    year: parts.has('year'),
    month: parts.has('month'),
    week: parts.has('week'),
  }
}

export function serializeCalendarLevels(config: CalendarLayoutConfig): string {
  const parts: string[] = []
  if (config.year) parts.push('year')
  if (config.month) parts.push('month')
  if (config.week) parts.push('week')
  return parts.length > 0 ? parts.join(',') : 'flat'
}

export function getFriendlyDayPrefix(
  isoDate: string,
  now: Date = new Date(),
): 'Today,' | 'Tomorrow,' | 'Yesterday,' | null {
  const todayIso = formatIsoDate(now)
  if (isoDate === todayIso) return 'Today,'
  if (isoDate === formatIsoDate(addDays(now, 1))) return 'Tomorrow,'
  if (isoDate === formatIsoDate(addDays(now, -1))) return 'Yesterday,'
  return null
}

/** Return the ISO date for Today, Tomorrow, or Next Week (first day of next week respecting weekStart). */
export function resolveCalendarQuickDate(
  kind: 'today' | 'tomorrow' | 'next-week',
  now: Date = new Date(),
  weekStart: WeekStart = 'sunday',
): string {
  if (kind === 'today') return formatIsoDate(now)
  if (kind === 'tomorrow') return formatIsoDate(addDays(now, 1))
  const dow = now.getDay()
  const offsetFromStart = weekStart === 'monday' ? (dow + 6) % 7 : dow
  const nextWeekStart = addDays(now, -offsetFromStart + 7)
  return formatIsoDate(nextWeekStart)
}

/** Compute the week range containing `isoDate`, respecting `weekStart`. */
export function weekRangeForDate(isoDate: string, weekStart: WeekStart = 'sunday'): { startIso: string; endIso: string; label: string } {
  const parsed = parseIsoDate(isoDate) ?? new Date()
  const dow = parsed.getDay()
  const offsetFromStart = weekStart === 'monday' ? (dow + 6) % 7 : dow
  const start = addDays(parsed, -offsetFromStart)
  const end = addDays(start, 6)
  const startIso = formatIsoDate(start)
  const endIso = formatIsoDate(end)
  const startLabel = `${SHORT_MONTHS[start.getMonth()]} ${start.getDate()}`
  const endLabel = start.getMonth() === end.getMonth()
    ? `${end.getDate()}`
    : `${SHORT_MONTHS[end.getMonth()]} ${end.getDate()}`
  return {
    startIso,
    endIso,
    label: `Week · ${startLabel}–${endLabel}`,
  }
}

function parseWeekLabelStart(text: string, fallbackYear: number): string | null {
  // Matches `Week · Dec 28–Jan 3` or `Week · Jan 1–7`
  const match = /^week\s*[·:-]\s*([a-z]{3})\s+(\d{1,2})/i.exec(text.trim())
  if (!match) return null
  const month = parseMonthName(match[1])
  const day = Number(match[2])
  if (!month || !day) return null
  const m = String(month).padStart(2, '0')
  const d = String(day).padStart(2, '0')
  return `${fallbackYear}-${m}-${d}`
}

/** Check if a node's text is a pure single-day Calendar day heading, and return its ISO date. */
export function getDayNodeDate(node: Node | undefined): string | null {
  if (!node) return null
  const trimmed = node.text.text.trim()
  if (!trimmed) return null
  const dateMarks = node.text.marks.filter(
    (m): m is Extract<RichText['marks'][number], { kind: 'date' }> => m.kind === 'date' && !m.endDate,
  )
  if (dateMarks.length !== 1) return null
  const mark = dateMarks[0]
  const slice = node.text.text.slice(mark.start, mark.end).trim()
  if (slice !== trimmed) return null
  return isValidIsoDate(mark.date) ? mark.date : null
}

/** Extract the first date mark from a node's text or note (used for migrating dated items under Calendar). */
export function getFirstNodeDate(node: Node | undefined): string | null {
  if (!node) return null
  for (const mark of node.text.marks) {
    if (mark.kind === 'date' && isValidIsoDate(mark.date)) return mark.date
  }
  for (const mark of node.note.marks) {
    if (mark.kind === 'date' && isValidIsoDate(mark.date)) return mark.date
  }
  return null
}

export function makeDayRichText(isoDate: string, dateFormat: string = DEFAULT_DATE_FORMAT): RichText {
  const label = formatDateWithPattern(isoDate, dateFormat)
  return {
    text: label,
    marks: [{ kind: 'date', start: 0, end: label.length, date: isoDate }],
  }
}

export function isCalendarRootTitle(text: string): boolean {
  const normalized = text.trim().toLowerCase()
  return normalized === '📆 calendar' || normalized === '📅 calendar' || normalized === 'calendar'
}

export function findCalendarRoot(
  workspace: Workspace,
  nodes: ReadonlyMap<NodeId, Node>,
  preferredRootId?: string | null,
): Placement | null {
  const idx = index(workspace)
  if (preferredRootId) {
    const preferred = idx.placements.get(preferredRootId as PlacementId)
    if (preferred && preferred.parentPlacementId !== null) return preferred
  }
  const topLevel = children(workspace, workspace.rootPlacementId)
  for (const placement of topLevel) {
    if (!placement.nodeId) continue
    const node = nodes.get(placement.nodeId)
    if (node && isCalendarRootTitle(node.text.text)) return placement
  }
  return null
}

function collectSubtreePlacements(workspace: Workspace, rootPlacementId: PlacementId): Placement[] {
  const result: Placement[] = []
  const stack: PlacementId[] = [rootPlacementId]
  while (stack.length > 0) {
    const current = stack.pop()!
    const kids = children(workspace, current)
    for (let i = kids.length - 1; i >= 0; i--) {
      result.push(kids[i])
      stack.push(kids[i].id)
    }
  }
  return result
}

/** Map of ISO date (`YYYY-MM-DD`) -> Placement for all day nodes under Calendar root. */
export function collectCalendarDays(
  workspace: Workspace,
  nodes: ReadonlyMap<NodeId, Node>,
  calendarRootId: PlacementId | null,
): Map<string, Placement> {
  const map = new Map<string, Placement>()
  if (!calendarRootId) return map
  const descendants = collectSubtreePlacements(workspace, calendarRootId)
  for (const placement of descendants) {
    if (!placement.nodeId) continue
    const iso = getDayNodeDate(nodes.get(placement.nodeId))
    if (iso && !map.has(iso)) {
      map.set(iso, placement)
    }
  }
  return map
}

export function findCalendarDayPlacement(
  workspace: Workspace,
  nodes: ReadonlyMap<NodeId, Node>,
  calendarRootId: PlacementId | null,
  isoDate: string,
): Placement | null {
  if (!calendarRootId || !isValidIsoDate(isoDate)) return null
  return collectCalendarDays(workspace, nodes, calendarRootId).get(isoDate) ?? null
}

function parseMonthContainerLabel(text: string, ancestorYear: number | null): { year: number; month: number } | null {
  const trimmed = text.trim()
  const parts = trimmed.split(/\s+/)
  if (parts.length === 1 && ancestorYear !== null) {
    const m = parseMonthName(parts[0])
    if (m !== null) return { year: ancestorYear, month: m - 1 }
  }
  if (parts.length === 2) {
    const m = parseMonthName(parts[0])
    const y = parseYearToken(parts[1])
    if (m !== null && y !== null) return { year: y, month: m - 1 }
  }
  return null
}

/** Detect whether `placementId` is the Calendar root or a Year / Month / Week / Day node inside Calendar. */
export function getCalendarContext(
  workspace: Workspace,
  nodes: ReadonlyMap<NodeId, Node>,
  placementId: PlacementId,
  calendarRootId: PlacementId | null,
  now: Date = new Date(),
  weekStart: WeekStart = 'sunday',
): CalendarContext | null {
  if (!calendarRootId) return null
  if (placementId === calendarRootId) {
    return { kind: 'root', calendarRootId }
  }
  const trail = path(workspace, placementId)
  const calIdx = trail.indexOf(calendarRootId)
  if (calIdx === -1) return null

  const idx = index(workspace)
  const targetPlacement = idx.placements.get(placementId)
  const targetNode = targetPlacement?.nodeId ? nodes.get(targetPlacement.nodeId) : undefined
  if (!targetNode) return null

  // 1. Day node (pure date mark)
  const dayIso = getDayNodeDate(targetNode)
  if (dayIso) {
    return {
      kind: 'day',
      calendarRootId,
      date: dayIso,
      friendlyPrefix: getFriendlyDayPrefix(dayIso, now),
    }
  }

  // 2. Year node (`2027`)
  const yearNum = parseYearToken(targetNode.text.text)
  if (yearNum !== null && calIdx === trail.length - 2) {
    return { kind: 'year', calendarRootId, year: yearNum }
  }

  // Find ancestor year if any
  let ancestorYear: number | null = null
  for (let i = calIdx + 1; i < trail.length - 1; i++) {
    const ancPlacement = idx.placements.get(trail[i])
    const ancNode = ancPlacement?.nodeId ? nodes.get(ancPlacement.nodeId) : undefined
    if (ancNode) {
      const y = parseYearToken(ancNode.text.text)
      if (y !== null) ancestorYear = y
    }
  }

  // 3. Month node (`Jan` or `Jan 2027`)
  const parsedMonth = parseMonthContainerLabel(targetNode.text.text, ancestorYear)
  if (parsedMonth) {
    return { kind: 'month', calendarRootId, year: parsedMonth.year, month: parsedMonth.month }
  }

  // 4. Week node (`Week · ...`)
  const weekStartIso = parseWeekLabelStart(targetNode.text.text, ancestorYear ?? now.getFullYear())
  if (weekStartIso && isValidIsoDate(weekStartIso)) {
    const wr = weekRangeForDate(weekStartIso, weekStart)
    return { kind: 'week', calendarRootId, startIso: wr.startIso, endIso: wr.endIso }
  }

  return null
}

function chronologicalRank<T extends { rank: string }>(
  siblings: readonly T[],
  keyOf: (item: T) => string | null,
  targetKey: string,
): string {
  const keyed = siblings
    .map(item => ({ rank: item.rank, key: keyOf(item) }))
    .filter((entry): entry is { rank: string; key: string } => entry.key !== null)

  let prevRank: string | undefined
  let nextRank: string | undefined
  for (const entry of keyed) {
    if (entry.key < targetKey) {
      prevRank = entry.rank
    } else if (entry.key > targetKey) {
      nextRank = entry.rank
      break
    }
  }
  if (!prevRank && !nextRank && siblings.length > 0) {
    return rankBetween(siblings[siblings.length - 1].rank, undefined)
  }
  return rankBetween(prevRank, nextRank)
}

function monthSortKey(year: number, monthIndex: number): string {
  return `${String(year).padStart(4, '0')}-${String(monthIndex + 1).padStart(2, '0')}`
}

export type EnsureCalendarDayResult = {
  commands: Command[]
  calendarRootId: PlacementId
  dayPlacementId: PlacementId
  created: boolean
  createdCalendarRoot: boolean
}

/**
 * Compute the minimal atomic commands needed to ensure the Calendar hierarchy and
 * target Day node exist for `isoDate`. If the day node already exists anywhere under
 * `📆 Calendar`, returns `commands: []` and reuses it.
 */
export function buildEnsureCalendarDayPlan(
  workspace: Workspace,
  nodes: ReadonlyMap<NodeId, Node>,
  isoDate: string,
  options: {
    preferredRootId?: string | null
    layout?: CalendarLayoutConfig
    dateFormat?: string
    weekStart?: WeekStart
    makeId?: () => string
  } = {},
): EnsureCalendarDayResult {
  const layout = options.layout ?? DEFAULT_CALENDAR_LAYOUT
  const dateFormat = options.dateFormat ?? DEFAULT_DATE_FORMAT
  const weekStart = options.weekStart ?? 'sunday'
  const makeId = options.makeId ?? randomHex12

  const parsed = parseIsoDate(isoDate)
  if (!parsed) throw new Error(`Invalid ISO date: ${isoDate}`)
  const year = parsed.getFullYear()
  const monthIdx = parsed.getMonth()

  const existingRoot = findCalendarRoot(workspace, nodes, options.preferredRootId)
  if (existingRoot) {
    const existingDay = findCalendarDayPlacement(workspace, nodes, existingRoot.id, isoDate)
    if (existingDay) {
      return {
        commands: [],
        calendarRootId: existingRoot.id,
        dayPlacementId: existingDay.id,
        created: false,
        createdCalendarRoot: false,
      }
    }
  }

  const commands: Command[] = []
  let calendarRootId: PlacementId
  let createdCalendarRoot = false

  if (existingRoot) {
    calendarRootId = existingRoot.id
  } else {
    calendarRootId = makeId() as PlacementId
    const newNodeId = makeId() as NodeId
    const topSiblings = children(workspace, workspace.rootPlacementId)
    const rank = rankBetween(undefined, topSiblings[0]?.rank)
    commands.push({
      op: 'createPlacement',
      parentPlacementId: workspace.rootPlacementId,
      rank,
      text: { text: CALENDAR_ROOT_TITLE, marks: [] },
      newNodeId,
      newPlacementId: calendarRootId,
      collapsed: true,
    })
    createdCalendarRoot = true
  }

  let currentParentId: PlacementId = calendarRootId
  let parentIsNew = createdCalendarRoot

  // Level 1: Year
  if (layout.year) {
    const yearLabel = String(year)
    const existingYears = parentIsNew ? [] : children(workspace, currentParentId)
    const matchedYear = existingYears.find(p => p.nodeId && nodes.get(p.nodeId)?.text.text.trim() === yearLabel)
    if (matchedYear) {
      currentParentId = matchedYear.id
      parentIsNew = false
    } else {
      const yearPid = makeId() as PlacementId
      const yearNid = makeId() as NodeId
      const rank = chronologicalRank(
        existingYears,
        p => {
          const y = p.nodeId ? parseYearToken(nodes.get(p.nodeId)?.text.text ?? '') : null
          return y !== null ? String(y).padStart(4, '0') : null
        },
        String(year).padStart(4, '0'),
      )
      commands.push({
        op: 'createPlacement',
        parentPlacementId: currentParentId,
        rank,
        text: { text: yearLabel, marks: [] },
        newNodeId: yearNid,
        newPlacementId: yearPid,
      })
      currentParentId = yearPid
      parentIsNew = true
    }
  }

  // Level 2: Month
  if (layout.month) {
    const monthLabel = layout.year ? SHORT_MONTHS[monthIdx] : `${SHORT_MONTHS[monthIdx]} ${year}`
    const existingMonths = parentIsNew ? [] : children(workspace, currentParentId)
    const matchedMonth = existingMonths.find(p => {
      if (!p.nodeId) return false
      const parsedM = parseMonthContainerLabel(nodes.get(p.nodeId)?.text.text ?? '', layout.year ? year : null)
      return parsedM !== null && parsedM.year === year && parsedM.month === monthIdx
    })
    if (matchedMonth) {
      currentParentId = matchedMonth.id
      parentIsNew = false
    } else {
      const monthPid = makeId() as PlacementId
      const monthNid = makeId() as NodeId
      const rank = chronologicalRank(
        existingMonths,
        p => {
          if (!p.nodeId) return null
          const parsedM = parseMonthContainerLabel(nodes.get(p.nodeId)?.text.text ?? '', layout.year ? year : null)
          return parsedM ? monthSortKey(parsedM.year, parsedM.month) : null
        },
        monthSortKey(year, monthIdx),
      )
      commands.push({
        op: 'createPlacement',
        parentPlacementId: currentParentId,
        rank,
        text: { text: monthLabel, marks: [] },
        newNodeId: monthNid,
        newPlacementId: monthPid,
      })
      currentParentId = monthPid
      parentIsNew = true
    }
  }

  // Level 3: Week
  if (layout.week) {
    const wr = weekRangeForDate(isoDate, weekStart)
    const existingWeeks = parentIsNew ? [] : children(workspace, currentParentId)
    const matchedWeek = existingWeeks.find(p => p.nodeId && nodes.get(p.nodeId)?.text.text.trim() === wr.label)
    if (matchedWeek) {
      currentParentId = matchedWeek.id
      parentIsNew = false
    } else {
      const weekPid = makeId() as PlacementId
      const weekNid = makeId() as NodeId
      const rank = chronologicalRank(
        existingWeeks,
        p => (p.nodeId ? parseWeekLabelStart(nodes.get(p.nodeId)?.text.text ?? '', year) : null),
        wr.startIso,
      )
      commands.push({
        op: 'createPlacement',
        parentPlacementId: currentParentId,
        rank,
        text: { text: wr.label, marks: [] },
        newNodeId: weekNid,
        newPlacementId: weekPid,
      })
      currentParentId = weekPid
      parentIsNew = true
    }
  }

  // Level 4: Day node
  const daySiblings = parentIsNew ? [] : children(workspace, currentParentId)
  const dayPid = makeId() as PlacementId
  const dayNid = makeId() as NodeId
  const dayRank = chronologicalRank(
    daySiblings,
    p => (p.nodeId ? getDayNodeDate(nodes.get(p.nodeId)) : null),
    isoDate,
  )
  commands.push({
    op: 'createPlacement',
    parentPlacementId: currentParentId,
    rank: dayRank,
    text: makeDayRichText(isoDate, dateFormat),
    newNodeId: dayNid,
    newPlacementId: dayPid,
  })

  return {
    commands,
    calendarRootId,
    dayPlacementId: dayPid,
    created: true,
    createdCalendarRoot,
  }
}

export type CalendarMigrationPlan = {
  commands: Command[]
  calendarRootId: PlacementId | null
  movedCount: number
}

/**
 * Reorganize all existing Calendar day nodes AND any dated bullets placed under the
 * Calendar root into the target `CalendarLayoutConfig`, then delete now-empty old
 * Year/Month/Week container nodes. All returned commands run in a single atomic batch.
 */
export function buildCalendarMigrationPlan(
  workspace: Workspace,
  nodes: ReadonlyMap<NodeId, Node>,
  targetLayout: CalendarLayoutConfig,
  options: {
    preferredRootId?: string | null
    dateFormat?: string
    weekStart?: WeekStart
    makeId?: () => string
  } = {},
): CalendarMigrationPlan {
  const dateFormat = options.dateFormat ?? DEFAULT_DATE_FORMAT
  const weekStart = options.weekStart ?? 'sunday'
  const makeId = options.makeId ?? randomHex12

  const root = findCalendarRoot(workspace, nodes, options.preferredRootId)
  if (!root) return { commands: [], calendarRootId: null, movedCount: 0 }

  const descendants = collectSubtreePlacements(workspace, root.id)
  const dayPlacementsByIso = new Map<string, Placement>()
  const looseDatedItems: Array<{ placement: Placement; isoDate: string }> = []
  const containerCandidates = new Set<PlacementId>()

  // Identify pure day nodes, container nodes, and loose dated items directly under Calendar or containers
  const idx = index(workspace)
  const isInsideDaySubtree = (pid: PlacementId): boolean => {
    let cur = idx.placements.get(pid)?.parentPlacementId ?? null
    while (cur && cur !== root.id) {
      const p = idx.placements.get(cur)
      if (p?.nodeId && getDayNodeDate(nodes.get(p.nodeId))) return true
      cur = p?.parentPlacementId ?? null
    }
    return false
  }

  for (const p of descendants) {
    if (!p.nodeId) continue
    if (isInsideDaySubtree(p.id)) continue
    const node = nodes.get(p.nodeId)
    if (!node) continue
    const pureDay = getDayNodeDate(node)
    if (pureDay) {
      if (!dayPlacementsByIso.has(pureDay)) {
        dayPlacementsByIso.set(pureDay, p)
      }
      continue
    }
    const text = node.text.text.trim()
    const isContainer =
      parseYearToken(text) !== null
      || parseMonthContainerLabel(text, 2000) !== null
      || /^week\s*[·:-]/i.test(text)
    if (isContainer) {
      containerCandidates.add(p.id)
      continue
    }
    const firstDate = getFirstNodeDate(node)
    if (firstDate) {
      looseDatedItems.push({ placement: p, isoDate: firstDate })
    }
  }

  const allDates = new Set<string>([
    ...dayPlacementsByIso.keys(),
    ...looseDatedItems.map(item => item.isoDate),
  ])
  if (allDates.size === 0) {
    return { commands: [], calendarRootId: root.id, movedCount: 0 }
  }

  const commands: Command[] = []
  const keptContainers = new Set<PlacementId>()
  const createdBuckets = new Map<string, PlacementId>()
  const bucketRankCounter = new Map<string, string>()

  const nextRankForParent = (parentId: PlacementId): string => {
    const prev = bucketRankCounter.get(parentId)
    const existing = children(workspace, parentId)
    const lastExisting = existing.length > 0 ? existing[existing.length - 1].rank : undefined
    const base = prev && (!lastExisting || prev > lastExisting) ? prev : lastExisting
    const next = rankBetween(base, undefined)
    bucketRankCounter.set(parentId, next)
    return next
  }

  const findExistingChildContainer = (parentId: PlacementId, matcher: (node: Node) => boolean): Placement | null => {
    for (const child of children(workspace, parentId)) {
      if (!child.nodeId) continue
      const node = nodes.get(child.nodeId)
      if (node && matcher(node)) return child
    }
    return null
  }

  const ensureBucketForDate = (isoDate: string): PlacementId => {
    const parsed = parseIsoDate(isoDate)!
    const year = parsed.getFullYear()
    const monthIdx = parsed.getMonth()
    let parentId: PlacementId = root.id

    if (targetLayout.year) {
      const key = `Y:${year}`
      let pid = createdBuckets.get(key)
      if (!pid) {
        const existing = findExistingChildContainer(parentId, n => n.text.text.trim() === String(year))
        if (existing) {
          pid = existing.id
        } else {
          pid = makeId() as PlacementId
          commands.push({
            op: 'createPlacement',
            parentPlacementId: parentId,
            rank: nextRankForParent(parentId),
            text: { text: String(year), marks: [] },
            newNodeId: makeId() as NodeId,
            newPlacementId: pid,
          })
        }
        createdBuckets.set(key, pid)
      }
      keptContainers.add(pid)
      parentId = pid
    }

    if (targetLayout.month) {
      const key = `M:${parentId}:${year}-${monthIdx}`
      const monthLabel = targetLayout.year ? SHORT_MONTHS[monthIdx] : `${SHORT_MONTHS[monthIdx]} ${year}`
      let pid = createdBuckets.get(key)
      if (!pid) {
        const existing = findExistingChildContainer(parentId, n => {
          const pm = parseMonthContainerLabel(n.text.text, targetLayout.year ? year : null)
          return pm !== null && pm.year === year && pm.month === monthIdx
        })
        if (existing) {
          pid = existing.id
        } else {
          pid = makeId() as PlacementId
          commands.push({
            op: 'createPlacement',
            parentPlacementId: parentId,
            rank: nextRankForParent(parentId),
            text: { text: monthLabel, marks: [] },
            newNodeId: makeId() as NodeId,
            newPlacementId: pid,
          })
        }
        createdBuckets.set(key, pid)
      }
      keptContainers.add(pid)
      parentId = pid
    }

    if (targetLayout.week) {
      const wr = weekRangeForDate(isoDate, weekStart)
      const key = `W:${parentId}:${wr.startIso}`
      let pid = createdBuckets.get(key)
      if (!pid) {
        const existing = findExistingChildContainer(parentId, n => n.text.text.trim() === wr.label)
        if (existing) {
          pid = existing.id
        } else {
          pid = makeId() as PlacementId
          commands.push({
            op: 'createPlacement',
            parentPlacementId: parentId,
            rank: nextRankForParent(parentId),
            text: { text: wr.label, marks: [] },
            newNodeId: makeId() as NodeId,
            newPlacementId: pid,
          })
        }
        createdBuckets.set(key, pid)
      }
      keptContainers.add(pid)
      parentId = pid
    }

    return parentId
  }

  let movedCount = 0
  const sortedDates = [...allDates].sort()
  const finalDayPlacementId = new Map<string, PlacementId>()

  for (const isoDate of sortedDates) {
    const targetParentId = ensureBucketForDate(isoDate)
    const existingDay = dayPlacementsByIso.get(isoDate)
    if (existingDay) {
      finalDayPlacementId.set(isoDate, existingDay.id)
      if (existingDay.parentPlacementId !== targetParentId) {
        commands.push({
          op: 'movePlacement',
          placementId: existingDay.id,
          parentPlacementId: targetParentId,
          rank: nextRankForParent(targetParentId),
        })
        movedCount += 1
      }
    } else {
      const newDayPid = makeId() as PlacementId
      commands.push({
        op: 'createPlacement',
        parentPlacementId: targetParentId,
        rank: nextRankForParent(targetParentId),
        text: makeDayRichText(isoDate, dateFormat),
        newNodeId: makeId() as NodeId,
        newPlacementId: newDayPid,
      })
      finalDayPlacementId.set(isoDate, newDayPid)
    }
  }

  // Move loose dated bullets under their target day node
  for (const { placement, isoDate } of looseDatedItems) {
    const targetDayId = finalDayPlacementId.get(isoDate)
    if (!targetDayId || placement.parentPlacementId === targetDayId) continue
    commands.push({
      op: 'movePlacement',
      placementId: placement.id,
      parentPlacementId: targetDayId,
      rank: nextRankForParent(targetDayId),
    })
    movedCount += 1
  }

  // Delete obsolete container nodes bottom-up if they contain no non-moved non-container children
  const movedIds = new Set<PlacementId>(
    commands
      .filter((c): c is Extract<Command, { op: 'movePlacement' }> => c.op === 'movePlacement')
      .map(c => c.placementId),
  )
  const obsoleteContainers = [...containerCandidates].filter(id => !keptContainers.has(id))
  // Sort deepest first so child containers are evaluated/deleted before their parent containers
  obsoleteContainers.sort((a, b) => path(workspace, b).length - path(workspace, a).length)
  const deletedContainers = new Set<PlacementId>()
  for (const cid of obsoleteContainers) {
    const remaining = children(workspace, cid).filter(
      child => !movedIds.has(child.id) && !deletedContainers.has(child.id),
    )
    if (remaining.length === 0) {
      commands.push({ op: 'deletePlacement', placementId: cid, mode: 'location' })
      deletedContainers.add(cid)
    }
  }

  return { commands, calendarRootId: root.id, movedCount }
}

/** Check if a node matches `isoDate` via any date mark in its text or note. */
function findMatchingDateMark(
  node: Node,
  isoDate: string,
): { date: string; endDate?: string; source: 'text' | 'note' } | null {
  for (const mark of node.text.marks) {
    if (mark.kind !== 'date') continue
    if (mark.date === isoDate || (mark.endDate && mark.date <= isoDate && isoDate <= mark.endDate)) {
      return { date: mark.date, endDate: mark.endDate, source: 'text' }
    }
  }
  for (const mark of node.note.marks) {
    if (mark.kind !== 'date') continue
    if (mark.date === isoDate || (mark.endDate && mark.date <= isoDate && isoDate <= mark.endDate)) {
      return { date: mark.date, endDate: mark.endDate, source: 'note' }
    }
  }
  return null
}

/**
 * Find all placements anywhere in the workspace (outside `dayPlacementId`'s subtree)
 * that carry a date mark matching `isoDate`, grouped by their parent breadcrumb.
 */
export function findCalendarFoundDates(
  workspace: Workspace,
  nodes: ReadonlyMap<NodeId, Node>,
  isoDate: string,
  options: {
    calendarRootId: PlacementId | null
    dayPlacementId: PlacementId | null
    showCompleted?: boolean
  },
): CalendarFoundDateGroup[] {
  if (!isValidIsoDate(isoDate)) return []
  const idx = index(workspace)
  const excludedIds = new Set<PlacementId>()
  if (options.dayPlacementId) {
    excludedIds.add(options.dayPlacementId)
    for (const desc of collectSubtreePlacements(workspace, options.dayPlacementId)) {
      excludedIds.add(desc.id)
    }
  }

  const calendarDayIds = new Set<PlacementId>()
  if (options.calendarRootId) {
    for (const placement of collectCalendarDays(workspace, nodes, options.calendarRootId).values()) {
      calendarDayIds.add(placement.id)
    }
  }

  const groupsMap = new Map<PlacementId, CalendarFoundDateGroup>()

  // Depth-first walk for deterministic outline ordering
  const walk = (parentId: PlacementId) => {
    for (const placement of children(workspace, parentId)) {
      if (excludedIds.has(placement.id)) continue
      const node = placement.nodeId ? nodes.get(placement.nodeId) : undefined
      if (node && !calendarDayIds.has(placement.id)) {
        const showCompleted = options.showCompleted !== false
        if (showCompleted || !node.completedAt) {
          const match = findMatchingDateMark(node, isoDate)
          if (match) {
            const pId = placement.parentPlacementId ?? workspace.rootPlacementId
            let group = groupsMap.get(pId)
            if (!group) {
              const trailIds = pId === workspace.rootPlacementId ? [] : path(workspace, pId)
              const breadcrumb = trailIds.length === 0
                ? [{ placementId: workspace.rootPlacementId, label: 'Home' }]
                : trailIds.map(id => {
                    const p = idx.placements.get(id)
                    const n = p?.nodeId ? nodes.get(p.nodeId) : undefined
                    return { placementId: id, label: n?.text.text.trim() || 'Untitled' }
                  })
              group = { parentPlacementId: pId, breadcrumb, items: [] }
              groupsMap.set(pId, group)
            }
            group.items.push({
              placementId: placement.id,
              nodeId: node.id,
              node,
              parentPlacementId: pId,
              breadcrumb: group.breadcrumb,
              date: match.date,
              endDate: match.endDate,
              source: match.source,
            })
          }
        }
      }
      walk(placement.id)
    }
  }

  walk(workspace.rootPlacementId)
  return [...groupsMap.values()]
}

/**
 * Workflowy Dots on the Calendar rule:
 * A date gets a dot when its day node exists under Calendar AND either:
 * 1. That day node has at least one child bullet, OR
 * 2. That day node has been opened while containing a Found Date (`openedWithFoundDates`).
 */
export function computeCalendarDotDates(
  workspace: Workspace,
  nodes: ReadonlyMap<NodeId, Node>,
  calendarRootId: PlacementId | null,
  openedWithFoundDates: ReadonlySet<string> = new Set(),
): Set<string> {
  const dots = new Set<string>()
  if (!calendarRootId) return dots
  const days = collectCalendarDays(workspace, nodes, calendarRootId)
  for (const [iso, placement] of days.entries()) {
    if (children(workspace, placement.id).length > 0 || openedWithFoundDates.has(iso)) {
      dots.add(iso)
    }
  }
  return dots
}

/** Build a scrollable horizontal day strip around `centerIso` (or covering an entire month). */
export function buildCalendarDayStrip(
  centerIso: string,
  dotDates: ReadonlySet<string>,
  options: {
    now?: Date
    mode?: 'around' | 'month'
    daysBefore?: number
    daysAfter?: number
  } = {},
): CalendarDayStripItem[] {
  const now = options.now ?? new Date()
  const todayIso = formatIsoDate(now)
  const center = parseIsoDate(centerIso) ?? now
  const items: CalendarDayStripItem[] = []

  let startDate: Date
  let count: number
  if (options.mode === 'month') {
    startDate = new Date(center.getFullYear(), center.getMonth(), 1)
    count = new Date(center.getFullYear(), center.getMonth() + 1, 0).getDate()
  } else {
    const before = options.daysBefore ?? 7
    const after = options.daysAfter ?? 14
    startDate = addDays(center, -before)
    count = before + after + 1
  }

  let prevMonth = -1
  for (let i = 0; i < count; i++) {
    const d = addDays(startDate, i)
    const iso = formatIsoDate(d)
    const m = d.getMonth()
    const monthLabel = m !== prevMonth ? SHORT_MONTHS[m].toUpperCase() : null
    prevMonth = m
    items.push({
      iso,
      dayNum: d.getDate(),
      weekdayShort: SHORT_WEEKDAYS_2[d.getDay()],
      monthLabel,
      isToday: iso === todayIso,
      isActive: options.mode === 'month' ? false : iso === centerIso,
      hasDot: dotDates.has(iso),
    })
  }
  return items
}

/** Build the 12-month strip for Year calendar view. */
export function buildCalendarMonthStrip(
  year: number,
  activeMonth: number | null,
  dotDates: ReadonlySet<string>,
  now: Date = new Date(),
): CalendarMonthStripItem[] {
  const currentYear = now.getFullYear()
  const currentMonth = now.getMonth()
  const items: CalendarMonthStripItem[] = []
  for (let month = 0; month < 12; month++) {
    const prefix = `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-`
    let hasDot = false
    for (const iso of dotDates) {
      if (iso.startsWith(prefix)) {
        hasDot = true
        break
      }
    }
    items.push({
      year,
      month,
      label: SHORT_MONTHS[month],
      firstIso: `${prefix}01`,
      isCurrentMonth: year === currentYear && month === currentMonth,
      isActive: activeMonth === month,
      hasDot,
    })
  }
  return items
}
