import { expect, test } from "@playwright/test";
import { requireReachable, requireTarget } from "../support/fixtures";
import { csrfHeadersFor, storageStateFor } from "../support/auth";

// Applicant page for a form link that does not resolve to an available form:
// an unknown slug and an unpublished draft must show a clear not-found / not-available
// message in the current language instead of staying on "Loading…". Both cases get the
// same message, so the page does not reveal whether an unpublished draft exists.
// All data is fictional.

const L = ["zh-CN", "en", "ja", "es"] as const;
const TITLE: Record<(typeof L)[number], string> = {
  "zh-CN": "找不到表单或表单不可用",
  en: "Form not found or unavailable",
  ja: "フォームが見つからないか、利用できません",
  es: "Formulario no encontrado o no disponible",
};
const LOADING: Record<(typeof L)[number], string> = { "zh-CN": "正在加载…", en: "Loading…", ja: "読み込み中…", es: "Cargando…" };

test.describe("Applicant form link not found", () => {
  test("unknown slug and unpublished draft show the not-found message in four languages", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();

    const draftSlug = `nf-draft-${testInfo.project.name}-${Date.now().toString(36)}`.slice(0, 79);
    const unknownSlug = `nf-unknown-${testInfo.project.name}-${Date.now().toString(36)}`.slice(0, 79);
    const edCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "editor") });
    const created = await edCtx.request.post(`${origin}/api/v1/admin/forms`, {
      headers: { ...csrfHeadersFor("editor", origin), "content-type": "application/json", "idempotency-key": `idem-nf-${Date.now()}-${Math.random().toString(16).slice(2)}` },
      data: { slug: draftSlug, template: "blank" },
    });
    expect(created.status(), await created.text()).toBe(201);
    const info = await (await edCtx.request.get(`${origin}/api/v1/admin/forms/${draftSlug}`)).json();
    expect(info.latestVersion).toBe(0);

    const anon = await playwright.request.newContext();
    for (const slug of [unknownSlug, draftSlug]) {
      const m = await anon.get(`${origin}/api/v1/forms/${slug}/manifest`);
      expect(m.status()).toBe(404);
    }
    await anon.dispose();

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const seen: Record<string, string> = {};
    for (const slug of [unknownSlug, draftSlug]) {
      for (const l of L) {
        const res = await page.goto(`${origin}/f/${slug}?lang=${encodeURIComponent(l)}`);
        expect(res?.status()).toBe(200);
        const box = page.getByTestId("form-unavailable");
        await expect(box).toBeVisible();
        await expect(box.getByRole("heading", { level: 1 })).toHaveText(TITLE[l]);
        // The text itself must be in the requested language (document lang is not asserted: it stays zh-CN even on published forms).
        await expect(page.locator("body")).not.toContainText(LOADING[l]);
        const text = (await box.innerText()).replace(/\s+/g, " ").trim();
        if (seen[l]) expect(text, `same message for unknown slug and unpublished draft (${l})`).toBe(seen[l]);
        else seen[l] = text;
      }
    }
    // A published form still renders normally.
    await page.goto(`${origin}/f/relocation?lang=en`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("form-unavailable")).toHaveCount(0);
    expect(errors).toEqual([]);
    await ctx.close();
    await edCtx.close();
  });
});
