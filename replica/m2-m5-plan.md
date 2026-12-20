# M2-M5 execution plan review

## Goal

Complete the LoomTree M2 through M5 scope while preserving the M1 browser contract and converging on the architecture in `replica/architecture.md`.

## Verdict

The feature list is a useful scope map. The current milestone order cannot start at M2. M2 through M5 depend on a node and placement model, a command boundary, and an application history ledger that the implementation does not have yet.

The plan should add a foundation migration before M2. It should split the large M4 and M5 milestones into smaller landing units. Every unit needs a unit check, a live browser check, a performance check, and an operator review when it changes interaction behavior.

## Evidence from the current workspace

The current implementation uses one `Outline` object with `children` arrays in `src/tree.ts`. `backend/app.py` saves that shape through `GET /api/outline` and `PUT /api/outline`. The backend creates a `placements` table, but the API flattens placements back into node children. A node and its placement still share one identity in the normal path.

The architecture document requires separate nodes and placements, placement-local collapse state, rank keys, command-level inverse operations, and routes for tree CRUD, search, mirrors, links, import, export, and history. Those routes do not exist yet.

`replica/schema.sql` also needs a correction before implementation. `placements.parent_node_id` points to a node. Breadcrumbs, mirror locations, and placement-local collapse require a `parent_placement_id` that points to another placement. The schema and the architecture currently describe different trees.

The M1 contract is present in `AGENTS.md` and the Playwright suite. After installing the missing local dependencies, these checks passed.

- `npm run check`
- `npm test`, with 9 tests passing
- `npm run test:backend`, with 2 tests passing
- `npm run build`
- `npm run test:e2e`, with 12 tests passing

The initial test attempt failed because `node_modules` and `.venv` were absent. The repository has no Git metadata, so the landing units below are logical PR IDs. A real worktree based review needs Git metadata restored or an equivalent checkpoint mechanism.

## Target data shape

Define this shape before adding M2 features.

- `NodeId` and `PlacementId` are separate branded IDs.
- A node owns rich main text, rich note text, completion state, layout mode, and timestamps.
- A placement owns `parentPlacementId`, `nodeId`, `rank`, and `isCollapsed`.
- A root placement has a stable ID that the M1 DOM contract can expose as `data-root-placement-id`.
- Rich text uses a restricted typed document model. The contenteditable DOM is a view of that model and is never the source of truth.
- Commands use a discriminated union. A command result contains the changed placements or nodes, the next focus placement, and the next selection range.
- External JSON and database rows are parsed at the boundary into these domain types.

Use `parent_placement_id` consistently in the SQL schema, API DTOs, breadcrumbs, visible-row traversal, move validation, and test fixtures. Do not add a compatibility layer that keeps the old `children` model after callers move to the new model.

## Dependency graph

```text
P0 contract and cleanup
  -> P1 node-placement storage and API migration
      -> P2a transaction history
          -> P2b M2 rich text, notes, completion, and marks
              -> P3 M3 search projection
      -> P4a M4 placement moves and list drag
          -> P4b M4 mirrors and DAG checks
          -> P4c M4 internal links and backlinks
              -> P6 M5 board projection and card drag
          -> P6 M5 board projection and card drag
P2b + P4a + P4c -> P7 M5 import and export
P3 + P6 + P7 -> P8 closure and legacy removal
```

P4a can branch from P1 while P2a is in review. P3 can branch from P2b. The final landing order remains P0, P1, P2a, P2b, P3, P4a, P4b, P4c, P6, P7, and P8 because the shared workspace should advance one verified unit at a time. Card drag belongs to P6 because it requires Board projection.

## P0 contract and cleanup

**Depends on**

- The current M1 suite passes.
- The unresolved recon cases are either measured against the source or recorded as LoomTree policy.

**Files**

- `replica/architecture.md`
- `replica/schema.sql`
- `replica/recon.md`
- `AGENTS.md`
- New domain type and API contract files under `src/` and `backend/`
- New fixtures under `tests/`

**Change**

- Replace `parent_node_id` with `parent_placement_id` in the target schema.
- Define node, placement, rank, rich text, cursor, command, and snapshot types.
- Define the route request and response shapes for nodes, placements, search, mirrors, links, import, export, and history.
- Define how a root placement is represented.
- Record the five inferred keyboard cases in `replica/recon.md` as verified behavior or explicit LoomTree policy.
- Remove or mark the legacy Folio model, code-block editor, star, trash, and IndexedDB fallback. The target scope does not include them.
- Align all product identifiers with LoomTree, including the service worker and visible labels.

**Result**

A developer can implement the next unit without choosing IDs, parent semantics, rich text serialization, or route shapes during feature work.

**Verification**

- Unit check. A schema and DTO test constructs a mirror tree with two placements for one node and validates the root, parent, rank, and collapse fields.
- Live check. A minimal browser fixture reads a node through the planned API and sees the current M1 row selectors unchanged.
- Performance check. Record the trunk baseline for loading a 100-node seed and fail a later unit when the same probe exceeds 1.5 times the baseline p95.
- Review gate. Required before P1 because this unit changes the persistence contract.

## P1 node-placement storage and API migration

**Depends on**

- P0 contract is landed.

**Files**

- `replica/schema.sql`
- `backend/app.py` and extracted backend database or domain modules
- `src/tree.ts` or its replacement domain module
- `src/storage.ts` or its replacement API client
- `src/main.tsx`
- `tests/backend/`
- `tests/e2e/fixtures/`

**Change**

- Add a real SQLite migration path. `connect()` must stop creating an unrelated legacy schema on every request.
- Store nodes and placements separately. Keep placement IDs stable through reorder, zoom, collapse, and reload.
- Add transactional node and placement CRUD and move validation.
- Keep the test reset and seed endpoints isolated under `APP_ENV=test`. Make the seed response return separate node and placement IDs while preserving the existing M1 fixture API.
- Replace whole-outline saves with parsed API DTOs and transactional commands.
- Move visible-row traversal and breadcrumbs to placement identity.
- Migrate all callers to the new domain shape, then delete the old `Outline` API and unused compatibility code.

**Result**

M1 runs on the target storage model. A node can have two placements before mirror UI exists. Collapse state belongs to one placement. A move does not change the node ID.

**Verification**

- Unit check. Pytest covers migration from a clean database, stable placement IDs, rank ordering, separate node and placement IDs, rollback, and rejection of a parent placement inside the moving subtree.
- Live check. The fixed M1 Playwright suite runs unchanged with 1 worker and 0 retries against the isolated test database. It verifies the DOM contract, focus, selection offsets, reload persistence, and IME guards.
- Performance check. Measure API snapshot load plus first visible row render for 100, 1,000, and 10,000 placements on the pre-migration trunk. Fail when the p95 for any size exceeds 1.5 times its matching baseline.
- Review gate. Required before P2a because every later feature depends on this boundary.

## P2a transaction history

**Depends on**

- P1 is green.

**Files**

- Command and history modules under `src/`
- Backend command and history modules
- `replica/schema.sql`
- `tests/backend/`
- `tests/e2e/`

**Change**

- Persist one ordered operation record per atomic command. Store forward operations, inverse operations, and before and after cursor snapshots in one transaction.
- Define the history cursor, redo invalidation, crash recovery, reload behavior, and text batching.
- Implement undo and redo through SQLite transactions. Browser contenteditable undo must not change application state.
- Route the existing M1 structural and text commands through the command result and Focus/Selection Manager.
- Keep composition guards active for structural shortcuts.

**Result**

The existing M1 commands survive reload, undo and redo through the server-backed history ledger, and restore the same placement and selection range.

**Verification**

- Unit check. Pytest and TypeScript tests cover forward and inverse operations, ordered history, redo invalidation, crash rollback, text batching, and cursor snapshots.
- Live check. Playwright performs Enter, Backspace, Tab, completion-independent text edits, reloads, and performs undo and redo. It asserts the tree, active placement, and selection offsets.
- Performance check. Measure keydown-to-selection-restore p95 over 100 existing M1 edits in a 1,000-placement fixture. Record the migrated M1 baseline and fail above 1.5 times that baseline.
- Review gate. Required because this unit changes command persistence and caret restoration.

## P2b M2 rich text, notes, completion, and marks

**Depends on**

- P2a is green.

**Files**

- Rich text and editor modules under `src/`
- `src/main.tsx`
- `src/caret.ts`
- Backend node and command modules
- `tests/backend/`
- `tests/e2e/`

**Change**

- Add note editing with multi-line content and explicit note mode.
- Add completion as a node command with the documented visibility behavior.
- Add bold, italic, underline, and external link marks using the restricted rich text model.
- Route every formatting, completion, and note edit through the history ledger and Focus/Selection Manager.
- Keep composition guards active for formatting triggers.

**Result**

A user can edit notes and inline marks, toggle completion, undo and redo those edits, and return to the same placement and selection range after each command.

**Verification**

- Unit check. Pytest and TypeScript tests cover rich text parsing, serialization, mark boundaries, note lines, completion, formatted undo, IME behavior, and selection snapshots across marks.
- Live check. Playwright edits a note, applies each mark to a selection, toggles completion, reloads, and performs undo and redo. It asserts text, marks, completion state, active placement, and selection offsets.
- Performance check. Measure formatted-edit and selection-restore p95 over 100 edits in a 1,000-placement fixture. Use the P2a baseline and fail above 1.5 times that baseline.
- Review gate. Required because this unit changes editor interaction and caret behavior.

## P3 M3 search projection

**Depends on**

- P2b is green.

**Files**

- Search parser and projection modules under `src/` and `backend/`
- `src/main.tsx`
- `tests/backend/`
- `tests/e2e/`

**Change**

- Parse `#tag`, `@mention`, `is:completed`, and `-keyword` into a typed query.
- Keep matching placements and the complete ancestor placement path.
- Highlight matching ranges outside the uncontrolled plain text editor.
- Keep editing enabled in the projection and route edits to the source node.
- Define duplicate-node behavior when two placements of the same node match.

**Result**

Search is a read-only projection over placements. It prunes unrelated branches, retains paths to hits, and edits the underlying node without losing placement context.

**Verification**

- Unit check. Tests cover operator precedence, exclusions, tags, mentions, completed visibility, ancestor retention, mirrors, duplicate matches, and UTF-16 or Unicode offset handling.
- Live check. Playwright enters each operator, checks visible placement IDs and ancestor rows, checks highlighted ranges, then edits a hit and verifies the source node in a second view.
- Performance check. Measure query-to-render p95 for 10,000 nodes with 1,000 matches. Fail above 1.5 times a baseline recorded on the P2b trunk.
- Review gate. Required because filtered editing changes navigation and selection behavior.

## P4a M4 placement moves and drag

**Depends on**

- P1 is green.

**Files**

- Placement command and rank modules under `backend/` and `src/`
- `src/main.tsx`
- `tests/backend/`
- `tests/e2e/`

**Change**

- Add LexoRank-style insertion between adjacent siblings.
- Add reorder and cross-level move commands using placement IDs.
- Reject self and descendant moves in the same transaction as the write.
- Use the same move command for list drag and future board drag.
- Preserve focus and selection after a drag or keyboard move.

**Result**

Moving a placement changes its parent and rank without renumbering unrelated siblings or changing the referenced node.

**Verification**

- Unit check. Tests insert at the beginning, middle, and end, repeat inserts between the same neighbors, preserve ranks for unaffected siblings, and roll back invalid moves.
- Live check. Playwright drags a list row across levels, reloads, and verifies order, depth, placement ID, focus, and collapse state.
- Performance check. Measure rank generation and transaction p95 for 1,000 siblings and 100 repeated middle inserts. Fail above 1.5 times the baseline recorded before the unit.
- Review gate. Required because drag and keyboard movement change interaction behavior.

## P4b M4 mirrors and DAG checks

**Depends on**

- P4a is green.

**Files**

- Mirror command and placement modules under `backend/` and `src/`
- `src/main.tsx`
- `tests/backend/`
- `tests/e2e/`

**Change**

- Create a second placement for an existing node without copying node content.
- Keep collapse state and breadcrumb paths independent per placement.
- Reject a mirror that would place a node under itself or under a descendant placement.
- Define mirror deletion and detach behavior before adding the menu action.

**Result**

One node can appear in multiple locations. Editing the content updates both locations. Collapsing or zooming one placement does not alter the other.

**Verification**

- Unit check. Tests prove shared node identity, separate placement state, independent ranks, cycle rejection, and rollback.
- Live check. Playwright creates a mirror, edits the source, collapses the two placements independently, zooms through each breadcrumb path, and reloads.
- Performance check. Measure mirror creation and two-placement render p95 in a 10,000-placement tree. Fail above 1.5 times the baseline recorded before the unit.
- Review gate. Required because mirrors change identity and navigation semantics.

## P4c M4 internal links and backlinks

**Depends on**

- P2b is green.
- P4a is green.

**Files**

- Link parser and backlink index modules under `backend/` and `src/`
- `src/main.tsx`
- `replica/schema.sql`
- `tests/backend/`
- `tests/e2e/`

**Change**

- Parse `[[target]]` links at the node boundary.
- Rebuild backlinks atomically when node content changes.
- Store source node, target node, and source range in the index.
- Add destination selection and backlink navigation without placing decoration inside the plain text editor.

**Result**

Internal links resolve to nodes and backlink queries return every source and range that points to a target.

**Verification**

- Unit check. Tests cover multiple links, repeated links, renamed targets, deleted targets, malformed syntax, Unicode ranges, and atomic index replacement.
- Live check. Playwright types an internal link, selects a target, opens the destination, and checks the backlink list after reload.
- Performance check. Measure link rebuild p95 for 10,000 nodes and 50,000 links. Fail above 1.5 times the baseline recorded before the unit.
- Review gate. Required because link triggers and navigation affect editing behavior.

## P6 M5 board projection

**Depends on**

- P1 is green.
- P4a is green.
- P4c is green for link and navigation consistency.

**Files**

- Board projection and drag modules under `src/` and `backend/`
- `src/main.tsx`
- `src/style.css`
- `tests/backend/`
- `tests/e2e/`

**Change**

- Render direct child placements as columns and grandchild placements as cards.
- Store board mode on the node.
- Use the existing placement move command for card movement.
- Keep card text editing, completion, links, mirrors, and collapse behavior consistent with list view.

**Result**

Board is a projection of the same placement graph. Switching layout does not duplicate or transform data.

**Verification**

- Unit check. Tests assert that columns and cards are placements, that node identity is shared, and that card moves update parent and rank only.
- Live check. Playwright switches to Board, verifies columns and cards, edits a card, drags it between columns, reloads, and switches back to List.
- Performance check. Measure board render p95 and drag completion p95 for 100 columns and 1,000 cards. Fail above 1.5 times the baseline recorded before the unit.
- Review gate. Required because the unit adds a second editing and drag layout.

## P7 M5 import and export

**Depends on**

- P2b is green.
- P4a is green.
- P4b is green.
- P4c is green.
- P6 is green.

**Files**

- Import and export modules under `backend/` and `src/`
- `src/main.tsx`
- `tests/backend/fixtures/`
- `tests/backend/`
- `tests/e2e/`

**Change**

- Add OPML and indented plain-text export.
- Add OPML and plain-text import into a clean workspace.
- Preserve node identity where the format supports it and create new IDs otherwise.
- Preserve notes, inline marks, completion, layout mode, placement order, and collapsed placement state.
- Parse the complete import before opening one explicit database transaction. A failed import leaves the workspace unchanged.

**Result**

The sandbox fixture round-trips through both formats with a documented normalization rule for fields the format cannot represent.

**Verification**

- Unit check. Import and export a fixture containing the 15 semantic sandbox nodes, notes, marks, completion, mirrors, links, board state, and collapsed placements. Compare normalized structure and verify rollback on malformed input.
- Live check. Playwright exports OPML and plain text, imports each into a clean test database, and checks DOM structure, completion, notes, marks, board state, and collapse state.
- Performance check. Measure export and import p95 for the 15-node fixture and a 10,000-node fixture. Fail above 1.5 times the baseline recorded before the unit.
- Review gate. Required because import can replace the complete workspace and export defines a public data format.

## P8 closure and legacy removal

**Depends on**

- P3, P6, and P7 are green.

**Files**

- `src/`
- `backend/`
- `tests/`
- `README.md`
- `replica/architecture.md`
- `replica/features.csv`
- `AGENTS.md` only when the fixed contract needs clarification

**Change**

- Delete the old `Outline` model, whole-document save path, legacy Folio identifiers, and dead feature code after all callers have moved.
- Update the README to describe the actual API, test commands, and M2 through M5 state.
- Run a repository-wide naming and route sweep.
- Add a clean-database migration test and a full acceptance fixture.

**Result**

The implementation and documents describe one data model and one command path. No compatibility code remains without a documented reason.

**Verification**

- Unit check. Full TypeScript, Python, and domain test suites pass.
- Live check. The complete Playwright suite runs with one worker, zero retries, and an isolated `APP_ENV=test` database. It covers M1 through M5 on a clean database and after reload.
- Performance check. Repeat every recorded probe and compare with its trunk baseline. Investigate any regression above 1.5 times baseline before declaring completion.
- Review gate. Required for the final migration and deletion pass.

## Worktree and review constraint

The repository currently has no `.git` directory. The logical PR IDs above describe the landing order, dependency graph, and review gates. A long-running Pi task should restore Git metadata or use explicit filesystem checkpoints before it starts P1. Until then, the live checks can run in the current workspace, but the separate-worktree requirement remains unproven.

The five inferred keyboard cases in `replica/recon.md` also remain an explicit unknown. The task can proceed after the project records a clone policy for each case. It should not silently turn an inference into a regression oracle.
