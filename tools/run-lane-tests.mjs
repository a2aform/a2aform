import { spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const suites = [
  ["G01 domain", [
    "packages/domain/src/__tests__/flow.test.ts",
    "packages/domain/src/__tests__/replay.test.ts",
    "packages/domain/src/__tests__/acceptance.test.ts",
    "packages/domain/src/__tests__/generic-rules.test.ts",
    "packages/domain/src/__tests__/textarea-rules.test.ts",
    "packages/domain/src/__tests__/repeated-groups-rules.test.ts",
    "packages/domain/src/__tests__/field-engine.test.ts",
    "packages/domain/src/__tests__/rule-engine.test.ts",
    "packages/domain/src/__tests__/simulation-engine.test.ts",
    "packages/domain/src/__tests__/versioning-lifecycles.test.ts",
    "packages/domain/src/__tests__/th-ex-acceptance.test.ts",
  ]],
  ["G02 identity", [
    "packages/adapters/identity/test/identity.test.ts",
    "packages/adapters/identity/test/security-edges.test.ts",
    "packages/adapters/identity/test/remote-oidc-verifier.test.ts",
    "packages/adapters/identity/test/domain-verification.test.ts",
    "packages/adapters/identity/test/g02-authorization-and-security.test.ts",
    "apps/worker/src/identity/routes.test.ts",
    "apps/worker/src/identity/invite-login.test.ts",
    "apps/worker/src/identity/email-login.test.ts",
    "apps/worker/src/identity/oauth-browser.test.ts",
    "apps/worker/src/identity/oauth-hardening.test.ts",
    "apps/worker/src/identity/authorization-hooks.test.ts",
    "apps/web/src/identity/identity.test.ts",
    "apps/web/src/identity/identity-console.test.ts",
  ]],
  ["G03 d1, catalog & cases", [
    "packages/adapters/d1/test/case-repository.test.ts",
    "packages/adapters/d1/test/catalog-migrations.test.ts",
    "packages/adapters/d1/test/catalog-platform.test.ts",
    "packages/adapters/d1/test/catalog-scale-benchmark.test.ts",
    "apps/worker/src/cases/router.test.ts",
    "apps/worker/src/catalog/router.test.ts",
  ]],
  ["G05 forms, builder & staff", [
    "packages/forms/src/forms.test.ts",
    "packages/forms/src/generic-rules.test.ts",
    "packages/forms/src/textarea.test.ts",
    "packages/forms/src/repeated-groups.test.ts",
    "packages/forms/src/builder-g05.test.ts",
    "apps/worker/src/staff/review.test.ts",
    "apps/worker/src/staff/workspace-g05.test.ts",
    "apps/web/src/staff/staff-web.test.ts",
    "apps/web/src/staff/g05-web.test.ts",
  ]],
  ["G06 mcp & a2a", [
    "packages/adapters/mcp/test/mcp.test.ts",
    "packages/adapters/mcp/test/mcp-extended.test.ts",
    "packages/adapters/a2a/test/a2a.test.ts",
    "packages/adapters/a2a/test/a2a-extended.test.ts",
    "apps/worker/src/agents/agents.test.ts",
    "apps/worker/src/agents/g06-extended.test.ts",
    "integrations/test-client/test-client.test.ts",
  ]],
  ["G07 distribution, files, extract, notify & jobs", [
    "packages/adapters/files/files.test.ts",
    "packages/adapters/files/sharing.test.ts",
    "packages/adapters/files/g07-storage-quarantine.test.ts",
    "packages/adapters/extract/extract.test.ts",
    "packages/adapters/notify/notify.test.ts",
    "apps/worker/src/jobs/jobs.test.ts",
    "apps/worker/src/jobs/job-queue.test.ts",
    "apps/worker/src/distribution/distribution.test.ts",
  ]],
  ["G08 catalog & three-instance topology", [
    "scripts/acceptance/relocation.test.mjs",
    "tests/catalog/01-catalog-search-scale.test.ts",
    "tests/catalog/02-builder-lifecycle.test.ts",
    "tests/catalog/03-distribution-offline-sync.test.ts",
    "tests/catalog/04-contribution-15step-loop.test.ts",
    "tests/catalog/05-simulation-13-scenarios.test.ts",
    "tests/catalog/06-protocol-i18n-relocation.test.ts",
    "tests/catalog/07-live-worker-probe.test.ts",
  ]],
  ["G00 integration wiring", [
    "apps/worker/src/wiring.test.ts",
    "apps/worker/src/local-worker-acceptance.test.ts",
    "apps/worker/src/p1-domain-host.test.ts",
    "apps/worker/src/formurl-origin.test.ts",
    "apps/worker/src/hosted-tenant-mcp.test.ts",
    "apps/worker/src/form-link-mcp-discovery.test.ts",
    "apps/worker/src/upload-without-storage.test.ts",
    "apps/worker/src/seed-file-concurrency.test.ts",
    "apps/worker/src/spa-html-lang.test.ts",
    "apps/worker/src/af053-customer-domain.test.ts",
    "apps/worker/src/offline-local-accounts.test.ts",
    "apps/worker/src/generic-forms-r17.test.ts",
    "apps/worker/src/staff-console-i18n.test.ts",
    "apps/worker/src/low-gaps-r18.test.ts",
    "apps/worker/src/textarea-r18.test.ts",
    "apps/worker/src/inbox-applicant-r20.test.ts",
    "apps/worker/src/relocation-wording-r20.test.ts",
    "apps/worker/src/repeated-groups-r20.test.ts",
    "apps/worker/src/repeated-groups-s2.test.ts",
    "apps/worker/src/stability-r21.test.ts",
    "apps/worker/src/repeated-groups-s3.test.ts",
    "apps/worker/src/repeated-groups-s4.test.ts",
    "apps/worker/src/repeated-groups-s5.test.ts",
  ]],
];

for (const [label, files] of suites) {
  console.log(`\n==> Running lane suite: ${label}`);
  const res = spawnSync(process.execPath, ["--test", ...files], {
    cwd: root,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    console.error(`FAIL: lane suite ${label} exited with code ${res.status ?? 1}`);
    process.exit(res.status ?? 1);
  }
}

console.log("\nAll lane Node test suites passed.");
