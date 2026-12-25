/**
 * Staging / Preview 1-Click Demo Role Sign-In & Real Form Quick-Publish.
 *
 * Strictly disabled when APP_ENV === "production" or when DEMO_ROLE_LOGIN !== "true",
 * preserving 100% of existing OIDC / offline-local-account / loopback test behaviours.
 * When enabled on a staging preview deployment (e.g. https://a2aform.com):
 *   - GET  /auth/login              -> sleek 4-locale role picker HTML page (supports returnTo & /oauth/authorize)
 *   - POST /auth/demo-role-login    -> creates real D1 session + CSRF token for chosen demo principal
 *   - POST /api/v1/demo/quick-publish -> publishes a Builder form definition to D1 so /f/{slug} works live
 */
import type { D1DatabaseLike, WorkerEnv } from "@a2aform/contracts";
import {
  LOCAL_SESSION_COOKIE_NAME,
  formatSetSessionCookie,
  negotiateLocale,
  parseSessionCookie,
  type CustomDomainService,
  type IdentityStore,
  type Locale,
  type SessionManager,
} from "../../../packages/adapters/identity/src/index.ts";
import { safeReturnTo } from "./local-accounts.ts";

export function demoRoleLoginEnabled(env: WorkerEnv): boolean {
  return env.DEMO_ROLE_LOGIN === "true" && env.APP_ENV !== "production";
}

interface DemoRoleSpec {
  principalId: string;
  badge: Record<Locale, string>;
  title: Record<Locale, string>;
  desc: Record<Locale, string>;
  tenantRole?: "TENANT_ADMIN" | "FORM_ADMIN";
  formRoles?: Array<"REVIEWER" | "SPECIALIST" | "EDITOR">;
}

const DEMO_ROLES: DemoRoleSpec[] = [
  {
    principalId: "u_linxia",
    badge: { "zh-CN": "申请人 A", en: "Applicant A", ja: "申請者 A", es: "Solicitante A" },
    title: { "zh-CN": "林夏 · 个人申请人", en: "Lin Xia · Applicant", ja: "林夏 · 申請者", es: "Lin Xia · Solicitante" },
    desc: {
      "zh-CN": "体验表单填报、草稿保存、AI 授权、附件上传、预检、本人确认回执与补件重提。",
      en: "Fill forms, save drafts, grant AI access, upload files, run precheck, confirm submission, and amend.",
      ja: "フォーム記入、下書き保存、AI 委任、添付アップロード、事前検査、本人確認と補正を体験。",
      es: "Complete formularios, guarde borradores, autorice IA, suba archivos, valide y confirme envíos.",
    },
  },
  {
    principalId: "r_hr1",
    badge: { "zh-CN": "经办审核", en: "Intake Reviewer", ja: "審査担当", es: "Revisor" },
    title: { "zh-CN": "青屿人事 · 经办审核员", en: "Qingyu HR · Intake Reviewer", ja: "青嶼人事 · 受付審査担当", es: "RR. HH. · Revisor de solicitudes" },
    desc: {
      "zh-CN": "进入经办收件台审核已提交办件、发起单项退回补件、核验材料收齐与自定义域名。",
      en: "Review submitted cases in the Intake Console, request single-field corrections, and mark complete.",
      ja: "受付コンソールで提出案件を審査し、項目別の差し戻し補正や書類受領完了を処理。",
      es: "Revise solicitudes enviadas, pida subsanaciones puntuales y marque expedientes completos.",
    },
    tenantRole: "TENANT_ADMIN",
    formRoles: ["REVIEWER"],
  },
  {
    principalId: "ed_hr",
    badge: { "zh-CN": "表单管理员", en: "Form Builder Admin", ja: "フォーム管理者", es: "Admin de formularios" },
    title: { "zh-CN": "表单架构师 · 创建与发布", en: "Form Architect · Builder & Publisher", ja: "フォーム設計者 · 作成と公開", es: "Arquitecto · Creador y publicador" },
    desc: {
      "zh-CN": "在可视化设计器与表单管理后台创建、配置条件规则并发布真实可访问的 /f/{slug} 表单。",
      en: "Design forms, configure visual rules, and publish live /f/{slug} intake endpoints.",
      ja: "ビジュアルビルダーでフォームや条件ルールを作成し、/f/{slug} として公開。",
      es: "Diseñe formularios, configure reglas condicionales y publique enlaces /f/{slug} reales.",
    },
    tenantRole: "FORM_ADMIN",
    formRoles: ["EDITOR"],
  },
  {
    principalId: "u_chen",
    badge: { "zh-CN": "申请人 B（隔离对照）", en: "Applicant B (Isolation)", ja: "申請者 B（分離検証）", es: "Solicitante B (Aislamiento)" },
    title: { "zh-CN": "陈工 · 独立申请人", en: "Chen · Second Applicant", ja: "陳 · 別申請者", es: "Chen · Segundo solicitante" },
    desc: {
      "zh-CN": "用于验证申请人之间的数据严格隔离（无法读取他人草稿、附件或回执）。",
      en: "Verify strict applicant-level data isolation across drafts, attachments, and receipts.",
      ja: "申請者間のデータ分離（他者の下書きや添付ファイルへのアクセス遮断）を検証。",
      es: "Verifique el aislamiento estricto de datos entre distintos solicitantes.",
    },
  },
];

const PAGE_COPY: Record<Locale, {
  back: string;
  envPill: string;
  heading: string;
  sub: string;
  returnHint: string;
  signInBtn: string;
  oidcNote: string;
  langLabel: string;
}> = {
  "zh-CN": {
    back: "← 返回全球模板中心",
    envPill: "预发布沙盒体验环境 · 虚构身份",
    heading: "选择体验角色一键登录",
    sub: "当前环境启用免密沙盒角色切换，方便直接体验正式表单办理、AI OAuth 2.1 授权、设计器真实发布与经办退补全闭环。",
    returnHint: "登录后将自动跳转至：",
    signInBtn: "以此角色进入 →",
    oidcNote: "生产环境使用标准企业 OIDC / SSO / Passkey 身份源认证；预发布体验身份仅限虚构测试数据。",
    langLabel: "界面语言",
  },
  en: {
    back: "← Back to Template Center",
    envPill: "Staging Sandbox · Synthetic Personas",
    heading: "One-Click Sandbox Role Sign-In",
    sub: "Select a synthetic persona to test end-to-end form filing, AI OAuth 2.1 delegation, live form publishing, and staff review.",
    returnHint: "After sign-in you will continue to:",
    signInBtn: "Continue as this role →",
    oidcNote: "Production deployments enforce enterprise OIDC / SSO / Passkey authentication. Do not enter real personal data.",
    langLabel: "Language",
  },
  ja: {
    back: "← テンプレートセンターへ戻る",
    envPill: "ステージング検証環境 · 架空ロール",
    heading: "体験ロールを選択してワンクリックログイン",
    sub: "架空のロールを切り替えて、正式フォーム申請、AI OAuth 2.1 委任、フォーム公開、受付審査を一気通貫で体験できます。",
    returnHint: "ログイン後の遷移先：",
    signInBtn: "このロールで続行 →",
    oidcNote: "本番環境では組織の OIDC / SSO / Passkey 認証を使用します。実在の個人情報は入力しないでください。",
    langLabel: "表示言語",
  },
  es: {
    back: "← Volver al Centro de Plantillas",
    envPill: "Entorno Sandbox · Roles sintéticos",
    heading: "Inicio rápido con rol de demostración",
    sub: "Elija un rol sintético para probar trámites completos, delegación OAuth 2.1 para IA, publicación real y revisión.",
    returnHint: "Después de iniciar sesión irá a:",
    signInBtn: "Continuar con este rol →",
    oidcNote: "En producción se exige autenticación empresarial OIDC / SSO / Passkey. Use solo datos ficticios.",
    langLabel: "Idioma",
  },
};

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pickUiLang(url: URL, request: Request): Locale {
  const q = url.searchParams.get("lang");
  if (q === "zh-CN" || q === "en" || q === "ja" || q === "es") return q;
  const rt = url.searchParams.get("returnTo");
  if (rt && rt.startsWith("/")) {
    try {
      const inner = new URL(rt, "https://local.invalid").searchParams.get("lang");
      if (inner === "zh-CN" || inner === "en" || inner === "ja" || inner === "es") return inner;
    } catch {
      /* ignore */
    }
  }
  const cookie = request.headers.get("cookie") ?? "";
  const m = /(?:^|;\s*)a2aform_lang=([^;]+)/.exec(cookie);
  if (m?.[1]) {
    const c = decodeURIComponent(m[1]);
    if (c === "zh-CN" || c === "en" || c === "ja" || c === "es") return c;
  }
  return negotiateLocale(request.headers.get("accept-language"));
}

function renderDemoLoginHtml(lang: Locale, returnTo: string): string {
  const c = PAGE_COPY[lang];
  const langLinks = (["zh-CN", "en", "ja", "es"] as Locale[])
    .map((code) => {
      const label = code === "zh-CN" ? "简体中文" : code === "en" ? "English" : code === "ja" ? "日本語" : "Español";
      const href = `/auth/login?returnTo=${encodeURIComponent(returnTo)}&lang=${encodeURIComponent(code)}`;
      const active = code === lang;
      return `<a class="lang-pill${active ? " active" : ""}" href="${esc(href)}">${esc(label)}</a>`;
    })
    .join("");

  const cards = DEMO_ROLES.map(
    (r) => `
      <form method="POST" action="/auth/demo-role-login" class="role-form">
        <input type="hidden" name="principalId" value="${esc(r.principalId)}" />
        <input type="hidden" name="returnTo" value="${esc(returnTo)}" />
        <input type="hidden" name="lang" value="${esc(lang)}" />
        <button type="submit" class="role-card">
          <div class="role-top">
            <span class="role-badge">${esc(r.badge[lang])}</span>
            <code class="role-id">${esc(r.principalId)}</code>
          </div>
          <div class="role-title">${esc(r.title[lang])}</div>
          <div class="role-desc">${esc(r.desc[lang])}</div>
          <div class="role-cta">${esc(c.signInBtn)}</div>
        </button>
      </form>`,
  ).join("");

  return `<!doctype html>
<html lang="${esc(lang)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(c.heading)} · A2A Form</title>
  <style>
    :root {
      --bg: #f6f8fa;
      --surface: #ffffff;
      --ink: #0f172a;
      --muted: #475569;
      --subtle: #64748b;
      --primary: #0d6e63;
      --primary-hover: #09574e;
      --primary-soft: #ecfdf5;
      --border: #e2e8f0;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.6;
    }
    .topbar {
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      padding: 0 24px;
      height: 56px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    .back-link {
      color: var(--ink);
      text-decoration: none;
      font-weight: 600;
      font-size: 14px;
    }
    .back-link:hover { color: var(--primary); }
    .lang-bar { display: flex; gap: 6px; flex-wrap: wrap; }
    .lang-pill {
      text-decoration: none;
      font-size: 12px;
      padding: 4px 10px;
      border-radius: 999px;
      color: var(--muted);
      border: 1px solid var(--border);
      background: var(--surface);
    }
    .lang-pill.active {
      background: var(--primary);
      color: #fff;
      border-color: var(--primary);
      font-weight: 600;
    }
    main {
      max-width: 880px;
      margin: 40px auto;
      padding: 0 20px 48px;
    }
    .env-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 600;
      color: var(--primary);
      background: var(--primary-soft);
      padding: 4px 12px;
      border-radius: 999px;
      margin-bottom: 12px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 28px;
      letter-spacing: -0.02em;
    }
    .sub {
      margin: 0 0 16px;
      color: var(--muted);
      font-size: 15px;
    }
    .target-box {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: var(--muted);
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 6px 12px;
      margin-bottom: 24px;
    }
    .target-box code {
      color: var(--primary);
      font-weight: 600;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
      gap: 16px;
    }
    .role-form { margin: 0; display: flex; }
    .role-card {
      width: 100%;
      text-align: left;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 20px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 8px;
      font: inherit;
      color: inherit;
      transition: border-color 0.15s ease, box-shadow 0.15s ease, transform 0.12s ease;
    }
    .role-card:hover, .role-card:focus-visible {
      border-color: var(--primary);
      box-shadow: 0 8px 24px rgba(13, 110, 99, 0.08);
      transform: translateY(-1px);
      outline: none;
    }
    .role-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .role-badge {
      font-size: 12px;
      font-weight: 600;
      color: var(--primary);
      background: var(--primary-soft);
      padding: 2px 10px;
      border-radius: 6px;
    }
    .role-id {
      font-size: 12px;
      color: var(--subtle);
    }
    .role-title {
      font-size: 17px;
      font-weight: 700;
      color: var(--ink);
    }
    .role-desc {
      font-size: 13.5px;
      color: var(--muted);
      flex: 1;
    }
    .role-cta {
      margin-top: 6px;
      font-size: 13.5px;
      font-weight: 600;
      color: var(--primary);
    }
    .footnote {
      margin-top: 24px;
      font-size: 12.5px;
      color: var(--subtle);
    }
    @media (max-width: 600px) {
      .topbar { height: auto; padding: 12px 16px; flex-wrap: wrap; }
      .grid { grid-template-columns: 1fr; }
      h1 { font-size: 22px; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <a class="back-link" href="/catalog?lang=${esc(lang)}">${esc(c.back)}</a>
    <div class="lang-bar" aria-label="${esc(c.langLabel)}">${langLinks}</div>
  </header>
  <main>
    <div class="env-pill">${esc(c.envPill)}</div>
    <h1>${esc(c.heading)}</h1>
    <p class="sub">${esc(c.sub)}</p>
    <div class="target-box">
      <span>${esc(c.returnHint)}</span>
      <code>${esc(returnTo)}</code>
    </div>
    <div class="grid">${cards}</div>
    <p class="footnote">${esc(c.oidcNote)}</p>
  </main>
</body>
</html>`;
}

export async function handleDemoRoleRoutes(
  request: Request,
  env: WorkerEnv,
  deps: {
    db: D1DatabaseLike | null;
    store: IdentityStore;
    domainService: CustomDomainService;
    sessionManager: SessionManager;
  },
): Promise<Response | null> {
  if (!demoRoleLoginEnabled(env)) return null;
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (url.pathname === "/auth/login" && (method === "GET" || method === "HEAD")) {
    const lang = pickUiLang(url, request);
    const returnTo = safeReturnTo(url.searchParams.get("returnTo"));
    try {
      await deps.domainService.resolveTenantByHost(request.headers.get("host") ?? url.host, url.protocol);
    } catch {
      return null;
    }
    return new Response(method === "HEAD" ? null : renderDemoLoginHtml(lang, returnTo), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-language": lang,
      },
    });
  }

  if (url.pathname !== "/auth/demo-role-login") return null;
  if (method !== "POST") {
    return new Response(JSON.stringify({ code: "METHOD_NOT_ALLOWED", message: "Use POST." }), {
      status: 405,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }

  const origin = request.headers.get("origin");
  const selfOrigins = new Set([
    url.origin.toLowerCase(),
    `${url.protocol}//${(request.headers.get("host") ?? url.host).toLowerCase()}`,
  ]);
  if (origin && (origin === "null" || !selfOrigins.has(origin.toLowerCase()))) {
    return new Response(JSON.stringify({ code: "CROSS_ORIGIN_LOGIN", message: "Cross-origin login refused." }), {
      status: 403,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }

  const wantsJson =
    (request.headers.get("content-type") ?? "").includes("application/json") ||
    (request.headers.get("accept") ?? "").includes("application/json");
  let principalId = "";
  let returnToRaw: string | null;
  let langRaw: string | null;

  if ((request.headers.get("content-type") ?? "").includes("application/json")) {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    principalId = typeof body.principalId === "string" ? body.principalId.trim() : "";
    returnToRaw = typeof body.returnTo === "string" ? body.returnTo : null;
    langRaw = typeof body.lang === "string" ? body.lang : null;
  } else {
    const form = await request.formData().catch(() => null);
    principalId = String(form?.get("principalId") ?? "").trim();
    returnToRaw = form?.get("returnTo") != null ? String(form.get("returnTo")) : null;
    langRaw = form?.get("lang") != null ? String(form.get("lang")) : null;
  }

  const role = DEMO_ROLES.find((r) => r.principalId === principalId);
  if (!role) {
    return new Response(JSON.stringify({ code: "INVALID_DEMO_ROLE", message: "Unknown demo persona." }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }

  let tenantId: string;
  try {
    const resolved = await deps.domainService.resolveTenantByHost(request.headers.get("host") ?? url.host, url.protocol);
    tenantId = resolved.tenant.tenantId;
  } catch {
    return new Response(JSON.stringify({ code: "UNKNOWN_HOST", message: "Unverified tenant host." }), {
      status: 404,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }

  const now = Math.floor(Date.now() / 1000);
  if (deps.db) {
    await deps.db
      .prepare("INSERT OR IGNORE INTO principals (tenant_id, principal_id, disabled_at, kind) VALUES (?1, ?2, NULL, 'USER')")
      .bind(tenantId, role.principalId)
      .run();
    if (role.tenantRole) {
      await deps.db
        .prepare("INSERT OR REPLACE INTO tenant_roles (tenant_id, principal_id, role, granted_at, granted_by) VALUES (?1, ?2, ?3, ?4, ?2)")
        .bind(tenantId, role.principalId, role.tenantRole, now)
        .run();
    }
    if (role.formRoles?.length) {
      for (const fr of role.formRoles) {
        await deps.db
          .prepare("INSERT OR IGNORE INTO form_roles (tenant_id, form_id, principal_id, role) VALUES (?1, 'form_relocation', ?2, ?3)")
          .bind(tenantId, role.principalId, fr)
          .run();
      }
    }
  } else {
    const existing = await deps.store.getPrincipal(tenantId, role.principalId);
    if (!existing) {
      await deps.store.putPrincipal({ tenantId, principalId: role.principalId, kind: "USER", disabledAt: null });
    }
  }

  const previous = parseSessionCookie(request.headers.get("cookie"));
  const session = await deps.sessionManager.createUserSession(tenantId, role.principalId, previous);
  const headers = new Headers({ "cache-control": "no-store" });
  headers.append("set-cookie", formatSetSessionCookie(session.sessionId, 8 * 3600));
  if (url.protocol === "http:") {
    headers.append(
      "set-cookie",
      `${LOCAL_SESSION_COOKIE_NAME}=${session.sessionId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800`,
    );
  }

  const returnTo = safeReturnTo(returnToRaw);
  if (wantsJson) {
    headers.set("content-type", "application/json; charset=utf-8");
    return new Response(
      JSON.stringify({
        authenticated: true,
        tenantId,
        principalId: role.principalId,
        csrfToken: session.csrfToken,
        returnTo,
      }),
      { status: 200, headers },
    );
  }

  let target = returnTo;
  if (
    langRaw &&
    (langRaw === "zh-CN" || langRaw === "en" || langRaw === "ja" || langRaw === "es") &&
    !target.startsWith("/oauth/") &&
    !/[?&]lang=/.test(target)
  ) {
    target += (target.includes("?") ? "&" : "?") + "lang=" + encodeURIComponent(langRaw);
  }
  headers.set("location", target);
  return new Response(null, { status: 303, headers });
}

/**
 * Publishes a Visual Builder FormDefinitionSpec into live D1 `forms` + `form_versions`
 * so `https://<origin>/f/<slug>` immediately renders and accepts drafts/simulations on the same domain.
 */
export async function handleBuilderQuickPublish(
  request: Request,
  env: WorkerEnv,
  deps: {
    db: D1DatabaseLike | null;
    domainService: CustomDomainService;
    principalId: string | null;
  },
): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return new Response(JSON.stringify({ code: "METHOD_NOT_ALLOWED", message: "Use POST." }), {
      status: 405,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
  if (!deps.db) {
    return new Response(JSON.stringify({ code: "SERVICE_UNAVAILABLE", message: "Database unavailable." }), {
      status: 503,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
  if (!deps.principalId && !demoRoleLoginEnabled(env) && env.APP_ENV !== "local") {
    return new Response(JSON.stringify({ code: "UNAUTHENTICATED", message: "Sign in required to publish forms." }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }

  const url = new URL(request.url);
  let tenantId = "t_qingyu";
  try {
    const resolved = await deps.domainService.resolveTenantByHost(request.headers.get("host") ?? url.host, url.protocol);
    tenantId = resolved.tenant.tenantId;
  } catch {
    /* fallback to default demo tenant in local/demo mode */
  }

  const payload = (await request.json().catch(() => ({}))) as {
    slug?: string;
    title?: Record<string, string> | string;
    purpose?: string;
    recipient?: string;
    allowAnonymous?: boolean;
    fields?: Array<Record<string, unknown>>;
  };

  const rawSlug = String(payload.slug ?? "custom-form")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const slug = rawSlug.length >= 2 ? rawSlug : `form-${Date.now().toString(36)}`;
  const formId = `form_${slug.replace(/-/g, "_")}`;
  const actorId = deps.principalId ?? "ed_hr";
  const now = Math.floor(Date.now() / 1000);

  const pickText = (v: unknown, fallback: string, loc: Locale): string => {
    if (typeof v === "string" && v.trim()) return v.trim();
    if (v && typeof v === "object") {
      const rec = v as Record<string, string>;
      return rec[loc] || rec["zh-CN"] || rec.en || Object.values(rec)[0] || fallback;
    }
    return fallback;
  };

  const mapFieldType = (t: string): string => {
    if (t === "textarea") return "textarea";
    if (t === "date") return "date";
    if (t === "integer" || t === "decimal" || t === "money" || t === "percentage" || t === "number") return "number";
    if (t === "boolean" || t === "consent") return "boolean";
    if (t === "radio" || t === "select" || t === "country") return "select";
    if (t === "file" || t === "image" || t === "attachment") return "attachment";
    if (t === "repeatableGroup" || t === "group") return "group";
    return "text";
  };

  const buildManifestForLocale = (loc: Locale, version: number) => {
    const rawFields = Array.isArray(payload.fields) && payload.fields.length > 0
      ? payload.fields
      : [{ key: "fullName", type: "text", label: { "zh-CN": "申请人姓名", en: "Full Name", ja: "氏名", es: "Nombre completo" }, required: true }];

    const fields = rawFields
      .filter((f) => f && typeof f.key === "string" && f.type !== "computed")
      .map((f) => {
        const mappedType = mapFieldType(String(f.type ?? "text"));
        const base: Record<string, unknown> = {
          key: String(f.key),
          type: mappedType,
          label: pickText(f.label, String(f.key), loc),
          required: Boolean(f.required),
          webOnly: Boolean(f.webOnly),
          pasteAllowed: f.aiFillAllowed !== false && mappedType !== "attachment",
        };
        const help = pickText(f.helpText ?? f.description, "", loc);
        if (help) base.help = help;
        if (mappedType === "select") {
          const opts = Array.isArray(f.options) && f.options.length > 0
            ? f.options.map((o: Record<string, unknown>) => ({
                value: String(o.value ?? "opt"),
                label: pickText(o.label, String(o.value ?? "opt"), loc),
              }))
            : [
                { value: "option_a", label: loc === "en" ? "Option A" : "选项 A" },
                { value: "option_b", label: loc === "en" ? "Option B" : "选项 B" },
              ];
          base.options = opts;
        }
        if (mappedType === "attachment") {
          base.acceptedMediaTypes = ["application/pdf", "image/jpeg", "image/png"];
          base.maxBytes = 10_485_760;
          base.pasteAllowed = false;
        }
        if (mappedType === "group") {
          base.minItems = typeof f.groupMinItems === "number" ? f.groupMinItems : 0;
          base.maxItems = typeof f.groupMaxItems === "number" ? f.groupMaxItems : 5;
          base.fields = [
            {
              key: "itemName",
              type: "text",
              label: loc === "en" ? "Item Name" : "项目名称",
              required: true,
              webOnly: false,
              pasteAllowed: true,
            },
          ];
        }
        return base;
      });

    return {
      specVersion: "a2a-form/0.1",
      slug,
      formVersion: version,
      locale: loc,
      availableLocales: ["zh-CN", "en", "ja", "es"],
      title: pickText(payload.title, slug, loc),
      purpose: payload.purpose?.trim() || (loc === "en" ? "Online structured intake form." : "在线结构化业务申报与材料受理。"),
      recipient: payload.recipient?.trim() || (loc === "en" ? "A2A Form Organization Intake" : "机构业务受理中心"),
      allowAnonymous: Boolean(payload.allowAnonymous),
      capabilities: { web: true, mcp: true, a2a: true, pasteBack: true },
      fields,
      rules: [],
      endpoints: {
        entry: `/f/${slug}`,
        manifest: `/api/v1/forms/${slug}/manifest`,
        createCase: `/api/v1/forms/${slug}/cases`,
        listMyCases: `/api/v1/forms/${slug}/cases`,
        mcp: "/mcp",
        a2aCard: "/.well-known/agent-card.json",
      },
    };
  };

  const existingVer = await deps.db
    .prepare("SELECT COALESCE(MAX(form_version), 0) AS v FROM form_versions WHERE tenant_id = ?1 AND form_id = ?2")
    .bind(tenantId, formId)
    .first<{ v: number }>();
  const nextVersion = Number(existingVer?.v ?? 0) + 1;

  const zh = buildManifestForLocale("zh-CN", nextVersion);
  const definition = {
    ...zh,
    locales: {
      "zh-CN": zh,
      en: buildManifestForLocale("en", nextVersion),
      ja: buildManifestForLocale("ja", nextVersion),
      es: buildManifestForLocale("es", nextVersion),
    },
  };

  await deps.db
    .prepare("INSERT OR IGNORE INTO principals (tenant_id, principal_id, disabled_at, kind) VALUES (?1, ?2, NULL, 'USER')")
    .bind(tenantId, actorId)
    .run();
  await deps.db
    .prepare("INSERT OR REPLACE INTO forms (tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled) VALUES (?1, ?2, ?3, 1, 1, 1)")
    .bind(tenantId, formId, slug)
    .run();
  await deps.db
    .prepare("INSERT OR REPLACE INTO form_versions (tenant_id, form_id, form_version, definition_json, published_at) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(tenantId, formId, nextVersion, JSON.stringify(definition), now)
    .run();
  await deps.db
    .prepare("INSERT OR REPLACE INTO form_drafts (tenant_id, form_id, draft_version, definition_json, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
    .bind(tenantId, formId, nextVersion, JSON.stringify(definition), actorId, now)
    .run();
  await deps.db
    .prepare("INSERT OR IGNORE INTO form_roles (tenant_id, form_id, principal_id, role) VALUES (?1, ?2, 'r_hr1', 'REVIEWER'), (?1, ?2, 'sp_hr', 'SPECIALIST'), (?1, ?2, ?3, 'EDITOR')")
    .bind(tenantId, formId, actorId)
    .run();
  await deps.db
    .prepare("INSERT OR REPLACE INTO form_routing_policies (tenant_id, form_id, default_reviewer_id, default_specialist_id, reviewer_role, updated_at) VALUES (?1, ?2, 'r_hr1', 'sp_hr', 'REVIEWER', ?3)")
    .bind(tenantId, formId, now)
    .run();

  const liveUrl = `${url.origin}/f/${slug}`;
  return new Response(
    JSON.stringify({
      published: true,
      slug,
      formVersion: nextVersion,
      url: liveUrl,
      manifestUrl: `${url.origin}/api/v1/forms/${slug}/manifest`,
    }),
    {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}
