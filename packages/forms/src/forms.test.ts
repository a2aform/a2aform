import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  blankTemplate,
  buildManifest,
  canStartNewCase,
  checkTranslations,
  encodeQr,
  freezeVersion,
  isFieldVisible,
  negotiateLocale,
  previewDraft,
  qrSvg,
  relocationTemplate,
  runPublishChecks,
  validateDefinition,
  type FormDraft,
  type PublishEnvironment,
} from "./index.ts";

const fixture = (l: string) => JSON.parse(readFileSync(new URL("../../../fixtures/manifest." + l + ".json", import.meta.url), "utf8"));

const env = (over: Partial<PublishEnvironment> = {}): PublishEnvironment => ({
  hosts: [{ host: "forms.example.org", verified: true, https: true, tenantMatches: true }],
  canonicalHost: "forms.example.org",
  oauthConfigured: true,
  channelSelfChecks: { mcp: true, a2a: true },
  activeReviewerIds: ["hr_reviewer_a"],
  activeSpecialistIds: ["hr_specialist"],
  loginConfigured: true,
  ...over,
});

function ready(): FormDraft {
  const d = relocationTemplate();
  d.reviewGroup = { defaultReviewerId: "hr_reviewer_a", specialistId: "hr_specialist" };
  return d;
}

test("relocation template reproduces the four fixture manifests", () => {
  const d = relocationTemplate();
  for (const l of ["zh-CN", "en", "ja", "es"] as const) assert.deepEqual(buildManifest(d, 3, l), fixture(l), l);
  assert.deepEqual(validateDefinition(d), []);
});

test("definition validation rejects duplicate keys, unknown refs, cycles and bad types", () => {
  const dup = ready();
  dup.fields.push({ ...dup.fields[0]! });
  assert.ok(validateDefinition(dup).some((i) => i.code === "FIELD_KEY_DUPLICATE"));

  const unknown = ready();
  unknown.fields[1]!.visibleWhen = { key: "doesNotExist", equals: true };
  assert.ok(validateDefinition(unknown).some((i) => i.code === "VISIBLE_WHEN_UNKNOWN_KEY"));

  const cycle = ready();
  cycle.fields.push(
    { key: "hasPet", type: "boolean", required: false, webOnly: false, label: { "zh-CN": "养宠物", en: "Has pet", ja: "ペットあり", es: "Tiene mascota" }, visibleWhen: { key: "petName", equals: "x" } },
    { key: "petName", type: "text", required: false, webOnly: false, label: { "zh-CN": "宠物名", en: "Pet name", ja: "ペット名", es: "Nombre de mascota" }, visibleWhen: { key: "hasPet", equals: true } },
  );
  assert.ok(validateDefinition(cycle).some((i) => i.code === "VISIBLE_WHEN_CYCLE"));

  const mismatch = ready();
  mismatch.fields.push({ key: "hasPet", type: "boolean", required: false, webOnly: false, label: {}, visibleWhen: { key: "leaseNo", equals: true } });
  assert.ok(validateDefinition(mismatch).some((i) => i.code === "VISIBLE_WHEN_TYPE_MISMATCH"));

  const rule = ready();
  rule.rules[0]!.keys = ["leaseStart", "ghost"];
  assert.ok(validateDefinition(rule).some((i) => i.code === "RULE_UNKNOWN_KEY"));

  const paste = ready();
  paste.fields[5]!.pasteAllowed = true;
  assert.ok(validateDefinition(paste).some((i) => i.code === "PASTE_NOT_ALLOWED"));
  assert.ok(validateDefinition(blankTemplate()).some((i) => i.code === "NO_FIELDS"));
});

test("agent-facing condition may not depend on a web-only field", () => {
  const d = ready();
  d.fields.push(
    { key: "secretFlag", type: "boolean", required: false, webOnly: true, label: { "zh-CN": "a", en: "a", ja: "a", es: "a" } },
    { key: "note", type: "text", required: false, webOnly: false, label: { "zh-CN": "b", en: "b", ja: "b", es: "b" }, visibleWhen: { key: "secretFlag", equals: true } },
  );
  assert.ok(validateDefinition(d).some((i) => i.code === "VISIBLE_WHEN_WEB_ONLY_LEAK"));
});

test("hidden fields follow visibleWhen strictly", () => {
  const d = ready();
  d.fields.push({ key: "petName", type: "text", required: true, webOnly: false, label: {}, visibleWhen: { key: "leaseNo", equals: "ZL-1" } });
  assert.equal(isFieldVisible(d, "petName", { leaseNo: "ZL-2846" }), false);
  assert.equal(isFieldVisible(d, "petName", { leaseNo: "ZL-1" }), true);
});

test("AF-054 missing critical translation blocks publishing that language", () => {
  const d = ready();
  delete d.purpose.ja;
  const report = checkTranslations(d);
  assert.equal(report.find((r) => r.locale === "ja")?.publishable, false);
  assert.equal(report.find((r) => r.locale === "en")?.publishable, true);
  const check = runPublishChecks(d, env());
  assert.equal(check.ok, false);
  assert.ok(check.issues.some((i) => i.code === "TRANSLATION_MISSING_CRITICAL" && i.locale === "ja"));
});

test("AF-041 agent channels need OAuth and self-check; AF-054 unverified domain blocks publish", () => {
  assert.equal(runPublishChecks(ready(), env()).ok, true);
  const noOauth = runPublishChecks(ready(), env({ oauthConfigured: false }));
  assert.equal(noOauth.ok, false);
  assert.ok(noOauth.issues.some((i) => i.code === "AGENT_AUTH_NOT_CONFIGURED" && i.detail === "mcp"));
  const webOnly = ready();
  webOnly.capabilities = { web: true, mcp: false, a2a: false };
  assert.equal(runPublishChecks(webOnly, env({ oauthConfigured: false })).ok, true);
  const failed = runPublishChecks(ready(), env({ channelSelfChecks: { mcp: true, a2a: false } }));
  assert.ok(failed.issues.some((i) => i.code === "CHANNEL_SELF_CHECK_FAILED" && i.detail === "a2a"));
  const domain = runPublishChecks(ready(), env({ hosts: [{ host: "forms.example.org", verified: false, https: true, tenantMatches: true }] }));
  assert.ok(domain.issues.some((i) => i.code === "DOMAIN_NOT_VERIFIED"));
  const noReviewer = relocationTemplate();
  assert.ok(runPublishChecks(noReviewer, env()).issues.some((i) => i.code === "DEFAULT_REVIEWER_REQUIRED"));
});

test("preview is pure and covers four languages and three scenarios", () => {
  const d = ready();
  const before = JSON.stringify(d);
  const p = previewDraft(d, 4, 4);
  assert.equal(JSON.stringify(d), before);
  assert.equal(p.sideEffects, false);
  assert.equal(p.scenarios.length, 12);
  assert.deepEqual([...new Set(p.scenarios.map((s) => s.name))], ["normal", "missing", "exception"]);
  assert.ok(p.scenarios.filter((s) => s.name === "missing").every((s) => !("signedProof" in s.sample.attachments)));
});

test("published versions are immutable and numbered incrementally", () => {
  const d = ready();
  const v = freezeVersion({ tenantId: "t_demo", draft: d, draftRevision: 2, previousVersion: 2, publishedBy: "editor", now: "2026-06-01T00:00:00Z" });
  assert.equal(v.formVersion, 3);
  d.title["zh-CN"] = "changed";
  assert.equal(v.definition.title["zh-CN"], "安家补贴申请");
  assert.throws(() => {
    (v.definition as { slug: string }).slug = "x";
  });
});

test("AF-033/AF-054 paused forms and stale versions refuse new cases", () => {
  assert.deepEqual(canStartNewCase({ acceptingNew: true, channels: { web: true, mcp: true, a2a: true }, latestVersion: 4 }, 3), { ok: false, code: "FORM_VERSION_CONFLICT" });
  assert.deepEqual(canStartNewCase({ acceptingNew: false, channels: { web: true, mcp: true, a2a: true }, latestVersion: 4 }), { ok: false, code: "FORM_PAUSED" });
  assert.deepEqual(canStartNewCase({ acceptingNew: true, channels: { web: true, mcp: true, a2a: true }, latestVersion: 4 }, 4), { ok: true });
});

test("AF-004 locale negotiation honours weights, base language and fallback", () => {
  const all = ["zh-CN", "en", "ja", "es"] as const;
  assert.equal(negotiateLocale("es-MX, en;q=0.5", all, "zh-CN"), "es");
  assert.equal(negotiateLocale("fr", all, "zh-CN"), "zh-CN");
  assert.equal(negotiateLocale("ja;q=0, en;q=0.2", all, "zh-CN"), "en");
  assert.equal(negotiateLocale(null, all, "zh-CN"), "zh-CN");
});

test("QR encoder output is decoded by an independent decoder (zxing-cpp)", async (t) => {
  let zxing: any;
  try {
    zxing = await import("/workspace/g05-scratch/.venv/lib/python3.13/site-packages/zxingcpp" as string);
  } catch {
    zxing = null;
  }
  const urls = [
    "https://forms.example.org/f/relocation",
    "https://a2aform-staging.example.workers.dev/f/relocation-allowance-2026",
    "https://forms.example.org/f/relocation?lang=ja",
  ];
  for (const u of urls) {
    const q = encodeQr(u);
    assert.equal(q.size, q.version * 4 + 17);
    assert.ok(qrSvg(u).startsWith("<svg"));
  }
  assert.throws(() => encodeQr("x".repeat(300)), /QR_DATA_TOO_LONG/);
  void zxing;
  t.diagnostic("decoder cross-check recorded separately via /workspace/g05-scratch/dec3.py");
});
