"""Wave 4 backend tests covering GAP-05-06, GAP-05-07, GAP-01-06, GAP-01-08, GAP-06-07/08/10, GAP-02-08/10, GAP-01-03."""

from __future__ import annotations

import base64
import importlib
import sqlite3
from datetime import date, datetime, timezone
from pathlib import Path

from fastapi.testclient import TestClient

from backend.dates import parse_single_date_expression
from backend.documents import VALID_TEXT_COLORS
from backend.migration import connect_database
from backend.search import parse_query

PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
VALID_PDF = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n"


def open_client(monkeypatch, tmp_path: Path, name: str = "wave4.sqlite3") -> tuple[TestClient, Path]:
    db_path = tmp_path / name
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOOMTREE_DB", str(db_path))
    import backend.app as backend_app

    importlib.reload(backend_app)
    return TestClient(backend_app.app), db_path


# ---------------------------------------------------------------------------
# 1. Color & Formatting Search (GAP-05-06)
# ---------------------------------------------------------------------------


def test_color_and_formatting_search_operators_across_title_note_and_tag_colors(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path, "color_search.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        seed = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {"key": "red_text", "text": "Urgent alert"},
                    {"key": "teal_note", "text": "Plain title with note"},
                    {"key": "yellow_hl", "text": "Key takeaway"},
                    {"key": "gray_hl_note", "text": "Archive item"},
                    {"key": "styled", "text": "Bold italic underline strike code"},
                    {"key": "tagged", "text": "Project #wf @alice"},
                    {"key": "plain", "text": "Unformatted bullet"},
                ]
            },
        ).json()
        nids = seed["nodeIds"]
        pids = seed["placementIds"]

        # Text color in title
        assert client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": nids["red_text"],
                "placementId": pids["red_text"],
                "text": {
                    "text": "Urgent alert",
                    "marks": [{"kind": "color", "start": 0, "end": 6, "color": "red"}],
                },
            },
        ).is_success

        # Text color in note (teal -> also matched by cyan alias)
        assert client.post(
            "/api/commands",
            json={
                "op": "editNote",
                "nodeId": nids["teal_note"],
                "note": {
                    "text": "Teal note text",
                    "marks": [{"kind": "color", "start": 0, "end": 4, "color": "teal"}],
                },
            },
        ).is_success

        # Highlight color in title
        assert client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": nids["yellow_hl"],
                "placementId": pids["yellow_hl"],
                "text": {
                    "text": "Key takeaway",
                    "marks": [{"kind": "highlight", "start": 0, "end": 12, "color": "yellow"}],
                },
            },
        ).is_success

        # Highlight color in note (gray -> also matched by grey alias)
        assert client.post(
            "/api/commands",
            json={
                "op": "editNote",
                "nodeId": nids["gray_hl_note"],
                "note": {
                    "text": "Gray highlight",
                    "marks": [{"kind": "highlight", "start": 0, "end": 4, "color": "gray"}],
                },
            },
        ).is_success

        # Inline style marks
        assert client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": nids["styled"],
                "placementId": pids["styled"],
                "text": {
                    "text": "Bold italic underline strike code",
                    "marks": [
                        {"kind": "bold", "start": 0, "end": 4},
                        {"kind": "italic", "start": 5, "end": 11},
                        {"kind": "underline", "start": 12, "end": 21},
                        {"kind": "strike", "start": 22, "end": 28},
                        {"kind": "code", "start": 29, "end": 33},
                    ],
                },
            },
        ).is_success

        # Tag color on #wf = blue
        assert client.put("/api/tag-colors", json={"tag": "#wf", "color": "blue"}).status_code == 200

        def hits(q: str) -> set[str]:
            resp = client.get("/api/search", params={"q": q})
            assert resp.status_code == 200
            return set(resp.json()["hits"])

        # text:<color|any>
        assert hits("text:red") == {pids["red_text"]}
        assert hits("text:teal") == {pids["teal_note"]}
        assert hits("text:cyan") == {pids["teal_note"]}
        assert hits("text:any") == {pids["red_text"], pids["teal_note"]}
        assert pids["red_text"] not in hits("-text:red")
        assert pids["teal_note"] in hits("-text:red")
        assert hits("-text:any") == {
            pids["yellow_hl"],
            pids["gray_hl_note"],
            pids["styled"],
            pids["tagged"],
            pids["plain"],
        }

        # text:<style>
        for style in ("bold", "italic", "underline", "strike", "strikethrough", "code"):
            assert hits(f"text:{style}") == {pids["styled"]}
            assert pids["styled"] not in hits(f"-text:{style}")

        # highlight:<color|any>
        assert hits("highlight:yellow") == {pids["yellow_hl"]}
        assert hits("highlight:gray") == {pids["gray_hl_note"]}
        assert hits("highlight:grey") == {pids["gray_hl_note"]}
        assert hits("highlight:any") == {pids["yellow_hl"], pids["gray_hl_note"]}
        assert pids["yellow_hl"] not in hits("-highlight:yellow")
        assert hits("-highlight:any") == {
            pids["red_text"],
            pids["teal_note"],
            pids["styled"],
            pids["tagged"],
            pids["plain"],
        }

        # color:<color|any> matches color marks, highlight marks, AND tag_colors
        assert hits("color:red") == {pids["red_text"]}
        assert hits("color:yellow") == {pids["yellow_hl"]}
        assert hits("color:blue") == {pids["tagged"]}
        assert hits("color:cyan") == {pids["teal_note"]}
        assert hits("color:grey") == {pids["gray_hl_note"]}
        assert hits("color:any") == {
            pids["red_text"],
            pids["teal_note"],
            pids["yellow_hl"],
            pids["gray_hl_note"],
            pids["tagged"],
        }
        assert hits("-color:any") == {pids["styled"], pids["plain"]}

        # Combined with OR
        assert hits("text:red OR highlight:yellow") == {pids["red_text"], pids["yellow_hl"]}

        # Every single Wave 1 color parses cleanly as a format filter
        for color in VALID_TEXT_COLORS:
            for op in ("text", "highlight", "color"):
                parsed = parse_query(f"{op}:{color}")
                assert parsed["formatFilters"] and parsed["tokens"][0]["kind"] == "format"
                neg = parse_query(f"-{op}:{color}")
                assert neg["excludedFormatFilters"] and neg["tokens"][0]["kind"] == "excludedFormat"


# ---------------------------------------------------------------------------
# 2. Content & Location Search (GAP-05-07)
# ---------------------------------------------------------------------------


def test_content_and_location_search_has_link_has_video_and_in_backlink(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path, "content_search.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        seed = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {"key": "ext_mark", "text": "Read docs"},
                    {"key": "raw_url_note", "text": "Reference item"},
                    {"key": "yt_link", "text": "Watch https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
                    {"key": "vimeo_mark", "text": "Demo clip"},
                    {"key": "video_att", "text": "Local recording"},
                    {"key": "target_a", "text": "Roadmap Target"},
                    {"key": "target_b", "text": "Other Target"},
                    {"key": "source_ref", "text": "Sprint review notes [[Roadmap Target]]"},
                    {"key": "source_note_ref", "text": "Weekly sync"},
                    {"key": "plain", "text": "Just plain text"},
                ]
            },
        ).json()
        nids = seed["nodeIds"]
        pids = seed["placementIds"]

        # External link mark in title
        assert client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": nids["ext_mark"],
                "placementId": pids["ext_mark"],
                "text": {
                    "text": "Read docs",
                    "marks": [{"kind": "link", "start": 5, "end": 9, "href": "https://example.com/docs"}],
                },
            },
        ).is_success

        # Raw http URL in note
        assert client.post(
            "/api/commands",
            json={
                "op": "editNote",
                "nodeId": nids["raw_url_note"],
                "note": {"text": "See http://example.org/spec for details", "marks": []},
            },
        ).is_success

        # Vimeo link mark
        assert client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": nids["vimeo_mark"],
                "placementId": pids["vimeo_mark"],
                "text": {
                    "text": "Demo clip",
                    "marks": [{"kind": "link", "start": 0, "end": 9, "href": "https://vimeo.com/123456"}],
                },
            },
        ).is_success

        # Uploaded video/mp4 attachment
        vid_up = client.post(
            f"/api/nodes/{nids['video_att']}/attachments",
            content=b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 16,
            headers={"Content-Type": "video/mp4", "X-Filename": "demo.mp4"},
        )
        assert vid_up.status_code == 200

        # Reference mark in source_ref -> target_a
        assert client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": nids["source_ref"],
                "placementId": pids["source_ref"],
                "text": {
                    "text": "Sprint review notes [[Roadmap Target]]",
                    "marks": [{"kind": "reference", "start": 20, "end": 38, "target": nids["target_a"]}],
                },
            },
        ).is_success

        # Reference mark in note of source_note_ref -> target_b
        assert client.post(
            "/api/commands",
            json={
                "op": "editNote",
                "nodeId": nids["source_note_ref"],
                "note": {
                    "text": "Followup alpha [[Other Target]]",
                    "marks": [{"kind": "reference", "start": 15, "end": 31, "target": nids["target_b"]}],
                },
            },
        ).is_success

        def hits(q: str) -> set[str]:
            resp = client.get("/api/search", params={"q": q})
            assert resp.status_code == 200
            return set(resp.json()["hits"])

        # has:link & -has:link
        expected_links = {
            pids["ext_mark"],
            pids["raw_url_note"],
            pids["yt_link"],
            pids["vimeo_mark"],
            pids["source_ref"],
            pids["source_note_ref"],
        }
        assert hits("has:link") == expected_links
        assert pids["plain"] in hits("-has:link")
        assert expected_links.isdisjoint(hits("-has:link"))

        # has:video & -has:video
        expected_videos = {pids["yt_link"], pids["vimeo_mark"], pids["video_att"]}
        assert hits("has:video") == expected_videos
        assert pids["ext_mark"] in hits("-has:video")
        assert expected_videos.isdisjoint(hits("-has:video"))

        # Bare in:backlink / has:backlink and negated forms
        assert hits("in:backlink") == {pids["target_a"], pids["target_b"]}
        assert hits("has:backlink") == {pids["target_a"], pids["target_b"]}
        assert pids["target_a"] not in hits("-in:backlink")
        assert pids["plain"] in hits("-has:backlink")

        # in:backlink:<term> and quoted phrase (matches source title & source note)
        assert hits("in:backlink:sprint") == {pids["target_a"]}
        assert hits('in:backlink:"sprint review"') == {pids["target_a"]}
        assert hits("in:backlink:alpha") == {pids["target_b"]}
        assert hits('in:backlink:"weekly sync"') == {pids["target_b"]}
        assert hits("in:backlink:nonexistent") == set()

        # Negated -in:backlink:<term>
        assert pids["target_a"] not in hits("-in:backlink:sprint")
        assert pids["target_b"] in hits("-in:backlink:sprint")
        assert pids["plain"] in hits("-in:backlink:sprint")
        assert pids["target_a"] not in hits('-in:backlink:"sprint review"')


# ---------------------------------------------------------------------------
# 3. Starred Drag-Reorder (GAP-01-06)
# ---------------------------------------------------------------------------


def test_starred_rank_migration_reorder_persistence_and_undo(monkeypatch, tmp_path):
    # First test auto-migration of a DB whose starred_items table has no `rank` column
    mig_path = tmp_path / "starred_legacy.sqlite3"
    db = connect_database(mig_path, run_migrations=True)
    ts1 = "2026-12-20T10:00:00+00:00"
    ts2 = "2026-12-20T11:00:00+00:00"
    db.execute("PRAGMA foreign_keys = OFF")
    db.execute("BEGIN IMMEDIATE")
    db.execute("DROP TABLE starred_items")
    db.execute(
        """CREATE TABLE starred_items (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL CHECK (kind IN ('page', 'search')),
            placement_id TEXT NULL REFERENCES placements(id) ON DELETE CASCADE,
            query TEXT NOT NULL DEFAULT '',
            label TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        )"""
    )
    db.execute(
        "INSERT INTO starred_items(id, kind, placement_id, query, label, created_at) "
        "VALUES ('s_old_1', 'search', 'home', '#first', 'First', ?), "
        "('s_old_2', 'search', 'home', '#second', 'Second', ?)",
        (ts1, ts2),
    )
    db.commit()
    db.close()

    upgraded = connect_database(mig_path, run_migrations=True)
    try:
        rows = upgraded.execute("SELECT id, rank FROM starred_items ORDER BY rank ASC").fetchall()
        assert [(r["id"], r["rank"]) for r in rows] == [("s_old_1", 0), ("s_old_2", 1)]
    finally:
        upgraded.close()

    # Now test full HTTP API for starred reorder, rename compatibility, persistence, and undo
    client, _ = open_client(monkeypatch, tmp_path, "starred_reorder.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        seed = client.post(
            "/api/test/seed",
            json={"nodes": [{"key": "a", "text": "Alpha"}, {"key": "b", "text": "Beta"}, {"key": "c", "text": "Gamma"}]},
        ).json()
        pids = seed["placementIds"]

        s1 = client.post("/api/starred", json={"kind": "page", "placementId": pids["a"], "label": "A"}).json()
        s2 = client.post("/api/starred", json={"kind": "page", "placementId": pids["b"], "label": "B"}).json()
        s3 = client.post("/api/starred", json={"kind": "search", "placementId": "home", "query": "#q", "label": "Q"}).json()

        assert [s1["rank"], s2["rank"], s3["rank"]] == [0, 1, 2]
        assert [item["id"] for item in client.get("/api/starred").json()] == [s1["id"], s2["id"], s3["id"]]

        # Reorder to [s3, s1, s2]
        reordered = client.patch("/api/starred/reorder", json={"ids": [s3["id"], s1["id"], s2["id"]]})
        assert reordered.status_code == 200
        assert [item["id"] for item in reordered.json()] == [s3["id"], s1["id"], s2["id"]]
        assert [item["rank"] for item in reordered.json()] == [0, 1, 2]

        # Existing PATCH /api/starred/{id} rename still works without colliding with /reorder
        renamed = client.patch(f"/api/starred/{s1['id']}", json={"label": "Alpha Prime"})
        assert renamed.status_code == 200
        assert renamed.json()["label"] == "Alpha Prime"
        assert renamed.json()["rank"] == 1

        # New starred item appends at max(rank)+1
        s4 = client.post("/api/starred", json={"kind": "page", "placementId": pids["c"], "label": "C"}).json()
        assert s4["rank"] == 3
        assert [item["id"] for item in client.get("/api/starred").json()] == [s3["id"], s1["id"], s2["id"], s4["id"]]

        # Validation errors
        assert client.patch("/api/starred/reorder", json={"ids": [s1["id"], s1["id"]]}).status_code == 400
        assert client.patch("/api/starred/reorder", json={"ids": ["missing-id"]}).status_code == 404
        assert client.patch("/api/starred/reorder", json={"ids": "not-a-list"}).status_code == 400

        # Delete placement a & undo preserves rank=1
        assert client.post("/api/commands", json={"op": "deletePlacement", "placementId": pids["a"]}).is_success
        assert s1["id"] not in [item["id"] for item in client.get("/api/starred").json()]
        assert client.post("/api/history/undo").is_success
        restored_s1 = next(item for item in client.get("/api/starred").json() if item["id"] == s1["id"])
        assert restored_s1["rank"] == 1

    # Re-open client to confirm persistence
    client2, _ = open_client(monkeypatch, tmp_path, "starred_reorder.sqlite3")
    with client2:
        assert [item["id"] for item in client2.get("/api/starred").json()] == [s3["id"], s1["id"], s2["id"], s4["id"]]


# ---------------------------------------------------------------------------
# 4. Custom JumpTo Shortcuts (GAP-01-08)
# ---------------------------------------------------------------------------


def test_shortcuts_crud_uniqueness_cascade_and_reset(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path, "shortcuts.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        seed = client.post(
            "/api/test/seed",
            json={"nodes": [{"key": "weekly", "text": "Weekly meeting"}, {"key": "reading", "text": "Reading list"}]},
        ).json()
        pids = seed["placementIds"]

        assert client.get("/api/shortcuts").json() == []

        # Create placement shortcut (strips whitespace & normalizes lowercase)
        c1 = client.post(
            "/api/shortcuts",
            json={
                "code": "  WM  ",
                "targetType": "placement",
                "placementId": pids["weekly"],
                "label": "Weekly meeting",
            },
        )
        assert c1.status_code == 200
        sc1 = c1.json()
        assert sc1["code"] == "wm"
        assert sc1["targetType"] == "placement"
        assert sc1["placementId"] == pids["weekly"]
        assert sc1["query"] is None
        assert sc1["label"] == "Weekly meeting"
        assert sc1["createdAt"]

        # Duplicate code (case-insensitive) returns 409
        dup = client.post(
            "/api/shortcuts",
            json={"code": "Wm", "targetType": "placement", "placementId": pids["reading"], "label": "Dup"},
        )
        assert dup.status_code == 409

        # Create search shortcut
        c2 = client.post(
            "/api/shortcuts",
            json={
                "code": "urg",
                "targetType": "search",
                "placementId": pids["weekly"],
                "query": "#urgent",
                "label": "Urgent in weekly",
            },
        )
        assert c2.status_code == 200
        sc2 = c2.json()
        assert sc2["code"] == "urg"
        assert sc2["targetType"] == "search"
        assert sc2["placementId"] == pids["weekly"]
        assert sc2["query"] == "#urgent"

        # GET /api/shortcuts returns both sorted by code
        listed = client.get("/api/shortcuts").json()
        assert [s["code"] for s in listed] == ["urg", "wm"]

        # PATCH /api/shortcuts/{id}
        patched = client.patch(
            f"/api/shortcuts/{sc1['id']}",
            json={"code": " MEET ", "label": "Weekly Sync"},
        )
        assert patched.status_code == 200
        assert patched.json()["code"] == "meet"
        assert patched.json()["label"] == "Weekly Sync"

        # PATCH duplicate code -> 409
        assert client.patch(f"/api/shortcuts/{sc1['id']}", json={"code": "URG"}).status_code == 409
        assert client.patch("/api/shortcuts/nonexistent", json={"label": "x"}).status_code == 404

        # Validation errors
        assert client.post("/api/shortcuts", json={"code": "   ", "targetType": "placement", "placementId": pids["weekly"]}).status_code == 400
        assert client.post("/api/shortcuts", json={"code": "x1", "targetType": "invalid"}).status_code == 400
        assert client.post("/api/shortcuts", json={"code": "x2", "targetType": "placement"}).status_code == 400
        assert client.post("/api/shortcuts", json={"code": "x3", "targetType": "placement", "placementId": "missing"}).status_code == 404
        assert client.post("/api/shortcuts", json={"code": "x4", "targetType": "search", "query": "  "}).status_code == 400

        # ON DELETE CASCADE when placement is deleted
        assert client.post("/api/commands", json={"op": "deletePlacement", "placementId": pids["weekly"]}).is_success
        assert client.get("/api/shortcuts").json() == []

        # Create another shortcut and test DELETE + /api/test/reset
        sc3 = client.post(
            "/api/shortcuts",
            json={"code": "rd", "targetType": "placement", "placementId": pids["reading"], "label": "Reading"},
        ).json()
        sc4 = client.post(
            "/api/shortcuts",
            json={"code": "all", "targetType": "search", "query": "is:todo", "label": "Todos"},
        ).json()
        assert client.delete(f"/api/shortcuts/{sc3['id']}").status_code == 200
        assert client.delete(f"/api/shortcuts/{sc3['id']}").status_code == 404
        assert [s["id"] for s in client.get("/api/shortcuts").json()] == [sc4["id"]]

        assert client.post("/api/test/reset").is_success
        assert client.get("/api/shortcuts").json() == []


# ---------------------------------------------------------------------------
# 5. Settings, Week Start & Found Dates (GAP-06-07, 06-08, 06-10, 02-10, 01-03)
# ---------------------------------------------------------------------------


def test_wave4_settings_keys_and_image_thumbnail_size_default_width(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path, "settings_w4.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        # Defaults remain unchanged so test_wave0 stays green
        assert client.get("/api/settings").json() == {"theme": "light", "font": "sans", "density": "default"}

        updated = client.put(
            "/api/settings",
            json={
                "dateFormat": "MMM D, YYYY",
                "weekStart": "monday",
                "imageThumbnailSize": "small",
                "sidebarOpen": "false",
            },
        )
        assert updated.status_code == 200
        body = updated.json()
        assert body["dateFormat"] == "MMM D, YYYY"
        assert body["weekStart"] == "monday"
        assert body["imageThumbnailSize"] == "small"
        assert body["sidebarOpen"] == "false"

        # Invalid enum values rejected
        assert client.put("/api/settings", json={"imageThumbnailSize": "giant"}).status_code == 400
        assert client.put("/api/settings", json={"sidebarOpen": "maybe"}).status_code == 400

        # Image upload respects small thumbnail size (200px) vs big (480px)
        seed = client.post("/api/test/seed", json={"nodes": [{"key": "n", "text": "Pics"}]}).json()
        nid = seed["nodeIds"]["n"]
        small_up = client.post(
            f"/api/nodes/{nid}/attachments",
            content=PNG_1X1,
            headers={"Content-Type": "image/png", "X-Filename": "small.png"},
        )
        assert small_up.status_code == 200
        assert small_up.json()["displayWidth"] == 200

        assert client.put("/api/settings", json={"imageThumbnailSize": "big"}).status_code == 200
        big_up = client.post(
            f"/api/nodes/{nid}/attachments",
            content=PNG_1X1,
            headers={"Content-Type": "image/png", "X-Filename": "big.png"},
        )
        assert big_up.status_code == 200
        assert big_up.json()["displayWidth"] == 480


def test_week_start_preference_in_dates_and_search(monkeypatch, tmp_path):
    # Sunday 2026-12-27 clearly distinguishes Sunday-start vs Monday-start weeks
    sun = date(2026, 12, 27)
    assert parse_single_date_expression("this week", sun, week_start="sunday") == ("2026-12-27", "2027-01-02")
    assert parse_single_date_expression("next week", sun, week_start="sunday") == ("2027-01-03", "2027-01-09")
    assert parse_single_date_expression("last week", sun, week_start="sunday") == ("2026-12-20", "2026-12-26")

    assert parse_single_date_expression("this week", sun, week_start="monday") == ("2026-12-21", "2026-12-27")
    assert parse_single_date_expression("next week", sun, week_start="monday") == ("2026-12-28", "2027-01-03")
    assert parse_single_date_expression("last week", sun, week_start="monday") == ("2026-12-14", "2026-12-20")

    client, _ = open_client(monkeypatch, tmp_path, "week_start_search.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        seed = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {"key": "mon21", "text": "Task 2026-12-21"},
                    {"key": "sun27", "text": "Task 2026-12-27"},
                    {"key": "mon28", "text": "Task 2026-12-28"},
                    {"key": "sun03", "text": "Task 2027-01-03"},
                ]
            },
        ).json()
        nids = seed["nodeIds"]
        pids = seed["placementIds"]

        for key, iso in (
            ("mon21", "2026-12-21"),
            ("sun27", "2026-12-27"),
            ("mon28", "2026-12-28"),
            ("sun03", "2027-01-03"),
        ):
            assert client.post(
                "/api/commands",
                json={
                    "op": "editText",
                    "nodeId": nids[key],
                    "placementId": pids[key],
                    "text": {"text": f"Task {iso}", "marks": [{"kind": "date", "start": 5, "end": 15, "date": iso}]},
                },
            ).is_success

        # Default (sunday)
        res_default = client.get("/api/search", params={"q": "this week", "today": "2026-12-27"}).json()
        assert set(res_default["hits"]) == {pids["sun27"], pids["mon28"]}

        # Explicit ?weekStart=monday overrides default
        res_mon_param = client.get(
            "/api/search",
            params={"q": "this week", "today": "2026-12-27", "weekStart": "monday"},
        ).json()
        assert set(res_mon_param["hits"]) == {pids["mon21"], pids["sun27"]}

        # Invalid ?weekStart returns 400
        assert client.get("/api/search", params={"q": "this week", "weekStart": "tuesday"}).status_code == 400

        # Persisted settings.weekStart = monday applies when ?weekStart is omitted
        assert client.put("/api/settings", json={"weekStart": "monday"}).status_code == 200
        res_persisted_this = client.get("/api/search", params={"q": "this week", "today": "2026-12-27"}).json()
        assert set(res_persisted_this["hits"]) == {pids["mon21"], pids["sun27"]}
        res_persisted_next = client.get("/api/search", params={"q": "next week", "today": "2026-12-27"}).json()
        assert set(res_persisted_next["hits"]) == {pids["mon28"], pids["sun03"]}

        # Explicit ?weekStart=sunday overrides persisted monday setting
        res_sun_override = client.get(
            "/api/search",
            params={"q": "this week", "today": "2026-12-27", "weekStart": "sunday"},
        ).json()
        assert set(res_sun_override["hits"]) == {pids["sun27"], pids["mon28"]}


def test_found_dates_endpoint_scanning_filtering_scoping_and_dedup(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path, "found_dates.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        seed = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {
                        "key": "work",
                        "text": "Work",
                        "children": [
                            {"key": "launch", "text": "Launch 2026-12-25 and 2026-12-25"},
                            {"key": "sprint", "text": "Sprint 2026-12-20 - 2026-12-24"},
                        ],
                    },
                    {"key": "personal", "text": "Dentist"},
                    {"key": "undated", "text": "No dates"},
                ]
            },
        ).json()
        nids = seed["nodeIds"]
        pids = seed["placementIds"]

        # Two identical date marks in title (should deduplicate) + a different date in note
        assert client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": nids["launch"],
                "placementId": pids["launch"],
                "text": {
                    "text": "Launch 2026-12-25 and 2026-12-25",
                    "marks": [
                        {"kind": "date", "start": 7, "end": 17, "date": "2026-12-25"},
                        {"kind": "date", "start": 22, "end": 32, "date": "2026-12-25"},
                    ],
                },
            },
        ).is_success
        assert client.post(
            "/api/commands",
            json={
                "op": "editNote",
                "nodeId": nids["launch"],
                "note": {
                    "text": "Prep 2026-12-22",
                    "marks": [{"kind": "date", "start": 5, "end": 15, "date": "2026-12-22"}],
                },
            },
        ).is_success

        # Date range in title + mark completed
        assert client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": nids["sprint"],
                "placementId": pids["sprint"],
                "text": {
                    "text": "Sprint 2026-12-20 - 2026-12-24",
                    "marks": [{"kind": "date", "start": 7, "end": 30, "date": "2026-12-20", "endDate": "2026-12-24"}],
                },
            },
        ).is_success
        assert client.post("/api/commands", json={"op": "toggleCompleted", "nodeId": nids["sprint"]}).is_success

        # Date in note under personal
        assert client.post(
            "/api/commands",
            json={
                "op": "editNote",
                "nodeId": nids["personal"],
                "note": {
                    "text": "Visit 2027-01-10",
                    "marks": [{"kind": "date", "start": 6, "end": 16, "date": "2027-01-10"}],
                },
            },
        ).is_success

        # All found dates sorted chronologically
        all_resp = client.get("/api/dates/found")
        assert all_resp.status_code == 200
        dates = all_resp.json()["dates"]
        assert len(dates) == 4
        assert [(d["placementId"], d["date"], d["endDate"], d["source"], d["completed"]) for d in dates] == [
            (pids["sprint"], "2026-12-20", "2026-12-24", "title", True),
            (pids["launch"], "2026-12-22", None, "note", False),
            (pids["launch"], "2026-12-25", None, "title", False),
            (pids["personal"], "2027-01-10", None, "note", False),
        ]
        assert dates[0]["nodeId"] == nids["sprint"]
        assert dates[0]["title"] == "Sprint 2026-12-20 - 2026-12-24"

        # Range overlap filter (?from=2026-12-23&to=2026-12-26) includes overlapping sprint (20..24) & launch title (25)
        ranged = client.get("/api/dates/found", params={"from": "2026-12-23", "to": "2026-12-26"}).json()["dates"]
        assert [(d["placementId"], d["date"], d["source"]) for d in ranged] == [
            (pids["sprint"], "2026-12-20", "title"),
            (pids["launch"], "2026-12-25", "title"),
        ]

        # Root placement scoping (?rootPlacementId=work) excludes personal
        scoped = client.get("/api/dates/found", params={"rootPlacementId": pids["work"]}).json()["dates"]
        assert pids["personal"] not in {d["placementId"] for d in scoped}
        assert len(scoped) == 3

        # Invalid dates return 400
        assert client.get("/api/dates/found", params={"from": "not-a-date"}).status_code == 400
        assert client.get("/api/dates/found", params={"to": "2026-02-30"}).status_code == 400


# ---------------------------------------------------------------------------
# 6. Verified Inline PDF Serving (GAP-02-08)
# ---------------------------------------------------------------------------


def test_verified_inline_pdf_serving_and_spoof_protection(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path, "pdf_inline.sqlite3")
    with client:
        assert client.post("/api/test/reset").is_success
        seed = client.post("/api/test/seed", json={"nodes": [{"key": "n", "text": "Docs"}]}).json()
        nid = seed["nodeIds"]["n"]

        # 1. Legitimate PDF (%PDF- magic bytes + application/pdf)
        real_pdf = client.post(
            f"/api/nodes/{nid}/attachments",
            content=VALID_PDF,
            headers={"Content-Type": "application/pdf", "X-Filename": "guide.pdf"},
        )
        assert real_pdf.status_code == 200
        pdf_id = real_pdf.json()["id"]

        # Both /file?inline=1 and /content?inline=1 serve inline application/pdf with nosniff
        for route in (f"/api/attachments/{pdf_id}/file?inline=1", f"/api/attachments/{pdf_id}/content?inline=1"):
            res = client.get(route)
            assert res.status_code == 200
            assert res.content == VALID_PDF
            assert res.headers["content-disposition"].startswith("inline;")
            assert res.headers["content-type"].startswith("application/pdf")
            assert res.headers["x-content-type-options"] == "nosniff"

        # Without inline=1 or with download=1, forced to attachment
        for route in (
            f"/api/attachments/{pdf_id}/file",
            f"/api/attachments/{pdf_id}/content",
            f"/api/attachments/{pdf_id}/file?inline=1&download=1",
        ):
            res = client.get(route)
            assert res.status_code == 200
            assert res.headers["content-disposition"].startswith("attachment;")
            assert res.headers["content-type"].startswith("application/octet-stream")
            assert res.headers["x-content-type-options"] == "nosniff"

        # 2. Spoofed PDF (HTML payload claiming application/pdf) -> forced attachment even with ?inline=1
        spoof_pdf = client.post(
            f"/api/nodes/{nid}/attachments",
            content=b"<html><script>alert('xss')</script></html>",
            headers={"Content-Type": "application/pdf", "X-Filename": "fake.pdf"},
        )
        assert spoof_pdf.status_code == 200
        spoof_id = spoof_pdf.json()["id"]
        for route in (f"/api/attachments/{spoof_id}/file?inline=1", f"/api/attachments/{spoof_id}/content?inline=1"):
            res = client.get(route)
            assert res.status_code == 200
            assert res.headers["content-disposition"].startswith("attachment;")
            assert res.headers["content-type"].startswith("application/octet-stream")
            assert res.headers["x-content-type-options"] == "nosniff"

        # 3. %PDF- bytes uploaded with non-PDF MIME (text/html) -> forced attachment even with ?inline=1
        wrong_mime = client.post(
            f"/api/nodes/{nid}/attachments",
            content=VALID_PDF,
            headers={"Content-Type": "text/html", "X-Filename": "sneaky.html"},
        )
        assert wrong_mime.status_code == 200
        wrong_id = wrong_mime.json()["id"]
        res_wrong = client.get(f"/api/attachments/{wrong_id}/file?inline=1")
        assert res_wrong.status_code == 200
        assert res_wrong.headers["content-disposition"].startswith("attachment;")
        assert res_wrong.headers["content-type"].startswith("application/octet-stream")
