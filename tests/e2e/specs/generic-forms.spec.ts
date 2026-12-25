import { expect, test } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { Api, confirmationIdFrom } from "../support/api";
import { requireTarget } from "../support/fixtures";
import {
  expenseClaimSample,
  governmentServiceSample,
  supplierOnboardingSample,
} from "../../../packages/forms/src/samples.ts";
import type { FormDraft } from "../../../packages/forms/src/model.ts";

// Generic multi-form support: three fictional forms that are structurally different from the
// relocation form, each created by an editor from the blank template, published, then taken
// through create, fill, upload, precheck with a deliberate mismatch, fix, applicant confirmation,
// receipt, reviewer correction and a second receipt. Agents (MCP / A2A) may prepare a case and
// request confirmation, but never confirm or submit.

function pdfWithText(text: string): Buffer {
  const safe = text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
  const stream = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
  return Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n` +
      `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n` +
      `3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n` +
      `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n%%EOF\n`,
    "utf8",
  );
}

interface Sample {
  name: string;
  make: (slug: string) => FormDraft;
  channel: "web" | "mcp" | "a2a";
  fields: Record<string, string | number | boolean>;
  badField?: { key: string; value: string; code: string };
  attachmentKey: string;
  goodDoc: string;
  wrongDoc: string;
  docLabel: string;
  correctionKey: string;
  correctionValue?: string | number;
}

const SAMPLES: Sample[] = [
  {
    name: "supplier-onboarding",
    make: supplierOnboardingSample,
    channel: "web",
    fields: {
      companyName: "青屿示例供应链有限公司",
      contactEmail: "contact@supplier.example",
      contactPhone: "+86 10 5555 0100",
      creditCode: "91310000MA1FL0XY2B",
      employeeCount: 120,
      supplierType: "manufacturer",
      licenseNo: "BL-5521",
    },
    badField: { key: "contactEmail", value: "contact-at-supplier", code: "INVALID_EMAIL" },
    attachmentKey: "businessLicense",
    goodDoc: "BL-5521",
    wrongDoc: "BL-4410",
    docLabel: "Business license number",
    correctionKey: "contactPhone",
    correctionValue: "+86 10 5555 0199",
  },
  {
    name: "gov-service",
    make: governmentServiceSample,
    channel: "mcp",
    fields: {
      applicantName: "林夏",
      idNumber: "E12345678",
      residenceAddress: "青屿市松月路18号302室",
      purposeNote: "办理子女入学登记",
      residenceFrom: "2024-03-01",
      applicationDate: "2026-12-01",
      householdSize: 3,
      certificateNo: "RR-7788",
    },
    badField: { key: "idNumber", value: "!!", code: "INVALID_ID_NUMBER" },
    attachmentKey: "residenceProof",
    goodDoc: "RR-7788",
    wrongDoc: "RR-1102",
    docLabel: "Registration No",
    correctionKey: "residenceAddress",
    correctionValue: "青屿市松月路18号303室",
  },
  {
    name: "expense-claim",
    make: expenseClaimSample,
    channel: "a2a",
    fields: { claimTitle: "出差交通费", invoiceNo: "FP-20481", invoiceAmount: 860, claimAmount: 800 },
    badField: { key: "claimAmount", value: "900", code: "FIELD_MISMATCH" },
    attachmentKey: "invoiceFile",
    goodDoc: "FP-20481",
    wrongDoc: "FP-10001",
    docLabel: "Invoice No",
    correctionKey: "invoiceFile",
  },
];

async function publishSample(ed: Api, edCsrf: Record<string, string>, s: Sample, slug: string) {
  const created = await ed.call("POST", "/api/v1/admin/forms", { headers: edCsrf, body: { template: "blank", slug } });
  expect(created.status, `create ${slug}`).toBe(201);
  const draftRes = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
  const draft = { ...s.make(slug), reviewGroup: { defaultReviewerId: "r_hr1", specialistId: "sp_hr" } };
  const saved = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, {
    headers: edCsrf,
    body: { draftRevision: draftRes.body.draftRevision, draft },
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  expect((saved.body.issues ?? []).filter((i: { severity: string }) => i.severity === "error")).toEqual([]);
  const preview = await ed.call("POST", `/api/v1/admin/forms/${slug}/preview`, { headers: edCsrf, body: { draftRevision: saved.body.draftRevision } });
  expect(preview.status).toBe(200);
  const published = await ed.call("POST", `/api/v1/admin/forms/${slug}/publish`, {
    headers: edCsrf,
    body: { draftRevision: saved.body.draftRevision, channels: { web: true, mcp: true, a2a: true } },
  });
  expect(published.status, JSON.stringify(published.body)).toBe(200);
  return published.body.formVersion as number;
}

async function agentToken(app: Api, agent: Api, origin: string, slug: string): Promise<Record<string, string>> {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const redirectUri = "https://client.example.test/callback";
  const authRes = await app.call("POST", "/oauth/authorize", {
    headers: csrfHeadersFor("applicantA", origin),
    body: { clientId: "client_generic_forms", formId: "form_" + slug, formSlug: slug, scopes: ["form.read", "case.read", "case.write"], codeChallenge: challenge, codeChallengeMethod: "S256", redirectUri },
  });
  expect(authRes.status, JSON.stringify(authRes.body)).toBe(201);
  const tok = await agent.call("POST", "/oauth/token", {
    body: { grantType: "authorization_code", code: authRes.body.code, clientId: "client_generic_forms", codeVerifier: verifier, redirectUri },
  });
  expect(tok.status, JSON.stringify(tok.body)).toBe(200);
  return { Authorization: `Bearer ${tok.body.access_token}` };
}

test.describe("Generic multi-form support (fictional sample forms)", () => {
  for (const s of SAMPLES) {
    test(`${s.name} via ${s.channel}: create, fill, mismatch, fix, confirm, receipt, correction, second receipt`, async ({ playwright }, testInfo) => {
      const origin = requireTarget(testInfo);
      const edCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "editor") });
      const appCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
      const revCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerA1") });
      const agent = new Api(await playwright.request.newContext(), origin);
      const ed = new Api(edCtx, origin);
      const app = new Api(appCtx, origin);
      const rev = new Api(revCtx, origin);
      const edCsrf = csrfHeadersFor("editor", origin);
      const appCsrf = csrfHeadersFor("applicantA", origin);
      const revCsrf = csrfHeadersFor("reviewerA1", origin);
      const slug = `${s.name}-${testInfo.project.name}-${Date.now().toString(36)}`.slice(0, 79);
      try {
        const fv = await publishSample(ed, edCsrf, s, slug);

        // Manifest exposes the configured generic rules to agents
        for (const lang of ["zh-CN", "en", "ja", "es"]) {
          const m = await app.manifest(slug, lang);
          expect(m.status).toBe(200);
          const ops = (m.body.rules ?? []).map((r: { op: string }) => r.op);
          for (const r of s.make(slug).rules) expect(ops).toContain(r.op);
        }

        // Channel abstraction: web uses the applicant session, MCP/A2A use a delegated agent token.
        let bearer: Record<string, string> = {};
        if (s.channel !== "web") bearer = await agentToken(app, agent, origin, slug);
        let rpcId = 0;
        const a2a = async (data: Record<string, unknown>) => {
          const res = await agent.call("POST", "/a2a", {
            headers: { ...bearer, "Content-Type": "application/json", "A2A-Version": "1.0" },
            body: { jsonrpc: "2.0", id: `gf-${++rpcId}`, method: "message/send", params: { message: { messageId: `gf-msg-${Date.now()}-${rpcId}-${Math.random().toString(36).slice(2, 6)}`, role: "user", parts: [{ kind: "data", data: { profile: "a2a-form/0.1", ...data } }] } } },
          });
          return res;
        };
        void a2a;

        const a2aCall = async (data: Record<string, unknown>) => {
          const res = await a2a(data);
          expect(res.status, JSON.stringify(res.body)).toBe(200);
          expect(res.body.error, JSON.stringify(res.body)).toBeFalsy();
          const task = res.body.result?.task ?? res.body.result;
          const state = String(task?.status?.state ?? "");
          expect(state.toUpperCase(), JSON.stringify(res.body)).not.toContain("FAIL");
          return task;
        };
        let caseId: string;
        let version: number;
        if (s.channel === "a2a") {
          const task = await a2aCall({ action: "create_case", formUrl: `${origin}/f/${slug}`, formVersion: fv });
          const text = JSON.stringify(task);
          const m = /"caseId":"([^"]+)"/.exec(text);
          expect(m, text).toBeTruthy();
          caseId = m![1]!;
          version = (await app.getCase(caseId)).body.version;
        } else {
          const created = await app.createCase(slug, fv);
          expect(created.status, JSON.stringify(created.body)).toBe(201);
          caseId = created.body.caseId;
          version = created.body.version;
        }

        const patch = async (fields: Record<string, unknown>) => {
          if (s.channel === "a2a") {
            await a2aCall({ action: "patch_case", caseId, version, fields });
          } else if (s.channel === "mcp") {
            const res = await agent.call("POST", "/mcp", {
              headers: { ...bearer, "Content-Type": "application/json" },
              body: { jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name: "patch_case", arguments: { caseId, version, fields, intentId: `gf-pt-${Date.now()}-${rpcId}` } } },
            });
            expect(res.status, JSON.stringify(res.body)).toBe(200);
            expect(res.body.result?.isError, JSON.stringify(res.body)).toBeFalsy();
          } else {
            const res = await app.patchCase(caseId, { version, fields });
            expect(res.status, JSON.stringify(res.body)).toBe(200);
          }
          version = (await app.getCase(caseId)).body.version;
        };
        const upload = async (doc: string) => {
          const buf = pdfWithText(`${s.docLabel}: ${doc}`);
          if (s.channel === "a2a") {
            await a2aCall({ action: "upload_attachment", caseId, version, attachment: { key: s.attachmentKey, fileName: `doc-${doc}.pdf`, mediaType: "application/pdf", contentBase64: buf.toString("base64") } });
          } else if (s.channel === "mcp") {
            const res = await agent.call("POST", "/mcp", {
              headers: { ...bearer, "Content-Type": "application/json" },
              body: { jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name: "upload_attachment", arguments: { caseId, version, key: s.attachmentKey, fileName: `doc-${doc}.pdf`, mediaType: "application/pdf", contentBase64: buf.toString("base64"), intentId: `gf-up-${Date.now()}-${rpcId}` } } },
            });
            expect(res.status, JSON.stringify(res.body)).toBe(200);
            expect(res.body.result?.isError, JSON.stringify(res.body)).toBeFalsy();
          } else {
            const res = await app.call("POST", `/api/v1/cases/${caseId}/attachments`, {
              multipart: { version: String(version), key: s.attachmentKey, file: { name: `doc-${doc}.pdf`, mimeType: "application/pdf", buffer: buf } },
            });
            expect(res.status, JSON.stringify(res.body)).toBe(200);
          }
          version = (await app.getCase(caseId)).body.version;
        };
        const precheck = async (lang = "zh-CN") => {
          if (s.channel === "a2a") {
            await a2aCall({ action: "precheck_case", caseId, version });
            const latest = await app.call("GET", `/api/v1/cases/${caseId}`, { lang });
            version = latest.body.version;
            // A2A precheck result is read back through the applicant's own precheck record view
            const res = await app.precheck(caseId, version, lang);
            expect(res.status, JSON.stringify(res.body)).toBe(200);
            version = (await app.getCase(caseId)).body.version;
            return res.body;
          } else if (s.channel === "mcp") {
            const res = await agent.call("POST", "/mcp", {
              headers: { ...bearer, "Content-Type": "application/json", "Accept-Language": lang },
              body: { jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name: "precheck_case", arguments: { caseId, version, intentId: `gf-pc-${Date.now()}-${rpcId}` } } },
            });
            expect(res.status, JSON.stringify(res.body)).toBe(200);
            version = (await app.getCase(caseId)).body.version;
            return res.body.result.structuredContent.precheck;
          }
          const res = await app.precheck(caseId, version, lang);
          expect(res.status, JSON.stringify(res.body)).toBe(200);
          version = (await app.getCase(caseId)).body.version;
          return res.body;
        };

        await patch(s.fields);
        await upload(s.wrongDoc);

        // Deliberate mismatch: attachment content does not match the entered number
        const bad = await precheck("en");
        expect(bad.passed, JSON.stringify(bad)).toBe(false);
        const mismatch = bad.issues.find((i: { key: string }) => i.key === s.attachmentKey);
        expect(mismatch?.code, JSON.stringify(bad)).toBe("ATTACHMENT_CONTENT_MISMATCH");
        expect(mismatch.message).toMatch(/does not match/);

        // Field-level rule violation as well
        if (s.badField) {
          await patch({ [s.badField.key]: s.badField.key === "claimAmount" ? Number(s.badField.value) : s.badField.value });
          const bad2 = await precheck("ja");
          const issue = bad2.issues.find((i: { code: string }) => i.code === s.badField!.code);
          expect(issue, JSON.stringify(bad2)).toBeTruthy();
          expect(issue.message, "Japanese message").toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);
          await patch({ [s.badField.key]: s.fields[s.badField.key] });
        }

        // Fix: replace only the attachment
        await upload(s.goodDoc);
        const good = await precheck("es");
        expect(good.issues.filter((i: { severity: string }) => i.severity === "BLOCKING"), JSON.stringify(good)).toEqual([]);
        expect(good.passed).toBe(true);

        // Agent may request confirmation but cannot approve
        let confirmationId: string;
        if (s.channel === "mcp") {
          const res = await agent.call("POST", "/mcp", {
            headers: { ...bearer, "Content-Type": "application/json" },
            body: { jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name: "request_confirmation", arguments: { caseId, version, precheckId: good.precheckId, intentId: `gf-cf-${Date.now()}-${rpcId}` } } },
          });
          expect(res.status).toBe(200);
          const conf = res.body.result.structuredContent;
          confirmationId = confirmationIdFrom(conf.confirmationUrl ?? conf.confirmation?.confirmationUrl);
        } else {
          const conf = await app.requestConfirmation(caseId, version, good.precheckId);
          expect(conf.status, JSON.stringify(conf.body)).toBe(201);
          confirmationId = confirmationIdFrom(conf.body.confirmationUrl);
        }
        version = (await app.getCase(caseId)).body.version;
        if (s.channel !== "web") {
          const agentApprove = await agent.call("POST", `/api/v1/confirmations/${confirmationId}/approve`, { headers: bearer, body: { version, approved: true } });
          expect([401, 403]).toContain(agentApprove.status);
          expect((await app.getCase(caseId)).body.status).toBe("AWAITING_CONFIRMATION");
        }

        // Applicant confirms personally
        const approve = await app.call("POST", `/api/v1/confirmations/${confirmationId}/approve`, { headers: appCsrf, body: { version, approved: true } });
        expect(approve.status, JSON.stringify(approve.body)).toBe(200);
        let view = (await app.getCase(caseId)).body;
        expect(view.status).toBe("SUBMITTED");
        expect(view.receipts).toHaveLength(1);
        const firstReceipt = view.receipts[0].receiptId;

        // Reviewer requests a correction
        const corr = await rev.call("POST", `/api/v1/cases/${caseId}/corrections`, {
          headers: revCsrf,
          body: { version: view.version, keys: [s.correctionKey], reason: "Please update this item (fictional test)." },
        });
        expect(corr.status, JSON.stringify(corr.body)).toBe(201);
        view = (await app.getCase(caseId)).body;
        expect(view.status).toBe("NEEDS_INFO");
        version = view.version;
        if (s.correctionValue !== undefined) await patch({ [s.correctionKey]: s.correctionValue });
        else await upload(s.goodDoc.replace(/\d+$/, (d) => d));
        const re = await precheck();
        expect(re.passed, JSON.stringify(re)).toBe(true);
        const conf2 = await app.requestConfirmation(caseId, version, re.precheckId);
        expect(conf2.status, JSON.stringify(conf2.body)).toBe(201);
        const cid2 = confirmationIdFrom(conf2.body.confirmationUrl);
        version = (await app.getCase(caseId)).body.version;
        const approve2 = await app.call("POST", `/api/v1/confirmations/${cid2}/approve`, { headers: appCsrf, body: { version, approved: true } });
        expect(approve2.status, JSON.stringify(approve2.body)).toBe(200);
        view = (await app.getCase(caseId)).body;
        expect(view.status).toBe("SUBMITTED");
        expect(view.receipts).toHaveLength(2);
        expect(view.receipts.map((r: { receiptId: string }) => r.receiptId)).toContain(firstReceipt);
      } finally {
        await edCtx.dispose();
        await appCtx.dispose();
        await revCtx.dispose();
      }
    });
  }

  test("admin configures generic rules on a blank form through the editor page and previews them", async ({ browser }, testInfo) => {
    const origin = requireTarget(testInfo);
    const edCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "editor") });
    const page = await edCtx.newPage();
    const ed = new Api(edCtx.request, origin);
    const slug = `blank-rules-${testInfo.project.name}-${Date.now().toString(36)}`;
    try {
      const created = await ed.call("POST", "/api/v1/admin/forms", { headers: csrfHeadersFor("editor", origin), body: { template: "blank", slug } });
      expect(created.status).toBe(201);
      // The server-rendered editor is the admin editing surface (the SPA lists forms only).
      await page.goto(`/staff/forms/${slug}`);
      const draftRes = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
      const draft = structuredClone(draftRes.body.draft);
      draft.fields = [
        { key: "contactEmail", type: "text", required: true, webOnly: false, label: { "zh-CN": "联系邮箱", en: "Contact email", ja: "連絡用メール", es: "Correo de contacto" } },
        { key: "amount", type: "number", required: true, webOnly: false, label: { "zh-CN": "金额", en: "Amount", ja: "金額", es: "Importe" } },
      ];
      draft.rules = [
        { op: "format", keys: ["contactEmail"], code: "INVALID_EMAIL", format: "email" },
        { op: "numericRange", keys: ["amount"], code: "OUT_OF_RANGE", min: 1, max: 100 },
      ];
      draft.title = { "zh-CN": "空白表单", en: "Blank form", ja: "空白フォーム", es: "Formulario en blanco" };
      const saved = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, { headers: csrfHeadersFor("editor", origin), body: { draftRevision: draftRes.body.draftRevision, draft } });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      const back = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
      expect(back.body.draft.rules).toEqual(draft.rules);

      // Unsafe pattern is rejected by definition validation
      const unsafe = structuredClone(back.body.draft);
      unsafe.rules.push({ op: "pattern", keys: ["contactEmail"], code: "PATTERN_MISMATCH", pattern: "(a+)+" });
      const bad = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, { headers: csrfHeadersFor("editor", origin), body: { draftRevision: back.body.draftRevision, draft: unsafe } });
      const badDraft = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
      const issues = bad.status === 200 ? badDraft.body.issues : bad.body.issues;
      expect(JSON.stringify(issues)).toContain("RULE_PATTERN_UNSAFE");

      const preview = await ed.call("POST", `/api/v1/admin/forms/${slug}/preview`, { headers: csrfHeadersFor("editor", origin), body: {} });
      expect(preview.status).toBe(200);
      expect(preview.body.sideEffects).toBe(false);
      const rules = preview.body.scenarios[0].manifest.rules.map((r: { op: string }) => r.op);
      expect(rules).toContain("format");
    } finally {
      await edCtx.close();
    }
  });
});

