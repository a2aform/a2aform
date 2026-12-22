#!/usr/bin/env python3
"""Validate and summarize qa/results/acceptance-results.csv.

Exit codes: 0 = structure valid (and, with --require-p0, all P0 PASS);
1 = invalid results file; 3 = --require-p0 given and some P0 is not PASS.
The green Python design baseline is never counted as product acceptance.
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / "qa" / "results" / "acceptance-results.csv"
BASELINE = ROOT / "qa" / "acceptance.csv"
STATUSES = {"PASS", "FAIL", "BLOCKED", "NOT_RUN"}
KINDS = {"reference", "mock", "local-worker", "staging", "client", "manual"}
PRODUCT_KINDS = {"local-worker", "staging", "client", "manual"}
EXTRA = ["coreSha", "environment", "locale", "client", "kind", "runAtUtc", "owner", "actual", "status", "evidence", "issue"]


def read(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    with path.open(encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        return list(reader.fieldnames or []), list(reader)


def validate(results_path: Path) -> tuple[list[str], list[dict[str, str]]]:
    errors: list[str] = []
    base_cols, base = read(BASELINE)
    cols, rows = read(results_path)
    if cols != ["case"] + base_cols[1:] + EXTRA:
        errors.append(f"unexpected header: {cols}")
    expected = {r["编号"]: r for r in base}
    seen: set[tuple[str, str, str, str]] = set()
    for i, row in enumerate(rows, start=2):
        case = row.get("case", "")
        if case not in expected:
            errors.append(f"line {i}: unknown case {case!r}")
            continue
        for col in base_cols[1:]:
            if row.get(col) != expected[case][col]:
                errors.append(f"line {i}: {case} column {col} differs from qa/acceptance.csv")
        status = row.get("status", "")
        kind = row.get("kind", "")
        if status not in STATUSES:
            errors.append(f"line {i}: {case} invalid status {status!r}")
        if kind and kind not in KINDS:
            errors.append(f"line {i}: {case} invalid kind {kind!r}")
        if status == "PASS":
            for col in ("kind", "evidence", "actual", "runAtUtc", "coreSha"):
                if not row.get(col, "").strip():
                    errors.append(f"line {i}: {case} PASS requires {col}")
            if row.get("coreSha") == "UNSET":
                errors.append(f"line {i}: {case} PASS requires a pinned coreSha")
            if kind in {"reference", "mock"}:
                errors.append(f"line {i}: {case} cannot PASS product acceptance on {kind} evidence")
        if status in {"FAIL", "BLOCKED"} and not row.get("issue", "").strip():
            errors.append(f"line {i}: {case} {status} requires issue")
        key = (case, row.get("environment", ""), row.get("locale", ""), row.get("client", ""))
        if key in seen:
            errors.append(f"line {i}: duplicate row for {key}")
        seen.add(key)
    missing = set(expected) - {r.get("case") for r in rows}
    if missing:
        errors.append(f"missing cases: {sorted(missing)}")
    return errors, rows


def summarize(rows: list[dict[str, str]]) -> dict:
    """A case is PASS only if every recorded row for it is PASS; FAIL beats BLOCKED beats NOT_RUN."""
    by_case: dict[str, list[dict[str, str]]] = {}
    for row in rows:
        by_case.setdefault(row["case"], []).append(row)
    case_status: dict[str, str] = {}
    for case, items in by_case.items():
        statuses = {r["status"] for r in items}
        if "FAIL" in statuses:
            case_status[case] = "FAIL"
        elif "BLOCKED" in statuses:
            case_status[case] = "BLOCKED"
        elif statuses == {"PASS"} and all(r["kind"] in PRODUCT_KINDS for r in items):
            case_status[case] = "PASS"
        else:
            case_status[case] = "NOT_RUN"
    priority = {r["case"]: r["优先级"] for r in rows}
    out = {"cases": len(case_status), "byStatus": {}, "p0": {}, "p1": {}, "notPassingP0": []}
    out["byStatus"] = {s: sum(1 for v in case_status.values() if v == s) for s in sorted(STATUSES)}
    for p in ("P0", "P1"):
        c = Counter(v for k, v in case_status.items() if priority.get(k) == p)
        out[p.lower()] = {s: c.get(s, 0) for s in sorted(STATUSES)}
    out["notPassingP0"] = sorted(k for k, v in case_status.items() if priority.get(k) == "P0" and v != "PASS")
    out["mvpAccepted"] = not out["notPassingP0"]
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--results", type=Path, default=RESULTS)
    ap.add_argument("--require-p0", action="store_true", help="exit 3 unless every P0 case is PASS")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    errors, rows = validate(args.results)
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    summary = summarize(rows)
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(f"cases={summary['cases']} " + " ".join(f"{k}={v}" for k, v in summary["byStatus"].items()))
        print("P0 " + " ".join(f"{k}={v}" for k, v in summary["p0"].items()))
        print("P1 " + " ".join(f"{k}={v}" for k, v in summary["p1"].items()))
        print("mvpAccepted=" + str(summary["mvpAccepted"]).lower())
    if args.require_p0 and not summary["mvpAccepted"]:
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
