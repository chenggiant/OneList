"""SSRF-hardened external link title resolver (YouTube oEmbed + HTML metadata)."""

from __future__ import annotations

import asyncio
import ipaddress
import re
import socket
import threading
import time
from collections import OrderedDict
from html.parser import HTMLParser
from typing import Callable
from urllib.parse import parse_qs, quote, urljoin, urlsplit

import httpx

from backend.documents import DocumentError, validate_href

MAX_HTML_BYTES = 1536 * 1024
MAX_REDIRECTS = 5
MAX_TITLE_LENGTH = 240
CACHE_MAX_SIZE = 256
HIT_TTL_SECONDS = 1800.0
MISS_TTL_SECONDS = 120.0

YOUTUBE_HOSTS = frozenset({
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
})
YOUTUBE_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,20}$")
BLOCKED_HOSTNAMES = frozenset({"localhost", "localhost.localdomain"})
BLOCKED_SUFFIXES = (".local", ".internal", ".localhost")
BLOCKED_TITLES = frozenset({
    "just a moment...",
    "just a moment",
    "attention required",
    "attention required! | cloudflare",
    "access denied",
    "403 forbidden",
    "404 not found",
    "page not found",
    "error",
    "robot or human?",
    "are you a robot?",
    "verify you are human",
    "sign in",
    "log in",
    "login",
    "youtube",
    "before you continue to youtube",
    "checking your browser",
    "one moment, please...",
    "ddos-guard",
    "cloudflare",
    "redirecting...",
    "untitled",
})

REQUEST_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}
REQUEST_TIMEOUT = httpx.Timeout(connect=3.0, read=5.0, write=3.0, pool=3.0)


class InvalidLinkUrlError(ValueError):
    """Raised when a URL has an invalid syntax or disallowed scheme."""


class _BlockedLinkHostError(ValueError):
    """Raised internally when a URL targets a private, local, or unresolvable host."""


_cache_lock = threading.Lock()
_title_cache: OrderedDict[str, tuple[float, str | None]] = OrderedDict()


def clear_link_title_cache() -> None:
    with _cache_lock:
        _title_cache.clear()


def _cache_get(key: str) -> tuple[bool, str | None]:
    now = time.monotonic()
    with _cache_lock:
        entry = _title_cache.get(key)
        if entry is None:
            return False, None
        expires_at, value = entry
        if expires_at <= now:
            _title_cache.pop(key, None)
            return False, None
        _title_cache.move_to_end(key)
        return True, value


def _cache_set(key: str, value: str | None) -> None:
    ttl = HIT_TTL_SECONDS if value is not None else MISS_TTL_SECONDS
    expires_at = time.monotonic() + ttl
    with _cache_lock:
        _title_cache[key] = (expires_at, value)
        _title_cache.move_to_end(key)
        while len(_title_cache) > CACHE_MAX_SIZE:
            _title_cache.popitem(last=False)


def _clean_title(raw: str | None, *, strip_youtube_suffix: bool = False) -> str | None:
    if not isinstance(raw, str):
        return None
    normalized = re.sub(r"\s+", " ", raw).strip()
    if not normalized:
        return None
    if strip_youtube_suffix:
        stripped = re.sub(r"\s*-\s*YouTube$", "", normalized, flags=re.IGNORECASE).strip()
        if stripped:
            normalized = stripped
    if normalized.casefold() in BLOCKED_TITLES:
        return None
    if len(normalized) > MAX_TITLE_LENGTH:
        normalized = normalized[: MAX_TITLE_LENGTH - 1].rstrip() + "…"
    return normalized


def extract_youtube_video_id(url: str) -> str | None:
    try:
        parsed = urlsplit(url.strip())
    except ValueError:
        return None
    host = (parsed.hostname or "").lower()
    if host not in YOUTUBE_HOSTS:
        return None
    segments = [seg for seg in parsed.path.split("/") if seg]
    candidate: str | None = None
    if host in {"youtu.be", "www.youtu.be"}:
        if segments:
            candidate = segments[0]
    elif parsed.path.rstrip("/") == "/watch":
        values = parse_qs(parsed.query).get("v")
        if values:
            candidate = values[0]
    elif len(segments) >= 2 and segments[0] in {"shorts", "live", "embed"}:
        candidate = segments[1]
    if candidate and YOUTUBE_VIDEO_ID_RE.match(candidate):
        return candidate
    return None


class _HeadTitleParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.og_title: str | None = None
        self.twitter_title: str | None = None
        self._in_title = False
        self._title_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag_lower = tag.lower()
        if tag_lower == "title":
            self._in_title = True
            return
        if tag_lower != "meta":
            return
        attr_map = {k.lower(): (v or "") for k, v in attrs if k}
        content = attr_map.get("content", "").strip()
        if not content:
            return
        prop = attr_map.get("property", "").strip().lower()
        name = attr_map.get("name", "").strip().lower()
        if (prop == "og:title" or name == "og:title") and not self.og_title:
            self.og_title = content
        elif (name == "twitter:title" or prop == "twitter:title") and not self.twitter_title:
            self.twitter_title = content

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "title":
            self._in_title = False

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self._title_parts.append(data)

    @property
    def title_text(self) -> str:
        return "".join(self._title_parts)


def extract_html_title(html_text: str) -> str | None:
    if not html_text:
        return None
    parser = _HeadTitleParser()
    try:
        parser.feed(html_text)
        parser.close()
    except Exception:
        pass
    for candidate in (parser.og_title, parser.twitter_title, parser.title_text):
        cleaned = _clean_title(candidate)
        if cleaned:
            return cleaned
    return None


def _is_disallowed_ip(raw_ip: str) -> bool:
    try:
        ip = ipaddress.ip_address(raw_ip)
    except ValueError:
        return True
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def _default_resolve_host(hostname: str, port: int) -> list[str]:
    try:
        infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except OSError as error:
        raise _BlockedLinkHostError(f"Unable to resolve host {hostname}") from error
    ips: list[str] = []
    for info in infos:
        sockaddr = info[4]
        if sockaddr and isinstance(sockaddr[0], str):
            ips.append(sockaddr[0])
    return ips


def validate_public_url(
    url: str,
    *,
    resolve_host: Callable[[str, int], list[str]] | None = None,
) -> str:
    try:
        validated = validate_href(url)
    except DocumentError as error:
        raise InvalidLinkUrlError(str(error)) from error
    parsed = urlsplit(validated)
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"}:
        raise InvalidLinkUrlError("link URL must use http or https")
    hostname = (parsed.hostname or "").lower().rstrip(".")
    if not hostname:
        raise InvalidLinkUrlError("link URL must include a host")
    if hostname in BLOCKED_HOSTNAMES or hostname.endswith(BLOCKED_SUFFIXES):
        raise _BlockedLinkHostError("private or local host is not allowed")
    try:
        literal_ip = ipaddress.ip_address(hostname)
    except ValueError:
        literal_ip = None
    if literal_ip is not None:
        if _is_disallowed_ip(str(literal_ip)):
            raise _BlockedLinkHostError("private or local IP is not allowed")
        return validated
    port = parsed.port or (443 if scheme == "https" else 80)
    resolver = resolve_host or _default_resolve_host
    ips = resolver(hostname, port)
    if not ips:
        raise _BlockedLinkHostError("host resolved to no addresses")
    for ip_str in ips:
        if _is_disallowed_ip(ip_str):
            raise _BlockedLinkHostError("host resolves to a private or local address")
    return validated


async def _fetch_youtube_oembed(
    client: httpx.AsyncClient,
    video_id: str,
    *,
    check_public: bool,
    resolve_host: Callable[[str, int], list[str]] | None,
) -> str | None:
    watch_url = f"https://www.youtube.com/watch?v={video_id}"
    oembed_url = f"https://www.youtube.com/oembed?url={quote(watch_url, safe='')}&format=json"
    if check_public:
        await asyncio.to_thread(validate_public_url, oembed_url, resolve_host=resolve_host)
    response = await client.get(oembed_url, headers=REQUEST_HEADERS, follow_redirects=False)
    if response.status_code != 200:
        return None
    data = response.json()
    if not isinstance(data, dict):
        return None
    return _clean_title(data.get("title"), strip_youtube_suffix=True)


async def _fetch_html_title(
    client: httpx.AsyncClient,
    initial_url: str,
    *,
    resolve_host: Callable[[str, int], list[str]] | None,
) -> str | None:
    current_url = initial_url
    for _ in range(MAX_REDIRECTS + 1):
        current_url = await asyncio.to_thread(
            validate_public_url, current_url, resolve_host=resolve_host
        )
        async with client.stream(
            "GET", current_url, headers=REQUEST_HEADERS, follow_redirects=False
        ) as response:
            if response.status_code in {301, 302, 303, 307, 308}:
                location = response.headers.get("location", "").strip()
                if not location:
                    return None
                current_url = urljoin(current_url, location)
                continue
            if response.status_code >= 400:
                return None
            content_type = response.headers.get("content-type", "").lower()
            if content_type and "html" not in content_type and "xml" not in content_type:
                return None
            chunks: list[bytes] = []
            total = 0
            async for chunk in response.aiter_bytes():
                if not chunk:
                    continue
                remaining = MAX_HTML_BYTES - total
                if remaining <= 0:
                    break
                piece = chunk[:remaining]
                chunks.append(piece)
                total += len(piece)
                if total >= 64 and b"</head>" in b"".join(chunks[-2:]).lower():
                    break
            raw_bytes = b"".join(chunks)
            encoding = response.encoding or "utf-8"
            try:
                html_text = raw_bytes.decode(encoding, errors="replace")
            except LookupError:
                html_text = raw_bytes.decode("utf-8", errors="replace")
            host = (urlsplit(current_url).hostname or "").lower()
            title = extract_html_title(html_text)
            return _clean_title(title, strip_youtube_suffix=host in YOUTUBE_HOSTS)
    return None


async def resolve_link_title(
    url: str,
    *,
    client: httpx.AsyncClient | None = None,
    resolve_host: Callable[[str, int], list[str]] | None = None,
    use_cache: bool = True,
) -> str | None:
    raw = url.strip()
    try:
        validated = validate_href(raw)
    except DocumentError as error:
        raise InvalidLinkUrlError(str(error)) from error
    scheme = urlsplit(validated).scheme.lower()
    if scheme not in {"http", "https"}:
        raise InvalidLinkUrlError("link URL must use http or https")

    video_id = extract_youtube_video_id(validated)
    cache_key = f"yt:{video_id}" if video_id else validated
    if use_cache:
        hit, cached = _cache_get(cache_key)
        if hit:
            return cached

    owns_client = client is None
    active_client = client or httpx.AsyncClient(timeout=REQUEST_TIMEOUT, follow_redirects=False)
    try:
        try:
            await asyncio.to_thread(validate_public_url, validated, resolve_host=resolve_host)
        except _BlockedLinkHostError:
            if use_cache:
                _cache_set(cache_key, None)
            return None

        title: str | None = None
        if video_id:
            try:
                title = await _fetch_youtube_oembed(
                    active_client,
                    video_id,
                    check_public=owns_client or resolve_host is not None,
                    resolve_host=resolve_host,
                )
            except (_BlockedLinkHostError, InvalidLinkUrlError, httpx.HTTPError, ValueError):
                title = None

        if title is None:
            try:
                title = await _fetch_html_title(
                    active_client, validated, resolve_host=resolve_host
                )
            except (_BlockedLinkHostError, InvalidLinkUrlError, httpx.HTTPError, ValueError):
                title = None

        if use_cache:
            _cache_set(cache_key, title)
        return title
    finally:
        if owns_client:
            await active_client.aclose()
