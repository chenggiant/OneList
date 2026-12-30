/** CLI entrypoint for OneList Node 26 HTTP server (`node server/index.ts`). */

import { pathToFileURL } from 'node:url'
import { createAppServer, type AppServerInstance } from './http.ts'

export async function startServer(): Promise<AppServerInstance> {
  const host = (process.env.LOOMTREE_HOST ?? process.env.ONELIST_HOST ?? '127.0.0.1').trim() || '127.0.0.1'
  const rawPort = (process.env.LOOMTREE_PORT ?? process.env.ONELIST_PORT ?? '8000').trim()
  const port = Number.parseInt(rawPort, 10)
  if (!Number.isFinite(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${rawPort}`)
  }

  const app = await createAppServer({
    host,
    port,
    dbPath: process.env.LOOMTREE_DB || undefined,
    appEnv: process.env.APP_ENV || undefined,
    skipBootstrap: process.env.LOOMTREE_SKIP_BOOTSTRAP === '1',
    forceBootstrap: process.env.LOOMTREE_BOOTSTRAP === '1',
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      app.server.off('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      app.server.off('error', onError)
      resolve()
    }
    app.server.once('error', onError)
    app.server.once('listening', onListening)
    app.server.listen(port, host)
  })

  if (app.bootstrapSeeded) {
    console.error(`[onelist] Seeded bootstrap workspace into ${app.config.dbPath}`)
  }
  console.error(`[onelist] Server v${app.config.version} listening on ${app.url()} (env=${app.config.appEnv})`)

  let shuttingDown = false
  const shutdown = (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    console.error(`[onelist] Received ${signal}, shutting down...`)
    app
      .close()
      .then(() => {
        process.exit(0)
      })
      .catch((err) => {
        console.error('[onelist] Shutdown error:', err)
        process.exit(1)
      })
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))

  return app
}

const isDirectEntry =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectEntry) {
  startServer().catch((err) => {
    console.error('[onelist] Failed to start server:', err)
    process.exit(1)
  })
}
