#!/usr/bin/env python3
"""AF-056 pilot load harness: 20 concurrent virtual users for 15 minutes.

Each virtual user owns one synthetic draft and loops: read case (query),
PATCH a field with the current version (save), POST precheck without model.
Latencies are bucketed; attachments and model calls are not exercised here and
must be measured separately. Queue backlog is sampled from LOAD_QUEUE_STATS_URL
when provided, otherwise reported as NOT_RUN.

Targets (docs/delivery/testing.md): query P95 < 500 ms; save and no-model
precheck P95 < 1000 ms; no sustained queue backlog.

Safety: writes are sent only to loopback origins unless --allow-remote is given
for an approved isolated environment. Synthetic data only.

Environment:
  APP_ORIGIN        target origin (required)
  LOAD_COOKIE       applicant session cookie value for __Host-a2aform (required for writes)
  LOAD_CSRF         X-CSRF-Token value, if the instance requires it
  FORM_SLUG         default relocation
  LOAD_USERS        default 20
  LOAD_DURATION     seconds, default 900
  LOAD_QUEUE_STATS_URL  optional read-only endpoint returning {"backlog": n}

Exit codes: 0 targets met; 1 target missed or errors; 2 NOT_RUN (missing target
or session); 4 BLOCKED (unreachable); 5 completed but shorter than 900 s or
fewer than 20 users, so it cannot count as AF-056 evidence.
"""
from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from urllib.parse import urlparse

QUERY_P95_MS = 500.0
WRITE_P95_MS = 1000.0


def request(method: str, url: str, cookie: str | None, csrf: str | None, body=None, idem: str | None = None, timeout=30):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Accept", "application/json")
    req.add_header("Accept-Language", "zh-CN")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if cookie:
        req.add_header("Cookie", f"{os.environ.get("LOAD_COOKIE_NAME", "__Host-a2aform").strip()}={cookie}")
    if csrf and method != "GET":
        req.add_header("X-CSRF-Token", csrf)
    if idem:
        req.add_header("Idempotency-Key", idem)
    start = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status, raw = resp.status, resp.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
    elapsed = (time.perf_counter() - start) * 1000
    try:
        parsed = json.loads(raw)
    except ValueError:
        parsed = None
    return status, parsed, elapsed


def pct(values: list[float], p: float) -> float | None:
    if not values:
        return None
    s = sorted(values)
    k = max(0, min(len(s) - 1, int(round(p / 100 * (len(s) - 1)))))
    return s[k]


class Stats:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.lat: dict[str, list[float]] = {"query": [], "save": [], "precheck": []}
        self.errors: dict[str, int] = {"query": 0, "save": 0, "precheck": 0}

    def add(self, kind: str, ms: float, ok: bool) -> None:
        with self.lock:
            self.lat[kind].append(ms)
            if not ok:
                self.errors[kind] += 1


def virtual_user(idx: int, origin: str, slug: str, cookie: str, csrf: str | None, deadline: float, stats: Stats, setup_errors: list[str]) -> None:
    st, m, _ = request("GET", f"{origin}/api/v1/forms/{slug}/manifest", cookie, csrf)
    if st != 200 or not isinstance(m, dict):
        setup_errors.append(f"user{idx}: manifest {st}")
        return
    st, c, _ = request("POST", f"{origin}/api/v1/forms/{slug}/cases", cookie, csrf, {"formVersion": m["formVersion"]}, f"g08-load-{uuid.uuid4()}")
    if st != 201 or not isinstance(c, dict):
        setup_errors.append(f"user{idx}: create {st}")
        return
    case_id, version = c["caseId"], c["version"]
    n = 0
    while time.perf_counter() < deadline:
        st, body, ms = request("GET", f"{origin}/api/v1/cases/{case_id}", cookie, csrf)
        stats.add("query", ms, st == 200)
        if st == 200 and isinstance(body, dict):
            version = body["version"]
        n += 1
        st, body, ms = request("PATCH", f"{origin}/api/v1/cases/{case_id}", cookie, csrf,
                               {"version": version, "fields": {"address": f"青屿市松月路18号{300 + (n % 50)}室"}}, f"g08-load-{uuid.uuid4()}")
        stats.add("save", ms, st == 200)
        if st == 200 and isinstance(body, dict):
            version = body["version"]
        st, body, ms = request("POST", f"{origin}/api/v1/cases/{case_id}/prechecks", cookie, csrf, {"version": version}, f"g08-load-{uuid.uuid4()}")
        stats.add("precheck", ms, st == 200)
        time.sleep(0.2)


def sample_backlog(url: str, stop: threading.Event, samples: list[tuple[float, int | None]]) -> None:
    t0 = time.time()
    while not stop.is_set():
        try:
            st, body, _ = request("GET", url, None, None)
            samples.append((round(time.time() - t0, 1), body.get("backlog") if isinstance(body, dict) else None))
        except OSError:
            samples.append((round(time.time() - t0, 1), None))
        stop.wait(30)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--allow-remote", action="store_true", help="permit writes to a non-loopback approved isolated origin")
    ap.add_argument("--out", help="write JSON report to this path")
    args = ap.parse_args()

    origin = os.environ.get("APP_ORIGIN", "").strip().rstrip("/")
    cookie = os.environ.get("LOAD_COOKIE", "").strip()
    csrf = os.environ.get("LOAD_CSRF") or None
    slug = os.environ.get("FORM_SLUG", "relocation")
    users = int(os.environ.get("LOAD_USERS", "20"))
    duration = float(os.environ.get("LOAD_DURATION", "900"))
    if not origin:
        print("NOT_RUN load: APP_ORIGIN is not set.")
        return 2
    host = urlparse(origin).hostname or ""
    if host not in ("127.0.0.1", "localhost", "::1") and not args.allow_remote:
        print(f"NOT_RUN load: {origin} is not loopback; pass --allow-remote only for an approved isolated environment.")
        return 2
    if not cookie:
        print("NOT_RUN load: LOAD_COOKIE (synthetic applicant test session) is not set.")
        return 2
    try:
        st, _, _ = request("GET", f"{origin}/healthz", None, None, timeout=5)
    except OSError as e:
        print(f"BLOCKED load: cannot reach {origin}: {e}")
        return 4

    stats = Stats()
    setup_errors: list[str] = []
    backlog: list[tuple[float, int | None]] = []
    stop = threading.Event()
    qurl = os.environ.get("LOAD_QUEUE_STATS_URL")
    sampler = threading.Thread(target=sample_backlog, args=(qurl, stop, backlog), daemon=True) if qurl else None
    if sampler:
        sampler.start()
    started = time.time()
    deadline = time.perf_counter() + duration
    threads = [threading.Thread(target=virtual_user, args=(i, origin, slug, cookie, csrf, deadline, stats, setup_errors)) for i in range(users)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    stop.set()

    report = {"af": "AF-056", "origin": origin, "users": users, "durationSec": duration, "startedEpoch": started,
              "setupErrors": setup_errors, "buckets": {}, "queueBacklog": backlog if qurl else "NOT_RUN",
              "attachmentsAndModel": "measured separately"}
    failed = bool(setup_errors)
    for kind, limit in (("query", QUERY_P95_MS), ("save", WRITE_P95_MS), ("precheck", WRITE_P95_MS)):
        vals = stats.lat[kind]
        p95 = pct(vals, 95)
        report["buckets"][kind] = {"samples": len(vals), "errors": stats.errors[kind],
                                   "p50Ms": pct(vals, 50), "p95Ms": p95, "p99Ms": pct(vals, 99),
                                   "meanMs": statistics.fmean(vals) if vals else None, "limitP95Ms": limit}
        if not vals or p95 is None or p95 >= limit or stats.errors[kind]:
            failed = True
    if qurl and backlog:
        vals = [b for _, b in backlog if b is not None]
        if len(vals) >= 4 and vals[-1] > max(vals[: len(vals) // 2] or [0]) * 2 and vals[-1] > 0:
            report["queueTrend"] = "growing"
            failed = True
    full = users >= 20 and duration >= 900
    report["fullProfile"] = full
    report["result"] = "FAIL" if failed else ("PASS" if full else "PARTIAL_NOT_AF056")
    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
    if failed:
        return 1
    return 0 if full else 5


if __name__ == "__main__":
    sys.exit(main())
