import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { listBacklinksForTarget } from '../../core/backlinks.ts'
import { CoreError, ROOT_PLACEMENT_ID, nowIso } from '../../core/driver.ts'
import {
  LAYOUT_MODES,
  SORT_MODES,
  executeCommand,
  getWorkspaceSnapshot,
  resetWorkspace,
  seedTree,
  validateGraph,
} from '../../core/graph.ts'
import {
  DELTA_FORMAT,
  applyRedo,
  applyUndo,
  getHistoryStatus,
} from '../../core/history.ts'
import { REQUIRED_TABLES, migrate } from '../../core/migration.ts'
import {
  deleteAttachment,
  getTagColors,
  listAttachments,
  setTagColor,
  uploadAttachment,
} from '../../core/workspaceMeta.ts'
import { FsBlobStore, openDatabase } from '../../server/sqliteDriver.ts'

async function withTempDb(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'onelist-core-gh-'))
  const dbPath = path.join(dir, 'test.sqlite3')
  const blobDir = path.join(dir, 'attachments')
  const db = openDatabase(dbPath)
  const blobStore = new FsBlobStore(blobDir)
  try {
    await migrate(db)
    return await fn({ db, dbPath, dir, blobDir, blobStore })
  } finally {
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

function applyClientDelta(workspace, delta) {
  const applyList = (items, upsert, del) => {
    const deleteSet = new Set(del)
    const upsertMap = new Map(upsert.map(item => [item.id, item]))
    const out = []
    for (const item of items) {
      if (deleteSet.has(item.id)) continue
      if (upsertMap.has(item.id)) {
        out.push(upsertMap.get(item.id))
        upsertMap.delete(item.id)
      } else {
        out.push(item)
      }
    }
    for (const item of upsertMap.values()) {
      out.push(item)
    }
    return out
  }

  return {
    version: workspace.version,
    rootPlacementId: workspace.rootPlacementId,
    nodes: applyList(workspace.nodes, delta.nodes.upsert, delta.nodes.delete),
    placements: applyList(workspace.placements, delta.placements.upsert, delta.placements.delete),
    edges: applyList(workspace.edges, delta.edges.upsert, delta.edges.delete),
  }
}

function normalizeWorkspace(ws) {
  return {
    version: ws.version,
    rootPlacementId: ws.rootPlacementId,
    nodes: [...ws.nodes].sort((a, b) => a.id.localeCompare(b.id)),
    placements: [...ws.placements].sort((a, b) => {
      const pa = a.parentPlacementId ?? ''
      const pb = b.parentPlacementId ?? ''
      if (pa !== pb) return pa.localeCompare(pb)
      if (a.rank !== b.rank) return a.rank.localeCompare(b.rank)
      return a.id.localeCompare(b.id)
    }),
    edges: [...ws.edges].sort((a, b) => {
      if (a.parentNodeId !== b.parentNodeId) return a.parentNodeId.localeCompare(b.parentNodeId)
      if (a.rank !== b.rank) return a.rank.localeCompare(b.rank)
      return a.id.localeCompare(b.id)
    }),
  }
}

function nodeById(ws, id) {
  return ws.nodes.find(n => n.id === id)
}

function childrenOf(ws, parentPlacementId) {
  return ws.placements
    .filter(p => p.parentPlacementId === parentPlacementId)
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id.localeCompare(b.id)))
}

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
])

describe('migrations & schema parity', () => {
  it('creates all 14 required tables, expression indexes, and valid root workspace', async () => {
    await withTempDb(async ({ db }) => {
      const tableRows = await db.all("SELECT name FROM sqlite_master WHERE type = 'table'")
      const tables = new Set(tableRows.map(r => r.name))
      for (const req of REQUIRED_TABLES) {
        assert.ok(tables.has(req), `Missing table ${req}`)
      }

      const idxRows = await db.all("SELECT name FROM sqlite_master WHERE type = 'index'")
      const indexes = new Set(idxRows.map(r => r.name))
      assert.ok(indexes.has('nodes_title_lower_idx'))
      assert.ok(indexes.has('shortcuts_code_lower_idx'))
      assert.ok(indexes.has('child_edges_parent_rank_idx'))
      assert.ok(indexes.has('placements_parent_rank_idx'))

      const version = await db.get('SELECT version FROM schema_versions ORDER BY version DESC LIMIT 1')
      assert.equal(Number(version?.version), 2)

      const ws = await getWorkspaceSnapshot(db)
      assert.equal(ws.version, 2)
      assert.equal(ws.rootPlacementId, ROOT_PLACEMENT_ID)
      assert.equal(ws.nodes.length, 0)
      assert.equal(ws.placements.length, 1)
      assert.equal(ws.placements[0].kind, 'root')
      await validateGraph(db)
    })
  })

  it('upgrades a legacy M1 database into v2 graph schema and passes validateGraph', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'onelist-legacy-'))
    const dbPath = path.join(dir, 'legacy.sqlite3')
    const db = openDatabase(dbPath)
    try {
      await db.exec(`
        CREATE TABLE nodes (
          id TEXT PRIMARY KEY,
          text TEXT NOT NULL,
          data TEXT NULL
        );
        CREATE TABLE placements (
          id TEXT PRIMARY KEY,
          parent_node_id TEXT NULL,
          node_id TEXT NOT NULL,
          rank TEXT NOT NULL,
          is_collapsed INTEGER NOT NULL DEFAULT 0
        );
      `)
      await db.run(
        'INSERT INTO nodes(id, text, data) VALUES (?, ?, ?)',
        ['n1', 'Parent Node', JSON.stringify({ note: 'Legacy note', layoutMode: 'board' })],
      )
      await db.run(
        'INSERT INTO nodes(id, text, data) VALUES (?, ?, ?)',
        ['n2', 'Child Node [[Parent Node]]', JSON.stringify({ completedAt: '2026-01-01T00:00:00Z' })],
      )
      await db.run(
        'INSERT INTO placements(id, parent_node_id, node_id, rank, is_collapsed) VALUES (?, ?, ?, ?, ?)',
        ['p1', null, 'n1', 'a', 1],
      )
      await db.run(
        'INSERT INTO placements(id, parent_node_id, node_id, rank, is_collapsed) VALUES (?, ?, ?, ?, ?)',
        ['p2', 'n1', 'n2', 'a', 0],
      )

      await migrate(db)
      await validateGraph(db)

      const ws = await getWorkspaceSnapshot(db)
      assert.equal(ws.nodes.length, 2)
      assert.equal(ws.edges.length, 1)
      const parent = nodeById(ws, 'n1')
      const child = nodeById(ws, 'n2')
      assert.equal(parent.text.text, 'Parent Node')
      assert.equal(parent.note.text, 'Legacy note')
      assert.equal(parent.layoutMode, 'board')
      assert.equal(child.completedAt, '2026-01-01T00:00:00Z')

      const p1 = ws.placements.find(p => p.nodeId === 'n1')
      assert.equal(p1.parentPlacementId, ROOT_PLACEMENT_ID)
      assert.equal(p1.collapsed, true)
      const backlinks = await listBacklinksForTarget(db, 'n1')
      assert.equal(backlinks.length, 1)
      assert.equal(backlinks[0].source_node_id, 'n2')
    } finally {
      await db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('upgrades a v2 DB missing column_width / starred_items.rank and old layout CHECK constraint', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'onelist-upgrade-'))
    const dbPath = path.join(dir, 'oldv2.sqlite3')
    const db = openDatabase(dbPath)
    try {
      const ts = nowIso()
      await db.exec(`
        CREATE TABLE nodes (
          id TEXT PRIMARY KEY,
          text_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
          note_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
          completed_at TEXT NULL,
          layout_mode TEXT NOT NULL DEFAULT 'list' CHECK (layout_mode IN ('list', 'board')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE starred_items (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK (kind IN ('page', 'search')),
          placement_id TEXT NULL,
          query TEXT NOT NULL DEFAULT '',
          label TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
      `)
      await db.run(
        'INSERT INTO nodes(id, text_json, note_json, layout_mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        ['n1', '{"text":"Old","marks":[]}', '{"text":"","marks":[]}', 'list', ts, ts],
      )
      await db.run(
        'INSERT INTO starred_items(id, kind, placement_id, query, label, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        ['s1', 'search', null, '#work', 'Work', ts],
      )

      await migrate(db)

      // Layout CHECK was removed so newer layout modes like 'todo' and 'h1' can be stored
      await db.run("UPDATE nodes SET layout_mode = 'todo', column_width = 320 WHERE id = 'n1'")
      const nodeRow = await db.get("SELECT layout_mode, column_width FROM nodes WHERE id = 'n1'")
      assert.equal(nodeRow.layout_mode, 'todo')
      assert.equal(nodeRow.column_width, 320)

      const starRow = await db.get("SELECT rank FROM starred_items WHERE id = 's1'")
      assert.equal(Number(starRow.rank), 0)
    } finally {
      await db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('validateGraph catches corrupted graphs (unmaterialized edge & logical cycle)', async () => {
    await withTempDb(async ({ db }) => {
      const ts = nowIso()
      await db.run(
        'INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?)',
        ['n-a', '{"text":"A","marks":[]}', '{"text":"","marks":[]}', 'list', ts, ts],
      )
      await db.run(
        'INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?)',
        ['n-b', '{"text":"B","marks":[]}', '{"text":"","marks":[]}', 'list', ts, ts],
      )
      await db.run(
        'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        ['e-ab', 'n-a', 'n-b', 'a', ts, ts],
      )
      await assert.rejects(() => validateGraph(db), /not materialized/)

      // Add reverse edge to create a logical cycle
      await db.run(
        'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        ['e-ba', 'n-b', 'n-a', 'a', ts, ts],
      )
      await assert.rejects(() => validateGraph(db), /cycle/)
    })
  })
})

describe('all graph commands & delta undo/redo parity', () => {
  it('executes every command in delta mode with exact snapshot & undo/redo parity', async () => {
    await withTempDb(async ({ db, blobStore }) => {
      const seeded = await seedTree(db, [
        {
          key: 'a',
          text: 'Alpha #old',
          children: [{ key: 'a1', text: 'Child A1' }],
        },
        { key: 'b', text: 'Beta' },
        { key: 'c', text: 'Gamma' },
        {
          key: 'tpl',
          text: 'Daily Standup {{today}} #template',
          children: [{ key: 'tpl1', text: 'Notes for {{user_name}} at {{now}}' }],
        },
        {
          key: 'sortParent',
          text: 'Sort Container',
          children: [
            { key: 's1', text: 'Charlie' },
            { key: 's2', text: 'Alpha' },
            { key: 's3', text: 'Bravo' },
          ],
        },
      ])
      const pids = seeded.placementIds
      const nids = seeded.nodeIds

      await setTagColor(db, '#old', 'blue')
      // Add an attachment on Alpha so detachMirror/duplicatePlacement clone blobs too
      await uploadAttachment(
        db,
        blobStore,
        nids.a,
        { filename: 'dot.png', mimeType: 'image/png', data: PNG_1X1 },
      )

      let localWs = await getWorkspaceSnapshot(db)
      const snapshots = [normalizeWorkspace(localWs)]

      async function run(cmd, extraOpts = {}) {
        const res = await executeCommand(db, cmd, {
          returnDelta: true,
          blobStore,
          settings: { userName: 'Alice' },
          ...extraOpts,
        })
        assert.ok(res.delta && !res.snapshot, `Expected delta response for ${cmd.op}`)
        localWs = applyClientDelta(localWs, res.delta)
        const serverWs = await getWorkspaceSnapshot(db)
        assert.deepEqual(normalizeWorkspace(localWs), normalizeWorkspace(serverWs))
        await validateGraph(db)
        snapshots.push(normalizeWorkspace(serverWs))
        return res
      }

      // 1. editText (with backlink + rich marks)
      await run({
        op: 'editText',
        nodeId: nids.a,
        placementId: pids.a,
        text: {
          text: 'Alpha #old links [[Beta]]',
          marks: [{ kind: 'bold', start: 0, end: 5 }],
        },
      })
      assert.equal((await listBacklinksForTarget(db, nids.b)).length, 1)

      // 2. editNote (with backlink in note)
      await run({
        op: 'editNote',
        nodeId: nids.a,
        placementId: pids.a,
        note: { text: 'Note mentions [[Gamma]] and #old', marks: [{ kind: 'italic', start: 0, end: 4 }] },
      })
      assert.equal((await listBacklinksForTarget(db, nids.c)).length, 1)

      // 3. toggleCompleted
      await run({ op: 'toggleCompleted', nodeId: nids.b })
      assert.ok(nodeById(localWs, nids.b).completedAt !== null)

      // 4. setLayoutMode (board) & verify all 11 modes accepted
      await run({ op: 'setLayoutMode', nodeId: nids.a, layoutMode: 'board' })
      assert.equal(nodeById(localWs, nids.a).layoutMode, 'board')
      assert.equal(LAYOUT_MODES.size, 11)
      await assert.rejects(
        () => executeCommand(db, { op: 'setLayoutMode', nodeId: nids.a, layoutMode: 'invalid_mode' }),
        err => err instanceof CoreError && err.status === 400,
      )

      // 5. setColumnWidth (valid + out-of-range error)
      await run({ op: 'setColumnWidth', nodeId: nids.a, columnWidth: 360 })
      assert.equal(nodeById(localWs, nids.a).columnWidth, 360)
      await assert.rejects(
        () => executeCommand(db, { op: 'setColumnWidth', nodeId: nids.a, columnWidth: 5 }),
        err => err instanceof CoreError && err.status === 400,
      )

      // 6. setCollapsed
      await run({ op: 'setCollapsed', placementId: pids.a, value: true })
      assert.equal(localWs.placements.find(p => p.id === pids.a).collapsed, true)

      // 7. createPlacement
      const created = await run({
        op: 'createPlacement',
        parentPlacementId: pids.b,
        rank: 'm',
        text: { text: 'Hello World', marks: [{ kind: 'bold', start: 0, end: 11 }] },
        layoutMode: 'todo',
      })
      const createdPid = created.cursor.placementId
      assert.ok(createdPid)

      // 8. splitPlacement
      const split = await run({
        op: 'splitPlacement',
        placementId: createdPid,
        offset: 6,
        parentPlacementId: pids.b,
        rank: 'n',
      })
      const splitPid = split.cursor.placementId
      const leftNode = nodeById(localWs, localWs.placements.find(p => p.id === createdPid).nodeId)
      const rightNode = nodeById(localWs, localWs.placements.find(p => p.id === splitPid).nodeId)
      assert.equal(leftNode.text.text, 'Hello ')
      assert.equal(rightNode.text.text, 'World')

      // 9. mergePlacement (merge right back into left)
      const merged = await run({
        op: 'mergePlacement',
        placementId: splitPid,
        targetPlacementId: createdPid,
      })
      assert.equal(merged.cursor.placementId, createdPid)
      assert.equal(merged.cursor.start, 6)
      assert.equal(nodeById(localWs, leftNode.id).text.text, 'Hello World')

      // 10. createMirror of Alpha under Gamma + cycle rejection
      await run({
        op: 'createMirror',
        nodeId: nids.a,
        parentPlacementId: pids.c,
        rank: 'm',
      })
      const mirrorPid = localWs.placements.find(
        p => p.nodeId === nids.a && p.parentPlacementId === pids.c,
      ).id
      await assert.rejects(
        () => executeCommand(db, { op: 'createMirror', nodeId: nids.a, parentPlacementId: pids.a1, rank: 'a' }),
        err => err instanceof CoreError && err.status === 400,
      )

      // 11. movePlacement (move createdPid under Alpha -> materializes under mirror too)
      await run({
        op: 'movePlacement',
        placementId: createdPid,
        parentPlacementId: pids.a,
        rank: 'z',
      })
      assert.equal(
        localWs.placements.filter(p => p.nodeId === leftNode.id).length,
        2,
        'Child moved under mirrored parent should materialize under both placements',
      )

      // 12. detachMirror (clones node + children + attachments)
      await run({ op: 'detachMirror', placementId: mirrorPid })
      const detachedNodeId = localWs.placements.find(p => p.id === mirrorPid).nodeId
      assert.notEqual(detachedNodeId, nids.a)
      const allAtts = await listAttachments(db)
      assert.ok(allAtts.some(a => a.nodeId === detachedNodeId), 'Detached mirror should clone attachments')

      // 13. duplicatePlacement
      const dupRes = await run({ op: 'duplicatePlacement', placementId: pids.c })
      const dupPid = dupRes.cursor.placementId
      assert.ok(dupPid && dupPid !== pids.c)

      // 14. instantiateTemplate (#template stripped, variables expanded, date mark added)
      const tplRes = await run({
        op: 'instantiateTemplate',
        templateNodeId: nids.tpl,
        parentPlacementId: ROOT_PLACEMENT_ID,
        rank: 'z',
        localDate: '2026-12-30',
        localTime: '09:45',
      })
      const tplPid = tplRes.cursor.placementId
      const tplInstanceNode = nodeById(localWs, localWs.placements.find(p => p.id === tplPid).nodeId)
      assert.ok(!tplInstanceNode.text.text.includes('#template'))
      assert.ok(tplInstanceNode.text.text.includes('2026-12-30'))
      assert.ok(tplInstanceNode.text.marks.some(m => m.kind === 'date' && m.date === '2026-12-30'))
      const tplChildPlacement = childrenOf(localWs, tplPid)[0]
      const tplChildNode = nodeById(localWs, tplChildPlacement.nodeId)
      assert.ok(tplChildNode.text.text.includes('Alice'))
      assert.ok(tplChildNode.text.text.includes('09:45'))

      // 15. sortChildren (all 6 modes)
      await run({ op: 'toggleCompleted', nodeId: nids.s2 }) // Alpha is completed
      for (const mode of SORT_MODES) {
        await run({ op: 'sortChildren', parentPlacementId: pids.sortParent, sortBy: mode })
        const orderedTexts = childrenOf(localWs, pids.sortParent).map(
          p => nodeById(localWs, p.nodeId).text.text,
        )
        if (mode === 'alpha_asc') assert.deepEqual(orderedTexts, ['Alpha', 'Bravo', 'Charlie'])
        if (mode === 'alpha_desc') assert.deepEqual(orderedTexts, ['Charlie', 'Bravo', 'Alpha'])
        if (mode === 'completed_last') assert.equal(orderedTexts[2], 'Alpha')
        if (mode === 'completed_first') assert.equal(orderedTexts[0], 'Alpha')
      }

      // 16. renameTag (text + note + tag_colors + refreshMeta)
      const renameRes = await run({ op: 'renameTag', fromTag: '#old', toTag: '#new' })
      assert.equal(renameRes.refreshMeta, true)
      assert.ok(nodeById(localWs, nids.a).text.text.includes('#new'))
      assert.ok(!nodeById(localWs, nids.a).text.text.includes('#old'))
      assert.ok(nodeById(localWs, nids.a).note.text.includes('#new'))
      const tagColorsAfter = await getTagColors(db)
      assert.equal(tagColorsAfter['#new'], 'blue')
      assert.equal(tagColorsAfter['#old'], undefined)

      // 17. batch (atomic multi-op command)
      await run({
        op: 'batch',
        commands: [
          { op: 'createPlacement', parentPlacementId: ROOT_PLACEMENT_ID, rank: 'za', text: 'Batch 1' },
          { op: 'createPlacement', parentPlacementId: ROOT_PLACEMENT_ID, rank: 'zb', text: 'Batch 2' },
        ],
      })

      // 18. deletePlacement (location)
      await run({ op: 'deletePlacement', placementId: mirrorPid, mode: 'location' })

      // 19. deletePlacement (allMirrors)
      await run({ op: 'deletePlacement', placementId: pids.b, mode: 'allMirrors' })

      // Verify every single operation row uses delta format
      const opRows = await db.all('SELECT forward_ops_json, inverse_ops_json FROM operations')
      assert.ok(opRows.length >= 20)
      for (const row of opRows) {
        assert.equal(JSON.parse(row.forward_ops_json).format, DELTA_FORMAT)
        assert.equal(JSON.parse(row.inverse_ops_json).format, DELTA_FORMAT)
      }

      // Undo ALL commands step-by-step in delta mode and verify exact parity at every step!
      for (let i = snapshots.length - 2; i >= 0; i -= 1) {
        const undoRes = await applyUndo(db, { returnDelta: true })
        assert.ok(undoRes.delta && !undoRes.snapshot)
        localWs = applyClientDelta(localWs, undoRes.delta)
        const serverWs = await getWorkspaceSnapshot(db)
        assert.deepEqual(normalizeWorkspace(localWs), normalizeWorkspace(serverWs))
        assert.deepEqual(normalizeWorkspace(serverWs), snapshots[i])
        await validateGraph(db)
      }

      // After full undo, tag_colors and backlinks are completely restored
      assert.equal((await getTagColors(db))['#old'], 'blue')
      assert.equal((await getTagColors(db))['#new'], undefined)
      assert.deepEqual(await listBacklinksForTarget(db, nids.b), [])

      // Redo ALL commands step-by-step in delta mode and verify exact parity!
      for (let i = 1; i < snapshots.length; i += 1) {
        const redoRes = await applyRedo(db, { returnDelta: true })
        assert.ok(redoRes.delta && !redoRes.snapshot)
        localWs = applyClientDelta(localWs, redoRes.delta)
        const serverWs = await getWorkspaceSnapshot(db)
        assert.deepEqual(normalizeWorkspace(localWs), normalizeWorkspace(serverWs))
        assert.deepEqual(normalizeWorkspace(serverWs), snapshots[i])
      }
      await validateGraph(db)
    })
  })
})

describe('typing-group coalescing & maxHistory pruning + orphan attachment GC', () => {
  it('coalesces sequential edits with the same typingGroup and undoes as a single step', async () => {
    await withTempDb(async ({ db }) => {
      const seeded = await seedTree(db, [{ key: 'a', text: 'Start' }])
      const nid = seeded.nodeIds.a
      const pid = seeded.placementIds.a

      for (const txt of ['Start 1', 'Start 12', 'Start 123']) {
        await executeCommand(db, {
          op: 'editText',
          nodeId: nid,
          placementId: pid,
          text: { text: txt, marks: [] },
          typingGroup: 'burst-1',
        })
      }

      let status = await getHistoryStatus(db)
      assert.equal(status.totalOperations, 1)
      assert.equal(status.canUndo, true)

      // Different typingGroup creates a second operation
      await executeCommand(db, {
        op: 'editText',
        nodeId: nid,
        placementId: pid,
        text: { text: 'Start 123!', marks: [] },
        typingGroup: 'burst-2',
      })
      status = await getHistoryStatus(db)
      assert.equal(status.totalOperations, 2)

      // First undo reverts burst-2
      await applyUndo(db)
      assert.equal(nodeById(await getWorkspaceSnapshot(db), nid).text.text, 'Start 123')

      // Second undo reverts all of burst-1 back to 'Start'
      await applyUndo(db)
      assert.equal(nodeById(await getWorkspaceSnapshot(db), nid).text.text, 'Start')
    })
  })

  it('prunes history at maxHistory and garbage-collects orphaned attachment blobs', async () => {
    await withTempDb(async ({ db, blobStore }) => {
      const seeded = await seedTree(db, [{ key: 'a', text: 'Node A' }])
      const nid = seeded.nodeIds.a
      const pid = seeded.placementIds.a

      const liveAtt = await uploadAttachment(
        db,
        blobStore,
        nid,
        { filename: 'keep.png', mimeType: 'image/png', data: PNG_1X1 },
      )
      const delAtt = await uploadAttachment(
        db,
        blobStore,
        nid,
        { filename: 'remove.png', mimeType: 'image/png', data: PNG_1X1 },
      )

      // Lookup storage names directly
      const liveRow = await db.get('SELECT storage_name FROM attachments WHERE id = ?', [liveAtt.id])
      const delRow = await db.get('SELECT storage_name FROM attachments WHERE id = ?', [delAtt.id])
      assert.equal(await blobStore.exists(liveRow.storage_name), true)
      assert.equal(await blobStore.exists(delRow.storage_name), true)

      // Delete delAtt -> blob MUST stay on disk while delete op is in undo stack
      await deleteAttachment(db, blobStore, delAtt.id, { maxHistory: 50 })
      assert.equal(await blobStore.exists(delRow.storage_name), true)

      // Undo restores delAtt and blob is still present
      await applyUndo(db)
      assert.equal((await listAttachments(db)).some(a => a.id === delAtt.id), true)
      // Redo deletes delAtt again
      await applyRedo(db)
      assert.equal((await listAttachments(db)).some(a => a.id === delAtt.id), false)

      // Push enough operations with maxHistory=3 to evict both upload & delete ops referencing delRow
      for (let i = 0; i < 5; i += 1) {
        await executeCommand(
          db,
          { op: 'editText', nodeId: nid, placementId: pid, text: { text: `Edit ${i}`, marks: [] } },
          { maxHistory: 3, blobStore },
        )
      }

      const status = await getHistoryStatus(db)
      assert.equal(status.totalOperations, 3)
      // Orphaned blob must be GC'd from disk, while live attachment blob stays intact
      assert.equal(await blobStore.exists(delRow.storage_name), false)
      assert.equal(await blobStore.exists(liveRow.storage_name), true)

      // resetWorkspace also cleans up remaining blobs
      await resetWorkspace(db, blobStore)
      assert.equal(await blobStore.exists(liveRow.storage_name), false)
    })
  })
})

describe('50k-node delta performance benchmark', () => {
  it('keeps editText, split, delete, undo, and 50-edit DB growth O(affected rows) on 50,100 nodes', async () => {
    await withTempDb(async ({ db, dbPath }) => {
      const ts = nowIso()
      // Bulk-seed 100 folders x 500 children = 50,100 nodes inside one transaction
      await db.transaction(async () => {
        for (let i = 0; i < 100; i += 1) {
          const nid = `folder-${i}`
          const pid = `p-folder-${i}`
          const rank = `a${String(i).padStart(6, '0')}`
          await db.run(
            'INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?)',
            [nid, JSON.stringify({ text: `Folder ${i}`, marks: [] }), '{"text":"","marks":[]}', 'list', ts, ts],
          )
          await db.run(
            'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, 1, ?, ?)',
            [pid, ROOT_PLACEMENT_ID, nid, 'mirror', rank, ts, ts],
          )
          for (let j = 0; j < 500; j += 1) {
            const cid = `node-${i}-${j}`
            const eid = `edge-${i}-${j}`
            const cpid = `p-${i}-${j}`
            const crank = `a${String(j).padStart(6, '0')}`
            await db.run(
              'INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?)',
              [cid, JSON.stringify({ text: `Item ${i}-${j} #work`, marks: [] }), '{"text":"","marks":[]}', 'list', ts, ts],
            )
            await db.run(
              'INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
              [eid, nid, cid, crank, ts, ts],
            )
            await db.run(
              'INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)',
              [cpid, pid, cid, eid, 'edge', crank, ts, ts],
            )
          }
        }
      })

      // Checkpoint WAL so baseline dbPath size reflects all 50,100 rows
      await db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      const sizeBefore = statSync(dbPath).size

      // 1. Single editText with backlink must be fast & tiny
      const t0 = performance.now()
      const editRes = await executeCommand(
        db,
        {
          op: 'editText',
          nodeId: 'node-0-0',
          placementId: 'p-0-0',
          text: { text: 'Item 0-0 edited [[Folder 42]]', marks: [] },
          cursor: { placementId: 'p-0-0', start: 29, end: 29 },
        },
        { returnDelta: true },
      )
      const editMs = performance.now() - t0
      const editRespBytes = Buffer.byteLength(JSON.stringify(editRes))
      assert.ok(editRespBytes < 2048, `delta response was ${editRespBytes} bytes`)
      assert.ok(editMs < 250, `editText took ${editMs.toFixed(1)}ms on 50k nodes`)

      const links = await listBacklinksForTarget(db, 'folder-42')
      assert.deepEqual(links.map(l => l.source_node_id), ['node-0-0'])

      // 2. Verify operations table payload is tiny (~500 bytes, not ~20MB)
      const opSizes = await db.get(
        'SELECT length(forward_ops_json) AS fwd_len, length(inverse_ops_json) AS inv_len FROM operations',
      )
      assert.ok(Number(opSizes.fwd_len) < 2048, `forward_ops_json was ${opSizes.fwd_len} bytes`)
      assert.ok(Number(opSizes.inv_len) < 2048, `inverse_ops_json was ${opSizes.inv_len} bytes`)

      // 3. Structural split + delete + 3x undo + 3x redo must all complete in milliseconds
      const t1 = performance.now()
      const splitRes = await executeCommand(
        db,
        {
          op: 'splitPlacement',
          placementId: 'p-0-1',
          offset: 4,
          parentPlacementId: 'p-folder-0',
          rank: 'a000001m',
        },
        { returnDelta: true },
      )
      const splitMs = performance.now() - t1
      assert.ok(splitMs < 250, `splitPlacement took ${splitMs.toFixed(1)}ms on 50k nodes`)
      const newPid = splitRes.cursor.placementId

      const t2 = performance.now()
      await executeCommand(
        db,
        { op: 'deletePlacement', placementId: newPid, mode: 'location' },
        { returnDelta: true },
      )
      const delMs = performance.now() - t2
      assert.ok(delMs < 250, `deletePlacement took ${delMs.toFixed(1)}ms on 50k nodes`)

      const t3 = performance.now()
      for (let i = 0; i < 3; i += 1) {
        await applyUndo(db, { returnDelta: true })
      }
      const undoMs = performance.now() - t3
      assert.ok(undoMs < 500, `3 undos took ${undoMs.toFixed(1)}ms on 50k nodes`)
      assert.deepEqual(await listBacklinksForTarget(db, 'folder-42'), [])

      const t4 = performance.now()
      for (let i = 0; i < 3; i += 1) {
        await applyRedo(db, { returnDelta: true })
      }
      const redoMs = performance.now() - t4
      assert.ok(redoMs < 500, `3 redos took ${redoMs.toFixed(1)}ms on 50k nodes`)
      assert.deepEqual(
        (await listBacklinksForTarget(db, 'folder-42')).map(l => l.source_node_id),
        ['node-0-0'],
      )

      // 4. 50 distinct edits must grow DB by < 512 KB (not tens of MB)
      for (let k = 0; k < 50; k += 1) {
        await executeCommand(
          db,
          {
            op: 'editText',
            nodeId: `node-1-${k}`,
            placementId: `p-1-${k}`,
            text: { text: `Edited item ${k}`, marks: [] },
          },
          { returnDelta: true },
        )
      }
      await db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      const sizeAfter = statSync(dbPath).size
      const growthBytes = sizeAfter - sizeBefore
      assert.ok(
        growthBytes < 512 * 1024,
        `50 edits grew DB by ${(growthBytes / 1024).toFixed(1)} KB (limit 512 KB)`,
      )
      console.log(
        `[50k perf] edit=${editMs.toFixed(1)}ms split=${splitMs.toFixed(1)}ms ` +
          `delete=${delMs.toFixed(1)}ms 3xUndo=${undoMs.toFixed(1)}ms 3xRedo=${redoMs.toFixed(1)}ms ` +
          `50-edit-growth=${(growthBytes / 1024).toFixed(1)}KB`,
      )
    })
  })
})
