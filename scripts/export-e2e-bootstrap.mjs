/** Export the local LoomTree SQLite workspace (read-only) as E2E bootstrap OPML. */

import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { getWorkspaceSnapshot } from '../core/graph.ts'
import { exportOpml } from '../core/interchange.ts'
import { openDatabase } from '../server/sqliteDriver.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE_DB = path.resolve(process.env.LOOMTREE_DB || path.join(ROOT, 'data', 'loomtree.sqlite3'))
const OUTPUT_OPML = path.join(ROOT, 'tests', 'e2e', 'bootstrap', 'workspace.opml')

async function main() {
  if (!existsSync(SOURCE_DB)) {
    console.error(`Source database not found: ${SOURCE_DB}`)
    process.exit(1)
  }

  const db = openDatabase(SOURCE_DB, { readOnly: true })
  try {
    const data = await getWorkspaceSnapshot(db)
    const opml = await exportOpml(db)
    await mkdir(path.dirname(OUTPUT_OPML), { recursive: true })
    await writeFile(OUTPUT_OPML, `${opml}\n`, 'utf8')
    console.log(
      `Exported ${data.nodes.length} nodes and ${data.placements.length} placements to ${path.relative(ROOT, OUTPUT_OPML)}`,
    )
  } finally {
    await db.close()
  }
}

await main()
