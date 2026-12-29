import type { WorkerEnv } from "@a2aform/contracts";
import {
  constantTimeEqual, formatSetSessionCookie, generateRandomToken, negotiateLocale, parseCookies,
  sanitizeReturnTo, SESSION_COOKIE_NAME, type Locale, type CustomDomainService, type SessionManager,
} from "../../../../packages/adapters/identity/src/index.ts";
import { loginUiLocale } from "./routes.ts";

const csrfCookie = "__Host-a2aform-invite-csrf";
const windowMs = 5 * 60 * 1000;
const maxFormBytes = 16 * 1024;
const codeFormat = /^[A-Za-z0-9_-]{43}$/;
const copy = {
  "zh-CN": {
    title: "登录 A2A Form", label: "一次性邀请码", hint: "请粘贴机构发给你的邀请码。请勿交给 AI 或转发给他人。",
    submit: "登录", invalid: "无法登录。请检查邀请码，或向机构申请新码。", limit: "尝试次数过多，请在 5 分钟后重试。",
  },
  en: {
    title: "Sign in to A2A Form", label: "One-time invitation code", hint: "Paste the code from your organization. Keep it private, even from your AI.",
    submit: "Sign in", invalid: "Unable to sign in. Check your code or ask your organization for a new one.", limit: "Too many attempts. Try again in 5 minutes.",
  },
  ja: {
    title: "A2A Form にログイン", label: "使い切りの招待コード", hint: "所属先から届いたコードを貼り付けてください。AI や他の人に共有しないでください。",
    submit: "ログイン", invalid: "ログインできません。コードを確認するか、所属先に再発行を依頼してください。", limit: "試行回数が多すぎます。5 分後にもう一度お試しください。",
  },
  es: {
    title: "Accede a A2A Form", label: "Código de invitación de un solo uso", hint: "Pega el código de tu organización. No lo compartas con otras personas ni con tu IA.",
    submit: "Acceder", invalid: "No se pudo iniciar sesión. Verifica el código o pide otro a tu organización.", limit: "Demasiados intentos. Vuelve a intentarlo en 5 minutos.",
  },
};

function safeTarget(input: string | null, url: URL): string {
  const path = sanitizeReturnTo(input);
  if (path.length > 4096 || /\p{Cc}/u.test(path)) return "/";
  const target = new URL(path, url.origin);
  if (target.origin !== url.origin || /^\/(?:\/|%2f|%5c)/i.test(target.pathname) || target.searchParams.has("code")) return "/";
  return target.pathname + target.search + target.hash;
}

function form(locale: Locale, returnTo: string, status = 200): Response {
  const text = copy[locale];
  const csrf = generateRandomToken(32);
  const escaped = returnTo.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const warning = status === 200 ? "" : `<p role="alert">${status === 429 ? text.limit : text.invalid}</p>`;
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "content-language": locale,
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    "referrer-policy": "same-origin",
    "x-content-type-options": "nosniff",
    "set-cookie": `${csrfCookie}=${csrf}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=600`,
  });
  if (status === 429) headers.set("retry-after", "300");
  return new Response(`<!doctype html><html lang="${locale}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${text.title}</title>
<style>
body{font:1rem/1.55 system-ui,sans-serif;color:#19342b;background:#fbfcfa;margin:0}
main{max-width:25rem;margin:clamp(3rem,15vh,10rem) auto;padding:0 1.5rem}
h1{font-size:1.75rem;line-height:1.25}p{color:#4a6058}p[role=alert]{color:#983416}
label{font-weight:600}input,button{display:block;box-sizing:border-box;font:inherit;padding:.8rem;width:100%;border-radius:.65rem}
input{margin:.4rem 0 1rem;border:1px solid #788f84}button{background:#2c624f;color:white;border:0;cursor:pointer}
:focus-visible{outline:3px solid #367e67;outline-offset:3px}
</style></head><body><main><h1>${text.title}</h1>
<p id="hint">${text.hint}</p>${warning}
<form method="post" action="/auth/invite">
<input type="hidden" name="csrf" value="${csrf}">
<input type="hidden" name="returnTo" value="${escaped}">
<input type="hidden" name="lang" value="${locale}">
<label for="code">${text.label}</label>
<input id="code" type="password" name="code" aria-describedby="hint" maxlength="43" autocomplete="one-time-code" required>
<button type="submit">${text.submit}</button></form></main></body></html>`, { status, headers });
}

async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}

async function parseForm(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  let size = 0;
  let body = "";
  const decoder = new TextDecoder();
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > maxFormBytes) {
      await reader.cancel();
      return null;
    }
    body += decoder.decode(chunk.value, { stream: true });
  }
  const params = new URLSearchParams(body + decoder.decode());
  const remaining = new Set(["csrf", "code", "returnTo", "lang"]);
  let valid = true;
  params.forEach((_, key) => { if (!remaining.delete(key)) valid = false; });
  return valid ? params : null;
}

type Database = NonNullable<WorkerEnv["DB"]>;

async function withinLimit(db: Database, tenant: string, request: Request): Promise<boolean> {
  const client = request.headers.get("cf-connecting-ip") ?? "unknown";
  const key = await digest(tenant + "\n" + client);
  const now = Date.now();
  // Remove a bounded number of expired counters as new ones are created.
  const [, result] = await db.batch<{ attempts: number }>([
    db.prepare("DELETE FROM invite_login_limits WHERE rowid IN (SELECT rowid FROM invite_login_limits WHERE window_start <= ?1 LIMIT 8)")
      .bind(now - windowMs),
    db.prepare(`INSERT INTO invite_login_limits (tenant_id, client_hash, window_start, attempts) VALUES (?1, ?2, ?3, 1)
      ON CONFLICT (tenant_id, client_hash) DO UPDATE SET
        attempts = CASE WHEN window_start <= ?4 THEN 1 ELSE attempts + 1 END,
        window_start = CASE WHEN window_start <= ?4 THEN ?3 ELSE window_start END
      RETURNING attempts`).bind(tenant, key, now, now - windowMs),
  ]);
  return !!result?.success && (result.results[0]?.attempts ?? Infinity) <= 10;
}

interface InviteDeps {
  domainService: CustomDomainService;
  sessionManager: SessionManager;
}

/** Opt-in only. No automatic registration, role changes, or URL credentials. */
export async function handleInviteLogin(
  request: Request,
  env: WorkerEnv & { INVITE_LOGIN?: string },
  deps: InviteDeps,
): Promise<Response | null> {
  if (env.INVITE_LOGIN !== "true") return null;
  const url = new URL(request.url);
  const login = url.pathname === "/auth/login";
  if (!login && url.pathname !== "/auth/invite") return null;
  let locale = negotiateLocale(loginUiLocale(url, url.searchParams.get("returnTo")) ?? request.headers.get("accept-language"));
  if (request.method !== (login ? "GET" : "POST")) {
    return new Response(null, { status: 405, headers: { allow: login ? "GET" : "POST", "cache-control": "no-store" } });
  }
  const reject = (status: number) => new Response(copy[locale].invalid, {
    status, headers: { "cache-control": "no-store", "content-language": locale, "referrer-policy": "no-referrer" },
  });
  if (url.searchParams.has("code")) return reject(400);
  if (!env.DB) return reject(503);
  const rawHost = request.headers.get("host") ?? url.host;
  if (url.protocol !== "https:" || rawHost.toLowerCase().replace(/:443$/, "") !== url.host) return reject(403);
  try {
    const resolved = await deps.domainService.resolveTenantByHost(rawHost, url.protocol).catch(() => null);
    if (!resolved) return reject(403);
    if (login) return form(locale, safeTarget(url.searchParams.get("returnTo"), url));

    const fetchSite = request.headers.get("sec-fetch-site");
    if (request.headers.get("origin") !== url.origin || (fetchSite && fetchSite !== "same-origin")) return reject(403);
    const body = await parseForm(request);
    if (!body) return reject(400);
    const cookies = parseCookies(request.headers.get("cookie"));
    const csrf = cookies[csrfCookie] ?? "";
    if (!codeFormat.test(csrf) || !constantTimeEqual(csrf, body.get("csrf") ?? "")) return reject(403);
    const lang = body.get("lang");
    if (lang) locale = negotiateLocale(lang);
    const returnTo = safeTarget(body.get("returnTo"), url);
    const tenantId = resolved.tenant.tenantId;
    if (!await withinLimit(env.DB, tenantId, request)) return form(locale, returnTo, 429);
    const code = body.get("code") ?? "";
    if (!codeFormat.test(code)) return form(locale, returnTo, 401);

    // Authorization and one-time consumption are a single conditional write.
    // If session creation fails afterwards, a new invite is required.
    const hash = await digest(code);
    const member = await env.DB.prepare(`UPDATE login_invites SET used_at = ?1
      WHERE tenant_id = ?2 AND code_hash = ?3 AND issued_at <= ?1 AND expires_at > ?1
        AND used_at IS NULL AND revoked_at IS NULL
        AND EXISTS (SELECT 1 FROM principals p JOIN tenants t ON p.tenant_id = t.tenant_id
          JOIN tenant_hosts h ON h.tenant_id = t.tenant_id
          WHERE p.tenant_id = ?2 AND p.principal_id = login_invites.principal_id
            AND p.kind = 'USER' AND p.disabled_at IS NULL AND t.enabled = 1
            AND h.hostname = ?4 AND h.state = 'ACTIVE' AND h.verified_at IS NOT NULL AND h.https_enabled = 1)
      RETURNING principal_id`).bind(Date.now(), tenantId, hash, resolved.host.hostname)
      .first<{ principal_id: string }>();
    if (!member) return form(locale, returnTo, 401);
    const session = await deps.sessionManager.createUserSession(tenantId, member.principal_id, cookies[SESSION_COOKIE_NAME]);
    const headers = new Headers({ location: returnTo, "cache-control": "no-store", "referrer-policy": "no-referrer" });
    headers.append("set-cookie", formatSetSessionCookie(session.sessionId, 8 * 3600));
    headers.append("set-cookie", `${csrfCookie}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
    return new Response(null, { status: 303, headers });
  } catch {
    return reject(503);
  }
}
