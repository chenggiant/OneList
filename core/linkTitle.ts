/**
 * SSRF-hardened external link title resolver (YouTube oEmbed + HTML metadata).
 * Pure TypeScript + Web APIs (zero node:* imports).
 */

import { CoreError } from './driver.ts'
import type { HttpFetcher } from './driver.ts'

export const MAX_HTML_BYTES = 1536 * 1024
export const MAX_REDIRECTS = 5
export const MAX_TITLE_LENGTH = 240
export const CACHE_MAX_SIZE = 256
export const HIT_TTL_MS = 1800 * 1000
export const MISS_TTL_MS = 120 * 1000
export const REQUEST_TIMEOUT_MS = 5000

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
])

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{6,20}$/

const BLOCKED_HOSTNAMES = new Set(['localhost', 'localhost.localdomain'])
const BLOCKED_SUFFIXES = ['.local', '.internal', '.localhost']

const BLOCKED_TITLES = new Set([
  'just a moment...',
  'just a moment',
  'attention required',
  'attention required! | cloudflare',
  'access denied',
  '403 forbidden',
  '404 not found',
  'page not found',
  'error',
  'robot or human?',
  'are you a robot?',
  'verify you are human',
  'sign in',
  'log in',
  'login',
  'youtube',
  'before you continue to youtube',
  'checking your browser',
  'one moment, please...',
  'ddos-guard',
  'cloudflare',
  'redirecting...',
  'untitled',
])

export const REQUEST_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
    'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
}

export class InvalidLinkUrlError extends CoreError {
  constructor(message: string) {
    super(400, message)
    this.name = 'InvalidLinkUrlError'
  }
}

class BlockedLinkHostError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BlockedLinkHostError'
  }
}

export type ResolveHostFn = (hostname: string, port: number) => Promise<string[]> | string[]

export interface ResolveLinkTitleOptions {
  resolveHost?: ResolveHostFn
  useCache?: boolean
  timeoutMs?: number
}

interface CacheEntry {
  expiresAt: number
  value: string | null
}

const titleCache = new Map<string, CacheEntry>()

export function clearLinkTitleCache(): void {
  titleCache.clear()
}

function cacheGet(key: string): { hit: true; value: string | null } | { hit: false } {
  const entry = titleCache.get(key)
  if (!entry) return { hit: false }
  const now = Date.now()
  if (entry.expiresAt <= now) {
    titleCache.delete(key)
    return { hit: false }
  }
  // Refresh LRU order
  titleCache.delete(key)
  titleCache.set(key, entry)
  return { hit: true, value: entry.value }
}

function cacheSet(key: string, value: string | null): void {
  const ttl = value !== null ? HIT_TTL_MS : MISS_TTL_MS
  const expiresAt = Date.now() + ttl
  if (titleCache.has(key)) {
    titleCache.delete(key)
  }
  titleCache.set(key, { expiresAt, value })
  while (titleCache.size > CACHE_MAX_SIZE) {
    const oldest = titleCache.keys().next().value
    if (oldest !== undefined) {
      titleCache.delete(oldest)
    } else {
      break
    }
  }
}

function cleanTitle(raw: unknown, stripYoutubeSuffix = false): string | null {
  if (typeof raw !== 'string') return null
  let normalized = raw.replace(/\s+/g, ' ').trim()
  if (!normalized) return null
  if (stripYoutubeSuffix) {
    const stripped = normalized.replace(/\s*-\s*YouTube$/i, '').trim()
    if (stripped) {
      normalized = stripped
    }
  }
  if (BLOCKED_TITLES.has(normalized.toLowerCase())) {
    return null
  }
  if (normalized.length > MAX_TITLE_LENGTH) {
    normalized = normalized.slice(0, MAX_TITLE_LENGTH - 1).trimEnd() + '…'
  }
  return normalized
}

export function extractYoutubeVideoId(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    return null
  }
  const host = parsed.hostname.toLowerCase()
  if (!YOUTUBE_HOSTS.has(host)) return null
  const segments = parsed.pathname.split('/').filter(Boolean)
  let candidate: string | null = null
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    if (segments.length > 0) {
      candidate = segments[0]
    }
  } else if (parsed.pathname.replace(/\/+$/, '') === '/watch') {
    candidate = parsed.searchParams.get('v')
  } else if (segments.length >= 2 && (segments[0] === 'shorts' || segments[0] === 'live' || segments[0] === 'embed')) {
    candidate = segments[1]
  }
  if (candidate && YOUTUBE_VIDEO_ID_RE.test(candidate)) {
    return candidate
  }
  return null
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
  ndash: '\u2013',
  mdash: '\u2014',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201C',
  rdquo: '\u201D',
  hellip: '\u2026',
  copy: '\u00A9',
  reg: '\u00AE',
  trade: '\u2122',
  bull: '\u2022',
  middot: '\u00B7',
  times: '\u00D7',
  divide: '\u00F7',
  laquo: '\u00AB',
  raquo: '\u00BB',
  euro: '\u20AC',
  pound: '\u00A3',
  yen: '\u00A5',
  cent: '\u00A2',
  sect: '\u00A7',
  para: '\u00B6',
  deg: '\u00B0',
  plusmn: '\u00B1',
  rarr: '\u2192',
  larr: '\u2190',
  uarr: '\u2191',
  darr: '\u2193',
  harr: '\u2194',
  ensp: '\u2002',
  emsp: '\u2003',
  thinsp: '\u2009',
  zwnj: '\u200C',
  zwj: '\u200D',
  sbquo: '\u201A',
  bdquo: '\u201E',
  lsaquo: '\u2039',
  rsaquo: '\u203A',
}

const WIN1252_C1: Record<number, number> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
}

export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, body: string) => {
    if (body[0] === '#') {
      const isHex = body[1] === 'x' || body[1] === 'X'
      const rawCode = parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10)
      if (!Number.isFinite(rawCode) || rawCode <= 0 || rawCode > 0x10ffff) {
        return '\uFFFD'
      }
      if (rawCode >= 0xd800 && rawCode <= 0xdfff) {
        return '\uFFFD'
      }
      const mapped = WIN1252_C1[rawCode] ?? rawCode
      return String.fromCodePoint(mapped)
    }
    const lower = body.toLowerCase()
    if (lower in NAMED_HTML_ENTITIES) {
      return NAMED_HTML_ENTITIES[lower]
    }
    return match
  })
}

function parseHtmlTagAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  let i = 0
  const n = rawAttrs.length
  while (i < n) {
    while (i < n && /[\s/]/.test(rawAttrs[i])) i += 1
    if (i >= n) break
    const nameStart = i
    while (i < n && !/[\s=/>]/.test(rawAttrs[i])) i += 1
    const name = rawAttrs.slice(nameStart, i).toLowerCase()
    if (!name) {
      i += 1
      continue
    }
    while (i < n && /\s/.test(rawAttrs[i])) i += 1
    let value = ''
    if (i < n && rawAttrs[i] === '=') {
      i += 1
      while (i < n && /\s/.test(rawAttrs[i])) i += 1
      if (i < n && (rawAttrs[i] === '"' || rawAttrs[i] === "'")) {
        const quote = rawAttrs[i]
        i += 1
        const valStart = i
        while (i < n && rawAttrs[i] !== quote) i += 1
        value = rawAttrs.slice(valStart, i)
        if (i < n && rawAttrs[i] === quote) i += 1
      } else {
        const valStart = i
        while (i < n && !/[\s>]/.test(rawAttrs[i])) i += 1
        value = rawAttrs.slice(valStart, i)
      }
    }
    if (!(name in attrs)) {
      attrs[name] = decodeHtmlEntities(value)
    }
  }
  return attrs
}

export function extractHtmlTitle(htmlText: string): string | null {
  if (!htmlText) return null
  let ogTitle: string | null = null
  let twitterTitle: string | null = null
  const titleParts: string[] = []
  let inTitle = false

  let i = 0
  const n = htmlText.length
  while (i < n) {
    const lt = htmlText.indexOf('<', i)
    if (lt === -1) {
      if (inTitle) titleParts.push(htmlText.slice(i))
      break
    }
    if (inTitle && lt > i) {
      titleParts.push(htmlText.slice(i, lt))
    }

    // HTML comment <!-- ... -->
    if (htmlText.startsWith('<!--', lt)) {
      const endComment = htmlText.indexOf('-->', lt + 4)
      i = endComment === -1 ? n : endComment + 3
      continue
    }

    // Closing tag
    if (htmlText[lt + 1] === '/') {
      const gt = htmlText.indexOf('>', lt + 2)
      if (gt === -1) break
      const closeName = htmlText.slice(lt + 2, gt).trim().toLowerCase()
      if (closeName === 'title') {
        inTitle = false
      }
      i = gt + 1
      continue
    }

    // Declaration / PI <! ... > or <? ... >
    if (htmlText[lt + 1] === '!' || htmlText[lt + 1] === '?') {
      const gt = htmlText.indexOf('>', lt + 2)
      i = gt === -1 ? n : gt + 1
      continue
    }

    // Start tag: find matching '>' outside quotes
    let j = lt + 1
    while (j < n && /[A-Za-z0-9:-]/.test(htmlText[j])) j += 1
    const tagName = htmlText.slice(lt + 1, j).toLowerCase()
    if (!tagName) {
      if (inTitle) titleParts.push('<')
      i = lt + 1
      continue
    }

    let quote: string | null = null
    let gt = -1
    let k = j
    while (k < n) {
      const ch = htmlText[k]
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        gt = k
        break
      }
      k += 1
    }
    if (gt === -1) break

    const rawAttrs = htmlText.slice(j, gt)
    i = gt + 1

    // Skip <script> and <style> raw text bodies
    if (tagName === 'script' || tagName === 'style') {
      const closeRe = new RegExp(`</${tagName}\\s*>`, 'i')
      const rest = htmlText.slice(i)
      const match = closeRe.exec(rest)
      i = match ? i + match.index + match[0].length : n
      continue
    }

    if (tagName === 'title') {
      if (!rawAttrs.trimEnd().endsWith('/')) {
        inTitle = true
      }
      continue
    }

    if (tagName === 'meta') {
      const attrs = parseHtmlTagAttributes(rawAttrs)
      const content = (attrs.content ?? '').trim()
      if (!content) continue
      const prop = (attrs.property ?? '').trim().toLowerCase()
      const name = (attrs.name ?? '').trim().toLowerCase()
      if ((prop === 'og:title' || name === 'og:title') && !ogTitle) {
        ogTitle = content
      } else if ((name === 'twitter:title' || prop === 'twitter:title') && !twitterTitle) {
        twitterTitle = content
      }
    }
  }

  const decodedTitle = decodeHtmlEntities(titleParts.join(''))
  for (const candidate of [ogTitle, twitterTitle, decodedTitle]) {
    const cleaned = cleanTitle(candidate)
    if (cleaned) return cleaned
  }
  return null
}

function parseIpv4(raw: string): [number, number, number, number] | null {
  const parts = raw.split('.')
  if (parts.length !== 4) return null
  const octets: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    if (part.length > 1 && part[0] === '0') return null
    const val = Number(part)
    if (val < 0 || val > 255) return null
    octets.push(val)
  }
  return [octets[0], octets[1], octets[2], octets[3]]
}

function isDisallowedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets
  if (a === 0) return true // 0.0.0.0/8 unspecified / current network
  if (a === 10) return true // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 shared/CGNAT
  if (a === 127) return true // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 private
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return true // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false
}

function parseIpv6(raw: string): number[] | null {
  let addr = raw.trim()
  if (addr.startsWith('[') && addr.endsWith(']')) {
    addr = addr.slice(1, -1)
  }
  const zoneIdx = addr.indexOf('%')
  if (zoneIdx !== -1) {
    addr = addr.slice(0, zoneIdx)
  }
  if (!addr.includes(':')) return null

  const doubleColonParts = addr.split('::')
  if (doubleColonParts.length > 2) return null

  const parseSide = (side: string, allowIpv4Tail: boolean): number[] | null => {
    if (!side) return []
    const tokens = side.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]
      if (allowIpv4Tail && i === tokens.length - 1 && tok.includes('.')) {
        const ipv4 = parseIpv4(tok)
        if (!ipv4) return null
        out.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3])
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null
        out.push(parseInt(tok, 16))
      }
    }
    return out
  }

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0], true)
    return groups && groups.length === 8 ? groups : null
  }

  const left = parseSide(doubleColonParts[0], false)
  const right = parseSide(doubleColonParts[1], true)
  if (!left || !right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

function isDisallowedIpv6(groups: number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
  // Unspecified ::
  if (groups.every((g) => g === 0)) return true
  // Loopback ::1
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) {
    return true
  }
  // IPv4-mapped ::ffff:a.b.c.d
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isDisallowedIpv4([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff])
  }
  // NAT64 well-known prefix 64:ff9b::/96
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isDisallowedIpv4([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff])
  }
  // Unique local fc00::/7
  if ((g0 & 0xfe00) === 0xfc00) return true
  // Link-local fe80::/10 or site-local fec0::/10
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true
  // Multicast ff00::/8
  if ((g0 & 0xff00) === 0xff00) return true
  // Documentation 2001:db8::/32
  if (g0 === 0x2001 && g1 === 0x0db8) return true
  // Anything outside global unicast 2000::/3 is reserved/private/special
  if ((g0 & 0xe000) !== 0x2000) return true
  return false
}

export function isDisallowedIp(rawIp: string): boolean {
  const trimmed = rawIp.trim()
  const ipv4 = parseIpv4(trimmed)
  if (ipv4) return isDisallowedIpv4(ipv4)
  const ipv6 = parseIpv6(trimmed)
  if (ipv6) return isDisallowedIpv6(ipv6)
  return true
}

function validateHttpHref(href: string): { validated: string; parsed: URL } {
  if (typeof href !== 'string' || !href) {
    throw new InvalidLinkUrlError('link href must be a non-empty string')
  }
  if (href !== href.trim()) {
    throw new InvalidLinkUrlError('link href contains unsafe whitespace or control characters')
  }
  for (let i = 0; i < href.length; i += 1) {
    const code = href.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || /\s/.test(href[i])) {
      throw new InvalidLinkUrlError('link href contains unsafe whitespace or control characters')
    }
  }
  let parsed: URL
  try {
    parsed = new URL(href)
  } catch {
    throw new InvalidLinkUrlError('link href is not a valid URL')
  }
  const scheme = parsed.protocol.toLowerCase()
  if (scheme !== 'http:' && scheme !== 'https:') {
    throw new InvalidLinkUrlError('link URL must use http or https')
  }
  if (!parsed.host || !parsed.hostname) {
    throw new InvalidLinkUrlError('link URL must include a host')
  }
  return { validated: href, parsed }
}

export async function validatePublicUrl(url: string, resolveHost?: ResolveHostFn): Promise<string> {
  const { validated, parsed } = validateHttpHref(url)
  let hostname = parsed.hostname.toLowerCase()
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1)
  }
  hostname = hostname.replace(/\.+$/, '')
  if (!hostname) {
    throw new InvalidLinkUrlError('link URL must include a host')
  }
  if (BLOCKED_HOSTNAMES.has(hostname) || BLOCKED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    throw new BlockedLinkHostError('private or local host is not allowed')
  }
  const literalIpv4 = parseIpv4(hostname)
  if (literalIpv4) {
    if (isDisallowedIpv4(literalIpv4)) {
      throw new BlockedLinkHostError('private or local IP is not allowed')
    }
    return validated
  }
  const literalIpv6 = parseIpv6(hostname)
  if (literalIpv6) {
    if (isDisallowedIpv6(literalIpv6)) {
      throw new BlockedLinkHostError('private or local IP is not allowed')
    }
    return validated
  }
  if (resolveHost) {
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
    let ips: string[]
    try {
      ips = await resolveHost(hostname, port)
    } catch {
      throw new BlockedLinkHostError(`Unable to resolve host ${hostname}`)
    }
    if (!Array.isArray(ips) || ips.length === 0) {
      throw new BlockedLinkHostError('host resolved to no addresses')
    }
    for (const ipStr of ips) {
      if (isDisallowedIp(ipStr)) {
        throw new BlockedLinkHostError('host resolves to a private or local address')
      }
    }
  }
  return validated
}

function getHeader(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v
  }
  return undefined
}

function decodeResponseText(body: Uint8Array, contentTypeHeader?: string): string {
  let charset = 'utf-8'
  if (contentTypeHeader) {
    const match = /charset\s*=\s*["']?([^"';\s]+)/i.exec(contentTypeHeader)
    if (match && match[1]) {
      charset = match[1].trim()
    }
  }
  try {
    return new TextDecoder(charset).decode(body)
  } catch {
    return new TextDecoder('utf-8').decode(body)
  }
}

async function fetchYoutubeOembed(
  fetcher: HttpFetcher,
  videoId: string,
  opts: ResolveLinkTitleOptions,
): Promise<string | null> {
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`
  await validatePublicUrl(oembedUrl, opts.resolveHost)
  const response = await fetcher.fetch(oembedUrl, {
    timeoutMs: opts.timeoutMs ?? REQUEST_TIMEOUT_MS,
    maxBytes: MAX_HTML_BYTES,
    headers: REQUEST_HEADERS,
  })
  if (response.status !== 200) return null
  const text = new TextDecoder('utf-8').decode(response.body)
  const data: unknown = JSON.parse(text)
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  return cleanTitle((data as Record<string, unknown>).title, true)
}

async function fetchHtmlTitle(
  fetcher: HttpFetcher,
  initialUrl: string,
  opts: ResolveLinkTitleOptions,
): Promise<string | null> {
  let currentUrl = initialUrl
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    currentUrl = await validatePublicUrl(currentUrl, opts.resolveHost)
    const response = await fetcher.fetch(currentUrl, {
      timeoutMs: opts.timeoutMs ?? REQUEST_TIMEOUT_MS,
      maxBytes: MAX_HTML_BYTES,
      headers: REQUEST_HEADERS,
    })
    if (
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308
    ) {
      const location = (getHeader(response.headers, 'location') ?? '').trim()
      if (!location) return null
      try {
        currentUrl = new URL(location, currentUrl).toString()
      } catch {
        return null
      }
      continue
    }
    if (response.status >= 400) return null
    const contentType = (getHeader(response.headers, 'content-type') ?? '').toLowerCase()
    if (contentType && !contentType.includes('html') && !contentType.includes('xml')) {
      return null
    }
    const capped = response.body.length > MAX_HTML_BYTES ? response.body.subarray(0, MAX_HTML_BYTES) : response.body
    const htmlText = decodeResponseText(capped, contentType)
    const finalUrl = response.url || currentUrl
    let host = ''
    try {
      host = new URL(finalUrl).hostname.toLowerCase()
    } catch {
      host = ''
    }
    const title = extractHtmlTitle(htmlText)
    return cleanTitle(title, YOUTUBE_HOSTS.has(host))
  }
  return null
}

export async function resolveLinkTitle(
  url: string,
  fetcher: HttpFetcher,
  opts: ResolveLinkTitleOptions = {},
): Promise<string | null> {
  const raw = typeof url === 'string' ? url.trim() : ''
  if (!raw) {
    throw new InvalidLinkUrlError('url is required')
  }
  const { validated } = validateHttpHref(raw)

  const useCache = opts.useCache ?? true
  const videoId = extractYoutubeVideoId(validated)
  const cacheKey = videoId ? `yt:${videoId}` : validated
  if (useCache) {
    const cached = cacheGet(cacheKey)
    if (cached.hit) return cached.value
  }

  try {
    await validatePublicUrl(validated, opts.resolveHost)
  } catch (err) {
    if (err instanceof BlockedLinkHostError) {
      if (useCache) cacheSet(cacheKey, null)
      return null
    }
    throw err
  }

  let title: string | null = null
  if (videoId) {
    try {
      title = await fetchYoutubeOembed(fetcher, videoId, opts)
    } catch {
      title = null
    }
  }

  if (title === null) {
    try {
      title = await fetchHtmlTitle(fetcher, validated, opts)
    } catch {
      title = null
    }
  }

  if (useCache) {
    cacheSet(cacheKey, title)
  }
  return title
}

export async function fetchLinkTitle(
  url: string,
  fetcher: HttpFetcher,
  opts: ResolveLinkTitleOptions = {},
): Promise<{ title: string | null; url: string }> {
  const raw = typeof url === 'string' ? url.trim() : ''
  if (!raw) {
    throw new InvalidLinkUrlError('url is required')
  }
  const title = await resolveLinkTitle(raw, fetcher, opts)
  return { url: raw, title }
}
