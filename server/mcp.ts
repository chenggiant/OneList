/**
 * Local Model Context Protocol (MCP) JSON-RPC 2.0 server over stdio for OneList.
 *
 * Zero external MCP dependencies: uses Node built-in readline + JSON-RPC 2.0 framing
 * backed by OneList's TypeScript SQLite core. Import `handleMcpRequest` for
 * deterministic unit testing against an isolated database.
 */

import * as path from 'node:path'
import process from 'node:process'
import * as readline from 'node:readline'
import { fileURLToPath } from 'node:url'

import { CoreError, ROOT_PLACEMENT_ID } from '../core/driver.ts'
import { LAYOUT_MODES } from '../core/graph.ts'
import { migrate } from '../core/migration.ts'
import {
  publicCompleteNode,
  publicCreateNode,
  publicDeleteNode,
  publicGetNode,
  publicListNodes,
  publicSearchNodes,
  publicUpdateNode,
} from '../core/workspaceMeta.ts'
import { FsBlobStore, openDatabase } from './sqliteDriver.ts'

export const APP_VERSION = '0.0.3'
export const MCP_PROTOCOL_VERSION = '2024-11-05'
export const SERVER_INFO = {
  name: 'onelist-mcp',
  version: APP_VERSION,
} as const

const SORTED_LAYOUT_MODES = [...LAYOUT_MODES].sort()

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(SERVER_DIR, '..')
export const PERSONAL_DATABASE = path.join(REPO_ROOT, 'data', 'loomtree.sqlite3')

export interface McpToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export const TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: 'list_nodes',
    description: "List child nodes under a parent placement (defaults to root 'home').",
    inputSchema: {
      type: 'object',
      properties: {
        parentId: {
          type: 'string',
          description: "Parent placement ID or shortcut code (defaults to 'home').",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_node',
    description: 'Get a single node by placementId along with its immediate children.',
    inputSchema: {
      type: 'object',
      properties: {
        placementId: {
          type: 'string',
          description: 'Placement ID of the node to read.',
        },
      },
      required: ['placementId'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_nodes',
    description:
      "Search the outline using OneList's full search syntax (tags, dates, operators, text).",
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search query string.',
        },
        rootPlacementId: {
          type: 'string',
          description: 'Optional subtree placement ID to scope search.',
        },
        showCompleted: {
          type: 'boolean',
          description: 'Whether to include completed nodes (default true).',
        },
        limit: {
          type: 'integer',
          minimum: 0,
          description: 'Optional maximum number of matching results.',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_node',
    description: "Create a new node under a parent placement (defaults to 'home').",
    inputSchema: {
      type: 'object',
      properties: {
        parentId: {
          type: 'string',
          description: "Parent placement ID or shortcut code (defaults to 'home').",
        },
        text: {
          type: 'string',
          description: 'Node title text.',
        },
        note: {
          type: 'string',
          description: 'Optional note text.',
        },
        layoutMode: {
          type: 'string',
          enum: SORTED_LAYOUT_MODES,
          description: "Optional layout mode (default 'list').",
        },
        position: {
          type: 'string',
          enum: ['top', 'bottom'],
          description: "Insert at 'top' or 'bottom' of parent's children (default 'bottom').",
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_node',
    description: "Update an existing node's text, note, layoutMode, or completed state.",
    inputSchema: {
      type: 'object',
      properties: {
        placementId: {
          type: 'string',
          description: 'Placement ID of the node to update.',
        },
        text: { type: 'string' },
        note: { type: 'string' },
        layoutMode: { type: 'string', enum: SORTED_LAYOUT_MODES },
        completed: { type: 'boolean' },
      },
      required: ['placementId'],
      additionalProperties: false,
    },
  },
  {
    name: 'complete_node',
    description: 'Mark a node completed (default true) or uncompleted (false).',
    inputSchema: {
      type: 'object',
      properties: {
        placementId: {
          type: 'string',
          description: 'Placement ID of the node to complete/uncomplete.',
        },
        completed: {
          type: 'boolean',
          description: 'Desired completed state (default true).',
        },
      },
      required: ['placementId'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_node',
    description: 'Delete a node placement from the outline (undoable via history).',
    inputSchema: {
      type: 'object',
      properties: {
        placementId: {
          type: 'string',
          description: 'Placement ID of the node to delete.',
        },
      },
      required: ['placementId'],
      additionalProperties: false,
    },
  },
]

export interface McpContext {
  dbPath?: string
  env?: Record<string, string | undefined>
  personalDbPath?: string
  maxHistory?: number
}

export interface JsonRpcSuccessResponse {
  jsonrpc: '2.0'
  id: unknown
  result: Record<string, unknown>
}

export interface JsonRpcErrorResponse {
  jsonrpc: '2.0'
  id: unknown
  error: {
    code: number
    message: string
  }
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse

class McpToolInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'McpToolInputError'
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseMaxHistory(env: Record<string, string | undefined>, override?: number): number | undefined {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 1) {
    return Math.floor(override)
  }
  const raw = env.LOOMTREE_MAX_HISTORY?.trim()
  if (!raw) return undefined
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : undefined
}

export function resolveMcpDbPath(ctx?: McpContext | string): string {
  const options: McpContext = typeof ctx === 'string' ? { dbPath: ctx } : (ctx ?? {})
  const env = options.env ?? process.env
  const personalDb = path.resolve(options.personalDbPath ?? PERSONAL_DATABASE)

  let resolved: string
  if (options.dbPath !== undefined && options.dbPath !== '') {
    resolved = path.resolve(options.dbPath)
  } else {
    const envDb = (env.LOOMTREE_DB ?? '').trim()
    resolved = envDb ? path.resolve(envDb) : personalDb
  }

  const appEnv = (env.APP_ENV ?? 'development').trim().toLowerCase()
  if (appEnv === 'test' && path.resolve(resolved) === personalDb) {
    throw new Error('Set LOOMTREE_DB or db_path to an isolated test database')
  }
  return resolved
}

function uploadsDirForDb(dbPath: string): string {
  const parsed = path.parse(dbPath)
  return path.join(parsed.dir, `${parsed.name}_uploads`)
}

async function withMcpDb<T>(
  dbPath: string,
  fn: (db: ReturnType<typeof openDatabase>, blobStore: FsBlobStore) => Promise<T>,
): Promise<T> {
  const db = openDatabase(dbPath, { readOnly: false })
  try {
    await migrate(db)
    const blobStore = new FsBlobStore(uploadsDirForDb(dbPath))
    return await fn(db, blobStore)
  } finally {
    await db.close()
  }
}

async function toolListNodes(
  args: Record<string, unknown>,
  dbPath: string,
): Promise<Record<string, unknown>> {
  const parentId = args.parentId
  if (parentId !== undefined && parentId !== null && typeof parentId !== 'string') {
    throw new McpToolInputError('parentId must be a string')
  }
  return withMcpDb(dbPath, async (db) => {
    return publicListNodes(db, (parentId as string | null | undefined) ?? null)
  })
}

async function toolGetNode(
  args: Record<string, unknown>,
  dbPath: string,
): Promise<Record<string, unknown>> {
  const placementId = args.placementId
  if (typeof placementId !== 'string' || !placementId.trim()) {
    throw new McpToolInputError('placementId is required')
  }
  const cleanId = placementId.trim()
  return withMcpDb(dbPath, async (db) => {
    try {
      return (await publicGetNode(db, cleanId)) as unknown as Record<string, unknown>
    } catch (err) {
      if (err instanceof CoreError && err.status === 404) {
        throw new McpToolInputError(`Node not found: ${cleanId}`)
      }
      throw err
    }
  })
}

async function toolSearchNodes(
  args: Record<string, unknown>,
  dbPath: string,
): Promise<Record<string, unknown>> {
  const query = args.query
  if (typeof query !== 'string') {
    throw new McpToolInputError('query must be a string')
  }
  const rootPid = args.rootPlacementId
  if (rootPid !== undefined && rootPid !== null && typeof rootPid !== 'string') {
    throw new McpToolInputError('rootPlacementId must be a string')
  }
  const showCompleted = args.showCompleted === undefined ? true : args.showCompleted
  if (typeof showCompleted !== 'boolean') {
    throw new McpToolInputError('showCompleted must be a boolean')
  }
  const limit = args.limit
  if (
    limit !== undefined &&
    limit !== null &&
    (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0)
  ) {
    throw new McpToolInputError('limit must be a non-negative integer')
  }
  return withMcpDb(dbPath, async (db) => {
    return publicSearchNodes(db, {
      query,
      rootPlacementId: (rootPid as string | null | undefined) ?? null,
      showCompleted,
      limit: (limit as number | null | undefined) ?? null,
    })
  })
}

async function toolCreateNode(
  args: Record<string, unknown>,
  dbPath: string,
  maxHistory?: number,
): Promise<Record<string, unknown>> {
  if (typeof args.text !== 'string') {
    throw new McpToolInputError('text must be a string')
  }
  if (args.parentId !== undefined && args.parentId !== null && typeof args.parentId !== 'string') {
    throw new McpToolInputError('parentId must be a string')
  }
  if (args.note !== undefined && args.note !== null && typeof args.note !== 'string') {
    throw new McpToolInputError('note must be a string')
  }
  const layoutMode = args.layoutMode === undefined || args.layoutMode === null ? 'list' : args.layoutMode
  if (typeof layoutMode !== 'string' || !LAYOUT_MODES.has(layoutMode)) {
    throw new McpToolInputError('Invalid layoutMode')
  }
  const position = args.position === undefined ? 'bottom' : args.position
  if (position !== 'top' && position !== 'bottom') {
    throw new McpToolInputError("position must be 'top' or 'bottom'")
  }
  return withMcpDb(dbPath, async (db, blobStore) => {
    return (await publicCreateNode(
      db,
      {
        parentId: args.parentId,
        text: args.text,
        note: args.note,
        layoutMode,
        position,
      },
      { blobStore, maxHistory },
    )) as unknown as Record<string, unknown>
  })
}

async function toolUpdateNode(
  args: Record<string, unknown>,
  dbPath: string,
  maxHistory?: number,
): Promise<Record<string, unknown>> {
  const placementId = args.placementId
  if (typeof placementId !== 'string' || !placementId.trim()) {
    throw new McpToolInputError('placementId is required')
  }
  const cleanId = placementId.trim()
  const patch: Record<string, unknown> = {}
  if ('text' in args) {
    if (typeof args.text !== 'string') throw new McpToolInputError('text must be a string')
    patch.text = args.text
  }
  if ('note' in args) {
    if (typeof args.note !== 'string') throw new McpToolInputError('note must be a string')
    patch.note = args.note
  }
  if ('layoutMode' in args) {
    if (typeof args.layoutMode !== 'string' || !LAYOUT_MODES.has(args.layoutMode)) {
      throw new McpToolInputError('Invalid layoutMode')
    }
    patch.layoutMode = args.layoutMode
  }
  if ('completed' in args) {
    if (typeof args.completed !== 'boolean') {
      throw new McpToolInputError('completed must be a boolean')
    }
    patch.completed = args.completed
  }

  return withMcpDb(dbPath, async (db, blobStore) => {
    try {
      return (await publicUpdateNode(db, cleanId, patch, {
        blobStore,
        maxHistory,
      })) as unknown as Record<string, unknown>
    } catch (err) {
      if (err instanceof CoreError && err.status === 404) {
        throw new McpToolInputError(`Node not found: ${cleanId}`)
      }
      throw err
    }
  })
}

async function toolCompleteNode(
  args: Record<string, unknown>,
  dbPath: string,
  maxHistory?: number,
): Promise<Record<string, unknown>> {
  const placementId = args.placementId
  if (typeof placementId !== 'string' || !placementId.trim()) {
    throw new McpToolInputError('placementId is required')
  }
  const completed = args.completed === undefined ? true : args.completed
  if (typeof completed !== 'boolean') {
    throw new McpToolInputError('completed must be a boolean')
  }
  const cleanId = placementId.trim()
  return withMcpDb(dbPath, async (db, blobStore) => {
    try {
      return (await publicCompleteNode(db, cleanId, completed, {
        blobStore,
        maxHistory,
      })) as unknown as Record<string, unknown>
    } catch (err) {
      if (err instanceof CoreError && err.status === 404) {
        throw new McpToolInputError(`Node not found: ${cleanId}`)
      }
      throw err
    }
  })
}

async function toolDeleteNode(
  args: Record<string, unknown>,
  dbPath: string,
  maxHistory?: number,
): Promise<Record<string, unknown>> {
  const placementId = args.placementId
  if (typeof placementId !== 'string' || !placementId.trim()) {
    throw new McpToolInputError('placementId is required')
  }
  const cleanId = placementId.trim()
  if (cleanId === ROOT_PLACEMENT_ID) {
    throw new McpToolInputError('Cannot delete root placement')
  }
  return withMcpDb(dbPath, async (db, blobStore) => {
    try {
      return await publicDeleteNode(db, cleanId, { blobStore, maxHistory })
    } catch (err) {
      if (err instanceof CoreError && err.status === 404) {
        throw new McpToolInputError(`Node not found: ${cleanId}`)
      }
      throw err
    }
  })
}

type ToolHandler = (
  args: Record<string, unknown>,
  dbPath: string,
  maxHistory?: number,
) => Promise<Record<string, unknown>>

const TOOL_HANDLERS: Readonly<Record<string, ToolHandler>> = {
  list_nodes: toolListNodes,
  get_node: toolGetNode,
  search_nodes: toolSearchNodes,
  create_node: toolCreateNode,
  update_node: toolUpdateNode,
  complete_node: toolCompleteNode,
  delete_node: toolDeleteNode,
}

function jsonrpcResult(id: unknown, result: Record<string, unknown>): JsonRpcSuccessResponse {
  return { jsonrpc: '2.0', id, result }
}

function jsonrpcError(id: unknown, code: number, message: string): JsonRpcErrorResponse {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

/**
 * Process one MCP JSON-RPC 2.0 message and return a response object (or null for notifications).
 */
export async function handleMcpRequest(
  msg: unknown,
  ctx?: McpContext | string,
): Promise<JsonRpcResponse | null> {
  if (!isPlainObject(msg) || msg.jsonrpc !== '2.0') {
    return jsonrpcError(
      isPlainObject(msg) ? (msg.id ?? null) : null,
      -32600,
      'Invalid Request',
    )
  }

  const method = msg.method
  if (typeof method !== 'string' || !method) {
    return jsonrpcError(msg.id ?? null, -32600, 'Invalid Request: missing method')
  }

  const isNotification = !('id' in msg)
  const reqId = msg.id ?? null
  const rawParams = msg.params === undefined || msg.params === null ? {} : msg.params
  if (!isPlainObject(rawParams)) {
    if (isNotification) return null
    return jsonrpcError(reqId, -32602, 'Invalid params: expected object')
  }

  if (
    method === 'notifications/initialized' ||
    (isNotification && method.startsWith('notifications/'))
  ) {
    return null
  }

  if (method === 'initialize') {
    return jsonrpcResult(reqId, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    })
  }

  if (method === 'ping') {
    return jsonrpcResult(reqId, {})
  }

  if (method === 'tools/list') {
    return jsonrpcResult(reqId, { tools: TOOL_DEFINITIONS })
  }

  if (method === 'tools/call') {
    const toolName = rawParams.name
    const rawArgs = rawParams.arguments === undefined || rawParams.arguments === null ? {} : rawParams.arguments
    if (typeof toolName !== 'string' || !(toolName in TOOL_HANDLERS)) {
      return jsonrpcError(reqId, -32602, `Unknown tool: ${String(toolName)}`)
    }
    if (!isPlainObject(rawArgs)) {
      return jsonrpcError(reqId, -32602, 'Tool arguments must be an object')
    }

    const options: McpContext = typeof ctx === 'string' ? { dbPath: ctx } : (ctx ?? {})
    const resolvedDb = resolveMcpDbPath(options)
    const maxHistory = parseMaxHistory(options.env ?? process.env, options.maxHistory)

    try {
      const payload = await TOOL_HANDLERS[toolName](rawArgs, resolvedDb, maxHistory)
      return jsonrpcResult(reqId, {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        isError: false,
      })
    } catch (err) {
      if (err instanceof CoreError || err instanceof McpToolInputError) {
        return jsonrpcResult(reqId, {
          content: [{ type: 'text', text: err.message }],
          isError: true,
        })
      }
      throw err
    }
  }

  if (isNotification) {
    return null
  }
  return jsonrpcError(reqId, -32601, `Method not found: ${method}`)
}

export const handleJsonRpcMessage = handleMcpRequest

/**
 * Run the OneList MCP server over stdio (newline-delimited JSON-RPC 2.0).
 */
export async function main(ctx?: McpContext): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  })

  for await (const rawLine of rl) {
    const line = rawLine.trim()
    if (!line) continue
    let response: JsonRpcResponse | null
    try {
      let msg: unknown
      try {
        msg = JSON.parse(line)
      } catch {
        response = jsonrpcError(null, -32700, 'Parse error')
        process.stdout.write(JSON.stringify(response) + '\n')
        continue
      }
      response = await handleMcpRequest(msg, ctx)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Internal error'
      response = jsonrpcError(null, -32603, message)
    }
    if (response !== null) {
      process.stdout.write(JSON.stringify(response) + '\n')
    }
  }
}

const isDirectEntrypoint =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectEntrypoint) {
  void main().catch((err) => {
    const message = err instanceof Error ? err.stack || err.message : String(err)
    process.stderr.write(message + '\n')
    process.exitCode = 1
  })
}
