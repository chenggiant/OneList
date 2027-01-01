import { app, BrowserWindow, dialog, ipcMain, Menu, screen, session, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createAppServer, type AppServerInstance } from '../server/http.ts'
import { buildAppMenu } from './menu.ts'

const APP_NAME = 'OneList'
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))

interface SavedWindowState {
  x?: number
  y?: number
  width: number
  height: number
  isMaximized: boolean
}

function resolveUserDataDir(argv: string[]): string {
  const fromArg = (() => {
    for (let i = 0; i < argv.length; i += 1) {
      const arg = argv[i]
      if (arg === '--user-data-dir' && argv[i + 1]) return argv[i + 1]
      if (arg.startsWith('--user-data-dir=')) return arg.slice('--user-data-dir='.length)
    }
    return null
  })()
  if (fromArg && fromArg.trim()) return path.resolve(fromArg)
  if (process.env.ONELIST_USER_DATA && process.env.ONELIST_USER_DATA.trim()) {
    return path.resolve(process.env.ONELIST_USER_DATA)
  }
  return path.join(app.getPath('appData'), APP_NAME)
}

app.setName(APP_NAME)
const userDataDir = resolveUserDataDir(process.argv)
mkdirSync(userDataDir, { recursive: true })
app.setPath('userData', userDataDir)
app.setPath('sessionData', userDataDir)

const dbPath = process.env.LOOMTREE_DB && process.env.LOOMTREE_DB.trim()
  ? path.resolve(process.env.LOOMTREE_DB)
  : path.join(app.getPath('userData'), 'loomtree.sqlite3')
const windowStatePath = path.join(app.getPath('userData'), 'window-state.json')

let mainWindow: BrowserWindow | null = null
let serverInstance: AppServerInstance | null = null
let appOrigin = ''
let pendingDeepLinkId: string | null = null
let saveTimer: NodeJS.Timeout | null = null
let closingServer = false
let serverClosed = false

function parseDeepLinkId(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol.toLowerCase() !== 'onelist:') return null

  let candidate = ''
  if (url.hostname.toLowerCase() === 'node') {
    candidate = url.pathname.replace(/^\/+/, '')
  } else if (url.hash) {
    const match = /^#\/([^/?#\s]+)$/.exec(url.hash)
    if (match) candidate = match[1]
  }
  if (!candidate) return null
  try {
    candidate = decodeURIComponent(candidate)
  } catch {
    // Keep the raw segment when it is not valid percent-encoding.
  }
  return /^[A-Za-z0-9_-]+$/.test(candidate) ? candidate : null
}

function findDeepLink(argv: string[]): string | null {
  return argv.find(arg => /^onelist:\/\//i.test(arg)) ?? null
}

function applyHash(target: BrowserWindow, placementId: string): void {
  const hash = '#/' + encodeURIComponent(placementId)
  void target.webContents
    .executeJavaScript(`window.location.hash = ${JSON.stringify(hash)}`, true)
    .catch(() => undefined)
}

function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function navigateToPlacement(placementId: string, fromDeepLink = true): void {
  if (!/^[A-Za-z0-9_-]+$/.test(placementId)) return
  if (fromDeepLink) pendingDeepLinkId = null

  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingDeepLinkId = placementId
    return
  }
  if (mainWindow.webContents.isLoading()) {
    pendingDeepLinkId = placementId
    return
  }
  applyHash(mainWindow, placementId)
  focusMainWindow()
}

function handleDeepLink(raw: string): void {
  const placementId = parseDeepLinkId(raw)
  if (!placementId) return
  navigateToPlacement(placementId)
}

function openExternalUrl(raw: string): void {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
    void shell.openExternal(parsed.toString())
  } else if (parsed.protocol === 'onelist:') {
    handleDeepLink(raw)
  }
}

function isAppUrl(raw: string): boolean {
  if (!appOrigin) return false
  try {
    return new URL(raw).origin === appOrigin
  } catch {
    return false
  }
}

function loadWindowState(): SavedWindowState {
  const fallback: SavedWindowState = { width: 1280, height: 840, isMaximized: false }
  if (!existsSync(windowStatePath)) return fallback
  try {
    const raw = JSON.parse(readFileSync(windowStatePath, 'utf8')) as Record<string, unknown>
    const width = Math.max(720, Number.isFinite(Number(raw.width)) ? Number(raw.width) : 1280)
    const height = Math.max(500, Number.isFinite(Number(raw.height)) ? Number(raw.height) : 840)
    let x = Number.isFinite(Number(raw.x)) && raw.x !== null && raw.x !== undefined ? Number(raw.x) : undefined
    let y = Number.isFinite(Number(raw.y)) && raw.y !== null && raw.y !== undefined ? Number(raw.y) : undefined
    if (x !== undefined && y !== undefined) {
      const visible = screen.getAllDisplays().some((display) => {
        const area = display.workArea
        const overlapX = Math.min(x! + width, area.x + area.width) - Math.max(x!, area.x)
        const overlapY = Math.min(y! + height, area.y + area.height) - Math.max(y!, area.y)
        return overlapX >= 100 && overlapY >= 100
      })
      if (!visible) {
        x = undefined
        y = undefined
      }
    }
    return { x, y, width, height, isMaximized: raw.isMaximized === true }
  } catch {
    return fallback
  }
}

function writeWindowState(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  try {
    const bounds = win.getNormalBounds()
    mkdirSync(userDataDir, { recursive: true })
    const state: SavedWindowState = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      isMaximized: win.isMaximized(),
    }
    writeFileSync(windowStatePath, JSON.stringify(state, null, 2), 'utf8')
  } catch {
    // Window state persistence is best-effort.
  }
}

function scheduleWindowStateSave(win: BrowserWindow): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    writeWindowState(win)
  }, 250)
  saveTimer.unref?.()
}

async function createMainWindow(): Promise<void> {
  const state = loadWindowState()
  const win = new BrowserWindow({
    ...(state.x !== undefined && state.y !== undefined ? { x: state.x, y: state.y } : {}),
    width: state.width,
    height: state.height,
    minWidth: 720,
    minHeight: 500,
    title: APP_NAME,
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      preload: path.join(MODULE_DIR, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  })
  mainWindow = win

  if (state.isMaximized) win.maximize()
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show()
  })

  win.on('move', () => scheduleWindowStateSave(win))
  win.on('resize', () => scheduleWindowStateSave(win))
  win.on('maximize', () => scheduleWindowStateSave(win))
  win.on('unmaximize', () => scheduleWindowStateSave(win))
  win.on('close', () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    writeWindowState(win)
  })
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url)
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url)) return
    event.preventDefault()
    openExternalUrl(url)
  })

  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })

  win.webContents.on('did-finish-load', () => {
    if (!pendingDeepLinkId || !mainWindow || mainWindow.isDestroyed()) return
    const target = pendingDeepLinkId
    pendingDeepLinkId = null
    applyHash(mainWindow, target)
    focusMainWindow()
  })

  try {
    await win.loadURL(`${appOrigin}/`)
  } catch (error) {
    if (!win.isDestroyed()) {
      dialog.showErrorBox(
        'OneList failed to load',
        error instanceof Error ? error.message : String(error),
      )
    }
  }
}

async function openDataFolder(): Promise<void> {
  const folder = path.dirname(dbPath)
  mkdirSync(folder, { recursive: true })
  if (existsSync(dbPath)) {
    shell.showItemInFolder(dbPath)
  } else {
    await shell.openPath(folder)
  }
}

function downloadsDirectory(): string {
  const override = process.env.ONELIST_DOWNLOAD_DIR
  if (override && override.trim()) return path.resolve(override)
  return app.getPath('downloads')
}

function uniqueDownloadPath(directory: string, filename: string): string {
  const safeName = path.basename(filename).replace(/[\\/\0]/g, '_').trim() || 'download'
  const direct = path.join(directory, safeName)
  if (!existsSync(direct)) return direct
  const ext = path.extname(safeName)
  const stem = ext ? safeName.slice(0, -ext.length) : safeName
  for (let index = 1; index < 10_000; index += 1) {
    const candidate = path.join(directory, `${stem} (${index})${ext}`)
    if (!existsSync(candidate)) return candidate
  }
  return path.join(directory, `${stem}-${Date.now()}${ext}`)
}

function configureDownloads(): void {
  session.defaultSession.on('will-download', (_event, item) => {
    try {
      const directory = downloadsDirectory()
      mkdirSync(directory, { recursive: true })
      item.setSavePath(uniqueDownloadPath(directory, item.getFilename()))
    } catch (error) {
      console.error('[onelist] Failed to prepare download path:', error)
    }
  })
}

function openSettings(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.webContents.isLoading()) return
  mainWindow.webContents.send('onelist:open-settings')
  focusMainWindow()
}

function registerProtocolClient(): void {
  if (process.env.ONELIST_SKIP_PROTOCOL_REGISTRATION === '1') return
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient('onelist', process.execPath, [path.resolve(process.argv[1])])
    }
  } else {
    app.setAsDefaultProtocolClient('onelist')
  }
}

function listenServer(server: AppServerInstance): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.server.off('error', onError)
      resolve()
    }
    server.server.once('error', onError)
    server.server.once('listening', onListening)
    server.server.listen(0, '127.0.0.1')
  })
}

async function startDesktop(): Promise<void> {
  registerProtocolClient()

  const startupLink = findDeepLink(process.argv)
  if (startupLink) handleDeepLink(startupLink)

  const appRoot = app.isPackaged ? app.getAppPath() : path.resolve(MODULE_DIR, '..')
  const distDir = path.join(appRoot, 'dist')
  const bootstrapDir = app.isPackaged
    ? path.join(process.resourcesPath, 'bootstrap')
    : path.join(appRoot, 'bootstrap')

  try {
    const server = await createAppServer({
      rootDir: appRoot,
      dbPath,
      distDir,
      bootstrapDir,
      host: '127.0.0.1',
      port: 0,
      appEnv: app.isPackaged ? 'production' : 'development',
      forceBootstrap: true,
    })
    serverInstance = server
    await listenServer(server)
    appOrigin = server.url()
    if (server.bootstrapSeeded) {
      console.log(`[onelist] Seeded bootstrap workspace into ${server.config.dbPath}`)
    }
    console.log(`[onelist] Desktop server listening on ${appOrigin}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    dialog.showErrorBox('OneList failed to start', message)
    app.exit(1)
    return
  }

  ipcMain.handle('onelist:open-data-folder', () => openDataFolder())
  configureDownloads()

  Menu.setApplicationMenu(buildAppMenu({
    openDataFolder: () => { void openDataFolder() },
    openSettings,
    isDev: !app.isPackaged,
  }))

  await createMainWindow()
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const link = findDeepLink(argv)
    if (link) handleDeepLink(link)
    focusMainWindow()
  })

  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleDeepLink(url)
  })

  app.whenReady().then(startDesktop).catch((error) => {
    dialog.showErrorBox('OneList failed to start', error instanceof Error ? error.message : String(error))
    app.exit(1)
  })

  app.on('activate', () => {
    if (!mainWindow && serverInstance && appOrigin) {
      void createMainWindow()
    } else {
      focusMainWindow()
    }
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', (event) => {
    if (serverClosed) return
    if (!serverInstance) {
      serverClosed = true
      return
    }
    event.preventDefault()
    if (closingServer) return
    closingServer = true
    void shutdownDesktopServer()
  })
}

async function shutdownDesktopServer(): Promise<void> {
  // Close windows first so the renderer can flush pending keepalive edits
  // while the local HTTP server and SQLite connection are still alive.
  const windows = BrowserWindow.getAllWindows()
  for (const win of windows) {
    if (!win.isDestroyed()) win.close()
  }
  const deadline = Date.now() + 1500
  while (BrowserWindow.getAllWindows().some(win => !win.isDestroyed()) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  // Give keepalive requests a brief moment to reach the local server.
  await new Promise(resolve => setTimeout(resolve, 150))

  const server = serverInstance
  if (server) {
    try {
      await server.close()
    } catch (error) {
      console.error('[onelist] Failed to close desktop server cleanly:', error)
    }
    serverInstance = null
  }
  serverClosed = true
  app.quit()
}
