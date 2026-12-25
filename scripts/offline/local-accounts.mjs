#!/usr/bin/env node
/**
 * Offline local-account administration (AF-032). Runs on the intranet machine; no network.
 *
 *   node local-accounts.mjs <command> [options]
 *
 * Commands:
 *   hash                                   read a password from stdin and print its PBKDF2 hash
 *   create   --tenant T --username U --principal P [--password-stdin]
 *   set-password --tenant T --username U [--password-stdin]
 *   disable | enable | unlock --tenant T --username U
 *   list     --tenant T
 *   host     --tenant T --hostname H       register an intranet hostname/IP as an ACTIVE host of T
 *   sql      ...                           print the SQL instead of executing it
 *
 * By default commands execute against the local D1 database through the bundled wrangler
 * (options: --wrangler <path> --config <wrangler.json> --persist-to <dir> --database <name>).
 * With --sql the generated SQL is written to stdout, so it can be reviewed or applied manually.
 * Passwords are read from stdin (or prompted without echo on a terminal), never from argv.
 */
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PBKDF2_ITERATIONS = 600_000;
export const MIN_PASSWORD_LENGTH = 12;
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const HOST_RE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

export function hashPassword(password, iterations = PBKDF2_ITERATIONS) {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(password.normalize("NFKC"), salt, iterations, 32, "sha256");
  return ["pbkdf2-sha256", String(iterations), salt.toString("base64"), hash.toString("base64")].join("$");
}

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const flag = (n) => args.includes(n);
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

function die(msg) { console.error("error: " + msg); process.exit(2); }

async function readPassword() {
  if (!process.stdin.isTTY) {
    let data = "";
    for await (const chunk of process.stdin) data += chunk;
    return data.replace(/\r?\n$/, "");
  }
  process.stderr.write("Password: ");
  const stdin = process.stdin;
  stdin.setRawMode(true);
  stdin.resume();
  let pw = "";
  await new Promise((resolve) => {
    const onData = (buf) => {
      for (const ch of buf.toString("utf8")) {
        if (ch === "\r" || ch === "\n") { stdin.setRawMode(false); stdin.pause(); stdin.off("data", onData); process.stderr.write("\n"); resolve(); return; }
        if (ch === "\u0003") process.exit(130);
        if (ch === "\u007f") pw = pw.slice(0, -1); else pw += ch;
      }
    };
    stdin.on("data", onData);
  });
  return pw;
}

function checkPassword(pw) {
  if (pw.length < MIN_PASSWORD_LENGTH) die("password must be at least " + MIN_PASSWORD_LENGTH + " characters");
  if (pw.length > 256) die("password must be at most 256 characters");
}

function need(name, re) {
  const v = opt(name);
  if (!v) die("missing " + name);
  if (re && !re.test(v)) die("invalid " + name + ": " + v);
  return v;
}

const here = path.dirname(fileURLToPath(import.meta.url));
function execute(sql) {
  const wrangler = opt("--wrangler", path.join(here, "runtime/node_modules/wrangler/bin/wrangler.js"));
  const config = opt("--config", path.join(here, "wrangler.offline.json"));
  const persist = opt("--persist-to", path.join(here, "data"));
  const database = opt("--database", "a2aform-offline-db");
  if (!existsSync(wrangler)) die("wrangler not found at " + wrangler + " (use --wrangler or --sql)");
  const dir = mkdtempSync(path.join(tmpdir(), "a2aform-acct-"));
  const file = path.join(dir, "stmt.sql");
  writeFileSync(file, sql, { mode: 0o600 });
  const node = process.execPath;
  const res = spawnSync(node, [wrangler, "d1", "execute", database, "--local", "--config", config, "--persist-to", persist, "--file", file, "--json"], {
    encoding: "utf8",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
  });
  rmSync(dir, { recursive: true, force: true });
  if (res.status !== 0) { console.error(res.stdout); console.error(res.stderr); die("wrangler d1 execute failed"); }
  return res.stdout;
}

async function main() {
  const now = Math.floor(Date.now() / 1000);
  let sql = "";
  if (cmd === "hash") {
    const pw = await readPassword();
    checkPassword(pw);
    console.log(hashPassword(pw));
    return;
  }
  if (cmd === "create") {
    const tenant = need("--tenant", ID_RE), username = need("--username", USERNAME_RE), principal = need("--principal", ID_RE);
    const pw = await readPassword();
    checkPassword(pw);
    sql = "INSERT INTO local_accounts (tenant_id, username, principal_id, password_hash, created_at, updated_at) " +
      "SELECT " + [q(tenant), q(username.toLowerCase()), q(principal)].join(", ") + ", " + q(hashPassword(pw)) + ", " + now + ", " + now +
      " WHERE EXISTS (SELECT 1 FROM principals WHERE tenant_id = " + q(tenant) + " AND principal_id = " + q(principal) + " AND kind = 'USER');\n" +
      "SELECT username, principal_id FROM local_accounts WHERE tenant_id = " + q(tenant) + " AND username = " + q(username.toLowerCase()) + ";\n";
  } else if (cmd === "set-password") {
    const tenant = need("--tenant", ID_RE), username = need("--username", USERNAME_RE);
    const pw = await readPassword();
    checkPassword(pw);
    sql = "UPDATE local_accounts SET password_hash = " + q(hashPassword(pw)) + ", failed_attempts = 0, locked_until = NULL, updated_at = " + now +
      " WHERE tenant_id = " + q(tenant) + " AND username = " + q(username) + ";\nSELECT username FROM local_accounts WHERE tenant_id = " + q(tenant) + " AND username = " + q(username) + ";\n";
  } else if (cmd === "disable" || cmd === "enable" || cmd === "unlock") {
    const tenant = need("--tenant", ID_RE), username = need("--username", USERNAME_RE);
    const set = cmd === "disable" ? "disabled_at = " + now : cmd === "enable" ? "disabled_at = NULL" : "failed_attempts = 0, locked_until = NULL";
    sql = "UPDATE local_accounts SET " + set + ", updated_at = " + now + " WHERE tenant_id = " + q(tenant) + " AND username = " + q(username) + ";\n";
    if (cmd === "disable") {
      sql += "UPDATE sessions SET revoked_at = " + (now * 1000) + " WHERE tenant_id = " + q(tenant) + " AND revoked_at IS NULL AND principal_id IN (SELECT principal_id FROM local_accounts WHERE tenant_id = " + q(tenant) + " AND username = " + q(username) + ");\n";
    }
  } else if (cmd === "list") {
    const tenant = need("--tenant", ID_RE);
    sql = "SELECT username, principal_id, disabled_at, failed_attempts, locked_until, last_login_at FROM local_accounts WHERE tenant_id = " + q(tenant) + " ORDER BY username;\n";
  } else if (cmd === "host") {
    const tenant = need("--tenant", ID_RE), hostname = need("--hostname", HOST_RE).toLowerCase();
    sql = "INSERT OR REPLACE INTO tenant_hosts (hostname, tenant_id, state, verified_at, verification_token, https_enabled) VALUES (" + q(hostname) + ", " + q(tenant) + ", 'ACTIVE', " + now + ", 'offline-intranet', 1);\n";
  } else {
    console.error("usage: local-accounts.mjs <hash|create|set-password|disable|enable|unlock|list|host> [options]");
    process.exit(2);
  }
  if (flag("--sql")) { process.stdout.write(sql); return; }
  const out = execute(sql);
  process.stdout.write(out);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
