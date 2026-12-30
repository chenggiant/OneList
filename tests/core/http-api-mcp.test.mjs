import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { createAppServer } from '../../server/http.ts'
import {
  APP_VERSION,
  MCP_PROTOCOL_VERSION,
  PERSONAL_DATABASE,
  TOOL_DEFINITIONS,
  handleMcpRequest,
  resolveMcpDbPath,
} from '../../server/mcp.ts'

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

async function withServer(opts, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'onelist-http-test-'))
  const dbPath = path.join(dir, 'test.sqlite3')
  const uploadsDir = path.join(dir, 'uploads')
  const app = await createAppServer({
    appEnv: 'test',
    dbPath,
    uploadsDir,
    skipBootstrap: true,
    ...opts,
  })
  await new Promise((resolve, reject) => {
    app.server.once('error', reject)
    app.server.listen(0, '127.0.0.1', () => resolve())
  })
  const baseUrl = app.url()
  try {
    return await fn({ app, baseUrl, dir, dbPath, uploadsDir })
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

async function reqJson(baseUrl, pathname, opts = {}) {
  const { method = 'GET', body, headers = {} } = opts
  const finalHeaders = { ...headers }
  let payload
  if (body !== undefined) {
    finalHeaders['Content-Type'] = finalHeaders['Content-Type'] ?? 'application/json'
    payload = typeof body === 'string' ? body : JSON.stringify(body)
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: finalHeaders,
    body: payload,
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    // non-JSON response
  }
  return { status: res.status, headers: res.headers, json, text }
}

describe('HTTP server full integration (createAppServer on 127.0.0.1:0)', () => {
  it('serves health, workspace, delta commands + undo/redo, search, backlinks, and found dates', async () => {
    await withServer({}, async ({ baseUrl }) => {
      const health = await reqJson(baseUrl, '/api/health')
      assert.equal(health.status, 200)
      assert.deepEqual(health.json, { ok: true, version: APP_VERSION })

      const ws0 = await reqJson(baseUrl, '/api/workspace')
      assert.equal(ws0.status, 200)
      assert.equal(ws0.json.rootPlacementId, 'home')
      assert.equal(ws0.json.nodes.length, 0)

      const seed = await reqJson(baseUrl, '/api/test/seed', {
        method: 'POST',
        body: {
          nodes: [
            { key: 'a', text: 'Alpha #work' },
            { key: 'b', text: 'Beta' },
          ],
        },
      })
      assert.equal(seed.status, 200)
      const { nodeIds, placementIds } = seed.json

      // Delta command + echoed X-LoomTree-Response header
      const cmdRes = await reqJson(baseUrl, '/api/commands', {
        method: 'POST',
        headers: { 'X-LoomTree-Response': 'delta' },
        body: {
          op: 'editText',
          nodeId: nodeIds.a,
          placementId: placementIds.a,
          text: {
            text: 'Alpha due Dec 30, 2026 [[Beta]] #work',
            marks: [
              { kind: 'date', start: 10, end: 22, date: '2026-12-30' },
            ],
          },
        },
      })
      assert.equal(cmdRes.status, 200)
      assert.equal(cmdRes.headers.get('x-loomtree-response'), 'delta')
      assert.ok(cmdRes.json.delta && !cmdRes.json.snapshot)

      // Backlinks
      const allLinks = await reqJson(baseUrl, '/api/backlinks')
      assert.equal(allLinks.status, 200)
      assert.equal(allLinks.json.length, 1)
      assert.equal(allLinks.json[0].target_node_id, nodeIds.b)

      const nodeLinks = await reqJson(baseUrl, `/api/nodes/${nodeIds.b}/backlinks`)
      assert.equal(nodeLinks.status, 200)
      assert.equal(nodeLinks.json.length, 1)

      // Search
      const searchRes = await reqJson(baseUrl, '/api/search?q=%23work')
      assert.equal(searchRes.status, 200)
      assert.equal(searchRes.json.matches.length, 1)
      assert.equal(searchRes.json.matches[0].placementId, placementIds.a)

      // Found dates
      const datesRes = await reqJson(baseUrl, '/api/dates/found?from=2026-12-01&to=2026-12-31')
      assert.equal(datesRes.status, 200)
      assert.ok(Array.isArray(datesRes.json.dates))
      assert.equal(datesRes.json.dates.length, 1)
      assert.equal(datesRes.json.dates[0].placementId, placementIds.a)
      assert.equal(datesRes.json.dates[0].date, '2026-12-30')
      assert.equal(datesRes.json.dates[0].endDate, null)

      // Link title endpoint SSRF + invalid scheme checks
      assert.equal((await reqJson(baseUrl, '/api/link-title')).status, 400)
      assert.equal((await reqJson(baseUrl, '/api/link-title?url=javascript:alert(1)')).status, 400)
      const localLink = await reqJson(baseUrl, '/api/link-title?url=http%3A%2F%2F127.0.0.1%3A8000%2Fapi%2Fhealth')
      assert.equal(localLink.status, 200)
      assert.deepEqual(localLink.json, { url: 'http://127.0.0.1:8000/api/health', title: null })

      // Undo & Redo in delta mode
      const undoRes = await reqJson(baseUrl, '/api/history/undo', {
        method: 'POST',
        headers: { 'X-LoomTree-Response': 'delta' },
      })
      assert.equal(undoRes.status, 200)
      assert.equal(undoRes.headers.get('x-loomtree-response'), 'delta')
      assert.ok(undoRes.json.delta)
      assert.equal((await reqJson(baseUrl, '/api/backlinks')).json.length, 0)

      const redoRes = await reqJson(baseUrl, '/api/history/redo', {
        method: 'POST',
        headers: { 'X-LoomTree-Response': 'delta' },
      })
      assert.equal(redoRes.status, 200)
      assert.equal(redoRes.headers.get('x-loomtree-response'), 'delta')
      assert.equal((await reqJson(baseUrl, '/api/backlinks')).json.length, 1)
    })
  })

  it('supports starred CRUD+reorder, shortcuts CRUD+409, settings, and tag colors + global rename + 1-step undo', async () => {
    await withServer({}, async ({ baseUrl }) => {
      const seed = await reqJson(baseUrl, '/api/test/seed', {
        method: 'POST',
        body: {
          nodes: [
            { key: 'n1', text: 'Task #alpha' },
            { key: 'n2', text: 'Other #alpha' },
          ],
        },
      })
      const { placementIds } = seed.json

      // Starred CRUD + idempotency + reorder
      const s1 = await reqJson(baseUrl, '/api/starred', {
        method: 'POST',
        body: { kind: 'page', placementId: placementIds.n1, label: 'First' },
      })
      assert.equal(s1.status, 200)
      const s1Dup = await reqJson(baseUrl, '/api/starred', {
        method: 'POST',
        body: { kind: 'page', placementId: placementIds.n1 },
      })
      assert.equal(s1Dup.json.id, s1.json.id)

      const s2 = await reqJson(baseUrl, '/api/starred', {
        method: 'POST',
        body: { kind: 'search', placementId: 'home', query: '#alpha', label: 'Alpha Search' },
      })
      assert.equal(s2.status, 200)

      const renamed = await reqJson(baseUrl, `/api/starred/${s2.json.id}`, {
        method: 'PATCH',
        body: { label: 'Renamed Search' },
      })
      assert.equal(renamed.status, 200)
      assert.equal(renamed.json.label, 'Renamed Search')

      const reordered = await reqJson(baseUrl, '/api/starred/reorder', {
        method: 'PUT',
        body: { ids: [s2.json.id, s1.json.id] },
      })
      assert.equal(reordered.status, 200)
      assert.deepEqual(reordered.json.map(x => x.id), [s2.json.id, s1.json.id])

      assert.equal((await reqJson(baseUrl, `/api/starred/${s1.json.id}`, { method: 'DELETE' })).status, 200)
      assert.equal((await reqJson(baseUrl, '/api/starred')).json.length, 1)

      // Shortcuts CRUD + case-insensitive 409 conflict
      const sc1 = await reqJson(baseUrl, '/api/shortcuts', {
        method: 'POST',
        body: { code: 'Work', targetType: 'placement', placementId: placementIds.n1, label: 'Work' },
      })
      assert.equal(sc1.status, 200)
      assert.equal(sc1.json.code, 'work')

      const scDup = await reqJson(baseUrl, '/api/shortcuts', {
        method: 'POST',
        body: { code: 'WORK', targetType: 'placement', placementId: placementIds.n2 },
      })
      assert.equal(scDup.status, 409)

      const scPatch = await reqJson(baseUrl, `/api/shortcuts/${sc1.json.id}`, {
        method: 'PATCH',
        body: { code: 'inbox', label: 'Inbox' },
      })
      assert.equal(scPatch.status, 200)
      assert.equal(scPatch.json.code, 'inbox')
      assert.equal((await reqJson(baseUrl, `/api/shortcuts/${sc1.json.id}`, { method: 'DELETE' })).status, 200)

      // Settings GET/PUT
      const sGet = await reqJson(baseUrl, '/api/settings')
      assert.equal(sGet.status, 200)
      const sPut = await reqJson(baseUrl, '/api/settings', {
        method: 'PUT',
        body: { theme: 'dark', userName: 'Ada' },
      })
      assert.equal(sPut.status, 200)
      assert.equal(sPut.json.theme, 'dark')
      assert.equal(sPut.json.userName, 'Ada')
      assert.equal(
        (await reqJson(baseUrl, '/api/settings', { method: 'PUT', body: { theme: 'neon' } })).status,
        400,
      )

      // Tag colors + list tags + global rename + 1-step undo
      const tcPut = await reqJson(baseUrl, '/api/tag-colors', {
        method: 'PUT',
        body: { tag: '#ALPHA', color: 'purple' },
      })
      assert.equal(tcPut.status, 200)
      assert.deepEqual(tcPut.json, { '#alpha': 'purple' })

      const tagsList = await reqJson(baseUrl, '/api/tags')
      assert.equal(tagsList.status, 200)
      assert.equal(tagsList.json.tags[0].tag, '#alpha')
      assert.equal(tagsList.json.tags[0].count, 2)

      const renameRes = await reqJson(baseUrl, '/api/tags/rename', {
        method: 'POST',
        body: { fromTag: '#alpha', toTag: '#beta' },
      })
      assert.equal(renameRes.status, 200)
      assert.equal(renameRes.json.refreshMeta, true)
      assert.deepEqual((await reqJson(baseUrl, '/api/tag-colors')).json, { '#beta': 'purple' })

      // 1-step undo restores both node texts and tag color
      assert.equal((await reqJson(baseUrl, '/api/history/undo', { method: 'POST' })).status, 200)
      assert.deepEqual((await reqJson(baseUrl, '/api/tag-colors')).json, { '#alpha': 'purple' })
      const wsRestored = (await reqJson(baseUrl, '/api/workspace')).json
      assert.ok(wsRestored.nodes.every(n => n.text.text.includes('#alpha')))
    })
  })

  it('supports multipart & JSON attachments, magic-byte sniffing, RFC 6266 UTF-8, ?inline=1 PDF, resize, undo restore, and ZIP export', async () => {
    await withServer({}, async ({ baseUrl }) => {
      const seed = await reqJson(baseUrl, '/api/test/seed', {
        method: 'POST',
        body: { nodes: [{ key: 'n1', text: 'Attachments Node' }] },
      })
      const nodeId = seed.json.nodeIds.n1

      // 1. Multipart upload of a valid PNG with UTF-8 filename
      const form = new FormData()
      form.append('file', new Blob([PNG_1X1], { type: 'image/png' }), 'résumé-図.png')
      const mpRes = await fetch(`${baseUrl}/api/nodes/${nodeId}/attachments`, {
        method: 'POST',
        body: form,
      })
      assert.equal(mpRes.status, 200)
      const pngAtt = await mpRes.json()
      assert.equal(pngAtt.mimeType, 'image/png')
      assert.equal(pngAtt.sizeBytes, PNG_1X1.length)

      // Served inline with nosniff & RFC 6266 filename*=UTF-8''
      const pngContent = await fetch(`${baseUrl}${pngAtt.url}`)
      assert.equal(pngContent.status, 200)
      assert.equal(pngContent.headers.get('x-content-type-options'), 'nosniff')
      const disp = pngContent.headers.get('content-disposition')
      assert.ok(disp.startsWith('inline;'), `Expected inline, got ${disp}`)
      assert.ok(disp.includes("filename*=UTF-8''"), `Expected RFC 6266 UTF-8 filename*, got ${disp}`)
      assert.deepEqual(new Uint8Array(await pngContent.arrayBuffer()), PNG_1X1)

      // ?download=1 forces attachment
      const pngDl = await fetch(`${baseUrl}${pngAtt.url}?download=1`)
      assert.ok(pngDl.headers.get('content-disposition').startsWith('attachment;'))

      // 2. JSON base64 upload of spoofed PNG (invalid magic bytes -> MUST NOT be served inline!)
      const spoofedBytes = Buffer.from('<script>alert(1)</script>', 'utf8')
      const spoofRes = await reqJson(baseUrl, `/api/nodes/${nodeId}/attachments`, {
        method: 'POST',
        body: {
          filename: 'spoof.png',
          mimeType: 'image/png',
          dataBase64: spoofedBytes.toString('base64'),
        },
      })
      assert.equal(spoofRes.status, 200)
      const spoofServed = await fetch(`${baseUrl}${spoofRes.json.url}`)
      assert.equal(spoofServed.status, 200)
      assert.ok(spoofServed.headers.get('content-disposition').startsWith('attachment;'))

      // 3. Real PDF vs spoofed PDF with ?inline=1
      const realPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8')
      const pdfRes = await reqJson(baseUrl, `/api/nodes/${nodeId}/attachments`, {
        method: 'POST',
        body: {
          filename: 'doc.pdf',
          mimeType: 'application/pdf',
          dataBase64: realPdf.toString('base64'),
        },
      })
      assert.equal(pdfRes.status, 200)
      // Default without ?inline=1 is attachment
      const pdfDefault = await fetch(`${baseUrl}${pdfRes.json.url}`)
      assert.ok(pdfDefault.headers.get('content-disposition').startsWith('attachment;'))
      // With ?inline=1 real %PDF- is served inline
      const pdfInline = await fetch(`${baseUrl}${pdfRes.json.url}?inline=1`)
      assert.ok(pdfInline.headers.get('content-disposition').startsWith('inline;'))

      const fakePdfRes = await reqJson(baseUrl, `/api/nodes/${nodeId}/attachments`, {
        method: 'POST',
        body: {
          filename: 'fake.pdf',
          mimeType: 'application/pdf',
          dataBase64: Buffer.from('<html>evil</html>').toString('base64'),
        },
      })
      const fakePdfInline = await fetch(`${baseUrl}${fakePdfRes.json.url}?inline=1`)
      assert.ok(
        fakePdfInline.headers.get('content-disposition').startsWith('attachment;'),
        'Spoofed PDF must stay attachment even with ?inline=1',
      )

      // 4. Resize attachment width (clamped to [120, 1200])
      const resized = await reqJson(baseUrl, `/api/attachments/${pngAtt.id}`, {
        method: 'PATCH',
        body: { displayWidth: 320 },
      })
      assert.equal(resized.status, 200)
      assert.equal(resized.json.displayWidth, 320)

      // 5. Delete + Undo restores attachment and its bytes
      const delRes = await reqJson(baseUrl, `/api/attachments/${pngAtt.id}`, { method: 'DELETE' })
      assert.equal(delRes.status, 200)
      assert.equal((await fetch(`${baseUrl}${pngAtt.url}`)).status, 404)

      assert.equal((await reqJson(baseUrl, '/api/history/undo', { method: 'POST' })).status, 200)
      const restored = await fetch(`${baseUrl}${pngAtt.url}`)
      assert.equal(restored.status, 200)
      assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), PNG_1X1)

      // 6. Export attachments ZIP
      const zipRes = await fetch(`${baseUrl}/api/attachments/export.zip`)
      assert.equal(zipRes.status, 200)
      assert.equal(zipRes.headers.get('content-type'), 'application/zip')
      assert.equal(zipRes.headers.get('x-content-type-options'), 'nosniff')
      const zipBytes = new Uint8Array(await zipRes.arrayBuffer())
      // Local file header magic PK\x03\x04
      assert.deepEqual([...zipBytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04])
    })
  })

  it('enforces localhost Origin CSRF guard, APP_ENV=test personal DB refusal, and static dist/ serving with traversal protection', async () => {
    const fixtureDir = mkdtempSync(path.join(os.tmpdir(), 'onelist-dist-test-'))
    const distDir = path.join(fixtureDir, 'dist')
    mkdirSync(path.join(distDir, 'assets'), { recursive: true })
    writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>OneList SPA</body></html>')
    writeFileSync(path.join(distDir, 'assets', 'app.js'), 'console.log("ok")')
    writeFileSync(path.join(fixtureDir, 'secret.txt'), 'TOP_SECRET_OUTSIDE_DIST')

    try {
      await withServer({ distDir, apiKey: 'csrf-bypass-key' }, async ({ baseUrl }) => {
        // CSRF guard blocks non-localhost Origin on mutating /api/* routes
        const blocked = await reqJson(baseUrl, '/api/settings', {
          method: 'PUT',
          headers: { Origin: 'https://evil.example' },
          body: { theme: 'dark' },
        })
        assert.equal(blocked.status, 403)

        // Allows localhost & 127.0.0.1 Origin
        const okLocal = await reqJson(baseUrl, '/api/settings', {
          method: 'PUT',
          headers: { Origin: 'http://localhost:5173' },
          body: { theme: 'dark' },
        })
        assert.equal(okLocal.status, 200)

        // Allows Bearer-authenticated /api/v1/* even with external Origin
        const okBearer = await reqJson(baseUrl, '/api/v1/nodes', {
          method: 'POST',
          headers: {
            Origin: 'https://external-client.example',
            Authorization: 'Bearer csrf-bypass-key',
          },
          body: { text: 'From API client' },
        })
        assert.equal(okBearer.status, 201)

        // Static dist/ serving: index, asset, SPA fallback, and path traversal safety
        const idx = await fetch(`${baseUrl}/`)
        assert.equal(idx.status, 200)
        assert.ok(idx.headers.get('content-type').includes('text/html'))
        assert.ok((await idx.text()).includes('OneList SPA'))

        const asset = await fetch(`${baseUrl}/assets/app.js`)
        assert.equal(asset.status, 200)
        assert.ok(asset.headers.get('content-type').includes('javascript'))
        assert.equal(await asset.text(), 'console.log("ok")')

        const spaFallback = await fetch(`${baseUrl}/node/some-zoom-target`)
        assert.equal(spaFallback.status, 200)
        assert.ok((await spaFallback.text()).includes('OneList SPA'))

        // Path traversal must never leak secret.txt outside distDir
        for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/../../secret.txt']) {
          const trav = await fetch(`${baseUrl}${p}`)
          const body = await trav.text()
          assert.ok(!body.includes('TOP_SECRET_OUTSIDE_DIST'), `Traversal leaked on ${p}`)
        }
      })

      // APP_ENV=test guard MUST refuse to operate on personalDbPath (using a temp fake personal DB path, never touching real data/loomtree.sqlite3!)
      const fakePersonalDb = path.join(fixtureDir, 'fake-personal-loomtree.sqlite3')
      await assert.rejects(
        () =>
          createAppServer({
            appEnv: 'test',
            dbPath: fakePersonalDb,
            personalDbPath: fakePersonalDb,
            skipBootstrap: true,
          }),
        err => err instanceof Error && /test|personal/i.test(err.message),
      )
    } finally {
      rmSync(fixtureDir, { recursive: true, force: true })
    }
  })
})

describe('Public REST API /api/v1/* with Bearer auth', () => {
  it('enforces ONELIST_API_KEY Bearer auth (401/200) and supports CRUD, complete/uncomplete, move, search, and undo', async () => {
    await withServer({ apiKey: 'top-secret-token' }, async ({ baseUrl }) => {
      // Missing / wrong / Basic auth -> 401
      assert.equal((await reqJson(baseUrl, '/api/v1/nodes')).status, 401)
      assert.equal((await reqJson(baseUrl, '/api/v1/nodes', { method: 'POST', body: { text: 'No' } })).status, 401)
      assert.equal((await reqJson(baseUrl, '/api/v1/search?q=test')).status, 401)
      assert.equal(
        (await reqJson(baseUrl, '/api/v1/nodes', { headers: { Authorization: 'Bearer wrong' } })).status,
        401,
      )
      assert.equal(
        (await reqJson(baseUrl, '/api/v1/nodes', { headers: { Authorization: 'Basic dXNlcjpwYXNz' } })).status,
        401,
      )

      const auth = { Authorization: 'Bearer top-secret-token' }

      // Empty root list
      const emptyList = await reqJson(baseUrl, '/api/v1/nodes', { headers: auth })
      assert.equal(emptyList.status, 200)
      assert.deepEqual(emptyList.json, { parentId: 'home', nodes: [] })

      // Create two root nodes (bottom & top)
      const a = await reqJson(baseUrl, '/api/v1/nodes', {
        method: 'POST',
        headers: auth,
        body: { text: 'Project Alpha #work', note: 'Initial', layoutMode: 'todo', completed: false },
      })
      assert.equal(a.status, 201)
      const pidA = a.json.placementId

      const b = await reqJson(baseUrl, '/api/v1/nodes', {
        method: 'POST',
        headers: auth,
        body: { text: 'Inbox First', position: 'top', completed: false },
      })
      assert.equal(b.status, 201)
      const pidB = b.json.placementId

      const listed = await reqJson(baseUrl, '/api/v1/nodes', { headers: auth })
      assert.deepEqual(listed.json.nodes.map(n => n.placementId), [pidB, pidA])

      // Create child under A
      const child = await reqJson(baseUrl, '/api/v1/nodes', {
        method: 'POST',
        headers: auth,
        body: { parentId: pidA, text: 'Milestone 1 #work' },
      })
      assert.equal(child.status, 201)
      const childPid = child.json.placementId

      // GET single node includes children
      const fetchedA = await reqJson(baseUrl, `/api/v1/nodes/${pidA}`, { headers: auth })
      assert.equal(fetchedA.status, 200)
      assert.equal(fetchedA.json.childCount, 1)
      assert.equal(fetchedA.json.children[0].placementId, childPid)

      // PATCH node
      const patched = await reqJson(baseUrl, `/api/v1/nodes/${pidA}`, {
        method: 'PATCH',
        headers: auth,
        body: { text: 'Project Alpha v2 #work', note: 'Updated', layoutMode: 'h1' },
      })
      assert.equal(patched.status, 200)
      assert.equal(patched.json.text, 'Project Alpha v2 #work')
      assert.equal(patched.json.layoutMode, 'h1')

      // POST complete & uncomplete
      const comp = await reqJson(baseUrl, `/api/v1/nodes/${pidB}/complete`, {
        method: 'POST',
        headers: auth,
      })
      assert.equal(comp.status, 200)
      assert.equal(comp.json.completed, true)

      const uncomp = await reqJson(baseUrl, `/api/v1/nodes/${pidB}/uncomplete`, {
        method: 'POST',
        headers: auth,
      })
      assert.equal(uncomp.status, 200)
      assert.equal(uncomp.json.completed, false)

      // POST move (move child under B)
      const moved = await reqJson(baseUrl, `/api/v1/nodes/${childPid}/move`, {
        method: 'POST',
        headers: auth,
        body: { parentId: pidB, position: 'bottom' },
      })
      assert.equal(moved.status, 200)
      assert.equal(moved.json.parentPlacementId, pidB)

      // Search with showCompleted filter
      await reqJson(baseUrl, `/api/v1/nodes/${pidA}/complete`, { method: 'POST', headers: auth })
      const searchAll = await reqJson(baseUrl, '/api/v1/search?q=%23work', { headers: auth })
      assert.equal(searchAll.status, 200)
      assert.equal(searchAll.json.total, 2)

      const searchOpen = await reqJson(baseUrl, '/api/v1/search?q=%23work&showCompleted=false', { headers: auth })
      assert.equal(searchOpen.status, 200)
      assert.equal(searchOpen.json.total, 1)
      assert.equal(searchOpen.json.results[0].placementId, childPid)

      // DELETE child + undo restore
      const del = await reqJson(baseUrl, `/api/v1/nodes/${childPid}`, { method: 'DELETE', headers: auth })
      assert.equal(del.status, 200)
      assert.deepEqual(del.json, { ok: true, placementId: childPid })
      assert.equal((await reqJson(baseUrl, `/api/v1/nodes/${childPid}`, { headers: auth })).status, 404)

      assert.equal((await reqJson(baseUrl, '/api/history/undo', { method: 'POST' })).status, 200)
      assert.equal((await reqJson(baseUrl, `/api/v1/nodes/${childPid}`, { headers: auth })).status, 200)

      // Error contracts: 400 on root mutation, 404 on missing & /api/v1/test/*
      assert.equal((await reqJson(baseUrl, '/api/v1/nodes/home', { method: 'PATCH', headers: auth, body: { text: 'x' } })).status, 400)
      assert.equal((await reqJson(baseUrl, '/api/v1/nodes/home', { method: 'DELETE', headers: auth })).status, 400)
      assert.equal((await reqJson(baseUrl, '/api/v1/nodes/missing', { headers: auth })).status, 404)
      assert.equal((await reqJson(baseUrl, '/api/v1/test/reset', { method: 'POST', headers: auth })).status, 404)
    })
  })
})

describe('MCP JSON-RPC 2.0 server (server/mcp.ts)', () => {
  it('handles initialize, notifications, ping, tools/list, all 7 tools/call, error codes, and APP_ENV=test guard', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'onelist-mcp-test-'))
    const dbPath = path.join(dir, 'mcp.sqlite3')
    const ctx = { dbPath, env: { APP_ENV: 'test', LOOMTREE_DB: dbPath } }

    try {
      // 1. initialize
      const init = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, ctx)
      assert.equal(init.result.protocolVersion, MCP_PROTOCOL_VERSION)
      assert.equal(init.result.serverInfo.name, 'onelist-mcp')
      assert.deepEqual(init.result.capabilities, { tools: {} })

      // 2. notification returns null
      const notif = await handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx)
      assert.equal(notif, null)

      // 3. ping
      const ping = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'ping' }, ctx)
      assert.deepEqual(ping.result, {})

      // 4. tools/list exposes all 7 tools
      const listed = await handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, ctx)
      assert.equal(listed.result.tools.length, 7)
      assert.deepEqual(
        listed.result.tools.map(t => t.name),
        ['list_nodes', 'get_node', 'search_nodes', 'create_node', 'update_node', 'complete_node', 'delete_node'],
      )
      assert.equal(TOOL_DEFINITIONS.length, 7)

      async function callTool(id, name, args) {
        const resp = await handleMcpRequest(
          { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
          ctx,
        )
        assert.ok(resp && 'result' in resp, `Unexpected MCP response for ${name}`)
        return {
          isError: resp.result.isError,
          text: resp.result.content[0].text,
          data: resp.result.isError ? null : JSON.parse(resp.result.content[0].text),
        }
      }

      // 5. All 7 tools end-to-end
      const created = await callTool(10, 'create_node', {
        text: 'MCP Task #agent',
        note: 'Created via MCP',
        layoutMode: 'todo',
      })
      assert.equal(created.isError, false)
      const pid = created.data.placementId
      assert.equal(created.data.text, 'MCP Task #agent')

      const listRes = await callTool(11, 'list_nodes', {})
      assert.equal(listRes.isError, false)
      assert.equal(listRes.data.nodes.length, 1)
      assert.equal(listRes.data.nodes[0].placementId, pid)

      const getRes = await callTool(12, 'get_node', { placementId: pid })
      assert.equal(getRes.isError, false)
      assert.equal(getRes.data.note, 'Created via MCP')

      const updRes = await callTool(13, 'update_node', {
        placementId: pid,
        text: 'MCP Task Updated #agent',
      })
      assert.equal(updRes.isError, false)
      assert.equal(updRes.data.text, 'MCP Task Updated #agent')

      const compRes = await callTool(14, 'complete_node', { placementId: pid, completed: true })
      assert.equal(compRes.isError, false)
      assert.equal(compRes.data.completed, true)

      const searchRes = await callTool(15, 'search_nodes', { query: '#agent', showCompleted: true })
      assert.equal(searchRes.isError, false)
      assert.equal(searchRes.data.total, 1)
      assert.equal(searchRes.data.results[0].placementId, pid)

      const delRes = await callTool(16, 'delete_node', { placementId: pid })
      assert.equal(delRes.isError, false)
      assert.deepEqual(delRes.data, { ok: true, placementId: pid })

      // Tool-level error returns isError: true
      const missingRes = await callTool(17, 'get_node', { placementId: 'nonexistent' })
      assert.equal(missingRes.isError, true)

      // 6. JSON-RPC error codes: -32600, -32601, -32602
      const badReq = await handleMcpRequest({ jsonrpc: '1.0', id: 20, method: 'ping' }, ctx)
      assert.equal(badReq.error.code, -32600)

      const badMethod = await handleMcpRequest({ jsonrpc: '2.0', id: 21, method: 'nope/unknown' }, ctx)
      assert.equal(badMethod.error.code, -32601)

      const badTool = await handleMcpRequest(
        { jsonrpc: '2.0', id: 22, method: 'tools/call', params: { name: 'no_such_tool', arguments: {} } },
        ctx,
      )
      assert.equal(badTool.error.code, -32602)

      // 7. Stdio -32700 parse error check via real child process
      const stdioOutput = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['server/mcp.ts'], {
          env: { ...process.env, APP_ENV: 'test', LOOMTREE_DB: dbPath },
          stdio: ['pipe', 'pipe', 'pipe'],
        })
        let stdout = ''
        child.stdout.on('data', chunk => {
          stdout += chunk.toString('utf8')
        })
        child.on('error', reject)
        child.on('close', () => resolve(stdout.trim()))
        child.stdin.write('{not valid json\n')
        child.stdin.end()
      })
      const parsedErr = JSON.parse(stdioOutput)
      assert.equal(parsedErr.error.code, -32700)

      // 8. APP_ENV=test personal DB guard refuses PERSONAL_DATABASE (never touches disk)
      assert.throws(
        () => resolveMcpDbPath({ dbPath: PERSONAL_DATABASE, env: { APP_ENV: 'test' } }),
        /personal|test/i,
      )
      assert.throws(
        () => resolveMcpDbPath({ env: { APP_ENV: 'test' } }),
        /personal|test/i,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
