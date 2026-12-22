import {
  IdentityError,
  OAUTH_SCOPES,
  defaultClock,
  defaultIdGenerator,
  type AgentGrantRecord,
  type Clock,
  type IdGenerator,
  type IdentityStore,
  type OAuthScope,
} from "./types.ts";
import {
  generateRandomToken,
  sha256Base64Url,
  verifyPkceS256,
} from "./pkce-oidc.ts";

const VALID_SCOPE_SET = new Set<string>(OAUTH_SCOPES);

/**
 * Actions that can NEVER be delegated to an OAuth agent grant.
 */
export const FORBIDDEN_AGENT_SCOPES = new Set<string>([
  "confirmation.approve",
  "case.submit",
  "case.withdraw",
  "case.review",
  "case.correction",
  "grant.revoke",
  "admin",
]);

export function parseAndValidateScopes(requestedScopes: readonly string[], requestId?: string): OAuthScope[] {
  if (!requestedScopes.length) {
    throw new IdentityError({
      code: "INVALID_SCOPE",
      status: 400,
      message: "At least one valid scope is required.",
      requestId,
    });
  }
  const unique: OAuthScope[] = [];
  for (const s of requestedScopes) {
    if (FORBIDDEN_AGENT_SCOPES.has(s) || !VALID_SCOPE_SET.has(s)) {
      throw new IdentityError({
        code: "INVALID_SCOPE",
        status: 400,
        message: "Requested scope is not permitted for delegated agents.",
        requestId,
      });
    }
    const typed = s as OAuthScope;
    if (!unique.includes(typed)) {
      unique.push(typed);
    }
  }
  return unique;
}

export interface OAuthGrantServiceOptions {
  store: IdentityStore;
  /** Must be explicitly true in configured environments; defaults to false (fail-closed) when unconfigured. */
  enabled?: boolean;
  clock?: Clock;
  idGenerator?: IdGenerator;
  authCodeTtlMs?: number;
  defaultGrantTtlMs?: number;
  maxGrantTtlMs?: number;
}

export class OAuthGrantService {
  private readonly store: IdentityStore;
  private readonly enabled: boolean;
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;
  private readonly authCodeTtlMs: number;
  private readonly defaultGrantTtlMs: number;
  private readonly maxGrantTtlMs: number;

  constructor(options: OAuthGrantServiceOptions) {
    this.store = options.store;
    this.enabled = options.enabled ?? false;
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.authCodeTtlMs = options.authCodeTtlMs ?? 5 * 60 * 1000;
    this.defaultGrantTtlMs = options.defaultGrantTtlMs ?? 60 * 60 * 1000;
    this.maxGrantTtlMs = options.maxGrantTtlMs ?? 24 * 60 * 60 * 1000;
  }

  private assertEnabled(requestId?: string): void {
    if (!this.enabled) {
      throw new IdentityError({
        code: "OAUTH_SERVICE_UNCONFIGURED",
        status: 503,
        message: "Delegated agent authorization is not configured.",
        requestId,
      });
    }
  }

  /**
   * Issues an OAuth authorization code. Caller MUST verify the applicant holds a trusted WEB session.
   */
  async createAuthorizationCode(params: {
    tenantId: string;
    applicantId: string;
    isTrustedWebSession: boolean;
    clientId: string;
    formId: string;
    formSlug: string;
    requestedScopes: readonly string[];
    allowedFields?: readonly string[] | null;
    codeChallenge: string;
    codeChallengeMethod: string;
    redirectUri: string;
    requestId?: string;
  }): Promise<{ code: string; expiresAt: number }> {
    this.assertEnabled(params.requestId);

    if (!params.isTrustedWebSession) {
      throw new IdentityError({
        code: "WEB_SESSION_REQUIRED",
        status: 403,
        message: "Only the applicant's trusted web session can authorize an agent.",
        requestId: params.requestId,
      });
    }

    if (params.codeChallengeMethod !== "S256" || !params.codeChallenge) {
      throw new IdentityError({
        code: "PKCE_REQUIRED",
        status: 400,
        message: "PKCE S256 code_challenge is required.",
        requestId: params.requestId,
      });
    }

    if (!params.clientId || !params.formId || !params.formSlug) {
      throw new IdentityError({
        code: "INVALID_REQUEST",
        status: 400,
        message: "clientId, formId, and formSlug are required.",
        requestId: params.requestId,
      });
    }

    const scopes = parseAndValidateScopes(params.requestedScopes, params.requestId);
    const now = this.clock();
    const code = generateRandomToken(32);

    await this.store.putAuthCode({
      code,
      tenantId: params.tenantId,
      applicantId: params.applicantId,
      clientId: params.clientId,
      formId: params.formId,
      formSlug: params.formSlug,
      scopes,
      allowedFields: params.allowedFields ?? null,
      codeChallenge: params.codeChallenge,
      redirectUri: params.redirectUri,
      createdAt: now,
      expiresAt: now + this.authCodeTtlMs,
      consumedAt: null,
    });

    return { code, expiresAt: now + this.authCodeTtlMs };
  }

  async exchangeAuthorizationCode(params: {
    tenantId: string;
    code: string;
    clientId: string;
    codeVerifier: string;
    redirectUri: string;
    ttlMs?: number;
    requestId?: string;
  }): Promise<{
    accessToken: string;
    tokenType: "Bearer";
    expiresIn: number;
    scope: string;
    grant: AgentGrantRecord;
  }> {
    this.assertEnabled(params.requestId);

    const record = await this.store.getAuthCode(params.code);
    const now = this.clock();
    if (
      !record ||
      record.tenantId !== params.tenantId ||
      record.clientId !== params.clientId ||
      record.redirectUri !== params.redirectUri ||
      record.consumedAt != null ||
      record.expiresAt <= now
    ) {
      throw new IdentityError({
        code: "INVALID_GRANT",
        status: 400,
        message: "Authorization code is invalid or expired.",
        requestId: params.requestId,
      });
    }

    // Consume immediately to prevent replay
    await this.store.putAuthCode({ ...record, consumedAt: now });

    const pkceOk = await verifyPkceS256(params.codeVerifier, record.codeChallenge);
    if (!pkceOk) {
      throw new IdentityError({
        code: "INVALID_GRANT",
        status: 400,
        message: "PKCE verification failed.",
        requestId: params.requestId,
      });
    }

    const ttlMs = Math.min(
      Math.max(60_000, params.ttlMs ?? this.defaultGrantTtlMs),
      this.maxGrantTtlMs,
    );
    const grantId = this.idGenerator("gr");
    const grant: AgentGrantRecord = {
      tenantId: record.tenantId,
      grantId,
      clientId: record.clientId,
      applicantId: record.applicantId,
      formId: record.formId,
      formSlug: record.formSlug,
      scopes: [...record.scopes],
      allowedFields: record.allowedFields ? [...record.allowedFields] : null,
      createdAt: now,
      expiresAt: now + ttlMs,
      revokedAt: null,
    };
    await this.store.putGrant(grant);

    const rawToken = `a2a_at_${generateRandomToken(32)}`;
    const tokenHash = await sha256Base64Url(rawToken);
    await this.store.putAccessToken({
      tokenHash,
      tenantId: grant.tenantId,
      grantId: grant.grantId,
      expiresAt: grant.expiresAt,
      revokedAt: null,
    });

    return {
      accessToken: rawToken,
      tokenType: "Bearer",
      expiresIn: Math.floor(ttlMs / 1000),
      scope: grant.scopes.join(" "),
      grant,
    };
  }

  async verifyAccessToken(
    tenantId: string,
    rawToken: string,
    requestId?: string,
  ): Promise<AgentGrantRecord> {
    this.assertEnabled(requestId);

    // Reject upstream OIDC JWTs (dot-separated) or non-resource-bound tokens
    if (!rawToken || !rawToken.startsWith("a2a_at_") || rawToken.includes(".")) {
      throw new IdentityError({
        code: "INVALID_TOKEN",
        status: 401,
        message: "Access token is invalid.",
        requestId,
      });
    }

    const tokenHash = await sha256Base64Url(rawToken);
    const tokenRecord = await this.store.getAccessToken(tokenHash);
    const now = this.clock();

    if (
      !tokenRecord ||
      tokenRecord.tenantId !== tenantId ||
      tokenRecord.revokedAt != null ||
      tokenRecord.expiresAt <= now
    ) {
      throw new IdentityError({
        code: "INVALID_TOKEN",
        status: 401,
        message: "Access token is invalid, expired, or revoked.",
        requestId,
      });
    }

    const grant = await this.store.getGrant(tenantId, tokenRecord.grantId);
    if (!grant || grant.revokedAt != null || grant.expiresAt <= now) {
      throw new IdentityError({
        code: "GRANT_REVOKED",
        status: 401,
        message: "Agent authorization has been revoked or expired.",
        requestId,
      });
    }

    const tenant = await this.store.getTenant(tenantId);
    if (!tenant || !tenant.enabled) {
      throw new IdentityError({
        code: "TENANT_UNAVAILABLE",
        status: 403,
        message: "Organization is disabled.",
        requestId,
      });
    }

    const principal = await this.store.getPrincipal(tenantId, grant.applicantId);
    if (!principal || principal.disabledAt != null) {
      throw new IdentityError({
        code: "PRINCIPAL_DISABLED",
        status: 403,
        message: "Account is disabled.",
        requestId,
      });
    }

    return grant;
  }

  /**
   * AF-011: Revokes a delegated agent grant immediately. Only callable from applicant's own trusted WEB session.
   */
  async revokeGrant(params: {
    tenantId: string;
    actorPrincipalId: string;
    isTrustedWebSession: boolean;
    grantId: string;
    requestId?: string;
  }): Promise<{ grantId: string; revokedAt: number }> {
    if (!params.isTrustedWebSession) {
      throw new IdentityError({
        code: "WEB_SESSION_REQUIRED",
        status: 403,
        message: "Only the applicant's trusted web session can revoke agent grants.",
        requestId: params.requestId,
      });
    }

    const grant = await this.store.getGrant(params.tenantId, params.grantId);
    if (!grant || grant.applicantId !== params.actorPrincipalId) {
      throw new IdentityError({
        code: "GRANT_NOT_FOUND",
        status: 404,
        message: "Agent grant not found.",
        requestId: params.requestId,
      });
    }

    const now = this.clock();
    await this.store.revokeGrant(params.tenantId, grant.grantId, now);
    await this.store.revokeGrantTokens(params.tenantId, grant.grantId, now);
    return { grantId: grant.grantId, revokedAt: now };
  }
}
