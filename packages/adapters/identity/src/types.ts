export type Locale = "zh-CN" | "en" | "ja" | "es";

export const SUPPORTED_LOCALES: readonly Locale[] = ["zh-CN", "en", "ja", "es"] as const;

export type Channel = "WEB" | "MCP" | "A2A" | "JOB";

export type PrincipalKind = "USER" | "ANONYMOUS" | "SYSTEM";

export type FormVisibility = "PUBLIC" | "PRIVATE";

export type FormAuthRequirement = "public" | "organization" | "anonymous";

export type FormRole = "ADMIN" | "EDITOR" | "REVIEWER" | "SPECIALIST";

export const OAUTH_SCOPES = [
  "form.read",
  "case.read",
  "case.write",
  "attachment.write",
  "case.check",
  "confirmation.request",
] as const;

export type OAuthScope = (typeof OAUTH_SCOPES)[number];

export type Action =
  | "openForm"
  | "getManifest"
  | "listMyCases"
  | "createCase"
  | "getCase"
  | "updateCase"
  | "putAttachment"
  | "precheckCase"
  | "requestConfirmation"
  | "openConfirmation"
  | "approveAndSubmit"
  | "requestCorrection"
  | "acceptCase"
  | "withdrawCase"
  | "revokeGrant"
  | "listMyGrants"
  | "adminFormWrite"
  | "adminFormPublish"
  | "staffInbox"
  | "staffReadSubmission"
  | "staffReadFile"
  | "applicantReadFile"
  | "staffAssign"
  | "specialistResolveException"
  | "healthz"
  | "readyz";

export type HostState = "PENDING" | "ACTIVE" | "DISABLED";

export interface TenantRecord {
  tenantId: string;
  displayName: string;
  enabled: boolean;
  policy: {
    allowAnonymousForms?: boolean;
    allowedOidcIssuers?: string[];
  };
}

export interface TenantHostRecord {
  hostname: string;
  tenantId: string;
  state: HostState;
  verificationToken?: string;
  verifiedAt?: number | null;
  httpsEnabled: boolean;
}

export interface PrincipalRecord {
  tenantId: string;
  principalId: string;
  kind: PrincipalKind;
  disabledAt?: number | null;
}

export interface IdentityLinkRecord {
  tenantId: string;
  issuer: string;
  subject: string;
  principalId: string;
}

export interface FormRoleRecord {
  tenantId: string;
  formId: string;
  principalId: string;
  role: FormRole;
}

export interface FormAccessPolicy {
  tenantId: string;
  formId: string;
  slug: string;
  visibility: FormVisibility;
  auth: FormAuthRequirement;
  enabled: boolean;
  capabilities: {
    web: boolean;
    mcp: boolean;
    a2a: boolean;
  };
  /** For PRIVATE forms: explicit applicant principal IDs allowed to access (in addition to form roles). */
  allowedPrincipalIds?: readonly string[];
}

export interface SessionRecord {
  sessionId: string;
  tenantId: string;
  principalId: string;
  kind: "USER" | "ANONYMOUS";
  csrfToken: string;
  createdAt: number;
  expiresAt: number;
  revokedAt?: number | null;
  rotatedFrom?: string | null;
  anonymousFormSlug?: string | null;
}

export interface AgentGrantRecord {
  tenantId: string;
  grantId: string;
  clientId: string;
  applicantId: string;
  formId: string;
  formSlug: string;
  scopes: readonly OAuthScope[];
  /** Optional field-level allowlist; null/undefined means all non-webOnly fields of the form. */
  allowedFields?: readonly string[] | null;
  createdAt: number;
  expiresAt: number;
  revokedAt?: number | null;
}

export interface AccessTokenRecord {
  tokenHash: string;
  tenantId: string;
  grantId: string;
  expiresAt: number;
  revokedAt?: number | null;
}

export interface ResolvedPrincipal {
  principalId: string;
  kind: PrincipalKind;
  isAuthenticated: boolean;
  isTrustedWebSession: boolean;
  sessionId?: string;
  anonymousFormSlug?: string | null;
  roles: readonly FormRole[];
}

export interface ResolvedContext {
  tenantId: string;
  hostname: string;
  principal: ResolvedPrincipal | null;
  channel: Channel;
  scopes: readonly OAuthScope[];
  grantId?: string;
  clientId?: string;
  grantFormId?: string;
  grantFormSlug?: string;
  allowedFields?: readonly string[] | null;
  locale: Locale;
  requestId: string;
}

export type Clock = () => number;
export type IdGenerator = (prefix: string) => string;

export const defaultClock: Clock = () => Date.now();

export const defaultIdGenerator: IdGenerator = (prefix: string) => {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${hex}`;
};

export interface ErrorPayload {
  code: string;
  message: string;
  requestId: string;
  key?: string;
}

export class IdentityError extends Error {
  readonly code: string;
  readonly status: number;
  readonly requestId: string;
  readonly key?: string;

  constructor(params: {
    code: string;
    status: number;
    message: string;
    requestId?: string;
    key?: string;
  }) {
    super(params.message);
    this.name = "IdentityError";
    this.code = params.code;
    this.status = params.status;
    this.requestId = params.requestId ?? defaultIdGenerator("req");
    this.key = params.key;
  }

  toPayload(): ErrorPayload {
    const out: ErrorPayload = {
      code: this.code,
      message: this.message,
      requestId: this.requestId,
    };
    if (this.key !== undefined) {
      out.key = this.key;
    }
    return out;
  }
}

export interface OidcProviderConfig {
  tenantId: string;
  issuer: string;
  clientId: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  redirectUri: string;
  enabled: boolean;
}

export interface OidcTransactionRecord {
  state: string;
  tenantId: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  createdAt: number;
  expiresAt: number;
  consumedAt?: number | null;
}

export interface AuthorizationCodeRecord {
  code: string;
  tenantId: string;
  applicantId: string;
  clientId: string;
  formId: string;
  formSlug: string;
  scopes: readonly OAuthScope[];
  allowedFields?: readonly string[] | null;
  codeChallenge: string;
  redirectUri: string;
  createdAt: number;
  expiresAt: number;
  consumedAt?: number | null;
}

export interface AuditEventRecord {
  tenantId: string;
  eventId: string;
  caseId?: string;
  version?: number;
  actorId: string;
  channel: Channel;
  action: string;
  outcome: "ALLOW" | "DENY" | "ERROR";
  reasonCode?: string;
  routeTemplate?: string;
  statusCode?: number;
  requestId: string;
  occurredAt: number;
}

export interface IdentityStore {
  getTenant(tenantId: string): Promise<TenantRecord | null>;
  getHost(hostname: string): Promise<TenantHostRecord | null>;
  putHost(record: TenantHostRecord): Promise<void>;

  getPrincipal(tenantId: string, principalId: string): Promise<PrincipalRecord | null>;
  putPrincipal(record: PrincipalRecord): Promise<void>;

  getIdentityLink(tenantId: string, issuer: string, subject: string): Promise<IdentityLinkRecord | null>;
  putIdentityLink(record: IdentityLinkRecord): Promise<void>;

  listPrincipalFormRoles(tenantId: string, principalId: string, formId?: string): Promise<FormRoleRecord[]>;

  getSession(sessionId: string): Promise<SessionRecord | null>;
  putSession(record: SessionRecord): Promise<void>;
  revokeSession(tenantId: string, sessionId: string, revokedAt: number): Promise<void>;
  revokeAllPrincipalSessions(tenantId: string, principalId: string, revokedAt: number): Promise<void>;

  getOidcProvider(tenantId: string): Promise<OidcProviderConfig | null>;
  getOidcTransaction(state: string): Promise<OidcTransactionRecord | null>;
  putOidcTransaction(record: OidcTransactionRecord): Promise<void>;

  getAuthCode(code: string): Promise<AuthorizationCodeRecord | null>;
  putAuthCode(record: AuthorizationCodeRecord): Promise<void>;

  getGrant(tenantId: string, grantId: string): Promise<AgentGrantRecord | null>;
  listApplicantGrants(tenantId: string, applicantId: string): Promise<AgentGrantRecord[]>;
  putGrant(record: AgentGrantRecord): Promise<void>;
  revokeGrant(tenantId: string, grantId: string, revokedAt: number): Promise<void>;

  getAccessToken(tokenHash: string): Promise<AccessTokenRecord | null>;
  putAccessToken(record: AccessTokenRecord): Promise<void>;
  revokeGrantTokens(tenantId: string, grantId: string, revokedAt: number): Promise<void>;

  appendAuditEvent(event: AuditEventRecord): Promise<void>;
}
