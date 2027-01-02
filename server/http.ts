/** Node 26 HTTP server for OneList. */

import { existsSync } from 'node:fs'
import { readFile, rm, stat } from 'node:fs/promises'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

import { listAllBacklinks, listBacklinksForTarget } from '../core/backlinks.ts'
import { CoreError, type HttpFetcher } from '../core/driver.ts'
import {
  executeCommand,
  getWorkspaceSnapshot,
  resetWorkspace,
  seedTree,
  type SeedNodeInput,
} from '../core/graph.ts'
import { applyRedo, applyUndo, DEFAULT_MAX_HISTORY } from '../core/history.ts'
import {
  exportAttachmentsZip,
  exportHtml,
  exportMarkdown,
  exportOpml,
  exportPlainText,
  exportWorkspace,
  importMarkdown,
  importOpml,
  importPlain,
  MAX_IMPORT_BYTES,
  seedBootstrapIfEmpty,
} from '../core/interchange.ts'
import { fetchLinkTitle, type ResolveHostFn } from '../core/linkTitle.ts'
import { migrate } from '../core/migration.ts'
import {
  createShortcut,
  createStarred,
  deleteAttachment,
  deleteShortcut,
  deleteStarred,
  getAttachmentContent,
  getFoundDates,
  getSettings,
  getTagColors,
  listAttachments,
  listShortcuts,
  listStarred,
  listTags,
  MAX_ATTACHMENT_BYTES,
  MAX_JSON_ATTACHMENT_BODY_BYTES,
  publicCompleteNode,
  publicCreateNode,
  publicDeleteNode,
  publicGetNode,
  publicListNodes,
  publicMoveNode,
  publicSearchNodes,
  publicUncompleteNode,
  publicUpdateNode,
  renameStarred,
  renameTagGlobal,
  reorderStarred,
  searchWorkspace,
  setTagColor,
  updateAttachmentWidth,
  updateSettings,
  updateShortcut,
  uploadAttachment,
  verifyApiToken,
} from '../core/workspaceMeta.ts'
import {
  FsBlobStore,
  NodeHttpFetcher,
  openDatabase,
  type NodeSqliteDriver,
} from './sqliteDriver.ts'

export const APP_VERSION = '0.0.4'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ROOT_DIR = path.resolve(MODULE_DIR, '..')

const LOCALHOST_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const MAX_DEFAULT_JSON_BYTES = 16 * 1024 * 1024
const MAX_COMMAND_JSON_BYTES = 32 * 1024 * 1024
const MAX_IMPORT_JSON_BYTES = MAX_IMPORT_BYTES + 10 * 1024 * 1024
const MULTIPART_OVERHEAD_BYTES = 256 * 1024

const STATIC_MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
}

export interface AppServerOptions {
  rootDir?: string
  dbPath?: string
  uploadsDir?: string
  distDir?: string
  bootstrapDir?: string
  personalDbPath?: string
  appEnv?: string
  host?: string
  port?: number
  apiKey?: string | null
  maxHistory?: number
  maxAttachmentBytes?: number
  maxJsonAttachmentBodyBytes?: number
  skipBootstrap?: boolean
  forceBootstrap?: boolean
  fetcher?: HttpFetcher
  resolveHost?: ResolveHostFn
}

export interface AppServerConfig {
  version: string
  rootDir: string
  appEnv: string
  testing: boolean
  production: boolean
  personalDbPath: string
  dbPath: string
  uploadsDir: string
  distDir: string
  bootstrapDir: string
  host: string
  port: number
  apiKey: string | undefined
  maxHistory: number | undefined
  maxAttachmentBytes: number
  maxJsonAttachmentBodyBytes: number
  skipBootstrap: boolean
  forceBootstrap: boolean
}

export interface AppServerInstance {
  server: Server
  close: () => Promise<void>
  db: NodeSqliteDriver
  readDb: NodeSqliteDriver
  blobStore: FsBlobStore
  config: AppServerConfig
  bootstrapSeeded: boolean
  address: () => AddressInfo | null
  url: () => string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseMaxHistoryEnv(raw: string | undefined): number {
  if (!raw || !raw.trim()) return DEFAULT_MAX_HISTORY
  const parsed = Number.parseInt(raw.trim(), 10)
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_HISTORY
  return Math.max(1, parsed)
}

function deriveUploadsDir(dbPath: string, rootDir: string): string {
  if (dbPath === ':memory:') {
    return path.join(rootDir, 'data', 'memory_uploads')
  }
  const resolved = path.resolve(dbPath)
  const dir = path.dirname(resolved)
  const ext = path.extname(resolved)
  const stem = path.basename(resolved, ext)
  return path.join(dir, `${stem}_uploads`)
}

function singleHeader(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? ''
  return value ?? ''
}

function wantsDelta(req: IncomingMessage): boolean {
  return singleHeader(req.headers['x-loomtree-response']).trim().toLowerCase() === 'delta'
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    throw new CoreError(400, 'Invalid URL encoding')
  }
}

function parseOptionalBool(raw: string | null, label: string): boolean | undefined {
  if (raw === null) return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === '1' || lower === 'true' || lower === 'yes' || lower === 'on') return true
  if (lower === '0' || lower === 'false' || lower === 'no' || lower === 'off') return false
  throw new CoreError(422, `Invalid boolean value for ${label}`)
}

function parseFlagParam(raw: string | null): boolean {
  if (raw === null) return false
  const lower = raw.trim().toLowerCase()
  return lower === '1' || lower === 'true' || lower === 'yes'
}

function parseOptionalInt(raw: string | null, label: string): number | undefined {
  if (raw === null || raw.trim() === '') return undefined
  const trimmed = raw.trim()
  if (!/^-?\d+$/.test(trimmed)) {
    throw new CoreError(400, `Invalid ${label}`)
  }
  const value = Number.parseInt(trimmed, 10)
  if (!Number.isSafeInteger(value)) {
    throw new CoreError(400, `Invalid ${label}`)
  }
  return value
}

function decodeStrictBase64(raw: string): Uint8Array {
  if (typeof raw !== 'string') {
    throw new CoreError(400, 'Invalid base64 attachment')
  }
  if (raw.length === 0) {
    return new Uint8Array(0)
  }
  if (raw.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(raw)) {
    throw new CoreError(400, 'Invalid base64 attachment')
  }
  const buf = Buffer.from(raw, 'base64')
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

async function readBoundedBody(
  req: IncomingMessage,
  maxBytes: number,
  limitMessage: string,
): Promise<Buffer> {
  const clHeader = singleHeader(req.headers['content-length']).trim()
  if (clHeader !== '') {
    if (!/^-?\d+$/.test(clHeader)) {
      throw new CoreError(400, 'Invalid Content-Length')
    }
    const declared = Number.parseInt(clHeader, 10)
    if (!Number.isFinite(declared) || declared < 0) {
      throw new CoreError(400, 'Invalid Content-Length')
    }
    if (declared > maxBytes) {
      req.resume()
      throw new CoreError(413, limitMessage)
    }
  }

  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false

    const fail = (err: Error) => {
      if (done) return
      done = true
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('aborted', onAborted)
      req.resume()
      reject(err)
    }

    const onData = (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      if (buf.length === 0) return
      total += buf.length
      if (total > maxBytes) {
        fail(new CoreError(413, limitMessage))
        return
      }
      chunks.push(buf)
    }

    const onEnd = () => {
      if (done) return
      done = true
      resolve(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total))
    }

    const onError = (err: Error) => {
      fail(err)
    }

    const onAborted = () => {
      fail(new CoreError(400, 'Request aborted'))
    }

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
  })
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_DEFAULT_JSON_BYTES,
): Promise<unknown> {
  const buf = await readBoundedBody(req, maxBytes, 'Request body too large')
  if (buf.length === 0) {
    throw new CoreError(400, 'Invalid JSON payload')
  }
  try {
    return JSON.parse(buf.toString('utf8'))
  } catch {
    throw new CoreError(400, 'Invalid JSON payload')
  }
}

async function readOptionalJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_DEFAULT_JSON_BYTES,
): Promise<unknown> {
  const buf = await readBoundedBody(req, maxBytes, 'Request body too large')
  if (buf.length === 0) return undefined
  try {
    return JSON.parse(buf.toString('utf8'))
  } catch {
    throw new CoreError(400, 'Invalid JSON payload')
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders?: Record<string, string>,
  headOnly = false,
): void {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  const headers: Record<string, string | number> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    ...extraHeaders,
  }
  res.writeHead(status, headers)
  if (headOnly) {
    res.end()
  } else {
    res.end(body)
  }
}

function sendText(
  res: ServerResponse,
  status: number,
  text: string,
  contentType = 'text/plain; charset=utf-8',
  extraHeaders?: Record<string, string>,
  headOnly = false,
): void {
  const body = Buffer.from(text, 'utf8')
  const headers: Record<string, string | number> = {
    'Content-Type': contentType,
    'Content-Length': body.length,
    ...extraHeaders,
  }
  res.writeHead(status, headers)
  if (headOnly) {
    res.end()
  } else {
    res.end(body)
  }
}

function sendBytes(
  res: ServerResponse,
  status: number,
  data: Uint8Array,
  headers: Record<string, string>,
  headOnly = false,
): void {
  res.writeHead(status, {
    ...headers,
    'Content-Length': data.byteLength,
  })
  if (headOnly) {
    res.end()
  } else {
    res.end(data)
  }
}

function checkCsrfOrigin(req: IncomingMessage, pathname: string): boolean {
  const method = (req.method ?? 'GET').toUpperCase()
  if (!MUTATING_METHODS.has(method) || !pathname.startsWith('/api/')) {
    return true
  }
  // Bearer-authenticated /api/v1/* calls are exempt from browser Origin CSRF checks.
  if (pathname.startsWith('/api/v1/')) {
    const authHeader = singleHeader(req.headers.authorization)
    if (authHeader.startsWith('Bearer ') && authHeader.slice('Bearer '.length).trim().length > 0) {
      return true
    }
  }
  const origin = singleHeader(req.headers.origin).trim()
  if (origin === '') {
    return true
  }
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return LOCALHOST_HOSTS.has(host)
}

function validateSeedNode(raw: unknown): SeedNodeInput {
  if (!isPlainObject(raw)) {
    throw new CoreError(422, 'Each seed node must be an object')
  }
  if (typeof raw.key !== 'string') {
    throw new CoreError(422, 'Seed node key must be a string')
  }
  if (typeof raw.text !== 'string') {
    throw new CoreError(422, 'Seed node text must be a string')
  }
  const collapsed = raw.collapsed === undefined ? false : raw.collapsed
  if (typeof collapsed !== 'boolean') {
    throw new CoreError(422, 'Seed node collapsed must be a boolean')
  }
  let children: SeedNodeInput[] = []
  if (raw.children !== undefined) {
    if (!Array.isArray(raw.children)) {
      throw new CoreError(422, 'Seed node children must be a list')
    }
    children = raw.children.map(validateSeedNode)
  }
  return {
    key: raw.key,
    text: raw.text,
    collapsed,
    children,
  }
}

const COMPRESSIBLE_STATIC_EXTS = new Set(['.js', '.css', '.html', '.svg', '.json', '.txt'])

async function tryServeSpaStatic(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  distDir: string,
  headOnly: boolean,
): Promise<boolean> {
  if (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/docs' ||
    pathname.startsWith('/docs/') ||
    pathname === '/redoc' ||
    pathname.startsWith('/redoc/') ||
    pathname === '/openapi.json'
  ) {
    return false
  }

  const distRoot = path.resolve(distDir)
  const indexFile = path.join(distRoot, 'index.html')
  let indexStat
  try {
    indexStat = await stat(indexFile)
  } catch {
    return false
  }
  if (!indexStat.isFile()) {
    return false
  }

  let decodedPath: string
  try {
    decodedPath = decodeURIComponent(pathname)
  } catch {
    decodedPath = ''
  }

  let targetFile = indexFile
  if (decodedPath && !decodedPath.includes('\0')) {
    const rel = decodedPath.replace(/^\/+/, '')
    if (rel) {
      const candidate = path.resolve(distRoot, rel)
      if (candidate === distRoot || candidate.startsWith(`${distRoot}${path.sep}`)) {
        try {
          const st = await stat(candidate)
          if (st.isFile()) {
            targetFile = candidate
          }
        } catch {
          // Fall back to SPA index.html
        }
      }
    }
  }

  const ext = path.extname(targetFile).toLowerCase()
  const contentType = STATIC_MIME_TYPES[ext] ?? 'application/octet-stream'
  const raw = await readFile(targetFile)
  const acceptEncoding = String(req.headers['accept-encoding'] ?? '')
  const shouldGzip = COMPRESSIBLE_STATIC_EXTS.has(ext) && raw.length >= 1024 && /\bgzip\b/i.test(acceptEncoding)
  const data = shouldGzip ? gzipSync(raw, { level: 6 }) : raw
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
  }
  if (shouldGzip) {
    headers['Content-Encoding'] = 'gzip'
    headers['Vary'] = 'Accept-Encoding'
  }
  if (pathname.startsWith('/assets/')) {
    headers['Cache-Control'] = 'public, max-age=31536000, immutable'
  }
  sendBytes(
    res,
    200,
    data,
    headers,
    headOnly,
  )
  return true
}

export async function createAppServer(opts: AppServerOptions = {}): Promise<AppServerInstance> {
  const rootDir = path.resolve(opts.rootDir ?? DEFAULT_ROOT_DIR)
  const appEnv = (opts.appEnv ?? process.env.APP_ENV ?? 'development').trim().toLowerCase()
  const testing = appEnv === 'test'
  const production = appEnv === 'production'

  const personalDbPath = path.resolve(
    opts.personalDbPath ?? path.join(rootDir, 'data', 'loomtree.sqlite3'),
  )
  const rawDbPath = opts.dbPath ?? process.env.LOOMTREE_DB ?? personalDbPath
  const dbPath = rawDbPath === ':memory:' ? ':memory:' : path.resolve(rawDbPath)

  if (testing && dbPath !== ':memory:' && path.resolve(dbPath) === personalDbPath) {
    throw new Error('Set LOOMTREE_DB to an isolated test database')
  }

  const uploadsDir = path.resolve(opts.uploadsDir ?? deriveUploadsDir(dbPath, rootDir))
  const distDir = path.resolve(opts.distDir ?? path.join(rootDir, 'dist'))
  const bootstrapDir = path.resolve(opts.bootstrapDir ?? path.join(rootDir, 'bootstrap'))
  const host = opts.host ?? process.env.LOOMTREE_HOST ?? process.env.ONELIST_HOST ?? '127.0.0.1'
  const port = opts.port ?? Number.parseInt(process.env.LOOMTREE_PORT ?? process.env.ONELIST_PORT ?? '8000', 10)
  const maxAttachmentBytes = opts.maxAttachmentBytes ?? MAX_ATTACHMENT_BYTES
  const maxJsonAttachmentBodyBytes =
    opts.maxJsonAttachmentBodyBytes ??
    (opts.maxAttachmentBytes !== undefined
      ? Math.floor((maxAttachmentBytes * 4) / 3) + 65536
      : MAX_JSON_ATTACHMENT_BODY_BYTES)
  const skipBootstrap =
    opts.skipBootstrap ?? process.env.LOOMTREE_SKIP_BOOTSTRAP === '1'
  const forceBootstrap =
    opts.forceBootstrap ?? process.env.LOOMTREE_BOOTSTRAP === '1'

  const config: AppServerConfig = {
    version: APP_VERSION,
    rootDir,
    appEnv,
    testing,
    production,
    personalDbPath,
    dbPath,
    uploadsDir,
    distDir,
    bootstrapDir,
    host,
    port: Number.isFinite(port) ? port : 8000,
    apiKey: opts.apiKey === null ? '' : opts.apiKey,
    maxHistory: opts.maxHistory,
    maxAttachmentBytes,
    maxJsonAttachmentBodyBytes,
    skipBootstrap,
    forceBootstrap,
  }

  const getEffectiveApiKey = (): string => {
    if (config.apiKey !== undefined) return config.apiKey
    return (process.env.ONELIST_API_KEY ?? '').trim()
  }

  const getEffectiveMaxHistory = (): number => {
    if (config.maxHistory !== undefined) return Math.max(1, config.maxHistory)
    return parseMaxHistoryEnv(process.env.LOOMTREE_MAX_HISTORY)
  }

  const db = openDatabase(dbPath, { readOnly: false })
  let readDb: NodeSqliteDriver = db
  let bootstrapSeeded = false

  try {
    await migrate(db)

    const shouldAutoBootstrap =
      !testing &&
      !skipBootstrap &&
      (forceBootstrap || (dbPath !== ':memory:' && path.resolve(dbPath) === personalDbPath))

    if (shouldAutoBootstrap) {
      const opmlPath = path.join(bootstrapDir, 'workspace.opml')
      if (existsSync(opmlPath)) {
        const opmlText = await readFile(opmlPath, 'utf8')
        const metaPath = path.join(bootstrapDir, 'meta.json')
        const metaText = existsSync(metaPath) ? await readFile(metaPath, 'utf8') : null
        bootstrapSeeded = await seedBootstrapIfEmpty(db, opmlText, metaText)
      }
    }

    if (dbPath !== ':memory:') {
      readDb = openDatabase(dbPath, { readOnly: true })
    }
  } catch (err) {
    if (readDb !== db) {
      await readDb.close().catch(() => undefined)
    }
    await db.close().catch(() => undefined)
    throw err
  }

  const blobStore = new FsBlobStore(uploadsDir)
  const fetcher: HttpFetcher = opts.fetcher ?? new NodeHttpFetcher()

  const assertTestDbSafe = (): void => {
    if (!testing) {
      throw new CoreError(404, 'Not Found')
    }
    if (dbPath !== ':memory:' && path.resolve(dbPath) === personalDbPath) {
      throw new CoreError(403, 'Refusing to run test endpoint against personal database')
    }
  }

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const rawMethod = (req.method ?? 'GET').toUpperCase()
    const headOnly = rawMethod === 'HEAD'
    const method = headOnly ? 'GET' : rawMethod

    const rawUrl = req.url ?? '/'
    let parsedUrl: URL
    try {
      parsedUrl = new URL(rawUrl, 'http://localhost')
    } catch {
      sendJson(res, 400, { detail: 'Invalid request URL' }, undefined, headOnly)
      return
    }
    const pathname = parsedUrl.pathname
    const query = parsedUrl.searchParams

    if (!checkCsrfOrigin(req, pathname)) {
      sendJson(res, 403, { detail: 'Cross-origin request forbidden' }, undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 1. Health & Workspace
    // -----------------------------------------------------------------------
    if (pathname === '/api/health') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      await readDb.get('SELECT 1')
      sendJson(res, 200, { ok: true, version: APP_VERSION }, undefined, headOnly)
      return
    }

    if (pathname === '/api/workspace') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const ws = await getWorkspaceSnapshot(readDb)
      sendJson(res, 200, ws, undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 2. Commands & History
    // -----------------------------------------------------------------------
    if (pathname === '/api/commands') {
      if (method !== 'POST') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const body = await readJsonBody(req, MAX_COMMAND_JSON_BYTES)
      if (!isPlainObject(body)) {
        throw new CoreError(400, 'Invalid command')
      }
      const returnDelta = wantsDelta(req)
      const needsSettings = body.op === 'instantiateTemplate' || body.op === 'batch'
      const settings = needsSettings
        ? ((await getSettings(readDb)) as Record<string, unknown>)
        : undefined
      const result = await executeCommand(db, body, {
        returnDelta,
        maxHistory: getEffectiveMaxHistory(),
        blobStore,
        settings,
      })
      const headers =
        returnDelta && 'delta' in result ? { 'X-LoomTree-Response': 'delta' } : undefined
      sendJson(res, 200, result, headers, headOnly)
      return
    }

    if (pathname === '/api/history/undo') {
      if (method !== 'POST') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const returnDelta = wantsDelta(req)
      const result = await applyUndo(db, { returnDelta })
      const headers =
        returnDelta && 'delta' in result ? { 'X-LoomTree-Response': 'delta' } : undefined
      sendJson(res, 200, result, headers, headOnly)
      return
    }

    if (pathname === '/api/history/redo') {
      if (method !== 'POST') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const returnDelta = wantsDelta(req)
      const result = await applyRedo(db, { returnDelta })
      const headers =
        returnDelta && 'delta' in result ? { 'X-LoomTree-Response': 'delta' } : undefined
      sendJson(res, 200, result, headers, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 3. Backlinks
    // -----------------------------------------------------------------------
    if (pathname === '/api/backlinks') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const links = await listAllBacklinks(readDb)
      sendJson(res, 200, links, undefined, headOnly)
      return
    }

    const nodeBacklinksMatch = /^\/api\/nodes\/([^/]+)\/backlinks$/.exec(pathname)
    if (nodeBacklinksMatch) {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const nodeId = decodeSegment(nodeBacklinksMatch[1])
      const links = await listBacklinksForTarget(readDb, nodeId)
      sendJson(res, 200, links, undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 4. Search & Found Dates
    // -----------------------------------------------------------------------
    if (pathname === '/api/search') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const q = query.get('q') ?? ''
      const scCamel = parseOptionalBool(query.get('showCompleted'), 'showCompleted')
      const scSnake = parseOptionalBool(query.get('show_completed'), 'show_completed')
      const showCompleted = scCamel ?? scSnake ?? true
      const rootPlacementId = query.get('rootPlacementId')
      const today = query.get('today')
      const limit = parseOptionalInt(query.get('limit'), 'limit')
      const weekStart = query.get('weekStart')
      const result = await searchWorkspace(readDb, q, {
        showCompleted,
        rootPlacementId,
        today,
        limit,
        weekStart,
      })
      sendJson(res, 200, result, undefined, headOnly)
      return
    }

    if (pathname === '/api/dates/found') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const result = await getFoundDates(readDb, {
        from: query.get('from'),
        to: query.get('to'),
        rootPlacementId: query.get('rootPlacementId'),
      })
      sendJson(res, 200, result, undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 5. Tags & Tag Colors
    // -----------------------------------------------------------------------
    if (pathname === '/api/tags') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const result = await listTags(readDb)
      sendJson(res, 200, result, undefined, headOnly)
      return
    }

    if (pathname === '/api/tags/rename') {
      if (method !== 'POST') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const body = await readJsonBody(req)
      if (!isPlainObject(body)) {
        throw new CoreError(400, 'Invalid tag rename payload')
      }
      const fromTag = body.fromTag ?? body.oldTag
      const toTag = body.toTag ?? body.newTag
      if (typeof fromTag !== 'string' || !fromTag) {
        throw new CoreError(400, 'Missing or invalid fromTag')
      }
      if (typeof toTag !== 'string' || !toTag) {
        throw new CoreError(400, 'Missing or invalid toTag')
      }
      const returnDelta = wantsDelta(req)
      const result = await renameTagGlobal(db, fromTag, toTag, {
        returnDelta,
        maxHistory: getEffectiveMaxHistory(),
        blobStore,
      })
      const headers =
        returnDelta && 'delta' in result ? { 'X-LoomTree-Response': 'delta' } : undefined
      sendJson(res, 200, result, headers, headOnly)
      return
    }

    if (pathname === '/api/tag-colors') {
      if (method === 'GET') {
        const colors = await getTagColors(readDb)
        sendJson(res, 200, colors, undefined, headOnly)
        return
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req)
        if (!isPlainObject(body)) {
          throw new CoreError(400, 'Invalid tag color payload')
        }
        const colors = await setTagColor(db, body.tag, body.color)
        sendJson(res, 200, colors, undefined, headOnly)
        return
      }
      sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 6. Settings
    // -----------------------------------------------------------------------
    if (pathname === '/api/settings') {
      if (method === 'GET') {
        const settings = await getSettings(readDb)
        sendJson(res, 200, settings, undefined, headOnly)
        return
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req)
        const settings = await updateSettings(db, body)
        sendJson(res, 200, settings, undefined, headOnly)
        return
      }
      sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 7. Starred Items
    // -----------------------------------------------------------------------
    if (pathname === '/api/starred') {
      if (method === 'GET') {
        const items = await listStarred(readDb)
        sendJson(res, 200, items, undefined, headOnly)
        return
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        const item = await createStarred(db, body)
        sendJson(res, 200, item, undefined, headOnly)
        return
      }
      sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
      return
    }

    if (pathname === '/api/starred/reorder') {
      if (method === 'PATCH' || method === 'PUT') {
        const body = await readJsonBody(req)
        if (!isPlainObject(body)) {
          throw new CoreError(400, 'Invalid reorder payload')
        }
        const items = await reorderStarred(db, body.ids)
        sendJson(res, 200, items, undefined, headOnly)
        return
      }
      sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
      return
    }

    const starredIdMatch = /^\/api\/starred\/([^/]+)$/.exec(pathname)
    if (starredIdMatch) {
      const starId = decodeSegment(starredIdMatch[1])
      if (method === 'PATCH') {
        const body = await readJsonBody(req)
        if (!isPlainObject(body)) {
          throw new CoreError(400, 'Invalid starred payload')
        }
        const item = await renameStarred(db, starId, body.label)
        sendJson(res, 200, item, undefined, headOnly)
        return
      }
      if (method === 'DELETE') {
        const result = await deleteStarred(db, starId)
        sendJson(res, 200, result, undefined, headOnly)
        return
      }
      sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 8. Shortcuts
    // -----------------------------------------------------------------------
    if (pathname === '/api/shortcuts') {
      if (method === 'GET') {
        const items = await listShortcuts(readDb)
        sendJson(res, 200, items, undefined, headOnly)
        return
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        const item = await createShortcut(db, body)
        sendJson(res, 200, item, undefined, headOnly)
        return
      }
      sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
      return
    }

    const shortcutIdMatch = /^\/api\/shortcuts\/([^/]+)$/.exec(pathname)
    if (shortcutIdMatch) {
      const shortcutId = decodeSegment(shortcutIdMatch[1])
      if (method === 'PATCH') {
        const body = await readJsonBody(req)
        const item = await updateShortcut(db, shortcutId, body)
        sendJson(res, 200, item, undefined, headOnly)
        return
      }
      if (method === 'DELETE') {
        const result = await deleteShortcut(db, shortcutId)
        sendJson(res, 200, result, undefined, headOnly)
        return
      }
      sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 9. Attachments
    // -----------------------------------------------------------------------
    if (pathname === '/api/attachments') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const items = await listAttachments(readDb)
      sendJson(res, 200, items, undefined, headOnly)
      return
    }

    if (pathname === '/api/attachments/export.zip') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const zipBytes = await exportAttachmentsZip(readDb, blobStore)
      sendBytes(
        res,
        200,
        zipBytes,
        {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="onelist-attachments.zip"',
          'X-Content-Type-Options': 'nosniff',
        },
        headOnly,
      )
      return
    }

    const nodeAttachmentsMatch = /^\/api\/nodes\/([^/]+)\/attachments$/.exec(pathname)
    if (nodeAttachmentsMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const nodeId = decodeSegment(nodeAttachmentsMatch[1])
      const rawContentType = singleHeader(req.headers['content-type'])
      const baseContentType = rawContentType.split(';')[0].trim().toLowerCase()

      let filename = 'attachment.bin'
      let mimeType: string | undefined
      let contentType: string | undefined
      let data: Uint8Array

      if (baseContentType === 'application/json') {
        const bodyBuf = await readBoundedBody(
          req,
          config.maxJsonAttachmentBodyBytes,
          'Attachment exceeds 25 MB limit',
        )
        let payload: unknown
        try {
          payload = JSON.parse(bodyBuf.toString('utf8'))
        } catch {
          throw new CoreError(400, 'Invalid JSON payload')
        }
        if (!isPlainObject(payload)) {
          throw new CoreError(400, 'Invalid JSON payload')
        }
        filename = String(payload.filename ?? 'attachment.bin')
        mimeType = String(payload.mimeType ?? '')
        const dataBase64 = payload.dataBase64
        if (typeof dataBase64 !== 'string') {
          throw new CoreError(400, 'Missing attachment data')
        }
        data = decodeStrictBase64(dataBase64)
      } else if (baseContentType === 'multipart/form-data') {
        const bodyBuf = await readBoundedBody(
          req,
          config.maxAttachmentBytes + MULTIPART_OVERHEAD_BYTES,
          'Attachment exceeds 25 MB limit',
        )
        let formData: FormData
        try {
          formData = await new Response(new Uint8Array(bodyBuf), {
            headers: { 'content-type': rawContentType },
          }).formData()
        } catch {
          throw new CoreError(400, 'Invalid multipart/form-data payload')
        }
        let filePart: File | Blob | null = null
        const explicitFile = formData.get('file')
        if (explicitFile instanceof Blob) {
          filePart = explicitFile
        } else {
          for (const [, value] of formData.entries()) {
            if (value instanceof Blob) {
              filePart = value
              break
            }
          }
        }
        if (!filePart) {
          throw new CoreError(400, 'Missing attachment file')
        }
        const rawFormFilename = formData.get('filename')
        const rawFormMime = formData.get('mimeType')
        filename =
          (typeof rawFormFilename === 'string' && rawFormFilename.trim()) ||
          ('name' in filePart && typeof filePart.name === 'string' && filePart.name) ||
          singleHeader(req.headers['x-filename']) ||
          'attachment.bin'
        if (typeof rawFormMime === 'string' && rawFormMime.trim()) {
          mimeType = rawFormMime
        } else if (filePart.type) {
          contentType = filePart.type
        }
        const ab = await filePart.arrayBuffer()
        data = new Uint8Array(ab)
      } else {
        filename = singleHeader(req.headers['x-filename']) || 'attachment.bin'
        contentType = baseContentType
        const bodyBuf = await readBoundedBody(
          req,
          config.maxAttachmentBytes,
          'Attachment exceeds 25 MB limit',
        )
        data = new Uint8Array(bodyBuf.buffer, bodyBuf.byteOffset, bodyBuf.byteLength)
      }

      const dto = await uploadAttachment(
        db,
        blobStore,
        nodeId,
        { filename, mimeType, contentType, data },
        {
          maxBytes: config.maxAttachmentBytes,
          maxHistory: getEffectiveMaxHistory(),
        },
      )
      sendJson(res, 200, dto, undefined, headOnly)
      return
    }

    const attachmentContentMatch = /^\/api\/attachments\/([^/]+)\/(?:content|file)$/.exec(pathname)
    if (attachmentContentMatch) {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const attachmentId = decodeSegment(attachmentContentMatch[1])
      const download = parseFlagParam(query.get('download'))
      const inline = parseFlagParam(query.get('inline'))
      const result = await getAttachmentContent(readDb, blobStore, attachmentId, {
        download,
        inline,
      })
      sendBytes(res, 200, result.data, result.headers, headOnly)
      return
    }

    const attachmentIdMatch = /^\/api\/attachments\/([^/]+)$/.exec(pathname)
    if (attachmentIdMatch) {
      const attachmentId = decodeSegment(attachmentIdMatch[1])
      if (method === 'PATCH') {
        const body = await readJsonBody(req)
        if (!isPlainObject(body)) {
          throw new CoreError(400, 'Invalid attachment payload')
        }
        const dto = await updateAttachmentWidth(db, attachmentId, body.displayWidth, {
          blobStore,
          maxHistory: getEffectiveMaxHistory(),
        })
        sendJson(res, 200, dto, undefined, headOnly)
        return
      }
      if (method === 'DELETE') {
        const result = await deleteAttachment(db, blobStore, attachmentId, {
          maxHistory: getEffectiveMaxHistory(),
        })
        sendJson(res, 200, result, undefined, headOnly)
        return
      }
      sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 10. Import & Export
    // -----------------------------------------------------------------------
    if (pathname === '/api/import/opml') {
      if (method !== 'POST') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const body = await readJsonBody(req, MAX_IMPORT_JSON_BYTES)
      if (!isPlainObject(body) || typeof body.opml !== 'string') {
        throw new CoreError(422, 'OPML is required')
      }
      const ws = await importOpml(db, body.opml, {
        mode: body.mode as 'clean' | 'replace' | 'append' | undefined,
        parentPlacementId: body.parentPlacementId as string | null | undefined,
        maxHistory: getEffectiveMaxHistory(),
        blobStore,
      })
      sendJson(res, 200, ws, undefined, headOnly)
      return
    }

    if (pathname === '/api/import/plain') {
      if (method !== 'POST') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const body = await readJsonBody(req, MAX_IMPORT_JSON_BYTES)
      if (!isPlainObject(body) || typeof body.text !== 'string') {
        throw new CoreError(422, 'Plain text is required')
      }
      const ws = await importPlain(db, body.text, {
        mode: body.mode as 'clean' | 'replace' | 'append' | undefined,
        parentPlacementId: body.parentPlacementId as string | null | undefined,
        maxHistory: getEffectiveMaxHistory(),
        blobStore,
      })
      sendJson(res, 200, ws, undefined, headOnly)
      return
    }

    if (pathname === '/api/import/markdown') {
      if (method !== 'POST') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const body = await readJsonBody(req, MAX_IMPORT_JSON_BYTES)
      if (!isPlainObject(body) || typeof body.markdown !== 'string') {
        throw new CoreError(422, 'Markdown is required')
      }
      const ws = await importMarkdown(db, body.markdown, {
        mode: body.mode as 'clean' | 'replace' | 'append' | undefined,
        parentPlacementId: body.parentPlacementId as string | null | undefined,
        maxHistory: getEffectiveMaxHistory(),
        blobStore,
      })
      sendJson(res, 200, ws, undefined, headOnly)
      return
    }

    if (pathname === '/api/export') {
      if (method !== 'POST') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const body = await readJsonBody(req)
      if (!isPlainObject(body)) {
        throw new CoreError(400, 'Invalid export payload')
      }
      const result = await exportWorkspace(readDb, String(body.format ?? ''), {
        placementId: body.placementId as string | null | undefined,
        placementIds: body.placementIds as string[] | null | undefined,
      })
      sendJson(res, 200, result, undefined, headOnly)
      return
    }

    if (pathname === '/api/export/plain') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const text = await exportPlainText(readDb, {
        rootPlacementId: query.get('rootPlacementId'),
      })
      sendText(res, 200, text, 'text/plain; charset=utf-8', undefined, headOnly)
      return
    }

    if (pathname === '/api/export/opml') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const xml = await exportOpml(readDb, {
        rootPlacementId: query.get('rootPlacementId'),
      })
      sendText(res, 200, xml, 'text/plain; charset=utf-8', undefined, headOnly)
      return
    }

    if (pathname === '/api/export/markdown') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const md = await exportMarkdown(readDb, {
        rootPlacementId: query.get('rootPlacementId'),
      })
      sendText(res, 200, md, 'text/plain; charset=utf-8', undefined, headOnly)
      return
    }

    if (pathname === '/api/export/html') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const html = await exportHtml(readDb, {
        rootPlacementId: query.get('rootPlacementId'),
      })
      sendText(res, 200, html, 'text/html; charset=utf-8', undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 11. Link Title
    // -----------------------------------------------------------------------
    if (pathname === '/api/link-title') {
      let targetUrl = ''
      if (method === 'GET') {
        targetUrl = query.get('url') ?? ''
      } else if (method === 'POST') {
        const body = await readJsonBody(req)
        if (!isPlainObject(body)) {
          throw new CoreError(400, 'Invalid JSON payload')
        }
        targetUrl = typeof body.url === 'string' ? body.url : ''
      } else {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const result = await fetchLinkTitle(targetUrl, fetcher, {
        resolveHost: opts.resolveHost,
      })
      sendJson(res, 200, result, undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 12. Public REST API (/api/v1/*)
    // -----------------------------------------------------------------------
    if (pathname.startsWith('/api/v1/')) {
      verifyApiToken(singleHeader(req.headers.authorization), getEffectiveApiKey())

      if (pathname === '/api/v1/nodes') {
        if (method === 'GET') {
          const rawParent = query.get('parentId') ?? query.get('parent_id')
          const result = await publicListNodes(readDb, rawParent)
          sendJson(res, 200, result, undefined, headOnly)
          return
        }
        if (method === 'POST') {
          const body = await readJsonBody(req)
          const dto = await publicCreateNode(db, body, {
            maxHistory: getEffectiveMaxHistory(),
            blobStore,
          })
          sendJson(res, 201, dto, undefined, headOnly)
          return
        }
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }

      if (pathname === '/api/v1/search') {
        if (method !== 'GET') {
          sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
          return
        }
        const q = query.get('q') ?? ''
        const rootPlacementId = query.get('rootPlacementId') ?? query.get('rootId')
        const showCompleted = parseOptionalBool(query.get('showCompleted'), 'showCompleted') ?? true
        const limit = parseOptionalInt(query.get('limit'), 'limit')
        const result = await publicSearchNodes(readDb, {
          query: q,
          rootPlacementId,
          showCompleted,
          limit,
        })
        sendJson(res, 200, result, undefined, headOnly)
        return
      }

      const v1ActionMatch = /^\/api\/v1\/nodes\/([^/]+)\/(complete|uncomplete|move)$/.exec(pathname)
      if (v1ActionMatch) {
        if (method !== 'POST') {
          sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
          return
        }
        const placementId = decodeSegment(v1ActionMatch[1])
        const action = v1ActionMatch[2]
        const mutationOpts = {
          maxHistory: getEffectiveMaxHistory(),
          blobStore,
        }
        if (action === 'complete') {
          const body = await readOptionalJsonBody(req)
          const completed =
            body === undefined
              ? true
              : isPlainObject(body) && 'completed' in body
                ? (body.completed as boolean)
                : true
          const dto = await publicCompleteNode(db, placementId, completed, mutationOpts)
          sendJson(res, 200, dto, undefined, headOnly)
          return
        }
        if (action === 'uncomplete') {
          const dto = await publicUncompleteNode(db, placementId, mutationOpts)
          sendJson(res, 200, dto, undefined, headOnly)
          return
        }
        const body = await readJsonBody(req)
        const dto = await publicMoveNode(db, placementId, body, mutationOpts)
        sendJson(res, 200, dto, undefined, headOnly)
        return
      }

      const v1NodeMatch = /^\/api\/v1\/nodes\/([^/]+)$/.exec(pathname)
      if (v1NodeMatch) {
        const placementId = decodeSegment(v1NodeMatch[1])
        if (method === 'GET') {
          const dto = await publicGetNode(readDb, placementId)
          sendJson(res, 200, dto, undefined, headOnly)
          return
        }
        if (method === 'PATCH') {
          const body = await readJsonBody(req)
          const dto = await publicUpdateNode(db, placementId, body, {
            maxHistory: getEffectiveMaxHistory(),
            blobStore,
          })
          sendJson(res, 200, dto, undefined, headOnly)
          return
        }
        if (method === 'DELETE') {
          const result = await publicDeleteNode(db, placementId, {
            maxHistory: getEffectiveMaxHistory(),
            blobStore,
          })
          sendJson(res, 200, result, undefined, headOnly)
          return
        }
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }

      sendJson(res, 404, { detail: 'Not Found' }, undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 13. Test-only Endpoints (strictly gated on APP_ENV=test & non-personal DB)
    // -----------------------------------------------------------------------
    if (testing && pathname === '/api/outline') {
      if (method !== 'GET') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const ws = await getWorkspaceSnapshot(readDb)
      const nodes: Record<string, { children: string[] }> = {}
      for (const p of ws.placements) {
        nodes[p.id] = { children: [] }
      }
      for (const p of ws.placements) {
        if (p.parentPlacementId !== null && nodes[p.parentPlacementId]) {
          nodes[p.parentPlacementId].children.push(p.id)
        }
      }
      sendJson(res, 200, { nodes }, undefined, headOnly)
      return
    }

    if (pathname === '/api/test/reset') {
      assertTestDbSafe()
      if (method !== 'POST') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const result = await resetWorkspace(db, blobStore)
      await rm(uploadsDir, { recursive: true, force: true }).catch(() => undefined)
      sendJson(res, 200, result, undefined, headOnly)
      return
    }

    if (pathname === '/api/test/seed') {
      assertTestDbSafe()
      if (method !== 'POST') {
        sendJson(res, 405, { detail: 'Method Not Allowed' }, undefined, headOnly)
        return
      }
      const body = await readJsonBody(req)
      if (!isPlainObject(body) || !Array.isArray(body.nodes)) {
        throw new CoreError(422, 'nodes must be a list')
      }
      const validatedNodes = body.nodes.map(validateSeedNode)
      const result = await seedTree(db, validatedNodes)
      sendJson(res, 200, result, undefined, headOnly)
      return
    }

    // -----------------------------------------------------------------------
    // 14. Static SPA Serving (GET / HEAD for non-/api paths)
    // -----------------------------------------------------------------------
    if (method === 'GET') {
      const served = await tryServeSpaStatic(req, res, pathname, distDir, headOnly)
      if (served) return
    }

    sendJson(res, 404, { detail: 'Not Found' }, undefined, headOnly)
  }

  const server = createServer((req, res) => {
    handleRequest(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.end()
        return
      }
      const headOnly = (req.method ?? 'GET').toUpperCase() === 'HEAD'
      if (err instanceof CoreError) {
        sendJson(res, err.status, { detail: err.message }, undefined, headOnly)
        return
      }
      console.error(`[onelist] Unhandled error on ${req.method} ${req.url}:`, err)
      sendJson(res, 500, { detail: 'Internal server error' }, undefined, headOnly)
    })
  })

  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true

    if (server.listening) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections()
        }
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections()
        }
      })
    }

    if (readDb !== db) {
      await readDb.close().catch(() => undefined)
    }
    await db.close().catch(() => undefined)
  }

  const address = (): AddressInfo | null => {
    const addr = server.address()
    if (!addr || typeof addr === 'string') return null
    return addr
  }

  const url = (): string => {
    const addr = address()
    if (!addr) {
      const displayHost = host.includes(':') ? `[${host}]` : host
      return `http://${displayHost}:${config.port}`
    }
    const displayHost = addr.address.includes(':') ? `[${addr.address}]` : addr.address
    return `http://${displayHost}:${addr.port}`
  }

  return {
    server,
    close,
    db,
    readDb,
    blobStore,
    config,
    bootstrapSeeded,
    address,
    url,
  }
}
