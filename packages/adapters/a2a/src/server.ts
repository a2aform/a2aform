// A2A v1.0.1 JSON-RPC 2.0 server for A2A Form.
// Enforces: no credentials in messages, immutable terminal tasks (AF-039),
// TASK_STATE_INPUT_REQUIRED -> TASK_STATE_AUTH_REQUIRED -> TASK_STATE_COMPLETED (only after browser receipt),
// isolated practice simulations (formalSideEffectsCount === 0, 403 SIMULATION_ONLY on escalation),
// prompt-injection sanitization, repeated-group single-item correction, and cancellation limited to agent task execution.
import {
  A2A_FORM_EXTENSION_NAMESPACE,
  A2A_FORM_EXTENSION_VERSION,
  AgentError,
  negotiateLocale,
  type AgentCaseService,
  type AgentCatalogService,
  type AgentPrincipalContext,
  type AgentSimulationService,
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
  TERMINAL_TASK_STATES,
  type A2ADataPart,
  type A2AFormAction,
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
  catalog?: AgentCatalogService;
  simulations?: AgentSimulationService;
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
  kind: "prepare" | "status" | "simulation";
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
  "confirm_and_submit",
  "submit_case",
  "submit_application",
  "final_submit",
  "requestCorrection",
  "request_correction",
  "acceptCase",
  "accept_case",
  "withdrawCase",
  "withdraw_case",
]);

const FORBIDDEN_CONTRIBUTION_ACTIONS = new Set([
  "submit_contribution",
  "create_contribution",
  "publish_template",
  "publish_contribution",
  "auto_contribute",
]);

const FORBIDDEN_SIMULATION_ESCALATION_ACTIONS = new Set([
  "escalate_simulation",
  "convert_simulation_to_case",
  "submit_simulation",
  "submit_official_from_simulation",
  "promote_simulation",
]);

const READ_ONLY_ACTIONS = new Set<A2AFormAction>([
  "get_form",
  "list_my_cases",
  "get_case",
  "search_forms",
  "discover_form",
  "get_form_schema",
  "get_form_requirements",
  "explain_field",
  "get_supported_actions",
  "get_application_status",
  "get_receipt",
  "get_correction_request",
]);

const SIMULATION_ACTIONS = new Set<A2AFormAction>([
  "start_simulation",
  "validate_simulation",
  "finish_simulation",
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

  const actionStr = String(payload.action);
  if (FORBIDDEN_A2A_ACTIONS.has(actionStr)) {
    throw new AgentError(
      403,
      "AGENT_CONFIRMATION_FORBIDDEN",
      "A2A agents cannot perform final confirmation, staff review, or case withdrawal.",
      requestId,
    );
  }
  if (FORBIDDEN_CONTRIBUTION_ACTIONS.has(actionStr)) {
    throw new AgentError(
      403,
      "AGENT_CONTRIBUTION_FORBIDDEN",
      "A2A agents cannot automatically submit or publish public template contributions.",
      requestId,
    );
  }
  if (FORBIDDEN_SIMULATION_ESCALATION_ACTIONS.has(actionStr)) {
    throw new AgentError(
      403,
      "SIMULATION_ONLY",
      "Simulation sessions cannot be escalated or submitted to official intake.",
      requestId,
    );
  }

  const allowUrlArg = actionStr === "discover_form" || actionStr === "get_supported_actions";
  assertSafeAgentArguments(dataPart.data, requestId, { allowUrlArg });

  return payload;
}

function requiredScopesForAction(action: A2AFormAction): OAuthScope[] {
  switch (action) {
    case "get_form":
    case "search_forms":
    case "discover_form":
    case "get_form_schema":
    case "get_form_requirements":
    case "explain_field":
    case "get_supported_actions":
    case "start_simulation":
    case "validate_simulation":
    case "finish_simulation":
      return ["form.read"];
    case "list_my_cases":
    case "get_case":
    case "get_application_status":
    case "get_receipt":
    case "get_correction_request":
      return ["case.read"];
    case "create_case":
    case "patch_case":
    case "update_correction":
      return ["case.write"];
    case "upload_attachment":
      return ["case.write", "attachment.write"];
    case "precheck_case":
      return ["case.check"];
    case "request_confirmation":
      return ["confirmation.request"];
    case "request_resubmission":
      return ["case.check", "confirmation.request"];
    case "prepare_form":
      return ["form.read", "case.read", "case.write", "case.check"];
  }
}

export class A2AFormProtocolServer {
  private readonly deps: A2AServerDeps;
  private readonly idempotency: AdapterIdempotencyStore;
  private readonly catalog: AgentCatalogService;
  private readonly simulations: AgentSimulationService;
  private readonly tasks = new Map<string, StoredA2ATask>();
  private readonly now: () => Date;

  constructor(deps: A2AServerDeps) {
    this.deps = deps;
    this.idempotency = deps.idempotency ?? new AdapterIdempotencyStore();
    const builtIn = new InMemoryAgentSimulationService();
    this.catalog = deps.catalog ?? builtIn;
    this.simulations = deps.simulations ?? builtIn;
    this.now = deps.now ?? (() => new Date());
  }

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

    if (payload.caseId && payload.caseId.startsWith("sim_")) {
      throw new AgentError(
        403,
        "SIMULATION_ONLY",
        "Simulation sessions cannot be used with formal case or confirmation actions.",
        requestId,
      );
    }

    let resolvedSlug: string | undefined;
    let resolvedFormUrl: string | undefined;
    const isFormalFormUrlAction =
      payload.action === "get_form" ||
      payload.action === "list_my_cases" ||
      payload.action === "create_case" ||
      payload.action === "prepare_form";

    if (payload.formUrl && isFormalFormUrlAction) {
      // Reject simulation / catalog URLs when attempting formal create/prepare!
      let parsedRes;
      try {
        parsedRes = resolveResourceUrl(payload.formUrl, this.deps.domains, requestId);
      } catch {
        parsedRes = null;
      }
      if (parsedRes && parsedRes.routeKind === "simulation") {
        throw new AgentError(
          403,
          "SIMULATION_ONLY",
          "Simulation URLs are practice-only and cannot create formal applications.",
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
          `Resource '${parsedRes.routeKind}' cannot be used for official intake.`,
          requestId,
        );
      }

      const resolved = resolveFormUrl(payload.formUrl, this.deps.domains, requestId);
      if (resolved.tenant.tenantId !== tenant.tenantId) {
        throw new AgentError(403, "CROSS_TENANT_FORM_URL", "formUrl belongs to another tenant.", requestId);
      }
      await assertFormUrlOriginAllowed(payload.formUrl, request, tenant, this.deps.domains, requestId);
      resolvedSlug = resolved.slug;
      resolvedFormUrl = resolved.canonicalFormUrl;
    }

    const requiredScopes = requiredScopesForAction(payload.action);
    if ((payload.action === "prepare_form" || payload.action === "update_correction") && payload.attachment) {
      requiredScopes.push("attachment.write");
    }

    const allowAnonymous =
      payload.action === "search_forms" ||
      payload.action === "discover_form" ||
      payload.action === "get_supported_actions" ||
      SIMULATION_ACTIONS.has(payload.action);

    const ctx = await authorizeAgentRequest(
      request,
      tenant,
      this.deps.auth,
      {
        channel: "a2a",
        requiredScopes,
        formSlug: resolvedSlug,
        caseId: payload.caseId,
        allowAnonymous,
      },
      requestId,
    );

    // Check existing task if taskId is supplied
    let storedTask: StoredA2ATask | undefined;
    if (message.taskId) {
      storedTask = await this.loadTask(message.taskId);
      if (!storedTask || storedTask.tenantId !== tenant.tenantId || storedTask.ownerPrincipalId !== (ctx.principalId ?? "anonymous")) {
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

    // Isolated simulation actions (strictly zero formal side effects!)
    if (SIMULATION_ACTIONS.has(payload.action)) {
      return this.executeSimulationAction(ctx, tenant, taskId, contextId, payload, locale, nowIso, requestId);
    }

    // Read-only status & discovery actions -> TASK_STATE_COMPLETED (with readOnly: true, submitted: false)
    if (READ_ONLY_ACTIONS.has(payload.action)) {
      const data = await this.executeStatusAction(request, tenant, ctx, payload, resolvedSlug, resolvedFormUrl, locale, requestId);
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
                  extension: {
                    namespace: A2A_FORM_EXTENSION_NAMESPACE,
                    version: A2A_FORM_EXTENSION_VERSION,
                  },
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
        ownerPrincipalId: ctx.principalId ?? "anonymous",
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

  private async executeSimulationAction(
    ctx: AgentPrincipalContext,
    tenant: VerifiedTenantOrigin,
    taskId: string,
    contextId: string,
    payload: A2AFormPayload,
    locale: Locale,
    nowIso: string,
    requestId: string,
  ): Promise<A2ATask> {
    let simData: Record<string, unknown>;
    let state: A2ATask["status"]["state"];

    if (payload.action === "start_simulation") {
      if (!payload.scenarioId) throw new AgentError(400, "INVALID_INPUT", "scenarioId is required.", requestId);
      const started = await this.simulations.startSimulation({
        scenarioId: payload.scenarioId,
        mode: payload.mode ?? "dual_agent",
        locale,
        loadTypicalErrors: payload.loadTypicalErrors === true,
      });
      simData = {
        ...started,
        boundaryKind: "simulation_practice",
        submitted: false,
        officialSubmissionCreated: false,
      };
      state = started.initialResult.passed ? "TASK_STATE_COMPLETED" : "TASK_STATE_INPUT_REQUIRED";
    } else if (payload.action === "validate_simulation") {
      if (!payload.sessionId) throw new AgentError(400, "INVALID_INPUT", "sessionId is required.", requestId);
      const validated = await this.simulations.validateSimulation({
        sessionId: payload.sessionId,
        valuesPatch: payload.valuesPatch,
        locale,
      });
      simData = {
        ...validated,
        boundaryKind: "simulation_practice",
        submitted: false,
        officialSubmissionCreated: false,
      };
      state = validated.result.passed ? "TASK_STATE_COMPLETED" : "TASK_STATE_INPUT_REQUIRED";
    } else {
      if (!payload.sessionId) throw new AgentError(400, "INVALID_INPUT", "sessionId is required.", requestId);
      const finished = await this.simulations.finishSimulation({
        sessionId: payload.sessionId,
        clearAnswers: payload.clearAnswers === true,
        locale,
      });
      simData = {
        ...finished,
        boundaryKind: "simulation_practice",
        submitted: false,
      };
      state = "TASK_STATE_COMPLETED";
    }

    const task: A2ATask = {
      id: taskId,
      contextId,
      status: {
        state,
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
                extension: {
                  namespace: A2A_FORM_EXTENSION_NAMESPACE,
                  version: A2A_FORM_EXTENSION_VERSION,
                },
                ...simData,
              },
            },
          ],
        },
      },
      metadata: {
        skill: "form.prepare",
        boundaryKind: "simulation_practice",
        formalSideEffectsCount: 0,
      },
    };

    await this.saveTask(taskId, {
      task,
      tenantId: tenant.tenantId,
      ownerPrincipalId: ctx.principalId ?? "anonymous",
      clientId: ctx.clientId,
      receiptCountAtStart: 0,
      kind: "simulation",
    });
    return structuredClone(task);
  }

  private async executeStatusAction(
    request: Request,
    tenant: VerifiedTenantOrigin,
    ctx: AgentPrincipalContext,
    payload: A2AFormPayload,
    resolvedSlug: string | undefined,
    resolvedFormUrl: string | undefined,
    locale: Locale,
    requestId: string,
  ): Promise<Record<string, unknown>> {
    switch (payload.action) {
      case "get_form": {
        if (!resolvedSlug) throw new AgentError(400, "INVALID_INPUT", "formUrl is required.", requestId);
        const res = await this.deps.cases.getManifest(ctx, resolvedSlug, locale);
        assertFormChannelEnabled(res.manifest, "a2a", requestId, locale);
        const clean = sanitizeManifestForAgent(res.manifest);
        return {
          formUrl: resolvedFormUrl,
          locale: res.locale,
          manifest: clean.manifest,
          ...(clean.warnings.length > 0 ? { securityWarnings: clean.warnings, untrustedDataNotice: UNTRUSTED_DATA_NOTICE } : {}),
        };
      }
      case "list_my_cases": {
        if (!resolvedSlug) throw new AgentError(400, "INVALID_INPUT", "formUrl is required.", requestId);
        const list = await this.deps.cases.listMyCases(ctx, resolvedSlug);
        return { formUrl: resolvedFormUrl, items: list.items };
      }
      case "get_case": {
        if (!payload.caseId) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
        const res = await this.deps.cases.getCase(ctx, payload.caseId, locale);
        return { locale: res.locale, case: sanitizeCaseForAgent(res.record, undefined, ctx.allowedFieldKeys) };
      }
      case "search_forms": {
        const res = await this.catalog.searchCatalog(
          {
            q: payload.q,
            country: payload.country,
            category: payload.category,
            kind: payload.kind as never,
            year: payload.year,
          },
          locale,
        );
        const clean = sanitizeCatalogItemsForAgent(res.items);
        return {
          items: clean.items,
          indexVersion: res.indexVersion,
          untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
          securityWarnings: clean.warnings,
        };
      }
      case "discover_form": {
        const target = payload.url ?? payload.formUrl;
        if (!target) throw new AgentError(400, "INVALID_INPUT", "url or formUrl is required.", requestId);
        await assertFormUrlOriginAllowed(target, request, tenant, this.deps.domains, requestId);
        const doc = await discoverResource({
          url: target,
          locale,
          domains: this.deps.domains,
          cases: this.deps.cases,
          catalog: this.catalog,
          simulations: this.simulations,
          ctx,
          requestId,
        });
        return doc as unknown as Record<string, unknown>;
      }
      case "get_supported_actions": {
        const target = payload.url ?? payload.formUrl;
        if (!target) throw new AgentError(400, "INVALID_INPUT", "url or formUrl is required.", requestId);
        await assertFormUrlOriginAllowed(target, request, tenant, this.deps.domains, requestId);
        const doc = await discoverResource({
          url: target,
          locale,
          domains: this.deps.domains,
          cases: this.deps.cases,
          catalog: this.catalog,
          simulations: this.simulations,
          ctx,
          requestId,
        });
        return summarizeSupportedActions(doc) as unknown as Record<string, unknown>;
      }
      case "get_form_schema": {
        const target = payload.formUrl ?? payload.url;
        if (target) {
          const parsed = resolveResourceUrl(target, this.deps.domains, requestId);
          await assertFormUrlOriginAllowed(target, request, tenant, this.deps.domains, requestId);
          if (parsed.routeKind === "official_form" && parsed.slug) {
            const m = await this.deps.cases.getManifest(ctx, parsed.slug, locale);
            assertFormChannelEnabled(m.manifest, "a2a", requestId, locale);
            const clean = sanitizeManifestForAgent(m.manifest);
            return {
              resourceType: "official_form",
              schema: clean.manifest,
              untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
              securityWarnings: clean.warnings,
            };
          }
          if (parsed.resourceId) {
            const defSpec = await this.catalog.getTemplateDefinition(parsed.resourceId);
            if (!defSpec) throw new AgentError(404, "CATALOG_RESOURCE_NOT_FOUND", "Schema not found.", requestId);
            const clean = sanitizeDefinitionSpecForAgent(defSpec);
            return {
              resourceType: parsed.routeKind,
              schema: clean.definition,
              untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
              securityWarnings: clean.warnings,
            };
          }
        }
        if (payload.resourceId) {
          const defSpec = await this.catalog.getTemplateDefinition(payload.resourceId);
          if (!defSpec) throw new AgentError(404, "CATALOG_RESOURCE_NOT_FOUND", "Schema not found.", requestId);
          const clean = sanitizeDefinitionSpecForAgent(defSpec);
          return {
            resourceType: "simulation",
            schema: clean.definition,
            untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
            securityWarnings: clean.warnings,
          };
        }
        throw new AgentError(400, "INVALID_INPUT", "formUrl or resourceId is required.", requestId);
      }
      case "get_form_requirements": {
        const target = payload.formUrl ?? payload.url;
        if (target) {
          const parsed = resolveResourceUrl(target, this.deps.domains, requestId);
          await assertFormUrlOriginAllowed(target, request, tenant, this.deps.domains, requestId);
          if (parsed.routeKind === "official_form" && parsed.slug) {
            const m = await this.deps.cases.getManifest(ctx, parsed.slug, locale);
            return summarizeFormRequirements({
              canonicalUrl: parsed.canonicalUrl,
              resourceType: "official_form",
              locale: m.locale,
              manifest: m.manifest,
            }) as unknown as Record<string, unknown>;
          }
          if (parsed.resourceId) {
            const defSpec = await this.catalog.getTemplateDefinition(parsed.resourceId);
            if (!defSpec) throw new AgentError(404, "CATALOG_RESOURCE_NOT_FOUND", "Resource not found.", requestId);
            return summarizeFormRequirements({
              canonicalUrl: parsed.canonicalUrl,
              resourceType: "simulation",
              locale,
              definition: defSpec,
            }) as unknown as Record<string, unknown>;
          }
        }
        throw new AgentError(400, "INVALID_INPUT", "formUrl is required.", requestId);
      }
      case "explain_field": {
        if (!payload.fieldPath) throw new AgentError(400, "INVALID_INPUT", "fieldPath is required.", requestId);
        const target = payload.formUrl ?? payload.url;
        if (target) {
          const parsed = resolveResourceUrl(target, this.deps.domains, requestId);
          await assertFormUrlOriginAllowed(target, request, tenant, this.deps.domains, requestId);
          if (parsed.routeKind === "official_form" && parsed.slug) {
            const m = await this.deps.cases.getManifest(ctx, parsed.slug, locale);
            return explainFormField({
              fieldPath: payload.fieldPath,
              locale: m.locale,
              manifest: m.manifest,
              requestId,
            }) as unknown as Record<string, unknown>;
          }
        }
        if (payload.resourceId) {
          const defSpec = await this.catalog.getTemplateDefinition(payload.resourceId);
          if (!defSpec) throw new AgentError(404, "CATALOG_RESOURCE_NOT_FOUND", "Resource not found.", requestId);
          return explainFormField({
            fieldPath: payload.fieldPath,
            locale,
            definition: defSpec,
            requestId,
          }) as unknown as Record<string, unknown>;
        }
        throw new AgentError(400, "INVALID_INPUT", "formUrl or resourceId is required.", requestId);
      }
      case "get_application_status": {
        if (!payload.caseId) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
        const { record } = await this.deps.cases.getCase(ctx, payload.caseId, locale);
        return {
          caseId: record.caseId,
          status: record.status,
          version: record.version,
          receiptCount: record.receipts.length,
          hasActiveCorrection: record.status === "NEEDS_INFO" && Boolean(record.correction),
          updatedAt: record.updatedAt,
        };
      }
      case "get_receipt": {
        if (!payload.caseId) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
        const { record } = await this.deps.cases.getCase(ctx, payload.caseId, locale);
        return {
          caseId: record.caseId,
          receiptCount: record.receipts.length,
          receipts: record.receipts,
        };
      }
      case "get_correction_request": {
        if (!payload.caseId) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
        const { record } = await this.deps.cases.getCase(ctx, payload.caseId, locale);
        if (record.status !== "NEEDS_INFO" || !record.correction) {
          throw new AgentError(404, "NO_ACTIVE_CORRECTION", "No active correction request on this case.", requestId);
        }
        const cleanCor = sanitizeCorrectionForAgent(record.correction);
        return {
          caseId: record.caseId,
          version: record.version,
          correctionId: cleanCor.correction.correctionId,
          allowedFieldPaths: cleanCor.correction.keys,
          reason: cleanCor.correction.reason,
          untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
          securityWarnings: cleanCor.warnings,
        };
      }
      default:
        throw new AgentError(400, "INVALID_INPUT", `Unsupported status action: ${payload.action}`, requestId);
    }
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
    } else if (payload.action === "update_correction") {
      if (!caseId || !currentCase) throw new AgentError(400, "INVALID_INPUT", "caseId is required.", requestId);
      if (currentCase.status !== "NEEDS_INFO") {
        throw new AgentError(409, "INVALID_STATE", "update_correction requires NEEDS_INFO status.", requestId);
      }
      if (payload.fields && Object.keys(payload.fields).length > 0) {
        const ver = payload.version ?? currentCase.version;
        const { key } = this.idempotency.resolveKey(`a2a:cor_patch:${taskId}:${ver}`, payload.fields);
        currentCase = await this.deps.cases.patchCase(ctx, caseId, ver, payload.fields, key);
      }
      if (payload.attachment) {
        const bytes = Uint8Array.from(atob(payload.attachment.contentBase64), (c) => c.charCodeAt(0));
        const { key } = this.idempotency.resolveKey(
          `a2a:cor_att:${taskId}:${currentCase.version}:${payload.attachment.key}`,
          { fileName: payload.attachment.fileName, key: payload.attachment.key },
        );
        currentCase = await this.deps.cases.uploadAttachment(
          ctx,
          caseId,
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
    } else if (payload.action === "prepare_form") {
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

    // Handle explicit request_confirmation or request_resubmission -> TASK_STATE_AUTH_REQUIRED
    if (payload.action === "request_confirmation" || payload.action === "request_resubmission") {
      const ver = payload.version ?? currentCase.version;
      let precheckId = payload.precheckId;

      if (payload.action === "request_resubmission") {
        if (currentCase.status !== "NEEDS_INFO") {
          throw new AgentError(409, "INVALID_STATE", "request_resubmission requires NEEDS_INFO status.", requestId);
        }
        const { key: pcKey } = this.idempotency.resolveKey(`a2a:resub_pc:${taskId}:${ver}`, { caseId, ver, locale });
        const { precheck } = await this.deps.cases.precheckCase(ctx, caseId, ver, locale, pcKey);
        if (!precheck.passed) {
          throw new AgentError(409, "PRECHECK_REQUIRED", "Correction precheck failed before resubmission.", requestId);
        }
        precheckId = precheckId ?? precheck.precheckId;
      }

      if (!precheckId) {
        throw new AgentError(400, "INVALID_INPUT", "precheckId is required for request_confirmation.", requestId);
      }
      const { key } = this.idempotency.resolveKey(`a2a:confirm:${taskId}:${ver}`, {
        caseId,
        ver,
        precheckId,
      });
      const confirmation = await this.deps.cases.requestConfirmation(ctx, caseId, ver, precheckId, key);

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
                  submitted: false,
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

    // Run precheck (explicit precheck_case or end of prepare_form / create / patch / upload / update_correction)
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
                nextAction: precheck.passed
                  ? currentCase.status === "NEEDS_INFO"
                    ? "request_resubmission"
                    : "request_confirmation"
                  : "provide_missing_or_fix_issues",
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
        await this.saveTask(taskId, stored);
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
    await this.saveTask(taskId, stored);
    return structuredClone(stored.task);
  }
}
