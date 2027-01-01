import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCalendarDayStrip,
  buildCalendarMigrationPlan,
  buildCalendarMonthStrip,
  buildEnsureCalendarDayPlan,
  CALENDAR_ROOT_TITLE,
  computeCalendarDotDates,
  findCalendarFoundDates,
  findCalendarRoot,
  getCalendarContext,
  getDayNodeDate,
  getFriendlyDayPrefix,
  makeDayRichText,
  parseCalendarLevels,
  resolveCalendarQuickDate,
  serializeCalendarLevels,
} from '../src/calendar.ts'

function applyTestCommands(ws, commands) {
  const nodes = [...ws.nodes]
  const placements = [...ws.placements]
  const edges = [...ws.edges]

  for (const cmd of commands) {
    if (cmd.op === 'createPlacement') {
      const nodeId = cmd.newNodeId
      const placementId = cmd.newPlacementId
      nodes.push({
        id: nodeId,
        text: cmd.text ?? { text: '', marks: [] },
        note: { text: '', marks: [] },
        completedAt: null,
        layoutMode: 'list',
      })
      placements.push({
        id: placementId,
        parentPlacementId: cmd.parentPlacementId,
        nodeId,
        childEdgeId: null,
        kind: 'edge',
        rank: cmd.rank,
        collapsed: Boolean(cmd.collapsed),
      })
    } else if (cmd.op === 'movePlacement') {
      const target = placements.find(p => p.id === cmd.placementId)
      assert.ok(target, `movePlacement target ${cmd.placementId} missing`)
      target.parentPlacementId = cmd.parentPlacementId
      target.rank = cmd.rank
    } else if (cmd.op === 'deletePlacement') {
      const idx = placements.findIndex(p => p.id === cmd.placementId)
      if (idx >= 0) placements.splice(idx, 1)
    }
  }
  return { ...ws, nodes, placements, edges }
}

function makeWorkspace() {
  return {
    version: 2,
    rootPlacementId: 'home',
    nodes: [],
    placements: [
      {
        id: 'home',
        parentPlacementId: null,
        nodeId: null,
        childEdgeId: null,
        kind: 'root',
        rank: 'a',
        collapsed: false,
      },
    ],
    edges: [],
  }
}

function nodeMap(ws) {
  return new Map(ws.nodes.map(n => [n.id, n]))
}

test('calendar levels parse, serialize, and compute friendly day prefixes and quick dates', () => {
  assert.deepEqual(parseCalendarLevels(undefined), { year: true, month: true, week: false })
  assert.deepEqual(parseCalendarLevels('year,month,week'), { year: true, month: true, week: true })
  assert.deepEqual(parseCalendarLevels('flat'), { year: false, month: false, week: false })
  assert.equal(serializeCalendarLevels({ year: true, month: true, week: false }), 'year,month')
  assert.equal(serializeCalendarLevels({ year: false, month: false, week: false }), 'flat')

  // Anchor: Friday, 2027-01-01
  const now = new Date(2027, 0, 1)
  assert.equal(getFriendlyDayPrefix('2027-01-01', now), 'Today,')
  assert.equal(getFriendlyDayPrefix('2027-01-02', now), 'Tomorrow,')
  assert.equal(getFriendlyDayPrefix('2026-12-31', now), 'Yesterday,')
  assert.equal(getFriendlyDayPrefix('2027-01-10', now), null)

  assert.equal(resolveCalendarQuickDate('today', now, 'sunday'), '2027-01-01')
  assert.equal(resolveCalendarQuickDate('tomorrow', now, 'sunday'), '2027-01-02')
  // Next week start on Sunday (2027-01-03) vs Monday (2027-01-04)
  assert.equal(resolveCalendarQuickDate('next-week', now, 'sunday'), '2027-01-03')
  assert.equal(resolveCalendarQuickDate('next-week', now, 'monday'), '2027-01-04')
})

test('buildEnsureCalendarDayPlan creates Year -> Month -> Day chronologically and reuses existing days idempotently', () => {
  let seq = 1
  const makeId = () => `id_${String(seq++).padStart(4, '0')}`
  let ws = makeWorkspace()

  // First day: 2027-01-15 creates Calendar -> 2027 -> Jan -> 2027-01-15
  const plan1 = buildEnsureCalendarDayPlan(ws, nodeMap(ws), '2027-01-15', { makeId })
  assert.equal(plan1.created, true)
  assert.equal(plan1.createdCalendarRoot, true)
  assert.equal(plan1.commands.length, 4)
  assert.equal(plan1.commands[0].text.text, CALENDAR_ROOT_TITLE)
  assert.equal(plan1.commands[1].text.text, '2027')
  assert.equal(plan1.commands[2].text.text, 'Jan')
  assert.equal(plan1.commands[3].text.text, '2027-01-15')
  assert.deepEqual(plan1.commands[3].text.marks, [{ kind: 'date', start: 0, end: 10, date: '2027-01-15' }])

  ws = applyTestCommands(ws, plan1.commands)

  // Re-ensuring the same day is a no-op returning the exact same placement
  const planRepeat = buildEnsureCalendarDayPlan(ws, nodeMap(ws), '2027-01-15', { makeId })
  assert.equal(planRepeat.created, false)
  assert.equal(planRepeat.commands.length, 0)
  assert.equal(planRepeat.dayPlacementId, plan1.dayPlacementId)

  // Earlier day in the same month (2027-01-05) only creates the day node and ranks BEFORE 2027-01-15
  const plan2 = buildEnsureCalendarDayPlan(ws, nodeMap(ws), '2027-01-05', { makeId })
  assert.equal(plan2.created, true)
  assert.equal(plan2.commands.length, 1)
  ws = applyTestCommands(ws, plan2.commands)

  const janPlacement = ws.placements.find(p => p.nodeId && nodeMap(ws).get(p.nodeId)?.text.text === 'Jan')
  const janChildren = ws.placements
    .filter(p => p.parentPlacementId === janPlacement.id)
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
  assert.deepEqual(
    janChildren.map(p => nodeMap(ws).get(p.nodeId).text.text),
    ['2027-01-05', '2027-01-15'],
  )

  // Context detection recognizes root, year, month, and day nodes
  const calRoot = findCalendarRoot(ws, nodeMap(ws))
  assert.ok(calRoot)
  assert.equal(getCalendarContext(ws, nodeMap(ws), calRoot.id, calRoot.id)?.kind, 'root')
  const yearP = ws.placements.find(p => p.nodeId && nodeMap(ws).get(p.nodeId)?.text.text === '2027')
  assert.deepEqual(getCalendarContext(ws, nodeMap(ws), yearP.id, calRoot.id), {
    kind: 'year',
    calendarRootId: calRoot.id,
    year: 2027,
  })
  assert.deepEqual(getCalendarContext(ws, nodeMap(ws), janPlacement.id, calRoot.id), {
    kind: 'month',
    calendarRootId: calRoot.id,
    year: 2027,
    month: 0,
  })
  const dayCtx = getCalendarContext(ws, nodeMap(ws), plan2.dayPlacementId, calRoot.id, new Date(2027, 0, 5))
  assert.equal(dayCtx?.kind, 'day')
  assert.equal(dayCtx?.date, '2027-01-05')
  assert.equal(dayCtx?.friendlyPrefix, 'Today,')
})

test('findCalendarFoundDates surfaces external single/range/note dates and excludes current day subtree', () => {
  let seq = 1
  const makeId = () => `fd_${String(seq++).padStart(4, '0')}`
  let ws = makeWorkspace()

  const dayPlan = buildEnsureCalendarDayPlan(ws, nodeMap(ws), '2027-01-10', { makeId })
  ws = applyTestCommands(ws, dayPlan.commands)

  // Add a child inside the day node itself (must NOT show up in Found Dates for that same day)
  ws = applyTestCommands(ws, [
    {
      op: 'createPlacement',
      parentPlacementId: dayPlan.dayPlacementId,
      rank: 'a',
      text: { text: 'Already here 2027-01-10', marks: [{ kind: 'date', start: 13, end: 23, date: '2027-01-10' }] },
      newNodeId: 'n_inside',
      newPlacementId: 'p_inside',
    },
    // Add an Inbox folder with a single-date bullet and a range bullet covering 2027-01-10
    {
      op: 'createPlacement',
      parentPlacementId: 'home',
      rank: 'z',
      text: { text: 'Inbox', marks: [] },
      newNodeId: 'n_inbox',
      newPlacementId: 'p_inbox',
    },
    {
      op: 'createPlacement',
      parentPlacementId: 'p_inbox',
      rank: 'a',
      text: { text: 'Ship v0.0.4 2027-01-10', marks: [{ kind: 'date', start: 12, end: 22, date: '2027-01-10' }] },
      newNodeId: 'n_ship',
      newPlacementId: 'p_ship',
    },
    {
      op: 'createPlacement',
      parentPlacementId: 'p_inbox',
      rank: 'b',
      text: { text: 'Sprint 2027-01-08 - 2027-01-12', marks: [{ kind: 'date', start: 7, end: 30, date: '2027-01-08', endDate: '2027-01-12' }] },
      newNodeId: 'n_sprint',
      newPlacementId: 'p_sprint',
    },
  ])

  const groups = findCalendarFoundDates(ws, nodeMap(ws), '2027-01-10', {
    calendarRootId: dayPlan.calendarRootId,
    dayPlacementId: dayPlan.dayPlacementId,
  })
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0].breadcrumb.map(b => b.label), ['Inbox'])
  assert.deepEqual(groups[0].items.map(i => i.placementId), ['p_ship', 'p_sprint'])
})

test('computeCalendarDotDates marks days with child bullets or opened-with-Found-Dates only', () => {
  let seq = 1
  const makeId = () => `dot_${String(seq++).padStart(4, '0')}`
  let ws = makeWorkspace()

  const p1 = buildEnsureCalendarDayPlan(ws, nodeMap(ws), '2027-01-01', { makeId })
  ws = applyTestCommands(ws, p1.commands)
  const p2 = buildEnsureCalendarDayPlan(ws, nodeMap(ws), '2027-01-02', { makeId })
  ws = applyTestCommands(ws, p2.commands)
  const p3 = buildEnsureCalendarDayPlan(ws, nodeMap(ws), '2027-01-03', { makeId })
  ws = applyTestCommands(ws, p3.commands)

  // Only Jan 1 has a child bullet; Jan 2 is empty; Jan 3 is opened-with-found-date
  ws = applyTestCommands(ws, [
    {
      op: 'createPlacement',
      parentPlacementId: p1.dayPlacementId,
      rank: 'a',
      text: { text: 'Daily standup', marks: [] },
      newNodeId: 'n_task1',
      newPlacementId: 'p_task1',
    },
  ])

  const dots = computeCalendarDotDates(ws, nodeMap(ws), p1.calendarRootId, new Set(['2027-01-03']))
  assert.equal(dots.has('2027-01-01'), true)
  assert.equal(dots.has('2027-01-02'), false)
  assert.equal(dots.has('2027-01-03'), true)

  const strip = buildCalendarDayStrip('2027-01-02', dots, { now: new Date(2027, 0, 1), daysBefore: 1, daysAfter: 2 })
  assert.equal(strip.length, 4)
  assert.equal(strip[0].iso, '2027-01-01')
  assert.equal(strip[0].hasDot, true)
  assert.equal(strip[0].isToday, true)
  assert.equal(strip[1].iso, '2027-01-02')
  assert.equal(strip[1].isActive, true)
  assert.equal(strip[1].hasDot, false)

  const monthStrip = buildCalendarMonthStrip(2027, 0, dots, new Date(2027, 0, 1))
  assert.equal(monthStrip.length, 12)
  assert.equal(monthStrip[0].hasDot, true)
  assert.equal(monthStrip[1].hasDot, false)
})

test('buildCalendarMigrationPlan reorganizes levels and migrates loose dated bullets under Calendar', () => {
  let seq = 1
  const makeId = () => `mig_${String(seq++).padStart(4, '0')}`
  let ws = makeWorkspace()

  // Start with Year -> Month layout containing 2027-01-10
  const p1 = buildEnsureCalendarDayPlan(ws, nodeMap(ws), '2027-01-10', { makeId })
  ws = applyTestCommands(ws, p1.commands)

  // Drop a loose dated bullet directly under Calendar root (Workflowy migration workflow)
  ws = applyTestCommands(ws, [
    {
      op: 'createPlacement',
      parentPlacementId: p1.calendarRootId,
      rank: 'z',
      text: { text: 'Legacy task 2027-01-12', marks: [{ kind: 'date', start: 12, end: 22, date: '2027-01-12' }] },
      newNodeId: 'n_legacy',
      newPlacementId: 'p_legacy',
    },
  ])

  // Switch layout to Year-only (disable Month) and run migration
  const mig = buildCalendarMigrationPlan(ws, nodeMap(ws), { year: true, month: false, week: false }, { makeId })
  assert.ok(mig.commands.length > 0)
  ws = applyTestCommands(ws, mig.commands)

  // Old 'Jan' container should be deleted; both 2027-01-10 and 2027-01-12 should sit directly under '2027'
  const yearP = ws.placements.find(p => p.nodeId && nodeMap(ws).get(p.nodeId)?.text.text === '2027')
  assert.ok(yearP)
  const janStillExists = ws.placements.some(p => p.nodeId && nodeMap(ws).get(p.nodeId)?.text.text === 'Jan')
  assert.equal(janStillExists, false)

  const yearChildren = ws.placements.filter(p => p.parentPlacementId === yearP.id)
  const dayDates = yearChildren.map(p => getDayNodeDate(nodeMap(ws).get(p.nodeId))).sort()
  assert.deepEqual(dayDates, ['2027-01-10', '2027-01-12'])

  // The legacy dated bullet should now be a child of the 2027-01-12 day node
  const day12 = yearChildren.find(p => getDayNodeDate(nodeMap(ws).get(p.nodeId)) === '2027-01-12')
  assert.ok(day12)
  const movedLegacy = ws.placements.find(p => p.id === 'p_legacy')
  assert.equal(movedLegacy.parentPlacementId, day12.id)
  assert.deepEqual(makeDayRichText('2027-01-12').marks, [{ kind: 'date', start: 0, end: 10, date: '2027-01-12' }])
})
