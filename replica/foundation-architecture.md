# LoomTree foundation architecture

## Goal

LoomTree uses Workflowy-style live mirrors while keeping placement-local collapse, zoom, breadcrumbs, focus, and selection state.

## Data shape

`NodeId` and `PlacementId` are separate branded identifiers in TypeScript. The backend validates both identifiers at API boundaries.

A node owns content and logical children. A logical child edge connects one node to another node and owns the sibling rank.

```text
Node
  id
  text document
  note document
  completed_at
  layout_mode

ChildEdge
  id
  parent_node_id
  child_node_id
  rank

Placement
  id
  parent_placement_id
  node_id
  child_edge_id, nullable for a root or mirror edge
  rank
  is_collapsed
```

A placement is a visible occurrence of a node. A node can have multiple placements. Every occurrence of a node materializes the same logical child edges as child placements. The child placement IDs differ by occurrence, so collapse and focus remain local to the visible path. Editing, adding, removing, or moving a logical child edge updates every occurrence of its parent node in one transaction.

The workspace has one protected root placement. It has `parent_placement_id = NULL`, `node_id = NULL`, and a fixed reserved ID. Top-level placements use the root placement as their parent. No other placement may have a null parent.

A mirror creates a placement that references an existing node. The new placement materializes that node's current child edges. Future child changes propagate to all occurrences of the parent node.

A linked mirror can be detached. Detach deep-copies the mirrored node and its logical child subtree, then replaces the placement with the new node. Deleting a linked mirror deletes that occurrence and its materialized descendants. Deleting the original through the mirror panel can delete every placement for the node and its logical subtree. The implementation exposes these as separate commands.

## Rich text

Rich text uses a typed document with UTF-16 ranges because browser selection offsets use UTF-16 units.

```ts
type RichText = {
  text: string
  marks: Mark[]
}

type Mark =
  | { kind: 'bold' | 'italic' | 'underline'; start: number; end: number }
  | { kind: 'link'; start: number; end: number; href: string }
  | { kind: 'tag' | 'mention'; start: number; end: number; value: string }
  | { kind: 'reference'; start: number; end: number; target: NodeId }
```

The frontend converts between UTF-16 offsets and JavaScript strings at the contenteditable boundary. Python uses explicit UTF-16 conversion helpers whenever it applies a cursor or mark range. The database stores canonical JSON for the document.

Decoration and previews stay outside `div[data-testid="node-content"]`. The editor remains uncontrolled while IME composition is active.

## Commands and history

All mutations use one command boundary. The backend is authoritative.

```ts
type Command =
  | { op: 'createNode'; parentPlacementId: PlacementId; rank: string; text: RichText }
  | { op: 'editNodeText'; nodeId: NodeId; text: RichText; cursor: Cursor }
  | { op: 'editNodeNote'; nodeId: NodeId; note: RichText; cursor: Cursor }
  | { op: 'toggleCompleted'; nodeId: NodeId }
  | { op: 'setCollapsed'; placementId: PlacementId; value: boolean }
  | { op: 'moveEdge'; edgeId: string; parentNodeId: NodeId; rank: string }
  | { op: 'createMirror'; nodeId: NodeId; parentPlacementId: PlacementId; rank: string }
  | { op: 'detachMirror'; placementId: PlacementId }
  | { op: 'deletePlacement'; placementId: PlacementId; mode: 'location' | 'allMirrors' }
```

A command result contains changed nodes, changed edges, changed placements, deleted placement IDs, and the next cursor. The Focus and Selection Manager applies the cursor after the data commit.

Each atomic command writes one operation row with forward operations, inverse operations, before and after cursors, and a sequence number. Undo applies inverse operations in reverse order. Redo applies forward operations. A new command truncates the redo tail. Text input batches after 700 milliseconds of idle time or at a command boundary.

## API

```text
GET  /api/workspace
POST /api/commands
POST /api/history/undo
POST /api/history/redo
GET  /api/search?q=
POST /api/import/opml
POST /api/import/plain
GET  /api/export/opml
GET  /api/export/plain
```

The snapshot response includes the root placement, nodes, edges, placements, and a schema version. Test reset and seed remain available only under `APP_ENV=test`.

## Migration

1. Create a versioned schema table.
2. Create a protected root node and root placement.
3. Convert each legacy node into a node row.
4. Convert each legacy `children` entry into a child edge.
5. Materialize one placement for every legacy child occurrence.
6. Move legacy `collapsed` values to those placements.
7. Preserve node IDs and assign fresh placement IDs.
8. Verify that every reachable legacy node has one edge path and one placement.
9. Remove whole-outline writes and the IndexedDB fallback after callers use `/api/commands`.

The migration is idempotent. A failed migration rolls back the complete database transaction.

## Verification gates

- Two placements can reference one node and share text changes.
- A child added under a mirrored node appears under every occurrence.
- Collapse state differs between occurrences.
- Detach produces independent content and later edits do not propagate.
- Delete location removes one occurrence. Delete all mirrors removes every occurrence.
- A cycle attempt returns HTTP 400 and leaves the database unchanged.
- M1 DOM selectors, placement IDs, caret offsets, reload persistence, and IME guards remain green.
