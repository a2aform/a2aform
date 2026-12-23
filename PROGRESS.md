# A2A Form Progress Log

## 2026-12-23 — Round 17 delivery refresh (`docs/delivery-refresh-r17`, based on `integration/round17` 61008da)
- Round 17 (`61008da`, PR #35 integrating PR #32 generic forms audit fixes, PR #33 staff/reviewer console in zh-CN, en, ja, es, PR #34 localized default correction reason, localized `relocation-webonly` for applicants and MCP, and the inbox applicant column, and PR #31 round 16 docs) was deployed to staging at 15:41 CST (Worker `ddf960cc`, rollback `336873b0`). No migrations. All round 16 checks passed again; the staff console is localized and the inbox shows the applicant ID. `relocation-webonly`, the sample forms and the default correction reason could not be checked on staging because those forms and cases are not there. Cases stayed 26. R2 is still unavailable (`/readyz` 503).
- Open follow-up: PR #36 (round 18 gaps audit, `a0b4bec`) is not merged and not deployed.
- Leftovers from the earlier docs review: the independent A2A client row in `integrations/README.md` now records its later local Worker retest and the staging checks; the duplicate old H1 in TEST-REPORT.md is removed; the pnpm version in the release record (10.33.0) was checked against the build machine and build logs and is correct.
- Updated: `docs/delivery/delivery-checklist.md`, `release-record.md`, `demo-evidence.md`, `known-issues.md`, `cloudflare.md` (migration range), `integrations/README.md`, TEST-REPORT.md, PROGRESS.md, CHANGELOG.md. Documentation only.
- Acceptance unchanged: 49 PASS / 7 NOT_RUN. Not merged, not deployed.

## 2026-12-23 — Round 16 delivery refresh (`docs/delivery-refresh-r16`, based on `integration/round16` 1f29aae)
- Round 16 (`1f29aae`, PR #30 integrating PR #27 docs refresh r15, PR #28 customer domain verification and PR #29 offline local accounts and release package) was deployed to staging at 13:57 CST (Worker `336873b0`, rollback `c928d0c2`). Migration `0006_local_accounts.sql` added only empty local-account tables and indexes. Local account login is not enabled on staging (`/auth/local-account/login` 404). `/admin/domains` works for admins and denies applicants; `/auth/session` on an unknown host returns `authenticated:false`. New checks 24 passed, 0 failed; round 15 checks still pass. Cases 25 -> 26 because the upload check created an extra draft. R2 is still unavailable (`/readyz` 503).
- AF-032 and AF-053 gained product features and local drill evidence, but stay NOT_RUN pending manual acceptance.
- Updated: `docs/delivery/delivery-checklist.md` (including the stale item 8 gap text), `release-record.md`, `demo-evidence.md`, `known-issues.md`, `self-host-operations.md`, TEST-REPORT.md, PROGRESS.md, CHANGELOG.md. Documentation only.
- Acceptance unchanged: 49 PASS / 7 NOT_RUN. Not merged, not deployed.

## 2026-12-23 — Round 15 delivery refresh (`docs/delivery-refresh-r15`, based on `integration/round9` e989ce4)
- Delivery docs refreshed for rounds 14 and 15. Round 14 (`016ffb5`, PR #23 docs and PR #24 `<html lang>` follows `?lang=`) was deployed to staging at 12:24 CST (Worker `0fe4a673`); rendered `<html lang>` check 71 passed, 0 failed. Round 15 (`e989ce4`, PR #25 server-side HTML language and PR #26 `ui_locales` on `/auth/login`) was deployed at 13:02 CST (Worker `c928d0c2`), together with the separate demo IdP (`719f004d`), which now shows zh-CN, en, ja, es. Server-language and sign-in checks 73 passed, 0 failed; rendered `<html lang>` 71 passed, 0 failed. R2 is still unavailable (`/readyz` 503, uploads 503).
- Remaining: without `?lang=` in the URL, the HTML served by the Worker still says `<html lang="zh-CN">` until the app loads.
- Updated: `docs/delivery/delivery-checklist.md`, `release-record.md`, `demo-evidence.md`, `known-issues.md`, TEST-REPORT.md, PROGRESS.md, CHANGELOG.md. Documentation only.
- Acceptance unchanged: 49 PASS / 7 NOT_RUN. Not merged, not deployed.

## 2026-12-23 — Round 13 delivery refresh and AF-034 recheck (`docs/delivery-refresh-r13`, based on `integration/round9` 31974ed)
- Delivery docs refreshed to the current state: admin form editor UI (PR #19) deployed in staging round 12 (`74a8128`, Worker `c5db7a4b`, 11:36 CST); editor layout PR #20, cost amounts PR #21 and applicant not-found fix PR #22 merged into `31974ed` and deployed in staging round 13 (Worker `cc953b51`, 11:59 CST). The endless-loading page for missing or unpublished applicant forms is fixed by PR #22 and confirmed on staging in four languages. R2 is still unavailable (`/readyz` 503, uploads 503).
- Updated: `docs/delivery/delivery-checklist.md`, `release-record.md`, `demo-evidence.md`, `known-issues.md`, TEST-REPORT.md, PROGRESS.md, CHANGELOG.md. Documentation only.
- AF-034 recheck on `31974ed`: the self-host configuration run in production mode (HTTPS, OIDC browser login, no R2) on local `wrangler dev` matched staging in all 9 shared scenarios. The self-hosted side is still not a deployed self-hosted instance, so AF-034 stays NOT_RUN. Evidence: repository-external `evidence/af034-r13/SUMMARY.md`.
- Acceptance unchanged: 49 PASS / 7 NOT_RUN. Not merged, not deployed.

## 2026-12-23 — Round 13 cost estimate and acceptance gap recheck (`docs/cost-acceptance-r13`, based on `integration/round9` 74a8128)
- Cost estimate filled with amounts from the official Cloudflare pricing pages fetched on 2026-12-23 (Workers, D1, R2, Queues, Observability). Small pilot about $5.00/month; 20 concurrent users during working hours about $242.15/month; 20 concurrent users around the clock about $1,183.01/month. D1 writes per request and CPU per request are assumptions.
- AF-032 and AF-053 local drills rerun on 44b6c2a with the scripts from PR #8. Results match the PR #8 fix round. AF-032 still has no local accounts and no offline release package. AF-053 still has no real DNS/certificate verifier outside local mode, no customer-hostname onboarding and no login on customer domains.
- Non-Inspector clients: @wong2/mcp-cli 2.0.0 lists tools from the ordinary form link but crashes client-side when a tool needing authorization is selected. @h1deya/mcp-client-cli 0.4.4 with gemini-2.5-flash, configured with the ordinary form link and a pre-issued delegated token, completed first filling and correction resume on the same caseId with two receipts, asked only for the missing signedProof, and did not claim receipt before browser confirmation. From the two AF-003 cross-origin test addresses it failed to connect and the other origin received 0 requests. It does not perform OAuth itself and is not an approved assistant.
- Acceptance unchanged: 49 PASS / 7 NOT_RUN. Evidence: repository-external `evidence/cost-acceptance-r13/SUMMARY.md`. Docs only; not merged, not deployed.

## 2026-12-23 — Integration Round 9 (`integration/round9`, based on `integration/round8` bd9002c)
- Combined `feature/generic-forms` (PR #7, 17f7b5b), `test/p1-offline-domain` (PR #8, b0920fa) and `test/formurl-origin` (PR #10, 796dc7f) into `integration/round8` (PR #9, includes round 7 OIDC verifier) with normal merge commits 30cfa17, d3db3f6, cf4df1c.
- One conflict, in `tools/run-lane-tests.mjs`: both #8 and #10 added a test file to the G00 suite; both files kept. `wiring.ts` auto-merged; the round 7 OIDC verifier wiring, the generic-forms changes and the formUrl origin check are all present.
- OpenAPI operations: 38 on round 8 + 1 (admin domain unbind DELETE from #8) = 39; `qa/check_contract.py` expects 39.
- `pnpm verify` PASS. Full Playwright, 4 projects, local worker on 127.0.0.1:8803 with `--log-level warn`: 264 passed, 32 failed; the 32 are the 8 pending placeholders x 4 projects; 0 real failures.
- AF-052 failures on the #10 branch run (4, one per project): test setup, not a regression. That worker was started without `--log-level warn`, so wrangler's own `[wrangler:info] GET /confirm/<id>` request lines went into the captured log. The application `http.request` log lines still use the route template `/confirm/:confirmationId`. Reproduced on round 9 by starting the same build without `--log-level warn` (4 failures) and passing with it. Test unchanged.
- Local relocation web demo reached ACCEPTED with two distinct receipts. Generic sample form flows (web, MCP, A2A) and the OIDC browser login regression passed on all 4 projects.
- Acceptance unchanged. Not merged, not deployed.

## 2026-12-23 — Integration Round 7 (`integration/round7`, based on `integration/round6` 86a0a10)
- Added `RemoteOidcTokenVerifier`: authorization code exchange with PKCE at the configured token endpoint (public client, no secret), OIDC discovery and JWKS with caching, RS256/ES256 signature verification, rejection of `none` and unexpected algorithms, fail-closed on network errors, timeouts, unknown kid, bad signature and discovery issuer mismatch. HTTPS required except loopback when `APP_ENV=local`.
- `apps/worker/src/wiring.ts` now wires the real verifier for every runtime; the mock verifier is never wired outside tests. Optional `oidcVerifier` override exists for tests.
- 18 unit tests added and registered in `tools/run-lane-tests.mjs`. Local-worker end-to-end login through `/auth/login` and `/auth/callback` succeeded for linked principal `u_linxia`; tampered tokens rejected.
- `pnpm verify` PASS. Full Playwright: 244 passed, 32 placeholder failures, 0 real failures.
- Acceptance unchanged: 49 PASS / 7 NOT_RUN. Not merged, not deployed.

## 2026-12-23 — Integration Round 6 (`integration/round6`, tested `dd128cb`)
- AF-003 review: acceptance-map plans "真实助手客户端+外站请求日志" with layers client;manual. Round 5 marked AF-003 PASS with the repository reference client. `qa/results/README.md` says reference evidence cannot make a product case PASS and different layers cannot replace each other; no documented rule allows a repository reference client as client evidence. AF-003 is back to NOT_RUN; the round 5 run stays in the actual/evidence columns as reference evidence (`kind=reference`). No real MCP-capable assistant client is installed on this machine, so no client run was captured.
- Homepage defect (seen on the staging deployment): reproduced locally on `integration/round5`. Root cause: `HomePage` in `apps/web/src/router.tsx` rendered the same four navigation targets as buttons under the top-bar navigation, and the shell/top bar/card/buttons used class names without CSS rules, so links, buttons and the select fell back to browser defaults. In the current code and on the staging screenshots the top bar is translated in all four locales; raw keys such as `nav.staff` were not reproduced. Fixed by using the shared `a2a-*` styles and removing the repeated body buttons. New `homepage.spec.ts`: 32 failed / 4 passed before the fix, 36 passed after.
- README no longer says there is no working web app or Worker.
- `pnpm verify`: PASS. Full Playwright, 4 projects: 244 passed, 32 failed; all 32 are the 8 explicit pending placeholders x 4 projects; 0 real failures. An earlier full run had one webkit failure in the correction-loop browser test (field `renterName` empty); it passed 5/5 on repeat and in the full rerun.
- Acceptance: **49 PASS / 0 FAIL / 0 BLOCKED / 7 NOT_RUN** (P0: 49 PASS / 5 NOT_RUN; P1: 2 NOT_RUN). `mvpAccepted=false`. Not merged, nothing deployed.

## 2026-12-23 — Integration Round 5 (`integration/round5`, tested `9d6a5f3`)
- AF-003: added a reference assistant discovery client that follows the documented same-origin discovery rules, and an executable acceptance run with a separate other-origin collector. Cross-origin manifest page, same-origin entry redirecting to the other origin, and same-origin manifest redirecting to the other origin were all refused; the other origin received 0 requests during the client scenarios; field and attachment sends were refused after refusal; the browser returned to the original page. Control real form page was trusted. Recorded as PASS using the repository reference client, not a third-party branded assistant.
- AF-048: staging and production configs rendered from the example template with fictional ids; no shared business resources; negative comparisons detected. New release guard refused unpinned SHA, version mismatch and production workers.dev. Recorded as PASS for the template configuration review; real resources still need checking after deployment.
- AF-034: same build on self-hosted and SaaS-style local configs, 9 shared scenarios identical. Kept NOT_RUN because no hosted SaaS test tenant was compared.
- AF-050: local rollback drill rehearsal (6829d49 -> 9d6a5f3 -> 6829d49), two submitted cases, receipts and files unchanged after upgrade, rollback and isolated restore. Kept NOT_RUN until the staging drill.
- Docs added: API, MCP/A2A, discovery rules, self-host and SaaS operations, environment separation, rollback drill, cost estimate, known issues.
- `pnpm verify`: PASS. Full Playwright, 4 projects: 208 passed, 32 failed; all 32 are the 8 explicit pending placeholders x 4 projects; 0 real failures.
- Acceptance: **50 PASS / 0 FAIL / 0 BLOCKED / 6 NOT_RUN** (P0: 50 PASS / 4 NOT_RUN; P1: 2 NOT_RUN). `mvpAccepted=false`. Not merged, nothing deployed.

## 2026-12-23 — Integration Round 4 (`integration/round4`, tested `cd119f5`)
- Product (`7ed519c`): extraction review and human correction endpoints (AF-036), admin custom-domain binding routes with local simulated DNS/certificate (AF-037), anonymous sessions limited to forms that allow anonymous use and to the form they were issued for, redacted application request log with route templates (AF-052), HTTP to HTTPS redirect for public hosts, missing home page translations. Tests (`23f2cec`, `cd119f5`): AF-008 locate-and-correct checks, AF-052 log checks, anonymous-scope regression, load backlog sampling and notification workload, contract operation count 29 -> 38 (OpenAPI has 38).
- AF-011 failed once on webkit in the first full round 4 run (delegated read of form A returned 403). Root cause: test isolation, not a product defect. The AF-041 test running in parallel on another project disabled the MCP channel on the shared `relocation` form, and the delegated read was correctly refused with `403 CHANNEL_DISABLED` (trace response body and worker log). Reproduced by running only AF-011 and AF-041 together (failures on every project across 6 runs). Fix: AF-041 now publishes its own form and authorizes a delegated connector for that form; its original assertions are kept and checks were added (write allowed while enabled, `CHANNEL_DISABLED` while disabled, case unchanged, allowed again after re-enable).
- Full Playwright, 4 projects, on `cd119f5`: **204 passed, 32 failed**; all 32 failures are the 8 explicit pending placeholders x 4 projects; **0 real failures**. `pnpm verify`: PASS.
- AF-056 second full load run (20 users x 900 s): PASS, 0 errors, query P95 262 ms, save P95 320 ms, precheck P95 312 ms, backlog max 2 final 0, 60/60 notification submissions. Notification latency submit to SENT P50 10 s / P95 15 s; attachment uploads listed separately P95 290 ms; no model on the local worker. The first full run failed (save 2 errors, precheck 5 errors) and is kept as `af056-load-round4-interrupted-by-rebuild.json`.
- Acceptance: **48 PASS / 0 FAIL / 0 BLOCKED / 8 NOT_RUN** (P0: 48 PASS / 6 NOT_RUN; P1: 2 NOT_RUN). NOT_RUN -> PASS: AF-008, AF-031, AF-036, AF-037, AF-041, AF-046, AF-052, AF-056. `mvpAccepted=false`.
- Not merged, nothing deployed to staging, no generic multi-form work.

## 2026-12-23 — Integration Round 3 (`integration/round1`, HEAD `f87cfa7`)
- Ran `pnpm verify` (PASS) and the full G08 Playwright suite on chromium, webkit, mobile-chromium and mobile-webkit against a freshly restarted local `wrangler dev` (local D1 + R2): **196 passed, 32 failed**, where all 32 failures are the 8 explicit pending placeholders (AF-032, 034, 043, 048, 050, 051, 053, 056) x 4 projects. **0 real failures**, 0 flaky.
- Fixed product defects found in round 3:
  - Reviewer queue: inbox was oldest-first and the console loaded only the first 100 cases, so newly submitted cases could not be opened (AF-006 and correction-loop timeouts). Console now follows `nextCursor` and renders pages as they arrive; queue is newest first; D1 staff list returns only cases with a formal submission (no LIMIT truncation).
  - Reviewer inbox hydrated every case with 4 queries per case (1.4-3 s per page with a few hundred cases); now batched into 5 queries.
  - Outbox `next_attempt_at` stored non-integer time; correction outbox kind; notification recipients were always null and mail disabled, so notifications were never delivered. Local worker now resolves recipients from D1 and uses the local mail stub when `APP_ENV=local`; legacy outbox kinds map to templates.
  - Scheduled orphan cleanup scanned prefix `t/` while objects live under `tenants/`, so orphans were never removed (AF-047).
  - Anonymous-mode notice existed but was never rendered, and `/auth/anonymous` set only a Secure `__Host-` cookie that local WebKit drops over http (AF-042).
  - Precheck could run before an in-flight upload finished and evaluate the previous attachment.
  - Submission findings persistence, specialist resolution, unclear-proof handling, private form enforcement, agent form-scope 403s, staff file routing, per-form MCP/A2A toggle on existing cases.
- Acceptance: `qa/results/acceptance-results.csv` now **40 PASS / 0 FAIL / 0 BLOCKED / 16 NOT_RUN** (P0: 40 PASS / 14 NOT_RUN; P1: 2 NOT_RUN). `mvpAccepted=false`.
- Not merged to main, nothing deployed to Cloudflare, no generic multi-form work.

## 2026-12-22 — Integration Round 2 (`integration/round1`)
- **D1 Runtime Persistence & Migration `0003`**:
  - Added `migrations/d1/0003_runtime_persistence.sql` covering `tenant_hosts` verification fields, `principals.kind`, `sessions` columns, `oidc_providers`, `oidc_transactions`, `oauth_authorization_codes`, `oauth_access_tokens`, `staff_idempotency`, `a2a_tasks`, and `outbox` delivery journal columns + `outbox_delivery_journal`.
  - Replaced in-memory runtime stores in `apps/worker/src/wiring.ts` with `D1IdentityStore`, `D1StaffStore`, `d1SqlExecutor` / `D1DeliveryJournal` / `D1UploadMetadataStore`, and `D1A2ATaskStore` (fixing a recursive `loadTask`/`saveTask` stack overflow in `packages/adapters/a2a/src/server.ts` caught by live testing).
  - Wired G07 attachment ingress (magic-byte sniffing, SHA-256, heuristic scan, deterministic PDF text extraction, local R2 `FILES` bucket) and G05 `SubmissionFileReader` to D1 + R2.
- **Local Seed, Local-Only Dev Login & Staff/Admin Console**:
  - Added `scripts/local/seed-local.mjs` (migrations `0001`–`0003` + fictional tenants `t_qingyu`/`t_other`, published `relocation` v3 form, 7 G08 test identities, and pre-seeded `a2a_at_` local OAuth grant) and `scripts/local/generate-e2e-auth.mjs` (`E2E_AUTH_DIR` Playwright `storageState` generator).
  - Added local-only `POST /auth/local-login` strictly gated on `APP_ENV=local` and loopback host (`localhost` / `127.0.0.1`).
  - Mounted `apps/web/src/staff/StaffConsoleApp.tsx` at `/staff`, `/staff/cases/:caseId`, `/admin/forms`, and `/admin/forms/:slug` (including responsive mobile horizontal scroll wrapper for narrow viewports).
- **Live End-to-End Business Loop in `wrangler dev --local` (D1 + R2)**:
  - Verified full Section 八 browser demo (applicant + staff console): `ZL-1730` vs `ZL-2846` `LEASE_NO_MISMATCH` while preserving other fields, single-file replacement, browser confirmation -> Receipt #1 -> reviewer correction (`NEEDS_INFO`) -> resume same `caseId` -> replace only `signedProof` -> Receipt #2 -> `ACCEPTED` (1 `caseId`, 2 distinct `receiptId`s).
  - Verified full **MCP Streamable HTTP** flow (`initialize`, `tools/list` 8 tools without submit/approve, `create_case`, `patch_case`, `upload_attachment`, `precheck_case`, `request_confirmation`, browser-only confirmation, plus MCP correction resume on the same `caseId` -> 2 distinct receipts -> `ACCEPTED`).
  - Verified independent **A2A v1.0.1** client (`profile: "a2a-form/0.1"`): Agent Card v1.0.1 -> `TASK_STATE_INPUT_REQUIRED` -> `TASK_STATE_AUTH_REQUIRED` + `confirmationUrl` persisted in D1 `a2a_tasks` -> `tasks/get` -> browser-only confirmation.
  - Verified web-only disabled-channels mode (`ENABLE_MCP=false`, `ENABLE_A2A=false`): `/mcp` & `/a2a` return `403` while `web-only-flow.spec.ts` reaches `ACCEPTED`.
  - Restored `data-receipt-id` on `ReceiptCard.tsx` `<article>` (confirmed earlier 2-element match was duplicate `<li>` + nested `<article>` attribute, not a duplicate receipt) and disambiguated `correction-flow.spec.ts` to `li[data-receipt-id=...]`.
  - Ran G08 Playwright E2E against live local Worker: **32/32 PASS** on `chromium` + `mobile-chromium`; updated `qa/results/acceptance-results.csv` honestly to **13 PASS (`local-worker`), 43 NOT_RUN**.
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
