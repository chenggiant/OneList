"""Tests for SSRF-hardened external link title resolution."""

from __future__ import annotations

import asyncio
import runpy

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.link_title import (
    InvalidLinkUrlError,
    clear_link_title_cache,
    extract_html_title,
    extract_youtube_video_id,
    resolve_link_title,
    validate_public_url,
)

STANFORD_URL = "https://www.youtube.com/watch?v=DGI4vucR71w&list=PLPRcF5HR02_U&index=19"
STANFORD_TITLE = "What Are AI Agents? Agentic Systems Explained | Stanford CS329Z Lecture 1 with Diyi Yang"


@pytest.fixture(autouse=True)
def _clear_cache() -> None:
    clear_link_title_cache()


def test_extract_youtube_video_id_formats() -> None:
    assert extract_youtube_video_id(STANFORD_URL) == "DGI4vucR71w"
    assert extract_youtube_video_id("https://youtu.be/DGI4vucR71w?t=12") == "DGI4vucR71w"
    assert extract_youtube_video_id("https://www.youtube.com/shorts/DGI4vucR71w") == "DGI4vucR71w"
    assert extract_youtube_video_id("https://www.youtube.com/live/DGI4vucR71w?feature=share") == "DGI4vucR71w"
    assert extract_youtube_video_id("https://www.youtube.com/embed/DGI4vucR71w") == "DGI4vucR71w"
    assert extract_youtube_video_id("https://example.com/watch?v=DGI4vucR71w") is None
    assert extract_youtube_video_id("https://www.youtube.com/watch?v=bad") is None


def test_extract_html_title_priority_entities_and_blocked() -> None:
    html = """
    <html><head>
      <title>Fallback &amp; Title</title>
      <meta name="twitter:title" content="Twitter Title" />
      <meta property="og:title" content="  OG   Title &amp; More  " />
    </head></html>
    """
    assert extract_html_title(html) == "OG Title & More"

    html_twitter = """
    <html><head>
      <title>Fallback Title</title>
      <meta name="twitter:title" content="Twitter Title" />
    </head></html>
    """
    assert extract_html_title(html_twitter) == "Twitter Title"

    html_title = "<html><head><title>Plain &lt;HTML&gt; Title</title></head></html>"
    assert extract_html_title(html_title) == "Plain <HTML> Title"

    assert extract_html_title("<html><head><title>Just a moment...</title></head></html>") is None
    assert extract_html_title("<html><head><title>Access Denied</title></head></html>") is None
    assert extract_html_title("<html><head><meta property='og:title' content='Just a moment...'/><title>Real Article</title></head></html>") == "Real Article"


def test_validate_public_url_blocks_private_and_local_hosts() -> None:
    public_dns = lambda _host, _port: ["93.184.216.34"]
    assert validate_public_url("https://example.com/article", resolve_host=public_dns) == "https://example.com/article"

    for bad_scheme in ("javascript:alert(1)", "ftp://example.com/file", "file:///etc/passwd"):
        with pytest.raises(InvalidLinkUrlError):
            validate_public_url(bad_scheme, resolve_host=public_dns)

    for blocked in (
        "http://localhost/test",
        "http://127.0.0.1:8000/api/workspace",
        "http://10.0.0.1/admin",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/secret",
        "http://service.local/internal",
        "http://[::ffff:127.0.0.1]/secret",
    ):
        with pytest.raises(ValueError):
            validate_public_url(blocked)


def test_resolve_link_title_youtube_oembed_and_cache() -> None:
    calls = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["count"] += 1
        assert request.url.host == "www.youtube.com"
        assert request.url.path == "/oembed"
        assert "DGI4vucR71w" in str(request.url)
        return httpx.Response(200, json={"title": STANFORD_TITLE})

    async def run() -> tuple[str | None, str | None]:
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as client:
            first = await resolve_link_title(
                STANFORD_URL, client=client, resolve_host=lambda _h, _p: ["142.250.190.46"]
            )
            second = await resolve_link_title(
                STANFORD_URL, client=client, resolve_host=lambda _h, _p: ["142.250.190.46"]
            )
            return first, second

    first, second = asyncio.run(run())
    assert first == STANFORD_TITLE
    assert second == STANFORD_TITLE
    assert calls["count"] == 1


def test_resolve_link_title_generic_html_and_redirect_ssrf_block() -> None:
    def html_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/redirect-good":
            return httpx.Response(302, headers={"Location": "/article"})
        if request.url.path == "/redirect-evil":
            return httpx.Response(302, headers={"Location": "http://127.0.0.1:8000/api/workspace"})
        return httpx.Response(
            200,
            headers={"Content-Type": "text/html; charset=utf-8"},
            content=b"<html><head><meta property='og:title' content='Great Engineering Post'/></head><body>hi</body></html>",
        )

    def dns(host: str, _port: int) -> list[str]:
        if host == "example.com":
            return ["93.184.216.34"]
        return ["127.0.0.1"]

    async def run() -> tuple[str | None, str | None, str | None]:
        transport = httpx.MockTransport(html_handler)
        async with httpx.AsyncClient(transport=transport) as client:
            good = await resolve_link_title("https://example.com/redirect-good", client=client, resolve_host=dns)
            evil = await resolve_link_title("https://example.com/redirect-evil", client=client, resolve_host=dns)
            local = await resolve_link_title("http://127.0.0.1:8000/api/workspace", client=client, resolve_host=dns)
            return good, evil, local

    good, evil, local = asyncio.run(run())
    assert good == "Great Engineering Post"
    assert evil is None
    assert local is None


def test_api_link_title_endpoint(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOOMTREE_DB", str(tmp_path / "link_title.sqlite3"))
    app = runpy.run_path("backend/app.py")["app"]
    with TestClient(app) as client:
        assert client.get("/api/link-title").status_code == 400
        assert client.get("/api/link-title", params={"url": "javascript:alert(1)"}).status_code == 400
        assert client.get("/api/link-title", params={"url": "ftp://example.com/a"}).status_code == 400
        resp = client.get("/api/link-title", params={"url": "http://127.0.0.1:8000/api/health"})
        assert resp.status_code == 200
        assert resp.json() == {"url": "http://127.0.0.1:8000/api/health", "title": None}
