#!/usr/bin/env node
/**
 * AF-032 fully offline deployment drill (P1, later release).
 *
 * Runs the local runtime (wrangler dev --local, D1 + R2 local persistence) and a real
 * Chromium browser. The caller should run this inside a network namespace that has only
 * loopback (optionally with an extra intranet address), e.g.
 *
 *   unshare -rn bash -c 'ip link set lo up; ip addr add 10.77.0.1/24 dev lo; \
 *     node scripts/acceptance/af032-offline-drill-local.mjs --out-dir <dir>'
 *
 * Steps: build, migrate+seed isolated persistence, start worker, drive the browser UI
 * through the ZL-2846 relocation application (wrong proof ZL-1730 detected, replaced,
 * submitted, reviewer asks for correction of signedProof, applicant resubmits, reviewer
 * accepts), stop and restart the worker on the same persistence, re-read caseId, both
 * receipts and the submitted attachment bytes. Records every browser request, failed
 * requests, service worker / websocket attempts and socket samples of the namespace.
 *
 * Also probes the intranet-style address (non-loopback) and the login entry points to
 * document whether local accounts exist for an offline intranet deployment.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../../node_modules/.pnpm/@playwright+test@1.66.1/node_modules/@playwright/test/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const outDir = path.resolve(opt("--out-dir", "/tmp/af032-offline"));
const port = Number(opt("--port", "8795"));
const intranetIp = opt("--intranet-ip", "10.77.0.1");
const origin = "http://127.0.0.1:" + port;
const intranetOrigin = "http://" + intranetIp + ":" + port;
const work = path.join(outDir, "work");
const persist = path.join(work, "persist");
const shots = path.join(outDir, "af032-screens");
const env = { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" };
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
mkdirSync(shots, { recursive: true });

const evidence = {
  af: "AF-032",
  startedAtUtc: new Date().toISOString(),
  coreSha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
  runtime: "wrangler dev --local (workerd) with --persist-to local D1/R2 state",
  network: {},
  steps: [],
  checks: {},
  gaps: [],
};
const step = (name, data = {}) => { evidence.steps.push({ step: name, atUtc: new Date().toISOString(), ...data }); console.log("[af032]", name, JSON.stringify(data).slice(0, 300)); };

function sh(cmd) { try { return execFileSync("bash", ["-c", cmd], { encoding: "utf8" }); } catch (e) { return String(e.stdout ?? "") + String(e.stderr ?? ""); } }

evidence.network.namespaceInterfaces = sh("ip -brief addr").trim();
evidence.network.namespaceRoutes = sh("ip route").trim() || "(no routes)";
evidence.network.externalProbe = sh("curl -sS -m 3 -o /dev/null -w '%{http_code}' https://example.com 2>&1; true").trim();
evidence.network.externalIpProbe = sh("curl -sS -m 3 -o /dev/null -w '%{http_code}' http://1.1.1.1 2>&1; true").trim();

// socket sampler
const socketSamples = [];
let sampling = true;
async function sampler() {
  while (sampling) {
    const out = sh("ss -tunapH 2>/dev/null || ss -tunaH");
    for (const line of out.split("\n")) {
      const l = line.trim();
      if (!l) continue;
      socketSamples.push(l.replace(/\s+/g, " "));
    }
    await sleep(500);
  }
}
const samplerDone = sampler();

const config = path.join(root, "deploy/wrangler.example.jsonc");
const wrangler = path.join(root, "node_modules/.bin/wrangler");
step("build");
execFileSync("pnpm", ["build"], { cwd: root, stdio: "pipe", env: { ...env, COREPACK_HOME: process.env.COREPACK_HOME ?? "" } });
evidence.workerBundleSha256 = sha256(readFileSync(path.join(root, "dist/worker/index.js")));

step("migrate and seed isolated persistence");
execFileSync(wrangler, ["d1", "migrations", "apply", "a2aform-self-db", "--local", "--config", config, "--persist-to", persist], { cwd: root, stdio: "pipe", env });
execFileSync(process.execPath, ["scripts/local/seed-local.mjs", "--sql-only"], { cwd: root, stdio: "pipe", env });
execFileSync(wrangler, ["d1", "execute", "a2aform-self-db", "--local", "--config", config, "--persist-to", persist, "--file", path.join(root, "scripts/local/seed-local.sql")], { cwd: root, stdio: "pipe", env });
// Register the intranet-style address as a verified host of the same organization, as an
// operator would for an intranet deployment.
const hostSql = path.join(work, "intranet-host.sql");
writeFileSync(hostSql, "INSERT OR REPLACE INTO tenant_hosts (hostname, tenant_id, state, verified_at, verification_token, https_enabled) VALUES ('" + intranetIp + "', 't_qingyu', 'ACTIVE', 1766390400, 'local-verified', 1), ('forms.intranet.test', 't_qingyu', 'ACTIVE', 1766390400, 'local-verified', 1);\n");
execFileSync(wrangler, ["d1", "execute", "a2aform-self-db", "--local", "--config", config, "--persist-to", persist, "--file", hostSql], { cwd: root, stdio: "pipe", env });

let proc = null;
let logs = "";
async function start(label) {
  logs = "";
  proc = spawn(wrangler, ["dev", "--local", "--config", config, "--persist-to", persist, "--ip", "0.0.0.0", "--port", String(port), "--inspector-port", "0"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  proc.stdout.on("data", (d) => { logs += d; });
  proc.stderr.on("data", (d) => { logs += d; });
  const t0 = Date.now();
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(origin + "/readyz"); if (r.status === 200 || r.status === 503) { step("start " + label, { readyStatus: r.status, ready: await r.clone().json().catch(() => null), ms: Date.now() - t0 }); return; } } catch { /* not ready yet */ }
    await sleep(500);
  }
  throw new Error("worker did not start: " + logs.slice(-2000));
}
async function stop(label) {
  if (!proc) return;
  const p = proc; proc = null;
  try { process.kill(-p.pid, "SIGTERM"); } catch { /* not ready yet */ }
  await new Promise((r) => { p.on("exit", r); setTimeout(r, 8000); });
  try { process.kill(-p.pid, "SIGKILL"); } catch { /* not ready yet */ }
  await sleep(1000);
  writeFileSync(path.join(outDir, "af032-wrangler-" + label + ".log"), logs);
  step("stop " + label);
}

function pdf(label) {
  const text = "A2A Form synthetic test document: " + label;
  const stream = "BT /F1 12 Tf 72 720 Td (" + text.replace(/[()\\]/g, "") + ") Tj ET";
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let out = "%PDF-1.4\n"; const offsets = [];
  for (const o of objs) { offsets.push(out.length); out += (offsets.length) + " 0 obj\n" + o + "\nendobj\n"; }
  out += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n";
  for (const o of offsets) out += String(o).padStart(10, "0") + " 00000 n \n";
  out += "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n" + out.length + "\n%%EOF\n";
  return Buffer.from(out, "latin1");
}
const FILES = {
  leasePages: ["lease-ZL-2846.pdf", pdf("lease-ZL-2846.pdf Lease Contract No: ZL-2846")],
  wrongProof: ["proof-ZL-1730.pdf", pdf("proof-ZL-1730.pdf Signed proof Contract No: ZL-1730")],
  goodProof: ["proof-ZL-2846.pdf", pdf("proof-ZL-2846.pdf Signed proof Contract No: ZL-2846")],
  clearProof: ["proof-ZL-2846-clear.pdf", pdf("proof-ZL-2846-clear.pdf Signed proof Contract No: ZL-2846 clear")],
};

const browserRequests = [];
const failedRequests = [];
function watch(page, who) {
  page.on("request", (r) => browserRequests.push({ who, method: r.method(), url: r.url(), resourceType: r.resourceType() }));
  page.on("requestfailed", (r) => failedRequests.push({ who, url: r.url(), error: r.failure()?.errorText ?? null }));
  page.on("websocket", (ws) => browserRequests.push({ who, websocket: ws.url() }));
}

async function localLogin(ctx, principalId, tenantId, at = origin) {
  const r = await ctx.request.post(at + "/auth/local-login", { data: { principalId, tenantId } });
  return { status: r.status(), body: await r.json().catch(() => null) };
}

async function apiGet(ctx, p, host = origin) {
  const r = await ctx.request.get(host + p);
  const ct = r.headers()["content-type"] || "";
  return { status: r.status(), body: ct.includes("json") ? await r.json().catch(() => null) : null, bytes: await r.body() };
}

const fields = { renterName: "林夏", address: "青屿市松月路18号302室", leaseStart: "2026-06-01", leaseEnd: "2027-05-31", leaseNo: "ZL-2846" };

try {
  await start("initial");

  // ---- login entry points and intranet access probes (before the UI flow) ----
  const probe = {};
  probe.authLoginLoopback = await fetch(origin + "/auth/login?returnTo=/f/relocation", { redirect: "manual" }).then(async (r) => ({ status: r.status, body: (await r.text()).slice(0, 200) }));
  probe.localLoginLoopback = await fetch(origin + "/auth/local-login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ principalId: "u_linxia", tenantId: "t_qingyu" }) }).then(async (r) => ({ status: r.status }));
  probe.intranetFormPage = await fetch(intranetOrigin + "/f/relocation").then(async (r) => ({ status: r.status }));
  probe.intranetManifest = await fetch(intranetOrigin + "/api/v1/forms/relocation/manifest").then(async (r) => ({ status: r.status }));
  probe.intranetLocalLogin = await fetch(intranetOrigin + "/auth/local-login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ principalId: "u_linxia", tenantId: "t_qingyu" }) }).then(async (r) => ({ status: r.status, body: (await r.text()).slice(0, 200) }));
  probe.intranetAuthLogin = await fetch(intranetOrigin + "/auth/login?returnTo=/f/relocation", { redirect: "manual" }).then(async (r) => ({ status: r.status, location: r.headers.get("location"), body: (await r.text()).slice(0, 200) }));
  // Host header with a non-default port on an intranet name or IP (node:http can set Host).
  const hostProbe = (host, p, method = "GET") => new Promise((resolveProbe) => {
    const r = httpRequest({ host: intranetIp, port, method, path: p, headers: { host, ...(method === "POST" ? { "content-type": "application/json" } : {}) } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => { let code = null; try { code = JSON.parse(Buffer.concat(chunks).toString("utf8")).code ?? null; } catch { /* html */ } resolveProbe({ status: res.statusCode, code }); });
    });
    r.on("error", (e) => resolveProbe({ error: String(e) }));
    if (method === "POST") r.write(JSON.stringify({ principalId: "u_linxia", tenantId: "t_qingyu" }));
    r.end();
  });
  probe.hostHeaderWithPort = {};
  for (const h of ["forms.intranet.test", "forms.intranet.test:" + port, intranetIp, intranetIp + ":" + port, "127.0.0.1:" + port]) {
    probe.hostHeaderWithPort[h] = {
      formPage: await hostProbe(h, "/f/relocation"),
      manifest: await hostProbe(h, "/api/v1/forms/relocation/manifest"),
      authLogin: await hostProbe(h, "/auth/login?returnTo=/f/relocation"),
      localLogin: await hostProbe(h, "/auth/local-login", "POST"),
    };
  }
  evidence.loginAndIntranetProbes = probe;
  step("login and intranet probes", probe);

  const browser = await chromium.launch();
  const actx = await browser.newContext({ baseURL: origin, locale: "zh-CN" });
  const rctx = await browser.newContext({ baseURL: origin, locale: "zh-CN" });
  watch(actx, "applicant-setup");

  // Browser UI sign-in: what does the applicant see without a session?
  const p0 = await actx.newPage();
  watch(p0, "applicant");
  await p0.goto("/f/relocation");
  const signInBtn = p0.getByRole("button", { name: /登录|登入|Sign in|ログイン|Iniciar/i }).first();
  let uiSignIn = { buttonFound: (await signInBtn.count()) > 0 };
  if (uiSignIn.buttonFound) {
    await signInBtn.click();
    await p0.waitForLoadState("load").catch(() => {});
    await sleep(500);
    uiSignIn.afterClickUrl = p0.url();
    uiSignIn.afterClickText = (await p0.locator("body").innerText().catch(() => "")).slice(0, 300);
    await p0.screenshot({ path: path.join(shots, "00-ui-signin.png"), fullPage: true });
  }
  evidence.uiSignIn = uiSignIn;
  step("UI sign-in probe", uiSignIn);
  await p0.close();

  // Local test login (the only local login that exists; loopback + APP_ENV=local only, no password).
  const la = await localLogin(actx, "u_linxia", "t_qingyu");
  const lr = await localLogin(rctx, "r_hr1", "t_qingyu");
  step("local test login", { applicant: la.status, reviewer: lr.status });

  const page = await actx.newPage();
  watch(page, "applicant");
  await page.goto("/f/relocation");
  await page.screenshot({ path: path.join(shots, "01-entry.png"), fullPage: true });
  await page.getByTestId("start-case").click();
  await page.waitForURL(/caseId=|\/cases\//);
  const caseUrl = page.url();
  const caseId = new URL(caseUrl).searchParams.get("caseId") ?? caseUrl.split("/cases/")[1]?.split(/[/?#]/)[0] ?? "";
  step("open form and start case", { caseId, url: caseUrl });
  for (const [k, v] of Object.entries(fields)) await page.getByTestId("field-" + k).fill(v);
  await page.getByTestId("save-draft").click();
  await page.getByTestId("upload-leasePages").setInputFiles({ name: FILES.leasePages[0], mimeType: "application/pdf", buffer: FILES.leasePages[1] });
  await page.getByTestId("upload-signedProof").setInputFiles({ name: FILES.wrongProof[0], mimeType: "application/pdf", buffer: FILES.wrongProof[1] });
  await sleep(800);
  await page.getByTestId("precheck").click();
  const issues = page.getByTestId("precheck-issues");
  await issues.locator("[data-code=LEASE_NO_MISMATCH]").first().waitFor({ timeout: 10000 });
  const mismatchText = await issues.innerText();
  await page.screenshot({ path: path.join(shots, "02-mismatch.png"), fullPage: true });
  step("precheck detects ZL-1730 vs ZL-2846", { mismatchShown: /ZL-1730/.test(mismatchText) && /ZL-2846/.test(mismatchText) });
  await page.getByTestId("upload-signedProof").setInputFiles({ name: FILES.goodProof[0], mimeType: "application/pdf", buffer: FILES.goodProof[1] });
  await sleep(800);
  await page.getByTestId("precheck").click();
  await sleep(800);
  const blocking = await issues.locator("[data-severity=BLOCKING]").count();
  step("replace signedProof with ZL-2846 and precheck", { blockingIssues: blocking });
  await page.getByTestId("request-confirmation").click();
  await page.getByTestId("confirm-submit").click();
  await page.getByTestId("receipt-list").locator("li").first().waitFor({ timeout: 10000 });
  const receipts1 = await page.getByTestId("receipt-list").locator("li").evaluateAll((els) => els.map((e) => e.getAttribute("data-receipt-id")));
  const status1 = await page.getByTestId("case-status").getAttribute("data-status");
  await page.screenshot({ path: path.join(shots, "03-receipt1.png"), fullPage: true });
  step("manual submit round 1", { status: status1, receipts: receipts1 });

  const rpage = await rctx.newPage();
  watch(rpage, "reviewer");
  await rpage.goto("/staff");
  await rpage.getByTestId("staff-case-" + caseId).click();
  await rpage.getByTestId("staff-correction-key-signedProof").check();
  await rpage.getByTestId("staff-correction-reason").fill("签署末页模糊。请仅替换为清晰的签署证明，其他材料已保留。");
  const corrected = rpage.waitForResponse((r) => /\/corrections$/.test(new URL(r.url()).pathname) && r.request().method() === "POST");
  await rpage.getByTestId("staff-request-correction").click();
  step("reviewer requests correction of signedProof", { status: (await corrected).status() });

  await page.goto("/f/relocation");
  await page.getByTestId("resume-case-" + caseId).click();
  await page.getByTestId("case-status").waitFor();
  const statusNeeds = await page.getByTestId("case-status").getAttribute("data-status");
  const reason = await page.getByTestId("correction-reason").innerText().catch(() => "");
  await page.screenshot({ path: path.join(shots, "04-needs-info.png"), fullPage: true });
  step("applicant sees correction request in the site", { status: statusNeeds, reason });
  await page.getByTestId("upload-signedProof").setInputFiles({ name: FILES.clearProof[0], mimeType: "application/pdf", buffer: FILES.clearProof[1] });
  await sleep(800);
  await page.getByTestId("precheck").click();
  await sleep(800);
  await page.getByTestId("request-confirmation").click();
  await page.getByTestId("confirm-submit").click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid=receipt-list] li').length >= 2, null, { timeout: 10000 });
  const receipts2 = await page.getByTestId("receipt-list").locator("li").evaluateAll((els) => els.map((e) => e.getAttribute("data-receipt-id")));
  step("manual resubmit after correction", { status: await page.getByTestId("case-status").getAttribute("data-status"), receipts: receipts2 });

  await rpage.goto("/staff");
  await rpage.getByTestId("staff-case-" + caseId).click();
  const accepted = rpage.waitForResponse((r) => /\/review$/.test(new URL(r.url()).pathname) && r.request().method() === "POST");
  await rpage.getByTestId("staff-accept").click();
  step("reviewer marks documents complete", { status: (await accepted).status() });
  await page.reload();
  const finalStatus = await page.getByTestId("case-status").getAttribute("data-status");
  await page.screenshot({ path: path.join(shots, "05-accepted.png"), fullPage: true });
  step("applicant sees accepted state in the site", { status: finalStatus });

  async function snapshot(ctx, rctx2, label) {
    const c = await apiGet(ctx, "/api/v1/cases/" + caseId);
    const receipts = (c.body?.receipts ?? []).map((r) => ({ receiptId: r.receiptId ?? r.id ?? null, version: r.version ?? null }));
    const files = [];
    for (const r of receipts) {
      const sub = await apiGet(rctx2, "/api/v1/staff/cases/" + caseId + "/submissions/" + encodeURIComponent(r.receiptId));
      const atts = sub.body?.snapshot?.attachments ?? sub.body?.attachments ?? [];
      for (const a of atts) {
        const f = await apiGet(rctx2, "/api/v1/cases/" + caseId + "/submissions/" + encodeURIComponent(r.receiptId) + "/files/" + encodeURIComponent(a.key));
        files.push({ receiptId: r.receiptId, version: r.version, key: a.key, fileName: a.fileName ?? null, status: f.status, bytes: f.bytes.length, sha256: sha256(f.bytes) });
      }
      if (!atts.length) files.push({ receiptId: r.receiptId, version: r.version, submissionStatus: sub.status, submissionKeys: Object.keys(sub.body ?? {}) });
    }
    const out = { label, caseStatus: c.status, caseId: c.body?.caseId ?? null, status: c.body?.status ?? null, version: c.body?.version ?? null, leaseNo: c.body?.fields?.leaseNo ?? null, receipts, files };
    step("snapshot " + label, out);
    return out;
  }
  const before = await snapshot(actx, rctx, "before restart");
  const cookiesBefore = (await actx.cookies()).map((c) => c.name);

  await browser.close().catch(() => { /* already closed */ });
  await stop("before-restart");
  await start("after-restart");

  const browser2 = await chromium.launch();
  const actx2 = await browser2.newContext({ baseURL: origin, locale: "zh-CN" });
  const rctx2 = await browser2.newContext({ baseURL: origin, locale: "zh-CN" });
  // sessions are stored in D1: reuse the cookies from before the restart if still valid
  const oldA = await actx.storageState().catch(() => null);
  const oldR = await rctx.storageState().catch(() => null);
  if (oldA) await actx2.addCookies(oldA.cookies);
  if (oldR) await rctx2.addCookies(oldR.cookies);
  const meAfter = await apiGet(actx2, "/api/v1/forms/relocation/cases");
  let relogin = null;
  if (meAfter.status !== 200) {
    relogin = { applicant: (await localLogin(actx2, "u_linxia", "t_qingyu")).status, reviewer: (await localLogin(rctx2, "r_hr1", "t_qingyu")).status };
  }
  step("session after restart", { listMyCasesStatus: meAfter.status, cookiesBefore, relogin });
  const p2 = await actx2.newPage();
  watch(p2, "applicant-after-restart");
  await p2.goto("/f/relocation");
  await p2.getByTestId("resume-case-" + caseId).click();
  await p2.getByTestId("case-status").waitFor();
  const afterUi = { status: await p2.getByTestId("case-status").getAttribute("data-status"), receipts: await p2.getByTestId("receipt-list").locator("li").evaluateAll((els) => els.map((e) => e.getAttribute("data-receipt-id"))) };
  await p2.screenshot({ path: path.join(shots, "06-after-restart.png"), fullPage: true });
  step("UI after restart", afterUi);
  const after = await snapshot(actx2, rctx2, "after restart");
  await browser2.close().catch(() => {});
  await stop("final");

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  evidence.before = before;
  evidence.after = after;
  evidence.afterUi = afterUi;
  evidence.checks = {
    caseIdPreserved: before.caseId === caseId && after.caseId === caseId,
    statusAccepted: before.status === "ACCEPTED" && after.status === "ACCEPTED" && afterUi.status === "ACCEPTED",
    twoReceipts: before.receipts.length === 2 && same(before.receipts, after.receipts) && same(receipts2, afterUi.receipts),
    attachmentsReadableBefore: before.files.length > 0 && before.files.every((f) => f.status === 200),
    attachmentsIdenticalAfterRestart: same(before.files, after.files),
    leaseNo: after.leaseNo,
  };

  // persistence files
  evidence.persistenceFiles = sh("find " + persist + " -type f -printf '%s %P\\n' | sort -k2").trim().split("\n");
} catch (e) {
  evidence.error = String(e && e.stack || e);
  console.error(e);
  try { await stop("error"); } catch { /* not ready yet */ }
} finally {
  sampling = false;
  await samplerDone;
}

// network analysis
const localHosts = new Set(["127.0.0.1", "localhost", intranetIp, "[::1]"]);
const externalBrowser = browserRequests.filter((r) => { try { const u = new URL(r.url ?? r.websocket); return !localHosts.has(u.hostname); } catch { return false; } });
const uniqSockets = [...new Set(socketSamples)];
const isLocalAddr = (a) => /^(127\.|\[::1\]|::1|10\.77\.|0\.0\.0\.0|\*|\[::\])/.test(a);
const nonLocalSockets = uniqSockets.filter((l) => {
  const cols = l.split(" ");
  // ss -tunaH: Netid State Recv-Q Send-Q Local Peer [users]
  const peer = cols[5] ?? "";
  const local = cols[4] ?? "";
  return !(isLocalAddr(peer) || peer.startsWith("[")) || !isLocalAddr(local);
});
evidence.network.browserRequestsTotal = browserRequests.length;
evidence.network.browserRequestHosts = [...new Set(browserRequests.map((r) => { try { return new URL(r.url ?? r.websocket).host; } catch { return "?"; } }))];
evidence.network.browserRequestsToNonLocalHosts = externalBrowser;
evidence.network.browserFailedRequests = failedRequests;
evidence.network.browserWebSockets = browserRequests.filter((r) => r.websocket);
evidence.network.socketSampleCount = socketSamples.length;
evidence.network.distinctSockets = uniqSockets;
evidence.network.socketsWithNonLocalPeer = nonLocalSockets;
evidence.finishedAtUtc = new Date().toISOString();
writeFileSync(path.join(outDir, "af032-offline-drill.json"), JSON.stringify(evidence, null, 2));
writeFileSync(path.join(outDir, "af032-browser-requests.jsonl"), browserRequests.map((r) => JSON.stringify(r)).join("\n") + "\n");
console.log(JSON.stringify({ checks: evidence.checks, error: evidence.error ?? null, hosts: evidence.network.browserRequestHosts, external: externalBrowser.length, nonLocalSockets: nonLocalSockets.length }, null, 2));
