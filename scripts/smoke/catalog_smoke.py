#!/usr/bin/env python3
"""Read-only online smoke probe for A2A Form Catalog + Core routes (G08).

Sends ONLY GET and HEAD requests. Never creates cases, logs in, uploads, or writes.
Checks original AF routes (/healthz, /readyz, /, /f/{slug}, 4-locale manifests,
/.well-known/agent-card.json, /mcp, unknown /api/*) PLUS G00-A/G00-B catalog SPA
routes (/catalog, /simulate/us-ds160, /downloads, /workspace, /builder) and API
routes (/api/v1/catalog, /api/v1/catalog/manifest).

Flags:
  --allow-unwired-catalog   Accept structured JSON 501 NOT_IMPLEMENTED on
                            /api/v1/catalog* (for FROZEN_SHA baseline before G00-B).
                            Without this flag, /api/v1/catalog* must return 200 JSON.

Exit codes:
  0 = all checks passed
  1 = at least one check failed
  2 = NOT_RUN (APP_ORIGIN unset or invalid)
  4 = BLOCKED (origin unreachable)
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from urllib.parse import urlparse

SENSITIVE_KEYS = re.compile(r"(tenant|member|case|receipt|email|user|account|secret|token|password|database_id)", re.I)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def fetch(origin: str, path: str, method: str = "GET", lang: str | None = None, timeout: float = 10.0) -> tuple[int, dict[str, str], bytes]:
    url = origin.rstrip("/") + path
    req = urllib.request.Request(url, method=method)
    req.add_header("User-Agent", "a2aform-catalog-smoke/0.1 (read-only)")
    if lang:
        req.add_header("Accept-Language", lang)
    try:
        with OPENER.open(req, timeout=timeout) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()


def json_or_none(body: bytes):
    try:
        return json.loads(body)
    except ValueError:
        return None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--allow-unwired-catalog", action="store_true", help="allow JSON 501 NOT_IMPLEMENTED for unwired catalog routes on FROZEN_SHA")
    ap.add_argument("--json", action="store_true", help="output JSON report")
    args = ap.parse_args()

    origin = os.environ.get("APP_ORIGIN", os.environ.get("A2AFORM_BASE_URL", "")).strip().rstrip("/")
    slug = os.environ.get("FORM_SLUG", "relocation")
    timeout = float(os.environ.get("SMOKE_TIMEOUT", "10"))
    parsed = urlparse(origin)
    if not origin or parsed.scheme not in ("http", "https") or not parsed.netloc:
        print("NOT_RUN catalog_smoke: set APP_ORIGIN or A2AFORM_BASE_URL to an http(s) origin.")
        return 2

    try:
        fetch(origin, "/healthz", timeout=timeout)
    except (urllib.error.URLError, OSError) as e:
        print(f"BLOCKED catalog_smoke: cannot reach {origin}: {e}")
        return 4

    results: list[dict[str, str]] = []

    def check(name: str, ok: bool, detail: str = "", status_override: str | None = None) -> None:
        st = status_override if status_override else ("PASS" if ok else "FAIL")
        results.append({"status": st, "name": name, "detail": detail})
        if not args.json:
            print(f"{st} {name}" + (f" :: {detail}" if detail else ""))

    # 1. Operational endpoints
    for p in ("/healthz", "/readyz"):
        st, hdrs, body = fetch(origin, p, timeout=timeout)
        check(f"{p} returns 200 JSON", st == 200 and "application/json" in hdrs.get("content-type", ""), f"status={st}")
        data = json_or_none(body)
        if isinstance(data, dict):
            bad = [k for k in data.keys() if SENSITIVE_KEYS.search(k)]
            check(f"AF-052 {p} exposes no sensitive keys", not bad, f"keys={bad}")

    # 2. Catalog & Core SPA shell routes
    for spa_path in ("/", "/catalog", "/simulate/us-ds160", "/downloads", "/workspace", "/builder", f"/f/{slug}"):
        st, hdrs, body = fetch(origin, spa_path, timeout=timeout)
        check(
            f"SPA route {spa_path} returns 200 HTML",
            st == 200 and "text/html" in hdrs.get("content-type", ""),
            f"status={st} ct={hdrs.get('content-type', '')}",
        )

    # 3. Four-locale relocation manifest + fr fallback
    for req_lang, exp_lang in (("zh-CN", "zh-cn"), ("en", "en"), ("ja", "ja"), ("es", "es"), ("fr", "zh-cn")):
        st, hdrs, body = fetch(origin, f"/api/v1/forms/{slug}/manifest", lang=req_lang, timeout=timeout)
        check(
            f"AF-001/004 manifest {req_lang} -> {exp_lang}",
            st == 200 and hdrs.get("content-language", "").lower() == exp_lang and isinstance(json_or_none(body), dict),
            f"status={st} cl={hdrs.get('content-language', '')}",
        )

    # 4. Unknown API path must NEVER return SPA HTML
    st, hdrs, body = fetch(origin, "/api/v1/__catalog_smoke_unknown__", timeout=timeout)
    check(
        "AF-049 unknown /api/v1/* returns JSON error (not HTML)",
        st != 200 and "text/html" not in hdrs.get("content-type", "") and not body.lstrip().startswith(b"<"),
        f"status={st} ct={hdrs.get('content-type', '')}",
    )

    # 5. Catalog v1 exchange endpoints
    for api_path in ("/api/v1/catalog?q=DS160", "/api/v1/catalog/manifest"):
        st, hdrs, body = fetch(origin, api_path, timeout=timeout)
        ct = hdrs.get("content-type", "")
        data = json_or_none(body)
        is_json = "application/json" in ct and isinstance(data, dict)
        if st == 200 and is_json:
            check(f"EX-02/03 {api_path} live 200 JSON", True, "live catalog API active")
        elif args.allow_unwired_catalog and st == 501 and is_json and data.get("code") == "NOT_IMPLEMENTED":
            check(
                f"EX-02/03 {api_path} unwired baseline JSON 501",
                True,
                "501 NOT_IMPLEMENTED (expected on FROZEN_SHA pending G00-B)",
                status_override="BLOCKED",
            )
        else:
            check(f"EX-02/03 {api_path} contract response", False, f"status={st} ct={ct} code={(data or {}).get('code') if isinstance(data, dict) else None}")

    counts = {s: sum(1 for r in results if r["status"] == s) for s in ("PASS", "FAIL", "BLOCKED", "NOT_RUN")}
    if args.json:
        print(json.dumps({"origin": origin, "allowUnwiredCatalog": args.allow_unwired_catalog, "counts": counts, "results": results}, ensure_ascii=False, indent=2))
    else:
        print(f"catalog_smoke {origin}: " + " ".join(f"{k}={v}" for k, v in counts.items()))
    return 1 if counts["FAIL"] else 0


if __name__ == "__main__":
    sys.exit(main())
