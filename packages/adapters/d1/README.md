# `@a2aform/adapter-d1` — Cloudflare D1 Persistence & Global Form Registry Platform (G03)

Zero-dependency, pure Web/Cloudflare Workers-compatible D1 persistence layer for A2A Form. Covers both the original AF formal case-handling workflow (`D1CaseRepository`, `D1IdentityStore`, `D1StaffStore`, `D1A2ATaskStore`, `D1DeliveryJournal`) and the G03 Global Form Registry, Idempotent JSONL Quarantine Importer, Template Forking, Community Contributions, Independent Moderation, and Simulation Isolation platform.

## Module Map

| File | Responsibility | Worker Runtime Safe |
|---|---|---|
| `src/d1-client.ts` | Minimal structural `D1Database` / `D1PreparedStatement` interfaces | Yes |
| `src/case-repository.ts` | Original AF formal case lifecycle, confirmation atomicity, corrections, outbox | Yes |
| `src/catalog-normalization.ts` | NFKC / full-width / form-code (`DS-160`/`DS160`, `W-4`/`W4`) normalization, CJK bigram + synonym query planner, opaque keyset cursor codec, RFC 9110 ETag/304 matcher, safe public URL validator | Yes |
| `src/catalog-importer.ts` | `D1CatalogImporter`: 18-field JSONL quarantine importer (`catalog_candidates`), per-line error isolation (`catalog_import_errors`), checkpoint resume, idempotency, incremental update, rollback, audited candidate projection (`promoteCandidateToCatalog` / `promoteBatchToCatalog`) | Yes |
| `src/catalog-repository.ts` | `D1CatalogRepository`: global catalog search (`v_public_catalog_resources`), detail, manifest & delta cursor, licensed blank download, templates/versions/local forks/version diff/pinned `form_instances`, revocations, contributions, revisions, independent moderation (`DB.batch` atomic race guards), deduplicated `contribution_events` outbox, and isolated `simulation_sessions` | Yes |
| `src/synthetic-catalog-generator.ts` | Deterministic synthetic JSONL dataset generator (golden records + 20,000/50,000+ records on demand, zero bulk files committed to git) | Yes |
| `src/sqlite-d1.ts` | Local Node 24 `node:sqlite` D1 adapter (`PRAGMA foreign_keys = ON`, atomic `BEGIN IMMEDIATE` batching, fault injection hook). **Test/local tooling only; not exported from `src/index.ts`.** | Local Node only |

## Entity Relationship Overview (`0007_catalog_templates_contributions.sql`)

```text
[Raw JSONL Input]
   │  (untrusted actions/review_status ignored)
   ▼
catalog_import_batches ──< catalog_candidates (QUARANTINED)
                       ──< catalog_import_errors (bad lines)
                                  │
                     (explicit audited review + verified license)
                                  ▼
catalog_sources ──< catalog_resources ──1:1── catalog_rights (official_intake_authorized = 0)
                        ├──< catalog_resource_versions (immutable snapshots)
                        ├──< catalog_aliases / catalog_translations
                        ├──< catalog_search_terms (PK: term_norm, resource_id, term_kind)
                        └──< catalog_revocations ──> catalog_releases (ETag & delta cursors)
                                  │
                        v_public_catalog_resources (read-only zero-leak projection)

form_templates ──< form_template_versions ──< form_template_translations
      │                     │
      │                     └──< form_instances (tenant-pinned version; FK to tenants & forms)
      └──1:1── form_template_forks (protects local edits; upstream_revoked notice on delist)

template_contributions ──< contribution_revisions ──< contribution_reviews (CHECK reviewer_id <> contributor_id)
                       └──< contribution_events (UNIQUE dedupe_key, lease-fenced outbox)
catalog_idempotency (24h scoped replay/conflict ledger for non-case writes)

simulation_scenarios ──< simulation_sessions (CHECK formal_side_effects_count = 0; zero FK to cases/submissions)
```

## Concurrency & Atomicity Model (Cloudflare D1 `DB.batch`)

Cloudflare D1 executes `DB.batch([...])` inside a single atomic SQLite transaction without long-lived interactive transactions. Every state-mutating write in `D1CatalogRepository` adheres to conditional-update + null-guard atomicity:

1. **Idempotent Contribution Create / Revise / Withdraw**: Writes entity state, revision snapshot, outbox event, and `catalog_idempotency` in one `DB.batch`. Same `(scope, actor_id, idem_key)` + same payload SHA-256 returns the original receipt; differing payload returns `409 IDEMPOTENCY_CONFLICT`.
2. **Independent Moderation & Two-Reviewer Race Safety**: Conditional `UPDATE template_contributions ... WHERE contribution_id = ? AND revision = ? AND contributor_id <> ? AND status IN (...)` is paired with `INSERT INTO contribution_reviews (..., (SELECT contribution_id FROM template_contributions WHERE contribution_id = ? AND last_command_id = ?), ...)`. If a competing reviewer or revision won the race, the `UPDATE` affects 0 rows, the scalar subquery returns `NULL`, `NOT NULL` fails, and D1 rolls back the entire batch (including any catalog projection and outbox writes) cleanly -> `409 REVISION_CONFLICT`.
3. **Dual-Device Draft & Fork Locking**: `updateTemplateDraft`, `updateLocalFork`, and `upgradeFormInstance` enforce optimistic concurrency on `draft_version`, `local_revision`, and `instance_version` -> `409 VERSION_CONFLICT`.
4. **Revocation Without Data Loss**: `revokeCatalogResource` / `DELIST` records a `catalog_revocations` tombstone, hides the resource from `v_public_catalog_resources`, blocks new downloads/clones (`410 RESOURCE_REVOKED`), bumps `catalog_releases`, and flags `form_template_forks.upstream_revoked = 1` without deleting local forks or historical `cases`/`submissions`.

## Local Verification & Scale Benchmark Commands

```bash
# Run all G03 adapter + Worker router tests (includes 20,000-record scale verification)
node --test packages/adapters/d1/test/*.test.ts apps/worker/src/cases/*.test.ts apps/worker/src/catalog/*.test.ts

# Run reproducible 20,000 & 50,000 synthetic record BEFORE/AFTER index benchmark
node packages/adapters/d1/test/catalog-perf-runner.ts

# Typecheck adapter package standalone
pnpm exec tsc -p packages/adapters/d1/tsconfig.json --noEmit
```

See [G03-HANDOFF.md](G03-HANDOFF.md) for measured performance tables, AF/TH/EX coverage evidence, and the G00-B Worker integration guide.
