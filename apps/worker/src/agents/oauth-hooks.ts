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
import { negotiateLocale } from "../../../../packages/forms/src/model.ts";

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
  locale?: string | null,
): void {
  if (channel === "mcp" && !manifest.capabilities.mcp) {
    throw new AgentError(
      403,
      "CHANNEL_DISABLED",
      channelDisabledMessage("mcp", locale ?? "en", "form"),
      requestId,
    );
  }
  if (channel === "a2a" && !manifest.capabilities.a2a) {
    throw new AgentError(
      403,
      "CHANNEL_DISABLED",
      channelDisabledMessage("a2a", locale ?? "en", "form"),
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

/**
 * Localized CHANNEL_DISABLED texts (zh-CN, en, ja, es). Agent channels answer in the
 * request locale (payload/argument locale, else Accept-Language, else zh-CN).
 */
const CHANNEL_DISABLED_MESSAGES = {
  form: {
    mcp: {
      "zh-CN": "此表单未开启 MCP 入口。请改用网页表单继续办理。",
      en: "MCP is disabled for this form. Continue on the web form.",
      ja: "このフォームでは MCP 入口が無効になっています。Web フォームから続行してください。",
      es: "MCP está desactivado para este formulario. Continúa en el formulario web.",
    },
    a2a: {
      "zh-CN": "此表单未开启 A2A 入口。请改用网页表单继续办理。",
      en: "A2A is disabled for this form. Continue on the web form.",
      ja: "このフォームでは A2A 入口が無効になっています。Web フォームから続行してください。",
      es: "A2A está desactivado para este formulario. Continúa en el formulario web.",
    },
  },
  tenant: {
    mcp: {
      "zh-CN": "本机构未开启 MCP 入口。请改用网页表单。",
      en: "MCP channel is disabled for this tenant. Use the web form instead.",
      ja: "この組織では MCP 入口が無効になっています。代わりに Web フォームをご利用ください。",
      es: "El canal MCP está desactivado para esta organización. Usa el formulario web en su lugar.",
    },
    a2a: {
      "zh-CN": "本机构未开启 A2A 入口。请改用网页表单。",
      en: "A2A channel is disabled for this tenant. Use the web form instead.",
      ja: "この組織では A2A 入口が無効になっています。代わりに Web フォームをご利用ください。",
      es: "El canal A2A está desactivado para esta organización. Usa el formulario web en su lugar.",
    },
  },
} as const;

export function channelDisabledMessage(
  channel: AgentChannel,
  locale: string | null | undefined,
  scope: "form" | "tenant" = "form",
): string {
  const l = (locale ?? "").toLowerCase();
  const key = l.startsWith("zh") ? "zh-CN" : l.startsWith("ja") ? "ja" : l.startsWith("es") ? "es" : l.startsWith("en") ? "en" : "zh-CN";
  return CHANNEL_DISABLED_MESSAGES[scope][channel][key];
}

/** Picks the agent request locale: explicit locale if supported, otherwise Accept-Language. */
export function agentRequestLocale(explicit: unknown, acceptLanguage: string | null): string {
  if (explicit === "zh-CN" || explicit === "en" || explicit === "ja" || explicit === "es") return explicit;
  return negotiateLocale(acceptLanguage, ["zh-CN", "en", "ja", "es"], "zh-CN");
}
