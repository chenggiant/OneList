import runpy

from fastapi.testclient import TestClient


def test_bootstrap_seeds_fresh_database_from_repo_fixtures(monkeypatch, tmp_path):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("LOOMTREE_DB", str(tmp_path / "fresh.sqlite3"))
    monkeypatch.setenv("LOOMTREE_BOOTSTRAP", "1")
    app = runpy.run_path("backend/app.py")["app"]
    with TestClient(app) as client:
        ws = client.get("/api/workspace").json()
        assert len(ws["nodes"]) >= 200
        top_texts = [
            next(n["text"]["text"] for n in ws["nodes"] if n["id"] == p["nodeId"])
            for p in ws["placements"]
            if p["parentPlacementId"] == ws["rootPlacementId"]
        ]
        assert "[SANDBOX] Workflowy Spec Probe" in top_texts
        assert "📘 The Basic Guide to Workflowy" in top_texts
        assert "My Own Test Cases" in top_texts

        tag_colors = client.get("/api/tag-colors").json()
        assert tag_colors.get("#work") == "blue"
        assert tag_colors.get("#p2") == "orange"

        starred = client.get("/api/starred").json()
        assert any(item["kind"] == "search" and item["query"] == "#today" for item in starred)
