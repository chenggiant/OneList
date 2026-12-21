import json
import runpy
import sqlite3

from fastapi.testclient import TestClient

from backend.graph import ROOT_ID, validate_graph
from backend.migration import connect_database


def open_client(monkeypatch, tmp_path):
    database = tmp_path / "integration.sqlite3"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOOMTREE_DB", str(database))
    client = TestClient(runpy.run_path("backend/app.py")["app"])
    return client, database


def seed(client, nodes):
    response = client.post("/api/test/seed", json={"nodes": nodes})
    assert response.is_success, response.text
    return response.json()


def command(client, payload, status=200):
    response = client.post("/api/commands", json=payload)
    assert response.status_code == status, response.text
    return response.json()


def operation_count(database):
    with sqlite3.connect(database) as db:
        return db.execute("SELECT COUNT(*) FROM operations").fetchone()[0]


def placement(workspace, placement_id):
    return next(p for p in workspace["placements"] if p["id"] == placement_id)


def placements_for_node(workspace, node_id):
    return [p for p in workspace["placements"] if p["nodeId"] == node_id]


def test_rich_split_mirror_undo_redo_preserves_marks_placements_and_backlinks(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path)
    with client:
        ids = seed(client, [
            {"key": "source", "text": "Source"},
            {"key": "target", "text": "Target"},
        ])
        source_node = ids["nodeIds"]["source"]
        source_pid = ids["placementIds"]["source"]
        target_node = ids["nodeIds"]["target"]
        mirror = command(client, {
            "op": "createMirror", "nodeId": source_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })["snapshot"]
        mirror_pid = next(
            p["id"] for p in placements_for_node(mirror, source_node) if p["id"] != source_pid
        )
        command(client, {
            "op": "editText", "nodeId": source_node,
            "text": {
                "text": "😀Alpha [[Target]]",
                "marks": [{"kind": "bold", "start": 2, "end": 18}],
            },
            "placementId": source_pid,
        })
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == [{
            "source_node_id": source_node,
            "target_node_id": target_node,
            "start_offset": 8,
            "end_offset": 18,
            "display_text": "[[Target]]",
        }]

        split = command(client, {
            "op": "splitPlacement",
            "placementId": source_pid,
            "offset": 8,
            "parentPlacementId": source_pid,
            "rank": "a",
            "newNodeId": "right-node",
            "newPlacementId": "right-placement",
        })["snapshot"]
        nodes = {n["id"]: n for n in split["nodes"]}
        assert nodes[source_node]["text"] == {
            "text": "😀Alpha ",
            "marks": [{"kind": "bold", "start": 2, "end": 8}],
        }
        assert nodes["right-node"]["text"] == {
            "text": "[[Target]]",
            "marks": [{"kind": "bold", "start": 0, "end": 10}],
        }
        right = placement(split, "right-placement")
        assert right["parentPlacementId"] == source_pid
        assert right["nodeId"] == "right-node"
        assert right["kind"] == "edge"
        mirrored_children = [
            p for p in split["placements"]
            if p["parentPlacementId"] == mirror_pid and p["nodeId"] == "right-node"
        ]
        assert len(mirrored_children) == 1
        assert mirrored_children[0]["id"] != "right-placement"
        assert mirrored_children[0]["childEdgeId"] == right["childEdgeId"]
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == [{
            "source_node_id": "right-node",
            "target_node_id": target_node,
            "start_offset": 0,
            "end_offset": 10,
            "display_text": "[[Target]]",
        }]

        undone = client.post("/api/history/undo").json()
        undone_nodes = {n["id"]: n for n in undone["snapshot"]["nodes"]}
        assert "right-node" not in undone_nodes
        assert undone_nodes[source_node]["text"] == {
            "text": "😀Alpha [[Target]]",
            "marks": [{"kind": "bold", "start": 2, "end": 18}],
        }
        assert len(placements_for_node(undone["snapshot"], source_node)) == 2
        assert placement(undone["snapshot"], mirror_pid)["nodeId"] == source_node
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == [{
            "source_node_id": source_node,
            "target_node_id": target_node,
            "start_offset": 8,
            "end_offset": 18,
            "display_text": "[[Target]]",
        }]

        redone = client.post("/api/history/redo").json()["snapshot"]
        redone_nodes = {n["id"]: n for n in redone["nodes"]}
        assert redone_nodes["right-node"]["text"]["text"] == "[[Target]]"
        assert len([
            p for p in redone["placements"]
            if p["nodeId"] == "right-node"
        ]) == 2
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == [{
            "source_node_id": "right-node",
            "target_node_id": target_node,
            "start_offset": 0,
            "end_offset": 10,
            "display_text": "[[Target]]",
        }]


def test_typing_coalescing_with_mirrored_child_updates_undoes_in_order(monkeypatch, tmp_path):
    client, database = open_client(monkeypatch, tmp_path)
    with client:
        ids = seed(client, [
            {"key": "parent", "text": "Parent", "children": [
                {"key": "child", "text": "Child"},
            ]},
            {"key": "target", "text": "Target"},
        ])
        parent_node = ids["nodeIds"]["parent"]
        parent_pid = ids["placementIds"]["parent"]
        child_node = ids["nodeIds"]["child"]
        target_node = ids["nodeIds"]["target"]
        mirror = command(client, {
            "op": "createMirror", "nodeId": parent_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })["snapshot"]
        mirror_pid = next(
            p["id"] for p in placements_for_node(mirror, parent_node) if p["id"] != parent_pid
        )
        baseline = operation_count(database)

        command(client, {
            "op": "editText", "nodeId": parent_node,
            "text": {"text": "P", "marks": []},
            "placementId": parent_pid,
            "cursor": {"placementId": parent_pid, "start": 1, "end": 1},
            "typingGroup": "typing-1",
        })
        command(client, {
            "op": "editText", "nodeId": parent_node,
            "text": {"text": "P [[Target]]", "marks": []},
            "placementId": parent_pid,
            "cursor": {"placementId": parent_pid, "start": 12, "end": 12},
            "typingGroup": "typing-1",
        })
        assert operation_count(database) == baseline + 1
        assert client.get(f"/api/nodes/{target_node}/backlinks").json()[0]["source_node_id"] == parent_node
        coalesced = client.get("/api/workspace").json()
        child_placements = placements_for_node(coalesced, child_node)
        assert {p["parentPlacementId"] for p in child_placements} == {parent_pid, mirror_pid}
        assert len({p["childEdgeId"] for p in child_placements}) == 1

        added = command(client, {
            "op": "createPlacement",
            "parentPlacementId": mirror_pid,
            "rank": "b",
            "text": {"text": "Added child", "marks": []},
        })["snapshot"]
        added_node = next(n["id"] for n in added["nodes"] if n["text"]["text"] == "Added child")
        added_placements = placements_for_node(added, added_node)
        assert {p["parentPlacementId"] for p in added_placements} == {parent_pid, mirror_pid}
        assert operation_count(database) == baseline + 2

        command(client, {
            "op": "editText", "nodeId": parent_node,
            "text": {"text": "P [[Target]]!", "marks": []},
            "placementId": parent_pid,
            "cursor": {"placementId": parent_pid, "start": 13, "end": 13},
            "typingGroup": "typing-1",
        })
        assert operation_count(database) == baseline + 3

        undo_edit = client.post("/api/history/undo").json()["snapshot"]
        assert next(n for n in undo_edit["nodes"] if n["id"] == parent_node)["text"]["text"] == "P [[Target]]"
        assert any(p["nodeId"] == added_node for p in undo_edit["placements"])
        assert client.get(f"/api/nodes/{target_node}/backlinks").json()[0]["source_node_id"] == parent_node

        undo_add = client.post("/api/history/undo").json()["snapshot"]
        assert all(p["nodeId"] != added_node for p in undo_add["placements"])
        assert next(n for n in undo_add["nodes"] if n["id"] == parent_node)["text"]["text"] == "P [[Target]]"

        undo_typing = client.post("/api/history/undo").json()["snapshot"]
        assert next(n for n in undo_typing["nodes"] if n["id"] == parent_node)["text"]["text"] == "Parent"
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == []
        child_placements = placements_for_node(undo_typing, child_node)
        assert {p["parentPlacementId"] for p in child_placements} == {parent_pid, mirror_pid}

        redo_typing = client.post("/api/history/redo").json()["snapshot"]
        assert next(n for n in redo_typing["nodes"] if n["id"] == parent_node)["text"]["text"] == "P [[Target]]"
        assert client.get(f"/api/nodes/{target_node}/backlinks").json()[0]["source_node_id"] == parent_node
        redo_add = client.post("/api/history/redo").json()["snapshot"]
        assert len(placements_for_node(redo_add, added_node)) == 2
        redo_edit = client.post("/api/history/redo").json()["snapshot"]
        assert next(n for n in redo_edit["nodes"] if n["id"] == parent_node)["text"]["text"] == "P [[Target]]!"


def test_opml_import_rich_reference_undo_redo_and_followup_typing(monkeypatch, tmp_path):
    client, database = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [
            {"key": "source", "text": "Source"},
            {"key": "target", "text": "Target"},
        ])
        source_node = ids["nodeIds"]["source"]
        source_pid = ids["placementIds"]["source"]
        target_node = ids["nodeIds"]["target"]
        command(client, {
            "op": "editText", "nodeId": source_node,
            "text": {
                "text": "See [[Old title]]",
                "marks": [{"kind": "reference", "start": 4, "end": 17, "target": target_node}],
            },
            "placementId": source_pid,
        })
        command(client, {
            "op": "editNote", "nodeId": source_node,
            "note": {
                "text": "Note body",
                "marks": [{"kind": "italic", "start": 0, "end": 4}],
            },
            "placementId": source_pid,
        })
        command(client, {
            "op": "createMirror", "nodeId": source_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })
        before = client.get("/api/workspace").json()
        links = client.get(f"/api/nodes/{target_node}/backlinks").json()
        assert links == [{
            "source_node_id": source_node,
            "target_node_id": target_node,
            "start_offset": 4,
            "end_offset": 17,
            "display_text": "[[Old title]]",
        }]
        exported = client.get("/api/export/opml")
        assert exported.status_code == 200

        assert client.post("/api/test/reset").is_success
        imported = client.post("/api/import/opml", json={"opml": exported.text})
        assert imported.status_code == 200, imported.text
        assert imported.json() == before
        assert client.get("/api/workspace").json() == before
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == links
        assert client.post("/api/import/plain", json={"text": "Dirty"}).status_code == 409

        undone = client.post("/api/history/undo").json()["snapshot"]
        assert undone["nodes"] == []
        assert [p["kind"] for p in undone["placements"]] == ["root"]
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == []

        redone = client.post("/api/history/redo").json()["snapshot"]
        assert redone == before
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == links

        before_typing = operation_count(database)
        command(client, {
            "op": "editText", "nodeId": source_node,
            "text": {"text": "A [[Old title]]", "marks": []},
            "placementId": source_pid,
            "cursor": {"placementId": source_pid, "start": 2, "end": 2},
            "typingGroup": "post-import",
        })
        command(client, {
            "op": "editText", "nodeId": source_node,
            "text": {"text": "A [[Old title]]!", "marks": []},
            "placementId": source_pid,
            "cursor": {"placementId": source_pid, "start": 16, "end": 16},
            "typingGroup": "post-import",
        })
        assert operation_count(database) == before_typing + 1
        undo_typing = client.post("/api/history/undo").json()["snapshot"]
        assert undo_typing == before
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == links
        undo_import = client.post("/api/history/undo").json()["snapshot"]
        assert undo_import["nodes"] == []
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == []
        redo_import = client.post("/api/history/redo").json()["snapshot"]
        assert redo_import == before
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == links


def test_legacy_migration_preserves_rich_fields_and_supports_new_commands(monkeypatch, tmp_path):
    database = tmp_path / "legacy-integration.sqlite3"
    legacy = sqlite3.connect(database)
    legacy.executescript("""
        CREATE TABLE nodes (id TEXT PRIMARY KEY, text TEXT NOT NULL, data TEXT NOT NULL);
        CREATE TABLE placements (
            id TEXT PRIMARY KEY, parent_node_id TEXT,
            node_id TEXT NOT NULL REFERENCES nodes(id),
            rank TEXT NOT NULL, is_collapsed INTEGER NOT NULL DEFAULT 0,
            UNIQUE(parent_node_id, node_id)
        );
        CREATE TABLE workspace (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    """)
    marks = [
        {"kind": "bold", "start": 0, "end": 6},
        {"kind": "tag", "start": 7, "end": 17, "value": "tag"},
    ]
    legacy.executemany("INSERT INTO nodes VALUES (?, ?, ?)", [
        ("p", "Source [[Target]]", json.dumps({
            "marks": marks,
            "note": {
                "text": "Legacy note",
                "marks": [{"kind": "italic", "start": 0, "end": 6}],
            },
            "done": True,
            "layoutMode": "board",
            "createdAt": "2020-01-01T00:00:00+00:00",
            "updatedAt": "2020-01-02T00:00:00+00:00",
        })),
        ("t", "Target", "{}"),
        ("c", "Child", "{}"),
    ])
    legacy.executemany("INSERT INTO placements VALUES (?, ?, ?, ?, ?)", [
        ("old-p", None, "p", "a0", 0),
        ("old-t", "p", "t", "a0", 1),
        ("old-c", "t", "c", "a0", 0),
    ])
    legacy.execute("INSERT INTO workspace VALUES ('inbox', 'inbox')")
    legacy.commit()
    legacy.close()

    migrated = connect_database(database)
    assert migrated.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'operation_typing'"
    ).fetchone()
    assert migrated.execute("SELECT version FROM schema_versions").fetchone()[0] == 2
    stored = migrated.execute("SELECT text_json, note_json, completed_at, layout_mode FROM nodes WHERE id = 'p'").fetchone()
    assert json.loads(stored["text_json"]) == {"text": "Source [[Target]]", "marks": marks}
    assert json.loads(stored["note_json"]) == {
        "text": "Legacy note",
        "marks": [{"kind": "italic", "start": 0, "end": 6}],
    }
    assert stored["completed_at"] is not None
    assert stored["layout_mode"] == "board"
    validate_graph(migrated)
    migrated.close()

    second = connect_database(database)
    assert second.execute("SELECT COUNT(*) FROM nodes").fetchone()[0] == 3
    validate_graph(second)
    second.close()

    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOOMTREE_DB", str(database))
    with TestClient(runpy.run_path("backend/app.py")["app"]) as client:
        workspace = client.get("/api/workspace").json()
        parent = next(n for n in workspace["nodes"] if n["id"] == "p")
        assert parent["text"] == {"text": "Source [[Target]]", "marks": marks}
        assert parent["note"]["text"] == "Legacy note"
        assert parent["completedAt"] is not None
        assert parent["layoutMode"] == "board"
        top = next(p for p in workspace["placements"] if p["nodeId"] == "p")
        assert top["kind"] == "mirror" and top["parentPlacementId"] == ROOT_ID
        child = next(p for p in workspace["placements"] if p["nodeId"] == "t")
        assert child["kind"] == "edge" and child["parentPlacementId"] == top["id"]
        assert child["collapsed"] is True

        command(client, {"op": "rebuildBacklinks", "nodeId": "p"})
        assert client.get("/api/nodes/t/backlinks").json() == [{
            "source_node_id": "p",
            "target_node_id": "t",
            "start_offset": 7,
            "end_offset": 17,
            "display_text": "[[Target]]",
        }]
        baseline = operation_count(database)
        command(client, {
            "op": "editText", "nodeId": "p",
            "text": {"text": "Legacy", "marks": [{"kind": "underline", "start": 0, "end": 6}]},
            "placementId": top["id"],
            "cursor": {"placementId": top["id"], "start": 6, "end": 6},
            "typingGroup": "legacy-typing",
        })
        command(client, {
            "op": "editText", "nodeId": "p",
            "text": {"text": "Legacy [[Target]]", "marks": [{"kind": "underline", "start": 0, "end": 6}]},
            "placementId": top["id"],
            "cursor": {"placementId": top["id"], "start": 17, "end": 17},
            "typingGroup": "legacy-typing",
        })
        assert operation_count(database) == baseline + 1
        assert client.get("/api/nodes/t/backlinks").json()[0]["start_offset"] == 7
        undone = client.post("/api/history/undo").json()["snapshot"]
        restored = next(n for n in undone["nodes"] if n["id"] == "p")
        assert restored["text"] == {"text": "Source [[Target]]", "marks": marks}
        assert client.get("/api/nodes/t/backlinks").json() == [{
            "source_node_id": "p",
            "target_node_id": "t",
            "start_offset": 7,
            "end_offset": 17,
            "display_text": "[[Target]]",
        }]
        redone = client.post("/api/history/redo").json()["snapshot"]
        edited = next(n for n in redone["nodes"] if n["id"] == "p")
        assert edited["text"]["text"] == "Legacy [[Target]]"
        assert edited["text"]["marks"] == [{"kind": "underline", "start": 0, "end": 6}]
