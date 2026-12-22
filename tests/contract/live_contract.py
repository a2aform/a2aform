#!/usr/bin/env python3
"""Live, read-only contract checks against a running A2A Form instance.

Only GET requests are sent: no case is created, nothing is written, no mail.
Checks the public manifest in zh-CN/en/ja/es plus the fr fallback (AF-001,
AF-004), the form entry, and that an unknown API path returns a JSON error
rather than the SPA HTML fallback (AF-049).

Environment:
  APP_ORIGIN   e.g. http://127.0.0.1:8787 (required)
  FORM_SLUG    default relocation

Exit codes: 0 all checks passed; 1 at least one check failed;
2 NOT_RUN because APP_ORIGIN is unset; 4 BLOCKED because the origin is unreachable.
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contract_lib as cl  # noqa: E402

TIMEOUT = 10


def get(origin: str, path: str, lang: str | None = None) -> tuple[int, dict[str, str], bytes]:
    req = urllib.request.Request(origin.rstrip("/") + path, method="GET")
    req.add_header("Accept", "*/*")
    if lang:
        req.add_header("Accept-Language", lang)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()


class Report:
    def __init__(self) -> None:
        self.failures: list[str] = []
        self.passed = 0

    def check(self, name: str, ok: bool, detail: str = "") -> None:
        if ok:
            self.passed += 1
            print(f"PASS {name}")
        else:
            self.failures.append(name)
            print(f"FAIL {name} {detail}")


def main() -> int:
    origin = os.environ.get("APP_ORIGIN", "").strip()
    slug = os.environ.get("FORM_SLUG", "relocation")
    if not origin:
        print("NOT_RUN live contract: APP_ORIGIN is not set; no product instance was checked.")
        return 2
    if not origin.startswith(("http://", "https://")):
        print("NOT_RUN live contract: APP_ORIGIN must start with http:// or https://")
        return 2
    try:
        get(origin, "/healthz")
    except (urllib.error.URLError, OSError) as e:
        print(f"BLOCKED live contract: cannot reach {origin}: {e}")
        return 4

    spec = cl.load_spec()
    rep = Report()
    manifest_op = cl.find_operation(spec, "GET", f"/api/v1/forms/{slug}/manifest")[1]
    schema = cl.response_schema(spec, manifest_op, 200, "application/json")
    versions = {}
    for lang, expected in [("zh-CN", "zh-CN"), ("en", "en"), ("ja", "ja"), ("es", "es"), ("fr", "zh-CN")]:
        status, headers, body = get(origin, f"/api/v1/forms/{slug}/manifest", lang)
        rep.check(f"AF-001 manifest {lang} status 200", status == 200, f"got {status}")
        rep.check(f"AF-004 manifest {lang} Content-Language {expected}",
                  headers.get("content-language", "").lower() == expected.lower(),
                  f"got {headers.get('content-language')!r}")
        try:
            data = json.loads(body)
        except ValueError:
            rep.check(f"AF-001 manifest {lang} JSON body", False, body[:120].decode("utf-8", "replace"))
            continue
        errors = cl.validate(schema, data)
        rep.check(f"AF-001 manifest {lang} matches Manifest schema", not errors, "; ".join(errors[:3]))
        versions[lang] = (data.get("slug"), data.get("formVersion"))
        fixture = cl.load_json(cl.ROOT / "fixtures" / f"manifest.{expected}.json")
        rep.check(f"AF-004 manifest {lang} field keys equal fixture",
                  [f.get("key") for f in data.get("fields", [])] == [f["key"] for f in fixture["fields"]])
        text = body.decode("utf-8", "replace")
        rep.check(f"AF-001 manifest {lang} has no applicant data", "caseId" not in text and "receiptId" not in text)
    rep.check("AF-001 manifest slug/formVersion identical across languages", len(set(versions.values())) == 1, str(versions))

    status, headers, body = get(origin, f"/f/{slug}", "zh-CN")
    rep.check("AF-001 form entry status 200", status == 200, f"got {status}")
    rep.check("AF-001 form entry is HTML", "text/html" in headers.get("content-type", ""), headers.get("content-type", ""))
    rep.check("AF-001 form entry advertises same-origin manifest",
              f"/api/v1/forms/{slug}/manifest".encode() in body)

    status, headers, body = get(origin, "/api/v1/__g08_unknown__", "zh-CN")
    ctype = headers.get("content-type", "")
    rep.check("AF-049 unknown API path is not 200", status != 200, f"got {status}")
    rep.check("AF-049 unknown API path does not return HTML", "text/html" not in ctype and not body.lstrip().startswith(b"<"), ctype)
    if "application/json" in ctype:
        try:
            err_schema = cl.response_schema(spec, manifest_op, 404, "application/json")
            errors = cl.validate(err_schema, json.loads(body))
            rep.check("AF-049 unknown API error matches Error schema", not errors, "; ".join(errors[:3]))
        except ValueError:
            rep.check("AF-049 unknown API error is JSON", False)

    print(f"live contract: passed={rep.passed} failed={len(rep.failures)} origin={origin}")
    return 1 if rep.failures else 0


if __name__ == "__main__":
    sys.exit(main())
