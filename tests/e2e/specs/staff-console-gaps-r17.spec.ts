import { expect, test } from "@playwright/test";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { Api } from "../support/api";
import { requireReachable, requireTarget } from "../support/fixtures";
import { supplierOnboardingSample } from "../../../packages/forms/src/samples.ts";
import type { FormDraft } from "../../../packages/forms/src/model.ts";
import { fillField } from "../support/fill";

// Round 17 staff console gaps: the default correction reason follows the viewer's language, the
// seeded /f/relocation-webonly form is shown in the requested language, and the staff inbox shows
// the applicant to the assigned reviewer. Fictional data only.

const LANGS = ["zh-CN", "en", "ja", "es"] as const;
type Lang = (typeof LANGS)[number];
const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });
const DEFAULT_REASON: Record<Lang, string> = {
  "zh-CN": "请替换或补充所要求的项目。",
  en: "Please replace the requested item.",
  ja: "指定された項目を差し替えるか、追加で提出してください。",
  es: "Sustituye o completa el elemento solicitado.",
};
const RELOCATION_TITLE: Record<Lang, string> = { "zh-CN": "安家补贴申请", en: "Relocation allowance application", ja: "転居手当の申請", es: "Solicitud de ayuda por traslado" };
const RENTER: Record<Lang, string> = { "zh-CN": "承租人姓名", en: "Tenant’s full name", ja: "賃借人の氏名", es: "Nombre completo del arrendatario" };

function loanDraft(slug: string): FormDraft {
  const d = supplierOnboardingSample(slug) as FormDraft & { visibility?: string };
  d.visibility = "public";
  d.title = LL("设备借用申请", "Equipment loan request", "備品貸出申請", "Solicitud de préstamo de equipo");
  d.fields = [
    { key: "borrowerName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("借用人姓名", "Borrower name", "借用者氏名", "Nombre del prestatario") },
    { key: "agreeTerms", type: "boolean", required: true, webOnly: false, pasteAllowed: false, label: LL("同意借用须知", "I agree to the loan terms", "貸出規約に同意する", "Acepto las condiciones del préstamo") },
  ];
  d.rules = [];
  (d as FormDraft & { reviewGroup?: unknown }).reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  return d;
}

test.describe("Staff console gaps (round 17)", () => {
  test("default correction reason, relocation-webonly language and inbox applicant", async ({ browser, playwright }, testInfo) => {
    test.setTimeout(240_000);
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    const project = testInfo.project.name;

    // Gap 2: relocation-webonly manifest and applicant page follow the requested language, like relocation.
    const anon = await playwright.request.newContext();
    for (const lang of LANGS) {
      const w = await (await anon.get(`${origin}/api/v1/forms/relocation-webonly/manifest?lang=${lang}`)).json();
      const r = await (await anon.get(`${origin}/api/v1/forms/relocation/manifest?lang=${lang}`)).json();
      expect(w.title, `webonly title ${lang}`).toBe(RELOCATION_TITLE[lang]);
      expect(w.title).toBe(r.title);
      const renter = (m: { fields: Array<{ key: string; label: string }> }) => m.fields.find((f) => f.key === "renterName")?.label;
      expect(renter(w)).toBe(RENTER[lang]);
      expect(renter(w)).toBe(renter(r));
    }
    await anon.dispose();
    const appCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
    const page = await appCtx.newPage();
    for (const lang of LANGS) {
      await page.goto(`/f/relocation-webonly?lang=${lang}`);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      await expect(page.locator("body")).toContainText(RELOCATION_TITLE[lang]);
      await page.goto(`/f/relocation?lang=${lang}`);
      await expect(page.locator("body")).toContainText(RELOCATION_TITLE[lang]);
    }
    if (project === "chromium") {
      for (const lang of LANGS) {
        await page.goto(`/f/relocation-webonly?lang=${lang}`);
        await expect(page.locator("body")).toContainText(RELOCATION_TITLE[lang]);
        await page.screenshot({ path: `/workspace/a2aform-project/evidence/staff-gaps-r17/after/webonly-${lang}.png`, fullPage: true }).catch(() => {});
      }
    }

    // Prepare a loan form and two submitted cases.
    const slug = `gaps-loan-${project}-${Date.now().toString(36)}`.slice(0, 79);
    const edCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "editor") });
    const ed = new Api(edCtx, origin);
    const csrf = csrfHeadersFor("editor", origin);
    expect((await ed.call("POST", "/api/v1/admin/forms", { headers: csrf, body: { template: "blank", slug } })).status).toBe(201);
    const cur = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
    const saved = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, { headers: csrf, body: { draftRevision: cur.body.draftRevision, draft: { ...cur.body.draft, ...loanDraft(slug) } } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const pub = await ed.call("POST", `/api/v1/admin/forms/${slug}/publish`, { headers: csrf, body: { draftRevision: saved.body.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    await edCtx.dispose();

    const submit = async () => {
      await page.goto(`/f/${slug}?lang=zh-CN`);
      await page.getByTestId("start-case").click();
      await page.waitForURL(/caseId=/);
      const id = new URL(page.url()).searchParams.get("caseId") ?? "";
      await fillField(page.getByTestId("field-borrowerName"), "林夏");
      await page.getByTestId("field-agreeTerms").check();
      await page.getByTestId("save-draft").click();
      await page.getByTestId("precheck").click();
      await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0);
      await page.getByTestId("request-confirmation").click();
      await page.waitForURL(/\/confirm\//);
      await page.getByTestId("confirm-submit").click();
      await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(1);
      return id;
    };
    const defaultCase = await submit();
    const writtenCase = await submit();

    const rvCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1") });
    const rv = await rvCtx.newPage();

    // Gap 3: inbox shows the applicant.
    await rv.goto("/staff?lang=en");
    await expect(rv.getByTestId(`staff-queue-applicant-${defaultCase}`)).toHaveText("u_linxia");
    await expect(rv.getByTestId(`staff-queue-applicant-${writtenCase}`)).toHaveText("u_linxia");
    if (project === "chromium") await rv.screenshot({ path: "/workspace/a2aform-project/evidence/staff-gaps-r17/after/staff-inbox-applicant.png", fullPage: true });

    // Gap 1: reviewer leaves the reason empty on one case, writes a reason on the other.
    await rv.goto(`/staff/cases/${defaultCase}?lang=ja`);
    await rv.getByTestId("staff-correction-key-borrowerName").check();
    await rv.getByTestId("staff-request-correction").click();
    await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "NEEDS_INFO");
    await rv.goto(`/staff/cases/${writtenCase}?lang=ja`);
    await rv.getByTestId("staff-correction-key-borrowerName").check();
    await fillField(rv.getByTestId("staff-correction-reason"), "Please replace the requested item. Use your legal name.");
    await rv.getByTestId("staff-request-correction").click();
    await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "NEEDS_INFO");

    for (const lang of LANGS) {
      await rv.goto(`/staff/cases/${defaultCase}?lang=${lang}`);
      await expect(rv.getByTestId("staff-case-corrections")).toContainText(DEFAULT_REASON[lang]);
      await rv.goto(`/staff/cases/${writtenCase}?lang=${lang}`);
      await expect(rv.getByTestId("staff-case-corrections")).toContainText("Please replace the requested item. Use your legal name.");

      await page.goto(`/f/${slug}?lang=${lang}`);
      await page.getByTestId(`resume-case-${defaultCase}`).click();
      await expect(page.getByTestId("correction-reason")).toHaveText(DEFAULT_REASON[lang]);
      if (project === "chromium") await page.screenshot({ path: `/workspace/a2aform-project/evidence/staff-gaps-r17/after/applicant-default-reason-${lang}.png`, fullPage: true });
      await page.goto(`/f/${slug}?lang=${lang}`);
      await page.getByTestId(`resume-case-${writtenCase}`).click();
      await expect(page.getByTestId("correction-reason")).toHaveText("Please replace the requested item. Use your legal name.");
    }

    await rvCtx.close();
    await appCtx.close();
  });
});
