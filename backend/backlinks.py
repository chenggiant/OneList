"""Backlink projection rebuilt from rich-text documents."""

from __future__ import annotations

import json
import sqlite3
from typing import Iterable

from backend.documents import TITLE_LINK, DocumentError, backlink_entries, parse_rich_text


def _has_links(document: dict) -> bool:
    return "[[" in document["text"] or any(
        mark["kind"] == "reference" for mark in document["marks"]
    )


def _chunks(values: list[str], size: int = 500) -> Iterable[list[str]]:
    for index in range(0, len(values), size):
        yield values[index : index + size]


def _rebuild_selected(db: sqlite3.Connection, selected_ids: set[str]) -> None:
    ids = list(selected_ids)
    for chunk in _chunks(ids):
        placeholders = ",".join("?" * len(chunk))
        db.execute(
            f"DELETE FROM backlinks WHERE source_node_id IN ({placeholders})",
            tuple(chunk),
        )

    linked_sources: list[tuple[str, dict]] = []
    explicit_targets: set[str] = set()
    needed_titles: set[str] = set()

    for chunk in _chunks(ids):
        placeholders = ",".join("?" * len(chunk))
        for row in db.execute(
            f"SELECT id, text_json FROM nodes WHERE id IN ({placeholders})",
            tuple(chunk),
        ).fetchall():
            try:
                raw = json.loads(row["text_json"])
                document = parse_rich_text(raw)
            except (DocumentError, TypeError, ValueError):
                continue
            if not _has_links(document):
                continue
            linked_sources.append((row["id"], document))
            for mark in document["marks"]:
                if mark["kind"] == "reference":
                    explicit_targets.add(mark["target"])
            if "[[" in document["text"]:
                for match in TITLE_LINK.finditer(document["text"]):
                    title = match.group(1)
                    if title.strip():
                        needed_titles.add(title)

    if not linked_sources:
        return

    existing: set[str] = set()
    if explicit_targets:
        for chunk in _chunks(list(explicit_targets)):
            placeholders = ",".join("?" * len(chunk))
            for row in db.execute(
                f"SELECT id FROM nodes WHERE id IN ({placeholders})",
                tuple(chunk),
            ).fetchall():
                existing.add(row["id"])

    titles: dict[str, str] = {}
    if needed_titles:
        if all(title.isascii() for title in needed_titles):
            lower_keys = list({title.lower() for title in needed_titles})
            for chunk in _chunks(lower_keys):
                placeholders = ",".join("?" * len(chunk))
                for row in db.execute(
                    f"SELECT id, json_extract(text_json, '$.text') AS title "
                    f"FROM nodes WHERE lower(json_extract(text_json, '$.text')) IN ({placeholders}) "
                    f"ORDER BY rowid",
                    tuple(chunk),
                ).fetchall():
                    title = row["title"]
                    if isinstance(title, str):
                        titles.setdefault(title.casefold(), row["id"])
        else:
            for row in db.execute("SELECT id, text_json FROM nodes ORDER BY rowid").fetchall():
                try:
                    raw = json.loads(row["text_json"])
                except (TypeError, ValueError):
                    continue
                if isinstance(raw, dict):
                    title = raw.get("text")
                    if isinstance(title, str):
                        titles.setdefault(title.casefold(), row["id"])

    for source_id, document in linked_sources:
        entries = backlink_entries(
            document,
            target_exists=existing.__contains__,
            resolve_title=lambda title: titles.get(title.casefold()),
        )
        if entries:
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


def _rebuild_many(db: sqlite3.Connection, source_ids: Iterable[str] | None) -> None:
    if source_ids is not None:
        selected_ids = set(source_ids)
        if not selected_ids:
            return
        _rebuild_selected(db, selected_ids)
        return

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
