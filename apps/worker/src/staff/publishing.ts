// A2A Form · G05 · 表单创建、草案编辑、预览、发布、暂停、通道开关、分享链接与二维码。
import {
  blankTemplate,
  canonicalUrl,
  freezeVersion,
  previewDraft,
  qrSvg,
  relocationTemplate,
  runPublishChecks,
  SLUG,
  validateDefinition,
  type Channels,
  type FormDraft,
  type PublishEnvironment,
} from "../../../../packages/forms/src/index.ts";
import { fail } from "./errors.ts";
import { seededRelocationTitle } from "../../../../packages/adapters/d1/src/staff-form-info.ts";
import type { Clock, FormRecord, StaffPrincipal, StaffStore } from "./ports.ts";

export interface PublishingDeps {
  store: StaffStore;
  clock: Clock;
  environment(tenantId: string): Promise<PublishEnvironment>;
}

export class PublishingService {
  private deps: PublishingDeps;
  constructor(deps: PublishingDeps) {
    this.deps = deps;
  }

  private web(p: StaffPrincipal | null): StaffPrincipal {
    if (!p || p.disabled) fail(401, "UNAUTHENTICATED");
    if ((p as StaffPrincipal).channel !== "web") fail(403, "FORBIDDEN");
    return p as StaffPrincipal;
  }

  /** 编辑权限：该表 EDITOR。发布权限不授予查阅个案。新建表单要求机构内至少一个表单的 EDITOR 或由上层传入。 */
  private editor(p: StaffPrincipal, form: FormRecord | null): FormRecord {
    if (!form || form.tenantId !== p.tenantId) fail(404, "NOT_FOUND");
    if (!(form as FormRecord).roles.some((r) => r.principalId === p.principalId && r.role === "EDITOR")) fail(403, "FORBIDDEN");
    return form as FormRecord;
  }

  async listForms(principal: StaffPrincipal | null) {
    const p = this.web(principal);
    const forms = await this.deps.store.listForms(p.tenantId);
    return forms
      .filter((f) => f.roles.some((r) => r.principalId === p.principalId && r.role === "EDITOR"))
      .map((f) => ({
        slug: f.slug,
        draftRevision: f.draftRevision,
        latestVersion: f.versions.reduce((m, v) => Math.max(m, v.formVersion), 0),
        acceptingNew: f.acceptingNew,
        channels: f.channels,
        visibility: f.draft.visibility,
        title: adminListTitle(f.draft as unknown as { title: string | Partial<Record<"zh-CN" | "en" | "ja" | "es", string>> }, f.slug) as typeof f.draft.title,
      }));
  }

  async createForm(principal: StaffPrincipal | null, body: { slug?: unknown; template?: unknown }, creatorIsEditor: boolean) {
    const p = this.web(principal);
    if (!creatorIsEditor) fail(403, "FORBIDDEN");
    const template = body.template === "blank" ? "blank" : body.template === "relocation" || body.template === undefined ? "relocation" : fail(400, "INVALID_REQUEST");
    const slug = typeof body.slug === "string" ? body.slug : template === "relocation" ? "relocation" : fail(400, "INVALID_REQUEST");
    if (!SLUG.test(slug as string)) fail(400, "INVALID_REQUEST");
    const draft = template === "blank" ? blankTemplate(slug as string) : relocationTemplate();
    draft.slug = slug as string;
    const record: FormRecord = {
      tenantId: p.tenantId,
      formId: "form_" + slug,
      slug: slug as string,
      draft,
      draftRevision: 1,
      versions: [],
      acceptingNew: true,
      channels: { web: true, mcp: false, a2a: false },
      roles: [{ principalId: p.principalId, role: "EDITOR" }],
      assignerIds: [],
      specialistIds: [],
    };
    if (!(await this.deps.store.insertForm(record))) fail(409, "FORM_EXISTS");
    await this.deps.store.appendAudit({ tenantId: p.tenantId, actorId: p.principalId, action: "form.created", target: slug as string, at: this.deps.clock.now().toISOString(), requestId: "" });
    return { slug, draftRevision: 1, draft, issues: validateDefinition(draft) };
  }

  async getDraft(principal: StaffPrincipal | null, slug: string) {
    const p = this.web(principal);
    const f = this.editor(p, await this.deps.store.getFormBySlug(p.tenantId, slug));
    const env = await this.deps.environment(p.tenantId);
    return {
      slug,
      draftRevision: f.draftRevision,
      draft: f.draft,
      latestVersion: f.versions.reduce((m, v) => Math.max(m, v.formVersion), 0),
      versions: f.versions.map((v) => ({ formVersion: v.formVersion, publishedAt: v.publishedAt, draftRevision: v.draftRevision })),
      acceptingNew: f.acceptingNew,
      channels: f.channels,
      issues: [...validateDefinition(f.draft)],
      publishCheck: runPublishChecks(f.draft, env),
    };
  }

  async updateDraft(principal: StaffPrincipal | null, slug: string, body: { draftRevision?: unknown; draft?: unknown }) {
    const p = this.web(principal);
    const f = this.editor(p, await this.deps.store.getFormBySlug(p.tenantId, slug));
    if (!Number.isInteger(body.draftRevision)) fail(400, "INVALID_REQUEST");
    if (body.draftRevision !== f.draftRevision) fail(409, "REVISION_CONFLICT", { currentRevision: f.draftRevision });
    if (!body.draft || typeof body.draft !== "object") fail(400, "INVALID_REQUEST");
    const draft = structuredClone(body.draft) as FormDraft;
    draft.slug = slug; // slug 不可通过草案改写
    if (!(await this.deps.store.saveDraft(p.tenantId, slug, f.draftRevision, draft))) fail(409, "REVISION_CONFLICT");
    return { slug, draftRevision: f.draftRevision + 1, issues: validateDefinition(draft) };
  }

  /** 预览：只读，不创建申请、不写 outbox、不通知。 */
  async preview(principal: StaffPrincipal | null, slug: string, body: { draftRevision?: unknown }) {
    const p = this.web(principal);
    const f = this.editor(p, await this.deps.store.getFormBySlug(p.tenantId, slug));
    if (body.draftRevision !== undefined && body.draftRevision !== f.draftRevision) fail(409, "REVISION_CONFLICT", { currentRevision: f.draftRevision });
    const latest = f.versions.reduce((m, v) => Math.max(m, v.formVersion), 0);
    const preview = previewDraft(f.draft, f.draftRevision, latest + 1);
    const env = await this.deps.environment(p.tenantId);
    return { ...preview, issues: validateDefinition(f.draft), publishCheck: runPublishChecks(f.draft, env) };
  }

  async publish(principal: StaffPrincipal | null, slug: string, body: { draftRevision?: unknown; channels?: Partial<Channels> }) {
    const p = this.web(principal);
    const f = this.editor(p, await this.deps.store.getFormBySlug(p.tenantId, slug));
    if (body.draftRevision !== f.draftRevision) fail(409, "REVISION_CONFLICT", { currentRevision: f.draftRevision });
    const env = await this.deps.environment(p.tenantId);
    const check = runPublishChecks(f.draft, env, body.channels);
    if (!check.ok) fail(422, "PUBLISH_CHECK_FAILED", { issues: check.issues, checks: check.checks });
    const latest = f.versions.reduce((m, v) => Math.max(m, v.formVersion), 0);
    const version = freezeVersion({
      tenantId: p.tenantId,
      draft: f.draft,
      draftRevision: f.draftRevision,
      previousVersion: latest,
      publishedBy: p.principalId,
      now: this.deps.clock.now().toISOString(),
      channels: body.channels,
    });
    if (!(await this.deps.store.appendVersion(p.tenantId, slug, latest, version, version.definition.capabilities))) fail(409, "REVISION_CONFLICT");
    await this.deps.store.appendAudit({ tenantId: p.tenantId, actorId: p.principalId, action: "form.published", target: slug + "@" + version.formVersion, at: version.publishedAt, requestId: "" });
    const url = canonicalUrl(env.canonicalHost, slug);
    return { slug, formVersion: version.formVersion, url, qrPath: "/api/v1/admin/forms/" + slug + "/qr.svg", publishedAt: version.publishedAt, checks: check.checks };
  }

  async pause(principal: StaffPrincipal | null, slug: string, paused: boolean) {
    const p = this.web(principal);
    this.editor(p, await this.deps.store.getFormBySlug(p.tenantId, slug));
    await this.deps.store.setRuntime(p.tenantId, slug, { acceptingNew: !paused });
    await this.deps.store.appendAudit({ tenantId: p.tenantId, actorId: p.principalId, action: paused ? "form.paused" : "form.resumed", target: slug, at: this.deps.clock.now().toISOString(), requestId: "" });
    return { slug, acceptingNew: !paused };
  }

  /** AF-041：开启助手入口须配置与自检通过；关闭立即生效。网页入口始终保留。 */
  async setChannel(principal: StaffPrincipal | null, slug: string, channel: "mcp" | "a2a", enabled: boolean) {
    const p = this.web(principal);
    const f = this.editor(p, await this.deps.store.getFormBySlug(p.tenantId, slug));
    if (f.versions.length === 0) fail(409, "INVALID_STATE");
    if (enabled) {
      const env = await this.deps.environment(p.tenantId);
      if (!env.oauthConfigured || !env.channelSelfChecks[channel]) fail(422, "CHANNEL_NOT_VERIFIED", { channel });
    }
    await this.deps.store.setRuntime(p.tenantId, slug, { channels: { [channel]: enabled } });
    await this.deps.store.appendAudit({ tenantId: p.tenantId, actorId: p.principalId, action: enabled ? "channel.enabled" : "channel.disabled", target: slug + "/" + channel, at: this.deps.clock.now().toISOString(), requestId: "" });
    const after = await this.deps.store.getFormBySlug(p.tenantId, slug);
    return { slug, channels: after!.channels };
  }

  async share(principal: StaffPrincipal | null, slug: string) {
    const p = this.web(principal);
    const f = this.editor(p, await this.deps.store.getFormBySlug(p.tenantId, slug));
    if (f.versions.length === 0) fail(409, "INVALID_STATE");
    const env = await this.deps.environment(p.tenantId);
    const url = canonicalUrl(env.canonicalHost, slug);
    return { slug, url, qrPath: "/api/v1/admin/forms/" + slug + "/qr.svg", latestVersion: f.versions.reduce((m, v) => Math.max(m, v.formVersion), 0), acceptingNew: f.acceptingNew };
  }

  async qr(principal: StaffPrincipal | null, slug: string) {
    const share = await this.share(principal, slug);
    return qrSvg(share.url, { title: share.url });
  }

  /** 供申请人入口（G03/G04）判断：已发布定义的读取授权，私有表不向匿名或未授权者泄露结构（AF-002）。 */
  async readDefinitionForApplicant(input: { tenantId: string; slug: string; principalId: string | null }) {
    const f = await this.deps.store.getFormBySlug(input.tenantId, input.slug);
    if (!f || f.versions.length === 0) return { status: 404 as const };
    const latest = f.versions.reduce((a, b) => (b.formVersion > a.formVersion ? b : a));
    const def = latest.definition;
    if (def.visibility === "private") {
      if (!input.principalId) return { status: 401 as const };
      const allowed = def.allowedApplicants.length === 0 || def.allowedApplicants.includes(input.principalId);
      if (!allowed) return { status: 404 as const };
    }
    return { status: 200 as const, version: latest, acceptingNew: f.acceptingNew, channels: f.channels };
  }
}

/**
 * 旧版（种子）定义把标题保存为默认语言的字符串，各语言版本放在 locales 中。
 * 管理列表按界面语言显示标题，因此在有 locales 时返回四语标题对象。
 */
export function adminListTitle(draft: { title: string | Partial<Record<"zh-CN" | "en" | "ja" | "es", string>> }, slug?: string): string | Partial<Record<"zh-CN" | "en" | "ja" | "es", string>> {
  const d = (draft ?? {}) as { title?: string | Partial<Record<"zh-CN" | "en" | "ja" | "es", string>>; locales?: Record<string, { title?: unknown }> };
  if (typeof d.title === "string" && (!d.locales || typeof d.locales !== "object" || Object.keys(d.locales).length === 0)) {
    // Seeded relocation variants (relocation-webonly) have no locales map; map the built-in title for display only.
    const seeded = slug ? seededRelocationTitle(d, slug) : null;
    if (seeded) return seeded;
  }
  if (typeof d.title !== "string" || !d.locales || typeof d.locales !== "object") return draft?.title ?? "";
  const out: Record<string, string> = {};
  for (const l of ["zh-CN", "en", "ja", "es"]) {
    const t = d.locales[l]?.title;
    if (typeof t === "string" && t) out[l] = t;
  }
  return Object.keys(out).length ? out : draft?.title ?? "";
}
