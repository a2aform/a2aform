# D1 Migrations

Formal Cloudflare D1 (SQLite) migrations owned exclusively by lane **G03**.

## Migration Inventory

- `0001_initial_schema.sql`: Core 21 tables and `reviewer_submissions` staff view, formalized from `design/d1/001-proposed.sql` with operational indexes and `SPECIALIST` role support in `form_roles`.
- `0002_operational_and_audit.sql`: Operational tables (`tenant_roles`, `form_drafts`, `form_routing_policies`, `sessions`, `config_audit_events`, `retention_policies`, `cleanup_runs`) and additive metadata columns on `cases`, `uploads`, `corrections`, `audit_events`, and `outbox`.
- `0003_runtime_persistence.sql`: Runtime persistence for G02 OIDC/OAuth/custom domains, G05 `staff_idempotency`, G06 `a2a_tasks`, and G07 `outbox_delivery_journal`.
- `0004_oauth_clients.sql`: Dynamically registered public OAuth clients (RFC 7591) for generic MCP assistants.
- `0005_oauth_client_limits.sql`: Fixed-window registration counters (`oauth_registration_limits`) and expiry metadata for dynamic OAuth clients.
- `0006_local_accounts.sql`: Local username/password accounts (`local_accounts`, `local_login_throttle`) for offline/self-hosted intranet deployments (AF-032).
- `0007_catalog_templates_contributions.sql`: Forward-compatible additive migration for the Global Form Registry & Data Platform (G03):
  - **Public Resource Quarantine & Projection Layer**: `catalog_sources`, `catalog_import_batches`, `catalog_candidates` (unreviewed import quarantine), `catalog_import_errors`, `catalog_resources`, `catalog_resource_versions`, `catalog_aliases`, `catalog_translations`, `catalog_rights`, `catalog_search_terms` (pure B-tree normalized inverted term index), `catalog_releases`, `catalog_revocations`, and the public read-only view `v_public_catalog_resources`.
  - **Templates, Local Forks & Pinned Institutional Instances**: `form_templates`, `form_template_versions`, `form_template_translations`, `form_template_forks`, `form_instances`.
  - **Community Contributions, Independent Moderation & Outbox**: `template_contributions`, `contribution_revisions`, `contribution_reviews` (DB-level `CHECK (reviewer_id <> contributor_id)` + composite FK to `contribution_revisions`), `contribution_events` (deduplicated outbox with lease fencing), and `catalog_idempotency`.
  - **Simulation Isolation Layer**: `simulation_scenarios` and `simulation_sessions` (`CHECK (formal_side_effects_count = 0)`), physically separate from `cases`/`submissions`/`uploads`/`outbox`.

## Hard Database Invariants (0007)

1. **Zero Public Leak**: `catalog_resources` enforces `CHECK (is_public_published = 0 OR (visibility = 'public' AND review_status IN ('verified','historical') AND revoked_at IS NULL AND published_at IS NOT NULL))` and `CHECK (official_affiliation = 0)`. Public queries read exclusively from `v_public_catalog_resources`, which joins `catalog_rights` (`index_allowed = 1`, `official_intake_authorized = 0`) and excludes active `catalog_revocations` tombstones.
2. **No Automatic Official Intake**: `catalog_rights` enforces `CHECK (official_intake_authorized = 0)`.
3. **Independent Moderation**: `contribution_reviews` enforces `CHECK (reviewer_id <> contributor_id)` and composite foreign keys to both `template_contributions(contribution_id, contributor_id)` and `contribution_revisions(contribution_id, revision)`.
4. **D1 Compatibility**: Pure standard SQLite DDL without transaction control statements (`BEGIN`/`COMMIT`), custom extensions, or non-standard virtual tables.

## Verification

```bash
# Baseline 0001 proposal invariants
.venv/bin/python -B tools/check-d1.py

# Fresh install, 0001..0006 -> 0007 upgrade compatibility, AF + TH + EX persistence & 20,000-record scale tests
node --test packages/adapters/d1/test/*.test.ts apps/worker/src/cases/*.test.ts apps/worker/src/catalog/*.test.ts
```
