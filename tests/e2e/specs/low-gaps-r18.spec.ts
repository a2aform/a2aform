import { expect, test } from "@playwright/test";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { Api } from "../support/api";
import { requireReachable, requireTarget } from "../support/fixtures";
import { supplierOnboardingSample } from "../../../packages/forms/src/samples.ts";
import type { FormDraft } from "../../../packages/forms/src/model.ts";
import { fillField } from "../support/fill";

// Round 18 low-severity gaps (fictional data only):
// 1. A reopened confirmation link after submission shows the round of that submission
//    (initial link: "initial submission"; correction link: correction round 2) and says the link
//    was already used, not that it expired.
// 2. The staff console does not scroll sideways at 390 px in any of the four languages.
// 3. The admin editor shows built-in relocation rules and rule codes with localized labels.

const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

function loan(slug: string): FormDraft {
  const d = supplierOnboardingSample(slug);
  d.title = LL("设备借用申请", "Equipment loan request", "備品貸出申請", "Solicitud de préstamo de equipo");
  d.recipient = LL("青屿图书馆设备部", "Qingyu Library Equipment Desk", "青嶼図書館備品窓口", "Mostrador de equipos de la Biblioteca Qingyu");
  d.purpose = LL("登记并审核设备借用申请", "Register and review equipment loan requests", "備品の貸出申請を登録し審査します", "Registrar y revisar solicitudes de préstamo de equipo");
  d.fields = [
    { key: "borrowerName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("借用人姓名", "Borrower name", "借用者氏名", "Nombre del prestatario") },
    { key: "agreeTerms", type: "boolean", required: true, webOnly: false, pasteAllowed: false, label: LL("同意借用须知", "I agree to the loan terms", "貸出規約に同意する", "Acepto las condiciones del préstamo") },
  ];
  d.rules = [];
  return d;
}

const INITIAL: Record<string, string> = { "zh-CN": "首次提交", en: "Initial submission", ja: "初回提出", es: "Envío inicial" };
const ROUND2: Record<string, string> = { "zh-CN": "第 2 轮补件提交", en: "Correction submission #2", ja: "追加提出（第2回）", es: "Envío de subsanación n.º 2" };
const ROUND3: Record<string, RegExp> = { "zh-CN": /第 3 轮/, en: /#3/, ja: /第3回/, es: /n\.º 3/ };
const USED: Record<string, string> = {
  "zh-CN": "此确认链接已用于提交",
  en: "already used to submit",
  ja: "すでに提出に使用された",
  es: "ya se usó para enviar",
};
const EXPIRED: Record<string, string> = { "zh-CN": "确认链接已过期", en: "has expired", ja: "期限が切れました", es: "ha caducado" };

test.describe("Low-severity gaps (round 18)", () => {
  test("reopened confirmation links show their own submission round and a used-link notice", async ({ browser, playwright }, testInfo) => {
    test.setTimeout(240_000);
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    const slug = `lg18-loan-${testInfo.project.name}-${Date.now().toString(36)}`.slice(0, 79);
    const edCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "editor") });
    const ed = new Api(edCtx, origin);
    const csrf = csrfHeadersFor("editor", origin);
    expect((await ed.call("POST", "/api/v1/admin/forms", { headers: csrf, body: { template: "blank", slug } })).status).toBe(201);
    const cur = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
    const saved = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, { headers: csrf, body: { draftRevision: cur.body.draftRevision, draft: { ...loan(slug), reviewGroup: { defaultReviewerId: "r_hr1", specialistId: "sp_hr" } } } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await ed.call("POST", `/api/v1/admin/forms/${slug}/publish`, { headers: csrf, body: { draftRevision: saved.body.draftRevision, channels: { web: true, mcp: true, a2a: true } } })).status).toBe(200);
    await edCtx.dispose();

    const appCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
    const page = await appCtx.newPage();
    await page.goto(`/f/${slug}?lang=zh-CN`);
    await page.getByTestId("start-case").click();
    await page.waitForURL(/caseId=/);
    const caseId = new URL(page.url()).searchParams.get("caseId") ?? "";
    await fillField(page.getByTestId("field-borrowerName"), "林夏");
    await page.getByTestId("field-agreeTerms").check();
    await page.getByTestId("save-draft").click();
    await page.getByTestId("precheck").click();
    await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0);
    await page.getByTestId("request-confirmation").click();
    await page.waitForURL(/\/confirm\//);
    const c1 = new URL(page.url()).pathname;
    await expect(page.locator("main")).toContainText(INITIAL["zh-CN"]!);
    await page.getByTestId("confirm-submit").click();
    await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(1);

    // Reviewer asks for a correction; applicant resubmits.
    const rvCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1") });
    const rv = await rvCtx.newPage();
    await rv.goto(`/staff/cases/${caseId}`);
    await rv.getByTestId("staff-correction-key-borrowerName").check();
    await fillField(rv.getByTestId("staff-correction-reason"), "请核对姓名（虚构测试）。");
    await rv.getByTestId("staff-request-correction").click();
    await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "NEEDS_INFO");
    await rvCtx.close();

    await page.goto(`/f/${slug}?lang=zh-CN`);
    await page.getByTestId(`resume-case-${caseId}`).click();
    const nameField = page.getByTestId("field-borrowerName");
    if (await nameField.count()) await fillField(nameField, "林夏（已核对）");
    else await fillField(page.locator("#cor-borrowerName"), "林夏（已核对）");
    const save = page.getByTestId("save-draft");
    if (await save.count()) await save.click();
    await page.getByTestId("precheck").click();
    await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0);
    await page.getByTestId("request-confirmation").click();
    await page.waitForURL(/\/confirm\//);
    const c2 = new URL(page.url()).pathname;
    await expect(page.locator("main")).toContainText(ROUND2["zh-CN"]!);
    await page.getByTestId("confirm-submit").click();
    await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(2);

    for (const lang of ["zh-CN", "en", "ja", "es"]) {
      await page.goto(`${c1}?lang=${lang}`);
      await expect(page.locator("main")).toContainText(USED[lang]!);
      await expect(page.locator("main")).toContainText(INITIAL[lang]!);
      await expect(page.locator("main")).not.toContainText(ROUND2[lang]!);
      await expect(page.locator("main")).not.toContainText(EXPIRED[lang]!);
      await expect(page.getByTestId("confirm-submit")).toHaveCount(0);

      await page.goto(`${c2}?lang=${lang}`);
      await expect(page.locator("main")).toContainText(USED[lang]!);
      await expect(page.locator("main")).toContainText(ROUND2[lang]!);
      await expect(page.locator("main")).not.toContainText(ROUND3[lang]!);
      await expect(page.getByTestId("confirm-submit")).toHaveCount(0);
    }
    await appCtx.close();
  });

  test("staff console fits a 390 px screen in four languages", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    for (const lang of ["zh-CN", "en", "ja", "es"]) {
      const ctx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1"), viewport: { width: 390, height: 844 } });
      const page = await ctx.newPage();
      await page.goto(`/staff?lang=${lang}`);
      await page.locator("main").waitFor();
      await page.waitForTimeout(800);
      const widths = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      expect(widths.doc, `${lang}: document scrollWidth ${widths.doc} > clientWidth ${widths.client}`).toBeLessThanOrEqual(widths.client);
      await ctx.close();
    }
  });

  test("admin editor shows localized built-in rule names and rule codes", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    const expected: Record<string, string[]> = {
      "zh-CN": ["日期先后顺序", "接受的签署证明类型", "证明上的编号与租约编号一致", "各方均已签署", "日期顺序不正确", "签署页"],
      en: ["Date order", "Accepted signing evidence", "Evidence number matches lease number", "All parties have signed", "Dates are out of order", "Signed page"],
      ja: ["日付の順序", "受け付ける署名証明の種類", "証明の番号と賃貸契約番号の一致", "全当事者の署名済み", "日付の順序が正しくない", "署名ページ"],
      es: ["Orden de fechas", "Pruebas de firma aceptadas", "El número de la prueba coincide con el del contrato", "Todas las partes han firmado", "Las fechas están fuera de orden", "Página firmada"],
    };
    for (const lang of ["zh-CN", "en", "ja", "es"]) {
      const ctx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "editor") });
      const page = await ctx.newPage();
      await page.goto(`/admin/forms/relocation?lang=${lang}`);
      await page.getByTestId("admin-form-editor").waitFor();
      const summaries = page.locator('[data-testid^="admin-rule-"][data-testid$="-summary"]');
      const n = await summaries.count();
      expect(n).toBeGreaterThanOrEqual(4);
      for (let i = 0; i < n; i++) {
        const details = summaries.nth(i).locator("xpath=..");
        if (!(await details.evaluate((e) => (e as HTMLDetailsElement).open))) await summaries.nth(i).click();
      }
      const section = page.locator('section[aria-labelledby$="-rules"]');
      for (const text of expected[lang]!) await expect(section).toContainText(text);
      for (const raw of ["dateOrder", "allowedEvidence", "matchingDocumentNumber", "allPartiesSigned", "INVALID_RANGE", "LEASE_NO_MISMATCH", "SIGNATURES_INCOMPLETE", "EVIDENCE_NOT_ACCEPTED"]) {
        await expect(section, `${lang}: raw ${raw}`).not.toContainText(raw);
      }
      await ctx.close();
    }
  });
});
