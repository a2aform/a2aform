import {
  IdentityError,
  defaultClock,
  defaultIdGenerator,
  type Clock,
  type IdGenerator,
} from "./types.ts";
import type {
  Consent,
  Delegation,
  Permission,
  ResourceBoundaryKind,
} from "./models.ts";
import type { FormManifestShape } from "./field-filter.ts";

/**
 * Minimum-privilege actions that a user MAY explicitly delegate to an AI agent.
 */
export const DELEGATABLE_AGENT_PERMISSIONS: readonly Permission[] = [
  "catalog.read",
  "form.read",
  "draft.read",
  "draft.write",
  "attachment.upload",
  "submission.prepare",
  "submission.status",
] as const;

const DELEGATABLE_SET = new Set<Permission>(DELEGATABLE_AGENT_PERMISSIONS);

/**
 * Actions HARD-FORBIDDEN for AI agents by default — cannot be granted even if requested.
 */
export const FORBIDDEN_DELEGATION_PERMISSIONS: readonly Permission[] = [
  "submission.confirm",
  "submission.submit",
  "submission.amend",
  "submission.review",
  "contribution.create",
  "contribution.update",
  "contribution.withdraw",
  "contribution.review",
  "template.publish",
  "template.export",
  "organization.manage",
  "audit.read",
  "attachment.read",
] as const;

const FORBIDDEN_DELEGATION_SET = new Set<Permission>(FORBIDDEN_DELEGATION_PERMISSIONS);

/**
 * Explicit high-risk agent operations that are ALWAYS blocked regardless of grant state.
 */
export const FORBIDDEN_AGENT_OPERATIONS = [
  "formal_submit",
  "sign_declaration",
  "read_full_user_profile",
  "auto_publish_template",
  "auto_contribute_template",
  "convert_simulation_to_formal",
] as const;
export type ForbiddenAgentOperation = (typeof FORBIDDEN_AGENT_OPERATIONS)[number];

export interface DelegationStore {
  putConsent(consent: Consent): Promise<void>;
  getConsent(consentId: string): Promise<Consent | null>;
  putDelegation(delegation: Delegation): Promise<void>;
  getDelegation(grantId: string): Promise<Delegation | null>;
  listSubjectDelegations(tenantId: string, subject: string): Promise<Delegation[]>;
  revokeDelegation(grantId: string, revokedAtIso: string): Promise<void>;
}

export class InMemoryDelegationStore implements DelegationStore {
  readonly consents = new Map<string, Consent>();
  readonly delegations = new Map<string, Delegation>();

  async putConsent(consent: Consent): Promise<void> {
    this.consents.set(consent.consentId, structuredClone(consent));
  }

  async getConsent(consentId: string): Promise<Consent | null> {
    const c = this.consents.get(consentId);
    return c ? structuredClone(c) : null;
  }

  async putDelegation(delegation: Delegation): Promise<void> {
    this.delegations.set(delegation.grantId, structuredClone(delegation));
  }

  async getDelegation(grantId: string): Promise<Delegation | null> {
    const d = this.delegations.get(grantId);
    return d ? structuredClone(d) : null;
  }

  async listSubjectDelegations(tenantId: string, subject: string): Promise<Delegation[]> {
    const out: Delegation[] = [];
    for (const d of this.delegations.values()) {
      if (d.tenant === tenantId && d.subject === subject) {
        out.push(structuredClone(d));
      }
    }
    return out;
  }

  async revokeDelegation(grantId: string, revokedAtIso: string): Promise<void> {
    const existing = this.delegations.get(grantId);
    if (existing && !existing.revokedAt) {
      this.delegations.set(grantId, { ...existing, revokedAt: revokedAtIso });
    }
  }
}

const SCOPED_RESOURCE_RE = /^(form|draft|case|simulation):[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

export function validateDelegationActions(
  actions: readonly Permission[],
  requestId?: string,
): Permission[] {
  if (actions.length === 0) {
    throw new IdentityError({
      code: "INVALID_DELEGATION_SCOPE",
      status: 400,
      message: "At least one delegatable action is required.",
      requestId,
    });
  }
  const unique: Permission[] = [];
  for (const action of actions) {
    if (action === "submission.submit") {
      throw new IdentityError({
        code: "AGENT_FORMAL_SUBMIT_FORBIDDEN",
        status: 403,
        message: "AI agents are forbidden from performing formal submission.",
        requestId,
      });
    }
    if (action === "submission.confirm" || action === "submission.amend") {
      throw new IdentityError({
        code: "AGENT_CONFIRMATION_FORBIDDEN",
        status: 403,
        message: "AI agents cannot confirm or sign declarations on the user's behalf.",
        requestId,
      });
    }
    if (
      action === "contribution.create" ||
      action === "contribution.update" ||
      action === "contribution.withdraw" ||
      action === "contribution.review" ||
      action === "template.publish" ||
      action === "template.export"
    ) {
      throw new IdentityError({
        code: "AGENT_CONTRIBUTION_FORBIDDEN",
        status: 403,
        message: "AI agents cannot publish, export, or submit community template contributions.",
        requestId,
      });
    }
    if (FORBIDDEN_DELEGATION_SET.has(action) || !DELEGATABLE_SET.has(action)) {
      throw new IdentityError({
        code: "AGENT_ACTION_FORBIDDEN",
        status: 403,
        message: `Action "${action}" cannot be delegated to an AI agent.`,
        requestId,
      });
    }
    if (!unique.includes(action)) unique.push(action);
  }
  return unique;
}

export interface DelegationServiceOptions {
  store?: DelegationStore;
  clock?: Clock;
  idGenerator?: IdGenerator;
  defaultTtlMs?: number;
  maxTtlMs?: number;
}

export class DelegationService {
  readonly store: DelegationStore;
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;
  private readonly defaultTtlMs: number;
  private readonly maxTtlMs: number;

  constructor(options: DelegationServiceOptions = {}) {
    this.store = options.store ?? new InMemoryDelegationStore();
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.defaultTtlMs = options.defaultTtlMs ?? 60 * 60 * 1000;
    this.maxTtlMs = options.maxTtlMs ?? 24 * 60 * 60 * 1000;
  }

  /**
   * Issues a least-privilege, resource-bound, expiring AI delegation grant.
   * Requires the user's own trusted WEB session and records an explicit Consent version.
   */
  async issueDelegation(params: {
    subject: string;
    isTrustedWebSession: boolean;
    agent: string;
    agentSubtype?: "personal_ai_agent" | "enterprise_ai_agent";
    audience: string;
    tenant: string;
    resource: string;
    allowedActions: readonly Permission[];
    allowedFields: readonly string[];
    consentVersion: string;
    purpose?: string;
    ttlMs?: number;
    manifest?: FormManifestShape;
    requestId?: string;
  }): Promise<{ consent: Consent; delegation: Delegation }> {
    if (!params.isTrustedWebSession) {
      throw new IdentityError({
        code: "WEB_SESSION_REQUIRED",
        status: 403,
        message: "Only the user's trusted web session can grant AI agent delegation.",
        requestId: params.requestId,
      });
    }

    if (!params.subject || !params.agent || !params.audience || !params.tenant || !params.consentVersion) {
      throw new IdentityError({
        code: "INVALID_DELEGATION_REQUEST",
        status: 400,
        message: "subject, agent, audience, tenant, and consentVersion are required.",
        requestId: params.requestId,
      });
    }

    // Strictly bind to a specific form/draft/case/simulation resource; wildcards are forbidden
    if (params.resource.includes("*") || !SCOPED_RESOURCE_RE.test(params.resource)) {
      throw new IdentityError({
        code: "INVALID_DELEGATION_RESOURCE",
        status: 400,
        message: "Delegation resource must identify a specific form, draft, case, or simulation (wildcards forbidden).",
        requestId: params.requestId,
      });
    }

    const actions = validateDelegationActions(params.allowedActions, params.requestId);

    // Never allow webOnly fields inside allowedFields if manifest is supplied
    const uniqueFields = [...new Set(params.allowedFields.map((f) => f.trim()).filter(Boolean))];
    if (params.manifest) {
      const webOnlySet = new Set(params.manifest.fields.filter((f) => f.webOnly).map((f) => f.key));
      for (const f of uniqueFields) {
        if (webOnlySet.has(f)) {
          throw new IdentityError({
            code: "WEB_ONLY_FIELD_FORBIDDEN",
            status: 403,
            message: "Web-only fields cannot be delegated to an AI agent.",
            requestId: params.requestId,
            key: f,
          });
        }
      }
    }

    const now = this.clock();
    const ttlMs = Math.min(Math.max(60_000, params.ttlMs ?? this.defaultTtlMs), this.maxTtlMs);
    const issuedAt = new Date(now).toISOString();
    const expiresAt = new Date(now + ttlMs).toISOString();

    const consent: Consent = {
      consentId: this.idGenerator("cns"),
      consentVersion: params.consentVersion,
      subject: params.subject,
      tenantId: params.tenant,
      granteeId: params.agent,
      granteeKind: "AGENT",
      resource: params.resource,
      purpose: params.purpose ?? "Least-privilege AI form assistance",
      allowedActions: actions,
      allowedFields: uniqueFields,
      grantedViaChannel: "WEB",
      grantedAt: issuedAt,
      expiresAt,
      revokedAt: null,
    };
    await this.store.putConsent(consent);

    const delegation: Delegation = {
      grantId: this.idGenerator("dlg"),
      consentId: consent.consentId,
      subject: params.subject,
      agent: params.agent,
      agentSubtype: params.agentSubtype ?? "personal_ai_agent",
      audience: params.audience,
      tenant: params.tenant,
      resource: params.resource,
      allowedActions: actions,
      allowedFields: uniqueFields,
      issuedAt,
      expiresAt,
      revokedAt: undefined,
      consentVersion: params.consentVersion,
      purpose: consent.purpose,
      allowsFormalSubmit: false,
      allowsSigning: false,
    };
    await this.store.putDelegation(delegation);

    return { consent, delegation };
  }

  /**
   * Evaluates whether an AI agent call is permitted under an active Delegation grant.
   */
  async verifyDelegationAccess(params: {
    grantId: string;
    agent: string;
    audience: string;
    tenant: string;
    resource: string;
    action: Permission;
    requestedFields?: readonly string[];
    resourceBoundaryKind?: ResourceBoundaryKind;
    targetBoundaryKind?: ResourceBoundaryKind;
    manifest?: FormManifestShape;
    requestId?: string;
  }): Promise<Delegation> {
    // 1. Block simulation -> formal application conversion unconditionally
    if (
      params.resourceBoundaryKind === "simulation_practice" &&
      params.targetBoundaryKind === "formal_application"
    ) {
      throw new IdentityError({
        code: "SIMULATION_CONVERSION_FORBIDDEN",
        status: 403,
        message: "AI agents cannot convert simulation practice data into a formal application.",
        requestId: params.requestId,
      });
    }

    // 2. Hard-block non-delegable actions before even inspecting grant
    validateDelegationActions([params.action], params.requestId);

    const delegation = await this.store.getDelegation(params.grantId);
    if (!delegation) {
      throw new IdentityError({
        code: "DELEGATION_NOT_FOUND",
        status: 401,
        message: "Delegation grant was not found.",
        requestId: params.requestId,
      });
    }

    if (delegation.revokedAt) {
      throw new IdentityError({
        code: "GRANT_REVOKED",
        status: 401,
        message: "Agent delegation has been revoked.",
        requestId: params.requestId,
      });
    }

    if (Date.parse(delegation.expiresAt) <= this.clock()) {
      throw new IdentityError({
        code: "GRANT_EXPIRED",
        status: 401,
        message: "Agent delegation has expired.",
        requestId: params.requestId,
      });
    }

    if (delegation.tenant !== params.tenant) {
      throw new IdentityError({
        code: "TENANT_ISOLATION_VIOLATION",
        status: 403,
        message: "Agent delegation does not belong to this organization.",
        requestId: params.requestId,
      });
    }

    if (delegation.audience !== params.audience) {
      throw new IdentityError({
        code: "DELEGATION_AUDIENCE_MISMATCH",
        status: 403,
        message: "Agent delegation audience does not match this service.",
        requestId: params.requestId,
      });
    }

    if (delegation.agent !== params.agent) {
      throw new IdentityError({
        code: "DELEGATION_AGENT_MISMATCH",
        status: 403,
        message: "Agent identity does not match the delegation grantee.",
        requestId: params.requestId,
      });
    }

    if (delegation.resource !== params.resource) {
      throw new IdentityError({
        code: "DELEGATION_RESOURCE_MISMATCH",
        status: 403,
        message: "Agent delegation is scoped to a different form or application.",
        requestId: params.requestId,
      });
    }

    if (!delegation.allowedActions.includes(params.action)) {
      throw new IdentityError({
        code: "INSUFFICIENT_SCOPE",
        status: 403,
        message: `Agent delegation does not include action "${params.action}".`,
        requestId: params.requestId,
      });
    }

    // Field-level least privilege + webOnly guard
    if (params.requestedFields && params.requestedFields.length > 0) {
      const allowedFieldSet = new Set(delegation.allowedFields);
      const webOnlySet = params.manifest
        ? new Set(params.manifest.fields.filter((f) => f.webOnly).map((f) => f.key))
        : new Set<string>();

      for (const fieldKey of params.requestedFields) {
        if (webOnlySet.has(fieldKey)) {
          throw new IdentityError({
            code: "WEB_ONLY_FIELD_FORBIDDEN",
            status: 403,
            message: "This field can only be read or edited by the user in the browser.",
            requestId: params.requestId,
            key: fieldKey,
          });
        }
        if (!allowedFieldSet.has(fieldKey)) {
          throw new IdentityError({
            code: "FIELD_NOT_AUTHORIZED",
            status: 403,
            message: "Agent delegation is not authorized to access or upload this field.",
            requestId: params.requestId,
            key: fieldKey,
          });
        }
      }
    }

    return delegation;
  }

  /**
   * Explicitly denies prohibited agent operations (full profile read, signing, auto-submit, auto-contribute, simulation upgrade).
   */
  assertAgentOperationAllowed(
    operation: string,
    requestId?: string,
  ): void {
    if ((FORBIDDEN_AGENT_OPERATIONS as readonly string[]).includes(operation)) {
      const codeMap: Record<ForbiddenAgentOperation, string> = {
        formal_submit: "AGENT_FORMAL_SUBMIT_FORBIDDEN",
        sign_declaration: "AGENT_CONFIRMATION_FORBIDDEN",
        read_full_user_profile: "AGENT_FULL_PROFILE_FORBIDDEN",
        auto_publish_template: "AGENT_CONTRIBUTION_FORBIDDEN",
        auto_contribute_template: "AGENT_CONTRIBUTION_FORBIDDEN",
        convert_simulation_to_formal: "SIMULATION_CONVERSION_FORBIDDEN",
      };
      throw new IdentityError({
        code: codeMap[operation as ForbiddenAgentOperation],
        status: 403,
        message: `Operation "${operation}" is strictly forbidden for AI agents.`,
        requestId,
      });
    }
  }

  /**
   * Immediately revokes a delegation grant. Callable ONLY by the owning user's trusted WEB session.
   */
  async revokeDelegation(params: {
    tenantId: string;
    actorSubject: string;
    isTrustedWebSession: boolean;
    grantId: string;
    requestId?: string;
  }): Promise<{ grantId: string; revokedAt: string }> {
    if (!params.isTrustedWebSession) {
      throw new IdentityError({
        code: "WEB_SESSION_REQUIRED",
        status: 403,
        message: "Only the user's trusted web session can revoke AI delegations.",
        requestId: params.requestId,
      });
    }

    const existing = await this.store.getDelegation(params.grantId);
    if (!existing || existing.tenant !== params.tenantId || existing.subject !== params.actorSubject) {
      throw new IdentityError({
        code: "GRANT_NOT_FOUND",
        status: 404,
        message: "Delegation grant not found.",
        requestId: params.requestId,
      });
    }

    const revokedAt = existing.revokedAt ?? new Date(this.clock()).toISOString();
    await this.store.revokeDelegation(existing.grantId, revokedAt);
    return { grantId: existing.grantId, revokedAt };
  }
}
