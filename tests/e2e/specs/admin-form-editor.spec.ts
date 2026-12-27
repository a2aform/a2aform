import { expect, test, type Page } from "@playwright/test";
import { requireReachable, requireTarget } from "../support/fixtures";
import { storageStateFor } from "../support/auth";
import { chooseOption, fillField } from "../support/fill";

// Admin form management in the SPA (/admin/forms, /admin/forms/:slug):
// a form editor creates a new fictional form type from scratch in the browser, adds fields in four
// languages, configures generic validation rules, previews, publishes, and an applicant fills and
// submits it on the web. The assigned reviewer then sees the submitted application.
// All data is fictional.

const L = ["zh-CN", "en", "ja", "es"] as const;
type L4 = Record<(typeof L)[number], string>;

function pdfWithText(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${text.replace(/[()\\]/g, "")}) Tj ET`;
  return Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n` +
      `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n` +
      `3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n` +
      `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n%%EOF\n`,
    "utf8",
  );
}

async function fillLocalized(page: Page, prefix: string, values: L4) {
  for (const l of L) await fillField(page.getByTestId(`${prefix}-${l}`), values[l]);
}

async function addField(page: Page, index: number, f: { key: string; type: string; required?: boolean; label: L4 }) {
  await page.getByTestId("admin-add-field").click();
  const p = `admin-field-${index}`;
  await fillField(page.getByTestId(`${p}-key`), f.key);
  await page.getByTestId(`${p}-type`).selectOption(f.type);
  if (f.required) await page.getByTestId(`${p}-required`).check();
  await fillLocalized(page, `${p}-label`, f.label);
}

async function addRule(page: Page, index: number, op: string) {
  await page.getByTestId("admin-add-rule").selectOption(op);
  await expect(page.getByTestId(`admin-rule-${index}`)).toBeVisible();
}

/** Wait until the admin form list has finished loading (table or empty state), so later steps see a settled page. */
async function waitForFormsList(page: Page) {
  await expect(page.getByTestId("admin-forms-page")).toBeVisible();
  await expect(page.getByTestId("admin-forms-table").or(page.getByTestId("admin-forms-empty"))).toBeVisible();
  await expect(page.getByTestId("admin-forms-page").getByRole("status")).toHaveCount(0);
}

test.describe("Admin form editor (SPA)", () => {
  test("editor creates, configures and publishes a new form type; applicant submits on the web; reviewer sees it", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    const slug = `workshop-signup-${testInfo.project.name}-${Date.now().toString(36)}`.slice(0, 79);

    const edCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "editor") });
    const ed = await edCtx.newPage();
    await ed.goto("/admin/forms");
    await waitForFormsList(ed);

    // Create from scratch (blank template)
    await fillField(ed.getByTestId("admin-create-slug"), slug);
    await ed.getByTestId("admin-create-template").selectOption("blank");
    await ed.getByTestId("admin-create-submit").click();
    await expect(ed).toHaveURL(new RegExp(`/admin/forms/${slug}$`));
    await expect(ed.getByTestId("admin-form-editor")).toBeVisible();

    await ed.getByTestId("admin-visibility").selectOption("public");
    await fillLocalized(ed, "admin-title", { "zh-CN": "工作坊报名", en: "Workshop signup", ja: "ワークショップ申込", es: "Inscripción al taller" });
    await fillLocalized(ed, "admin-recipient", { "zh-CN": "青屿社区中心", en: "Qingyu Community Center", ja: "青嶼コミュニティセンター", es: "Centro Comunitario Qingyu" });
    await fillLocalized(ed, "admin-purpose", { "zh-CN": "登记工作坊报名信息", en: "Register workshop signups", ja: "ワークショップの申込を登録します", es: "Registrar inscripciones al taller" });

    await addField(ed, 0, { key: "participantName", type: "text", required: true, label: { "zh-CN": "参加人姓名", en: "Participant name", ja: "参加者氏名", es: "Nombre del participante" } });
    await addField(ed, 1, { key: "signupCode", type: "text", required: true, label: { "zh-CN": "报名编号", en: "Signup code", ja: "申込番号", es: "Código de inscripción" } });
    await addField(ed, 2, { key: "seats", type: "number", required: true, label: { "zh-CN": "座位数", en: "Number of seats", ja: "席数", es: "Número de plazas" } });
    await addField(ed, 3, { key: "attendance", type: "select", required: true, label: { "zh-CN": "参加方式", en: "Attendance", ja: "参加方法", es: "Asistencia" } });
    const options: { value: string; label: L4 }[] = [
      { value: "onsite", label: { "zh-CN": "现场", en: "On site", ja: "会場", es: "Presencial" } },
      { value: "online", label: { "zh-CN": "线上", en: "Online", ja: "オンライン", es: "En línea" } },
    ];
    for (const [oi, o] of options.entries()) {
      await ed.getByTestId("admin-field-3-add-option").click();
      await fillField(ed.getByTestId(`admin-field-3-option-${oi}-value`), o.value);
      await fillLocalized(ed, `admin-field-3-option-${oi}-label`, o.label);
    }
    await addField(ed, 4, { key: "onlineNote", type: "text", label: { "zh-CN": "线上参加说明", en: "Online attendance note", ja: "オンライン参加の備考", es: "Nota de asistencia en línea" } });
    await addField(ed, 5, { key: "signupSheet", type: "attachment", required: true, label: { "zh-CN": "报名表扫描件", en: "Signup sheet scan", ja: "申込書の写し", es: "Copia de la hoja de inscripción" } });
    await fillField(ed.getByTestId("admin-field-5-maxmb"), "5");
    await ed.getByTestId("admin-field-5-media-png").uncheck();

    await addRule(ed, 0, "length");
    await ed.getByTestId("admin-rule-0-key0").selectOption("participantName");
    await fillField(ed.getByTestId("admin-rule-0-minLength"), "2");
    await fillField(ed.getByTestId("admin-rule-0-maxLength"), "40");
    await addRule(ed, 1, "pattern");
    await ed.getByTestId("admin-rule-1-key0").selectOption("signupCode");
    await fillField(ed.getByTestId("admin-rule-1-pattern"), "WS-[0-9]{4}");
    await addRule(ed, 2, "numericRange");
    await ed.getByTestId("admin-rule-2-key0").selectOption("seats");
    await fillField(ed.getByTestId("admin-rule-2-min"), "1");
    await fillField(ed.getByTestId("admin-rule-2-max"), "5");
    await addRule(ed, 3, "requiredWhen");
    await ed.getByTestId("admin-rule-3-key0").selectOption("onlineNote");
    await ed.getByTestId("admin-rule-3-whenkey").selectOption("attendance");
    await fillField(ed.getByTestId("admin-rule-3-whenequals"), "online");
    await addRule(ed, 4, "attachmentMatchesField");
    await ed.getByTestId("admin-rule-4-key0").selectOption("signupCode");
    await ed.getByTestId("admin-rule-4-key1").selectOption("signupSheet");

    await fillField(ed.getByTestId("admin-reviewer"), "r_hr1");
    await fillField(ed.getByTestId("admin-specialist"), "sp_hr");

    const saved = ed.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/forms/${slug}` && r.request().method() === "PATCH");
    await ed.getByTestId("admin-save").click();
    expect((await saved).status()).toBe(200);
    await expect(ed.getByTestId("admin-editor-message")).toBeVisible();
    await expect(ed.getByTestId("admin-checks-ok")).toBeVisible();

    const draft = (await (await edCtx.request.get(`${origin}/api/v1/admin/forms/${slug}`)).json()).draft;
    expect(draft.fields.map((f: { key: string }) => f.key)).toEqual(["participantName", "signupCode", "seats", "attendance", "onlineNote", "signupSheet"]);
    const sheet = draft.fields.find((f: { key: string }) => f.key === "signupSheet");
    expect(sheet.maxBytes).toBe(5 * 1024 * 1024);
    expect([...sheet.acceptedMediaTypes].sort()).toEqual(["application/pdf", "image/jpeg"]);
    expect(draft.rules.map((r: { op: string }) => r.op)).toEqual(["length", "pattern", "numericRange", "requiredWhen", "attachmentMatchesField"]);
    expect(draft.rules[3].when).toEqual({ key: "attendance", equals: "online" });

    await ed.getByTestId("admin-preview").click();
    await expect(ed.getByTestId("admin-preview-panel")).toBeVisible();
    for (const [l, label] of [["en", "Participant name"], ["ja", "参加者氏名"], ["es", "Nombre del participante"], ["zh-CN", "参加人姓名"]] as const) {
      await ed.getByTestId("admin-preview-locale").selectOption(l);
      await expect(ed.getByTestId("admin-preview-normal")).toContainText(label);
    }
    await expect(ed.getByTestId("admin-preview-rules").locator("li")).toHaveCount(5);

    const pub = ed.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/forms/${slug}/publish`);
    await ed.getByTestId("admin-publish").click();
    expect((await pub).status()).toBe(200);
    await expect(ed.getByTestId("admin-published-link")).toBeVisible();
    await expect(ed.getByTestId("admin-versions").locator("li")).toHaveCount(1);

    // Channels: enable MCP after publishing, then disable it again
    for (const expected of [true, false]) {
      const ch = ed.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/forms/${slug}/channels`);
      await ed.getByTestId("admin-channel-mcp-toggle").click();
      expect((await ch).status()).toBe(200);
      await expect.poll(async () => (await (await edCtx.request.get(`${origin}/api/v1/admin/forms/${slug}`)).json()).channels.mcp).toBe(expected);
    }

    // Applicant opens the form link, fills and submits on the web
    const appCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
    const app = await appCtx.newPage();
    const pageErrors: string[] = [];
    app.on("pageerror", (e) => pageErrors.push(String(e)));
    await app.goto(`/f/${slug}`);
    await expect(app.getByText("工作坊报名").first()).toBeVisible();
    await app.getByTestId("start-case").click();
    await expect(app).toHaveURL(/caseId=|\/cases\//);
    await fillField(app.getByTestId("field-participantName"), "林夏");
    await fillField(app.getByTestId("field-signupCode"), "WS-2048");
    await fillField(app.getByTestId("field-seats"), "2");
    await chooseOption(app.getByTestId("field-attendance"), "onsite");
    await app.getByTestId("save-draft").click();
    const uploaded = app.waitForResponse((r) => /\/attachments$/.test(new URL(r.url()).pathname) && r.request().method() === "POST");
    await app.getByTestId("upload-signupSheet").setInputFiles({ name: "signup-WS-2048.pdf", mimeType: "application/pdf", buffer: pdfWithText("Signup code: WS-2048") });
    expect((await uploaded).status()).toBe(200);
    await app.getByTestId("precheck").click();
    await expect(app.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0);
    await app.getByTestId("request-confirmation").click();
    await expect(app).toHaveURL(/\/confirm\//);
    await app.getByTestId("confirm-submit").click();
    await expect(app.getByTestId("receipt-list").locator("li")).toHaveCount(1);
    await expect(app.getByTestId("case-status")).toHaveAttribute("data-status", "SUBMITTED");
    const caseId = new URL(app.url()).searchParams.get("caseId") ?? app.url().split("/cases/")[1]?.split(/[/?#]/)[0];
    expect(caseId).toBeTruthy();
    expect(pageErrors).toEqual([]);

    // Reviewer sees the submitted application
    const rvCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1") });
    const rv = await rvCtx.newPage();
    await rv.goto("/staff");
    await expect(rv.getByTestId(`staff-case-${caseId}`)).toBeVisible();

    // Publishing a changed draft creates v2 while the submitted case stays on v1
    await ed.reload();
    await fillField(ed.getByTestId("admin-title-en"), "Workshop signup form");
    const saved2 = ed.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/forms/${slug}` && r.request().method() === "PATCH");
    await ed.getByTestId("admin-save").click();
    expect((await saved2).status()).toBe(200);
    await expect(ed.getByTestId("admin-publish")).toBeEnabled();
    const pub2 = ed.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/forms/${slug}/publish`);
    await ed.getByTestId("admin-publish").click();
    expect((await pub2).status()).toBe(200);
    await expect(ed.getByTestId("admin-versions").locator("li")).toHaveCount(2);
    const caseView = await (await appCtx.request.get(`${origin}/api/v1/cases/${caseId}`)).json();
    expect(caseView.formVersion).toBe(1);

    await edCtx.close();
    await appCtx.close();
    await rvCtx.close();
  });

  test("sample template creates a draft with the sample fields and rules; non-editors cannot open the editor", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    const slug = `expense-sample-${testInfo.project.name}-${Date.now().toString(36)}`.slice(0, 79);
    const edCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "editor") });
    const ed = await edCtx.newPage();
    await ed.goto("/admin/forms");
    await waitForFormsList(ed);
    await fillField(ed.getByTestId("admin-create-slug"), slug);
    await ed.getByTestId("admin-create-template").selectOption("expense-claim");
    await ed.getByTestId("admin-create-submit").click();
    await expect(ed.getByTestId("admin-form-editor")).toBeVisible();
    const draft = (await (await edCtx.request.get(`${origin}/api/v1/admin/forms/${slug}`)).json()).draft;
    expect(draft.fields.length).toBeGreaterThan(3);
    expect(draft.rules.map((r: { op: string }) => r.op)).toContain("compare");
    expect(draft.manualReviewFieldKey).toBe("invoiceFile");
    await expect(ed.getByTestId("admin-manual-review-field")).toHaveValue("invoiceFile");

    await ed.goto("/admin/forms");
    await waitForFormsList(ed);
    await fillField(ed.getByTestId("admin-create-slug"), "Bad Slug!");
    await ed.getByTestId("admin-create-submit").click();
    await expect(ed.getByTestId("admin-create-error")).toBeVisible();

    const apCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
    const ap = await apCtx.newPage();
    await ap.goto(`/admin/forms/${slug}`);
    await expect(ap.getByTestId("admin-editor-load-error")).toBeVisible();
    await expect(ap.getByTestId("admin-form-editor")).toHaveCount(0);
    await edCtx.close();
    await apCtx.close();
  });
});
