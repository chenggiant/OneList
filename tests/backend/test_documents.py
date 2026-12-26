import runpy
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient


def open_client(monkeypatch, tmp_path):
    database = tmp_path / "documents.sqlite3"
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOOMTREE_DB", str(database))
    client = TestClient(runpy.run_path("backend/app.py")["app"])
    return client, database


def seed(client, nodes):
    response = client.post("/api/test/seed", json={"nodes": nodes})
    assert response.is_success, response.text
    return response.json()


def edit_text(client, node_id, text, **extra):
    payload = {"op": "editText", "nodeId": node_id, "text": text, **extra}
    return client.post("/api/commands", json=payload)


def edit_note(client, node_id, note, **extra):
    payload = {"op": "editNote", "nodeId": node_id, "note": note, **extra}
    return client.post("/api/commands", json=payload)


def operation_count(database):
    with sqlite3.connect(database) as db:
        return db.execute("SELECT COUNT(*) FROM operations").fetchone()[0]


def test_rich_text_boundary_validation_rejects_bad_documents_and_keeps_state(monkeypatch, tmp_path):
    client, database = open_client(monkeypatch, tmp_path)
    with client:
        ids = seed(client, [{"key": "source", "text": "Source"}, {"key": "target", "text": "Target"}])
        source = ids["nodeIds"]["source"]
        target = ids["nodeIds"]["target"]
        assert edit_text(client, source, {"text": "See [[Target]]", "marks": []}).is_success
        before = client.get("/api/workspace").json()
        links = client.get(f"/api/nodes/{target}/backlinks").json()
        operations = operation_count(database)

        invalid_documents = [
            "plain string",
            {"text": "ok"},
            {"text": "ok", "marks": [], "extra": True},
            {"text": 5, "marks": []},
            {"text": "ok", "marks": "nope"},
            {"text": "ok", "marks": [{"kind": "unknown_mark", "start": 0, "end": 1}]},
            {"text": "ok", "marks": [{"kind": "bold", "start": 0, "end": 1, "href": "https://example.com"}]},
            {"text": "ok", "marks": [{"kind": "bold", "start": False, "end": 1}]},
            {"text": "ok", "marks": [{"kind": "bold", "start": -1, "end": 1}]},
            {"text": "ok", "marks": [{"kind": "bold", "start": 1, "end": 1}]},
            {"text": "ok", "marks": [{"kind": "bold", "start": 0, "end": 3}]},
            {"text": "😀", "marks": [{"kind": "bold", "start": 0, "end": 1}]},
            {"text": "ok", "marks": [{"kind": "link", "start": 0, "end": 2, "href": "javascript:alert(1)"}]},
            {"text": "ok", "marks": [{"kind": "link", "start": 0, "end": 2, "href": "data:text/html,bad"}]},
            {"text": "ok", "marks": [{"kind": "link", "start": 0, "end": 2, "href": "vbscript:bad"}]},
            {"text": "ok", "marks": [{"kind": "link", "start": 0, "end": 2, "href": "file:///etc/passwd"}]},
            {"text": "ok", "marks": [{"kind": "link", "start": 0, "end": 2, "href": "//example.com"}]},
            {"text": "ok", "marks": [{"kind": "link", "start": 0, "end": 2, "href": " javascript:alert(1)"}]},
            {"text": "ok", "marks": [{"kind": "link", "start": 0, "end": 2, "href": "https://"}]},
            {"text": "ok", "marks": [{"kind": "tag", "start": 0, "end": 2, "value": ""}]},
            {"text": "ok", "marks": [{"kind": "mention", "start": 0, "end": 2, "value": 7}]},
            {"text": "ok", "marks": [{"kind": "reference", "start": 0, "end": 2, "target": ""}]},
        ]
        for invalid in invalid_documents:
            assert edit_text(client, source, invalid).status_code == 400, invalid
            assert edit_note(client, source, invalid).status_code == 400, invalid
            assert client.get("/api/workspace").json() == before
            assert client.get(f"/api/nodes/{target}/backlinks").json() == links
            assert operation_count(database) == operations

        safe_marks = [
            {"kind": "bold", "start": 0, "end": 2},
            {"kind": "italic", "start": 0, "end": 2},
            {"kind": "underline", "start": 0, "end": 2},
            {"kind": "link", "start": 0, "end": 2, "href": "https://example.com/path?q=1#ok"},
            {"kind": "link", "start": 0, "end": 2, "href": "http://example.com"},
            {"kind": "link", "start": 0, "end": 2, "href": "mailto:user@example.com"},
            {"kind": "tag", "start": 0, "end": 2, "value": "tag"},
            {"kind": "mention", "start": 0, "end": 2, "value": "person"},
            {"kind": "reference", "start": 0, "end": 2, "target": target},
        ]
        response = edit_text(client, source, {"text": "ok", "marks": safe_marks})
        assert response.is_success, response.text
        node = next(n for n in response.json()["snapshot"]["nodes"] if n["id"] == source)
        assert node["text"]["marks"] == safe_marks


def test_utf16_offsets_for_marks_cursors_and_emoji_backlinks(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path)
    with client:
        ids = seed(client, [
            {"key": "source", "text": "😀a"},
            {"key": "target", "text": "Target"},
        ])
        source = ids["nodeIds"]["source"]
        source_placement = ids["placementIds"]["source"]
        target = ids["nodeIds"]["target"]

        response = edit_text(
            client,
            source,
            {"text": "😀bold [[Target]]", "marks": [{"kind": "bold", "start": 3, "end": 7}]},
            placementId=source_placement,
            beforeCursor={"placementId": source_placement, "start": 2, "end": 3},
            cursor={"placementId": source_placement, "start": 17, "end": 17},
        )
        assert response.is_success, response.text
        node = next(n for n in response.json()["snapshot"]["nodes"] if n["id"] == source)
        assert node["text"]["marks"] == [{"kind": "bold", "start": 3, "end": 7}]
        links = client.get(f"/api/nodes/{target}/backlinks").json()
        assert links == [{
            "source_node_id": source,
            "target_node_id": target,
            "start_offset": 7,
            "end_offset": 17,
            "display_text": "[[Target]]",
        }]

        bad_cursor = edit_text(
            client,
            source,
            {"text": "😀bold [[Target]]", "marks": []},
            cursor={"placementId": source_placement, "start": 19, "end": 19},
        )
        assert bad_cursor.status_code == 400
        bad_before = edit_text(
            client,
            source,
            {"text": "😀done", "marks": []},
            beforeCursor={"placementId": source_placement, "start": 18, "end": 18},
            cursor={"placementId": source_placement, "start": 6, "end": 6},
        )
        assert bad_before.status_code == 400

        undone = client.post("/api/history/undo").json()
        assert undone["cursor"] == {"placementId": source_placement, "start": 2, "end": 3}
        redone = client.post("/api/history/redo").json()
        assert redone["cursor"] == {"placementId": source_placement, "start": 17, "end": 17}


def test_backlinks_use_reference_marks_fallback_syntax_and_atomic_replacement(monkeypatch, tmp_path):
    client, database = open_client(monkeypatch, tmp_path)
    with client:
        ids = seed(client, [
            {"key": "source", "text": "Source"},
            {"key": "a", "text": "A"},
            {"key": "b", "text": "B"},
        ])
        source = ids["nodeIds"]["source"]
        a = ids["nodeIds"]["a"]
        b = ids["nodeIds"]["b"]
        linked = "[[A]] [[B]] [[B]] [[Broken [[A] ]"
        raw = edit_text(client, source, {"text": linked, "marks": []})
        assert raw.is_success, raw.text
        assert client.get(f"/api/nodes/{a}/backlinks").json() == [{
            "source_node_id": source, "target_node_id": a,
            "start_offset": 0, "end_offset": 5, "display_text": "[[A]]",
        }]
        assert client.get(f"/api/nodes/{b}/backlinks").json() == [
            {"source_node_id": source, "target_node_id": b, "start_offset": 6, "end_offset": 11, "display_text": "[[B]]"},
            {"source_node_id": source, "target_node_id": b, "start_offset": 12, "end_offset": 17, "display_text": "[[B]]"},
        ]

        explicit = edit_text(client, source, {
            "text": "See [[Old title]]",
            "marks": [{"kind": "reference", "start": 4, "end": 17, "target": a}],
        })
        assert explicit.is_success, explicit.text
        assert client.get(f"/api/nodes/{a}/backlinks").json() == [{
            "source_node_id": source, "target_node_id": a,
            "start_offset": 4, "end_offset": 17, "display_text": "[[Old title]]",
        }]
        assert client.get(f"/api/nodes/{b}/backlinks").json() == []

        rename = edit_text(client, a, {"text": "Renamed", "marks": []})
        assert rename.is_success
        assert client.get(f"/api/nodes/{a}/backlinks").json()[0]["source_node_id"] == source

        rejected = edit_text(client, source, {"text": "[[B]]", "marks": [{"kind": "link", "start": 0, "end": 5, "href": "javascript:x"}]})
        assert rejected.status_code == 400
        assert client.get(f"/api/nodes/{a}/backlinks").json()[0]["source_node_id"] == source

        with sqlite3.connect(database) as db:
            db.execute("PRAGMA foreign_keys = ON")
            db.execute("DELETE FROM nodes WHERE id = ?", (a,))
        assert client.get(f"/api/nodes/{a}/backlinks").json() == []

        new_a = client.post("/api/commands", json={
            "op": "createPlacement", "parentPlacementId": "home", "rank": "z", "text": "A",
        }).json()
        new_a_id = next(p["nodeId"] for p in new_a["snapshot"]["placements"] if p["nodeId"] and p["nodeId"] != source and p["nodeId"] != b)
        assert edit_text(client, source, {
            "text": "See [[Old title]]",
            "marks": [{"kind": "reference", "start": 4, "end": 17, "target": a}],
        }).is_success
        assert client.get(f"/api/nodes/{new_a_id}/backlinks").json() == []
        assert client.get(f"/api/nodes/{b}/backlinks").json() == []


def test_split_preserves_marks_on_both_sides_and_rebuilds_backlinks(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path)
    with client:
        ids = seed(client, [
            {"key": "source", "text": "ab😀cd"},
            {"key": "target", "text": "Target"},
        ])
        source = ids["nodeIds"]["source"]
        placement = ids["placementIds"]["source"]
        target = ids["nodeIds"]["target"]
        text = "ab😀cd [[Target]]"
        marks = [
            {"kind": "bold", "start": 1, "end": 6},
            {"kind": "italic", "start": 4, "end": 5},
            {"kind": "link", "start": 0, "end": 6, "href": "https://example.com"},
            {"kind": "reference", "start": 7, "end": 17, "target": target},
        ]
        assert edit_text(client, source, {"text": text, "marks": marks}).is_success
        before_split = client.post("/api/commands", json={
            "op": "splitPlacement", "placementId": placement,
            "offset": 3, "parentPlacementId": "home", "rank": "zz",
        })
        assert before_split.status_code == 400

        split = client.post("/api/commands", json={
            "op": "splitPlacement", "placementId": placement,
            "offset": 4, "parentPlacementId": "home", "rank": "zz",
        })
        assert split.is_success, split.text
        snapshot = split.json()["snapshot"]
        nodes = {node["id"]: node for node in snapshot["nodes"]}
        assert nodes[source]["text"]["text"] == "ab😀"
        assert nodes[source]["text"]["marks"] == [
            {"kind": "bold", "start": 1, "end": 4},
            {"kind": "link", "start": 0, "end": 4, "href": "https://example.com"},
        ]
        right_placement = next(p for p in snapshot["placements"] if p["parentPlacementId"] == "home" and p["rank"] == "zz")
        right_node = nodes[right_placement["nodeId"]]
        assert right_node["text"]["text"] == "cd [[Target]]"
        assert right_node["text"]["marks"] == [
            {"kind": "bold", "start": 0, "end": 2},
            {"kind": "italic", "start": 0, "end": 1},
            {"kind": "link", "start": 0, "end": 2, "href": "https://example.com"},
            {"kind": "reference", "start": 3, "end": 13, "target": target},
        ]
        links = client.get(f"/api/nodes/{target}/backlinks").json()
        assert links == [{
            "source_node_id": right_placement["nodeId"], "target_node_id": target,
            "start_offset": 3, "end_offset": 13, "display_text": "[[Target]]",
        }]


def test_typing_groups_coalesce_within_window_and_break_boundaries(monkeypatch, tmp_path):
    client, database = open_client(monkeypatch, tmp_path)
    with client:
        ids = seed(client, [
            {"key": "source", "text": "Start"},
            {"key": "target", "text": "Target"},
        ])
        source = ids["nodeIds"]["source"]
        placement = ids["placementIds"]["source"]
        target = ids["nodeIds"]["target"]
        mirror = client.post("/api/commands", json={
            "op": "createMirror", "nodeId": source, "parentPlacementId": "home", "rank": "z",
        }).json()
        mirror_placement = next(
            p["id"] for p in mirror["snapshot"]["placements"]
            if p["nodeId"] == source and p["id"] != placement
        )

        first_cursor = {"placementId": placement, "start": 1, "end": 1}
        last_cursor = {"placementId": placement, "start": 14, "end": 14}
        assert edit_text(
            client, source, {"text": "S", "marks": []},
            placementId=placement, beforeCursor={"placementId": placement, "start": 0, "end": 0},
            cursor=first_cursor, typingGroup="group-1",
        ).is_success
        assert edit_text(
            client, source, {"text": "See [[Target]]", "marks": []},
            placementId=placement, cursor=last_cursor, typingGroup="group-1",
        ).is_success
        assert operation_count(database) == 2
        assert client.get(f"/api/nodes/{target}/backlinks").json()[0]["start_offset"] == 4
        undone = client.post("/api/history/undo").json()
        assert undone["cursor"] == {"placementId": placement, "start": 0, "end": 0}
        assert next(n for n in undone["snapshot"]["nodes"] if n["id"] == source)["text"]["text"] == "Start"
        assert client.get(f"/api/nodes/{target}/backlinks").json() == []
        redone = client.post("/api/history/redo").json()
        assert redone["cursor"] == last_cursor
        assert next(n for n in redone["snapshot"]["nodes"] if n["id"] == source)["text"]["text"] == "See [[Target]]"
        assert client.get(f"/api/nodes/{target}/backlinks").json()[0]["start_offset"] == 4

        assert edit_text(client, source, {"text": "one", "marks": []}, placementId=placement, typingGroup="group-2").is_success
        assert edit_text(client, source, {"text": "two", "marks": []}, placementId=mirror_placement, typingGroup="group-2").is_success
        assert operation_count(database) == 4

        assert edit_text(client, source, {"text": "three", "marks": []}, placementId=placement, typingGroup="group-2").is_success
        assert edit_note(client, source, {"text": "note", "marks": []}, placementId=placement, typingGroup="group-2").is_success
        assert operation_count(database) == 6

        assert client.post("/api/commands", json={"op": "toggleCompleted", "nodeId": source}).is_success
        assert edit_text(client, source, {"text": "four", "marks": []}, placementId=placement, typingGroup="group-2").is_success
        assert operation_count(database) == 8

        assert edit_text(client, source, {"text": "older", "marks": []}, placementId=placement, typingGroup="group-3").is_success
        stale = (datetime.now(timezone.utc) - timedelta(seconds=2)).isoformat()
        with sqlite3.connect(database) as db:
            db.execute("UPDATE operations SET created_at = ? WHERE sequence = (SELECT MAX(sequence) FROM operations)", (stale,))
        assert edit_text(client, source, {"text": "newer", "marks": []}, placementId=placement, typingGroup="group-3").is_success
        assert operation_count(database) == 10

        assert edit_text(client, source, {"text": "g4a", "marks": []}, placementId=placement, typingGroup="g4").is_success
        assert edit_text(client, source, {"text": "g4b", "marks": []}, placementId=placement, typingGroup="g5").is_success
        assert operation_count(database) == 12

        assert client.post("/api/history/undo").is_success
        assert client.post("/api/history/undo").is_success
        assert client.post("/api/history/redo").is_success
        after_redo = edit_text(client, source, {"text": "after-redo", "marks": []}, placementId=placement, typingGroup="g4")
        assert after_redo.is_success
        assert operation_count(database) == 12

        assert edit_text(client, source, {"text": "bad", "marks": []}, typingGroup=7).status_code == 400


def test_note_typing_group_coalesces_and_undoes_as_one_batch(monkeypatch, tmp_path):
    client, database = open_client(monkeypatch, tmp_path)
    with client:
        ids = seed(client, [{"key": "task", "text": "Task"}])
        node_id = ids["nodeIds"]["task"]
        placement = ids["placementIds"]["task"]
        assert edit_note(
            client, node_id, {"text": "Line 1", "marks": []},
            placementId=placement,
            cursor={"placementId": placement, "start": 6, "end": 6},
            typingGroup="note-group",
        ).is_success
        assert edit_note(
            client, node_id, {"text": "Line 1\nLine 2", "marks": []},
            placementId=placement,
            cursor={"placementId": placement, "start": 13, "end": 13},
            typingGroup="note-group",
        ).is_success
        assert operation_count(database) == 1
        undone = client.post("/api/history/undo").json()
        assert next(n for n in undone["snapshot"]["nodes"] if n["id"] == node_id)["note"]["text"] == ""
        redone = client.post("/api/history/redo").json()
        assert next(n for n in redone["snapshot"]["nodes"] if n["id"] == node_id)["note"]["text"] == "Line 1\nLine 2"


def test_create_placement_accepts_and_validates_rich_text(monkeypatch, tmp_path):
    client, _ = open_client(monkeypatch, tmp_path)
    with client:
        response = client.post("/api/commands", json={
            "op": "createPlacement", "parentPlacementId": "home", "rank": "a",
            "text": {"text": "hello", "marks": [{"kind": "bold", "start": 0, "end": 5}]},
        })
        assert response.is_success, response.text
        node = response.json()["snapshot"]["nodes"][0]
        assert node["text"] == {"text": "hello", "marks": [{"kind": "bold", "start": 0, "end": 5}]}
        invalid = client.post("/api/commands", json={
            "op": "createPlacement", "parentPlacementId": "home", "rank": "b",
            "text": {"text": "hello", "marks": [{"kind": "link", "start": 0, "end": 5, "href": "javascript:x"}]},
        })
        assert invalid.status_code == 400
        assert len(client.get("/api/workspace").json()["nodes"]) == 1
