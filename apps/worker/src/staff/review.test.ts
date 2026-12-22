import { test } from "node:test";
import assert from "node:assert/strict";
import { ReviewService } from "./review.ts";
import { PublishingService } from "./publishing.ts";
import { createStaffRouter } from "./router.ts";
import { StaffError } from "./errors.ts";
import { STAFF_MESSAGES } from "./messages.ts";
import { OTHER, env, principal, relocationForm, resubmit, setup, submittedCase, T } from "./testing/fixtures.ts";

async function code(p: Promise<unknown>): Promise<string> {
  try { await p; return "OK"; } catch (e) { return e instanceof StaffError ? e.status + ":" + e.code : "ERR:" + String(e); }
}

async function svc() {
  const s = await setup();
  return { ...s, review: new ReviewService(s) };
}

test("AF-013 drafts are invisible to reviewers; only the assigned reviewer of the same tenant sees submitted snapshots", async () => {
  const { review, store } = await svc();
  store.seedCase(submittedCase({ caseId: "c_draft", status: "DRAFT", submissions: [], assignment: undefined, version: 2 }));
  store.seedCase(submittedCase({ caseId: "c_other", tenantId: OTHER, assignment: { reviewerId: "rev_a", assignedVersion: 7, assignedAt: "x" } }));
  const inboxA = await review.inbox(principal("rev_a"));
  assert.deepEqual(inboxA.items.map((i) => i.caseId), ["c_017"]);
  assert.deepEqual((await review.inbox(principal("rev_b"))).items, []);
  assert.equal(await code(review.submission(principal("rev_b"), "c_017", "receipt_017_01")), "404:NOT_FOUND");
  assert.equal(await code(review.submission(principal("rev_a", { tenantId: OTHER }), "c_other", "receipt_017_01")), "404:NOT_FOUND");
  assert.equal(await code(review.submission(principal("applicant_jia"), "c_017", "receipt_017_01")), "404:NOT_FOUND");
  assert.equal(await code(review.submission(null, "c_017", "receipt_017_01")), "401:UNAUTHENTICATED");
  assert.equal(await code(review.submission(principal("rev_a", { channel: "agent" }), "c_017", "receipt_017_01")), "403:FORBIDDEN");
  assert.equal(await code(review.submission(principal("rev_a"), "c_draft", "receipt_017_01")), "404:NOT_FOUND");
});

test("AF-013 reassignment immediately removes the previous reviewer's access", async () => {
  const { review } = await svc();
  const r = await review.assign(principal("manager_1"), "c_017", { reviewerId: "rev_b", version: 7, reason: "轮岗" });
  assert.equal(r.assignee, "rev_b");
  assert.equal(await code(review.submission(principal("rev_a"), "c_017", "receipt_017_01")), "404:NOT_FOUND");
  assert.equal((await review.submission(principal("rev_b"), "c_017", "receipt_017_01")).caseId, "c_017");
  assert.equal(await code(review.assign(principal("rev_b"), "c_017", { reviewerId: "rev_a", version: 8, reason: "x" })), "403:FORBIDDEN");
  assert.equal(await code(review.assign(principal("manager_1"), "c_017", { reviewerId: "editor_1", version: 8, reason: "x" })), "422:ASSIGNEE_INVALID");
});

test("reviewer sees only formal snapshots, never unsubmitted working edits", async () => {
  const { review, store } = await svc();
  await review.requestCorrection(principal("rev_a"), "c_017", { version: 7, keys: ["signedProof"], reason: "签署末页模糊。请仅替换为清晰的签署证明。" });
  const c = (await store.getCase(T, "c_017"))!;
  c.workingFields = { renterName: "UNSUBMITTED-EDIT" };
  c.status = "NEEDS_INFO";
  store.seedCase(c);
  const view = await review.submission(principal("rev_a"), "c_017", "receipt_017_01");
  assert.equal(view.reviewStatus, "NEEDS_INFO");
  assert.ok(!JSON.stringify(view).includes("UNSUBMITTED-EDIT"));
  assert.equal(view.snapshot.fields.find((f) => f.key === "renterName")?.value, "林夏");
});

test("AF-026 correction targets only the listed keys of the locked definition and requires a reason", async () => {
  const { review, store } = await svc();
  assert.equal(await code(review.requestCorrection(principal("rev_a"), "c_017", { version: 7, keys: ["ghost"], reason: "x" })), "422:FIELD_NOT_ALLOWED");
  assert.equal(await code(review.requestCorrection(principal("rev_a"), "c_017", { version: 7, keys: [], reason: "x" })), "400:INVALID_REQUEST");
  assert.equal(await code(review.requestCorrection(principal("rev_a"), "c_017", { version: 7, keys: ["signedProof"], reason: "  " })), "400:INVALID_REQUEST");
  assert.equal(await code(review.requestCorrection(principal("rev_b"), "c_017", { version: 7, keys: ["signedProof"], reason: "x" })), "404:NOT_FOUND");
  assert.equal(await code(review.requestCorrection(principal("rev_a"), "c_017", { version: 6, keys: ["signedProof"], reason: "x" })), "409:VERSION_CONFLICT");
  const r = await review.requestCorrection(principal("rev_a"), "c_017", { version: 7, keys: ["signedProof"], reason: "签署末页模糊。请仅替换为清晰的签署证明，其他材料已保留。" });
  assert.equal(r.status, "NEEDS_INFO");
  assert.equal(r.version, 8);
  assert.deepEqual(r.correction?.keys, ["signedProof"]);
  assert.equal(r.receipts.length, 1);
  assert.equal(store.outbox.length, 1);
  assert.equal(await code(review.requestCorrection(principal("rev_a"), "c_017", { version: 8, keys: ["signedProof"], reason: "again" })), "409:INVALID_STATE");
});

test("full loop: correction, resubmission with second receipt, history diff, materials complete separate from approval", async () => {
  const { review, store, files } = await svc();
  await review.requestCorrection(principal("rev_a"), "c_017", { version: 7, keys: ["signedProof"], reason: "签署末页模糊。" });
  const after = resubmit((await store.getCase(T, "c_017"))!);
  store.seedCase(after);
  files.put(T, "c_017", "receipt_017_02", "signedProof", "at_13", "proof-ZL-2846-clear.pdf");
  const v2 = await review.submission(principal("rev_a"), "c_017", "receipt_017_02");
  assert.deepEqual(v2.receipts.map((x) => x.receiptId), ["receipt_017_01", "receipt_017_02"]);
  assert.deepEqual(v2.changes, [{ key: "signedProof", kind: "attachment", before: "proof-ZL-2846.pdf", after: "proof-ZL-2846-clear.pdf" }]);
  const v1 = await review.submission(principal("rev_a"), "c_017", "receipt_017_01");
  assert.equal(v1.isLatestRound, false);
  assert.equal(v1.actions.accept, false);
  assert.equal(v1.snapshot.attachments.find((a) => a.key === "signedProof")?.attachmentId, "at_12");
  const done = await review.accept(principal("rev_a"), "c_017", { version: 11 });
  assert.equal(done.status, "ACCEPTED");
  assert.equal(done.acceptanceMeaning, "MATERIALS_COMPLETE_APPROVAL_PENDING");
  assert.equal(done.receipts.length, 2);
  assert.equal(await code(review.accept(principal("rev_a"), "c_017", { version: 12 })), "409:INVALID_STATE");
});

test("AF-020 review-required warnings are surfaced to the reviewer without marking materials complete", async () => {
  const { review, store } = await svc();
  const c = submittedCase();
  c.submissions[0]!.findings = [{ key: "signedProof", code: "REVIEW_REQUIRED", severity: "warning" }];
  store.seedCase(c);
  const inbox = await review.inbox(principal("rev_a"), { todo: true });
  assert.equal(inbox.items[0]!.needsManualReview, true);
  const v = await review.submission(principal("rev_a"), "c_017", "receipt_017_01");
  assert.equal(v.snapshot.findings[0]!.code, "REVIEW_REQUIRED");
  assert.equal(v.status, "SUBMITTED");
});

test("AF-040 escalated exceptions: only the assigned specialist resolves; accept and repeat correction are blocked meanwhile", async () => {
  const { review, store } = await svc();
  const c = submittedCase({ version: 11, assignment: { reviewerId: "spec_1", assignedVersion: 11, assignedAt: "x" } });
  c.corrections.push({ correctionId: "cr_09", sourceVersion: 7, keys: ["signedProof"], reason: "missing", reviewerId: "rev_a", state: "ESCALATED", createdAt: "x", specialistId: "spec_1", escalatedAt: "y", round: 1 });
  store.seedCase(c);
  assert.equal(await code(review.submission(principal("rev_a"), "c_017", "receipt_017_01")), "404:NOT_FOUND");
  const view = await review.submission(principal("spec_1"), "c_017", "receipt_017_01");
  assert.equal(view.escalated, true);
  assert.equal(view.actions.accept, false);
  assert.equal(view.actions.resolveException, true);
  assert.equal(await code(review.accept(principal("spec_1"), "c_017", { version: 11 })), "409:CORRECTION_ESCALATED");
  assert.equal(await code(review.requestCorrection(principal("spec_1"), "c_017", { version: 11, keys: ["signedProof"], reason: "x" })), "409:CORRECTION_ESCALATED");
  assert.equal(await code(review.resolveException(principal("rev_a"), "c_017", { version: 11, correctionId: "cr_09", note: "ok" })), "404:NOT_FOUND");
  assert.equal(await code(review.resolveException(principal("spec_1"), "c_017", { version: 11, correctionId: "cr_09", note: "" })), "400:INVALID_REQUEST");
  const r = await review.resolveException(principal("spec_1"), "c_017", { version: 11, correctionId: "cr_09", note: "已通过人事档案核对签署情况" });
  assert.equal(r.status, "SUBMITTED");
  assert.equal(r.version, 12);
  const back = await review.submission(principal("rev_a"), "c_017", "receipt_017_01");
  assert.equal(back.actions.accept, true);
  assert.equal(back.corrections[0]!.closureKind, "SPECIALIST_RESOLVED");
  assert.equal((await review.accept(principal("rev_a"), "c_017", { version: 12 })).status, "ACCEPTED");
});

test("restricted originals: assigned reviewer only, only files of that formal submission, quarantined files refused", async () => {
  const { review, store } = await svc();
  const f = await review.openFile(principal("rev_a"), "c_017", "receipt_017_01", "signedProof");
  assert.equal(f.fileName, "proof-ZL-2846.pdf");
  assert.equal(await code(review.openFile(principal("rev_b"), "c_017", "receipt_017_01", "signedProof")), "404:NOT_FOUND");
  assert.equal(await code(review.openFile(principal("rev_a"), "c_017", "receipt_017_01", "unknownKey")), "404:NOT_FOUND");
  assert.equal(await code(review.openFile(principal("rev_a"), "c_017", "receipt_x", "signedProof")), "404:NOT_FOUND");
  const c = submittedCase();
  c.submissions[0]!.attachments[1]!.scanStatus = "QUARANTINED";
  store.seedCase(c);
  assert.equal(await code(review.openFile(principal("rev_a"), "c_017", "receipt_017_01", "signedProof")), "404:NOT_FOUND");
});

test("inbox filters by status, form, todo and paginates within the same reviewer", async () => {
  const { review, store } = await svc();
  store.seedCase(submittedCase({ caseId: "c_018", status: "NEEDS_INFO" }));
  store.seedCase(submittedCase({ caseId: "c_019", status: "ACCEPTED" }));
  assert.deepEqual((await review.inbox(principal("rev_a"), { todo: true })).items.map((i) => i.caseId), ["c_017"]);
  assert.deepEqual((await review.inbox(principal("rev_a"), { status: "NEEDS_INFO" })).items.map((i) => i.caseId), ["c_018"]);
  assert.deepEqual((await review.inbox(principal("rev_a"), { slug: "other" })).items, []);
  const p1 = await review.inbox(principal("rev_a"), { limit: 2 });
  assert.equal(p1.items.length, 2);
  const p2 = await review.inbox(principal("rev_a"), { limit: 2, cursor: p1.nextCursor! });
  assert.equal(p2.items.length, 1);
  assert.equal(p2.nextCursor, null);
});

// ---------------- HTTP ----------------

async function http() {
  const s = await setup();
  const review = new ReviewService(s);
  const publishing = new PublishingService({ store: s.store, clock: s.clock, environment: async () => env });
  let n = 0;
  const router = createStaffRouter({ review, publishing, store: s.store, clock: s.clock, canCreateForms: async (p) => p.principalId === "editor_1", requestId: () => "req_" + ++n });
  const call = async (method: string, path: string, who: ReturnType<typeof principal> | null, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await router(new Request("https://forms.example.org" + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers } }), { principal: who });
    if (!res) return { status: 0, body: null as any, res: null as any };
    const ct = res.headers.get("Content-Type") ?? "";
    const parsed = ct.includes("json") ? await res.json() : await res.text();
    return { status: res.status, body: parsed as any, res };
  };
  return { ...s, call };
}

const IK = (n: number) => ({ "Idempotency-Key": "idem-key-" + String(n).padStart(8, "0") });

test("HTTP: contract routes for corrections and review, idempotent replay, CSRF and language", async () => {
  const { call } = await http();
  const body = { version: 7, keys: ["signedProof"], reason: "签署末页模糊。请仅替换为清晰的签署证明。" };
  assert.equal((await call("POST", "/api/v1/cases/c_017/corrections", principal("rev_a"), body)).status, 400);
  const first = await call("POST", "/api/v1/cases/c_017/corrections", principal("rev_a"), body, { ...IK(1), "Accept-Language": "en" });
  assert.equal(first.status, 201);
  assert.equal(first.body.status, "NEEDS_INFO");
  assert.equal(first.res.headers.get("Content-Language"), "en");
  const replay = await call("POST", "/api/v1/cases/c_017/corrections", principal("rev_a"), body, IK(1));
  assert.equal(replay.status, 201);
  assert.deepEqual(replay.body, first.body);
  const conflict = await call("POST", "/api/v1/cases/c_017/corrections", principal("rev_a"), { ...body, reason: "different" }, IK(1));
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, "IDEMPOTENCY_CONFLICT");
  const csrf = await call("POST", "/api/v1/cases/c_017/review", principal("rev_a", { csrfValid: false }), { version: 8 }, IK(2));
  assert.equal(csrf.status, 403);
  assert.equal(csrf.body.code, "CSRF_INVALID");
  const get = await call("GET", "/api/v1/staff/inbox", principal("rev_a"), undefined, { "Accept-Language": "fr" });
  assert.equal(get.status, 200);
  assert.equal(get.res.headers.get("Content-Language"), "zh-CN");
  assert.equal(get.res.headers.get("Cache-Control"), "no-store");
  assert.equal((await call("GET", "/api/v1/cases/c_017", principal("rev_a"))).status, 0);
});

test("HTTP: file response carries safe headers and non-reviewers get 404", async () => {
  const { call } = await http();
  const ok = await call("GET", "/api/v1/cases/c_017/submissions/receipt_017_01/files/signedProof", principal("rev_a"));
  assert.equal(ok.status, 200);
  assert.equal(ok.res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(ok.res.headers.get("Cache-Control"), "no-store");
  assert.equal((await call("GET", "/api/v1/cases/c_017/submissions/receipt_017_01/files/signedProof", principal("rev_b"))).status, 404);
});

test("HTTP publish flow: AF-054 cycle/translation block, preview has no side effects, publish yields URL and QR, pause", async () => {
  const { call, store } = await http();
  const editor = principal("editor_1");
  const created = await call("POST", "/api/v1/admin/forms", editor, { template: "relocation", slug: "relocation-2" }, IK(10));
  assert.equal(created.status, 201);
  assert.equal((await call("POST", "/api/v1/admin/forms", principal("rev_a"), { template: "blank", slug: "x-form" }, IK(11))).status, 403);

  const draft = (await call("GET", "/api/v1/admin/forms/relocation-2", editor)).body;
  assert.equal(draft.draftRevision, 1);
  // 设置经办组
  const d = structuredClone(draft.draft);
  d.reviewGroup = { defaultReviewerId: "rev_a", specialistId: "spec_1" };
  // 循环条件
  const cyc = structuredClone(d);
  cyc.fields.push(
    { key: "a1", type: "boolean", required: false, webOnly: false, label: { "zh-CN": "a", en: "a", ja: "a", es: "a" }, visibleWhen: { key: "b1", equals: true } },
    { key: "b1", type: "boolean", required: false, webOnly: false, label: { "zh-CN": "b", en: "b", ja: "b", es: "b" }, visibleWhen: { key: "a1", equals: true } },
  );
  let r = await call("PATCH", "/api/v1/admin/forms/relocation-2", editor, { draftRevision: 1, draft: cyc }, IK(12));
  assert.equal(r.status, 200);
  r = await call("POST", "/api/v1/admin/forms/relocation-2/publish", editor, { draftRevision: 2 }, IK(13));
  assert.equal(r.status, 422);
  assert.ok(r.body.details.issues.some((i: any) => i.code === "VISIBLE_WHEN_CYCLE"));
  // 缺少关键翻译
  const miss = structuredClone(d);
  delete miss.purpose.es;
  r = await call("PATCH", "/api/v1/admin/forms/relocation-2", editor, { draftRevision: 2, draft: miss }, IK(14));
  r = await call("POST", "/api/v1/admin/forms/relocation-2/publish", editor, { draftRevision: 3 }, IK(15));
  assert.equal(r.status, 422);
  assert.ok(r.body.details.issues.some((i: any) => i.code === "TRANSLATION_MISSING_CRITICAL" && i.locale === "es"));
  // 修订冲突
  r = await call("PATCH", "/api/v1/admin/forms/relocation-2", editor, { draftRevision: 1, draft: d }, IK(16));
  assert.equal(r.status, 409);
  // 有效草案
  r = await call("PATCH", "/api/v1/admin/forms/relocation-2", editor, { draftRevision: 3, draft: d }, IK(17));
  assert.equal(r.status, 200);
  const before = await store.counters();
  const writes = store.writes;
  const pv = await call("POST", "/api/v1/admin/forms/relocation-2/preview", editor, { draftRevision: 4 });
  assert.equal(pv.status, 200);
  assert.equal(pv.body.sideEffects, false);
  assert.equal(pv.body.scenarios.length, 12);
  assert.equal(pv.body.publishCheck.ok, true);
  assert.deepEqual(await store.counters(), before);
  assert.equal(store.writes, writes);
  // 发布
  const pub = await call("POST", "/api/v1/admin/forms/relocation-2/publish", editor, { draftRevision: 4 }, IK(18));
  assert.equal(pub.status, 200);
  assert.equal(pub.body.formVersion, 1);
  assert.equal(pub.body.url, "https://forms.example.org/f/relocation-2");
  const share = await call("GET", "/api/v1/admin/forms/relocation-2/share", editor);
  assert.equal(share.body.url, pub.body.url);
  const qr = await call("GET", "/api/v1/admin/forms/relocation-2/qr.svg", editor);
  assert.equal(qr.status, 200);
  assert.ok(String(qr.body).startsWith("<svg"));
  const again = await call("POST", "/api/v1/admin/forms/relocation-2/publish", editor, { draftRevision: 4 }, IK(19));
  assert.equal(again.body.formVersion, 2);
  // 暂停
  const paused = await call("POST", "/api/v1/admin/forms/relocation-2/pause", editor, {}, IK(20));
  assert.equal(paused.body.acceptingNew, false);
  assert.equal((await call("GET", "/api/v1/admin/forms/relocation-2/share", editor)).body.acceptingNew, false);
  assert.equal((await call("POST", "/api/v1/admin/forms/relocation-2/resume", editor, {}, IK(21))).body.acceptingNew, true);
  // 非编辑者
  assert.equal((await call("GET", "/api/v1/admin/forms/relocation-2", principal("rev_a"))).status, 403);
});

test("AF-041 channels: enabling without OAuth/self-check fails; disabling takes effect immediately", async () => {
  const s = await http();
  const editor = principal("editor_1");
  let r = await s.call("POST", "/api/v1/admin/forms/relocation/channels", editor, { channel: "mcp", enabled: false }, IK(30));
  assert.equal(r.status, 200);
  assert.equal(r.body.channels.mcp, false);
  assert.equal(r.body.channels.web, true);
  env.oauthConfigured = false;
  r = await s.call("POST", "/api/v1/admin/forms/relocation/channels", editor, { channel: "mcp", enabled: true }, IK(31));
  assert.equal(r.status, 422);
  assert.equal(r.body.code, "CHANNEL_NOT_VERIFIED");
  env.oauthConfigured = true;
  r = await s.call("POST", "/api/v1/admin/forms/relocation/channels", editor, { channel: "a2a", enabled: true }, IK(32));
  assert.equal(r.status, 200);
});

test("AF-002 private form definition is hidden from anonymous and unauthorized applicants", async () => {
  const { store, clock } = await setup();
  const publishing = new PublishingService({ store, clock, environment: async () => env });
  const f = relocationForm(T, [1]);
  const priv = structuredClone(f);
  priv.slug = "private-form";
  priv.versions = priv.versions.map((v) => ({ ...v, slug: "private-form", definition: { ...v.definition, slug: "private-form", visibility: "private", allowedApplicants: ["applicant_jia"] } }));
  await store.insertForm(priv);
  assert.equal((await publishing.readDefinitionForApplicant({ tenantId: T, slug: "private-form", principalId: null })).status, 401);
  assert.equal((await publishing.readDefinitionForApplicant({ tenantId: T, slug: "private-form", principalId: "applicant_yi" })).status, 404);
  assert.equal((await publishing.readDefinitionForApplicant({ tenantId: T, slug: "private-form", principalId: "applicant_jia" })).status, 200);
  assert.equal((await publishing.readDefinitionForApplicant({ tenantId: OTHER, slug: "private-form", principalId: "applicant_jia" })).status, 404);
  assert.equal((await publishing.readDefinitionForApplicant({ tenantId: T, slug: "relocation", principalId: null })).status, 200);
});

test("AF-033 old cases stay locked to their published rule version after a new version is published", async () => {
  const { review, store } = await svc();
  const f = relocationForm(T, [3, 4]);
  const v4 = structuredClone(f.versions[1]!.definition) as any;
  v4.rules = v4.rules.map((r: any) => (r.op === "allowedEvidence" ? { ...r, accepts: ["signedPage"] } : r));
  (f.versions[1]! as any) = { ...f.versions[1]!, definition: v4 };
  store.forms.set(T + "/relocation", f);
  const view = await review.submission(principal("rev_a"), "c_017", "receipt_017_01");
  assert.equal(view.formVersion, 3);
  assert.equal(view.snapshot.formVersion, 3);
  const stored = store.forms.get(T + "/relocation")!;
  assert.deepEqual(stored.versions[0]!.definition.rules.find((r) => r.op === "allowedEvidence")?.accepts, ["signedPage", "electronicCompletion"]);
});

test("staff messages: four languages share identical keys and placeholders", async () => {
  const shape = (d: Record<string, string>) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, (v.match(/\{[A-Za-z][A-Za-z0-9]*\}/g) ?? []).sort().join(",")]));
  const base = shape(STAFF_MESSAGES["zh-CN"]);
  for (const l of ["en", "ja", "es"] as const) {
    assert.deepEqual(shape(STAFF_MESSAGES[l]), base, l);
    assert.ok(Object.values(STAFF_MESSAGES[l]).every((v) => v.trim().length > 0));
  }
});
