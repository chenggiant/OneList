# M1 DOM and browser-test contract

- The canvas is `main[data-testid="outliner-root"]` with `data-root-placement-id`.
- Breadcrumbs use `nav[data-testid="breadcrumbs"]` and links with `data-testid="breadcrumb-item"` and `data-placement-id`.
- Every visible row exposes `data-testid="node-row"`, `data-placement-id`, `data-node-id`, `data-depth`, and `data-collapsed`. Tests address placements, not content node IDs.
- Row controls expose `node-toggle` and `node-bullet`. Plain text is edited only in `div[data-testid="node-content"][contenteditable="true"][role="textbox"]`; keep decoration and rich previews outside this element.
- Route every post-command focus and selection restoration through the Focus/Selection Manager. Do not rely on a React render to preserve the caret.
- Ignore structural key commands while `event.isComposing` is true or `keyCode === 229`. Plain text editors are uncontrolled between external tree updates so React does not replace active IME composition.
- `tests/e2e/helpers/`, `tests/e2e/fixtures/`, and assertions in M1 acceptance specs are fixed contracts. Fix application code rather than weakening or deleting those checks. Keep implementation and acceptance-test changes separately reviewable.
- Run Playwright with one worker and zero retries against the isolated `APP_ENV=test` backend. Never point Reset/Seed at a personal database.
