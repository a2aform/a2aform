// Repeated groups (Slice 1) Playwright E2E: publish repeated-group form via admin API,
// applicant adds/removes items within min/max, triggers item-indexed validation, saves and reloads draft,
// confirms with preserved items and multiline content, and verifies relocation demo is unchanged.
import { expect, test } from "@playwright/test";
import { storageStateFor } from "../support/auth";
import { requireReachable, requireTarget } from "../support/fixtures";
import { chooseOption, fillField } from "../support/fill";

const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

test("repeated groups: add/remove within min/max, reload persistence, item-indexed validation and confirmation", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(180_000);
  const origin = requireTarget(testInfo);
  const probe = await playwright.request.newContext();
  await requireReachable(testInfo, probe, origin);
  await probe.dispose();

  const slug = ("e2e-group-r20-" + testInfo.project.name + "-" + Date.now().toString(36)).slice(0, 79);

  // 1. Admin creates and publishes a form with a repeated group via API
  const adminCtx = await browser.newContext({ baseURL: origin });
  const loginRes = await adminCtx.request.post(origin + "/auth/local-login", {
    data: { principalId: "ed_hr", tenantId: "t_qingyu" },
  });
  expect(loginRes.status()).toBe(200);
  const { csrfToken } = (await loginRes.json()) as { csrfToken: string };
  const csrfHeaders = {
    "x-csrf-token": csrfToken,
    origin,
    "content-type": "application/json",
  };

  const createRes = await adminCtx.request.post(origin + "/api/v1/admin/forms", {
    headers: { ...csrfHeaders, "idempotency-key": "rg-create-" + slug },
    data: { slug, template: "blank" },
  });
  expect(createRes.status()).toBe(201);

  const draftRes = await adminCtx.request.get(origin + "/api/v1/admin/forms/" + slug);
  expect(draftRes.status()).toBe(200);
  const { draft, draftRevision } = await draftRes.json();
  draft.visibility = "public";
  draft.title = LL("家庭成员登记", "Family members form", "家族情報登録", "Registro de familiares");
  draft.recipient = LL("人事部", "HR Department", "人事部", "Recursos Humanos");
  draft.purpose = LL("登记直系亲属信息", "Register family members", "家族情報を登録します", "Registrar familiares");
  draft.reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  draft.fields = [
    {
      key: "applicantName",
      type: "text",
      required: true,
      webOnly: false,
      pasteAllowed: true,
      label: LL("申请人姓名", "Applicant name", "申請者氏名", "Nombre del solicitante"),
    },
    {
      key: "members",
      type: "group",
      required: true,
      webOnly: false,
      minItems: 1,
      maxItems: 2,
      label: LL("家庭成员", "Family members", "家族メンバー", "Familiares"),
      fields: [
        { key: "name", type: "text", required: true, webOnly: false, label: LL("姓名", "Name", "氏名", "Nombre") },
        {
          key: "relation",
          type: "select",
          required: true,
          webOnly: false,
          label: LL("关系", "Relation", "続柄", "Parentesco"),
          options: [
            { value: "spouse", label: LL("配偶", "Spouse", "配偶者", "Cónyuge") },
            { value: "child", label: LL("子女", "Child", "子", "Hijo/a") },
          ],
        },
        { key: "birthDate", type: "date", required: true, webOnly: false, label: LL("出生日期", "Birth date", "生年月日", "Fecha de nacimiento") },
        { key: "age", type: "number", required: true, webOnly: false, label: LL("年龄", "Age", "年齢", "Edad") },
        { key: "dependent", type: "boolean", required: false, webOnly: false, label: LL("是否抚养", "Dependent", "扶養対象", "Dependiente") },
        { key: "notes", type: "textarea", required: false, webOnly: false, label: LL("备注", "Notes", "備考", "Notas") },
      ],
    },
  ];
  draft.rules = [];

  const saveDraftRes = await adminCtx.request.patch(origin + "/api/v1/admin/forms/" + slug, {
    headers: { ...csrfHeaders, "idempotency-key": "rg-save-" + slug },
    data: { draftRevision, draft },
  });
  expect(saveDraftRes.status()).toBe(200);
  const savedDraftJson = await saveDraftRes.json();

  const pubRes = await adminCtx.request.post(origin + "/api/v1/admin/forms/" + slug + "/publish", {
    headers: { ...csrfHeaders, "idempotency-key": "rg-pub-" + slug },
    data: { draftRevision: savedDraftJson.draftRevision, channels: { web: true, mcp: true, a2a: true } },
  });
  expect(pubRes.status()).toBe(200);
  await adminCtx.close();

  // 2. Applicant opens the form in English and starts a new case
  const appCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
  const page = await appCtx.newPage();
  await page.goto("/f/" + slug + "?lang=en");
  await page.getByTestId("start-case").click();
  await page.waitForURL(/caseId=/);
  await expect(page.getByTestId("group-members")).toBeVisible({ timeout: 20_000 });

  // Initially 0 items -> precheck fails with TOO_FEW_ITEMS
  await fillField(page.getByTestId("field-applicantName"), "Lin");
  await page.getByTestId("precheck").click();
  await expect(page.getByTestId("group-members")).toContainText(/fewer items/i, { timeout: 15_000 });

  // Add 2 items (maxItems = 2 -> add button becomes disabled)
  const addBtn = page.getByTestId("group-members-add");
  await addBtn.click();
  await expect(page.getByTestId("group-members-item-0")).toBeVisible();
  await expect(page.getByTestId("group-members-remove-0")).toBeDisabled();

  await addBtn.click();
  await expect(page.getByTestId("group-members-item-1")).toBeVisible();
  await expect(addBtn).toBeDisabled();
  await expect(page.getByTestId("group-members-remove-1")).toBeEnabled();

  // Leave item 1 name blank to trigger item-indexed validation (Family members #2 · Name)
  await fillField(page.getByTestId("field-members-0-name"), "Alex Lin");
  await chooseOption(page.getByTestId("field-members-0-relation"), "spouse");
  await fillField(page.getByTestId("field-members-0-birthDate"), "1991-03-15");
  await fillField(page.getByTestId("field-members-0-age"), "35");
  await page.getByTestId("field-members-0-dependent").check();
  await fillField(page.getByTestId("field-members-0-notes"), "Line one\nLine two");

  await chooseOption(page.getByTestId("field-members-1-relation"), "child");
  await fillField(page.getByTestId("field-members-1-birthDate"), "2019-08-20");
  await fillField(page.getByTestId("field-members-1-age"), "7");

  await page.getByTestId("precheck").click();
  await expect(page.getByTestId("precheck-issues")).toContainText("Family members #2 · Name", { timeout: 15_000 });

  // Fill item 1 name, save draft, and reload page to verify draft survives reload
  await fillField(page.getByTestId("field-members-1-name"), "Mia Lin");
  await page.getByTestId("save-draft").click();
  await expect(page.locator("p[role=status]")).toContainText(/saved/i, { timeout: 15_000 });

  await page.reload();
  await expect(page.getByTestId("field-members-0-name")).toHaveValue("Alex Lin");
  await expect(page.getByTestId("field-members-0-notes")).toHaveValue("Line one\nLine two");
  await expect(page.getByTestId("field-members-1-name")).toHaveValue("Mia Lin");
  await expect(page.getByTestId("field-members-0-relation").getByRole("radio", { checked: true })).toHaveValue("spouse");
  await expect(page.getByTestId("field-members-1-relation").getByRole("radio", { checked: true })).toHaveValue("child");
  await expect(page.getByTestId("group-members-add")).toBeDisabled();

  // Remove item 1 -> back to 1 item, add re-enabled, remove disabled; then re-add item 1
  await page.getByTestId("group-members-remove-1").click();
  await expect(page.getByTestId("group-members-item-1")).toHaveCount(0);
  await expect(page.getByTestId("group-members-add")).toBeEnabled();
  await expect(page.getByTestId("group-members-remove-0")).toBeDisabled();

  await page.getByTestId("group-members-add").click();
  await fillField(page.getByTestId("field-members-1-name"), "Mia Lin");
  await chooseOption(page.getByTestId("field-members-1-relation"), "child");
  await fillField(page.getByTestId("field-members-1-birthDate"), "2019-08-20");
  await fillField(page.getByTestId("field-members-1-age"), "7");

  // Run precheck -> passes -> request confirmation
  await page.getByTestId("precheck").click();
  await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0, { timeout: 15_000 });
  await page.getByTestId("request-confirmation").click();
  await page.waitForURL(/\/confirm\//);

  // Confirmation page shows both items and preserved multiline content
  await expect(page.getByTestId("confirm-group-members-item-0")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("confirm-group-members-item-0")).toContainText("Alex Lin");
  await expect(page.getByTestId("confirm-group-members-item-0")).toContainText("Spouse");
  await expect(page.getByTestId("confirm-group-members-item-0")).toContainText("Line one");
  await expect(page.getByTestId("confirm-group-members-item-0")).toContainText("Line two");
  await expect(page.getByTestId("confirm-group-members-item-1")).toContainText("Mia Lin");

  // Approve confirmation -> submitted with receipt & status view displays items
  await page.getByTestId("confirm-submit").click();
  await expect(page.getByTestId("status-group-members-item-0")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("status-group-members-item-1")).toContainText("Mia Lin");

  // Existing relocation demo still loads cleanly
  await page.goto("/f/relocation?lang=en");
  await expect(page.locator("h1")).toBeVisible();
  await appCtx.close();
});
