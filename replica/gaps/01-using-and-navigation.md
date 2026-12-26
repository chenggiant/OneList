# Gap Specification 01 — Using Workflowy & Navigation

> **Scope**: Official Workflowy documentation (8 pages) + all embedded YouTube videos for **Using Workflowy & Navigation**, audited against the current OneList (`loomtree`) local-first codebase (`src/`, `backend/`, `tests/`).
>
> **Cross-reference**: Keyboard shortcuts referenced by the *Navigate around* video and *Panes* doc were verified against the official [Keyboard shortcuts](https://community.workflowy.com/t/keyboard-shortcuts/1686) reference.
>
> **M1 DOM & Browser-Test Contract Invariants** (`AGENTS.md`): Any implementation closing these gaps MUST preserve `main[data-testid="outliner-root"][data-root-placement-id]`, `nav[data-testid="breadcrumbs"]`, `a[data-testid="breadcrumb-item"][data-placement-id]`, `data-testid="node-row"` (`data-placement-id`, `data-node-id`, `data-depth`, `data-collapsed`), `node-toggle`, `node-bullet`, uncontrolled `div[data-testid="node-content"][contenteditable="true"][role="textbox"]`, Focus/Selection Manager restoration, and IME guards (`event.isComposing || event.keyCode === 229`).

---

## 1. Topic Coverage & Video Index

| # | Topic | Official Doc URL | Embedded Video (URL + Title + Transcript Status) | Local Status |
|---|---|---|---|---|
| 1 | **Get started** | https://community.workflowy.com/t/get-started/1650 | https://www.youtube.com/watch?v=78Hh09vvBd8 — **"The Basics of Workflowy"** (7m14s, 10 chapters; **Full English transcript & chapters extracted**) | `Partial` |
| 2 | **Mobile and desktop apps** | https://community.workflowy.com/t/mobile-and-desktop-apps/1651 | No embedded video | `Out-of-Scope-Web` *(PWA/mobile-web enhancements `Partial`)* |
| 3 | **Integrate other apps** | https://community.workflowy.com/t/integrate-other-apps/1652 | No embedded video | `Partial` *(SaaS connectors `Out-of-Scope-Web`; Local API/MCP `Missing`)* |
| 4 | **Navigate around** | https://community.workflowy.com/t/navigate-around/1653 | https://www.youtube.com/watch?v=-7UbkGQ9KxI — **"Help - Navigate Around"** (1m41s, no chapters; **Full English transcript extracted**) | `Partial` |
| 5 | **Sidebar** | https://community.workflowy.com/t/sidebar/1654 | No embedded video *(3 official GIFs: `open-sidebar`, `new-node-from-sidebar`, `moving-using-sidebar`)* | `Partial` |
| 6 | **Star nodes and searches** | https://community.workflowy.com/t/star-nodes-and-searches/1655 | No embedded video *(3 official GIFs: `starring-star-a-search`, `search-custom-name`, `starring-unstar`)* | `Partial` |
| 7 | **JumpTo** | https://community.workflowy.com/t/jumpto/1649 | No embedded video *(3 official GIFs: `shortcuts-1`, `shortcuts-2`, `shortcuts-3`)* | `Partial` |
| 8 | **Panes** | https://community.workflowy.com/t/panes/1656 | No embedded video | `Missing` |

### Summary of Gap Counts by Priority

- **P0**: 2 (`GAP-01-01`, `GAP-01-02`)
- **P1**: 10 (`GAP-01-03` – `GAP-01-12`)
- **P2**: 5 (`GAP-01-13` – `GAP-01-17`)
- **Out-of-Scope**: 2 (`GAP-01-18`, `GAP-01-19`)
- **Total**: 19

---

## 2. Per-Topic Deep Spec & Comparison

### Topic 1: Get started (`1650`)
- **Doc**: https://community.workflowy.com/t/get-started/1650
- **Video**: [The Basics of Workflowy](https://www.youtube.com/watch?v=78Hh09vvBd8) (434s; 10 chapters: `00:00` Intro, `00:20` Indenting/Outdenting, `01:28` Zooming/Breadcrumbs, `02:41` Moving & Nesting, `03:55` Formatting & Headings, `04:34` Search, `05:11` Bullet Menu, `05:49` Slash Menu, `06:25` Settings & Customization, `07:00` Help/Learn)

| Behavior / Control / Shortcut | Workflowy Spec (Doc + Video) | Current OneList Behavior | Status |
|---|---|---|---|
| Single infinite document, auto-save | One outline, no folders/files, automatic persistence without a Save button (doc; video `00:20`). | Single rooted DAG workspace (`rootPlacementId = 'home'`), auto-persisted to SQLite via `POST /api/commands` (`src/main.tsx`, `backend/app.py`). | `Parity` |
| Create & split bullets (`Enter`) + multi-line paste (`Cmd/Ctrl+V`) | `Enter` creates/splits bullets; pasting multi-line/indented text creates individual & nested bullets (video `00:07–00:19`, `00:40–00:46`). | `rowCommand` (`src/main.tsx:3912–3989`), `parsePastedLines` (`src/editor/PlainTextEditor.tsx:25–43`), `handlePasteLines` (`src/main.tsx:2495–2570`), verified in `tests/e2e/workflowy-basics.spec.ts`. | `Parity` |
| Indent (`Tab`) / Outdent (`Shift+Tab`) & multi-select drag | Single-bullet and multi-bullet drag-selection indent/outdent (video `00:48–01:27`). | `rowCommand` (`src/main.tsx:3990–4012`), `batchIndentSelected` / `batchOutdentSelected` (`src/main.tsx:2652–2737`), pointer drag-select in `src/main.tsx`. | `Parity` |
| Zoom in by bullet click, breadcrumbs, Home icon, collapse triangle | Click bullet to zoom; breadcrumb bar shows Home icon + ancestor path; click any crumb to zoom out; triangle hides/shows children (doc; video `01:28–02:40`). | `NodeRow.tsx:414–449`, breadcrumbs at `src/main.tsx:4580–4605`. | `Parity` |
| Dragging bullet to move & nest subtree | Drag bullet point to move node + all descendants; horizontal drop line shifts right when dragging horizontally right to nest inside target (video `02:53–03:54`). | `startBulletDrag` (`src/main.tsx:2572–2593`) + `findDropTarget` (`src/drag.tsx:108–120`) move subtrees via bullet drag, but determine `before`/`inside`/`after` solely from vertical band ratios (`<0.28`, middle, `>0.72`) without horizontal-X nesting or indented drop-bar feedback. | `Partial` (`GAP-01-11`) |
| Floating text formatting widget | Highlight text -> toolbar with Heading, Paragraph (hides bullet), Bold, Italic, Underline, Strikethrough, Inline Code, Link, **Text color & Highlight color** (video `03:55–04:33`). | `SelectionToolbar.tsx:222–304` only exposes Bold, Italic, Underline, Inline Code, and Link. No Heading/Paragraph switcher, no Strikethrough, no Text/Highlight color picker. | `Partial` (`GAP-01-14`) |
| Live real-time search & edit-in-place | Search filters in real time across account (or zoomed root), highlights matches, allows editing/adding inside search results, click tag to filter, star search (doc; video `04:34–05:10`). | `SearchControls.tsx`, `search.ts`, `keepPlacementIds` (`src/main.tsx:788–793`), tag click filtering, search starring. | `Parity` |
| Bullet hover menu | Hover item -> menu button: Turn into (Kanban board, Heading, Todo, etc.), Complete, Add date, Move to, Upload file, Share, Mirror, Delete (video `05:11–05:48`). | `NodeRow.tsx:480–660` has Done, Note, Move, File, Turn into (Bullet/Board/Code), Copy internal link, Create mirror, Detach/Remove/Delete. Missing Heading/Todo/Paragraph turn-into types, Add Date action, Open in Pane, and Share. | `Partial` (`GAP-01-14`, `GAP-01-09`) |
| Slash command menu (`/`) | Typing `/` after space or start of line opens filterable action/format menu; arrow keys + Enter execute commands like `/move` (video `05:49–06:24`). | `slashQuery` (`PlainTextEditor.tsx:104–111`), `slashCommandsFor` (`ProductivityModals.tsx:523–615`) has 10 commands (`complete`, `link`, `move`, `board`, `codeBlock`, `date`, `note`, `upload`, `mirror`, `delete`). Missing `/shortcut` (`GAP-01-08`) and node-type slash commands. | `Partial` (`GAP-01-08`) |
| Top-right More (`⋮`) menu & Settings | Top-right More menu -> **Settings** (appearance/theme, font, styling options, Workflowy Labs toggles, account) + Help/Learn links (video `06:25–07:07`). | `Interchange.tsx:300–310` wires the `moreVertical` (`⋮`) button directly to `InterchangeDialog` (Import/Export only). No More menu, no Settings dialog, no theme/font customization. | `Missing` (`GAP-01-12`) |

---

### Topic 2: Mobile and desktop apps (`1651`)
- **Doc**: https://community.workflowy.com/t/mobile-and-desktop-apps/1651
- **Video**: No embedded video.

| Behavior / Control / Shortcut | Workflowy Spec (Doc) | Current OneList Behavior | Status |
|---|---|---|---|
| Web responsive layout | Usable on web browsers across desktop, tablet, and phone screens. | Responsive CSS media queries at `max-width: 1050px` and `max-width: 760px` (`src/style.css:1122–1204`, `src/features.css:1089–1110`), sidebar overlay backdrop on mobile, `hover: none` rules. | `Partial` |
| Installable standalone window & mobile web integration (PWA) | Standalone window on macOS/Windows/Linux and home-screen install + Share-To on mobile. | `index.html:1–18` has viewport + inline SVG favicon only; no `manifest.webmanifest`, no `apple-mobile-web-app-capable`, no `theme-color`, no service worker, no `share_target`, no mobile page menu ("Add to Starred" mentioned in Topic 6) or web Quick-Capture dialog. | `Missing` (`GAP-01-15`) |
| Native desktop apps (macOS/Windows/Linux), OS global Quick Capture, Desktop MCP | Native downloadable installers (`workflowy.com/downloads`), OS-wide hotkey outside browser, Desktop MCP. | Local FastAPI + Vite web app only (no Electron/Tauri binary; local MCP server tracked separately in `GAP-01-17`). | `Out-of-Scope-Web` (`GAP-01-18`) |
| Native iOS & Android apps, Siri/Apple Shortcuts, Action Button, Android widgets, multi-device cloud sync | App Store / Google Play apps, OS widgets/shortcuts, multi-device cloud sync. | Local single-user SQLite web app; no cloud auth/sync or native mobile binaries. | `Out-of-Scope-Web` (`GAP-01-18`) |

---

### Topic 3: Integrate other apps (`1652`)
- **Doc**: https://community.workflowy.com/t/integrate-other-apps/1652
- **Video**: No embedded video.

| Behavior / Control / Shortcut | Workflowy Spec (Doc) | Current OneList Behavior | Status |
|---|---|---|---|
| Public REST API & API key for custom apps/scripts/AI agents | Documented REST API (`workflowy.com/api-reference/`) with API key auth to read/search/create/update/move/complete/delete nodes cleanly. | Internal FastAPI routes (`backend/app.py:1158–1675`) expose `/api/workspace`, `/api/search`, `/api/commands`, `/api/import/*`, `/api/export/*`, `/api/starred`, `/api/attachments`. `/api/commands` requires internal `placementId` + fractional `rank` strings; `/docs` and `/openapi.json` are disabled when `APP_ENV=production` (`backend/app.py:1096–1102`); no high-level `/api/v1/nodes` CRUD API or bearer API key management. | `Partial` (`GAP-01-16`) |
| Local MCP server for AI tools | Workflowy Desktop MCP allows local AI assistants to read, search, navigate, and update the outline. | No MCP server exists in `backend/` or `scripts/`. | `Missing` (`GAP-01-17`) |
| Ready-made third-party & SaaS integrations (Readwise, Kindle, Google Calendar, Zapier, Web Clipper, Third-party directory) | OAuth sync connectors, browser Web Clipper extension, Zapier integration. | Not implemented; only OPML and plain-text import/export (`src/Interchange.tsx`, `backend/interchange.py`). | `Out-of-Scope-Web` (`GAP-01-19`) |

---

### Topic 4: Navigate around (`1653`)
- **Doc**: https://community.workflowy.com/t/navigate-around/1653
- **Video**: [Help - Navigate Around](https://www.youtube.com/watch?v=-7UbkGQ9KxI) (101s; full English transcript extracted)
- **Shortcut cross-reference**: [Keyboard shortcuts](https://community.workflowy.com/t/keyboard-shortcuts/1686)

| Behavior / Control / Shortcut | Workflowy Spec (Doc + Video + `1686`) | Current OneList Behavior | Status |
|---|---|---|---|
| Zoom in by clicking bullet (not arrow) | Click bullet fills view with node + descendants; everything outside hides (doc; video `00:38–00:46`). | `NodeRow.tsx:427–449` calls `onZoom(placement.id)` -> `go(placementId)` (`src/main.tsx:1555–1576`), updating `#/<placementId>`. | `Parity` |
| Breadcrumbs & Home | Breadcrumbs at top show ancestor trail; click any parent or Home to zoom out (doc; video `00:51–00:55`). | `nav[data-testid="breadcrumbs"]` (`src/main.tsx:4580–4605`) renders Home icon + `path(effectiveWorkspace, root)` links. | `Parity` |
| Header **Back and Forward** navigation history buttons | Video `00:51–00:55`: breadcrumbs bar lets you go **back and forwards** across visited locations (also `panes` doc: "Use the pane's back and forward buttons to revisit locations"). | `src/main.tsx:4568–4579` has ONLY a `Back` button whose `onClick` does `go(rootPlacement?.parentPlacementId ?? workspace.rootPlacementId)` — i.e., **Zoom Up to Parent**, NOT Back in history! There is **no Forward button** and no history stack index tracking. | `Missing` (`GAP-01-01`) |
| Expand / collapse via click arrow | Arrow beside bullet with children collapses/expands branch without deleting/archiving (doc; video `00:28–00:32`). | `button[data-testid="node-toggle"]` (`NodeRow.tsx:414–424`) dispatches `setCollapsed`. | `Parity` |
| Expand / collapse via **keyboard** | Video `01:21–01:33`: "expanding and collapsing, zooming out, zooming in, all just using your keyboard." Official shortcuts (`1686`): Expand `Cmd+↓` / `Ctrl+↓`, Collapse `Cmd+↑` / `Ctrl+↑`, Toggle `Ctrl+Space`. | **Not implemented.** `src/main.tsx` has zero keyboard bindings for `setCollapsed`. | `Missing` (`GAP-01-02`) |
| Zoom in / out via **keyboard** | Official shortcuts (`1686`): Zoom in `Cmd+.` (Mac) / `Alt+.` (Win/Linux); Zoom out `Cmd+,` (Mac) / `Alt+,` (Win/Linux). | `src/main.tsx:3794–3805` ONLY binds `Alt+ArrowRight` (zoom in) and `Alt+ArrowLeft` (zoom out). Official `Cmd+.` / `Cmd+,` and `Alt+.` / `Alt+,` do nothing. | `Partial` (`GAP-01-02`) |
| Move item up / down via keyboard | Official (`1686`): `Cmd+Shift+↑/↓` (Mac), `Alt+Shift+↑/↓` (Win/Linux). Video `01:22–01:26`. | `src/main.tsx:3773–3792` only checks `event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey`; `Cmd+Shift+↑/↓` on macOS does nothing. | `Partial` (`GAP-01-02`) |
| Navigate Home / Sibling pages / Focus sibling via keyboard | Official (`1686`): Home `Cmd+'`/`Ctrl+'`; Prev/Next sibling page `Cmd+Shift+9/0` (Mac) / `Alt+Shift+9/0` (Win) / `Ctrl+Shift+9/0` (Linux); Focus prev/next sibling `Opt+Cmd+↑/↓` / `Alt+Ctrl+↑/↓`. | **Not implemented** anywhere in `src/main.tsx`. | `Missing` (`GAP-01-02`, `GAP-01-13`) |
| Show/hide completed shortcut | Official (`1686`): `Cmd+O` (Mac) / `Ctrl+O` (Win/Linux). | Only clickable button `completed-visibility-toggle` (`SearchControls.tsx:440–450`); no keyboard shortcut. | `Missing` (`GAP-01-02`) |

---

### Topic 5: Sidebar (`1654`)
- **Doc**: https://community.workflowy.com/t/sidebar/1654
- **Video**: No embedded video (3 animated GIFs: `open-sidebar.gif`, `new-node-from-sidebar.gif`, `moving-using-sidebar.gif`).

| Behavior / Control / Shortcut | Workflowy Spec (Doc + GIFs + `1686`) | Current OneList Behavior | Status |
|---|---|---|---|
| Open / close sidebar button | Top-left menu button opens sidebar; top-right arrow inside sidebar closes it (`open-sidebar.gif`). | `src/main.tsx:4392–4400` (`Close sidebar`) and `4559–4567` (`Open sidebar`). | `Parity` |
| Toggle sidebar keyboard shortcut & state persistence | Official (`1686`): `Ctrl+L` (Mac) / `Alt+L` (Win/Linux). Desktop sidebar open/closed state persists across reloads. | `sidebarOpen` initialized to `useState(false)` (`src/main.tsx:668`) with no `localStorage` persistence and no keyboard shortcut. | `Missing` (`GAP-01-03`) |
| Starred section in sidebar | Expandable **Starred** section showing saved nodes & searches; click zooms node or reruns search. | `src/main.tsx:4403–4515` (`data-testid="sidebar-starred"`). | `Parity` |
| Home section & independent tree navigation | Expandable **Home** section showing full outline tree; expand/collapse nodes independently; click node to zoom; click **Home** to go to root. | `src/main.tsx:4312–4376, 4517–4540` (`renderSidebarTree`, `sidebarExpanded` set). | `Parity` |
| **Create a node from the sidebar** | Hover over ANY parent in the sidebar -> click **`+` button** -> enter new node's text inline without leaving current page (`new-node-from-sidebar.gif`). | **Not implemented.** `renderSidebarTree` (`src/main.tsx:4312–4376`) renders only collapse toggle + link. Footer only has a static `+ New node` button adding an empty child at root (`src/main.tsx:4541–4549`). | `Missing` (`GAP-01-04`) |
| **Drag from page to sidebar / reorder within sidebar** | Drag a node from current page onto a sidebar destination to move it there; drag nodes within the sidebar to reorganize them (`moving-using-sidebar.gif`). | **Not implemented.** Sidebar nodes have no `data-drag-kind`, no pointer-drag source handler, and `findDropTarget` (`src/drag.tsx:108–135`) only recognizes `row`, `card`, and `column`. | `Missing` (`GAP-01-05`) |
| **`Shift+Drag` to create a live mirror** | Hold `Shift` while dragging a node onto a sidebar destination (or outline target) to create a live mirror instead of moving (`moving-using-sidebar.gif`). | **Not implemented.** `beginPointerDrag` (`src/drag.tsx:137–296`) ignores `moveEvent.shiftKey` / `upEvent.shiftKey` and always executes `movePlacement`. | `Missing` (`GAP-01-05`) |

---

### Topic 6: Star nodes and searches (`1655`)
- **Doc**: https://community.workflowy.com/t/star-nodes-and-searches/1655
- **Video**: No embedded video (3 animated GIFs: `starring-star-a-search.gif`, `search-custom-name.gif`, `starring-unstar.gif`).

| Behavior / Control / Shortcut | Workflowy Spec (Doc + GIFs + `1686`) | Current OneList Behavior | Status |
|---|---|---|---|
| Star a node (header star button) | Zoom into node -> click star button in header bar; saves location to Starred section in sidebar. | `star-page-button` (`src/main.tsx:4631–4642`) -> `toggleStarPage` (`src/main.tsx:1979–1997`) -> `POST/DELETE /api/starred` (`backend/app.py:1559–1609`). | `Parity` |
| Star current page shortcut | Official (`1686`): `Cmd+Shift+8` (Mac) / `Ctrl+Shift+8` (Win/Linux). | Not bound in `src/main.tsx`. | `Missing` (`GAP-01-02`) |
| Star a node on mobile | Open page menu on mobile -> select **Add to Starred**. | No dedicated mobile page menu (header wraps `star-page-button` onto second toolbar row on `<760px`). | `Partial` (`GAP-01-15`) |
| Star a search | Run search -> click star button in search bar (`starring-star-a-search.gif`); saves query + scope. | `star-search-button` (`SearchControls.tsx:397–410`) -> `toggleStarSearch` (`src/main.tsx:1999–2019`). | `Parity` |
| Rename a starred entry | Open sidebar -> expand Starred -> hover entry -> click edit button -> enter new name -> Enter (`search-custom-name.gif`); searchable by custom name in JumpTo. | `src/main.tsx:4479–4493` ONLY renders `starred-rename-button` when `isSearch` is true (cannot rename starred pages in UI even though `PATCH /api/starred/{id}` supports both). Also `QuickJumpModal` (`ProductivityModals.tsx:177–194`) ignores `star.label` when searching pages. | `Partial` (`GAP-01-07`) |
| **Reorder starred entries** | Drag starred entries within the sidebar to arrange them in a custom order. | **Not implemented.** `starred_items` table (`backend/migration.py:130–137`) has no `rank` column; `GET /api/starred` sorts by `created_at, id` (`backend/app.py:1553–1556`); no reorder API or drag-and-drop UI. | `Missing` (`GAP-01-06`) |
| Remove a star | Click active star button again OR hover entry in sidebar and click star/remove button; does not delete node or content (`starring-unstar.gif`). | Active star button toggles off; sidebar hover shows `starred-remove-button` (`src/main.tsx:4495–4508`, uses `close` `×` icon instead of star icon, safely deletes only the star record). | `Parity` |

---

### Topic 7: JumpTo (`1649`)
- **Doc**: https://community.workflowy.com/t/jumpto/1649
- **Video**: No embedded video (3 animated GIFs: `shortcuts-1.gif`, `shortcuts-2.gif`, `shortcuts-3.gif`).

| Behavior / Control / Shortcut | Workflowy Spec (Doc + GIFs + `1686`) | Current OneList Behavior | Status |
|---|---|---|---|
| Open JumpTo (`Cmd+K`/`Ctrl+K`, `Cmd+;`/`Ctrl+;`) | Opens JumpTo modal; when text is selected inside a node, `Cmd/Ctrl+K` links text instead. | `src/main.tsx:1431–1455` handles `Cmd/Ctrl+K` (and link delegation when text is selected) and `Ctrl+;`, **but excludes `Cmd+;` on macOS** (`event.ctrlKey && !event.metaKey && event.key === ';'`). | `Partial` (`GAP-01-02`) |
| Search by node name; starred nodes & searches appear first | Typing filters nodes & starred searches; starred items always rank first; Enter jumps to node or reruns search. | `QuickJumpModal` (`ProductivityModals.tsx:100–329`) works for basic substring search, **but has a ranking bug**: line 191 (`if (matchedPages.length >= 25) break`) truncates BEFORE sorting starred pages to the top on line 193, so starred pages past the 25th placement match disappear; also doesn't match custom `star.label` on starred pages. | `Partial` (`GAP-01-07`) |
| **Create shortcut from JumpTo** | Open JumpTo -> search node -> hover result -> click **Add Shortcut** -> enter short code (e.g. `wm`, `rd`) -> Enter (`shortcuts-1.gif`). | **Not implemented.** No shortcut schema, API, or JumpTo hover action. | `Missing` (`GAP-01-08`) |
| **Create shortcut with `/shortcut` slash command** | Cursor in node -> type `/shortcut` -> enter shortcut code -> Enter (`shortcuts-2.gif`). | **Not implemented.** `slashCommandsFor` (`ProductivityModals.tsx:523–615`) has no `shortcut` command. | `Missing` (`GAP-01-08`) |
| **Create shortcut for a search** | Run search -> click **shortcut button** in search box -> enter shortcut code -> Enter (`shortcuts-3.gif`); entering code in JumpTo reruns search. | **Not implemented.** `SearchControls.tsx` only has filter, star, and clear buttons — no shortcut button. | `Missing` (`GAP-01-08`) |
| **Jump via shortcut code** | Typing code in JumpTo highlights/prioritizes matching shortcut destination (node or saved search) and navigates on Enter. | **Not implemented.** | `Missing` (`GAP-01-08`) |
| Use shortcuts as external destinations (Email to Workflowy, Web Clipper) | External capture channels can target a shortcut code. | SaaS email ingestion & browser extension are Out-of-Scope (`GAP-01-19`); local REST API (`GAP-01-16`) can accept shortcut codes once `GAP-01-08` lands. | `Out-of-Scope-Web` / `Missing` |

---

### Topic 8: Panes (`1656`)
- **Doc**: https://community.workflowy.com/t/panes/1656
- **Video**: No embedded video.

| Behavior / Control / Shortcut | Workflowy Spec (Doc) | Current OneList Behavior | Status |
|---|---|---|---|
| Side-by-side live views of the same outline (desktop) | Open multiple panes in one window; edits in any pane immediately reflect in all panes showing the same node/subtree. | **Not implemented.** `App` (`src/main.tsx:644, 4557`) has a single `rootId` state and single `<main data-testid="outliner-root">`. | `Missing` (`GAP-01-09`) |
| Independent per-pane state | Each pane has its own breadcrumbs, search (scoped to that pane's root), back/forward history, scroll position, and page controls (Star, Show completed, Change layout, Close pane, New pane on rightmost). | Global singleton `rootId`, `query`, `showCompleted` in `src/main.tsx`. | `Missing` (`GAP-01-09`) |
| Open pane via `Alt/Option+Click` on bullet, internal link, or breadcrumb | Hold `Alt` (`Option` on Mac) + click bullet, internal link, or breadcrumb to open destination in a new pane immediately to the right of active pane. | **Conflict**: `NodeRow.tsx:440–446` currently binds `Alt+Click` on `node-bullet` to multi-select toggle (`onSelectRow(placement.id, 'toggle')`)! Internal links & breadcrumbs ignore `altKey`. | `Missing` (`GAP-01-09`) |
| Open pane via bullet menu / header New pane / Command Palette | Bullet menu -> **Open in Pane**; rightmost pane header -> **New pane**; Command Palette -> **Open in Pane** / **New pane**. | None of these controls exist (`NodeRow.tsx`, `src/main.tsx`). | `Missing` (`GAP-01-09`) |
| Active pane focus, drag-to-resize dividers, horizontal overflow scroll, Close pane | Click inside pane to activate; drag divider between panes to resize; horizontal scroll when overflowing; Close pane in header (closing main pane promotes pane 2 to pane 1). | Not implemented. | `Missing` (`GAP-01-09`) |
| Pane keyboard shortcuts (`Ctrl+R`/`Alt+R`, `Ctrl+1–8`/`Alt+1–8`, `Ctrl+Shift+1–8`, `Ctrl+Cmd+W`/`Alt+Ctrl+W`) | Open new pane at far right & focus; focus/open pane 1–8; open focused item in pane 1–8; close active pane (full macOS/Win/Linux/ChromeOS matrix). | Not implemented. | `Missing` (`GAP-01-10`) |

---

## 3. Actionable Gap Registry

---

### `GAP-01-01` — True Back & Forward Navigation History in Header

- **Priority**: `P0`
- **Topic & Source**: Navigate around (`https://community.workflowy.com/t/navigate-around/1653`, video **"Help - Navigate Around"** `https://www.youtube.com/watch?v=-7UbkGQ9KxI` at `[00:51–00:55]`); also Panes (`https://community.workflowy.com/t/panes/1656`, "Use the pane's back and forward buttons to revisit locations").
- **Expected Workflowy Behavior**:
  - The top-left navigation bar displays both **Back** (`←`) and **Forward** (`→`) history buttons alongside breadcrumbs.
  - Visiting locations via bullet zoom, breadcrumbs, sidebar clicks, JumpTo, internal links, or starred searches pushes entries onto a navigation history stack `{ rootPlacementId, query }` (and syncs with browser `history.pushState` / `popstate` in single-pane mode).
  - Clicking **Back** returns to the previously visited location/query (e.g., if the user jumped from Project A to Project B via JumpTo or sidebar, Back returns to Project A — NOT Project B's parent).
  - Clicking **Forward** advances to the next entry after going Back; navigating to a new destination truncates the forward stack.
  - Back is disabled when at index `0`; Forward is disabled when at the top of the stack.
  - Edge cases: if a placement in the history stack was deleted, Back/Forward skips it or falls back cleanly to the nearest surviving ancestor / Home without errors; does not interfere with outline Undo/Redo (`Cmd/Ctrl+Z`).
- **Current Local Behavior**:
  - `src/main.tsx:4568–4579`: renders a single `Back` button with `disabled={root === workspace.rootPlacementId}` whose `onClick` calls `go(rootPlacement?.parentPlacementId ?? workspace.rootPlacementId)` (strictly parent climb, not history back).
  - There is no Forward button and no in-app navigation history stack (only raw `history.pushState` in `go()` at `src/main.tsx:1555–1562`).
- **Verification Checklist**:
  - **Given** top-level nodes `Alpha` and `Beta` under Home, **When** the user zooms into `Alpha`, then opens `Beta` via JumpTo (`Cmd/Ctrl+K`) or the sidebar, **Then** the Back button is enabled and clicking Back navigates to `Alpha` (`data-root-placement-id` equals `Alpha`'s placement ID), NOT Home.
  - **Given** the user just clicked Back from `Beta` to `Alpha`, **When** the user inspects and clicks the Forward button, **Then** Forward is enabled and clicking it returns to `Beta`, after which Forward becomes disabled.
  - **Given** the user navigated `Home -> Alpha -> Beta` and clicked Back to `Alpha`, **When** the user zooms into a child `Alpha-1`, **Then** the Forward button becomes disabled (forward branch truncated).
  - **Given** a visited placement in history was subsequently deleted, **When** the user clicks Back, **Then** the app recovers cleanly to a valid placement (ancestor or Home) with no console error.
  - **Automated assertions**: Add Playwright E2E spec verifying `[data-testid="nav-back"]` and `[data-testid="nav-forward"]` disabled states, `data-root-placement-id`, and query restoration across `Home -> Alpha -> JumpTo(Beta) -> Back -> Forward`, plus browser back/forward sync; run with `--workers=1 --retries=0` under `APP_ENV=test`.

---

### `GAP-01-02` — Official Keyboard Navigation, Expand/Collapse, Move, & Star Shortcuts

- **Priority**: `P0`
- **Topic & Source**: Navigate around (`https://community.workflowy.com/t/navigate-around/1653`, video **"Help - Navigate Around"** `https://www.youtube.com/watch?v=-7UbkGQ9KxI` at `[01:18–01:34]`), JumpTo (`1649`), Star nodes (`1655`), cross-checked with official [Keyboard shortcuts](https://community.workflowy.com/t/keyboard-shortcuts/1686).
- **Expected Workflowy Behavior**:
  - All core outline navigation & folding commands must work purely from the keyboard (respecting IME composition guard `event.isComposing || event.keyCode === 229` and Focus/Selection Manager restoration):
    1. **Zoom in on focused bullet**: `Cmd+.` (macOS) / `Alt+.` (Win/Linux) — keep existing `Alt+ArrowRight` as alias.
    2. **Zoom out one level**: `Cmd+,` (macOS) / `Alt+,` (Win/Linux) — keep existing `Alt+ArrowLeft` as alias.
    3. **Expand focused bullet**: `Cmd+ArrowDown` (macOS) / `Ctrl+ArrowDown` (Win/Linux) — sets `collapsed: false` if it has children (no-op if already expanded or leaf).
    4. **Collapse focused bullet**: `Cmd+ArrowUp` (macOS) / `Ctrl+ArrowUp` (Win/Linux) — sets `collapsed: true` if it has children.
    5. **Toggle expand/collapse**: `Ctrl+Space` (macOS/Win/Linux) — toggles `collapsed` on focused bullet if it has children.
    6. **Navigate Home**: `Cmd+'` (macOS) / `Ctrl+'` (Win/Linux) — zooms to root placement.
    7. **Move bullet up / down**: `Cmd+Shift+ArrowUp/Down` (macOS) in addition to `Alt+Shift+ArrowUp/Down` (Win/Linux); preserves caret selection and supports Undo/Redo.
    8. **Toggle Show/Hide Completed**: `Cmd+O` (macOS) / `Ctrl+O` (Win/Linux) — prevents browser Open File dialog, toggles `showCompleted` and persists to `localStorage`.
    9. **Star / Unstar current page**: `Cmd+Shift+8` (macOS) / `Ctrl+Shift+8` (Win/Linux) — toggles star on current zoomed root.
    10. **Secondary JumpTo trigger on macOS**: `Cmd+;` (macOS) in addition to `Ctrl+;` and `Cmd/Ctrl+K`.
  - `ShortcutsDrawer` (`src/ProductivityModals.tsx`) reflects all active platform-appropriate shortcuts.
  - Undo/Redo: `setCollapsed` and `movePlacement` triggered via keyboard push normal history operations and restore caret via Focus/Selection Manager.
  - Edge cases: `Cmd+ArrowUp/Down` on a leaf bullet must NOT steal native OS jump-to-start/end-of-document when outside a bullet, or on a bullet with no children should no-op cleanly without mutating history; `Cmd+.` / `Cmd+,` when zoomed at root no-ops on zoom-out; none of these fire while `event.isComposing` is true or inside a modal dialog.
- **Current Local Behavior**:
  - `src/main.tsx:3794–3805`: only `Alt+ArrowRight` / `Alt+ArrowLeft` zoom in/out; `Cmd+.` / `Cmd+,` / `Alt+.` / `Alt+,` are unbound.
  - `src/main.tsx:3654–4150` (`rowCommand`): zero keyboard handlers for `setCollapsed` (expand/collapse).
  - `src/main.tsx:3773–3792`: move up/down explicitly blocks `metaKey` (`!event.metaKey && !event.ctrlKey`), so macOS `Cmd+Shift+↑/↓` does not work.
  - `src/main.tsx:1431`: JumpTo secondary shortcut checks `event.ctrlKey && !event.metaKey && event.key === ';'` (blocks `Cmd+;` on macOS).
  - `src/main.tsx:1426–1552`: no `Cmd/Ctrl+'` (Home), `Cmd/Ctrl+O` (Show completed), or `Cmd/Ctrl+Shift+8` (Star page).
  - `src/ProductivityModals.tsx:332–383` (`buildShortcutGroups`): omits zoom, expand/collapse, move up/down, home, sidebar, and star shortcuts.
- **Verification Checklist**:
  - **Given** a parent node `P` with child `C` and caret focused in `P`, **When** user presses `ControlOrMeta+ArrowUp`, **Then** `P` has `data-collapsed="true"`, `C` is hidden, and caret remains in `P`; pressing `ControlOrMeta+ArrowDown` sets `data-collapsed="false"` and reveals `C`; pressing `Control+Space` toggles `data-collapsed` back to `"true"`.
  - **Given** caret is in `P`, **When** user presses `Meta+.` (macOS) or `Alt+.` (Win/Linux), **Then** `outliner-root` updates `data-root-placement-id` to `P`; pressing `Meta+,` / `Alt+,` returns to parent; pressing `ControlOrMeta+'` jumps straight to root from depth >= 2.
  - **Given** siblings `A` and `B` with caret in `B`, **When** user presses `Meta+Shift+ArrowUp` (macOS) or `Alt+Shift+ArrowUp`, **Then** `B` moves above `A`, caret stays in `B`, and `ControlOrMeta+Z` restores original order.
  - **Given** completed items exist, **When** user presses `ControlOrMeta+o`, **Then** `completed-visibility-toggle` `data-state` flips between `shown` and `hidden`.
  - **Given** user is zoomed into `P`, **When** user presses `ControlOrMeta+Shift+8`, **Then** `star-page-button` becomes `aria-pressed="true"` and `P` appears under `sidebar-starred`.
  - **Given** IME composition is active (`compositionstart` without `compositionend`), **When** any structural shortcut fires, **Then** no zoom/collapse/move command executes.
  - **Automated assertions**: Playwright E2E spec covering all 10 shortcuts + IME guard + Undo/Redo + `ShortcutsDrawer` text assertions.

---

### `GAP-01-03` — Sidebar Keyboard Toggle (`Ctrl+L` / `Alt+L`) & Persisted Open State

- **Priority**: `P1`
- **Topic & Source**: Sidebar (`https://community.workflowy.com/t/sidebar/1654`), cross-checked with [Keyboard shortcuts](https://community.workflowy.com/t/keyboard-shortcuts/1686) ("Toggle left sidebar: `Control+L` on macOS / `Alt+L` on Windows and Linux").
- **Expected Workflowy Behavior**:
  - Pressing `Ctrl+L` (macOS) or `Alt+L` (Windows/Linux) toggles the sidebar open/closed without losing the user's outline focus (or restores focus cleanly when closed).
  - Sidebar open/closed state persists across page reloads via `localStorage` on desktop viewports (`> 760px`), while mobile viewports (`<= 760px`) still initialize closed so the drawer does not cover the canvas on load.
  - Edge case: Shortcut is ignored during IME composition or when a blocking modal (`role="dialog"` / `role="alertdialog"`) is open.
- **Current Local Behavior**:
  - `src/main.tsx:668`: `const [sidebarOpen, setSidebarOpen] = useState(false)` — resets to closed on every reload; no `localStorage` helper.
  - `src/main.tsx:1426–1552`: no `Ctrl+L` / `Alt+L` handler.
- **Verification Checklist**:
  - **Given** desktop viewport (`1280x800`) and sidebar closed, **When** user presses `Control+l` (macOS) or `Alt+l` (Win/Linux), **Then** `aside.wf-sidebar` becomes visible (`aria-hidden="false"`) and `div.app` has class `open`.
  - **Given** sidebar was opened on desktop, **When** page reloads (`page.reload()`), **Then** sidebar remains open (`aria-hidden="false"`).
  - **Given** mobile viewport (`390x844`), **When** page loads even if desktop saved `open=true`, **Then** sidebar starts closed (`aria-hidden="true"`).
  - **Automated assertions**: Unit test for storage helper + Playwright E2E test for shortcut toggle and reload persistence.

---

### `GAP-01-04` — Create Child Node Inline from Any Parent in Sidebar (`+` Hover Button)

- **Priority**: `P1`
- **Topic & Source**: Sidebar (`https://community.workflowy.com/t/sidebar/1654`, section "Create a node from the sidebar" + `new-node-from-sidebar.gif`).
- **Expected Workflowy Behavior**:
  - Hovering over any node in the sidebar **Home** tree (or **Home** itself) reveals a **`+`** action button on that sidebar row.
  - Clicking `+` expands that parent in the sidebar (if collapsed) and opens an inline text input (or creates & focuses an inline editable row inside the sidebar under that parent) WITHOUT changing the main canvas's zoomed root (`data-root-placement-id`).
  - Typing text and pressing `Enter` commits `createPlacement` under that parent (appended or prepended consistently, with undo support via `Cmd/Ctrl+Z`).
  - Pressing `Escape` cancels creation without mutating the workspace if empty (or closes the inline input).
  - Edge cases: if the parent is also visible in the current canvas (or the current zoomed root), the newly created node appears live in the canvas immediately; works cleanly with IME composition (`isComposing` ignores `Enter`).
- **Current Local Behavior**:
  - `src/main.tsx:4312–4376` (`renderSidebarTree`): each `[data-testid="sidebar-tree-item"]` only renders `sidebar-tree-toggle` and `a.wf-sidebar-node-link` — no hover `+` button.
  - `src/main.tsx:4541–4549`: only has a footer button `New node` that calls `addChild(workspace.rootPlacementId)` (always adds empty bullet at root).
- **Verification Checklist**:
  - **Given** workspace has `Projects` and `Inbox`, and the user is zoomed into `Inbox`, **When** user opens sidebar, hovers `Projects` (`[data-testid="sidebar-tree-item"]`), clicks its `+` button (`[data-testid="sidebar-add-child"]`), types `Launch plan`, and presses `Enter`, **Then** a new child `Launch plan` is created under `Projects` in the workspace AND `outliner-root` remains zoomed on `Inbox`.
  - **Given** the user cancels with `Escape` before submitting, **Then** no new node is persisted.
  - **Given** the user presses `Cmd/Ctrl+Z` after creating `Launch plan` from the sidebar, **Then** `Launch plan` is removed by Undo.
  - **Automated assertions**: Playwright E2E test verifying hover `+` button, inline text entry, unchanged `data-root-placement-id`, persisted child after reload, and Undo.

---

### `GAP-01-05` — Drag-and-Drop Reorganizing Using Sidebar & `Shift+Drag` to Create Live Mirror

- **Priority**: `P1`
- **Topic & Source**: Sidebar (`https://community.workflowy.com/t/sidebar/1654`, section "Reorganize nodes using the sidebar" + `moving-using-sidebar.gif`).
- **Expected Workflowy Behavior**:
  - **Canvas-to-Sidebar Move**: Dragging any bullet (or drag handle) from the main outline over a sidebar node (or `Home`) highlights that sidebar target; releasing moves the dragged placement (and its subtree) into that sidebar destination as a child (or before/after sibling when hovering top/bottom edge).
  - **Hover-to-Auto-Expand**: Hovering a dragged item over a collapsed sidebar parent for ~500ms expands it in the sidebar so the user can drop onto deeper descendants.
  - **In-Sidebar Reorder & Reparent**: Dragging a node directly within the sidebar tree reorders siblings or reparents into another sidebar node.
  - **`Shift+Drag` to Mirror**: Holding `Shift` while dragging (and on release) switches drop mode from Move to **Create Mirror** (visual badge/cursor indicator e.g. `+` / mirror highlight on preview/target), executing `createMirror` at the destination instead of `movePlacement` so both original and mirror stay live-synced.
  - **Cycle & Invalid-Drop Prevention**: Dropping a node onto itself or any of its own descendants (including mirrored descendants via `hasInvalidParent`) is rejected and shows no valid drop highlight.
  - **Undo/Redo**: Both sidebar moves and `Shift+Drag` mirror creations are single undoable commands in backend history.
- **Current Local Behavior**:
  - `src/drag.tsx:108–135` (`findDropTarget`): only queries `[data-drag-kind="row"]`, `[data-drag-kind="card"]`, and `[data-drag-kind="column"]`.
  - `src/main.tsx:4312–4376` (`renderSidebarTree`): sidebar items have no `data-drag-kind`, `data-drag-id`, or `onPointerDown` drag handlers.
  - `src/drag.tsx:137–296` (`beginPointerDrag`): does not track `shiftKey` and its `onDrop` callback only invokes `movePlacement` (never `createMirror`).
- **Verification Checklist**:
  - **Given** `Alpha` and `Archive` at root and sidebar open, **When** user drags `Alpha`'s bullet onto `Archive` in the sidebar and releases, **Then** `Archive` highlights with a drop indicator during hover, and on release `Alpha` becomes a child of `Archive` (persisted across reload).
  - **Given** `Alpha` and `Beta` in the sidebar, **When** user drags `Beta` above `Alpha` inside the sidebar, **Then** `Beta` reorders before `Alpha` in both sidebar and canvas.
  - **Given** `Alpha` in canvas and `Archive` in sidebar, **When** user holds `Shift` while dragging `Alpha` onto `Archive` in the sidebar and releases, **Then** a mirror of `Alpha` is created under `Archive` while the original `Alpha` remains at root, and editing `Alpha` updates both occurrences.
  - **Given** `Parent` with child `Child`, **When** user drags `Parent` onto `Child` in the sidebar, **Then** drop is rejected and workspace is unchanged.
  - **Automated assertions**: Unit tests in `src/drag.tsx` for sidebar hit-testing + mirror drop resolution + Playwright E2E tests for canvas->sidebar move, sidebar->sidebar reorder, `Shift+Drag` mirror, cycle rejection, and Undo.

---

### `GAP-01-06` — Drag-and-Drop Reordering of Starred Entries (Persisted Rank Order)

- **Priority**: `P1`
- **Topic & Source**: Star nodes and searches (`https://community.workflowy.com/t/star-nodes-and-searches/1655`, section "Rename or reorder a starred entry": *"Drag starred entries within the sidebar to arrange them in a useful order."*).
- **Expected Workflowy Behavior**:
  - Users can drag any starred node or starred search vertically within the sidebar **Starred** section to reorder it; a drop indicator line shows insertion position.
  - Reordered order persists in SQLite across reloads and reflects in both the sidebar **Starred** list and the **JumpTo** empty-query starred list.
  - Keyboard accessibility (optional polish): reordering works smoothly with pointer drag and does not accidentally trigger navigation click on drag end.
- **Current Local Behavior**:
  - `backend/migration.py:130–137`: `starred_items` schema has columns `(id, kind, placement_id, query, label, created_at)` — **no `rank` or `sort_order` column**.
  - `backend/app.py:1553–1556`: `list_starred()` executes `SELECT * FROM starred_items ORDER BY created_at, id`.
  - `src/api.ts:152–188`: only `loadStarred`, `createStarred`, `renameStarred`, `deleteStarred` — no reorder endpoint.
  - `src/main.tsx:4418–4510`: `wf-sidebar-star-row` has no drag handle or pointer-drag reordering.
- **Verification Checklist**:
  - **Given** 3 starred items `[A, B, C]` in the sidebar, **When** user drags `C` above `A` and releases, **Then** sidebar renders `[C, A, B]`, `GET /api/starred` returns `[C, A, B]`, and after `page.reload()` the order remains `[C, A, B]`.
  - **Given** `[C, A, B]` order saved, **When** user opens JumpTo (`Cmd/Ctrl+K`) with empty query, **Then** starred items appear in `[C, A, B]` order.
  - **Given** a new item `D` is starred, **Then** `D` receives a valid rank at the end (or deterministic position) without colliding with existing ranks.
  - **Automated assertions**: Backend pytest in `tests/backend/test_attachments_starred.py` testing migration of existing DB + `PUT /api/starred/reorder` (or `PATCH /api/starred/{id}` rank) validation + Playwright E2E drag-reorder & reload test.

---

### `GAP-01-07` — Rename Starred Nodes (Not Only Searches) & Fix JumpTo Starred Priority/Label Matching

- **Priority**: `P1`
- **Topic & Source**: Star nodes and searches (`https://community.workflowy.com/t/star-nodes-and-searches/1655`, section "Rename or reorder a starred entry") & JumpTo (`https://community.workflowy.com/t/jumpto/1649`, *"Starred nodes and searches appear first in the results"*).
- **Expected Workflowy Behavior**:
  - Hovering over ANY starred entry in the sidebar (starred search OR starred node) shows the edit/rename button (`starred-rename-button`); entering a custom label and pressing `Enter` saves it (empty input resets to default node title / query).
  - In **JumpTo** (`QuickJumpModal`):
    1. Starred nodes and starred searches ALWAYS appear ahead of unstarred matches, even in large outlines with >25 matching nodes.
    2. Typing a starred node's custom `star.label` (in addition to its underlying node text) matches and surfaces that starred node in JumpTo results.
    3. Prefix/word-boundary matches rank ahead of mid-word substring matches within each tier (starred vs unstarred).
- **Current Local Behavior**:
  - `src/main.tsx:4479`: `{!isEditing && isSearch && (...)}` hides the rename button for starred pages even though `PATCH /api/starred/{star_id}` (`backend/app.py:1592–1600`) and sidebar display (`src/main.tsx:4428`) already support custom labels on pages.
  - `src/ProductivityModals.tsx:177–194`: loops through `workspace.placements` and executes `if (matchedPages.length >= 25) break` **before** sorting `matchedPages` by `starred` (line 193). In an outline with >25 nodes containing a query word, a starred page at placement #26+ is silently omitted!
  - `src/ProductivityModals.tsx:177–183`: only checks `node.text.text.toLowerCase().includes(q)`, ignoring `star.label` for starred pages.
- **Verification Checklist**:
  - **Given** a starred page `Q4 Roadmap`, **When** user hovers it in sidebar Starred section, clicks rename, types `Roadmap`, and presses `Enter`, **Then** sidebar shows `Roadmap`, persists across reload, and typing `Roadmap` in JumpTo surfaces the starred page at index 0.
  - **Given** 35 nodes named `Meeting 01` … `Meeting 35` where `Meeting 35` is starred, **When** user opens JumpTo and types `Meeting`, **Then** `Meeting 35` appears as the FIRST result (not truncated by the 25-result cap).
  - **Automated assertions**: Unit test for JumpTo candidate ranking with >25 matches + Playwright E2E test for starring/renaming a page and searching its custom label in JumpTo.

---

### `GAP-01-08` — Custom JumpTo Text Shortcuts (JumpTo Hover, `/shortcut` Slash Command, Search Box Button, & Code Navigation)

- **Priority**: `P1`
- **Topic & Source**: JumpTo (`https://community.workflowy.com/t/jumpto/1649`, sections "Create a shortcut from JumpTo", "Create a shortcut with a slash command", "Create a shortcut for a search", plus GIFs `shortcuts-1.gif`, `shortcuts-2.gif`, `shortcuts-3.gif`).
- **Expected Workflowy Behavior**:
  - Users can assign a short, memorable custom text code (e.g., `wm` for "Weekly meeting", `rd` for "Reading list", `p1` for a search) to any node/placement or saved search — independently of whether it is starred.
  - **Three creation entry points**:
    1. **From JumpTo** (`shortcuts-1.gif`): Open JumpTo (`Cmd/Ctrl+K`) -> search for node -> hover matching result -> click **Add Shortcut** (or Edit Shortcut if one exists) -> enter shortcut code -> press `Enter`.
    2. **Via `/shortcut` slash command** (`shortcuts-2.gif`): Place caret in a node -> type `/shortcut` -> select command -> inline/modal prompt for shortcut code -> press `Enter` (cleans `/shortcut` text from the node without leaving stray text).
    3. **From Search box** (`shortcuts-3.gif`): Run a search -> click the **shortcut button** in the search input bar -> enter shortcut code -> press `Enter` (saves `{ code, kind: 'search', placementId: root, query }`).
  - **Navigation & Matching**:
    - Typing a shortcut code in JumpTo matches the shortcut (exact code match ranks #1 above all other results, prefix code matches rank above normal text matches) and displays a pill/badge with the shortcut code on the result row.
    - Selecting a node shortcut zooms to that placement; selecting a search shortcut switches to its saved scope and reruns its saved search query.
  - **Management & Edge Cases**:
    - Shortcut codes are case-insensitive unique identifiers (normalized trimmed lowercase); colliding code shows a clear inline conflict warning or option to reassign.
    - Users can edit or remove a shortcut from JumpTo hover (or `/shortcut` on a node that already has one).
    - Persisted in SQLite (`shortcuts` table with `ON DELETE CASCADE` on `placement_id`) and exposed via REST API (`GET/POST/PATCH/DELETE /api/shortcuts`), cleaned up on `/api/test/reset`.
- **Current Local Behavior**:
  - No `shortcuts` table in `backend/migration.py`, no `/api/shortcuts` routes in `backend/app.py`, no shortcut client functions in `src/api.ts`.
  - `QuickJumpModal` (`src/ProductivityModals.tsx:100–329`) has no shortcut matching, badges, or hover "Add Shortcut" action.
  - `slashCommandsFor` (`src/ProductivityModals.tsx:523–615`) has no `/shortcut` command.
  - `SearchControls.tsx:380–425` has filter, star, and clear buttons, but no shortcut button.
- **Verification Checklist**:
  - **Given** a node `Weekly meeting`, **When** user opens JumpTo, searches `Weekly`, hovers the result, clicks `Add Shortcut`, enters `wm`, and presses `Enter`, **Then** `wm` is persisted (`GET /api/shortcuts`), and reopening JumpTo and typing `wm` + `Enter` zooms directly into `Weekly meeting`.
  - **Given** caret is inside `Reading list`, **When** user types ` /shortcut` + `Enter`, enters `rd`, and presses `Enter`, **Then** `/shortcut` text is stripped from the node, `rd` shortcut is saved, and JumpTo `rd` + `Enter` zooms into `Reading list`.
  - **Given** active search `#urgent` while zoomed into `Work`, **When** user clicks `[data-testid="search-shortcut-button"]`, enters `urg`, and presses `Enter`, **Then** navigating to Home and running JumpTo `urg` + `Enter` navigates to `Work` with search `#urgent` active.
  - **Given** `wm` is already assigned to `Weekly meeting`, **When** user tries to assign `wm` to another node, **Then** a validation/conflict message is shown rather than silently failing or duplicating.
  - **Automated assertions**: Backend pytest CRUD + uniqueness + cascade-delete tests for `/api/shortcuts`; Playwright E2E tests covering all 3 creation flows, persistence across reload, exact-match prioritization in JumpTo, and editing/removing a shortcut.

---

### `GAP-01-09` — Multi-Pane Side-by-Side Workspace (Live Views, Per-Pane Controls, Open/Close, Resize)

- **Priority**: `P1`
- **Topic & Source**: Panes (`https://community.workflowy.com/t/panes/1656`, sections "Using Panes", "Open a pane", "Work in a pane", "Close panes").
- **Expected Workflowy Behavior**:
  - Desktop viewports (`> 760px`) support opening multiple live panes side by side in the same window (up to at least 8 panes, matching the 1–8 shortcut model).
  - **Shared live data, independent view state**:
    - All panes render from the same live workspace state — editing, completing, indenting, dragging, or mirroring in Pane 1 immediately updates Pane 2 if it shows the same node or a mirror of it.
    - Each pane maintains independent: `rootPlacementId`, breadcrumbs, Back/Forward history stack (`GAP-01-01`), scoped search query, `showCompleted` toggle (or per-pane override), scroll position, and header actions (Star, Show completed, Board/List layout, Close pane, plus **New pane** on the rightmost pane).
    - Clicking anywhere inside a pane makes it the **active pane** (visually indicated); navigation shortcuts and sidebar/JumpTo navigation apply only to the active pane.
  - **Opening a pane**:
    - `Alt+Click` (`Option+Click` on macOS) on a bullet opens that item in a new pane immediately to the right of the active pane.
      - *Conflict resolution required*: Currently `NodeRow.tsx:440–446` binds `Alt+Click` on `node-bullet` to multi-select toggle (`onSelectRow(..., 'toggle')`). To achieve Workflowy parity, `Alt/Option+Click` on `node-bullet` must open in a new pane (on desktop), while multi-select toggle should be moved to a non-conflicting gesture (e.g., `Cmd/Ctrl+Click` on row/gutter, or keep drag-select & `Shift+Click` / `Shift+Arrows` which already work and match Workflowy; update `ShortcutsDrawer` and any multi-select E2E tests intentionally in a separately reviewable PR).
    - `Alt/Option+Click` on an **internal link** or **breadcrumb** opens its destination in a new pane immediately to the right of the active pane.
    - Bullet menu -> **Open in Pane** (`[data-testid="row-menu-open-pane"]`).
    - Rightmost pane header -> **New pane** button opens a duplicate view of the active/current location at the far right and focuses it.
  - **Resizing, scrolling & closing**:
    - Draggable vertical divider between adjacent panes resizes their relative/pixel widths (with a sensible minimum width, e.g., `320px`).
    - When total pane widths exceed viewport width, the pane container scrolls horizontally.
    - Each pane header (when `panes.length > 1`) has a **Close pane** button; closing Pane 1 promotes Pane 2 to become the main view (Pane 1).
  - **DOM Contract Compatibility**:
    - In single-pane mode (`panes.length === 1`), `main[data-testid="outliner-root"][data-root-placement-id]` and all M1 selectors behave identically to today.
    - In multi-pane mode, each pane exposes `data-testid="pane"` + `data-pane-index` + `data-active="true|false"` + `data-root-placement-id`, and the primary/active pane preserves `data-testid="outliner-root"`.
    - Note: Because the same `placementId` can appear in two panes simultaneously, DOM element IDs (`#item-<placementId>` in `NodeRow.tsx:365` and `caret.ts`) must be pane-scoped (e.g., scoped under the active pane container) so Focus/Selection Manager restores the caret in the exact pane the user typed in!
- **Current Local Behavior**:
  - `src/main.tsx:644`: single `rootId` state, single `query` state, single `<main data-testid="outliner-root">` (`src/main.tsx:4557`).
  - `src/caret.ts`: queries `document.getElementById('item-' + placementId)` globally, assuming a placement renders at most once in the DOM.
  - `src/editor/NodeRow.tsx:440–446`: `Alt+Click` on bullet triggers multi-select toggle instead of Open in Pane; no "Open in Pane" button in `mirror-menu`.
- **Verification Checklist**:
  - **Given** workspace with `Project A` and `Project B`, **When** user `Alt+Click`s `Project B`'s bullet (or selects `Open in Pane` in `Project B`'s bullet menu), **Then** 2 panes render side by side: Pane 1 stays at Home and Pane 2 is zoomed into `Project B`.
  - **Given** Pane 1 and Pane 2 both display node `Shared Task`, **When** user edits `Shared Task` in Pane 2, **Then** Pane 1 updates live to the new text while caret remains undisturbed in Pane 2.
  - **Given** 2 panes open, **When** user searches `#urgent` inside Pane 2, **Then** only Pane 2 filters its content while Pane 1 remains unfiltered.
  - **Given** 2 panes open, **When** user drags the divider between Pane 1 and Pane 2 right by 100px, **Then** Pane 1 widens and Pane 2 narrows accordingly.
  - **Given** 2 panes open (`Home` in Pane 1, `Project B` in Pane 2), **When** user clicks `Close pane` on Pane 1, **Then** Pane 2 (`Project B`) becomes the sole main view (Pane 1).
  - **Automated assertions**: Playwright E2E suite for multi-pane open (Alt+Click bullet, Alt+Click breadcrumb/internal link, bullet menu, New pane button), live cross-pane editing with pane-scoped caret preservation, independent search & history per pane, divider resize, horizontal overflow scroll, and closing Pane 1.

---

### `GAP-01-10` — Multi-Pane Keyboard Shortcuts (`Ctrl+R`/`Alt+R`, `Ctrl+1–8`, `Ctrl+Shift+1–8`, `Ctrl+Cmd+W`)

- **Priority**: `P1`
- **Topic & Source**: Panes (`https://community.workflowy.com/t/panes/1656`, section "Keyboard shortcuts" table).
- **Expected Workflowy Behavior**:
  - Depends on `GAP-01-09` (multi-pane state). Panes are 1-indexed from left to right (main page = Pane 1, additional panes = Pane 2..8):
    - **Open a new pane** (duplicate active pane's page at far right & focus it): `Ctrl+R` (macOS) / `Alt+R` (Win/Linux/ChromeOS). *(Note: on macOS `Ctrl+R` does not conflict with `Cmd+R` reload; preventDefault cleanly.)*
    - **Focus pane 1–8 (or open a new pane if it does not exist)**: `Ctrl+1`..`Ctrl+8` (macOS) / `Alt+1`..`Alt+8` (Win) / `Alt+Shift+1`..`Alt+Shift+8` (Linux).
    - **Open the focused item in pane 1–8**: `Ctrl+Shift+1`..`Ctrl+Shift+8` (macOS) / `Alt+Shift+1`..`Alt+Shift+8` (Win/ChromeOS) / `Ctrl+Shift+1`..`Ctrl+Shift+8` (Linux). If target pane index exists, navigates that pane to the focused item and focuses it; if it does not exist, opens a pane showing that item.
    - **Close the active pane**: `Ctrl+Cmd+W` (macOS) / `Alt+Ctrl+W` (Win/Linux/ChromeOS). No-op if only 1 pane is open.
  - All pane shortcuts are ignored while IME composition is active or when a blocking dialog is open, and documented in `ShortcutsDrawer`.
- **Current Local Behavior**:
  - None of these shortcuts exist in `src/main.tsx` or `src/ProductivityModals.tsx`.
- **Verification Checklist**:
  - **Given** 1 pane at `Home`, **When** user presses `Control+r` (macOS) or `Alt+r` (Win/Linux), **Then** Pane 2 opens at `Home` and becomes active (`data-active="true"`).
  - **Given** 2 panes open with Pane 2 active, **When** user presses `Control+1` (macOS) / `Alt+1` (Win), **Then** Pane 1 becomes active; pressing `Control+3` opens Pane 3 and activates it.
  - **Given** caret is focused in bullet `Project X` inside Pane 1, **When** user presses `Control+Shift+2` (macOS) / `Alt+Shift+2` (Win), **Then** Pane 2 navigates to `Project X` and gains active focus.
  - **Given** 2 panes open with Pane 2 active, **When** user presses `Control+Meta+w` (macOS) / `Alt+Control+w` (Win/Linux), **Then** Pane 2 closes and Pane 1 becomes active.
  - **Automated assertions**: Playwright E2E spec testing all 4 pane shortcut families + single-pane close no-op guard.

---

### `GAP-01-11` — Horizontal-Indent Bullet Drag Drop Indicator

- **Priority**: `P1`
- **Topic & Source**: Get started (`https://community.workflowy.com/t/get-started/1650`, video **"The Basics of Workflowy"** `https://www.youtube.com/watch?v=78Hh09vvBd8` at `[03:15–03:45]`).
- **Expected Workflowy Behavior**:
  - When dragging a bullet vertically between rows, a crisp horizontal drop-line bar appears between rows indicating the exact target slot.
  - Moving the pointer horizontally to the right (past the target row's indent threshold, e.g., `>= +24px` relative to target bullet X) shifts the horizontal bar inward (indented) to indicate **nesting as first child inside the row above**; moving back left pulls the bar back out to **sibling level** (or even outdenting to an ancestor level when below the last child of a nested branch).
  - Dropping executes `movePlacement` to the exact parent and rank previewed by the horizontal bar, preserving Undo/Redo.
- **Current Local Behavior**:
  - `src/drag.tsx:108–120` (`findDropTarget`): computes `ratio = (y - rect.top) / rect.height` and sets `position = ratio < 0.28 ? 'before' : ratio > 0.72 ? 'after' : 'inside'`. Horizontal X pointer movement is completely ignored, so users dragging between two rows cannot slide right to nest or left to outdent as demonstrated in the Getting Started video.
- **Verification Checklist**:
  - **Given** rows `Tasks`, `Notes`, `Links` at depth 0, **When** user drags `Links`'s bullet below `Tasks` and shifts pointer horizontally `+36px` right of `Tasks`'s bullet, **Then** the drop indicator shows indented nesting under `Tasks` and releasing nests `Links` as a child of `Tasks` (depth 1).
  - **Given** the same drag, **When** user pulls pointer back left aligned with `Tasks`'s bullet before releasing, **Then** the drop indicator snaps back to depth 0 sibling width and releasing places `Links` as a depth-0 sibling immediately after `Tasks`.
  - **Given** a deep child `C` beneath `Parent -> Sub`, **When** user drags another row below `C` and moves pointer left toward `Parent`'s column, **Then** the drop line snaps to `Parent`'s sibling level and drops at depth 0/1 accordingly.
  - **Automated assertions**: Unit tests for `findDropTarget` / horizontal indent resolver + Playwright E2E test verifying both sibling drop and horizontal-right nested drop.

---

### `GAP-01-12` — Top-Right More (`⋮`) Menu & Settings Dialog (Appearance, Font, Preferences)

- **Priority**: `P1`
- **Topic & Source**: Get started (`https://community.workflowy.com/t/get-started/1650`, video **"The Basics of Workflowy"** `https://www.youtube.com/watch?v=78Hh09vvBd8` at `[06:25–07:07]`, chapter "Accessing Settings & Customization").
- **Expected Workflowy Behavior**:
  - Clicking the top-right **More** (`⋮`) button opens a structured dropdown menu (rather than jumping straight to Import/Export) containing:
    - **Settings** (opens Settings modal)
    - **Import / Export** (opens existing `InterchangeDialog`)
    - **Keyboard shortcuts** (opens `ShortcutsDrawer`)
    - **Show/Hide completed** (mirrors header toggle)
  - The **Settings** modal provides local-persisted customization options (saved to `localStorage` or SQLite preferences table and applied via root CSS variables/classes):
    - **Theme / Appearance**: Light, Dark, System (`prefers-color-scheme`)
    - **Font family**: Default (Sans), Serif, Monospace
    - **Font size / Spacing density**: Compact, Default, Comfortable
  - Settings persist across page reloads and respect `Escape` to close + focus restoration via `ModalFrame`.
- **Current Local Behavior**:
  - `src/Interchange.tsx:300–310`: clicking `button[data-testid="interchange-toggle"]` (with `moreVertical` `⋮` icon) immediately opens `InterchangeDialog`. There is no More menu and no Settings modal anywhere in `src/`.
  - `src/style.css`: only defines a single light theme (`:root` variables) with no dark theme or font-family preference switcher.
- **Verification Checklist**:
  - **Given** the app is open, **When** user clicks the top-right More (`⋮`) menu and chooses **Settings**, **Then** a Settings dialog (`role="dialog"`) opens with Theme, Font, and Density controls.
  - **Given** user switches Theme to `Dark` and Font to `Serif` and reloads the page, **Then** `document.documentElement` retains `data-theme="dark"` and `data-font="serif"` after reload.
  - **Given** existing E2E tests (`tests/e2e/m5-interchange-ui.spec.ts`) expect Import/Export to remain reachable cleanly, **Then** either keep `interchange-toggle` wired or ensure Import/Export is 1-click accessible and all existing M5 interchange E2E tests pass unchanged.
  - **Automated assertions**: Playwright E2E test verifying More menu items, Settings theme/font/density switches, persistence across reload, and Escape focus restoration.

---

### `GAP-01-13` — Sibling Page & Sibling Focus Keyboard Navigation

- **Priority**: `P2`
- **Topic & Source**: Navigate around (`https://community.workflowy.com/t/navigate-around/1653`) cross-checked with official [Keyboard shortcuts](https://community.workflowy.com/t/keyboard-shortcuts/1686) ("Previous/Next sibling page", "Focus previous/next sibling").
- **Expected Workflowy Behavior**:
  - **Previous / Next sibling page** (when zoomed into a node that has siblings under its parent):
    - `Cmd+Shift+9` / `Cmd+Shift+0` (macOS), `Alt+Shift+9` / `Alt+Shift+0` (Windows), `Ctrl+Shift+9` / `Ctrl+Shift+0` (Linux) navigates directly to the previous or next sibling placement (e.g., jumping between daily/weekly/project pages without zooming out first).
  - **Focus previous / next sibling** (within the current outline view):
    - `Option+Cmd+ArrowUp` / `Option+Cmd+ArrowDown` (macOS) or `Alt+Ctrl+ArrowUp` / `Alt+Ctrl+ArrowDown` (Win/Linux) jumps caret directly to the previous or next sibling at the same parent level, skipping over any expanded descendants in between.
- **Current Local Behavior**:
  - `src/main.tsx`: neither sibling-page navigation nor sibling-skipping focus navigation is implemented (`ArrowUp`/`ArrowDown` at `src/main.tsx:4101–4146` only steps linearly through `displayRows`).
- **Verification Checklist**:
  - **Given** `Home` has children `Week 1`, `Week 2`, `Week 3` and user is zoomed into `Week 2`, **When** user presses `Meta+Shift+9` (macOS) / `Alt+Shift+9` (Win), **Then** zoomed root becomes `Week 1`; pressing `Meta+Shift+0` twice navigates to `Week 3`.
  - **Given** `Parent A` (expanded with 3 children) followed by sibling `Parent B`, with caret in `Parent A`, **When** user presses `Alt+Meta+ArrowDown` (macOS) / `Alt+Control+ArrowDown` (Win/Linux), **Then** caret jumps directly to `Parent B` (skipping `Parent A`'s 3 children).
  - **Automated assertions**: Playwright E2E test covering both sibling-page stepping (including boundary no-op at first/last sibling) and sibling-focus jumping over expanded subtrees.

---

### `GAP-01-14` — Get-Started Video Cross-Domain Entry Points (Selection Toolbar & Bullet Menu Completeness)

- **Priority**: `P2`
- **Topic & Source**: Get started (`https://community.workflowy.com/t/get-started/1650`, video **"The Basics of Workflowy"** `https://www.youtube.com/watch?v=78Hh09vvBd8` at `[03:55–04:33]` Formatting & Headings and `[05:11–05:48]` Bullet Menu).
- **Expected Workflowy Behavior**:
  - *Note: Deep schemas for node types (Heading 1/2/3, Paragraph, Todo, Quote, Numbered list, Divider) and rich text formatting (Strikethrough, Text/Highlight color) are owned by the Editing/Formatting gap specs; this gap tracks the **Get Started UI entry points** demonstrated directly in video `78Hh09vvBd8`*:
    1. **SelectionToolbar**: expose node-type switcher (Heading / Paragraph), Strikethrough (`Cmd/Ctrl+Shift+X`), and Text Color / Highlight Color picker alongside B/I/U/Code/Link.
    2. **Bullet Menu (`mirror-menu`)**: expose **Add date** quick action (opening `DatePickerPopover` on that node) and full **Turn into** options (Bullet, Todo, Heading, Paragraph, Board, Code) as they become supported.
- **Current Local Behavior**:
  - `src/editor/SelectionToolbar.tsx:222–304`: only renders Bold, Italic, Underline, Inline Code, and Link buttons.
  - `src/editor/NodeRow.tsx:502–574`: quick-grid has Done, Note, Move, File (no **Add date** button, even though `DatePickerPopover` and `/date` slash command already exist in `src/main.tsx`!); "Turn into" segment only has Bullet, Board, Code.
- **Verification Checklist**:
  - **Given** a bullet with text, **When** user opens its bullet menu (`mirror-menu-button`) and clicks **Add date** (`[data-testid="row-menu-date"]`), **Then** `DatePickerPopover` opens anchored to that row and confirming inserts a date tag into the node.
  - **Given** text is selected in a bullet, **When** `SelectionToolbar` appears (once rich-text/node-type support lands), **Then** Heading/Paragraph toggle, Strikethrough, and Color/Highlight controls are visible, reflect active state via `aria-pressed`, and apply/undo cleanly.
  - **Automated assertions**: Playwright E2E test for Bullet Menu -> Add Date (immediately implementable) + follow-up assertions linked to the node-types/formatting gap specs.

---

### `GAP-01-15` — PWA Installability, Mobile Meta Tags, Web Share Target, & Mobile Quick-Capture

- **Priority**: `P2`
- **Topic & Source**: Mobile and desktop apps (`https://community.workflowy.com/t/mobile-and-desktop-apps/1651`) & Star nodes (`https://community.workflowy.com/t/star-nodes-and-searches/1655`, *"On mobile, open the page menu and select Add to Starred"*).
- **Expected Workflowy Behavior**:
  - Web app is installable as a standalone desktop/mobile PWA via `/manifest.webmanifest` (`display: "standalone"`, app icons, `theme_color`, `background_color`, and `share_target` accepting shared `title`/`text`/`url` into an Inbox/Home node).
  - `index.html` includes `<link rel="manifest">`, `<meta name="theme-color">`, and Apple mobile web-app meta tags.
  - On mobile viewports (`<= 760px`), header exposes a clean page actions menu (including **Add to Starred / Remove from Starred**, **Board/List**, **Import/Export**, **Settings**) instead of wrapping cramped icon rows, plus a floating/accessible **Quick Add** capture entry for rapidly appending a bullet (with multi-line `Enter` creating children, matching Android/iOS Quick Add description in `1651`).
- **Current Local Behavior**:
  - `index.html:1–18`: no manifest link, no `theme-color`, no Apple PWA meta tags, no service worker.
  - `src/style.css:1128–1204`: wraps `.toolbar` into two flex rows on `<= 760px`; no mobile page menu and no Quick Add modal/share target route.
- **Verification Checklist**:
  - **Given** `GET /manifest.webmanifest`, **Then** response returns `200 OK` with valid JSON containing `name`, `start_url`, `display: "standalone"`, `icons`, and `share_target`.
  - **Given** a user opens `/?share_title=Article&share_url=https://example.com` (Web Share Target), **Then** the app creates a new bullet with the shared content in the target inbox/root and clears the query params.
  - **Given** viewport `390x844`, **When** user zooms into a node and opens the mobile page menu, **Then** **Add to Starred** is visible, tapping it stars the page, and no horizontal overflow occurs (`scrollWidth <= clientWidth`).
  - **Automated assertions**: Backend/HTTP check for manifest serving + Playwright mobile-viewport (`390x844`) E2E test for page menu starring, Quick Add multi-line capture, and zero horizontal overflow.

---

### `GAP-01-16` — Documented Local Public REST API (`/api/v1/nodes`) & Optional API Key Auth

- **Priority**: `P2`
- **Topic & Source**: Integrate other apps (`https://community.workflowy.com/t/integrate-other-apps/1652`, section "Build your own integration": *"Use the Workflowy API to read and write Workflowy data from your own app, script, or automation."*).
- **Expected Workflowy Behavior**:
  - Expose a clean, documented, node-oriented local REST API (`/api/v1/...`) so external scripts, automations, bookmarklets, and AI agents can integrate without having to synthesize internal fractional ranks or placement IDs:
    - `GET /api/v1/nodes` (list root or children of `?parent_id=<id|home|shortcut_code>`)
    - `GET /api/v1/nodes/{node_id}` (read node text, note, completed status, layout mode, children)
    - `POST /api/v1/nodes` (create child under `parent_id` or shortcut code with `position: "top" | "bottom"`, `text`, `note`)
    - `PATCH /api/v1/nodes/{node_id}` (update `text`, `note`, `completed`, `layout_mode`)
    - `POST /api/v1/nodes/{node_id}/move` (move under `parent_id`, `position`)
    - `DELETE /api/v1/nodes/{node_id}` (delete node/occurrence)
    - `GET /api/v1/search?q=...` (structured search results)
  - Optional API key guard (`Authorization: Bearer <token>` configured via Settings or `LOOMTREE_API_KEY` env var) for non-localhost or token-authenticated automation clients, while keeping localhost browser CSRF origin guard intact (`backend/app.py:1132–1151`).
  - All API writes run through `execute_command` so they participate cleanly in SQLite history/Undo, backlink rebuilding, and graph invariants.
- **Current Local Behavior**:
  - `backend/app.py:1158–1675`: only low-level internal routes exist (`/api/workspace`, `/api/commands`, `/api/search`, `/api/import/*`, `/api/export/*`); `/docs` and `/openapi.json` are disabled in `production` (`backend/app.py:1096–1102`); there is no `/api/v1/nodes` CRUD API and no API key authentication mechanism.
- **Verification Checklist**:
  - **Given** the backend is running, **When** an external script calls `POST /api/v1/nodes` with `{ "parent_id": "home", "text": "Captured via API" }`, **Then** `201 Created` returns the created node DTO, `GET /api/v1/nodes?parent_id=home` includes it, and reloading the web UI displays it immediately.
  - **Given** `LOOMTREE_API_KEY=secret123` is configured, **When** a request hits `/api/v1/nodes` without `Authorization: Bearer secret123`, **Then** it returns `401 Unauthorized`; with the valid bearer token it succeeds.
  - **Given** a node created via `/api/v1/nodes`, **When** user hits Undo in the UI (`POST /api/history/undo`), **Then** the API-created node is cleanly undone.
  - **Automated assertions**: Comprehensive `pytest` suite (`tests/backend/test_public_api.py`) testing CRUD, move, search, auth rejection/acceptance, and history integration.

---

### `GAP-01-17` — Local MCP Server for AI Tools

- **Priority**: `P2`
- **Topic & Source**: Integrate other apps (`https://community.workflowy.com/t/integrate-other-apps/1652`, *"Workflowy Desktop MCP lets AI tools running on your computer read, search, navigate, and update your Workflowy"*) & Mobile and desktop apps (`1651`).
- **Expected Workflowy Behavior**:
  - Provide an optional local Model Context Protocol (MCP) server (stdio / Streamable HTTP) backed by OneList's local API/SQLite store exposing safe outline tools:
    - `list_nodes(parent_id?)` / `get_node(node_id)`
    - `search_nodes(query, root_id?, include_completed?)`
    - `create_node(parent_id, text, note?, position?)`
    - `update_node(node_id, text?, note?, completed?)`
    - `move_node(node_id, target_parent_id, position?)`
    - `delete_node(node_id)`
  - Respects the same `LOOMTREE_DB` isolation rules so tests never touch personal databases.
- **Current Local Behavior**:
  - No MCP server exists in `backend/` or `scripts/`.
- **Verification Checklist**:
  - **Given** an isolated test DB (`APP_ENV=test`), **When** an MCP client invokes `search_nodes` and `create_node` against the local MCP server, **Then** tool responses conform to MCP JSON-RPC schemas, mutations persist via `execute_command`, and invalid node IDs return structured MCP tool errors.
  - **Automated assertions**: `pytest` unit/integration tests invoking each MCP tool handler directly against a temporary SQLite DB.

---

### `GAP-01-18` — Native Desktop/Mobile Binaries, OS Global Shortcuts, Mobile OS Widgets, & Cloud Multi-Device Sync

- **Priority**: `Out-of-Scope`
- **Topic & Source**: Mobile and desktop apps (`https://community.workflowy.com/t/mobile-and-desktop-apps/1651`).
- **Expected Workflowy Behavior**:
  - Native macOS/Windows/Linux desktop installers (`workflowy.com/downloads`) with OS-wide global Quick Capture hotkeys when app is unfocused.
  - Native iOS (App Store, Apple Shortcuts, Siri, Action Button) and Android (Google Play, home-screen Quick Add widget, long-press icon shortcut, native Share-To) apps.
  - Cloud account authentication and real-time multi-device sync across web, desktop, and mobile.
- **Current Local Behavior**:
  - OneList is architected as a single-user, local-first web application (FastAPI + local SQLite + React SPA) without native binary wrappers or hosted cloud sync.
- **Verification Checklist**:
  - Out of scope for the local-first web clone. Web-achievable parts (installable standalone PWA window, Web Share Target, mobile touch UX) are tracked separately in `GAP-01-15`.

---

### `GAP-01-19` — Managed Third-Party SaaS Integrations, Browser Web Clipper Extension, & Email-to-Workflowy

- **Priority**: `Out-of-Scope`
- **Topic & Source**: Integrate other apps (`https://community.workflowy.com/t/integrate-other-apps/1652`) & JumpTo (`https://community.workflowy.com/t/jumpto/1649`, *"Email to Workflowy and Web Clipper"*).
- **Expected Workflowy Behavior**:
  - Built-in managed SaaS sync with Readwise, Kindle Highlights, Google Calendar, and Zapier.
  - Published Chrome/Firefox/Safari Web Clipper browser extension.
  - Hosted inbound Email-to-Workflowy SMTP/webhook ingestion service.
- **Current Local Behavior**:
  - None exist; OneList is local-first with no cloud SaaS OAuth backend, inbound email server, or browser extension store distribution.
- **Verification Checklist**:
  - Out of scope for the local-first web clone. Extensibility for custom scripts, bookmarklets, and AI tools is addressed via `GAP-01-16` (Local Public REST API) and `GAP-01-17` (Local MCP Server).
