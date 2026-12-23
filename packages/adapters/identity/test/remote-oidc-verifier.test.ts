import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  IdentityError,
  OidcAuthService,
  InMemoryIdentityStore,
  RemoteOidcTokenVerifier,
  type OidcProviderConfig,
} from "../src/index.ts";

type Alg = "RS256" | "ES256";

interface TestKey {
  kid: string;
  alg: Alg;
  privateKey: CryptoKey;
  jwk: JsonWebKey & { kid: string; use: string; alg: string };
}

async function makeKey(kid: string, alg: Alg): Promise<TestKey> {
  const pair =
    alg === "RS256"
      ? await crypto.subtle.generateKey(
          { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
          true,
          ["sign", "verify"],
        )
      : await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pub = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const jwk =
    alg === "RS256"
      ? { kty: "RSA", n: pub.n!, e: pub.e!, kid, use: "sig", alg }
      : { kty: "EC", crv: "P-256", x: pub.x!, y: pub.y!, kid, use: "sig", alg };
  return { kid, alg, privateKey: pair.privateKey, jwk };
}

function b64u(bytes: Uint8Array | string): string {
  const b = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  return Buffer.from(b).toString("base64url");
}

async function signJwt(
  key: TestKey | null,
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
): Promise<string> {
  const h = b64u(JSON.stringify(header));
  const p = b64u(JSON.stringify(claims));
  const input = new TextEncoder().encode(h + "." + p);
  if (!key) return h + "." + p + ".";
  const sig =
    key.alg === "RS256"
      ? await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, input)
      : await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, input);
  return h + "." + p + "." + b64u(new Uint8Array(sig));
}

interface FakeProvider {
  server: Server;
  issuer: string;
  port: number;
  codes: Map<string, { nonce: string; challenge?: string; sub: string }>;
  mode: {
    discoveryIssuer?: string;
    tokenStatus?: number;
    tokenBody?: string;
    mutateToken?: (jwt: string) => Promise<string> | string;
    signKey?: TestKey;
    headerOverride?: Record<string, unknown>;
    claimsOverride?: Record<string, unknown>;
    jwks?: TestKey[];
    advertisedAlgs?: string[];
    hang?: boolean;
    omitIdToken?: boolean;
  };
  hits: { discovery: number; jwks: number; token: number; tokenForms: URLSearchParams[] };
  keys: { rsa: TestKey; ec: TestKey; other: TestKey };
}

async function startProvider(): Promise<FakeProvider> {
  const rsa = await makeKey("rsa-1", "RS256");
  const ec = await makeKey("ec-1", "ES256");
  const other = await makeKey("rsa-1", "RS256"); // different key material, same kid
  const fp: Partial<FakeProvider> = {
    codes: new Map(),
    mode: {},
    hits: { discovery: 0, jwks: 0, token: 0, tokenForms: [] },
    keys: { rsa, ec, other },
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (fp.mode!.hang) return; // never respond: exercises the timeout
    if (url.pathname === "/.well-known/openid-configuration") {
      fp.hits!.discovery++;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          issuer: fp.mode!.discoveryIssuer ?? fp.issuer,
          authorization_endpoint: fp.issuer + "/authorize",
          token_endpoint: fp.issuer + "/token",
          jwks_uri: fp.issuer + "/jwks",
          id_token_signing_alg_values_supported: fp.mode!.advertisedAlgs ?? ["RS256", "ES256"],
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
        }),
      );
      return;
    }
    if (url.pathname === "/jwks") {
      fp.hits!.jwks++;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ keys: (fp.mode!.jwks ?? [rsa, ec]).map((k) => k.jwk) }));
      return;
    }
    if (url.pathname === "/token" && req.method === "POST") {
      fp.hits!.token++;
      let body = "";
      for await (const chunk of req) body += chunk;
      const form = new URLSearchParams(body);
      fp.hits!.tokenForms.push(form);
      if (fp.mode!.tokenStatus) {
        res.statusCode = fp.mode!.tokenStatus;
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      if (fp.mode!.tokenBody !== undefined) {
        res.setHeader("content-type", "application/json");
        res.end(fp.mode!.tokenBody);
        return;
      }
      const entry = fp.codes!.get(form.get("code") ?? "");
      if (!entry || form.get("grant_type") !== "authorization_code" || !form.get("code_verifier")) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      fp.codes!.delete(form.get("code") ?? "");
      const now = Math.floor(Date.now() / 1000);
      const key = fp.mode!.signKey ?? rsa;
      const header = fp.mode!.headerOverride ?? { alg: key.alg, kid: key.kid, typ: "JWT" };
      const claims = {
        iss: fp.issuer,
        sub: entry.sub,
        aud: form.get("client_id"),
        nonce: entry.nonce,
        iat: now,
        exp: now + 300,
        ...(fp.mode!.claimsOverride ?? {}),
      };
      let jwt = await signJwt(header.alg === "none" ? null : key, header, claims);
      if (fp.mode!.mutateToken) jwt = await fp.mode!.mutateToken(jwt);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          access_token: "at",
          token_type: "Bearer",
          ...(fp.mode!.omitIdToken ? {} : { id_token: jwt }),
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  fp.server = server;
  fp.port = port;
  fp.issuer = "http://127.0.0.1:" + port;
  return fp as FakeProvider;
}

function providerConfig(fp: FakeProvider): OidcProviderConfig {
  return {
    tenantId: "t_test",
    issuer: fp.issuer,
    clientId: "client-1",
    authorizationEndpoint: fp.issuer + "/authorize",
    tokenEndpoint: fp.issuer + "/token",
    redirectUri: "http://localhost:8787/auth/callback",
    enabled: true,
  };
}

async function expectIdentityError(p: Promise<unknown>, codes: string[]): Promise<IdentityError> {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof IdentityError, "expected IdentityError, got " + String(err));
    assert.ok(codes.includes(err.code), "unexpected code " + err.code + " (" + err.message + ")");
    return err;
  }
  assert.fail("expected rejection with " + codes.join("|"));
}

describe("RemoteOidcTokenVerifier", () => {
  let fp: FakeProvider;
  let counter = 0;

  before(async () => {
    fp = await startProvider();
  });
  after(async () => {
    fp.server.closeAllConnections?.();
    await new Promise<void>((r) => fp.server.close(() => r()));
  });
  beforeEach(() => {
    fp.mode = {};
  });

  function issue(nonce = "nonce-1", sub = "user-1"): string {
    const code = "code-" + ++counter;
    fp.codes.set(code, { nonce, sub });
    return code;
  }

  function verifier(opts: ConstructorParameters<typeof RemoteOidcTokenVerifier>[0] = {}) {
    return new RemoteOidcTokenVerifier({ allowInsecureLoopback: true, ...opts });
  }

  const call = (v: RemoteOidcTokenVerifier, code: string) =>
    v.exchangeAndVerifyCode({ provider: providerConfig(fp), code, codeVerifier: "v".repeat(43), redirectUri: providerConfig(fp).redirectUri });

  it("verifies an RS256 ID token and returns iss, sub, aud, nonce, exp, iat; sends PKCE and client_id without a secret", async () => {
    const claims = await call(verifier(), issue("n-ok", "user-rs"));
    assert.equal(claims.iss, fp.issuer);
    assert.equal(claims.sub, "user-rs");
    assert.equal(claims.aud, "client-1");
    assert.equal(claims.nonce, "n-ok");
    assert.ok(claims.exp > Math.floor(Date.now() / 1000));
    assert.equal(typeof claims.iat, "number");
    const form = fp.hits.tokenForms.at(-1)!;
    assert.equal(form.get("grant_type"), "authorization_code");
    assert.equal(form.get("client_id"), "client-1");
    assert.equal(form.get("code_verifier"), "v".repeat(43));
    assert.equal(form.get("redirect_uri"), providerConfig(fp).redirectUri);
    assert.equal(form.get("client_secret"), null);
  });

  it("verifies an ES256 ID token", async () => {
    fp.mode.signKey = fp.keys.ec;
    const claims = await call(verifier(), issue("n-es", "user-es"));
    assert.equal(claims.sub, "user-es");
  });

  it("caches discovery and JWKS across verifications", async () => {
    const v = verifier();
    const d0 = fp.hits.discovery;
    const j0 = fp.hits.jwks;
    await call(v, issue());
    await call(v, issue());
    await call(v, issue());
    assert.equal(fp.hits.discovery - d0, 1);
    assert.equal(fp.hits.jwks - j0, 1);
  });

  it("rejects a token whose signature does not match the published key", async () => {
    fp.mode.signKey = fp.keys.other; // same kid rsa-1, different private key
    await expectIdentityError(call(verifier(), issue()), ["INVALID_ID_TOKEN"]);
  });

  it("rejects a token whose payload was modified after signing", async () => {
    fp.mode.mutateToken = (jwt) => {
      const [h, p, s] = jwt.split(".");
      const claims = JSON.parse(Buffer.from(p!, "base64url").toString());
      claims.sub = "r_hr1";
      return h + "." + b64u(JSON.stringify(claims)) + "." + s;
    };
    await expectIdentityError(call(verifier(), issue()), ["INVALID_ID_TOKEN"]);
  });

  it("rejects an unknown kid", async () => {
    fp.mode.headerOverride = { alg: "RS256", kid: "no-such-key", typ: "JWT" };
    await expectIdentityError(call(verifier(), issue()), ["INVALID_ID_TOKEN"]);
  });

  it("rejects alg none", async () => {
    fp.mode.headerOverride = { alg: "none", typ: "JWT" };
    await expectIdentityError(call(verifier(), issue()), ["INVALID_ID_TOKEN"]);
  });

  it("rejects HS256 (algorithm confusion)", async () => {
    fp.mode.headerOverride = { alg: "HS256", kid: "rsa-1", typ: "JWT" };
    fp.mode.mutateToken = (jwt) => jwt; // signed with RSA key but claims HS256
    await expectIdentityError(call(verifier(), issue()), ["INVALID_ID_TOKEN"]);
  });

  it("rejects an algorithm not advertised by discovery", async () => {
    fp.mode.advertisedAlgs = ["ES256"];
    await expectIdentityError(call(verifier(), issue()), ["INVALID_ID_TOKEN"]);
  });

  it("rejects a wrong issuer in the ID token", async () => {
    fp.mode.claimsOverride = { iss: "https://evil.example" };
    await expectIdentityError(call(verifier(), issue()), ["INVALID_ID_TOKEN"]);
  });

  it("rejects an expired ID token", async () => {
    const now = Math.floor(Date.now() / 1000);
    fp.mode.claimsOverride = { iat: now - 1000, exp: now - 10 };
    await expectIdentityError(call(verifier(), issue()), ["INVALID_ID_TOKEN"]);
  });

  it("rejects a discovery document whose issuer differs from the configured issuer", async () => {
    fp.mode.discoveryIssuer = fp.issuer + "/";
    await expectIdentityError(call(verifier(), issue()), ["OIDC_PROVIDER_ERROR"]);
    fp.mode.discoveryIssuer = "https://other-issuer.example";
    await expectIdentityError(call(verifier(), issue()), ["OIDC_PROVIDER_ERROR"]);
  });

  it("fails closed on a token endpoint error", async () => {
    fp.mode.tokenStatus = 400;
    await expectIdentityError(call(verifier(), issue()), ["OIDC_PROVIDER_ERROR"]);
    fp.mode.tokenStatus = 500;
    await expectIdentityError(call(verifier(), issue()), ["OIDC_PROVIDER_ERROR"]);
  });

  it("fails closed when the token response has no id_token or is not JSON", async () => {
    fp.mode.omitIdToken = true;
    await expectIdentityError(call(verifier(), issue()), ["OIDC_PROVIDER_ERROR"]);
    fp.mode = { tokenBody: "<html>not json</html>" };
    await expectIdentityError(call(verifier(), issue()), ["OIDC_PROVIDER_ERROR"]);
  });

  it("fails closed when the provider is unreachable", async () => {
    const v = verifier();
    const dead: OidcProviderConfig = { ...providerConfig(fp), issuer: "http://127.0.0.1:9", tokenEndpoint: "http://127.0.0.1:9/token" };
    await expectIdentityError(
      v.exchangeAndVerifyCode({ provider: dead, code: "c", codeVerifier: "v".repeat(43), redirectUri: dead.redirectUri }),
      ["OIDC_PROVIDER_ERROR"],
    );
  });

  it("fails closed on a timeout", async () => {
    fp.mode.hang = true;
    try {
      await expectIdentityError(call(verifier({ timeoutMs: 300 }), issue()), ["OIDC_PROVIDER_ERROR"]);
    } finally {
      fp.mode.hang = false;
      fp.server.closeAllConnections?.();
    }
  });

  it("requires HTTPS for issuer and endpoints unless loopback is allowed for local development", async () => {
    const strict = new RemoteOidcTokenVerifier();
    await expectIdentityError(call(strict, issue()), ["OIDC_PROVIDER_ERROR"]);
    const v = verifier();
    const insecure: OidcProviderConfig = {
      ...providerConfig(fp),
      issuer: "http://idp.example",
      tokenEndpoint: "http://idp.example/token",
    };
    await expectIdentityError(
      v.exchangeAndVerifyCode({ provider: insecure, code: "c", codeVerifier: "v".repeat(43), redirectUri: insecure.redirectUri }),
      ["OIDC_PROVIDER_ERROR"],
    );
  });

  it("works through OidcAuthService and keeps its nonce check", async () => {
    const store = new InMemoryIdentityStore();
    store.seedOidcProvider(providerConfig(fp));
    const svc = new OidcAuthService({ store, verifier: verifier() });
    const start = await svc.startLogin({ tenantId: "t_test" });
    const nonce = new URL(start.authorizationUrl).searchParams.get("nonce")!;
    const result = await svc.handleCallback({
      tenantId: "t_test",
      code: issue(nonce, "user-svc"),
      state: start.state,
      expectedStateCookie: start.state,
    });
    assert.equal(result.principal.tenantId, "t_test");

    const start2 = await svc.startLogin({ tenantId: "t_test" });
    await expectIdentityError(
      svc.handleCallback({
        tenantId: "t_test",
        code: issue("wrong-nonce", "user-svc"),
        state: start2.state,
        expectedStateCookie: start2.state,
      }),
      ["INVALID_ID_TOKEN"],
    );
  });
});
