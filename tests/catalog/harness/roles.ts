/**
 * G08 12-role synthetic identity matrix.
 * Fictional identities only; zero real PII, credentials, or production tokens.
 */
import type {
  A2AIdDescriptor,
  AgentDelegationGrant,
  CatalogPermission,
  ExtendedRole,
  Id,
} from "../../../packages/contracts/src/index.ts";

export const SYNTHETIC_ROLE_KEYS = [
  "anonymousVisitor",
  "regularUser",
  "templateAuthor",
  "orgAAdmin",
  "orgAEmployee",
  "orgBAdmin",
  "orgBEmployee",
  "contributor",
  "templateReviewer",
  "orgIntakeStaff",
  "personalAiAgent",
  "intakeAiAgent",
] as const;

export type SyntheticRoleKey = (typeof SYNTHETIC_ROLE_KEYS)[number];

export interface SyntheticActor {
  readonly roleKey: SyntheticRoleKey;
  readonly principalId: Id;
  readonly displayName: string;
  readonly tenantId: Id | null;
  readonly instanceScope: "catalog" | "self_hosted_a" | "self_hosted_b" | "cross_instance";
  readonly roles: readonly ExtendedRole[];
  readonly permissions: readonly CatalogPermission[];
  readonly authenticated: boolean;
  readonly channel: "WEB" | "MCP" | "A2A" | "OUTBOUND_CONTRIBUTION";
  readonly a2aId?: A2AIdDescriptor;
  readonly outboundScopedToken?: {
    readonly tokenId: Id;
    readonly audience: string;
    readonly scopes: readonly CatalogPermission[];
    readonly expiresAt: string;
    readonly derivedFromLocalSession: false;
  };
}

export const ORG_A_TENANT_ID: Id = "t_org_qingyu_a";
export const ORG_B_TENANT_ID: Id = "t_org_lanhe_b";
export const CATALOG_TENANT_ID: Id = "t_public_catalog";

export function createSyntheticRoleMatrix(): Record<SyntheticRoleKey, SyntheticActor> {
  return {
    anonymousVisitor: {
      roleKey: "anonymousVisitor",
      principalId: "anonymous",
      displayName: "Anonymous Visitor",
      tenantId: null,
      instanceScope: "cross_instance",
      roles: ["ANONYMOUS"],
      permissions: ["catalog.read", "catalog.download", "form.read"],
      authenticated: false,
      channel: "WEB",
    },
    regularUser: {
      roleKey: "regularUser",
      principalId: "u_visitor_mei",
      displayName: "Mei Zhou (Synthetic User)",
      tenantId: CATALOG_TENANT_ID,
      instanceScope: "catalog",
      roles: ["USER"],
      permissions: [
        "catalog.read",
        "catalog.download",
        "template.read",
        "template.clone",
        "contribution.create",
        "contribution.update",
        "contribution.withdraw",
        "form.read",
      ],
      authenticated: true,
      channel: "WEB",
    },
    templateAuthor: {
      roleKey: "templateAuthor",
      principalId: "u_author_qiao",
      displayName: "Qiao Lin (Synthetic Template Author)",
      tenantId: CATALOG_TENANT_ID,
      instanceScope: "catalog",
      roles: ["AUTHOR", "CONTRIBUTOR"],
      permissions: [
        "catalog.read",
        "catalog.download",
        "template.read",
        "template.create",
        "template.update",
        "template.clone",
        "template.export",
        "contribution.create",
        "contribution.update",
        "contribution.withdraw",
      ],
      authenticated: true,
      channel: "WEB",
    },
    orgAAdmin: {
      roleKey: "orgAAdmin",
      principalId: "u_org_a_admin",
      displayName: "Qingyu Org A Admin (Synthetic)",
      tenantId: ORG_A_TENANT_ID,
      instanceScope: "self_hosted_a",
      roles: ["TENANT_ADMIN", "FORM_MANAGER", "AUTHOR"],
      permissions: [
        "catalog.read",
        "catalog.download",
        "template.read",
        "template.create",
        "template.update",
        "template.clone",
        "template.publish",
        "template.export",
        "form.read",
        "organization.manage",
        "audit.read",
      ],
      authenticated: true,
      channel: "WEB",
    },
    orgAEmployee: {
      roleKey: "orgAEmployee",
      principalId: "u_org_a_linxia",
      displayName: "Lin Xia (Synthetic Org A Employee)",
      tenantId: ORG_A_TENANT_ID,
      instanceScope: "self_hosted_a",
      roles: ["APPLICANT"],
      permissions: [
        "catalog.read",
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
      authenticated: true,
      channel: "WEB",
    },
    orgBAdmin: {
      roleKey: "orgBAdmin",
      principalId: "u_org_b_admin",
      displayName: "Lanhe Org B Admin (Synthetic)",
      tenantId: ORG_B_TENANT_ID,
      instanceScope: "self_hosted_b",
      roles: ["TENANT_ADMIN", "FORM_MANAGER", "AUTHOR"],
      permissions: [
        "catalog.read",
        "catalog.download",
        "template.read",
        "template.create",
        "template.update",
        "template.clone",
        "template.publish",
        "template.export",
        "form.read",
        "organization.manage",
        "audit.read",
      ],
      authenticated: true,
      channel: "WEB",
    },
    orgBEmployee: {
      roleKey: "orgBEmployee",
      principalId: "u_org_b_su",
      displayName: "Su Wen (Synthetic Org B Employee)",
      tenantId: ORG_B_TENANT_ID,
      instanceScope: "self_hosted_b",
      roles: ["APPLICANT"],
      permissions: [
        "catalog.read",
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
      authenticated: true,
      channel: "WEB",
    },
    contributor: {
      roleKey: "contributor",
      principalId: "u_contrib_org_a",
      displayName: "Org A Outbound Contributor (Synthetic)",
      tenantId: ORG_A_TENANT_ID,
      instanceScope: "cross_instance",
      roles: ["CONTRIBUTOR", "FORM_MANAGER"],
      permissions: [
        "catalog.read",
        "template.read",
        "template.export",
        "contribution.create",
        "contribution.update",
        "contribution.withdraw",
      ],
      authenticated: true,
      channel: "OUTBOUND_CONTRIBUTION",
      outboundScopedToken: {
        tokenId: "ctb_tok_synth_001",
        audience: "https://catalog.example.test",
        scopes: ["contribution.create", "contribution.update", "contribution.withdraw"],
        expiresAt: "2026-12-26T00:00:00.000Z",
        derivedFromLocalSession: false,
      },
    },
    templateReviewer: {
      roleKey: "templateReviewer",
      principalId: "u_mod_he",
      displayName: "He Ming (Synthetic Catalog Reviewer)",
      tenantId: CATALOG_TENANT_ID,
      instanceScope: "catalog",
      roles: ["PLATFORM_MODERATOR", "REVIEWER"],
      permissions: [
        "catalog.read",
        "template.read",
        "contribution.review",
        "audit.read",
      ],
      authenticated: true,
      channel: "WEB",
    },
    orgIntakeStaff: {
      roleKey: "orgIntakeStaff",
      principalId: "u_hr_intake_a",
      displayName: "Org A Intake Staff (Synthetic)",
      tenantId: ORG_A_TENANT_ID,
      instanceScope: "self_hosted_a",
      roles: ["INTAKE_STAFF", "REVIEWER"],
      permissions: [
        "form.read",
        "attachment.read",
        "submission.status",
        "submission.review",
        "audit.read",
      ],
      authenticated: true,
      channel: "WEB",
    },
    personalAiAgent: {
      roleKey: "personalAiAgent",
      principalId: "agent_personal_synth",
      displayName: "Personal Assistant Agent (Synthetic)",
      tenantId: ORG_A_TENANT_ID,
      instanceScope: "cross_instance",
      roles: ["AGENT"],
      permissions: [
        "catalog.read",
        "form.read",
        "draft.read",
        "draft.write",
        "attachment.upload",
        "submission.prepare",
        "submission.status",
      ],
      authenticated: true,
      channel: "MCP",
      a2aId: {
        a2aId: "a2a://assistant.example.test/personal-synth-01",
        entityKind: "assistant",
        issuerOrigin: "https://assistant.example.test",
        localId: "personal-synth-01",
        verificationMethod: "ed25519-jwk",
        isLoginCredential: false,
        grantsUserDataAccess: false,
      },
    },
    intakeAiAgent: {
      roleKey: "intakeAiAgent",
      principalId: "agent_intake_synth",
      displayName: "Intake Precheck Agent (Synthetic)",
      tenantId: ORG_A_TENANT_ID,
      instanceScope: "self_hosted_a",
      roles: ["AGENT"],
      permissions: ["form.read", "submission.prepare", "submission.status"],
      authenticated: true,
      channel: "A2A",
      a2aId: {
        a2aId: "a2a://org-a.example.test/intake-assistant",
        entityKind: "agent",
        issuerOrigin: "https://org-a.example.test",
        localId: "intake-assistant",
        verificationMethod: "ed25519-jwk",
        isLoginCredential: false,
        grantsUserDataAccess: false,
      },
    },
  };
}

export function createSecondaryReviewer(): SyntheticActor {
  return {
    roleKey: "templateReviewer",
    principalId: "u_mod_shen_2",
    displayName: "Shen Yan (Synthetic Second Reviewer)",
    tenantId: CATALOG_TENANT_ID,
    instanceScope: "catalog",
    roles: ["PLATFORM_MODERATOR", "REVIEWER"],
    permissions: ["catalog.read", "template.read", "contribution.review", "audit.read"],
    authenticated: true,
    channel: "WEB",
  };
}

export function createOrgBIntakeStaff(): SyntheticActor {
  return {
    roleKey: "orgIntakeStaff",
    principalId: "u_hr_intake_b",
    displayName: "Org B Intake Staff (Synthetic)",
    tenantId: ORG_B_TENANT_ID,
    instanceScope: "self_hosted_b",
    roles: ["INTAKE_STAFF", "REVIEWER"],
    permissions: ["form.read", "attachment.read", "submission.status", "submission.review", "audit.read"],
    authenticated: true,
    channel: "WEB",
  };
}

export function createDelegationGrant(params: {
  grantId: Id;
  subject: Id;
  agent: string;
  audience: string;
  tenant: Id;
  resource: string;
  allowedActions: CatalogPermission[];
  allowedFields: string[];
  nowIso?: string;
  expiresIso?: string;
}): AgentDelegationGrant {
  return {
    grantId: params.grantId,
    subject: params.subject,
    agent: params.agent,
    audience: params.audience,
    tenant: params.tenant,
    resource: params.resource,
    allowedActions: params.allowedActions,
    allowedFields: params.allowedFields,
    issuedAt: params.nowIso ?? "2026-12-25T00:00:00.000Z",
    expiresAt: params.expiresIso ?? "2026-12-25T02:00:00.000Z",
    consentVersion: "v1",
  };
}

export function hasPermission(actor: SyntheticActor, permission: CatalogPermission): boolean {
  return actor.permissions.includes(permission);
}
