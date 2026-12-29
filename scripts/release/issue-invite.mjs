#!/usr/bin/env node
/**
 * Issue a single login code for an existing organization member, offline.
 *   node scripts/release/issue-invite.mjs --tenant t1 --principal member1 --out /private/dir/invite [--ttl 1800]
 * In a private directory outside the checkout, creates two owner-only files.
 * Apply <prefix>.sql to the chosen D1 before sharing <prefix>.code privately with that member.
 * Revoke an unused invite by setting revoked_at to the current Unix time in milliseconds.
 * Never include a login code in links, shell arguments, deployment logs or tickets.
 */
import { createHash, randomBytes } from "node:crypto";
import { closeSync, openSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

function issue() {
  const { values } = parseArgs({
    options: {
      tenant: { type: "string" },
      principal: { type: "string" },
      out: { type: "string" },
      ttl: { type: "string", default: "1800" },
    },
  });
  const { tenant, principal, out, ttl } = values;
  const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
  if (!tenant || !id.test(tenant) || !principal || !id.test(principal) ||
      !out || !isAbsolute(out) || !/^[1-9]\d{0,4}$/.test(ttl) || Number(ttl) > 86400) throw Error();
  const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
  const dir = relative(root, realpathSync(dirname(out)));
  if (dir !== ".." && !dir.startsWith(".." + sep)) throw Error();

  const code = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(code).digest("hex");
  const issued = Date.now();
  // The NOT NULL constraint rejects a missing or inactive member at import time.
  const sql = `INSERT INTO login_invites (tenant_id, code_hash, principal_id, issued_at, expires_at)
VALUES ('${tenant}', '${hash}',
  (SELECT p.principal_id FROM principals p JOIN tenants t ON p.tenant_id = t.tenant_id
    WHERE p.tenant_id = '${tenant}' AND p.principal_id = '${principal}'
      AND p.kind = 'USER' AND p.disabled_at IS NULL AND t.enabled = 1),
  ${issued}, ${issued + Number(ttl) * 1000});
`;

  const created = [];
  try {
    for (const [ext, content] of [[".sql", sql], [".code", code]]) {
      const path = out + ext;
      const fd = openSync(path, "wx", 0o600);
      created.push(path);
      try { writeFileSync(fd, content); } finally { closeSync(fd); }
    }
  } catch {
    for (const path of created) unlinkSync(path);
    throw Error();
  }
}

try {
  issue();
} catch {
  console.error("Invite not issued. Check --tenant, --principal, --ttl (1–86400 seconds) and --out (new absolute prefix outside checkout).");
  process.exitCode = 1;
}
