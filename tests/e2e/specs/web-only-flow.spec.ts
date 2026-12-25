import { expect, test, type Page } from "@playwright/test";
import { FILES, SLUG, messages, requireReachable, requireTarget, syntheticPdf, trace } from "../support/fixtures";
import { Api } from "../support/api";
import { storageStateFor } from "../support/auth";
import { fillField } from "../support/fill";

/**
 * AF-006: with model, extraction and agent channels disabled, the applicant
 * completes the relocation application in the browser alone and the reviewer
 * marks documents complete. AF-028/AF-029 extend the same UI through the
 * single-item correction loop.
 *
 * UI hooks expected from G04/G05 (data-testid), proposed by G08:
 *   start-case, field-<key>, upload-<key>, save-draft, precheck, precheck-issues,
 *   request-confirmation, confirm-submit, receipt-list, case-status,
 *   staff-case-<caseId>, staff-accept
 */
async function fillAndUpload(page: Page, fields: Record<string, string>) {
  for (const [k, v] of Object.entries(fields)) {
    await fillField(page.getByTestId(`field-${k}`), v);
  }
  await page.getByTestId("save-draft").click();
  for (const [k, f] of [["leasePages", FILES.leasePages], ["signedProof", FILES.goodProof]] as const) {
    await page.getByTestId(`upload-${k}`).setInputFiles({ name: f, mimeType: "application/pdf", buffer: syntheticPdf(f) });
  }
}

test.describe("AF-006 关闭模型后仍可办结", () => {
  test("AF-006 web-only applicant flow reaches ACCEPTED with one receipt", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const applicantState = storageStateFor(testInfo, "applicantA");
    const reviewerState = storageStateFor(testInfo, "reviewerA1");
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    const m = await new Api(probe, origin).manifest(SLUG);
    await probe.dispose();
    if (m.body?.capabilities && (m.body.capabilities.mcp || m.body.capabilities.a2a)) {
      testInfo.annotations.push({ type: "note", description: "AF-006 precondition: agent channels should be disabled for this run" });
    }

    const ctx = await browser.newContext({ baseURL: origin, storageState: applicantState });
    const page = await ctx.newPage();
    await page.goto(`/f/${SLUG}`);
    await page.getByTestId("start-case").click();
    await expect(page).toHaveURL(/caseId=|\/cases\//);
    const fields = trace().steps.find((s) => s.step === 5)!.request.body.fields;
    await fillAndUpload(page, fields);
    await page.getByTestId("precheck").click();
    await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0);
    await page.getByTestId("request-confirmation").click();
    await expect(page).toHaveURL(/\/confirm\//);
    await page.reload();
    await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(0);
    await page.getByTestId("confirm-submit").click();
    await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(1);
    await expect(page.getByTestId("case-status")).toHaveAttribute("data-status", "SUBMITTED");
    const caseId = new URL(page.url()).searchParams.get("caseId") ?? page.url().split("/cases/")[1]?.split(/[/?#]/)[0];
    expect(caseId).toBeTruthy();

    const rctx = await browser.newContext({ baseURL: origin, storageState: reviewerState });
    const rpage = await rctx.newPage();
    await rpage.goto("/staff");
    await rpage.getByTestId(`staff-case-${caseId}`).click();
    // Wait for the reviewer's accept request to complete before reloading the applicant view.
    const accepted = rpage.waitForResponse((r) => /\/api\/v1\/cases\/[^/]+\/review$/.test(new URL(r.url()).pathname) && r.request().method() === "POST");
    await rpage.getByTestId("staff-accept").click();
    expect((await accepted).status()).toBe(200);

    await page.reload();
    await expect(page.getByTestId("case-status")).toHaveAttribute("data-status", "ACCEPTED");
    await expect(page.getByTestId("case-status")).toContainText(messages("zh-CN")["status.ACCEPTED"]);
    await ctx.close();
    await rctx.close();
  });
});
