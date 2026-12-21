import json
import runpy
import sqlite3

import pytest
from fastapi.testclient import TestClient

from backend import migration
from backend.graph import ROOT_ID, validate_graph
from backend.migration import SCHEMA_STATEMENTS, connect_database


def open_client(monkeypatch, tmp_path, environment="test"):
    monkeypatch.setenv("APP_ENV", environment)
    monkeypatch.setenv("LOOMTREE_DB", str(tmp_path / "graph.sqlite3"))
    return TestClient(runpy.run_path("backend/app.py")["app"])


def command(client, payload, status=200):
    response = client.post("/api/commands", json=payload)
    assert response.status_code == status, response.text
    return response.json()


def seed(client, nodes):
    response = client.post("/api/test/seed", json={"nodes": nodes})
    assert response.is_success, response.text
    return response.json()


def placement(workspace, placement_id):
    return next(p for p in workspace["placements"] if p["id"] == placement_id)


def placements_for_node(workspace, node_id):
    return [p for p in workspace["placements"] if p["nodeId"] == node_id]


def children_of(workspace, parent_placement_id):
    result = [p for p in workspace["placements"] if p["parentPlacementId"] == parent_placement_id]
    return sorted(result, key=lambda p: p["rank"])


def edges_of(workspace, parent_node_id):
    result = [e for e in workspace["edges"] if e["parentNodeId"] == parent_node_id]
    return sorted(result, key=lambda e: e["rank"])


def workspace_db(tmp_path):
    db = sqlite3.connect(tmp_path / "graph.sqlite3")
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def test_seed_and_mirror_share_edges_content_and_materialize_children(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{
            "key": "parent", "text": "Parent", "children": [
                {"key": "child", "text": "Child", "collapsed": True, "children": [
                    {"key": "grand", "text": "Grand"}
                ]}
            ]
        }])
        workspace = client.get("/api/workspace").json()
        parent_pid = ids["placementIds"]["parent"]
        child_pid = ids["placementIds"]["child"]
        grand_pid = ids["placementIds"]["grand"]
        parent_node = ids["nodeIds"]["parent"]
        child_node = ids["nodeIds"]["child"]

        assert placement(workspace, parent_pid)["kind"] == "mirror"
        assert placement(workspace, child_pid)["kind"] == "edge"
        assert placement(workspace, child_pid)["collapsed"] is True
        assert placement(workspace, grand_pid)["collapsed"] is False
        assert len(edges_of(workspace, parent_node)) == 1
        assert edges_of(workspace, parent_node)[0]["childNodeId"] == child_node

        mirror = command(client, {
            "op": "createMirror", "nodeId": parent_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })
        mirror_workspace = mirror["snapshot"]
        mirror_placements = placements_for_node(mirror_workspace, parent_node)
        assert len(mirror_placements) == 2
        mirror_pid = next(p["id"] for p in mirror_placements if p["id"] != parent_pid)

        original_children = children_of(mirror_workspace, parent_pid)
        mirror_children = children_of(mirror_workspace, mirror_pid)
        assert len(original_children) == len(mirror_children) == 1
        assert original_children[0]["nodeId"] == mirror_children[0]["nodeId"] == child_node
        assert original_children[0]["childEdgeId"] == mirror_children[0]["childEdgeId"]
        assert original_children[0]["id"] != mirror_children[0]["id"]
        assert mirror_children[0]["collapsed"] is False

        child_mirror_pid = mirror_children[0]["id"]
        grand_mirror = children_of(mirror_workspace, child_mirror_pid)
        assert len(grand_mirror) == 1
        assert grand_mirror[0]["nodeId"] == ids["nodeIds"]["grand"]

        command(client, {
            "op": "editText", "nodeId": parent_node,
            "text": {"text": "Shared", "marks": []},
        })
        workspace = client.get("/api/workspace").json()
        assert len(placements_for_node(workspace, parent_node)) == 2
        assert next(n for n in workspace["nodes"] if n["id"] == parent_node)["text"]["text"] == "Shared"

        expanded = command(client, {
            "op": "setCollapsed", "placementId": child_pid, "value": False,
        })["snapshot"]
        assert placement(expanded, child_pid)["collapsed"] is False
        collapsed_mirror = command(client, {
            "op": "setCollapsed", "placementId": child_mirror_pid, "value": True,
        })["snapshot"]
        assert placement(collapsed_mirror, child_pid)["collapsed"] is False
        assert placement(collapsed_mirror, child_mirror_pid)["collapsed"] is True

        added = command(client, {
            "op": "createPlacement",
            "parentPlacementId": mirror_pid,
            "rank": "b",
            "text": "New child",
        })
        added_workspace = added["snapshot"]
        new_node = next(
            n for n in added_workspace["nodes"]
            if n["text"]["text"] == "New child"
        )
        new_placements = placements_for_node(added_workspace, new_node["id"])
        assert len(new_placements) == 2
        assert {p["parentPlacementId"] for p in new_placements} == {parent_pid, mirror_pid}
        assert len({p["id"] for p in new_placements}) == 2
        assert len({p["childEdgeId"] for p in new_placements}) == 1
        assert len(edges_of(added_workspace, parent_node)) == 2
        validate_graph(workspace_db(tmp_path))


def test_split_placement_creates_logical_edge_and_syncs_all_occurrences(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{
            "key": "parent", "text": "Hello World", "children": [
                {"key": "child", "text": "Existing"}
            ]
        }])
        parent_pid = ids["placementIds"]["parent"]
        parent_node = ids["nodeIds"]["parent"]
        child_pid = ids["placementIds"]["child"]
        mirror = command(client, {
            "op": "createMirror", "nodeId": parent_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })["snapshot"]
        mirror_pid = next(
            p["id"] for p in placements_for_node(mirror, parent_node) if p["id"] != parent_pid
        )
        mirror_child_pid = children_of(mirror, mirror_pid)[0]["id"]

        split = command(client, {
            "op": "splitPlacement",
            "placementId": parent_pid,
            "offset": 5,
            "parentPlacementId": parent_pid,
            "rank": "a",
            "newNodeId": "new-node",
            "newPlacementId": "new-placement",
        })
        snapshot = split["snapshot"]
        assert split["cursor"] == {"placementId": "new-placement", "start": 0, "end": 0}
        nodes = {n["id"]: n for n in snapshot["nodes"]}
        assert nodes[parent_node]["text"]["text"] == "Hello"
        assert nodes["new-node"]["text"]["text"] == " World"
        assert placement(snapshot, "new-placement")["nodeId"] == "new-node"
        assert placement(snapshot, "new-placement")["parentPlacementId"] == parent_pid
        assert placement(snapshot, "new-placement")["kind"] == "edge"
        assert placement(snapshot, child_pid)["parentPlacementId"] == parent_pid
        new_edge = next(
            e for e in edges_of(snapshot, parent_node) if e["childNodeId"] == "new-node"
        )
        assert placement(snapshot, "new-placement")["childEdgeId"] == new_edge["id"]
        mirror_children = children_of(snapshot, mirror_pid)
        assert len(mirror_children) == 2
        split_mirror = next(p for p in mirror_children if p["nodeId"] == "new-node")
        assert split_mirror["id"] != "new-placement"
        assert split_mirror["childEdgeId"] == new_edge["id"]
        assert placement(snapshot, mirror_child_pid)["nodeId"] == ids["nodeIds"]["child"]
        validate_graph(workspace_db(tmp_path))

        top_split = command(client, {
            "op": "splitPlacement",
            "placementId": parent_pid,
            "offset": 5,
            "parentPlacementId": ROOT_ID,
            "rank": "b",
            "newNodeId": "top-node",
            "newPlacementId": "top-placement",
        })
        top_snapshot = top_split["snapshot"]
        assert placement(top_snapshot, "top-placement")["kind"] == "mirror"
        assert placement(top_snapshot, "top-placement")["parentPlacementId"] == ROOT_ID
        assert {n["id"]: n for n in top_snapshot["nodes"]}["top-node"]["text"]["text"] == ""


def test_move_edge_preserves_placement_and_subtree_ids_and_syncs_mirrors(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [
            {"key": "a", "text": "A", "children": [
                {"key": "moving", "text": "Moving", "children": [
                    {"key": "inner", "text": "Inner"}
                ]}
            ]},
            {"key": "b", "text": "B", "children": [{"key": "sibling", "text": "Sibling"}]},
        ])
        snapshot = client.get("/api/workspace").json()
        moving_pid = ids["placementIds"]["moving"]
        inner_pid = ids["placementIds"]["inner"]
        a_pid = ids["placementIds"]["a"]
        b_pid = ids["placementIds"]["b"]
        a_node = ids["nodeIds"]["a"]
        b_node = ids["nodeIds"]["b"]
        moving_node = ids["nodeIds"]["moving"]
        edge = edges_of(snapshot, a_node)[0]

        mirror_a = command(client, {
            "op": "createMirror", "nodeId": a_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })["snapshot"]
        mirror_a_pid = next(p["id"] for p in placements_for_node(mirror_a, a_node) if p["id"] != a_pid)
        assert any(p["nodeId"] == moving_node and p["parentPlacementId"] == mirror_a_pid for p in mirror_a["placements"])

        mirror_b = command(client, {
            "op": "createMirror", "nodeId": b_node,
            "parentPlacementId": ROOT_ID, "rank": "y",
        })["snapshot"]
        mirror_b_pid = next(p["id"] for p in placements_for_node(mirror_b, b_node) if p["id"] != b_pid)

        before_other_ranks = {
            p["id"]: p["rank"] for p in mirror_b["placements"]
            if p["parentPlacementId"] in {b_pid, mirror_b_pid}
        }
        moved = command(client, {
            "op": "movePlacement",
            "placementId": moving_pid,
            "parentPlacementId": b_pid,
            "rank": "c",
        })
        snapshot = moved["snapshot"]
        moved_placement = placement(snapshot, moving_pid)
        assert moved_placement["parentPlacementId"] == b_pid
        assert moved_placement["rank"] == "c"
        assert moved_placement["nodeId"] == moving_node
        assert moved_placement["childEdgeId"] == edge["id"]
        assert placement(snapshot, inner_pid)["parentPlacementId"] == moving_pid
        assert next(e for e in snapshot["edges"] if e["id"] == edge["id"])["parentNodeId"] == b_node
        assert all(
            p["id"] != moving_pid
            for p in snapshot["placements"]
            if p["parentPlacementId"] == mirror_a_pid and p["nodeId"] == moving_node
        )
        new_b_placements = [
            p for p in snapshot["placements"]
            if p["nodeId"] == moving_node and p["parentPlacementId"] in {b_pid, mirror_b_pid}
        ]
        assert {p["parentPlacementId"] for p in new_b_placements} == {b_pid, mirror_b_pid}
        assert sum(1 for p in new_b_placements if p["id"] == moving_pid) == 1
        for new_b in new_b_placements:
            if new_b["id"] == moving_pid:
                continue
            inner_children = children_of(snapshot, new_b["id"])
            assert len(inner_children) == 1
            assert inner_children[0]["nodeId"] == ids["nodeIds"]["inner"]
            assert inner_children[0]["id"] != inner_pid
        for placement_id, rank in before_other_ranks.items():
            assert placement(snapshot, placement_id)["rank"] == rank
        validate_graph(workspace_db(tmp_path))

        reordered = command(client, {
            "op": "movePlacement",
            "placementId": moving_pid,
            "parentPlacementId": b_pid,
            "rank": "a",
        })["snapshot"]
        assert placement(reordered, moving_pid)["parentPlacementId"] == b_pid
        assert placement(reordered, inner_pid)["parentPlacementId"] == moving_pid
        before_ids = {
            p["id"] for p in snapshot["placements"] if p["nodeId"] in {moving_node, ids["nodeIds"]["inner"]}
        }
        after_ids = {
            p["id"] for p in reordered["placements"] if p["nodeId"] in {moving_node, ids["nodeIds"]["inner"]}
        }
        assert before_ids == after_ids

        to_root = command(client, {
            "op": "movePlacement",
            "placementId": moving_pid,
            "parentPlacementId": ROOT_ID,
            "rank": "m",
        })["snapshot"]
        assert placement(to_root, moving_pid)["kind"] == "mirror"
        assert placement(to_root, moving_pid)["parentPlacementId"] == ROOT_ID
        assert placement(to_root, moving_pid)["childEdgeId"] is None
        assert placement(to_root, inner_pid)["parentPlacementId"] == moving_pid
        assert not any(e["id"] == edge["id"] for e in to_root["edges"])
        validate_graph(workspace_db(tmp_path))


def test_moving_top_level_placement_into_node_creates_shared_logical_edge(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [
            {"key": "parent", "text": "Parent"},
            {"key": "child", "text": "Child", "children": [{"key": "grand", "text": "Grand"}]},
        ])
        snapshot = client.get("/api/workspace").json()
        parent_pid = ids["placementIds"]["parent"]
        child_pid = ids["placementIds"]["child"]
        grand_pid = ids["placementIds"]["grand"]
        parent_node = ids["nodeIds"]["parent"]
        mirror = command(client, {
            "op": "createMirror", "nodeId": parent_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })["snapshot"]
        mirror_pid = next(p["id"] for p in placements_for_node(mirror, parent_node) if p["id"] != parent_pid)
        moved = command(client, {
            "op": "movePlacement",
            "placementId": child_pid,
            "parentPlacementId": parent_pid,
            "rank": "a",
        })["snapshot"]
        assert placement(moved, child_pid)["kind"] == "edge"
        assert placement(moved, child_pid)["parentPlacementId"] == parent_pid
        assert placement(moved, grand_pid)["parentPlacementId"] == child_pid
        occurrences = [
            p for p in moved["placements"]
            if p["nodeId"] == ids["nodeIds"]["child"]
        ]
        assert {p["parentPlacementId"] for p in occurrences} == {parent_pid, mirror_pid}
        mirror_child = next(p for p in occurrences if p["parentPlacementId"] == mirror_pid)
        grand_children = children_of(moved, mirror_child["id"])
        assert len(grand_children) == 1
        assert grand_children[0]["nodeId"] == ids["nodeIds"]["grand"]
        validate_graph(workspace_db(tmp_path))


def test_move_and_mirror_reject_self_and_descendant_cycles_and_preserve_database(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{
            "key": "a", "text": "A", "children": [
                {"key": "b", "text": "B", "children": [{"key": "c", "text": "C"}]}
            ]
        }])
        snapshot = client.get("/api/workspace").json()
        a_pid = ids["placementIds"]["a"]
        b_pid = ids["placementIds"]["b"]
        c_pid = ids["placementIds"]["c"]
        a_node = ids["nodeIds"]["a"]
        b_node = ids["nodeIds"]["b"]

        command(client, {"op": "movePlacement", "placementId": a_pid, "parentPlacementId": a_pid, "rank": "z"}, 400)
        assert client.get("/api/workspace").json() == snapshot
        command(client, {"op": "movePlacement", "placementId": a_pid, "parentPlacementId": b_pid, "rank": "z"}, 400)
        assert client.get("/api/workspace").json() == snapshot
        command(client, {"op": "movePlacement", "placementId": a_pid, "parentPlacementId": c_pid, "rank": "z"}, 400)
        assert client.get("/api/workspace").json() == snapshot
        command(client, {"op": "createMirror", "nodeId": a_node, "parentPlacementId": b_pid, "rank": "z"}, 400)
        assert client.get("/api/workspace").json() == snapshot
        command(client, {"op": "createMirror", "nodeId": a_node, "parentPlacementId": a_pid, "rank": "z"}, 400)
        assert client.get("/api/workspace").json() == snapshot

        mirror = command(client, {
            "op": "createMirror", "nodeId": a_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })["snapshot"]
        mirror_a_pid = next(p["id"] for p in placements_for_node(mirror, a_node) if p["id"] != a_pid)
        command(client, {"op": "movePlacement", "placementId": mirror_a_pid, "parentPlacementId": b_pid, "rank": "z"}, 400)
        assert client.get("/api/workspace").json() == mirror
        command(client, {"op": "createMirror", "nodeId": b_node, "parentPlacementId": mirror_a_pid, "rank": "z"})
        after_valid_mirror = client.get("/api/workspace").json()
        command(client, {"op": "movePlacement", "placementId": mirror_a_pid, "parentPlacementId": b_pid, "rank": "z"}, 400)
        assert client.get("/api/workspace").json() == after_valid_mirror
        validate_graph(workspace_db(tmp_path))


def test_root_is_protected(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        snapshot = client.get("/api/workspace").json()
        for payload in [
            {"op": "movePlacement", "placementId": ROOT_ID, "parentPlacementId": ROOT_ID, "rank": "z"},
            {"op": "deletePlacement", "placementId": ROOT_ID},
            {"op": "deletePlacement", "placementId": ROOT_ID, "mode": "allMirrors"},
            {"op": "detachMirror", "placementId": ROOT_ID},
        ]:
            command(client, payload, 400)
            assert client.get("/api/workspace").json() == snapshot
        for payload in [
            {"op": "movePlacement", "placementId": "missing", "parentPlacementId": ROOT_ID, "rank": "z"},
            {"op": "deletePlacement", "placementId": "missing"},
            {"op": "detachMirror", "placementId": "missing"},
            {"op": "setCollapsed", "placementId": "missing", "value": True},
        ]:
            command(client, payload, 400)
            assert client.get("/api/workspace").json() == snapshot


def test_rank_collisions_produce_distinct_valid_ascii_ranks(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{"key": "parent", "text": "Parent"}])
        parent_pid = ids["placementIds"]["parent"]
        for _ in range(5):
            command(client, {
                "op": "createPlacement",
                "parentPlacementId": parent_pid,
                "rank": "a",
                "text": "child",
            })
        snapshot = client.get("/api/workspace").json()
        ranks = [p["rank"] for p in children_of(snapshot, parent_pid)]
        assert len(ranks) == 5
        assert len(set(ranks)) == 5
        assert all(r and all(33 <= ord(c) <= 126 for c in r) for r in ranks)
        assert ranks[0] == "a"
        assert ranks == sorted(ranks)
        assert all(e["rank"] in ranks for e in edges_of(snapshot, ids["nodeIds"]["parent"]))

        before = client.get("/api/workspace").json()
        for bad_rank in ["", "a b", "é", 7]:
            payload = {
                "op": "createPlacement",
                "parentPlacementId": parent_pid,
                "rank": bad_rank,
                "text": "bad",
            }
            response = client.post("/api/commands", json=payload)
            assert response.status_code == 400
        assert client.get("/api/workspace").json() == before

        moving = children_of(before, parent_pid)[1]["id"]
        moved = command(client, {
            "op": "movePlacement",
            "placementId": moving,
            "parentPlacementId": parent_pid,
            "rank": "a",
        })["snapshot"]
        moved_ranks = [p["rank"] for p in children_of(moved, parent_pid)]
        assert len(set(moved_ranks)) == len(moved_ranks) == 5
        validate_graph(workspace_db(tmp_path))


def test_ascii_lexicographic_variable_length_ranks_order(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        requested = ["b", "A", "a", "a0", "a1", "aa", "B", "0", "z0", "z"]
        for rank in requested:
            command(client, {
                "op": "createPlacement",
                "parentPlacementId": ROOT_ID,
                "rank": rank,
                "text": rank,
            })
        snapshot = client.get("/api/workspace").json()
        root_children = children_of(snapshot, ROOT_ID)
        assert [p["rank"] for p in root_children] == sorted(requested)
        validate_graph(workspace_db(tmp_path))


def test_seed_ordered_ten_thousand_siblings(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        nodes = [{"key": f"k{i}", "text": str(i)} for i in range(10_000)]
        response = client.post("/api/test/seed", json={"nodes": nodes})
        assert response.is_success, response.text
        response_body = response.json()
        assert len(response_body["placementIds"]) == 10_000
        workspace = client.get("/api/workspace").json()
        root_children = children_of(workspace, ROOT_ID)
        assert len(root_children) == 10_000
        ranks = [p["rank"] for p in root_children]
        assert len(set(ranks)) == 10_000
        assert ranks == sorted(ranks)
        assert all(r and all(33 <= ord(c) <= 126 for c in r) for r in ranks)
        assert root_children[0]["nodeId"] == response_body["nodeIds"]["k0"]
        assert root_children[-1]["nodeId"] == response_body["nodeIds"]["k9999"]


def test_delete_location_and_all_mirrors_keep_shared_graph_consistent(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [
            {"key": "other", "text": "Other"},
            {"key": "a", "text": "A", "children": [
                {"key": "b", "text": "B", "children": [{"key": "c", "text": "C"}]}
            ]},
        ])
        a_pid = ids["placementIds"]["a"]
        a_node = ids["nodeIds"]["a"]
        b_pid = ids["placementIds"]["b"]
        b_node = ids["nodeIds"]["b"]
        mirror_a = command(client, {
            "op": "createMirror", "nodeId": a_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })
        snapshot = mirror_a["snapshot"]
        mirror_a_pid = next(p["id"] for p in placements_for_node(snapshot, a_node) if p["id"] != a_pid)
        mirror_b_pid = children_of(snapshot, mirror_a_pid)[0]["id"]
        assert mirror_b_pid != b_pid

        deleted = command(client, {"op": "deletePlacement", "placementId": mirror_a_pid})["snapshot"]
        assert all(p["id"] != mirror_a_pid and p["id"] != mirror_b_pid for p in deleted["placements"])
        assert placement(deleted, a_pid)["nodeId"] == a_node
        assert placement(deleted, b_pid)["nodeId"] == b_node
        assert any(e["parentNodeId"] == a_node and e["childNodeId"] == b_node for e in deleted["edges"])
        validate_graph(workspace_db(tmp_path))

        mirror_b = command(client, {
            "op": "createMirror", "nodeId": b_node,
            "parentPlacementId": ROOT_ID, "rank": "y",
        })["snapshot"]
        independent_b_pid = next(p["id"] for p in placements_for_node(mirror_b, b_node) if p["id"] != b_pid)
        removed = command(client, {
            "op": "deletePlacement", "placementId": a_pid, "mode": "allMirrors",
        })["snapshot"]
        remaining_nodes = {n["id"] for n in removed["nodes"]}
        assert a_node not in remaining_nodes
        assert b_node not in remaining_nodes
        assert ids["nodeIds"]["c"] not in remaining_nodes
        assert ids["nodeIds"]["other"] in remaining_nodes
        assert all(p["nodeId"] not in {a_node, b_node, ids["nodeIds"]["c"]} for p in removed["placements"])
        assert not any(p["id"] == independent_b_pid for p in removed["placements"])
        assert all(e["parentNodeId"] not in {a_node, b_node} for e in removed["edges"])
        validate_graph(workspace_db(tmp_path))

        before = client.get("/api/workspace").json()
        command(client, {"op": "deletePlacement", "placementId": a_pid, "mode": "nope"}, 400)
        assert client.get("/api/workspace").json() == before


def test_delete_location_of_logical_edge_is_occurrence_local_and_removes_last_edge(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{
            "key": "a", "text": "A", "children": [
                {"key": "b", "text": "B", "children": [{"key": "c", "text": "C"}]}
            ]
        }])
        a_pid = ids["placementIds"]["a"]
        b_pid = ids["placementIds"]["b"]
        b_node = ids["nodeIds"]["b"]
        c_node = ids["nodeIds"]["c"]
        a_node = ids["nodeIds"]["a"]
        mirror = command(client, {
            "op": "createMirror", "nodeId": a_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })["snapshot"]
        mirror_a_pid = next(p["id"] for p in placements_for_node(mirror, a_node) if p["id"] != a_pid)
        mirror_b_pid = children_of(mirror, mirror_a_pid)[0]["id"]
        assert mirror_b_pid != b_pid
        deleted = command(client, {"op": "deletePlacement", "placementId": b_pid})["snapshot"]
        assert len(children_of(deleted, a_pid)) == 0
        remaining_mirror_children = children_of(deleted, mirror_a_pid)
        assert len(remaining_mirror_children) == 1
        assert remaining_mirror_children[0]["id"] == mirror_b_pid
        assert remaining_mirror_children[0]["nodeId"] == b_node
        assert any(e["parentNodeId"] == a_node and e["childNodeId"] == b_node for e in deleted["edges"])
        remaining = {n["id"] for n in deleted["nodes"]}
        assert {b_node, c_node, a_node} <= remaining
        validate_graph(workspace_db(tmp_path))

        removed_last = command(client, {"op": "deletePlacement", "placementId": mirror_b_pid})["snapshot"]
        assert len(children_of(removed_last, mirror_a_pid)) == 0
        assert not any(e["parentNodeId"] == a_node and e["childNodeId"] == b_node for e in removed_last["edges"])
        remaining = {n["id"] for n in removed_last["nodes"]}
        assert b_node not in remaining
        assert c_node not in remaining
        assert a_node in remaining
        validate_graph(workspace_db(tmp_path))


def test_detach_mirror_deep_copies_subtree_and_preserves_placement_state(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{
            "key": "source", "text": "Source", "children": [
                {"key": "child", "text": "Child", "collapsed": True, "children": [
                    {"key": "grand", "text": "Grand"}
                ]}
            ]
        }])
        source_pid = ids["placementIds"]["source"]
        source_node = ids["nodeIds"]["source"]
        mirror = command(client, {
            "op": "createMirror", "nodeId": source_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })["snapshot"]
        mirror_pid = next(p["id"] for p in placements_for_node(mirror, source_node) if p["id"] != source_pid)
        mirror_child_pid = children_of(mirror, mirror_pid)[0]["id"]
        mirror_grand_pid = children_of(mirror, mirror_child_pid)[0]["id"]
        original_source_children = children_of(mirror, source_pid)
        original_child = original_source_children[0]
        original_grand = children_of(mirror, original_child["id"])[0]

        detached = command(client, {"op": "detachMirror", "placementId": mirror_pid})
        snapshot = detached["snapshot"]
        detached_placement = placement(snapshot, mirror_pid)
        clone_root = detached_placement["nodeId"]
        assert detached_placement["kind"] == "mirror"
        assert detached_placement["parentPlacementId"] == ROOT_ID
        assert clone_root != source_node
        nodes = {n["id"]: n for n in snapshot["nodes"]}
        assert nodes[clone_root]["text"]["text"] == "Source"
        clone_child_placement = children_of(snapshot, mirror_pid)[0]
        assert clone_child_placement["id"] == mirror_child_pid
        assert clone_child_placement["collapsed"] is False
        clone_child = clone_child_placement["nodeId"]
        assert clone_child != ids["nodeIds"]["child"]
        assert nodes[clone_child]["text"]["text"] == "Child"
        clone_grand_placement = children_of(snapshot, mirror_child_pid)[0]
        assert clone_grand_placement["id"] == mirror_grand_pid
        clone_grand = clone_grand_placement["nodeId"]
        assert clone_grand != ids["nodeIds"]["grand"]
        assert nodes[clone_grand]["text"]["text"] == "Grand"
        assert placement(snapshot, source_pid)["nodeId"] == source_node
        assert children_of(snapshot, source_pid)[0]["id"] == original_child["id"]
        assert children_of(snapshot, original_child["id"])[0]["id"] == original_grand["id"]
        assert nodes[source_node]["text"]["text"] == "Source"
        validate_graph(workspace_db(tmp_path))

        command(client, {
            "op": "editText", "nodeId": source_node,
            "text": {"text": "Changed source", "marks": []},
        })
        after_source_edit = client.get("/api/workspace").json()
        nodes = {n["id"]: n for n in after_source_edit["nodes"]}
        assert nodes[source_node]["text"]["text"] == "Changed source"
        assert nodes[clone_root]["text"]["text"] == "Source"
        command(client, {
            "op": "editText", "nodeId": clone_child,
            "text": {"text": "Changed clone child", "marks": []},
        })
        after_clone_edit = client.get("/api/workspace").json()
        nodes = {n["id"]: n for n in after_clone_edit["nodes"]}
        assert nodes[clone_child]["text"]["text"] == "Changed clone child"
        assert nodes[ids["nodeIds"]["child"]]["text"]["text"] == "Child"

        added = command(client, {
            "op": "createPlacement",
            "parentPlacementId": mirror_child_pid,
            "rank": "z",
            "text": "Clone-only child",
        })["snapshot"]
        clone_children = children_of(added, mirror_child_pid)
        assert len(clone_children) == 2
        assert len(children_of(added, original_child["id"])) == 1
        validate_graph(workspace_db(tmp_path))


def test_detach_original_leaves_linked_mirror_on_original_node(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{"key": "source", "text": "Source"}])
        source_pid = ids["placementIds"]["source"]
        source_node = ids["nodeIds"]["source"]
        mirror = command(client, {
            "op": "createMirror", "nodeId": source_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })["snapshot"]
        mirror_pid = next(p["id"] for p in placements_for_node(mirror, source_node) if p["id"] != source_pid)
        detached = command(client, {"op": "detachMirror", "placementId": source_pid})["snapshot"]
        assert placement(detached, mirror_pid)["nodeId"] == source_node
        assert placement(detached, source_pid)["nodeId"] != source_node
        validate_graph(workspace_db(tmp_path))


def test_legacy_m1_schema_migrates_transactionally_and_idempotently(tmp_path):
    path = tmp_path / "legacy.sqlite3"
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE nodes (
            id TEXT PRIMARY KEY,
            text TEXT NOT NULL,
            data TEXT NOT NULL
        );
        CREATE TABLE placements (
            id TEXT PRIMARY KEY,
            parent_node_id TEXT,
            node_id TEXT NOT NULL REFERENCES nodes(id),
            rank TEXT NOT NULL,
            is_collapsed INTEGER NOT NULL DEFAULT 0,
            UNIQUE(parent_node_id, node_id)
        );
        CREATE INDEX placements_parent_rank ON placements(parent_node_id, rank);
        CREATE TABLE workspace (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
    """)
    legacy_nodes = [
        ("m", "Top", json.dumps({
            "done": True,
            "note": "Legacy note",
            "layoutMode": "board",
            "createdAt": "2020-01-01T00:00:00+00:00",
            "updatedAt": "2020-01-02T00:00:00+00:00",
        })),
        ("a", "Child", json.dumps({"star": True})),
        ("b", "Grand", "{}"),
        ("inbox", "Inbox", "{}"),
    ]
    db.executemany("INSERT INTO nodes VALUES (?, ?, ?)", legacy_nodes)
    legacy_placements = [
        ("old-top", None, "m", "a1", 1),
        ("old-child", "m", "a", "a2", 1),
        ("old-grand", "a", "b", "a0", 0),
    ]
    db.executemany("INSERT INTO placements VALUES (?, ?, ?, ?, ?)", legacy_placements)
    db.execute("INSERT INTO workspace VALUES ('inbox', 'inbox')")
    db.execute("INSERT INTO workspace VALUES ('showDone', '0')")
    db.commit()
    db.close()

    conn = connect_database(path)
    tables = {
        row[0]
        for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
    }
    assert {"nodes", "placements", "child_edges", "workspace", "schema_versions"} <= tables
    assert "placements_parent_rank" not in {
        row[0]
        for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'")
    }
    assert conn.execute("SELECT version FROM schema_versions").fetchone()[0] == 2
    nodes = {row["id"]: dict(row) for row in conn.execute("SELECT * FROM nodes")}
    assert set(nodes) == {"m", "a", "b", "inbox"}
    assert json.loads(nodes["m"]["text_json"])["text"] == "Top"
    assert json.loads(nodes["m"]["note_json"])["text"] == "Legacy note"
    assert json.loads(nodes["m"]["note_json"]) == {"text": "Legacy note", "marks": []}
    assert nodes["m"]["layout_mode"] == "board"
    assert nodes["m"]["completed_at"] is not None
    assert nodes["m"]["created_at"] == "2020-01-01T00:00:00+00:00"
    assert nodes["m"]["updated_at"] == "2020-01-02T00:00:00+00:00"
    assert json.loads(nodes["a"]["note_json"]) == {"text": "", "marks": []}
    assert json.loads(nodes["a"]["text_json"]) == {"text": "Child", "marks": []}

    placements = [dict(row) for row in conn.execute("SELECT * FROM placements")]
    old_ids = {row[0] for row in legacy_placements}
    assert not ({p["id"] for p in placements} & old_ids)
    root = next(p for p in placements if p["id"] == ROOT_ID)
    assert root["kind"] == "root"
    top = next(p for p in placements if p["node_id"] == "m")
    assert top["kind"] == "mirror" and top["parent_placement_id"] == ROOT_ID
    assert top["rank"] == "a1" and top["is_collapsed"] == 1
    child_placement = next(p for p in placements if p["node_id"] == "a")
    assert child_placement["parent_placement_id"] == top["id"]
    assert child_placement["kind"] == "edge"
    assert child_placement["rank"] == "a2"
    assert child_placement["is_collapsed"] == 1
    grand_placement = next(p for p in placements if p["node_id"] == "b")
    assert grand_placement["parent_placement_id"] == child_placement["id"]
    assert grand_placement["kind"] == "edge"
    assert grand_placement["rank"] == "a0"
    edges = {row["child_node_id"]: dict(row) for row in conn.execute("SELECT * FROM child_edges")}
    assert edges["a"]["parent_node_id"] == "m"
    assert edges["b"]["parent_node_id"] == "a"
    assert edges["a"]["rank"] == "a2"
    assert edges["b"]["rank"] == "a0"
    validate_graph(conn)

    first_snapshot = [dict(row) for row in conn.execute("SELECT * FROM placements ORDER BY id")]
    first_nodes = [dict(row) for row in conn.execute("SELECT * FROM nodes ORDER BY id")]
    conn.close()

    again = connect_database(path)
    assert [dict(row) for row in again.execute("SELECT * FROM placements ORDER BY id")] == first_snapshot
    assert [dict(row) for row in again.execute("SELECT * FROM nodes ORDER BY id")] == first_nodes
    assert again.execute("SELECT COUNT(*) FROM schema_versions WHERE version = 2").fetchone()[0] == 1
    again.close()


def test_failed_legacy_migration_rolls_back_complete_database(monkeypatch, tmp_path):
    path = tmp_path / "rollback.sqlite3"
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE nodes (id TEXT PRIMARY KEY, text TEXT NOT NULL, data TEXT NOT NULL);
        CREATE TABLE placements (
            id TEXT PRIMARY KEY, parent_node_id TEXT,
            node_id TEXT NOT NULL REFERENCES nodes(id),
            rank TEXT NOT NULL, is_collapsed INTEGER NOT NULL DEFAULT 0,
            UNIQUE(parent_node_id, node_id)
        );
        CREATE TABLE workspace (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    """)
    db.executemany("INSERT INTO nodes VALUES (?, ?, ?)", [
        ("parent", "Parent", "{}"),
        ("child", "Child", "{}"),
    ])
    db.execute("INSERT INTO placements VALUES ('p', NULL, 'parent', 'a0', 0)")
    db.execute("INSERT INTO placements VALUES ('c', 'parent', 'child', 'a0', 1)")
    db.commit()
    db.close()

    def fail_after_writes(db):
        raise RuntimeError("simulated migration failure")

    monkeypatch.setattr(migration, "validate_graph", fail_after_writes)
    with pytest.raises(RuntimeError, match="simulated migration failure"):
        connect_database(path)

    check = sqlite3.connect(path)
    tables = {row[0] for row in check.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert tables == {"nodes", "placements", "workspace"}
    assert check.execute("SELECT id, text, data FROM nodes ORDER BY id").fetchall() == [
        ("child", "Child", "{}"),
        ("parent", "Parent", "{}"),
    ]
    assert check.execute(
        "SELECT id, parent_node_id, node_id, rank, is_collapsed FROM placements ORDER BY id"
    ).fetchall() == [
        ("c", "parent", "child", "a0", 1),
        ("p", None, "parent", "a0", 0),
    ]
    check.close()

    monkeypatch.undo()
    migrated = connect_database(path)
    assert migrated.execute("SELECT version FROM schema_versions").fetchone()[0] == 2
    migrated.close()


def test_legacy_cycle_fails_without_destroying_original_data(tmp_path):
    path = tmp_path / "cycle.sqlite3"
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE nodes (id TEXT PRIMARY KEY, text TEXT NOT NULL, data TEXT NOT NULL);
        CREATE TABLE placements (
            id TEXT PRIMARY KEY, parent_node_id TEXT,
            node_id TEXT NOT NULL REFERENCES nodes(id),
            rank TEXT NOT NULL, is_collapsed INTEGER NOT NULL DEFAULT 0,
            UNIQUE(parent_node_id, node_id)
        );
        CREATE TABLE workspace (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    """)
    db.execute("INSERT INTO nodes VALUES ('a', 'A', '{}')")
    db.execute("INSERT INTO nodes VALUES ('b', 'B', '{}')")
    db.execute("INSERT INTO placements VALUES ('a', 'b', 'a', 'a0', 0)")
    db.execute("INSERT INTO placements VALUES ('b', 'a', 'b', 'a0', 0)")
    db.commit()
    db.close()
    with pytest.raises(RuntimeError, match="cycle"):
        connect_database(path)
    check = sqlite3.connect(path)
    assert {row[0] for row in check.execute("SELECT name FROM sqlite_master WHERE type = 'table'")} == {
        "nodes", "placements", "workspace"
    }
    assert check.execute("SELECT COUNT(*) FROM placements").fetchone()[0] == 2
    check.close()


def test_migration_preserves_existing_v2_fields_without_schema_version_marker(tmp_path):
    path = tmp_path / "v2.sqlite3"
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    for statement in SCHEMA_STATEMENTS:
        if "schema_versions" in statement:
            continue
        db.execute(statement)
    ts = "2024-01-01T00:00:00+00:00"
    db.execute(
        "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, "
        "is_collapsed, created_at, updated_at) VALUES (?, NULL, NULL, NULL, 'root', 'a', 0, ?, ?)",
        (ROOT_ID, ts, ts),
    )
    db.execute("INSERT INTO workspace(singleton, root_placement_id) VALUES (1, ?)", (ROOT_ID,))
    db.execute(
        "INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            "node",
            json.dumps({"text": "Keep", "marks": [{"kind": "bold", "start": 0, "end": 4}]}),
            json.dumps({"text": "Note", "marks": []}),
            "2024-02-02",
            "board",
            ts,
            ts,
        ),
    )
    db.execute(
        "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, "
        "is_collapsed, created_at, updated_at) VALUES ('placement', ?, 'node', NULL, 'mirror', 'a0', 1, ?, ?)",
        (ROOT_ID, ts, ts),
    )
    db.commit()
    db.close()
    migrated = connect_database(path)
    node = dict(migrated.execute("SELECT * FROM nodes WHERE id = 'node'").fetchone())
    assert json.loads(node["text_json"]) == {
        "text": "Keep",
        "marks": [{"kind": "bold", "start": 0, "end": 4}],
    }
    assert json.loads(node["note_json"]) == {"text": "Note", "marks": []}
    assert node["completed_at"] == "2024-02-02"
    assert node["layout_mode"] == "board"
    placement_row = dict(migrated.execute("SELECT * FROM placements WHERE id = 'placement'").fetchone())
    assert placement_row["is_collapsed"] == 1
    assert placement_row["kind"] == "mirror"
    assert migrated.execute("SELECT version FROM schema_versions WHERE version = 2").fetchone()[0] == 2
    migrated.close()


def test_clean_database_migration_is_idempotent_and_protects_root(tmp_path):
    path = tmp_path / "clean.sqlite3"
    first = connect_database(path)
    assert first.execute("SELECT version FROM schema_versions").fetchone()[0] == 2
    root_rows = [dict(row) for row in first.execute("SELECT * FROM placements")]
    assert len(root_rows) == 1
    assert root_rows[0]["id"] == ROOT_ID
    assert root_rows[0]["kind"] == "root"
    assert root_rows[0]["parent_placement_id"] is None
    assert root_rows[0]["node_id"] is None
    workspace = dict(first.execute("SELECT * FROM workspace").fetchone())
    assert workspace == {"singleton": 1, "root_placement_id": ROOT_ID}
    assert first.execute("SELECT COUNT(*) FROM history_state").fetchone()[0] == 1
    validate_graph(first)
    first.close()

    second = connect_database(path)
    assert [dict(row) for row in second.execute("SELECT * FROM placements")] == root_rows
    assert second.execute("SELECT COUNT(*) FROM schema_versions").fetchone()[0] == 1
    second.close()


def test_detach_edge_placement_replaces_only_clicked_occurrence_with_clone(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = seed(client, [{
            "key": "parent", "text": "Parent", "children": [
                {"key": "child", "text": "Child", "children": [{"key": "grand", "text": "Grand"}]}
            ]
        }])
        parent_pid = ids["placementIds"]["parent"]
        child_pid = ids["placementIds"]["child"]
        child_node = ids["nodeIds"]["child"]
        grand_pid = ids["placementIds"]["grand"]
        grand_node = ids["nodeIds"]["grand"]
        mirror = command(client, {
            "op": "createMirror", "nodeId": child_node,
            "parentPlacementId": ROOT_ID, "rank": "z",
        })["snapshot"]
        mirror_child_pid = next(
            p["id"] for p in placements_for_node(mirror, child_node) if p["id"] != child_pid
        )
        detached = command(client, {"op": "detachMirror", "placementId": child_pid})["snapshot"]
        clicked = placement(detached, child_pid)
        assert clicked["kind"] == "mirror"
        assert clicked["childEdgeId"] is None
        assert clicked["nodeId"] != child_node
        assert clicked["parentPlacementId"] == parent_pid
        assert placement(detached, grand_pid)["parentPlacementId"] == child_pid
        assert placement(detached, mirror_child_pid)["nodeId"] == child_node
        assert children_of(detached, mirror_child_pid)[0]["nodeId"] == grand_node
        assert children_of(detached, child_pid)[0]["nodeId"] != grand_node
        validate_graph(workspace_db(tmp_path))
