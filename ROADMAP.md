# A2A Form MVP Roadmap

## Phase 0 — Engineering Skeleton & Contracts (Complete)
- Monorepo workspace (`pnpm`, TypeScript 5.9, ESLint 10, Vitest 5, Vite 8, esbuild, Wrangler 4)
- Shared `@a2aform/contracts` types, error envelopes, 4-locale dictionary loader, DI ports, fixture fake client
- GitHub Actions CI (`.github/workflows/ci.yml`) & `pnpm verify` gate

## Phase 1 — Parallel Lane Implementation & Round 1 Integration (Complete on `integration/round1`)
- **G01** (`bot/g01` `77c8930`): Pure TypeScript domain engine, state machine, rule evaluator, 18 reference tests + 23-step trace replay
- **G02** (`bot/g02` `2257c7d`): Verified host-to-tenant mapping, OIDC + PKCE, isolated sessions + CSRF, OAuth grants & revocation, RBAC, web-only field filter, audit sanitization
- **G03** (`bot/g03` `ae321fd`): Formal D1 migrations (`0001`, `0002`), `D1CaseRepository`, `SqliteD1Database` harness, applicant & reviewer REST router
- **G04** (`bot/g04` `9e23975`): 4-locale UI dictionaries (191 keys each), shared UI design system, Applicant SPA (`ApplicantApp`)
- **G05** (`bot/g05` `b6c5a10`): Form templates, publish self-checks, preview, QR SVG, staff review inbox/snapshots/corrections/specialist takeover
- **G06** (`bot/g06` `a7b2f87`): MCP Streamable HTTP server (8 delegated tools, no approve shortcut), A2A v1.0.1 server & Agent Card, client integration guides
- **G07** (`bot/g07` `a92ed68`): Private R2/object store, magic-byte & size validation, deterministic PDF text extraction, 4-locale email templates, outbox consumer/DLQ/reconciliation/Cron
- **G08** (`bot/g08` `4cd01e6`): 56-case acceptance ledger, contract tests, Playwright E2E suite, smoke & AF-056 load harnesses
- **G00 Round 1 Integration**: All 8 lanes merged cleanly onto `integration/round1`; Worker entry wires G01+G02+G03+G05+G06+G07; Web SPA mounts `ApplicantApp` with real HTTP `ApplicantClient`; G05 routes added to `contracts/openapi.yaml` (25 paths, 29 operations); verified locally via `wrangler dev --local`

## Phase 2 — Persistence Completion & Live Local E2E (Complete on `integration/round1`)
- D1 migration `0003` for remaining schema gaps (G07 outbox delivery journal/state columns, G02 OIDC/OAuth/domain-verification tables, G06 `a2a_tasks` persistence)
- Replace in-memory stores in Worker wiring (G02 `InMemoryIdentityStore`, G05 `MemoryStaffStore`, G07 `MemoryOutboxStore`/`MemoryUploadMetadata`) with D1-backed implementations
- Wire G02 local test auth hook (`E2E_AUTH_DIR`) and run full Playwright E2E suite against local `wrangler dev` with seeded D1

## Round 4 — Remaining Local Acceptance (`integration/round4`)
- Extraction correction, custom domain binding routes, anonymous session scope, redacted request logs, HTTPS redirect
- AF-011 intermittent 403 traced to parallel AF-041 channel toggle; AF-041 isolated on its own form
- Full Playwright 4 projects: 204 passed, 0 real failures; AF-056 20 x 900 s PASS
- Acceptance 48 PASS / 8 NOT_RUN; staging deployment not started

## Round 5 — Client discovery, release guards and delivery docs (`integration/round5`)
- AF-003 reference assistant discovery client and cross-origin acceptance run: PASS
- AF-048 environment config rendering, separation review and release guard: PASS (templates, fictional resources)
- AF-034 local same-core comparison and AF-050 local rollback rehearsal prepared; both remain NOT_RUN pending staging
- Delivery docs added; acceptance 50 PASS / 6 NOT_RUN

## Round 6 — AF-003 review, homepage fix, README (`integration/round6`)
- AF-003 returned to NOT_RUN: round 5 evidence came from the repository reference client; a real assistant client run is still needed
- Homepage duplicate navigation removed and homepage styled with the shared application styles (zh-CN, en, ja, es), with regression tests
- README updated for the working web app and Worker
- Full Playwright 4 projects: 244 passed, 0 real failures; acceptance 49 PASS / 7 NOT_RUN

## Phase 3 — Cloudflare Staging & Production Rollout
- Provision isolated staging D1, R2, Queues + DLQ, Cron, OIDC, and Mail secrets via private `a2aform/saas`
- Execute live `pnpm smoke`, full 56-case acceptance run (54 P0 + 2 P1), and AF-056 20-VU 15-minute load test
- Promote verified artifact SHA to production

## Round 13 — Cost estimate amounts and acceptance gap recheck (`docs/cost-acceptance-r13`)
- Cost estimate now includes unit prices with sources (checked 2026-12-23) and monthly amounts for a small pilot and the 20-concurrent-user load target
- AF-032 and AF-053 local drills rerun; both remain NOT_RUN (no local accounts or offline package; no real DNS/certificate verification or customer-domain login)
- LLM-driven MCP client run recorded for AF-051 and AF-003 as client evidence; both remain NOT_RUN pending an approved assistant
- Acceptance 49 PASS / 7 NOT_RUN

## Rounds 20–23 — Repeated groups and staging deployments (2026-12-25, `integration/round23` `d0d4423`)
- Repeated groups, all five slices completed and deployed to staging with their rounds:
  - Slice 1 (round 20, PR #46): group field model, validation, storage, applicant add/remove, per-item precheck, confirmation and status views. Complete.
  - Slice 2 (round 21, PR #48): admin form editor support and reviewer case view. Complete.
  - Slice 3 (round 22, PR #51): MCP and A2A contracts, `webOnly` child filtering. Complete. Copy-to-AI paste for groups is still not enabled.
  - Slice 4 (round 23, PR #54): corrections scoped to a group, one item or one child; leftovers fixed (server-rendered staff pages, admin preview samples, legacy locales-map child labels). Complete.
  - Slice 5 (round 23, PR #55): attachments inside repeated groups. Complete.
- Other round 20–22 changes: inbox applicant name (#43), relocation wording by slug (#44), initial `<html lang>` (#45), admin create/list stability (#49), lost-fill WebKit e2e fix (#52).
- Staging https://a2aform.com runs round 23 `d0d4423` (Worker `02c314f8`), rollback `66084285` (round 22).
- Still open: R2 file storage is not available on staging (`/readyz` 503, uploads 503); PostgreSQL and RustFS/S3 backends are not implemented; acceptance remains 49 PASS / 7 NOT_RUN (AF-003, AF-032, AF-034, AF-043, AF-050, AF-051, AF-053).
