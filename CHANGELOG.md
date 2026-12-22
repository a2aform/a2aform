# Changelog

All notable changes to A2A Form are documented in this file.

## [Unreleased]

### Added (G00 — Engineering Baseline)
- Initialized pnpm workspace (`pnpm@10.33.0`, Node 24, `wrangler@4.176.0`, TypeScript, React, Vite, Vitest, ESLint).
- Created `@a2aform/contracts` with OpenAPI 3.1 types, error envelope utilities, four-locale i18n loader (`zh-CN`, `en`, `ja`, `es`), dependency-injection ports, and fixture-based fake client.
- Created `apps/worker` entrypoint (`fetch`, `queue`, `scheduled`) and pluggable router with `/healthz`, `/readyz`, strict `/api/*` 404s, and lane mount points for G02, G03, G05, G06, G07.
- Created `apps/web` entrypoint, four-locale provider, HTTP API client, accessible base styles, and route mount points for G02, G04, G05.
- Added GitHub Actions CI workflow (`.github/workflows/ci.yml`) without deployment credentials.
- Added lane integration documentation ([docs/engineering/lane-integration-contracts.md](docs/engineering/lane-integration-contracts.md)) and root project tracking files (`ROADMAP.md`, `TASKS.md`, `PROGRESS.md`, `CHANGELOG.md`, `TEST-REPORT.md`).
