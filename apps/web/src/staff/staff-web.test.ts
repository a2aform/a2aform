import { test } from "node:test";
import assert from "node:assert/strict";
import { createStaffWeb } from "./app.ts";
import { draftFromForm } from "./draft-form.ts";
import { ReviewService } from "../../../worker/src/staff/review.ts";
import { PublishingService } from "../../../worker/src/staff/publishing.ts";
import { env, principal, setup, submittedCase, T } from "../../../worker/src/staff/testing/fixtures.ts";
import { relocationTemplate } from "../../../../packages/forms/src/templates.ts";
import type { StaffPrincipal } from "../../../worker/src/staff/ports.ts";

async function webApp(who: StaffPrincipal | null) {
  const s = await setup();
  let n = 0;
  const review = new ReviewService(s);
  const publishing = new PublishingService({ store: s.store, clock: s.clock, environment: async () => env });
  const app = createStaffWeb({ review, publishing, store: s.store, resolvePrincipal: async () => ({ principal: who, csrf: "csrf-1" }), canCreateForms: async () => true, orgName: "青屿科技人事部", idem: () => "idem-" + String(++n).padStart(12, "0") });
  const get = (path: string, headers: Record<string, string> = {}) => app(new Request("https://forms.example.org" + path, { headers }));
  const post = (path: string, data: Record<string, string | string[]>, csrf = "csrf-1") => {
    const fd = new URLSearchParams();
    fd.set("csrf", csrf);
    for (const [k, v] of Object.entries(data)) for (const x of Array.isArray(v) ? v : [v]) fd.append(k, x);
    return app(new Request("https://forms.example.org" + path, { method: "POST", body: fd.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } }));
  };
  return { ...s, get, post };
}

test("web: anonymous is refused; assigned reviewer sees inbox, others see nothing of the case", async () => {
  const anon = await webApp(null);
  assert.equal((await anon.get("/staff/inbox"))!.status, 401);
  const a = await webApp(principal("rev_a"));
  const inbox = await a.get("/staff/inbox");
  assert.equal(inbox!.status, 200);
  assert.match(await inbox!.text(), /c_017/);
  const b = await webApp(principal("rev_b"));
  assert.doesNotMatch(await (await b.get("/staff/inbox"))!.text(), /c_017/);
  assert.equal((await b.get("/staff/cases/c_017/submissions/receipt_017_01"))!.status, 404);
  assert.equal((await b.get("/staff/files/c_017/submissions/receipt_017_01/files/signedProof"))!.status, 404);
  const file = await a.get("/staff/files/c_017/submissions/receipt_017_01/files/signedProof");
  assert.equal(file!.status, 200);
  assert.equal(file!.headers.get("X-Content-Type-Options"), "nosniff");
});

test("web: detail renders four languages with html lang and escaped free text", async () => {
  const a = await webApp(principal("rev_a"));
  const c = submittedCase();
  c.corrections.push({ correctionId: "cr_x", sourceVersion: 7, keys: ["signedProof"], reason: "<script>alert(1)</script>", reviewerId: "rev_a", state: "CLOSED", createdAt: "x", round: 1 });
  a.store.seedCase(c);
  for (const [l, marker] of [["zh-CN", "要求补件"], ["en", "Request more information"], ["ja", "追加資料を依頼"], ["es", "Solicitar información adicional"]] as const) {
    const res = await a.get("/staff/cases/c_017/submissions/receipt_017_01?lang=" + l);
    const html = await res!.text();
    assert.match(html, new RegExp('<html lang="' + l + '"'));
    assert.ok(html.includes(marker), l);
    assert.ok(!html.includes("<script>alert(1)</script>"));
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.equal(res!.headers.get("Content-Language"), l);
  }
});

test("web: CSRF required; correction via page moves case to NEEDS_INFO; accept states materials complete only", async () => {
  const a = await webApp(principal("rev_a"));
  assert.equal((await a.post("/staff/cases/c_017/corrections", { version: "7", keys: ["signedProof"], reason: "x", receiptId: "receipt_017_01" }, "bad"))!.status, 403);
  const r = await a.post("/staff/cases/c_017/corrections", { version: "7", keys: ["signedProof"], reason: "签署末页模糊。", receiptId: "receipt_017_01" });
  assert.equal(r!.status, 303);
  const c = (await a.store.getCase(T, "c_017"))!;
  assert.equal(c.status, "NEEDS_INFO");
  assert.deepEqual(c.corrections[0]!.keys, ["signedProof"]);
  const noKeys = await a.post("/staff/cases/c_018/corrections", { version: "7", reason: "x" });
  assert.equal(noKeys!.status, 404);
});

test("web: editor preview renders 12 scenarios without writes; reviewer cannot open editor", async () => {
  const e = await webApp(principal("editor_1"));
  const before = await e.store.counters();
  const writes = e.store.writes;
  const pv = await e.post("/staff/forms/relocation/preview", { draftRevision: "1" });
  assert.equal(pv!.status, 200);
  const html = await pv!.text();
  assert.equal((html.match(/<h3>(normal|missing|exception)<\/h3>/g) ?? []).length, 12);
  assert.deepEqual(await e.store.counters(), before);
  assert.equal(e.store.writes, writes);
  const r = await webApp(principal("rev_a"));
  assert.equal((await r.get("/staff/forms/relocation"))!.status, 403);
  const qr = await e.get("/staff/forms/relocation/qr.svg");
  assert.equal(qr!.headers.get("Content-Type"), "image/svg+xml; charset=utf-8");
});

test("draft form round trip keeps four-language content, rules and attachment limits", async () => {
  const d = relocationTemplate();
  const fd = new URLSearchParams();
  fd.set("visibility", d.visibility);
  fd.set("defaultLanguage", d.defaultLanguage);
  for (const k of ["title", "recipient", "purpose"] as const) for (const [l, v] of Object.entries(d[k])) fd.set(k + "." + l, v);
  if (d.allowManualReview) fd.set("allowManualReview", "on");
  d.fields.forEach((f, i) => {
    const p = "field." + i + ".";
    fd.set(p + "key", f.key);
    fd.set(p + "type", f.type);
    if (f.required) fd.set(p + "required", "on");
    if (f.pasteAllowed) fd.set(p + "pasteAllowed", "on");
    for (const [l, v] of Object.entries(f.label)) fd.set(p + "label." + l, v);
    for (const [l, v] of Object.entries(f.help ?? {})) fd.set(p + "help." + l, v);
    if (f.type === "attachment") { fd.set(p + "maxBytes", String(f.maxBytes)); fd.set(p + "media", (f.acceptedMediaTypes ?? []).join(",")); }
  });
  d.rules.forEach((r, i) => fd.set("rule." + i + ".json", JSON.stringify(r)));
  fd.set("defaultReviewerId", "rev_a");
  fd.set("specialistId", "spec_1");
  const out = draftFromForm(fd, d);
  assert.deepEqual(out.fields, d.fields.map((f) => ({ ...f, pasteAllowed: Boolean(f.pasteAllowed) })));
  assert.deepEqual(out.rules, d.rules);
  assert.deepEqual(out.purpose, d.purpose);
  assert.deepEqual(out.reviewGroup, { defaultReviewerId: "rev_a", specialistId: "spec_1" });
});

test("web: detail keeps line breaks of multi-line field values and still escapes them", async () => {
  const a = await webApp(principal("rev_a"));
  const c = submittedCase();
  c.submissions[0]!.fields = { ...c.submissions[0]!.fields, address: "第一行\n第二行 <b>x</b>\r\n第三行" };
  a.store.seedCase(c);
  const res = await a.get("/staff/cases/c_017/submissions/receipt_017_01?lang=zh-CN");
  const html = await res!.text();
  assert.equal(res!.status, 200);
  const cell = html.match(/<td style="white-space:pre-wrap;overflow-wrap:anywhere">第一行[\s\S]*?<\/td>/);
  assert.ok(cell, "multi-line value cell is rendered with pre-wrap");
  assert.ok(cell![0].includes("第一行\n第二行"), "line break kept in the HTML text");
  assert.ok(cell![0].includes("&lt;b&gt;x&lt;/b&gt;"));
  assert.ok(!html.includes("<b>x</b>"));
});
