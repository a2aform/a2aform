#!/usr/bin/env node
/**
 * AF-048 configuration review: staging and production separation.
 *
 * 1. Renders staging and production configs from deploy/wrangler.example.jsonc with
 *    fictional resource identifiers.
 * 2. Compares bindings, D1 ids, R2 buckets, queues, callback domains, OIDC clients and
 *    secret scopes; also runs negative comparisons (shared D1 id, shared bucket, shared
 *    queue, shared origin, shared secret scope) that must be detected.
 * 3. Runs the release guard (scripts/release/check-release.mjs) on valid releases and on
 *    unpinned SHA, mismatched version and production workers.dev route cases.
 *
 *   node scripts/acceptance/af048-environment-separation.mjs --out <evidence.json> [--work <dir>]
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderConfig, stripJsonc } from "../release/render-config.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const outFile = opt("--out", "/tmp/af048-environment-separation.json");
const work = opt("--work", path.join(path.dirname(outFile), "af048-configs"));
mkdirSync(work, { recursive: true });

const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const previous = execFileSync("git", ["rev-parse", "HEAD~1"], { cwd: root, encoding: "utf8" }).trim();

// Fictional resource identifiers (not real Cloudflare resources).
const fictional = {
  staging: {
    workerName: "a2aform-staging",
    d1DatabaseName: "a2aform-staging-db",
    d1DatabaseId: "11111111-1111-4111-8111-111111111111",
    r2BucketName: "a2aform-staging-files",
    queueName: "a2aform-staging-notify",
    appOrigin: "https://staging.forms.example.org",
    oidcIssuer: "https://login-staging.example.org",
    oidcClientId: "fictional-staging-client",
    workersDev: true,
  },
  production: {
    workerName: "a2aform-production",
    d1DatabaseName: "a2aform-production-db",
    d1DatabaseId: "22222222-2222-4222-8222-222222222222",
    r2BucketName: "a2aform-production-files",
    queueName: "a2aform-production-notify",
    appOrigin: "https://forms.example.org",
    oidcIssuer: "https://login.example.org",
    oidcClientId: "fictional-production-client",
    workersDev: false,
    routes: [{ pattern: "forms.example.org", custom_domain: true }],
  },
};

function summarize(cfg) {
  return {
    workerName: cfg.name,
    appEnv: cfg.vars.APP_ENV,
    coreSha: cfg.vars.CORE_SHA,
    bindings: {
      d1: cfg.d1_databases.map((d) => d.binding),
      r2: cfg.r2_buckets.map((b) => b.binding),
      queues: cfg.queues.producers.map((q) => q.binding),
      assets: cfg.assets?.binding,
    },
    d1: cfg.d1_databases.map((d) => ({ name: d.database_name, id: d.database_id })),
    r2: cfg.r2_buckets.map((b) => b.bucket_name),
    queues: [...cfg.queues.producers.map((q) => q.queue), ...cfg.queues.consumers.flatMap((c) => [c.queue, c.dead_letter_queue])],
    appOrigin: cfg.vars.APP_ORIGIN,
    callbackUrl: `${cfg.vars.APP_ORIGIN}/auth/callback`,
    routes: cfg.routes ?? [],
    workersDev: cfg.workers_dev,
    oidcIssuer: cfg.vars.OIDC_ISSUER,
    oidcClientId: cfg.vars.OIDC_CLIENT_ID,
    secretScope: cfg.x_secret_scope,
  };
}

export function compareEnvironments(staging, production) {
  const s = summarize(staging);
  const p = summarize(production);
  const shared = [];
  const overlap = (label, a, b) => {
    const set = new Set(a);
    for (const x of b) if (set.has(x)) shared.push({ resource: label, value: x });
  };
  if (s.workerName === p.workerName) shared.push({ resource: "workerName", value: s.workerName });
  overlap("d1DatabaseId", s.d1.map((d) => d.id), p.d1.map((d) => d.id));
  overlap("d1DatabaseName", s.d1.map((d) => d.name), p.d1.map((d) => d.name));
  overlap("r2Bucket", s.r2, p.r2);
  overlap("queue", s.queues, p.queues);
  if (s.appOrigin === p.appOrigin) shared.push({ resource: "appOrigin", value: s.appOrigin });
  if (s.callbackUrl === p.callbackUrl) shared.push({ resource: "callbackUrl", value: s.callbackUrl });
  if (s.oidcClientId === p.oidcClientId) shared.push({ resource: "oidcClientId", value: s.oidcClientId });
  if (s.secretScope?.mountedFrom === p.secretScope?.mountedFrom) shared.push({ resource: "secretScope", value: s.secretScope?.mountedFrom });
  const bindingsEqual = JSON.stringify(s.bindings) === JSON.stringify(p.bindings);
  return { staging: s, production: p, bindingsEqual, sharedBusinessResources: shared, separated: shared.length === 0 && bindingsEqual };
}

const stagingCfg = renderConfig("staging", fictional.staging, head);
const productionCfg = renderConfig("production", fictional.production, head);
const files = {
  stagingResources: path.join(work, "staging.resources.fictional.json"),
  productionResources: path.join(work, "production.resources.fictional.json"),
  stagingConfig: path.join(work, "wrangler.staging.fictional.json"),
  productionConfig: path.join(work, "wrangler.production.fictional.json"),
  stagingRecord: path.join(work, "release.staging.json"),
  productionRecord: path.join(work, "release.production.json"),
};
writeFileSync(files.stagingResources, JSON.stringify(fictional.staging, null, 2));
writeFileSync(files.productionResources, JSON.stringify(fictional.production, null, 2));
writeFileSync(files.stagingConfig, JSON.stringify(stagingCfg, null, 2));
writeFileSync(files.productionConfig, JSON.stringify(productionCfg, null, 2));
writeFileSync(files.stagingRecord, JSON.stringify({ environment: "staging", coreSha: head }, null, 2));
writeFileSync(files.productionRecord, JSON.stringify({ environment: "production", coreSha: head }, null, 2));

const comparison = compareEnvironments(stagingCfg, productionCfg);

// Negative comparisons: each shared resource must be detected.
const negativeComparisons = [];
for (const [label, mutate] of [
  ["shared D1 id", (p) => (p.d1_databases[0].database_id = stagingCfg.d1_databases[0].database_id)],
  ["shared R2 bucket", (p) => (p.r2_buckets[0].bucket_name = stagingCfg.r2_buckets[0].bucket_name)],
  ["shared queue", (p) => (p.queues.producers[0].queue = stagingCfg.queues.producers[0].queue)],
  ["shared callback origin", (p) => (p.vars.APP_ORIGIN = stagingCfg.vars.APP_ORIGIN)],
  ["shared OIDC client", (p) => (p.vars.OIDC_CLIENT_ID = stagingCfg.vars.OIDC_CLIENT_ID)],
  ["shared secret scope", (p) => (p.x_secret_scope = { ...stagingCfg.x_secret_scope })],
]) {
  const p = structuredClone(productionCfg);
  mutate(p);
  const c = compareEnvironments(stagingCfg, p);
  negativeComparisons.push({ case: label, detected: !c.separated, sharedBusinessResources: c.sharedBusinessResources });
}

function guard(name, { environment, record, config, artifactSha, requireHead }) {
  const rec = path.join(work, `guard-${name}.record.json`);
  const cfg = path.join(work, `guard-${name}.config.json`);
  writeFileSync(rec, JSON.stringify(record, null, 2));
  writeFileSync(cfg, JSON.stringify(config, null, 2));
  const a = ["scripts/release/check-release.mjs", "--env", environment, "--record", rec, "--config", cfg];
  if (artifactSha !== undefined) a.push("--artifact-sha", artifactSha);
  if (requireHead) a.push("--require-head");
  const r = spawnSync(process.execPath, a, { cwd: root, encoding: "utf8" });
  let parsed;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    parsed = { stdout: r.stdout, stderr: r.stderr };
  }
  return { case: name, environment, exitCode: r.status, allowed: r.status === 0, refusals: parsed?.refusals ?? parsed };
}

const clone = (x) => structuredClone(x);
const guardRuns = [];
guardRuns.push(guard("staging-valid", { environment: "staging", record: { environment: "staging", coreSha: head }, config: stagingCfg, artifactSha: head, requireHead: true }));
guardRuns.push(guard("production-valid", { environment: "production", record: { environment: "production", coreSha: head }, config: productionCfg, artifactSha: head, requireHead: true }));

for (const [name, sha] of [
  ["unpinned-null", null],
  ["unpinned-unset", "UNSET"],
  ["unpinned-branch-name", "main"],
  ["unpinned-short-sha", head.slice(0, 7)],
  ["unpinned-unknown-commit", "0123456789abcdef0123456789abcdef01234567"],
]) {
  const cfg = clone(productionCfg);
  cfg.vars.CORE_SHA = sha ?? "UNSET";
  guardRuns.push(guard(name, { environment: "production", record: { environment: "production", coreSha: sha }, config: cfg }));
}
{
  const cfg = clone(productionCfg);
  cfg.vars.CORE_SHA = previous;
  guardRuns.push(guard("mismatch-config-vs-record", { environment: "production", record: { environment: "production", coreSha: head }, config: cfg }));
}
guardRuns.push(guard("mismatch-artifact-vs-record", { environment: "production", record: { environment: "production", coreSha: head }, config: productionCfg, artifactSha: previous }));
guardRuns.push(guard("mismatch-head-vs-record", { environment: "staging", record: { environment: "staging", coreSha: previous }, config: { ...clone(stagingCfg), vars: { ...stagingCfg.vars, CORE_SHA: previous } }, requireHead: true }));
{
  const cfg = clone(productionCfg);
  cfg.workers_dev = true;
  guardRuns.push(guard("production-workers-dev-enabled", { environment: "production", record: { environment: "production", coreSha: head }, config: cfg }));
}
{
  const cfg = clone(productionCfg);
  cfg.routes = [{ pattern: "a2aform-production.example.workers.dev/*" }];
  guardRuns.push(guard("production-workers-dev-route", { environment: "production", record: { environment: "production", coreSha: head }, config: cfg }));
}
{
  const cfg = clone(productionCfg);
  delete cfg.workers_dev;
  guardRuns.push(guard("production-workers-dev-unset", { environment: "production", record: { environment: "production", coreSha: head }, config: cfg }));
}
{
  const cfg = clone(productionCfg);
  cfg.vars.APP_ENV = "staging";
  guardRuns.push(guard("production-config-env-staging", { environment: "production", record: { environment: "production", coreSha: head }, config: cfg }));
}
guardRuns.push(guard("template-placeholders", { environment: "staging", record: { environment: "staging", coreSha: head }, config: JSON.parse(stripJsonc(readFileSync(path.join(root, "deploy/wrangler.example.jsonc"), "utf8"))) }));

const byName = Object.fromEntries(guardRuns.map((g) => [g.case, g]));
const codes = (n) => (byName[n].refusals ?? []).map((r) => r.code);
const checks = {
  rendered_from_example_template: true,
  bindings_equal_between_environments: comparison.bindingsEqual,
  no_shared_business_resources: comparison.separated,
  negative_comparisons_all_detected: negativeComparisons.every((n) => n.detected),
  valid_staging_allowed: byName["staging-valid"].allowed,
  valid_production_allowed: byName["production-valid"].allowed,
  unpinned_sha_refused: ["unpinned-null", "unpinned-unset", "unpinned-branch-name", "unpinned-short-sha"].every((n) => !byName[n].allowed && codes(n).includes("CORE_SHA_NOT_PINNED")),
  unknown_commit_refused: !byName["unpinned-unknown-commit"].allowed && codes("unpinned-unknown-commit").includes("CORE_SHA_UNKNOWN_COMMIT"),
  version_mismatch_refused: ["mismatch-config-vs-record", "mismatch-artifact-vs-record", "mismatch-head-vs-record"].every((n) => !byName[n].allowed && codes(n).includes("VERSION_MISMATCH")),
  production_workers_dev_refused: ["production-workers-dev-enabled", "production-workers-dev-route", "production-workers-dev-unset"].every((n) => !byName[n].allowed && codes(n).includes("PRODUCTION_WORKERS_DEV_ROUTE")),
  environment_mismatch_refused: !byName["production-config-env-staging"].allowed,
  template_placeholders_refused: !byName["template-placeholders"].allowed,
};
const pass = Object.values(checks).every((v) => v === true);
const evidence = {
  case: "AF-048",
  runAtUtc: new Date().toISOString(),
  coreSha: head,
  scope: "Configuration review from templates with fictional resource ids, plus release guard execution. Real staging/production resources are not inspected.",
  fictionalResources: fictional,
  files,
  comparison,
  negativeComparisons,
  guardRuns,
  checks,
  result: pass ? "PASS" : "FAIL",
};
mkdirSync(path.dirname(outFile), { recursive: true });
writeFileSync(outFile, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({ checks, result: evidence.result, guard: guardRuns.map((g) => [g.case, g.exitCode, (g.refusals ?? []).map((r) => r.code)]) }, null, 2));
process.exit(pass ? 0 : 1);
