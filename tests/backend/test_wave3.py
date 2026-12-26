import runpy
import sqlite3

from fastapi.testclient import TestClient

from backend.graph import validate_graph
from backend.migration import connect_database


def open_client(monkeypatch, tmp_path, db_name="wave3.sqlite3"):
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


def _children_placements(workspace, parent_placement_id):
    kids = [p for p in workspace["placements"] if p["parentPlacementId"] == parent_placement_id]
    kids.sort(key=lambda p: (p["rank"], p["id"]))
    return kids


def _table_matrix(workspace, table_placement_id):
    nodes = {n["id"]: n for n in workspace["nodes"]}
    rows = _children_placements(workspace, table_placement_id)
    matrix = []
    for row in rows:
        cells = _children_placements(workspace, row["id"])
        matrix.append([nodes[c["nodeId"]]["text"]["text"] for c in cells])
    return matrix


def _seed_sample_table(client):
    ids = client.post(
        "/api/test/seed",
        json={
            "nodes": [
                {
                    "key": "tbl",
                    "text": "Gear Table",
                    "children": [
                        {
                            "key": "hdr",
                            "text": "Header",
                            "children": [
                                {"key": "h0", "text": "Category"},
                                {"key": "h1", "text": "Item"},
                                {"key": "h2", "text": "Qty"},
                            ],
                        },
                        {
                            "key": "r1",
                            "text": "Row 1",
                            "children": [
                                {"key": "r1c0", "text": "Sleep"},
                                {"key": "r1c1", "text": "Sleeping bag"},
                                {"key": "r1c2", "text": "1"},
                            ],
                        },
                        {
                            "key": "r2",
                            "text": "Row 2",
                            "children": [
                                {"key": "r2c0", "text": "Shelter"},
                                {"key": "r2c1", "text": "Tent"},
                                {"key": "r2c2", "text": "2"},
                            ],
                        },
                    ],
                }
            ]
        },
    ).json()
    assert client.post(
        "/api/commands",
        json={"op": "setLayoutMode", "nodeId": ids["nodeIds"]["tbl"], "layoutMode": "table"},
    ).is_success
    return ids["placementIds"], ids["nodeIds"]


# ---------------------------------------------------------------------------
# 1. GAP-04-06 / GAP-04-12 — Persisted columnWidth & setColumnWidth command
# ---------------------------------------------------------------------------


def test_set_column_width_standalone_batch_delta_undo_redo_and_validation(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "col_width.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        ids = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {
                        "key": "board",
                        "text": "Kanban",
                        "children": [
                            {"key": "col1", "text": "Todo"},
                            {"key": "col2", "text": "Doing"},
                        ],
                    }
                ]
            },
        ).json()
        pids = ids["placementIds"]
        nids = ids["nodeIds"]

        # Default columnWidth is None
        ws0 = client.get("/api/workspace").json()
        by_id = {n["id"]: n for n in ws0["nodes"]}
        assert by_id[nids["col1"]]["columnWidth"] is None
        assert by_id[nids["col2"]]["columnWidth"] is None

        # Standalone setColumnWidth with delta response (rounds float to int)
        res = client.post(
            "/api/commands",
            headers={"X-LoomTree-Response": "delta"},
            json={"op": "setColumnWidth", "nodeId": nids["col1"], "width": 430.4},
        )
        assert res.status_code == 200, res.text
        delta = res.json()["delta"]
        assert len(delta["nodes"]["upsert"]) == 1
        assert delta["nodes"]["upsert"][0]["id"] == nids["col1"]
        assert delta["nodes"]["upsert"][0]["columnWidth"] == 430

        # Resolve via placementId fallback + columnWidth alias
        res2 = client.post(
            "/api/commands",
            headers={"X-LoomTree-Response": "delta"},
            json={"op": "setColumnWidth", "placementId": pids["col2"], "columnWidth": 260},
        )
        assert res2.status_code == 200, res2.text
        assert res2.json()["delta"]["nodes"]["upsert"][0]["columnWidth"] == 260

        # Reset to null (default width)
        res3 = client.post(
            "/api/commands",
            headers={"X-LoomTree-Response": "delta"},
            json={"op": "setColumnWidth", "nodeId": nids["col2"], "width": None},
        )
        assert res3.status_code == 200
        assert res3.json()["delta"]["nodes"]["upsert"][0]["columnWidth"] is None

        # Undo restores 260, redo sets back to None
        undo_res = client.post("/api/history/undo", headers={"X-LoomTree-Response": "delta"})
        assert undo_res.status_code == 200
        assert undo_res.json()["delta"]["nodes"]["upsert"][0]["columnWidth"] == 260

        redo_res = client.post("/api/history/redo", headers={"X-LoomTree-Response": "delta"})
        assert redo_res.status_code == 200
        assert redo_res.json()["delta"]["nodes"]["upsert"][0]["columnWidth"] is None

        # Batch setColumnWidth updates both atomically & undoes in 1 step
        batch_res = client.post(
            "/api/commands",
            headers={"X-LoomTree-Response": "delta"},
            json={
                "op": "batch",
                "commands": [
                    {"op": "setColumnWidth", "nodeId": nids["col1"], "width": 500},
                    {"op": "setColumnWidth", "nodeId": nids["col2"], "width": 350},
                ],
            },
        )
        assert batch_res.status_code == 200, batch_res.text
        upserts = {n["id"]: n["columnWidth"] for n in batch_res.json()["delta"]["nodes"]["upsert"]}
        assert upserts[nids["col1"]] == 500
        assert upserts[nids["col2"]] == 350

        # Undo batch reverts both together
        undo_batch = client.post("/api/history/undo", headers={"X-LoomTree-Response": "delta"})
        assert undo_batch.status_code == 200
        ws_after_undo = client.get("/api/workspace").json()
        by_id_undo = {n["id"]: n for n in ws_after_undo["nodes"]}
        assert by_id_undo[nids["col1"]]["columnWidth"] == 430
        assert by_id_undo[nids["col2"]]["columnWidth"] is None

        # Redo batch restores both
        assert client.post("/api/history/redo").is_success

        # Validation errors (400)
        for bad_cmd in (
            {"op": "setColumnWidth", "nodeId": nids["col1"]},
            {"op": "setColumnWidth", "nodeId": nids["col1"], "width": "300"},
            {"op": "setColumnWidth", "nodeId": nids["col1"], "width": True},
            {"op": "setColumnWidth", "nodeId": nids["col1"], "width": 0},
            {"op": "setColumnWidth", "nodeId": nids["col1"], "width": 39},
            {"op": "setColumnWidth", "nodeId": nids["col1"], "width": 2401},
            {"op": "setColumnWidth", "nodeId": "missing", "width": 300},
            {"op": "setColumnWidth", "placementId": "home", "width": 300},
            {"op": "setColumnWidth", "width": 300},
        ):
            assert client.post("/api/commands", json=bad_cmd).status_code == 400, bad_cmd
        _check_graph(db_path)

    # Re-open fresh client to confirm SQLite persistence across restart
    client2, _ = open_client(monkeypatch, tmp_path, "col_width.sqlite3")
    with client2:
        ws_reloaded = client2.get("/api/workspace").json()
        reloaded_by_id = {n["id"]: n for n in ws_reloaded["nodes"]}
        assert reloaded_by_id[nids["col1"]]["columnWidth"] == 500
        assert reloaded_by_id[nids["col2"]]["columnWidth"] == 350


def test_migration_adds_column_width_to_existing_db_without_data_loss(tmp_path):
    db_path = tmp_path / "pre_wave3.sqlite3"
    db = connect_database(db_path, run_migrations=True)
    ts = "2026-12-20T10:00:00+00:00"
    db.execute(
        "INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) "
        "VALUES ('n_keep', '{\"text\":\"Keep Me\",\"marks\":[]}', '{\"text\":\"\",\"marks\":[]}', NULL, 'board', ?, ?)",
        (ts, ts),
    )
    db.execute(
        "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed, created_at, updated_at) "
        "VALUES ('p_keep', 'home', 'n_keep', NULL, 'mirror', 'a', 0, ?, ?)",
        (ts, ts),
    )
    # Simulate an older Wave 2 database whose nodes table lacks column_width
    db.execute("PRAGMA foreign_keys = OFF")
    db.execute(
        """CREATE TABLE nodes_old (
          id TEXT PRIMARY KEY,
          text_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
          note_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
          completed_at TEXT NULL,
          layout_mode TEXT NOT NULL DEFAULT 'list',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )"""
    )
    db.execute(
        "INSERT INTO nodes_old SELECT id, text_json, note_json, completed_at, layout_mode, created_at, updated_at FROM nodes"
    )
    db.execute("DROP TABLE nodes")
    db.execute("ALTER TABLE nodes_old RENAME TO nodes")
    db.commit()
    db.close()

    # Re-open with migrations enabled: column_width must be added cleanly
    migrated = connect_database(db_path, run_migrations=True)
    try:
        cols = {row["name"] for row in migrated.execute("PRAGMA table_info(nodes)").fetchall()}
        assert "column_width" in cols
        row = migrated.execute("SELECT id, layout_mode, column_width FROM nodes WHERE id = 'n_keep'").fetchone()
        assert row is not None
        assert row["layout_mode"] == "board"
        assert row["column_width"] is None
        validate_graph(migrated)
    finally:
        migrated.close()


# ---------------------------------------------------------------------------
# 2. OPML round-trip of columnWidth and layoutMode: 'table'
# ---------------------------------------------------------------------------


def test_column_width_and_table_layout_opml_round_trip_and_validation(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "opml_w3.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        pids, nids = _seed_sample_table(client)
        assert client.post(
            "/api/commands",
            json={"op": "setColumnWidth", "nodeId": nids["h0"], "width": 160},
        ).is_success
        assert client.post(
            "/api/commands",
            json={"op": "setColumnWidth", "nodeId": nids["h1"], "width": 340},
        ).is_success

        opml_res = client.get("/api/export/opml")
        assert opml_res.status_code == 200
        opml = opml_res.text
        assert '_loomtree_layout_mode="table"' in opml
        assert '_loomtree_column_width="160"' in opml
        assert '_loomtree_column_width="340"' in opml

        # Full clean import round-trips exact widths & table layout
        assert client.post("/api/test/reset").is_success
        imp_res = client.post("/api/import/opml", json={"opml": opml})
        assert imp_res.status_code == 200, imp_res.text
        ws = imp_res.json()
        by_text = {n["text"]["text"]: n for n in ws["nodes"]}
        assert by_text["Gear Table"]["layoutMode"] == "table"
        assert by_text["Category"]["columnWidth"] == 160
        assert by_text["Item"]["columnWidth"] == 340
        assert by_text["Qty"]["columnWidth"] is None

        # Append import (ID remapping) preserves columnWidth too
        partial_res = client.post(
            "/api/import/opml",
            json={"opml": opml, "mode": "append", "parentPlacementId": "home"},
        )
        assert partial_res.status_code == 200, partial_res.text
        ws_partial = client.get("/api/workspace").json()
        cat_nodes = [n for n in ws_partial["nodes"] if n["text"]["text"] == "Category"]
        assert len(cat_nodes) == 2
        assert all(n["columnWidth"] == 160 for n in cat_nodes)

        # Foreign OPML attributes (layoutMode + columnWidth)
        assert client.post("/api/test/reset").is_success
        foreign_opml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<opml version="2.0"><head><title>Foreign</title></head><body>'
            '<outline text="My Board" layoutMode="board">'
            '<outline text="Col A" columnWidth="275"/>'
            '<outline text="Col B" _column_width="410"/>'
            '</outline>'
            '<outline text="My Table" layoutMode="table"/>'
            '</body></opml>'
        )
        foreign_res = client.post("/api/import/opml", json={"opml": foreign_opml})
        assert foreign_res.status_code == 200, foreign_res.text
        f_by_text = {n["text"]["text"]: n for n in foreign_res.json()["nodes"]}
        assert f_by_text["My Board"]["layoutMode"] == "board"
        assert f_by_text["My Table"]["layoutMode"] == "table"
        assert f_by_text["Col A"]["columnWidth"] == 275
        assert f_by_text["Col B"]["columnWidth"] == 410

        # Invalid _loomtree_column_width rejected with 422
        assert client.post("/api/test/reset").is_success
        for bad_val in ("abc", "10", "5000", "200.5"):
            bad_opml = (
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<opml version="2.0"><head><title>Bad</title></head><body>'
                f'<outline text="Bad" _loomtree_column_width="{bad_val}"/>'
                '</body></opml>'
            )
            assert client.post("/api/import/opml", json={"opml": bad_opml}).status_code == 422
        _check_graph(db_path)


# ---------------------------------------------------------------------------
# 3. Search operators is:table / is:board & homeLayoutMode setting
# ---------------------------------------------------------------------------


def test_search_is_table_and_is_board_and_home_layout_setting(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "search_w3.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        ids = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {"key": "tbl", "text": "Packing Table", "children": [{"key": "hdr", "text": "Header"}]},
                    {"key": "brd", "text": "Sprint Board"},
                    {"key": "lst", "text": "Plain List"},
                    {"key": "tdo", "text": "Buy Milk"},
                ]
            },
        ).json()
        pids = ids["placementIds"]
        nids = ids["nodeIds"]
        assert client.post(
            "/api/commands",
            json={
                "op": "batch",
                "commands": [
                    {"op": "setLayoutMode", "nodeId": nids["tbl"], "layoutMode": "table"},
                    {"op": "setLayoutMode", "nodeId": nids["brd"], "layoutMode": "board"},
                    {"op": "setLayoutMode", "nodeId": nids["tdo"], "layoutMode": "todo"},
                ],
            },
        ).is_success

        def hits(q):
            r = client.get("/api/search", params={"q": q})
            assert r.status_code == 200, r.text
            return set(r.json()["hits"])

        assert hits("is:table") == {pids["tbl"]}
        assert hits("is:board") == {pids["brd"]}
        assert hits("is:table OR is:board") == {pids["tbl"], pids["brd"]}
        assert hits("is:table Packing") == {pids["tbl"]}
        assert hits("is:table Sprint") == set()
        assert pids["tbl"] not in hits("-is:table")
        assert pids["brd"] in hits("-is:table")
        assert pids["brd"] not in hits("-is:board")
        assert pids["tbl"] in hits("-is:board")

        # homeLayoutMode setting persists & validates cleanly
        assert "homeLayoutMode" not in client.get("/api/settings").json()
        r_set = client.put("/api/settings", json={"homeLayoutMode": "board"})
        assert r_set.status_code == 200
        assert r_set.json()["homeLayoutMode"] == "board"
        assert client.put("/api/settings", json={"homeLayoutMode": "table"}).json()["homeLayoutMode"] == "table"
        assert client.put("/api/settings", json={"homeLayoutMode": "invalid"}).status_code == 400
        assert client.put("/api/settings", json={"homeLayoutMode": None}).status_code == 200
        assert "homeLayoutMode" not in client.get("/api/settings").json()
        _check_graph(db_path)


# ---------------------------------------------------------------------------
# 4. GAP-04-10 — insertTableColumn
# ---------------------------------------------------------------------------


def test_insert_table_column_append_middle_start_ragged_empty_batch_and_undo(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "insert_col.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        pids, nids = _seed_sample_table(client)

        # Append column (default index=None) with headerText
        res = client.post(
            "/api/commands",
            headers={"X-LoomTree-Response": "delta"},
            json={
                "op": "insertTableColumn",
                "tablePlacementId": pids["tbl"],
                "headerText": "Packed?",
            },
        )
        assert res.status_code == 200, res.text
        new_hdr_pid = res.json()["cursor"]["placementId"]
        assert new_hdr_pid and new_hdr_pid != pids["tbl"]
        ws = client.get("/api/workspace").json()
        assert _table_matrix(ws, pids["tbl"]) == [
            ["Category", "Item", "Qty", "Packed?"],
            ["Sleep", "Sleeping bag", "1", ""],
            ["Shelter", "Tent", "2", ""],
        ]
        hdr_cells = _children_placements(ws, pids["hdr"])
        assert hdr_cells[3]["id"] == new_hdr_pid
        _check_graph(db_path)

        # 1-step Undo removes the column across all rows; Redo restores it
        assert client.post("/api/history/undo", headers={"X-LoomTree-Response": "delta"}).status_code == 200
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"]) == [
            ["Category", "Item", "Qty"],
            ["Sleep", "Sleeping bag", "1"],
            ["Shelter", "Tent", "2"],
        ]
        assert client.post("/api/history/redo", headers={"X-LoomTree-Response": "delta"}).status_code == 200
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"]) == [
            ["Category", "Item", "Qty", "Packed?"],
            ["Sleep", "Sleeping bag", "1", ""],
            ["Shelter", "Tent", "2", ""],
        ]

        # Insert at start (index=0) and middle (index=2) inside a single batch
        batch_res = client.post(
            "/api/commands",
            headers={"X-LoomTree-Response": "delta"},
            json={
                "op": "batch",
                "commands": [
                    {
                        "op": "insertTableColumn",
                        "tablePlacementId": pids["tbl"],
                        "index": 0,
                        "headerText": "ID",
                    },
                    {
                        "op": "insertTableColumn",
                        "tablePlacementId": pids["tbl"],
                        "index": 2,
                        "headerText": "Subcat",
                    },
                ],
            },
        )
        assert batch_res.status_code == 200, batch_res.text
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"]) == [
            ["ID", "Category", "Subcat", "Item", "Qty", "Packed?"],
            ["", "Sleep", "", "Sleeping bag", "1", ""],
            ["", "Shelter", "", "Tent", "2", ""],
        ]
        _check_graph(db_path)

        # Single undo reverts the whole batch
        assert client.post("/api/history/undo").is_success
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"]) == [
            ["Category", "Item", "Qty", "Packed?"],
            ["Sleep", "Sleeping bag", "1", ""],
            ["Shelter", "Tent", "2", ""],
        ]

        # Ragged table & empty table & ensureHeaderRow
        assert client.post("/api/test/reset").is_success
        r_ids = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {"key": "empty_tbl", "text": "Blank Table"},
                    {
                        "key": "no_hdr_tbl",
                        "text": "Headerless",
                        "children": [
                            {"key": "d1", "text": "Data 1", "children": [{"key": "d1c0", "text": "Only0"}]},
                        ],
                    },
                ]
            },
        ).json()
        r_pids = r_ids["placementIds"]

        # Empty table creates Header row + 1 cell
        empty_res = client.post(
            "/api/commands",
            json={"op": "insertTableColumn", "tablePlacementId": r_pids["empty_tbl"], "headerText": "Col 1"},
        )
        assert empty_res.status_code == 200
        ws_e = client.get("/api/workspace").json()
        assert _table_matrix(ws_e, r_pids["empty_tbl"]) == [["Col 1"]]
        nodes_e = {n["id"]: n for n in ws_e["nodes"]}
        first_row = _children_placements(ws_e, r_pids["empty_tbl"])[0]
        assert nodes_e[first_row["nodeId"]]["text"]["text"] == "Header"

        # ensureHeaderRow prepends a Header row and appends the new column across both rows
        nh_res = client.post(
            "/api/commands",
            json={
                "op": "insertTableColumn",
                "tablePlacementId": r_pids["no_hdr_tbl"],
                "headerText": "Second",
                "ensureHeaderRow": True,
            },
        )
        assert nh_res.status_code == 200
        assert _table_matrix(client.get("/api/workspace").json(), r_pids["no_hdr_tbl"]) == [
            ["", "Second"],
            ["Only0", ""],
        ]

        # Validation errors
        for bad in (
            {"op": "insertTableColumn", "tablePlacementId": "missing"},
            {"op": "insertTableColumn", "tablePlacementId": r_pids["no_hdr_tbl"], "index": -1},
            {"op": "insertTableColumn", "tablePlacementId": r_pids["no_hdr_tbl"], "index": 99},
            {"op": "insertTableColumn", "tablePlacementId": r_pids["no_hdr_tbl"], "index": True},
        ):
            assert client.post("/api/commands", json=bad).status_code == 400
        _check_graph(db_path)


# ---------------------------------------------------------------------------
# 5. GAP-04-11 — moveTableColumn
# ---------------------------------------------------------------------------


def test_move_table_column_reorders_all_rows_preserves_width_ragged_batch_and_undo(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "move_col.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        pids, nids = _seed_sample_table(client)
        assert client.post(
            "/api/commands",
            json={"op": "setColumnWidth", "nodeId": nids["h2"], "width": 420},
        ).is_success

        # Move column 2 (Qty) to column 1 (before Item)
        move_res = client.post(
            "/api/commands",
            headers={"X-LoomTree-Response": "delta"},
            json={
                "op": "moveTableColumn",
                "tablePlacementId": pids["tbl"],
                "fromIndex": 2,
                "toIndex": 1,
            },
        )
        assert move_res.status_code == 200, move_res.text
        assert move_res.json()["cursor"]["placementId"] == pids["h2"]

        ws = client.get("/api/workspace").json()
        assert _table_matrix(ws, pids["tbl"]) == [
            ["Category", "Qty", "Item"],
            ["Sleep", "1", "Sleeping bag"],
            ["Shelter", "2", "Tent"],
        ]
        # columnWidth stayed attached to the moved Qty header cell
        nodes_by_id = {n["id"]: n for n in ws["nodes"]}
        assert nodes_by_id[nids["h2"]]["columnWidth"] == 420
        _check_graph(db_path)

        # 1-step Undo restores original order across all rows; Redo reapplies
        assert client.post("/api/history/undo", headers={"X-LoomTree-Response": "delta"}).status_code == 200
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"]) == [
            ["Category", "Item", "Qty"],
            ["Sleep", "Sleeping bag", "1"],
            ["Shelter", "Tent", "2"],
        ]
        assert client.post("/api/history/redo", headers={"X-LoomTree-Response": "delta"}).status_code == 200
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"]) == [
            ["Category", "Qty", "Item"],
            ["Sleep", "1", "Sleeping bag"],
            ["Shelter", "2", "Tent"],
        ]

        # No-op move (fromIndex == toIndex) succeeds cleanly
        noop = client.post(
            "/api/commands",
            json={"op": "moveTableColumn", "tablePlacementId": pids["tbl"], "fromIndex": 1, "toIndex": 1},
        )
        assert noop.status_code == 200

        # Move inside batch
        batch_move = client.post(
            "/api/commands",
            json={
                "op": "batch",
                "commands": [
                    {"op": "moveTableColumn", "tablePlacementId": pids["tbl"], "fromIndex": 0, "toIndex": 2},
                ],
            },
        )
        assert batch_move.status_code == 200
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"]) == [
            ["Qty", "Item", "Category"],
            ["1", "Sleeping bag", "Sleep"],
            ["2", "Tent", "Shelter"],
        ]

        # Ragged row preserves column alignment when moving a trailing column to index 0
        assert client.post("/api/test/reset").is_success
        rag = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {
                        "key": "tbl",
                        "text": "Ragged",
                        "children": [
                            {
                                "key": "hdr",
                                "text": "Header",
                                "children": [
                                    {"key": "c0", "text": "A"},
                                    {"key": "c1", "text": "B"},
                                    {"key": "c2", "text": "C"},
                                ],
                            },
                            {
                                "key": "r1",
                                "text": "Short Row",
                                "children": [{"key": "s0", "text": "valA"}],
                            },
                        ],
                    }
                ]
            },
        ).json()
        rag_tbl = rag["placementIds"]["tbl"]
        assert client.post(
            "/api/commands",
            json={"op": "moveTableColumn", "tablePlacementId": rag_tbl, "fromIndex": 2, "toIndex": 0},
        ).is_success
        assert _table_matrix(client.get("/api/workspace").json(), rag_tbl) == [
            ["C", "A", "B"],
            ["", "valA", ""],
        ]

        # Validation errors
        for bad in (
            {"op": "moveTableColumn", "tablePlacementId": rag_tbl, "fromIndex": 0, "toIndex": 5},
            {"op": "moveTableColumn", "tablePlacementId": rag_tbl, "fromIndex": -1, "toIndex": 0},
            {"op": "moveTableColumn", "tablePlacementId": rag_tbl, "fromIndex": 0},
            {"op": "moveTableColumn", "tablePlacementId": "missing", "fromIndex": 0, "toIndex": 1},
        ):
            assert client.post("/api/commands", json=bad).status_code == 400
        _check_graph(db_path)


# ---------------------------------------------------------------------------
# 6. GAP-04-13 — duplicateTableColumn
# ---------------------------------------------------------------------------


def test_duplicate_table_column_deep_clones_subtrees_marks_widths_batch_and_undo(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "dup_col.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        pids, nids = _seed_sample_table(client)

        # Enrich column 1 ("Item") with width, bold mark, note, todo layout, completion, and nested subtree
        assert client.post(
            "/api/commands",
            json={
                "op": "batch",
                "commands": [
                    {"op": "setColumnWidth", "nodeId": nids["h1"], "width": 360},
                    {
                        "op": "editText",
                        "nodeId": nids["h1"],
                        "text": {"text": "Item", "marks": [{"kind": "bold", "start": 0, "end": 4}]},
                    },
                    {"op": "setLayoutMode", "nodeId": nids["r1c1"], "layoutMode": "todo"},
                    {"op": "toggleCompleted", "nodeId": nids["r1c1"]},
                    {
                        "op": "editNote",
                        "nodeId": nids["r1c1"],
                        "note": {"text": "Down 20F", "marks": []},
                    },
                    {
                        "op": "createPlacement",
                        "parentPlacementId": pids["r1c1"],
                        "rank": "a",
                        "text": "Compression sack",
                    },
                ],
            },
        ).is_success

        dup_res = client.post(
            "/api/commands",
            headers={"X-LoomTree-Response": "delta"},
            json={"op": "duplicateTableColumn", "tablePlacementId": pids["tbl"], "index": 1},
        )
        assert dup_res.status_code == 200, dup_res.text
        cloned_h1_pid = dup_res.json()["cursor"]["placementId"]
        assert cloned_h1_pid and cloned_h1_pid != pids["h1"]
        _check_graph(db_path)

        ws = client.get("/api/workspace").json()
        assert _table_matrix(ws, pids["tbl"]) == [
            ["Category", "Item", "Item", "Qty"],
            ["Sleep", "Sleeping bag", "Sleeping bag", "1"],
            ["Shelter", "Tent", "Tent", "2"],
        ]

        nodes = {n["id"]: n for n in ws["nodes"]}
        hdr_cells = _children_placements(ws, pids["hdr"])
        assert hdr_cells[2]["id"] == cloned_h1_pid
        cloned_hdr_node = nodes[hdr_cells[2]["nodeId"]]
        assert cloned_hdr_node["id"] != nids["h1"]
        assert cloned_hdr_node["columnWidth"] == 360
        assert cloned_hdr_node["text"]["marks"] == [{"kind": "bold", "start": 0, "end": 4}]

        r1_cells = _children_placements(ws, pids["r1"])
        cloned_r1c1_p = r1_cells[2]
        cloned_r1c1_node = nodes[cloned_r1c1_p["nodeId"]]
        assert cloned_r1c1_node["id"] != nids["r1c1"]
        assert cloned_r1c1_node["layoutMode"] == "todo"
        assert cloned_r1c1_node["completedAt"] is not None
        assert cloned_r1c1_node["note"]["text"] == "Down 20F"
        # Nested child was deep-cloned with a distinct nodeId
        orig_nested = _children_placements(ws, pids["r1c1"])
        cloned_nested = _children_placements(ws, cloned_r1c1_p["id"])
        assert len(cloned_nested) == 1
        assert cloned_nested[0]["nodeId"] != orig_nested[0]["nodeId"]
        assert nodes[cloned_nested[0]["nodeId"]]["text"]["text"] == "Compression sack"

        # 1-step Undo removes duplicated column and cloned nested subtree
        assert client.post("/api/history/undo", headers={"X-LoomTree-Response": "delta"}).status_code == 200
        ws_u = client.get("/api/workspace").json()
        assert _table_matrix(ws_u, pids["tbl"]) == [
            ["Category", "Item", "Qty"],
            ["Sleep", "Sleeping bag", "1"],
            ["Shelter", "Tent", "2"],
        ]
        assert cloned_r1c1_node["id"] not in {n["id"] for n in ws_u["nodes"]}
        _check_graph(db_path)

        # Redo brings it back
        assert client.post("/api/history/redo", headers={"X-LoomTree-Response": "delta"}).status_code == 200
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"]) == [
            ["Category", "Item", "Item", "Qty"],
            ["Sleep", "Sleeping bag", "Sleeping bag", "1"],
            ["Shelter", "Tent", "Tent", "2"],
        ]

        # Batch duplicateTableColumn + validation
        assert client.post(
            "/api/commands",
            json={
                "op": "batch",
                "commands": [
                    {"op": "duplicateTableColumn", "tablePlacementId": pids["tbl"], "index": 0},
                ],
            },
        ).is_success
        assert len(_table_matrix(client.get("/api/workspace").json(), pids["tbl"])[0]) == 5

        for bad in (
            {"op": "duplicateTableColumn", "tablePlacementId": pids["tbl"], "index": 99},
            {"op": "duplicateTableColumn", "tablePlacementId": pids["tbl"], "index": -1},
            {"op": "duplicateTableColumn", "tablePlacementId": pids["tbl"]},
            {"op": "duplicateTableColumn", "tablePlacementId": "missing", "index": 0},
        ):
            assert client.post("/api/commands", json=bad).status_code == 400
        _check_graph(db_path)


# ---------------------------------------------------------------------------
# 7. GAP-04-13 — deleteTableColumn (with nested subtrees & 1-step undo)
# ---------------------------------------------------------------------------


def test_delete_table_column_atomic_with_nested_subtrees_and_single_undo(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "del_col.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        pids, nids = _seed_sample_table(client)

        # Add columnWidth on h1 and nested child bullets inside column 1 cells
        assert client.post(
            "/api/commands",
            json={
                "op": "batch",
                "commands": [
                    {"op": "setColumnWidth", "nodeId": nids["h1"], "width": 280},
                    {
                        "op": "createPlacement",
                        "parentPlacementId": pids["r1c1"],
                        "rank": "a",
                        "text": "Nested Note 1",
                    },
                    {
                        "op": "createPlacement",
                        "parentPlacementId": pids["r2c1"],
                        "rank": "a",
                        "text": "Nested Note 2",
                    },
                ],
            },
        ).is_success

        ws_before = client.get("/api/workspace").json()
        node_count_before = len(ws_before["nodes"])

        del_res = client.post(
            "/api/commands",
            headers={"X-LoomTree-Response": "delta"},
            json={"op": "deleteTableColumn", "tablePlacementId": pids["tbl"], "index": 1},
        )
        assert del_res.status_code == 200, del_res.text
        # Fallback cursor lands on adjacent header cell h0
        assert del_res.json()["cursor"]["placementId"] == pids["h0"]
        _check_graph(db_path)

        ws_after = client.get("/api/workspace").json()
        assert _table_matrix(ws_after, pids["tbl"]) == [
            ["Category", "Qty"],
            ["Sleep", "1"],
            ["Shelter", "2"],
        ]
        # 3 column cells + 2 nested children = 5 nodes deleted
        assert len(ws_after["nodes"]) == node_count_before - 5

        # Single undo restores ALL deleted cells, nested children, and columnWidth=280
        undo_res = client.post("/api/history/undo", headers={"X-LoomTree-Response": "delta"})
        assert undo_res.status_code == 200
        ws_undone = client.get("/api/workspace").json()
        assert _table_matrix(ws_undone, pids["tbl"]) == [
            ["Category", "Item", "Qty"],
            ["Sleep", "Sleeping bag", "1"],
            ["Shelter", "Tent", "2"],
        ]
        assert len(ws_undone["nodes"]) == node_count_before
        nodes_u = {n["id"]: n for n in ws_undone["nodes"]}
        assert nodes_u[nids["h1"]]["columnWidth"] == 280
        assert [nodes_u[p["nodeId"]]["text"]["text"] for p in _children_placements(ws_undone, pids["r1c1"])] == [
            "Nested Note 1"
        ]
        assert [nodes_u[p["nodeId"]]["text"]["text"] for p in _children_placements(ws_undone, pids["r2c1"])] == [
            "Nested Note 2"
        ]
        _check_graph(db_path)

        # Redo deletes them again
        assert client.post("/api/history/redo", headers={"X-LoomTree-Response": "delta"}).status_code == 200
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"]) == [
            ["Category", "Qty"],
            ["Sleep", "1"],
            ["Shelter", "2"],
        ]

        # Delete remaining columns inside a batch -> leaves empty rows, cursor on tablePlacementId
        batch_del = client.post(
            "/api/commands",
            json={
                "op": "batch",
                "commands": [
                    {"op": "deleteTableColumn", "tablePlacementId": pids["tbl"], "index": 1},
                    {"op": "deleteTableColumn", "tablePlacementId": pids["tbl"], "index": 0},
                ],
            },
        )
        assert batch_del.status_code == 200
        assert batch_del.json()["cursor"]["placementId"] == pids["tbl"]
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"]) == [[], [], []]

        # Deleting from a 0-column table returns 400
        assert (
            client.post(
                "/api/commands",
                json={"op": "deleteTableColumn", "tablePlacementId": pids["tbl"], "index": 0},
            ).status_code
            == 400
        )
        _check_graph(db_path)


# ---------------------------------------------------------------------------
# 8. Edge case: mirrored row inside a table
# ---------------------------------------------------------------------------


def test_table_column_ops_with_mirrored_row(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "mirror_tbl.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        pids, nids = _seed_sample_table(client)
        # Mirror row 1 as an additional row in the same table
        assert client.post(
            "/api/commands",
            json={
                "op": "createMirror",
                "nodeId": nids["r1"],
                "parentPlacementId": pids["tbl"],
                "rank": "z",
            },
        ).is_success

        # Insert, move, duplicate, delete column all succeed without double-inserting or crashing
        assert client.post(
            "/api/commands",
            json={"op": "insertTableColumn", "tablePlacementId": pids["tbl"], "headerText": "Extra"},
        ).is_success
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"]) == [
            ["Category", "Item", "Qty", "Extra"],
            ["Sleep", "Sleeping bag", "1", ""],
            ["Shelter", "Tent", "2", ""],
            ["Sleep", "Sleeping bag", "1", ""],
        ]
        _check_graph(db_path)

        assert client.post(
            "/api/commands",
            json={"op": "moveTableColumn", "tablePlacementId": pids["tbl"], "fromIndex": 3, "toIndex": 0},
        ).is_success
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"])[3] == [
            "",
            "Sleep",
            "Sleeping bag",
            "1",
        ]
        _check_graph(db_path)

        assert client.post(
            "/api/commands",
            json={"op": "duplicateTableColumn", "tablePlacementId": pids["tbl"], "index": 1},
        ).is_success
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"])[3] == [
            "",
            "Sleep",
            "Sleep",
            "Sleeping bag",
            "1",
        ]
        _check_graph(db_path)

        assert client.post(
            "/api/commands",
            json={"op": "deleteTableColumn", "tablePlacementId": pids["tbl"], "index": 1},
        ).is_success
        assert _table_matrix(client.get("/api/workspace").json(), pids["tbl"])[3] == [
            "",
            "Sleep",
            "Sleeping bag",
            "1",
        ]
        _check_graph(db_path)

        # Undo delete restores mirrored row's column too
        assert client.post("/api/history/undo").is_success
        assert len(_table_matrix(client.get("/api/workspace").json(), pids["tbl"])[3]) == 5
        _check_graph(db_path)
