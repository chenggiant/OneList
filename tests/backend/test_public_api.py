"""Tests for the local public REST API (/api/v1/*) and optional Bearer auth (GAP-01-16)."""

from __future__ import annotations

import runpy
from pathlib import Path

from fastapi.testclient import TestClient


def open_client(monkeypatch, tmp_path: Path, *, api_key: str | None = None, environment: str = "test"):
    monkeypatch.setenv("APP_ENV", environment)
    monkeypatch.setenv("LOOMTREE_DB", str(tmp_path / "public_api.sqlite3"))
    if api_key is None:
        monkeypatch.delenv("ONELIST_API_KEY", raising=False)
    else:
        monkeypatch.setenv("ONELIST_API_KEY", api_key)
    return TestClient(runpy.run_path("backend/app.py")["app"])


def test_public_api_crud_search_and_undo(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success

        # Empty root initially
        root_list = client.get("/api/v1/nodes")
        assert root_list.status_code == 200
        assert root_list.json() == {"parentId": "home", "nodes": []}

        # Create root nodes (bottom and top positioning)
        created_a = client.post(
            "/api/v1/nodes",
            json={
                "text": "Project Alpha #work",
                "note": "Initial spec",
                "layoutMode": "todo",
                "completed": False,
            },
        )
        assert created_a.status_code == 201
        node_a = created_a.json()
        assert node_a["parentPlacementId"] == "home"
        assert node_a["text"] == "Project Alpha #work"
        assert node_a["note"] == "Initial spec"
        assert node_a["layoutMode"] == "todo"
        assert node_a["completed"] is False

        created_b = client.post(
            "/api/v1/nodes",
            json={"text": "Inbox First", "position": "top", "completed": True},
        )
        assert created_b.status_code == 201
        node_b = created_b.json()
        assert node_b["completed"] is True

        # List root children in rank order: Inbox First then Project Alpha
        listed = client.get("/api/v1/nodes").json()
        assert [n["placementId"] for n in listed["nodes"]] == [
            node_b["placementId"],
            node_a["placementId"],
        ]

        # Create child under Project Alpha
        created_child = client.post(
            "/api/v1/nodes",
            json={"parentId": node_a["placementId"], "text": "Milestone 1 #work"},
        )
        assert created_child.status_code == 201
        child = created_child.json()
        assert child["parentPlacementId"] == node_a["placementId"]

        # GET single node includes its children
        fetched = client.get(f"/api/v1/nodes/{node_a['placementId']}")
        assert fetched.status_code == 200
        fetched_body = fetched.json()
        assert fetched_body["childCount"] == 1
        assert [c["placementId"] for c in fetched_body["children"]] == [child["placementId"]]

        # List by parentId
        child_list = client.get(f"/api/v1/nodes?parentId={node_a['placementId']}").json()
        assert len(child_list["nodes"]) == 1
        assert child_list["nodes"][0]["text"] == "Milestone 1 #work"

        # PATCH node text, note, completed, layoutMode
        patched = client.patch(
            f"/api/v1/nodes/{node_a['placementId']}",
            json={
                "text": "Project Alpha v2 #work",
                "note": "Updated spec",
                "completed": True,
                "layoutMode": "h1",
            },
        )
        assert patched.status_code == 200
        patched_body = patched.json()
        assert patched_body["text"] == "Project Alpha v2 #work"
        assert patched_body["note"] == "Updated spec"
        assert patched_body["completed"] is True
        assert patched_body["layoutMode"] == "h1"

        # Search via /api/v1/search (both node_a [completed] and child match #work;
        # hiding completed hides completed parents and their subtrees, so also add an active sibling)
        active_sibling = client.post(
            "/api/v1/nodes",
            json={"text": "Active task #work"},
        )
        assert active_sibling.status_code == 201
        active_pid = active_sibling.json()["placementId"]

        search_all = client.get("/api/v1/search?q=%23work")
        assert search_all.status_code == 200
        assert search_all.json()["total"] == 3

        search_incomplete = client.get("/api/v1/search?q=%23work&showCompleted=false")
        assert search_incomplete.status_code == 200
        assert search_incomplete.json()["total"] == 1
        assert search_incomplete.json()["results"][0]["placementId"] == active_pid

        # DELETE child and verify undo restores it
        deleted = client.delete(f"/api/v1/nodes/{child['placementId']}")
        assert deleted.status_code == 200
        assert deleted.json() == {"ok": True, "placementId": child["placementId"]}
        assert client.get(f"/api/v1/nodes/{child['placementId']}").status_code == 404

        assert client.post("/api/history/undo").is_success
        restored = client.get(f"/api/v1/nodes/{child['placementId']}")
        assert restored.status_code == 200
        assert restored.json()["text"] == "Milestone 1 #work"


def test_public_api_errors_and_no_test_routes(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success

        # 404 on unknown placement
        assert client.get("/api/v1/nodes?parentId=missing").status_code == 404
        assert client.get("/api/v1/nodes/missing").status_code == 404
        assert client.patch("/api/v1/nodes/missing", json={"text": "x"}).status_code == 404
        assert client.delete("/api/v1/nodes/missing").status_code == 404
        assert client.post("/api/v1/nodes", json={"parentId": "missing", "text": "x"}).status_code == 404

        # 400 on invalid inputs / root mutation
        assert client.patch("/api/v1/nodes/home", json={"text": "x"}).status_code == 400
        assert client.delete("/api/v1/nodes/home").status_code == 400
        assert client.post("/api/v1/nodes", json={"text": 123}).status_code == 400
        assert client.post("/api/v1/nodes", json={"text": "ok", "layoutMode": "bogus"}).status_code == 400

        # /api/test/* is never exposed under /api/v1
        assert client.post("/api/v1/test/reset").status_code == 404
        assert client.post("/api/v1/test/seed", json={"nodes": []}).status_code == 404


def test_public_api_bearer_auth(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path, api_key="top-secret-token") as client:
        assert client.post("/api/test/reset").is_success

        # Missing or wrong Bearer token -> 401 across all /api/v1/* endpoints
        assert client.get("/api/v1/nodes").status_code == 401
        assert client.post("/api/v1/nodes", json={"text": "Nope"}).status_code == 401
        assert client.get("/api/v1/search?q=test").status_code == 401
        assert client.get(
            "/api/v1/nodes", headers={"Authorization": "Bearer wrong-token"}
        ).status_code == 401
        assert client.get(
            "/api/v1/nodes", headers={"Authorization": "Basic dXNlcjpwYXNz"}
        ).status_code == 401

        # Valid Bearer token succeeds
        auth = {"Authorization": "Bearer top-secret-token"}
        created = client.post("/api/v1/nodes", json={"text": "Authed item"}, headers=auth)
        assert created.status_code == 201
        pid = created.json()["placementId"]

        assert client.get("/api/v1/nodes", headers=auth).status_code == 200
        assert client.get(f"/api/v1/nodes/{pid}", headers=auth).status_code == 200
        assert client.patch(f"/api/v1/nodes/{pid}", json={"text": "Edited"}, headers=auth).status_code == 200
        assert client.get("/api/v1/search?q=Edited", headers=auth).json()["total"] == 1
        assert client.delete(f"/api/v1/nodes/{pid}", headers=auth).status_code == 200
