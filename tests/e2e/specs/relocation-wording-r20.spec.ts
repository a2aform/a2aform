import { expect, test, type Page } from "@playwright/test";
import { FILES, LOCALES, messages, requireReachable, requireTarget, syntheticPdf, trace, type Locale } from "../support/fixtures";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { Api } from "../support/api";
import { fillField } from "../support/fill";

// Round 20: relocation-specific wording ("subsidy pending", "proof of signing" correction hint,
// relocation accepted wording) is shown only for the built-in relocation forms, identified by slug.
// A custom form created in the admin editor from the relocation template reuses the legacy
// relocation rule types and must show the generic wording in all four languages, on applicant,
// confirmation and staff pages. The built-in relocation and relocation-webonly forms keep their
// relocation wording. Fictional data only.

type Kind = "custom" | "relocation";

async function publishRelocationCopy(ed: Api, origin: string, slug: string) {
  const csrf = csrfHeadersFor("editor", origin);
  expect((await ed.call("POST", "/api/v1/admin/forms", { headers: csrf, body: { template: "relocation", slug } })).status).toBe(201);
  const cur = await ed.call("GET", "/api/v1/admin/forms/" + slug);
  const saved = await ed.call("PATCH", "/api/v1/admin/forms/" + slug, {
    headers: csrf,
    body: { draftRevision: cur.body.draftRevision, draft: { ...cur.body.draft, reviewGroup: { defaultReviewerId: "r_hr1", specialistId: "sp_hr" } } },
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const pub = await ed.call("POST", "/api/v1/admin/forms/" + slug + "/publish", { headers: csrf, body: { draftRevision: saved.body.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
  expect(pub.status, JSON.stringify(pub.body)).toBe(200);
}

async function submitRelocationCase(page: Page, slug: string): Promise<{ caseId: string; confirmUrl: string }> {
  const fields = trace().steps.find((s) => s.step === 5)!.request.body.fields as Record<string, string>;
  // The entry page shows start-case once the manifest arrives, before the applicant's case list.
  // When the case list arrives it can move the button, so wait for the list response first.
  const casesLoaded = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/forms/" + slug + "/cases" && r.request().method() === "GET");
  await page.goto("/f/" + slug + "?lang=zh-CN");
  await casesLoaded;
  await expect(page.getByTestId("start-case")).toBeVisible();
  await page.getByTestId("start-case").click();
  await page.waitForURL(/caseId=/);
  const caseId = new URL(page.url()).searchParams.get("caseId") ?? "";
  for (const [k, v] of Object.entries(fields)) await fillField(page.getByTestId("field-" + k), v);
  const identity = page.getByTestId("field-identityCheck");
  if (await identity.count()) await fillField(identity, "ID-0000");
  await page.getByTestId("save-draft").click();
  await page.getByTestId("upload-leasePages").setInputFiles({ name: FILES.leasePages, mimeType: "application/pdf", buffer: syntheticPdf(FILES.leasePages) });
  await expect(page.getByText(FILES.leasePages).first()).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("upload-signedProof").setInputFiles({ name: FILES.goodProof, mimeType: "application/pdf", buffer: syntheticPdf(FILES.goodProof) });
  await expect(page.getByText(FILES.goodProof).first()).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("precheck").click();
  await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0);
  await page.getByTestId("request-confirmation").click();
  await page.waitForURL(/\/confirm\//);
  const confirmUrl = new URL(page.url()).pathname;
  await page.getByTestId("confirm-submit").click();
  await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(1);
  return { caseId, confirmUrl };
}

async function openCase(page: Page, slug: string, caseId: string, lang: Locale) {
  await page.goto("/f/" + slug + "?lang=" + lang);
  await page.getByTestId("resume-case-" + caseId).click();
}

async function checkCorrectionWording(page: Page, slug: string, caseId: string, kind: Kind) {
  for (const lang of LOCALES) {
    const m = messages(lang);
    await openCase(page, slug, caseId, lang);
    await expect(page.getByTestId("correction-reason")).toBeVisible();
    const main = page.locator("main");
    if (kind === "relocation") {
      await expect(main, slug + " " + lang + " keeps relocation correction hint").toContainText(m["correction.proof"]!);
    } else {
      await expect(main, slug + " " + lang + " uses generic correction hint").toContainText(m["correction.items"]!);
      await expect(main, slug + " " + lang + " has no relocation correction hint").not.toContainText(m["correction.proof"]!);
    }
  }
}

async function checkAcceptedWording(page: Page, slug: string, caseId: string, confirmUrl: string, kind: Kind) {
  for (const lang of LOCALES) {
    const m = messages(lang);
    const status = kind === "relocation" ? m["status.ACCEPTED"]! : m["status.ACCEPTED.generic"]!;

    // Entry page case list
    await page.goto("/f/" + slug + "?lang=" + lang);
    const resume = page.getByTestId("resume-case-" + caseId);
    await expect(resume).toBeVisible();
    await expect(page.locator("main"), slug + " " + lang + " entry list status").toContainText(status);

    // Status page
    await resume.click();
    await expect(page.getByTestId("case-status")).toHaveAttribute("data-status", "ACCEPTED");
    const statusMain = page.locator("main");
    await expect(statusMain, slug + " " + lang + " status badge").toContainText(status);
    if (kind === "relocation") {
      await expect(statusMain).toContainText(m["status.acceptedNote"]!);
    } else {
      await expect(statusMain).toContainText(m["status.acceptedNote.generic"]!);
      await expect(statusMain, slug + " " + lang + " status page has no relocation accepted note").not.toContainText(m["status.acceptedNote"]!);
    }

    // Reopened confirmation link of the accepted case
    await page.goto(confirmUrl + "?lang=" + lang);
    await expect(page.locator("main")).toContainText(status);
    if (kind === "custom") {
      await expect(page.locator("main"), slug + " " + lang + " confirmation has no relocation accepted status").not.toContainText(m["status.ACCEPTED"]!);
    }
  }
}

test.describe("Relocation wording only for built-in relocation forms (round 20)", () => {
  test("custom form from the relocation template shows generic wording; relocation and relocation-webonly keep theirs", async ({ browser, playwright }, testInfo) => {
    test.setTimeout(240_000);
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();

    const custom = ("r20-lease-" + testInfo.project.name + "-" + Date.now().toString(36)).slice(0, 79);
    const edCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "editor") });
    await publishRelocationCopy(new Api(edCtx, origin), origin, custom);
    await edCtx.dispose();

    const appCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
    const page = await appCtx.newPage();
    const rvCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1") });
    const rv = await rvCtx.newPage();

    const targets: Array<{ slug: string; kind: Kind }> = [
      { slug: custom, kind: "custom" },
      { slug: "relocation", kind: "relocation" },
      { slug: "relocation-webonly", kind: "relocation" },
    ];
    for (const { slug, kind } of targets) {
      const { caseId, confirmUrl } = await submitRelocationCase(page, slug);

      await rv.goto("/staff/cases/" + caseId);
      await rv.getByTestId("staff-correction-key-signedProof").check();
      await fillField(rv.getByTestId("staff-correction-reason"), "请补充材料（虚构测试）。");
      await rv.getByTestId("staff-request-correction").click();
      await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "NEEDS_INFO");
      await checkCorrectionWording(page, slug, caseId, kind);

      // Replace the requested proof, then resubmit the correction.
      await openCase(page, slug, caseId, "zh-CN");
      await page.getByTestId("upload-signedProof").setInputFiles({ name: FILES.clearProof, mimeType: "application/pdf", buffer: syntheticPdf(FILES.clearProof) });
      await expect(page.getByText(FILES.clearProof).first()).toBeVisible({ timeout: 20_000 });
      await page.getByTestId("precheck").click();
      await page.getByTestId("request-confirmation").click();
      await page.waitForURL(/\/confirm\//);
      await page.getByTestId("confirm-submit").click();
      await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(2);

      await rv.goto("/staff/cases/" + caseId + "?lang=zh-CN");
      await rv.getByTestId("staff-accept").click();
      await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "ACCEPTED");
      for (const lang of LOCALES) {
        const m = messages(lang);
        const want = kind === "relocation" ? m["status.ACCEPTED"]! : m["status.ACCEPTED.generic"]!;
        await rv.goto("/staff/cases/" + caseId + "?lang=" + lang);
        await expect(rv.getByTestId("staff-case-status"), slug + " " + lang + " staff detail status").toContainText(want);
        await rv.goto("/staff?lang=" + lang);
        await expect(rv.getByTestId("staff-queue-status-" + caseId), slug + " " + lang + " staff inbox status").toContainText(want);
      }

      await checkAcceptedWording(page, slug, caseId, confirmUrl, kind);
    }
    await appCtx.close();
    await rvCtx.close();
  });
});
