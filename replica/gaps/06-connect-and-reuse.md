# Gap Specification 06: Connect & Reuse Content

> **Scope**: Official Workflowy documentation (5 pages) + embedded visual media inspection (18 animated GIFs & 1 screenshot across the 5 pages; 0 embedded YouTube videos) audited against the OneList codebase (`src/`, `backend/`, `tests/`) at commit `f156fe8` (`v0.0.2`).
> **Contract**: All verification checklists respect the M1 DOM contract (`AGENTS.md`: `main[data-testid="outliner-root"]`, `data-testid="node-row"`, `div[data-testid="node-content"][contenteditable="true"][role="textbox"]`, Focus/Selection Manager restoration, IME guard, isolated `APP_ENV=test` single-worker Playwright runs).

---

## 1. Topic Coverage & Video Index Table

| # | Topic | Doc URL | Embedded Video (URL + Title + Transcript Status) | Local Status |
|---|---|---|---|---|
| 1 | **Tags and mentions** | https://community.workflowy.com/t/tags-and-mentions/1674 | **No embedded video** (2 animated GIFs inspected: `image1-1.gif`, `image2-1.gif`) | `Partial` |
| 2 | **Date tags** | https://community.workflowy.com/t/date-tags/1675 | **No embedded video** (5 animated GIFs inspected: `dates-enter-manually.gif`, `dates-natural-language.gif`, `date-picker.gif`, `date-format.gif`, `delete-date.gif`) | `Partial` |
| 3 | **Links and backlinks** | https://community.workflowy.com/t/links-and-backlinks/1676 | **No embedded video** (5 animated GIFs inspected: `links-create-internal.gif`, `links-create-new-item.gif`, `links-view-backlinks.gif`, `links-create-external.gif`, `links-remove.gif`) | `Partial` |
| 4 | **Mirrors** | https://community.workflowy.com/t/mirrors/1645 | **No embedded video** (4 animated GIFs inspected: `mirrors-paste.gif`, `mirrors-create-inline.gif`, `mirrors-view-all.gif`, `mirrors-detach.gif`) | `Partial` |
| 5 | **Templates** | https://community.workflowy.com/t/templates/1677 | **No embedded video** (2 animated GIFs + 1 PNG inspected: `make-a-template.gif`, `edit-a-template.gif`, `add-from-template.png`; plus 4 community follow-up posts including official Dec 2026 variable list confirmation) | `Missing` |

**Summary of Gaps by Priority**: **18 total gaps** — **5 `P0`**, **8 `P1`**, **5 `P2`**.

---

## 2. Per-Topic Deep Spec & Comparison

### 2.1 Tags and mentions
**Source**: https://community.workflowy.com/t/tags-and-mentions/1674 (Post `#3882`; GIFs `image1-1.gif`, `image2-1.gif`).

#### Workflowy Documented + Visual Behavior
- **Add tags anywhere**: Type `#` or `@` followed by tag name; unlimited tags per item. As soon as `#` or `@` is typed, Workflowy suggests previously used tags inline near the caret (`image1-1.gif` shows typing `@Mike` with `#`/`@` non-underlined sigil and underlined tag text).
- **Filter using tags**:
  - Click any rendered `#tag` or `@mention` directly in the outline to filter by it (`image2-1.gif`).
  - Click additional tags to combine multiple tag filters simultaneously (AND).
  - Click an active tag again to toggle it off / stop filtering.
  - Search tags directly in the search bar (including autocomplete, `OR`, and `-` negation).
- **Mention a collaborator**: Inside a shared item, typing `@` suggests collaborators (people); picking one notifies that person and links the mention to the item.

#### Current Local Implementation (`Partial`)
- **Implemented with strong parity**:
  - **Unicode & emoji extraction**: `extractTokens` in `src/search.ts:116-148` and `backend/search.py:88-128` extracts `#tag` and `@mention` across both `node.text` and `node.note`, ignoring URLs, emails, and inline code spans.
  - **Sigil styling & click-to-toggle filter**: `tagElement` in `src/editor/RichPreview.tsx:135-199` and `renderNotePreview` in `src/editor/NoteEditor.tsx:112-149` render non-underlined `.tag-sigil` + underlined `.tag-text`, and clicking toggles the token in the search query via `toggleTagFilter` (`src/main.tsx:3316-3323`) and `toggleQueryToken` (`src/search.ts:413-424`) without stealing focus from the outline. Verified in `tests/e2e/tags-mentions.spec.ts`.
  - **Frequency-ordered autocomplete**: `vocabulary` / `suggestionsFor` (`src/search.ts:887-911`), `updateEditorSuggestions` / `applyEditorSuggestion` (`src/main.tsx:3244-3304`), and `SearchControls` (`src/SearchControls.tsx:148-159`) provide frequency-ordered `#`/`@` suggestions in the main bullet editor and search bar.
  - **Global tag colors**: 10 color swatches + reset persisted via `GET/PUT /api/tag-colors` (`backend/app.py:1568-1594`), `TagColorMenu` (`src/ProductivityModals.tsx:961-1037`), hover color trigger button (`RichPreview.tsx:167-197`), and right-click context menu in both title and notes (`NoteEditor.tsx:137-143`).
- **Remaining gaps**:
  1. **Note Editor (`src/editor/NoteEditor.tsx:177-259`)** has NO `#`/`@` autocomplete (`EditorSuggestions` is never wired to notes, and notes have no hover color trigger button—only right-click).
  2. **Zoomed Page Heading & Note (`EditablePageHeading` in `src/main.tsx:468-590`)** renders raw `contentEditable` `<h1 class="wf-page-title">` and `<p class="wf-page-note">` with NO `RichPreview` overlay, NO tag colors, NO click-to-filter, and NO `#`/`@` autocomplete.
  3. **No Tag Index / Bulk Tag Rename UI**: Users cannot browse all tags with counts or rename a tag globally across the workspace (only per-tag colorization via hover/right-click).
  4. **Collaborator `@mention` directory & notifications**: Single-user local-first architecture treats `@` purely as a second tag prefix with no collaborator model, user picker, or notification dispatch.

---

### 2.2 Date tags
**Source**: https://community.workflowy.com/t/date-tags/1675 (Post `#3883`; GIFs `dates-enter-manually.gif`, `dates-natural-language.gif`, `date-picker.gif`, `date-format.gif`, `delete-date.gif`).

#### Workflowy Documented + Visual Behavior
- **Add date with numbers**: Typing `MM-DD-YYYY`, `MM/DD/YYYY`, `MM-DD-YY`, `MM/DD/YY`, `MM-DD`, or `MM/DD` pops up a date suggestion widget; hitting **Enter** converts it into a structured date tag.
- **Add date with natural language**: Typing `today`, `tomorrow`, `yesterday`, `this week`, `next week`, `last week`, `this month`, `next month`, `last month`, `this year`, `next year`, `last year` pops up the suggestion widget; hitting **Enter** confirms it.
- **Add date with Date Picker**: Type `!!` or slash command `/date` to open the calendar popover (`date-picker.gif` shows: `"Type date"` input, presets **`Today`**, **`Tomorrow`**, **`Next week`**, **`No date`**, month/year selector `Apr [2024]` + `<` `>`, 7-column calendar grid, **`Range`** switch, and a **`Format`** gear shortcut at the bottom). Press **Enter** or click a day/range to confirm.
- **Set a custom date format**: Settings menu includes **Date format** preset dropdown + custom token input (e.g. `Mon, Apr 22` / `ddd, MMM D` in `date-format.gif`) and **Time format** (`11:02am` / `h:mma`). Changing the preset immediately updates **all** date tags across the workspace.
- **Change date preferences (Week start day)**: Settings menu allows switching week start between **Sunday** and **Monday**, affecting the Date Picker calendar grid, displayed date tags, and week-based searches (`this week`, `next week`, `last week`).
- **Remove date tags**: Delete like regular text (Backspace/Delete) OR hold **Alt** (Windows) / **Cmd** (Mac) and click the date tag to remove ("explode") it (`delete-date.gif`).
- **Find dated items**: Search exact dates, natural-language periods (`this week`, `next month`, `last year`), ranges, and operators (`date-after:`, `date-before:`, `date:`, `day-of-week:`, `has:date`), combinable with other terms.
- **Use date tags with Calendar (`Found Dates`)**: Dated items appear in Calendar under **Found Dates** on the corresponding day while staying live-connected to the original item.

#### Current Local Implementation (`Partial`)
- **Implemented with strong parity**:
  - **Parsing & search**: `src/dates.ts` and `backend/dates.py` parse all documented numeric formats (`YYYY-MM-DD`, `MM/DD/YYYY`, `MM-DD-YYYY`, `MM/DD/YY`, `MM-DD-YY`, `MM/DD`, `MM-DD`), all documented natural-language dates/periods, weekdays, `in N days`, `N days ago`, `Dec 25`, and ranges (` - ` / ` to `). Semantic search works on both client (`src/search.ts:242-375, 520-544`) and server (`backend/search.py:217-350`), plus Search Filters UI (`src/SearchControls.tsx:73-80, 560-605`).
  - **Date Picker & inline suggestions**: `DateSuggestionPopup` and `DatePickerPopover` (`src/editor/DatePicker.tsx`), triggered by `!!`, `/date`, or inline date text (`src/main.tsx:1798-1895`, `2227-2236`), supporting ranges, keyboard grid navigation, click-to-edit, `Alt+Click` search, `Cmd/Ctrl+Click` remove (`RichPreview.tsx:201-246`), and atomic Backspace/Delete (`src/main.tsx:3960-3999`). Verified in `tests/e2e/date-tags.spec.ts`.
- **Remaining gaps**:
  1. **No Custom Date Format setting or live reformatting**: `formatDateRange` (`src/dates.ts:132-135`) hardcodes `YYYY-MM-DD` (and `applyTextEdit` in `src/editor/richText.ts:144-147` drops the date mark if `newText.slice(start, end) !== formatDateRange(...)`). OneList has no Settings dialog at all (`src/main.tsx`), no date-format presets/tokens, and no `Format` link in `DatePickerPopover` (`src/editor/DatePicker.tsx:361-410`).
  2. **No Sunday/Monday week-start preference**: Hardcoded Sunday-first in `weekBounds` (`src/dates.ts:169-174`), `_week_bounds` (`backend/dates.py:148-151`), `buildCalendarMonth` (`src/dates.ts:430`), and `WEEKDAY_HEADERS` (`src/editor/DatePicker.tsx:20`).
  3. **Inline date suggestion ignores `Enter` (accepts on `Tab` only)**: In `src/main.tsx:3698-3711`, `Tab` calls `acceptDateSuggestion`, while `Enter` only dismisses `dateSuggest` and falls through to splitting the bullet (`src/main.tsx:3878`), contradicting Workflowy's documented "hit Enter" flow.
  4. **Backend/Frontend `next <weekday>` divergence**: `src/dates.ts:199-203` skips `+1` (`if (offset <= 1) offset += 7`), whereas `backend/dates.py:92-95` does not (`days_until_sunday + target_day`), causing Saturday `"next sunday"` to disagree by 7 days between client and `/api/search`.
  5. **No Calendar / Found Dates integration**: No Calendar view or Found Dates live projection exists.
  6. **Platform shortcut & minor picker/note gaps**: On Windows/Linux, `Alt+Click` searches instead of removing (`RichPreview.tsx:232-240`); `DateMark` (`src/domain.ts:9`, `backend/documents.py:131-141`) has no time component (`HH:MM`) or time format preference; `DatePickerPopover` lacks a `No date` quick option in the preset list (`DatePicker.tsx:238-248`); `NoteEditor.tsx` and `EditablePageHeading` do not support inserting or rendering date tags even though `src/search.ts:482` reads `node.note.marks` for dates.

---

### 2.3 Links and backlinks
**Source**: https://community.workflowy.com/t/links-and-backlinks/1676 (Post `#3884`; GIFs `links-create-internal.gif`, `links-create-new-item.gif`, `links-view-backlinks.gif`, `links-create-external.gif`, `links-remove.gif`).

#### Workflowy Documented + Visual Behavior
- **Internal link an existing item**: Trigger via `[[`, slash command (`/link`), or bullet menu (`Copy internal link`); search by title, select with arrow keys + Enter, renders as clean clickable link that zooms to target.
- **Internal link a new item**: Type `[[` + new item title → two **"New"** options appear:
  1. First **"New"** option creates the item in the **last linked location**.
  2. Second **"New"** option lets you **search for a location** for the new item.
- **View all internal backlinks**: Linked-to items display a nested collapsible **`N Backlink(s)`** item (`links-view-backlinks.gif`). Expanding shows each linking item with clickable ancestor breadcrumbs and a **mirror-diamond bullet**; in Workflowy, backlinks act as live mirror-like items (editable in place and expandable, plus breadcrumb/bullet navigation).
- **Create, edit, and remove external links**:
  - Pasting any URL automatically converts it into a clickable link (and Workflowy/OneList upgrades titles).
  - Selecting text summons the floating formatting widget → Link icon → URL field → **Apply**.
  - **Hovering over any link** reveals a small **down arrow** at the end of the link (`links-create-external.gif`, `links-remove.gif`); clicking it opens a popover with **both `Text` and `Link` (URL) inputs**, plus **`Cancel`**, **`Unlink`**, and **`Apply`**.
  - Clicking **`Unlink`** removes the hyperlink while keeping the link text intact.
- **Deep links (`workflowy://`)**: Custom URL protocol opening specific bullets directly in desktop/mobile apps, with optional desktop setting and Linux `.desktop` handler registration.

#### Current Local Implementation (`Partial`)
- **Implemented with strong parity**:
  - **`[[` picker & slash command**: Auto-closing `[[]]`, Backspace cancellation, match highlighting, breadcrumbs, and two `New` options (`src/editor/InternalLinkPicker.tsx`, `src/editor/PlainTextEditor.tsx:249-279, 391-409`, `src/main.tsx:2204-2225, 3663-3696`).
  - **Smart URL paste & auto-title**: Pasting internal `/#/<placementId>` URLs converts to clean internal links (or wraps selected text); pasting external URLs auto-links immediately and asynchronously upgrades the title via SSRF-hardened `GET /api/link-title` (YouTube oEmbed + HTML `<title>`/`og:title`) without stealing focus (`backend/link_title.py`, `src/main.tsx:2270-2472`); typing `https://...` + Space auto-links (`src/main.tsx:3113-3117`). Verified in `tests/e2e/internal-links.spec.ts` and `tests/e2e/link-detection.spec.ts`.
  - **Selection toolbar linking**: `SelectionToolbar` (`src/editor/SelectionToolbar.tsx`) supports highlight → Link icon or `Cmd/Ctrl+K` → URL input → Apply / Unlink.
  - **Inline & zoomed backlinks**: `InlineBacklinks.tsx` (nested under expanded rows in `NodeRow.tsx:825-836`) and `BacklinksPanel.tsx` (on zoomed pages in `src/main.tsx:4743-4755`), backed by `backend/backlinks.py`, with clickable breadcrumbs and mirror-diamond bullet.
- **Remaining gaps**:
  1. **No Link Hover Down-Arrow Edit/Unlink Popover**: `RichPreview.tsx:332-343` renders bare `<a class="external-link">` with no hover down-arrow button, no `Text`+`Link` edit popover, and no one-click hover `Unlink`. `SelectionToolbar.tsx:287-339` only exposes a URL input (cannot edit clickable text) and requires manually selecting text inside the transparent editor layer.
  2. **First `"New"` internal-link option uses zoomed `root` instead of last linked location**: `src/main.tsx:869-872` hardcodes `defaultLinkParentId = root`, ignoring where the user last linked/created an item.
  3. **Backlinks are read-only jump buttons, not live editable/expandable mirror rows, and note links aren't indexed**: `InlineBacklinks.tsx:167-196` renders `<button class="wf-backlink-row">` that jumps away on click (`openBacklinkSource`), with no in-place text editing or child expansion. Also `backend/backlinks.py:29-48, 128-146` only scans `nodes.text_json` and ignores `nodes.note_json`.
  4. **Links in Notes and Zoomed Page Headings are unsupported**: `NoteEditor.tsx` does not render clickable external/internal links, does not auto-link pasted URLs, and does not trigger `[[` (compare Workflowy's `links-view-backlinks.gif` showing a clickable blue URL in a zoomed node's note); `EditablePageHeading` (`src/main.tsx:468-590`) likewise lacks link rendering/triggers.
  5. **No custom protocol deep links (`workflowy://` / `onelist://`)**: Browser SPA uses hash URLs (`/#/<placementId>`), and `safeHref` (`src/editor/richText.ts:55`) / `validate_href` (`backend/documents.py:28`) reject non-`http`/`https`/`mailto` schemes.

---

### 2.4 Mirrors
**Source**: https://community.workflowy.com/t/mirrors/1645 (Post `#3853`; GIFs `mirrors-paste.gif`, `mirrors-create-inline.gif`, `mirrors-view-all.gif`, `mirrors-detach.gif`).

#### Workflowy Documented + Visual Behavior
- **Create a mirror (copy-and-paste workflow)**:
  - Open bullet menu → select **"Mirror"** (or run slash command **`/mirror`**).
  - Copies a live mirror reference to clipboard and displays a **green toast message at the bottom of the screen** confirming the mirror was copied (`mirrors-paste.gif` also briefly highlights the copied item green).
  - Place cursor anywhere and **Paste (`Cmd/Ctrl+V`)** to insert the live mirror at that exact location.
- **Mirror from somewhere (`((`)**: Type `((` → opens **"MIRROR FROM"** search widget → type item name → hit **Enter** to create the live mirror inline.
- **View all mirrors ("See them" / Mirror Panel)**:
  - Open bullet menu on a mirrored item → click **"See them"**.
  - Opens the **Mirror Panel modal** (`mirrors-view-all.gif`):
    - Heading: `'"<Title>" has N mirrors.'` + close `X (esc)`.
    - Numbered list (`1.`, `2.`, …) of **every mirror location** with full clickable ancestor breadcrumbs (`Meetings > Thu, Nov 18, 2021 > Actionables > Research new segments`) and a **`source`** badge on the original location.
    - Clicking any location navigates/zooms directly to that mirror occurrence.
    - **`Delete all`** button at the bottom of the panel.
- **Remove a mirror ("Detach Mirror")**: Bullet menu → **"Detach Mirror"** turns that single mirror occurrence back into an independent regular bullet without modifying other copies.

#### Current Local Implementation (`Partial`)
- **Implemented with strong parity**:
  - **DAG mirror graph**: `backend/graph.py` implements `create_mirror`, `detach_placement` (cloning subtree + attachments + remapping internal references at `graph.py:790-991`), `delete_placement` (`mode='location'` vs `'allMirrors'`), and cycle rejection (`assert_can_attach`).
  - **Mirror diamond indicator**: `BulletMark mirrored={isMirrorRoot}` in `NodeRow.tsx:582` with mirror-root rule (`src/main.tsx:4144-4147`).
  - **`((` inline mirror trigger**: `mirrorQuery` (`PlainTextEditor.tsx:95-107`), `InlineMirrorPicker` (`"MIRROR FROM"` header, cycle filtering, breadcrumbs, `ProductivityModals.tsx:524-592`), and `chooseInlineMirror` (`src/main.tsx:2060-2114`).
  - **Bullet menu mirror actions**: Static `"Mirrored in N locations"` banner (`NodeRow.tsx:669-674`), `"Create mirror"` (opens `MirrorPicker` destination modal, `src/main.tsx:377-466`), `"Detach mirror"`, `"Remove copy"`, and `"Delete all"` with `ConfirmDelete` dialog (`src/main.tsx:593-615`). Verified in `tests/e2e/m4-structure.spec.ts` and `tests/e2e/gaps-4-7-8.spec.ts`.
- **Remaining gaps**:
  1. **No `"See them"` Mirror Locations Panel**: `NodeRow.tsx:669-674` renders a static non-interactive `<div class="wf-rm-mirror-banner">` showing only the count—there is NO `"See them"` button, NO modal listing all mirror placements with clickable breadcrumbs, NO source indicator, and NO way to jump to another mirror location.
  2. **No Copy-and-Paste Mirror workflow**: Selecting `"Create mirror"` from the bullet menu (`src/main.tsx:3388-3391`) or `/mirror` (`src/main.tsx:2241-2243`) always forces the `MirrorPicker` modal instead of copying a mirror to clipboard with a green toast and letting the user paste (`Cmd/Ctrl+V`) anywhere (`handlePasteText` at `src/main.tsx:2329-2474` has no mirror-paste support).
  3. **No mirror indicator/panel on zoomed mirror page header or sidebar tree, and no multi-select mirror action**: Zooming into a mirrored node (`EditablePageHeading`, `src/main.tsx:468-590`) shows no mirror badge or `"See them"` action, sidebar tree items (`src/main.tsx:4300-4360`) don't distinguish mirrors, and `MultiSelectMenu` (`ProductivityModals.tsx:895-959`) has no Mirror action.

---

### 2.5 Templates
**Source**: https://community.workflowy.com/t/templates/1677 (Post `#3885` + follow-up Posts `#4383`, `#4437`, `#4456`, `#4680`; GIFs `make-a-template.gif`, `edit-a-template.gif`, PNG `add-from-template.png`).

#### Workflowy Documented + Visual Behavior
- **Create a template** (2 entry points):
  1. Add the `#template` tag to any item (title).
  2. Or use the item (bullet) menu ("Make template" / adds `#template`).
- **Collapsed template button (`+ New …`)**:
  - When an item tagged with `#template` is **collapsed**, it renders as a pill button labeled **`+ New <Template Name>`** (stripping `#template` from the button label; see `make-a-template.gif`: `+ New 🏕 Camping checklist`), while keeping its expand triangle visible so it can still be opened for editing.
  - Clicking the `+ New …` button deep-clones the template item and its entire descendant subtree (removing `#template` from the instantiated copy, preserving notes/formatting/layout/attachments), inserts the new copy immediately below as a sibling, expands it, and places the cursor on its title for immediate renaming (`make-a-template.gif`).
- **Edit or remove a template**:
  - Expand the template item via its expand triangle → edit the template name, note, or children → collapse to return to the `+ New …` button (`edit-a-template.gif`).
  - Removing `#template` from the item immediately reverts it to a regular bullet.
- **Insert a template from anywhere (`/template` or `/add from template`)**:
  - Type `/template` or `/add from template` and hit Enter.
  - Opens the **`SEARCH FOR TEMPLATES`** popover (`add-from-template.png`: header `"SEARCH FOR TEMPLATES"`, search input `"Find template..."`, filtered list of all `#template`-tagged items across the entire account shown as `<Title> #template`).
  - Selecting a template deep-clones it at the current cursor location (stripping `#template` and evaluating variables).
- **Template variables** (6 official variables, confirmed Dec 2026 in Post `#4680`; work in title, note, or any child/descendant; tolerate optional inner whitespace like `{{ today }}` per Post `#4437`):
  - `{{today}}` — Today's date (structured date tag)
  - `{{now}}` — Current date and time
  - `{{user_name}}` — User's name
  - `{{user_email}}` — User's email address
  - `{{user_mention}}` — A `@mention` of the user
  - `{{user_initials}}` — User's initials
  - **Edge rule**: Variables ONLY expand when instantiating a template—they stay raw literal `{{...}}` inside the template definition and inside ordinary non-template bullets. No time-only variable exists.

#### Current Local Implementation (`Missing`)
- **0% implemented**: Searching `src/` and `backend/` for `template` matches only CSS `grid-template-columns`.
  - No `#template` recognition or collapsed `+ New …` button in `src/editor/NodeRow.tsx`.
  - No bullet-menu Make/Remove template toggle in `src/editor/NodeRow.tsx:666-824`.
  - No `instantiateTemplate` command in `src/domain.ts`, `backend/app.py`, or `backend/graph.py` (though `clone_node_subtree` at `backend/graph.py:790-905` provides a ready foundation for deep subtree + attachment cloning!).
  - No `/template` / `/add from template` entry in `slashCommandsFor` (`src/ProductivityModals.tsx:605-688`) or `executeSlashCommand` (`src/main.tsx:2116-2245`).
  - No template variable expander or user profile storage (`user_name`, `user_email`, `user_mention`, `user_initials`).

---

## 3. Actionable Gap Registry

### GAP-06-01 — `#template` Tag Detection, Bullet-Menu Toggle, Collapsed `+ New …` Button & Subtree Instantiation
- **Priority**: `P0`
- **Topic & Source**: Templates — https://community.workflowy.com/t/templates/1677 (`#p-3885-create-a-template-2`, `#p-3885-edit-a-template-3`, `make-a-template.gif`, `edit-a-template.gif`)
- **Expected Workflowy Behavior**:
  - **Triggers**: (a) Typing `#template` (case-insensitive) in a node's title, OR (b) clicking `"Make template"` / `"Remove template"` in the bullet menu (`...`), which appends/removes `#template` on the node.
  - **Collapsed UI State**: When a node containing `#template` is collapsed (`placement.collapsed === true`), its row displays an interactive pill button **`+ New <Title without #template>`** (e.g. `data-testid="template-instantiate-button"`) while keeping `data-testid="node-toggle"` visible so the user can expand the template to edit it.
  - **Expanded UI State**: When expanded (`placement.collapsed === false`), the row renders as a normal editable bullet with `#template` visible so the user can edit its title, note, and children; collapsing it restores the `+ New …` button. Removing `#template` immediately reverts it to a normal bullet.
  - **Instantiation**: Clicking `+ New …` executes a single atomic backend command (e.g. `instantiateTemplate`) that deep-clones the template node and its entire descendant subtree (including notes, formatting marks, layout modes, and attachments, reusing `clone_node_subtree`), strips `#template` from the cloned root title, inserts the clone as the next sibling (expanded), and places the caret in the new clone's title via the Focus/Selection Manager.
  - **Persistence & Undo/Redo**: Persisted in SQLite; a single `Cmd/Ctrl+Z` cleanly removes the entire instantiated subtree and restores caret focus; `Cmd/Ctrl+Shift+Z` restores it.
  - **Edge cases**: Template with zero children (can still be collapsed/toggled or instantiated via menu/slash), template inside a mirrored subtree, template whose title is only `#template` (label falls back to `+ New Untitled`).
- **Current Local Behavior**:
  - Completely absent. `src/editor/NodeRow.tsx:591-647` renders all rows identically regardless of `#template`.
  - Bullet menu (`src/editor/NodeRow.tsx:666-824`) has no `"Make template"` action.
  - `src/domain.ts:31-45` (`Command` union) and `backend/app.py:503-648` have no template instantiation command (note: `backend/graph.py:790-905` already implements `clone_node_subtree`).
- **Verification Checklist**:
  - **Given** a node `"Camping checklist"` with children `"Campsite"` and `"Bedding"` and a note `"Pack light"`.
  - **When** the user adds `#template` (or clicks bullet menu `"Make template"`) and collapses the node.
  - **Then** `[data-testid="template-instantiate-button"]` renders with label `+ New Camping checklist` (without `#template`) while `[data-testid="node-toggle"]` remains clickable.
  - **When** the user clicks `+ New Camping checklist`.
  - **Then** a new sibling placement appears directly below with title `"Camping checklist"` (no `#template` tag), expanded with cloned children `"Campsite"` and `"Bedding"` and cloned note `"Pack light"`, distinct `data-node-id`s (editing the clone does not mutate the template), and focus is in the clone's `[data-testid="node-content"]`.
  - **When** the user reloads the page, the clone persists; **When** the user presses `Cmd/Ctrl+Z`, the entire cloned subtree disappears in one undo step; **When** the user expands the template and removes `#template`, the `+ New` button disappears.
  - **Automated assertions**: Backend unit test in `tests/backend/` verifying `instantiateTemplate` deep-clones nodes/edges/notes/attachments, strips `#template`, and undoes atomically; Playwright E2E test verifying creation via tag & menu, collapsed button, instantiation independence, reload persistence, and single-step Undo/Redo.

---

### GAP-06-02 — `/template` & `/add from template` Slash Command and `"SEARCH FOR TEMPLATES"` Picker
- **Priority**: `P0`
- **Topic & Source**: Templates — https://community.workflowy.com/t/templates/1677 (`#p-3885-insert-a-template-4`, `add-from-template.png`)
- **Expected Workflowy Behavior**:
  - **Trigger**: Typing `/template` or `/add from template` (matching keywords `template`, `add from template`) in any non-code bullet and pressing `Enter`/`Tab` or clicking the slash option.
  - **Picker UI (`add-from-template.png`)**: Removes the `/template` token and opens a popover/modal headed **`SEARCH FOR TEMPLATES`** with an autofocused search input (`placeholder="Find template..."`), listing every node in the entire workspace containing the `#template` tag (each item showing `<Title> #template` and optional breadcrumbs when disambiguating).
  - **Keyboard & Selection**: Typing filters templates case-insensitively; `ArrowUp`/`ArrowDown` moves selection; `Enter` or click instantiates the selected template at the cursor's location (if the current bullet is empty and has no children, replaces it in-place with the instantiated template root; otherwise inserts as a sibling below or first child without losing surrounding text); `Escape` closes the picker and restores caret to the bullet via Focus/Selection Manager.
  - **Undo/Redo**: Instantiating via slash command + removing the `/template` text commits atomically so one `Cmd/Ctrl+Z` reverts cleanly.
  - **Edge cases**: Zero `#template` items in workspace shows clear empty state (`"No templates found — add #template to any bullet"`). IME composition (`isComposing` / `keyCode === 229`) must not trigger slash selection.
- **Current Local Behavior**:
  - `SlashCommandId` (`src/ProductivityModals.tsx:594`) and `slashCommandsFor` (`src/ProductivityModals.tsx:605-688`) do not include a `'template'` command.
  - `executeSlashCommand` (`src/main.tsx:2116-2245`) has no template handler or template search picker component.
- **Verification Checklist**:
  - **Given** two templates `"Workout #template"` (with child `"Warmup"`) and `"Weekly update #template"` located anywhere in the workspace, and the caret is in an empty bullet under `"Daily"`.
  - **When** the user types `/template` and presses `Enter`.
  - **Then** `[data-testid="template-picker"]` opens with header `SEARCH FOR TEMPLATES`, focused input `Find template...`, and both templates listed.
  - **When** the user types `work` and presses `Enter`.
  - **Then** `"Workout"` (without `#template`) and child `"Warmup"` are inserted under `"Daily"`, `/template` text is gone, editing the inserted copy does not alter the source template, and `Cmd/Ctrl+Z` reverts the insertion in one step.
  - **Automated assertions**: Playwright E2E test covering `/template` and `/add from template` aliases, filtering, arrow-key navigation, `Escape` cancel + caret restore, empty-workspace message, and Undo/Redo.

---

### GAP-06-03 — Template Variables Expansion (`{{today}}`, `{{now}}`, `{{user_*}}`) & Local User Profile
- **Priority**: `P0`
- **Topic & Source**: Templates — https://community.workflowy.com/t/templates/1677 (`#p-3885-use-template-variables-5`, community posts `#4437` & `#4680`)
- **Expected Workflowy Behavior**:
  - **Supported Variables** (case-insensitive variable name, tolerating optional interior whitespace such as `{{ today }}` or `{{today}}`):
    - `{{today}}` → Today's date, inserted as a structured `date` mark (`YYYY-MM-DD` or active date format) so it is searchable by date queries and clickable as a date pill!
    - `{{now}}` → Current local date and time (e.g. formatted date + current time).
    - `{{user_name}}` → Configured user display name (e.g. `"Jane Doe"`).
    - `{{user_email}}` → Configured user email address (e.g. `"jane@example.com"`).
    - `{{user_mention}}` → A `@mention` token of the user (e.g. `@jane`), rendered and searchable as a mention.
    - `{{user_initials}}` → User's initials (e.g. `"JD"`).
  - **Scope**: Replaced recursively across the instantiated template's **title**, **note**, and **every descendant node's title and note**, shifting existing `RichText` marks (`bold`, `italic`, `link`, `date`, `reference`, etc.) accurately around each replacement!
  - **Invariance**: Inside the template definition itself AND inside regular non-template bullets, `{{today}}` etc. remain unexpanded literal text. Unknown `{{foo}}` tokens are left untouched.
  - **User Profile Settings**: Since OneList is local-first, provide a persisted User Profile settings section (`user_name`, `user_email`, optional `user_mention`/`user_initials` overrides with sensible defaults derived from `user_name`) in SQLite (e.g. `GET/PUT /api/settings`).
  - **Undo/Redo**: Instantiation with expanded variables is a single history entry.
- **Current Local Behavior**:
  - No variable parser/expander exists in `src/` or `backend/`.
  - No `settings` / user-profile table or API exists in `backend/app.py` or `backend/migration.py`.
- **Verification Checklist**:
  - **Given** user profile configured as `{ name: "Alice Chen", email: "alice@example.com", mention: "@alice", initials: "AC" }` and a template `"Meeting notes – {{today}} #template"` with note `"Created {{ now }}"` and children `"Owner: {{user_mention}}"` and `"Contact: {{user_name}} ({{user_initials}}) <{{user_email}}>"`.
  - **When** the template is instantiated (via `+ New` button or `/template`).
  - **Then**:
    - The template definition itself still contains literal `{{today}}`, `{{ now }}`, `{{user_mention}}`, etc.
    - The instantiated title contains today's date as a real `[data-testid="date-tag"]` mark (searchable via `today`) and no `#template`.
    - The instantiated note contains the current date+time string; children contain `@alice` (clickable `[data-testid="inline-tag"][data-token="@alice"]`), `Alice Chen`, `AC`, and `alice@example.com`.
    - Pre-existing bold/italic marks adjacent to variables stay accurately aligned after UTF-16 offset shifting.
    - Typing `{{today}}` in a non-template bullet leaves it literal.
  - **Automated assertions**: Python unit tests for variable substitution + UTF-16 mark offset preservation (including emoji before variables); Playwright E2E test verifying `+ New` instantiation, structured `<time>` tag searchability, `@mention` filterability, and template definition immutability.

---

### GAP-06-04 — `"See them"` Mirror Locations Panel Modal
- **Priority**: `P0`
- **Topic & Source**: Mirrors — https://community.workflowy.com/t/mirrors/1645 (`#p-3853-view-all-mirrors-4`, `mirrors-view-all.gif`)
- **Expected Workflowy Behavior**:
  - **Trigger**: Open the bullet menu (`[data-testid="mirror-menu-button"]`) on any mirrored item (`occurrenceCount > 1`) → click **`See them`** (inline with or directly under `"Mirrored in N locations"`).
  - **Modal UI (`mirrors-view-all.gif`)**:
    - Accessible modal dialog (`role="dialog"`, `data-testid="mirror-locations-modal"`, Escape/close `X` restores focus to trigger).
    - Header: **`"<Truncated Title>" has N mirrors.`**
    - Numbered list (`1.`, `2.`, …, `N.`) of every placement occurrence of that `node.id` across the workspace, showing each occurrence's full clickable ancestor breadcrumb path (e.g., `Home > Meetings > Thu, Nov 18, 2021 > Actionables > Research new segments`).
    - Visually distinguishes the original/primary placement with a **`source`** badge (and optionally highlights the current occurrence).
    - **Navigate**: Clicking any mirror location entry closes the modal, zooms/navigates to that placement (or its parent with focus on that exact `placementId`), clearing active search filters if needed.
    - **Delete all**: Includes a **`Delete all`** button inside the panel that invokes the existing `ConfirmDelete` / `allMirrors` deletion flow (with Undo support).
  - **Edge cases**: Mirrors nested inside other mirrors (materialize all placements for `node.id`, deduplicated by `placementId`); mirror whose title is empty shows `"Untitled"`; keyboard navigation (`ArrowDown`/`ArrowUp`/`Enter`/`Escape` + focus trap via `ModalFrame`).
- **Current Local Behavior**:
  - `src/editor/NodeRow.tsx:669-674` displays only a static non-clickable text div:
    ```tsx
    {occurrenceCount > 1 && (
      <div className="wf-rm-mirror-banner" data-testid="mirror-count-banner">
        <Icon name="mirror" size={12} />
        <span>Mirrored in {occurrenceCount} locations</span>
      </div>
    )}
    ```
  - There is NO `"See them"` button, NO mirror locations list modal, and NO way in the UI to discover or jump to the other placements of a mirrored node.
- **Verification Checklist**:
  - **Given** a node `"Shared Task"` mirrored in 3 locations: `Home / Project A / Shared Task`, `Home / Project B / Sprint 1 / Shared Task`, and `Home / Today / Shared Task`.
  - **When** the user opens the bullet menu on `"Shared Task"` under `Project A`.
  - **Then** the menu displays the mirror count AND a clickable **`See them`** button (`[data-testid="mirror-see-all"]`).
  - **When** the user clicks `See them`.
  - **Then** `[data-testid="mirror-locations-modal"]` opens displaying `"Shared Task" has 3 mirrors.`, 3 numbered entries with accurate breadcrumb paths, a `source` badge on the primary placement, and a `Delete all` button.
  - **When** the user clicks entry #2 (`Project B > Sprint 1 > Shared Task`).
  - **Then** the modal closes and the outline navigates to and focuses that exact mirror placement (`data-placement-id` of location #2).
  - **When** the user reopens `See them` and clicks `Delete all` → confirms.
  - **Then** all 3 mirror occurrences are deleted, and `Cmd/Ctrl+Z` restores all 3.
  - **Automated assertions**: Playwright E2E test verifying 3-location listing, breadcrumb accuracy, navigation to specific `placementId`, keyboard `Escape` focus restoration, and `Delete all` + Undo.

---

### GAP-06-05 — External Link Hover Down-Arrow Edit (`Text` + `Link`) & `Unlink` Popover
- **Priority**: `P0`
- **Topic & Source**: Links and backlinks — https://community.workflowy.com/t/links-and-backlinks/1676 (`#p-3884-create-an-external-link-5` step 5, `#p-3884-remove-an-external-link-6`, `links-create-external.gif`, `links-remove.gif`)
- **Expected Workflowy Behavior**:
  - **Trigger**: Hovering over any rendered external link (`a[data-testid="external-link"]`) reveals a small **down-arrow caret button** (`[data-testid="link-edit-trigger"]`) at the end of the link (keyboard-accessible as well, mirroring how `tag-color-trigger` works at `RichPreview.tsx:167-197`).
  - **Edit Popover UI (`links-create-external.gif`, `links-remove.gif`)**:
    - Clicking the down arrow opens a compact anchored popover (`[data-testid="link-edit-popover"]`) containing:
      1. **`Text`** input prefilled with the link's current clickable display label (`doc.text.slice(mark.start, mark.end)`).
      2. **`Link`** input prefilled with `mark.href`, validated with `safeHref` (`http`, `https`, `mailto`).
      3. Action buttons: **`Cancel`**, **`Unlink`**, and **`Apply`** (submit on `Enter`, dismiss on `Escape` or outside click).
  - **Apply behavior**:
    - Updates both the display text slice and the `link` mark's `href` (recalculating mark boundaries via `applyTextEdit` / `normalizeMarks` so surrounding formatting marks stay intact).
    - Commits a single `editText` command with full Undo/Redo support and restores caret via Focus/Selection Manager.
  - **Unlink behavior**:
    - Removes the `link` mark while **preserving the clickable text** in the bullet (single `editText` command, Undo restores the link).
  - **Also enhance `SelectionToolbar` (`src/editor/SelectionToolbar.tsx:287-339`)**: Optionally support editing both `Text` and `Link` or keep URL editing consistent with the hover popover.
  - **Edge cases**: Hovering between link text and down-arrow must not flicker/vanish (CSS hover bridge / small delay); editing link label inside a formatted range (e.g. bold link) preserves bold; invalid URLs show inline error without closing popover; internal links (`a[data-testid="internal-link"]`) should also optionally allow editing display alias or unlinking cleanly.
- **Current Local Behavior**:
  - `src/editor/RichPreview.tsx:332-343` renders a plain `<a className="external-link" data-testid="external-link" href={href} title={href} target="_blank" rel="noopener noreferrer">` with NO hover down-arrow control and NO popover.
  - `src/editor/SelectionToolbar.tsx:287-339` is the only link-edit/unlink UI: it requires manually drag-selecting text inside the transparent editor overlay and only provides a `Link URL` input (no `Text` field to rename link display text).
- **Verification Checklist**:
  - **Given** a bullet containing `"Read "` + external link `"Audubon guide"` (`https://example.com/birds`) + `" soon"`.
  - **When** the user hovers over `"Audubon guide"`.
  - **Then** `[data-testid="link-edit-trigger"]` becomes visible at the end of the link.
  - **When** the user clicks `[data-testid="link-edit-trigger"]`.
  - **Then** `[data-testid="link-edit-popover"]` opens with `Text = "Audubon guide"` and `Link = "https://example.com/birds"`.
  - **When** the user changes `Text` to `"Birding handbook"` and `Link` to `"https://example.org/handbook"` and clicks `Apply`.
  - **Then** the bullet text updates to `"Read Birding handbook soon"` with `[data-testid="external-link"]` pointing to `https://example.org/handbook`, survives page reload, and `Cmd/Ctrl+Z` restores `"Audubon guide"` + `https://example.com/birds`.
  - **When** the user hovers again, clicks the down arrow, and clicks `Unlink`.
  - **Then** `[data-testid="external-link"]` count becomes `0` while the plain text `"Birding handbook"` remains intact, and `Cmd/Ctrl+Z` restores the link.
  - **Automated assertions**: Playwright E2E test covering hover trigger, Text+URL edit, invalid URL validation, `Unlink`, reload persistence, and Undo/Redo.

---

### GAP-06-06 — Clipboard Copy-Mirror & Paste-Mirror Workflow
- **Priority**: `P1`
- **Topic & Source**: Mirrors — https://community.workflowy.com/t/mirrors/1645 (`#p-3853-create-a-mirror-2`, `mirrors-paste.gif`)
- **Expected Workflowy Behavior**:
  - **Trigger**: Bullet menu **"Mirror"** (or slash command **`/mirror`**) copies a live mirror reference for that node into clipboard (e.g., custom MIME/marker or recognizable internal mirror clipboard payload + plain text fallback) AND shows a **green toast banner** at the bottom of the screen (e.g. `"Mirror copied — paste anywhere to place"`), briefly highlighting the copied bullet green (`mirrors-paste.gif`).
  - **Paste anywhere (`Cmd/Ctrl+V`)**:
    - When pasting a copied mirror into an **empty bullet** (with no children): converts that bullet into a live mirror of the copied node (same behavior as `((` on an empty bullet).
    - When pasting into a **non-empty bullet**: inserts the live mirror as a sibling immediately below (or first child if expanded with children) without corrupting the current bullet's text.
    - Rejects cycle creation (pasting a node inside itself or its descendant) with an accessible error toast/alert instead of failing silently.
    - Works across zooming to a completely different page in the outline (clipboard persists across navigation).
  - **Note on existing `MirrorPicker` modal**: Keep `"Mirror to…"` (or secondary option) if helpful for keyboard destination picking, OR ensure the primary `"Mirror"` menu item & `/mirror` follow Workflowy's copy-then-paste flow so tests/users expecting copy+paste succeed immediately.
  - **Undo/Redo**: Pasting a mirror commits atomically; `Cmd/Ctrl+Z` removes the pasted mirror placement.
- **Current Local Behavior**:
  - `src/editor/NodeRow.tsx:776-783` (`"Create mirror"`) calls `openMirrorPicker` (`src/main.tsx:3388-3391`), and `/mirror` (`src/main.tsx:2241-2243`) also calls `setMirrorPicker(sourceRow)`, opening the modal destination list (`MirrorPicker`, `src/main.tsx:377-466`).
  - `handlePasteText` (`src/main.tsx:2329-2474`) only checks internal links (`/#/<placementId>`) and external URLs—it has NO clipboard mirror token handling, and there is no green `"Mirror copied"` toast.
- **Verification Checklist**:
  - **Given** node `"Research new segments"` under `Meetings` and an empty bullet under `Today`.
  - **When** the user opens the bullet menu on `"Research new segments"` and clicks `"Mirror"` (or types `/mirror` + `Enter`).
  - **Then** a green toast (`[data-testid="toast"]`) announces that the mirror was copied.
  - **When** the user focuses the empty bullet under `Today` and presses `Cmd/Ctrl+V`.
  - **Then** a live mirror of `"Research new segments"` appears under `Today` with the same `data-node-id`, diamond mirror bullet on both mirror roots, editing either copy updates both, and `Cmd/Ctrl+Z` removes the pasted mirror.
  - **When** the user tries to paste the mirror inside its own descendant, the cycle is blocked with an error message.
  - **Automated assertions**: Playwright E2E test verifying copy-mirror via menu and `/mirror`, toast feedback, cross-page paste into empty & non-empty bullets, live edit sync, cycle guard, and Undo.

---

### GAP-06-07 — Custom Date Format Setting & Live Reformatting of All Date Tags
- **Priority**: `P1`
- **Topic & Source**: Date tags — https://community.workflowy.com/t/date-tags/1675 (`#p-3883-set-a-custom-date-format-5`, `date-format.gif`, `date-picker.gif`)
- **Expected Workflowy Behavior**:
  - **Settings UI**: Accessible Settings modal/menu (toolbar gear or account/preferences icon) AND direct **`Format`** gear button at the bottom of `DatePickerPopover` (`date-picker.gif`) that jumps to Date format settings.
  - **Format Presets & Custom Token String (`date-format.gif`)**:
    - Dropdown of standard presets: e.g. `YYYY-MM-DD` (current default), `Mon, Apr 22` (`ddd, MMM D`), `Mon, Apr 22, 2024` (`ddd, MMM D, YYYY`), `Apr 22, 2024` (`MMM D, YYYY`), `04/22/2024` (`MM/DD/YYYY`), `22/04/2024` (`DD/MM/YYYY`), plus an editable custom format token input (`YYYY`, `YY`, `MMMM`, `MMM`, `MM`, `M`, `dddd`, `ddd`, `DD`, `D`).
  - **Live Global Reformatting**:
    - Changing the date format persists via `/api/settings` (SQLite) and **immediately updates every rendered date tag** across the entire outline, search results, board cards, and backlinks—without corrupting underlying ISO `mark.date` / `mark.endDate` storage or breaking semantic search!
  - **Architectural requirement (critical)**:
    - Currently `PlainTextEditor` overlays `RichPreview` pixel-for-pixel using identical character lengths (`src/editor/richText.ts:144-147` drops a `date` mark if `doc.text.slice(start, end) !== formatDateRange(mark.date, mark.endDate)`). Supporting custom display formats requires either (a) migrating/reformatting the stored date slice text when format changes (or rendering custom-formatted date text with synchronized text-edit offsets), while guaranteeing zero caret/visual drift (`tests/e2e/text-formatting-alignment.spec.ts`) and keeping `mark.date`/`mark.endDate` in canonical ISO `YYYY-MM-DD`.
- **Current Local Behavior**:
  - `src/dates.ts:132-135` hardcodes `formatDateRange` to ISO `YYYY-MM-DD` / `YYYY-MM-DD - YYYY-MM-DD`.
  - `src/editor/richText.ts:144-147` invalidates any `date` mark whose text slice doesn't match ISO `YYYY-MM-DD`.
  - No Settings menu exists in `src/main.tsx`, and `DatePickerPopover` (`src/editor/DatePicker.tsx:361-410`) has no `Format` button.
- **Verification Checklist**:
  - **Given** two bullets containing date tags `2026-12-25` and `2026-12-25 - 2026-12-30`.
  - **When** the user opens Settings (or clicks `Format` inside Date Picker) and selects `Mon, Apr 22, 2024` (`ddd, MMM D, YYYY`).
  - **Then** all date tags immediately render as `Fri, Dec 25, 2026` and `Fri, Dec 25, 2026 - Wed, Dec 30, 2026`, `data-date="2026-12-25"` remains intact, semantic search `date:2026-12-25` and `Dec` still match both bullets, caret positioning/alignment has zero drift, and the format persists after reload.
  - **Automated assertions**: Unit tests for date format token rendering across presets & custom patterns; Playwright E2E test verifying preset switch, live update of all existing `<time data-testid="date-tag">` pills, search compatibility, reload persistence, and Backspace atomic deletion after reformat.

---

### GAP-06-08 — Week Start Preference (Sunday vs Monday)
- **Priority**: `P1`
- **Topic & Source**: Date tags — https://community.workflowy.com/t/date-tags/1675 (`#p-3883-change-date-preferences-9`)
- **Expected Workflowy Behavior**:
  - **Setting**: Persisted preference `weekStart: 'sunday' | 'monday'` in Settings (`GET/PUT /api/settings`).
  - **Three synchronized effects** (all explicitly documented by Workflowy):
    1. **Date Picker calendar grid**: Column headers switch between `Su Mo Tu We Th Fr Sa` and `Mo Tu We Th Fr Sa Su`, and `buildCalendarMonth` shifts leading/trailing days accordingly (including `Home`/`End` keyboard row bounds).
    2. **Week-based date expressions & presets**: `this week`, `next week`, `last week` (and the `Next week` Date Picker preset) compute Sunday–Saturday when `sunday`, or Monday–Sunday when `monday`.
    3. **Week-based search queries**: Searching `this week`, `next week`, `last week` (both client `src/search.ts` and backend `/api/search` via `backend/dates.py`) honors the configured `weekStart`.
- **Current Local Behavior**:
  - Hardcoded Sunday-first everywhere:
    - `src/dates.ts:169-174` (`weekBounds` uses `base.getDay()`).
    - `src/dates.ts:430` (`buildCalendarMonth` uses `firstOfMonth.getDay()`).
    - `src/editor/DatePicker.tsx:20` (`WEEKDAY_HEADERS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']`) and lines 346-352 (`Home`/`End` assume Sunday=0).
    - `backend/dates.py:148-151` (`_week_bounds` uses `_js_weekday`).
- **Verification Checklist**:
  - **Given** system/test date is Sunday, 2026-12-27, with nodes dated `2026-12-21` (Mon), `2026-12-27` (Sun), and `2026-12-28` (Mon).
  - **When** `weekStart` is set to `monday`.
  - **Then**:
    - Opening `!!` Date Picker shows weekday headers starting with `Mo` and ending with `Su`.
    - Searching `this week` matches `2026-12-21` and `2026-12-27` (Mon Dec 21 – Sun Dec 27), NOT `2026-12-28`.
    - Typing `this week` inline suggests `2026-12-21 - 2026-12-27`.
    - Backend `/api/search?q=this+week` returns the exact same set of matching placements as frontend `searchRows`.
  - **Automated assertions**: Unit tests in `tests/dates.test.mjs` and `tests/backend/test_search.py` for both `sunday` and `monday` week bounds; Playwright E2E test verifying Settings toggle, Date Picker column headers, and `this week` search results.

---

### GAP-06-09 — Inline Date Suggestion `Enter` Acceptance & Backend/Frontend `next <weekday>` Parity
- **Priority**: `P1`
- **Topic & Source**: Date tags — https://community.workflowy.com/t/date-tags/1675 (`#p-3883-add-a-date-with-numbers-2` step 3, `#p-3883-add-a-date-with-natural-language-3` step 3, `dates-enter-manually.gif`, `dates-natural-language.gif`)
- **Expected Workflowy Behavior**:
  - **Enter to accept**: When typing a numeric date (`12/25/2026`, `12-25`) or natural-language date (`today`, `tomorrow`, `next week`) and the date suggestion popup is visible, pressing **`Enter`** (as well as `Tab`) confirms and inserts the structured date tag without splitting the bullet! (Pressing `Escape` dismisses the suggestion; pressing `Enter` *after* dismissing or when no suggestion is open splits the bullet normally.)
  - **Hint copy**: Update `DateSuggestionPopup` hint (`src/editor/DatePicker.tsx:76`) to reflect `Enter` / `Tab` (e.g. `Press Enter or Tab`).
  - **Backend/Frontend weekday parity**: `backend/dates.py:92-95` (`_resolve_weekday`) must match `src/dates.ts:199-203` (`resolveWeekday`) so `next sunday` on a Saturday resolves to `+8` days (not `+1` tomorrow) in both client search and `/api/search`.
- **Current Local Behavior**:
  - `src/main.tsx:3698-3711`:
    ```ts
    if (dateSuggest && dateSuggest.placementId === placement.id && !(event.metaKey || event.ctrlKey)) {
      if (event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault()
        acceptDateSuggestion(dateSuggest)
        return
      }
      ...
      if (event.key === 'Enter') {
        setDateSuggest(null) // falls through and splits the bullet!
      }
    }
    ```
  - `backend/dates.py:92-95` lacks the `if offset <= 1: offset += 7` guard present in `src/dates.ts:201-202`.
  - *(Note: Verify existing `tests/e2e/date-tags.spec.ts` does not break if `Enter` accepts an active date suggestion; `date-tags.spec.ts` tests `Tab` acceptance and pressing `Enter` on plain text.)*
- **Verification Checklist**:
  - **Given** a bullet where the user types `"Ship by tomorrow"`.
  - **When** `[data-testid="date-suggestion-popup"]` appears and the user presses `Enter`.
  - **Then** `"tomorrow"` is converted into a `<time data-testid="date-tag">` pill on the **same** bullet (no new sibling bullet is created), and caret lands right after the date tag.
  - **When** the user types `"Ship by tomorrow"`, presses `Escape` (dismissing popup), and then presses `Enter`.
  - **Then** the bullet splits normally without creating a date tag.
  - **Unit parity check**: On Saturday `2026-12-26`, `parseSingleDateExpression("next sunday")` in `src/dates.ts` and `parse_single_date_expression("next sunday")` in `backend/dates.py` both return `2027-01-03`.
  - **Automated assertions**: Unit tests in `tests/dates.test.mjs` and `tests/backend/test_search.py`; Playwright E2E test verifying `Enter`, `Tab`, and `Escape`+`Enter` flows.

---

### GAP-06-10 — Calendar `"Found Dates"` Live Integration Hook for Dated Items
- **Priority**: `P1`
- **Topic & Source**: Date tags — https://community.workflowy.com/t/date-tags/1675 (`#p-3883-when-to-use-1`, `#p-3883-use-date-tags-with-calendar-8`)
- **Expected Workflowy Behavior**:
  - Any node containing one or more date tags (single date or range) is automatically indexed and surfaced in the Calendar view under **Found Dates** for each matching day (for ranges `start..end`, visible on the start day or spanning days per Calendar spec).
  - Each Found Date entry displays its ancestor breadcrumbs and stays **live-connected** to the source node (edits to text, completion status, or the date tag itself immediately reflect in both the Calendar and the original outline location).
  - *(Cross-topic note: Full Calendar / Daily Notes UI is covered in the Plan/Calendar gap spec; this gap tracks the date-tag-to-Calendar query/index contract and live sync.)*
- **Current Local Behavior**:
  - OneList has no Calendar view, no daily-notes structure, and no `/api/dates` or `Found Dates` query endpoint (`backend/app.py` only exposes `/api/search` with date query parsing).
- **Verification Checklist**:
  - **Given** a bullet `"Dentist appointment 2026-12-28"` located under `Home / Personal`.
  - **When** the user opens Calendar on `2026-12-28` (or queries the Found Dates API for `2026-12-28`).
  - **Then** `"Dentist appointment 2026-12-28"` appears under **Found Dates** with breadcrumb `Personal`.
  - **When** the user edits or completes the item from Found Dates (or changes its date to `2026-12-29`).
  - **Then** the change immediately reflects on the original node under `Home / Personal`, and moving the date moves the item to `2026-12-29` in Found Dates.
  - **Automated assertions**: Backend API test verifying date-range overlap lookup for a given calendar day; Playwright E2E test verifying live two-way sync between outline date tag and Calendar Found Dates once Calendar view lands.

---

### GAP-06-11 — `"New"` Internal Link First Option Should Remember the Last Linked Location
- **Priority**: `P1`
- **Topic & Source**: Links and backlinks — https://community.workflowy.com/t/links-and-backlinks/1676 (`#p-3884-internal-link-a-new-item-3` step 4, `links-create-new-item.gif`)
- **Expected Workflowy Behavior**:
  - When typing `[[New Topic` in `InternalLinkPicker`, the two creation options behave as documented:
    1. **First `"New"` option** (`New "New Topic" in: <Last Linked Location>`): Creates the new node under the **last parent location used when linking or creating a linked node** (falling back to current zoomed `root` / `Home` only if no prior linked location exists or the remembered placement was deleted).
    2. **Second `"New"` option** (`New "New Topic" in…`): Opens the destination search modal (`MovePickerModal`) so the user can choose any parent; upon choosing a parent, **updates the remembered "last linked location"** for subsequent `[[` creations!
  - Linking to an existing node via `[[` should also update the remembered last linked location (to that target's parent placement, or per Workflowy's last-created-in parent).
  - Persist `lastLinkedParentPlacementId` in `localStorage` (or `/api/settings`) so it survives reload, validating that the placement still exists before use.
- **Current Local Behavior**:
  - `src/main.tsx:869-872` hardcodes:
    ```ts
    const defaultLinkParentId: PlacementId = root
    const defaultLinkParentLabel = root === workspace.rootPlacementId
      ? 'Home'
      : (rootNode?.text.text.trim() || 'Untitled')
    ```
  - Choosing a custom destination via `New "<title>" in…` (`src/main.tsx:4802-4811, 4951-4958`) does NOT update any remembered destination state.
  - *(Note: Verify existing `tests/e2e/internal-links.spec.ts:70` — on a fresh seeded workspace with no prior link destination chosen, falling back to `root` preserves full compatibility with that test!)*
- **Verification Checklist**:
  - **Given** a fresh workspace with top-level nodes `"Notes"` and `"Glossary"`.
  - **When** the user types `[[Term A` inside `"Notes"`, picks `New "Term A" in…`, and chooses `"Glossary"`.
  - **Then** `"Term A"` is created under `"Glossary"`.
  - **When** the user next types `[[Term B` inside `"Notes"`.
  - **Then** the first option `[data-testid="internal-link-create"]` displays `New "Term B" in: Glossary` (NOT `Home`), and selecting it creates `"Term B"` under `"Glossary"`.
  - **When** `"Glossary"` is later deleted and the user types `[[Term C`, the fallback gracefully reverts to the current zoomed root (`Home`).
  - **Automated assertions**: Playwright E2E test verifying fresh fallback to `root`, memory update after `New ... in…`, persistence across reload, and graceful fallback when the remembered parent is deleted.

---

### GAP-06-12 — Live In-Place Editable & Expandable Backlink Items + Note Backlink Indexing
- **Priority**: `P1`
- **Topic & Source**: Links and backlinks — https://community.workflowy.com/t/links-and-backlinks/1676 (`#p-3884-view-all-internal-backlinks-4`, `links-view-backlinks.gif`)
- **Expected Workflowy Behavior**:
  - **Live in-place editing & expansion**: Inside an expanded `N Backlinks` section (both inline under a bullet and on a zoomed page), each backlink item renders like a live mirror row (mirror diamond bullet + editable `contenteditable` text + expand toggle if the source node has children):
    - Clicking the **ancestor breadcrumb** navigates to that ancestor location.
    - Clicking the **mirror diamond bullet** zooms into that backlink source item.
    - Clicking the **backlink item's text** edits that source node **in place** (with live sync back to the source node and full Undo/Redo), and expanding its triangle reveals/edits its children inline.
  - **Note backlinks indexed**: Internal links (`[[...]]` or `reference` marks) placed inside a node's **note** (`note_json`) must also be indexed in the `backlinks` table and surfaced in `InlineBacklinks` / `BacklinksPanel`.
  - **Cycle safety**: Prevent infinite recursive backlink rendering when Node A links to Node B and Node B links to Node A (do not nest backlink sections inside already-rendered backlink rows).
- **Current Local Behavior**:
  - `src/editor/InlineBacklinks.tsx:167-196` renders each backlink entry as a read-only `<button className="wf-backlink-row" data-testid="backlink-item">` whose `onClick` calls `onOpenSource(item.sourceNodeId)` (`openBacklinkSource` in `src/main.tsx:1645-1677`), which navigates away to the source's parent page rather than letting the user edit in place or expand children.
  - `backend/backlinks.py:29-48, 128-146` only queries `SELECT id, text_json FROM nodes`, completely ignoring `note_json`.
  - *(Note: Respect M1 DOM contract in `AGENTS.md`: backlink rows rendered inside `InlineBacklinks` should avoid duplicating `data-placement-id` collisions with the main outline if the same placement is already visible on screen, or use distinct testids like `data-testid="backlink-row"` / `data-testid="backlink-editor"` so existing `nodeRow(page, placementId)` selectors remain unique!)*
- **Verification Checklist**:
  - **Given** Node `"Source"` (with child `"Detail 1"`) links to Node `"Target"`, and Node `"NoteSource"` links to `"Target"` inside its note.
  - **When** the user zooms into `"Target"` (or expands `"Target"` inline and expands `2 Backlinks`).
  - **Then** both `"Source"` and `"NoteSource"` appear under Backlinks with clickable breadcrumbs.
  - **When** the user clicks into `"Source"`'s text inside the Backlinks section and appends `" updated"`, then expands `"Source"`'s toggle inside Backlinks.
  - **Then** `"Source"` updates live in place (and reflects at its home location), `"Detail 1"` is visible and editable, `Cmd/Ctrl+Z` reverts the edit, and clicking `"Source"`'s breadcrumb navigates to `"Source"`'s parent.
  - **Automated assertions**: Backend unit test in `tests/backend/` verifying `rebuild_backlinks` indexes `reference` marks and `[[Title]]` in both `text_json` and `note_json`; Playwright E2E test verifying in-place editing, child expansion, cycle non-recursion (`A <-> B`), and breadcrumb navigation.

---

### GAP-06-13 — `#`/`@` Tag Autocomplete in Notes & Full Tag Support in Zoomed Page Headings
- **Priority**: `P1`
- **Topic & Source**: Tags and mentions — https://community.workflowy.com/t/tags-and-mentions/1674 (`#p-3882-add-a-tag-1`, `#p-3882-filter-using-tags-2`, `image1-1.gif`, `image2-1.gif`)
- **Expected Workflowy Behavior**:
  - **Note Editor (`NoteEditor.tsx`)**:
    - Typing `#` or `@` inside a node's note opens the frequency-ordered `EditorSuggestions` dropdown anchored near the textarea caret; `ArrowUp`/`ArrowDown` + `Enter`/`Tab` inserts the chosen tag/mention; `Escape` dismisses without exiting the note.
    - Hovering a tag in a note also shows the color trigger button (`tag-color-trigger`) in addition to right-click, matching title tags.
  - **Zoomed Page Heading & Page Note (`EditablePageHeading`)**:
    - When zoomed into a node whose title or note contains `#tag` or `@mention`, tags render with non-underlined sigils, persisted global tag colors, click-to-filter toggle, and hover/right-click colorization.
    - Typing `#` or `@` inside the zoomed page title or zoomed page note triggers the same frequency-ordered tag/mention autocomplete.
- **Current Local Behavior**:
  - `src/editor/NoteEditor.tsx:177-259` does NOT accept `onSuggest` or render `EditorSuggestions`, and `renderNotePreview` (`NoteEditor.tsx:112-149`) omits `tag-color-trigger` (only binds `onContextMenu`).
  - `EditablePageHeading` (`src/main.tsx:468-590`) renders bare `contentEditable` `<h1 className="wf-page-title">` and `<p className="wf-page-note">` with zero `RichPreview`, zero tag colors, zero click-to-filter, and zero autocomplete.
- **Verification Checklist**:
  - **Given** existing tags `#p1` (used 3x) and `#p2` (used 1x) in the workspace.
  - **When** the user opens a bullet's note (`Shift+Enter`), types `#`, and presses `Enter`.
  - **Then** `[data-testid="editor-suggestions"]` appears with `#p1` first, pressing `Enter` inserts `#p1` into the note (without closing the note), and `Escape` dismisses suggestions before a second `Escape` exits the note.
  - **When** the user zooms into a node titled `"Roadmap #p1"` (where `#p1` is colored blue).
  - **Then** the zoomed page heading displays `#p1` in blue with non-underlined `#`, clicking `#p1` filters the zoomed page by `#p1 `, and typing ` #` in the zoomed heading opens tag suggestions.
  - **Automated assertions**: Playwright E2E test covering note `#`/`@` autocomplete, `Escape` precedence in notes, and zoomed page heading tag color + click-to-filter + autocomplete.

---

### GAP-06-14 — Date Picker `No date` Preset, Time Support & Time Format, Windows `Alt+Click` Remove, and Date Tags in Notes
- **Priority**: `P2`
- **Topic & Source**: Date tags — https://community.workflowy.com/t/date-tags/1675 (`#p-3883-add-a-date-with-the-date-picker-4`, `#p-3883-remove-date-tags-6`, `date-picker.gif`, `date-format.gif`)
- **Expected Workflowy Behavior**:
  - **`No date` preset in Date Picker (`date-picker.gif`)**: Include a `No date` quick option in the top preset list when editing an existing date (alongside `Today`, `Tomorrow`, `Next week`).
  - **Time component & Time Format (`date-format.gif`)**: Support optional time on date marks (e.g. `time?: "HH:MM"` / `endTime?: "HH:MM"` in `Mark` and `backend/documents.py`), natural input like `"tomorrow 2pm"` / `"2026-12-25 14:30"`, and a Settings **Time format** preset (`11:02am` / `h:mma` vs `23:02` / `HH:mm`).
  - **Platform-accurate removal shortcut (`#p-3883-remove-date-tags-6`)**: Hold `Cmd`+Click on macOS or `Alt`+Click on Windows/Linux to remove a date tag (avoiding conflict with `Alt+Click` search on Windows by mapping search to `Ctrl+Click` or `Shift+Click` on non-Mac, or matching Workflowy's OS convention).
  - **Date tags in Notes & Zoomed Page Headings**: Support `!!`, inline date suggestions, and `<time class="date-tag">` click-to-edit/remove inside `NoteEditor.tsx` and `EditablePageHeading` (aligning with `src/search.ts:482` which already scans `node.note.marks` for dates).
- **Current Local Behavior**:
  - `src/editor/DatePicker.tsx:238-248` lists only `Today`, `Tomorrow`, `Next week` (remove is only at footer).
  - `src/domain.ts:9` and `backend/documents.py:131-141` reject any extra fields beyond `date` and `endDate` on `date` marks.
  - `src/editor/RichPreview.tsx:232-240` binds `event.metaKey || event.ctrlKey` to remove and `event.altKey` to search on all OSes.
  - `src/editor/NoteEditor.tsx` does not handle `dateQuery` or render `date` marks.
- **Verification Checklist**:
  - **Given** a bullet with a date tag and a bullet with an open note.
  - **When** the user clicks the date tag and selects `No date` from the preset list.
  - **Then** the date tag is removed cleanly (Undo restores it).
  - **When** the user types `tomorrow 2:30pm` and accepts, the mark stores both `date` and `time: "14:30"`, renders per the active Time format (`2:30pm` vs `14:30`), and switches live when Time format changes.
  - **When** the user types `!!` inside a note and picks a date, the note renders a clickable `<time data-testid="date-tag">` pill and is matched by `has:date` search.
  - **Automated assertions**: Unit tests in `tests/dates.test.mjs` and `tests/backend/test_documents.py` for time field validation; Playwright E2E test for `No date`, time formatting, and note date tags.

---

### GAP-06-15 — Clickable External & Internal Links in Notes and Zoomed Page Headings
- **Priority**: `P2`
- **Topic & Source**: Links and backlinks — https://community.workflowy.com/t/links-and-backlinks/1676 (`links-view-backlinks.gif` showing clickable blue URL in zoomed node's note)
- **Expected Workflowy Behavior**:
  - **Notes (`NoteEditor.tsx`)**:
    - Pasting or typing an external URL (`https://...`) auto-links it and renders a clickable `<a class="external-link">` inside the note preview (with hover edit/unlink popover from `GAP-06-05`).
    - Typing `[[` inside a note opens `InternalLinkPicker` and inserts a clickable internal reference link (stored in `node.note.marks` and indexed by `backend/backlinks.py` per `GAP-06-12`).
  - **Zoomed Page Heading & Note (`EditablePageHeading`)**:
    - External URLs and internal links in the zoomed node's title or note render as clickable links rather than raw plain text, and `[[` / URL paste works in the zoomed header just as in list rows.
- **Current Local Behavior**:
  - `src/editor/NoteEditor.tsx:66-152` (`renderNotePreview`) only parses `#tag`, `@mention`, and search text highlights—`node.note.marks` are ignored completely, and `NoteEditor` has no `onPasteText` or `onLinkQuery`.
  - `EditablePageHeading` (`src/main.tsx:468-590`) renders plain `contentEditable` text with no `RichPreview` or link triggers.
- **Verification Checklist**:
  - **Given** a bullet with a note containing `"See https://example.com and [[Target]]"`.
  - **When** viewed in the outline or when zoomed into that bullet.
  - **Then** both the external URL (`a[data-testid="external-link"]`) and internal link (`a[data-testid="internal-link"]`) are rendered and clickable inside the note, and clicking `[[Target]]` navigates to `"Target"`.
  - **Automated assertions**: Playwright E2E test verifying URL paste and `[[` internal link insertion inside a note and inside a zoomed page heading, with reload persistence and backlink creation.

---

### GAP-06-16 — Zoomed Mirror Page Header Indicator, Sidebar Mirror Styling & Multi-Select Mirror Action
- **Priority**: `P2`
- **Topic & Source**: Mirrors — https://community.workflowy.com/t/mirrors/1645 (`#p-3853-view-all-mirrors-4`, `#p-3853-when-to-use-1`)
- **Expected Workflowy Behavior**:
  - **Zoomed mirror page header**: When zoomed into a mirrored node (`occurrenceCount > 1`), display a subtle mirror indicator badge (e.g. diamond icon + `"Mirrored in N locations — See them"`) in the zoomed page header/toolbar so the user knows edits affect multiple locations and can open the Mirror Locations Panel (`GAP-06-04`) without zooming back out.
  - **Sidebar tree**: Mirrored nodes in the sidebar workspace tree (`src/main.tsx:4300-4360`) display a mirror diamond bullet/indicator rather than a plain dot.
  - **Multi-select Mirror**: `MultiSelectMenu` (`src/ProductivityModals.tsx:895-959`) offers a `"Mirror"` action to copy/mirror multiple selected bullets at once.
- **Current Local Behavior**:
  - `EditablePageHeading` (`src/main.tsx:468-590`) and the zoomed toolbar (`src/main.tsx:4570-4670`) show no mirror indicator when zoomed into a mirrored node.
  - `renderSidebarTree` (`src/main.tsx:4300-4360`) does not pass `occurrenceCounts` or render mirror icons.
  - `MultiSelectMenu` (`src/ProductivityModals.tsx:895-959`) includes Complete, Indent, Outdent, Move to…, Code block, and Delete—no Mirror action.
- **Verification Checklist**:
  - **Given** a node `"Shared Plan"` mirrored in 2 locations.
  - **When** the user zooms into `"Shared Plan"`.
  - **Then** the zoomed page header displays `[data-testid="page-mirror-badge"]` indicating `2 locations`, and clicking it opens `[data-testid="mirror-locations-modal"]`.
  - **When** the user opens the sidebar, `"Shared Plan"` displays a mirror diamond indicator.
  - **Automated assertions**: Playwright E2E test verifying zoomed mirror header badge, modal launch, and sidebar mirror icon.

---

### GAP-06-17 — Tag Index / Global Tag Rename & Color Manager + Collaborator `@mention` Directory
- **Priority**: `P2`
- **Topic & Source**: Tags and mentions — https://community.workflowy.com/t/tags-and-mentions/1674 (`#p-3882-mention-a-collaborator-3`)
- **Expected Workflowy Behavior**:
  - **Tag Index / Management Panel** (useful even in single-user local-first mode): A browsable Tag Index (e.g. sidebar section or modal) listing every `#tag` and `@mention` with usage counts, color swatch picker, click-to-filter, and **global rename** (atomic batch command replacing all occurrences of `#old` with `#new` across `text` and `note`, migrating `tag_colors`, with single-step Undo/Redo).
  - **Collaborator `@mention` & Notifications** *(multi-user / sharing dependency)*: Inside a shared subtree, typing `@` suggests collaborators (name + avatar/email) distinctly from plain `@` tags, links the mention to the item, and dispatches a notification to that collaborator.
- **Current Local Behavior**:
  - No Tag Index or global tag rename exists in `src/` or `backend/`. Tag colors can only be managed one-by-one by hovering/right-clicking an individual tag occurrence (`TagColorMenu` at `src/ProductivityModals.tsx:961-1037`).
  - No collaborator/user-sharing or notification system exists (local-first single-user SQLite app).
- **Verification Checklist**:
  - **Given** 3 bullets tagged `#todo` (colored orange).
  - **When** the user opens the Tag Index, sees `#todo (3)` with orange swatch, and renames `#todo` → `#next`.
  - **Then** all 3 bullets update to `#next`, the orange color transfers to `#next`, reload persists the rename, and one `Cmd/Ctrl+Z` reverts all 3 bullets and the color back to `#todo`.
  - *(For collaborator `@mention`, gate verification behind the Sharing/Collaboration milestone: typing `@` in a shared node lists collaborators and creates a notification entry upon selection.)*
  - **Automated assertions**: Backend unit test for atomic tag rename + color migration; Playwright E2E test for Tag Index listing, filtering, rename, and Undo.

---

### GAP-06-18 — Custom Protocol Deep Links (`workflowy://` / `onelist://`) & Desktop Handler
- **Priority**: `P2`
- **Topic & Source**: Links and backlinks — https://community.workflowy.com/t/links-and-backlinks/1676 (`#p-3884-deep-links-7`)
- **Expected Workflowy Behavior**:
  - Support a custom app deep-link scheme (e.g., `onelist://item/<placementId>` and/or optional desktop preference to open app links in desktop wrapper instead of browser) plus an optional `"Copy deep link"` / protocol preference in Settings when running in a packaged desktop/mobile shell.
  - Allow safe custom protocol handling when explicitly configured (while continuing to block dangerous schemes like `javascript:` / `data:` / `file:`).
- **Current Local Behavior**:
  - OneList is a browser SPA using hash URLs `${window.location.origin}/#/${placementId}` (`src/main.tsx:1577`).
  - `safeHref` (`src/editor/richText.ts:55`) and `validate_href` (`backend/documents.py:28`) strictly permit only `http`, `https`, and `mailto`.
  - No desktop wrapper (Electron/Tauri) or OS URL protocol registration exists in this repository.
- **Verification Checklist**:
  - **Given** a packaged desktop build with custom protocol `onelist://` registered (or web fallback handler).
  - **When** a user invokes `onelist://item/<placementId>` from an external app (or pastes/clicks a deep link).
  - **Then** OneList focuses and navigates directly to `#/<placementId>`, while unsafe schemes (`javascript:`, `vbscript:`, `data:`) remain strictly rejected by both `safeHref` and `validate_href`.
  - **Automated assertions**: Unit tests in `tests/editor.test.mjs` and `tests/backend/test_documents.py` verifying scheme allowlist safety and placement-ID routing; integration test for desktop protocol dispatch when a desktop shell is introduced.
