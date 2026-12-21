"""Backlink projection rebuilt from rich-text documents."""

from __future__ import annotations

import json
import sqlite3
from typing import Iterable

from backend.documents import DocumentError, backlink_entries, parse_rich_text


def _has_links(document: dict) -> bool:
    return "[[" in document["text"] or any(
        mark["kind"] == "reference" for mark in document["marks"]
    )


def _rebuild_many(db: sqlite3.Connection, source_ids: Iterable[str] | None) -> None:
    selected_ids: set[str] | None = None
    if source_ids is not None:
        selected_ids = set(source_ids)
        if not selected_ids:
            return
        ids = list(selected_ids)
        for index in range(0, len(ids), 500):
            chunk = ids[index : index + 500]
            placeholders = ",".join("?" * len(chunk))
            db.execute(
                f"DELETE FROM backlinks WHERE source_node_id IN ({placeholders})",
                tuple(chunk),
            )
    else:
        db.execute("DELETE FROM backlinks")

    existing: set[str] = set()
    titles: dict[str, str] = {}
    sources: list[tuple[str, object]] = []
    for row in db.execute("SELECT id, text_json FROM nodes ORDER BY rowid").fetchall():
        existing.add(row["id"])
        try:
            raw = json.loads(row["text_json"])
        except (TypeError, ValueError):
            raw = None
        if isinstance(raw, dict):
            title = raw.get("text")
            if isinstance(title, str):
                titles.setdefault(title.casefold(), row["id"])
        if selected_ids is None or row["id"] in selected_ids:
            sources.append((row["id"], raw))

    for source_id, raw in sources:
        try:
            document = parse_rich_text(raw)
        except DocumentError:
            continue
        if not _has_links(document):
            continue
        entries = backlink_entries(
            document,
            target_exists=existing.__contains__,
            resolve_title=lambda title: titles.get(title.casefold()),
        )
        db.executemany(
            "INSERT OR REPLACE INTO backlinks(source_node_id, target_node_id, "
            "start_offset, end_offset, display_text) VALUES (?, ?, ?, ?, ?)",
            [
                (
                    source_id,
                    entry["target_node_id"],
                    entry["start_offset"],
                    entry["end_offset"],
                    entry["display_text"],
                )
                for entry in entries
            ],
        )


def rebuild_backlinks(db: sqlite3.Connection, source_node_id: str) -> None:
    _rebuild_many(db, [source_node_id])


def rebuild_backlinks_many(db: sqlite3.Connection, source_node_ids: Iterable[str]) -> None:
    _rebuild_many(db, source_node_ids)


def rebuild_all_backlinks(db: sqlite3.Connection) -> None:
    _rebuild_many(db, None)
