// Worker HTTP handlers exported by G06 for G00 router integration (docs/engineering/integration.md).
// Exports: handleMcp, handleA2A, agentCard, handleFormManifest, protectedResourceMetadata, handleResourceDiscovery.
import {
  AgentError,
  negotiateLocale,
  type AgentCaseService,
  type AgentCatalogService,
  type AgentSimulationService,
  type OAuthDelegationHook,
  type VerifiedDomainRegistry,
  type VerifiedTenantOrigin,
} from "./contracts.ts";
import { discoverResource } from "./discovery.ts";
import { buildProtectedResourceMetadata, buildWwwAuthenticateHeader } from "./oauth-hooks.ts";
import { InMemoryAgentSimulationService } from "./simulation-service.ts";
import { A2AFormMcpServer } from "../../../../packages/adapters/mcp/src/server.ts";
import { buildAgentCard } from "../../../../packages/adapters/a2a/src/agent-card.ts";
import { A2AFormProtocolServer } from "../../../../packages/adapters/a2a/src/server.ts";

export interface AgentWorkerDeps {
  domains: VerifiedDomainRegistry;
  auth: OAuthDelegationHook;
  cases: AgentCaseService;
  catalog?: AgentCatalogService;
  simulations?: AgentSimulationService;
  toolProfile?: "core-v0.1" | "extended";
  mcpServer?: A2AFormMcpServer;
  a2aServer?: A2AFormProtocolServer;
}

function resolveTenant(request: Request, domains: VerifiedDomainRegistry, requestId: string): VerifiedTenantOrigin {
  const url = new URL(request.url);
  const origin = request.headers.get("x-a2aform-origin") ?? url.origin;
  const tenant = domains.resolveOrigin(origin);
  if (!tenant) {
    throw new AgentError(403, "UNVERIFIED_TENANT_ORIGIN", "Unverified tenant origin.", requestId);
  }
  return tenant;
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...(extraHeaders ?? {}),
    },
  });
}

/**
 * POST /mcp — MCP Streamable HTTP endpoint.
 */
export async function handleMcp(request: Request, deps: AgentWorkerDeps): Promise<Response> {
  const server = deps.mcpServer ?? new A2AFormMcpServer(deps);
  return server.handleRequest(request);
}

/**
 * POST /a2a — A2A v1.0.1 JSON-RPC 2.0 endpoint.
 */
export async function handleA2A(request: Request, deps: AgentWorkerDeps): Promise<Response> {
  const server = deps.a2aServer ?? new A2AFormProtocolServer(deps);
  return server.handleRequest(request);
}

/**
 * GET /.well-known/agent-card.json — A2A Agent Card (generic skills only, never enumerates private forms).
 */
export async function agentCard(request: Request, deps: AgentWorkerDeps): Promise<Response> {
  const requestId = request.headers.get("x-request-id") ?? `req_card_${Date.now()}`;
  if (request.method !== "GET") {
    return jsonResponse({ code: "METHOD_NOT_ALLOWED", message: "Use GET.", requestId }, 405, { Allow: "GET" });
  }
  try {
    const tenant = resolveTenant(request, deps.domains, requestId);
    if (!tenant.authConfigured) {
      return jsonResponse(
        { code: "AGENT_AUTH_NOT_CONFIGURED", message: "Agent authorization is not configured.", requestId },
        503,
        { "Cache-Control": "no-store" },
      );
    }
    if (!tenant.a2aEnabled) {
      return jsonResponse(
        { code: "CHANNEL_DISABLED", message: "A2A is disabled for this tenant.", requestId },
        404,
        { "Cache-Control": "no-store" },
      );
    }
    return jsonResponse(buildAgentCard(tenant), 200, { "Cache-Control": "public, max-age=300" });
  } catch (err) {
    const ae = err instanceof AgentError ? err : new AgentError(500, "INTERNAL_ERROR", "Failed to build agent card.", requestId);
    return jsonResponse(ae.toBody(), ae.status, { "Cache-Control": "no-store" });
  }
}

/**
 * GET /.well-known/oauth-protected-resource — OAuth 2.1 Protected Resource Metadata (RFC 9728).
 */
export async function protectedResourceMetadata(request: Request, deps: AgentWorkerDeps): Promise<Response> {
  const requestId = request.headers.get("x-request-id") ?? `req_prm_${Date.now()}`;
  if (request.method !== "GET") {
    return jsonResponse({ code: "METHOD_NOT_ALLOWED", message: "Use GET.", requestId }, 405, { Allow: "GET" });
  }
  try {
    const tenant = resolveTenant(request, deps.domains, requestId);
    if (!tenant.authConfigured) {
      return jsonResponse(
        { code: "AGENT_AUTH_NOT_CONFIGURED", message: "Agent authorization is not configured.", requestId },
        503,
        { "Cache-Control": "no-store" },
      );
    }
    return jsonResponse(buildProtectedResourceMetadata(tenant), 200, { "Cache-Control": "public, max-age=300" });
  } catch (err) {
    const ae = err instanceof AgentError ? err : new AgentError(500, "INTERNAL_ERROR", "Failed to build metadata.", requestId);
    return jsonResponse(ae.toBody(), ae.status, { "Cache-Control": "no-store" });
  }
}

/**
 * GET /api/v1/forms/{slug}/manifest — Same-origin machine-readable form manifest (AF-001, AF-002).
 * Public forms allow anonymous discovery without creating a case; private forms require auth and return no-store.
 */
export async function handleFormManifest(
  request: Request,
  slug: string,
  deps: AgentWorkerDeps,
): Promise<Response> {
  const requestId = request.headers.get("x-request-id") ?? `req_manifest_${Date.now()}`;
  if (request.method !== "GET") {
    return jsonResponse({ code: "METHOD_NOT_ALLOWED", message: "Use GET.", requestId }, 405, { Allow: "GET" });
  }
  try {
    const tenant = resolveTenant(request, deps.domains, requestId);
    const locale = negotiateLocale(request.headers.get("accept-language"), "zh-CN");
    const ctx = await deps.auth.resolveAgentPrincipal(request, tenant, {
      channel: "mcp",
      requiredScopes: ["form.read"],
      formSlug: slug,
      allowAnonymous: true,
    });
    const res = await deps.cases.getManifest(ctx, slug, locale);
    return jsonResponse(res.manifest, 200, {
      "Content-Language": res.locale,
      "Cache-Control": res.isPrivate ? "no-store" : "public, max-age=60",
    });
  } catch (err) {
    const ae = err instanceof AgentError ? err : new AgentError(500, "INTERNAL_ERROR", "Failed to load manifest.", requestId);
    const extra: Record<string, string> = { "Cache-Control": "no-store" };
    if (ae.status === 401) {
      const tenant = deps.domains.resolveOrigin(request.headers.get("x-a2aform-origin") ?? new URL(request.url).origin);
      if (tenant) extra["WWW-Authenticate"] = buildWwwAuthenticateHeader(tenant, ["form.read"]);
    }
    return jsonResponse(ae.toBody(), ae.status, extra);
  }
}

/**
 * GET /api/v1/agent/discover?url=... — Zero-side-effect multi-resource HTTPS link discovery handler (G06).
 * Safe for link previews and AI agents; never mutates business state and never leaks private data anonymously.
 */
export async function handleResourceDiscovery(
  request: Request,
  deps: AgentWorkerDeps,
): Promise<Response> {
  const requestId = request.headers.get("x-request-id") ?? `req_discover_${Date.now()}`;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonResponse({ code: "METHOD_NOT_ALLOWED", message: "Use GET or HEAD.", requestId }, 405, {
      Allow: "GET, HEAD",
    });
  }
  try {
    const tenant = resolveTenant(request, deps.domains, requestId);
    const reqUrl = new URL(request.url);
    const targetUrl = reqUrl.searchParams.get("url");
    if (!targetUrl) {
      throw new AgentError(400, "INVALID_INPUT", "Query parameter 'url' is required.", requestId);
    }
    const locale = negotiateLocale(reqUrl.searchParams.get("locale") ?? request.headers.get("accept-language"), "zh-CN");
    const ctx = await deps.auth.resolveAgentPrincipal(request, tenant, {
      channel: "mcp",
      requiredScopes: ["form.read"],
      allowAnonymous: true,
    });
    const fallbackSim = new InMemoryAgentSimulationService();
    const doc = await discoverResource({
      url: targetUrl,
      locale,
      domains: deps.domains,
      cases: deps.cases,
      catalog: deps.catalog ?? fallbackSim,
      simulations: deps.simulations ?? fallbackSim,
      ctx,
      requestId,
    });
    const isAuthDependent = Boolean(ctx.principalId) || doc.authRequired;
    return jsonResponse(request.method === "HEAD" ? null : doc, 200, {
      "Content-Language": locale,
      "Cache-Control": isAuthDependent ? "no-store" : "public, max-age=60",
    });
  } catch (err) {
    const ae = err instanceof AgentError ? err : new AgentError(500, "INTERNAL_ERROR", "Discovery failed.", requestId);
    const extra: Record<string, string> = { "Cache-Control": "no-store" };
    if (ae.status === 401) {
      const tenant = deps.domains.resolveOrigin(request.headers.get("x-a2aform-origin") ?? new URL(request.url).origin);
      if (tenant) extra["WWW-Authenticate"] = buildWwwAuthenticateHeader(tenant, ["form.read"]);
    }
    return jsonResponse(ae.toBody(), ae.status, extra);
  }
}

export * from "./contracts.ts";
export * from "./domain-resolver.ts";
export * from "./oauth-hooks.ts";
export * from "./idempotency.ts";
export * from "./prompt-safety.ts";
export * from "./simulation-service.ts";
export * from "./dual-agent.ts";
export * from "./discovery.ts";
