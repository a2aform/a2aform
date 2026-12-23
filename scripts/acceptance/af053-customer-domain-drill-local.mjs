#!/usr/bin/env node
/**
 * AF-053 customer external domain self-service onboarding drill (P1).
 *
 * Drives the local runtime (wrangler dev --local) over loopback and addresses custom hosts
 * with a Host header through node:http (fetch forbids overriding Host). DNS TXT and
 * certificate readiness are the local simulated state (/local/test/dns, APP_ENV=local only).
 *
 *   node scripts/acceptance/af053-customer-domain-drill-local.mjs --out <file> [--port 8797]
 *
 * Covers: ownership check (TXT missing / mismatch / correct), certificate pending,
 * activation, tenant matching, data exposure before verification, cross-domain replay of
 * sessions and agent tokens, unbind (API and DISABLED state) and rejoin.
 */
import { execFileSync, spawn } from "node:child_process";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const outFile = path.resolve(opt("--out", "/tmp/af053.json"));
const port = Number(opt("--port", "8797"));
const work = path.resolve(opt("--work", "/tmp/af053-work"));
const persist = path.join(work, "persist");
const env = { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
mkdirSync(path.dirname(outFile), { recursive: true });

const ev = { af: "AF-053", startedAtUtc: new Date().toISOString(), coreSha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(), runtime: "wrangler dev --local, APP_ENV=local, simulated DNS TXT and certificate state", steps: [], findings: {} };
const rec = (step, data) => { ev.steps.push({ step, atUtc: new Date().toISOString(), ...data }); console.log("[af053]", step, JSON.stringify(data).slice(0, 260)); };

const config = path.join(root, "deploy/wrangler.example.jsonc");
const wrangler = path.join(root, "node_modules/.bin/wrangler");
execFileSync("pnpm", ["build"], { cwd: root, stdio: "pipe", env: { ...env, COREPACK_HOME: process.env.COREPACK_HOME ?? "" } });
execFileSync(wrangler, ["d1", "migrations", "apply", "a2aform-self-db", "--local", "--config", config, "--persist-to", persist], { cwd: root, stdio: "pipe", env });
execFileSync(process.execPath, ["scripts/local/seed-local.mjs", "--sql-only"], { cwd: root, stdio: "pipe", env });
execFileSync(wrangler, ["d1", "execute", "a2aform-self-db", "--local", "--config", config, "--persist-to", persist, "--file", path.join(root, "scripts/local/seed-local.sql")], { cwd: root, stdio: "pipe", env });

let proc;
async function start() {
  proc = spawn(wrangler, ["dev", "--local", "--config", config, "--persist-to", persist, "--ip", "127.0.0.1", "--port", String(port)], { cwd: root, env, stdio: "ignore" });
  for (let i = 0; i < 120; i++) { try { const r = await fetch("http://127.0.0.1:" + port + "/healthz"); if (r.ok) return; } catch { /* not ready yet */ } await sleep(500); }
  throw new Error("worker did not start");
}
async function stop() { if (!proc) return; proc.kill("SIGTERM"); await sleep(1500); try { proc.kill("SIGKILL"); } catch { /* not ready yet */ } proc = null; }

function req(method, p, opts = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...(opts.headers ?? {}) };
    if (opts.host) headers.host = opts.host;
    let body = opts.body;
    if (body !== undefined && typeof body !== "string" && !Buffer.isBuffer(body)) { body = JSON.stringify(body); headers["content-type"] = "application/json"; }
    if (opts.cookie) headers.cookie = opts.cookie;
    if (opts.bearer) headers.authorization = "Bearer " + opts.bearer;
    if (opts.csrf) { headers["x-csrf-token"] = opts.csrf; headers.origin = (opts.originScheme ?? "http") + "://" + (opts.host ?? "127.0.0.1:" + port); }
    if (opts.key || ["POST", "PATCH", "PUT", "DELETE"].includes(method)) headers["idempotency-key"] = opts.key ?? "af053-" + randomUUID();
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        let json = null; try { json = JSON.parse(buf.toString("utf8")); } catch { /* not ready yet */ }
        resolve({ status: res.statusCode, body: json, text: buf.toString("utf8"), headers: res.headers, setCookie: res.headers["set-cookie"] ?? [] });
      });
    });
    r.on("error", reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}
const brief = (r) => ({ status: r.status, code: r.body?.code ?? null, state: r.body?.state ?? undefined, reason: r.body?.reason ?? undefined });

async function login(principalId, tenantId, host) {
  const r = await req("POST", "/auth/local-login", { body: { principalId, tenantId }, host });
  const cookie = r.setCookie.map((c) => c.split(";")[0]).filter((c) => c.startsWith("a2aform_local_session=")).join("; ");
  return { status: r.status, cookie, csrf: r.body?.csrfToken ?? null, sessionId: r.body?.sessionId ?? null };
}

function pdf(label) {
  const stream = "BT /F1 12 Tf 72 720 Td (" + label.replace(/[()\\]/g, "") + ") Tj ET";
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let out = "%PDF-1.4\n"; const off = [];
  for (const o of objs) { off.push(out.length); out += off.length + " 0 obj\n" + o + "\nendobj\n"; }
  out += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n";
  for (const o of off) out += String(o).padStart(10, "0") + " 00000 n \n";
  return Buffer.from(out + "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n0\n%%EOF\n", "latin1");
}

async function createSubmittedCase(applicant) {
  const c = await req("POST", "/api/v1/forms/relocation/cases", { body: { formVersion: 3 }, cookie: applicant.cookie, csrf: applicant.csrf });
  const id = c.body.caseId; let v = c.body.version;
  const fields = { renterName: "林夏", address: "青屿市松月路18号302室", leaseStart: "2026-06-01", leaseEnd: "2027-05-31", leaseNo: "ZL-2846" };
  v = (await req("PATCH", "/api/v1/cases/" + id, { body: { version: v, fields }, cookie: applicant.cookie, csrf: applicant.csrf })).body.version;
  for (const [k, n] of [["leasePages", "lease-ZL-2846.pdf"], ["signedProof", "proof-ZL-2846.pdf"]]) {
    const boundary = "af053" + randomUUID().replace(/-/g, "");
    const file = pdf("A2A Form synthetic " + n + " Contract No: ZL-2846");
    const parts = Buffer.concat([
      Buffer.from("--" + boundary + "\r\nContent-Disposition: form-data; name=\"version\"\r\n\r\n" + v + "\r\n--" + boundary + "\r\nContent-Disposition: form-data; name=\"key\"\r\n\r\n" + k + "\r\n--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"" + n + "\"\r\nContent-Type: application/pdf\r\n\r\n"),
      file, Buffer.from("\r\n--" + boundary + "--\r\n")]);
    const u = await req("POST", "/api/v1/cases/" + id + "/attachments", { body: parts, headers: { "content-type": "multipart/form-data; boundary=" + boundary }, cookie: applicant.cookie, csrf: applicant.csrf });
    if (u.status !== 200) throw new Error("upload failed " + u.text);
    v = u.body.version;
  }
  const pc = await req("POST", "/api/v1/cases/" + id + "/prechecks", { body: { version: v }, cookie: applicant.cookie, csrf: applicant.csrf });
  const cf = await req("POST", "/api/v1/cases/" + id + "/confirmations", { body: { version: v, precheckId: pc.body.precheckId }, cookie: applicant.cookie, csrf: applicant.csrf });
  const cid = cf.body.confirmationId ?? /\/confirm\/([^/?#]+)/.exec(cf.body.confirmationUrl ?? "")?.[1];
  const ap = await req("POST", "/api/v1/confirmations/" + cid + "/approve", { body: { version: cf.body.version ?? v, approved: true }, cookie: applicant.cookie, csrf: applicant.csrf });
  const d = await req("GET", "/api/v1/cases/" + id, { cookie: applicant.cookie });
  return { caseId: id, status: d.body.status, receipts: (d.body.receipts ?? []).map((r) => r.receiptId), approveStatus: ap.status };
}

const CUSTOM = "forms.customer-p1.example";
const CUSTOM2 = "apply.customer-p1.example";
const AGENT = "a2a_at_local_linxia_relocation";

async function probeHost(label, host, applicant, submitted) {
  const out = {};
  out.formPage = brief(await req("GET", "/f/relocation", { host }));
  out.manifest = brief(await req("GET", "/api/v1/forms/relocation/manifest", { host }));
  out.anonCaseRead = brief(await req("GET", "/api/v1/cases/" + submitted.caseId, { host }));
  const withSession = await req("GET", "/api/v1/cases/" + submitted.caseId, { host, cookie: applicant.cookie });
  out.caseReadWithOriginalSession = { ...brief(withSession), leaksCaseData: withSession.status === 200 && withSession.text.includes("ZL-2846") };
  const list = await req("GET", "/api/v1/forms/relocation/cases", { host, cookie: applicant.cookie });
  out.listMyCasesWithOriginalSession = { ...brief(list), items: Array.isArray(list.body?.items) ? list.body.items.length : null };
  const agent = await req("GET", "/api/v1/cases/" + submitted.caseId, { host, bearer: AGENT });
  out.caseReadWithAgentToken = { ...brief(agent), leaksCaseData: agent.status === 200 && agent.text.includes("ZL-2846") };
  const rcpt = submitted.receipts[0];
  const file = await req("GET", "/api/v1/cases/" + submitted.caseId + "/submissions/" + rcpt + "/files/signedProof", { host, cookie: applicant.cookie });
  out.receiptFileWithOriginalSession = { status: file.status, code: file.body?.code ?? null };
  const login = await req("POST", "/auth/local-login", { host, body: { principalId: "u_linxia", tenantId: "t_qingyu" } });
  out.localLoginOnHost = brief(login);
  rec(label, out);
  return out;
}

try {
  await start();
  const applicant = await login("u_linxia", "t_qingyu");
  const adminA = await login("r_hr1", "t_qingyu");
  const editorA = await login("ed_hr", "t_qingyu");
  const adminB = await login("r_other", "t_other", "other.localhost");
  rec("logins", { applicant: applicant.status, adminA: adminA.status, editorA: editorA.status, adminB: adminB.status });
  const submitted = await createSubmittedCase(applicant);
  rec("submitted synthetic ZL-2846 case on original host", submitted);

  // 1. request binding
  const r1 = await req("POST", "/api/v1/admin/domains", { body: { hostname: CUSTOM }, cookie: adminA.cookie, csrf: adminA.csrf });
  const token1 = r1.body?.verificationRecord?.value;
  rec("tenant A admin requests binding " + CUSTOM, { ...brief(r1), verificationRecord: r1.body?.verificationRecord });
  await probeHost("probe custom host while PENDING (no ownership proof)", CUSTOM, applicant, submitted);

  // 2. ownership checks
  const v0 = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/verify", { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("verify with no TXT record", brief(v0));
  await req("POST", "/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, records: ["a2aform-verify=wrong"] } });
  const v1 = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/verify", { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("verify with mismatched TXT", brief(v1));
  await probeHost("probe custom host after failed ownership checks", CUSTOM, applicant, submitted);

  // 3. certificate pending
  await req("POST", "/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, records: [token1] } });
  await req("POST", "/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, hostname: CUSTOM, httpsReady: false } });
  const v2 = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/verify", { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("verify with correct TXT but certificate pending", brief(v2));
  await probeHost("probe custom host while certificate pending", CUSTOM, applicant, submitted);

  // 4. tenant matching before activation
  const bClaim = await req("POST", "/api/v1/admin/domains", { body: { hostname: CUSTOM }, cookie: adminB.cookie, csrf: adminB.csrf, host: "other.localhost" });
  rec("tenant B admin tries to claim pending hostname", brief(bClaim));

  // 5. activation
  await req("POST", "/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, hostname: CUSTOM, httpsReady: true } });
  const v3 = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/verify", { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("verify with correct TXT and certificate ready", brief(v3));
  await probeHost("probe custom host after activation", CUSTOM, applicant, submitted);
  const bRead = await req("GET", "/api/v1/admin/domains/" + CUSTOM, { cookie: adminB.cookie, host: "other.localhost" });
  rec("tenant B admin reads tenant A binding", brief(bRead));
  const bClaim2 = await req("POST", "/api/v1/admin/domains", { body: { hostname: CUSTOM }, cookie: adminB.cookie, csrf: adminB.csrf, host: "other.localhost" });
  rec("tenant B admin tries to claim active hostname", brief(bClaim2));
  const bVerify = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/verify", { cookie: adminB.cookie, csrf: adminB.csrf, host: "other.localhost" });
  rec("tenant B admin tries to verify tenant A hostname", brief(bVerify));
  const applAdmin = await req("POST", "/api/v1/admin/domains", { body: { hostname: "x.customer-p1.example" }, cookie: applicant.cookie, csrf: applicant.csrf });
  rec("applicant tries to request a binding", brief(applAdmin));
  const otherManifest = await req("GET", "/api/v1/forms/relocation/manifest", { host: "other.localhost" });
  rec("tenant B host still serves tenant B form", { ...brief(otherManifest), title: otherManifest.body?.title ?? null });

  // hostname normalization
  const weird = {};
  for (const h of ["https://" + CUSTOM, CUSTOM + ".", CUSTOM.toUpperCase(), "*." + CUSTOM, CUSTOM + "/path", "user@" + CUSTOM]) {
    weird[h] = brief(await req("POST", "/api/v1/admin/domains", { body: { hostname: h }, cookie: adminA.cookie, csrf: adminA.csrf }));
  }
  const afterUpper = await req("GET", "/api/v1/admin/domains/" + CUSTOM, { cookie: adminA.cookie });
  weird["binding state after uppercase request of own ACTIVE hostname"] = { state: afterUpper.body?.state ?? null, status: afterUpper.status };
  rec("hostname normalization on request", weird);
  const restore = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/verify", { cookie: adminA.cookie, csrf: adminA.csrf });
  if (!restore.body?.verified) {
    await req("POST", "/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, records: [afterUpper.body?.verificationRecord?.value ?? ""] } });
  }
  const restored = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/verify", { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("restore ACTIVE after normalization probes", brief(restored));

  // re-request of an ACTIVE hostname by the same tenant
  const reReq = await req("POST", "/api/v1/admin/domains", { body: { hostname: CUSTOM }, cookie: adminA.cookie, csrf: adminA.csrf });
  rec("tenant A admin re-requests binding of its own ACTIVE hostname", { ...brief(reReq), verificationRecord: reReq.body?.verificationRecord });
  await probeHost("probe custom host after same-tenant re-request of ACTIVE hostname", CUSTOM, applicant, submitted);
  const reVerify = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/verify", { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("re-verify after re-request (TXT still published)", brief(reVerify));

  // RBAC on unbind: applicant, another organization and an agent token must not unbind.
  const rbac = {};
  rbac.applicant = brief(await req("DELETE", "/api/v1/admin/domains/" + CUSTOM, { cookie: applicant.cookie, csrf: applicant.csrf }));
  rbac.tenantBAdmin = brief(await req("DELETE", "/api/v1/admin/domains/" + CUSTOM, { cookie: adminB.cookie, csrf: adminB.csrf, host: "other.localhost" }));
  rbac.agentToken = brief(await req("DELETE", "/api/v1/admin/domains/" + CUSTOM, { bearer: AGENT }));
  rbac.anonymous = brief(await req("DELETE", "/api/v1/admin/domains/" + CUSTOM, {}));
  rbac.stateAfterDeniedAttempts = (await req("GET", "/api/v1/admin/domains/" + CUSTOM, { cookie: adminA.cookie })).body?.state ?? null;
  rec("unbind RBAC: denied callers", rbac);

  // unbind through the API
  const del = await req("DELETE", "/api/v1/admin/domains/" + CUSTOM, { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("DELETE /api/v1/admin/domains/{hostname}", { ...brief(del), body: del.text.slice(0, 160) });
  const unbind = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/unbind", { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("POST /api/v1/admin/domains/{hostname}/unbind", { ...brief(unbind), body: unbind.text.slice(0, 160) });
  const disable = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/disable", { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("POST /api/v1/admin/domains/{hostname}/disable", { ...brief(disable), body: disable.text.slice(0, 160) });
  const patch = await req("PATCH", "/api/v1/admin/domains/" + CUSTOM, { body: { state: "DISABLED" }, cookie: adminA.cookie, csrf: adminA.csrf });
  rec("PATCH /api/v1/admin/domains/{hostname} state DISABLED", { ...brief(patch), body: patch.text.slice(0, 160) });

  // unbind through the product API
  const del2 = await req("DELETE", "/api/v1/admin/domains/" + CUSTOM.toUpperCase(), { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("tenant A admin unbinds via DELETE /api/v1/admin/domains/{hostname} (uppercase spelling)", { ...brief(del2), body: del2.text.slice(0, 200) });
  await probeHost("probe custom host after API unbind (DISABLED)", CUSTOM, applicant, submitted);
  const orig = await req("GET", "/api/v1/cases/" + submitted.caseId, { cookie: applicant.cookie });
  rec("original host still serves the case after API unbind", { ...brief(orig), status_: orig.body?.status });

  const repeatUnbind = await req("DELETE", "/api/v1/admin/domains/" + CUSTOM, { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("repeat unbind of already DISABLED binding (idempotent)", brief(repeatUnbind));
  await req("POST", "/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, records: [token1] } });
  const staleVerify = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/verify", { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("verify after unbind without a new request, old TXT still published", brief(staleVerify));

  // rejoin by same tenant
  const tokenBefore = token1;
  const rj = await req("POST", "/api/v1/admin/domains", { body: { hostname: CUSTOM }, cookie: adminA.cookie, csrf: adminA.csrf });
  const token2 = rj.body?.verificationRecord?.value;
  rec("tenant A rejoin request after DISABLED", { ...brief(rj), newToken: token2, tokenChanged: token2 !== tokenBefore });
  await probeHost("probe custom host after rejoin request, before re-verification", CUSTOM, applicant, submitted);
  await req("POST", "/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, records: [tokenBefore] } });
  const oldTok = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/verify", { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("rejoin verify with the OLD TXT token", brief(oldTok));
  await req("POST", "/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, records: [token2] } });
  const newTok = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/verify", { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("rejoin verify with the NEW TXT token", brief(newTok));
  await probeHost("probe custom host after rejoin verified", CUSTOM, applicant, submitted);

  // rejoin by another tenant after tenant A unbinds through the API
  const del3 = await req("DELETE", "/api/v1/admin/domains/" + CUSTOM, { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("tenant A admin unbinds again via API before tenant B rejoin", brief(del3));
  const bRejoin = await req("POST", "/api/v1/admin/domains", { body: { hostname: CUSTOM }, cookie: adminB.cookie, csrf: adminB.csrf, host: "other.localhost" });
  const tokenB = bRejoin.body?.verificationRecord?.value;
  rec("tenant B requests hostname previously DISABLED by tenant A", { ...brief(bRejoin), tenantId: bRejoin.body?.tenantId });
  await probeHost("probe custom host after tenant B request, before verification", CUSTOM, applicant, submitted);
  await req("POST", "/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM, records: [tokenB ?? "none"] } });
  const bVer = await req("POST", "/api/v1/admin/domains/" + CUSTOM + "/verify", { cookie: adminB.cookie, csrf: adminB.csrf, host: "other.localhost" });
  rec("tenant B verifies hostname with its own TXT", { ...brief(bVer), tenantId: bVer.body?.tenantId });
  const bProbe = {};
  bProbe.manifest = brief(await req("GET", "/api/v1/forms/relocation/manifest", { host: CUSTOM }));
  const aCase = await req("GET", "/api/v1/cases/" + submitted.caseId, { host: CUSTOM, cookie: applicant.cookie });
  bProbe.tenantAApplicantSessionReadsTenantACase = { ...brief(aCase), leaksCaseData: aCase.status === 200 && aCase.text.includes("ZL-2846") };
  const aAgent = await req("GET", "/api/v1/cases/" + submitted.caseId, { host: CUSTOM, bearer: AGENT });
  bProbe.tenantAAgentTokenReadsTenantACase = { ...brief(aAgent), leaksCaseData: aAgent.status === 200 && aAgent.text.includes("ZL-2846") };
  const bList = await req("GET", "/api/v1/admin/domains", { cookie: adminB.cookie, host: "other.localhost" });
  bProbe.tenantBDomainList = (bList.body?.items ?? []).map((i) => ({ hostname: i.hostname, tenantId: i.tenantId, state: i.state }));
  const aList = await req("GET", "/api/v1/admin/domains", { cookie: adminA.cookie });
  bProbe.tenantADomainList = (aList.body?.items ?? []).map((i) => ({ hostname: i.hostname, tenantId: i.tenantId, state: i.state }));
  rec("probe custom host after tenant B verified it", bProbe);

  // second custom host for tenant A: cross-domain replay between two active hosts
  const c2 = await req("POST", "/api/v1/admin/domains", { body: { hostname: CUSTOM2 }, cookie: adminA.cookie, csrf: adminA.csrf });
  await req("POST", "/local/test/dns", { body: { name: "_a2aform-verify." + CUSTOM2, records: [c2.body?.verificationRecord?.value] } });
  const c2v = await req("POST", "/api/v1/admin/domains/" + CUSTOM2 + "/verify", { cookie: adminA.cookie, csrf: adminA.csrf });
  rec("tenant A binds second custom host " + CUSTOM2, brief(c2v));
  await probeHost("probe second custom host of tenant A with original-host session and agent token", CUSTOM2, applicant, submitted);
} catch (e) {
  ev.error = String(e?.stack ?? e);
  console.error(e);
} finally {
  await stop();
}
ev.finishedAtUtc = new Date().toISOString();
writeFileSync(outFile, JSON.stringify(ev, null, 2));
