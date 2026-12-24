import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { Api } from "../support/api";
import { requireReachable, requireTarget } from "../support/fixtures";
import { supplierOnboardingSample } from "../../../packages/forms/src/samples.ts";
import type { FormDraft } from "../../../packages/forms/src/model.ts";
import { fillField } from "../support/fill";

// Round 20: the staff inbox Applicant column shows a human-readable applicant when the form has an
// applicant name field, keeps the account id visible as secondary text, falls back to the id when
// no name is available, and does not expose names to applicants. Fictional data only.

const LANGS = ["zh-CN", "en", "ja", "es"] as const;
const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });
const COLUMN: Record<(typeof LANGS)[number], string> = { "zh-CN": "申请人", en: "Applicant", ja: "申請者", es: "Solicitante" };
const SHOTS = process.env.INBOX_APPLICANT_SHOTS_DIR;

function draftWith(slug: string, fields: FormDraft["fields"]): FormDraft {
  const d = supplierOnboardingSample(slug) as FormDraft & { visibility?: string };
  d.visibility = "public";
  d.title = LL("姓名显示测试", "Name display test", "氏名表示テスト", "Prueba de nombre");
  d.fields = fields;
  d.rules = [];
  (d as FormDraft & { reviewGroup?: unknown }).reviewGroup = { defaultReviewerId: "r_hr1", specialistId: "sp_hr" };
  return d;
}

test.describe("Staff inbox applicant name (round 20)", () => {
  test("inbox shows the applicant name with the account id, in four languages", async ({ browser, playwright }, testInfo) => {
    test.setTimeout(300_000);
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    const project = testInfo.project.name;
    const stamp = `${project}-${Date.now().toString(36)}`;

    const edCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "editor") });
    const ed = new Api(edCtx, origin);
    const csrf = csrfHeadersFor("editor", origin);
    const publish = async (slug: string, fields: FormDraft["fields"]) => {
      expect((await ed.call("POST", "/api/v1/admin/forms", { headers: csrf, body: { template: "blank", slug } })).status).toBe(201);
      const cur = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
      const saved = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, { headers: csrf, body: { draftRevision: cur.body.draftRevision, draft: { ...cur.body.draft, ...draftWith(slug, fields) } } });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      const pub = await ed.call("POST", `/api/v1/admin/forms/${slug}/publish`, { headers: csrf, body: { draftRevision: saved.body.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
      expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    };
    const namedSlug = `r20-named-${stamp}`.slice(0, 79);
    const plainSlug = `r20-plain-${stamp}`.slice(0, 79);
    await publish(namedSlug, [
      { key: "applicantName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("申请人姓名", "Applicant name", "申請者氏名", "Nombre del solicitante") },
    ]);
    await publish(plainSlug, [
      { key: "borrowerName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("借用人姓名", "Borrower name", "借用者氏名", "Nombre del prestatario") },
    ]);
    await edCtx.dispose();

    const appCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
    const page = await appCtx.newPage();
    const submit = async (slug: string, key: string, value: string) => {
      await page.goto(`/f/${slug}?lang=zh-CN`);
      await page.getByTestId("start-case").click();
      await page.waitForURL(/caseId=/);
      const id = new URL(page.url()).searchParams.get("caseId") ?? "";
      await fillField(page.getByTestId(`field-${key}`), value);
      await page.getByTestId("save-draft").click();
      await page.getByTestId("precheck").click();
      await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0);
      await page.getByTestId("request-confirmation").click();
      await page.waitForURL(/\/confirm\//);
      await page.getByTestId("confirm-submit").click();
      await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(1);
      return id;
    };
    const namedCase = await submit(namedSlug, "applicantName", "林夏");
    const plainCase = await submit(plainSlug, "borrowerName", "陈晨");

    // The applicant cannot read the staff inbox.
    const appInbox = await appCtx.request.get(`${origin}/api/v1/staff/inbox?limit=100`);
    const appText = await appInbox.text();
    if (appInbox.status() === 200) expect(JSON.parse(appText).items ?? []).toEqual([]);
    expect(appText.includes(namedCase)).toBe(false);

    const rvCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1") });
    const rv = await rvCtx.newPage();
    const api = await rvCtx.request.get(`${origin}/api/v1/staff/inbox?limit=100`);
    expect(api.status()).toBe(200);
    const items = ((await api.json()) as { items: Array<{ caseId: string; applicantId: string; applicantName?: string; applicantNameSource?: string }> }).items;
    const named = items.find((i) => i.caseId === namedCase);
    const plain = items.find((i) => i.caseId === plainCase);
    expect(named?.applicantId).toBe("u_linxia");
    expect(named?.applicantName).toBe("林夏");
    expect(named?.applicantNameSource).toBe("formAnswer");
    expect(plain?.applicantId).toBe("u_linxia");
    expect(plain?.applicantName).toBe("u_linxia");
    expect(plain?.applicantNameSource).toBe("principalId");

    // A reviewer of another tenant sees neither case.
    const otherCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "reviewerB") });
    const otherText = await (await otherCtx.get(`${origin}/api/v1/staff/inbox?limit=100`)).text();
    expect(otherText.includes(namedCase)).toBe(false);
    expect(otherText.includes("林夏")).toBe(false);
    await otherCtx.dispose();

    for (const lang of LANGS) {
      await rv.goto(`/staff?lang=${lang}`);
      const cell = rv.getByTestId(`staff-queue-applicant-${namedCase}`);
      await expect(cell).toHaveAttribute("data-applicant-source", "formAnswer");
      await expect(rv.getByTestId(`staff-queue-applicant-name-${namedCase}`)).toHaveText("林夏");
      await expect(rv.getByTestId(`staff-queue-applicant-id-${namedCase}`)).toHaveText("u_linxia");
      await expect(rv.getByRole("columnheader", { name: COLUMN[lang], exact: true })).toBeVisible();
      // No applicant name field: the id stays, as before.
      await expect(rv.getByTestId(`staff-queue-applicant-${plainCase}`)).toHaveText("u_linxia");
      if (project === "chromium" && SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await cell.scrollIntoViewIfNeeded();
        await rv.screenshot({ path: `${SHOTS}/staff-inbox-${lang}.png`, fullPage: true });
      }
    }
    await rvCtx.close();
    await appCtx.close();
  });
});
