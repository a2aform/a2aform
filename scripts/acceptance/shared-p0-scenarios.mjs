#!/usr/bin/env node
/**
 * Shared P0 functional scenario runner used by AF-034 (same core, two deployments).
 * Drives the public HTTP API only. Returns a normalized business trace:
 * error codes, state order, correction scope and receipt counts.
 */
import { randomUUID } from "node:crypto";

export function syntheticPdf(text) {
  const safe = text.replace(/[()\\]/g, "");
  const stream = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((o) => (out += `${String(o).padStart(10, "0")} 00000 n \n`));
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const ROLES = {
  applicantA: { principalId: "u_linxia", tenantId: "t_qingyu" },
  applicantB: { principalId: "u_chen", tenantId: "t_qingyu" },
  reviewerA1: { principalId: "r_hr1", tenantId: "t_qingyu" },
  editor: { principalId: "ed_hr", tenantId: "t_qingyu" },
};

export async function login(origin, role) {
  const res = await fetch(`${origin}/auth/local-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(ROLES[role]),
  });
  if (!res.ok) throw new Error(`local-login ${role} failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  const cookies = res.headers.getSetCookie().map((c) => c.split(";")[0]);
  return { cookie: cookies.join("; "), csrf: data.csrfToken, role };
}

export function client(origin, session, lang = "zh-CN") {
  return async function call(method, p, opts = {}) {
    const headers = { "accept-language": opts.lang ?? lang, ...(opts.headers ?? {}) };
    if (session) {
      headers.cookie = session.cookie;
      if (!["GET", "HEAD"].includes(method)) {
        headers["x-csrf-token"] = session.csrf;
        headers.origin = origin;
      }
    }
    if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) headers["idempotency-key"] = opts.key ?? `af034-${randomUUID()}`;
    let body;
    if (opts.multipart) {
      const fd = new FormData();
      for (const [k, v] of Object.entries(opts.multipart)) {
        if (k === "file") fd.set("file", new Blob([v.buffer], { type: "application/pdf" }), v.name);
        else fd.set(k, String(v));
      }
      body = fd;
    } else if (opts.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(opts.body);
    }
    const res = await fetch(origin + p, { method, headers, body, redirect: "manual" });
    const text = await res.text();
    let json = null;
    if ((res.headers.get("content-type") || "").includes("application/json")) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { status: res.status, body: json, text, headers: res.headers };
  };
}

const FIELDS = {
  renterName: "林夏",
  address: "上海市静安区示例路 18 号 302 室",
  leaseStart: "2026-06-01",
  leaseEnd: "2027-05-31",
  leaseNo: "ZL-2846",
};

function codes(body) {
  if (!body || typeof body !== "object") return [];
  const list = body.issues ?? body.findings ?? body.errors ?? [];
  return Array.isArray(list) ? list.map((i) => i.code ?? i.issueCode ?? JSON.stringify(i)).sort() : [];
}

function confirmationId(body) {
  if (body?.confirmationId) return body.confirmationId;
  const url = body?.confirmationUrl ?? body?.url ?? "";
  const m = /\/confirm\/([^/?#]+)/.exec(url);
  if (!m) throw new Error("no confirmation id in " + JSON.stringify(body).slice(0, 300));
  return m[1];
}

/**
 * Runs the shared scenario set against one deployment.
 */
export async function runSharedScenarios(origin, label) {
  const trace = { deployment: label, origin, scenarios: {} };
  const anon = client(origin, null);
  const a = client(origin, await login(origin, "applicantA"));
  const b = client(origin, await login(origin, "applicantB"));
  const rev = client(origin, await login(origin, "reviewerA1"));
  const editor = client(origin, await login(origin, "editor"));

  // S1 discovery: four-language manifest of the same form version (AF-001/AF-004)
  {
    const s = { steps: [] };
    for (const lang of ["zh-CN", "en", "ja", "es"]) {
      const r = await anon("GET", "/api/v1/forms/relocation/manifest", { lang });
      s.steps.push({
        step: `manifest ${lang}`,
        status: r.status,
        contentLanguage: (r.headers.get("content-language") || "").toLowerCase(),
        slug: r.body?.slug,
        formVersion: r.body?.formVersion,
        title: r.body?.title,
        fieldKeys: (r.body?.fields ?? []).map((f) => f.key),
        ruleCodes: (r.body?.rules ?? []).map((x) => x.code),
      });
    }
    const page = await anon("GET", "/f/relocation");
    s.steps.push({ step: "entry page", status: page.status, advertisesManifest: /rel="alternate" type="application\/json"/.test(page.text) });
    const list = await anon("GET", "/api/v1/forms/relocation/cases");
    s.steps.push({ step: "anonymous list my cases", status: list.status, code: list.body?.code ?? null });
    s.formVersion = s.steps[0].formVersion;
    trace.scenarios.S1_discovery_four_locales = s;
  }
  const fv = trace.scenarios.S1_discovery_four_locales.formVersion;

  async function newDraft(api = a) {
    const c = await api("POST", "/api/v1/forms/relocation/cases", { body: { formVersion: fv } });
    return c;
  }
  async function fill(api, caseId, version, fields) {
    return api("PATCH", `/api/v1/cases/${caseId}`, { body: { version, fields } });
  }
  async function upload(api, caseId, version, key, name, text) {
    return api("POST", `/api/v1/cases/${caseId}/attachments`, { multipart: { version, key, file: { name, buffer: syntheticPdf(text) } } });
  }
  async function submit(api, caseId, version) {
    const pc = await api("POST", `/api/v1/cases/${caseId}/prechecks`, { body: { version } });
    const out = { precheck: { status: pc.status, codes: codes(pc.body), passed: pc.body?.passed ?? pc.body?.ok ?? null } };
    if (pc.status !== 200) return out;
    const cf = await api("POST", `/api/v1/cases/${caseId}/confirmations`, { body: { version, precheckId: pc.body.precheckId } });
    out.confirmation = { status: cf.status, code: cf.body?.code ?? null, caseStatus: cf.body?.status ?? null };
    if (cf.status !== 201 && cf.status !== 200) return out;
    const ap = await api("POST", `/api/v1/confirmations/${confirmationId(cf.body)}/approve`, { body: { version: cf.body.version ?? version, approved: true } });
    out.approve = { status: ap.status, code: ap.body?.code ?? null, caseStatus: ap.body?.status ?? null, receipts: ap.body?.receipts?.length ?? null };
    return out;
  }
  const state = (r) => ({ status: r.status, code: r.body?.code ?? null, caseStatus: r.body?.status ?? null, version: r.body?.version ?? null, receipts: r.body?.receipts?.length ?? null });

  // S2 happy path with mismatch correction, staff correction limited to signedProof, second receipt, accepted
  let mainCaseId;
  {
    const s = { steps: [], states: [] };
    const c = await newDraft();
    mainCaseId = c.body.caseId;
    s.steps.push({ step: "create", ...state(c) });
    s.states.push(c.body.status);
    let v = c.body.version;
    const p = await fill(a, mainCaseId, v, FIELDS);
    s.steps.push({ step: "fill fields", ...state(p) });
    v = p.body.version;
    const u1 = await upload(a, mainCaseId, v, "leasePages", "lease-ZL-2846.pdf", "Lease Contract No: ZL-2846 Renter: Lin Xia");
    s.steps.push({ step: "upload leasePages", ...state(u1) });
    v = u1.body.version;
    const u2 = await upload(a, mainCaseId, v, "signedProof", "proof-ZL-1730.pdf", "Signed proof Contract No: ZL-1730 signed by both parties");
    s.steps.push({ step: "upload wrong signedProof", ...state(u2) });
    v = u2.body.version;
    const pc1 = await a("POST", `/api/v1/cases/${mainCaseId}/prechecks`, { body: { version: v } });
    s.steps.push({ step: "precheck mismatch", status: pc1.status, codes: codes(pc1.body), passed: pc1.body?.passed ?? null, issueKeys: (pc1.body?.issues ?? []).map((i) => i.key ?? i.fieldKey ?? i.keys).flat() });
    const cfBlocked = await a("POST", `/api/v1/cases/${mainCaseId}/confirmations`, { body: { version: v, precheckId: pc1.body?.precheckId } });
    s.steps.push({ step: "confirmation after failed precheck", status: cfBlocked.status, code: cfBlocked.body?.code ?? null });
    const u3 = await upload(a, mainCaseId, v, "signedProof", "proof-ZL-2846.pdf", "Signed proof Contract No: ZL-2846 signed by both parties");
    s.steps.push({ step: "replace signedProof", ...state(u3) });
    v = u3.body.version;
    const sub1 = await submit(a, mainCaseId, v);
    s.steps.push({ step: "submit round 1", ...sub1 });
    let d = await a("GET", `/api/v1/cases/${mainCaseId}`);
    s.states.push(d.body.status);
    s.steps.push({ step: "read after submit", ...state(d) });
    v = d.body.version;
    const corr = await rev("POST", `/api/v1/cases/${mainCaseId}/corrections`, { body: { version: v, keys: ["signedProof"], reason: "Signed page is blurred. Replace only the signed proof." } });
    s.steps.push({ step: "reviewer requests correction signedProof", ...state(corr) });
    d = await a("GET", `/api/v1/cases/${mainCaseId}`);
    s.states.push(d.body.status);
    s.correctionScope = d.body.correction?.keys ?? d.body.openCorrection?.keys ?? d.body.correctionKeys ?? null;
    s.correctionRaw = d.body.correction ?? d.body.openCorrection ?? null;
    v = d.body.version;
    const outside = await fill(a, mainCaseId, v, { address: "changed outside correction scope" });
    s.steps.push({ step: "applicant edits address outside scope", status: outside.status, code: outside.body?.code ?? null });
    d = await a("GET", `/api/v1/cases/${mainCaseId}`);
    s.addressAfterOutsideEdit = d.body.fields?.address ?? null;
    v = d.body.version;
    const u4 = await upload(a, mainCaseId, v, "signedProof", "proof-ZL-2846-clear.pdf", "Signed proof Contract No: ZL-2846 signed by both parties (clear)");
    s.steps.push({ step: "replace signedProof in correction", ...state(u4) });
    v = u4.body.version;
    const sub2 = await submit(a, mainCaseId, v);
    s.steps.push({ step: "submit round 2", ...sub2 });
    d = await a("GET", `/api/v1/cases/${mainCaseId}`);
    s.states.push(d.body.status);
    v = d.body.version;
    const rv = await rev("POST", `/api/v1/cases/${mainCaseId}/review`, { body: { version: v } });
    s.steps.push({ step: "reviewer accepts", ...state(rv) });
    d = await a("GET", `/api/v1/cases/${mainCaseId}`);
    s.states.push(d.body.status);
    s.finalReceipts = (d.body.receipts ?? []).map((r) => ({ version: r.version }));
    s.finalReceiptCount = (d.body.receipts ?? []).length;
    s.caseId = mainCaseId;
    trace.scenarios.S2_correction_loop = s;
  }

  // S3 isolation: another applicant cannot read the case
  {
    const r = await b("GET", `/api/v1/cases/${mainCaseId}`);
    trace.scenarios.S3_other_applicant_read = { status: r.status, code: r.body?.code ?? null, leaksCase: r.text.includes(mainCaseId) && r.status === 200 };
  }

  // S4 stale version conflict
  {
    const c = await newDraft();
    const id = c.body.caseId;
    const p1 = await fill(a, id, c.body.version, { renterName: "林夏" });
    const stale = await fill(a, id, c.body.version, { renterName: "林夏" });
    trace.scenarios.S4_stale_version = { first: state(p1), stale: { status: stale.status, code: stale.body?.code ?? null } };
  }

  // S5 idempotent create replay
  {
    const key = `af034-idem-${randomUUID()}`;
    const c1 = await a("POST", "/api/v1/forms/relocation/cases", { body: { formVersion: fv }, key });
    const c2 = await a("POST", "/api/v1/forms/relocation/cases", { body: { formVersion: fv }, key });
    trace.scenarios.S5_idempotent_replay = { first: c1.status, replay: c2.status, sameCase: c1.body?.caseId === c2.body?.caseId };
  }

  // S6 withdrawal
  {
    const c = await newDraft();
    const id = c.body.caseId;
    let v = c.body.version;
    v = (await fill(a, id, v, FIELDS)).body.version;
    v = (await upload(a, id, v, "leasePages", "lease-ZL-2846.pdf", "Lease Contract No: ZL-2846")).body.version;
    v = (await upload(a, id, v, "signedProof", "proof-ZL-2846.pdf", "Signed proof Contract No: ZL-2846 signed by both parties")).body.version;
    const sub = await submit(a, id, v);
    const d = await a("GET", `/api/v1/cases/${id}`);
    const w = await a("POST", `/api/v1/cases/${id}/withdraw`, { body: { version: d.body.version } });
    const after = await a("GET", `/api/v1/cases/${id}`);
    trace.scenarios.S6_withdraw = { submit: sub.approve ?? sub, withdraw: state(w), after: state(after) };
  }

  // S7 applicant cannot review; reviewer cannot create applicant case? record codes
  {
    const r = await a("POST", `/api/v1/cases/${mainCaseId}/review`, { body: { version: 1 } });
    const inbox = await a("GET", "/api/v1/staff/inbox");
    trace.scenarios.S7_role_boundary = { applicantReview: { status: r.status, code: r.body?.code ?? null }, applicantInbox: { status: inbox.status, code: inbox.body?.code ?? null } };
  }

  // S8 admin import: editor creates relocation template draft and reads it back in four locales
  {
    const slug = "relocation";
    const list = await editor("GET", "/api/v1/admin/forms");
    const detail = await editor("GET", `/api/v1/admin/forms/${slug}`);
    const locales = {};
    for (const lang of ["zh-CN", "en", "ja", "es"]) {
      const m = await anon("GET", `/api/v1/forms/${slug}/manifest`, { lang });
      locales[lang] = { status: m.status, title: m.body?.title, formVersion: m.body?.formVersion };
    }
    trace.scenarios.S8_admin_form_import = {
      listStatus: list.status,
      slugs: (list.body?.items ?? list.body?.forms ?? []).map((f) => f.slug).sort(),
      detailStatus: detail.status,
      publishedVersion: detail.body?.publishedVersion ?? detail.body?.formVersion ?? null,
      locales,
    };
  }

  // S9 channel endpoints answer on the same contract
  {
    const card = await anon("GET", "/.well-known/agent-card.json");
    const mcp = await fetch(origin + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const mcpBody = await mcp.json().catch(() => null);
    trace.scenarios.S9_channels = {
      agentCard: { status: card.status, protocolVersion: card.body?.protocolVersion ?? null, name: card.body?.name ?? null },
      mcpToolsListUnauthenticated: { status: mcp.status, code: mcpBody?.error?.code ?? mcpBody?.code ?? null, tools: (mcpBody?.result?.tools ?? []).map((t) => t.name).sort() },
    };
  }

  return trace;
}

/** Removes deployment-specific values: ids, timestamps, origins, request ids. */
export function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/^(correctionId|grantId|taskId|caseId|receiptId|precheckId|confirmationId|attachmentId|requestId|deployment|origin|createdAt|updatedAt|submittedAt|requestedAt|at)$/i.test(k)) continue;
      if (/At$/.test(k)) continue;
      out[k] = normalize(v);
    }
    return out;
  }
  if (typeof value === "string") {
    return value
      .replace(/\b(c|rcpt|receipt|pc|cf|att|req)_[A-Za-z0-9-]+/g, "<id>")
      .replace(/https?:\/\/127\.0\.0\.1:\d+/g, "<origin>")
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<time>");
  }
  return value;
}
