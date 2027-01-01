# LoomTree product and behavioral specification

This reference defines the live behavior of LoomTree. It merges the original Workflowy clean-room recon, the sandbox probe at `https://workflowy.com/#/c45b21684884`, and the implemented Wave 0 to Wave 5 parity features.

For stack details, routes, commands, and test gates, see [architecture.md](architecture.md). For SQLite DDL, see [schema.sql](schema.sql). For the feature matrix, see [features.csv](features.csv).

## Scope

In scope:

- Single infinite outline with 11 layout modes, including Kanban boards.
- Rich text marks, 10 text and highlight colors, live Markdown triggers, rich notes, and editable zoomed page headers.
- Local file and image attachments, thumbnail sizing, inline PDF viewer, and bulk ZIP export.
- Search projection with full client and server operator parity.
- Tags, mentions, Tag Manager global rename, date tags with time and custom formats, and Found Dates.
- Internal `[[` links, editable backlinks, `onelist://` and `workflowy://` deep links, mirrors, and templates.
- Structured HTML and Markdown paste, scoped export, and clean or append import.
- Multi-pane workspace, installable PWA with Web Share Target, local `/api/v1` REST API, local MCP server, and delta undo and redo.

Out of scope:

- Table layout mode (intentionally removed).
- Multi-user collaboration, sharing permissions, accounts, OAuth, and billing.
- Cloud multi-device sync, native OS binaries, and mobile OS widgets.
- Managed third-party SaaS connectors such as Readwise, Zapier, and inbound email.
- Built-in AI writing assistant. External AI tools connect through `server/mcp.ts` (`npm run mcp`).

## Navigation, top bar, sidebar, Quick Jump, and multi-pane

### Top bar

Left cluster (`.wf-header-left`):

- Open-sidebar button with `menu` icon when the sidebar is closed.
- `nav-back` and `nav-forward` buttons for per-pane visit history. Disabled buttons render at `opacity: 0.28`.
- `breadcrumbs` starting with Home and using chevron separators for ancestor placements.

Right cluster (`.wf-header-right`):

1. Search pill (`search-input`) with sky-blue active border, clear button, filter popover button, search star toggle, and `search-shortcut-button`.
2. Star page button (`star-page-button`).
3. Completed visibility toggle (`completed-visibility-toggle`). It renders blue when shown and muted when hidden.
4. Single layout toggle (`layout-toggle-board`). It shows the `list` icon in list mode and the `board` icon in board mode. It toggles between list and board on the current node, or updates `settings.homeLayoutMode` at Home.
5. More options menu (`more-menu-button`) on the single or rightmost pane. It opens **Settings**, **Import & Export**, **Manage tags**, **Keyboard shortcuts**, **Expand all**, **Collapse all**, **Sort A to Z**, **Sort Z to A**, **Sort by date**, **Sort incomplete first**, and **Show or Hide completed**. Closing **Settings**, **Import & Export**, or **Keyboard shortcuts** returns focus to `more-menu-button`.
6. Vertical hairline divider and new pane button (`pane-split-button`) with the `newPane` icon.
7. Close pane button (`pane-close-button`) when two or more panes are open.

### Zoom, history, folding, and sibling navigation

- Click `node-bullet` or press `Cmd+.` (macOS) or `Alt+.` (other OS) to zoom in.
- Click a breadcrumb or press `Cmd+,` (macOS) or `Alt+,` (other OS) to zoom out.
- Press `Cmd+'` or `Ctrl+'` to jump to Home.
- `nav-back` and `nav-forward` step through the active pane's visit history stack.
- Press `Cmd+ArrowUp` or `Ctrl+ArrowUp` to collapse. Press `Cmd+ArrowDown` or `Ctrl+ArrowDown` to expand. Press `Ctrl+Space` to toggle collapse.
- Double-click `node-toggle` to expand or collapse a subtree recursively.
- Press `Cmd+Shift+9` or `Alt+Shift+9` to visit the previous sibling page when zoomed. Press `Cmd+Shift+0` or `Alt+Shift+0` to visit the next sibling page.
- Press `Opt+Cmd+ArrowUp` or `Alt+Ctrl+ArrowUp` to focus the previous sibling at the same depth. Use `ArrowDown` for the next sibling. Descendants are skipped.
- Press `Cmd+O` or `Ctrl+O` to toggle completed visibility. Completing an item while completed items are hidden shows a toast with quick undo and show actions.

### Sidebar

- Press `Ctrl+L` or `Alt+L`, or click the sidebar buttons, to open or close the sidebar. Desktop open state persists in `localStorage` and `settings.sidebarOpen`.
- The collapsible **Starred** section appears above **Home** and hides when empty.
- Both starred pages and starred searches support hover rename (`Enter` saves; an empty value resets to default) and drag-and-drop reordering saved through `PATCH /api/starred/reorder`.
- Starred searches display a search icon, bold label or query, and the `in <Scope>` subtitle.
- Hovering any sidebar tree item reveals `+` (`sidebar-add-child`), which creates a child node without changing the zoomed root.
- Mirrored sidebar items carry `data-mirror="true"` and render a diamond indicator (`.sidebar-mirror-diamond`).

### Quick Jump and custom shortcuts

- Press `Cmd+K`, `Ctrl+K`, or `Ctrl+;` to open the 576 px Quick Jump modal (`quick-jump`).
- Quick Jump matches all placements and named starred searches, highlights matched text in `<b><u>`, and shows ancestor breadcrumbs.
- Starred items always sort first before result slicing, even when more than 25 nodes match.
- Custom text shortcuts persist in SQLite `shortcuts` with unique case-insensitive `code` values.
- Create a shortcut from the hover **Add Shortcut** button (`jumpto-add-shortcut`) inside Quick Jump, from `/shortcut`, or from `search-shortcut-button` when a search query is active.
- Typing a matching shortcut code places it first in Quick Jump. Pressing `Enter` navigates to that placement or applies that saved search.

### Multi-pane workspace

- Open a pane with `pane-split-button`, `Ctrl+R` (macOS), `Alt+R` (other OS), the row menu item **Open in new pane** (`row-menu-open-pane`), `Shift+Alt+Click` on `node-bullet`, or `Alt+Click` on a sidebar item or breadcrumb.
- Plain `Alt+Click` on `node-bullet` stays bound to multi-select toggle.
- Each pane keeps its own `rootId`, visit history, search query, `showCompleted`, breadcrumbs, and close button. Edits synchronize live across panes.
- Drag `pane-resizer` between panes to resize.
- Press `Ctrl+1` to `Ctrl+8` (or `Alt+1` to `Alt+8`) to focus pane 1 through 8. Add `Shift` to open the focused item in that pane.
- When only one pane is open, `main[data-testid="outliner-root"]` and `nav[data-testid="breadcrumbs"]` match the single-pane M1 contract.

## Keyboard, caret, outlining, and drag

### Caret transition matrix

| State | Key or action | Result |
| --- | --- | --- |
| Leaf at end | `Enter` | Runs `splitPlacement`, creates sibling below, focuses at offset `0` |
| Non-empty row at start or middle | `Enter` | Runs `splitPlacement`; prefix stays, suffix moves to sibling below |
| Expanded or collapsed parent at end | `Enter` | Keeps collapse state and creates sibling after the subtree |
| Typed row (`todo`, `numbered`, `h1` to `h3`, `paragraph`, `quote`, `divider`) | `Enter` | Non-empty `todo` and `numbered` create a sibling of the same type; empty typed row reverts to `list`; second `Enter` exits `quote` |
| Typed row at offset `0` | `Backspace` | Reverts row to `list` before merging |
| Non-empty row at offset `0` | `Backspace` | Runs `mergePlacement` into previous visible sibling with caret at join offset |
| Empty leaf at offset `0` | `Backspace` | Removes leaf and focuses previous visible placement |
| Empty parent with children at offset `0` | `Backspace` | Guarded to preserve children |
| Any row main text | `Shift+Enter` | Opens or focuses `NoteEditor`; second `Shift+Enter` returns to main text |
| Multi-line note or `code` block | `Enter` | Inserts a newline inside the note or code block |
| Multi-line note or `code` block | `ArrowUp` or `ArrowDown` | Moves across visual lines first, then exits to the adjacent visible row |
| Single or multi-selected rows | `Tab` or `Shift+Tab` | Indents or outdents through `movePlacement` |
| Single or multi-selected rows | `Cmd+Shift+Up/Down` or `Alt+Shift+Up/Down` | Reorders rows among siblings in one undo step |
| Any row | `Cmd+Enter` or `Ctrl+Enter` | Toggles `completedAt` |
| Any row | `Cmd+Shift+D` or `Ctrl+Shift+D` | Runs `duplicatePlacement` |
| Any row or multi-selection | `Ctrl+Cmd+M` or `Alt+Ctrl+M` | Opens `MovePickerModal` with fuzzy path search and **Top** or **Bottom** placement |
| Outline editor | `Cmd+A` or `Ctrl+A` | First press selects node text; second press selects visible rows |
| Any editor | `isComposing` or `keyCode === 229` | Suppresses structural commands |
| Any | `Cmd+Z` or `Cmd+Shift+Z` | Runs transactional undo or redo and restores cursor |

### Drag and drop

- Pointer drag on handles or bullets supports `before`, `inside`, and `after` drop positions.
- Moving horizontally by `28` px indents or outdents the drop target.
- Hovering a collapsed row for 500 ms expands it during drag.
- Rows can drop onto sidebar items and breadcrumbs.
- Holding `Shift` while dropping creates a live mirror instead of moving.
- Cycles across edges or mirrors roll back with HTTP `400`.

### Multi-node selection and sorting

- Select multiple rows with `Alt+Click` on `node-bullet`, `Shift+Click` for a range, `Shift+ArrowUp/Down`, margin drag-select, or two-step `Cmd+A`.
- Selected rows highlight in `#C1E1F2` and show a floating menu with **Complete**, **Indent**, **Outdent**, **Duplicate**, **Expand all**, **Collapse all**, **Mirror**, **Export**, **Delete**, formatting toggles, and type switches.
- Sort children from the row menu, More menu, or `/sort` using `az`, `za`, `date`, `incomplete`, `created`, or `updated`. Sorting updates both `placements.rank` and `child_edges.rank` safely across mirrors.

## Node types and slash commands

LoomTree supports 11 `layoutMode` values:

| Mode | Shortcut | Slash command | Markdown prefix | Behavior |
| --- | --- | --- | --- | --- |
| `list` | `Opt+Cmd+0` | `/bullet` | `- ` or `* ` | Standard bullet row |
| `numbered` | `Opt+Cmd+9` | `/numbered` | `1. ` | Dynamic contiguous indices per parent (`computeNumberedIndices`), reset by non-numbered siblings |
| `todo` | `Opt+Cmd+8` | `/todo` | `[] ` or `[ ] ` | Checkbox item distinct from regular bullets in `is:todo` |
| `h1`, `h2`, `h3` | `Opt+Cmd+1`, `2`, `3` | `/h1`, `/h2`, `/h3` | `# `, `## `, `### ` | Heading typography with hover bullets |
| `paragraph` | `Opt+Cmd+4` | `/paragraph` | None | Body paragraph with hover bullet |
| `quote` | `Opt+Cmd+7` | `/quote` | `> ` | Left-bordered blockquote; double `Enter` exits |
| `divider` | None | `/divider` | `---` | Horizontal rule with optional title |
| `code` | `Opt+Cmd+6` | `/code` | Triple backticks | Monospace block with line numbers, syntax highlighting (`Auto` + 16 languages persisted via `codeLanguage`), gutter region & whole-block folding, header Copy button, search highlights, multi-select combine, and slash revert line-split |
| `board` | None | `/board` | None | Kanban board projection |

Typing `/` at the start of a line or after whitespace opens the filterable slash menu (24 commands): `/complete`, `/bullet`, `/numbered`, `/todo`, `/h1`, `/h2`, `/h3`, `/paragraph`, `/quote`, `/divider`, `/link`, `/move`, `/duplicate`, `/template`, `/shortcut`, `/sort`, `/board`, `/code`, `/date`, `/note`, `/upload`, `/mirror`, `/tags`, and `/delete`.

## Rich text, colors, live Markdown, notes, and paste

- `SelectionToolbar` provides Bold, Italic, Underline, Strikethrough (`Cmd+Shift+X`), Inline Code, External Link, node-type controls, and a 10-color text and highlight picker.
- Press `Cmd+Shift+H` or `Ctrl+Shift+H` to apply the last-used highlight color.
- Palette colors are `red`, `orange`, `yellow`, `green`, `teal`, `sky`, `blue`, `purple`, `pink`, and `gray`.
- Live inline Markdown converts `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, and `[label](url)`.
- `NoteEditor` and `EditablePageHeading` support inline marks, `SelectionToolbar`, clickable external links, `[[` internal links, `#` and `@` autocomplete, `!!` date tags in notes, and left-aligned tag color hover triggers.
- External URLs auto-link on Space or paste. `GET /api/link-title` fetches page titles asynchronously, including YouTube watch pages through a 1.5 MB streaming head cap.
- Clicking the edit button beside `a.external-link` opens `LinkPopover` to edit text, edit URL, or unlink in one undo step.
- `src/editor/pasteParser.ts` converts pasted HTML and Markdown (headings, todos, numbered lists, quotes, dividers, fenced code blocks, nested indentation, and inline marks) into one atomic undoable `batch`.

## Files, images, and PDF viewer

- Upload files through the row menu **Upload file** action, `/upload`, drag-and-drop onto a row center, drop-between-bullets on a row edge (creates a sibling node with the attachment), or clipboard image paste.
- Files store in the DB-adjacent `uploads/` directory. Maximum upload size is 25 MB. Uploads display `upload-progress` and return a clear error above 25 MB.
- Attachment uploads, updates, and deletes support undo and redo.
- Images render inside `.image-viewer` using the configured default width (`big` is `480` px; `small` is `200` px). Users can drag the resize handle, open **Settings** from the image menu, or open the full-screen lightbox (`rgba(0,0,0,0.8)`).
- PDFs render a cover preview card (`pdf-preview-card`) that opens a full-screen scrollable viewer modal (`pdf-viewer-modal`) embedding `/api/attachments/{id}/file?inline=1`. The backend verifies `%PDF-` magic bytes and sends `X-Content-Type-Options: nosniff`.
- Import & Export provides **Download all files (.zip)** (`export-attachments-zip`) linked to `GET /api/attachments/export.zip`.

## Kanban boards

- Nodes with `layoutMode` set to `board` render as boards both zoomed and inline in list view. Home can also toggle to board mode through `settings.homeLayoutMode`.
- Direct children render as columns (default width `310` px). Grandchildren render as cards.
- Drag columns to reorder with a vertical drop bar (`board-drop-bar`). Drag cards within or across columns.
- Drag `board-column-resizer` to resize a column (`180` to `800` px in UI; `40` to `2400` px on backend). Double-click resets the width. Widths persist in `nodes.column_width` and OPML `_loomtree_column_width` and undo in one step.
- Right-side hover bullets appear on columns and cards for zoom on click and drag on move.
- Dragging near the left or right edge of `.board` engages horizontal auto-scroll.
- Empty column titles display the CSS placeholder `Untitled` while keeping `node-content` text empty.

## Search and operators

Search is shared between the frontend (`src/search.ts`) and core (`core/workspaceMeta.ts`). It keeps matching placements and ancestor paths, filters cards inside inline boards, syncs `?q=` in the URL, and displays a bottom match summary pill. When zoomed into a section with an active query, **Search everywhere** (`search-everywhere-button`) jumps to Home while keeping the query. Press `Cmd+F` or `Ctrl+F` to focus search. Press `Escape` once to close suggestions and again to clear and blur.

| Category | Syntax |
| --- | --- |
| Text | Word-prefix matching by default; `"exact phrase"` matches literal substring |
| Logic | Space joins with AND; uppercase `OR` joins with OR; `-term` excludes; `>` matches ancestor-to-descendant chains |
| Tags | `#tag` and `@mention` (Unicode and emoji, full token, case-insensitive) |
| Types | `is:complete`, `is:completed`, `is:incomplete`, `is:todo` (only `layoutMode` equal to `todo`), `is:numbered`, `is:number`, `is:h1`, `is:h2`, `is:h3`, `is:heading`, `is:paragraph`, `is:p`, `is:quote`, `is:blockquote`, `is:divider`, `is:code`, `is:code-block`, `is:board`, `is:bullet`, `is:list`, `is:mirror`, `is:mirrored`, `is:backlinks`, `is:backlink` |
| Content | `has:note`, `has:file`, `has:attachment`, `has:image`, `has:date`, `has:link`, `has:video`, `in:note:<term>`, `in:backlink:<term>`, bare `in:backlink`, bare `has:backlink` |
| Styling | `text:<style or color or any>`, `highlight:<color or any>`, `color:<color or any>` (checks text color, highlight, and tag color) |
| Timestamps | `created:<tf>`, `changed:<tf>`, `last-changed:<tf>`, `completed:<tf>` using `1h`, `24h`, `7d`, `2w`, `1m`, `1y`, `today`, `yesterday`, `this-week`, `last-week`, or `this-month` |
| Dates | `date:`, `date-before:`, `date-after:`, `day-of-week:`, months, weekdays, years, ranges, `today`, `tomorrow`, `yesterday`, `this week`, `next week`, and `last week` (respects `settings.weekStart`) |

Every operator accepts a leading `-` for negation. The filter popover groups **Status**, **Contains**, **Item type**, **Colors**, **Dates**, and **Activity**.

## Tags, dates, links, mirrors, and templates

### Tags and mentions

- `#tag` and `@mention` render outside `node-content` with a non-underlined sigil (`#` or `@`), an underlined body, neutral weight, muted color, and `#FFFF99` highlight when matched by search.
- Hovering a tag reveals the left-aligned color trigger (`tag-color-trigger`) in both titles and notes.
- Clicking a tag appends it to the active query, or removes it if already active.
- Autocomplete opens immediately on bare `#` or `@`, sorted by usage count descending, then alphabetically.
- **Tag Manager** (`tag-manager-modal`, opened from More menu **Manage tags** or `/tags`) lists tags and mentions with counts, color swatches, filter links, and atomic one-step undoable global rename (`renameTag`). Rename migrates `tag_colors` and remaps UTF-16 marks across `text` and `note`.

### Date tags, time, and Found Dates

- Open the viewport-aware `DatePickerPopover` with `!!`, `/date`, or by clicking an existing date tag.
- Presets include **Today**, **Tomorrow**, **Yesterday**, and **No date**.
- Optional time input (`date-picker-time-input`) sets `HH:MM`. **Time Format** (`24h` or `12h`) reformats timed date marks live without changing date-only `YYYY-MM-DD` defaults.
- **Date Format** offers `YYYY-MM-DD` (default), `MMM D, YYYY`, `ddd, MMM D, YYYY`, `MM/DD/YYYY`, and `DD/MM/YYYY` with live reformatting.
- **Week Start** switches weekday headers, relative week expressions, and search between `sunday` and `monday`.
- **Found Dates** lists live dated nodes fetched from `GET /api/dates/found`.
- Inline date phrases support autocomplete and accept on `Enter`. Date tags also work inside `NoteEditor`.
- `Alt+Click` filters search to that date. `Cmd+Click` (macOS) or `Ctrl+Click` / `Alt+Click` (other OS) removes the date tag.

### Plan with Calendar (Daily Notes)

- A dedicated `📆 Calendar` root node organizes daily notes chronologically (default **Year → Month → Day**, configurable via **Calendar Layout** with **Year**, **Month**, and **Week** checkboxes plus migration of loose dated bullets moved under `📆 Calendar`).
- Jump directly to **Today** via the top bar calendar icon (`calendar-today-button`), the pinned left sidebar **Today** button (`sidebar-today-button`, which also accepts dragged items), or `Ctrl+T` (macOS) / `Alt+T` (Windows/Linux).
- Zoomed calendar pages show `CalendarBar` with previous/next arrows, a mini-calendar popover (`Type date` jump input, `Today` / `Tomorrow` / `Next week` shortcuts, month grid, **Found Dates** toggle, **Friendly day names** toggle, and **Calendar Layout** entry), and a scrollable horizontal day/month strip supporting drag-and-drop onto any day pill.
- **Friendly day names** prepends `Today,`, `Tomorrow,`, or `Yesterday,` beside the zoomed date pill heading.
- **Dots on the Calendar** mark days whose Calendar node contains child bullets or was opened while containing Found Dates.
- **Found Dates** renders a collapsible section below a daily note's `+` button, grouping externally date-tagged bullets by parent breadcrumb with one-click **Move here** and drag-and-drop into the daily note or day strip.
- Move single or multi-selected bullets into any calendar day via `/Move to today`, `/Move to tomorrow`, `/Move to next week`, `/Move to date…` (slash menu, 3-dots menu, or multi-select menu) with a confirmation toast offering **View** and **Undo**.

### Internal links, backlinks, and deep links

- Typing `[[` inserts `[[]]` and opens the 480 px **LINK TO** picker with `<b><u>` highlights, breadcrumbs, last-linked parent memory, `+ New "<query>" in: <Parent>`, and `New "<query>" in...`.
- Selected internal links render without brackets, stay visible and clickable while focused, and zoom on click.
- **Copy internal link** copies a same-origin URL. Pasting an internal URL resolves the target title (or wraps selected text) and creates a `reference` mark and backlink.
- Backlinks index both `text` and `note`. They render in expandable `N Backlink` or `N Backlinks` sections (collapsed in list view, expanded when zoomed) with clickable ancestor breadcrumbs and inline source editing.
- Deep links using `onelist://node/<placementId>` and `workflowy://#/<placementId>` are allowlisted, auto-linkified, and navigate inside the app on click.

### Mirrors

- Create mirrors through inline `((` (**MIRROR FROM** picker), row menu **Create mirror**, **Copy mirror** (with green toast and paste-mirror on `Cmd+V`), `Shift+Drag`, or multi-select **Mirror**.
- Remove mirrors with **Detach mirror** (deep-copy subtree), **Remove occurrence** (`location`), or **Delete all mirrors** (`allMirrors` with confirmation dialog).
- Only mirror-root placements show a diamond bullet; materialized children stay standard bullets.
- Mirror banners include **See them** to open `MirrorLocationsModal` with numbered breadcrumbs, a `source` badge, jump navigation, and delete-all. Zoomed mirror headers show `zoomed-mirror-badge`.

### Templates

- Tag any node with `#template` directly or from the row menu.
- Collapsed `#template` nodes display a **+ New** instantiate button (`template-instantiate-button`). Typing `/template` opens `TemplatePickerModal`.
- Instantiation clones the subtree, strips `#template`, expands the copy, and expands six variables: `{{today}}` (inserts a `date` mark), `{{now}}`, `{{user_name}}`, `{{user_email}}`, `{{user_mention}}`, and `{{user_initials}}`. The entire instantiation undoes in one step.

## Interchange, settings, PWA, and extensibility

- Open **Import & Export** from the More menu or from row and multi-select **Export** actions.
- Export supports full workspace or scoped `placementId` / `placementIds` in `opml` (lossless native `_loomtree_*` and `_loomtree_column_width`), `markdown`, `plain`, and `html` with live preview, copy, download, and bulk attachments ZIP export.
- Import supports `append` (default when items exist) and `clean` replace modes for `opml`, `markdown`, and `plain`.
- **Settings** stores theme, font, density, date format, week start, time format, default image thumbnail size, and template profile fields.
- `public/manifest.webmanifest` configures standalone PWA install and Web Share Target (`?share_title=`, `?share_text=`, `?share_url=`). On launch with share query parameters, the app creates a root node and strips the query parameters. A Quick Add button (`mobile-quick-add`) adds and focuses a new root node.
- External tools can use the `/api/v1` REST API (with optional Bearer `ONELIST_API_KEY`) or the local stdio MCP server in `server/mcp.ts` (`npm run mcp`).
