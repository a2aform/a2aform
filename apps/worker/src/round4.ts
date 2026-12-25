import { offlineHttpAllowed } from "./offline-mode.ts";
// Round 4 additions: AF-036 extraction corrections, AF-037 custom-domain admin routes,
// and local-only test controls used to exercise AF-031/AF-041/AF-046 on the live local worker.
import type { WorkerEnv } from "@a2aform/contracts";
import { D1IdentityStore } from "../../../packages/adapters/d1/src/index.ts";
import {
  AuditLogger,
  CustomDomainService,
  IdentityError,
  OAuthGrantService,
  PrincipalResolver,
  SessionManager,
  type DnsTxtVerifier,
  domainVerificationFromEnv,
  type CloudflareSaasCustomHostnameClient,
} from "../../../packages/adapters/identity/src/index.ts";
import { R2ObjectStore, type R2BucketLike } from "../../../packages/adapters/files/r2.ts";
import { sha256Hex } from "../../../packages/adapters/files/inspect.ts";
import type { StubMailProvider, SendResult, LookupResult } from "../../../packages/adapters/notify/mail.ts";
import {
  SqlOutboxStore,
  handleDeadLetterBatch,
  handleNotifyBatch,
  replayDeadEvent,
  type MessageBatchLike,
  type RecipientDirectory,
} from "./jobs/index.ts";
import { d1SqlExecutor, D1DeliveryJournal } from "../../../packages/adapters/d1/src/index.ts";
import { createDomainPrecheckEvaluator } from "./wiring.ts";
import type { PrecheckContext } from "../../../packages/adapters/d1/src/types.ts";

/** Shared state for local development controls. Never consulted unless APP_ENV=local on loopback. */
export const localControls = {
  mailStub: null as StubMailProvider | null,
  clockOffsetSec: 0,
  dnsTxt: new Map<string, string[]>(),
  httpsReady: new Map<string, boolean>(),
  agentAuthConfigured: true,
  recipients: null as RecipientDirectory | null,
};

export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().split(":")[0] ?? "";
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" || h.endsWith(".localhost");
}

export function isLocalEnv(env: WorkerEnv): boolean {
  return env.APP_ENV === "local";
}

export function localNow(): number {
  return Math.floor(Date.now() / 1000) + localControls.clockOffsetSec;
}

/** AF-053: configured real verifier outside local development, or undefined (fail closed default). */
export function configuredDomainVerifier(env: WorkerEnv): { dnsVerifier?: DnsTxtVerifier } {
  const verifier = domainVerificationFromEnv(env).verifier;
  return verifier ? { dnsVerifier: verifier } : {};
}

/** Fake DNS used only by the local dev worker (AF-037 simulated DNS and certificate state). */
export class LocalFakeDnsVerifier implements DnsTxtVerifier {
  async lookupTxtRecords(recordName: string): Promise<string[]> {
    return localControls.dnsTxt.get(recordName.toLowerCase()) ?? [];
  }
  async checkHttpsReady(hostname: string): Promise<boolean> {
    return localControls.httpsReady.get(hostname.toLowerCase()) ?? true;
  }
}

type D1 = D1Database;

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}

function err(status: number, code: string, message: string, details?: unknown): Response {
  return json({ code, message, ...(details !== undefined ? { details } : {}) }, status);
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function buildResolver(env: WorkerEnv, url: URL) {
  const db = env.DB as unknown as D1;
  const store = new D1IdentityStore(db);
  const local = isLocalEnv(env) || localControls.mailStub !== null && env.APP_ENV === "local";
  const domainService = new CustomDomainService({
    store,
    allowInsecureLocalhost: local,
    ...(env.APP_ENV === "local"
      ? { dnsVerifier: new LocalFakeDnsVerifier(), allowInsecureHttpForVerifiedHosts: true }
      : configuredDomainVerifier(env)),
    // Offline intranet (APP_ENV=selfhosted + DEPLOYMENT_MODE=offline): plain HTTP on verified hosts.
    ...(offlineHttpAllowed(env) ? { allowInsecureHttpForVerifiedHosts: true, allowPlainHttpForActiveHosts: true } : {}),
  });
  const sessionManager = new SessionManager({ store });
  const oauthService = new OAuthGrantService({ store, enabled: env.ENABLE_MCP !== "false" || env.ENABLE_A2A !== "false" });
  const resolver = new PrincipalResolver({ store, domainService, sessionManager, oauthService, auditLogger: new AuditLogger({ store }) });
  void url;
  return { store, domainService, resolver };
}

interface Actor {
  tenantId: string;
  principalId: string;
  channel: string;
  trustedWeb: boolean;
}

async function resolveActor(req: Request, env: WorkerEnv, url: URL, write: boolean): Promise<Actor | Response> {
  const { resolver } = buildResolver(env, url);
  try {
    const resolved = await resolver.resolvePrincipal(req, write ? "updateCase" : "getCase");
    if (!resolved.principal) return err(401, "UNAUTHENTICATED", "Authentication is required.");
    return {
      tenantId: resolved.tenantId,
      principalId: resolved.principal.principalId,
      channel: resolved.channel,
      trustedWeb: resolved.channel === "WEB" && resolved.principal.isTrustedWebSession,
    };
  } catch (e) {
    if (e instanceof IdentityError) return err(e.status, e.code, e.message);
    return err(401, "UNAUTHENTICATED", "Authentication is required.");
  }
}

// ---------------------------------------------------------------------------
// AF-036 extraction review
// ---------------------------------------------------------------------------

interface UploadRow {
  attachment_id: string;
  field_key: string;
  object_key: string;
  filename: string;
  sha256: string | null;
  extracted_json: string;
}

interface CaseRow {
  case_id: string;
  form_id: string;
  form_version: number;
  applicant_id: string;
  version: number;
  status: string;
  fields_json: string;
  manual_review_reason: string | null;
}

interface CorrectionEntry {
  attachmentId: string;
  fieldKey: string;
  key: string;
  extractedValue: unknown;
  previousValue: unknown;
  correctedValue: unknown;
  correctedBy: string;
  correctedByRole: "applicant" | "reviewer";
  correctedAt: number;
  sourceSha256: string | null;
}

async function loadCase(db: D1, tenantId: string, caseId: string): Promise<CaseRow | null> {
  return db
    .prepare(
      "SELECT case_id, form_id, form_version, applicant_id, version, status, fields_json, manual_review_reason FROM cases WHERE tenant_id = ?1 AND case_id = ?2",
    )
    .bind(tenantId, caseId)
    .first<CaseRow>();
}

async function currentUploads(db: D1, tenantId: string, caseId: string): Promise<UploadRow[]> {
  const r = await db
    .prepare(
      "SELECT u.attachment_id, u.field_key, u.object_key, u.filename, u.sha256, u.extracted_json FROM case_files cf JOIN uploads u ON u.tenant_id = cf.tenant_id AND u.attachment_id = cf.attachment_id WHERE cf.tenant_id = ?1 AND cf.case_id = ?2",
    )
    .bind(tenantId, caseId)
    .all<UploadRow>();
  return r.results ?? [];
}

async function isAssignedReviewer(db: D1, tenantId: string, caseId: string, principalId: string, formId: string): Promise<boolean> {
  const a = await db
    .prepare("SELECT reviewer_id FROM case_assignments WHERE tenant_id = ?1 AND case_id = ?2")
    .bind(tenantId, caseId)
    .first<{ reviewer_id: string }>();
  if (!a || a.reviewer_id !== principalId) return false;
  const role = await db
    .prepare("SELECT 1 AS ok FROM form_roles WHERE tenant_id = ?1 AND form_id = ?2 AND principal_id = ?3 AND role = 'REVIEWER'")
    .bind(tenantId, formId, principalId)
    .first<{ ok: number }>();
  return Boolean(role);
}

async function submittedAttachmentIds(db: D1, tenantId: string, caseId: string): Promise<Set<string>> {
  const r = await db
    .prepare("SELECT attachment_id FROM submission_files WHERE tenant_id = ?1 AND case_id = ?2")
    .bind(tenantId, caseId)
    .all<{ attachment_id: string }>();
  return new Set((r.results ?? []).map((x) => x.attachment_id));
}

function extractionView(u: UploadRow) {
  const ext = JSON.parse(u.extracted_json || "{}") as Record<string, unknown>;
  const history = Array.isArray(ext.correctionHistory) ? (ext.correctionHistory as CorrectionEntry[]) : [];
  const extractedDocumentNumber = ext.extractedDocumentNumber ?? ext.documentNumber ?? null;
  return {
    fieldKey: u.field_key,
    attachmentId: u.attachment_id,
    fileName: u.filename,
    sha256: u.sha256,
    // Where in the original the value was read, so a person can locate and compare it.
    source: { page: 1, excerpt: typeof ext.sourceExcerpt === "string" ? ext.sourceExcerpt : null },
    extracted: { documentNumber: extractedDocumentNumber },
    effective: { documentNumber: ext.documentNumber ?? null },
    origin: history.length ? history[history.length - 1]!.correctedByRole === "reviewer" ? "REVIEWER_CORRECTED" : "HUMAN_CORRECTED" : "EXTRACTED",
    correctionHistory: history,
  };
}

async function extractionHistory(db: D1, tenantId: string, caseId: string) {
  const r = await db
    .prepare("SELECT actor_id, occurred_at, detail_json FROM audit_events WHERE tenant_id = ?1 AND case_id = ?2 AND action = 'EXTRACTION_CORRECTED' ORDER BY occurred_at, event_id")
    .bind(tenantId, caseId)
    .all<{ actor_id: string; occurred_at: number; detail_json: string }>();
  return (r.results ?? []).map((x) => ({ actorId: x.actor_id, at: x.occurred_at, ...(JSON.parse(x.detail_json || "{}") as object) }));
}

async function objectSha(env: WorkerEnv, key: string): Promise<string | null> {
  if (!env.FILES) return null;
  const store = new R2ObjectStore(env.FILES as unknown as R2BucketLike);
  const obj = await store.get(key);
  if (!obj) return null;
  return sha256Hex(obj.bytes);
}

async function handleExtractions(
  req: Request,
  env: WorkerEnv,
  url: URL,
  caseId: string,
  mode: "applicant" | "reviewer",
  action: "view" | "correct" | "recheck",
): Promise<Response> {
  const db = env.DB as unknown as D1 | undefined;
  if (!db) return err(503, "SERVICE_UNAVAILABLE", "D1 database binding (DB) is not configured.");
  const write = action !== "view";
  const actor = await resolveActor(req, env, url, write);
  if (actor instanceof Response) return actor;
  if (actor.channel !== "WEB" || !actor.trustedWeb) return err(403, "FORBIDDEN", "Extraction review requires a browser session.");
  const c = await loadCase(db, actor.tenantId, caseId);
  if (!c) return err(404, "NOT_FOUND", "Case not found.");

  let role: "applicant" | "reviewer";
  if (mode === "applicant") {
    if (c.applicant_id !== actor.principalId) return err(404, "NOT_FOUND", "Case not found.");
    role = "applicant";
  } else {
    if (!(await isAssignedReviewer(db, actor.tenantId, caseId, actor.principalId, c.form_id))) return err(404, "NOT_FOUND", "Case not found.");
    const submitted = await submittedAttachmentIds(db, actor.tenantId, caseId);
    if (submitted.size === 0) return err(404, "NOT_FOUND", "Case not found.");
    role = "reviewer";
  }

  let uploads = await currentUploads(db, actor.tenantId, caseId);
  if (role === "reviewer") {
    const submitted = await submittedAttachmentIds(db, actor.tenantId, caseId);
    uploads = uploads.filter((u) => submitted.has(u.attachment_id));
  }

  if (action === "view") {
    return json({
      caseId,
      version: c.version,
      status: c.status,
      fields: JSON.parse(c.fields_json || "{}"),
      extractions: uploads.map(extractionView),
      auditHistory: await extractionHistory(db, actor.tenantId, caseId),
    });
  }

  const body = await readJson(req);

  if (action === "recheck") {
    const result = await recheck(db, actor.tenantId, c, uploads);
    return json({ caseId, version: c.version, ...result });
  }

  // correct
  if (!Number.isInteger(body.version)) return err(400, "INVALID_REQUEST", "version is required.");
  if (body.version !== c.version) return err(409, "VERSION_CONFLICT", "Case version changed.", { currentVersion: c.version });
  const fieldKey = typeof body.fieldKey === "string" ? body.fieldKey : "";
  const key = typeof body.key === "string" ? body.key : "documentNumber";
  if (key !== "documentNumber") return err(422, "FIELD_NOT_ALLOWED", "Only extracted documentNumber can be corrected.");
  const value = typeof body.value === "string" ? body.value.trim() : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(value)) return err(422, "INVALID_VALUE", "Corrected value is invalid.", { key });
  if (role === "applicant" && !["DRAFT", "NEEDS_INFO", "AWAITING_CONFIRMATION"].includes(c.status))
    return err(409, "INVALID_STATE", "Applicant can correct extracted values only before submission.");
  if (role === "reviewer" && c.status !== "SUBMITTED") return err(409, "INVALID_STATE", "Reviewer correction requires a submitted case.");
  const target = uploads.find((u) => u.field_key === fieldKey && (body.attachmentId === undefined || body.attachmentId === u.attachment_id));
  if (!target) return err(404, "NOT_FOUND", "Attachment not found for this field.");

  const shaBefore = await objectSha(env, target.object_key);
  const ext = JSON.parse(target.extracted_json || "{}") as Record<string, unknown>;
  const extractedValue = ext.extractedDocumentNumber ?? ext.documentNumber ?? null;
  const previousValue = ext.documentNumber ?? null;
  const now = Math.floor(Date.now() / 1000);
  const entry: CorrectionEntry = {
    attachmentId: target.attachment_id,
    fieldKey,
    key,
    extractedValue,
    previousValue,
    correctedValue: value,
    correctedBy: actor.principalId,
    correctedByRole: role,
    correctedAt: now,
    sourceSha256: target.sha256,
  };
  const history = Array.isArray(ext.correctionHistory) ? (ext.correctionHistory as CorrectionEntry[]) : [];
  const nextExt = { ...ext, extractedDocumentNumber: extractedValue, documentNumber: value, correctionHistory: [...history, entry] };
  const nextStatus = c.status === "AWAITING_CONFIRMATION" ? "DRAFT" : c.status;

  const results = await db.batch([
    db
      .prepare("UPDATE cases SET version = version + 1, status = ?4, updated_at = ?5 WHERE tenant_id = ?1 AND case_id = ?2 AND version = ?3")
      .bind(actor.tenantId, caseId, c.version, nextStatus, now),
    db
      .prepare("UPDATE uploads SET extracted_json = ?3 WHERE tenant_id = ?1 AND attachment_id = ?2")
      .bind(actor.tenantId, target.attachment_id, JSON.stringify(nextExt)),
    db
      .prepare("UPDATE confirmations SET state = 'INVALIDATED' WHERE tenant_id = ?1 AND case_id = ?2 AND state = 'OPEN'")
      .bind(actor.tenantId, caseId),
    db
      .prepare(
        "INSERT INTO audit_events (tenant_id, event_id, case_id, version, actor_id, channel, action, occurred_at, request_id, detail_json) VALUES (?1, ?2, ?3, ?4, ?5, 'WEB', 'EXTRACTION_CORRECTED', ?6, ?7, ?8)",
      )
      .bind(
        actor.tenantId,
        "aud_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16),
        caseId,
        c.version + 1,
        actor.principalId,
        now,
        req.headers.get("x-request-id") ?? "",
        JSON.stringify({
          attachmentId: target.attachment_id,
          fieldKey,
          key,
          extractedValue,
          previousValue,
          correctedValue: value,
          correctedByRole: role,
          sourceSha256: target.sha256,
        }),
      ),
  ]);
  if (Number(results[0]?.meta?.changes ?? 0) !== 1) return err(409, "VERSION_CONFLICT", "Case version changed.");
  const shaAfter = await objectSha(env, target.object_key);
  const updated = await loadCase(db, actor.tenantId, caseId);
  const fresh = (await currentUploads(db, actor.tenantId, caseId)).find((u) => u.attachment_id === target.attachment_id)!;
  return json({
    caseId,
    version: updated?.version,
    status: updated?.status,
    correction: entry,
    extraction: extractionView(fresh),
    originalFile: { sha256Before: shaBefore, sha256After: shaAfter, unchanged: shaBefore !== null && shaBefore === shaAfter },
  });
}

async function recheck(db: D1, tenantId: string, c: CaseRow, uploads: UploadRow[]) {
  const fv = await db
    .prepare("SELECT definition_json FROM form_versions WHERE tenant_id = ?1 AND form_id = ?2 AND form_version = ?3")
    .bind(tenantId, c.form_id, c.form_version)
    .first<{ definition_json: string }>();
  const manifest = JSON.parse(fv?.definition_json ?? "{}");
  const attachments: Record<string, unknown> = {};
  for (const u of uploads) {
    attachments[u.field_key] = {
      attachmentId: u.attachment_id,
      fieldKey: u.field_key,
      objectKey: u.object_key,
      filename: u.filename,
      state: "READY",
      sha256: u.sha256,
      extracted: JSON.parse(u.extracted_json || "{}"),
    };
  }
  const evaluate = createDomainPrecheckEvaluator();
  const issues = evaluate({
    manifest,
    fields: JSON.parse(c.fields_json || "{}"),
    attachments,
    manualReviewReason: c.manual_review_reason,
    correctionOriginals: null,
  } as unknown as PrecheckContext);
  return {
    passed: issues.every((i) => (i as { severity: string }).severity !== "BLOCKING"),
    issues,
    effectiveValues: uploads.map((u) => {
      const v = extractionView(u);
      return { fieldKey: u.field_key, attachmentId: u.attachment_id, extracted: v.extracted, effective: v.effective, origin: v.origin };
    }),
    fields: JSON.parse(c.fields_json || "{}"),
  };
}

// ---------------------------------------------------------------------------
// AF-037 custom domain admin routes
// ---------------------------------------------------------------------------

async function isTenantAdmin(db: D1, tenantId: string, principalId: string): Promise<boolean> {
  const r = await db
    .prepare("SELECT 1 AS ok FROM tenant_roles WHERE tenant_id = ?1 AND principal_id = ?2 AND role IN ('TENANT_ADMIN','FORM_ADMIN')")
    .bind(tenantId, principalId)
    .first<{ ok: number }>();
  if (r) return true;
  const e = await db
    .prepare("SELECT 1 AS ok FROM form_roles WHERE tenant_id = ?1 AND principal_id = ?2 AND role = 'EDITOR'")
    .bind(tenantId, principalId)
    .first<{ ok: number }>();
  return Boolean(e);
}

function hostView(h: { hostname: string; tenantId: string; state: string; verificationToken?: string | null; verifiedAt?: number | null; httpsEnabled?: boolean }) {
  return {
    hostname: h.hostname,
    tenantId: h.tenantId,
    state: h.state,
    verifiedAt: h.verifiedAt ?? null,
    httpsEnabled: Boolean(h.httpsEnabled),
    verificationRecord: { type: "TXT", name: "_a2aform-verify." + h.hostname, value: h.state === "PENDING" ? h.verificationToken ?? null : null },
  };
}

/** AF-053: optional Cloudflare for SaaS client; never used in local development. */
function saasClient(env: WorkerEnv): CloudflareSaasCustomHostnameClient | undefined {
  if (env.APP_ENV === "local") return undefined;
  return domainVerificationFromEnv(env).saas;
}

async function handleDomains(req: Request, env: WorkerEnv, url: URL, hostname: string | null, action: string | null): Promise<Response> {
  const db = env.DB as unknown as D1 | undefined;
  if (!db) return err(503, "SERVICE_UNAVAILABLE", "D1 database binding (DB) is not configured.");
  const m = req.method.toUpperCase();
  const write = m !== "GET";
  const actor = await resolveActor(req, env, url, write);
  if (actor instanceof Response) return actor;
  if (actor.channel !== "WEB" || !actor.trustedWeb) return err(403, "FORBIDDEN", "Domain administration requires a browser session.");
  if (!(await isTenantAdmin(db, actor.tenantId, actor.principalId))) return err(403, "FORBIDDEN", "Only organization administrators can manage domains.");
  const { store, domainService } = buildResolver(env, url);
  try {
    if (!hostname) {
      if (m === "GET") {
        const rows = await db
          .prepare("SELECT hostname, tenant_id, state, verification_token, verified_at, https_enabled FROM tenant_hosts WHERE tenant_id = ?1 ORDER BY hostname")
          .bind(actor.tenantId)
          .all<{ hostname: string; tenant_id: string; state: string; verification_token: string | null; verified_at: number | null; https_enabled: number }>();
        return json({
          items: (rows.results ?? []).map((r) =>
            hostView({ hostname: r.hostname, tenantId: r.tenant_id, state: r.state, verificationToken: r.verification_token, verifiedAt: r.verified_at, httpsEnabled: r.https_enabled === 1 }),
          ),
        });
      }
      if (m === "POST") {
        const body = await readJson(req);
        if (typeof body.hostname !== "string") return err(400, "INVALID_REQUEST", "hostname is required.");
        const rec = await domainService.requestDomainBinding(actor.tenantId, body.hostname);
        // AF-053: with Cloudflare for SaaS configured, make sure the custom hostname exists so
        // its certificate can be issued. Failure is reported; the PENDING binding stays retryable.
        const saas = saasClient(env);
        if (saas && rec.state !== "DISABLED") {
          try {
            await saas.ensure(rec.hostname);
          } catch {
            return err(503, "SERVICE_UNAVAILABLE", "The custom hostname could not be registered with the hosting provider. Retry later.");
          }
        }
        // AF-053: a same-organization re-request of an ACTIVE binding is idempotent and returns 200.
        return json(hostView(rec), rec.state === "ACTIVE" ? 200 : 201);
      }
      return err(405, "METHOD_NOT_ALLOWED", "Use GET or POST.");
    }
    if (action === "verify" && m === "POST") {
      const saas = saasClient(env);
      if (saas) {
        const rec = await store.getHost(hostname.toLowerCase());
        if (rec && rec.tenantId === actor.tenantId && rec.state === "PENDING") {
          try {
            await saas.ensure(rec.hostname);
          } catch {
            return err(503, "SERVICE_UNAVAILABLE", "The custom hostname could not be checked with the hosting provider. Retry later.");
          }
        }
      }
      const res = await domainService.verifyDomainBinding(actor.tenantId, hostname);
      return json({ verified: res.verified, reason: res.reason ?? null, ...hostView(res.record) }, res.verified ? 200 : 409);
    }
    if (!action && m === "GET") {
      const rec = await store.getHost(hostname.toLowerCase());
      if (!rec || rec.tenantId !== actor.tenantId) return err(404, "NOT_FOUND", "Hostname binding not found.");
      return json(hostView(rec));
    }
    if (!action && m === "DELETE") {
      // AF-053: organization administrator unbinds its own domain. Same RBAC as the other
      // domain routes (browser session + tenant/form admin), recorded in config_audit_events.
      const res = await domainService.unbindDomainBinding(actor.tenantId, hostname);
      if (res.changed) {
        await db
          .prepare(
            "INSERT INTO config_audit_events (tenant_id, event_id, actor_id, resource_kind, resource_id, action, detail_json, request_id, occurred_at) VALUES (?1, ?2, ?3, 'domain', ?4, 'DOMAIN_UNBOUND', ?5, ?6, ?7)",
          )
          .bind(
            actor.tenantId,
            "evt_" + crypto.randomUUID().replaceAll("-", "").slice(0, 16),
            actor.principalId,
            res.record.hostname,
            JSON.stringify({ channel: "WEB", outcome: "ALLOW", previousState: res.previousState, state: res.record.state }),
            req.headers.get("x-request-id"),
            Math.floor(Date.now() / 1000),
          )
          .run();
      }
      const saas = saasClient(env);
      if (saas && res.record.state === "DISABLED") {
        try {
          await saas.remove(res.record.hostname);
        } catch {
          // The binding is already DISABLED and no longer serves; report the cleanup failure so it can be retried.
          return err(503, "SERVICE_UNAVAILABLE", "The domain was unbound, but the hosting provider custom hostname could not be removed. Retry the unbind.");
        }
      }
      return json(hostView(res.record));
    }
    return err(404, "NOT_FOUND", "Unknown domain route.");
  } catch (e) {
    if (e instanceof IdentityError) return err(e.status, e.code, e.message);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Local-only test controls (APP_ENV=local and loopback URL only)
// ---------------------------------------------------------------------------

function localOnly(env: WorkerEnv, url: URL): boolean {
  return env.APP_ENV === "local" && isLoopbackHostname(url.hostname);
}

async function handleLocalTest(req: Request, env: WorkerEnv, url: URL): Promise<Response> {
  if (!localOnly(env, url)) return err(404, "NOT_FOUND", "Resource not found.");
  const db = env.DB as unknown as D1 | undefined;
  const p = url.pathname;
  const m = req.method.toUpperCase();
  const stub = localControls.mailStub;
  if (p === "/local/test/mail" && m === "POST") {
    if (!stub) return err(503, "SERVICE_UNAVAILABLE", "Local mail stub is not active.");
    const body = await readJson(req);
    if (body.reset === true) {
      stub.sent = [];
      stub.attempts = [];
      stub.clearPlan();
    }
    if (Array.isArray(body.plan)) stub.plan(...(body.plan as SendResult[]));
    if (Array.isArray(body.lookupScript)) stub.lookupScript.push(...(body.lookupScript as LookupResult[]));
    return json({ ok: true });
  }
  if (p === "/local/test/mail" && m === "GET") {
    if (!stub) return err(503, "SERVICE_UNAVAILABLE", "Local mail stub is not active.");
    const eventId = url.searchParams.get("eventId");
    const sent = eventId ? stub.sent.filter((s) => s.eventId === eventId) : stub.sent;
    return json({ sent, attempts: eventId ? stub.attempts.filter((a) => a === eventId) : stub.attempts, lookupCalls: stub.lookupCalls });
  }
  if (p === "/local/test/clock" && m === "POST") {
    const body = await readJson(req);
    localControls.clockOffsetSec = typeof body.offsetSec === "number" ? Math.floor(body.offsetSec) : 0;
    return json({ offsetSec: localControls.clockOffsetSec, now: localNow() });
  }
  if (p === "/local/test/agent-auth" && m === "POST") {
    const body = await readJson(req);
    localControls.agentAuthConfigured = body.configured !== false;
    return json({ agentAuthConfigured: localControls.agentAuthConfigured });
  }
  if (p === "/local/test/dns" && m === "POST") {
    const body = await readJson(req);
    if (typeof body.name !== "string") return err(400, "INVALID_REQUEST", "name is required.");
    const name = body.name.toLowerCase();
    if (Array.isArray(body.records)) localControls.dnsTxt.set(name, (body.records as unknown[]).map(String));
    if (typeof body.hostname === "string" && typeof body.httpsReady === "boolean") localControls.httpsReady.set(body.hostname.toLowerCase(), body.httpsReady);
    return json({ name, records: localControls.dnsTxt.get(name) ?? [] });
  }
  if (!db) return err(503, "SERVICE_UNAVAILABLE", "D1 database binding (DB) is not configured.");
  const outbox = new SqlOutboxStore(d1SqlExecutor(db));
  if (p === "/local/test/outbox" && m === "GET") {
    const caseId = url.searchParams.get("caseId");
    const rows = caseId
      ? await db.prepare("SELECT tenant_id, event_id, case_id, version, kind, audience, state, attempt_count, next_attempt_at, lease_until FROM outbox WHERE case_id = ?1 ORDER BY audience").bind(caseId).all()
      : await db.prepare("SELECT state, COUNT(*) AS n FROM outbox GROUP BY state").all();
    const journal = caseId
      ? await db.prepare("SELECT j.* FROM outbox_delivery_journal j JOIN outbox o ON o.tenant_id = j.tenant_id AND o.event_id = j.event_id WHERE o.case_id = ?1 ORDER BY j.rowid").bind(caseId).all().catch(() => ({ results: [] }))
      : { results: [] };
    return json({ items: rows.results ?? [], journal: journal.results ?? [] });
  }
  if (p === "/local/test/outbox-stats" && m === "GET") {
    const now = localNow();
    const rows = await db.prepare("SELECT state, COUNT(*) AS n FROM outbox GROUP BY state").all<{ state: string; n: number }>();
    const byState: Record<string, number> = {};
    for (const r of rows.results ?? []) byState[r.state] = r.n;
    const due = await db
      .prepare("SELECT COUNT(*) AS n FROM outbox WHERE state IN ('PENDING','LEASED','QUEUED') AND next_attempt_at <= ?1")
      .bind(now)
      .first<{ n: number }>();
    const backlog = (byState.PENDING ?? 0) + (byState.LEASED ?? 0) + (byState.QUEUED ?? 0) + (byState.SENDING ?? 0);
    return json({ backlog, due: due?.n ?? 0, byState, now });
  }
  if (p === "/local/test/queue-deliver" && m === "POST") {
    // Simulates Cloudflare Queues delivering (or re-delivering) the same message to the live consumer.
    const body = await readJson(req);
    if (typeof body.tenantId !== "string" || typeof body.eventId !== "string") return err(400, "INVALID_REQUEST", "tenantId and eventId are required.");
    const times = typeof body.times === "number" ? Math.max(1, Math.min(10, body.times)) : 1;
    const results: unknown[] = [];
    for (let i = 0; i < times; i++) {
      let acked = 0;
      let retried = 0;
      const batch: MessageBatchLike = {
        queue: body.dlq === true ? "a2aform-self-notify-dlq" : "a2aform-self-notify",
        messages: [{ body: { tenantId: body.tenantId, eventId: body.eventId }, attempts: i + 1, ack() { acked++; }, retry() { retried++; } }],
      };
      const deps = { outbox, mail: stub!, recipients: localRecipientDirectory(db, env), validity: { async isStillRelevant() { return true; } }, journal: new D1DeliveryJournal(db), now: isLocalEnv(env) ? localNow : () => Math.floor(Date.now() / 1000) };
      const r = body.dlq === true ? await handleDeadLetterBatch(deps, batch) : await handleNotifyBatch(deps, batch);
      results.push({ result: r, acked, retried });
    }
    return json({ results, row: await outbox.get(body.tenantId, body.eventId) });
  }
  if (p === "/local/test/replay" && m === "POST") {
    const body = await readJson(req);
    if (typeof body.tenantId !== "string" || typeof body.eventId !== "string") return err(400, "INVALID_REQUEST", "tenantId and eventId are required.");
    const operatorId = typeof body.operatorId === "string" ? body.operatorId : "";
    const r = await replayDeadEvent({ outbox, mail: stub!, journal: new D1DeliveryJournal(db), now: localNow }, { tenantId: body.tenantId, eventId: body.eventId, operatorId });
    return json({ result: r, row: await outbox.get(body.tenantId, body.eventId) });
  }
  return err(404, "NOT_FOUND", "Resource not found.");
}

/** Same recipient resolution as the scheduled dispatcher (used by local test delivery). */
function localRecipientDirectory(db: D1, env: WorkerEnv): RecipientDirectory {
  return {
    async resolve(row) {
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
      let email = policy.notificationEmails?.[principalId];
      if (!email && env.APP_ENV === "local") email = (principalId + "@" + row.tenantId + ".example.invalid").toLowerCase();
      if (!email) return null;
      const origin = (policy.publicOrigin ?? env.APP_ORIGIN ?? "https://localhost").replace(/\/$/, "");
      return { email, locale: policy.defaultLocale ?? null, organizationName: c.display_name, entryLink: origin + "/f/" + encodeURIComponent(c.slug) };
    },
  };
}

export async function handleRound4Routes(req: Request, env: WorkerEnv): Promise<Response | null> {
  const url = new URL(req.url);
  const path = url.pathname;
  const m = req.method.toUpperCase();
  if (path.startsWith("/local/test/")) return handleLocalTest(req, env, url);

  let mm = /^\/api\/v1\/cases\/([^/]+)\/extractions$/.exec(path);
  if (mm) {
    if (m !== "GET") return err(405, "METHOD_NOT_ALLOWED", "Use GET.");
    return handleExtractions(req, env, url, decodeURIComponent(mm[1]!), "applicant", "view");
  }
  mm = /^\/api\/v1\/cases\/([^/]+)\/extraction-corrections$/.exec(path);
  if (mm) {
    if (m !== "POST") return err(405, "METHOD_NOT_ALLOWED", "Use POST.");
    return handleExtractions(req, env, url, decodeURIComponent(mm[1]!), "applicant", "correct");
  }
  mm = /^\/api\/v1\/staff\/cases\/([^/]+)\/extractions$/.exec(path);
  if (mm) {
    if (m !== "GET") return err(405, "METHOD_NOT_ALLOWED", "Use GET.");
    return handleExtractions(req, env, url, decodeURIComponent(mm[1]!), "reviewer", "view");
  }
  mm = /^\/api\/v1\/staff\/cases\/([^/]+)\/extraction-corrections$/.exec(path);
  if (mm) {
    if (m !== "POST") return err(405, "METHOD_NOT_ALLOWED", "Use POST.");
    return handleExtractions(req, env, url, decodeURIComponent(mm[1]!), "reviewer", "correct");
  }
  mm = /^\/api\/v1\/staff\/cases\/([^/]+)\/extraction-recheck$/.exec(path);
  if (mm) {
    if (m !== "POST") return err(405, "METHOD_NOT_ALLOWED", "Use POST.");
    return handleExtractions(req, env, url, decodeURIComponent(mm[1]!), "reviewer", "recheck");
  }
  if (path === "/api/v1/admin/domains") return handleDomains(req, env, url, null, null);
  mm = /^\/api\/v1\/admin\/domains\/([^/]+)(?:\/(verify))?$/.exec(path);
  if (mm) return handleDomains(req, env, url, decodeURIComponent(mm[1]!), mm[2] ?? null);
  return null;
}
