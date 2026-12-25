"""Delta history correctness and 50k-node scale performance tests."""

from __future__ import annotations

import importlib
import json
import sqlite3
import time
from pathlib import Path

from fastapi.testclient import TestClient

from backend.graph import ROOT_ID, now


def open_client(monkeypatch, tmp_path: Path, name: str = "delta.sqlite3") -> tuple[TestClient, Path]:
    db_path = tmp_path / name
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOOMTREE_DB", str(db_path))
    import backend.app as backend_app

    importlib.reload(backend_app)
    return TestClient(backend_app.app), db_path


def apply_client_delta(workspace: dict, delta: dict) -> dict:
    def apply_list(items: list[dict], upsert: list[dict], delete: list[str]) -> list[dict]:
        delete_set = set(delete)
        upsert_map = {item["id"]: item for item in upsert}
        out = []
        for item in items:
            if item["id"] in delete_set:
                continue
            if item["id"] in upsert_map:
                out.append(upsert_map.pop(item["id"]))
            else:
                out.append(item)
        out.extend(upsert_map.values())
        return out

    return {
        "version": workspace["version"],
        "rootPlacementId": workspace["rootPlacementId"],
        "nodes": apply_list(workspace["nodes"], delta["nodes"]["upsert"], delta["nodes"]["delete"]),
        "placements": apply_list(
            workspace["placements"], delta["placements"]["upsert"], delta["placements"]["delete"]
        ),
        "edges": apply_list(workspace["edges"], delta["edges"]["upsert"], delta["edges"]["delete"]),
    }


def normalize_workspace(ws: dict) -> dict:
    return {
        "version": ws["version"],
        "rootPlacementId": ws["rootPlacementId"],
        "nodes": sorted(ws["nodes"], key=lambda n: n["id"]),
        "placements": sorted(
            ws["placements"],
            key=lambda p: (p["parentPlacementId"] or "", p["rank"], p["id"]),
        ),
        "edges": sorted(
            ws["edges"],
            key=lambda e: (e["parentNodeId"], e["rank"], e["id"]),
        ),
    }


def test_delta_mode_matches_server_workspace_across_all_commands_and_undo_redo(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "all_ops.sqlite3")
    headers = {"X-LoomTree-Response": "delta"}
    with client:
        seed = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {
                        "key": "a",
                        "text": "Alpha",
                        "children": [{"key": "a1", "text": "Child A1"}],
                    },
                    {"key": "b", "text": "Beta"},
                    {"key": "c", "text": "Gamma"},
                ]
            },
        ).json()
        pids = seed["placementIds"]
        nids = seed["nodeIds"]

        local_ws = client.get("/api/workspace").json()
        snapshots_before: list[dict] = [normalize_workspace(local_ws)]

        def run(cmd: dict) -> dict:
            nonlocal local_ws
            resp = client.post("/api/commands", json=cmd, headers=headers)
            assert resp.status_code == 200, resp.text
            body = resp.json()
            assert "delta" in body and "snapshot" not in body
            local_ws = apply_client_delta(local_ws, body["delta"])
            server_ws = client.get("/api/workspace").json()
            assert normalize_workspace(local_ws) == normalize_workspace(server_ws)
            snapshots_before.append(normalize_workspace(server_ws))
            return body

        # 1. editText (with backlink to Beta)
        run({
            "op": "editText",
            "nodeId": nids["a"],
            "placementId": pids["a"],
            "text": {"text": "Alpha links [[Beta]]", "marks": []},
        })
        assert len(client.get(f"/api/nodes/{nids['b']}/backlinks").json()) == 1

        # 2. editNote
        run({
            "op": "editNote",
            "nodeId": nids["a"],
            "placementId": pids["a"],
            "note": {"text": "Some note", "marks": []},
        })

        # 3. toggleCompleted
        run({"op": "toggleCompleted", "nodeId": nids["b"]})

        # 4. setLayoutMode
        run({"op": "setLayoutMode", "nodeId": nids["a"], "layoutMode": "board"})

        # 5. setCollapsed
        run({"op": "setCollapsed", "placementId": pids["a"], "value": True})

        # 6. createPlacement
        created = run({
            "op": "createPlacement",
            "parentPlacementId": pids["b"],
            "rank": "m",
            "text": {"text": "Created under Beta", "marks": []},
        })
        created_pid = created["cursor"]["placementId"]

        # 7. splitPlacement
        split = run({
            "op": "splitPlacement",
            "placementId": created_pid,
            "offset": 7,
            "parentPlacementId": pids["b"],
            "rank": "n",
        })
        split_pid = split["cursor"]["placementId"]

        # 8. createMirror of Alpha under Gamma
        run({
            "op": "createMirror",
            "nodeId": nids["a"],
            "parentPlacementId": pids["c"],
            "rank": "m",
        })
        mirror_pid = next(
            p["id"]
            for p in local_ws["placements"]
            if p["nodeId"] == nids["a"] and p["parentPlacementId"] == pids["c"]
        )

        # 9. movePlacement (move split child under Alpha — materializes under mirror too!)
        run({
            "op": "movePlacement",
            "placementId": split_pid,
            "parentPlacementId": pids["a"],
            "rank": "z",
        })

        # 10. detachMirror
        run({"op": "detachMirror", "placementId": mirror_pid})

        # 11. deletePlacement (location)
        run({"op": "deletePlacement", "placementId": mirror_pid, "mode": "location"})

        # 12. deletePlacement (allMirrors)
        run({"op": "deletePlacement", "placementId": pids["b"], "mode": "allMirrors"})

        # Verify every operation stored delta format (not full snapshot)
        with sqlite3.connect(db_path) as db:
            for (fwd, inv) in db.execute("SELECT forward_ops_json, inverse_ops_json FROM operations"):
                assert json.loads(fwd).get("format") == "delta"
                assert json.loads(inv).get("format") == "delta"

        # Undo ALL 12 operations step-by-step in delta mode and verify exact parity!
        for expected in reversed(snapshots_before[:-1]):
            resp = client.post("/api/history/undo", headers=headers)
            assert resp.status_code == 200, resp.text
            body = resp.json()
            assert "delta" in body and "snapshot" not in body
            local_ws = apply_client_delta(local_ws, body["delta"])
            server_ws = client.get("/api/workspace").json()
            assert normalize_workspace(local_ws) == normalize_workspace(server_ws)
            assert normalize_workspace(server_ws) == expected

        # Backlink should be gone after full undo
        assert client.get(f"/api/nodes/{nids['b']}/backlinks").json() == []

        # Redo ALL 12 operations step-by-step in delta mode and verify exact parity!
        for expected in snapshots_before[1:]:
            resp = client.post("/api/history/redo", headers=headers)
            assert resp.status_code == 200, resp.text
            body = resp.json()
            assert "delta" in body and "snapshot" not in body
            local_ws = apply_client_delta(local_ws, body["delta"])
            server_ws = client.get("/api/workspace").json()
            assert normalize_workspace(local_ws) == normalize_workspace(server_ws)
            assert normalize_workspace(server_ws) == expected


def test_50k_nodes_edit_undo_and_db_growth_stay_O_of_affected(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "scale50k.sqlite3")
    headers = {"X-LoomTree-Response": "delta"}
    with client:
        # Ensure schema initialized, then bulk-insert 50,100 nodes (100 folders x 500 children)
        assert client.get("/api/workspace").status_code == 200
        ts = now()
        with sqlite3.connect(db_path) as db:
            db.execute("PRAGMA foreign_keys = ON")
            nodes = []
            edges = []
            placements = []
            for i in range(100):
                nid = f"folder-{i}"
                pid = f"p-folder-{i}"
                rank = f"a{i:06d}"
                nodes.append((
                    nid,
                    json.dumps({"text": f"Folder {i}", "marks": []}),
                    '{"text":"","marks":[]}',
                    None,
                    "list",
                    ts,
                    ts,
                ))
                placements.append((pid, ROOT_ID, nid, None, "mirror", rank, 1, ts, ts))
                for j in range(500):
                    cid = f"node-{i}-{j}"
                    eid = f"edge-{i}-{j}"
                    cpid = f"p-{i}-{j}"
                    crank = f"a{j:06d}"
                    nodes.append((
                        cid,
                        json.dumps({"text": f"Item {i}-{j} #work", "marks": []}),
                        '{"text":"","marks":[]}',
                        None,
                        "list",
                        ts,
                        ts,
                    ))
                    edges.append((eid, nid, cid, crank, ts, ts))
                    placements.append((cpid, pid, cid, eid, "edge", crank, 0, ts, ts))
            db.executemany(
                "INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                nodes,
            )
            db.executemany(
                "INSERT INTO child_edges(id, parent_node_id, child_node_id, rank, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                edges,
            )
            db.executemany(
                "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, "
                "is_collapsed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                placements,
            )
            db.commit()

        size_before = db_path.stat().st_size

        # 1. Single editText must store a tiny delta (not a full 20MB DB snapshot) and be fast.
        t0 = time.perf_counter()
        resp = client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": "node-0-0",
                "placementId": "p-0-0",
                "text": {"text": "Item 0-0 edited [[Folder 42]]", "marks": []},
                "cursor": {"placementId": "p-0-0", "start": 29, "end": 29},
            },
            headers=headers,
        )
        edit_ms = (time.perf_counter() - t0) * 1000
        assert resp.status_code == 200
        assert len(resp.content) < 2048
        assert edit_ms < 250, f"editText with backlink took {edit_ms:.1f}ms on 50k nodes"

        # Backlink to Folder 42 was indexed via expression index.
        links = client.get("/api/nodes/folder-42/backlinks").json()
        assert [link["source_node_id"] for link in links] == ["node-0-0"]

        # 2. Verify operations table payload is tiny (~500 bytes, not ~20MB!).
        with sqlite3.connect(db_path) as db:
            fwd_len, inv_len = db.execute(
                "SELECT length(forward_ops_json), length(inverse_ops_json) FROM operations"
            ).fetchone()
        assert fwd_len < 2048, f"forward_ops_json was {fwd_len} bytes"
        assert inv_len < 2048, f"inverse_ops_json was {inv_len} bytes"

        # 3. Structural split + delete + undo must also be fast.
        t1 = time.perf_counter()
        split_resp = client.post(
            "/api/commands",
            json={
                "op": "splitPlacement",
                "placementId": "p-0-1",
                "offset": 4,
                "parentPlacementId": "p-folder-0",
                "rank": "a000001m",
            },
            headers=headers,
        )
        split_ms = (time.perf_counter() - t1) * 1000
        assert split_resp.status_code == 200
        assert split_ms < 250, f"splitPlacement took {split_ms:.1f}ms on 50k nodes"
        new_pid = split_resp.json()["cursor"]["placementId"]

        t2 = time.perf_counter()
        del_resp = client.post(
            "/api/commands",
            json={"op": "deletePlacement", "placementId": new_pid, "mode": "location"},
            headers=headers,
        )
        del_ms = (time.perf_counter() - t2) * 1000
        assert del_resp.status_code == 200
        assert del_ms < 250, f"deletePlacement took {del_ms:.1f}ms on 50k nodes"

        t3 = time.perf_counter()
        for _ in range(3):
            undo_resp = client.post("/api/history/undo", headers=headers)
            assert undo_resp.status_code == 200
        undo_ms = (time.perf_counter() - t3) * 1000
        assert undo_ms < 500, f"3 undos took {undo_ms:.1f}ms on 50k nodes"
        assert client.get("/api/nodes/folder-42/backlinks").json() == []

        # 4. 50 distinct edits must NOT explode database size (under 512 KB growth, not 2 GB!).
        for k in range(50):
            r = client.post(
                "/api/commands",
                json={
                    "op": "editText",
                    "nodeId": f"node-1-{k}",
                    "placementId": f"p-1-{k}",
                    "text": {"text": f"Edited item {k}", "marks": []},
                },
                headers=headers,
            )
            assert r.status_code == 200
        size_after = db_path.stat().st_size
        growth_bytes = size_after - size_before
        assert growth_bytes < 512 * 1024, f"50 edits grew DB by {growth_bytes / 1024:.1f} KB"
