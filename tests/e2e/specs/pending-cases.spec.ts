import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { REPO_ROOT, notRun } from "../support/fixtures";

/**
 * Every AF case that has no executable spec yet is registered here as an
 * explicit NOT_RUN test, so it fails loudly and is counted instead of being
 * skipped silently. When a real spec is written for a case, remove its entry
 * from PENDING in the same commit.
 */
interface MapRow { case: string; priority: string; scenario: string; plannedTests: string; notes: string }

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; }
    else if (ch !== "\r") cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

const PENDING: Record<string, string> = {
  "AF-002": "needs private-form fixture and applicant A/B identities",
  "AF-003": "needs client harness and cross-origin collector",
  "AF-007": "needs generic paste-back UI",
  "AF-008": "needs generic paste-back UI",
  "AF-009": "needs real MCP client run (evidence kind client)",
  "AF-010": "needs independent A2A client run (evidence kind client)",
  "AF-011": "needs delegated OAuth tokens for connector",
  "AF-012": "needs form with webOnly identityCheck field",
  "AF-013": "needs reviewer assignment fixtures",
  "AF-014": "needs authenticated applicant session",
  "AF-015": "needs authenticated applicant session",
  "AF-016": "needs upload limits and oversize synthetic file",
  "AF-017": "needs authenticated applicant session",
  "AF-019": "needs signed-page vs electronic-completion fixtures",
  "AF-020": "needs unreadable-signature fixture and reviewer UI",
  "AF-022": "needs anonymous, agent and applicant B credentials",
  "AF-023": "needs controllable test clock",
  "AF-024": "needs connector session and second device context",
  "AF-025": "needs confirmation approval with lost response",
  "AF-027": "needs NEEDS_INFO fixture",
  "AF-030": "needs withdraw flow",
  "AF-031": "needs mail stub and outbox inspection",
  "AF-032": "P1 offline deployment, manual",
  "AF-033": "needs publishing form version 4",
  "AF-034": "needs self-hosted and SaaS deployments of same SHA",
  "AF-036": "needs extraction fixture misreading ZL-2846",
  "AF-037": "needs isolated custom-domain environment",
  "AF-038": "needs confirmation invalidation checks",
  "AF-039": "needs A2A task lifecycle client",
  "AF-040": "needs manual review exception and specialist role",
  "AF-041": "needs admin channel switches",
  "AF-042": "needs anonymous low-risk form",
  "AF-043": "needs separate customer Cloudflare account",
  "AF-044": "needs two tenants with same slug",
  "AF-045": "needs D1 fault injection hooks",
  "AF-046": "needs queue duplicate/DLQ hooks",
  "AF-047": "needs R2 orphan cleanup hooks",
  "AF-048": "manual configuration review",
  "AF-050": "staging rollback drill, manual",
  "AF-051": "real assistant first install and resume, client/manual",
  "AF-052": "needs log capture review",
  "AF-053": "P1 customer external domain, manual",
  "AF-054": "needs admin publishing UI/API",
  "AF-055": "needs consent card and evidence pages",
  "AF-056": "load harness lives in tests/load; no run recorded yet",
};

const map = parseCsv(readFileSync(path.join(REPO_ROOT, "qa/results/acceptance-map.csv"), "utf8")) as unknown as MapRow[];

test.describe("尚未自动化的 AF 用例（显式 NOT_RUN）", () => {
  for (const [id, reason] of Object.entries(PENDING)) {
    const row = map.find((r) => r.case === id);
    test(`${id} ${row?.priority ?? ""} ${row?.scenario ?? ""} pending`, async ({ browserName: _browserName }, testInfo) => {
      if (!row) throw new Error(`${id} missing from qa/results/acceptance-map.csv`);
      notRun(testInfo, `${id} has no executable acceptance test yet: ${reason}`);
    });
  }
});

test("pending registry only lists known AF cases", async () => {
  const known = new Set(map.map((r) => r.case));
  for (const id of Object.keys(PENDING)) {
    if (!known.has(id)) throw new Error(`unknown case ${id}`);
  }
});
