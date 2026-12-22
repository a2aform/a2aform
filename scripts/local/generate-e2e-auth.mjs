#!/usr/bin/env node
/**
 * Generates Playwright storageState files for all 7 G08 E2E roles by calling
 * the local-only POST /auth/local-login endpoint (requires APP_ENV=local on loopback).
 *
 * Usage:
 *   E2E_AUTH_DIR=/tmp/a2aform-e2e-auth A2AFORM_BASE_URL=http://127.0.0.1:8787 node scripts/local/generate-e2e-auth.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const origin = (process.env.A2AFORM_BASE_URL || process.env.APP_ORIGIN || "http://127.0.0.1:8787").replace(/\/$/, "");
const outDir = process.env.E2E_AUTH_DIR || "/tmp/a2aform-e2e-auth";

const ROLE_MAP = {
  applicantA: { principalId: "u_linxia", tenantId: "t_qingyu" },
  applicantB: { principalId: "u_chen", tenantId: "t_qingyu" },
  reviewerA1: { principalId: "r_hr1", tenantId: "t_qingyu" },
  reviewerA2: { principalId: "r_hr2", tenantId: "t_qingyu" },
  reviewerB: { principalId: "r_other", tenantId: "t_other" },
  editor: { principalId: "ed_hr", tenantId: "t_qingyu" },
  specialist: { principalId: "sp_hr", tenantId: "t_qingyu" },
};

mkdirSync(outDir, { recursive: true });
const parsed = new URL(origin);
const csrfTokens = {};

for (const [role, info] of Object.entries(ROLE_MAP)) {
  const res = await fetch(`${origin}/auth/local-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(info),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed local-login for ${role} (${info.principalId}): ${res.status} ${text}`);
  }
  const data = await res.json();
  const setCookies = typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")] : []);

  const cookies = [];
  for (const raw of setCookies) {
    const parts = raw.split(";").map((p) => p.trim());
    const [nameVal, ...attrs] = parts;
    const eq = nameVal.indexOf("=");
    if (eq <= 0) continue;
    const name = nameVal.slice(0, eq);
    const value = nameVal.slice(eq + 1);
    const secure = attrs.some((a) => a.toLowerCase() === "secure");
    // On HTTP loopback, skip Secure cookies that browsers refuse to send over http://
    if (secure && parsed.protocol === "http:") continue;
    cookies.push({
      name,
      value,
      domain: parsed.hostname,
      path: "/",
      expires: Math.floor(Date.now() / 1000) + 86400,
      httpOnly: attrs.some((a) => a.toLowerCase() === "httponly"),
      secure,
      sameSite: "Lax",
    });
  }

  const storageState = { cookies, origins: [] };
  writeFileSync(path.join(outDir, `${role}.json`), JSON.stringify(storageState, null, 2));
  csrfTokens[role] = data.csrfToken;
  console.log(`[e2e-auth] Generated ${role}.json (${info.principalId} @ ${info.tenantId}, cookies=${cookies.length})`);
}

writeFileSync(path.join(outDir, "csrf-tokens.json"), JSON.stringify(csrfTokens, null, 2));
console.log("[e2e-auth] All 7 storageState files written to", outDir);
