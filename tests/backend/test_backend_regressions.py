import json
import runpy
import sqlite3

from fastapi.testclient import TestClient

from backend.graph import ROOT_ID, validate_graph
from backend.interchange import parse_opml
from backend.migration import connect_database


def open_client(monkeypatch, tmp_path):
    database = tmp_path / "regressions.sqlite3"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOOMTREE_DB", str(database))
    return TestClient(runpy.run_path("backend/app.py")["app"]), database


def seed(client, nodes):
    response = client.post("/api/test/seed", json={"nodes": nodes})
    assert response.is_success, response.text
    return response.json()


def command(client, payload, status=200):
    response = client.post("/api/commands", json=payload)
    assert response.status_code == status, response.text
    return response.json()


def placement(workspace, placement_id):
    return next(p for p in workspace["placements"] if p["id"] == placement_id)


def placements_for_node(workspace, node_id):
    return [p for p in workspace["placements"] if p["nodeId"] == node_id]


def children_of(workspace, parent_placement_id):
    return sorted(
        [
            p
            for p in workspace["placements"]
            if p["parentPlacementId"] == parent_placement_id
        ],
        key=lambda p: p["rank"],
    )


def workspace_db(database):
    db = sqlite3.connect(database)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def test_history_cursor_derives_old_text_when_before_cursor_is_omitted(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{"key": "task", "text": "a😀b"}])
        node_id = ids["nodeIds"]["task"]
        placement_id = ids["placementIds"]["task"]

        command(client, {
            "op": "editText",
            "nodeId": node_id,
            "text": {"text": "a😀bc", "marks": []},
            "placementId": placement_id,
            "cursor": {"placementId": placement_id, "start": 5, "end": 5},
        })
        undone = client.post("/api/history/undo").json()
        assert undone["cursor"] == {
            "placementId": placement_id, "start": 4, "end": 4,
        }
        redone = client.post("/api/history/redo").json()
        assert redone["cursor"] == {
            "placementId": placement_id, "start": 5, "end": 5,
        }

        command(client, {
            "op": "editText",
            "nodeId": node_id,
            "text": {"text": "done", "marks": []},
            "placementId": placement_id,
            "cursor": {"placementId": placement_id, "start": 4, "end": 4},
        })
        undone = client.post("/api/history/undo").json()
        assert undone["cursor"] == {
            "placementId": placement_id, "start": 5, "end": 5,
        }
        assert client.post("/api/history/redo").status_code == 200

        command(client, {
            "op": "editNote",
            "nodeId": node_id,
            "note": {"text": "Line 1", "marks": []},
            "placementId": placement_id,
            "cursor": {"placementId": placement_id, "start": 6, "end": 6},
        })
        undone = client.post("/api/history/undo").json()
        assert undone["cursor"] == {
            "placementId": placement_id, "start": 0, "end": 0,
        }
        assert client.post("/api/history/redo").status_code == 200

        command(client, {
            "op": "editNote",
            "nodeId": node_id,
            "note": {"text": "Line 1\nLine 2", "marks": []},
            "placementId": placement_id,
            "cursor": {"placementId": placement_id, "start": 13, "end": 13},
        })
        undone = client.post("/api/history/undo").json()
        assert undone["cursor"] == {
            "placementId": placement_id, "start": 6, "end": 6,
        }
        redone = client.post("/api/history/redo").json()
        assert redone["cursor"] == {
            "placementId": placement_id, "start": 13, "end": 13,
        }


def test_split_placement_undo_cursor_records_old_placement_and_split_offset(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{"key": "source", "text": "Hello World"}])
        node_id = ids["nodeIds"]["source"]
        placement_id = ids["placementIds"]["source"]

        split = command(client, {
            "op": "splitPlacement",
            "placementId": placement_id,
            "offset": 5,
            "parentPlacementId": ROOT_ID,
            "rank": "z",
            "newNodeId": "right-node",
            "newPlacementId": "right-placement",
        })
        assert split["cursor"] == {
            "placementId": "right-placement", "start": 0, "end": 0,
        }
        undone = client.post("/api/history/undo").json()
        assert undone["cursor"] == {
            "placementId": placement_id, "start": 5, "end": 5,
        }
        nodes = {node["id"]: node for node in undone["snapshot"]["nodes"]}
        assert nodes[node_id]["text"]["text"] == "Hello World"
        redone = client.post("/api/history/redo").json()
        assert redone["cursor"] == {
            "placementId": "right-placement", "start": 0, "end": 0,
        }
        nodes = {node["id"]: node for node in redone["snapshot"]["nodes"]}
        assert nodes[node_id]["text"]["text"] == "Hello"
        assert nodes["right-node"]["text"]["text"] == " World"


def test_deep_detach_remaps_internal_mirrors_and_references_with_history(monkeypatch, tmp_path):
    client, database = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [
            {"key": "external", "text": "External"},
            {
                "key": "source",
                "text": "Source",
                "children": [
                    {
                        "key": "child",
                        "text": "Child",
                        "children": [{"key": "grand", "text": "Grand"}],
                    }
                ],
            },
        ])
        external_node = ids["nodeIds"]["external"]
        source_node = ids["nodeIds"]["source"]
        source_pid = ids["placementIds"]["source"]
        child_node = ids["nodeIds"]["child"]
        child_pid = ids["placementIds"]["child"]

        command(client, {
            "op": "editText",
            "nodeId": source_node,
            "text": {
                "text": "In [[C]] Ex [[E]]",
                "marks": [
                    {"kind": "reference", "start": 3, "end": 8, "target": child_node},
                    {"kind": "reference", "start": 12, "end": 17, "target": external_node},
                ],
            },
            "placementId": source_pid,
        })
        command(client, {
            "op": "editText",
            "nodeId": child_node,
            "text": {
                "text": "See [[S]]",
                "marks": [
                    {"kind": "reference", "start": 4, "end": 9, "target": source_node},
                ],
            },
            "placementId": child_pid,
        })
        mirror_source = command(client, {
            "op": "createMirror",
            "nodeId": source_node,
            "parentPlacementId": ROOT_ID,
            "rank": "z",
        })["snapshot"]
        mirror_source_pid = next(
            p["id"]
            for p in placements_for_node(mirror_source, source_node)
            if p["id"] != source_pid
        )
        command(client, {
            "op": "createMirror",
            "nodeId": child_node,
            "parentPlacementId": source_pid,
            "rank": "zz",
        })
        before_detach = client.get("/api/workspace").json()
        original_source_links = client.get(f"/api/nodes/{source_node}/backlinks").json()
        original_child_links = client.get(f"/api/nodes/{child_node}/backlinks").json()
        original_external_links = client.get(f"/api/nodes/{external_node}/backlinks").json()

        detached_workspace = command(client, {
            "op": "detachMirror",
            "placementId": source_pid,
        })["snapshot"]
        clone_source = placement(detached_workspace, source_pid)["nodeId"]
        assert clone_source != source_node
        assert placement(detached_workspace, mirror_source_pid)["nodeId"] == source_node
        detached_children = children_of(detached_workspace, source_pid)
        assert len(detached_children) == 2
        assert {p["kind"] for p in detached_children} == {"edge", "mirror"}
        assert len({p["nodeId"] for p in detached_children}) == 1
        clone_child = detached_children[0]["nodeId"]
        assert clone_child != child_node
        assert children_of(detached_workspace, mirror_source_pid)[0]["nodeId"] == child_node

        nodes = {node["id"]: node for node in detached_workspace["nodes"]}
        assert [mark["target"] for mark in nodes[clone_source]["text"]["marks"]] == [
            clone_child, external_node,
        ]
        assert [mark["target"] for mark in nodes[source_node]["text"]["marks"]] == [
            child_node, external_node,
        ]
        assert [mark["target"] for mark in nodes[clone_child]["text"]["marks"]] == [
            clone_source,
        ]
        assert [mark["target"] for mark in nodes[child_node]["text"]["marks"]] == [
            source_node,
        ]
        assert client.get(f"/api/nodes/{clone_child}/backlinks").json() == [{
            "source_node_id": clone_source,
            "target_node_id": clone_child,
            "start_offset": 3,
            "end_offset": 8,
            "display_text": "[[C]]",
        }]
        assert client.get(f"/api/nodes/{clone_source}/backlinks").json() == [{
            "source_node_id": clone_child,
            "target_node_id": clone_source,
            "start_offset": 4,
            "end_offset": 9,
            "display_text": "[[S]]",
        }]
        external_sources = {
            link["source_node_id"]
            for link in client.get(f"/api/nodes/{external_node}/backlinks").json()
        }
        assert external_sources == {source_node, clone_source}
        validate_graph(workspace_db(database))

        command(client, {
            "op": "editText",
            "nodeId": child_node,
            "text": {"text": "Changed original child", "marks": []},
            "placementId": child_pid,
        })
        edited = client.get("/api/workspace").json()
        edited_nodes = {node["id"]: node for node in edited["nodes"]}
        assert edited_nodes[child_node]["text"]["text"] == "Changed original child"
        assert edited_nodes[clone_child]["text"]["text"] == "See [[S]]"

        assert client.post("/api/history/undo").status_code == 200
        undone = client.post("/api/history/undo").json()["snapshot"]
        assert undone == before_detach
        assert client.get(f"/api/nodes/{source_node}/backlinks").json() == original_source_links
        assert client.get(f"/api/nodes/{child_node}/backlinks").json() == original_child_links
        assert client.get(f"/api/nodes/{external_node}/backlinks").json() == original_external_links
        redone = client.post("/api/history/redo").json()["snapshot"]
        assert redone == detached_workspace
        validate_graph(workspace_db(database))


def test_nested_edge_occurrence_detach_and_delete_with_mirrored_parent(monkeypatch, tmp_path):
    client, database = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{
            "key": "parent",
            "text": "Parent",
            "children": [{
                "key": "child",
                "text": "Child",
                "children": [{"key": "grand", "text": "Grand"}],
            }],
        }])
        parent_node = ids["nodeIds"]["parent"]
        parent_pid = ids["placementIds"]["parent"]
        child_node = ids["nodeIds"]["child"]
        child_pid = ids["placementIds"]["child"]
        grand_node = ids["nodeIds"]["grand"]
        grand_pid = ids["placementIds"]["grand"]
        command(client, {
            "op": "editText",
            "nodeId": child_node,
            "text": {
                "text": "See [[Grand]]",
                "marks": [{
                    "kind": "reference", "start": 4, "end": 13, "target": grand_node,
                }],
            },
            "placementId": child_pid,
        })
        command(client, {
            "op": "createMirror",
            "nodeId": grand_node,
            "parentPlacementId": child_pid,
            "rank": "zz",
        })
        mirror_parent = command(client, {
            "op": "createMirror",
            "nodeId": parent_node,
            "parentPlacementId": ROOT_ID,
            "rank": "z",
        })["snapshot"]
        mirror_parent_pid = next(
            p["id"]
            for p in placements_for_node(mirror_parent, parent_node)
            if p["id"] != parent_pid
        )
        mirror_child_pid = children_of(mirror_parent, mirror_parent_pid)[0]["id"]
        before_detach = client.get("/api/workspace").json()

        detached = command(client, {
            "op": "detachMirror",
            "placementId": child_pid,
        })["snapshot"]
        clicked = placement(detached, child_pid)
        clone_child = clicked["nodeId"]
        assert clicked["kind"] == "mirror"
        assert clicked["childEdgeId"] is None
        assert clicked["parentPlacementId"] == parent_pid
        assert clone_child != child_node
        other = placement(detached, mirror_child_pid)
        assert other["kind"] == "edge"
        assert other["nodeId"] == child_node
        shared_edge = next(
            edge for edge in detached["edges"]
            if edge["parentNodeId"] == parent_node and edge["childNodeId"] == child_node
        )
        assert other["childEdgeId"] == shared_edge["id"]
        detached_children = children_of(detached, child_pid)
        assert len(detached_children) == 2
        assert {p["kind"] for p in detached_children} == {"edge", "mirror"}
        assert len({p["nodeId"] for p in detached_children}) == 1
        clone_grand = detached_children[0]["nodeId"]
        assert clone_grand != grand_node
        nodes = {node["id"]: node for node in detached["nodes"]}
        assert [mark["target"] for mark in nodes[clone_child]["text"]["marks"]] == [clone_grand]
        assert [mark["target"] for mark in nodes[child_node]["text"]["marks"]] == [grand_node]
        assert client.get(f"/api/nodes/{clone_grand}/backlinks").json()[0]["source_node_id"] == clone_child
        assert client.get(f"/api/nodes/{grand_node}/backlinks").json()[0]["source_node_id"] == child_node
        assert children_of(detached, mirror_child_pid)[0]["nodeId"] == grand_node
        validate_graph(workspace_db(database))
        assert len(parse_opml(client.get("/api/export/opml").text).nodes) == len(detached["nodes"])

        command(client, {
            "op": "editText",
            "nodeId": child_node,
            "text": {"text": "Mirror child edited", "marks": []},
            "placementId": mirror_child_pid,
        })
        edited = client.get("/api/workspace").json()
        edited_nodes = {node["id"]: node for node in edited["nodes"]}
        assert edited_nodes[child_node]["text"]["text"] == "Mirror child edited"
        assert edited_nodes[clone_child]["text"]["text"] == "See [[Grand]]"
        assert client.post("/api/history/undo").status_code == 200
        assert client.post("/api/history/undo").status_code == 200
        assert client.get("/api/workspace").json() == before_detach
        assert client.post("/api/history/redo").status_code == 200
        assert client.post("/api/history/redo").status_code == 200
        redetached = client.get("/api/workspace").json()
        assert placement(redetached, child_pid)["kind"] == "mirror"

        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{
            "key": "parent",
            "text": "Parent",
            "children": [{
                "key": "child",
                "text": "Child",
                "children": [{"key": "grand", "text": "Grand"}],
            }],
        }])
        parent_node = ids["nodeIds"]["parent"]
        parent_pid = ids["placementIds"]["parent"]
        child_node = ids["nodeIds"]["child"]
        child_pid = ids["placementIds"]["child"]
        grand_node = ids["nodeIds"]["grand"]
        mirror_parent = command(client, {
            "op": "createMirror",
            "nodeId": parent_node,
            "parentPlacementId": ROOT_ID,
            "rank": "z",
        })["snapshot"]
        mirror_parent_pid = next(
            p["id"]
            for p in placements_for_node(mirror_parent, parent_node)
            if p["id"] != parent_pid
        )
        mirror_child_pid = children_of(mirror_parent, mirror_parent_pid)[0]["id"]
        deleted = command(client, {
            "op": "deletePlacement",
            "placementId": child_pid,
        })["snapshot"]
        assert all(p["id"] != child_pid for p in deleted["placements"])
        assert len(children_of(deleted, parent_pid)) == 0
        remaining_child = children_of(deleted, mirror_parent_pid)
        assert len(remaining_child) == 1
        assert remaining_child[0]["id"] == mirror_child_pid
        assert remaining_child[0]["nodeId"] == child_node
        assert any(
            edge["parentNodeId"] == parent_node and edge["childNodeId"] == child_node
            for edge in deleted["edges"]
        )
        assert children_of(deleted, mirror_child_pid)[0]["nodeId"] == grand_node
        validate_graph(workspace_db(database))
        assert len(parse_opml(client.get("/api/export/opml").text).nodes) == len(deleted["nodes"])

        deleted_last = command(client, {
            "op": "deletePlacement",
            "placementId": mirror_child_pid,
        })["snapshot"]
        assert len(children_of(deleted_last, mirror_parent_pid)) == 0
        assert not any(
            edge["parentNodeId"] == parent_node and edge["childNodeId"] == child_node
            for edge in deleted_last["edges"]
        )
        remaining_nodes = {node["id"] for node in deleted_last["nodes"]}
        assert child_node not in remaining_nodes
        assert grand_node not in remaining_nodes
        assert parent_node in remaining_nodes
        validate_graph(workspace_db(database))


def test_plain_interchange_preserves_empty_structural_nodes(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        seed(client, [
            {
                "key": "empty-top",
                "text": "",
                "children": [{"key": "top-child", "text": "Child"}],
            },
            {
                "key": "parent",
                "text": "Parent",
                "children": [
                    {
                        "key": "empty-child",
                        "text": "",
                        "children": [{"key": "grand", "text": "Grand"}],
                    }
                ],
            },
            {"key": "tail", "text": "Tail"},
        ])
        expected = "\n  Child\nParent\n  \n    Grand\nTail\n"
        exported = client.get("/api/export/plain")
        assert exported.status_code == 200
        assert exported.text == expected

        assert client.post("/api/test/reset").is_success
        imported = client.post("/api/import/plain", json={"text": expected})
        assert imported.status_code == 200, imported.text
        workspace = imported.json()
        assert len(workspace["nodes"]) == 6
        assert len(workspace["edges"]) == 3
        nodes = {node["id"]: node for node in workspace["nodes"]}
        top_level = children_of(workspace, ROOT_ID)
        assert [nodes[p["nodeId"]]["text"]["text"] for p in top_level] == [
            "", "Parent", "Tail",
        ]
        empty_top_pid = top_level[0]["id"]
        top_child = children_of(workspace, empty_top_pid)
        assert len(top_child) == 1
        assert nodes[top_child[0]["nodeId"]]["text"]["text"] == "Child"
        parent_pid = top_level[1]["id"]
        empty_child = children_of(workspace, parent_pid)
        assert len(empty_child) == 1
        assert nodes[empty_child[0]["nodeId"]]["text"]["text"] == ""
        grand = children_of(workspace, empty_child[0]["id"])
        assert len(grand) == 1
        assert nodes[grand[0]["nodeId"]]["text"]["text"] == "Grand"
        assert client.get("/api/export/plain").text == expected


def test_create_placement_and_seed_index_initial_backlinks(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{"key": "target", "text": "Target"}])
        target_node = ids["nodeIds"]["target"]
        command(client, {
            "op": "createPlacement",
            "newNodeId": "created-title",
            "parentPlacementId": ROOT_ID,
            "rank": "z",
            "text": {"text": "See [[Target]]", "marks": []},
        })
        command(client, {
            "op": "createPlacement",
            "newNodeId": "created-reference",
            "parentPlacementId": ROOT_ID,
            "rank": "y",
            "text": {
                "text": "Look [[Old]]",
                "marks": [{"kind": "reference", "start": 5, "end": 12, "target": target_node}],
            },
        })
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == [
            {
                "source_node_id": "created-reference",
                "target_node_id": target_node,
                "start_offset": 5,
                "end_offset": 12,
                "display_text": "[[Old]]",
            },
            {
                "source_node_id": "created-title",
                "target_node_id": target_node,
                "start_offset": 4,
                "end_offset": 14,
                "display_text": "[[Target]]",
            },
        ]

        assert client.post("/api/test/reset").is_success
        seeded = seed(client, [
            {"key": "source", "text": "See [[Target]]"},
            {"key": "target", "text": "Target"},
        ])
        target_node = seeded["nodeIds"]["target"]
        source_node = seeded["nodeIds"]["source"]
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == [{
            "source_node_id": source_node,
            "target_node_id": target_node,
            "start_offset": 4,
            "end_offset": 14,
            "display_text": "[[Target]]",
        }]


def test_legacy_migration_indexes_title_and_reference_backlinks(tmp_path):
    database = tmp_path / "legacy-links.sqlite3"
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
    legacy.executemany("INSERT INTO nodes VALUES (?, ?, ?)", [
        ("p", "Source [[Target]]", "{}"),
        ("q", "See [[Old title]]", json.dumps({
            "marks": [{"kind": "reference", "start": 4, "end": 17, "target": "t"}],
        })),
        ("t", "Target", "{}"),
    ])
    legacy.executemany("INSERT INTO placements VALUES (?, ?, ?, ?, ?)", [
        ("old-p", None, "p", "a0", 0),
        ("old-q", None, "q", "a1", 0),
        ("old-t", "p", "t", "a0", 0),
    ])
    legacy.execute("INSERT INTO workspace VALUES ('inbox', 'inbox')")
    legacy.commit()
    legacy.close()

    migrated = connect_database(database)
    rows = [
        dict(row)
        for row in migrated.execute(
            "SELECT source_node_id, target_node_id, start_offset, end_offset, display_text "
            "FROM backlinks ORDER BY source_node_id, start_offset"
        ).fetchall()
    ]
    assert rows == [
        {
            "source_node_id": "p",
            "target_node_id": "t",
            "start_offset": 7,
            "end_offset": 17,
            "display_text": "[[Target]]",
        },
        {
            "source_node_id": "q",
            "target_node_id": "t",
            "start_offset": 4,
            "end_offset": 17,
            "display_text": "[[Old title]]",
        },
    ]
    validate_graph(migrated)
    migrated.close()

    again = connect_database(database)
    assert again.execute("SELECT COUNT(*) FROM backlinks").fetchone()[0] == 2
    again.close()


def test_native_opml_preserves_resolved_backlinks_after_target_rename(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [
            {"key": "source", "text": "Source"},
            {"key": "target", "text": "Target"},
        ])
        source_node = ids["nodeIds"]["source"]
        target_node = ids["nodeIds"]["target"]
        command(client, {
            "op": "editText",
            "nodeId": source_node,
            "text": {"text": "See [[Target]]", "marks": []},
        })
        links = [{
            "source_node_id": source_node,
            "target_node_id": target_node,
            "start_offset": 4,
            "end_offset": 14,
            "display_text": "[[Target]]",
        }]
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == links
        command(client, {
            "op": "editText",
            "nodeId": target_node,
            "text": {"text": "Renamed", "marks": []},
        })
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == links

        exported = client.get("/api/export/opml")
        assert exported.status_code == 200
        assert "_loomtree_backlinks" in exported.text

        assert client.post("/api/test/reset").is_success
        imported = client.post("/api/import/opml", json={"opml": exported.text})
        assert imported.status_code == 200, imported.text
        workspace = imported.json()
        nodes = {node["id"]: node for node in workspace["nodes"]}
        assert nodes[source_node]["text"]["text"] == "See [[Target]]"
        assert nodes[target_node]["text"]["text"] == "Renamed"
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == links

        assert client.post("/api/history/undo").status_code == 200
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == []
        assert client.post("/api/history/redo").status_code == 200
        assert client.get(f"/api/nodes/{target_node}/backlinks").json() == links


def test_foreign_opml_resolves_links_and_native_metadata_is_validated(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        foreign = """<opml version="2.0"><body>
          <outline text="Target"/>
          <outline text="See [[Target]]"/>
        </body></opml>"""
        imported = client.post("/api/import/opml", json={"opml": foreign})
        assert imported.status_code == 200, imported.text
        workspace = imported.json()
        target = next(n for n in workspace["nodes"] if n["text"]["text"] == "Target")
        source = next(n for n in workspace["nodes"] if n["text"]["text"] == "See [[Target]]")
        assert client.get(f"/api/nodes/{target['id']}/backlinks").json() == [{
            "source_node_id": source["id"],
            "target_node_id": target["id"],
            "start_offset": 4,
            "end_offset": 14,
            "display_text": "[[Target]]",
        }]

        assert client.post("/api/test/reset").is_success
        foreign_reference = """<opml version="2.0"><body>
          <outline text="Target" _loomtree_node_id="t" _loomtree_placement_id="tp" _loomtree_rank="a"/>
          <outline text="See [[Old title]]" _loomtree_node_id="s" _loomtree_placement_id="sp" _loomtree_rank="b"
            _loomtree_text_marks='[{"kind":"reference","start":4,"end":17,"target":"t"}]'/>
        </body></opml>"""
        imported = client.post("/api/import/opml", json={"opml": foreign_reference})
        assert imported.status_code == 200, imported.text
        assert client.get("/api/nodes/t/backlinks").json() == [{
            "source_node_id": "s",
            "target_node_id": "t",
            "start_offset": 4,
            "end_offset": 17,
            "display_text": "[[Old title]]",
        }]

        invalid_documents = [
            """<opml version="2.0"><body>
              <outline text="Source [[Target]]" _loomtree_node_id="s" _loomtree_placement_id="sp"
                _loomtree_rank="a"
                _loomtree_backlinks='[{"target_node_id":"missing","start_offset":0,"end_offset":17,"display_text":"[[Target]]"}]'/>
              <outline text="Target" _loomtree_node_id="t" _loomtree_placement_id="tp" _loomtree_rank="b"/>
            </body></opml>""",
            """<opml version="2.0"><body>
              <outline text="Source [[Target]]" _loomtree_node_id="s" _loomtree_placement_id="sp"
                _loomtree_rank="a"
                _loomtree_backlinks='[{"target_node_id":"t","start_offset":0,"end_offset":99,"display_text":"[[Target]]"}]'/>
              <outline text="Target" _loomtree_node_id="t" _loomtree_placement_id="tp" _loomtree_rank="b"/>
            </body></opml>""",
            """<opml version="2.0"><body>
              <outline text="Parent" _loomtree_node_id="p" _loomtree_placement_id="pp" _loomtree_rank="a">
                <outline text="Child" _loomtree_node_id="c" _loomtree_placement_id="pc" _loomtree_rank="b"
                  _loomtree_child_edge_id="e" _loomtree_child_edge_rank="c"/>
              </outline>
            </body></opml>""",
            """<opml version="2.0"><body>
              <outline text="Invalid rank" _loomtree_node_id="r" _loomtree_placement_id="rp"
                _loomtree_rank="a b"/>
            </body></opml>""",
        ]
        for document in invalid_documents:
            assert client.post("/api/test/reset").is_success
            before = client.get("/api/workspace").json()
            rejected = client.post("/api/import/opml", json={"opml": document})
            assert rejected.status_code == 422, rejected.text
            assert client.get("/api/workspace").json() == before
