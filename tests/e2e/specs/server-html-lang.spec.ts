import { expect, test } from "@playwright/test";
import { requireReachable, requireTarget } from "../support/fixtures";

// The HTML the server sends for SPA pages carries <html lang> from a supported ?lang=
// (zh-CN, en, ja, es), before any JavaScript runs. Without a supported ?lang= the
// served shell keeps its default zh-CN. Checked on the raw response body.

const L = ["zh-CN", "en", "ja", "es"] as const;
const PAGES = ["/", "/f/relocation", "/f/no-such-form-server-lang", "/me/cases", "/staff/inbox", "/admin/forms"];
const servedLang = (html: string) => html.match(/<html[^>]*\slang=["']([^"']*)["']/i)?.[1];

test.describe("Server-rendered <html lang> follows ?lang=", () => {
  test("raw SPA HTML uses a supported ?lang= and keeps the default otherwise", async ({ playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const req = await playwright.request.newContext({ extraHTTPHeaders: { accept: "text/html" } });
    await requireReachable(testInfo, req, origin);
    for (const path of PAGES) {
      for (const l of L) {
        const res = await req.get(`${origin}${path}?lang=${encodeURIComponent(l)}`);
        expect(res.status(), path).toBe(200);
        expect(res.headers()["content-type"], path).toContain("text/html");
        expect(servedLang(await res.text()), `${path} ?lang=${l}`).toBe(l);
        expect(res.headers()["cache-control"], path).toContain("no-store");
      }
      for (const q of ["", "?lang=fr", "?lang=EN"]) {
        const res = await req.get(`${origin}${path}${q}`);
        expect(res.status(), path + q).toBe(200);
        expect(servedLang(await res.text()), `${path}${q}`).toBe("zh-CN");
      }
    }
    // Form link discovery tags are still present after the rewrite.
    const form = await req.get(`${origin}/f/relocation?lang=ja`);
    expect(await form.text()).toContain('rel="alternate"');
    // Static assets are untouched.
    const home = await (await req.get(`${origin}/`)).text();
    const asset = home.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    expect(asset).toBeTruthy();
    const a = await req.get(`${origin}${asset}?lang=en`);
    expect(a.status()).toBe(200);
    expect(a.headers()["content-type"]).not.toContain("text/html");
    await req.dispose();
  });
});
