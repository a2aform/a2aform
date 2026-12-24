import { expect, test, type Page } from "@playwright/test";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { Api } from "../support/api";
import { requireReachable, requireTarget } from "../support/fixtures";
import { supplierOnboardingSample } from "../../../packages/forms/src/samples.ts";
import type { FormDraft } from "../../../packages/forms/src/model.ts";
import { fillField } from "../support/fill";

// Round 17 generic-forms audit regressions (fictional data only):
// 1. Reloading the personal confirmation page (/confirm/:id) of a non-relocation form must show that
//    form's recipient and fields, and after submitting the applicant returns to that form.
// 2. Built-in precheck issues (missing items) are shown in the page language.
// 3. Correction pages and the ACCEPTED status of non-relocation forms do not use relocation-only
//    wording ("proof of signing", "allowance"), and a select field is corrected with a select.

const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

function equipmentLoan(slug: string): FormDraft {
  const d = supplierOnboardingSample(slug);
  d.title = LL("设备借用申请", "Equipment loan request", "備品貸出申請", "Solicitud de préstamo de equipo");
  d.recipient = LL("青屿图书馆设备部", "Qingyu Library Equipment Desk", "青嶼図書館備品窓口", "Mostrador de equipos de la Biblioteca Qingyu");
  d.purpose = LL("登记并审核设备借用申请", "Register and review equipment loan requests", "備品の貸出申請を登録し審査します", "Registrar y revisar solicitudes de préstamo de equipo");
  d.fields = [
    { key: "borrowerName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("借用人姓名", "Borrower name", "借用者氏名", "Nombre del prestatario") },
    {
      key: "equipmentType", type: "select", required: true, webOnly: false, pasteAllowed: true,
      label: LL("设备类型", "Equipment type", "備品の種類", "Tipo de equipo"),
      options: [
        { value: "camera", label: LL("相机", "Camera", "カメラ", "Cámara") },
        { value: "projector", label: LL("投影仪", "Projector", "プロジェクター", "Proyector") },
      ],
    },
    { key: "agreeTerms", type: "boolean", required: true, webOnly: false, pasteAllowed: false, label: LL("同意借用须知", "I agree to the loan terms", "貸出規約に同意する", "Acepto las condiciones del préstamo") },
  ];
  d.rules = [];
  return d;
}

async function publish(ed: Api, origin: string, slug: string, draft: FormDraft) {
  const csrf = csrfHeadersFor("editor", origin);
  expect((await ed.call("POST", "/api/v1/admin/forms", { headers: csrf, body: { template: "blank", slug } })).status).toBe(201);
  const cur = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
  const saved = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, {
    headers: csrf,
    body: { draftRevision: cur.body.draftRevision, draft: { ...draft, reviewGroup: { defaultReviewerId: "r_hr1", specialistId: "sp_hr" } } },
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const pub = await ed.call("POST", `/api/v1/admin/forms/${slug}/publish`, { headers: csrf, body: { draftRevision: saved.body.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
  expect(pub.status, JSON.stringify(pub.body)).toBe(200);
}

function caseIdFrom(page: Page): string {
  const u = new URL(page.url());
  return u.searchParams.get("caseId") ?? "";
}

/**
 * Switches the page language with the header language select instead of reloading the page with
 * ?lang=. The select re-renders the current view in the chosen language (and re-localizes precheck
 * issues), which checks the same wording while avoiding a full page load per language.
 */
async function switchLanguage(page: Page, lang: string) {
  const select = page.locator("header select.a2a-lang-select");
  await expect(select).toBeVisible();
  await select.selectOption(lang);
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  await expect(select).toHaveValue(lang);
}

test.describe("Generic forms audit regressions (round 17)", () => {
  test("reloaded confirmation page, localized missing-item messages, generic correction and accepted wording", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    const slug = `r17-loan-${testInfo.project.name}-${Date.now().toString(36)}`.slice(0, 79);
    const edCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "editor") });
    await publish(new Api(edCtx, origin), origin, slug, equipmentLoan(slug));
    await edCtx.dispose();

    const appCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
    const page = await appCtx.newPage();
    await page.goto(`/f/${slug}?lang=zh-CN`);
    await page.getByTestId("start-case").click();
    await page.waitForURL(/caseId=/);
    const caseId = caseIdFrom(page);

    // 2. Missing required items are reported in the page language.
    const missing: Record<string, string> = { "zh-CN": "请补充这一项。", en: "Please complete this item.", ja: "この項目を入力してください。", es: "Completa este apartado." };
    await page.goto(`/f/${slug}?caseId=${caseId}&lang=zh-CN`);
    for (const [lang, text] of Object.entries(missing)) {
      await switchLanguage(page, lang);
      await expect(page.getByTestId("precheck")).toBeVisible();
      await page.getByTestId("precheck").click();
      await expect(page.getByTestId("precheck-issues")).toContainText(text);
      await expect(page.getByTestId("precheck-issues")).not.toContainText("Required field or attachment is missing.");
    }

    await page.goto(`/f/${slug}?caseId=${caseId}&lang=zh-CN`);
    await fillField(page.getByTestId("field-borrowerName"), "林夏");
    await page.getByTestId("field-equipmentType").selectOption("camera");
    await page.getByTestId("field-agreeTerms").check();
    await page.getByTestId("save-draft").click();
    await page.getByTestId("precheck").click();
    await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0);
    await page.getByTestId("request-confirmation").click();
    await page.waitForURL(/\/confirm\//);
    await expect(page.getByText("青屿图书馆设备部").first()).toBeVisible();

    // 1. Reload the confirmation link directly.
    await page.reload();
    await expect(page.getByTestId("confirm-submit")).toBeVisible();
    await expect(page.getByText("青屿图书馆设备部").first()).toBeVisible();
    await expect(page.getByText("承租人姓名")).toHaveCount(0);
    await expect(page.getByText("相机", { exact: true })).toBeVisible();
    await expect(page.getByText("是", { exact: true })).toBeVisible();
    await page.getByTestId("confirm-submit").click();
    await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(1);
    await expect(page).toHaveURL(new RegExp(`/f/${slug}\\?`));
    await expect(page.getByText("借用人姓名").first()).toBeVisible();

    // 3. Reviewer asks to correct the select field.
    const rvCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1") });
    const rv = await rvCtx.newPage();
    await rv.goto(`/staff/cases/${caseId}`);
    await rv.getByTestId("staff-correction-key-equipmentType").check();
    await fillField(rv.getByTestId("staff-correction-reason"), "请改选实际借用的设备（虚构测试）。");
    await rv.getByTestId("staff-request-correction").click();
    await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "NEEDS_INFO");

    const genericHint: Record<string, [string, string]> = {
      "zh-CN": ["请只修改或补交经办人指出的项目。其他内容已保留。", "请只补交签署证明"],
      en: ["Please update only the items the reviewer asked for.", "proof of signing"],
      ja: ["担当者が指定した項目だけを修正または追加してください。", "署名の証明書だけ"],
      es: ["Corrige o adjunta solo los elementos que indicó el revisor.", "comprobante de firma"],
    };
    await page.goto(`/f/${slug}?lang=zh-CN`);
    await expect(page.getByTestId(`resume-case-${caseId}`)).toBeVisible();
    await page.getByTestId(`resume-case-${caseId}`).click();
    for (const [lang, [hint, relocationOnly]] of Object.entries(genericHint)) {
      await switchLanguage(page, lang);
      await expect(page.getByTestId("correction-reason")).toBeVisible();
      await expect(page.locator("main")).toContainText(hint);
      await expect(page.locator("main")).not.toContainText(relocationOnly);
    }
    await switchLanguage(page, "en");
    const select = page.locator("#cor-equipmentType");
    await expect(select).toHaveJSProperty("tagName", "SELECT");
    await expect(select.locator("option")).toContainText(["None", "Camera", "Projector"]);
    await select.selectOption("projector");
    await page.getByTestId("precheck").click();
    await page.getByTestId("request-confirmation").click();
    await page.waitForURL(/\/confirm\//);
    await page.getByTestId("confirm-submit").click();
    await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(2);

    await rv.reload();
    await rv.getByTestId("staff-accept").click();
    await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "ACCEPTED");

    const accepted: Record<string, [string, RegExp]> = {
      "zh-CN": ["材料已收齐，后续审批待处理", /补贴/],
      en: ["Documents complete. Further review pending.", /allowance|subsidy/i],
      ja: ["書類がそろいました。今後の審査をお待ちください", /手当/],
      es: ["Documentación completa. Pendiente de revisión posterior.", /ayuda|subsidio/i],
    };
    await page.goto(`/f/${slug}?lang=zh-CN`);
    await expect(page.getByTestId(`resume-case-${caseId}`)).toBeVisible();
    await page.getByTestId(`resume-case-${caseId}`).click();
    for (const [lang, [text, relocationOnly]] of Object.entries(accepted)) {
      await switchLanguage(page, lang);
      await expect(page.getByTestId("case-status")).toHaveAttribute("data-status", "ACCEPTED");
      await expect(page.getByTestId("case-status")).toContainText(text);
      await expect(page.locator("main")).not.toContainText(relocationOnly);
    }
    await appCtx.close();
    await rvCtx.close();
  });
});
