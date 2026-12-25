import { expect, test } from "@playwright/test";
import { FILES, LOCALES, SLUG, messages, requireReachable, requireTarget, syntheticPdf, trace } from "../support/fixtures";
import { storageStateFor } from "../support/auth";
import { fillField } from "../support/fill";

/**
 * Browser demonstration from the delivery brief, section 八: wrong-contract
 * proof detected, only that proof replaced, applicant confirms, reviewer asks
 * for a clearer proof, applicant resumes from the original link, resubmits,
 * reviewer marks documents complete. Same caseId, two receiptIds, ACCEPTED.
 */
test.describe("AF-026 AF-028 AF-029 补件闭环（浏览器）", () => {
  test("AF-018 AF-026 AF-028 AF-029 correction loop keeps one case and adds a second receipt", async ({ browser, playwright }, testInfo) => {
    const origin = requireTarget(testInfo);
    const applicantState = storageStateFor(testInfo, "applicantA");
    const reviewerState = storageStateFor(testInfo, "reviewerA1");
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();

    const ctx = await browser.newContext({ baseURL: origin, storageState: applicantState });
    const page = await ctx.newPage();
    const fields = trace().steps.find((s) => s.step === 5)!.request.body.fields;
    await page.goto(`/f/${SLUG}`);
    await page.getByTestId("start-case").click();
    for (const [k, v] of Object.entries(fields)) await fillField(page.getByTestId(`field-${k}`), v as string);
    await page.getByTestId("save-draft").click();
    await page.getByTestId("upload-leasePages").setInputFiles({ name: FILES.leasePages, mimeType: "application/pdf", buffer: syntheticPdf(FILES.leasePages) });
    await page.getByTestId("upload-signedProof").setInputFiles({ name: FILES.wrongProof, mimeType: "application/pdf", buffer: syntheticPdf(FILES.wrongProof) });
    await page.getByTestId("precheck").click();
    const issues = page.getByTestId("precheck-issues");
    await expect(issues.locator("[data-code=LEASE_NO_MISMATCH]")).toHaveCount(1);
    await expect(issues).toContainText("ZL-1730");
    await expect(issues).toContainText("ZL-2846");
    for (const [k, v] of Object.entries(fields)) await expect(page.getByTestId(`field-${k}`)).toHaveValue(v as string);

    await page.getByTestId("upload-signedProof").setInputFiles({ name: FILES.goodProof, mimeType: "application/pdf", buffer: syntheticPdf(FILES.goodProof) });
    await page.getByTestId("precheck").click();
    await expect(issues.locator("[data-severity=BLOCKING]")).toHaveCount(0);
    await page.getByTestId("request-confirmation").click();
    await page.getByTestId("confirm-submit").click();
    await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(1);
    // The receipt list is also shown on /confirm/<id>; wait for the redirect to /f/<slug>?caseId=...
    // before reading the case id from the URL.
    await page.waitForURL(/caseId=/);
    const caseUrl = page.url();
    const firstReceipt = await page.getByTestId("receipt-list").locator("li").first().getAttribute("data-receipt-id");

    const rctx = await browser.newContext({ baseURL: origin, storageState: reviewerState });
    const rpage = await rctx.newPage();
    await rpage.goto("/staff");
    const caseId = new URL(caseUrl).searchParams.get("caseId") ?? caseUrl.split("/cases/")[1]?.split(/[/?#]/)[0] ?? "";
    await rpage.getByTestId(`staff-case-${caseId}`).click();
    await rpage.getByTestId("staff-correction-key-signedProof").check();
    await fillField(rpage.getByTestId("staff-correction-reason"), "签署末页模糊。请仅替换为清晰的签署证明，其他材料已保留。");
    // Wait for the correction request to complete before the applicant resumes the case.
    const corrected = rpage.waitForResponse((r) => /\/api\/v1\/cases\/[^/]+\/corrections$/.test(new URL(r.url()).pathname) && r.request().method() === "POST");
    await rpage.getByTestId("staff-request-correction").click();
    expect((await corrected).status()).toBe(201);

    // Applicant closes the session and reopens the original form link.
    await ctx.close();
    const ctx2 = await browser.newContext({ baseURL: origin, storageState: applicantState });
    const p2 = await ctx2.newPage();
    await p2.goto(`/f/${SLUG}`);
    await p2.getByTestId(`resume-case-${caseId}`).click();
    await expect(p2.getByTestId("case-status")).toHaveAttribute("data-status", "NEEDS_INFO");
    await expect(p2.getByTestId("correction-reason")).toContainText("签署末页模糊");
    await p2.getByTestId("upload-signedProof").setInputFiles({ name: FILES.clearProof, mimeType: "application/pdf", buffer: syntheticPdf(FILES.clearProof) });
    await p2.getByTestId("precheck").click();
    await p2.getByTestId("request-confirmation").click();
    await p2.getByTestId("confirm-submit").click();
    await expect(p2.getByTestId("receipt-list").locator("li")).toHaveCount(2);
    await expect(p2.getByTestId("receipt-list").locator(`li[data-receipt-id="${firstReceipt}"]`)).toHaveCount(1);

    await rpage.reload();
    // Wait for the reviewer's accept request to complete before checking the applicant view.
    const accepted = rpage.waitForResponse((r) => /\/api\/v1\/cases\/[^/]+\/review$/.test(new URL(r.url()).pathname) && r.request().method() === "POST");
    await rpage.getByTestId("staff-accept").click();
    expect((await accepted).status()).toBe(200);
    for (const locale of LOCALES) {
      await p2.goto(`${origin}/f/${SLUG}?lang=${locale}`);
      await p2.getByTestId(`resume-case-${caseId}`).click();
      await expect(p2.getByTestId("case-status")).toHaveAttribute("data-status", "ACCEPTED");
      await expect(p2.getByTestId("case-status")).toContainText(messages(locale)["status.ACCEPTED"]);
    }
    await ctx2.close();
    await rctx.close();
  });
});
