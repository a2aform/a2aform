// Repeated groups (Slice 2) Playwright E2E: a form editor defines a repeated group in the admin
// form editor (min/max items, child fields with four-language labels and select options, reorder),
// sees inline validation for invalid group settings, publishes; an applicant submits two items with
// multiline notes; the reviewer sees the group item by item in the staff console in four languages.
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

async function saveDraft(page: Page, slug: string) {
  const saved = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/forms/" + slug && r.request().method() === "PATCH");
  await page.getByTestId("admin-save").click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByTestId("admin-editor-message")).toBeVisible();
}

test("repeated groups slice 2: editor defines a group in the admin editor; reviewer sees items in the staff console", async ({ browser, playwright }, testInfo) => {
  test.setTimeout(240_000);
  const origin = requireTarget(testInfo);
  const probe = await playwright.request.newContext();
  await requireReachable(testInfo, probe, origin);
  await probe.dispose();
  const slug = ("group-editor-s2-" + testInfo.project.name + "-" + Date.now().toString(36)).slice(0, 79);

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

  // Field 0: applicant name
  await ed.getByTestId("admin-add-field").click();
  await fillField(ed.getByTestId("admin-field-0-key"), "applicantName");
  await ed.getByTestId("admin-field-0-required").check();
  await fillLocalized(ed, "admin-field-0-label", { "zh-CN": "申请人", en: "Applicant", ja: "申請者", es: "Solicitante" });

  // Field 1: repeated group
  await ed.getByTestId("admin-add-field").click();
  await fillField(ed.getByTestId("admin-field-1-key"), "members");
  await ed.getByTestId("admin-field-1-type").selectOption("group");
  await ed.getByTestId("admin-field-1-required").check();
  await fillLocalized(ed, "admin-field-1-label", { "zh-CN": "家庭成员", en: "Family members", ja: "家族メンバー", es: "Familiares" });
  const g = "admin-field-1-group";
  await expect(ed.getByTestId(g)).toBeVisible();
  // A new group starts with one text child; groups cannot be pasted to AI.
  await expect(ed.getByTestId(g + "-child-0")).toBeVisible();
  await expect(ed.getByTestId("admin-field-1").getByText("Allow paste extraction")).toHaveCount(0);
  await fillField(ed.getByTestId(g + "-min"), "1");
  await fillField(ed.getByTestId(g + "-max"), "3");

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

  await ed.getByTestId(g + "-add-child").click();
  const c2 = g + "-child-2";
  await fillField(ed.getByTestId(c2 + "-key"), "notes");
  await ed.getByTestId(c2 + "-type").selectOption("textarea");
  await fillLocalized(ed, c2 + "-label", { "zh-CN": "备注", en: "Notes", ja: "備考", es: "Notas" });

  // Reorder: move notes up once -> name, notes, relation
  await ed.getByTestId(c2 + "-up").click();
  await expect(ed.getByTestId(g + "-child-1-key")).toHaveValue("notes");
  await expect(ed.getByTestId(g + "-child-2-key")).toHaveValue("relation");
  await expect(ed.getByTestId(g + "-issues")).toHaveCount(0);

  await saveDraft(ed, slug);
  await expect(ed.getByTestId("admin-checks-ok")).toBeVisible();
  let draft = (await (await edCtx.request.get(origin + "/api/v1/admin/forms/" + slug)).json()).draft;
  let group = draft.fields.find((f: { key: string }) => f.key === "members");
  expect(group.type).toBe("group");
  expect(group.minItems).toBe(1);
  expect(group.maxItems).toBe(3);
  expect(group.pasteAllowed).toBe(false);
  expect(group.fields.map((c: { key: string }) => c.key)).toEqual(["name", "notes", "relation"]);
  expect(group.fields[1].type).toBe("textarea");
  expect(group.fields[0].label).toEqual({ "zh-CN": "姓名", en: "Name", ja: "氏名", es: "Nombre" });
  expect(group.fields[2].options.map((o: { value: string }) => o.value)).toEqual(["spouse", "child"]);
  expect(group.fields[2].options[1].label.ja).toBe("子");

  // Reload: the group and its children come back for editing
  await ed.reload();
  await ed.getByTestId("admin-field-1-summary").click();
  await expect(ed.getByTestId(g + "-max")).toHaveValue("3");
  await expect(ed.getByTestId(g + "-child-1-key")).toHaveValue("notes");
  await expect(ed.getByTestId(g + "-child-0-label-es")).toHaveValue("Nombre");

  // Invalid settings show inline issues and block publishing
  await fillField(ed.getByTestId(g + "-max"), "0");
  await expect(ed.getByTestId(g + "-issues")).toContainText("GROUP_MAX_ITEMS_INVALID");
  await fillField(ed.getByTestId(g + "-max"), "3");
  await fillField(ed.getByTestId(g + "-min"), "4");
  await expect(ed.getByTestId(g + "-issues").locator("[data-code=GROUP_MAX_ITEMS_INVALID]")).toHaveCount(1);
  await fillField(ed.getByTestId(g + "-min"), "1");
  await fillField(ed.getByTestId(g + "-child-2-key"), "name");
  await expect(ed.getByTestId(g + "-issues").locator("[data-code=FIELD_KEY_DUPLICATE]")).toHaveCount(2);
  await saveDraft(ed, slug);
  await expect(ed.getByTestId("admin-checks-issues")).toContainText("FIELD_KEY_DUPLICATE");
  await expect(ed.getByTestId("admin-checks-issues")).not.toContainText("There is a problem with the definition.");

  // Remove the duplicate child key by restoring relation, then publish
  await fillField(ed.getByTestId(g + "-child-2-key"), "relation");
  await expect(ed.getByTestId(g + "-issues")).toHaveCount(0);
  await saveDraft(ed, slug);
  await expect(ed.getByTestId("admin-checks-ok")).toBeVisible();
  const pub = ed.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/admin/forms/" + slug + "/publish");
  await ed.getByTestId("admin-publish").click();
  expect((await pub).status()).toBe(200);
  await expect(ed.getByTestId("admin-published-link")).toBeVisible();
  draft = (await (await edCtx.request.get(origin + "/api/v1/admin/forms/" + slug)).json()).draft;
  group = draft.fields.find((f: { key: string }) => f.key === "members");
  expect(group.fields.map((c: { key: string }) => c.key)).toEqual(["name", "notes", "relation"]);

  // Applicant submits two items, the first with multiline notes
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
  await fillField(app.getByTestId("field-members-0-notes"), "First line\nSecond line");
  await fillField(app.getByTestId("field-members-1-name"), "Cy Lin");
  await chooseOption(app.getByTestId("field-members-1-relation"), "child");
  await app.getByTestId("precheck").click();
  await expect(app.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0, { timeout: 15_000 });
  await app.getByTestId("request-confirmation").click();
  await app.waitForURL(/\/confirm\//);
  await app.getByTestId("confirm-submit").click();
  await expect(app.getByTestId("status-group-members-item-1")).toBeVisible({ timeout: 15_000 });
  // The status is also shown on /confirm/<id>; wait for the redirect to ?caseId=... before reading the case id.
  await app.waitForURL(/caseId=/);
  const caseId = new URL(app.url()).searchParams.get("caseId") ?? app.url().split("/cases/")[1]?.split(/[/?#]/)[0];
  expect(caseId).toBeTruthy();

  // Reviewer sees items one by one, localized, with line breaks preserved
  const rvCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1") });
  const rv = await rvCtx.newPage();
  const expected = {
    en: { group: "Family members", name: "Name", notes: "Notes", relation: "Relation", spouse: "Spouse", child: "Child", item: "Item #2" },
    "zh-CN": { group: "家庭成员", name: "姓名", notes: "备注", relation: "关系", spouse: "配偶", child: "子女", item: "第 2 项" },
    ja: { group: "家族メンバー", name: "氏名", notes: "備考", relation: "続柄", spouse: "配偶者", child: "子", item: "項目 #2" },
    es: { group: "Familiares", name: "Nombre", notes: "Notas", relation: "Parentesco", spouse: "Cónyuge", child: "Hijo/a", item: "Elemento n.º 2" },
  } as const;
  for (const lang of L) {
    await rv.goto("/staff/cases/" + caseId + "?lang=" + lang);
    const grp = rv.getByTestId("staff-group-members");
    await expect(grp).toBeVisible({ timeout: 15_000 });
    const e = expected[lang];
    await expect(grp.locator("dt[data-field-key=members]")).toHaveText(e.group);
    const item0 = rv.getByTestId("staff-group-members-item-0");
    const item1 = rv.getByTestId("staff-group-members-item-1");
    await expect(item0.locator("dt[data-child-key]")).toHaveText([e.name, e.notes, e.relation]);
    await expect(item0).toContainText("Bo Lin");
    await expect(item0).toContainText(e.spouse);
    await expect(item1).toContainText(e.item);
    await expect(item1).toContainText("Cy Lin");
    await expect(item1).toContainText(e.child);
    const notes = item0.locator("dd[data-child-type=textarea]");
    expect(await notes.textContent()).toBe("First line\nSecond line");
    expect(await notes.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe("pre-wrap");
    await expect(rv.getByTestId("staff-case-fields")).not.toContainText("[object Object]");
    await expect(rv.getByTestId("staff-case-fields")).not.toContainText('"relation"');
  }

  await edCtx.close();
  await appCtx.close();
  await rvCtx.close();
});
