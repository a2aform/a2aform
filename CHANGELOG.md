# Changelog

## [Unreleased] — `docs/delivery-refresh-r23` Round 23 delivery refresh (2026-12-25)
### Changed
- Delivery and tracking docs (`docs/delivery/delivery-checklist.md`, `release-record.md`, `demo-evidence.md`, `known-issues.md`, TEST-REPORT.md, PROGRESS.md, ROADMAP.md, TASKS.md) refreshed from round 19 through round 23: round 20 (`2524588`, PR #47) deployed 2026-12-24 22:45 CST, Worker `b19380d4`; round 21 (`485b681`, PR #50) deployed 23:54 CST, Worker `3a546ae0`; round 22 (`7927560`, PR #53) deployed 2026-12-25 04:38 CST, Worker `66084285`; round 23 (`d0d4423`, PR #56 integrating #54 slice 4 and #55 slice 5) deployed 05:42 CST, Worker `02c314f8`, rollback `66084285`. Repeated groups slices 1 to 5 complete; lost-fill WebKit e2e fix (#52) recorded; leftovers fixed in #54 removed from the open lists. Corrected statements that rounds 20 to 22 were not deployed. R2 still unavailable on staging; PostgreSQL and RustFS/S3 backends still not implemented. Acceptance statuses unchanged: 49 PASS, 7 NOT_RUN.

## [Unreleased] — `integration/round23` (2026-12-25)
### Changed
- Integrated repeated groups slice 4 (#54) and slice 5 (#55); item-scoped corrections can target an attachment child of a group item. No D1 migration.

## [Unreleased] — `feature/repeated-groups-slice4-r23` Repeated groups slice 4
### Added
- Corrections scoped to a repeated group: reviewers can request a correction on a whole group (`groupKey`), one item (`groupKey[index]`) or one child of one item (`groupKey[index].childKey`). The staff console offers these targets with localized labels. `originals_json` stores the targeted item or child at submission time. `patchCase` (web and MCP/A2A) rejects changes outside the targeted item or child, and precheck blocks resubmission until the target changed and checks that nothing else changed (`REPLACEMENT_REQUIRED`, `CORRECTION_SCOPE_VIOLATION`, four languages). The applicant correction view shows only the targeted item or child as editable. No D1 migration.
### Fixed
- Older server-rendered staff pages (local demo server) show repeated group answers item by item instead of `[object Object]`.
- Admin editor preview shows sample items for repeated groups instead of the placeholder "示例".
- Legacy drafts stored in the locales-map format keep non-default-language child labels, help and option labels of repeated groups when loaded in the admin editor.

## [Unreleased] — `feature/repeated-groups-slice5-r23` Repeated groups Slice 5 (2026-12-25)
### Added
- Repeated groups Slice 5: `child.type === "attachment"` inside repeated groups across form definitions, validation, manifest, admin editor, precheck, D1 storage (`case_files.field_key` convention `<groupKey>[<index>].<childKey>`, no migration), `DELETE /api/v1/cases/:caseId/attachments/:key`, applicant web UI (upload, preview modal, remove file, safe item removal cleanup), confirmation/status snapshots, staff review display and file download, and MCP/A2A `upload_attachment` with `webOnly` isolation.

## [Unreleased] — `docs/delivery-refresh-r19` Round 19 delivery refresh (2026-12-23)
### Changed
- Delivery docs (`docs/delivery/delivery-checklist.md`, `release-record.md`, `demo-evidence.md`, `known-issues.md`) and TEST-REPORT.md refreshed: round 18 (`8888af4`, PR #40 integrating #36, #38 and #37, plus round ordering fix d77fe0a) deployed 18:39 CST, Worker `13532ec7`, rollback `ddf960cc`; cases 26 -> 27 (extra draft `c_6b0064e774dd4d08` from the upload check, kept). Round 19 (`cb5a095`, PR #41 integrating #39 textarea field, plus line-break and localized 409 follow-ups) deployed 19:03 CST, Worker `142790d7`, rollback `13532ec7`; localized 409 checks 12 passed, 0 failed; textarea not checkable on staging; cases stayed 27. Corrected statements that round 18 was not deployed. Noted that PostgreSQL and RustFS/S3 backends are not implemented (runtime is Cloudflare Workers with D1 and R2, including the offline bundle). Acceptance statuses unchanged: 49 PASS, 7 NOT_RUN.

## [Unreleased] — `integration/round19` (2026-12-23)
### Added
- `textarea` multi-line text field type: definitions, OpenAPI, validation, multi-line input in the applicant editor and correction view, line breaks kept in read-only views (#39).
### Fixed
- Demo staff review page keeps line breaks of multi-line values.
- The 409 error for confirming an already-used or invalidated confirmation link is localized in zh-CN, en, ja and es.

## [Unreleased] — `integration/round18` (2026-12-23)
### Fixed
- Confirmation page keeps the case's own form when the default-form load finishes first; non-relocation forms use generic accepted wording on a reopened confirmation (#36).
- Reopened confirmation links show the round of their own submission; used, invalidated and expired links show a localized notice instead of the deadline and enabled buttons (#38).
- Confirmation round no longer depends on `created_at` and the random confirmation id, so a correction confirmation created in the same second as the first one keeps round 2 (integration fix).
- Staff console header buttons wrap so Spanish pages fit a 390 px screen; admin editor shows localized built-in rule names and rule codes; MCP and A2A channel-disabled messages are localized in zh-CN, en, ja and es (#38).
### Changed
- Staff and admin pages use the workspace width; inbox headers stay on one line (#36).
- Round 17 delivery docs refresh (#37).

## [Unreleased] — `docs/delivery-refresh-r17` Round 17 (2026-12-23)
### Changed
- Delivery docs (`docs/delivery/delivery-checklist.md`, `release-record.md`, `demo-evidence.md`, `known-issues.md`, `cloudflare.md`) refreshed: round 17 (`61008da`, PR #35 integrating #31 to #34) deployed 15:41 CST with no migrations; staff console localized in four languages; inbox applicant column shows the applicant ID; round 18 gaps audit PR #36 recorded as an open follow-up; R2 still unavailable. Corrected the migration range in `cloudflare.md` to `0001`–`0006` and stale gap text in checklist items 13 and 14. Removed the duplicate old H1 in `TEST-REPORT.md`; recorded the later A2A client retests in `integrations/README.md`. Acceptance statuses unchanged: 49 PASS, 7 NOT_RUN.

## [Unreleased] — `integration/round17` (2026-12-23)
### Fixed
- Generic forms: reloading `/confirm/:id` or navigating after submit keeps the case's own form; built-in precheck issues and the editor's REQUIRED_WHEN code are localized; non-relocation correction and accepted wording; correction view uses select, checkbox and number inputs; confirmation and status views show option labels and yes/no; MCP `get_form` and the admin form list return localized titles (#32).
- Staff console: the inbox status column was blank and the case detail did not show the correction request (#33).
- Default correction reason is shown in the viewer's language; seeded `/f/relocation-webonly` applicant page, manifest and MCP `get_form` follow the requested language; the staff inbox Applicant column shows the applicant ID (#34).
### Added
- Staff/reviewer console in zh-CN, en, ja and es, with localized field, attachment and option labels; localized admin list title for the seeded `relocation-webonly` (#33).
### Changed
- Round 16 delivery docs refresh (#31).

## [Unreleased] — `docs/delivery-refresh-r16` Round 16 (2026-12-23)
### Changed
- Delivery docs (`docs/delivery/delivery-checklist.md`, `release-record.md`, `demo-evidence.md`, `known-issues.md`, `self-host-operations.md`) refreshed: round 16 (`1f29aae`, PR #30 integrating #27, #28 and #29) deployed 13:57 CST with migration `0006_local_accounts.sql`; local account login not enabled on staging; `/admin/domains` for admins; stale client-guide gap text in checklist item 8 corrected; R2 still unavailable. Acceptance statuses unchanged: 49 PASS, 7 NOT_RUN.

## [Unreleased] — `integration/round16` (2026-12-23)
### Added
- Customer domains: real DNS-over-HTTPS TXT verification and HTTPS certificate readiness check outside local mode, optional Cloudflare for SaaS custom hostnames, OIDC login on verified active customer domains, and the `/admin/domains` admin page in four languages (#28).
- Offline self-hosted deployments: local username/password accounts, explicit offline intranet HTTP mode, offline release bundle with install/start/stop scripts and account admin CLI, and installation guide `docs/delivery/offline-intranet-install.md` (#29). Migration `0006_local_accounts.sql`.
### Fixed
- `/auth/session` returns `authenticated:false` on unverified, unbound or unknown hosts instead of the principal and CSRF token (#28).
### Changed
- Round 15 delivery docs refresh (#27).

## [Unreleased] — `docs/delivery-refresh-r15` Round 15 (2026-12-23)
### Changed
- Delivery docs (`docs/delivery/delivery-checklist.md`, `release-record.md`, `demo-evidence.md`, `known-issues.md`) refreshed: round 14 (`016ffb5`, PR #23 and PR #24) deployed 12:24 CST; round 15 (`e989ce4`, PR #25 server HTML language and PR #26 sign-in language) deployed 13:02 CST with a localized demo sign-in page; R2 still unavailable. Acceptance statuses unchanged: 49 PASS, 7 NOT_RUN.

## [Unreleased] — `integration/round9` rounds 14–15 (2026-12-23)
### Fixed
- `<html lang>` follows `?lang=` on every SPA page after load; `?lang=` also applies to the home, staff and admin pages (#24).
- The HTML served by the Worker for SPA pages carries `<html lang>` from a supported `?lang=` (#25).
### Added
- `/auth/login` forwards the active UI language to the identity provider as `ui_locales` (#26).

## [Unreleased] — `docs/delivery-refresh-r13` Round 13 (2026-12-23)
### Changed
- Delivery docs (`docs/delivery/delivery-checklist.md`, `release-record.md`, `demo-evidence.md`, `known-issues.md`) refreshed: admin form editor UI (PR #19) deployed in staging round 12; editor layout PR #20, cost amounts PR #21 and applicant not-found fix PR #22 merged and deployed in staging round 13 (`31974ed`); the missing-form endless-loading issue is fixed; R2 still unavailable.
- Known issues and the evidence index record the round 13 AF-034 recheck. Acceptance statuses unchanged: 49 PASS, 7 NOT_RUN.

## [Unreleased] — `docs/cost-acceptance-r13` Round 13 (2026-12-23)
### Changed
- Cost estimate: `docs/delivery/cost-estimate.md` now lists Cloudflare unit prices checked on 2026-12-23 with source URLs, and monthly amounts with the arithmetic for a small pilot and for the 20-concurrent-user load target. Assumptions (CPU time per request, D1 rows per request, log size) are labelled; email and customer-hostname prices were not checked.
- Known issues and the delivery checklist record the round 13 recheck of AF-032, AF-053, AF-003 and AF-051. Acceptance statuses unchanged: 49 PASS, 7 NOT_RUN.

## [Unreleased] — `integration/round9` (2026-12-23)
### Added
- Standard MCP authorization for generic clients: RFC 8414 authorization server metadata, RFC 9728 path-specific protected resource metadata, RFC 7591 dynamic client registration with rate limits and validation, browser `GET /oauth/authorize` with organization login and a four-language applicant consent page, and form-encoded token requests (#13). Migrations `0004` and `0005`.
- Ordinary form link MCP discovery: an MCP request posted to `/f/{slug}` is handled by the `/mcp` handler; form pages and manifests advertise the same-origin MCP and A2A card addresses (#15).
- Generic multi-form support: definition-driven rules and fictional sample forms (#7).
- Real OIDC ID token verification with discovery and JWKS (round 7).
- Delivery docs: delivery checklist review, public release record, demo and evidence index (`docs/delivery/delivery-checklist.md`, `release-record.md`, `demo-evidence.md`).

### Fixed
- Hosted MCP/A2A tenant resolution from the verified host table; hosted deployments ignore a client-supplied `x-a2aform-origin` header (`cc36933`).
- `/me/cases` blank page for signed-in users with agent grants; grant cards show permissions according to scopes (`733ba64`).
- __Host- OIDC state cookie served with `Path=/` so browsers keep it (`bd9002c`).
- MCP and A2A case calls enforce the grant's form binding (#13).
- Uploads on hosted deployments without durable file storage fail with 503 `FILE_STORAGE_UNAVAILABLE` instead of appearing to succeed (#16).
- Reviewer correction checkboxes list the field and attachment keys of the case's own submitted snapshot instead of the fixed relocation keys; form preview uses `{field}-sample.pdf` for attachment samples other than `signedProof` and `leasePages`.

### Changed
- Round 10 acceptance evidence recorded for AF-050, AF-034, AF-003 and AF-051; statuses unchanged (#14).

### Tests
- Local seed file is written to a temp file and renamed into place, and `p1-domain-host.test.ts` no longer regenerates the shared seed, fixing an intermittent CI foreign-key failure (#17).

## [Unreleased] — `integration/round6` Round 6 (2026-12-23)
### Fixed
- Homepage: the navigation appeared twice (top bar plus the same four targets as buttons in the body), and the page used browser-default styling because the shell used class names (`shell`, `topbar`, `nav`, `main`, `card`, `btn-row`) that no stylesheet defines. The shell now uses the shared `a2a-*` styles used by the form pages, adds a skip link, and the homepage body keeps a single primary action. Regression tests: `tests/e2e/specs/homepage.spec.ts` (zh-CN, en, ja, es; fails before the fix).

### Changed
- AF-003 set back to NOT_RUN. The round 5 PASS used the repository reference client `integrations/discovery/assistant-client.ts`, which is reference evidence; the planned evidence is a real assistant client plus the other-origin request log. The round 5 run stays recorded as reference evidence. A real assistant client run is still needed.
- README describes the working web app and Worker and adds local run commands.


## [Unreleased] — `integration/round5` Round 5 (2026-12-23)
### Added
- Reference assistant discovery client (`integrations/discovery/assistant-client.ts`) implementing the documented same-origin manifest discovery rules, with AF-003 acceptance run (`scripts/acceptance/af003-cross-origin-discovery.mjs`) and Playwright spec `cross-origin-discovery.spec.ts`.
- Release tooling: `scripts/release/render-config.mjs` renders staging/production configs from `deploy/wrangler.example.jsonc`; `scripts/release/check-release.mjs` refuses unpinned SHA, version mismatch, environment mismatch, production workers.dev and template placeholders (AF-048). `scripts/acceptance/af048-environment-separation.mjs` runs the configuration review.
- `scripts/acceptance/af034-same-core-two-deployments.mjs` and `shared-p0-scenarios.mjs`: same build on self-hosted and SaaS-style local configs, shared P0 scenarios compared.
- `scripts/acceptance/af050-rollback-drill-local.mjs`: local rollback drill rehearsal with restore point, upgrade, worker rollback and isolated restore.
- Docs: `docs/delivery/api.md`, `mcp-a2a.md`, `self-host-operations.md`, `saas-operations.md`, `environment-separation.md`, `rollback-drill.md`, `cost-estimate.md`, `known-issues.md`, `integrations/discovery/README.md`.


## [Unreleased] — `integration/round4` Round 4 (2026-12-23)
### Added
- Extraction review and human correction of extracted values for applicants (before submission) and assigned reviewers, with extracted vs corrected values and correction history (AF-036).
- Admin custom-domain binding routes: request, verify via DNS TXT and certificate readiness, read; hostnames already bound to another organization are refused (AF-037).
- Local-only test controls for mail stub, clock offset, agent-auth configuration, simulated DNS and outbox/queue inspection (`APP_ENV=local`).
- Redacted application request log that records route templates only (AF-052); HTTP to HTTPS redirect for public hosts; missing home page translations.

### Changed
- Anonymous sessions are accepted only for forms that allow anonymous use and only for the form the session was issued for.
- Publish checks report `AGENT_AUTH_NOT_CONFIGURED` for MCP/A2A when agent authorization is not configured (AF-041).
- Contract check expects 38 OpenAPI operations (9 added in round 4).

### Fixed
- AF-041 E2E test no longer disables MCP on the shared `relocation` form, which intermittently made the parallel AF-011 delegated read fail with `403 CHANNEL_DISABLED`.

## [Unreleased] — `integration/round1` Round 3 (2026-12-23)
### Added
- Round 3 acceptance E2E specs for core API/rules, auth/tenant security, channels/paste/admin, resilience and agents, plus in-process acceptance tests in `apps/worker/src/local-worker-acceptance.test.ts`.
- Load harness accepts `LOAD_COOKIE_NAME` for local runs.

### Fixed
- Reviewer queue keeps every submitted case reachable (console follows `nextCursor`, newest first, only cases with submissions).
- Reviewer inbox batch-loads related rows instead of 4 queries per case.
- Outbox `next_attempt_at` stored as Unix seconds; notification recipients resolved from D1; local mail stub in `APP_ENV=local`; legacy outbox kinds mapped to templates.
- Scheduled orphan cleanup scans the `tenants/` prefix.
- Anonymous-mode notice rendered on the entry page; anonymous session also sets the local cookie over plain http.
- Precheck waits for in-flight uploads.
- Submission findings persistence, specialist resolution, private forms, agent form scope, staff file routing, per-form channel toggle.

## [Unreleased] — `integration/round1` Round 2 (2026-12-22)
### Added
- Added D1 migration `migrations/d1/0003_runtime_persistence.sql` and D1-backed stores (`D1IdentityStore`, `D1StaffStore`, `D1DeliveryJournal`, `D1UploadMetadataStore`, `D1A2ATaskStore`).
- Added real Staff/Admin console (`apps/web/src/staff/StaffConsoleApp.tsx`) mounted at `/staff`, `/staff/cases/:caseId`, `/admin/forms`, `/admin/forms/:slug`.
- Added local seed (`scripts/local/seed-local.mjs`), Playwright `E2E_AUTH_DIR` generator (`scripts/local/generate-e2e-auth.mjs`), and live demo/agent verification scripts (`scripts/local/run-demo-evidence.mjs`, `scripts/local/run-agent-and-webonly-checks.mjs`).
- Added local-only `POST /auth/local-login` strictly gated on `APP_ENV=local` and loopback host.

### Fixed
- Fixed recursive `loadTask`/`saveTask` stack overflow in `packages/adapters/a2a/src/server.ts`.
- Replaced `Buffer.from(..., "base64")` in MCP/A2A attachment upload handlers with Workers-native `atob`.
- Enabled `OAuthGrantService` in `apps/worker/src/wiring.ts` when MCP or A2A channels are enabled, and allowed local loopback HTTP origins only when `APP_ENV=local`.
- Restored `data-receipt-id` on `ReceiptCard` `<article>` and disambiguated `correction-flow.spec.ts` selector to `li[data-receipt-id=...]`.
- Scoped `data-testid="case-status"` to active case views (excluding `FormEntryView` list rows) and added horizontal scroll wrapper to `StaffConsoleApp` table for mobile viewports.
## [Unreleased] — `integration/round1` (2026-12-22)
### Added
- Integrated all 8 implementation lanes (G01–G08) into the `pnpm` monorepo workspace (14 workspace projects).
- Added `apps/worker/src/wiring.ts` and `apps/worker/src/wiring.test.ts` wiring G01, G02, G03, G05, G06, and G07 into the production Worker entry (`apps/worker/src/index.ts`).
- Added `apps/web/src/lib/http-applicant-client.ts` and mounted G04's `ApplicantApp` in `apps/web/src/router.tsx` for `/f/:slug`, `/confirm/:confirmationId`, and `/me/cases`.
- Added 15 G05 admin/staff operations to `contracts/openapi.yaml` (now 25 paths, 29 operations).
- Added `@playwright/test` and wired `pnpm test:e2e`, `pnpm smoke`, `pnpm test:load`, and `tools/run-lane-tests.mjs`.

### Changed
- Made G06 runtime handlers 100% Web-standard / Workers-compatible (removed `node:crypto` and separated `mock-service.ts` from `apps/worker/src/agents/handlers.ts`).
- Resolved strict `noUncheckedIndexedAccess` and ESLint issues across merged lanes without weakening strict mode or tests.
