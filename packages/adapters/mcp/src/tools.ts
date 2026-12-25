// Strict MCP tool registry: exposes EXACTLY the 8 contract tools from contracts/agent-integration.md.
// NEVER registers approveAndSubmit, requestCorrection, acceptCase, withdrawCase, or manualReviewReason.
import type { OAuthScope } from "../../../../apps/worker/src/agents/contracts.ts";

export type McpToolName =
  | "get_form"
  | "list_my_cases"
  | "get_case"
  | "create_case"
  | "patch_case"
  | "upload_attachment"
  | "precheck_case"
  | "request_confirmation";

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDefinition {
  name: McpToolName;
  description: string;
  requiredScopes: readonly OAuthScope[];
  allowAnonymous?: boolean;
  annotations: McpToolAnnotations;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "get_form",
    description:
      "Read the machine-readable form manifest (version, fields, rules, capabilities) for a verified HTTPS form URL. Read-only; does not create a case.",
    requiredScopes: ["form.read"],
    allowAnonymous: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["formUrl"],
      properties: {
        formUrl: { type: "string", format: "uri", description: "Verified HTTPS form URL (/f/{slug})." },
        locale: { type: "string", enum: ["zh-CN", "en", "ja", "es"], description: "Preferred response locale." },
      },
    },
  },
  {
    name: "list_my_cases",
    description:
      "List the authenticated applicant's authorized case summaries for a form URL so existing drafts or corrections are resumed instead of creating duplicates. Read-only.",
    requiredScopes: ["case.read"],
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["formUrl"],
      properties: {
        formUrl: { type: "string", format: "uri" },
        cursor: { type: "string" },
      },
    },
  },
  {
    name: "get_case",
    description:
      "Read authorized fields, attachments, active correction instructions, and submitted receipts for a specific caseId. Omits webOnly fields. Read-only.",
    requiredScopes: ["case.read"],
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        locale: { type: "string", enum: ["zh-CN", "en", "ja", "es"] },
      },
    },
  },
  {
    name: "create_case",
    description:
      "Create a new DRAFT case pinned to the specified formVersion. Call only when the applicant intends to start a new application. Side effect: creates a draft record.",
    requiredScopes: ["case.write"],
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["formUrl", "formVersion"],
      properties: {
        formUrl: { type: "string", format: "uri" },
        formVersion: { type: "integer", minimum: 1 },
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
  },
  {
    name: "patch_case",
    description:
      "Partially update authorized non-attachment, non-webOnly fields on a DRAFT, NEEDS_INFO, or AWAITING_CONFIRMATION case. During NEEDS_INFO only correction.keys are editable. Side effect: mutates draft and increments case version.",
    requiredScopes: ["case.write"],
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version", "fields"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        fields: {
          type: "object",
          minProperties: 1,
          additionalProperties: {
            description:
              "Scalar value, or for a repeated group (type group) an array of items mapping child keys to scalar values. null clears the key.",
            oneOf: [
              { type: ["string", "number", "boolean", "null"] },
              {
                type: "array",
                maxItems: 100,
                items: {
                  type: "object",
                  additionalProperties: { type: ["string", "number", "boolean", "null"] },
                },
              },
            ],
          },
        },
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
  },
  {
    name: "upload_attachment",
    description:
      "Upload or replace a single user-selected file for an authorized non-webOnly attachment field (flat key or group item key groupKey[index].childKey). Never accepts arbitrary remote URLs. Side effect: binds attachment and increments case version.",
    requiredScopes: ["case.write", "attachment.write"],
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version", "key", "fileName", "mediaType", "contentBase64"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        key: { type: "string", pattern: "^([a-zA-Z][a-zA-Z0-9_]{0,63}|[a-zA-Z][a-zA-Z0-9_]{0,63}\\[\\d+\\]\\.[a-zA-Z][a-zA-Z0-9_]{0,63})$" },
        fileName: { type: "string", minLength: 1, maxLength: 255 },
        mediaType: { type: "string", enum: ["application/pdf", "image/jpeg", "image/png"] },
        contentBase64: { type: "string", minLength: 1 },
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
  },
  {
    name: "precheck_case",
    description:
      "Run server-side deterministic precheck against the case's locked formVersion. Does not increment case version. If passed=false, confirmation cannot be requested.",
    requiredScopes: ["case.check"],
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        locale: { type: "string", enum: ["zh-CN", "en", "ja", "es"] },
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
  },
  {
    name: "request_confirmation",
    description:
      "Create an applicant browser confirmation URL after a passing precheck. Transitions case to AWAITING_CONFIRMATION. Does NOT submit the case; only the applicant in their own browser session may approve and submit.",
    requiredScopes: ["confirmation.request"],
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version", "precheckId"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        precheckId: { type: "string", minLength: 1, maxLength: 128 },
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
  },
] as const;

export const MCP_TOOL_MAP = new Map<string, McpToolDefinition>(
  MCP_TOOLS.map((t) => [t.name, t]),
);

export const FORBIDDEN_AGENT_OPERATIONS = new Set([
  "approveAndSubmit",
  "approve_and_submit",
  "approve_confirmation",
  "submit_case",
  "requestCorrection",
  "request_correction",
  "acceptCase",
  "accept_case",
  "withdrawCase",
  "withdraw_case",
]);
