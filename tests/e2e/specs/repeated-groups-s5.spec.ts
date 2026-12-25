// Repeated groups Slice 5 Playwright E2E: upload PDF into group item, preview via modal,
// remove item and verify cleanup persists across reload, remove/re-upload file on item 0,
// pass precheck, confirm and submit, and verify confirmation & status views show the file.
import { expect, test } from "@playwright/test";
import { storageStateFor } from "../support/auth";
import { requireReachable, requireTarget } from "../support/fixtures";
import { fillField } from "../support/fill";

const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });
const MINIMAL_PDF = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n", "utf8");

test("repeated groups slice 5: upload into group item, preview, remove, and confirmation/status snapshot", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(180_000);
  const origin = requireTarget(testInfo);
  const probe = await playwright.request.newContext();
  await requireReachable(testInfo, probe, origin);
  await probe.dispose();

  const slug = ("e2e-group-s5-" + testInfo.project.name + "-" + Date.now().toString(36)).slice(0, 79);

  // 1. Admin creates and publishes a form with a repeated group containing an attachment child
  const adminCtx = await browser.newContext({ baseURL: origin });
  const loginRes = await adminCtx.request.post(origin + "/auth/local-login", {
    data: { principalId: "ed_hr", tenantId: "t_qingyu" },
  });
  expect(loginRes.status()).toBe(200);
  const { csrfToken } = (await loginRes.json()) as { csrfToken: string };
  const csrfHeaders = { "x-csrf-token": csrfToken, origin, "content-type": "application/json" };

  const createRes = await adminCtx.request.post(origin + "/api/v1/admin/forms", {
    headers: { ...csrfHeaders, "idempotency-key": "rg5-create-" + slug },
    data: { slug, template: "blank" },
  });
  expect(createRes.status()).toBe(201);

  const draftRes = await adminCtx.request.get(origin + "/api/v1/admin/forms/" + slug);
  expect(draftRes.status()).toBe(200);
  const { draft, draftRevision } = await draftRes.json();
  draft.visibility = "public";
  draft.title = LL("差旅费用报销", "Travel Expense Claim", "出張経費精算", "Reembolso de gastos de viaje");
  draft.recipient = LL("财务部", "Finance Department", "経理部", "Finanzas");
  draft.purpose = LL("提交差旅明细和收据", "Submit travel lines and receipts", "出張明細と領収書を提出", "Enviar gastos y recibos");
  draft.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  draft.fields = [
    {
      key: "applicantName",
      type: "text",
      required: true,
      webOnly: false,
      pasteAllowed: true,
      label: LL("申请人", "Applicant", "申請者", "Solicitante"),
    },
    {
      key: "expenses",
      type: "group",
      required: true,
      webOnly: false,
      minItems: 1,
      maxItems: 3,
      label: LL("费用明细", "Expense lines", "経費明細", "Líneas de gasto"),
      fields: [
        { key: "title", type: "text", required: true, webOnly: false, label: LL("项目", "Item", "項目", "Concepto") },
        {
          key: "receipt",
          type: "attachment",
          required: true,
          webOnly: false,
          label: LL("收据", "Receipt", "領収書", "Recibo"),
          acceptedMediaTypes: ["application/pdf", "image/jpeg", "image/png"],
          maxBytes: 2 * 1024 * 1024,
        },
      ],
    },
  ];
  draft.rules = [];

  const saveRes = await adminCtx.request.patch(origin + "/api/v1/admin/forms/" + slug, {
    headers: { ...csrfHeaders, "idempotency-key": "rg5-save-" + slug },
    data: { draftRevision, draft },
  });
  expect(saveRes.status()).toBe(200);
  const saved = await saveRes.json();

  const pubRes = await adminCtx.request.post(origin + "/api/v1/admin/forms/" + slug + "/publish", {
    headers: { ...csrfHeaders, "idempotency-key": "rg5-pub-" + slug },
    data: { draftRevision: saved.draftRevision },
  });
  expect(pubRes.status()).toBe(200);
  await adminCtx.close();

  // 2. Applicant opens the form in English
  const applicantCtx = await browser.newContext({
    baseURL: origin,
    storageState: storageStateFor(testInfo, "applicantA"),
  });
  const page = await applicantCtx.newPage();
  await page.goto("/f/" + slug + "?lang=en", { waitUntil: "domcontentloaded" });
  await page.getByTestId("start-case").click();
  await expect(page.getByTestId("field-applicantName")).toBeVisible({ timeout: 15_000 });

  await fillField(page.getByTestId("field-applicantName"), "Lin Xia");

  // Add item 0 and item 1
  await page.getByTestId("group-expenses-add").click();
  await fillField(page.getByTestId("field-expenses-0-title"), "Hotel stay");
  await page.getByTestId("group-expenses-add").click();
  await fillField(page.getByTestId("field-expenses-1-title"), "Airport rail");

  // Upload PDF into item 0 and item 1
  await page.getByTestId("upload-expenses-0-receipt").setInputFiles({
    name: "hotel-receipt.pdf",
    mimeType: "application/pdf",
    buffer: MINIMAL_PDF,
  });
  await expect(page.getByTestId("field-expenses-0-receipt")).toContainText("hotel-receipt.pdf", { timeout: 15_000 });

  await page.getByTestId("upload-expenses-1-receipt").setInputFiles({
    name: "rail-receipt.pdf",
    mimeType: "application/pdf",
    buffer: MINIMAL_PDF,
  });
  await expect(page.getByTestId("field-expenses-1-receipt")).toContainText("rail-receipt.pdf", { timeout: 15_000 });

  // Preview item 0's uploaded file via AttachmentPreviewModal
  await page.getByTestId("preview-expenses-0-receipt").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("hotel-receipt.pdf");
  await dialog.getByRole("button", { name: "Close" }).first().click();
  await expect(dialog).toHaveCount(0);

  // Remove item 1 -> wait for persistence PATCH -> item 1 & rail-receipt.pdf stay removed after reload
  const removeSaved = page.waitForResponse(
    (r) => /\/api\/v1\/cases\/[^/]+$/.test(new URL(r.url()).pathname) && r.request().method() === "PATCH",
  );
  await page.getByTestId("group-expenses-remove-1").click();
  expect((await removeSaved).status()).toBe(200);
  await expect(page.getByTestId("group-expenses-item-1")).toHaveCount(0);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("group-expenses-item-0")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("group-expenses-item-1")).toHaveCount(0);
  await expect(page.getByTestId("field-expenses-0-receipt")).toContainText("hotel-receipt.pdf");

  // Remove item 0's file -> precheck blocks with MISSING -> re-upload -> precheck passes
  await page.getByTestId("remove-expenses-0-receipt").click();
  await expect(page.getByTestId("field-expenses-0-receipt")).not.toContainText("hotel-receipt.pdf", { timeout: 15_000 });
  await page.getByTestId("precheck").click();
  await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(1, { timeout: 15_000 });

  await page.getByTestId("upload-expenses-0-receipt").setInputFiles({
    name: "hotel-final.pdf",
    mimeType: "application/pdf",
    buffer: MINIMAL_PDF,
  });
  await expect(page.getByTestId("field-expenses-0-receipt")).toContainText("hotel-final.pdf", { timeout: 15_000 });

  await page.getByTestId("precheck").click();
  await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0, { timeout: 15_000 });

  // Request confirmation -> ConfirmationView shows the group item and its uploaded file
  await page.getByTestId("request-confirmation").click();
  await page.waitForURL(/\/confirm\//);
  await expect(page.getByTestId("confirm-group-expenses-item-0")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("confirm-group-expenses-item-0")).toContainText("Hotel stay");
  await expect(page.getByTestId("confirm-group-expenses-item-0")).toContainText("hotel-final.pdf");

  // Approve confirmation -> CaseStatusView shows the receipt and group item attachment
  await page.getByTestId("confirm-submit").click();
  await expect(page.getByTestId("status-group-expenses-item-0")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("status-group-expenses-item-0")).toContainText("hotel-final.pdf");

  await applicantCtx.close();
});
