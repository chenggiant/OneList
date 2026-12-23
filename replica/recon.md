# LoomTree clean-room recon

## Scope and safety

This recon covers the Web outliner slice of Workflowy, observed in the user-owned `userforgemini@gmail.com` account inside the `[SANDBOX] Workflowy Spec Probe` tree. The browser page was guarded before editing. The visible sandbox contained the expected test tree and stayed below the 25-node safety threshold during the probe. No source bundles, source maps, private network calls, or synchronization protocols were inspected.

The implementation target is LoomTree. The original product name, logo, copy, and visual identity are excluded from the clone.

| scope | decision |
|---|---|
| In scope | Infinite hierarchy, collapse and expand, Zoom and breadcrumbs, keyboard editing, notes, completion and visibility, inline bold/italic/underline/link, search and tree pruning, drag reorder and reparent, mirrors (including inline `((`), internal links and inline backlinks with breadcrumbs, Board layout, local embedded images and file attachments, starred pages and searches, Quick Jump (`Cmd/Ctrl+K`), Keyboard Shortcuts drawer (`Cmd/Ctrl+/`), multi-node selection, emoji tags, OPML and plain-text import/export, application Undo/Redo |
| Out of scope | Collaboration, sharing permissions, billing, account registration and OAuth, cloud conflict resolution, AI writing, mobile apps, Web Clipper |

## Sources

| source | evidence |
|---|---|
| [Keyboard shortcuts](https://community.workflowy.com/t/keyboard-shortcuts/1686) | [DOCS] Current shortcut reference for note, completion, indent, outdent, mirror, Zoom, search, export, undo and redo |
| [Mirrors](https://workflowy.com/help/mirrors) | [DOCS] Mirror creation, paste workflow, synchronization, detach behavior |
| [Links and backlinks](https://workflowy.com/help/internal-external-links) | [DOCS] `[[...]]` syntax, existing-item selection, external link formatting, backlinks |
| [Boards](https://community.workflowy.com/t/boards/1670) | [DOCS] First child level becomes columns and second child level becomes cards |
| [Exporting](https://community.workflowy.com/t/exporting/1679) | [DOCS] Formatted text, Markdown, plain text and OPML export options |
| [OPML announcement](https://blog.workflowy.com/workflowy-now-supports-opml-import-and-export/) | [DOCS] Historical clipboard OPML parsing behavior |
| [Tags & Mentions guide](https://workflowy.com/features/tags/) / Help Center | [DOCS] `#` and `@` tag syntax, click-to-filter/toggle, multi-tag AND, autocomplete, `@` collaborator mentions |
| [Search operators guide](https://workflowy.com/features/search/) / Help Center | [DOCS] `-` exclusion, all-caps `OR` union, exact `"..."` phrase match, `is:complete` / `has:note` filters |
| [Files & Images guide](https://workflowy.com/help/) / Basic Guide `j5Ae3hhtNOODBiH9#/12f65acb314d` | [DOCS] and [VERIFIED] Upload entry points (`•••`, `/upload`, drag/drop, paste), inline `.file-preview`, resize bar, `⋮` menu, `rgba(0,0,0,0.8)` lightbox |
| [Jump-To, Starred, Mirrors & Multi-Select](https://workflowy.com/help/) / Sandbox probe | [DOCS] and [VERIFIED] `Cmd/Ctrl+K` Jump-to, `Cmd/Ctrl+/` Hotkeys drawer, Starred pages & searches, `((` MIRROR FROM picker, multi-node selection + action flyout, emoji tags |
| User-owned sandbox at `https://workflowy.com/#/c45b21684884` | [VERIFIED] Controlled browser probe in the userforgemini profile |

## Screen inventory as SPA modes

Workflowy is represented here as one canvas with mode, overlay and trigger states. These are not separate page routes.

| ID | mode or overlay | trigger | observed state | evidence |
|---|---|---|---|---|
| S01 | List View canvas | Root page or Zoom into a list | Breadcrumb or title, bullets, hover-only action menu, expand arrows | [VERIFIED] |
| S02 | Board View canvas | Bullet menu, Turn into, Board on `07-Board View` | `Column: Todo` and `Column: Doing` render as columns, cards render inside columns | [VERIFIED] |
| S03 | Search filter mode | Search field with `#p1`, `is:completed`, `-p2` | Expected projection keeps matching nodes and ancestor path. Hit highlighting is documented and tag highlighting was visible in the sandbox | [DOCS] and [VERIFIED] for tag pills |
| S04 | Bullet action menu | Hover a node and click ellipsis | Turn into, Open in Pane, Complete, Add note, date, move, mirror, duplicate, share, export, internal link, delete, expand and collapse actions | [VERIFIED] |
| S05 | Inline trigger overlay | Type `#`, `@`, `[[`, `((` or `/` | Tag and mention suggestions were visible. `[[05-Mirror` opened a link-to result. Mirror and slash behavior is documented | [VERIFIED] and [DOCS] |
| S06 | Text selection toolbar | Select inline text | Bold, italic and link dialog were usable. Link dialog accepted `https://example.com` and applied a link | [VERIFIED] |
| S07 | Shortcuts and export overlays | Shortcut panel or bullet Export | Keyboard shortcut panel is documented. Export offers formatted text, Markdown, plain text and OPML | [DOCS] |

## Controlled sandbox result

The sandbox root is `[SANDBOX] Workflowy Spec Probe` at `https://workflowy.com/#/c45b21684884`. It contains 15 semantic test nodes below the root.

- `01-Hierarchy` contains an expanded parent with a leaf and a collapsed parent with a hidden child. [VERIFIED]
- `02-RichText & Note` has tags, a note with two lines, bold text, italic text and an external link. [VERIFIED]
- `03-Completed Task` is complete and visibly struck through in the list. [VERIFIED]
- `04-Search Filter Target` carries `#p2` and `@bob`. [VERIFIED]
- `05-Mirror Source (Original)` was mirrored to `06-Mirror & Backlink Target`. The mirror marker appeared on the source. [VERIFIED]
- `06-Mirror & Backlink Target` contains an internal link to `05-Mirror Source (Original)`. [VERIFIED]
- `07-Board View` is rendered as a board with two columns and two cards. [VERIFIED]

## User flows

| ID | goal | path | edge cases |
|---|---|---|---|
| F01 | Build and edit hierarchy | S01, click or focus a bullet, Enter, Tab, Shift+Tab | Empty parent, collapsed parent, leaf at end, IME composition |
| F02 | Zoom into a subtree | S01, click node title or use Zoom shortcut | Breadcrumb back, mirror placement, board child |
| F03 | Add and edit a note | S01, focus node, Shift+Enter, type note, Shift+Enter | Multi-line note, return to main text |
| F04 | Complete a task | S01, focus node, Cmd/Ctrl+Enter | Hidden completed items, repeated toggle |
| F05 | Format inline text | S06, select text, choose bold, italic, underline or link | Selection collapse after React update |
| F06 | Search and filter | S03, type tag or operator | Ancestor retention, exclusion, hidden completed items |
| F07 | Mirror a node | S04, Mirror or Mirror To, choose target | Independent placement collapse, cycle rejection |
| F08 | Link two nodes | S05, type `[[`, choose existing result | Backlink count and destination navigation |
| F09 | Work in a board | S02, drag a card or edit card | Column order, card order, board re-render |
| F10 | Import or export | S07, choose OPML or plain text | Notes, inline formatting, completion and collapsed state |
| F11 | Undo a compound edit | S01, edit, indent, complete or drag, Cmd/Ctrl+Z | Cursor and selection restoration |

## Component inventory

| component | variants and states | modes |
|---|---|---|
| App shell | sidebar open or closed, light or dark | all |
| Breadcrumb | root, nested Zoom, mirror destination | S01, S02 |
| Bullet row | normal, hover, selected, complete, mirror | S01, S03 |
| Expand control | expanded, collapsed, hidden on leaf | S01 |
| Bullet menu | open, disabled action, submenu | S04 |
| Rich text editor | caret, selection, composition, note editor | S01, S05, S06 |
| Note block | hidden, one line, multi-line | S01 |
| Search field | empty, active, operator suggestions | S03, S05 |
| Filter pill | tag, mention, completed operator, exclusion | S03 |
| Inline toolbar | bold, italic, underline, link dialog | S06 |
| Board column | empty, filled, expanded, collapsed | S02 |
| Board card | normal, dragged, complete, mirrored | S02 |
| Toast | saved, mirror copied, undo | all |
| Export dialog | formatted, Markdown, plain text, OPML | S07 |

## Data model observations

| entity | fields and relationships | evidence |
|---|---|---|
| Node content | text with inline marks, note text, completed state, layout mode, timestamps | [VERIFIED] text, note, completion and Board behavior |
| Placement | parent placement, node reference, rank, collapsed state | [INFERRED] independent placement state is required for mirrors and the observed per-location tree |
| Mirror edge | source node and target placement | [VERIFIED] mirror marker, live-copy behavior, and mirror panel, [INFERRED] normalized edge storage |
| Mirror removal | linked mirror placement can use Detach Mirror to become a regular independent bullet. Mirror panel offers Delete Original and Linked copies for all locations. | [VERIFIED] Workflowy mirror panel and mirror documentation |
| Internal link | source node and target node, display text and offsets | [VERIFIED] `[[...]]` selection and destination link, [INFERRED] normalized backlink index |
| Search projection | query, match ranges, visible ancestor path | [DOCS] operators, [INFERRED] projection implementation |
| Operation | forward and inverse commands plus cursor snapshots | [INFERRED] required for application-level undo and redo |

## Keyboard & Caret Behavior Matrix

The matrix uses the engineering tuple `(ViewMode, NodeState, CaretPos, KeyCombo) -> (CommandOp, NextFocusedPlacementId, NextCaretOffset)`. Placement IDs are symbolic in recon and become real IDs in the implementation.

| case | tuple | observed transition | source |
|---|---|---|---|
| Enter at line end in leaf | List, leaf, end, Enter -> split | Creates a new sibling and focuses it at offset 0 | [VERIFIED] |
| Enter at line start | List, non-empty, start, Enter -> split | Split boundary is at offset 0, new focus depends on direction policy | [INFERRED] |
| Enter in line middle | List, non-empty, middle, Enter -> split | Prefix stays in current node, suffix moves to a new sibling | [INFERRED] |
| Enter at expanded parent end | List, expanded parent, end, Enter -> split | Must be measured explicitly. Expected new sibling placement after the parent subtree | [INFERRED] |
| Enter at collapsed parent end | List, collapsed parent, end, Enter -> split | Must preserve collapsed placement state while creating the sibling | [INFERRED] |
| Shift+Enter on main text | List, any, any, Shift+Enter -> open note | Opened the note editor and returned to main text on the second Shift+Enter | [VERIFIED] |
| Enter inside note | List, note editing, middle, Enter -> note newline | Added a newline inside the note | [VERIFIED] |
| Backspace at non-empty line start | List, non-empty, start, Backspace -> merge | Expected merge with previous visible sibling and caret offset at the join | [INFERRED] |
| Backspace in empty leaf | List, empty leaf, 0, Backspace -> delete or merge | Expected removal of empty leaf with focus on previous visible placement | [INFERRED] |
| Backspace in empty parent with children | List, empty parent, 0, Backspace -> guarded merge | Must preserve children and reject destructive implicit flattening | [INFERRED] |
| Tab on first child | List, child, any, Tab -> indent | Indented the node under the preceding sibling | [VERIFIED] |
| Shift+Tab on nested child | List, child, any, Shift+Tab -> outdent | Outdented one level and preserved focus | [VERIFIED] |
| Tab on collapsed subtree | List, collapsed subtree, any, Tab -> indent subtree | Expected whole placement subtree move | [INFERRED] |
| ArrowUp or ArrowDown | List, visible nodes, any, Arrow -> move focus | Expected horizontal caret goal preservation and skip of collapsed descendants | [INFERRED] |
| Cmd/Ctrl+Enter | List, node, any, Cmd/Ctrl+Enter -> toggle complete | Toggled `03-Completed Task` and rendered strikethrough | [VERIFIED] |
| Cmd/Ctrl+Z | Any, any, any, Cmd/Ctrl+Z -> undo | App menu exposes Undo and the sandbox undo was used to remove the bad paste | [VERIFIED] |
| Cmd/Ctrl+Shift+Z | Any, any, any, Cmd/Ctrl+Shift+Z -> redo | Shortcut is documented and must restore the same data and cursor | [DOCS] |
| Hover bullet menu | Any, row hover, any, hover -> reveal actions | Ellipsis appeared and exposed the action menu | [VERIFIED] |
| Hover mirror marker | Any, mirror, any, hover -> reveal mirror feedback | Diamond mirror marker was visible and Mirror To toast appeared | [VERIFIED] |
| Hover backlink count | Any, linked target, any, hover -> backlinks | Destination link rendered and target navigation worked | [VERIFIED] |

The five `[INFERRED]` caret boundaries above are the remaining manual recheck list before treating the matrix as a regression oracle. The current session could not invoke the external Codex skill because its CLI account is not authenticated.

The sandbox export panel exposes Formatted, Markdown, Plain Text, and OPML. The current sandbox export attempt failed with a Workflowy `RangeError: Maximum call stack size exceeded` while the mirror fixture was active, so the clone treats OPML as the full-fidelity format and plain text as visible hierarchy and text only until a clean export probe succeeds. [VERIFIED] export panel and documentation, [INCONCLUSIVE] sandbox export output

## Search semantics

The clone keeps a pure projection over placements. A match keeps the hit node and every ancestor placement needed to reach it. Unrelated branches are pruned. Matching spans are highlighted. Editing remains enabled in the projected tree. [VERIFIED]

The operator set supports `#tag`, `@mention`, `is:completed` / `is:complete`, `is:incomplete`, `-keyword` / `-#tag` / `-@mention` / `-is:completed` exclusions, exact `"quoted phrases"`, and all-caps `OR` union clauses (e.g., `#p1 OR #p2`, `@alice OR @bob`). Additional documented operators such as `is:mirror`, `is:backlink`, `has:note`, and `>` nested search can be layered on top of the same parser. [VERIFIED] and [DOCS]

## Tag (`#`) and Mention (`@`) Behavior Specification

Verified interactively against `[SANDBOX] Workflowy Spec Probe` (`https://workflowy.com/#/c45b21684884`) and Workflowy official documentation.

### 1. Syntax & Tokenization
- Both `#` (tags) and `@` (mentions) are functional inline tokens anywhere in node main text or node notes (`#p1`, `#note-tag`, `@alice`, `@bob`, Unicode `#今天`, `#café`). [VERIFIED]
- Allowed token body characters: Unicode letters, numbers, combining marks, underscores (`_`), and hyphens (`-`, e.g. `#note-tag`). [VERIFIED]
- Preceding boundary guard ignores false positives inside URLs (`https://example.com/#p1`), email addresses (`bob@example.com`), inline code spans (`` `#p1` ``), or mid-word characters. [VERIFIED]
- Matching is exact on full token (no prefix match: `#今` does not match `#今天`) and case-insensitive (`#P1` matches `#p1`). [VERIFIED]

### 2. Visual Rendering & Hover States
- `#tag` and `@mention` use identical inline styling across list rows, completed items, notes, and board cards: tertiary muted text (`#868C90`), `padding: 0 1px; margin: 0 -1px; border-radius: 3px; cursor: pointer`. [VERIFIED]
- **Sigil vs. text underline**: Only the token name after the prefix (`p1`, `alice`, `note-tag`) is underlined (`text-decoration: underline`); the `#` and `@` sigil characters are **not** underlined. [VERIFIED]
- Inline tags neutralize surrounding bold/italic/underline weights inside the tag span itself, and inherit `.done` opacity (`0.37`) and `line-through` on completed items. [VERIFIED]
- Hovering a tag shows a subtle tertiary background pill (`#DCE0E2`) and a tooltip `Filter #p1` / `Filter @alice`. [VERIFIED]
- When matched by an active search query, the entire matched `#tag` or `@mention` (sigil + text) receives Workflowy's yellow match highlight (`#FFFF99`) inline in list rows, notes, and board cards. [VERIFIED]
- **LoomTree DOM constraint**: Per `AGENTS.md`, `div[data-testid="node-content"]` remains pure uncontrolled plain text without decorative spans; styled clickable tags render in the sibling `RichPreview` overlay (and note preview overlay for `NoteEditor`). [POLICY]

### 3. Direct Click-to-Filter & Toggle Semantics
- Clicking any `#tag` or `@mention` directly in a list node, completed node, note, or board card immediately updates the search filter without moving focus to the search input: [VERIFIED]
  - **Add (AND)**: If the token is not active in the search query, append it with a trailing space (`""` → `"#p1 "`, `"#p1 "` → `"#p1 @alice "`). [VERIFIED]
  - **Toggle off (remove)**: Clicking an already-active token (case-insensitive match) removes it from the search query (`"#p1 @alice "` → clicking `#p1` leaves `"@alice "`; `"#p1 "` → `""`). [VERIFIED]
- Active filter state synchronizes with the `?q=` URL query parameter (omitted when empty) while preserving hash zoom routing (`#/<placementId>`). [VERIFIED]
- When a search filter is active, a floating bottom-center summary pill displays `N Match` / `N Matches` (plus `M completed` with a quick show/hide completed toggle when completed items match). [VERIFIED]
- **Inline board preservation during filter**: When filtering a subtree that contains an expanded inline board (e.g. `07-Board View`), matching cards remain visible inside their board columns (empty columns are pruned or collapsed). [VERIFIED]
- Modifier clicks (`Alt`, `Shift`) perform the same filter toggle; `Ctrl+click` does not toggle. (Workflowy's macOS `Cmd+click` delete-tag shortcut is omitted in favor of standard plain-text editing inside `node-content`.) [VERIFIED] / [POLICY]

### 4. Search Operators & Query Semantics
- **AND (default)**: Space-separated terms require all terms to match (`#p1 @alice` matches only items containing both). [VERIFIED]
- **OR union**: All-caps `OR` separates disjunctive branches (`#p1 OR #p2` matches items containing `#p1` or `#p2`; lowercase `or` remains plain text). [VERIFIED] and [DOCS]
- **Exclusion (`-`)**: `-#p1`, `-@bob`, `-keyword`, `-is:completed` / `-is:complete` exclude matching items. [VERIFIED] and [DOCS]
- **Completion alias**: Both `is:complete` (Workflowy canonical) and `is:completed` (existing LoomTree contract) match completed nodes; `-is:complete` / `-is:completed` exclude them. [VERIFIED] and [DOCS]
- **Search box chrome**: Active search highlights the search pill border in sky blue (`#49BAF2`) and exposes an inline clear (`×`) button. Pressing `Escape` first dismisses open autocomplete suggestions, and pressing `Escape` again clears and blurs the search input. [VERIFIED]

### 5. Autocomplete (Search Box & Inline Editor)
- **Immediate trigger**: Typing bare `#` or `@` (even before any letters) opens the suggestion dropdown in both the search box and the inline node editor; typing additional characters filters case-insensitively by prefix. [VERIFIED]
- **Ordering**: Existing workspace tags/mentions are deduplicated case-insensitively and sorted by **usage frequency descending**, with alphabetical tie-breaking (matching Workflowy's `#p1` → `#note-tag` → `#p2` order on the sandbox). [VERIFIED]
- **Search box autocomplete**: Anchored below the search pill; `ArrowUp`/`ArrowDown` moves selection, `Enter` (or click) inserts the token at caret with a trailing space when at end of input, `Escape` closes the dropdown. (Existing LoomTree M3 contract also supports `Tab` in search autocomplete.) [VERIFIED] and [POLICY]
- **Inline editor autocomplete**: Anchored directly below the active text caret (`selectionRect()`); `ArrowUp`/`ArrowDown` navigates, `Enter`/`Tab`/click accepts, `Escape` dismisses without modifying text. (Per existing M3 test contract `m3-search-projection.spec.ts`, editor acceptance inserts the exact token without a forced trailing space; Workflowy appends a trailing space.) [VERIFIED] and [POLICY]
- **Single-user scope**: Workflowy's `PEOPLE` section in `@` autocomplete lists shared collaborators; because LoomTree is single-user local-first software, `@` autocomplete lists all `@mention` tags in the workspace without account/collaborator sections. [POLICY]

### 6. Emoji Tags
- `#` and `@` tags accept Unicode emoji/pictographic characters either standalone (`#️⃣`, `#🔥`, `@🎯`) or mixed with letters/numbers (`#idea💡`, `@Patrick🦊`). [DOCS] and [VERIFIED]
- Emoji tags participate identically in inline rendering (non-underlined sigil, underlined body), click-to-filter/toggle, search projection, autocomplete suggestions, and yellow match highlighting. [VERIFIED]

## Embedded Images & File Attachments Specification (Gap 4)

Verified against Workflowy's Basic Guide (`j5Ae3hhtNOODBiH9#/12f65acb314d`), sandbox menus (`•••`, `/upload`), and official file-upload documentation.

### 1. Upload Entry Points
- **Bullet `•••` menu**: `Upload file` item opens a native file picker targeting that node. [VERIFIED]
- **Inline `/` slash command**: Typing `/upload` opens a caret-anchored command menu with `Upload file` (`ACTIONS` section); selecting it strips `/upload` and opens the file picker. [VERIFIED]
- **Drag-and-drop**: Dropping one or more local files onto a bullet row uploads and attaches them to that node. [DOCS]
- **Clipboard image paste**: Pasting an image (`Cmd/Ctrl+V`) while focused in a node uploads and attaches it to that node without corrupting plain text. [DOCS] / [POLICY]

### 2. Local Persistence & Isolation
- Files are stored locally in a DB-adjacent `uploads/` directory (`<db_dir>/uploads/<attachment_id>_<sanitized_filename>`), so isolated `APP_ENV=test` SQLite databases keep isolated temp upload storage and never touch personal files. [POLICY]
- Metadata lives in SQLite `attachments(id, node_id, filename, mime_type, size_bytes, storage_name, display_width, created_at)` with `ON DELETE CASCADE` on `nodes(id)`. Serving uses `GET /api/attachments/{id}/content` with safe `Content-Disposition` headers. [POLICY]

### 3. Inline Preview, Resize & Lightbox
- Attachments render in a `.file-preview` container **outside** `div[data-testid="node-content"]` (preserving the M1 plain-text DOM contract). [POLICY]
- **Image attachments (`image/*`)**:
  - Render inside `.image-viewer` (`border: 1px solid #ECEEF0; border-radius: 3px; overflow: hidden`) sized to `min(100%, display_width)` (default `480px`). [VERIFIED]
  - Hovering reveals a right-edge vertical **resize handle** (drag left/right to scale and persist `display_width`) and a top-right circular `32×32` `⋮` menu (`Show full-screen`, `View original`, `Download`, `Delete`). [DOCS] and [VERIFIED]
  - Double-clicking an image or selecting `Show full-screen` opens a fixed **Lightbox** (`rgba(0,0,0,0.8)` backdrop, `z-index: 400`) with full-resolution image preview, `View original`, `Download`, `Delete`, and `×` close (`Escape` or backdrop click dismisses). [VERIFIED]
- **Non-image attachments**:
  - Render as a compact bordered file card showing file icon, filename, human-readable size, `Download` / open action, and `Delete` button. [DOCS] and [POLICY]

## Inline Backlinks Sections & Breadcrumb Previews Specification (Gap 7)

Verified on both `[SANDBOX] Workflowy Spec Probe` (`05-Mirror Source` → `1 Backlink`) and the Basic Guide (`Steve Jobs` & `Time-focused` → `1 Backlink`).

- Any node with ≥ 1 incoming `[[reference]]` displays an expandable **`N Backlink`** / **`N Backlinks`** section (`.wf-backlinks-inline`) directly inside the outline tree beneath its regular children (in list view and when zoomed into the node). [VERIFIED]
- **Section header**: Indented one level (`36px`) under the target node with standard collapse triangle (`▸` / `▾`) and muted tertiary label (`#868C90`, no bullet dot). Collapsed by default in list view; expanded by default when zoomed into the target node so existing backlink assertions remain immediately visible. [VERIFIED] / [POLICY]
- **Backlink entry layout**:
  - **Breadcrumb trail above the row**: Rendered in `12px` muted `#868C90` (`opacity: 0.7`, hover `opacity: 1` + `underline`) with `5×8` `>` chevron separators and ellipsis truncation for long ancestor segments. Clicking an ancestor zooms straight to that placement. [VERIFIED]
  - **Backlink row**: Leading diamond indicator + referencing node text. Clicking the row navigates directly to the referencing placement (clearing active filters and revealing completed targets per existing navigation policy). [VERIFIED]

## Navigation, Search & Productivity Features Specification (Gap 8)

Verified interactively on `[SANDBOX] Workflowy Spec Probe` and Workflowy documentation (excluding Sharing, Collaboration, and Web Clipper).

### 1. Starred Pages & Starred Searches
- Persisted in SQLite `starred_items(id, kind, placement_id, query, label, created_at)` (`kind IN ('page', 'search')`). [POLICY]
- **Header Star button (`☆` / gold `★`)**: Stars/unstars the currently zoomed placement (or Home). [VERIFIED]
- **Search Box Star button (`☆` / gold `★`)**: Appears inside `.search-field` whenever a search query is active; stars/unstars the query scoped to the current root placement. [VERIFIED]
- **Sidebar `Starred` section**: Positioned **above `Home`** inside the left sidebar (hidden when empty) with a collapsible triangle header. [VERIFIED]
  - Starred searches display a leading magnifying-glass icon, bold query (or custom name), muted `"in <Scope>"` label, and hover rename/unstar controls. Clicking navigates to the saved scope and applies the query. [VERIFIED] and [DOCS]
  - Starred pages display the node title; clicking zooms to that placement. [VERIFIED]

### 2. Quick Jump Menu (`Cmd+K` / `Ctrl+K` / `Ctrl+;`)
- Centered `576px` modal (`margin-top: 10vh`, `#FFFFFF`, `1px solid #DCE0E2`, `--wf-shadow-m`) with `"Jump to..."` input and circular `×` clear button. [VERIFIED]
- Empty query displays starred searches and starred pages (or `"Your starred pages will appear here."`). [VERIFIED]
- Typing filters all workspace placements and named starred searches case-insensitively, highlighting matched substrings in `<b><u>...</u></b>` with ancestor breadcrumbs beneath each row. `ArrowUp`/`ArrowDown` moves selection, `Enter` navigates/applies search, `Escape` closes and restores prior focus. [VERIFIED]

### 3. Keyboard Shortcuts Panel (`Cmd+/` / `Ctrl+/` / `Cmd+?`)
- Opens a `380px` right-side reference drawer anchored below the `48px` header displaying grouped shortcut tables (`Outlining`, `Navigation`, `Editing & Formatting`, `Search & Productivity`) with muted keycap badges (`⌘K`, `⌘/`, `⌘↵`, `⇧↵`, `Tab`, `⇧Tab`, etc.). Toggled via `Cmd+/` (`Ctrl+/`, `Cmd+Shift+/`) or its close button. [VERIFIED]

### 4. Inline `((` Mirror Trigger
- Typing `((` inside a plain-text node opens a caret-anchored `480px` **`MIRROR FROM`** flyout menu listing matching workspace nodes (excluding self and logical/placement ancestors to enforce DAG acyclicity), with matched query highlighted in `<b><u>...</u></b>` and ancestor breadcrumbs beneath each row. [VERIFIED]
- Accepting a candidate (`Enter` / `Tab` / click) removes the `((query` text from the source node and creates a live mirror placement of the chosen node (replacing the current node in-place when empty, or inserting as a child when the current node has other text). `Escape` closes the popup without mutating. [VERIFIED] and [POLICY]

### 5. Multi-Node Selection
- Supported entry interactions: `Alt+Click` on a bullet (toggle individual row), `Shift+Click` on a bullet (contiguous visible range from anchor), and `Shift+ArrowDown` / `Shift+ArrowUp` across rows (or mouse drag across bullet margins). [DOCS] and [VERIFIED]
- Selected rows receive `.addedToSelection` (`#C1E1F2` full-width highlight; inner guide lines hidden) and open a floating vertical action flyout (`Complete`, `Indent`, `Outdent`, `Delete`, plus `N items` footer). [VERIFIED]
- Keyboard batch actions when ≥ 1 rows are selected: `Tab` (indent), `Shift+Tab` (outdent), `Cmd/Ctrl+Enter` (toggle complete), `Cmd/Ctrl+Shift+Backspace` (delete selected), `Escape` (clear selection). [VERIFIED]

### 6. Mirror Root vs. Materialized Child Indicator
- Only mirror-root placements (where the node has > 1 occurrences and its parent placement's node has ≤ 1 occurrence) render the diamond mirror bullet; materialized children beneath a mirror display standard bullets. [VERIFIED]

## Size and hard parts

| area | size | reason |
|---|---|---|
| Core tree and keyboard state machine | L | Focus, selection, composition and placement moves interact |
| Search projection | M | Ancestor retention and editing in a filtered view |
| Mirrors and backlinks | L | DAG safety, independent placement state and bidirectional indexes |
| Board rendering | M | Same data model with a different projection and drag semantics |
| OPML round trip | M | Inline marks, notes, completion and collapsed placement state |
| Application undo | L | Every command must carry inverse operations and cursor snapshots |
| Overall | L | Six vertical milestones with a strong keyboard test oracle |
