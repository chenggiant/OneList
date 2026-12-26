# Gap Specification 04: Node Types & Layouts — Blocks, Boards & Tables

**Scope:** Official Workflowy documentation + embedded media walkthroughs for **Code blocks**, **Quote blocks**, **Dividers**, **Boards**, and **Tables**, audited against the current OneList / LoomTree codebase (`src/`, `backend/`, `tests/`).

---

## Topic Coverage & Video Index Table

| Topic | Doc URL | Embedded Video (URL + Title + Transcript Status) | Local Status |
|---|---|---|---|
| **Code blocks** | https://community.workflowy.com/t/code-blocks/1667 | **No embedded YouTube video.** Contains 1 embedded animated GIF: `https://community.workflowy.com/uploads/default/original/2X/f/f982598c78c1d6deba5f165798b0e6f43729d40b.gif` (`code-block.gif`, 854×400, 5.3s — inspected frame-by-frame). Cross-referenced overview video on `Change node types` (`/t/1662`): `https://youtu.be/8svn7dhr3Vc` ("Help - Change Node Types", 2:24 — chapters & full English captions extracted). | **Partial** |
| **Quote blocks** | https://community.workflowy.com/t/quote-blocks/1668 | **No embedded YouTube video.** Contains 1 embedded animated GIF: `https://community.workflowy.com/uploads/default/original/1X/2c269831aef34b8103021b489ecaf8676e9eff93.gif` (`block-quote.gif`, 854×400, 4.4s — inspected frame-by-frame). | **Missing** |
| **Dividers** | https://community.workflowy.com/t/dividers/1669 | **No embedded video** (no YouTube video, MP4, or GIF on page). | **Missing** |
| **Boards** | https://community.workflowy.com/t/boards/1670 | **No embedded YouTube video.** Contains 5 embedded animated GIFs — all inspected frame-by-frame: `boards-create-board.gif` (`o9b5M6VS0RZB1DuDwuf0lInHYyT`, 11.9s), `boards-add-card.gif` (`pRhsKeZeX6rXNAqZW912SH0Yu9u`, 7.3s), `boards-add-column.gif` (`eddxpQlPHlzN2ueKCQUffAZVJKc`, 9.3s), `boards-move-card.gif` (`g6lWE9sW2QHRtJOFcjT3FY2ZreU`, 8.3s), `boards-move-column.gif` (`1cwmwOBalJfePG1M1FqOCdCRKqc`, 6.9s). Cross-referenced overview video: `https://youtu.be/8svn7dhr3Vc` (chapter `Boards` 01:19–01:43 — transcript extracted). | **Partial** |
| **Tables** | https://community.workflowy.com/t/tables/1647 | **No embedded YouTube video.** Contains 1 embedded Discourse MP4 video: `https://community.workflowy.com/uploads/default/original/1X/0d636c11118ba375393aa3db2bd6a953dbadf118.mp4` (`tables.mp4`, 1280×720, 15.6s, visual walkthrough with background music — no spoken narration; inspected frame-by-frame at 0.5 FPS). | **Missing** |

---

## Per-Topic Deep Spec & Comparison

### 1. Code blocks (`/t/code-blocks/1667`)

#### Official Workflowy Behavior (Doc + `code-block.gif`)
- **Purpose**: Preserve spaces, indentation, and line breaks in code, terminal output, formulas, or preformatted text.
- **Creation triggers**:
  - Start on an empty bullet and type three backticks (` ``` `) -> immediately converts the bullet into a monospace, bordered code block (`code-block.gif` 00:00–00:02) with the backticks cleared.
  - Slash command `/code block`.
  - Node menu: **Turn into -> Code block** (under `Bullets`).
  - Keyboard shortcut: `⌥⌘6` (macOS) / `Alt+Ctrl+6` (Windows/Linux) (from official Workflowy shortcuts).
- **Editing & Exit**:
  - Pasting or typing multi-line indented text preserves exact indentation and newlines (`code-block.gif` 00:03–00:04).
  - `Enter` inserts a literal newline inside the code block.
  - Pressing `Enter` **three times** at the end leaves the code block (strips trailing blank lines and creates a new normal bullet below).
  - `Tab` / `Shift+Tab` indents/outdents code lines instead of indenting/outdenting the outline node.
  - `Backspace` on an empty code block converts it back to a normal bullet.
- **Multi-bullet conversion**:
  - Selecting multiple bullets and converting to a code block combines their contents separated by `\n`.
  - Reverting a multi-line code block back into bullets splits those lines back into separate sibling bullets.
- **Search**: `is:code-block` finds code blocks and matches text inside them (`is:code-block <term>`).

#### Current Local Implementation (`Partial` — High Parity)
- **Model & Backend**:
  - `LayoutMode = 'list' | 'board' | 'code'` in [src/domain.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/src/domain.ts#L12), validated in [backend/app.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/app.py#L543-L554) and [backend/app.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/app.py#L797-L810), persisted in `nodes.layout_mode` ([backend/migration.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/migration.py#L31)), OPML round-trip in [backend/interchange.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/interchange.py#L67) & [backend/interchange.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/interchange.py#L368-L370).
- **Creation & UI**:
  - Typing ` ``` ` on an empty bullet converts via batch `editText` + `setLayoutMode: 'code'` ([src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L3037-L3063)).
  - Shortcut `⌥⌘6` / `Alt+Ctrl+6` calls `toggleCodeBlockRow(row)` ([src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L3689-L3693)).
  - Slash command `/code block` ([src/ProductivityModals.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/ProductivityModals.tsx#L680-L686), [src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L2180-L2201)).
  - Node menu `Turn into -> Code` + hover `Copy` button ([src/editor/NodeRow.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/NodeRow.tsx#L582-L593), [src/editor/NodeRow.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/NodeRow.tsx#L761-L770)), monospace styling in [src/editor/editor.css](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/editor.css#L381-L445).
- **Editing, Exit & Multi-select**:
  - `Enter` inserts `\n`, triple `Enter` at end strips `\n\n` and runs `splitPlacement` ([src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L3737-L3789)), `Tab`/`Shift+Tab` indent/outdent by 2 spaces ([src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L3790-L3829)), `Backspace` on empty reverts to `list` ([src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L3830-L3839)), verbatim multi-line paste ([src/editor/PlainTextEditor.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/PlainTextEditor.tsx#L332-L347)).
  - Multi-select button `multi-select-code-block` invokes `batchConvertToCodeBlock` ([src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L2889-L2936), [src/ProductivityModals.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/ProductivityModals.tsx#L909-L911)), and `toggleCodeBlockRow` splits lines back into sibling bullets ([src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L2847-L2887)).
  - `is:code-block` (plus `is:codeblock`, `is:code`) works in [src/search.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/src/search.ts#L218), [backend/search.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/search.py#L252-L253), and [src/SearchControls.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/SearchControls.tsx#L25) & [src/SearchControls.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/SearchControls.tsx#L53).
  - Covered by E2E spec [tests/e2e/code-blocks.spec.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/tests/e2e/code-blocks.spec.ts).
- **Remaining Gaps** -> `GAP-04-01`, `GAP-04-02`:
  - Pressing `⌥⌘6` / `Alt+Ctrl+6` with multiple bullets selected does NOT combine them (`selectedIdsRef.current.size > 0` block in [src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L3547-L3574) omits `Digit6`, falling through to toggle only the single focused row).
  - Slash command revert in [src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L2180-L2201) toggles `layoutMode` to `'list'` without splitting multi-line text into bullets (unlike `toggleCodeBlockRow`).
  - Inline search highlighting is disabled inside code blocks (`!isCodeBlock` in [src/editor/NodeRow.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/NodeRow.tsx#L375)), showing only a duplicate `SearchPreview` below the box.
  - Plain-text export flattens code-block `\n` into spaces ([backend/interchange.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/interchange.py#L766)), and pasting fenced Markdown (` ```...``` `) splits lines into regular bullets instead of creating a code block ([src/editor/PlainTextEditor.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/PlainTextEditor.tsx#L349-L357)).

---

### 2. Quote blocks (`/t/quote-blocks/1668`)

#### Official Workflowy Behavior (Doc + `block-quote.gif` + `/t/markdown/1660`)
- **Purpose**: Visually set quotations and referenced passages apart from surrounding outline content with a vertical left accent bar and indented block styling (bullet dot hidden unless hovered, as seen in `block-quote.gif` 00:03).
- **Creation triggers**:
  - Markdown trigger: start on an empty bullet, type `>` followed by a space (`> `) -> converts bullet to a Quote block and clears `> `.
  - Slash command: `/quote` (works on both empty and non-empty bullets; `block-quote.gif` 00:01–00:03 demonstrates typing `/quo` at the end of an existing sentence and pressing Enter).
  - Node menu: **Turn into -> Quote**.
  - Keyboard shortcut: `⌥⌘7` (macOS) / `Alt+Ctrl+7` (Windows/Linux).
  - Pasting Markdown lines prefixed with `> ` converts them into Quote blocks (`/t/markdown/1660`).
- **Editing & Exit**:
  - Unlike code blocks, quote blocks support inline rich formatting (bold, italic, underline, links, tags, dates) as well as multi-line paragraphs.
  - Pressing `Enter` once inserts a newline inside the quote block.
  - Pressing `Enter` **twice** at the end exits the quote block (strips the trailing blank line and creates a new normal sibling bullet below).
  - `Backspace` on an empty quote block reverts it to a normal bullet.
- **Multi-bullet conversion**:
  - Converting several selected bullets into one quote block combines their content with line breaks (`\n`).
  - Changing a multi-line quote block back into bullets separates those lines back into individual sibling bullets.
- **Search**: `is:quote` (and `-is:quote`) filters all quote blocks in the workspace.

#### Current Local Implementation (`Missing`)
- Not implemented anywhere in frontend or backend:
  - `LayoutMode` in [src/domain.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/src/domain.ts#L12), [backend/app.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/app.py#L544), [backend/app.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/app.py#L798), [backend/interchange.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/interchange.py#L67), and [backend/migration.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/migration.py#L424) rejects `'quote'`.
  - No `> ` trigger in [src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L3036-L3063), no `/quote` in [src/ProductivityModals.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/ProductivityModals.tsx#L652-L720), no Quote button in [src/editor/NodeRow.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/NodeRow.tsx#L738-L770) or `MultiSelectMenu` ([src/ProductivityModals.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/ProductivityModals.tsx#L872-L922)), no `⌥⌘7` handler, no `is:quote` in [src/search.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/src/search.ts#L210-L220) or [backend/search.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/search.py#L242-L254).
- **Gap** -> `GAP-04-03`.

---

### 3. Dividers (`/t/dividers/1669`)

#### Official Workflowy Behavior (Doc)
- **Purpose**: Create horizontal visual boundaries between sections in long lists, boards, dashboards, or docs when headings alone do not provide enough separation.
- **Creation triggers**:
  - Start on an empty bullet and type `---` (three hyphens) -> immediately converts to a Divider node and clears `---`.
  - Slash command: `/divider`.
  - Node menu: **Turn into -> Divider**.
- **Optional Title & Rendering**:
  - Renders a horizontal dividing line across the row (bullet dot hidden except on hover/gutter controls).
  - Supports typing an optional title inside the divider node to add section context (displays the text integrated with / beside the horizontal rule).
  - Works in standard lists as well as inside board columns/cards.
  - Pressing `Enter` creates a new normal sibling bullet below; `Backspace` on an empty divider reverts to a normal bullet (or deletes if already empty on second backspace); standard drag/indent/outdent/undo/redo apply.
- **Search**: `is:divider` (and `-is:divider`) finds dividers across the account.

#### Current Local Implementation (`Missing`)
- Not implemented anywhere in frontend or backend:
  - Typing `---` remains literal `"---"` text ([src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L3036-L3063)).
  - `'divider'` is not a valid `LayoutMode` in [src/domain.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/src/domain.ts#L12) or [backend/app.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/app.py#L544).
  - No `/divider` command in [src/ProductivityModals.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/ProductivityModals.tsx#L652-L720), no Divider menu option in [src/editor/NodeRow.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/NodeRow.tsx#L738-L770), and no `is:divider` operator in [src/search.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/src/search.ts#L210-L220), [backend/search.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/search.py#L242-L254), or [src/SearchControls.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/SearchControls.tsx#L18-L55).
- **Gap** -> `GAP-04-04`.

---

### 4. Boards (`/t/boards/1670`)

#### Official Workflowy Behavior (Doc + 5 Board GIFs + `Change node types` Video 01:19–01:43)
- **Hierarchy mapping (Fractal Boards)**:
  - Any node can be turned into a Board via node menu (`Bullets -> Board`, `boards-create-board.gif` 00:00–00:06), top menu bar layout toggle (`boards-add-card.gif` top-right icon), or `/board` slash menu.
  - 1st-level children = **columns**; 2nd-level children = **cards** inside each column; 3rd+ levels = nested bullets (or nested inline fractal boards!) inside cards.
  - Turning a board back into Bullets preserves the exact outline tree.
- **Adding cards (`boards-add-card.gif`)**:
  - Click `+` at the bottom of a column to append a new card and immediately focus it for typing, or press `Enter` while editing a card to create another card.
- **Adding columns (`boards-add-column.gif`)**:
  - Click the `+` tile on the right-hand side of the board -> appends a new column showing a muted `"Untitled"` placeholder and focuses it immediately for typing.
- **Moving cards (`boards-move-card.gif`)**:
  - Hovering a card reveals a **bullet point on the right side** (next to `•••`). Clicking the bullet zooms into the card; clicking and dragging the bullet moves the card across columns or reorders within a column, showing a crisp horizontal insertion line (or column drop target line for empty columns).
- **Moving columns (`boards-move-column.gif`)**:
  - Hovering a column title also reveals a **bullet point on the right side** (next to `•••`). Clicking and dragging that bullet left or right displays a **vertical insertion line** between columns; dropping reorders the column (along with all its cards).
- **Resizing columns ("Resize columns" section)**:
  - Hovering the vertical dividing line between two columns switches the cursor to a resize handle (`col-resize`); clicking and dragging left/right resizes the column to the left and persists the width.

#### Current Local Implementation (`Partial`)
- **What works today** (verified in [src/Board.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/Board.tsx), [src/board.css](file:///Users/cc/Documents/project/workflowy-clone-pi/src/board.css), [src/drag.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/drag.tsx), [tests/e2e/m5-board.spec.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/tests/e2e/m5-board.spec.ts)):
  - Full-page zoomed board (`isBoardRoot`) AND inline/nested fractal boards inside lists and inside board cards ([src/Board.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/Board.tsx#L76-L89), [src/Board.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/Board.tsx#L149-L160)).
  - Toggle via node menu (`row-menu-layout`), header List/Board button ([src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L4642-L4652)), and `/board` slash command ([src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L2169-L2179)).
  - Column & card collapse/expand (`node-toggle`), card notes/tags/dates/attachments/sub-bullets, `+` Add card (`data-testid="add-card"`), `+` Add column (`data-testid="add-column"`), backend auto-focus on `createPlacement` ([backend/app.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/app.py#L946-L949)), and `is:board` search operator ([src/search.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/src/search.ts#L217), [backend/search.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/search.py#L251)).
  - Card drag-and-drop across columns and between cards via `drag-handle` (`⋮⋮`) ([src/Board.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/Board.tsx#L142-L143), [src/drag.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/drag.tsx#L120-L133)).
- **Verified Gaps** -> `GAP-04-05`, `GAP-04-06`, `GAP-04-07`, `GAP-04-08`:
  - **Column drag-and-drop reordering is completely missing**: `BoardColumn` passes no `handleKind` ([src/Board.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/Board.tsx#L238-L241)), and [src/drag.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/drag.tsx#L6) only supports `DragKind = 'row' | 'card'` with no horizontal column drop resolution or vertical drop line.
  - **Column resizing is completely missing**: `.board-column` width is hardcoded to `310px` in [src/board.css](file:///Users/cc/Documents/project/workflowy-clone-pi/src/board.css#L49-L53) with no resize divider handle or persisted column width.
  - **Right-side hover bullet point is hidden on cards and columns**: `.board-column-row > .line > .dot, .board-card-row > .line > .dot { display: none; }` ([src/board.css](file:///Users/cc/Documents/project/workflowy-clone-pi/src/board.css#L72-L75)) prevents one-click bullet zoom and bullet-drag on cards/columns (and [src/editor/NodeRow.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/NodeRow.tsx#L544-L547) disables `onBulletPointerDown` when `isBoardItem` is true).
  - **Horizontal auto-scroll during drag is missing**: [src/drag.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/drag.tsx#L223-L233) only scrolls `scrollTop`, not `scrollLeft` on `.board`.
  - **Minor UX gaps**: Empty board column headers have no `"Untitled"` placeholder (`boards-add-column.gif` 00:02), and Home root cannot be toggled to Board layout because header toggle requires `rootNode` ([src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L4642)).

---

### 5. Tables (`/t/tables/1647`)

#### Official Workflowy Behavior (Doc + `tables.mp4` 00:00–00:15)
- **Hierarchy mapping (Outline-backed Grid)**:
  - Any node can be converted to a **Table** via node menu (`Bullets -> Table`), menu bar layout selector, or `/table` slash command.
  - Direct children (level 1 under table node) = **rows**; their children (level 2) = **cells** (mapped positionally by column index).
  - **Header row**: A first child row titled `'Header'` becomes the pinned column header row; its children render as bold column header cells with subtle header shading (`tables.mp4` 00:00–00:14).
  - Renders both **inline** under a bullet in a list (`tables.mp4` 00:00, "Camping trip > • Table") and **zoomed** as a full-page table (`tables.mp4` 00:02).
  - Every cell is a real Workflowy node supporting notes, dates, files, mirrors, tags, formatting, To-do checkboxes (`tables.mp4` 00:06–00:08), and nested bullets.
- **Adding rows & columns**:
  - **Add row**: Click `+` below the table OR press `Enter` while editing a cell -> appends a new row with cell placements for each column and focuses the first cell.
  - **Add column**: Click `+` on the right side of the header row (`tables.mp4` 00:04) -> appends a header cell and matching empty cell node to every existing row, focusing the new header cell.
- **Editing cells & navigation**:
  - Click any cell to edit inline. `Tab` moves to next cell, `Shift+Tab` moves to previous cell, arrow keys move between adjacent cells.
  - **Nested children indicator**: Cells with nested children (level 3+) are not editable inline in the table; they display a **distinct border on the left side of the cell**, and clicking the cell's hover bullet (`•`) zooms into that cell to edit its nested outline.
  - **Multi-cell selection & batch actions** (`tables.mp4` 00:04–00:08): Drag-selecting across cells (e.g., down a column) highlights them and allows opening the context/node menu to convert all selected cells at once (e.g., Bullets `⌥⌘8`, To-do `⌥⌘9`, Bold `⌘B`).
- **Moving rows & columns**:
  - **Move rows** (`tables.mp4` 00:10–00:14): Hovering a data row reveals a left-side row drag handle; drag up/down to reorder data rows while the Header row stays pinned at the top.
  - **Move columns**: Hovering a header cell reveals its bullet point; drag left/right until a vertical line appears to reorder the header cell AND every matching column cell across all rows atomically.
- **Resizing columns**:
  - On desktop, hover the dividing border between two header cells and drag the resize handle to adjust column width; persists across reload.
- **Duplicate or delete columns**:
  - Open the bullet menu (`•••`) on any cell in a column -> **Duplicate column** clones the column (header + every row's cell at that index).
  - Open the header cell menu (`•••`) -> **Delete column** removes the header cell and every row's cell at that column index.
  - **Confirmation guard**: If any cell in the deleted column contains nested nodes, Workflowy prompts for confirmation before deleting.

#### Current Local Implementation (`Missing`)
- Not implemented anywhere in frontend or backend:
  - `LayoutMode` in [src/domain.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/src/domain.ts#L12), [backend/app.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/app.py#L544), [backend/app.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/app.py#L798), and [backend/interchange.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/interchange.py#L67) only supports `'list' | 'board' | 'code'`.
  - No Table component, no `/table` slash command, no header/cell grid rendering, no row/column operations, and no `is:table` search operator.
- **Gaps** -> `GAP-04-09`, `GAP-04-10`, `GAP-04-11`, `GAP-04-12`, `GAP-04-13`, `GAP-04-14`.

---

## Actionable Gap Registry

### GAP-04-01
- **Priority**: `P1`
- **Topic & Source**: Code blocks — https://community.workflowy.com/t/code-blocks/1667 ("Create a code block", "Convert several bullets")
- **Expected Workflowy Behavior**:
  1. When multiple bullets are selected (via `Alt+Click`, `Shift+Click`, `Shift+Arrow`, or cross-row pointer drag), pressing `⌥⌘6` (macOS) / `Alt+Ctrl+6` (Windows/Linux) combines the selected top-level bullets into a single code block with `\n`-joined lines (matching clicking **Code block** in `MultiSelectMenu`), undoable in a single `Cmd/Ctrl+Z`.
  2. Reverting a multi-line code block to a bullet via ANY trigger — node menu **Bullet** / **Code**, keyboard shortcut `⌥⌘6`, or slash command — consistently splits the `\n`-delimited lines back into separate sibling bullets (preserving undo/redo as one atomic batch).
  3. Edge case: When a code block has expanded children and the user presses `Enter` three times at the end of the code block, leaving the code block creates a sibling bullet immediately after the code block (not a nested child inside it) unless children are intentionally entered, OR preserves consistent sibling exit behavior matching Workflowy.
- **Current Local Behavior**:
  - In [src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L3547-L3574), the `if (selectedIdsRef.current.size > 0)` keyboard handler handles `Escape`, `Cmd+Enter`, `Tab`/`Shift+Tab`, and `Cmd+Shift+Backspace`, but omits `⌥⌘6` / `Alt+Ctrl+6`; pressing `⌥⌘6` falls through to [src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L3689-L3693) and only toggles the single focused row instead of calling `batchConvertToCodeBlock()`.
  - In [src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L2180-L2201), `executeSlashCommand('codeBlock')` sets `layoutMode: 'list'` without splitting `\n` lines back into sibling bullets (unlike `toggleCodeBlockRow` at [src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L2847-L2887)).
- **Verification Checklist**:
  - **Given** three sibling bullets `"a"`, `"b"`, `"c"` are multi-selected (`data-selected="true"`), **When** the user presses `Alt+Meta+6` (or `Alt+Control+6`), **Then** they merge into one row with `data-node-type="code-block"` and `node-content` text `"a\nb\nc"`, focus restored at end of `"a\nb\nc"`, and `Cmd/Ctrl+Z` restores all three original bullets.
  - **Given** a multi-line code block `"x\ny"` is converted back to a bullet via node menu, `⌥⌘6`, or slash command, **When** conversion completes, **Then** two sibling rows `"x"` and `"y"` exist without `data-node-type="code-block"`, and `Cmd/Ctrl+Z` restores the single multi-line code block.
  - **Automated E2E**: Extend [tests/e2e/code-blocks.spec.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/tests/e2e/code-blocks.spec.ts) to test multi-select `Alt+Meta+6` -> assert single `code-block` row with `\n` -> `Meta+z` -> assert 3 bullets restored.

---

### GAP-04-02
- **Priority**: `P2`
- **Topic & Source**: Code blocks — https://community.workflowy.com/t/code-blocks/1667 ("Search operator", `code-block.gif`) & https://community.workflowy.com/t/markdown/1660 ("Paste markdown")
- **Expected Workflowy Behavior**:
  1. Searching `is:code-block <term>` highlights matching `<term>` occurrences cleanly inside the code block itself (without duplicating the entire multi-line code text in a second unformatted block below it).
  2. Pasting a fenced Markdown code block (```` ```\nline1\n  line2\n``` ````) into an empty bullet creates a `code` block preserving indentation and newlines rather than splitting lines into separate bullets.
  3. Exporting a workspace containing multi-line code blocks to plain text / Markdown preserves line breaks (e.g., fenced ` ``` ` or indented continuation) instead of collapsing code newlines into spaces.
- **Current Local Behavior**:
  - [src/editor/NodeRow.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/NodeRow.tsx#L375) disables `RichPreview` for code blocks (`const hasPreview = !isCodeBlock && ...`), so [src/editor/NodeRow.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/NodeRow.tsx#L629) renders a separate `SearchPreview` below the code box with no highlight inside the code box itself.
  - [src/editor/PlainTextEditor.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/PlainTextEditor.tsx#L349-L357) parses any multi-line clipboard paste into `PastedLine[]` via `parsePastedLines`, turning pasted fenced Markdown code blocks into separate bullet rows.
  - [backend/interchange.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/interchange.py#L766) replaces `\n` with `" "` in `export_plain`, flattening multi-line code blocks.
- **Verification Checklist**:
  - **Given** a code block containing `"function greet() {\n  return 42\n}"`, **When** the user searches `is:code-block greet`, **Then** `"greet"` is highlighted inline inside the code block row (`mark.wf-inline-match` or code highlight overlay) without duplicating the entire code snippet below.
  - **Given** an empty bullet is focused, **When** the user pastes ```` ```\nconst x = 1\n  const y = 2\n``` ````, **Then** the row becomes `data-node-type="code-block"` with text `"const x = 1\n  const y = 2"` (single node, exact indentation preserved).
  - **Automated Unit/E2E**: Add paste test in [tests/e2e/code-blocks.spec.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/tests/e2e/code-blocks.spec.ts) and unit test in `tests/backend/test_interchange.py` asserting OPML + plain/markdown export fidelity for multi-line code blocks.

---

### GAP-04-03
- **Priority**: `P0`
- **Topic & Source**: Quote blocks — https://community.workflowy.com/t/quote-blocks/1668 ("Create a quote block", "Convert several bullets", `block-quote.gif`) & https://community.workflowy.com/t/markdown/1660
- **Expected Workflowy Behavior**:
  1. **Node type**: Support `layoutMode: 'quote'` across frontend (`src/domain.ts`), backend SQLite (`nodes.layout_mode`), `setLayoutMode` command, delta history undo/redo, and OPML import/export (`_loomtree_layout_mode="quote"` and foreign `layout="quote"` / `quote-block`).
  2. **Creation triggers**:
     - Start on an empty bullet and type `> ` (`>` followed by space) -> immediately converts to Quote block (`data-node-type="quote"`), strips `> `, and places caret at offset 0. (Ignored during IME composition `event.isComposing || keyCode === 229`.)
     - Slash command `/quote` (works on empty or non-empty bullets; strips `/quote` token and preserves remaining text & rich marks, matching `block-quote.gif` 00:01–00:03).
     - Node menu: **Turn into -> Quote** (`data-testid="row-menu-quote"`).
     - Keyboard shortcut: `⌥⌘7` (macOS) / `Alt+Ctrl+7` (Windows/Linux), also listed in `ShortcutsDrawer`.
     - Pasting Markdown lines beginning with `> ` creates Quote block(s).
  3. **Visual presentation**: Indented container with a distinct vertical left border bar (e.g., 3px solid accent/border), subtle quote typography, bullet dot hidden unless hovered/gutter-focused, while preserving `div[data-testid="node-content"][contenteditable="true"][role="textbox"]` and full `RichPreview` support (bold, italic, underline, links, tags, dates, inline code).
  4. **Editing & Double-Enter Exit**:
     - `Enter` once inserts `\n` inside the quote block (multi-line quote).
     - Pressing `Enter` **twice** at the end of the quote block (i.e., `currentText.endsWith('\n')` with collapsed caret at `currentText.length`) strips the trailing `\n` and splits/creates a new normal (`list`) sibling bullet immediately below, focusing it at offset 0.
     - `Backspace` on an empty quote block reverts `layoutMode` to `'list'` keeping focus at offset 0.
     - `ArrowUp` / `ArrowDown` navigate across lines inside a multi-line quote before crossing to adjacent rows.
  5. **Multi-bullet combine & revert split**:
     - Selecting multiple bullets and converting to Quote (via `MultiSelectMenu` button or `⌥⌘7`) combines their text with `\n` (preserving inline rich-text marks with shifted offsets!) into one quote block in a single undoable batch.
     - Converting a multi-line quote block back to Bullets splits lines back into separate sibling bullets (preserving marks per line).
  6. **Search operator**: `is:quote` and `-is:quote` supported in both client search (`src/search.ts`), backend search (`backend/search.py`), operator autocomplete, and Search Filter popover (`SearchControls.tsx`).
- **Current Local Behavior**:
  - Completely absent: `LayoutMode` in [src/domain.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/src/domain.ts#L12) is `'list' | 'board' | 'code'`; [backend/app.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/app.py#L544) & [backend/app.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/app.py#L798) return HTTP 400 `"Invalid layout mode"` for `'quote'`; [backend/interchange.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/interchange.py#L67) omits `'quote'`; no triggers, UI, or `is:quote` operator exist.
- **Verification Checklist**:
  - **Given** an empty bullet is focused, **When** the user types `> To be or not to be`, **Then** the row has `data-node-type="quote"`, `node-content` text is `"To be or not to be"`, and a vertical left border is rendered.
  - **Given** the caret is at the end of `"Line 1"` inside a quote block, **When** the user presses `Enter`, types `"Line 2"`, then presses `Enter` twice and types `"After"`, **Then** the quote block text is `"Line 1\nLine 2"` and the next visible sibling row is a normal bullet (`data-node-type` absent) with text `"After"`.
  - **Given** a non-empty bullet `"Debugging is hard"`, **When** the user types ` /quote` and presses `Enter`, **Then** the row becomes `data-node-type="quote"` with text `"Debugging is hard"` (matching `block-quote.gif`).
  - **Given** 3 bullets are multi-selected and converted to Quote, **When** converted and then reverted to Bullet via node menu, **Then** 3 bullets are combined with `\n` and then separated back into 3 sibling rows; reload and `Cmd/Ctrl+Z` preserve state cleanly.
  - **Given** a workspace with a quote block and normal bullets, **When** searching `is:quote` (and `is:quote Debugging`), **Then** only matching quote block(s) appear in both frontend filter and `/api/search` backend endpoint.
  - **Automated E2E & Backend tests**: Add `tests/e2e/quote-blocks.spec.ts` covering `> `, `/quote`, `⌥⌘7`, double-Enter exit, rich text inside quotes, multi-bullet combine/split, reload persistence, undo/redo, and `is:quote`; add backend tests in `tests/backend/test_search.py` and `tests/backend/test_interchange.py`.

---

### GAP-04-04
- **Priority**: `P1`
- **Topic & Source**: Dividers — https://community.workflowy.com/t/dividers/1669 ("Create a divider")
- **Expected Workflowy Behavior**:
  1. **Node type**: Support `layoutMode: 'divider'` across frontend (`src/domain.ts`), backend SQLite (`nodes.layout_mode`), `setLayoutMode` command, undo/redo history, and OPML import/export (`_loomtree_layout_mode="divider"`).
  2. **Creation triggers**:
     - Start on an empty bullet and type `---` (three hyphens) -> immediately converts to a Divider (`data-node-type="divider"`), strips `---`, and keeps caret at offset 0 so the user can optionally type a title (or press `Enter` to move below). Ignored while IME composing.
     - Slash command `/divider` (strips `/divider`; preserves any remaining text as the divider's optional title).
     - Node menu: **Turn into -> Divider** (`data-testid="row-menu-divider"`).
  3. **Visual presentation & Optional Title**:
     - Renders a full-width horizontal rule (`border-top` / hairline rule) spanning the row body; bullet dot hidden unless hovered so the line looks clean in both lists and inside board columns/cards.
     - When the divider has optional text (e.g., `"Phase 2"`), displays the label cleanly inline with the horizontal rule (text editable inside the standard `div[data-testid="node-content"][contenteditable="true"][role="textbox"]` with rich preview support).
  4. **Keyboard & Structural Behavior**:
     - `Enter` on a divider creates a new normal (`list`) sibling bullet immediately below and focuses it at offset 0.
     - `Backspace` on an empty divider reverts it to a normal bullet (`list`); subsequent `Backspace` deletes/merges as normal.
     - Supports drag-and-drop move, indent/outdent (`Tab`/`Shift+Tab`), delete, and undo/redo.
  5. **Search operator**: `is:divider` and `-is:divider` supported in `src/search.ts`, `backend/search.py`, operator suggestions, and `SearchControls.tsx` Item type filters.
- **Current Local Behavior**:
  - Completely absent: typing `---` in [src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L3036-L3063) leaves literal `"---"`; `'divider'` is rejected by [backend/app.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/app.py#L544) and [backend/interchange.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/interchange.py#L67); no `/divider`, node menu option, CSS rule, or `is:divider` search filter exists.
- **Verification Checklist**:
  - **Given** an empty bullet is focused, **When** the user types `---`, **Then** the row gets `data-node-type="divider"`, `node-content` is empty `""`, and a visible horizontal divider line is rendered.
  - **Given** a focused divider, **When** the user types `"Section B"` and presses `Enter`, **Then** the divider displays `"Section B"` alongside the divider line and focus moves to a newly created normal bullet below.
  - **Given** a bullet in a list or inside a board column, **When** the user runs `/divider` or picks **Divider** from the node menu, **Then** it converts to `data-node-type="divider"`, persists across page reload, and reverts cleanly on `Cmd/Ctrl+Z`.
  - **Given** a workspace containing dividers and regular bullets, **When** searching `is:divider`, **Then** only divider rows (and their ancestor paths) are returned in both client search and `/api/search`.
  - **Automated E2E & Backend tests**: Add `tests/e2e/dividers.spec.ts` and backend unit tests for `setLayoutMode: 'divider'`, `is:divider` search, and OPML round-trip.

---

### GAP-04-05
- **Priority**: `P0`
- **Topic & Source**: Boards — https://community.workflowy.com/t/boards/1670 ("Move columns", `boards-move-column.gif` 00:00–00:06)
- **Expected Workflowy Behavior**:
  1. In Board view (both full-page board and inline fractal board), columns can be dragged horizontally to reorder them left or right.
  2. Dragging a column header shows a **vertical insertion line** (`data-drop="before"` on left edge / `data-drop="after"` on right edge of target column) indicating the exact new column position (`boards-move-column.gif` 00:02–00:04).
  3. Dropping issues `movePlacement` to reorder the column placement (and its underlying `child_edge` rank) under the board parent, moving all of its nested cards along with it, preserving caret/focus, persisting across reload, and supporting single-step `Cmd/Ctrl+Z` undo.
  4. Dragging a column onto itself or into its own descendant is rejected cleanly (`hasInvalidParent` guard). Pressing `Escape` cancels the drag without mutating state.
- **Current Local Behavior**:
  - [src/Board.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/Board.tsx#L238-L241) renders `BoardColumn`'s header row with `{ className: 'board-column-row', indent: 0, boardRole: 'column' }` and omits `handleKind`, so columns have NO drag handle at all.
  - [src/drag.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/drag.tsx#L6) defines `export type DragKind = 'row' | 'card'` (no `'column'`), and `findDropTarget` ([src/drag.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/drag.tsx#L106-L134)) only returns `position: 'end'` for `[data-drag-kind="column"]` (for dropping cards into columns) with no left/right `before`/`after` column midpoint detection.
  - [src/board.css](file:///Users/cc/Documents/project/workflowy-clone-pi/src/board.css#L574-L592) renders `[data-drop='before']` / `[data-drop='after']` as horizontal top/bottom bars, not vertical left/right bars for columns.
- **Verification Checklist**:
  - **Given** a Board with 3 columns (`Todo`, `Doing`, `Done`) where `Todo` contains card `"Task 1"`, **When** the user drags the `Todo` column's drag control past the right half of `Done` and releases, **Then** a vertical drop indicator appears on the right edge of `Done` during hover, and after drop the column order is `Doing`, `Done`, `Todo` with `"Task 1"` still inside `Todo`.
  - **Given** the columns were reordered, **When** the page reloads, **Then** the new column order (`Doing`, `Done`, `Todo`) persists; **When** the user presses `Cmd/Ctrl+Z`, **Then** the original order (`Todo`, `Doing`, `Done`) is restored.
  - **Given** the board is switched back to List view, **Then** the list order matches the reordered columns (`Doing`, `Done`, `Todo`).
  - **Automated E2E**: Extend [tests/e2e/m5-board.spec.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/tests/e2e/m5-board.spec.ts) to drag a column left/right, assert `[data-board-role="column"][data-drop="before"|"after"]`, verify column DOM order + card retention + reload persistence + undo/redo.

---

### GAP-04-06
- **Priority**: `P1`
- **Topic & Source**: Boards — https://community.workflowy.com/t/boards/1670 ("Resize columns")
- **Expected Workflowy Behavior**:
  1. Moving the pointer over the vertical dividing line between two columns reveals a resize handle with `cursor: col-resize`.
  2. Clicking and dragging the dividing line left or right resizes the column to the left of the line (clamped to a sensible min/max width, e.g., `180px`–`800px`), reflowing cards smoothly inside the resized column.
  3. Custom column widths persist across page reloads (stored per column node/placement, e.g. `column_width` / `layout_meta` JSON in SQLite `nodes` or `placements`, and included in OPML export/import and undo/redo).
  4. Double-clicking a column resize handle resets the column to default width (`310px`).
- **Current Local Behavior**:
  - [src/board.css](file:///Users/cc/Documents/project/workflowy-clone-pi/src/board.css#L49-L53) hardcodes `.board-column { flex: 0 0 310px; width: 310px; min-width: 310px; }`.
  - [src/Board.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/Board.tsx#L228-L280) renders no column resize handle, and neither [src/domain.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/src/domain.ts) nor [backend/migration.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/migration.py) stores column widths.
- **Verification Checklist**:
  - **Given** a Board with columns `Todo` and `Doing` (default width `310px`), **When** the user hovers the right divider handle of `Todo` (`data-testid="column-resize-handle"`), **Then** cursor is `col-resize`.
  - **When** the user drags that resize handle `+120px` to the right and releases, **Then** `Todo` column bounding width becomes `~430px` (`±4px`), `Doing` remains `310px`, and the width persists after `page.reload()`.
  - **When** the user presses `Cmd/Ctrl+Z`, **Then** `Todo` width reverts to `310px`.
  - **Automated E2E**: Add column-resize test in [tests/e2e/m5-board.spec.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/tests/e2e/m5-board.spec.ts) verifying boundingBox width before drag, after drag, after reload, and after undo.

---

### GAP-04-07
- **Priority**: `P1`
- **Topic & Source**: Boards — https://community.workflowy.com/t/boards/1670 ("Move cards", "Move columns", `boards-move-card.gif` 00:00–00:04, `boards-move-column.gif` 00:00–00:04)
- **Expected Workflowy Behavior**:
  1. Hovering a board card or board column title reveals a **right-side bullet point** (`data-testid="node-bullet"`) alongside the `•••` menu button (`boards-move-card.gif` 00:00, `boards-move-column.gif` 00:00).
  2. Clicking that bullet zooms directly into the card or column (just like list bullets, without needing to open the `•••` menu -> `Zoom in`).
  3. Clicking and dragging that bullet moves the card (cross-column / intra-column with horizontal drop line) or column (left/right with vertical drop line) after a small drag threshold (`6px`), keeping existing `drag-handle` accessibility compatibility if retained.
  4. When dragging a card or column near the left/right edges of a horizontally scrollable `.board` container, the board smoothly auto-scrolls horizontally (`scrollLeft`) so cards/columns can be dropped onto off-screen columns.
- **Current Local Behavior**:
  - [src/board.css](file:///Users/cc/Documents/project/workflowy-clone-pi/src/board.css#L72-L75) sets `.board-column-row > .line > .dot, .board-card-row > .line > .dot { display: none; }`, completely hiding the bullet on board cards and columns.
  - [src/editor/NodeRow.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/NodeRow.tsx#L544-L547) explicitly blocks bullet pointer drag when `isBoardItem` is true (`if (!isBoardItem && ...)`).
  - [src/drag.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/drag.tsx#L223-L233) only checks `moveEvent.clientY` for vertical `scrollTop` auto-scroll; there is no horizontal `scrollLeft` auto-scroll for `.board`.
- **Verification Checklist**:
  - **Given** a Board with column `Todo` and card `Card A`, **When** the user hovers `Card A` (or `Todo`), **Then** `node-bullet` is visible on the right side of the card/column header.
  - **When** the user clicks `Card A`'s `node-bullet`, **Then** the view zooms into `Card A` (`data-root-placement-id` updates to `Card A`'s placement ID).
  - **When** the user pointer-drags `Card A`'s `node-bullet` to column `Doing` and releases, **Then** `Card A` moves to `Doing` without triggering a zoom click.
  - **Given** a wide Board with 6+ columns causing horizontal overflow, **When** dragging a card near the right viewport edge of `.board`, **Then** `.board.scrollLeft` increases so rightmost columns become reachable drop targets.
  - **Automated E2E**: Extend [tests/e2e/m5-board.spec.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/tests/e2e/m5-board.spec.ts) to test card/column bullet click-to-zoom, bullet drag-to-move, and wide-board horizontal auto-scroll.

---

### GAP-04-08
- **Priority**: `P2`
- **Topic & Source**: Boards — https://community.workflowy.com/t/boards/1670 ("Add columns", `boards-add-column.gif` 00:02–00:06, "Create a board")
- **Expected Workflowy Behavior**:
  1. Clicking `+` (`add-column`) creates a new empty column that displays a subtle `"Untitled"` placeholder while empty (`boards-add-column.gif` 00:02, 00:06) and disappears as soon as the user types (kept out of `textContent` via CSS `::before` / `data-placeholder` so the DOM contract for `node-content` plain text stays clean!).
  2. Home root (`root-placement`) can also be toggled between List and Board layouts (matching Workflowy's layout toggle in the top menu bar even at Home).
- **Current Local Behavior**:
  - Empty column headers render blank space with no `"Untitled"` placeholder in [src/board.css](file:///Users/cc/Documents/project/workflowy-clone-pi/src/board.css#L86-L91).
  - [src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L4642-L4652) gates the top-bar Board/List layout button on `{rootNode && (...)}`, hiding it on Home because `rootNode` is `null` when zoomed to `workspace.rootPlacementId` ([src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L777-L779)).
- **Verification Checklist**:
  - **Given** a Board, **When** the user clicks `data-testid="add-column"`, **Then** a new empty column is focused with `node-content` text `""` and a visual CSS placeholder `"Untitled"` (`data-placeholder="Untitled"`) that vanishes once `"Thursday"` is typed.
  - **Given** the user is at Home, **When** toggling the top-bar layout switcher to Board, **Then** top-level Home items render as Kanban columns (persisting across reload).
  - **Automated E2E**: Add placeholder & Home-board toggle assertions to [tests/e2e/m5-board.spec.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/tests/e2e/m5-board.spec.ts).

---

### GAP-04-09
- **Priority**: `P0`
- **Topic & Source**: Tables — https://community.workflowy.com/t/tables/1647 ("When to use", "Create a table", `tables.mp4` 00:00–00:03)
- **Expected Workflowy Behavior**:
  1. **Data Model & Persistence**: Support `layoutMode: 'table'` in `src/domain.ts`, `backend/app.py` (`setLayoutMode`), `backend/migration.py`, `backend/interchange.py` (OPML round-trip `_loomtree_layout_mode="table"`), and delta undo/redo.
  2. **Outline-to-Table Projection**:
     - Children of a `table` node (depth +1) map to **table rows**; their children (depth +2) map to **table cells** by positional index (column count = `max(row.children.length)` across rows, with at least 1 column when non-empty).
     - **Header row convention**: If the first child row's text equals `'Header'` (case-insensitive or exact `'Header'`), it renders as the pinned **Header row** (`thead` / `[data-table-role="header-row"]`) with bold header cells and subtle tinted background (`tables.mp4` 00:00–00:02); its own `"Header"` label is structural and not shown as a data row. Subsequent children render as data rows.
     - If a data row has fewer cell children than the table's column count, trailing placeholder cell slots render cleanly and materialize a real child placement on click/type.
  3. **Creation & Switching**:
     - Node menu: **Turn into -> Table** (`data-testid="row-menu-table"`).
     - Top menu bar layout selector (when zoomed into a node): List / Board / Table.
     - Slash command: `/table` (`data-testid="slash-table"`).
     - Switching back to `list` or `board` leaves all row and cell nodes untouched in the outline hierarchy.
  4. **Inline & Zoomed Rendering**:
     - Renders both **inline** under a bullet in a list (`tables.mp4` 00:00, `.inline-table`) AND as a **full-page zoomed layout** (`tables.mp4` 00:02) when zoomed into the table node. Collapsing the table bullet in list view hides the inline table.
     - Every cell exposes the M1 DOM contract (`data-testid="node-row"`, `data-placement-id`, `data-node-id`, `data-depth`, `data-collapsed`, and `div[data-testid="node-content"][contenteditable="true"][role="textbox"]`) so notes, dates, tags, links, files, mirrors, completion/To-do, and search highlights work seamlessly inside every cell.
  5. **Search operator**: `is:table` (and `-is:table`) in `src/search.ts`, `backend/search.py`, and `SearchControls.tsx` Item type filters.
- **Current Local Behavior**:
  - Completely absent across frontend and backend (`LayoutMode` only allows `'list' | 'board' | 'code'` in [src/domain.ts](file:///Users/cc/Documents/project/workflowy-clone-pi/src/domain.ts#L12) and [backend/app.py](file:///Users/cc/Documents/project/workflowy-clone-pi/backend/app.py#L544)).
- **Verification Checklist**:
  - **Given** a node `"Camping"` with children: `Header -> [Category, Item, Quantity]`, `Row 1 -> [Shelter, Tent, 1]`, `Row 2 -> [Shelter, Sleeping bag, 1 per person]`, **When** the user converts `"Camping"` to Table via node menu (or `/table`), **Then** an inline table `[data-testid="table"]` renders with header cells `Category | Item | Quantity` and 2 data rows beneath it.
  - **When** the user zooms into `"Camping"`, **Then** the table renders as the primary page layout; **When** switched back to Bullets (`list`), **Then** the exact 3 row bullets (`Header`, `Row 1`, `Row 2`) and their 9 cell children appear intact.
  - **When** searching `is:table`, **Then** `"Camping"` is returned in both client search and `/api/search`; reloading preserves `layoutMode: 'table'`; `Cmd/Ctrl+Z` reverts to `list`.
  - **Automated E2E & Backend tests**: Create `tests/e2e/tables.spec.ts` and backend tests in `tests/backend/test_routes.py`, `tests/backend/test_search.py`, and `tests/backend/test_interchange.py`.

---

### GAP-04-10
- **Priority**: `P0`
- **Topic & Source**: Tables — https://community.workflowy.com/t/tables/1647 ("Add rows", "Add columns", "Edit cells", `tables.mp4` 00:00–00:04)
- **Expected Workflowy Behavior**:
  1. **Add rows**:
     - Clicking the `+` button below the table (`data-testid="table-add-row"`) creates a new row placement under the table node pre-populated with empty cell placements matching the current column count (in one atomic `batch` command so undo removes the whole row), and focuses the first cell of the new row via Focus/Selection Manager.
     - Pressing `Enter` while editing a cell in a table creates a new row directly below the current row (populated with empty cells for each column) and focuses the first cell of the new row (or matching column cell).
  2. **Add columns**:
     - Clicking the `+` button at the right end of the header row (`data-testid="table-add-column"`, visible in `tables.mp4` 00:04) appends a new header cell to the `Header` row (creating a `Header` row first if none exists) AND appends a new empty cell child to every existing data row in one atomic `batch` command, focusing the new header cell at offset 0.
  3. **Cell editing & Keyboard Navigation**:
     - Clicking any cell focuses its `node-content` textbox for inline editing (respecting IME composition guards).
     - `Tab` moves focus to the next cell to the right (wrapping to the first cell of the next row at end of row); `Shift+Tab` moves to the previous cell to the left (wrapping to last cell of previous row).
     - `ArrowUp` / `ArrowDown` move to the same column in the row above/below when the caret is on the top/bottom visual edge; `ArrowLeft` at offset 0 / `ArrowRight` at text end move to the adjacent cell left/right.
  4. **Nested nodes indicator**:
     - If a cell node has children (nested bullets beneath the cell), those children are NOT expanded inline inside the table grid; instead, the cell displays a **left accent border** (`data-has-nested="true"`), and hovering the cell reveals its bullet (`node-bullet`) + `•••` menu (`tables.mp4` 00:00, 00:04) so the user can click the bullet to zoom in and edit the nested outline.
- **Current Local Behavior**:
  - Completely absent (no Table component or table keyboard/row/column handlers exist).
- **Verification Checklist**:
  - **Given** a 3-column × 2-row table, **When** the user clicks `data-testid="table-add-row"`, **Then** a 3rd data row appears with 3 empty cell placements, caret is focused inside cell `[2, 0]`, and `Cmd/Ctrl+Z` removes the entire row atomically.
  - **Given** the caret is in cell `[0, 1]`, **When** the user presses `Tab`, **Then** focus moves to `[0, 2]`; **When** pressing `Shift+Tab`, **Then** focus returns to `[0, 1]`; **When** pressing `ArrowDown`, **Then** focus moves to `[1, 1]`.
  - **Given** a 3-column × 2-row table, **When** the user clicks `data-testid="table-add-column"`, **Then** the header row and both data rows each gain a 4th cell placement, focus lands in the new header cell, and `Cmd/Ctrl+Z` removes the added column across all rows atomically.
  - **Given** cell `[0, 0]` has a child bullet `"Sub-item"`, **When** viewing the table, **Then** `"Sub-item"` is not rendered inline in the grid, cell `[0, 0]` has `data-has-nested="true"` with a visible left border, and clicking cell `[0, 0]`'s `node-bullet` zooms in showing `"Sub-item"`.
  - **Automated E2E**: Add tests in `tests/e2e/tables.spec.ts` covering `+` add row, `Enter` add row, `+` add column, `Tab`/`Shift+Tab`/arrow cell nav, nested-node left-border indicator + zoom, reload persistence, and undo/redo.

---

### GAP-04-11
- **Priority**: `P1`
- **Topic & Source**: Tables — https://community.workflowy.com/t/tables/1647 ("Move rows", "Move columns", `tables.mp4` 00:10–00:14)
- **Expected Workflowy Behavior**:
  1. **Move rows (`tables.mp4` 00:10–00:14)**:
     - Hovering a data row reveals a drag handle (`data-testid="table-row-handle"`) on the left side of the table.
     - Dragging the row handle up or down highlights the dragged row, shows a horizontal insertion line between data rows, and drops the row into the new rank under the table parent via `movePlacement`.
     - The `Header` row remains pinned at the top and cannot be dragged below data rows or displaced by a data row dropped above it.
  2. **Move columns**:
     - Hovering a header cell reveals its bullet point (`node-bullet`); dragging it left or right displays a vertical insertion line between columns.
     - Dropping executes an atomic `batch` of `movePlacement` commands reordering the header cell AND the corresponding cell at that column index in EVERY data row to the target column position, preserving focus, persisting across reload, and undoing in a single `Cmd/Ctrl+Z`.
- **Current Local Behavior**:
  - Completely absent (no table row or column drag handlers in [src/drag.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/drag.tsx)).
- **Verification Checklist**:
  - **Given** a table with `Header` and data rows `["Sleeping bag", "Sleeping pad", "Tent"]`, **When** the user drags `"Tent"`'s left row handle to the top of the data rows (above `"Sleeping bag"`), **Then** the order becomes `Header`, then `["Tent", "Sleeping bag", "Sleeping pad"]`, persists on reload, and reverts on `Cmd/Ctrl+Z` (matching `tables.mp4` 00:10–00:14).
  - **Given** a table with columns `[Category, Item, Quantity]`, **When** the user drags the `Quantity` header bullet left of `Item` and drops, **Then** BOTH the header cells AND every data row's cells reorder to `[Category, Quantity, Item]`, persist on reload, and revert atomically on `Cmd/Ctrl+Z`.
  - **Automated E2E**: Add row-drag and column-drag tests to `tests/e2e/tables.spec.ts`.

---

### GAP-04-12
- **Priority**: `P1`
- **Topic & Source**: Tables — https://community.workflowy.com/t/tables/1647 ("Resize columns")
- **Expected Workflowy Behavior**:
  1. On desktop, hovering the vertical border between two header cells displays a resize handle (`cursor: col-resize`, `data-testid="table-col-resize-handle"`).
  2. Clicking and dragging left or right resizes the column to the left (and every cell beneath it in that column stays aligned to the new width, clamped to a sensible min/max e.g. `80px`–`800px`).
  3. Column widths persist across page reloads (reusing the same column-width persistence field as `GAP-04-06`, stored on the header cell node/placement or table metadata, and surviving OPML export/import and undo/redo).
- **Current Local Behavior**:
  - Completely absent (no table layout or column width persistence exists).
- **Verification Checklist**:
  - **Given** a 3-column table, **When** the user drags the resize handle between header column 0 and column 1 `+100px` right, **Then** header cell 0 and every data cell in column 0 grow by `~100px` (`±4px`), remain vertically aligned, persist after `page.reload()`, and revert on `Cmd/Ctrl+Z`.
  - **Automated E2E**: Add column-resize test in `tests/e2e/tables.spec.ts`.

---

### GAP-04-13
- **Priority**: `P1`
- **Topic & Source**: Tables — https://community.workflowy.com/t/tables/1647 ("Duplicate or delete columns")
- **Expected Workflowy Behavior**:
  1. **Duplicate column**: Opening the bullet menu (`•••`) for ANY cell (header or data cell) in column `k` includes **Duplicate column** (`data-testid="row-menu-duplicate-column"`). Clicking it clones column `k` — creating a new header cell and matching data cells (copying text, marks, notes, and node type) immediately to the right at column `k + 1` in one atomic undoable `batch`.
  2. **Delete column**: Opening the bullet menu (`•••`) on a **header cell** for column `k` includes **Delete column** (`data-testid="row-menu-delete-column"`). Clicking it removes the header cell and the column-`k` cell from every data row in one atomic undoable `batch`.
  3. **Nested-node confirmation guard**: If ANY cell in column `k` contains nested child nodes (children beneath the cell), clicking **Delete column** opens a confirmation dialog (`role="alertdialog"`, `data-testid="confirm-delete-column-dialog"`) warning that cells contain nested nodes; canceling makes no changes, and confirming deletes the column atomically (still undoable via `Cmd/Ctrl+Z`).
- **Current Local Behavior**:
  - Completely absent (no table column duplicate/delete actions or confirmation dialog exist in [src/editor/NodeRow.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/editor/NodeRow.tsx) or [src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx)).
- **Verification Checklist**:
  - **Given** a 3-column table `[Category, Item, Quantity]`, **When** the user opens `•••` on a data cell in the `Item` column and clicks **Duplicate column**, **Then** a 4th column is inserted immediately after `Item` with copied header and cell values across every row, and `Cmd/Ctrl+Z` removes it atomically.
  - **Given** a column with no nested children, **When** opening `•••` on its header cell and clicking **Delete column**, **Then** the column is deleted across header and all rows immediately without a confirm dialog, and `Cmd/Ctrl+Z` restores it.
  - **Given** a column where row 1's cell contains a nested child bullet `"Notes"`, **When** clicking **Delete column** from that column's header menu, **Then** `confirm-delete-column-dialog` appears; clicking Cancel preserves the column; clicking Confirm deletes it across all rows.
  - **Automated E2E**: Add duplicate/delete + nested-confirm tests in `tests/e2e/tables.spec.ts`.

---

### GAP-04-14
- **Priority**: `P2`
- **Topic & Source**: Tables — https://community.workflowy.com/t/tables/1647 (`tables.mp4` 00:04–00:08)
- **Expected Workflowy Behavior**:
  1. Clicking and dragging across multiple cells in a table (e.g., vertically down a single column like `"Packed?"` in `tables.mp4` 00:04–00:06, or across a rectangular range of cells) selects those cell placements (`data-selected="true"` with blue cell highlight).
  2. Opening the cell `•••` menu or multi-select action menu while multiple table cells are selected applies batch operations to all selected cells at once — e.g., converting all cells in the column to Bullets (`⌥⌘8`), To-do checkboxes (`⌥⌘9`, as shown in `tables.mp4` 00:06–00:08), Quote/Code, Bold (`⌘B`), Complete (`⌘↵`), or clearing/deleting content — in a single undoable `batch`.
  3. Clicking outside or pressing `Escape` clears cell selection cleanly.
- **Current Local Behavior**:
  - Cross-row pointer drag selection in [src/main.tsx](file:///Users/cc/Documents/project/workflowy-clone-pi/src/main.tsx#L1220-L1285) selects a flat slice of `displayRows` between `aIdx` and `bIdx` (linear tree order), which cannot select a vertical column or 2D rectangular range of cells in a table grid.
- **Verification Checklist**:
  - **Given** a 4-column × 4-row table, **When** the user pointer-drags from cell `[0, 3]` down to cell `[3, 3]` (column `"Packed?"`), **Then** ONLY the 4 cells in column 3 have `data-selected="true"` (cells in columns 0–2 are NOT selected).
  - **When** the user applies a batch formatting/type action (e.g., Complete or Bold or To-do once Todos exist) to the 4 selected cells, **Then** all 4 cells update atomically and `Cmd/Ctrl+Z` reverts all 4 together.
  - **Automated E2E**: Add vertical column multi-cell selection + batch action test in `tests/e2e/tables.spec.ts`.

---

## Summary by Priority

| Priority | Count | Gap IDs |
|---|---|---|
| **P0** | 4 | `GAP-04-03` (Quote blocks), `GAP-04-05` (Board column drag-reorder), `GAP-04-09` (Tables core layout & outline mapping), `GAP-04-10` (Table cell edit, nav, add row/col, nested indicator) |
| **P1** | 7 | `GAP-04-01` (Code block multi-select shortcut & slash revert), `GAP-04-04` (Dividers), `GAP-04-06` (Board column resize), `GAP-04-07` (Board right-side bullet zoom/drag + horizontal auto-scroll), `GAP-04-11` (Table row & column drag-reorder), `GAP-04-12` (Table column resize), `GAP-04-13` (Table duplicate/delete column + nested confirm) |
| **P2** | 3 | `GAP-04-02` (Code block search highlight, plain export, fenced MD paste), `GAP-04-08` (Board column placeholder + Home board toggle), `GAP-04-14` (Table multi-cell rectangular/column selection & batch ops) |
| **Total** | **14** | `GAP-04-01` .. `GAP-04-14` |
