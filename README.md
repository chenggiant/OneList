# LoomTree

LoomTree is a local-first, single-user outliner with Workflowy-style hierarchy, notes, completion, inline marks, search, mirrors, backlinks, Board, and OPML/plain-text interchange. It runs as one FastAPI process with a SQLite file and a React/TypeScript frontend served by Vite. It is an independent implementation, not a pixel-parity clone.

## Data model

- Nodes own shared content: rich main text, rich note, completion timestamp, and layout mode (`list` or `board`).
- Child edges own the logical child order for each node.
- Placements own visible occurrences: `parentPlacementId`, `nodeId`, `childEdgeId`, `kind`, `rank`, and `collapsed`.
- A mirror creates another placement for the same node and materialized child edges. Collapse state, rank, and breadcrumbs stay local to the placement. Editing either occurrence updates the shared node.
- Moves update placement parent and fractional rank without renumbering unrelated siblings. The transaction rejects self and descendant cycles.
- The root placement is a stable singleton exposed as `data-root-placement-id` on the canvas.

Rich text uses a restricted typed document with plain text and marks (`bold`, `italic`, `underline`, `link`, `tag`, `mention`, `reference`). The contenteditable element is an uncontrolled view of that document, and plain text editing stays separate from decoration and rich previews.

## Features

- M1: arbitrary hierarchy, placement-local collapse and expand, Zoom and breadcrumbs, Enter split and Backspace merge, Tab and Shift+Tab subtree moves, arrow caret navigation with a horizontal goal, IME composition guards, and focus/selection restoration through one Focus and Selection Manager.
- M2: note editing through Shift+Enter, completion through Cmd/Ctrl+Enter with visibility filtering, bold/italic/underline and external link marks, selection toolbar, and persisted application undo/redo with cursor snapshots.
- M3: search over placements with `#tag`, `@mention`, `is:completed`, and `-keyword`. Search keeps matching placements and complete ancestor paths, highlights matches outside the plain text editor, and allows edits while filtered.
- M4: drag reorder and cross-level moves, cycle guards, mirror creation, per-placement detach, delete one location or all mirrors, internal `[[target]]` links, and indexed backlinks with destination and backlink navigation.
- M5: Board as a projection of existing placements where direct children render as columns and grandchildren as cards, card drag through the same move command, and OPML and plain-text import/export from the toolbar dialog.

## Commands and history

Every mutation goes through `POST /api/commands`. Supported operations are `splitPlacement`, `createPlacement`, `editText`, `editNote`, `toggleCompleted`, `setLayoutMode`, `createMirror`, `detachMirror`, `rebuildBacklinks`, `setCollapsed`, `movePlacement`, and `deletePlacement`. Each command validates in one SQLite transaction and returns the new snapshot plus the next cursor.

History records forward and inverse operation payloads with before and after cursor snapshots. Text edits coalesce into a typing group on the same node, field, and placement within a short window. Undo and redo run in SQLite transactions and restore data, backlinks, and cursor state. Browser contenteditable undo is not the application history source.

## API

| Route | Purpose |
|---|---|
| `GET /api/workspace` | Versioned snapshot with nodes, placements, edges, and root placement ID |
| `POST /api/commands` | Transactional mutation returning `snapshot` and `cursor` |
| `GET /api/search?q=&showCompleted=` | Read-only search projection over placements |
| `GET /api/nodes/{node_id}/backlinks` | Indexed backlink rows for a target node |
| `POST /api/history/undo` | Apply the previous inverse operation and cursor snapshot |
| `POST /api/history/redo` | Apply the next forward operation and cursor snapshot |
| `POST /api/import/plain` | Import `{"text": "..."}` into a clean workspace |
| `POST /api/import/opml` | Import `{"opml": "..."}` into a clean workspace |
| `GET /api/export/plain` | Plain-text export of visible placement hierarchy |
| `GET /api/export/opml` | Native LoomTree OPML export |

Test-only routes are mounted only when `APP_ENV=test`: `GET /api/outline`, `POST /api/test/reset`, and `POST /api/test/seed`. The backend refuses to start if `APP_ENV=test` and `LOOMTREE_DB` resolves to the personal database at `data/loomtree.sqlite3`.

## Interchange policy

OPML is the full-fidelity format. Native LoomTree exports write standard nested `outline` elements with LoomTree metadata in underscore XML attributes on each outline. The metadata preserves node, placement, and child-edge IDs, ranks, placement kind, collapse state, completion, layout mode, text and note marks, notes, and resolved backlink rows. Export emits each visible placement, including materialized child occurrences, so a native export/import round trip is lossless.

Foreign OPML documents only need standard nested `outline` elements. Missing LoomTree metadata produces fresh IDs and plain text fields. Standard Workflowy-style `_note`, `_complete`, and `_collapse` attributes are accepted on foreign outlines.

Plain text exports a two-space indented placement hierarchy of node text only. Import accepts spaces or tabs and normalizes indentation, line endings, and trailing whitespace on non-blank content. Every source line is a node, including blank or indentation-only lines, which become empty nodes at that indentation. A single trailing newline terminates the final line. Unsupported metadata normalizes to defaults for notes, marks, completion, board mode, mirrors, and collapse state, and each imported occurrence becomes an independent list node.

Both importers accept only a clean workspace. They parse and validate the complete document before opening one SQLite transaction, record one history operation, and roll back completely on failure.

## Local development and tests

```sh
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -e '.[test]'
npm ci
npm run check
npm test
npm run test:backend
npm run build
npm run test:e2e
```

Current suites on this revision:

- `npm test` runs 27 Node tests.
- `npm run test:backend` runs 63 pytest tests.
- `npm run build` runs TypeScript checking and the Vite production build.
- `npm run test:e2e` runs 58 Playwright tests in headless Chrome with one worker and zero retries. The launcher creates a temporary SQLite database and loopback ports.

The E2E launcher sets `APP_ENV=test` and an isolated `LOOMTREE_DB`. Do not point test reset or seed endpoints at a personal database.

## Evidence and limitations

Automated browser coverage ran in headless Google Chrome 159 on macOS through Playwright with one worker and zero retries, plus headless Chrome interaction performance probes. An exploratory manual check also attached an existing non-headless Chrome profile with a Workflowy sandbox and opened an isolated local LoomTree test instance. It compared hierarchy and 16px/28px rows, inline Board 310px columns and 10px gaps, search queries `#launch`, `@Maya`, `is:completed`, and `-launch`, the mirror options menu, and the Import/Export dialog with screenshot inspection, and confirmed zero console errors after a fix. This was not a pixel-diff or a broad manual matrix; Firefox/Safari/mobile checks and real hardware IME checks were not run. The five inferred caret boundaries in `replica/recon.md` remain explicit LoomTree policy tests rather than re-measured Workflowy behavior.

Performance evidence measures API timings and headless browser interaction probes on synthetic fixtures. It is not a production load claim. Collaboration, auth, billing, cloud sync, uploads, AI writing, and mobile apps are out of scope.
