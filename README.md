# LoomTree

LoomTree is a local-first, single-user outliner. It runs as one FastAPI process backed by one SQLite file and a Vite React TypeScript frontend. Some platform identifiers use the release name **OneList**, including the PWA manifest, `onelist://` deep links, `ONELIST_API_KEY`, and the `onelist-mcp` server.

## Specifications

- [Architecture reference](replica/architecture.md) covers the stack, invariants, data models, HTTP routes, command operations, MCP tools, DOM contracts, and test gates.
- [Product and behavioral specification](replica/recon.md) documents every screen, shortcut, editor rule, search operator, and workflow.
- [SQLite schema](replica/schema.sql) mirrors the 14 tables created by `backend/migration.py`.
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
- Installable PWA with Web Share Target capture, local `/api/v1` REST API with optional Bearer auth, and a pure-stdlib stdio MCP server (`backend/mcp_server.py`).

## Set up and run locally

Install backend and frontend dependencies:

```sh
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -e '.[test]'
npm ci
```

Start the FastAPI backend and the Vite dev server in separate terminals:

```sh
.venv/bin/uvicorn backend.app:app --host 127.0.0.1 --port 8000 --reload
npm run dev
```

Open `http://127.0.0.1:5173/` in your browser.

To protect `/api/v1` endpoints, set `ONELIST_API_KEY` before starting the backend. When `ONELIST_API_KEY` is empty or unset, local requests succeed without authentication.

To run the local stdio MCP server:

```sh
.venv/bin/python -m backend.mcp_server
```

## Test and verify

Run all four verification gates from the repository root:

```sh
npm run build
npm test
npm run test:backend
npm run test:e2e
```

Current counts (regenerate with the commands above):

- `npm run build` runs `tsc --noEmit` and `vite build` with zero errors.
- `npm test` runs 65 Node unit tests in `tests/*.test.mjs`.
- `npm run test:backend` runs 124 pytest tests in `tests/backend/`.
- `npm run test:e2e` runs 143 Playwright E2E tests in headless Chrome with one worker and zero retries.

The E2E launcher (`scripts/test-e2e.mjs`) creates a temporary SQLite database with `APP_ENV=test` on loopback ports. Do not point `POST /api/test/reset` or `POST /api/test/seed` at `data/loomtree.sqlite3`. The backend refuses to start if `APP_ENV=test` resolves to `data/loomtree.sqlite3`.

## Limitations and exclusions

- Automated browser coverage runs in headless Chrome on macOS. Firefox, Safari, mobile device hardware, and real hardware IME sessions are not tested in CI.
- Performance probes use synthetic fixtures to check incremental delta scaling. They are not production load benchmarks.
- Table layout, multi-user collaboration, accounts, OAuth, billing, cloud sync, native OS binaries, and third-party SaaS connectors are out of scope.
