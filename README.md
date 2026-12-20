# LoomTree

Local-first, single-user outliner. M1 supplies the outline canvas, collapse and Zoom controls, structural keyboard commands, precise focus restoration and IME protection.

## M1 acceptance gate

```sh
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -e '.[test]'
npm ci
npm run check
npm test
npm run test:backend
npm run test:e2e
```

The E2E command creates a temporary SQLite database, starts FastAPI and Vite, and runs Playwright serially without retries. It covers exact caret offsets, structural editing, persistence after reload, collapse and Zoom, synthetic composition, legacy keyCode 229 and Chromium CDP IME input. `CHROMIUM_PATH` selects another Chrome or Chromium binary. Reset endpoints are mounted only with `APP_ENV=test`.

The DOM contract is in `AGENTS.md`. Plain M1 text uses uncontrolled `contenteditable`. The editor owns its text DOM and the central caret manager restores focus after commands. The rich-text overlay is deferred to M2. Current single-parent node IDs are exposed in placement attributes; full node/placement separation for mirrors remains part of the M4 migration.

The legacy `tests/ui.cjs` suite targets the pre-M1 textarea overlay and an old generated HTML file. It is retained for reference but has no npm entry point and is not a valid M1 acceptance gate. Use `tests/e2e` for maintained browser coverage.
