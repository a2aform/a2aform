import {
  IdentityError,
  type Action,
  type FormAccessPolicy,
  type FormRole,
  type OAuthScope,
  type ResolvedContext,
} from "./types.ts";
import { isAgentChannel } from "./field-filter.ts";

export interface CaseAccessTarget {
  tenantId: string;
  caseId: string;
  formId: string;
  formSlug: string;
  applicantId: string;
  status: string;
  hasFormalSubmission: boolean;
  /** True only for forms explicitly allowing anonymous submission. */
  allowAnonymous?: boolean;
}

export interface CaseAssignmentTarget {
  tenantId: string;
  caseId: string;
  formId: string;
  reviewerId: string;
  isSpecialist?: boolean;
}

export interface ConfirmationAccessTarget {
  tenantId: string;
  confirmationId: string;
  caseId: string;
  applicantId: string;
  formId: string;
  status: "OPEN" | "CONSUMED" | "INVALIDATED" | "EXPIRED";
}

/**
 * Required OAuth scopes for delegated agent channels (MCP / A2A) per OpenAPI 3.1 contract.
 * Actions NOT listed here are strictly forbidden for agents (WEB trusted session only).
 */
export const ACTION_AGENT_SCOPES: Readonly<Partial<Record<Action, readonly OAuthScope[]>>> = {
  getManifest: ["form.read"],
  listMyCases: ["case.read"],
  getCase: ["case.read"],
  createCase: ["case.write"],
  updateCase: ["case.write"],
  putAttachment: ["case.write", "attachment.write"],
  precheckCase: ["case.check"],
  requestConfirmation: ["confirmation.request"],
};

/**
 * Actions that can ONLY be performed by a trusted browser WEB session (never MCP/A2A).
 */
export const WEB_ONLY_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  "openConfirmation",
  "approveAndSubmit",
  "requestCorrection",
  "acceptCase",
  "withdrawCase",
  "revokeGrant",
  "listMyGrants",
  "adminFormWrite",
  "adminFormPublish",
  "staffInbox",
  "staffReadSubmission",
  "staffReadFile",
  "applicantReadFile",
  "staffAssign",
  "specialistResolveException",
]);

export function enforceTenantIsolation(
  ctx: Pick<ResolvedContext, "tenantId" | "requestId">,
  recordTenantId: string,
): void {
  if (ctx.tenantId !== recordTenantId) {
    throw new IdentityError({
      code: "TENANT_ISOLATION_VIOLATION",
      status: 403,
      message: "Access across organizations is forbidden.",
      requestId: ctx.requestId,
    });
  }
}

export function assertActionChannelAndScopes(
  ctx: ResolvedContext,
  action: Action,
): void {
  if (action === "healthz" || action === "readyz") {
    return;
  }

  if (WEB_ONLY_ACTIONS.has(action)) {
    if (!ctx.principal) {
      throw new IdentityError({
        code: "AUTHENTICATION_REQUIRED",
        status: 401,
        message: "Please sign in via the web browser to continue.",
        requestId: ctx.requestId,
      });
    }
    if (ctx.channel !== "WEB" || !ctx.principal.isTrustedWebSession) {
      throw new IdentityError({
        code: "WEB_SESSION_REQUIRED",
        status: 403,
        message: "This action can only be performed from a trusted web session.",
        requestId: ctx.requestId,
      });
    }
    return;
  }

  if (isAgentChannel(ctx.channel)) {
    const required = ACTION_AGENT_SCOPES[action];
    if (!required) {
      throw new IdentityError({
        code: "AGENT_ACTION_FORBIDDEN",
        status: 403,
        message: "Agents are not permitted to perform this action.",
        requestId: ctx.requestId,
      });
    }
    if (!ctx.principal || !ctx.grantId) {
      throw new IdentityError({
        code: "AUTHENTICATION_REQUIRED",
        status: 401,
        message: "Valid delegated authorization is required.",
        requestId: ctx.requestId,
      });
    }
    const granted = new Set(ctx.scopes);
    for (const scope of required) {
      if (!granted.has(scope)) {
        throw new IdentityError({
          code: "INSUFFICIENT_SCOPE",
          status: 403,
          message: "Agent authorization lacks the required scope.",
          requestId: ctx.requestId,
        });
      }
    }
    return;
  }

  // WEB channel for non-public actions requires a session
  if (action !== "openForm" && action !== "getManifest" && !ctx.principal) {
    throw new IdentityError({
      code: "AUTHENTICATION_REQUIRED",
      status: 401,
      message: "Authentication is required.",
      requestId: ctx.requestId,
    });
  }
}

/**
 * AF-002 & AF-011: Checks whether ctx may read the form page or manifest.
 * Private forms NEVER leak structure to anonymous or unauthorized users.
 */
export function assertCanAccessFormManifest(
  ctx: ResolvedContext,
  form: FormAccessPolicy,
): void {
  enforceTenantIsolation(ctx, form.tenantId);

  if (ctx.channel === "MCP" && !form.capabilities.mcp) {
    throw new IdentityError({
      code: "CHANNEL_DISABLED",
      status: 403,
      message: "MCP access is disabled for this form.",
      requestId: ctx.requestId,
    });
  }
  if (ctx.channel === "A2A" && !form.capabilities.a2a) {
    throw new IdentityError({
      code: "CHANNEL_DISABLED",
      status: 403,
      message: "A2A access is disabled for this form.",
      requestId: ctx.requestId,
    });
  }

  if (isAgentChannel(ctx.channel)) {
    assertActionChannelAndScopes(ctx, "getManifest");
    if (ctx.grantFormId !== form.formId) {
      throw new IdentityError({
        code: "GRANT_FORM_MISMATCH",
        status: 403,
        message: "Agent authorization does not cover this form.",
        requestId: ctx.requestId,
      });
    }
  }

  if (form.visibility === "PRIVATE" || form.auth === "organization") {
    if (!ctx.principal || ctx.principal.kind === "ANONYMOUS") {
      throw new IdentityError({
        code: "AUTHENTICATION_REQUIRED",
        status: 401,
        message: "Sign-in is required to view this form.",
        requestId: ctx.requestId,
      });
    }

    if (form.visibility === "PRIVATE") {
      const hasStaffRole = ctx.principal.roles.length > 0;
      const inAllowlist = form.allowedPrincipalIds?.includes(ctx.principal.principalId) ?? false;
      if (!hasStaffRole && !inAllowlist) {
        throw new IdentityError({
          code: "FORM_ACCESS_DENIED",
          status: 403,
          message: "You do not have permission to access this private form.",
          requestId: ctx.requestId,
        });
      }
    }
  }
}

/**
 * AF-011, AF-013, AF-042, AF-044:
 * Enforces applicant-scoped access to a case.
 * Plain link, caseId, or agent clientId NEVER substitutes for tenant + principal match.
 */
export function assertCanAccessCaseAsApplicant(
  ctx: ResolvedContext,
  target: CaseAccessTarget,
  action: Action,
): void {
  enforceTenantIsolation(ctx, target.tenantId);
  assertActionChannelAndScopes(ctx, action);

  if (!ctx.principal) {
    throw new IdentityError({
      code: "AUTHENTICATION_REQUIRED",
      status: 401,
      message: "Authentication is required.",
      requestId: ctx.requestId,
    });
  }

  if (ctx.principal.principalId !== target.applicantId) {
    throw new IdentityError({
      code: "FORBIDDEN",
      status: 403,
      message: "You do not have permission to access this application.",
      requestId: ctx.requestId,
    });
  }

  // Anonymous sessions are strictly bound to their single low-risk anonymous form
  if (ctx.principal.kind === "ANONYMOUS") {
    if (!target.allowAnonymous || ctx.principal.anonymousFormSlug !== target.formSlug) {
      throw new IdentityError({
        code: "ANONYMOUS_SESSION_SCOPE_MISMATCH",
        status: 403,
        message: "Anonymous session is not valid for this form.",
        requestId: ctx.requestId,
      });
    }
  }

  if (isAgentChannel(ctx.channel) && ctx.grantFormId !== target.formId) {
    throw new IdentityError({
      code: "GRANT_FORM_MISMATCH",
      status: 403,
      message: "Agent authorization is restricted to another form.",
      requestId: ctx.requestId,
    });
  }
}

/**
 * AF-022: Final confirmation and submission is ONLY callable from the applicant's own trusted WEB session.
 * Anonymous unauthenticated callers -> 401.
 * Delegated agents (MCP/A2A) -> 403 WEB_SESSION_REQUIRED.
 * Another user's browser session -> 403 FORBIDDEN (never leaks case materials).
 */
export function assertCanApproveConfirmation(
  ctx: ResolvedContext,
  confirmation: ConfirmationAccessTarget,
  targetCase: CaseAccessTarget,
): void {
  enforceTenantIsolation(ctx, confirmation.tenantId);
  enforceTenantIsolation(ctx, targetCase.tenantId);
  assertActionChannelAndScopes(ctx, "approveAndSubmit");

  if (!ctx.principal || ctx.channel !== "WEB" || !ctx.principal.isTrustedWebSession) {
    throw new IdentityError({
      code: "WEB_SESSION_REQUIRED",
      status: 403,
      message: "Final confirmation requires the applicant's trusted web session.",
      requestId: ctx.requestId,
    });
  }

  if (ctx.principal.kind === "ANONYMOUS" && !targetCase.allowAnonymous) {
    throw new IdentityError({
      code: "AUTHENTICATION_REQUIRED",
      status: 401,
      message: "Organization sign-in is required to confirm this submission.",
      requestId: ctx.requestId,
    });
  }

  if (
    confirmation.caseId !== targetCase.caseId ||
    confirmation.applicantId !== targetCase.applicantId ||
    ctx.principal.principalId !== confirmation.applicantId
  ) {
    throw new IdentityError({
      code: "FORBIDDEN",
      status: 403,
      message: "Only the applicant who owns this application can confirm submission.",
      requestId: ctx.requestId,
    });
  }
}

/**
 * AF-013 & AF-044:
 * Enforces reviewer/specialist visibility on formally submitted cases only.
 * - Unsubmitted drafts are NEVER visible to any reviewer.
 * - Cross-tenant reviewers are NEVER allowed.
 * - Same-tenant reviewers who are NOT the currently assigned reviewer are denied.
 * - Reassignment immediately revokes the prior reviewer's access.
 */
export function assertCanAccessCaseAsReviewer(
  ctx: ResolvedContext,
  targetCase: CaseAccessTarget,
  assignment: CaseAssignmentTarget | null,
  rolesForForm: readonly FormRole[],
  requireSpecialist = false,
): void {
  enforceTenantIsolation(ctx, targetCase.tenantId);
  assertActionChannelAndScopes(
    ctx,
    requireSpecialist ? "specialistResolveException" : "staffReadSubmission",
  );

  if (!ctx.principal || ctx.principal.kind !== "USER" || !ctx.principal.isTrustedWebSession) {
    throw new IdentityError({
      code: "WEB_SESSION_REQUIRED",
      status: 403,
      message: "Staff review requires a trusted web session.",
      requestId: ctx.requestId,
    });
  }

  if (!targetCase.hasFormalSubmission) {
    throw new IdentityError({
      code: "DRAFT_NOT_VISIBLE_TO_STAFF",
      status: 403,
      message: "Unsubmitted drafts are not visible to reviewers.",
      requestId: ctx.requestId,
    });
  }

  const requiredRole: FormRole = requireSpecialist ? "SPECIALIST" : "REVIEWER";
  if (!rolesForForm.includes(requiredRole) && !(requireSpecialist === false && rolesForForm.includes("SPECIALIST") && assignment?.isSpecialist)) {
    throw new IdentityError({
      code: "ROLE_REQUIRED",
      status: 403,
      message: "Required staff role is missing for this form.",
      requestId: ctx.requestId,
    });
  }

  if (
    !assignment ||
    assignment.tenantId !== ctx.tenantId ||
    assignment.caseId !== targetCase.caseId ||
    assignment.formId !== targetCase.formId ||
    assignment.reviewerId !== ctx.principal.principalId
  ) {
    throw new IdentityError({
      code: "NOT_ASSIGNED_REVIEWER",
      status: 403,
      message: "Only the currently assigned reviewer can access this submission.",
      requestId: ctx.requestId,
    });
  }
}

export function assertCanManageForm(
  ctx: ResolvedContext,
  formTenantId: string,
  rolesForForm: readonly FormRole[],
): void {
  enforceTenantIsolation(ctx, formTenantId);
  assertActionChannelAndScopes(ctx, "adminFormWrite");
  if (!rolesForForm.includes("ADMIN") && !rolesForForm.includes("EDITOR")) {
    throw new IdentityError({
      code: "ROLE_REQUIRED",
      status: 403,
      message: "Editor or Admin role is required.",
      requestId: ctx.requestId,
    });
  }
}

export function assertCanAssignReviewer(
  ctx: ResolvedContext,
  formTenantId: string,
  rolesForForm: readonly FormRole[],
): void {
  enforceTenantIsolation(ctx, formTenantId);
  assertActionChannelAndScopes(ctx, "staffAssign");
  if (!rolesForForm.includes("ADMIN") && !rolesForForm.includes("EDITOR")) {
    throw new IdentityError({
      code: "ROLE_REQUIRED",
      status: 403,
      message: "Manager role is required to reassign cases.",
      requestId: ctx.requestId,
    });
  }
}
