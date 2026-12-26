# Find & Organize Your Content — Verifiable Gap Specification

> **Scope**: Official Workflowy documentation (3 pages) and embedded YouTube walkthroughs (2 videos) covering **Search your notes**, **Advanced search**, and **Organize your content**, audited against the current local OneList codebase (`src/`, `backend/`, `tests/`).
> **Audit Date**: 2026-12-26

---

## 1. Topic Coverage & Video Index Table

| Topic | Official Doc URL | Embedded Video (URL + Title + Transcript Status) | Local Status |
| --- | --- | --- | --- |
| **Search your notes** | https://community.workflowy.com/t/search-your-notes/1671 | https://www.youtube.com/watch?v=_P7rKm5y-3c — **Help - Search** (3:16 / 196s, uploaded 2026-03-23) — **Transcript Extracted** (full English `en-orig.json3` via `yt-dlp`; no chapter markers in metadata) | `Partial` |
| **Advanced search** | https://community.workflowy.com/t/advanced-search/1672 | **No embedded video** *(contains 3 animated GIFs: `search-text`, `search-by-tag`, `search-by-format`, and 5 nested-search diagrams/screenshots)* | `Partial` |
| **Organize your content** | https://community.workflowy.com/t/organize-your-content/1673 | https://www.youtube.com/watch?v=VrXLkKoVndk — **Help - Organise with Tags** (3:38 / 218s, uploaded 2026-03-23) — **Transcript & Chapters Extracted** (`00:00 Intro`, `00:18 Tags`, `01:05 Search` via `yt-dlp` `info.json` + `en-orig.json3`) | `Partial` |

### Extracted Video Evidence Summary

- **`Help - Search` (`_P7rKm5y-3c`)**:
  - `[00:15]`–`[00:50]`: Search is not a separate read-only results page; search results *are* your live notes — read, edit, and add bullets/notes directly in place without context switching.
  - `[00:58]`–`[01:05]`: Open search via clicking the top search control or pressing `Esc` from anywhere.
  - `[01:07]`–`[01:23]`: Zoom-aware scope — searching at top level (`Home`) searches the entire account; searching while zoomed into a node searches only within that node.
  - `[01:34]`–`[01:54]`: Combine multiple keywords and tags in one query (`pain`, `#wf`, `idea`) to narrow live results.
  - `[01:55]`–`[02:21]`: Add notes and edit content directly inside active search results as if in a normal document.
  - `[02:24]`–`[02:39]`: Star a search to save it in the sidebar as a live, reusable view.
- **`Help - Organise with Tags` (`VrXLkKoVndk`)**:
  - `[00:18]`–`[01:04]` *(Chapter: Tags)*: Create `#` tags inline, apply multiple tags (`#idea`, `#wf`), and colorize tags for visual distinction.
  - `[01:05]`–`[01:25]` *(Chapter: Search)*: Move a tagged bullet into a collection bullet (`Ideas`).
  - `[01:39]`–`[02:13]`: Click any tag to filter globally (at Home) or within the zoomed node; add a second tag to refine results.
  - `[02:16]`–`[02:36]`: Star/save a tag search into the sidebar for one-click recall.
  - `[02:43]`–`[03:17]`: Modify/swap tags inside search results (`#idea` → `#project`), press `Esc` out of search, collapse nodes, and drag a bullet into a `Projects` folder.

---

## 2. Operator & Feature Parity Matrix

### 2A. Search Operators & Matching Semantics

| Category | Operator / Capability | Official Workflowy Behavior (Docs + Videos) | Local Status | Local Codebase Evidence | Gap ID(s) |
| --- | --- | --- | --- | --- | --- |
| **Text Matching** | Unquoted text (word-prefix) | Matches words **beginning** with typed characters (`re` matches `really`/`rebel`, **not** `fire`); case-insensitive; highlights in title & note (Doc 1672). | `Partial` | `src/search.ts:741` & `backend/search.py:695` use substring `.includes()` / `in` for both unquoted and quoted terms, so `re` falsely matches `fire`. | `GAP-05-01` |
| **Text Matching** | Quoted text (`"..."`) | Exact substring anywhere in or between words (`"all"` matches `really`/`ball`; `"ry ti"` matches `story time`), case-insensitive (Doc 1672). | `Partial` | `tokenizeQuery` (`src/search.ts:154-182`, `backend/search.py:139-174`) parses `"..."` into `clause.text`, so positive `"ry ti"` matches substrings, but quoted vs unquoted semantics are indistinguishable, and `-"foo bar"` / `in:note:"foo bar"` fail to tokenize as single tokens. | `GAP-05-01` |
| **Boolean Logic** | Implicit `AND` (space) | Space-separated terms require all terms to match (Doc 1672). | `Parity` | `matchesClause` (`src/search.ts:734-749`, `backend/search.py:680-707`) requires every term in a clause to match. | — |
| **Boolean Logic** | `OR` operator | `A OR B` matches items satisfying either branch (e.g., `@Steve OR @Lisa`); combinable with tags/operators (Doc 1672). | `Parity` | `parseQuery` (`src/search.ts:360-375`, `backend/search.py:482-502`) splits into `query.branches`; `matchesNode` checks `.some()`. | `GAP-05-09` *(highlighting)* |
| **Boolean Logic** | `-` exclusion (NOT) | Prefix `-` excludes text, `#tag`, `@mention`, operators, dates, and quoted phrases (`-#high`, `-is:complete`, `-"exact phrase"`) (Docs 1671, 1672). | `Partial` | Works for single-token `-word`, `-#tag`, `-@mention`, `-is:*`, `-has:*`, `-date:*`, bare `-Dec`/`-today` (`src/search.ts:386-477`, `backend/search.py:521-608`). Breaks for quoted exclusions (`-"foo bar"` splits into `-"foo` and `bar"`). | `GAP-05-01` |
| **Tags & Mentions** | `#tag` / `@mention` & click-to-filter | Exact Unicode tag/mention matching in title & note; clicking an inline tag toggles it in search; tag autocomplete in search bar (Docs 1671–1673, Video `VrXLkKoVndk [01:39]`). | `Parity` | `extractTokens` (`src/search.ts:118-152`, `backend/search.py:89-136`), `toggleTagFilter` (`src/main.tsx:3321`), `SearchControls.tsx:167-179`. | — |
| **`is:` Status** | `is:complete` / `is:completed` | Matches completed items (Doc 1672). | `Parity` | `src/search.ts:386-389`, `backend/search.py:521-525`; `explicitCompletion` reveals completed hits even when `showCompleted=false` (`src/search.ts:802,834`). | — |
| **`is:` Status** | `is:incomplete` / `-is:complete` | Matches non-completed items (Doc 1672). | `Parity` | `src/search.ts:390-397`, `backend/search.py:526-535`; also exposed in filter menu (`src/SearchControls.tsx:39`). | — |
| **`is:` Type** | `is:todo` | Matches items explicitly typed as to-do checkboxes (distinct from plain bullets in Workflowy). | `Partial` | `src/search.ts:390` & `backend/search.py:526` alias `is:todo` to `incomplete`, matching every uncompleted bullet because OneList has no distinct `todo` node type yet. | `GAP-05-07` |
| **`is:` Type** | `is:mirror` / `is:mirrored` | Matches mirrored nodes (Doc 1672). | `Parity` | `hasProperty` checks `occurrenceCounts.get(node.id) > 1` (`src/search.ts:696-697`, `backend/search.py:648-649`). | — |
| **`is:` Type** | `is:backlinks` / `is:backlink` | Matches nodes that have incoming backlinks (Doc 1672). | `Parity` | `hasProperty` checks `backlinkTargetIds.has(node.id)` (`src/search.ts:698-699`, `backend/search.py:650-651`). | — |
| **`is:` Type** | `is:board` / `is:code-block` | Matches board containers and code-block nodes. | `Parity` | `hasProperty` checks `layoutMode === 'board'` / `'code'` (`src/search.ts:700-703`, `backend/search.py:652-655`). | — |
| **`is:` Type** | `is:shared` / `is:embedded` / `is:h1` / `is:h2` | Matches shared nodes, embedded items, or heading types (Doc 1672 mentions `is:shared`). | `Missing` | Not parsed in `propertyFor` (`src/search.ts:212-222`); OneList is single-user local-first (no sharing model or `h1`/`h2` layout modes yet). | `GAP-05-07` |
| **`has:` Content** | `has:note` | Matches nodes with non-empty note text (Doc 1672). | `Parity` | `src/search.ts:213,688-689`, `backend/search.py:217,640-641`. | — |
| **`has:` Content** | `has:file` / `has:attachment` | Matches nodes with file attachments (Doc 1672). | `Parity` | `src/search.ts:214,690-691`, `backend/search.py:219,642-643`. | — |
| **`has:` Content** | `has:image` | Matches nodes with image attachments (Doc 1672). | `Parity` | `src/search.ts:215,692-693`, `backend/search.py:221,644-645`. | — |
| **`has:` Content** | `has:date` | Matches nodes containing at least one semantic date tag. | `Parity` | `src/search.ts:216,694-695`, `backend/search.py:223,646-647`. | — |
| **`has:` Content** | `has:link` | Matches nodes containing an external URL link or internal `[[` reference link. | `Missing` | Not in `PropertyOperator` (`src/search.ts:15`) or `propertyFor` (`src/search.ts:212-222`, `backend/search.py:216-231`), even though `link` and `reference` marks exist in `src/domain.ts:6-8`. | `GAP-05-07` |
| **`has:` Content** | `has:video` / `has:tweet` | Matches nodes with video attachments/embeds or embedded tweets (Doc 1672). | `Missing` | `backend/search.py:791-795` only tracks `attachment_node_ids` and `image_node_ids` (`image/*`), not `video/*` attachments or tweet embeds. | `GAP-05-07` |
| **`in:` Location** | `in:note:<term>` / `-in:note:<term>` | Searches only inside note fields (Doc 1672). | `Partial` | Single-word `in:note:foo` and `-in:note:foo` work (`src/search.ts:421-435`, `backend/search.py:562-575`). Fails on quoted phrases `in:note:"meeting agenda"`, and `backend/search.py:570` mislabels `-in:note:` token kind as `excluded` instead of `excludedInNote`. | `GAP-05-01`, `GAP-05-09` |
| **`in:` Location** | `in:backlink:<term>` | Searches based on text inside a node's backlinks (Doc 1672: `in:note: - Search for items based on location in item (backlink, note)`). | `Missing` | Not parsed in `src/search.ts` or `backend/search.py`, even though `allBacklinks` (`src/main.tsx:676`) and `backlinks` SQLite table (`backend/migration.py:114-121`) already exist. | `GAP-05-07` |
| **Formatting / Color** | `text:<color\|style>` | Search for text with specific formatting (`bold`, `italic`, `underline`, `code`) or text color (`text:red`, etc.) (Doc 1672). | `Missing` | Neither `src/search.ts`, `backend/search.py`, nor `SearchControls.tsx` recognizes `text:`. `Mark` (`src/domain.ts:4-9`) has `bold`/`italic`/`underline`/`code` but no text-color mark. | `GAP-05-06` |
| **Formatting / Color** | `highlight:<color>` / `color:<color>` | Search for text with specific highlight background color (Doc 1672) or colored tags (`color:`). | `Missing` | Not implemented in `src/search.ts`, `backend/search.py`, or `SearchControls.tsx`. `Mark` has no highlight mark; `tag_colors` (`backend/migration.py:148-152`) is not wired into search. | `GAP-05-06` |
| **Activity / Timestamps** | `changed:` / `last-changed:` | Search items by last modification timeframe (e.g., `changed:1d`, `last-changed:4h`, `last-changed:7d`, `-changed:7d`) (Doc 1672). | `Missing` | `nodes.updated_at` exists in SQLite (`backend/migration.py:34`) and updates on edits (`backend/app.py:315`), but is omitted from `snapshot()` (`backend/app.py:277-286`), `Node` (`src/domain.ts:13-19`), `src/search.ts`, and `backend/search.py`. | `GAP-05-02` |
| **Activity / Timestamps** | `created:` | Search items by creation timeframe (e.g., `created:1d`, `created:7d`, `created:2026-12-25`). | `Missing` | `nodes.created_at` exists in SQLite (`backend/migration.py:33`) but is omitted from `snapshot()`, `Node`, `src/search.ts`, and `backend/search.py`. | `GAP-05-02` |
| **Activity / Timestamps** | `completed:` (timeframe) | Search items completed within a timeframe (e.g., `completed:1d`, `completed:7d`). | `Missing` | `nodes.completed_at` IS already in SQLite and serialized as `Node.completedAt` (`src/domain.ts:17`), yet no `completed:<duration\|date>` operator exists. | `GAP-05-02` |
| **Date Operators** | Prefixed `date:`, `date-before:`, `date-after:`, `day-of-week:` | Filter semantic date tags by exact/range date, before/after bounds, or weekday (Doc 1672). | `Parity` | `parsePrefixedDateFilter` (`src/search.ts:224-245`, `backend/search.py:234-255`), autocomplete (`src/SearchControls.tsx:97-135`), filter bar prefixes (`src/SearchControls.tsx:555-573`). | — |
| **Date Operators** | Bare natural & numeric dates | `today`, `tomorrow`, `yesterday`, `this/next/last week/month/year`, `MM/DD`, `MM-DD`, `MM/DD/YY`, `MM-DD-YY`, `MM/DD/YYYY`, `MM-DD-YYYY`, `YYYY-MM-DD`, month/weekday names, years (Doc 1672). | `Partial` | Implemented in `matchBareDatePhrase` (`src/search.ts:259-342`) & `src/dates.ts` / `backend/dates.py`. Gaps: (1) Doc 1672 format legend includes `HH`/`mm` (time-of-day), not supported; (2) backend bare negated date `-Dec` adds `hasDate` to `query.properties` (`backend/search.py:578-581`) unlike frontend (`src/search.ts:442-447`). | `GAP-05-09`, `GAP-05-14` |
| **Date Operators** | Bare date ranges (`MM/DD - MM/DD`, etc.) | Matches date tags overlapping the range (Doc 1672). | `Partial` | 1- and 2-token endpoints work (`12/23 - 12/26`, `Dec 23 - Dec 26`) (`src/search.ts:266-291`, `backend/search.py:271-294`). Fails for 3-token endpoints (`Dec 25, 2026 - Jan 5, 2027`) and `to` separator (`Dec 23 to Dec 26`). | `GAP-05-09` |
| **Hierarchy** | Nested search (`>`) | `A > B` and `A > B > C` require ordered ancestor match; multi-word segments supported; requires spaces around `>` (Doc 1672). | `Parity` | `parseQuery` (`src/search.ts:365-374`, `backend/search.py:487-497`), `matchesAncestors` (`src/search.ts:751-764`, `backend/search.py:710-725`); E2E verified in `tests/e2e/workflowy-search.spec.ts:151-170`. | `GAP-05-09` *(highlight leakage)* |
| **Search UX** | `Esc` shortcut & live search | `Esc` opens search from anywhere; filters in real time; edit/add bullets & notes directly in results; `Esc` closes search (Doc 1671, Video `_P7rKm5y-3c`). | `Partial` | `src/main.tsx:1459-1504` opens search on `Esc` and keeps newly created/edited rows visible via `keepPlacementIds` (`src/main.tsx:794-799`). Subtle UX issue: pressing `Esc` while editing a bullet during an active search immediately wipes the query without focusing the search bar first or providing `Ctrl/Cmd+F` focus. | `GAP-05-09` |
| **Search UX** | Global vs. zoomed search | Searching at Home searches entire outline; searching while zoomed restricts to subtree (Doc 1671, Videos `_P7rKm5y-3c [01:07]`, `VrXLkKoVndk [01:48]`). | `Partial` | `searchRows(effectiveWorkspace, root, query, ...)` (`src/main.tsx:803`) scopes to `root`. Missing a "Search everywhere / across Home" action when zoomed (especially on 0 matches in zoomed section). | `GAP-05-13` |
| **Search UX** | Starred searches | Star any search to save as live sidebar shortcut; preserves scope & supports renaming (Doc 1671, Videos `_P7rKm5y-3c [02:24]`, `VrXLkKoVndk [02:16]`). | `Parity` | `toggleStarSearch` (`src/main.tsx:1999-2019`), `openStarredSearch` (`src/main.tsx:2021-2026`), `commitRenameStar` (`src/main.tsx:2028-2041`), sidebar UI (`src/main.tsx:4403-4510`), `QuickJumpModal` (`src/ProductivityModals.tsx:145-190`), `/api/starred` (`backend/app.py:1500-1565`). | — |

### 2B. Organization Features

| Feature | Workflowy Capability | Local Status | Local Codebase Evidence | Gap ID(s) |
| --- | --- | --- | --- | --- |
| **Drag-and-Drop** | Single row drag (`before` / `after` / `inside`) & board card drag | `Parity` | `beginPointerDrag` & `resolveDrop` (`src/drag.tsx:84-309`), `startBulletDrag` (`src/main.tsx:2590-2612`), `startDrag` (`src/main.tsx:3479-3493`), cycle check in `hasInvalidParent` (`src/drag.tsx:20-52`). | — |
| **Drag-and-Drop** | Multi-select drag, drop onto sidebar tree / breadcrumbs, hover auto-expand collapsed target | `Missing` | `startBulletDrag`/`startDrag` ignore `selectedIds`; `findDropTarget` (`src/drag.tsx:113-138`) only queries `[data-drag-kind="row"|"card"|"column"]` inside canvas (sidebar & breadcrumbs are not drop targets); no hover-expand timer on collapsed nodes. | `GAP-05-11`, `GAP-05-12` |
| **Move To** | Searchable Move To picker (`row menu`, `/move`, multi-select batch move) | `Partial` | `MovePickerModal` (`src/ProductivityModals.tsx:754-872`), `moveRowToDestination` (`src/main.tsx:2614-2619`), `batchMoveSelectedTo` (`src/main.tsx:2778-2801`). Missing keyboard shortcut (`Ctrl+Cmd+M` / `Alt+Ctrl+M`), top-vs-bottom placement toggle, >30 result handling / multi-word fuzzy path search, and create-destination inline. | `GAP-05-10` |
| **Multi-Select** | Bullet range/toggle selection & batch operations | `Partial` | Exists: `Alt+Click`, `Shift+Click`, `Shift+Up/Down`, cross-row pointer drag (`src/main.tsx:1219-1285,2626-2648,4073-4086`); `MultiSelectMenu` (`src/ProductivityModals.tsx:874-935`) has Complete, Indent, Outdent, Move to…, Code block, Delete. Missing: batch Duplicate, Mirror, Export/Copy, Expand/Collapse, batch `Alt+Shift+Up/Down` reorder, batch drag-drop, `Cmd/Ctrl+A` multi-step select-all, empty-margin marquee drag. | `GAP-05-11` |
| **Sort** | Sort children (A→Z, Z→A, by date, by completion, by created/modified) | `Missing` | Zero sort implementation in `src/main.tsx`, `src/editor/NodeRow.tsx`, `src/ProductivityModals.tsx`, or `backend/app.py`. | `GAP-05-08` |
| **Duplicate** | Duplicate node + full subtree (`Cmd/Ctrl+Shift+D`, row menu, `/duplicate`, batch duplicate) | `Missing` | Zero duplicate command or UI in `src/` or `backend/app.py`, even though `backend/graph.py:793-903` already has `clone_node_subtree()`. | `GAP-05-03` |
| **Export / Import** | Workspace OPML & plain text export/import; append import; node/subtree/selection export; formatted/Markdown export | `Partial` | `Interchange.tsx:33-49,214-294` + `backend/interchange.py:738-845,1054-1381`. Backend already implements `mode="append"` + `parentPlacementId`, but `Interchange.tsx` hardcodes `mode="clean"` (HTTP 409 on non-empty workspace!). Export is workspace-only (no zoomed/node/selection export, no Markdown/HTML export). | `GAP-05-05` |
| **Expand / Collapse All** | Single-node keyboard toggle (`Cmd/Ctrl+Space` or `Cmd/Ctrl+Up/Down`) & recursive Expand All / Collapse All (subtree + page) | `Missing` | Only single-node click `toggleCollapse` exists (`src/main.tsx:4181-4185`, `src/editor/NodeRow.tsx:535-543`). No keyboard collapse/expand shortcut, no double-click triangle expand/collapse all, no row-menu or page-level Expand All / Collapse All. | `GAP-05-04` |
| **Show / Hide Completed** | Toggle visibility across outline, search, and sidebar | `Partial` | Top-bar toggle (`src/SearchControls.tsx:432-442`), `localStorage` persistence (`loadShowCompleted`/`saveShowCompleted`), search summary toggle (`src/main.tsx:4761-4775`), sidebar filter (`src/main.tsx:4317`). Missing keyboard shortcut / Command Palette toggle and transient undo toast when completing while hidden. | `GAP-05-14` |

---

## 3. Actionable Gap Registry

### GAP-05-01 — Unquoted Word-Prefix vs. Quoted Exact-Substring Matching & Quoted Operator Tokenization

- **Priority**: `P0`
- **Topic & Source**: [Advanced search](https://community.workflowy.com/t/advanced-search/1672) — Sections *Basic search operators*, *Search for text*, and *Other search operators* (`in:note:`).
- **Expected Workflowy Behavior**:
  1. **Unquoted text** performs case-insensitive **word-prefix** matching (matching characters at the start of any word boundary, including after whitespace/punctuation, e.g., `re` matches `really` and `rebel`, and **does not** match `fire`).
  2. **Quoted text** (`"..."`) performs case-insensitive **exact character substring** matching anywhere inside or across words (`"all"` matches `alley`, `really`, `ball`; `"ry ti"` matches `story time`).
  3. **Quoted exclusions** (`-"exact phrase"`, `-"all"`) exclude nodes matching the exact substring inside quotes (NOT splitting on spaces or keeping literal `"` characters).
  4. **Quoted location operators** (`in:note:"meeting agenda"`, `-in:note:"draft copy"`) parse the entire quoted phrase as one note-text filter token rather than splitting on whitespace.
  5. **Highlighting** reflects the matching mode: unquoted `re` highlights only word-initial `re` prefixes (`**re**ally`, not `fi**re**`), while `"all"` highlights substring occurrences (`re**all**y`, `b**all**`).
  6. **Undo/Redo & Persistence**: Read-only search projection; URL `?q=` round-trips quotes and `-` intact.
- **Current Local Behavior**:
  - `src/search.ts:154-182` (`tokenizeQuery`) and `backend/search.py:139-174` (`tokenize_query`) only recognize quotes when `raw[index] === '"'`. Prefix-modified tokens (`-"foo bar"`, `in:note:"foo bar"`, `-in:note:"foo bar"`) enter the unquoted branch and split on whitespace, leaving stray `"` characters in token values.
  - `src/search.ts:37-52` (`QueryClause`) and `backend/search.py:177-196` (`_empty_clause`) store both quoted and unquoted terms in the same `text: string[]` / `excluded: string[]` arrays without recording match mode (`prefix` vs `exact`).
  - `src/search.ts:741,744` (`matchesClause`) and `backend/search.py:695,701` (`_matches_clause`) run raw substring `.includes()` / `in` for all text terms.
  - `src/search.ts:930-937` (`highlight`) and `src/editor/RichPreview.tsx:120-141` (`highlightTextSegment`) highlight every substring match regardless of word-prefix boundaries.
- **Verification Checklist**:
  - **Given** bullets `"really fast"`, `"rebel alliance"`, `"catch fire"`, `"story time"`, and a bullet with note `"Weekly meeting agenda notes"`:
    - **When** searching `re`: **Then** `"really fast"` and `"rebel alliance"` match; `"catch fire"` does **not** match; `RichPreview` highlights `re` at word starts only.
    - **When** searching `"all"`: **Then** `"rebel alliance"` matches (and `"ball"` / `"really"` match if present); searching `"ry ti"` matches `"story time"`.
    - **When** searching `-"story time"`: **Then** `"story time"` is excluded and `"story"` / `"time"` are NOT split into separate tokens; `query.tokens` contains one `excluded` token with `raw: '-"story time"'`.
    - **When** searching `in:note:"meeting agenda"`: **Then** the bullet with note `"Weekly meeting agenda notes"` matches, while a bullet whose title contains `"meeting agenda"` (empty note) does **not** match.
  - **Automated assertions**:
    - Unit tests in `tests/search.test.mjs` and `tests/backend/test_search.py` asserting identical `hits` and `tokens` between `src/search.ts` and `backend/search.py` for `re`, `"all"`, `"ry ti"`, `-"story time"`, `in:note:"meeting agenda"`, `-in:note:"meeting agenda"`, and Unicode word boundaries (e.g., CJK/accented words).
    - Playwright E2E test verifying visible `data-placement-id` rows and `<mark class="wf-inline-match">` inner text for unquoted vs quoted queries and URL `?q=` reload persistence.

---

### GAP-05-02 — Timestamp & Activity Search Operators (`created:`, `last-changed:` / `changed:`, `completed:`)

- **Priority**: `P0`
- **Topic & Source**: [Advanced search](https://community.workflowy.com/t/advanced-search/1672) — Section *Other search operators* (`changed:`); Workflowy activity search (`created:`, `last-changed:`, `completed:`).
- **Expected Workflowy Behavior**:
  1. Support activity timeframe operators (and their `-` negations):
     - `changed:<spec>` / `last-changed:<spec>` (matches `updatedAt`)
     - `created:<spec>` (matches `createdAt`)
     - `completed:<spec>` (matches `completedAt`; implicitly requires completed, and enables showing completed hits just like `is:complete`)
  2. Accepted `<spec>` values:
     - Relative durations: `<N>m` (minutes), `<N>h` (hours), `<N>d` (days), `<N>w` (weeks) — e.g., `changed:1d`, `last-changed:4h`, `created:7d`, `completed:2d` mean `timestamp >= now - duration`.
     - Calendar/natural dates via existing date parser: `today`, `yesterday`, `this week`, `YYYY-MM-DD`, `MM/DD/YYYY` — matching timestamps falling within that calendar day/range.
     - Optional `-changed:7d` / `-created:1d` exclusions (nodes NOT changed/created within that window).
  3. Expose `createdAt` and `updatedAt` ISO-8601 UTC timestamps on every `Node` in `/api/workspace`, workspace deltas, and `/api/search` so client-side real-time filtering and backend `/api/search` return identical results.
  4. Autocomplete in `SearchControls` suggests `changed:`, `last-changed:`, `created:`, `completed:` with common presets (`1h`, `1d`, `7d`, `30d`, `today`).
  5. **Persistence & Undo/Redo**: `created_at` is immutable across edits; `updated_at` refreshes on text/note/layout/completion mutations; `completed_at` sets on complete and clears on uncomplete (and restores cleanly on undo/redo).
- **Current Local Behavior**:
  - `backend/migration.py:27-35` already stores `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`, and `completed_at TEXT NULL` on `nodes`.
  - `backend/app.py:277-286` (`snapshot()`) and delta serialization omit `createdAt` and `updatedAt` from node DTOs; `src/domain.ts:13-19` (`Node`) only defines `completedAt`.
  - `backend/search.py:762-770` (`search_workspace`) does not read `created_at` or `updated_at` from SQLite rows.
  - Neither `src/search.ts` nor `backend/search.py` parses `created:`, `changed:`, `last-changed:`, or `completed:`, and `src/SearchControls.tsx:17-33` (`SEARCH_OPERATORS`) omits all four.
- **Verification Checklist**:
  - **Given** Node A created 10 days ago / updated 2 hours ago, Node B created 3 hours ago / updated 3 hours ago, and Node C completed 1 hour ago (while Node D was completed 10 days ago):
    - **When** searching `changed:1d` or `last-changed:4h`: **Then** Nodes A and B match; an untouched 10-day-old node does not.
    - **When** searching `created:1d`: **Then** Node B matches; Node A does not.
    - **When** searching `completed:1d` (even with `showCompleted=false`): **Then** Node C matches; Node D does not.
    - **When** searching `-changed:7d`: **Then** only nodes whose `updatedAt` is older than 7 days match.
    - **When** editing Node A and searching `changed:1h`: **Then** Node A immediately matches without requiring a full page reload.
  - **Automated assertions**:
    - Unit tests in `tests/search.test.mjs` and `tests/backend/test_search.py` with injectable deterministic `now` clock asserting `changed:`, `last-changed:`, `created:`, `completed:`, and negated variants across `m`/`h`/`d`/`w` and ISO dates.
    - API test in `tests/backend/test_routes.py` asserting `/api/workspace` nodes include `createdAt` & `updatedAt` and `/api/search?q=last-changed:1d` matches frontend `searchRows()`.
    - Playwright E2E test typing `last-changed:` in `[data-testid="search-input"]`, picking autocomplete, editing a bullet, and confirming live match.

---

### GAP-05-03 — Node & Subtree Duplication (`Duplicate` Action, Shortcut & Batch Duplicate)

- **Priority**: `P0`
- **Topic & Source**: [Organize your content](https://community.workflowy.com/t/organize-your-content/1673) — Core Workflowy outline organization (`Duplicate` vs. `Mirror` vs. `Templates`).
- **Expected Workflowy Behavior**:
  1. **Single-node duplicate**: Deep-clones the target node and its entire descendant subtree (preserving text, rich marks, notes, layout mode, completion state, attachments, and collapsed states; remapping internal references within the cloned subtree appropriately and generating fresh node/edge/placement IDs so edits to the duplicate do NOT sync back to the original — distinct from mirrors).
  2. **Placement**: Inserts the duplicated subtree as the immediate next sibling directly after the source placement (`rankBetween(source.rank, nextSibling?.rank)`), expanding/focusing the duplicated node at caret offset 0 (or end) via the Focus/Selection Manager.
  3. **Entry points**:
     - Row options menu (`[data-testid="mirror-menu"]`): `Duplicate` item (`data-testid="row-menu-duplicate"`).
     - Keyboard shortcut: `Cmd+Shift+D` (macOS) / `Alt+Shift+D` (Windows/Linux) while focused in a bullet or with multi-selected bullets.
     - Slash command: `/duplicate` (`data-testid="slash-duplicate"`).
     - Multi-select menu (`[data-testid="multi-select-menu"]`): `Duplicate` button (`data-testid="multi-select-duplicate"`) duplicating all top-level selected rows in order directly after the last selected sibling (or after each selected row).
  4. **Persistence & Undo/Redo**: Single atomic backend command (`op: 'duplicatePlacement'`, or batched for multi-select) recorded in `operations` history so one `Cmd/Ctrl+Z` deletes the entire duplicated subtree and restores the prior cursor; `Cmd/Ctrl+Shift+Z` redoes it.
- **Current Local Behavior**:
  - `src/domain.ts:30-45` (`Command`) has no `duplicatePlacement` op.
  - `backend/graph.py:793-903` ALREADY implements `clone_node_subtree(db, root_node_id, uploads_dir=...)` (used by `detach_placement`), proving the cloning primitive exists, but `backend/app.py` exposes no `duplicatePlacement` command.
  - `src/editor/NodeRow.tsx:765-809` (row menu), `src/ProductivityModals.tsx:591-677` (`slashCommandsFor`), `src/ProductivityModals.tsx:874-935` (`MultiSelectMenu`), and `src/main.tsx` have zero duplicate actions or shortcuts.
- **Verification Checklist**:
  - **Given** a parent bullet `"Template A"` with child `"Step 1"` (with note `"Details"`) and sibling `"After"`:
    - **When** triggering Duplicate via row menu, `/duplicate`, or `Cmd+Shift+D`: **Then** a new sibling `"Template A"` with child `"Step 1"` (and note `"Details"`) appears between original `"Template A"` and `"After"` with distinct `data-node-id` and `data-placement-id`.
    - **When** editing the duplicated `"Step 1"` to `"Step 1 copy"`: **Then** the original `"Step 1"` remains unchanged (not mirrored).
    - **When** pressing `Cmd/Ctrl+Z`: **Then** the entire duplicated subtree is removed in a single undo step and focus returns to the original node; `Cmd/Ctrl+Shift+Z` restores it.
    - **When** multi-selecting two sibling bullets and clicking `Duplicate` in `MultiSelectMenu`: **Then** both subtrees duplicate atomically in order and undo in a single step.
  - **Automated assertions**:
    - Backend unit test in `tests/backend/test_graph.py` & `tests/backend/test_routes.py` for `duplicatePlacement` (including deep subtrees, notes, marks, attachments, undo/redo, and mirrored-node duplication creating independent clones).
    - Playwright E2E test verifying row-menu duplicate, `Cmd+Shift+D`, `/duplicate`, reload persistence, independent editing, and single-step undo/redo.

---

### GAP-05-04 — Expand All / Collapse All (Subtree & Page Level) & Keyboard Collapse/Expand

- **Priority**: `P0`
- **Topic & Source**: [Organize your content](https://community.workflowy.com/t/organize-your-content/1673) & embedded video `Help - Organise with Tags` (`VrXLkKoVndk [03:04]` — collapsing nodes before reorganizing); standard Workflowy outline organization controls.
- **Expected Workflowy Behavior**:
  1. **Single-node keyboard toggle**: Pressing `Ctrl+Space` / `Cmd+Up` (collapse) / `Cmd+Down` (expand) (or `Ctrl+Up`/`Ctrl+Down` on non-Mac) toggles collapse on the currently focused node without requiring mouse click on `[data-testid="node-toggle"]`. (If node has no children, no-op.)
  2. **Subtree Expand All / Collapse All**:
     - Double-clicking `[data-testid="node-toggle"]` recursively expands (if collapsed or any descendant is collapsed) or collapses all descendant placements under that node.
     - Row options menu (`[data-testid="mirror-menu"]`) exposes `Expand all` / `Collapse all` when the node has descendants.
  3. **Page / Zoomed-Root Expand All / Collapse All**:
     - Page header overflow / options menu (or toolbar button) exposes `Expand all` and `Collapse all` affecting all collapsible placements under the current zoomed `root` (and `/expand-all` / `/collapse-all` or Command Palette access).
  4. **Focus, Persistence & Undo/Redo**:
     - Uses a single atomic `batch` of `setCollapsed` commands (or dedicated `setCollapsedSubtree` command) so all states persist to `placements.is_collapsed`, survive reload, and undo/redo in a single step.
     - Caret stays on the focused row (or moves safely to the collapsed ancestor if the caret was inside a collapsed descendant) via the Focus/Selection Manager.
- **Current Local Behavior**:
  - `src/main.tsx:4181-4185` (`toggleCollapse`) only flips `collapsed` on a single placement via click on `[data-testid="node-toggle"]` (`src/editor/NodeRow.tsx:535-543`).
  - `src/main.tsx:3650-4130` (`rowCommand`) has no keyboard shortcut for collapsing/expanding the focused node (only `Alt+Right`/`Alt+Left` zoom and `Alt+Shift+Up/Down` reorder).
  - No `Expand all` / `Collapse all` action exists in `NodeRow.tsx`, `main.tsx`, `ProductivityModals.tsx`, or `backend/app.py`.
- **Verification Checklist**:
  - **Given** a 3-level hierarchy `Root -> A -> B -> C` and `Root -> D -> E`:
    - **When** focused on `A` and pressing the collapse shortcut (`Cmd+Up` / `Ctrl+Space`): **Then** `A` sets `data-collapsed="true"` and `B`, `C` disappear from DOM; pressing expand restores them.
    - **When** invoking `Collapse all` on the page (or double-clicking `A`'s toggle): **Then** `A`, `B`, and `D` all set `data-collapsed="true"` and persist across page reload.
    - **When** invoking `Expand all`: **Then** all collapsible nodes under current `root` set `data-collapsed="false"` and `C`, `E` become visible.
    - **When** pressing `Cmd/Ctrl+Z` after `Collapse all`: **Then** the prior per-node collapsed states are restored in one undo step.
  - **Automated assertions**:
    - Playwright E2E test verifying single-node keyboard collapse/expand, subtree double-click & menu `Expand all`/`Collapse all`, page-level `Expand all`/`Collapse all`, caret preservation, reload persistence, and single-step undo/redo.

---

### GAP-05-05 — Non-Destructive Append Import UI & Subtree/Zoomed/Selection Export (OPML, Plain Text, Markdown/Formatted)

- **Priority**: `P0`
- **Topic & Source**: [Organize your content](https://community.workflowy.com/t/organize-your-content/1673) — Workflowy Import & Export organization workflows.
- **Expected Workflowy Behavior**:
  1. **Append / Merge Import into Active Workspace**: Users can import OPML or indented plain text directly into an existing non-empty workspace (either at Home or into the currently zoomed node / chosen destination) without clearing their existing outline, with full single-step Undo support.
  2. **Scoped Export (Node, Zoomed Page, and Multi-Selection)**:
     - Row options menu (`[data-testid="mirror-menu"]`) includes `Export` to export just that bullet and its subtree.
     - Zoomed page Export defaults to exporting the currently zoomed subtree (with a toggle for "Entire workspace").
     - `MultiSelectMenu` includes `Export` to copy/download only the selected items and their subtrees.
  3. **Export Formats**: Support **OPML**, **Plain text**, and **Formatted / Markdown** (preserving bold, italic, underline, code, links, notes, completion status, and headings/indentation), with both Copy to Clipboard and Download file options plus optional "Include completed items" toggle.
  4. **Persistence & Undo/Redo**: Append import records a delta in `operations` history so `Cmd/Ctrl+Z` cleanly removes all imported nodes.
- **Current Local Behavior**:
  - `backend/interchange.py:1067-1140,1340,1369` ALREADY accepts `mode: "append"` and `parentPlacementId` in `/api/import/plain` and `/api/import/opml`!
  - However, `src/Interchange.tsx:33-42` (`importWorkspace`) never sends `mode` or `parentPlacementId` (always defaults to `mode: "clean"`), and `src/Interchange.tsx:214-268` explicitly labels the dialog `"Import into clean workspace"`. Importing into any non-empty workspace fails with HTTP `409 "Import requires a clean workspace"` (`backend/interchange.py:1080`).
  - `backend/app.py:1261-1283` (`/api/export/plain`, `/api/export/opml`) accepts NO `rootPlacementId` or `placementIds` query parameter and always exports the entire workspace (`snapshot(db)`).
  - No Markdown / Formatted HTML export exists in `backend/interchange.py` or `src/Interchange.tsx`; no row-menu or multi-select `Export` button exists in `src/editor/NodeRow.tsx` or `src/ProductivityModals.tsx`.
- **Verification Checklist**:
  - **Given** a non-empty workspace with existing bullet `"Existing"` and zoomed section `"Project X"`:
    - **When** opening Import dialog, choosing **Append to current page** (or Home), and importing indented plain text or OPML: **Then** imported bullets appear under `"Project X"` without deleting `"Existing"`, survive reload, and are completely removed by one `Cmd/Ctrl+Z`.
    - **When** opening `Export` from `"Project X"`'s row menu (or while zoomed into `"Project X"`): **Then** exported OPML / Plain text / Markdown contains ONLY `"Project X"` and its subtree (not `"Existing"`).
    - **When** selecting 2 bullets via multi-select and clicking `Export`: **Then** output contains only the 2 selected subtrees.
    - **When** exporting as Markdown: **Then** bold (`**...**`), italic (`*...*`), inline code (`` `...` ``), links (`[text](url)`), and notes render cleanly.
  - **Automated assertions**:
    - Backend tests in `tests/backend/test_interchange.py` & `tests/backend/test_routes.py` for `/api/export/opml?rootPlacementId=...`, `/api/export/plain?rootPlacementId=...`, `/api/export/markdown`, and `/api/import/*` with `mode="append"` + undo.
    - Playwright E2E test in `tests/e2e/m5-interchange-ui.spec.ts` verifying non-destructive append import into a non-empty workspace, row-menu subtree export, and Markdown copy/download.

---

### GAP-05-06 — Formatting, Styling & Color Search Operators (`text:`, `highlight:`, `color:`)

- **Priority**: `P1`
- **Topic & Source**: [Advanced search](https://community.workflowy.com/t/advanced-search/1672) — Sections *Search based on format* and *Other search operators*; [Organize your content](https://community.workflowy.com/t/organize-your-content/1673) + video `VrXLkKoVndk [00:58]` (tag colorization).
- **Expected Workflowy Behavior**:
  1. **`text:` operator**:
     - Formatting styles: `text:bold`, `text:italic`, `text:underline`, `text:code` match nodes containing a non-empty mark of that kind in title or note (and `-text:bold` excludes them).
     - Text colors: `text:<color>` (e.g., `text:red`, `text:blue`, `text:green`, `text:orange`, `text:yellow`, `text:purple`, `text:pink`, `text:teal`, `text:sky`, `text:gray`) matches nodes containing text formatted with that text color (once text-color marks are supported).
  2. **`highlight:` operator**:
     - `highlight:<color>` (e.g., `highlight:yellow`, `highlight:green`) matches nodes containing text highlighted in that background color, and also optionally matches colored tags if `color:` / `highlight:` applies to them.
  3. **`color:` operator**:
     - `color:<color>` (e.g., `color:red`, `color:blue`, or `color:any`) matches nodes containing text color, highlight color, OR a tag colorized with `<color>` in `tag_colors` (e.g., matching `#wf` colored blue from `TagColorMenu`).
  4. **Autocomplete & Filter Menu**: Typing `text:`, `highlight:`, or `color:` in `[data-testid="search-input"]` opens operator value autocomplete listing supported styles/colors; negated variants (`-text:bold`, `-highlight:yellow`, `-color:red`) work identically.
- **Current Local Behavior**:
  - `src/domain.ts:4-9` (`Mark`) supports `bold`, `italic`, `underline`, `code`, `link`, `tag`, `mention`, `reference`, `date` — it has NO `textColor` or `highlight` mark kinds yet (only tag pill colors stored in `tag_colors` table, `backend/migration.py:148-152`, rendered via `TAG_COLOR_SWATCHES` in `src/ProductivityModals.tsx:937-948`).
  - `src/search.ts` and `backend/search.py` do not parse `text:`, `highlight:`, or `color:` at all (they fall through as plain literal text tokens, matching nothing).
  - `src/SearchControls.tsx:17-33` (`SEARCH_OPERATORS`) and `operatorTokenAtCaret` (`L88-145`) do not include `text:`, `highlight:`, or `color:`.
- **Verification Checklist**:
  - **Given** Node 1 with **bold** text, Node 2 with *italic* text, Node 3 with `#wf` colored `blue` via `TagColorMenu`, and (once text/highlight marks exist) Node 4 with red text and Node 5 with yellow highlight:
    - **When** searching `text:bold`: **Then** only Node 1 matches; searching `-text:bold` excludes Node 1.
    - **When** searching `color:blue`: **Then** Node 3 matches (via `tag_colors`); changing `#wf` color to `red` immediately updates `color:blue` / `color:red` search results.
    - **When** searching `text:red` / `highlight:yellow`: **Then** Node 4 / Node 5 match respectively.
    - **When** typing `text:` in search input: **Then** autocomplete lists `text:bold`, `text:italic`, `text:underline`, `text:code`, and supported color values.
  - **Automated assertions**:
    - Unit tests in `tests/search.test.mjs` and `tests/backend/test_search.py` covering `text:bold/italic/underline/code`, `color:<swatch>`, `text:<color>`, `highlight:<color>`, and negated forms.
    - Playwright E2E test applying Bold and tagging `#wf` with Blue, searching `text:bold` and `color:blue`, and verifying both autocomplete and matching rows.

---

### GAP-05-07 — Additional Type, Content & Location Operators (`has:link`, `has:video`, `in:backlink:`, `is:todo` Semantics)

- **Priority**: `P1`
- **Topic & Source**: [Advanced search](https://community.workflowy.com/t/advanced-search/1672) — Sections *Search based on format* and *Other search operators* (`is:`, `has:`, `in:note:` mentioning `(backlink, note)`).
- **Expected Workflowy Behavior**:
  1. **`has:link`**: Matches nodes containing either an external `link` mark (URL) or an internal `reference` mark (`[[...]]`) in title or note; `-has:link` excludes them.
  2. **`has:video`**: Matches nodes containing a video attachment (`mime_type LIKE 'video/%'`) or embedded video URL (e.g., YouTube/Vimeo link).
  3. **`in:backlink:<term>`** (and `in:backlink:"phrase"`, `-in:backlink:<term>`): Matches target nodes whose incoming backlink source nodes (or backlink display texts) match `<term>` (matching Doc 1672's *"Search for items based on location in item (backlink, note)"*).
  4. **`is:todo` vs. `is:incomplete`**: Once a dedicated `todo` node/layout type exists (separate from plain bullets), `is:todo` should match only todo-typed nodes (while `is:incomplete` / `-is:complete` continues to match any uncompleted item); document and keep `is:shared` / `has:tweet` explicitly gated on multi-user sharing / embed support.
- **Current Local Behavior**:
  - `src/search.ts:15,212-222,686-705` and `backend/search.py:216-231,639-656` support only `has:note`, `has:file`, `has:image`, `has:date`, `is:mirror`, `is:backlinks`, `is:board`, `is:code-block`.
  - `has:link`, `has:video`, and `in:backlink:` are completely unparsed (treated as literal text).
  - `backend/search.py:791-795` builds `attachment_node_ids` and `image_node_ids` from `attachments.mime_type`, but does not build `video_node_ids`.
  - `src/search.ts:390` and `backend/search.py:526` alias `is:todo` directly to `incomplete`, so `is:todo` matches every plain uncompleted bullet.
- **Verification Checklist**:
  - **Given** Node A with external link `https://example.com`, Node B with internal link `[[Target]]`, Node C with uploaded `.mp4` attachment, and `Target` linked from `"Sprint review notes [[Target]]"`:
    - **When** searching `has:link`: **Then** Nodes A and B match; plain bullets do not.
    - **When** searching `has:video`: **Then** Node C matches.
    - **When** searching `in:backlink:sprint` or `in:backlink:"sprint review"`: **Then** `Target` matches; nodes without a matching backlink source do not.
    - **When** searching `-has:link`: **Then** Nodes A and B are excluded.
  - **Automated assertions**:
    - Unit tests in `tests/search.test.mjs` and `tests/backend/test_search.py` for `has:link`, `-has:link`, `has:video`, `in:backlink:<term>`, `in:backlink:"phrase"`, and `-in:backlink:<term>`.
    - Playwright E2E test verifying `has:link` and `in:backlink:` in live search and autocomplete suggestions in `SearchControls`.

---

### GAP-05-08 — Sort Children Action (Alphabetical A→Z / Z→A, By Date, By Completion, By Timestamp)

- **Priority**: `P1`
- **Topic & Source**: [Organize your content](https://community.workflowy.com/t/organize-your-content/1673) — Core Workflowy bullet-menu organization (`Sort A-Z` / `Sort Z-A` and structured sorting).
- **Expected Workflowy Behavior**:
  1. **Entry points**:
     - Row options menu (`[data-testid="mirror-menu"]`) on any parent node with ≥ 2 children (and page header menu for sorting the current zoomed root's children): **Sort** submenu offering:
       - `A → Z` (case-insensitive natural/locale alphabetical by title)
       - `Z → A`
       - `Date (earliest first)` / `Date (latest first)` (items with semantic date tags ordered by earliest `date`, undated items placed at bottom)
       - `Incomplete first` (moves completed items to bottom while preserving relative order within groups)
       - `Newest created` / `Recently changed`
     - Slash command `/sort` (triggers A→Z or opens sort picker).
  2. **Semantics**:
     - Re-ranks only direct children of the target parent placement (or all visible top-level children when triggered at zoomed root), preserving each child's own subtree and mirror relationships.
     - Stable sort for ties (preserving existing rank order).
  3. **Persistence & Undo/Redo**:
     - Executes as a single atomic `batch` of `movePlacement` / dedicated `sortChildren` backend command so the entire reorder persists in SQLite (`placements.rank` and `child_edges.rank` for mirrored parents!) and undoes/redoes in a single `Cmd/Ctrl+Z` / `Cmd/Ctrl+Shift+Z` step.
- **Current Local Behavior**:
  - Completely missing. Searching the codebase yields zero sort commands or UI controls (`src/main.tsx:960` only sorts mirror picker candidates).
  - `src/editor/NodeRow.tsx:765-809` (row menu) and `src/ProductivityModals.tsx:591-677` (`slashCommandsFor`) have no Sort actions.
- **Verification Checklist**:
  - **Given** parent `"Tasks"` with children `["Zebra", "alpha", "Beta"]`:
    - **When** opening `"Tasks"` row menu → **Sort → A → Z**: **Then** visible children reorder to `["alpha", "Beta", "Zebra"]` and persist in that order after reload.
    - **When** invoking **Sort → Z → A**: **Then** children reorder to `["Zebra", "Beta", "alpha"]`.
    - **When** pressing `Cmd/Ctrl+Z`: **Then** original order `["Zebra", "alpha", "Beta"]` is restored in a single undo step.
    - **When** sorting children with dates `[2026-12-30, (no date), 2026-12-20]` by **Date (earliest first)**: **Then** order becomes `[2026-12-20, 2026-12-30, (no date)]`.
    - **When** sorting a mirrored parent's children: **Then** all mirror occurrences reflect the new sorted order consistently.
  - **Automated assertions**:
    - Backend test in `tests/backend/test_graph.py` verifying `sortChildren` / batch re-rank updates both `placements` and `child_edges` without rank collisions and reverses cleanly on undo.
    - Playwright E2E test verifying row-menu Sort A→Z, Z→A, Date, Incomplete-first, reload persistence, and single-step undo.

---

### GAP-05-09 — Frontend/Backend Search Parity, Highlighting Precision, Multi-Token Date Ranges & `Esc` Search Flow

- **Priority**: `P1`
- **Topic & Source**: [Search your notes](https://community.workflowy.com/t/search-your-notes/1671) & [Advanced search](https://community.workflowy.com/t/advanced-search/1672); Video `Help - Search` (`_P7rKm5y-3c [00:58]–[01:05]`).
- **Expected Workflowy Behavior**:
  1. **Strict Frontend/Backend Parity**: `src/search.ts` (`parseQuery`, `searchRows`) and `backend/search.py` (`parse_query`, `search_workspace`) must produce identical `query.tokens`, `query.properties`, `hits`, and `rows` for every query.
  2. **Bare Date Range Parsing**: Support 3-token endpoints (e.g., `Dec 25, 2026 - Jan 5, 2027`, `in 2 days - in 5 days`) and `to` separator (`Dec 23 to Dec 26`) consistently with `parseDateInput` (`src/dates.ts:276-294`).
  3. **Clause-Scoped Highlighting**:
     - For nested search `Projects > @sam`, highlight `Projects` on matching ancestor rows and `@sam` on matching descendant rows — do NOT falsely highlight ancestor-only terms inside descendants or highlight terms from a non-matching `OR` branch.
  4. **Search Bar Focus & `Esc` Flow**:
     - Provide a reliable shortcut (`Ctrl/Cmd+F` or `Esc` behavior) to jump to and edit the active search query without immediately wiping it; when `Esc` is pressed while editing a bullet during an active search, clarify/align whether 1st `Esc` focuses/selects search input (or blurs bullet) and 2nd `Esc` clears search, preventing accidental loss of complex multi-operator queries.
- **Current Local Behavior**:
  - **Parity bug 1**: `backend/search.py:578-581` appends `"hasDate"` to `current["properties"]` and `query["properties"]` for bare negated dates (`-Dec`), whereas `src/search.ts:442-447` explicitly sets `{ ...bare.filter, requireDate: true }` *without* adding `"hasDate"` to `query.properties`.
  - **Parity bug 2**: `backend/search.py:570` sets `kind = "excluded"` for `-in:note:foo`, whereas `src/search.ts:429` sets `kind = "excludedInNote"`.
  - **Date range limitation**: `src/search.ts:268-291` and `backend/search.py:273-294` only loop `leftLen in (2, 1)` and `rightLen in (2, 1)` with literal `"-"` separator, failing on `Dec 25, 2026 - Jan 5, 2027` (3 tokens) and `Dec 23 to Dec 26`.
  - **Highlight leakage**: `src/search.ts:914-960` (`highlight`), `src/editor/RichPreview.tsx:314`, and `src/editor/NoteEditor.tsx:69` iterate over flattened `query.text` / `query.tags` (merging all `OR` branches and `>` ancestor clauses). Furthermore, `NodeRow.tsx:419` only passes `searchQuery` to `RichPreview` when `searchHit` is true, so matching ancestor nodes in `Projects > @sam` do NOT highlight `Projects` at all!
  - **`Esc` query wipe**: `src/main.tsx:1492-1496` immediately calls `updateQuery('')` on a single `Esc` keypress from inside any bullet when `query` is non-empty, with no `Ctrl/Cmd+F` override to focus `[data-testid="search-input"]` when refining a query.
- **Verification Checklist**:
  - **Given** a workspace with `Projects > Review Projects @sam` and a date tag `2026-12-28`:
    - **When** calling both frontend `parseQuery('-Dec')` / `parseQuery('-in:note:foo')` and backend `parse_query(...)`: **Then** `tokens`, `properties`, and `excludedDateFilters` match identically (`'hasDate'` is NOT in `query.properties`, and `-in:note:foo` has `kind: 'excludedInNote'`).
    - **When** searching `Dec 25, 2026 - Jan 5, 2027` or `Dec 23 to Dec 30`: **Then** both frontend and backend parse a single `date` range token and match `2026-12-28`.
    - **When** searching `Projects > @sam`: **Then** ancestor `"Projects"` highlights `Projects`, descendant `"Review Projects @sam"` highlights `@sam` (not `Projects` unless `Projects` is also in the leaf clause).
    - **When** pressing `Ctrl/Cmd+F` (or designated focus-search shortcut) during an active search: **Then** `[data-testid="search-input"]` receives focus with query preserved and selected for fast refinement.
  - **Automated assertions**:
    - Cross-engine parity test suite comparing `src/search.ts` vs `/api/search` JSON outputs across 20+ complex queries (`-Dec`, `-in:note:x`, `A > B`, `A OR B`, 3-token date ranges, `to` ranges).
    - Playwright E2E test asserting ancestor vs leaf `<mark>` highlighting in `Projects > @sam` and non-destructive search refinement shortcut.

---

### GAP-05-10 — Move To Enhancements (Keyboard Shortcut, Top vs. Bottom Placement, Fuzzy Path Search & Inline Destination Creation)

- **Priority**: `P1`
- **Topic & Source**: [Organize your content](https://community.workflowy.com/t/organize-your-content/1673) — Workflowy `Move to` organization flow.
- **Expected Workflowy Behavior**:
  1. **Keyboard Shortcut**: `Ctrl+Cmd+M` (macOS) / `Alt+Ctrl+M` (Windows/Linux) opens `MovePickerModal` directly for the focused bullet (or for all selected bullets when multi-select is active).
  2. **Top vs. Bottom placement**: Allow placing moved item(s) at the **top** or **bottom** of the chosen destination (e.g., `Enter` = bottom/top default, `Shift+Enter` or toggle = opposite end, matching Workflowy's Move To placement choice).
  3. **Smart Path Ranking & Uncapped Filtering**: Support multi-word tokenized matching across breadcrumb path segments (e.g., typing `"work seo"` matches `Home / Work / SEO`), rank exact/prefix title hits and starred pages first (like `QuickJumpModal`), and render structured breadcrumbs instead of truncating naive `.includes()` matches to 30 flat strings.
  4. **Persistence & Undo/Redo**: Single atomic move command (expanding destination if collapsed) with full single-step undo/redo and caret restoration.
- **Current Local Behavior**:
  - `src/ProductivityModals.tsx:754-872` (`MovePickerModal`) is only reachable via row menu (`Move`), `/move`, or `MultiSelectMenu` — no keyboard shortcut in `src/main.tsx`.
  - `src/main.tsx:2614-2619` (`moveRowToDestination`) and `L2788-2793` (`batchMoveSelectedTo`) always append to the end (`rankBetween(last?.rank, undefined)`).
  - `src/ProductivityModals.tsx:788-792` uses naive `d.label.toLowerCase().includes(q)` and hard-slices `.slice(0, 30)` without ranking by title match or starred status.
- **Verification Checklist**:
  - **Given** focused bullet `"Note 1"` and destination `"Home / Work / SEO"` with existing children `["First", "Last"]`:
    - **When** pressing `Ctrl+Cmd+M` (or `Alt+Ctrl+M`): **Then** `[data-testid="move-picker"]` opens with focus in `[data-testid="move-picker-input"]`.
    - **When** typing `work seo`: **Then** `"SEO"` (with breadcrumb `Home › Work`) appears as top match.
    - **When** confirming with **Move to top** (`Shift+Enter` or toggle): **Then** `"Note 1"` becomes the first child before `"First"`; default `Enter` places it after `"Last"`.
    - **When** pressing `Cmd/Ctrl+Z`: **Then** `"Note 1"` returns to its original parent and rank.
  - **Automated assertions**:
    - Playwright E2E test verifying `Ctrl+Cmd+M` / `Alt+Ctrl+M` trigger (single & multi-select), multi-word path search `"work seo"`, top-vs-bottom placement, reload persistence, and undo.

---

### GAP-05-11 — Multi-Select Organization Enhancements (Batch Drag-Drop, Batch Reorder, Batch Actions, `Cmd/Ctrl+A` & Canvas-Margin Marquee)

- **Priority**: `P1`
- **Topic & Source**: [Organize your content](https://community.workflowy.com/t/organize-your-content/1673) — Multi-bullet selection & bulk reorganization.
- **Expected Workflowy Behavior**:
  1. **Batch Drag-and-Drop**: Dragging the bullet or drag-handle of any row in `selectedIds` drags **all** top-level selected rows together (showing a multi-item badge preview like `"3 items"`) and drops them sequentially at the target `before`/`after`/`inside` location as a single atomic `batch` command.
  2. **Batch Keyboard Reorder**: `Alt+Shift+ArrowUp` / `Alt+Shift+ArrowDown` when `selectedIds.size > 0` moves the contiguous/top-level selected group up or down among siblings atomically.
  3. **Expanded `MultiSelectMenu` Actions**: In addition to Complete, Indent, Outdent, Move to…, Code block, and Delete, provide:
     - **Duplicate** (`GAP-05-03`)
     - **Mirror** (open destination picker to mirror all selected top-level items)
     - **Export / Copy** (`GAP-05-05`)
     - **Expand all / Collapse all** (`GAP-05-04`)
  4. **Multi-step `Cmd/Ctrl+A`**:
     - 1st `Cmd/Ctrl+A` selects all text inside the active bullet (native).
     - 2nd `Cmd/Ctrl+A` (when all text in the bullet is already selected) selects all sibling bullets (or all visible bullets under current zoomed root) into `selectedIds`.
  5. **Canvas-Margin Marquee Selection**: Pointer drag starting in the empty margin beside bullets (inside `<article class="wf-page">`) initiates multi-row selection, not only drags starting strictly inside a `[data-testid="node-row"]`.
- **Current Local Behavior**:
  - `src/main.tsx:2590-2612` (`startBulletDrag`) and `L3479-3493` (`startDrag`) always drag only a single `placementId`, ignoring `selectedIdsRef.current`.
  - `src/main.tsx:3657-3674` (`Alt+Shift+ArrowUp/Down`) only moves the single focused `placement.id`.
  - `src/ProductivityModals.tsx:874-935` (`MultiSelectMenu`) only offers Complete, Indent, Outdent, Move to…, Code block, Delete, Clear.
  - `src/main.tsx:1219-1285` cross-row pointer drag requires `target.closest('[data-testid="node-row"]')` on `pointerdown`, so dragging from empty page margin does nothing.
  - No multi-step `Cmd/Ctrl+A` handler exists in `src/main.tsx`.
- **Verification Checklist**:
  - **Given** siblings `["A", "B", "C", "D"]` with `"A"` and `"B"` selected (`data-selected="true"`):
    - **When** dragging `"A"`'s bullet/handle after `"D"`: **Then** both `"A"` and `"B"` move after `"D"` in order `["C", "D", "A", "B"]`, with a single `Cmd/Ctrl+Z` restoring `["A", "B", "C", "D"]`.
    - **When** pressing `Alt+Shift+ArrowDown`: **Then** `["A", "B"]` move below `"C"` together (`["C", "A", "B", "D"]`).
    - **When** pressing `Cmd/Ctrl+A` twice inside `"A"`: **Then** 1st press selects `"A"`'s text; 2nd press selects all visible sibling rows into `selectedIds` and opens `[data-testid="multi-select-menu"]`.
    - **When** dragging from the left/right whitespace margin of `.wf-page` across rows `"A"`–`"C"`: **Then** rows `"A"`, `"B"`, `"C"` become selected.
  - **Automated assertions**:
    - Playwright E2E test verifying batch drag-drop, batch `Alt+Shift+ArrowUp/Down`, 2-step `Cmd/Ctrl+A`, margin marquee drag, and single-step undo.

---

### GAP-05-12 — Drag-and-Drop to Sidebar Tree & Breadcrumbs + Hover Auto-Expand on Collapsed Targets

- **Priority**: `P1`
- **Topic & Source**: [Organize your content](https://community.workflowy.com/t/organize-your-content/1673) & video `Help - Organise with Tags` (`VrXLkKoVndk [01:13]–[01:25]`, `[03:07]–[03:17]` — dragging bullets into folders/collections).
- **Expected Workflowy Behavior**:
  1. **Drop onto Sidebar Tree Items**: Dragging a bullet (or multi-selection) onto any `[data-testid="sidebar-tree-item"]` or the sidebar `Home` row highlights the target and drops the bullet as a child of that sidebar node (allowing moving items out of a zoomed section without opening Move To).
  2. **Drop onto Breadcrumbs**: Dragging a bullet onto any ancestor `[data-testid="breadcrumb-item"]` (including `Home`) highlights the breadcrumb and moves the bullet into that ancestor placement.
  3. **Hover Auto-Expand**: Holding a dragged item over a collapsed bullet (`data-collapsed="true"`) or collapsed sidebar node for ~500ms automatically expands it so the user can drop into a specific position among its children.
  4. **Cycle Protection & Undo**: All sidebar/breadcrumb drops enforce `hasInvalidParent` cycle checks (`src/drag.tsx:20-52`) and commit a single undoable move command.
- **Current Local Behavior**:
  - `src/drag.tsx:113-138` (`findDropTarget`) only queries `[data-drag-kind="row"]`, `[data-drag-kind="card"]`, and `[data-drag-kind="column"]`.
  - Sidebar items (`src/main.tsx:4333-4374`, `data-testid="sidebar-tree-item"`) and breadcrumbs (`src/main.tsx:4564-4590`, `data-testid="breadcrumb-item"`) have no `data-drag-kind` drop attributes and cannot receive pointer drops.
  - `src/drag.tsx:241-290` (`onMove`) has no dwell timer to auto-expand collapsed targets on hover.
- **Verification Checklist**:
  - **Given** user is zoomed into `"Inbox"` containing `"Idea 1"`, with sidebar open showing `"Projects"` and breadcrumb showing `Home › Inbox`:
    - **When** dragging `"Idea 1"` onto sidebar item `"Projects"`: **Then** `"Projects"` shows drop highlight (`data-drop="inside"`), releasing moves `"Idea 1"` into `"Projects"`, and `"Idea 1"` disappears from `"Inbox"`.
    - **When** dragging `"Idea 2"` onto the `Home` breadcrumb: **Then** `"Idea 2"` moves to top-level `Home`.
    - **When** dragging `"Idea 1"` over a collapsed parent `"Folder"` and pausing 600ms: **Then** `"Folder"` expands so `"Idea 1"` can be dropped between its children.
    - **When** dragging `"Folder"` onto its own descendant in the sidebar: **Then** drop highlight is rejected (no-op).
  - **Automated assertions**:
    - Unit tests for `resolveDrop` with `kind: 'sidebar'` / `kind: 'breadcrumb'` targets and cycle rejection.
    - Playwright E2E test verifying drag from zoomed canvas to sidebar item, drag to `Home` breadcrumb, hover auto-expand on a collapsed node, reload persistence, and undo.

---

### GAP-05-13 — Global Search Escape Hatch from Zoomed Section & Search Filter UI Completeness

- **Priority**: `P2`
- **Topic & Source**: [Search your notes](https://community.workflowy.com/t/search-your-notes/1671) — Sections *Filtering* & *Searching within a section*; [Advanced search](https://community.workflowy.com/t/advanced-search/1672); Video `Help - Search` (`_P7rKm5y-3c [01:07]–[01:23]`).
- **Expected Workflowy Behavior**:
  1. **Zoomed-Scope Banner & "Search everywhere" Action**: When zoomed into a non-Home node with an active search query:
     - Show a clear scope indicator (e.g., `Searching in "<Node Title>"`) and a one-click **`Search everywhere`** (or `Search all of Home`) action — both in the search summary bar and in the empty state (`[data-testid="search-empty-state"]`) when 0 matches exist in the zoomed section (optionally displaying count of global matches, e.g., `"0 matches here · 4 matches across Home"`).
  2. **Complete Filter Menu & Operator Discovery**: Update `SearchControls.tsx` filter popover (`[data-testid="search-filter-menu"]`) and `SEARCH_OPERATORS` autocomplete to surface all implemented operators as they land: `text:`, `highlight:`, `color:`, `created:`, `last-changed:` / `changed:`, `completed:`, `has:link`, `has:video`, `in:backlink:`, plus concise syntax tips for `OR`, `-`, `"..."`, and `>` nested search.
- **Current Local Behavior**:
  - `src/main.tsx:4720-4726` (`search-empty-state`) only displays `"No matching bullets"` + `"Clear search"` even when zoomed into a small node where matches exist elsewhere in Home.
  - `src/main.tsx:4750-4787` (`wf-search-summary`) shows match count, completed count, and mirror count, with no zoomed-scope indicator or `"Search everywhere"` button.
  - `src/SearchControls.tsx:17-33` (`SEARCH_OPERATORS`) and `L444-575` (`search-filter-menu`) only expose 10 presets + 6 date presets + 4 date prefixes.
- **Verification Checklist**:
  - **Given** `"Projects"` contains `"alpha"` and `"Ideas"` contains `"beta"`, and user is zoomed into `"Ideas"`:
    - **When** searching `alpha`: **Then** empty state shows `"No matching bullets in Ideas"` plus a `"Search everywhere (1 match)"` button (`data-testid="search-everywhere-button"`).
    - **When** clicking `"Search everywhere"`: **Then** root navigates to `Home` keeping `query="alpha"` intact and displays `"Projects" > "alpha"`.
  - **Automated assertions**:
    - Playwright E2E test verifying zoomed 0-match empty state, global match hint, clicking `[data-testid="search-everywhere-button"]`, and filter menu operator coverage.

---

### GAP-05-14 — Show/Hide Completed Shortcut & Hidden-Completion Toast + Date Time-of-Day (`HH:mm`) Support

- **Priority**: `P2`
- **Topic & Source**: [Advanced search](https://community.workflowy.com/t/advanced-search/1672) — Section *Search for a date* (format legend explicitly defines `HH = hour, mm = minute`); Show/Hide Completed workflow.
- **Expected Workflowy Behavior**:
  1. **Show/Hide Completed Keyboard Accessibility**: Expose a toggle action in the keyboard shortcut / quick-jump / command menu (e.g., `Cmd/Ctrl+O` or Command Palette `"Toggle show completed"`) and list it in `ShortcutsDrawer` (`src/ProductivityModals.tsx:314-362`).
  2. **Transient Feedback on Complete While Hidden**: When `showCompleted === false` and a user completes a bullet (`Cmd/Ctrl+Enter`), show a brief toast (`"Completed — Undo"` / `"Show completed"`) so the suddenly hidden item is recoverable without confusion.
  3. **Optional Time-of-Day (`HH:mm`) on Date Tags**: Allow optional `time` metadata (`HH:mm`, 24h or 12h AM/PM) on `date` marks and date search parsing as referenced in Doc 1672's date legend (`HH = hour, mm = minute`).
- **Current Local Behavior**:
  - `src/SearchControls.tsx:432-442` (`completed-visibility-toggle`) is mouse/focus-click only; no keyboard shortcut or `ShortcutsDrawer` entry exists.
  - Completing a bullet when `showCompleted=false` (`src/main.tsx:3724-3728`) immediately hides it with no toast notification.
  - `src/dates.ts` and `backend/dates.py` only parse calendar dates (`YYYY-MM-DD`, no `HH:mm` time component).
- **Verification Checklist**:
  - **Given** `showCompleted` is `false` and bullet `"Task 1"` is focused:
    - **When** pressing `Cmd/Ctrl+Enter`: **Then** `"Task 1"` hides and a toast appears with `"Completed"` (and Undo / Show completed affordance).
    - **When** pressing the Show/Hide Completed shortcut (or invoking via Quick Jump/Command Palette): **Then** `[data-testid="completed-visibility-toggle"]` flips `data-state="shown"` and `"Task 1"` becomes visible.
    - **When** inserting/searching a date with time (e.g., `2026-12-26 14:30`): **Then** the time component is preserved on the date mark and searchable.
  - **Automated assertions**:
    - Unit tests in `tests/dates.test.mjs` for optional `HH:mm` parsing and serialization.
    - Playwright E2E test verifying Show/Hide Completed shortcut toggle + toast when completing while hidden.

---

## 4. Gap Summary by Priority

| Priority | Count | Gap IDs |
| --- | ---: | --- |
| **P0** (Core Search & Organize Parity) | **5** | `GAP-05-01`, `GAP-05-02`, `GAP-05-03`, `GAP-05-04`, `GAP-05-05` |
| **P1** (Advanced Operators & Power Organization) | **7** | `GAP-05-06`, `GAP-05-07`, `GAP-05-08`, `GAP-05-09`, `GAP-05-10`, `GAP-05-11`, `GAP-05-12` |
| **P2** (UX Polish & Edge-Case Completeness) | **2** | `GAP-05-13`, `GAP-05-14` |
| **Total** | **14** | `GAP-05-01` – `GAP-05-14` |
