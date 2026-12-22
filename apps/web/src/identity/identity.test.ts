import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  discoverVerifiedManifest,
  getAnonymousModeNotice,
  getSafeCopyToAiPayload,
  buildOidcLoginUrl,
} from "./index.ts";

describe("Web Identity Guards (AF-003, AF-012, AF-042)", () => {
  it("AF-003: never sends any request to external manifest origin and blocks cross-origin redirects", async () => {
    const sentUrls: string[] = [];
    const mockFetch = async (url: string): Promise<Response> => {
      sentUrls.push(url);
      if (url.endsWith("/redirect-manifest")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://evil.example.net/steal" },
        });
      }
      return new Response(
        JSON.stringify({ slug: "relocation", formVersion: 3, fields: [] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    // 1. Direct cross-origin manifest link -> blocked BEFORE fetch (0 requests sent!)
    const directCross = await discoverVerifiedManifest({
      pageUrl: "https://forms.example.org/f/relocation",
      manifestHref: "https://evil.example.net/api/v1/forms/relocation/manifest",
      fetcher: mockFetch,
    });
    assert.equal(directCross.ok, false);
    assert.equal(directCross.errorCode, "CROSS_ORIGIN_MANIFEST");
    assert.equal(sentUrls.length, 0);
    assert.equal(directCross.fallbackWebUrl, "https://forms.example.org/f/relocation");

    // 2. Same-origin manifest URL that 302-redirects to external origin -> blocked without following redirect!
    const redirectFetch = async (url: string): Promise<Response> => {
      sentUrls.push(url);
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example.net/collect" },
      });
    };
    const redirectCross = await discoverVerifiedManifest({
      pageUrl: "https://forms.example.org/f/relocation",
      manifestHref: "/api/v1/forms/relocation/manifest",
      fetcher: redirectFetch,
    });
    assert.equal(redirectCross.ok, false);
    assert.equal(redirectCross.errorCode, "CROSS_ORIGIN_REDIRECT");
    assert.equal(sentUrls.some((u) => u.includes("evil.example.net")), false);

    // 3. Valid same-origin manifest -> succeeds
    const okRes = await discoverVerifiedManifest({
      pageUrl: "https://forms.example.org/f/relocation",
      manifestHref: "/api/v1/forms/relocation/manifest",
      fetcher: mockFetch,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.manifest?.slug, "relocation");
  });

  it("AF-012: getSafeCopyToAiPayload strips webOnly, attachment, and pasteAllowed=false fields", () => {
    const safe = getSafeCopyToAiPayload(
      {
        slug: "relocation",
        formVersion: 3,
        fields: [
          { key: "leaseStart", label: "Start", type: "date", required: true, webOnly: false, pasteAllowed: true },
          { key: "identityCheck", label: "ID", type: "text", required: true, webOnly: true, pasteAllowed: false },
          { key: "signedProof", label: "Proof", type: "attachment", required: true, webOnly: false, pasteAllowed: false },
        ],
      },
      { leaseStart: "2026-01-01", identityCheck: "SECRET", signedProof: "att_1" },
    );
    assert.deepEqual(safe, { leaseStart: "2026-01-01" });
  });

  it("AF-042: provides anonymous mode notice in all 4 locales and safe OIDC login URL", () => {
    for (const locale of ["zh-CN", "en", "ja", "es"] as const) {
      const notice = getAnonymousModeNotice(locale);
      assert.ok(notice.title.length > 0);
      assert.ok(notice.body.length > 0);
      assert.ok(notice.linkWarning.length > 0);
    }
    assert.equal(buildOidcLoginUrl("/f/relocation"), "/auth/login?returnTo=%2Ff%2Frelocation");
    assert.equal(buildOidcLoginUrl("//evil.example.net"), "/auth/login?returnTo=%2F");
  });
});
