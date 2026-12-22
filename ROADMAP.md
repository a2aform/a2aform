# A2A Form MVP Roadmap

Reference plan: [docs/delivery/plan.md](docs/delivery/plan.md) and [plan/lanes.json](plan/lanes.json).

## Phase 0 — Engineering Baseline (In Progress)
- [x] Verify public repo baseline (`8174903`) and private SaaS repo baseline (`ce425ab`)
- [x] Create isolated git worktrees for lanes G00–G08
- [x] G00: Initialize pnpm workspace (Node 24, pnpm 10.33.0, Wrangler 4.176.0), `@a2aform/contracts`, Worker/Web entrypoints & routers, four-locale loader, fixture fake client, CI workflow
- [ ] Merge G00 PR to `main` and rebase/sync G01–G08

## Phase 1 — Minimal End-to-End Business Loop
- [ ] G01: Migrate reference flow rules, precheck, state machine, and receipt rules to `packages/domain/`
- [ ] G02: OIDC login, session + CSRF, OAuth + PKCE, multi-tenant isolation, RBAC, grant revocation
- [ ] G03: Formal D1 migrations (`migrations/d1/`), atomic case API, snapshots, receipts, corrections
- [ ] G04: Responsive applicant UI, design system components, attachment upload, precheck feedback, confirmation page, correction flow, four-locale switcher
- [ ] G07: Private R2 upload validation, extraction adapter, Queues + DLQ + Cron notifications

## Phase 2 — Enterprise Admin, Review & Multilingual Polish
- [ ] G05: Enterprise form builder, preview/publish/pause, QR/link sharing, reviewer inbox, assignment, correction requests, specialist escalation, acceptance

## Phase 3 — AI Protocol Integration (MCP & A2A)
- [ ] G06: Machine-readable manifest, 8 MCP tools (no agent final approval), A2A Agent Card & task lifecycle, WorkBuddy/ChatGPT client guides, real client verification

## Phase 4 — Cloudflare Deployment (Staging -> Production)
- [ ] S01 (private `a2aform/saas`): Provision/verify isolated staging D1, R2, Queues/DLQ, Cron, OIDC/email secrets, deploy verified core SHA, run `pnpm smoke` and full acceptance, promote identical artifact to production

## Phase 5 — Acceptance & Defect Closure
- [ ] G08: Implement `pnpm test:e2e`, `pnpm test:load`, `pnpm smoke`, execute all 56 cases in [qa/acceptance.csv](qa/acceptance.csv) (54 P0 must PASS before MVP sign-off)
