# LoomTree

LoomTree is a local-first, single-user outliner. It runs as one Node 26 TypeScript process (`core/` + `server/`) backed by one SQLite file (`node:sqlite`) and a Vite React TypeScript frontend. Some platform identifiers use the release name **OneList**, including the PWA manifest, `onelist://` deep links, `ONELIST_API_KEY`, and the `onelist-mcp` server.

## Specifications

- [Architecture reference](replica/architecture.md) covers the stack, invariants, data models, HTTP routes, command operations, MCP tools, DOM contracts, and test gates.
- [Product and behavioral specification](replica/recon.md) documents every screen, shortcut, editor rule, search operator, and workflow.
- [SQLite schema](replica/schema.sql) mirrors the 14 tables created by `core/migration.ts`.
- [Feature matrix](replica/features.csv) tracks implemented features and intentional exclusions.
- [M1 DOM and test contract](AGENTS.md) lists fixed browser-test selectors and composition rules.

## What LoomTree includes

- Hierarchy with separate `nodes`, `child_edges`, and `placements`, fractional LexoRank keys, cycle checks, and placement-local collapse state.
- 11 layout modes: `list`, `numbered`, `todo`, `h1`, `h2`, `h3`, `paragraph`, `quote`, `divider`, `code`, and `board`. The `table` layout is intentionally excluded.
- Rich text with inline marks for `bold`, `italic`, `underline`, `strike`, `code`, 10-color `color`, 10-color `highlight`, `link`, `reference`, and `date` (with optional `endDate` and `time`).
- Live Markdown block and inline triggers, rich notes, editable zoomed page headers, and structured HTML and Markdown paste.
- External link auto-linking with server-side title lookup (`GET /api/link-title`), `[[` internal links, `onelist://` and `workflowy://` deep links, and inline editable backlinks indexed across titles and notes.
- Local file and image attachments (25 MB limit), thumbnail size preference, inline PDF preview and viewer, bulk ZIP export, and attachment undo and redo.
- Kanban boards (zoomed, inline, and at Home) with column drag-reorder, persisted `column_width` resizing, hover bullets, and horizontal edge auto-scroll.
- Search projection with full frontend and backend operator parity, tags and mentions with Tag Manager atomic rename, date tags with custom formats and Found Dates, mirrors, and templates.
- Navigation with true visit history, simplified Workflowy-style top bar, persistent sidebar, starred drag-reorder, Quick Jump with custom text shortcuts, and side-by-side multi-pane editing.
- Scoped and full export (`opml`, `markdown`, `plain`, `html`) and clean or append import (`opml`, `markdown`, `plain`).
- Incremental row-level delta undo and redo with typing coalescing, cursor restoration, and `beforeunload` keepalive flushing.
- Platform-independent TypeScript SQLite Core (`core/`, zero `node:*` imports) over an async `SqliteDriver` interface, ready for desktop (Electron) and mobile (Capacitor) runtimes.
- Installable PWA with Web Share Target capture, local `/api/v1` REST API with optional Bearer auth, and a zero-dependency stdio MCP server (`server/mcp.ts`).

## Set up and run locally

Requires Node.js 26+ (native TypeScript execution and built-in `node:sqlite`).

Install dependencies:

```sh
npm ci
```

Start the Node 26 TypeScript server and the Vite dev server in separate terminals:

```sh
npm run server
npm run dev
```

Open `http://127.0.0.1:5173/` in your browser.

To protect `/api/v1` endpoints, set `ONELIST_API_KEY` before starting the server. When `ONELIST_API_KEY` is empty or unset, local requests succeed without authentication.

To run the local stdio MCP server:

```sh
npm run mcp
```

## Desktop app (Electron)

The desktop build runs the same local-first server in-process on an ephemeral
`127.0.0.1` port and serves the built `dist/` frontend from an Electron window.
SQLite and uploads live in the OS `userData` directory (`OneList/loomtree.sqlite3`),
and `bootstrap/` is copied into the app bundle for first-launch seeding.

```sh
npm run desktop:dev      # build web + main bundle, launch Electron from dist/
npm run desktop:pack     # unpacked app: release/mac-arm64/OneList.app
npm run desktop:dist     # distributables: .app, .dmg, and .zip in release/
npm run test:desktop     # Playwright _electron E2E against the packaged .app
```

Local macOS builds use an ad-hoc signature (`identity: "-"`, hardened runtime off)
so they launch on Apple Silicon without a Developer ID. For distribution, replace
that in `electron-builder.yml` and configure `CSC_LINK`/`CSC_NAME` plus notarization
variables. Windows (`nsis`) and Linux (`AppImage`, `deb`) targets are pre-configured
in `electron-builder.yml`. Build scripts regenerate `build/icon.{png,ico,icns}` and
`build/icons/` from the brand mark automatically.

## Test and verify

Run all four verification gates from the repository root:

```sh
npm run build
npm test
npm run test:core
npm run test:e2e
```

Current counts (regenerate with the commands above):

- `npm run build` runs `tsc --noEmit`, `tsc -p tsconfig.server.json --noEmit`, and `vite build` with zero errors.
- `npm test` runs 65 Node unit tests in `tests/*.test.mjs`.
- `npm run test:core` (also aliased as `npm run test:backend`) runs 24 Node tests across 12 suites in `tests/core/*.test.mjs` covering migrations, graph commands, 50k-node delta performance, interchange, bootstrap seeding, HTTP API, public `/api/v1` REST API, and MCP JSON-RPC.
- `npm run test:e2e` runs the Playwright E2E suite in headless Chrome with one worker and zero retries against `node server/index.ts`.

The E2E launcher (`scripts/test-e2e.mjs`) creates a temporary SQLite database with `APP_ENV=test` on loopback ports. Do not point `POST /api/test/reset` or `POST /api/test/seed` at `data/loomtree.sqlite3`. The backend refuses to start if `APP_ENV=test` resolves to `data/loomtree.sqlite3`.

## Limitations and exclusions

- Automated browser coverage runs in headless Chrome on macOS. Firefox, Safari, mobile device hardware, and real hardware IME sessions are not tested in CI.
- Performance probes use synthetic fixtures to check incremental delta scaling. They are not production load benchmarks.
- Table layout, multi-user collaboration, accounts, OAuth, billing, cloud sync, and third-party SaaS connectors are out of scope. Desktop packaging is macOS-first; Windows and Linux are configured in `electron-builder.yml` but not built or verified here. Capacitor iOS/Android packaging is next.
