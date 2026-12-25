import {
  IdentityError,
  defaultClock,
  defaultIdGenerator,
  type Clock,
  type IdGenerator,
  type IdentityStore,
  type OidcProviderConfig,
  type PrincipalRecord,
} from "./types.ts";

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function generateRandomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function sha256Base64Url(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return base64UrlEncode(new Uint8Array(digest));
}

export function generateCodeVerifier(): string {
  return generateRandomToken(32);
}

export async function computeCodeChallengeS256(codeVerifier: string): Promise<string> {
  return sha256Base64Url(codeVerifier);
}

export async function verifyPkceS256(
  codeVerifier: string,
  expectedChallenge: string,
): Promise<boolean> {
  if (!codeVerifier || codeVerifier.length < 43 || codeVerifier.length > 128) {
    return false;
  }
  const actual = await computeCodeChallengeS256(codeVerifier);
  return constantTimeEqual(actual, expectedChallenge);
}

export interface VerifiedIdTokenClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  nonce: string;
  exp: number; // epoch seconds
  iat?: number;
}

export interface OidcTokenVerifier {
  exchangeAndVerifyCode(params: {
    provider: OidcProviderConfig;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<VerifiedIdTokenClaims>;
}

/**
 * Production default: denies OIDC login when no real OIDC verifier is configured.
 */
export class UnconfiguredOidcVerifier implements OidcTokenVerifier {
  async exchangeAndVerifyCode(): Promise<VerifiedIdTokenClaims> {
    throw new IdentityError({
      code: "IDENTITY_SERVICE_UNCONFIGURED",
      status: 503,
      message: "OIDC identity provider verifier is not configured.",
    });
  }
}

export function sanitizeReturnTo(returnTo: string | null | undefined): string {
  if (!returnTo) return "/";
  // Must be a relative same-origin path; reject protocol-relative //evil.example or schemes
  if (!returnTo.startsWith("/") || returnTo.startsWith("//") || returnTo.includes("\\")) {
    return "/";
  }
  return returnTo;
}

/**
 * AF-053: OIDC redirect_uri for a login that started on the request host.
 * On the host of the configured redirect URI the configured value is used unchanged. On another
 * verified ACTIVE host of the same organization (a customer domain) the callback must return to
 * that host, because the __Host- state and session cookies are bound to the host that set them.
 * The identity provider still has to allow that redirect URI; nothing is taken from client input
 * except the already verified request host.
 */
export function oidcRedirectUriForHost(
  configuredRedirectUri: string,
  requestHost: { hostname: string; hostHeader: string; protocol: string },
): string {
  let configured: URL;
  try {
    configured = new URL(configuredRedirectUri);
  } catch {
    return configuredRedirectUri;
  }
  if (configured.hostname.toLowerCase() === requestHost.hostname.toLowerCase()) return configuredRedirectUri;
  const scheme = requestHost.protocol === "http:" ? "http" : "https";
  const authority = requestHost.hostHeader.trim().toLowerCase().replace(/:443$/, "");
  return scheme + "://" + authority + "/auth/callback";
}

export interface OidcRequestHost {
  hostname: string;
  hostHeader: string;
  protocol: string;
}

export interface OidcAuthServiceOptions {
  store: IdentityStore;
  verifier?: OidcTokenVerifier;
  clock?: Clock;
  idGenerator?: IdGenerator;
  transactionTtlMs?: number;
}

export class OidcAuthService {
  private readonly store: IdentityStore;
  private readonly verifier: OidcTokenVerifier;
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;
  private readonly transactionTtlMs: number;

  constructor(options: OidcAuthServiceOptions) {
    this.store = options.store;
    this.verifier = options.verifier ?? new UnconfiguredOidcVerifier();
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.transactionTtlMs = options.transactionTtlMs ?? 10 * 60 * 1000;
  }

  async startLogin(params: {
    tenantId: string;
    returnTo?: string | null;
    requestId?: string;
    /** Verified host the login request arrived on (AF-053 customer domains). */
    requestHost?: OidcRequestHost;
  }): Promise<{ authorizationUrl: string; state: string }> {
    const provider = await this.store.getOidcProvider(params.tenantId);
    if (!provider || !provider.enabled) {
      throw new IdentityError({
        code: "OIDC_NOT_CONFIGURED",
        status: 503,
        message: "Organization login is not configured.",
        requestId: params.requestId,
      });
    }

    const state = generateRandomToken(24);
    const nonce = generateRandomToken(24);
    const codeVerifier = generateCodeVerifier();
    const codeChallenge = await computeCodeChallengeS256(codeVerifier);
    const now = this.clock();

    await this.store.putOidcTransaction({
      state,
      tenantId: params.tenantId,
      nonce,
      codeVerifier,
      returnTo: sanitizeReturnTo(params.returnTo),
      createdAt: now,
      expiresAt: now + this.transactionTtlMs,
      consumedAt: null,
    });

    const url = new URL(provider.authorizationEndpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", provider.clientId);
    url.searchParams.set(
      "redirect_uri",
      params.requestHost ? oidcRedirectUriForHost(provider.redirectUri, params.requestHost) : provider.redirectUri,
    );
    url.searchParams.set("scope", "openid");
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");

    return { authorizationUrl: url.toString(), state };
  }

  async handleCallback(params: {
    tenantId: string;
    code: string;
    state: string;
    expectedStateCookie?: string | null;
    requestId?: string;
    /** Verified host the callback arrived on (AF-053 customer domains). */
    requestHost?: OidcRequestHost;
  }): Promise<{ principal: PrincipalRecord; returnTo: string }> {
    const provider = await this.store.getOidcProvider(params.tenantId);
    if (!provider || !provider.enabled) {
      throw new IdentityError({
        code: "OIDC_NOT_CONFIGURED",
        status: 503,
        message: "Organization login is not configured.",
        requestId: params.requestId,
      });
    }

    if (
      params.expectedStateCookie !== undefined &&
      (!params.expectedStateCookie || !constantTimeEqual(params.expectedStateCookie, params.state))
    ) {
      throw new IdentityError({
        code: "INVALID_OIDC_STATE",
        status: 400,
        message: "Login state verification failed.",
        requestId: params.requestId,
      });
    }

    const tx = await this.store.getOidcTransaction(params.state);
    const now = this.clock();
    if (!tx || tx.tenantId !== params.tenantId || tx.consumedAt != null || tx.expiresAt <= now) {
      throw new IdentityError({
        code: "INVALID_OIDC_STATE",
        status: 400,
        message: "Login session expired or invalid.",
        requestId: params.requestId,
      });
    }

    // Mark transaction consumed immediately to prevent replay
    await this.store.putOidcTransaction({ ...tx, consumedAt: now });

    const claims = await this.verifier.exchangeAndVerifyCode({
      provider,
      code: params.code,
      codeVerifier: tx.codeVerifier,
      redirectUri: params.requestHost ? oidcRedirectUriForHost(provider.redirectUri, params.requestHost) : provider.redirectUri,
    });

    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const nowSec = Math.floor(now / 1000);
    if (
      claims.iss !== provider.issuer ||
      !audiences.includes(provider.clientId) ||
      !constantTimeEqual(claims.nonce, tx.nonce) ||
      claims.exp <= nowSec ||
      !claims.sub
    ) {
      throw new IdentityError({
        code: "INVALID_ID_TOKEN",
        status: 401,
        message: "Identity token verification failed.",
        requestId: params.requestId,
      });
    }

    // Strict tenant_id + issuer + sub mapping; NEVER auto-merge by email, name, or cross-tenant sub
    let link = await this.store.getIdentityLink(params.tenantId, claims.iss, claims.sub);
    let principal: PrincipalRecord | null = null;
    if (link) {
      principal = await this.store.getPrincipal(params.tenantId, link.principalId);
    }

    if (!principal) {
      const principalId = this.idGenerator("pr");
      principal = {
        tenantId: params.tenantId,
        principalId,
        kind: "USER",
        disabledAt: null,
      };
      await this.store.putPrincipal(principal);
      link = {
        tenantId: params.tenantId,
        issuer: claims.iss,
        subject: claims.sub,
        principalId,
      };
      await this.store.putIdentityLink(link);
    }

    if (principal.disabledAt != null) {
      throw new IdentityError({
        code: "PRINCIPAL_DISABLED",
        status: 403,
        message: "Account is disabled.",
        requestId: params.requestId,
      });
    }

    return { principal, returnTo: tx.returnTo };
  }
}
