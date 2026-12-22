import {
  IdentityError,
  type AccessTokenRecord,
  type AgentGrantRecord,
  type AuditEventRecord,
  type AuthorizationCodeRecord,
  type FormRoleRecord,
  type IdentityLinkRecord,
  type IdentityStore,
  type OidcProviderConfig,
  type OidcTransactionRecord,
  type PrincipalRecord,
  type SessionRecord,
  type TenantHostRecord,
  type TenantRecord,
} from "./types.ts";
import type { DnsTxtVerifier } from "./host-tenant.ts";
import type { OidcTokenVerifier, VerifiedIdTokenClaims } from "./pkce-oidc.ts";

/**
 * In-memory IdentityStore for unit tests and local development before D1 adapter integration.
 */
export class InMemoryIdentityStore implements IdentityStore {
  readonly tenants = new Map<string, TenantRecord>();
  readonly hosts = new Map<string, TenantHostRecord>();
  readonly principals = new Map<string, PrincipalRecord>();
  readonly identityLinks = new Map<string, IdentityLinkRecord>();
  readonly formRoles: FormRoleRecord[] = [];
  readonly sessions = new Map<string, SessionRecord>();
  readonly oidcProviders = new Map<string, OidcProviderConfig>();
  readonly oidcTransactions = new Map<string, OidcTransactionRecord>();
  readonly authCodes = new Map<string, AuthorizationCodeRecord>();
  readonly grants = new Map<string, AgentGrantRecord>();
  readonly accessTokens = new Map<string, AccessTokenRecord>();
  readonly auditEvents: AuditEventRecord[] = [];

  seedTenant(record: TenantRecord): void {
    this.tenants.set(record.tenantId, record);
  }

  seedHost(record: TenantHostRecord): void {
    this.hosts.set(record.hostname.toLowerCase(), {
      ...record,
      hostname: record.hostname.toLowerCase(),
    });
  }

  seedOidcProvider(config: OidcProviderConfig): void {
    this.oidcProviders.set(config.tenantId, config);
  }

  seedFormRole(record: FormRoleRecord): void {
    const exists = this.formRoles.some(
      (r) =>
        r.tenantId === record.tenantId &&
        r.formId === record.formId &&
        r.principalId === record.principalId &&
        r.role === record.role,
    );
    if (!exists) this.formRoles.push(record);
  }

  revokeFormRole(tenantId: string, formId: string, principalId: string, role: FormRoleRecord["role"]): void {
    const idx = this.formRoles.findIndex(
      (r) =>
        r.tenantId === tenantId &&
        r.formId === formId &&
        r.principalId === principalId &&
        r.role === role,
    );
    if (idx >= 0) this.formRoles.splice(idx, 1);
  }

  async getTenant(tenantId: string): Promise<TenantRecord | null> {
    return this.tenants.get(tenantId) ?? null;
  }

  async getHost(hostname: string): Promise<TenantHostRecord | null> {
    return this.hosts.get(hostname.toLowerCase()) ?? null;
  }

  async putHost(record: TenantHostRecord): Promise<void> {
    this.hosts.set(record.hostname.toLowerCase(), {
      ...record,
      hostname: record.hostname.toLowerCase(),
    });
  }

  private principalKey(tenantId: string, principalId: string): string {
    return `${tenantId}::${principalId}`;
  }

  async getPrincipal(tenantId: string, principalId: string): Promise<PrincipalRecord | null> {
    return this.principals.get(this.principalKey(tenantId, principalId)) ?? null;
  }

  async putPrincipal(record: PrincipalRecord): Promise<void> {
    this.principals.set(this.principalKey(record.tenantId, record.principalId), record);
  }

  private linkKey(tenantId: string, issuer: string, subject: string): string {
    return `${tenantId}::${issuer}::${subject}`;
  }

  async getIdentityLink(
    tenantId: string,
    issuer: string,
    subject: string,
  ): Promise<IdentityLinkRecord | null> {
    return this.identityLinks.get(this.linkKey(tenantId, issuer, subject)) ?? null;
  }

  async putIdentityLink(record: IdentityLinkRecord): Promise<void> {
    this.identityLinks.set(this.linkKey(record.tenantId, record.issuer, record.subject), record);
  }

  async listPrincipalFormRoles(
    tenantId: string,
    principalId: string,
    formId?: string,
  ): Promise<FormRoleRecord[]> {
    return this.formRoles.filter(
      (r) =>
        r.tenantId === tenantId &&
        r.principalId === principalId &&
        (formId === undefined || r.formId === formId),
    );
  }

  async getSession(sessionId: string): Promise<SessionRecord | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  async putSession(record: SessionRecord): Promise<void> {
    this.sessions.set(record.sessionId, record);
  }

  async revokeSession(tenantId: string, sessionId: string, revokedAt: number): Promise<void> {
    const existing = this.sessions.get(sessionId);
    if (existing && existing.tenantId === tenantId) {
      this.sessions.set(sessionId, { ...existing, revokedAt });
    }
  }

  async revokeAllPrincipalSessions(
    tenantId: string,
    principalId: string,
    revokedAt: number,
  ): Promise<void> {
    for (const [id, sess] of this.sessions.entries()) {
      if (sess.tenantId === tenantId && sess.principalId === principalId && sess.revokedAt == null) {
        this.sessions.set(id, { ...sess, revokedAt });
      }
    }
  }

  async getOidcProvider(tenantId: string): Promise<OidcProviderConfig | null> {
    return this.oidcProviders.get(tenantId) ?? null;
  }

  async getOidcTransaction(state: string): Promise<OidcTransactionRecord | null> {
    return this.oidcTransactions.get(state) ?? null;
  }

  async putOidcTransaction(record: OidcTransactionRecord): Promise<void> {
    this.oidcTransactions.set(record.state, record);
  }

  async getAuthCode(code: string): Promise<AuthorizationCodeRecord | null> {
    return this.authCodes.get(code) ?? null;
  }

  async putAuthCode(record: AuthorizationCodeRecord): Promise<void> {
    this.authCodes.set(record.code, record);
  }

  private grantKey(tenantId: string, grantId: string): string {
    return `${tenantId}::${grantId}`;
  }

  async getGrant(tenantId: string, grantId: string): Promise<AgentGrantRecord | null> {
    return this.grants.get(this.grantKey(tenantId, grantId)) ?? null;
  }

  async listApplicantGrants(tenantId: string, applicantId: string): Promise<AgentGrantRecord[]> {
    const list: AgentGrantRecord[] = [];
    for (const g of this.grants.values()) {
      if (g.tenantId === tenantId && g.applicantId === applicantId) {
        list.push(g);
      }
    }
    return list;
  }

  async putGrant(record: AgentGrantRecord): Promise<void> {
    this.grants.set(this.grantKey(record.tenantId, record.grantId), record);
  }

  async revokeGrant(tenantId: string, grantId: string, revokedAt: number): Promise<void> {
    const key = this.grantKey(tenantId, grantId);
    const existing = this.grants.get(key);
    if (existing) {
      this.grants.set(key, { ...existing, revokedAt });
    }
  }

  async getAccessToken(tokenHash: string): Promise<AccessTokenRecord | null> {
    return this.accessTokens.get(tokenHash) ?? null;
  }

  async putAccessToken(record: AccessTokenRecord): Promise<void> {
    this.accessTokens.set(record.tokenHash, record);
  }

  async revokeGrantTokens(tenantId: string, grantId: string, revokedAt: number): Promise<void> {
    for (const [hash, rec] of this.accessTokens.entries()) {
      if (rec.tenantId === tenantId && rec.grantId === grantId && rec.revokedAt == null) {
        this.accessTokens.set(hash, { ...rec, revokedAt });
      }
    }
  }

  async appendAuditEvent(event: AuditEventRecord): Promise<void> {
    this.auditEvents.push(event);
  }
}

/**
 * Injectable mock OIDC token verifier for tests and local development.
 * Production code MUST NOT use this; production defaults to UnconfiguredOidcVerifier.
 */
export class MockOidcTokenVerifier implements OidcTokenVerifier {
  private readonly codeToClaims = new Map<string, VerifiedIdTokenClaims>();

  registerCode(code: string, claims: VerifiedIdTokenClaims): void {
    this.codeToClaims.set(code, claims);
  }

  async exchangeAndVerifyCode(params: {
    provider: OidcProviderConfig;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<VerifiedIdTokenClaims> {
    if (!params.codeVerifier || params.codeVerifier.length < 43) {
      throw new IdentityError({
        code: "INVALID_PKCE",
        status: 400,
        message: "Missing or invalid PKCE code_verifier.",
      });
    }
    const claims = this.codeToClaims.get(params.code);
    if (!claims) {
      throw new IdentityError({
        code: "INVALID_OIDC_CODE",
        status: 401,
        message: "Authorization code not recognized.",
      });
    }
    this.codeToClaims.delete(params.code);
    return claims;
  }
}

/**
 * Injectable mock DNS TXT & TLS verifier for custom domain tests (AF-037).
 */
export class MockDnsTxtVerifier implements DnsTxtVerifier {
  readonly txtRecords = new Map<string, string[]>();
  readonly httpsReadyHosts = new Set<string>();

  setTxtRecords(recordName: string, values: string[]): void {
    this.txtRecords.set(recordName.toLowerCase(), [...values]);
  }

  setHttpsReady(hostname: string, ready: boolean): void {
    if (ready) {
      this.httpsReadyHosts.add(hostname.toLowerCase());
    } else {
      this.httpsReadyHosts.delete(hostname.toLowerCase());
    }
  }

  async lookupTxtRecords(recordName: string): Promise<string[]> {
    return this.txtRecords.get(recordName.toLowerCase()) ?? [];
  }

  async checkHttpsReady(hostname: string): Promise<boolean> {
    return this.httpsReadyHosts.has(hostname.toLowerCase());
  }
}
