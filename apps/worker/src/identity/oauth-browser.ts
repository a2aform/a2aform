// Standard OAuth 2.1 authorization endpoints for generic MCP clients:
// RFC 8414 authorization server metadata, RFC 7591 dynamic client registration,
// and a browser-usable GET /oauth/authorize that ties into the existing OIDC login
// and the applicant's own consent. The legacy JSON POST /oauth/authorize used by the
// web application is unchanged.

export type OAuthLocale = "zh-CN" | "en" | "ja" | "es";

export const AGENT_SCOPES = [
  "form.read",
  "case.read",
  "case.write",
  "attachment.write",
  "case.check",
  "confirmation.request",
] as const;

export interface RegisteredOAuthClient {
  tenantId: string;
  clientId: string;
  clientName: string;
  clientUri: string | null;
  redirectUris: string[];
  createdAt: number;
  /** SHA-256 prefix of the registering IP (never the raw address); used for per-IP quotas. */
  registeredIpHash?: string | null;
  /** Last time the client reached the consent page or completed an authorization (ms). */
  lastUsedAt?: number | null;
}

export interface ConsentFormOption {
  formId: string;
  slug: string;
  titles: Partial<Record<OAuthLocale, string>>;
  recipient: Partial<Record<OAuthLocale, string>>;
  /** In-memory fallback only: mirrors the published definition's visibility rules. */
  visibility?: "public" | "private";
  allowedApplicants?: string[] | null;
}

// ---------------------------------------------------------------------------
// Dynamic registration limits
// ---------------------------------------------------------------------------

export const REGISTRATION_LIMITS = {
  /** Registrations allowed per client IP per window. */
  perIp: 20,
  /** Registrations allowed per organization (tenant) per window. */
  perTenant: 200,
  windowMs: 60 * 60 * 1000,
  /** Maximum stored registrations per organization; oldest unused ones are dropped first. */
  maxClientsPerTenant: 1000,
  /** Registrations that never completed an authorization expire after this idle period. */
  unusedTtlMs: 7 * 24 * 60 * 60 * 1000,
  /** Registrations that completed at least one authorization expire after this idle period. */
  idleTtlMs: 90 * 24 * 60 * 60 * 1000,
} as const;

export const MAX_REDIRECT_URIS = 5;
export const MAX_REDIRECT_URI_LENGTH = 512;
export const MAX_CLIENT_NAME_LENGTH = 100;

/** Minimal D1 surface used here (kept structural so tests can pass fakes). */
export interface OAuthDb {
  prepare(query: string): {
    bind(...values: unknown[]): {
      first<T = unknown>(): Promise<T | null>;
      all<T = unknown>(): Promise<{ results?: T[] }>;
      run(): Promise<unknown>;
    };
  };
}

export interface OAuthBrowserDeps {
  db: OAuthDb | null;
  /** In-memory fallback for unit tests / no-D1 isolates. */
  memoryClients?: Map<string, RegisteredOAuthClient>;
  memoryForms?: Map<string, ConsentFormOption[]>;
  /** In-memory fixed-window counters used when no D1 binding exists. */
  memoryLimits?: Map<string, { windowStart: number; count: number }>;
  /** Injectable clock (ms) for tests. */
  now?: () => number;
}

const fallbackClients = new Map<string, RegisteredOAuthClient>();
const fallbackLimits = new Map<string, { windowStart: number; count: number }>();

function nowMs(deps: OAuthBrowserDeps): number {
  return deps.now ? deps.now() : Date.now();
}

export async function hashRegistrationIp(ip: string): Promise<string> {
  const data = new TextEncoder().encode("a2aform-oauth-register:" + ip);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function bumpCounter(deps: OAuthBrowserDeps, key: string, now: number): Promise<number> {
  const windowMs = REGISTRATION_LIMITS.windowMs;
  const windowStart = Math.floor(now / windowMs) * windowMs;
  if (deps.db) {
    const row = await deps.db
      .prepare(
        "INSERT INTO oauth_registration_limits (bucket_key, window_start, count) VALUES (?1, ?2, 1) " +
          "ON CONFLICT(bucket_key) DO UPDATE SET count = CASE WHEN window_start = ?2 THEN count + 1 ELSE 1 END, window_start = ?2 " +
          "RETURNING count",
      )
      .bind(key, windowStart)
      .first<{ count: number }>();
    return row?.count ?? 1;
  }
  const map = deps.memoryLimits ?? fallbackLimits;
  const cur = map.get(key);
  const next = cur && cur.windowStart === windowStart ? cur.count + 1 : 1;
  map.set(key, { windowStart, count: next });
  return next;
}

export interface RegistrationLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/** Fixed-window rate limit for POST /oauth/register: per client IP and per organization. */
export async function checkRegistrationRateLimit(
  deps: OAuthBrowserDeps,
  tenantId: string,
  ipHash: string,
): Promise<RegistrationLimitResult> {
  const now = nowMs(deps);
  const windowMs = REGISTRATION_LIMITS.windowMs;
  const retryAfterSeconds = Math.max(1, Math.ceil(((Math.floor(now / windowMs) + 1) * windowMs - now) / 1000));
  const ipCount = await bumpCounter(deps, "ip:" + tenantId + ":" + ipHash, now);
  const tenantCount = await bumpCounter(deps, "tenant:" + tenantId, now);
  const allowed = ipCount <= REGISTRATION_LIMITS.perIp && tenantCount <= REGISTRATION_LIMITS.perTenant;
  return { allowed, retryAfterSeconds };
}

async function countTenantClients(deps: OAuthBrowserDeps, tenantId: string): Promise<number> {
  if (deps.db) {
    const row = await deps.db
      .prepare("SELECT COUNT(*) AS n FROM oauth_clients WHERE tenant_id = ?1")
      .bind(tenantId)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }
  let n = 0;
  for (const c of (deps.memoryClients ?? fallbackClients).values()) if (c.tenantId === tenantId) n++;
  return n;
}

/**
 * Keeps stored registrations per organization bounded. When the cap is reached, the
 * registrations that never completed an authorization are removed oldest first; if
 * every stored registration has been used, the new registration is refused.
 */
export async function makeRoomForClient(deps: OAuthBrowserDeps, tenantId: string): Promise<boolean> {
  const cap = REGISTRATION_LIMITS.maxClientsPerTenant;
  if ((await countTenantClients(deps, tenantId)) < cap) return true;
  if (deps.db) {
    await deps.db
      .prepare(
        "DELETE FROM oauth_clients WHERE tenant_id = ?1 AND client_id IN (" +
          "SELECT c.client_id FROM oauth_clients c WHERE c.tenant_id = ?1 AND c.last_used_at IS NULL " +
          "AND NOT EXISTS (SELECT 1 FROM agent_grants g WHERE g.tenant_id = c.tenant_id AND g.client_id = c.client_id) " +
          "ORDER BY c.created_at ASC LIMIT ?2)",
      )
      .bind(tenantId, Math.max(1, Math.ceil(cap / 10)))
      .run();
    return (await countTenantClients(deps, tenantId)) < cap;
  }
  const map = deps.memoryClients ?? fallbackClients;
  const unused = [...map.entries()]
    .filter(([, c]) => c.tenantId === tenantId && !c.lastUsedAt)
    .sort((a, b) => a[1].createdAt - b[1].createdAt)
    .slice(0, Math.max(1, Math.ceil(cap / 10)));
  for (const [k] of unused) map.delete(k);
  return (await countTenantClients(deps, tenantId)) < cap;
}

/** Records that a registered client reached consent or completed an authorization. */
export async function touchRegisteredClient(deps: OAuthBrowserDeps, tenantId: string, clientId: string): Promise<void> {
  const now = nowMs(deps);
  if (deps.db) {
    await deps.db
      .prepare("UPDATE oauth_clients SET last_used_at = ?3 WHERE tenant_id = ?1 AND client_id = ?2")
      .bind(tenantId, clientId, now)
      .run();
    return;
  }
  const c = (deps.memoryClients ?? fallbackClients).get(tenantId + "\u0000" + clientId);
  if (c) c.lastUsedAt = now;
}

/**
 * Scheduled cleanup: removes registrations that never completed an authorization and were
 * idle for unusedTtlMs, registrations idle for idleTtlMs, and stale rate-limit counters.
 */
export async function cleanupRegisteredClients(
  deps: OAuthBrowserDeps,
  now = nowMs(deps),
): Promise<{ unused: number; idle: number }> {
  const unusedBefore = now - REGISTRATION_LIMITS.unusedTtlMs;
  const idleBefore = now - REGISTRATION_LIMITS.idleTtlMs;
  if (deps.db) {
    const unused = await deps.db
      .prepare(
        "DELETE FROM oauth_clients WHERE last_used_at IS NULL AND created_at < ?1 " +
          "AND NOT EXISTS (SELECT 1 FROM agent_grants g WHERE g.tenant_id = oauth_clients.tenant_id AND g.client_id = oauth_clients.client_id)",
      )
      .bind(unusedBefore)
      .run();
    const idle = await deps.db
      .prepare("DELETE FROM oauth_clients WHERE COALESCE(last_used_at, created_at) < ?1")
      .bind(idleBefore)
      .run();
    await deps.db
      .prepare("DELETE FROM oauth_registration_limits WHERE window_start < ?1")
      .bind(now - 2 * REGISTRATION_LIMITS.windowMs)
      .run();
    const changes = (r: unknown) => Number((r as { meta?: { changes?: number } } | null)?.meta?.changes ?? 0);
    return { unused: changes(unused), idle: changes(idle) };
  }
  let unused = 0;
  let idle = 0;
  const map = deps.memoryClients ?? fallbackClients;
  for (const [k, c] of map) {
    const last = c.lastUsedAt ?? c.createdAt;
    if (last < idleBefore) {
      map.delete(k);
      idle++;
    } else if (last < unusedBefore && !c.lastUsedAt) {
      map.delete(k);
      unused++;
    }
  }
  return { unused, idle };
}

export async function putRegisteredClient(deps: OAuthBrowserDeps, client: RegisteredOAuthClient): Promise<void> {
  if (deps.db) {
    await deps.db
      .prepare(
        "INSERT INTO oauth_clients (tenant_id, client_id, client_name, client_uri, redirect_uris_json, created_at, registered_ip_hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
      )
      .bind(client.tenantId, client.clientId, client.clientName, client.clientUri, JSON.stringify(client.redirectUris), client.createdAt, client.registeredIpHash ?? null)
      .run();
    return;
  }
  (deps.memoryClients ?? fallbackClients).set(client.tenantId + "\u0000" + client.clientId, client);
}

export async function getRegisteredClient(
  deps: OAuthBrowserDeps,
  tenantId: string,
  clientId: string,
): Promise<RegisteredOAuthClient | null> {
  if (deps.db) {
    const row = await deps.db
      .prepare(
        "SELECT tenant_id, client_id, client_name, client_uri, redirect_uris_json, created_at FROM oauth_clients WHERE tenant_id = ?1 AND client_id = ?2",
      )
      .bind(tenantId, clientId)
      .first<{
        tenant_id: string;
        client_id: string;
        client_name: string;
        client_uri: string | null;
        redirect_uris_json: string;
        created_at: number;
      }>();
    if (!row) return null;
    let uris: string[] = [];
    try {
      const parsed = JSON.parse(row.redirect_uris_json);
      if (Array.isArray(parsed)) uris = parsed.filter((u): u is string => typeof u === "string");
    } catch {
      uris = [];
    }
    return {
      tenantId: row.tenant_id,
      clientId: row.client_id,
      clientName: row.client_name,
      clientUri: row.client_uri,
      redirectUris: uris,
      createdAt: row.created_at,
    };
  }
  return (deps.memoryClients ?? fallbackClients).get(tenantId + "\u0000" + clientId) ?? null;
}

function localizedText(def: Record<string, unknown>, field: "title" | "recipient"): Partial<Record<OAuthLocale, string>> {
  const out: Partial<Record<OAuthLocale, string>> = {};
  if (typeof def[field] === "string") out["zh-CN"] = def[field] as string;
  const locales = def.locales as Record<string, Record<string, unknown>> | undefined;
  if (locales && typeof locales === "object") {
    for (const l of ["zh-CN", "en", "ja", "es"] as OAuthLocale[]) {
      const v = locales[l]?.[field];
      if (typeof v === "string") out[l] = v;
    }
  }
  return out;
}

/**
 * Forms the applicant can actually use through MCP: enabled, MCP channel enabled, with a
 * published definition whose capabilities allow MCP, and visible to this applicant under the
 * same rules the form manifest endpoints apply (a private form with an allowlist is shown only
 * to listed applicants).
 */
export async function listConsentForms(
  deps: OAuthBrowserDeps,
  tenantId: string,
  principalId: string,
): Promise<ConsentFormOption[]> {
  if (!deps.db) {
    return (deps.memoryForms?.get(tenantId) ?? []).filter((f) => applicantMayUseForm(f.visibility === "private", f.allowedApplicants ?? null, principalId));
  }
  const rows = await deps.db
    .prepare(
      "SELECT f.form_id, f.slug, " +
        "(SELECT fv.definition_json FROM form_versions fv " +
        "WHERE fv.tenant_id = f.tenant_id AND fv.form_id = f.form_id " +
        "ORDER BY fv.form_version DESC LIMIT 1) AS definition_json " +
        "FROM forms f JOIN tenants t ON t.tenant_id = f.tenant_id AND t.enabled = 1 " +
        "WHERE f.tenant_id = ?1 AND f.enabled = 1 AND f.mcp_enabled = 1 " +
        "ORDER BY f.slug ASC",
    )
    .bind(tenantId)
    .all<{ form_id: string; slug: string; definition_json: string | null }>();
  const out: ConsentFormOption[] = [];
  for (const r of rows.results ?? []) {
    if (!r.definition_json) continue; // never published
    let def: Record<string, unknown>;
    try {
      def = JSON.parse(r.definition_json) as Record<string, unknown>;
    } catch {
      continue;
    }
    const caps = def.capabilities as { mcp?: boolean } | undefined;
    if (caps && caps.mcp === false) continue;
    const isPrivate = def.visibility === "private" || def.isPrivate === true;
    const allowed = Array.isArray(def.allowedApplicants)
      ? (def.allowedApplicants as unknown[]).filter((x): x is string => typeof x === "string")
      : null;
    if (!applicantMayUseForm(isPrivate, allowed, principalId)) continue;
    out.push({
      formId: r.form_id,
      slug: r.slug,
      titles: localizedText(def, "title"),
      recipient: localizedText(def, "recipient"),
    });
  }
  return out;
}

/** Mirrors the manifest access rule: private forms with a non-empty allowlist only list those applicants. */
export function applicantMayUseForm(isPrivate: boolean, allowedApplicants: readonly string[] | null, principalId: string): boolean {
  if (!isPrivate) return true;
  if (!allowedApplicants || allowedApplicants.length === 0) return true; // any signed-in applicant
  return allowedApplicants.includes(principalId);
}

export function pickLocalized(map: Partial<Record<OAuthLocale, string>>, locale: OAuthLocale, fallback: string): string {
  return map[locale] ?? map["zh-CN"] ?? map.en ?? fallback;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** https anywhere, or http only on loopback (native clients, RFC 8252). Other schemes are rejected. */
export function isAcceptableRedirectUri(value: string): boolean {
  if (!value || value.length > MAX_REDIRECT_URI_LENGTH || value.includes("#")) return false;
  // Reject raw whitespace, control characters and backslashes that URL parsing might normalize away.
  for (const ch of value) {
    const c = ch.codePointAt(0) ?? 0;
    if (c <= 0x20 || c === 0x7f || ch === "\\") return false;
  }
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  if (u.protocol === "https:") return Boolean(u.hostname);
  if (u.protocol === "http:") return LOOPBACK_HOSTS.has(u.hostname);
  return false;
}

/** Exact match; loopback redirect ports may vary (RFC 8252 section 7.3). */
export function redirectUriMatches(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  let req: URL;
  try {
    req = new URL(requested);
  } catch {
    return false;
  }
  if (req.protocol !== "http:" || !LOOPBACK_HOSTS.has(req.hostname)) return false;
  return registered.some((r) => {
    try {
      const reg = new URL(r);
      return (
        reg.protocol === "http:" &&
        reg.hostname === req.hostname &&
        reg.pathname === req.pathname &&
        reg.search === req.search
      );
    } catch {
      return false;
    }
  });
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function negotiateOAuthLocale(url: URL, acceptLanguage: string | null): OAuthLocale {
  const q = url.searchParams.get("lang") ?? url.searchParams.get("ui_locales")?.split(/\s+/)[0] ?? null;
  const pick = (tag: string | null | undefined): OAuthLocale | null => {
    if (!tag) return null;
    const t = tag.toLowerCase();
    if (t.startsWith("zh")) return "zh-CN";
    if (t.startsWith("en")) return "en";
    if (t.startsWith("ja")) return "ja";
    if (t.startsWith("es")) return "es";
    return null;
  };
  const fromQuery = pick(q);
  if (fromQuery) return fromQuery;
  for (const part of (acceptLanguage ?? "").split(",")) {
    const l = pick(part.trim().split(";")[0]);
    if (l) return l;
  }
  return "zh-CN";
}

// ---------------------------------------------------------------------------
// Four-language consent UI text
// ---------------------------------------------------------------------------

export interface ConsentText {
  pageTitle: string;
  heading: string;
  intro: string; // {client}
  signedInAs: string; // {user}
  organization: string;
  client: string;
  redirectTo: string;
  unverifiedClient: string;
  chooseForm: string;
  recipient: string;
  permissions: string;
  scopes: Record<(typeof AGENT_SCOPES)[number], string>;
  validity: string;
  neverSubmit: string;
  revokeHint: string;
  approve: string;
  deny: string;
  language: string;
  errorTitle: string;
  noForms: string;
  selectForm: string;
  formCount: string; // {count}
  errors: Record<string, string>;
}

export const CONSENT_TEXT: Record<OAuthLocale, ConsentText> = {
  "zh-CN": {
    pageTitle: "授权助手访问",
    heading: "是否允许助手访问您的申请？",
    intro: "“{client}”请求以您的身份访问本机构的表单申请。",
    signedInAs: "当前登录：{user}",
    organization: "机构",
    client: "助手（客户端）",
    redirectTo: "授权结果将返回到",
    unverifiedClient: "客户端名称由助手自行提供，未经本机构核实。请确认这是您正在使用的助手，并且返回地址正确。",
    chooseForm: "选择要授权的表单",
    recipient: "收件方",
    permissions: "允许的操作",
    scopes: {
      "form.read": "查看表单定义",
      "case.read": "查看您本人的申请、进度和回执",
      "case.write": "创建和修改草稿或补件",
      "attachment.write": "上传附件",
      "case.check": "执行资料预检",
      "confirmation.request": "请求您本人确认（不能代您提交）",
    },
    validity: "授权有效期为 1 小时，之后需要重新授权。",
    neverSubmit: "助手不能替您确认或提交申请，也不能撤回申请。正式提交始终由您本人在网页上确认。",
    revokeHint: "您可以随时在“我的申请”中撤销此授权。",
    approve: "允许授权",
    deny: "拒绝",
    language: "语言",
    errorTitle: "无法完成授权请求",
    noForms: "本机构目前没有可通过助手办理的表单。",
    selectForm: "请选择表单",
    formCount: "共 {count} 个可授权的表单",
    errors: {
      invalid_client: "未知的客户端。请让助手重新连接并注册。",
      invalid_redirect: "返回地址与客户端注册的地址不一致。",
      invalid_request: "授权请求缺少必要参数或参数无效。",
      unsupported_response_type: "仅支持授权码方式（response_type=code）。",
      pkce: "授权请求必须使用 PKCE S256。",
      invalid_scope: "请求的权限范围无效或不允许授予助手。",
      invalid_resource: "请求的资源不是本服务。",
      login_required: "请先登录后再授权助手。",
      csrf: "授权请求已失效或来源不正确，请让助手重新发起授权。",
      form_required: "请选择要授权的表单。",
      unavailable: "本机构尚未配置助手授权服务。",
    },
  },
  en: {
    pageTitle: "Authorize assistant access",
    heading: "Allow this assistant to access your applications?",
    intro: "“{client}” is asking to access form applications at this organization on your behalf.",
    signedInAs: "Signed in as: {user}",
    organization: "Organization",
    client: "Assistant (client)",
    redirectTo: "The result will be returned to",
    unverifiedClient: "The client name is supplied by the assistant itself and is not verified by this organization. Make sure this is the assistant you are using and that the return address is correct.",
    chooseForm: "Choose the form to authorize",
    recipient: "Recipient",
    permissions: "Allowed actions",
    scopes: {
      "form.read": "View the form definition",
      "case.read": "View your own applications, progress and receipts",
      "case.write": "Create and edit drafts or corrections",
      "attachment.write": "Upload attachments",
      "case.check": "Run the information precheck",
      "confirmation.request": "Ask you to confirm (cannot submit for you)",
    },
    validity: "The authorization is valid for 1 hour; after that the assistant must be authorized again.",
    neverSubmit: "The assistant cannot confirm, submit or withdraw an application for you. Final submission is always confirmed by you on the web page.",
    revokeHint: "You can revoke this authorization at any time under “My applications”.",
    approve: "Allow",
    deny: "Deny",
    language: "Language",
    errorTitle: "The authorization request cannot be completed",
    noForms: "This organization currently has no forms that can be handled through an assistant.",
    selectForm: "Choose a form",
    formCount: "{count} forms available to authorize",
    errors: {
      invalid_client: "Unknown client. Ask the assistant to reconnect and register again.",
      invalid_redirect: "The return address does not match the one registered by the client.",
      invalid_request: "The authorization request is missing required parameters or has invalid parameters.",
      unsupported_response_type: "Only the authorization code flow (response_type=code) is supported.",
      pkce: "The authorization request must use PKCE S256.",
      invalid_scope: "The requested scope is invalid or cannot be granted to assistants.",
      invalid_resource: "The requested resource is not this service.",
      login_required: "Please sign in before authorizing the assistant.",
      csrf: "The authorization request expired or came from an unexpected source. Ask the assistant to start again.",
      form_required: "Please choose the form to authorize.",
      unavailable: "Assistant authorization is not configured for this organization.",
    },
  },
  ja: {
    pageTitle: "アシスタントへのアクセス許可",
    heading: "このアシスタントに申請へのアクセスを許可しますか？",
    intro: "「{client}」が、あなたに代わってこの組織のフォーム申請にアクセスすることを求めています。",
    signedInAs: "ログイン中：{user}",
    organization: "組織",
    client: "アシスタント（クライアント）",
    redirectTo: "結果の返送先",
    unverifiedClient: "クライアント名はアシスタント自身が申告したもので、この組織による確認はされていません。ご利用中のアシスタントであり、返送先が正しいことをご確認ください。",
    chooseForm: "許可するフォームを選択",
    recipient: "提出先",
    permissions: "許可される操作",
    scopes: {
      "form.read": "フォーム定義の閲覧",
      "case.read": "ご本人の申請、進捗、受付控えの閲覧",
      "case.write": "下書きや補正の作成・編集",
      "attachment.write": "添付ファイルのアップロード",
      "case.check": "内容の事前チェックの実行",
      "confirmation.request": "ご本人への確認依頼（代わりに提出することはできません）",
    },
    validity: "許可の有効期間は 1 時間です。期限後は再度許可が必要です。",
    neverSubmit: "アシスタントが代わりに申請を確認、提出、撤回することはできません。正式な提出は常にご本人がウェブページで確認します。",
    revokeHint: "この許可は「自分の申請」からいつでも取り消せます。",
    approve: "許可する",
    deny: "拒否する",
    language: "言語",
    errorTitle: "認可リクエストを完了できません",
    noForms: "この組織には現在、アシスタントで手続きできるフォームがありません。",
    selectForm: "フォームを選択してください",
    formCount: "許可できるフォーム: {count} 件",
    errors: {
      invalid_client: "不明なクライアントです。アシスタントに再接続と再登録を依頼してください。",
      invalid_redirect: "返送先がクライアントの登録したアドレスと一致しません。",
      invalid_request: "認可リクエストに必要なパラメータがないか、無効なパラメータがあります。",
      unsupported_response_type: "認可コード方式（response_type=code）のみ対応しています。",
      pkce: "認可リクエストは PKCE S256 を使用する必要があります。",
      invalid_scope: "要求されたスコープが無効か、アシスタントに許可できません。",
      invalid_resource: "要求されたリソースはこのサービスではありません。",
      login_required: "アシスタントを許可する前にログインしてください。",
      csrf: "認可リクエストの期限が切れたか、予期しない送信元からのものです。アシスタントに最初からやり直すよう依頼してください。",
      form_required: "許可するフォームを選択してください。",
      unavailable: "この組織ではアシスタントの認可サービスが設定されていません。",
    },
  },
  es: {
    pageTitle: "Autorizar el acceso del asistente",
    heading: "¿Permitir que este asistente acceda a sus solicitudes?",
    intro: "“{client}” solicita acceder en su nombre a las solicitudes de formularios de esta organización.",
    signedInAs: "Sesión iniciada como: {user}",
    organization: "Organización",
    client: "Asistente (cliente)",
    redirectTo: "El resultado se devolverá a",
    unverifiedClient: "El nombre del cliente lo proporciona el propio asistente y no está verificado por esta organización. Asegúrese de que es el asistente que está usando y de que la dirección de retorno es correcta.",
    chooseForm: "Elija el formulario que desea autorizar",
    recipient: "Destinatario",
    permissions: "Acciones permitidas",
    scopes: {
      "form.read": "Ver la definición del formulario",
      "case.read": "Ver sus propias solicitudes, su progreso y los comprobantes",
      "case.write": "Crear y editar borradores o subsanaciones",
      "attachment.write": "Subir archivos adjuntos",
      "case.check": "Ejecutar la verificación previa de la información",
      "confirmation.request": "Pedirle que confirme (no puede enviar por usted)",
    },
    validity: "La autorización es válida durante 1 hora; después, el asistente deberá autorizarse de nuevo.",
    neverSubmit: "El asistente no puede confirmar, enviar ni retirar una solicitud por usted. El envío final siempre lo confirma usted en la página web.",
    revokeHint: "Puede revocar esta autorización en cualquier momento desde “Mis solicitudes”.",
    approve: "Permitir",
    deny: "Rechazar",
    language: "Idioma",
    errorTitle: "No se puede completar la solicitud de autorización",
    noForms: "Esta organización no tiene actualmente formularios que se puedan tramitar mediante un asistente.",
    selectForm: "Elija un formulario",
    formCount: "{count} formularios disponibles para autorizar",
    errors: {
      invalid_client: "Cliente desconocido. Pida al asistente que se vuelva a conectar y registrar.",
      invalid_redirect: "La dirección de retorno no coincide con la registrada por el cliente.",
      invalid_request: "A la solicitud de autorización le faltan parámetros obligatorios o tiene parámetros no válidos.",
      unsupported_response_type: "Solo se admite el flujo de código de autorización (response_type=code).",
      pkce: "La solicitud de autorización debe usar PKCE S256.",
      invalid_scope: "El ámbito solicitado no es válido o no puede concederse a asistentes.",
      invalid_resource: "El recurso solicitado no es este servicio.",
      login_required: "Inicie sesión antes de autorizar al asistente.",
      csrf: "La solicitud de autorización caducó o procede de un origen inesperado. Pida al asistente que empiece de nuevo.",
      form_required: "Elija el formulario que desea autorizar.",
      unavailable: "La autorización de asistentes no está configurada para esta organización.",
    },
  },
};

const LOCALE_LABELS: Record<OAuthLocale, string> = { "zh-CN": "简体中文", en: "English", ja: "日本語", es: "Español" };

function pageHeaders(redirectUri?: string): Headers {
  let target = "";
  if (redirectUri) {
    try {
      const u = new URL(redirectUri);
      target = u.protocol === "https:" || u.protocol === "http:" ? " " + u.origin : " " + u.protocol;
    } catch {
      target = "";
    }
  }
  return new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" + target + "; frame-ancestors 'none'; base-uri 'none'",
  });
}

const STYLE = `<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;background:#f6f7f9;color:#1d2330}
main{max-width:560px;margin:32px auto;padding:24px;background:#fff;border:1px solid #dde1e7;border-radius:12px}
h1{font-size:1.35rem;margin:0 0 12px}dl{display:grid;grid-template-columns:auto 1fr;gap:6px 12px}dt{font-weight:600}
dd{margin:0;word-break:break-all}fieldset{border:1px solid #dde1e7;border-radius:8px;margin:16px 0;padding:12px}
.note{background:#fff7e6;border:1px solid #f0d9a6;border-radius:8px;padding:10px;font-size:.92rem}
.muted{color:#56607a;font-size:.92rem}.row{display:flex;gap:12px;margin-top:16px;flex-wrap:wrap}
button{font:inherit;padding:10px 18px;border-radius:8px;border:1px solid #8a93a6;background:#fff;cursor:pointer}
button.primary{background:#1f5fbf;border-color:#1f5fbf;color:#fff}nav a{margin-right:8px;font-size:.9rem}
label.opt{display:block;margin:6px 0}
.forms{max-height:320px;overflow-y:auto;padding-right:4px}
.forms select{font:inherit;width:100%;padding:8px;border:1px solid #8a93a6;border-radius:8px;background:#fff}
</style>`;

function langNav(url: URL, locale: OAuthLocale, label: string): string {
  const links = (["zh-CN", "en", "ja", "es"] as OAuthLocale[])
    .map((l) => {
      const u = new URL(url.toString());
      u.searchParams.set("lang", l);
      return l === locale
        ? `<span aria-current="true">${LOCALE_LABELS[l]}</span>`
        : `<a href="${escapeHtml(u.pathname + u.search)}" lang="${l}">${LOCALE_LABELS[l]}</a>`;
    })
    .join(" · ");
  return `<nav aria-label="${escapeHtml(label)}">${links}</nav>`;
}

export function renderErrorPage(locale: OAuthLocale, key: string, status: number, detail?: string): Response {
  const t = CONSENT_TEXT[locale];
  const msg = t.errors[key] ?? t.errors.invalid_request!;
  const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(t.errorTitle)}</title>${STYLE}</head><body><main><h1>${escapeHtml(t.errorTitle)}</h1><p role="alert">${escapeHtml(msg)}</p>${detail ? `<p class="muted">${escapeHtml(detail)}</p>` : ""}</main></body></html>`;
  const headers = pageHeaders();
  headers.set("content-language", locale);
  return new Response(html, { status, headers });
}

/** Above this many forms the consent page switches from radio buttons to a select list. */
export const SELECT_THRESHOLD = 8;

export interface ConsentPageInput {
  url: URL;
  locale: OAuthLocale;
  organization: string;
  principalId: string;
  client: RegisteredOAuthClient;
  redirectUri: string;
  scopes: string[];
  forms: ConsentFormOption[];
  csrfToken: string;
  params: Record<string, string>;
}

export function renderConsentPage(input: ConsentPageInput): Response {
  const t = CONSENT_TEXT[input.locale];
  const clientName = input.client.clientName;
  const hidden = Object.entries(input.params)
    .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
    .join("");
  let formOptions: string;
  if (input.forms.length > SELECT_THRESHOLD) {
    // Long lists: a native select stays compact and keyboard/screen-reader usable without scripts (CSP forbids them).
    formOptions =
      "<p class=\"muted\">" + escapeHtml(t.formCount.replace("{count}", String(input.forms.length))) + "</p>" +
      "<div class=\"forms\"><select name=\"form_id\" required aria-label=\"" + escapeHtml(t.chooseForm) + "\"><option value=\"\" selected disabled>" + escapeHtml(t.selectForm) + "</option>" +
      input.forms
        .map((f) => {
          const title = pickLocalized(f.titles, input.locale, f.slug);
          const recipient = pickLocalized(f.recipient, input.locale, "");
          const label = title + " (/f/" + f.slug + (recipient ? " · " + t.recipient + ": " + recipient : "") + ")";
          return "<option value=\"" + escapeHtml(f.formId) + "\">" + escapeHtml(label) + "</option>";
        })
        .join("") +
      "</select></div>";
  } else {
    formOptions =
      "<div class=\"forms\">" +
      input.forms
        .map((f, i) => {
          const checked = i === 0 && input.forms.length === 1;
          const title = pickLocalized(f.titles, input.locale, f.slug);
          const recipient = pickLocalized(f.recipient, input.locale, "");
          return "<label class=\"opt\"><input type=\"radio\" name=\"form_id\" value=\"" + escapeHtml(f.formId) + "\"" + (checked ? " checked" : "") + " required> " + escapeHtml(title) + " <span class=\"muted\">(/f/" + escapeHtml(f.slug) + (recipient ? " · " + escapeHtml(t.recipient) + ": " + escapeHtml(recipient) : "") + ")</span></label>";
        })
        .join("") +
      "</div>";
  }
  const scopeItems = input.scopes
    .map((s) => `<li>${escapeHtml(t.scopes[s as (typeof AGENT_SCOPES)[number]] ?? s)} <span class="muted">(${escapeHtml(s)})</span></li>`)
    .join("");
  let redirectDisplay = input.redirectUri;
  try {
    const u = new URL(input.redirectUri);
    if (u.protocol === "https:" || u.protocol === "http:") redirectDisplay = u.origin + u.pathname;
  } catch {
    // keep raw
  }
  const html = `<!doctype html><html lang="${input.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(t.pageTitle)}</title>${STYLE}</head><body><main>
${langNav(input.url, input.locale, t.language)}
<h1>${escapeHtml(t.heading)}</h1>
<p>${escapeHtml(t.intro.replace("{client}", clientName))}</p>
<dl>
<dt>${escapeHtml(t.organization)}</dt><dd>${escapeHtml(input.organization)}</dd>
<dt>${escapeHtml(t.client)}</dt><dd>${escapeHtml(clientName)}${input.client.clientUri ? ` <span class="muted">(${escapeHtml(input.client.clientUri)})</span>` : ""}</dd>
<dt>${escapeHtml(t.redirectTo)}</dt><dd>${escapeHtml(redirectDisplay)}</dd>
</dl>
<p class="muted">${escapeHtml(t.signedInAs.replace("{user}", input.principalId))}</p>
<p class="note">${escapeHtml(t.unverifiedClient)}</p>
<form method="post" action="/oauth/authorize">
${hidden}
<input type="hidden" name="csrf_token" value="${escapeHtml(input.csrfToken)}">
<input type="hidden" name="lang" value="${input.locale}">
<fieldset><legend>${escapeHtml(t.chooseForm)}</legend>${formOptions || `<p>${escapeHtml(t.noForms)}</p>`}</fieldset>
<fieldset><legend>${escapeHtml(t.permissions)}</legend><ul>${scopeItems}</ul></fieldset>
<p>${escapeHtml(t.neverSubmit)}</p>
<p class="muted">${escapeHtml(t.validity)} ${escapeHtml(t.revokeHint)}</p>
<div class="row"><button class="primary" type="submit" name="decision" value="approve"${input.forms.length ? "" : " disabled"}>${escapeHtml(t.approve)}</button><button type="submit" name="decision" value="deny" formnovalidate>${escapeHtml(t.deny)}</button></div>
</form>
</main></body></html>`;
  const headers = pageHeaders(input.redirectUri);
  headers.set("content-language", input.locale);
  return new Response(html, { status: 200, headers });
}
