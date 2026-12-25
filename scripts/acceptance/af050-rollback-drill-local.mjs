#!/usr/bin/env node
/**
 * AF-050 local rollback drill rehearsal (staging execution is separate).
 *
 *   node scripts/acceptance/af050-rollback-drill-local.mjs --previous <sha> --out <evidence.json> [--work <dir>]
 *
 * 1. Builds the previous release (--previous) in a temporary git worktree and the current
 *    checked-out core, and records both bundle hashes.
 * 2. Starts the previous release locally with isolated persistence, seeds the same local
 *    fixture, and creates two submitted synthetic cases:
 *      case 1: submitted, correction requested for signedProof only, resubmitted (two receipts)
 *      case 2: submitted once (one receipt)
 *    Records caseIds, receiptIds, statuses and attachment bytes (sha256) as the baseline.
 * 3. Saves a restore point: stopped-state copy of the D1 and R2 local persistence plus the
 *    previous Worker bundle.
 * 4. Upgrades: starts the current core on the same persistence, writes one more synthetic
 *    draft after the upgrade (a post-restore-point write), and reads the baseline cases.
 * 5. Rolls the Worker back to the previous bundle and reads the baseline cases again.
 * 6. Restores the restore point into an isolated persistence directory, starts the previous
 *    bundle on it, and re-reads the same caseIds, receipts and attachment bytes.
 * 7. Records recovery time per step and the data diff against the baseline, and checks that
 *    migrations are additive (backward compatible) between the two releases.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { login, client, syntheticPdf } from "./shared-p0-scenarios.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const previousSha = execFileSync("git", ["rev-parse", opt("--previous", "origin/main")], { cwd: root, encoding: "utf8" }).trim();
const outFile = path.resolve(opt("--out", "/tmp/af050-rollback-drill.json"));
const work = path.resolve(opt("--work", "/tmp/af050-work"));
const port = Number(opt("--port", "18795"));
const origin = `http://127.0.0.1:${port}`;
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const env = { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false", COREPACK_HOME: process.env.COREPACK_HOME ?? "" };
const timeline = [];
const mark = (step, extra = {}) => timeline.push({ step, atUtc: new Date().toISOString(), tMs: Date.now(), ...extra });

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

const currentSha = git(root, "rev-parse", "HEAD");
const prevTree = path.join(work, "previous-release");
execFileSync("git", ["worktree", "add", "--detach", prevTree, previousSha], { cwd: root, stdio: "pipe" });

function build(dir) {
  execFileSync("pnpm", ["install", "--frozen-lockfile"], { cwd: dir, stdio: "pipe", env });
  execFileSync("pnpm", ["build"], { cwd: dir, stdio: "pipe", env });
  return sha256(readFileSync(path.join(dir, "dist/worker/index.js")));
}
mark("build previous release");
const prevBundle = build(prevTree);
mark("build current core");
const curBundle = build(root);

function migrationsOf(dir) {
  const d = path.join(dir, "migrations/d1");
  return readdirSync(d).filter((f) => f.endsWith(".sql")).sort().map((f) => ({ file: f, sha256: sha256(readFileSync(path.join(d, f))), sql: readFileSync(path.join(d, f), "utf8") }));
}
const prevMig = migrationsOf(prevTree);
const curMig = migrationsOf(root);
const destructive = /\b(DROP\s+TABLE|DROP\s+COLUMN|RENAME\s+TO|RENAME\s+COLUMN)\b/i;
const migrationCheck = {
  previous: prevMig.map(({ file, sha256 }) => ({ file, sha256 })),
  current: curMig.map(({ file, sha256 }) => ({ file, sha256 })),
  previousMigrationsUnchangedInCurrent: prevMig.every((m) => curMig.some((c) => c.file === m.file && c.sha256 === m.sha256)),
  addedInCurrent: curMig.filter((c) => !prevMig.some((m) => m.file === c.file)).map((c) => c.file),
  destructiveStatementsInAdded: curMig.filter((c) => !prevMig.some((m) => m.file === c.file) && destructive.test(c.sql)).map((c) => c.file),
};

const wrangler = path.join(root, "node_modules/.bin/wrangler");
let proc = null;
async function waitReady(ms = 90000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(origin + "/healthz");
      if (r.status < 500) return true;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("worker did not become ready");
}
async function start(releaseDir, persist, label, coreSha) {
  const config = path.join(releaseDir, "deploy/wrangler.example.jsonc");
  proc = spawn(wrangler, ["dev", "--local", "--config", config, "--persist-to", persist, "--ip", "127.0.0.1", "--port", String(port), "--var", `CORE_SHA:${coreSha}`], {
    cwd: releaseDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  await waitReady();
  mark(`start ${label}`, { releaseDir: path.basename(releaseDir), persist: path.basename(persist) });
}
async function stop(label) {
  if (!proc) return;
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    proc.kill("SIGTERM");
  }
  await new Promise((r) => setTimeout(r, 2500));
  proc = null;
  mark(`stop ${label}`);
}

function migrateAndSeed(releaseDir, persist) {
  const config = path.join(releaseDir, "deploy/wrangler.example.jsonc");
  execFileSync(wrangler, ["d1", "migrations", "apply", "a2aform-self-db", "--local", "--config", config, "--persist-to", persist], { cwd: releaseDir, stdio: "pipe", env });
  execFileSync(process.execPath, ["scripts/local/seed-local.mjs", "--sql-only"], { cwd: releaseDir, stdio: "pipe", env });
  execFileSync(wrangler, ["d1", "execute", "a2aform-self-db", "--local", "--config", config, "--persist-to", persist, "--file", path.join(releaseDir, "scripts/local/seed-local.sql")], { cwd: releaseDir, stdio: "pipe", env });
}

const FIELDS = { renterName: "林夏", address: "上海市静安区示例路 18 号 302 室", leaseStart: "2026-06-01", leaseEnd: "2027-05-31", leaseNo: "ZL-2846" };
function confirmationId(body) {
  if (body?.confirmationId) return body.confirmationId;
  const m = /\/confirm\/([^/?#]+)/.exec(body?.confirmationUrl ?? body?.url ?? "");
  if (!m) throw new Error("no confirmation id");
  return m[1];
}
async function sessions() {
  return { a: client(origin, await login(origin, "applicantA")), rev: client(origin, await login(origin, "reviewerA1")) };
}
async function submit(a, id, v) {
  const pc = await a("POST", `/api/v1/cases/${id}/prechecks`, { body: { version: v } });
  if (pc.status !== 200 || pc.body?.passed === false) throw new Error("precheck failed " + pc.text.slice(0, 300));
  const cf = await a("POST", `/api/v1/cases/${id}/confirmations`, { body: { version: v, precheckId: pc.body.precheckId } });
  if (cf.status !== 201) throw new Error("confirmation failed " + cf.text.slice(0, 300));
  const ap = await a("POST", `/api/v1/confirmations/${confirmationId(cf.body)}/approve`, { body: { version: cf.body.version ?? v, approved: true } });
  if (ap.status !== 200) throw new Error("approve failed " + ap.text.slice(0, 300));
}
async function createSubmitted(a, { correctionLoop }) {
  const fv = (await a("GET", "/api/v1/forms/relocation/manifest")).body.formVersion;
  const c = await a("POST", "/api/v1/forms/relocation/cases", { body: { formVersion: fv } });
  const id = c.body.caseId;
  let v = c.body.version;
  v = (await a("PATCH", `/api/v1/cases/${id}`, { body: { version: v, fields: FIELDS } })).body.version;
  v = (await a("POST", `/api/v1/cases/${id}/attachments`, { multipart: { version: v, key: "leasePages", file: { name: "lease-ZL-2846.pdf", buffer: syntheticPdf("Lease Contract No: ZL-2846 Renter: Lin Xia") } } })).body.version;
  v = (await a("POST", `/api/v1/cases/${id}/attachments`, { multipart: { version: v, key: "signedProof", file: { name: "proof-ZL-2846.pdf", buffer: syntheticPdf("Signed proof Contract No: ZL-2846 signed by both parties") } } })).body.version;
  await submit(a, id, v);
  if (correctionLoop) {
    let d = await a("GET", `/api/v1/cases/${id}`);
    const corr = await (await sessions()).rev("POST", `/api/v1/cases/${id}/corrections`, { body: { version: d.body.version, keys: ["signedProof"], reason: "Signed page blurred. Replace only the signed proof." } });
    if (corr.status !== 201) throw new Error("correction failed " + corr.text.slice(0, 300));
    d = await a("GET", `/api/v1/cases/${id}`);
    v = (await a("POST", `/api/v1/cases/${id}/attachments`, { multipart: { version: d.body.version, key: "signedProof", file: { name: "proof-ZL-2846-clear.pdf", buffer: syntheticPdf("Signed proof Contract No: ZL-2846 signed by both parties (clear)") } } })).body.version;
    await submit(a, id, v);
  }
  return id;
}

async function snapshotAll(ids) {
  const applicant = await login(origin, "applicantA");
  const a = client(origin, applicant);
  const reviewer = await login(origin, "reviewerA1");
  const out = [];
  for (const id of ids) {
    const d = await a("GET", "/api/v1/cases/" + id);
    const receipts = [];
    for (const r of d.body?.receipts ?? []) {
      const view = await fetch(origin + "/api/v1/staff/cases/" + id + "/submissions/" + r.receiptId, { headers: { cookie: reviewer.cookie } });
      const vj = await view.json().catch(() => null);
      const files = {};
      for (const att of vj?.snapshot?.attachments ?? []) {
        const res = await fetch(origin + "/api/v1/cases/" + id + "/submissions/" + r.receiptId + "/files/" + att.key, { headers: { cookie: reviewer.cookie } });
        const buf = Buffer.from(await res.arrayBuffer());
        files[att.key] = { attachmentId: att.attachmentId, fileName: att.fileName, status: res.status, bytes: buf.length, sha256: res.status === 200 ? sha256(buf) : null };
      }
      receipts.push({ receiptId: r.receiptId, version: r.version, staffViewStatus: view.status, files });
    }
    out.push({ caseId: id, status: d.body?.status ?? null, version: d.body?.version ?? null, fields: d.body?.fields ?? null, receipts });
  }
  return out;
}

function diff(base, other) {
  const diffs = [];
  for (const b of base) {
    const o = other.find((x) => x.caseId === b.caseId);
    if (!o) {
      diffs.push({ caseId: b.caseId, diff: "case missing" });
      continue;
    }
    for (const k of ["status", "version"]) if (b[k] !== o[k]) diffs.push({ caseId: b.caseId, field: k, baseline: b[k], observed: o[k] });
    if (JSON.stringify(b.receipts) !== JSON.stringify(o.receipts)) diffs.push({ caseId: b.caseId, field: "receipts/files", baseline: b.receipts, observed: o.receipts });
    if (JSON.stringify(b.fields) !== JSON.stringify(o.fields)) diffs.push({ caseId: b.caseId, field: "fields" });
  }
  return diffs;
}

const live = path.join(work, "state-live");
const restorePoint = path.join(work, "restore-point");
const isolated = path.join(work, "state-isolated-restore");
const phases = {};
let ids;
try {
  migrateAndSeed(prevTree, live);
  await start(prevTree, live, "previous release (baseline)", previousSha);
  {
    const { a } = await sessions();
    ids = [await createSubmitted(a, { correctionLoop: true }), await createSubmitted(a, { correctionLoop: false })];
    phases.baseline = { release: previousSha, bundleSha256: prevBundle, cases: await snapshotAll(ids) };
    mark("baseline recorded", { caseIds: ids });
  }
  await stop("previous release");

  cpSync(live, restorePoint, { recursive: true });
  mark("restore point saved", { contents: "D1 + R2 local persistence of the stopped previous release" });

  await start(root, live, "current core (upgrade)", currentSha);
  {
    const { a } = await sessions();
    phases.afterUpgrade = { release: currentSha, bundleSha256: curBundle, cases: await snapshotAll(ids) };
    phases.afterUpgrade.diffVsBaseline = diff(phases.baseline.cases, phases.afterUpgrade.cases);
    const fv = (await a("GET", "/api/v1/forms/relocation/manifest")).body.formVersion;
    const extra = await a("POST", "/api/v1/forms/relocation/cases", { body: { formVersion: fv } });
    phases.afterUpgrade.postRestorePointWrite = { caseId: extra.body?.caseId ?? null, status: extra.status };
    mark("upgrade verified");
  }
  await stop("current core");

  const rollbackStart = Date.now();
  await start(prevTree, live, "previous release (worker rollback)", previousSha);
  {
    phases.afterWorkerRollback = { release: previousSha, bundleSha256: prevBundle, cases: await snapshotAll(ids) };
    phases.afterWorkerRollback.diffVsBaseline = diff(phases.baseline.cases, phases.afterWorkerRollback.cases);
    const extraId = phases.afterUpgrade.postRestorePointWrite.caseId;
    if (extraId) {
      const { a } = await sessions();
      const r = await a("GET", `/api/v1/cases/${extraId}`);
      phases.afterWorkerRollback.postRestorePointWriteStillPresent = { caseId: extraId, status: r.status, caseStatus: r.body?.status ?? null };
    }
    phases.afterWorkerRollback.workerRollbackMs = Date.now() - rollbackStart;
    mark("worker rollback verified");
  }
  await stop("previous release after rollback");

  const restoreStart = Date.now();
  cpSync(restorePoint, isolated, { recursive: true });
  const copyDone = Date.now();
  await start(prevTree, isolated, "previous release on isolated restored state", previousSha);
  {
    phases.isolatedRestore = { release: previousSha, cases: await snapshotAll(ids) };
    phases.isolatedRestore.diffVsBaseline = diff(phases.baseline.cases, phases.isolatedRestore.cases);
    const extraId = phases.afterUpgrade.postRestorePointWrite.caseId;
    if (extraId) {
      const { a } = await sessions();
      const r = await a("GET", `/api/v1/cases/${extraId}`);
      phases.isolatedRestore.postRestorePointWrite = { caseId: extraId, status: r.status, note: "written after the restore point; expected absent in the restored copy" };
    }
    phases.isolatedRestore.restoreCopyMs = copyDone - restoreStart;
    phases.isolatedRestore.recoveryMsUntilVerified = Date.now() - restoreStart;
    mark("isolated restore verified");
  }
  await stop("isolated restore");
} finally {
  await stop("cleanup");
  try {
    execFileSync("git", ["worktree", "remove", "--force", prevTree], { cwd: root, stdio: "pipe" });
  } catch {
    /* leave for inspection */
  }
}

const base = phases.baseline?.cases ?? [];
const checks = {
  two_submitted_cases: base.length === 2 && base.every((c) => c.receipts.length >= 1),
  case_with_two_historical_receipts: base.some((c) => c.receipts.length === 2),
  receipt_files_readable_at_baseline: base.every((c) => c.receipts.every((r) => Object.keys(r.files).length === 2 && Object.values(r.files).every((x) => x.status === 200 && x.sha256))),
  upgrade_kept_cases_receipts_files: phases.afterUpgrade?.diffVsBaseline?.length === 0,
  worker_rollback_kept_cases_receipts_files: phases.afterWorkerRollback?.diffVsBaseline?.length === 0,
  isolated_restore_same_case_ids_receipts_objects: phases.isolatedRestore?.diffVsBaseline?.length === 0,
  migrations_backward_compatible_additive: migrationCheck.previousMigrationsUnchangedInCurrent && migrationCheck.destructiveStatementsInAdded.length === 0,
};
const pass = Object.values(checks).every(Boolean);
const evidence = {
  case: "AF-050",
  runAtUtc: new Date().toISOString(),
  scope: "Local rehearsal with wrangler dev --local and isolated persistence directories. Not a staging drill: Cloudflare Worker versions, D1 Time Travel and R2 object versions are not exercised.",
  previousRelease: previousSha,
  currentCore: currentSha,
  bundles: { previous: prevBundle, current: curBundle },
  migrationCheck,
  phases,
  timings: {
    workerRollbackMs: phases.afterWorkerRollback?.workerRollbackMs ?? null,
    isolatedRestoreCopyMs: phases.isolatedRestore?.restoreCopyMs ?? null,
    isolatedRestoreRecoveryMsUntilVerified: phases.isolatedRestore?.recoveryMsUntilVerified ?? null,
  },
  timeline,
  checks,
  result: pass ? "PASS" : "FAIL",
};
mkdirSync(path.dirname(outFile), { recursive: true });
writeFileSync(outFile, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({ checks, timings: evidence.timings, result: evidence.result, migrationCheck: { ...migrationCheck } }, null, 2));
process.exit(pass ? 0 : 1);
