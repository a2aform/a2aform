import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AdapterIdempotencyStore,
  buildProtectedResourceMetadata,
  negotiateLocale,
  MockA2AFormService,
} from "./index.ts";

describe("G06 Agent Shared Utilities (Idempotency, Locale, OAuth PRM)", () => {
  it("reuses idempotency key for identical payload within 24h and mints new key on payload change or expiry", () => {
    let nowMs = Date.parse("2026-06-28T09:00:00Z");
    const store = new AdapterIdempotencyStore(() => nowMs);

    const k1 = store.resolveKey("patch:c_017:1", { fields: { renterName: "林夏" } });
    assert.equal(k1.reused, false);
    assert.ok(k1.key.length >= 16 && k1.key.length <= 128);

    const k2 = store.resolveKey("patch:c_017:1", { fields: { renterName: "林夏" } });
    assert.equal(k2.reused, true);
    assert.equal(k2.key, k1.key);

    const k3 = store.resolveKey("patch:c_017:1", { fields: { renterName: "林夏-改" } });
    assert.equal(k3.reused, false);
    assert.notEqual(k3.key, k1.key);

    // Advance clock past 24h -> new key
    nowMs += 24 * 60 * 60 * 1000 + 1;
    const k4 = store.resolveKey("patch:c_017:1", { fields: { renterName: "林夏-改" } });
    assert.equal(k4.reused, false);
    assert.notEqual(k4.key, k3.key);
  });

  it("negotiates BCP 47 locales across zh-CN, en, ja, es with default fallback", () => {
    assert.equal(negotiateLocale("ja-JP, en;q=0.8"), "ja");
    assert.equal(negotiateLocale("es-ES, es;q=0.9"), "es");
    assert.equal(negotiateLocale("en-US, en;q=0.9"), "en");
    assert.equal(negotiateLocale("zh-Hans-CN"), "zh-CN");
    assert.equal(negotiateLocale("fr-FR", "en"), "en");
  });

  it("builds RFC 9728 Protected Resource Metadata with all 6 delegated scopes", () => {
    const svc = new MockA2AFormService();
    const tenant = svc.resolveOrigin("https://forms.example.org")!;
    const prm = buildProtectedResourceMetadata(tenant);
    assert.equal(prm.resource, "https://forms.example.org");
    assert.deepEqual(prm.authorization_servers, ["https://forms.example.org"]);
    assert.deepEqual(prm.scopes_supported, [
      "form.read",
      "case.read",
      "case.write",
      "attachment.write",
      "case.check",
      "confirmation.request",
    ]);
  });
});
