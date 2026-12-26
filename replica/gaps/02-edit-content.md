# Workflowy Parity Gap Specification — 02: Edit Your Content

> **Scope**: Official Workflowy documentation (5 pages) + embedded YouTube video + official doc screenshots/GIFs for **Edit Your Content**, audited against the current OneList (`workflowy-clone-pi`) codebase (`src/`, `backend/`, `tests/`).  
> **Audit Date**: 2026-12-26  
> **Summary**: 14 actionable gaps identified — **7 P0**, **3 P1**, **4 P2**.

---

## 1. Topic Coverage & Video Index Table

| # | Topic | Doc URL | Embedded Video (URL + Title + Transcript Status) | Visual Doc Assets Inspected | Local Status |
|---|---|---|---|---|---|
| 1 | **Add, edit and format** | https://community.workflowy.com/t/add-edit-and-format/1657 | https://www.youtube.com/watch?v=NxY8ow_K0WA — *"Help - Add, Edit and Format"* (6m 36s, uploaded 2026-03-23) — **Full transcript + all 5 chapters extracted** via `yt-dlp` | N/A | **Partial** |
| 2 | **Colors** | https://community.workflowy.com/t/colors/1658 | No embedded video | `colors-text-color.gif` (10×2 Text + Highlight palette, `⌘⇧H` shortcut), `colors-tag-color.gif` | **Partial** |
| 3 | **Text formatting** | https://community.workflowy.com/t/text-formatting/1659 | No embedded video | `text-format.gif` (`H1 H2 H3 ¶ B U I S̶ </> 🔗 A⌄` toolbar), `block-level-format.gif` | **Partial** |
| 4 | **Markdown** | https://community.workflowy.com/t/markdown/1660 | No embedded video | `supported-markdown.png`, `markdown-export.png` (`Formatted` / `Markdown` / `Plain Text` / `OPML` modal) | **Missing** (block/inline MD typing, MD paste & MD export missing; only `` ``` `` code block & bullet-stripped plain paste exist) |
| 5 | **Files and images** | https://community.workflowy.com/t/files-and-images/1661 | No embedded video | `files-drag-and-drop.gif`, `files-resize-image.gif`, `files-thumbnail-size.gif`, `files-image-options.gif`, `pdfs.gif`, `files-export-02..04.png` | **Partial** |

### Extracted Video Chapter Breakdown — *Help - Add, Edit and Format* (`NxY8ow_K0WA`)
1. `00:00–01:02` **Introduction to Workflowy**: Idea-to-draft workflow inside a single outline (zoom, expand/collapse, rearrange, polish without switching tools).
2. `01:02–03:01` **Building the outline**: Starting inside a task node, rapid scribbling with `Enter`/`Tab`, pasting drafted content into standard bullets.
3. `03:01–03:57` **Structuring and organizing**: Expanding/collapsing sections, rearranging bullets via mouse or keyboard to adjust document flow.
4. `03:57–05:56` **Formatting and media**: Selecting text to apply headings, bold, links, and colors (`04:05–04:14`); multi-selecting items and converting them into Paragraph blocks and outdenting (`04:27–04:45`); keeping nested lists as bullets where appropriate (`04:55`); uploading images/GIFs directly into bullets (`05:18–05:40`); inserting links to specific pages (`05:43–05:55`).
5. `05:56–06:36` **Finalizing and exporting**: Exporting the drafted document from the outline in Markdown, Plain Text, or Formatted Text for copying and pasting into external tools (email/blog).

---

## 2. Per-Topic Deep Spec & Comparison

### Topic 1: Add, edit and format (`t/add-edit-and-format/1657` + `NxY8ow_K0WA`)

| Capability | Official Workflowy Behavior (Doc + Video) | Current Local Implementation | Status |
|---|---|---|---|
| **Core outline entry** | `Enter` creates sibling / splits node; `Tab` indents; `Shift+Tab` outdents; inline click-to-edit. | Implemented in `src/main.tsx` (`rowCommand`, L3836–3937) and `src/editor/PlainTextEditor.tsx`. Caret restoration routed via `src/caret.ts` (`restoreCaret`). | **Parity** |
| **Undo / Redo** | `Ctrl/Cmd+Z` undo, `Ctrl/Cmd+Shift+Z` redo across text edits and structural changes. | Implemented globally in `src/main.tsx` (L1560–1581) + `src/editor/typing.ts` (`TypingGroupTracker`, 700 ms coalesce) + `backend/app.py` (`history_result`, `execute_command`). | **Parity** |
| **IME composition safety** | Uninterrupted CJK/IME composition without splitting or dropping text. | Protected via `isComposing`, `keyCode === 229`, 80 ms Safari post-composition Enter guard, and uncontrolled `contentEditable` during composition (`src/editor/PlainTextEditor.tsx` L161, L214–219; `src/editor/NoteEditor.tsx` L195–210; `tests/e2e/m1-ime.spec.ts`). | **Parity** |
| **Notes (`Shift+Enter`)** | Every node has a note field beneath it focused via `Shift+Enter`; supports multi-line detail, links, dates, formatting, and metadata. | `Shift+Enter` opens/exits `NoteEditor` (`src/main.tsx` `openNote`/`closeNote` L3153–3176; `src/editor/NoteEditor.tsx`). **Gap**: `NoteEditor` is a plain `<textarea>` — no rich formatting marks, no `SelectionToolbar`, no clickable/auto-detected external links, and no date picker, even though `nodes.note_json` already stores `{text, marks}` (`backend/migration.py` L29). Zoomed `EditablePageHeading` (`src/main.tsx` L430–520) also lacks `SelectionToolbar` and rich preview. | **Partial** (`GAP-02-09`) |
| **Paste Markdown, Plain Text & Formatted HTML** | Pasting plain text, Markdown, or formatted HTML (`text/html`) converts headings, bold/italic/underline/strike/code, links, quotes, and lists cleanly without manual cleanup. | `PlainTextEditor.tsx` `onPaste` (L269–310) reads ONLY `text/plain` (plus clipboard `files`). Multi-line paste (`parsePastedLines` L22–43) strips `-`/`*`/`•` and preserves indentation, and single-line URLs auto-link (`handlePasteText` L2320–2481), but **`text/html` is ignored** and **Markdown syntax is not parsed**. Nested multi-line paste (`handlePasteLines` L2531–2578) also executes separate commands per line rather than one atomic `batch` (breaking single-step undo). | **Partial** (`GAP-02-06`) |
| **Drag & drop images/files** | Drag and drop images/files directly into the document. | Row-level `onDragOver`/`onDrop` implemented in `src/editor/NodeRow.tsx` (L396–416) + clipboard image paste in `PlainTextEditor.tsx` (L270–275). | **Partial** (`GAP-02-14`) |
| **Inline formatting & Markdown shortcuts** | `Ctrl/Cmd+B`, `Ctrl/Cmd+I`, underline, colors, highlights, strikethrough, inline code, links; Markdown as-you-type (`#`, `---`, `- [ ]`, `` ``` ``). | `Cmd/Ctrl+B`, `I`, `U`, `Shift+C`, `K` and `` ``` `` work (`src/main.tsx` L3050–3077, L3715–3735). Missing strikethrough, text/highlight colors, and `#` / `---` / `- [ ]` / `>` live triggers. | **Partial** (`GAP-02-01`, `GAP-02-02`, `GAP-02-05`) |
| **Multi-select turn into Paragraph / block types** | Video `04:27–04:45`: Select multiple bullets and convert them to Paragraph (or other block styles) in one action, then outdent. | `MultiSelectMenu` (`src/ProductivityModals.tsx` L895–937) supports Complete, Indent, Outdent, Move, Code block, Delete — no Turn into Paragraph/Heading/Quote/To-do. | **Partial** (`GAP-02-04`) |
| **Editing external links (desktop & mobile)** | Doc: place caret in item containing external link, tap link (without long-press) to edit. Video `05:43–05:55`: inline link creation & editing. | `RichPreview.tsx` (L402–411) renders `<a target="_blank" class="external-link">` with `pointer-events: auto` over the editor, so clicking/tapping immediately opens the URL in a new tab instead of offering an edit/open popover when editing the row. | **Partial** (`GAP-02-11`) |
| **Mobile Quick Add / Share To** | Native iOS/Android Quick Add shortcut & OS Share To sheet. | Web-only local app; no native iOS/Android apps. *(Documented out-of-scope for local web MVP; could later be approximated via PWA Web Share Target.)* | **N/A (Mobile-native)** |

---

### Topic 2: Colors (`t/colors/1658`)

| Capability | Official Workflowy Behavior (Doc + GIFs) | Current Local Implementation | Status |
|---|---|---|---|
| **Text color (foreground)** | Select text → Selection Toolbar shows `A ⌄` split button → open dropdown → **Text** row has Clear/Reset + 10 colors (Red, Orange, Yellow, Green, Teal, Sky, Blue, Purple, Pink, Gray). | **Missing**. `Mark` (`src/domain.ts` L4–9), `FormatKind` (`src/editor/richText.ts` L4), `SelectionToolbar.tsx`, `RichPreview.tsx`, `backend/documents.py` (L12–26), and `backend/interchange.py` (L67) have no text color mark. `src/style.css` has `--wf-background-*` tokens (L20–29) but no foreground `--wf-text-color-*` palette tokens. | **Missing** (`GAP-02-01`) |
| **Highlight color (background)** | Same `A ⌄` dropdown → **Highlight** row has Clear/Reset + 10 matching background highlight colors (Red, Orange, Yellow, Green, Teal, Sky, Blue, Purple, Pink, Gray). | **Missing**. No highlight mark in frontend or backend schema/validators. | **Missing** (`GAP-02-01`) |
| **One-click re-apply last style + `⌘⇧H` shortcut** | Step 4 + `colors-text-color.gif`: Clicking the `A` half of the split button (or pressing `Cmd/Ctrl+Shift+H`, shown in dropdown footer *"Style text/apply style ⌘⇧H"*) immediately applies the last-used text/highlight style to the current selection. | **Missing**. No last-style state, no split color button, no `Cmd/Ctrl+Shift+H` handler in `src/main.tsx`. | **Missing** (`GAP-02-01`) |
| **Color a `#tag` or `@mention`** | Mouse over a `#` or `@` tag → click down arrow to the **left** of the tag → choose color; all occurrences of that tag update workspace-wide. | **Mostly Parity**: Global `tag_colors` SQLite table (`backend/migration.py` L131–135; `backend/app.py` L1569–1597), 10-color `TagColorMenu` + reset (`src/ProductivityModals.tsx` L940–1037), instant workspace-wide update. **Minor UX Gaps**: (1) `.tag-color-trigger` is positioned top-right (`src/features.css` L960–980; `RichPreview.tsx` L183–214) rather than to the left of the tag; (2) tags inside `NoteEditor.tsx` (L113–147) lack the hover down-arrow trigger and only open `TagColorMenu` via right-click (`onContextMenu`). | **Partial** (`GAP-02-12`) |

---

### Topic 3: Text formatting (`t/text-formatting/1659`)

| Capability | Official Workflowy Behavior (Doc + GIFs) | Current Local Implementation | Status |
|---|---|---|---|
| **Inline: Bold** | Selection toolbar `B`, `Cmd/Ctrl+B`. | Implemented (`src/editor/richText.ts`, `SelectionToolbar.tsx` L243–254, `src/main.tsx` L3715–3735). Zero-overhang `-webkit-text-stroke` verified in `tests/e2e/text-formatting-alignment.spec.ts`. | **Parity** |
| **Inline: Italic** | Selection toolbar `I`, `Cmd/Ctrl+I`. | Implemented (`SelectionToolbar.tsx` L255–266, `src/main.tsx` L3715–3735). | **Parity** |
| **Inline: Underline** | Selection toolbar `U`, `Cmd/Ctrl+U`. | Implemented (`SelectionToolbar.tsx` L267–278, `src/main.tsx` L3715–3735). | **Parity** |
| **Inline: Strikethrough** | Selection toolbar `S̶` (`text-format.gif`), keyboard shortcut (`Cmd/Ctrl+Shift+X` / `Alt+Shift+5`). | **Missing** across `domain.ts`, `richText.ts`, `SelectionToolbar.tsx`, `RichPreview.tsx`, `backend/documents.py`, `backend/interchange.py`, and `main.tsx`. | **Missing** (`GAP-02-02`) |
| **Inline: Inline code** | Selection toolbar `</>`, `Cmd/Ctrl+Shift+C`. | Implemented (`SelectionToolbar.tsx` L279–290, `src/main.tsx` L3715–3735, `tests/e2e/code-blocks.spec.ts`). | **Parity** |
| **Inline: Link** | Selection toolbar `🔗`, `Cmd/Ctrl+K` with URL form + unlink. | Implemented (`SelectionToolbar.tsx` L291–344, `src/main.tsx` L1485–1505, `applyLinkSelection` L3233–3249). | **Parity** |
| **Inline: Text color & Text highlight** | Selection toolbar `A ⌄` split button + `Cmd/Ctrl+Shift+H`. | **Missing**. | **Missing** (`GAP-02-01`) |
| **Toolbar hover shortcut tooltips** | *"All text formats have keyboard shortcuts. You can see them by hovering over an option in the text format widget."* | Tooltips exist on `B`, `I`, `U`, `</>`, `🔗` (`SelectionToolbar.tsx` L249–297), but hardcode macOS symbols (`⌘B`, `⇧⌘C`) instead of platform-aware `Ctrl+` on Windows/Linux, and lack tooltips for missing buttons. | **Partial** (`GAP-02-03`) |
| **Block formats in Selection Toolbar** | `H1`, `H2`, `H3`, `¶` (Paragraph) buttons at the left of the text format widget (`text-format.gif`). | **Missing** from `SelectionToolbar.tsx`. | **Missing** (`GAP-02-03`) |
| **Block formats in Slash Commands & "Turn into …" menu** | `H1`, `H2`, `H3`, `Paragraph`, `To-do`, `Quote`, `Code Block`, `Divider`, `Board`, `Bullets` (+ `AI Node`). | `LayoutMode` (`src/domain.ts` L12; `backend/app.py` L563, L801) ONLY supports `'list' | 'board' | 'code'`. `NodeRow.tsx` `Turn into` (L754–792) only has `Bullet | Board | Code`. `slashCommandsFor` (`src/ProductivityModals.tsx` L587–663) only has `board` and `codeBlock` (plus `complete` which toggles completion rather than turning into a To-do checkbox node). Missing `H1`, `H2`, `H3`, `Paragraph`, `To-do`, `Quote`, `Divider`, and `Bullets` reset for all block types. *(Note: `AI Node` is a cloud AI product feature, tracked as optional P2/out-of-core.)* | **Partial** (`GAP-02-04`) |
| **Block formats via Markdown marker + space** | `# ` (H1), `## ` (H2), `### ` (H3), `> ` (Quote), `[ ] ` (To-do), `---` (Divider), `` ``` `` (Code block). | Only `` ``` `` is implemented (`src/main.tsx` L3050–3077). All other 6 block markers are **Missing**. | **Missing** (`GAP-02-05`) |

---

### Topic 4: Markdown (`t/markdown/1660`)

| Capability | Official Workflowy Behavior (Doc + Screenshots) | Current Local Implementation | Status |
|---|---|---|---|
| **Write in Markdown (live auto-conversion)** | Doc 1660 + 1659 + 1657: Typing `# `, `## `, `### ` (H1–H3), `> ` (Blockquote), `[] ` / `[ ] ` / `- [ ] ` (To-do), `---` (Divider), `` ``` `` (Code block) converts immediately on trigger. Inline markdown (`**bold**`, `*italic*`, `` `code` ``, `~~strike~~`, `[text](url)`) auto-converts when closing delimiter/space is typed. | Only `` ``` `` on an empty node converts to Code Block (`src/main.tsx` L3050–3077). No other block or inline Markdown typing triggers exist in `handleTextInput` (`src/main.tsx` L3048–3129). | **Missing** (`GAP-02-05`) |
| **Paste Markdown** | `supported-markdown.png` + Doc 1660: Pasting Markdown auto-converts H1/H2/H3, `**Bold**`, `*Italic*`, `***Bold + Italic***`, `~~Strikethrough~~`, `---` Divider, `> Blockquote`, `` `Inline code` ``, `[text](url)` links, `- [ ]`/`- [x]` tasks, fenced code blocks, and nested `-`/`*`/numbered lists into native Workflowy nodes & marks. | `PlainTextEditor.tsx` `parsePastedLines` (L22–43) only splits lines, computes indent levels, and strips `-`/`*`/`•`. No Markdown syntax is converted on single-line or multi-line paste. | **Missing** (`GAP-02-06`) |
| **Export Markdown (per-node bullet menu)** | Doc 1660 + `markdown-export.png`: Open bullet `•••` menu → **Export** → modal with 4 radio tabs (`Formatted` \| `Markdown` \| `Plain Text` \| `OPML`), pre-selected textarea preview showing `# Heading 1`, `## Heading 2`, `### Heading 3`, `**Bold**`, `*Italic*`, `***Bold + Italic***`, `~~Strikethrough~~`, `- [ ] Todo`, etc., ready for `Cmd/Ctrl+C` or download. | **Missing**. `NodeRow.tsx` bullet menu (L697–831) has no `Export` option. `src/Interchange.tsx` and `backend/interchange.py` only export the *entire* workspace as `OPML` or `Plain text` — no Markdown exporter, no Formatted HTML exporter, and no per-node subtree export dialog. | **Missing** (`GAP-02-07`) |

---

### Topic 5: Files and images (`t/files-and-images/1661`)

| Capability | Official Workflowy Behavior (Doc + GIFs/PNGs) | Current Local Implementation | Status |
|---|---|---|---|
| **Add file or image** | Drag-and-drop onto outline, bullet menu (`Upload file`), slash command (`/upload`), or clipboard paste. | Implemented via `NodeRow.tsx` (`onDrop` L408–416, `upload-file-menu-button` L743–751), `ProductivityModals.tsx` (`slash-upload-file` L641–646), and `PlainTextEditor.tsx` (`onPaste` L270–275). Backend `POST /api/nodes/{node_id}/attachments` (`backend/app.py` L1347–1424). | **Parity** (drop-between-bullets & undo tracked in `GAP-02-14`) |
| **Resize an image** | Hover image → drag vertical bar left/right to shrink/enlarge; persists across reloads. | Implemented in `src/editor/AttachmentsView.tsx` (`beginResize` L42–81, `.image-resize-handle` L162–167), persisted via `PATCH /api/attachments/{id}` (`backend/app.py` L1466–1480), E2E tested in `tests/e2e/gaps-4-7-8.spec.ts` (L39–54). | **Parity** (undo tracked in `GAP-02-14`) |
| **Set default image size** | Settings menu → **Images** → `Image thumbnails size` (`Big` or `Small`), applied to newly uploaded images. | **Missing**. Hardcoded `default_width = 480` in `backend/app.py` L1392 and `AttachmentsView.tsx` L26. No Settings menu or image thumbnail size preference exists. | **Missing** (`GAP-02-10`) |
| **View image options menu** | Hover image → options button → `Show full-screen`, `View original`, `Download`, `Delete`, `Settings` (`files-image-options.gif`). | `AttachmentsView.tsx` (L119–160) has `Show full-screen`, `View original`, `Download`, `Delete` — **missing `Settings`**. Full-screen `ImageLightbox` (L241–356) works cleanly. | **Partial** (`GAP-02-10`) |
| **Delete a file** | Bullet menu → **Delete** (deletes bullet + file) or image/file delete action. | Implemented: deleting bullet cascades attachments (`backend/migration.py` L110), and attachment cards/menus have Delete buttons (`DELETE /api/attachments/{id}`). | **Parity** (undo tracked in `GAP-02-14`) |
| **Download all files and images (ZIP)** | Settings → **Backup** → **Download Files** → create/download ZIP archive containing all uploaded files and images. | **Missing**. No backend ZIP archive endpoint and no UI control in `Interchange.tsx` or Settings. | **Missing** (`GAP-02-13`) |
| **View PDF files inline** | Drag-and-drop PDF → renders cover thumbnail inline → click cover to open full-screen scrollable PDF viewer with page indicator (`1 / 30`), zoom (`- 100% +`), download, and `X`/click-outside close (`pdfs.gif`). | **Missing**. `AttachmentsView.tsx` (L12–14) renders PDFs as plain `FileAttachmentCard` download links. `backend/app.py` (L81, L1447–1461) forces `Content-Disposition: attachment` + `application/octet-stream` for PDFs, blocking inline preview. | **Missing** (`GAP-02-08`) |
| **Upload limits & feedback** | Free 100 MB total / Pro 5 GB max file / 15 files/min rate limit with clear error messaging. | `backend/app.py` L77 enforces `MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024` (25 MB per file) with HTTP 413; no client-side upload progress indicator, pre-flight size feedback, or undo/redo for attachment operations. | **Partial** (`GAP-02-14`) |

---

## 3. Actionable Gap Registry

### `GAP-02-01` — Inline Text Color & Highlight (Background) Color Marks, Split-Button Palette & `⌘⇧H`
- **Priority**: `P0`
- **Topic & Source**:
  - Colors: https://community.workflowy.com/t/colors/1658 ("Color or highlight text", `colors-text-color.gif`)
  - Text formatting: https://community.workflowy.com/t/text-formatting/1659 ("Inline text formats")
  - Add, edit and format: https://community.workflowy.com/t/add-edit-and-format/1657 + Video *Help - Add, Edit and Format* (`NxY8ow_K0WA`, `04:05–04:14`)
- **Expected Workflowy Behavior**:
  1. RichText supports two color mark kinds: `textColor` (foreground) and `highlight` (background), each with a constrained 10-color enum matching the official palette (`red`, `orange`, `yellow`, `green`, `teal`, `sky`, `blue`, `purple`, `pink`, `gray`).
  2. Selecting text displays a split `A ⌄` button at the right end of `SelectionToolbar`:
     - Clicking `⌄` opens a two-row color popover: **Text** (Reset/Clear swatch + 10 colored `A` swatches) and **Highlight** (Reset/Clear swatch + 10 tinted-background `A` swatches), with footer `Style text/apply style` (`⌘⇧H` / `Ctrl+Shift+H`).
     - Selecting a color applies/replaces only that channel (`textColor` or `highlight`) across the selected range (overlapping marks of the same channel are split/replaced cleanly, while `textColor` and `highlight` can coexist on the same range).
     - Clicking Reset clears that channel on the selection.
     - Clicking the `A` half directly — or pressing `Cmd/Ctrl+Shift+H` — immediately applies the **last-used** text/highlight style (remembered across selections, persisted in `localStorage`).
     - When collapsed caret is toggled with `Cmd/Ctrl+Shift+H`, pending style applies to newly typed text (matching `pendingFormatsRef` behavior for `B`/`I`/`U`/`C`).
  3. Inline colored/highlighted spans must preserve exact horizontal text metrics (zero padding/margin overhang — use `color` and `box-shadow` / `background-color` only) so `PlainTextEditor` caret & selection stay aligned with `RichPreview`.
  4. Persists through `editText`, `splitPlacement`, `mergePlacement`, OPML export/import, and Undo/Redo (`Cmd/Ctrl+Z` / `Cmd/Ctrl+Shift+Z`).
- **Current Local Behavior**:
  - `src/domain.ts` L4–9 (`Mark`) only defines `bold | italic | underline | code | link | tag | mention | reference | date`.
  - `src/editor/richText.ts` L4 (`FormatKind`), `normalizeMarks` (L91–137), and `SelectionToolbar.tsx` (L243–301) have no color marks or color picker UI.
  - `backend/documents.py` L12–26 (`MARK_KINDS`, `MARK_FIELDS`, `_validate_mark`) and `backend/interchange.py` L67 (`MARK_KINDS`, `_validate_marks`) reject any mark kind outside those 9.
  - `src/style.css` L20–29 defines `--wf-background-{red..gray}` for tags, but no foreground `--wf-text-{red..gray}` tokens.
- **Verification Checklist**:
  - **Given** a bullet with text `"Meet with sales team and take notes"`:
    - **When** the user selects `"sales team"`, clicks the `⌄` dropdown in `SelectionToolbar`, and chooses Text `red` and Highlight `yellow`:
    - **Then** `.rich-preview` renders `"sales team"` with `data-text-color="red"` and `data-highlight="yellow"`, bounding-box width matches `.plain-content` selection within `<= 1.0px`, and both marks survive `page.reload()`.
  - **When** the user selects `"take notes"` and clicks the `A` split button (or presses `Meta/Control+Shift+H`):
    - **Then** the last-used style is applied immediately without opening the dropdown.
  - **When** the user presses `Meta/Control+Z`:
    - **Then** the color/highlight mark is undone while text remains intact.
  - **When** the user splits the node mid-colored-span via `Enter` and merges back via `Backspace`:
    - **Then** color/highlight marks split cleanly across both nodes and merge without corruption.
  - **Automated assertions**: Backend unit tests in `tests/backend/` validating `textColor`/`highlight` mark validation (valid 10 colors accepted, arbitrary CSS/XSS strings rejected with HTTP 400/422) + OPML round-trip; Playwright E2E test verifying toolbar picker, last-style apply, `Cmd/Ctrl+Shift+H`, reload persistence, undo/redo, and `<= 1.0px` alignment.

---

### `GAP-02-02` — Inline Strikethrough Formatting (`<s>`)
- **Priority**: `P0`
- **Topic & Source**:
  - Text formatting: https://community.workflowy.com/t/text-formatting/1659 ("Inline text formats", `text-format.gif`)
  - Markdown: https://community.workflowy.com/t/markdown/1660 (`supported-markdown.png`, `markdown-export.png`)
- **Expected Workflowy Behavior**:
  1. `strikethrough` is a first-class inline `FormatKind` alongside `bold`, `italic`, `underline`, and `code`.
  2. Appears as `S̶` button in `SelectionToolbar` (between Italic and Inline Code, matching `text-format.gif`) with `aria-pressed` state reflecting active coverage.
  3. Keyboard shortcut `Cmd/Ctrl+Shift+X` (and `Alt+Shift+5` alias) toggles strikethrough on selected text or toggles collapsed-caret pending format (`pendingFormatsRef`).
  4. Renders as `<s>` inside `RichPreview` with `text-decoration: line-through` (combinable with `underline` via CSS `text-decoration-line` or nested elements so both remain visible when combined), preserving `<= 1.0px` width alignment.
  5. Persists in SQLite, survives `splitPlacement`/`mergePlacement`, OPML & Markdown export/import (`~~text~~`), and Undo/Redo.
- **Current Local Behavior**:
  - `src/domain.ts` L5, `src/editor/richText.ts` L4–8, `src/editor/RichPreview.tsx` L7–23 & L390–400, `src/editor/SelectionToolbar.tsx` L243–301, `src/main.tsx` L3715–3735, `backend/documents.py` L12–25, and `backend/interchange.py` L67 & L140 all omit `strikethrough`.
- **Verification Checklist**:
  - **Given** a bullet `"Ship legacy endpoint"`:
    - **When** the user selects `"legacy"` and clicks `[data-testid="format-strikethrough"]` (or presses `Meta/Control+Shift+X`):
    - **Then** `.rich-preview s` renders `"legacy"` with `line-through`, toolbar button has `aria-pressed="true"`, preview text width matches plain selection within `<= 1.0px`, and reload preserves `<s>`.
  - **When** the user presses `Meta/Control+Z`:
    - **Then** strikethrough mark is removed and text stays `"Ship legacy endpoint"`.
  - **Automated assertions**: Unit tests in `tests/editor.test.mjs` (`toggleFormat`/`splitRichText`/`mergeRichText` with `strikethrough`), backend mark validation tests, and Playwright E2E test (including bold+italic+strikethrough composition and alignment).

---

### `GAP-02-03` — `SelectionToolbar` Block Format Controls (`H1`, `H2`, `H3`, `¶`) & Platform-Aware Shortcut Tooltips
- **Priority**: `P0`
- **Topic & Source**:
  - Text formatting: https://community.workflowy.com/t/text-formatting/1659 ("Format inline text", "Block-level formats: Available in the text format widget", `text-format.gif`)
  - Colors: https://community.workflowy.com/t/colors/1658
- **Expected Workflowy Behavior**:
  1. When text is selected in a normal/heading/paragraph/quote/todo row, `SelectionToolbar` displays the full Workflowy button strip in order:
     `H1 | H2 | H3 | ¶ | B | U | I | S̶ | </> | 🔗 | A ⌄`
  2. Clicking `H1`, `H2`, `H3`, or `¶` converts the active node's block type (clicking an active `H1`/`H2`/`H3`/`¶` toggles it back to standard `list` bullet or applies the target type), preserving the current text selection and supporting `Cmd/Ctrl+Z` undo.
  3. Every button in `SelectionToolbar` shows a hover tooltip (`title` / accessible tooltip) displaying its **platform-aware** keyboard shortcut (`⌘` on macOS, `Ctrl+` on Windows/Linux — e.g., `Bold (⌘B)` vs `Bold (Ctrl+B)`).
  4. Toolbar stays clamped inside viewport width even with the wider button set (`clamp` calculation in `SelectionToolbar.tsx` L58 & L227 currently assumes half-width `84px`).
- **Current Local Behavior**:
  - `src/editor/SelectionToolbar.tsx` L243–301 renders only `B`, `I`, `U`, `</>`,`🔗` (5 buttons), omits `H1`, `H2`, `H3`, `¶`, `S̶`, `A ⌄`, hardcodes macOS `⌘`/`⇧` symbols in `title` attributes (L249, L261, L273, L285, L297), and clamps `centerX` with fixed `84px` half-width (L58).
- **Verification Checklist**:
  - **Given** a bullet `"Quarterly Roadmap"` with `"Quarterly"` selected:
    - **When** the selection toolbar appears:
    - **Then** `[data-testid="format-h1"]`, `format-h2`, `format-h3`, `format-paragraph`, `format-bold`, `format-underline`, `format-italic`, `format-strikethrough`, `format-code`, `format-link`, and `format-color` are all visible and stay within `window.innerWidth`.
  - **When** the user clicks `H1`:
    - **Then** the row transitions to `data-node-type="h1"`, `format-h1` shows `aria-pressed="true"`, and `Meta/Control+Z` reverts it to standard bullet.
  - **Automated assertions**: Playwright E2E test checking all 11 toolbar controls, viewport clamping at `375px` mobile and `1280px` desktop widths, tooltip platform formatting, and H1/H2/H3/Paragraph toggling with reload persistence.

---

### `GAP-02-04` — Core Block-Level Node Formats (`H1`, `H2`, `H3`, `Paragraph`, `To-do`, `Quote`, `Divider`) Across Data Model, Bullet Menu, Slash Menu & Multi-Select
- **Priority**: `P0`
- **Topic & Source**:
  - Text formatting: https://community.workflowy.com/t/text-formatting/1659 ("Block-level formats" — Slash commands & `'Turn into ...'` dropdown)
  - Add, edit and format: https://community.workflowy.com/t/add-edit-and-format/1657 ("Node types") + Video `NxY8ow_K0WA` (`04:05–05:14`)
- **Expected Workflowy Behavior**:
  1. Node block type (`layoutMode` or `nodeType`) supports all documented formatting types:
     - `list` (Bullets — default)
     - `h1`, `h2`, `h3` (Headings with distinct typographic scale and bold weight)
     - `paragraph` (Paragraph — hides bullet dot visually when unselected/document-style, maintains outline hierarchy)
     - `todo` (To-do — renders interactive checkbox next to bullet; clicking checkbox toggles `completedAt`)
     - `quote` (Quote — renders left vertical accent bar and quote styling)
     - `code` (Code Block — already implemented)
     - `divider` (Divider — renders horizontal rule; non-text or empty structural separator)
     - `board` (Board — already implemented)
  2. All block types are accessible from:
     - **Bullet `•••` menu → "Turn into"**: Bullets, H1, H2, H3, Paragraph, To-do, Quote, Code Block, Divider, Board.
     - **Slash commands**: `/h1`, `/h2`, `/h3`, `/paragraph` (`/p`), `/todo` (`/checkbox`), `/quote`, `/code block`, `/divider` (`/hr`), `/board`, `/bullets`.
     - **Multi-select floating menu**: "Turn into…" action allowing batch conversion of selected bullets (e.g., Video `04:27–04:36`: select multiple bullets → turn into Paragraphs).
     - **Keyboard shortcuts**: `Alt+Cmd/Ctrl+1/2/3` (H1–H3), `Alt+Cmd/Ctrl+0` (Bullet/Paragraph), `Alt+Cmd/Ctrl+4` (To-do), `Alt+Cmd/Ctrl+5` (Quote), `Alt+Cmd/Ctrl+6` (Code block — already exists), etc.
  3. Persists in SQLite (`nodes.layout_mode`), OPML (`_loomtree_layout_mode`), Markdown export, search (`is:todo`, `is:quote`, `is:code-block`, etc.), and Undo/Redo via `setLayoutMode` command.
  4. *(Note: `AI Node` listed in Doc 1659 is a cloud LLM feature and is intentionally excluded from local-first core parity unless an AI integration milestone is scoped.)*
- **Current Local Behavior**:
  - `src/domain.ts` L12 restricts `LayoutMode = 'list' | 'board' | 'code'`.
  - `backend/app.py` L563 & L801, `backend/interchange.py` L68, and `backend/migration.py` L286 restrict `layout_mode` to `{"list", "board", "code"}`.
  - `src/editor/NodeRow.tsx` L754–792 (`Turn into` segment) only renders `Bullet`, `Board`, `Code`.
  - `src/ProductivityModals.tsx` L587–663 (`slashCommandsFor`) only has `board` and `codeBlock` (no H1–H3, Paragraph, To-do, Quote, Divider, Bullets).
  - `MultiSelectMenu` (`src/ProductivityModals.tsx` L895–937) only supports `Code block` conversion, not other block types.
- **Verification Checklist**:
  - **Given** a standard bullet row:
    - **When** the user types `/h1`, `/h2`, `/h3`, `/paragraph`, `/todo`, `/quote`, `/divider`, or selects them via Bullet Menu → `Turn into`:
    - **Then** the row exposes `data-node-type` matching the chosen block type, renders the corresponding visual style (checkbox for `todo` that toggles `completedAt`, left bar for `quote`, horizontal rule for `divider`, heading typography for `h1`–`h3`), and persists after `page.reload()`.
  - **When** the user multi-selects 3 bullets and converts them to `Paragraph` (or `To-do`):
    - **Then** all 3 nodes update in a single atomic `batch` command and revert together on one `Meta/Control+Z`.
  - **Automated assertions**: Backend tests verifying `setLayoutMode` and OPML round-trip for every new mode; Playwright E2E tests covering slash commands, bullet menu `Turn into`, To-do checkbox click toggling completion, multi-select batch conversion, and Undo/Redo.

---

### `GAP-02-05` — Live Markdown-as-You-Type Auto-Conversion (Block Markers & Inline Formatting)
- **Priority**: `P0`
- **Topic & Source**:
  - Markdown: https://community.workflowy.com/t/markdown/1660 ("Write in markdown")
  - Text formatting: https://community.workflowy.com/t/text-formatting/1659 ("Available by typing their markdown marker plus a space")
  - Add, edit and format: https://community.workflowy.com/t/add-edit-and-format/1657 ("Formatting text")
- **Expected Workflowy Behavior**:
  1. **Block-level Markdown triggers (at start of a non-code-block node)**:
     - `# ` → H1 (strips `# `, preserves remaining text/caret at offset 0)
     - `## ` → H2
     - `### ` → H3
     - `> ` → Blockquote
     - `[] `, `[ ] `, or `- [ ] ` → To-do checkbox
     - `---` (on empty line, immediately or on space/Enter) → Divider
     - `` ``` `` → Code Block (already works; also accept `` ``` `` + Space/Enter cleanly)
  2. **Inline Markdown triggers (outside code blocks & inline code, never during IME composition)**:
     - `**text**` → removes `**` delimiters and applies `bold` mark to `text`
     - `*text*` (or `_text_`) → removes `*` delimiters and applies `italic` mark
     - `` `code` `` → removes backticks and applies `code` mark
     - `~~text~~` → removes `~~` delimiters and applies `strikethrough` mark
     - `[label](https://example.com)` → replaces with `label` carrying `{ kind: 'link', href: 'https://example.com' }` (validated by `safeHref`)
  3. **Undo ergonomics**: Pressing `Cmd/Ctrl+Z` immediately after an auto-conversion reverts the conversion back to the raw typed Markdown text (so users who literally wanted `# ` or `*foo*` can easily keep it), and never fires while `event.isComposing` or `keyCode === 229` is true.
  4. Caret position is restored cleanly via `restoreCaret` immediately after the converted text with zero DOM flicker.
- **Current Local Behavior**:
  - `src/main.tsx` `handleTextInput` (L3048–3077) ONLY checks `if (effective.layoutMode !== 'code' && value === '```')`.
  - No other block or inline Markdown trigger exists anywhere in `src/main.tsx`, `src/editor/PlainTextEditor.tsx`, or `src/editor/richText.ts`.
- **Verification Checklist**:
  - **Given** an empty bullet focused at offset 0:
    - **When** the user types `# Heading One`, `## Heading Two`, `### Heading Three`, `> Wise quote`, `[ ] Buy milk`, `[] Ship`, `- [ ] Review`, or `---`:
    - **Then** each marker is stripped automatically, the node switches to the corresponding block type (`h1`, `h2`, `h3`, `quote`, `todo`, `divider`), text contains only the body (e.g., `"Heading One"`), and `Meta/Control+Z` restores the raw markdown string.
  - **Given** a normal bullet:
    - **When** the user types `Make **bold**, *italic*, ~~old~~, \`cmd\`, and [Docs](https://example.com)`:
    - **Then** all 5 inline spans convert to their respective marks with literal delimiters removed, caret lands cleanly at the end, and reload preserves all marks.
  - **Given** active IME composition (`isComposing: true`):
    - **When** `# ` or `**` appears during composition:
    - **Then** no conversion triggers until composition ends.
  - **Automated assertions**: Unit tests for Markdown inline/block parser edge cases (escaped `\*`, unmatched `*`, invalid URL `[x](javascript:alert(1))` rejected, UTF-16 emoji offsets) + Playwright E2E test covering all triggers, IME guard, reload, and undo-to-raw-text.

---

### `GAP-02-06` — Paste Markdown & Formatted HTML (`text/html`) Auto-Conversion with Atomic Undo
- **Priority**: `P0`
- **Topic & Source**:
  - Markdown: https://community.workflowy.com/t/markdown/1660 ("Paste markdown", `supported-markdown.png`)
  - Add, edit and format: https://community.workflowy.com/t/add-edit-and-format/1657 ("Adding content: Workflowy supports pasting markdown, plain text, and formatted HTML")
- **Expected Workflowy Behavior**:
  1. **Paste Markdown** (both single-line and multi-line `text/plain` containing Markdown):
     - Parses block syntax per line: `# `/`## `/`### ` → H1/H2/H3, `> ` → Quote, `- [ ] ` / `- [x] ` → To-do (uncompleted/completed), `---` → Divider, fenced `` ``` ... ``` `` → single multi-line Code Block node, indented `-`/`*`/numbered lists → nested child bullets.
     - Parses inline syntax on every pasted line: `**bold**`, `*italic*`, `***bold+italic***`, `~~strikethrough~~`, `` `inline code` ``, `[label](url)` (validated via `safeHref`), and bare URLs.
  2. **Paste Formatted HTML (`text/html`)**:
     - When clipboard contains `text/html` (e.g., copied from a web page, Google Docs, Notion, or another Workflowy pane) and the target node is not a code block:
     - Safely parses HTML via `DOMParser` (stripping scripts/styles/unsafe `javascript:` hrefs) into structured nodes & `RichText` marks: `<h1>`–`<h3>` → H1–H3, `<blockquote>` → Quote, `<pre><code>` → Code Block, `<hr>` → Divider, nested `<ul>`/`<ol>`/`<li>` → nested outline hierarchy, `<b>`/`<strong>` → `bold`, `<i>`/`<em>` → `italic`, `<u>` → `underline`, `<s>`/`<del>`/`<strike>` → `strikethrough`, `<code>` → `code`, `<a href>` → `link`, and color/background styles mapped to closest supported palette tokens where applicable.
     - `Cmd/Ctrl+Shift+V` (paste as plain text) bypasses HTML/Markdown formatting and pastes raw text.
  3. **Atomic Undo**: Multi-line nested paste commits as ONE `batch` command so a single `Cmd/Ctrl+Z` cleanly undoes the entire paste.
- **Current Local Behavior**:
  - `src/editor/PlainTextEditor.tsx` `onPaste` (L269–310) ignores `event.clipboardData.getData('text/html')` completely and only reads `text/plain`.
  - `parsePastedLines` (`PlainTextEditor.tsx` L22–43) strips `-`/`*`/`•` and returns `{ text, indent }` with zero Markdown block/inline parsing.
  - `handlePasteLines` (`src/main.tsx` L2531–2578) executes nested pastes via sequential `await saveCommand(...)` calls in a loop instead of a single `batch` command, creating N separate undo steps!
- **Verification Checklist**:
  - **Given** an empty bullet:
    - **When** the user pastes the full Markdown document from `supported-markdown.png` (H1, H2, H3, `**Bold**`, `*Italic*`, `***Bold+Italic***`, `~~Strike~~`, `---`, `> Blockquote`, `` `Inline code` ``, `- [ ] Todo`, nested `- Child`, fenced `` ```js\nconst x = 1\n``` ``):
    - **Then** all nodes are created with exact `layoutMode`, nesting depth, completion state, and inline marks, and **one** `Meta/Control+Z` undoes the entire pasted tree cleanly.
  - **When** the user pastes `text/html` (`<p><b>Hello</b> <a href="https://example.com">World</a></p><ul><li>One<ul><li>Sub</li></ul></li></ul>`) into a bullet:
    - **Then** bold, link, and nested hierarchy are preserved, and unsafe `<script>` or `javascript:` links are stripped.
  - **Automated assertions**: Unit tests for Markdown paste parser & HTML paste sanitizer/converter + Playwright E2E tests dispatching synthetic `ClipboardEvent` with `text/plain` Markdown and `text/html`, verifying DOM, reload persistence, and single-step `Cmd/Ctrl+Z`.

---

### `GAP-02-07` — Per-Node Export Modal (`Formatted` / `Markdown` / `Plain Text` / `OPML`) & Markdown Serializer/Importer
- **Priority**: `P0`
- **Topic & Source**:
  - Markdown: https://community.workflowy.com/t/markdown/1660 ("Export markdown", `markdown-export.png`)
  - Add, edit and format: Video *Help - Add, Edit and Format* (`NxY8ow_K0WA`, `05:56–06:28` "Finalizing and exporting")
- **Expected Workflowy Behavior**:
  1. Bullet `•••` menu includes an **Export** item (plus page-level export from zoomed header / `Interchange` menu) that opens an Export modal scoped to that node's subtree (or the full workspace from the top menu).
  2. Modal presents 4 format radio options matching `markdown-export.png`:
     - **Formatted** (rich HTML preview + copies `text/html` + `text/plain` to clipboard for pasting into Gmail/Docs/Notion)
     - **Markdown** (serializes H1–H3 `#`/`##`/`###`, `**bold**`, `*italic*`, `***bold+italic***`, `~~strikethrough~~`, `` `code` ``, `[text](href)`, `> quote`, `- [ ]` / `- [x]` todos, `---` dividers, fenced code blocks, indented child bullets, and notes)
     - **Plain Text** (indented plain text of the selected subtree)
     - **OPML** (valid OPML XML of the selected subtree)
  3. The output box auto-selects its text so the user can press `Cmd/Ctrl+C` immediately, alongside explicit **Copy** and **Download** buttons.
  4. Workspace-level `Interchange` dialog also supports **Markdown** import (`.md` file or pasted Markdown) and export (`GET /api/export/markdown`, `POST /api/import/markdown`).
- **Current Local Behavior**:
  - `src/editor/NodeRow.tsx` (L697–831) bullet menu has NO `Export` action.
  - `src/Interchange.tsx` (L7–14, L266–284) and `backend/interchange.py` (`export_plain`, `export_opml`) ONLY support workspace-wide `OPML` and `Plain text`. No Markdown serializer, no Formatted HTML serializer, and no subtree-scoped export endpoint/modal exist.
- **Verification Checklist**:
  - **Given** a parent bullet containing H1, H2, H3, bold, italic, bold+italic, strikethrough, inline code, link, todo, quote, divider, code block, and nested children:
    - **When** the user opens its `•••` menu and clicks **Export** → selects **Markdown**:
    - **Then** the export textarea displays exact Markdown (`# Heading 1`, `## Heading 2`, `### Heading 3`, `**Bold text**`, `*Italic text*`, `***Bold + Italic text***`, `~~Strikethrough~~`, `- [ ] Todo`, `> Quote`, `---`, fenced code block) scoped ONLY to that subtree (excluding sibling top-level trees).
  - **When** the user switches to **Formatted**, **Plain Text**, or **OPML** and clicks Copy/Download:
    - **Then** each format renders accurately and copies/downloads cleanly (`Formatted` writes both `text/html` and `text/plain` clipboard flavors).
  - **Automated assertions**: Backend tests for `GET /api/export/markdown?placementId=...` and `POST /api/import/markdown` round-trip + Playwright E2E test opening bullet menu → Export → switching all 4 tabs and verifying output & download.

---

### `GAP-02-08` — Inline PDF Cover Preview & Full-Screen Scrollable PDF Viewer
- **Priority**: `P1`
- **Topic & Source**:
  - Files and images: https://community.workflowy.com/t/files-and-images/1661 ("View PDF files", `pdfs.gif`)
- **Expected Workflowy Behavior**:
  1. When a PDF (`application/pdf`, sniffed via `%PDF-` magic header) is uploaded to a bullet (drag-and-drop, `/upload`, or menu), it displays an inline **cover preview card** (first-page thumbnail + filename + `Download` / `Delete` actions), rather than only a bare filename chip.
  2. Clicking the PDF cover opens a full-screen **PDF preview modal** (`pdfs.gif`):
     - Top bar with page counter (`1 / N`), zoom controls (`-`, `100%`, `+`), **Download** button, and Close (`X`) button.
     - Scrollable multi-page document canvas (via `pdfjs-dist` or native embedded viewer with safe inline serving).
     - Clicking outside the PDF canvas, clicking `X`, or pressing `Escape` closes the preview and restores focus.
  3. Backend serves verified `%PDF-` attachments safely for inline preview when requested by the viewer (with `Content-Type: application/pdf`, `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, and strict CSP sandbox headers to prevent script execution) while keeping `?download=1` as `Content-Disposition: attachment`.
- **Current Local Behavior**:
  - `src/editor/AttachmentsView.tsx` L12–14 (`isImage`) only special-cases raster images; `application/pdf` falls through to `FileAttachmentCard` (L172–212), showing only a doc icon, filename, size, download, and trash button.
  - `backend/app.py` L81 (`SAFE_INLINE_IMAGE_TYPES`) and L1447–1461 (`get_attachment_content`) force `Content-Disposition: attachment` and `application/octet-stream` for all non-image files including PDFs.
- **Verification Checklist**:
  - **Given** a bullet in the outline:
    - **When** the user uploads a valid 2-page `.pdf` file:
    - **Then** `[data-testid="pdf-cover"]` renders a visible thumbnail preview inside `[data-testid="file-preview"]` along with a Download control.
  - **When** the user clicks `[data-testid="pdf-cover"]`:
    - **Then** `[data-testid="pdf-viewer-modal"]` opens, displays page indicator `1 / 2`, zoom controls (`-`, `100%`, `+`), and scrollable PDF pages.
  - **When** the user clicks outside the PDF, clicks `X`, or presses `Escape`:
    - **Then** the PDF modal closes cleanly.
  - **Security check**: A spoofed file with `.pdf` extension / `application/pdf` MIME type lacking `%PDF-` magic bytes is still forced to `Content-Disposition: attachment` + `application/octet-stream`.
  - **Automated assertions**: Backend magic-byte sniffing tests in `tests/backend/test_attachments_starred.py` + Playwright E2E test uploading a minimal valid multi-page PDF, verifying cover render, modal open/zoom/page count, and Escape/backdrop close.

---

### `GAP-02-09` — Rich Text Formatting, Links & `SelectionToolbar` Inside Node Notes (and Zoomed Page Header)
- **Priority**: `P1`
- **Topic & Source**:
  - Add, edit and format: https://community.workflowy.com/t/add-edit-and-format/1657 ("Notes", Tip: *"a description, a link, or a due date"*)
  - Text formatting: https://community.workflowy.com/t/text-formatting/1659
- **Expected Workflowy Behavior**:
  1. Node notes support the same inline marks as node titles: **Bold**, **Italic**, **Underline**, **Strikethrough**, **Inline code**, **Links** (both `Cmd/Ctrl+K`, smart URL paste, and auto-detected URLs), **Text color**, **Highlight**, `#tags`/`@mentions`, and **Date tags**.
  2. Selecting text inside a note pops up `SelectionToolbar`, and keyboard shortcuts (`Cmd/Ctrl+B/I/U/K`, `Cmd/Ctrl+Shift+C/X/H`) apply marks to `node.note` (persisted via `editNote` into `nodes.note_json`).
  3. Clicking an external link in a note opens/edits it; Shift+Enter / Escape navigation and IME composition continue to work identically.
  4. Zoomed page title (`EditablePageHeading` in `src/main.tsx` L430–520) also supports rich preview & `SelectionToolbar` formatting instead of raw unformatted `<h1>`/`<p>`.
- **Current Local Behavior**:
  - `src/editor/NoteEditor.tsx` L180–266 uses a plain `<textarea>` whose `renderNotePreview` (L64–154) ONLY renders `#tag`/`@mention` spans and search `<mark>` highlights — ignoring `node.note.marks` completely!
  - `src/editor/SelectionToolbar.tsx` L49 explicitly limits selection detection to `[data-testid="node-content"]`, ignoring `[data-testid="node-note"]` and `.wf-page-title`.
  - `src/main.tsx` `handleNoteInput` (L3131–3151) does not reconcile links, accept paste URLs/Markdown, or handle formatting shortcuts.
  - Meanwhile, `backend/migration.py` L29 (`note_json`) and `backend/app.py` L762–794 (`editNote`) ALREADY validate and persist full `RichText` `{ text, marks }` for notes!
- **Verification Checklist**:
  - **Given** a bullet with an open note (`Shift+Enter`):
    - **When** the user types `"Project spec https://example.com"`, selects `"Project spec"`, and presses `Meta/Control+B` (or uses `SelectionToolbar`):
    - **Then** `"Project spec"` renders bold and `https://example.com` renders as a clickable external link inside the note, persists across `page.reload()`, and reverts cleanly on `Meta/Control+Z`.
  - **When** the user presses `Enter` inside the note:
    - **Then** a newline is inserted inside the note (does not split the bullet), and `Shift+Enter` or `Escape` returns focus to `node-content`.
  - **Automated assertions**: Playwright E2E tests in `tests/e2e/m2-editor.spec.ts` verifying note bold/italic/link/color formatting, `SelectionToolbar` appearance in notes, IME safety in notes, reload persistence, and undo/redo.

---

### `GAP-02-10` — Default Image Thumbnail Size Setting (`Big` vs `Small`) & Image Options "Settings" Entry
- **Priority**: `P1`
- **Topic & Source**:
  - Files and images: https://community.workflowy.com/t/files-and-images/1661 ("Set default image size", `files-thumbnail-size.gif`; "View image options", `files-image-options.gif`)
- **Expected Workflowy Behavior**:
  1. App exposes a **Settings** modal/panel from the top menu bar (and directly linked from the image options `•••` menu → **Settings**).
  2. Under the **Images** section, users can choose **Image thumbnails size**: `Big` (e.g., `480px` default width) or `Small` (e.g., `180px`–`220px` default width), persisted in backend preferences or `localStorage`.
  3. Newly uploaded images inherit the selected default thumbnail size (unless later manually resized via the drag handle).
  4. Image options dropdown (`wf-attachment-menu`) includes all 5 Workflowy options: `Show full-screen`, `View original`, `Download`, `Delete`, `Settings`.
- **Current Local Behavior**:
  - `backend/app.py` L1392 hardcodes `default_width = 480 if mime_type.startswith("image/") else None`, and `src/editor/AttachmentsView.tsx` L26 & L66 hardcode fallback `480`.
  - `src/editor/AttachmentsView.tsx` L119–160 has only 4 menu items (`Show full-screen`, `View original`, `Download`, `Delete`) — missing `Settings`.
  - No Settings menu or `Images` preference exists in `src/main.tsx` or `backend/app.py`.
- **Verification Checklist**:
  - **Given** an uploaded image on a bullet:
    - **When** the user opens the image options menu (`[data-testid="attachment-menu-button"]`) and clicks **Settings**:
    - **Then** the Settings dialog opens focused on the **Images** section with `Image thumbnails size` selector (`Big` / `Small`).
  - **When** the user switches `Image thumbnails size` to `Small` and uploads a new PNG image:
    - **Then** the new image renders at the `Small` width (e.g., `200px`), persists after `page.reload()`, while previously manually resized images retain their explicit custom widths.
  - **Automated assertions**: Playwright E2E test toggling `Big` vs `Small`, verifying new image `displayWidth` before and after reload, and verifying the `Settings` button inside `[data-testid="attachment-menu"]`.

---

### `GAP-02-11` — In-Place External Link Edit/Open Popover (Desktop & Mobile Tap-to-Edit)
- **Priority**: `P2`
- **Topic & Source**:
  - Add, edit and format: https://community.workflowy.com/t/add-edit-and-format/1657 ("Editing an external link on mobile") + Video `NxY8ow_K0WA` (`05:43–05:55`)
- **Expected Workflowy Behavior**:
  1. When hovering an external link on desktop (or placing the caret inside a row containing a link and tapping the link on mobile/touch without long-pressing), a lightweight link popover appears showing:
     - Target URL preview
     - **Open link** (new tab)
     - **Edit** (opens inline form to change link URL and/or display text)
     - **Copy URL**
     - **Remove link** (keeps label text, removes `link` mark)
  2. When the row is NOT focused, clicking the link directly opens it in a new tab (`target="_blank"`); when the caret is already inside that row on touch/mobile, tapping the link enters edit/popover mode instead of navigating away unexpectedly.
- **Current Local Behavior**:
  - `src/editor/RichPreview.tsx` L402–411 renders `<a class="external-link" target="_blank">` with `pointer-events: auto` (`src/editor/editor.css` L79–84). There is no hover/tap link popover; the only way to edit or unlink an existing external link is to manually select its exact character span and open `SelectionToolbar` → Link (`Cmd/Ctrl+K`).
- **Verification Checklist**:
  - **Given** a bullet `"Read [Spec](https://example.com/spec)"`:
    - **When** the user focuses the bullet and clicks/taps (or hovers) the external link `"Spec"`:
    - **Then** a link popover (`[data-testid="link-popover"]`) exposes Open, Edit, Copy URL, and Unlink actions; editing URL/label updates the mark, persists across reload, and is undoable with `Meta/Control+Z`.
  - **Automated assertions**: Playwright E2E test (desktop + touch viewport) verifying edit URL, edit label, unlink, and undo.

---

### `GAP-02-12` — Tag Color Hover Trigger Alignment (Left of Tag) & Hover Trigger Inside Notes
- **Priority**: `P2`
- **Topic & Source**:
  - Colors: https://community.workflowy.com/t/colors/1658 ("Color a tag", `colors-tag-color.gif`)
- **Expected Workflowy Behavior**:
  1. Hovering a `#tag` or `@mention` shows the color dropdown down-arrow immediately to the **left** of the tag (matching Doc 1658 step 2: *"Click on the down arrow that appears to the left of the tag"*), without shifting text layout.
  2. Tags inside **Node Notes** also display the same hover down-arrow trigger (in addition to right-click context menu) so coloring tags works identically in titles and notes.
- **Current Local Behavior**:
  - `src/features.css` L960–970 positions `.tag-color-trigger` at `bottom: calc(100% - 2px); right: 0; left: auto;` (floating above the top-right corner rather than inline-left).
  - `src/editor/NoteEditor.tsx` L113–147 omits the `.tag-color-trigger` child element completely, only wiring `onContextMenu`.
- **Verification Checklist**:
  - **Given** a bullet with `#urgent` in its title and `#followup` in its note:
    - **When** the user hovers `#urgent` in the title:
    - **Then** `[data-testid="tag-color-trigger"]` appears adjacent to the left edge of `#urgent` without shifting sibling text coordinates (`<= 1.0px`).
  - **When** the user hovers `#followup` in the note preview:
    - **Then** `[data-testid="tag-color-trigger"]` appears, opens `[data-testid="tag-color-menu"]`, and selecting `blue` colors all `#followup` occurrences across titles and notes.
  - **Automated assertions**: Playwright E2E test verifying hover trigger geometry on title tag and hover-click coloring on note tag.

---

### `GAP-02-13` — Bulk Download All Files & Images (ZIP Archive Export)
- **Priority**: `P2`
- **Topic & Source**:
  - Files and images: https://community.workflowy.com/t/files-and-images/1661 ("Download all files and images", `files-export-02..04.png`)
- **Expected Workflowy Behavior**:
  1. Settings / Interchange **Backup** section provides a **"Download all files"** (`Download Files`) action.
  2. Clicking it downloads a single `.zip` archive (`OneList-files-YYYY-MM-DD.zip`) containing every uploaded attachment in the workspace (deduplicating colliding filenames safely, e.g., `<shortId>_<filename>` or foldered by node, and skipping/reporting missing blobs cleanly). *(For local-first OneList, direct streaming ZIP download replaces Workflowy's cloud email notification flow.)*
- **Current Local Behavior**:
  - `backend/app.py` only serves single attachments via `GET /api/attachments/{attachment_id}/content` (L1427–1463); no bulk ZIP endpoint exists.
  - `src/Interchange.tsx` only exports OPML and Plain Text.
- **Verification Checklist**:
  - **Given** a workspace with 2 uploaded attachments (`photo.png` and `spec.pdf`):
    - **When** the user clicks `[data-testid="export-files-zip"]` (or calls `GET /api/attachments/export.zip`):
    - **Then** the response returns `200 OK` with `Content-Type: application/zip`, `Content-Disposition: attachment; ...`, and extracting the ZIP yields both `photo.png` and `spec.pdf` byte-identical to the originals.
  - **When** the workspace has 0 attachments:
    - **Then** the UI clearly indicates there are no files to download (or returns a valid empty ZIP with informative status).
  - **Automated assertions**: Backend test in `tests/backend/test_attachments_starred.py` using Python `zipfile.ZipFile` to verify archive integrity and path-traversal safety + Playwright E2E download check.

---

### `GAP-02-14` — Attachment Undo/Redo Integration, Drop-Between-Bullets Placement & Upload Progress/Limits UX
- **Priority**: `P2`
- **Topic & Source**:
  - Files and images: https://community.workflowy.com/t/files-and-images/1661 ("Add a file or image", "Upload limits", "Delete a file", `files-drag-and-drop.gif`)
- **Expected Workflowy Behavior**:
  1. **Undo / Redo**: Uploading, resizing, or deleting an attachment participates in the command/history stack so `Cmd/Ctrl+Z` undoes an accidental image delete or resize (and `Cmd/Ctrl+Shift+Z` redoes it, preserving the blob until history prunes).
  2. **Drop placement**: Dragging a file over the outline allows dropping either onto a specific bullet OR onto an insertion gap between bullets (creating a new bullet for the file, matching `files-drag-and-drop.gif`), with a clear visual drop indicator.
  3. **Upload progress & limits**: Displays an inline upload progress/spinner state per file, validates file size client-side with a clear toast/alert before transferring huge payloads, and documents/configures a sensible local max file size (currently hardcoded to 25 MB in `backend/app.py` L77 vs Workflowy's 5 GB Pro / 100 MB Free).
- **Current Local Behavior**:
  - `src/main.tsx` (`uploadFilesToNode` L1840–1850, `handleResizeAttachment` L1852–1866, `handleDeleteAttachment` L1868–1882) and `backend/app.py` (L1347–1505) mutate `attachments` directly outside `execute_command` / `operations`, so none of these actions are undoable (`backend/app.py` L1495 immediately unlinks the file on `DELETE`).
  - `src/editor/NodeRow.tsx` (L396–416) only highlights the hovered row (`.wf-file-drop-target`) and attaches to that existing node; dropping on empty outline space or between bullets does nothing.
  - No upload progress indicator is shown during `uploadAttachment`.
- **Verification Checklist**:
  - **Given** an image uploaded to a bullet and resized from `480px` to `300px`:
    - **When** the user presses `Meta/Control+Z`:
    - **Then** the image width reverts to `480px`.
  - **When** the user deletes the image and presses `Meta/Control+Z`:
    - **Then** the image attachment and its file blob are restored and render visibly after `page.reload()`.
  - **When** the user drags a file onto the gap between Bullet A and Bullet B and drops it:
    - **Then** a new bullet is created between A and B containing the uploaded file.
  - **When** the user uploads a file exceeding the configured size limit:
    - **Then** an accessible `role="alert"` message reports the exact limit without hanging or partial DB writes.
  - **Automated assertions**: Backend history tests for attachment upload/resize/delete undo+redo & orphan cleanup on history prune + Playwright E2E test for delete-then-undo and drop-between-bullets.
