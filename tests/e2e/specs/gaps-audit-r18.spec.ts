import { expect, test, type Page } from "@playwright/test";
import { csrfHeadersFor, storageStateFor } from "../support/auth";
import { Api } from "../support/api";
import { requireReachable, requireTarget } from "../support/fixtures";
import { supplierOnboardingSample } from "../../../packages/forms/src/samples.ts";
import type { FormDraft } from "../../../packages/forms/src/model.ts";
import { chooseOption, fillField } from "../support/fill";

// Round 18 remaining-gaps audit regressions (fictional data only):
// 1. The personal confirmation page (/confirm/:id) of a non-relocation form keeps showing that
//    form when the bootstrap request for the default form ("relocation") finishes right after the
//    confirmation preview has resolved the case's own form.
// 2. Reopening the confirmation link of an ACCEPTED non-relocation case uses generic accepted
//    wording, not the relocation "allowance" wording.
// 3. The staff inbox table headers stay on one line in every language at desktop and tablet widths.

const LL = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

function equipmentLoan(slug: string): FormDraft {
  const d = supplierOnboardingSample(slug);
  d.title = LL("设备借用申请", "Equipment loan request", "備品貸出申請", "Solicitud de préstamo de equipo");
  d.recipient = LL("青屿图书馆设备部", "Qingyu Library Equipment Desk", "青嶼図書館備品窓口", "Mostrador de equipos de la Biblioteca Qingyu");
  d.purpose = LL("登记并审核设备借用申请", "Register and review equipment loan requests", "備品の貸出申請を登録し審査します", "Registrar y revisar solicitudes de préstamo de equipo");
  d.fields = [
    { key: "borrowerName", type: "text", required: true, webOnly: false, pasteAllowed: true, label: LL("借用人姓名", "Borrower name", "借用者氏名", "Nombre del prestatario") },
    {
      key: "equipmentType", type: "select", required: true, webOnly: false, pasteAllowed: true,
      label: LL("设备类型", "Equipment type", "備品の種類", "Tipo de equipo"),
      options: [
        { value: "camera", label: LL("相机", "Camera", "カメラ", "Cámara") },
        { value: "projector", label: LL("投影仪", "Projector", "プロジェクター", "Proyector") },
      ],
    },
    { key: "agreeTerms", type: "boolean", required: true, webOnly: false, pasteAllowed: false, label: LL("同意借用须知", "I agree to the loan terms", "貸出規約に同意する", "Acepto las condiciones del préstamo") },
  ];
  d.rules = [];
  return d;
}

async function publish(ed: Api, origin: string, slug: string, draft: FormDraft) {
  const csrf = csrfHeadersFor("editor", origin);
  expect((await ed.call("POST", "/api/v1/admin/forms", { headers: csrf, body: { template: "blank", slug } })).status).toBe(201);
  const cur = await ed.call("GET", `/api/v1/admin/forms/${slug}`);
  const saved = await ed.call("PATCH", `/api/v1/admin/forms/${slug}`, {
    headers: csrf,
    body: { draftRevision: cur.body.draftRevision, draft: { ...draft, reviewGroup: { defaultReviewerId: "r_hr1", specialistId: "sp_hr" } } },
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const pub = await ed.call("POST", `/api/v1/admin/forms/${slug}/publish`, { headers: csrf, body: { draftRevision: saved.body.draftRevision, channels: { web: true, mcp: true, a2a: true } } });
  expect(pub.status, JSON.stringify(pub.body)).toBe(200);
}

async function headerHeights(page: Page): Promise<number[]> {
  return page.locator("table").first().locator("thead th").evaluateAll((ths) => ths.map((th) => Math.round(th.getBoundingClientRect().height)));
}

test.describe("Remaining gaps audit (round 18)", () => {
  test("confirmation page keeps the case's own form, generic accepted wording, staff inbox headers on one line", async ({ browser, playwright }, testInfo) => {
    test.setTimeout(240_000);
    const origin = requireTarget(testInfo);
    const probe = await playwright.request.newContext();
    await requireReachable(testInfo, probe, origin);
    await probe.dispose();
    const slug = `r18-loan-${testInfo.project.name}-${Date.now().toString(36)}`.slice(0, 79);
    const edCtx = await playwright.request.newContext({ storageState: storageStateFor(testInfo, "editor") });
    await publish(new Api(edCtx, origin), origin, slug, equipmentLoan(slug));
    await edCtx.dispose();

    const appCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "applicantA") });
    const page = await appCtx.newPage();
    await page.goto(`/f/${slug}?lang=zh-CN`);
    await page.getByTestId("start-case").click();
    await page.waitForURL(/caseId=/);
    const caseId = new URL(page.url()).searchParams.get("caseId") ?? "";
    await fillField(page.getByTestId("field-borrowerName"), "林夏");
    await chooseOption(page.getByTestId("field-equipmentType"), "camera");
    await page.getByTestId("field-agreeTerms").check();
    await page.getByTestId("save-draft").click();
    await page.getByTestId("precheck").click();
    await expect(page.getByTestId("precheck-issues").locator("[data-severity=BLOCKING]")).toHaveCount(0);
    await page.getByTestId("request-confirmation").click();
    await page.waitForURL(/\/confirm\//);
    const confirmUrl = new URL(page.url()).pathname;

    // 1. Hold the default form's manifest until the case's own manifest has arrived, several times.
    for (let i = 0; i < 4; i++) {
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => { release = r; });
      await page.route("**/api/v1/forms/relocation/manifest*", async (route) => { await gate; await route.continue(); });
      const ownManifest = page.waitForResponse((r) => r.url().includes(`/api/v1/forms/${slug}/manifest`));
      await page.goto(`${confirmUrl}?lang=zh-CN`);
      await ownManifest;
      release();
      await expect(page.getByTestId("confirm-submit")).toBeVisible();
      await page.waitForTimeout(500);
      await expect(page.locator("main")).toContainText("青屿图书馆设备部");
      await expect(page.getByText("承租人姓名")).toHaveCount(0);
      await page.unroute("**/api/v1/forms/relocation/manifest*");
    }
    // Plain reloads in the other languages.
    for (const [lang, recipient] of [["en", "Qingyu Library Equipment Desk"], ["ja", "青嶼図書館備品窓口"], ["es", "Mostrador de equipos de la Biblioteca Qingyu"]] as const) {
      await page.goto(`${confirmUrl}?lang=${lang}`);
      await expect(page.getByTestId("confirm-submit")).toBeVisible();
      await expect(page.locator("main")).toContainText(recipient);
    }
    await page.goto(`${confirmUrl}?lang=zh-CN`);
    await page.getByTestId("confirm-submit").click();
    await expect(page.getByTestId("receipt-list").locator("li")).toHaveCount(1);

    // Reviewer accepts.
    const rvCtx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1") });
    const rv = await rvCtx.newPage();
    await rv.goto(`/staff/cases/${caseId}`);
    await rv.getByTestId("staff-accept").click();
    await expect(rv.getByTestId("staff-case-status")).toHaveAttribute("data-status", "ACCEPTED");

    // 2. Reopened confirmation link of the accepted case.
    const accepted: Record<string, [string, RegExp]> = {
      "zh-CN": ["材料已收齐，后续审批待处理", /补贴/],
      en: ["Documents complete. Further review pending.", /allowance|subsidy/i],
      ja: ["書類がそろいました。今後の審査をお待ちください", /手当/],
      es: ["Documentación completa. Pendiente de revisión posterior.", /ayuda|subsidio/i],
    };
    for (const [lang, [text, relocationOnly]] of Object.entries(accepted)) {
      await page.goto(`${confirmUrl}?lang=${lang}`);
      await expect(page.locator("main")).toContainText(text);
      await expect(page.locator("main")).not.toContainText(relocationOnly);
    }
    await appCtx.close();

    // 3. Staff inbox headers are single-line in four languages at 1280, 1024 and 768 px.
    for (const width of [1280, 1024, 768]) {
      for (const lang of ["zh-CN", "en", "ja", "es"]) {
        const ctx = await browser.newContext({ baseURL: origin, storageState: storageStateFor(testInfo, "reviewerA1"), viewport: { width, height: 900 } });
        const inbox = await ctx.newPage();
        await inbox.goto(`/staff/inbox?lang=${lang}`);
        await inbox.locator("table").first().locator("tbody tr").first().waitFor();
        const heights = await headerHeights(inbox);
        expect(heights.length).toBeGreaterThan(0);
        for (const h of heights) expect(h, `${lang} @ ${width}: header heights ${heights.join(",")}`).toBeLessThan(56);
        await ctx.close();
      }
    }
    await rvCtx.close();
  });
});
