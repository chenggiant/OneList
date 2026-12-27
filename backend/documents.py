"""Restricted rich text documents and UTF-16 boundary helpers."""

from __future__ import annotations

import json
import re
from typing import Any, Callable
from urllib.parse import urlsplit

from backend.dates import is_valid_iso_date, is_valid_time_hm

MARK_KINDS = frozenset({
    "bold",
    "italic",
    "underline",
    "strike",
    "code",
    "color",
    "highlight",
    "link",
    "tag",
    "mention",
    "reference",
    "date",
})
SIMPLE_MARKS = frozenset({"bold", "italic", "underline", "strike", "code"})
ATOMIC_MARK_KINDS = frozenset({"date", "reference", "tag", "mention"})
VALID_TEXT_COLORS = frozenset({
    "red",
    "orange",
    "yellow",
    "green",
    "teal",
    "sky",
    "blue",
    "purple",
    "pink",
    "gray",
})
CURSOR_TARGETS = frozenset({"content", "note"})
MARK_FIELDS = {
    "bold": {"kind", "start", "end"},
    "italic": {"kind", "start", "end"},
    "underline": {"kind", "start", "end"},
    "strike": {"kind", "start", "end"},
    "code": {"kind", "start", "end"},
    "color": {"kind", "start", "end", "color"},
    "highlight": {"kind", "start", "end", "color"},
    "link": {"kind", "start", "end", "href"},
    "tag": {"kind", "start", "end", "value"},
    "mention": {"kind", "start", "end", "value"},
    "reference": {"kind", "start", "end", "target"},
    "date": {"kind", "start", "end", "date"},
}
SAFE_LINK_SCHEMES = frozenset({"http", "https", "mailto", "onelist", "workflowy"})
DATE_REQUIRED_FIELDS = frozenset({"kind", "start", "end", "date"})
DATE_ALLOWED_FIELDS = frozenset({"kind", "start", "end", "date", "endDate", "time", "endTime"})
TITLE_LINK = re.compile(r"\[\[([^\[\]\r\n]+)\]\]")


class DocumentError(ValueError):
    """Raised when an external document or offset fails boundary validation."""


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _validate_text(text: Any, label: str = "document") -> str:
    if not isinstance(text, str):
        raise DocumentError(f"{label} text must be a string")
    for char in text:
        code = ord(char)
        if 0xD800 <= code <= 0xDFFF:
            raise DocumentError(f"{label} contains an invalid surrogate")
    return text


def utf16_length(text: str) -> int:
    return sum(2 if ord(char) > 0xFFFF else 1 for char in text)


def _utf16_index(text: str, offset: int, label: str) -> int:
    if not _is_int(offset):
        raise DocumentError(f"{label} must be an integer")
    if offset < 0:
        raise DocumentError(f"{label} must not be negative")
    units = 0
    for index, char in enumerate(text):
        if units == offset:
            return index
        width = 2 if ord(char) > 0xFFFF else 1
        if units + width > offset:
            raise DocumentError(f"{label} splits a UTF-16 surrogate pair")
        units += width
    if units == offset:
        return len(text)
    raise DocumentError(f"{label} is outside the text range")


def utf16_to_index(text: str, offset: int, label: str = "offset") -> int:
    _validate_text(text)
    return _utf16_index(text, offset, label)


def utf16_offsets(text: str) -> list[int]:
    offsets = [0]
    units = 0
    for char in text:
        units += 2 if ord(char) > 0xFFFF else 1
        offsets.append(units)
    return offsets


def utf16_slice(text: str, start: int, end: int) -> str:
    start_index = utf16_to_index(text, start, "start")
    end_index = utf16_to_index(text, end, "end")
    if start_index > end_index:
        raise DocumentError("start must not be after end")
    return text[start_index:end_index]


def validate_href(href: Any) -> str:
    if not isinstance(href, str) or not href:
        raise DocumentError("link href must be a non-empty string")
    if href != href.strip() or any(char.isspace() or ord(char) < 0x20 or ord(char) == 0x7F for char in href):
        raise DocumentError("link href contains unsafe whitespace or control characters")
    try:
        parsed = urlsplit(href)
    except ValueError as error:
        raise DocumentError("link href is not a valid URL") from error
    scheme = parsed.scheme.lower()
    if scheme not in SAFE_LINK_SCHEMES:
        raise DocumentError("link href must use http, https, mailto, onelist, or workflowy")
    if scheme in {"http", "https"}:
        if not parsed.netloc or not parsed.hostname:
            raise DocumentError("link href must include a host")
    elif scheme in {"onelist", "workflowy"}:
        if not parsed.netloc and not parsed.path.strip() and not parsed.fragment.strip():
            raise DocumentError(f"{scheme} link href must include a target")
    elif not parsed.path.strip():
        raise DocumentError("mailto link href must include an address")
    return href


def _validate_mark(mark: Any, text: str, utf16_len: int, index: int) -> dict[str, Any]:
    if not isinstance(mark, dict):
        raise DocumentError(f"mark {index} must be an object")
    kind = mark.get("kind")
    if not isinstance(kind, str) or kind not in MARK_KINDS:
        raise DocumentError(f"mark {index} has an unsupported kind")
    keys = set(mark.keys())
    if kind == "date":
        if not (DATE_REQUIRED_FIELDS <= keys <= DATE_ALLOWED_FIELDS):
            raise DocumentError(f"mark {index} has invalid fields")
    elif keys != MARK_FIELDS[kind]:
        raise DocumentError(f"mark {index} has invalid fields")
    start = mark["start"]
    end = mark["end"]
    if not _is_int(start) or not _is_int(end):
        raise DocumentError(f"mark {index} offsets must be integers")
    if start < 0 or end > utf16_len or start >= end:
        raise DocumentError(f"mark {index} offsets are outside the text range")
    _utf16_index(text, start, f"mark {index} start")
    _utf16_index(text, end, f"mark {index} end")
    result: dict[str, Any] = {"kind": kind, "start": start, "end": end}
    if kind in SIMPLE_MARKS:
        return result
    if kind in {"color", "highlight"}:
        color = mark["color"]
        if not isinstance(color, str) or color not in VALID_TEXT_COLORS:
            raise DocumentError(f"mark {index} color must be a supported color")
        result["color"] = color
        return result
    if kind == "link":
        result["href"] = validate_href(mark["href"])
    elif kind in {"tag", "mention"}:
        value = mark["value"]
        if not isinstance(value, str) or not value.strip():
            raise DocumentError(f"mark {index} value must be a non-empty string")
        result["value"] = value
    elif kind == "date":
        date_val = mark["date"]
        if not isinstance(date_val, str) or not is_valid_iso_date(date_val):
            raise DocumentError(f"mark {index} date must be a valid YYYY-MM-DD string")
        result["date"] = date_val
        if "endDate" in mark:
            end_val = mark["endDate"]
            if not isinstance(end_val, str) or not is_valid_iso_date(end_val) or end_val < date_val:
                raise DocumentError(f"mark {index} endDate must be a valid YYYY-MM-DD string >= date")
            result["endDate"] = end_val
        if "time" in mark:
            time_val = mark["time"]
            if not is_valid_time_hm(time_val):
                raise DocumentError(f"mark {index} time must be a valid HH:MM string")
            result["time"] = time_val
        if "endTime" in mark:
            end_time_val = mark["endTime"]
            if not is_valid_time_hm(end_time_val):
                raise DocumentError(f"mark {index} endTime must be a valid HH:MM string")
            result["endTime"] = end_time_val
    else:
        target = mark["target"]
        if not isinstance(target, str) or not target.strip():
            raise DocumentError(f"mark {index} target must be a non-empty string")
        result["target"] = target
    return result


def parse_rich_text(value: Any, *, allow_string: bool = False, label: str = "document") -> dict[str, Any]:
    if isinstance(value, str) and allow_string:
        text = _validate_text(value, label)
        return {"text": text, "marks": []}
    if not isinstance(value, dict):
        raise DocumentError(f"{label} must be an object with text and marks")
    if set(value.keys()) != {"text", "marks"}:
        raise DocumentError(f"{label} must contain only text and marks")
    text = _validate_text(value["text"], label)
    marks = value["marks"]
    if not isinstance(marks, list):
        raise DocumentError(f"{label} marks must be an array")
    utf16_len = utf16_length(text)
    parsed_marks = [_validate_mark(mark, text, utf16_len, index) for index, mark in enumerate(marks)]
    return {"text": text, "marks": parsed_marks}


def serialize_rich_text(document: dict[str, Any]) -> str:
    parsed = parse_rich_text(document)
    return json.dumps(parsed, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def validate_cursor(cursor: Any, text: str, label: str = "cursor") -> dict[str, Any]:
    if not isinstance(cursor, dict):
        raise DocumentError(f"{label} must be an object")
    placement_id = cursor.get("placementId")
    if placement_id is not None and not isinstance(placement_id, str):
        raise DocumentError(f"{label} placementId must be a string or null")
    if "target" in cursor and cursor["target"] is not None:
        if cursor["target"] not in CURSOR_TARGETS:
            raise DocumentError(f"{label} target must be 'content' or 'note'")
    start = cursor.get("start", 0)
    end = cursor.get("end", 0)
    utf16_len = utf16_length(text)
    if not _is_int(start) or not _is_int(end):
        raise DocumentError(f"{label} offsets must be integers")
    if start < 0 or end < start or end > utf16_len:
        raise DocumentError(f"{label} offsets are outside the text range")
    _utf16_index(text, start, f"{label} start")
    _utf16_index(text, end, f"{label} end")
    return cursor


def split_rich_text(document: dict[str, Any], offset: int) -> tuple[dict[str, Any], dict[str, Any]]:
    parsed = parse_rich_text(document)
    text = parsed["text"]
    utf16_len = utf16_length(text)
    if not _is_int(offset):
        raise DocumentError("split offset must be an integer")
    if offset < 0 or offset > utf16_len:
        raise DocumentError("split offset is outside the text range")
    index = _utf16_index(text, offset, "split offset")
    left_marks: list[dict[str, Any]] = []
    right_marks: list[dict[str, Any]] = []
    for mark in parsed["marks"]:
        start = mark["start"]
        end = mark["end"]
        if mark["kind"] in ATOMIC_MARK_KINDS and start < offset < end:
            continue
        if start < offset:
            clipped_end = min(end, offset)
            if clipped_end > start:
                left_marks.append({**mark, "start": start, "end": clipped_end})
        if end > offset:
            shifted_start = max(start, offset) - offset
            shifted_end = end - offset
            if shifted_end > shifted_start:
                right_marks.append({**mark, "start": shifted_start, "end": shifted_end})
    return (
        {"text": text[:index], "marks": left_marks},
        {"text": text[index:], "marks": right_marks},
    )


def backlink_entries(
    document: dict[str, Any],
    *,
    target_exists: Callable[[str], bool],
    resolve_title: Callable[[str], str | None],
) -> list[dict[str, Any]]:
    parsed = parse_rich_text(document)
    text = parsed["text"]
    offsets = utf16_offsets(text)
    entries: list[dict[str, Any]] = []
    seen: set[tuple[str, int]] = set()
    reference_ranges: list[tuple[int, int]] = []
    for mark in parsed["marks"]:
        if mark["kind"] != "reference":
            continue
        start = mark["start"]
        end = mark["end"]
        reference_ranges.append((start, end))
        target = mark["target"]
        if not target_exists(target):
            continue
        key = (target, start)
        if key in seen:
            continue
        seen.add(key)
        entries.append({
            "target_node_id": target,
            "start_offset": start,
            "end_offset": end,
            "display_text": utf16_slice(text, start, end),
        })
    for match in TITLE_LINK.finditer(text):
        title = match.group(1)
        if not title.strip():
            continue
        start = offsets[match.start()]
        end = offsets[match.end()]
        if any(range_start < end and start < range_end for range_start, range_end in reference_ranges):
            continue
        target = resolve_title(title)
        if not target:
            continue
        key = (target, start)
        if key in seen:
            continue
        seen.add(key)
        entries.append({
            "target_node_id": target,
            "start_offset": start,
            "end_offset": end,
            "display_text": match.group(0),
        })
    entries.sort(key=lambda entry: (entry["start_offset"], entry["end_offset"], entry["target_node_id"]))
    return entries
