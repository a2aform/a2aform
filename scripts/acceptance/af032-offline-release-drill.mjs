#!/usr/bin/env node
/**
 * AF-032 fully offline deployment drill, run from the offline release package (round 16).
 *
 *   # on the build machine
 *   node scripts/offline/build-offline-release.mjs --out-dir <release-dir>
 *   # inside a network namespace with only loopback + an intranet address
 *   unshare -rn bash -c 'ip link set lo up; ip addr add 10.77.0.1/24 dev lo; \
 *     node scripts/acceptance/af032-offline-release-drill.mjs --release <release-dir>/a2aform-offline-<sha>.tar.gz --out-dir <dir>'
 *
 * The release tarball is extracted outside the repository checkout and installed with its own
 * install.sh (demo seed + intranet hosts), local accounts are created with local-accounts.mjs,
 * and the server is started/stopped/restarted with start.sh/stop.sh. A real Chromium signs in
 * with local accounts through the intranet hostname http://forms.intranet.test:<port> (mapped to
 * the intranet address), completes the ZL-2846 relocation flow to ACCEPTED including the
 * correction round, and after a restart the caseId, receipts and attachment bytes are re-read.
 * Every browser request and the namespace sockets are recorded.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../../node_modules/.pnpm/@playwright+test@1.66.1/node_modules/@playwright/test/index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const outDir = path.resolve(opt("--out-dir", "/tmp/af032-release-drill"));
const releaseTar = path.resolve(opt("--release", ""));
const port = Number(opt("--port", "8796"));
const intranetIp = opt("--intranet-ip", "10.77.0.1");
const intranetHost = opt("--intranet-host", "forms.intranet.test");
const origin = "http://" + intranetHost + ":" + port;
const work = path.join(outDir, "work");
const shots = path.join(outDir, "af032-screens");
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!releaseTar || !existsSync(releaseTar)) { console.error("--release <tarball> is required"); process.exit(2); }
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
mkdirSync(shots, { recursive: true });

const evidence = {
  af: "AF-032",
  startedAtUtc: new Date().toISOString(),
  drillScriptSha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
  release: { tarball: path.basename(releaseTar), sha256: sha256(readFileSync(releaseTar)) },
  origin,
  steps: [],
  checks: {},
};
const step = (name, data = {}) => { evidence.steps.push({ step: name, atUtc: new Date().toISOString(), ...data }); console.log("[af032-release]", name, JSON.stringify(data).slice(0, 400)); };
function sh(cmd, opts = {}) { try { return execFileSync("bash", ["-c", cmd], { encoding: "utf8", ...opts }); } catch (e) { return String(e.stdout ?? "") + String(e.stderr ?? ""); } }

evidence.network = {
  namespaceInterfaces: sh("ip -brief addr").trim(),
  namespaceRoutes: sh("ip route").trim() || "(no routes)",
  externalProbe: sh("curl -sS -m 3 -o /dev/null -w '%{http_code}' https://example.com 2>&1; true").trim(),
  externalIpProbe: sh("curl -sS -m 3 -o /dev/null -w '%{http_code}' http://1.1.1.1 2>&1; true").trim(),
};

const socketSamples = [];
let sampling = true;
async function sampler() {
  while (sampling) {
    const out = sh("ss -tunapH 2>/dev/null || ss -tunaH");
    for (const line of out.split("\n")) { const l = line.trim(); if (l) socketSamples.push(l.replace(/\s+/g, " ")); }
    await sleep(500);
  }
}
const samplerDone = sampler();

// ---- extract and install the release package outside the repository ----
step("verify release checksum");
const shaFile = releaseTar + ".sha256";
evidence.release.checksumFile = existsSync(shaFile) ? readFileSync(shaFile, "utf8").trim() : null;
evidence.release.checksumMatches = evidence.release.checksumFile ? evidence.release.checksumFile.split(/\s+/)[0] === evidence.release.sha256 : null;
execFileSync("tar", ["--no-same-owner", "-xzf", releaseTar, "-C", work]);
const bundle = path.join(work, readdirSync(work).find((d) => d.startsWith("a2aform-offline-")));
evidence.release.contents = readdirSync(bundle).sort();
evidence.release.releaseJson = JSON.parse(readFileSync(path.join(bundle, "RELEASE.json"), "utf8"));
evidence.release.workerSha256 = sha256(readFileSync(path.join(bundle, "app/worker/index.js")));
evidence.release.config = JSON.parse(readFileSync(path.join(bundle, "wrangler.offline.json"), "utf8"));
step("extracted release", { bundle: path.basename(bundle), releaseJson: evidence.release.releaseJson });

const cleanEnv = { ...process.env, PATH: "/usr/bin:/bin" }; // no repository toolchain on PATH
function bundleSh(cmd) { return execFileSync("bash", ["-c", cmd], { cwd: bundle, encoding: "utf8", env: cleanEnv }); }
step("install", { output: bundleSh("./install.sh --demo-seed --host " + intranetHost + " --host " + intranetIp).trim().split("\n") });
const accounts = [
  { username: "linxia", principal: "u_linxia", password: "drill-applicant-pass-1" },
  { username: "hr1", principal: "r_hr1", password: "drill-reviewer-pass-01" },
];
for (const a of accounts) {
  execFileSync("bash", ["-c", "printf '%s' '" + a.password + "' | ./runtime/node/bin/node local-accounts.mjs create --tenant t_qingyu --username " + a.username + " --principal " + a.principal], { cwd: bundle, encoding: "utf8", env: cleanEnv });
}
evidence.accounts = JSON.parse(bundleSh("./runtime/node/bin/node local-accounts.mjs list --tenant t_qingyu")).flatMap((r) => r.results ?? []);
step("local accounts created", { accounts: evidence.accounts });
const persist = path.join(bundle, "data");

function start(label) {
  const out = bundleSh("./start.sh --host 0.0.0.0 --port " + port).trim();
  step("start " + label, { output: out });
}
function stop(label) {
  const out = bundleSh("./stop.sh").trim();
  step("stop " + label, { output: out });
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
async function apiGet(ctx, p) {
  // Node-side request contexts cannot resolve the intranet hostname offline; fetch from inside a browser page.
  const pg = await ctx.newPage();
  try {
    await pg.goto("/healthz");
    const res = await pg.evaluate(async (u) => { const r = await fetch(u, { credentials: "same-origin" }); const buf = new Uint8Array(await r.arrayBuffer()); let bin = ""; for (const b of buf) bin += String.fromCharCode(b); return { status: r.status, ct: r.headers.get("content-type") || "", b64: btoa(bin) }; }, origin + p);
    const bytes = Buffer.from(res.b64, "base64");
    let body = null;
    if (res.ct.includes("json")) { try { body = JSON.parse(bytes.toString("utf8")); } catch { body = null; } }
    return { status: res.status, body, bytes };
  } finally { await pg.close(); }
}


// Node has no resolver rule for the intranet hostname in the isolated namespace: send probes to the
// intranet address with the hostname in the Host header.
async function hostFetch(url, init = {}) {
  const u = new URL(url);
  const body = init.body;
  return new Promise((resolveP, rejectP) => {
    const headers = { ...(init.headers ?? {}), host: u.host };
    const r = httpRequest({ host: intranetIp, port: Number(u.port), method: init.method ?? 'GET', path: u.pathname + u.search, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const buf = Buffer.concat(chunks); resolveP({ status: res.statusCode, headers: res.headers, text: async () => buf.toString('utf8'), json: async () => JSON.parse(buf.toString('utf8')) }); });
    });
    r.on('error', rejectP);
    if (body) r.write(body);
    r.end();
  });
}

const launch = () => chromium.launch({ args: ["--host-resolver-rules=MAP " + intranetHost + " " + intranetIp] });

/** Browser sign-in through the web login button on the intranet hostname. */
async function uiLogin(ctx, who, account, password, lang) {
  const p = await ctx.newPage();
  watch(p, who);
  await p.goto("/f/relocation" + (lang ? "?lang=" + lang : ""));
  const btn = p.getByRole("button", { name: /登录|登入|Sign in|ログイン|Iniciar/i }).first();
  await btn.waitFor({ timeout: 15000 });
  await btn.click();
  await p.waitForURL(/\/auth\/login/, { timeout: 15000 });
  await p.getByTestId("local-login-form").waitFor({ timeout: 15000 });
  const pageLang = await p.locator("html").getAttribute("lang");
  const heading = await p.locator("h1").innerText();
  let wrongPassword = null;
  if (who === "applicant") {
    await p.getByTestId("login-username").fill(account.username);
    await p.getByTestId("login-password").fill("definitely-wrong-pass");
    await p.getByTestId("login-submit").click();
    await p.getByTestId("login-error").waitFor({ timeout: 15000 });
    wrongPassword = { url: p.url(), error: await p.getByTestId("login-error").innerText(), lang: await p.locator("html").getAttribute("lang") };
    await p.screenshot({ path: path.join(shots, "00b-wrong-password.png"), fullPage: true });
  }
  await p.screenshot({ path: path.join(shots, "00-login-" + who + ".png"), fullPage: true });
  await p.getByTestId("login-username").fill(account.username);
  await p.getByTestId("login-password").fill(password);
  await p.getByTestId("login-submit").click();
  await p.waitForURL((u) => !/\/auth\//.test(u.pathname), { timeout: 15000 });
  const session = await apiGet(ctx, "/auth/session");
  const cookies = (await ctx.cookies()).map((c) => ({ name: c.name, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite }));
  const result = { who, loginPageUrl: "via login button", pageLang, heading, wrongPassword, afterLoginUrl: p.url(), session: session.body, cookies };
  await p.close();
  step("browser local-account login " + who, result);
  return result;
}

const fields = { renterName: "林夏", address: "青屿市松月路18号302室", leaseStart: "2026-06-01", leaseEnd: "2027-05-31", leaseNo: "ZL-2846" };

try {
  start("initial");

  // ---- probes through the intranet hostname / IP ----
  const probe = {};
  const hostProbe = (host, p, method = "GET", body) => new Promise((resolveProbe) => {
    const r = httpRequest({ host: intranetIp, port, method, path: p, headers: { host, ...(body ? { "content-type": "application/json" } : {}) } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => { const text = Buffer.concat(chunks).toString("utf8"); let code = null; try { code = JSON.parse(text).code ?? null; } catch { /* html */ } resolveProbe({ status: res.statusCode, code, location: res.headers.location ?? null, localLoginForm: text.includes("local-login-form") }); });
    });
    r.on("error", (e) => resolveProbe({ error: String(e) }));
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
  for (const h of [intranetHost, intranetHost + ":" + port, intranetIp, intranetIp + ":" + port, "127.0.0.1:" + port]) {
    probe[h] = {
      formPage: await hostProbe(h, "/f/relocation"),
      manifest: await hostProbe(h, "/api/v1/forms/relocation/manifest"),
      authLogin: await hostProbe(h, "/auth/login?returnTo=/f/relocation"),
      passwordlessLocalLogin: await hostProbe(h, "/auth/local-login", "POST", { principalId: "r_hr1", tenantId: "t_qingyu" }),
      localTestDns: await hostProbe(h, "/local/test/dns", "POST", {}),
    };
  }
  probe.loginPagesByLang = {};
  for (const lang of ["zh-CN", "en", "ja", "es"]) {
    const html = await hostFetch(origin + "/auth/login?returnTo=/f/relocation&lang=" + lang).then((r) => r.text());
    probe.loginPagesByLang[lang] = { htmlLang: /<html lang="([^"]+)"/.exec(html)?.[1] ?? null, heading: /<h1>([^<]+)<\/h1>/.exec(html)?.[1] ?? null };
  }
  probe.wrongPasswordJson = await hostFetch(origin + "/auth/local-account/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "linxia", password: "nope-nope-nope" }) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  evidence.probes = probe;
  step("intranet probes", probe);

  const browser = await launch();
  const actx = await browser.newContext({ baseURL: origin, locale: "zh-CN" });
  const rctx = await browser.newContext({ baseURL: origin, locale: "zh-CN" });
  evidence.logins = {
    applicant: await uiLogin(actx, "applicant", accounts[0], accounts[0].password),
    reviewer: await uiLogin(rctx, "reviewer", accounts[1], accounts[1].password),
  };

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
  const stateA = await actx.storageState();
  const stateR = await rctx.storageState();
  await browser.close().catch(() => {});

  stop("before-restart");
  start("after-restart");

  const browser2 = await launch();
  const actx2 = await browser2.newContext({ baseURL: origin, locale: "zh-CN" });
  const rctx2 = await browser2.newContext({ baseURL: origin, locale: "zh-CN" });
  await actx2.addCookies(stateA.cookies);
  await rctx2.addCookies(stateR.cookies);
  const sessAfter = await apiGet(actx2, "/auth/session");
  const revAfter = await apiGet(rctx2, "/auth/session");
  step("sessions after restart (cookies from before the restart)", { applicant: sessAfter.body, reviewer: revAfter.body });
  const p2 = await actx2.newPage();
  watch(p2, "applicant-after-restart");
  await p2.goto("/f/relocation");
  await p2.getByTestId("resume-case-" + caseId).click();
  await p2.getByTestId("case-status").waitFor();
  const afterUi = { status: await p2.getByTestId("case-status").getAttribute("data-status"), receipts: await p2.getByTestId("receipt-list").locator("li").evaluateAll((els) => els.map((e) => e.getAttribute("data-receipt-id"))) };
  await p2.screenshot({ path: path.join(shots, "06-after-restart.png"), fullPage: true });
  step("UI after restart", afterUi);
  const after = await snapshot(actx2, rctx2, "after restart");

  // logout revokes the session
  const csrf = sessAfter.body?.csrfToken;
  const loPage = await actx2.newPage();
  await loPage.goto("/healthz");
  const lo = { status: () => null };
  lo._status = await loPage.evaluate(async ([u, csrf]) => { const r = await fetch(u, { method: "POST", headers: csrf ? { "x-csrf-token": csrf } : {} }); return r.status; }, [origin + "/auth/logout", csrf]);
  lo.status = () => lo._status;
  await loPage.close();
  const afterLogout = await apiGet(actx2, "/auth/session");
  step("logout", { status: lo.status(), session: afterLogout.body });
  await browser2.close().catch(() => {});
  stop("final");

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  evidence.before = before;
  evidence.after = after;
  evidence.afterUi = afterUi;
  evidence.checks = {
    releaseChecksumMatches: evidence.release.checksumMatches,
    applicantLoggedInViaBrowser: evidence.logins.applicant.session?.principalId === "u_linxia",
    reviewerLoggedInViaBrowser: evidence.logins.reviewer.session?.principalId === "r_hr1",
    wrongPasswordRejected: !!evidence.logins.applicant.wrongPassword,
    sessionsSurviveRestart: sessAfter.body?.principalId === "u_linxia" && revAfter.body?.principalId === "r_hr1",
    caseIdPreserved: before.caseId === caseId && after.caseId === caseId,
    statusAccepted: before.status === "ACCEPTED" && after.status === "ACCEPTED" && afterUi.status === "ACCEPTED",
    twoReceipts: before.receipts.length === 2 && same(before.receipts, after.receipts) && same(receipts2, afterUi.receipts),
    attachmentsReadableBefore: before.files.length > 0 && before.files.every((f) => f.status === 200),
    attachmentsIdenticalAfterRestart: same(before.files, after.files),
    leaseNo: after.leaseNo,
    logoutClearsSession: afterLogout.body?.authenticated === false,
  };
  evidence.persistenceFiles = sh("find " + persist + " -type f -printf '%s %P\\n' | sort -k2").trim().split("\n");
  // external references in the bundled frontend
  const assets = sh("cd " + bundle + "/app && grep -rhoE 'https?://[a-zA-Z0-9.-]+' public worker 2>/dev/null | sort | uniq -c | sort -rn").trim();
  evidence.bundledUrlReferences = assets.split("\n").slice(0, 60);
  if (existsSync(path.join(persist, "logs/server.log"))) writeFileSync(path.join(outDir, "af032-server.log"), readFileSync(path.join(persist, "logs/server.log")));
} catch (e) {
  evidence.error = String(e && e.stack || e);
  console.error(e);
  try { stop("error"); } catch { /* ignore */ }
} finally {
  sampling = false;
  await samplerDone;
}

const localHosts = new Set(["127.0.0.1", "localhost", intranetIp, intranetHost, "[::1]"]);
const externalBrowser = browserRequests.filter((r) => { try { const u = new URL(r.url ?? r.websocket); return !localHosts.has(u.hostname); } catch { return false; } });
const uniqSockets = [...new Set(socketSamples)];
const isLocalAddr = (a) => /^(127\.|\[::1\]|::1|10\.77\.|0\.0\.0\.0|\*|\[::\])/.test(a);
const nonLocalSockets = uniqSockets.filter((l) => {
  const cols = l.split(" ");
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
evidence.checks.noBrowserRequestsToNonLocalHosts = externalBrowser.length === 0;
evidence.checks.noSocketsWithNonLocalPeer = nonLocalSockets.length === 0;
evidence.finishedAtUtc = new Date().toISOString();
writeFileSync(path.join(outDir, "af032-offline-release-drill.json"), JSON.stringify(evidence, null, 2));
writeFileSync(path.join(outDir, "af032-browser-requests.jsonl"), browserRequests.map((r) => JSON.stringify(r)).join("\n") + "\n");
console.log(JSON.stringify({ checks: evidence.checks, error: evidence.error ?? null, hosts: evidence.network.browserRequestHosts, external: externalBrowser.length, nonLocalSockets: nonLocalSockets.length }, null, 2));
