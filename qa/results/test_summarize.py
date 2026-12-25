"""Self-tests for the AF acceptance results tracker (harness checks, not product acceptance)."""
import csv
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SCRIPT = HERE / "summarize.py"
RESULTS = HERE / "acceptance-results.csv"
BASELINE = ROOT / "qa" / "acceptance.csv"
EXTRA = ["coreSha", "environment", "locale", "client", "kind", "runAtUtc", "owner", "actual", "status", "evidence", "issue"]


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True)


class TrackerTests(unittest.TestCase):
    def make_blank_results(self) -> Path:
        tmp = Path(tempfile.mkdtemp()) / "results.csv"
        with BASELINE.open(encoding="utf-8-sig", newline="") as fh:
            reader = csv.DictReader(fh)
            base_cols = list(reader.fieldnames or [])
            base_rows = list(reader)
        cols = ["case"] + base_cols[1:] + EXTRA
        with tmp.open("w", encoding="utf-8", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=cols)
            w.writeheader()
            for r in base_rows:
                row = {"case": r["编号"], **{c: r[c] for c in base_cols[1:]}}
                row.update({c: "" for c in EXTRA})
                row["coreSha"] = "UNSET"
                row["environment"] = "local"
                row["owner"] = "G08"
                row["status"] = "NOT_RUN"
                w.writerow(row)
        self.addCleanup(shutil.rmtree, tmp.parent)
        return tmp

    def mutate(self, case: str, **changes: str) -> Path:
        tmp = self.make_blank_results()
        with tmp.open(encoding="utf-8", newline="") as fh:
            reader = csv.DictReader(fh)
            cols, rows = reader.fieldnames, list(reader)
        for row in rows:
            if row["case"] == case:
                row.update(changes)
        with tmp.open("w", encoding="utf-8", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=cols)
            w.writeheader()
            w.writerows(rows)
        return tmp

    def test_map_covers_all_cases(self):
        with (HERE / "acceptance-map.csv").open(encoding="utf-8") as fh:
            mapped = [r["case"] for r in csv.DictReader(fh)]
        with BASELINE.open(encoding="utf-8-sig") as fh:
            base = [r["编号"] for r in csv.DictReader(fh)]
        self.assertEqual(sorted(mapped), sorted(base))
        self.assertEqual(len(mapped), 56)

    def test_committed_results_file_is_valid_and_honest(self):
        p = run()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("cases=56 ", p.stdout)
        self.assertIn("mvpAccepted=false", p.stdout)
        self.assertEqual(run("--require-p0").returncode, 3)

    def test_blank_initial_state_is_all_not_run(self):
        tmp = self.make_blank_results()
        p = run("--results", str(tmp))
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("NOT_RUN=56 PASS=0", p.stdout)
        self.assertEqual(run("--results", str(tmp), "--require-p0").returncode, 3)

    def test_reference_or_mock_cannot_pass(self):
        for kind in ("reference", "mock"):
            tmp = self.mutate(
                "AF-001",
                status="PASS",
                kind=kind,
                evidence="x",
                actual="x",
                runAtUtc="2026-12-22T00:00:00Z",
                coreSha="abc1234",
            )
            p = run("--results", str(tmp))
            self.assertEqual(p.returncode, 1)
            self.assertIn("cannot PASS", p.stderr)

    def test_pass_requires_evidence(self):
        tmp = self.mutate("AF-001", status="PASS", kind="local-worker")
        p = run("--results", str(tmp))
        self.assertEqual(p.returncode, 1)
        self.assertIn("PASS requires evidence", p.stderr)

    def test_unknown_status_rejected(self):
        tmp = self.mutate("AF-002", status="SKIPPED")
        self.assertEqual(run("--results", str(tmp)).returncode, 1)

    def test_fail_requires_issue(self):
        tmp = self.mutate("AF-002", status="FAIL")
        self.assertEqual(run("--results", str(tmp)).returncode, 1)

    def test_valid_pass_counted(self):
        tmp = self.mutate(
            "AF-001",
            status="PASS",
            kind="local-worker",
            evidence="trace.zip",
            actual="ok",
            runAtUtc="2026-12-22T00:00:00Z",
            coreSha="abc1234",
        )
        p = run("--results", str(tmp))
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("NOT_RUN=55 PASS=1", p.stdout)


if __name__ == "__main__":
    unittest.main()
