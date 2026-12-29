import { selectedLanguage, switchLanguage } from "../support/fill";
import { expect, test } from "@playwright/test";
import { FILES, LOCALES, SLUG, interpolate, manifest, messages, requireReachable, requireTarget, trace } from "../support/fixtures";
import { Api } from "../support/api";
import { storageStateFor } from "../support/auth";

test.describe("AF-004 四种语言使用同一套数据", () => {
  test("AF-004 switching locale keeps field keys, values, caseId and version", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const ctx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
    await requireReachable(testInfo, ctx, origin);
    const api = new Api(ctx, origin);
    const created = await api.createCase(SLUG, manifest("zh-CN").formVersion);
    expect(created.status).toBe(201);
    const caseId = created.body.caseId;
    const fields = trace().steps.find((s) => s.step === 5)!.request.body.fields;
    const saved = await api.patchCase(caseId, { version: 1, fields });
    expect(saved.status).toBe(200);

    const labels = new Set<string>();
    for (const locale of LOCALES) {
      const m = await api.manifest(SLUG, locale);
      expect((m.headers["content-language"] || "").toLowerCase()).toBe(locale.toLowerCase());
      labels.add(m.body.fields.find((f: any) => f.key === "leaseNo").label);
      const c = await api.getCase(caseId, locale);
      expect(c.body.caseId).toBe(caseId);
      expect(c.body.version).toBe(saved.body.version);
      expect(c.body.fields).toEqual(saved.body.fields);
      expect(c.body.fields.leaseNo).toBe("ZL-2846");
    }
    expect(labels.size, "labels must differ across the four locales").toBe(LOCALES.length);
    const fr = await api.manifest(SLUG, "fr");
    expect((fr.headers["content-language"] || "").toLowerCase()).toBe("zh-cn");
    await ctx.dispose();
  });
});

test.describe("AF-005 四语错误提示与变量", () => {
  for (const locale of LOCALES) {
    test(`AF-005 ${locale} mismatch message names both contract numbers`, async ({ playwright }, testInfo) => {
      const origin = requireTarget(testInfo);
      const ctx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "applicantA") });
      await requireReachable(testInfo, ctx, origin);
      const api = new Api(ctx, origin, locale);
      const created = await api.createCase(SLUG, manifest(locale).formVersion);
      const caseId = created.body.caseId;
      const fields = trace().steps.find((s) => s.step === 5)!.request.body.fields;
      let r = await api.patchCase(caseId, { version: 1, fields });
      r = await api.upload(caseId, r.body.version, "leasePages", FILES.leasePages);
      r = await api.upload(caseId, r.body.version, "signedProof", FILES.wrongProof);
      const pc = await api.precheck(caseId, r.body.version, locale);
      expect(pc.status).toBe(200);
      expect((pc.headers["content-language"] || "").toLowerCase()).toBe(locale.toLowerCase());
      const issue = pc.body.issues.find((i: any) => i.code === "LEASE_NO_MISMATCH");
      expect(issue).toBeTruthy();
      const expectedText = interpolate(messages(locale)["issue.LEASE_NO_MISMATCH"], { actual: "ZL-1730", expected: "ZL-2846" });
      expect(issue.message).toBe(expectedText);
      expect(issue.message).not.toMatch(/\{\w+\}/);
      expect(issue.suggestion.trim()).not.toBe("");
      await ctx.dispose();
    });
  }
});

test.describe("AF-035 长文本与移动端辅助操作", () => {
  test("AF-035 homepage keyboard reaches the language picker at 320px", async ({ page, browserName }, testInfo) => {
    const origin = requireTarget(testInfo);
    await requireReachable(testInfo, page.request, origin);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto(origin + "/");
    const picker = page.getByTestId("language-switcher");
    await expect(picker).toHaveRole("combobox");
    await expect(picker).toHaveAccessibleName(/.+/);
    const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    for (let i = 0; i < 8 && !(await picker.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press(tab);
    }
    await expect(picker).toBeFocused();
    for (const locale of LOCALES) {
      await switchLanguage(page, locale);
      await expect(picker).toBeInViewport();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    }
    await picker.focus();
    await page.keyboard.press(tab);
    await expect(picker).not.toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  });

  test("AF-035 narrow viewport keeps long labels and language switch reachable by keyboard", async ({ page, browserName }, testInfo) => {
    const origin = requireTarget(testInfo);
    await requireReachable(testInfo, page.request, origin);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto(`${origin}/f/${SLUG}?lang=zh-CN`);
    // The SPA renders "Loading…" first; check layout and keyboard focus only after the form page itself is rendered.
    await expect(page.locator("main").first()).toBeVisible({ timeout: 15000 });
    const languages = page.getByTestId("language-switcher");
    await expect(languages).toBeVisible({ timeout: 15000 });
    const html = page.locator("html");
    // macOS WebKit uses Option+Tab to include links, buttons and radio groups.
    const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    await expect(languages).toHaveRole("radiogroup");
    const selected = selectedLanguage(page);
    for (let i = 0; i < 8 && !(await selected.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press(tab);
    }
    await expect(selected).toBeFocused();
    for (const locale of ["en", "ja", "es"] as const) {
      const choice = languages.locator(`input[type="radio"][value="${locale}"]`);
      await page.keyboard.press("ArrowRight");
      await expect(choice).toBeFocused();
      await expect(choice).toBeChecked();
      await expect(html).toHaveAttribute("lang", locale);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${locale} has no horizontal scrolling at 320px`).toBeLessThanOrEqual(0);
    }
    await page.keyboard.press(tab);
    await expect(languages.locator(":focus")).toHaveCount(0);
    const focused = await page.evaluate(() => document.activeElement?.tagName ?? "");
    expect(focused).not.toBe("BODY");
  });
});
