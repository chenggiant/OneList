# LoomTree architecture reference

This document describes the architecture, invariants, data models, HTTP routes, command operations, MCP tools, DOM contract, and regression test gates for LoomTree. Some release identifiers use the name **OneList**, including the PWA manifest, `onelist://` deep links, `ONELIST_API_KEY`, and `onelist-mcp`.

For user-facing behavior, see [recon.md](recon.md). For database DDL, see [schema.sql](schema.sql). For feature status, see [features.csv](features.csv).

## Stack

LoomTree is a personal, single-user, local-first outliner. It runs as one local process with one SQLite file and one DB-adjacent `uploads/` directory. There is no account system, tenant model, billing, mail service, Redis, queue, or external database process.

| Layer | Choice |
| --- | --- |
| Backend / Core | Node.js 26+ TypeScript (`core/` platform-agnostic core with zero `node:*` imports + `server/` Node HTTP/MCP host) |
| Persistence | Async `SqliteDriver` interface backed by Node 26 built-in `node:sqlite` (`server/sqliteDriver.ts`), WAL mode, parameterized SQL, explicit transactions, 14 tables in [schema.sql](schema.sql); ready for Electron/Capacitor SQLite drivers |
| Frontend | Vite, TypeScript, React 19, installable PWA (`public/manifest.webmanifest` with Web Share Target) |
| Styling | CSS custom properties for `light`, `dark`, and `system` themes, `sans`, `serif`, and `mono` fonts, and `default`, `compact`, and `comfortable` density |
| Automation | Local REST API under `/api/v1` and zero-dependency stdio MCP server (`server/mcp.ts`, `npm run mcp`) |
| Tests | Node test runner in `tests/core/*.test.mjs` (`npm run test:core`) and `tests/*.test.mjs` (`npm test`), and Playwright in `tests/e2e/` (`npm run test:e2e`) |

## Core invariants

### Separate nodes, child edges, and placements

- `nodes` stores content entities: `text_json`, `note_json`, `completed_at`, `layout_mode`, `column_width`, `created_at`, and `updated_at`.
- `child_edges` stores logical parent and child relationships and logical sibling order in `rank`.
- `placements` stores each materialized occurrence inside a parent placement. Each placement owns its local `is_collapsed` flag, `rank`, and `kind` (`root`, `edge`, or `mirror`).
- The root placement is a protected singleton with null `parent_placement_id`, null `node_id`, and null `child_edge_id`.
- Inserting between siblings computes a fractional ASCII LexoRank key through `rank_between`. LoomTree does not renumber unrelated siblings.
- Before executing `movePlacement`, `createMirror`, or `detachMirror`, the backend checks the node-level descendant closure. A cycle rolls back the transaction and returns HTTP `400`.
- `detachMirror` deep-copies the node and its logical child subtree. `deletePlacement` with `mode` set to `location` removes one occurrence. With `mode` set to `allMirrors`, it removes every occurrence of the node.
- `backlinks` indexes parsed `reference` marks and `[[Title]]` links in both `text_json` and `note_json`. Note offsets shift by `utf16_length(text) + 1` to avoid primary-key collisions.
- Client-generated IDs use 12-character hexadecimal suffixes.

### Keyboard, caret, and IME state machine

- Each keyboard command maps `(ViewMode, NodeState, CaretPos, KeyCombo)` to `(CommandOp, NextFocusedPlacementId, NextCaretOffset)`.
- Focus and selection restoration always runs through the Focus and Selection Manager in `src/caret.ts`. React renders do not preserve the caret.
- In multi-pane mode, `src/caret.ts` scopes DOM queries to one pane through `activePaneIdForElement`, `contentFor`, `noteFor`, `restoreCaret`, and `restoreNoteCaret`. Duplicate placements across panes do not steal focus from each other.
- Structural commands ignore events while `event.isComposing` is `true` or `event.keyCode === 229`.
- The plain-text editor `div[data-testid="node-content"][contenteditable="true"][role="textbox"]` stays uncontrolled between external updates. Tags, links, dates, notes, attachments, and previews render outside it.

### View and data separation

- Zoom is a `rootPlacementId` in the URL hash (`#/<placementId>`) and in per-pane state. Breadcrumbs derive from the placement parent chain and never mutate data.
- Multi-pane mode keeps an array of pane objects. Each pane stores its own `rootId`, `historyStack`, `historyIndex`, `query`, and `showCompleted`. All panes share the live workspace graph.
- Search is a read-only projection over placements. `core/workspaceMeta.ts` directly reuses `src/search.ts` and `src/dates.ts` for single-source-of-truth frontend and backend search parity. Search keeps matching placements and full ancestor paths, prunes unrelated branches, filters cards inside inline boards, highlights matches, and allows in-place editing.
- Board view projects a node when `layout_mode` is `board`, or projects Home when `settings.homeLayoutMode` is `board`. Direct children render as columns and grandchildren render as cards. Drag and resize actions use standard placement and node commands.

### Incremental delta undo and redo

- Browser `contenteditable` undo is not the history source.
- `operations` stores row-level forward and inverse deltas, not full-database snapshots. Each row also stores `before_cursor_json` and `after_cursor_json`.
- Clients send `X-LoomTree-Response: delta` to receive incremental `delta` payloads. `applyWorkspaceDelta` in `src/workspace.ts` merges each delta without cloning untouched collections, which keeps edits fast on 50,000-node outlines.
- Contiguous typing edits coalesce through `operation_typing` on `typing_group`, `field`, `node_id`, and `placement_key`.
- Attachment create, update, and delete routes record history entries. Deleting an attachment keeps the file blob on disk until history prune or reset so undo restores both the database row and the download URL.
- On `beforeunload` and `pagehide`, the client flushes queued optimistic commands in one `fetch('/api/commands', { keepalive: true })` batch so rapid reloads keep recent edits.

## Domain data models

### Layout modes

`nodes.layout_mode` accepts 11 values validated in the application layer: `list`, `numbered`, `todo`, `h1`, `h2`, `h3`, `paragraph`, `quote`, `divider`, `code`, and `board`.

The default mode is `list`. The `table` mode is intentionally excluded and has been removed from the backend, frontend, and tests.

### Rich text documents and inline marks

Each node stores `text` and `note` as `{ text: string, marks: Mark[] }`. Offsets use UTF-16 code units with half-open ranges `[start, end)`.

| Mark `kind` | Payload and rule |
| --- | --- |
| `bold`, `italic`, `underline`, `strike`, `code` | Toggleable inline formatting marks normalized across UTF-16 ranges |
| `color`, `highlight` | `color` must be one of `red`, `orange`, `yellow`, `green`, `teal`, `sky`, `blue`, `purple`, `pink`, or `gray`. Search accepts `grey` for `gray` and `cyan` for `teal`. |
| `link` | `href` allows only `http://`, `https://`, `mailto:`, `onelist://`, and `workflowy://`. `javascript:`, `data:`, `vbscript:`, `file:`, and ASCII control characters are rejected. |
| `reference` | Internal link to `targetNodeId`, rendered without brackets |
| `date` | `date` (`YYYY-MM-DD`), optional `endDate`, optional `time` (`HH:MM`, `00:00` to `23:59`), and optional `endTime` |

`#tag` and `@mention` tokens parse live from plain text in both `text` and `note`. Parsing supports Unicode and emoji characters and ignores URLs, email addresses, and inline code spans.

### Persisted settings

`GET /api/settings` returns these defaults when no rows exist in `settings`:

```json
{
	"theme": "light",
	"font": "sans",
	"density": "default"
}
```

Optional keys validated by `PUT /api/settings` (passing `null` clears a key):

| Key | Allowed values | Notes |
| --- | --- | --- |
| `theme` | `light`, `dark`, `system` | Sets `html[data-theme]` |
| `font` | `sans`, `serif`, `mono` | Sets `html[data-font]` |
| `density` | `default`, `compact`, `comfortable` | Sets `html[data-density]` |
| `dateFormat` | string | Presets are `YYYY-MM-DD` (default), `MMM D, YYYY`, `ddd, MMM D, YYYY`, `MM/DD/YYYY`, and `DD/MM/YYYY` |
| `weekStart` | `sunday`, `monday` | Default is `sunday`. Syncs Date Picker headers, date expressions, and search |
| `timeFormat` | `12h`, `24h` | Formats `date` marks that include `time` |
| `imageThumbSize`, `imageThumbnailSize` | `big`, `small` | Default upload width is `480` px for `big` and `200` px for `small` |
| `sidebarOpen` | `true`, `false` | Persists desktop sidebar open state |
| `homeLayoutMode` | `list`, `board` | Controls Home layout projection |
| `userName`, `userEmail`, `userInitials` | string | Profile fields expanded by `instantiateTemplate` |

## HTTP API reference

All routes live in `server/http.ts` (launched via `server/index.ts` / `npm run server`) and delegate to `core/*`.

### Workspace, search, tags, links, and dates

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Return service liveness status |
| `GET /api/workspace` | Return version 2 snapshot with `rootPlacementId`, `nodes`, `placements`, and `edges` |
| `GET /api/search` | Run read-only search with `q`, `showCompleted`, and optional `weekStart` |
| `GET /api/dates/found` | List dated nodes across `text_json` and `note_json` with optional `from`, `to`, and `rootPlacementId` |
| `GET /api/backlinks` | Return incoming backlinks map for all nodes |
| `GET /api/nodes/{node_id}/backlinks` | Return incoming backlinks for one node |
| `GET /api/tags` | Return `{ tags: [{ tag, count, color }] }` sorted by count descending, then tag ascending |
| `GET /api/tag-colors` | Return persisted tag color map |
| `PUT /api/tag-colors` | Set or clear one tag color |
| `GET /api/link-title` | Fetch page title with SSRF checks, a 1.5 MB streaming cap, YouTube oEmbed, and HTML meta parsing |

### Commands and history

`POST /api/commands` executes one operation in a SQLite transaction, records undo and redo deltas, and returns either a full snapshot or an incremental delta when `X-LoomTree-Response: delta` is set.

Supported `op` values (19 total):

- Content and metadata: `editText`, `editNote`, `toggleCompleted`, `setLayoutMode`, `setColumnWidth` (`40` to `2400` px or `null`), `setCollapsed`, `rebuildBacklinks`, `renameTag`.
- Structure and mirrors: `splitPlacement`, `createPlacement`, `mergePlacement`, `movePlacement`, `deletePlacement`, `createMirror`, `detachMirror`.
- Organization and templates: `duplicatePlacement`, `instantiateTemplate`, `sortChildren` (`az`, `za`, `date`, `incomplete`, `created`, or `updated`).
- Composition: `batch` executes a list of commands atomically inside one history step.

History routes:

- `POST /api/history/undo` applies the previous inverse delta and restores `before_cursor`.
- `POST /api/history/redo` applies the next forward delta and restores `after_cursor`.

### Interchange

| Method and path | Purpose |
| --- | --- |
| `POST /api/import/plain` | Import indented plain text in `clean` or `append` mode |
| `POST /api/import/opml` | Import native `_loomtree_*` OPML (including `_loomtree_column_width`) or foreign OPML aliases in `clean` or `append` mode |
| `POST /api/import/markdown` | Import structured Markdown in `clean` or `append` mode |
| `POST /api/export` | Export full workspace or scoped `placementId` or `placementIds` as `opml`, `markdown`, `plain`, or `html` |
| `GET /api/export/plain` | Legacy full plain-text download |
| `GET /api/export/opml` | Legacy full OPML download |

### Attachments

Uploads save to a DB-adjacent `uploads/` directory and enforce a 25 MB limit.

| Method and path | Purpose |
| --- | --- |
| `GET /api/attachments` | List attachment metadata |
| `GET /api/attachments/export.zip` | Download all attachment files as a ZIP archive with deduplicated safe filenames |
| `POST /api/nodes/{node_id}/attachments` | Upload one file and record a history entry |
| `GET /api/attachments/{attachment_id}/content` | Serve stored file. Supports `?inline=1` when MIME is `application/pdf` and bytes start with `%PDF-` |
| `GET /api/attachments/{attachment_id}/file` | Alias of `/content` with identical `%PDF-` magic-byte checks and `X-Content-Type-Options: nosniff` |
| `PATCH /api/attachments/{attachment_id}` | Update `displayWidth` or metadata and record a history entry |
| `DELETE /api/attachments/{attachment_id}` | Delete database row and record a history entry while preserving the blob for undo |

### Starred items, custom shortcuts, and settings

| Method and path | Purpose |
| --- | --- |
| `GET /api/starred` | List starred items ordered by `rank ASC, created_at ASC, id ASC` |
| `POST /api/starred` | Star a page or search |
| `PATCH /api/starred/reorder` | Atomically reorder items from `{ ids: string[] }` |
| `PATCH /api/starred/{star_id}` | Update custom label |
| `DELETE /api/starred/{star_id}` | Remove a starred item |
| `GET /api/shortcuts` | List custom JumpTo shortcuts |
| `POST /api/shortcuts` | Create a shortcut (`code` is trimmed lowercase; duplicates return HTTP `409`) |
| `PATCH /api/shortcuts/{shortcut_id}` | Update a shortcut |
| `DELETE /api/shortcuts/{shortcut_id}` | Delete a shortcut |
| `GET /api/settings` | Read merged settings |
| `PUT /api/settings` | Validate and save settings fields |

### Public local REST API and MCP server

Public REST routes under `/api/v1`:

- `GET /api/v1/nodes` lists children of Home or `?parentId=`.
- `POST /api/v1/nodes` creates a node and returns HTTP `201`.
- `GET /api/v1/nodes/{placement_id}` reads one placement and node.
- `PATCH /api/v1/nodes/{placement_id}` updates `text`, `note`, `completed`, or `layoutMode`.
- `DELETE /api/v1/nodes/{placement_id}` deletes one placement.
- `GET /api/v1/search?q=` runs search.

When `ONELIST_API_KEY` is non-empty, `/api/v1` requires `Authorization: Bearer <ONELIST_API_KEY>` and returns HTTP `401` otherwise. Test routes are never exposed under `/api/v1`.

`server/mcp.ts` (`npm run mcp`) implements a zero-dependency JSON-RPC 2.0 MCP server named `onelist-mcp`. It runs over stdio and exports `handleMcpRequest` (`handleJsonRpcMessage`) for tests. Supported tools are `list_nodes`, `get_node`, `search_nodes`, `create_node`, `update_node`, `complete_node`, and `delete_node`.

### Test-only routes

Mounted only when `APP_ENV=test`: `GET /api/outline`, `POST /api/test/reset`, and `POST /api/test/seed`.

## DOM and testability contract

Rules enforced by [AGENTS.md](../AGENTS.md):

- Canvas element is `main[data-testid="outliner-root"]` with `data-root-placement-id`. When multiple panes are open, the active pane exposes `outliner-root` and every pane container exposes `data-testid="workspace-pane"`, `data-pane-id`, and `data-pane-active`.
- Breadcrumbs use `nav[data-testid="breadcrumbs"]` and `a[data-testid="breadcrumb-item"][data-placement-id]`.
- Visible rows expose `data-testid="node-row"`, `data-placement-id`, `data-node-id`, `data-depth`, `data-collapsed`, and `data-node-type` on typed nodes.
- Row controls expose `node-toggle`, `node-bullet`, and `div[data-testid="node-content"][contenteditable="true"][role="textbox"]`.
- Right-side top bar controls inside `.wf-header-right` are `search-input`, `star-page-button`, `completed-visibility-toggle`, `layout-toggle-board`, `more-menu-button`, a divider, and `pane-split-button`. Open panes also show `pane-close-button` when two or more panes exist.

## Regression test gates

Never weaken or edit `tests/e2e/m1-*.spec.ts`, `tests/e2e/helpers/`, `tests/e2e/fixtures/`, or `data/loomtree.sqlite3`.

| Gate | Command | Current count | Scope |
| --- | --- | --- | --- |
| Build | `npm run build` | 0 errors | `tsc --noEmit`, `tsc -p tsconfig.server.json --noEmit`, and `vite build` |
| Node unit tests | `npm test` | 65 tests | `tests/dates.test.mjs`, `editor.test.mjs`, `rank.test.mjs`, `search.test.mjs`, `workspace.test.mjs` |
| Core & server tests | `npm run test:core` | 24 tests | `tests/core/*.test.mjs` covering migrations, graph, documents, search, 50k-node delta performance, interchange, bootstrap, link titles, HTTP API, public `/api/v1` API, and MCP |
| Playwright E2E | `npm run test:e2e` | 147 specs | `tests/e2e/*.spec.ts` run with 1 worker, 0 retries, and isolated `APP_ENV=test` database against `node server/index.ts` |
