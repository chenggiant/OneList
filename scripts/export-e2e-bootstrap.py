"""Export the local LoomTree SQLite workspace (read-only) as E2E bootstrap OPML."""

from __future__ import annotations

import os
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend import app, interchange  # noqa: E402

SOURCE_DB = Path(os.environ.get("LOOMTREE_DB", ROOT / "data" / "loomtree.sqlite3"))
OUTPUT_OPML = ROOT / "tests" / "e2e" / "bootstrap" / "workspace.opml"


def main() -> None:
    if not SOURCE_DB.exists():
        raise SystemExit(f"Source database not found: {SOURCE_DB}")
    db = sqlite3.connect(f"file:{SOURCE_DB.resolve()}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    try:
        data = app.snapshot(db)
        links = [
            dict(row)
            for row in db.execute(
                "SELECT source_node_id, target_node_id, start_offset, end_offset, display_text "
                "FROM backlinks ORDER BY source_node_id, target_node_id, start_offset"
            ).fetchall()
        ]
    finally:
        db.close()

    opml = interchange.export_opml(data, links)
    OUTPUT_OPML.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_OPML.write_text(opml + "\n", encoding="utf-8")
    print(f"Exported {len(data['nodes'])} nodes and {len(data['placements'])} placements to {OUTPUT_OPML.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
