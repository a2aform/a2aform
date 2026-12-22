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
  LOAD_SUBMIT_EVERY     seconds between full synthetic submissions that create
                        notifications (async tasks); 0 disables (default)
  LOAD_CRON_URL         optional local scheduled trigger (wrangler dev does not
                        fire cron itself), e.g. /cdn-cgi/local/scheduled
  LOAD_CRON_EVERY       seconds between scheduled triggers, default 10
  LOAD_DRAIN_WAIT       seconds to keep sampling backlog after the load ends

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
    except OSError as e:
        status, raw = 0, json.dumps({"code": "NETWORK_ERROR", "message": str(e)}).encode()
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
        self.error_details: dict[str, list] = {"query": [], "save": [], "precheck": []}

    def add(self, kind: str, ms: float, ok: bool, detail=None) -> None:
        with self.lock:
            self.lat[kind].append(ms)
            if not ok:
                self.errors[kind] += 1
                if len(self.error_details[kind]) < 20:
                    self.error_details[kind].append(detail)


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
        stats.add("query", ms, st == 200, {"status": st, "code": (body or {}).get("code") if isinstance(body, dict) else None, "at": round(time.time(), 1)})
        if st == 200 and isinstance(body, dict):
            version = body["version"]
        n += 1
        st, body, ms = request("PATCH", f"{origin}/api/v1/cases/{case_id}", cookie, csrf,
                               {"version": version, "fields": {"address": f"青屿市松月路18号{300 + (n % 50)}室"}}, f"g08-load-{uuid.uuid4()}")
        stats.add("save", ms, st == 200, {"status": st, "code": (body or {}).get("code") if isinstance(body, dict) else None, "at": round(time.time(), 1)})
        if st == 200 and isinstance(body, dict):
            version = body["version"]
        st, body, ms = request("POST", f"{origin}/api/v1/cases/{case_id}/prechecks", cookie, csrf, {"version": version}, f"g08-load-{uuid.uuid4()}")
        stats.add("precheck", ms, st == 200, {"status": st, "code": (body or {}).get("code") if isinstance(body, dict) else None, "at": round(time.time(), 1)})
        time.sleep(0.2)


VALID_FIELDS = {"renterName": "林夏", "address": "上海市静安区示例路 18 号 302 室", "leaseStart": "2026-06-01", "leaseEnd": "2027-05-31", "leaseNo": "ZL-2846"}


def pdf_bytes(text: str) -> bytes:
    safe = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = f"BT /F1 12 Tf 72 720 Td ({safe}) Tj ET"
    return (
        "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n"
        "3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n4 0 obj << /Length " + str(len(stream)) + " >> stream\n"
        + stream + "\nendstream endobj\n%%EOF\n"
    ).encode()


def upload(origin: str, cookie: str, csrf: str | None, case_id: str, version: int, key: str, text: str):
    boundary = "----g08load" + uuid.uuid4().hex
    parts = []
    for name, value in (("version", str(version)), ("key", key)):
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{key}.pdf"\r\nContent-Type: application/pdf\r\n\r\n'.encode() + pdf_bytes(text) + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    req = urllib.request.Request(f"{origin}/api/v1/cases/{case_id}/attachments", data=b"".join(parts), method="POST")
    req.add_header("Content-Type", "multipart/form-data; boundary=" + boundary)
    req.add_header("Accept", "application/json")
    req.add_header("Cookie", f"{os.environ.get('LOAD_COOKIE_NAME', '__Host-a2aform').strip()}={cookie}")
    req.add_header("Origin", origin)
    if csrf:
        req.add_header("X-CSRF-Token", csrf)
    req.add_header("Idempotency-Key", f"g08-load-{uuid.uuid4()}")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"null")
        except ValueError:
            return e.code, None


def submit_case(origin: str, slug: str, cookie: str, csrf: str | None):
    """Create, fill, attach, precheck, confirm and approve one synthetic case. Returns (caseId, receiptId, error)."""
    st, m, _ = request("GET", f"{origin}/api/v1/forms/{slug}/manifest", cookie, csrf)
    if st != 200:
        return None, None, f"manifest {st}"
    st, c, _ = request("POST", f"{origin}/api/v1/forms/{slug}/cases", cookie, csrf, {"formVersion": m["formVersion"]}, f"g08-load-{uuid.uuid4()}")
    if st != 201:
        return None, None, f"create {st}"
    cid, v = c["caseId"], c["version"]
    st, b, _ = request("PATCH", f"{origin}/api/v1/cases/{cid}", cookie, csrf, {"version": v, "fields": VALID_FIELDS}, f"g08-load-{uuid.uuid4()}")
    if st != 200:
        return cid, None, f"patch {st}"
    v = b["version"]
    for key, text in (("leasePages", "Lease Contract No: ZL-2846 Renter: Lin Xia"), ("signedProof", "Signature Page Contract No: ZL-2846 Both parties signed")):
        st, b = upload(origin, cookie, csrf, cid, v, key, text)
        if st != 200:
            return cid, None, f"upload {key} {st}"
        v = b.get("version", v)
    st, pc, _ = request("POST", f"{origin}/api/v1/cases/{cid}/prechecks", cookie, csrf, {"version": v}, f"g08-load-{uuid.uuid4()}")
    if st != 200 or not pc.get("passed"):
        return cid, None, f"precheck {st} {json.dumps(pc)[:200] if pc else ''}"
    v = pc.get("version", v)
    st, cf, _ = request("POST", f"{origin}/api/v1/cases/{cid}/confirmations", cookie, csrf, {"version": v, "precheckId": pc["precheckId"]}, f"g08-load-{uuid.uuid4()}")
    if st not in (200, 201) or not isinstance(cf, dict) or "/confirm/" not in str(cf.get("confirmationUrl")):
        return cid, None, f"confirmation {st}"
    conf_id = cf["confirmationUrl"].split("/confirm/")[1]
    st, cur, _ = request("GET", f"{origin}/api/v1/cases/{cid}", cookie, csrf)
    st, ap, _ = request("POST", f"{origin}/api/v1/confirmations/{conf_id}/approve", cookie, csrf, {"version": cur["version"], "approved": True}, f"g08-load-{uuid.uuid4()}")
    receipts = (ap or {}).get("receipts") or []
    if st != 200 or not receipts:
        return cid, None, f"approve {st}"
    return cid, receipts[0].get("receiptId"), None


def notification_submitter(origin, slug, cookie, csrf, deadline, every, submitted: list, lock) -> None:
    while time.perf_counter() < deadline:
        started = time.time()
        try:
            cid, rid, err = submit_case(origin, slug, cookie, csrf)
        except OSError as e:
            cid, rid, err = None, None, f"network {e}"
        with lock:
            submitted.append({"caseId": cid, "receiptId": rid, "submittedEpoch": time.time(), "elapsedSec": round(time.time() - started, 2), "error": err})
        time.sleep(max(0.0, every - (time.time() - started)))


def cron_ticker(url: str, stop: threading.Event, every: float, count: list) -> None:
    while not stop.is_set():
        try:
            request("GET", url, None, None, timeout=60)
            count[0] += 1
        except OSError:
            count[1] += 1
        stop.wait(every)


def sample_backlog(url: str, stop: threading.Event, samples: list) -> None:
    t0 = time.time()
    while not stop.is_set():
        try:
            st, body, _ = request("GET", url, None, None)
            if isinstance(body, dict):
                samples.append((round(time.time() - t0, 1), body.get("backlog"), body.get("byState"), body.get("due")))
            else:
                samples.append((round(time.time() - t0, 1), None, None, None))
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
    backlog: list = []
    stop = threading.Event()
    qurl = os.environ.get("LOAD_QUEUE_STATS_URL")
    sampler = threading.Thread(target=sample_backlog, args=(qurl, stop, backlog), daemon=True) if qurl else None
    if sampler:
        sampler.start()
    submitted: list = []
    sub_lock = threading.Lock()
    submit_every = float(os.environ.get("LOAD_SUBMIT_EVERY", "0") or 0)
    cron_url = os.environ.get("LOAD_CRON_URL")
    cron_count = [0, 0]
    cron_thread = threading.Thread(target=cron_ticker, args=(cron_url, stop, float(os.environ.get("LOAD_CRON_EVERY", "10")), cron_count), daemon=True) if cron_url else None
    if cron_thread:
        cron_thread.start()
    started = time.time()
    deadline = time.perf_counter() + duration
    submitter = threading.Thread(target=notification_submitter, args=(origin, slug, cookie, csrf, deadline, submit_every, submitted, sub_lock), daemon=True) if submit_every > 0 else None
    if submitter:
        submitter.start()
    threads = [threading.Thread(target=virtual_user, args=(i, origin, slug, cookie, csrf, deadline, stats, setup_errors)) for i in range(users)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    if submitter:
        submitter.join(timeout=120)
    # Let the dispatcher drain notifications produced near the end, then take final backlog samples.
    drain_wait = float(os.environ.get("LOAD_DRAIN_WAIT", "0") or 0)
    if drain_wait > 0 and qurl:
        time.sleep(drain_wait)
    stop.set()

    report = {"af": "AF-056", "origin": origin, "users": users, "durationSec": duration, "startedEpoch": started,
              "setupErrors": setup_errors, "buckets": {}, "queueBacklog": backlog if qurl else "NOT_RUN",
              "attachmentsAndModel": "measured separately"}
    failed = bool(setup_errors)
    for kind, limit in (("query", QUERY_P95_MS), ("save", WRITE_P95_MS), ("precheck", WRITE_P95_MS)):
        vals = stats.lat[kind]
        p95 = pct(vals, 95)
        report["buckets"][kind] = {"samples": len(vals), "errors": stats.errors[kind], "errorDetails": stats.error_details[kind],
                                   "p50Ms": pct(vals, 50), "p95Ms": p95, "p99Ms": pct(vals, 99),
                                   "meanMs": statistics.fmean(vals) if vals else None, "limitP95Ms": limit}
        if not vals or p95 is None or p95 >= limit or stats.errors[kind]:
            failed = True
    if submit_every > 0:
        ok = [x for x in submitted if x["receiptId"]]
        report["notificationSubmissions"] = {"attempted": len(submitted), "submitted": len(ok), "errors": [x["error"] for x in submitted if x["error"]][:20], "everySec": submit_every}
        if len(ok) != len(submitted) or not ok:
            failed = True
    if cron_url:
        report["scheduledTriggers"] = {"ok": cron_count[0], "errors": cron_count[1]}
    if qurl and backlog:
        vals = [b[1] for b in backlog if b[1] is not None]
        report["queueBacklogSummary"] = {"samples": len(vals), "max": max(vals) if vals else None, "final": vals[-1] if vals else None,
                                         "finalByState": backlog[-1][2] if backlog else None}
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
