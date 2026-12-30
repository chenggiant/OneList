import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { listBacklinksForTarget } from '../../core/backlinks.ts'
import { CoreError, ROOT_PLACEMENT_ID } from '../../core/driver.ts'
import {
  LAYOUT_MODES,
  executeCommand,
  getWorkspaceSnapshot,
  resetWorkspace,
  seedTree,
  validateGraph,
} from '../../core/graph.ts'
import { applyRedo, applyUndo } from '../../core/history.ts'
import {
  buildAttachmentsZip,
  crc32,
  exportAttachmentsZip,
  exportHtml,
  exportMarkdown,
  exportOpml,
  exportPlainText,
  exportWorkspace,
  importMarkdown,
  importOpml,
  importPlain,
  parseOpml,
  seedBootstrapIfEmpty,
} from '../../core/interchange.ts'
import {
  InvalidLinkUrlError,
  clearLinkTitleCache,
  extractHtmlTitle,
  extractYoutubeVideoId,
  fetchLinkTitle,
  isDisallowedIp,
  resolveLinkTitle,
  validatePublicUrl,
} from '../../core/linkTitle.ts'
import { migrate } from '../../core/migration.ts'
import {
  getTagColors,
  listShortcuts,
  listStarred,
  uploadAttachment,
} from '../../core/workspaceMeta.ts'
import { FsBlobStore, openDatabase } from '../../server/sqliteDriver.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..', '..')

async function withTempDb(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'onelist-core-ic-'))
  const dbPath = path.join(dir, 'test.sqlite3')
  const blobStore = new FsBlobStore(path.join(dir, 'attachments'))
  const db = openDatabase(dbPath)
  try {
    await migrate(db)
    return await fn({ db, dbPath, dir, blobStore })
  } finally {
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

function nodeByText(ws, text) {
  return ws.nodes.find(n => n.text.text === text)
}

function parseZipEntries(zipBytes) {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength)
  const decoder = new TextDecoder()

  // Locate EOCD signature 0x06054b50 from end
  let eocdOffset = -1
  for (let i = zipBytes.length - 22; i >= 0; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  assert.ok(eocdOffset >= 0, 'EOCD record missing')

  const totalEntries = view.getUint16(eocdOffset + 10, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)

  const entries = []
  let cursor = cdOffset
  for (let idx = 0; idx < totalEntries; idx += 1) {
    assert.equal(view.getUint32(cursor, true), 0x02014b50, 'Invalid central directory header')
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const expectedCrc = view.getUint32(cursor + 16, true)
    const compSize = view.getUint32(cursor + 20, true)
    const uncompSize = view.getUint32(cursor + 24, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const localOffset = view.getUint32(cursor + 42, true)

    const name = decoder.decode(zipBytes.subarray(cursor + 46, cursor + 46 + nameLen))

    // Verify local header matches central directory
    assert.equal(view.getUint32(localOffset, true), 0x04034b50, 'Invalid local file header')
    const localFlags = view.getUint16(localOffset + 6, true)
    const localCrc = view.getUint32(localOffset + 14, true)
    const localNameLen = view.getUint16(localOffset + 26, true)
    const localExtraLen = view.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const data = zipBytes.subarray(dataStart, dataStart + compSize)

    assert.equal(method, 0, 'Expected store method 0')
    assert.equal(compSize, uncompSize)
    assert.equal(localFlags, flags)
    assert.equal(localCrc, expectedCrc)
    assert.equal(crc32(data), expectedCrc, `CRC32 mismatch for ${name}`)

    entries.push({ name, flags, crc: expectedCrc, data })
    cursor += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

describe('OPML 2.0 round-trip, modes, and security validation', () => {
  it('preserves full graph lossless round-trip (marks, notes, mirrors, columnWidth, layoutMode, backlinks) and undo/redo', async () => {
    await withTempDb(async ({ db }) => {
      const seeded = await seedTree(db, [
        {
          key: 'p1',
          text: 'Project & <Plan> "quoted"',
          children: [
            {
              key: 'p2',
              text: 'Column Todo',
              children: [
                { key: 'p3', text: 'Card Alpha' },
                { key: 'p4', text: 'Card Beta [[Card Alpha]]' },
              ],
            },
            {
              key: 'p5',
              text: 'Column Done',
              children: [{ key: 'p6', text: 'Finished card' }],
            },
          ],
        },
        {
          key: 'p7',
          text: 'Mirror source',
          children: [{ key: 'p8', text: 'Mirror child' }],
        },
      ])
      const pids = seeded.placementIds
      const nids = seeded.nodeIds

      await executeCommand(db, {
        op: 'editText',
        nodeId: nids.p1,
        text: {
          text: 'Project & <Plan> "quoted" [[Card Alpha]]',
          marks: [
            { kind: 'bold', start: 0, end: 7 },
            { kind: 'link', start: 10, end: 16, href: 'https://example.test/?a=1&b=2' },
            { kind: 'color', start: 17, end: 25, color: 'blue' },
          ],
        },
      })
      await executeCommand(db, {
        op: 'editNote',
        nodeId: nids.p1,
        note: {
          text: 'Line 1\nLine & 2',
          marks: [{ kind: 'italic', start: 0, end: 4 }],
        },
      })
      await executeCommand(db, {
        op: 'editText',
        nodeId: nids.p4,
        text: { text: 'Card Beta [[Card Alpha]]', marks: [] },
      })
      await executeCommand(db, { op: 'toggleCompleted', nodeId: nids.p3 })
      await executeCommand(db, { op: 'setLayoutMode', nodeId: nids.p1, layoutMode: 'board' })
      await executeCommand(db, { op: 'setColumnWidth', nodeId: nids.p2, columnWidth: 340 })
      await executeCommand(db, { op: 'setCollapsed', placementId: pids.p5, value: true })
      await executeCommand(db, {
        op: 'createMirror',
        nodeId: nids.p7,
        parentPlacementId: ROOT_PLACEMENT_ID,
        rank: 'z',
      })

      const before = await getWorkspaceSnapshot(db)
      const beforeLinks = await listBacklinksForTarget(db, nids.p3)
      assert.equal(beforeLinks.length, 2)

      const opml = await exportOpml(db)
      assert.ok(opml.startsWith('<?xml'))
      assert.ok(opml.includes('&amp;'))
      assert.ok(opml.includes('&lt;Plan&gt;'))
      assert.ok(opml.includes('&quot;quoted&quot;'))
      assert.ok(opml.includes('&#10;'))

      await resetWorkspace(db)
      const imported = await importOpml(db, opml, { mode: 'clean' })
      const after = await getWorkspaceSnapshot(db)
      assert.deepEqual(imported, before)
      assert.deepEqual(after, before)
      assert.deepEqual(await listBacklinksForTarget(db, nids.p3), beforeLinks)
      assert.equal(nodeByText(after, 'Column Todo').columnWidth, 340)
      assert.equal(nodeByText(after, 'Project & <Plan> "quoted" [[Card Alpha]]').layoutMode, 'board')
      assert.equal(
        after.placements.filter(p => p.nodeId === nodeByText(after, 'Mirror source').id).length,
        2,
      )
      await validateGraph(db)

      // Import is undoable and redoable
      const undone = await applyUndo(db)
      assert.equal(undone.snapshot.nodes.length, 0)
      const redone = await applyRedo(db)
      assert.deepEqual(redone.snapshot, before)
    })
  })

  it('supports clean 409 on dirty workspace, replace mode, and append mode under a mirrored node', async () => {
    await withTempDb(async ({ db }) => {
      const seeded = await seedTree(db, [
        { key: 'a', text: 'Existing', children: [{ key: 'a1', text: 'Child' }] },
        { key: 'b', text: 'Container' },
      ])
      await executeCommand(db, {
        op: 'createMirror',
        nodeId: seeded.nodeIds.a,
        parentPlacementId: seeded.placementIds.b,
        rank: 'a',
      })
      const before = await getWorkspaceSnapshot(db)

      const sampleOpml = '<opml version="2.0"><body><outline text="Imported Item"><outline text="Sub"/></outline></body></opml>'

      // Default 'clean' rejects dirty workspace with 409
      await assert.rejects(
        () => importOpml(db, sampleOpml, { mode: 'clean' }),
        err => err instanceof CoreError && err.status === 409,
      )
      assert.deepEqual(await getWorkspaceSnapshot(db), before)

      // 'append' under mirrored node materializes imported children under BOTH mirror placements!
      const appended = await importOpml(db, sampleOpml, {
        mode: 'append',
        parentPlacementId: seeded.placementIds.a,
      })
      const importedNode = nodeByText(appended, 'Imported Item')
      assert.ok(importedNode)
      assert.equal(
        appended.placements.filter(p => p.nodeId === importedNode.id).length,
        2,
        'Appended child under mirrored parent should appear under both mirror placements',
      )
      await validateGraph(db)

      // 'replace' swaps entire workspace cleanly and can be undone
      const replaced = await importOpml(db, sampleOpml, { mode: 'replace' })
      assert.deepEqual(
        replaced.nodes.map(n => n.text.text).sort(),
        ['Imported Item', 'Sub'],
      )
      await validateGraph(db)

      await applyUndo(db)
      assert.ok(nodeByText(await getWorkspaceSnapshot(db), 'Existing'))
    })
  })

  it('rejects XXE/DOCTYPE, illegal XML control chars, cycles, malformed XML, and 413 size limits', async () => {
    // XXE / DOCTYPE
    assert.throws(
      () => parseOpml('<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><opml><body><outline text="&xxe;"/></body></opml>'),
      err => err instanceof CoreError && (err.status === 400 || err.status === 422),
    )

    // Illegal XML 1.0 control characters (\x00, \x08, \x1f)
    for (const badChar of ['\x00', '\x08', '\x1f']) {
      assert.throws(
        () => parseOpml(`<opml version="2.0"><body><outline text="bad${badChar}char"/></body></opml>`),
        err => err instanceof CoreError && (err.status === 400 || err.status === 422),
      )
    }

    // 413 size limit
    const smallLimitXml = '<opml version="2.0"><body><outline text="12345678901234567890"/></body></opml>'
    assert.throws(
      () => parseOpml(smallLimitXml, ROOT_PLACEMENT_ID, 32),
      err => err instanceof CoreError && err.status === 413,
    )

    // Cycle -> 400
    const cycleXml = `<opml version="2.0"><body>
      <outline text="A" _loomtree_node_id="node-a" _loomtree_placement_id="place-a" _loomtree_rank="a">
        <outline text="A" _loomtree_node_id="node-a" _loomtree_placement_id="place-b"
          _loomtree_rank="a" _loomtree_child_edge_id="edge-a"/>
      </outline>
    </body></opml>`
    assert.throws(
      () => parseOpml(cycleXml),
      err => err instanceof CoreError && err.status === 400,
    )

    // Duplicate placement ID -> 422
    const dupXml = `<opml version="2.0"><body>
      <outline text="A" _loomtree_node_id="node-a" _loomtree_placement_id="place-a" _loomtree_rank="a"/>
      <outline text="B" _loomtree_node_id="node-b" _loomtree_placement_id="place-a" _loomtree_rank="b"/>
    </body></opml>`
    assert.throws(
      () => parseOpml(dupXml),
      err => err instanceof CoreError && err.status === 422,
    )

    // Standard foreign OPML attributes (_note, _complete, _collapse)
    await withTempDb(async ({ db }) => {
      const foreignOpml = `<?xml version="1.0" encoding="UTF-8"?>
        <opml version="2.0"><body>
          <outline text="A &amp; B">
            <outline text="Child &lt;1&gt;" _note="note &amp; line" _complete="true" _collapse="true">
              <outline text="Grand"/>
            </outline>
          </outline>
        </body></opml>`
      const ws = await importOpml(db, foreignOpml)
      const child = nodeByText(ws, 'Child <1>')
      assert.equal(child.note.text, 'note & line')
      assert.ok(child.completedAt !== null)
      assert.equal(ws.placements.find(p => p.nodeId === child.id).collapsed, true)
      await validateGraph(db)
    })
  })
})

describe('Markdown, HTML, Plain-text, and scoped subtree export/import', () => {
  it('exports & imports plain text and markdown, renders HTML, and supports scoped subtree export', async () => {
    await withTempDb(async ({ db }) => {
      const seeded = await seedTree(db, [
        {
          key: 'root',
          text: 'Alpha & <Beta>',
          children: [
            {
              key: 'one',
              text: 'One',
              children: [{ key: 'grand', text: 'Grandchild' }],
            },
            { key: 'two', text: 'Two' },
          ],
        },
        { key: 'other', text: 'Outside Subtree' },
      ])

      await executeCommand(db, {
        op: 'editText',
        nodeId: seeded.nodeIds.one,
        text: { text: 'One Bold', marks: [{ kind: 'bold', start: 4, end: 8 }] },
      })
      await executeCommand(db, { op: 'setLayoutMode', nodeId: seeded.nodeIds.two, layoutMode: 'todo' })

      // Plain text full export
      const plain = await exportPlainText(db)
      assert.equal(plain, 'Alpha & <Beta>\n  One Bold\n    Grandchild\n  Two\nOutside Subtree\n')

      // Markdown full export
      const md = await exportMarkdown(db)
      assert.ok(md.includes('Alpha & <Beta>'))
      assert.ok(md.includes('**Bold**'))
      assert.ok(md.includes('[ ] Two'))

      // HTML full export (escapes special chars & renders bold)
      const html = await exportHtml(db)
      assert.ok(html.includes('Alpha &amp; &lt;Beta&gt;'))
      assert.ok(html.includes('<strong>Bold</strong>'))
      assert.ok(html.includes('Outside Subtree'))

      // Scoped subtree export (placementId = root excludes Outside Subtree)
      for (const fmt of ['opml', 'markdown', 'html', 'plain']) {
        const scoped = await exportWorkspace(db, fmt, { placementId: seeded.placementIds.root })
        assert.equal(scoped.format, fmt)
        assert.ok(scoped.filename.includes('alpha-beta'))
        assert.ok(scoped.content.includes('Grandchild'))
        assert.ok(!scoped.content.includes('Outside Subtree'))
      }

      // Invalid export format -> 400
      await assert.rejects(
        () => exportWorkspace(db, 'docx'),
        err => err instanceof CoreError && err.status === 400,
      )

      // Plain text import normalization (BOM, CRLF, tabs)
      await resetWorkspace(db)
      const importedPlain = await importPlain(
        db,
        '\ufeffRoot & <x>  \r\n\t Child  \r\n\t\t Grand  \r\n\t Sibling\r\nOther\r\n',
      )
      assert.equal(importedPlain.nodes.length, 5)
      assert.equal(await exportPlainText(db), 'Root & <x>\n  Child\n    Grand\n  Sibling\nOther\n')

      // Markdown import (replace mode)
      const importedMd = await importMarkdown(
        db,
        '# Heading\n- **Bold item**\n  - [x] Done task\n',
        { mode: 'replace' },
      )
      assert.ok(importedMd.nodes.some(n => n.text.text === 'Heading'))
      assert.ok(importedMd.nodes.some(n => n.text.text === 'Bold item' && n.text.marks.some(m => m.kind === 'bold')))
      assert.ok(importedMd.nodes.some(n => n.text.text === 'Done task' && n.completedAt !== null))
      await validateGraph(db)
    })
  })
})

describe('Pure-TS ZIP archive builder', () => {
  it('computes standard IEEE CRC32 and builds valid UTF-8 ZIP archives with deduplication & traversal safety', async () => {
    const encoder = new TextEncoder()
    assert.equal(crc32(encoder.encode('123456789')), 0xcbf43926)

    const zip = buildAttachmentsZip([
      { name: 'doc.txt', data: encoder.encode('first') },
      { name: 'DOC.txt', data: encoder.encode('second-case-dup') },
      { name: '日本語.txt', data: encoder.encode('こんにちは') },
      { name: '../../evil/café.png', data: encoder.encode('png-bytes') },
    ])

    const entries = parseZipEntries(zip)
    assert.equal(entries.length, 4)

    // Verify UTF-8 general purpose bit 11 (0x0800) set on every entry
    for (const entry of entries) {
      assert.equal(entry.flags & 0x0800, 0x0800, `UTF-8 flag missing on ${entry.name}`)
      assert.ok(!entry.name.includes('..') && !entry.name.includes('/'), `Unsafe name: ${entry.name}`)
    }

    // Verify case-insensitive deduplication
    const lowerNames = entries.map(e => e.name.toLowerCase())
    assert.equal(new Set(lowerNames).size, 4)
    assert.ok(entries.some(e => e.name === '日本語.txt'))
    assert.ok(entries.some(e => e.name === 'café.png'))

    // Also test exportAttachmentsZip end-to-end against SQLite + FsBlobStore
    await withTempDb(async ({ db, blobStore }) => {
      const seeded = await seedTree(db, [{ key: 'n', text: 'Node' }])
      await uploadAttachment(db, blobStore, seeded.nodeIds.n, {
        filename: 'report.txt',
        mimeType: 'text/plain',
        data: encoder.encode('hello zip'),
      })
      const dbZip = await exportAttachmentsZip(db, blobStore)
      const dbEntries = parseZipEntries(dbZip)
      assert.equal(dbEntries.length, 1)
      assert.equal(dbEntries[0].name, 'report.txt')
      assert.equal(new TextDecoder().decode(dbEntries[0].data), 'hello zip')
    })
  })
})

describe('seedBootstrapIfEmpty on real bootstrap/workspace.opml + bootstrap/meta.json', () => {
  it('seeds exact starter workspace and metadata idempotently and passes validateGraph', async () => {
    const opmlText = readFileSync(path.join(REPO_ROOT, 'bootstrap', 'workspace.opml'), 'utf8')
    const metaText = readFileSync(path.join(REPO_ROOT, 'bootstrap', 'meta.json'), 'utf8')

    await withTempDb(async ({ db }) => {
      const firstRun = await seedBootstrapIfEmpty(db, opmlText, metaText)
      assert.equal(firstRun, true)

      const ws = await getWorkspaceSnapshot(db)
      assert.equal(ws.nodes.length, 44)
      assert.equal(ws.placements.length, 47)

      const topTexts = ws.placements
        .filter(p => p.parentPlacementId === ws.rootPlacementId)
        .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id.localeCompare(b.id)))
        .map(p => ws.nodes.find(n => n.id === p.nodeId).text.text)
      assert.deepEqual(topTexts, [
        'Welcome to OneList',
        'Node Types',
        'Formatting, Colors, Dates & Links',
        'Mirrors & Templates',
        'Project Board',
      ])

      // All 11 layout modes represented
      assert.deepEqual(new Set(ws.nodes.map(n => n.layoutMode)), LAYOUT_MODES)

      // Inline mark kinds, timed/ranged dates, deep link, note marks
      const textMarks = ws.nodes.flatMap(n => n.text.marks)
      const noteMarks = ws.nodes.flatMap(n => n.note.marks)
      const textKinds = new Set(textMarks.map(m => m.kind))
      for (const k of ['bold', 'italic', 'underline', 'strike', 'code', 'color', 'highlight', 'link', 'reference', 'date']) {
        assert.ok(textKinds.has(k), `Missing mark kind ${k}`)
      }
      const noteKinds = new Set(noteMarks.map(m => m.kind))
      for (const k of ['bold', 'link', 'date']) {
        assert.ok(noteKinds.has(k), `Missing note mark kind ${k}`)
      }
      assert.ok(textMarks.some(m => m.kind === 'link' && String(m.href ?? '').startsWith('onelist://node/')))
      assert.ok(textMarks.some(m => m.kind === 'date' && m.time === '14:30'))
      assert.ok(textMarks.some(m => m.kind === 'date' && m.endDate === '2027-01-04'))

      // Mirrors, templates, column widths, completion, backlinks
      assert.ok(ws.placements.some(p => p.kind === 'mirror'))
      assert.ok(ws.nodes.some(n => n.text.text.includes('#template')))
      assert.ok(ws.nodes.some(n => n.columnWidth !== null))
      assert.ok(ws.nodes.some(n => n.completedAt !== null))

      const boardNode = nodeByText(ws, 'Project Board')
      const boardBacklinks = await listBacklinksForTarget(db, boardNode.id)
      assert.ok(boardBacklinks.length >= 1)

      // Metadata counts: 3 starred, 2 shortcuts, 6 tag colors
      const starred = await listStarred(db)
      assert.equal(starred.length, 3)
      assert.ok(starred.some(s => s.kind === 'page' && s.label === 'Project Board'))
      assert.ok(starred.some(s => s.kind === 'search' && s.query === 'is:todo -is:complete'))
      assert.ok(starred.some(s => s.kind === 'search' && s.query === '#today'))

      const shortcuts = await listShortcuts(db)
      assert.equal(shortcuts.length, 2)
      assert.deepEqual(new Set(shortcuts.map(s => s.code)), new Set(['board', 'todos']))

      const tagColors = await getTagColors(db)
      assert.equal(Object.keys(tagColors).length, 6)
      assert.equal(tagColors['#work'], 'blue')
      assert.equal(tagColors['#p1'], 'red')
      assert.equal(tagColors['#p2'], 'orange')

      await validateGraph(db)

      // Idempotent on second run
      const secondRun = await seedBootstrapIfEmpty(db, opmlText, metaText)
      assert.equal(secondRun, false)
      assert.equal((await getWorkspaceSnapshot(db)).nodes.length, 44)
      assert.equal((await listStarred(db)).length, 3)
      assert.equal((await listShortcuts(db)).length, 2)
    })
  })
})

describe('linkTitle SSRF protection, YouTube oEmbed, and HTML title extraction', () => {
  const STANFORD_URL = 'https://www.youtube.com/watch?v=DGI4vucR71w&list=PLPRcF5HR02_U&index=19'
  const STANFORD_TITLE = 'What Are AI Agents? Agentic Systems Explained | Stanford CS329Z Lecture 1 with Diyi Yang'

  beforeEach(() => {
    clearLinkTitleCache()
  })

  it('extracts YouTube video IDs across all supported URL formats', () => {
    assert.equal(extractYoutubeVideoId(STANFORD_URL), 'DGI4vucR71w')
    assert.equal(extractYoutubeVideoId('https://youtu.be/DGI4vucR71w?t=12'), 'DGI4vucR71w')
    assert.equal(extractYoutubeVideoId('https://www.youtube.com/shorts/DGI4vucR71w'), 'DGI4vucR71w')
    assert.equal(extractYoutubeVideoId('https://www.youtube.com/live/DGI4vucR71w?feature=share'), 'DGI4vucR71w')
    assert.equal(extractYoutubeVideoId('https://www.youtube.com/embed/DGI4vucR71w'), 'DGI4vucR71w')
    assert.equal(extractYoutubeVideoId('https://example.com/watch?v=DGI4vucR71w'), null)
    assert.equal(extractYoutubeVideoId('https://www.youtube.com/watch?v=bad'), null)
  })

  it('extracts HTML titles with og:title > twitter:title > <title> priority, entity decoding, and interstitial filtering', () => {
    const html = `
      <html><head>
        <title>Fallback &amp; Title</title>
        <meta name="twitter:title" content="Twitter Title" />
        <meta property="og:title" content="  OG   Title &amp; More  " />
      </head></html>
    `
    assert.equal(extractHtmlTitle(html), 'OG Title & More')

    assert.equal(
      extractHtmlTitle('<html><head><title>Fallback</title><meta name="twitter:title" content="Twitter Title"/></head></html>'),
      'Twitter Title',
    )
    assert.equal(
      extractHtmlTitle('<html><head><title>Plain &lt;HTML&gt; Title</title></head></html>'),
      'Plain <HTML> Title',
    )
    assert.equal(extractHtmlTitle('<html><head><title>Just a moment...</title></head></html>'), null)
    assert.equal(extractHtmlTitle('<html><head><title>Access Denied</title></head></html>'), null)
    assert.equal(
      extractHtmlTitle("<html><head><meta property='og:title' content='Just a moment...'/><title>Real Article</title></head></html>"),
      'Real Article',
    )
  })

  it('blocks private IPv4/IPv6, IPv4-mapped IPv6, localhost, .local, and non-HTTP schemes', async () => {
    const publicDns = () => ['93.184.216.34']
    assert.equal(
      await validatePublicUrl('https://example.com/article', publicDns),
      'https://example.com/article',
    )

    for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1']) {
      assert.equal(isDisallowedIp(ip), true, `Expected ${ip} to be disallowed`)
    }
    assert.equal(isDisallowedIp('93.184.216.34'), false)

    for (const badScheme of ['javascript:alert(1)', 'ftp://example.com/file', 'file:///etc/passwd']) {
      await assert.rejects(
        () => validatePublicUrl(badScheme, publicDns),
        err => err instanceof InvalidLinkUrlError && err.status === 400,
      )
    }

    for (const blocked of [
      'http://localhost/test',
      'http://127.0.0.1:8000/api/workspace',
      'http://10.0.0.1/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/secret',
      'http://service.local/internal',
      'http://[::ffff:127.0.0.1]/secret',
    ]) {
      await assert.rejects(() => validatePublicUrl(blocked))
    }
  })

  it('resolves YouTube oEmbed with caching and blocks SSRF redirects on generic HTML', async () => {
    const encoder = new TextEncoder()
    let ytCalls = 0
    const ytFetcher = {
      async fetch(url) {
        ytCalls += 1
        assert.ok(url.includes('www.youtube.com/oembed'))
        assert.ok(url.includes('DGI4vucR71w'))
        return {
          status: 200,
          url,
          headers: { 'content-type': 'application/json' },
          body: encoder.encode(JSON.stringify({ title: STANFORD_TITLE })),
        }
      },
    }

    const ytDns = () => ['142.250.190.46']
    const first = await resolveLinkTitle(STANFORD_URL, ytFetcher, { resolveHost: ytDns })
    const second = await fetchLinkTitle(STANFORD_URL, ytFetcher, { resolveHost: ytDns })
    assert.equal(first, STANFORD_TITLE)
    assert.deepEqual(second, { url: STANFORD_URL, title: STANFORD_TITLE })
    assert.equal(ytCalls, 1, 'Second lookup should hit LRU cache')

    const htmlFetcher = {
      async fetch(url) {
        const parsed = new URL(url)
        if (parsed.pathname === '/redirect-good') {
          return { status: 302, url, headers: { location: '/article' }, body: new Uint8Array() }
        }
        if (parsed.pathname === '/redirect-evil') {
          return {
            status: 302,
            url,
            headers: { location: 'http://127.0.0.1:8000/api/workspace' },
            body: new Uint8Array(),
          }
        }
        return {
          status: 200,
          url,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: encoder.encode("<html><head><meta property='og:title' content='Great Engineering Post'/></head></html>"),
        }
      },
    }
    const dns = host => (host === 'example.com' ? ['93.184.216.34'] : ['127.0.0.1'])

    assert.equal(
      await resolveLinkTitle('https://example.com/redirect-good', htmlFetcher, { resolveHost: dns }),
      'Great Engineering Post',
    )
    assert.equal(
      await resolveLinkTitle('https://example.com/redirect-evil', htmlFetcher, { resolveHost: dns }),
      null,
    )
    assert.equal(
      await resolveLinkTitle('http://127.0.0.1:8000/api/workspace', htmlFetcher, { resolveHost: dns }),
      null,
    )
  })
})
