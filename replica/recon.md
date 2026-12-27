# LoomTree / OneList Product & Behavioral Specification

Authoritative behavioral specification merged from the initial Workflowy clean-room recon, the controlled sandbox probe (`https://workflowy.com/#/c45b21684884`), and all implemented Wave 0–5 parity features — reconciled 1:1 with the live local app.

For technical architecture, routes, commands, and test gates, see [architecture.md](./architecture.md). For SQLite DDL, see [schema.sql](./schema.sql). For the concise feature matrix, see [features.csv](./features.csv).

---

## 1. Scope & Product Principles

| Scope | Items |
| --- | --- |
| **In scope** | Single infinite outline, 11 node `layoutMode`s (incl. Kanban Boards), rich text + 10-color palette + live Markdown, rich Notes & zoomed headers, local files/images/PDF viewer, search projection with full operator parity, `#tag`/`@mention` & Tag Manager, Date tags with time/formats/Found Dates, `[[` internal links & editable backlinks, `onelist://`/`workflowy://` deep links, Mirrors, Templates, structured HTML/Markdown paste, scoped Export & append Import, Multi-Pane workspace, PWA + Web Share Target, local `/api/v1/*` REST API & MCP server, incremental delta Undo/Redo |
| **Out of scope** | **Table layout** (intentionally removed), multi-user collaboration/sharing permissions, accounts/OAuth/billing, cloud multi-device sync, native OS binaries/widgets, managed SaaS connectors (Readwise/Zapier/Email-in), built-in AI writer (external AI tools connect via local MCP) |

---

## 2. Navigation, Top Bar, Sidebar, JumpTo & Multi-Pane

### 2.1 Simplified Workflowy Top Bar
- **Left cluster (`.wf-header-left`)**: Sidebar open button (`menu`, visible when sidebar is closed), `nav-back` & `nav-forward` buttons (true per-pane visit history, dimmed `opacity: 0.28` when disabled), and `breadcrumbs` (`⌂` Home icon + `>` chevron-separated ancestor links).
- **Right cluster (`.wf-header-right`)**: 5 clean Workflowy-matched controls after Search + hairline divider + New pane:
  1. **Search pill** (`search-input`) with active sky-blue border, clear (`×`), filter popover, search-star (`☆`/`★`), and search-shortcut button.
  2. **Star page** (`star-page-button`, `☆` / filled gold `★`).
  3. **Show / Hide completed** (`completed-visibility-toggle`, `✓`, blue when shown, muted when hidden).
  4. **Single layout toggle** (`layout-toggle-board`): shows `list` in List view and `board` in Board view; switches List ↔ Board (persisted on node or `settings.homeLayoutMode` at Home).
  5. **More options** (`more-menu-button`, `⋮`, on single/rightmost pane): houses **Settings**, **Import & Export…**, **Manage tags**, **Keyboard shortcuts**, **Expand all / Collapse all**, **Sort** (`A → Z`, `Z → A`, `by date`, `incomplete first`), and **Show / Hide completed**. Closing **Settings**, **Import & Export**, or **Keyboard shortcuts** restores focus to `more-menu-button`.
  6. **Hairline divider + New pane** (`pane-split-button`, dedicated `newPane` split-window+`+` icon), plus **Close pane** (`pane-close-button`) when 2+ panes are open.

### 2.2 Zoom, History, Folding & Sibling Navigation
- Click any bullet (`node-bullet`) or press `Cmd+.` (macOS) / `Alt+.` to zoom in; press `Cmd+,` / `Alt+,` or click breadcrumbs to zoom out; `Cmd/Ctrl+'` jumps straight to Home.
- `nav-back` / `nav-forward` walk a real per-pane visit history stack (not just parent zoom-out).
- Folding: `Cmd/Ctrl+ArrowUp` (collapse), `Cmd/Ctrl+ArrowDown` (expand), `Ctrl+Space` (toggle), double-click `node-toggle` (recursive expand/collapse subtree), and More menu Expand all / Collapse all.
- Sibling page nav when zoomed: `Cmd/Ctrl+Shift+9` / `Alt+Shift+9` (previous sibling page), `Cmd/Ctrl+Shift+0` / `Alt+Shift+0` (next sibling page).
- Sibling focus nav at same depth (skipping descendants): `Opt+Cmd+ArrowUp/Down` (macOS) / `Alt+Ctrl+ArrowUp/Down`.
- `Cmd/Ctrl+O` toggles Show/Hide completed. Completing an item while completed items are hidden shows a toast with quick Undo/Show action.

### 2.3 Sidebar
- Toggle with `Ctrl+L` / `Alt+L` or header `menu` / sidebar close buttons; desktop open state persists across reloads (`localStorage` + `settings.sidebarOpen`).
- **Starred section** renders above `Home` (hidden when empty) with collapsible header:
  - Both starred **pages** and starred **searches** support hover rename (`Enter` saves; empty resets to default title/query) and drag-and-drop reordering (`PATCH /api/starred/reorder`, persisted via `starred_items.rank`).
  - Starred searches show magnifying-glass icon, bold query/label, and `"in <Scope>"` subtitle.
- Hovering any sidebar tree item reveals **`+`** (`sidebar-add-child`) to create an inline child under that node without changing the zoomed root.
- Mirrored sidebar items render diamond indicator styling (`data-mirror="true"`, `.sidebar-mirror-diamond`).

### 2.4 Quick Jump (`Cmd/Ctrl+K` / `Cmd/Ctrl+;`) & Custom Text Shortcuts
- Centered `576px` modal filtering all placements and named starred searches with `<b><u>` match highlights and ancestor breadcrumbs.
- **Starred items always sort first** (before result slicing, even with > 25 matches).
- **Custom JumpTo text shortcuts** (persisted in SQLite `shortcuts` table, unique case-insensitive `code`):
  - Create via hover **Add Shortcut** (`jumpto-add-shortcut`) in JumpTo, `/shortcut` slash command, or search-box shortcut button (`search-shortcut-button`) when a query is active.
  - Typing a matching shortcut code prioritizes it at the top of JumpTo; pressing `Enter` jumps straight to that placement or applies that saved search.

### 2.5 Multi-Pane Side-by-Side Workspace
- Open a new pane via `pane-split-button`, `Ctrl+R` (macOS) / `Alt+R`, row `•••` menu `"Open in new pane"` (`row-menu-open-pane`), `Shift+Alt+Click` on `node-bullet`, or `Alt+Click` on a sidebar item or breadcrumb. *(Regular `Alt+Click` on `node-bullet` stays bound to multi-select toggle.)*
- Each pane maintains independent `rootId`, visit history, search query, `showCompleted`, breadcrumbs, and close button, while sharing live synchronized workspace edits across panes.
- Drag resize dividers (`pane-resizer`) between panes; `Ctrl/Alt+1..8` focuses pane `N`; `Ctrl/Alt+Shift+1..8` opens focused item in pane `N`.
- When only 1 pane is open, `main[data-testid="outliner-root"]` and `nav[data-testid="breadcrumbs"]` behave identically to the baseline single-pane M1 contract.

---

## 3. Keyboard, Caret, Outlining & Drag Matrix

| View / State | Key / Action | Transition & Caret Result |
| --- | --- | --- |
| List, leaf, end | `Enter` | `splitPlacement` → creates sibling below, focuses new sibling at `0` |
| List, non-empty, start/middle | `Enter` | `splitPlacement` → prefix stays, suffix moves to sibling below |
| List, expanded/collapsed parent, end | `Enter` | Preserves collapse state; creates sibling after parent subtree |
| Typed node (`todo`/`numbered`/`h1`–`h3`/`paragraph`/`quote`/`divider`) | `Enter` / `Backspace` | Type-aware continuation (e.g., `Enter` on non-empty `todo`/`numbered` creates sibling of same type; `Enter` on empty reverts to `list`; double-`Enter` exits `quote`; `Backspace` at start reverts type before merging) |
| Any node main text | `Shift+Enter` | Opens/focuses `NoteEditor` (second `Shift+Enter` returns to main text) |
| Inside multi-line note or `code` block | `Enter` | Inserts newline inside note/code block |
| Inside multi-line note or `code` block | `ArrowUp` / `ArrowDown` | Moves across visual lines first, then exits cleanly to adjacent visible node |
| Any non-empty node, start | `Backspace` | `mergePlacement` with previous visible sibling, caret at join offset |
| Empty leaf, 0 | `Backspace` | Removes leaf, focuses previous visible placement |
| Empty parent with children, 0 | `Backspace` | Guarded — preserves children without destructive flattening |
| Single or multi-selected rows | `Tab` / `Shift+Tab` | `movePlacement` indent/outdent preserving subtree & focus |
| Single or multi-selected rows | `Cmd/Ctrl+Shift+↑/↓` (or `Alt+Shift+↑/↓`) | Reorders row(s) up/down among siblings, 1-step undoable |
| Any node | `Cmd/Ctrl+Enter` | Toggles `completedAt` |
| Any node | `Cmd/Ctrl+Shift+D` | `duplicatePlacement` (deep clone incl. subtree & metadata) |
| Any node / multi-select | `Ctrl+Cmd+M` / `Alt+Ctrl+M` | Opens `MovePickerModal` with multi-word fuzzy path search and **Top / Bottom** placement choice |
| Outline editor | `Cmd/Ctrl+A` (2-step) | 1st press selects current node text; 2nd press selects visible sibling/all rows |
| Any editor | `isComposing` / `keyCode === 229` | All structural shortcuts suppressed |
| Any | `Cmd/Ctrl+Z` / `Cmd/Ctrl+Shift+Z` | Incremental SQLite undo/redo restoring data + cursor |

### Drag-and-Drop
- Pointer drag on list handles/bullets supports vertical `before`/`inside`/`after` drop zones, **horizontal indent** (`±28px` shifts drop target in/out), **500 ms hover-expand** on collapsed rows, dropping onto **sidebar items** and **breadcrumbs**, and holding **`Shift` while dragging** to insert a live **mirror** instead of moving.
- Cycles (self/descendant across edges or mirrors) are rejected with HTTP `400`.

### Multi-Node Selection
- Entry: `Alt+Click` on `node-bullet` (toggle row), `Shift+Click` on `node-bullet` (range), `Shift+ArrowUp/Down`, margin drag-select, or 2-step `Cmd/Ctrl+A`.
- Selected rows highlight in `#C1E1F2` and show a floating batch menu (`Complete`, `Indent`, `Outdent`, `Duplicate`, `Expand all`, `Collapse all`, `Mirror`, `Export`, `Delete`, plus batch formatting and type conversion).

### Sort Children
- Row menu, More menu, and `/sort` support `az`, `za`, `date`, `incomplete`, `created`, and `updated` ordering — updating both `placements.rank` and `child_edges.rank` safely across mirrors.

---

## 4. Node Types & Blocks (11 Modes)

| Mode | Shortcut | Slash | Live Markdown | Key Behavior |
| --- | --- | --- | --- | --- |
| `list` | `Opt+Cmd+0` | `/bullet` | `- ` / `* ` | Standard bullet row |
| `numbered` | `Opt+Cmd+9` | `/numbered` | `1. ` | Dynamic contiguous indices per parent (`computeNumberedIndices`), broken by other modes |
| `todo` | `Opt+Cmd+8` | `/todo` | `[] ` / `[ ] ` | Interactive checkbox; distinct from regular bullets in `is:todo` |
| `h1` / `h2` / `h3` | `Opt+Cmd+1/2/3` | `/h1` `/h2` `/h3` | `# ` / `## ` / `### ` | Heading typography with hover bullets |
| `paragraph` | `Opt+Cmd+4` | `/paragraph` | — | Body paragraph with hover bullet |
| `quote` | `Opt+Cmd+7` | `/quote` | `> ` | Left-bar blockquote; double-Enter exits |
| `divider` | — | `/divider` | `---` | Horizontal rule with optional label |
| `code` | `Opt+Cmd+6` | `/code` | ```` ``` ```` | Monospace block preserving `\n`, search highlight, multi-select `Opt+Cmd+6` combine, slash revert line-split |
| `board` | — | `/board` | — | Kanban Board projection (see Section 7) |

All **24 slash commands** (`/` after start-of-line or space, supports digits/hyphens):
`/complete`, `/bullet`, `/numbered`, `/todo`, `/h1`, `/h2`, `/h3`, `/paragraph`, `/quote`, `/divider`, `/link`, `/move`, `/duplicate`, `/template`, `/shortcut`, `/sort`, `/board`, `/code`, `/date`, `/note`, `/upload`, `/mirror`, `/tags`, `/delete`.

---

## 5. Rich Text, Colors, Live Markdown, Notes & Paste

- **Inline formatting (`SelectionToolbar`)**: Bold, Italic, Underline, Strikethrough (`Cmd/Ctrl+Shift+X`), Inline Code, External Link, Node-type switcher, and **10-color Text / Highlight palette** (`A⌄` split picker + `Cmd/Ctrl+Shift+H` applies last-used highlight color).
- **10 Workflowy colors**: `red`, `orange`, `yellow`, `green`, `teal`, `sky`, `blue`, `purple`, `pink`, `gray`.
- **Live inline Markdown triggers**: `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `[label](url)`.
- **Rich Notes (`NoteEditor`) & Zoomed Page Header (`EditablePageHeading`)**: Full inline marks, `SelectionToolbar`, clickable/auto-linked external and `[[` internal links, `#`/`@` tag autocomplete, `!!` date tags in notes, and left-aligned tag color hover trigger in both titles and notes.
- **External Link Detection & `LinkPopover`**: Space/paste auto-links URLs, non-blocking `GET /api/link-title` upgrades pasted URLs with fetched titles (including YouTube watch pages via 1.5 MB head cap), and clicking the edit icon beside `a.external-link` opens `LinkPopover` to edit label/URL or Unlink in 1 undoable step.
- **Structured Paste (`src/editor/pasteParser.ts`)**: Pasting HTML or Markdown converts headings, todos, numbered lists, quotes, dividers, fenced code blocks, nested indentation, and inline marks into one atomic undoable `batch`.

---

## 6. Files, Images & PDF Viewer

- **Entry points**: Row `•••` → `Upload file`, `/upload`, drag-and-drop onto row center (attaches to row), **drop-between-bullets** (top/bottom row edge creates a sibling node with attachment), and clipboard image paste.
- **Storage & UX**: Local DB-adjacent `uploads/` directory (isolated per test DB), **25 MB** max size with upload progress banner (`upload-progress`) and friendly error, plus attachment undo/redo.
- **Images (`image/*`)**: Inline `.image-viewer`, default thumbnail size setting (`Big` = `480px` / `Small` = `200px`) with `Settings` entry in the image `⋮` menu, drag resize handle persisting `displayWidth`, and full-screen Lightbox (`rgba(0,0,0,0.8)`, `Escape` closes).
- **PDFs (`application/pdf`)**: Inline cover preview card (`pdf-preview-card`) opening a full-screen scrollable PDF viewer modal (`pdf-viewer-modal`, `<iframe src="/api/attachments/{id}/file?inline=1">`) backed by server `%PDF-` magic-byte verification and `nosniff`.
- **Bulk ZIP download**: `Download all files (.zip)` (`export-attachments-zip`) inside Import & Export links to `GET /api/attachments/export.zip`.

---

## 7. Kanban Boards (`layoutMode: 'board'`)

- Works **zoomed**, **inline** inside list view, and at **Home** (`settings.homeLayoutMode = 'board'`).
- Direct children render as columns (`310px` default width); grandchildren render as cards.
- **Column drag-reorder** with vertical drop bar (`board-drop-bar`) + card drag across/within columns.
- **Column resizing**: vertical `col-resize` handle (`board-column-resizer`) clamps to `180–800px` in UI (`40–2400px` in backend), persists in SQLite (`nodes.column_width`) and OPML (`_loomtree_column_width`), supports 1-step undo/redo, and double-click resets to default.
- **Right-side hover bullets** on both columns and cards support zoom-on-click and drag-on-move.
- **Horizontal `.board` auto-scroll** engages when dragging near the left/right edges of a scrollable board.
- Empty board column titles show a CSS `"Untitled"` placeholder (`data-placeholder="Untitled"`) while keeping `node-content` text strictly `""`.

---

## 8. Search & Operator Reference

- Pure read-only projection matching `src/search.ts` and `backend/search.py` 1:1. Keeps hits + ancestor paths, preserves inline Board cards, syncs URL `?q=`, displays bottom match summary pill, and exposes `"Search everywhere"` (`search-everywhere-button`) when zoomed into a section with an active query.
- `Cmd/Ctrl+F` focuses search; `Escape` first dismisses autocomplete, then clears/blurs.

| Category | Supported Syntax |
| --- | --- |
| Text & phrases | Word-prefix match by default; `"exact phrase"` for literal substring |
| Logic | Space = AND, all-caps `OR` = union, `-term` = exclude, `>` = ancestor→descendant chain |
| Tags & mentions | `#tag`, `@mention` (Unicode + emoji, exact full token, case-insensitive) |
| Node types | `is:complete` / `is:completed`, `is:incomplete`, `is:todo` (strictly `layoutMode === 'todo'`), `is:numbered` / `is:number`, `is:h1`, `is:h2`, `is:h3`, `is:heading`, `is:paragraph` / `is:p`, `is:quote` / `is:blockquote`, `is:divider`, `is:code` / `is:code-block`, `is:board`, `is:bullet` / `is:list`, `is:mirror` / `is:mirrored`, `is:backlinks` / `is:backlink` |
| Content & location | `has:note`, `has:file` / `has:attachment`, `has:image`, `has:date`, `has:link`, `has:video`, `in:note:<term>`, `in:backlink:<term>` (or bare `in:backlink` / `has:backlink`) |
| Color & styling | `text:<bold\|italic\|underline\|strike\|code\|color\|any>`, `highlight:<color\|any>`, `color:<color\|any>` (matches text color, highlight, or tag color) |
| Timestamps | `created:<tf>`, `changed:<tf>` / `last-changed:<tf>`, `completed:<tf>` (`1h`, `24h`, `7d`, `2w`, `1m`, `1y`, `today`, `yesterday`, `this-week`, `last-week`, `this-month`) |
| Semantic dates | `date:`, `date-before:`, `date-after:`, `day-of-week:`, natural months/days/years/weekdays/ranges, `today`/`tomorrow`/`yesterday`/`this week`/`next week`/`last week` (synced with `settings.weekStart`) |

All operators support `-` negation. The filter popover groups **Status**, **Contains**, **Item type**, **Colors**, **Dates**, and **Activity**.

---

## 9. Tags, Dates, Links, Mirrors & Templates

### 9.1 Tags (`#`) & Mentions (`@`)
- Rendered outside `node-content` with **non-underlined sigil** (`#`/`@`) and **underlined body**, neutral weight, muted color, yellow `#FFFF99` match highlight when searched, and click-to-filter/toggle semantics.
- Hovering a tag reveals the **left-aligned** tag color trigger (`tag-color-trigger`) in both node titles and notes.
- Autocomplete triggers immediately on bare `#` or `@` and orders candidates by usage frequency desc, then alphabetical.
- **Tag Manager modal** (`tag-manager-modal`, via More menu `Manage tags` or `/tags`) displays all tags/mentions with counts, color swatches, filter jump, and **atomic 1-step undoable global rename** (`renameTag`, migrating `tag_colors` and remapping UTF-16 marks across `text` and `note`).

### 9.2 Date Tags, Time & Found Dates
- Trigger via `!!`, `/date`, or clicking an existing date tag.
- Viewport-aware `DatePickerPopover` offers presets (`Today`, `Tomorrow`, `Yesterday`, **`No date`**), date ranges, optional **time-of-day** (`date-picker-time-input`, `HH:mm`), **Date Format** selector (`YYYY-MM-DD` default; `MMM D, YYYY`, `ddd, MMM D, YYYY`, `MM/DD/YYYY`, `DD/MM/YYYY`), **Sunday/Monday Week Start** sync, and **Found Dates** list (`GET /api/dates/found`).
- Inline date phrases support autocomplete + `Enter` acceptance.
- `Time Format` (`24h` / `12h`) live-reformats timed date tags without altering date-only `YYYY-MM-DD` defaults.
- Supports date tags inside `NoteEditor`. `Alt+Click` filters search to that date; OS-accurate remove shortcut (`Cmd+Click` macOS / `Ctrl+Click` or `Alt+Click` other OS) removes the tag.

### 9.3 Internal Links, Backlinks & Deep Links
- Typing `[[` auto-closes `[[]]` and opens a `480px` **`LINK TO`** picker with `<b><u>` match highlights, breadcrumbs, **last-linked parent memory**, `+ New "<query>" in: <Parent>`, and `↗ New "<query>" in…`.
- Selected internal links render cleanly **without brackets**, remain visible and clickable while focused, and zoom on click.
- `Copy internal link` puts a same-origin URL on the clipboard; pasting an internal URL resolves to the target's title (or wraps selected text) and creates a real `reference` mark + backlink.
- Backlinks index both `text` and `note`, render in expandable inline `N Backlink` / `N Backlinks` sections (collapsed by default in list view, expanded when zoomed), show clickable ancestor breadcrumbs, and support **inline editing** of the referencing source node directly from the backlink row.
- Custom protocol deep links (`onelist://node/<placementId>`, `workflowy://#/<placementId>`) are allowlisted, auto-linkified, and navigate in-app on click.

### 9.4 Mirrors
- Entry points: inline `((` `MIRROR FROM` picker, row menu `Create mirror` / `Copy mirror` (green toast + paste-mirror on `Cmd/Ctrl+V`), `Shift+Drag`, and multi-select **`Mirror`** action.
- Removal: `Detach mirror` (deep-copy subtree), `Remove occurrence` (`mode='location'`), `Delete all mirrors` (`mode='allMirrors'` with confirmation dialog).
- UI indicators: mirror-root-only diamond bullet (materialized children stay standard bullets), **`"See them"`** → `MirrorLocationsModal` (numbered breadcrumbs, `source` badge, jump, delete-all), **zoomed mirror header badge** (`zoomed-mirror-badge`), and sidebar mirror diamond styling.

### 9.5 Templates
- Tag any node `#template` (via text or row menu). Collapsed `#template` nodes display a **`+ New`** instantiate button (`template-instantiate-button`); `/template` opens `TemplatePickerModal`.
- Instantiation clones the subtree, strips `#template`, expands the clone (`collapsed=false`), and expands 6 variables from Settings Profile + local clock: `{{today}}` (inserts real `date` mark), `{{now}}`, `{{user_name}}`, `{{user_email}}`, `{{user_mention}}`, `{{user_initials}}`. Undoes in 1 step.

---

## 10. Interchange, Settings, PWA & Extensibility

- **Import & Export dialog** (opened via `⋮` More menu → `Import & Export…`, or row/multi-select `Export`):
  - **Export**: Full workspace or scoped (`placementId`/`placementIds`) in **OPML** (lossless native `_loomtree_*` + `_loomtree_column_width`), **Markdown**, **Plain Text**, and **Formatted HTML** — with live preview, copy, download, and bulk attachments `.zip` link.
  - **Import**: **Append** (default when non-empty) or **Clean** replace for **OPML**, **Markdown**, and **Plain Text** (auto-detected or explicit).
- **Settings Modal** (`⋮` → `Settings`): Theme (`light`/`dark`/`system`), Font (`sans`/`serif`/`mono`), Density (`default`/`compact`/`comfortable`), Date Format, Week Start (`sunday`/`monday`), Time Format (`24h`/`12h`), Default Image Size (`big`/`small`), and Profile template variables (`userName`, `userEmail`, `userInitials`).
- **PWA & Mobile**: `public/manifest.webmanifest` (`name: "OneList"`, `display: "standalone"`, `share_target`), mobile meta tags in `index.html`, boot `?share_title`/`?share_text`/`?share_url` handler (creates a root node and strips query params), and Quick Add button (`mobile-quick-add`).
- **Local Extensibility**: Documented `/api/v1/nodes` + `/api/v1/search` REST API (optional Bearer `ONELIST_API_KEY`) and pure-stdlib stdio MCP server (`backend/mcp_server.py`).
