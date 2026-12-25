/**
 * G08 Live Worker Dual-Mode Probe Suite.
 * - When A2AFORM_LIVE_URL is unset: verifies mode flag cleanly without faking live results.
 * - When A2AFORM_LIVE_URL is set on FROZEN_SHA: verifies existing AF endpoints (/healthz, /readyz,
 *   /api/v1/forms/relocation/manifest in 4 locales + fr fallback, /.well-known/agent-card.json) are 200
 *   AND confirms unwired catalog/contribution/distribution routes return structured JSON 501 NOT_IMPLEMENTED
 *   (never SPA HTML 200).
 * - When G08_REQUIRE_CATALOG_API=1 (after G00-B integration): enforces live HTTP 200 / 401 contract responses
 *   for /api/v1/catalog, /api/v1/catalog/manifest, and /api/v1/contributions!
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const LIVE_URL = (process.env.A2AFORM_LIVE_URL || process.env.A2AFORM_BASE_URL || "").trim().replace(/\/$/, "");
const REQUIRE_CATALOG = process.env.G08_REQUIRE_CATALOG_API === "1";

describe("Live Worker HTTP Probe (FROZEN_SHA baseline vs G00-B integrated candidate)", () => {
  it("reports probe mode honestly and checks live endpoints when A2AFORM_LIVE_URL is configured", async () => {
    if (!LIVE_URL) {
      // Honest no-op in offline unit/mock mode; live verification runs via A2AFORM_LIVE_URL=...
      assert.equal(LIVE_URL, "");
      return;
    }

    // 1. /healthz and /readyz
    const healthRes = await fetch(`${LIVE_URL}/healthz`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { status: string; coreSha: string };
    assert.equal(healthJson.status, "ok");

    const readyRes = await fetch(`${LIVE_URL}/readyz`);
    assert.equal(readyRes.status, 200);
    const readyJson = (await readyRes.json()) as { status: string };
    assert.equal(readyJson.status, "ready");

    // 2. Existing 4-locale relocation manifest + fr -> zh-CN fallback
    for (const [reqLang, expectedLang] of [
      ["zh-CN", "zh-cn"],
      ["en", "en"],
      ["ja", "ja"],
      ["es", "es"],
      ["fr", "zh-cn"],
    ] as const) {
      const mRes = await fetch(`${LIVE_URL}/api/v1/forms/relocation/manifest`, {
        headers: { "Accept-Language": reqLang },
      });
      assert.equal(mRes.status, 200);
      assert.equal((mRes.headers.get("content-language") ?? "").toLowerCase(), expectedLang);
      const mJson = (await mRes.json()) as { slug: string; formVersion: number };
      assert.equal(mJson.slug, "relocation");
      assert.equal(mJson.formVersion, 3);
    }

    // 3. Catalog / Distribution / Contribution endpoints (501 on FROZEN_SHA vs 200/401 after G00-B)
    const catalogRes = await fetch(`${LIVE_URL}/api/v1/catalog?q=DS160`);
    const catalogCt = catalogRes.headers.get("content-type") ?? "";
    assert.ok(catalogCt.includes("application/json"), `expected JSON from /api/v1/catalog, got ${catalogCt}`);

    const manifestRes = await fetch(`${LIVE_URL}/api/v1/catalog/manifest`);
    assert.ok((manifestRes.headers.get("content-type") ?? "").includes("application/json"));

    const contribRes = await fetch(`${LIVE_URL}/api/v1/contributions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "g08-probe-idem-0001" },
      body: JSON.stringify({}),
    });
    assert.ok((contribRes.headers.get("content-type") ?? "").includes("application/json"));

    if (REQUIRE_CATALOG) {
      assert.equal(catalogRes.status, 200, "G00-B gate: /api/v1/catalog must return 200");
      assert.equal(manifestRes.status, 200, "G00-B gate: /api/v1/catalog/manifest must return 200");
      assert.ok([401, 403, 422].includes(contribRes.status), `G00-B gate: anonymous POST /api/v1/contributions must fail closed, got ${contribRes.status}`);
    } else {
      // On FROZEN_SHA, G03/G05/G07 routes are unwired (501 NOT_IMPLEMENTED) and NEVER return SPA HTML 200
      assert.ok([200, 501].includes(catalogRes.status), `unexpected /api/v1/catalog status ${catalogRes.status}`);
      assert.ok([200, 501].includes(manifestRes.status), `unexpected /api/v1/catalog/manifest status ${manifestRes.status}`);
      assert.ok([401, 403, 422, 501].includes(contribRes.status), `unexpected /api/v1/contributions status ${contribRes.status}`);
    }
  });
});
