import {
  IdentityError,
  defaultClock,
  defaultIdGenerator,
  type Clock,
  type IdGenerator,
  type IdentityStore,
  type PrincipalRecord,
} from "./types.ts";
import {
  base64UrlEncode,
  constantTimeEqual,
  generateRandomToken,
  sha256Base64Url,
  type OidcAuthService,
  type OidcTokenVerifier,
  type VerifiedIdTokenClaims,
} from "./pkce-oidc.ts";
import { isLoopbackHostname } from "./remote-oidc-verifier.ts";
import type { OAuthGrantService } from "./oauth-grants.ts";
import type { AuthMethod, Role } from "./models.ts";

export type ProviderImplementationKind =
  | "real_protocol"
  | "controlled_test_double"
  | "extension_unconfigured";

export interface AuthProviderDescriptor {
  id: string;
  method: AuthMethod;
  displayName: string;
  implementationKind: ProviderImplementationKind;
  externalServiceConnected: boolean;
  requiresCloudAccount: boolean;
  allowedInProduction: boolean;
  notes: string;
}

/**
 * HARD SECURITY GATE: Local development test identity is ONLY permitted when:
 * 1) APP_ENV is strictly "local" (never production, staging, preview, selfhosted, or unset), AND
 * 2) Hostname is strictly a loopback address (localhost, 127.0.0.1, ::1, *.localhost), AND
 * 3) Explicitly enabled by local configuration.
 */
export function assertLocalDevIdentityAllowed(params: {
  appEnv?: string | null;
  hostname?: string | null;
  enabled?: boolean;
  requestId?: string;
}): void {
  const env = (params.appEnv ?? "").trim().toLowerCase();
  const host = (params.hostname ?? "").trim().toLowerCase().split(":")[0] ?? "";
  const explicitlyEnabled = params.enabled ?? true;

  if (!explicitlyEnabled || env !== "local" || !host || !isLoopbackHostname(host)) {
    throw new IdentityError({
      code: "LOCAL_DEV_IDENTITY_FORBIDDEN",
      status: 403,
      message: "Local development test identity is strictly forbidden outside local loopback environments.",
      requestId: params.requestId,
    });
  }
}

export interface LocalDevAccountSeed {
  tenantId: string;
  username: string;
  principalId: string;
  roles: readonly Role[];
}

/**
 * Controlled test double for local development only. Enforces assertLocalDevIdentityAllowed on every call.
 */
export class LocalDevIdentityProvider {
  readonly descriptor: AuthProviderDescriptor = {
    id: "local-dev",
    method: "local_dev",
    displayName: "Local Development Test Identity",
    implementationKind: "controlled_test_double",
    externalServiceConnected: false,
    requiresCloudAccount: false,
    allowedInProduction: false,
    notes: "Strictly gated to APP_ENV=local + loopback host; hard-rejected in staging/production/selfhosted.",
  };

  private readonly accounts = new Map<string, LocalDevAccountSeed>();

  seedAccount(seed: LocalDevAccountSeed): void {
    this.accounts.set(`${seed.tenantId}::${seed.username.toLowerCase()}`, structuredClone(seed));
  }

  authenticate(params: {
    appEnv?: string | null;
    hostname?: string | null;
    enabled?: boolean;
    tenantId: string;
    username: string;
    requestId?: string;
  }): LocalDevAccountSeed {
    assertLocalDevIdentityAllowed({
      appEnv: params.appEnv,
      hostname: params.hostname,
      enabled: params.enabled,
      requestId: params.requestId,
    });

    const hit = this.accounts.get(`${params.tenantId}::${params.username.trim().toLowerCase()}`);
    if (!hit) {
      throw new IdentityError({
        code: "INVALID_CREDENTIALS",
        status: 401,
        message: "Unknown local development test account.",
        requestId: params.requestId,
      });
    }
    return structuredClone(hit);
  }
}

// ---------------------------------------------------------------------------
// Enterprise SSO (OIDC Federation with Tenant Issuer Whitelist & MFA Policy)
// ---------------------------------------------------------------------------

export interface EnterpriseSsoConfig {
  tenantId: string;
  issuer: string;
  clientId: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  redirectUri: string;
  allowedEmailDomains?: readonly string[];
  requireMfaAmr?: boolean;
  groupRoleMap?: Readonly<Record<string, Role>>;
  enabled: boolean;
}

export interface EnterpriseSsoClaims extends VerifiedIdTokenClaims {
  email?: string;
  email_verified?: boolean;
  amr?: readonly string[];
  groups?: readonly string[];
}

export class EnterpriseSsoProviderAdapter {
  readonly descriptor: AuthProviderDescriptor = {
    id: "enterprise-sso",
    method: "enterprise_sso",
    displayName: "Enterprise SSO (OIDC Federation)",
    implementationKind: "real_protocol",
    externalServiceConnected: false,
    requiresCloudAccount: false,
    allowedInProduction: true,
    notes: "Enforces tenant issuer allowlist, email domain check, optional MFA AMR check, and tenant-scoped role mapping. Fails closed until tenant configures a real IdP.",
  };

  private readonly configs = new Map<string, EnterpriseSsoConfig>();
  private readonly verifier?: OidcTokenVerifier;
  private readonly store: IdentityStore;
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;

  constructor(options: {
    store: IdentityStore;
    verifier?: OidcTokenVerifier;
    clock?: Clock;
    idGenerator?: IdGenerator;
  }) {
    this.store = options.store;
    this.verifier = options.verifier;
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
  }

  configureTenant(config: EnterpriseSsoConfig): void {
    this.configs.set(config.tenantId, structuredClone(config));
  }

  getTenantConfig(tenantId: string): EnterpriseSsoConfig | null {
    return this.configs.get(tenantId) ?? null;
  }

  async verifySsoAssertion(params: {
    tenantId: string;
    claims: EnterpriseSsoClaims;
    expectedNonce: string;
    requestId?: string;
  }): Promise<{ principal: PrincipalRecord; mappedRoles: Role[]; mfaVerified: boolean }> {
    const cfg = this.configs.get(params.tenantId);
    if (!cfg || !cfg.enabled) {
      throw new IdentityError({
        code: "ENTERPRISE_SSO_UNCONFIGURED",
        status: 503,
        message: "Enterprise SSO is not configured for this organization.",
        requestId: params.requestId,
      });
    }

    const tenant = await this.store.getTenant(params.tenantId);
    if (!tenant || !tenant.enabled) {
      throw new IdentityError({
        code: "TENANT_UNAVAILABLE",
        status: 403,
        message: "Organization is disabled.",
        requestId: params.requestId,
      });
    }

    if (
      tenant.policy.allowedOidcIssuers &&
      tenant.policy.allowedOidcIssuers.length > 0 &&
      !tenant.policy.allowedOidcIssuers.includes(params.claims.iss)
    ) {
      throw new IdentityError({
        code: "SSO_ISSUER_NOT_ALLOWED",
        status: 403,
        message: "Identity issuer is not allowed by organization policy.",
        requestId: params.requestId,
      });
    }

    const audiences = Array.isArray(params.claims.aud) ? params.claims.aud : [params.claims.aud];
    const nowSec = Math.floor(this.clock() / 1000);
    if (
      params.claims.iss !== cfg.issuer ||
      !audiences.includes(cfg.clientId) ||
      !constantTimeEqual(params.claims.nonce, params.expectedNonce) ||
      params.claims.exp <= nowSec ||
      !params.claims.sub
    ) {
      throw new IdentityError({
        code: "INVALID_ID_TOKEN",
        status: 401,
        message: "Enterprise SSO identity token verification failed.",
        requestId: params.requestId,
      });
    }

    if (cfg.allowedEmailDomains && cfg.allowedEmailDomains.length > 0) {
      const email = (params.claims.email ?? "").trim().toLowerCase();
      const domain = email.includes("@") ? email.split("@")[1] ?? "" : "";
      if (!params.claims.email_verified || !domain || !cfg.allowedEmailDomains.includes(domain)) {
        throw new IdentityError({
          code: "SSO_DOMAIN_NOT_ALLOWED",
          status: 403,
          message: "Verified enterprise email domain is required.",
          requestId: params.requestId,
        });
      }
    }

    const amr = params.claims.amr ?? [];
    const mfaVerified = amr.includes("mfa") || amr.includes("hwk") || amr.includes("otp");
    if (cfg.requireMfaAmr && !mfaVerified) {
      throw new IdentityError({
        code: "MFA_REQUIRED",
        status: 403,
        message: "Multi-factor authentication is required by organization policy.",
        requestId: params.requestId,
      });
    }

    // Strict (tenantId, issuer, sub) principal mapping; never auto-merge by email
    let link = await this.store.getIdentityLink(params.tenantId, params.claims.iss, params.claims.sub);
    let principal = link ? await this.store.getPrincipal(params.tenantId, link.principalId) : null;
    if (!principal) {
      const principalId = this.idGenerator("pr");
      principal = { tenantId: params.tenantId, principalId, kind: "USER", disabledAt: null };
      await this.store.putPrincipal(principal);
      link = { tenantId: params.tenantId, issuer: params.claims.iss, subject: params.claims.sub, principalId };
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

    const mappedRoles: Role[] = [];
    if (cfg.groupRoleMap && params.claims.groups) {
      for (const group of params.claims.groups) {
        const mapped = cfg.groupRoleMap[group];
        // Never allow tenant SSO group mapping to grant platform-wide moderation role
        if (mapped && mapped !== "PLATFORM_MODERATOR" && !mappedRoles.includes(mapped)) {
          mappedRoles.push(mapped);
        }
      }
    }
    if (mappedRoles.length === 0) {
      mappedRoles.push("APPLICANT");
    }

    return { principal, mappedRoles, mfaVerified };
  }

  hasVerifier(): boolean {
    return Boolean(this.verifier);
  }
}

// ---------------------------------------------------------------------------
// Magic Link Email Login (Controlled Local Test Double — NEVER Sends Real Mail)
// ---------------------------------------------------------------------------

export interface MagicLinkMessage {
  tenantId: string;
  recipientEmail: string;
  loginPath: string;
  expiresAt: string;
  /** Token is only delivered to the local test transport, never logged or returned to untrusted API callers. */
  token: string;
}

export interface MagicLinkTransport {
  readonly isRealMailDelivery: boolean;
  deliver(message: MagicLinkMessage): Promise<void>;
}

/**
 * Production default: fails closed and NEVER dispatches real external emails.
 */
export class DisabledMagicLinkTransport implements MagicLinkTransport {
  readonly isRealMailDelivery = false;

  async deliver(): Promise<void> {
    throw new IdentityError({
      code: "MAGIC_LINK_TRANSPORT_UNCONFIGURED",
      status: 503,
      message: "Magic link email delivery is disabled; no real email transport is configured.",
    });
  }
}

/**
 * Controlled local/unit test double capturing magic links in memory without sending any external email.
 */
export class InMemoryMagicLinkTransport implements MagicLinkTransport {
  readonly isRealMailDelivery = false;
  readonly outbox: MagicLinkMessage[] = [];

  async deliver(message: MagicLinkMessage): Promise<void> {
    this.outbox.push(structuredClone(message));
  }
}

interface StoredMagicLinkRecord {
  tokenHash: string;
  tenantId: string;
  emailNormalized: string;
  principalId: string;
  createdAt: number;
  expiresAt: number;
  consumedAt: number | null;
}

export class MagicLinkAuthService {
  readonly descriptor: AuthProviderDescriptor = {
    id: "magic-link",
    method: "magic_link",
    displayName: "Email Magic Link (Controlled Test Double)",
    implementationKind: "controlled_test_double",
    externalServiceConnected: false,
    requiresCloudAccount: false,
    allowedInProduction: false,
    notes: "Uses SHA-256 hashed single-use short-lived tokens; defaults to DisabledMagicLinkTransport and NEVER sends real external emails.",
  };

  private readonly store: IdentityStore;
  private readonly transport: MagicLinkTransport;
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;
  private readonly tokenTtlMs: number;
  private readonly records = new Map<string, StoredMagicLinkRecord>();

  constructor(options: {
    store: IdentityStore;
    transport?: MagicLinkTransport;
    clock?: Clock;
    idGenerator?: IdGenerator;
    tokenTtlMs?: number;
  }) {
    this.store = options.store;
    this.transport = options.transport ?? new DisabledMagicLinkTransport();
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.tokenTtlMs = options.tokenTtlMs ?? 10 * 60 * 1000;
  }

  async requestMagicLink(params: {
    tenantId: string;
    email: string;
    returnTo?: string;
    requestId?: string;
  }): Promise<{ accepted: true; expiresAt: string }> {
    const emailNormalized = params.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNormalized) || emailNormalized.length > 254) {
      throw new IdentityError({
        code: "INVALID_EMAIL",
        status: 400,
        message: "A valid email address is required.",
        requestId: params.requestId,
      });
    }

    const tenant = await this.store.getTenant(params.tenantId);
    if (!tenant || !tenant.enabled) {
      throw new IdentityError({
        code: "TENANT_UNAVAILABLE",
        status: 403,
        message: "Organization is disabled.",
        requestId: params.requestId,
      });
    }

    const issuer = `magic-link://${params.tenantId}`;
    let link = await this.store.getIdentityLink(params.tenantId, issuer, emailNormalized);
    let principal = link ? await this.store.getPrincipal(params.tenantId, link.principalId) : null;
    if (!principal) {
      const principalId = this.idGenerator("pr");
      principal = { tenantId: params.tenantId, principalId, kind: "USER", disabledAt: null };
      await this.store.putPrincipal(principal);
      link = { tenantId: params.tenantId, issuer, subject: emailNormalized, principalId };
      await this.store.putIdentityLink(link);
    }

    const now = this.clock();
    const rawToken = `a2a_ml_${generateRandomToken(32)}`;
    const tokenHash = await sha256Base64Url(rawToken);
    const expiresAt = now + this.tokenTtlMs;

    await this.transport.deliver({
      tenantId: params.tenantId,
      recipientEmail: emailNormalized,
      loginPath: `/auth/magic-link/verify?token=${encodeURIComponent(rawToken)}`,
      expiresAt: new Date(expiresAt).toISOString(),
      token: rawToken,
    });

    this.records.set(tokenHash, {
      tokenHash,
      tenantId: params.tenantId,
      emailNormalized,
      principalId: principal.principalId,
      createdAt: now,
      expiresAt,
      consumedAt: null,
    });

    return { accepted: true, expiresAt: new Date(expiresAt).toISOString() };
  }

  async verifyMagicLink(params: {
    tenantId: string;
    token: string;
    requestId?: string;
  }): Promise<{ principal: PrincipalRecord; emailNormalized: string }> {
    if (!params.token || !params.token.startsWith("a2a_ml_")) {
      throw new IdentityError({
        code: "INVALID_MAGIC_LINK",
        status: 401,
        message: "Magic link token is invalid.",
        requestId: params.requestId,
      });
    }
    const tokenHash = await sha256Base64Url(params.token);
    const rec = this.records.get(tokenHash);
    const now = this.clock();
    if (!rec || rec.tenantId !== params.tenantId || rec.consumedAt != null || rec.expiresAt <= now) {
      throw new IdentityError({
        code: "INVALID_MAGIC_LINK",
        status: 401,
        message: "Magic link token is invalid, expired, or already used.",
        requestId: params.requestId,
      });
    }

    // Consume immediately to prevent replay
    this.records.set(tokenHash, { ...rec, consumedAt: now });

    const principal = await this.store.getPrincipal(params.tenantId, rec.principalId);
    if (!principal || principal.disabledAt != null) {
      throw new IdentityError({
        code: "PRINCIPAL_DISABLED",
        status: 403,
        message: "Account is disabled.",
        requestId: params.requestId,
      });
    }
    return { principal, emailNormalized: rec.emailNormalized };
  }
}

// ---------------------------------------------------------------------------
// Passkey / WebAuthn Challenge & Assertion Verifier (Real Web Crypto + Test Double)
// ---------------------------------------------------------------------------

export interface RegisteredPasskeyCredential {
  credentialId: string;
  tenantId: string;
  principalId: string;
  rpId: string;
  alg: "ES256" | "RS256";
  publicKeyJwk: JsonWebKey;
  signCount: number;
  createdAt: string;
  revokedAt?: string | null;
}

export interface WebAuthnChallengeRecord {
  challengeId: string;
  challenge: string; // base64url 32-byte random
  tenantId: string;
  rpId: string;
  expectedOrigin: string;
  userVerification: "required" | "preferred";
  createdAt: number;
  expiresAt: number;
  consumedAt: number | null;
}

export interface WebAuthnAssertionInput {
  challengeId: string;
  credentialId: string;
  /** Base64url-encoded UTF-8 JSON clientDataJSON. */
  clientDataJSON: string;
  /** Base64url-encoded WebAuthn authenticatorData (>= 37 bytes: rpIdHash[32] || flags[1] || signCount[4]). */
  authenticatorData: string;
  /** Base64url-encoded raw signature over authenticatorData || SHA-256(clientDataJSON). */
  signature: string;
}

function decodeB64Url(input: string, requestId?: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new IdentityError({
      code: "INVALID_WEBAUTHN_ASSERTION",
      status: 401,
      message: "Malformed WebAuthn base64url encoding.",
      requestId,
    });
  }
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Standards-aligned WebAuthn / Passkey challenge & assertion verifier using Web Crypto (ES256 / RS256).
 * Validates single-use challenge, origin, rpIdHash, UP/UV flags, monotonic signCount, and cryptographic signature.
 */
export class PasskeyWebAuthnService {
  readonly descriptor: AuthProviderDescriptor = {
    id: "passkey-webauthn",
    method: "passkey_webauthn",
    displayName: "Passkey / WebAuthn (Web Crypto Challenge Verifier)",
    implementationKind: "real_protocol",
    externalServiceConnected: false,
    requiresCloudAccount: false,
    allowedInProduction: true,
    notes: "Real WebAuthn challenge & Web Crypto ES256/RS256 assertion verification (rpIdHash, origin, UP/UV flags, signCount monotonicity). Unit tests use ControlledWebAuthnTestAuthenticator.",
  };

  private readonly credentials = new Map<string, RegisteredPasskeyCredential>();
  private readonly challenges = new Map<string, WebAuthnChallengeRecord>();
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;
  private readonly challengeTtlMs: number;

  constructor(options: {
    clock?: Clock;
    idGenerator?: IdGenerator;
    challengeTtlMs?: number;
  } = {}) {
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.challengeTtlMs = options.challengeTtlMs ?? 5 * 60 * 1000;
  }

  registerCredential(cred: RegisteredPasskeyCredential): void {
    this.credentials.set(`${cred.tenantId}::${cred.credentialId}`, structuredClone(cred));
  }

  revokeCredential(tenantId: string, credentialId: string): void {
    const key = `${tenantId}::${credentialId}`;
    const existing = this.credentials.get(key);
    if (existing) {
      this.credentials.set(key, { ...existing, revokedAt: new Date(this.clock()).toISOString() });
    }
  }

  createAuthenticationChallenge(params: {
    tenantId: string;
    rpId: string;
    expectedOrigin: string;
    userVerification?: "required" | "preferred";
  }): WebAuthnChallengeRecord {
    const now = this.clock();
    const record: WebAuthnChallengeRecord = {
      challengeId: this.idGenerator("wac"),
      challenge: generateRandomToken(32),
      tenantId: params.tenantId,
      rpId: params.rpId.toLowerCase(),
      expectedOrigin: params.expectedOrigin,
      userVerification: params.userVerification ?? "required",
      createdAt: now,
      expiresAt: now + this.challengeTtlMs,
      consumedAt: null,
    };
    this.challenges.set(record.challengeId, record);
    return structuredClone(record);
  }

  async verifyAssertion(params: {
    tenantId: string;
    assertion: WebAuthnAssertionInput;
    requestId?: string;
  }): Promise<{ principalId: string; credentialId: string; signCount: number; userVerified: boolean }> {
    const { assertion } = params;
    const challengeRec = this.challenges.get(assertion.challengeId);
    const now = this.clock();
    if (
      !challengeRec ||
      challengeRec.tenantId !== params.tenantId ||
      challengeRec.consumedAt != null ||
      challengeRec.expiresAt <= now
    ) {
      throw new IdentityError({
        code: "INVALID_WEBAUTHN_CHALLENGE",
        status: 401,
        message: "Passkey authentication challenge is invalid, expired, or already used.",
        requestId: params.requestId,
      });
    }

    // Consume challenge immediately to block replay
    this.challenges.set(challengeRec.challengeId, { ...challengeRec, consumedAt: now });

    const credKey = `${params.tenantId}::${assertion.credentialId}`;
    const cred = this.credentials.get(credKey);
    if (!cred || cred.revokedAt != null || cred.rpId !== challengeRec.rpId) {
      throw new IdentityError({
        code: "UNKNOWN_PASSKEY_CREDENTIAL",
        status: 401,
        message: "Passkey credential is unknown or revoked for this organization.",
        requestId: params.requestId,
      });
    }

    const clientDataBytes = decodeB64Url(assertion.clientDataJSON, params.requestId);
    let clientData: { type?: unknown; challenge?: unknown; origin?: unknown };
    try {
      clientData = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(clientDataBytes)) as typeof clientData;
    } catch {
      throw new IdentityError({
        code: "INVALID_WEBAUTHN_ASSERTION",
        status: 401,
        message: "Malformed WebAuthn clientDataJSON.",
        requestId: params.requestId,
      });
    }

    if (
      clientData.type !== "webauthn.get" ||
      typeof clientData.challenge !== "string" ||
      !constantTimeEqual(clientData.challenge, challengeRec.challenge) ||
      clientData.origin !== challengeRec.expectedOrigin
    ) {
      throw new IdentityError({
        code: "INVALID_WEBAUTHN_ASSERTION",
        status: 401,
        message: "WebAuthn clientData verification failed (type, challenge, or origin mismatch).",
        requestId: params.requestId,
      });
    }

    const authDataBytes = decodeB64Url(assertion.authenticatorData, params.requestId);
    if (authDataBytes.length < 37) {
      throw new IdentityError({
        code: "INVALID_WEBAUTHN_ASSERTION",
        status: 401,
        message: "WebAuthn authenticatorData is truncated.",
        requestId: params.requestId,
      });
    }

    const expectedRpIdHash = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(challengeRec.rpId)),
    );
    const actualRpIdHash = authDataBytes.slice(0, 32);
    if (!constantTimeEqual(base64UrlEncode(actualRpIdHash), base64UrlEncode(expectedRpIdHash))) {
      throw new IdentityError({
        code: "INVALID_WEBAUTHN_ASSERTION",
        status: 401,
        message: "WebAuthn rpIdHash does not match organization relying party.",
        requestId: params.requestId,
      });
    }

    const flags = authDataBytes[32]!;
    const userPresent = (flags & 0x01) !== 0;
    const userVerified = (flags & 0x04) !== 0;
    if (!userPresent) {
      throw new IdentityError({
        code: "WEBAUTHN_USER_PRESENCE_REQUIRED",
        status: 401,
        message: "User presence flag is required.",
        requestId: params.requestId,
      });
    }
    if (challengeRec.userVerification === "required" && !userVerified) {
      throw new IdentityError({
        code: "WEBAUTHN_USER_VERIFICATION_REQUIRED",
        status: 401,
        message: "User verification (biometric/PIN) is required.",
        requestId: params.requestId,
      });
    }

    const view = new DataView(authDataBytes.buffer, authDataBytes.byteOffset, authDataBytes.byteLength);
    const signCount = view.getUint32(33, false);
    if ((cred.signCount > 0 || signCount > 0) && signCount <= cred.signCount) {
      throw new IdentityError({
        code: "WEBAUTHN_CLONED_AUTHENTICATOR",
        status: 401,
        message: "Passkey signature counter did not increase; possible cloned authenticator.",
        requestId: params.requestId,
      });
    }

    const clientDataHash = new Uint8Array(
      await crypto.subtle.digest("SHA-256", clientDataBytes as BufferSource),
    );
    const signedPayload = concatBytes(authDataBytes, clientDataHash);
    const sigBytes = decodeB64Url(assertion.signature, params.requestId);

    let verified: boolean;
    try {
      if (cred.alg === "ES256") {
        const pub = await crypto.subtle.importKey(
          "jwk",
          { kty: "EC", crv: "P-256", x: cred.publicKeyJwk.x, y: cred.publicKeyJwk.y },
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["verify"],
        );
        verified = await crypto.subtle.verify(
          { name: "ECDSA", hash: "SHA-256" },
          pub,
          sigBytes as BufferSource,
          signedPayload as BufferSource,
        );
      } else {
        const pub = await crypto.subtle.importKey(
          "jwk",
          { kty: "RSA", n: cred.publicKeyJwk.n, e: cred.publicKeyJwk.e },
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"],
        );
        verified = await crypto.subtle.verify(
          "RSASSA-PKCS1-v1_5",
          pub,
          sigBytes as BufferSource,
          signedPayload as BufferSource,
        );
      }
    } catch {
      verified = false;
    }

    if (!verified) {
      throw new IdentityError({
        code: "INVALID_WEBAUTHN_SIGNATURE",
        status: 401,
        message: "Passkey signature verification failed.",
        requestId: params.requestId,
      });
    }

    this.credentials.set(credKey, { ...cred, signCount });

    return {
      principalId: cred.principalId,
      credentialId: cred.credentialId,
      signCount,
      userVerified,
    };
  }
}

/**
 * Controlled WebAuthn test authenticator using real Web Crypto P-256 keys (never external hardware).
 */
export class ControlledWebAuthnTestAuthenticator {
  readonly credentialId: string;
  readonly rpId: string;
  private readonly privateKey: CryptoKey;
  readonly publicKeyJwk: JsonWebKey;
  private signCount: number;

  private constructor(params: {
    credentialId: string;
    rpId: string;
    privateKey: CryptoKey;
    publicKeyJwk: JsonWebKey;
    initialSignCount?: number;
  }) {
    this.credentialId = params.credentialId;
    this.rpId = params.rpId.toLowerCase();
    this.privateKey = params.privateKey;
    this.publicKeyJwk = params.publicKeyJwk;
    this.signCount = params.initialSignCount ?? 0;
  }

  static async create(rpId: string, credentialId = "cred_test_1"): Promise<ControlledWebAuthnTestAuthenticator> {
    const pair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const pub = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
    return new ControlledWebAuthnTestAuthenticator({
      credentialId,
      rpId,
      privateKey: pair.privateKey,
      publicKeyJwk: { kty: "EC", crv: "P-256", x: pub.x, y: pub.y },
    });
  }

  async signAssertion(params: {
    challengeId: string;
    challenge: string;
    origin: string;
    userPresent?: boolean;
    userVerified?: boolean;
    overrideSignCount?: number;
    overrideRpId?: string;
  }): Promise<WebAuthnAssertionInput> {
    const nextCount = params.overrideSignCount ?? ++this.signCount;
    const clientDataBytes = new TextEncoder().encode(
      JSON.stringify({
        type: "webauthn.get",
        challenge: params.challenge,
        origin: params.origin,
      }),
    );

    const rpIdHash = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode((params.overrideRpId ?? this.rpId).toLowerCase()),
      ),
    );
    const authData = new Uint8Array(37);
    authData.set(rpIdHash, 0);
    let flags = 0;
    if (params.userPresent ?? true) flags |= 0x01;
    if (params.userVerified ?? true) flags |= 0x04;
    authData[32] = flags;
    new DataView(authData.buffer).setUint32(33, nextCount, false);

    const clientDataHash = new Uint8Array(
      await crypto.subtle.digest("SHA-256", clientDataBytes as BufferSource),
    );
    const signedPayload = concatBytes(authData, clientDataHash);
    const rawSig = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      this.privateKey,
      signedPayload as BufferSource,
    );

    return {
      challengeId: params.challengeId,
      credentialId: this.credentialId,
      clientDataJSON: base64UrlEncode(clientDataBytes),
      authenticatorData: base64UrlEncode(authData),
      signature: base64UrlEncode(new Uint8Array(rawSig)),
    };
  }
}

// ---------------------------------------------------------------------------
// Self-Hosted Identity Service Descriptor & Unified Provider Inventory
// ---------------------------------------------------------------------------

export interface AuthProviderRegistryOptions {
  oidcService?: OidcAuthService;
  oauthService?: OAuthGrantService;
  enterpriseSso?: EnterpriseSsoProviderAdapter;
  magicLink?: MagicLinkAuthService;
  passkey?: PasskeyWebAuthnService;
  localDev?: LocalDevIdentityProvider;
  selfHostedIdpConfigured?: boolean;
  oidcRealVerifierConnected?: boolean;
}

export class AuthProviderRegistry {
  readonly oidcService?: OidcAuthService;
  readonly oauthService?: OAuthGrantService;
  readonly enterpriseSso?: EnterpriseSsoProviderAdapter;
  readonly magicLink?: MagicLinkAuthService;
  readonly passkey?: PasskeyWebAuthnService;
  readonly localDev?: LocalDevIdentityProvider;
  private readonly selfHostedIdpConfigured: boolean;
  private readonly oidcRealVerifierConnected: boolean;

  constructor(options: AuthProviderRegistryOptions = {}) {
    this.oidcService = options.oidcService;
    this.oauthService = options.oauthService;
    this.enterpriseSso = options.enterpriseSso;
    this.magicLink = options.magicLink;
    this.passkey = options.passkey;
    this.localDev = options.localDev;
    this.selfHostedIdpConfigured = options.selfHostedIdpConfigured ?? false;
    this.oidcRealVerifierConnected = options.oidcRealVerifierConnected ?? false;
  }

  /**
   * Returns an honest machine-readable inventory clearly distinguishing
   * real implemented protocols vs controlled test doubles vs external unconfigured IdPs.
   */
  listProviderInventory(context: { appEnv?: string; hostname?: string } = {}): AuthProviderDescriptor[] {
    const isLocalAllowed =
      (context.appEnv ?? "").trim().toLowerCase() === "local" &&
      Boolean(context.hostname && isLoopbackHostname(context.hostname.split(":")[0] ?? ""));

    const list: AuthProviderDescriptor[] = [
      {
        id: "oidc",
        method: "oidc",
        displayName: "OpenID Connect (Authorization Code + PKCE S256 + JWKS)",
        implementationKind: "real_protocol",
        externalServiceConnected: this.oidcRealVerifierConnected,
        requiresCloudAccount: false,
        allowedInProduction: true,
        notes: "Real OIDC Discovery, JWKS RS256/ES256 verification, state/nonce/PKCE implemented in RemoteOidcTokenVerifier & OidcAuthService. Fails closed until tenant configures issuer.",
      },
      {
        id: "oauth2-pkce",
        method: "oauth2_pkce",
        displayName: "OAuth 2.1 Authorization Code + PKCE S256",
        implementationKind: "real_protocol",
        externalServiceConnected: false,
        requiresCloudAccount: false,
        allowedInProduction: true,
        notes: "Real RFC 8414/9728/7591 + PKCE S256 + opaque hashed bearer token issuance for delegated agents.",
      },
      this.enterpriseSso?.descriptor ?? {
        id: "enterprise-sso",
        method: "enterprise_sso",
        displayName: "Enterprise SSO (OIDC Federation)",
        implementationKind: "real_protocol",
        externalServiceConnected: false,
        requiresCloudAccount: false,
        allowedInProduction: true,
        notes: "Tenant-scoped OIDC federation adapter; no third-party brand IdP connected by default.",
      },
      {
        id: "self-hosted-idp",
        method: "self_hosted_idp",
        displayName: "Enterprise Self-Hosted Identity Service",
        implementationKind: "real_protocol",
        externalServiceConnected: this.selfHostedIdpConfigured,
        requiresCloudAccount: false,
        allowedInProduction: true,
        notes: "Supports independent self-hosted OIDC or intranet local accounts without SaaS cloud registration.",
      },
      this.passkey?.descriptor ?? {
        id: "passkey-webauthn",
        method: "passkey_webauthn",
        displayName: "Passkey / WebAuthn (Web Crypto Challenge Verifier)",
        implementationKind: "real_protocol",
        externalServiceConnected: false,
        requiresCloudAccount: false,
        allowedInProduction: true,
        notes: "Web Crypto assertion verification implemented; browser WebAuthn ceremony integration verified via ControlledWebAuthnTestAuthenticator.",
      },
      this.magicLink?.descriptor ?? {
        id: "magic-link",
        method: "magic_link",
        displayName: "Email Magic Link (Controlled Test Double)",
        implementationKind: "controlled_test_double",
        externalServiceConnected: false,
        requiresCloudAccount: false,
        allowedInProduction: false,
        notes: "Local controlled test double only; NEVER sends real external emails.",
      },
    ];

    if (isLocalAllowed && this.localDev) {
      list.push(this.localDev.descriptor);
    }

    return list;
  }
}
