import { expect, test, type Page } from "@playwright/test";
import { storageStateFor } from "../support/auth";
import { requireReachable, requireTarget } from "../support/fixtures";
import { fillField } from "../support/fill";

// Textarea (multi-line text) field type (round 18, fictional data only):
// a form editor adds a textarea field in the admin editor with labels and help in zh-CN, en, ja and es
// (the type name itself is localized), publishes the form, and an applicant fills the multi-line field,
// saves, reloads, runs the precheck (required and minimum length), confirms, gets a receipt, corrects
// the textarea when the reviewer asks, and the reviewer sees the multi-line value with line breaks.
// Values containing markup are shown as text, never rendered as HTML.

const L = ["zh-CN", "en", "ja", "es"] as const;
type L4 = Record<(typeof L)[number], string>;

const TYPE_NAME: L4 = { "zh-CN": "多行文本", en: "Multi-line text", ja: "複数行テキスト", es: "Texto multilínea" };
const DETAILS_LABEL: L4 = { "zh-CN": "使用说明", en: "Usage details", ja: "利用内容の説明", es: "Detalles del uso" };
const DETAILS_HELP: L4 = { "zh-CN": "可分行填写，例如用途、时间和人数。", en: "You may write several lines, e.g. purpose, time and number of people.", ja: "用途、時間、人数などを複数行で記入できます。", es: "Puedes escribir varias líneas, por ejemplo, uso, horario y número de personas." };
const NAME_LABEL: L4 = { "zh-CN": "申请人姓名", en: "Applicant name", ja: "申請者氏名", es: "Nombre del solicitante" };

const FIRST = "第一行：社区读书会 <b>每周六</b>\n第二行：下午两点到四点\n第三行：约 12 人 <script>window.__taXss = 1</script>";
const SHORT = "太短\n了";
const FIXED = "第一行：社区读书会（已补充时段）\n第二行：每周六下午两点到四点\n第三行：约 12 人，需要投影仪 & 幕布";

async function fillLocalized(page: Page, prefix: string, values: L4) {
  for (const l of L) await fillField(page.getByTestId(prefix + "-" + l), values[l]);
}

async function expectMultiline(page: Page, text: string, where: string) {
  const dd = page.locator("dd.a2a-prewrap").filter({ hasText: text.split("\n")[0]! }).first();
  await expect(dd, where).toBeVisible({ timeout: 20_000 });
  expect(await dd.evaluate((e) => (e as HTMLElement).innerText), where).toBe(text);
  expect(await dd.evaluate((e) => getComputedStyle(e).whiteSpace), where).toBe("pre-wrap");
  await expect(dd.locator("b, script"), where).toHaveCount(0);
}

test.describe("Textarea field type (round 18)", () => {
  test("editor adds a textarea; applicant fills, saves, reloads, prechecks, confirms, corrects; staff sees line breaks", async ({ browser, playwright }, testInfo) => {
    test.setTimeout(720_000);
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    const slug = ("ta18-venue-" + testInfo.project.name + "-" + Date.now().toString(36)).slice(0, 79);
    const shots = process.env.TEXTAREA_SHOTS_DIR;

    // Admin editor: create a blank form and add a textarea field with four-language labels and help.
    const edCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "editor") });
    const ed = await edCtx.newPage();
    await ed.goto("/admin/forms");
    await fillField(ed.getByTestId("admin-create-slug"), slug);
    await ed.getByTestId("admin-create-template").selectOption("blank");
    await ed.getByTestId("admin-create-submit").click();
    await expect(ed).toHaveURL(new RegExp("/admin/forms/" + slug + "$"));
    await expect(ed.getByTestId("admin-form-editor")).toBeVisible({ timeout: 30_000 });
    await ed.getByTestId("admin-visibility").selectOption("public");
    await fillLocalized(ed, "admin-title", { "zh-CN": "场地使用申请", en: "Venue use request", ja: "施設利用申請", es: "Solicitud de uso de espacio" });
    await fillLocalized(ed, "admin-recipient", { "zh-CN": "青屿社区中心", en: "Qingyu Community Center", ja: "青嶼コミュニティセンター", es: "Centro Comunitario Qingyu" });
    await fillLocalized(ed, "admin-purpose", { "zh-CN": "登记场地使用申请", en: "Register venue use requests", ja: "施設利用申請を登録します", es: "Registrar solicitudes de uso de espacio" });

    await ed.getByTestId("admin-add-field").click();
    await fillField(ed.getByTestId("admin-field-0-key"), "applicantName");
    await ed.getByTestId("admin-field-0-type").selectOption("text");
    await ed.getByTestId("admin-field-0-required").check();
    await fillLocalized(ed, "admin-field-0-label", NAME_LABEL);

    await ed.getByTestId("admin-add-field").click();
    await fillField(ed.getByTestId("admin-field-1-key"), "usageDetails");
    await ed.getByTestId("admin-field-1-type").selectOption("textarea");
    await ed.getByTestId("admin-field-1-required").check();
    await fillLocalized(ed, "admin-field-1-label", DETAILS_LABEL);
    await fillLocalized(ed, "admin-field-1-help", DETAILS_HELP);

    const saved = ed.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/forms/" + slug && r.request().method() === "PATCH");
    await ed.getByTestId("admin-save").click();
    expect((await saved).status()).toBe(200);

    // The type name is localized in the editor in all four languages.
    for (const lang of L) {
      await ed.goto("/admin/forms/" + slug + "?lang=" + lang);
      await ed.getByTestId("admin-form-editor").waitFor();
      const summary = ed.getByTestId("admin-field-1-summary");
      if (await summary.count()) {
        const details = summary.locator("xpath=..");
        if (!(await details.evaluate((e) => (e as HTMLDetailsElement).open))) await summary.click();
      }
      await expect(ed.getByTestId("admin-field-1-type")).toHaveValue("textarea");
      await expect(ed.getByTestId("admin-field-1-type").locator("option[value=textarea]")).toHaveText(TYPE_NAME[lang]);
      await expect(ed.getByTestId("admin-field-1-label-en")).toHaveValue(DETAILS_LABEL.en);
      if (shots && testInfo.project.name === "chromium") await ed.screenshot({ path: shots + "/editor-" + lang + ".png", fullPage: true });
    }

    await ed.getByTestId("admin-add-rule").selectOption("length");
    await ed.getByTestId("admin-rule-0-key0").selectOption("usageDetails");
    await fillField(ed.getByTestId("admin-rule-0-minLength"), "10");
    await fillField(ed.getByTestId("admin-rule-0-maxLength"), "500");
    await fillField(ed.getByTestId("admin-reviewer"), "r_hr1");
    await fillField(ed.getByTestId("admin-specialist"), "sp_hr");
    const saved2 = ed.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/forms/" + slug && r.request().method() === "PATCH");
    await ed.getByTestId("admin-save").click();
    expect((await saved2).status()).toBe(200);
    await expect(ed.getByTestId("admin-checks-ok")).toBeVisible({ timeout: 30_000 });
    const draft = (await (await edCtx.request.get(origin + "/api/v1/admin/forms/" + slug)).json()).draft;
    const detailsField = draft.fields.find((f: { key: string }) => f.key === "usageDetails");
    expect(detailsField.type).toBe("textarea");
    expect(detailsField.label).toEqual(DETAILS_LABEL);
    expect(detailsField.help).toEqual(DETAILS_HELP);
    expect(draft.rules[0]).toMatchObject({ op: "length", keys: ["usageDetails"], minLength: 10, maxLength: 500 });

    const pub = ed.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/forms/" + slug + "/publish");
    await ed.getByTestId("admin-publish").click();
    expect((await pub).status()).toBe(200);
    await expect(ed.getByTestId("admin-published-link")).toBeVisible();
    await edCtx.close();

    // Applicant: the textarea renders as a multi-line control in every language with its label and help.
    const appCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
    const page = await appCtx.newPage();
    await page.goto("/f/" + slug + "?lang=zh-CN");
    await page.getByTestId("start-case").click();
    await page.waitForURL(/caseId=/);
    const caseId = new URL(page.url()).searchParams.get("caseId") ?? "";
    expect(caseId).not.toBe("");
    for (const lang of L) {
      await page.goto("/f/" + slug + "?caseId=" + caseId + "&lang=" + lang);
      const area = page.getByTestId("field-usageDetails");
      await expect(area).toBeVisible({ timeout: 20_000 });
      expect(await area.evaluate((e) => e.tagName)).toBe("TEXTAREA");
      await expect(page.locator('label[for="field-usageDetails"]')).toContainText(DETAILS_LABEL[lang]);
      await expect(page.locator("main")).toContainText(DETAILS_HELP[lang]);
      expect(await page.getByTestId("field-applicantName").evaluate((e) => e.tagName)).toBe("INPUT");
    }

    // Required textarea missing.
    await page.goto("/f/" + slug + "?caseId=" + caseId + "&lang=zh-CN");
    await page.getByTestId("precheck").click();
    await expect(page.getByTestId("precheck-issues")).toContainText(DETAILS_LABEL["zh-CN"]);

    // Fill, save, reload: line breaks persist.
    await fillField(page.getByTestId("field-applicantName"), "林夏");
    await fillField(page.getByTestId("field-usageDetails"), FIRST);
    await page.getByTestId("save-draft").click();
    await expect(page.getByTestId("save-draft")).toBeEnabled();
    await page.reload();
    await expect(page.getByTestId("field-usageDetails")).toHaveValue(FIRST);
    if (shots && testInfo.project.name === "chromium") await page.screenshot({ path: shots + "/applicant-form-zh-CN.png", fullPage: true });

    // Minimum length applies to the textarea.
    await fillField(page.getByTestId("field-usageDetails"), SHORT);
    await page.getByTestId("save-draft").click();
    await page.getByTestId("precheck").click();
    await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).not.toHaveCount(0);
    await fillField(page.getByTestId("field-usageDetails"), FIRST);
    await page.getByTestId("save-draft").click();
    await page.getByTestId("precheck").click();
    await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0);
    await page.getByTestId("request-confirmation").click();
    await page.waitForURL(/\/confirm\//);
    const confirmUrl = new URL(page.url()).pathname;

    // Confirmation page: line breaks preserved, markup shown as text, in four languages.
    for (const lang of L) {
      await page.goto(confirmUrl + "?lang=" + lang);
      await expect(page.getByTestId("confirm-submit")).toBeVisible({ timeout: 20_000 });
      await expect(page.locator("main")).toContainText(DETAILS_LABEL[lang]);
      await expectMultiline(page, FIRST, "confirmation " + lang);
      if (shots && testInfo.project.name === "chromium") await page.screenshot({ path: shots + "/confirm-" + lang + ".png", fullPage: true });
    }
    expect(await page.evaluate(() => (window as unknown as { __taXss?: number }).__taXss)).toBeUndefined();
    await page.goto(confirmUrl + "?lang=zh-CN");
    await page.getByTestId("confirm-submit").click();
    await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(1);

    // Status page / receipt view shows the submitted multi-line value.
    for (const lang of L) {
      await page.goto("/f/" + slug + "?caseId=" + caseId + "&lang=" + lang);
      await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(1);
      await expectMultiline(page, FIRST, "status " + lang);
    }
    if (shots && testInfo.project.name === "chromium") await page.screenshot({ path: shots + "/status-receipt-zh-CN.png", fullPage: true });

    // Reviewer sees the multi-line value, then asks to correct the textarea.
    const rvCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1") });
    const rv = await rvCtx.newPage();
    for (const lang of L) {
      await rv.goto("/staff/cases/" + caseId + "?lang=" + lang);
      const dd = rv.locator("[data-testid=staff-case-fields] dd[data-field-type=textarea]");
      await expect(dd).toHaveCount(1);
      expect(await dd.evaluate((e) => (e as HTMLElement).innerText), "staff " + lang).toBe(FIRST);
      expect(await dd.evaluate((e) => getComputedStyle(e).whiteSpace)).toBe("pre-wrap");
      await expect(dd.locator("b, script")).toHaveCount(0);
    }
    if (shots && testInfo.project.name === "chromium") await rv.screenshot({ path: shots + "/staff-detail-zh-CN.png", fullPage: true });
    await rv.goto("/staff/cases/" + caseId + "?lang=zh-CN");
    await rv.getByTestId("staff-correction-key-usageDetails").check();
    await fillField(rv.getByTestId("staff-correction-reason"), "请补充具体使用时段（虚构测试）。");
    await rv.getByTestId("staff-request-correction").click();
    await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "NEEDS_INFO");

    // Correction view: the textarea is editable as a multi-line control in every language.
    for (const lang of L) {
      await page.goto("/f/" + slug + "?lang=" + lang);
      await page.getByTestId("resume-case-" + caseId).click();
      await expect(page.getByTestId("correction-reason")).toBeVisible({ timeout: 20_000 });
      const area = page.locator("#cor-usageDetails");
      await expect(area).toBeVisible({ timeout: 20_000 });
      expect(await area.evaluate((e) => e.tagName), "correction " + lang).toBe("TEXTAREA");
      await expect(area).toHaveValue(FIRST);
      if (shots && testInfo.project.name === "chromium") await page.screenshot({ path: shots + "/correction-" + lang + ".png", fullPage: true });
    }
    await fillField(page.locator("#cor-usageDetails"), FIXED);
    await page.getByTestId("precheck").click();
    await page.getByTestId("request-confirmation").click();
    await page.waitForURL(/\/confirm\//);
    // A correction confirmation leads with the changes; the full summary is collapsed when there are
    // changed attachments, otherwise it is shown. Either way the corrected value is checked on the status page.
    const showAll = page.getByRole("button", { name: /查看完整申请|View full application|申請内容をすべて表示|Ver solicitud completa/ });
    if ((await page.locator("dd.a2a-prewrap").count()) === 0 && (await showAll.count()) > 0) await showAll.first().click();
    if ((await page.locator("dd.a2a-prewrap").count()) > 0) await expectMultiline(page, FIXED, "correction confirmation");
    await page.getByTestId("confirm-submit").click();
    await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(2);
    await expectMultiline(page, FIXED, "status after correction");

    await rv.goto("/staff/cases/" + caseId + "?lang=en");
    const dd2 = rv.locator("[data-testid=staff-case-fields] dd[data-field-type=textarea]");
    await expect(dd2).toHaveCount(1);
    expect(await dd2.evaluate((e) => (e as HTMLElement).innerText)).toBe(FIXED);
    await rv.getByTestId("staff-accept").click();
    await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "ACCEPTED");
    await appCtx.close();
    await rvCtx.close();
  });
});
