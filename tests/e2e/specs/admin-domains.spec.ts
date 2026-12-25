import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { requireReachable, requireTarget } from "../support/fixtures";
import { storageStateFor } from "../support/auth";
import { fillField } from "../support/fill";

// AF-053 admin UI for customer domains (/admin/domains): an organization administrator requests a
// binding, sees the TXT record, verifies (simulated local DNS and certificate state), unbinds and
// reconnects, in four languages. Applicants cannot use the domain administration API.
// All hostnames are fictional.

const LANGS = ["zh-CN", "en", "ja", "es"] as const;
const TITLE: Record<(typeof LANGS)[number], string> = {
  "zh-CN": "自定义域名",
  en: "Custom domains",
  ja: "カスタムドメイン",
  es: "Dominios personalizados",
};

async function setDns(request: APIRequestContext, origin: string, host: string, records: string[], httpsReady: boolean) {
  const res = await request.post(origin + "/local/test/dns", {
    data: { name: "_a2aform-verify." + host, records, hostname: host, httpsReady },
  });
  expect(res.status(), await res.text()).toBe(200);
}

async function rowState(page: Page, host: string) {
  return page.getByTestId("admin-domain-row-" + host).getAttribute("data-state");
}

test.describe("Admin custom domains UI (AF-053)", () => {
  test("administrator binds, verifies, unbinds and reconnects a customer domain from the admin UI", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    const host = ("forms-" + testInfo.project.name + "-" + Date.now().toString(36) + ".customer-e2e.example").toLowerCase();

    const ctx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "editor") });
    const page = await ctx.newPage();
    await page.goto("/admin/forms");
    await page.getByTestId("admin-domains-link").click();
    await expect(page).toHaveURL(/\/admin\/domains$/);
    await expect(page.getByTestId("admin-domains-page")).toBeVisible();

    // Four languages render the page title.
    for (const lang of LANGS) {
      await page.goto("/admin/domains?lang=" + lang);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(TITLE[lang]);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
    }
    await page.goto("/admin/domains?lang=en");

    // Invalid hostname is rejected client-side.
    await fillField(page.getByTestId("admin-domain-hostname"), "https://bad host");
    await page.getByTestId("admin-domain-add-submit").click();
    await expect(page.getByTestId("admin-domains-error")).toBeVisible();

    await fillField(page.getByTestId("admin-domain-hostname"), host.toUpperCase());
    await page.getByTestId("admin-domain-add-submit").click();
    const row = page.getByTestId("admin-domain-row-" + host);
    await expect(row).toBeVisible();
    expect(await rowState(page, host)).toBe("PENDING");
    const txt = page.getByTestId("admin-domain-txt-" + host);
    await expect(txt).toContainText("_a2aform-verify." + host);
    const token = ((await txt.locator("code").nth(1).textContent()) ?? "").trim();
    expect(token).toMatch(/^a2aform-verify=/);

    // Applicants cannot list or change domains.
    const applicant = await playwright.request.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
    expect((await applicant.get("/api/v1/admin/domains")).status()).toBe(403);
    await applicant.dispose();

    // No TXT record yet.
    await page.getByTestId("admin-domain-verify-" + host).click();
    await expect(page.getByTestId("admin-domains-notice")).toContainText("TXT");
    expect(await rowState(page, host)).toBe("PENDING");

    // TXT correct, certificate pending.
    await setDns(probe, origin, host, [token], false);
    await page.getByTestId("admin-domain-verify-" + host).click();
    await expect(page.getByTestId("admin-domains-notice")).toContainText("HTTPS");
    expect(await rowState(page, host)).toBe("PENDING");

    // Certificate ready: active.
    await setDns(probe, origin, host, [token], true);
    await page.getByTestId("admin-domain-verify-" + host).click();
    await expect(row).toHaveAttribute("data-state", "ACTIVE");
    await expect(page.getByTestId("admin-domain-txt-" + host)).toHaveCount(0);

    // Unbind requires confirmation.
    await page.getByTestId("admin-domain-unbind-" + host).click();
    await page.getByTestId("admin-domain-unbind-confirm-" + host).click();
    await expect(row).toHaveAttribute("data-state", "DISABLED");

    // Reconnect issues a new TXT token; the old one no longer verifies.
    await page.getByTestId("admin-domain-rejoin-" + host).click();
    await expect(row).toHaveAttribute("data-state", "PENDING");
    const newToken = ((await page.getByTestId("admin-domain-txt-" + host).locator("code").nth(1).textContent()) ?? "").trim();
    expect(newToken).not.toBe(token);
    await page.getByTestId("admin-domain-verify-" + host).click();
    await expect(page.getByTestId("admin-domains-notice")).toContainText("TXT");
    expect(await rowState(page, host)).toBe("PENDING");
    await setDns(probe, origin, host, [newToken], true);
    await page.getByTestId("admin-domain-verify-" + host).click();
    await expect(row).toHaveAttribute("data-state", "ACTIVE");

    await testInfo.attach("admin-domains-" + testInfo.project.name, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    // Leave the fictional test domain unbound.
    await page.getByTestId("admin-domain-unbind-" + host).click();
    await page.getByTestId("admin-domain-unbind-confirm-" + host).click();
    await expect(row).toHaveAttribute("data-state", "DISABLED");
    await probe.dispose();
    await ctx.close();
  });

  test("applicant opening the domains page cannot list domains", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    const ctx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
    const page = await ctx.newPage();
    await page.goto("/admin/domains?lang=en");
    await expect(page.getByTestId("admin-domains-page")).toBeVisible();
    await expect(page.getByTestId("admin-domains-error")).toContainText("permission");
    await expect(page.getByTestId("admin-domains-table")).toHaveCount(0);
    await ctx.close();
  });
});
