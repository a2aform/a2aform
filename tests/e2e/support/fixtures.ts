import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext, TestInfo } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "../../..");
export const LOCALES = ["zh-CN", "en", "ja", "es"] as const;
export type Locale = (typeof LOCALES)[number];
export const SLUG = process.env.FORM_SLUG || "relocation";

export function targetOrigin(): string | null {
  const v = (process.env.A2AFORM_BASE_URL || process.env.APP_ORIGIN || "").trim();
  return v ? v.replace(/\/$/, "") : null;
}

/** Fail loudly with a NOT_RUN marker. Never use test.skip for unimplemented behaviour. */
export function notRun(testInfo: TestInfo, reason: string): never {
  testInfo.annotations.push({ type: "NOT_RUN", description: reason });
  throw new Error(`NOT_RUN: ${reason}`);
}

export function blocked(testInfo: TestInfo, reason: string): never {
  testInfo.annotations.push({ type: "BLOCKED", description: reason });
  throw new Error(`BLOCKED: ${reason}`);
}

export function requireTarget(testInfo: TestInfo): string {
  const origin = targetOrigin();
  if (!origin) notRun(testInfo, "A2AFORM_BASE_URL/APP_ORIGIN is not set; no product instance was exercised");
  return origin;
}

export async function requireReachable(testInfo: TestInfo, request: APIRequestContext, origin: string): Promise<void> {
  try {
    await request.get(`${origin}/healthz`, { timeout: 5000 });
  } catch (e) {
    blocked(testInfo, `cannot reach ${origin}: ${(e as Error).message.split("\n")[0]}`);
  }
}

export function fixture<T = any>(rel: string): T {
  return JSON.parse(readFileSync(path.join(REPO_ROOT, rel), "utf8")) as T;
}

export const manifest = (locale: Locale) => fixture(`fixtures/manifest.${locale}.json`);
export const messages = (locale: Locale) => fixture<Record<string, string>>(`fixtures/locales/${locale}.json`);

export interface TraceStep {
  step: number;
  phase: "initial" | "correction";
  actor: "agent" | "web" | "reviewer";
  request: { method: string; path: string; headers?: Record<string, string>; body?: any };
  response: { status: number; headers?: Record<string, string>; body: any };
}
export const trace = () => fixture<{ caseId: string; formVersion: number; steps: TraceStep[] }>("fixtures/case-trace.json");

export function interpolate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`);
}

/** Minimal synthetic PDF carrying a visible contract number. Fictional data only. */
export function syntheticPdf(label: string): Buffer {
  const text = `A2A Form synthetic test document: ${label}`;
  const stream = `BT /F1 12 Tf 72 720 Td (${text.replace(/[()\\\\]/g, "")}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((o) => (out += `${String(o).padStart(10, "0")} 00000 n \n`));
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

export const FILES = {
  leasePages: "lease-ZL-2846.pdf",
  wrongProof: "proof-ZL-1730.pdf",
  goodProof: "proof-ZL-2846.pdf",
  clearProof: "proof-ZL-2846-clear.pdf",
} as const;
