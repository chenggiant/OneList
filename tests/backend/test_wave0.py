"""Wave 0 backend tests covering GAP-03-01, GAP-05-02, GAP-01-12, GAP-05-01, GAP-05-09, and GAP-06-09."""

from __future__ import annotations

import importlib
import json
import sqlite3
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from fastapi.testclient import TestClient

from backend.dates import parse_single_date_expression
from backend.graph import LAYOUT_MODES
from backend.migration import connect_database
from backend.search import parse_query, search_workspace, tokenize_query

ALL_12_MODES = (
    "list",
    "numbered",
    "todo",
    "h1",
    "h2",
    "h3",
    "paragraph",
    "quote",
    "divider",
    "code",
    "board",
    "table",
)


def open_client(monkeypatch, tmp_path: Path, name: str = "wave0.sqlite3") -> tuple[TestClient, Path]:
    db_path = tmp_path / name
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOOMTREE_DB", str(db_path))
    import backend.app as backend_app

    importlib.reload(backend_app)
    return TestClient(backend_app.app), db_path


# ---------------------------------------------------------------------------
# Deliverable 1: GAP-03-01 — 12 LayoutModes, undo/redo, OPML, migration
# ---------------------------------------------------------------------------


def test_layout_modes_all_12_commands_delta_undo_redo_and_opml_roundtrip(monkeypatch, tmp_path):
    assert LAYOUT_MODES == frozenset(ALL_12_MODES)
    client, _ = open_client(monkeypatch, tmp_path, "layout12.sqlite3")
    delta_headers = {"X-LoomTree-Response": "delta"}

    with client:
        assert client.post("/api/test/reset").is_success
        seed = client.post(
            "/api/test/seed",
            json={"nodes": [{"key": f"n{i}", "text": f"Node {mode}"} for i, mode in enumerate(ALL_12_MODES)]},
        ).json()
        nids = seed["nodeIds"]
        pids = seed["placementIds"]

        # Invalid layoutMode rejected on setLayoutMode, createPlacement, splitPlacement, and batch
        assert client.post(
            "/api/commands",
            json={"op": "setLayoutMode", "nodeId": nids["n0"], "layoutMode": "unknown_mode"},
        ).status_code == 400
        assert client.post(
            "/api/commands",
            json={
                "op": "createPlacement",
                "parentPlacementId": "home",
                "rank": "z0",
                "text": "Bad",
                "layoutMode": "invalid",
            },
        ).status_code == 400
        assert client.post(
            "/api/commands",
            json={
                "op": "splitPlacement",
                "placementId": pids["n0"],
                "offset": 2,
                "parentPlacementId": "home",
                "rank": "z1",
                "layoutMode": "invalid",
            },
        ).status_code == 400

        # Set each node to its respective mode (cycling through all 12 modes)
        for i, mode in enumerate(ALL_12_MODES):
            resp = client.post(
                "/api/commands",
                json={"op": "setLayoutMode", "nodeId": nids[f"n{i}"], "layoutMode": mode},
                headers=delta_headers,
            )
            assert resp.status_code == 200, resp.text
            upserts = resp.json()["delta"]["nodes"]["upsert"]
            assert len(upserts) == 1
            assert upserts[0]["layoutMode"] == mode
            assert upserts[0]["createdAt"]
            assert upserts[0]["updatedAt"]

        # Verify createPlacement & splitPlacement optional layoutMode
        created = client.post(
            "/api/commands",
            json={
                "op": "createPlacement",
                "parentPlacementId": "home",
                "rank": "z2",
                "text": "Todo item",
                "layoutMode": "todo",
            },
        )
        assert created.status_code == 200
        created_pid = created.json()["cursor"]["placementId"]
        ws = client.get("/api/workspace").json()
        created_placement = next(p for p in ws["placements"] if p["id"] == created_pid)
        created_node = next(n for n in ws["nodes"] if n["id"] == created_placement["nodeId"])
        assert created_node["layoutMode"] == "todo"

        split = client.post(
            "/api/commands",
            json={
                "op": "splitPlacement",
                "placementId": created_pid,
                "offset": 4,
                "parentPlacementId": "home",
                "rank": "z3",
                "layoutMode": "numbered",
            },
        )
        assert split.status_code == 200
        split_pid = split.json()["cursor"]["placementId"]
        ws_after_split = client.get("/api/workspace").json()
        split_placement = next(p for p in ws_after_split["placements"] if p["id"] == split_pid)
        split_node = next(n for n in ws_after_split["nodes"] if n["id"] == split_placement["nodeId"])
        assert split_node["layoutMode"] == "numbered"

        # Undo split + create, then test batch setLayoutMode + undo/redo
        assert client.post("/api/history/undo", headers=delta_headers).is_success
        assert client.post("/api/history/undo", headers=delta_headers).is_success

        before_batch = client.get("/api/workspace").json()
        batch_resp = client.post(
            "/api/commands",
            json={
                "op": "batch",
                "commands": [
                    {"op": "setLayoutMode", "nodeId": nids["n0"], "layoutMode": "table"},
                    {"op": "setLayoutMode", "nodeId": nids["n1"], "layoutMode": "quote"},
                    {"op": "setLayoutMode", "nodeId": nids["n2"], "layoutMode": "divider"},
                ],
            },
            headers=delta_headers,
        )
        assert batch_resp.status_code == 200
        ws_batch = client.get("/api/workspace").json()
        modes_by_id = {n["id"]: n["layoutMode"] for n in ws_batch["nodes"]}
        assert modes_by_id[nids["n0"]] == "table"
        assert modes_by_id[nids["n1"]] == "quote"
        assert modes_by_id[nids["n2"]] == "divider"

        assert client.post("/api/history/undo", headers=delta_headers).is_success
        assert client.get("/api/workspace").json() == before_batch
        assert client.post("/api/history/redo", headers=delta_headers).is_success
        assert client.get("/api/workspace").json() == ws_batch
        assert client.post("/api/history/undo", headers=delta_headers).is_success

        # Full OPML round-trip across all 12 modes
        before_opml = client.get("/api/workspace").json()
        opml_resp = client.get("/api/export/opml")
        assert opml_resp.status_code == 200
        opml_text = opml_resp.text
        for mode in ALL_12_MODES:
            if mode != "list":
                assert f'_loomtree_layout_mode="{mode}"' in opml_text

        assert client.post("/api/test/reset").is_success
        imported = client.post("/api/import/opml", json={"opml": opml_text})
        assert imported.status_code == 200, imported.text
        assert imported.json() == before_opml
        assert client.get("/api/workspace").json() == before_opml

        # Foreign OPML layout aliases
        assert client.post("/api/test/reset").is_success
        foreign_opml = """<?xml version="1.0" encoding="UTF-8"?>
        <opml version="2.0"><body>
          <outline text="Task" layoutMode="to-do"/>
          <outline text="Quote" layout="blockquote"/>
          <outline text="Line" _layout="hr"/>
          <outline text="Num" layoutMode="numbered"/>
          <outline text="Heading" layoutMode="h2"/>
          <outline text="Grid" layoutMode="table"/>
        </body></opml>"""
        foreign_resp = client.post("/api/import/opml", json={"opml": foreign_opml})
        assert foreign_resp.status_code == 200, foreign_resp.text
        by_text = {n["text"]["text"]: n["layoutMode"] for n in foreign_resp.json()["nodes"]}
        assert by_text == {
            "Task": "todo",
            "Quote": "quote",
            "Line": "divider",
            "Num": "numbered",
            "Heading": "h2",
            "Grid": "table",
        }


def test_migration_removes_legacy_layout_mode_check_constraint_without_data_loss(tmp_path):
    db_path = tmp_path / "checked_layout.sqlite3"
    # Create a current-version DB and artificially add a CHECK constraint on nodes.layout_mode
    db = connect_database(db_path, run_migrations=True)
    ts = "2026-12-20T10:00:00+00:00"
    db.execute("PRAGMA foreign_keys = OFF")
    db.execute("BEGIN IMMEDIATE")
    db.execute("DROP TABLE nodes")
    db.execute(
        """CREATE TABLE nodes (
            id TEXT PRIMARY KEY,
            text_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
            note_json TEXT NOT NULL DEFAULT '{"text":"","marks":[]}',
            completed_at TEXT NULL,
            layout_mode TEXT NOT NULL DEFAULT 'list' CHECK (layout_mode IN ('list', 'board', 'code')),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )"""
    )
    db.execute(
        "INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) "
        "VALUES ('n1', '{\"text\":\"Keep me\",\"marks\":[]}', '{\"text\":\"\",\"marks\":[]}', NULL, 'board', ?, ?)",
        (ts, ts),
    )
    db.execute(
        "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed, created_at, updated_at) "
        "VALUES ('p1', 'home', 'n1', NULL, 'mirror', 'a', 0, ?, ?)",
        (ts, ts),
    )
    db.commit()
    db.close()

    # Re-open with connect_database(run_migrations=True) — should rebuild nodes cleanly without data loss
    migrated = connect_database(db_path, run_migrations=True)
    try:
        row = migrated.execute("SELECT id, layout_mode, created_at FROM nodes WHERE id = 'n1'").fetchone()
        assert row is not None
        assert row["layout_mode"] == "board"
        assert row["created_at"] == ts
        assert migrated.execute("SELECT id FROM placements WHERE id = 'p1'").fetchone() is not None
        # All 12 modes are now accepted
        for mode in ALL_12_MODES:
            migrated.execute("UPDATE nodes SET layout_mode = ? WHERE id = 'n1'", (mode,))
        migrated.commit()
    finally:
        migrated.close()


# ---------------------------------------------------------------------------
# Deliverable 2: GAP-05-02 — createdAt/updatedAt DTOs & timestamp search
# ---------------------------------------------------------------------------


def test_node_dtos_expose_created_and_updated_timestamps_and_preserve_on_undo(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path, "timestamps.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        seed = client.post("/api/test/seed", json={"nodes": [{"key": "a", "text": "Alpha"}]}).json()
        nid = seed["nodeIds"]["a"]
        pid = seed["placementIds"]["a"]

        ws0 = client.get("/api/workspace").json()
        node0 = next(n for n in ws0["nodes"] if n["id"] == nid)
        assert isinstance(node0["createdAt"], str) and node0["createdAt"]
        assert isinstance(node0["updatedAt"], str) and node0["updatedAt"]

        edit = client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": nid,
                "placementId": pid,
                "text": {"text": "Alpha edited", "marks": []},
            },
            headers={"X-LoomTree-Response": "delta"},
        )
        assert edit.status_code == 200
        upserted = edit.json()["delta"]["nodes"]["upsert"][0]
        assert upserted["createdAt"] == node0["createdAt"]
        assert upserted["updatedAt"] >= node0["updatedAt"]

        undone = client.post("/api/history/undo", headers={"X-LoomTree-Response": "delta"})
        assert undone.status_code == 200
        restored = undone.json()["delta"]["nodes"]["upsert"][0]
        assert restored["createdAt"] == node0["createdAt"]
        assert restored["updatedAt"] == node0["updatedAt"]


def test_timestamp_search_operators_relative_named_dates_ranges_and_negation(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "time_search.sqlite3")
    now_dt = datetime(2026, 12, 26, 15, 0, 0, tzinfo=timezone.utc)

    with client:
        assert client.post("/api/test/reset").is_success
        seed = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {"key": "recent", "text": "Recent edit"},
                    {"key": "today_node", "text": "Created today"},
                    {"key": "yesterday_node", "text": "Created yesterday"},
                    {"key": "last_week_node", "text": "Last week item"},
                    {"key": "month_ago", "text": "Month ago item"},
                    {"key": "old_year", "text": "Very old item"},
                    {"key": "done_recent", "text": "Completed 2h ago"},
                    {"key": "done_old", "text": "Completed 20d ago"},
                ]
            },
        ).json()
        nids = seed["nodeIds"]
        pids = seed["placementIds"]

        # Set exact deterministic timestamps directly in SQLite
        updates = [
            # (id, created_at, updated_at, completed_at)
            (nids["recent"], (now_dt - timedelta(days=10)).isoformat(), (now_dt - timedelta(minutes=30)).isoformat(), None),
            (nids["today_node"], (now_dt - timedelta(hours=3)).isoformat(), (now_dt - timedelta(hours=3)).isoformat(), None),
            (nids["yesterday_node"], datetime(2026, 12, 25, 10, 0, tzinfo=timezone.utc).isoformat(), datetime(2026, 12, 25, 10, 0, tzinfo=timezone.utc).isoformat(), None),
            (nids["last_week_node"], datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc).isoformat(), datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc).isoformat(), None),
            (nids["month_ago"], (now_dt - timedelta(days=25)).isoformat(), (now_dt - timedelta(days=25)).isoformat(), None),
            (nids["old_year"], datetime(2025, 5, 1, 9, 0, tzinfo=timezone.utc).isoformat(), datetime(2025, 5, 1, 9, 0, tzinfo=timezone.utc).isoformat(), None),
            (nids["done_recent"], (now_dt - timedelta(days=5)).isoformat(), (now_dt - timedelta(hours=2)).isoformat(), (now_dt - timedelta(hours=2)).isoformat()),
            (nids["done_old"], (now_dt - timedelta(days=40)).isoformat(), (now_dt - timedelta(days=20)).isoformat(), (now_dt - timedelta(days=20)).isoformat()),
        ]
        with sqlite3.connect(db_path) as db:
            for nid, c_at, u_at, comp_at in updates:
                db.execute(
                    "UPDATE nodes SET created_at = ?, updated_at = ?, completed_at = ? WHERE id = ?",
                    (c_at, u_at, comp_at, nid),
                )
            db.commit()

        with sqlite3.connect(db_path) as db:
            db.row_factory = sqlite3.Row

            def hits(q: str, show_completed: bool = True) -> set[str]:
                return set(search_workspace(db, q, show_completed=show_completed, now_dt=now_dt)["hits"])

            # Relative windows: 1h, 24h, 7d, 2w, 1m, 1y
            assert hits("changed:1h") == {pids["recent"]}
            assert hits("last-changed:1h") == {pids["recent"]}
            assert hits("changed:24h") == {pids["recent"], pids["today_node"], pids["done_recent"]}
            assert hits("created:7d") == {pids["today_node"], pids["yesterday_node"], pids["done_recent"]}
            assert hits("created:2w") == {
                pids["recent"],
                pids["today_node"],
                pids["yesterday_node"],
                pids["last_week_node"],
                pids["done_recent"],
            }
            assert hits("created:1m") == {
                pids["recent"],
                pids["today_node"],
                pids["yesterday_node"],
                pids["last_week_node"],
                pids["month_ago"],
                pids["done_recent"],
            }
            assert hits("created:1y") == {
                pids["recent"],
                pids["today_node"],
                pids["yesterday_node"],
                pids["last_week_node"],
                pids["month_ago"],
                pids["done_recent"],
                pids["done_old"],
            }

            # Named calendar periods
            assert hits("created:today") == {pids["today_node"]}
            assert hits("created:yesterday") == {pids["yesterday_node"]}
            assert hits("created:this-week") == {pids["today_node"], pids["yesterday_node"], pids["done_recent"]}
            assert hits("created:last-week") == {pids["recent"], pids["last_week_node"]}
            assert hits("created:this-month") == {
                pids["recent"],
                pids["today_node"],
                pids["yesterday_node"],
                pids["last_week_node"],
                pids["month_ago"],
                pids["done_recent"],
            }

            # Explicit YYYY-MM-DD and YYYY-MM-DD..YYYY-MM-DD ranges
            assert hits("created:2026-12-25") == {pids["yesterday_node"]}
            assert hits("created:2026-12-15..2026-12-25") == {
                pids["recent"],
                pids["yesterday_node"],
                pids["last_week_node"],
                pids["done_recent"],
            }
            assert hits("created:2025-01-01..2025-12-31") == {pids["old_year"]}

            # completed:<window> reveals completed items even when show_completed=False
            assert hits("completed:1d", show_completed=False) == {pids["done_recent"]}
            assert hits("completed:1m", show_completed=False) == {pids["done_recent"], pids["done_old"]}
            assert hits("completed:today", show_completed=False) == {pids["done_recent"]}

            # Negation
            assert hits("-changed:1m") == {pids["old_year"]}
            assert hits("-created:7d") == {
                pids["recent"],
                pids["last_week_node"],
                pids["month_ago"],
                pids["old_year"],
                pids["done_old"],
            }
            assert pids["done_recent"] not in hits("-completed:7d")
            assert pids["done_old"] in hits("-completed:7d")
            assert pids["today_node"] in hits("-completed:7d")

        # HTTP /api/search route works with explicit date filter
        resp = client.get("/api/search", params={"q": "created:2026-12-25", "today": "2026-12-26"})
        assert resp.status_code == 200
        assert resp.json()["hits"] == [pids["yesterday_node"]]


# ---------------------------------------------------------------------------
# Deliverable 3: GAP-01-12 — Persisted /api/settings key-value store
# ---------------------------------------------------------------------------


def test_settings_api_persistence_validation_and_reset(monkeypatch, tmp_path):
    client, db_path = open_client(monkeypatch, tmp_path, "settings.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        defaults = client.get("/api/settings")
        assert defaults.status_code == 200
        assert defaults.json() == {"theme": "light", "font": "sans", "density": "default"}

        updated = client.put(
            "/api/settings",
            json={
                "theme": "dark",
                "font": "serif",
                "density": "compact",
                "dateFormat": "ddd, MMM D, YYYY",
                "weekStart": "monday",
                "imageThumbSize": "small",
                "userName": "Ada Lovelace",
                "userEmail": "ada@example.com",
                "userInitials": "AL",
                "timeFormat": "24h",
            },
        )
        assert updated.status_code == 200
        expected = {
            "theme": "dark",
            "font": "serif",
            "density": "compact",
            "dateFormat": "ddd, MMM D, YYYY",
            "weekStart": "monday",
            "imageThumbSize": "small",
            "userName": "Ada Lovelace",
            "userEmail": "ada@example.com",
            "userInitials": "AL",
            "timeFormat": "24h",
        }
        assert updated.json() == expected
        assert client.get("/api/settings").json() == expected

        # Invalid enum values & unknown keys rejected atomically (nothing written on error)
        assert client.put("/api/settings", json={"theme": "neon"}).status_code == 400
        assert client.put("/api/settings", json={"font": "comic-sans"}).status_code == 400
        assert client.put("/api/settings", json={"density": "huge"}).status_code == 400
        assert client.put("/api/settings", json={"weekStart": "friday"}).status_code == 400
        assert client.put("/api/settings", json={"timeFormat": "36h"}).status_code == 400
        assert client.put("/api/settings", json={"imageThumbSize": "medium"}).status_code == 400
        assert client.put("/api/settings", json={"unknownKey": "x"}).status_code == 400
        assert client.put("/api/settings", json={"theme": "system", "unknownKey": "x"}).status_code == 400
        # Atomic check: theme was NOT changed to system
        assert client.get("/api/settings").json()["theme"] == "dark"

        # Null resets optional/default keys
        cleared = client.put("/api/settings", json={"theme": None, "userName": None})
        assert cleared.status_code == 200
        assert cleared.json()["theme"] == "light"
        assert "userName" not in cleared.json()

    # Re-open fresh client against same DB to confirm persistence
    client2, _ = open_client(monkeypatch, tmp_path, "settings.sqlite3")
    with client2:
        persisted = client2.get("/api/settings").json()
        assert persisted["font"] == "serif"
        assert persisted["density"] == "compact"
        assert persisted["weekStart"] == "monday"

        # /api/test/reset clears settings back to defaults
        assert client2.post("/api/test/reset").is_success
        assert client2.get("/api/settings").json() == {"theme": "light", "font": "sans", "density": "default"}

    # Verify table exists directly in SQLite
    with sqlite3.connect(db_path) as db:
        cols = {row[1] for row in db.execute("PRAGMA table_info(settings)").fetchall()}
        assert cols == {"key", "value_json", "updated_at"}


def test_migration_adds_settings_table_to_existing_db_without_data_loss(tmp_path):
    db_path = tmp_path / "pre_settings.sqlite3"
    db = connect_database(db_path, run_migrations=True)
    ts = "2026-12-20T10:00:00+00:00"
    db.execute(
        "INSERT INTO nodes(id, text_json, note_json, completed_at, layout_mode, created_at, updated_at) "
        "VALUES ('n_keep', '{\"text\":\"Existing\",\"marks\":[]}', '{\"text\":\"\",\"marks\":[]}', NULL, 'list', ?, ?)",
        (ts, ts),
    )
    db.execute(
        "INSERT INTO placements(id, parent_placement_id, node_id, child_edge_id, kind, rank, is_collapsed, created_at, updated_at) "
        "VALUES ('p_keep', 'home', 'n_keep', NULL, 'mirror', 'a', 0, ?, ?)",
        (ts, ts),
    )
    db.execute("DROP TABLE settings")
    db.commit()
    db.close()

    upgraded = connect_database(db_path, run_migrations=True)
    try:
        assert upgraded.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'").fetchone()
        assert upgraded.execute("SELECT id FROM nodes WHERE id = 'n_keep'").fetchone() is not None
        assert upgraded.execute("SELECT id FROM placements WHERE id = 'p_keep'").fetchone() is not None
    finally:
        upgraded.close()


# ---------------------------------------------------------------------------
# Deliverable 4: GAP-05-01 & GAP-05-09 — Search parity & tokenization
# ---------------------------------------------------------------------------


def test_word_prefix_vs_quoted_substring_and_quoted_operator_tokenization(monkeypatch, tmp_path):
    # Tokenization unit checks
    toks_excl = tokenize_query('-"foo bar" alpha')
    assert len(toks_excl) == 2
    assert toks_excl[0]["raw"] == '-"foo bar"'

    toks_note = tokenize_query('in:note:"meeting agenda" -in:note:"secret plan"')
    assert len(toks_note) == 2
    assert toks_note[0]["raw"] == 'in:note:"meeting agenda"'
    assert toks_note[1]["raw"] == '-in:note:"secret plan"'

    q_excl = parse_query('-"story time"')
    assert q_excl["excluded"] == ["story time"]
    assert len(q_excl["tokens"]) == 1
    assert q_excl["tokens"][0]["kind"] == "excluded"
    assert q_excl["tokens"][0]["raw"] == '-"story time"'
    assert q_excl["tokens"][0]["value"] == "story time"

    q_note = parse_query('in:note:"meeting agenda" -in:note:"secret plan"')
    assert q_note["noteText"] == ["meeting agenda"]
    assert q_note["excludedNoteText"] == ["secret plan"]
    assert [t["kind"] for t in q_note["tokens"]] == ["inNote", "excludedInNote"]

    # Parity fix: unquoted -in:note: uses excludedInNote
    q_unquoted_neg_note = parse_query("-in:note:secret")
    assert q_unquoted_neg_note["tokens"][0]["kind"] == "excludedInNote"
    assert q_unquoted_neg_note["excludedNoteText"] == ["secret"]

    # Parity fix: bare negated date -Dec does NOT add hasDate to query.properties
    q_neg_dec = parse_query("-Dec", today=date(2026, 12, 26))
    assert "hasDate" not in q_neg_dec["properties"]
    assert q_neg_dec["excludedDateFilters"] == [{"op": "month", "month": 12, "requireDate": True}]

    # End-to-end search behavior
    client, _ = open_client(monkeypatch, tmp_path, "search_parity.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        seed = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {"key": "read", "text": "read the docs"},
                    {"key": "hyphen", "text": "my-re branch"},
                    {"key": "fire", "text": "catch fire quickly"},
                    {"key": "story", "text": "story time session"},
                    {"key": "agenda", "text": "Weekly sync"},
                    {"key": "title_agenda", "text": "meeting agenda in title"},
                    {"key": "dec_date", "text": "Holiday 2026-12-25"},
                    {"key": "jan_date", "text": "Kickoff 2027-01-03"},
                    {"key": "dec5_date", "text": "Milestone 2026-12-05"},
                    {"key": "cjk", "text": "这是今天的事情"},
                ]
            },
        ).json()
        nids = seed["nodeIds"]
        pids = seed["placementIds"]

        assert client.post(
            "/api/commands",
            json={
                "op": "editNote",
                "nodeId": nids["agenda"],
                "note": {"text": "Full meeting agenda and bisect notes", "marks": []},
            },
        ).is_success
        assert client.post(
            "/api/commands",
            json={
                "op": "editNote",
                "nodeId": nids["title_agenda"],
                "note": {"text": "top secret draft", "marks": []},
            },
        ).is_success
        for key, iso in (("dec_date", "2026-12-25"), ("jan_date", "2027-01-03"), ("dec5_date", "2026-12-05")):
            ws_now = client.get("/api/workspace").json()
            text_val = next(n["text"]["text"] for n in ws_now["nodes"] if n["id"] == nids[key])
            start_idx = text_val.index(iso)
            assert client.post(
                "/api/commands",
                json={
                    "op": "editText",
                    "nodeId": nids[key],
                    "placementId": pids[key],
                    "text": {
                        "text": text_val,
                        "marks": [{"kind": "date", "start": start_idx, "end": start_idx + len(iso), "date": iso}],
                    },
                },
            ).is_success

        # Word-prefix matching: `re` matches `read` and `my-re`, NOT `fire`
        assert set(client.get("/api/search", params={"q": "re"}).json()["hits"]) == {pids["read"], pids["hyphen"]}
        # Quoted exact substring: `"re"` matches `read`, `my-re`, `fire`, AND `title_agenda` (note "secret")
        assert set(client.get("/api/search", params={"q": '"re"'}).json()["hits"]) == {
            pids["read"],
            pids["hyphen"],
            pids["fire"],
            pids["title_agenda"],
        }
        # Quoted multi-word / mid-word substring: `"ry ti"` matches `story time session`
        assert client.get("/api/search", params={"q": '"ry ti"'}).json()["hits"] == [pids["story"]]

        # Unquoted vs quoted exclusion
        # `-re` does NOT exclude `fire`, DOES exclude `read` and `my-re`
        neg_unquoted = set(client.get("/api/search", params={"q": "-re"}).json()["hits"])
        assert pids["fire"] in neg_unquoted
        assert pids["read"] not in neg_unquoted
        assert pids["hyphen"] not in neg_unquoted
        # `-"re"` DOES exclude `fire` too
        neg_quoted = set(client.get("/api/search", params={"q": '-"re"'}).json()["hits"])
        assert pids["fire"] not in neg_quoted
        # `-"story time"` excludes `story`
        assert pids["story"] not in client.get("/api/search", params={"q": '-"story time"'}).json()["hits"]

        # Quoted location operators
        assert client.get("/api/search", params={"q": 'in:note:"meeting agenda"'}).json()["hits"] == [pids["agenda"]]
        assert pids["title_agenda"] not in client.get("/api/search", params={"q": '-in:note:"top secret"'}).json()["hits"]
        # Unquoted `in:note:sec` does NOT match `bisect`, quoted `in:note:"sec"` DOES match `bisect`
        assert client.get("/api/search", params={"q": "in:note:sec"}).json()["hits"] == [pids["title_agenda"]]
        assert set(client.get("/api/search", params={"q": 'in:note:"sec"'}).json()["hits"]) == {
            pids["agenda"],
            pids["title_agenda"],
        }

        # Bare negated date `-Dec` excludes undated nodes & Dec dates, leaving Jan date;
        # `-Dec OR read` still matches undated `read` in the OR branch!
        assert client.get("/api/search", params={"q": "-Dec", "today": "2026-12-26"}).json()["hits"] == [pids["jan_date"]]
        assert set(client.get("/api/search", params={"q": "-Dec OR read", "today": "2026-12-26"}).json()["hits"]) == {
            pids["read"],
            pids["jan_date"],
        }

        # 3-token & `to` bare date ranges
        assert client.get("/api/search", params={"q": "Dec 1 to Dec 10", "today": "2026-12-26"}).json()["hits"] == [
            pids["dec5_date"]
        ]
        assert set(
            client.get("/api/search", params={"q": "Dec 25, 2026 - Jan 5, 2027", "today": "2026-12-26"}).json()["hits"]
        ) == {pids["dec_date"], pids["jan_date"]}
        assert set(
            client.get("/api/search", params={"q": "Dec 25, 2026 to Jan 5, 2027", "today": "2026-12-26"}).json()["hits"]
        ) == {pids["dec_date"], pids["jan_date"]}

        # CJK substring fallback continues to work
        assert client.get("/api/search", params={"q": "今天"}).json()["hits"] == [pids["cjk"]]


# ---------------------------------------------------------------------------
# Deliverable 5: GAP-06-09 — backend/dates.py `next <weekday>` parity
# ---------------------------------------------------------------------------


def test_dates_next_weekday_matches_frontend_across_all_49_combinations():
    # Specific regression from GAP-06-09: Saturday 2026-12-26 -> "next sunday" == 2027-01-03 (+8 days, not tomorrow)
    sat = date(2026, 12, 26)
    assert parse_single_date_expression("next sunday", sat) == ("2027-01-03", "2027-01-03")
    assert parse_single_date_expression("next sun", sat) == ("2027-01-03", "2027-01-03")

    # Exhaustive 7x7 check against src/dates.ts resolveWeekday formula
    weekday_names = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
    base_sunday = date(2026, 12, 20)  # Sunday (js weekday 0)
    for base_offset in range(7):
        base = base_sunday + timedelta(days=base_offset)
        current_js = (base.weekday() + 1) % 7
        for target_js, name in enumerate(weekday_names):
            days_until_sunday = 7 - current_js
            expected_offset = days_until_sunday + target_js
            if expected_offset <= 1:
                expected_offset += 7
            expected_iso = (base + timedelta(days=expected_offset)).isoformat()
            assert parse_single_date_expression(f"next {name}", base) == (expected_iso, expected_iso)
