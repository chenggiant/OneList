export type SqlParam = string | number | null | Uint8Array

export interface SqlRunResult {
  changes: number
  lastInsertRowid?: number | bigint
}

export interface SqliteDriver {
  exec(sql: string): Promise<void>
  get<T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<T | undefined>
  all<T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<T[]>
  run(sql: string, params?: readonly SqlParam[]): Promise<SqlRunResult>
  transaction<T>(fn: () => Promise<T>): Promise<T>
  close?(): Promise<void>
}

export interface BlobStore {
  put(storageKey: string, data: Uint8Array): Promise<void>
  get(storageKey: string): Promise<Uint8Array | null>
  delete(storageKey: string): Promise<void>
  exists(storageKey: string): Promise<boolean>
}

export interface HttpFetchOptions {
  timeoutMs?: number
  maxBytes?: number
  headers?: Record<string, string>
}

export interface HttpFetchResponse {
  status: number
  url: string
  headers: Record<string, string>
  body: Uint8Array
}

export interface HttpFetcher {
  fetch(url: string, opts?: HttpFetchOptions): Promise<HttpFetchResponse>
}

export class CoreError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'CoreError'
    this.status = status
  }
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '')
  }
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  let hex = ''
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0')
  }
  return hex
}

export const ROOT_PLACEMENT_ID = 'home'
export const WORKSPACE_VERSION = 2
