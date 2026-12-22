import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";

type AfStatus = "PASS" | "FAIL" | "BLOCKED" | "NOT_RUN";

interface Row { af: string[]; project: string; title: string; status: AfStatus; error?: string }

/**
 * Maps Playwright outcomes to AF acceptance statuses.
 * - passed -> PASS (of this automated check only; qa/results decides acceptance)
 * - error starting with NOT_RUN: / BLOCKED: -> that status
 * - skipped / interrupted / timedOut -> NOT_RUN or FAIL, never silently ignored
 */
export default class AfReporter implements Reporter {
  private rows: Row[] = [];
  constructor(private options: { outFile: string }) {}

  onTestEnd(test: TestCase, result: TestResult) {
    const title = test.titlePath().slice(2).join(" > ");
    const af = Array.from(new Set((test.titlePath().join(" ") + " " + test.tags.join(" ")).match(/AF-\d{3}/g) ?? []));
    const msg = result.error?.message ?? "";
    let status: AfStatus;
    if (result.status === "passed") status = "PASS";
    else if (/NOT_RUN:/.test(msg) || result.status === "skipped") status = "NOT_RUN";
    else if (/BLOCKED:/.test(msg)) status = "BLOCKED";
    else status = "FAIL";
    this.rows.push({ af, project: test.parent.project()?.name ?? "", title, status, error: msg ? msg.split("\n")[0] : undefined });
  }

  onEnd(result: FullResult) {
    const byAf: Record<string, Record<AfStatus, number>> = {};
    for (const r of this.rows) {
      if (!r.af.length) continue;
      for (const af of r.af) {
        byAf[af] ??= { PASS: 0, FAIL: 0, BLOCKED: 0, NOT_RUN: 0 };
        byAf[af][r.status]++;
      }
    }
    const totals = { PASS: 0, FAIL: 0, BLOCKED: 0, NOT_RUN: 0 } as Record<AfStatus, number>;
    this.rows.forEach((r) => totals[r.status]++);
    const out = path.resolve(this.options.outFile);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify({ note: "Automated check outcomes only. Product acceptance is recorded manually in qa/results/acceptance-results.csv with evidence.", playwrightStatus: result.status, totals, byAf, rows: this.rows }, null, 2));
    console.log(`\nAF automated checks: PASS=${totals.PASS} FAIL=${totals.FAIL} BLOCKED=${totals.BLOCKED} NOT_RUN=${totals.NOT_RUN} (report: ${out})`);
  }
}
