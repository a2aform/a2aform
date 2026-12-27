import { expect, test, type Page } from "@playwright/test";
import { chooseOption, switchLanguage } from "../support/fill";
import { LOCALES, requireReachable, requireTarget } from "../support/fixtures";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Regression for the homepage defect seen on the staging deployment:
// the navigation appeared twice, and the page used browser-default styling
// because the shell used class names (shell/topbar/card/...) that no stylesheet defines.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RAW_KEY = /\b(?:nav|home|app|a11y|locale|error)\.[a-zA-Z][a-zA-Z.]*\b/;

function dict(locale: string): Record<string, string> {
  return JSON.parse(readFileSync(path.join(REPO_ROOT, "fixtures/locales", locale + ".json"), "utf8"));
}

async function openHome(page: Page, origin: string, locale: string) {
  await page.goto(origin + "/");
  await expect(page.locator("main h1")).toBeVisible({ timeout: 15000 });
  // The homepage language comes from the saved choice, then the browser language; pick it with the switcher.
  await switchLanguage(page, locale);
}

test.describe("Homepage navigation and styling", () => {
  for (const locale of LOCALES) {
    test("homepage " + locale + ": each navigation target appears once and no raw translation keys", async ({ page }, testInfo) => {
      const origin = requireTarget(testInfo);
      await requireReachable(testInfo, page.request, origin);
      await openHome(page, origin, locale);
      const m = dict(locale);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);

      const text = await page.locator("body").innerText();
      expect(text, "no raw translation keys on the homepage").not.toMatch(RAW_KEY);

      for (const key of ["home.openDemo", "nav.myCases", "nav.staff", "nav.admin"]) {
        const label = m[key]!;
        expect(label, key + " is translated").toBeTruthy();
        const count = await page
          .locator("a, button")
          .evaluateAll((els, l) => els.filter((e) => (e.textContent ?? "").trim() === l).length, label);
        expect(count, '"' + label + '" (' + key + ") should appear exactly once on the homepage").toBe(1);
      }
      await expect(page.getByRole("navigation")).toHaveCount(1);
    });

    test("homepage " + locale + ": uses the shared application styling instead of browser defaults", async ({ page }, testInfo) => {
      const origin = requireTarget(testInfo);
      await requireReachable(testInfo, page.request, origin);
      await openHome(page, origin, locale);

      const styles = await page.evaluate(() => {
        const cs = (sel: string) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const c = getComputedStyle(el);
          return {
            bg: c.backgroundColor,
            borderTop: c.borderTopWidth + " " + c.borderTopStyle,
            borderBottom: c.borderBottomWidth + " " + c.borderBottomStyle,
            radius: c.borderTopLeftRadius,
            decoration: c.textDecorationLine,
          };
        };
        return {
          header: cs("header"),
          navLink: cs("nav a"),
          switcher: cs('header [data-testid="language-switcher"]'),
          card: cs("main section"),
          button: cs("main button"),
          skip: !!document.querySelector('a[href="#main-content"]'),
        };
      });

      expect(styles.header, "homepage has a header").not.toBeNull();
      expect(styles.header!.bg, "header has its own surface background").not.toBe("rgba(0, 0, 0, 0)");
      expect(styles.header!.borderBottom, "header has a bottom border").not.toMatch(/^0px/);
      expect(styles.navLink!.decoration, "nav links are not browser-default underlined links").toBe("none");
      expect(styles.switcher!.radius, "language switcher is styled").not.toBe("0px");
      expect(styles.card, "homepage content is in a card").not.toBeNull();
      expect(styles.card!.bg, "card has a surface background").not.toBe("rgba(0, 0, 0, 0)");
      expect(styles.card!.borderTop, "card has a border").not.toMatch(/^0px/);
      expect(styles.button, "homepage has a primary action").not.toBeNull();
      expect(styles.button!.borderTop, "buttons are not browser-default outset buttons").not.toMatch(/outset/);
      expect(styles.button!.radius, "buttons have rounded corners").not.toBe("0px");
      expect(styles.skip, "skip link to main content is present").toBe(true);
    });
  }

  test("TH-001 / EX-02 direct filters survive a language change", async ({ page }, testInfo) => {
    const origin = requireTarget(testInfo);
    await requireReachable(testInfo, page.request, origin);
    await openHome(page, origin, "zh-CN");
    await page.getByTestId("home-country-US").click();
    await expect(page).toHaveURL(/\/catalog\?.*\bcountry=US\b/);
    const country = page.getByTestId("filter-country");
    const category = page.getByTestId("filter-category");
    const language = page.getByTestId("filter-lang");
    await expect(country.getByRole("radio", { checked: true })).toHaveValue("US");
    await chooseOption(category, "visa");
    await chooseOption(language, "en");
    await switchLanguage(page, "ja");
    await expect(country.getByRole("radio", { checked: true })).toHaveValue("US");
    await expect(category.getByRole("radio", { checked: true })).toHaveValue("visa");
    await expect(language.getByRole("radio", { checked: true })).toHaveValue("en");
    await expect(page.getByTestId("topic-group-ds-160")).toBeVisible();
  });

  test("homepage primary action opens the relocation form", async ({ page }, testInfo) => {
    const origin = requireTarget(testInfo);
    await requireReachable(testInfo, page.request, origin);
    await openHome(page, origin, "zh-CN");
    const label = dict("zh-CN")["home.openDemo"]!;
    await page.locator("a, button").filter({ hasText: label }).first().click();
    await expect(page).toHaveURL(/\/f\/relocation/);
  });
});
