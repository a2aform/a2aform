// Repeated groups slice 3 (protocol E2E): MCP and A2A read group definitions (children, min/max),
// fill group answers as arrays of items, and return per-item precheck issues (groupKey[index].childKey)
// localized in zh-CN, en, ja, es. Agents never confirm or submit. Fictional data only.
import { expect, test } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { Api } from "../support/api";
import { requireReachable, requireTarget } from "../support/fixtures";

const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });
const LOCALES = ["zh-CN", "en", "ja", "es"] as const;
const GROUP_LABEL: Record<string, string> = { "zh-CN": "家庭成员", en: "Family members", ja: "家族メンバー", es: "Familiares" };
const NAME_LABEL: Record<string, string> = { "zh-CN": "姓名", en: "Name", ja: "氏名", es: "Nombre" };
const INVALID_VALUE: Record<string, string> = {
  "zh-CN": "这一条中的值无效。",
  en: "A value in this item is invalid.",
  ja: "この項目の値が無効です。",
  es: "Un valor de este elemento no es válido.",
};
const TOO_FEW: Record<string, string> = {
  "zh-CN": "该重复分组的条目数少于最少要求。",
  en: "This repeated group has fewer items than required.",
  ja: "この繰り返しグループの項目数が最小数未満です。",
  es: "Este grupo repetido tiene menos elementos de los requeridos.",
};

function deepFind(o: any, pred: (x: any) => boolean): any {
  if (!o || typeof o !== "object") return null;
  if (!Array.isArray(o) && pred(o)) return o;
  for (const v of Object.values(o)) {
    if (typeof v === "string" && v.trim().startsWith("{")) {
      try { const r = deepFind(JSON.parse(v), pred); if (r) return r; } catch { /* not json */ }
    }
    const r = deepFind(v, pred);
    if (r) return r;
  }
  return null;
}

test("repeated groups slice 3: MCP and A2A group read, fill and per-item precheck in four languages", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(180_000);
  const origin = requireTarget(testInfo);
  const probe = await playwright.request.newContext();
  await requireReachable(testInfo, probe, origin);
  await probe.dispose();

  const slug = ("e2e-group-s3-" + testInfo.project.name + "-" + Date.now().toString(36)).slice(0, 79);

  // Admin publishes a form with a repeated group
  const adminCtx = await browser.newContext({ baseURL: origin });
  const loginRes = await adminCtx.request.post(origin + "/auth/local-login", { data: { principalId: "ed_hr", tenantId: "t_qingyu" } });
  expect(loginRes.status()).toBe(200);
  const { csrfToken } = (await loginRes.json()) as { csrfToken: string };
  const csrfHeaders = { "x-csrf-token": csrfToken, origin, "content-type": "application/json" };
  expect((await adminCtx.request.post(origin + "/api/v1/admin/forms", { headers: { ...csrfHeaders, "idempotency-key": "s3-create-" + slug }, data: { slug, template: "blank" } })).status()).toBe(201);
  const draftRes = await adminCtx.request.get(origin + "/api/v1/admin/forms/" + slug);
  const { draft, draftRevision } = await draftRes.json();
  draft.visibility = "public";
  draft.title = LL("家庭成员登记", "Family members form", "家族情報登録", "Registro de familiares");
  draft.recipient = LL("人事部", "HR Department", "人事部", "Recursos Humanos");
  draft.purpose = LL("登记直系亲属信息", "Register family members", "家族情報を登録します", "Registrar familiares");
  draft.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  draft.fields = [
    { key: "applicantName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("申请人姓名", "Applicant name", "申請者氏名", "Nombre del solicitante") },
    {
      key: "members",
      type: "group",
      required: true,
      webOnly: false,
      minItems: 1,
      maxItems: 3,
      label: LL("家庭成员", "Family members", "家族メンバー", "Familiares"),
      fields: [
        { key: "name", type: "text", required: true, webOnly: false, label: LL("姓名", "Name", "氏名", "Nombre") },
        { key: "birthDate", type: "date", required: true, webOnly: false, label: LL("出生日期", "Birth date", "生年月日", "Fecha de nacimiento") },
        { key: "age", type: "number", required: false, webOnly: false, label: LL("年龄", "Age", "年齢", "Edad") },
      ],
    },
  ];
  draft.rules = [];
  const saveRes = await adminCtx.request.patch(origin + "/api/v1/admin/forms/" + slug, { headers: { ...csrfHeaders, "idempotency-key": "s3-save-" + slug }, data: { draftRevision, draft } });
  expect(saveRes.status(), await saveRes.text()).toBe(200);
  const saved = await saveRes.json();
  const pubRes = await adminCtx.request.post(origin + "/api/v1/admin/forms/" + slug + "/publish", { headers: { ...csrfHeaders, "idempotency-key": "s3-pub-" + slug }, data: { draftRevision: saved.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
  expect(pubRes.status(), await pubRes.text()).toBe(200);
  const formVersion = (await pubRes.json()).formVersion as number;
  await adminCtx.close();

  // Delegated agent token for this form
  const appCtx = await playwright.request.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
  const app = new Api(appCtx, origin);
  const agent = new Api(await playwright.request.newContext(), origin);
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const redirectUri = "https://client.example.test/callback";
  const authRes = await app.call("POST", "/oauth/authorize", {
    headers: csrfHeadersFor("applicantA", origin),
    body: { clientId: "client_generic_forms", formId: "form_" + slug, formSlug: slug, scopes: ["form.read", "case.read", "case.write"], codeChallenge: challenge, codeChallengeMethod: "S256", redirectUri },
  });
  expect(authRes.status, JSON.stringify(authRes.body)).toBe(201);
  const tok = await agent.call("POST", "/oauth/token", { body: { grantType: "authorization_code", code: authRes.body.code, clientId: "client_generic_forms", codeVerifier: verifier, redirectUri } });
  expect(tok.status, JSON.stringify(tok.body)).toBe(200);
  const bearer = { Authorization: "Bearer " + tok.body.access_token };

  let rpcId = 0;
  const mcp = async (name: string, args: Record<string, unknown>) => {
    const res = await agent.call("POST", "/mcp", {
      headers: { ...bearer, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: { jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const mcpOk = async (name: string, args: Record<string, unknown>) => {
    const body = await mcp(name, args);
    expect(body.result?.isError, JSON.stringify(body)).toBeFalsy();
    return body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
  };
  const a2a = async (data: Record<string, unknown>) => {
    const res = await agent.call("POST", "/a2a", {
      headers: { ...bearer, "Content-Type": "application/json", "A2A-Version": "1.0" },
      body: { jsonrpc: "2.0", id: "s3-" + ++rpcId, method: "message/send", params: { message: { messageId: "s3-msg-" + Date.now() + "-" + rpcId, role: "user", parts: [{ kind: "data", data: { profile: "a2a-form/0.1", ...data } }] } } },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const version = async (caseId: string) => (await app.getCase(caseId)).body.version as number;

  const checkManifest = (manifest: any, lang: string, channel: string) => {
    const g = manifest.fields.find((f: any) => f.key === "members");
    expect(g, channel + " group " + lang).toBeTruthy();
    expect(g.type).toBe("group");
    expect(g.label, channel + " group label " + lang).toBe(GROUP_LABEL[lang]);
    expect(g.minItems).toBe(1);
    expect(g.maxItems).toBe(3);
    expect(g.fields.map((c: any) => c.key)).toEqual(["name", "birthDate", "age"]);
    expect(g.fields[0].label, channel + " child label " + lang).toBe(NAME_LABEL[lang]);
  };

  // 1. Read: group definitions in four languages over MCP and A2A
  for (const lang of LOCALES) {
    checkManifest((await mcpOk("get_form", { formUrl: origin + "/f/" + slug, locale: lang })).manifest, lang, "MCP");
    const a = await a2a({ action: "get_form", formUrl: origin + "/f/" + slug, locale: lang });
    const data = deepFind(a, (x) => x.manifest && Array.isArray(x.manifest.fields));
    expect(data, "A2A get_form " + JSON.stringify(a).slice(0, 500)).toBeTruthy();
    checkManifest(data.manifest, lang, "A2A");
  }

  // 2. MCP fill with an array of items, per-item precheck issues localized
  const createdMcp = (await mcpOk("create_case", { formUrl: origin + "/f/" + slug, formVersion, intentId: "s3-cr-" + slug })).case;
  const mcpCase: string = createdMcp.caseId;
  for (const lang of LOCALES) {
    const pc = (await mcpOk("precheck_case", { caseId: mcpCase, version: await version(mcpCase), locale: lang, intentId: "s3-e-" + lang + "-" + slug })).precheck;
    const issue = pc.issues.find((i: any) => i.key === "members");
    expect(issue?.code, lang).toBe("TOO_FEW_ITEMS");
    expect(issue.message, "TOO_FEW_ITEMS " + lang).toBe(TOO_FEW[lang]);
  }
  const patchedMcp = (await mcpOk("patch_case", {
    caseId: mcpCase,
    version: await version(mcpCase),
    intentId: "s3-pt-" + slug,
    fields: { applicantName: "林夏", members: [
      { name: "林先生", birthDate: "1990-01-01", age: 36 },
      { name: "林小夏", birthDate: "2018-02-02", age: "seven" },
    ] },
  })).case;
  expect(patchedMcp.fields.members).toHaveLength(2);
  for (const lang of LOCALES) {
    const pc = (await mcpOk("precheck_case", { caseId: mcpCase, version: await version(mcpCase), locale: lang, intentId: "s3-b-" + lang + "-" + slug })).precheck;
    expect(pc.passed).toBe(false);
    const issue = pc.issues.find((i: any) => i.key === "members[1].age");
    expect(issue?.code, lang + " " + JSON.stringify(pc.issues)).toBe("INVALID_VALUE");
    expect(issue.message, "INVALID_VALUE " + lang).toBe(INVALID_VALUE[lang]);
  }
  await mcpOk("patch_case", {
    caseId: mcpCase,
    version: await version(mcpCase),
    intentId: "s3-fix-" + slug,
    fields: { members: [
      { name: "林先生", birthDate: "1990-01-01", age: 36 },
      { name: "林小夏", birthDate: "2018-02-02", age: 8 },
    ] },
  });
  const gotMcp = (await mcpOk("get_case", { caseId: mcpCase, locale: "en" })).case;
  expect(gotMcp.fields.members[1]).toEqual({ name: "林小夏", birthDate: "2018-02-02", age: 8 });
  const okMcp = (await mcpOk("precheck_case", { caseId: mcpCase, version: await version(mcpCase), locale: "ja", intentId: "s3-ok-" + slug })).precheck;
  expect(okMcp.passed, JSON.stringify(okMcp.issues)).toBe(true);
  await mcpOk("request_confirmation", { caseId: mcpCase, version: await version(mcpCase), precheckId: okMcp.precheckId, intentId: "s3-cf-" + slug });
  let webView = (await app.getCase(mcpCase)).body;
  expect(webView.status, "MCP request_confirmation does not submit").toBe("AWAITING_CONFIRMATION");
  expect(webView.receipts).toHaveLength(0);

  // 3. A2A fill with an array of items, per-item precheck issues localized
  const createdA2a = await app.createCase(slug, formVersion);
  expect(createdA2a.status, JSON.stringify(createdA2a.body)).toBe(201);
  const a2aCase: string = createdA2a.body.caseId;
  await a2a({ action: "patch_case", caseId: a2aCase, version: await version(a2aCase), fields: { applicantName: "Lin Xia", members: [
    { name: "Alex", birthDate: "1991-03-15" },
    { name: "", birthDate: "2019-13-40" },
  ] } });
  webView = (await app.getCase(a2aCase)).body;
  expect(webView.fields.members).toHaveLength(2);
  for (const lang of LOCALES) {
    const r = await a2a({ action: "precheck_case", caseId: a2aCase, version: await version(a2aCase), locale: lang });
    const pc = deepFind(r, (x) => x.precheck && Array.isArray(x.precheck.issues))?.precheck;
    expect(pc, "A2A precheck " + JSON.stringify(r).slice(0, 600)).toBeTruthy();
    expect(pc.passed).toBe(false);
    const missing = pc.issues.find((i: any) => i.key === "members[1].name");
    const badDate = pc.issues.find((i: any) => i.key === "members[1].birthDate");
    expect(missing?.code, lang + " " + JSON.stringify(pc.issues)).toBe("MISSING");
    expect(badDate?.code, lang + " " + JSON.stringify(pc.issues)).toBe("INVALID_DATE");
    if (lang !== "en") {
      expect(missing.message).not.toMatch(/^(Please|Required)/);
      expect(badDate.message).not.toMatch(/^Date must/);
    }
  }
  const readA2a = await a2a({ action: "get_case", caseId: a2aCase, locale: "es" });
  const rec = deepFind(readA2a, (x) => x.case && x.case.caseId === a2aCase)?.case;
  expect(rec?.fields?.members, JSON.stringify(readA2a).slice(0, 600)).toHaveLength(2);

  // 4. Agents still cannot submit
  const submit = await mcp("approveAndSubmit", { caseId: mcpCase });
  expect(Boolean(submit.error) || Boolean(submit.result?.isError), JSON.stringify(submit).slice(0, 300)).toBe(true);
  const submitA2aRes = await agent.call("POST", "/a2a", {
    headers: { ...bearer, "Content-Type": "application/json", "A2A-Version": "1.0" },
    body: { jsonrpc: "2.0", id: "s3-submit", method: "message/send", params: { message: { messageId: "s3-submit-" + Date.now(), role: "user", parts: [{ kind: "data", data: { profile: "a2a-form/0.1", action: "approveAndSubmit", caseId: a2aCase } }] } } },
  });
  const submitA2a = submitA2aRes.body;
  expect(JSON.stringify(submitA2a), "A2A approveAndSubmit rejected").toContain("AGENT_CONFIRMATION_FORBIDDEN");
  webView = (await app.getCase(mcpCase)).body;
  expect(webView.status).toBe("AWAITING_CONFIRMATION");
  expect(webView.receipts).toHaveLength(0);
  expect((await app.getCase(a2aCase)).body.status).toBe("DRAFT");
  await appCtx.dispose();
});
