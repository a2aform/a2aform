// Multi-Resource Zero-Side-Effect HTTPS Link Discovery & Form Understanding Helpers (G06).
// Classifies any ordinary HTTPS URL into the 8 required resource types:
//   public_index | guide | template_detail | downloadable_template |
//   simulation | official_form | existing_case | correction_request
// Guarantees: zero business writes, no private data leakage to anonymous callers,
// explicit a2a-form v1.0 namespace, untrusted data sanitization, and web fallback with copyable prompts.

import type { CatalogResourceItem, FormDefinitionSpec } from "../../../../packages/contracts/src/catalog.ts";
import {
  A2A_FORM_EXTENSION_NAMESPACE,
  A2A_FORM_EXTENSION_VERSION,
  AgentError,
  buildCopyablePrompt,
  buildWebFallback,
  pickLocalizedText,
  type AgentCaseService,
  type AgentCatalogService,
  type AgentPrincipalContext,
  type AgentSimulationService,
  type CaseSummary,
  type DiscoveryResourceType,
  type FieldDef,
  type FieldExplanation,
  type FormRequirementsSummary,
  type LinkDiscoveryDocument,
  type Locale,
  type Manifest,
  type SupportedActionsSummary,
  type UntrustedContentWarning,
  type VerifiedDomainRegistry,
} from "./contracts.ts";
import { resolveResourceUrl } from "./domain-resolver.ts";
import {
  sanitizeCatalogItemsForAgent,
  sanitizeCorrectionForAgent,
  sanitizeDefinitionSpecForAgent,
  sanitizeManifestForAgent,
  sanitizeUntrustedText,
  UNTRUSTED_DATA_NOTICE,
} from "./prompt-safety.ts";

const STANDARD_FORBIDDEN_AGENT_ACTIONS = [
  "approveAndSubmit",
  "auto_submit",
  "auto_contribute",
  "escalate_simulation_to_official",
  "read_or_write_webOnly_fields",
];

function catalogItemToResourceType(item: CatalogResourceItem, requestedRoute?: string): DiscoveryResourceType {
  if (requestedRoute === "downloadable_template") return "downloadable_template";
  if (requestedRoute === "guide") return "guide";
  if (requestedRoute === "template_detail") return "template_detail";

  if (item.kind === "guide") return "guide";
  if (item.kind === "simulation") return "simulation";
  if (item.kind === "template") {
    return item.allowedActions.includes("download_blank") ? "downloadable_template" : "template_detail";
  }
  return "public_index";
}

function allowedAgentActionsForResource(
  resourceType: DiscoveryResourceType,
  item?: CatalogResourceItem | null,
  isAuthenticated = false,
): string[] {
  switch (resourceType) {
    case "public_index":
      return ["discover_form", "search_forms", "get_supported_actions", "view_source"];
    case "guide":
      return ["discover_form", "get_form_requirements", "get_supported_actions", "view_source"];
    case "template_detail":
      return ["discover_form", "get_form_schema", "get_form_requirements", "explain_field", "get_supported_actions"];
    case "downloadable_template":
      return [
        "discover_form",
        "get_form_schema",
        "get_form_requirements",
        "explain_field",
        "get_supported_actions",
        ...(item?.allowedActions.includes("simulate") ? ["start_simulation"] : []),
        "download_blank_via_web_or_api",
      ];
    case "simulation":
      return [
        "discover_form",
        "get_form_schema",
        "get_form_requirements",
        "explain_field",
        "get_supported_actions",
        "start_simulation",
        "validate_simulation",
        "finish_simulation",
      ];
    case "official_form":
      return isAuthenticated
        ? [
            "discover_form",
            "get_form",
            "get_form_schema",
            "get_form_requirements",
            "explain_field",
            "get_supported_actions",
            "list_my_cases",
            "create_draft",
            "update_draft",
            "validate_draft",
            "prepare_attachment",
            "get_confirmation_url",
          ]
        : [
            "discover_form",
            "get_form",
            "get_form_schema",
            "get_form_requirements",
            "explain_field",
            "get_supported_actions",
            "authorize_oauth_to_prepare",
          ];
    case "existing_case":
      return [
        "discover_form",
        "get_case",
        "get_draft",
        "update_draft",
        "validate_draft",
        "list_missing_fields",
        "list_required_documents",
        "prepare_attachment",
        "get_confirmation_url",
        "get_application_status",
        "get_receipt",
      ];
    case "correction_request":
      return [
        "discover_form",
        "get_case",
        "get_correction_request",
        "explain_field",
        "update_correction",
        "validate_draft",
        "request_resubmission",
        "get_application_status",
        "get_receipt",
      ];
  }
}

export async function discoverResource(params: {
  url: string;
  locale: Locale;
  domains: VerifiedDomainRegistry;
  cases: AgentCaseService;
  catalog: AgentCatalogService;
  simulations: AgentSimulationService;
  ctx?: AgentPrincipalContext;
  requestId?: string;
}): Promise<LinkDiscoveryDocument> {
  const requestId = params.requestId ?? params.ctx?.requestId ?? "req_discover";
  const resolved = resolveResourceUrl(params.url, params.domains, requestId);
  const { tenant, origin, canonicalUrl } = resolved;
  const warnings: UntrustedContentWarning[] = [];

  const protocols: LinkDiscoveryDocument["protocols"] = {
    mcp: {
      enabled: tenant.mcpEnabled && tenant.authConfigured,
      endpoint: `${origin}/mcp`,
      protocolVersions: ["2025-06-18", "2025-03-26"],
    },
    a2a: {
      enabled: tenant.a2aEnabled && tenant.authConfigured,
      endpoint: `${origin}/a2a`,
      agentCardUrl: `${origin}/.well-known/agent-card.json`,
      protocolVersion: "1.0.1",
    },
    oauthProtectedResource: `${origin}/.well-known/oauth-protected-resource`,
  };

  // 1. Public index root (/catalog)
  if (resolved.routeKind === "public_index") {
    const title =
      params.locale === "zh-CN" ? "A2A Form 全球公开表单索引" : "A2A Form Global Public Form Index";
    return {
      extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
      resourceType: "public_index",
      canonicalUrl,
      origin,
      title,
      description:
        params.locale === "zh-CN"
          ? "仅提供公开索引检索与模板浏览，不接受任何正式提交。"
          : "Public form discovery index only; does not accept official submissions.",
      officialAffiliation: false,
      allowedActions: allowedAgentActionsForResource("public_index"),
      forbiddenActions: [...STANDARD_FORBIDDEN_AGENT_ACTIONS, "create_draft", "official_intake"],
      protocols,
      authRequired: false,
      webFallback: {
        mode: "web_fallback",
        formUrl: canonicalUrl,
        reason: "PUBLIC_INDEX_NAVIGATION",
        message:
          params.locale === "zh-CN"
            ? "可在浏览器打开公开目录检索或下载许可模板。"
            : "Open the public catalog in your browser to browse or download licensed templates.",
        pasteAllowedFields: [],
        copyablePrompt: buildCopyablePrompt(canonicalUrl, "public_index", params.locale, title),
      },
      untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
      securityWarnings: warnings,
      sideEffectsPerformed: 0,
    };
  }

  // 2. Simulation practice (/simulate/{scenarioId})
  if (resolved.routeKind === "simulation" && resolved.resourceId) {
    const scenario = await params.simulations.getScenario(resolved.resourceId);
    if (!scenario) {
      throw new AgentError(404, "SIMULATION_SCENARIO_NOT_FOUND", `Simulation scenario not found: ${resolved.resourceId}`, requestId);
    }
    const cleanDef = sanitizeDefinitionSpecForAgent(scenario.definition);
    warnings.push(...cleanDef.warnings);
    const title = sanitizeUntrustedText(pickLocalizedText(scenario.title, params.locale, scenario.scenarioId)).sanitized;
    const item = await params.catalog.getCatalogItem(scenario.scenarioId);

    return {
      extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
      resourceType: "simulation",
      canonicalUrl,
      origin,
      resourceId: scenario.scenarioId,
      title,
      description: pickLocalizedText(scenario.officialDisclaimer, params.locale),
      publisher: item?.publisher ?? "A2A Form Simulation Practice",
      officialAffiliation: false,
      sourceUrl: scenario.sourceUrl,
      license: item?.license,
      entryKind: "simulation",
      allowedActions: allowedAgentActionsForResource("simulation", item),
      forbiddenActions: [
        ...STANDARD_FORBIDDEN_AGENT_ACTIONS,
        "create_draft",
        "create_case",
        "upload_official_attachment",
        "request_confirmation",
        "official_intake",
      ],
      protocols,
      authRequired: false,
      webFallback: {
        mode: "web_fallback",
        formUrl: canonicalUrl,
        reason: "SIMULATION_PRACTICE_ONLY",
        message:
          params.locale === "zh-CN"
            ? "本链接为模拟练习页面，仅使用虚构资料，不会产生正式申请或提交。"
            : "This link is a practice simulation only; it uses fictional data and never submits officially.",
        pasteAllowedFields: [],
        copyablePrompt: buildCopyablePrompt(canonicalUrl, "simulation", params.locale, title),
      },
      untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
      securityWarnings: warnings,
      sideEffectsPerformed: 0,
    };
  }

  // 3. Catalog item / guide / template_detail / downloadable_template
  if (
    (resolved.routeKind === "catalog_item" ||
      resolved.routeKind === "guide" ||
      resolved.routeKind === "template_detail" ||
      resolved.routeKind === "downloadable_template") &&
    resolved.resourceId
  ) {
    const rawItem = await params.catalog.getCatalogItem(resolved.resourceId);
    if (!rawItem) {
      throw new AgentError(404, "CATALOG_RESOURCE_NOT_FOUND", `Catalog resource not found: ${resolved.resourceId}`, requestId);
    }
    const { items: cleanItems, warnings: catWarnings } = sanitizeCatalogItemsForAgent([rawItem]);
    warnings.push(...catWarnings);
    const item = cleanItems[0]!;
    const resourceType = catalogItemToResourceType(item, resolved.routeKind);
    const title = pickLocalizedText(item.localizedTitles, params.locale, item.title);

    if (resourceType === "downloadable_template" && !item.allowedActions.includes("download_blank")) {
      throw new AgentError(
        403,
        "LICENSE_RESTRICTED",
        "This catalog entry is index-only and cannot be redistributed as a downloadable template.",
        requestId,
      );
    }

    return {
      extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
      resourceType,
      canonicalUrl,
      origin,
      resourceId: item.id,
      title,
      publisher: item.publisher,
      officialAffiliation: false,
      sourceUrl: item.sourceUrl,
      license: item.license,
      entryKind: item.kind,
      allowedActions: allowedAgentActionsForResource(resourceType, item),
      forbiddenActions: [
        ...STANDARD_FORBIDDEN_AGENT_ACTIONS,
        "create_draft",
        "create_case",
        "request_confirmation",
        "official_intake",
      ],
      protocols,
      authRequired: false,
      webFallback: {
        mode: "web_fallback",
        formUrl: canonicalUrl,
        reason: `RESOURCE_${resourceType.toUpperCase()}`,
        message:
          params.locale === "zh-CN"
            ? "可在浏览器查看完整出处、许可说明或下载许可空白模板。"
            : "Open this page in your browser to view source attribution, license terms, or download the blank template.",
        pasteAllowedFields: [],
        copyablePrompt: buildCopyablePrompt(canonicalUrl, resourceType, params.locale, title),
      },
      untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
      securityWarnings: warnings,
      sideEffectsPerformed: 0,
    };
  }

  // 4. Direct case link (/cases/{caseId}) — NEVER accessible anonymously!
  if (resolved.routeKind === "existing_case" && resolved.caseId) {
    if (!params.ctx || !params.ctx.principalId) {
      throw new AgentError(
        401,
        "AUTH_REQUIRED",
        "Knowing a case URL does not grant access. Authenticate with a valid delegated OAuth grant.",
        requestId,
      );
    }
    const { record } = await params.cases.getCase(params.ctx, resolved.caseId, params.locale);
    const isCorrection = record.status === "NEEDS_INFO" && Boolean(record.correction);
    const resourceType: DiscoveryResourceType = isCorrection ? "correction_request" : "existing_case";
    let activeCorrection: LinkDiscoveryDocument["activeCorrection"];
    if (isCorrection && record.correction) {
      const cleanCor = sanitizeCorrectionForAgent(record.correction);
      warnings.push(...cleanCor.warnings);
      activeCorrection = {
        caseId: record.caseId,
        version: record.version,
        correctionId: cleanCor.correction.correctionId,
        allowedFieldPaths: [...cleanCor.correction.keys],
        reason: cleanCor.correction.reason,
      };
    }

    return {
      extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
      resourceType,
      canonicalUrl,
      origin,
      resourceId: record.caseId,
      title:
        params.locale === "zh-CN"
          ? isCorrection
            ? `待补件申请 (${record.caseId})`
            : `已有申请 (${record.caseId})`
          : isCorrection
            ? `Pending Correction (${record.caseId})`
            : `Existing Application (${record.caseId})`,
      officialAffiliation: true,
      allowedActions: allowedAgentActionsForResource(resourceType, null, true),
      forbiddenActions: [...STANDARD_FORBIDDEN_AGENT_ACTIONS],
      protocols,
      authRequired: true,
      resumableCases: [
        {
          caseId: record.caseId,
          formVersion: record.formVersion,
          version: record.version,
          status: record.status,
          updatedAt: record.updatedAt,
        },
      ],
      ...(activeCorrection ? { activeCorrection } : {}),
      webFallback: buildWebFallback(canonicalUrl, "CASE_WEB_HANDOFF", params.locale, undefined, resourceType),
      untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
      securityWarnings: warnings,
      sideEffectsPerformed: 0,
    };
  }

  // 5. Official form URL (/f/{slug})
  const slug = resolved.slug!;
  const anonCtx: AgentPrincipalContext = params.ctx ?? {
    tenantId: tenant.tenantId,
    origin,
    principalId: null,
    channel: "mcp",
    clientId: null,
    grantId: null,
    scopes: [],
    allowedFormSlugs: [],
    locale: params.locale,
    requestId,
  };

  const { manifest: rawManifest, isPrivate } = await params.cases.getManifest(anonCtx, slug, params.locale);
  const { manifest, warnings: manifestWarnings } = sanitizeManifestForAgent(rawManifest);
  warnings.push(...manifestWarnings);

  const isAuthenticated = Boolean(params.ctx?.principalId);
  let resourceType: DiscoveryResourceType = "official_form";
  let resumableCases: CaseSummary[] | undefined;
  let activeCorrection: LinkDiscoveryDocument["activeCorrection"];

  // Cross-session resume: ONLY when authenticated + authorized with case.read, check existing cases!
  if (
    isAuthenticated &&
    params.ctx &&
    params.ctx.scopes.includes("case.read") &&
    (params.ctx.allowedFormSlugs.includes("*") || params.ctx.allowedFormSlugs.includes(slug))
  ) {
    try {
      const list = await params.cases.listMyCases(params.ctx, slug);
      if (list.items.length > 0) {
        const rank = (s: string) => (s === "NEEDS_INFO" ? 0 : s === "DRAFT" ? 1 : s === "AWAITING_CONFIRMATION" ? 2 : 3);
        const sorted = [...list.items].sort((a, b) => rank(a.status) - rank(b.status));
        resumableCases = sorted;

        const top = sorted[0]!;
        if (top.status === "NEEDS_INFO") {
          resourceType = "correction_request";
          const detail = await params.cases.getCase(params.ctx, top.caseId, params.locale);
          if (detail.record.correction) {
            const cleanCor = sanitizeCorrectionForAgent(detail.record.correction);
            warnings.push(...cleanCor.warnings);
            activeCorrection = {
              caseId: detail.record.caseId,
              version: detail.record.version,
              correctionId: cleanCor.correction.correctionId,
              allowedFieldPaths: [...cleanCor.correction.keys],
              reason: cleanCor.correction.reason,
            };
          }
        } else {
          resourceType = "existing_case";
        }
      }
    } catch {
      // Fail-closed: if case listing is unauthorized or denied, remain official_form without leaking
    }
  }

  const effectiveProtocols: LinkDiscoveryDocument["protocols"] = {
    ...protocols,
    mcp: { ...protocols.mcp, enabled: protocols.mcp.enabled && manifest.capabilities.mcp },
    a2a: { ...protocols.a2a, enabled: protocols.a2a.enabled && manifest.capabilities.a2a },
  };

  return {
    extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
    resourceType,
    canonicalUrl,
    origin,
    slug,
    title: manifest.title,
    description: manifest.purpose,
    recipient: manifest.recipient,
    officialAffiliation: true,
    entryKind: "official_instance",
    allowedActions: allowedAgentActionsForResource(resourceType, null, isAuthenticated),
    forbiddenActions: [...STANDARD_FORBIDDEN_AGENT_ACTIONS],
    protocols: effectiveProtocols,
    authRequired: isPrivate || manifest.auth !== "anonymous",
    ...(isAuthenticated
      ? {}
      : {
          authHint:
            params.locale === "zh-CN"
              ? "读取表单结构无需登录；查看已有申请、保存草稿或补件须先完成机构 OAuth 2.1 本人委托授权。"
              : "Reading a public form manifest requires no login; viewing existing cases, drafting, or correcting requires applicant OAuth 2.1 delegation.",
        }),
    ...(resumableCases ? { resumableCases } : {}),
    ...(activeCorrection ? { activeCorrection } : {}),
    webFallback: buildWebFallback(canonicalUrl, "WEB_FALLBACK_AVAILABLE", params.locale, manifest, resourceType),
    untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
    securityWarnings: warnings,
    sideEffectsPerformed: 0,
  };
}

/**
 * Summarizes required fields, required documents, rules, and channel flags for a manifest or FormDefinitionSpec.
 */
export function summarizeFormRequirements(params: {
  canonicalUrl: string;
  resourceType: DiscoveryResourceType;
  locale: Locale;
  manifest?: Manifest;
  definition?: FormDefinitionSpec;
}): FormRequirementsSummary {
  const warnings: UntrustedContentWarning[] = [];

  if (params.manifest) {
    const clean = sanitizeManifestForAgent(params.manifest);
    warnings.push(...clean.warnings);
    const m = clean.manifest;

    const requiredFields: FormRequirementsSummary["requiredFields"] = [];
    const requiredDocuments: FormRequirementsSummary["requiredDocuments"] = [];

    for (const f of m.fields) {
      if (f.type === "attachment") {
        const evidenceRule = (m.rules ?? []).find((r) => r.op === "allowedEvidence" && r.keys.includes(f.key));
        requiredDocuments.push({
          key: f.key,
          label: f.label,
          required: f.required,
          webOnly: f.webOnly,
          acceptedMediaTypes: f.acceptedMediaTypes ?? ["application/pdf", "image/jpeg", "image/png"],
          maxBytes: f.maxBytes ?? 10_485_760,
          ...(evidenceRule?.accepts ? { allowedEvidenceKinds: [...evidenceRule.accepts] } : {}),
        });
      } else {
        if (f.required || f.visibleWhen) {
          requiredFields.push({
            key: f.key,
            label: f.label,
            type: f.type,
            webOnly: f.webOnly,
            conditional: Boolean(f.visibleWhen),
            ...(f.minItems !== undefined ? { minItems: f.minItems } : {}),
            ...(f.maxItems !== undefined ? { maxItems: f.maxItems } : {}),
          });
        }
        if (f.type === "group" && f.fields) {
          for (const c of f.fields) {
            if (c.type === "attachment") {
              requiredDocuments.push({
                key: `${f.key}[*].${c.key}`,
                label: `${f.label} / ${c.label}`,
                required: c.required,
                webOnly: f.webOnly || c.webOnly,
                acceptedMediaTypes: c.acceptedMediaTypes ?? ["application/pdf", "image/jpeg", "image/png"],
                maxBytes: c.maxBytes ?? 10_485_760,
              });
            }
          }
        }
      }
    }

    const hasWebOnly = m.fields.some((f) => f.webOnly || f.fields?.some((c) => c.webOnly));
    return {
      extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
      canonicalUrl: params.canonicalUrl,
      resourceType: params.resourceType,
      title: m.title,
      formVersion: m.formVersion,
      recipient: m.recipient,
      purpose: m.purpose,
      authRequirement: m.auth,
      requiredFields,
      requiredDocuments,
      ...(hasWebOnly
        ? {
            webOnlyNotice:
              params.locale === "zh-CN"
                ? "本表单包含仅限网页填写（webOnly）字段，助手无法读写，须由本人在原表单网页完成。"
                : "This form includes webOnly field(s) that agents cannot read or write; complete them directly in your browser.",
          }
        : {}),
      capabilities: m.capabilities,
      untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
      securityWarnings: warnings,
    };
  }

  const def = params.definition!;
  const cleanDef = sanitizeDefinitionSpecForAgent(def);
  warnings.push(...cleanDef.warnings);
  const d = cleanDef.definition;
  const conditionalTargets = new Set(d.visibilityRules.map((r) => r.targetPath));

  return {
    extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
    canonicalUrl: params.canonicalUrl,
    resourceType: params.resourceType,
    title: pickLocalizedText(d.title, params.locale, d.slug),
    authRequirement: "none_simulation_or_template",
    requiredFields: d.fields
      .filter((f) => f.type !== "attachment")
      .map((f) => ({
        key: f.key,
        label: pickLocalizedText(f.label, params.locale, f.key),
        type: f.type,
        webOnly: Boolean(f.webOnly),
        conditional: conditionalTargets.has(f.key),
        ...(f.minItems !== undefined ? { minItems: f.minItems } : {}),
        ...(f.maxItems !== undefined ? { maxItems: f.maxItems } : {}),
      })),
    requiredDocuments: d.attachmentRequirements.map((a) => ({
      key: a.fieldPath,
      label: pickLocalizedText(a.label, params.locale, a.fieldPath),
      required: a.required,
      webOnly: false,
      acceptedMediaTypes: a.acceptedMediaTypes,
      maxBytes: a.maxBytes,
    })),
    capabilities: { web: true, mcp: true, a2a: true },
    untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
    securityWarnings: warnings,
  };
}

const GROUP_PATH_RE = /^([a-zA-Z][a-zA-Z0-9_]*)\[(\d+|\*)\]\.([a-zA-Z][a-zA-Z0-9_]*)$/;

/**
 * Explains a flat field key or repeated-group subpath (e.g. employmentHistory[1].proof).
 */
export function explainFormField(params: {
  fieldPath: string;
  locale: Locale;
  manifest?: Manifest;
  definition?: FormDefinitionSpec;
  requestId?: string;
}): FieldExplanation {
  const { fieldPath, locale } = params;
  const requestId = params.requestId ?? "req_explain";
  const warnings: UntrustedContentWarning[] = [];

  const groupMatch = GROUP_PATH_RE.exec(fieldPath);
  const groupKey = groupMatch?.[1];
  const itemIndex = groupMatch?.[2] && groupMatch[2] !== "*" ? Number(groupMatch[2]) : undefined;
  const childKey = groupMatch?.[3];

  if (params.manifest) {
    const clean = sanitizeManifestForAgent(params.manifest);
    warnings.push(...clean.warnings);
    const m = clean.manifest;
    let target: FieldDef | undefined;

    if (groupKey && childKey) {
      const parent = m.fields.find((f) => f.key === groupKey && f.type === "group");
      target = parent?.fields?.find((c) => c.key === childKey);
    } else {
      target = m.fields.find((f) => f.key === fieldPath);
    }

    if (!target) {
      throw new AgentError(404, "FIELD_NOT_FOUND", `Field '${fieldPath}' not found in form schema.`, requestId, fieldPath);
    }

    const relatedRules = (m.rules ?? [])
      .filter((r) => r.keys.includes(target.key) || (groupKey ? r.keys.includes(groupKey) : false))
      .map((r) => ({
        op: r.op,
        code: r.code,
        summary:
          r.op === "allowedEvidence" && r.accepts
            ? `Accepted evidence: ${r.accepts.join(", ")}`
            : `Rule ${r.op} (${r.code}) on [${r.keys.join(", ")}]`,
      }));

    const guidance = target.webOnly
      ? locale === "zh-CN"
        ? "该字段为仅网页字段（webOnly），助手无权读取或修改，请本人打开原表单网页填写。"
        : "This is a webOnly field; agents cannot read or modify it. Please complete it in your browser."
      : target.type === "attachment"
        ? locale === "zh-CN"
          ? `请上传用户本地选择的有效文件（支持：${(target.acceptedMediaTypes ?? []).join("、")}），严禁提供任意外部下载链接。`
          : `Upload a user-selected local file (${(target.acceptedMediaTypes ?? []).join(", ")}); remote URLs are forbidden.`
        : locale === "zh-CN"
          ? "请依据本人真实材料填写，如存在不一致请先由本人核实，切勿猜测。"
          : "Fill from verified applicant records; ask the applicant to confirm any conflict rather than guessing.";

    return {
      extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
      fieldPath,
      key: target.key,
      ...(groupKey ? { groupKey } : {}),
      ...(itemIndex !== undefined ? { itemIndex } : {}),
      ...(childKey ? { childKey } : {}),
      label: target.label,
      type: target.type,
      required: target.required,
      webOnly: target.webOnly,
      pasteAllowed: target.pasteAllowed === true && !target.webOnly && target.type !== "attachment",
      ...(target.help ? { help: target.help } : {}),
      ...(target.options ? { options: target.options } : {}),
      ...(target.acceptedMediaTypes ? { acceptedMediaTypes: target.acceptedMediaTypes } : {}),
      ...(target.maxBytes ? { maxBytes: target.maxBytes } : {}),
      rules: relatedRules,
      guidance,
      untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
      securityWarnings: warnings,
    };
  }

  const def = params.definition!;
  const cleanDef = sanitizeDefinitionSpecForAgent(def);
  warnings.push(...cleanDef.warnings);
  const d = cleanDef.definition;

  const spec = groupKey && childKey
    ? d.fields.find((f) => f.key === groupKey)?.children?.find((c) => c.key === childKey)
    : d.fields.find((f) => f.key === fieldPath);

  if (!spec) {
    throw new AgentError(404, "FIELD_NOT_FOUND", `Field '${fieldPath}' not found in definition.`, requestId, fieldPath);
  }
  const label = pickLocalizedText(spec.label, locale, spec.key);
  const help = spec.help ? pickLocalizedText(spec.help, locale) : undefined;
  const rules = d.validationRules
    .filter((r) => r.targetPath === spec!.key || r.targetPath === fieldPath)
    .map((r) => ({ op: r.condition.op, code: r.errorCode, summary: `Rule ${r.ruleId} (${r.errorCode})` }));

  return {
    extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
    fieldPath,
    key: spec.key,
    ...(groupKey ? { groupKey } : {}),
    ...(itemIndex !== undefined ? { itemIndex } : {}),
    ...(childKey ? { childKey } : {}),
    label,
    type: spec.type,
    required: spec.required,
    webOnly: Boolean(spec.webOnly),
    pasteAllowed: false,
    ...(help ? { help } : {}),
    rules,
    guidance:
      locale === "zh-CN"
        ? "此为模板/模拟练习字段说明：请使用虚构测试资料练习，不会触发任何正式提交。"
        : "Template/simulation field guide: practice with fictional data only; never creates an official submission.",
    untrustedDataNotice: UNTRUSTED_DATA_NOTICE,
    securityWarnings: warnings,
  };
}

export function summarizeSupportedActions(discovery: LinkDiscoveryDocument): SupportedActionsSummary {
  const canCreateOfficialDraft =
    discovery.resourceType === "official_form" ||
    discovery.resourceType === "existing_case" ||
    discovery.resourceType === "correction_request";
  const canSimulate =
    discovery.resourceType === "simulation" ||
    discovery.allowedActions.includes("start_simulation");
  const canDownloadBlank = discovery.resourceType === "downloadable_template";

  const reasons: string[] = [];
  if (!canCreateOfficialDraft) {
    reasons.push(
      `Resource type '${discovery.resourceType}' is not an authorized official intake instance; creating formal drafts or submissions is blocked.`,
    );
  }
  reasons.push("Final formal submission ALWAYS requires applicant confirmation in their own browser session.");
  reasons.push("Agents are never permitted to auto-contribute or publish templates to the public catalog.");

  return {
    extension: { namespace: A2A_FORM_EXTENSION_NAMESPACE, version: A2A_FORM_EXTENSION_VERSION },
    canonicalUrl: discovery.canonicalUrl,
    resourceType: discovery.resourceType,
    allowedActions: discovery.allowedActions,
    forbiddenActions: discovery.forbiddenActions,
    canCreateOfficialDraft,
    canSimulate,
    canDownloadBlank,
    canSubmitDirectlyViaAgent: false,
    canAutoContributeViaAgent: false,
    browserConfirmationRequiredForSubmission: true,
    reasons,
  };
}
