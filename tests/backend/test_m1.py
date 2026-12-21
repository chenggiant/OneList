import os
from pathlib import Path

os.environ["APP_ENV"] = "test"
os.environ["LOOMTREE_DB"] = str(Path(__file__).with_name("m1-test.sqlite3"))

from fastapi.testclient import TestClient
from backend.app import app


def test_seeded_tree_round_trip_and_isolated_reset():
    with TestClient(app) as client:
        assert client.post("/api/test/reset").is_success
        response = client.post("/api/test/seed", json={"nodes": [{
            "key": "parent", "text": "Parent", "children": [
                {"key": "child", "text": "Child"}
            ]
        }]})
        assert response.is_success
        ids = response.json()["placementIds"]
        saved = client.get("/api/outline").json()
        assert saved["nodes"][ids["parent"]]["children"] == [ids["child"]]
        assert client.post("/api/test/reset").is_success
        assert client.get("/api/outline").json()["nodes"]["home"]["children"] == []


def test_empty_tree_remains_valid_and_test_database_has_wal():
    import sqlite3
    with TestClient(app) as client:
        assert client.post("/api/test/reset").is_success
        assert sqlite3.connect(os.environ["LOOMTREE_DB"]).execute("PRAGMA journal_mode").fetchone()[0] == "wal"


def test_v2_workspace_separates_nodes_and_placements_and_commands_are_stable():
    with TestClient(app) as client:
        assert client.post("/api/test/reset").is_success
        response = client.post("/api/test/seed", json={"nodes": [{"key": "parent", "text": "Parent"}]})
        ids = response.json()
        workspace = client.get("/api/workspace").json()
        assert workspace["version"] == 2
        assert workspace["rootPlacementId"] == "home"
        assert ids["placementIds"]["parent"] != ids["nodeIds"]["parent"]
        placement = next(p for p in workspace["placements"] if p["id"] == ids["placementIds"]["parent"])
        assert placement["nodeId"] == ids["nodeIds"]["parent"]
        assert client.get("/api/workspace").json() == workspace


def test_v2_command_rejects_invalid_move_and_preserves_database():
    with TestClient(app) as client:
        assert client.post("/api/test/reset").is_success
        response = client.post("/api/test/seed", json={"nodes": [{"key": "parent", "text": "Parent", "children": [{"key": "child", "text": "Child"}]}]})
        ids = response.json()["placementIds"]
        before = client.get("/api/workspace").json()
        rejected = client.post("/api/commands", json={
            "op": "movePlacement", "placementId": ids["parent"],
            "parentPlacementId": ids["parent"], "rank": "z",
        })
        assert rejected.status_code == 400
        assert client.get("/api/workspace").json() == before


def test_history_roundtrip_restores_data_cursor_and_redo():
    with TestClient(app) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [{"key": "a", "text": "abc"}]}).json()
        placement_id = ids["placementIds"]["a"]
        node_id = ids["nodeIds"]["a"]
        before = client.get("/api/workspace").json()
        edited = client.post("/api/commands", json={
            "op": "editText", "nodeId": node_id,
            "text": {"text": "abcdef", "marks": []},
            "placementId": placement_id,
            "cursor": {"placementId": placement_id, "start": 6, "end": 6},
        })
        assert edited.is_success
        undone = client.post("/api/history/undo").json()
        assert undone["snapshot"]["nodes"] == before["nodes"]
        assert undone["cursor"]["placementId"] == placement_id
        redone = client.post("/api/history/redo").json()
        assert next(n for n in redone["snapshot"]["nodes"] if n["id"] == node_id)["text"]["text"] == "abcdef"
        assert redone["cursor"] == {"placementId": placement_id, "start": 6, "end": 6}


def test_note_and_completion_commands_are_history_backed():
    with TestClient(app) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [{"key": "task", "text": "Task"}]}).json()
        placement_id = ids["placementIds"]["task"]
        node_id = ids["nodeIds"]["task"]
        assert client.post("/api/commands", json={
            "op": "editNote", "nodeId": node_id,
            "note": {"text": "Line 1\nLine 2", "marks": []},
            "placementId": placement_id,
        }).is_success
        assert client.post("/api/commands", json={"op": "toggleCompleted", "nodeId": node_id}).is_success
        node = next(n for n in client.get("/api/workspace").json()["nodes"] if n["id"] == node_id)
        assert node["note"]["text"] == "Line 1\nLine 2"
        assert node["completedAt"] is not None
        client.post("/api/history/undo")
        node = next(n for n in client.get("/api/workspace").json()["nodes"] if n["id"] == node_id)
        assert node["completedAt"] is None
        assert node["note"]["text"] == "Line 1\nLine 2"
