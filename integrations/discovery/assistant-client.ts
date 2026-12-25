/**
 * Reference assistant discovery client (AF-003).
 *
 * Implements the documented discovery rules for an assistant that receives an
 * ordinary form link (docs/engineering/architecture.md, integrations/discovery/README.md):
 *
 * 1. GET the link with redirects disabled. A redirect to another origin ends discovery.
 * 2. Read the advertised manifest from the `Link` header or
 *    `<link rel="alternate" type="application/json">`. A manifest on another origin is
 *    never requested.
 * 3. GET the same-origin manifest with redirects disabled. A redirect to another origin
 *    ends discovery; the redirect is never followed.
 * 4. Only after the definition is trusted does the assistant call the application API,
 *    and only on the trusted origin, with credentials scoped to that origin.
 *
 * When discovery is refused the result carries `returnTo`, the original link the user
 * can go back to. No application fields, attachments or credentials are sent anywhere.
 *
 * Plain HTTP is accepted only for loopback hosts and only when the caller opts in
 * (`allowInsecureLoopback`), which is meant for local acceptance runs.
 */

export interface AssistantCredentials {
  cookie?: string;
  authorization?: string;
  csrfToken?: string;
}

export interface DiscoveryRecord {
  method: string;
  url: string;
  status: number | "network-error";
  sentCredentials: boolean;
}

export type DiscoveryRefusal =
  | "INVALID_URL"
  | "HTTPS_REQUIRED"
  | "ENTRY_REDIRECT_CROSS_ORIGIN"
  | "ENTRY_HTTP_ERROR"
  | "NO_MANIFEST_LINK"
  | "INVALID_MANIFEST_LINK"
  | "CROSS_ORIGIN_MANIFEST"
  | "UNEXPECTED_MANIFEST_PATH"
  | "CROSS_ORIGIN_REDIRECT"
  | "MANIFEST_HTTP_ERROR"
  | "MANIFEST_INVALID";

export interface DiscoveryResult {
  trusted: boolean;
  startUrl: string;
  returnTo: string;
  trustedOrigin?: string;
  manifestUrl?: string;
  manifest?: Record<string, unknown>;
  reason?: DiscoveryRefusal;
  requests: DiscoveryRecord[];
}

export interface SendRecord extends DiscoveryRecord {
  kind: "fields" | "attachment" | "read";
}

const MANIFEST_PATH_RE = /^\/api\/v1\/forms\/([a-z0-9][a-z0-9-]{0,79})\/manifest$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function isLoopback(u: URL): boolean {
  return LOOPBACK.has(u.hostname.toLowerCase()) || u.hostname.toLowerCase().endsWith(".localhost");
}

function schemeAllowed(u: URL, allowLoopback: boolean): boolean {
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && allowLoopback && isLoopback(u);
}

function parseLinkHeader(value: string | null): string | undefined {
  if (!value) return undefined;
  for (const part of value.split(/,(?=\s*<)/)) {
    const m = /^\s*<([^>]+)>\s*;(.*)$/.exec(part);
    if (!m) continue;
    const params = m[2]!.toLowerCase();
    if (/rel\s*=\s*"?alternate"?/.test(params) && /type\s*=\s*"?application\/json"?/.test(params)) return m[1];
  }
  return undefined;
}

function parseHtmlLink(html: string): string | undefined {
  const tags = html.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
    const rel = attr("rel")?.toLowerCase().split(/\s+/) ?? [];
    const type = attr("type")?.toLowerCase();
    const href = attr("href");
    if (rel.includes("alternate") && type === "application/json" && href) return href.replace(/&amp;/g, "&");
  }
  return undefined;
}

export class AssistantDiscoveryClient {
  readonly requests: DiscoveryRecord[] = [];
  readonly sends: SendRecord[] = [];
  private trustedOrigin: string | undefined;
  private readonly credentials: AssistantCredentials;
  private readonly allowLoopback: boolean;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: { credentials?: AssistantCredentials; allowInsecureLoopback?: boolean; fetchImpl?: typeof fetch } = {}) {
    this.credentials = opts.credentials ?? {};
    this.allowLoopback = opts.allowInsecureLoopback ?? false;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  private credentialHeaders(target: URL): Record<string, string> {
    if (!this.trustedOrigin || target.origin !== this.trustedOrigin) return {};
    const h: Record<string, string> = {};
    if (this.credentials.cookie) h.cookie = this.credentials.cookie;
    if (this.credentials.authorization) h.authorization = this.credentials.authorization;
    if (this.credentials.csrfToken) h["x-csrf-token"] = this.credentials.csrfToken;
    return h;
  }

  private async get(url: URL, accept: string): Promise<Response> {
    const creds = this.credentialHeaders(url);
    try {
      const res = await this.fetchImpl(url.toString(), {
        method: "GET",
        redirect: "manual",
        headers: { accept, ...creds },
      });
      this.requests.push({ method: "GET", url: url.toString(), status: res.status, sentCredentials: Object.keys(creds).length > 0 });
      return res;
    } catch (err) {
      this.requests.push({ method: "GET", url: url.toString(), status: "network-error", sentCredentials: Object.keys(creds).length > 0 });
      throw err;
    }
  }

  async discover(startUrl: string): Promise<DiscoveryResult> {
    const requests = this.requests;
    const refuse = (reason: DiscoveryRefusal): DiscoveryResult => ({ trusted: false, startUrl, returnTo: startUrl, reason, requests: [...requests] });

    let start: URL;
    try {
      start = new URL(startUrl);
    } catch {
      return refuse("INVALID_URL");
    }
    if (!schemeAllowed(start, this.allowLoopback)) return refuse("HTTPS_REQUIRED");

    let entry: Response;
    try {
      entry = await this.get(start, "text/html, application/json");
    } catch {
      return refuse("ENTRY_HTTP_ERROR");
    }
    if (entry.status >= 300 && entry.status < 400) {
      // Never follow a redirect automatically. A cross-origin target ends discovery.
      const loc = entry.headers.get("location");
      let target: URL | null;
      try {
        target = loc ? new URL(loc, start) : null;
      } catch {
        target = null;
      }
      if (!target || target.origin !== start.origin) return refuse("ENTRY_REDIRECT_CROSS_ORIGIN");
      if (!schemeAllowed(target, this.allowLoopback)) return refuse("HTTPS_REQUIRED");
      try {
        entry = await this.get(target, "text/html, application/json");
      } catch {
        return refuse("ENTRY_HTTP_ERROR");
      }
      if (entry.status >= 300 && entry.status < 400) return refuse("ENTRY_REDIRECT_CROSS_ORIGIN");
      start = target;
    }
    if (!entry.ok) return refuse("ENTRY_HTTP_ERROR");

    const html = await entry.text();
    const href = parseLinkHeader(entry.headers.get("link")) ?? parseHtmlLink(html);
    if (!href) return refuse("NO_MANIFEST_LINK");

    let manifestUrl: URL;
    try {
      manifestUrl = new URL(href, start);
    } catch {
      return refuse("INVALID_MANIFEST_LINK");
    }
    if (manifestUrl.origin !== new URL(startUrl).origin || !schemeAllowed(manifestUrl, this.allowLoopback)) {
      return refuse(manifestUrl.origin !== new URL(startUrl).origin ? "CROSS_ORIGIN_MANIFEST" : "HTTPS_REQUIRED");
    }
    if (!MANIFEST_PATH_RE.test(manifestUrl.pathname)) return refuse("UNEXPECTED_MANIFEST_PATH");

    let mres: Response;
    try {
      mres = await this.get(manifestUrl, "application/json");
    } catch {
      return refuse("MANIFEST_HTTP_ERROR");
    }
    if (mres.status >= 300 && mres.status < 400) {
      const loc = mres.headers.get("location");
      let target: URL | null;
      try {
        target = loc ? new URL(loc, manifestUrl) : null;
      } catch {
        target = null;
      }
      if (!target || target.origin !== manifestUrl.origin) return refuse("CROSS_ORIGIN_REDIRECT");
      if (!MANIFEST_PATH_RE.test(target.pathname)) return refuse("UNEXPECTED_MANIFEST_PATH");
      try {
        mres = await this.get(target, "application/json");
      } catch {
        return refuse("MANIFEST_HTTP_ERROR");
      }
      if (mres.status >= 300 && mres.status < 400) return refuse("CROSS_ORIGIN_REDIRECT");
      manifestUrl = target;
    }
    if (!mres.ok) return refuse("MANIFEST_HTTP_ERROR");
    let manifest: Record<string, unknown>;
    try {
      manifest = (await mres.json()) as Record<string, unknown>;
    } catch {
      return refuse("MANIFEST_INVALID");
    }
    if (typeof manifest.slug !== "string" || typeof manifest.formVersion !== "number") return refuse("MANIFEST_INVALID");

    this.trustedOrigin = manifestUrl.origin;
    return {
      trusted: true,
      startUrl,
      returnTo: startUrl,
      trustedOrigin: this.trustedOrigin,
      manifestUrl: manifestUrl.toString(),
      manifest,
      requests: [...requests],
    };
  }

  /**
   * Application calls are only possible on the trusted origin. Any URL on another
   * origin is refused before a request is made.
   */
  private assertTrusted(url: URL): void {
    if (!this.trustedOrigin) throw new Error("NO_TRUSTED_ENTRY");
    if (url.origin !== this.trustedOrigin) throw new Error("UNTRUSTED_ORIGIN");
  }

  async sendFields(path: string, fields: Record<string, unknown>): Promise<Response> {
    const url = new URL(path, this.trustedOrigin ?? "https://invalid.invalid");
    this.assertTrusted(url);
    const creds = this.credentialHeaders(url);
    const res = await this.fetchImpl(url.toString(), {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", ...creds },
      body: JSON.stringify({ fields }),
    });
    this.sends.push({ kind: "fields", method: "POST", url: url.toString(), status: res.status, sentCredentials: Object.keys(creds).length > 0 });
    return res;
  }

  async sendAttachment(path: string, bytes: Uint8Array, fileName: string): Promise<Response> {
    const url = new URL(path, this.trustedOrigin ?? "https://invalid.invalid");
    this.assertTrusted(url);
    const creds = this.credentialHeaders(url);
    const form = new FormData();
    form.set("file", new Blob([bytes as BlobPart], { type: "application/pdf" }), fileName);
    const res = await this.fetchImpl(url.toString(), { method: "POST", redirect: "manual", headers: creds, body: form });
    this.sends.push({ kind: "attachment", method: "POST", url: url.toString(), status: res.status, sentCredentials: Object.keys(creds).length > 0 });
    return res;
  }
}
