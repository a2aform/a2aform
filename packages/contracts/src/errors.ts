import type { ApiErrorBody, ErrorCode, FieldKey, Locale } from "./types.ts";

export const ERROR_STATUS_MAP: Record<string, number> = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  FIELD_NOT_ALLOWED: 403,
  SELF_REVIEW_FORBIDDEN: 403,
  LICENSE_RESTRICTED: 403,
  SIMULATION_ONLY: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  VERSION_CONFLICT: 409,
  REVISION_CONFLICT: 409,
  FORM_VERSION_CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
  PRECHECK_REQUIRED: 409,
  CONFIRMATION_INVALIDATED: 409,
  INVALID_STATE: 409,
  CONFIRMATION_EXPIRED: 410,
  RESOURCE_REVOKED: 410,
  CURSOR_EXPIRED: 410,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  EXCEPTION_NOT_ALLOWED: 422,
  VALIDATION_ERROR: 422,
  SIGNATURE_INVALID: 422,
  DIGEST_MISMATCH: 422,
  INCOMPATIBLE_PACKAGE_VERSION: 422,
  UNSAFE_OUTBOUND_CONTENT: 422,
  RATE_LIMITED: 429,
  SERVICE_UNAVAILABLE: 503,
  SCANNER_UNAVAILABLE: 503,
  NOT_IMPLEMENTED: 501,
  INTERNAL_ERROR: 500,
};

export interface AppErrorOptions {
  status?: number;
  key?: FieldKey;
  headers?: Record<string, string>;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly key?: FieldKey;
  readonly headers?: Record<string, string>;

  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = options.status ?? ERROR_STATUS_MAP[code] ?? 500;
    this.key = options.key;
    this.headers = options.headers;
  }
}

export function formatErrorEnvelope(
  err: unknown,
  requestId: string,
): { status: number; body: ApiErrorBody; headers?: Record<string, string> } {
  if (err instanceof AppError) {
    const body: ApiErrorBody = {
      code: err.code,
      message: err.message,
      requestId,
      ...(err.key ? { key: err.key } : {}),
    };
    return { status: err.status, body, headers: err.headers };
  }

  return {
    status: 500,
    body: {
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred.",
      requestId,
    },
  };
}

export function errorResponse(
  err: unknown,
  requestId: string,
  locale: Locale = "en",
): Response {
  const { status, body, headers: extraHeaders } = formatErrorEnvelope(
    err,
    requestId,
  );
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-request-id": requestId,
    "content-language": locale,
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export function jsonResponse<T>(
  data: T,
  options: {
    status?: number;
    requestId: string;
    locale?: Locale;
    cacheControl?: string;
    headers?: Record<string, string>;
  },
): Response {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": options.cacheControl ?? "no-store",
    "x-content-type-options": "nosniff",
    "x-request-id": options.requestId,
  });
  if (options.locale) {
    headers.set("content-language", options.locale);
  }
  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(data), {
    status: options.status ?? 200,
    headers,
  });
}
