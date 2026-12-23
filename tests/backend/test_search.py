import json
import os
import runpy
import sqlite3
import time
from datetime import datetime, timezone

from fastapi.testclient import TestClient

from backend.search import extract_tokens, parse_query, search_workspace


def open_client(monkeypatch, tmp_path, environment="test"):
    monkeypatch.setenv("APP_ENV", environment)
    monkeypatch.setenv("LOOMTREE_DB", str(tmp_path / "search.sqlite3"))
    return TestClient(runpy.run_path("backend/app.py")["app"])


def test_parser_and_unicode_token_extractor_match_frontend_contract():
    query = parse_query('#Today @Bob is:completed -is:incomplete -draft -#old -@eve "two words"')
    assert query["tags"] == ["today"]
    assert query["mentions"] == ["bob"]
    assert query["completion"] == ["completed"]
    assert query["excludedCompletion"] == ["incomplete"]
    assert query["excluded"] == ["draft"]
    assert query["excludedTags"] == ["old"]
    assert query["excludedMentions"] == ["eve"]
    assert query["text"] == ["two words"]

    doc = extract_tokens("Alpha #今天 #café #🔥 #idea💡 @alice @用户_一 @Patrick🦊 https://example.com/#今天 bob@example.com `#今天`")
    assert {"今天", "café", "🔥", "idea💡"}.issubset(doc["tags"])
    assert {"alice", "用户_一", "patrick🦊"}.issubset(doc["mentions"])
    assert "example" not in doc["tags"]
    assert "example" not in doc["mentions"]

    emoji_query = parse_query("#🔥 #idea💡 @Patrick🦊")
    assert emoji_query["tags"] == ["🔥", "idea💡"]
    assert emoji_query["mentions"] == ["patrick🦊"]


def test_search_api_prunes_collapsed_ancestors_and_matches_notes_exclusions_and_completion(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [{
            "key": "parent", "text": "Parent", "collapsed": True, "children": [
                {"key": "alpha", "text": "Alpha #p1 @alice"},
                {"key": "done", "text": "Done #p1", "children": [{"key": "nested", "text": "Nested #p1"}]},
            ]
        }, {"key": "sibling", "text": "Sibling #other"}]}).json()
        placement_ids = ids["placementIds"]
        node_ids = ids["nodeIds"]

        assert client.post("/api/commands", json={
            "op": "editNote", "nodeId": node_ids["alpha"],
            "note": {"text": "secret note #今天", "marks": []},
        }).is_success
        compact = client.post("/api/commands", json={
            "op": "toggleCompleted", "nodeId": node_ids["done"],
        })
        assert compact.is_success

        tags = client.get("/api/search", params={"q": "#p1"}).json()
        assert [row["placementId"] for row in tags["rows"]] == [
            placement_ids["parent"], placement_ids["alpha"], placement_ids["done"], placement_ids["nested"],
        ]
        assert tags["rows"][0]["collapsed"] is True
        assert tags["hits"] == [placement_ids["alpha"], placement_ids["done"], placement_ids["nested"]]
        assert tags["matchCount"] == 3

        notes = client.get("/api/search", params={"q": "secret"}).json()
        assert [row["placementId"] for row in notes["rows"]] == [placement_ids["parent"], placement_ids["alpha"]]
        assert notes["rows"][1]["matchedIn"] == {"text": False, "note": True}

        unicode_tag = client.get("/api/search", params={"q": "#今天"}).json()
        assert unicode_tag["hits"] == [placement_ids["alpha"]]
        assert client.get("/api/search", params={"q": "#今"}).json()["hits"] == []
        assert client.get("/api/search", params={"q": "#example"}).json()["hits"] == []
        assert client.get("/api/search", params={"q": "@example"}).json()["hits"] == []

        excluded = client.get("/api/search", params={"q": "#p1 -nested"}).json()
        assert placement_ids["nested"] not in excluded["hits"]
        assert placement_ids["alpha"] in excluded["hits"]

        completed = client.get("/api/search", params={"q": "is:completed"}).json()
        assert completed["hits"] == [placement_ids["done"]]
        assert [row["placementId"] for row in completed["rows"]] == [
            placement_ids["parent"], placement_ids["done"],
        ]
        hidden = client.get("/api/search", params={"q": "#p1", "showCompleted": "false"}).json()
        assert placement_ids["done"] not in hidden["hits"]
        assert placement_ids["nested"] not in hidden["hits"]
        explicit_hidden = client.get("/api/search", params={"q": "#p1 is:completed", "showCompleted": "false"}).json()
        assert placement_ids["done"] in explicit_hidden["hits"]

        alias_complete = client.get("/api/search", params={"q": "is:complete", "showCompleted": "false"}).json()
        assert alias_complete["hits"] == [placement_ids["done"]]

        union_or = client.get("/api/search", params={"q": "#other OR @alice"}).json()
        assert union_or["hits"] == [placement_ids["alpha"], placement_ids["sibling"]]


def test_search_api_orders_binary_ranks_and_keeps_both_mirror_placements(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [
            {"key": "source", "text": "Shared #dup"},
            {"key": "section", "text": "Section"},
        ]}).json()
        for rank in ["a", "B", "A", "10", "2"]:
            assert client.post("/api/commands", json={
                "op": "createPlacement", "parentPlacementId": "home", "rank": rank,
                "text": {"text": f"Item {rank}", "marks": []},
            }).is_success
        created = client.get("/api/workspace").json()
        ordered = [
            p for p in created["placements"]
            if p["parentPlacementId"] == "home" and p["rank"] in {"a", "B", "A", "10", "2"}
        ]
        assert [p["rank"] for p in sorted(ordered, key=lambda p: (p["rank"], p["id"]))] == ["10", "2", "A", "B", "a"]
        rows = client.get("/api/search", params={"q": "Item"}).json()["rows"]
        assert [row["rank"] for row in rows] == ["10", "2", "A", "B", "a"]

        mirror = client.post("/api/commands", json={
            "op": "createMirror", "nodeId": ids["nodeIds"]["source"],
            "parentPlacementId": ids["placementIds"]["section"], "rank": "a",
        })
        assert mirror.is_success
        mirrored = client.get("/api/search", params={"q": "#dup"}).json()
        assert len(mirrored["hits"]) == 2
        source_placements = [p["placementId"] for p in mirrored["rows"] if p["nodeId"] == ids["nodeIds"]["source"]]
        assert len(set(source_placements)) == 2


def test_search_production_route_is_available_without_test_controls(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path, "production") as client:
        assert client.post("/api/test/reset").status_code == 404
        result = client.get("/api/search", params={"q": "anything"})
        assert result.status_code == 200
        assert result.json()["rows"] == []


def test_search_projection_benchmark_10k_nodes_and_1k_matches(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        db_path = os.environ["LOOMTREE_DB"]
        timestamp = datetime.now(timezone.utc).isoformat()
        empty_note = json.dumps({"text": "", "marks": []})
        with sqlite3.connect(db_path) as db:
            db.execute("PRAGMA foreign_keys = ON")
            for parent_index in range(100):
                parent_node = f"bp-{parent_index}"
                parent_placement = f"bpp-{parent_index}"
                db.execute(
                    "INSERT INTO nodes(id, text_json, note_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                    (parent_node, json.dumps({"text": "Bucket", "marks": []}), empty_note, timestamp, timestamp),
                )
                db.execute(
                    "INSERT INTO placements(id, parent_placement_id, node_id, kind, rank, created_at, updated_at) "
                    "VALUES (?, 'home', ?, 'mirror', ?, ?, ?)",
                    (parent_placement, parent_node, f"r{parent_index:03d}", timestamp, timestamp),
                )
                for child_index in range(100):
                    index = parent_index * 100 + child_index
                    text = f"Item {index} " + ("#needle" if child_index < 10 else "#other")
                    node_id = f"bn-{index}"
                    db.execute(
                        "INSERT INTO nodes(id, text_json, note_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                        (node_id, json.dumps({"text": text, "marks": []}), empty_note, timestamp, timestamp),
                    )
                    db.execute(
                        "INSERT INTO placements(id, parent_placement_id, node_id, kind, rank, created_at, updated_at) "
                        "VALUES (?, ?, ?, 'mirror', ?, ?, ?)",
                        (f"bp-{index}", parent_placement, node_id, f"c{child_index:03d}", timestamp, timestamp),
                    )
            db.commit()

        timings = []
        for _ in range(5):
            start = time.perf_counter()
            with sqlite3.connect(db_path) as db:
                db.row_factory = sqlite3.Row
                result = search_workspace(db, "#needle")
            timings.append((time.perf_counter() - start) * 1000)
            assert result["matchCount"] == 1000
            assert len(result["rows"]) == 1100
        timings.sort()
        p95 = timings[min(len(timings) - 1, int(len(timings) * 0.95))]
        assert p95 < 2000, f"backend search p95 {p95:.2f}ms exceeded 2000ms budget"


def test_search_api_property_operators_in_note_and_nested_hierarchy(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [
            {
                "key": "projects", "text": "Projects #high", "children": [
                    {
                        "key": "seo", "text": "SEO checklist", "children": [
                            {"key": "sam", "text": "Audit landing @sam #p1"},
                        ],
                    },
                    {"key": "shared", "text": "Shared item"},
                ],
            },
            {
                "key": "personal", "text": "Personal", "children": [
                    {"key": "milk", "text": "Buy milk #p1"},
                ],
            },
        ]}).json()
        pids = ids["placementIds"]
        nids = ids["nodeIds"]

        # Add note, board layout, mirror, attachment, and internal link (backlink)
        assert client.post("/api/commands", json={
            "op": "editNote", "nodeId": nids["seo"],
            "note": {"text": "secret note body", "marks": []},
        }).is_success
        assert client.post("/api/commands", json={
            "op": "setLayoutMode", "nodeId": nids["projects"], "layoutMode": "board",
        }).is_success
        assert client.post("/api/commands", json={
            "op": "createMirror", "nodeId": nids["shared"],
            "parentPlacementId": pids["personal"], "rank": "z",
        }).is_success
        assert client.post("/api/commands", json={
            "op": "editText", "nodeId": nids["milk"], "placementId": pids["milk"],
            "text": {
                "text": "Buy milk #p1 see [[SEO checklist]]",
                "marks": [{"kind": "reference", "start": 17, "end": 34, "target": nids["seo"]}],
            },
        }).is_success
        upload = client.post(
            f"/api/nodes/{nids['sam']}/attachments",
            content=b"\x89PNG\r\n\x1a\n" + b"\x00" * 32,
            headers={"Content-Type": "image/png", "X-Filename": "shot.png"},
        )
        assert upload.is_success

        assert client.get("/api/search", params={"q": "has:note"}).json()["hits"] == [pids["seo"]]
        assert client.get("/api/search", params={"q": "in:note:secret"}).json()["hits"] == [pids["seo"]]
        assert client.get("/api/search", params={"q": "is:board"}).json()["hits"] == [pids["projects"]]
        assert len(client.get("/api/search", params={"q": "is:mirror"}).json()["hits"]) == 2
        assert client.get("/api/search", params={"q": "is:backlinks"}).json()["hits"] == [pids["seo"]]
        assert client.get("/api/search", params={"q": "has:file"}).json()["hits"] == [pids["sam"]]
        assert client.get("/api/search", params={"q": "has:image"}).json()["hits"] == [pids["sam"]]
        assert client.get("/api/search", params={"q": "Projects > #p1"}).json()["hits"] == [pids["sam"]]
        assert client.get("/api/search", params={"q": "#high > SEO > @sam"}).json()["hits"] == [pids["sam"]]
        assert client.get("/api/search", params={"q": "Personal > #p1"}).json()["hits"] == [pids["milk"]]
        assert client.get("/api/search", params={"q": "Personal > @sam"}).json()["hits"] == []

        # Code block layoutMode + is:code-block search + inline code mark
        assert client.post("/api/commands", json={
            "op": "setLayoutMode", "nodeId": nids["shared"], "layoutMode": "code",
        }).is_success
        assert client.post("/api/commands", json={
            "op": "editText", "nodeId": nids["shared"], "placementId": pids["shared"],
            "text": {"text": "def hello():\n    return 42", "marks": []},
        }).is_success
        code_hits = client.get("/api/search", params={"q": "is:code-block return"}).json()["hits"]
        assert len(code_hits) == 2  # mirrored in projects and personal

        assert client.post("/api/commands", json={
            "op": "editText", "nodeId": nids["sam"], "placementId": pids["sam"],
            "text": {
                "text": "Run npm test",
                "marks": [{"kind": "code", "start": 4, "end": 12}],
            },
        }).is_success


def test_search_api_date_marks_validation_and_date_queries(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [
            {"key": "a", "text": "Release 2026-12-23"},
            {"key": "b", "text": "Holiday 2026-12-25"},
            {"key": "c", "text": "Sprint 2026-12-28 - 2027-01-01"},
            {"key": "d", "text": "No date here"},
        ]}).json()
        pids = ids["placementIds"]
        nids = ids["nodeIds"]

        # Invalid date mark rejected
        bad = client.post("/api/commands", json={
            "op": "editText", "nodeId": nids["a"], "placementId": pids["a"],
            "text": {"text": "Bad 2026-02-30", "marks": [{"kind": "date", "start": 4, "end": 14, "date": "2026-02-30"}]},
        })
        assert bad.status_code == 400

        # Valid single & range date marks persisted
        assert client.post("/api/commands", json={
            "op": "editText", "nodeId": nids["a"], "placementId": pids["a"],
            "text": {"text": "Release 2026-12-23", "marks": [{"kind": "date", "start": 8, "end": 18, "date": "2026-12-23"}]},
        }).is_success
        assert client.post("/api/commands", json={
            "op": "editText", "nodeId": nids["b"], "placementId": pids["b"],
            "text": {"text": "Holiday 2026-12-25", "marks": [{"kind": "date", "start": 8, "end": 18, "date": "2026-12-25"}]},
        }).is_success
        assert client.post("/api/commands", json={
            "op": "editText", "nodeId": nids["c"], "placementId": pids["c"],
            "text": {
                "text": "Sprint 2026-12-28 - 2027-01-01",
                "marks": [{"kind": "date", "start": 7, "end": 30, "date": "2026-12-28", "endDate": "2027-01-01"}],
            },
        }).is_success

        assert client.get("/api/search", params={"q": "has:date"}).json()["hits"] == [pids["a"], pids["b"], pids["c"]]
        assert client.get("/api/search", params={"q": "-has:date"}).json()["hits"] == [pids["d"]]
        assert client.get("/api/search", params={"q": "date:2026-12-25"}).json()["hits"] == [pids["b"]]
        assert client.get("/api/search", params={"q": "date:12/25/2026"}).json()["hits"] == [pids["b"]]
        assert client.get("/api/search", params={"q": "date:2026-12-30"}).json()["hits"] == [pids["c"]]
        assert client.get("/api/search", params={"q": "date-before:2026-12-25"}).json()["hits"] == [pids["a"]]
        assert client.get("/api/search", params={"q": "date-after:2026-12-25"}).json()["hits"] == [pids["c"]]
        assert client.get("/api/search", params={"q": "day-of-week:friday"}).json()["hits"] == [pids["b"], pids["c"]]
        assert client.get("/api/search", params={"q": "2026-12-23 - 2026-12-26"}).json()["hits"] == [pids["a"], pids["b"]]

        # Semantic month, month+day, month+year, year, and negated bare date queries (matching Workflowy)
        assert client.get("/api/search", params={"q": "Dec"}).json()["hits"] == [pids["a"], pids["b"], pids["c"]]
        assert client.get("/api/search", params={"q": "December"}).json()["hits"] == [pids["a"], pids["b"], pids["c"]]
        assert client.get("/api/search", params={"q": "Jan"}).json()["hits"] == [pids["c"]]
        assert client.get("/api/search", params={"q": "Dec 25"}).json()["hits"] == [pids["b"]]
        assert client.get("/api/search", params={"q": "Dec 2026"}).json()["hits"] == [pids["a"], pids["b"], pids["c"]]
        assert client.get("/api/search", params={"q": "2027"}).json()["hits"] == [pids["c"]]
        assert client.get("/api/search", params={"q": "-Dec"}).json()["hits"] == []
        assert client.get("/api/search", params={"q": "-Jan"}).json()["hits"] == [pids["a"], pids["b"]]
        assert client.get("/api/search", params={"q": "-date:2026-12-25"}).json()["hits"] == [pids["a"], pids["c"], pids["d"]]
