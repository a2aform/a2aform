# Changelog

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
