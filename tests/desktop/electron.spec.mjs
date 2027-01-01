/**
 * Packaged-app E2E verification for OneList Desktop (macOS first).
 *
 * Launches the actual built application binary with Playwright's `_electron`
 * against an isolated temporary `userData` directory. Never touches the
 * developer's personal database or `~/Library/Application Support/OneList`.
 *
 * Prerequisite: `npm run desktop:pack` (or `npm run desktop:dist`).
 */

import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { _electron as electron } from 'playwright'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const IS_MAC = process.platform === 'darwin'
const MOD = IS_MAC ? 'Meta' : 'Control'

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

function resolveExecutable() {
  const candidates = []
  if (process.env.ONELIST_DESKTOP_EXECUTABLE) candidates.push(path.resolve(process.env.ONELIST_DESKTOP_EXECUTABLE))
  if (IS_MAC) {
    candidates.push(path.join(ROOT, 'release', 'mac-arm64', 'OneList.app', 'Contents', 'MacOS', 'OneList'))
    candidates.push(path.join(ROOT, 'release', 'mac', 'OneList.app', 'Contents', 'MacOS', 'OneList'))
    candidates.push(path.join(ROOT, 'release', 'mac-x64', 'OneList.app', 'Contents', 'MacOS', 'OneList'))
  } else if (process.platform === 'win32') {
    candidates.push(path.join(ROOT, 'release', 'win-unpacked', 'OneList.exe'))
  } else {
    candidates.push(path.join(ROOT, 'release', 'linux-unpacked', 'onelist'))
    candidates.push(path.join(ROOT, 'release', 'linux-unpacked', 'OneList'))
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(
    `Packaged OneList binary not found. Run "npm run desktop:pack" first. Looked in: ${candidates.join(', ')}`,
  )
}

async function waitFor(kind, fn, timeout = 8000) {
  const deadline = Date.now() + timeout
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for ${kind}${lastError ? `: ${lastError.message}` : ''}`)
}

async function closeApp(app) {
  const proc = app.process()
  const exitPromise = new Promise((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      resolve({ code: proc.exitCode, signal: proc.signalCode })
      return
    }
    proc.once('exit', (code, signal) => resolve({ code, signal }))
  })
  await app.close()
  return Promise.race([
    exitPromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('App did not exit within 10s')), 10_000)),
  ])
}

function isProcessAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function listDownloads(downloadDir) {
  if (!existsSync(downloadDir)) return []
  return readdir(downloadDir)
}

async function waitForDownload(downloadDir, filename, timeout = 8000) {
  const filePath = path.join(downloadDir, filename)
  await waitFor(`download ${filename}`, async () => {
    if (!existsSync(filePath)) return false
    const info = statSync(filePath)
    return info.isFile() && info.size > 0
  }, timeout)
  return filePath
}

test('Packaged OneList desktop app end-to-end', { timeout: 180_000 }, async (t) => {
  const executablePath = resolveExecutable()
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'onelist-desktop-e2e-'))
  const userDataDir = path.join(tempRoot, 'userData')
  const downloadDir = path.join(tempRoot, 'downloads')
  const dbPath = path.join(userDataDir, 'loomtree.sqlite3')
  const uploadsDir = path.join(userDataDir, 'loomtree_uploads')

  let app = null
  let page = null
  let appOrigin = ''
  let appPid = null
  const pageErrors = []
  const consoleErrors = []

  async function launch() {
    const instance = await electron.launch({
      executablePath,
      args: [`--user-data-dir=${userDataDir}`],
      env: {
        ...process.env,
        LOOMTREE_DB: dbPath,
        ONELIST_DOWNLOAD_DIR: downloadDir,
        ONELIST_SKIP_PROTOCOL_REGISTRATION: '1',
      },
      timeout: 30_000,
    })
    const window = await instance.firstWindow({ timeout: 30_000 })
    window.on('pageerror', (error) => pageErrors.push(error.message))
    window.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    await window.waitForSelector('[data-testid="outliner-root"]', { timeout: 30_000 })
    app = instance
    page = window
    appPid = instance.process().pid ?? null
    appOrigin = new URL(window.url()).origin
    return { app: instance, page: window }
  }

  const rowWithText = (text) => page.locator('[data-testid="node-row"]').filter({ hasText: text }).first()
  const rootId = () => page.getAttribute('[data-testid="outliner-root"]', 'data-root-placement-id')

  try {
    await t.test('cold start, offline bootstrap, fonts, and preload bridge', async () => {
      await launch()

      assert.equal(await page.title(), 'OneList')
      assert.equal(await rootId(), 'home')

      const fontState = await page.evaluate(async () => {
        await document.fonts.load('16px "Inter Variable"', 'Welcome to OneList')
        await document.fonts.ready
        const loaded = [...document.fonts].some(
          face => face.family.includes('Inter Variable') && face.status === 'loaded',
        )
        return {
          loaded,
          check: document.fonts.check('16px "Inter Variable"', 'Welcome to OneList'),
        }
      })
      assert.equal(fontState.loaded, true, 'Inter Variable webfont should load locally')
      assert.equal(fontState.check, true, 'Inter Variable should be usable for 16px text')

      await rowWithText('Welcome to OneList').waitFor({ state: 'visible' })
      await rowWithText('Node Types').waitFor({ state: 'visible' })
      await rowWithText('Project Board').waitFor({ state: 'visible' })

      const workspace = await page.evaluate(async () => {
        const response = await fetch('/api/workspace')
        if (!response.ok) throw new Error(`workspace fetch failed: ${response.status}`)
        return response.json()
      })
      assert.equal(workspace.nodes.length, 44, 'bootstrap workspace should seed 44 nodes')
      assert.equal(workspace.rootPlacementId, 'home')

      const bridge = await page.evaluate(() => ({
        present: Boolean(window.onelistDesktop),
        platform: window.onelistDesktop?.platform,
        version: window.onelistDesktop?.version,
        hasOpenDataFolder: typeof window.onelistDesktop?.openDataFolder === 'function',
      }))
      assert.equal(bridge.present, true)
      assert.equal(bridge.platform, process.platform)
      assert.equal(bridge.version, '0.0.3')
      assert.equal(bridge.hasOpenDataFolder, true)

      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
    })

    await t.test('data persistence across a full restart with clean WAL checkpoint', async () => {
      const leaf = rowWithText('Paragraph block for longer notes without a permanent bullet.')
      await leaf.locator('[data-testid="node-content"]').click()
      await leaf.locator('[data-testid="node-content"]').evaluate((element) => {
        const el = element
        el.focus()
        const range = document.createRange()
        range.selectNodeContents(el)
        range.collapse(false)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
      })
      await page.keyboard.press('Enter')
      await page.keyboard.type('Desktop persistence check')
      await page.keyboard.type(' v2')

      const created = rowWithText('Desktop persistence check v2')
      await created.waitFor({ state: 'visible' })
      assert.equal(await created.locator('[data-testid="node-content"]').textContent(), 'Desktop persistence check v2')

      await created.getByTestId('mirror-menu-button').click()
      await created.getByTestId('row-menu-todo').click()
      await waitFor('todo layout', async () => (await created.getAttribute('data-node-type')) === 'todo')

      await created.getByTestId('todo-checkbox').click()
      await waitFor('todo completion', async () => (await created.getByTestId('todo-checkbox').getAttribute('aria-checked')) === 'true')
      assert.match((await created.getAttribute('class')) ?? '', /\bdone\b/)

      const firstClose = await closeApp(app)
      app = null
      page = null
      assert.equal(firstClose.code, 0, 'packaged app should quit with exit code 0')
      assert.equal(firstClose.signal, null)
      assert.equal(isProcessAlive(appPid), false, 'first app process should have exited')

      assert.equal(existsSync(dbPath), true, 'SQLite database should exist in isolated userData')
      const walPath = `${dbPath}-wal`
      if (existsSync(walPath)) {
        assert.equal(statSync(walPath).size, 0, 'WAL should be cleanly truncated on quit')
      }
      const shmPath = `${dbPath}-shm`
      if (existsSync(shmPath)) {
        assert.equal(statSync(shmPath).size, 0, 'SHM should be released on quit')
      }

      await launch()
      const persisted = rowWithText('Desktop persistence check v2')
      await persisted.waitFor({ state: 'visible' })
      assert.equal(await persisted.locator('[data-testid="node-content"]').textContent(), 'Desktop persistence check v2')
      assert.equal(await persisted.getAttribute('data-node-type'), 'todo')
      assert.match((await persisted.getAttribute('class')) ?? '', /\bdone\b/)
      assert.equal(await persisted.getByTestId('todo-checkbox').getAttribute('aria-checked'), 'true')
    })

    await t.test('macOS shortcuts: zoom in/out (⌘. / ⌘,), jump (⌘K), bold/undo (⌘B / ⌘Z), sidebar (Ctrl+L)', async () => {
      const homeRoot = await rootId()
      const welcome = rowWithText('Welcome to OneList')
      const welcomeId = await welcome.getAttribute('data-placement-id')
      assert.ok(welcomeId)
      await welcome.locator('[data-testid="node-content"]').click()

      await page.keyboard.press(`${MOD}+.`)
      await waitFor('zoom in', async () => (await rootId()) === welcomeId)

      // ⌘, must reach the renderer (Zoom out) instead of opening Electron Preferences.
      await page.keyboard.press(`${MOD}+,`)
      await waitFor('zoom out to Home', async () => (await rootId()) === homeRoot)

      await page.keyboard.press(`${MOD}+k`)
      const jump = page.getByTestId('quick-jump')
      await jump.waitFor({ state: 'visible' })
      await page.getByTestId('quick-jump-input').waitFor({ state: 'visible' })
      await page.keyboard.press('Escape')
      await jump.waitFor({ state: 'detached' })

      const welcomeContent = welcome.locator('[data-testid="node-content"]')
      await welcomeContent.click()
      await welcomeContent.evaluate((element) => {
        const el = element
        el.focus()
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        const textNode = walker.nextNode()
        if (!textNode) return
        const range = document.createRange()
        range.setStart(textNode, 0)
        range.setEnd(textNode, 7)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
      })
      await page.keyboard.press(`${MOD}+b`)
      await waitFor('bold mark', async () => (await welcome.locator('.rich-preview b').allTextContents()).includes('Welcome'))
      await page.keyboard.press(`${MOD}+z`)
      await waitFor('undo bold mark', async () => (await welcome.locator('.rich-preview b').count()) === 0)

      const appRoot = page.locator('div.app').first()
      const before = await appRoot.getAttribute('class')
      await page.keyboard.press('Control+l')
      await waitFor('sidebar toggle', async () => (await appRoot.getAttribute('class')) !== before)
      await page.keyboard.press('Control+l')
      await waitFor('sidebar restore', async () => (await appRoot.getAttribute('class')) === before)

      const footerStats = await page.evaluate(async () => {
        const info = await window.onelistDesktop
        return info?.platform
      })
      assert.equal(footerStats, process.platform)
    })

    await t.test('native menu: Settings opens in-app modal and Open Data Folder locates the isolated DB', async () => {
      const clickedSettings = await app.evaluate(({ Menu }) => {
        const appMenu = Menu.getApplicationMenu()
        const top = appMenu?.items.find(item => item.label === 'OneList')
        const item = top?.submenu?.items.find(entry => entry.label === 'Settings…')
        if (!item || typeof item.click !== 'function') return false
        item.click()
        return true
      })
      assert.equal(clickedSettings, true, 'OneList → Settings… menu item should exist')

      const settingsDialog = page.getByRole('dialog', { name: 'Settings' })
      await settingsDialog.waitFor({ state: 'visible' })
      await page.keyboard.press('Escape')
      await settingsDialog.waitFor({ state: 'detached' })

      const stubbed = await app.evaluate(({ shell }) => {
        globalThis.__shownItems = []
        try {
          shell.showItemInFolder = (target) => {
            globalThis.__shownItems.push(String(target))
          }
          return true
        } catch {
          return false
        }
      })
      assert.equal(stubbed, true)

      const clickedOpen = await app.evaluate(({ Menu }) => {
        const appMenu = Menu.getApplicationMenu()
        const file = appMenu?.items.find(item => item.label === 'File')
        const item = file?.submenu?.items.find(entry => entry.label === 'Open Data Folder…')
        if (!item || typeof item.click !== 'function') return false
        item.click()
        return true
      })
      assert.equal(clickedOpen, true, 'File → Open Data Folder… menu item should exist')
      await waitFor('showItemInFolder(dbPath)', async () => {
        const shown = await app.evaluate(() => globalThis.__shownItems ?? [])
        return Array.isArray(shown) && shown.includes(dbPath)
      })
    })

    await t.test('attachments upload and OPML / bulk ZIP exports download', async () => {
      const leaf = rowWithText('Paragraph block for longer notes without a permanent bullet.')
      await leaf.getByTestId('mirror-menu-button').click()
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        leaf.getByTestId('upload-file-menu-button').click(),
      ])
      await chooser.setFiles({
        name: 'desktop-probe.png',
        mimeType: 'image/png',
        buffer: PNG_1X1,
      })

      const preview = leaf.getByTestId('file-preview')
      await preview.waitFor({ state: 'visible' })
      const image = preview.getByTestId('attachment-image')
      await image.waitFor({ state: 'visible' })
      assert.equal(await image.getAttribute('alt'), 'desktop-probe.png')

      const uploadFiles = await waitFor('attachment blob on disk', async () => {
        if (!existsSync(uploadsDir)) return null
        const entries = await readdir(uploadsDir)
        const match = entries.find(entry => entry.endsWith('desktop-probe.png'))
        return match ? entries : null
      })
      const blobInfo = statSync(path.join(uploadsDir, uploadFiles.find(entry => entry.endsWith('desktop-probe.png'))))
      assert.ok(blobInfo.size > 0, 'uploaded blob should be stored in userData/loomtree_uploads')

      await page.getByTestId('more-menu-button').click()
      await page.getByTestId('more-menu-interchange').click()
      const dialog = page.getByRole('dialog', { name: 'Import and export' })
      await dialog.waitFor({ state: 'visible' })

      await page.getByTestId('export-opml-download').click()
      const opmlPath = await waitForDownload(downloadDir, 'LoomTree.opml')
      const opmlText = await readFile(opmlPath, 'utf8')
      assert.match(opmlText, /<opml/)
      assert.match(opmlText, /Welcome to OneList/)

      await page.getByTestId('export-attachments-zip').click()
      const zipPath = await waitForDownload(downloadDir, 'onelist-attachments.zip')
      const zipBytes = await readFile(zipPath)
      assert.ok(zipBytes.length > 100, 'ZIP export should include the uploaded attachment')
      assert.equal(zipBytes.subarray(0, 4).toString('hex'), '504b0304', 'ZIP should start with a local file header')
      assert.equal(zipBytes.includes(Buffer.from('desktop-probe.png')), true, 'ZIP should contain the uploaded filename')

      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })

      const downloadedNames = await listDownloads(downloadDir)
      assert.ok(downloadedNames.includes('LoomTree.opml'))
      assert.ok(downloadedNames.includes('onelist-attachments.zip'))
    })

    await t.test('external links stay out of the window and onelist:// deep links zoom to the node', async () => {
      const stub = await app.evaluate(({ shell }) => {
        globalThis.__openedExternal = []
        try {
          shell.openExternal = async (url) => {
            globalThis.__openedExternal.push(String(url))
          }
          return 'stubbed'
        } catch (error) {
          return `failed: ${String(error)}`
        }
      })
      assert.equal(stub, 'stubbed')

      const external = page.locator('.rich-preview .external-link[href="https://example.com"]').first()
      await external.waitFor({ state: 'visible' })
      await external.scrollIntoViewIfNeeded()
      const beforeUrl = page.url()
      await external.click({ force: true })
      await waitFor('external link handoff', async () => {
        const opened = await app.evaluate(() => globalThis.__openedExternal ?? [])
        return Array.isArray(opened) && opened.some(url => url.startsWith('https://example.com'))
      })
      assert.equal(page.url(), beforeUrl, 'external link must not navigate the app window')
      assert.equal(app.windows().length, 1, 'external link must not open a second Electron window')

      await app.evaluate(({ app: electronApp }) => {
        electronApp.emit('open-url', { preventDefault() {} }, 'onelist://node/p00000000002')
      })
      await waitFor('deep link navigation', async () => (await rootId()) === 'p00000000002')
      assert.equal(await page.locator('h1').first().textContent(), 'Project Board')
    })

    await t.test('clean exit with closed localhost server and zero renderer errors', async () => {
      const pid = appPid
      const closed = await closeApp(app)
      app = null
      page = null
      assert.equal(closed.code, 0, 'packaged app should exit cleanly with code 0')
      assert.equal(closed.signal, null)

      assert.equal(isProcessAlive(pid), false, 'no lingering packaged app process')

      let serverStillUp = false
      try {
        const response = await fetch(`${appOrigin}/api/health`, { signal: AbortSignal.timeout(1500) })
        serverStillUp = response.ok
      } catch {
        serverStillUp = false
      }
      assert.equal(serverStillUp, false, 'ephemeral localhost server should be closed after quit')

      assert.deepEqual(pageErrors, [], 'no uncaught page errors during the desktop session')
      assert.deepEqual(consoleErrors, [], 'no console errors during the desktop session')
    })
  } finally {
    if (app) {
      await closeApp(app).catch(() => undefined)
    }
    await rm(tempRoot, { recursive: true, force: true })
  }
})
