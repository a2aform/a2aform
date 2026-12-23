# D1 Migrations

Formal Cloudflare D1 (SQLite) migrations owned by lane G03.

## Files

- `0001_initial_schema.sql`: Core 21 tables and `reviewer_submissions` staff view, formalized from `design/d1/001-proposed.sql` with additional operational indexes and `SPECIALIST` role support in `form_roles`.
- `0002_operational_and_audit.sql`: Fills schema review gaps identified in `docs/engineering/data-model.md` and `docs/engineering/integration.md`:
  - `tenant_roles` (org admin RBAC)
  - `form_drafts` (mutable editor drafts before append-only `form_versions` publish)
  - `form_routing_policies` (default reviewer & specialist required for atomic first-submit assignment and escalation takeover)
  - `sessions` (server-side browser session & revocation store)
  - `config_audit_events` (non-case-scoped configuration & role audit log)
  - `retention_policies` and `cleanup_runs` (per-tenant retention windows and Cron cleanup tracking)
  - Additive metadata columns on `cases`, `uploads`, `corrections`, `audit_events`, and `outbox`.

- `0003_runtime_persistence.sql`: D1-backed runtime persistence added in round 2: outbox delivery journal/state columns, OIDC/OAuth/domain-verification tables and `a2a_tasks` persistence.
- `0004_oauth_clients.sql`: Adds `oauth_clients` for dynamically registered public OAuth clients (RFC 7591) used by generic MCP assistants. Stores no secrets.
- `0005_oauth_client_limits.sql`: Adds `oauth_registration_limits` (fixed-window counters for dynamic client registration) and `oauth_clients.last_used_at` / `registered_ip_hash` so unused registrations can expire.

## Verification

- All 12 baseline invariant tests in `tools/check-d1.py` pass against `0001_initial_schema.sql` and against `0001 + 0002`.
- Local Node 24 `node:sqlite` integration tests in `packages/adapters/d1/` apply these migrations in order with `PRAGMA foreign_keys = ON`.
- `0006_local_accounts.sql`: Local username/password accounts for offline and self-hosted intranet deployments (AF-032), mapped to existing `principals`, with per-account lockout counters and a per-client sign-in throttle. Used only when `APP_ENV=selfhosted` and `LOCAL_ACCOUNTS=true`; see `docs/delivery/offline-intranet-install.md`.
