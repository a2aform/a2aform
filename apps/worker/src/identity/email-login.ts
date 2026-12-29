import type { WorkerEnv } from "@a2aform/contracts";
import {
  base64UrlEncode, constantTimeEqual, formatSetSessionCookie, generateRandomToken, negotiateLocale, parseCookies,
  sanitizeReturnTo, SESSION_COOKIE_NAME, type Locale, type CustomDomainService, type SessionManager,
} from "../../../../packages/adapters/identity/src/index.ts";
import { configuredMailProvider } from "../../../../packages/adapters/notify/mail.ts";
import { loginUiLocale } from "./routes.ts";
import { csrfCookie, mailboxCookie, privateCookie, emailCopy, emailForm } from "./email-login-ui.ts";

type Database = NonNullable<WorkerEnv["DB"]>;
type EmailEnv = WorkerEnv & {
  EMAIL_LOGIN?: string;
  EMAIL_LOGIN_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
};
interface LoginDeps {
  domainService: CustomDomainService;
  sessionManager: SessionManager;
}
const minute = 60000;
const encoder = new TextEncoder();

function safeTarget(raw: string | null, url: URL): string {
  const path = sanitizeReturnTo(raw);
  if (path.length > 4096 || /\p{Cc}/u.test(path)) return "/";
  const target = new URL(path, url.origin);
  if (target.origin !== url.origin || /^\/(?:\/|%2f|%5c|auth\/)/i.test(target.pathname) || target.searchParams.has("code")) return "/";
  return target.pathname + target.search + target.hash;
}

function normalizeMailbox(raw: string | null): string | null {
  const value = raw?.trim().toLowerCase();
  if (!value || value.length > 254) return null;
  const [local, domain, more] = value.split("@");
  if (!local || local.length > 64 || !domain || more !== undefined) return null;
  if (!/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/.test(local)) return null;
  if (!domain.includes(".") || domain.split(".").some(s => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))) return null;
  return value;
}

async function parseForm(request: Request, send: boolean): Promise<URLSearchParams | null> {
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
    if (size > 16384) {
      await reader.cancel();
      return null;
    }
    body += decoder.decode(chunk.value, { stream: true });
  }
  const params = new URLSearchParams(body + decoder.decode());
  const remaining = new Set(["csrf", "returnTo", "lang", ...(send ? ["email", "cf-turnstile-response"] : ["code"])]);
  let valid = true;
  params.forEach((_, key) => { if (!remaining.delete(key)) valid = false; });
  return valid ? params : null;
}

// Uniform eight decimal digits, including leading zeroes.
function otp(): string {
  const value = new Uint32Array(1);
  do { crypto.getRandomValues(value); } while (value[0]! >= 4200000000);
  return String(value[0]! % 100000000).padStart(8, "0");
}

async function keyedDigest(secret: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
  return async (...parts: string[]) => base64UrlEncode(new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(JSON.stringify(parts))),
  ));
}
type Digest = Awaited<ReturnType<typeof keyedDigest>>;

async function checkWidget(secret: string, response: string | null, hostname: string): Promise<boolean> {
  if (!response || response.length > 2048) return false;
  const result = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({secret, response}),
  });
  if (!result.ok) return false;
  const check = await result.json() as { success?: boolean; action?: string; hostname?: string };
  return check.success === true && check.hostname === hostname && check.action === "login";
}

async function applyLimits(db: Database, digest: Digest, ip: string, address: string, send: boolean): Promise<number> {
  const now = Date.now();
  const groups: [string, string, number, number][] = send
    ? [["ip", ip, 20, 15], ["mail", address, 5, 60], ["cooldown", address, 1, 1], ["total", "service", 500, 60]]
    : [["ip", ip, 40, 10], ["mail", address, 15, 10], ["total", "service", 2000, 10]];
  const counters = await Promise.all(groups.map(async ([kind, id, , minutes]) =>
    db.prepare(`INSERT INTO email_login_limits(bucket, until_ms, attempts) VALUES (?1, ?2, 1)
      ON CONFLICT(bucket) DO UPDATE SET
        attempts = CASE WHEN until_ms <= ?3 THEN 1 ELSE attempts + 1 END,
        until_ms = CASE WHEN until_ms <= ?3 THEN ?2 ELSE until_ms END
      RETURNING attempts, until_ms`)
      .bind(await digest("limits", send ? "send" : "verify", kind, id), now + minute * minutes, now),
  ));
  const results = await db.batch<{ attempts: number; until_ms: number }>([
    ...counters,
    db.prepare("DELETE FROM email_login_limits WHERE rowid IN (SELECT rowid FROM email_login_limits WHERE until_ms <= ?1 LIMIT 16)").bind(now),
    db.prepare("DELETE FROM email_login_challenges WHERE rowid IN (SELECT rowid FROM email_login_challenges WHERE expires_at <= ?1 LIMIT 16)").bind(now),
  ]);
  return Math.max(...groups.map(([, , max], index) => {
    const row = results[index]?.results[0];
    if (!row || !results[index]?.success) throw new Error("Login counters unavailable");
    return row.attempts > max ? Math.ceil((row.until_ms - now) / 1000) : 0;
  }));
}

// D1 batches serialize first use. An existing verified mapping is never reassigned.
// Policy notification addresses, invitations and OIDC claims are NOT identity sources here.
async function member(db: Database, tenant: string, email: string, locale: Locale, hostname: string): Promise<string | null> {
  const id = "u_" + crypto.randomUUID().replaceAll("-", "");
  const now = Date.now();
  const results = await db.batch<{ principal_id: string }>([
    db.prepare(`INSERT INTO principals (tenant_id, principal_id, kind)
       SELECT ?1, ?2, 'USER' WHERE NOT EXISTS
       (SELECT 1 FROM verified_emails WHERE tenant_id=?1 AND email=?3)`).bind(tenant, id, email),
    db.prepare(`INSERT INTO verified_emails (tenant_id, principal_id, email, locale, verified_at)
       SELECT ?1, ?2, ?3, ?4, ?5 WHERE NOT EXISTS
       (SELECT 1 FROM verified_emails WHERE tenant_id=?1 AND email=?3)`).bind(tenant, id, email, locale, now),
    db.prepare(`UPDATE verified_emails SET locale=?1, verified_at=?2
       WHERE tenant_id=?3 AND email=?4 AND EXISTS (
         SELECT 1 FROM principals p JOIN tenants t ON t.tenant_id=p.tenant_id
           JOIN tenant_hosts h ON h.tenant_id=t.tenant_id
         WHERE p.tenant_id=?3 AND p.principal_id=verified_emails.principal_id AND p.kind='USER'
           AND p.disabled_at IS NULL AND t.enabled=1 AND h.hostname=?5 AND h.state='ACTIVE'
           AND h.verified_at IS NOT NULL AND h.https_enabled=1)
       RETURNING principal_id`).bind(locale, now, tenant, email, hostname),
  ]);
  return results[2]?.results[0]?.principal_id ?? null;
}

/** Public email sign-in on a verified tenant origin, enabled explicitly per deployment. */
export async function handleEmailLogin(
  request: Request, env: EmailEnv, deps: LoginDeps,
): Promise<Response | null> {
  if (env.EMAIL_LOGIN !== "true") return null;
  const url = new URL(request.url);
  const login = url.pathname === "/auth/login";
  const send = url.pathname === "/auth/email/send";
  if (!login && !send && url.pathname !== "/auth/email/verify") return null;
  let locale = negotiateLocale(loginUiLocale(url, url.searchParams.get("returnTo")) ?? request.headers.get("accept-language"));
  const reject = (status: number) => new Response(emailCopy[locale][status === 503 ? "unavailable" : "security"], {
    status, headers: { "cache-control": "no-store", "content-language": locale, "referrer-policy": "no-referrer" },
  });
  if (request.method !== (login ? "GET" : "POST")) return new Response(null,
    { status: 405, headers: { allow: login ? "GET" : "POST", "cache-control": "no-store" } });
  if (url.searchParams.has("code") || url.searchParams.has("email") || (!login && url.search)) return reject(400);
  const db = env.DB;
  const secret = env.EMAIL_LOGIN_SECRET;
  const siteKey = env.TURNSTILE_SITE_KEY;
  const widgetSecret = env.TURNSTILE_SECRET_KEY;
  const mail = configuredMailProvider(env);
  if (!db || !secret || secret.length < 43 || mail.name === "disabled" || Boolean(siteKey) !== Boolean(widgetSecret)) return reject(503);
  const host = request.headers.get("host") ?? url.host;
  if (url.protocol !== "https:" || host.toLowerCase().replace(/:443$/, "") !== url.host) return reject(403);
  try {
    const resolved = await deps.domainService.resolveTenantByHost(host, url.protocol).catch(() => null);
    if (!resolved) return reject(403);
    const tenant = resolved.tenant.tenantId;
    if (login) return emailForm({locale, returnTo: safeTarget(url.searchParams.get("returnTo"), url), csrf: generateRandomToken(32), siteKey});
    const site = request.headers.get("sec-fetch-site");
    if (request.headers.get("origin") !== url.origin || (site && site !== "same-origin")) return reject(403);
    const form = await parseForm(request, send);
    if (!form) return reject(400);
    const cookies = parseCookies(request.headers.get("cookie"));
    const csrf = cookies[csrfCookie] ?? "";
    if (!/^[A-Za-z0-9_-]{43}$/.test(csrf) || !constantTimeEqual(csrf, form.get("csrf") ?? "")) return reject(403);
    const language = form.get("lang");
    if (language) locale = negotiateLocale(language);
    const returnTo = safeTarget(form.get("returnTo"), url);
    const first = {locale, returnTo, csrf, siteKey};
    const mailbox = normalizeMailbox(send ? form.get("email") : decodeURIComponent(cookies[mailboxCookie] ?? ""));
    if (!mailbox) return emailForm(first, 400, send ? "badAddress" : "invalid");
    if (send && widgetSecret && !await checkWidget(widgetSecret, form.get("cf-turnstile-response"), url.hostname)) {
      return emailForm(first, 403, "security");
    }
    const digest = await keyedDigest(secret);
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    const retry = await applyLimits(db, digest, ip, mailbox, send);
    if (retry > 0) return emailForm({ ...first, mailbox: send ? undefined : mailbox }, 429, "limited", retry);
    const addressKey = await digest("address", tenant, mailbox);
    const nonce = send ? generateRandomToken(32) : csrf;
    const challenge = await digest("challenge", tenant, url.origin, addressKey, nonce, returnTo);
    const code = send ? otp() : form.get("code") ?? "";
    const hash = await digest("code", challenge, code);
    const now = Date.now();
    if (send) {
      const t = emailCopy[locale];
      const result = await mail.send({
        eventId: "login_" + crypto.randomUUID(), to: mailbox, subject: t.subject,
        text: `${t.subject}\n\n${code}\n\n${t.hint}\n\n${t.note}`,
      });
      if (result.outcome !== "SENT") return emailForm(first, 503, "unavailable");
      await db.prepare(`INSERT INTO email_login_challenges
        (tenant_id, mailbox_hash, challenge_hash, code_hash, issued_at, expires_at) VALUES (?1,?2,?3,?4,?5,?6)
        ON CONFLICT(tenant_id, mailbox_hash) DO UPDATE SET
          challenge_hash=excluded.challenge_hash, code_hash=excluded.code_hash,
          issued_at=excluded.issued_at, expires_at=excluded.expires_at, attempts=0, used_at=NULL
        WHERE excluded.issued_at > email_login_challenges.issued_at`)
        .bind(tenant, addressKey, challenge, hash, now, now + 10 * minute).run();
      return emailForm({locale, returnTo, csrf: nonce, mailbox});
    }
    // A single conditional write burns each guess and permits one winner even on concurrent POSTs.
    const attempted = await db.prepare(`UPDATE email_login_challenges
       SET attempts=attempts+1, used_at=CASE WHEN code_hash=?1 THEN ?2 ELSE NULL END
       WHERE tenant_id=?3 AND mailbox_hash=?4 AND challenge_hash=?5 AND attempts<5
         AND issued_at<=?2 AND expires_at>?2 AND used_at IS NULL
       RETURNING used_at`).bind(hash, now, tenant, addressKey, challenge).first<{used_at:number|null}>();
    if (attempted?.used_at !== now) return emailForm({...first, mailbox}, 401, "invalid");
    const principal = await member(db, tenant, mailbox, locale, resolved.host.hostname);
    if (!principal) return emailForm(first, 401, "invalid");
    const session = await deps.sessionManager.createUserSession(tenant, principal, cookies[SESSION_COOKIE_NAME]);
    const headers = new Headers({ location: returnTo, "cache-control": "no-store", "referrer-policy": "no-referrer" });
    headers.append("set-cookie", formatSetSessionCookie(session.sessionId, 8 * 3600));
    headers.append("set-cookie", privateCookie(csrfCookie, ""));
    headers.append("set-cookie", privateCookie(mailboxCookie, ""));
    return new Response(null, {status: 303, headers});
  } catch {
    return reject(503);
  }
}
