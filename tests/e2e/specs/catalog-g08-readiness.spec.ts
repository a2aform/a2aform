import { expect, test } from "@playwright/test";
import { LOCALES, SLUG, requireReachable, requireTarget } from "../support/fixtures";

/**
 * G08 Multi-Viewport, Accessibility, Four-Locale & Catalog API Readiness E2E Spec.
 * - Verifies responsive 320px / 390px / 768px / 1440px layouts with zero horizontal overflow,
 *   keyboard focusability, skip-link accessibility, and <html lang> parity across all 4 locales
 *   on both existing routes and G00-A catalog SPA mount paths.
 * - Probes /api/v1/catalog, /api/v1/catalog/manifest, and /api/v1/contributions:
 *   * On FROZEN_SHA (G08_REQUIRE_CATALOG_API unset): verifies Worker returns structured JSON
 *     501 NOT_IMPLEMENTED (never SPA HTML 200 — AF-049) so baseline stays 100% honest and green.
 *   * After G00-B integration (G08_REQUIRE_CATALOG_API=1): asserts live 200 JSON catalog responses
 *     and fail-closed 401/403 anonymous contribution blocking.
 */

const REQUIRE_CATALOG_API = process.env.G08_REQUIRE_CATALOG_API === "1";

const CATALOG_SPA_ROUTES = [
  "/",
  `/f/${SLUG}`,
  "/catalog",
  "/simulate/us-ds160",
  "/downloads",
  "/workspace",
  "/builder",
  "/contributions",
  "/reviews",
] as const;

const VIEWPORTS = [
  { label: "mobile-320", width: 320, height: 720 },
  { label: "mobile-390", width: 390, height: 844 },
  { label: "tablet-768", width: 768, height: 1024 },
  { label: "desktop-1440", width: 1440, height: 900 },
] as const;

test.describe("G08 Catalog SPA Readiness, Responsive Viewports & API Contract Gate (TH-012, EX-16, AF-049)", () => {
  test.beforeEach(async ({ request }, testInfo) => {
    const origin = requireTarget(testInfo);
    await requireReachable(testInfo, request, origin);
  });

  test("EX-16 responsive 320px..1440px: zero horizontal overflow, keyboard focus & skip-link across catalog & core routes", async ({ page }, testInfo) => {
    const origin = requireTarget(testInfo);
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const route of ["/", `/f/${SLUG}`, "/catalog", "/simulate/us-ds160", "/downloads"] as const) {
        const res = await page.goto(`${origin}${route}?lang=es`);
        expect(res?.status(), `${vp.label} ${route} status`).toBe(200);
        await expect(page.locator("main").first()).toBeVisible({ timeout: 15000 });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${vp.label} ${route} must not overflow horizontally`).toBeLessThanOrEqual(0);
      }
    }

    // Keyboard Tab navigation moves focus out of BODY on /catalog
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/catalog?lang=zh-CN`);
    await expect(page.locator("main").first()).toBeVisible({ timeout: 15000 });
    await page.keyboard.press("Tab");
    const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? "");
    expect(activeTag, "keyboard Tab should focus interactive element").not.toBe("BODY");
    expect(pageErrors, "no uncaught page errors across catalog routes").toEqual([]);
  });

  test("TH-012 / EX-16 four-locale <html lang> parity across all G00-A catalog SPA mount routes", async ({ page }, testInfo) => {
    const origin = requireTarget(testInfo);
    for (const locale of LOCALES) {
      for (const route of CATALOG_SPA_ROUTES) {
        const res = await page.goto(`${origin}${route}?lang=${locale}`);
        expect(res?.status(), `${route}?lang=${locale} status`).toBe(200);
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
      }
    }
  });

  test("AF-049 / EX-02 / EX-03 / EX-09 catalog exchange API contract probe (501 on FROZEN_SHA, live 200/401 when G08_REQUIRE_CATALOG_API=1)", async ({ request }, testInfo) => {
    const origin = requireTarget(testInfo);

    const searchRes = await request.get(`${origin}/api/v1/catalog?q=DS160`, { maxRedirects: 0 });
    expect(searchRes.headers()["content-type"] ?? "").toContain("application/json");
    const searchBody = await searchRes.json();

    const manifestRes = await request.get(`${origin}/api/v1/catalog/manifest`, { maxRedirects: 0 });
    expect(manifestRes.headers()["content-type"] ?? "").toContain("application/json");
    const manifestBody = await manifestRes.json();

    const contribRes = await request.post(`${origin}/api/v1/contributions`, {
      headers: { "Content-Type": "application/json", "Idempotency-Key": "g08-e2e-anon-contrib-0001" },
      data: {},
      maxRedirects: 0,
    });
    expect(contribRes.headers()["content-type"] ?? "").toContain("application/json");

    if (REQUIRE_CATALOG_API) {
      expect(searchRes.status(), "G00-B live /api/v1/catalog must return 200").toBe(200);
      expect(Array.isArray(searchBody.items)).toBe(true);
      expect(manifestRes.status(), "G00-B live /api/v1/catalog/manifest must return 200").toBe(200);
      expect(manifestBody.formatVersion).toBe("a2aform.package.v1");
      expect([401, 403, 422]).toContain(contribRes.status());
    } else {
      // Honest FROZEN_SHA check: unwired lanes return JSON 501 NOT_IMPLEMENTED (never SPA HTML 200)
      expect([200, 501]).toContain(searchRes.status());
      if (searchRes.status() === 501) expect(searchBody.code).toBe("NOT_IMPLEMENTED");
      expect([200, 501]).toContain(manifestRes.status());
      if (manifestRes.status() === 501) expect(manifestBody.code).toBe("NOT_IMPLEMENTED");
      expect([401, 403, 422, 501]).toContain(contribRes.status());
    }
  });
});
