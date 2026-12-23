import { expect, test, type Page } from "@playwright/test";
import { storageStateFor } from "../support/auth";
import { requireTarget } from "../support/fixtures";

/**
 * Regression: /me/cases must render for a signed-in applicant.
 *
 * GET /api/v1/me/grants returns grant summaries (clientId, scopes, revokedAt, ...), while the
 * "My cases" view renders the UI AgentGrant model (agentName, allowedFields, allowedAttachments,
 * revoked). The HTTP client passed the summaries through unchanged, so any signed-in user with at
 * least one active agent grant crashed the page with
 * "Cannot read properties of undefined (reading 'map')" and saw a blank page.
 * The local seed gives u_linxia three grants; a user without grants (u_chen) rendered fine.
 */

function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

test.describe("/me/cases renders for a signed-in user", () => {
  test("applicant with active agent grants sees cases card and grant cards", async ({ browser }, testInfo) => {
    const origin = requireTarget(testInfo);
    const context = await browser.newContext({ storageState: storageStateFor(testInfo, "applicantA"), locale: "zh-CN" });
    try {
      const page = await context.newPage();
      const errors = collectPageErrors(page);
      const grantsResponse = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/me/grants");
      await page.goto(`${origin}/me/cases`);
      const grants = (await (await grantsResponse).json()) as { items: Array<{ grantId: string; revokedAt: string | null }> };
      const session = await page.evaluate(async () => (await fetch("/auth/session", { credentials: "same-origin" })).json());
      expect(session.authenticated, "browser is signed in").toBe(true);

      await expect(page.getByRole("heading", { name: "我的申请" }).first()).toBeVisible();
      await expect(page.getByText("已授权的助手").first()).toBeVisible();
      const active = grants.items.filter((g) => !g.revokedAt);
      if (active.length > 0) {
        // Each active grant is rendered as a card with its allowed field scope.
        await expect(page.getByText("允许读写字段").first()).toBeVisible();
        await expect(page.getByRole("button", { name: "撤销授权" })).toHaveCount(active.length);
      }
      expect(errors, "no uncaught browser errors on /me/cases").toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("applicant without agent grants sees the empty states", async ({ browser }, testInfo) => {
    const origin = requireTarget(testInfo);
    const context = await browser.newContext({ storageState: storageStateFor(testInfo, "applicantB"), locale: "zh-CN" });
    try {
      const page = await context.newPage();
      const errors = collectPageErrors(page);
      await page.goto(`${origin}/me/cases`);
      await expect(page.getByRole("heading", { name: "我的申请" }).first()).toBeVisible();
      await expect(page.getByText("已授权的助手").first()).toBeVisible();
      expect(errors, "no uncaught browser errors on /me/cases").toEqual([]);
    } finally {
      await context.close();
    }
  });
});
