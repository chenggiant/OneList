"""Backlink projection rebuilt from rich-text documents."""

from __future__ import annotations

import json
import sqlite3
from typing import Iterable

from backend.documents import (
    TITLE_LINK,
    DocumentError,
    backlink_entries,
    parse_rich_text,
    utf16_length,
)


def _has_links(document: dict) -> bool:
    return "[[" in document["text"] or any(
        mark["kind"] == "reference" for mark in document["marks"]
    )


def _parse_doc_safe(raw_json: str | None) -> dict | None:
    if not raw_json:
        return None
    try:
        raw = json.loads(raw_json)
        return parse_rich_text(raw)
    except (DocumentError, TypeError, ValueError):
        return None


def _collect_targets(
    document: dict,
    explicit_targets: set[str],
    needed_titles: set[str],
) -> None:
    for mark in document["marks"]:
        if mark["kind"] == "reference":
            explicit_targets.add(mark["target"])
    if "[[" in document["text"]:
        for match in TITLE_LINK.finditer(document["text"]):
            title = match.group(1)
            if title.strip():
                needed_titles.add(title)


def _node_backlink_entries(
    text_doc: dict | None,
    note_doc: dict | None,
    *,
    target_exists,
    resolve_title,
) -> list[dict]:
    entries: list[dict] = []
    if text_doc is not None and _has_links(text_doc):
        entries.extend(
            backlink_entries(
                text_doc,
                target_exists=target_exists,
                resolve_title=resolve_title,
            )
        )
    if note_doc is not None and _has_links(note_doc):
        note_base = (utf16_length(text_doc["text"]) if text_doc is not None else 0) + 1
        for entry in backlink_entries(
            note_doc,
            target_exists=target_exists,
            resolve_title=resolve_title,
        ):
            entries.append(
                {
                    "target_node_id": entry["target_node_id"],
                    "start_offset": entry["start_offset"] + note_base,
                    "end_offset": entry["end_offset"] + note_base,
                    "display_text": entry["display_text"],
                }
            )
    return entries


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

    linked_sources: list[tuple[str, dict | None, dict | None]] = []
    explicit_targets: set[str] = set()
    needed_titles: set[str] = set()

    for chunk in _chunks(ids):
        placeholders = ",".join("?" * len(chunk))
        for row in db.execute(
            f"SELECT id, text_json, note_json FROM nodes WHERE id IN ({placeholders})",
            tuple(chunk),
        ).fetchall():
            text_doc = _parse_doc_safe(row["text_json"])
            note_doc = _parse_doc_safe(row["note_json"])
            text_has = text_doc is not None and _has_links(text_doc)
            note_has = note_doc is not None and _has_links(note_doc)
            if not text_has and not note_has:
                continue
            linked_sources.append((row["id"], text_doc, note_doc))
            if text_has and text_doc is not None:
                _collect_targets(text_doc, explicit_targets, needed_titles)
            if note_has and note_doc is not None:
                _collect_targets(note_doc, explicit_targets, needed_titles)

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

    for source_id, text_doc, note_doc in linked_sources:
        entries = _node_backlink_entries(
            text_doc,
            note_doc,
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
    sources: list[tuple[str, str | None, str | None]] = []
    for row in db.execute("SELECT id, text_json, note_json FROM nodes ORDER BY rowid").fetchall():
        existing.add(row["id"])
        try:
            raw = json.loads(row["text_json"])
        except (TypeError, ValueError):
            raw = None
        if isinstance(raw, dict):
            title = raw.get("text")
            if isinstance(title, str):
                titles.setdefault(title.casefold(), row["id"])
        sources.append((row["id"], row["text_json"], row["note_json"]))

    for source_id, raw_text_json, raw_note_json in sources:
        text_doc = _parse_doc_safe(raw_text_json)
        note_doc = _parse_doc_safe(raw_note_json)
        entries = _node_backlink_entries(
            text_doc,
            note_doc,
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


def rebuild_backlinks(db: sqlite3.Connection, source_node_id: str) -> None:
    _rebuild_many(db, [source_node_id])


def rebuild_backlinks_many(db: sqlite3.Connection, source_node_ids: Iterable[str]) -> None:
    _rebuild_many(db, source_node_ids)


def rebuild_all_backlinks(db: sqlite3.Connection) -> None:
    _rebuild_many(db, None)
