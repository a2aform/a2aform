// A2A Form · G05 · 经办与管理 HTTP 路由。由 G00 的 Worker 入口挂载；身份由 G02 解析后传入。
import { negotiateLocale, LOCALES, type Locale } from "../../../../packages/forms/src/model.ts";
import { StaffError, errorBody, fail } from "./errors.ts";
import { fileStorageMessage, isFileStorageUnavailable } from "../../../../packages/adapters/files/unavailable.ts";
import type { PublishingService } from "./publishing.ts";
import type { ReviewService, ReviewStatus } from "./review.ts";
import type { Clock, StaffPrincipal, StaffStore } from "./ports.ts";
import {
  ContributionModerationService,
  TemplateWorkspaceService,
  type ModerationQueueBucket,
} from "./workspace-service.ts";
import type { RawContributionInput } from "../../../../packages/forms/src/index.ts";

export interface StaffRouterDeps {
  review: ReviewService;
  publishing: PublishingService;
  store: StaffStore;
  clock: Clock;
  /** 机构内可创建表单的主体（机构管理员或表单负责人），由 G02 的角色数据决定。 */
  canCreateForms(p: StaffPrincipal): Promise<boolean>;
  requestId(): string;
  /** G05 extended template workspace & fork/upgrade/instance service (optional for backward compat). */
  workspace?: TemplateWorkspaceService;
  /** G05 extended community contribution & independent moderation service (optional for backward compat). */
  moderation?: ContributionModerationService;
}

export interface StaffRequestContext {
  principal: StaffPrincipal | null;
}

const IDEMPOTENCY_TTL_MS = 24 * 3600 * 1000;

function json(body: unknown, status: number, locale: Locale, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Content-Language": locale, "Cache-Control": "no-store", ...extra },
  });
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== "object" || Array.isArray(v)) fail(400, "INVALID_REQUEST");
    return v;
  } catch (e) {
    if (e instanceof StaffError) throw e;
    return fail(400, "INVALID_REQUEST");
  }
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v as object).sort().map((k) => JSON.stringify(k) + ":" + stable((v as Record<string, unknown>)[k])).join(",") + "}";
  return JSON.stringify(v);
}

export function createStaffRouter(deps: StaffRouterDeps) {
  let seq = 0;
  const fallbackIds = { next: (prefix: string) => `${prefix}_${String(++seq).padStart(4, "0")}` };
  const workspace = deps.workspace ?? new TemplateWorkspaceService({ clock: deps.clock, ids: fallbackIds });
  const moderation =
    deps.moderation ?? new ContributionModerationService({ clock: deps.clock, ids: fallbackIds, workspace });

  async function idempotent(
    req: Request,
    p: StaffPrincipal,
    body: unknown,
    run: () => Promise<{ status: number; body: unknown }>,
  ): Promise<{ status: number; body: unknown }> {
    const key = req.headers.get("Idempotency-Key");
    if (!key || key.length < 16 || key.length > 128) fail(400, "IDEMPOTENCY_REQUIRED");
    const scope = [p.tenantId, p.principalId, req.method, new URL(req.url).pathname, key].join("|");
    const fingerprint = stable(body);
    const prior = await deps.store.getIdempotency(scope);
    const nowMs = deps.clock.now().getTime();
    if (prior && prior.expiresAt > nowMs) {
      if (prior.fingerprint !== fingerprint) fail(409, "IDEMPOTENCY_CONFLICT");
      return { status: prior.status, body: prior.body };
    }
    const result = await run();
    await deps.store.putIdempotency(scope, { fingerprint, status: result.status, body: result.body, expiresAt: nowMs + IDEMPOTENCY_TTL_MS });
    return result;
  }

  function requireWrite(p: StaffPrincipal | null): StaffPrincipal {
    if (!p || p.disabled) fail(401, "UNAUTHENTICATED");
    if ((p as StaffPrincipal).channel !== "web") fail(403, "FORBIDDEN");
    if (!(p as StaffPrincipal).csrfValid) fail(403, "CSRF_INVALID");
    return p as StaffPrincipal;
  }

  return async function handleStaff(req: Request, ctx: StaffRequestContext): Promise<Response | null> {
    const url = new URL(req.url);
    const path = url.pathname;
    const isStaff =
      path.startsWith("/api/v1/staff/") ||
      path.startsWith("/api/v1/admin/") ||
      path === "/api/v1/contributions" ||
      path.startsWith("/api/v1/contributions/") ||
      path === "/api/v1/reviews" ||
      path.startsWith("/api/v1/reviews/") ||
      /^\/api\/v1\/cases\/[^/]+\/(corrections|review)$/.test(path) ||
      /^\/api\/v1\/cases\/[^/]+\/submissions\/[^/]+\/files\/[^/]+$/.test(path);
    if (!isStaff) return null;
    const locale = negotiateLocale(req.headers.get("Accept-Language"), LOCALES, "zh-CN");
    const requestId = deps.requestId();
    const m = req.method.toUpperCase();
    const seg = path.split("/").filter(Boolean).map(decodeURIComponent);
    try {
      // ---- 管理：表单 ----
      if (seg[2] === "admin" && seg[3] === "forms") {
        const slug = seg[4];
        const action = seg[5];
        if (!slug) {
          if (m === "GET") return json(await deps.publishing.listForms(ctx.principal), 200, locale);
          if (m === "POST") {
            const p = requireWrite(ctx.principal);
            const body = await readJson(req);
            const r = await idempotent(req, p, body, async () => ({ status: 201, body: await deps.publishing.createForm(p, body, await deps.canCreateForms(p)) }));
            return json(r.body, r.status, locale);
          }
          return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "GET, POST" });
        }
        if (!action) {
          if (m === "GET") return json(await deps.publishing.getDraft(ctx.principal, slug), 200, locale);
          if (m === "PATCH") {
            const p = requireWrite(ctx.principal);
            const body = await readJson(req);
            const r = await idempotent(req, p, body, async () => ({ status: 200, body: await deps.publishing.updateDraft(p, slug, body) }));
            return json(r.body, r.status, locale);
          }
          return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "GET, PATCH" });
        }
        if (action === "preview" && m === "POST") {
          requireWrite(ctx.principal);
          return json(await deps.publishing.preview(ctx.principal, slug, await readJson(req)), 200, locale);
        }
        if ((action === "publish" || action === "pause" || action === "resume") && m === "POST") {
          const p = requireWrite(ctx.principal);
          const body = await readJson(req);
          const r = await idempotent(req, p, body, async () => {
            if (action === "publish") return { status: 200, body: await deps.publishing.publish(p, slug, body) };
            return { status: 200, body: await deps.publishing.pause(p, slug, action === "pause") };
          });
          return json(r.body, r.status, locale);
        }
        if (action === "channels" && m === "POST") {
          const p = requireWrite(ctx.principal);
          const body = await readJson(req);
          if ((body.channel !== "mcp" && body.channel !== "a2a") || typeof body.enabled !== "boolean") fail(400, "INVALID_REQUEST");
          const r = await idempotent(req, p, body, async () => ({ status: 200, body: await deps.publishing.setChannel(p, slug, body.channel as "mcp" | "a2a", body.enabled as boolean) }));
          return json(r.body, r.status, locale);
        }
        if (action === "share" && m === "GET") return json(await deps.publishing.share(ctx.principal, slug), 200, locale);
        if (action === "qr.svg" && m === "GET") {
          const svg = await deps.publishing.qr(ctx.principal, slug);
          return new Response(svg, { status: 200, headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
        }
        if (["preview", "publish", "pause", "resume", "channels", "share", "qr.svg"].includes(action))
          return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale);
        fail(404, "NOT_FOUND");
      }

      // ---- 管理：G05 可视化模板工作区（建表、派生、试填、差异升级、正式发布与撤稿） ----
      if (seg[2] === "admin" && seg[3] === "templates") {
        const templateId = seg[4];
        const action = seg[5];
        if (!templateId) {
          if (m === "GET") return json({ items: workspace.listTemplates(ctx.principal) }, 200, locale);
          if (m === "POST") {
            const p = requireWrite(ctx.principal);
            const body = await readJson(req);
            const r = await idempotent(req, p, body, async () => ({
              status: 201,
              body: workspace.createTemplate(p, body as never),
            }));
            return json(r.body, r.status, locale);
          }
          return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "GET, POST" });
        }
        if (!action) {
          if (m === "GET") return json(workspace.getTemplate(ctx.principal, templateId), 200, locale);
          if (m === "PATCH") {
            const p = requireWrite(ctx.principal);
            const body = await readJson(req);
            const r = await idempotent(req, p, body, async () => ({
              status: 200,
              body: workspace.updateTemplate(p, templateId, body as never),
            }));
            return json(r.body, r.status, locale);
          }
          return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "GET, PATCH" });
        }
        if (action === "trial" && m === "POST") {
          const p = requireWrite(ctx.principal);
          return json(workspace.trialTemplate(p, templateId, (await readJson(req)) as never), 200, locale);
        }
        if (action === "fork" && m === "POST") {
          const p = requireWrite(ctx.principal);
          const body = await readJson(req);
          const r = await idempotent(req, p, body, async () => ({
            status: 201,
            body: workspace.forkTemplate(p, templateId, body as never),
          }));
          return json(r.body, r.status, locale);
        }
        if (action === "publish-version" && m === "POST") {
          const p = requireWrite(ctx.principal);
          const body = await readJson(req);
          const r = await idempotent(req, p, body, async () => ({
            status: 200,
            body: workspace.publishTemplateVersion(p, templateId, body as never),
          }));
          return json(r.body, r.status, locale);
        }
        if (action === "diff" && m === "GET") {
          return json(workspace.previewForkUpgrade(ctx.principal, templateId), 200, locale);
        }
        if (action === "upgrade" && m === "POST") {
          const p = requireWrite(ctx.principal);
          const body = await readJson(req);
          const r = await idempotent(req, p, body, async () => ({
            status: 200,
            body: workspace.upgradeFork(p, templateId, body as never),
          }));
          return json(r.body, r.status, locale);
        }
        if (action === "publish-instance" && m === "POST") {
          const p = requireWrite(ctx.principal);
          const body = await readJson(req);
          const r = await idempotent(req, p, body, async () => ({
            status: 201,
            body: workspace.publishOfficialInstance(p, templateId, body as never),
          }));
          return json(r.body, r.status, locale);
        }
        if (action === "revoke" && m === "POST") {
          const p = requireWrite(ctx.principal);
          const body = await readJson(req);
          const r = await idempotent(req, p, body, async () => ({
            status: 200,
            body: workspace.revokeTemplate(p, templateId, String(body.reason ?? "Author retracted")),
          }));
          return json(r.body, r.status, locale);
        }
        fail(404, "NOT_FOUND");
      }

      // ---- 社区投稿工作流（出站预览、提交 202、查询、补正重提、撤回） ----
      if (seg[2] === "contributions") {
        const contribId = seg[3];
        const action = seg[4];
        if (!contribId) {
          if (m === "GET") return json({ items: moderation.listMyContributions(ctx.principal) }, 200, locale);
          if (m === "POST") {
            const p = requireWrite(ctx.principal);
            const body = await readJson(req);
            const receipt = moderation.createContribution(
              p,
              body as unknown as RawContributionInput & { confirmedOutbound?: boolean },
              req.headers.get("Idempotency-Key"),
            );
            return json(receipt, 202, locale);
          }
          return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "GET, POST" });
        }
        if (contribId === "preview" && !action && m === "POST") {
          const body = await readJson(req);
          return json(moderation.previewOutbound(body as unknown as RawContributionInput), 200, locale);
        }
        if (!action) {
          if (m === "GET") return json(moderation.getContribution(ctx.principal, contribId), 200, locale);
          return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "GET" });
        }
        if (action === "revisions" && m === "POST") {
          const p = requireWrite(ctx.principal);
          const body = await readJson(req);
          return json(
            moderation.createRevision(p, contribId, body as never, req.headers.get("Idempotency-Key")),
            200,
            locale,
          );
        }
        if (action === "withdraw" && m === "POST") {
          const p = requireWrite(ctx.principal);
          const body = await readJson(req);
          return json(
            moderation.withdrawContribution(p, contribId, body as never, req.headers.get("Idempotency-Key")),
            200,
            locale,
          );
        }
        fail(404, "NOT_FOUND");
      }

      // ---- 内容审核工作台队列与独立审核决定（禁止自审、禁止未过检上架） ----
      if (seg[2] === "reviews") {
        const reviewTargetId = seg[3];
        const action = seg[4];
        if (!reviewTargetId) {
          if (m === "GET") {
            const bucket = (url.searchParams.get("bucket") ?? undefined) as ModerationQueueBucket | undefined;
            return json(moderation.listReviewQueue(ctx.principal, bucket), 200, locale);
          }
          return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "GET" });
        }
        if (!action) {
          if (m === "GET") return json(moderation.getReviewDetail(ctx.principal, reviewTargetId), 200, locale);
          return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "GET" });
        }
        if (action === "decisions" && m === "POST") {
          const p = requireWrite(ctx.principal);
          const body = await readJson(req);
          return json(
            moderation.decideReview(p, reviewTargetId, body as never, req.headers.get("Idempotency-Key")),
            200,
            locale,
          );
        }
        if (action === "reports" && m === "POST") {
          const p = requireWrite(ctx.principal);
          const body = await readJson(req);
          return json(moderation.submitReport(p, reviewTargetId, String(body.reason ?? "")), 201, locale);
        }
        fail(404, "NOT_FOUND");
      }

      // ---- 经办：收件箱导出（仅返回本人可见记录，明示材料收齐≠业务批准） ----
      if (path === "/api/v1/staff/inbox/export") {
        if (m !== "GET") return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "GET" });
        const q = url.searchParams;
        const status = q.get("status") ?? undefined;
        const list = await deps.review.inbox(ctx.principal, {
          slug: q.get("slug") ?? undefined,
          status: status as ReviewStatus | undefined,
          caseId: q.get("caseId") ?? undefined,
          limit: 100,
        });
        const format = q.get("format") === "csv" ? "csv" : "json";
        if (format === "csv") {
          const header = "caseId,slug,applicantId,reviewStatus,acceptanceMeaning,round,formVersion,submittedAt";
          const rows = list.items.map((item) =>
            [
              item.caseId,
              item.slug,
              item.applicantId,
              item.reviewStatus,
              item.reviewStatus === "ACCEPTED" ? "MATERIALS_COMPLETE_APPROVAL_PENDING" : "",
              item.round,
              item.formVersion,
              item.submittedAt,
            ]
              .map((v) => `"${String(v).replaceAll('"', '""')}"`)
              .join(","),
          );
          return new Response([header, ...rows].join("\n"), {
            status: 200,
            headers: {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": 'attachment; filename="staff-inbox-export.csv"',
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
        return json(
          {
            exportedAt: deps.clock.now().toISOString(),
            acceptanceMeaning: "MATERIALS_COMPLETE_APPROVAL_PENDING",
            items: list.items,
          },
          200,
          locale,
        );
      }

      // ---- 经办：收件箱 ----
      if (path === "/api/v1/staff/inbox") {
        if (m !== "GET") return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "GET" });
        const q = url.searchParams;
        const status = q.get("status") ?? undefined;
        if (status && !["SUBMITTED", "NEEDS_INFO", "ACCEPTED"].includes(status)) fail(400, "INVALID_REQUEST");
        const limit = q.get("limit") ? Number(q.get("limit")) : undefined;
        return json(
          await deps.review.inbox(ctx.principal, {
            slug: q.get("slug") ?? undefined,
            status: status as ReviewStatus | undefined,
            todo: q.get("todo") === "1",
            from: q.get("from") ?? undefined,
            to: q.get("to") ?? undefined,
            caseId: q.get("caseId") ?? undefined,
            cursor: q.get("cursor") ?? undefined,
            limit,
          }),
          200,
          locale,
        );
      }

      // ---- 经办：快照、转派、专员 ----
      if (seg[2] === "staff" && seg[3] === "cases" && seg[4]) {
        const caseId = seg[4];
        if (seg[5] === "submissions" && seg[6] && seg.length === 7) {
          if (m !== "GET") return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "GET" });
          return json(await deps.review.submission(ctx.principal, caseId, seg[6], locale), 200, locale);
        }
        if ((seg[5] === "assign" || seg[5] === "resolve-exception") && seg.length === 6) {
          if (m !== "POST") return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "POST" });
          const p = requireWrite(ctx.principal);
          const body = await readJson(req);
          const r = await idempotent(req, p, body, async () => ({
            status: 200,
            body: seg[5] === "assign" ? await deps.review.assign(p, caseId, body as never) : await deps.review.resolveException(p, caseId, body as never),
          }));
          return json(r.body, r.status, locale);
        }
        fail(404, "NOT_FOUND");
      }

      // ---- 合约既有接口：补件与收齐 ----
      if (seg[2] === "cases" && seg[4] && (seg[4] === "corrections" || seg[4] === "review") && seg.length === 5) {
        if (m !== "POST") return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "POST" });
        const p = requireWrite(ctx.principal);
        const body = await readJson(req);
        const r = await idempotent(req, p, body, async () =>
          seg[4] === "corrections"
            ? { status: 201, body: await deps.review.requestCorrection(p, seg[3]!, body as never) }
            : { status: 200, body: await deps.review.accept(p, seg[3]!, body as never) },
        );
        return json(r.body, r.status, locale);
      }

      // ---- 受限原件读取（经办侧）；申请人本人读取由 G03 处理，这里只处理经办请求 ----
      if (seg[2] === "cases" && seg[4] === "submissions" && seg[6] === "files" && seg[7] && seg.length === 8) {
        if (m !== "GET") return json({ code: "METHOD_NOT_ALLOWED", message: "", requestId }, 405, locale, { Allow: "GET" });
        const file = await deps.review.openFile(ctx.principal, seg[3]!, seg[5]!, seg[7]!);
        const safeName = file.fileName.replace(/[^\w.\- ]+/g, "_");
        return new Response(file.bytes as BodyInit, {
          status: 200,
          headers: {
            "Content-Type": file.mediaType,
            "Content-Disposition": 'inline; filename="' + safeName + '"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",
          },
        });
      }
      fail(404, "NOT_FOUND");
    } catch (e) {
      if (isFileStorageUnavailable(e)) {
        return json(
          { code: "FILE_STORAGE_UNAVAILABLE", message: fileStorageMessage(locale, "read"), requestId },
          503,
          locale,
        );
      }
      if (e instanceof StaffError) return json(errorBody(e, locale, requestId), e.status, locale);
      console.error("[staff:error]", requestId, e); return json({ code: "INTERNAL_ERROR", message: "", requestId }, 500, locale);
    }
    return null;
  };
}
