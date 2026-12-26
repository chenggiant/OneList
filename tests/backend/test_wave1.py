import runpy

import pytest
from fastapi.testclient import TestClient

from backend.documents import (
    DocumentError,
    VALID_TEXT_COLORS,
    parse_rich_text,
    split_rich_text,
)
from backend.search import parse_query


def open_client(monkeypatch, tmp_path):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOOMTREE_DB", str(tmp_path / "wave1.sqlite3"))
    return TestClient(runpy.run_path("backend/app.py")["app"])


def test_documents_strike_color_highlight_validation_and_split():
    # All 10 official Workflowy colors are accepted for both color and highlight
    for color in VALID_TEXT_COLORS:
        doc = parse_rich_text({
            "text": "Hello world",
            "marks": [
                {"kind": "strike", "start": 0, "end": 5},
                {"kind": "color", "start": 0, "end": 11, "color": color},
                {"kind": "highlight", "start": 6, "end": 11, "color": color},
            ],
        })
        assert len(doc["marks"]) == 3
        assert doc["marks"][1]["color"] == color
        assert doc["marks"][2]["color"] == color

    # Invalid / unsafe colors and malformed fields are rejected
    for bad_mark in (
        {"kind": "color", "start": 0, "end": 5, "color": "#ff0000"},
        {"kind": "color", "start": 0, "end": 5, "color": "red; background:url(x)"},
        {"kind": "highlight", "start": 0, "end": 5, "color": "magenta"},
        {"kind": "highlight", "start": 0, "end": 5, "color": ""},
        {"kind": "color", "start": 0, "end": 5, "color": 123},
        {"kind": "color", "start": 0, "end": 5},
        {"kind": "strike", "start": 0, "end": 5, "color": "red"},
    ):
        with pytest.raises(DocumentError):
            parse_rich_text({"text": "Hello world", "marks": [bad_mark]})

    # split_rich_text clips strike, color, and highlight cleanly across split offset (including emoji UTF-16)
    rich = {
        "text": "Hi 🎉 world",
        "marks": [
            {"kind": "strike", "start": 0, "end": 11},
            {"kind": "color", "start": 0, "end": 11, "color": "blue"},
            {"kind": "highlight", "start": 3, "end": 11, "color": "yellow"},
        ],
    }
    # Split right after "Hi 🎉" (UTF-16 offset 5: 'H'(1) + 'i'(1) + ' '(1) + '🎉'(2) = 5)
    left, right = split_rich_text(rich, 5)
    assert left == {
        "text": "Hi 🎉",
        "marks": [
            {"kind": "strike", "start": 0, "end": 5},
            {"kind": "color", "start": 0, "end": 5, "color": "blue"},
            {"kind": "highlight", "start": 3, "end": 5, "color": "yellow"},
        ],
    }
    assert right == {
        "text": " world",
        "marks": [
            {"kind": "strike", "start": 0, "end": 6},
            {"kind": "color", "start": 0, "end": 6, "color": "blue"},
            {"kind": "highlight", "start": 0, "end": 6, "color": "yellow"},
        ],
    }


def test_api_marks_persistence_split_merge_undo_and_opml_roundtrip(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [
            {"key": "rich", "text": "Ship legacy feature"},
            {"key": "code", "text": "def greet():\n    return 42"},
        ]}).json()
        pids = ids["placementIds"]
        nids = ids["nodeIds"]

        # Reject invalid color via HTTP 400
        bad = client.post("/api/commands", json={
            "op": "editText",
            "nodeId": nids["rich"],
            "placementId": pids["rich"],
            "text": {
                "text": "Ship legacy feature",
                "marks": [{"kind": "color", "start": 0, "end": 4, "color": "javascript:alert(1)"}],
            },
        })
        assert bad.status_code == 400

        # Persist strike, color, and highlight on text and note
        text_marks = [
            {"kind": "strike", "start": 5, "end": 11},
            {"kind": "color", "start": 0, "end": 19, "color": "purple"},
            {"kind": "highlight", "start": 12, "end": 19, "color": "yellow"},
        ]
        note_marks = [
            {"kind": "strike", "start": 0, "end": 3},
            {"kind": "color", "start": 4, "end": 8, "color": "teal"},
            {"kind": "highlight", "start": 4, "end": 8, "color": "green"},
        ]
        assert client.post("/api/commands", json={
            "op": "editText",
            "nodeId": nids["rich"],
            "placementId": pids["rich"],
            "text": {"text": "Ship legacy feature", "marks": text_marks},
        }).is_success
        assert client.post("/api/commands", json={
            "op": "editNote",
            "nodeId": nids["rich"],
            "placementId": pids["rich"],
            "note": {"text": "Old note", "marks": note_marks},
        }).is_success
        assert client.post("/api/commands", json={
            "op": "setLayoutMode",
            "nodeId": nids["code"],
            "layoutMode": "code",
        }).is_success

        before = client.get("/api/workspace").json()

        # OPML round-trip preserves strike, color, highlight marks AND literal \n inside code blocks
        opml = client.get("/api/export/opml").text
        assert "&#10;" in opml
        assert client.post("/api/test/reset").is_success
        imported = client.post("/api/import/opml", json={"opml": opml})
        assert imported.status_code == 200, imported.text
        after = imported.json()
        assert after == before

        code_node = next(n for n in after["nodes"] if n["id"] == nids["code"])
        assert code_node["layoutMode"] == "code"
        assert code_node["text"]["text"] == "def greet():\n    return 42"

        rich_node = next(n for n in after["nodes"] if n["id"] == nids["rich"])
        assert rich_node["text"]["marks"] == text_marks
        assert rich_node["note"]["marks"] == note_marks

        # Plain text export preserves literal \n newlines in multi-line code blocks (GAP-04-02)
        plain = client.get("/api/export/plain").text
        assert "```\ndef greet():\n    return 42\n```" in plain

        # OPML import rejects invalid color marks with 422
        assert client.post("/api/test/reset").is_success
        bad_opml = (
            '<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><body>'
            '<outline text="Hello" _loomtree_text_marks=\'[{"kind":"color","start":0,"end":5,"color":"neon"}]\'/>'
            "</body></opml>"
        )
        assert client.post("/api/import/opml", json={"opml": bad_opml}).status_code == 422


def test_search_is_todo_fix_and_all_node_type_operators(monkeypatch, tmp_path):
    # Verify parser no longer aliases is:todo to incomplete
    q_todo = parse_query("is:todo")
    assert q_todo["completion"] == []
    assert q_todo["properties"] == ["isTodo"]
    q_neg_todo = parse_query("-is:todo")
    assert q_neg_todo["excludedCompletion"] == []
    assert q_neg_todo["excludedProperties"] == ["isTodo"]
    assert parse_query("is:incomplete")["completion"] == ["incomplete"]

    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [
            {"key": "bullet", "text": "Regular bullet"},
            {"key": "todo_open", "text": "Open task"},
            {"key": "todo_done", "text": "Done task"},
            {"key": "numbered", "text": "Step one"},
            {"key": "h1", "text": "Heading One", "children": [
                {"key": "child_todo", "text": "Nested todo"},
            ]},
            {"key": "h2", "text": "Heading Two"},
            {"key": "h3", "text": "Heading Three"},
            {"key": "para", "text": "Body paragraph"},
            {"key": "quote", "text": "Wise quote"},
            {"key": "divider", "text": "Section break"},
            {"key": "code", "text": "const x = 1"},
            {"key": "board", "text": "Kanban board"},
            {"key": "table", "text": "Data table"},
        ]}).json()
        pids = ids["placementIds"]
        nids = ids["nodeIds"]

        modes = {
            "todo_open": "todo",
            "todo_done": "todo",
            "child_todo": "todo",
            "numbered": "numbered",
            "h1": "h1",
            "h2": "h2",
            "h3": "h3",
            "para": "paragraph",
            "quote": "quote",
            "divider": "divider",
            "code": "code",
            "board": "board",
            "table": "table",
        }
        for key, mode in modes.items():
            assert client.post("/api/commands", json={
                "op": "setLayoutMode",
                "nodeId": nids[key],
                "layoutMode": mode,
            }).is_success

        assert client.post("/api/commands", json={
            "op": "toggleCompleted",
            "nodeId": nids["todo_done"],
        }).is_success

        def hits(query, show_completed=True):
            res = client.get("/api/search", params={"q": query, "showCompleted": str(show_completed).lower()})
            assert res.status_code == 200
            return res.json()["hits"]

        # CRITICAL: is:todo matches ONLY todo nodes (NOT regular incomplete bullets!)
        assert hits("is:todo") == [pids["todo_open"], pids["todo_done"], pids["child_todo"]]
        assert hits("is:todo", show_completed=False) == [pids["todo_open"], pids["child_todo"]]
        assert hits("is:todo -is:complete") == [pids["todo_open"], pids["child_todo"]]
        assert hits("is:todo is:complete") == [pids["todo_done"]]
        assert hits("is:todo is:complete", show_completed=False) == [pids["todo_done"]]
        assert pids["bullet"] not in hits("is:todo")
        assert pids["bullet"] in hits("-is:todo")
        assert pids["todo_open"] not in hits("-is:todo")
        assert pids["todo_done"] not in hits("-is:todo")
        assert pids["bullet"] in hits("is:incomplete")
        assert pids["todo_done"] not in hits("is:incomplete")

        # All individual node-type operators
        assert hits("is:numbered") == [pids["numbered"]]
        assert hits("is:number") == [pids["numbered"]]
        assert hits("is:h1") == [pids["h1"]]
        assert hits("is:h2") == [pids["h2"]]
        assert hits("is:h3") == [pids["h3"]]
        assert hits("is:heading") == [pids["h1"], pids["h2"], pids["h3"]]
        assert hits("is:paragraph") == [pids["para"]]
        assert hits("is:p") == [pids["para"]]
        assert hits("is:quote") == [pids["quote"]]
        assert hits("is:divider") == [pids["divider"]]
        assert hits("is:code") == [pids["code"]]
        assert hits("is:code-block") == [pids["code"]]
        assert hits("is:board") == [pids["board"]]
        assert hits("is:table") == [pids["table"]]
        assert hits("is:bullet") == [pids["bullet"]]
        assert hits("is:list") == [pids["bullet"]]

        # Negation & composition (OR and >)
        assert pids["h1"] not in hits("-is:heading")
        assert pids["h2"] not in hits("-is:heading")
        assert pids["h3"] not in hits("-is:heading")
        assert pids["quote"] not in hits("-is:quote")
        assert pids["divider"] not in hits("-is:divider")
        assert hits("is:h1 OR is:quote") == [pids["h1"], pids["quote"]]
        assert hits("is:heading > is:todo") == [pids["child_todo"]]


def test_split_placement_new_layout_mode_standalone_batch_and_undo(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post("/api/test/seed", json={"nodes": [
            {"key": "todo", "text": "Task One"},
            {"key": "heading", "text": "Title"},
            {"key": "num", "text": "First Second"},
        ]}).json()
        pids = ids["placementIds"]
        nids = ids["nodeIds"]

        assert client.post("/api/commands", json={
            "op": "setLayoutMode", "nodeId": nids["todo"], "layoutMode": "todo",
        }).is_success
        assert client.post("/api/commands", json={
            "op": "toggleCompleted", "nodeId": nids["todo"],
        }).is_success
        assert client.post("/api/commands", json={
            "op": "setLayoutMode", "nodeId": nids["heading"], "layoutMode": "h1",
        }).is_success
        assert client.post("/api/commands", json={
            "op": "setLayoutMode", "nodeId": nids["num"], "layoutMode": "numbered",
        }).is_success

        # Standalone splitPlacement with newLayoutMode="todo" creates an uncompleted todo node
        split_todo = client.post("/api/commands", json={
            "op": "splitPlacement",
            "placementId": pids["todo"],
            "offset": 4,
            "parentPlacementId": "home",
            "rank": "a1",
            "newLayoutMode": "todo",
        })
        assert split_todo.status_code == 200, split_todo.text
        new_todo_pid = split_todo.json()["cursor"]["placementId"]
        ws = client.get("/api/workspace").json()
        new_todo_placement = next(p for p in ws["placements"] if p["id"] == new_todo_pid)
        new_todo_node = next(n for n in ws["nodes"] if n["id"] == new_todo_placement["nodeId"])
        assert new_todo_node["layoutMode"] == "todo"
        assert new_todo_node["completedAt"] is None
        assert new_todo_node["text"]["text"] == " One"

        # Standalone splitPlacement omitting newLayoutMode defaults to "list"
        split_default = client.post("/api/commands", json={
            "op": "splitPlacement",
            "placementId": pids["heading"],
            "offset": 5,
            "parentPlacementId": "home",
            "rank": "b1",
        })
        assert split_default.status_code == 200, split_default.text
        new_heading_pid = split_default.json()["cursor"]["placementId"]
        ws = client.get("/api/workspace").json()
        new_heading_node = next(
            n for n in ws["nodes"]
            if n["id"] == next(p for p in ws["placements"] if p["id"] == new_heading_pid)["nodeId"]
        )
        assert new_heading_node["layoutMode"] == "list"

        # Batch splitPlacement with newLayoutMode="numbered" + undo/redo
        batch_split = client.post("/api/commands", json={
            "op": "batch",
            "commands": [{
                "op": "splitPlacement",
                "placementId": pids["num"],
                "offset": 5,
                "parentPlacementId": "home",
                "rank": "c1",
                "newLayoutMode": "numbered",
            }],
        })
        assert batch_split.status_code == 200, batch_split.text
        new_num_pid = batch_split.json()["cursor"]["placementId"]
        ws = client.get("/api/workspace").json()
        new_num_node = next(
            n for n in ws["nodes"]
            if n["id"] == next(p for p in ws["placements"] if p["id"] == new_num_pid)["nodeId"]
        )
        assert new_num_node["layoutMode"] == "numbered"
        assert new_num_node["text"]["text"] == " Second"

        # Undo removes the split node cleanly, redo restores it with layoutMode="numbered"
        assert client.post("/api/history/undo").is_success
        ws_undone = client.get("/api/workspace").json()
        assert all(p["id"] != new_num_pid for p in ws_undone["placements"])
        assert client.post("/api/history/redo").is_success
        ws_redone = client.get("/api/workspace").json()
        redone_node = next(
            n for n in ws_redone["nodes"]
            if n["id"] == next(p for p in ws_redone["placements"] if p["id"] == new_num_pid)["nodeId"]
        )
        assert redone_node["layoutMode"] == "numbered"

        # Invalid newLayoutMode rejected in both standalone and batch
        for payload in (
            {
                "op": "splitPlacement",
                "placementId": pids["heading"],
                "offset": 0,
                "parentPlacementId": "home",
                "rank": "z1",
                "newLayoutMode": "bogus",
            },
            {
                "op": "batch",
                "commands": [{
                    "op": "splitPlacement",
                    "placementId": pids["heading"],
                    "offset": 0,
                    "parentPlacementId": "home",
                    "rank": "z2",
                    "newLayoutMode": "",
                }],
            },
        ):
            res = client.post("/api/commands", json=payload)
            assert res.status_code == 400
