import {
  CATALOG_PERMISSIONS,
  EXTENDED_ROLES,
  type CatalogPermission,
  type ExtendedRole,
  type ResourceBoundaryKind,
  type TemplateLicense,
} from "../../../contracts/src/catalog.ts";
import {
  IdentityError,
  defaultClock,
  defaultIdGenerator,
  type Channel,
  type Clock,
  type IdGenerator,
} from "./types.ts";
import type { AuditEvent, Delegation, Permission, Role } from "./models.ts";
import type { SecurityAuditTrail } from "./redaction.ts";
import {
  DELEGATABLE_AGENT_PERMISSIONS,
  validateDelegationActions,
} from "./delegation.ts";
import type { OutboundContributionTokenRecord } from "./contribution-boundary.ts";

/**
 * Complete 13-role RBAC baseline matrix covering all 25 frozen resource-level permissions.
 * Default-deny: any role/permission pair absent from this matrix is unconditionally denied,
 * and every allowed pair is further constrained by resource-level ABAC policies below.
 */
export const ROLE_PERMISSION_MATRIX: Readonly<Record<ExtendedRole, readonly CatalogPermission[]>> = {
  ANONYMOUS: [
    "catalog.read",
    "catalog.download",
    "form.read",
  ],
  USER: [
    "catalog.read",
    "catalog.download",
    "template.read",
    "template.clone",
    "contribution.create",
    "contribution.update",
    "contribution.withdraw",
    "form.read",
  ],
  APPLICANT: [
    "catalog.read",
    "catalog.download",
    "form.read",
    "draft.read",
    "draft.write",
    "attachment.upload",
    "attachment.read",
    "submission.prepare",
    "submission.confirm",
    "submission.submit",
    "submission.amend",
    "submission.status",
  ],
  AUTHOR: [
    "catalog.read",
    "catalog.download",
    "template.read",
    "template.create",
    "template.update",
    "template.clone",
    "template.publish",
    "template.export",
    "contribution.create",
    "contribution.update",
    "contribution.withdraw",
  ],
  CONTRIBUTOR: [
    "catalog.read",
    "catalog.download",
    "template.read",
    "template.clone",
    "contribution.create",
    "contribution.update",
    "contribution.withdraw",
  ],
  TENANT_ADMIN: [
    "catalog.read",
    "catalog.download",
    "template.read",
    "template.create",
    "template.update",
    "template.clone",
    "template.publish",
    "template.export",
    "contribution.create",
    "contribution.update",
    "contribution.withdraw",
    "form.read",
    "organization.manage",
    "audit.read",
  ],
  FORM_MANAGER: [
    "catalog.read",
    "catalog.download",
    "template.read",
    "template.create",
    "template.update",
    "template.clone",
    "template.publish",
    "template.export",
    "contribution.create",
    "contribution.update",
    "contribution.withdraw",
    "form.read",
  ],
  REVIEWER: [
    "catalog.read",
    "catalog.download",
    "template.read",
    "contribution.review",
    "form.read",
  ],
  INTAKE_STAFF: [
    "catalog.read",
    "form.read",
    "attachment.read",
    "submission.status",
    "submission.review",
  ],
  AUDITOR: [
    "catalog.read",
    "template.read",
    "form.read",
    "audit.read",
  ],
  PLATFORM_MODERATOR: [
    "catalog.read",
    "catalog.download",
    "template.read",
    "contribution.review",
    "audit.read",
  ],
  AGENT: [...DELEGATABLE_AGENT_PERMISSIONS],
  SERVICE_ACCOUNT: [
    "catalog.read",
    "catalog.download",
    "template.read",
    "contribution.create",
    "contribution.update",
    "contribution.withdraw",
  ],
};

const VALID_PERMISSION_SET = new Set<string>(CATALOG_PERMISSIONS);
const VALID_ROLE_SET = new Set<string>(EXTENDED_ROLES);

export function roleGrantsPermission(role: Role, permission: Permission): boolean {
  const perms = ROLE_PERMISSION_MATRIX[role];
  return Boolean(perms && perms.includes(permission));
}

export function rolesGrantPermission(roles: readonly Role[], permission: Permission): boolean {
  return roles.some((role) => roleGrantsPermission(role, permission));
}

export interface AuthorizationSubject {
  actorId: string;
  actorKind: "USER" | "ANONYMOUS" | "AGENT" | "SERVICE" | "SYSTEM";
  isAuthenticated: boolean;
  isTrustedWebSession: boolean;
  channel: Channel;
  activeTenantId?: string | null;
  activeOrganizationId?: string | null;
  roles: readonly Role[];
  membershipStatus?: "ACTIVE" | "SUSPENDED" | "REVOKED";
  disabled?: boolean;
  /** Set true when caller only presented an A2A ID / proof without login session or delegation. */
  a2aIdOnly?: boolean;
  /** Anonymous browser session bound to a single low-risk anonymous form slug. */
  anonymousFormSlug?: string | null;
}

export interface AuthorizationResource {
  boundaryKind: ResourceBoundaryKind;
  resourceId: string;
  /** Canonical delegation resource identifier (e.g. "case:c_1" or "form:f_1"). */
  delegationResourceKey?: string;
  tenantId?: string | null;
  ownerId?: string | null;
  authorId?: string | null;
  /** Original upstream template authorId when inspecting an official_instance or formal_application. */
  templateAuthorId?: string | null;
  contributorId?: string | null;
  applicantId?: string | null;
  assignedReviewerId?: string | null;
  visibility?: "private" | "members" | "organization" | "unlisted_link" | "public";
  lifecycleStatus?:
    | "DRAFT"
    | "TRIAL"
    | "PENDING_REVIEW"
    | "SUBMITTED"
    | "SCREENING"
    | "IN_REVIEW"
    | "CHANGES_REQUESTED"
    | "APPROVED"
    | "PUBLISHED"
    | "SUSPENDED"
    | "REVOKED"
    | "REJECTED"
    | "WITHDRAWN"
    | "DELISTED"
    | "ARCHIVED"
    | "AWAITING_CONFIRMATION"
    | "NEEDS_INFO"
    | "ACCEPTED";
  version?: string | number;
  revision?: number;
  license?: TemplateLicense;
  formSlug?: string;
  allowAnonymousForm?: boolean;
  allowedApplicantIds?: readonly string[];
  hasFormalSubmission?: boolean;
  officialIntakeAuthorized?: boolean;
  isOrganizationOwnedTemplate?: boolean;
  scanStatus?: "PENDING" | "CLEAN" | "REJECTED" | "UNAVAILABLE";
  auditScope?: "tenant" | "platform_moderation";
  /** Web-only fields declared by the form definition, blocked from agents. */
  webOnlyFields?: readonly string[];
}

export interface AuthorizationContext {
  audience?: string;
  expectedRevision?: number;
  requestedFields?: readonly string[];
  delegation?: Delegation | null;
  outboundToken?: OutboundContributionTokenRecord | null;
  /** Must be true ONLY after ConfirmationChallengeService.confirmChallenge succeeds. */
  confirmationVerified?: boolean;
  /** True if caller tried to pass raw confirmed=true without a verified challenge. */
  spoofedConfirmedFlag?: boolean;
  now?: number;
  requestId?: string;
  routeTemplate?: string;
}

export interface AuthorizationRequest {
  subject: AuthorizationSubject;
  permission: Permission;
  resource: AuthorizationResource;
  context?: AuthorizationContext;
}

export interface AuthorizationDecision {
  allowed: boolean;
  code: string;
  status: number;
  reason: string;
  matchedRoles: Role[];
  requestId: string;
}

export class AuthorizationEngine {
  private readonly clock: Clock;
  private readonly idGenerator: IdGenerator;
  private readonly auditTrail?: SecurityAuditTrail;

  constructor(options: {
    clock?: Clock;
    idGenerator?: IdGenerator;
    auditTrail?: SecurityAuditTrail;
  } = {}) {
    this.clock = options.clock ?? defaultClock;
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.auditTrail = options.auditTrail;
  }

  private async emitAudit(
    req: AuthorizationRequest,
    decision: AuthorizationDecision,
  ): Promise<void> {
    if (!this.auditTrail) return;
    const event: Omit<AuditEvent, "eventId" | "occurredAt"> = {
      tenantId: req.subject.activeTenantId ?? req.resource.tenantId ?? "public",
      activeOrganizationId: req.subject.activeOrganizationId ?? undefined,
      actorId: req.subject.actorId || "anonymous",
      actorKind: req.subject.actorKind,
      channel: req.subject.channel,
      action: req.permission,
      permission: req.permission,
      resourceBoundaryKind: req.resource.boundaryKind,
      resourceId: req.resource.resourceId,
      outcome: decision.allowed ? "ALLOW" : "DENY",
      reasonCode: decision.code,
      statusCode: decision.status,
      routeTemplate: req.context?.routeTemplate,
      requestId: decision.requestId,
    };
    await this.auditTrail.record(event);
  }

  evaluate(req: AuthorizationRequest): AuthorizationDecision {
    const requestId = req.context?.requestId ?? this.idGenerator("req");
    const now = req.context?.now ?? this.clock();
    const { subject, permission, resource } = req;
    const ctx = req.context ?? {};

    const deny = (code: string, status: number, reason: string): AuthorizationDecision => ({
      allowed: false,
      code,
      status,
      reason,
      matchedRoles: [],
      requestId,
    });

    const allow = (matchedRoles: Role[], reason = "Authorized."): AuthorizationDecision => ({
      allowed: true,
      code: "ALLOW",
      status: 200,
      reason,
      matchedRoles,
      requestId,
    });

    // 0. Validate permission & roles against frozen registries (default deny)
    if (!VALID_PERMISSION_SET.has(permission)) {
      return deny("UNKNOWN_PERMISSION", 403, "Requested permission is not recognized.");
    }
    const validRoles = subject.roles.filter((r): r is Role => VALID_ROLE_SET.has(r));
    if (subject.disabled) {
      return deny("PRINCIPAL_DISABLED", 403, "Account is disabled.");
    }
    if (subject.membershipStatus && subject.membershipStatus !== "ACTIVE") {
      return deny("MEMBERSHIP_INACTIVE", 403, "Organization membership is not active.");
    }

    // 1. A2A ID alone can NEVER read user data or bypass authorization (except unauthenticated public catalog)
    const isPublicCatalogReadOp = permission === "catalog.read" || permission === "catalog.download";
    if (subject.a2aIdOnly && !isPublicCatalogReadOp) {
      return deny(
        "A2A_ID_INSUFFICIENT",
        403,
        "An A2A ID alone cannot read user data or substitute for authentication and delegation.",
      );
    }

    // 2. Hard separation-of-duties & boundary checks BEFORE generic role checks so audit codes stay exact
    const isFormalAppResource = resource.boundaryKind === "formal_application";
    const isIntakeSubmissionPerm =
      permission === "draft.read" ||
      permission === "draft.write" ||
      permission === "attachment.upload" ||
      permission === "attachment.read" ||
      permission === "submission.prepare" ||
      permission === "submission.confirm" ||
      permission === "submission.submit" ||
      permission === "submission.amend" ||
      permission === "submission.status" ||
      permission === "submission.review";

    // 2a. Zero self-review on contributions (EX-10)
    if (
      permission === "contribution.review" &&
      resource.contributorId &&
      subject.actorId &&
      resource.contributorId === subject.actorId
    ) {
      return deny("SELF_REVIEW_FORBIDDEN", 403, "Contributors are forbidden from reviewing their own contribution.");
    }

    // 2b. Platform Moderator NEVER reads actual formal applications, drafts, or business attachments (EX-12)
    if (
      isFormalAppResource &&
      isIntakeSubmissionPerm &&
      validRoles.includes("PLATFORM_MODERATOR") &&
      !validRoles.includes("APPLICANT") &&
      !validRoles.includes("INTAKE_STAFF")
    ) {
      return deny(
        "MODERATOR_NO_INTAKE_ACCESS",
        403,
        "Platform moderators cannot access formal applications, drafts, or business attachments.",
      );
    }

    // 2c. Template Author / Contributor NEVER gains access to another org's or user's intake submissions (TH-009, EX-12)
    if (
      isFormalAppResource &&
      isIntakeSubmissionPerm &&
      (resource.templateAuthorId === subject.actorId ||
        (validRoles.includes("AUTHOR") && !validRoles.includes("APPLICANT") && !validRoles.includes("INTAKE_STAFF"))) &&
      resource.applicantId !== subject.actorId &&
      resource.assignedReviewerId !== subject.actorId
    ) {
      return deny(
        "AUTHOR_NO_INTAKE_ACCESS",
        403,
        "Template authors and contributors do not gain access to applications created from their templates.",
      );
    }

    // 2d. Simulation / public index / non-official resources NEVER allow formal confirm/submit/amend/review (EX-15, TH-005)
    if (
      (permission === "submission.confirm" ||
        permission === "submission.submit" ||
        permission === "submission.amend" ||
        permission === "submission.review") &&
      (resource.boundaryKind === "simulation_practice" ||
        resource.boundaryKind === "public_index" ||
        resource.officialIntakeAuthorized === false)
    ) {
      return deny(
        resource.boundaryKind === "simulation_practice" ? "SIMULATION_ONLY" : "OFFICIAL_INTAKE_NOT_AUTHORIZED",
        403,
        "This resource is practice-only or index-only and cannot accept formal intake submissions.",
      );
    }

    // 2e. AI Agent hard prohibitions (EX-15, AF-022)
    const isAgentCaller = subject.actorKind === "AGENT" || subject.channel === "MCP" || subject.channel === "A2A";
    if (isAgentCaller && !isPublicCatalogReadOp) {
      try {
        validateDelegationActions([permission], requestId);
      } catch (err) {
        if (err instanceof IdentityError) {
          return deny(err.code, err.status, err.message);
        }
        return deny("AGENT_ACTION_FORBIDDEN", 403, "Agents are not permitted to perform this action.");
      }
    }

    // 3. RBAC role check (default deny)
    const matchedRoles = validRoles.filter((role) => roleGrantsPermission(role, permission));
    if (matchedRoles.length === 0) {
      if (!subject.isAuthenticated && !isPublicCatalogReadOp && permission !== "form.read") {
        return deny("AUTHENTICATION_REQUIRED", 401, "Authentication is required.");
      }
      return deny("PERMISSION_DENIED", 403, `Active roles do not grant permission "${permission}".`);
    }

    // 4. Resource-level ABAC evaluation by permission group

    // --- 4A. Public Catalog Read & Download (EX-03, TH-008) ---
    if (permission === "catalog.read" || permission === "catalog.download") {
      if (resource.lifecycleStatus === "REVOKED" || resource.lifecycleStatus === "DELISTED") {
        return deny("RESOURCE_REVOKED", 410, "This catalog resource has been revoked or delisted.");
      }
      if (resource.visibility !== "public" || resource.lifecycleStatus !== "PUBLISHED") {
        return deny(
          "RESOURCE_NOT_PUBLIC",
          403,
          "Private, team, or pending-review templates are not visible in the public catalog.",
        );
      }
      if (resource.license && !resource.license.indexAllowed) {
        return deny("LICENSE_RESTRICTED", 403, "Resource license does not permit public catalog indexing.");
      }
      if (permission === "catalog.download") {
        const lic = resource.license;
        const canDownload =
          Boolean(lic) &&
          lic!.reusePolicy !== "index_only" &&
          lic!.reusePolicy !== "practice_only" &&
          (lic!.redistributeOriginalAllowed || lic!.templateReuseAllowed);
        if (!canDownload) {
          return deny(
            "LICENSE_RESTRICTED",
            403,
            "Resource is index-only or practice-only; blank template download is not permitted.",
          );
        }
      }
      // Anonymous public catalog browse & licensed blank download require NO cloud account!
      return allow(matchedRoles, "Public catalog access permitted under verified license.");
    }

    // --- 4B. Template Operations (TH-008, EX-08) ---
    if (
      permission === "template.read" ||
      permission === "template.create" ||
      permission === "template.update" ||
      permission === "template.clone" ||
      permission === "template.publish" ||
      permission === "template.export"
    ) {
      if (resource.lifecycleStatus === "REVOKED" || resource.lifecycleStatus === "DELISTED") {
        if (permission === "template.clone" || permission === "template.publish") {
          return deny("RESOURCE_REVOKED", 410, "Revoked or delisted templates cannot be cloned or published.");
        }
      }

      if (permission === "template.read") {
        if (resource.visibility === "public" && resource.lifecycleStatus === "PUBLISHED") {
          return allow(matchedRoles);
        }
        // Pending review contributions/templates: only owner/contributor or independent reviewer/moderator
        if (resource.lifecycleStatus === "PENDING_REVIEW") {
          const isOwner =
            resource.ownerId === subject.actorId ||
            resource.authorId === subject.actorId ||
            resource.contributorId === subject.actorId;
          const isMod =
            matchedRoles.includes("REVIEWER") || matchedRoles.includes("PLATFORM_MODERATOR");
          if (isOwner || isMod) {
            return allow(matchedRoles);
          }
          return deny("RESOURCE_NOT_PUBLIC", 403, "Pending-review template is not accessible to external users.");
        }
        if (resource.visibility === "private") {
          if (
            resource.tenantId &&
            subject.activeTenantId &&
            resource.tenantId !== subject.activeTenantId
          ) {
            return deny("TENANT_ISOLATION_VIOLATION", 403, "Cannot read another organization's private template.");
          }
          if (resource.ownerId === subject.actorId || resource.authorId === subject.actorId) {
            return allow(matchedRoles);
          }
          return deny("FORBIDDEN", 403, "Private template is only visible to its owner.");
        }
        // Organization / members scope
        if (!resource.tenantId || subject.activeTenantId !== resource.tenantId) {
          return deny("TENANT_ISOLATION_VIOLATION", 403, "Organization template is restricted to members of that organization.");
        }
        return allow(matchedRoles);
      }

      if (permission === "template.clone") {
        if (resource.visibility === "public" && resource.lifecycleStatus === "PUBLISHED") {
          if (!resource.license?.templateReuseAllowed) {
            return deny("LICENSE_RESTRICTED", 403, "Template license does not allow cloning or reuse.");
          }
          return allow(matchedRoles);
        }
        if (resource.tenantId && subject.activeTenantId !== resource.tenantId) {
          return deny("TENANT_ISOLATION_VIOLATION", 403, "Cannot clone a private template from another organization.");
        }
        if (resource.visibility === "private" && resource.ownerId !== subject.actorId && resource.authorId !== subject.actorId) {
          return deny("FORBIDDEN", 403, "Cannot clone another user's private template.");
        }
        return allow(matchedRoles);
      }

      // Mutating / publishing / exporting template requires trusted WEB session
      if (subject.channel !== "WEB" || !subject.isTrustedWebSession) {
        return deny("WEB_SESSION_REQUIRED", 403, "Template management and export require a trusted web session.");
      }
      if (resource.tenantId && subject.activeTenantId !== resource.tenantId) {
        return deny("TENANT_ISOLATION_VIOLATION", 403, "Cannot modify or export templates belonging to another organization.");
      }
      if (permission === "template.export" && resource.isOrganizationOwnedTemplate) {
        if (!matchedRoles.includes("TENANT_ADMIN") && !matchedRoles.includes("FORM_MANAGER")) {
          return deny("TEMPLATE_EXPORT_FORBIDDEN", 403, "Organization admin or form manager role is required to export organization templates.");
        }
        return allow(matchedRoles);
      }
      if (
        resource.visibility === "private" &&
        resource.authorId &&
        resource.authorId !== subject.actorId &&
        !matchedRoles.includes("TENANT_ADMIN")
      ) {
        return deny("FORBIDDEN", 403, "Only the template author or organization admin can modify this template.");
      }
      return allow(matchedRoles);
    }

    // --- 4C. Community Contribution & Moderation (EX-08, EX-09, EX-10) ---
    if (
      permission === "contribution.create" ||
      permission === "contribution.update" ||
      permission === "contribution.withdraw" ||
      permission === "contribution.review"
    ) {
      if (!subject.isAuthenticated) {
        return deny("AUTHENTICATION_REQUIRED", 401, "Authentication is required for contribution operations.");
      }

      if (permission === "contribution.review") {
        if (subject.channel !== "WEB" || !subject.isTrustedWebSession) {
          return deny("WEB_SESSION_REQUIRED", 403, "Contribution review requires a trusted web session.");
        }
        if (
          ctx.expectedRevision !== undefined &&
          resource.revision !== undefined &&
          resource.revision !== ctx.expectedRevision
        ) {
          return deny("REVISION_CONFLICT", 409, "Review decision references a stale contribution revision.");
        }
        if (resource.scanStatus && resource.scanStatus !== "CLEAN") {
          return deny("SCANNER_UNAVAILABLE", 503, "Contribution files have not passed safety scanning.");
        }
        return allow(matchedRoles);
      }

      // Create / Update / Withdraw: allow either trusted WEB session OR valid short-lived outbound token
      const hasValidOutboundToken =
        subject.actorKind === "SERVICE" &&
        Boolean(ctx.outboundToken) &&
        !ctx.outboundToken!.revokedAt &&
        Date.parse(ctx.outboundToken!.expiresAt) > now &&
        ctx.outboundToken!.scopes.includes(permission) &&
        (!ctx.audience || ctx.outboundToken!.targetCatalogOrigin === ctx.audience);

      if (!subject.isTrustedWebSession && !hasValidOutboundToken) {
        return deny(
          "OUTBOUND_AUTHORIZATION_REQUIRED",
          403,
          "Contribution mutation requires a trusted web session or a valid short-lived outbound contribution token.",
        );
      }

      if (permission === "contribution.create") {
        if (
          resource.isOrganizationOwnedTemplate &&
          !matchedRoles.includes("TENANT_ADMIN") &&
          !matchedRoles.includes("FORM_MANAGER") &&
          !hasValidOutboundToken
        ) {
          return deny(
            "TEMPLATE_EXPORT_FORBIDDEN",
            403,
            "Organization export permission is required to contribute an organization-owned template.",
          );
        }
        return allow(matchedRoles);
      }

      // contribution.update & contribution.withdraw: strictly contributor-owned
      const effectiveActor = hasValidOutboundToken ? ctx.outboundToken!.contributorId : subject.actorId;
      if (!resource.contributorId || resource.contributorId !== effectiveActor) {
        return deny("FORBIDDEN", 403, "Only the original contributor can update or withdraw this contribution.");
      }
      if (
        ctx.expectedRevision !== undefined &&
        resource.revision !== undefined &&
        resource.revision !== ctx.expectedRevision
      ) {
        return deny("REVISION_CONFLICT", 409, "Contribution revision does not match expected revision.");
      }
      if (
        resource.lifecycleStatus === "REJECTED" ||
        resource.lifecycleStatus === "WITHDRAWN" ||
        resource.lifecycleStatus === "DELISTED"
      ) {
        return deny("INVALID_STATE", 409, "Contribution cannot be modified in its current status.");
      }
      return allow(matchedRoles);
    }

    // --- 4D. Form Read (AF-002, AF-011, TH-009) ---
    if (permission === "form.read") {
      if (resource.tenantId && subject.activeTenantId && resource.tenantId !== subject.activeTenantId) {
        return deny("TENANT_ISOLATION_VIOLATION", 403, "Cannot access forms belonging to another organization.");
      }
      if (isAgentCaller) {
        const delCheck = this.evaluateAgentDelegation(subject, permission, resource, ctx, now, requestId);
        if (!delCheck.allowed) return delCheck;
      }
      if (resource.visibility === "private" || resource.visibility === "organization" || resource.visibility === "members") {
        if (!subject.isAuthenticated || subject.actorKind === "ANONYMOUS") {
          return deny("AUTHENTICATION_REQUIRED", 401, "Sign-in is required to view this form.");
        }
        if (resource.tenantId && subject.activeTenantId !== resource.tenantId) {
          return deny("TENANT_ISOLATION_VIOLATION", 403, "Form belongs to another organization.");
        }
        if (
          resource.visibility === "private" &&
          resource.allowedApplicantIds &&
          resource.allowedApplicantIds.length > 0 &&
          !resource.allowedApplicantIds.includes(subject.actorId) &&
          !matchedRoles.includes("TENANT_ADMIN") &&
          !matchedRoles.includes("FORM_MANAGER") &&
          !matchedRoles.includes("INTAKE_STAFF")
        ) {
          return deny("FORM_ACCESS_DENIED", 403, "You do not have permission to access this private form.");
        }
      }
      return allow(matchedRoles);
    }

    // --- 4E. Application Drafts, Attachments & Formal Submissions (AF-011..013, AF-022, TH-009, EX-12, EX-15) ---
    if (isIntakeSubmissionPerm) {
      if (!subject.isAuthenticated) {
        return deny("AUTHENTICATION_REQUIRED", 401, "Authentication is required.");
      }
      if (!resource.tenantId || subject.activeTenantId !== resource.tenantId) {
        return deny("TENANT_ISOLATION_VIOLATION", 403, "Cross-organization application access is forbidden.");
      }

      // Anonymous browser session scope enforcement (AF-042)
      if (subject.actorKind === "ANONYMOUS") {
        if (!resource.allowAnonymousForm || subject.anonymousFormSlug !== resource.formSlug) {
          return deny("ANONYMOUS_SESSION_SCOPE_MISMATCH", 403, "Anonymous session is restricted to its bound form.");
        }
      }

      // Agent delegation verification (AF-011, AF-012, EX-15)
      if (isAgentCaller) {
        const delCheck = this.evaluateAgentDelegation(subject, permission, resource, ctx, now, requestId);
        if (!delCheck.allowed) return delCheck;
        if (resource.applicantId && ctx.delegation && ctx.delegation.subject !== resource.applicantId) {
          return deny("FORBIDDEN", 403, "Delegation subject does not own this application.");
        }
        return allow(matchedRoles, "Delegated AI agent access permitted within strict least-privilege bounds.");
      }

      // Staff review / attachment read / status path (AF-013, TH-009, EX-12)
      if (
        (permission === "submission.review" ||
          ((permission === "attachment.read" || permission === "submission.status") &&
            resource.applicantId !== subject.actorId)) &&
        matchedRoles.includes("INTAKE_STAFF")
      ) {
        if (subject.channel !== "WEB" || !subject.isTrustedWebSession) {
          return deny("WEB_SESSION_REQUIRED", 403, "Staff review requires a trusted web session.");
        }
        if (!resource.hasFormalSubmission) {
          return deny("DRAFT_NOT_VISIBLE_TO_STAFF", 403, "Unsubmitted drafts are never visible to intake staff.");
        }
        if (!resource.assignedReviewerId || resource.assignedReviewerId !== subject.actorId) {
          return deny("NOT_ASSIGNED_REVIEWER", 403, "Only the currently assigned intake staff member can access this submission.");
        }
        return allow(["INTAKE_STAFF"]);
      }

      // Applicant path
      if (!resource.applicantId || resource.applicantId !== subject.actorId) {
        if (permission === "draft.read" || permission === "draft.write") {
          return deny("DRAFT_NOT_VISIBLE_TO_STAFF", 403, "Drafts are strictly private to the owning applicant.");
        }
        return deny("FORBIDDEN", 403, "You do not own this application.");
      }

      if (permission === "submission.confirm" || permission === "submission.submit" || permission === "submission.amend") {
        if (subject.channel !== "WEB" || !subject.isTrustedWebSession) {
          return deny("WEB_SESSION_REQUIRED", 403, "Confirmation and submission require the applicant's trusted web session.");
        }
        if (permission === "submission.submit") {
          if (ctx.spoofedConfirmedFlag && !ctx.confirmationVerified) {
            return deny("SPOOFED_CONFIRMATION_REJECTED", 403, "Caller-asserted confirmed=true cannot substitute for a verified confirmation challenge.");
          }
          if (!ctx.confirmationVerified) {
            return deny("CONFIRMATION_REQUIRED", 403, "A verified server-issued ConfirmationChallenge is required before formal submission.");
          }
        }
      }

      return allow(matchedRoles);
    }

    // --- 4F. Organization Management & Audit Read ---
    if (permission === "organization.manage" || permission === "audit.read") {
      if (subject.channel !== "WEB" || !subject.isTrustedWebSession) {
        return deny("WEB_SESSION_REQUIRED", 403, "Administrative and audit access requires a trusted web session.");
      }
      if (
        permission === "audit.read" &&
        resource.auditScope === "platform_moderation" &&
        matchedRoles.includes("PLATFORM_MODERATOR")
      ) {
        return allow(["PLATFORM_MODERATOR"]);
      }
      if (!resource.tenantId || subject.activeTenantId !== resource.tenantId) {
        return deny("TENANT_ISOLATION_VIOLATION", 403, "Cross-organization administrative or audit access is forbidden.");
      }
      return allow(matchedRoles);
    }

    return deny("PERMISSION_DENIED", 403, "Denied by default policy.");
  }

  private evaluateAgentDelegation(
    subject: AuthorizationSubject,
    permission: Permission,
    resource: AuthorizationResource,
    ctx: AuthorizationContext,
    now: number,
    requestId: string,
  ): AuthorizationDecision {
    const deny = (code: string, status: number, reason: string): AuthorizationDecision => ({
      allowed: false,
      code,
      status,
      reason,
      matchedRoles: [],
      requestId,
    });

    const del = ctx.delegation;
    if (!del) {
      return deny("DELEGATION_REQUIRED", 401, "Valid user delegation grant is required for AI agent access.");
    }
    if (del.revokedAt) {
      return deny("GRANT_REVOKED", 401, "Agent delegation has been revoked.");
    }
    if (Date.parse(del.expiresAt) <= now) {
      return deny("GRANT_EXPIRED", 401, "Agent delegation has expired.");
    }
    if (resource.tenantId && del.tenant !== resource.tenantId) {
      return deny("TENANT_ISOLATION_VIOLATION", 403, "Agent delegation belongs to another organization.");
    }
    if (ctx.audience && del.audience !== ctx.audience) {
      return deny("DELEGATION_AUDIENCE_MISMATCH", 403, "Agent delegation audience mismatch.");
    }
    if (del.agent !== subject.actorId) {
      return deny("DELEGATION_AGENT_MISMATCH", 403, "Agent identity does not match delegation grantee.");
    }
    const targetResKey = resource.delegationResourceKey ?? `${resource.boundaryKind}:${resource.resourceId}`;
    if (del.resource !== targetResKey && del.resource !== resource.resourceId) {
      return deny("DELEGATION_RESOURCE_MISMATCH", 403, "Agent delegation does not cover this resource.");
    }
    if (!del.allowedActions.includes(permission)) {
      return deny("INSUFFICIENT_SCOPE", 403, `Agent delegation does not grant "${permission}".`);
    }
    if (ctx.requestedFields && ctx.requestedFields.length > 0) {
      const allowedSet = new Set(del.allowedFields);
      const webOnlySet = new Set(resource.webOnlyFields ?? []);
      for (const fieldKey of ctx.requestedFields) {
        if (webOnlySet.has(fieldKey)) {
          return deny("WEB_ONLY_FIELD_FORBIDDEN", 403, `Web-only field "${fieldKey}" cannot be accessed by an agent.`);
        }
        if (!allowedSet.has(fieldKey)) {
          return deny("FIELD_NOT_AUTHORIZED", 403, `Field "${fieldKey}" is not in the agent delegation allowlist.`);
        }
      }
    }
    return {
      allowed: true,
      code: "ALLOW",
      status: 200,
      reason: "Delegation verified.",
      matchedRoles: ["AGENT"],
      requestId,
    };
  }

  async authorize(req: AuthorizationRequest): Promise<AuthorizationDecision> {
    const decision = this.evaluate(req);
    await this.emitAudit(req, decision);
    if (!decision.allowed) {
      throw new IdentityError({
        code: decision.code,
        status: decision.status,
        message: decision.reason,
        requestId: decision.requestId,
      });
    }
    return decision;
  }
}
