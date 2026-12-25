// 受控 HTTPS 来源链接检查器（EX-11 / TH-011）：
// 仅允许 HTTPS；限制重定向次数（默认 <=3）、响应大小与超时；
// 严格拒绝 localhost、IPv4/IPv6 私网、链路本地与云元数据 SSRF 目标；
// 遇到登录墙、访问控制或验证码时显式标记为 PENDING_MANUAL_VERIFICATION（绝不绕过或抓取）。

import { readBounded } from "./inspect.ts";

export type SourceCheckStatus =
  | "VERIFIED_ACCESSIBLE"
  | "PENDING_MANUAL_VERIFICATION"
  | "REJECTED_UNSAFE_URL"
  | "REJECTED_TOO_MANY_REDIRECTS"
  | "REJECTED_RESPONSE_TOO_LARGE"
  | "EXPIRED_OR_NOT_FOUND"
  | "UNREACHABLE";

export interface SourceUrlCheckResult {
  status: SourceCheckStatus;
  requestedUrl: string;
  finalUrl?: string;
  httpStatus?: number;
  contentType?: string;
  contentLength?: number;
  redirectChain: string[];
  reason: string;
  checkedAt: string;
}

export interface SourceUrlCheckerOptions {
  maxRedirects?: number;
  timeoutMs?: number;
  maxResponseBytes?: number;
  allowedPorts?: readonly string[];
  fetchImpl?: typeof fetch;
  /** 可选 DNS 解析钩子，用于校验解析后的真实 IP（防御 DNS Rebinding / 内网域名）。 */
  resolveHostIps?: (hostname: string) => Promise<string[]>;
  nowIso?: () => string;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "ip6-localhost",
  "ip6-loopback",
]);

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".corp", ".intranet"];

/** 解析标准点分十进制、八进制、十六进制或纯整型 IPv4 字符串，返回 4 个字节；非 IPv4 返回 null。 */
export function parseIpv4Bytes(host: string): [number, number, number, number] | null {
  const h = host.trim();
  // 纯整数或十六进制整数形式（如 2130706433 / 0x7f000001）
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(h)) {
    const n = h.toLowerCase().startsWith("0x") ? Number.parseInt(h.slice(2), 16) : Number.parseInt(h, 10);
    if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) return null;
    return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  }
  const parts = h.split(".");
  if (parts.length < 2 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^(?:0x[0-9a-f]+|0[0-7]*|[1-9]\d*)$/i.test(p)) return null;
    const v = p.toLowerCase().startsWith("0x")
      ? Number.parseInt(p.slice(2), 16)
      : p.startsWith("0") && p.length > 1
        ? Number.parseInt(p, 8)
        : Number.parseInt(p, 10);
    if (!Number.isFinite(v) || v < 0) return null;
    nums.push(v);
  }
  if (parts.length === 4) {
    if (nums.some((n) => n > 255)) return null;
    return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
  }
  if (parts.length === 2) {
    if (nums[0]! > 255 || nums[1]! > 0xffffff) return null;
    return [nums[0]!, (nums[1]! >>> 16) & 0xff, (nums[1]! >>> 8) & 0xff, nums[1]! & 0xff];
  }
  if (parts.length === 3) {
    if (nums[0]! > 255 || nums[1]! > 255 || nums[2]! > 0xffff) return null;
    return [nums[0]!, nums[1]!, (nums[2]! >>> 8) & 0xff, nums[2]! & 0xff];
  }
  return null;
}

export function isBlockedIpv4(bytes: [number, number, number, number]): boolean {
  const [a, b] = bytes;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && (bytes[2] === 0 || bytes[2] === 2)) return true; // 192.0.0.0/24, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // multicast & reserved & broadcast
  return false;
}

/** 展开 IPv6（含 ::ffff:a.b.c.d IPv4 映射地址）为 8 个 16 位组。 */
export function parseIpv6Groups(raw: string): number[] | null {
  let addr = raw.trim().toLowerCase();
  if (addr.startsWith("[") && addr.endsWith("]")) addr = addr.slice(1, -1);
  // 去掉 zone index (%eth0)
  const zoneIdx = addr.indexOf("%");
  if (zoneIdx >= 0) addr = addr.slice(0, zoneIdx);
  if (!addr.includes(":")) return null;

  // 处理尾部 IPv4 映射形式（如 ::ffff:127.0.0.1）
  const lastColon = addr.lastIndexOf(":");
  const tail = addr.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4Bytes(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = addr.split("::");
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(":") : [];
  const right = parts[1] ? parts[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (parts.length === 1 && missing !== 0) return null;
  if (parts.length === 2 && missing < 1) return null;

  const full = [...left, ...new Array<string>(Math.max(0, missing)).fill("0"), ...right];
  if (full.length !== 8) return null;
  const groups: number[] = [];
  for (const g of full) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    groups.push(Number.parseInt(g, 16));
  }
  return groups;
}

export function isBlockedIpv6(groups: number[]): boolean {
  const g0 = groups[0]!;
  const allZeroPrefix = groups.slice(0, 7).every((x) => x === 0);
  if (allZeroPrefix && (groups[7] === 0 || groups[7] === 1)) return true; // :: / ::1
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA (incl. fd00:ec2::254 AWS metadata)
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0) {
    // 64:ff9b::/96 NAT64 embedded IPv4
    return isBlockedIpv4([(groups[6]! >>> 8) & 0xff, groups[6]! & 0xff, (groups[7]! >>> 8) & 0xff, groups[7]! & 0xff]);
  }
  // ::ffff:0:0/96 IPv4-mapped IPv6
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    (groups[5] === 0xffff || groups[5] === 0)
  ) {
    return isBlockedIpv4([(groups[6]! >>> 8) & 0xff, groups[6]! & 0xff, (groups[7]! >>> 8) & 0xff, groups[7]! & 0xff]);
  }
  return false;
}

export function isBlockedHostOrIp(hostname: string): string | null {
  const h = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!h) return "EMPTY_HOSTNAME";
  if (BLOCKED_HOSTNAMES.has(h)) return "BLOCKED_LOOPBACK_OR_METADATA_HOST";
  if (BLOCKED_SUFFIXES.some((s) => h.endsWith(s))) return "BLOCKED_INTERNAL_DOMAIN";

  const ipv6 = parseIpv6Groups(h);
  if (ipv6) {
    return isBlockedIpv6(ipv6) ? "BLOCKED_PRIVATE_OR_LOOPBACK_IPV6" : null;
  }

  const ipv4 = parseIpv4Bytes(h);
  if (ipv4) {
    return isBlockedIpv4(ipv4) ? "BLOCKED_PRIVATE_OR_LOOPBACK_IPV4" : null;
  }

  // 必须包含公网 TLD 点分结构
  if (!h.includes(".")) return "BLOCKED_SINGLE_LABEL_HOST";
  return null;
}

/** 同步校验受控 HTTPS URL（仅协议、凭据、端口与主机 SSRF 黑名单）。 */
export function validateControlledHttpsUrl(
  rawUrl: string,
  allowedPorts: readonly string[] = ["", "443"],
): { ok: true; url: URL } | { ok: false; reason: string } {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "INVALID_URL" };
  }
  if (u.protocol !== "https:") {
    return { ok: false, reason: "HTTPS_REQUIRED" };
  }
  if (u.username || u.password) {
    return { ok: false, reason: "URL_CREDENTIALS_FORBIDDEN" };
  }
  if (!allowedPorts.includes(u.port)) {
    return { ok: false, reason: "DISALLOWED_PORT" };
  }
  const blocked = isBlockedHostOrIp(u.hostname);
  if (blocked) {
    return { ok: false, reason: blocked };
  }
  return { ok: true, url: u };
}

const LOGIN_PATH_RE = /\/(login|signin|sign-in|sso|oauth|auth|authenticate|account\/login)\b/i;
const CAPTCHA_OR_GATE_RE =
  /recaptcha|hcaptcha|cf-turnstile|turnstile|verify\s+you\s+are\s+human|attention\s+required!\s*\|\s*cloudflare|please\s+sign\s+in|access\s+denied|bot\s+detection|captcha/i;

/**
 * 执行受控 HTTPS 来源链接可达性与安全检查：
 * - 逐跳校验重定向（<= maxRedirects）与 DNS 解析 IP，全面防御 SSRF
 * - 限制超时与响应体上限
 * - 遇到登录墙、访问控制或验证码，标记 PENDING_MANUAL_VERIFICATION，绝不尝试绕过或抓取
 */
export async function checkControlledSourceUrl(
  rawUrl: string,
  options: SourceUrlCheckerOptions = {},
): Promise<SourceUrlCheckResult> {
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 5000;
  const maxResponseBytes = options.maxResponseBytes ?? 256 * 1024;
  const allowedPorts = options.allowedPorts ?? ["", "443"];
  const fetchImpl = options.fetchImpl ?? fetch;
  const checkedAt = (options.nowIso ?? (() => new Date().toISOString()))();

  const redirectChain: string[] = [];
  let currentRaw = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = validateControlledHttpsUrl(currentRaw, allowedPorts);
    if (!validated.ok) {
      return {
        status: "REJECTED_UNSAFE_URL",
        requestedUrl: rawUrl,
        redirectChain,
        reason: validated.reason,
        checkedAt,
      };
    }
    const target = validated.url;

    if (options.resolveHostIps) {
      let ips: string[];
      try {
        ips = await options.resolveHostIps(target.hostname);
      } catch {
        return {
          status: "UNREACHABLE",
          requestedUrl: rawUrl,
          finalUrl: target.toString(),
          redirectChain,
          reason: "DNS_RESOLUTION_FAILED",
          checkedAt,
        };
      }
      for (const ip of ips) {
        const ipBlocked = isBlockedHostOrIp(ip);
        if (ipBlocked) {
          return {
            status: "REJECTED_UNSAFE_URL",
            requestedUrl: rawUrl,
            finalUrl: target.toString(),
            redirectChain,
            reason: `DNS_RESOLVED_${ipBlocked}`,
            checkedAt,
          };
        }
      }
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(target.toString(), {
        method: "GET",
        redirect: "manual",
        signal: ctrl.signal,
        headers: {
          accept: "text/html, application/pdf, application/json;q=0.9, */*;q=0.5",
          "user-agent": "A2AForm-SourceChecker/1.0",
        },
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === "AbortError";
      return {
        status: "UNREACHABLE",
        requestedUrl: rawUrl,
        finalUrl: target.toString(),
        redirectChain,
        reason: isAbort ? "TIMEOUT" : "NETWORK_ERROR",
        checkedAt,
      };
    }

    // 处理 3xx 重定向（逐跳检查上限与登录跳转）
    if (res.status >= 300 && res.status < 400) {
      clearTimeout(timer);
      const location = res.headers.get("location");
      if (!location) {
        return {
          status: "UNREACHABLE",
          requestedUrl: rawUrl,
          finalUrl: target.toString(),
          httpStatus: res.status,
          redirectChain,
          reason: "REDIRECT_MISSING_LOCATION",
          checkedAt,
        };
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, target);
      } catch {
        return {
          status: "REJECTED_UNSAFE_URL",
          requestedUrl: rawUrl,
          finalUrl: target.toString(),
          redirectChain,
          reason: "INVALID_REDIRECT_URL",
          checkedAt,
        };
      }
      // 先检查目标安全性（防止通过 302 跳往私网 / HTTP / 元数据地址）
      const nextValidated = validateControlledHttpsUrl(nextUrl.toString(), allowedPorts);
      if (!nextValidated.ok) {
        return {
          status: "REJECTED_UNSAFE_URL",
          requestedUrl: rawUrl,
          finalUrl: nextUrl.toString(),
          httpStatus: res.status,
          redirectChain,
          reason: `REDIRECT_${nextValidated.reason}`,
          checkedAt,
        };
      }
      if (LOGIN_PATH_RE.test(nextUrl.pathname)) {
        return {
          status: "PENDING_MANUAL_VERIFICATION",
          requestedUrl: rawUrl,
          finalUrl: nextUrl.toString(),
          httpStatus: res.status,
          redirectChain: [...redirectChain, nextUrl.toString()],
          reason: "LOGIN_WALL_REDIRECT",
          checkedAt,
        };
      }
      if (hop >= maxRedirects) {
        return {
          status: "REJECTED_TOO_MANY_REDIRECTS",
          requestedUrl: rawUrl,
          finalUrl: nextUrl.toString(),
          httpStatus: res.status,
          redirectChain,
          reason: `MAX_REDIRECTS_EXCEEDED:${maxRedirects}`,
          checkedAt,
        };
      }
      redirectChain.push(nextUrl.toString());
      currentRaw = nextUrl.toString();
      continue;
    }

    // 401 / 403 / 407 / 429 或反爬挑战头 -> 显式标记待人工核验，绝不绕过！
    const cfMitigated = (res.headers.get("cf-mitigated") ?? "").toLowerCase();
    if (res.status === 401 || res.status === 403 || res.status === 407 || res.status === 429 || cfMitigated.includes("challenge")) {
      clearTimeout(timer);
      return {
        status: "PENDING_MANUAL_VERIFICATION",
        requestedUrl: rawUrl,
        finalUrl: target.toString(),
        httpStatus: res.status,
        contentType: res.headers.get("content-type") ?? undefined,
        redirectChain,
        reason: cfMitigated.includes("challenge") ? "CAPTCHA_CHALLENGE_HEADER" : `ACCESS_CONTROL_HTTP_${res.status}`,
        checkedAt,
      };
    }

    if (res.status === 404 || res.status === 410) {
      clearTimeout(timer);
      return {
        status: "EXPIRED_OR_NOT_FOUND",
        requestedUrl: rawUrl,
        finalUrl: target.toString(),
        httpStatus: res.status,
        redirectChain,
        reason: `HTTP_${res.status}`,
        checkedAt,
      };
    }

    if (res.status < 200 || res.status >= 300) {
      clearTimeout(timer);
      return {
        status: "UNREACHABLE",
        requestedUrl: rawUrl,
        finalUrl: target.toString(),
        httpStatus: res.status,
        redirectChain,
        reason: `HTTP_${res.status}`,
        checkedAt,
      };
    }

    // 响应头声明长度超限直接拒绝
    const contentLengthHeader = res.headers.get("content-length");
    if (contentLengthHeader) {
      const parsedLen = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(parsedLen) && parsedLen > maxResponseBytes) {
        clearTimeout(timer);
        await res.body?.cancel().catch(() => {});
        return {
          status: "REJECTED_RESPONSE_TOO_LARGE",
          requestedUrl: rawUrl,
          finalUrl: target.toString(),
          httpStatus: res.status,
          redirectChain,
          reason: `CONTENT_LENGTH_EXCEEDS_${maxResponseBytes}`,
          checkedAt,
        };
      }
    }

    let bodyBytes: Uint8Array = new Uint8Array(0);
    try {
      if (res.body) {
        const read = await readBounded(res.body, maxResponseBytes);
        if (!read.ok && read.reason === "TOO_LARGE") {
          return {
            status: "REJECTED_RESPONSE_TOO_LARGE",
            requestedUrl: rawUrl,
            finalUrl: target.toString(),
            httpStatus: res.status,
            redirectChain,
            reason: `RESPONSE_EXCEEDS_${maxResponseBytes}`,
            checkedAt,
          };
        }
        if (read.ok) bodyBytes = read.bytes;
      } else {
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.byteLength > maxResponseBytes) {
          return {
            status: "REJECTED_RESPONSE_TOO_LARGE",
            requestedUrl: rawUrl,
            finalUrl: target.toString(),
            httpStatus: res.status,
            redirectChain,
            reason: `RESPONSE_EXCEEDS_${maxResponseBytes}`,
            checkedAt,
          };
        }
        bodyBytes = buf;
      }
    } finally {
      clearTimeout(timer);
    }

    const contentType = res.headers.get("content-type") ?? undefined;
    if (!contentType || contentType.toLowerCase().includes("text/html") || contentType.toLowerCase().includes("text/plain")) {
      const sample = new TextDecoder("utf-8", { fatal: false }).decode(bodyBytes.subarray(0, 16384));
      if (CAPTCHA_OR_GATE_RE.test(sample)) {
        return {
          status: "PENDING_MANUAL_VERIFICATION",
          requestedUrl: rawUrl,
          finalUrl: target.toString(),
          httpStatus: res.status,
          contentType,
          contentLength: bodyBytes.byteLength,
          redirectChain,
          reason: "CAPTCHA_OR_LOGIN_WALL_DETECTED",
          checkedAt,
        };
      }
    }

    return {
      status: "VERIFIED_ACCESSIBLE",
      requestedUrl: rawUrl,
      finalUrl: target.toString(),
      httpStatus: res.status,
      contentType,
      contentLength: bodyBytes.byteLength,
      redirectChain,
      reason: "OK",
      checkedAt,
    };
  }

  return {
    status: "REJECTED_TOO_MANY_REDIRECTS",
    requestedUrl: rawUrl,
    redirectChain,
    reason: `MAX_REDIRECTS_EXCEEDED:${maxRedirects}`,
    checkedAt,
  };
}
