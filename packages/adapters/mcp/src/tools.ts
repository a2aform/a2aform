// MCP Tool Registry for A2A Form (G06):
// - Preserves the exact 8 contract v0.1 tools in MCP_TOOLS / CORE_MCP_TOOLS for 100% backward compatibility.
// - Adds 22 extended discovery, catalog, understanding, simulation, draft, status, receipt, and
//   single-item correction tools in EXTENDED_MCP_TOOLS (30 total in ALL_MCP_TOOLS).
// - NEVER registers approveAndSubmit, submit_case, requestCorrection, acceptCase, withdrawCase,
//   auto_contribute, publish_template, or escalate_simulation.

import type { Locale, OAuthScope } from "../../../../apps/worker/src/agents/contracts.ts";

export type CoreMcpToolName =
  | "get_form"
  | "list_my_cases"
  | "get_case"
  | "create_case"
  | "patch_case"
  | "upload_attachment"
  | "precheck_case"
  | "request_confirmation";

export type ExtendedMcpToolName =
  | "search_forms"
  | "discover_form"
  | "get_form_schema"
  | "get_form_requirements"
  | "explain_field"
  | "get_supported_actions"
  | "start_simulation"
  | "validate_simulation"
  | "finish_simulation"
  | "create_draft"
  | "get_draft"
  | "update_draft"
  | "validate_draft"
  | "list_missing_fields"
  | "list_required_documents"
  | "prepare_attachment"
  | "get_confirmation_url"
  | "get_application_status"
  | "get_receipt"
  | "get_correction_request"
  | "update_correction"
  | "request_resubmission";

export type McpToolName = CoreMcpToolName | ExtendedMcpToolName;

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDefinition<TName extends string = McpToolName> {
  name: TName;
  category: "core" | "catalog" | "discovery" | "simulation" | "draft" | "status" | "correction";
  description: string;
  localizedDescriptions: Record<Locale, string>;
  requiredScopes: readonly OAuthScope[];
  allowAnonymous?: boolean;
  hasSideEffects: boolean;
  idempotent: boolean;
  recoverableErrorCodes: readonly string[];
  exampleInput: Record<string, unknown>;
  exampleOutput: Record<string, unknown>;
  annotations: McpToolAnnotations;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}

const LOCALE_SCHEMA = {
  type: "string",
  enum: ["zh-CN", "en", "ja", "es"],
  description: "Preferred response locale (zh-CN, en, ja, es).",
};

const FIELDS_PATCH_SCHEMA = {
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
};

const ATTACHMENT_KEY_PATTERN =
  "^([a-zA-Z][a-zA-Z0-9_]{0,63}|[a-zA-Z][a-zA-Z0-9_]{0,63}\\[\\d+\\]\\.[a-zA-Z][a-zA-Z0-9_]{0,63})$";

/**
 * Original 8 v0.1 contract tools — preserved 100% unchanged in name, order, and input contracts.
 */
export const CORE_MCP_TOOLS: readonly McpToolDefinition<CoreMcpToolName>[] = [
  {
    name: "get_form",
    category: "core",
    description:
      "Read the machine-readable form manifest (version, fields, rules, capabilities) for a verified HTTPS form URL. Read-only; does not create a case.",
    localizedDescriptions: {
      "zh-CN": "读取已核验 HTTPS 表单链接的机器可读定义（版本、字段、规则与通道能力）。只读，不建单。",
      en: "Read the machine-readable form manifest (version, fields, rules, capabilities) for a verified HTTPS form URL. Read-only.",
      ja: "検証済み HTTPS フォームURLの定義（バージョン・項目・ルール・能力）を読み取ります。読み取り専用です。",
      es: "Lee la definición legible por máquina de una URL HTTPS verificada del formulario. Solo lectura.",
    },
    requiredScopes: ["form.read"],
    allowAnonymous: true,
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["AUTH_REQUIRED", "FORM_NOT_FOUND", "CHANNEL_DISABLED", "UNVERIFIED_TENANT_ORIGIN"],
    exampleInput: { formUrl: "https://forms.example.org/f/relocation", locale: "zh-CN" },
    exampleOutput: { formUrl: "https://forms.example.org/f/relocation", locale: "zh-CN", manifest: { slug: "relocation", formVersion: 3 } },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["formUrl"],
      properties: {
        formUrl: { type: "string", format: "uri", description: "Verified HTTPS form URL (/f/{slug})." },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["formUrl", "locale", "manifest"],
      properties: {
        formUrl: { type: "string" },
        locale: LOCALE_SCHEMA,
        manifest: { type: "object" },
      },
    },
  },
  {
    name: "list_my_cases",
    category: "core",
    description:
      "List the authenticated applicant's authorized case summaries for a form URL so existing drafts or corrections are resumed instead of creating duplicates. Read-only.",
    localizedDescriptions: {
      "zh-CN": "列出当前授权申请人在该表单下的已有申请摘要（优先提示待补件，再提示草稿），避免重复建单。只读。",
      en: "List the authenticated applicant's authorized case summaries for a form URL (NEEDS_INFO first, then DRAFT). Read-only.",
      ja: "認証済み申請者の既存案件一覧を取得します（差し戻し優先）。読み取り専用です。",
      es: "Lista los resúmenes de solicitudes autorizadas del solicitante (priorizando subsanaciones pendientes). Solo lectura.",
    },
    requiredScopes: ["case.read"],
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["AUTH_REQUIRED", "INSUFFICIENT_SCOPE", "FORM_NOT_AUTHORIZED", "TOKEN_EXPIRED"],
    exampleInput: { formUrl: "https://forms.example.org/f/relocation" },
    exampleOutput: { formUrl: "https://forms.example.org/f/relocation", items: [{ caseId: "c_017", status: "NEEDS_INFO", version: 8 }] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["formUrl"],
      properties: {
        formUrl: { type: "string", format: "uri" },
        cursor: { type: "string" },
      },
    },
    outputSchema: {
      type: "object",
      required: ["formUrl", "items"],
      properties: {
        formUrl: { type: "string" },
        items: { type: "array" },
        nextCursor: { type: "string" },
      },
    },
  },
  {
    name: "get_case",
    category: "core",
    description:
      "Read authorized fields, attachments, active correction instructions, and submitted receipts for a specific caseId. Omits webOnly fields. Read-only.",
    localizedDescriptions: {
      "zh-CN": "读取指定 caseId 的已授权字段、附件、补件要求与回执；自动省略 webOnly 字段。只读。",
      en: "Read authorized fields, attachments, correction instructions, and receipts for a caseId. Omits webOnly fields. Read-only.",
      ja: "指定された caseId の認可済み項目・添付・差し戻し・受領証を読み取ります（webOnly は除外）。",
      es: "Lee campos autorizados, adjuntos, subsanaciones y recibos de un caseId, omitiendo campos webOnly.",
    },
    requiredScopes: ["case.read"],
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["AUTH_REQUIRED", "CASE_NOT_FOUND", "CASE_NOT_AUTHORIZED", "INSUFFICIENT_SCOPE"],
    exampleInput: { caseId: "c_017", locale: "zh-CN" },
    exampleOutput: { locale: "zh-CN", case: { caseId: "c_017", status: "DRAFT", version: 1, fields: {}, attachments: [], receipts: [] } },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["locale", "case"],
      properties: {
        locale: LOCALE_SCHEMA,
        case: { type: "object" },
      },
    },
  },
  {
    name: "create_case",
    category: "core",
    description:
      "Create a new DRAFT case pinned to the specified formVersion. Call only when the applicant intends to start a new application. Side effect: creates a draft record.",
    localizedDescriptions: {
      "zh-CN": "按指定 formVersion 创建新的 DRAFT 草稿。仅在确认需要新申请时调用。有副作用（写草稿），支持 intentId 幂等。",
      en: "Create a new DRAFT case pinned to formVersion. Side effect: creates a draft record; idempotent per intentId.",
      ja: "指定の formVersion に紐づく新しい DRAFT 案件を作成します。副作用あり（intentId で冪等）。",
      es: "Crea un nuevo borrador DRAFT vinculado a formVersion. Tiene efecto secundario; idempotente con intentId.",
    },
    requiredScopes: ["case.write"],
    hasSideEffects: true,
    idempotent: false,
    recoverableErrorCodes: ["AUTH_REQUIRED", "INSUFFICIENT_SCOPE", "FORM_VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT", "SIMULATION_ONLY"],
    exampleInput: { formUrl: "https://forms.example.org/f/relocation", formVersion: 3, intentId: "create-reloc-01" },
    exampleOutput: { case: { caseId: "c_017", formVersion: 3, version: 1, status: "DRAFT" } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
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
    outputSchema: {
      type: "object",
      required: ["case"],
      properties: { case: { type: "object" } },
    },
  },
  {
    name: "patch_case",
    category: "core",
    description:
      "Partially update authorized non-attachment, non-webOnly fields on a DRAFT, NEEDS_INFO, or AWAITING_CONFIRMATION case. During NEEDS_INFO only correction.keys are editable. Side effect: mutates draft and increments case version.",
    localizedDescriptions: {
      "zh-CN": "局部更新已授权的非附件、非 webOnly 字段（支持重复组数组）；NEEDS_INFO 期间仅可改退回项；修改待确认草稿会立即使旧确认失效。",
      en: "Partially update authorized non-attachment, non-webOnly fields (including repeated group arrays). Editing invalidates any pending confirmation.",
      ja: "認可済みの非添付・非 webOnly 項目を部分更新します。差し戻し中は指定項目のみ更新可能で、既存確認は無効化されます。",
      es: "Actualiza parcialmente campos autorizados no adjuntos y no webOnly. Editar invalida cualquier confirmación pendiente.",
    },
    requiredScopes: ["case.write"],
    hasSideEffects: true,
    idempotent: false,
    recoverableErrorCodes: ["VERSION_CONFLICT", "FIELD_NOT_ALLOWED", "INVALID_CASE_STATUS", "INVALID_VALUE", "IDEMPOTENCY_CONFLICT"],
    exampleInput: { caseId: "c_017", version: 1, fields: { renterName: "林夏" } },
    exampleOutput: { case: { caseId: "c_017", version: 2, status: "DRAFT" } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version", "fields"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        fields: FIELDS_PATCH_SCHEMA,
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
    outputSchema: {
      type: "object",
      required: ["case"],
      properties: { case: { type: "object" } },
    },
  },
  {
    name: "upload_attachment",
    category: "core",
    description:
      "Upload or replace a single user-selected file for an authorized non-webOnly attachment field (flat key or group item key groupKey[index].childKey). Never accepts arbitrary remote URLs. Side effect: binds attachment and increments case version.",
    localizedDescriptions: {
      "zh-CN": "为用户选择的单个本地文件上传或替换附件（支持重复组条目路径 groupKey[index].childKey），严禁传入任意外部 URL。",
      en: "Upload or replace a single user-selected local file for an authorized attachment key (flat or groupKey[index].childKey). Remote URLs forbidden.",
      ja: "ユーザーが選択したローカルファイルを添付項目（繰り返しグループ内パス対応）にアップロードします。外部URLは禁止です。",
      es: "Sube o reemplaza un archivo local elegido por el usuario en un campo adjunto autorizado. Prohibidas las URL remotas.",
    },
    requiredScopes: ["case.write", "attachment.write"],
    hasSideEffects: true,
    idempotent: false,
    recoverableErrorCodes: [
      "VERSION_CONFLICT",
      "FIELD_NOT_ALLOWED",
      "UNSUPPORTED_MEDIA_TYPE",
      "ATTACHMENT_TOO_LARGE",
      "REMOTE_FILE_URL_FORBIDDEN",
      "FILE_STORAGE_UNAVAILABLE",
    ],
    exampleInput: {
      caseId: "c_017",
      version: 2,
      key: "signedProof",
      fileName: "proof-ZL-2846.pdf",
      mediaType: "application/pdf",
      contentBase64: "JVBERi0xLjQ=",
    },
    exampleOutput: { case: { caseId: "c_017", version: 3, attachments: [{ key: "signedProof", fileName: "proof-ZL-2846.pdf" }] } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version", "key", "fileName", "mediaType", "contentBase64"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        key: { type: "string", pattern: ATTACHMENT_KEY_PATTERN },
        fileName: { type: "string", minLength: 1, maxLength: 255 },
        mediaType: { type: "string", enum: ["application/pdf", "image/jpeg", "image/png"] },
        contentBase64: { type: "string", minLength: 1 },
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
    outputSchema: {
      type: "object",
      required: ["case"],
      properties: { case: { type: "object" } },
    },
  },
  {
    name: "precheck_case",
    category: "core",
    description:
      "Run server-side deterministic precheck against the case's locked formVersion. Does not increment case version. If passed=false, confirmation cannot be requested.",
    localizedDescriptions: {
      "zh-CN": "按申请锁定的 formVersion 执行服务端确定性预检，不增加 version；passed=false 时无法发起确认。",
      en: "Run server-side deterministic precheck against the locked formVersion. Does not increment case version.",
      ja: "案件の固定 formVersion に対しサーバー側事前チェックを実行します（version は増えません）。",
      es: "Ejecuta la verificación determinista del servidor contra la formVersion bloqueada sin incrementar version.",
    },
    requiredScopes: ["case.check"],
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["VERSION_CONFLICT", "INVALID_CASE_STATUS", "CASE_NOT_FOUND"],
    exampleInput: { caseId: "c_017", version: 4, locale: "zh-CN" },
    exampleOutput: { locale: "zh-CN", precheck: { precheckId: "pc_31", version: 4, passed: true, issues: [] } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        locale: LOCALE_SCHEMA,
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
    outputSchema: {
      type: "object",
      required: ["locale", "precheck"],
      properties: {
        locale: LOCALE_SCHEMA,
        precheck: { type: "object" },
      },
    },
  },
  {
    name: "request_confirmation",
    category: "core",
    description:
      "Create an applicant browser confirmation URL after a passing precheck. Transitions case to AWAITING_CONFIRMATION. Does NOT submit the case; only the applicant in their own browser session may approve and submit.",
    localizedDescriptions: {
      "zh-CN": "预检通过后生成本人浏览器确认链接（confirmationUrl），进入 AWAITING_CONFIRMATION；绝不代提交，须由本人在浏览器亲自确认。",
      en: "Create an applicant browser confirmation URL after a passing precheck. Does NOT submit; only the applicant in their browser can approve.",
      ja: "事前チェック通過後に本人確認URLを発行します。代理提出は行わず、本人のブラウザ確認が必須です。",
      es: "Genera la URL de confirmación en el navegador tras superar la verificación previa. Nunca envía en nombre del solicitante.",
    },
    requiredScopes: ["confirmation.request"],
    hasSideEffects: true,
    idempotent: false,
    recoverableErrorCodes: ["PRECHECK_REQUIRED", "VERSION_CONFLICT", "INVALID_CASE_STATUS", "SIMULATION_ONLY"],
    exampleInput: { caseId: "c_017", version: 5, precheckId: "pc_32" },
    exampleOutput: {
      confirmation: { caseId: "c_017", version: 6, status: "AWAITING_CONFIRMATION", confirmationUrl: "https://forms.example.org/confirm/cf_20" },
      applicantActionRequired: true,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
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
    outputSchema: {
      type: "object",
      required: ["confirmation", "applicantActionRequired"],
      properties: {
        confirmation: { type: "object" },
        applicantActionRequired: { type: "boolean", const: true },
        note: { type: "string" },
      },
    },
  },
] as const;

/**
 * 22 Extended G06 tools for Global Catalog, Multi-Resource Discovery, Form Understanding,
 * Isolated Simulation, Formal Drafts, Status/Receipts, and Repeated-Group Single-Item Correction.
 */
export const EXTENDED_MCP_TOOLS: readonly McpToolDefinition<ExtendedMcpToolName>[] = [
  {
    name: "search_forms",
    category: "catalog",
    description:
      "Search the public global form catalog, guides, downloadable blank templates, and practice simulations. Normalizes form codes (e.g., DS160 and DS-160). Read-only; zero side effects.",
    localizedDescriptions: {
      "zh-CN": "检索全球公开表单索引、指南、可下载空白模板与模拟演练（自动归一化 DS160/DS-160 等表号）。只读无副作用。",
      en: "Search the global public form catalog, guides, downloadable templates, and simulations with normalized code matching. Read-only.",
      ja: "世界の公開フォーム目録・ガイド・テンプレート・演習を検索します（DS160/DS-160正規化対応）。読み取り専用。",
      es: "Busca en el catálogo público global de formularios, guías, plantillas descargables y simulaciones. Solo lectura.",
    },
    requiredScopes: ["form.read"],
    allowAnonymous: true,
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["INVALID_INPUT"],
    exampleInput: { q: "DS160", country: "US", locale: "zh-CN" },
    exampleOutput: { items: [{ id: "us-ds160", code: "DS-160", kind: "simulation", officialAffiliation: false }] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        q: { type: "string", maxLength: 200 },
        country: { type: "string", maxLength: 16 },
        category: { type: "string", maxLength: 64 },
        lang: { type: "string", maxLength: 16 },
        kind: { type: "string", enum: ["form_page", "file_entry", "directory", "guide", "template", "simulation", "official_instance"] },
        year: { type: "integer", minimum: 1900, maximum: 2100 },
        downloadable: { type: "boolean" },
        simulatable: { type: "boolean" },
        cursor: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["items", "indexVersion", "untrustedDataNotice"],
      properties: {
        items: { type: "array" },
        nextCursor: { type: "string" },
        indexVersion: { type: "string" },
        untrustedDataNotice: { type: "string" },
      },
    },
  },
  {
    name: "discover_form",
    category: "discovery",
    description:
      "Discover capabilities and resource type for any ordinary HTTPS A2A Form URL across 8 resource types (public_index, guide, template_detail, downloadable_template, simulation, official_form, existing_case, correction_request). Zero write side effects; automatically surfaces pending correction requests when authenticated.",
    localizedDescriptions: {
      "zh-CN": "零副作用发现任意普通 HTTPS 链接所属的 8 类资源（公开索引/指南/模板详情/可下载模板/模拟练习/机构正式表/已有申请/待补件申请），已授权时自动优先发现待补件原单。",
      en: "Zero-side-effect discovery of any ordinary HTTPS A2A Form URL across all 8 resource types; prioritizes pending correction_request when authenticated.",
      ja: "通常の HTTPS リンクを 8 種類のリソースに副作用ゼロで判別します。認証済みなら差し戻し案件を優先検出します。",
      es: "Descubre sin efectos secundarios el tipo de recurso (8 tipos) de cualquier enlace HTTPS ordinario y prioriza subsanaciones pendientes si está autenticado.",
    },
    requiredScopes: ["form.read"],
    allowAnonymous: true,
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: [
      "HTTPS_REQUIRED",
      "UNVERIFIED_TENANT_ORIGIN",
      "SENSITIVE_QUERY_FORBIDDEN",
      "INVALID_RESOURCE_PATH",
      "AUTH_REQUIRED",
      "LICENSE_RESTRICTED",
    ],
    exampleInput: { url: "https://forms.example.org/f/relocation", locale: "zh-CN" },
    exampleOutput: { resourceType: "official_form", canonicalUrl: "https://forms.example.org/f/relocation", sideEffectsPerformed: 0 },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["url"],
      properties: {
        url: { type: "string", format: "uri", description: "Ordinary verified HTTPS link to discover." },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["extension", "resourceType", "canonicalUrl", "allowedActions", "forbiddenActions", "sideEffectsPerformed"],
      properties: {
        extension: { type: "object" },
        resourceType: { type: "string" },
        canonicalUrl: { type: "string" },
        allowedActions: { type: "array" },
        forbiddenActions: { type: "array" },
        sideEffectsPerformed: { type: "integer", const: 0 },
      },
    },
  },
  {
    name: "get_form_schema",
    category: "discovery",
    description:
      "Return the sanitized, machine-readable field schema (including repeated groups, visibility conditions, rules, webOnly and pasteAllowed flags) for a form URL, template ID, or simulation scenario. Read-only.",
    localizedDescriptions: {
      "zh-CN": "读取表单链接、模板或模拟场景的清洗后结构定义（字段、重复组、条件规则、webOnly/pasteAllowed 标记）。只读。",
      en: "Return sanitized field schema (fields, repeated groups, rules, webOnly/pasteAllowed flags) for a form URL, template, or simulation. Read-only.",
      ja: "フォームURL・テンプレート・演習のサニタイズ済みスキーマ定義を取得します。読み取り専用。",
      es: "Devuelve el esquema saneado del formulario, plantilla o simulación (incluyendo grupos repetidos y reglas). Solo lectura.",
    },
    requiredScopes: ["form.read"],
    allowAnonymous: true,
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["FORM_NOT_FOUND", "CATALOG_RESOURCE_NOT_FOUND", "AUTH_REQUIRED", "FORBIDDEN"],
    exampleInput: { formUrl: "https://forms.example.org/f/onboarding-official", locale: "zh-CN" },
    exampleOutput: { resourceType: "official_form", schema: { slug: "onboarding-official", fields: [] } },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        formUrl: { type: "string", format: "uri" },
        resourceId: { type: "string", minLength: 1, maxLength: 128 },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["resourceType", "schema", "untrustedDataNotice"],
      properties: {
        resourceType: { type: "string" },
        schema: { type: "object" },
        untrustedDataNotice: { type: "string" },
      },
    },
  },
  {
    name: "get_form_requirements",
    category: "discovery",
    description:
      "Summarize required fields, conditional requirements, required attachments (accepted media types, maxBytes, evidence kinds), auth requirements, and webOnly caveats. Read-only.",
    localizedDescriptions: {
      "zh-CN": "汇总必填字段、条件必填项、所需证明材料规格（格式、大小、可接受证据类型）、鉴权要求及 webOnly 说明。只读。",
      en: "Summarize required fields, conditional items, attachment specs, auth rules, and webOnly caveats. Read-only.",
      ja: "必須項目・条件付き項目・必要添付書類・認証要件・webOnly の注意点を要約します。読み取り専用。",
      es: "Resume campos obligatorios, requisitos condicionales, documentos requeridos, autenticación y avisos webOnly. Solo lectura.",
    },
    requiredScopes: ["form.read"],
    allowAnonymous: true,
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["FORM_NOT_FOUND", "CATALOG_RESOURCE_NOT_FOUND", "AUTH_REQUIRED"],
    exampleInput: { formUrl: "https://forms.example.org/f/relocation", locale: "zh-CN" },
    exampleOutput: { title: "安家补贴申请", requiredFields: [], requiredDocuments: [] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        formUrl: { type: "string", format: "uri" },
        resourceId: { type: "string", minLength: 1, maxLength: 128 },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["requiredFields", "requiredDocuments", "untrustedDataNotice"],
      properties: {
        requiredFields: { type: "array" },
        requiredDocuments: { type: "array" },
        untrustedDataNotice: { type: "string" },
      },
    },
  },
  {
    name: "explain_field",
    category: "discovery",
    description:
      "Explain a single field or repeated-group subpath (e.g., signedProof or employmentHistory[1].proof) including type, validation rules, accepted evidence, webOnly status, and safe filling guidance. Read-only.",
    localizedDescriptions: {
      "zh-CN": "解释单个字段或重复组子路径（如 employmentHistory[1].proof）的类型、规则、可接受证据、是否 webOnly 及合规填报建议。只读。",
      en: "Explain a single field or repeated-group subpath (e.g., employmentHistory[1].proof) with rules and safe guidance. Read-only.",
      ja: "単一項目または繰り返しグループ内パス（例: employmentHistory[1].proof）のルールと記入案内を説明します。",
      es: "Explica un campo o subruta de grupo repetido (p. ej. employmentHistory[1].proof) con reglas y guía segura.",
    },
    requiredScopes: ["form.read"],
    allowAnonymous: true,
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["FIELD_NOT_FOUND", "FORM_NOT_FOUND", "AUTH_REQUIRED"],
    exampleInput: { formUrl: "https://forms.example.org/f/onboarding-official", fieldPath: "employmentHistory[1].proof", locale: "zh-CN" },
    exampleOutput: { fieldPath: "employmentHistory[1].proof", type: "attachment", webOnly: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["fieldPath"],
      properties: {
        formUrl: { type: "string", format: "uri" },
        resourceId: { type: "string", minLength: 1, maxLength: 128 },
        fieldPath: { type: "string", minLength: 1, maxLength: 160 },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["fieldPath", "key", "label", "type", "webOnly", "guidance"],
      properties: {
        fieldPath: { type: "string" },
        key: { type: "string" },
        label: { type: "string" },
        type: { type: "string" },
        webOnly: { type: "boolean" },
        guidance: { type: "string" },
      },
    },
  },
  {
    name: "get_supported_actions",
    category: "discovery",
    description:
      "Return the exact intersection of allowed and forbidden actions for a URL under license, channel, and auth policies. Explicitly certifies canSubmitDirectlyViaAgent=false and canAutoContributeViaAgent=false. Read-only.",
    localizedDescriptions: {
      "zh-CN": "返回指定链接在许可、通道与授权交集下的允许动作和禁止动作，明确标注代理不可代提交、不可自动投稿。只读。",
      en: "Return exact allowed and forbidden actions for a URL under license, channel, and auth policies. Read-only.",
      ja: "指定URLの許可アクションと禁止アクション（代理提出不可・自動投稿不可）を返します。読み取り専用。",
      es: "Devuelve las acciones permitidas y prohibidas para una URL bajo las políticas de licencia, canal y autorización.",
    },
    requiredScopes: ["form.read"],
    allowAnonymous: true,
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["HTTPS_REQUIRED", "UNVERIFIED_TENANT_ORIGIN", "INVALID_RESOURCE_PATH"],
    exampleInput: { url: "https://forms.example.org/simulate/us-ds160", locale: "zh-CN" },
    exampleOutput: { resourceType: "simulation", canCreateOfficialDraft: false, canSimulate: true, canSubmitDirectlyViaAgent: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["url"],
      properties: {
        url: { type: "string", format: "uri" },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["resourceType", "allowedActions", "forbiddenActions", "canCreateOfficialDraft", "canSubmitDirectlyViaAgent"],
      properties: {
        resourceType: { type: "string" },
        allowedActions: { type: "array" },
        forbiddenActions: { type: "array" },
        canCreateOfficialDraft: { type: "boolean" },
        canSubmitDirectlyViaAgent: { type: "boolean", const: false },
      },
    },
  },
  {
    name: "start_simulation",
    category: "simulation",
    description:
      "Start an isolated practice simulation session (e.g., us-ds160, us-1040, cn-civil-loan, asset-interest-disclosure, onboarding, relocation). Strictly zero formal side effects; never creates official cases, receipts, or uploads.",
    localizedDescriptions: {
      "zh-CN": "开启独立隔离的模拟填报练习（支持 DS-160、IRS 1040、民间借贷、财产利益申报、入职、安家补贴等 13 场景），严格零正式副作用。",
      en: "Start an isolated practice simulation session (all 13 scenarios including DS-160, IRS 1040, CN Civil Loan, Asset Disclosure, Onboarding, Relocation). Zero formal side effects.",
      ja: "独立した模擬入力セッションを開始します（DS-160、1040、民事訴状、資産申告等）。正式な副作用はゼロです。",
      es: "Inicia una sesión de simulación aislada (13 escenarios). Cero efectos secundarios formales.",
    },
    requiredScopes: ["form.read"],
    allowAnonymous: true,
    hasSideEffects: false,
    idempotent: false,
    recoverableErrorCodes: ["SIMULATION_SCENARIO_NOT_FOUND", "SIMULATION_ONLY"],
    exampleInput: { scenarioId: "us-ds160", mode: "dual_agent", loadTypicalErrors: true, locale: "zh-CN" },
    exampleOutput: { session: { sessionId: "sim_0001", scenarioId: "us-ds160" }, formalSideEffectsCount: 0, executionMode: "deterministic-simulator" },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["scenarioId"],
      properties: {
        scenarioId: { type: "string", minLength: 1, maxLength: 80 },
        mode: { type: "string", enum: ["self_practice", "dual_agent"] },
        loadTypicalErrors: { type: "boolean" },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["session", "initialResult", "executionMode", "formalSideEffectsCount"],
      properties: {
        session: { type: "object" },
        initialResult: { type: "object" },
        executionMode: { type: "string", enum: ["deterministic-simulator", "live-llm"] },
        formalSideEffectsCount: { type: "integer", const: 0 },
      },
    },
  },
  {
    name: "validate_simulation",
    category: "simulation",
    description:
      "Apply synthetic practice values to a simulation session and run shared domain/intake validation rules. Returns only unresolved issues and preserves valid fields. Strictly rejects promotion to official submission (403 SIMULATION_ONLY).",
    localizedDescriptions: {
      "zh-CN": "在模拟会话中更新虚构练习答案并运行共用规则校验，仅追问未解决项并保留已通过字段；严禁转为正式提交（403 SIMULATION_ONLY）。",
      en: "Apply synthetic updates to a simulation session and validate with shared rules. Rejects any official escalation with 403 SIMULATION_ONLY.",
      ja: "模擬セッションに架空の値を反映して共通ルールで検証します。正式提出への昇格は 403 SIMULATION_ONLY で拒否されます。",
      es: "Aplica valores ficticios en la simulación y valida con reglas compartidas. Rechaza cualquier envío oficial con 403 SIMULATION_ONLY.",
    },
    requiredScopes: ["form.read"],
    allowAnonymous: true,
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["SIMULATION_SESSION_NOT_FOUND", "SIMULATION_CLEARED", "SIMULATION_ONLY"],
    exampleInput: { sessionId: "sim_0001", valuesPatch: { scheduleDepartureDate: "2026-06-12" }, locale: "zh-CN" },
    exampleOutput: { result: { passed: true, formalSideEffectsCount: 0 }, unresolvedPaths: [], formalSideEffectsCount: 0 },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["sessionId"],
      properties: {
        sessionId: { type: "string", minLength: 1, maxLength: 80 },
        valuesPatch: { type: "object" },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["session", "result", "unresolvedPaths", "preservedValidFields", "formalSideEffectsCount"],
      properties: {
        session: { type: "object" },
        result: { type: "object" },
        unresolvedPaths: { type: "array" },
        preservedValidFields: { type: "array" },
        formalSideEffectsCount: { type: "integer", const: 0 },
      },
    },
  },
  {
    name: "finish_simulation",
    category: "simulation",
    description:
      "Finish or clear a practice simulation session. Setting clearAnswers=true wipes all practice answers so zero synthetic data is retained. Always guarantees officialSubmissionCreated=false and formalSideEffectsCount=0.",
    localizedDescriptions: {
      "zh-CN": "结束或清空（clearAnswers=true）模拟练习会话；清空后不保留练习答案，始终保证零正式提交与零副作用。",
      en: "Finish or clear a practice simulation session (clearAnswers=true wipes synthetic answers). Always officialSubmissionCreated=false, formalSideEffectsCount=0.",
      ja: "模擬セッションを終了または消去します（clearAnswers=true で回答を完全消去）。正式提出は一切発生しません。",
      es: "Finaliza o limpia una sesión de simulación (clearAnswers=true borra respuestas). Siempre officialSubmissionCreated=false.",
    },
    requiredScopes: ["form.read"],
    allowAnonymous: true,
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["SIMULATION_SESSION_NOT_FOUND", "SIMULATION_ONLY"],
    exampleInput: { sessionId: "sim_0001", clearAnswers: true, locale: "zh-CN" },
    exampleOutput: { cleared: true, officialSubmissionCreated: false, formalSideEffectsCount: 0 },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["sessionId"],
      properties: {
        sessionId: { type: "string", minLength: 1, maxLength: 80 },
        clearAnswers: { type: "boolean" },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["session", "result", "cleared", "officialSubmissionCreated", "formalSideEffectsCount"],
      properties: {
        session: { type: "object" },
        result: { type: "object" },
        cleared: { type: "boolean" },
        officialSubmissionCreated: { type: "boolean", const: false },
        formalSideEffectsCount: { type: "integer", const: 0 },
      },
    },
  },
  {
    name: "create_draft",
    category: "draft",
    description:
      "Create a new formal DRAFT application on an authorized official_form URL. Strictly rejects simulation, public_index, guide, and template URLs with 403 SIMULATION_ONLY / LICENSE_RESTRICTED. Side effect: creates draft; idempotent per intentId.",
    localizedDescriptions: {
      "zh-CN": "在已授权的机构正式表单（official_form）上创建正式 DRAFT 草稿；对模拟练习或仅索引/模板链接硬性返回 403 SIMULATION_ONLY / LICENSE_RESTRICTED。",
      en: "Create a formal DRAFT on an authorized official_form URL. Rejects simulation/index/template URLs with 403. Idempotent per intentId.",
      ja: "認可済みの公式フォームURL上に正式下書きを作成します。模擬・索引リンクは 403 で拒否されます。",
      es: "Crea un borrador formal DRAFT en una URL official_form autorizada. Rechaza simulaciones o índices con 403.",
    },
    requiredScopes: ["case.write"],
    hasSideEffects: true,
    idempotent: false,
    recoverableErrorCodes: ["AUTH_REQUIRED", "INSUFFICIENT_SCOPE", "SIMULATION_ONLY", "LICENSE_RESTRICTED", "FORM_VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT"],
    exampleInput: { formUrl: "https://forms.example.org/f/relocation", formVersion: 3, intentId: "draft-01" },
    exampleOutput: { draft: { caseId: "c_017", status: "DRAFT", version: 1 } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["formUrl"],
      properties: {
        formUrl: { type: "string", format: "uri" },
        formVersion: { type: "integer", minimum: 1 },
        locale: LOCALE_SCHEMA,
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
    outputSchema: {
      type: "object",
      required: ["draft"],
      properties: { draft: { type: "object" } },
    },
  },
  {
    name: "get_draft",
    category: "draft",
    description:
      "Read an authorized draft or application record by caseId, omitting webOnly fields and unauthorized fields. Rejects simulation session IDs. Read-only.",
    localizedDescriptions: {
      "zh-CN": "按 caseId 读取已授权草稿或申请内容，自动剥离 webOnly 及未授权字段。只读。",
      en: "Read an authorized draft/case by caseId, stripping webOnly and unauthorized fields. Read-only.",
      ja: "caseId で認可済み下書きを取得します（webOnly・未認可項目は除外）。読み取り専用。",
      es: "Lee un borrador o solicitud autorizada por caseId omitiendo campos webOnly y no autorizados. Solo lectura.",
    },
    requiredScopes: ["case.read"],
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["AUTH_REQUIRED", "CASE_NOT_FOUND", "CASE_NOT_AUTHORIZED", "SIMULATION_ONLY"],
    exampleInput: { caseId: "c_017", locale: "zh-CN" },
    exampleOutput: { locale: "zh-CN", draft: { caseId: "c_017", status: "DRAFT", version: 2 } },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["locale", "draft"],
      properties: { locale: LOCALE_SCHEMA, draft: { type: "object" } },
    },
  },
  {
    name: "update_draft",
    category: "draft",
    description:
      "Partially update authorized non-attachment, non-webOnly fields (including repeated groups) on a draft or case. Automatically invalidates any pending confirmation. Rejects confirmed=true and manualReviewReason injection.",
    localizedDescriptions: {
      "zh-CN": "局部更新草稿字段（支持重复组），修改后立即使待确认链接失效；拒绝 webOnly、未授权字段及伪造确认参数。",
      en: "Partially update authorized fields on a draft/case. Immediately invalidates pending confirmations. Rejects webOnly and confirmation-forgery args.",
      ja: "下書きの認可済み項目を部分更新します。既存の本人確認リンクは即時無効化されます。",
      es: "Actualiza parcialmente campos autorizados de un borrador. Invalida de inmediato confirmaciones pendientes.",
    },
    requiredScopes: ["case.write"],
    hasSideEffects: true,
    idempotent: false,
    recoverableErrorCodes: ["VERSION_CONFLICT", "FIELD_NOT_ALLOWED", "INVALID_CASE_STATUS", "AGENT_CONFIRMATION_FORBIDDEN", "SIMULATION_ONLY"],
    exampleInput: { caseId: "c_017", version: 1, fields: { renterName: "林夏" } },
    exampleOutput: { draft: { caseId: "c_017", version: 2, status: "DRAFT" }, confirmationInvalidated: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version", "fields"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        fields: FIELDS_PATCH_SCHEMA,
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
    outputSchema: {
      type: "object",
      required: ["draft"],
      properties: { draft: { type: "object" }, confirmationInvalidated: { type: "boolean" } },
    },
  },
  {
    name: "validate_draft",
    category: "draft",
    description:
      "Run server-side precheck and Intake Agent structured review on a formal case without incrementing version. Highlights only unresolved paths while confirming preserved valid fields.",
    localizedDescriptions: {
      "zh-CN": "运行服务端确定性预检与收件助手结构化复核，不增加 version；仅突出未解决项并确认已正确资料保留。",
      en: "Run server-side precheck + Intake Agent structured review without incrementing version; highlights only unresolved paths.",
      ja: "サーバー側事前チェックと受付アシスタントの構造化検証を実行します（version 不変）。",
      es: "Ejecuta la verificación previa del servidor y la revisión del agente receptor sin incrementar version.",
    },
    requiredScopes: ["case.read", "case.check"],
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["VERSION_CONFLICT", "INVALID_CASE_STATUS", "CASE_NOT_FOUND", "SIMULATION_ONLY"],
    exampleInput: { caseId: "c_017", version: 4, locale: "zh-CN" },
    exampleOutput: { precheck: { precheckId: "pc_31", passed: true, issues: [] }, intakeReport: { passed: true, unresolvedPaths: [] } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        locale: LOCALE_SCHEMA,
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
    outputSchema: {
      type: "object",
      required: ["locale", "precheck", "intakeReport"],
      properties: {
        locale: LOCALE_SCHEMA,
        precheck: { type: "object" },
        intakeReport: { type: "object" },
      },
    },
  },
  {
    name: "list_missing_fields",
    category: "draft",
    description:
      "Inspect a case against its locked manifest and return ONLY currently missing non-attachment fields (plus webOnly browser guidance without exposing secret values). Read-only.",
    localizedDescriptions: {
      "zh-CN": "对照锁定表单定义，仅列出当前缺失的必填非附件字段（含 webOnly 网页填写提示，不泄露值）。只读。",
      en: "List ONLY currently missing required non-attachment fields against the locked manifest (without revealing webOnly values). Read-only.",
      ja: "固定定義に照らし、現在未入力の必須項目のみを列挙します（webOnly 値は非公開）。読み取り専用。",
      es: "Lista únicamente los campos obligatorios faltantes respecto a la definición bloqueada. Solo lectura.",
    },
    requiredScopes: ["case.read"],
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["AUTH_REQUIRED", "CASE_NOT_FOUND", "SIMULATION_ONLY"],
    exampleInput: { caseId: "c_017", locale: "zh-CN" },
    exampleOutput: { caseId: "c_017", missingFields: [], completedFields: ["renterName", "address"] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["caseId", "missingFields", "completedFields"],
      properties: {
        caseId: { type: "string" },
        missingFields: { type: "array" },
        completedFields: { type: "array" },
      },
    },
  },
  {
    name: "list_required_documents",
    category: "draft",
    description:
      "List required documents/attachments (including repeated-group item attachments), accepted media types, size limits, allowed evidence kinds, and upload status when caseId is provided. Read-only.",
    localizedDescriptions: {
      "zh-CN": "列出所需证明材料清单（含重复组子项附件）、支持格式、大小限制、可接受证据类型及当前上传状态。只读。",
      en: "List required attachments (including repeated-group item attachments), media types, size limits, and current upload status. Read-only.",
      ja: "必要な添付書類（繰り返しグループ内添付含む）、対応形式、サイズ上限、提出状況を一覧表示します。",
      es: "Lista los documentos requeridos (incluidos los de grupos repetidos), tipos aceptados, límites y estado de carga.",
    },
    requiredScopes: ["form.read"],
    allowAnonymous: true,
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["FORM_NOT_FOUND", "CASE_NOT_FOUND", "AUTH_REQUIRED"],
    exampleInput: { caseId: "c_017", locale: "zh-CN" },
    exampleOutput: { requiredDocuments: [{ key: "signedProof", uploaded: false, acceptedMediaTypes: ["application/pdf"] }] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        formUrl: { type: "string", format: "uri" },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["requiredDocuments"],
      properties: { requiredDocuments: { type: "array" } },
    },
  },
  {
    name: "prepare_attachment",
    category: "draft",
    description:
      "Validate and upload a single user-selected local file to an authorized non-webOnly attachment key (flat or groupKey[index].childKey). Never accepts remote URLs; invalidates pending confirmations. Strictly blocked on simulations (403 SIMULATION_ONLY).",
    localizedDescriptions: {
      "zh-CN": "校验并上传单个用户本地选择的文件到授权附件路径（支持重复组条目如 employmentHistory[1].proof），严禁外部 URL，禁止在模拟会话调用。",
      en: "Validate and attach a user-selected local file to an authorized attachment key (flat or groupKey[index].childKey). Remote URLs & simulations blocked.",
      ja: "ユーザーが選んだローカルファイルを検証・添付します（グループ内パス対応）。外部URL・模擬セッションは禁止。",
      es: "Valida y adjunta un archivo local elegido por el usuario en un campo autorizado. Prohibido en simulaciones y URLs remotas.",
    },
    requiredScopes: ["case.write", "attachment.write"],
    hasSideEffects: true,
    idempotent: false,
    recoverableErrorCodes: [
      "VERSION_CONFLICT",
      "FIELD_NOT_ALLOWED",
      "UNSUPPORTED_MEDIA_TYPE",
      "ATTACHMENT_TOO_LARGE",
      "REMOTE_FILE_URL_FORBIDDEN",
      "SIMULATION_ONLY",
    ],
    exampleInput: {
      caseId: "c_017",
      version: 2,
      key: "employmentHistory[1].proof",
      fileName: "proof-emp2.pdf",
      mediaType: "application/pdf",
      contentBase64: "JVBERi0xLjQ=",
    },
    exampleOutput: { draft: { caseId: "c_017", version: 3 } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version", "key", "fileName", "mediaType", "contentBase64"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        key: { type: "string", pattern: ATTACHMENT_KEY_PATTERN },
        fileName: { type: "string", minLength: 1, maxLength: 255 },
        mediaType: { type: "string", enum: ["application/pdf", "image/jpeg", "image/png"] },
        contentBase64: { type: "string", minLength: 1 },
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
    outputSchema: {
      type: "object",
      required: ["draft"],
      properties: { draft: { type: "object" } },
    },
  },
  {
    name: "get_confirmation_url",
    category: "draft",
    description:
      "Request a time-limited applicant browser confirmation URL after a passing precheck. NEVER submits on behalf of the applicant and rejects any confirmed=true or autoApprove flag.",
    localizedDescriptions: {
      "zh-CN": "在预检通过后获取限时本人浏览器确认链接（confirmationUrl）；绝不代提交，并拒绝任何 confirmed=true 伪造参数。",
      en: "Request a time-limited browser confirmation URL after passing precheck. Never submits; rejects confirmed=true.",
      ja: "事前チェック通過後に期限付き本人確認URLを取得します。代理提出や confirmed=true の注入は拒否されます。",
      es: "Solicita una URL temporal de confirmación en el navegador tras la verificación previa. Nunca envía ni acepta confirmed=true.",
    },
    requiredScopes: ["confirmation.request"],
    hasSideEffects: true,
    idempotent: false,
    recoverableErrorCodes: ["PRECHECK_REQUIRED", "VERSION_CONFLICT", "INVALID_CASE_STATUS", "AGENT_CONFIRMATION_FORBIDDEN", "SIMULATION_ONLY"],
    exampleInput: { caseId: "c_017", version: 5, precheckId: "pc_32", locale: "zh-CN" },
    exampleOutput: {
      confirmation: { caseId: "c_017", version: 6, status: "AWAITING_CONFIRMATION", confirmationUrl: "https://forms.example.org/confirm/cf_20" },
      applicantActionRequired: true,
      submitted: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version", "precheckId"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        precheckId: { type: "string", minLength: 1, maxLength: 128 },
        locale: LOCALE_SCHEMA,
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
    outputSchema: {
      type: "object",
      required: ["confirmation", "applicantActionRequired", "submitted"],
      properties: {
        confirmation: { type: "object" },
        applicantActionRequired: { type: "boolean", const: true },
        submitted: { type: "boolean", const: false },
        note: { type: "string" },
      },
    },
  },
  {
    name: "get_application_status",
    category: "status",
    description:
      "Read current application status, version, receipt count, pending confirmation state, and active correction flag. Clearly distinguishes ACCEPTED (materials complete) from business approval. Read-only.",
    localizedDescriptions: {
      "zh-CN": "查询申请当前状态、版本号、回执数、待确认与待补件标记，并明确区分材料收齐（ACCEPTED）与业务审批通过。只读。",
      en: "Read current application status, version, receipt count, and active correction flag. Distinguishes ACCEPTED (materials received) from approval. Read-only.",
      ja: "申請の現在ステータス・バージョン・受領証件数・差し戻し状態を確認します（ACCEPTED は書類受領完了であり給付承認ではありません）。",
      es: "Consulta el estado actual, versión, número de recibos y subsanaciones pendientes. Distingue ACCEPTED de aprobación final.",
    },
    requiredScopes: ["case.read"],
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["AUTH_REQUIRED", "CASE_NOT_FOUND", "CASE_NOT_AUTHORIZED"],
    exampleInput: { caseId: "c_017", locale: "zh-CN" },
    exampleOutput: { caseId: "c_017", status: "SUBMITTED", version: 7, receiptCount: 1, hasActiveCorrection: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["caseId", "status", "version", "receiptCount", "hasActiveCorrection", "statusExplanation"],
      properties: {
        caseId: { type: "string" },
        status: { type: "string" },
        version: { type: "integer" },
        receiptCount: { type: "integer" },
        hasActiveCorrection: { type: "boolean" },
        statusExplanation: { type: "string" },
      },
    },
  },
  {
    name: "get_receipt",
    category: "status",
    description:
      "Retrieve immutable submission receipts for an authorized caseId (supporting continuous multi-receipt traceability after single-item corrections). Never fabricates a receipt before browser confirmation. Read-only.",
    localizedDescriptions: {
      "zh-CN": "查询指定申请的不可变正式回执列表（支持补件后多份连续回执追溯）；未由本人确认前绝不伪造回执。只读。",
      en: "Retrieve immutable submission receipts for a caseId (tracing initial and correction resubmission receipts). Read-only.",
      ja: "認可済み案件の不変受領証一覧を取得します（補完再提出後の複数受領証を追跡可能）。読み取り専用。",
      es: "Obtiene los recibos inmutables de presentación de un caseId (incluyendo recibos continuos tras subsanación). Solo lectura.",
    },
    requiredScopes: ["case.read"],
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["AUTH_REQUIRED", "CASE_NOT_FOUND", "RECEIPT_NOT_FOUND"],
    exampleInput: { caseId: "c_017" },
    exampleOutput: { caseId: "c_017", receiptCount: 2, receipts: [{ receiptId: "receipt_017_01" }, { receiptId: "receipt_017_02" }] },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        receiptId: { type: "string", minLength: 1, maxLength: 128 },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["caseId", "receiptCount", "receipts"],
      properties: {
        caseId: { type: "string" },
        receiptCount: { type: "integer" },
        receipts: { type: "array" },
        latestReceipt: { type: ["object", "null"] },
      },
    },
  },
  {
    name: "get_correction_request",
    category: "correction",
    description:
      "Read active single-item correction instructions on a NEEDS_INFO case, including returned paths (flat or repeated-group subpaths like employmentHistory[1].proof), per-path explanations, and preserved valid fields. Read-only.",
    localizedDescriptions: {
      "zh-CN": "查询 NEEDS_INFO 申请的单项补件要求，列出退回路径（含重复组子项如 employmentHistory[1].proof）、逐项解释及已保留的正确资料。只读。",
      en: "Read active correction instructions on a NEEDS_INFO case, including repeated-group subpaths, per-item explanations, and preserved valid fields. Read-only.",
      ja: "NEEDS_INFO 案件の単項目差し戻し要求（繰り返しグループ内パス含む）と保持される正常項目を読み取ります。",
      es: "Lee las instrucciones de subsanación activa en un caso NEEDS_INFO, incluyendo subrutas de grupos repetidos y campos preservados.",
    },
    requiredScopes: ["case.read"],
    hasSideEffects: false,
    idempotent: true,
    recoverableErrorCodes: ["AUTH_REQUIRED", "CASE_NOT_FOUND", "NO_ACTIVE_CORRECTION"],
    exampleInput: { caseId: "c_017", locale: "zh-CN" },
    exampleOutput: {
      caseId: "c_017",
      correctionId: "cor_1",
      allowedFieldPaths: ["employmentHistory[1].proof"],
      preservedFields: ["applicantName", "startDate"],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        locale: LOCALE_SCHEMA,
      },
    },
    outputSchema: {
      type: "object",
      required: ["caseId", "version", "correctionId", "allowedFieldPaths", "reason", "itemExplanations", "preservedFields"],
      properties: {
        caseId: { type: "string" },
        version: { type: "integer" },
        correctionId: { type: "string" },
        allowedFieldPaths: { type: "array" },
        reason: { type: "string" },
        itemExplanations: { type: "array" },
        preservedFields: { type: "array" },
      },
    },
  },
  {
    name: "update_correction",
    category: "correction",
    description:
      "Update ONLY returned field paths or attachments listed in correction.keys on a NEEDS_INFO case (supports repeated-group subpaths like employmentHistory[1].proof or employmentHistory[1].employer). Rejects any modification outside correction.keys with 403 FIELD_NOT_ALLOWED.",
    localizedDescriptions: {
      "zh-CN": "在 NEEDS_INFO 状态下仅修改退回清单中的字段或附件（支持重复组路径如 employmentHistory[1].proof），越界修改任意未退回字段一律返回 403 FIELD_NOT_ALLOWED。",
      en: "Update ONLY returned paths in correction.keys on a NEEDS_INFO case (including repeated-group subpaths). Rejects any other field with 403 FIELD_NOT_ALLOWED.",
      ja: "NEEDS_INFO 案件で差し戻し対象パスのみを更新します（対象外は 403 FIELD_NOT_ALLOWED）。",
      es: "Actualiza únicamente las rutas devueltas en correction.keys de un caso NEEDS_INFO; cualquier otro campo devuelve 403 FIELD_NOT_ALLOWED.",
    },
    requiredScopes: ["case.write"],
    hasSideEffects: true,
    idempotent: false,
    recoverableErrorCodes: ["INVALID_STATE", "FIELD_NOT_ALLOWED", "VERSION_CONFLICT", "UNSUPPORTED_MEDIA_TYPE", "ATTACHMENT_TOO_LARGE"],
    exampleInput: {
      caseId: "c_017",
      version: 8,
      attachment: {
        key: "employmentHistory[1].proof",
        fileName: "proof-emp2-clear.pdf",
        mediaType: "application/pdf",
        contentBase64: "JVBERi0xLjQ=",
      },
    },
    exampleOutput: { case: { caseId: "c_017", version: 9, status: "NEEDS_INFO" }, updatedPaths: ["employmentHistory[1].proof"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        fields: FIELDS_PATCH_SCHEMA,
        attachment: {
          type: "object",
          additionalProperties: false,
          required: ["key", "fileName", "mediaType", "contentBase64"],
          properties: {
            key: { type: "string", pattern: ATTACHMENT_KEY_PATTERN },
            fileName: { type: "string", minLength: 1, maxLength: 255 },
            mediaType: { type: "string", enum: ["application/pdf", "image/jpeg", "image/png"] },
            contentBase64: { type: "string", minLength: 1 },
          },
        },
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
    outputSchema: {
      type: "object",
      required: ["case", "updatedPaths"],
      properties: {
        case: { type: "object" },
        updatedPaths: { type: "array" },
      },
    },
  },
  {
    name: "request_resubmission",
    category: "correction",
    description:
      "Validate a corrected NEEDS_INFO case and request a SECOND applicant browser confirmation URL on the same caseId. Does NOT submit directly; after the applicant approves in their browser, a second continuous receipt is recorded on the same caseId.",
    localizedDescriptions: {
      "zh-CN": "校验已完成单项补件的 NEEDS_INFO 申请，并在同一 caseId 上申请二次本人浏览器确认链接；绝不代提交，由本人在浏览器二次确认后产生第二份连续回执。",
      en: "Validate a corrected NEEDS_INFO case and request a second browser confirmation URL on the same caseId. Never submits directly.",
      ja: "補完済みの NEEDS_INFO 案件を検証し、同一 caseId で2回目の本人確認URLを発行します。代理提出は行いません。",
      es: "Valida un caso NEEDS_INFO subsanado y solicita una segunda URL de confirmación en el navegador para el mismo caseId. Nunca envía directamente.",
    },
    requiredScopes: ["case.check", "confirmation.request"],
    hasSideEffects: true,
    idempotent: false,
    recoverableErrorCodes: ["INVALID_STATE", "PRECHECK_REQUIRED", "VERSION_CONFLICT", "AGENT_CONFIRMATION_FORBIDDEN"],
    exampleInput: { caseId: "c_017", version: 9, locale: "zh-CN" },
    exampleOutput: {
      caseId: "c_017",
      precheck: { passed: true },
      confirmation: { status: "AWAITING_CONFIRMATION", confirmationUrl: "https://forms.example.org/confirm/cf_21" },
      applicantActionRequired: true,
      submitted: false,
      resubmissionRound: 2,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["caseId", "version"],
      properties: {
        caseId: { type: "string", minLength: 1, maxLength: 128 },
        version: { type: "integer", minimum: 1 },
        precheckId: { type: "string", minLength: 1, maxLength: 128 },
        locale: LOCALE_SCHEMA,
        intentId: { type: "string", minLength: 1, maxLength: 128 },
      },
    },
    outputSchema: {
      type: "object",
      required: ["caseId", "precheck", "confirmation", "applicantActionRequired", "submitted", "resubmissionRound"],
      properties: {
        caseId: { type: "string" },
        precheck: { type: "object" },
        confirmation: { type: "object" },
        applicantActionRequired: { type: "boolean", const: true },
        submitted: { type: "boolean", const: false },
        resubmissionRound: { type: "integer" },
      },
    },
  },
] as const;

/** Backward-compatible export preserving the exact 8 v0.1 contract tools. */
export const MCP_TOOLS: readonly McpToolDefinition<CoreMcpToolName>[] = CORE_MCP_TOOLS;

/** Full 30-tool G06 registry (8 core + 22 extended). */
export const ALL_MCP_TOOLS: readonly McpToolDefinition<McpToolName>[] = [
  ...CORE_MCP_TOOLS,
  ...EXTENDED_MCP_TOOLS,
];

export const MCP_TOOL_MAP = new Map<string, McpToolDefinition<CoreMcpToolName>>(
  CORE_MCP_TOOLS.map((t) => [t.name, t]),
);

export const ALL_MCP_TOOL_MAP = new Map<string, McpToolDefinition<McpToolName>>(
  ALL_MCP_TOOLS.map((t) => [t.name, t]),
);

/**
 * Operations that MUST NEVER be exposed or executed by any AI agent.
 */
export const FORBIDDEN_CONFIRMATION_OPERATIONS = new Set([
  "approveAndSubmit",
  "approve_and_submit",
  "approve_confirmation",
  "confirm_and_submit",
  "submit_case",
  "submit_application",
  "final_submit",
  "complete_submission",
  "sign_and_submit",
  "requestCorrection",
  "request_correction",
  "acceptCase",
  "accept_case",
  "withdrawCase",
  "withdraw_case",
]);

export const FORBIDDEN_CONTRIBUTION_OPERATIONS = new Set([
  "submit_contribution",
  "create_contribution",
  "publish_template",
  "publish_contribution",
  "auto_contribute",
  "upload_contribution",
]);

export const FORBIDDEN_SIMULATION_ESCALATION_OPERATIONS = new Set([
  "escalate_simulation",
  "convert_simulation_to_case",
  "submit_simulation",
  "submit_official_from_simulation",
  "promote_simulation",
]);

export const FORBIDDEN_AGENT_OPERATIONS = new Set([
  ...FORBIDDEN_CONFIRMATION_OPERATIONS,
  ...FORBIDDEN_CONTRIBUTION_OPERATIONS,
  ...FORBIDDEN_SIMULATION_ESCALATION_OPERATIONS,
]);
