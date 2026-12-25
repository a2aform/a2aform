// MCP Streamable HTTP JSON-RPC 2.0 server for A2A Form (2025-06-18 / 2025-03-26).
// - Preserves 100% backward compatibility with the 8 v0.1 core tools (default tools/list when no extended profile is configured).
// - Exposes all 30 tools (8 core + 22 extended) when toolProfile="extended", catalog/simulations injected, or client opts in.
// - Enforces: zero-side-effect 8-resource discovery, hard simulation isolation (403 SIMULATION_ONLY),
//   prompt-injection sanitization, delegated OAuth checks, confirmation invalidation & anti-forgery,
//   and repeated-group single-item correction with 2nd browser confirmation.

import {
  A2A_FORM_EXTENSION_NAMESPACE,
  A2A_FORM_EXTENSION_VERSION,
  AgentError,
  buildWebFallback,
  negotiateLocale,
  type AgentCaseService,
  type AgentCatalogService,
  type AgentSimulationService,
  type FieldValue,
  type GroupItemValue,
  type Locale,
  type OAuthDelegationHook,
  type OAuthScope,
  type VerifiedDomainRegistry,
  type VerifiedTenantOrigin,
} from "../../../../apps/worker/src/agents/contracts.ts";
import {
  discoverResource,
  explainFormField,
  summarizeFormRequirements,
  summarizeSupportedActions,
} from "../../../../apps/worker/src/agents/discovery.ts";
import {
  assertFormUrlOriginAllowed,
  resolveFormUrl,
  resolveResourceUrl,
} from "../../../../apps/worker/src/agents/domain-resolver.ts";
import { IntakeAgentService } from "../../../../apps/worker/src/agents/dual-agent.ts";
import { AdapterIdempotencyStore } from "../../../../apps/worker/src/agents/idempotency.ts";
import {
  agentRequestLocale,
  assertFormChannelEnabled,
  authorizeAgentRequest,
  buildWwwAuthenticateHeader,
  channelDisabledMessage,
  sanitizeCaseForAgent,
} from "../../../../apps/worker/src/agents/oauth-hooks.ts";
import {
  assertSafeAgentArguments,
  sanitizeCatalogItemsForAgent,
  sanitizeCorrectionForAgent,
  sanitizeDefinitionSpecForAgent,
  sanitizeManifestForAgent,
  UNTRUSTED_DATA_NOTICE,
} from "../../../../apps/worker/src/agents/prompt-safety.ts";
import { InMemoryAgentSimulationService } from "../../../../apps/worker/src/agents/simulation-service.ts";
import {
  ALL_MCP_TOOL_MAP,
  ALL_MCP_TOOLS,
  CORE_MCP_TOOLS,
  FORBIDDEN_CONFIRMATION_OPERATIONS,
  FORBIDDEN_CONTRIBUTION_OPERATIONS,
  FORBIDDEN_SIMULATION_ESCALATION_OPERATIONS,
  type McpToolName,
} from "./tools.ts";
import { fileStorageMessage } from "../../../adapters/files/unavailable.ts";

export interface McpServerDeps {
  domains: VerifiedDomainRegistry;
  auth: OAuthDelegationHook;
  cases: AgentCaseService;
  catalog?: AgentCatalogService;
  simulations?: AgentSimulationService;
  toolProfile?: "core-v0.1" | "extended";
  idempotency?: AdapterIdempotencyStore;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26"];
const GROUP_PATH_RE = /^([a-zA-Z][a-zA-Z0-9_]{0,63})\[(\d+)\]\.([a-zA-Z][a-zA-Z0-9_]{0,63})$/;

function jsonRpcResult(id: string | number | null | undefined, result: unknown, status = 200): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: id ?? null, result }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function jsonRpcError(
  id: string | number | null | undefined,
  code: number,
  message: string,
  data?: unknown,
  httpStatus = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: id ?? null,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    }),
    {
      status: httpStatus,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ...(extraHeaders ?? {}),
      },
    },
  );
}

function toolSuccess(structuredContent: unknown, summaryText?: string) {
  return {
    isError: false,
    content: [
      {
        type: "text",
        text: summaryText ?? JSON.stringify(structuredContent),
      },
    ],
    structuredContent,
  };
}

function toolError(err: AgentError, extra?: Record<string, unknown>) {
  const payload = { ...err.toBody(), ...(extra ?? {}) };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function assertNotSimulationId(caseId: string, requestId: string): void {
  if (caseId.startsWith("sim_")) {
    throw new AgentError(
      403,
      "SIMULATION_ONLY",
      "Simulation sessions cannot be used with formal application, attachment, confirmation, or receipt tools.",
      requestId,
      "caseId",
    );
  }
}

export class A2AFormMcpServer {
  private readonly deps: McpServerDeps;
  private readonly idempotency: AdapterIdempotencyStore;
  private readonly catalog: AgentCatalogService;
  private readonly simulations: AgentSimulationService;
  private readonly intake: IntakeAgentService;
  private readonly defaultExtended: boolean;

  constructor(deps: McpServerDeps) {
    this.deps = deps;
    this.idempotency = deps.idempotency ?? new AdapterIdempotencyStore();
    const builtIn = new InMemoryAgentSimulationService();
    this.catalog = deps.catalog ?? builtIn;
    this.simulations = deps.simulations ?? builtIn;
    this.intake = new IntakeAgentService({ executionMode: "deterministic-simulator" });
    this.defaultExtended =
      deps.toolProfile === "extended" ||
      (deps.toolProfile === undefined && (deps.catalog !== undefined || deps.simulations !== undefined));
  }

  private resolveTenantFromRequest(request: Request, requestId: string): VerifiedTenantOrigin {
    const url = new URL(request.url);
    const origin = request.headers.get("x-a2aform-origin") ?? url.origin;
    const tenant = this.deps.domains.resolveOrigin(origin);
    if (!tenant) {
      throw new AgentError(403, "UNVERIFIED_TENANT_ORIGIN", "Unverified tenant origin.", requestId);
    }
    return tenant;
  }

  private useExtendedToolList(request: Request, params?: Record<string, unknown>): boolean {
    if (params?.profile === "extended" || params?.includeExtended === true) return true;
    if (params?.profile === "core-v0.1") return false;
    const headerProfile = request.headers.get("x-a2aform-mcp-profile")?.toLowerCase();
    if (headerProfile === "core-v0.1") return false;
    if (headerProfile === "extended") return true;
    return this.defaultExtended;
  }

  async handleRequest(request: Request): Promise<Response> {
    const requestId = request.headers.get("x-request-id") ?? `req_mcp_${Date.now()}`;

    if (request.method !== "POST") {
      return new Response(JSON.stringify({ code: "METHOD_NOT_ALLOWED", message: "Use POST for MCP Streamable HTTP.", requestId }), {
        status: 405,
        headers: { "Content-Type": "application/json; charset=utf-8", Allow: "POST" },
      });
    }

    let tenant: VerifiedTenantOrigin;
    try {
      tenant = this.resolveTenantFromRequest(request, requestId);
    } catch (err) {
      const ae = err instanceof AgentError ? err : new AgentError(403, "UNVERIFIED_TENANT_ORIGIN", "Unverified origin.", requestId);
      return jsonRpcError(null, -32001, ae.message, ae.toBody(), ae.status);
    }

    // Tenant-level pre-publish & channel gate (AF-041)
    if (!tenant.authConfigured) {
      const ae = new AgentError(503, "AGENT_AUTH_NOT_CONFIGURED", "Agent authorization service is not configured.", requestId);
      return jsonRpcError(null, -32003, ae.message, ae.toBody(), 503);
    }
    if (!tenant.mcpEnabled) {
      const ae = new AgentError(403, "CHANNEL_DISABLED", channelDisabledMessage("mcp", agentRequestLocale(undefined, request.headers.get("accept-language")), "tenant"), requestId);
      return jsonRpcError(null, -32003, ae.message, ae.toBody(), 403);
    }

    let rpc: JsonRpcRequest;
    try {
      rpc = (await request.json()) as JsonRpcRequest;
    } catch {
      return jsonRpcError(null, -32700, "Parse error: invalid JSON.", undefined, 400);
    }

    if (!rpc || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") {
      return jsonRpcError(rpc?.id ?? null, -32600, "Invalid JSON-RPC 2.0 request.", undefined, 400);
    }

    if (rpc.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }

    if (rpc.method === "ping") {
      return jsonRpcResult(rpc.id, {});
    }

    if (rpc.method === "initialize") {
      const requestedVersion = typeof rpc.params?.protocolVersion === "string" ? rpc.params.protocolVersion : SUPPORTED_PROTOCOL_VERSIONS[0]!;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
        ? requestedVersion
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      const activeProfile = this.useExtendedToolList(request, rpc.params) ? "extended" : "core-v0.1";
      return jsonRpcResult(rpc.id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          experimental: {
            [A2A_FORM_EXTENSION_NAMESPACE]: {
              namespace: A2A_FORM_EXTENSION_NAMESPACE,
              version: A2A_FORM_EXTENSION_VERSION,
              profiles: ["core-v0.1", "extended"],
              activeProfile,
              simulationIsolated: true,
              browserConfirmationRequired: true,
              autoSubmitForbidden: true,
              autoContributionForbidden: true,
            },
          },
        },
        serverInfo: {
          name: "a2aform-mcp",
          version: "0.2.0",
        },
      });
    }

    if (rpc.method === "tools/list") {
      const extended = this.useExtendedToolList(request, rpc.params);
      const list = extended ? ALL_MCP_TOOLS : CORE_MCP_TOOLS;
      return jsonRpcResult(rpc.id, {
        tools: list.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: t.annotations,
          ...(extended
            ? {
                outputSchema: t.outputSchema,
                _meta: {
                  [A2A_FORM_EXTENSION_NAMESPACE]: {
                    namespace: A2A_FORM_EXTENSION_NAMESPACE,
                    version: A2A_FORM_EXTENSION_VERSION,
                    category: t.category,
                    requiredScopes: t.requiredScopes,
                    allowAnonymous: Boolean(t.allowAnonymous),
                    hasSideEffects: t.hasSideEffects,
                    idempotent: t.idempotent,
                    recoverableErrorCodes: t.recoverableErrorCodes,
                    localizedDescriptions: t.localizedDescriptions,
                  },
                },
              }
            : {}),
        })),
      });
    }

    if (rpc.method === "tools/call") {
      const toolName = rpc.params?.name;
      const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
      if (typeof toolName !== "string") {
        return jsonRpcError(rpc.id, -32602, "Missing tool name in tools/call.", undefined, 400);
      }

      if (FORBIDDEN_CONFIRMATION_OPERATIONS.has(toolName)) {
        const ae = new AgentError(
          403,
          "AGENT_CONFIRMATION_FORBIDDEN",
          "Agents are prohibited from performing final confirmation, review, or withdrawal actions.",
          requestId,
        );
        return jsonRpcResult(rpc.id, toolError(ae));
      }

      if (FORBIDDEN_CONTRIBUTION_OPERATIONS.has(toolName)) {
        const ae = new AgentError(
          403,
          "AGENT_CONTRIBUTION_FORBIDDEN",
          "Agents are prohibited from automatically submitting or publishing public template contributions.",
          requestId,
        );
        return jsonRpcResult(rpc.id, toolError(ae));
      }

      if (FORBIDDEN_SIMULATION_ESCALATION_OPERATIONS.has(toolName)) {
        const ae = new AgentError(
          403,
          "SIMULATION_ONLY",
          "Simulation sessions cannot be escalated, converted, or submitted to official intake.",
          requestId,
        );
        return jsonRpcResult(rpc.id, toolError(ae));
      }

      const def = ALL_MCP_TOOL_MAP.get(toolName);
      if (!def) {
        return jsonRpcError(rpc.id, -32601, `Unknown tool: ${toolName}`, undefined, 404);
      }

      try {
        const result = await this.executeTool(request, tenant, def.name, args, requestId);
        return jsonRpcResult(rpc.id, result);
      } catch (err) {
        if (err instanceof AgentError) {
          if (err.status === 401) {
            return jsonRpcError(
              rpc.id,
              -32001,
              err.message,
              err.toBody(),
              401,
              { "WWW-Authenticate": buildWwwAuthenticateHeader(tenant, def.requiredScopes) },
            );
          }
          if (err.code === "FILE_STORAGE_UNAVAILABLE") {
            const loc = ["zh-CN", "en", "ja", "es"].includes(args.locale as string)
              ? (args.locale as string)
              : negotiateLocale(request.headers.get("accept-language"), "zh-CN");
            const localized = new AgentError(err.status, err.code, fileStorageMessage(loc, "upload"), err.requestId, err.key);
            return jsonRpcResult(rpc.id, toolError(localized));
          }
          if (err.code === "CHANNEL_DISABLED" || /^(MCP|A2A)( channel| access)? is disabled/.test(err.message)) {
            const localized = new AgentError(err.status, err.code, channelDisabledMessage("mcp", agentRequestLocale(args.locale, request.headers.get("accept-language")), /tenant/.test(err.message) ? "tenant" : "form"), err.requestId, err.key);
            return jsonRpcResult(rpc.id, toolError(localized));
          }
          return jsonRpcResult(rpc.id, toolError(err));
        }
        const unexpected = new AgentError(500, "INTERNAL_ERROR", "Unexpected MCP adapter error.", requestId);
        return jsonRpcResult(rpc.id, toolError(unexpected));
      }
    }

    return jsonRpcError(rpc.id, -32601, `Method not found: ${rpc.method}`, undefined, 404);
  }

  private async resolveOfficialFormUrl(
    rawUrl: string,
    request: Request,
    tenant: VerifiedTenantOrigin,
    requestId: string,
  ): Promise<{ slug: string; canonicalFormUrl: string }> {
    // Reject simulation / catalog / guide / template URLs passed into official case creation!
    let parsedRes;
    try {
      parsedRes = resolveResourceUrl(rawUrl, this.deps.domains, requestId);
    } catch {
      parsedRes = null;
    }
    if (parsedRes && parsedRes.routeKind === "simulation") {
      throw new AgentError(
        403,
        "SIMULATION_ONLY",
        "Simulation URLs are practice-only and cannot create formal applications or submissions.",
        requestId,
      );
    }
    if (
      parsedRes &&
      (parsedRes.routeKind === "public_index" ||
        parsedRes.routeKind === "catalog_item" ||
        parsedRes.routeKind === "guide" ||
        parsedRes.routeKind === "template_detail" ||
        parsedRes.routeKind === "downloadable_template")
    ) {
      throw new AgentError(
        403,
        "LICENSE_RESTRICTED",
        `Resource type '${parsedRes.routeKind}' is for discovery/template reuse only and cannot accept official applications.`,
        requestId,
      );
    }

    const resolved = resolveFormUrl(rawUrl, this.deps.domains, requestId);
    if (resolved.tenant.tenantId !== tenant.tenantId) {
      throw new AgentError(
        403,
        "CROSS_TENANT_FORM_URL",
        "formUrl does not belong to this verified tenant instance.",
        requestId,
      );
    }
    await assertFormUrlOriginAllowed(rawUrl, request, tenant, this.deps.domains, requestId);
    return { slug: resolved.slug, canonicalFormUrl: resolved.canonicalFormUrl };
  }

  private async executeTool(
    request: Request,
    tenant: VerifiedTenantOrigin,
    toolName: McpToolName,
    args: Record<string, unknown>,
    requestId: string,
  ) {
    const allowUrlArg = toolName === "discover_form" || toolName === "get_supported_actions";
    assertSafeAgentArguments(args, requestId, { allowUrlArg });

    const def = ALL_MCP_TOOL_MAP.get(toolName)!;
    const headerLocale = negotiateLocale(request.headers.get("accept-language"), "zh-CN");
    const locale: Locale =
      args.locale === "zh-CN" || args.locale === "en" || args.locale === "ja" || args.locale === "es"
        ? args.locale
        : headerLocale;

    // Resolve official formUrl for form-scoped tools
    let resolvedSlug: string | undefined;
    let resolvedFormUrl: string | undefined;
    if (
      toolName === "get_form" ||
      toolName === "list_my_cases" ||
      toolName === "create_case" ||
      toolName === "create_draft"
    ) {
      if (typeof args.formUrl !== "string") {
        throw new AgentError(400, "INVALID_INPUT", "formUrl is required.", requestId);
      }
      const r = await this.resolveOfficialFormUrl(args.formUrl, request, tenant, requestId);
      resolvedSlug = r.slug;
      resolvedFormUrl = r.canonicalFormUrl;
    }

    // Validate caseId is not a simulation session ID on formal case tools
    const caseIdArg = typeof args.caseId === "string" ? args.caseId : undefined;
    if (caseIdArg) {
      assertNotSimulationId(caseIdArg, requestId);
    }

    // Dynamic scope requirements for update_correction (requires attachment.write if attachment provided)
    const requiredScopes: OAuthScope[] = [...def.requiredScopes];
    if (toolName === "update_correction" && args.attachment) {
      requiredScopes.push("attachment.write");
    }
    if (toolName === "list_required_documents" && caseIdArg && !requiredScopes.includes("case.read")) {
      requiredScopes.push("case.read");
    }

    const allowAnonymous =
      toolName === "list_required_documents" ? !caseIdArg : def.allowAnonymous;

    const ctx = await authorizeAgentRequest(
      request,
      tenant,
      this.deps.auth,
      {
        channel: "mcp",
        requiredScopes,
        formSlug: resolvedSlug,
        caseId: caseIdArg,
        allowAnonymous,
      },
      requestId,
    );

    switch (toolName) {
      // ==================== CORE 8 TOOLS ====================
      case "get_form": {
        const res = await this.deps.cases.getManifest(ctx, resolvedSlug!, locale);
        try {
          assertFormChannelEnabled(res.manifest, "mcp", requestId, locale);
        } catch (err) {
          if (err instanceof AgentError) {
            return toolError(err, {
              fallback: buildWebFallback(resolvedFormUrl!, err.code, locale, res.manifest),
            });
          }
          throw err;
        }
        const { manifest: cleanManifest, warnings } = sanitizeManifestForAgent(res.manifest);
        return toolSuccess({
          formUrl: resolvedFormUrl,
          locale: res.locale,
          manifest: cleanManifest,
          ...(warnings.length > 0 ? { securityWarnings: warnings, untrustedDataNotice: UNTRUSTED_DATA_NOTICE } : {}),
        });
      }

      case "list_my_cases": {
        const cursor = typeof args.cursor === "string" ? args.cursor : undefined;
        const list = await this.deps.cases.listMyCases(ctx, resolvedSlug!, cursor);
        const priorityRank = (s: string) => (s === "NEEDS_INFO" ? 0 : s === "DRAFT" ? 1 : 2);
        const sorted = [...list.items].sort((a, b) => priorityRank(a.status) - priorityRank(b.status));
        return toolSuccess({
          formUrl: resolvedFormUrl,
          items: sorted,
          ...(list.nextCursor ? { nextCursor: list.nextCursor } : {}),
        });
      }

      case "get_case": {
        if (!caseIdArg) {
          throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
        }
        const res = await this.deps.cases.getCase(ctx, caseIdArg, locale);
        return toolSuccess({
          locale: res.locale,
          case: sanitizeCaseForAgent(res.record, undefined, ctx.allowedFieldKeys),
        });
      }

      case "create_case": {
        if (typeof args.formVersion !== "number" || !Number.isInteger(args.formVersion) || args.formVersion < 1) {
          throw new AgentError(400, "INVALID_INPUT", "formVersion must be a positive integer.", requestId);
        }
        const intentScope = `mcp:create_case:${ctx.principalId}:${resolvedSlug}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          slug: resolvedSlug,
          formVersion: args.formVersion,
        });
        const created = await this.deps.cases.createCase(ctx, resolvedSlug!, args.formVersion, idemKey);
        return toolSuccess({ case: sanitizeCaseForAgent(created, undefined, ctx.allowedFieldKeys) });
      }

      case "patch_case": {
        if (
          !caseIdArg ||
          typeof args.version !== "number" ||
          !Number.isInteger(args.version) ||
          typeof args.fields !== "object" ||
          args.fields === null ||
          Array.isArray(args.fields)
        ) {
          throw new AgentError(400, "INVALID_INPUT", "caseId, integer version, and fields object are required.", requestId);
        }
        const fields = args.fields as Record<string, FieldValue>;
        const intentScope = `mcp:patch_case:${ctx.principalId}:${caseIdArg}:${args.version}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          caseId: caseIdArg,
          version: args.version,
          fields,
        });
        const updated = await this.deps.cases.patchCase(ctx, caseIdArg, args.version, fields, idemKey);
        return toolSuccess({ case: sanitizeCaseForAgent(updated, undefined, ctx.allowedFieldKeys) });
      }

      case "upload_attachment": {
        if (
          !caseIdArg ||
          typeof args.version !== "number" ||
          !Number.isInteger(args.version) ||
          typeof args.key !== "string" ||
          typeof args.fileName !== "string" ||
          typeof args.mediaType !== "string" ||
          typeof args.contentBase64 !== "string"
        ) {
          throw new AgentError(
            400,
            "INVALID_INPUT",
            "caseId, version, key, fileName, mediaType, and contentBase64 are required.",
            requestId,
          );
        }
        const bytes = Uint8Array.from(atob(args.contentBase64), (c) => c.charCodeAt(0));
        const intentScope = `mcp:upload_attachment:${ctx.principalId}:${caseIdArg}:${args.version}:${args.key}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          caseId: caseIdArg,
          version: args.version,
          key: args.key,
          fileName: args.fileName,
          mediaType: args.mediaType,
          size: bytes.byteLength,
        });
        const updated = await this.deps.cases.uploadAttachment(
          ctx,
          caseIdArg,
          args.version,
          args.key,
          { fileName: args.fileName, mediaType: args.mediaType, bytes },
          idemKey,
        );
        return toolSuccess({ case: sanitizeCaseForAgent(updated, undefined, ctx.allowedFieldKeys) });
      }

      case "precheck_case": {
        if (!caseIdArg || typeof args.version !== "number" || !Number.isInteger(args.version)) {
          throw new AgentError(400, "INVALID_INPUT", "caseId and integer version are required.", requestId);
        }
        const intentScope = `mcp:precheck_case:${ctx.principalId}:${caseIdArg}:${args.version}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          caseId: caseIdArg,
          version: args.version,
          locale,
        });
        const res = await this.deps.cases.precheckCase(ctx, caseIdArg, args.version, locale, idemKey);
        return toolSuccess({
          locale: res.locale,
          precheck: res.precheck,
        });
      }

      case "request_confirmation": {
        if (
          !caseIdArg ||
          typeof args.version !== "number" ||
          !Number.isInteger(args.version) ||
          typeof args.precheckId !== "string"
        ) {
          throw new AgentError(400, "INVALID_INPUT", "caseId, integer version, and precheckId are required.", requestId);
        }
        const intentScope = `mcp:request_confirmation:${ctx.principalId}:${caseIdArg}:${args.version}:${args.precheckId}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          caseId: caseIdArg,
          version: args.version,
          precheckId: args.precheckId,
        });
        const confirmation = await this.deps.cases.requestConfirmation(
          ctx,
          caseIdArg,
          args.version,
          args.precheckId,
          idemKey,
        );
        return toolSuccess({
          confirmation,
          applicantActionRequired: true,
          note:
            locale === "zh-CN"
              ? "请本人在浏览器打开 confirmationUrl 核对内容并点击“确认并提交”。助手不会代为提交。"
              : "The applicant must open confirmationUrl in their browser, review the submission, and click Confirm and Submit. The agent cannot submit on their behalf.",
        });
      }

      // ==================== EXTENDED 22 TOOLS ====================
      case "search_forms": {
        const res = await this.catalog.searchCatalog(
          {
            q: typeof args.q === "string" ? args.q : undefined,
            country: typeof args.country === "string" ? args.country : undefined,
            category: typeof args.category === "string" ? args.category : undefined,
            lang: typeof args.lang === "string" ? args.lang : undefined,
            kind: typeof args.kind === "string" ? (args.kind as never) : undefined,
            year: typeof args.year === "number" ? args.year : undefined,
            downloadable: typeof args.downloadable === "boolean" ? args.downloadable : undefined,
            simulatable: typeof args.simulatable === "boolean" ? args.simulatable : undefined,
            cursor: typeof args.cursor === "string" ? args.cursor : undefined,
            limit: typeof args.limit === "number" ? args.limit : undefined,
          },
          locale,
        );
        const { items, warnings } = sanitizeCatalogItemsForAgent(res.items);
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          items,
          ...(res.nextCursor ? { nextCursor: res.nextCursor } : {}),
          indexVersion: res.indexVersion,
          etag: res.etag,
          untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
          securityWarnings: warnings,
        });
      }

      case "discover_form": {
        if (typeof args.url !== "string" || !args.url) {
          throw new AgentError(400, "INVALID_INPUT", "url is required.", requestId);
        }
        await assertFormUrlOriginAllowed(args.url, request, tenant, this.deps.domains, requestId);
        const doc = await discoverResource({
          url: args.url,
          locale,
          domains: this.deps.domains,
          cases: this.deps.cases,
          catalog: this.catalog,
          simulations: this.simulations,
          ctx,
          requestId,
        });
        return toolSuccess(doc);
      }

      case "get_form_schema": {
        if (typeof args.formUrl === "string") {
          const parsed = resolveResourceUrl(args.formUrl, this.deps.domains, requestId);
          await assertFormUrlOriginAllowed(args.formUrl, request, tenant, this.deps.domains, requestId);
          if (parsed.routeKind === "official_form" && parsed.slug) {
            const m = await this.deps.cases.getManifest(ctx, parsed.slug, locale);
            assertFormChannelEnabled(m.manifest, "mcp", requestId, locale);
            const clean = sanitizeManifestForAgent(m.manifest);
            return toolSuccess({
              extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
              resourceType: "official_form",
              canonicalUrl: parsed.canonicalUrl,
              locale: m.locale,
              schema: clean.manifest,
              untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
              securityWarnings: clean.warnings,
            });
          }
          if (parsed.resourceId) {
            const defSpec = await this.catalog.getTemplateDefinition(parsed.resourceId);
            if (!defSpec) {
              throw new AgentError(404, "CATALOG_RESOURCE_NOT_FOUND", `Schema not found for '${parsed.resourceId}'.`, requestId);
            }
            const cleanDef = sanitizeDefinitionSpecForAgent(defSpec);
            return toolSuccess({
              extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
              resourceType: parsed.routeKind === "simulation" ? "simulation" : "template_detail",
              canonicalUrl: parsed.canonicalUrl,
              locale,
              schema: cleanDef.definition,
              untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
              securityWarnings: cleanDef.warnings,
            });
          }
        }
        if (typeof args.resourceId === "string" && args.resourceId) {
          const defSpec = await this.catalog.getTemplateDefinition(args.resourceId);
          if (!defSpec) {
            throw new AgentError(404, "CATALOG_RESOURCE_NOT_FOUND", `Template/simulation schema not found: ${args.resourceId}`, requestId);
          }
          const cleanDef = sanitizeDefinitionSpecForAgent(defSpec);
          return toolSuccess({
            extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
            resourceType: "simulation",
            resourceId: args.resourceId,
            locale,
            schema: cleanDef.definition,
            untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
            securityWarnings: cleanDef.warnings,
          });
        }
        throw new AgentError(400, "INVALID_INPUT", "Either formUrl or resourceId is required.", requestId);
      }

      case "get_form_requirements": {
        if (typeof args.formUrl === "string") {
          const parsed = resolveResourceUrl(args.formUrl, this.deps.domains, requestId);
          await assertFormUrlOriginAllowed(args.formUrl, request, tenant, this.deps.domains, requestId);
          if (parsed.routeKind === "official_form" && parsed.slug) {
            const m = await this.deps.cases.getManifest(ctx, parsed.slug, locale);
            assertFormChannelEnabled(m.manifest, "mcp", requestId, locale);
            return toolSuccess(
              summarizeFormRequirements({
                canonicalUrl: parsed.canonicalUrl,
                resourceType: "official_form",
                locale: m.locale,
                manifest: m.manifest,
              }),
            );
          }
          if (parsed.resourceId) {
            const defSpec = await this.catalog.getTemplateDefinition(parsed.resourceId);
            if (!defSpec) {
              throw new AgentError(404, "CATALOG_RESOURCE_NOT_FOUND", `Requirements not found for '${parsed.resourceId}'.`, requestId);
            }
            return toolSuccess(
              summarizeFormRequirements({
                canonicalUrl: parsed.canonicalUrl,
                resourceType: parsed.routeKind === "simulation" ? "simulation" : "template_detail",
                locale,
                definition: defSpec,
              }),
            );
          }
        }
        if (typeof args.resourceId === "string" && args.resourceId) {
          const defSpec = await this.catalog.getTemplateDefinition(args.resourceId);
          if (!defSpec) {
            throw new AgentError(404, "CATALOG_RESOURCE_NOT_FOUND", `Requirements not found for '${args.resourceId}'.`, requestId);
          }
          return toolSuccess(
            summarizeFormRequirements({
              canonicalUrl: `${tenant.origin}/simulate/${args.resourceId}`,
              resourceType: "simulation",
              locale,
              definition: defSpec,
            }),
          );
        }
        throw new AgentError(400, "INVALID_INPUT", "Either formUrl or resourceId is required.", requestId);
      }

      case "explain_field": {
        if (typeof args.fieldPath !== "string" || !args.fieldPath) {
          throw new AgentError(400, "INVALID_INPUT", "fieldPath is required.", requestId);
        }
        if (typeof args.formUrl === "string") {
          const parsed = resolveResourceUrl(args.formUrl, this.deps.domains, requestId);
          await assertFormUrlOriginAllowed(args.formUrl, request, tenant, this.deps.domains, requestId);
          if (parsed.routeKind === "official_form" && parsed.slug) {
            const m = await this.deps.cases.getManifest(ctx, parsed.slug, locale);
            return toolSuccess(
              explainFormField({ fieldPath: args.fieldPath, locale: m.locale, manifest: m.manifest, requestId }),
            );
          }
          if (parsed.resourceId) {
            const defSpec = await this.catalog.getTemplateDefinition(parsed.resourceId);
            if (!defSpec) {
              throw new AgentError(404, "CATALOG_RESOURCE_NOT_FOUND", `Resource not found: ${parsed.resourceId}`, requestId);
            }
            return toolSuccess(
              explainFormField({ fieldPath: args.fieldPath, locale, definition: defSpec, requestId }),
            );
          }
        }
        if (typeof args.resourceId === "string" && args.resourceId) {
          const defSpec = await this.catalog.getTemplateDefinition(args.resourceId);
          if (!defSpec) {
            throw new AgentError(404, "CATALOG_RESOURCE_NOT_FOUND", `Resource not found: ${args.resourceId}`, requestId);
          }
          return toolSuccess(
            explainFormField({ fieldPath: args.fieldPath, locale, definition: defSpec, requestId }),
          );
        }
        throw new AgentError(400, "INVALID_INPUT", "Either formUrl or resourceId is required.", requestId);
      }

      case "get_supported_actions": {
        if (typeof args.url !== "string" || !args.url) {
          throw new AgentError(400, "INVALID_INPUT", "url is required.", requestId);
        }
        await assertFormUrlOriginAllowed(args.url, request, tenant, this.deps.domains, requestId);
        const doc = await discoverResource({
          url: args.url,
          locale,
          domains: this.deps.domains,
          cases: this.deps.cases,
          catalog: this.catalog,
          simulations: this.simulations,
          ctx,
          requestId,
        });
        return toolSuccess(summarizeSupportedActions(doc));
      }

      case "start_simulation": {
        if (typeof args.scenarioId !== "string" || !args.scenarioId) {
          throw new AgentError(400, "INVALID_INPUT", "scenarioId is required.", requestId);
        }
        const mode = args.mode === "self_practice" ? "self_practice" : "dual_agent";
        const started = await this.simulations.startSimulation({
          scenarioId: args.scenarioId,
          mode,
          locale,
          loadTypicalErrors: args.loadTypicalErrors === true,
        });
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          session: started.session,
          initialResult: started.initialResult,
          executionMode: started.executionMode,
          formalSideEffectsCount: started.formalSideEffectsCount,
          officialSubmissionCreated: false,
        });
      }

      case "validate_simulation": {
        if (typeof args.sessionId !== "string" || !args.sessionId) {
          throw new AgentError(400, "INVALID_INPUT", "sessionId is required.", requestId);
        }
        const valuesPatch =
          args.valuesPatch && typeof args.valuesPatch === "object" && !Array.isArray(args.valuesPatch)
            ? (args.valuesPatch as Record<string, unknown>)
            : undefined;
        const validated = await this.simulations.validateSimulation({
          sessionId: args.sessionId,
          valuesPatch,
          locale,
        });
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          ...validated,
          officialSubmissionCreated: false,
        });
      }

      case "finish_simulation": {
        if (typeof args.sessionId !== "string" || !args.sessionId) {
          throw new AgentError(400, "INVALID_INPUT", "sessionId is required.", requestId);
        }
        const finished = await this.simulations.finishSimulation({
          sessionId: args.sessionId,
          clearAnswers: args.clearAnswers === true,
          locale,
        });
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          ...finished,
        });
      }

      case "create_draft": {
        let formVersion =
          typeof args.formVersion === "number" && Number.isInteger(args.formVersion) && args.formVersion >= 1
            ? args.formVersion
            : undefined;
        if (formVersion === undefined) {
          const m = await this.deps.cases.getManifest(ctx, resolvedSlug!, locale);
          assertFormChannelEnabled(m.manifest, "mcp", requestId, locale);
          formVersion = m.manifest.formVersion;
        }
        const intentScope = `mcp:create_draft:${ctx.principalId}:${resolvedSlug}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          slug: resolvedSlug,
          formVersion,
        });
        const created = await this.deps.cases.createCase(ctx, resolvedSlug!, formVersion, idemKey);
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          draft: sanitizeCaseForAgent(created, undefined, ctx.allowedFieldKeys),
        });
      }

      case "get_draft": {
        if (!caseIdArg) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
        const res = await this.deps.cases.getCase(ctx, caseIdArg, locale);
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          locale: res.locale,
          draft: sanitizeCaseForAgent(res.record, undefined, ctx.allowedFieldKeys),
        });
      }

      case "update_draft": {
        if (
          !caseIdArg ||
          typeof args.version !== "number" ||
          !Number.isInteger(args.version) ||
          typeof args.fields !== "object" ||
          args.fields === null ||
          Array.isArray(args.fields)
        ) {
          throw new AgentError(400, "INVALID_INPUT", "caseId, integer version, and fields object are required.", requestId);
        }
        let wasAwaitingConfirmation = false;
        try {
          const prev = await this.deps.cases.getCase(ctx, caseIdArg, locale);
          wasAwaitingConfirmation = prev.record.status === "AWAITING_CONFIRMATION";
        } catch {
          // If case.read scope is absent, proceed directly to patchCase which enforces case.write
        }
        const fields = args.fields as Record<string, FieldValue>;
        const intentScope = `mcp:update_draft:${ctx.principalId}:${caseIdArg}:${args.version}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          caseId: caseIdArg,
          version: args.version,
          fields,
        });
        const updated = await this.deps.cases.patchCase(ctx, caseIdArg, args.version, fields, idemKey);
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          draft: sanitizeCaseForAgent(updated, undefined, ctx.allowedFieldKeys),
          confirmationInvalidated: wasAwaitingConfirmation,
        });
      }

      case "validate_draft": {
        if (!caseIdArg || typeof args.version !== "number" || !Number.isInteger(args.version)) {
          throw new AgentError(400, "INVALID_INPUT", "caseId and integer version are required.", requestId);
        }
        const intentScope = `mcp:validate_draft:${ctx.principalId}:${caseIdArg}:${args.version}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          caseId: caseIdArg,
          version: args.version,
          locale,
        });
        const [{ precheck, locale: resLocale }, { record }] = await Promise.all([
          this.deps.cases.precheckCase(ctx, caseIdArg, args.version, locale, idemKey),
          this.deps.cases.getCase(ctx, caseIdArg, locale),
        ]);
        const cleanRecord = sanitizeCaseForAgent(record, undefined, ctx.allowedFieldKeys);
        const manifest = cleanRecord.manifest ?? {
          slug: "unknown",
          formVersion: cleanRecord.formVersion,
          title: "",
          recipient: "",
          purpose: "",
          languages: ["zh-CN", "en", "ja", "es"],
          defaultLanguage: "zh-CN",
          auth: "organization",
          capabilities: { web: true, mcp: true, a2a: true },
          fields: [],
        };
        const intakeReport = this.intake.reviewFormalPrecheck({
          manifest,
          record: cleanRecord,
          precheck,
          locale: resLocale,
        });
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          locale: resLocale,
          precheck,
          intakeReport,
        });
      }

      case "list_missing_fields": {
        if (!caseIdArg) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
        const { record } = await this.deps.cases.getCase(ctx, caseIdArg, locale);
        const clean = sanitizeCaseForAgent(record, undefined, ctx.allowedFieldKeys);
        const manifest = clean.manifest;
        const missingFields: { fieldPath: string; label: string; type: string; webOnly: boolean; guidance: string }[] = [];
        const completedFields: string[] = [];

        for (const f of manifest?.fields ?? []) {
          if (f.type === "attachment") continue;
          if (f.visibleWhen && clean.fields[f.visibleWhen.key] !== f.visibleWhen.equals) continue;
          if (f.type === "group") {
            const items = Array.isArray(clean.fields[f.key]) ? (clean.fields[f.key] as GroupItemValue[]) : [];
            const minItems = f.minItems ?? (f.required ? 1 : 0);
            if (items.length < minItems) {
              missingFields.push({
                fieldPath: f.key,
                label: f.label,
                type: f.type,
                webOnly: f.webOnly,
                guidance: locale === "zh-CN" ? `至少需要 ${minItems} 条「${f.label}」。` : `Provide at least ${minItems} item(s) for "${f.label}".`,
              });
            } else {
              let groupHasMissing = false;
              items.forEach((item, idx) => {
                for (const c of f.fields ?? []) {
                  if (c.type === "attachment" || !c.required) continue;
                  const cv = item[c.key];
                  if (cv === undefined || cv === null || cv === "") {
                    groupHasMissing = true;
                    missingFields.push({
                      fieldPath: `${f.key}[${idx}].${c.key}`,
                      label: c.label,
                      type: c.type,
                      webOnly: c.webOnly,
                      guidance: c.webOnly
                        ? locale === "zh-CN"
                          ? "请本人在原表单网页填写此项。"
                          : "Complete this webOnly field in your browser."
                        : locale === "zh-CN"
                          ? `请补充第 ${idx + 1} 条的「${c.label}」。`
                          : `Provide "${c.label}" for item #${idx + 1}.`,
                    });
                  }
                }
              });
              if (!groupHasMissing) completedFields.push(f.key);
            }
            continue;
          }
          if (f.webOnly) {
            if (f.required) {
              missingFields.push({
                fieldPath: f.key,
                label: f.label,
                type: f.type,
                webOnly: true,
                guidance:
                  locale === "zh-CN"
                    ? "该字段为仅网页字段，助手无法读取其是否已填，请本人在原网页核对。"
                    : "This is a webOnly field; agents cannot inspect its value. Verify it on the web form.",
              });
            }
            continue;
          }
          const val = clean.fields[f.key];
          if (f.required && (val === undefined || val === null || val === "")) {
            missingFields.push({
              fieldPath: f.key,
              label: f.label,
              type: f.type,
              webOnly: false,
              guidance: locale === "zh-CN" ? `请补充「${f.label}」。` : `Provide "${f.label}".`,
            });
          } else if (val !== undefined && val !== null && val !== "") {
            completedFields.push(f.key);
          }
        }

        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          caseId: clean.caseId,
          version: clean.version,
          missingFields,
          completedFields,
        });
      }

      case "list_required_documents": {
        let manifest;
        let uploadedKeys = new Set<string>();
        const groupCounts = new Map<string, number>();

        if (caseIdArg) {
          const { record } = await this.deps.cases.getCase(ctx, caseIdArg, locale);
          const clean = sanitizeCaseForAgent(record, undefined, ctx.allowedFieldKeys);
          manifest = clean.manifest;
          uploadedKeys = new Set(clean.attachments.map((a) => a.key));
          for (const [k, v] of Object.entries(clean.fields)) {
            if (Array.isArray(v)) groupCounts.set(k, v.length);
          }
        } else if (typeof args.formUrl === "string") {
          const r = await this.resolveOfficialFormUrl(args.formUrl, request, tenant, requestId);
          const m = await this.deps.cases.getManifest(ctx, r.slug, locale);
          manifest = m.manifest;
        } else {
          throw new AgentError(400, "INVALID_INPUT", "Either caseId or formUrl is required.", requestId);
        }

        const requiredDocuments: {
          key: string;
          label: string;
          required: boolean;
          webOnly: boolean;
          uploaded: boolean;
          acceptedMediaTypes: string[];
          maxBytes: number;
          allowedEvidenceKinds?: string[];
        }[] = [];

        for (const f of manifest?.fields ?? []) {
          if (f.type === "attachment") {
            const ev = (manifest?.rules ?? []).find((r) => r.op === "allowedEvidence" && r.keys.includes(f.key));
            requiredDocuments.push({
              key: f.key,
              label: f.label,
              required: f.required,
              webOnly: f.webOnly,
              uploaded: uploadedKeys.has(f.key),
              acceptedMediaTypes: f.acceptedMediaTypes ?? ["application/pdf", "image/jpeg", "image/png"],
              maxBytes: f.maxBytes ?? 10_485_760,
              ...(ev?.accepts ? { allowedEvidenceKinds: [...ev.accepts] } : {}),
            });
          } else if (f.type === "group" && f.fields) {
            const count = groupCounts.get(f.key) ?? 0;
            for (const c of f.fields) {
              if (c.type !== "attachment") continue;
              if (count > 0) {
                for (let idx = 0; idx < count; idx++) {
                  const itemKey = `${f.key}[${idx}].${c.key}`;
                  requiredDocuments.push({
                    key: itemKey,
                    label: `${f.label} #${idx + 1} / ${c.label}`,
                    required: c.required,
                    webOnly: f.webOnly || c.webOnly,
                    uploaded: uploadedKeys.has(itemKey),
                    acceptedMediaTypes: c.acceptedMediaTypes ?? ["application/pdf", "image/jpeg", "image/png"],
                    maxBytes: c.maxBytes ?? 10_485_760,
                  });
                }
              } else {
                requiredDocuments.push({
                  key: `${f.key}[*].${c.key}`,
                  label: `${f.label} / ${c.label}`,
                  required: c.required,
                  webOnly: f.webOnly || c.webOnly,
                  uploaded: false,
                  acceptedMediaTypes: c.acceptedMediaTypes ?? ["application/pdf", "image/jpeg", "image/png"],
                  maxBytes: c.maxBytes ?? 10_485_760,
                });
              }
            }
          }
        }

        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          ...(caseIdArg ? { caseId: caseIdArg } : {}),
          requiredDocuments,
        });
      }

      case "prepare_attachment": {
        if (
          !caseIdArg ||
          typeof args.version !== "number" ||
          !Number.isInteger(args.version) ||
          typeof args.key !== "string" ||
          typeof args.fileName !== "string" ||
          typeof args.mediaType !== "string" ||
          typeof args.contentBase64 !== "string"
        ) {
          throw new AgentError(
            400,
            "INVALID_INPUT",
            "caseId, version, key, fileName, mediaType, and contentBase64 are required.",
            requestId,
          );
        }
        const bytes = Uint8Array.from(atob(args.contentBase64), (c) => c.charCodeAt(0));
        const intentScope = `mcp:prepare_attachment:${ctx.principalId}:${caseIdArg}:${args.version}:${args.key}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          caseId: caseIdArg,
          version: args.version,
          key: args.key,
          fileName: args.fileName,
          mediaType: args.mediaType,
          size: bytes.byteLength,
        });
        const updated = await this.deps.cases.uploadAttachment(
          ctx,
          caseIdArg,
          args.version,
          args.key,
          { fileName: args.fileName, mediaType: args.mediaType, bytes },
          idemKey,
        );
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          draft: sanitizeCaseForAgent(updated, undefined, ctx.allowedFieldKeys),
        });
      }

      case "get_confirmation_url": {
        if (
          !caseIdArg ||
          typeof args.version !== "number" ||
          !Number.isInteger(args.version) ||
          typeof args.precheckId !== "string"
        ) {
          throw new AgentError(400, "INVALID_INPUT", "caseId, integer version, and precheckId are required.", requestId);
        }
        const intentScope = `mcp:get_confirmation_url:${ctx.principalId}:${caseIdArg}:${args.version}:${args.precheckId}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          caseId: caseIdArg,
          version: args.version,
          precheckId: args.precheckId,
        });
        const confirmation = await this.deps.cases.requestConfirmation(
          ctx,
          caseIdArg,
          args.version,
          args.precheckId,
          idemKey,
        );
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          confirmation,
          applicantActionRequired: true,
          submitted: false,
          note:
            locale === "zh-CN"
              ? "请本人在浏览器打开 confirmationUrl 核对全部内容并点击“确认并提交”。在查到正式回执前尚未提交。"
              : "Open confirmationUrl in your browser to review and click Confirm and Submit. Not submitted until an official receipt is issued.",
        });
      }

      case "get_application_status": {
        if (!caseIdArg) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
        const { record } = await this.deps.cases.getCase(ctx, caseIdArg, locale);
        const explanations: Record<string, Record<Locale, string>> = {
          DRAFT: {
            "zh-CN": "草稿阶段：尚未提交给机构。",
            en: "Draft: not yet submitted to the organization.",
            ja: "下書き：まだ機関に提出されていません。",
            es: "Borrador: aún no enviado a la organización.",
          },
          AWAITING_CONFIRMATION: {
            "zh-CN": "待本人确认：请本人在浏览器打开确认链接并提交，助手未代提交。",
            en: "Awaiting applicant confirmation: open the confirmation URL in your browser to submit.",
            ja: "本人確認待ち：ブラウザで確認URLを開き本人が提出してください。",
            es: "En espera de confirmación personal en el navegador; aún no se ha enviado.",
          },
          SUBMITTED: {
            "zh-CN": "已提交收件：机构已收到材料并生成回执，等待经办核验。",
            en: "Submitted: received with an official receipt; awaiting staff verification.",
            ja: "提出済み：受領証が発行され、担当者の確認待ちです。",
            es: "Enviado: recibido con recibo oficial; en espera de revisión.",
          },
          NEEDS_INFO: {
            "zh-CN": "待补件：经办人要求补充指定项，已通过的其余资料和历史回执保持不变。",
            en: "Correction requested: update only the requested path(s); valid fields and prior receipts remain intact.",
            ja: "差し戻し：指定項目のみ補完してください。正常な項目と過去の受領証は保持されます。",
            es: "Subsanación requerida: actualiza solo los campos indicados; los demás datos y recibos se conservan.",
          },
          ACCEPTED: {
            "zh-CN": "材料已收齐（ACCEPTED）：仅表示收件材料齐全，不代表补贴或业务审批已通过或已发放。",
            en: "Materials accepted (ACCEPTED): intake materials are complete; this does NOT mean business or benefit approval.",
            ja: "書類受領完了（ACCEPTED）：提出書類が揃ったことを示し、給付や業務承認の完了ではありません。",
            es: "Documentos completos (ACCEPTED): indica recepción completa, NO aprobación comercial ni pago.",
          },
          WITHDRAWN: {
            "zh-CN": "已撤回（WITHDRAWN）：本人已撤回该申请，历史回执保留备查。",
            en: "Withdrawn: withdrawn by the applicant; prior receipts remain auditable.",
            ja: "取り下げ済み（WITHDRAWN）：本人により取り下げられました。",
            es: "Retirado: solicitud retirada por el solicitante; los recibos previos siguen auditables.",
          },
        };
        const statusExplanation =
          explanations[record.status]?.[locale] ?? `Current status: ${record.status}`;
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          caseId: record.caseId,
          formVersion: record.formVersion,
          version: record.version,
          status: record.status,
          receiptCount: record.receipts.length,
          latestReceipt: record.receipts.length > 0 ? record.receipts[record.receipts.length - 1] : null,
          hasActiveCorrection: record.status === "NEEDS_INFO" && Boolean(record.correction),
          hasPendingConfirmation: record.status === "AWAITING_CONFIRMATION" && Boolean(record.confirmation),
          updatedAt: record.updatedAt,
          statusExplanation,
        });
      }

      case "get_receipt": {
        if (!caseIdArg) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
        const { record } = await this.deps.cases.getCase(ctx, caseIdArg, locale);
        if (typeof args.receiptId === "string" && args.receiptId) {
          const found = record.receipts.find((r) => r.receiptId === args.receiptId);
          if (!found) {
            throw new AgentError(404, "RECEIPT_NOT_FOUND", `Receipt '${args.receiptId}' not found on case '${caseIdArg}'.`, requestId);
          }
          return toolSuccess({
            extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
            caseId: record.caseId,
            receiptCount: record.receipts.length,
            receipts: [found],
            latestReceipt: found,
          });
        }
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          caseId: record.caseId,
          status: record.status,
          receiptCount: record.receipts.length,
          receipts: record.receipts,
          latestReceipt: record.receipts.length > 0 ? record.receipts[record.receipts.length - 1] : null,
        });
      }

      case "get_correction_request": {
        if (!caseIdArg) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
        const { record } = await this.deps.cases.getCase(ctx, caseIdArg, locale);
        const clean = sanitizeCaseForAgent(record, undefined, ctx.allowedFieldKeys);
        if (clean.status !== "NEEDS_INFO" || !clean.correction) {
          throw new AgentError(404, "NO_ACTIVE_CORRECTION", "This case does not have an active correction request.", requestId);
        }
        const cleanCor = sanitizeCorrectionForAgent(clean.correction);
        const allowedSet = new Set(cleanCor.correction.keys);

        const itemExplanations = cleanCor.correction.keys.map((path) => {
          let label = path;
          let isAttachment = false;
          const gm = GROUP_PATH_RE.exec(path);
          if (gm && clean.manifest) {
            const parent = clean.manifest.fields.find((f) => f.key === gm[1] && f.type === "group");
            const child = parent?.fields?.find((c) => c.key === gm[3]);
            if (child) {
              label = `${parent!.label}[${gm[2]}].${child.label}`;
              isAttachment = child.type === "attachment";
            }
          } else if (clean.manifest) {
            const flat = clean.manifest.fields.find((f) => f.key === path);
            if (flat) {
              label = flat.label;
              isAttachment = flat.type === "attachment";
            }
          }
          return {
            fieldPath: path,
            label,
            kind: isAttachment ? "attachment" : "field",
            action:
              locale === "zh-CN"
                ? isAttachment
                  ? `仅重新上传 ${path}（${label}），其他字段和附件保持不变。`
                  : `仅更新 ${path}（${label}），其他已通过字段保持不变。`
                : isAttachment
                  ? `Replace only attachment ${path} (${label}); all other fields and attachments remain preserved.`
                  : `Update only field ${path} (${label}); all other valid fields remain preserved.`,
          };
        });

        const preservedFields = [
          ...Object.keys(clean.fields).filter((k) => !allowedSet.has(k)),
          ...clean.attachments.map((a) => a.key).filter((k) => !allowedSet.has(k)),
        ];

        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          caseId: clean.caseId,
          version: clean.version,
          correctionId: cleanCor.correction.correctionId,
          allowedFieldPaths: [...cleanCor.correction.keys],
          reason: cleanCor.correction.reason,
          itemExplanations,
          preservedFields,
          priorReceiptCount: clean.receipts.length,
          untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
          securityWarnings: cleanCor.warnings,
        });
      }

      case "update_correction": {
        if (!caseIdArg || typeof args.version !== "number" || !Number.isInteger(args.version)) {
          throw new AgentError(400, "INVALID_INPUT", "caseId and integer version are required.", requestId);
        }
        const current = await this.deps.cases.getCase(ctx, caseIdArg, locale);
        if (current.record.status !== "NEEDS_INFO" || !current.record.correction) {
          throw new AgentError(409, "INVALID_STATE", "update_correction is only allowed when case status is NEEDS_INFO.", requestId);
        }
        if (!args.fields && !args.attachment) {
          throw new AgentError(400, "INVALID_INPUT", "Provide fields and/or attachment to update.", requestId);
        }

        let workingVersion = args.version;
        let updatedRecord = current.record;
        const updatedPaths: string[] = [];

        if (args.fields && typeof args.fields === "object" && !Array.isArray(args.fields)) {
          const fields = args.fields as Record<string, FieldValue>;
          const intentScope = `mcp:update_correction_fields:${ctx.principalId}:${caseIdArg}:${workingVersion}:${String(args.intentId ?? "default")}`;
          const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
            caseId: caseIdArg,
            version: workingVersion,
            fields,
          });
          updatedRecord = await this.deps.cases.patchCase(ctx, caseIdArg, workingVersion, fields, idemKey);
          workingVersion = updatedRecord.version;
          updatedPaths.push(...Object.keys(fields));
        }

        if (args.attachment && typeof args.attachment === "object" && !Array.isArray(args.attachment)) {
          const att = args.attachment as {
            key: string;
            fileName: string;
            mediaType: string;
            contentBase64: string;
          };
          assertSafeAgentArguments(att as unknown as Record<string, unknown>, requestId);
          const bytes = Uint8Array.from(atob(att.contentBase64), (c) => c.charCodeAt(0));
          const intentScope = `mcp:update_correction_att:${ctx.principalId}:${caseIdArg}:${workingVersion}:${att.key}:${String(args.intentId ?? "default")}`;
          const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
            caseId: caseIdArg,
            version: workingVersion,
            key: att.key,
            fileName: att.fileName,
            mediaType: att.mediaType,
            size: bytes.byteLength,
          });
          updatedRecord = await this.deps.cases.uploadAttachment(
            ctx,
            caseIdArg,
            workingVersion,
            att.key,
            { fileName: att.fileName, mediaType: att.mediaType, bytes },
            idemKey,
          );
          updatedPaths.push(att.key);
        }

        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          case: sanitizeCaseForAgent(updatedRecord, undefined, ctx.allowedFieldKeys),
          updatedPaths,
        });
      }

      case "request_resubmission": {
        if (!caseIdArg || typeof args.version !== "number" || !Number.isInteger(args.version)) {
          throw new AgentError(400, "INVALID_INPUT", "caseId and integer version are required.", requestId);
        }
        const current = await this.deps.cases.getCase(ctx, caseIdArg, locale);
        if (current.record.status !== "NEEDS_INFO") {
          throw new AgentError(
            409,
            "INVALID_STATE",
            `request_resubmission requires NEEDS_INFO status, got ${current.record.status}.`,
            requestId,
          );
        }
        const pcScope = `mcp:resubmit_precheck:${ctx.principalId}:${caseIdArg}:${args.version}:${String(args.intentId ?? "default")}`;
        const { key: pcKey } = this.idempotency.resolveKey(pcScope, {
          caseId: caseIdArg,
          version: args.version,
          locale,
        });
        const { precheck } = await this.deps.cases.precheckCase(ctx, caseIdArg, args.version, locale, pcKey);
        if (!precheck.passed) {
          throw new AgentError(
            409,
            "PRECHECK_REQUIRED",
            `Correction precheck failed (${precheck.issues.map((i) => i.code).join(", ")}); fix unresolved items before requesting resubmission confirmation.`,
            requestId,
          );
        }
        const precheckId = typeof args.precheckId === "string" ? args.precheckId : precheck.precheckId;
        const cfScope = `mcp:resubmit_confirm:${ctx.principalId}:${caseIdArg}:${args.version}:${precheckId}:${String(args.intentId ?? "default")}`;
        const { key: cfKey } = this.idempotency.resolveKey(cfScope, {
          caseId: caseIdArg,
          version: args.version,
          precheckId,
        });
        const confirmation = await this.deps.cases.requestConfirmation(ctx, caseIdArg, args.version, precheckId, cfKey);
        return toolSuccess({
          extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
          caseId: caseIdArg,
          precheck,
          confirmation,
          applicantActionRequired: true,
          submitted: false,
          resubmissionRound: current.record.receipts.length + 1,
          note:
            locale === "zh-CN"
              ? "补件已校验通过，请本人在浏览器打开 confirmationUrl 完成二次确认，确认后将在同一申请编号下生成新回执。"
              : "Correction passed validation. Open confirmationUrl in your browser for second applicant confirmation to record the next continuous receipt on this same caseId.",
        });
      }
    }
  }
}
