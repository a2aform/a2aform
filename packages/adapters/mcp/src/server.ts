// MCP Streamable HTTP JSON-RPC 2.0 server exposing the 8 A2A Form contract tools.
import {
  AgentError,
  buildWebFallback,
  negotiateLocale,
  type AgentCaseService,
  type FieldValue,
  type Locale,
  type OAuthDelegationHook,
  type VerifiedDomainRegistry,
  type VerifiedTenantOrigin,
} from "../../../../apps/worker/src/agents/contracts.ts";
import { assertFormUrlOriginAllowed, resolveFormUrl } from "../../../../apps/worker/src/agents/domain-resolver.ts";
import { AdapterIdempotencyStore } from "../../../../apps/worker/src/agents/idempotency.ts";
import {
  agentRequestLocale,
  assertFormChannelEnabled,
  channelDisabledMessage,
  authorizeAgentRequest,
  buildWwwAuthenticateHeader,
  sanitizeCaseForAgent,
} from "../../../../apps/worker/src/agents/oauth-hooks.ts";
import { FORBIDDEN_AGENT_OPERATIONS, MCP_TOOL_MAP, MCP_TOOLS, type McpToolName } from "./tools.ts";
import { fileStorageMessage } from "../../../adapters/files/unavailable.ts";

export interface McpServerDeps {
  domains: VerifiedDomainRegistry;
  auth: OAuthDelegationHook;
  cases: AgentCaseService;
  idempotency?: AdapterIdempotencyStore;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26"];

function jsonRpcResult(id: string | number | null | undefined, result: unknown, status = 200): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id: id ?? null, result }),
    {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    },
  );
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

function assertNoForbiddenFields(args: Record<string, unknown>, requestId: string): void {
  if ("manualReviewReason" in args) {
    throw new AgentError(
      403,
      "FIELD_NOT_ALLOWED",
      "manualReviewReason can only be set by the applicant in their own browser session.",
      requestId,
    );
  }
  if ("fileUrl" in args || "url" in args) {
    throw new AgentError(
      400,
      "REMOTE_FILE_URL_FORBIDDEN",
      "Attachments must be uploaded from a user-selected local file handle, never fetched from an arbitrary URL.",
      requestId,
    );
  }
}

export class A2AFormMcpServer {
  private readonly deps: McpServerDeps;
  private readonly idempotency: AdapterIdempotencyStore;

  constructor(deps: McpServerDeps) {
    this.deps = deps;
    this.idempotency = deps.idempotency ?? new AdapterIdempotencyStore();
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
      return jsonRpcResult(rpc.id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: "a2aform-mcp",
          version: "0.1.0",
        },
      });
    }

    if (rpc.method === "tools/list") {
      return jsonRpcResult(rpc.id, {
        tools: MCP_TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: t.annotations,
        })),
      });
    }

    if (rpc.method === "tools/call") {
      const toolName = rpc.params?.name;
      const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
      if (typeof toolName !== "string") {
        return jsonRpcError(rpc.id, -32602, "Missing tool name in tools/call.", undefined, 400);
      }

      if (FORBIDDEN_AGENT_OPERATIONS.has(toolName)) {
        const ae = new AgentError(
          403,
          "AGENT_CONFIRMATION_FORBIDDEN",
          "Agents are prohibited from performing final confirmation, review, or withdrawal actions.",
          requestId,
        );
        return jsonRpcResult(rpc.id, toolError(ae));
      }

      const def = MCP_TOOL_MAP.get(toolName);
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

  private async executeTool(
    request: Request,
    tenant: VerifiedTenantOrigin,
    toolName: McpToolName,
    args: Record<string, unknown>,
    requestId: string,
  ) {
    assertNoForbiddenFields(args, requestId);
    const def = MCP_TOOL_MAP.get(toolName)!;
    const headerLocale = negotiateLocale(request.headers.get("accept-language"), "zh-CN");
    const locale: Locale =
      args.locale === "zh-CN" || args.locale === "en" || args.locale === "ja" || args.locale === "es"
        ? args.locale
        : headerLocale;

    // Resolve formUrl for URL-scoped tools and ensure same-tenant origin
    let resolvedSlug: string | undefined;
    let resolvedFormUrl: string | undefined;
    if (toolName === "get_form" || toolName === "list_my_cases" || toolName === "create_case") {
      if (typeof args.formUrl !== "string") {
        throw new AgentError(400, "INVALID_INPUT", "formUrl is required.", requestId);
      }
      const resolved = resolveFormUrl(args.formUrl, this.deps.domains, requestId);
      if (resolved.tenant.tenantId !== tenant.tenantId) {
        throw new AgentError(
          403,
          "CROSS_TENANT_FORM_URL",
          "formUrl does not belong to this verified tenant instance.",
          requestId,
        );
      }
      await assertFormUrlOriginAllowed(args.formUrl, request, tenant, this.deps.domains, requestId);
      resolvedSlug = resolved.slug;
      resolvedFormUrl = resolved.canonicalFormUrl;
    }

    const ctx = await authorizeAgentRequest(
      request,
      tenant,
      this.deps.auth,
      {
        channel: "mcp",
        requiredScopes: def.requiredScopes,
        formSlug: resolvedSlug,
        allowAnonymous: def.allowAnonymous,
      },
      requestId,
    );

    switch (toolName) {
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
        return toolSuccess({
          formUrl: resolvedFormUrl,
          locale: res.locale,
          manifest: res.manifest,
        });
      }

      case "list_my_cases": {
        const cursor = typeof args.cursor === "string" ? args.cursor : undefined;
        const list = await this.deps.cases.listMyCases(ctx, resolvedSlug!, cursor);
        // Priority hint per contracts/agent-integration.md: surface NEEDS_INFO first, then DRAFT.
        const priorityRank = (s: string) => (s === "NEEDS_INFO" ? 0 : s === "DRAFT" ? 1 : 2);
        const sorted = [...list.items].sort((a, b) => priorityRank(a.status) - priorityRank(b.status));
        return toolSuccess({
          formUrl: resolvedFormUrl,
          items: sorted,
          ...(list.nextCursor ? { nextCursor: list.nextCursor } : {}),
        });
      }

      case "get_case": {
        if (typeof args.caseId !== "string" || !args.caseId) {
          throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
        }
        const res = await this.deps.cases.getCase(ctx, args.caseId, locale);
        return toolSuccess({
          locale: res.locale,
          case: sanitizeCaseForAgent(res.record),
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
        return toolSuccess({ case: sanitizeCaseForAgent(created) });
      }

      case "patch_case": {
        if (
          typeof args.caseId !== "string" ||
          typeof args.version !== "number" ||
          !Number.isInteger(args.version) ||
          typeof args.fields !== "object" ||
          args.fields === null ||
          Array.isArray(args.fields)
        ) {
          throw new AgentError(400, "INVALID_INPUT", "caseId, integer version, and fields object are required.", requestId);
        }
        const fields = args.fields as Record<string, FieldValue>;
        const intentScope = `mcp:patch_case:${ctx.principalId}:${args.caseId}:${args.version}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          caseId: args.caseId,
          version: args.version,
          fields,
        });
        const updated = await this.deps.cases.patchCase(ctx, args.caseId, args.version, fields, idemKey);
        return toolSuccess({ case: sanitizeCaseForAgent(updated) });
      }

      case "upload_attachment": {
        if (
          typeof args.caseId !== "string" ||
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
        const intentScope = `mcp:upload_attachment:${ctx.principalId}:${args.caseId}:${args.version}:${args.key}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          caseId: args.caseId,
          version: args.version,
          key: args.key,
          fileName: args.fileName,
          mediaType: args.mediaType,
          size: bytes.byteLength,
        });
        const updated = await this.deps.cases.uploadAttachment(
          ctx,
          args.caseId,
          args.version,
          args.key,
          { fileName: args.fileName, mediaType: args.mediaType, bytes },
          idemKey,
        );
        return toolSuccess({ case: sanitizeCaseForAgent(updated) });
      }

      case "precheck_case": {
        if (typeof args.caseId !== "string" || typeof args.version !== "number" || !Number.isInteger(args.version)) {
          throw new AgentError(400, "INVALID_INPUT", "caseId and integer version are required.", requestId);
        }
        const intentScope = `mcp:precheck_case:${ctx.principalId}:${args.caseId}:${args.version}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          caseId: args.caseId,
          version: args.version,
          locale,
        });
        const res = await this.deps.cases.precheckCase(ctx, args.caseId, args.version, locale, idemKey);
        return toolSuccess({
          locale: res.locale,
          precheck: res.precheck,
        });
      }

      case "request_confirmation": {
        if (
          typeof args.caseId !== "string" ||
          typeof args.version !== "number" ||
          !Number.isInteger(args.version) ||
          typeof args.precheckId !== "string"
        ) {
          throw new AgentError(400, "INVALID_INPUT", "caseId, integer version, and precheckId are required.", requestId);
        }
        const intentScope = `mcp:request_confirmation:${ctx.principalId}:${args.caseId}:${args.version}:${args.precheckId}:${String(args.intentId ?? "default")}`;
        const { key: idemKey } = this.idempotency.resolveKey(intentScope, {
          caseId: args.caseId,
          version: args.version,
          precheckId: args.precheckId,
        });
        const confirmation = await this.deps.cases.requestConfirmation(
          ctx,
          args.caseId,
          args.version,
          args.precheckId,
          idemKey,
        );
        return toolSuccess(
          {
            confirmation,
            applicantActionRequired: true,
            note:
              locale === "zh-CN"
                ? "请本人在浏览器打开 confirmationUrl 核对内容并点击“确认并提交”。助手不会代为提交。"
                : "The applicant must open confirmationUrl in their browser, review the submission, and click Confirm and Submit. The agent cannot submit on their behalf.",
          },
        );
      }
    }
  }
}
