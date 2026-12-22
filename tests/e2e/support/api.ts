import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { syntheticPdf } from "./fixtures";

export interface CallResult {
  status: number;
  headers: Record<string, string>;
  body: any;
  text: string;
}

export const newKey = () => `g08-${randomUUID()}`;

/**
 * Thin HTTP client for the application API in contracts/openapi.yaml.
 * Authentication is supplied by the caller through storageState or headers
 * obtained from the G02 test-identity hook; nothing here invents identity.
 */
export class Api {
  constructor(private request: APIRequestContext, private origin: string, private lang = "zh-CN") {}

  async call(method: string, p: string, opts: { body?: any; multipart?: Record<string, any>; key?: string; lang?: string; headers?: Record<string, string> } = {}): Promise<CallResult> {
    const headers: Record<string, string> = { "Accept-Language": opts.lang ?? this.lang, ...(opts.headers ?? {}) };
    if (["POST", "PATCH", "PUT", "DELETE"].includes(method.toUpperCase())) headers["Idempotency-Key"] = opts.key ?? newKey();
    const res = await this.request.fetch(`${this.origin}${p}`, {
      method,
      headers,
      data: opts.multipart ? undefined : opts.body,
      multipart: opts.multipart,
      maxRedirects: 0,
    });
    const text = await res.text();
    let body: any = text;
    if ((res.headers()["content-type"] || "").includes("application/json")) {
      try { body = JSON.parse(text); } catch { /* keep text */ }
    }
    return { status: res.status(), headers: res.headers(), body, text };
  }

  manifest(slug: string, lang?: string) { return this.call("GET", `/api/v1/forms/${slug}/manifest`, { lang }); }
  listMyCases(slug: string) { return this.call("GET", `/api/v1/forms/${slug}/cases`); }
  createCase(slug: string, formVersion: number, key?: string) { return this.call("POST", `/api/v1/forms/${slug}/cases`, { body: { formVersion }, key }); }
  getCase(caseId: string, lang?: string) { return this.call("GET", `/api/v1/cases/${caseId}`, { lang }); }
  patchCase(caseId: string, body: any, key?: string) { return this.call("PATCH", `/api/v1/cases/${caseId}`, { body, key }); }
  upload(caseId: string, version: number, key: string, fileName: string, idem?: string) {
    return this.call("POST", `/api/v1/cases/${caseId}/attachments`, {
      key: idem,
      multipart: { version: String(version), key, file: { name: fileName, mimeType: "application/pdf", buffer: syntheticPdf(fileName) } },
    });
  }
  precheck(caseId: string, version: number, lang?: string) { return this.call("POST", `/api/v1/cases/${caseId}/prechecks`, { body: { version }, lang }); }
  requestConfirmation(caseId: string, version: number, precheckId: string) { return this.call("POST", `/api/v1/cases/${caseId}/confirmations`, { body: { version, precheckId } }); }
  approve(confirmationId: string, version: number, key?: string) { return this.call("POST", `/api/v1/confirmations/${confirmationId}/approve`, { body: { version, approved: true }, key }); }
  correction(caseId: string, version: number, keys: string[], reason: string) { return this.call("POST", `/api/v1/cases/${caseId}/corrections`, { body: { version, keys, reason } }); }
  review(caseId: string, version: number) { return this.call("POST", `/api/v1/cases/${caseId}/review`, { body: { version } }); }
  withdraw(caseId: string, version: number) { return this.call("POST", `/api/v1/cases/${caseId}/withdraw`, { body: { version } }); }
}

export function confirmationIdFrom(url: string): string {
  const m = /\/confirm\/([^/?#]+)/.exec(url);
  if (!m) throw new Error(`confirmationUrl does not contain /confirm/{id}: ${url}`);
  return m[1];
}
