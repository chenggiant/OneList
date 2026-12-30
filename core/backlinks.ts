import type { BacklinkEntry, RichText } from '../src/domain.ts'
import type { SqliteDriver } from './driver.ts'
import {
  TITLE_LINK_PATTERN,
  backlinkEntries,
  parseRichTextSafe,
  utf16Length,
  type DocumentBacklinkEntry,
} from './documents.ts'

const CHUNK_SIZE = 500
const ASCII_ONLY_RE = /^[\x00-\x7f]*$/

function hasLinks(document: RichText): boolean {
  return document.text.includes('[[') || document.marks.some(mark => mark.kind === 'reference')
}

function collectTargets(
  document: RichText,
  explicitTargets: Set<string>,
  neededTitles: Set<string>,
): void {
  for (const mark of document.marks) {
    if (mark.kind === 'reference') {
      explicitTargets.add(mark.target)
    }
  }
  if (document.text.includes('[[')) {
    const re = new RegExp(TITLE_LINK_PATTERN.source, 'g')
    let match: RegExpExecArray | null
    while ((match = re.exec(document.text)) !== null) {
      const title = match[1]
      if (title && title.trim()) {
        neededTitles.add(title)
      }
    }
  }
}

function nodeBacklinkEntries(
  textDoc: RichText | null,
  noteDoc: RichText | null,
  resolvers: {
    targetExists: (id: string) => boolean
    resolveTitle: (title: string) => string | undefined
  },
): DocumentBacklinkEntry[] {
  const entries: DocumentBacklinkEntry[] = []
  if (textDoc !== null && hasLinks(textDoc)) {
    entries.push(...backlinkEntries(textDoc, resolvers))
  }
  if (noteDoc !== null && hasLinks(noteDoc)) {
    const noteBase = (textDoc !== null ? utf16Length(textDoc.text) : 0) + 1
    for (const entry of backlinkEntries(noteDoc, resolvers)) {
      entries.push({
        target_node_id: entry.target_node_id,
        start_offset: entry.start_offset + noteBase,
        end_offset: entry.end_offset + noteBase,
        display_text: entry.display_text,
      })
    }
  }
  return entries
}

function* chunks<T>(values: readonly T[], size = CHUNK_SIZE): Generator<T[]> {
  for (let i = 0; i < values.length; i += size) {
    yield values.slice(i, i + size)
  }
}

function foldTitle(title: string): string {
  return title.toLowerCase()
}

interface NodeDocRow {
  id: string
  text_json: string | null
  note_json: string | null
}

interface NodeIdRow {
  id: string
}

interface NodeTitleRow {
  id: string
  title: unknown
}

async function rebuildSelected(db: SqliteDriver, selectedIds: Set<string>): Promise<void> {
  const ids = [...selectedIds]
  for (const chunk of chunks(ids)) {
    const placeholders = chunk.map(() => '?').join(',')
    await db.run(`DELETE FROM backlinks WHERE source_node_id IN (${placeholders})`, chunk)
  }

  const linkedSources: Array<[string, RichText | null, RichText | null]> = []
  const explicitTargets = new Set<string>()
  const neededTitles = new Set<string>()

  for (const chunk of chunks(ids)) {
    const placeholders = chunk.map(() => '?').join(',')
    const rows = await db.all<NodeDocRow>(
      `SELECT id, text_json, note_json FROM nodes WHERE id IN (${placeholders})`,
      chunk,
    )
    for (const row of rows) {
      const textDoc = parseRichTextSafe(row.text_json)
      const noteDoc = parseRichTextSafe(row.note_json)
      const textHas = textDoc !== null && hasLinks(textDoc)
      const noteHas = noteDoc !== null && hasLinks(noteDoc)
      if (!textHas && !noteHas) continue
      linkedSources.push([row.id, textDoc, noteDoc])
      if (textHas && textDoc !== null) {
        collectTargets(textDoc, explicitTargets, neededTitles)
      }
      if (noteHas && noteDoc !== null) {
        collectTargets(noteDoc, explicitTargets, neededTitles)
      }
    }
  }

  if (linkedSources.length === 0) {
    return
  }

  const existing = new Set<string>()
  if (explicitTargets.size > 0) {
    for (const chunk of chunks([...explicitTargets])) {
      const placeholders = chunk.map(() => '?').join(',')
      const rows = await db.all<NodeIdRow>(
        `SELECT id FROM nodes WHERE id IN (${placeholders})`,
        chunk,
      )
      for (const row of rows) {
        existing.add(row.id)
      }
    }
  }

  const titles = new Map<string, string>()
  if (neededTitles.size > 0) {
    const allAscii = [...neededTitles].every(title => ASCII_ONLY_RE.test(title))
    if (allAscii) {
      const lowerKeys = [...new Set([...neededTitles].map(title => title.toLowerCase()))]
      for (const chunk of chunks(lowerKeys)) {
        const placeholders = chunk.map(() => '?').join(',')
        const rows = await db.all<NodeTitleRow>(
          `SELECT id, json_extract(text_json, '$.text') AS title ` +
            `FROM nodes WHERE lower(json_extract(text_json, '$.text')) IN (${placeholders}) ` +
            `ORDER BY rowid`,
          chunk,
        )
        for (const row of rows) {
          if (typeof row.title === 'string') {
            const key = foldTitle(row.title)
            if (!titles.has(key)) {
              titles.set(key, row.id)
            }
          }
        }
      }
    } else {
      const rows = await db.all<{ id: string; text_json: string }>(
        'SELECT id, text_json FROM nodes ORDER BY rowid',
      )
      for (const row of rows) {
        let raw: unknown
        try {
          raw = JSON.parse(row.text_json)
        } catch {
          continue
        }
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const title = (raw as Record<string, unknown>).text
          if (typeof title === 'string') {
            const key = foldTitle(title)
            if (!titles.has(key)) {
              titles.set(key, row.id)
            }
          }
        }
      }
    }
  }

  const resolvers = {
    targetExists: (id: string) => existing.has(id),
    resolveTitle: (title: string) => titles.get(foldTitle(title)),
  }

  for (const [sourceId, textDoc, noteDoc] of linkedSources) {
    const entries = nodeBacklinkEntries(textDoc, noteDoc, resolvers)
    for (const entry of entries) {
      await db.run(
        'INSERT OR REPLACE INTO backlinks(source_node_id, target_node_id, start_offset, end_offset, display_text) ' +
          'VALUES (?, ?, ?, ?, ?)',
        [sourceId, entry.target_node_id, entry.start_offset, entry.end_offset, entry.display_text],
      )
    }
  }
}

async function rebuildMany(db: SqliteDriver, sourceIds: Iterable<string> | null): Promise<void> {
  if (sourceIds !== null) {
    const selectedIds = new Set(sourceIds)
    if (selectedIds.size === 0) return
    await rebuildSelected(db, selectedIds)
    return
  }

  await db.run('DELETE FROM backlinks')
  const existing = new Set<string>()
  const titles = new Map<string, string>()
  const sources = await db.all<NodeDocRow>(
    'SELECT id, text_json, note_json FROM nodes ORDER BY rowid',
  )

  for (const row of sources) {
    existing.add(row.id)
    if (row.text_json) {
      try {
        const raw: unknown = JSON.parse(row.text_json)
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const title = (raw as Record<string, unknown>).text
          if (typeof title === 'string') {
            const key = foldTitle(title)
            if (!titles.has(key)) {
              titles.set(key, row.id)
            }
          }
        }
      } catch {
        // Ignore malformed text_json while indexing titles.
      }
    }
  }

  const resolvers = {
    targetExists: (id: string) => existing.has(id),
    resolveTitle: (title: string) => titles.get(foldTitle(title)),
  }

  for (const row of sources) {
    const textDoc = parseRichTextSafe(row.text_json)
    const noteDoc = parseRichTextSafe(row.note_json)
    const entries = nodeBacklinkEntries(textDoc, noteDoc, resolvers)
    for (const entry of entries) {
      await db.run(
        'INSERT OR REPLACE INTO backlinks(source_node_id, target_node_id, start_offset, end_offset, display_text) ' +
          'VALUES (?, ?, ?, ?, ?)',
        [row.id, entry.target_node_id, entry.start_offset, entry.end_offset, entry.display_text],
      )
    }
  }
}

export async function rebuildBacklinksForNode(
  db: SqliteDriver,
  sourceNodeId: string,
): Promise<void> {
  await rebuildMany(db, [sourceNodeId])
}

export async function rebuildBacklinksForNodes(
  db: SqliteDriver,
  sourceNodeIds: Iterable<string>,
): Promise<void> {
  await rebuildMany(db, sourceNodeIds)
}

export async function rebuildAllBacklinks(db: SqliteDriver): Promise<void> {
  await rebuildMany(db, null)
}

export async function listAllBacklinks(db: SqliteDriver): Promise<BacklinkEntry[]> {
  return db.all<BacklinkEntry>(
    'SELECT source_node_id, target_node_id, start_offset, end_offset, display_text ' +
      'FROM backlinks ORDER BY target_node_id, source_node_id, start_offset',
  )
}

export async function listBacklinksForTarget(
  db: SqliteDriver,
  targetNodeId: string,
): Promise<BacklinkEntry[]> {
  return db.all<BacklinkEntry>(
    'SELECT source_node_id, target_node_id, start_offset, end_offset, display_text ' +
      'FROM backlinks WHERE target_node_id = ? ORDER BY source_node_id, start_offset',
    [targetNodeId],
  )
}

export async function listBacklinksForSource(
  db: SqliteDriver,
  sourceNodeId: string,
): Promise<BacklinkEntry[]> {
  return db.all<BacklinkEntry>(
    'SELECT source_node_id, target_node_id, start_offset, end_offset, display_text ' +
      'FROM backlinks WHERE source_node_id = ? ORDER BY target_node_id, start_offset',
    [sourceNodeId],
  )
}
