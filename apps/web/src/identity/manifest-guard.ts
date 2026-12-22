import {
  buildCopyToAiFields,
  validateSameOriginManifestUrl,
  type FormManifestShape,
} from "../../../../packages/adapters/identity/src/index.ts";

export interface SafeManifestDiscoveryResult {
  ok: boolean;
  manifest?: FormManifestShape;
  errorCode?:
    | "INVALID_URL"
    | "HTTPS_REQUIRED"
    | "CROSS_ORIGIN_MANIFEST"
    | "CROSS_ORIGIN_REDIRECT"
    | "UNEXPECTED_MANIFEST_PATH"
    | "HTTP_ERROR";
  fallbackWebUrl: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * AF-003: Client-side manifest discovery guard.
 * - Rejects cross-origin manifest links BEFORE sending any request.
 * - Uses redirect: "manual" and rejects any same-origin endpoint that redirects to an external origin.
 * - Never sends application fields, attachments, or credentials to external origins.
 * - Always returns fallbackWebUrl so the user can return to the original webpage.
 */
export async function discoverVerifiedManifest(params: {
  pageUrl: string;
  manifestHref: string;
  fetcher?: FetchLike;
  allowInsecureLocalhost?: boolean;
}): Promise<SafeManifestDiscoveryResult> {
  const precheck = validateSameOriginManifestUrl(
    params.pageUrl,
    params.manifestHref,
    undefined,
    params.allowInsecureLocalhost ?? false,
  );
  if (!precheck.valid) {
    return {
      ok: false,
      errorCode: precheck.reason,
      fallbackWebUrl: params.pageUrl,
    };
  }

  const resolvedUrl = new URL(params.manifestHref, params.pageUrl).toString();
  const doFetch = params.fetcher ?? fetch;
  const response = await doFetch(resolvedUrl, {
    method: "GET",
    redirect: "manual",
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });

  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location");
    if (!location) {
      return {
        ok: false,
        errorCode: "CROSS_ORIGIN_REDIRECT",
        fallbackWebUrl: params.pageUrl,
      };
    }
    const redirectCheck = validateSameOriginManifestUrl(
      params.pageUrl,
      resolvedUrl,
      location,
      params.allowInsecureLocalhost ?? false,
    );
    if (!redirectCheck.valid) {
      return {
        ok: false,
        errorCode: redirectCheck.reason,
        fallbackWebUrl: params.pageUrl,
      };
    }
  }

  if (!response.ok) {
    return {
      ok: false,
      errorCode: "HTTP_ERROR",
      fallbackWebUrl: params.pageUrl,
    };
  }

  const manifest = (await response.json()) as FormManifestShape;
  return {
    ok: true,
    manifest,
    fallbackWebUrl: params.pageUrl,
  };
}

/**
 * AF-012: Returns only pasteAllowed=true, non-webOnly, non-attachment fields for "Copy to AI".
 */
export function getSafeCopyToAiPayload(
  manifest: FormManifestShape,
  values: Record<string, unknown>,
): Record<string, unknown> {
  return buildCopyToAiFields(manifest, values);
}
