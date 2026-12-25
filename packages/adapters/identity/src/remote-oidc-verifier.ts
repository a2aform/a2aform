import {
  IdentityError,
  type OidcProviderConfig,
} from "./types.ts";
import type { OidcTokenVerifier, VerifiedIdTokenClaims } from "./pkce-oidc.ts";

/**
 * Real OIDC authorization-code + ID token verifier for Cloudflare Workers (and Node >= 22).
 *
 * - Exchanges the code at the configured token_endpoint (public client, PKCE, no client secret).
 * - Loads the issuer metadata from {issuer}/.well-known/openid-configuration and the JWKS from jwks_uri,
 *   both cached in memory per issuer.
 * - Verifies the ID token signature (RS256 / ES256 only), then returns iss, sub, aud, nonce, exp, iat.
 *   The iss / aud / nonce / exp checks of OidcAuthService are kept unchanged.
 * - Fails closed on network errors, timeouts, unknown kid, bad signature, disallowed alg, or an issuer
 *   mismatch between discovery metadata and the configured provider.
 */

export interface RemoteOidcTokenVerifierOptions {
  /** Injectable fetch (tests). Defaults to globalThis.fetch. */
  fetchImpl?: typeof fetch;
  /** Per-request timeout for discovery, JWKS and token requests. Default 5000 ms. */
  timeoutMs?: number;
  /** Cache lifetime for discovery metadata and JWKS. Default 10 minutes. */
  cacheTtlMs?: number;
  /** Minimum interval between JWKS refreshes triggered by an unknown kid (key rotation). Default 60 s. */
  minRefreshIntervalMs?: number;
  /** Allow http:// only for loopback hosts (local development). Default false: HTTPS required. */
  allowInsecureLoopback?: boolean;
  /** Clock in epoch milliseconds. */
  now?: () => number;
  /** Allowed clock skew for iat in the future, seconds. Default 60. */
  clockSkewSec?: number;
}

const SUPPORTED_ALGS = new Set(["RS256", "ES256"]);
const MAX_BODY_BYTES = 256 * 1024;
const MAX_TOKEN_LENGTH = 16 * 1024;

interface DiscoveryMetadata {
  issuer: string;
  jwksUri: string;
  tokenEndpoint: string | null;
  algsSupported: string[] | null;
  fetchedAt: number;
}

interface JwksCacheEntry {
  keys: JsonWebKeyRecord[];
  fetchedAt: number;
  lastRefreshAt: number;
}

type JsonWebKeyRecord = JsonWebKey & { kid?: string; use?: string; alg?: string };

function fail(code: string, status: number, message: string): IdentityError {
  return new IdentityError({ code, status, message });
}

function invalidToken(message: string): IdentityError {
  return fail("INVALID_ID_TOKEN", 401, message);
}

function providerError(message: string): IdentityError {
  return fail("OIDC_PROVIDER_ERROR", 502, message);
}

export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".localhost");
}

function base64UrlDecode(input: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(input)) throw invalidToken("Malformed ID token encoding.");
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  let bin: string;
  try {
    bin = atob(padded);
  } catch {
    throw invalidToken("Malformed ID token encoding.");
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeJsonSegment(segment: string): Record<string, unknown> {
  const bytes = base64UrlDecode(segment);
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw invalidToken("Malformed ID token JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalidToken("Malformed ID token JSON.");
  }
  return value as Record<string, unknown>;
}

export function discoveryUrlForIssuer(issuer: string): string {
  // OIDC Discovery 1.0: the well-known path is appended to the issuer (trailing slash removed).
  return issuer.replace(/\/+$/, "") + "/.well-known/openid-configuration";
}

export class RemoteOidcTokenVerifier implements OidcTokenVerifier {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly minRefreshIntervalMs: number;
  private readonly allowInsecureLoopback: boolean;
  private readonly now: () => number;
  private readonly clockSkewSec: number;
  private readonly discoveryCache = new Map<string, DiscoveryMetadata>();
  private readonly jwksCache = new Map<string, JwksCacheEntry>();

  constructor(options: RemoteOidcTokenVerifierOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.cacheTtlMs = options.cacheTtlMs ?? 10 * 60 * 1000;
    this.minRefreshIntervalMs = options.minRefreshIntervalMs ?? 60 * 1000;
    this.allowInsecureLoopback = options.allowInsecureLoopback ?? false;
    this.now = options.now ?? (() => Date.now());
    this.clockSkewSec = options.clockSkewSec ?? 60;
  }

  /** Throws unless the URL is https, or http on a loopback host when local insecure mode is allowed. */
  private assertTransportAllowed(raw: string, what: string): URL {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw providerError("OIDC " + what + " is not a valid URL.");
    }
    if (url.username || url.password) throw providerError("OIDC " + what + " must not contain credentials.");
    if (url.protocol === "https:") return url;
    if (url.protocol === "http:" && this.allowInsecureLoopback && isLoopbackHostname(url.hostname)) return url;
    throw providerError("OIDC " + what + " must use HTTPS.");
  }

  private async request(url: URL, init: RequestInit, what: string): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let res: Response;
      try {
        res = await this.fetchImpl(url.toString(), { ...init, redirect: "manual", signal: controller.signal });
      } catch {
        throw providerError("OIDC " + what + " request failed or timed out.");
      }
      if (res.status >= 300 && res.status < 400) {
        throw providerError("OIDC " + what + " responded with a redirect, which is not followed.");
      }
      if (!res.ok) {
        throw providerError("OIDC " + what + " responded with HTTP " + res.status + ".");
      }
      const text = await res.text();
      if (text.length > MAX_BODY_BYTES) throw providerError("OIDC " + what + " response is too large.");
      try {
        return JSON.parse(text);
      } catch {
        throw providerError("OIDC " + what + " response is not valid JSON.");
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async getDiscovery(provider: OidcProviderConfig): Promise<DiscoveryMetadata> {
    this.assertTransportAllowed(provider.issuer, "issuer");
    const cached = this.discoveryCache.get(provider.issuer);
    if (cached && this.now() - cached.fetchedAt < this.cacheTtlMs) return cached;

    const url = this.assertTransportAllowed(discoveryUrlForIssuer(provider.issuer), "discovery URL");
    const body = await this.request(url, { method: "GET", headers: { accept: "application/json" } }, "discovery");
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw providerError("OIDC discovery document is malformed.");
    }
    const doc = body as Record<string, unknown>;
    if (typeof doc.issuer !== "string" || doc.issuer !== provider.issuer) {
      throw providerError("OIDC discovery issuer does not match the configured provider issuer.");
    }
    if (typeof doc.jwks_uri !== "string") throw providerError("OIDC discovery document has no jwks_uri.");
    this.assertTransportAllowed(doc.jwks_uri, "jwks_uri");
    const meta: DiscoveryMetadata = {
      issuer: doc.issuer,
      jwksUri: doc.jwks_uri,
      tokenEndpoint: typeof doc.token_endpoint === "string" ? doc.token_endpoint : null,
      algsSupported: Array.isArray(doc.id_token_signing_alg_values_supported)
        ? doc.id_token_signing_alg_values_supported.filter((a): a is string => typeof a === "string")
        : null,
      fetchedAt: this.now(),
    };
    this.discoveryCache.set(provider.issuer, meta);
    return meta;
  }

  private async fetchJwks(issuer: string, jwksUri: string, previous?: JwksCacheEntry): Promise<JwksCacheEntry> {
    const url = this.assertTransportAllowed(jwksUri, "jwks_uri");
    const body = await this.request(url, { method: "GET", headers: { accept: "application/json" } }, "JWKS");
    const keys = body && typeof body === "object" && Array.isArray((body as { keys?: unknown }).keys)
      ? ((body as { keys: unknown[] }).keys.filter((k) => k && typeof k === "object") as JsonWebKeyRecord[])
      : null;
    if (!keys) throw providerError("OIDC JWKS is malformed.");
    const t = this.now();
    const entry: JwksCacheEntry = { keys, fetchedAt: t, lastRefreshAt: previous ? t : 0 };
    this.jwksCache.set(issuer, entry);
    return entry;
  }

  private async getJwks(meta: DiscoveryMetadata, forceRefresh: boolean): Promise<JwksCacheEntry> {
    const cached = this.jwksCache.get(meta.issuer);
    const fresh = cached && this.now() - cached.fetchedAt < this.cacheTtlMs;
    if (cached && fresh && !forceRefresh) return cached;
    if (cached && forceRefresh && this.now() - cached.lastRefreshAt < this.minRefreshIntervalMs && fresh) {
      return cached;
    }
    return this.fetchJwks(meta.issuer, meta.jwksUri, forceRefresh ? cached : undefined);
  }

  private async exchangeCode(params: {
    provider: OidcProviderConfig;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<string> {
    const { provider } = params;
    const tokenUrl = this.assertTransportAllowed(provider.tokenEndpoint, "token endpoint");
    if (!params.code) throw fail("INVALID_OIDC_CODE", 401, "Authorization code is missing.");
    if (!params.codeVerifier) throw fail("INVALID_PKCE", 400, "Missing PKCE code_verifier.");
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: params.redirectUri,
      client_id: provider.clientId,
      code_verifier: params.codeVerifier,
    });
    const body = await this.request(
      tokenUrl,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: form.toString(),
      },
      "token endpoint",
    );
    const idToken = body && typeof body === "object" ? (body as Record<string, unknown>).id_token : undefined;
    if (typeof idToken !== "string" || !idToken || idToken.length > MAX_TOKEN_LENGTH) {
      throw providerError("OIDC token response does not contain an ID token.");
    }
    return idToken;
  }

  private selectKey(keys: JsonWebKeyRecord[], kid: string | undefined, alg: string): JsonWebKeyRecord | null {
    const usable = keys.filter(
      (k) =>
        (k.use === undefined || k.use === "sig") &&
        (k.alg === undefined || k.alg === alg) &&
        (alg === "RS256" ? k.kty === "RSA" : k.kty === "EC" && k.crv === "P-256"),
    );
    if (kid !== undefined) return usable.find((k) => k.kid === kid) ?? null;
    // Without a kid, accept only when exactly one usable key exists.
    return usable.length === 1 ? usable[0]! : null;
  }

  private async verifySignature(alg: string, key: JsonWebKeyRecord, signingInput: string, signature: Uint8Array): Promise<boolean> {
    try {
      const data = new TextEncoder().encode(signingInput);
      if (alg === "RS256") {
        const pub = await crypto.subtle.importKey(
          "jwk",
          { kty: "RSA", n: key.n, e: key.e },
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"],
        );
        return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pub, signature as BufferSource, data as BufferSource);
      }
      if (signature.length !== 64) return false;
      const pub = await crypto.subtle.importKey(
        "jwk",
        { kty: "EC", crv: "P-256", x: key.x, y: key.y },
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"],
      );
      return await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        pub,
        signature as BufferSource,
        data as BufferSource,
      );
    } catch {
      return false;
    }
  }

  async exchangeAndVerifyCode(params: {
    provider: OidcProviderConfig;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<VerifiedIdTokenClaims> {
    const { provider } = params;
    // Transport policy applies to every configured endpoint before any network call.
    this.assertTransportAllowed(provider.issuer, "issuer");
    this.assertTransportAllowed(provider.tokenEndpoint, "token endpoint");
    this.assertTransportAllowed(provider.authorizationEndpoint, "authorization endpoint");

    const meta = await this.getDiscovery(provider);
    const idToken = await this.exchangeCode(params);

    const parts = idToken.split(".");
    if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
      throw invalidToken("ID token is not a signed JWS.");
    }
    const [h, p, s] = parts as [string, string, string];
    const header = decodeJsonSegment(h);
    const alg = header.alg;
    if (typeof alg !== "string" || !SUPPORTED_ALGS.has(alg)) {
      throw invalidToken("ID token uses an unsupported signing algorithm.");
    }
    if (meta.algsSupported && !meta.algsSupported.includes(alg)) {
      throw invalidToken("ID token algorithm is not advertised by the issuer.");
    }
    if (header.crit !== undefined) throw invalidToken("ID token uses unsupported critical headers.");
    const kid = header.kid;
    if (kid !== undefined && typeof kid !== "string") throw invalidToken("ID token kid is malformed.");

    let jwks = await this.getJwks(meta, false);
    let key = this.selectKey(jwks.keys, kid as string | undefined, alg);
    if (!key) {
      jwks = await this.getJwks(meta, true);
      key = this.selectKey(jwks.keys, kid as string | undefined, alg);
    }
    if (!key) throw invalidToken("ID token signing key is unknown.");

    const signature = base64UrlDecode(s);
    const ok = await this.verifySignature(alg, key, h + "." + p, signature);
    if (!ok) throw invalidToken("ID token signature verification failed.");

    const claims = decodeJsonSegment(p);
    if (typeof claims.iss !== "string" || claims.iss !== provider.issuer || claims.iss !== meta.issuer) {
      throw invalidToken("ID token issuer does not match the configured provider.");
    }
    if (typeof claims.sub !== "string" || !claims.sub) throw invalidToken("ID token has no subject.");
    const aud = claims.aud;
    if (!(typeof aud === "string" || (Array.isArray(aud) && aud.every((a) => typeof a === "string")))) {
      throw invalidToken("ID token audience is malformed.");
    }
    if (Array.isArray(aud) && aud.length > 1 && claims.azp !== provider.clientId) {
      throw invalidToken("ID token authorized party does not match the client.");
    }
    if (claims.azp !== undefined && claims.azp !== provider.clientId) {
      throw invalidToken("ID token authorized party does not match the client.");
    }
    if (typeof claims.nonce !== "string" || !claims.nonce) throw invalidToken("ID token has no nonce.");
    if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) throw invalidToken("ID token has no expiry.");
    const nowSec = Math.floor(this.now() / 1000);
    if (claims.exp <= nowSec) throw invalidToken("ID token has expired.");
    if (typeof claims.iat !== "number" || !Number.isFinite(claims.iat)) throw invalidToken("ID token has no issued-at time.");
    if (claims.iat > nowSec + this.clockSkewSec) throw invalidToken("ID token issued-at time is in the future.");
    if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > nowSec + this.clockSkewSec)) {
      throw invalidToken("ID token is not yet valid.");
    }

    return {
      iss: claims.iss,
      sub: claims.sub,
      aud: aud as string | string[],
      nonce: claims.nonce,
      exp: claims.exp,
      iat: claims.iat,
    };
  }
}
