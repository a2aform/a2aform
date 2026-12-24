import { expect, test, type Page } from "@playwright/test";
import { requireReachable, requireTarget } from "../support/fixtures";
import { storageStateFor } from "../support/auth";

// The document language (<html lang>) must follow the active UI language on every
// user-visible SPA page: on first load with ?lang=, with a saved preference, and after
// using the language switcher. Values are BCP 47: zh-CN, en, ja, es.

const L = ["zh-CN", "en", "ja", "es"] as const;

async function htmlLang(page: Page): Promise<string> {
  return page.evaluate(() => document.documentElement.lang);
}

test.describe("Document language follows the active language", () => {
  test("?lang= sets <html lang> on home, applicant, my cases, staff, admin and form not-found pages", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();

    const pages: { path: string; state?: string; text?: Record<(typeof L)[number], string> }[] = [
      { path: "/" },
      { path: "/f/relocation" },
      { path: "/f/no-such-form-html-lang", text: { "zh-CN": "找不到表单或表单不可用", en: "Form not found or unavailable", ja: "フォームが見つからないか、利用できません", es: "Formulario no encontrado o no disponible" } },
      { path: "/me/cases", state: storageStateFor(testInfo, "applicantA") },
      { path: "/staff/inbox", state: storageStateFor(testInfo, "reviewerA1") },
      { path: "/admin/forms", state: storageStateFor(testInfo, "editor") },
      { path: "/admin/forms/relocation", state: storageStateFor(testInfo, "editor") },
    ];
    // ?lang= wins over any saved preference and does not change it, so one context (and page) per
    // signed-in identity is enough: no saved preference can leak between the URLs checked here.
    // Reusing contexts keeps WebKit well under the timeout (it used to open 28 fresh contexts).
    const contexts = new Map<string, { page: Page; close: () => Promise<void> }>();
    try {
      for (const pg of pages) {
        const key = pg.state ?? "";
        let entry = contexts.get(key);
        if (!entry) {
          const ctx = await browser.newContext({ baseURL: origin, locale: "zh-CN", ...(pg.state ? { storageState: pg.state } : {}) });
          entry = { page: await ctx.newPage(), close: () => ctx.close() };
          contexts.set(key, entry);
        }
        const page = entry.page;
        for (const l of L) {
          const res = await page.goto(`${pg.path}?lang=${encodeURIComponent(l)}`);
          expect(res?.status(), pg.path).toBe(200);
          if (pg.text) {
            // The form not-found page has no language switcher; its heading shows the active language.
            await expect(page.getByTestId("form-unavailable").getByRole("heading", { level: 1 })).toHaveText(pg.text[l]);
          } else {
            await expect(page.locator("select.a2a-lang-select").first()).toHaveValue(l);
          }
          await expect.poll(() => htmlLang(page), { message: `${pg.path} ?lang=${l}` }).toBe(l);
        }
      }
    } finally {
      for (const entry of contexts.values()) await entry.close();
    }
  });

  test("language switcher updates <html lang>, and the saved language applies on the next load", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();

    const pages: { path: string; state?: string }[] = [
      { path: "/" },
      { path: "/f/relocation" },
      { path: "/me/cases", state: storageStateFor(testInfo, "applicantA") },
      { path: "/staff/inbox", state: storageStateFor(testInfo, "reviewerA1") },
      { path: "/admin/forms/relocation", state: storageStateFor(testInfo, "editor") },
    ];
    for (const pg of pages) {
      const ctx = await browser.newContext({ baseURL: origin, locale: "zh-CN", ...(pg.state ? { storageState: pg.state } : {}) });
      const page = await ctx.newPage();
      await page.goto(pg.path);
      const select = page.locator("select.a2a-lang-select").first();
      await expect(select).toBeVisible();
      for (const l of ["en", "ja", "es", "zh-CN"] as const) {
        await select.selectOption(l);
        await expect.poll(() => htmlLang(page), { message: `${pg.path} switch to ${l}` }).toBe(l);
      }
      // Saved preference (home / staff / admin switchers persist it) is reflected on reload without ?lang=.
      await page.goto("/");
      await page.locator("select.a2a-lang-select").first().selectOption("ja");
      await expect.poll(() => htmlLang(page)).toBe("ja");
      await page.goto(pg.path);
      await expect(page.locator("select.a2a-lang-select").first()).toHaveValue("ja");
      await expect.poll(() => htmlLang(page), { message: `${pg.path} reload with saved ja` }).toBe("ja");
      // ?lang= still wins over the saved preference.
      await page.goto(`${pg.path}?lang=es`);
      await expect.poll(() => htmlLang(page), { message: `${pg.path} ?lang=es over saved ja` }).toBe("es");
      await ctx.close();
    }
  });
});
