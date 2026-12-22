# A2A Form MVP Task Board

| Lane | Branch | Responsibility | Status | Key Deliverables |
| --- | --- | --- | --- | --- |
| G00 | `bot/g00` | Chief Architect & Integration Baseline | READY_FOR_PR | pnpm workspace, `@a2aform/contracts`, Worker/Web routers, 4-locale loader, fixture fake client, CI, tracking docs |
| G01 | `bot/g01` | Domain & Rule Engine | IN_PROGRESS | `packages/domain/` rules, precheck, state machine, receipts |
| G02 | `bot/g02` | Identity, AuthZ & Multi-Tenancy | IN_PROGRESS | OIDC, OAuth+PKCE, sessions, CSRF, RBAC, tenant isolation, revocation |
| G03 | `bot/g03` | D1 Database & Case API | IN_PROGRESS | `migrations/d1/`, atomic D1 repositories, OpenAPI case endpoints |
| G04 | `bot/g04` | Applicant Web UI & Design System | IN_PROGRESS | Applicant form, attachments, precheck, confirmation, corrections, i18n |
| G05 | `bot/g05` | Enterprise Admin & Staff Review | IN_PROGRESS | Form builder/publisher, reviewer inbox, assignment, corrections, acceptance |
| G06 | `bot/g06` | AI, MCP & A2A Protocol | IN_PROGRESS | 8 MCP tools, A2A Agent Card & tasks, client guides & verification |
| G07 | `bot/g07` | Files, Extraction & Notifications | IN_PROGRESS | R2 storage, file checks, OCR/model adapter, Queues/DLQ/Cron, email |
| G08 | `bot/g08` | QA & Automated Acceptance | IN_PROGRESS | Playwright E2E, load test, smoke test, 56-case acceptance matrix |
| S01 | private `a2aform/saas` | Cloudflare & SaaS Ops | WAITING_CORE_SHA | Staging/production config rendering, D1/R2/Queues/Cron deployment |
