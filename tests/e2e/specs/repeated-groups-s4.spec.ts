// Repeated groups slice 4 Playwright E2E: an applicant submits a form with a repeated group; the
// reviewer asks for a correction on one child of one item (members[1].name) in the staff console;
// the applicant sees only that child editable, cannot resubmit until it changes, fixes it, confirms;
// both receipts and the corrected item stay traceable. Text fills use the read-back helper fillField.
// All data is fictional.
import { expect, test, type Page } from "@playwright/test";
import { storageStateFor } from "../support/auth";
import { requireReachable, requireTarget } from "../support/fixtures";
import { chooseOption, fillField } from "../support/fill";

const L = ["zh-CN", "en", "ja", "es"] as const;
type L4 = Record<(typeof L)[number], string>;

async function fillLocalized(page: Page, prefix: string, values: L4) {
  for (const l of L) await fillField(page.getByTestId(prefix + "-" + l), values[l]);
}

test("repeated groups slice 4: reviewer requests a correction on one child of one item; applicant fixes only that and resubmits", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const origin = requireTarget(testInfo);
  const probe = await playwright.request.newContext();
  await requireReachable(testInfo, probe, origin);
  await probe.dispose();
  const slug = ("group-corr-s4-" + testInfo.project.name + "-" + Date.now().toString(36)).slice(0, 79);

  // Editor defines and publishes a form with a repeated group
  const edCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "editor") });
  const ed = await edCtx.newPage();
  await ed.goto("/admin/forms?lang=en");
  await fillField(ed.getByTestId("admin-create-slug"), slug);
  await ed.getByTestId("admin-create-template").selectOption("blank");
  await ed.getByTestId("admin-create-submit").click();
  await expect(ed.getByTestId("admin-form-editor")).toBeVisible();
  await ed.getByTestId("admin-visibility").selectOption("public");
  await fillLocalized(ed, "admin-title", { "zh-CN": "家庭成员登记", en: "Family members form", ja: "家族情報登録", es: "Registro de familiares" });
  await fillLocalized(ed, "admin-recipient", { "zh-CN": "人事部", en: "HR Department", ja: "人事部", es: "Recursos Humanos" });
  await fillLocalized(ed, "admin-purpose", { "zh-CN": "登记家庭成员", en: "Register family members", ja: "家族を登録します", es: "Registrar familiares" });
  await fillField(ed.getByTestId("admin-reviewer"), "r_hr1");
  await fillField(ed.getByTestId("admin-specialist"), "sp_hr");
  await ed.getByTestId("admin-add-field").click();
  await fillField(ed.getByTestId("admin-field-0-key"), "applicantName");
  await ed.getByTestId("admin-field-0-required").check();
  await fillLocalized(ed, "admin-field-0-label", { "zh-CN": "申请人", en: "Applicant", ja: "申請者", es: "Solicitante" });
  await ed.getByTestId("admin-add-field").click();
  await fillField(ed.getByTestId("admin-field-1-key"), "members");
  await ed.getByTestId("admin-field-1-type").selectOption("group");
  await ed.getByTestId("admin-field-1-required").check();
  await fillLocalized(ed, "admin-field-1-label", { "zh-CN": "家庭成员", en: "Family members", ja: "家族メンバー", es: "Familiares" });
  const g = "admin-field-1-group";
  await fillField(ed.getByTestId(g + "-min"), "1");
  await fillField(ed.getByTestId(g + "-max"), "4");
  const c0 = g + "-child-0";
  await fillField(ed.getByTestId(c0 + "-key"), "name");
  await ed.getByTestId(c0 + "-required").check();
  await fillLocalized(ed, c0 + "-label", { "zh-CN": "姓名", en: "Name", ja: "氏名", es: "Nombre" });
  await ed.getByTestId(g + "-add-child").click();
  const c1 = g + "-child-1";
  await fillField(ed.getByTestId(c1 + "-key"), "relation");
  await ed.getByTestId(c1 + "-type").selectOption("select");
  await ed.getByTestId(c1 + "-required").check();
  await fillLocalized(ed, c1 + "-label", { "zh-CN": "关系", en: "Relation", ja: "続柄", es: "Parentesco" });
  const options: { value: string; label: L4 }[] = [
    { value: "spouse", label: { "zh-CN": "配偶", en: "Spouse", ja: "配偶者", es: "Cónyuge" } },
    { value: "child", label: { "zh-CN": "子女", en: "Child", ja: "子", es: "Hijo/a" } },
  ];
  for (const [oi, o] of options.entries()) {
    await ed.getByTestId(c1 + "-add-option").click();
    await fillField(ed.getByTestId(c1 + "-option-" + oi + "-value"), o.value);
    await fillLocalized(ed, c1 + "-option-" + oi + "-label", o.label);
  }
  const saved = ed.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/forms/" + slug && r.request().method() === "PATCH");
  await ed.getByTestId("admin-save").click();
  expect((await saved).status()).toBe(200);
  await expect(ed.getByTestId("admin-checks-ok")).toBeVisible();
  const pub = ed.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/forms/" + slug + "/publish");
  await ed.getByTestId("admin-publish").click();
  expect((await pub).status()).toBe(200);
  await expect(ed.getByTestId("admin-published-link")).toBeVisible();

  // Applicant submits two family members
  const appCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
  const app = await appCtx.newPage();
  await app.goto("/f/" + slug + "?lang=en");
  await app.getByTestId("start-case").click();
  await expect(app.getByTestId("group-members")).toBeVisible({ timeout: 20_000 });
  await fillField(app.getByTestId("field-applicantName"), "Lin");
  await app.getByTestId("group-members-add").click();
  await app.getByTestId("group-members-add").click();
  await fillField(app.getByTestId("field-members-0-name"), "Bo Lin");
  await chooseOption(app.getByTestId("field-members-0-relation"), "spouse");
  await fillField(app.getByTestId("field-members-1-name"), "Cy Lin");
  await chooseOption(app.getByTestId("field-members-1-relation"), "child");
  await app.getByTestId("precheck").click();
  await expect(app.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0, { timeout: 15_000 });
  await app.getByTestId("request-confirmation").click();
  await app.waitForURL(/\/confirm\//);
  await app.getByTestId("confirm-submit").click();
  await expect(app.getByTestId("status-group-members-item-1")).toBeVisible({ timeout: 15_000 });
  await app.waitForURL(/caseId=/);
  const caseId = new URL(app.url()).searchParams.get("caseId") ?? "";
  expect(caseId).toBeTruthy();

  // Reviewer asks to correct only the name of the second member
  const rvCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1") });
  const rv = await rvCtx.newPage();
  await rv.goto("/staff/cases/" + caseId + "?lang=en");
  await expect(rv.getByTestId("staff-correction-group-members")).toBeVisible({ timeout: 15_000 });
  await expect(rv.getByTestId("staff-correction-key-members")).toBeVisible();
  await expect(rv.getByTestId("staff-correction-key-members[1]")).toBeVisible();
  await rv.getByTestId("staff-correction-key-members[1].name").check();
  await expect(rv.getByTestId("staff-correction-key-members[1].name").locator("xpath=..")).toContainText("Family members · Item #2 · Name");
  await fillField(rv.getByTestId("staff-correction-reason"), "The name of the second family member is misspelled.");
  const corrected = rv.waitForResponse((r) => /\/api\/v1\/cases\/[^/]+\/corrections$/.test(new URL(r.url()).pathname) && r.request().method() === "POST");
  await rv.getByTestId("staff-request-correction").click();
  expect((await corrected).status()).toBe(201);

  // Applicant reopens the case: only the targeted child is editable
  await app.goto("/f/" + slug + "?caseId=" + caseId + "&lang=en");
  const grp = app.getByTestId("correction-group-members");
  await expect(grp).toBeVisible({ timeout: 20_000 });
  await expect(grp).toHaveAttribute("data-scope", "partial");
  await expect(app.getByTestId("correction-group-members-scope")).toContainText("Only “Name” in item #2 can be changed");
  await expect(app.getByTestId("correction-reason")).toContainText("misspelled");
  await expect(app.getByTestId("field-members-1-name")).toHaveValue("Cy Lin");
  await expect(app.getByTestId("field-members-0-name")).toHaveCount(0);
  await expect(app.getByTestId("field-members-1-relation")).toHaveCount(0);
  await expect(app.getByTestId("correction-ro-members-0-name")).toHaveText("Bo Lin");
  await expect(app.getByTestId("correction-ro-members-1-relation")).toHaveText("Child");
  await expect(app.getByTestId("group-members-add")).toHaveCount(0);
  await expect(app.getByTestId("group-members-remove-1")).toHaveCount(0);

  // Without changing the targeted child, precheck blocks resubmission
  await app.getByTestId("precheck").click();
  await expect(app.getByTestId("precheck-issues").locator("[data-code=REPLACEMENT_REQUIRED]")).toHaveCount(1, { timeout: 15_000 });
  await expect(app.getByTestId("precheck-issues")).toContainText("Family members · Item #2 · Name");
  await expect(app.getByTestId("request-confirmation")).toHaveCount(0);

  // Applicant fixes only that child, confirms, and the case is submitted again
  await fillField(app.getByTestId("field-members-1-name"), "Cai Lin");
  await app.getByTestId("precheck").click();
  await expect(app.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0, { timeout: 15_000 });
  await app.getByTestId("request-confirmation").click();
  await app.waitForURL(/\/confirm\//);
  await app.getByTestId("confirm-submit").click();
  await expect(app.getByTestId("receipt-list").locator("li")).toHaveCount(2, { timeout: 15_000 });
  await expect(app.getByTestId("status-group-members-item-1")).toContainText("Cai Lin");
  await expect(app.getByTestId("status-group-members-item-0")).toContainText("Bo Lin");

  // History: reviewer sees the corrected second item and the first item unchanged
  await rv.reload();
  await expect(rv.getByTestId("staff-group-members-item-1")).toContainText("Cai Lin", { timeout: 15_000 });
  await expect(rv.getByTestId("staff-group-members-item-0")).toContainText("Bo Lin");
  // The correction is resolved by the resubmission; the case is back with the reviewer.
  await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "SUBMITTED");

  // Round 24: the resolved item-scoped correction stays visible in the staff case detail history.
  const history = rv.getByTestId("staff-case-corrections").getByTestId("staff-case-correction-history-item");
  await expect(history).toHaveCount(1, { timeout: 15_000 });
  await expect(history.first()).toHaveAttribute("data-state", "RESOLVED");
  await expect(history.first()).toContainText("Family members · Item #2 · Name");
  await expect(history.first()).toContainText("misspelled");
  await expect(history.first()).toContainText("Resolved");
  await expect(history.first().getByTestId("staff-case-correction-requested-at")).toContainText("Requested");
  await expect(history.first().getByTestId("staff-case-correction-resolved-at")).toContainText("Resolved");
  await expect(history.first().getByTestId("staff-case-correction-closure")).toContainText("Resubmitted by the applicant");
  const apiHistory = await rvCtx.request.get(origin + "/api/v1/reviewer/cases/" + caseId);
  expect(apiHistory.status()).toBe(200);
  const apiJson = (await apiHistory.json()) as { correction?: unknown; corrections: Array<{ state: string; keys: string[]; createdAt: string; closedAt?: string }> };
  expect(apiJson.correction).toBeUndefined();
  expect(apiJson.corrections.map((c) => [c.state, c.keys])).toEqual([["CLOSED", ["members[1].name"]]]);
  expect(apiJson.corrections[0]!.closedAt).toBeTruthy();

  // The history is localized in the other three languages too.
  const localized: Record<string, { target: string; resolved: string }> = {
    "zh-CN": { target: "家庭成员 · 第 2 项 · 姓名", resolved: "已补交" },
    ja: { target: "家族メンバー · 項目 #2 · 氏名", resolved: "対応済み" },
    es: { target: "Familiares · Elemento n.º 2 · Nombre", resolved: "Resuelta" },
  };
  for (const [lang, x] of Object.entries(localized)) {
    await rv.goto("/staff/cases/" + caseId + "?lang=" + lang);
    const item = rv.getByTestId("staff-case-correction-history-item").first();
    await expect(item).toContainText(x.target, { timeout: 15_000 });
    await expect(item).toContainText(x.resolved);
  }

  await edCtx.close();
  await appCtx.close();
  await rvCtx.close();
});
