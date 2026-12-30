import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

const bootstrapOpmlPath = fileURLToPath(new URL('../tests/e2e/bootstrap/workspace.opml', import.meta.url))

const freePort = () => new Promise((resolve, reject) => {
  const server = createServer()
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port
    server.close(() => resolve(port))
  })
  server.on('error', reject)
})
const apiPort = await freePort()
const webPort = await freePort()
const apiURL = `http://127.0.0.1:${apiPort}`
const webURL = `http://127.0.0.1:${webPort}`

const databaseDir = await mkdtemp(join(tmpdir(), 'loomtree-m1-'))
const processes = []
const launch = (command, args, env = {}) => {
  const child = spawn(command, args, {
    stdio: 'inherit', env: { ...process.env, ...env }, detached: true,
  })
  processes.push(child)
  return child
}
const stop = () => processes.forEach((child) => {
  if (child.pid && child.exitCode === null) {
    try { process.kill(-child.pid, 'SIGTERM') } catch { /* Process already exited. */ }
  }
})
process.on('SIGINT', () => { stop(); process.exit(130) })

async function ready(url) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try { if ((await fetch(url)).ok) return } catch { /* Server is starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw Error('Timed out waiting for ' + url)
}

try {
  launch(process.execPath, ['server/index.ts'], {
    LOOMTREE_HOST: '127.0.0.1',
    LOOMTREE_PORT: String(apiPort),
    APP_ENV: 'test',
    LOOMTREE_DB: join(databaseDir, 'e2e.sqlite3'),
  })
  launch('npm', ['run', 'dev', '--', '--host', '127.0.0.1', '--strictPort', '--port', String(webPort)], {
    LOOMTREE_API_ORIGIN: apiURL,
  })
  await Promise.all([ready(`${apiURL}/api/health`), ready(webURL)])
  const bootstrapOpml = await readFile(bootstrapOpmlPath, 'utf8').catch(() => '')
  if (bootstrapOpml.trim()) {
    const response = await fetch(`${apiURL}/api/import/opml`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ opml: bootstrapOpml }),
    })
    if (!response.ok) throw Error(`Failed to preload E2E bootstrap OPML: ${response.status} ${await response.text()}`)
  }
  const test = launch(process.execPath, ['node_modules/playwright/cli.js', 'test', ...process.argv.slice(2)], {
    CHROMIUM_PATH: process.env.CHROMIUM_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    E2E_API_URL: apiURL,
    E2E_BASE_URL: webURL,
  })
  const code = await new Promise((resolve) => test.on('exit', resolve))
  stop()
  process.exitCode = code
} finally {
  stop()
  await rm(databaseDir, { recursive: true, force: true })
}
