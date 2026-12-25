import {
  IdentityError,
  type Channel,
  type ResolvedContext,
} from "./types.ts";

export interface ManifestFieldDef {
  key: string;
  label: string;
  type: "text" | "date" | "number" | "boolean" | "select" | "textarea" | "attachment" | "group";
  required: boolean;
  webOnly: boolean;
  help?: string;
  pasteAllowed?: boolean;
  visibleWhen?: {
    key: string;
    equals: string | number | boolean;
  };
  maxBytes?: number;
  acceptedMediaTypes?: string[];
  fields?: readonly ManifestFieldDef[];
}

export interface FormManifestShape {
  slug: string;
  formVersion: number;
  fields: readonly ManifestFieldDef[];
  [extra: string]: unknown;
}

export interface PrecheckIssueShape {
  key: string;
  code: string;
  severity: "BLOCKING" | "WARNING";
  message: string;
  suggestion?: string;
  channelGuidance?: "COMPLETE_IN_WEB";
}

export interface CaseProjectionShape {
  caseId: string;
  version: number;
  status: string;
  fields: Record<string, unknown>;
  attachments?: Record<string, unknown>;
  precheck?: {
    passed: boolean;
    issues: PrecheckIssueShape[];
  };
  [extra: string]: unknown;
}

export function isAgentChannel(channel: Channel): boolean {
  return channel === "MCP" || channel === "A2A";
}

/**
 * Validates that an agent does not attempt to read/write webOnly fields or unauthorized fields.
 * AF-012: webOnly=true fields MUST NOT be writable via MCP, A2A, or generic copy-to-AI.
 */
export function assertAgentWritableFields(
  patchFields: Record<string, unknown>,
  manifest: FormManifestShape,
  context: Pick<ResolvedContext, "channel" | "allowedFields" | "requestId">,
): void {
  if (!isAgentChannel(context.channel)) {
    return;
  }

  const fieldMap = new Map<string, ManifestFieldDef>();
  for (const f of manifest.fields) {
    fieldMap.set(f.key, f);
  }

  const allowedSet = context.allowedFields ? new Set(context.allowedFields) : null;

  for (const key of Object.keys(patchFields)) {
    const def = fieldMap.get(key);
    if (!def) {
      throw new IdentityError({
        code: "UNKNOWN_FIELD",
        status: 400,
        message: "Field is not defined in this form.",
        requestId: context.requestId,
        key,
      });
    }
    if (def.webOnly) {
      throw new IdentityError({
        code: "WEB_ONLY_FIELD_FORBIDDEN",
        status: 403,
        message: "This field can only be viewed or edited in the applicant's web browser.",
        requestId: context.requestId,
        key,
      });
    }
    if (allowedSet && !allowedSet.has(key)) {
      throw new IdentityError({
        code: "FIELD_NOT_AUTHORIZED",
        status: 403,
        message: "This agent grant is not authorized to modify this field.",
        requestId: context.requestId,
        key,
      });
    }
  }
}

/**
 * AF-012 & integration.md: Filters a form manifest for the caller's channel.
 * - Rejects exposing visibleWhen conditions that reference a webOnly field to agents.
 * - Strips unauthorized fields when a grant restricts allowedFields.
 */
export function filterManifestForChannel<T extends FormManifestShape>(
  manifest: T,
  context: Pick<ResolvedContext, "channel" | "allowedFields">,
): T {
  if (!isAgentChannel(context.channel)) {
    return manifest;
  }

  const webOnlyKeys = new Set(manifest.fields.filter((f) => f.webOnly).map((f) => f.key));
  const allowedSet = context.allowedFields ? new Set(context.allowedFields) : null;

  const filteredFields = manifest.fields
    .filter((f) => {
      if (f.visibleWhen && webOnlyKeys.has(f.visibleWhen.key)) {
        return false;
      }
      if (!f.webOnly && allowedSet && !allowedSet.has(f.key)) {
        return false;
      }
      return true;
    })
    .map((f) => {
      if (f.webOnly) {
        return {
          ...f,
          pasteAllowed: false,
        };
      }
      return f;
    });

  return {
    ...manifest,
    fields: filteredFields,
  };
}

/**
 * AF-012: Filters a case projection before returning it to MCP / A2A agents.
 * - Removes all webOnly field values and attachments.
 * - Removes any fields outside context.allowedFields.
 * - Sanitizes precheck issues for webOnly fields so no secret/test value is leaked,
 *   and guides the applicant back to the web page when a required webOnly field is missing.
 */
export function filterCaseForChannel<T extends CaseProjectionShape>(
  caseData: T,
  manifest: FormManifestShape,
  context: Pick<ResolvedContext, "channel" | "allowedFields">,
): T {
  if (!isAgentChannel(context.channel)) {
    return caseData;
  }

  const webOnlyKeys = new Set(manifest.fields.filter((f) => f.webOnly).map((f) => f.key));
  const requiredWebOnlyKeys = manifest.fields
    .filter((f) => f.webOnly && f.required)
    .map((f) => f.key);
  const allowedSet = context.allowedFields ? new Set(context.allowedFields) : null;

  const filteredFields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(caseData.fields)) {
    if (webOnlyKeys.has(k)) continue;
    if (allowedSet && !allowedSet.has(k)) continue;
    filteredFields[k] = v;
  }

  const groupMap = new Map(manifest.fields.filter((f) => f.type === "group").map((f) => [f.key, f]));
  const isWebOnlyKey = (k: string): boolean => {
    if (webOnlyKeys.has(k)) return true;
    const m = /^([^[]+)\[(\d+)\]\.(.+)$/.exec(k);
    if (!m) return false;
    const g = groupMap.get(m[1]!);
    if (!g) return false;
    if (g.webOnly) return true;
    const c = (g.fields ?? []).find((x) => x.key === m[3]!);
    return Boolean(c?.webOnly);
  };
  const isAllowedKey = (k: string): boolean => {
    if (!allowedSet) return true;
    if (allowedSet.has(k)) return true;
    const m = /^([^[]+)\[(\d+)\]\.(.+)$/.exec(k);
    return Boolean(m && allowedSet.has(m[1]!));
  };

  let filteredAttachments: Record<string, unknown> | undefined = undefined;
  if (caseData.attachments) {
    filteredAttachments = {};
    for (const [k, v] of Object.entries(caseData.attachments)) {
      if (isWebOnlyKey(k)) continue;
      if (!isAllowedKey(k)) continue;
      filteredAttachments[k] = v;
    }
  }

  let filteredPrecheck = caseData.precheck;
  if (caseData.precheck) {
    const safeIssues: PrecheckIssueShape[] = caseData.precheck.issues.map((issue) => {
      if (isWebOnlyKey(issue.key)) {
        return {
          key: issue.key,
          code: "WEB_ONLY_FIELD_REQUIRED",
          severity: issue.severity,
          message: "Please complete this web-only field directly in the form webpage.",
          suggestion: "Open the form link in your browser to enter or verify this field.",
          channelGuidance: "COMPLETE_IN_WEB",
        };
      }
      return issue;
    });

    // If a required webOnly field is missing and not already listed, add web guidance without exposing values
    for (const key of requiredWebOnlyKeys) {
      const val = caseData.fields[key];
      const isMissing = val === undefined || val === null || val === "";
      const alreadyListed = safeIssues.some((i) => i.key === key);
      if (isMissing && !alreadyListed) {
        safeIssues.push({
          key,
          code: "WEB_ONLY_FIELD_REQUIRED",
          severity: "BLOCKING",
          message: "Please complete this web-only field directly in the form webpage.",
          suggestion: "Open the form link in your browser to enter this required field.",
          channelGuidance: "COMPLETE_IN_WEB",
        });
      }
    }

    filteredPrecheck = {
      passed: caseData.precheck.passed && !safeIssues.some((i) => i.severity === "BLOCKING"),
      issues: safeIssues,
    };
  }

  return {
    ...caseData,
    fields: filteredFields,
    ...(filteredAttachments !== undefined ? { attachments: filteredAttachments } : {}),
    ...(filteredPrecheck !== undefined ? { precheck: filteredPrecheck } : {}),
  };
}

/**
 * agent-integration.md Section 3 & AF-012:
 * Builds the safe "Copy to AI" payload containing ONLY fields where
 * pasteAllowed === true && webOnly === false && type !== "attachment".
 */
export function buildCopyToAiFields(
  manifest: FormManifestShape,
  values: Record<string, unknown>,
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const field of manifest.fields) {
    if (field.webOnly) continue;
    if (field.type === "attachment" || field.type === "group") continue;
    if (field.pasteAllowed !== true) continue;
    if (Object.prototype.hasOwnProperty.call(values, field.key)) {
      safe[field.key] = values[field.key];
    }
  }
  return safe;
}
