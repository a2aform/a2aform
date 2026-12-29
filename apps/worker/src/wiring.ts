
import { cleanupRegisteredClients, type OAuthBrowserDeps } from "./identity/oauth-browser.ts";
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
  RemoteOidcTokenVerifier,
  PrincipalResolver,
  SessionManager,
  formatClearSessionCookie,
  formatSetSessionCookie,
  parseSessionCookie,
  type Action,
  type IdentityStore,
  type OidcTokenVerifier,
} from "../../../packages/adapters/identity/src/index.ts";
import {
  D1A2ATaskStore,
  D1CaseRepository,
  D1CatalogImporter,
  D1CatalogRepository,
  D1DeliveryJournal,
  D1IdentityStore,
  D1StaffStore,
  D1UploadMetadataStore,
  RepositoryError,
  buildGoldenRawRecords,
  d1SqlExecutor,
  type CatalogActor,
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
import {
  UnavailableObjectStore,
  allowsEphemeralFileStorage,
  fileStorageMessage,
  isFileStorageUnavailable,
  FILE_STORAGE_UNAVAILABLE,
} from "../../../packages/adapters/files/unavailable.ts";
import { sniffMediaType, sha256Hex } from "../../../packages/adapters/files/inspect.ts";
import { LocalHeuristicScanner } from "../../../packages/adapters/files/scanner.ts";
import type { ObjectStore, UploadMetadataStore } from "../../../packages/adapters/files/ports.ts";
import { extractPdfText } from "../../../packages/adapters/extract/pdf-text.ts";
import { parseDocumentText } from "../../../packages/adapters/extract/parse.ts";
import { configuredMailProvider, StubMailProvider, type MailProvider } from "../../../packages/adapters/notify/mail.ts";
import { localControls, localNow, LocalFakeDnsVerifier, configuredDomainVerifier } from "./round4.ts";
import { handleIdentityRoutes, type IdentityWorkerDeps } from "./identity/routes.ts";
import { handleEmailLogin } from "./identity/email-login.ts";
import { handleInviteLogin } from "./identity/invite-login.ts";
import { handleExtendedIdentityRoutes } from "./identity/authorization-hooks.ts";
import { handleBuilderQuickPublish, handleDemoRoleRoutes } from "./demo-role-login.ts";
import { localAccountsEnabled, offlineHttpAllowed } from "./offline-mode.ts";
import { handleLocalAccountRoutes } from "./local-accounts.ts";
import type { D1DatabaseLike } from "@a2aform/contracts";
import { createCasesRouter, type AttachmentIngress, type AuthResolver } from "./cases/router.ts";
import { createCatalogRouter } from "./catalog/index.ts";
import { createDistributionRouter } from "./distribution/index.ts";
import { createStaffRouter } from "./staff/router.ts";
import { ContributionModerationService, TemplateWorkspaceService } from "./staff/workspace-service.ts";
import { localizeCaseCorrectionReason } from "../../../packages/forms/src/correction-reason.ts";
import { MemoryStaffStore } from "./staff/memory-store.ts";
import { ReviewService } from "./staff/review.ts";
import { PublishingService } from "./staff/publishing.ts";
import type { StaffPrincipal, StaffStore, SubmissionFileReader } from "./staff/ports.ts";
import {
  agentCard,
  handleA2A,
  handleFormManifest,
  handleMcp,
  handleResourceDiscovery,
  protectedResourceMetadata,
  type AgentWorkerDeps,
} from "./agents/handlers.ts";
import { InMemoryAgentSimulationService } from "./agents/simulation-service.ts";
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
  SqlOutboxStore,
  dispatchDueOutbox,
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
import { isGenericRuleOp, isSigningEvidenceField, resolveManualReviewFieldKey, type ManualReviewManifest } from "../../../packages/forms/src/runtime.ts";
import { builtinIssueCopy, genericIssueCopy } from "./generic-messages.ts";


/**
 * 代理（MCP / A2A）读取表单时按请求语言返回文字。
 * - 旧版定义把各语言版本放在 locales 中；
 * - 管理后台发布的定义把标题、标签、说明和选项保存为四语对象。
 * 返回去掉 locales 的副本，不修改存储的定义。
 */
export function localizeManifestForLocale(manifest: unknown, locale: string): Record<string, unknown> {
  const raw = (manifest ?? {}) as Record<string, unknown>;
  const localesMap = raw.locales as Record<string, Record<string, unknown>> | undefined;
  const base = localesMap?.[locale] ?? raw;
  const out = structuredClone(base) as Record<string, unknown>;
  delete out.locales;
  const fallback = typeof out.defaultLanguage === "string" ? out.defaultLanguage : "zh-CN";
  const pick = (value: unknown): unknown => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const map = value as Record<string, unknown>;
    const chosen = map[locale] ?? map[fallback] ?? Object.values(map).find((v) => typeof v === "string" && v);
    return typeof chosen === "string" ? chosen : "";
  };
  for (const k of ["title", "recipient", "purpose", "contact", "retention"]) if (k in out) out[k] = pick(out[k]);
  if (Array.isArray(out.fields)) {
    for (const f of out.fields as Record<string, unknown>[]) {
      if (!f || typeof f !== "object") continue;
      for (const k of ["label", "help"]) if (k in f) f[k] = pick(f[k]);
      if (Array.isArray(f.options)) {
        for (const o of f.options as Record<string, unknown>[]) if (o && typeof o === "object" && "label" in o) o.label = pick(o.label);
      }
      // 重复分组（第三段）：子字段的标签、说明和选项标签同样按请求语言返回。
      if (f.type === "group" && Array.isArray(f.fields)) {
        for (const c of f.fields as Record<string, unknown>[]) {
          if (!c || typeof c !== "object") continue;
          for (const k of ["label", "help"]) if (k in c) c[k] = pick(c[k]);
          if (Array.isArray(c.options)) {
            for (const o of c.options as Record<string, unknown>[]) if (o && typeof o === "object" && "label" in o) o.label = pick(o.label);
          }
        }
      }
    }
  }
  return out;
}

type GenericDomainOp = "required" | "format" | "length" | "numericRange" | "pattern" | "compare" | "requiredWhen" | "attachmentMatchesField";
type ManifestRuleLike = {
  op: string;
  keys: string[];
  code: string;
  format?: "email" | "phone" | "idNumber";
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  pattern?: string;
  compare?: "eq" | "neq" | "lt" | "lte" | "gt" | "gte";
  when?: { key: string; equals: string | number | boolean };
};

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
  TOO_FEW_ITEMS: {
    message: "This repeated group has fewer items than required.",
    suggestion: "Add more items to meet the minimum required count.",
  },
  TOO_MANY_ITEMS: {
    message: "This repeated group exceeds the maximum number of items allowed.",
    suggestion: "Remove extra items to stay within the allowed limit.",
  },
  INVALID_DATE: {
    message: "Date must be a valid YYYY-MM-DD calendar date.",
    suggestion: "Enter the date in YYYY-MM-DD format.",
  },
  INVALID_RANGE: {
    message: "End date must be on or after the start date.",
    suggestion: "Check and correct the date range.",
  },
  LEASE_NO_MISMATCH: {
    message: "Document numbers across uploaded materials do not match.",
    suggestion: "Replace the mismatched document so both attachments refer to the same contract.",
  },
  DOCUMENT_MISMATCH: {
    message: "Document numbers across uploaded materials do not match.",
    suggestion: "Replace the mismatched document so both attachments refer to the same contract.",
  },
  SIGNATURES_INCOMPLETE: {
    message: "Signing proof does not show all required parties signed.",
    suggestion: "Upload a proof signed by all parties.",
  },
  EVIDENCE_NOT_ACCEPTED: {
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

const GROUP_ITEM_KEY = /^[a-z][a-zA-Z0-9_]{0,63}\[\d+\](\.[a-z][a-zA-Z0-9_]{0,63})?$/;

function groupItemInvalidValueCopy(language: string | undefined): { message: string; suggestion: string } {
  const copies: Record<string, { message: string; suggestion: string }> = {
    "zh-CN": { message: "这一条中的值无效。", suggestion: "请检查并改正这一条中的内容。" },
    en: { message: "A value in this item is invalid.", suggestion: "Check and correct the values in this item." },
    ja: { message: "この項目の値が無効です。", suggestion: "この項目の内容を確認して修正してください。" },
    es: { message: "Un valor de este elemento no es válido.", suggestion: "Revisa y corrige los valores de este elemento." },
  };
  const l = language === "en" || language === "ja" || language === "es" ? language : "zh-CN";
  return copies[l]!;
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().split(":")[0] ?? "";
  return h === "localhost" || h === "127.0.0.1" || h.endsWith(".localhost");
}

function isLocalDevMode(env: WorkerEnv, url: URL): boolean {
  return env.APP_ENV === "local" && isLoopbackHost(url.hostname);
}

/**
 * Bridges G01's pure TypeScript domain precheck engine (packages/domain)
 * into G03's D1CaseRepository PrecheckEvaluator port.
 */
export function createDomainPrecheckEvaluator(): PrecheckEvaluator {
  return (ctx: PrecheckContext): PrecheckIssue[] => {
    const data: Record<string, string> = {};
    const groupData: Record<string, unknown> = {};
    const groupKeys = new Set(ctx.manifest.fields.filter((f) => f.type === "group").map((f) => f.key));
    for (const [k, v] of Object.entries(ctx.fields)) {
      if (groupKeys.has(k) || Array.isArray(v)) {
        if (v !== undefined) groupData[k] = v;
      } else if (v !== null && v !== undefined && String(v).trim() !== "") {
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
      type: f.type,
      required: f.required,
      webOnly: f.webOnly,
      pasteAllowed: f.pasteAllowed,
      visibleWhen: f.visibleWhen
        ? { key: f.visibleWhen.key, op: "equals", value: String(f.visibleWhen.equals) }
        : undefined,
      options: f.options?.map((o) => o.value),
      ...(f.type === "group"
        ? {
            minItems: f.minItems,
            maxItems: f.maxItems,
            fields: (f.fields ?? []).map((c) => ({
              key: c.key,
              type: c.type,
              required: c.required,
              webOnly: c.webOnly,
              options: c.options?.map((o) => o.value),
            })),
          }
        : {}),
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
      if (isGenericRuleOp(r.op)) {
        const g = r as ManifestRuleLike;
        return [
          {
            op: g.op as GenericDomainOp,
            keys: [...g.keys],
            code: g.code,
            ...(g.format !== undefined ? { format: g.format } : {}),
            ...(g.minLength !== undefined ? { minLength: g.minLength } : {}),
            ...(g.maxLength !== undefined ? { maxLength: g.maxLength } : {}),
            ...(g.min !== undefined ? { min: g.min } : {}),
            ...(g.max !== undefined ? { max: g.max } : {}),
            ...(g.pattern !== undefined ? { pattern: g.pattern } : {}),
            ...(g.compare !== undefined ? { compare: g.compare } : {}),
            ...(g.when !== undefined ? { requiredWhen: { key: g.when.key, equals: g.when.equals } } : {}),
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
      manualReviewFieldKey: resolveManualReviewFieldKey(ctx.manifest as unknown as ManualReviewManifest),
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
      groupData,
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
      const genericCodes = new Set((ctx.manifest.rules ?? []).filter((r) => isGenericRuleOp(r.op)).map((r) => r.code));
      const generic = genericIssueCopy(issue.code, ctx.language, genericCodes);
      if (generic) {
        return { key: issue.key, code: issue.code, severity: issue.severity, message: generic.message, suggestion: generic.suggestion };
      }
      if (issue.code === "LEASE_NO_MISMATCH") {
        const leaseAtt = ctx.attachments.leasePages;
        const proofAtt = ctx.attachments.signedProof;
        const leaseNum =
          typeof (leaseAtt?.extracted as Record<string, unknown> | undefined)?.documentNumber === "string"
            ? String((leaseAtt?.extracted as Record<string, unknown>).documentNumber)
            : typeof ctx.fields.leaseNo === "string"
              ? ctx.fields.leaseNo
              : "";
        const proofNum =
          typeof (proofAtt?.extracted as Record<string, unknown> | undefined)?.documentNumber === "string"
            ? String((proofAtt?.extracted as Record<string, unknown>).documentNumber)
            : "";
        const actual = proofNum || leaseNum;
        const expected = leaseNum || (typeof ctx.fields.leaseNo === "string" ? ctx.fields.leaseNo : "");
        return {
          key: proofAtt ? "signedProof" : issue.key,
          code: issue.code,
          severity: issue.severity,
          message:
            actual && expected
              ? `__LEASE_NO_MISMATCH__:${actual}:${expected}`
              : copy.message,
          suggestion: copy.suggestion,
        };
      }
      const builtin = builtinIssueCopy(issue.code, ctx.language);
      // 重复分组（第三段）：条目内的 INVALID_VALUE 此前固定返回英文；按请求语言返回四语文案。
      const groupItemInvalid =
        issue.code === "INVALID_VALUE" && typeof issue.key === "string" && GROUP_ITEM_KEY.test(issue.key)
          ? groupItemInvalidValueCopy(ctx.language)
          : null;
      return {
        key: issue.key,
        code: issue.code,
        severity: issue.severity,
        message: builtin?.message ?? groupItemInvalid?.message ?? copy.message,
        suggestion: builtin?.suggestion ?? groupItemInvalid?.suggestion ?? copy.suggestion,
      };
    });
  };
}

/**
 * Resolves G03's TenantContext from G02's PrincipalResolver.
 * Never trusts caller-asserted identity headers.
 */
export function createG02AuthResolver(resolver: PrincipalResolver, allowLocalNoOriginCsrf = false): AuthResolver {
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
      } else if (url.pathname.endsWith("/attachments") || url.pathname.includes("/attachments/")) {
        action = "putAttachment";
      } else if (method === "POST" && url.pathname.endsWith("/cases")) {
        action = "createCase";
      } else {
        action = "updateCase";
      }
      try {
        const skipCsrf =
          allowLocalNoOriginCsrf &&
          !request.headers.get("origin") &&
          !request.headers.get("referer");
        const resolved = await resolver.resolvePrincipal(request, action, { skipCsrf });
        if (!resolved.principal) {
          if (action === "getManifest") {
            return {
              tenantId: resolved.tenantId,
              actorId: "anonymous",
              channel: "WEB",
              clientId: "web",
              requestId: resolved.requestId,
              origin: url.origin,
            };
          }
          return null;
        }
        const slugMatch = /^\/api\/v1\/forms\/([a-z0-9][a-z0-9-]{0,79})(?:\/|$)/.exec(url.pathname);
        if (resolved.channel !== "WEB" && slugMatch?.[1]) {
          const boundSlug = resolved.grantFormSlug;
          if (boundSlug && boundSlug !== slugMatch[1]) {
            throw new RepositoryError("FORBIDDEN", 403, "Agent grant is not authorized for this form.");
          }
        }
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
      } catch (err: unknown) {
        if (err && typeof err === "object" && "status" in err && (err as { status: number }).status === 403) {
          const e = err as { code?: string; message?: string };
          throw new RepositoryError(e.code || "FORBIDDEN", 403, e.message || "Forbidden.");
        }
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
 * Wires G07's upload inspection, heuristic scanning, R2 object storage, and deterministic PDF text
 * extraction (no model calls required) into G03's AttachmentIngress port.
 */
/** 读取案件锁定版本的表单定义，供附件提取按定义判断字段角色。 */
async function loadCaseDefinition(db: D1Database | undefined, tenantId: string, caseId: string): Promise<ManualReviewManifest | null> {
  if (!db) return null;
  try {
    const row = await db
      .prepare(
        `SELECT fv.definition_json AS definition_json
         FROM cases c
         JOIN form_versions fv ON fv.tenant_id = c.tenant_id AND fv.form_id = c.form_id AND fv.form_version = c.form_version
         WHERE c.tenant_id = ?1 AND c.case_id = ?2`,
      )
      .bind(tenantId, caseId)
      .first<{ definition_json: string }>();
    return row ? (JSON.parse(row.definition_json) as ManualReviewManifest) : null;
  } catch {
    return null;
  }
}

export function createG07AttachmentIngress(objects: ObjectStore, db?: D1Database): AttachmentIngress {
  const scanner = new LocalHeuristicScanner();
  return {
    storageAvailable: !(objects instanceof UnavailableObjectStore),
    async ingest({ ctx, caseId, fieldKey, file }): Promise<UploadMetadata> {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.byteLength === 0) {
        throw new RepositoryError("FILE_EMPTY", 422, "Uploaded file is empty.", fieldKey);
      }
      if (bytes.byteLength > 10 * 1024 * 1024) {
        throw new RepositoryError("FILE_TOO_LARGE", 413, "Uploaded file exceeds 10 MB limit.", fieldKey);
      }
      const detected = sniffMediaType(bytes);
      const mediaType =
        detected ??
        (file.type === "image/jpeg" || file.type === "image/png" || file.type === "application/pdf"
          ? file.type
          : null);
      if (!mediaType) {
        throw new RepositoryError("UNSUPPORTED_MEDIA_TYPE", 415, "Only PDF, JPEG, and PNG files are accepted.", fieldKey);
      }
      const hash = await sha256Hex(bytes);
      const verdict = await scanner.scan({ bytes, mediaType });
      if (verdict.kind === "INFECTED") {
        throw new RepositoryError("FILE_REJECTED", 422, "File failed security scan.", fieldKey);
      }

      const attachmentId = `att_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
      const safeName = (file.name || "upload.bin").replace(/[^a-zA-Z0-9._-]+/g, "_");
      const objectKey = `tenants/${ctx.tenantId}/cases/${caseId}/${attachmentId}/${safeName}`;

      try {
        await objects.put(objectKey, bytes, { contentType: mediaType, sha256Hex: hash });
      } catch (err) {
        // No durable storage (or storage failure): fail closed before the attachment record is written.
        if (isFileStorageUnavailable(err)) {
          throw new RepositoryError(FILE_STORAGE_UNAVAILABLE, 503, fileStorageMessage("zh-CN"), fieldKey);
        }
        throw new RepositoryError("STORAGE_UNAVAILABLE", 503, "File storage is temporarily unavailable.", fieldKey);
      }

      // Deterministic PDF text-layer extraction (works with models disabled)
      const extracted: Record<string, unknown> = {};
      if (mediaType === "application/pdf") {
        const pdf = await extractPdfText(bytes);
        const text = pdf.text && pdf.text.trim() ? pdf.text : new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        const combined = `${text} ${file.name || ""}`;
        const definition = await loadCaseDefinition(db, ctx.tenantId, caseId);
        const signingField = isSigningEvidenceField(definition, fieldKey);
        const parsed = parseDocumentText(combined, signingField && fieldKey !== "signedProof" ? "signedProof" : fieldKey);
        if (text && text.trim()) extracted.sourceExcerpt = text.trim().slice(0, 300);
        if (parsed.documentNo) {
          extracted.documentNumber = parsed.documentNo;
        } else {
          const m = /\b([A-Z]{2,4}-\d{3,8})\b/.exec(combined);
          if (m?.[1]) extracted.documentNumber = m[1];
        }
        if (parsed.evidenceKind) {
          extracted.evidenceKind = parsed.evidenceKind;
        } else if (signingField) {
          extracted.evidenceKind = /receipt|screenshot|draft|收据|截图/i.test(combined)
            ? "other"
            : /electronic|esign|e-sign|电子签/i.test(combined)
              ? "electronicCompletion"
              : "signedPage";
        }
        if (parsed.allPartiesSigned !== null) {
          extracted.allPartiesSigned = parsed.allPartiesSigned;
        } else if (signingField) {
          extracted.allPartiesSigned = /unclear|illegible|unreadable|blurred|模糊|难以辨认|无法辨认/i.test(combined)
            ? null
            : !/unsigned|single[-_ ]?party|未签|单方/i.test(combined);
        }
      }

      return {
        attachmentId,
        fieldKey,
        objectKey,
        filename: file.name || safeName,
        mediaType,
        sizeBytes: bytes.byteLength,
        state: "READY",
        sha256: hash,
        extracted,
      };
    },
  };
}

/**
 * Wires G05's SubmissionFileReader to D1 uploads + R2 object storage.
 */
export function createR2SubmissionFileReader(db: D1Database, objects: ObjectStore): SubmissionFileReader {
  return {
    async read(tenantId, caseId, _receiptId, key, attachmentId) {
      const row = await db
        .prepare(
          `SELECT object_key, filename, media_type FROM uploads
           WHERE tenant_id = ?1 AND case_id = ?2 AND field_key = ?3 AND attachment_id = ?4 AND state = 'READY'`,
        )
        .bind(tenantId, caseId, key, attachmentId)
        .first<{ object_key: string; filename: string; media_type: string }>();
      if (!row) return null;
      // Throws FileStorageUnavailableError when no durable storage is configured (hosted, no FILES binding).
      const obj = await objects.get(row.object_key);
      if (!obj) return null;
      return {
        bytes: obj.bytes,
        mediaType: row.media_type,
        fileName: row.filename,
      };
    },
  };
}

/**
 * Backs G06's AgentCaseService with G03's D1CaseRepository + G07's R2/PDF ingress.
 */
export function createD1AgentCaseService(repo: D1CaseRepository, objects: ObjectStore, db?: D1Database): AgentCaseService {
  const ingress = createG07AttachmentIngress(objects, db);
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

  const mapRepoErr = (err: unknown, requestId: string, ctxLocale?: string): never => {
    if (err instanceof RepositoryError) {
      const message =
        err.code === FILE_STORAGE_UNAVAILABLE ? fileStorageMessage(ctxLocale, "upload") : err.message;
      throw new AgentError(err.status, err.code, message, requestId, err.key);
    }
    if (err instanceof AgentError) throw err;
    throw new AgentError(500, "INTERNAL_ERROR", "Unexpected repository error.", requestId);
  };

  // A delegated grant is bound to one form (chosen by the applicant on the consent page).
  // REST enforces this in the permission layer; enforce the same boundary for MCP/A2A calls.
  const assertGrantFormSlug = (ctx: AgentPrincipalContext, slug: string | null | undefined): void => {
    if (ctx.channel === "web" || !ctx.grantId) return;
    const allowed = ctx.allowedFormSlugs;
    if (!slug || allowed.includes("*") || allowed.includes(slug)) return;
    throw new AgentError(403, "FORBIDDEN", "Agent grant is not authorized for this form.", ctx.requestId);
  };
  const caseFormSlug = async (ctx: AgentPrincipalContext, caseId: string): Promise<string | null> => {
    if (!db || ctx.channel === "web" || !ctx.grantId) return null;
    const row = await db
      .prepare(
        "SELECT f.slug FROM cases c JOIN forms f ON f.tenant_id = c.tenant_id AND f.form_id = c.form_id WHERE c.tenant_id = ?1 AND c.case_id = ?2",
      )
      .bind(ctx.tenantId, caseId)
      .first<{ slug: string }>();
    return row?.slug ?? null;
  };

  return {
    async getManifest(ctx, slug, locale) {
      assertGrantFormSlug(ctx, slug);
      try {
        const res = await repo.getPublishedFormBySlug(ctx.tenantId, slug);
        if (!res) {
          throw new AgentError(404, "NOT_FOUND", "Form not found.", ctx.requestId);
        }
        const raw = res.manifest as unknown as Record<string, unknown>;
        const isPrivate = raw.visibility === "private" || raw.isPrivate === true;
        if (isPrivate) {
          if (!ctx.principalId) {
            throw new AgentError(401, "UNAUTHENTICATED", "Authentication is required.", ctx.requestId);
          }
          const allowed = Array.isArray(raw.allowedApplicants) ? (raw.allowedApplicants as string[]) : null;
          if (allowed && !allowed.includes(ctx.principalId)) {
            throw new AgentError(403, "FORBIDDEN", "Not authorized for this private form.", ctx.requestId);
          }
        }
        return {
          manifest: localizeManifestForLocale(res.manifest, locale) as unknown as AgentManifest,
          locale,
          isPrivate,
        };
      } catch (err) {
        return mapRepoErr(err, ctx.requestId, ctx.locale);
      }
    },

    async listMyCases(ctx, slug, cursor) {
      assertGrantFormSlug(ctx, slug);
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
        return mapRepoErr(err, ctx.requestId, ctx.locale);
      }
    },

    async getCase(ctx, caseId, locale) {
      assertGrantFormSlug(ctx, await caseFormSlug(ctx, caseId));
      try {
        const c = await repo.getCase(toTenantCtx(ctx), caseId);
        return {
          record: localizeCaseCorrectionReason(c, locale) as unknown as AgentCaseRecord,
          locale,
        };
      } catch (err) {
        return mapRepoErr(err, ctx.requestId, ctx.locale);
      }
    },

    async createCase(ctx, slug, formVersion, idempotencyKey) {
      assertGrantFormSlug(ctx, slug);
      try {
        const c = await repo.createCase(toTenantCtx(ctx), slug, { formVersion }, idempotencyKey);
        return c as unknown as AgentCaseRecord;
      } catch (err) {
        return mapRepoErr(err, ctx.requestId, ctx.locale);
      }
    },

    async patchCase(ctx, caseId, version, fields, idempotencyKey) {
      assertGrantFormSlug(ctx, await caseFormSlug(ctx, caseId));
      try {
        const c = await repo.patchCase(
          toTenantCtx(ctx),
          caseId,
          { version, fields: fields as Record<string, AgentFieldValue> },
          idempotencyKey,
        );
        return c as unknown as AgentCaseRecord;
      } catch (err) {
        return mapRepoErr(err, ctx.requestId, ctx.locale);
      }
    },

    async uploadAttachment(ctx, caseId, version, key, file, idempotencyKey) {
      assertGrantFormSlug(ctx, await caseFormSlug(ctx, caseId));
      try {
        const tenantCtx = toTenantCtx(ctx);
        const copy = new Uint8Array(file.bytes.byteLength);
        copy.set(file.bytes);
        const fileObj = new File([copy.buffer], file.fileName, { type: file.mediaType });
        const upload = await ingress.ingest({ ctx: tenantCtx, caseId, fieldKey: key, file: fileObj });
        if (file.testMetadata) {
          upload.extracted = {
            ...(upload.extracted ?? {}),
            ...(file.testMetadata.documentNumber ? { documentNumber: file.testMetadata.documentNumber } : {}),
            ...(file.testMetadata.evidenceType ? { evidenceKind: file.testMetadata.evidenceType } : {}),
            ...(file.testMetadata.allPartiesSigned !== undefined
              ? { allPartiesSigned: file.testMetadata.allPartiesSigned }
              : {}),
          };
        }
        const c = await repo.putAttachment(tenantCtx, caseId, { version, key, upload }, idempotencyKey);
        return c as unknown as AgentCaseRecord;
      } catch (err) {
        return mapRepoErr(err, ctx.requestId, ctx.locale);
      }
    },

    async precheckCase(ctx, caseId, version, locale, idempotencyKey) {
      assertGrantFormSlug(ctx, await caseFormSlug(ctx, caseId));
      try {
        const p = await repo.precheckCase(toTenantCtx(ctx), caseId, { version, language: locale }, idempotencyKey);
        return {
          precheck: p as unknown as AgentPrecheckResult,
          locale,
        };
      } catch (err) {
        return mapRepoErr(err, ctx.requestId, ctx.locale);
      }
    },

    async requestConfirmation(ctx, caseId, version, precheckId, idempotencyKey) {
      assertGrantFormSlug(ctx, await caseFormSlug(ctx, caseId));
      try {
        const conf = await repo.requestConfirmation(
          toTenantCtx(ctx),
          caseId,
          { version, precheckId },
          idempotencyKey,
        );
        return conf as unknown as AgentConfirmation;
      } catch (err) {
        return mapRepoErr(err, ctx.requestId, ctx.locale);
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
  /** Optional OIDC token verifier override for tests. Defaults to the real remote verifier. */
  oidcVerifier?: OidcTokenVerifier;
}

/**
 * Builds the integrated Cloudflare Worker handler wiring G01, G02, G03, G05, G06, and G07.
 * Uses D1-backed stores whenever env.DB (or d1Override) is bound, and R2ObjectStore whenever env.FILES is bound.
 */
export function createIntegratedWorkerHandler(
  opts: IntegratedWorkerOptions = {},
): ExportedHandler<WorkerEnv> {
  const fallbackIdStore = opts.identityStore ?? new InMemoryIdentityStore();
  const fallbackStaffStore = opts.staffStore ?? new MemoryStaffStore();
  const fallbackObjects = new MemoryObjectStore();
  const unavailableObjects = new UnavailableObjectStore();
  const fallbackOutbox = opts.outboxStore ?? new MemoryOutboxStore();
  const fallbackJournal = opts.deliveryJournal ?? new MemoryJournal();
  const fallbackUploadMeta = new MemoryUploadMetadata();
  const localMailStub = new StubMailProvider();
  localControls.mailStub = localMailStub;
  const mailProviderFor = (env: WorkerEnv): MailProvider =>
    opts.mailProvider ?? (env.APP_ENV === "local" ? localMailStub : configuredMailProvider(env));
  const precheckEvaluator = createDomainPrecheckEvaluator();

  const resolveDb = (env: WorkerEnv): D1Database | null =>
    ((opts.d1Override ?? env.DB) as unknown as D1Database | undefined) ?? null;

  // Hosted deployments without a FILES (R2) binding must not fall back to isolate memory:
  // that memory is lost between requests/isolates, so uploads would report success while the bytes vanish.
  const resolveObjects = (env: WorkerEnv): ObjectStore =>
    env.FILES
      ? new R2ObjectStore(env.FILES as unknown as R2BucketLike)
      : allowsEphemeralFileStorage(env.APP_ENV)
        ? fallbackObjects
        : unavailableObjects;

  // One verifier per handler so the discovery/JWKS cache survives across requests in the same isolate.
  const oidcVerifierCache = new Map<boolean, OidcTokenVerifier>();

  const buildIdentityStack = (env: WorkerEnv, url: URL) => {
    const db = resolveDb(env);
    const store: IdentityStore = opts.identityStore ?? (db ? new D1IdentityStore(db) : fallbackIdStore);
    const allowLocal = isLocalDevMode(env, url);
    const auditLogger = new AuditLogger({ store });
    const domainService = new CustomDomainService({
      store,
      allowInsecureLocalhost: allowLocal,
      // Local dev only: simulated DNS/certificate state (AF-037) and plain-HTTP access to verified custom hosts.
      // (Keyed on APP_ENV only: a request arriving on a custom Host is not a loopback host.)
      ...(env.APP_ENV === "local"
        ? { dnsVerifier: new LocalFakeDnsVerifier(), allowInsecureHttpForVerifiedHosts: true }
        : // AF-053: real DNS-over-HTTPS TXT lookup and certificate readiness when configured; otherwise fail closed.
          configuredDomainVerifier(env)),
      // Offline intranet (APP_ENV=selfhosted + DEPLOYMENT_MODE=offline): plain HTTP on verified hosts,
      // without simulated DNS.
      ...(offlineHttpAllowed(env) ? { allowInsecureHttpForVerifiedHosts: true, allowPlainHttpForActiveHosts: true } : {}),
    });
    // Real OIDC verifier (discovery + JWKS + RS256/ES256 signature check). The mock verifier is test-only
    // and is never wired here. Plain http is accepted only for loopback issuers when APP_ENV=local.
    const oidcVerifier =
      opts.oidcVerifier ??
      oidcVerifierCache.get(env.APP_ENV === "local") ??
      new RemoteOidcTokenVerifier({ allowInsecureLoopback: env.APP_ENV === "local" });
    if (!opts.oidcVerifier) oidcVerifierCache.set(env.APP_ENV === "local", oidcVerifier);
    const oidcService = new OidcAuthService({ store, verifier: oidcVerifier });
    const sessionManager = new SessionManager({ store });
    const oauthEnabled = env.ENABLE_MCP !== "false" || env.ENABLE_A2A !== "false";
    const oauthService = new OAuthGrantService({ store, enabled: oauthEnabled });
    const resolver = new PrincipalResolver({
      store,
      domainService,
      sessionManager,
      oauthService,
      auditLogger,
    });
    const deps: IdentityWorkerDeps = {
      store,
      domainService,
      oidcService,
      sessionManager,
      oauthService,
      resolver,
      auditLogger,
      oauthBrowser: { db: (db as unknown as OAuthBrowserDeps["db"]) ?? null },
    };
    return { store, domainService, sessionManager, oauthService, resolver, deps };
  };

  const identityRoutes: SubRouter = {
    async handle(rc: SubRouterContext): Promise<Response | null> {
      const { pathname } = rc.url;
      const method = rc.request.method.toUpperCase();
      const { store, domainService, sessionManager, deps } = buildIdentityStack(rc.env, rc.url);

      if (rc.env.EMAIL_LOGIN === "true") {
        if (pathname === "/auth/invite") return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
        if (pathname === "/auth/login" || pathname.startsWith("/auth/email/")) {
          const res = await handleEmailLogin(rc.request, rc.env, deps);
          if (res) return res;
        }
      } else if (rc.env.INVITE_LOGIN === "true" && (pathname === "/auth/login" || pathname === "/auth/invite")) {
        const invitation = await handleInviteLogin(rc.request, rc.env, deps);
        if (invitation) return invitation;
      }

      // GET /auth/session — returns current browser session metadata & CSRF token for the SPA
      if (pathname === "/auth/session") {
        if (method !== "GET") {
          return new Response(JSON.stringify({ code: "METHOD_NOT_ALLOWED", message: "Use GET.", requestId: rc.requestId }), {
            status: 405,
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
          });
        }
        // AF-053: the session endpoint must only answer on a verified ACTIVE host of the session's
        // organization. Otherwise an unbound or unverified custom host would reveal the principal and CSRF token.
        const unauthenticated = () =>
          new Response(JSON.stringify({ authenticated: false }), {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
          });
        let hostTenantId: string;
        try {
          const resolvedHost = await domainService.resolveTenantByHost(rc.request.headers.get("host") ?? rc.url.host, rc.url.protocol, rc.requestId);
          hostTenantId = resolvedHost.tenant.tenantId;
        } catch {
          return unauthenticated();
        }
        const sessionId = parseSessionCookie(rc.request.headers.get("cookie"));
        if (!sessionId) {
          return unauthenticated();
        }
        const session = await store.getSession(sessionId);
        if (session && session.tenantId !== hostTenantId) {
          return unauthenticated();
        }
        if (!session || session.revokedAt || session.expiresAt <= Date.now()) {
          return unauthenticated();
        }
        const roles = await store.listPrincipalFormRoles(session.tenantId, session.principalId);
        return new Response(
          JSON.stringify({
            authenticated: true,
            tenantId: session.tenantId,
            principalId: session.principalId,
            kind: session.kind,
            displayName: session.principalId,
            csrfToken: session.csrfToken,
            roles: roles.map((r) => r.role),
          }),
          {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
          },
        );
      }

      // POST /auth/local-login — STRICTLY LOCAL ONLY (APP_ENV=local + loopback host). Never enabled in staging/production.
      if (pathname === "/auth/local-login") {
        if (!isLocalDevMode(rc.env, rc.url)) {
          throw new AppError("NOT_FOUND", "Endpoint not found.");
        }
        if (method !== "POST") {
          return new Response(JSON.stringify({ code: "METHOD_NOT_ALLOWED", message: "Use POST.", requestId: rc.requestId }), {
            status: 405,
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
          });
        }
        const body = (await rc.request.json().catch(() => ({}))) as { principalId?: string; tenantId?: string };
        const principalId = typeof body.principalId === "string" && body.principalId.trim() ? body.principalId.trim() : "u_linxia";
        const hostHeader = rc.request.headers.get("host") ?? rc.url.host;
        const resolvedTenant = await domainService.resolveTenantByHost(hostHeader, rc.url.protocol, rc.requestId);
        const tenantId = body.tenantId ?? resolvedTenant.tenant.tenantId;
        const principal = await store.getPrincipal(tenantId, principalId);
        if (!principal || principal.disabledAt) {
          throw new AppError("NOT_FOUND", `Local test principal "${principalId}" not found in tenant "${tenantId}".`);
        }
        const session = await sessionManager.createUserSession(tenantId, principalId);
        const headers = new Headers({
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        });
        headers.append("set-cookie", formatSetSessionCookie(session.sessionId, 8 * 3600));
        if (rc.url.protocol === "http:") {
          headers.append("set-cookie", `a2aform_local_session=${session.sessionId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800`);
        }
        return new Response(
          JSON.stringify({
            authenticated: true,
            tenantId,
            principalId,
            sessionId: session.sessionId,
            csrfToken: session.csrfToken,
          }),
          { status: 200, headers },
        );
      }

      if (pathname === "/auth/logout" && method === "POST") {
        const sessionId = parseSessionCookie(rc.request.headers.get("cookie"));
        if (sessionId) {
          const existing = await store.getSession(sessionId);
          if (existing) {
            await store.revokeSession(existing.tenantId, existing.sessionId, Date.now());
          }
        }
        const headers = new Headers({
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        });
        headers.append("set-cookie", formatClearSessionCookie());
        headers.append("set-cookie", "a2aform_local_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
        return new Response(JSON.stringify({ authenticated: false }), { status: 200, headers });
      }

      // Local password accounts (AF-032): only when APP_ENV=selfhosted and LOCAL_ACCOUNTS=true.
      if (localAccountsEnabled(rc.env) && (pathname === "/auth/login" || pathname === "/auth/local-account/login")) {
        const localRes = await handleLocalAccountRoutes(rc.request, rc.env, {
          db: (resolveDb(rc.env) as unknown as D1DatabaseLike | null),
          store,
          domainService,
          sessionManager,
        });
        if (localRes) return localRes;
      }

      // Staging / Preview 1-click demo persona login (strictly disabled on APP_ENV=production).
      if (pathname === "/auth/login" || pathname === "/auth/demo-role-login") {
        const demoRes = await handleDemoRoleRoutes(rc.request, rc.env, {
          db: (resolveDb(rc.env) as unknown as D1DatabaseLike | null),
          store,
          domainService,
          sessionManager,
        });
        if (demoRes) return demoRes;
      }

      const extendedIdentityRes = await handleExtendedIdentityRoutes(rc.request, {
        ...deps,
        appEnv: rc.env.APP_ENV,
      });
      if (extendedIdentityRes) return extendedIdentityRes;

      return handleIdentityRoutes(rc.request, deps);
    },
  };

  let staffSeq = 0;
  const sharedStaffClock = { now: () => new Date() };
  const sharedStaffIds = { next: (prefix: string) => `${prefix}_${String(++staffSeq).padStart(4, "0")}` };
  const sharedWorkspace = new TemplateWorkspaceService({ clock: sharedStaffClock, ids: sharedStaffIds });
  const sharedModeration = new ContributionModerationService({
    clock: sharedStaffClock,
    ids: sharedStaffIds,
    workspace: sharedWorkspace,
  });
  const sharedAgentSimulations = new InMemoryAgentSimulationService();

  const staffRoutes: SubRouter = {
    async handle(rc: SubRouterContext): Promise<Response | null> {
      const db = resolveDb(rc.env);
      const objects = resolveObjects(rc.env);
      const { resolver, domainService } = buildIdentityStack(rc.env, rc.url);
      if (rc.url.pathname === "/api/v1/staff/builder/publish") {
        const p = await resolveStaffPrincipal(rc.request, resolver);
        return handleBuilderQuickPublish(rc.request, rc.env, {
          db: (db as unknown as D1DatabaseLike | null),
          domainService,
          principalId: p?.principalId ?? null,
        });
      }
      const staffStore: StaffStore = opts.staffStore ?? (db ? new D1StaffStore(db) : fallbackStaffStore);
      const staffFiles: SubmissionFileReader =
        opts.submissionFiles ?? (db ? createR2SubmissionFileReader(db, objects) : { async read() { return null; } });
      const staffClock = { now: () => new Date() };
      const host = rc.url.host;
      const publishing = new PublishingService({
        store: staffStore,
        clock: staffClock,
        async environment() {
          return {
            hosts: [{ host, verified: true, https: true, tenantMatches: true }],
            canonicalHost: host,
            oauthConfigured: !(rc.env.APP_ENV === "local" && !localControls.agentAuthConfigured),
            channelSelfChecks: { mcp: true, a2a: true },
            activeReviewerIds: ["r_hr1", "r_hr2", "rev_default"],
            activeSpecialistIds: ["sp_hr", "spec_default"],
            loginConfigured: true,
          };
        },
      });
      const review = new ReviewService({
        store: staffStore,
        ...(staffStore instanceof D1StaffStore ? { applicantNames: staffStore } : {}),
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
        requestId: () => rc.requestId,
        workspace: sharedWorkspace,
        moderation: sharedModeration,
      });
      const principal = await resolveStaffPrincipal(rc.request, resolver);
      return staffHandler(rc.request, { principal });
    },
  };

  const seededLocalDbs = new WeakSet<object>();
  const ensureLocalCatalogSeeded = async (
    env: WorkerEnv,
    db: D1Database | null | undefined,
  ): Promise<void> => {
    if (env.APP_ENV !== "local" || !db || seededLocalDbs.has(db as unknown as object)) return;
    try {
      const countRow = await db
        .prepare("SELECT COUNT(*) AS c FROM catalog_resources")
        .first<{ c: number }>();
      seededLocalDbs.add(db as unknown as object);
      if (!countRow || Number(countRow.c) > 0) return;

      const importer = new D1CatalogImporter(db);
      const golden = buildGoldenRawRecords();
      await importer.importJsonl(
        golden.map((r) => JSON.stringify(r)),
        { sourceOrigin: "local_synthetic_seed", sourceRevision: "local-v1" },
      );
      const candidates = await importer.listQuarantinedCandidates({ limit: 50 });
      for (const cand of candidates) {
        if (cand.externalId.includes("unreviewed") || cand.externalId.includes("nocode")) continue;
        const isHist = cand.externalId.includes("2022") || cand.externalId.includes("hist");
        const isRedist = cand.category === "hr" || cand.externalId.includes("onboarding");
        await importer.promoteCandidateToCatalog(cand.candidateId, {
          reviewerId: "local_seed_reviewer",
          reviewStatus: isHist ? "historical" : "verified",
          license: isRedist
            ? {
                spdxId: "Apache-2.0",
                attribution: "A2A Form Local Synthetic Seed",
                reusePolicy: "blank_redistributable",
                indexAllowed: true,
                redistributeOriginalAllowed: true,
                templateReuseAllowed: true,
                derivativeAllowed: true,
                translationAllowed: true,
                officialIntakeAuthorized: false,
              }
            : {
                reusePolicy: cand.kind === "guide" ? "index_only" : "practice_only",
                indexAllowed: true,
                redistributeOriginalAllowed: false,
                templateReuseAllowed: false,
                derivativeAllowed: false,
                translationAllowed: true,
                officialIntakeAuthorized: false,
              },
        });
      }
    } catch {
      // Migration 0007 might not be applied on legacy in-memory test DBs; fail gracefully.
    }
  };

  const innerCatalogRouter = createCatalogRouter({
    async resolveActor(rc, action): Promise<CatalogActor | null> {
      const { store, resolver } = buildIdentityStack(rc.env, rc.url);
      const mappedAction: Action = action === "contribution.read" ? "listMyCases" : "createCase";
      const skipCsrf =
        isLocalDevMode(rc.env, rc.url) &&
        !rc.request.headers.get("origin") &&
        !rc.request.headers.get("referer");
      try {
        const resolved = await resolver.resolvePrincipal(rc.request, mappedAction, { skipCsrf });
        if (!resolved.principal) return null;
        const formRoles = await store.listPrincipalFormRoles(
          resolved.tenantId,
          resolved.principal.principalId,
        );
        const isReviewer =
          formRoles.some((r) => r.role === "REVIEWER" || r.role === "SPECIALIST") ||
          resolved.principal.principalId.startsWith("r_") ||
          resolved.principal.principalId.startsWith("rev_");
        return {
          actorId: resolved.principal.principalId,
          tenantId: resolved.tenantId,
          isReviewer,
        };
      } catch {
        return null;
      }
    },
  });

  const catalogRoutes: SubRouter = {
    async handle(rc: SubRouterContext): Promise<Response | null> {
      await ensureLocalCatalogSeeded(rc.env, resolveDb(rc.env));
      return innerCatalogRouter.handle(rc);
    },
  };

  const distributionRoutes: SubRouter = createDistributionRouter();

  const casesRoutes: SubRouter = {
    async handle(rc: SubRouterContext): Promise<Response | null> {
      const db = resolveDb(rc.env);
      if (!db) {
        throw new AppError("SERVICE_UNAVAILABLE", "D1 database binding (DB) is not configured.");
      }
      const objects = resolveObjects(rc.env);
      const { resolver } = buildIdentityStack(rc.env, rc.url);
      const authResolver = opts.authOverride ?? createG02AuthResolver(resolver, isLocalDevMode(rc.env, rc.url));
      const repo = new D1CaseRepository(db, { precheckEvaluator });
      const attachments = createG07AttachmentIngress(objects, db);
      const handleCases = createCasesRouter({ repo, auth: authResolver, attachments });
      return handleCases(rc.request);
    },
  };

  const buildDomainRegistry = async (env: WorkerEnv, url: URL): Promise<VerifiedDomainRegistry> => {
    if (opts.domainRegistry) return opts.domainRegistry;
    const isLocal = isLocalDevMode(env, url);
    // Hosted deployments resolve the tenant from the verified host table, the same way the
    // identity layer does. Previously every hosted origin was mapped to a fixed "t_default"
    // tenant, so anonymous MCP get_form looked up the form under the wrong tenant and
    // returned NOT_FOUND on deployments whose tenant is not "t_default".
    const hostTenants = new Map<string, string>();
    if (!isLocal) {
      const db = resolveDb(env);
      if (db) {
        try {
          const rows = await db
            .prepare(
              `SELECT h.hostname, h.tenant_id FROM tenant_hosts h
               JOIN tenants t ON t.tenant_id = h.tenant_id AND t.enabled = 1
               WHERE h.state = 'ACTIVE' AND h.verified_at IS NOT NULL AND h.https_enabled = 1`,
            )
            .all<{ hostname: string; tenant_id: string }>();
          for (const r of rows.results ?? []) hostTenants.set(r.hostname.toLowerCase(), r.tenant_id);
        } catch {
          // Leave the map empty: hosted origins then fall back to the placeholder tenant.
        }
      }
    }
    const requestHost = url.hostname.toLowerCase();
    return {
      resolveOrigin(origin: string): VerifiedTenantOrigin | null {
        try {
          const parsed = new URL(origin);
          const isLoopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
          if (parsed.protocol !== "https:" && !(isLocal && isLoopback)) {
            return null;
          }
          let tenantId: string;
          if (isLocal) {
            tenantId = "t_qingyu";
          } else {
            const host = parsed.hostname.toLowerCase();
            const mapped = hostTenants.get(host);
            const requestTenant = hostTenants.get(requestHost);
            if (host === requestHost) {
              // A host that is not a verified ACTIVE domain keeps the previous placeholder tenant;
              // no form is published under it unless the deployment really uses that tenant.
              tenantId = mapped ?? "t_default";
            } else if (mapped && mapped === requestTenant) {
              tenantId = mapped;
            } else if (host !== requestHost && hostTenants.has(requestHost)) {
              // Unknown https origin (e.g. a foreign formUrl): keep it in the request tenant so
              // the formUrl origin check rejects it with FORM_URL_ORIGIN_NOT_ALLOWED.
              tenantId = hostTenants.get(requestHost)!;
            } else {
              tenantId = "t_default";
            }
          }
          return {
            tenantId,
            origin: parsed.origin,
            displayName: isLocal ? "Qingyu Tech (Local)" : "A2A Form",
            authConfigured: true,
            authorizationServer: parsed.origin,
            mcpEnabled: env.ENABLE_MCP !== "false",
            a2aEnabled: env.ENABLE_A2A !== "false",
          };
        } catch {
          return null;
        }
      },
      async isFormOriginBoundToRequestTenant(formOrigin: string, requestOrigin: string): Promise<boolean> {
        const db = resolveDb(env);
        if (!db) return false;
        try {
          const reqHost = new URL(requestOrigin).hostname.toLowerCase();
          const form = new URL(formOrigin);
          const formHost = form.hostname.toLowerCase();
          const lookup = (host: string) =>
            db
              .prepare(
                "SELECT tenant_id FROM tenant_hosts WHERE hostname = ?1 AND state = 'ACTIVE' AND verified_at IS NOT NULL AND https_enabled = 1",
              )
              .bind(host)
              .first<{ tenant_id: string }>();
          const [reqRow, formRow] = await Promise.all([lookup(reqHost), lookup(formHost)]);
          return !!reqRow && !!formRow && reqRow.tenant_id === formRow.tenant_id;
        } catch {
          return false;
        }
      },
    };
  };

  const agentRoutes: SubRouter = {
    async handle(rc: SubRouterContext): Promise<Response | null> {
      const { pathname } = rc.url;
      const { resolver } = buildIdentityStack(rc.env, rc.url);
      const domainRegistry = await buildDomainRegistry(rc.env, rc.url);
      const oauthHook = createG02OAuthDelegationHook(resolver);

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

      const db = resolveDb(rc.env);
      if (!db) {
        throw new AppError("SERVICE_UNAVAILABLE", "D1 database binding (DB) is not configured.");
      }
      const objects = resolveObjects(rc.env);
      await ensureLocalCatalogSeeded(rc.env, db);
      const repo = new D1CaseRepository(db, { precheckEvaluator });
      const catalogRepo = new D1CatalogRepository(db);
      const agentDeps: AgentWorkerDeps = {
        domains: domainRegistry,
        auth: oauthHook,
        cases: createD1AgentCaseService(repo, objects, db),
        catalog: {
          async searchCatalog(query = {}) {
            return catalogRepo.searchCatalog({
              q: query.q,
              country: query.country,
              category: query.category,
              lang: query.lang,
              kind: query.kind,
              year: query.year,
              downloadable: query.downloadable,
              simulatable: query.simulatable,
              cursor: query.cursor,
              limit: query.limit,
            });
          },
          async getCatalogItem(id) {
            try {
              const found = await catalogRepo.getCatalogItem(id);
              return found.item;
            } catch {
              return null;
            }
          },
          async getTemplateDefinition(id) {
            try {
              const found = await catalogRepo.getCatalogItem(id);
              const dl = await catalogRepo.downloadCatalogTemplate(id, found.item.version);
              return dl.definition ?? null;
            } catch {
              return null;
            }
          },
        },
        simulations: sharedAgentSimulations,
        toolProfile: rc.env.MCP_DEFAULT_PROFILE === "extended" ? "extended" : "core-v0.1",
      };

      if (pathname === "/api/v1/agent/discover") {
        return handleResourceDiscovery(rc.request, agentDeps);
      }
      if (pathname === "/mcp" || pathname.startsWith("/mcp/")) {
        const mcpServer = new A2AFormMcpServer(agentDeps);
        return handleMcp(rc.request, { ...agentDeps, mcpServer });
      }
      if (pathname === "/a2a" || pathname.startsWith("/a2a/")) {
        const taskStore = new D1A2ATaskStore(db);
        const a2aServer = new A2AFormProtocolServer({ ...agentDeps, taskStore });
        return handleA2A(rc.request, { ...agentDeps, a2aServer });
      }
      if (pathname.startsWith("/f/")) {
        const slug = decodeURIComponent(pathname.slice(3).split("/")[0] ?? "");
        return handleFormManifest(rc.request, slug, agentDeps);
      }
      return null;
    },
  };

  /**
   * A verified sign-in mailbox takes precedence in email deployments.
   * Other deployments resolve notification recipients from tenant policy
   * (policy_json.notificationEmails[principalId]); in APP_ENV=local only, a fictional
   * <principal>@<tenant>.example.invalid address is used so the stub mail provider can be observed.
   */
  const recipientsFor = (env: WorkerEnv): RecipientDirectory => (localControls.recipients = {

    async resolve(row) {
      const db = resolveDb(env);
      if (!db) return null;
      const c = await db
        .prepare(
          `SELECT c.applicant_id, c.form_id, f.slug, t.display_name, t.policy_json,
                  (SELECT a.reviewer_id FROM case_assignments a WHERE a.tenant_id = c.tenant_id AND a.case_id = c.case_id) AS reviewer_id
             FROM cases c JOIN tenants t ON t.tenant_id = c.tenant_id JOIN forms f ON f.tenant_id = c.tenant_id AND f.form_id = c.form_id
            WHERE c.tenant_id = ?1 AND c.case_id = ?2`,
        )
        .bind(row.tenantId, row.caseId)
        .first<{ applicant_id: string; form_id: string; display_name: string; policy_json: string; reviewer_id: string | null; slug: string }>();
      if (!c) return null;
      const aud = row.audience.toUpperCase();
      let principalId: string | null = c.applicant_id;
      if (aud === "REVIEWER") principalId = c.reviewer_id;
      if (aud === "SPECIALIST") {
        const sp = await db
          .prepare("SELECT default_specialist_id FROM form_routing_policies WHERE tenant_id = ?1 AND form_id = ?2")
          .bind(row.tenantId, c.form_id)
          .first<{ default_specialist_id: string | null }>();
        principalId = sp?.default_specialist_id ?? null;
      }
      if (!principalId) return null;
      let policy: { notificationEmails?: Record<string, string>; defaultLocale?: string; publicOrigin?: string };
      try { policy = JSON.parse(c.policy_json || "{}"); } catch { policy = {}; }
      const mailbox = env.EMAIL_LOGIN === "true" ? await db.prepare(
        `SELECT m.email, m.locale FROM verified_emails m
           JOIN principals p ON p.tenant_id=m.tenant_id AND p.principal_id=m.principal_id
           JOIN tenants t ON t.tenant_id=m.tenant_id
          WHERE m.tenant_id=?1 AND m.principal_id=?2 AND m.verified_at>0
            AND t.enabled=1 AND p.disabled_at IS NULL AND p.kind='USER'`,
      ).bind(row.tenantId, principalId).first<{ email: string; locale: string }>() : null;
      // Never route a public applicant's message to a form-supplied or legacy fallback address.
      const designatedStaff = aud === "REVIEWER" || aud === "SPECIALIST";
      const policyAddress = env.EMAIL_LOGIN !== "true" || designatedStaff ? policy.notificationEmails?.[principalId] : undefined;
      let email = mailbox?.email ?? policyAddress;
      if (!email && env.APP_ENV === "local") email = `${principalId}@${row.tenantId}.example.invalid`.toLowerCase();
      if (!email) return null;
      const origin = (policy.publicOrigin ?? env.APP_ORIGIN ?? "https://localhost").replace(/\/$/, "");
      const path = designatedStaff ? "/staff/inbox" : `/f/${encodeURIComponent(c.slug)}`;
      return { email, recipientId: principalId, locale: mailbox?.locale ?? policy.defaultLocale ?? null, organizationName: c.display_name, entryLink: origin + path };
    },
  }) as RecipientDirectory;
  const defaultValidity: NotificationValidity = {
    async isStillRelevant() {
      return true;
    },
  };

  const jobs: JobsPort = {
    async consume(batch, env, _ctx) {
      const db = resolveDb(env);
      const outboxStore: OutboxStore = opts.outboxStore ?? (db ? new SqlOutboxStore(d1SqlExecutor(db)) : fallbackOutbox);
      const journal: DeliveryJournal = opts.deliveryJournal ?? (db ? new D1DeliveryJournal(db) : fallbackJournal);
      const now = () => (env.APP_ENV === "local" ? localNow() : Math.floor(Date.now() / 1000));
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
            mail: mailProviderFor(env),
            recipients: recipientsFor(env),
            validity: defaultValidity,
            journal,
            now,
          },
          queueBatch,
        );
      }
    },
    async sweep(_controller, env, _ctx) {
      const db = resolveDb(env);
      const outboxStore: OutboxStore = opts.outboxStore ?? (db ? new SqlOutboxStore(d1SqlExecutor(db)) : fallbackOutbox);
      const journal: DeliveryJournal = opts.deliveryJournal ?? (db ? new D1DeliveryJournal(db) : fallbackJournal);
      const metadata: UploadMetadataStore = db ? new D1UploadMetadataStore(db) : fallbackUploadMeta;
      const objects = resolveObjects(env);
      const now = () => (env.APP_ENV === "local" ? localNow() : Math.floor(Date.now() / 1000));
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
        mail: mailProviderFor(env),
        journal,
        objects,
        metadata,
        now,
        // Attachment objects are stored under tenants/<tenant>/...; the default "t/" prefix never matched them.
        objectPrefix: "tenants/",
      });
      // Expire dynamically registered OAuth clients that were never used (or long idle)
      // and stale registration rate-limit counters. Failures (e.g. migration not yet applied)
      // are logged and never block the other scheduled jobs.
      if (db) {
        try {
          const removed = await cleanupRegisteredClients({ db: db as unknown as OAuthBrowserDeps["db"] });
          if (removed.unused || removed.idle) {
            console.log(JSON.stringify({ level: "info", event: "oauth_clients.cleanup", ...removed }));
          }
        } catch {
          console.warn(JSON.stringify({ level: "warn", event: "oauth_clients.cleanup_failed" }));
        }
      }
    },
  };

  const deps: WorkerDeps = {
    identityRoutes,
    casesRoutes,
    catalogRoutes,
    staffRoutes,
    agentRoutes,
    distributionRoutes,
    jobs,
  };

  const worker = createWorkerHandler(deps);
  const serve = worker.fetch!;
  // Dispatch only after a successful human action has committed its outbox rows.
  // Conditional leases serialize this fast path with the scheduled retry sweep.
  return {
    ...worker,
    async fetch(request, env, ctx) {
      const response = await serve(request, env, ctx);
      if (response.ok && request.method === "POST" && env.NOTIFY_QUEUE && env.EMAIL_PROVIDER &&
          /^\/api\/v1\/(confirmations\/[^/]+\/approve|cases\/[^/]+\/(corrections|review|withdraw))$/.test(new URL(request.url).pathname)) {
        const db = resolveDb(env);
        if (db && env.APP_ENV !== "local") {
          const queue = env.NOTIFY_QUEUE;
          const outbox = opts.outboxStore ?? new SqlOutboxStore(d1SqlExecutor(db));
          ctx.waitUntil(dispatchDueOutbox({
            outbox, queue: { send: (body) => queue.send(body) }, now: () => Math.floor(Date.now() / 1000),
          }, { batchLimit: 5, leaseSeconds: 300 }).catch(() => {
            console.warn(JSON.stringify({ event: "notifications.deferred" }));
          }));
        }
      }
      return response;
    },
  };
}
