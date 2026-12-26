# Gap Specification 03: Node Types — Core Lists, Todos & Headings

**Scope**: Official Workflowy Help documentation (5 pages) + embedded YouTube video + cross-referenced official Keyboard Shortcuts (`1686`), Markdown (`1660`), and Slash Command (`1687`) docs, audited against the local OneList (`LoomTree`) codebase (`src/`, `backend/`, `tests/`).

---

## 1. Topic Coverage & Video Index Table

| # | Topic | Doc URL | Embedded Video (URL + Title + Transcript Status) | Local Status |
|---|---|---|---|---|
| 1 | Change node types | https://community.workflowy.com/t/change-node-types/1662 | https://www.youtube.com/watch?v=8svn7dhr3Vc — **Help - Change Node Types** (2m24s, uploaded 2026-03-23) — **Extracted** (full English transcript + 5 chapters: `0:00 Intro`, `0:25 Example`, `0:52 Node Types`, `1:19 Boards`, `1:43 Item Types`) | **Partial** |
| 2 | Bullet list | https://community.workflowy.com/t/bullet-list/1663 | No embedded video *(2 animated GIFs inspected: `bullets-article-styles-demo.gif`, `bullets-drag-to-move.gif`)* | **Partial** |
| 3 | Numbered lists | https://community.workflowy.com/t/numbered-lists/1664 | No embedded video *(1 animated GIF inspected: `numbering-2.gif`)* | **Missing** |
| 4 | Todos | https://community.workflowy.com/t/todos/1665 | No embedded video *(2 animated GIFs inspected: `bullet-types-todos.gif`, `bullet-types-hide-complete-todos.gif`)* | **Missing** |
| 5 | Headings and paragraphs | https://community.workflowy.com/t/headings-and-paragraphs/1666 | No embedded video *(1 animated GIF inspected: `bullet-types-paragraphs-and-headings.gif`)* | **Missing** |

**Cross-referenced official Workflowy docs used to verify exact shortcuts, slash commands, and Markdown triggers**:
- Keyboard shortcuts: https://community.workflowy.com/t/keyboard-shortcuts/1686
- Markdown: https://community.workflowy.com/t/markdown/1660
- Slash command: https://community.workflowy.com/t/slash-command/1687

---

## 2. Per-Topic Deep Spec & Local Codebase Comparison

### 2.1 Change node types (`t/change-node-types/1662`)

**Documented & Video-Demonstrated Workflowy Behavior**:
- **Universal conversion without data loss** (`1662`, video `00:01–00:22`, `01:44–01:59`): Every node starts as a bullet and can be converted to any other node type or back to a bullet at any time; its text, inline formatting, note, completion state, children, backlinks, and mirror links remain intact.
- **Node menu ("Turn into")** (`1662`, video `00:53–01:20`): Hovering over a bullet reveals the node menu (`•••`); clicking **Turn into** opens a list of formatting/item types (`Bullet`, `To-do`, `Numbered`, `Heading 1`, `Heading 2`, `Heading 3`, `Paragraph`, plus `Code block`, `Quote block`, `Divider`) and layout types (`Board`, `Dashboard`, `Table`).
- **Slash menu & keyboard shortcuts** (video `02:01–02:09`, `1686`, `1687`): All item types are accessible via `/` slash commands and dedicated hotkeys:
  - `Opt+Cmd+1` / `Alt+Ctrl+1` → Heading 1
  - `Opt+Cmd+2` / `Alt+Ctrl+2` → Heading 2
  - `Opt+Cmd+3` / `Alt+Ctrl+3` → Heading 3
  - `Opt+Cmd+4` / `Alt+Ctrl+4` → Paragraph
  - `Opt+Cmd+6` / `Alt+Ctrl+6` → Code block *(already implemented)*
  - `Opt+Cmd+7` / `Alt+Ctrl+7` → Quote block *(tracked in advanced node-types spec)*
  - `Opt+Cmd+8` / `Alt+Ctrl+8` → Bullet
  - `Opt+Cmd+9` / `Alt+Ctrl+9` → To-do
  - `Opt+Cmd+0` / `Alt+Ctrl+0` → Numbered list
- **Node types vs. Layouts & Mixing types** (`1662` "Layouts" & "Mixing types", video `01:06–01:42`): Node types change an individual node's appearance/behavior, whereas layouts (`Board`, `Dashboard`, `Table`) change how its children are displayed. Types can be freely mixed in any hierarchy (e.g., a Heading node with Todo children inside a Board column; a Board card containing nested bullets/todos/headings).

**Current Local Implementation**:
- **Data model**: `LayoutMode` is restricted to `'list' | 'board' | 'code'` in `src/domain.ts:12`, `backend/app.py:544,798`, `backend/migration.py:322`, and `backend/interchange.py:66`.
- **SQLite & Undo/Redo**: `nodes.layout_mode TEXT NOT NULL DEFAULT 'list'` (`backend/migration.py:31`) has no `CHECK` constraint blocking new string values, and `backend/history.py:29,235,287-292,660-675,860-868` already snapshots/restores `layout_mode` in delta undo/redo, and `backend/graph.py:814-821` already preserves `layout_mode` on `detach_placement`.
- **Node menu**: `NodeRow.tsx:741-779` renders a 3-button segmented control under `Turn into` with only `Bullet`, `Board`, and `Code`.
- **DOM attributes**: `NodeRow.tsx:480` only sets `data-node-type="code-block"` for code blocks and leaves it `undefined` for everything else.
- **Shortcuts**: Only `Opt+Cmd+6` / `Alt+Ctrl+6` (`Digit6`) is wired (`src/main.tsx:3689-3693`).
- **Multi-select**: `MultiSelectMenu` (`src/ProductivityModals.tsx:895-952`) only supports converting selected items into `Code block` (`batchConvertToCodeBlock`), not `To-do`, `Numbered`, `Bullet`, `H1–H3`, or `Paragraph`.
- **Verdict**: **Partial** — the `layoutMode` / `setLayoutMode` plumbing and delta undo/redo infrastructure exist, but only 3 modes (`list`, `board`, `code`) are supported.

---

### 2.2 Bullet list (`t/bullet-list/1663`)

**Documented Workflowy Behavior**:
- **Default type**: Every bullet can hold text, a note, and infinitely nested children.
- **Create a bullet** (`1663`, GIF `bullets-article-styles-demo.gif`): `Enter` at end of bullet, **New node** button in sidebar, or `+` button in canvas.
- **Nest bullets** (`1663`): `Tab` to indent beneath previous sibling, `Shift+Tab` to outdent; unlimited depth.
- **Move a bullet** (`1663`, GIF `bullets-drag-to-move.gif`): Drag bullet with placement indicator (children move with it) or run `/move to` to pick a destination.
- **Expand and collapse** (`1663`):
  - Single-click triangle beside a bullet to expand/collapse its direct children.
  - **Double-click the triangle** to expand or collapse **everything nested beneath that bullet** (recursive subtree toggle).
- **Restore bullet type** (`1663`, `1686`, `1687`): Open node menu → **Bullets**, run `/bullets`, or press `Opt+Cmd+8` / `Alt+Ctrl+8`; content and nested children remain in place.

**Current Local Implementation**:
- **Create / Nest / Move / Single-click collapse**: Implemented at parity:
  - `Enter` split/create (`src/main.tsx:3846-3914`), sidebar `New node` (`src/main.tsx:4544-4551`), canvas `+` (`src/main.tsx:4724-4733`).
  - `Tab` / `Shift+Tab` (`src/main.tsx:3916-3937`).
  - Bullet drag (`src/editor/NodeRow.tsx:542-546`, `src/drag.tsx`) and `/move` (`src/ProductivityModals.tsx:591-597`, `src/main.tsx:2268-2269`).
  - Single-click expand/collapse (`src/editor/NodeRow.tsx:524-534`, `src/main.tsx:4193-4197`).
- **Missing / Broken**:
  1. **No double-click recursive expand/collapse**: `button[data-testid="node-toggle"]` in `src/editor/NodeRow.tsx:524-534` only binds `onClick`, with no `onDoubleClick` subtree expand/collapse handler.
  2. **No `/bullets` slash command**: `slashCommandsFor()` (`src/ProductivityModals.tsx:576-637`) has no `bullet` command; typing `/bullets` matches zero commands (`'bullet'.includes('bullets')` is `false` on `codeBlock`, and `board` only has `'list'`).
  3. **No `Opt+Cmd+8` / `Alt+Ctrl+8` shortcut**: Missing from `src/main.tsx`.
  4. **Node menu `Bullet` button** (`src/editor/NodeRow.tsx:744-757`): Hardcodes `if (node.layoutMode === 'board') onToggleLayout(row) else if (isCodeBlock) onToggleCodeBlock(row)` instead of generically setting `layoutMode: 'list'` from any node type.
- **Verdict**: **Partial**.

---

### 2.3 Numbered lists (`t/numbered-lists/1664`)

**Documented & GIF-Demonstrated Workflowy Behavior**:
- **Display & auto-numbering** (`1664`, GIF `numbering-2.gif`):
  - Renders a sequential number (`1.`, `2.`, `3.`, ...) beside each numbered item. In `numbering-2.gif`, the bullet dot remains to the left for zoom/drag/menu while `1. ` sits immediately left of the editable text (outside plain text content).
  - Numbers automatically recompute whenever items are added, removed, reordered (drag or `Alt+Shift+↑/↓`), indented (`Tab`), outdented (`Shift+Tab`), or changed to/from numbered.
  - Consecutive numbered siblings under the same parent increment `1., 2., 3., ...`; a non-numbered sibling breaks the run and the next numbered sibling restarts at `1.`. Nested numbered children maintain an independent `1., 2., ...` sequence.
  - When completed items are hidden (`showCompleted === false`), visible numbered siblings re-number contiguously without gaps.
- **Creation triggers** (`1664`, `1686`):
  - Slash command: `/number` (aliases `/numbered`, `/ordered`).
  - Keyboard shortcut: `Cmd+Opt+0` (macOS) / `Ctrl+Alt+0` (Windows/Linux).
  - Node menu: **Turn into → Number** (and Multi-Select menu for batch conversion).
  - Markdown prefix: typing `1. ` at the start of an unformatted bullet converts it to a numbered item and strips `1. `.
- **Continuation & Stop numbering** (`1664`, GIF `numbering-2.gif`):
  - Pressing `Enter` at the end (or middle) of a numbered item creates the next sibling as a numbered item (`2.`, etc.) with auto-incremented index.
  - Pressing `Enter` on an **empty** numbered item (or `Backspace` at offset `0` of an empty numbered item) stops numbering and reverts the item to a regular bullet (`list`).
  - Running `/number` again, pressing `Cmd+Opt+0`/`Ctrl+Alt+0` again, or choosing **Bullet** from the node menu / `/bullets` / `Cmd+Opt+8` converts the node back to a regular bullet; subsequent `Enter` creates regular bullets.
- **Search, Persistence & Interchange**:
  - Filter via `is:numbered` (and `-is:numbered`).
  - Persisted in SQLite `nodes.layout_mode = 'numbered'`, undo/redo deltas, and OPML export/import.

**Current Local Implementation**:
- Completely absent across `src/domain.ts`, `src/editor/NodeRow.tsx`, `src/Board.tsx`, `src/main.tsx`, `src/ProductivityModals.tsx`, `src/search.ts`, `src/SearchControls.tsx`, `backend/app.py`, `backend/search.py`, and `backend/interchange.py`.
- `splitPlacement` in `backend/app.py:567-596,831-862` always creates the new node via `ensure_node()` with default `layout_mode = 'list'`, with no option to inherit `layout_mode`.
- **Verdict**: **Missing**.

---

### 2.4 Todos (`t/todos/1665`)

**Documented & GIF-Demonstrated Workflowy Behavior**:
- **Checkbox node type vs. Completed bullet** (`1665`, GIF `bullet-types-todos.gif`):
  - A Todo is a distinct node type displaying an interactive checkbox (`☐` unchecked / `☑` checked) next to the text (outside `div[data-testid="node-content"]`).
  - In `bullet-types-todos.gif` (frame 4), the bullet dot is hidden by default on todos and revealed on row hover (`••• • ☐`) so zoom, drag, and node menu stay usable.
  - Clicking the checkbox toggles completion (`completedAt` set/cleared). Completed todos show a checked box + strikethrough + muted text and remain in the outline until hidden or deleted.
  - Regular bullets can still be marked completed via `Cmd/Ctrl+Enter` or node menu without becoming checkbox todos; todos remain todos when uncompleted.
- **Creation triggers** (`1665`, `1660`, `1686`, GIF `bullet-types-todos.gif`):
  - **Multi-select menu**: Selecting 1+ bullets shows **To-do (`⌥⌘9` / `Alt+Ctrl+9`)** in the selection action menu and converts all selected items in one undoable action.
  - **Node menu**: **Turn into → To-do**.
  - **Text menu (`SelectionToolbar`)**: Doc explicitly states *"from the node menu, the text menu, or a slash command"*.
  - **Slash command**: `/todo` (aliases `/to-do`, `/task`).
  - **Keyboard shortcut**: `Opt+Cmd+9` (macOS) / `Alt+Ctrl+9` (Windows/Linux).
  - **Markdown prefix** (`1660`): typing `[] ` or `[ ] ` (and optionally `[x] ` for a completed todo) at the start of a bullet converts it into a Todo and strips the prefix.
- **Enter / Backspace behavior**:
  - `Enter` on a non-empty Todo creates the next sibling as an uncompleted **Todo**.
  - `Enter` on an empty Todo (or `Backspace` at offset `0` on an empty Todo) converts it back to a regular bullet (`list`).
- **Search operator (`is:todo`)** (`1665`):
  - `is:todo` finds **all Todo-typed nodes** (and `-is:todo` excludes them); combining `is:todo -is:complete` finds open todos, while `is:todo is:complete` finds completed todos.
- **Hide/show completed todos** (`1665`, GIF `bullet-types-hide-complete-todos.gif`, `1686`):
  - Top bar checkmark toggle hides/shows completed items (both completed todos and completed bullets).
  - Keyboard shortcut: `Cmd+O` (macOS) / `Ctrl+O` (Windows/Linux).

**Current Local Implementation**:
- **Completion toggle & hide-completed UI exist**: `toggleCompleted` (`backend/app.py:786-795`), `Cmd/Ctrl+Enter` (`src/main.tsx:3724-3728`), and the top-bar checkmark toggle `[data-testid="completed-visibility-toggle"]` (`src/SearchControls.tsx:455-465`, persisted via `loomtree.showCompleted` in `src/workspace.ts:412-425`) are implemented.
- **Missing / Actively Wrong**:
  1. **No `todo` node type or checkbox UI** in `src/domain.ts`, `src/editor/NodeRow.tsx`, or `backend/app.py`.
  2. **Semantic bug in `is:todo` search**: Both `src/search.ts:423` and `backend/search.py:433` alias `is:todo` to `incomplete` (`lower === 'is:incomplete' || lower === 'is:open' || lower === 'is:todo'`), and `SearchControls.tsx:40` maps `is:todo` to the `Incomplete` status preset! Consequently, `is:todo` matches **every uncompleted regular bullet** instead of Todo nodes.
  3. **Semantic bug in `/todo` slash command**: `src/ProductivityModals.tsx:583` lists `'todo'` in `keywords` for the `complete` command, so typing `/todo` and pressing Enter marks the bullet *completed* instead of turning it into a Todo!
  4. **No `Opt+Cmd+9` / `Alt+Ctrl+9` shortcut**, no `To-do` button in `MultiSelectMenu` or `SelectionToolbar`, no `[] ` / `[ ] ` Markdown trigger.
  5. **No `Cmd+O` / `Ctrl+O` shortcut** for toggling completed-item visibility (confirmed zero keybindings in `src/main.tsx`).
- **Verdict**: **Missing** (only generic bullet completion & toolbar hide-completed button exist).

---

### 2.5 Headings and paragraphs (`t/headings-and-paragraphs/1666`)

**Documented & GIF-Demonstrated Workflowy Behavior**:
- **4 visual hierarchy node types** (`1666`, GIF `bullet-types-paragraphs-and-headings.gif`):
  - **Heading 1 (`h1`)**, **Heading 2 (`h2`)**, **Heading 3 (`h3`)**, and **Paragraph (`paragraph` / `p`)**.
  - Typography scales down cleanly (`H1 > H2 > H3 > Paragraph/Body`) with heading font-weight and comfortable vertical rhythm.
  - **Bullet hidden until hover**: Explicitly documented (*"The bullet is hidden until you hover over the text, but the item keeps its place in your outline and can still contain nested content"*) and shown in `bullet-types-paragraphs-and-headings.gif`. Collapse triangles remain visible when children exist; hovering/focusing reveals the bullet dot and `•••` menu trigger.
- **Creation triggers** (`1666`, `1660`, `1686`, GIF `bullet-types-paragraphs-and-headings.gif`):
  - **Floating context/text menu (`SelectionToolbar`)**: GIF demonstrates selecting text and clicking `H1`, `H2`, `¶` (plus `H3` per doc) directly in the floating text toolbar to update the containing node.
  - **Node menu ("Turn into") & Multi-Select menu**: `H1`, `H2`, `H3`, `Paragraph` options.
  - **Slash commands**: `/h1`, `/h2`, `/h3`, `/paragraph` (and aliases `/heading 1`, `/heading 2`, `/heading 3`, `/p`).
  - **Keyboard shortcuts** (`1686`): `Opt+Cmd+1` (H1), `Opt+Cmd+2` (H2), `Opt+Cmd+3` (H3), `Opt+Cmd+4` (Paragraph) on macOS; `Alt+Ctrl+1..4` on Windows/Linux.
  - **Markdown prefixes** (`1660`): typing `# `, `## `, `### ` at the start of a line auto-converts the node to H1, H2, H3 respectively and strips the `#` prefix (without breaking `#tag` syntax).
- **Enter / Backspace transitions**:
  - `Enter` at the end of `h1` / `h2` / `h3` creates a regular `list` bullet (avoiding sticky headings); `Enter` in the middle splits text cleanly.
  - `Enter` on a non-empty `paragraph` continues as a `paragraph`; `Enter` on an empty heading/paragraph or `Backspace` at offset `0` of an empty heading/paragraph resets the node to `list`.
- **Search operators** (`1666`):
  - `is:h1`, `is:h2`, `is:h3`, `is:paragraph` (plus negated `-is:h1`, `-is:h2`, `-is:h3`, `-is:paragraph`).

**Current Local Implementation**:
- Completely absent across frontend and backend (`EditablePageHeading` in `src/main.tsx:470-550` only styles the zoomed-in page root title as `<h1>`, not outline nodes).
- **Blocking parser bug for `/h1`, `/h2`, `/h3`**: `slashQuery()` in `src/editor/PlainTextEditor.tsx:104-111` uses regex `/(?:^|\s)(\/((?:[a-zA-Z]+(?: [a-zA-Z]*)?)?))$/` — it **only matches ASCII letters**, so typing `/h1`, `/h2`, or `/h3` immediately closes the slash menu on the digit!
- **`SelectionToolbar.tsx:241-306`** only contains `B`, `I`, `U`, `Inline code`, and `Link` buttons; no `H1`, `H2`, `H3`, or `¶` buttons.
- **`src/search.ts:15,213-223` & `backend/search.py:579-597`**: `PropertyOperator` has no `isH1`, `isH2`, `isH3`, or `isParagraph` operators.
- **Verdict**: **Missing**.

---

## 3. Actionable Gap Registry

### GAP-03-01: Unified Core Node Type Data Model, Backend Validation & Undo/Redo Persistence
- **Priority**: `P0`
- **Topic & Source**: Change node types (`https://community.workflowy.com/t/change-node-types/1662`, video *Help - Change Node Types* `00:01–00:22`, `01:44–01:59`)
- **Expected Workflowy Behavior**:
  - Any node can store and transition freely between `'list' | 'numbered' | 'todo' | 'h1' | 'h2' | 'h3' | 'paragraph' | 'board' | 'code'` via `setLayoutMode` (single or batched).
  - Converting between non-code types (`list`, `numbered`, `todo`, `h1`, `h2`, `h3`, `paragraph`, `board`) preserves `text` (including all inline marks, links, tags, mentions, dates, references), `note`, `completedAt`, `attachments`, `backlinks`, mirrors, and child edges.
  - Mirrored nodes share `layoutMode` across all occurrences; detaching a mirror copies `layoutMode`.
  - Every `setLayoutMode` change is persisted to SQLite, propagates via `WorkspaceDelta`, and is atomically undoable/redoable with cursor restoration via Focus/Selection Manager.
  - Visible rows expose `data-node-type` on `div[data-testid="node-row"]` (e.g., `numbered`, `todo`, `h1`, `h2`, `h3`, `paragraph`, `code-block`, or omitted/`bullet` for default `list`) while keeping all M1 DOM attributes (`data-testid="node-row"`, `data-placement-id`, `data-node-id`, `data-depth`, `data-collapsed`, `div[data-testid="node-content"]`) intact.
- **Current Local Behavior**:
  - `src/domain.ts:12`: `export type LayoutMode = 'list' | 'board' | 'code'`.
  - `backend/app.py:544,798`: rejects any `layoutMode` outside `{"list", "board", "code"}` with HTTP `400`.
  - `backend/migration.py:322`: coerces any `layout_mode` outside `{"list", "board", "code"}` to `"list"`.
  - `src/editor/NodeRow.tsx:480`: sets `data-node-type={isCodeBlock ? 'code-block' : undefined}`.
  - `backend/app.py:567-617,831-884`: `splitPlacement` and `createPlacement` ignore `layoutMode` and always insert `'list'`.
- **Verification Checklist**:
  - **Given** a node containing bold/link marks, a note, a tag, a date, and a child bullet, **When** `setLayoutMode` cycles it through `todo` → `numbered` → `h1` → `h2` → `h3` → `paragraph` → `list`, **Then** every transition succeeds (HTTP 200), updates `nodes.layout_mode`, preserves all marks/note/children, and sets matching `data-node-type` in the DOM.
  - **Given** a mirrored node converted to `h1`, **When** inspecting both placements and detaching one mirror, **Then** both placements render `data-node-type="h1"` before detach and the detached copy retains `layoutMode === 'h1'`.
  - **Given** a `setLayoutMode` change, **When** Undo (`Cmd/Ctrl+Z`) and Redo (`Shift+Cmd/Ctrl+Z`) are executed, **Then** `layoutMode` and caret position revert/reapply accurately without reload drift.
  - **Automated assertions**:
    - Backend pytest (`tests/backend/`): `POST /api/commands` accepts all 9 `layoutMode` values, rejects `"invalid"` with 400, round-trips through `undo`/`redo`, and `splitPlacement`/`createPlacement` accept optional `layoutMode`.
    - E2E Playwright: Assert `row.getAttribute('data-node-type')` updates on type change, survives `page.reload()`, and reverts on `Cmd/Ctrl+Z`.

---

### GAP-03-02: Todo Node Type — Checkbox UI, Hover-Only Bullet & Completion State
- **Priority**: `P0`
- **Topic & Source**: Todos (`https://community.workflowy.com/t/todos/1665`, GIF `bullet-types-todos.gif`)
- **Expected Workflowy Behavior**:
  - A node with `layoutMode === 'todo'` renders an accessible interactive checkbox (`button` or `input[type="checkbox"]` with `data-testid="node-todo-checkbox"`, `role="checkbox"`, `aria-checked="true|false"`) immediately left of the text container and **outside** `div[data-testid="node-content"]`.
  - Clicking the checkbox toggles `completedAt` via `toggleCompleted` without moving focus into an invalid state or triggering bullet zoom; undo/redo reverts completion cleanly.
  - On Todo rows, the bullet dot (`[data-testid="node-bullet"]`) is visually hidden (`opacity: 0`) by default and revealed on row hover/focus-within/menu-open so zoom, drag, and node menu remain accessible (while remaining in the DOM for M1 contract).
  - Completed todos render a checked checkbox + strikethrough muted text (`.row.done`) and stay visible until the user hides completed items; unchecking restores active styling while keeping `layoutMode === 'todo'`.
  - Todos work inside regular outlines and inside Board cards/columns (`src/Board.tsx`).
- **Current Local Behavior**:
  - `src/editor/NodeRow.tsx:536-557`: always renders a visible bullet dot (`BulletMark`) with no checkbox control for any node.
  - `src/style.css:796-815`: `.row.done` only styles completed bullets with muted dot + strikethrough; no checkbox styling exists.
- **Verification Checklist**:
  - **Given** a node with `layoutMode === 'todo'`, **When** rendered unhovered, **Then** `data-node-type="todo"` and `[data-testid="node-todo-checkbox"][aria-checked="false"]` are visible outside `[data-testid="node-content"]`, and `[data-testid="node-bullet"]` has computed opacity `0` until hovered.
  - **Given** an unchecked Todo node, **When** clicking `[data-testid="node-todo-checkbox"]`, **Then** `aria-checked` becomes `"true"`, the row gains `.done`, `completedAt` is persisted in backend state, and pressing `Cmd/Ctrl+Z` unchecks it.
  - **Given** a completed Todo node and `showCompleted` toggled off, **When** toggling completed visibility off and back on, **Then** the completed Todo hides and reappears with its checked box intact.
  - **Automated assertions**:
    - E2E Playwright: Verify checkbox click toggles `aria-checked` and `.done`, persists across `page.reload()`, does not alter `[data-testid="node-content"]` textContent, and works inside a Board card.

---

### GAP-03-03: Numbered List Node Type — Dynamic Auto-Numbering Across Siblings, Nesting, Reorder & Hidden Completed Items
- **Priority**: `P0`
- **Topic & Source**: Numbered lists (`https://community.workflowy.com/t/numbered-lists/1664`, GIF `numbering-2.gif`)
- **Expected Workflowy Behavior**:
  - Each node with `layoutMode === 'numbered'` renders a computed ordinal marker (`<span data-testid="node-number">1.</span>`, `2.`, `3.`, ...) beside the bullet and **outside** `div[data-testid="node-content"]`.
  - **Contiguous sibling runs**: Consecutive visible siblings with `layoutMode === 'numbered'` under the same parent placement are numbered `1.`, `2.`, `3.`, ... in rank order. Any non-numbered sibling (`list`, `todo`, `h1`, etc.) resets the counter so a subsequent numbered sibling starts at `1.`.
  - **Nesting isolation**: Indenting (`Tab`) a numbered item under a parent starts/joins an independent `1., 2., ...` sequence among its new siblings; outdenting (`Shift+Tab`) recomputes both levels immediately.
  - **Dynamic recomputation**: Adding, deleting, reordering (drag or `Alt+Shift+↑/↓`), changing a sibling's type, or hiding completed numbered items (`showCompleted === false`) immediately recomputes all affected numbers with zero gaps.
  - Works consistently in both List view and nested Board card lists (`src/Board.tsx`).
- **Current Local Behavior**:
  - No ordinal computation exists in `src/Board.tsx`, `src/derived.ts`, `src/workspace.ts`, or `src/editor/NodeRow.tsx`.
  - `NodeRow.tsx` has no `numberLabel` prop or `[data-testid="node-number"]` element.
- **Verification Checklist**:
  - **Given** 3 consecutive numbered siblings A, B, C, **Then** they display `1.`, `2.`, `3.` in `[data-testid="node-number"]` while `[data-testid="node-content"]` contains only `"A"`, `"B"`, `"C"`.
  - **Given** numbered siblings A (`1.`), B (`2.`), C (`3.`), **When** B is converted to a regular bullet, **Then** A displays `1.`, B has no number, and C resets to `1.`.
  - **Given** numbered siblings A (`1.`), B (`2.`), C (`3.`), **When** B is indented (`Tab`) under A, **Then** A displays `1.`, B displays `1.` (depth 1), and C updates to `2.` (depth 0).
  - **Given** numbered siblings A (`1.`), B (`2.`), C (`3.`), **When** B is moved down (`Alt+Shift+↓`), **Then** order becomes A (`1.`), C (`2.`), B (`3.`).
  - **Given** numbered siblings A (`1.`), B (`2.`), C (`3.`), **When** B is completed and `showCompleted` is turned off, **Then** A displays `1.` and C displays `2.`.
  - **Automated assertions**:
    - Unit test (`tests/workspace.test.mjs` or `tests/editor.test.mjs`): Pure helper computing sibling ordinals covers contiguous runs, breaks, nesting, and hidden completed items.
    - E2E Playwright: Verify DOM `[data-testid="node-number"]` text across add, delete, reorder, Tab/Shift+Tab, type-break, and hide-completed.

---

### GAP-03-04: Headings (H1, H2, H3) & Paragraph Node Types — Visual Hierarchy & Hover-Reveal Bullets
- **Priority**: `P0`
- **Topic & Source**: Headings and paragraphs (`https://community.workflowy.com/t/headings-and-paragraphs/1666`, GIF `bullet-types-paragraphs-and-headings.gif`)
- **Expected Workflowy Behavior**:
  - `h1`, `h2`, `h3`, and `paragraph` nodes render distinct visual typography and vertical spacing (`h1`: ~24–26px bold; `h2`: ~20px semibold/bold; `h3`: ~17px semibold; `paragraph`: body size regular weight with clean paragraph spacing), applied to both `PlainTextEditor` and `RichPreview` overlays so caret alignment never drifts!
  - **Hover-only bullet**: On `h1`, `h2`, `h3`, and `paragraph` rows, `[data-testid="node-bullet"]` is hidden by default (`opacity: 0`) and revealed (`opacity: 1`) on `.row:hover`, `.row:focus-within`, or `.row.menu-open`. The collapse triangle (`[data-testid="node-toggle"]`) remains visible whenever children exist.
  - **Full outline citizenship**: Headings and paragraphs keep their outline depth, indent guides, notes, attachments, backlinks, mirrors, and can contain nested children of any mixed type (e.g., H1 → H2 → Paragraph + Todo children).
  - **Caret/overlay alignment**: Because OneList overlays `RichPreview` over `PlainTextEditor` (`src/editor/editor.css`), heading font-size/weight/line-height MUST be identical on `.plain-content` and `.rich-preview` so selection and caret coordinates stay pixel-aligned.
- **Current Local Behavior**:
  - Only zoomed-in page root title renders as `<h1 className="wf-page-title">` (`src/main.tsx:504`).
  - No `h1`/`h2`/`h3`/`paragraph` CSS classes, `data-node-type` attributes, or hover-reveal bullet rules exist in `src/editor/NodeRow.tsx`, `src/editor/editor.css`, or `src/style.css`.
- **Verification Checklist**:
  - **Given** four sibling nodes typed `h1`, `h2`, `h3`, `paragraph`, **When** rendered, **Then** `getComputedStyle` font-size satisfies `h1 > h2 > h3 >= paragraph`, `data-node-type` equals `h1`/`h2`/`h3`/`paragraph`, and unhovered `[data-testid="node-bullet"]` has `opacity === "0"`, transitioning to `"1"` on row hover.
  - **Given** an `h1` node containing `#tag` and **bold** marks (triggering `RichPreview`), **Then** `.plain-content` and `.rich-preview` have identical computed `fontSize`, `fontWeight`, and `lineHeight`.
  - **Given** an `h1` node with nested `todo` and `list` children, **When** clicking `[data-testid="node-toggle"]`, **Then** children collapse and expand normally.
  - **Automated assertions**:
    - E2E Playwright: Assert computed font-size hierarchy, hover opacity transition on `node-bullet`, identical typography between `.plain-content` and `.rich-preview`, and collapse/expand on an H1 with children.

---

### GAP-03-05: Node Menu ("Turn into"), Multi-Select Batch Conversion & Selection Toolbar Type Controls
- **Priority**: `P0`
- **Topic & Source**: Change node types (`1662`, video `00:53–01:20`), Todos (`1665`, GIF `bullet-types-todos.gif`), Headings and paragraphs (`1666`, GIF `bullet-types-paragraphs-and-headings.gif`)
- **Expected Workflowy Behavior**:
  - **Node menu (`[data-testid="mirror-menu"]` "Turn into")**: Exposes all core node types (`Bullet`, `Numbered`, `To-do`, `H1`, `H2`, `H3`, `Paragraph`) alongside `Board` and `Code`, marking the active type with `aria-pressed="true"` / `.active`. Clicking **Bullet** resets *any* active type back to `'list'`.
  - **Multi-Select menu (`[data-testid="multi-select-menu"]`)**: Exposes node-type conversion (prominently **To-do** with shortcut hint `⌥⌘9` / `Alt+Ctrl+9` as shown in `bullet-types-todos.gif`, plus a compact "Turn into" group or options for `Bullet`, `Numbered`, `H1`, `H2`, `H3`, `Paragraph`). Applying a type to multiple selected rows commits a single atomic `batch` of `setLayoutMode` commands (one undo step).
  - **Floating Selection Toolbar (`[data-testid="selection-toolbar"]`)**: Includes node-type buttons **`H1`**, **`H2`**, **`H3`**, **`¶` (Paragraph)**, and **`To-do`** alongside `B`, `I`, `U`, `Inline code`, `Link` (matching `bullet-types-paragraphs-and-headings.gif` and `1665` "from the node menu, the text menu, or a slash command"), toggling the containing node's type while keeping selection/focus stable.
- **Current Local Behavior**:
  - `src/editor/NodeRow.tsx:741-779`: `Turn into` only renders 3 buttons (`Bullet`, `Board`, `Code`); `Bullet` only checks `board` and `code`.
  - `src/ProductivityModals.tsx:895-952`: `MultiSelectMenu` only offers `Complete`, `Indent`, `Outdent`, `Move to…`, `Code block`, `Delete`.
  - `src/editor/SelectionToolbar.tsx:241-306`: only offers `B`, `I`, `U`, `Inline code`, `Link`.
- **Verification Checklist**:
  - **Given** a bullet with node menu open, **When** clicking `To-do`, then reopening and clicking `H2`, then clicking `Bullet`, **Then** `data-node-type` transitions `undefined → todo → h2 → undefined` with accurate `aria-pressed` state.
  - **Given** 4 bullets selected via multi-select, **When** clicking `To-do` in `[data-testid="multi-select-menu"]`, **Then** all 4 rows become `data-node-type="todo"`, and a single `Cmd/Ctrl+Z` reverts all 4 back to bullets.
  - **Given** text highlighted inside a bullet, **When** clicking `H1`, `H2`, `H3`, `¶`, or `To-do` in `[data-testid="selection-toolbar"]`, **Then** the containing row updates to that type without losing the node text or inline marks.
  - **Automated assertions**:
    - E2E Playwright: Test all three UI entry points (`mirror-menu`, `multi-select-menu`, `selection-toolbar`) plus single-step Undo on batch multi-select conversion.

---

### GAP-03-06: Slash Commands for All Core Node Types + Digit-Matching `slashQuery` Regex Fix
- **Priority**: `P0`
- **Topic & Source**: Bullet list (`1663`: `/bullets`), Numbered lists (`1664`: `/number`), Todos (`1665`: `/todo`), Headings & paragraphs (`1666`: `/h1`, `/h2`, `/h3`, `/Paragraph`), Slash command (`1687`)
- **Expected Workflowy Behavior**:
  - Typing `/` at line start or after whitespace opens `[data-testid="slash-menu"]` and filters accurately on alphanumeric queries including digits (`/h1`, `/h2`, `/h3`).
  - Supported core node-type slash commands:
    - `/bullets` (alias `/bullet`) → converts node to `'list'`.
    - `/number` (aliases `/numbered`, `/ordered`) → toggles `'numbered'` (sets `'numbered'` if not numbered; reverts to `'list'` if already `'numbered'`, per `1664` "Stop numbering: Run `/number` again").
    - `/todo` (aliases `/to-do`, `/task`, `/checkbox`) → toggles `'todo'` (sets `'todo'` if not todo; reverts to `'list'` if already `'todo'`).
    - `/h1` (alias `/heading 1`) → sets `'h1'` (or toggles to `'list'` if already `'h1'`).
    - `/h2` (alias `/heading 2`) → sets `'h2'`.
    - `/h3` (alias `/heading 3`) → sets `'h3'`.
    - `/paragraph` (alias `/p`) → sets `'paragraph'`.
  - Executing a type slash command strips the `/query` token, preserves all remaining text and marks, updates `layoutMode` in a single undoable `batch`, and restores caret to the stripped position via Focus/Selection Manager.
  - Typing `/todo` MUST NOT match `Complete` (`complete` command must remove `'todo'` from its keywords).
- **Current Local Behavior**:
  - **Bug 1 (`src/editor/PlainTextEditor.tsx:106`)**: `const match = /(?:^|\s)(\/((?:[a-zA-Z]+(?: [a-zA-Z]*)?)?))$/.exec(prefix)` rejects digits, so `/h1`, `/h2`, `/h3` return `null` and dismiss the menu!
  - **Bug 2 (`src/ProductivityModals.tsx:583`)**: `complete` command has `keywords: ['complete', 'uncomplete', 'done', 'check', 'todo']`, hijacking `/todo`.
  - **Missing (`src/ProductivityModals.tsx:564,576-637` & `src/main.tsx:2158-2275`)**: `SlashCommandId` only contains `'complete' | 'link' | 'move' | 'board' | 'codeBlock' | 'date' | 'note' | 'upload' | 'mirror' | 'delete'`.
- **Verification Checklist**:
  - **Given** a bullet with text `"Plan"`, **When** typing `" /h1"` and pressing `Enter`, **Then** `[data-testid="slash-menu"]` stays open after typing `1`, `Heading 1` is top match, executing removes `/h1`, text remains `"Plan"`, and `data-node-type="h1"`.
  - **Given** a bullet `"Buy milk"`, **When** typing `" /todo"` + `Enter`, **Then** node becomes `data-node-type="todo"` with `completedAt === null` (NOT completed!).
  - **Given** a bullet `"Step one"`, **When** typing `" /number"` + `Enter`, **Then** it becomes `numbered` (`1.`); **When** running `/number` again, **Then** it reverts to regular bullet (`list`).
  - **Given** a heading or todo node, **When** typing `"/bullets"` + `Enter`, **Then** it reverts to regular bullet (`list`).
  - **Automated assertions**:
    - Unit test (`tests/editor.test.mjs`): `slashQuery('/h1', 3)` returns `{ tokenStart: 0, tokenEnd: 3, query: 'h1' }`; `slashQuery('foo /h2', 7)` returns `query: 'h2'`; `slashCommandsFor('todo', node)[0].id === 'todo'`; `slashCommandsFor('bullets', node)[0].id === 'bullet'`.
    - E2E Playwright: Exercise `/h1`, `/h2`, `/h3`, `/paragraph`, `/todo`, `/number` (toggle on + off), and `/bullets`.

---

### GAP-03-07: Keyboard Shortcuts for All Core Node Types (`Opt+Cmd+1..4, 8, 9, 0` / `Alt+Ctrl+1..4, 8, 9, 0`)
- **Priority**: `P0`
- **Topic & Source**: Numbered lists (`1664`), Todos (`1665` GIF), Keyboard shortcuts (`https://community.workflowy.com/t/keyboard-shortcuts/1686` "Item types" table)
- **Expected Workflowy Behavior**:
  - With focus in a node (or with multi-selected rows), pressing `(Meta|Ctrl) + Alt + Digit`:
    - `1` (`Digit1`) → Heading 1 (`h1`, or toggle to `list` if already `h1`)
    - `2` (`Digit2`) → Heading 2 (`h2`, or toggle to `list` if already `h2`)
    - `3` (`Digit3`) → Heading 3 (`h3`, or toggle to `list` if already `h3`)
    - `4` (`Digit4`) → Paragraph (`paragraph`, or toggle to `list` if already `paragraph`)
    - `8` (`Digit8`) → Bullet (`list`)
    - `9` (`Digit9`) → To-do (`todo`, or toggle to `list` if already `todo`)
    - `0` (`Digit0`) → Numbered list (`numbered`, or toggle to `list` if already `numbered`)
  - Must match on `event.code` (`Digit1`..`Digit0`) in addition to `event.key` because macOS `Option+Digit` produces dead keys / symbols (e.g., `Opt+1` = `¡`, `Opt+0` = `º`).
  - Must ignore when `event.isComposing || event.keyCode === 229` (M1 IME contract).
  - Preserves caret offset via Focus/Selection Manager.
  - Works in multi-select mode (applies to all top-level selected rows in one undoable batch).
  - All shortcuts are documented in `ShortcutsDrawer` (`src/ProductivityModals.tsx:365-417`).
- **Current Local Behavior**:
  - `src/main.tsx:3689-3693`: ONLY handles `Digit6` (`Opt+Cmd+6` / `Alt+Ctrl+6` for code block) and only on single-row editing (not wired in the global multi-select handler at `src/main.tsx:1487-1505`).
  - `src/ProductivityModals.tsx:365-417`: `buildShortcutGroups` only lists `Code block (⌥⌘6 / \`\`\`)`.
- **Verification Checklist**:
  - **Given** caret at offset 3 inside `"Alpha"`, **When** pressing `Alt+Meta+1` (`Digit1`) then `Alt+Meta+2` (`Digit2`) then `Alt+Meta+3` (`Digit3`) then `Alt+Meta+4` (`Digit4`) then `Alt+Meta+9` (`Digit9`) then `Alt+Meta+0` (`Digit0`) then `Alt+Meta+8` (`Digit8`), **Then** the row cycles through `h1 → h2 → h3 → paragraph → todo → numbered → list` while keeping caret at offset 3.
  - **Given** 3 multi-selected rows, **When** pressing `Alt+Meta+9` (or `Alt+Ctrl+9`), **Then** all 3 rows become `todo` in one undoable batch.
  - **Given** active IME composition (`isComposing: true`), **When** `Alt+Meta+1` fires, **Then** node type does NOT change.
  - **Automated assertions**:
    - E2E Playwright: Dispatch `Alt+Control+Digit1/2/3/4/8/9/0` (and macOS `Alt+Meta+Digit*` with non-ASCII `key` values like `¡`/`º`), verify `data-node-type`, caret preservation, multi-select batch conversion, and `ShortcutsDrawer` entries.

---

### GAP-03-08: Search Operator Parity & `is:todo` Semantic Bug Fix (`is:todo`, `is:h1`, `is:h2`, `is:h3`, `is:paragraph`, `is:numbered`)
- **Priority**: `P0`
- **Topic & Source**: Todos (`1665`: `is:todo`), Headings and paragraphs (`1666`: `is:h1`, `is:h2`, `is:h3`, `is:paragraph`), Numbered lists (`1664`)
- **Expected Workflowy Behavior**:
  - `is:todo` (and `-is:todo`) filters strictly by **Todo node type** (`node.layoutMode === 'todo'`), NOT by incomplete status!
    - Combining `is:todo -is:complete` matches incomplete todos; `is:todo is:complete` matches completed todos.
    - `is:incomplete` and `is:open` continue to match uncompleted items of any type.
  - `is:h1`, `is:h2`, `is:h3`, `is:paragraph` (alias `is:p`), `is:numbered` (alias `is:number`), plus negated forms (`-is:h1`, `-is:h2`, `-is:h3`, `-is:paragraph`, `-is:numbered`), filter strictly by `node.layoutMode`.
  - Frontend (`src/search.ts`) and backend (`backend/search.py`) parse and evaluate all operators identically (including inside `OR` branches and `>` ancestor chains).
  - `SearchControls.tsx` includes `is:todo`, `is:numbered`, `is:h1`, `is:h2`, `is:h3`, `is:paragraph` in `SEARCH_OPERATORS` autocomplete and in the `Item type` section (`TYPE_PRESETS`) of the filter popover; removes `'is:todo'` from `STATUS_PRESETS` (`Incomplete`).
- **Current Local Behavior**:
  - **Active bug in `src/search.ts:423`**: `} else if (!isQuoted && (lower === 'is:incomplete' || lower === 'is:open' || lower === 'is:todo')) { kind = 'incomplete' ... }`
  - **Active bug in `backend/search.py:433`**: `elif lower in {"is:incomplete", "is:open", "is:todo"}:`
  - **Active bug in `src/SearchControls.tsx:40`**: `{ label: 'Incomplete', token: '-is:complete', ..., matches: [..., 'is:todo'] }`
  - **Missing**: `src/search.ts:15,213-223,681-700` and `backend/search.py:579-597` only have `isBoard` and `isCodeBlock` among node-type properties.
- **Verification Checklist**:
  - **Given** a workspace containing 1 uncompleted bullet `"Regular"`, 1 uncompleted todo `"Open task"`, 1 completed todo `"Done task"`, 1 `h1`, 1 `h2`, 1 `h3`, 1 `paragraph`, and 1 `numbered` item:
    - **When** searching `is:todo` (with `showCompleted=true`), **Then** ONLY `"Open task"` and `"Done task"` match (`"Regular"` does NOT match!).
    - **When** searching `is:todo -is:complete`, **Then** ONLY `"Open task"` matches.
    - **When** searching `is:h1`, `is:h2`, `is:h3`, `is:paragraph`, `is:numbered`, **Then** each matches strictly its corresponding node type.
    - **When** searching `-is:h1`, **Then** every node except the `h1` matches.
  - **Automated assertions**:
    - Frontend unit (`tests/search.test.mjs`) + Backend pytest (`tests/backend/test_search.py`): Assert identical hit sets for `is:todo`, `-is:todo`, `is:todo is:complete`, `is:todo -is:complete`, `is:h1`, `is:h2`, `is:h3`, `is:paragraph`, `is:numbered`, and negated forms.
    - E2E Playwright (`tests/e2e/workflowy-search.spec.ts` or new spec): Assert typing `is:` in search autocomplete suggests `is:todo`, `is:h1`, `is:h2`, `is:h3`, `is:paragraph`, `is:numbered`, and clicking filter menu presets toggles them accurately.

---

### GAP-03-09: Type-Aware Enter & Backspace Editing Transitions (Continuation & Reset-to-Bullet)
- **Priority**: `P1`
- **Topic & Source**: Numbered lists (`1664`, GIF `numbering-2.gif`), Todos (`1665`), Headings and paragraphs (`1666`)
- **Expected Workflowy Behavior**:
  - **Enter on non-empty `numbered` or `todo`**:
    - Splitting at end or middle creates the new sibling with the same `layoutMode` (`numbered` or `todo`).
    - For `todo`, the newly created sibling is always **uncompleted** (`completedAt: null`), even if splitting a completed todo.
    - Pressing `Enter` at offset `0` of a non-empty `numbered`/`todo` inserts a new sibling of the same type above (or standard list insertion), keeping focus on the original row at offset `0`.
  - **Enter on non-empty `h1` / `h2` / `h3`**:
    - Pressing `Enter` at the end of a heading creates a regular `list` bullet (not another heading) so writing body items below a heading flows naturally.
    - Splitting in the middle of a heading keeps the left half as the heading and creates the right half as `list` (or preserves text cleanly).
  - **Enter on non-empty `paragraph`**:
    - Creates the next sibling as a `paragraph` (maintaining paragraph writing flow).
  - **Enter on an EMPTY typed node (`numbered`, `todo`, `h1`, `h2`, `h3`, `paragraph`)**:
    - Instead of creating another empty typed item, resets the current node's `layoutMode` to `'list'` and keeps caret at offset `0` on the same row (one undo step).
  - **Backspace at offset `0` on an EMPTY typed node**:
    - First converts `layoutMode` to `'list'` (matching existing code-block behavior at `src/main.tsx:3828-3838`) before a subsequent Backspace deletes/merges the row.
  - All transitions route focus/caret through Focus/Selection Manager and respect `isComposing || keyCode === 229`.
- **Current Local Behavior**:
  - `src/main.tsx:3846-3914` (`Enter`) and `backend/app.py:567-596,831-862` (`splitPlacement`): always create the new node with `layout_mode = 'list'`, never inherit `numbered`/`todo`/`paragraph`, and never reset an empty typed node to `'list'`.
  - `src/main.tsx:3828-3838`: empty-node `Backspace` reset to `'list'` is only implemented inside the `if (node.layoutMode === 'code')` branch; `src/main.tsx:4028-4056` deletes/merges any other empty node immediately.
- **Verification Checklist**:
  - **Given** a `numbered` item `"Research competition"` (`1.`), **When** pressing `Enter` at end, **Then** a new `numbered` sibling (`2.`) is created and focused at offset `0`.
  - **Given** that new empty `numbered` item (`2.`), **When** pressing `Enter` again (or `Backspace`), **Then** it converts to a regular bullet (`list`) with caret at offset `0`, and `Cmd/Ctrl+Z` restores it to `numbered`.
  - **Given** a `todo` item `"Task 1"`, **When** pressing `Enter` at end, **Then** a new unchecked `todo` sibling is created and focused; pressing `Enter` on that empty `todo` reverts it to a bullet.
  - **Given** an `h1` item `"Section"`, **When** pressing `Enter` at end, **Then** a new regular `list` bullet is created and focused (NOT an `h1`).
  - **Automated assertions**:
    - Backend pytest: `splitPlacement` with `layoutMode: 'numbered'` / `'todo'` / `'paragraph'` creates child node with that `layoutMode` and `completedAt: null`; undo removes it cleanly.
    - E2E Playwright: Verify Enter continuation, empty-Enter reset, empty-Backspace reset, caret offset, and Undo for `numbered`, `todo`, `h1`, and `paragraph`.

---

### GAP-03-10: Live Markdown Prefix Auto-Conversion (`# `, `## `, `### `, `1. `, `[] `, `[ ] `)
- **Priority**: `P1`
- **Topic & Source**: Markdown (`https://community.workflowy.com/t/markdown/1660` "Write in markdown"), Headings (`1666`), Todos (`1665`), Numbered lists (`1664`)
- **Expected Workflowy Behavior**:
  - When typing a space immediately after a recognized leading Markdown prefix in a non-code node (and not during IME composition):
    - `# ` at start → converts to `h1`, strips `# `, preserves trailing text (if any) and sets caret to `0`.
    - `## ` at start → converts to `h2`, strips `## `.
    - `### ` at start → converts to `h3`, strips `### `.
    - `1. ` at start → converts to `numbered`, strips `1. `.
    - `[] ` or `[ ] ` at start → converts to `todo`, strips prefix.
    - `[x] ` or `[X] ` at start → converts to completed `todo` (`layoutMode: 'todo'` + `toggleCompleted`), strips prefix.
  - **Non-interference**: Typing `#work` (no space after `#`) MUST remain a regular `#work` tag and MUST NOT convert to H1.
  - **Code blocks**: Inside `layoutMode === 'code'`, none of these prefixes auto-convert.
  - **Undoability**: Auto-conversion commits as an undoable operation (pressing `Cmd/Ctrl+Z` reverts the type and restores the text cleanly).
- **Current Local Behavior**:
  - `src/main.tsx:3036-3063` (`handleTextInput`): ONLY detects `value === '```'` for code blocks; no Markdown prefix detection exists for headings, numbered lists, or todos.
- **Verification Checklist**:
  - **Given** an empty bullet, **When** typing `"# Title"`, **Then** upon the space after `#` the node becomes `data-node-type="h1"` and final text is `"Title"`.
  - **Given** an empty bullet, **When** typing `"## Sub"` or `"### Minor"`, **Then** nodes become `h2` (`"Sub"`) and `h3` (`"Minor"`).
  - **Given** an empty bullet, **When** typing `"1. First step"`, **Then** node becomes `numbered` (`1.`) with plain text `"First step"`.
  - **Given** an empty bullet, **When** typing `"[] Buy milk"` or `"[ ] Call mom"`, **Then** nodes become `todo` with plain text `"Buy milk"` / `"Call mom"`.
  - **Given** an empty bullet, **When** typing `"#urgent"`, **Then** node stays a regular bullet (`list`) with a `#urgent` tag mark.
  - **Given** a bullet with active IME composition (`composing: true`), **When** composing `"# "`, **Then** no conversion fires until composition ends.
  - **Automated assertions**:
    - E2E Playwright: Type each prefix character-by-character, verify `data-node-type`, `node-content` text, `#tag` non-interference, code-block non-interference, and `Cmd/Ctrl+Z` undo.

---

### GAP-03-11: Hide/Show Completed Items Keyboard Shortcut (`Cmd+O` / `Ctrl+O`)
- **Priority**: `P1`
- **Topic & Source**: Todos (`1665` "Hide completed todos"), Keyboard shortcuts (`https://community.workflowy.com/t/keyboard-shortcuts/1686` "Panels and visibility": `Ctrl+O` / `Command+O`)
- **Expected Workflowy Behavior**:
  - Pressing `Cmd+O` (macOS) or `Ctrl+O` (Windows/Linux) prevents the browser's default Open File dialog and toggles `showCompleted` (mirroring a click on `[data-testid="completed-visibility-toggle"]`).
  - Persists the toggled state in `localStorage` (`loomtree.showCompleted`), updates `aria-pressed` and `data-state` on the toolbar checkmark button, and keeps editor focus intact.
  - Ignored while `event.isComposing || event.keyCode === 229` or when a modal/dialog is open if appropriate.
  - Documented in `ShortcutsDrawer` (`src/ProductivityModals.tsx`).
- **Current Local Behavior**:
  - Toolbar button exists at `src/SearchControls.tsx:455-465` (`completed-visibility-toggle`), backed by `showCompleted` state (`src/main.tsx:648,4623-4627`), but `src/main.tsx`'s global `keydown` handler (`1420-1525`) has **no binding** for `Cmd+O` / `Ctrl+O`.
- **Verification Checklist**:
  - **Given** one completed todo and one open todo with `showCompleted === true`, **When** pressing `Cmd+O` (or `Ctrl+O`), **Then** the completed todo disappears, `[data-testid="completed-visibility-toggle"]` has `data-state="hidden"` and `aria-pressed="false"`, and pressing `Cmd+O` again reveals it.
  - **Automated assertions**:
    - E2E Playwright: Assert `Meta+o` / `Control+o` toggles `[data-testid="completed-visibility-toggle"]`, hides/shows completed rows, and persists across `page.reload()`.

---

### GAP-03-12: OPML Round-Trip Persistence & Markdown Paste/Export for Core Node Types
- **Priority**: `P1`
- **Topic & Source**: Change node types (`1662`), Markdown (`1660` "Paste markdown" & "Export markdown"), OPML interchange (`backend/interchange.py`)
- **Expected Workflowy Behavior**:
  - **OPML export & import**:
    - Native OPML export emits `_loomtree_layout_mode` for every non-`list` mode (`numbered`, `todo`, `h1`, `h2`, `h3`, `paragraph`, `board`, `code`).
    - OPML import accepts all core modes in `_loomtree_layout_mode` AND maps foreign Workflowy OPML attributes (`layoutMode`, `_layout`, `layout`): `todo` → `'todo'`, `numbered` / `ol` → `'numbered'`, `h1` → `'h1'`, `h2` → `'h2'`, `h3` → `'h3'`, `p` / `paragraph` → `'paragraph'`, `bullets` / `list` → `'list'`.
    - Invalid `_loomtree_layout_mode` values still return HTTP `422`.
  - **Markdown paste** (`1660`): Pasting multi-line Markdown containing `# `, `## `, `### `, `1. `, `- [ ] `, `- [x] ` creates nodes with the corresponding `layoutMode` (and `completedAt` for `- [x] `) instead of flattening them into plain bullets.
  - **Markdown export** (`1660`): Exporting to Markdown serializes `h1`/`h2`/`h3` (`#`/`##`/`###`), `todo` (`- [ ]` / `- [x]`), `numbered` (`1.`, `2.`, ...), `paragraph` (plain text blocks), and bullets (`- `) accurately.
- **Current Local Behavior**:
  - `backend/interchange.py:66`: `LAYOUT_MODES = {"list", "board", "code"}` — importing any other `_loomtree_layout_mode` raises HTTP `422`, and foreign OPML attributes at `backend/interchange.py:323-336` coerce anything other than `board`/`code` to `"list"`.
  - `src/editor/PlainTextEditor.tsx:24-45` (`parsePastedLines`): only strips `[-*•] ` and returns `{ text, indent }` with no `layoutMode` or `completed` detection.
  - `src/Interchange.tsx:7-9` & `backend/interchange.py`: only support `opml` and `plain` (no Markdown export format).
- **Verification Checklist**:
  - **Given** a workspace containing `list`, `numbered`, `todo` (open & completed), `h1`, `h2`, `h3`, `paragraph`, `board`, and `code` nodes, **When** exporting to OPML and importing into a clean workspace, **Then** every node's `layoutMode` and `completedAt` round-trips identically.
  - **Given** a foreign Workflowy OPML file with `layoutMode="todo"`, `layoutMode="h1"`, `layoutMode="p"`, `layoutMode="numbered"`, **When** imported via `POST /api/import/opml`, **Then** each node receives its matching `layoutMode`.
  - **Given** a multi-line Markdown clipboard payload with `# Heading`, `- [ ] Task`, `- [x] Done`, `1. Step`, **When** pasted into a bullet, **Then** created rows receive `h1`, open `todo`, completed `todo`, and `numbered` types respectively.
  - **Automated assertions**:
    - Backend pytest (`tests/backend/test_interchange.py`): Test native OPML round-trip, foreign Workflowy OPML attribute mapping, and 422 rejection of unknown `_loomtree_layout_mode`.
    - Unit test (`tests/editor.test.mjs`): Test `parsePastedLines` extracting `layoutMode` / `completed` from Markdown headings, todos, and numbered lists.

---

### GAP-03-13: Bullet List Double-Click Expand Triangle to Recursively Expand/Collapse Subtree
- **Priority**: `P2`
- **Topic & Source**: Bullet list (`https://community.workflowy.com/t/bullet-list/1663` "Expand and collapse a list": *"Double-click the triangle to expand or collapse everything nested beneath that bullet"*)
- **Expected Workflowy Behavior**:
  - Single-clicking `[data-testid="node-toggle"]` toggles `collapsed` on only that placement (existing behavior).
  - Double-clicking `[data-testid="node-toggle"]` expands the placement and **all descendant placements that have children** (if the placement or any descendant with children is collapsed), or collapses the placement and all collapsible descendants (if everything beneath it is already expanded), committed as a single undoable `batch` of `setCollapsed` commands.
- **Current Local Behavior**:
  - `src/editor/NodeRow.tsx:524-534`: `button[data-testid="node-toggle"]` only binds `onClick={() => onToggleCollapse(placement.id)}`; no `onDoubleClick` handler exists anywhere in `NodeRow.tsx` or `src/main.tsx`.
- **Verification Checklist**:
  - **Given** a 3-level tree `Parent → Child → Grandchild` where both `Parent` and `Child` are collapsed, **When** double-clicking `Parent`'s `[data-testid="node-toggle"]`, **Then** both `Parent` and `Child` become expanded (`data-collapsed="false"`) and `Grandchild` is visible.
  - **Given** the same fully expanded 3-level tree, **When** double-clicking `Parent`'s `[data-testid="node-toggle"]`, **Then** both `Parent` and `Child` become collapsed (`data-collapsed="true"`), so subsequently single-clicking `Parent` shows `Child` still collapsed (`data-collapsed="true"`).
  - **Given** a double-click recursive toggle, **When** pressing `Cmd/Ctrl+Z`, **Then** all affected collapse states revert in one undo step.
  - **Automated assertions**:
    - E2E Playwright: Double-click `[data-testid="node-toggle"]` on a nested branch, verify recursive expand, recursive collapse, persistence across reload, and single-step undo.

---

## 4. Summary of Gaps by Priority

| Priority | Count | Gap IDs |
|---|---:|---|
| **P0** | 8 | `GAP-03-01` (Data model/backend), `GAP-03-02` (Todo checkbox UI), `GAP-03-03` (Numbered lists auto-numbering), `GAP-03-04` (Headings H1–H3 & Paragraph UI), `GAP-03-05` (Node/Multi-Select/SelectionToolbar menus), `GAP-03-06` (Slash commands + digit regex fix), `GAP-03-07` (`Opt+Cmd+1..4,8,9,0` shortcuts), `GAP-03-08` (Search operators + `is:todo` bug fix) |
| **P1** | 4 | `GAP-03-09` (Type-aware Enter/Backspace transitions), `GAP-03-10` (Live Markdown prefixes), `GAP-03-11` (`Cmd/Ctrl+O` hide completed shortcut), `GAP-03-12` (OPML + Markdown interchange) |
| **P2** | 1 | `GAP-03-13` (Double-click triangle recursive expand/collapse) |
| **Total** | **13** | |
