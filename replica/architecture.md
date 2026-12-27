# LoomTree / OneList Architecture

Single source of truth for the technical architecture, invariants, data models, HTTP/command/MCP contracts, DOM testability rules, and regression test gates. For user-facing behavior specs, see [recon.md](./recon.md); for the database DDL, see [schema.sql](./schema.sql); for the feature matrix, see [features.csv](./features.csv).

## Contract & Stack

LoomTree (published as **OneList**) is a personal, single-user, local-first outliner. It runs as a single local process backed by one SQLite file and a DB-adjacent `uploads/` directory. There is no account system, tenant/organization model, billing, mail service, Redis, queue, or external database process.

| Layer | Choice |
| --- | --- |
| Backend | Python 3.12+, FastAPI on Uvicorn ASGI |
| Persistence | Native `sqlite3`, single file, WAL mode, parameterized SQL, explicit transactions (14 tables in [schema.sql](./schema.sql)) |
| Frontend | Vite, TypeScript, React 19, installable PWA (`public/manifest.webmanifest` + Web Share Target) |
| Styling | CSS Custom Properties with `light`/`dark`/`system` themes, `sans`/`serif`/`mono` fonts, `default`/`compact`/`comfortable` density tokens |
| Automation | Optional local public REST API (`/api/v1/*`) + pure-stdlib stdio MCP server (`backend/mcp_server.py`) |
| Tests | `pytest` (`tests/backend/`), Node test runner (`tests/*.test.mjs`), Playwright E2E (`tests/e2e/`, 1 worker, 0 retries, isolated `APP_ENV=test`) |

## Non-Negotiable Invariants

### 1. Nodes, Child Edges, and Placements Are Separate

- `nodes` stores content entities (`text_json`, `note_json`, `completed_at`, `layout_mode`, optional `column_width`, `created_at`, `updated_at`).
- `child_edges` stores logical parent→child relationships and ordering (`rank`).
- `placements` stores each materialized occurrence inside a specific parent occurrence (`kind IN ('root', 'edge', 'mirror')`, placement-local `is_collapsed`, `rank`).
- The root placement is a protected singleton (`parent_placement_id IS NULL`, `node_id IS NULL`, `child_edge_id IS NULL`).
- Inserting between siblings generates a fractional ASCII LexoRank key (`rank_between`) with no full-table integer renumbering pass.
- Before `movePlacement`, `createMirror`, or `detachMirror`, the backend validates the node-level descendant closure. Cycles roll back and return HTTP `400`.
- `detachMirror` deep-copies the node and its logical child subtree. `deletePlacement` with `mode='location'` removes one occurrence; `mode='allMirrors'` removes every occurrence of that node.
- `backlinks` indexes parsed `reference` marks and `[[Title]]` links across **both** `text_json` and `note_json` (note offsets shifted by `utf16_length(text) + 1` to avoid primary-key collisions).
- New client-generated IDs use short 12-char hex suffixes.

### 2. Keyboard, Caret, and IME State Machine

- Every keyboard command maps `(ViewMode, NodeState, CaretPos, KeyCombo) → (CommandOp, NextFocusedPlacementId, NextCaretOffset)`.
- All focus and selection restoration routes through the single Focus and Selection Manager (`src/caret.ts`), never relying on React renders to preserve the caret.
- In Multi-Pane mode, `src/caret.ts` scopes DOM queries by pane element/ID (`activePaneIdForElement`, `contentFor`, `noteFor`, `restoreCaret`, `restoreNoteCaret`) so duplicate placements across panes never steal focus from each other.
- Structural shortcuts ignore events while `event.isComposing === true` or `event.keyCode === 229`.
- `div[data-testid="node-content"][contenteditable="true"][role="textbox"]` remains uncontrolled plain text; decorations, tags, links, dates, notes, attachments, and previews stay outside it.

### 3. View and Data Separation

- **Zoom** is a `rootPlacementId` stored in URL hash (`#/<placementId>`) and per-pane state. Breadcrumbs are derived from the placement parent chain and never mutate data.
- **Multi-Pane** maintains an array of panes, each with its own `rootId`, `historyStack`/`historyIndex`, `query`, `showCompleted`, breadcrumbs, and close button, while sharing the live workspace graph.
- **Search** is a pure read-only projection over placements (`src/search.ts` mirrored 1:1 with `backend/search.py`). It keeps matches and complete ancestor paths, prunes unrelated branches, filters cards inside inline Boards, highlights matched ranges, and permits in-place editing.
- **Board** is a projection when a node has `layout_mode = 'board'` (or at Home when `settings.homeLayoutMode = 'board'`). Direct children render as columns and grandchildren as cards. Drag/resize operations call standard placement and node commands.

### 4. Incremental Delta Undo/Redo

- Browser `contenteditable` undo is never the source of truth.
- `operations` stores compact **row-level forward/inverse deltas** (not full-database snapshots), plus `before_cursor_json` and `after_cursor_json`.
- API requests sending `X-LoomTree-Response: delta` receive incremental `delta` payloads applied via `applyWorkspaceDelta` (`src/workspace.ts`) so edits scale to large outlines (50k+ nodes).
- Contiguous typing edits coalesce via `operation_typing` (`typing_group`, `field`, `node_id`, `placement_key`).
- Attachments participate in undo/redo (`POST /api/nodes/{node_id}/attachments`, `PATCH /api/attachments/{id}`, `DELETE /api/attachments/{id}`): blobs are preserved on delete until history prune/reset so undo restores both DB row and download URL.
- Queued optimistic commands flush in a single `fetch('/api/commands', { keepalive: true })` batch on `beforeunload`/`pagehide` to prevent data loss on rapid reload.

## Domain Data Models

### `LayoutMode` (11 Supported Modes)

`list` (default), `numbered`, `todo`, `h1`, `h2`, `h3`, `paragraph`, `quote`, `divider`, `code`, `board`.

> **Intentionally excluded**: `table` layout mode and table-column commands were removed to keep the outline and Board projections focused and simple.

### Rich Text Document & Inline Marks

Every node stores `text` and `note` as `{ text: string, marks: Mark[] }` with UTF-16 code-unit offsets `[start, end)`.

| Mark `kind` | Payload / Semantics |
| --- | --- |
| `bold`, `italic`, `underline`, `strike`, `code` | Toggleable inline formatting marks (split/merge/normalize across UTF-16 ranges) |
| `color`, `highlight` | `color` ∈ 10 Workflowy colors: `red`, `orange`, `yellow`, `green`, `teal`, `sky`, `blue`, `purple`, `pink`, `gray` (search aliases: `grey→gray`, `cyan→teal`) |
| `link` | `href` allowlisted to `http://`, `https://`, `mailto:`, `onelist://`, `workflowy://`; `javascript:`, `data:`, `vbscript:`, `file:` and ASCII control chars strictly rejected |
| `reference` | Internal link to `targetNodeId` (`[[` picker or internal URL paste), rendered bracket-free |
| `date` | `date` (`YYYY-MM-DD`), optional `endDate`, optional `time` / `endTime` (`HH:MM`, 00:00–23:59) |

`#tag` and `@mention` tokens (including Unicode and emoji tags) are parsed live from plain text in both `text` and `note` (ignoring URLs, emails, and inline code spans).

### Persisted Settings (`GET/PUT /api/settings`)

Default response (when unset in `settings` table):

```json
{ "theme": "light", "font": "sans", "density": "default" }
```

Optional validated keys (sending `null` clears back to default/omitted):

| Key | Allowed Values | Notes |
| --- | --- | --- |
| `theme` | `'light' \| 'dark' \| 'system'` | Applied to `html[data-theme]` |
| `font` | `'sans' \| 'serif' \| 'mono'` | Applied to `html[data-font]` |
| `density` | `'default' \| 'compact' \| 'comfortable'` | Applied to `html[data-density]` |
| `dateFormat` | string (presets: `YYYY-MM-DD`, `MMM D, YYYY`, `ddd, MMM D, YYYY`, `MM/DD/YYYY`, `DD/MM/YYYY`) | Default display `'YYYY-MM-DD'`; live-reformats all date tags |
| `weekStart` | `'sunday' \| 'monday'` | Synced across Date Picker, expressions, and client/server search (default `'sunday'`) |
| `timeFormat` | `'12h' \| '24h'` | Applies when a `date` mark has `time` (`HH:MM`) |
| `imageThumbSize` / `imageThumbnailSize` | `'big' \| 'small'` | Image upload default width `480px` (`big`) / `200px` (`small`) |
| `sidebarOpen` | `'true' \| 'false'` | Persisted desktop sidebar open state |
| `homeLayoutMode` | `'list' \| 'board'` | Root Home layout projection |
| `userName`, `userEmail`, `userInitials` | string | Profile variables used by `instantiateTemplate` |

## Complete HTTP API Surface (`backend/app.py`)

### Workspace, Search, Tags, Links & Dates

| Method & Path | Purpose |
| --- | --- |
| `GET /api/health` | Liveness check |
| `GET /api/workspace` | Full v2 workspace snapshot (`version`, `rootPlacementId`, `nodes`, `placements`, `edges`) |
| `GET /api/search` | Server-side search (`?q=`, `showCompleted`, optional `weekStart`) matching client projection |
| `GET /api/dates/found` | Live index of dated nodes (`?from=`, `?to=`, `?rootPlacementId=`) across `text_json` & `note_json` |
| `GET /api/backlinks` | All incoming backlinks map for the workspace |
| `GET /api/nodes/{node_id}/backlinks` | Incoming backlinks for a single node |
| `GET /api/tags` | Tag index `{ tags: [{ tag, count, color }] }` sorted by count desc, tag asc |
| `GET /api/tag-colors` | Persisted `#tag`/`@mention` color map |
| `PUT /api/tag-colors` | Set or clear color for a tag |
| `GET /api/link-title` | SSRF-hardened URL title resolver (1.5 MB streaming head cap, YouTube oEmbed + HTML `og:title`/`twitter:title`/`<title>`) |

### Commands & History

- `POST /api/commands` — executes one command (or atomic `batch` up to `MAX_BATCH_COMMANDS`) in one SQLite transaction with undo/redo capture and optional delta response (`X-LoomTree-Response: delta`).
  - **19 supported ops**: `editText`, `editNote`, `toggleCompleted`, `setLayoutMode`, `setColumnWidth` (`40..2400` int or `null`), `setCollapsed`, `rebuildBacklinks`, `splitPlacement`, `createPlacement`, `createMirror`, `detachMirror`, `movePlacement`, `deletePlacement`, `mergePlacement`, `duplicatePlacement`, `instantiateTemplate`, `sortChildren` (`az`|`za`|`date`|`incomplete`|`created`|`updated`), `renameTag`, `batch`.
- `POST /api/history/undo` — applies latest inverse delta and restores `before_cursor`.
- `POST /api/history/redo` — applies next forward delta and restores `after_cursor`.

### Interchange (Import & Export)

| Method & Path | Purpose |
| --- | --- |
| `POST /api/import/plain` | Indented plain-text import (`clean` or `append`) |
| `POST /api/import/opml` | Native `_loomtree_*` OPML (including `_loomtree_column_width` & `_loomtree_layout_mode`) + foreign OPML aliases (`clean` or `append`) |
| `POST /api/import/markdown` | Structured Markdown import (`clean` or `append`) |
| `POST /api/export` | Full or scoped (`placementId` / `placementIds`) export in `opml`, `markdown`, `plain`, or `html` → `{ format, content, filename }` |
| `GET /api/export/plain` | Legacy full plain-text download |
| `GET /api/export/opml` | Legacy full OPML download |

### Attachments (Local `uploads/`, 25 MB Limit)

| Method & Path | Purpose |
| --- | --- |
| `GET /api/attachments` | List all attachments |
| `GET /api/attachments/export.zip` | Bulk ZIP archive download (`application/zip`, safe deduplicated filenames; valid empty ZIP when empty) |
| `POST /api/nodes/{node_id}/attachments` | Upload file (history-tracked; enforces 25 MB max) |
| `GET /api/attachments/{attachment_id}/content` | Serve stored file (supports `?inline=1` for `%PDF-` magic-byte verified inline PDFs) |
| `GET /api/attachments/{attachment_id}/file` | Alias of `/content` (same `?inline=1` magic-byte verification + `X-Content-Type-Options: nosniff`; spoofed PDFs forced to `attachment`) |
| `PATCH /api/attachments/{attachment_id}` | Update `displayWidth` / metadata (history-tracked) |
| `DELETE /api/attachments/{attachment_id}` | Remove DB row (history-tracked; preserves blob until prune/reset for undo) |

### Starred Items, Custom Shortcuts & Settings

| Method & Path | Purpose |
| --- | --- |
| `GET /api/starred` | List starred pages & searches ordered by `rank ASC, created_at ASC, id ASC` |
| `POST /api/starred` | Star a page or search |
| `PATCH /api/starred/reorder` | Atomic rank reorder `{ ids: string[] }` |
| `PATCH /api/starred/{star_id}` | Rename custom label |
| `DELETE /api/starred/{star_id}` | Unstar item |
| `GET /api/shortcuts` | List custom JumpTo text shortcuts |
| `POST /api/shortcuts` | Create shortcut (`code` trimmed lowercase; `409` on duplicate) |
| `PATCH /api/shortcuts/{shortcut_id}` | Update shortcut |
| `DELETE /api/shortcuts/{shortcut_id}` | Delete shortcut |
| `GET /api/settings` | Read merged settings |
| `PUT /api/settings` | Validate and persist settings patch |

### Local Public REST API (`/api/v1/*`) & Local MCP Server

- **Public REST API** (`backend/app.py`):
  - `GET /api/v1/nodes` (list root or `?parentId=`)
  - `POST /api/v1/nodes` (create node, `201`)
  - `GET /api/v1/nodes/{placement_id}`
  - `PATCH /api/v1/nodes/{placement_id}`
  - `DELETE /api/v1/nodes/{placement_id}`
  - `GET /api/v1/search?q=`
  - **Optional Auth**: When `ONELIST_API_KEY` is non-empty, `/api/v1/*` requires `Authorization: Bearer <ONELIST_API_KEY>` (else `401`). When unset, local access is allowed. `/api/test/*` is never exposed under `/api/v1`.
- **Local MCP Server** (`backend/mcp_server.py`):
  - Pure-stdlib JSON-RPC 2.0 over stdio (`onelist-mcp`) plus importable `handle_jsonrpc_message(msg, db_path=...)`.
  - Exposes 7 tools: `list_nodes`, `get_node`, `search_nodes`, `create_node`, `update_node`, `complete_node`, `delete_node`.

### Test-Only Routes (`APP_ENV=test` Only)

- `GET /api/outline`, `POST /api/test/reset`, `POST /api/test/seed`.

## DOM & Testability Contract

Core M1 contracts (enforced by [AGENTS.md](../AGENTS.md)):
- Canvas: `main[data-testid="outliner-root"]` with `data-root-placement-id` (in Multi-Pane mode, active pane exposes `outliner-root` and every pane container exposes `data-testid="workspace-pane"` + `data-pane-id` + `data-pane-active`).
- Breadcrumbs: `nav[data-testid="breadcrumbs"]` and `a[data-testid="breadcrumb-item"][data-placement-id]`.
- Visible rows: `data-testid="node-row"`, `data-placement-id`, `data-node-id`, `data-depth`, `data-collapsed`, plus `data-node-type` for typed modes.
- Controls: `node-toggle`, `node-bullet`, `div[data-testid="node-content"][contenteditable="true"][role="textbox"]`.
- Simplified Workflowy top bar (`.wf-header-right`): Search (`search-input`), `star-page-button`, `completed-visibility-toggle`, single `layout-toggle-board` (List↔Board), `more-menu-button` (`⋮` housing `more-menu-settings`, `more-menu-interchange`, `more-menu-tag-manager`, `more-menu-shortcuts`, expand/collapse all, sort, completed toggle), hairline divider, `pane-split-button` (`newPane` icon), plus `pane-close-button` when multi-pane.

## Regression Test Suite & Gates

All changes must keep these gates green (never modify `tests/e2e/m1-*.spec.ts`, `tests/e2e/helpers/`, `tests/e2e/fixtures/`, or `data/loomtree.sqlite3`):

| Gate | Command | Current Coverage |
| --- | --- | --- |
| Typecheck & Build | `npm run build` (`tsc --noEmit && vite build`) | 0 errors |
| Node Unit Tests | `npm test` (`node --test tests/*.test.mjs`) | **65 tests** (`dates`, `editor`, `rank`, `search`, `workspace`) |
| Backend Pytest | `npm run test:backend` (`.venv/bin/pytest -q`) | **124 tests** (`m1`, `graph`, `documents`, `search`, `interchange`, `routes`, `integration`, `attachments_starred`, `link_title`, `delta_history_perf`, `production_hardening`, `backend_regressions`, `bootstrap`, `public_api`, `wave0`–`wave5`) |
| Full Playwright E2E | `npm run test:e2e` (`node scripts/test-e2e.mjs`, 1 worker, 0 retries, `APP_ENV=test`) | **143 tests** (`m1-*`, `m2-*`, `m3-*`, `m4-*`, `m5-*`, `backend-pending-mirrored-edges`, `bootstrap-sandbox`, `code-blocks`, `cursor-navigation`, `date-tags`, `frontend-fixes`, `gaps-4-7-8`, `internal-links`, `link-detection`, `tags-mentions`, `text-formatting-alignment`, `workflowy-basics`, `workflowy-search`, `wave0`–`wave5`) |
