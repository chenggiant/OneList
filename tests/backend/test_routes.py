import runpy
import sqlite3

from fastapi.testclient import TestClient


def open_client(monkeypatch, tmp_path, environment):
    monkeypatch.setenv("APP_ENV", environment)
    monkeypatch.setenv("LOOMTREE_DB", str(tmp_path / "routes.sqlite3"))
    return TestClient(runpy.run_path("backend/app.py")["app"])


def test_production_routes_exclude_outline_and_test_controls(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path, "production") as client:
        assert client.get("/api/workspace").status_code == 200
        assert client.get("/api/outline").status_code == 404
        assert client.put("/api/outline", json={}).status_code == 404
        assert client.post("/api/test/reset").status_code == 404
        assert client.post("/api/test/seed", json={"nodes": []}).status_code == 404


def test_reset_clears_both_sides_of_history_and_backlinks(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path, "test") as client:
        empty = client.get("/api/workspace").json()
        ids = client.post("/api/test/seed", json={"nodes": [
            {"key": "a", "text": "Source"}, {"key": "b", "text": "Target"},
        ]}).json()["nodeIds"]
        links = f"/api/nodes/{ids['b']}/backlinks"
        for text in ("[[Target]]", "Removed"):
            response = client.post("/api/commands", json={
                "op": "editText", "nodeId": ids["a"], "text": {"text": text, "marks": []},
            })
            assert response.status_code == 200
        assert client.get(links).json() == []
        assert client.post("/api/history/undo").status_code == 200
        restored = client.get(links).json()
        assert [link["source_node_id"] for link in restored] == [ids["a"]]
        assert client.post("/api/history/undo").is_success
        assert client.get(links).json() == []
        assert client.post("/api/history/redo").is_success
        assert client.get(links).json() == restored

        assert client.post("/api/test/reset").status_code == 200
        assert client.get(links).json() == []
        assert client.get("/api/workspace").json() == empty
        for action in ("undo", "redo"):
            assert client.post(f"/api/history/{action}").json()["snapshot"] == empty


def test_repeated_undo_after_branch_skips_discarded_edit(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path, "test") as client:
        ids = client.post("/api/test/seed", json={
            "nodes": [{"key": "a", "text": "Original"}],
        }).json()["nodeIds"]

        def edit(text):
            response = client.post("/api/commands", json={
                "op": "editText", "nodeId": ids["a"], "text": {"text": text, "marks": []},
            })
            assert response.is_success

        def history(action):
            result = client.post(f"/api/history/{action}").json()
            return result["snapshot"]["nodes"][0]["text"]["text"]

        edit("First")
        edit("Discarded")
        assert history("undo") == "First"
        edit("Branch")
        assert history("undo") == "First"
        assert history("undo") == "Original"
        assert history("redo") == "First"
        assert history("redo") == "Branch"


def test_history_preserves_resolved_link_when_another_node_takes_the_title(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path, "test") as client:
        ids = client.post("/api/test/seed", json={"nodes": [
            {"key": "source", "text": "Source"}, {"key": "original", "text": "Target"},
            {"key": "other", "text": "Other"},
        ]}).json()["nodeIds"]
        original = f"/api/nodes/{ids['original']}/backlinks"
        other = f"/api/nodes/{ids['other']}/backlinks"

        def edit(key, text):
            result = client.post("/api/commands", json={
                "op": "editText", "nodeId": ids[key], "text": {"text": text, "marks": []},
            }).json()
            assert "backlinks" not in result["snapshot"]

        edit("source", "See [[Target]]")
        links = client.get(original).json()
        assert [link["source_node_id"] for link in links] == [ids["source"]]
        edit("original", "Renamed")
        edit("other", "Target")
        assert client.post("/api/commands", json={
            "op": "toggleCompleted", "nodeId": ids["other"],
        }).is_success
        for action in ("undo", "redo"):
            restored = client.post(f"/api/history/{action}").json()["snapshot"]
            assert restored == client.get("/api/workspace").json()
            assert restored["version"] == 2
            assert "backlinks" not in restored
            assert client.get(original).json() == links
            assert client.get(other).json() == []


def test_old_history_without_backlinks_rebuilds_links(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path, "test") as client:
        ids = client.post("/api/test/seed", json={"nodes": [
            {"key": "a", "text": "Source"}, {"key": "b", "text": "Target"},
        ]}).json()["nodeIds"]
        assert client.post("/api/commands", json={
            "op": "editText", "nodeId": ids["a"], "text": {"text": "[[Target]]", "marks": []},
        }).is_success
        with sqlite3.connect(tmp_path / "routes.sqlite3") as db:
            db.execute("UPDATE operations SET forward_ops_json = json_remove(forward_ops_json, '$.backlinks')")
        assert client.post("/api/history/undo").is_success
        assert client.post("/api/history/redo").is_success
        links = client.get(f"/api/nodes/{ids['b']}/backlinks").json()
        assert [link["source_node_id"] for link in links] == [ids["a"]]
