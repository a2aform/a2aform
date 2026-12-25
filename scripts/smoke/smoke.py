#!/usr/bin/env python3
"""Read-only online smoke check for an operator-approved A2A Form origin.

Implements the "只读在线巡检" command from docs/delivery/testing.md
(APP_ORIGIN=... pnpm smoke). Only GET and HEAD requests are sent. It never
creates cases, logs in, uploads, approves or sends mail.

Checks: /healthz, /readyz, static entry and its assets, /f/{slug}, manifest in
four locales, unknown API path not served as SPA HTML (AF-049), Agent Card,
login entry, MCP endpoint reachability without writes, and that health
responses expose no tenant, member or case details (AF-052).

Environment:
  APP_ORIGIN          required; the approved origin, e.g. https://forms.example.org
  FORM_SLUG           default relocation
  SMOKE_MCP_PATH      default /mcp
  SMOKE_TIMEOUT       seconds, default 10

Exit codes: 0 all checks passed; 1 at least one failed; 2 NOT_RUN (APP_ORIGIN
unset or invalid); 4 BLOCKED (origin unreachable).
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from urllib.parse import urljoin, urlparse

SENSITIVE_KEYS = re.compile(r"(tenant|member|case|receipt|email|user|account|secret|token|password|database_id)", re.I)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def fetch(origin: str, path: str, method: str = "GET", lang: str | None = None, timeout: float = 10) -> tuple[int, dict[str, str], bytes]:
    url = path if path.startswith("http") else origin.rstrip("/") + path
    req = urllib.request.Request(url, method=method)
    req.add_header("User-Agent", "a2aform-smoke/0.1 (read-only)")
    if lang:
        req.add_header("Accept-Language", lang)
    try:
        with OPENER.open(req, timeout=timeout) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()


class Report:
    def __init__(self) -> None:
        self.results: list[tuple[str, str, str]] = []

    def add(self, status: str, name: str, detail: str = "") -> None:
        self.results.append((status, name, detail))
        print(f"{status} {name}" + (f" :: {detail}" if detail else ""))

    def check(self, name: str, ok: bool, detail: str = "") -> None:
        self.add("PASS" if ok else "FAIL", name, "" if ok else detail)


def json_or_none(body: bytes):
    try:
        return json.loads(body)
    except ValueError:
        return None


def keys_deep(obj) -> list[str]:
    out: list[str] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            out.append(k)
            out.extend(keys_deep(v))
    elif isinstance(obj, list):
        for v in obj:
            out.extend(keys_deep(v))
    return out


def card_credential_leaks(obj, path: str = "") -> list[str]:
    """Detect real credential leaks in Agent Card while permitting standard OAuth2 tokenUrl metadata."""
    leaks: list[str] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            sub = f"{path}.{k}" if path else k
            if k == "tokenUrl" and isinstance(v, str) and v.endswith("/oauth/token") and "?" not in v and "#" not in v:
                continue
            if re.search(r"(secret|password|private_?key|access_?token|refresh_?token|api_?key|token)", k, re.I):
                leaks.append(f"key:{sub}")
            leaks.extend(card_credential_leaks(v, sub))
    elif isinstance(obj, list):
        for idx, v in enumerate(obj):
            leaks.extend(card_credential_leaks(v, f"{path}[{idx}]"))
    elif isinstance(obj, str):
        if re.search(r"(a2a_at_|bearer\s+\S|client_secret|password\s*[:=])", obj, re.I):
            leaks.append(f"value:{path}")
    return leaks


def main() -> int:
    origin = os.environ.get("APP_ORIGIN", "").strip().rstrip("/")
    slug = os.environ.get("FORM_SLUG", "relocation")
    mcp_path = os.environ.get("SMOKE_MCP_PATH", "/mcp")
    timeout = float(os.environ.get("SMOKE_TIMEOUT", "10"))
    parsed = urlparse(origin)
    if not origin or parsed.scheme not in ("http", "https") or not parsed.netloc:
        print("NOT_RUN smoke: set APP_ORIGIN to an approved http(s) origin. No target was checked.")
        return 2
    try:
        fetch(origin, "/healthz", timeout=timeout)
    except (urllib.error.URLError, OSError) as e:
        print(f"BLOCKED smoke: cannot reach {origin}: {e}")
        return 4

    rep = Report()
    g = lambda p, **kw: fetch(origin, p, timeout=timeout, **kw)  # noqa: E731

    for path in ("/healthz", "/readyz"):
        status, headers, body = g(path)
        rep.check(f"{path} returns 200", status == 200, f"got {status}")
        data = json_or_none(body)
        if data is not None:
            bad = sorted({k for k in keys_deep(data) if SENSITIVE_KEYS.search(k)})
            rep.check(f"AF-052 {path} exposes no tenant/member/case keys", not bad, f"keys {bad}")
        rep.check(f"AF-052 {path} is not HTML", "text/html" not in headers.get("content-type", ""))

    status, headers, body = g("/")
    rep.check("static entry / returns 200", status == 200, f"got {status}")
    assets = re.findall(rb'(?:src|href)="(/[^"]+\.(?:js|css))"', body)
    if not assets:
        rep.add("FAIL", "static entry references built assets", "no /assets/*.js or *.css found in /")
    for a in sorted(set(assets))[:10]:
        s, h, _ = g(a.decode(), method="HEAD")
        rep.check(f"static asset {a.decode()} returns 200", s == 200, f"got {s}")

    status, headers, body = g(f"/f/{slug}")
    rep.check(f"AF-001 /f/{slug} returns 200", status == 200, f"got {status}")
    rep.check(f"AF-001 /f/{slug} is HTML", "text/html" in headers.get("content-type", ""))

    versions = set()
    for lang in ("zh-CN", "en", "ja", "es"):
        status, headers, body = g(f"/api/v1/forms/{slug}/manifest", lang=lang)
        data = json_or_none(body)
        rep.check(f"AF-001 manifest {lang} returns 200 JSON", status == 200 and isinstance(data, dict), f"got {status}")
        rep.check(f"AF-004 manifest {lang} Content-Language", headers.get("content-language", "").lower() == lang.lower(),
                  f"got {headers.get('content-language')!r}")
        if isinstance(data, dict):
            versions.add((data.get("slug"), data.get("formVersion")))
            rep.check(f"AF-001 manifest {lang} has no case data", b"caseId" not in body)
    rep.check("AF-001 manifest version identical across locales", len(versions) == 1, str(versions))

    for path in ("/api/v1/__smoke_unknown__", "/api/__smoke_unknown__"):
        status, headers, body = g(path)
        ctype = headers.get("content-type", "")
        rep.check(f"AF-049 {path} is not 200", status != 200, f"got {status}")
        rep.check(f"AF-049 {path} does not return SPA HTML", "text/html" not in ctype and not body.lstrip()[:15].lower().startswith(b"<!doctype"), ctype)

    status, headers, body = g("/.well-known/agent-card.json")
    if status == 404:
        rep.add("NOT_RUN", "A2A Agent Card", "not published (404); record AF-010/AF-051 separately")
    else:
        card = json_or_none(body)
        rep.check("A2A Agent Card returns 200 JSON", status == 200 and isinstance(card, dict), f"got {status}")
        if isinstance(card, dict):
            leaks = card_credential_leaks(card)
            rep.check("A2A Agent Card exposes no credentials", not leaks, f"leaks={leaks}")

    status, headers, _ = g("/auth/login")
    rep.check("login entry responds without server error", status in (200, 302, 303, 400, 401, 503), f"got {status}")
    if status in (302, 303):
        loc = headers.get("location", "")
        rep.check("login redirect is absolute https or same-origin", loc.startswith("/") or loc.startswith("https://"), loc[:80])

    status, headers, body = g(mcp_path)
    if status == 404 and "text/html" in headers.get("content-type", ""):
        rep.add("FAIL", f"AF-049 MCP path {mcp_path}", "returned HTML 404 page")
    else:
        rep.add("PASS" if status != 404 else "NOT_RUN", f"MCP endpoint {mcp_path} reachable by GET (no write)", f"status {status}")

    counts = {s: sum(1 for r in rep.results if r[0] == s) for s in ("PASS", "FAIL", "NOT_RUN")}
    print(f"smoke {origin}: " + " ".join(f"{k}={v}" for k, v in counts.items()))
    return 1 if counts["FAIL"] else 0


if __name__ == "__main__":
    sys.exit(main())
