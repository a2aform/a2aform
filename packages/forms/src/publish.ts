// A2A Form · G05 · 发布自检、不可变版本、暂停与通道开关、规范链接。
import { LOCALES, type Channels, type FieldDefinition, type FormDraft, type Locale, type PublishedVersion } from "./model.ts";
import { buildManifest } from "./manifest.ts";
import { translationIssues } from "./translations.ts";
import { validateDefinition, type DefinitionIssue } from "./validate.ts";

export interface HostStatus {
  host: string;
  verified: boolean;
  https: boolean;
  tenantMatches: boolean;
}

/** 由机构管理员配置并由 G02/S01 提供真实状态；G05 只消费。 */
export interface PublishEnvironment {
  hosts: HostStatus[];
  canonicalHost: string;
  oauthConfigured: boolean;
  channelSelfChecks: { mcp: boolean; a2a: boolean };
  activeReviewerIds: string[];
  activeSpecialistIds: string[];
  loginConfigured: boolean;
}

export interface FormRuntimeState {
  acceptingNew: boolean;
  channels: Channels;
  latestVersion: number;
}

export interface PublishCheck {
  ok: boolean;
  issues: DefinitionIssue[];
  checks: { name: string; ok: boolean; detail?: string }[];
}

const err = (code: string, path: string, extra: Partial<DefinitionIssue> = {}): DefinitionIssue => ({ code, severity: "error", path, ...extra });

export function canonicalUrl(host: string, slug: string): string {
  return "https://" + host.toLowerCase() + "/f/" + slug;
}

export function runPublishChecks(draft: FormDraft, env: PublishEnvironment, requested?: Partial<Channels>): PublishCheck {
  const issues: DefinitionIssue[] = [...validateDefinition(draft), ...translationIssues(draft)];
  const checks: PublishCheck["checks"] = [];
  const add = (name: string, ok: boolean, code: string, detail?: string) => {
    checks.push({ name, ok, detail });
    if (!ok) issues.push(err(code, name, { detail }));
  };

  const host = env.hosts.find((h) => h.host.toLowerCase() === env.canonicalHost.toLowerCase());
  add("domain.verified", Boolean(host?.verified), "DOMAIN_NOT_VERIFIED", env.canonicalHost);
  add("domain.https", Boolean(host?.https), "HTTPS_REQUIRED", env.canonicalHost);
  add("domain.tenantRoute", Boolean(host?.tenantMatches), "TENANT_ROUTE_MISMATCH", env.canonicalHost);
  add("auth.login", env.loginConfigured || draft.auth === "anonymous", "LOGIN_NOT_CONFIGURED");

  const channels: Channels = { ...draft.capabilities, ...(requested ?? {}) };
  if (channels.mcp) {
    add("channel.mcp.oauth", env.oauthConfigured, "AGENT_AUTH_NOT_CONFIGURED", "mcp");
    add("channel.mcp.selfCheck", env.channelSelfChecks.mcp, "CHANNEL_SELF_CHECK_FAILED", "mcp");
  }
  if (channels.a2a) {
    add("channel.a2a.oauth", env.oauthConfigured, "AGENT_AUTH_NOT_CONFIGURED", "a2a");
    add("channel.a2a.selfCheck", env.channelSelfChecks.a2a, "CHANNEL_SELF_CHECK_FAILED", "a2a");
  }

  const reviewer = draft.reviewGroup?.defaultReviewerId;
  const specialist = draft.reviewGroup?.specialistId;
  add("review.defaultReviewer", Boolean(reviewer && env.activeReviewerIds.includes(reviewer)), "DEFAULT_REVIEWER_REQUIRED");
  add("review.specialist", Boolean(specialist && env.activeSpecialistIds.includes(specialist)), "SPECIALIST_REQUIRED");

  const errors = issues.filter((i) => i.severity === "error");
  return { ok: errors.length === 0, issues, checks };
}

export interface PreviewScenario {
  name: "normal" | "missing" | "exception";
  locale: Locale;
  manifest: ReturnType<typeof buildManifest>;
  sample: { fields: Record<string, string | PreviewGroupItem[]>; attachments: Record<string, string>; issues: { key: string; code: string; severity: "blocking" | "warning" }[] };
}

/** Repeated groups leftover: sample item of a group shown in the admin editor preview. */
export type PreviewGroupItem = Record<string, string>;

const GROUP_SAMPLE_TEXT: Record<Locale, string> = { "zh-CN": "示例", en: "Sample", ja: "サンプル", es: "Ejemplo" };

function previewGroupItems(field: FieldDefinition, locale: Locale): PreviewGroupItem[] {
  const count = Math.max(1, Math.min(field.minItems ?? (field.required ? 1 : 0), 2));
  const item = (): PreviewGroupItem => {
    const out: PreviewGroupItem = {};
    for (const c of field.fields ?? []) {
      if (c.type === "select") out[c.key] = c.options?.[0]?.value ?? "";
      else if (c.type === "boolean") out[c.key] = "true";
      else if (c.type === "number") out[c.key] = "100";
      else if (c.type === "date") out[c.key] = "2026-06-01";
      else out[c.key] = GROUP_SAMPLE_TEXT[locale];
    }
    return out;
  };
  return Array.from({ length: count }, item);
}

/** 预览：纯函数，只读取草案，不创建申请、不写队列、不发通知。 */
export function previewDraft(draft: FormDraft, draftRevision: number, nextVersion: number): { draftRevision: number; sideEffects: false; scenarios: PreviewScenario[] } {
  const scenarios: PreviewScenario[] = [];
  const locales = draft.languages.filter((l): l is Locale => (LOCALES as readonly string[]).includes(l));
  const textKeys = draft.fields.filter((f) => f.type !== "attachment" && f.type !== "group").map((f) => f.key);
  const groupFields = draft.fields.filter((f) => f.type === "group");
  const fileKeys = draft.fields.filter((f) => f.type === "attachment").map((f) => f.key);
  const samples: Record<string, string> = { renterName: "林夏", address: "青屿市松月路18号302室", leaseStart: "2026-06-01", leaseEnd: "2027-05-31", leaseNo: "ZL-2846" };
  for (const locale of locales) {
    const manifest = buildManifest(draft, nextVersion, locale);
    const fields: Record<string, string | PreviewGroupItem[]> = Object.fromEntries(textKeys.map((k) => [k, samples[k] ?? "示例"]));
    // Repeated groups leftover: groups used to show the placeholder "示例"; show sample items instead.
    for (const g of groupFields) fields[g.key] = previewGroupItems(g, locale);
    const attachments = Object.fromEntries(fileKeys.map((k) => [k, k === "signedProof" ? "proof-ZL-2846.pdf" : k === "leasePages" ? "lease-ZL-2846.pdf" : `${k}-sample.pdf`]));
    scenarios.push({ name: "normal", locale, manifest, sample: { fields, attachments, issues: [] } });
    const missingKey = fileKeys.includes("signedProof") ? "signedProof" : fileKeys[0];
    const missingAttachments = { ...attachments };
    if (missingKey) delete missingAttachments[missingKey];
    scenarios.push({
      name: "missing",
      locale,
      manifest,
      sample: { fields, attachments: missingAttachments, issues: missingKey ? [{ key: missingKey, code: "MISSING", severity: "blocking" }] : [] },
    });
    if (draft.allowManualReview && missingKey) {
      scenarios.push({
        name: "exception",
        locale,
        manifest,
        sample: { fields, attachments: missingAttachments, issues: [{ key: missingKey, code: "MANUAL_REVIEW_REQUESTED", severity: "warning" }] },
      });
    }
  }
  return { draftRevision, sideEffects: false, scenarios };
}

export function freezeVersion(input: {
  tenantId: string;
  draft: FormDraft;
  draftRevision: number;
  previousVersion: number;
  publishedBy: string;
  now: string;
  channels?: Partial<Channels>;
}): PublishedVersion {
  const definition: FormDraft = structuredClone(input.draft);
  definition.capabilities = { ...definition.capabilities, ...(input.channels ?? {}), web: true };
  deepFreeze(definition);
  return Object.freeze({
    tenantId: input.tenantId,
    slug: definition.slug,
    formVersion: input.previousVersion + 1,
    draftRevision: input.draftRevision,
    definition,
    publishedAt: input.now,
    publishedBy: input.publishedBy,
  });
}

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const v of Object.values(obj as Record<string, unknown>)) deepFreeze(v);
  }
  return obj;
}

/** 新建申请入口判定：暂停后旧单续办与补交不受影响。 */
export function canStartNewCase(state: FormRuntimeState, requestedVersion?: number): { ok: true } | { ok: false; code: "FORM_PAUSED" | "FORM_VERSION_CONFLICT" | "FORM_NOT_PUBLISHED" } {
  if (state.latestVersion < 1) return { ok: false, code: "FORM_NOT_PUBLISHED" };
  if (!state.acceptingNew) return { ok: false, code: "FORM_PAUSED" };
  if (requestedVersion !== undefined && requestedVersion !== state.latestVersion) return { ok: false, code: "FORM_VERSION_CONFLICT" };
  return { ok: true };
}

export function channelAllowed(state: FormRuntimeState, channel: keyof Channels): boolean {
  return state.channels[channel] === true;
}
