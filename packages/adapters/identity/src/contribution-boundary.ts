import type {
  ContributionKind,
  ContributionOutboundPreview,
  FormDefinitionSpec,
  FormFieldSpec,
  TemplateLicense,
} from "../../../contracts/src/catalog.ts";
import {
  IdentityError,
  defaultClock,
  defaultIdGenerator,
  type Channel,
  type Clock,
  type IdGenerator,
} from "./types.ts";
import { generateRandomToken, sha256Base64Url } from "./pkce-oidc.ts";
import { isLoopbackHostname } from "./remote-oidc-verifier.ts";
import { classifyFieldSensitivity, isSensitiveCategory } from "./redaction.ts";
import type { Role } from "./models.ts";

export const CONTRIBUTION_TOKEN_SCOPES = [
  "contribution.create",
  "contribution.update",
  "contribution.withdraw",
  "contribution.status",
] as const;
export type ContributionTokenScope = (typeof CONTRIBUTION_TOKEN_SCOPES)[number];

const CONTRIBUTION_SCOPE_SET = new Set<string>(CONTRIBUTION_TOKEN_SCOPES);

const FORBIDDEN_OUTBOUND_KEYS = new Set<string>([
  "tenantId",
  "organizationId",
  "tenantSecret",
  "dbUrl",
  "databaseUrl",
  "connectionString",
  "d1Token",
  "cloudflareApiToken",
  "sessionId",
  "sessionCookie",
  "cookie",
  "csrfToken",
  "accessToken",
  "refreshToken",
  "idToken",
  "password",
  "passwordHash",
  "applicantId",
  "caseId",
  "answers",
  "formAnswers",
  "submissionValues",
  "receipts",
  "attachments",
  "submissionFiles",
  "internalAdminUrl",
  "internalWebhookUrl",
  "privateNotes",
  "reviewerNotes",
]);

const FORBIDDEN_CREDENTIAL_VALUE_PATTERNS: readonly RegExp[] = [
  /__Host-a2aform(?:-[a-z0-9_-]+)?=/i,
  /a2aform_local_session=/i,
  /\ba2a_at_[A-Za-z0-9_-]+\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /\b(?:postgres|mysql|mongodb|redis|sqlite):\/\/[^\s]+/i,
  /https?:\/\/[^/\s]+\.r2\.cloudflarestorage\.com\S*/i,
  /\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/,
  /\b\d{3}-\d{2}-\d{4}\b/,
];

export interface SanitizedOutboundContributionPreview extends ContributionOutboundPreview {
  previewDigest: string;
}

function stripDefinitionFieldDefaults(
  field: FormFieldSpec,
  strippedKeys: string[],
  prefix = "",
): FormFieldSpec {
  const path = prefix ? `${prefix}.${field.key}` : field.key;
  const out: FormFieldSpec = {
    key: field.key,
    type: field.type,
    label: structuredClone(field.label),
    required: field.required,
    ...(field.help !== undefined ? { help: structuredClone(field.help) } : {}),
    ...(field.placeholder !== undefined ? { placeholder: structuredClone(field.placeholder) } : {}),
    ...(field.readOnly !== undefined ? { readOnly: field.readOnly } : {}),
    ...(field.webOnly !== undefined ? { webOnly: field.webOnly } : {}),
    ...(field.aiAssistAllowed !== undefined ? { aiAssistAllowed: field.aiAssistAllowed } : {}),
    ...(field.sensitivity !== undefined ? { sensitivity: field.sensitivity } : {}),
    ...(field.sectionId !== undefined ? { sectionId: field.sectionId } : {}),
    ...(field.options !== undefined ? { options: structuredClone(field.options) } : {}),
    ...(field.currencyCode !== undefined ? { currencyCode: field.currencyCode } : {}),
    ...(field.precision !== undefined ? { precision: field.precision } : {}),
    ...(field.minItems !== undefined ? { minItems: field.minItems } : {}),
    ...(field.maxItems !== undefined ? { maxItems: field.maxItems } : {}),
    ...(field.calculationExpr !== undefined ? { calculationExpr: structuredClone(field.calculationExpr) } : {}),
  };

  if (field.defaultValue !== undefined) {
    strippedKeys.push(`blankDefinition.fields.${path}.defaultValue`);
  }
  if (field.children) {
    out.children = field.children.map((child) => stripDefinitionFieldDefaults(child, strippedKeys, path));
  }
  return out;
}

function assertCleanSerializedContent(value: unknown, requestId?: string): void {
  const serialized = JSON.stringify(value);
  for (const pattern of FORBIDDEN_CREDENTIAL_VALUE_PATTERNS) {
    if (pattern.test(serialized)) {
      throw new IdentityError({
        code: "UNSAFE_OUTBOUND_CONTENT",
        status: 422,
        message: "Outbound contribution contains forbidden local credentials, tokens, or personal data.",
        requestId,
      });
    }
  }
}

export interface BuildOutboundPreviewInput {
  actorChannel: Channel;
  isTrustedWebSession: boolean;
  actorRoles: readonly Role[];
  isOrganizationOwnedTemplate: boolean;
  targetServiceOrigin: string;
  allowLocalhostTarget?: boolean;
  kind: ContributionKind;
  rawPayload: Record<string, unknown> & {
    title: string;
    purpose: string;
    jurisdiction: string;
    language: string;
    category: string;
    attribution?: string;
    originalPublisher?: string;
    sourceUrl?: string;
    applicableYear?: number;
    license: TemplateLicense;
    versionNotes?: string;
    blankDefinition?: FormDefinitionSpec;
  };
  requestId?: string;
}

/**
 * EX-08: Builds a strictly whitelisted outbound contribution preview.
 * - Blocks AI agents from initiating contributions.
 * - Requires org export permission (TENANT_ADMIN or FORM_MANAGER) for organization-owned templates.
 * - Strips all private/tenant/credential/answer keys and field defaultValues.
 * - Rejects any embedded local session cookies, DB credentials, tokens, or PII patterns.
 */
export async function buildSanitizedContributionPreview(
  input: BuildOutboundPreviewInput,
): Promise<SanitizedOutboundContributionPreview> {
  if (input.actorChannel !== "WEB" || !input.isTrustedWebSession) {
    throw new IdentityError({
      code: "AGENT_CONTRIBUTION_FORBIDDEN",
      status: 403,
      message: "Only an authenticated user in a trusted web session can prepare a template contribution.",
      requestId: input.requestId,
    });
  }

  if (
    input.isOrganizationOwnedTemplate &&
    !input.actorRoles.includes("TENANT_ADMIN") &&
    !input.actorRoles.includes("FORM_MANAGER")
  ) {
    throw new IdentityError({
      code: "TEMPLATE_EXPORT_FORBIDDEN",
      status: 403,
      message: "Organization export permission (TENANT_ADMIN or FORM_MANAGER) is required to contribute an organization template.",
      requestId: input.requestId,
    });
  }

  let targetUrl: URL;
  try {
    targetUrl = new URL(input.targetServiceOrigin);
  } catch {
    throw new IdentityError({
      code: "INVALID_TARGET_ORIGIN",
      status: 400,
      message: "Contribution target service origin is invalid.",
      requestId: input.requestId,
    });
  }
  if (
    targetUrl.protocol !== "https:" &&
    !(input.allowLocalhostTarget && isLoopbackHostname(targetUrl.hostname))
  ) {
    throw new IdentityError({
      code: "HTTPS_REQUIRED",
      status: 400,
      message: "Contribution target service must use HTTPS.",
      requestId: input.requestId,
    });
  }

  const strippedPrivateKeys: string[] = [];
  const allowedTopKeys = new Set([
    "title",
    "purpose",
    "jurisdiction",
    "language",
    "category",
    "attribution",
    "originalPublisher",
    "sourceUrl",
    "applicableYear",
    "license",
    "versionNotes",
    "blankDefinition",
  ]);

  for (const key of Object.keys(input.rawPayload)) {
    if (!allowedTopKeys.has(key)) {
      strippedPrivateKeys.push(key);
    } else if (FORBIDDEN_OUTBOUND_KEYS.has(key) || isSensitiveCategory(classifyFieldSensitivity(key))) {
      strippedPrivateKeys.push(key);
    }
  }

  let sanitizedDef: FormDefinitionSpec | undefined;
  if (input.rawPayload.blankDefinition) {
    const def = input.rawPayload.blankDefinition;
    sanitizedDef = {
      schemaVersion: def.schemaVersion,
      slug: def.slug,
      title: structuredClone(def.title),
      ...(def.description !== undefined ? { description: structuredClone(def.description) } : {}),
      jurisdiction: def.jurisdiction,
      category: def.category,
      ...(def.applicableYear !== undefined ? { applicableYear: def.applicableYear } : {}),
      sourceLocale: def.sourceLocale,
      supportedLocales: [...def.supportedLocales],
      defaultLocale: def.defaultLocale,
      sections: structuredClone(def.sections),
      fields: def.fields.map((f) => stripDefinitionFieldDefaults(f, strippedPrivateKeys)),
      visibilityRules: structuredClone(def.visibilityRules),
      requirementRules: structuredClone(def.requirementRules),
      validationRules: structuredClone(def.validationRules),
      attachmentRequirements: structuredClone(def.attachmentRequirements),
    };
  }

  const publicFields: ContributionOutboundPreview["publicFields"] = {
    title: input.rawPayload.title.trim(),
    purpose: input.rawPayload.purpose.trim(),
    jurisdiction: input.rawPayload.jurisdiction.trim(),
    language: input.rawPayload.language.trim(),
    category: input.rawPayload.category.trim(),
    ...(input.rawPayload.attribution ? { attribution: input.rawPayload.attribution.trim() } : {}),
    ...(input.rawPayload.originalPublisher ? { originalPublisher: input.rawPayload.originalPublisher.trim() } : {}),
    ...(input.rawPayload.sourceUrl ? { sourceUrl: input.rawPayload.sourceUrl.trim() } : {}),
    ...(input.rawPayload.applicableYear !== undefined ? { applicableYear: input.rawPayload.applicableYear } : {}),
    license: {
      ...structuredClone(input.rawPayload.license),
      // Invariant: community contributions NEVER carry official intake authorization
      officialIntakeAuthorized: false,
    },
    ...(input.rawPayload.versionNotes ? { versionNotes: input.rawPayload.versionNotes.trim() } : {}),
  };

  assertCleanSerializedContent({ publicFields, blankDefinition: sanitizedDef }, input.requestId);

  const corePreview: ContributionOutboundPreview = {
    targetServiceOrigin: targetUrl.origin,
    kind: input.kind,
    publicFields,
    ...(sanitizedDef ? { blankDefinition: sanitizedDef } : {}),
    strippedPrivateKeys: [...new Set(strippedPrivateKeys)].sort(),
    containsPersonalData: false,
  };

  const previewDigest = `sha256:${await sha256Base64Url(JSON.stringify(corePreview))}`;
  return {
    ...corePreview,
    previewDigest,
  };
}

export interface OutboundContributionTokenRecord {
  tokenId: string;
  tokenHash: string;
  contributorId: string;
  sourceInstanceOrigin: string;
  targetCatalogOrigin: string;
  scopes: readonly ContributionTokenScope[];
  boundPreviewDigest?: string;
  issuedAt: string;
  expiresAt: string;
  revokedAt?: string | null;
}

export interface OutboundContributionTokenStore {
  put(record: OutboundContributionTokenRecord): Promise<void>;
  getByHash(tokenHash: string): Promise<OutboundContributionTokenRecord | null>;
  getById(tokenId: string): Promise<OutboundContributionTokenRecord | null>;
  revoke(tokenId: string, revokedAtIso: string): Promise<void>;
}

export class InMemoryOutboundContributionTokenStore implements OutboundContributionTokenStore {
  readonly byId = new Map<string, OutboundContributionTokenRecord>();
  readonly byHash = new Map<string, OutboundContributionTokenRecord>();

  async put(record: OutboundContributionTokenRecord): Promise<void> {
    const cloned = structuredClone(record);
    this.byId.set(cloned.tokenId, cloned);
    this.byHash.set(cloned.tokenHash, cloned);
  }

  async getByHash(tokenHash: string): Promise<OutboundContributionTokenRecord | null> {
    const rec = this.byHash.get(tokenHash);
    return rec ? structuredClone(rec) : null;
  }

  async getById(tokenId: string): Promise<OutboundContributionTokenRecord | null> {
    const rec = this.byId.get(tokenId);
    return rec ? structuredClone(rec) : null;
  }

  async revoke(tokenId: string, revokedAtIso: string): Promise<void> {
    const rec = this.byId.get(tokenId);
    if (rec && !rec.revokedAt) {
      const updated = { ...rec, revokedAt: revokedAtIso };
      this.byId.set(tokenId, updated);
      this.byHash.set(rec.tokenHash, updated);
    }
  }
}

export interface ContributionTokenServiceOptions {
  store?: OutboundContributionTokenStore;
  clock?: Clock;
  idGenerator?: IdGenerator;
  defaultTtlMs?: number;
  maxTtlMs?: number;
}

/**
 * Manages short-lived, audience-bound, least-privilege outbound tokens (`a2a_ctb_*`) for
 * self-hosted instances contributing to SaaS Catalog without forwarding local sessions,
 * cookies, DB credentials, or internal tenant records.
 */
export class ContributionTokenService {
  readonly store: OutboundContributionTokenStore;
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;
  private readonly defaultTtlMs: number;
  private readonly maxTtlMs: number;

  constructor(options: ContributionTokenServiceOptions = {}) {
    this.store = options.store ?? new InMemoryOutboundContributionTokenStore();
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.defaultTtlMs = options.defaultTtlMs ?? 15 * 60 * 1000;
    this.maxTtlMs = options.maxTtlMs ?? 30 * 60 * 1000;
  }

  async issueOutboundToken(params: {
    contributorId: string;
    isTrustedWebSession: boolean;
    channel: Channel;
    sourceInstanceOrigin: string;
    targetCatalogOrigin: string;
    scopes: readonly ContributionTokenScope[];
    userConfirmedOutbound: boolean;
    boundPreviewDigest?: string;
    ttlMs?: number;
    allowLocalhostTarget?: boolean;
    requestId?: string;
  }): Promise<{ token: string; record: OutboundContributionTokenRecord }> {
    if (params.channel !== "WEB" || !params.isTrustedWebSession) {
      throw new IdentityError({
        code: "AGENT_CONTRIBUTION_FORBIDDEN",
        status: 403,
        message: "Outbound contribution tokens can only be authorized from the user's trusted web session.",
        requestId: params.requestId,
      });
    }
    if (params.userConfirmedOutbound !== true) {
      throw new IdentityError({
        code: "OUTBOUND_CONFIRMATION_REQUIRED",
        status: 403,
        message: "Explicit user outbound confirmation is required before minting a contribution token.",
        requestId: params.requestId,
      });
    }
    if (!params.scopes.length || params.scopes.some((s) => !CONTRIBUTION_SCOPE_SET.has(s))) {
      throw new IdentityError({
        code: "INVALID_SCOPE",
        status: 400,
        message: "Outbound contribution token scopes must be minimal contribution scopes only.",
        requestId: params.requestId,
      });
    }

    let targetUrl: URL;
    try {
      targetUrl = new URL(params.targetCatalogOrigin);
    } catch {
      throw new IdentityError({
        code: "INVALID_TARGET_ORIGIN",
        status: 400,
        message: "Target catalog origin is invalid.",
        requestId: params.requestId,
      });
    }
    if (
      targetUrl.protocol !== "https:" &&
      !(params.allowLocalhostTarget && isLoopbackHostname(targetUrl.hostname))
    ) {
      throw new IdentityError({
        code: "HTTPS_REQUIRED",
        status: 400,
        message: "Target catalog origin must use HTTPS.",
        requestId: params.requestId,
      });
    }

    const now = this.clock();
    const ttlMs = Math.min(Math.max(60_000, params.ttlMs ?? this.defaultTtlMs), this.maxTtlMs);
    const rawToken = `a2a_ctb_${generateRandomToken(32)}`;
    const tokenHash = await sha256Base64Url(rawToken);
    const record: OutboundContributionTokenRecord = {
      tokenId: this.idGenerator("ctok"),
      tokenHash,
      contributorId: params.contributorId,
      sourceInstanceOrigin: params.sourceInstanceOrigin,
      targetCatalogOrigin: targetUrl.origin,
      scopes: [...new Set(params.scopes)],
      ...(params.boundPreviewDigest ? { boundPreviewDigest: params.boundPreviewDigest } : {}),
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      revokedAt: null,
    };
    await this.store.put(record);
    return { token: rawToken, record };
  }

  async verifyOutboundToken(params: {
    rawToken: string;
    expectedTargetOrigin: string;
    requiredScope: ContributionTokenScope;
    requestId?: string;
  }): Promise<OutboundContributionTokenRecord> {
    // Strictly reject local session cookies, OIDC JWTs, or agent OAuth tokens
    if (!params.rawToken || !params.rawToken.startsWith("a2a_ctb_") || params.rawToken.includes(".")) {
      throw new IdentityError({
        code: "INVALID_CONTRIBUTION_TOKEN",
        status: 401,
        message: "Valid short-lived contribution token is required.",
        requestId: params.requestId,
      });
    }

    const tokenHash = await sha256Base64Url(params.rawToken);
    const record = await this.store.getByHash(tokenHash);
    if (!record) {
      throw new IdentityError({
        code: "INVALID_CONTRIBUTION_TOKEN",
        status: 401,
        message: "Contribution token is unknown.",
        requestId: params.requestId,
      });
    }
    if (record.revokedAt) {
      throw new IdentityError({
        code: "CONTRIBUTION_TOKEN_REVOKED",
        status: 401,
        message: "Contribution token has been revoked.",
        requestId: params.requestId,
      });
    }
    if (Date.parse(record.expiresAt) <= this.clock()) {
      throw new IdentityError({
        code: "CONTRIBUTION_TOKEN_EXPIRED",
        status: 401,
        message: "Contribution token has expired.",
        requestId: params.requestId,
      });
    }
    if (record.targetCatalogOrigin !== params.expectedTargetOrigin) {
      throw new IdentityError({
        code: "CONTRIBUTION_TOKEN_AUDIENCE_MISMATCH",
        status: 403,
        message: "Contribution token is bound to a different target catalog.",
        requestId: params.requestId,
      });
    }
    if (!record.scopes.includes(params.requiredScope)) {
      throw new IdentityError({
        code: "INSUFFICIENT_SCOPE",
        status: 403,
        message: `Contribution token lacks required scope "${params.requiredScope}".`,
        requestId: params.requestId,
      });
    }
    return record;
  }

  async revokeOutboundToken(params: {
    tokenId: string;
    actorContributorId: string;
    isTrustedWebSession: boolean;
    requestId?: string;
  }): Promise<{ tokenId: string; revokedAt: string }> {
    if (!params.isTrustedWebSession) {
      throw new IdentityError({
        code: "WEB_SESSION_REQUIRED",
        status: 403,
        message: "Trusted web session is required to revoke an outbound contribution token.",
        requestId: params.requestId,
      });
    }
    const rec = await this.store.getById(params.tokenId);
    if (!rec || rec.contributorId !== params.actorContributorId) {
      throw new IdentityError({
        code: "NOT_FOUND",
        status: 404,
        message: "Outbound contribution token not found.",
        requestId: params.requestId,
      });
    }
    const revokedAt = rec.revokedAt ?? new Date(this.clock()).toISOString();
    await this.store.revoke(rec.tokenId, revokedAt);
    return { tokenId: rec.tokenId, revokedAt };
  }
}

/**
 * Guard asserting that an outbound self-hosted -> SaaS contribution HTTP request
 * NEVER forwards local session cookies, DB credentials, tenant secrets, or forbidden private keys.
 */
export function assertSafeOutboundContributionRequest(
  request: Pick<Request, "headers">,
  payload: Record<string, unknown>,
  requestId?: string,
): void {
  const cookieHeader = request.headers.get("cookie");
  if (cookieHeader && cookieHeader.trim().length > 0) {
    throw new IdentityError({
      code: "UNSAFE_OUTBOUND_CONTENT",
      status: 422,
      message: "Local session cookies must never be forwarded to the remote contribution service.",
      requestId,
    });
  }
  for (const forbiddenHeader of ["x-tenant-secret", "x-db-url", "x-csrf-token", "x-local-session"]) {
    if (request.headers.get(forbiddenHeader)) {
      throw new IdentityError({
        code: "UNSAFE_OUTBOUND_CONTENT",
        status: 422,
        message: `Forbidden internal header "${forbiddenHeader}" cannot be sent outbound.`,
        requestId,
      });
    }
  }
  for (const key of Object.keys(payload)) {
    if (FORBIDDEN_OUTBOUND_KEYS.has(key)) {
      throw new IdentityError({
        code: "UNSAFE_OUTBOUND_CONTENT",
        status: 422,
        message: `Forbidden private field "${key}" cannot be uploaded in a public contribution.`,
        requestId,
        key,
      });
    }
  }
  assertCleanSerializedContent(payload, requestId);
}

export interface OutboundSendResult {
  sent: boolean;
  requestsSent: number;
  status?: number;
  body?: unknown;
}

/**
 * Client-side/instance-side outbound contribution sender guaranteeing:
 * - Canceling the preview sends ZERO network requests.
 * - Sending uses `credentials: "omit"` (no local cookies), Bearer short-lived `a2a_ctb_*` token,
 *   and passes assertSafeOutboundContributionRequest before any fetch occurs.
 */
export async function sendConfirmedOutboundContribution(params: {
  preview: SanitizedOutboundContributionPreview;
  userConfirmed: boolean;
  outboundToken?: string;
  idempotencyKey: string;
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
  requestId?: string;
}): Promise<OutboundSendResult> {
  if (!params.userConfirmed) {
    return { sent: false, requestsSent: 0 };
  }
  if (!params.outboundToken || !params.outboundToken.startsWith("a2a_ctb_")) {
    throw new IdentityError({
      code: "INVALID_CONTRIBUTION_TOKEN",
      status: 401,
      message: "Short-lived outbound contribution token is required.",
      requestId: params.requestId,
    });
  }

  const bodyPayload: Record<string, unknown> = {
    kind: params.preview.kind,
    confirmedOutbound: true,
    ...params.preview.publicFields,
    ...(params.preview.blankDefinition ? { blankDefinition: params.preview.blankDefinition } : {}),
  };

  const url = `${params.preview.targetServiceOrigin}/api/v1/contributions`;
  const init: RequestInit = {
    method: "POST",
    credentials: "omit",
    redirect: "manual",
    headers: {
      "content-type": "application/json; charset=utf-8",
      accept: "application/json",
      authorization: `Bearer ${params.outboundToken}`,
      "idempotency-key": params.idempotencyKey,
    },
    body: JSON.stringify(bodyPayload),
  };

  const probeReq = new Request(url, init);
  assertSafeOutboundContributionRequest(probeReq, bodyPayload, params.requestId);

  const doFetch = params.fetcher ?? ((input, i) => fetch(input, i));
  const res = await doFetch(url, init);
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return {
    sent: true,
    requestsSent: 1,
    status: res.status,
    body: parsed,
  };
}
