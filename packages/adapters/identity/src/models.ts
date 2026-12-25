import {
  CATALOG_PERMISSIONS,
  EXTENDED_ROLES,
  RESOURCE_BOUNDARY_KINDS,
  SENSITIVE_FIELD_CATEGORIES,
  type A2AIdDescriptor,
  type AgentDelegationGrant,
  type CatalogPermission,
  type ContributionKind,
  type ContributionOutboundPreview,
  type ExtendedRole,
  type FormDefinitionSpec,
  type ResourceBoundaryKind,
  type SensitiveFieldCategory,
  type TemplateLicense,
} from "../../../contracts/src/catalog.ts";
import {
  IdentityError,
  defaultClock,
  defaultIdGenerator,
  type Channel,
  type Clock,
  type IdGenerator,
  type Locale,
} from "./types.ts";
import { generateRandomToken } from "./pkce-oidc.ts";

export {
  CATALOG_PERMISSIONS,
  EXTENDED_ROLES,
  RESOURCE_BOUNDARY_KINDS,
  SENSITIVE_FIELD_CATEGORIES,
};
export type {
  A2AIdDescriptor,
  AgentDelegationGrant,
  CatalogPermission,
  ContributionKind,
  ContributionOutboundPreview,
  ExtendedRole,
  FormDefinitionSpec,
  ResourceBoundaryKind,
  SensitiveFieldCategory,
  TemplateLicense,
};

/** Alias exported as the frozen G02 unified RBAC role union (13 roles). */
export type Role = ExtendedRole;

/** Alias exported as the frozen G02 unified resource-level permission union (25 permissions). */
export type Permission = CatalogPermission;

/** Explicit actor classification across personal, enterprise, moderation, AI, and self-hosted domains. */
export const ACTOR_SUBTYPES = [
  "personal_user",
  "enterprise_employee",
  "enterprise_admin",
  "template_author",
  "contributor",
  "content_reviewer",
  "intake_organization",
  "intake_staff",
  "personal_ai_agent",
  "enterprise_ai_agent",
  "third_party_service",
  "self_hosted_server",
] as const;
export type ActorSubtype = (typeof ACTOR_SUBTYPES)[number];

export const AUTH_METHODS = [
  "oidc",
  "oauth2_pkce",
  "enterprise_sso",
  "magic_link",
  "passkey_webauthn",
  "local_dev",
  "self_hosted_idp",
  "anonymous_browser",
  "a2a_proof",
  "outbound_contribution_token",
] as const;
export type AuthMethod = (typeof AUTH_METHODS)[number];

export interface UserIdentity {
  kind: "USER";
  userId: string;
  /** Primary global or tenant-local handle; never used alone to auto-merge accounts across issuers. */
  displayLabel: string;
  actorSubtypes: readonly ActorSubtype[];
  /** Verified external OIDC/SSO issuer + subject bindings; never merged solely by email. */
  externalBindings: readonly {
    issuer: string;
    subject: string;
    tenantId?: string;
    verifiedAt: string;
  }[];
  /** Optional resolvable A2A identifier; never acts as a login credential or data grant. */
  a2aId?: string;
  disabledAt?: string | null;
  createdAt: string;
}

export interface OrganizationIdentity {
  kind: "ORGANIZATION";
  organizationId: string;
  tenantId: string;
  displayName: string;
  actorSubtype: "intake_organization" | "self_hosted_server";
  verifiedDomains: readonly string[];
  /** Official intake authority requires explicit tenant verification, never inferred from template reuse. */
  officialIntakeEnabled: boolean;
  a2aId?: string;
  disabledAt?: string | null;
  createdAt: string;
}

export interface AgentIdentity {
  kind: "AGENT";
  agentId: string;
  a2aId: string;
  displayName: string;
  actorSubtype: "personal_ai_agent" | "enterprise_ai_agent";
  ownerOrganizationId?: string;
  ownerUserId?: string;
  clientId?: string;
  verificationMethod?: string;
  /** Invariant: an agent identity alone never holds implicit user data access or submission authority. */
  requiresExplicitDelegation: true;
  createdAt: string;
}

export interface ServiceIdentity {
  kind: "SERVICE";
  serviceId: string;
  a2aId?: string;
  displayName: string;
  actorSubtype: "third_party_service" | "self_hosted_server";
  origin: string;
  tenantId?: string;
  allowedAudiences: readonly string[];
  createdAt: string;
}

export interface TenantIdentity {
  kind: "TENANT";
  tenantId: string;
  organizationId: string;
  displayName: string;
  deploymentMode: "saas" | "self_hosted_online" | "self_hosted_offline";
  verifiedHosts: readonly string[];
  isolationNamespace: string;
  enabled: boolean;
  allowAnonymousLowRiskForms: boolean;
  allowedOidcIssuers: readonly string[];
}

export interface Membership {
  membershipId: string;
  userId: string;
  organizationId: string;
  tenantId: string;
  roles: readonly Role[];
  actorSubtypes: readonly ActorSubtype[];
  status: "ACTIVE" | "SUSPENDED" | "REVOKED";
  grantedAt: string;
  updatedAt: string;
  revokedAt?: string | null;
}

export interface Session {
  sessionId: string;
  userId: string;
  activeTenantId: string;
  activeOrganizationId: string;
  membershipId?: string | null;
  kind: "USER" | "ANONYMOUS";
  authMethod: AuthMethod;
  isTrustedWebSession: boolean;
  roles: readonly Role[];
  csrfToken: string;
  /** Strictly tenant-scoped cache namespace derived from activeTenantId + sessionId. */
  cacheNamespace: string;
  anonymousFormSlug?: string | null;
  rotatedFrom?: string | null;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string | null;
}

export interface Consent {
  consentId: string;
  consentVersion: string;
  subject: string;
  tenantId: string;
  granteeId: string;
  granteeKind: "AGENT" | "SERVICE" | "CATALOG_CONTRIBUTION";
  resource: string;
  purpose: string;
  allowedActions: readonly Permission[];
  allowedFields: readonly string[];
  grantedViaChannel: "WEB";
  grantedAt: string;
  expiresAt?: string | null;
  revokedAt?: string | null;
}

export interface Delegation extends AgentDelegationGrant {
  consentId: string;
  agentSubtype: "personal_ai_agent" | "enterprise_ai_agent";
  /** Explicit human-readable purpose shown on user consent screen. */
  purpose?: string;
  /** Invariant: formal submission and confirmation are never delegable. */
  allowsFormalSubmit: false;
  allowsSigning: false;
}

export interface AuthorizationGrant {
  grantId: string;
  grantKind: "agent_delegation" | "outbound_contribution" | "oauth_pkce" | "service_token";
  subject: string;
  granteeId: string;
  tenantId: string;
  audience: string;
  resource: string;
  permissions: readonly Permission[];
  allowedFields?: readonly string[] | null;
  consentId?: string;
  consentVersion?: string;
  issuedAt: string;
  expiresAt: string;
  revokedAt?: string | null;
}

export interface ConfirmationFieldSummaryItem {
  key: string;
  label: string;
  /** Sanitized/masked display value shown to the user on the confirmation summary; never logged verbatim. */
  displayValue: string;
  sensitivity: SensitiveFieldCategory;
}

export interface ConfirmationAttachmentSummaryItem {
  key: string;
  attachmentId: string;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  sha256: string;
}

export interface ConfirmationChallenge {
  challengeId: string;
  tenantId: string;
  userId: string;
  recipientOrganization: string;
  formName: string;
  templateId: string;
  templateVersion: string;
  applicationId: string;
  applicationVersion: number;
  fieldsSummary: readonly ConfirmationFieldSummaryItem[];
  fieldsDigest: string;
  attachmentsSummary: readonly ConfirmationAttachmentSummaryItem[];
  attachmentsDigest: string;
  dataPurpose: string;
  importantDeclarations: readonly string[];
  /** Canonical SHA-256 digest binding recipient, form, versions, fields, attachments, purpose, declarations, and user. */
  payloadDigest: string;
  status: "OPEN" | "CONFIRMED" | "INVALIDATED" | "EXPIRED" | "REVOKED";
  issuedAt: string;
  expiresAt: string;
  confirmedAt?: string | null;
  invalidatedAt?: string | null;
  invalidationReason?: string | null;
  consumedIdempotencyKey?: string | null;
  receiptId?: string | null;
}

export interface AuditEvent {
  eventId: string;
  tenantId: string;
  activeOrganizationId?: string;
  actorId: string;
  actorKind: "USER" | "ANONYMOUS" | "AGENT" | "SERVICE" | "SYSTEM";
  channel: Channel;
  action: string;
  permission?: Permission;
  resourceBoundaryKind?: ResourceBoundaryKind;
  resourceId?: string;
  outcome: "ALLOW" | "DENY" | "ERROR";
  reasonCode?: string;
  statusCode?: number;
  routeTemplate?: string;
  sensitivityCategories?: readonly SensitiveFieldCategory[];
  /** Always sanitized before persistence: never contains raw tokens, cookies, IDs, cards, answers, or file bytes. */
  details?: Record<string, unknown>;
  requestId: string;
  occurredAt: string;
  locale?: Locale;
}

export interface MultiOrgSwitchResult {
  previousSessionId: string;
  previousTenantId: string;
  session: Session;
  organization: OrganizationIdentity;
  membership: Membership;
  invalidatedCacheNamespaces: readonly string[];
}

export interface MultiOrgDirectory {
  getUser(userId: string): Promise<UserIdentity | null>;
  putUser(user: UserIdentity): Promise<void>;
  getOrganization(organizationId: string): Promise<OrganizationIdentity | null>;
  getOrganizationByTenant(tenantId: string): Promise<OrganizationIdentity | null>;
  putOrganization(org: OrganizationIdentity): Promise<void>;
  getTenantIdentity(tenantId: string): Promise<TenantIdentity | null>;
  putTenantIdentity(tenant: TenantIdentity): Promise<void>;
  listUserMemberships(userId: string): Promise<Membership[]>;
  getMembership(userId: string, tenantId: string): Promise<Membership | null>;
  putMembership(membership: Membership): Promise<void>;
  getRichSession(sessionId: string): Promise<Session | null>;
  putRichSession(session: Session): Promise<void>;
  revokeRichSession(sessionId: string, revokedAtIso: string): Promise<void>;
}

export class InMemoryMultiOrgDirectory implements MultiOrgDirectory {
  readonly users = new Map<string, UserIdentity>();
  readonly organizations = new Map<string, OrganizationIdentity>();
  readonly tenants = new Map<string, TenantIdentity>();
  readonly memberships = new Map<string, Membership>();
  readonly sessions = new Map<string, Session>();

  private membershipKey(userId: string, tenantId: string): string {
    return `${userId}::${tenantId}`;
  }

  async getUser(userId: string): Promise<UserIdentity | null> {
    return this.users.get(userId) ?? null;
  }

  async putUser(user: UserIdentity): Promise<void> {
    this.users.set(user.userId, structuredClone(user));
  }

  async getOrganization(organizationId: string): Promise<OrganizationIdentity | null> {
    return this.organizations.get(organizationId) ?? null;
  }

  async getOrganizationByTenant(tenantId: string): Promise<OrganizationIdentity | null> {
    for (const org of this.organizations.values()) {
      if (org.tenantId === tenantId) return structuredClone(org);
    }
    return null;
  }

  async putOrganization(org: OrganizationIdentity): Promise<void> {
    this.organizations.set(org.organizationId, structuredClone(org));
  }

  async getTenantIdentity(tenantId: string): Promise<TenantIdentity | null> {
    return this.tenants.get(tenantId) ?? null;
  }

  async putTenantIdentity(tenant: TenantIdentity): Promise<void> {
    this.tenants.set(tenant.tenantId, structuredClone(tenant));
  }

  async listUserMemberships(userId: string): Promise<Membership[]> {
    const out: Membership[] = [];
    for (const m of this.memberships.values()) {
      if (m.userId === userId) out.push(structuredClone(m));
    }
    return out;
  }

  async getMembership(userId: string, tenantId: string): Promise<Membership | null> {
    const m = this.memberships.get(this.membershipKey(userId, tenantId));
    return m ? structuredClone(m) : null;
  }

  async putMembership(membership: Membership): Promise<void> {
    this.memberships.set(
      this.membershipKey(membership.userId, membership.tenantId),
      structuredClone(membership),
    );
  }

  async getRichSession(sessionId: string): Promise<Session | null> {
    const s = this.sessions.get(sessionId);
    return s ? structuredClone(s) : null;
  }

  async putRichSession(session: Session): Promise<void> {
    this.sessions.set(session.sessionId, structuredClone(session));
  }

  async revokeRichSession(sessionId: string, revokedAtIso: string): Promise<void> {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      this.sessions.set(sessionId, { ...existing, revokedAt: revokedAtIso });
    }
  }
}

export interface OrganizationContextSwitcherOptions {
  directory: MultiOrgDirectory;
  clock?: Clock;
  idGenerator?: IdGenerator;
  sessionTtlMs?: number;
  onInvalidateCache?: (tenantId: string, userId: string, cacheNamespace: string) => void;
  onAudit?: (event: AuditEvent) => Promise<void> | void;
}

/**
 * Manages multi-organization sessions for a single UserIdentity.
 * Switching active organization strictly isolates session credentials, effective roles/permissions,
 * cache namespaces, and tenant data scope so zero privileges or cached records carry across orgs.
 */
export class OrganizationContextSwitcher {
  private readonly directory: MultiOrgDirectory;
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;
  private readonly sessionTtlMs: number;
  private readonly onInvalidateCache?: (tenantId: string, userId: string, cacheNamespace: string) => void;
  private readonly onAudit?: (event: AuditEvent) => Promise<void> | void;

  constructor(options: OrganizationContextSwitcherOptions) {
    this.directory = options.directory;
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.sessionTtlMs = options.sessionTtlMs ?? 8 * 60 * 60 * 1000;
    this.onInvalidateCache = options.onInvalidateCache;
    this.onAudit = options.onAudit;
  }

  async createOrganizationSession(params: {
    userId: string;
    tenantId: string;
    authMethod: AuthMethod;
    isTrustedWebSession?: boolean;
    previousSessionId?: string | null;
    requestId?: string;
  }): Promise<Session> {
    const now = this.clock();
    const nowIso = new Date(now).toISOString();
    const user = await this.directory.getUser(params.userId);
    if (!user || user.disabledAt != null) {
      throw new IdentityError({
        code: "PRINCIPAL_DISABLED",
        status: 403,
        message: "User account is disabled or unknown.",
        requestId: params.requestId,
      });
    }

    const tenant = await this.directory.getTenantIdentity(params.tenantId);
    if (!tenant || !tenant.enabled) {
      throw new IdentityError({
        code: "TENANT_UNAVAILABLE",
        status: 403,
        message: "Target organization is disabled or unavailable.",
        requestId: params.requestId,
      });
    }

    const org = await this.directory.getOrganizationByTenant(params.tenantId);
    if (!org || org.disabledAt != null) {
      throw new IdentityError({
        code: "ORGANIZATION_UNAVAILABLE",
        status: 403,
        message: "Target organization is unavailable.",
        requestId: params.requestId,
      });
    }

    const membership = await this.directory.getMembership(params.userId, params.tenantId);
    if (!membership || membership.status !== "ACTIVE" || membership.revokedAt != null) {
      throw new IdentityError({
        code: "MEMBERSHIP_REQUIRED",
        status: 403,
        message: "Active membership in the target organization is required.",
        requestId: params.requestId,
      });
    }

    if (params.previousSessionId) {
      await this.directory.revokeRichSession(params.previousSessionId, nowIso);
    }

    const sessionId = generateRandomToken(32);
    const session: Session = {
      sessionId,
      userId: user.userId,
      activeTenantId: tenant.tenantId,
      activeOrganizationId: org.organizationId,
      membershipId: membership.membershipId,
      kind: "USER",
      authMethod: params.authMethod,
      isTrustedWebSession: params.isTrustedWebSession ?? true,
      roles: [...membership.roles],
      csrfToken: generateRandomToken(24),
      cacheNamespace: `${tenant.isolationNamespace}:${tenant.tenantId}:${user.userId}:${sessionId.slice(0, 12)}`,
      anonymousFormSlug: null,
      rotatedFrom: params.previousSessionId ?? null,
      createdAt: nowIso,
      expiresAt: new Date(now + this.sessionTtlMs).toISOString(),
      revokedAt: null,
    };

    await this.directory.putRichSession(session);
    return session;
  }

  async validateOrganizationSession(
    sessionId: string,
    expectedTenantId: string,
  ): Promise<Session | null> {
    const session = await this.directory.getRichSession(sessionId);
    if (!session) return null;
    if (session.activeTenantId !== expectedTenantId) return null;
    if (session.revokedAt != null) return null;
    if (Date.parse(session.expiresAt) <= this.clock()) return null;

    const user = await this.directory.getUser(session.userId);
    if (!user || user.disabledAt != null) return null;

    const tenant = await this.directory.getTenantIdentity(expectedTenantId);
    if (!tenant || !tenant.enabled) return null;

    const membership = await this.directory.getMembership(session.userId, expectedTenantId);
    if (!membership || membership.status !== "ACTIVE" || membership.revokedAt != null) {
      return null;
    }

    // Always re-hydrate effective roles strictly from the active tenant membership (never stale session state).
    return {
      ...session,
      roles: [...membership.roles],
    };
  }

  async switchActiveOrganization(params: {
    currentSessionId: string;
    currentTenantId: string;
    targetTenantId: string;
    requestId?: string;
  }): Promise<MultiOrgSwitchResult> {
    const requestId = params.requestId ?? this.idGenerator("req");
    const current = await this.validateOrganizationSession(
      params.currentSessionId,
      params.currentTenantId,
    );
    if (!current || !current.isTrustedWebSession) {
      throw new IdentityError({
        code: "WEB_SESSION_REQUIRED",
        status: 401,
        message: "A valid trusted web session is required to switch organizations.",
        requestId,
      });
    }

    const nowIso = new Date(this.clock()).toISOString();
    const targetOrg = await this.directory.getOrganizationByTenant(params.targetTenantId);
    const targetMembership = await this.directory.getMembership(current.userId, params.targetTenantId);
    if (!targetOrg || targetOrg.disabledAt != null || !targetMembership || targetMembership.status !== "ACTIVE") {
      if (this.onAudit) {
        await this.onAudit({
          eventId: this.idGenerator("evt"),
          tenantId: current.activeTenantId,
          activeOrganizationId: current.activeOrganizationId,
          actorId: current.userId,
          actorKind: "USER",
          channel: "WEB",
          action: "organization.switch",
          outcome: "DENY",
          reasonCode: "MEMBERSHIP_REQUIRED",
          statusCode: 403,
          requestId,
          occurredAt: nowIso,
        });
      }
      throw new IdentityError({
        code: "MEMBERSHIP_REQUIRED",
        status: 403,
        message: "You do not hold an active membership in the target organization.",
        requestId,
      });
    }

    // Revoke previous org session immediately and clear previous org cache scope
    await this.directory.revokeRichSession(current.sessionId, nowIso);
    this.onInvalidateCache?.(current.activeTenantId, current.userId, current.cacheNamespace);

    const nextSession = await this.createOrganizationSession({
      userId: current.userId,
      tenantId: params.targetTenantId,
      authMethod: current.authMethod,
      isTrustedWebSession: true,
      previousSessionId: current.sessionId,
      requestId,
    });

    if (this.onAudit) {
      await this.onAudit({
        eventId: this.idGenerator("evt"),
        tenantId: nextSession.activeTenantId,
        activeOrganizationId: nextSession.activeOrganizationId,
        actorId: current.userId,
        actorKind: "USER",
        channel: "WEB",
        action: "organization.switch",
        outcome: "ALLOW",
        statusCode: 200,
        details: {
          fromTenantId: current.activeTenantId,
          toTenantId: nextSession.activeTenantId,
          rotatedSession: true,
        },
        requestId,
        occurredAt: nowIso,
      });
    }

    return {
      previousSessionId: current.sessionId,
      previousTenantId: current.activeTenantId,
      session: nextSession,
      organization: targetOrg,
      membership: targetMembership,
      invalidatedCacheNamespaces: [current.cacheNamespace],
    };
  }
}
