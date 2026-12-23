import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CloudflareSaasCustomHostnameClient,
  DohTxtResolver,
  HttpsCertificateProbe,
  IdentityError,
  RealDomainVerifier,
  decodeTxtData,
  domainVerificationFromEnv,
  oidcRedirectUriForHost,
  type FetchLike,
} from "../src/index.ts";

type Call = { url: string; init?: RequestInit };

function mockFetch(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (input, init) => {
    calls.push({ url: input, init });
    return handler(new URL(input), init);
  };
  return { fetch, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/dns-json" } });

describe("AF-053 DNS-over-HTTPS TXT resolver", () => {
  it("decodes quoted and multi-string TXT data", () => {
    assert.equal(decodeTxtData('"a2aform-verify=abc"'), "a2aform-verify=abc");
    assert.equal(decodeTxtData('"a2aform-" "verify=abc"'), "a2aform-verify=abc");
    assert.equal(decodeTxtData("plain"), "plain");
    assert.equal(decodeTxtData('"say \\"hi\\""'), 'say "hi"');
  });

  it("returns TXT records for the queried name and ignores CNAME entries", async () => {
    const m = mockFetch(() =>
      json({
        Status: 0,
        Answer: [
          { name: "_a2aform-verify.forms.customer.example.", type: 5, data: "alias.example." },
          { name: "alias.example.", type: 16, data: '"a2aform-verify=other"' },
          { name: "_a2aform-verify.forms.customer.example.", type: 16, data: '"a2aform-verify=tok_1"' },
          { name: "_a2aform-verify.forms.customer.example.", type: 16, data: '"v=spf1" " -all"' },
        ],
      }),
    );
    const r = new DohTxtResolver({ endpoint: "https://cloudflare-dns.com/dns-query", fetchImpl: m.fetch });
    const records = await r.lookupTxtRecords("_a2aform-verify.Forms.Customer.Example");
    assert.deepEqual(records, ["a2aform-verify=tok_1", "v=spf1 -all"]);
    const u = new URL(m.calls[0]!.url);
    assert.equal(u.searchParams.get("name"), "_a2aform-verify.forms.customer.example");
    assert.equal(u.searchParams.get("type"), "TXT");
    assert.equal((m.calls[0]!.init?.headers as Record<string, string>).accept, "application/dns-json");
  });

  it("treats NXDOMAIN and empty answers as no records", async () => {
    for (const body of [{ Status: 3 }, { Status: 0 }, { Status: 0, Answer: [] }]) {
      const m = mockFetch(() => json(body));
      const r = new DohTxtResolver({ endpoint: "https://dns.google/resolve", fetchImpl: m.fetch });
      assert.deepEqual(await r.lookupTxtRecords("_a2aform-verify.forms.customer.example"), []);
    }
  });

  it("fails closed on HTTP errors, SERVFAIL, truncated, malformed and network failures", async () => {
    const cases: (() => Response | Promise<Response>)[] = [
      () => json({ Status: 0 }, 500),
      () => json({ Status: 0 }, 429),
      () => json({ Status: 2 }),
      () => json({ Status: 0, TC: true, Answer: [] }),
      () => new Response("<html>", { status: 200 }),
      () => json({ Status: 0, Answer: "x" }),
      () => Promise.reject(new Error("network down")),
    ];
    for (const c of cases) {
      const m = mockFetch(c);
      const r = new DohTxtResolver({ endpoint: "https://dns.google/resolve", fetchImpl: m.fetch });
      await assert.rejects(r.lookupTxtRecords("_a2aform-verify.forms.customer.example"), (e: unknown) => e instanceof IdentityError && e.status === 503);
    }
  });

  it("refuses a non-HTTPS resolver endpoint", () => {
    assert.throws(() => new DohTxtResolver({ endpoint: "http://dns.example/resolve" }), (e: unknown) => e instanceof IdentityError);
  });
});

describe("AF-053 HTTPS certificate readiness probe", () => {
  it("is ready when the HTTPS request gets any HTTP response, without following redirects", async () => {
    for (const status of [200, 301, 308, 404]) {
      const m = mockFetch(() => new Response(null, { status }));
      assert.equal(await new HttpsCertificateProbe({ fetchImpl: m.fetch }).checkHttpsReady("forms.customer.example"), true);
      assert.equal(m.calls[0]!.url, "https://forms.customer.example/");
      assert.equal(m.calls[0]!.init?.redirect, "manual");
    }
  });

  it("is not ready when the TLS handshake or connection fails, and never probes IP literals", async () => {
    const m = mockFetch(() => Promise.reject(new TypeError("certificate verify failed")));
    assert.equal(await new HttpsCertificateProbe({ fetchImpl: m.fetch }).checkHttpsReady("forms.customer.example"), false);
    const ip = mockFetch(() => new Response(null, { status: 200 }));
    assert.equal(await new HttpsCertificateProbe({ fetchImpl: ip.fetch }).checkHttpsReady("10.77.0.1"), false);
    assert.equal(ip.calls.length, 0);
  });

  it("RealDomainVerifier fails closed when the certificate check throws", async () => {
    const dns = new DohTxtResolver({ endpoint: "https://dns.google/resolve", fetchImpl: mockFetch(() => json({ Status: 3 })).fetch });
    const v = new RealDomainVerifier({ dns, https: { async checkHttpsReady() { throw new Error("boom"); } } });
    assert.equal(await v.checkHttpsReady("forms.customer.example"), false);
  });
});

describe("AF-053 Cloudflare for SaaS custom hostname client (mocked fetch)", () => {
  const zone = "0123456789abcdef0123456789abcdef";
  const token = "test-token-not-a-secret";

  it("finds, creates, checks and deletes custom hostnames with bearer auth", async () => {
    let exists = false;
    const m = mockFetch((url, init) => {
      const method = init?.method ?? "GET";
      assert.equal((init?.headers as Record<string, string>).authorization, "Bearer " + token);
      if (url.pathname.endsWith("/custom_hostnames") && method === "GET") {
        return json({ success: true, result: exists ? [{ id: "a".repeat(32), hostname: "forms.customer.example", status: "active", ssl: { status: "pending_validation" } }] : [] });
      }
      if (url.pathname.endsWith("/custom_hostnames") && method === "POST") {
        exists = true;
        const body = JSON.parse(String(init?.body));
        assert.equal(body.hostname, "forms.customer.example");
        assert.equal(body.ssl.type, "dv");
        return json({ success: true, result: { id: "a".repeat(32), hostname: "forms.customer.example", status: "pending", ssl: { status: "initializing" } } }, 201);
      }
      if (method === "DELETE") {
        exists = false;
        return json({ success: true, result: { id: "a".repeat(32) } });
      }
      return json({ success: false }, 404);
    });
    const c = new CloudflareSaasCustomHostnameClient({ zoneId: zone, apiToken: token, fetchImpl: m.fetch });
    assert.equal(await c.find("forms.customer.example"), null);
    const created = await c.ensure("Forms.Customer.Example");
    assert.equal(created.status, "pending");
    const again = await c.ensure("forms.customer.example");
    assert.equal(again.id, "a".repeat(32));
    assert.equal(m.calls.filter((x) => x.init?.method === "POST").length, 1, "ensure is idempotent");
    assert.equal(await c.isCertificateActive("forms.customer.example"), false, "hostname active but certificate pending");
    assert.equal(await c.remove("forms.customer.example"), true);
    assert.equal(await c.remove("forms.customer.example"), false);
  });

  it("certificate is active only when hostname and ssl are both active", async () => {
    const m = mockFetch(() => json({ success: true, result: [{ id: "b".repeat(32), hostname: "forms.customer.example", status: "active", ssl: { status: "active" } }] }));
    const c = new CloudflareSaasCustomHostnameClient({ zoneId: zone, apiToken: token, fetchImpl: m.fetch });
    assert.equal(await c.isCertificateActive("forms.customer.example"), true);
  });

  it("fails closed on API errors and network failures", async () => {
    for (const h of [() => json({ success: false, errors: [] }, 403), () => json({ success: false }, 200), () => Promise.reject(new Error("down"))]) {
      const c = new CloudflareSaasCustomHostnameClient({ zoneId: zone, apiToken: token, fetchImpl: mockFetch(h).fetch });
      await assert.rejects(c.isCertificateActive("forms.customer.example"), (e: unknown) => e instanceof IdentityError && e.status === 503);
    }
    assert.throws(() => new CloudflareSaasCustomHostnameClient({ zoneId: "bad", apiToken: token }), (e: unknown) => e instanceof IdentityError);
  });
});

describe("AF-053 domain verification configuration", () => {
  it("stays unconfigured without a resolver, and never uses SaaS without credentials", () => {
    assert.equal(domainVerificationFromEnv({}).mode, "unconfigured");
    assert.equal(domainVerificationFromEnv({ CUSTOM_DOMAIN_DNS_RESOLVER: "off" }).verifier, undefined);
    const s = domainVerificationFromEnv({ CUSTOM_DOMAIN_DNS_RESOLVER: "cloudflare", CUSTOM_DOMAIN_HTTPS_CHECK: "cloudflare-saas" });
    assert.equal(s.mode, "unconfigured");
    assert.equal(s.verifier, undefined);
    assert.equal(domainVerificationFromEnv({ CUSTOM_DOMAIN_DNS_RESOLVER: "http://insecure.example/dns" }).mode, "unconfigured");
    assert.equal(domainVerificationFromEnv({ CUSTOM_DOMAIN_DNS_RESOLVER: "cloudflare", CUSTOM_DOMAIN_HTTPS_CHECK: "skip" }).mode, "unconfigured");
  });

  it("selects DoH plus probe or Cloudflare for SaaS certificate status", () => {
    assert.equal(domainVerificationFromEnv({ CUSTOM_DOMAIN_DNS_RESOLVER: "google" }).mode, "doh-probe");
    assert.equal(domainVerificationFromEnv({ CUSTOM_DOMAIN_DNS_RESOLVER: "https://resolver.example/dns-query" }).mode, "doh-probe");
    const s = domainVerificationFromEnv({
      CUSTOM_DOMAIN_DNS_RESOLVER: "cloudflare",
      CUSTOM_DOMAIN_HTTPS_CHECK: "cloudflare-saas",
      CF_SAAS_ZONE_ID: "0123456789abcdef0123456789abcdef",
      CF_SAAS_API_TOKEN: "x",
    });
    assert.equal(s.mode, "doh-cloudflare-saas");
    assert.ok(s.verifier && s.saas);
  });
});

describe("AF-053 OIDC redirect URI on customer domains", () => {
  it("keeps the configured redirect URI on its own host and uses the verified custom host otherwise", () => {
    const configured = "https://forms.a2aform.example/auth/callback";
    assert.equal(oidcRedirectUriForHost(configured, { hostname: "forms.a2aform.example", hostHeader: "forms.a2aform.example", protocol: "https:" }), configured);
    assert.equal(
      oidcRedirectUriForHost(configured, { hostname: "apply.customer.example", hostHeader: "Apply.Customer.Example:443", protocol: "https:" }),
      "https://apply.customer.example/auth/callback",
    );
    assert.equal(
      oidcRedirectUriForHost("http://localhost:8787/auth/callback", { hostname: "forms.customer.localhost", hostHeader: "forms.customer.localhost:8797", protocol: "http:" }),
      "http://forms.customer.localhost:8797/auth/callback",
    );
  });
});
