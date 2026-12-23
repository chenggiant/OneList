import base64
import runpy
from pathlib import Path

from fastapi.testclient import TestClient

PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def open_client(monkeypatch, tmp_path, environment="test"):
    monkeypatch.setenv("APP_ENV", environment)
    monkeypatch.setenv("LOOMTREE_DB", str(tmp_path / "features.sqlite3"))
    return TestClient(runpy.run_path("backend/app.py")["app"])


def test_attachments_upload_serve_resize_delete_and_reset(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post(
            "/api/test/seed",
            json={"nodes": [{"key": "n1", "text": "Photo node"}]},
        ).json()
        node_id = ids["nodeIds"]["n1"]

        # 1. Binary upload of a PNG image
        upload = client.post(
            f"/api/nodes/{node_id}/attachments",
            content=PNG_1X1,
            headers={"Content-Type": "image/png", "X-Filename": "pixel.png"},
        )
        assert upload.status_code == 200
        png_att = upload.json()
        assert png_att["nodeId"] == node_id
        assert png_att["filename"] == "pixel.png"
        assert png_att["mimeType"] == "image/png"
        assert png_att["sizeBytes"] == len(PNG_1X1)
        assert png_att["displayWidth"] == 480

        # Content served inline with nosniff
        served = client.get(png_att["url"])
        assert served.status_code == 200
        assert served.content == PNG_1X1
        assert served.headers["x-content-type-options"] == "nosniff"
        assert served.headers["content-disposition"].startswith("inline;")

        # Forced download query param switches to attachment
        dl = client.get(png_att["url"] + "?download=1")
        assert dl.status_code == 200
        assert dl.headers["content-disposition"].startswith("attachment;")

        # 2. JSON base64 upload of an SVG (must NOT be served inline)
        svg_bytes = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"
        svg_upload = client.post(
            f"/api/nodes/{node_id}/attachments",
            json={
                "filename": "vector.svg",
                "mimeType": "image/svg+xml",
                "dataBase64": base64.b64encode(svg_bytes).decode("ascii"),
            },
        )
        assert svg_upload.status_code == 200
        svg_att = svg_upload.json()
        svg_served = client.get(svg_att["url"])
        assert svg_served.status_code == 200
        assert svg_served.headers["content-disposition"].startswith("attachment;")

        # 3. List attachments
        listed = client.get("/api/attachments").json()
        assert len(listed) == 2

        # 4. Resize width PATCH (clamped to [120, 1200])
        patched = client.patch(
            f"/api/attachments/{png_att['id']}",
            json={"displayWidth": 360},
        )
        assert patched.status_code == 200
        assert patched.json()["displayWidth"] == 360

        # 5. Delete SVG attachment cleans file and row
        deleted = client.delete(f"/api/attachments/{svg_att['id']}")
        assert deleted.status_code == 200
        assert client.get(svg_att["url"]).status_code == 404
        assert len(client.get("/api/attachments").json()) == 1

        # 6. /api/test/reset removes attachments and uploaded files
        assert client.post("/api/test/reset").is_success
        assert client.get("/api/attachments").json() == []
        uploads_dir = Path(tmp_path / "features_uploads")
        assert not uploads_dir.exists() or list(uploads_dir.iterdir()) == []


def test_starred_crud_and_all_backlinks_endpoint(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        ids = client.post(
            "/api/test/seed",
            json={
                "nodes": [
                    {"key": "target", "text": "Target Note"},
                    {"key": "source", "text": "See Target Note"},
                ]
            },
        ).json()
        target_node = ids["nodeIds"]["target"]
        source_node = ids["nodeIds"]["source"]
        target_placement = ids["placementIds"]["target"]

        # Create a reference mark from source -> target
        edit = client.post(
            "/api/commands",
            json={
                "op": "editText",
                "nodeId": source_node,
                "text": {
                    "text": "See [[Target Note]]",
                    "marks": [
                        {
                            "kind": "reference",
                            "start": 4,
                            "end": 19,
                            "target": target_node,
                        }
                    ],
                },
            },
        )
        assert edit.is_success

        # Bulk backlinks endpoint returns the link
        all_links = client.get("/api/backlinks").json()
        assert len(all_links) == 1
        assert all_links[0]["source_node_id"] == source_node
        assert all_links[0]["target_node_id"] == target_node

        # Star a page (idempotent on duplicate)
        s1 = client.post("/api/starred", json={"kind": "page", "placementId": target_placement}).json()
        s1_dup = client.post("/api/starred", json={"kind": "page", "placementId": target_placement}).json()
        assert s1["id"] == s1_dup["id"]

        # Star a search and rename it
        s2 = client.post(
            "/api/starred",
            json={"kind": "search", "placementId": "home", "query": "#p1 @alice"},
        ).json()
        assert s2["query"] == "#p1 @alice"
        renamed = client.patch(f"/api/starred/{s2['id']}", json={"label": "Alice P1"}).json()
        assert renamed["label"] == "Alice P1"

        listed = client.get("/api/starred").json()
        assert len(listed) == 2

        # Delete star
        assert client.delete(f"/api/starred/{s1['id']}").status_code == 200
        assert len(client.get("/api/starred").json()) == 1

        # Reset clears starred items
        assert client.post("/api/test/reset").is_success
        assert client.get("/api/starred").json() == []


def test_tag_colors_crud_and_reset(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        assert client.get("/api/tag-colors").json() == {}

        # Upsert normalizes case
        res = client.put("/api/tag-colors", json={"tag": "#WF", "color": "blue"})
        assert res.status_code == 200
        assert res.json() == {"#wf": "blue"}

        # Reject invalid tag or color
        assert client.put("/api/tag-colors", json={"tag": "wf", "color": "blue"}).status_code == 400
        assert client.put("/api/tag-colors", json={"tag": "#wf", "color": "neon"}).status_code == 400

        # Clear color
        cleared = client.put("/api/tag-colors", json={"tag": "#wf", "color": None})
        assert cleared.status_code == 200
        assert cleared.json() == {}

        # Reset clears tag colors
        assert client.put("/api/tag-colors", json={"tag": "#idea", "color": "green"}).status_code == 200
        assert client.post("/api/test/reset").is_success
        assert client.get("/api/tag-colors").json() == {}
