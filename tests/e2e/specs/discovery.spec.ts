import { expect, test } from "@playwright/test";
import { LOCALES, SLUG, manifest, requireReachable, requireTarget } from "../support/fixtures";
import { Api } from "../support/api";

test.describe("AF-001 同一链接供人和助手发现表单", () => {
  test.beforeEach(async ({ request }, testInfo) => {
    const origin = requireTarget(testInfo);
    await requireReachable(testInfo, request, origin);
  });

  test("AF-001 browser opens /f/{slug} and page advertises same-origin manifest", async ({ page }) => {
    const res = await page.goto(`/f/${SLUG}`);
    expect(res?.status()).toBe(200);
    const alt = page.locator('link[rel="alternate"][type="application/json"]');
    await expect(alt).toHaveAttribute("href", `/api/v1/forms/${SLUG}/manifest`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  for (const locale of LOCALES) {
    test(`AF-001 AF-004 manifest ${locale} matches fixture slug/version and leaks no case data`, async ({ request }, testInfo) => {
      const api = new Api(request, requireTarget(testInfo), locale);
      const r = await api.manifest(SLUG);
      expect(r.status).toBe(200);
      expect((r.headers["content-language"] || "").toLowerCase()).toBe(locale.toLowerCase());
      const fx = manifest(locale);
      expect(r.body.slug).toBe(fx.slug);
      expect(r.body.formVersion).toBe(fx.formVersion);
      expect(r.body.fields.map((f: any) => f.key)).toEqual(fx.fields.map((f: any) => f.key));
      expect(r.text).not.toMatch(/caseId|receiptId|__Host-a2aform/);
    });
  }

  test("AF-001 anonymous GET of entry and manifest does not create a case", async ({ request, browser }, testInfo) => {
    const origin = requireTarget(testInfo);
    // Without a session the list endpoint must refuse rather than create anything.
    const anon = new Api(request, origin);
    await anon.call("GET", `/f/${SLUG}`);
    await anon.manifest(SLUG);
    const list = await anon.listMyCases(SLUG);
    expect([401, 403]).toContain(list.status);
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(`${origin}/f/${SLUG}`);
    await p.reload();
    await ctx.close();
  });
});

test.describe("AF-049 入口路由不被静态资源接管", () => {
  test("AF-049 unknown API path is not served as SPA HTML", async ({ request }, testInfo) => {
    const origin = requireTarget(testInfo);
    await requireReachable(testInfo, request, origin);
    for (const p of ["/api/v1/__g08_unknown__", "/api/__g08_unknown__"]) {
      const r = await request.get(`${origin}${p}`, { maxRedirects: 0 });
      expect(r.status(), p).not.toBe(200);
      expect(r.headers()["content-type"] || "", p).not.toContain("text/html");
    }
  });
});
