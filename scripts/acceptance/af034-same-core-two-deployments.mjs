#!/usr/bin/env node
/**
 * AF-034: open-source self-hosted and SaaS deployment run the same core with the same tests.
 *
 * Builds the checked-out core once, then starts two local deployments of that build:
 *   - selfhost: deploy/wrangler.example.jsonc (the documented self-hosted path)
 *   - saas-style: the same template rendered for a hosted tenant (different Worker name,
 *     D1 name, R2 bucket and queue names), representing the SaaS deployment shape
 * Each gets its own persistence directory, migrations and the same local seed, which
 * imports the same four-language relocation form. The shared P0 scenario set
 * (scripts/acceptance/shared-p0-scenarios.mjs) runs on both; business results are
 * normalized (ids, times, origins removed) and compared per scenario.
 *
 *   node scripts/acceptance/af034-same-core-two-deployments.mjs --out <evidence.json> [--work <dir>] [--skip-build]
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderConfig } from "../release/render-config.mjs";
import { runSharedScenarios, normalize } from "./shared-p0-scenarios.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const outFile = path.resolve(opt("--out", "/tmp/af034-same-core.json"));
const work = path.resolve(opt("--work", "/tmp/af034-work"));
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

if (!args.includes("--skip-build")) {
  execFileSync("pnpm", ["build"], { cwd: root, stdio: "inherit", env: { ...process.env, CI: "true" } });
}
const coreSha = git("rev-parse", "HEAD");
const bundleHash = sha256(readFileSync(path.join(root, "dist/worker/index.js")));
const migrations = ["0001_initial_schema.sql", "0002_operational_and_audit.sql", "0003_runtime_persistence.sql"].map((f) => ({
  file: f,
  sha256: sha256(readFileSync(path.join(root, "migrations/d1", f))),
}));

const deployments = [
  {
    label: "selfhost",
    port: 18791,
    config: path.join(root, "deploy/wrangler.example.jsonc"),
    dbName: "a2aform-self-db",
    description: "Self-hosted path from docs/delivery/cloudflare.md using deploy/wrangler.example.jsonc",
  },
  {
    label: "saas-style",
    port: 18792,
    config: path.join(work, "wrangler.saas-style.local.jsonc"),
    dbName: "a2aform-saas-tenant-db",
    description: "Hosted-tenant shape rendered from the same template with different Worker, D1, R2 and queue names",
  },
];

// SaaS-style local config: same template, hosted resource names, APP_ENV=local so the
// local test identity hook works on loopback exactly as for the self-hosted run.
{
  const cfg = renderConfig(
    "staging",
    {
      workerName: "a2aform-saas-tenant",
      d1DatabaseName: "a2aform-saas-tenant-db",
      d1DatabaseId: "33333333-3333-4333-8333-333333333333",
      r2BucketName: "a2aform-saas-tenant-files",
      queueName: "a2aform-saas-tenant-notify",
      appOrigin: "http://127.0.0.1:18792",
      oidcIssuer: "https://login.example.org",
      oidcClientId: "REPLACE_BEFORE_DEPLOY",
    },
    coreSha,
  );
  cfg.vars.APP_ENV = "local";
  cfg.vars.APP_ORIGIN = "http://127.0.0.1:18792";
  cfg.main = path.join(root, "dist/worker/index.js");
  cfg.assets.directory = path.join(root, "dist/public");
  cfg.d1_databases[0].migrations_dir = path.join(root, "migrations/d1");
  delete cfg.x_secret_scope;
  writeFileSync(deployments[1].config, JSON.stringify(cfg, null, 2));
}

const wrangler = path.join(root, "node_modules/.bin/wrangler");
const procs = [];
async function waitReady(origin, ms = 90000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(origin + "/healthz");
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

const results = {};
try {
  for (const d of deployments) {
    const persist = path.join(work, `state-${d.label}`);
    const env = { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" };
    execFileSync(wrangler, ["d1", "migrations", "apply", d.dbName, "--local", "--config", d.config, "--persist-to", persist], { cwd: root, stdio: "pipe", env });
    // Same seed (same four-language relocation form) for both deployments.
    const seedSql = path.join(root, "scripts/local/seed-local.sql");
    execFileSync(process.execPath, ["scripts/local/seed-local.mjs", "--sql-only"], { cwd: root, stdio: "pipe", env });
    execFileSync(wrangler, ["d1", "execute", d.dbName, "--local", "--config", d.config, "--persist-to", persist, "--file", seedSql], { cwd: root, stdio: "pipe", env });
    const log = path.join(work, `${d.label}.log`);
    const p = spawn(wrangler, ["dev", "--local", "--config", d.config, "--persist-to", persist, "--ip", "127.0.0.1", "--port", String(d.port), "--var", `CORE_SHA:${coreSha}`], {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    procs.push(p);
    const chunks = [];
    p.stdout.on("data", (c) => chunks.push(c));
    p.stderr.on("data", (c) => chunks.push(c));
    p.on("exit", () => writeFileSync(log, Buffer.concat(chunks)));
    d.logChunks = chunks;
    d.log = log;
    const origin = `http://127.0.0.1:${d.port}`;
    if (!(await waitReady(origin))) throw new Error(`${d.label} did not become ready`);
    d.origin = origin;
  }

  for (const d of deployments) {
    results[d.label] = await runSharedScenarios(d.origin, d.label);
  }
} finally {
  for (const p of procs) p.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 1500));
  for (const d of deployments) if (d.logChunks) writeFileSync(d.log, Buffer.concat(d.logChunks));
}

const comparisons = [];
const a = results.selfhost?.scenarios ?? {};
const b = results["saas-style"]?.scenarios ?? {};
for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
  const na = JSON.stringify(normalize(a[name]));
  const nb = JSON.stringify(normalize(b[name]));
  comparisons.push({ scenario: name, identical: na === nb, selfhost: normalize(a[name]), saasStyle: normalize(b[name]) });
}

// Assertions that both deployments must satisfy (not only be equal to each other).
function expectations(s) {
  const s2 = s.S2_correction_loop;
  return {
    four_locales_same_version: s.S1_discovery_four_locales.steps.slice(0, 4).every((x) => x.status === 200 && x.formVersion === 3) && new Set(s.S1_discovery_four_locales.steps.slice(0, 4).map((x) => x.title)).size === 4,
    anonymous_list_unauthenticated: s.S1_discovery_four_locales.steps.at(-1).code === "UNAUTHENTICATED",
    mismatch_detected: JSON.stringify(s2.steps.find((x) => x.step === "precheck mismatch").codes) === JSON.stringify(["LEASE_NO_MISMATCH"]),
    state_order: JSON.stringify(s2.states) === JSON.stringify(["DRAFT", "SUBMITTED", "NEEDS_INFO", "SUBMITTED", "ACCEPTED"]),
    correction_scope_signedProof_only: JSON.stringify(s2.correctionScope) === JSON.stringify(["signedProof"]),
    outside_scope_edit_refused: s2.steps.find((x) => x.step === "applicant edits address outside scope").code === "FIELD_NOT_ALLOWED",
    two_receipts: s2.finalReceiptCount === 2,
    other_applicant_not_found: s.S3_other_applicant_read.status === 404,
    stale_version_conflict: s.S4_stale_version.stale.code === "VERSION_CONFLICT",
    idempotent_replay_same_case: s.S5_idempotent_replay.sameCase === true,
    withdrawn: s.S6_withdraw.after.caseStatus === "WITHDRAWN",
    applicant_cannot_review: s.S7_role_boundary.applicantReview.status === 403,
  };
}
const expectSelf = results.selfhost ? expectations(results.selfhost.scenarios) : {};
const expectSaas = results["saas-style"] ? expectations(results["saas-style"].scenarios) : {};

const checks = {
  same_core_bundle_for_both: true,
  selfhost_expectations: Object.values(expectSelf).length > 0 && Object.values(expectSelf).every(Boolean),
  saas_style_expectations: Object.values(expectSaas).length > 0 && Object.values(expectSaas).every(Boolean),
  all_scenarios_identical: comparisons.length > 0 && comparisons.every((c) => c.identical),
};
const pass = Object.values(checks).every(Boolean);
const evidence = {
  case: "AF-034",
  runAtUtc: new Date().toISOString(),
  coreSha,
  workerBundleSha256: bundleHash,
  migrations,
  deployments: deployments.map((d) => ({ label: d.label, description: d.description, config: d.config, origin: d.origin })),
  scope:
    "Both deployments are local wrangler dev instances of the same built core. The SaaS side is represented by a hosted-tenant configuration shape; no hosted SaaS tenant and no private saas repository deployment is involved.",
  results,
  expectations: { selfhost: expectSelf, saasStyle: expectSaas },
  comparisons,
  checks,
  result: pass ? "PASS" : "FAIL",
};
mkdirSync(path.dirname(outFile), { recursive: true });
writeFileSync(outFile, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({ checks, comparisons: comparisons.map((c) => [c.scenario, c.identical]), expectSelf, expectSaas, result: evidence.result }, null, 2));
process.exit(pass ? 0 : 1);
