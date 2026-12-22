import { existsSync } from "node:fs";
import path from "node:path";
import type { TestInfo } from "@playwright/test";
import { notRun } from "./fixtures";

/**
 * Test identities are provisioned by G02. Each role maps to a Playwright
 * storageState file (cookie __Host-a2aform plus CSRF token handling) produced by
 * the local test-identity hook. Until those files exist, dependent specs fail
 * with NOT_RUN rather than pretending to be authenticated.
 */
export const ROLES = ["applicantA", "applicantB", "reviewerA1", "reviewerA2", "reviewerB", "editor", "specialist"] as const;
export type Role = (typeof ROLES)[number];

export function storageStateFor(testInfo: TestInfo, role: Role): string {
  const dir = process.env.E2E_AUTH_DIR;
  if (!dir) notRun(testInfo, `E2E_AUTH_DIR not set; test identity for ${role} is unavailable (needs G02 test-identity hook)`);
  const file = path.join(dir, `${role}.json`);
  if (!existsSync(file)) notRun(testInfo, `storage state ${file} missing for ${role} (needs G02 test-identity hook)`);
  return file;
}

export function csrfHeaders(): Record<string, string> {
  const token = process.env.E2E_CSRF_TOKEN;
  return token ? { "X-CSRF-Token": token } : {};
}
