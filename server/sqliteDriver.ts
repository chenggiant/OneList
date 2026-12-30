import { AsyncLocalStorage } from 'node:async_hooks'
import { lookup as dnsLookup } from 'node:dns/promises'
import { mkdirSync } from 'node:fs'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import path from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

import {
  CoreError,
  type BlobStore,
  type HttpFetchOptions,
  type HttpFetchResponse,
  type HttpFetcher,
  type SqlParam,
  type SqlRunResult,
  type SqliteDriver,
} from '../core/driver.ts'

export interface OpenDatabaseOptions {
  readOnly?: boolean
}

interface TxContext {
  depth: number
}

export class NodeSqliteDriver implements SqliteDriver {
  readonly dbPath: string
  readonly readOnly: boolean
  private readonly db: DatabaseSync
  private readonly txContext = new AsyncLocalStorage<TxContext>()
  private txQueue: Promise<void> = Promise.resolve()
  private savepointSeq = 0
  private closed = false

  constructor(dbPath: string, opts: OpenDatabaseOptions = {}) {
    this.dbPath = dbPath
    this.readOnly = Boolean(opts.readOnly)

    if (!this.readOnly && dbPath !== ':memory:') {
      mkdirSync(path.dirname(dbPath), { recursive: true })
    }

    this.db = new DatabaseSync(dbPath, {
      readOnly: this.readOnly,
      timeout: 10000,
    })

    try {
      this.db.exec('PRAGMA busy_timeout = 10000')
      this.db.exec('PRAGMA foreign_keys = ON')
      if (this.readOnly) {
        this.db.exec('PRAGMA query_only = ON')
      } else {
        this.db.exec('PRAGMA journal_mode = WAL')
        this.db.exec('PRAGMA synchronous = NORMAL')
      }
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('Database connection is closed')
    }
  }

  async exec(sql: string): Promise<void> {
    this.assertOpen()
    this.db.exec(sql)
  }

  async get<T = Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<T | undefined> {
    this.assertOpen()
    const stmt = this.db.prepare(sql)
    const row = params && params.length > 0
      ? stmt.get(...(params as readonly SQLInputValue[]))
      : stmt.get()
    if (row === undefined) return undefined
    return { ...(row as Record<string, unknown>) } as T
  }

  async all<T = Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<T[]> {
    this.assertOpen()
    const stmt = this.db.prepare(sql)
    const rows = params && params.length > 0
      ? stmt.all(...(params as readonly SQLInputValue[]))
      : stmt.all()
    return rows.map(row => ({ ...(row as Record<string, unknown>) }) as T)
  }

  async run(sql: string, params?: readonly SqlParam[]): Promise<SqlRunResult> {
    this.assertOpen()
    const stmt = this.db.prepare(sql)
    const result = params && params.length > 0
      ? stmt.run(...(params as readonly SQLInputValue[]))
      : stmt.run()
    return {
      changes: Number(result.changes),
      lastInsertRowid: result.lastInsertRowid,
    }
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.assertOpen()
    const current = this.txContext.getStore()
    if (current) {
      const spName = `sp_${++this.savepointSeq}`
      this.db.exec(`SAVEPOINT ${spName}`)
      try {
        const result = await this.txContext.run({ depth: current.depth + 1 }, fn)
        this.db.exec(`RELEASE SAVEPOINT ${spName}`)
        return result
      } catch (error) {
        try {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${spName}`)
          this.db.exec(`RELEASE SAVEPOINT ${spName}`)
        } catch {
          // Ignore rollback errors if connection is closing.
        }
        throw error
      }
    }

    let releaseLock!: () => void
    const prev = this.txQueue
    this.txQueue = new Promise<void>(resolve => {
      releaseLock = resolve
    })
    await prev

    try {
      this.assertOpen()
      this.db.exec(this.readOnly ? 'BEGIN DEFERRED' : 'BEGIN IMMEDIATE')
      try {
        const result = await this.txContext.run({ depth: 1 }, fn)
        this.db.exec('COMMIT')
        return result
      } catch (error) {
        try {
          this.db.exec('ROLLBACK')
        } catch {
          // Ignore rollback errors if SQLite already rolled back the transaction.
        }
        throw error
      }
    } finally {
      releaseLock()
    }
  }

  async checkpoint(): Promise<void> {
    if (this.closed || this.readOnly || this.dbPath === ':memory:') return
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }

  async close(): Promise<void> {
    if (this.closed) return
    try {
      await this.checkpoint()
    } catch {
      // Best-effort WAL checkpoint on close.
    }
    this.closed = true
    this.db.close()
  }
}

export function openDatabase(dbPath: string, opts?: OpenDatabaseOptions): NodeSqliteDriver {
  return new NodeSqliteDriver(dbPath, opts)
}

export class FsBlobStore implements BlobStore {
  private readonly uploadsRoot: string

  constructor(uploadsDir: string) {
    this.uploadsRoot = path.resolve(uploadsDir)
  }

  private resolveKey(storageKey: string): string {
    if (
      typeof storageKey !== 'string' ||
      !storageKey ||
      storageKey === '.' ||
      storageKey === '..' ||
      storageKey.includes('/') ||
      storageKey.includes('\\') ||
      storageKey.includes('\0')
    ) {
      throw new CoreError(400, 'Invalid storage key')
    }
    const candidate = path.resolve(this.uploadsRoot, storageKey)
    if (
      candidate === this.uploadsRoot ||
      !candidate.startsWith(`${this.uploadsRoot}${path.sep}`)
    ) {
      throw new CoreError(400, 'Invalid storage key')
    }
    return candidate
  }

  async put(storageKey: string, data: Uint8Array): Promise<void> {
    const targetPath = this.resolveKey(storageKey)
    await mkdir(this.uploadsRoot, { recursive: true })
    const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
    try {
      await writeFile(tmpPath, data)
      await rename(tmpPath, targetPath)
    } catch (error) {
      await unlink(tmpPath).catch(() => undefined)
      throw error
    }
  }

  async get(storageKey: string): Promise<Uint8Array | null> {
    const targetPath = this.resolveKey(storageKey)
    try {
      const buf = await readFile(targetPath)
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
  }

  async delete(storageKey: string): Promise<void> {
    const targetPath = this.resolveKey(storageKey)
    try {
      await unlink(targetPath)
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') {
        return
      }
      throw error
    }
  }

  async exists(storageKey: string): Promise<boolean> {
    const targetPath = this.resolveKey(storageKey)
    try {
      const info = await stat(targetPath)
      return info.isFile()
    } catch (error) {
      if (isNodeError(error) && error.code === 'ENOENT') {
        return false
      }
      throw error
    }
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

const BLOCKED_HOSTNAMES = new Set(['localhost', 'localhost.localdomain'])
const BLOCKED_SUFFIXES = ['.local', '.internal', '.localhost']
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const DEFAULT_TIMEOUT_MS = 5000
const DEFAULT_MAX_BYTES = 1536 * 1024
const DEFAULT_MAX_REDIRECTS = 5

function isDisallowedIpv4Parts(a: number, b: number, c: number, d: number): boolean {
  if (
    a < 0 || a > 255 ||
    b < 0 || b > 255 ||
    c < 0 || c > 255 ||
    d < 0 || d > 255
  ) {
    return true
  }
  if (a === 0) return true // 0.0.0.0/8 unspecified / current network
  if (a === 10) return true // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 CGNAT
  if (a === 127) return true // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 private
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return true // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
  return false
}

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const nums: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (value < 0 || value > 255) return null
    nums.push(value)
  }
  return [nums[0], nums[1], nums[2], nums[3]]
}

function parseIpv6Groups(raw: string): number[] | null {
  const noZone = raw.split('%')[0]
  const doubleColonParts = noZone.split('::')
  if (doubleColonParts.length > 2) return null

  const parseSide = (side: string): number[] | null => {
    if (!side) return []
    const tokens = side.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null
        const v4 = parseIpv4(token)
        if (!v4) return null
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null
        out.push(Number.parseInt(token, 16))
      }
    }
    return out
  }

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0])
    return groups && groups.length === 8 ? groups : null
  }
  const left = parseSide(doubleColonParts[0])
  const right = parseSide(doubleColonParts[1])
  if (!left || !right || left.length + right.length >= 8) return null
  const missing = 8 - left.length - right.length
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

export function isDisallowedIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '')
  const family = isIP(cleaned)
  if (family === 4) {
    const v4 = parseIpv4(cleaned)
    return !v4 || isDisallowedIpv4Parts(v4[0], v4[1], v4[2], v4[3])
  }
  if (family === 6) {
    const groups = parseIpv6Groups(cleaned)
    if (!groups) return true
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
    // Unspecified ::
    if (groups.every(g => g === 0)) return true
    // Loopback ::1
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) {
      return true
    }
    // IPv4-mapped ::ffff:0:0/96
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      return isDisallowedIpv4Parts(g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff)
    }
    // IPv4-compatible ::/96
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return isDisallowedIpv4Parts(g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff)
    }
    // NAT64 well-known prefix 64:ff9b::/96
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return isDisallowedIpv4Parts(g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff)
    }
    // Discard 100::/64
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true
    // Unique local fc00::/7
    if ((g0 & 0xfe00) === 0xfc00) return true
    // Link-local fe80::/10
    if ((g0 & 0xffc0) === 0xfe80) return true
    // Site-local fec0::/10
    if ((g0 & 0xffc0) === 0xfec0) return true
    // Multicast ff00::/8
    if ((g0 & 0xff00) === 0xff00) return true
    // Documentation 2001:db8::/32
    if (g0 === 0x2001 && g1 === 0x0db8) return true
    return false
  }
  return true
}

export interface NodeHttpFetcherOptions {
  resolveHost?: (hostname: string) => Promise<string[]>
  maxRedirects?: number
}

async function defaultResolveHost(hostname: string): Promise<string[]> {
  const results = await dnsLookup(hostname, { all: true, verbatim: true })
  return results.map(entry => entry.address)
}

export class NodeHttpFetcher implements HttpFetcher {
  private readonly resolveHost: (hostname: string) => Promise<string[]>
  private readonly maxRedirects: number

  constructor(opts: NodeHttpFetcherOptions = {}) {
    this.resolveHost = opts.resolveHost ?? defaultResolveHost
    this.maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS
  }

  async validatePublicUrl(rawUrl: string): Promise<URL> {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      throw new CoreError(400, 'URL must be a non-empty string')
    }
    if (/[\s\x00-\x1f\x7f]/.test(rawUrl)) {
      throw new CoreError(400, 'URL contains unsafe whitespace or control characters')
    }
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      throw new CoreError(400, 'Invalid URL')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new CoreError(400, 'URL must use http or https')
    }
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
    if (!hostname) {
      throw new CoreError(400, 'URL must include a host')
    }
    if (
      BLOCKED_HOSTNAMES.has(hostname) ||
      BLOCKED_SUFFIXES.some(suffix => hostname.endsWith(suffix))
    ) {
      throw new CoreError(403, 'Private or local host is not allowed')
    }
    if (isIP(hostname) !== 0) {
      if (isDisallowedIp(hostname)) {
        throw new CoreError(403, 'Private or local IP is not allowed')
      }
      return parsed
    }

    let ips: string[]
    try {
      ips = await this.resolveHost(hostname)
    } catch {
      throw new CoreError(403, `Unable to resolve host ${hostname}`)
    }
    if (ips.length === 0) {
      throw new CoreError(403, 'Host resolved to no addresses')
    }
    for (const ip of ips) {
      if (isDisallowedIp(ip)) {
        throw new CoreError(403, 'Host resolves to a private or local address')
      }
    }
    return parsed
  }

  async fetch(url: string, opts: HttpFetchOptions = {}): Promise<HttpFetchResponse> {
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
    const deadline = Date.now() + timeoutMs

    let currentUrl = url
    for (let redirectCount = 0; redirectCount <= this.maxRedirects; redirectCount += 1) {
      await this.validatePublicUrl(currentUrl)
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        throw new CoreError(504, 'HTTP request timed out')
      }

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), remainingMs)
      try {
        const res = await fetch(currentUrl, {
          method: 'GET',
          headers: opts.headers,
          redirect: 'manual',
          signal: controller.signal,
        })

        if (REDIRECT_STATUSES.has(res.status)) {
          const location = res.headers.get('location')?.trim()
          await res.body?.cancel().catch(() => undefined)
          if (!location || redirectCount === this.maxRedirects) {
            return {
              status: res.status,
              url: currentUrl,
              headers: collectHeaders(res.headers),
              body: new Uint8Array(0),
            }
          }
          currentUrl = new URL(location, currentUrl).toString()
          continue
        }

        const body = await readBodyBounded(res, maxBytes)
        return {
          status: res.status,
          url: currentUrl,
          headers: collectHeaders(res.headers),
          body,
        }
      } finally {
        clearTimeout(timer)
      }
    }

    throw new CoreError(502, 'Too many redirects')
  }
}

function collectHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  headers.forEach((value, key) => {
    result[key.toLowerCase()] = value
  })
  return result
}

async function readBodyBounded(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (!res.body || maxBytes <= 0) {
    await res.body?.cancel().catch(() => undefined)
    return new Uint8Array(0)
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      const remaining = maxBytes - total
      if (remaining <= 0) {
        await reader.cancel().catch(() => undefined)
        break
      }
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining))
        total += remaining
        await reader.cancel().catch(() => undefined)
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }

  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}
