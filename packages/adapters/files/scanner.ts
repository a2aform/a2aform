// 文件安全检查服务接入。缺少扫描服务时不放行（不降低核验标准），由调用方返回可重试失败。
import type { FileScanner, MediaType, ScanVerdict } from "./ports.ts";
import { inspectActiveContent } from "./inspect.ts";

/** 标准 EICAR 测试串，用于验证扫描链路，不是真实恶意样本。 */
export const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

function containsAscii(b: Uint8Array, needle: string): boolean {
  const n = [...needle].map((c) => c.charCodeAt(0));
  outer: for (let i = 0; i + n.length <= b.length; i++) {
    for (let j = 0; j < n.length; j++) if (b[i + j] !== n[j]) continue outer;
    return true;
  }
  return false;
}

/** 本地确定性检查：EICAR 测试串与 PDF/图片活动内容。可独立部署，不依赖外部服务。 */
export class LocalHeuristicScanner implements FileScanner {
  readonly name = "local-heuristic";
  async scan(input: { bytes: Uint8Array; mediaType: MediaType }): Promise<ScanVerdict> {
    if (containsAscii(input.bytes, EICAR)) return { kind: "INFECTED", engine: this.name, signature: "EICAR-TEST" };
    const flags = inspectActiveContent(input.bytes, input.mediaType);
    if (flags.length) return { kind: "INFECTED", engine: this.name, signature: flags.join(",") };
    return { kind: "CLEAN", engine: this.name };
  }
}

/** 未配置扫描服务：一律 UNAVAILABLE，文件保持隔离。 */
export class UnavailableScanner implements FileScanner {
  readonly name = "unconfigured";
  async scan(): Promise<ScanVerdict> {
    return { kind: "UNAVAILABLE", engine: this.name, reason: "SCANNER_NOT_CONFIGURED" };
  }
}

/** 串联多个扫描器：任一 INFECTED 即拒绝；任一不可用或超时即不放行；全部 CLEAN 才通过。 */
export class ChainedScanner implements FileScanner {
  readonly name: string;
  private scanners: FileScanner[];
  constructor(scanners: FileScanner[]) {
    this.scanners = scanners;
    this.name = scanners.map((s) => s.name).join("+");
  }
  async scan(input: { bytes: Uint8Array; mediaType: MediaType; sha256Hex: string }): Promise<ScanVerdict> {
    if (!this.scanners.length) return { kind: "UNAVAILABLE", engine: this.name, reason: "SCANNER_NOT_CONFIGURED" };
    for (const s of this.scanners) {
      let v: ScanVerdict;
      try {
        v = await s.scan(input);
      } catch {
        v = { kind: "UNAVAILABLE", engine: s.name, reason: "SCANNER_ERROR" };
      }
      if (v.kind !== "CLEAN") return v;
    }
    return { kind: "CLEAN", engine: this.name };
  }
}

/** 为扫描加超时。超时视为未通过检查。 */
export function withTimeout(scanner: FileScanner, ms: number): FileScanner {
  return {
    name: `${scanner.name}/timeout`,
    scan: (input) =>
      new Promise<ScanVerdict>((resolve) => {
        const t = setTimeout(() => resolve({ kind: "TIMEOUT", engine: scanner.name }), ms);
        scanner.scan(input).then(
          (v) => {
            clearTimeout(t);
            resolve(v);
          },
          () => {
            clearTimeout(t);
            resolve({ kind: "UNAVAILABLE", engine: scanner.name, reason: "SCANNER_ERROR" });
          },
        );
      }),
  };
}

/**
 * 外部扫描服务（例如机构自建 ClamAV 网关）的 HTTP 适配。默认不启用；
 * 只在实例配置 endpoint 后使用。响应必须是 {verdict: "CLEAN"|"INFECTED"}。
 */
export class HttpScanner implements FileScanner {
  readonly name = "http-scanner";
  private endpoint: string;
  private token?: string;
  private fetchImpl: typeof fetch;
  constructor(options: { endpoint: string; token?: string; fetchImpl?: typeof fetch }) {
    this.endpoint = options.endpoint;
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }
  async scan(input: { bytes: Uint8Array; mediaType: MediaType; sha256Hex: string }): Promise<ScanVerdict> {
    try {
      const headers: Record<string, string> = { "content-type": input.mediaType, "x-content-sha256": input.sha256Hex };
      if (this.token) headers.authorization = `Bearer ${this.token}`;
      const res = await this.fetchImpl(this.endpoint, { method: "POST", headers, body: input.bytes as unknown as BodyInit });
      if (!res.ok) return { kind: "UNAVAILABLE", engine: this.name, reason: `HTTP_${res.status}` };
      const body = (await res.json()) as { verdict?: string; signature?: string };
      if (body.verdict === "CLEAN") return { kind: "CLEAN", engine: this.name };
      if (body.verdict === "INFECTED") return { kind: "INFECTED", engine: this.name, signature: body.signature };
      return { kind: "UNAVAILABLE", engine: this.name, reason: "BAD_RESPONSE" };
    } catch {
      return { kind: "UNAVAILABLE", engine: this.name, reason: "NETWORK" };
    }
  }
}
