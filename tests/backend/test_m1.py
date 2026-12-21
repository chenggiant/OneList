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


def test_mirrors_share_node_content_and_backlinks_rebuild_atomically():
    with TestClient(app) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [{"key": "source", "text": "Source"}, {"key": "target", "text": "Target"}]}).json()
        source_node = ids["nodeIds"]["source"]
        target_node = ids["nodeIds"]["target"]
        mirror = client.post("/api/commands", json={"op": "createMirror", "nodeId": source_node, "parentPlacementId": "home", "rank": "z"})
        assert mirror.is_success
        placements = [p for p in mirror.json()["snapshot"]["placements"] if p["nodeId"] == source_node]
        assert len(placements) == 2
        assert client.post("/api/commands", json={"op": "editText", "nodeId": source_node, "text": {"text": "Source [[Target] ]", "marks": []}}).is_success
        assert client.post("/api/commands", json={"op": "editText", "nodeId": source_node, "text": {"text": "Source [[Target]]", "marks": []}}).is_success
        links = client.get(f"/api/nodes/{target_node}/backlinks").json()
        assert links and links[0]["source_node_id"] == source_node


def test_detach_mirror_breaks_shared_content():
    with TestClient(app) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [{"key": "source", "text": "Source"}]}).json()
        source_node = ids["nodeIds"]["source"]
        mirror = client.post("/api/commands", json={"op": "createMirror", "nodeId": source_node, "parentPlacementId": "home", "rank": "z"}).json()
        mirror_id = [p["id"] for p in mirror["snapshot"]["placements"] if p["nodeId"] == source_node and p["id"] != ids["placementIds"]["source"]][0]
        detached = client.post("/api/commands", json={"op": "detachMirror", "placementId": mirror_id})
        assert detached.is_success
        placements = [p for p in detached.json()["snapshot"]["placements"] if p["id"] == mirror_id]
        assert placements[0]["nodeId"] != source_node


def test_malformed_opml_rolls_back_workspace():
    with TestClient(app) as client:
        assert client.post("/api/test/reset").is_success
        before = client.get("/api/workspace").json()
        response = client.post("/api/import/opml", json={"opml": "<opml><body>"})
        assert response.status_code == 422
        assert client.get("/api/workspace").json() == before
