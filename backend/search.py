"""Read-only search projection over LoomTree placements."""

from __future__ import annotations

import json
import re
import sqlite3
import unicodedata
from datetime import date
from typing import Any

from backend.dates import (
    date_range_has_month,
    date_range_has_weekday,
    date_ranges_overlap,
    parse_month_name,
    parse_numeric_date,
    parse_single_date_expression,
    parse_weekday_name,
    parse_year_token,
)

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


def _is_emoji_char(char: str) -> bool:
    code = ord(char)
    if code in {0xFE0F, 0x200D, 0x20E3}:
        return True
    if 0x1F000 <= code <= 0x1FAFF or 0x2600 <= code <= 0x27BF:
        return True
    return unicodedata.category(char) in {"So", "Me"}


def _is_token_char(char: str) -> bool:
    return (
        char.isalnum()
        or char == "_"
        or char == "-"
        or unicodedata.category(char).startswith("M")
        or _is_emoji_char(char)
    )


def _is_word_char(char: str) -> bool:
    return char.isalnum() or char == "_" or unicodedata.category(char).startswith("M")


def _has_tag_content(value: str) -> bool:
    return any(ord(ch) not in {0xFE0F, 0x200D} for ch in value)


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
        if not _has_tag_content(value):
            index = end
            continue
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
        "noteText": [],
        "tags": [],
        "mentions": [],
        "completion": [],
        "excludedCompletion": [],
        "properties": [],
        "excludedProperties": [],
        "dateFilters": [],
        "excludedDateFilters": [],
        "excluded": [],
        "excludedTags": [],
        "excludedMentions": [],
        "ancestors": [],
    }


def _clause_has_terms(clause: dict[str, Any]) -> bool:
    return any(
        clause[key]
        for key in (
            "text",
            "noteText",
            "tags",
            "mentions",
            "completion",
            "excludedCompletion",
            "properties",
            "excludedProperties",
            "dateFilters",
            "excludedDateFilters",
            "excluded",
            "excludedTags",
            "excludedMentions",
        )
    )


def _property_for(lower: str) -> str | None:
    if lower in {"has:note", "in:note"}:
        return "hasNote"
    if lower in {"has:file", "has:attachment"}:
        return "hasFile"
    if lower == "has:image":
        return "hasImage"
    if lower == "has:date":
        return "hasDate"
    if lower in {"is:mirror", "is:mirrored"}:
        return "isMirror"
    if lower in {"is:backlinks", "is:backlink"}:
        return "isBacklinks"
    if lower == "is:board":
        return "isBoard"
    if lower in {"is:code-block", "is:codeblock", "is:code"}:
        return "isCodeBlock"
    return None


def _parse_prefixed_date_filter(lower: str, today: date) -> dict[str, Any] | None:
    if lower.startswith("date:") and len(lower) > 5:
        parsed = parse_single_date_expression(lower[5:], today)
        if parsed:
            return {"op": "range", "start": parsed[0], "end": parsed[1]}
        return None
    if lower.startswith("date-before:") and len(lower) > 12:
        parsed = parse_single_date_expression(lower[12:], today)
        if parsed:
            return {"op": "before", "date": parsed[0]}
        return None
    if lower.startswith("date-after:") and len(lower) > 11:
        parsed = parse_single_date_expression(lower[11:], today)
        if parsed:
            return {"op": "after", "date": parsed[1]}
        return None
    if lower.startswith("day-of-week:") and len(lower) > 12:
        weekday = parse_weekday_name(lower[12:])
        if weekday is not None:
            return {"op": "weekday", "weekday": weekday}
        return None
    return None


SINGLE_NATURAL_DATES = {"today", "tomorrow", "yesterday"}


def _match_bare_date_phrase(raw_tokens: list[dict[str, Any]], index: int, today: date) -> tuple[dict[str, Any], int, bool] | None:
    first = raw_tokens[index]
    if first["raw"].startswith('"'):
        return None
    negated = first["value"].startswith("-") and len(first["value"]) > 1
    first_word = first["value"][1:] if negated else first["value"]

    def is_unquoted(idx: int) -> bool:
        return idx < len(raw_tokens) and not raw_tokens[idx]["raw"].startswith('"')

    # Bare date range `<left> - <right>` (1- or 2-token endpoints, unnegated)
    if not negated:
        for left_len in (2, 1):
            dash_idx = index + left_len
            if dash_idx >= len(raw_tokens) or raw_tokens[dash_idx]["raw"] != "-":
                continue
            if left_len == 2 and not is_unquoted(index + 1):
                continue
            left_text = " ".join(t["value"] for t in raw_tokens[index:dash_idx])
            left_date = parse_single_date_expression(left_text, today)
            if not left_date:
                continue
            for right_len in (2, 1):
                right_end = dash_idx + 1 + right_len
                if right_end > len(raw_tokens):
                    continue
                if any(not is_unquoted(k) for k in range(dash_idx + 1, right_end)):
                    continue
                right_text = " ".join(t["value"] for t in raw_tokens[dash_idx + 1 : right_end])
                right_date = parse_single_date_expression(right_text, today)
                if not right_date:
                    continue
                start_iso = min(left_date[0], right_date[0])
                end_iso = max(left_date[1], right_date[1])
                return {"op": "range", "start": start_iso, "end": end_iso}, left_len + 1 + right_len, False

    # 3-token phrases
    if is_unquoted(index + 1) and is_unquoted(index + 2):
        phrase3 = f"{first_word} {raw_tokens[index + 1]['value']} {raw_tokens[index + 2]['value']}"
        parsed3 = parse_single_date_expression(phrase3, today)
        if parsed3:
            return {"op": "range", "start": parsed3[0], "end": parsed3[1]}, 3, negated

    # 2-token phrases
    if is_unquoted(index + 1):
        phrase2 = f"{first_word} {raw_tokens[index + 1]['value']}"
        parsed2 = parse_single_date_expression(phrase2, today)
        if parsed2:
            return {"op": "range", "start": parsed2[0], "end": parsed2[1]}, 2, negated

    lower = first_word.lower()
    if lower in SINGLE_NATURAL_DATES:
        parsed = parse_single_date_expression(lower, today)
        assert parsed is not None
        return {"op": "range", "start": parsed[0], "end": parsed[1]}, 1, negated
    month = parse_month_name(first_word)
    if month is not None:
        return {"op": "month", "month": month}, 1, negated
    weekday = parse_weekday_name(first_word)
    if weekday is not None:
        parsed = parse_single_date_expression(lower, today)
        assert parsed is not None
        return {"op": "range", "start": parsed[0], "end": parsed[1]}, 1, negated
    numeric = parse_numeric_date(first_word, today)
    if numeric:
        return {"op": "range", "start": numeric, "end": numeric}, 1, negated
    if not negated:
        year = parse_year_token(first_word)
        if year is not None:
            return {
                "op": "range",
                "start": f"{year:04d}-01-01",
                "end": f"{year:04d}-12-31",
                "allowTextFallback": str(year),
            }, 1, False
    return None


def parse_query(raw: str, today: date | None = None) -> dict[str, Any]:
    today = today or date.today()
    query: dict[str, Any] = {
        "raw": raw,
        **_empty_clause(),
        "tokens": [],
        "branches": [],
    }
    raw_tokens = tokenize_query(raw)
    current = _empty_clause()
    pending_ancestors: list[dict[str, Any]] = []

    def flush_branch() -> None:
        nonlocal current, pending_ancestors
        if not _clause_has_terms(current):
            pending_ancestors = []
            return
        if pending_ancestors:
            current["ancestors"] = pending_ancestors
            pending_ancestors = []
        query["branches"].append(current)
        current = _empty_clause()

    index = 0
    while index < len(raw_tokens):
        token = raw_tokens[index]
        value = token["value"]
        if not value:
            index += 1
            continue
        is_quoted = token["raw"].startswith('"')
        is_unquoted_or = token["raw"] == "OR" and value == "OR"
        is_unquoted_nested = token["raw"] == ">" and value == ">"
        has_next_term = any(
            nxt["value"]
            and not (nxt["raw"] == "OR" and nxt["value"] == "OR")
            and not (nxt["raw"] == ">" and nxt["value"] == ">")
            for nxt in raw_tokens[index + 1 :]
        )
        if is_unquoted_or and _clause_has_terms(current) and has_next_term:
            flush_branch()
            query["tokens"].append({**token, "kind": "or", "value": "OR"})
            index += 1
            continue
        if is_unquoted_nested and _clause_has_terms(current) and has_next_term:
            pending_ancestors.append(current)
            current = _empty_clause()
            query["tokens"].append({**token, "kind": "nested", "value": ">"})
            index += 1
            continue

        lower = value.lower()
        kind = "text"
        prop = _property_for(lower)
        neg_prop = _property_for(lower[1:]) if lower.startswith("-") else None
        prefixed_date = None if is_quoted else _parse_prefixed_date_filter(lower, today)
        neg_prefixed_date = _parse_prefixed_date_filter(lower[1:], today) if (not is_quoted and lower.startswith("-")) else None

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
        elif prop:
            kind = "property"
            if prop not in current["properties"]:
                current["properties"].append(prop)
            if prop not in query["properties"]:
                query["properties"].append(prop)
        elif neg_prop:
            kind = "excludedProperty"
            if neg_prop not in current["excludedProperties"]:
                current["excludedProperties"].append(neg_prop)
            if neg_prop not in query["excludedProperties"]:
                query["excludedProperties"].append(neg_prop)
        elif prefixed_date:
            kind = "date"
            current["dateFilters"].append(prefixed_date)
            query["dateFilters"].append(prefixed_date)
        elif neg_prefixed_date:
            kind = "excludedDate"
            current["excludedDateFilters"].append(neg_prefixed_date)
            query["excludedDateFilters"].append(neg_prefixed_date)
        elif lower.startswith("in:note:") and len(lower) > len("in:note:"):
            kind = "inNote"
            value = value[len("in:note:") :]
            current["noteText"].append(value.lower())
            query["noteText"].append(value.lower())
            query["text"].append(value.lower())
        elif not is_quoted and _match_bare_date_phrase(raw_tokens, index, today):
            bare_filter, consumed, negated = _match_bare_date_phrase(raw_tokens, index, today)  # type: ignore[misc]
            end_token = raw_tokens[index + consumed - 1]
            span_raw = raw[token["start"] : end_token["end"]]
            if negated:
                if "hasDate" not in current["properties"]:
                    current["properties"].append("hasDate")
                if "hasDate" not in query["properties"]:
                    query["properties"].append("hasDate")
                current["excludedDateFilters"].append(bare_filter)
                query["excludedDateFilters"].append(bare_filter)
                query["tokens"].append(
                    {"raw": span_raw, "value": span_raw, "kind": "excludedDate", "start": token["start"], "end": end_token["end"]}
                )
            else:
                current["dateFilters"].append(bare_filter)
                query["dateFilters"].append(bare_filter)
                query["tokens"].append(
                    {"raw": span_raw, "value": span_raw, "kind": "date", "start": token["start"], "end": end_token["end"]}
                )
            index += consumed
            continue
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
        index += 1
    flush_branch()
    return query


def _node_doc(node: dict[str, Any]) -> dict[str, Any]:
    text = node["text"].get("text", "")
    note = node["note"].get("text", "")
    text_tokens = extract_tokens(text)
    note_tokens = extract_tokens(note)
    text_lower = text.lower()
    note_lower = note.lower()
    dates = [
        {"date": m["date"], "endDate": m.get("endDate")}
        for m in [*(node["text"].get("marks") or []), *(node["note"].get("marks") or [])]
        if isinstance(m, dict) and m.get("kind") == "date" and isinstance(m.get("date"), str)
    ]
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
        "dates": dates,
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


def _has_property(node: dict[str, Any], doc: dict[str, Any], prop: str, ctx: dict[str, Any]) -> bool:
    if prop == "hasNote":
        return bool(node["note"].get("text", "").strip())
    if prop == "hasFile":
        return node["id"] in ctx["attachmentNodeIds"]
    if prop == "hasImage":
        return node["id"] in ctx["imageNodeIds"]
    if prop == "hasDate":
        return bool(doc["dates"])
    if prop == "isMirror":
        return ctx["occurrenceCounts"].get(node["id"], 0) > 1
    if prop == "isBacklinks":
        return node["id"] in ctx["backlinkTargetIds"]
    if prop == "isBoard":
        return node.get("layoutMode") == "board"
    if prop == "isCodeBlock":
        return node.get("layoutMode") == "code"
    return False


def _matches_date_filter(doc: dict[str, Any], flt: dict[str, Any]) -> bool:
    op = flt["op"]
    if op == "range":
        if any(date_ranges_overlap(d["date"], d.get("endDate"), flt["start"], flt["end"]) for d in doc["dates"]):
            return True
        fallback = flt.get("allowTextFallback")
        return bool(fallback and fallback in doc["combinedLower"])
    if op == "month":
        return any(date_range_has_month(d["date"], d.get("endDate"), flt["month"]) for d in doc["dates"])
    if op == "before":
        return any(d["date"] < flt["date"] for d in doc["dates"])
    if op == "after":
        return any((d.get("endDate") or d["date"]) > flt["date"] for d in doc["dates"])
    if op == "weekday":
        return any(date_range_has_weekday(d["date"], d.get("endDate"), flt["weekday"]) for d in doc["dates"])
    return False


def _matches_clause(node: dict[str, Any], doc: dict[str, Any], clause: dict[str, Any], ctx: dict[str, Any]) -> bool:
    if not _matches_completion(node, clause):
        return False
    if any(not _has_property(node, doc, prop, ctx) for prop in clause["properties"]):
        return False
    if any(_has_property(node, doc, prop, ctx) for prop in clause["excludedProperties"]):
        return False
    if any(not _matches_date_filter(doc, flt) for flt in clause["dateFilters"]):
        return False
    if any(_matches_date_filter(doc, flt) for flt in clause["excludedDateFilters"]):
        return False
    if any(tag not in doc["tags"] for tag in clause["tags"]):
        return False
    if any(mention not in doc["mentions"] for mention in clause["mentions"]):
        return False
    if any(term not in doc["combinedLower"] for term in clause["text"]):
        return False
    if any(term not in doc["noteLower"] for term in clause["noteText"]):
        return False
    if any(term in doc["combinedLower"] for term in clause["excluded"]):
        return False
    if any(tag in doc["tags"] for tag in clause["excludedTags"]):
        return False
    if any(mention in doc["mentions"] for mention in clause["excludedMentions"]):
        return False
    return True


def _matches_ancestors(
    ancestor_nodes: list[dict[str, Any]],
    required: list[dict[str, Any]],
    docs: dict[str, dict[str, Any]],
    ctx: dict[str, Any],
) -> bool:
    if not required:
        return True
    req_idx = 0
    for anc in ancestor_nodes:
        anc_doc = docs.get(anc["id"])
        if anc_doc is None:
            anc_doc = _node_doc(anc)
            docs[anc["id"]] = anc_doc
        if _matches_clause(anc, anc_doc, required[req_idx], ctx):
            req_idx += 1
            if req_idx == len(required):
                return True
    return False


def _matches_node(
    node: dict[str, Any],
    doc: dict[str, Any],
    query: dict[str, Any],
    ctx: dict[str, Any],
    ancestor_nodes: list[dict[str, Any]],
    docs: dict[str, dict[str, Any]],
) -> bool:
    branches = query.get("branches") or []
    if not branches:
        return False
    return any(
        _matches_clause(node, doc, clause, ctx)
        and _matches_ancestors(ancestor_nodes, clause.get("ancestors") or [], docs, ctx)
        for clause in branches
    )


def _field_has_match(doc: dict[str, Any], field: str, query: dict[str, Any]) -> bool:
    lower = doc["textLower"] if field == "text" else doc["noteLower"]
    tokens = doc["textTokens"] if field == "text" else doc["noteTokens"]
    if any(term in lower for term in query["text"]):
        return True
    if field == "note" and any(term in lower for term in query["noteText"]):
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


def search_workspace(
    db: sqlite3.Connection,
    raw_query: str,
    show_completed: bool = True,
    today: date | None = None,
) -> dict[str, Any]:
    """Project matching placements and their complete ancestor paths."""

    query = parse_query(raw_query, today=today)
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

    occurrence_counts: dict[str, int] = {}
    for placement in placements.values():
        nid = placement["nodeId"]
        if nid:
            occurrence_counts[nid] = occurrence_counts.get(nid, 0) + 1

    attachment_node_ids: set[str] = set()
    image_node_ids: set[str] = set()
    if db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'attachments'").fetchone():
        for row in db.execute("SELECT node_id, mime_type FROM attachments"):
            attachment_node_ids.add(row["node_id"])
            mime = (row["mime_type"] or "").lower()
            if mime.startswith("image/") and mime != "image/svg+xml":
                image_node_ids.add(row["node_id"])

    backlink_target_ids: set[str] = set()
    if db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'backlinks'").fetchone():
        for row in db.execute("SELECT DISTINCT target_node_id FROM backlinks"):
            backlink_target_ids.add(row["target_node_id"])

    ctx = {
        "occurrenceCounts": occurrence_counts,
        "attachmentNodeIds": attachment_node_ids,
        "imageNodeIds": image_node_ids,
        "backlinkTargetIds": backlink_target_ids,
    }
    needs_ancestors = any(branch.get("ancestors") for branch in query.get("branches") or [])

    def ancestors_for(placement_id: str) -> list[dict[str, Any]]:
        if not needs_ancestors:
            return []
        result: list[dict[str, Any]] = []
        cursor = placements.get(placement_id, {}).get("parentPlacementId")
        visited: set[str] = set()
        while cursor and cursor != root and cursor not in visited:
            visited.add(cursor)
            p = placements.get(cursor)
            if not p:
                break
            n = nodes.get(p["nodeId"]) if p["nodeId"] else None
            if n:
                result.append(n)
            cursor = p["parentPlacementId"]
        result.reverse()
        return result

    hits: set[str] = set()
    matched_fields: dict[str, dict[str, bool]] = {}
    hit_details: list[dict[str, Any]] = []
    for placement, node, _depth in order:
        doc = docs.get(node["id"])
        if doc is None:
            doc = _node_doc(node)
            docs[node["id"]] = doc
        if not _matches_node(node, doc, query, ctx, ancestors_for(placement["id"]), docs):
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
