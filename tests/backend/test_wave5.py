"""Wave 5 backend tests: DateMark time, deep links, renameTag + /api/tags, ZIP export, attachment undo/redo, MCP server."""

from __future__ import annotations

import base64
import io
import json
import runpy
import zipfile
from datetime import date
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.dates import (
    is_valid_time_hm,
    parse_date_time_expression,
    parse_single_date_expression,
    parse_time_expression,
)
from backend.documents import DocumentError, parse_rich_text, validate_href
from backend.mcp_server import handle_jsonrpc_message

PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def open_client(monkeypatch, tmp_path: Path, environment: str = "test"):
    monkeypatch.setenv("APP_ENV", environment)
    monkeypatch.setenv("LOOMTREE_DB", str(tmp_path / "wave5.sqlite3"))
    return TestClient(runpy.run_path("backend/app.py")["app"])


# ---------------------------------------------------------------------------
# 1. DateMark time-of-day (HH:MM), date+time parsing, and timeFormat setting
# ---------------------------------------------------------------------------

def test_date_mark_time_validation_and_dates_parsing():
    # Valid DateMark without time remains unchanged
    plain_date = parse_rich_text({
        "text": "2026-12-26",
        "marks": [{"kind": "date", "start": 0, "end": 10, "date": "2026-12-26"}],
    })
    assert plain_date["marks"] == [{"kind": "date", "start": 0, "end": 10, "date": "2026-12-26"}]

    # Valid DateMark with time and endTime
    timed = parse_rich_text({
        "text": "2026-12-26 09:30 - 17:45",
        "marks": [{
            "kind": "date",
            "start": 0,
            "end": 24,
            "date": "2026-12-26",
            "endDate": "2026-12-26",
            "time": "09:30",
            "endTime": "17:45",
        }],
    })
    assert timed["marks"][0]["time"] == "09:30"
    assert timed["marks"][0]["endTime"] == "17:45"

    # Invalid time values rejected
    for bad_time in ("24:00", "12:60", "9:30", "2pm", "", 1230):
        with pytest.raises(DocumentError):
            parse_rich_text({
                "text": "2026-12-26",
                "marks": [{"kind": "date", "start": 0, "end": 10, "date": "2026-12-26", "time": bad_time}],
            })
        with pytest.raises(DocumentError):
            parse_rich_text({
                "text": "2026-12-26",
                "marks": [{"kind": "date", "start": 0, "end": 10, "date": "2026-12-26", "endTime": bad_time}],
            })

    # dates.py time parsing helpers
    assert is_valid_time_hm("00:00") is True
    assert is_valid_time_hm("23:59") is True
    assert is_valid_time_hm("24:00") is False
    assert parse_time_expression("14:30") == "14:30"
    assert parse_time_expression("9:05") == "09:05"
    assert parse_time_expression("2pm") == "14:00"
    assert parse_time_expression("2:30 pm") == "14:30"
    assert parse_time_expression("12am") == "00:00"
    assert parse_time_expression("12pm") == "12:00"
    assert parse_time_expression("13pm") is None
    assert parse_time_expression("25:00") is None

    today = date(2026, 12, 26)
    assert parse_date_time_expression("tomorrow 2:30pm", today=today) == ("2026-12-27", "2026-12-27", "14:30")
    assert parse_date_time_expression("2026-12-28 08:15", today=today) == ("2026-12-28", "2026-12-28", "08:15")
    assert parse_date_time_expression("today at 9am", today=today) == ("2026-12-26", "2026-12-26", "09:00")
    assert parse_single_date_expression("tomorrow 14:30", today=today) == ("2026-12-27", "2026-12-27")


def test_time_format_setting(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        defaults = client.get("/api/settings").json()
        assert "timeFormat" not in defaults

        res = client.put("/api/settings", json={"timeFormat": "24h"})
        assert res.status_code == 200
        assert res.json()["timeFormat"] == "24h"

        res12 = client.put("/api/settings", json={"timeFormat": "12h"})
        assert res12.status_code == 200
        assert res12.json()["timeFormat"] == "12h"

        assert client.put("/api/settings", json={"timeFormat": "military"}).status_code == 400


# ---------------------------------------------------------------------------
# 2. Custom protocol deep links (GAP-06-18)
# ---------------------------------------------------------------------------

def test_custom_protocol_deep_links_and_xss_rejection():
    assert validate_href("onelist://item/abc123") == "onelist://item/abc123"
    assert validate_href("workflowy://#/xyz789") == "workflowy://#/xyz789"
    assert validate_href("https://example.com/path") == "https://example.com/path"
    assert validate_href("mailto:user@example.com") == "mailto:user@example.com"

    # Link mark accepts onelist:// and workflowy://
    doc = parse_rich_text({
        "text": "Open app",
        "marks": [{"kind": "link", "start": 0, "end": 8, "href": "onelist://item/p1"}],
    })
    assert doc["marks"][0]["href"] == "onelist://item/p1"

    # Dangerous schemes remain strictly rejected
    for bad in (
        "javascript:alert(1)",
        "JAVASCRIPT:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
        "file:///etc/passwd",
        "onelist://",
        "workflowy://",
    ):
        with pytest.raises(DocumentError):
            validate_href(bad)


# ---------------------------------------------------------------------------
# 3. Tag Index (GET /api/tags) & Global Atomic renameTag (GAP-06-17)
# ---------------------------------------------------------------------------

def test_tags_index_and_atomic_rename_with_undo_redo(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {"key": "a", "text": "🚀 Ship #OldTag now"},
                    {"key": "b", "text": "Keep #oldtag_extra and `#oldtag` untouched"},
                    {"key": "c", "text": "Plain title"},
                ]
            },
        ).json()
        node_a = ids["nodeIds"]["a"]
        node_c = ids["nodeIds"]["c"]

        # Add bold mark over "Ship #OldTag now" (UTF-16: 🚀 is 2 units + space is 1 = offset 3..19)
        assert client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": node_a,
                "text": {
                    "text": "🚀 Ship #OldTag now",
                    "marks": [
                        {"kind": "bold", "start": 3, "end": 19},
                        {"kind": "italic", "start": 16, "end": 19},
                    ],
                },
            },
        ).is_success

        # Put #oldtag in node_c's note too, plus @alice
        assert client.post(
            "/api/commands",
            json={
                "op": "editNote",
                "nodeId": node_c,
                "note": {
                    "text": "Follow up #oldtag with @alice",
                    "marks": [{"kind": "underline", "start": 23, "end": 29}],
                },
            },
        ).is_success

        # Color #oldtag blue
        assert client.put("/api/tag-colors", json={"tag": "#oldtag", "color": "blue"}).status_code == 200

        # GET /api/tags sorted by count desc, tag asc
        tags_resp = client.get("/api/tags")
        assert tags_resp.status_code == 200
        tags = tags_resp.json()["tags"]
        assert tags == [
            {"tag": "#oldtag", "count": 2, "color": "blue"},
            {"tag": "#oldtag_extra", "count": 1, "color": None},
            {"tag": "@alice", "count": 1, "color": None},
        ]

        # Atomic renameTag with delta response
        rename_resp = client.post(
            "/api/commands",
            headers={"X-Loomtree-Response": "delta"},
            json={"op": "renameTag", "fromTag": "#oldtag", "toTag": "#new"},
        )
        assert rename_resp.status_code == 200
        rename_body = rename_resp.json()
        assert rename_body.get("refreshMeta") is True
        assert len(rename_body["delta"]["nodes"]["upsert"]) == 2

        # Verify texts, UTF-16 mark remapping, untouched substring/code, and migrated color
        ws = client.get("/api/workspace").json()
        nodes_by_id = {n["id"]: n for n in ws["nodes"]}
        assert nodes_by_id[node_a]["text"]["text"] == "🚀 Ship #new now"
        # Length shrank by 3 ("#OldTag" 7 -> "#new" 4): bold 3..16, italic 13..16
        assert nodes_by_id[node_a]["text"]["marks"] == [
            {"kind": "bold", "start": 3, "end": 16},
            {"kind": "italic", "start": 13, "end": 16},
        ]
        assert nodes_by_id[ids["nodeIds"]["b"]]["text"]["text"] == "Keep #oldtag_extra and `#oldtag` untouched"
        assert nodes_by_id[node_c]["note"]["text"] == "Follow up #new with @alice"
        assert nodes_by_id[node_c]["note"]["marks"] == [{"kind": "underline", "start": 20, "end": 26}]
        assert client.get("/api/tag-colors").json() == {"#new": "blue"}

        # 1-step Undo restores BOTH nodes AND tag_colors
        undo_resp = client.post("/api/history/undo", headers={"X-Loomtree-Response": "delta"})
        assert undo_resp.status_code == 200
        assert undo_resp.json().get("refreshMeta") is True
        ws_after_undo = client.get("/api/workspace").json()
        nodes_undo = {n["id"]: n for n in ws_after_undo["nodes"]}
        assert nodes_undo[node_a]["text"]["text"] == "🚀 Ship #OldTag now"
        assert nodes_undo[node_a]["text"]["marks"] == [
            {"kind": "bold", "start": 3, "end": 19},
            {"kind": "italic", "start": 16, "end": 19},
        ]
        assert nodes_undo[node_c]["note"]["text"] == "Follow up #oldtag with @alice"
        assert client.get("/api/tag-colors").json() == {"#oldtag": "blue"}

        # 1-step Redo reapplies BOTH nodes AND tag_colors
        redo_resp = client.post("/api/history/redo", headers={"X-Loomtree-Response": "delta"})
        assert redo_resp.status_code == 200
        assert redo_resp.json().get("refreshMeta") is True
        assert client.get("/api/tag-colors").json() == {"#new": "blue"}

        # Works inside batch too (renaming @alice -> @bob)
        batch_resp = client.post(
            "/api/commands",
            json={"op": "batch", "commands": [{"op": "renameTag", "fromTag": "@alice", "toTag": "@bob"}]},
        )
        assert batch_resp.status_code == 200
        ws_batch = client.get("/api/workspace").json()
        assert {n["id"]: n for n in ws_batch["nodes"]}[node_c]["note"]["text"] == "Follow up #new with @bob"

        # Invalid tag rejected
        assert client.post(
            "/api/commands",
            json={"op": "renameTag", "fromTag": "no-sigil", "toTag": "#ok"},
        ).status_code == 400


# ---------------------------------------------------------------------------
# 4. Bulk ZIP Export of Attachments (GAP-02-13)
# ---------------------------------------------------------------------------

def test_attachments_bulk_zip_export(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success

        # 0 attachments -> valid empty ZIP
        empty_zip = client.get("/api/attachments/export.zip")
        assert empty_zip.status_code == 200
        assert empty_zip.headers["content-type"] == "application/zip"
        assert empty_zip.headers["content-disposition"] == 'attachment; filename="onelist-attachments.zip"'
        with zipfile.ZipFile(io.BytesIO(empty_zip.content), "r") as zf:
            assert zf.namelist() == []

        # Upload 3 files (two with colliding filename)
        ids = client.post(
            "/api/test/seed",
            json={"nodes": [{"key": "n1", "text": "Files"}]},
        ).json()
        node_id = ids["nodeIds"]["n1"]

        assert client.post(
            f"/api/nodes/{node_id}/attachments",
            content=PNG_1X1,
            headers={"Content-Type": "image/png", "X-Filename": "photo.png"},
        ).status_code == 200
        assert client.post(
            f"/api/nodes/{node_id}/attachments",
            content=b"second image bytes",
            headers={"Content-Type": "application/octet-stream", "X-Filename": "photo.png"},
        ).status_code == 200
        assert client.post(
            f"/api/nodes/{node_id}/attachments",
            content=b"hello notes",
            headers={"Content-Type": "text/plain", "X-Filename": "../unsafe/readme.txt"},
        ).status_code == 200

        full_zip = client.get("/api/attachments/export.zip")
        assert full_zip.status_code == 200
        assert full_zip.headers["content-type"] == "application/zip"
        with zipfile.ZipFile(io.BytesIO(full_zip.content), "r") as zf:
            names = zf.namelist()
            assert sorted(names) == ["photo (2).png", "photo.png", "readme.txt"]
            assert zf.read("photo.png") == PNG_1X1
            assert zf.read("photo (2).png") == b"second image bytes"
            assert zf.read("readme.txt") == b"hello notes"


# ---------------------------------------------------------------------------
# 5. Attachment Undo/Redo Integration (GAP-02-14)
# ---------------------------------------------------------------------------

def test_attachment_upload_resize_delete_undo_redo(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post(
            "/api/test/seed",
            json={"nodes": [{"key": "n1", "text": "Media"}]},
        ).json()
        node_id = ids["nodeIds"]["n1"]

        # Upload
        att = client.post(
            f"/api/nodes/{node_id}/attachments",
            content=PNG_1X1,
            headers={"Content-Type": "image/png", "X-Filename": "shot.png"},
        ).json()
        assert att["displayWidth"] == 480

        # Resize
        resized = client.patch(f"/api/attachments/{att['id']}", json={"displayWidth": 300}).json()
        assert resized["displayWidth"] == 300

        # Undo resize -> back to 480
        undo1 = client.post("/api/history/undo", headers={"X-Loomtree-Response": "delta"})
        assert undo1.status_code == 200
        assert undo1.json().get("refreshMeta") is True
        assert client.get("/api/attachments").json()[0]["displayWidth"] == 480

        # Redo resize -> back to 300
        assert client.post("/api/history/redo").is_success
        assert client.get("/api/attachments").json()[0]["displayWidth"] == 300

        # Delete attachment -> row gone (404 on content)
        assert client.delete(f"/api/attachments/{att['id']}").status_code == 200
        assert client.get("/api/attachments").json() == []
        assert client.get(att["url"]).status_code == 404

        # Undo delete -> DB row AND working download URL restored!
        undo_del = client.post("/api/history/undo", headers={"X-Loomtree-Response": "delta"})
        assert undo_del.status_code == 200
        assert undo_del.json().get("refreshMeta") is True
        restored_list = client.get("/api/attachments").json()
        assert len(restored_list) == 1
        assert restored_list[0]["id"] == att["id"]
        assert restored_list[0]["displayWidth"] == 300
        dl = client.get(att["url"])
        assert dl.status_code == 200
        assert dl.content == PNG_1X1

        # Redo delete -> removed again
        assert client.post("/api/history/redo").is_success
        assert client.get("/api/attachments").json() == []
        assert client.get(att["url"]).status_code == 404


# ---------------------------------------------------------------------------
# 6. Local MCP Server JSON-RPC 2.0 end-to-end (GAP-01-17)
# ---------------------------------------------------------------------------

def test_mcp_server_jsonrpc_end_to_end(tmp_path):
    db_path = tmp_path / "mcp_test.sqlite3"

    # initialize
    init_resp = handle_jsonrpc_message(
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
        db_path=db_path,
    )
    assert init_resp is not None
    assert init_resp["id"] == 1
    assert init_resp["result"]["serverInfo"]["name"] == "onelist-mcp"
    assert "tools" in init_resp["result"]["capabilities"]

    # notifications/initialized returns None
    notif_resp = handle_jsonrpc_message(
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        db_path=db_path,
    )
    assert notif_resp is None

    # tools/list exposes all 7 tools
    list_resp = handle_jsonrpc_message(
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
        db_path=db_path,
    )
    tool_names = {t["name"] for t in list_resp["result"]["tools"]}
    assert tool_names == {
        "list_nodes",
        "get_node",
        "search_nodes",
        "create_node",
        "update_node",
        "complete_node",
        "delete_node",
    }

    def call_tool(req_id: int, name: str, arguments: dict):
        resp = handle_jsonrpc_message(
            {"jsonrpc": "2.0", "id": req_id, "method": "tools/call", "params": {"name": name, "arguments": arguments}},
            db_path=db_path,
        )
        assert resp is not None
        return resp["result"]

    # create_node
    created_res = call_tool(3, "create_node", {"text": "MCP Task #ai", "note": "Created by agent"})
    assert created_res["isError"] is False
    created = json.loads(created_res["content"][0]["text"])
    pid = created["placementId"]
    assert created["text"] == "MCP Task #ai"
    assert created["note"] == "Created by agent"

    # list_nodes
    listed = json.loads(call_tool(4, "list_nodes", {})["content"][0]["text"])
    assert len(listed["nodes"]) == 1
    assert listed["nodes"][0]["placementId"] == pid

    # get_node
    fetched = json.loads(call_tool(5, "get_node", {"placementId": pid})["content"][0]["text"])
    assert fetched["text"] == "MCP Task #ai"
    assert fetched["children"] == []

    # search_nodes
    found = json.loads(call_tool(6, "search_nodes", {"query": "#ai"})["content"][0]["text"])
    assert found["total"] == 1
    assert found["results"][0]["placementId"] == pid

    # update_node
    updated = json.loads(
        call_tool(7, "update_node", {"placementId": pid, "text": "MCP Task Updated #ai", "layoutMode": "todo"})["content"][0]["text"]
    )
    assert updated["text"] == "MCP Task Updated #ai"
    assert updated["layoutMode"] == "todo"

    # complete_node
    completed = json.loads(call_tool(8, "complete_node", {"placementId": pid})["content"][0]["text"])
    assert completed["completed"] is True

    # delete_node
    deleted = json.loads(call_tool(9, "delete_node", {"placementId": pid})["content"][0]["text"])
    assert deleted == {"ok": True, "placementId": pid}
    assert json.loads(call_tool(10, "list_nodes", {})["content"][0]["text"])["nodes"] == []

    # Error handling: missing placement -> isError=True, unknown tool -> -32602, unknown method -> -32601
    missing = call_tool(11, "get_node", {"placementId": "does-not-exist"})
    assert missing["isError"] is True

    bad_tool = handle_jsonrpc_message(
        {"jsonrpc": "2.0", "id": 12, "method": "tools/call", "params": {"name": "nope", "arguments": {}}},
        db_path=db_path,
    )
    assert bad_tool["error"]["code"] == -32602

    bad_method = handle_jsonrpc_message(
        {"jsonrpc": "2.0", "id": 13, "method": "unknown/method"},
        db_path=db_path,
    )
    assert bad_method["error"]["code"] == -32601
