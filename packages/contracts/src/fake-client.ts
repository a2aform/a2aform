import manifestEn from "../../../fixtures/manifest.en.json" with { type: "json" };
import manifestEs from "../../../fixtures/manifest.es.json" with { type: "json" };
import manifestJa from "../../../fixtures/manifest.ja.json" with { type: "json" };
import manifestZhCn from "../../../fixtures/manifest.zh-CN.json" with { type: "json" };
import { AppError } from "./errors.ts";
import { translate } from "./i18n.ts";
import {
  cryptoIdGenerator,
  systemClock,
  type ApiClient,
  type ClockPort,
  type IdGeneratorPort,
} from "./ports.ts";
import {
  DEFAULT_LOCALE,
  type ApproveConfirmationRequest,
  type Case,
  type Confirmation,
  type CreateCaseRequest,
  type Id,
  type ListCasesResponse,
  type Locale,
  type Manifest,
  type Precheck,
  type PrecheckIssue,
  type RequestConfirmationRequest,
  type RequestCorrectionRequest,
  type UpdateCaseRequest,
  type Version,
  type VersionRequest,
} from "./types.ts";

const FIXTURE_MANIFESTS: Record<Locale, Manifest> = {
  "zh-CN": manifestZhCn as Manifest,
  en: manifestEn as Manifest,
  ja: manifestJa as Manifest,
  es: manifestEs as Manifest,
};

export interface FakeClientOptions {
  clock?: ClockPort;
  idGen?: IdGeneratorPort;
  origin?: string;
}

/**
 * Fixture-based in-memory fake ApiClient for parallel UI/adapter development and unit tests.
 * NOT a production implementation; clearly identified by mode: "fixture-fake".
 */
export function createFixtureFakeClient(
  options: FakeClientOptions = {},
): ApiClient {
  const clock = options.clock ?? systemClock;
  const idGen = options.idGen ?? cryptoIdGenerator;
  const origin = options.origin ?? "https://forms.example.org";

  const cases = new Map<Id, Case>();
  const prechecks = new Map<Id, { caseId: Id; precheck: Precheck }>();
  const confirmations = new Map<
    Id,
    { caseId: Id; confirmation: Confirmation; priorStatus: "DRAFT" | "NEEDS_INFO" }
  >();
  const idempotencyCache = new Map<string, { fingerprint: string; value: unknown }>();

  function runIdempotent<T>(
    key: string,
    fingerprint: string,
    fn: () => T,
  ): T {
    const existing = idempotencyCache.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new AppError(
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key reused with different payload.",
        );
      }
      return structuredClone(existing.value as T);
    }
    const result = fn();
    idempotencyCache.set(key, { fingerprint, value: structuredClone(result) });
    return result;
  }

  function requireCase(caseId: Id): Case {
    const found = cases.get(caseId);
    if (!found) {
      throw new AppError("NOT_FOUND", "Case not found.");
    }
    return found;
  }

  function requireVersion(record: Case, expected: Version): void {
    if (record.version !== expected) {
      throw new AppError("VERSION_CONFLICT", "Case version conflict.");
    }
  }

  return {
    mode: "fixture-fake",

    async getManifest(slug: string, locale: Locale = DEFAULT_LOCALE): Promise<Manifest> {
      const m = FIXTURE_MANIFESTS[locale] ?? FIXTURE_MANIFESTS[DEFAULT_LOCALE];
      if (slug !== m.slug) {
        throw new AppError("NOT_FOUND", "Form not found.");
      }
      return structuredClone(m);
    },

    async listMyCases(slug: string): Promise<ListCasesResponse> {
      if (slug !== FIXTURE_MANIFESTS[DEFAULT_LOCALE].slug) {
        throw new AppError("NOT_FOUND", "Form not found.");
      }
      const items = Array.from(cases.values())
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(({ caseId, formVersion, version, status, updatedAt }) => ({
          caseId,
          formVersion,
          version,
          status,
          updatedAt,
        }));
      return { items };
    },

    async createCase(
      slug: string,
      body: CreateCaseRequest,
      idempotencyKey: string,
    ): Promise<Case> {
      const manifest = FIXTURE_MANIFESTS[DEFAULT_LOCALE];
      if (slug !== manifest.slug) {
        throw new AppError("NOT_FOUND", "Form not found.");
      }
      return runIdempotent(
        `create:${slug}:${idempotencyKey}`,
        JSON.stringify(body),
        () => {
          if (body.formVersion !== manifest.formVersion) {
            throw new AppError(
              "FORM_VERSION_CONFLICT",
              "Form version does not match current published version.",
            );
          }
          const created: Case = {
            caseId: idGen.nextId("c"),
            formVersion: body.formVersion,
            version: 1,
            status: "DRAFT",
            updatedAt: clock.nowIso(),
            fields: {},
            attachments: [],
            receipts: [],
          };
          cases.set(created.caseId, created);
          return structuredClone(created);
        },
      );
    },

    async getCase(caseId: Id): Promise<Case> {
      return structuredClone(requireCase(caseId));
    },

    async updateCase(
      caseId: Id,
      body: UpdateCaseRequest,
      idempotencyKey: string,
    ): Promise<Case> {
      return runIdempotent(
        `patch:${caseId}:${idempotencyKey}`,
        JSON.stringify(body),
        () => {
          const record = requireCase(caseId);
          requireVersion(record, body.version);
          if (
            record.status !== "DRAFT" &&
            record.status !== "NEEDS_INFO" &&
            record.status !== "AWAITING_CONFIRMATION"
          ) {
            throw new AppError("INVALID_STATE", "Case cannot be edited in current state.");
          }
          if (body.fields) {
            if (record.status === "NEEDS_INFO" && record.correction) {
              for (const k of Object.keys(body.fields)) {
                if (!record.correction.keys.includes(k)) {
                  throw new AppError("FIELD_NOT_ALLOWED", "Field not in correction scope.", {
                    key: k,
                  });
                }
              }
            }
            for (const [k, v] of Object.entries(body.fields)) {
              if (v === null) {
                delete record.fields[k];
              } else {
                record.fields[k] = v;
              }
            }
          }
          if (body.manualReviewReason !== undefined) {
            record.manualReviewReason = body.manualReviewReason;
          }
          if (record.status === "AWAITING_CONFIRMATION") {
            record.status = record.correction ? "NEEDS_INFO" : "DRAFT";
            delete record.confirmation;
          }
          record.version += 1;
          record.updatedAt = clock.nowIso();
          return structuredClone(record);
        },
      );
    },

    async putAttachment(
      caseId: Id,
      input: { version: Version; key: string; file: File | Blob; fileName: string },
      idempotencyKey: string,
    ): Promise<Case> {
      return runIdempotent(
        `att:${caseId}:${idempotencyKey}`,
        JSON.stringify({ version: input.version, key: input.key, fileName: input.fileName }),
        () => {
          const record = requireCase(caseId);
          requireVersion(record, input.version);
          if (
            record.status !== "DRAFT" &&
            record.status !== "NEEDS_INFO" &&
            record.status !== "AWAITING_CONFIRMATION"
          ) {
            throw new AppError("INVALID_STATE", "Case cannot accept attachments in current state.");
          }
          if (record.status === "NEEDS_INFO" && record.correction) {
            if (!record.correction.keys.includes(input.key)) {
              throw new AppError("FIELD_NOT_ALLOWED", "Attachment key not in correction scope.", {
                key: input.key,
              });
            }
          }
          record.attachments = record.attachments.filter((a) => a.key !== input.key);
          record.attachments.push({
            key: input.key,
            attachmentId: idGen.nextId("att"),
            fileName: input.fileName,
          });
          if (input.key === "signedProof") {
            record.manualReviewReason = null;
          }
          if (record.status === "AWAITING_CONFIRMATION") {
            record.status = record.correction ? "NEEDS_INFO" : "DRAFT";
            delete record.confirmation;
          }
          record.version += 1;
          record.updatedAt = clock.nowIso();
          return structuredClone(record);
        },
      );
    },

    async precheckCase(
      caseId: Id,
      body: VersionRequest,
      idempotencyKey: string,
      locale: Locale = DEFAULT_LOCALE,
    ): Promise<Precheck> {
      return runIdempotent(
        `precheck:${caseId}:${idempotencyKey}`,
        JSON.stringify(body),
        () => {
          const record = requireCase(caseId);
          requireVersion(record, body.version);
          if (record.status !== "DRAFT" && record.status !== "NEEDS_INFO") {
            throw new AppError("INVALID_STATE", "Precheck only allowed in DRAFT or NEEDS_INFO.");
          }
          const manifest = FIXTURE_MANIFESTS[locale] ?? FIXTURE_MANIFESTS[DEFAULT_LOCALE];
          const issues: PrecheckIssue[] = [];

          for (const field of manifest.fields) {
            if (!field.required) continue;
            if (field.type === "attachment") {
              const hasAtt = record.attachments.some((a) => a.key === field.key);
              if (!hasAtt) {
                if (
                  field.key === "signedProof" &&
                  record.manualReviewReason === "alternativeUnavailable"
                ) {
                  issues.push({
                    key: field.key,
                    code: "MANUAL_REVIEW_REQUESTED",
                    severity: "WARNING",
                    message: translate(locale, "status.SUBMITTED"),
                    suggestion: translate(locale, "action.submit"),
                  });
                } else {
                  issues.push({
                    key: field.key,
                    code: "REQUIRED_ATTACHMENT_MISSING",
                    severity: "BLOCKING",
                    message: `Missing required attachment: ${field.label}`,
                    suggestion: `Upload ${field.label}`,
                  });
                }
              }
            } else {
              const val = record.fields[field.key];
              if (val === undefined || val === null || String(val).trim() === "") {
                issues.push({
                  key: field.key,
                  code: "REQUIRED_FIELD_MISSING",
                  severity: "BLOCKING",
                  message: `Missing required field: ${field.label}`,
                  suggestion: `Provide ${field.label}`,
                });
              }
            }
          }

          const start = record.fields.leaseStart;
          const end = record.fields.leaseEnd;
          if (typeof start === "string" && typeof end === "string" && start >= end) {
            issues.push({
              key: "leaseEnd",
              code: "INVALID_RANGE",
              severity: "BLOCKING",
              message: "Lease end date must be after lease start date.",
              suggestion: "Check leaseStart and leaseEnd.",
            });
          }

          const passed = !issues.some((i) => i.severity === "BLOCKING");
          const precheck: Precheck = {
            precheckId: idGen.nextId("pc"),
            version: record.version,
            passed,
            issues,
          };
          prechecks.set(precheck.precheckId, { caseId, precheck });
          return structuredClone(precheck);
        },
      );
    },

    async requestConfirmation(
      caseId: Id,
      body: RequestConfirmationRequest,
      idempotencyKey: string,
    ): Promise<Confirmation> {
      return runIdempotent(
        `confirm:${caseId}:${idempotencyKey}`,
        JSON.stringify(body),
        () => {
          const record = requireCase(caseId);
          requireVersion(record, body.version);
          if (record.status !== "DRAFT" && record.status !== "NEEDS_INFO") {
            throw new AppError("INVALID_STATE", "Cannot request confirmation in current state.");
          }
          const pc = prechecks.get(body.precheckId);
          if (
            !pc ||
            pc.caseId !== caseId ||
            !pc.precheck.passed ||
            pc.precheck.version !== record.version
          ) {
            throw new AppError("PRECHECK_REQUIRED", "Matching passed precheck is required.");
          }
          const priorStatus = record.status;
          record.version += 1;
          record.status = "AWAITING_CONFIRMATION";
          record.updatedAt = clock.nowIso();

          const confirmationId = idGen.nextId("cf");
          const expiresAt = new Date(clock.now().getTime() + 10 * 60_000).toISOString();
          const confirmation: Confirmation = {
            caseId,
            version: record.version,
            status: "AWAITING_CONFIRMATION",
            confirmationUrl: `${origin}/confirm/${confirmationId}`,
            expiresAt,
          };
          record.confirmation = confirmation;
          confirmations.set(confirmationId, { caseId, confirmation, priorStatus });
          return structuredClone(confirmation);
        },
      );
    },

    async approveAndSubmit(
      confirmationId: Id,
      body: ApproveConfirmationRequest,
      idempotencyKey: string,
    ): Promise<Case> {
      return runIdempotent(
        `approve:${confirmationId}:${idempotencyKey}`,
        JSON.stringify(body),
        () => {
          const entry = confirmations.get(confirmationId);
          if (!entry) {
            throw new AppError("NOT_FOUND", "Confirmation not found.");
          }
          const record = requireCase(entry.caseId);
          if (clock.now().toISOString() > entry.confirmation.expiresAt) {
            throw new AppError("CONFIRMATION_EXPIRED", "Confirmation expired.");
          }
          if (
            record.status !== "AWAITING_CONFIRMATION" ||
            record.version !== entry.confirmation.version
          ) {
            throw new AppError("CONFIRMATION_INVALIDATED", "Confirmation is no longer valid.");
          }
          requireVersion(record, body.version);
          record.version += 1;
          record.status = "SUBMITTED";
          record.updatedAt = clock.nowIso();
          delete record.confirmation;
          delete record.correction;
          record.receipts.push({
            receiptId: idGen.nextId("rcpt"),
            version: record.version,
            submittedAt: record.updatedAt,
          });
          return structuredClone(record);
        },
      );
    },

    async requestCorrection(
      caseId: Id,
      body: RequestCorrectionRequest,
      idempotencyKey: string,
    ): Promise<Case> {
      return runIdempotent(
        `correction:${caseId}:${idempotencyKey}`,
        JSON.stringify(body),
        () => {
          const record = requireCase(caseId);
          requireVersion(record, body.version);
          if (record.status !== "SUBMITTED") {
            throw new AppError("INVALID_STATE", "Correction only allowed on SUBMITTED cases.");
          }
          record.version += 1;
          record.status = "NEEDS_INFO";
          record.updatedAt = clock.nowIso();
          record.correction = {
            correctionId: idGen.nextId("cor"),
            keys: [...body.keys],
            reason: body.reason,
          };
          return structuredClone(record);
        },
      );
    },

    async acceptCase(
      caseId: Id,
      body: VersionRequest,
      idempotencyKey: string,
    ): Promise<Case> {
      return runIdempotent(
        `accept:${caseId}:${idempotencyKey}`,
        JSON.stringify(body),
        () => {
          const record = requireCase(caseId);
          requireVersion(record, body.version);
          if (record.status !== "SUBMITTED") {
            throw new AppError("INVALID_STATE", "Accept only allowed on SUBMITTED cases.");
          }
          record.version += 1;
          record.status = "ACCEPTED";
          record.updatedAt = clock.nowIso();
          return structuredClone(record);
        },
      );
    },

    async withdrawCase(
      caseId: Id,
      body: VersionRequest,
      idempotencyKey: string,
    ): Promise<Case> {
      return runIdempotent(
        `withdraw:${caseId}:${idempotencyKey}`,
        JSON.stringify(body),
        () => {
          const record = requireCase(caseId);
          requireVersion(record, body.version);
          if (record.status === "ACCEPTED" || record.status === "WITHDRAWN") {
            throw new AppError("INVALID_STATE", "Cannot withdraw terminal case.");
          }
          record.version += 1;
          record.status = "WITHDRAWN";
          record.updatedAt = clock.nowIso();
          delete record.confirmation;
          return structuredClone(record);
        },
      );
    },
  };
}
