import { expect, test, type Page } from "@playwright/test";
import { chooseOption, fillField, switchLanguage } from "../support/fill";
import { LOCALES, messages, requireReachable, requireTarget, type Locale } from "../support/fixtures";

const RAW_KEY = /\b(?:nav|home|app|a11y|locale|error|catalog)\.[a-zA-Z][a-zA-Z.]*\b/;
const copy = {
  "zh-CN": {
    heading: "填表，哪里卡住了？", action: "帮我看看", catalog: "表单库", tools: "更多工具",
    example: "材料被退回了", checklist: "核对清单", issues: ["清晰度", "签署信息"],
    finish: "原办理渠道", own: "用我的内容试试",
  },
  en: {
    heading: "Where are you stuck?", action: "Help me out", catalog: "Forms", tools: "More tools",
    example: "My form was returned", checklist: "Checklist", issues: ["Readability", "Signature"],
    finish: "original channel", own: "Use my own notice",
  },
  ja: {
    heading: "書類のどこでお困りですか？", action: "確認する", catalog: "書類を探す", tools: "その他のツール",
    example: "書類が差し戻された", checklist: "確認リスト", issues: ["画像の鮮明さ", "署名"],
    finish: "元の窓口", own: "自分の通知で試す",
  },
  es: {
    heading: "¿Qué te cuesta del formulario?", action: "Ayúdame", catalog: "Formularios", tools: "Más herramientas",
    example: "Me devolvieron el formulario", checklist: "Lista de revisión", issues: ["Legibilidad", "Firma"],
    finish: "aviso", own: "Usar mi aviso",
  },
};

async function openHome(page: Page, origin: string, locale: Locale) {
  await page.goto(origin + "/");
  await expect(page.locator("main h1")).toBeVisible({ timeout: 15000 });
  await switchLanguage(page, locale);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(copy[locale].heading);
  await expect(page.getByTestId("home-search-input")).toHaveAccessibleName(/.+/);
  await expect(page.getByRole("button", { name: copy[locale].action, exact: true })).toBeVisible();
}

test.describe("Homepage navigation, styling and assistance", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    await requireReachable(testInfo, page.request, requireTarget(testInfo));
  });

  for (const locale of LOCALES) {
    const local = copy[locale];
    test("homepage " + locale + ": each navigation target appears once and no raw translation keys", async ({ page }, testInfo) => {
      await openHome(page, requireTarget(testInfo), locale);
      const m = messages(locale);
      const nav = page.getByRole("navigation");
      await expect(nav).toHaveCount(1);
      await nav.locator("summary").click();
      for (const [href, name] of [
        ["/catalog", local.catalog], ["/workspace", m["nav.myCases"]],
        ["/staff", m["nav.staff"]], ["/admin/forms", m["nav.admin"]],
      ]) {
        expect(name).toBeTruthy();
        const target = page.locator('a[href="' + href + '"]');
        await expect(target).toHaveCount(1);
        await expect(target).toBeVisible();
        await expect(target).toHaveAccessibleName(name);
        await expect(page.getByRole("link", { name, exact: true })).toHaveCount(1);
      }
      expect(await page.locator("body").innerText()).not.toMatch(RAW_KEY);
      await nav.locator("summary").click();

      // The relocation example belongs in More tools, outside the main call to action.
      const relocation = page.getByTestId("home-open-relocation");
      await expect(relocation).toBeHidden();
      await page.getByText(local.tools, { exact: true }).click();
      await expect(relocation).toBeVisible();
      await expect(relocation).toHaveAccessibleName(m["home.openDemo"]);
      await expect(page.getByRole("button", { name: m["home.openDemo"], exact: true })).toHaveCount(1);
      expect(await page.locator("body").innerText()).not.toMatch(RAW_KEY);
    });

    test("homepage " + locale + ": shared styling and one accessible primary action", async ({ page }, testInfo) => {
      await openHome(page, requireTarget(testInfo), locale);
      // The header now shares the page background. Check visible layout, surfaces
      // and contrast on the actual controls without depending on CSS class names.
      const nav = page.getByRole("navigation");
      await expect(page.getByRole("banner")).toBeVisible();
      await expect(nav).toHaveCSS("display", "flex");
      await expect(nav.locator('a[href="/"]')).toHaveCSS("text-decoration-line", "none");
      const picker = nav.getByTestId("language-switcher");
      await expect(picker).toHaveRole("combobox");
      await expect(picker).not.toHaveCSS("border-top-left-radius", "0px");
      const composer = page.locator("main form");
      await expect(composer).toHaveCount(1);
      await expect(composer).toHaveCSS("background-color", "rgb(255, 255, 255)");
      await expect(composer).toHaveCSS("border-top-style", "solid");
      await expect(composer).not.toHaveCSS("border-top-width", "0px");
      await expect(composer).not.toHaveCSS("border-top-left-radius", "0px");
      const button = composer.locator('button[type="submit"]');
      await expect(button).toHaveCount(1);
      await expect(button).toHaveAccessibleName(local.action);
      await expect(button).toHaveCSS("background-color", "rgb(21, 98, 78)");
      await expect(button).toHaveCSS("color", "rgb(255, 255, 255)");
      await expect(button).not.toHaveCSS("border-top-style", "outset");
      await expect(button).not.toHaveCSS("border-top-left-radius", "0px");
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(page.locator('a[href="#main-content"]')).toHaveCount(1);
      await expect(page.getByRole("main")).toHaveId("main-content");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });

    test("homepage " + locale + ": review two return reasons, then start an empty request", async ({ page }, testInfo) => {
      await openHome(page, requireTarget(testInfo), locale);
      await page.getByRole("button", { name: local.example, exact: true }).click();
      await expect(page.getByRole("heading", { name: local.checklist, exact: true })).toBeVisible();
      const boxes = page.getByRole("checkbox");
      await expect(boxes).toHaveCount(2);
      for (const reason of local.issues) {
        const item = page.getByRole("checkbox", { name: new RegExp(reason) });
        await expect(item).not.toBeChecked();
        await item.check();
        await expect(item).toBeChecked();
      }
      await expect(page.getByRole("status").filter({ hasText: local.finish })).toBeVisible();
      await page.getByRole("button", { name: local.own, exact: true }).click();
      await expect(page.getByTestId("home-search-input")).toHaveValue("");
      await expect(boxes).toHaveCount(0);
    });
  }

  test("TH-001 / EX-02 catalog filters survive a language change", async ({ page }, testInfo) => {
    await openHome(page, requireTarget(testInfo), "zh-CN");
    const nav = page.getByRole("navigation");
    const catalog = nav.getByRole("link", { name: copy["zh-CN"].catalog, exact: true });
    if (!(await catalog.isVisible())) await nav.locator("summary").click();
    await catalog.click();
    await expect(page).toHaveURL(/\/catalog(?:\?|$)/);
    const country = page.getByTestId("filter-country");
    const category = page.getByTestId("filter-category");
    const language = page.getByTestId("filter-lang");
    await chooseOption(country, "US");
    await expect(page).toHaveURL(/\/catalog\?.*\bcountry=US\b/);
    await chooseOption(category, "visa");
    await chooseOption(language, "en");
    await switchLanguage(page, "ja");
    await expect(country.getByRole("radio", { checked: true })).toHaveValue("US");
    await expect(category.getByRole("radio", { checked: true })).toHaveValue("visa");
    await expect(language.getByRole("radio", { checked: true })).toHaveValue("en");
    await expect(page.getByTestId("topic-group-ds-160")).toBeVisible();
  });

  test("homepage More tools opens the relocation form", async ({ page }, testInfo) => {
    await openHome(page, requireTarget(testInfo), "zh-CN");
    await page.getByText(copy["zh-CN"].tools, { exact: true }).click();
    await page.getByTestId("home-open-relocation").click();
    await expect(page).toHaveURL(/\/f\/relocation/);
    await expect(page.getByTestId("language-switcher")).toHaveRole("radiogroup");
  });

  test("pasted return notice keeps evidence local and handoff excludes personal details", async ({ page }, testInfo) => {
    await openHome(page, requireTarget(testInfo), "zh-CN");
    const notice = "材料被退回了。编号 TEST-7741，身份证照片模糊，申请表缺少签名。";
    const sent: string[] = [];
    page.on("request", req => {
      if (req.url().includes("TEST-7741") || req.postData()?.includes("TEST-7741")) sent.push(req.method());
    });
    const input = page.getByTestId("home-search-input");
    await fillField(input, notice);
    await input.press("Enter");
    const main = page.getByRole("main");
    await expect(main.getByRole("checkbox")).toHaveCount(2);
    await expect(main.locator("q").filter({ hasText: "照片模糊" })).toBeVisible();
    await expect(main.locator("q").filter({ hasText: "缺少签名" })).toBeVisible();
    await main.getByText("请我的 AI 帮忙", { exact: true }).click();
    const preview = main.getByRole("textbox");
    await expect(preview).toHaveValue(/清晰度/);
    await expect(preview).toHaveValue(/签署信息/);
    await expect(preview).not.toHaveValue(/TEST-7741|身份证照片模糊/);
    await main.getByRole("button", { name: "回到输入" }).click();
    await expect(input).toHaveValue(notice);
    expect(sent).toEqual([]);
  });

  test("AF-004 / AF-008 step-by-step draft survives language changes, validation and cancelled navigation", async ({ page }, testInfo) => {
    await openHome(page, requireTarget(testInfo), "zh-CN");
    const main = page.getByRole("main");
    await main.locator('input[type="file"]').setInputFiles({
      name: "test-application.txt", mimeType: "text/plain", buffer: Buffer.from("Name*: ____\nEmail*: ____"),
    });
    await main.getByRole("button", { name: copy["zh-CN"].action }).click();
    await expect(main.getByRole("progressbar")).toHaveAttribute("max", "2");
    const name = main.getByRole("textbox", { name: /姓名/ });
    await fillField(name, "示例用户");
    await main.getByRole("button", { name: "下一项" }).click();
    const email = main.getByRole("textbox", { name: /Email/ });
    await fillField(email, "bad-email");
    await main.getByRole("button", { name: "上一项" }).click();
    await expect(name).toHaveValue("示例用户");
    await switchLanguage(page, "en");
    await expect(main.getByRole("textbox", { name: /Full name/ })).toHaveValue("示例用户");
    await main.getByRole("button", { name: "Continue" }).click();
    await expect(email).toHaveValue("bad-email");
    await main.getByRole("button", { name: "Check my entries" }).click();
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(email).toHaveAccessibleDescription("Check the email format");
    await expect(main.getByRole("textbox", { name: /Full name/ })).toHaveValue("示例用户");

    const [dialog] = await Promise.all([
      page.waitForEvent("dialog").then(async d => { await d.dismiss(); return d; }),
      main.getByRole("button", { name: "Start over" }).click(),
    ]);
    expect(dialog.type()).toBe("confirm");
    await expect(email).toHaveValue("bad-email");
    await fillField(email, "test@example.invalid");
    await main.getByRole("button", { name: "Check my entries" }).click();
    await expect(main.getByRole("status").filter({ hasText: "basic formats checked" })).toBeVisible();
    await expect(main.getByRole("textbox", { name: /Full name/ })).toHaveValue("示例用户");
    await expect(email).toHaveValue("test@example.invalid");
    await expect(main.getByRole("button", { name: "Download text draft" })).toBeVisible();
  });
});
