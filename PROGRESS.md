# A2A Form Progress Log

## 2026-12-22 — Integration Round 1 (`integration/round1`)
- Merged all 8 finished lanes (`bot/g01`.. `bot/g08`) cleanly onto `integration/round1` (from `bot/g00` `25a0a3f`) with **0 git merge conflicts**.
- Normalized workspace packages (14 workspace projects in `pnpm-workspace.yaml`), installed `@playwright/test`, and wired `pnpm test`, `pnpm test:e2e`, `pnpm smoke`, `pnpm test:load`, and `pnpm verify`.
- Replaced `node:crypto` in G06 runtime paths (`idempotency.ts`, `a2a/client.ts`, `a2a/server.ts`) with Web-standard `crypto.randomUUID()` and separated test-only `mock-service.ts` from runtime `agents/handlers.ts` so the Worker bundles cleanly with `esbuild --platform=neutral` (zero `node:*` imports).
- Wired `apps/worker/src/wiring.ts` and `apps/worker/src/index.ts`:
  - G01 `evaluatePrecheck` bridged into G03 `D1CaseRepository` (`createDomainPrecheckEvaluator`)
  - G02 `PrincipalResolver` wired into G03 `AuthResolver`, G05 `StaffPrincipal`, and G06 `OAuthDelegationHook`
  - G03 `createCasesRouter` mounted on `/api/v1/forms/*`, `/api/v1/cases/*`, `/api/v1/confirmations/*`, and JSON `/confirm/:confirmationId`
  - G05 `createStaffRouter` mounted on `/api/v1/admin/*` and `/api/v1/staff/*`; 15 admin/staff operations added to `contracts/openapi.yaml` (25 paths, 29 operations)
  - G06 `handleMcp`, `handleA2A`, `agentCard`, `protectedResourceMetadata`, `handleFormManifest` mounted ahead of static assets and backed by `D1CaseRepository`
  - G07 `handleNotifyBatch`, `handleDeadLetterBatch`, and `runScheduledJobs` wired into `queue()` and `scheduled()`
- Wired `apps/web/src/router.tsx` to mount G04's `ApplicantApp` on `/f/:slug`, `/confirm/:confirmationId`, and `/me/cases` backed by a real HTTP `ApplicantClient` (`apps/web/src/lib/http-applicant-client.ts`) sending `Accept-Language`, `Idempotency-Key`, and `X-CSRF-Token`.
- Verified locally with `wrangler dev --local` serving both the Applicant SPA (`dist/public/`) and live Worker APIs (`/healthz`, `/f/relocation`, `/.well-known/agent-card.json`, `/api/v1/unknown` 404 JSON, `POST /mcp` `tools/list`).
