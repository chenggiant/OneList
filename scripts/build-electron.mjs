/** Bundles Electron main + preload with esbuild and generates app icons. */

import { readFileSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { generateIcons } from './generate-icons.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'dist-electron')
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true })
  await mkdir(OUT_DIR, { recursive: true })

  const shared = {
    bundle: true,
    platform: 'node',
    target: 'node24',
    external: ['electron'],
    logLevel: 'info',
    legalComments: 'none',
    define: {
      __ONELIST_VERSION__: JSON.stringify(pkg.version),
    },
  }

  await build({
    ...shared,
    entryPoints: [path.join(ROOT, 'electron/main.ts')],
    outfile: path.join(OUT_DIR, 'main.mjs'),
    format: 'esm',
  })

  await build({
    ...shared,
    entryPoints: [path.join(ROOT, 'electron/preload.ts')],
    outfile: path.join(OUT_DIR, 'preload.cjs'),
    format: 'cjs',
  })

  const icons = generateIcons()
  console.log(`[electron] built main.mjs + preload.cjs, icons: ${Object.entries(icons).filter(([, v]) => v).map(([k]) => k).join('/')}`)
}

main().catch((error) => {
  console.error('[electron] build failed:', error)
  process.exit(1)
})
