import { expect, test, type Page } from "@playwright/test";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { Api } from "../support/api";
import { requireReachable, requireTarget } from "../support/fixtures";
import { supplierOnboardingSample } from "../../../packages/forms/src/samples.ts";
import type { FormDraft } from "../../../packages/forms/src/model.ts";
import { chooseOption, fillField } from "../support/fill";

// Round 17: the staff/reviewer console (inbox, case detail, correction request, accept, receipts,
// attachments, statuses, errors) is available in zh-CN, en, ja and es, shows localized field labels
// and option labels / yes-no of the case's own form, and the admin form list shows the seeded
// relocation-webonly title in the UI language. Fictional data only.

const LANGS = ["zh-CN", "en", "ja", "es"] as const;
type Lang = (typeof LANGS)[number];
const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

interface Texts {
  title: string; queue: string; review: string; correction: string; accept: string; camera: string; projector: string; yes: string;
  submitted: string; needsInfo: string; acceptedGeneric: string; borrower: string; equipment: string; agree: string; proof: string;
  webonlyTitle: string; loadFailed: string; selectKey: string; correctionDone: string; acceptDone: string;
}
const TEXT: Record<Lang, Texts> = {
  "zh-CN": { title: "经办与管理控制台", queue: "分配给我的申请", review: "审核申请", correction: "要求补件", accept: "确认收齐", camera: "相机", projector: "投影仪", yes: "是", submitted: "已收到，等待核对", needsInfo: "需要补件", acceptedGeneric: "材料已收齐，后续审批待处理", borrower: "借用人姓名", equipment: "设备类型", agree: "同意借用须知", proof: "借用申请附件", webonlyTitle: "安家补贴申请", loadFailed: "无法加载申请", selectKey: "请至少选择一个需要补件的项目。", correctionDone: "已要求补件", acceptDone: "已确认材料收齐" },
  en: { title: "Staff & Admin Console", queue: "Assigned Cases", review: "Review Case", correction: "Request Correction", accept: "Mark Complete (ACCEPT)", camera: "Camera", projector: "Projector", yes: "Yes", submitted: "Received, awaiting document review", needsInfo: "Additional information needed", acceptedGeneric: "Documents complete. Further review pending.", borrower: "Borrower name", equipment: "Equipment type", agree: "I agree to the loan terms", proof: "Loan request attachment", webonlyTitle: "Relocation allowance application", loadFailed: "Failed to load case", selectKey: "Select at least one key to request correction.", correctionDone: "Correction requested", acceptDone: "Materials marked complete" },
  ja: { title: "担当者・管理コンソール", queue: "担当中の申請", review: "申請を審査", correction: "補正を依頼", accept: "書類がそろったことを確認", camera: "カメラ", projector: "プロジェクター", yes: "はい", submitted: "受け付けました。書類確認待ちです", needsInfo: "追加資料が必要です", acceptedGeneric: "書類がそろいました。今後の審査をお待ちください", borrower: "借用者氏名", equipment: "備品の種類", agree: "貸出規約に同意する", proof: "貸出申請の添付", webonlyTitle: "転居手当の申請", loadFailed: "を読み込めませんでした", selectKey: "補正を依頼する項目を1つ以上選択してください。", correctionDone: "補正を依頼しました", acceptDone: "書類がそろったことを確認しました" },
  es: { title: "Consola de revisión y administración", queue: "Solicitudes asignadas", review: "Revisar solicitud", correction: "Solicitar corrección", accept: "Marcar documentación completa", camera: "Cámara", projector: "Proyector", yes: "Sí", submitted: "Solicitud recibida, pendiente de revisión documental", needsInfo: "Se necesitan datos o documentos adicionales", acceptedGeneric: "Documentación completa. Pendiente de revisión posterior.", borrower: "Nombre del prestatario", equipment: "Tipo de equipo", agree: "Acepto las condiciones del préstamo", proof: "Adjunto de la solicitud", webonlyTitle: "Solicitud de ayuda por traslado", loadFailed: "No se pudo cargar la solicitud", selectKey: "Selecciona al menos un elemento para solicitar la corrección.", correctionDone: "Corrección solicitada", acceptDone: "Documentación marcada como completa" },
};

const RAW_KEY = /\b(staffConsole|status|common|review|nav|admin)\.[A-Za-z][A-Za-z0-9_.]*\b/;
const ENGLISH_ONLY = ["Staff & Admin Console", "Review Queue", "Assigned Cases", "Review Case", "Submitted Fields", "Request Correction", "Mark Complete (ACCEPT)", "Signed in as", "Attachments & Receipts"];

function loanDraft(slug: string): FormDraft {
  const d = supplierOnboardingSample(slug) as FormDraft & { visibility?: string };
  d.visibility = "public";
  d.title = LL("设备借用申请", "Equipment loan request", "備品貸出申請", "Solicitud de préstamo de equipo");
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
    { key: "loanProof", type: "attachment", required: false, webOnly: false, pasteAllowed: false, label: LL("借用申请附件", "Loan request attachment", "貸出申請の添付", "Adjunto de la solicitud"), maxBytes: 10485760, acceptedMediaTypes: ["application/pdf"] },
  ] as FormDraft["fields"];
  d.rules = [];
  return d;
}

function pdf(): Buffer {
  const stream = "BT /F1 12 Tf 72 720 Td (Fictional loan attachment) Tj ET";
  return Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n%%EOF\n`,
    "utf8",
  );
}

async function expectLocalized(page: Page, lang: Lang) {
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  const text = await page.locator("body").innerText();
  expect(text, "no raw i18n keys").not.toMatch(RAW_KEY);
  if (lang !== "en") for (const s of ENGLISH_ONLY) expect(text, `${lang} must not show English "${s}"`).not.toContain(s);
}

test.describe("Staff console in four languages (round 17)", () => {
  test("inbox, case detail, correction, accept, receipts, attachments, errors and admin list follow the UI language", async ({ browser, playwright }, testInfo) => {
    test.setTimeout(240_000);
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();

    const slug = `si18n-loan-${testInfo.project.name}-${Date.now().toString(36)}`.slice(0, 79);
    const edCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "editor") });
    const ed = new Api(edCtx, origin);
    const csrf = csrfHeadersFor("editor", origin);
    expect((await ed.call("POST", "/api/v1/admin/forms", { headers: csrf, body: { template: "blank", slug } })).status).toBe(201);
    const cur = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
    const saved = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, {
      headers: csrf,
      body: { draftRevision: cur.body.draftRevision, draft: { ...cur.body.draft, ...loanDraft(slug), reviewGroup: { defaultReviewerId: "r_hr1", specialistId: "sp_hr" } } },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const pub = await ed.call("POST", `/api/v1/admin/forms/${slug}/publish`, { headers: csrf, body: { draftRevision: saved.body.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);

    // Admin list: relocation-webonly title follows the UI language.
    const edPageCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "editor") });
    const edPage = await edPageCtx.newPage();
    for (const lang of LANGS) {
      await edPage.goto(`/admin/forms?lang=${lang}`);
      const row = edPage.locator("tr", { hasText: "/f/relocation-webonly" });
      await expect(row).toContainText(TEXT[lang].webonlyTitle);
      await expect(edPage.locator("html")).toHaveAttribute("lang", lang);
    }
    await edPageCtx.close();
    await edCtx.dispose();

    const appCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
    const page = await appCtx.newPage();
    await page.goto(`/f/${slug}?lang=zh-CN`);
    await page.getByTestId("start-case").click();
    await page.waitForURL(/caseId=/);
    const caseId = new URL(page.url()).searchParams.get("caseId") ?? "";
    await fillField(page.getByTestId("field-borrowerName"), "林夏");
    await chooseOption(page.getByTestId("field-equipmentType"), "camera");
    await page.getByTestId("field-agreeTerms").check();
    const upload = page.getByTestId("upload-loanProof");
    if (await upload.count()) {
      await upload.setInputFiles({ name: "loan-attachment.pdf", mimeType: "application/pdf", buffer: pdf() });
      await expect(page.getByText("loan-attachment.pdf").first()).toBeVisible({ timeout: 20_000 });
    }
    await page.getByTestId("save-draft").click();
    await page.getByTestId("precheck").click();
    await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0);
    await page.getByTestId("request-confirmation").click();
    await page.waitForURL(/\/confirm\//);
    await page.getByTestId("confirm-submit").click();
    await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(1);

    const rvCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1") });
    const rv = await rvCtx.newPage();
    for (const lang of LANGS) {
      const x = TEXT[lang];
      // Inbox
      await rv.goto(`/staff?lang=${lang}`);
      await expect(rv.getByRole("heading", { level: 1 })).toHaveText(x.title);
      await expect(rv.getByRole("heading", { level: 2 })).toContainText(x.queue);
      const row = rv.locator("tr", { has: rv.getByTestId(`staff-case-${caseId}`) });
      await expect(row).toBeVisible();
      await expect(row).toContainText(x.review);
      await expect(rv.getByTestId(`staff-queue-status-${caseId}`)).toHaveAttribute("data-status", "SUBMITTED");
      await expect(rv.getByTestId(`staff-queue-status-${caseId}`)).toContainText(x.submitted);
      await expectLocalized(rv, lang);

      // Navigate from the inbox keeps the language.
      await rv.getByTestId(`staff-case-${caseId}`).click();
      await expect(rv.getByTestId("staff-case-status")).toBeVisible();
      await expect(rv).toHaveURL(/lang=/);

      // Case detail
      await rv.goto(`/staff/cases/${caseId}?lang=${lang}`);
      const fields = rv.getByTestId("staff-case-fields");
      await expect(fields).toContainText(x.borrower);
      await expect(fields).toContainText(x.equipment);
      await expect(fields).toContainText(x.camera);
      await expect(fields).toContainText(x.agree);
      await expect(fields).toContainText(x.yes);
      await expect(fields).not.toContainText("borrowerName");
      await expect(fields).not.toContainText("camera");
      await expect(fields).not.toContainText("true");
      await expect(rv.getByTestId("staff-case-status")).toContainText(x.submitted);
      await expect(rv.getByTestId("staff-case-receipts").locator("li")).toHaveCount(1);
      await expect(rv.getByTestId("staff-case-receipts")).not.toContainText(/\d{4}-\d{2}-\d{2}T/);
      const attachments = rv.getByTestId("staff-case-attachments");
      if ((await attachments.locator("li").count()) > 0) {
        await expect(attachments).toContainText(x.proof);
        await expect(attachments).toContainText("loan-attachment.pdf");
      }
      await expect(rv.getByTestId("staff-correction-key-equipmentType").locator("..")).toContainText(x.equipment);
      await expect(rv.getByTestId("staff-request-correction")).toHaveText(x.correction);
      await expect(rv.getByTestId("staff-accept")).toHaveText(x.accept);
      await expectLocalized(rv, lang);
    }

    // Correction request error and success messages are localized.
    await rv.goto(`/staff/cases/${caseId}?lang=ja`);
    await rv.getByTestId("staff-request-correction").click();
    await expect(rv.getByRole("alert")).toHaveText(TEXT.ja.selectKey);
    await rv.getByTestId("staff-correction-key-equipmentType").check();
    await fillField(rv.getByTestId("staff-correction-reason"), "実際に借りた備品を選び直してください（架空のテスト）。");
    await rv.getByTestId("staff-request-correction").click();
    await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "NEEDS_INFO");
    await expect(rv.getByRole("status")).toContainText(TEXT.ja.correctionDone);
    await expect(rv.getByTestId("staff-case-status")).toContainText(TEXT.ja.needsInfo);
    await expect(rv.getByTestId("staff-case-corrections")).toContainText(TEXT.ja.equipment);

    // Applicant corrects and resubmits.
    await page.goto(`/f/${slug}?lang=es`);
    await page.getByTestId(`resume-case-${caseId}`).click();
    await chooseOption(page.locator("#cor-equipmentType"), "projector");
    await page.getByTestId("precheck").click();
    await page.getByTestId("request-confirmation").click();
    await page.waitForURL(/\/confirm\//);
    await page.getByTestId("confirm-submit").click();
    await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(2);

    // Accept, then check the accepted status in each language with generic wording.
    await rv.goto(`/staff/cases/${caseId}?lang=es`);
    await expect(rv.getByTestId("staff-case-fields")).toContainText(TEXT.es.projector);
    await rv.getByTestId("staff-accept").click();
    await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "ACCEPTED");
    await expect(rv.getByRole("status")).toContainText(TEXT.es.acceptDone);
    for (const lang of LANGS) {
      await rv.goto(`/staff/cases/${caseId}?lang=${lang}`);
      await expect(rv.getByTestId("staff-case-status")).toContainText(TEXT[lang].acceptedGeneric);
      await expect(rv.getByTestId("staff-case-receipts").locator("li")).not.toHaveCount(0);
      await rv.goto(`/staff?lang=${lang}`);
      await expect(rv.getByTestId(`staff-queue-status-${caseId}`)).toContainText(TEXT[lang].acceptedGeneric);
      await expectLocalized(rv, lang);
    }

    // Load error is localized.
    for (const lang of LANGS) {
      await rv.goto(`/staff/cases/c_does_not_exist?lang=${lang}`);
      await expect(rv.getByRole("alert")).toContainText(TEXT[lang].loadFailed);
      await expectLocalized(rv, lang);
    }

    // An applicant has no access to the reviewer case data (permissions unchanged).
    const denied = await appCtx.request.get(`${origin}/api/v1/reviewer/cases/${caseId}`);
    expect([403, 404]).toContain(denied.status());

    await rvCtx.close();
    await appCtx.close();
  });
});
