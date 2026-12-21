# LoomTree

Local-first, single-user outliner with Workflowy-style hierarchy, notes, completion, inline marks, search, mirrors, backlinks, Board, and OPML/plain-text interchange. The frontend uses React and TypeScript. The backend uses FastAPI and SQLite.

## Acceptance gates

```sh
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -e '.[test]'
npm ci
npm run check
npm test
npm run test:backend
npm run test:e2e
```

The E2E command creates a temporary SQLite database, starts FastAPI and Vite, and runs Playwright serially without retries. The suite covers the M1 DOM/caret contract, notes, completion, inline marks, search projection, mirrors, Board, and interchange. Reset and seed endpoints are mounted only with `APP_ENV=test`.

The API uses `/api/workspace` for the versioned snapshot and `/api/commands` for transactional mutations. History is persisted through `/api/history/undo` and `/api/history/redo`.
