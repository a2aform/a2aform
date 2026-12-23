// AF-053: real DNS TXT ownership lookup (DNS-over-HTTPS) and HTTPS certificate readiness
// checks for custom domain verification outside local development, plus an optional
// Cloudflare for SaaS custom hostname client. Every check fails closed: network errors,
// timeouts, unexpected responses and missing configuration never count as verified.

import type { DnsTxtVerifier } from "./host-tenant.ts";
import { IdentityError } from "./types.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const DOH_ENDPOINTS = {
  cloudflare: "https://cloudflare-dns.com/dns-query",
  google: "https://dns.google/resolve",
} as const;

const DOH_NAME_RE = /^(?:_[a-z0-9-]+\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const MAX_DOH_BYTES = 64 * 1024;

function unavailable(message: string): IdentityError {
  return new IdentityError({ code: "SERVICE_UNAVAILABLE", status: 503, message });
}

/** Splits DNS presentation-format TXT data ('"part1" "part2"') into the concatenated string. */
export function decodeTxtData(data: string): string {
  const trimmed = data.trim();
  if (!trimmed.startsWith('"')) return trimmed;
  const parts: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(trimmed)) !== null) {
    parts.push((m[1] ?? "").replace(/\\(\d{3}|.)/g, (_all, esc: string) => (/^\d{3}$/.test(esc) ? String.fromCharCode(Number(esc)) : esc)));
  }
  return parts.length ? parts.join("") : trimmed;
}

export interface DohTxtResolverOptions {
  /** HTTPS DNS-over-HTTPS JSON endpoint (RFC 8484 JSON format, as served by Cloudflare and Google). */
  endpoint: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

/** Resolves TXT records through a DNS-over-HTTPS JSON API. */
export class DohTxtResolver {
  readonly endpoint: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: DohTxtResolverOptions) {
    const url = new URL(options.endpoint);
    if (url.protocol !== "https:") {
      throw new IdentityError({ code: "SERVICE_UNCONFIGURED", status: 503, message: "DNS-over-HTTPS endpoint must use HTTPS." });
    }
    this.endpoint = url.toString();
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  async lookupTxtRecords(recordName: string): Promise<string[]> {
    const name = recordName.trim().toLowerCase().replace(/\.$/, "");
    if (!DOH_NAME_RE.test(name)) {
      throw new IdentityError({ code: "INVALID_HOSTNAME", status: 400, message: "TXT record name is invalid." });
    }
    const url = new URL(this.endpoint);
    url.searchParams.set("name", name);
    url.searchParams.set("type", "TXT");
    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method: "GET",
        headers: { accept: "application/dns-json" },
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw unavailable("DNS lookup failed.");
    }
    if (res.status !== 200) throw unavailable("DNS lookup failed.");
    const text = await res.text();
    if (text.length > MAX_DOH_BYTES) throw unavailable("DNS lookup response is too large.");
    let body: { Status?: unknown; TC?: unknown; Answer?: unknown };
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      throw unavailable("DNS lookup response is not valid JSON.");
    }
    if (body.TC === true) throw unavailable("DNS lookup response was truncated.");
    // 0 = NOERROR, 3 = NXDOMAIN (the record does not exist, i.e. no TXT records).
    if (body.Status === 3) return [];
    if (body.Status !== 0) throw unavailable("DNS lookup returned an error status.");
    if (body.Answer === undefined) return [];
    if (!Array.isArray(body.Answer)) throw unavailable("DNS lookup response is malformed.");
    const out: string[] = [];
    for (const a of body.Answer as { name?: unknown; type?: unknown; data?: unknown }[]) {
      if (!a || a.type !== 16 || typeof a.data !== "string") continue; // skip CNAME chain entries
      const owner = typeof a.name === "string" ? a.name.toLowerCase().replace(/\.$/, "") : "";
      if (owner !== name) continue;
      out.push(decodeTxtData(a.data));
    }
    return out;
  }
}

export interface HttpsProbeOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

/**
 * Certificate readiness by a real HTTPS request to the custom host: the TLS handshake must
 * succeed with a certificate the runtime trusts for that hostname, and the host must answer.
 * Any HTTP status counts as an answer; redirects are not followed.
 */
export class HttpsCertificateProbe {
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: HttpsProbeOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 8000;
  }

  async checkHttpsReady(hostname: string): Promise<boolean> {
    const host = hostname.trim().toLowerCase();
    if (!DOH_NAME_RE.test(host) || IPV4_RE.test(host) || host.endsWith(".localhost")) return false;
    try {
      const res = await this.fetchImpl("https://" + host + "/", {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      // Drain/cancel the body so the connection can be reused.
      try { await res.body?.cancel(); } catch { /* ignore */ }
      return res.status >= 100 && res.status <= 599;
    } catch {
      return false;
    }
  }
}

export interface CustomHostnameInfo {
  id: string;
  hostname: string;
  status: string;
  sslStatus: string | null;
}

export interface CloudflareSaasOptions {
  zoneId: string;
  apiToken: string;
  fetchImpl?: FetchLike;
  apiBase?: string;
  timeoutMs?: number;
  /** Domain control validation method requested when creating the custom hostname. */
  sslMethod?: "http" | "txt";
}

const CF_ID_RE = /^[a-f0-9]{32}$/i;

/**
 * Optional Cloudflare for SaaS custom hostname client. Only used when configured with a zone
 * and an API token that has SSL and Certificates edit permission on the SaaS zone.
 */
export class CloudflareSaasCustomHostnameClient {
  private readonly zoneId: string;
  private readonly apiToken: string;
  private readonly fetchImpl: FetchLike;
  private readonly apiBase: string;
  private readonly timeoutMs: number;
  private readonly sslMethod: "http" | "txt";

  constructor(options: CloudflareSaasOptions) {
    if (!CF_ID_RE.test(options.zoneId) || !options.apiToken) {
      throw new IdentityError({ code: "SERVICE_UNCONFIGURED", status: 503, message: "Cloudflare for SaaS is not configured correctly." });
    }
    this.zoneId = options.zoneId;
    this.apiToken = options.apiToken;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.apiBase = (options.apiBase ?? "https://api.cloudflare.com/client/v4").replace(/\/$/, "");
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.sslMethod = options.sslMethod ?? "http";
  }

  private async call(method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> | null }> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.apiBase + path, {
        method,
        headers: {
          authorization: "Bearer " + this.apiToken,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw unavailable("Cloudflare for SaaS request failed.");
    }
    let json: Record<string, unknown> | null;
    try {
      const parsed: unknown = await res.json();
      json = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json };
  }

  private static view(r: Record<string, unknown>): CustomHostnameInfo {
    return {
      id: String(r.id ?? ""),
      hostname: String(r.hostname ?? "").toLowerCase(),
      status: String(r.status ?? ""),
      sslStatus:
        r.ssl && typeof r.ssl === "object" && typeof (r.ssl as Record<string, unknown>).status === "string"
          ? ((r.ssl as Record<string, unknown>).status as string)
          : null,
    };
  }

  async find(hostname: string): Promise<CustomHostnameInfo | null> {
    const host = hostname.toLowerCase();
    const { status, json } = await this.call("GET", "/zones/" + this.zoneId + "/custom_hostnames?hostname=" + encodeURIComponent(host));
    if (status !== 200 || !json || json.success !== true || !Array.isArray(json.result)) {
      throw unavailable("Cloudflare for SaaS lookup failed.");
    }
    const hit = (json.result as unknown[]).find(
      (r): r is Record<string, unknown> => Boolean(r) && typeof r === "object" && String((r as Record<string, unknown>).hostname ?? "").toLowerCase() === host,
    );
    return hit ? CloudflareSaasCustomHostnameClient.view(hit) : null;
  }

  /** Creates the custom hostname if it does not exist yet (idempotent). */
  async ensure(hostname: string): Promise<CustomHostnameInfo> {
    const existing = await this.find(hostname);
    if (existing) return existing;
    const { status, json } = await this.call("POST", "/zones/" + this.zoneId + "/custom_hostnames", {
      hostname: hostname.toLowerCase(),
      ssl: { method: this.sslMethod, type: "dv", settings: { min_tls_version: "1.2" } },
    });
    if ((status === 200 || status === 201) && json?.success === true && json.result) {
      if (typeof json.result === "object") return CloudflareSaasCustomHostnameClient.view(json.result as Record<string, unknown>);
    }
    // Lost a race with a concurrent create: read it back.
    const again = await this.find(hostname);
    if (again) return again;
    throw unavailable("Cloudflare for SaaS could not create the custom hostname.");
  }

  /** Deletes the custom hostname if present (idempotent). */
  async remove(hostname: string): Promise<boolean> {
    const existing = await this.find(hostname);
    if (!existing) return false;
    const { status, json } = await this.call("DELETE", "/zones/" + this.zoneId + "/custom_hostnames/" + encodeURIComponent(existing.id));
    if ((status === 200 || status === 404) && (json?.success === true || status === 404)) return true;
    throw unavailable("Cloudflare for SaaS could not delete the custom hostname.");
  }

  /** Certificate is ready only when both the hostname and its SSL certificate are active. */
  async isCertificateActive(hostname: string): Promise<boolean> {
    const info = await this.find(hostname);
    return Boolean(info && info.status === "active" && info.sslStatus === "active");
  }
}

export interface RealDomainVerifierOptions {
  dns: DohTxtResolver;
  https: { checkHttpsReady(hostname: string): Promise<boolean> };
}

/** DnsTxtVerifier combining a real DNS TXT lookup with a real certificate readiness check. */
export class RealDomainVerifier implements DnsTxtVerifier {
  private readonly dns: DohTxtResolver;
  private readonly https: { checkHttpsReady(hostname: string): Promise<boolean> };

  constructor(options: RealDomainVerifierOptions) {
    this.dns = options.dns;
    this.https = options.https;
  }

  lookupTxtRecords(recordName: string): Promise<string[]> {
    return this.dns.lookupTxtRecords(recordName);
  }

  async checkHttpsReady(hostname: string): Promise<boolean> {
    try {
      return (await this.https.checkHttpsReady(hostname)) === true;
    } catch (e) {
      if (e instanceof IdentityError) throw e;
      return false;
    }
  }
}

export interface DomainVerificationEnv {
  APP_ENV?: string;
  /** "cloudflare" | "google" | an https:// DoH JSON endpoint. Unset: verification stays unconfigured. */
  CUSTOM_DOMAIN_DNS_RESOLVER?: string;
  /** "probe" (default when a resolver is set) | "cloudflare-saas". */
  CUSTOM_DOMAIN_HTTPS_CHECK?: string;
  CF_SAAS_ZONE_ID?: string;
  CF_SAAS_API_TOKEN?: string;
}

export interface DomainVerificationSetup {
  verifier?: DnsTxtVerifier;
  saas?: CloudflareSaasCustomHostnameClient;
  mode: "local-simulated" | "unconfigured" | "doh-probe" | "doh-cloudflare-saas";
}

/**
 * Chooses the domain verifier for non-local environments from configuration.
 * Local development keeps the simulated DNS (handled by the caller). Without a configured
 * resolver the result has no verifier, so the service default (fail closed) applies.
 */
export function domainVerificationFromEnv(env: DomainVerificationEnv, fetchImpl?: FetchLike): DomainVerificationSetup {
  const saasZone = env.CF_SAAS_ZONE_ID?.trim();
  const saasToken = env.CF_SAAS_API_TOKEN?.trim();
  let saas: CloudflareSaasCustomHostnameClient | undefined;
  if (saasZone && saasToken && CF_ID_RE.test(saasZone)) {
    saas = new CloudflareSaasCustomHostnameClient({ zoneId: saasZone, apiToken: saasToken, fetchImpl });
  }
  const resolver = env.CUSTOM_DOMAIN_DNS_RESOLVER?.trim().toLowerCase();
  if (!resolver || resolver === "off" || resolver === "none") return { saas, mode: "unconfigured" };
  const endpoint =
    resolver === "cloudflare" ? DOH_ENDPOINTS.cloudflare : resolver === "google" ? DOH_ENDPOINTS.google : env.CUSTOM_DOMAIN_DNS_RESOLVER!.trim();
  let dns: DohTxtResolver;
  try {
    dns = new DohTxtResolver({ endpoint, fetchImpl });
  } catch {
    return { saas, mode: "unconfigured" };
  }
  const httpsMode = (env.CUSTOM_DOMAIN_HTTPS_CHECK?.trim().toLowerCase() || "probe");
  if (httpsMode === "cloudflare-saas") {
    if (!saas) return { saas, mode: "unconfigured" };
    const client = saas;
    return { saas, verifier: new RealDomainVerifier({ dns, https: { checkHttpsReady: (h) => client.isCertificateActive(h) } }), mode: "doh-cloudflare-saas" };
  }
  if (httpsMode !== "probe") return { saas, mode: "unconfigured" };
  return { saas, verifier: new RealDomainVerifier({ dns, https: new HttpsCertificateProbe({ fetchImpl }) }), mode: "doh-probe" };
}
