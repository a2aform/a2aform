# Lane Integration Contracts (G00 Baseline)

This document defines the concrete TypeScript interfaces, mount points, and build rules that lanes **G01–G08** plug into on top of G00's workspace skeleton.

See also [integration.md](integration.md), [architecture.md](architecture.md), and [openapi.yaml](../../contracts/openapi.yaml).

## Shared Package: `@a2aform/contracts`

Path: `packages/contracts/src/`

- `types.ts`: OpenAPI v0.1 schemas (`Manifest`, `Field`, `FormRule`, `Case`, `CaseSummary`, `Precheck`, `Confirmation`, `Receipt`, `Correction`, `ApiErrorBody`, operation request/response DTOs).
- `errors.ts`: `AppError`, `ERROR_STATUS_MAP`, `formatErrorEnvelope`, `errorResponse`, `jsonResponse`.
- `i18n.ts`: Four-locale dictionary loader (`zh-CN`, `en`, `ja`, `es` from `fixtures/locales/*.json`), `negotiateLocale`, `translate`.
- `ports.ts`: Dependency-injection ports (`ClockPort`, `IdGeneratorPort`, `IdentityPort`, `SubRouter`, `SubRouterContext`, `JobsPort`, `WorkerEnv`, `ApiClient`). Uses structural bindings (`D1DatabaseLike`, `R2BucketLike`, `FetcherLike`, `QueueLike`) so pure domain and browser packages never require `@cloudflare/workers-types`.
- `fake-client.ts`: `createFixtureFakeClient()` (`mode: "fixture-fake"`) for isolated UI/adapter development and unit tests.

## Worker Mount Points (`apps/worker/src/router.ts` & `index.ts`)

`createWorkerHandler(deps: WorkerDeps)` exports Cloudflare Workers `{ fetch, queue, scheduled }`.
Route precedence in `fetch`:

1. `GET /healthz`, `GET /readyz` (built-in operational probes, no secret/tenant echo)
2. `/auth/*`, `/oauth/*`, `/.well-known/oauth-*`, `/api/v1/me/grants*` -> `deps.identityRoutes` (**G02**)
3. `/.well-known/agent-card.json`, `/mcp*`, `/a2a*` -> `deps.agentRoutes` (**G06**, gated by `ENABLE_MCP` / `ENABLE_A2A`)
4. `/api/v1/admin/*`, `/api/v1/staff/*` -> `deps.staffRoutes` (**G05**)
5. `/api/v1/forms/*`, `/api/v1/cases/*`, `/api/v1/confirmations/*` -> `deps.casesRoutes` (**G03**)
6. Any other `/api/*` -> structured `404 NOT_FOUND` JSON (never falls through to SPA HTML 200)
7. Static assets & recognized SPA shell paths (`/`, `/f/:slug`, `/confirm/:confirmationId`, `/me/*`, `/staff/*`, `/admin/*`) -> `env.ASSETS.fetch` (`/f/:slug` adds `Link: </api/v1/forms/:slug/manifest>; rel="alternate"; type="application/json"` and `Cache-Control: no-store`)

Background entrypoints:
- `queue(batch, env, ctx)` -> `deps.jobs.consume(batch, env, ctx)` (**G07**)
- `scheduled(controller, env, ctx)` -> `deps.jobs.sweep(controller, env, ctx)` (**G07**)

## Web Mount Points (`apps/web/src/router.tsx` & `apps/web/src/lib/routes.ts`)

`AppRouter({ mounts })` accepts `WebRouteMounts`:

| Lane | Write Paths | Mount Props / Exports |
| --- | --- | --- |
| G01 | `packages/domain/` | Pure TS domain engine (`decide`, field/rule validation, precheck, state machine, receipt logic). Import types from `@a2aform/contracts`; no Cloudflare SDK imports. |
| G02 | `packages/adapters/identity/`, `apps/worker/src/identity/`, `apps/web/src/identity/` | Worker: implement `IdentityPort` + `identityRoutes: SubRouter`. Web: `AuthPage`, `GrantsPage`. |
| G03 | `packages/adapters/d1/`, `apps/worker/src/cases/`, `migrations/d1/` | Worker: implement `casesRoutes: SubRouter` using `rc.identity` (G02), G01 domain engine, and D1 repositories. Sole owner of `migrations/d1/`. |
| G04 | `apps/web/src/applicant/`, `apps/web/src/ui/`, `apps/web/src/i18n/`, `fixtures/locales/` | Web: `FormPage`, `ConfirmationPage`, `MyCasesPage` + shared UI primitives for G05. Consume `useI18n()` and `getApiClient()` from `apps/web/src/lib/`. |
| G05 | `apps/web/src/staff/`, `apps/worker/src/staff/`, `packages/forms/` | Worker: `staffRoutes: SubRouter`. Web: `StaffInboxPage`, `StaffCasePage`, `AdminFormsPage`, `AdminFormEditPage`. |
| G06 | `packages/adapters/mcp/`, `packages/adapters/a2a/`, `apps/worker/src/agents/`, `integrations/` | Worker: `agentRoutes: SubRouter` (8 MCP tools, A2A Agent Card + tasks; NEVER expose `approveAndSubmit`). |
| G07 | `packages/adapters/files/`, `packages/adapters/notify/`, `packages/adapters/extract/`, `apps/worker/src/jobs/` | Worker: `jobs: JobsPort` (`consume`, `sweep`) and upload preparation service consumed by G03. |
| G08 | `tests/`, `qa/results/`, `scripts/smoke/` | Replace `tools/stub-runner.mjs` hooks in `package.json` with real Playwright E2E (`pnpm test:e2e`), load (`pnpm test:load`), and read-only `pnpm smoke`. |

## Build & Verification Rules

- Single commit produces `dist/public/index.html` and `dist/worker/index.js`.
- Run `pnpm verify` before opening/updating a PR (`lint` + `typecheck` + `test` + `build` + `python -B tools/verify.py`).
- Never commit secrets, account IDs, or private `a2aform/saas` content to this repository.
