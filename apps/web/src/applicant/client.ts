import manifestZh from "../../../../fixtures/manifest.zh-CN.json";
import manifestEn from "../../../../fixtures/manifest.en.json";
import manifestJa from "../../../../fixtures/manifest.ja.json";
import manifestEs from "../../../../fixtures/manifest.es.json";
import caseTrace from "../../../../fixtures/case-trace.json";
import { formatMessage, normalizeLocale, type SupportedLocale } from "../i18n";
import { isValidIsoDate } from "./paste";
import {
  ApplicantApiError,
  type AgentGrant,
  type ApplicantClient,
  type ApplicantSession,
  type Attachment,
  type Case,
  type CaseSummary,
  type Confirmation,
  type FieldsMap,
  type Manifest,
  type ManifestResponse,
  type ManualReviewReason,
  type Precheck,
  type PrecheckIssue,
  type UploadFileInput,
} from "./types";

const MANIFESTS_BY_LOCALE: Record<SupportedLocale, Manifest> = {
  "zh-CN": { ...(manifestZh as unknown as Manifest), verifiedDomain: "forms.example.org" },
  en: { ...(manifestEn as unknown as Manifest), verifiedDomain: "forms.example.org" },
  ja: { ...(manifestJa as unknown as Manifest), verifiedDomain: "forms.example.org" },
  es: { ...(manifestEs as unknown as Manifest), verifiedDomain: "forms.example.org" },
};

const CONTRACT_NO_RE = /ZL-\d{3,6}/i;

function detectContractNumber(fileName: string, previewText?: string): string | undefined {
  const fromName = CONTRACT_NO_RE.exec(fileName);
  if (fromName) return fromName[0].toUpperCase();
  if (previewText) {
    const fromText = CONTRACT_NO_RE.exec(previewText);
    if (fromText) return fromText[0].toUpperCase();
  }
  return undefined;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export interface FixtureClientOptions {
  initialSignedIn?: boolean;
  seedTraceDraft?: boolean;
  publishedFormVersion?: number;
  paused?: boolean;
  extraWebOnlyField?: boolean;
}

/**
 * Full offline FixtureApplicantClient backed by fixtures/manifest.*.json & fixtures/case-trace.json.
 * Implements OpenAPI semantics, optimistic concurrency, deterministic precheck, idempotency,
 * correction field locking, and 4-language error localization.
 */
export class FixtureApplicantClient implements ApplicantClient {
  readonly isFixture = true;

  private session: ApplicantSession;
  private cases = new Map<string, Case>();
  private prechecks = new Map<string, Precheck>();
  private confirmations = new Map<string, Confirmation>();
  private grants: AgentGrant[];
  private idempotencyLog = new Map<string, { fingerprint: string; result: unknown }>();
  private seq = 100;
  private publishedFormVersion: number;
  private paused: boolean;
  private extraWebOnlyField: boolean;

  constructor(options: FixtureClientOptions = {}) {
    this.publishedFormVersion = options.publishedFormVersion ?? 3;
    this.paused = options.paused ?? false;
    this.extraWebOnlyField = options.extraWebOnlyField ?? false;

    this.session = options.initialSignedIn
      ? {
          signedIn: true,
          userId: "u_linxia",
          displayName: "林夏",
          organization: "青屿科技",
          email: "linxia@example.org",
        }
      : { signedIn: false };

    const baseManifest = MANIFESTS_BY_LOCALE["zh-CN"];
    const allowedFields = baseManifest.fields
      .filter((f) => f.type !== "attachment" && !f.webOnly)
      .map((f) => f.key);
    const allowedAttachments = baseManifest.fields
      .filter((f) => f.type === "attachment" && !f.webOnly)
      .map((f) => f.key);

    this.grants = [
      {
        grantId: "gr_workbuddy_01",
        agentName: "WorkBuddy Assistant",
        organization: baseManifest.recipient,
        allowedFields,
        allowedAttachments,
        excludedWebOnly: this.extraWebOnlyField ? ["bankAccountWebOnly"] : [],
        expiresAt: "2026-07-05T09:00:00Z",
        revoked: false,
      },
    ];

    if (options.seedTraceDraft !== false) {
      // Seed an interrupted agent draft matching fixtures/case-trace.json (step 5/6 state)
      // so users can test AF-024 (resume interrupted agent draft on web) immediately.
      const step5 = (caseTrace as unknown as { steps: Array<{ response?: { body?: Case } }> }).steps[4];
      const traceCaseId = (caseTrace as unknown as { caseId?: string }).caseId ?? "c_017";
      const seedFields: FieldsMap = step5?.response?.body?.fields
        ? clone(step5.response.body.fields)
        : {
            renterName: "林夏",
            address: "青屿市松月路18号302室",
            leaseStart: "2026-06-01",
            leaseEnd: "2027-05-31",
            leaseNo: "ZL-2846",
          };

      this.cases.set(traceCaseId, {
        caseId: traceCaseId,
        formVersion: 3,
        version: 3,
        status: "DRAFT",
        updatedAt: "2026-06-28T09:02:30Z",
        fields: seedFields,
        attachments: [
          {
            key: "leasePages",
            attachmentId: "att_lease_01",
            fileName: "lease-ZL-2846-pages1-2.pdf",
            mediaType: "application/pdf",
            sizeBytes: 428_512,
            detectedNumber: "ZL-2846",
            previewText: "房屋租赁合同 编号：ZL-2846\n承租人：林夏\n租期：2026-06-01 至 2027-05-31",
          },
        ],
        receipts: [],
        manualReviewReason: null,
      });
    }
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${this.seq}`;
  }

  private buildManifest(locale: string, formVersion?: number): ManifestResponse {
    const contentLanguage = normalizeLocale(locale);
    const base = clone(MANIFESTS_BY_LOCALE[contentLanguage]);
    const effectiveVersion = formVersion ?? this.publishedFormVersion;
    base.formVersion = effectiveVersion;
    base.paused = this.paused;

    // Support AF-033: v4 removes electronicCompletion from allowedEvidence
    if (effectiveVersion >= 4 && base.rules) {
      base.rules = base.rules.map((r) =>
        r.op === "allowedEvidence" ? { ...r, accepts: ["signedPage"] } : r
      );
    }

    // Optional webOnly field for AF-055 verification
    if (this.extraWebOnlyField) {
      base.fields.push({
        key: "bankAccountWebOnly",
        label:
          contentLanguage === "zh-CN"
            ? "本人收款银行账号（仅网页）"
            : contentLanguage === "ja"
              ? "受取口座番号（ウェブ限定）"
              : contentLanguage === "es"
                ? "Cuenta bancaria personal (solo web)"
                : "Personal bank account (web only)",
        type: "text",
        required: false,
        webOnly: true,
        pasteAllowed: false,
        help: formatMessage(contentLanguage, "field.webOnly"),
      });
    }

    return { manifest: base, contentLanguage };
  }

  private requireCase(caseId: string, locale: SupportedLocale): Case {
    const found = this.cases.get(caseId);
    if (!found) {
      throw new ApplicantApiError({
        status: 404,
        code: "CASE_NOT_FOUND",
        message: formatMessage(locale, "error.unknownResult"),
        requestId: this.nextId("req"),
      });
    }
    return found;
  }

  private checkIdempotency<T>(
    idempotencyKey: string,
    fingerprint: string,
    locale: SupportedLocale
  ): T | null {
    const prev = this.idempotencyLog.get(idempotencyKey);
    if (!prev) return null;
    if (prev.fingerprint !== fingerprint) {
      throw new ApplicantApiError({
        status: 409,
        code: "IDEMPOTENCY_CONFLICT",
        message: formatMessage(locale, "error.IDEMPOTENCY_CONFLICT"),
        requestId: this.nextId("req"),
      });
    }
    return clone(prev.result as T);
  }

  private recordIdempotency(idempotencyKey: string, fingerprint: string, result: unknown): void {
    this.idempotencyLog.set(idempotencyKey, { fingerprint, result: clone(result) });
  }

  async getManifest(
    _slug: string,
    locale: string,
    lockedVersion?: number
  ): Promise<ManifestResponse> {
    return this.buildManifest(locale, lockedVersion);
  }

  async getSession(): Promise<ApplicantSession> {
    return clone(this.session);
  }

  async signIn(): Promise<ApplicantSession> {
    this.session = {
      signedIn: true,
      userId: "u_linxia",
      displayName: "林夏",
      organization: "青屿科技",
      email: "linxia@example.org",
    };
    return clone(this.session);
  }

  async signOut(): Promise<ApplicantSession> {
    this.session = { signedIn: false };
    return clone(this.session);
  }

  async listMyCases(_slug: string, _locale: string): Promise<CaseSummary[]> {
    return Array.from(this.cases.values())
      .map((c) => ({
        caseId: c.caseId,
        formVersion: c.formVersion,
        version: c.version,
        status: c.status,
        updatedAt: c.updatedAt,
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getCase(caseId: string, locale: string): Promise<Case> {
    const lang = normalizeLocale(locale);
    const c = clone(this.requireCase(caseId, lang));
    if (c.formVersion !== this.publishedFormVersion) {
      c.manifest = this.buildManifest(lang, c.formVersion).manifest;
    }
    return c;
  }

  async createCase(
    slug: string,
    formVersion: number,
    idempotencyKey: string,
    locale: string
  ): Promise<Case> {
    const lang = normalizeLocale(locale);
    const fp = JSON.stringify({ op: "create", slug, formVersion });
    const cached = this.checkIdempotency<Case>(idempotencyKey, fp, lang);
    if (cached) return cached;

    if (formVersion !== this.publishedFormVersion) {
      throw new ApplicantApiError({
        status: 409,
        code: "FORM_VERSION_CONFLICT",
        message: formatMessage(lang, "error.FORM_VERSION_CONFLICT"),
        requestId: this.nextId("req"),
      });
    }

    const now = new Date().toISOString();
    const created: Case = {
      caseId: this.nextId("c"),
      formVersion,
      version: 1,
      status: "DRAFT",
      updatedAt: now,
      fields: {},
      attachments: [],
      receipts: [],
      manualReviewReason: null,
    };
    this.cases.set(created.caseId, created);
    this.recordIdempotency(idempotencyKey, fp, created);
    return clone(created);
  }

  async patchCase(
    caseId: string,
    version: number,
    patch: { fields?: FieldsMap; manualReviewReason?: ManualReviewReason },
    locale: string
  ): Promise<Case> {
    const lang = normalizeLocale(locale);
    const c = this.requireCase(caseId, lang);

    if (c.version !== version) {
      throw new ApplicantApiError({
        status: 409,
        code: "VERSION_CONFLICT",
        message: formatMessage(lang, "error.VERSION_CONFLICT"),
        requestId: this.nextId("req"),
        serverCase: clone(c),
      });
    }

    const { manifest } = this.buildManifest(lang, c.formVersion);
    const fieldMap = new Map(manifest.fields.map((f) => [f.key, f]));

    if (patch.fields) {
      for (const [key, val] of Object.entries(patch.fields)) {
        const def = fieldMap.get(key);
        if (!def || def.type === "attachment") {
          throw new ApplicantApiError({
            status: 400,
            code: "FIELD_NOT_ALLOWED",
            key,
            message: formatMessage(lang, "error.FIELD_NOT_ALLOWED"),
            requestId: this.nextId("req"),
          });
        }
        if (c.status === "NEEDS_INFO" && c.correction && !c.correction.keys.includes(key)) {
          throw new ApplicantApiError({
            status: 403,
            code: "FIELD_NOT_ALLOWED",
            key,
            message: formatMessage(lang, "error.FIELD_NOT_ALLOWED"),
            requestId: this.nextId("req"),
          });
        }
        if (val === null) {
          delete c.fields[key];
        } else {
          c.fields[key] = val;
        }
      }
    }

    if (patch.manualReviewReason !== undefined) {
      if (patch.manualReviewReason !== null && !manifest.allowManualReview) {
        throw new ApplicantApiError({
          status: 400,
          code: "EXCEPTION_NOT_ALLOWED",
          message: formatMessage(lang, "error.EXCEPTION_NOT_ALLOWED"),
          requestId: this.nextId("req"),
        });
      }
      c.manualReviewReason = patch.manualReviewReason;
    }

    // Editing invalidates any pending confirmation
    if (c.status === "AWAITING_CONFIRMATION") {
      c.status = c.correction ? "NEEDS_INFO" : "DRAFT";
      c.confirmation = undefined;
    }

    c.version += 1;
    c.updatedAt = new Date().toISOString();
    return clone(c);
  }

  async uploadAttachment(
    caseId: string,
    version: number,
    key: string,
    file: UploadFileInput,
    idempotencyKey: string,
    locale: string
  ): Promise<Case> {
    const lang = normalizeLocale(locale);
    const fp = JSON.stringify({ op: "upload", caseId, version, key, name: file.name, size: file.size });
    const cached = this.checkIdempotency<Case>(idempotencyKey, fp, lang);
    if (cached) return cached;

    const c = this.requireCase(caseId, lang);

    if (c.version !== version) {
      throw new ApplicantApiError({
        status: 409,
        code: "VERSION_CONFLICT",
        message: formatMessage(lang, "error.VERSION_CONFLICT"),
        requestId: this.nextId("req"),
        serverCase: clone(c),
      });
    }

    const { manifest } = this.buildManifest(lang, c.formVersion);
    const def = manifest.fields.find((f) => f.key === key && f.type === "attachment");
    if (!def) {
      throw new ApplicantApiError({
        status: 400,
        code: "FIELD_NOT_ALLOWED",
        key,
        message: formatMessage(lang, "error.FIELD_NOT_ALLOWED"),
        requestId: this.nextId("req"),
      });
    }

    if (c.status === "NEEDS_INFO" && c.correction && !c.correction.keys.includes(key)) {
      throw new ApplicantApiError({
        status: 403,
        code: "FIELD_NOT_ALLOWED",
        key,
        message: formatMessage(lang, "error.FIELD_NOT_ALLOWED"),
        requestId: this.nextId("req"),
      });
    }

    // AF-016: enforce maxBytes -> 413, preserving existing attachments!
    if (def.maxBytes && file.size > def.maxBytes) {
      const limitMb = `${Math.round(def.maxBytes / (1024 * 1024))} MB`;
      throw new ApplicantApiError({
        status: 413,
        code: "FILE_TOO_LARGE",
        key,
        message: formatMessage(lang, "file.tooLarge", { limit: limitMb }),
        requestId: this.nextId("req"),
      });
    }

    // Enforce accepted media types -> 415, preserving existing attachments!
    if (
      def.acceptedMediaTypes &&
      file.type &&
      !def.acceptedMediaTypes.includes(file.type as "application/pdf" | "image/jpeg" | "image/png")
    ) {
      throw new ApplicantApiError({
        status: 415,
        code: "UNSUPPORTED_MEDIA_TYPE",
        key,
        message: formatMessage(lang, "file.unsupported"),
        requestId: this.nextId("req"),
      });
    }

    const detectedNumber =
      file.detectedNumber ?? detectContractNumber(file.name, file.previewText);

    const newAtt: Attachment = {
      key,
      attachmentId: this.nextId("att"),
      fileName: file.name,
      mediaType: file.type || "application/pdf",
      sizeBytes: file.size,
      detectedNumber,
      evidenceKind: file.evidenceKind ?? "signedPage",
      allPartiesSigned: file.allPartiesSigned ?? !file.name.toLowerCase().includes("unsigned"),
      previewText:
        file.previewText ??
        `${file.name}${detectedNumber ? `\nContract No: ${detectedNumber}` : ""}`,
    };

    const existingIdx = c.attachments.findIndex((a) => a.key === key);
    if (existingIdx >= 0) {
      c.attachments[existingIdx] = newAtt;
    } else {
      c.attachments.push(newAtt);
    }

    if (c.status === "AWAITING_CONFIRMATION") {
      c.status = c.correction ? "NEEDS_INFO" : "DRAFT";
      c.confirmation = undefined;
    }

    c.version += 1;
    c.updatedAt = new Date().toISOString();
    this.recordIdempotency(idempotencyKey, fp, c);
    return clone(c);
  }

  async deleteAttachment(
    caseId: string,
    version: number,
    key: string,
    _idempotencyKey: string,
    locale: string,
  ): Promise<Case> {
    const loc = normalizeLocale(locale);
    const c = this.cases.get(caseId);
    if (!c) {
      throw new ApplicantApiError({
        status: 404,
        code: "NOT_FOUND",
        message: formatMessage(loc, "error.notFound"),
        requestId: "req_fixture",
      });
    }
    if (c.version !== version) {
      throw new ApplicantApiError({
        status: 409,
        code: "VERSION_CONFLICT",
        message: formatMessage(loc, "conflict.body"),
        requestId: "req_fixture",
        serverCase: clone(c),
      });
    }
    c.attachments = c.attachments.filter((a) => a.key !== key);
    c.version += 1;
    c.updatedAt = new Date().toISOString();
    return clone(c);
  }

  async precheckCase(caseId: string, locale: string): Promise<Precheck> {
    const lang = normalizeLocale(locale);
    const c = this.requireCase(caseId, lang);
    const { manifest } = this.buildManifest(lang, c.formVersion);
    const issues: PrecheckIssue[] = [];

    const attByKey = new Map(c.attachments.map((a) => [a.key, a]));

    // 1. Required fields & attachments
    for (const field of manifest.fields) {
      if (!field.required) continue;
      if (field.type === "attachment") {
        const att = attByKey.get(field.key);
        if (!att) {
          if (field.key === "signedProof" && c.manualReviewReason === "alternativeUnavailable" && manifest.allowManualReview) {
            issues.push({
              key: field.key,
              code: "MANUAL_REVIEW_REQUESTED",
              severity: "WARNING",
              message: formatMessage(lang, "issue.MANUAL_REVIEW_REQUESTED"),
              suggestion: formatMessage(lang, "issue.MANUAL_REVIEW_REQUESTED"),
            });
          } else {
            const code = field.key === "signedProof" ? "MISSING_PROOF" : "MISSING";
            issues.push({
              key: field.key,
              code,
              severity: "BLOCKING",
              message: formatMessage(lang, `issue.${code}`),
              suggestion: field.help ?? formatMessage(lang, `issue.${code}`),
            });
          }
        }
      } else {
        const val = c.fields[field.key];
        if (val === undefined || val === null || String(val).trim() === "") {
          issues.push({
            key: field.key,
            code: "MISSING",
            severity: "BLOCKING",
            message: formatMessage(lang, "issue.MISSING"),
            suggestion: field.help ?? formatMessage(lang, "issue.MISSING"),
          });
        }
      }
    }

    // 2. Manifest rules
    for (const rule of manifest.rules ?? []) {
      if (rule.op === "dateOrder" && rule.keys.length === 2) {
        const [startKey, endKey] = rule.keys;
        if (!startKey || !endKey) continue;
        const start = c.fields[startKey];
        const end = c.fields[endKey];
        if (isValidIsoDate(start) && isValidIsoDate(end) && start > end) {
          issues.push({
            key: endKey,
            code: rule.code,
            severity: "BLOCKING",
            message: formatMessage(lang, "issue.INVALID_RANGE"),
            suggestion: formatMessage(lang, "issue.INVALID_RANGE"),
          });
        }
      } else if (rule.op === "allowedEvidence") {
        const proof = attByKey.get("signedProof");
        if (proof && rule.accepts && proof.evidenceKind && !rule.accepts.includes(proof.evidenceKind as "signedPage" | "electronicCompletion")) {
          issues.push({
            key: "signedProof",
            code: rule.code,
            severity: "BLOCKING",
            message: formatMessage(lang, "issue.EVIDENCE_NOT_ACCEPTED"),
            suggestion: formatMessage(lang, "issue.EVIDENCE_NOT_ACCEPTED"),
          });
        }
      } else if (rule.op === "matchingDocumentNumber") {
        const leaseNo = typeof c.fields.leaseNo === "string" ? c.fields.leaseNo.trim().toUpperCase() : "";
        const leaseAtt = attByKey.get("leasePages");
        const proofAtt = attByKey.get("signedProof");
        const expected = leaseNo || leaseAtt?.detectedNumber || "";
        const actual = proofAtt?.detectedNumber || "";
        if (proofAtt && expected && actual && expected !== actual) {
          issues.push({
            key: "signedProof",
            code: rule.code,
            severity: "BLOCKING",
            message: formatMessage(lang, "issue.LEASE_NO_MISMATCH", { actual, expected }),
            suggestion: formatMessage(lang, "action.replaceProof"),
          });
        }
      } else if (rule.op === "allPartiesSigned") {
        const proofAtt = attByKey.get("signedProof");
        if (proofAtt && proofAtt.allPartiesSigned === false) {
          issues.push({
            key: "signedProof",
            code: rule.code,
            severity: "BLOCKING",
            message: formatMessage(lang, "issue.SIGNATURES_INCOMPLETE"),
            suggestion: formatMessage(lang, "issue.SIGNATURES_INCOMPLETE"),
          });
        }
      }
    }

    const passed = issues.every((i) => i.severity !== "BLOCKING");
    const precheck: Precheck = {
      precheckId: this.nextId("pc"),
      version: c.version,
      passed,
      issues,
    };
    this.prechecks.set(precheck.precheckId, precheck);
    // Notice: precheck NEVER mutates c.version or c.status (AF-017)!
    return clone(precheck);
  }

  async requestConfirmation(
    caseId: string,
    version: number,
    precheckId: string,
    idempotencyKey: string,
    locale: string
  ): Promise<Confirmation> {
    const lang = normalizeLocale(locale);
    const fp = JSON.stringify({ op: "confirm_req", caseId, version, precheckId });
    const cached = this.checkIdempotency<Confirmation>(idempotencyKey, fp, lang);
    if (cached) return cached;

    const c = this.requireCase(caseId, lang);
    if (c.version !== version) {
      throw new ApplicantApiError({
        status: 409,
        code: "VERSION_CONFLICT",
        message: formatMessage(lang, "error.VERSION_CONFLICT"),
        requestId: this.nextId("req"),
        serverCase: clone(c),
      });
    }

    const pc = this.prechecks.get(precheckId);
    if (!pc || pc.version !== c.version || !pc.passed) {
      throw new ApplicantApiError({
        status: 409,
        code: "PRECHECK_REQUIRED",
        message: formatMessage(lang, "error.PRECHECK_REQUIRED"),
        requestId: this.nextId("req"),
      });
    }

    const confirmationId = this.nextId("cf");
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    c.version += 1;
    c.status = "AWAITING_CONFIRMATION";
    c.updatedAt = new Date().toISOString();

    const changedAttachments = c.correction
      ? c.correction.keys
          .map((k) => {
            const att = c.attachments.find((a) => a.key === k);
            return att ? { key: k, newFileName: att.fileName } : null;
          })
          .filter((x): x is { key: string; newFileName: string } => Boolean(x))
      : undefined;

    const conf: Confirmation = {
      confirmationId,
      caseId: c.caseId,
      version: c.version,
      status: "AWAITING_CONFIRMATION",
      confirmationUrl: `https://forms.example.org/confirm/${confirmationId}`,
      expiresAt,
      isCorrection: c.receipts.length > 0,
      state: "OPEN",
      round: c.receipts.length + 1,
      changedAttachments,
    };

    c.confirmation = conf;
    this.confirmations.set(confirmationId, conf);
    this.recordIdempotency(idempotencyKey, fp, conf);
    return clone(conf);
  }

  /**
   * Strictly read-only per AF-021: opening or refreshing NEVER submits or changes state.
   */
  async getConfirmation(
    confirmationId: string,
    locale: string
  ): Promise<{ confirmation: Confirmation; caseData: Case; manifest: Manifest }> {
    const lang = normalizeLocale(locale);
    const conf = this.confirmations.get(confirmationId);
    if (!conf) {
      throw new ApplicantApiError({
        status: 404,
        code: "CONFIRMATION_EXPIRED",
        message: formatMessage(lang, "error.CONFIRMATION_EXPIRED"),
        requestId: this.nextId("req"),
      });
    }
    const c = this.requireCase(conf.caseId, lang);
    const { manifest } = this.buildManifest(lang, c.formVersion);
    return {
      confirmation: clone(conf),
      caseData: clone(c),
      manifest,
    };
  }

  async approveConfirmation(
    confirmationId: string,
    version: number,
    idempotencyKey: string,
    locale: string
  ): Promise<Case> {
    const lang = normalizeLocale(locale);
    const fp = JSON.stringify({ op: "approve", confirmationId, version });
    const cached = this.checkIdempotency<Case>(idempotencyKey, fp, lang);
    if (cached) return cached;

    const conf = this.confirmations.get(confirmationId);
    if (!conf) {
      throw new ApplicantApiError({
        status: 404,
        code: "CONFIRMATION_EXPIRED",
        message: formatMessage(lang, "error.CONFIRMATION_EXPIRED"),
        requestId: this.nextId("req"),
      });
    }
    if (new Date(conf.expiresAt).getTime() < Date.now()) {
      throw new ApplicantApiError({
        status: 410,
        code: "CONFIRMATION_EXPIRED",
        message: formatMessage(lang, "error.CONFIRMATION_EXPIRED"),
        requestId: this.nextId("req"),
      });
    }

    const c = this.requireCase(conf.caseId, lang);
    if (c.status !== "AWAITING_CONFIRMATION" || c.version !== version || c.confirmation?.confirmationId !== confirmationId) {
      throw new ApplicantApiError({
        status: 409,
        code: "CONFIRMATION_INVALIDATED",
        message: formatMessage(lang, "error.CONFIRMATION_INVALIDATED"),
        requestId: this.nextId("req"),
      });
    }

    c.version += 1;
    c.status = "SUBMITTED";
    c.confirmation = undefined;
    c.correction = undefined;
    const now = new Date().toISOString();
    c.updatedAt = now;
    c.receipts.push({
      receiptId: this.nextId("rc"),
      version: c.version,
      submittedAt: now,
    });

    this.recordIdempotency(idempotencyKey, fp, c);
    return clone(c);
  }

  async withdrawCase(
    caseId: string,
    version: number,
    idempotencyKey: string,
    locale: string
  ): Promise<Case> {
    const lang = normalizeLocale(locale);
    const fp = JSON.stringify({ op: "withdraw", caseId, version });
    const cached = this.checkIdempotency<Case>(idempotencyKey, fp, lang);
    if (cached) return cached;

    const c = this.requireCase(caseId, lang);
    if (c.version !== version) {
      throw new ApplicantApiError({
        status: 409,
        code: "VERSION_CONFLICT",
        message: formatMessage(lang, "error.VERSION_CONFLICT"),
        requestId: this.nextId("req"),
        serverCase: clone(c),
      });
    }

    c.version += 1;
    c.status = "WITHDRAWN";
    c.confirmation = undefined;
    c.updatedAt = new Date().toISOString();
    this.recordIdempotency(idempotencyKey, fp, c);
    return clone(c);
  }

  async listGrants(): Promise<AgentGrant[]> {
    return clone(this.grants);
  }

  async revokeGrant(grantId: string): Promise<AgentGrant[]> {
    this.grants = this.grants.map((g) =>
      g.grantId === grantId ? { ...g, revoked: true } : g
    );
    return clone(this.grants);
  }

  async simulateRequestCorrection(
    caseId: string,
    keys: string[],
    reason: string,
    locale: string
  ): Promise<Case> {
    const lang = normalizeLocale(locale);
    const c = this.requireCase(caseId, lang);
    c.version += 1;
    c.status = "NEEDS_INFO";
    c.correction = {
      correctionId: this.nextId("cor"),
      keys,
      reason,
    };
    c.updatedAt = new Date().toISOString();
    return clone(c);
  }

  async simulateAccept(caseId: string, locale: string): Promise<Case> {
    const lang = normalizeLocale(locale);
    const c = this.requireCase(caseId, lang);
    c.version += 1;
    c.status = "ACCEPTED";
    c.correction = undefined;
    c.updatedAt = new Date().toISOString();
    return clone(c);
  }
}
