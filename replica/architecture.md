# LoomTree architecture

## Contract

LoomTree is a personal local-first outliner. It runs as a single local process with a SQLite file. There is no account system, tenant or organization model, billing, mail service, Redis, queue, Supabase, Firebase or external database process.

| layer | choice |
|---|---|
| Backend | Python 3.12+, FastAPI on a lightweight ASGI server |
| Persistence | Native `sqlite3`, one file, WAL mode, parameterized SQL and explicit transactions |
| Frontend | Vite, TypeScript and React 19 |
| Styling | CSS Custom Properties with light and dark token sets |
| Tests | pytest for tree, DAG, ranking, OPML and transaction undo. Playwright E2E for keyboard, focus and Selection |

## Non-negotiable invariants

### 1. Nodes, child edges, and placements are separate

`nodes` stores content entities. `child_edges` stores the logical child order for each node. `placements` stores each visible occurrence in a specific parent occurrence. A mirror creates another placement that points to the same node. Every occurrence materializes the same child edges, so content and child changes stay synchronized while `is_collapsed`, focus, zoom, and breadcrumbs remain local to the placement.

The root placement is a protected singleton with a null parent. Every other placement has a parent placement. `placements.rank` orders materialized occurrences. `child_edges.rank` orders the logical children. Inserting between siblings creates a new fractional key. No integer renumbering pass is allowed.

Before `Move`, `CreateMirror`, or `DetachMirror`, the transaction checks the node-level descendant closure. A violation rolls back and returns HTTP 400. Detach deep-copies the node and its logical child subtree. Deleting one mirror removes one occurrence. The mirror panel's delete-all command removes every occurrence for the node.

`backlinks` indexes parsed `[[node_id]]` references for reverse lookup.

### 2. Keyboard and caret state machine

Every keyboard command is normalized from `(ViewMode, NodeState, CaretPos, KeyCombo)` to `(CommandOp, NextFocusedPlacementId, NextCaretOffset)`. The command result is committed before the Focus and Selection Manager restores the DOM selection.

When `event.isComposing === true`, the editor must not run Enter split, Backspace merge or `#`, `@`, `[[`, `((` and `/` trigger interception.

All focus changes pass through one Focus and Selection Manager. React renders data, then the manager restores the exact placement and offset from the command result.

### 3. View and data separation

Zoom is a `rootPlacementId` in URL or state. Breadcrumbs are derived from the placement parent chain and never mutate data.

Search is a pure projection. It keeps matching nodes and complete ancestor paths, collapses unrelated branches, highlights matches and still permits in-place edits.

Board is a projection of the current node when `layout_mode = 'board'`. Direct children render as columns and grandchildren render as cards. Board drag calls the same placement CRUD commands as list drag.

### 4. Transaction undo and redo

Browser contenteditable undo is never used as the source of truth. Each atomic command records `forward_ops`, `inverse_ops`, `before_cursor` and `after_cursor`. Text input is debounced into one command batch. Undo and redo run in explicit SQLite transactions and restore data plus cursor placement and offset.

## Data and API boundaries

| area | API shape | transaction rule |
|---|---|---|
| Tree commands | `GET /api/workspace`, `POST /api/commands` | Validate node closure, edge rank, and placement parent in one transaction |
| Notes and completion | `POST /api/commands` | Record an inverse operation |
| Search | `GET /api/search?q=` | Read-only projection over placements |
| Zoom | Frontend URL state with `rootPlacementId` | No data mutation |
| Mirrors | `POST /api/commands` | Create, detach, or delete placements with DAG checks |
| Links | `POST /api/commands`, `GET /api/nodes/{id}/backlinks` | Parse and replace links atomically |
| Board | Same command endpoint | Layout is a node field, card movement changes a child edge |
| Import and export | `POST /api/import/{format}`, `GET /api/export/{format}` | Entire import is one explicit transaction |
| Attachments | `POST /api/nodes/{id}/attachments`, `GET /api/attachments/{id}/content`, `PATCH /api/attachments/{id}`, `DELETE /api/attachments/{id}` | DB-adjacent isolated `uploads/` dir + transactional SQLite metadata |
| Starred items | `GET /api/starred`, `POST /api/starred`, `PATCH /api/starred/{id}`, `DELETE /api/starred/{id}` | Persist starred placements and named searches locally in SQLite |
| History | `POST /api/history/undo`, `POST /api/history/redo` | Apply inverse or forward ops and restore cursor |

No route accepts an owner, tenant or auth token because LoomTree is single-user local software.

## Milestones and hard gates

### M0. Bottom layer

Deliver SQLite bootstrap, schema migrations, WAL transaction wrapper, rank utilities, node and placement CRUD, and a minimal FastAPI shell.

Hard gate

- `pytest` covers database bootstrap, insert ordering, parameterized queries and rollback on a failed transaction.
- Playwright opens the local app, creates three nodes and asserts the DOM order and one stable `data-placement-id` per row.

### M1. Skeleton and keyboard state machine

Deliver the list canvas, breadcrumb Zoom, Enter split, Backspace merge, Tab and Shift+Tab, Arrow navigation, IME guard and Focus and Selection Manager.

Hard gate

- `pytest` runs the keyboard command matrix and verifies all valid transitions return the expected placement and offset.
- Playwright presses real Enter, Tab, Shift+Tab, ArrowUp, ArrowDown and composition events. It asserts `document.activeElement`, `window.getSelection().anchorOffset` and the next placement ID.

### M2. Undo, Note, completion and inline style

Deliver Note editing, completion visibility, bold, italic, underline, external links and command-level Undo/Redo.

Hard gate

- `pytest` round-trips note lines and inline AST, toggles completion, and applies forward then inverse operations.
- Playwright uses Shift+Enter, Cmd/Ctrl+Enter, selection formatting and Cmd/Ctrl+Z. It asserts note text, marks, completion class, active element and selection offset after undo.

### M3. Search and tree pruning

Deliver `#tag`, `@mention`, `is:complete` / `is:completed`, `-keyword` / `-#tag` / `-@mention` exclusions, all-caps `OR` union parsing, direct click-to-filter/toggle on inline tags (in text, notes, and board cards), frequency-ordered `#`/`@` autocomplete, URL `?q=` sync, bottom match summary pill, ancestor retention, inline match highlights, and in-place editing in filtered mode.

Hard gate

- `pytest` tests parser precedence, exclusion, ancestor retention and hidden completed nodes.
- Playwright enters `#p1`, `is:completed` and `-p2`, then asserts visible placement IDs, ancestor chain and highlighted ranges. It edits a visible match and verifies the source node changed.

### M4. Drag, Mirror and Backlinks

Deliver drag reorder, cross-level move, LexoRank insertion, mirror creation, independent placement collapse, DAG checks and backlink indexing.

Hard gate

- `pytest` proves rank insertion does not renumber siblings, rejects self and descendant cycles with a 400, creates two placements for one node and rebuilds backlinks.
- Playwright drags a card and a list node, creates a mirror, collapses one placement, types `[[target]]` and asserts the reverse backlink list.

### M5. Board and OPML interchange

Deliver Board projection, column and card drag, OPML and plain-text import/export, including notes, inline marks, completion and collapsed placement state.

Hard gate

- `pytest` imports and exports a fixture with the sandbox's 15 semantic nodes and compares a normalized round trip. It verifies board children are placements and that a failed import leaves the database unchanged.
- Playwright switches Board on, asserts columns and cards, drags a card between columns, exports OPML and plain text, imports both into a clean database and checks DOM structure and completion state.

## Naming and brand sweep

No implementation identifier, visible label, style token, configuration value or asset may include the original product brand, logo or palette variables. The product name is LoomTree and the visual tokens are project-owned.
