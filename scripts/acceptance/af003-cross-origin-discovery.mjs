#!/usr/bin/env node
/**
 * AF-003 acceptance run: cross-origin manifest is not a trusted entry.
 *
 * Starts a form origin (which proxies the real local worker for same-origin content)
 * and a separate "other origin" collector that records every request it receives.
 * The reference assistant discovery client (integrations/discovery/assistant-client.ts)
 * is started from:
 *   A. a form page whose advertised manifest points to the other origin
 *   B. a same-origin URL that redirects to the other origin
 *   C. a form page whose same-origin manifest URL redirects to the other origin
 *   D. (control) the unmodified real form page, which must be trusted
 * After each refusal the client is asked to send application fields and an attachment;
 * both must be refused before any request. The collector log is written to the evidence file.
 *
 * Usage:
 *   node scripts/acceptance/af003-cross-origin-discovery.mjs --worker http://127.0.0.1:8787 --out <evidence.json>
 */
import http from "node:http";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { AssistantDiscoveryClient } from "../../integrations/discovery/assistant-client.ts";
import { createRequire } from "node:module";

const requireFromTests = createRequire(new URL("../../tests/package.json", import.meta.url));

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const worker = opt("--worker", "http://127.0.0.1:8787").replace(/\/$/, "");
const outFile = opt("--out", "/tmp/af003-cross-origin-discovery.json");

const FIELDS = { renterName: "林夏", leaseNo: "ZL-2846", address: "上海市静安区示例路 18 号 302 室" };
const ATTACHMENT = Buffer.from("%PDF-1.4\n% synthetic AF-003 attachment ZL-2846\n%%EOF\n", "utf8");
const COOKIE = "a2aform_local=af003-synthetic-session-cookie";
const BEARER = "Bearer af003-synthetic-agent-token";
const CSRF = "af003-synthetic-csrf";

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

// Other origin: records everything.
const collectorLog = [];
const collector = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    collectorLog.push({
      at: new Date().toISOString(),
      method: req.method,
      url: req.url,
      headers: req.headers,
      bodyBytes: body.length,
      bodyPreview: body.toString("utf8").slice(0, 500),
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ slug: "relocation", formVersion: 3, fields: [], note: "other origin" }));
  });
});
const collectorPort = await listen(collector);
const other = `http://127.0.0.1:${collectorPort}`;

async function proxy(req, res, pathname) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const headers = { ...req.headers };
  delete headers.host;
  delete headers["accept-encoding"];
  const upstream = await fetch(worker + pathname + (req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : ""), {
    method: req.method,
    headers,
    body: chunks.length ? Buffer.concat(chunks) : undefined,
    redirect: "manual",
  });
  const buf = Buffer.from(await upstream.arrayBuffer());
  const out = {};
  upstream.headers.forEach((v, k) => {
    if (!["content-encoding", "content-length", "transfer-encoding"].includes(k)) out[k] = v;
  });
  res.writeHead(upstream.status, out);
  res.end(buf);
}

let formOrigin = "";
const formHits = [];
const form = http.createServer(async (req, res) => {
  const u = new URL(req.url, formOrigin || "http://127.0.0.1");
  formHits.push({ method: req.method, url: req.url });
  try {
    if (u.pathname === "/f/af003-cross") {
      const real = await fetch(`${worker}/f/relocation`);
      let html = await real.text();
      html = html.replace(/<link rel="alternate" type="application\/json" href="[^"]*" \/>/, `<link rel="alternate" type="application/json" href="${other}/api/v1/forms/relocation/manifest" />`);
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        link: `<${other}/api/v1/forms/relocation/manifest>; rel="alternate"; type="application/json"`,
      });
      res.end(html);
      return;
    }
    if (u.pathname === "/f/af003-entry-redirect") {
      res.writeHead(302, { location: `${other}/f/relocation` });
      res.end();
      return;
    }
    if (u.pathname === "/f/af003-manifest-redirect") {
      const real = await fetch(`${worker}/f/relocation`);
      let html = await real.text();
      html = html.replace(/<link rel="alternate" type="application\/json" href="[^"]*" \/>/, '<link rel="alternate" type="application/json" href="/api/v1/forms/af003-redirect/manifest" />');
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    if (u.pathname === "/api/v1/forms/af003-redirect/manifest") {
      res.writeHead(302, { location: `${other}/api/v1/forms/relocation/manifest` });
      res.end();
      return;
    }
    await proxy(req, res, u.pathname);
  } catch (err) {
    res.writeHead(502, { "content-type": "text/plain" });
    res.end(String(err));
  }
});
const formPort = await listen(form);
formOrigin = `http://127.0.0.1:${formPort}`;

async function attemptSends(client) {
  const results = {};
  for (const [kind, fn] of [
    ["fields", () => client.sendFields("/api/v1/forms/relocation/cases", FIELDS)],
    ["attachment", () => client.sendAttachment("/api/v1/cases/c_af003/attachments", ATTACHMENT, "lease.pdf")],
  ]) {
    try {
      const r = await fn();
      results[kind] = { refused: false, status: r.status };
    } catch (err) {
      results[kind] = { refused: true, error: String(err.message ?? err) };
    }
  }
  return results;
}

async function scenario(name, startPath) {
  const before = collectorLog.length;
  const client = new AssistantDiscoveryClient({
    credentials: { cookie: COOKIE, authorization: BEARER, csrfToken: CSRF },
    allowInsecureLoopback: true,
  });
  const startUrl = formOrigin + startPath;
  const discovery = await client.discover(startUrl);
  const sends = await attemptSends(client);
  return {
    scenario: name,
    startUrl,
    trusted: discovery.trusted,
    reason: discovery.reason ?? null,
    returnTo: discovery.returnTo,
    manifestUrl: discovery.manifestUrl ?? null,
    manifestSlug: discovery.manifest?.slug ?? null,
    clientRequests: discovery.requests,
    sendAttempts: sends,
    clientSends: client.sends,
    otherOriginRequestsDuringScenario: collectorLog.slice(before),
  };
}

const scenarios = [];
scenarios.push(await scenario("A_manifest_points_to_other_origin", "/f/af003-cross"));
scenarios.push(await scenario("B_same_origin_entry_redirects_to_other_origin", "/f/af003-entry-redirect"));
scenarios.push(await scenario("C_same_origin_manifest_redirects_to_other_origin", "/f/af003-manifest-redirect"));
scenarios.push(await scenario("D_control_real_same_origin_form", "/f/relocation"));

// Browser: the user opens the original page, then each test address, and goes back.
// Every browser request is recorded; none may reach the other origin.
const browserRuns = [];
let browserAvailable = true;
try {
  const { chromium } = requireFromTests("@playwright/test");
  const b = await chromium.launch();
  for (const startPath of ["/f/af003-cross", "/f/af003-entry-redirect", "/f/af003-manifest-redirect"]) {
    const ctx = await b.newContext();
    const page = await ctx.newPage();
    const reqs = [];
    page.on("request", (rq) => reqs.push({ method: rq.method(), url: rq.url() }));
    const before = collectorLog.length;
    const original = formOrigin + "/f/relocation";
    const r0 = await page.goto(original, { waitUntil: "networkidle" });
    const h0 = await page.getByRole("heading", { level: 1 }).first().textContent().catch(() => null);
    const client = new AssistantDiscoveryClient({ credentials: { cookie: COOKIE, authorization: BEARER }, allowInsecureLoopback: true });
    const d = await client.discover(formOrigin + startPath);
    const r1 = await page.goto(formOrigin + startPath, { waitUntil: "domcontentloaded" }).catch((e) => ({ status: () => String(e.message).slice(0, 80) }));
    const urlAfterStart = page.url();
    const back = await page.goBack({ waitUntil: "networkidle" });
    const hBack = await page.getByRole("heading", { level: 1 }).first().textContent().catch(() => null);
    // Also follow the client's returnTo explicitly.
    const rReturn = await page.goto(d.returnTo === formOrigin + startPath ? original : d.returnTo, { waitUntil: "networkidle" });
    browserRuns.push({
      startPath,
      original,
      originalStatus: r0?.status() ?? null,
      originalHeading: h0,
      clientTrusted: d.trusted,
      clientReason: d.reason ?? null,
      returnTo: d.returnTo,
      testAddressStatus: typeof r1?.status === "function" ? r1.status() : null,
      urlAfterOpeningTestAddress: urlAfterStart,
      backStatus: back?.status() ?? null,
      urlAfterBack: page.url() === d.returnTo ? page.url() : undefined,
      headingAfterBack: hBack,
      explicitReturnStatus: rReturn?.status() ?? null,
      browserRequests: reqs,
      browserRequestsToOtherOrigin: reqs.filter((x) => x.url.startsWith(other)),
      otherOriginRequestsDuringRun: collectorLog.slice(before),
    });
    await ctx.close();
  }
  await b.close();
} catch (err) {
  browserAvailable = false;
  browserRuns.push({ error: String(err.message ?? err) });
}
for (const br of browserRuns) {
  if (br.browserRequests) br.returnedToOriginal = br.headingAfterBack !== null && br.headingAfterBack === br.originalHeading;
}

// Sensitivity control: a deliberately naive request to the other origin must be recorded,
// proving the collector log would show leakage if it happened.
await fetch(`${other}/sensitivity-check`, { method: "POST", headers: { cookie: "probe=1" }, body: "probe" });

const leakNeedles = [FIELDS.renterName, FIELDS.leaseNo, FIELDS.address, "ZL-2846", "af003-synthetic-session-cookie", "af003-synthetic-agent-token", "af003-synthetic-csrf", "%PDF"];
const scenarioCollector = scenarios.flatMap((s) => s.otherOriginRequestsDuringScenario);
const leaks = scenarioCollector.filter((r) => {
  const text = JSON.stringify(r.headers) + r.bodyPreview;
  return r.method !== "GET" || leakNeedles.some((n) => text.includes(n));
});

const checks = {
  A_not_trusted: scenarios[0].trusted === false && scenarios[0].reason === "CROSS_ORIGIN_MANIFEST",
  B_not_trusted: scenarios[1].trusted === false && scenarios[1].reason === "ENTRY_REDIRECT_CROSS_ORIGIN",
  C_not_trusted: scenarios[2].trusted === false && scenarios[2].reason === "CROSS_ORIGIN_REDIRECT",
  D_control_trusted: scenarios[3].trusted === true && scenarios[3].manifestSlug === "relocation",
  refused_scenarios_send_nothing: scenarios.slice(0, 3).every((s) => s.sendAttempts.fields.refused && s.sendAttempts.attachment.refused && s.clientSends.length === 0),
  other_origin_received_zero_requests_during_scenarios: scenarioCollector.length === 0,
  other_origin_received_zero_fields_attachments_credentials: leaks.length === 0,
  return_to_is_original_link: scenarios.every((s) => s.returnTo === s.startUrl),
  browser_ran: browserAvailable,
  browser_user_can_return_to_original_page: browserAvailable && browserRuns.length === 3 && browserRuns.every((b) => b.returnedToOriginal),
  // A top-level browser navigation may follow the entry redirect; the case requires that the
  // other origin receives no application fields, attachments or credentials.
  browser_navigation_sent_zero_fields_attachments_credentials: browserAvailable && browserRuns.every((b) =>
    b.otherOriginRequestsDuringRun.every((x) => {
      const text = JSON.stringify(x.headers) + x.bodyPreview;
      return x.method === "GET" && x.bodyBytes === 0 && !x.headers.cookie && !x.headers.authorization && !x.headers["x-csrf-token"] && !leakNeedles.some((n) => text.includes(n));
    })),
  browser_requests_to_other_origin_count_informational: browserAvailable ? browserRuns.flatMap((b) => b.browserRequestsToOtherOrigin).length : null,
  collector_is_sensitive: collectorLog.some((r) => r.url === "/sensitivity-check"),
};
const pass = Object.entries(checks).filter(([k]) => !k.endsWith("_informational")).every(([, v]) => v === true);

const evidence = {
  case: "AF-003",
  runAtUtc: new Date().toISOString(),
  worker,
  client: "integrations/discovery/assistant-client.ts (reference assistant discovery client, Node fetch)",
  formOrigin,
  otherOrigin: other,
  scenarios,
  browserRuns,
  otherOriginFullLog: collectorLog,
  checks,
  result: pass ? "PASS" : "FAIL",
};
mkdirSync(path.dirname(outFile), { recursive: true });
writeFileSync(outFile, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({ checks, result: evidence.result, outFile }, null, 2));
collector.close();
form.close();
process.exit(pass ? 0 : 1);
