"""Read-only search projection over LoomTree placements."""

from __future__ import annotations

import bisect
import json
import re
import sqlite3
import unicodedata
from datetime import date, datetime, timedelta, timezone
from typing import Any

from backend.dates import (
    _month_bounds,
    _week_bounds,
    _year_bounds,
    date_range_has_month,
    date_range_has_weekday,
    date_ranges_overlap,
    parse_month_name,
    parse_numeric_date,
    parse_single_date_expression,
    parse_weekday_name,
    parse_year_token,
)
from backend.documents import VALID_TEXT_COLORS

_URL_RE = re.compile(r"https?://[^\s<>()]+", re.IGNORECASE)
_VIDEO_HOST_RE = re.compile(
    r"^https?://(?:(?:www\.|m\.)?youtube\.com/(?:watch\b|shorts/|embed/|live/)|youtu\.be/|(?:www\.|player\.)?vimeo\.com/\S+)",
    re.IGNORECASE,
)
_VIDEO_EXT_RE = re.compile(r"\.(?:mp4|webm|mov|m4v|ogv)(?:[?#]|$)", re.IGNORECASE)
_COLOR_ALIASES: dict[str, str] = {
    "grey": "gray",
    "cyan": "teal",
}
_TEXT_STYLE_ALIASES: dict[str, str] = {
    "bold": "bold",
    "italic": "italic",
    "underline": "underline",
    "strike": "strike",
    "strikethrough": "strike",
    "code": "code",
}
_VALID_SEARCH_COLORS: frozenset[str] = VALID_TEXT_COLORS | frozenset({"any", "brown"})


def _is_video_url(url: str) -> bool:
    cleaned = url.rstrip(".,;:!?)\"'")
    return bool(_VIDEO_HOST_RE.match(cleaned) or _VIDEO_EXT_RE.search(cleaned))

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


def _is_prefix_word_char(char: str) -> bool:
    return char.isalnum() or unicodedata.category(char).startswith("M")


def _is_cjk_char(char: str) -> bool:
    code = ord(char)
    return (
        0x3040 <= code <= 0x30FF
        or 0x3400 <= code <= 0x4DBF
        or 0x4E00 <= code <= 0x9FFF
        or 0xAC00 <= code <= 0xD7AF
        or 0xF900 <= code <= 0xFAFF
    )


def _matches_text_term(haystack: str, needle: str, exact: bool) -> bool:
    if not needle:
        return True
    if exact or not _is_prefix_word_char(needle[0]) or _is_cjk_char(needle[0]):
        return needle in haystack
    pos = 0
    while True:
        idx = haystack.find(needle, pos)
        if idx == -1:
            return False
        if idx == 0 or not _is_prefix_word_char(haystack[idx - 1]):
            return True
        pos = idx + 1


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


_QUOTED_OPERATOR_PREFIXES = frozenset({
    "-",
    "in:note:",
    "-in:note:",
    "in:backlink:",
    "-in:backlink:",
    "in:backlinks:",
    "-in:backlinks:",
})


def _read_quoted_segment(raw: str, index: int) -> tuple[str, int]:
    """Read starting at an opening quote and return (unescaped_text, next_index)."""
    length = len(raw)
    index += 1  # skip opening '"'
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
    return "".join(chars), index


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
            unescaped, index = _read_quoted_segment(raw, index)
            tokens.append(
                {
                    "raw": raw[start:index],
                    "value": unescaped,
                    "start": start,
                    "end": index,
                    "quoted": True,
                    "quotePrefix": "",
                    "quotedValue": unescaped,
                }
            )
        else:
            quote_pos = -1
            while index < length and not raw[index].isspace():
                if raw[index] == '"':
                    prefix_candidate = raw[start:index]
                    if prefix_candidate.lower() in _QUOTED_OPERATOR_PREFIXES:
                        quote_pos = index
                        break
                index += 1
            if quote_pos >= 0:
                prefix = raw[start:quote_pos]
                unescaped, index = _read_quoted_segment(raw, quote_pos)
                tokens.append(
                    {
                        "raw": raw[start:index],
                        "value": prefix + unescaped,
                        "start": start,
                        "end": index,
                        "quoted": True,
                        "quotePrefix": prefix,
                        "quotedValue": unescaped,
                    }
                )
            else:
                raw_token = raw[start:index]
                tokens.append(
                    {
                        "raw": raw_token,
                        "value": raw_token,
                        "start": start,
                        "end": index,
                        "quoted": False,
                    }
                )
    return tokens


def _empty_clause() -> dict[str, Any]:
    return {
        "text": [],
        "textTerms": [],
        "noteText": [],
        "noteTextTerms": [],
        "excludedNoteText": [],
        "excludedNoteTextTerms": [],
        "backlinkText": [],
        "backlinkTextTerms": [],
        "excludedBacklinkText": [],
        "excludedBacklinkTextTerms": [],
        "tags": [],
        "mentions": [],
        "completion": [],
        "excludedCompletion": [],
        "properties": [],
        "excludedProperties": [],
        "formatFilters": [],
        "excludedFormatFilters": [],
        "dateFilters": [],
        "excludedDateFilters": [],
        "timeFilters": [],
        "excludedTimeFilters": [],
        "excluded": [],
        "excludedTerms": [],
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
            "backlinkText",
            "excludedBacklinkText",
            "tags",
            "mentions",
            "completion",
            "excludedCompletion",
            "properties",
            "excludedProperties",
            "formatFilters",
            "excludedFormatFilters",
            "dateFilters",
            "excludedDateFilters",
            "timeFilters",
            "excludedTimeFilters",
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
    if lower == "has:link":
        return "hasLink"
    if lower == "has:video":
        return "hasVideo"
    if lower in {"is:mirror", "is:mirrored"}:
        return "isMirror"
    if lower in {"is:backlinks", "is:backlink", "in:backlink", "in:backlinks", "has:backlink", "has:backlinks"}:
        return "isBacklinks"
    if lower in {"is:todo", "is:to-do"}:
        return "isTodo"
    if lower in {"is:numbered", "is:number"}:
        return "isNumbered"
    if lower == "is:h1":
        return "isH1"
    if lower == "is:h2":
        return "isH2"
    if lower == "is:h3":
        return "isH3"
    if lower == "is:heading":
        return "isHeading"
    if lower in {"is:paragraph", "is:p"}:
        return "isParagraph"
    if lower in {"is:quote", "is:blockquote"}:
        return "isQuote"
    if lower == "is:divider":
        return "isDivider"
    if lower == "is:board":
        return "isBoard"
    if lower == "is:table":
        return "isTable"
    if lower in {"is:code-block", "is:codeblock", "is:code"}:
        return "isCodeBlock"
    if lower in {"is:bullet", "is:bullets", "is:list"}:
        return "isBullet"
    return None


_TIME_PREFIXES: tuple[tuple[str, str], ...] = (
    ("last-changed:", "updatedAt"),
    ("changed:", "updatedAt"),
    ("created:", "createdAt"),
    ("completed:", "completedAt"),
)
_REL_DURATION_RE = re.compile(r"^(\d+)(mins?|hrs?|h|d|w|mo|m|y)$")


def _iso_day_start(iso_date: str) -> str:
    return f"{iso_date}T00:00:00+00:00"


def _iso_day_end(iso_date: str) -> str:
    return f"{iso_date}T23:59:59.999999+00:00"


def _parse_format_filter(lower: str) -> dict[str, str] | None:
    if lower.startswith("text:") and len(lower) > 5:
        raw_val = lower[5:]
        if raw_val in _TEXT_STYLE_ALIASES:
            return {"op": "textStyle", "value": _TEXT_STYLE_ALIASES[raw_val]}
        canonical = _COLOR_ALIASES.get(raw_val, raw_val)
        if canonical in _VALID_SEARCH_COLORS:
            return {"op": "textColor", "value": canonical}
        return None
    if lower.startswith("highlight:") and len(lower) > 10:
        raw_val = lower[10:]
        canonical = _COLOR_ALIASES.get(raw_val, raw_val)
        if canonical in _VALID_SEARCH_COLORS:
            return {"op": "highlight", "value": canonical}
        return None
    if lower.startswith("color:") and len(lower) > 6:
        raw_val = lower[6:]
        canonical = _COLOR_ALIASES.get(raw_val, raw_val)
        if canonical in _VALID_SEARCH_COLORS:
            return {"op": "color", "value": canonical}
        return None
    return None


def _parse_time_filter(
    lower: str,
    now_dt: datetime,
    today: date,
    week_start: str = "sunday",
) -> dict[str, Any] | None:
    field: str | None = None
    spec = ""
    for prefix, target_field in _TIME_PREFIXES:
        if lower.startswith(prefix) and len(lower) > len(prefix):
            field = target_field
            spec = lower[len(prefix) :]
            break
    if field is None or not spec:
        return None

    rel = _REL_DURATION_RE.match(spec)
    if rel:
        amount = int(rel.group(1))
        if amount <= 0:
            return None
        unit = rel.group(2)
        if unit in {"min", "mins"}:
            delta = timedelta(minutes=amount)
        elif unit in {"h", "hr", "hrs"}:
            delta = timedelta(hours=amount)
        elif unit == "d":
            delta = timedelta(days=amount)
        elif unit == "w":
            delta = timedelta(weeks=amount)
        elif unit in {"m", "mo"}:
            delta = timedelta(days=30 * amount)
        else:  # "y"
            delta = timedelta(days=365 * amount)
        return {"field": field, "start": (now_dt - delta).isoformat(), "end": None}

    if spec == "today":
        iso = today.isoformat()
        return {"field": field, "start": _iso_day_start(iso), "end": _iso_day_end(iso)}
    if spec == "yesterday":
        iso = (today - timedelta(days=1)).isoformat()
        return {"field": field, "start": _iso_day_start(iso), "end": _iso_day_end(iso)}
    if spec in {"this-week", "this_week"}:
        lo, hi = _week_bounds(today, 0, week_start)
        return {"field": field, "start": _iso_day_start(lo), "end": _iso_day_end(hi)}
    if spec in {"last-week", "last_week"}:
        lo, hi = _week_bounds(today, -1, week_start)
        return {"field": field, "start": _iso_day_start(lo), "end": _iso_day_end(hi)}
    if spec in {"this-month", "this_month"}:
        lo, hi = _month_bounds(today, 0)
        return {"field": field, "start": _iso_day_start(lo), "end": _iso_day_end(hi)}
    if spec in {"last-month", "last_month"}:
        lo, hi = _month_bounds(today, -1)
        return {"field": field, "start": _iso_day_start(lo), "end": _iso_day_end(hi)}
    if spec in {"this-year", "this_year"}:
        lo, hi = _year_bounds(today, 0)
        return {"field": field, "start": _iso_day_start(lo), "end": _iso_day_end(hi)}
    if spec in {"last-year", "last_year"}:
        lo, hi = _year_bounds(today, -1)
        return {"field": field, "start": _iso_day_start(lo), "end": _iso_day_end(hi)}

    if ".." in spec:
        left_raw, right_raw = spec.split("..", 1)
        left_iso = parse_numeric_date(left_raw, today) if left_raw else None
        right_iso = parse_numeric_date(right_raw, today) if right_raw else None
        if (left_raw and not left_iso) or (right_raw and not right_iso):
            return None
        if not left_iso and not right_iso:
            return None
        if left_iso and right_iso and left_iso > right_iso:
            left_iso, right_iso = right_iso, left_iso
        return {
            "field": field,
            "start": _iso_day_start(left_iso) if left_iso else None,
            "end": _iso_day_end(right_iso) if right_iso else None,
        }

    single_iso = parse_numeric_date(spec, today)
    if single_iso:
        return {"field": field, "start": _iso_day_start(single_iso), "end": _iso_day_end(single_iso)}
    return None


def _parse_iso_timestamp(raw: Any) -> datetime | None:
    if not isinstance(raw, str) or not raw:
        return None
    text = raw.strip()
    if text.endswith("Z") or text.endswith("z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _matches_time_filter(node: dict[str, Any], flt: dict[str, Any]) -> bool:
    node_dt = _parse_iso_timestamp(node.get(flt["field"]))
    if node_dt is None:
        return False
    start_dt = _parse_iso_timestamp(flt.get("start"))
    if start_dt is not None and node_dt < start_dt:
        return False
    end_dt = _parse_iso_timestamp(flt.get("end"))
    if end_dt is not None and node_dt > end_dt:
        return False
    return True


def _parse_prefixed_date_filter(
    lower: str,
    today: date,
    week_start: str = "sunday",
) -> dict[str, Any] | None:
    if lower.startswith("date:") and len(lower) > 5:
        parsed = parse_single_date_expression(lower[5:], today, week_start=week_start)
        if parsed:
            return {"op": "range", "start": parsed[0], "end": parsed[1]}
        return None
    if lower.startswith("date-before:") and len(lower) > 12:
        parsed = parse_single_date_expression(lower[12:], today, week_start=week_start)
        if parsed:
            return {"op": "before", "date": parsed[0]}
        return None
    if lower.startswith("date-after:") and len(lower) > 11:
        parsed = parse_single_date_expression(lower[11:], today, week_start=week_start)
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


def _match_bare_date_phrase(
    raw_tokens: list[dict[str, Any]],
    index: int,
    today: date,
    week_start: str = "sunday",
) -> tuple[dict[str, Any], int, bool] | None:
    first = raw_tokens[index]
    if first["raw"].startswith('"'):
        return None
    negated = first["value"].startswith("-") and len(first["value"]) > 1
    first_word = first["value"][1:] if negated else first["value"]

    def is_unquoted(idx: int) -> bool:
        return idx < len(raw_tokens) and not raw_tokens[idx].get("quoted") and not raw_tokens[idx]["raw"].startswith('"')

    # Bare date range `<left> - <right>` or `<left> to <right>` (1-, 2-, or 3-token endpoints, unnegated)
    if not negated:
        for left_len in (3, 2, 1):
            sep_idx = index + left_len
            if sep_idx >= len(raw_tokens) or not is_unquoted(sep_idx):
                continue
            sep_raw = raw_tokens[sep_idx]["raw"]
            if sep_raw != "-" and sep_raw.lower() != "to":
                continue
            if any(not is_unquoted(k) for k in range(index, sep_idx)):
                continue
            left_text = " ".join(t["value"] for t in raw_tokens[index:sep_idx])
            left_date = parse_single_date_expression(left_text, today, week_start=week_start)
            if not left_date:
                continue
            for right_len in (3, 2, 1):
                right_end = sep_idx + 1 + right_len
                if right_end > len(raw_tokens):
                    continue
                if any(not is_unquoted(k) for k in range(sep_idx + 1, right_end)):
                    continue
                right_text = " ".join(t["value"] for t in raw_tokens[sep_idx + 1 : right_end])
                right_date = parse_single_date_expression(right_text, today, week_start=week_start)
                if not right_date:
                    continue
                start_iso = min(left_date[0], right_date[0])
                end_iso = max(left_date[1], right_date[1])
                return {"op": "range", "start": start_iso, "end": end_iso}, left_len + 1 + right_len, False

    # 3-token phrases
    if is_unquoted(index + 1) and is_unquoted(index + 2):
        phrase3 = f"{first_word} {raw_tokens[index + 1]['value']} {raw_tokens[index + 2]['value']}"
        parsed3 = parse_single_date_expression(phrase3, today, week_start=week_start)
        if parsed3:
            return {"op": "range", "start": parsed3[0], "end": parsed3[1]}, 3, negated

    # 2-token phrases
    if is_unquoted(index + 1):
        phrase2 = f"{first_word} {raw_tokens[index + 1]['value']}"
        parsed2 = parse_single_date_expression(phrase2, today, week_start=week_start)
        if parsed2:
            return {"op": "range", "start": parsed2[0], "end": parsed2[1]}, 2, negated

    lower = first_word.lower()
    if lower in SINGLE_NATURAL_DATES:
        parsed = parse_single_date_expression(lower, today, week_start=week_start)
        assert parsed is not None
        return {"op": "range", "start": parsed[0], "end": parsed[1]}, 1, negated
    month = parse_month_name(first_word)
    if month is not None:
        return {"op": "month", "month": month}, 1, negated
    weekday = parse_weekday_name(first_word)
    if weekday is not None:
        parsed = parse_single_date_expression(lower, today, week_start=week_start)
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


def _public_token(token: dict[str, Any], kind: str, value: str) -> dict[str, Any]:
    return {
        "raw": token["raw"],
        "value": value,
        "kind": kind,
        "start": token["start"],
        "end": token["end"],
    }


def parse_query(
    raw: str,
    today: date | None = None,
    now_dt: datetime | None = None,
    week_start: str = "sunday",
) -> dict[str, Any]:
    if now_dt is not None:
        resolved_now = now_dt.replace(tzinfo=timezone.utc) if now_dt.tzinfo is None else now_dt.astimezone(timezone.utc)
        resolved_today = today or resolved_now.date()
    elif today is not None:
        resolved_today = today
        resolved_now = datetime(today.year, today.month, today.day, 23, 59, 59, 999999, tzinfo=timezone.utc)
    else:
        resolved_now = datetime.now(timezone.utc)
        resolved_today = resolved_now.date()
    today = resolved_today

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
        is_quoted = bool(token.get("quoted"))
        quote_prefix = str(token.get("quotePrefix") or "")
        quoted_body = str(token.get("quotedValue") or "") if is_quoted else ""
        is_unquoted_or = not is_quoted and token["raw"] == "OR" and value == "OR"
        is_unquoted_nested = not is_quoted and token["raw"] == ">" and value == ">"
        has_next_term = any(
            nxt["value"]
            and not (not nxt.get("quoted") and nxt["raw"] == "OR" and nxt["value"] == "OR")
            and not (not nxt.get("quoted") and nxt["raw"] == ">" and nxt["value"] == ">")
            for nxt in raw_tokens[index + 1 :]
        )
        if is_unquoted_or and _clause_has_terms(current) and has_next_term:
            flush_branch()
            query["tokens"].append(_public_token(token, "or", "OR"))
            index += 1
            continue
        if is_unquoted_nested and _clause_has_terms(current) and has_next_term:
            pending_ancestors.append(current)
            current = _empty_clause()
            query["tokens"].append(_public_token(token, "nested", ">"))
            index += 1
            continue

        if is_quoted:
            prefix_lower = quote_prefix.lower()
            body_lower = quoted_body.lower()
            if not quoted_body:
                index += 1
                continue
            if prefix_lower == "":
                term = {"value": body_lower, "exact": True}
                current["text"].append(body_lower)
                current["textTerms"].append(term)
                query["text"].append(body_lower)
                query["textTerms"].append(term)
                query["tokens"].append(_public_token(token, "text", quoted_body))
            elif prefix_lower == "-":
                term = {"value": body_lower, "exact": True}
                current["excluded"].append(body_lower)
                current["excludedTerms"].append(term)
                query["excluded"].append(body_lower)
                query["excludedTerms"].append(term)
                query["tokens"].append(_public_token(token, "excluded", quoted_body))
            elif prefix_lower == "in:note:":
                term = {"value": body_lower, "exact": True}
                current["noteText"].append(body_lower)
                current["noteTextTerms"].append(term)
                query["noteText"].append(body_lower)
                query["noteTextTerms"].append(term)
                query["tokens"].append(_public_token(token, "inNote", quoted_body))
            elif prefix_lower == "-in:note:":
                term = {"value": body_lower, "exact": True}
                current["excludedNoteText"].append(body_lower)
                current["excludedNoteTextTerms"].append(term)
                query["excludedNoteText"].append(body_lower)
                query["excludedNoteTextTerms"].append(term)
                query["tokens"].append(_public_token(token, "excludedInNote", quoted_body))
            elif prefix_lower in {"in:backlink:", "in:backlinks:"}:
                term = {"value": body_lower, "exact": True}
                current["backlinkText"].append(body_lower)
                current["backlinkTextTerms"].append(term)
                query["backlinkText"].append(body_lower)
                query["backlinkTextTerms"].append(term)
                query["tokens"].append(_public_token(token, "inBacklink", quoted_body))
            elif prefix_lower in {"-in:backlink:", "-in:backlinks:"}:
                term = {"value": body_lower, "exact": True}
                current["excludedBacklinkText"].append(body_lower)
                current["excludedBacklinkTextTerms"].append(term)
                query["excludedBacklinkText"].append(body_lower)
                query["excludedBacklinkTextTerms"].append(term)
                query["tokens"].append(_public_token(token, "excludedInBacklink", quoted_body))
            index += 1
            continue

        lower = value.lower()
        kind = "text"

        prop = _property_for(lower)
        neg_prop = _property_for(lower[1:]) if lower.startswith("-") else None
        fmt_filter = _parse_format_filter(lower)
        neg_fmt_filter = _parse_format_filter(lower[1:]) if lower.startswith("-") else None
        prefixed_date = _parse_prefixed_date_filter(lower, today, week_start=week_start)
        neg_prefixed_date = (
            _parse_prefixed_date_filter(lower[1:], today, week_start=week_start)
            if lower.startswith("-")
            else None
        )
        time_filter = _parse_time_filter(lower, resolved_now, today, week_start=week_start)
        neg_time_filter = (
            _parse_time_filter(lower[1:], resolved_now, today, week_start=week_start)
            if lower.startswith("-")
            else None
        )

        if lower in {"is:completed", "is:complete"}:
            kind = "completed"
            if "completed" not in current["completion"]:
                current["completion"].append("completed")
            if "completed" not in query["completion"]:
                query["completion"].append("completed")
        elif lower in {"is:incomplete", "is:open"}:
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
        elif fmt_filter:
            kind = "format"
            if fmt_filter not in current["formatFilters"]:
                current["formatFilters"].append(fmt_filter)
            if fmt_filter not in query["formatFilters"]:
                query["formatFilters"].append(fmt_filter)
        elif neg_fmt_filter:
            kind = "excludedFormat"
            if neg_fmt_filter not in current["excludedFormatFilters"]:
                current["excludedFormatFilters"].append(neg_fmt_filter)
            if neg_fmt_filter not in query["excludedFormatFilters"]:
                query["excludedFormatFilters"].append(neg_fmt_filter)
        elif time_filter:
            kind = "time"
            current["timeFilters"].append(time_filter)
            query["timeFilters"].append(time_filter)
        elif neg_time_filter:
            kind = "excludedTime"
            current["excludedTimeFilters"].append(neg_time_filter)
            query["excludedTimeFilters"].append(neg_time_filter)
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
            normalized = value.lower()
            term = {"value": normalized, "exact": False}
            current["noteText"].append(normalized)
            current["noteTextTerms"].append(term)
            query["noteText"].append(normalized)
            query["noteTextTerms"].append(term)
        elif lower.startswith("-in:note:") and len(lower) > len("-in:note:"):
            kind = "excludedInNote"
            value = value[len("-in:note:") :]
            normalized = value.lower()
            term = {"value": normalized, "exact": False}
            current["excludedNoteText"].append(normalized)
            current["excludedNoteTextTerms"].append(term)
            query["excludedNoteText"].append(normalized)
            query["excludedNoteTextTerms"].append(term)
        elif (lower.startswith("in:backlink:") and len(lower) > len("in:backlink:")) or (
            lower.startswith("in:backlinks:") and len(lower) > len("in:backlinks:")
        ):
            kind = "inBacklink"
            prefix_len = len("in:backlinks:") if lower.startswith("in:backlinks:") else len("in:backlink:")
            value = value[prefix_len:]
            normalized = value.lower()
            term = {"value": normalized, "exact": False}
            current["backlinkText"].append(normalized)
            current["backlinkTextTerms"].append(term)
            query["backlinkText"].append(normalized)
            query["backlinkTextTerms"].append(term)
        elif (lower.startswith("-in:backlink:") and len(lower) > len("-in:backlink:")) or (
            lower.startswith("-in:backlinks:") and len(lower) > len("-in:backlinks:")
        ):
            kind = "excludedInBacklink"
            prefix_len = len("-in:backlinks:") if lower.startswith("-in:backlinks:") else len("-in:backlink:")
            value = value[prefix_len:]
            normalized = value.lower()
            term = {"value": normalized, "exact": False}
            current["excludedBacklinkText"].append(normalized)
            current["excludedBacklinkTextTerms"].append(term)
            query["excludedBacklinkText"].append(normalized)
            query["excludedBacklinkTextTerms"].append(term)
        elif (bare_match := _match_bare_date_phrase(raw_tokens, index, today, week_start=week_start)) is not None:
            bare_filter, consumed, negated = bare_match
            end_token = raw_tokens[index + consumed - 1]
            span_raw = raw[token["start"] : end_token["end"]]
            if negated:
                neg_filter = {**bare_filter, "requireDate": True}
                current["excludedDateFilters"].append(neg_filter)
                query["excludedDateFilters"].append(neg_filter)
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
                normalized = body.lower()
                term = {"value": normalized, "exact": False}
                current["excluded"].append(normalized)
                current["excludedTerms"].append(term)
                query["excluded"].append(normalized)
                query["excludedTerms"].append(term)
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
            term = {"value": lower, "exact": False}
            current["text"].append(lower)
            current["textTerms"].append(term)
            query["text"].append(lower)
            query["textTerms"].append(term)
        query["tokens"].append(_public_token(token, kind, value))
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
    all_marks = [*(node["text"].get("marks") or []), *(node["note"].get("marks") or [])]
    dates: list[dict[str, Any]] = []
    style_marks: set[str] = set()
    text_colors: set[str] = set()
    highlight_colors: set[str] = set()
    has_link = False
    has_video_url = False
    for m in all_marks:
        if not isinstance(m, dict):
            continue
        kind = m.get("kind")
        if kind == "date" and isinstance(m.get("date"), str):
            dates.append({"date": m["date"], "endDate": m.get("endDate")})
        elif kind in {"bold", "italic", "underline", "strike", "code"}:
            style_marks.add(kind)
        elif kind == "color" and isinstance(m.get("color"), str):
            text_colors.add(m["color"].lower())
        elif kind == "highlight" and isinstance(m.get("color"), str):
            highlight_colors.add(m["color"].lower())
        elif kind == "link":
            has_link = True
            href = m.get("href")
            if isinstance(href, str) and _is_video_url(href):
                has_video_url = True
        elif kind == "reference":
            has_link = True

    if not has_link or not has_video_url:
        for raw_field in (text, note):
            if "http://" not in raw_field.lower() and "https://" not in raw_field.lower():
                continue
            for match in _URL_RE.finditer(raw_field):
                has_link = True
                if not has_video_url and _is_video_url(match.group(0)):
                    has_video_url = True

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
        "styleMarks": style_marks,
        "textColors": text_colors,
        "highlightColors": highlight_colors,
        "hasLink": has_link,
        "hasVideoUrl": has_video_url,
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
    if prop == "hasLink":
        return bool(doc.get("hasLink"))
    if prop == "hasVideo":
        return node["id"] in ctx.get("videoNodeIds", ()) or bool(doc.get("hasVideoUrl"))
    if prop == "isMirror":
        return ctx["occurrenceCounts"].get(node["id"], 0) > 1
    if prop == "isBacklinks":
        return node["id"] in ctx["backlinkTargetIds"]
    layout_mode = node.get("layoutMode") or "list"
    if prop == "isTodo":
        return layout_mode == "todo"
    if prop == "isNumbered":
        return layout_mode == "numbered"
    if prop == "isH1":
        return layout_mode == "h1"
    if prop == "isH2":
        return layout_mode == "h2"
    if prop == "isH3":
        return layout_mode == "h3"
    if prop == "isHeading":
        return layout_mode in {"h1", "h2", "h3"}
    if prop == "isParagraph":
        return layout_mode == "paragraph"
    if prop == "isQuote":
        return layout_mode == "quote"
    if prop == "isDivider":
        return layout_mode == "divider"
    if prop == "isBoard":
        return layout_mode == "board"
    if prop == "isTable":
        return layout_mode == "table"
    if prop == "isCodeBlock":
        return layout_mode == "code"
    if prop == "isBullet":
        return layout_mode == "list"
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


def _matches_format_filter(doc: dict[str, Any], flt: dict[str, str], ctx: dict[str, Any]) -> bool:
    op = flt["op"]
    val = flt["value"]
    if op == "textStyle":
        return val in doc["styleMarks"]
    if op == "textColor":
        if val == "any":
            return bool(doc["textColors"])
        return val in doc["textColors"]
    if op == "highlight":
        if val == "any":
            return bool(doc["highlightColors"])
        return val in doc["highlightColors"]
    if op == "color":
        tag_colors = ctx.get("tagColors") or {}
        node_tag_colors: set[str] = set()
        if tag_colors:
            for tag in doc["tags"]:
                c = tag_colors.get(f"#{tag}")
                if c:
                    node_tag_colors.add(c)
            for mention in doc["mentions"]:
                c = tag_colors.get(f"@{mention}")
                if c:
                    node_tag_colors.add(c)
        if val == "any":
            return bool(doc["textColors"] or doc["highlightColors"] or node_tag_colors)
        return val in doc["textColors"] or val in doc["highlightColors"] or val in node_tag_colors
    return False


def _matches_backlink_term(node_id: str, term: dict[str, Any], ctx: dict[str, Any]) -> bool:
    entries = (ctx.get("backlinkSourcesByTarget") or {}).get(node_id)
    if not entries:
        return False
    nodes = ctx.get("nodes") or {}
    docs = ctx.get("docs")
    needle = term["value"]
    exact = bool(term["exact"])
    for source_node_id, display_lower in entries:
        if display_lower and _matches_text_term(display_lower, needle, exact):
            return True
        src_node = nodes.get(source_node_id)
        if src_node is None:
            continue
        if docs is not None:
            src_doc = docs.get(source_node_id)
            if src_doc is None:
                src_doc = _node_doc(src_node)
                docs[source_node_id] = src_doc
        else:
            src_doc = _node_doc(src_node)
        if _matches_text_term(src_doc["combinedLower"], needle, exact):
            return True
    return False


def _matches_clause(node: dict[str, Any], doc: dict[str, Any], clause: dict[str, Any], ctx: dict[str, Any]) -> bool:
    if not _matches_completion(node, clause):
        return False
    if any(not _has_property(node, doc, prop, ctx) for prop in clause["properties"]):
        return False
    if any(_has_property(node, doc, prop, ctx) for prop in clause["excludedProperties"]):
        return False
    if any(not _matches_format_filter(doc, flt, ctx) for flt in clause.get("formatFilters", ())):
        return False
    if any(_matches_format_filter(doc, flt, ctx) for flt in clause.get("excludedFormatFilters", ())):
        return False
    if any(not _matches_date_filter(doc, flt) for flt in clause["dateFilters"]):
        return False
    if any(
        (flt.get("requireDate") and not doc["dates"]) or _matches_date_filter(doc, flt)
        for flt in clause["excludedDateFilters"]
    ):
        return False
    if any(not _matches_time_filter(node, flt) for flt in clause.get("timeFilters", ())):
        return False
    if any(_matches_time_filter(node, flt) for flt in clause.get("excludedTimeFilters", ())):
        return False
    if any(tag not in doc["tags"] for tag in clause["tags"]):
        return False
    if any(mention not in doc["mentions"] for mention in clause["mentions"]):
        return False
    text_terms = clause.get("textTerms") or [{"value": t, "exact": False} for t in clause["text"]]
    if any(not _matches_text_term(doc["combinedLower"], term["value"], term["exact"]) for term in text_terms):
        return False
    note_terms = clause.get("noteTextTerms") or [{"value": t, "exact": False} for t in clause["noteText"]]
    if any(not _matches_text_term(doc["noteLower"], term["value"], term["exact"]) for term in note_terms):
        return False
    excl_note_terms = clause.get("excludedNoteTextTerms") or [
        {"value": t, "exact": False} for t in clause.get("excludedNoteText", ())
    ]
    if any(_matches_text_term(doc["noteLower"], term["value"], term["exact"]) for term in excl_note_terms):
        return False
    bl_terms = clause.get("backlinkTextTerms") or [
        {"value": t, "exact": False} for t in clause.get("backlinkText", ())
    ]
    if any(not _matches_backlink_term(node["id"], term, ctx) for term in bl_terms):
        return False
    excl_bl_terms = clause.get("excludedBacklinkTextTerms") or [
        {"value": t, "exact": False} for t in clause.get("excludedBacklinkText", ())
    ]
    if any(_matches_backlink_term(node["id"], term, ctx) for term in excl_bl_terms):
        return False
    excl_terms = clause.get("excludedTerms") or [{"value": t, "exact": False} for t in clause["excluded"]]
    if any(_matches_text_term(doc["combinedLower"], term["value"], term["exact"]) for term in excl_terms):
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
    text_terms = query.get("textTerms") or [{"value": t, "exact": False} for t in query["text"]]
    if any(_matches_text_term(lower, term["value"], term["exact"]) for term in text_terms):
        return True
    if field == "note":
        note_terms = query.get("noteTextTerms") or [{"value": t, "exact": False} for t in query["noteText"]]
        if any(_matches_text_term(lower, term["value"], term["exact"]) for term in note_terms):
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


def _load_week_start_setting(db: sqlite3.Connection) -> str:
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").fetchone():
        return "sunday"
    row = db.execute("SELECT value_json FROM settings WHERE key = 'weekStart'").fetchone()
    if not row:
        return "sunday"
    try:
        val = json.loads(row["value_json"])
    except (TypeError, ValueError):
        return "sunday"
    return val if val in {"sunday", "monday"} else "sunday"


def search_workspace(
    db: sqlite3.Connection,
    raw_query: str,
    show_completed: bool = True,
    today: date | None = None,
    root_placement_id: str | None = None,
    limit: int | None = None,
    now_dt: datetime | None = None,
    week_start: str | None = None,
) -> dict[str, Any]:
    """Project matching placements and their complete ancestor paths."""

    effective_week_start = (
        week_start if week_start in {"sunday", "monday"} else _load_week_start_setting(db)
    )
    query = parse_query(raw_query, today=today, now_dt=now_dt, week_start=effective_week_start)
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
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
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
    video_node_ids: set[str] = set()
    if db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'attachments'").fetchone():
        for row in db.execute("SELECT node_id, mime_type FROM attachments"):
            attachment_node_ids.add(row["node_id"])
            mime = (row["mime_type"] or "").lower()
            if mime.startswith("image/") and mime != "image/svg+xml":
                image_node_ids.add(row["node_id"])
            elif mime.startswith("video/"):
                video_node_ids.add(row["node_id"])

    backlink_target_ids: set[str] = set()
    backlink_sources_by_target: dict[str, list[tuple[str, str]]] = {}
    if db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'backlinks'").fetchone():
        for row in db.execute("SELECT source_node_id, target_node_id, display_text FROM backlinks"):
            target_id = row["target_node_id"]
            backlink_target_ids.add(target_id)
            backlink_sources_by_target.setdefault(target_id, []).append(
                (row["source_node_id"], (row["display_text"] or "").lower())
            )

    tag_colors: dict[str, str] = {}
    if db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tag_colors'").fetchone():
        for row in db.execute("SELECT tag, color FROM tag_colors"):
            tag_colors[(row["tag"] or "").lower()] = (row["color"] or "").lower()

    docs: dict[str, dict[str, Any]] = {}
    ctx = {
        "occurrenceCounts": occurrence_counts,
        "attachmentNodeIds": attachment_node_ids,
        "imageNodeIds": image_node_ids,
        "videoNodeIds": video_node_ids,
        "backlinkTargetIds": backlink_target_ids,
        "backlinkSourcesByTarget": backlink_sources_by_target,
        "tagColors": tag_colors,
        "nodes": nodes,
        "docs": docs,
    }

    explicit_completion = bool(
        query["completion"]
        or query["excludedCompletion"]
        or any(flt["field"] == "completedAt" for flt in query.get("timeFilters", ()))
    )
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
            "createdAt": node["createdAt"],
            "updatedAt": node["updatedAt"],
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
