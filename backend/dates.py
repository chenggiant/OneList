"""Date tag parsing, validation, and search helpers matching src/dates.ts."""

from __future__ import annotations

import calendar
import re
from datetime import date, timedelta

ISO_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
TIME_HM_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
_TIME_12H_RE = re.compile(r"^(\d{1,2})(?::([0-5]\d))?\s*(am|pm)$", re.IGNORECASE)
_TIME_24H_RE = re.compile(r"^(\d{1,2}):([0-5]\d)$")
_TRAILING_TIME_RE = re.compile(
    r"^(.*?)\s+(?:at\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2})$",
    re.IGNORECASE,
)

# JavaScript getDay(): Sunday=0 .. Saturday=6
WEEKDAYS: dict[str, int] = {
    "sun": 0, "sunday": 0,
    "mon": 1, "monday": 1,
    "tue": 2, "tues": 2, "tuesday": 2,
    "wed": 3, "weds": 3, "wednesday": 3,
    "thu": 4, "thur": 4, "thurs": 4, "thursday": 4,
    "fri": 5, "friday": 5,
    "sat": 6, "saturday": 6,
}

MONTHS: dict[str, int] = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}


def parse_month_name(raw: str) -> int | None:
    return MONTHS.get(raw.strip().lower().rstrip("."))


def parse_year_token(raw: str) -> int | None:
    s = raw.strip()
    if not re.match(r"^\d{4}$", s):
        return None
    year = int(s)
    return year if 1900 <= year <= 2199 else None


def _strip_ordinal(raw: str) -> str:
    return re.sub(r"(\d+)(?:st|nd|rd|th)$", r"\1", raw, flags=re.IGNORECASE)


def resolve_month_day(month: int, day: int, explicit_year: int | None, today: date | None = None) -> str | None:
    today = today or date.today()
    if explicit_year is not None:
        return _make_iso(explicit_year, month, day)
    try:
        candidate = date(today.year, month, day)
    except ValueError:
        return None
    six_months_ago = today - timedelta(days=180)
    resolved_year = today.year + 1 if candidate < six_months_ago else today.year
    return _make_iso(resolved_year, month, day)


def month_year_bounds(year: int, month: int) -> tuple[str, str] | None:
    if not (1 <= month <= 12 and 1900 <= year <= 2199):
        return None
    last_day = calendar.monthrange(year, month)[1]
    return f"{year:04d}-{month:02d}-01", f"{year:04d}-{month:02d}-{last_day:02d}"


def date_range_has_month(start_iso: str, end_iso: str | None, target_month: int) -> bool:
    start = parse_iso_date(start_iso)
    if not start:
        return False
    end = parse_iso_date(end_iso) if end_iso else start
    if not end:
        return start.month == target_month
    y, m = start.year, start.month
    end_y, end_m = end.year, end.month
    if (end_y - y) * 12 + (end_m - m) >= 11:
        return True
    while y < end_y or (y == end_y and m <= end_m):
        if m == target_month:
            return True
        m += 1
        if m > 12:
            m = 1
            y += 1
    return False


def _resolve_weekday(target_day: int, modifier: str, base: date) -> str:
    current = _js_weekday(base)
    if modifier == "last":
        diff = ((current - target_day) + 7) % 7 or 7
        return (base - timedelta(days=diff)).isoformat()
    if modifier == "next":
        # Upcoming week's occurrence; if today is the day before (e.g. Saturday -> "next sunday"),
        # skip tomorrow (+1) and advance to the following week (+8), matching src/dates.ts.
        days_until_sunday = 7 - current
        offset = days_until_sunday + target_day
        if offset <= 1:
            offset += 7
        return (base + timedelta(days=offset)).isoformat()
    diff = (target_day - current + 7) % 7
    return (base + timedelta(days=diff)).isoformat()


def _js_weekday(d: date) -> int:
    """Convert Python weekday (Mon=0..Sun=6) to JS weekday (Sun=0..Sat=6)."""
    return (d.weekday() + 1) % 7


def parse_iso_date(value: str) -> date | None:
    if not isinstance(value, str):
        return None
    match = ISO_RE.match(value)
    if not match:
        return None
    try:
        return date(int(match.group(1)), int(match.group(2)), int(match.group(3)))
    except ValueError:
        return None


def is_valid_iso_date(value: str) -> bool:
    return parse_iso_date(value) is not None


def is_valid_time_hm(value: object) -> bool:
    return isinstance(value, str) and bool(TIME_HM_RE.match(value))


def parse_time_expression(raw: str) -> str | None:
    """Parse 'HH:MM' (24h) or 'h(:mm)? am/pm' (12h) into canonical 'HH:MM'."""
    if not isinstance(raw, str):
        return None
    s = raw.strip()
    if not s:
        return None
    m12 = _TIME_12H_RE.match(s)
    if m12:
        hour = int(m12.group(1))
        minute = int(m12.group(2)) if m12.group(2) is not None else 0
        meridiem = m12.group(3).lower()
        if hour < 1 or hour > 12:
            return None
        if meridiem == "am":
            hour = 0 if hour == 12 else hour
        else:
            hour = 12 if hour == 12 else hour + 12
        return f"{hour:02d}:{minute:02d}"
    m24 = _TIME_24H_RE.match(s)
    if m24:
        hour = int(m24.group(1))
        minute = int(m24.group(2))
        if 0 <= hour <= 23:
            return f"{hour:02d}:{minute:02d}"
    return None


def _make_iso(year: int, month: int, day: int) -> str | None:
    try:
        return date(year, month, day).isoformat()
    except ValueError:
        return None


def _expand_yy(yy: int) -> int:
    return 1900 + yy if yy >= 70 else 2000 + yy


def parse_numeric_date(raw: str, today: date | None = None) -> str | None:
    today = today or date.today()
    s = raw.strip()
    m = re.match(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$", s)
    if m:
        return _make_iso(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    m = re.match(r"^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$", s)
    if m:
        return _make_iso(int(m.group(3)), int(m.group(1)), int(m.group(2)))
    m = re.match(r"^(\d{1,2})[-/](\d{1,2})[-/](\d{2})$", s)
    if m:
        return _make_iso(_expand_yy(int(m.group(3))), int(m.group(1)), int(m.group(2)))
    m = re.match(r"^(\d{1,2})[-/](\d{1,2})$", s)
    if m:
        return _make_iso(today.year, int(m.group(1)), int(m.group(2)))
    return None


def _week_bounds(base: date, offset_weeks: int, week_start: str = "sunday") -> tuple[str, str]:
    days_since_start = base.weekday() if week_start == "monday" else _js_weekday(base)
    start = base - timedelta(days=days_since_start) + timedelta(weeks=offset_weeks)
    end = start + timedelta(days=6)
    return start.isoformat(), end.isoformat()


def _month_bounds(base: date, offset_months: int) -> tuple[str, str]:
    total = base.year * 12 + (base.month - 1) + offset_months
    year, month_zero = divmod(total, 12)
    month = month_zero + 1
    last_day = calendar.monthrange(year, month)[1]
    return date(year, month, 1).isoformat(), date(year, month, last_day).isoformat()


def _year_bounds(base: date, offset_years: int) -> tuple[str, str]:
    year = base.year + offset_years
    return f"{year:04d}-01-01", f"{year:04d}-12-31"


def _parse_single_date_core(
    raw: str,
    today: date,
    week_start: str = "sunday",
) -> tuple[str, str] | None:
    lower = " ".join(raw.strip().lower().split())
    if not lower:
        return None
    if lower == "today":
        iso = today.isoformat()
        return iso, iso
    if lower == "tomorrow":
        iso = (today + timedelta(days=1)).isoformat()
        return iso, iso
    if lower == "yesterday":
        iso = (today - timedelta(days=1)).isoformat()
        return iso, iso
    if lower == "this week":
        return _week_bounds(today, 0, week_start)
    if lower == "next week":
        return _week_bounds(today, 1, week_start)
    if lower == "last week":
        return _week_bounds(today, -1, week_start)
    if lower == "this month":
        return _month_bounds(today, 0)
    if lower == "next month":
        return _month_bounds(today, 1)
    if lower == "last month":
        return _month_bounds(today, -1)
    if lower == "this year":
        return _year_bounds(today, 0)
    if lower == "next year":
        return _year_bounds(today, 1)
    if lower == "last year":
        return _year_bounds(today, -1)

    wd = re.match(r"^(?:(next|last)\s+)?([a-z]+)$", lower)
    if wd and wd.group(2) in WEEKDAYS:
        iso = _resolve_weekday(WEEKDAYS[wd.group(2)], wd.group(1) or "", today)
        return iso, iso

    in_days = re.match(r"^in\s+(\d{1,3})\s+days?$", lower)
    if in_days:
        iso = (today + timedelta(days=int(in_days.group(1)))).isoformat()
        return iso, iso
    days_ago = re.match(r"^(\d{1,3})\s+days?\s+ago$", lower)
    if days_ago:
        iso = (today - timedelta(days=int(days_ago.group(1)))).isoformat()
        return iso, iso
    next_days = re.match(r"^next\s+(\d{1,3})\s+days?$", lower)
    if next_days:
        return today.isoformat(), (today + timedelta(days=int(next_days.group(1)))).isoformat()
    last_days = re.match(r"^last\s+(\d{1,3})\s+days?$", lower)
    if last_days:
        return (today - timedelta(days=int(last_days.group(1)))).isoformat(), today.isoformat()

    md = re.match(r"^([a-z]+)\.?\s+(\d{1,2}(?:st|nd|rd|th)?)(?:,?\s+(\d{4}))?$", lower)
    if md and md.group(1) in MONTHS:
        iso = resolve_month_day(MONTHS[md.group(1)], int(_strip_ordinal(md.group(2))), int(md.group(3)) if md.group(3) else None, today)
        if iso:
            return iso, iso

    dm = re.match(r"^(\d{1,2}(?:st|nd|rd|th)?)\s+([a-z]+)\.?(?:,?\s+(\d{4}))?$", lower)
    if dm and dm.group(2) in MONTHS:
        iso = resolve_month_day(MONTHS[dm.group(2)], int(_strip_ordinal(dm.group(1))), int(dm.group(3)) if dm.group(3) else None, today)
        if iso:
            return iso, iso

    my = re.match(r"^([a-z]+)\.?\s+(\d{4})$", lower)
    if my and my.group(1) in MONTHS:
        bounds = month_year_bounds(int(my.group(2)), MONTHS[my.group(1)])
        if bounds:
            return bounds

    numeric = parse_numeric_date(raw, today)
    if numeric:
        return numeric, numeric
    return None


def parse_date_time_expression(
    raw: str,
    today: date | None = None,
    week_start: str = "sunday",
) -> tuple[str, str, str | None] | None:
    """Parse a date expression with optional trailing HH:MM or h:mm am/pm time."""
    today = today or date.today()
    direct = _parse_single_date_core(raw, today, week_start)
    if direct is not None:
        return direct[0], direct[1], None
    match = _TRAILING_TIME_RE.match(raw.strip())
    if match:
        prefix, time_part = match.group(1).strip(), match.group(2).strip()
        parsed_time = parse_time_expression(time_part)
        if parsed_time and prefix:
            base = _parse_single_date_core(prefix, today, week_start)
            if base is not None:
                return base[0], base[1], parsed_time
    return None


def parse_single_date_expression(
    raw: str,
    today: date | None = None,
    week_start: str = "sunday",
) -> tuple[str, str] | None:
    parsed = parse_date_time_expression(raw, today, week_start)
    if parsed is None:
        return None
    return parsed[0], parsed[1]


def parse_weekday_name(raw: str) -> int | None:
    return WEEKDAYS.get(raw.strip().lower())


def date_ranges_overlap(a_start: str, a_end: str | None, b_start: str, b_end: str | None) -> bool:
    a_hi = a_end or a_start
    b_hi = b_end or b_start
    return a_start <= b_hi and b_start <= a_hi


def date_range_has_weekday(start_iso: str, end_iso: str | None, weekday: int) -> bool:
    start = parse_iso_date(start_iso)
    if not start:
        return False
    end = parse_iso_date(end_iso) if end_iso else start
    if not end:
        return _js_weekday(start) == weekday
    diff = (end - start).days
    if diff >= 6:
        return True
    for offset in range(max(0, diff) + 1):
        if _js_weekday(start + timedelta(days=offset)) == weekday:
            return True
    return False
