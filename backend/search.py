"""Read-only search projection over LoomTree placements."""

from __future__ import annotations

import json
import re
import sqlite3
import unicodedata
from typing import Any

IGNORED_PATTERN = re.compile(
    r"(?:https?://|www\.)[^\s<>()]+|`[^`\n]*`|[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}",
    re.UNICODE,
)
QUERY_TOKEN_PATTERN = re.compile(r'"[^"]*"|\S+')


def _mask_ignored(text: str) -> str:
    chars = list(text)
    for match in IGNORED_PATTERN.finditer(text):
        for index in range(match.start(), match.end()):
            chars[index] = " "
    return "".join(chars)


def _is_token_char(char: str) -> bool:
    return (
        char.isalnum()
        or char == "_"
        or char == "-"
        or unicodedata.category(char).startswith("M")
    )


def _is_word_char(char: str) -> bool:
    return char.isalnum() or char == "_" or unicodedata.category(char).startswith("M")


def extract_tokens(text: str) -> dict[str, Any]:
    """Extract exact Unicode tags and mentions, skipping URLs, emails and inline code."""

    masked = _mask_ignored(text)
    tokens: list[dict[str, Any]] = []
    index = 0
    length = len(masked)
    while index < length:
        symbol = masked[index]
        if symbol not in "#@":
            index += 1
            continue
        previous = masked[index - 1] if index > 0 else ""
        if symbol == "#":
            allowed = not previous or not (_is_word_char(previous) or previous in "#/")
        else:
            allowed = not previous or not (_is_word_char(previous) or previous in "@./+-")
        if not allowed:
            index += 1
            continue
        end = index + 1
        while end < length and _is_token_char(masked[end]):
            end += 1
        if end == index + 1:
            index += 1
            continue
        value = text[index + 1 : end]
        tokens.append(
            {
                "kind": "tag" if symbol == "#" else "mention",
                "value": value,
                "normalized": value.lower(),
                "raw": text[index:end],
                "start": index,
                "end": end,
            }
        )
        index = end
    tags = {token["normalized"] for token in tokens if token["kind"] == "tag"}
    mentions = {token["normalized"] for token in tokens if token["kind"] == "mention"}
    return {"tokens": tokens, "tags": tags, "mentions": mentions}


def tokenize_query(raw: str) -> list[dict[str, Any]]:
    tokens: list[dict[str, Any]] = []
    for match in QUERY_TOKEN_PATTERN.finditer(raw):
        raw_token = match.group(0)
        value = raw_token[1:-1] if len(raw_token) >= 2 and raw_token[0] == raw_token[-1] == '"' else raw_token
        tokens.append(
            {
                "raw": raw_token,
                "value": value,
                "start": match.start(),
                "end": match.end(),
            }
        )
    return tokens


def _empty_clause() -> dict[str, Any]:
    return {
        "text": [],
        "tags": [],
        "mentions": [],
        "completion": [],
        "excludedCompletion": [],
        "excluded": [],
        "excludedTags": [],
        "excludedMentions": [],
    }


def _clause_has_terms(clause: dict[str, Any]) -> bool:
    return any(
        clause[key]
        for key in (
            "text",
            "tags",
            "mentions",
            "completion",
            "excludedCompletion",
            "excluded",
            "excludedTags",
            "excludedMentions",
        )
    )


def parse_query(raw: str) -> dict[str, Any]:
    query: dict[str, Any] = {
        "raw": raw,
        **_empty_clause(),
        "tokens": [],
        "branches": [],
    }
    raw_tokens = tokenize_query(raw)
    current = _empty_clause()
    for index, token in enumerate(raw_tokens):
        value = token["value"]
        if not value:
            continue
        is_unquoted_or = token["raw"] == "OR" and value == "OR"
        has_next_term = any(
            nxt["value"] and not (nxt["raw"] == "OR" and nxt["value"] == "OR")
            for nxt in raw_tokens[index + 1 :]
        )
        if is_unquoted_or and _clause_has_terms(current) and has_next_term:
            query["branches"].append(current)
            current = _empty_clause()
            query["tokens"].append({**token, "kind": "or", "value": "OR"})
            continue
        lower = value.lower()
        kind = "text"
        if lower in {"is:completed", "is:complete"}:
            kind = "completed"
            if "completed" not in current["completion"]:
                current["completion"].append("completed")
            if "completed" not in query["completion"]:
                query["completion"].append("completed")
        elif lower in {"is:incomplete", "is:open", "is:todo"}:
            kind = "incomplete"
            if "incomplete" not in current["completion"]:
                current["completion"].append("incomplete")
            if "incomplete" not in query["completion"]:
                query["completion"].append("incomplete")
        elif lower in {"-is:completed", "-is:complete"}:
            kind = "excludedCompletion"
            if "completed" not in current["excludedCompletion"]:
                current["excludedCompletion"].append("completed")
            if "completed" not in query["excludedCompletion"]:
                query["excludedCompletion"].append("completed")
        elif lower == "-is:incomplete":
            kind = "excludedCompletion"
            if "incomplete" not in current["excludedCompletion"]:
                current["excludedCompletion"].append("incomplete")
            if "incomplete" not in query["excludedCompletion"]:
                query["excludedCompletion"].append("incomplete")
        elif value.startswith("-") and len(value) > 1:
            body = value[1:]
            if body.startswith("#") and len(body) > 1:
                kind = "excludedTag"
                value = body[1:]
                current["excludedTags"].append(value.lower())
                query["excludedTags"].append(value.lower())
            elif body.startswith("@") and len(body) > 1:
                kind = "excludedMention"
                value = body[1:]
                current["excludedMentions"].append(value.lower())
                query["excludedMentions"].append(value.lower())
            else:
                kind = "excluded"
                value = body
                current["excluded"].append(body.lower())
                query["excluded"].append(body.lower())
        elif value.startswith("#") and len(value) > 1:
            kind = "tag"
            value = value[1:]
            current["tags"].append(value.lower())
            query["tags"].append(value.lower())
        elif value.startswith("@") and len(value) > 1:
            kind = "mention"
            value = value[1:]
            current["mentions"].append(value.lower())
            query["mentions"].append(value.lower())
        else:
            current["text"].append(lower)
            query["text"].append(lower)
        query["tokens"].append({**token, "kind": kind, "value": value})
    if _clause_has_terms(current):
        query["branches"].append(current)
    return query


def _node_doc(node: dict[str, Any]) -> dict[str, Any]:
    text = node["text"].get("text", "")
    note = node["note"].get("text", "")
    text_tokens = extract_tokens(text)
    note_tokens = extract_tokens(note)
    text_lower = text.lower()
    note_lower = note.lower()
    return {
        "text": text,
        "note": note,
        "textLower": text_lower,
        "noteLower": note_lower,
        "combinedLower": text_lower + "\n" + note_lower,
        "textTokens": text_tokens,
        "noteTokens": note_tokens,
        "tags": text_tokens["tags"] | note_tokens["tags"],
        "mentions": text_tokens["mentions"] | note_tokens["mentions"],
    }


def _matches_completion(node: dict[str, Any], clause: dict[str, Any]) -> bool:
    completed = node["completedAt"] is not None
    for operator in clause["completion"]:
        if operator == "completed" and not completed:
            return False
        if operator == "incomplete" and completed:
            return False
    for operator in clause["excludedCompletion"]:
        if operator == "completed" and completed:
            return False
        if operator == "incomplete" and not completed:
            return False
    return True


def _matches_clause(node: dict[str, Any], doc: dict[str, Any], clause: dict[str, Any]) -> bool:
    if not _matches_completion(node, clause):
        return False
    if any(tag not in doc["tags"] for tag in clause["tags"]):
        return False
    if any(mention not in doc["mentions"] for mention in clause["mentions"]):
        return False
    if any(term not in doc["combinedLower"] for term in clause["text"]):
        return False
    if any(term in doc["combinedLower"] for term in clause["excluded"]):
        return False
    if any(tag in doc["tags"] for tag in clause["excludedTags"]):
        return False
    if any(mention in doc["mentions"] for mention in clause["excludedMentions"]):
        return False
    return True


def _matches_node(node: dict[str, Any], doc: dict[str, Any], query: dict[str, Any]) -> bool:
    branches = query.get("branches") or []
    if not branches:
        return False
    return any(_matches_clause(node, doc, clause) for clause in branches)


def _field_has_match(doc: dict[str, Any], field: str, query: dict[str, Any]) -> bool:
    lower = doc["textLower"] if field == "text" else doc["noteLower"]
    tokens = doc["textTokens"] if field == "text" else doc["noteTokens"]
    if any(term in lower for term in query["text"]):
        return True
    if any(tag in tokens["tags"] for tag in query["tags"]):
        return True
    return any(mention in tokens["mentions"] for mention in query["mentions"])


def _empty_result(root: str, query: dict[str, Any], show_completed: bool) -> dict[str, Any]:
    return {
        "query": query,
        "rootPlacementId": root,
        "showCompleted": show_completed,
        "rows": [],
        "hits": [],
        "matchCount": 0,
    }


def search_workspace(db: sqlite3.Connection, raw_query: str, show_completed: bool = True) -> dict[str, Any]:
    """Project matching placements and their complete ancestor paths."""

    query = parse_query(raw_query)
    root_row = db.execute("SELECT root_placement_id FROM workspace WHERE singleton = 1").fetchone()
    root = root_row["root_placement_id"] if root_row else "home"
    if not raw_query.strip() or not query["tokens"]:
        return _empty_result(root, query, show_completed)

    nodes: dict[str, dict[str, Any]] = {}
    for row in db.execute("SELECT * FROM nodes ORDER BY id"):
        nodes[row["id"]] = {
            "id": row["id"],
            "text": json.loads(row["text_json"]),
            "note": json.loads(row["note_json"]),
            "completedAt": row["completed_at"],
            "layoutMode": row["layout_mode"],
        }

    placements: dict[str, dict[str, Any]] = {}
    children: dict[str, list[dict[str, Any]]] = {}
    for row in db.execute(
        "SELECT * FROM placements ORDER BY parent_placement_id, rank COLLATE BINARY, id"
    ):
        placement = {
            "id": row["id"],
            "parentPlacementId": row["parent_placement_id"],
            "nodeId": row["node_id"],
            "childEdgeId": row["child_edge_id"],
            "kind": row["kind"],
            "rank": row["rank"],
            "collapsed": bool(row["is_collapsed"]),
        }
        placements[placement["id"]] = placement
        if placement["parentPlacementId"]:
            children.setdefault(placement["parentPlacementId"], []).append(placement)
    for siblings in children.values():
        siblings.sort(key=lambda item: (item["rank"], item["id"]))

    explicit_completion = bool(query["completion"] or query["excludedCompletion"])
    docs: dict[str, dict[str, Any]] = {}
    order: list[tuple[dict[str, Any], dict[str, Any], int]] = []
    seen: set[str] = set()
    stack: list[tuple[dict[str, Any], int]] = [
        (placement, 0) for placement in reversed(children.get(root, []))
    ]
    while stack:
        placement, depth = stack.pop()
        placement_id = placement["id"]
        if placement_id in seen:
            continue
        node = nodes.get(placement["nodeId"]) if placement["nodeId"] else None
        if not node:
            continue
        seen.add(placement_id)
        if node["completedAt"] is not None and not show_completed and not explicit_completion:
            continue
        order.append((placement, node, depth))
        for child in reversed(children.get(placement_id, [])):
            stack.append((child, depth + 1))

    hits: set[str] = set()
    matched_fields: dict[str, dict[str, bool]] = {}
    hit_details: list[dict[str, Any]] = []
    for placement, node, _depth in order:
        doc = docs.get(node["id"])
        if doc is None:
            doc = _node_doc(node)
            docs[node["id"]] = doc
        if not _matches_node(node, doc, query):
            continue
        placement_id = placement["id"]
        hits.add(placement_id)
        matched_fields[placement_id] = {
            "text": _field_has_match(doc, "text", query),
            "note": _field_has_match(doc, "note", query),
        }

    included: set[str] = set()
    for hit_id in hits:
        current = hit_id
        while current and current != root and current in placements:
            if current in included:
                break
            included.add(current)
            current = placements[current]["parentPlacementId"]

    rows: list[dict[str, Any]] = []
    for placement, node, depth in order:
        placement_id = placement["id"]
        if placement_id not in included:
            continue
        hit = placement_id in hits
        row = {
            "placementId": placement_id,
            "nodeId": node["id"],
            "parentPlacementId": placement["parentPlacementId"],
            "depth": depth,
            "rank": placement["rank"],
            "collapsed": placement["collapsed"],
            "kind": placement["kind"],
            "hit": hit,
            "isHit": hit,
            "text": node["text"].get("text", ""),
            "note": node["note"].get("text", ""),
            "completed": node["completedAt"] is not None,
            "completedAt": node["completedAt"],
            "layoutMode": node["layoutMode"],
            "matchedIn": matched_fields.get(placement_id, {"text": False, "note": False}),
        }
        rows.append(row)
        if hit:
            hit_details.append({"placementId": placement_id, "nodeId": node["id"], "depth": depth})

    hit_ids = [row["placementId"] for row in rows if row["hit"]]
    return {
        "query": query,
        "rootPlacementId": root,
        "showCompleted": show_completed,
        "rows": rows,
        "hits": hit_ids,
        "matches": hit_details,
        "matchCount": len(hit_ids),
    }
