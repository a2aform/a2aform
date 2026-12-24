import { expect, test, type APIRequestContext } from "@playwright/test";
import { requireReachable, requireTarget } from "../support/fixtures";

// Round 20: without ?lang=, the HTML the server sends for SPA pages already carries the
// <html lang> the app will use: saved preference (a2aform_locale cookie mirroring
// localStorage), then Accept-Language, then zh-CN. With ?lang= present the served
// language is unchanged from round 15. Checked on the raw response body.

const L = ["zh-CN", "en", "ja", "es"] as const;
// home, applicant form, confirmation, status (my cases), staff, admin
const PAGES = ["/", "/f/relocation", "/confirm/initial-lang-probe", "/me/cases", "/staff/inbox", "/admin/forms"];
const servedLang = (html: string) => html.match(/<html[^>]*\slang=["']([^"']*)["']/i)?.[1];
const vary = (h: Record<string, string>) => (h["vary"] ?? "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);

async function raw(req: APIRequestContext, url: string, headers: Record<string, string> = {}) {
  const res = await req.get(url, { headers: { accept: "text/html", ...headers } });
  expect(res.status(), url).toBe(200);
  expect(res.headers()["content-type"], url).toContain("text/html");
  return { lang: servedLang(await res.text()), headers: res.headers() };
}

test.describe("Initial <html lang> without ?lang=", () => {
  test("served HTML follows saved cookie, then Accept-Language, then zh-CN; ?lang= unchanged", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const req = await playwright.request.newContext();
    await requireReachable(testInfo, req, origin);
    for (const path of PAGES) {
      // Accept-Language, no cookie
      for (const [al, want] of [["en-US,en;q=0.9", "en"], ["ja", "ja"], ["es-MX", "es"], ["zh-CN", "zh-CN"], ["fr-FR", "zh-CN"], ["fr,ja;q=0.8", "ja"]] as const) {
        const r = await raw(req, `${origin}${path}`, { "accept-language": al });
        expect(r.lang, `${path} Accept-Language=${al}`).toBe(want);
        expect(vary(r.headers), `${path} Vary`).toEqual(expect.arrayContaining(["accept-language", "cookie"]));
        expect(r.headers["cache-control"]).toContain("no-store");
      }
      const none = await raw(req, `${origin}${path}`);
      expect(["zh-CN", "en", "ja", "es"]).toContain(none.lang);
      // Saved preference cookie wins over Accept-Language
      for (const saved of L) {
        for (const al of ["en", "ja", "es", "zh-CN"]) {
          const r = await raw(req, `${origin}${path}`, { cookie: `a2aform_locale=${saved}`, "accept-language": al });
          expect(r.lang, `${path} cookie=${saved} Accept-Language=${al}`).toBe(saved);
          expect(vary(r.headers), `${path} Vary`).toContain("cookie");
        }
      }
      // Unsupported cookie falls back to Accept-Language
      const bad = await raw(req, `${origin}${path}`, { cookie: "a2aform_locale=fr", "accept-language": "ja" });
      expect(bad.lang, `${path} bad cookie`).toBe("ja");
      // Explicit ?lang= wins over cookie and Accept-Language, headers unchanged
      for (const l of L) {
        const r = await raw(req, `${origin}${path}?lang=${l}`, { cookie: `a2aform_locale=${l === "ja" ? "es" : "ja"}`, "accept-language": "es" });
        expect(r.lang, `${path}?lang=${l}`).toBe(l);
        expect(r.headers["vary"], `${path}?lang=${l} vary`).toBeUndefined();
      }
      for (const q of ["?lang=fr", "?lang=EN", "?lang="]) {
        const r = await raw(req, `${origin}${path}${q}`, { cookie: "a2aform_locale=ja", "accept-language": "es" });
        expect(r.lang, `${path}${q}`).toBe("zh-CN");
      }
    }
    await req.dispose();
  });

  test("language switcher saves a cookie the server uses on the next load without ?lang=", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    const ctx = await browser.newContext({ baseURL: origin, locale: "zh-CN" });
    const page = await ctx.newPage();
    await page.goto("/");
    const select = page.locator("select.a2a-lang-select").first();
    await expect(select).toBeVisible();
    for (const l of ["en", "ja", "es", "zh-CN"] as const) {
      await select.selectOption(l);
      await expect.poll(async () => (await ctx.cookies()).find((c) => c.name === "a2aform_locale")?.value).toBe(l);
      for (const path of PAGES) {
        const res = await ctx.request.get(`${origin}${path}`, { headers: { accept: "text/html" } });
        expect(res.status(), path).toBe(200);
        expect(servedLang(await res.text()), `${path} after saving ${l}`).toBe(l);
      }
    }
    // A preference saved before the cookie existed is mirrored on the next load.
    await ctx.clearCookies();
    await page.evaluate(() => window.localStorage.setItem("a2aform.locale", "ja"));
    await page.goto("/me/cases");
    await expect.poll(async () => (await ctx.cookies()).find((c) => c.name === "a2aform_locale")?.value).toBe("ja");
    const res = await ctx.request.get(`${origin}/staff/inbox`, { headers: { accept: "text/html" } });
    expect(servedLang(await res.text())).toBe("ja");
    await ctx.close();
  });

  test("browser language is used on first visit without a saved preference", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    for (const locale of ["en-US", "ja-JP", "es-ES"] as const) {
      const ctx = await browser.newContext({ baseURL: origin, locale });
      const page = await ctx.newPage();
      for (const path of PAGES) {
        const resp = await page.goto(path);
        const want = locale.split("-")[0];
        expect(servedLang((await resp!.text()) ?? ""), `${path} browser ${locale}`).toBe(want);
      }
      await ctx.close();
    }
  });
});
