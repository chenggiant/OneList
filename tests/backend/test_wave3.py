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
        json={"op": "setLayoutMode", "nodeId": ids["nodeIds"]["tbl"], "layoutMode": "board"},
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


def test_column_width_opml_round_trip_and_validation(monkeypatch, tmp_path):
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
        assert '_loomtree_column_width="160"' in opml
        assert '_loomtree_column_width="340"' in opml

        # Full clean import round-trips exact widths
        assert client.post("/api/test/reset").is_success
        imp_res = client.post("/api/import/opml", json={"opml": opml})
        assert imp_res.status_code == 200, imp_res.text
        ws = imp_res.json()
        by_text = {n["text"]["text"]: n for n in ws["nodes"]}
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
            '</body></opml>'
        )
        foreign_res = client.post("/api/import/opml", json={"opml": foreign_opml})
        assert foreign_res.status_code == 200, foreign_res.text
        f_by_text = {n["text"]["text"]: n for n in foreign_res.json()["nodes"]}
        assert f_by_text["My Board"]["layoutMode"] == "board"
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
# 3. Search operator is:board & homeLayoutMode setting
# ---------------------------------------------------------------------------


def test_search_is_board_and_home_layout_setting(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "search_w3.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        ids = client.post(
            "/api/test/seed",
            json={
                "nodes": [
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
                    {"op": "setLayoutMode", "nodeId": nids["brd"], "layoutMode": "board"},
                    {"op": "setLayoutMode", "nodeId": nids["tdo"], "layoutMode": "todo"},
                ],
            },
        ).is_success

        def hits(q):
            r = client.get("/api/search", params={"q": q})
            assert r.status_code == 200, r.text
            return set(r.json()["hits"])

        assert hits("is:board") == {pids["brd"]}
        assert pids["brd"] not in hits("-is:board")
        assert pids["lst"] in hits("-is:board")

        # homeLayoutMode setting persists & validates cleanly
        assert "homeLayoutMode" not in client.get("/api/settings").json()
        r_set = client.put("/api/settings", json={"homeLayoutMode": "board"})
        assert r_set.status_code == 200
        assert r_set.json()["homeLayoutMode"] == "board"
        assert client.put("/api/settings", json={"homeLayoutMode": "table"}).status_code == 400
        assert client.put("/api/settings", json={"homeLayoutMode": "invalid"}).status_code == 400
        assert client.put("/api/settings", json={"homeLayoutMode": None}).status_code == 200
        assert "homeLayoutMode" not in client.get("/api/settings").json()
        _check_graph(db_path)
