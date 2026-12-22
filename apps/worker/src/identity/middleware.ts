import type {
  PrincipalResolver} from "../../../../packages/adapters/identity/src/index.ts";
import {
  IdentityError,
  negotiateLocale,
  type Action,
  type Locale,
  type ResolvePrincipalOptions,
  type ResolvedContext,
} from "../../../../packages/adapters/identity/src/index.ts";
import { localizeIdentityError } from "./messages.ts";

export function jsonNoStore(
  body: unknown,
  status = 200,
  locale: Locale = "zh-CN",
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-language": locale,
    "x-content-type-options": "nosniff",
    ...(extraHeaders ?? {}),
  });
  return new Response(JSON.stringify(body), { status, headers });
}

export function errorToResponse(
  err: unknown,
  locale: Locale = "zh-CN",
  fallbackRequestId = "req_unknown",
): Response {
  if (err instanceof IdentityError) {
    const payload = err.toPayload();
    payload.message = localizeIdentityError(err.code, locale, payload.message);
    return jsonNoStore(payload, err.status, locale);
  }
  return jsonNoStore(
    {
      code: "INTERNAL_ERROR",
      message: localizeIdentityError("INTERNAL_ERROR", locale, "Internal server error."),
      requestId: fallbackRequestId,
    },
    500,
    locale,
  );
}

export async function withResolvedPrincipal(
  resolver: PrincipalResolver,
  request: Request,
  action: Action,
  options: ResolvePrincipalOptions,
  handler: (ctx: ResolvedContext) => Promise<Response>,
): Promise<Response> {
  const locale = negotiateLocale(request.headers.get("accept-language"));
  try {
    const ctx = await resolver.resolvePrincipal(request, action, options);
    return await handler(ctx);
  } catch (err) {
    return errorToResponse(err, locale);
  }
}
