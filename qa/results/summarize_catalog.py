#!/usr/bin/env python3
"""Validate and summarize the unified AF (56) + TH (12) + EX (18) acceptance suite.

Checks:
  1. qa/results/acceptance-results.csv (strictly AF-001..AF-056 via summarize.py)
  2. qa/results/th-results.csv against qa/th-acceptance.csv (TH-001..TH-012)
  3. qa/results/ex-results.csv against qa/ex-acceptance.csv (EX-01..EX-18)
  4. qa/results/catalog-acceptance-index.json (all 86 cases + 17 required fields + exact CSV sync)

Anti-mock honesty gate:
  - Product status PASS is NEVER allowed when evidenceKind is "reference" or "mock".
  - PASS requires testedSha != "UNSET", actualResult, evidence, and executedAt.
  - FAIL and BLOCKED require a non-empty issue explanation or defect ID.
  - releaseReady is true ONLY when every P0 across AF, TH, and EX is PASS on product evidence.

Exit codes:
  0 = structure valid (and, with --require-p0, all P0 PASS across AF+TH+EX)
  1 = validation error
  3 = --require-p0 specified and at least one P0 is not PASS
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
import summarize as af_summarize  # noqa: E402

STATUSES = {"PASS", "FAIL", "BLOCKED", "NOT_RUN"}
EVIDENCE_KINDS = {"reference", "mock", "local-worker", "staging", "client", "manual"}
PRODUCT_KINDS = {"local-worker", "staging", "client", "manual"}
SERIES = {"AF", "TH", "EX"}

INDEX_REQUIRED_FIELDS = [
    "caseId",
    "series",
    "priority",
    "feature",
    "environment",
    "baselineSha",
    "testedSha",
    "client",
    "locale",
    "evidenceKind",
    "testCommand",
    "expectedResult",
    "actualResult",
    "status",
    "evidence",
    "issue",
    "executedAt",
]

TH_EX_CSV_COLUMNS = [
    "caseId",
    "series",
    "priority",
    "feature",
    "environment",
    "baselineSha",
    "testedSha",
    "client",
    "locale",
    "evidenceKind",
    "testCommand",
    "expectedResult",
    "actualResult",
    "status",
    "evidence",
    "issue",
    "executedAt",
    "owner",
    "harnessStatus",
    "harnessEvidenceKind",
]


def read_csv(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    with path.open(encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        return list(reader.fieldnames or []), list(reader)


def validate_series_csv(
    series: str,
    baseline_path: Path,
    results_path: Path,
) -> tuple[list[str], list[dict[str, str]]]:
    errors: list[str] = []
    if not results_path.exists():
        return [f"missing results file: {results_path}"], []
    _, base_rows = read_csv(baseline_path)
    cols, rows = read_csv(results_path)
    if cols != TH_EX_CSV_COLUMNS:
        errors.append(f"{results_path.name}: unexpected header {cols}")

    expected = {r["编号"]: r for r in base_rows}
    seen: set[str] = set()
    for i, row in enumerate(rows, start=2):
        cid = row.get("caseId", "")
        if cid not in expected:
            errors.append(f"{results_path.name}:{i}: unknown caseId {cid!r}")
            continue
        if cid in seen:
            errors.append(f"{results_path.name}:{i}: duplicate caseId {cid!r}")
        seen.add(cid)

        base = expected[cid]
        if row.get("series") != series:
            errors.append(f"{results_path.name}:{i}: {cid} series must be {series!r}")
        if row.get("priority") != base["优先级"]:
            errors.append(f"{results_path.name}:{i}: {cid} priority mismatch ({row.get('priority')} != {base['优先级']})")
        if row.get("feature") != base["模块"]:
            errors.append(f"{results_path.name}:{i}: {cid} feature mismatch")
        if row.get("expectedResult") != base["验收要求"]:
            errors.append(f"{results_path.name}:{i}: {cid} expectedResult differs from {baseline_path.name}")

        status = row.get("status", "")
        kind = row.get("evidenceKind", "")
        if status not in STATUSES:
            errors.append(f"{results_path.name}:{i}: {cid} invalid status {status!r}")
        if kind not in EVIDENCE_KINDS:
            errors.append(f"{results_path.name}:{i}: {cid} invalid evidenceKind {kind!r}")
        if status == "PASS":
            if kind in {"reference", "mock"}:
                errors.append(f"{results_path.name}:{i}: {cid} cannot PASS product acceptance on {kind} evidence")
            for req in ("testedSha", "actualResult", "evidence", "executedAt"):
                if not row.get(req, "").strip():
                    errors.append(f"{results_path.name}:{i}: {cid} PASS requires {req}")
            if row.get("testedSha", "").strip() == "UNSET":
                errors.append(f"{results_path.name}:{i}: {cid} PASS requires pinned testedSha")
        if status in {"FAIL", "BLOCKED"} and not row.get("issue", "").strip():
            errors.append(f"{results_path.name}:{i}: {cid} {status} requires non-empty issue")

        h_status = row.get("harnessStatus", "")
        h_kind = row.get("harnessEvidenceKind", "")
        if h_status and h_status not in STATUSES:
            errors.append(f"{results_path.name}:{i}: {cid} invalid harnessStatus {h_status!r}")
        if h_kind and h_kind not in EVIDENCE_KINDS:
            errors.append(f"{results_path.name}:{i}: {cid} invalid harnessEvidenceKind {h_kind!r}")

    missing = set(expected) - seen
    if missing:
        errors.append(f"{results_path.name}: missing cases {sorted(missing)}")
    return errors, rows


def validate_index_json(
    index_path: Path,
    af_rows: list[dict[str, str]],
    th_rows: list[dict[str, str]],
    ex_rows: list[dict[str, str]],
) -> tuple[list[str], dict]:
    errors: list[str] = []
    if not index_path.exists():
        return [f"missing index file: {index_path}"], {}
    try:
        data = json.loads(index_path.read_text(encoding="utf-8"))
    except ValueError as e:
        return [f"invalid JSON in {index_path}: {e}"], {}

    cases = data.get("cases")
    if not isinstance(cases, list):
        return [f"{index_path.name}: top-level 'cases' must be a list"], {}

    expected_map: dict[str, dict[str, str]] = {}
    for r in af_rows:
        expected_map[r["case"]] = {"series": "AF", "priority": r["优先级"], "status": r["status"]}
    for r in th_rows:
        expected_map[r["caseId"]] = {"series": "TH", "priority": r["priority"], "status": r["status"]}
    for r in ex_rows:
        expected_map[r["caseId"]] = {"series": "EX", "priority": r["priority"], "status": r["status"]}

    seen: set[str] = set()
    for idx, entry in enumerate(cases):
        if not isinstance(entry, dict):
            errors.append(f"{index_path.name}: cases[{idx}] must be an object")
            continue
        for field in INDEX_REQUIRED_FIELDS:
            if field not in entry:
                errors.append(f"{index_path.name}: cases[{idx}] missing required field {field!r}")
        cid = entry.get("caseId", "")
        if cid in seen:
            errors.append(f"{index_path.name}: duplicate caseId {cid!r}")
        seen.add(cid)
        if cid not in expected_map:
            errors.append(f"{index_path.name}: unknown caseId {cid!r}")
            continue
        exp = expected_map[cid]
        if entry.get("series") != exp["series"]:
            errors.append(f"{index_path.name}: {cid} series mismatch ({entry.get('series')} != {exp['series']})")
        if entry.get("priority") != exp["priority"]:
            errors.append(f"{index_path.name}: {cid} priority mismatch ({entry.get('priority')} != {exp['priority']})")
        if entry.get("status") != exp["status"]:
            errors.append(f"{index_path.name}: {cid} status mismatch ({entry.get('status')} != {exp['status']})")
        status = entry.get("status", "")
        kind = entry.get("evidenceKind", "")
        if status not in STATUSES:
            errors.append(f"{index_path.name}: {cid} invalid status {status!r}")
        if kind not in EVIDENCE_KINDS:
            errors.append(f"{index_path.name}: {cid} invalid evidenceKind {kind!r}")
        if status == "PASS" and kind in {"reference", "mock"}:
            errors.append(f"{index_path.name}: {cid} cannot PASS product acceptance on {kind} evidence")
        if status in {"FAIL", "BLOCKED"} and not str(entry.get("issue", "")).strip():
            errors.append(f"{index_path.name}: {cid} {status} requires issue")

    missing = set(expected_map) - seen
    if missing:
        errors.append(f"{index_path.name}: missing cases {sorted(missing)}")
    return errors, data


def count_series(rows: list[dict[str, str]], id_col: str, prio_col: str) -> dict:
    by_status = Counter(r["status"] for r in rows)
    p0 = Counter(r["status"] for r in rows if r[prio_col] == "P0")
    p1 = Counter(r["status"] for r in rows if r[prio_col] == "P1")
    not_passing_p0 = sorted(r[id_col] for r in rows if r[prio_col] == "P0" and r["status"] != "PASS")
    harness_pass = sum(1 for r in rows if r.get("harnessStatus") == "PASS")
    return {
        "total": len(rows),
        "byStatus": {s: by_status.get(s, 0) for s in ("PASS", "FAIL", "BLOCKED", "NOT_RUN")},
        "p0": {s: p0.get(s, 0) for s in ("PASS", "FAIL", "BLOCKED", "NOT_RUN")},
        "p1": {s: p1.get(s, 0) for s in ("PASS", "FAIL", "BLOCKED", "NOT_RUN")},
        "notPassingP0": not_passing_p0,
        "harnessMockPass": harness_pass,
    }


def run_validation(
    af_results: Path = HERE / "acceptance-results.csv",
    th_results: Path = HERE / "th-results.csv",
    ex_results: Path = HERE / "ex-results.csv",
    index_json: Path = HERE / "catalog-acceptance-index.json",
) -> tuple[list[str], dict]:
    errors: list[str] = []

    af_errs, af_rows = af_summarize.validate(af_results)
    errors.extend(f"acceptance-results.csv: {e}" for e in af_errs)

    th_errs, th_rows = validate_series_csv("TH", ROOT / "qa" / "th-acceptance.csv", th_results)
    errors.extend(th_errs)

    ex_errs, ex_rows = validate_series_csv("EX", ROOT / "qa" / "ex-acceptance.csv", ex_results)
    errors.extend(ex_errs)

    idx_errs, _ = validate_index_json(index_json, af_rows, th_rows, ex_rows)
    errors.extend(idx_errs)

    if errors:
        return errors, {}

    af_sum = af_summarize.summarize(af_rows)
    th_sum = count_series(th_rows, "caseId", "priority")
    ex_sum = count_series(ex_rows, "caseId", "priority")

    all_p0_blockers = sorted(
        af_sum["notPassingP0"] + th_sum["notPassingP0"] + ex_sum["notPassingP0"]
    )
    summary = {
        "totalCases": af_sum["cases"] + th_sum["total"] + ex_sum["total"],
        "AF": {
            "total": af_sum["cases"],
            "byStatus": {s: af_sum["byStatus"].get(s, 0) for s in ("PASS", "FAIL", "BLOCKED", "NOT_RUN")},
            "p0": {s: af_sum["p0"].get(s, 0) for s in ("PASS", "FAIL", "BLOCKED", "NOT_RUN")},
            "p1": {s: af_sum["p1"].get(s, 0) for s in ("PASS", "FAIL", "BLOCKED", "NOT_RUN")},
            "notPassingP0": af_sum["notPassingP0"],
        },
        "TH": th_sum,
        "EX": ex_sum,
        "totalNotPassingP0": len(all_p0_blockers),
        "notPassingP0": all_p0_blockers,
        "releaseReady": len(all_p0_blockers) == 0,
    }
    return [], summary


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--af-results", type=Path, default=HERE / "acceptance-results.csv")
    ap.add_argument("--th-results", type=Path, default=HERE / "th-results.csv")
    ap.add_argument("--ex-results", type=Path, default=HERE / "ex-results.csv")
    ap.add_argument("--index", type=Path, default=HERE / "catalog-acceptance-index.json")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--require-p0", action="store_true", help="exit 3 unless every P0 across AF+TH+EX is PASS")
    args = ap.parse_args()

    errors, summary = run_validation(args.af_results, args.th_results, args.ex_results, args.index)
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        for s in ("AF", "TH", "EX"):
            st = summary[s]["byStatus"]
            extra = f" harnessMockPass={summary[s]['harnessMockPass']}" if s in ("TH", "EX") else ""
            print(
                f"{s} total={summary[s]['total']} PASS={st['PASS']} FAIL={st['FAIL']} "
                f"BLOCKED={st['BLOCKED']} NOT_RUN={st['NOT_RUN']}{extra}"
            )
        print(f"TOTAL cases={summary['totalCases']} notPassingP0={summary['totalNotPassingP0']} releaseReady={str(summary['releaseReady']).lower()}")

    if args.require_p0 and not summary["releaseReady"]:
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
