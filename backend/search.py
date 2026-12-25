"""Read-only search projection over LoomTree placements."""

from __future__ import annotations

import bisect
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
    r"(?:https?://|www\.)[^\s<>()]+|`[^`\n]*`|[\w.%+-]+@[\w.-]+\.[^\W\d_]{2,}",
    re.UNICODE,
)

# Exact Unicode Extended_Pictographic ranges matching JS /\p{Extended_Pictographic}/u.
_EXTENDED_PICTOGRAPHIC_STARTS: tuple[int, ...] = (
    0x00A9, 0x00AE, 0x203C, 0x2049, 0x2122, 0x2139, 0x2194, 0x21A9, 0x231A, 0x2328,
    0x23CF, 0x23E9, 0x23F8, 0x24C2, 0x25AA, 0x25B6, 0x25C0, 0x25FB, 0x2600, 0x260E,
    0x2611, 0x2614, 0x2618, 0x261D, 0x2620, 0x2622, 0x2626, 0x262A, 0x262E, 0x2638,
    0x2640, 0x2642, 0x2648, 0x265F, 0x2663, 0x2665, 0x2668, 0x267B, 0x267E, 0x2692,
    0x2699, 0x269B, 0x26A0, 0x26A7, 0x26AA, 0x26B0, 0x26BD, 0x26C4, 0x26C8, 0x26CE,
    0x26D1, 0x26D3, 0x26E9, 0x26F0, 0x26F7, 0x26FD, 0x2702, 0x2705, 0x2708, 0x270F,
    0x2712, 0x2714, 0x2716, 0x271D, 0x2721, 0x2728, 0x2733, 0x2744, 0x2747, 0x274C,
    0x274E, 0x2753, 0x2757, 0x2763, 0x2795, 0x27A1, 0x27B0, 0x27BF, 0x2934, 0x2B05,
    0x2B1B, 0x2B50, 0x2B55, 0x3030, 0x303D, 0x3297, 0x3299, 0x1F004, 0x1F02C, 0x1F094,
    0x1F0AF, 0x1F0C0, 0x1F0CF, 0x1F0F6, 0x1F170, 0x1F17E, 0x1F18E, 0x1F191, 0x1F1AF, 0x1F201,
    0x1F21A, 0x1F22F, 0x1F232, 0x1F23C, 0x1F249, 0x1F266, 0x1F324, 0x1F396, 0x1F399, 0x1F39E,
    0x1F3F3, 0x1F3F7, 0x1F400, 0x1F4FF, 0x1F549, 0x1F550, 0x1F56F, 0x1F573, 0x1F587, 0x1F58A,
    0x1F590, 0x1F595, 0x1F5A4, 0x1F5A8, 0x1F5B1, 0x1F5BC, 0x1F5C2, 0x1F5D1, 0x1F5DC, 0x1F5E1,
    0x1F5E3, 0x1F5E8, 0x1F5EF, 0x1F5F3, 0x1F5FA, 0x1F680, 0x1F6CB, 0x1F6D5, 0x1F6E9, 0x1F6EB,
    0x1F6F3, 0x1F7DC, 0x1F80C, 0x1F848, 0x1F85A, 0x1F888, 0x1F8AE, 0x1F8BC, 0x1F8C2, 0x1F8D9,
    0x1F90C, 0x1F93C, 0x1F947, 0x1FA58, 0x1FA6E, 0x1FC00,
)
_EXTENDED_PICTOGRAPHIC_ENDS: tuple[int, ...] = (
    0x00A9, 0x00AE, 0x203C, 0x2049, 0x2122, 0x2139, 0x2199, 0x21AA, 0x231B, 0x2328,
    0x23CF, 0x23F3, 0x23FA, 0x24C2, 0x25AB, 0x25B6, 0x25C0, 0x25FE, 0x2604, 0x260E,
    0x2611, 0x2615, 0x2618, 0x261D, 0x2620, 0x2623, 0x2626, 0x262A, 0x262F, 0x263A,
    0x2640, 0x2642, 0x2653, 0x2660, 0x2663, 0x2666, 0x2668, 0x267B, 0x267F, 0x2697,
    0x2699, 0x269C, 0x26A1, 0x26A7, 0x26AB, 0x26B1, 0x26BE, 0x26C5, 0x26C8, 0x26CF,
    0x26D1, 0x26D4, 0x26EA, 0x26F5, 0x26FA, 0x26FD, 0x2702, 0x2705, 0x270D, 0x270F,
    0x2712, 0x2714, 0x2716, 0x271D, 0x2721, 0x2728, 0x2734, 0x2744, 0x2747, 0x274C,
    0x274E, 0x2755, 0x2757, 0x2764, 0x2797, 0x27A1, 0x27B0, 0x27BF, 0x2935, 0x2B07,
    0x2B1C, 0x2B50, 0x2B55, 0x3030, 0x303D, 0x3297, 0x3299, 0x1F004, 0x1F02F, 0x1F09F,
    0x1F0B0, 0x1F0C0, 0x1F0D0, 0x1F0FF, 0x1F171, 0x1F17F, 0x1F18E, 0x1F19A, 0x1F1E5, 0x1F20F,
    0x1F21A, 0x1F22F, 0x1F23A, 0x1F23F, 0x1F25F, 0x1F321, 0x1F393, 0x1F397, 0x1F39B, 0x1F3F0,
    0x1F3F5, 0x1F3FA, 0x1F4FD, 0x1F53D, 0x1F54E, 0x1F567, 0x1F570, 0x1F57A, 0x1F587, 0x1F58D,
    0x1F590, 0x1F596, 0x1F5A5, 0x1F5A8, 0x1F5B2, 0x1F5BC, 0x1F5C4, 0x1F5D3, 0x1F5DE, 0x1F5E1,
    0x1F5E3, 0x1F5E8, 0x1F5EF, 0x1F5F3, 0x1F64F, 0x1F6C5, 0x1F6D2, 0x1F6E5, 0x1F6E9, 0x1F6F0,
    0x1F6FF, 0x1F7F0, 0x1F80F, 0x1F84F, 0x1F85F, 0x1F88F, 0x1F8AF, 0x1F8BF, 0x1F8CF, 0x1F8FF,
    0x1F93A, 0x1F945, 0x1F9FF, 0x1FA5F, 0x1FAFF, 0x1FFFD,
)


def _mask_ignored(text: str) -> str:
    chars = list(text)
    for match in IGNORED_PATTERN.finditer(text):
        for index in range(match.start(), match.end()):
            chars[index] = " "
    return "".join(chars)


def _is_emoji_char(char: str) -> bool:
    code = ord(char)
    if code < 0x00A9:
        return False
    if code in {0xFE0F, 0x200D, 0x20E3}:
        return True
    idx = bisect.bisect_right(_EXTENDED_PICTOGRAPHIC_STARTS, code) - 1
    return idx >= 0 and code <= _EXTENDED_PICTOGRAPHIC_ENDS[idx]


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
    index = 0
    length = len(raw)
    while index < length:
        while index < length and raw[index].isspace():
            index += 1
        if index >= length:
            break
        start = index
        if raw[index] == '"':
            index += 1
            chars: list[str] = []
            while index < length and raw[index] != '"':
                if raw[index] == "\\" and index + 1 < length:
                    chars.append(raw[index + 1])
                    index += 2
                else:
                    chars.append(raw[index])
                    index += 1
            if index < length and raw[index] == '"':
                index += 1
            tokens.append(
                {
                    "raw": raw[start:index],
                    "value": "".join(chars),
                    "start": start,
                    "end": index,
                }
            )
        else:
            while index < length and not raw[index].isspace():
                index += 1
            raw_token = raw[start:index]
            tokens.append(
                {
                    "raw": raw_token,
                    "value": raw_token,
                    "start": start,
                    "end": index,
                }
            )
    return tokens


def _empty_clause() -> dict[str, Any]:
    return {
        "text": [],
        "noteText": [],
        "excludedNoteText": [],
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
            "excludedNoteText",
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
        if is_quoted:
            current["text"].append(lower)
            query["text"].append(lower)
            query["tokens"].append({**token, "kind": kind, "value": value})
            index += 1
            continue

        prop = _property_for(lower)
        neg_prop = _property_for(lower[1:]) if lower.startswith("-") else None
        prefixed_date = _parse_prefixed_date_filter(lower, today)
        neg_prefixed_date = _parse_prefixed_date_filter(lower[1:], today) if lower.startswith("-") else None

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
        elif lower.startswith("-in:note:") and len(lower) > len("-in:note:"):
            kind = "excluded"
            value = value[len("-in:note:") :]
            current["excludedNoteText"].append(value.lower())
            query["excludedNoteText"].append(value.lower())
        elif (bare_match := _match_bare_date_phrase(raw_tokens, index, today)) is not None:
            bare_filter, consumed, negated = bare_match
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
    if any(term in doc["noteLower"] for term in clause.get("excludedNoteText", ())):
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
    root_placement_id: str | None = None,
    limit: int | None = None,
) -> dict[str, Any]:
    """Project matching placements and their complete ancestor paths."""

    query = parse_query(raw_query, today=today)
    root_row = db.execute("SELECT root_placement_id FROM workspace WHERE singleton = 1").fetchone()
    workspace_root = root_row["root_placement_id"] if root_row else "home"
    root = root_placement_id or workspace_root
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
    occurrence_counts: dict[str, int] = {}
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
        nid = placement["nodeId"]
        if nid:
            occurrence_counts[nid] = occurrence_counts.get(nid, 0) + 1
    for siblings in children.values():
        siblings.sort(key=lambda item: (item["rank"], item["id"]))

    if root not in placements:
        return _empty_result(root, query, show_completed)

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

    explicit_completion = bool(query["completion"] or query["excludedCompletion"])
    docs: dict[str, dict[str, Any]] = {}
    order: list[tuple[dict[str, Any], dict[str, Any], int]] = []
    seen: set[str] = set()
    hits: set[str] = set()
    matched_fields: dict[str, dict[str, bool]] = {}
    ancestor_stack: list[dict[str, Any]] = []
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
        del ancestor_stack[depth:]
        order.append((placement, node, depth))
        doc = docs.get(node["id"])
        if doc is None:
            doc = _node_doc(node)
            docs[node["id"]] = doc
        if _matches_node(node, doc, query, ctx, ancestor_stack, docs):
            if limit is None or len(hits) < limit:
                hits.add(placement_id)
                matched_fields[placement_id] = {
                    "text": _field_has_match(doc, "text", query),
                    "note": _field_has_match(doc, "note", query),
                }
        ancestor_stack.append(node)
        for child in reversed(children.get(placement_id, [])):
            stack.append((child, depth + 1))

    hit_details: list[dict[str, Any]] = []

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
