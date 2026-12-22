# A2A Form MVP Progress Log

Last updated: 2026-12-22 (UTC+8)

## Current Phase
**Phase 0 — Engineering Baseline** (G00 skeleton complete on `bot/g00`, ready for PR to `main`).

## Baselines Verified
- Public repo (`a2aform/a2aform`, baseline commit `8174903`): `python -B tools/verify.py` passed (4 dictionaries x 100 keys, internal links, 9 lanes / 56 acceptance cases, OpenAPI contract + 23-step replay, 18 reference flow tests, 12 D1 candidate schema tests).
- Private repo (`a2aform/saas`, baseline commit `ce425ab`): `node --test tests/*.test.mjs` passed 9/9. `render-config` is currently blocked because `coreSha` is empty until a verified public core commit is published.

## Completed in G00 (`bot/g00`)
- Initialized pnpm workspace (Node 24, `pnpm@10.33.0`, `wrangler@4.176.0`, TypeScript 5.9.3, React 19.3.1, Vite 8.4.5, Vitest 5.1.2, ESLint 10.17.0).
- Built `@a2aform/contracts` with OpenAPI v0.1 types, structured error envelope, BCP 47 four-locale i18n loader (`zh-CN`, `en`, `ja`, `es`), DI ports, and fixture-based fake `ApiClient`.
- Built `apps/worker` (`fetch`, `queue`, `scheduled`) with pluggable sub-routers for G02/G03/G05/G06/G07, `/healthz`, `/readyz`, strict `/api/*` 404 handling, and `Link rel="alternate"` on `/f/:slug`.
- Built `apps/web` entry, accessible shell, four-locale switcher, real HTTP `ApiClient`, and route mount points for G02/G04/G05.
- Added GitHub Actions CI (`.github/workflows/ci.yml`) with read-only permissions and zero deploy secrets.
- Verified `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test` (7/7), `pnpm build` (`dist/public/index.html` + `dist/worker/index.js`), and `pnpm verify`.
- Confirmed `pnpm test:e2e`, `pnpm test:load`, and `pnpm smoke` fail loudly (`NOT_IMPLEMENTED`, exit code 1) until G08 delivers real suites.

## Blockers / Open Risks
- Product implementation for G01–G08 is in progress in parallel worktrees; all 56 product acceptance cases remain `NOT_RUN`.
- Private `a2aform/saas` `render-config` awaits a verified `main` core commit SHA.
