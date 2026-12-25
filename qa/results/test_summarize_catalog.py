"""Self-tests for qa/results/summarize_catalog.py (AF + TH + EX unified validator)."""
import csv
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "summarize_catalog.py"


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True)


class CatalogSummaryValidatorTests(unittest.TestCase):
    def copy_workspace(self) -> Path:
        tmp = Path(tempfile.mkdtemp())
        for name in ("acceptance-results.csv", "th-results.csv", "ex-results.csv", "catalog-acceptance-index.json"):
            shutil.copy2(HERE / name, tmp / name)
        self.addCleanup(shutil.rmtree, tmp)
        return tmp

    def test_committed_three_tier_ledger_validates_cleanly(self):
        p = run("--json")
        self.assertEqual(p.returncode, 0, p.stderr)
        data = json.loads(p.stdout)
        self.assertEqual(data["totalCases"], 86)
        self.assertEqual(data["AF"]["total"], 56)
        self.assertEqual(data["TH"]["total"], 12)
        self.assertEqual(data["EX"]["total"], 18)
        self.assertFalse(data["releaseReady"])
        self.assertEqual(run("--require-p0").returncode, 3)

    def test_mock_evidence_cannot_mark_th_or_ex_as_pass(self):
        tmp = self.copy_workspace()
        th_csv = tmp / "th-results.csv"
        with th_csv.open(encoding="utf-8", newline="") as fh:
            reader = csv.DictReader(fh)
            cols, rows = reader.fieldnames, list(reader)
        rows[0]["status"] = "PASS"
        rows[0]["evidenceKind"] = "mock"
        rows[0]["actualResult"] = "mock passed"
        rows[0]["evidence"] = "tests/catalog/01-catalog-search-scale.test.ts"
        rows[0]["executedAt"] = "2026-12-25T03:50:00Z"
        with th_csv.open("w", encoding="utf-8", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=cols)
            w.writeheader()
            w.writerows(rows)

        p = run(
            "--af-results", str(tmp / "acceptance-results.csv"),
            "--th-results", str(th_csv),
            "--ex-results", str(tmp / "ex-results.csv"),
            "--index", str(tmp / "catalog-acceptance-index.json"),
        )
        self.assertEqual(p.returncode, 1)
        self.assertIn("cannot PASS product acceptance on mock evidence", p.stderr)

    def test_blocked_without_issue_rejected(self):
        tmp = self.copy_workspace()
        ex_csv = tmp / "ex-results.csv"
        with ex_csv.open(encoding="utf-8", newline="") as fh:
            reader = csv.DictReader(fh)
            cols, rows = reader.fieldnames, list(reader)
        rows[0]["status"] = "BLOCKED"
        rows[0]["issue"] = ""
        with ex_csv.open("w", encoding="utf-8", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=cols)
            w.writeheader()
            w.writerows(rows)

        p = run(
            "--af-results", str(tmp / "acceptance-results.csv"),
            "--th-results", str(tmp / "th-results.csv"),
            "--ex-results", str(ex_csv),
            "--index", str(tmp / "catalog-acceptance-index.json"),
        )
        self.assertEqual(p.returncode, 1)
        self.assertIn("requires non-empty issue", p.stderr)

    def test_csv_and_index_json_drift_rejected(self):
        tmp = self.copy_workspace()
        idx_path = tmp / "catalog-acceptance-index.json"
        data = json.loads(idx_path.read_text(encoding="utf-8"))
        for entry in data["cases"]:
            if entry["caseId"] == "EX-01":
                entry["status"] = "NOT_RUN"
        idx_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

        p = run(
            "--af-results", str(tmp / "acceptance-results.csv"),
            "--th-results", str(tmp / "th-results.csv"),
            "--ex-results", str(tmp / "ex-results.csv"),
            "--index", str(idx_path),
        )
        self.assertEqual(p.returncode, 1)
        self.assertIn("status mismatch", p.stderr)

    def test_injecting_th_row_into_af_csv_is_rejected(self):
        tmp = self.copy_workspace()
        af_csv = tmp / "acceptance-results.csv"
        with af_csv.open(encoding="utf-8", newline="") as fh:
            reader = csv.DictReader(fh)
            cols, rows = reader.fieldnames, list(reader)
        extra = dict(rows[0])
        extra["case"] = "TH-001"
        rows.append(extra)
        with af_csv.open("w", encoding="utf-8", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=cols)
            w.writeheader()
            w.writerows(rows)

        p = run(
            "--af-results", str(af_csv),
            "--th-results", str(tmp / "th-results.csv"),
            "--ex-results", str(tmp / "ex-results.csv"),
            "--index", str(tmp / "catalog-acceptance-index.json"),
        )
        self.assertEqual(p.returncode, 1)
        self.assertIn("unknown case 'TH-001'", p.stderr)


if __name__ == "__main__":
    unittest.main()
