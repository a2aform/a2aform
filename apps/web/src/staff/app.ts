// A2A Form · G05 · 后台页面路由（服务端渲染，无客户端脚本）。调用同一套 staff 服务，所有写操作经 CSRF 与幂等键。
import { readFileSync } from "node:fs";
import { LOCALES, isLocale, negotiateLocale, type Locale } from "../../../../packages/forms/src/model.ts";
import { StaffError } from "../../../worker/src/staff/errors.ts";
import type { PublishingService } from "../../../worker/src/staff/publishing.ts";
import type { InboxFilter, ReviewService, ReviewStatus } from "../../../worker/src/staff/review.ts";
import type { StaffPrincipal, StaffStore } from "../../../worker/src/staff/ports.ts";
import { renderCaseDetail, renderInbox } from "./review-views.ts";
import { renderEditor, renderFormList, renderPreview } from "./admin-views.ts";
import { draftFromForm } from "./draft-form.ts";
import { page } from "./html.ts";
import { loadSharedDictionaries, translator } from "./labels.ts";

export interface StaffWebDeps {
  review: ReviewService;
  publishing: PublishingService;
  store: StaffStore;
  /** 本地演示用的会话解析；生产由 G02 提供。 */
  resolvePrincipal(req: Request): Promise<{ principal: StaffPrincipal | null; csrf: string }>;
  canCreateForms(p: StaffPrincipal): Promise<boolean>;
  orgName: string;
  idem: () => string;
}

const HTML = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; form-action 'self'; frame-ancestors 'none'" };

export function createStaffWeb(deps: StaffWebDeps) {
  const shared = loadSharedDictionaries();
  const css = readFileSync(new URL("./staff.css", import.meta.url), "utf8");

  return async function handle(req: Request): Promise<Response | null> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/staff")) return null;
    if (url.pathname === "/staff/staff.css") return new Response(css, { headers: { "Content-Type": "text/css; charset=utf-8" } });
    const { principal, csrf } = await deps.resolvePrincipal(req);
    const cookieLang = /(?:^|;\s*)a2a_lang=([^;]+)/.exec(req.headers.get("Cookie") ?? "")?.[1];
    const chosen = url.searchParams.get("lang") ?? cookieLang ?? null;
    const locale: Locale = isLocale(chosen) ? chosen : negotiateLocale(req.headers.get("Accept-Language"), LOCALES, "zh-CN");
    const t = translator(locale, shared);
    const headers: Record<string, string> = { ...HTML, "Content-Language": locale };
    if (isLocale(url.searchParams.get("lang"))) headers["Set-Cookie"] = "a2a_lang=" + locale + "; Path=/staff; SameSite=Lax";

    const shell = (title: string, body: string, notice?: { tone: "info" | "success" | "attention" | "danger"; text: string }) =>
      new Response(
        page({
          locale,
          title,
          org: deps.orgName,
          nav: [
            { href: "/staff/inbox?lang=" + locale, label: t("review.inbox") },
            { href: "/staff/forms?lang=" + locale, label: t("staff.forms") },
          ],
          body,
          notice,
          currentPath: url.pathname + url.search,
          skipLabel: t("a11y.skip"),
          langLabel: t("nav.language"),
        }),
        { status: 200, headers },
      );
    const redirect = (to: string) => new Response(null, { status: 303, headers: { Location: to, "Cache-Control": "no-store" } });
    const errorPage = (e: unknown) => {
      const err = e instanceof StaffError ? e : new StaffError(500, "INTERNAL_ERROR");
      const res = shell(t("staff.title"), "<h1>" + err.status + "</h1>", { tone: "danger", text: t("error." + err.code) || err.code });
      return new Response(res.body, { status: err.status, headers });
    };

    const seg = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const method = req.method.toUpperCase();
    try {
      if (!principal) throw new StaffError(401, "UNAUTHENTICATED");
      let form: URLSearchParams | null = null;
      if (method === "POST") {
        form = new URLSearchParams(await req.text());
        if (form.get("csrf") !== csrf || !csrf) throw new StaffError(403, "CSRF_INVALID");
      }
      const idemHeaders = () => ({ "Idempotency-Key": form?.get("idem") || deps.idem() });
      void idemHeaders;

      // ---- 收件箱 ----
      if (url.pathname === "/staff" || url.pathname === "/staff/inbox") {
        const status = url.searchParams.get("status") || undefined;
        const filter: InboxFilter = {
          status: status as ReviewStatus | undefined,
          slug: url.searchParams.get("slug") || undefined,
          caseId: url.searchParams.get("caseId") || undefined,
          todo: url.searchParams.get("todo") === "1",
          cursor: url.searchParams.get("cursor") || undefined,
        };
        const res = await deps.review.inbox(principal, filter);
        const forms = [...new Set((await deps.store.listForms(principal.tenantId)).map((f) => f.slug))];
        return shell(t("review.inbox"), renderInbox(t, locale, res.items, filter, res.nextCursor, forms));
      }

      // ---- 受限原件 ----
      if (seg[1] === "files" && seg[2] && seg[3] === "submissions" && seg[4] && seg[5] === "files" && seg[6] && method === "GET") {
        const file = await deps.review.openFile(principal, seg[2], seg[4], seg[6]);
        return new Response(file.bytes as BodyInit, {
          headers: { "Content-Type": file.mediaType, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox", "Content-Disposition": 'inline; filename="' + file.fileName.replace(/[^\w.\- ]+/g, "_") + '"' },
        });
      }

      // ---- 单据详情与处理 ----
      if (seg[1] === "cases" && seg[2]) {
        const caseId = seg[2];
        if (seg[3] === "submissions" && seg[4] && method === "GET") {
          const d = await deps.review.submission(principal, caseId, seg[4], locale);
          const f = await deps.store.getFormBySlug(principal.tenantId, d.slug);
          const reviewers = (f?.roles ?? []).filter((r) => r.role === "REVIEWER").map((r) => ({ id: r.principalId, label: r.principalId }));
          const noticeCode = url.searchParams.get("done");
          return new Response(
            shell(caseId, renderCaseDetail(t, d, { csrf, locale, reviewers, idem: deps.idem }), noticeCode ? { tone: "success", text: "✓" } : undefined).body,
            { status: 200, headers },
          );
        }
        if (method === "POST" && form && seg[3]) {
          const version = Number(form.get("version"));
          const receiptId = form.get("receiptId") ?? "";
          if (seg[3] === "corrections") await deps.review.requestCorrection(principal, caseId, { version, keys: form.getAll("keys"), reason: form.get("reason") ?? "" });
          else if (seg[3] === "accept") await deps.review.accept(principal, caseId, { version });
          else if (seg[3] === "assign") await deps.review.assign(principal, caseId, { reviewerId: form.get("reviewerId"), version, reason: form.get("reason") ?? "" });
          else if (seg[3] === "resolve-exception") await deps.review.resolveException(principal, caseId, { version, correctionId: form.get("correctionId"), note: form.get("note") ?? "" });
          else throw new StaffError(404, "NOT_FOUND");
          const c = await deps.store.getCase(principal.tenantId, caseId);
          const latest = c?.submissions[c.submissions.length - 1]?.receiptId ?? receiptId;
          return redirect("/staff/cases/" + encodeURIComponent(caseId) + "/submissions/" + encodeURIComponent(latest) + "?lang=" + locale + "&done=1");
        }
        throw new StaffError(404, "NOT_FOUND");
      }

      // ---- 表单管理 ----
      if (seg[1] === "forms") {
        if (!seg[2]) {
          if (method === "POST" && form) {
            const created = await deps.publishing.createForm(principal, { template: form.get("template"), slug: form.get("slug") }, await deps.canCreateForms(principal));
            return redirect("/staff/forms/" + encodeURIComponent(String(created.slug)) + "?lang=" + locale);
          }
          const list = await deps.publishing.listForms(principal);
          return shell(t("staff.forms"), renderFormList(t, locale, list, csrf, deps.idem));
        }
        const slug = seg[2];
        const back = "/staff/forms/" + encodeURIComponent(slug) + "?lang=" + locale;
        if (seg[3] === "qr.svg" && method === "GET") {
          const svg = await deps.publishing.qr(principal, slug);
          return new Response(svg, { headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox" } });
        }
        if (!seg[3] && method === "GET") {
          const info = await deps.publishing.getDraft(principal, slug);
          let share: { url: string } | undefined;
          if (info.latestVersion > 0) share = { url: (await deps.publishing.share(principal, slug)).url };
          const cases = await deps.store.listCases(principal.tenantId);
          const affected = cases.filter((c) => c.slug === slug && c.formVersion < info.latestVersion).length;
          const notice = url.searchParams.get("err");
          return new Response(
            shell(slug, renderEditor(t, { csrf, locale, idem: deps.idem, slug, draftRevision: info.draftRevision, draft: info.draft, latestVersion: info.latestVersion, acceptingNew: info.acceptingNew, channels: info.channels, publishCheck: info.publishCheck, share, affectedOlderCases: affected }), notice ? { tone: "danger", text: t("error." + notice) || notice } : undefined).body,
            { status: 200, headers },
          );
        }
        if (method === "POST" && form) {
          const draftRevision = Number(form.get("draftRevision"));
          try {
            if (seg[3] === "draft") {
              const info = await deps.publishing.getDraft(principal, slug);
              await deps.publishing.updateDraft(principal, slug, { draftRevision, draft: draftFromForm(form, info.draft) });
              return redirect(back);
            }
            if (seg[3] === "preview") {
              const pv = await deps.publishing.preview(principal, slug, { draftRevision });
              return shell(t("publish.preview"), renderPreview(t, locale, slug, pv.scenarios, pv.issues));
            }
            if (seg[3] === "publish") { await deps.publishing.publish(principal, slug, { draftRevision }); return redirect(back); }
            if (seg[3] === "pause" || seg[3] === "resume") { await deps.publishing.pause(principal, slug, seg[3] === "pause"); return redirect(back); }
            if (seg[3] === "channels") {
              const ch = form.get("channel");
              if (ch !== "mcp" && ch !== "a2a") throw new StaffError(400, "INVALID_REQUEST");
              await deps.publishing.setChannel(principal, slug, ch, form.get("enabled") === "true");
              return redirect(back);
            }
          } catch (e) {
            if (e instanceof StaffError && (e.code === "PUBLISH_CHECK_FAILED" || e.code === "REVISION_CONFLICT" || e.code === "CHANNEL_NOT_VERIFIED")) return redirect(back + "&err=" + e.code);
            throw e;
          }
        }
        throw new StaffError(404, "NOT_FOUND");
      }
      throw new StaffError(404, "NOT_FOUND");
    } catch (e) {
      return errorPage(e);
    }
  };
}
