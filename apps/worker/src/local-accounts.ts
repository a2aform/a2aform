/**
 * Local username/password accounts for offline / self-hosted intranet deployments (AF-032).
 *
 * Enabled only when APP_ENV=selfhosted and LOCAL_ACCOUNTS=true (see offline-mode.ts).
 * Accounts live in D1 (migration 0006_local_accounts.sql) and map to existing principals,
 * so roles and permissions are exactly those of the mapped principal. Sessions are the
 * existing server-side browser sessions.
 *
 * Routes (only when enabled; otherwise they fall through to the normal behaviour):
 *   GET  /auth/login                 -> server-rendered sign-in page (zh-CN, en, ja, es)
 *   POST /auth/local-account/login   -> verify username/password, create session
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
import { localAccountsEnabled } from "./offline-mode.ts";

export const PBKDF2_ITERATIONS = 600_000;
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_SECONDS = 15 * 60;
export const CLIENT_MAX_FAILURES = 30;
export const CLIENT_WINDOW_SECONDS = 15 * 60;
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;

const enc = new TextEncoder();

function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function unb64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, key, 256);
  return new Uint8Array(bits);
}

/** Format: pbkdf2-sha256$<iterations>$<salt b64>$<hash b64>. Same format as scripts/offline/local-accounts.mjs. */
export async function hashPassword(password: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, iterations);
  return ["pbkdf2-sha256", String(iterations), b64(salt), b64(hash)].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 5_000_000) return false;
  let salt: Uint8Array;
  let expected: Uint8Array;
  try {
    salt = unb64(parts[2]!);
    expected = unb64(parts[3]!);
  } catch {
    return false;
  }
  const actual = await pbkdf2(password, salt, iterations);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i]! ^ expected[i]!;
  return diff === 0;
}

// A fixed dummy hash used to equalise timing when the username does not exist.
let dummyHash: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword("dummy-password-" + crypto.randomUUID());
  return dummyHash;
}

export function normalizeUsername(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const u = raw.trim().toLowerCase();
  return USERNAME_RE.test(u) ? u : null;
}

/** Only same-origin relative paths are accepted as return targets. */
export function safeReturnTo(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\") || /[\r\n]/.test(raw)) return "/";
  if (raw.startsWith("/auth/")) return "/";
  return raw;
}

type Lang = Locale;
const LANGS: Lang[] = ["zh-CN", "en", "ja", "es"];
function pickLang(url: URL, request: Request): Lang {
  const q = url.searchParams.get("lang");
  if (q && (LANGS as string[]).includes(q)) return q as Lang;
  const rt = url.searchParams.get("returnTo");
  if (rt) {
    try {
      const inner = new URL(rt, "http://x.invalid").searchParams.get("lang");
      if (inner && (LANGS as string[]).includes(inner)) return inner as Lang;
    } catch { /* ignore */ }
  }
  return negotiateLocale(request.headers.get("accept-language"));
}

const T: Record<string, Record<Lang, string>> = {
  title: { "zh-CN": "登录", en: "Sign in", ja: "サインイン", es: "Iniciar sesión" },
  intro: {
    "zh-CN": "请使用本机构的本地账号登录。",
    en: "Sign in with your organization's local account.",
    ja: "組織のローカルアカウントでサインインしてください。",
    es: "Inicie sesión con la cuenta local de su organización.",
  },
  username: { "zh-CN": "用户名", en: "Username", ja: "ユーザー名", es: "Usuario" },
  password: { "zh-CN": "密码", en: "Password", ja: "パスワード", es: "Contraseña" },
  submit: { "zh-CN": "登录", en: "Sign in", ja: "サインイン", es: "Iniciar sesión" },
  invalid: {
    "zh-CN": "用户名或密码不正确。",
    en: "The username or password is incorrect.",
    ja: "ユーザー名またはパスワードが正しくありません。",
    es: "El usuario o la contraseña no son correctos.",
  },
  locked: {
    "zh-CN": "登录失败次数过多，请稍后再试。",
    en: "Too many failed sign-in attempts. Please try again later.",
    ja: "サインインの失敗が続いたため、しばらくしてから再度お試しください。",
    es: "Demasiados intentos fallidos. Vuelva a intentarlo más tarde.",
  },
  forbidden: {
    "zh-CN": "无法处理此登录请求。",
    en: "This sign-in request could not be processed.",
    ja: "このサインイン要求は処理できませんでした。",
    es: "No se pudo procesar esta solicitud de inicio de sesión.",
  },
  language: { "zh-CN": "语言", en: "Language", ja: "言語", es: "Idioma" },
};
const LANG_NAMES: Record<Lang, string> = { "zh-CN": "简体中文", en: "English", ja: "日本語", es: "Español" };

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function renderLoginPage(opts: { lang: Lang; returnTo: string; error?: "invalid" | "locked" | "forbidden"; username?: string }): string {
  const { lang } = opts;
  const t = (k: string) => T[k]![lang];
  const links = LANGS.map((l) => {
    const href = "/auth/login?returnTo=" + encodeURIComponent(opts.returnTo) + "&lang=" + encodeURIComponent(l);
    return l === lang ? '<span aria-current="true">' + esc(LANG_NAMES[l]) + "</span>" : '<a href="' + esc(href) + '" lang="' + l + '">' + esc(LANG_NAMES[l]) + "</a>";
  }).join(" · ");
  const err = opts.error ? '<p class="err" role="alert" data-testid="login-error" data-error="' + opts.error + '">' + esc(t(opts.error)) + "</p>" : "";
  return "<!doctype html>\n<html lang=\"" + lang + "\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
    "<meta name=\"robots\" content=\"noindex\"><title>" + esc(t("title")) + " · A2A Form</title><style>" +
    "body{font-family:system-ui,-apple-system,'Segoe UI',sans-serif;margin:0;background:#f6f7f9;color:#1d2330}" +
    "main{max-width:420px;margin:48px auto;padding:24px;background:#fff;border:1px solid #dde1e7;border-radius:12px}" +
    "h1{font-size:1.35rem;margin:0 0 8px}label{display:block;margin:14px 0 4px;font-weight:600}" +
    "input{width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #b8bfca;border-radius:8px;font-size:1rem}" +
    "button{margin-top:18px;width:100%;padding:10px;border:0;border-radius:8px;background:#1f4fd1;color:#fff;font-size:1rem;cursor:pointer}" +
    ".err{background:#fdecec;border:1px solid #f0b4b4;border-radius:8px;padding:10px}.langs{margin-top:18px;font-size:.9rem}" +
    "</style></head><body><main><h1>" + esc(t("title")) + "</h1><p>" + esc(t("intro")) + "</p>" + err +
    '<form method="post" action="/auth/local-account/login" data-testid="local-login-form">' +
    '<input type="hidden" name="returnTo" value="' + esc(opts.returnTo) + '"><input type="hidden" name="lang" value="' + lang + '">' +
    '<label for="username">' + esc(t("username")) + '</label><input id="username" name="username" data-testid="login-username" autocomplete="username" required maxlength="64" value="' + esc(opts.username ?? "") + '">' +
    '<label for="password">' + esc(t("password")) + '</label><input id="password" name="password" data-testid="login-password" type="password" autocomplete="current-password" required maxlength="256">' +
    '<button type="submit" data-testid="login-submit">' + esc(t("submit")) + "</button></form>" +
    '<nav class="langs" aria-label="' + esc(t("language")) + '">' + links + "</nav></main></body></html>\n";
}

function htmlResponse(html: string, status = 200, extra?: Headers): Response {
  const headers = extra ?? new Headers();
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("content-language", /<html lang="([^"]+)"/.exec(html)?.[1] ?? "zh-CN");
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "same-origin");
  headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  return new Response(html, { status, headers });
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface AccountRow {
  tenant_id: string;
  username: string;
  principal_id: string;
  password_hash: string;
  disabled_at: number | null;
  failed_attempts: number;
  locked_until: number | null;
}

export interface LocalAccountDeps {
  db: D1DatabaseLike | null;
  store: IdentityStore;
  domainService: CustomDomainService;
  sessionManager: SessionManager;
}

/**
 * Returns a Response for local-account routes, or null when the feature is disabled or the
 * path is not handled here (the caller continues with the normal routing).
 */
export async function handleLocalAccountRoutes(request: Request, env: WorkerEnv, deps: LocalAccountDeps): Promise<Response | null> {
  if (!localAccountsEnabled(env)) return null;
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const path = url.pathname;

  if (path === "/auth/login" && method === "GET") {
    const lang = pickLang(url, request);
    const returnTo = safeReturnTo(url.searchParams.get("returnTo"));
    try {
      await deps.domainService.resolveTenantByHost(request.headers.get("host") ?? url.host, url.protocol);
    } catch {
      return null; // unknown host: keep the existing error behaviour
    }
    return htmlResponse(renderLoginPage({ lang, returnTo }));
  }

  if (path !== "/auth/local-account/login") return null;
  if (method !== "POST") return jsonResponse({ code: "METHOD_NOT_ALLOWED", message: "Use POST." }, 405);
  if (!deps.db) return jsonResponse({ code: "SERVICE_UNCONFIGURED", message: "Database unavailable." }, 503);

  const wantsJson = (request.headers.get("content-type") ?? "").includes("application/json");
  let username: string;
  let password: string;
  let returnToRaw: string | null;
  let langRaw: string | null = null;
  if (wantsJson) {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    username = typeof body.username === "string" ? body.username : "";
    password = typeof body.password === "string" ? body.password : "";
    returnToRaw = typeof body.returnTo === "string" ? body.returnTo : null;
  } else {
    const form = await request.formData().catch(() => null);
    username = String(form?.get("username") ?? "");
    password = String(form?.get("password") ?? "");
    returnToRaw = form?.get("returnTo") != null ? String(form.get("returnTo")) : null;
    langRaw = form?.get("lang") != null ? String(form.get("lang")) : null;
  }
  const langUrl = new URL(url);
  if (langRaw && (LANGS as string[]).includes(langRaw)) langUrl.searchParams.set("lang", langRaw);
  const lang = pickLang(langUrl, request);
  const returnTo = safeReturnTo(returnToRaw);

  const fail = (kind: "invalid" | "locked" | "forbidden", status: number, code: string) => {
    if (wantsJson) return jsonResponse({ code, message: T[kind]![lang] }, status);
    return htmlResponse(renderLoginPage({ lang, returnTo, error: kind, username: username.slice(0, 64) }), status);
  };

  // Cross-site login CSRF protection: a browser POST must come from this origin.
  const origin = request.headers.get("origin");
  const selfOrigins = new Set([url.origin, url.protocol + "//" + (request.headers.get("host") ?? url.host).toLowerCase()]);
  if (origin && origin !== "null" && !selfOrigins.has(origin.toLowerCase())) return fail("forbidden", 403, "CROSS_ORIGIN_LOGIN");
  if (origin === "null") return fail("forbidden", 403, "CROSS_ORIGIN_LOGIN");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (!origin && fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return fail("forbidden", 403, "CROSS_ORIGIN_LOGIN");

  let tenantId: string;
  try {
    const resolved = await deps.domainService.resolveTenantByHost(request.headers.get("host") ?? url.host, url.protocol);
    tenantId = resolved.tenant.tenantId;
  } catch {
    return fail("forbidden", 404, "UNKNOWN_HOST");
  }

  const db = deps.db;
  const now = Math.floor(Date.now() / 1000);
  const clientAddr = request.headers.get("cf-connecting-ip") ?? "unknown";
  const clientKey = await sha256Hex(clientAddr);
  const throttle = await db.prepare("SELECT failures, window_start, locked_until FROM local_login_throttle WHERE tenant_id = ?1 AND client_key = ?2")
    .bind(tenantId, clientKey).first<{ failures: number; window_start: number; locked_until: number | null }>();
  if (throttle?.locked_until && throttle.locked_until > now) return fail("locked", 429, "LOGIN_TEMPORARILY_LOCKED");

  const normUser = normalizeUsername(username);
  const account = normUser
    ? await db.prepare("SELECT tenant_id, username, principal_id, password_hash, disabled_at, failed_attempts, locked_until FROM local_accounts WHERE tenant_id = ?1 AND username = ?2")
        .bind(tenantId, normUser).first<AccountRow>()
    : null;

  const recordClientFailure = async () => {
    const inWindow = throttle && now - throttle.window_start < CLIENT_WINDOW_SECONDS;
    const failures = (inWindow ? throttle!.failures : 0) + 1;
    const windowStart = inWindow ? throttle!.window_start : now;
    const lockedUntil = failures >= CLIENT_MAX_FAILURES ? now + LOCK_SECONDS : null;
    await db.prepare("INSERT INTO local_login_throttle (tenant_id, client_key, failures, window_start, locked_until) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(tenant_id, client_key) DO UPDATE SET failures = ?3, window_start = ?4, locked_until = ?5")
      .bind(tenantId, clientKey, failures, windowStart, lockedUntil).run();
  };

  if (!account) {
    await verifyPassword(password, await getDummyHash());
    await recordClientFailure();
    return fail("invalid", 401, "INVALID_CREDENTIALS");
  }
  if (account.locked_until && account.locked_until > now) {
    await verifyPassword(password, await getDummyHash());
    await recordClientFailure();
    return fail("locked", 429, "LOGIN_TEMPORARILY_LOCKED");
  }

  const principal = await deps.store.getPrincipal(tenantId, account.principal_id);
  const usable = !account.disabled_at && !!principal && !principal.disabledAt && principal.kind === "USER";
  const ok = (await verifyPassword(password.slice(0, 1024), account.password_hash)) && usable && password.length <= 1024;
  if (!ok) {
    // Count from zero again once a previous lock has expired.
    const base = account.locked_until && account.locked_until <= now ? 0 : account.failed_attempts;
    const attempts = base + 1;
    const lockedUntil = attempts >= MAX_FAILED_ATTEMPTS ? now + LOCK_SECONDS : null;
    await db.prepare("UPDATE local_accounts SET failed_attempts = ?3, locked_until = ?4, updated_at = ?5 WHERE tenant_id = ?1 AND username = ?2")
      .bind(tenantId, account.username, attempts, lockedUntil, now).run();
    await recordClientFailure();
    return lockedUntil ? fail("locked", 429, "LOGIN_TEMPORARILY_LOCKED") : fail("invalid", 401, "INVALID_CREDENTIALS");
  }

  await db.prepare("UPDATE local_accounts SET failed_attempts = 0, locked_until = NULL, last_login_at = ?3, updated_at = ?3 WHERE tenant_id = ?1 AND username = ?2")
    .bind(tenantId, account.username, now).run();
  if (throttle) await db.prepare("DELETE FROM local_login_throttle WHERE tenant_id = ?1 AND client_key = ?2").bind(tenantId, clientKey).run();

  const previous = parseSessionCookie(request.headers.get("cookie"));
  const session = await deps.sessionManager.createUserSession(tenantId, account.principal_id, previous);
  const headers = new Headers();
  headers.append("set-cookie", formatSetSessionCookie(session.sessionId, 8 * 3600));
  if (url.protocol === "http:") {
    // Plain-HTTP offline intranet: browsers drop Secure __Host- cookies over http on non-loopback hosts.
    headers.append("set-cookie", LOCAL_SESSION_COOKIE_NAME + "=" + session.sessionId + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800");
  }
  if (wantsJson) {
    const res = jsonResponse({ authenticated: true, tenantId, principalId: account.principal_id, csrfToken: session.csrfToken, returnTo }, 200);
    const h = new Headers(res.headers);
    headers.forEach((v, k) => h.append(k, v));
    return new Response(res.body, { status: 200, headers: h });
  }
  let target = returnTo;
  if (lang && !/[?&]lang=/.test(target)) target += (target.includes("?") ? "&" : "?") + "lang=" + encodeURIComponent(lang);
  headers.set("location", target);
  headers.set("cache-control", "no-store");
  return new Response(null, { status: 303, headers });
}
