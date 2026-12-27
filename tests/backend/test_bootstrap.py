import runpy

from fastapi.testclient import TestClient

from backend.graph import LAYOUT_MODES
from backend.migration import connect_database, validate_graph


def test_bootstrap_seeds_compact_feature_complete_workspace(monkeypatch, tmp_path):
    db_path = tmp_path / "fresh.sqlite3"
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("LOOMTREE_DB", str(db_path))
    monkeypatch.setenv("LOOMTREE_BOOTSTRAP", "1")
    app = runpy.run_path("backend/app.py")["app"]
    with TestClient(app) as client:
        ws = client.get("/api/workspace").json()
        nodes = ws["nodes"]
        placements = ws["placements"]

        # Compact starter outline
        assert 25 <= len(nodes) <= 60

        top_texts = [
            next(n["text"]["text"] for n in nodes if n["id"] == p["nodeId"])
            for p in placements
            if p["parentPlacementId"] == ws["rootPlacementId"]
        ]
        assert top_texts == [
            "Welcome to OneList",
            "Node Types",
            "Formatting, Colors, Dates & Links",
            "Mirrors & Templates",
            "Project Board",
        ]

        # Covers all 11 supported layout modes
        assert {n["layoutMode"] for n in nodes} == LAYOUT_MODES

        # Covers all inline mark kinds, timed and ranged dates, deep links, and rich note marks
        text_marks = [m for n in nodes for m in n["text"]["marks"]]
        note_marks = [m for n in nodes for m in n["note"]["marks"]]
        expected_kinds = {
            "bold",
            "italic",
            "underline",
            "strike",
            "code",
            "color",
            "highlight",
            "link",
            "reference",
            "date",
        }
        assert expected_kinds <= {m["kind"] for m in text_marks}
        assert {"bold", "link", "date"} <= {m["kind"] for m in note_marks}
        assert any(m["kind"] == "link" and str(m.get("href", "")).startswith("onelist://node/") for m in text_marks)
        assert any(m["kind"] == "date" and m.get("time") == "14:30" for m in text_marks)
        assert any(m["kind"] == "date" and m.get("endDate") == "2027-01-04" for m in text_marks)

        # Covers mirrors, backlinks, templates, persisted column widths, and completion
        assert any(p["kind"] == "mirror" for p in placements)
        assert any("#template" in n["text"]["text"] for n in nodes)
        assert any(n["columnWidth"] is not None for n in nodes)
        assert any(n["completedAt"] is not None for n in nodes)

        board_node = next(n for n in nodes if n["text"]["text"] == "Project Board")
        backlinks = client.get(f"/api/nodes/{board_node['id']}/backlinks").json()
        assert len(backlinks) >= 1

        # Loads meta.json: tag colors, starred page and searches, and JumpTo shortcuts
        tag_colors = client.get("/api/tag-colors").json()
        assert tag_colors["#work"] == "blue"
        assert tag_colors["#p1"] == "red"
        assert tag_colors["#p2"] == "orange"

        starred = client.get("/api/starred").json()
        assert any(item["kind"] == "page" and item["label"] == "Project Board" for item in starred)
        assert any(item["kind"] == "search" and item["query"] == "is:todo -is:complete" for item in starred)
        assert any(item["kind"] == "search" and item["query"] == "#today" for item in starred)

        shortcuts = client.get("/api/shortcuts").json()
        assert {s["code"] for s in shortcuts} == {"board", "todos"}

    db = connect_database(db_path, run_migrations=False)
    try:
        validate_graph(db)
    finally:
        db.close()
