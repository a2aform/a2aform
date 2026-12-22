import {
  AppError,
  type JobsPort,
  type SubRouter,
  type SubRouterContext,
  type WorkerEnv,
} from "@a2aform/contracts";
import {
  evaluatePrecheck,
  type AttachmentLookup,
  type AttachmentMetadata,
  type CaseState,
  type FieldDefinition,
  type FormDefinition,
  type RuleDefinition,
} from "../../../packages/domain/src/index.ts";
import {
  AuditLogger,
  CustomDomainService,
  InMemoryIdentityStore,
  OAuthGrantService,
  OidcAuthService,
  PrincipalResolver,
  SessionManager,
  type Action,
  type IdentityStore,
} from "../../../packages/adapters/identity/src/index.ts";
import {
  D1CaseRepository,
  RepositoryError,
  type Channel as D1Channel,
  type D1Database,
  type PrecheckContext,
  type PrecheckEvaluator,
  type PrecheckIssue,
  type TenantContext,
  type UploadMetadata,
} from "../../../packages/adapters/d1/src/index.ts";
import { A2AFormMcpServer } from "../../../packages/adapters/mcp/src/server.ts";
import { A2AFormProtocolServer } from "../../../packages/adapters/a2a/src/server.ts";
import { R2ObjectStore, type R2BucketLike } from "../../../packages/adapters/files/r2.ts";
import { MemoryObjectStore, MemoryUploadMetadata } from "../../../packages/adapters/files/memory.ts";
import { DisabledMailProvider, type MailProvider } from "../../../packages/adapters/notify/mail.ts";
import { handleIdentityRoutes, type IdentityWorkerDeps } from "./identity/routes.ts";
import { createCasesRouter, type AuthResolver } from "./cases/router.ts";
import { createStaffRouter } from "./staff/router.ts";
import { MemoryStaffStore } from "./staff/memory-store.ts";
import { ReviewService } from "./staff/review.ts";
import { PublishingService } from "./staff/publishing.ts";
import type { StaffPrincipal, StaffStore, SubmissionFileReader } from "./staff/ports.ts";
import {
  agentCard,
  handleA2A,
  handleFormManifest,
  handleMcp,
  protectedResourceMetadata,
  type AgentWorkerDeps,
} from "./agents/handlers.ts";
import {
  AgentError,
  type AgentCaseService,
  type AgentPrincipalContext,
  type AuthRequirement,
  type CaseRecord as AgentCaseRecord,
  type Confirmation as AgentConfirmation,
  type FieldValue as AgentFieldValue,
  type Locale as AgentLocale,
  type Manifest as AgentManifest,
  type OAuthDelegationHook,
  type PrecheckResult as AgentPrecheckResult,
  type VerifiedDomainRegistry,
  type VerifiedTenantOrigin,
} from "./agents/contracts.ts";
import {
  MemoryJournal,
  MemoryOutboxStore,
  handleDeadLetterBatch,
  handleNotifyBatch,
  runScheduledJobs,
  type DeliveryJournal,
  type MessageBatchLike,
  type NotificationValidity,
  type OutboxStore,
  type QueueProducer,
  type RecipientDirectory,
} from "./jobs/index.ts";
import { createWorkerHandler, type WorkerDeps } from "./router.ts";

const PRECHECK_MESSAGES: Record<string, { message: string; suggestion: string }> = {
  REPLACEMENT_REQUIRED: {
    message: "Requested correction item must be updated before resubmitting.",
    suggestion: "Replace or update the requested field or attachment.",
  },
  MISSING: {
    message: "Required field or attachment is missing.",
    suggestion: "Provide a value or upload the required file.",
  },
  MANUAL_REVIEW_REQUESTED: {
    message: "Manual review requested because standard proof is unavailable.",
    suggestion: "You may proceed to confirmation; a reviewer will inspect this exception.",
  },
  REVIEW_REQUIRED: {
    message: "Attachment requires manual reviewer verification.",
    suggestion: "You may proceed to confirmation or upload a clearer copy.",
  },
  INVALID_DATE: {
    message: "Date must be a valid YYYY-MM-DD calendar date.",
    suggestion: "Enter the date in YYYY-MM-DD format.",
  },
  INVALID_RANGE: {
    message: "End date must be on or after the start date.",
    suggestion: "Check and correct the date range.",
  },
  DOCUMENT_MISMATCH: {
    message: "Document numbers across uploaded materials do not match.",
    suggestion: "Replace the mismatched document so both attachments refer to the same contract.",
  },
  SIGNATURES_INCOMPLETE: {
    message: "Signing proof does not show all required parties signed.",
    suggestion: "Upload a proof signed by all parties.",
  },
  UNSUPPORTED_EVIDENCE: {
    message: "Uploaded proof type is not accepted for this field.",
    suggestion: "Upload an accepted proof document.",
  },
  INVALID_ATTACHMENT: {
    message: "Attachment reference is invalid or not ready.",
    suggestion: "Re-upload the attachment.",
  },
  UNSAFE_ATTACHMENT: {
    message: "Attachment did not pass safety checks.",
    suggestion: "Upload a clean copy of the file.",
  },
};

/**
 * Bridges G01's pure TypeScript domain precheck engine (packages/domain)
 * into G03's D1CaseRepository PrecheckEvaluator port.
 */
export function createDomainPrecheckEvaluator(): PrecheckEvaluator {
  return (ctx: PrecheckContext): PrecheckIssue[] => {
    const data: Record<string, string> = {};
    for (const [k, v] of Object.entries(ctx.fields)) {
      if (v !== null && v !== undefined && String(v).trim() !== "") {
        data[k] = String(v);
      }
    }
    for (const [k, att] of Object.entries(ctx.attachments)) {
      if (att.attachmentId) {
        data[k] = att.attachmentId;
      }
    }

    const originals: Record<string, string | undefined> = {};
    if (ctx.correctionOriginals) {
      for (const [k, v] of Object.entries(ctx.correctionOriginals)) {
        originals[k] = v === null || v === undefined ? undefined : String(v);
      }
    }

    const domainFields: FieldDefinition[] = ctx.manifest.fields.map((f) => ({
      key: f.key,
      type: f.type === "number" ? "text" : f.type,
      required: f.required,
      webOnly: f.webOnly,
      pasteAllowed: f.pasteAllowed,
      visibleWhen: f.visibleWhen
        ? { key: f.visibleWhen.key, op: "equals", value: String(f.visibleWhen.equals) }
        : undefined,
      options: f.options?.map((o) => o.value),
    }));

    const domainRules: RuleDefinition[] = (ctx.manifest.rules ?? []).flatMap((r): RuleDefinition[] => {
      if (r.op === "dateOrder" && r.keys[0] && r.keys[1]) {
        return [{ op: "dateOrder", keys: [r.keys[0], r.keys[1]], code: r.code }];
      }
      if (r.op === "matchingDocumentNumber" && r.keys[0]) {
        return [{ op: "matchingDocumentNumber", keys: [r.keys[0], ...r.keys.slice(1)], code: r.code }];
      }
      if (r.op === "allPartiesSigned" && r.keys[0]) {
        return [{ op: "allPartiesSigned", keys: [r.keys[0]], code: r.code }];
      }
      if (r.op === "allowedEvidence" && r.keys[0]) {
        return [
          {
            op: "allowedEvidence",
            keys: [r.keys[0]],
            accepts: r.accepts ?? ["signedPage", "electronicCompletion"],
            code: r.code,
          },
        ];
      }
      return [];
    });

    const form: FormDefinition = {
      slug: ctx.manifest.slug,
      formVersion: ctx.manifest.formVersion,
      auth: ctx.manifest.auth === "anonymous" ? "anonymous" : "organization",
      fields: domainFields,
      rules: domainRules,
      allowManualReview: Boolean(ctx.manifest.allowManualReview),
      manualReviewFieldKey: "signedProof",
    };

    const state: CaseState = {
      caseId: "precheck",
      tenantId: "precheck",
      formSlug: ctx.manifest.slug,
      formVersion: ctx.manifest.formVersion,
      applicant: "precheck",
      version: 1,
      status: ctx.correctionOriginals ? "NEEDS_INFO" : "DRAFT",
      data,
      originals,
      hasOriginals: Boolean(ctx.correctionOriginals && Object.keys(ctx.correctionOriginals).length > 0),
      checkedVersion: null,
      manualReviewReason: ctx.manualReviewReason,
      correction: null,
      confirmationId: null,
      expiresAt: null,
      expiredConfirmationIds: [],
      receipts: [],
      confirmIdempotency: {},
      createdAt: 0,
      updatedAt: 0,
    };

    const lookupAttachment: AttachmentLookup = (key, attachmentId): AttachmentMetadata | undefined => {
      const att = ctx.attachments[key];
      if (!att || att.attachmentId !== attachmentId) return undefined;
      const ext = (att.extracted ?? {}) as Record<string, unknown>;
      return {
        attachmentId: att.attachmentId,
        fieldKey: att.fieldKey,
        fileName: att.filename,
        documentNumber: typeof ext.documentNumber === "string" ? ext.documentNumber : null,
        evidenceType: typeof ext.evidenceKind === "string" ? ext.evidenceKind : undefined,
        allPartiesSigned: typeof ext.allPartiesSigned === "boolean" ? ext.allPartiesSigned : null,
        scanStatus: att.state === "READY" ? "CLEAN" : att.state === "REJECTED" ? "REJECTED" : "PENDING",
      };
    };

    const result = evaluatePrecheck(state, form, lookupAttachment);
    return result.issues.map((issue) => {
      const copy = PRECHECK_MESSAGES[issue.code] ?? {
        message: `Validation issue: ${issue.code}`,
        suggestion: `Review field "${issue.key}".`,
      };
      return {
        key: issue.key,
        code: issue.code,
        severity: issue.severity,
        message: copy.message,
        suggestion: copy.suggestion,
      };
    });
  };
}

/**
 * Resolves G03's TenantContext from G02's PrincipalResolver.
 * Never trusts caller-asserted identity headers.
 */
export function createG02AuthResolver(resolver: PrincipalResolver): AuthResolver {
  return {
    async resolve(request: Request): Promise<TenantContext | null> {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();
      let action: Action;
      if (method === "GET" || method === "HEAD") {
        action = url.pathname.endsWith("/manifest")
          ? "getManifest"
          : url.pathname.startsWith("/confirm/")
            ? "openConfirmation"
            : url.pathname.endsWith("/cases")
              ? "listMyCases"
              : "getCase";
      } else if (url.pathname.endsWith("/approve")) {
        action = "approveAndSubmit";
      } else if (url.pathname.endsWith("/corrections")) {
        action = "requestCorrection";
      } else if (url.pathname.endsWith("/review")) {
        action = "acceptCase";
      } else if (url.pathname.endsWith("/withdraw")) {
        action = "withdrawCase";
      } else if (url.pathname.endsWith("/prechecks")) {
        action = "precheckCase";
      } else if (url.pathname.endsWith("/confirmations")) {
        action = "requestConfirmation";
      } else if (url.pathname.endsWith("/attachments")) {
        action = "putAttachment";
      } else if (method === "POST" && url.pathname.endsWith("/cases")) {
        action = "createCase";
      } else {
        action = "updateCase";
      }
      try {
        const resolved = await resolver.resolvePrincipal(request, action);
        if (!resolved.principal) return null;
        return {
          tenantId: resolved.tenantId,
          actorId: resolved.principal.principalId,
          channel: resolved.channel,
          clientId: resolved.clientId ?? "web",
          requestId: resolved.requestId,
          allowedFields: resolved.allowedFields ?? undefined,
          scopes: resolved.scopes,
          origin: url.origin,
        };
      } catch {
        return null;
      }
    },
  };
}

/**
 * Resolves G05's StaffPrincipal from G02's PrincipalResolver.
 */
export async function resolveStaffPrincipal(
  request: Request,
  resolver: PrincipalResolver,
): Promise<StaffPrincipal | null> {
  const method = request.method.toUpperCase();
  const action: Action = method === "GET" || method === "HEAD" ? "staffInbox" : "adminFormWrite";
  try {
    const resolved = await resolver.resolvePrincipal(request, action);
    if (!resolved.principal) return null;
    return {
      tenantId: resolved.tenantId,
      principalId: resolved.principal.principalId,
      channel: resolved.channel === "WEB" ? "web" : "agent",
      csrfValid: resolved.channel === "WEB" && resolved.principal.isTrustedWebSession,
      disabled: false,
    };
  } catch {
    return null;
  }
}

/**
 * Backs G06's AgentCaseService with G03's D1CaseRepository.
 * Note: A2A task state inside A2AFormProtocolServer is currently in-memory and needs D1 persistence (see TASKS.md).
 */
export function createD1AgentCaseService(repo: D1CaseRepository): AgentCaseService {
  const toTenantCtx = (ctx: AgentPrincipalContext): TenantContext => {
    const ch: D1Channel = ctx.channel === "mcp" ? "MCP" : ctx.channel === "a2a" ? "A2A" : "WEB";
    return {
      tenantId: ctx.tenantId,
      actorId: ctx.principalId ?? "anonymous",
      channel: ch,
      clientId: ctx.clientId ?? "agent",
      requestId: ctx.requestId,
      allowedFields: ctx.allowedFieldKeys,
      scopes: ctx.scopes,
      origin: ctx.origin,
    };
  };

  const mapRepoErr = (err: unknown, requestId: string): never => {
    if (err instanceof RepositoryError) {
      throw new AgentError(err.status, err.code, err.message, requestId, err.key);
    }
    if (err instanceof AgentError) throw err;
    throw new AgentError(500, "INTERNAL_ERROR", "Unexpected repository error.", requestId);
  };

  return {
    async getManifest(ctx, slug, locale) {
      try {
        const res = await repo.getPublishedFormBySlug(ctx.tenantId, slug);
        if (!res) {
          throw new AgentError(404, "NOT_FOUND", "Form not found.", ctx.requestId);
        }
        return {
          manifest: res.manifest as unknown as AgentManifest,
          locale,
          isPrivate: false,
        };
      } catch (err) {
        return mapRepoErr(err, ctx.requestId);
      }
    },

    async listMyCases(ctx, slug, cursor) {
      try {
        const list = await repo.listMyCases(toTenantCtx(ctx), slug, { cursor });
        return {
          items: list.items.map((item) => ({
            caseId: item.caseId,
            formVersion: item.formVersion,
            version: item.version,
            status: item.status,
            updatedAt: item.updatedAt,
          })),
          nextCursor: list.nextCursor,
        };
      } catch (err) {
        return mapRepoErr(err, ctx.requestId);
      }
    },

    async getCase(ctx, caseId, locale) {
      try {
        const c = await repo.getCase(toTenantCtx(ctx), caseId);
        return {
          record: c as unknown as AgentCaseRecord,
          locale,
        };
      } catch (err) {
        return mapRepoErr(err, ctx.requestId);
      }
    },

    async createCase(ctx, slug, formVersion, idempotencyKey) {
      try {
        const c = await repo.createCase(toTenantCtx(ctx), slug, { formVersion }, idempotencyKey);
        return c as unknown as AgentCaseRecord;
      } catch (err) {
        return mapRepoErr(err, ctx.requestId);
      }
    },

    async patchCase(ctx, caseId, version, fields, idempotencyKey) {
      try {
        const c = await repo.patchCase(
          toTenantCtx(ctx),
          caseId,
          { version, fields: fields as Record<string, AgentFieldValue> },
          idempotencyKey,
        );
        return c as unknown as AgentCaseRecord;
      } catch (err) {
        return mapRepoErr(err, ctx.requestId);
      }
    },

    async uploadAttachment(ctx, caseId, version, key, file, idempotencyKey) {
      try {
        const upload: UploadMetadata = {
          attachmentId: `att_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
          fieldKey: key,
          objectKey: `${ctx.tenantId}/${caseId}/${key}/${file.fileName}`,
          filename: file.fileName,
          mediaType:
            file.mediaType === "image/jpeg" || file.mediaType === "image/png"
              ? file.mediaType
              : "application/pdf",
          sizeBytes: file.bytes.byteLength,
          state: "READY",
          extracted: file.testMetadata
            ? {
                documentNumber: file.testMetadata.documentNumber,
                evidenceKind: file.testMetadata.evidenceType,
                allPartiesSigned: file.testMetadata.allPartiesSigned,
              }
            : undefined,
        };
        const c = await repo.putAttachment(
          toTenantCtx(ctx),
          caseId,
          { version, key, upload },
          idempotencyKey,
        );
        return c as unknown as AgentCaseRecord;
      } catch (err) {
        return mapRepoErr(err, ctx.requestId);
      }
    },

    async precheckCase(ctx, caseId, version, locale, idempotencyKey) {
      try {
        const p = await repo.precheckCase(toTenantCtx(ctx), caseId, { version }, idempotencyKey);
        return {
          precheck: p as unknown as AgentPrecheckResult,
          locale,
        };
      } catch (err) {
        return mapRepoErr(err, ctx.requestId);
      }
    },

    async requestConfirmation(ctx, caseId, version, precheckId, idempotencyKey) {
      try {
        const conf = await repo.requestConfirmation(
          toTenantCtx(ctx),
          caseId,
          { version, precheckId },
          idempotencyKey,
        );
        return conf as unknown as AgentConfirmation;
      } catch (err) {
        return mapRepoErr(err, ctx.requestId);
      }
    },
  };
}

/**
 * Backs G06's OAuthDelegationHook with G02's PrincipalResolver.
 */
export function createG02OAuthDelegationHook(resolver: PrincipalResolver): OAuthDelegationHook {
  return {
    async resolveAgentPrincipal(
      request: Request,
      tenant: VerifiedTenantOrigin,
      requirement: AuthRequirement,
    ): Promise<AgentPrincipalContext> {
      if (requirement.allowAnonymous && !request.headers.get("authorization")) {
        return {
          tenantId: tenant.tenantId,
          origin: tenant.origin,
          principalId: null,
          channel: requirement.channel,
          clientId: null,
          grantId: null,
          scopes: [],
          allowedFormSlugs: ["*"],
          locale: "zh-CN",
          requestId: `req_${crypto.randomUUID().slice(0, 8)}`,
        };
      }
      try {
        const resolved = await resolver.resolvePrincipal(request, "getCase", {
          agentChannel: requirement.channel === "a2a" ? "A2A" : "MCP",
          skipCsrf: true,
        });
        if (!resolved.principal) {
          throw new AgentError(401, "UNAUTHENTICATED", "Bearer token required.", resolved.requestId);
        }
        return {
          tenantId: resolved.tenantId,
          origin: tenant.origin,
          principalId: resolved.principal.principalId,
          channel: requirement.channel,
          clientId: resolved.clientId ?? null,
          grantId: resolved.grantId ?? null,
          scopes: resolved.scopes as AgentPrincipalContext["scopes"],
          allowedFormSlugs: resolved.grantFormSlug ? [resolved.grantFormSlug] : ["*"],
          allowedFieldKeys: resolved.allowedFields ?? undefined,
          locale: resolved.locale as AgentLocale,
          requestId: resolved.requestId,
        };
      } catch (err) {
        if (err instanceof AgentError) throw err;
        throw new AgentError(401, "UNAUTHENTICATED", "Invalid or revoked bearer token.");
      }
    },
  };
}

export interface IntegratedWorkerOptions {
  identityStore?: IdentityStore;
  staffStore?: StaffStore;
  submissionFiles?: SubmissionFileReader;
  outboxStore?: OutboxStore;
  deliveryJournal?: DeliveryJournal;
  mailProvider?: MailProvider;
  domainRegistry?: VerifiedDomainRegistry;
  /** Optional explicit D1Database override for local/unit tests when env.DB is not bound. */
  d1Override?: D1Database;
  /** Optional custom AuthResolver override for tests. */
  authOverride?: AuthResolver;
}

/**
 * Builds the integrated Cloudflare Worker handler wiring G01, G02, G03, G05, G06, and G07.
 */
export function createIntegratedWorkerHandler(
  opts: IntegratedWorkerOptions = {},
): ExportedHandler<WorkerEnv> {
  const idStore = opts.identityStore ?? new InMemoryIdentityStore();
  const auditLogger = new AuditLogger({ store: idStore });
  const domainService = new CustomDomainService({ store: idStore });
  const oidcService = new OidcAuthService({ store: idStore });
  const sessionManager = new SessionManager({ store: idStore });
  const oauthService = new OAuthGrantService({ store: idStore });
  const resolver = new PrincipalResolver({
    store: idStore,
    domainService,
    sessionManager,
    oauthService,
    auditLogger,
  });

  const identityDeps: IdentityWorkerDeps = {
    store: idStore,
    domainService,
    oidcService,
    sessionManager,
    oauthService,
    resolver,
    auditLogger,
  };

  const identityRoutes: SubRouter = {
    async handle(rc: SubRouterContext): Promise<Response | null> {
      return handleIdentityRoutes(rc.request, identityDeps);
    },
  };

  const staffStore = opts.staffStore ?? new MemoryStaffStore();
  const staffFiles: SubmissionFileReader = opts.submissionFiles ?? {
    async read() {
      return null;
    },
  };
  const staffClock = { now: () => new Date() };
  const publishing = new PublishingService({
    store: staffStore,
    clock: staffClock,
    async environment() {
      return {
        hosts: [
          {
            host: "forms.example.org",
            verified: true,
            https: true,
            tenantMatches: true,
          },
        ],
        canonicalHost: "forms.example.org",
        oauthConfigured: true,
        channelSelfChecks: { mcp: true, a2a: true },
        activeReviewerIds: ["rev_default"],
        activeSpecialistIds: ["spec_default"],
        loginConfigured: true,
      };
    },
  });
  const review = new ReviewService({
    store: staffStore,
    files: staffFiles,
    clock: staffClock,
    ids: { next: (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 8)}` },
  });
  const staffHandler = createStaffRouter({
    review,
    publishing,
    store: staffStore,
    clock: staffClock,
    async canCreateForms(p) {
      return !p.disabled && p.channel === "web";
    },
    requestId: () => `req_${crypto.randomUUID().slice(0, 8)}`,
  });

  const staffRoutes: SubRouter = {
    async handle(rc: SubRouterContext): Promise<Response | null> {
      const principal = await resolveStaffPrincipal(rc.request, resolver);
      return staffHandler(rc.request, { principal });
    },
  };

  const precheckEvaluator = createDomainPrecheckEvaluator();
  const authResolver = opts.authOverride ?? createG02AuthResolver(resolver);

  const getRepo = (env: WorkerEnv): D1CaseRepository | null => {
    const db = (opts.d1Override ?? env.DB) as unknown as D1Database | undefined;
    if (!db) return null;
    return new D1CaseRepository(db, { precheckEvaluator });
  };

  const casesRoutes: SubRouter = {
    async handle(rc: SubRouterContext): Promise<Response | null> {
      const repo = getRepo(rc.env);
      if (!repo) {
        throw new AppError("SERVICE_UNAVAILABLE", "D1 database binding (DB) is not configured.");
      }
      const handleCases = createCasesRouter({ repo, auth: authResolver });
      return handleCases(rc.request);
    },
  };

  const domainRegistry: VerifiedDomainRegistry = opts.domainRegistry ?? {
    resolveOrigin(origin: string): VerifiedTenantOrigin | null {
      try {
        const parsed = new URL(origin);
        return {
          tenantId: "t_default",
          origin: parsed.origin,
          displayName: "A2A Form",
          authConfigured: true,
          authorizationServer: parsed.origin,
          mcpEnabled: true,
          a2aEnabled: true,
        };
      } catch {
        return null;
      }
    },
  };

  const oauthHook = createG02OAuthDelegationHook(resolver);
  // Note: A2AFormProtocolServer keeps A2A task state in memory per isolate;
  // D1 task persistence (a2a_tasks table) is tracked in TASKS.md for G03+G06.
  const a2aServers = new WeakMap<D1CaseRepository, A2AFormProtocolServer>();
  const mcpServers = new WeakMap<D1CaseRepository, A2AFormMcpServer>();

  const agentRoutes: SubRouter = {
    async handle(rc: SubRouterContext): Promise<Response | null> {
      const { pathname } = rc.url;
      if (pathname === "/.well-known/agent-card.json") {
        const dummyDeps: AgentWorkerDeps = {
          domains: domainRegistry,
          auth: oauthHook,
          cases: {} as AgentCaseService,
        };
        return agentCard(rc.request, dummyDeps);
      }
      if (pathname === "/.well-known/oauth-protected-resource") {
        const dummyDeps: AgentWorkerDeps = {
          domains: domainRegistry,
          auth: oauthHook,
          cases: {} as AgentCaseService,
        };
        return protectedResourceMetadata(rc.request, dummyDeps);
      }
      const repo = getRepo(rc.env);
      if (!repo) {
        throw new AppError("SERVICE_UNAVAILABLE", "D1 database binding (DB) is not configured.");
      }
      const agentDeps: AgentWorkerDeps = {
        domains: domainRegistry,
        auth: oauthHook,
        cases: createD1AgentCaseService(repo),
      };
      if (pathname === "/mcp" || pathname.startsWith("/mcp/")) {
        let server = mcpServers.get(repo);
        if (!server) {
          server = new A2AFormMcpServer(agentDeps);
          mcpServers.set(repo, server);
        }
        return handleMcp(rc.request, { ...agentDeps, mcpServer: server });
      }
      if (pathname === "/a2a" || pathname.startsWith("/a2a/")) {
        let server = a2aServers.get(repo);
        if (!server) {
          server = new A2AFormProtocolServer(agentDeps);
          a2aServers.set(repo, server);
        }
        return handleA2A(rc.request, { ...agentDeps, a2aServer: server });
      }
      if (pathname.startsWith("/f/")) {
        const slug = decodeURIComponent(pathname.slice(3).split("/")[0] ?? "");
        return handleFormManifest(rc.request, slug, agentDeps);
      }
      return null;
    },
  };

  const outboxStore = opts.outboxStore ?? new MemoryOutboxStore();
  const journal = opts.deliveryJournal ?? new MemoryJournal();
  const mailProvider = opts.mailProvider ?? new DisabledMailProvider();
  const uploadMetaStore = new MemoryUploadMetadata();

  const defaultRecipients: RecipientDirectory = {
    async resolve() {
      return null;
    },
  };
  const defaultValidity: NotificationValidity = {
    async isStillRelevant() {
      return true;
    },
  };

  const jobs: JobsPort = {
    async consume(batch, _env, _ctx) {
      const now = () => Math.floor(Date.now() / 1000);
      const queueBatch: MessageBatchLike = {
        queue: batch.queue,
        messages: batch.messages.map((m) => ({
          body: m.body,
          attempts: 1,
          ack: () => m.ack(),
          retry: (o?: { delaySeconds?: number }) => m.retry(o),
        })),
      };
      if (batch.queue.toLowerCase().includes("dlq") || batch.queue.toLowerCase().includes("dead")) {
        await handleDeadLetterBatch({ outbox: outboxStore, journal, now }, queueBatch);
      } else {
        await handleNotifyBatch(
          {
            outbox: outboxStore,
            mail: mailProvider,
            recipients: defaultRecipients,
            validity: defaultValidity,
            journal,
            now,
          },
          queueBatch,
        );
      }
    },
    async sweep(_controller, env, _ctx) {
      const now = () => Math.floor(Date.now() / 1000);
      const objects = env.FILES
        ? new R2ObjectStore(env.FILES as unknown as R2BucketLike)
        : new MemoryObjectStore();
      const queue: QueueProducer = env.NOTIFY_QUEUE
        ? {
            send: (body) => env.NOTIFY_QUEUE!.send(body),
          }
        : {
            async send() {
              // No-op when NOTIFY_QUEUE binding is absent
            },
          };
      await runScheduledJobs({
        outbox: outboxStore,
        queue,
        mail: mailProvider,
        journal,
        objects,
        metadata: uploadMetaStore,
        now,
      });
    },
  };

  const deps: WorkerDeps = {
    identityRoutes,
    casesRoutes,
    staffRoutes,
    agentRoutes,
    jobs,
  };

  return createWorkerHandler(deps);
}
