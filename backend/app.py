"""Local LoomTree persistence and isolated browser-test fixtures."""

from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent.parent
DATABASE = Path(os.environ.get("LOOMTREE_DB", ROOT / "data" / "loomtree.sqlite3"))
TESTING = os.environ.get("APP_ENV") == "test"


class SeedNode(BaseModel):
    key: str
    text: str
    collapsed: bool = False
    children: list["SeedNode"] = []


class SeedRequest(BaseModel):
    nodes: list[SeedNode]


def connect() -> sqlite3.Connection:
    DATABASE.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DATABASE)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    db.execute("PRAGMA journal_mode = WAL")
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS nodes (
            id TEXT PRIMARY KEY,
            text TEXT NOT NULL,
            data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS placements (
            id TEXT PRIMARY KEY,
            parent_node_id TEXT,
            node_id TEXT NOT NULL REFERENCES nodes(id),
            rank TEXT NOT NULL,
            is_collapsed INTEGER NOT NULL DEFAULT 0,
            UNIQUE(parent_node_id, node_id)
        );
        CREATE INDEX IF NOT EXISTS placements_parent_rank
            ON placements(parent_node_id, rank);
        CREATE TABLE IF NOT EXISTS workspace (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        """
    )
    return db


@contextmanager
def transaction() -> Iterator[sqlite3.Connection]:
    db = connect()
    try:
        db.execute("BEGIN IMMEDIATE")
        yield db
        db.commit()
    except BaseException:
        db.rollback()
        raise
    finally:
        db.close()


def tree_data(db: sqlite3.Connection) -> dict[str, Any]:
    nodes: dict[str, Any] = {
        "home": {"id": "home", "text": "Home", "children": []}
    }
    for row in db.execute("SELECT id, text, data FROM nodes"):
        data = json.loads(row["data"])
        nodes[row["id"]] = {
            **data,
            "id": row["id"],
            "text": row["text"],
            "children": [],
        }
    rows = db.execute(
        "SELECT id, parent_node_id, node_id, is_collapsed "
        "FROM placements ORDER BY parent_node_id, rank, id"
    ).fetchall()
    for row in rows:
        parent = row["parent_node_id"] or "home"
        if row["node_id"] == "inbox":
            continue
        if parent not in nodes or row["node_id"] not in nodes:
            raise RuntimeError("Invalid placement in local database")
        nodes[row["node_id"]]["collapsed"] = bool(row["is_collapsed"])
        nodes[parent]["children"].append(row["node_id"])
    meta = dict(db.execute("SELECT key, value FROM workspace"))
    inbox = meta.get("inbox", "inbox")
    if "inbox" not in nodes:
        nodes["inbox"] = {"id": "inbox", "text": "Inbox", "children": []}
        db.execute(
            "INSERT OR IGNORE INTO nodes(id, text, data) VALUES (?, ?, ?)",
            ("inbox", "Inbox", "{}"),
        )
    return {
        "version": 1, "nodes": nodes, "inbox": inbox, "trash": [],
        "showDone": meta.get("showDone", "1") == "1",
    }


def replace_tree(db: sqlite3.Connection, tree: dict[str, Any]) -> None:
    if not isinstance(tree.get("nodes"), dict):
        raise HTTPException(422, "Invalid outline")
    db.execute("DELETE FROM placements")
    db.execute("DELETE FROM nodes")

    def add(node_id: str, parent_id: str | None, rank: str, visited: set[str]) -> None:
        if node_id == "home" or node_id in visited:
            raise HTTPException(422, "Outline contains a cycle")
        item = tree["nodes"].get(node_id)
        if not isinstance(item, dict) or not isinstance(item.get("text"), str):
            raise HTTPException(422, "Invalid node")
        visited.add(node_id)
        extra = {key: value for key, value in item.items() if key not in {"id", "text", "children"}}
        extra.pop("collapsed", None)
        db.execute(
            "INSERT INTO nodes(id, text, data) VALUES (?, ?, ?)",
            (node_id, item["text"], json.dumps(extra)),
        )
        db.execute(
            "INSERT INTO placements VALUES (?, ?, ?, ?, ?)",
            (node_id, None if parent_id == "home" else parent_id, node_id, rank,
             int(bool(item.get("collapsed")))),
        )
        for index, child in enumerate(item.get("children", [])):
            add(child, node_id, f"a{index:x}", visited)

    for index, node_id in enumerate(tree["nodes"].get("home", {}).get("children", [])):
        add(node_id, "home", f"a{index:x}", set())
    db.execute(
        "INSERT OR REPLACE INTO workspace VALUES ('inbox', ?)",
        (tree.get("inbox", "inbox"),),
    )
    db.execute(
        "INSERT OR REPLACE INTO workspace VALUES ('showDone', ?)",
        ("1" if tree.get("showDone", True) else "0",),
    )
    db.commit()
    tree_data(db)


app = FastAPI(title="LoomTree", docs_url=None if TESTING else "/docs")


@app.get("/api/outline")
def get_outline() -> dict[str, Any]:
    with transaction() as db:
        return tree_data(db)


@app.put("/api/outline")
def put_outline(tree: dict[str, Any]) -> dict[str, bool]:
    with transaction() as db:
        replace_tree(db, tree)
    return {"ok": True}


if TESTING:

    @app.post("/api/test/reset")
    def reset() -> dict[str, bool]:
        with transaction() as db:
            db.execute("DELETE FROM placements")
            db.execute("DELETE FROM nodes")
            db.execute("DELETE FROM workspace")
        return {"ok": True}

    @app.post("/api/test/seed")
    def seed(request: SeedRequest) -> dict[str, dict[str, str]]:
        ids: dict[str, str] = {}

        def add(db: sqlite3.Connection, item: SeedNode, parent: str | None, rank: str) -> None:
            if item.key in ids:
                raise HTTPException(422, "Duplicate seed key")
            node_id = f"p_{item.key}_{uuid4().hex[:8]}"
            ids[item.key] = node_id
            db.execute("INSERT INTO nodes VALUES (?, ?, ?)", (node_id, item.text, "{}"))
            db.execute(
                "INSERT INTO placements VALUES (?, ?, ?, ?, ?)",
                (node_id, parent, node_id, rank, int(item.collapsed)),
            )
            for index, child in enumerate(item.children):
                add(db, child, node_id, f"a{index:x}")

        with transaction() as db:
            for index, item in enumerate(request.nodes):
                add(db, item, None, f"a{index:x}")
            tree_data(db)
            db.execute("INSERT OR REPLACE INTO workspace VALUES ('inbox', 'inbox')")
            db.execute("INSERT OR REPLACE INTO workspace VALUES ('showDone', '1')")
        return {"placementIds": ids}
