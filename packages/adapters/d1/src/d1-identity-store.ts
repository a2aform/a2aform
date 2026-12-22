import type { D1Database } from "./d1-client.ts";
import type {
  AccessTokenRecord,
  AgentGrantRecord,
  AuditEventRecord,
  AuthorizationCodeRecord,
  FormRoleRecord,
  IdentityLinkRecord,
  IdentityStore,
  OAuthScope,
  OidcProviderConfig,
  OidcTransactionRecord,
  PrincipalKind,
  PrincipalRecord,
  SessionRecord,
  TenantHostRecord,
  TenantRecord,
} from "../../identity/src/types.ts";

/**
 * D1-backed IdentityStore for G02 (multi-tenant hosts, principals, sessions, OIDC, OAuth grants & tokens).
 * Workers-native: uses only D1Database structural binding.
 */
export class D1IdentityStore implements IdentityStore {
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  async getTenant(tenantId: string): Promise<TenantRecord | null> {
    const row = await this.#db
      .prepare("SELECT tenant_id, display_name, enabled, policy_json FROM tenants WHERE tenant_id = ?1")
      .bind(tenantId)
      .first<{ tenant_id: string; display_name: string; enabled: number; policy_json: string }>();
    if (!row) return null;
    let policy: TenantRecord["policy"] = {};
    try {
      policy = JSON.parse(row.policy_json || "{}") as TenantRecord["policy"];
    } catch {
      policy = {};
    }
    return {
      tenantId: row.tenant_id,
      displayName: row.display_name,
      enabled: row.enabled === 1,
      policy,
    };
  }

  async getHost(hostname: string): Promise<TenantHostRecord | null> {
    const normalized = hostname.trim().toLowerCase().split(":")[0] ?? hostname.trim().toLowerCase();
    const row = await this.#db
      .prepare(
        "SELECT hostname, tenant_id, state, verification_token, verified_at, https_enabled FROM tenant_hosts WHERE hostname = ?1",
      )
      .bind(normalized)
      .first<{
        hostname: string;
        tenant_id: string;
        state: TenantHostRecord["state"];
        verification_token: string | null;
        verified_at: number | null;
        https_enabled: number;
      }>();
    if (!row) return null;
    return {
      hostname: row.hostname,
      tenantId: row.tenant_id,
      state: row.state,
      verificationToken: row.verification_token ?? undefined,
      verifiedAt: row.verified_at,
      httpsEnabled: row.https_enabled === 1,
    };
  }

  async putHost(record: TenantHostRecord): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO tenant_hosts (hostname, tenant_id, state, verification_token, verified_at, https_enabled)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(hostname) DO UPDATE SET
           tenant_id = excluded.tenant_id,
           state = excluded.state,
           verification_token = excluded.verification_token,
           verified_at = excluded.verified_at,
           https_enabled = excluded.https_enabled`,
      )
      .bind(
        record.hostname.toLowerCase(),
        record.tenantId,
        record.state,
        record.verificationToken ?? null,
        record.verifiedAt ?? null,
        record.httpsEnabled ? 1 : 0,
      )
      .run();
  }

  async getPrincipal(tenantId: string, principalId: string): Promise<PrincipalRecord | null> {
    const row = await this.#db
      .prepare("SELECT tenant_id, principal_id, kind, disabled_at FROM principals WHERE tenant_id = ?1 AND principal_id = ?2")
      .bind(tenantId, principalId)
      .first<{ tenant_id: string; principal_id: string; kind: PrincipalKind; disabled_at: number | null }>();
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      principalId: row.principal_id,
      kind: row.kind ?? "USER",
      disabledAt: row.disabled_at,
    };
  }

  async putPrincipal(record: PrincipalRecord): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO principals (tenant_id, principal_id, kind, disabled_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(tenant_id, principal_id) DO UPDATE SET
           kind = excluded.kind,
           disabled_at = excluded.disabled_at`,
      )
      .bind(record.tenantId, record.principalId, record.kind, record.disabledAt ?? null)
      .run();
  }

  async getIdentityLink(tenantId: string, issuer: string, subject: string): Promise<IdentityLinkRecord | null> {
    const row = await this.#db
      .prepare("SELECT tenant_id, issuer, subject, principal_id FROM identity_links WHERE tenant_id = ?1 AND issuer = ?2 AND subject = ?3")
      .bind(tenantId, issuer, subject)
      .first<{ tenant_id: string; issuer: string; subject: string; principal_id: string }>();
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      issuer: row.issuer,
      subject: row.subject,
      principalId: row.principal_id,
    };
  }

  async putIdentityLink(record: IdentityLinkRecord): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO identity_links (tenant_id, issuer, subject, principal_id)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(tenant_id, issuer, subject) DO UPDATE SET principal_id = excluded.principal_id`,
      )
      .bind(record.tenantId, record.issuer, record.subject, record.principalId)
      .run();
  }

  async listPrincipalFormRoles(tenantId: string, principalId: string, formId?: string): Promise<FormRoleRecord[]> {
    const res = formId
      ? await this.#db
          .prepare("SELECT tenant_id, form_id, principal_id, role FROM form_roles WHERE tenant_id = ?1 AND principal_id = ?2 AND form_id = ?3")
          .bind(tenantId, principalId, formId)
          .all<{ tenant_id: string; form_id: string; principal_id: string; role: FormRoleRecord["role"] }>()
      : await this.#db
          .prepare("SELECT tenant_id, form_id, principal_id, role FROM form_roles WHERE tenant_id = ?1 AND principal_id = ?2")
          .bind(tenantId, principalId)
          .all<{ tenant_id: string; form_id: string; principal_id: string; role: FormRoleRecord["role"] }>();
    return (res.results ?? []).map((r) => ({
      tenantId: r.tenant_id,
      formId: r.form_id,
      principalId: r.principal_id,
      role: r.role,
    }));
  }

  async getSession(sessionId: string): Promise<SessionRecord | null> {
    const row = await this.#db
      .prepare(
        `SELECT session_id, tenant_id, principal_id, kind, csrf_token_hash, created_at, expires_at, revoked_at, rotated_from, anonymous_form_slug
         FROM sessions WHERE session_id = ?1`,
      )
      .bind(sessionId)
      .first<{
        session_id: string;
        tenant_id: string;
        principal_id: string;
        kind: "USER" | "ANONYMOUS";
        csrf_token_hash: string;
        created_at: number;
        expires_at: number;
        revoked_at: number | null;
        rotated_from: string | null;
        anonymous_form_slug: string | null;
      }>();
    if (!row) return null;
    return {
      sessionId: row.session_id,
      tenantId: row.tenant_id,
      principalId: row.principal_id,
      kind: row.kind ?? "USER",
      csrfToken: row.csrf_token_hash,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      rotatedFrom: row.rotated_from,
      anonymousFormSlug: row.anonymous_form_slug,
    };
  }

  async putSession(record: SessionRecord): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO sessions (tenant_id, session_id, principal_id, csrf_token_hash, auth_level, kind, created_at, expires_at, revoked_at, rotated_from, anonymous_form_slug)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(tenant_id, session_id) DO UPDATE SET
           csrf_token_hash = excluded.csrf_token_hash,
           expires_at = excluded.expires_at,
           revoked_at = excluded.revoked_at,
           rotated_from = excluded.rotated_from`,
      )
      .bind(
        record.tenantId,
        record.sessionId,
        record.principalId,
        record.csrfToken,
        record.kind === "ANONYMOUS" ? "anonymous" : "standard",
        record.kind,
        record.createdAt,
        record.expiresAt,
        record.revokedAt ?? null,
        record.rotatedFrom ?? null,
        record.anonymousFormSlug ?? null,
      )
      .run();
  }

  async revokeSession(tenantId: string, sessionId: string, revokedAt: number): Promise<void> {
    await this.#db
      .prepare("UPDATE sessions SET revoked_at = ?3 WHERE tenant_id = ?1 AND session_id = ?2 AND revoked_at IS NULL")
      .bind(tenantId, sessionId, revokedAt)
      .run();
  }

  async revokeAllPrincipalSessions(tenantId: string, principalId: string, revokedAt: number): Promise<void> {
    await this.#db
      .prepare("UPDATE sessions SET revoked_at = ?3 WHERE tenant_id = ?1 AND principal_id = ?2 AND revoked_at IS NULL")
      .bind(tenantId, principalId, revokedAt)
      .run();
  }

  async getOidcProvider(tenantId: string): Promise<OidcProviderConfig | null> {
    const row = await this.#db
      .prepare(
        "SELECT tenant_id, issuer, client_id, authorization_endpoint, token_endpoint, redirect_uri, enabled FROM oidc_providers WHERE tenant_id = ?1",
      )
      .bind(tenantId)
      .first<{
        tenant_id: string;
        issuer: string;
        client_id: string;
        authorization_endpoint: string;
        token_endpoint: string;
        redirect_uri: string;
        enabled: number;
      }>();
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      issuer: row.issuer,
      clientId: row.client_id,
      authorizationEndpoint: row.authorization_endpoint,
      tokenEndpoint: row.token_endpoint,
      redirectUri: row.redirect_uri,
      enabled: row.enabled === 1,
    };
  }

  async getOidcTransaction(state: string): Promise<OidcTransactionRecord | null> {
    const row = await this.#db
      .prepare(
        "SELECT state, tenant_id, nonce, code_verifier, return_to, created_at, expires_at, consumed_at FROM oidc_transactions WHERE state = ?1",
      )
      .bind(state)
      .first<{
        state: string;
        tenant_id: string;
        nonce: string;
        code_verifier: string;
        return_to: string;
        created_at: number;
        expires_at: number;
        consumed_at: number | null;
      }>();
    if (!row) return null;
    return {
      state: row.state,
      tenantId: row.tenant_id,
      nonce: row.nonce,
      codeVerifier: row.code_verifier,
      returnTo: row.return_to,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      consumedAt: row.consumed_at,
    };
  }

  async putOidcTransaction(record: OidcTransactionRecord): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO oidc_transactions (state, tenant_id, nonce, code_verifier, return_to, created_at, expires_at, consumed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(state) DO UPDATE SET consumed_at = excluded.consumed_at`,
      )
      .bind(
        record.state,
        record.tenantId,
        record.nonce,
        record.codeVerifier,
        record.returnTo,
        record.createdAt,
        record.expiresAt,
        record.consumedAt ?? null,
      )
      .run();
  }

  async getAuthCode(code: string): Promise<AuthorizationCodeRecord | null> {
    const row = await this.#db
      .prepare(
        `SELECT code, tenant_id, applicant_id, client_id, form_id, form_slug, scopes_json, allowed_fields_json,
                code_challenge, redirect_uri, created_at, expires_at, consumed_at
         FROM oauth_authorization_codes WHERE code = ?1`,
      )
      .bind(code)
      .first<{
        code: string;
        tenant_id: string;
        applicant_id: string;
        client_id: string;
        form_id: string;
        form_slug: string;
        scopes_json: string;
        allowed_fields_json: string | null;
        code_challenge: string;
        redirect_uri: string;
        created_at: number;
        expires_at: number;
        consumed_at: number | null;
      }>();
    if (!row) return null;
    return {
      code: row.code,
      tenantId: row.tenant_id,
      applicantId: row.applicant_id,
      clientId: row.client_id,
      formId: row.form_id,
      formSlug: row.form_slug,
      scopes: JSON.parse(row.scopes_json) as OAuthScope[],
      allowedFields: row.allowed_fields_json ? (JSON.parse(row.allowed_fields_json) as string[]) : null,
      codeChallenge: row.code_challenge,
      redirectUri: row.redirect_uri,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      consumedAt: row.consumed_at,
    };
  }

  async putAuthCode(record: AuthorizationCodeRecord): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO oauth_authorization_codes
         (code, tenant_id, applicant_id, client_id, form_id, form_slug, scopes_json, allowed_fields_json, code_challenge, redirect_uri, created_at, expires_at, consumed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
         ON CONFLICT(code) DO UPDATE SET consumed_at = excluded.consumed_at`,
      )
      .bind(
        record.code,
        record.tenantId,
        record.applicantId,
        record.clientId,
        record.formId,
        record.formSlug,
        JSON.stringify(record.scopes),
        record.allowedFields ? JSON.stringify(record.allowedFields) : null,
        record.codeChallenge,
        record.redirectUri,
        record.createdAt,
        record.expiresAt,
        record.consumedAt ?? null,
      )
      .run();
  }

  private mapGrantRow(row: {
    tenant_id: string;
    grant_id: string;
    client_id: string;
    applicant_id: string;
    form_id: string;
    slug?: string | null;
    scope_json: string;
    expires_at: number;
    revoked_at: number | null;
  }): AgentGrantRecord {
    const parsed = JSON.parse(row.scope_json) as
      | OAuthScope[]
      | { scopes: OAuthScope[]; formSlug?: string; allowedFields?: string[] | null; createdAt?: number };
    const scopes = Array.isArray(parsed) ? parsed : parsed.scopes ?? [];
    const formSlug = (!Array.isArray(parsed) && parsed.formSlug) || row.slug || row.form_id;
    const allowedFields = !Array.isArray(parsed) ? parsed.allowedFields ?? null : null;
    const createdAt = (!Array.isArray(parsed) && parsed.createdAt) || 0;
    return {
      tenantId: row.tenant_id,
      grantId: row.grant_id,
      clientId: row.client_id,
      applicantId: row.applicant_id,
      formId: row.form_id,
      formSlug,
      scopes,
      allowedFields,
      createdAt,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
    };
  }

  async getGrant(tenantId: string, grantId: string): Promise<AgentGrantRecord | null> {
    const row = await this.#db
      .prepare(
        `SELECT g.tenant_id, g.grant_id, g.client_id, g.applicant_id, g.form_id, f.slug, g.scope_json, g.expires_at, g.revoked_at
         FROM agent_grants g
         LEFT JOIN forms f ON f.tenant_id = g.tenant_id AND f.form_id = g.form_id
         WHERE g.tenant_id = ?1 AND g.grant_id = ?2`,
      )
      .bind(tenantId, grantId)
      .first<{
        tenant_id: string;
        grant_id: string;
        client_id: string;
        applicant_id: string;
        form_id: string;
        slug: string | null;
        scope_json: string;
        expires_at: number;
        revoked_at: number | null;
      }>();
    return row ? this.mapGrantRow(row) : null;
  }

  async listApplicantGrants(tenantId: string, applicantId: string): Promise<AgentGrantRecord[]> {
    const res = await this.#db
      .prepare(
        `SELECT g.tenant_id, g.grant_id, g.client_id, g.applicant_id, g.form_id, f.slug, g.scope_json, g.expires_at, g.revoked_at
         FROM agent_grants g
         LEFT JOIN forms f ON f.tenant_id = g.tenant_id AND f.form_id = g.form_id
         WHERE g.tenant_id = ?1 AND g.applicant_id = ?2`,
      )
      .bind(tenantId, applicantId)
      .all<{
        tenant_id: string;
        grant_id: string;
        client_id: string;
        applicant_id: string;
        form_id: string;
        slug: string | null;
        scope_json: string;
        expires_at: number;
        revoked_at: number | null;
      }>();
    return (res.results ?? []).map((r) => this.mapGrantRow(r));
  }

  async putGrant(record: AgentGrantRecord): Promise<void> {
    const scopeJson = JSON.stringify({
      scopes: record.scopes,
      formSlug: record.formSlug,
      allowedFields: record.allowedFields ?? null,
      createdAt: record.createdAt,
    });
    await this.#db
      .prepare(
        `INSERT INTO agent_grants (tenant_id, grant_id, client_id, applicant_id, form_id, scope_json, expires_at, revoked_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(tenant_id, grant_id) DO UPDATE SET
           scope_json = excluded.scope_json,
           expires_at = excluded.expires_at,
           revoked_at = excluded.revoked_at`,
      )
      .bind(
        record.tenantId,
        record.grantId,
        record.clientId,
        record.applicantId,
        record.formId,
        scopeJson,
        record.expiresAt,
        record.revokedAt ?? null,
      )
      .run();
  }

  async revokeGrant(tenantId: string, grantId: string, revokedAt: number): Promise<void> {
    await this.#db
      .prepare("UPDATE agent_grants SET revoked_at = ?3 WHERE tenant_id = ?1 AND grant_id = ?2 AND revoked_at IS NULL")
      .bind(tenantId, grantId, revokedAt)
      .run();
  }

  async getAccessToken(tokenHash: string): Promise<AccessTokenRecord | null> {
    const row = await this.#db
      .prepare("SELECT token_hash, tenant_id, grant_id, expires_at, revoked_at FROM oauth_access_tokens WHERE token_hash = ?1")
      .bind(tokenHash)
      .first<{
        token_hash: string;
        tenant_id: string;
        grant_id: string;
        expires_at: number;
        revoked_at: number | null;
      }>();
    if (!row) return null;
    return {
      tokenHash: row.token_hash,
      tenantId: row.tenant_id,
      grantId: row.grant_id,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
    };
  }

  async putAccessToken(record: AccessTokenRecord): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO oauth_access_tokens (token_hash, tenant_id, grant_id, expires_at, revoked_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(token_hash) DO UPDATE SET revoked_at = excluded.revoked_at`,
      )
      .bind(record.tokenHash, record.tenantId, record.grantId, record.expiresAt, record.revokedAt ?? null)
      .run();
  }

  async revokeGrantTokens(tenantId: string, grantId: string, revokedAt: number): Promise<void> {
    await this.#db
      .prepare("UPDATE oauth_access_tokens SET revoked_at = ?3 WHERE tenant_id = ?1 AND grant_id = ?2 AND revoked_at IS NULL")
      .bind(tenantId, grantId, revokedAt)
      .run();
  }

  async appendAuditEvent(event: AuditEventRecord): Promise<void> {
    try {
      await this.#db
        .prepare(
          `INSERT INTO config_audit_events (tenant_id, event_id, actor_id, resource_kind, resource_id, action, detail_json, request_id, occurred_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
        )
        .bind(
          event.tenantId,
          event.eventId,
          event.actorId,
          event.caseId ? "case" : "identity",
          event.caseId ?? event.actorId,
          event.action,
          JSON.stringify({
            channel: event.channel,
            outcome: event.outcome,
            reasonCode: event.reasonCode,
            routeTemplate: event.routeTemplate,
            statusCode: event.statusCode,
          }),
          event.requestId,
          Math.floor(event.occurredAt / 1000),
        )
        .run();
    } catch {
      // Non-fatal if actorId is an unauthenticated anonymous principal not yet in principals table
    }
  }
}
