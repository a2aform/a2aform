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

/**
 * Display regression: the grant cards must reflect each grant's scopes. The local seed gives
u_linxia a read-only grant (client_local_readonly: form.read, case.read) next to full grants.
 * Before this change the mapping ignored scopes, so the read-only grant was listed with the same
 * "allowed to edit fields" / "allowed to upload" labels as a full grant.
 */
const GRANT_LABELS: Record<string, { edit: string; upload: string; readFields: string; readAttachments: string; noUpload: string }> = {
  "zh-CN": { edit: "允许读写字段", upload: "允许上传材料", readFields: "允许读取字段（只读，不可修改）", readAttachments: "可读取材料", noUpload: "不允许上传" },
  en: { edit: "Allowed fields", upload: "Allowed attachments", readFields: "Readable fields (read-only, cannot edit)", readAttachments: "Readable attachments", noUpload: "upload not allowed" },
  ja: { edit: "読み書き可能な項目", upload: "アップロード可能な書類", readFields: "閲覧可能な項目（読み取り専用、変更不可）", readAttachments: "閲覧可能な書類", noUpload: "アップロード不可" },
  es: { edit: "Campos permitidos", upload: "Archivos permitidos", readFields: "Campos de solo lectura (no se pueden editar)", readAttachments: "Archivos legibles", noUpload: "no se permite subir archivos" },
};

test.describe("/me/cases grant cards reflect grant scopes", () => {
  for (const [locale, labels] of Object.entries(GRANT_LABELS)) {
    test(`read-only grant is not shown as able to edit or upload (${locale})`, async ({ browser }, testInfo) => {
      const origin = requireTarget(testInfo);
      const context = await browser.newContext({ storageState: storageStateFor(testInfo, "applicantA"), locale: "zh-CN" });
      try {
        const page = await context.newPage();
        const errors = collectPageErrors(page);
        const grantsResponse = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/me/grants");
        await page.goto(`${origin}/me/cases?lang=${encodeURIComponent(locale)}`);
        const grants = (await (await grantsResponse).json()) as {
          items: Array<{ clientId?: string; scopes?: string[]; revokedAt: string | null }>;
        };
        const active = grants.items.filter((g) => !g.revokedAt);
        const readOnly = active.filter((g) => !(g.scopes ?? []).includes("case.write") && !(g.scopes ?? []).includes("attachment.write"));
        const writable = active.filter((g) => (g.scopes ?? []).includes("case.write") && (g.scopes ?? []).includes("attachment.write"));
        test.skip(readOnly.length === 0, "no active read-only grant for this user in this environment");

        for (const g of readOnly) {
          const card = page.locator("section.a2a-card-muted").filter({ has: page.getByRole("heading", { name: g.clientId ?? "", exact: true }) });
          await expect(card.first()).toBeVisible();
          const dl = card.first().locator("dl");
          await expect(dl).toHaveAttribute("data-can-edit", "false");
          await expect(dl).toHaveAttribute("data-can-upload", "false");
          await expect(dl.locator("dt").nth(0)).toHaveText(labels.readFields);
          await expect(dl.locator("dt").nth(1)).toHaveText(labels.readAttachments);
          await expect(dl).toContainText(labels.noUpload);
          await expect(dl).not.toContainText(labels.edit);
          await expect(dl).not.toContainText(labels.upload);
        }
        for (const g of writable) {
          const card = page.locator("section.a2a-card-muted").filter({ has: page.getByRole("heading", { name: g.clientId ?? "", exact: true }) });
          // client_local_agent has two full grants; every one of them keeps the edit/upload labels.
          const count = await card.count();
          for (let i = 0; i < count; i += 1) {
            const dl = card.nth(i).locator("dl");
            await expect(dl).toHaveAttribute("data-can-edit", "true");
            await expect(dl.locator("dt").nth(0)).toHaveText(labels.edit);
            await expect(dl.locator("dt").nth(1)).toHaveText(labels.upload);
          }
        }
        expect(errors, "no uncaught browser errors on /me/cases").toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});
