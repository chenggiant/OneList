import os
import runpy
import statistics
import time
from xml.etree import ElementTree

from fastapi.testclient import TestClient


def open_client(monkeypatch, tmp_path):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOOMTREE_DB", str(tmp_path / "interchange.sqlite3"))
    return TestClient(runpy.run_path("backend/app.py")["app"])


def node_by_text(workspace, text):
    return next(node for node in workspace["nodes"] if node["text"]["text"] == text)


def placement_for(workspace, node_id, parent_id=None):
    return next(
        placement
        for placement in workspace["placements"]
        if placement["nodeId"] == node_id
        and (parent_id is None or placement["parentPlacementId"] == parent_id)
    )


def sandbox_tree():
    return [
        {
            "key": "p1",
            "text": 'Project & <Plan> "quoted"',
            "children": [
                {
                    "key": "p2",
                    "text": "Column Todo",
                    "children": [
                        {"key": "p3", "text": "Card Alpha"},
                        {"key": "p4", "text": "Card Beta [[Card Alpha]]"},
                    ],
                },
                {
                    "key": "p5",
                    "text": "Column Done",
                    "children": [{"key": "p6", "text": "Finished card"}],
                },
            ],
        },
        {
            "key": "p7",
            "text": "Mirror source",
            "children": [{"key": "p8", "text": "Mirror child"}],
        },
        {"key": "p9", "text": "Standalone one"},
        {"key": "p10", "text": "Standalone two"},
        {"key": "p11", "text": "Standalone three"},
        {"key": "p12", "text": "Standalone four"},
        {"key": "p13", "text": "Standalone five"},
        {"key": "p14", "text": "Standalone six"},
        {"key": "p15", "text": "Standalone seven"},
    ]


def test_opml_round_trip_preserves_full_graph_and_supports_history(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        seeded = client.post("/api/test/seed", json={"nodes": sandbox_tree()}).json()
        ids = seeded["placementIds"]
        node_ids = seeded["nodeIds"]
        assert len(node_ids) == 15

        assert client.post("/api/commands", json={
            "op": "editText",
            "nodeId": node_ids["p1"],
            "text": {
                "text": 'Project & <Plan> "quoted" [[Card Alpha]]',
                "marks": [
                    {"kind": "bold", "start": 0, "end": 7},
                    {"kind": "link", "start": 10, "end": 16, "href": "https://example.test/?a=1&b=2"},
                    {"kind": "tag", "start": 17, "end": 20, "value": "tag"},
                ],
            },
        }).is_success
        assert client.post("/api/commands", json={
            "op": "editNote",
            "nodeId": node_ids["p1"],
            "note": {
                "text": "Line 1\nLine & 2",
                "marks": [{"kind": "italic", "start": 0, "end": 4}],
            },
        }).is_success
        assert client.post("/api/commands", json={
            "op": "editText",
            "nodeId": node_ids["p4"],
            "text": {"text": "Card Beta [[Card Alpha]]", "marks": []},
        }).is_success
        assert client.post("/api/commands", json={"op": "toggleCompleted", "nodeId": node_ids["p3"]}).is_success
        assert client.post("/api/commands", json={
            "op": "setLayoutMode", "nodeId": node_ids["p1"], "layoutMode": "board",
        }).is_success
        assert client.post("/api/commands", json={
            "op": "setCollapsed", "placementId": ids["p5"], "value": True,
        }).is_success
        assert client.post("/api/commands", json={
            "op": "createMirror",
            "nodeId": node_ids["p7"],
            "parentPlacementId": "home",
            "rank": "z",
        }).is_success

        before = client.get("/api/workspace").json()
        target_backlinks = f"/api/nodes/{node_ids['p3']}/backlinks"
        before_links = client.get(target_backlinks).json()
        assert {link["source_node_id"] for link in before_links} == {node_ids["p1"], node_ids["p4"]}

        exported = client.get("/api/export/opml")
        assert exported.status_code == 200
        opml = exported.text
        assert opml.startswith("<?xml")
        assert "&amp;" in opml
        assert "&lt;Plan&gt;" in opml
        assert "&quot;quoted&quot;" in opml
        assert "&#10;" in opml
        assert ElementTree.fromstring(opml).tag == "opml"

        assert client.post("/api/test/reset").is_success
        imported = client.post("/api/import/opml", json={"opml": opml})
        assert imported.status_code == 200, imported.text

        after = client.get("/api/workspace").json()
        assert imported.json() == before
        assert after == before
        assert client.get(target_backlinks).json() == before_links
        mirror_source = node_by_text(after, "Mirror source")
        assert sum(
            1 for placement in after["placements"] if placement["nodeId"] == mirror_source["id"]
        ) == 2
        collapsed = placement_for(after, node_by_text(after, "Column Done")["id"])
        assert collapsed["collapsed"] is True
        assert node_by_text(after, "Project & <Plan> \"quoted\" [[Card Alpha]]")["layoutMode"] == "board"
        assert node_by_text(after, "Card Alpha")["completedAt"] is not None

        undone = client.post("/api/history/undo").json()["snapshot"]
        assert undone["nodes"] == []
        assert [p["kind"] for p in undone["placements"]] == ["root"]
        redone = client.post("/api/history/redo").json()["snapshot"]
        assert redone == before


def test_plain_export_and_import_normalize_hierarchy_and_history(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        assert client.post("/api/test/seed", json={"nodes": [{
            "key": "root", "text": "Alpha & <Beta>",
            "children": [
                {"key": "one", "text": "One", "collapsed": True, "children": [
                    {"key": "grand", "text": "Grandchild"},
                ]},
                {"key": "two", "text": "Two"},
            ],
        }]}).is_success
        plain = client.get("/api/export/plain")
        assert plain.status_code == 200
        assert plain.text == "Alpha & <Beta>\n  One\n    Grandchild\n  Two\n"
        assert "\\n" not in plain.text

        assert client.post("/api/test/reset").is_success
        normalized = "\ufeffRoot & <x>  \r\n\t Child  \r\n\r\n\t\t Grand  \r\n\t Sibling\r\nOther\r\n"
        imported = client.post("/api/import/plain", json={"text": normalized})
        assert imported.status_code == 200, imported.text
        exported = client.get("/api/export/plain").text
        assert exported == "Root & <x>\n  Child\n    Grand\n  Sibling\nOther\n"

        workspace = client.get("/api/workspace").json()
        assert len(workspace["nodes"]) == 5
        assert all(node["note"] == {"text": "", "marks": []} for node in workspace["nodes"])
        assert all(node["completedAt"] is None for node in workspace["nodes"])
        assert all(node["layoutMode"] == "list" for node in workspace["nodes"])
        assert len(workspace["edges"]) == 3
        child = node_by_text(workspace, "Child")
        grand = node_by_text(workspace, "Grand")
        child_placement = placement_for(workspace, child["id"])
        grand_placement = placement_for(workspace, grand["id"])
        assert grand_placement["parentPlacementId"] == child_placement["id"]

        undone = client.post("/api/history/undo").json()["snapshot"]
        assert undone["nodes"] == []
        redone = client.post("/api/history/redo").json()["snapshot"]
        assert redone == workspace


def test_standard_opml_nested_outlines_and_foreign_metadata(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/reset").is_success
        document = """<?xml version="1.0" encoding="UTF-8"?>
        <opml version="2.0"><body>
          <outline text="A &amp; B">
            <outline text="Child &lt;1&gt;" _note="note &amp; line" _complete="true" _collapse="true">
              <outline text="Grand"/>
            </outline>
            <outline text="Second"/>
          </outline>
          <outline text="Top"/>
        </body></opml>"""
        imported = client.post("/api/import/opml", json={"opml": document})
        assert imported.status_code == 200, imported.text
        workspace = imported.json()
        assert sorted(node["text"]["text"] for node in workspace["nodes"]) == sorted(
            ["A & B", "Child <1>", "Grand", "Second", "Top"]
        )
        child = node_by_text(workspace, "Child <1>")
        assert child["note"]["text"] == "note & line"
        assert child["completedAt"] is not None
        child_placement = placement_for(workspace, child["id"])
        assert child_placement["collapsed"] is True
        a = node_by_text(workspace, "A & B")
        a_placement = placement_for(workspace, a["id"])
        assert child_placement["parentPlacementId"] == a_placement["id"]
        grand = node_by_text(workspace, "Grand")
        assert placement_for(workspace, grand["id"])["parentPlacementId"] == child_placement["id"]
        assert all(
            placement["nodeId"] != placement["id"]
            for placement in workspace["placements"]
            if placement["kind"] != "root"
        )


def test_import_rejects_dirty_workspace_and_rolls_back_invalid_input(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        assert client.post("/api/test/seed", json={
            "nodes": [{"key": "keep", "text": "Personal data"}],
        }).is_success
        before = client.get("/api/workspace").json()
        for path, payload in (
            ("/api/import/plain", {"text": "New"}),
            ("/api/import/opml", {"opml": '<opml version="2.0"><body><outline text="New"/></body></opml>'}),
        ):
            rejected = client.post(path, json=payload)
            assert rejected.status_code == 409
            assert client.get("/api/workspace").json() == before

        assert client.post("/api/test/reset").is_success
        empty = client.get("/api/workspace").json()
        for path, payload, status in (
            ("/api/import/plain", {}, 422),
            ("/api/import/opml", {"opml": "<opml><body>"}, 422),
            ("/api/import/opml", {"opml": "<document/>"}, 422),
            ("/api/import/opml", {"opml": "<opml><body><outline text='A' _loomtree_text_marks='{bad'/></body></opml>"}, 422),
            ("/api/import/opml", {"opml": "<opml/>"}, 422),
        ):
            failed = client.post(path, json=payload)
            assert failed.status_code == status
            assert client.get("/api/workspace").json() == empty

        cycle = """<opml version="2.0"><body>
          <outline text="A" _loomtree_node_id="node-a" _loomtree_placement_id="place-a" _loomtree_rank="a">
            <outline text="A" _loomtree_node_id="node-a" _loomtree_placement_id="place-b"
              _loomtree_rank="a" _loomtree_child_edge_id="edge-a"/>
          </outline>
        </body></opml>"""
        rejected_cycle = client.post("/api/import/opml", json={"opml": cycle})
        assert rejected_cycle.status_code == 400
        assert client.get("/api/workspace").json() == empty

        duplicate = """<opml version="2.0"><body>
          <outline text="A" _loomtree_node_id="node-a" _loomtree_placement_id="place-a" _loomtree_rank="a"/>
          <outline text="B" _loomtree_node_id="node-b" _loomtree_placement_id="place-a" _loomtree_rank="b"/>
        </body></opml>"""
        assert client.post("/api/import/opml", json={"opml": duplicate}).status_code == 422
        assert client.get("/api/workspace").json() == empty


def test_opml_and_plain_performance_on_ten_thousand_nodes(monkeypatch, tmp_path):
    with open_client(monkeypatch, tmp_path) as client:
        plain_text = "\n".join(f"Item {index} & <x>" for index in range(10_000))
        plain_import = []
        for _ in range(3):
            assert client.post("/api/test/reset").is_success
            started = time.perf_counter()
            response = client.post("/api/import/plain", json={"text": plain_text})
            plain_import.append(time.perf_counter() - started)
            assert response.status_code == 200, response.text
        assert len(response.json()["nodes"]) == 10_000
        plain_export = []
        for _ in range(3):
            started = time.perf_counter()
            exported = client.get("/api/export/plain")
            plain_export.append(time.perf_counter() - started)
            assert exported.status_code == 200
            assert exported.text.endswith("Item 9999 & <x>\n")

        opml_text = (
            '<?xml version="1.0"?><opml version="2.0"><body>'
            + "".join(f'<outline text="Item {index} &amp; &lt;x&gt;"/>' for index in range(10_000))
            + "</body></opml>"
        )
        opml_import = []
        for _ in range(3):
            assert client.post("/api/test/reset").is_success
            started = time.perf_counter()
            response = client.post("/api/import/opml", json={"opml": opml_text})
            opml_import.append(time.perf_counter() - started)
            assert response.status_code == 200, response.text
        assert len(response.json()["nodes"]) == 10_000
        opml_export = []
        for _ in range(3):
            started = time.perf_counter()
            exported = client.get("/api/export/opml")
            opml_export.append(time.perf_counter() - started)
            assert exported.status_code == 200
            assert "Item 9999 &amp; &lt;x&gt;" in exported.text

        # Trunk baseline on the development machine: plain import 0.45s,
        # plain export 0.09s, OPML import 0.36s, OPML export 0.07s.  These
        # ceilings leave headroom for slower CI hosts while catching nonlinear
        # or per-row transaction regressions.
        assert statistics.median(plain_import) < 5.0
        assert statistics.median(plain_export) < 5.0
        assert statistics.median(opml_import) < 5.0
        assert statistics.median(opml_export) < 5.0
