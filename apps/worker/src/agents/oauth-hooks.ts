// OAuth 2.1 delegated authorization hooks, Protected Resource Metadata, and channel gating.
import {
  AgentError,
  type AgentChannel,
  type AgentPrincipalContext,
  type AuthRequirement,
  type CaseRecord,
  type Manifest,
  type OAuthDelegationHook,
  type OAuthScope,
  type VerifiedTenantOrigin,
} from "./contracts.ts";

export const ALL_AGENT_SCOPES: readonly OAuthScope[] = [
  "form.read",
  "case.read",
  "case.write",
  "attachment.write",
  "case.check",
  "confirmation.request",
] as const;

export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  scopes_supported: readonly OAuthScope[];
  bearer_methods_supported: ["header"];
}

export function buildProtectedResourceMetadata(
  tenant: VerifiedTenantOrigin,
): ProtectedResourceMetadata {
  return {
    resource: tenant.origin,
    authorization_servers: [tenant.authorizationServer],
    scopes_supported: ALL_AGENT_SCOPES,
    bearer_methods_supported: ["header"],
  };
}

export function buildWwwAuthenticateHeader(
  tenant: VerifiedTenantOrigin,
  requiredScopes?: readonly OAuthScope[],
): string {
  const parts = [
    `resource_metadata="${tenant.origin}/.well-known/oauth-protected-resource"`,
  ];
  if (requiredScopes && requiredScopes.length > 0) {
    parts.push(`scope="${requiredScopes.join(" ")}"`);
  }
  return `Bearer ${parts.join(", ")}`;
}

/**
 * Checks tenant-level pre-publish readiness and channel switches (AF-041)
 * before delegating to G02's OAuthDelegationHook.
 */
export async function authorizeAgentRequest(
  request: Request,
  tenant: VerifiedTenantOrigin,
  authHook: OAuthDelegationHook,
  requirement: AuthRequirement,
  requestId = "req_auth",
): Promise<AgentPrincipalContext> {
  if (!tenant.authConfigured) {
    throw new AgentError(
      503,
      "AGENT_AUTH_NOT_CONFIGURED",
      "Delegated agent authorization service is not configured for this tenant.",
      requestId,
    );
  }

  if (requirement.channel === "mcp" && !tenant.mcpEnabled) {
    throw new AgentError(
      403,
      "CHANNEL_DISABLED",
      "MCP channel is disabled for this tenant. Use the web form instead.",
      requestId,
    );
  }

  if (requirement.channel === "a2a" && !tenant.a2aEnabled) {
    throw new AgentError(
      403,
      "CHANNEL_DISABLED",
      "A2A channel is disabled for this tenant. Use the web form instead.",
      requestId,
    );
  }

  return authHook.resolveAgentPrincipal(request, tenant, requirement);
}

/**
 * Enforces form-level capability switches (AF-041).
 */
export function assertFormChannelEnabled(
  manifest: Manifest,
  channel: AgentChannel,
  requestId = "req_cap",
): void {
  if (channel === "mcp" && !manifest.capabilities.mcp) {
    throw new AgentError(
      403,
      "CHANNEL_DISABLED",
      "MCP is disabled for this form. Continue on the web form.",
      requestId,
    );
  }
  if (channel === "a2a" && !manifest.capabilities.a2a) {
    throw new AgentError(
      403,
      "CHANNEL_DISABLED",
      "A2A is disabled for this form. Continue on the web form.",
      requestId,
    );
  }
}

/**
 * Defense-in-depth projection: strips any webOnly field values and attachments
 * before returning case data to an agent channel (AF-012).
 */
export function sanitizeCaseForAgent(record: CaseRecord, manifest?: Manifest): CaseRecord {
  const effectiveManifest = record.manifest ?? manifest;
  if (!effectiveManifest) return record;

  const webOnlyKeys = new Set(
    effectiveManifest.fields.filter((f) => f.webOnly).map((f) => f.key),
  );
  if (webOnlyKeys.size === 0) return record;

  const filteredFields: CaseRecord["fields"] = {};
  for (const [k, v] of Object.entries(record.fields)) {
    if (!webOnlyKeys.has(k)) {
      filteredFields[k] = v;
    }
  }

  const filteredAttachments = record.attachments.filter((a) => !webOnlyKeys.has(a.key));

  return {
    ...record,
    fields: filteredFields,
    attachments: filteredAttachments,
  };
}
