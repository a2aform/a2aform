// A2A Form · G05 · 统一错误结构 {code, message, requestId}，与 contracts/openapi.yaml 一致。
import type { Locale } from "../../../../packages/forms/src/model.ts";
import { staffText } from "./messages.ts";

export class StaffError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, details?: Record<string, unknown>) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const fail = (status: number, code: string, details?: Record<string, unknown>): never => {
  throw new StaffError(status, code, details);
};

export function errorBody(e: StaffError, locale: Locale, requestId: string) {
  const body: Record<string, unknown> = { code: e.code, message: staffText(locale, "error." + e.code), requestId };
  if (e.details) body.details = e.details;
  return body;
}
