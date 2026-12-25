// A2A v1.0.1 JSON-RPC 2.0 server for A2A Form.
// Enforces: no credentials in messages, immutable terminal tasks (AF-039),
// TASK_STATE_INPUT_REQUIRED -> TASK_STATE_AUTH_REQUIRED -> TASK_STATE_COMPLETED (only after browser receipt),
// and cancellation limited to agent task execution (never withdraws case or deletes receipts).
import {
  AgentError,
  negotiateLocale,
  type AgentCaseService,
  type AgentPrincipalContext,
  type Locale,
  type OAuthDelegationHook,
  type OAuthScope,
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
import {
  TERMINAL_TASK_STATES,
  type A2ADataPart,
  type A2AFormPayload,
  type A2AMessage,
  type A2ATask,
} from "./types.ts";
import { fileStorageMessage } from "../../../adapters/files/unavailable.ts";

export interface A2ATaskStore {
  get(taskId: string): Promise<StoredA2ATask | null>;
  set(taskId: string, record: StoredA2ATask): Promise<void>;
}

export interface A2AServerDeps {
  domains: VerifiedDomainRegistry;
  auth: OAuthDelegationHook;
  cases: AgentCaseService;
  idempotency?: AdapterIdempotencyStore;
  taskStore?: A2ATaskStore;
  now?: () => Date;
}

export interface StoredA2ATask {
  task: A2ATask;
  tenantId: string;
  ownerPrincipalId: string;
  clientId: string | null;
  caseId?: string;
  formUrl?: string;
  receiptCountAtStart: number;
  kind: "prepare" | "status";
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const FORBIDDEN_CREDENTIAL_KEYS = new Set([
  "password",
  "passwd",
  "access_token",
  "accesstoken",
  "id_token",
  "idtoken",
  "refresh_token",
  "refreshtoken",
  "token",
  "secret",
  "authorization",
  "cookie",
]);

const FORBIDDEN_A2A_ACTIONS = new Set([
  "approveAndSubmit",
  "approve_and_submit",
  "approve_confirmation",
  "submit_case",
  "requestCorrection",
  "acceptCase",
  "withdrawCase",
]);

function containsForbiddenCredentialKey(obj: unknown): string | null {
  if (!obj || typeof obj !== "object") return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = containsForbiddenCredentialKey(item);
      if (found) return found;
    }
    return null;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (FORBIDDEN_CREDENTIAL_KEYS.has(k.toLowerCase())) return k;
    const found = containsForbiddenCredentialKey(v);
    if (found) return found;
  }
  return null;
}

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

function extractFormPayload(message: A2AMessage, requestId: string): A2AFormPayload {
  const dataPart = message.parts.find((p): p is A2ADataPart => p.kind === "data");
  if (!dataPart || !dataPart.data || typeof dataPart.data !== "object") {
    throw new AgentError(400, "INVALID_A2A_MESSAGE", "A2A message must include a structured data part.", requestId);
  }

  const forbiddenKey = containsForbiddenCredentialKey(dataPart.data);
  if (forbiddenKey) {
    throw new AgentError(
      400,
      "CREDENTIALS_IN_MESSAGE_FORBIDDEN",
      `Credentials or tokens (${forbiddenKey}) must never be passed inside A2A messages.`,
      requestId,
    );
  }

  const payload = dataPart.data as unknown as A2AFormPayload;
  if (payload.profile !== "a2a-form/0.1") {
    throw new AgentError(400, "UNSUPPORTED_PROFILE", "Expected profile 'a2a-form/0.1'.", requestId);
  }

  if (FORBIDDEN_A2A_ACTIONS.has(String(payload.action))) {
    throw new AgentError(
      403,
      "AGENT_CONFIRMATION_FORBIDDEN",
      "A2A agents cannot perform final confirmation, staff review, or case withdrawal.",
      requestId,
    );
  }

  return payload;
}

function requiredScopesForAction(action: A2AFormPayload["action"]): OAuthScope[] {
  switch (action) {
    case "get_form":
      return ["form.read"];
    case "list_my_cases":
    case "get_case":
      return ["case.read"];
    case "create_case":
    case "patch_case":
      return ["case.write"];
    case "upload_attachment":
      return ["case.write", "attachment.write"];
    case "precheck_case":
      return ["case.check"];
    case "request_confirmation":
      return ["confirmation.request"];
    case "prepare_form":
      return ["form.read", "case.read", "case.write", "case.check"];
  }
}

export class A2AFormProtocolServer {
  private readonly deps: A2AServerDeps;
  private readonly idempotency: AdapterIdempotencyStore;
  private readonly tasks = new Map<string, StoredA2ATask>();

  private async loadTask(taskId: string): Promise<StoredA2ATask | undefined> {
    const cached = this.tasks.get(taskId);
    if (cached) return cached;
    if (this.deps.taskStore) {
      const persisted = await this.deps.taskStore.get(taskId);
      if (persisted) {
        this.tasks.set(taskId, persisted);
        return persisted;
      }
    }
    return undefined;
  }

  private async saveTask(taskId: string, record: StoredA2ATask): Promise<void> {
    this.tasks.set(taskId, record);
    if (this.deps.taskStore) {
      await this.deps.taskStore.set(taskId, record);
    }
  }
  private readonly now: () => Date;

  constructor(deps: A2AServerDeps) {
    this.deps = deps;
    this.idempotency = deps.idempotency ?? new AdapterIdempotencyStore();
    this.now = deps.now ?? (() => new Date());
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
    const requestId = request.headers.get("x-request-id") ?? `req_a2a_${Date.now()}`;

    if (request.method !== "POST") {
      return new Response(JSON.stringify({ code: "METHOD_NOT_ALLOWED", message: "Use POST for A2A JSON-RPC.", requestId }), {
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

    if (!tenant.authConfigured) {
      const ae = new AgentError(503, "AGENT_AUTH_NOT_CONFIGURED", "Agent authorization service is not configured.", requestId);
      return jsonRpcError(null, -32003, ae.message, ae.toBody(), 503);
    }
    if (!tenant.a2aEnabled) {
      const ae = new AgentError(403, "CHANNEL_DISABLED", channelDisabledMessage("a2a", agentRequestLocale(undefined, request.headers.get("accept-language")), "tenant"), requestId);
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

    try {
      switch (rpc.method) {
        case "message/send": {
          const message = rpc.params?.message as A2AMessage | undefined;
          if (!message || !Array.isArray(message.parts)) {
            return jsonRpcError(rpc.id, -32602, "params.message with parts is required.", undefined, 400);
          }
          const task = await this.handleMessageSend(request, tenant, message, requestId);
          return jsonRpcResult(rpc.id, { task });
        }

        case "tasks/get": {
          const taskId = rpc.params?.id ?? rpc.params?.taskId;
          if (typeof taskId !== "string" || !taskId) {
            return jsonRpcError(rpc.id, -32602, "params.id (taskId) is required.", undefined, 400);
          }
          const task = await this.handleTasksGet(request, tenant, taskId, requestId);
          return jsonRpcResult(rpc.id, { task });
        }

        case "tasks/cancel": {
          const taskId = rpc.params?.id ?? rpc.params?.taskId;
          if (typeof taskId !== "string" || !taskId) {
            return jsonRpcError(rpc.id, -32602, "params.id (taskId) is required.", undefined, 400);
          }
          const task = await this.handleTasksCancel(request, tenant, taskId, requestId);
          return jsonRpcResult(rpc.id, { task });
        }

        default:
          return jsonRpcError(rpc.id, -32601, `Method not found: ${rpc.method}`, undefined, 404);
      }
    } catch (err) {
      if (err instanceof AgentError) {
        if (err.status === 401) {
          return jsonRpcError(
            rpc.id,
            -32001,
            err.message,
            err.toBody(),
            401,
            { "WWW-Authenticate": buildWwwAuthenticateHeader(tenant) },
          );
        }
        if (err.code === "FILE_STORAGE_UNAVAILABLE") {
          let loc: string = negotiateLocale(request.headers.get("accept-language"), "zh-CN");
          try {
            const p = (rpc.params ?? {}) as Record<string, unknown>;
            const msg = (p.message ?? {}) as Record<string, unknown>;
            const parts = Array.isArray(msg.parts) ? (msg.parts as Array<Record<string, unknown>>) : [];
            for (const part of parts) {
              const data = part?.data as Record<string, unknown> | undefined;
              if (data && typeof data.locale === "string" && ["zh-CN", "en", "ja", "es"].includes(data.locale)) loc = data.locale;
            }
          } catch {
            // keep header/default locale
          }
          const localized = new AgentError(err.status, err.code, fileStorageMessage(loc, "upload"), err.requestId, err.key);
          return jsonRpcError(rpc.id, -32000, localized.message, localized.toBody(), localized.status);
        }
        if (err.code === "CHANNEL_DISABLED" || /^(MCP|A2A)( channel| access)? is disabled/.test(err.message)) {
          let explicit: unknown;
          try {
            const p = (rpc.params ?? {}) as Record<string, unknown>;
            const msg = (p.message ?? {}) as Record<string, unknown>;
            const parts = Array.isArray(msg.parts) ? (msg.parts as Array<Record<string, unknown>>) : [];
            for (const part of parts) {
              const data = part?.data as Record<string, unknown> | undefined;
              if (data && typeof data.locale === "string") explicit = data.locale;
            }
          } catch {
            // header/default locale
          }
          const localized = new AgentError(err.status, err.code, channelDisabledMessage("a2a", agentRequestLocale(explicit, request.headers.get("accept-language")), /tenant/.test(err.message) ? "tenant" : "form"), err.requestId, err.key);
          return jsonRpcError(rpc.id, -32000, localized.message, localized.toBody(), localized.status);
        }
        return jsonRpcError(rpc.id, -32000, err.message, err.toBody(), err.status);
      }
      const unexpected = new AgentError(500, "INTERNAL_ERROR", "Unexpected A2A adapter error.", requestId);
      return jsonRpcError(rpc.id, -32603, unexpected.message, unexpected.toBody(), 500);
    }
  }

  private async handleMessageSend(
    request: Request,
    tenant: VerifiedTenantOrigin,
    message: A2AMessage,
    requestId: string,
  ): Promise<A2ATask> {
    const payload = extractFormPayload(message, requestId);
    const locale: Locale = payload.locale ?? negotiateLocale(request.headers.get("accept-language"), "zh-CN");

    let resolvedSlug: string | undefined;
    let resolvedFormUrl: string | undefined;
    if (payload.formUrl) {
      const resolved = resolveFormUrl(payload.formUrl, this.deps.domains, requestId);
      if (resolved.tenant.tenantId !== tenant.tenantId) {
        throw new AgentError(403, "CROSS_TENANT_FORM_URL", "formUrl belongs to another tenant.", requestId);
      }
      await assertFormUrlOriginAllowed(payload.formUrl, request, tenant, this.deps.domains, requestId);
      resolvedSlug = resolved.slug;
      resolvedFormUrl = resolved.canonicalFormUrl;
    }

    const requiredScopes = requiredScopesForAction(payload.action);
    if (payload.action === "prepare_form" && payload.attachment) {
      requiredScopes.push("attachment.write");
    }

    const ctx = await authorizeAgentRequest(
      request,
      tenant,
      this.deps.auth,
      {
        channel: "a2a",
        requiredScopes,
        formSlug: resolvedSlug,
      },
      requestId,
    );

    // Check existing task if taskId is supplied
    let storedTask: StoredA2ATask | undefined;
    if (message.taskId) {
      storedTask = await this.loadTask(message.taskId);
      if (!storedTask || storedTask.tenantId !== tenant.tenantId || storedTask.ownerPrincipalId !== ctx.principalId) {
        throw new AgentError(404, "TASK_NOT_FOUND", "Task not found or not accessible.", requestId);
      }
      // AF-039: Terminal tasks can NEVER be revived!
      if (TERMINAL_TASK_STATES.has(storedTask.task.status.state)) {
        throw new AgentError(
          409,
          "TASK_TERMINAL_IMMUTABLE",
          "Completed, canceled, or failed tasks cannot be reopened. Start a new task on the same contextId without taskId.",
          requestId,
        );
      }
      // Prevent cross-client task hijacking when switching assistants
      if (storedTask.clientId !== ctx.clientId) {
        throw new AgentError(
          403,
          "CLIENT_MISMATCH",
          "Cannot reuse another assistant's task. Re-authorize and create a new task.",
          requestId,
        );
      }
    }

    const contextId = message.contextId ?? storedTask?.task.contextId ?? `ctx_${crypto.randomUUID().slice(0, 12)}`;
    const taskId = storedTask?.task.id ?? `task_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = this.now().toISOString();

    // Read-only status actions -> TASK_STATE_COMPLETED (with readOnly: true, submitted: false)
    if (payload.action === "get_form" || payload.action === "list_my_cases" || payload.action === "get_case") {
      const data = await this.executeStatusAction(ctx, payload, resolvedSlug, resolvedFormUrl, locale, requestId);
      const task: A2ATask = {
        id: taskId,
        contextId,
        status: {
          state: "TASK_STATE_COMPLETED",
          timestamp: nowIso,
          message: {
            messageId: `msg_${crypto.randomUUID().slice(0, 8)}`,
            role: "agent",
            contextId,
            taskId,
            parts: [
              {
                kind: "data",
                data: {
                  profile: "a2a-form/0.1",
                  readOnly: true,
                  submitted: false,
                  ...data,
                },
              },
            ],
          },
        },
        metadata: {
          skill: "form.status",
          ...(payload.caseId ? { caseId: payload.caseId } : {}),
        },
      };
      await this.saveTask(taskId, {
        task,
        tenantId: tenant.tenantId,
        ownerPrincipalId: ctx.principalId!,
        clientId: ctx.clientId,
        caseId: payload.caseId,
        formUrl: resolvedFormUrl,
        receiptCountAtStart: 0,
        kind: "status",
      });
      return structuredClone(task);
    }

    // Mutating / form.prepare actions
    return this.executePrepareAction(
      request,
      ctx,
      tenant,
      storedTask,
      taskId,
      contextId,
      payload,
      resolvedSlug,
      resolvedFormUrl,
      locale,
      requestId,
    );
  }

  private async executeStatusAction(
    ctx: AgentPrincipalContext,
    payload: A2AFormPayload,
    resolvedSlug: string | undefined,
    resolvedFormUrl: string | undefined,
    locale: Locale,
    requestId: string,
  ): Promise<Record<string, unknown>> {
    if (payload.action === "get_form") {
      if (!resolvedSlug) throw new AgentError(400, "INVALID_INPUT", "formUrl is required.", requestId);
      const res = await this.deps.cases.getManifest(ctx, resolvedSlug, locale);
      assertFormChannelEnabled(res.manifest, "a2a", requestId, locale);
      return { formUrl: resolvedFormUrl, locale: res.locale, manifest: res.manifest };
    }
    if (payload.action === "list_my_cases") {
      if (!resolvedSlug) throw new AgentError(400, "INVALID_INPUT", "formUrl is required.", requestId);
      const list = await this.deps.cases.listMyCases(ctx, resolvedSlug);
      return { formUrl: resolvedFormUrl, items: list.items };
    }
    if (!payload.caseId) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
    const res = await this.deps.cases.getCase(ctx, payload.caseId, locale);
    return { locale: res.locale, case: sanitizeCaseForAgent(res.record) };
  }

  private async executePrepareAction(
    request: Request,
    ctx: AgentPrincipalContext,
    tenant: VerifiedTenantOrigin,
    existingTask: StoredA2ATask | undefined,
    taskId: string,
    contextId: string,
    payload: A2AFormPayload,
    resolvedSlug: string | undefined,
    resolvedFormUrl: string | undefined,
    locale: Locale,
    requestId: string,
  ): Promise<A2ATask> {
    const nowIso = this.now().toISOString();
    let caseId = payload.caseId ?? existingTask?.caseId;
    let formUrl = resolvedFormUrl ?? existingTask?.formUrl;
    if (!resolvedFormUrl && formUrl) {
      // A task stored before origin checks may carry a foreign formUrl; never echo it back.
      try {
        const stored = resolveFormUrl(formUrl, this.deps.domains, requestId);
        if (stored.tenant.tenantId !== tenant.tenantId) throw new Error("cross-tenant");
        await assertFormUrlOriginAllowed(formUrl, request, tenant, this.deps.domains, requestId);
      } catch {
        formUrl = undefined;
      }
    }
    let currentCase = caseId ? (await this.deps.cases.getCase(ctx, caseId, locale)).record : undefined;
    const receiptCountAtStart = existingTask?.receiptCountAtStart ?? (currentCase?.receipts.length ?? 0);

    // Ensure form channel is enabled if formUrl/slug known
    if (resolvedSlug) {
      const m = await this.deps.cases.getManifest(ctx, resolvedSlug, locale);
      assertFormChannelEnabled(m.manifest, "a2a", requestId, locale);
    }

    if (payload.action === "create_case") {
      if (!resolvedSlug) throw new AgentError(400, "INVALID_INPUT", "formUrl is required.", requestId);
      const formVersion = payload.formVersion ?? (await this.deps.cases.getManifest(ctx, resolvedSlug, locale)).manifest.formVersion;
      const { key } = this.idempotency.resolveKey(`a2a:create:${taskId}`, { resolvedSlug, formVersion });
      currentCase = await this.deps.cases.createCase(ctx, resolvedSlug, formVersion, key);
      caseId = currentCase.caseId;
    } else if (payload.action === "patch_case") {
      if (!caseId || !currentCase) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
      if (!payload.fields) throw new AgentError(400, "INVALID_INPUT", "fields is required.", requestId);
      const ver = payload.version ?? currentCase.version;
      const { key } = this.idempotency.resolveKey(`a2a:patch:${taskId}:${ver}`, { caseId, ver, fields: payload.fields });
      currentCase = await this.deps.cases.patchCase(ctx, caseId, ver, payload.fields, key);
    } else if (payload.action === "upload_attachment") {
      if (!caseId || !currentCase) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
      if (!payload.attachment) throw new AgentError(400, "INVALID_INPUT", "attachment is required.", requestId);
      const ver = payload.version ?? currentCase.version;
      const bytes = Uint8Array.from(atob(payload.attachment.contentBase64), (c) => c.charCodeAt(0));
      const { key } = this.idempotency.resolveKey(`a2a:att:${taskId}:${ver}:${payload.attachment.key}`, {
        caseId,
        ver,
        attKey: payload.attachment.key,
        fileName: payload.attachment.fileName,
      });
      currentCase = await this.deps.cases.uploadAttachment(
        ctx,
        caseId,
        ver,
        payload.attachment.key,
        {
          fileName: payload.attachment.fileName,
          mediaType: payload.attachment.mediaType,
          bytes,
        },
        key,
      );
    } else if (payload.action === "prepare_form") {
      // High-level prepare step: create if needed, apply fields/attachment if provided, then precheck!
      if (!currentCase) {
        if (!resolvedSlug) throw new AgentError(400, "INVALID_INPUT", "formUrl or caseId is required.", requestId);
        const m = await this.deps.cases.getManifest(ctx, resolvedSlug, locale);
        assertFormChannelEnabled(m.manifest, "a2a", requestId, locale);
        const { key } = this.idempotency.resolveKey(`a2a:prep_create:${taskId}`, { resolvedSlug, v: m.manifest.formVersion });
        currentCase = await this.deps.cases.createCase(ctx, resolvedSlug, m.manifest.formVersion, key);
        caseId = currentCase.caseId;
      }
      if (payload.fields && Object.keys(payload.fields).length > 0) {
        const { key } = this.idempotency.resolveKey(`a2a:prep_patch:${taskId}:${currentCase.version}`, payload.fields);
        currentCase = await this.deps.cases.patchCase(ctx, currentCase.caseId, currentCase.version, payload.fields, key);
      }
      if (payload.attachment) {
        const bytes = Uint8Array.from(atob(payload.attachment.contentBase64), (c) => c.charCodeAt(0));
        const { key } = this.idempotency.resolveKey(
          `a2a:prep_att:${taskId}:${currentCase.version}:${payload.attachment.key}`,
          { fileName: payload.attachment.fileName, key: payload.attachment.key },
        );
        currentCase = await this.deps.cases.uploadAttachment(
          ctx,
          currentCase.caseId,
          currentCase.version,
          payload.attachment.key,
          {
            fileName: payload.attachment.fileName,
            mediaType: payload.attachment.mediaType,
            bytes,
          },
          key,
        );
      }
    }

    if (!caseId || !currentCase) {
      throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
    }

    // Handle explicit request_confirmation -> TASK_STATE_AUTH_REQUIRED
    if (payload.action === "request_confirmation") {
      if (!payload.precheckId) {
        throw new AgentError(400, "INVALID_INPUT", "precheckId is required for request_confirmation.", requestId);
      }
      const ver = payload.version ?? currentCase.version;
      const { key } = this.idempotency.resolveKey(`a2a:confirm:${taskId}:${ver}`, {
        caseId,
        ver,
        precheckId: payload.precheckId,
      });
      const confirmation = await this.deps.cases.requestConfirmation(ctx, caseId, ver, payload.precheckId, key);

      const task: A2ATask = {
        id: taskId,
        contextId,
        status: {
          state: "TASK_STATE_AUTH_REQUIRED",
          timestamp: nowIso,
          message: {
            messageId: `msg_${crypto.randomUUID().slice(0, 8)}`,
            role: "agent",
            contextId,
            taskId,
            parts: [
              {
                kind: "data",
                data: {
                  profile: "a2a-form/0.1",
                  caseId: confirmation.caseId,
                  version: confirmation.version,
                  status: confirmation.status,
                  confirmationUrl: confirmation.confirmationUrl,
                  expiresAt: confirmation.expiresAt,
                  applicantActionRequired: true,
                },
              },
            ],
          },
        },
        metadata: { skill: "form.prepare", caseId, formUrl },
      };

      await this.saveTask(taskId, {
        task,
        tenantId: tenant.tenantId,
        ownerPrincipalId: ctx.principalId!,
        clientId: ctx.clientId,
        caseId,
        formUrl,
        receiptCountAtStart,
        kind: "prepare",
      });
      return structuredClone(task);
    }

    // Run precheck (explicit precheck_case or end of prepare_form / create / patch / upload)
    const verForPrecheck = payload.version && payload.action === "precheck_case" ? payload.version : currentCase.version;
    const { key: pcKey } = this.idempotency.resolveKey(`a2a:precheck:${taskId}:${verForPrecheck}`, {
      caseId,
      verForPrecheck,
      locale,
    });
    const { precheck } = await this.deps.cases.precheckCase(ctx, caseId, verForPrecheck, locale, pcKey);

    const task: A2ATask = {
      id: taskId,
      contextId,
      status: {
        state: "TASK_STATE_INPUT_REQUIRED",
        timestamp: nowIso,
        message: {
          messageId: `msg_${crypto.randomUUID().slice(0, 8)}`,
          role: "agent",
          contextId,
          taskId,
          parts: [
            {
              kind: "data",
              data: {
                profile: "a2a-form/0.1",
                caseId,
                version: currentCase.version,
                caseStatus: currentCase.status,
                precheck,
                nextAction: precheck.passed ? "request_confirmation" : "provide_missing_or_fix_issues",
              },
            },
          ],
        },
      },
      metadata: { skill: "form.prepare", caseId, formUrl },
    };

    await this.saveTask(taskId, {
      task,
      tenantId: tenant.tenantId,
      ownerPrincipalId: ctx.principalId!,
      clientId: ctx.clientId,
      caseId,
      formUrl,
      receiptCountAtStart,
      kind: "prepare",
    });

    return structuredClone(task);
  }

  private async handleTasksGet(
    request: Request,
    tenant: VerifiedTenantOrigin,
    taskId: string,
    requestId: string,
  ): Promise<A2ATask> {
    const ctx = await authorizeAgentRequest(
      request,
      tenant,
      this.deps.auth,
      { channel: "a2a", requiredScopes: ["case.read"] },
      requestId,
    );

    const stored = await this.loadTask(taskId);
    if (!stored || stored.tenantId !== tenant.tenantId || stored.ownerPrincipalId !== ctx.principalId) {
      throw new AgentError(404, "TASK_NOT_FOUND", "Task not found.", requestId);
    }

    // Reconcile TASK_STATE_AUTH_REQUIRED with live case receipts from browser confirmation.
    if (
      stored.kind === "prepare" &&
      stored.task.status.state === "TASK_STATE_AUTH_REQUIRED" &&
      stored.caseId
    ) {
      const { record } = await this.deps.cases.getCase(ctx, stored.caseId, ctx.locale);
      if (record.receipts.length > stored.receiptCountAtStart) {
        const latestReceipt = record.receipts[record.receipts.length - 1];
        stored.task = {
          ...stored.task,
          status: {
            state: "TASK_STATE_COMPLETED",
            timestamp: this.now().toISOString(),
            message: {
              messageId: `msg_${crypto.randomUUID().slice(0, 8)}`,
              role: "agent",
              contextId: stored.task.contextId,
              taskId: stored.task.id,
              parts: [
                {
                  kind: "data",
                  data: {
                    profile: "a2a-form/0.1",
                    caseId: record.caseId,
                    status: record.status,
                    receiptId: latestReceipt!.receiptId,
                    submittedAt: latestReceipt!.submittedAt,
                  },
                },
              ],
            },
          },
        };
      }
    }

    return structuredClone(stored.task);
  }

  private async handleTasksCancel(
    request: Request,
    tenant: VerifiedTenantOrigin,
    taskId: string,
    requestId: string,
  ): Promise<A2ATask> {
    const ctx = await authorizeAgentRequest(
      request,
      tenant,
      this.deps.auth,
      { channel: "a2a", requiredScopes: ["case.read"] },
      requestId,
    );

    const stored = await this.loadTask(taskId);
    if (!stored || stored.tenantId !== tenant.tenantId || stored.ownerPrincipalId !== ctx.principalId) {
      throw new AgentError(404, "TASK_NOT_FOUND", "Task not found.", requestId);
    }

    if (TERMINAL_TASK_STATES.has(stored.task.status.state)) {
      throw new AgentError(
        409,
        "TASK_TERMINAL_IMMUTABLE",
        "Cannot cancel a task that has already reached a terminal state.",
        requestId,
      );
    }

    // Canceling an A2A task stops ONLY the agent execution; it never withdraws the case or deletes receipts.
    stored.task = {
      ...stored.task,
      status: {
        state: "TASK_STATE_CANCELED",
        timestamp: this.now().toISOString(),
      },
    };
    return structuredClone(stored.task);
  }
}
