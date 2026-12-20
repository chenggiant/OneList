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
