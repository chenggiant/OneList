/** Generates OneList app icons (PNG/ICO/ICNS) from the brand mark used in index.html. */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUILD_DIR = path.join(ROOT, 'build')

// Brand palette from index.html / manifest.webmanifest.
const BLUE = [0x00, 0x7a, 0xb8]
const WHITE = [0xff, 0xff, 0xff]
const SKY = [0xba, 0xe6, 0xfd]

// Shapes in the 32x32 source logo coordinate space.
const SHAPES = [
  { kind: 'roundRect', x: 0, y: 0, w: 32, h: 32, r: 8, color: BLUE },
  { kind: 'circle', cx: 10, cy: 10.5, r: 2.4, color: WHITE },
  { kind: 'roundRect', x: 15, y: 9, w: 10, h: 3, r: 1.5, color: WHITE },
  { kind: 'circle', cx: 13, cy: 17, r: 2, color: SKY },
  { kind: 'roundRect', x: 17.5, y: 15.75, w: 7.5, h: 2.5, r: 1.25, color: SKY },
  { kind: 'circle', cx: 10, cy: 23, r: 2.4, color: WHITE },
  { kind: 'roundRect', x: 15, y: 21.5, w: 8.5, h: 3, r: 1.5, color: WHITE },
]

function insideRoundRect(x, y, s) {
  const { x: rx, y: ry, w, h, r } = s
  const clampedX = Math.min(Math.max(x, rx + r), rx + w - r)
  const clampedY = Math.min(Math.max(y, ry + r), ry + h - r)
  const dx = x - clampedX
  const dy = y - clampedY
  return dx * dx + dy * dy <= r * r
}

function shapeAt(x, y) {
  let hit = null
  for (const shape of SHAPES) {
    const covered = shape.kind === 'circle'
      ? (x - shape.cx) ** 2 + (y - shape.cy) ** 2 <= shape.r ** 2
      : insideRoundRect(x, y, shape)
    if (covered) hit = shape
  }
  return hit
}

/** Render premultiplied RGBA float pixels at `size` with supersampling. */
function renderMaster(size = 1024, samples = 2) {
  // Match the web app icon exactly (full-bleed rounded square, no padding).
  const margin = 0
  const scale = (size - margin * 2) / 32
  const pixels = new Float32Array(size * size * 4)
  const total = samples * samples
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const fx = px + (sx + 0.5) / samples
          const fy = py + (sy + 0.5) / samples
          const ux = (fx - margin) / scale
          const uy = (fy - margin) / scale
          if (ux < 0 || ux > 32 || uy < 0 || uy > 32) continue
          const hit = shapeAt(ux, uy)
          if (!hit) continue
          r += hit.color[0]
          g += hit.color[1]
          b += hit.color[2]
          a += 255
        }
      }
      const idx = (py * size + px) * 4
      if (a > 0) {
        // Store premultiplied channels (color * coverage).
        pixels[idx] = r / total
        pixels[idx + 1] = g / total
        pixels[idx + 2] = b / total
        pixels[idx + 3] = a / total
      }
    }
  }
  return { size, pixels }
}

/** Box-downsample a premultiplied master to a square size. */
function resize(master, target) {
  if (target === master.size) return master
  const factor = master.size / target
  const pixels = new Float32Array(target * target * 4)
  for (let py = 0; py < target; py += 1) {
    const y0 = Math.round(py * factor)
    const y1 = Math.min(master.size, Math.round((py + 1) * factor))
    for (let px = 0; px < target; px += 1) {
      const x0 = Math.round(px * factor)
      const x1 = Math.min(master.size, Math.round((px + 1) * factor))
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let count = 0
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const idx = (y * master.size + x) * 4
          r += master.pixels[idx]
          g += master.pixels[idx + 1]
          b += master.pixels[idx + 2]
          a += master.pixels[idx + 3]
          count += 1
        }
      }
      const outIdx = (py * target + px) * 4
      if (count > 0) {
        pixels[outIdx] = r / count
        pixels[outIdx + 1] = g / count
        pixels[outIdx + 2] = b / count
        pixels[outIdx + 3] = a / count
      }
    }
  }
  return { size: target, pixels }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crc])
}

function encodePng(image) {
  const { size, pixels } = image
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // RGBA
  header[10] = 0
  header[11] = 0
  header[12] = 0

  const stride = size * 4 + 1
  const raw = Buffer.alloc(size * stride)
  let o = 0
  for (let y = 0; y < size; y += 1) {
    raw[o] = 0 // filter: none
    o += 1
    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 4
      const a = pixels[idx + 3]
      if (a <= 0) {
        raw[o] = 0
        raw[o + 1] = 0
        raw[o + 2] = 0
        raw[o + 3] = 0
      } else {
        // Un-premultiply back to straight RGBA.
        const scale = 255 / a
        raw[o] = Math.max(0, Math.min(255, Math.round(pixels[idx] * scale)))
        raw[o + 1] = Math.max(0, Math.min(255, Math.round(pixels[idx + 1] * scale)))
        raw[o + 2] = Math.max(0, Math.min(255, Math.round(pixels[idx + 2] * scale)))
        raw[o + 3] = Math.max(0, Math.min(255, Math.round(a)))
      }
      o += 4
    }
  }
  if (o !== raw.length) {
    throw new Error(`PNG encoder wrote ${o} bytes, expected ${raw.length}`)
  }

  const idat = zlib.deflateSync(raw, { level: 9 })
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function encodeIco(pngs) {
  // ICONDIR header + ICONDIRENTRY per image (PNG payloads).
  const count = pngs.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)
  const entries = []
  let offset = 6 + count * 16
  for (const { size, data } of pngs) {
    const entry = Buffer.alloc(16)
    entry[0] = size >= 256 ? 0 : size
    entry[1] = size >= 256 ? 0 : size
    entry[2] = 0
    entry[3] = 0
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32BE(0, 8)
    // ICONDIRENTRY fields are little-endian.
    entry.writeUInt32LE(data.length, 8)
    entry.writeUInt32LE(offset, 12)
    entries.push(entry)
    offset += data.length
  }
  return Buffer.concat([header, ...entries, ...pngs.map(p => p.data)])
}

export function generateIcons() {
  mkdirSync(BUILD_DIR, { recursive: true })
  const master = renderMaster(1024, 2)
  let opaqueSamples = 0
  for (let i = 3; i < master.pixels.length; i += 4) {
    if (master.pixels[i] > 0) opaqueSamples += 1
  }
  if (opaqueSamples < master.size * master.size * 0.5) {
    throw new Error(`Icon render produced too few opaque pixels (${opaqueSamples})`)
  }

  const iconSizes = {
    16: null,
    32: null,
    64: null,
    128: null,
    256: null,
    512: null,
    1024: null,
  }
  const cache = new Map()
  for (const size of Object.keys(iconSizes).map(Number)) {
    const img = resize(master, size)
    cache.set(size, encodePng(img))
  }

  writeFileSync(path.join(BUILD_DIR, 'icon.png'), cache.get(1024))

  // Windows .ico
  const icoSizes = [16, 24, 32, 48, 64, 128, 256]
  const icoPngs = icoSizes.map((size) => {
    const data = cache.get(size) ?? encodePng(resize(master, size))
    return { size, data }
  })
  writeFileSync(path.join(BUILD_DIR, 'icon.ico'), encodeIco(icoPngs))

  // Linux iconset directory
  const linuxDir = path.join(BUILD_DIR, 'icons')
  mkdirSync(linuxDir, { recursive: true })
  for (const size of [16, 32, 48, 64, 128, 256, 512, 1024]) {
    const data = cache.get(size) ?? encodePng(resize(master, size))
    writeFileSync(path.join(linuxDir, `${size}x${size}.png`), data)
  }

  // macOS .icns via iconutil when available.
  if (process.platform === 'darwin' && commandExists('iconutil')) {
    const iconset = path.join(BUILD_DIR, 'icon.iconset')
    rmSync(iconset, { recursive: true, force: true })
    mkdirSync(iconset, { recursive: true })
    const mapping = [
      [16, 'icon_16x16.png'],
      [32, 'icon_16x16@2x.png'],
      [32, 'icon_32x32.png'],
      [64, 'icon_32x32@2x.png'],
      [128, 'icon_128x128.png'],
      [256, 'icon_128x128@2x.png'],
      [256, 'icon_256x256.png'],
      [512, 'icon_256x256@2x.png'],
      [512, 'icon_512x512.png'],
      [1024, 'icon_512x512@2x.png'],
    ]
    for (const [size, name] of mapping) {
      const data = cache.get(size) ?? encodePng(resize(master, size))
      writeFileSync(path.join(iconset, name), data)
    }
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(BUILD_DIR, 'icon.icns')], {
      stdio: 'pipe',
    })
    rmSync(iconset, { recursive: true, force: true })
  }

  return {
    png: path.join(BUILD_DIR, 'icon.png'),
    ico: path.join(BUILD_DIR, 'icon.ico'),
    icns: existsSync(path.join(BUILD_DIR, 'icon.icns')) ? path.join(BUILD_DIR, 'icon.icns') : null,
  }
}

function commandExists(cmd) {
  try {
    execFileSync('which', [cmd], { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

const isDirectEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectEntry) {
  const result = generateIcons()
  console.log('[icons] generated', Object.entries(result).filter(([, v]) => v).map(([k, v]) => `${k}: ${path.relative(ROOT, v)}`).join(', '))
}
