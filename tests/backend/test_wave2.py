import runpy
import sqlite3
from xml.etree import ElementTree

import pytest
from fastapi.testclient import TestClient

from backend.backlinks import rebuild_all_backlinks
from backend.graph import validate_graph
from backend.interchange import export_formatted_html, export_markdown


def open_client(monkeypatch, tmp_path, db_name="wave2.sqlite3"):
    db_path = tmp_path / db_name
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOOMTREE_DB", str(db_path))
    app = runpy.run_path("backend/app.py")["app"]
    return TestClient(app), db_path


def _check_graph(db_path):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        validate_graph(conn)
    finally:
        conn.close()


def _children_texts(workspace, parent_placement_id):
    nodes = {n["id"]: n for n in workspace["nodes"]}
    kids = [p for p in workspace["placements"] if p["parentPlacementId"] == parent_placement_id]
    kids.sort(key=lambda p: (p["rank"], p["id"]))
    return [nodes[p["nodeId"]]["text"]["text"] for p in kids]


def _children_placements(workspace, parent_placement_id):
    kids = [p for p in workspace["placements"] if p["parentPlacementId"] == parent_placement_id]
    kids.sort(key=lambda p: (p["rank"], p["id"]))
    return kids


# ---------------------------------------------------------------------------
# 1. GAP-05-03 — duplicatePlacement
# ---------------------------------------------------------------------------


def test_duplicate_placement_deep_clone_position_backlinks_batch_and_undo(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [
            {
                "key": "target",
                "text": "External Target",
            },
            {
                "key": "orig",
                "text": "Project Alpha",
                "children": [
                    {
                        "key": "child1",
                        "text": "Step 1 [[External Target]]",
                        "collapsed": True,
                        "children": [{"key": "grand", "text": "Grandchild"}],
                    },
                    {"key": "child2", "text": "Step 2"},
                ],
            },
            {"key": "after", "text": "After Sibling"},
        ]}).json()
        pids = ids["placementIds"]
        nids = ids["nodeIds"]

        # Enrich original subtree with marks, notes, layoutModes, completion, and internal reference
        assert client.post("/api/commands", json={
            "op": "editText",
            "nodeId": nids["orig"],
            "text": {
                "text": "Project Alpha",
                "marks": [{"kind": "bold", "start": 0, "end": 7}],
            },
        }).is_success
        assert client.post("/api/commands", json={
            "op": "editNote",
            "nodeId": nids["orig"],
            "note": {
                "text": "Important note",
                "marks": [{"kind": "italic", "start": 0, "end": 9}],
            },
        }).is_success
        assert client.post("/api/commands", json={
            "op": "setLayoutMode",
            "nodeId": nids["child2"],
            "layoutMode": "todo",
        }).is_success
        assert client.post("/api/commands", json={
            "op": "toggleCompleted",
            "nodeId": nids["child2"],
        }).is_success
        assert client.post("/api/commands", json={
            "op": "editText",
            "nodeId": nids["child2"],
            "text": {
                "text": "See Step 1",
                "marks": [{"kind": "reference", "start": 4, "end": 10, "target": nids["child1"]}],
            },
        }).is_success

        # Duplicate immediately after orig (between orig and after)
        dup_res = client.post(
            "/api/commands",
            headers={"X-LoomTree-Response": "delta"},
            json={"op": "duplicatePlacement", "placementId": pids["orig"]},
        )
        assert dup_res.status_code == 200, dup_res.text
        dup_pid = dup_res.json()["cursor"]["placementId"]
        assert dup_pid and dup_pid != pids["orig"]
        _check_graph(db_path)

        ws = client.get("/api/workspace").json()
        assert _children_texts(ws, "home") == [
            "External Target",
            "Project Alpha",
            "Project Alpha",
            "After Sibling",
        ]

        nodes_by_id = {n["id"]: n for n in ws["nodes"]}
        dup_placement = next(p for p in ws["placements"] if p["id"] == dup_pid)
        dup_node = nodes_by_id[dup_placement["nodeId"]]
        assert dup_node["id"] != nids["orig"]
        assert dup_node["text"] == {
            "text": "Project Alpha",
            "marks": [{"kind": "bold", "start": 0, "end": 7}],
        }
        assert dup_node["note"] == {
            "text": "Important note",
            "marks": [{"kind": "italic", "start": 0, "end": 9}],
        }

        dup_kids = _children_placements(ws, dup_pid)
        assert len(dup_kids) == 2
        dup_child1_p, dup_child2_p = dup_kids
        assert dup_child1_p["collapsed"] is True
        dup_child1_node = nodes_by_id[dup_child1_p["nodeId"]]
        dup_child2_node = nodes_by_id[dup_child2_p["nodeId"]]
        assert dup_child1_node["id"] != nids["child1"]
        assert dup_child2_node["id"] != nids["child2"]
        assert dup_child2_node["layoutMode"] == "todo"
        assert dup_child2_node["completedAt"] is not None
        # Internal reference inside cloned subtree points to cloned child1 (not original!)
        assert dup_child2_node["text"]["marks"] == [
            {"kind": "reference", "start": 4, "end": 10, "target": dup_child1_node["id"]}
        ]
        # Grandchild cloned too
        dup_grands = _children_placements(ws, dup_child1_p["id"])
        assert len(dup_grands) == 1
        assert nodes_by_id[dup_grands[0]["nodeId"]]["text"]["text"] == "Grandchild"

        # Backlinks rebuilt for cloned nodes (both external target and remapped internal target)
        ext_backlinks = client.get(f"/api/nodes/{nids['target']}/backlinks").json()
        assert {bl["source_node_id"] for bl in ext_backlinks} == {nids["child1"], dup_child1_node["id"]}
        cloned_child1_backlinks = client.get(f"/api/nodes/{dup_child1_node['id']}/backlinks").json()
        assert [bl["source_node_id"] for bl in cloned_child1_backlinks] == [dup_child2_node["id"]]

        # Editing duplicate does NOT mutate original
        assert client.post("/api/commands", json={
            "op": "editText",
            "nodeId": dup_child1_node["id"],
            "text": {"text": "Edited clone", "marks": []},
        }).is_success
        ws_after_edit = client.get("/api/workspace").json()
        orig_child1 = next(n for n in ws_after_edit["nodes"] if n["id"] == nids["child1"])
        assert orig_child1["text"]["text"] == "Step 1 [[External Target]]"

        # Undo edit, then undo duplicatePlacement in one step
        assert client.post("/api/history/undo").is_success
        undo_dup = client.post("/api/history/undo", headers={"X-LoomTree-Response": "delta"})
        assert undo_dup.status_code == 200
        assert undo_dup.json()["cursor"]["placementId"] == pids["orig"]
        _check_graph(db_path)

        ws_undone = client.get("/api/workspace").json()
        assert _children_texts(ws_undone, "home") == [
            "External Target",
            "Project Alpha",
            "After Sibling",
        ]
        assert {bl["source_node_id"] for bl in client.get(f"/api/nodes/{nids['target']}/backlinks").json()} == {
            nids["child1"]
        }

        # Redo restores duplicate and backlinks
        assert client.post("/api/history/redo").is_success
        _check_graph(db_path)
        ws_redone = client.get("/api/workspace").json()
        assert _children_texts(ws_redone, "home") == [
            "External Target",
            "Project Alpha",
            "Project Alpha",
            "After Sibling",
        ]
        assert len(client.get(f"/api/nodes/{nids['target']}/backlinks").json()) == 2

        # Duplicate with explicit parentPlacementId + rank inside a batch command
        batch_res = client.post("/api/commands", json={
            "op": "batch",
            "commands": [
                {
                    "op": "duplicatePlacement",
                    "placementId": pids["after"],
                    "parentPlacementId": pids["target"],
                    "rank": "m",
                },
                {
                    "op": "duplicatePlacement",
                    "placementId": pids["after"],
                    "parentPlacementId": pids["target"],
                    "rank": "n",
                },
            ],
        })
        assert batch_res.status_code == 200, batch_res.text
        _check_graph(db_path)
        ws_batch = client.get("/api/workspace").json()
        assert _children_texts(ws_batch, pids["target"]) == ["After Sibling", "After Sibling"]

        # Single undo reverts the whole batch duplicate
        assert client.post("/api/history/undo").is_success
        assert _children_texts(client.get("/api/workspace").json(), pids["target"]) == []

        # Cannot duplicate root placement
        assert client.post("/api/commands", json={
            "op": "duplicatePlacement", "placementId": "home",
        }).status_code == 400


# ---------------------------------------------------------------------------
# 2. GAP-06-01 & GAP-06-03 — instantiateTemplate
# ---------------------------------------------------------------------------


def test_instantiate_template_strips_tag_expands_all_variables_preserves_marks_and_undo(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        assert client.put("/api/settings", json={
            "userName": "Alice Chen",
            "userEmail": "alice@example.com",
        }).is_success

        ids = client.post("/api/test/seed", json={"nodes": [
            {"key": "ref_target", "text": "Sprint Goals"},
            {
                "key": "tpl",
                "text": "🏕 Standup {{ today }} #Template",
                "collapsed": True,
                "children": [
                    {"key": "c1", "text": "Owner: {{user_mention}} ({{user_initials}})"},
                    {"key": "c2", "text": "Contact: {{user_name}} <{{user_email}}> {{unknown}}"},
                    {"key": "c3", "text": "Link [[Sprint Goals]] at {{now}}"},
                ],
            },
            {"key": "dest", "text": "Daily Notes"},
        ]}).json()
        pids = ids["placementIds"]
        nids = ids["nodeIds"]

        # Add bold mark around "Standup" (after emoji 🏕 which is 2 UTF-16 code units!) and tag mark on #Template
        # "🏕 Standup {{ today }} #Template"
        #  0..2='🏕', 2=' ', 3..10='Standup', 10=' ', 11..22='{{ today }}', 22=' ', 23..32='#Template'
        assert client.post("/api/commands", json={
            "op": "editText",
            "nodeId": nids["tpl"],
            "text": {
                "text": "🏕 Standup {{ today }} #Template",
                "marks": [
                    {"kind": "bold", "start": 3, "end": 10},
                    {"kind": "tag", "start": 23, "end": 32, "value": "#Template"},
                ],
            },
        }).is_success
        assert client.post("/api/commands", json={
            "op": "editNote",
            "nodeId": nids["tpl"],
            "note": {
                "text": "Logged at {{now}} on {{today}} by {{user_name}}",
                "marks": [{"kind": "italic", "start": 0, "end": 6}],
            },
        }).is_success

        res = client.post(
            "/api/commands",
            headers={"X-LoomTree-Response": "delta"},
            json={
                "op": "instantiateTemplate",
                "templateNodeId": nids["tpl"],
                "parentPlacementId": pids["dest"],
                "rank": "a",
                "localDate": "2026-12-26",
                "localTime": "09:45",
            },
        )
        assert res.status_code == 200, res.text
        inst_pid = res.json()["cursor"]["placementId"]
        _check_graph(db_path)

        ws = client.get("/api/workspace").json()
        nodes = {n["id"]: n for n in ws["nodes"]}
        inst_placement = next(p for p in ws["placements"] if p["id"] == inst_pid)
        assert inst_placement["collapsed"] is False
        assert inst_placement["parentPlacementId"] == pids["dest"]

        inst_node = nodes[inst_placement["nodeId"]]
        assert inst_node["id"] != nids["tpl"]
        assert inst_node["text"]["text"] == "🏕 Standup 2026-12-26"
        # Bold on "Standup" (UTF-16 3..10) preserved, #Template tag dropped, date mark attached at UTF-16 11..21!
        assert inst_node["text"]["marks"] == [
            {"kind": "bold", "start": 3, "end": 10},
            {"kind": "date", "start": 11, "end": 21, "date": "2026-12-26"},
        ]
        # Root note variables expanded & date mark attached in note too
        assert inst_node["note"]["text"] == "Logged at 09:45 on 2026-12-26 by Alice Chen"
        assert {"kind": "italic", "start": 0, "end": 6} in inst_node["note"]["marks"]
        assert {"kind": "date", "start": 19, "end": 29, "date": "2026-12-26"} in inst_node["note"]["marks"]

        # Descendants expanded properly (derived initials AC, sanitized mention @Alice_Chen, unknown untouched)
        child_texts = _children_texts(ws, inst_pid)
        assert child_texts == [
            "Owner: @Alice_Chen (AC)",
            "Contact: Alice Chen <alice@example.com> {{unknown}}",
            "Link [[Sprint Goals]] at 09:45",
        ]

        # Template definition itself stayed untouched!
        orig_tpl = nodes[nids["tpl"]]
        assert orig_tpl["text"]["text"] == "🏕 Standup {{ today }} #Template"
        assert orig_tpl["note"]["text"] == "Logged at {{now}} on {{today}} by {{user_name}}"

        # Date search finds the instantiated node via its attached date mark
        search_res = client.get("/api/search", params={"q": "today", "today": "2026-12-26"}).json()
        assert inst_pid in search_res["hits"]
        assert pids["tpl"] not in search_res["hits"]

        # Backlinks rebuilt for cloned child referencing Sprint Goals
        goal_backlinks = client.get(f"/api/nodes/{nids['ref_target']}/backlinks").json()
        assert len(goal_backlinks) == 2

        # Explicit userInitials override & batch instantiation
        assert client.put("/api/settings", json={"userInitials": "A.C."}).is_success
        batch_inst = client.post("/api/commands", json={
            "op": "batch",
            "commands": [{
                "op": "instantiateTemplate",
                "templateNodeId": nids["tpl"],
                "parentPlacementId": pids["dest"],
                "rank": "b",
                "localDate": "2026-12-27",
                "localTime": "18:00",
            }],
        })
        assert batch_inst.status_code == 200, batch_inst.text
        inst2_pid = batch_inst.json()["cursor"]["placementId"]
        ws2 = client.get("/api/workspace").json()
        assert _children_texts(ws2, inst2_pid)[0] == "Owner: @Alice_Chen (A.C.)"

        # Undo batch instantiation + undo first instantiation + redo
        assert client.post("/api/history/undo").is_success
        assert client.post("/api/history/undo").is_success
        _check_graph(db_path)
        assert _children_texts(client.get("/api/workspace").json(), pids["dest"]) == []
        assert len(client.get(f"/api/nodes/{nids['ref_target']}/backlinks").json()) == 1

        assert client.post("/api/history/redo").is_success
        _check_graph(db_path)
        assert _children_texts(client.get("/api/workspace").json(), pids["dest"]) == [
            "🏕 Standup 2026-12-26"
        ]

        # Invalid localDate rejected
        assert client.post("/api/commands", json={
            "op": "instantiateTemplate",
            "templateNodeId": nids["tpl"],
            "parentPlacementId": pids["dest"],
            "rank": "z",
            "localDate": "not-a-date",
        }).status_code == 400


# ---------------------------------------------------------------------------
# 3. GAP-05-08 — sortChildren
# ---------------------------------------------------------------------------


def test_sort_children_all_modes_mirrored_parent_batch_and_undo(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [
            {
                "key": "parent",
                "text": "Tasks",
                "children": [
                    {"key": "z", "text": "Zebra"},
                    {"key": "a", "text": "alpha"},
                    {"key": "b", "text": "Beta"},
                    {"key": "d", "text": "Delta"},
                ],
            },
        ]}).json()
        pids = ids["placementIds"]
        nids = ids["nodeIds"]

        # Create a mirror of parent to verify BOTH placements.rank and child_edges.rank stay synced!
        mirror_res = client.post("/api/commands", json={
            "op": "createMirror",
            "nodeId": nids["parent"],
            "parentPlacementId": "home",
            "rank": "z",
        })
        assert mirror_res.status_code == 200
        mirror_parent_pid = mirror_res.json()["cursor"]["placementId"]

        # Add date marks on Zebra (2026-12-30) and Beta (2026-12-10); alpha & Delta undated
        assert client.post("/api/commands", json={
            "op": "editText",
            "nodeId": nids["z"],
            "text": {
                "text": "Zebra 2026-12-30",
                "marks": [{"kind": "date", "start": 6, "end": 16, "date": "2026-12-30"}],
            },
        }).is_success
        assert client.post("/api/commands", json={
            "op": "editText",
            "nodeId": nids["b"],
            "text": {
                "text": "Beta 2026-12-10",
                "marks": [{"kind": "date", "start": 5, "end": 15, "date": "2026-12-10"}],
            },
        }).is_success
        # Mark Zebra and Beta completed
        assert client.post("/api/commands", json={"op": "toggleCompleted", "nodeId": nids["z"]}).is_success
        assert client.post("/api/commands", json={"op": "toggleCompleted", "nodeId": nids["b"]}).is_success

        # Explicitly set distinct created_at & updated_at for deterministic created/updated tests
        conn = sqlite3.connect(db_path)
        conn.execute("UPDATE nodes SET created_at = '2026-01-01T00:00:00+00:00', updated_at = '2026-06-04T00:00:00+00:00' WHERE id = ?", (nids["z"],))
        conn.execute("UPDATE nodes SET created_at = '2026-01-04T00:00:00+00:00', updated_at = '2026-06-01T00:00:00+00:00' WHERE id = ?", (nids["a"],))
        conn.execute("UPDATE nodes SET created_at = '2026-01-02T00:00:00+00:00', updated_at = '2026-06-03T00:00:00+00:00' WHERE id = ?", (nids["b"],))
        conn.execute("UPDATE nodes SET created_at = '2026-01-03T00:00:00+00:00', updated_at = '2026-06-02T00:00:00+00:00' WHERE id = ?", (nids["d"],))
        conn.commit()
        conn.close()

        original_order = _children_texts(client.get("/api/workspace").json(), pids["parent"])
        assert original_order == ["Zebra 2026-12-30", "alpha", "Beta 2026-12-10", "Delta"]

        # 1. A -> Z
        assert client.post("/api/commands", json={
            "op": "sortChildren", "parentPlacementId": pids["parent"], "sortBy": "az",
        }).is_success
        _check_graph(db_path)
        ws = client.get("/api/workspace").json()
        expected_az = ["alpha", "Beta 2026-12-10", "Delta", "Zebra 2026-12-30"]
        assert _children_texts(ws, pids["parent"]) == expected_az
        # Mirrored parent occurrence reflects the exact same sorted order!
        assert _children_texts(ws, mirror_parent_pid) == expected_az

        # Undo restores exact pre-sort order on both parent occurrences
        assert client.post("/api/history/undo").is_success
        _check_graph(db_path)
        ws_undone = client.get("/api/workspace").json()
        assert _children_texts(ws_undone, pids["parent"]) == original_order
        assert _children_texts(ws_undone, mirror_parent_pid) == original_order

        # Redo restores A -> Z cleanly
        assert client.post("/api/history/redo").is_success
        _check_graph(db_path)
        assert _children_texts(client.get("/api/workspace").json(), pids["parent"]) == expected_az

        # 2. Z -> A
        assert client.post("/api/commands", json={
            "op": "sortChildren", "parentPlacementId": pids["parent"], "sortBy": "za",
        }).is_success
        assert _children_texts(client.get("/api/workspace").json(), pids["parent"]) == list(reversed(expected_az))

        # 3. Date (earliest first, undated last preserving relative order)
        assert client.post("/api/commands", json={
            "op": "sortChildren", "parentPlacementId": pids["parent"], "sortBy": "date",
        }).is_success
        assert _children_texts(client.get("/api/workspace").json(), pids["parent"]) == [
            "Beta 2026-12-10",
            "Zebra 2026-12-30",
            "Delta",
            "alpha",
        ]

        # 4. Incomplete first (incomplete preserve relative order, completed follow)
        assert client.post("/api/commands", json={
            "op": "sortChildren", "parentPlacementId": pids["parent"], "sortBy": "incomplete",
        }).is_success
        assert _children_texts(client.get("/api/workspace").json(), pids["parent"]) == [
            "Delta",
            "alpha",
            "Beta 2026-12-10",
            "Zebra 2026-12-30",
        ]

        # 5. Created (newest first) inside batch
        assert client.post("/api/commands", json={
            "op": "batch",
            "commands": [{"op": "sortChildren", "parentPlacementId": pids["parent"], "sortBy": "created"}],
        }).is_success
        assert _children_texts(client.get("/api/workspace").json(), pids["parent"]) == [
            "alpha",
            "Delta",
            "Beta 2026-12-10",
            "Zebra 2026-12-30",
        ]

        # 6. Updated (newest first)
        assert client.post("/api/commands", json={
            "op": "sortChildren", "parentPlacementId": pids["parent"], "sortBy": "updated",
        }).is_success
        assert _children_texts(client.get("/api/workspace").json(), pids["parent"]) == [
            "Zebra 2026-12-30",
            "Beta 2026-12-10",
            "Delta",
            "alpha",
        ]
        _check_graph(db_path)

        # Invalid sortBy rejected
        assert client.post("/api/commands", json={
            "op": "sortChildren", "parentPlacementId": pids["parent"], "sortBy": "random",
        }).status_code == 400


# ---------------------------------------------------------------------------
# 4. GAP-05-05 — Scoped Export (OPML, Markdown, Plain, HTML) & Markdown / OPML Append Import
# ---------------------------------------------------------------------------


def test_scoped_export_all_formats_and_direct_db_helpers(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [
            {"key": "outside", "text": "Outside Item"},
            {
                "key": "proj",
                "text": "Project X",
                "children": [
                    {"key": "h2", "text": "Overview"},
                    {"key": "h3", "text": "Details"},
                    {"key": "t_open", "text": "Write docs"},
                    {"key": "t_done", "text": "Ship fix"},
                    {"key": "n1", "text": "First step"},
                    {"key": "n2", "text": "Second step"},
                    {"key": "q", "text": "Stay curious"},
                    {"key": "div", "text": ""},
                    {"key": "code", "text": "x = 1\nprint(x)"},
                    {"key": "rich", "text": "Bold Italic Strike Code Link"},
                ],
            },
        ]}).json()
        pids = ids["placementIds"]
        nids = ids["nodeIds"]

        for key, mode in (
            ("proj", "h1"),
            ("h2", "h2"),
            ("h3", "h3"),
            ("t_open", "todo"),
            ("t_done", "todo"),
            ("n1", "numbered"),
            ("n2", "numbered"),
            ("q", "quote"),
            ("div", "divider"),
            ("code", "code"),
        ):
            assert client.post("/api/commands", json={
                "op": "setLayoutMode", "nodeId": nids[key], "layoutMode": mode,
            }).is_success
        assert client.post("/api/commands", json={"op": "toggleCompleted", "nodeId": nids["t_done"]}).is_success
        assert client.post("/api/commands", json={
            "op": "editNote",
            "nodeId": nids["proj"],
            "note": {"text": "Note line 1\nNote line 2", "marks": []},
        }).is_success
        assert client.post("/api/commands", json={
            "op": "editText",
            "nodeId": nids["rich"],
            "text": {
                "text": "Bold Italic Strike Code Link",
                "marks": [
                    {"kind": "bold", "start": 0, "end": 4},
                    {"kind": "italic", "start": 5, "end": 11},
                    {"kind": "strike", "start": 12, "end": 18},
                    {"kind": "code", "start": 19, "end": 23},
                    {"kind": "link", "start": 24, "end": 28, "href": "https://example.com"},
                ],
            },
        }).is_success

        # Direct db helper calls match API output
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        try:
            md_direct = export_markdown(conn, placement_id=pids["proj"])
            html_direct = export_formatted_html(conn, placement_id=pids["proj"])
        finally:
            conn.close()

        # POST /api/export (markdown scoped to Project X)
        md_res = client.post("/api/export", json={"format": "markdown", "placementId": pids["proj"]})
        assert md_res.status_code == 200, md_res.text
        md_payload = md_res.json()
        assert md_payload["format"] == "markdown"
        assert md_payload["filename"] == "project-x.md"
        assert md_payload["content"] == md_direct
        md = md_payload["content"]
        assert "Outside Item" not in md
        assert "# Project X" in md
        assert "  Note line 1\n  Note line 2" in md
        assert "  ## Overview" in md
        assert "  ### Details" in md
        assert "  - [ ] Write docs" in md
        assert "  - [x] Ship fix" in md
        assert "  1. First step" in md
        assert "  2. Second step" in md
        assert "  > Stay curious" in md
        assert "  ---" in md
        assert "  ```\n  x = 1\n  print(x)\n  ```" in md
        assert "  - **Bold** *Italic* ~~Strike~~ `Code` [Link](https://example.com)" in md

        # POST /api/export (html scoped to Project X)
        html_res = client.post("/api/export", json={"format": "html", "placementId": pids["proj"]})
        assert html_res.status_code == 200
        html_payload = html_res.json()
        assert html_payload["format"] == "html"
        assert html_payload["filename"] == "project-x.html"
        assert html_payload["content"] == html_direct
        h = html_payload["content"]
        assert "Outside Item" not in h
        assert "<h1>Project X</h1>" in h
        assert '<div class="note">Note line 1<br />Note line 2</div>' in h
        assert "<h2>Overview</h2>" in h
        assert "<h3>Details</h3>" in h
        assert '<input type="checkbox" disabled /> Write docs' in h
        assert '<input type="checkbox" disabled checked /> Ship fix' in h
        assert "<ol><li>First step</li><li>Second step</li></ol>" in h
        assert "<blockquote>Stay curious</blockquote>" in h
        assert "<hr />" in h
        assert "<pre><code>x = 1\nprint(x)</code></pre>" in h
        assert '<strong>Bold</strong> <em>Italic</em> <s>Strike</s> <code>Code</code> <a href="https://example.com">Link</a>' in h

        # POST /api/export (plain scoped to placementIds multi-selection)
        plain_res = client.post("/api/export", json={
            "format": "plain",
            "placementIds": [pids["outside"], pids["h2"]],
        })
        assert plain_res.status_code == 200
        assert plain_res.json()["filename"] == "onelist-export.txt"
        assert plain_res.json()["content"] == "Outside Item\nOverview\n"

        # POST /api/export (opml scoped to Project X is valid & re-importable!)
        opml_res = client.post("/api/export", json={"format": "opml", "placementId": pids["proj"]})
        assert opml_res.status_code == 200
        opml_content = opml_res.json()["content"]
        assert opml_res.json()["filename"] == "project-x.opml"
        assert "Outside Item" not in opml_content
        assert ElementTree.fromstring(opml_content).tag == "opml"

        # Append scoped OPML under Outside Item cleanly + undo!
        append_opml = client.post("/api/import/opml", json={
            "opml": opml_content,
            "mode": "append",
            "parentPlacementId": pids["outside"],
        })
        assert append_opml.status_code == 200, append_opml.text
        _check_graph(db_path)
        assert _children_texts(append_opml.json(), pids["outside"]) == ["Project X"]

        assert client.post("/api/history/undo").is_success
        _check_graph(db_path)
        assert _children_texts(client.get("/api/workspace").json(), pids["outside"]) == []

        # Invalid format / placement rejected
        assert client.post("/api/export", json={"format": "pdf"}).status_code == 400
        assert client.post("/api/export", json={"format": "markdown", "placementId": "missing"}).status_code == 400


def test_import_markdown_clean_append_inline_marks_and_undo(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        sample_md = "\n".join([
            "# Launch Plan",
            "  ## Milestones",
            "    - [ ] Draft **spec** and *notes*",
            "    - [x] Fix ~~old~~ `bug` via [Docs](https://example.org)",
            "    1. Deploy staging",
            "    2. Verify prod",
            "  > Ship small batches",
            "  ---",
            "  ```",
            "  echo hello",
            "  echo world",
            "  ```",
            "- Standalone bullet with snake_case_var",
        ])

        imported = client.post("/api/import/markdown", json={"markdown": sample_md, "mode": "clean"})
        assert imported.status_code == 200, imported.text
        _check_graph(db_path)
        ws = imported.json()
        nodes = {n["id"]: n for n in ws["nodes"]}

        assert _children_texts(ws, "home") == ["Launch Plan", "Standalone bullet with snake_case_var"]
        top_kids = _children_placements(ws, "home")
        launch_p, bullet_p = top_kids
        assert nodes[launch_p["nodeId"]]["layoutMode"] == "h1"
        # snake_case_var must NOT be italicized!
        assert nodes[bullet_p["nodeId"]]["text"]["marks"] == []

        launch_kids = _children_placements(ws, launch_p["id"])
        assert [nodes[p["nodeId"]]["layoutMode"] for p in launch_kids] == [
            "h2", "quote", "divider", "code",
        ]
        assert nodes[launch_kids[3]["nodeId"]]["text"]["text"] == "echo hello\necho world"

        milestone_kids = _children_placements(ws, launch_kids[0]["id"])
        assert len(milestone_kids) == 4
        todo_open = nodes[milestone_kids[0]["nodeId"]]
        todo_done = nodes[milestone_kids[1]["nodeId"]]
        num1 = nodes[milestone_kids[2]["nodeId"]]
        assert todo_open["layoutMode"] == "todo"
        assert todo_open["completedAt"] is None
        assert todo_open["text"] == {
            "text": "Draft spec and notes",
            "marks": [
                {"kind": "bold", "start": 6, "end": 10},
                {"kind": "italic", "start": 15, "end": 20},
            ],
        }
        assert todo_done["layoutMode"] == "todo"
        assert todo_done["completedAt"] is not None
        assert todo_done["text"] == {
            "text": "Fix old bug via Docs",
            "marks": [
                {"kind": "strike", "start": 4, "end": 7},
                {"kind": "code", "start": 8, "end": 11},
                {"kind": "link", "start": 16, "end": 20, "href": "https://example.org"},
            ],
        }
        assert num1["layoutMode"] == "numbered"

        # Clean mode rejects non-empty workspace with 409
        assert client.post("/api/import/markdown", json={"markdown": "- Extra", "mode": "clean"}).status_code == 409

        # Append mode imports under an existing placement without wiping workspace
        appended = client.post("/api/import/markdown", json={
            "markdown": "- Appended child\n  - Grandchild",
            "mode": "append",
            "parentPlacementId": bullet_p["id"],
        })
        assert appended.status_code == 200, appended.text
        _check_graph(db_path)
        assert _children_texts(appended.json(), bullet_p["id"]) == ["Appended child"]

        # Undo append removes appended nodes while preserving original workspace
        assert client.post("/api/history/undo").is_success
        _check_graph(db_path)
        assert _children_texts(client.get("/api/workspace").json(), bullet_p["id"]) == []
        assert _children_texts(client.get("/api/workspace").json(), "home") == [
            "Launch Plan",
            "Standalone bullet with snake_case_var",
        ]

        # Undo clean import clears workspace; redo restores it
        assert client.post("/api/history/undo").is_success
        assert client.get("/api/workspace").json()["nodes"] == []
        assert client.post("/api/history/redo").is_success
        assert len(client.get("/api/workspace").json()["nodes"]) == len(ws["nodes"])


# ---------------------------------------------------------------------------
# 5. GAP-06-12 — Index note_json links in backend/backlinks.py
# ---------------------------------------------------------------------------


def test_backlinks_index_note_json_title_links_references_undo_rebuild_all_and_opml(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path)
    with client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [
            {"key": "target", "text": "Architecture"},
            {"key": "other", "text": "Roadmap"},
            {"key": "src", "text": "Sprint 1"},
        ]}).json()
        nids = ids["nodeIds"]

        # Add a [[Title]] link and a reference mark inside src's NOTE
        assert client.post("/api/commands", json={
            "op": "editNote",
            "nodeId": nids["src"],
            "note": {
                "text": "See [[Architecture]] and Roadmap",
                "marks": [
                    {"kind": "reference", "start": 25, "end": 32, "target": nids["other"]},
                ],
            },
        }).is_success

        arch_links = client.get(f"/api/nodes/{nids['target']}/backlinks").json()
        assert len(arch_links) == 1
        assert arch_links[0]["source_node_id"] == nids["src"]
        assert arch_links[0]["display_text"] == "[[Architecture]]"

        road_links = client.get(f"/api/nodes/{nids['other']}/backlinks").json()
        assert len(road_links) == 1
        assert road_links[0]["source_node_id"] == nids["src"]
        assert road_links[0]["display_text"] == "Roadmap"

        # Now ALSO link to Architecture from src's TEXT — both text and note backlinks coexist!
        assert client.post("/api/commands", json={
            "op": "editText",
            "nodeId": nids["src"],
            "text": {"text": "Sprint 1 [[Architecture]]", "marks": []},
        }).is_success
        arch_links_both = client.get(f"/api/nodes/{nids['target']}/backlinks").json()
        assert len(arch_links_both) == 2
        assert len({bl["start_offset"] for bl in arch_links_both}) == 2

        # rebuild_all_backlinks (_rebuild_many with source_ids=None) preserves BOTH text & note backlinks
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        try:
            rebuild_all_backlinks(conn)
            conn.commit()
        finally:
            conn.close()
        assert client.get(f"/api/nodes/{nids['target']}/backlinks").json() == arch_links_both
        assert len(client.get(f"/api/nodes/{nids['other']}/backlinks").json()) == 1

        # OPML export + clean re-import round-trips note backlinks without 422 errors!
        opml = client.get("/api/export/opml").text
        before_all_links = client.get("/api/backlinks").json()
        assert client.post("/api/test/reset").is_success
        reimported = client.post("/api/import/opml", json={"opml": opml})
        assert reimported.status_code == 200, reimported.text
        assert client.get("/api/backlinks").json() == before_all_links

        # Undo editNote removes note backlinks cleanly
        assert client.post("/api/commands", json={
            "op": "editNote",
            "nodeId": nids["src"],
            "note": {"text": "No links now", "marks": []},
        }).is_success
        assert len(client.get(f"/api/nodes/{nids['target']}/backlinks").json()) == 1
        assert client.get(f"/api/nodes/{nids['other']}/backlinks").json() == []

        assert client.post("/api/history/undo").is_success
        assert len(client.get(f"/api/nodes/{nids['target']}/backlinks").json()) == 2
        assert len(client.get(f"/api/nodes/{nids['other']}/backlinks").json()) == 1
