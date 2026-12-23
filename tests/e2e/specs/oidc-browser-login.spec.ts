import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { REPO_ROOT } from "../support/fixtures";

/**
 * Regression: organization (OIDC) login must work in a real browser.
 *
 * The OIDC state cookie is named `__Host-a2aform-oidc`. Browsers reject `__Host-` cookies
 * unless they carry Path=/, so a state cookie scoped to Path=/auth/callback is silently
 * dropped and /auth/callback fails with 400 INVALID_OIDC_STATE. API-level checks that copy
 * the Set-Cookie value into the Cookie header by hand cannot see this.
 *
 * This spec starts its own isolated local Worker over HTTPS on loopback (so every browser,
 * including WebKit, which drops Secure cookies on plain-http loopback, applies the real
 * Secure/`__Host-` cookie rules), its own loopback OIDC provider and its own D1 state.
 * The browser follows the redirects itself; no cookie is forwarded by the test.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const TENANT = "t_qingyu";
const SUBJECT = "u_linxia";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor(url: string, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(2000) });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`timed out waiting for ${url}`);
}

function stop(child: ChildProcess | undefined): void {
  if (!child || child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }
}

function cookieAttributes(setCookie: string): { name: string; attrs: Map<string, string | true> } {
  const [nameValue, ...rest] = setCookie.split(";").map((p) => p.trim());
  const attrs = new Map<string, string | true>();
  for (const a of rest) {
    const eq = a.indexOf("=");
    if (eq === -1) attrs.set(a.toLowerCase(), true);
    else attrs.set(a.slice(0, eq).trim().toLowerCase(), a.slice(eq + 1).trim());
  }
  return { name: (nameValue ?? "").split("=")[0] ?? "", attrs };
}

test.describe("OIDC browser login (real browser cookie handling)", () => {
  let dir = "";
  let appOrigin = "";
  let idpOrigin = "";
  let worker: ChildProcess | undefined;
  let idp: ChildProcess | undefined;
  let setupError = "";

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    try {
      const wrangler = path.join(REPO_ROOT, "node_modules/.bin/wrangler");
      const workerBundle = path.join(REPO_ROOT, "dist/worker/index.js");
      if (!existsSync(workerBundle)) throw new Error("dist/worker/index.js missing; run pnpm build first");
      dir = mkdtempSync(path.join(tmpdir(), "a2aform-oidc-browser-"));
      const appPort = await freePort();
      const idpPort = await freePort();
      appOrigin = `https://localhost:${appPort}`;
      idpOrigin = `http://localhost:${idpPort}`;

      const key = path.join(dir, "localhost.key");
      const cert = path.join(dir, "localhost.crt");
      const ossl = spawnSync(
        "openssl",
        ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2",
          "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"],
        { encoding: "utf8" },
      );
      if (ossl.status !== 0) throw new Error("openssl could not create a loopback certificate: " + ossl.stderr);

      const state = path.join(dir, "state");
      const config = path.join(dir, "wrangler.oidc-browser.jsonc");
      writeFileSync(
        config,
        JSON.stringify({
          name: "a2aform-oidc-browser",
          main: workerBundle,
          compatibility_date: "2026-06-01",
          assets: { directory: path.join(REPO_ROOT, "dist/public"), binding: "ASSETS", run_worker_first: true },
          vars: { APP_ENV: "local", APP_ORIGIN: appOrigin },
          d1_databases: [
            {
              binding: "DB",
              database_name: "oidc-browser",
              database_id: "00000000-0000-0000-0000-00000000b8c1",
              migrations_dir: path.join(REPO_ROOT, "migrations/d1"),
            },
          ],
          r2_buckets: [{ binding: "FILES", bucket_name: "oidc-browser-files" }],
        }),
      );
      const providerSql = path.join(dir, "provider.sql");
      writeFileSync(
        providerSql,
        `INSERT OR REPLACE INTO oidc_providers (tenant_id, issuer, client_id, authorization_endpoint, token_endpoint, redirect_uri, enabled) ` +
          `VALUES ('${TENANT}', '${idpOrigin}', 'a2aform-loopback-e2e', '${idpOrigin}/authorize', '${idpOrigin}/token', '${appOrigin}/auth/callback', 1);\n` +
          `INSERT OR IGNORE INTO identity_links (tenant_id, issuer, subject, principal_id) VALUES ('${TENANT}', '${idpOrigin}', '${SUBJECT}', '${SUBJECT}');\n`,
      );
      const base = ["--local", "--persist-to", state, "--config", config];
      const steps: string[][] = [
        ["d1", "migrations", "apply", "oidc-browser", ...base],
        ["d1", "execute", "oidc-browser", ...base, "--file", path.join(REPO_ROOT, "scripts/local/seed-local.sql")],
        ["d1", "execute", "oidc-browser", ...base, "--file", providerSql],
      ];
      for (const args of steps) {
        const r = spawnSync(wrangler, args, { cwd: dir, encoding: "utf8", env: { ...process.env, CI: "1" } });
        if (r.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(" ")} failed: ${r.stdout}\n${r.stderr}`);
      }

      idp = spawn(process.execPath, [path.join(here, "../support/loopback-oidc-provider.mjs")], {
        env: { ...process.env, IDP_PORT: String(idpPort), IDP_SUBJECT: SUBJECT },
        stdio: "ignore",
        detached: true,
      });
      worker = spawn(
        wrangler,
        ["dev", ...base, "--port", String(appPort), "--ip", "127.0.0.1", "--local-protocol", "https",
          "--https-cert-path", cert, "--https-key-path", key],
        { cwd: dir, stdio: "ignore", detached: true, env: { ...process.env, CI: "1" } },
      );
      await waitFor(`${idpOrigin}/jwks`, 30_000);
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
      await waitFor(`${appOrigin}/healthz`, 90_000);
    } catch (e) {
      setupError = (e as Error).message;
    }
  });

  test.afterAll(async () => {
    stop(worker);
    stop(idp);
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  test("OIDC login completes in the browser and lands signed in at /me/cases", async ({ browser, playwright }, testInfo) => {
    test.setTimeout(120_000);
    expect(setupError, "local HTTPS worker + loopback OIDC provider setup").toBe("");
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: "zh-CN" });
    try {
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));
      const loginResponse = page.waitForResponse((r) => new URL(r.url()).pathname === "/auth/login" && new URL(r.url()).origin === appOrigin);
      const callbackResponse = page.waitForResponse((r) => new URL(r.url()).pathname === "/auth/callback");

      await page.goto(`${appOrigin}/auth/login?returnTo=%2Fme%2Fcases`);

      const login = await loginResponse;
      expect(login.status()).toBe(302);
      // WebKit does not expose Set-Cookie on navigation responses, so read the header of
      // a separate /auth/login response from the same Worker (the browser flow below is untouched).
      // (separate request context: it must not share or overwrite the browser's cookie jar)
      const probeCtx = await playwright.request.newContext({ ignoreHTTPSErrors: true });
      const headerProbe = await probeCtx.get(`${appOrigin}/auth/login?returnTo=%2Fme%2Fcases`, { maxRedirects: 0 });
      expect(headerProbe.status()).toBe(302);
      const setCookies = (await headerProbe.headersArray()).filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value);
      await probeCtx.dispose();
      void login;
      const stateCookie = setCookies.find((c) => c.startsWith("__Host-a2aform-oidc="));
      expect(stateCookie, "GET /auth/login sets the OIDC state cookie").toBeTruthy();
      const { name, attrs } = cookieAttributes(stateCookie!);
      expect(name.startsWith("__Host-")).toBe(true);
      expect(attrs.get("path"), "__Host- cookies must use Path=/ or browsers drop them").toBe("/");
      expect(attrs.has("secure"), "__Host- cookies must be Secure").toBe(true);
      expect(attrs.has("domain"), "__Host- cookies must not set Domain").toBe(false);
      expect(attrs.has("httponly")).toBe(true);

      const callback = await callbackResponse;
      const callbackBody = callback.status() === 302 ? "" : await callback.text().catch(() => "");
      expect(callback.status(), `GET /auth/callback status; body: ${callbackBody}`).toBe(302);

      await page.waitForURL((u) => u.origin === appOrigin && u.pathname === "/me/cases", { timeout: 30_000 });
      const cookies = await context.cookies(appOrigin);
      expect(cookies.map((c) => c.name), "browser stored the session cookie").toContain("__Host-a2aform");
      expect(cookies.map((c) => c.name), "state cookie cleared after callback").not.toContain("__Host-a2aform-oidc");

      const session = await page.evaluate(async () => (await fetch("/auth/session", { credentials: "same-origin" })).json());
      expect(session.authenticated).toBe(true);
      expect(session.principalId).toBe(SUBJECT);
      // The applicant cases API must accept the browser session established by the OIDC login.
      const casesStatus = await page.evaluate(async () => (await fetch("/api/v1/forms/relocation/cases", { credentials: "same-origin" })).status);
      expect(casesStatus, "applicant cases API with the OIDC browser session").toBe(200);
      // The /me/cases page itself must render for the OIDC-signed-in user (regression:
      // grant summaries used to crash the page with "Cannot read properties of undefined (reading 'map')").
      await expect(page.getByRole("heading", { name: "我的申请" }).first()).toBeVisible();
      await expect(page.getByText("已授权的助手").first()).toBeVisible();
      expect(pageErrors, "no uncaught browser errors on /me/cases after OIDC login").toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`oidc-browser-login-${testInfo.project.name}.png`), fullPage: true });

      // Replaying the consumed callback in the same browser must be refused.
      const replay = await page.goto(callback.url());
      expect(replay?.status()).toBe(400);
    } finally {
      await context.close();
    }
  });
});
