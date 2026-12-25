import type { SupportedLocale } from "../i18n";
import {
  ApplicantApiError,
  type AgentGrant,
  type ApplicantClient,
  type ApplicantSession,
  type Case,
  type CaseSummary,
  type Confirmation,
  type FieldsMap,
  type Manifest,
  type ManifestResponse,
  type ManualReviewReason,
  type Precheck,
  type UploadFileInput,
} from "../applicant/types";


/**
 * 通过管理后台发布的表单版本以四语对象保存标题、标签、说明和选项。
 * 申请人页面需要当前语言的字符串，这里按请求语言（缺失时回退默认语言）取出文字。
 */
function localizedString(value: unknown, locale: string, fallback: string): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const map = value as Record<string, unknown>;
  const pick = map[locale] ?? map[fallback] ?? Object.values(map).find((v) => typeof v === "string" && v);
  return typeof pick === "string" ? pick : "";
}

function documentLanguage(): string {
  return typeof document !== "undefined" && document.documentElement.lang ? document.documentElement.lang : "zh-CN";
}

/** Pass the active UI language to /auth/login so the sign-in page can use it. */
function loginLangParam(): string {
  try {
    const l = document.documentElement.lang;
    return ["zh-CN", "en", "ja", "es"].includes(l) ? `&lang=${encodeURIComponent(l)}` : "";
  } catch {
    return "";
  }
}

export function localizeManifest(manifest: Manifest, locale: string): Manifest {
  if (!manifest || typeof manifest !== "object") return manifest;
  const m = structuredClone(manifest) as unknown as Record<string, unknown>;
  const fallback = typeof m.defaultLanguage === "string" ? m.defaultLanguage : "zh-CN";
  for (const k of ["title", "recipient", "purpose", "contact", "retention"]) {
    if (k in m) m[k] = localizedString(m[k], locale, fallback);
  }
  const localizeFieldList = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const f of list as Record<string, unknown>[]) {
      if (!f || typeof f !== "object") continue;
      for (const k of ["label", "help"]) if (k in f) f[k] = localizedString(f[k], locale, fallback);
      if (Array.isArray(f.options)) {
        for (const o of f.options as Record<string, unknown>[]) {
          if (o && typeof o === "object" && "label" in o) o.label = localizedString(o.label, locale, fallback);
        }
      }
      if (Array.isArray(f.fields)) localizeFieldList(f.fields);
    }
  };
  localizeFieldList(m.fields);
  return m as unknown as Manifest;
}

/** Shape returned by GET /api/v1/me/grants. */
interface GrantSummary {
  grantId: string;
  clientId?: string;
  formId?: string;
  formSlug?: string;
  scopes?: string[];
  /** null/absent = all non-webOnly fields of the form. */
  allowedFields?: string[] | null;
  expiresAt: string;
  revokedAt?: string | null;
}

function toAgentGrant(g: GrantSummary, manifest: Manifest | null): AgentGrant {
  const fields = manifest && Array.isArray(manifest.fields) ? manifest.fields : [];
  const allow = Array.isArray(g.allowedFields) ? new Set(g.allowedFields) : null;
  const shared = fields.filter((f) => !f.webOnly && (allow === null || allow.has(f.key)));
  return {
    grantId: g.grantId,
    agentName: g.clientId ?? g.grantId,
    organization: manifest?.recipient ?? "",
    allowedFields: shared.filter((f) => f.type !== "attachment").map((f) => f.key),
    allowedAttachments: shared.filter((f) => f.type === "attachment").map((f) => f.key),
    excludedWebOnly: fields.filter((f) => f.webOnly).map((f) => f.key),
    // Keep the granted scopes so the UI does not show read-only grants as able to edit or upload.
    scopes: Array.isArray(g.scopes) ? [...g.scopes] : [],
    expiresAt: g.expiresAt,
    revoked: Boolean(g.revokedAt),
  };
}

export interface HttpApplicantClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  getCsrfToken?: () => string | null;
}

function readCsrfCookie(): string | null {
  if (typeof document === "undefined") return null;
  const match = /(?:^|;\s*)(?:__Host-a2aform-csrf|a2aform_csrf)=([^;]+)/.exec(document.cookie);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

function randomIdemKey(prefix: string): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replaceAll("-", "")
      : `${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${rand}`.slice(0, 128);
}

/**
 * Real HTTP implementation of G04's ApplicantClient talking to the Worker's /api/v1/* endpoints.
 * Sends Accept-Language, Idempotency-Key (on writes), X-CSRF-Token (when present), and credentials: "include".
 */
export function createHttpApplicantClient(
  opts: HttpApplicantClientOptions = {},
): ApplicantClient {
  const base = (opts.baseUrl ?? "").replace(/\/+$/, "");
  const fetchFn = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  let cachedCsrf: string | null = null;

  const resolveCsrf = (): string | null => opts.getCsrfToken?.() ?? cachedCsrf ?? readCsrfCookie();

  async function requestJson<T>(
    method: string,
    path: string,
    options: {
      locale?: string;
      idempotencyKey?: string;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ): Promise<{ data: T; response: Response }> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(options.headers ?? {}),
    };
    if (options.locale) headers["Accept-Language"] = options.locale;
    if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
    const isWrite = method !== "GET" && method !== "HEAD";
    if (isWrite) {
      let csrf = resolveCsrf();
      if (!csrf) {
        try {
          const sRes = await fetchFn(`${base}/auth/session`, { credentials: "include" });
          if (sRes.ok) {
            const sData = (await sRes.json()) as { csrfToken?: string };
            if (sData.csrfToken) {
              cachedCsrf = sData.csrfToken;
              csrf = sData.csrfToken;
            }
          }
        } catch {
          // ignore
        }
      }
      if (csrf) headers["X-CSRF-Token"] = csrf;
    }
    let bodyInit: BodyInit | undefined;
    if (options.body instanceof FormData) {
      bodyInit = options.body;
    } else if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      bodyInit = JSON.stringify(options.body);
    }

    const response = await fetchFn(`${base}${path}`, {
      method,
      headers,
      body: bodyInit,
      credentials: "include",
    });

    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { message: text };
      }
    }

    if (!response.ok) {
      const errObj = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
      throw new ApplicantApiError({
        status: response.status,
        code: typeof errObj.code === "string" ? errObj.code : "HTTP_ERROR",
        message: typeof errObj.message === "string" ? errObj.message : `Request failed (${response.status})`,
        requestId: typeof errObj.requestId === "string" ? errObj.requestId : "req_http",
        key: typeof errObj.key === "string" ? errObj.key : undefined,
      });
    }

    return { data: parsed as T, response };
  }

  return {
    isFixture: false,

    async getManifest(slug: string, locale: string, lockedVersion?: number): Promise<ManifestResponse> {
      const qs = lockedVersion ? `?formVersion=${encodeURIComponent(String(lockedVersion))}` : "";
      const { data, response } = await requestJson<Manifest>(
        "GET",
        `/api/v1/forms/${encodeURIComponent(slug)}/manifest${qs}`,
        { locale },
      );
      return {
        manifest: localizeManifest(data, locale),
        contentLanguage: (response.headers.get("content-language") ?? locale) as SupportedLocale,
      };
    },

    async getSession(): Promise<ApplicantSession> {
      try {
        const { data } = await requestJson<{
          authenticated?: boolean;
          signedIn?: boolean;
          kind?: "USER" | "ANONYMOUS";
          principalId?: string;
          displayName?: string;
          organization?: string;
          email?: string;
          csrfToken?: string;
        }>("GET", "/auth/session");
        if (data.csrfToken) cachedCsrf = data.csrfToken;
        const signedIn = Boolean(data.authenticated ?? data.signedIn);
        return {
          signedIn,
          kind: data.kind,
          userId: data.principalId,
          displayName: data.displayName,
          organization: data.organization,
          email: data.email,
        };
      } catch {
        return { signedIn: false };
      }
    },

    async signIn(): Promise<ApplicantSession> {
      if (typeof window !== "undefined") {
        const returnTo = encodeURIComponent(window.location.pathname + window.location.search);
        window.location.assign(`${base}/auth/login?returnTo=${returnTo}${loginLangParam()}`);
      }
      return { signedIn: false };
    },

    async signOut(): Promise<ApplicantSession> {
      try {
        await requestJson("POST", "/auth/logout", {
          idempotencyKey: randomIdemKey("logout"),
        });
      } catch {
        // Ignore if already signed out
      }
      cachedCsrf = null;
      return { signedIn: false };
    },

    async listMyCases(slug: string, locale: string): Promise<CaseSummary[]> {
      const { data } = await requestJson<{ items: CaseSummary[] }>(
        "GET",
        `/api/v1/forms/${encodeURIComponent(slug)}/cases`,
        { locale },
      );
      return data.items ?? [];
    },

    async getCase(caseId: string, locale: string): Promise<Case> {
      const { data } = await requestJson<Case>(
        "GET",
        `/api/v1/cases/${encodeURIComponent(caseId)}`,
        { locale },
      );
      return data;
    },

    async createCase(
      slug: string,
      formVersion: number,
      idempotencyKey: string,
      locale: string,
    ): Promise<Case> {
      const { data } = await requestJson<Case>(
        "POST",
        `/api/v1/forms/${encodeURIComponent(slug)}/cases`,
        { locale, idempotencyKey, body: { formVersion } },
      );
      return data;
    },

    async patchCase(
      caseId: string,
      version: number,
      patch: { fields?: FieldsMap; manualReviewReason?: ManualReviewReason },
      locale: string,
    ): Promise<Case> {
      const { data } = await requestJson<Case>(
        "PATCH",
        `/api/v1/cases/${encodeURIComponent(caseId)}`,
        {
          locale,
          idempotencyKey: randomIdemKey("patch"),
          body: { version, ...patch },
        },
      );
      return data;
    },

    async uploadAttachment(
      caseId: string,
      version: number,
      key: string,
      file: UploadFileInput,
      idempotencyKey: string,
      locale: string,
    ): Promise<Case> {
      const form = new FormData();
      form.append("version", String(version));
      form.append("key", key);
      const blob =
        file.rawFile ??
        new Blob([file.previewText ?? ""], {
          type: file.type || "application/octet-stream",
        });
      form.append("file", blob, file.name);
      const { data } = await requestJson<Case>(
        "POST",
        `/api/v1/cases/${encodeURIComponent(caseId)}/attachments`,
        { locale, idempotencyKey, body: form },
      );
      return data;
    },

    async deleteAttachment(
      caseId: string,
      version: number,
      key: string,
      idempotencyKey: string,
      locale: string,
    ): Promise<Case> {
      const { data } = await requestJson<Case>(
        "DELETE",
        `/api/v1/cases/${encodeURIComponent(caseId)}/attachments/${encodeURIComponent(key)}?version=${encodeURIComponent(String(version))}`,
        { locale, idempotencyKey },
      );
      return data;
    },

    async precheckCase(caseId: string, locale: string): Promise<Precheck> {
      const current = await this.getCase(caseId, locale);
      const { data } = await requestJson<Precheck>(
        "POST",
        `/api/v1/cases/${encodeURIComponent(caseId)}/prechecks`,
        { locale, idempotencyKey: randomIdemKey("precheck"), body: { version: current.version } },
      );
      return data;
    },

    async requestConfirmation(
      caseId: string,
      version: number,
      precheckId: string,
      idempotencyKey: string,
      locale: string,
    ): Promise<Confirmation> {
      const { data } = await requestJson<Confirmation & { confirmationUrl?: string }>(
        "POST",
        `/api/v1/cases/${encodeURIComponent(caseId)}/confirmations`,
        { locale, idempotencyKey, body: { version, precheckId } },
      );
      const extractedId =
        data.confirmationId ??
        /\/confirm\/([^/?#]+)/.exec(data.confirmationUrl ?? "")?.[1] ??
        "";
      return { ...data, confirmationId: extractedId };
    },

    async getConfirmation(
      confirmationId: string,
      locale: string,
    ): Promise<{ confirmation: Confirmation; caseData: Case; manifest: Manifest }> {
      const { data } = await requestJson<{
        confirmationId: string;
        caseId?: string;
        case?: Case;
        caseView?: Case;
        version?: number;
        expiresAt: string;
        slug?: string;
        state?: Confirmation["state"];
        round?: number;
      }>("GET", `/confirm/${encodeURIComponent(confirmationId)}`, { locale });
      const inlineCase = data.caseView ?? data.case;
      const resolvedCaseId = data.caseId ?? inlineCase?.caseId;
      const caseData = inlineCase ?? (await this.getCase(resolvedCaseId!, locale));
      const slug = data.slug ?? caseData.manifest?.slug ?? "relocation";
      const manifestRes = await this.getManifest(slug, locale, caseData.formVersion);
      return {
        confirmation: {
          confirmationId: data.confirmationId,
          caseId: caseData.caseId,
          version: data.version ?? caseData.version,
          status: "AWAITING_CONFIRMATION",
          confirmationUrl: `/confirm/${data.confirmationId}`,
          expiresAt: data.expiresAt,
          ...(data.state ? { state: data.state } : {}),
          ...(typeof data.round === "number" ? { round: data.round } : {}),
        },
        caseData,
        manifest: manifestRes.manifest,
      };
    },

    async approveConfirmation(
      confirmationId: string,
      version: number,
      idempotencyKey: string,
      locale: string,
    ): Promise<Case> {
      const { data } = await requestJson<Case>(
        "POST",
        `/api/v1/confirmations/${encodeURIComponent(confirmationId)}/approve`,
        { locale, idempotencyKey, body: { version, approved: true } },
      );
      return data;
    },

    async withdrawCase(
      caseId: string,
      version: number,
      idempotencyKey: string,
      locale: string,
    ): Promise<Case> {
      const { data } = await requestJson<Case>(
        "POST",
        `/api/v1/cases/${encodeURIComponent(caseId)}/withdraw`,
        { locale, idempotencyKey, body: { version } },
      );
      return data;
    },

    async listGrants(): Promise<AgentGrant[]> {
      let items: GrantSummary[];
      try {
        const { data } = await requestJson<{ items?: GrantSummary[] }>("GET", "/api/v1/me/grants");
        if (!Array.isArray(data.items)) {
          throw new Error("Unexpected /api/v1/me/grants response: missing items array.");
        }
        items = data.items;
      } catch (err) {
        // Signed-out visitors get 401 here; the grants card is simply empty for them.
        if (err instanceof ApplicantApiError && (err.status === 401 || err.status === 403)) return [];
        throw err;
      }
      // The API returns grant summaries (clientId, scopes, allowedFields, revokedAt); the UI
      // model needs display fields and the concrete field/attachment keys the agent may use.
      const manifests = new Map<string, Promise<Manifest | null>>();
      const manifestFor = (formSlug: string): Promise<Manifest | null> => {
        let pending = manifests.get(formSlug);
        if (!pending) {
          pending = requestJson<Manifest>("GET", `/api/v1/forms/${encodeURIComponent(formSlug)}/manifest`)
            .then((r) => localizeManifest(r.data, documentLanguage()))
            .catch((err: unknown) => {
              // A grant can outlive its form (unpublished/disabled): keep showing the grant.
              if (err instanceof ApplicantApiError && (err.status === 403 || err.status === 404)) return null;
              throw err;
            });
          manifests.set(formSlug, pending);
        }
        return pending;
      };
      return Promise.all(items.map(async (g) => toAgentGrant(g, g.formSlug ? await manifestFor(g.formSlug) : null)));
    },

    async revokeGrant(grantId: string): Promise<AgentGrant[]> {
      await requestJson("POST", `/api/v1/me/grants/${encodeURIComponent(grantId)}/revoke`, {
        idempotencyKey: randomIdemKey("revoke"),
        body: {},
      });
      return this.listGrants();
    },
  };
}
