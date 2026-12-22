import {
  AppError,
  createFixtureFakeClient,
  type ApiClient,
  type ApiErrorBody,
  type ApproveConfirmationRequest,
  type Case,
  type Confirmation,
  type CreateCaseRequest,
  type Id,
  type ListCasesResponse,
  type Locale,
  type Manifest,
  type Precheck,
  type RequestConfirmationRequest,
  type RequestCorrectionRequest,
  type UpdateCaseRequest,
  type Version,
  type VersionRequest,
} from "@a2aform/contracts";

export interface HttpApiClientOptions {
  baseUrl?: string;
  getLocale?: () => Locale;
  getCsrfToken?: () => string | null;
}

export function createHttpApiClient(
  options: HttpApiClientOptions = {},
): ApiClient {
  const baseUrl = (options.baseUrl ?? "").replace(/\/$/, "");

  async function requestJson<T>(
    path: string,
    init: {
      method: string;
      body?: unknown;
      formData?: FormData;
      idempotencyKey?: string;
      locale?: Locale;
    },
  ): Promise<T> {
    const headers = new Headers();
    const loc = init.locale ?? options.getLocale?.();
    if (loc) headers.set("accept-language", loc);
    if (init.idempotencyKey) {
      headers.set("idempotency-key", init.idempotencyKey);
    }
    if (init.method !== "GET" && init.method !== "HEAD") {
      const csrf = options.getCsrfToken?.();
      if (csrf) headers.set("x-csrf-token", csrf);
    }

    let body: BodyInit | undefined;
    if (init.formData) {
      body = init.formData;
    } else if (init.body !== undefined) {
      headers.set("content-type", "application/json; charset=utf-8");
      body = JSON.stringify(init.body);
    }

    const res = await fetch(`${baseUrl}${path}`, {
      method: init.method,
      headers,
      body,
      credentials: "same-origin",
    });

    const data = (await res.json().catch(() => null)) as T | ApiErrorBody | null;
    if (!res.ok) {
      const errBody = data as ApiErrorBody | null;
      throw new AppError(
        errBody?.code ?? "INTERNAL_ERROR",
        errBody?.message ?? `HTTP ${res.status}`,
        { status: res.status, key: errBody?.key },
      );
    }
    return data as T;
  }

  return {
    mode: "http",

    getManifest(slug: string, locale?: Locale): Promise<Manifest> {
      return requestJson(`/api/v1/forms/${encodeURIComponent(slug)}/manifest`, {
        method: "GET",
        locale,
      });
    },

    listMyCases(slug: string, cursor?: string): Promise<ListCasesResponse> {
      const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      return requestJson(
        `/api/v1/forms/${encodeURIComponent(slug)}/cases${qs}`,
        { method: "GET" },
      );
    },

    createCase(
      slug: string,
      body: CreateCaseRequest,
      idempotencyKey: string,
    ): Promise<Case> {
      return requestJson(`/api/v1/forms/${encodeURIComponent(slug)}/cases`, {
        method: "POST",
        body,
        idempotencyKey,
      });
    },

    getCase(caseId: Id, locale?: Locale): Promise<Case> {
      return requestJson(`/api/v1/cases/${encodeURIComponent(caseId)}`, {
        method: "GET",
        locale,
      });
    },

    updateCase(
      caseId: Id,
      body: UpdateCaseRequest,
      idempotencyKey: string,
    ): Promise<Case> {
      return requestJson(`/api/v1/cases/${encodeURIComponent(caseId)}`, {
        method: "PATCH",
        body,
        idempotencyKey,
      });
    },

    putAttachment(
      caseId: Id,
      input: { version: Version; key: string; file: File | Blob; fileName: string },
      idempotencyKey: string,
    ): Promise<Case> {
      const formData = new FormData();
      formData.set("version", String(input.version));
      formData.set("key", input.key);
      formData.set("file", input.file, input.fileName);
      return requestJson(
        `/api/v1/cases/${encodeURIComponent(caseId)}/attachments`,
        {
          method: "POST",
          formData,
          idempotencyKey,
        },
      );
    },

    precheckCase(
      caseId: Id,
      body: VersionRequest,
      idempotencyKey: string,
      locale?: Locale,
    ): Promise<Precheck> {
      return requestJson(
        `/api/v1/cases/${encodeURIComponent(caseId)}/prechecks`,
        {
          method: "POST",
          body,
          idempotencyKey,
          locale,
        },
      );
    },

    requestConfirmation(
      caseId: Id,
      body: RequestConfirmationRequest,
      idempotencyKey: string,
    ): Promise<Confirmation> {
      return requestJson(
        `/api/v1/cases/${encodeURIComponent(caseId)}/confirmations`,
        {
          method: "POST",
          body,
          idempotencyKey,
        },
      );
    },

    approveAndSubmit(
      confirmationId: Id,
      body: ApproveConfirmationRequest,
      idempotencyKey: string,
    ): Promise<Case> {
      return requestJson(
        `/api/v1/confirmations/${encodeURIComponent(confirmationId)}/approve`,
        {
          method: "POST",
          body,
          idempotencyKey,
        },
      );
    },

    requestCorrection(
      caseId: Id,
      body: RequestCorrectionRequest,
      idempotencyKey: string,
    ): Promise<Case> {
      return requestJson(
        `/api/v1/cases/${encodeURIComponent(caseId)}/corrections`,
        {
          method: "POST",
          body,
          idempotencyKey,
        },
      );
    },

    acceptCase(
      caseId: Id,
      body: VersionRequest,
      idempotencyKey: string,
    ): Promise<Case> {
      return requestJson(
        `/api/v1/cases/${encodeURIComponent(caseId)}/review`,
        {
          method: "POST",
          body,
          idempotencyKey,
        },
      );
    },

    withdrawCase(
      caseId: Id,
      body: VersionRequest,
      idempotencyKey: string,
    ): Promise<Case> {
      return requestJson(
        `/api/v1/cases/${encodeURIComponent(caseId)}/withdraw`,
        {
          method: "POST",
          body,
          idempotencyKey,
        },
      );
    },
  };
}

let cachedFakeClient: ApiClient | null = null;

export function getApiClient(options: HttpApiClientOptions = {}): ApiClient {
  if (import.meta.env.VITE_USE_FIXTURE_FAKE === "true") {
    cachedFakeClient ??= createFixtureFakeClient({
      origin: typeof window !== "undefined" ? window.location.origin : undefined,
    });
    return cachedFakeClient;
  }
  return createHttpApiClient(options);
}
