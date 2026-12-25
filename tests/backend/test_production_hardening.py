"""Comprehensive tests for OneList backend security, concurrency, data integrity, ops, and search parity."""

from __future__ import annotations

import base64
import concurrent.futures
import importlib
import json
import sqlite3
from pathlib import Path
from xml.etree import ElementTree

from fastapi.testclient import TestClient

from backend.documents import split_rich_text
from backend.graph import validate_graph
from backend.search import extract_tokens, parse_query, tokenize_query

PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
JPEG_HDR = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
GIF_HDR = b"GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
WEBP_HDR = b"RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x000\x01\x00\x9d\x01*\x01\x00\x01\x00"
AVIF_HDR = b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf"


def load_app(monkeypatch, tmp_path: Path, *, env: str = "test", name: str = "hardening.sqlite3"):
    db_path = tmp_path / name
    monkeypatch.setenv("APP_ENV", env)
    monkeypatch.setenv("LOOMTREE_DB", str(db_path))
    monkeypatch.setenv("LOOMTREE_SKIP_BOOTSTRAP", "1")
    import backend.app as backend_app

    importlib.reload(backend_app)
    return backend_app, db_path


def test_attachment_security_non_ascii_mime_sniffing_limits_and_traversal(monkeypatch, tmp_path):
    backend_app, db_path = load_app(monkeypatch, tmp_path, name="att_sec.sqlite3")
    assert backend_app._safe_filename(".") == "attachment.bin"
    assert backend_app._safe_filename("..") == "attachment.bin"
    assert backend_app._safe_filename("../../etc/passwd") == "passwd"
    assert backend_app._safe_filename("报告.pdf") == "报告.pdf"

    with TestClient(backend_app.app) as client:
        ids = client.post("/api/test/seed", json={"nodes": [{"key": "n1", "text": "Files"}]}).json()
        node_id = ids["nodeIds"]["n1"]

        # 1. Non-ASCII filenames must never 500 and must emit RFC 6266 headers
        for fname, mime, payload, expect_inline in (
            ("café.png", "image/png", PNG_1X1, True),
            ("报告.pdf", "application/pdf", b"%PDF-1.4\nbody", False),
            ("photo.jpg", "image/jpeg", JPEG_HDR, True),
            ("anim.gif", "image/gif", GIF_HDR, True),
            ("pic.webp", "image/webp", WEBP_HDR, True),
            ("modern.avif", "image/avif", AVIF_HDR, True),
        ):
            up = client.post(
                f"/api/nodes/{node_id}/attachments",
                json={
                    "filename": fname,
                    "mimeType": mime,
                    "dataBase64": base64.b64encode(payload).decode("ascii"),
                },
            )
            assert up.status_code == 200, up.text
            att = up.json()
            served = client.get(att["url"])
            assert served.status_code == 200
            assert served.content == payload
            cd = served.headers["content-disposition"]
            assert "filename*=" in cd and "UTF-8''" in cd
            assert served.headers["x-content-type-options"] == "nosniff"
            if expect_inline:
                assert cd.startswith("inline;")
                assert served.headers["content-type"].startswith(mime)
            else:
                assert cd.startswith("attachment;")
                assert served.headers["content-type"].startswith("application/octet-stream")

        # 2. Spoofed HTML claiming image/png must NOT be served inline
        spoof = client.post(
            f"/api/nodes/{node_id}/attachments",
            content=b"<html><script>alert(1)</script></html>",
            headers={"Content-Type": "image/png", "X-Filename": "evil.png"},
        )
        assert spoof.status_code == 200
        spoof_served = client.get(spoof.json()["url"])
        assert spoof_served.status_code == 200
        assert spoof_served.headers["content-disposition"].startswith("attachment;")
        assert spoof_served.headers["content-type"].startswith("application/octet-stream")

        # 3. PNG bytes claiming image/jpeg (mismatched magic bytes) must be attachment
        mismatch = client.post(
            f"/api/nodes/{node_id}/attachments",
            content=PNG_1X1,
            headers={"Content-Type": "image/jpeg", "X-Filename": "wrong.jpg"},
        )
        assert mismatch.status_code == 200
        mismatch_served = client.get(mismatch.json()["url"])
        assert mismatch_served.headers["content-disposition"].startswith("attachment;")
        assert mismatch_served.headers["content-type"].startswith("application/octet-stream")

        # 4. Invalid mimeType (CRLF injection / bad syntax) rejected with 400
        for bad_mime in ("image/png\r\nX-Injected: 1", "not-a-mime", "text/html; evil", "text/plain "):
            res = client.post(
                f"/api/nodes/{node_id}/attachments",
                json={
                    "filename": "a.txt",
                    "mimeType": bad_mime,
                    "dataBase64": base64.b64encode(b"hi").decode("ascii"),
                },
            )
            if bad_mime == "text/plain ":
                assert res.status_code == 200
            else:
                assert res.status_code == 400, (bad_mime, res.status_code)

        # 5. Malformed JSON and non-dict JSON return 400 (not 500)
        assert client.post(
            f"/api/nodes/{node_id}/attachments",
            content=b"{not json",
            headers={"Content-Type": "application/json"},
        ).status_code == 400
        assert client.post(
            f"/api/nodes/{node_id}/attachments",
            content=b"[1, 2, 3]",
            headers={"Content-Type": "application/json"},
        ).status_code == 400

        # 6. Oversized upload rejected with 413 (streaming + Content-Length)
        monkeypatch.setattr(backend_app, "MAX_ATTACHMENT_BYTES", 64)
        monkeypatch.setattr(backend_app, "MAX_JSON_ATTACHMENT_BODY_BYTES", 256)
        too_big_bin = client.post(
            f"/api/nodes/{node_id}/attachments",
            content=b"x" * 65,
            headers={"Content-Type": "application/octet-stream", "X-Filename": "big.bin"},
        )
        assert too_big_bin.status_code == 413
        too_big_json = client.post(
            f"/api/nodes/{node_id}/attachments",
            json={
                "filename": "big.bin",
                "mimeType": "application/octet-stream",
                "dataBase64": base64.b64encode(b"x" * 65).decode("ascii"),
            },
        )
        assert too_big_json.status_code == 413

        # 7. Path traversal defense-in-depth if storage_name is tampered in DB
        secret = tmp_path / "secret.txt"
        secret.write_text("TOP SECRET", encoding="utf-8")
        with sqlite3.connect(db_path) as db:
            db.execute(
                "INSERT INTO attachments(id, node_id, filename, mime_type, size_bytes, storage_name, created_at) "
                "VALUES ('evil_att', ?, 'secret.txt', 'text/plain', 10, '../secret.txt', '2026-01-01T00:00:00+00:00')",
                (node_id,),
            )
            db.commit()
        assert client.get("/api/attachments/evil_att/content").status_code == 404
        assert client.delete("/api/attachments/evil_att").status_code == 200
        assert secret.exists()


def test_command_validation_and_csrf_origin_guard(monkeypatch, tmp_path):
    backend_app, _ = load_app(monkeypatch, tmp_path, name="validation.sqlite3")
    with TestClient(backend_app.app) as client:
        ids = client.post("/api/test/seed", json={"nodes": [{"key": "a", "text": "Original"}]}).json()
        nid = ids["nodeIds"]["a"]
        pid = ids["placementIds"]["a"]

        # Missing required fields return 400 (never 500 KeyError)
        malformed_commands = [
            {},
            {"op": "editText"},
            {"op": "editNote"},
            {"op": "toggleCompleted"},
            {"op": "setLayoutMode", "layoutMode": "board"},
            {"op": "setLayoutMode", "nodeId": "nonexistent", "layoutMode": "board"},
            {"op": "setLayoutMode", "nodeId": nid, "layoutMode": "invalid"},
            {"op": "setCollapsed"},
            {"op": "rebuildBacklinks"},
            {"op": "rebuildBacklinks", "nodeId": "nonexistent"},
            {"op": "splitPlacement", "placementId": pid},
            {"op": "createPlacement", "parentPlacementId": "home"},
            {"op": "createMirror", "nodeId": nid},
            {"op": "detachMirror"},
            {"op": "movePlacement", "placementId": pid},
            {"op": "deletePlacement"},
            {"op": "mergePlacement", "placementId": pid},
            {"op": "batch", "commands": "not-a-list"},
        ]
        for bad_cmd in malformed_commands:
            res = client.post("/api/commands", json=bad_cmd)
            assert res.status_code == 400, (bad_cmd, res.status_code, res.text)

        # Colliding newNodeId must be rejected (must not silently overwrite existing node!)
        dup_create = client.post(
            "/api/commands",
            json={
                "op": "createPlacement",
                "parentPlacementId": "home",
                "rank": "z",
                "newNodeId": nid,
                "text": {"text": "Overwritten!", "marks": []},
            },
        )
        assert dup_create.status_code == 400
        dup_split = client.post(
            "/api/commands",
            json={
                "op": "splitPlacement",
                "placementId": pid,
                "offset": 3,
                "parentPlacementId": "home",
                "rank": "z",
                "newNodeId": nid,
            },
        )
        assert dup_split.status_code == 400
        ws = client.get("/api/workspace").json()
        assert next(n for n in ws["nodes"] if n["id"] == nid)["text"]["text"] == "Original"

        # CSRF Origin checks on mutating /api/* routes
        for bad_origin in ("https://evil.example", "http://localhost.evil.com", "null", "ftp://localhost"):
            blocked = client.post(
                "/api/commands",
                json={"op": "toggleCompleted", "nodeId": nid},
                headers={"Origin": bad_origin},
            )
            assert blocked.status_code == 403, (bad_origin, blocked.status_code)
            # GET remains allowed
            assert client.get("/api/health", headers={"Origin": bad_origin}).status_code == 200

        for ok_origin in ("http://localhost:5173", "http://127.0.0.1:8000", "http://[::1]:5173"):
            allowed = client.post(
                "/api/commands",
                json={"op": "toggleCompleted", "nodeId": nid},
                headers={"Origin": ok_origin},
            )
            assert allowed.status_code == 200, (ok_origin, allowed.status_code)


def test_health_production_spa_read_only_concurrency_and_history_cap(monkeypatch, tmp_path):
    backend_app, db_path = load_app(monkeypatch, tmp_path, env="production", name="prod.sqlite3")
    dist_dir = tmp_path / "dist"
    (dist_dir / "assets").mkdir(parents=True)
    (dist_dir / "index.html").write_text("<!doctype html><html><body>OneList SPA</body></html>", encoding="utf-8")
    (dist_dir / "assets" / "app.js").write_text("console.log('onelist');", encoding="utf-8")
    monkeypatch.setattr(backend_app, "DIST_DIR", dist_dir)

    with TestClient(backend_app.app) as client:
        # Healthcheck
        health = client.get("/api/health")
        assert health.status_code == 200
        assert health.json() == {"ok": True, "version": backend_app.APP_VERSION}

        # Production disables /docs, /redoc, /openapi.json even when dist/ exists
        assert client.get("/docs").status_code == 404
        assert client.get("/redoc").status_code == 404
        assert client.get("/openapi.json").status_code == 404
        assert client.get("/api/nonexistent").status_code == 404

        # SPA static assets & fallback
        assert "OneList SPA" in client.get("/").text
        assert "OneList SPA" in client.get("/node/some-placement").text
        asset = client.get("/assets/app.js")
        assert asset.status_code == 200
        assert "onelist" in asset.text

        # read_connection enforces PRAGMA query_only = ON and busy_timeout = 10000
        with backend_app.read_connection() as rdb:
            assert rdb.execute("PRAGMA busy_timeout").fetchone()[0] == 10000
            assert rdb.execute("PRAGMA query_only").fetchone()[0] == 1
            try:
                rdb.execute("DELETE FROM nodes")
                raise AssertionError("read_connection should reject writes")
            except sqlite3.OperationalError:
                pass

    # Concurrent read/write load + history retention cap
    backend_app2, db_path2 = load_app(monkeypatch, tmp_path, env="test", name="conc.sqlite3")
    monkeypatch.setenv("LOOMTREE_MAX_HISTORY", "5")
    with TestClient(backend_app2.app) as client:
        ids = client.post(
            "/api/test/seed",
            json={"nodes": [{"key": "a", "text": "Item 0"}, {"key": "b", "text": "Other"}]},
        ).json()
        nid = ids["nodeIds"]["a"]
        pid = ids["placementIds"]["a"]

        # Upload attachment to node a, delete node a, then run >5 ops to trigger pruning & blob GC
        att = client.post(
            f"/api/nodes/{nid}/attachments",
            content=PNG_1X1,
            headers={"Content-Type": "image/png", "X-Filename": "gc.png"},
        ).json()
        assert client.post("/api/commands", json={"op": "deletePlacement", "placementId": pid}).is_success
        uploads_before = list((tmp_path / "conc_uploads").iterdir())
        assert len(uploads_before) == 1  # kept for undo!

        # Concurrent readers and writers on node b
        nid_b = ids["nodeIds"]["b"]
        errors: list[Exception] = []

        def writer(i: int) -> None:
            r = client.post(
                "/api/commands",
                json={"op": "editText", "nodeId": nid_b, "text": {"text": f"Edit {i}", "marks": []}},
                headers={"X-LoomTree-Response": "delta"},
            )
            if r.status_code != 200:
                errors.append(RuntimeError(f"write {i} failed: {r.status_code} {r.text}"))

        def reader(i: int) -> None:
            r = client.get("/api/search", params={"q": "Edit"})
            if r.status_code != 200:
                errors.append(RuntimeError(f"read {i} failed: {r.status_code}"))

        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            futs = [pool.submit(writer if i % 2 == 0 else reader, i) for i in range(16)]
            for fut in futs:
                fut.result()
        assert not errors

        with sqlite3.connect(db_path2) as db:
            op_count = db.execute("SELECT COUNT(*) FROM operations").fetchone()[0]
        assert op_count == 5
        # Pruned delete operation's unreferenced attachment file was garbage-collected
        assert list((tmp_path / "conc_uploads").iterdir()) == []


def test_undo_redo_restores_attachments_and_starred_items_and_detach_clones_attachments(monkeypatch, tmp_path):
    backend_app, db_path = load_app(monkeypatch, tmp_path, name="meta_undo.sqlite3")
    headers = {"X-LoomTree-Response": "delta"}
    with TestClient(backend_app.app) as client:
        ids = client.post(
            "/api/test/seed",
            json={"nodes": [{"key": "a", "text": "With Asset"}]},
        ).json()
        nid = ids["nodeIds"]["a"]
        pid = ids["placementIds"]["a"]

        att = client.post(
            f"/api/nodes/{nid}/attachments",
            content=PNG_1X1,
            headers={"Content-Type": "image/png", "X-Filename": "pic.png"},
        ).json()
        star = client.post(
            "/api/starred",
            json={"kind": "page", "placementId": pid, "label": "Pinned"},
        ).json()

        # Delete placement -> cascades attachments & starred_items via explicit deletes
        deleted = client.post(
            "/api/commands",
            json={"op": "deletePlacement", "placementId": pid},
            headers=headers,
        ).json()
        assert deleted.get("refreshMeta") is True
        assert client.get("/api/attachments").json() == []
        assert client.get("/api/starred").json() == []

        # Undo restores node, placement, attachment (and downloadable file!), and starred item
        undone = client.post("/api/history/undo", headers=headers).json()
        assert undone.get("refreshMeta") is True
        assert len(client.get("/api/attachments").json()) == 1
        assert client.get(att["url"]).status_code == 200
        assert client.get(att["url"]).content == PNG_1X1
        starred_after_undo = client.get("/api/starred").json()
        assert len(starred_after_undo) == 1
        assert starred_after_undo[0]["id"] == star["id"]
        assert starred_after_undo[0]["label"] == "Pinned"

        # Redo removes them again
        redone = client.post("/api/history/redo", headers=headers).json()
        assert redone.get("refreshMeta") is True
        assert client.get("/api/attachments").json() == []
        assert client.get("/api/starred").json() == []

        # Undo again to restore for detachMirror test
        assert client.post("/api/history/undo", headers=headers).is_success

        # Create mirror & detach -> attachment must be cloned (row + file)
        mirror = client.post(
            "/api/commands",
            json={"op": "createMirror", "nodeId": nid, "parentPlacementId": "home", "rank": "z"},
            headers=headers,
        ).json()
        mirror_pid = mirror["cursor"]["placementId"]
        assert mirror_pid and mirror_pid != pid

        detached = client.post(
            "/api/commands",
            json={"op": "detachMirror", "placementId": mirror_pid},
            headers=headers,
        ).json()
        assert detached.get("refreshMeta") is True
        atts = client.get("/api/attachments").json()
        assert len(atts) == 2
        cloned_att = next(item for item in atts if item["id"] != att["id"])
        assert cloned_att["nodeId"] != nid
        assert cloned_att["filename"] == "pic.png"
        assert client.get(cloned_att["url"]).content == PNG_1X1

        # Deleting original attachment does not affect cloned attachment's file
        assert client.delete(f"/api/attachments/{att['id']}").status_code == 200
        assert client.get(cloned_att["url"]).content == PNG_1X1


def test_interchange_security_control_chars_and_append_mode(monkeypatch, tmp_path):
    backend_app, db_path = load_app(monkeypatch, tmp_path, name="interchange_sec.sqlite3")
    with TestClient(backend_app.app) as client:
        # 1. Reject <!DOCTYPE and <!ENTITY XML payloads
        xxe = '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><opml version="2.0"><body><outline text="&xxe;"/></body></opml>'
        assert client.post("/api/import/opml", json={"opml": xxe}).status_code == 422
        dtd = '<!doctype opml><opml version="2.0"><body><outline text="Hi"/></body></opml>'
        assert client.post("/api/import/opml", json={"opml": dtd}).status_code == 422

        # 2. Reject OPML with illegal XML 1.0 control chars
        ctrl_opml = '<opml version="2.0"><body><outline text="Bad\x07Bell"/></body></opml>'
        assert client.post("/api/import/opml", json={"opml": ctrl_opml}).status_code == 422

        # 3. Export strips illegal XML 1.0 control chars so round-trip produces valid XML with OneList title
        ids = client.post("/api/test/seed", json={"nodes": [{"key": "a", "text": "Seed"}]}).json()
        assert client.post(
            "/api/commands",
            json={"op": "editText", "nodeId": ids["nodeIds"]["a"], "text": {"text": "Clean\x00\x07Text", "marks": []}},
        ).is_success
        exported = client.get("/api/export/opml")
        assert exported.status_code == 200
        assert "<title>OneList</title>" in exported.text
        parsed = ElementTree.fromstring(exported.text)
        assert parsed.find("./body/outline").attrib["text"] == "CleanText"

        # 4. Default import on dirty workspace still returns 409
        assert client.post("/api/import/plain", json={"text": "Extra"}).status_code == 409

        # 5. mode="append" appends under home and under a specific (even mirrored!) parentPlacementId
        append_root = client.post(
            "/api/import/plain",
            json={"text": "Imported Top\n  Imported Child", "mode": "append"},
        )
        assert append_root.status_code == 200, append_root.text
        ws = append_root.json()
        assert len(ws["nodes"]) == 3

        # Append native OPML (with colliding IDs!) under a mirrored parent
        mirror = client.post(
            "/api/commands",
            json={"op": "createMirror", "nodeId": ids["nodeIds"]["a"], "parentPlacementId": "home", "rank": "zz"},
        ).json()
        assert mirror["cursor"]["placementId"] != ids["placementIds"]["a"]

        append_opml = client.post(
            "/api/import/opml",
            json={"opml": exported.text, "mode": "append", "parentPlacementId": ids["placementIds"]["a"]},
        )
        assert append_opml.status_code == 200, append_opml.text
        ws_after = append_opml.json()
        assert len(ws_after["nodes"]) == 4  # remapped colliding ID instead of failing
        with sqlite3.connect(db_path) as db:
            db.row_factory = sqlite3.Row
            validate_graph(db)

        # Undo removes ONLY the appended OPML subtree
        undone = client.post("/api/history/undo").json()["snapshot"]
        assert len(undone["nodes"]) == 3
        redone = client.post("/api/history/redo").json()["snapshot"]
        assert len(redone["nodes"]) == 4

        # 6. Import payload size cap returns 413
        from backend import interchange

        monkeypatch.setattr(interchange, "MAX_IMPORT_BYTES", 32)
        assert client.post("/api/import/plain", json={"text": "a" * 40, "mode": "append"}).status_code == 413
        assert client.post(
            "/api/import/opml",
            json={"opml": '<opml version="2.0"><body><outline text="1234567890"/></body></opml>', "mode": "append"},
        ).status_code == 413


def test_editor_backend_split_atomic_marks_merge_batch_and_cursor_target(monkeypatch, tmp_path):
    # 1. split_rich_text drops split atomic marks while preserving unsplit atomic & non-atomic marks
    doc = {
        "text": "2026-12-25 [[Proj]] #tag @bob bold",
        "marks": [
            {"kind": "date", "start": 0, "end": 10, "date": "2026-12-25"},
            {"kind": "reference", "start": 11, "end": 19, "target": "n_proj"},
            {"kind": "tag", "start": 20, "end": 24, "value": "tag"},
            {"kind": "mention", "start": 25, "end": 29, "value": "bob"},
            {"kind": "bold", "start": 0, "end": 34},
        ],
    }
    left, right = split_rich_text(doc, 5)  # inside date mark
    assert not any(m["kind"] == "date" for m in left["marks"] + right["marks"])
    assert any(m["kind"] == "bold" for m in left["marks"]) and any(m["kind"] == "bold" for m in right["marks"])
    assert any(m["kind"] == "reference" for m in right["marks"])

    left2, right2 = split_rich_text(doc, 15)  # inside reference mark
    assert not any(m["kind"] == "reference" for m in left2["marks"] + right2["marks"])
    assert any(m["kind"] == "date" for m in left2["marks"])

    backend_app, db_path = load_app(monkeypatch, tmp_path, name="editor_ops.sqlite3")
    headers = {"X-LoomTree-Response": "delta"}
    with TestClient(backend_app.app) as client:
        ids = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {"key": "t", "text": "Target"},
                    {"key": "p1", "text": "Hello "},
                    {"key": "p2", "text": "World"},
                    {"key": "parent", "text": "Parent", "children": [{"key": "child", "text": "Child"}]},
                ]
            },
        ).json()
        p1, p2 = ids["placementIds"]["p1"], ids["placementIds"]["p2"]
        n1, n2, nt = ids["nodeIds"]["p1"], ids["nodeIds"]["p2"], ids["nodeIds"]["t"]

        # 2. editNote preserves cursor target and defaults to "note" in delta mode
        note_res = client.post(
            "/api/commands",
            json={
                "op": "editNote",
                "nodeId": n1,
                "placementId": p1,
                "note": {"text": "My note", "marks": []},
                "beforeCursor": {"placementId": p1, "start": 0, "end": 0, "target": "note"},
                "cursor": {"placementId": p1, "start": 7, "end": 7, "target": "note"},
            },
            headers=headers,
        ).json()
        assert note_res["cursor"] == {"placementId": p1, "start": 7, "end": 7, "target": "note"}
        note_undo = client.post("/api/history/undo", headers=headers).json()
        assert note_undo["cursor"] == {"placementId": p1, "start": 0, "end": 0, "target": "note"}
        note_redo = client.post("/api/history/redo", headers=headers).json()
        assert note_redo["cursor"] == {"placementId": p1, "start": 7, "end": 7, "target": "note"}

        # 3. mergePlacement shifts marks (including UTF-16 emoji), rebuilds backlinks, and undoes atomically
        assert client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": n1,
                "placementId": p1,
                "text": {"text": "😀Hi ", "marks": [{"kind": "bold", "start": 0, "end": 4}]},
            },
        ).is_success
        assert client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": n2,
                "placementId": p2,
                "text": {
                    "text": "[[Target]]!",
                    "marks": [{"kind": "reference", "start": 0, "end": 10, "target": nt}],
                },
            },
        ).is_success

        # Reject merging a placement that has children
        assert client.post(
            "/api/commands",
            json={"op": "mergePlacement", "placementId": ids["placementIds"]["parent"], "targetPlacementId": p1},
        ).status_code == 400

        merged = client.post(
            "/api/commands",
            json={
                "op": "mergePlacement",
                "placementId": p2,
                "targetPlacementId": p1,
                "beforeCursor": {"placementId": p2, "start": 0, "end": 0, "target": "content"},
            },
            headers=headers,
        ).json()
        # "😀Hi " has UTF-16 length 5
        assert merged["cursor"]["placementId"] == p1
        assert merged["cursor"]["start"] == 5 and merged["cursor"]["end"] == 5
        ws = client.get("/api/workspace").json()
        merged_node = next(n for n in ws["nodes"] if n["id"] == n1)
        assert merged_node["text"] == {
            "text": "😀Hi [[Target]]!",
            "marks": [
                {"kind": "bold", "start": 0, "end": 4},
                {"kind": "reference", "start": 5, "end": 15, "target": nt},
            ],
        }
        assert all(p["id"] != p2 for p in ws["placements"])
        assert client.get(f"/api/nodes/{nt}/backlinks").json()[0]["source_node_id"] == n1

        # Undo merge restores both nodes and backlink cleanly in ONE step
        undone_merge = client.post("/api/history/undo", headers=headers).json()
        assert undone_merge["cursor"] == {"placementId": p2, "start": 0, "end": 0, "target": "content"}
        ws_undone = client.get("/api/workspace").json()
        assert any(p["id"] == p2 for p in ws_undone["placements"])
        assert client.get(f"/api/nodes/{nt}/backlinks").json()[0]["source_node_id"] == n2

        # 4. batch op: executes multiple ops as ONE history entry, rolls back atomically on failure
        before_bad_batch = client.get("/api/workspace").json()
        bad_batch = client.post(
            "/api/commands",
            json={
                "op": "batch",
                "commands": [
                    {"op": "toggleCompleted", "nodeId": n1},
                    {"op": "setLayoutMode", "nodeId": "nonexistent", "layoutMode": "code"},
                ],
            },
        )
        assert bad_batch.status_code == 400
        assert client.get("/api/workspace").json() == before_bad_batch

        good_batch = client.post(
            "/api/commands",
            json={
                "op": "batch",
                "beforeCursor": {"placementId": p1, "start": 0, "end": 0},
                "cursor": {"placementId": p2, "start": 0, "end": 0},
                "commands": [
                    {"op": "toggleCompleted", "nodeId": n1},
                    {"op": "setLayoutMode", "nodeId": n2, "layoutMode": "code"},
                    {"op": "createPlacement", "parentPlacementId": "home", "rank": "zz", "text": "Batch Item"},
                ],
            },
            headers=headers,
        )
        assert good_batch.status_code == 200
        ws_batch = client.get("/api/workspace").json()
        assert any(n["text"]["text"] == "Batch Item" for n in ws_batch["nodes"])
        assert next(n for n in ws_batch["nodes"] if n["id"] == n1)["completedAt"] is not None
        assert next(n for n in ws_batch["nodes"] if n["id"] == n2)["layoutMode"] == "code"

        # Single undo reverts ALL 3 batch commands
        assert client.post("/api/history/undo", headers=headers).is_success
        assert client.get("/api/workspace").json() == before_bad_batch


def test_search_parity_tokenizer_quoted_ops_in_note_unicode_zoom_and_today(monkeypatch, tmp_path):
    # 1. Tokenizer: escaped quotes & unclosed quotes
    toks = tokenize_query(r'"hello \"world\"" "unclosed phrase')
    assert [t["value"] for t in toks] == ['hello "world"', "unclosed phrase"]

    # 2. Quoted operators are treated as literal text, NOT operators
    q = parse_query('"-foo" "is:completed" "has:note" "#tag" "@bob" "in:note:abc" "today"')
    assert q["text"] == ["-foo", "is:completed", "has:note", "#tag", "@bob", "in:note:abc", "today"]
    assert q["excluded"] == []
    assert q["completion"] == []
    assert q["properties"] == []
    assert q["tags"] == []
    assert q["mentions"] == []
    assert q["noteText"] == []
    assert q["dateFilters"] == []

    # 3. in:note: does NOT leak into query["text"], and -in:note: populates excludedNoteText
    q_note = parse_query("in:note:secret -in:note:draft")
    assert q_note["noteText"] == ["secret"]
    assert q_note["excludedNoteText"] == ["draft"]
    assert q_note["text"] == []

    # 4. Unicode symbol & email parity with JS \p{Extended_Pictographic} and \p{L}
    extracted = extract_tokens("#foo→bar #baz★qux #ok✓done #🔥 #idea💡 #✅ @Patrick🦊 user@münchen.рф")
    assert "foo" in extracted["tags"] and "foo→bar" not in extracted["tags"]
    assert "baz" in extracted["tags"] and "baz★qux" not in extracted["tags"]
    assert "ok" in extracted["tags"] and "ok✓done" not in extracted["tags"]
    assert {"🔥", "idea💡", "✅"}.issubset(extracted["tags"])
    assert "patrick🦊" in extracted["mentions"]
    assert "münchen" not in extracted["mentions"]

    # 5. API search: in:note matchedIn, -in:note:, rootPlacementId zoom scope, and today param
    backend_app, _ = load_app(monkeypatch, tmp_path, name="search_parity.sqlite3")
    with TestClient(backend_app.app) as client:
        ids = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {
                        "key": "folderA",
                        "text": "Folder A",
                        "children": [
                            {"key": "a1", "text": "secret title"},
                            {"key": "a2", "text": "Event 2026-06-15"},
                        ],
                    },
                    {
                        "key": "folderB",
                        "text": "Folder B",
                        "children": [{"key": "b1", "text": "secret title"}],
                    },
                ]
            },
        ).json()
        pids, nids = ids["placementIds"], ids["nodeIds"]

        assert client.post(
            "/api/commands",
            json={"op": "editNote", "nodeId": nids["a1"], "note": {"text": "secret note body", "marks": []}},
        ).is_success
        assert client.post(
            "/api/commands",
            json={"op": "editNote", "nodeId": nids["b1"], "note": {"text": "draft secret note", "marks": []}},
        ).is_success
        assert client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": nids["a2"],
                "text": {
                    "text": "Event 2026-06-15",
                    "marks": [{"kind": "date", "start": 6, "end": 16, "date": "2026-06-15"}],
                },
            },
        ).is_success

        # in:note:secret must mark ONLY note as matchedIn (not text, even though title has "secret")
        in_note_res = client.get("/api/search", params={"q": "in:note:secret"}).json()
        assert set(in_note_res["hits"]) == {pids["a1"], pids["b1"]}
        a1_row = next(r for r in in_note_res["rows"] if r["placementId"] == pids["a1"])
        assert a1_row["matchedIn"] == {"text": False, "note": True}

        # -in:note:draft excludes b1 while keeping a1
        excl_note = client.get("/api/search", params={"q": "in:note:secret -in:note:draft"}).json()
        assert excl_note["hits"] == [pids["a1"]]

        # rootPlacementId scopes search strictly inside Folder A
        scoped = client.get(
            "/api/search",
            params={"q": "secret", "rootPlacementId": pids["folderA"]},
        ).json()
        assert scoped["rootPlacementId"] == pids["folderA"]
        assert scoped["hits"] == [pids["a1"]]

        # today param controls relative date queries ("today" / "tomorrow")
        as_today = client.get("/api/search", params={"q": "today", "today": "2026-06-15"}).json()
        assert as_today["hits"] == [pids["a2"]]
        as_tomorrow = client.get("/api/search", params={"q": "tomorrow", "today": "2026-06-14"}).json()
        assert as_tomorrow["hits"] == [pids["a2"]]
        other_day = client.get("/api/search", params={"q": "today", "today": "2026-06-10"}).json()
        assert other_day["hits"] == []
        assert client.get("/api/search", params={"q": "today", "today": "not-a-date"}).status_code == 400
