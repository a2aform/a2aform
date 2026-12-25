import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SqliteD1Database, applyMigrations } from "../src/sqlite-d1.ts";
import { D1CaseRepository, type FormManifest, type TenantContext } from "../src/index.ts";

const MIGRATIONS_DIR = resolve(import.meta.dirname, "../../../../migrations/d1");

function applyUpTo(db: SqliteD1Database, maxPrefix: string): string[] {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql") && f <= maxPrefix)
    .sort();
  for (const file of files) {
    db.raw.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
  }
  return files;
}

describe("D1 Migration 0007 — Fresh Install, 0001..0006 Upgrade Compatibility & DB Invariants", () => {
  it("applies 0001..0007 cleanly on a fresh empty database with full FK and integrity checks", () => {
    const db = new SqliteD1Database(":memory:");
    try {
      const applied = applyMigrations(db, MIGRATIONS_DIR);
      assert.ok(applied.includes("0007_catalog_templates_contributions.sql"));

      const fkErrors = db.raw.prepare("PRAGMA foreign_key_check").all();
      assert.deepEqual(fkErrors, []);
      const integrity = db.raw.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
      assert.equal(integrity.integrity_check, "ok");

      // Verify all required G03 tables and public view exist
      const objects = db.raw
        .prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view')")
        .all() as Array<{ name: string; type: string }>;
      const names = new Set(objects.map((o) => `${o.type}:${o.name}`));

      for (const table of [
        "catalog_sources",
        "catalog_candidates",
        "catalog_resources",
        "catalog_resource_versions",
        "catalog_aliases",
        "catalog_translations",
        "catalog_rights",
        "catalog_search_terms",
        "catalog_import_batches",
        "catalog_import_errors",
        "catalog_releases",
        "catalog_revocations",
        "form_templates",
        "form_template_versions",
        "form_template_translations",
        "form_template_forks",
        "form_instances",
        "template_contributions",
        "contribution_revisions",
        "contribution_reviews",
        "contribution_events",
        "catalog_idempotency",
        "simulation_sessions",
        "simulation_scenarios",
      ]) {
        assert.ok(names.has(`table:${table}`), `Missing expected table: ${table}`);
      }
      assert.ok(names.has("view:v_public_catalog_resources"), "Missing v_public_catalog_resources view");
    } finally {
      db.close();
    }
  });

  it("upgrades an existing 0001..0006 populated snapshot losslessly without breaking AF case flows", async () => {
    const db = new SqliteD1Database(":memory:");
    try {
      // Step 1: Apply only pre-G03 migrations (0001..0006)
      const preFiles = applyUpTo(db, "0006_local_accounts.sql");
      assert.equal(preFiles.length, 6);

      // Step 2: Populate legacy tenant, form, case, submission, upload, audit, outbox, local_accounts data
      const manifest: FormManifest = {
        slug: "relocation",
        formVersion: 3,
        title: "安家补贴申请",
        recipient: "青屿科技人事部",
        purpose: "审核本次安家补贴申请",
        languages: ["zh-CN", "en"],
        defaultLanguage: "zh-CN",
        auth: "organization",
        capabilities: { web: true, mcp: true, a2a: true },
        fields: [{ key: "renterName", label: "承租人", type: "text", required: true, webOnly: false }],
      };

      db.raw.exec(`
        INSERT INTO tenants (tenant_id, display_name, enabled) VALUES ('t_legacy', 'Legacy Org', 1);
        INSERT INTO principals (tenant_id, principal_id) VALUES
          ('t_legacy', 'u_emp'), ('t_legacy', 'r_hr'), ('t_legacy', 'sp_hr');
        INSERT INTO forms (tenant_id, form_id, slug, enabled, mcp_enabled, a2a_enabled)
          VALUES ('t_legacy', 'f_reloc', 'relocation', 1, 1, 1);
        INSERT INTO form_roles (tenant_id, form_id, principal_id, role) VALUES
          ('t_legacy', 'f_reloc', 'r_hr', 'REVIEWER'),
          ('t_legacy', 'f_reloc', 'sp_hr', 'REVIEWER'),
          ('t_legacy', 'f_reloc', 'sp_hr', 'SPECIALIST');
        INSERT INTO form_routing_policies (tenant_id, form_id, default_reviewer_id, default_specialist_id, updated_at)
          VALUES ('t_legacy', 'f_reloc', 'r_hr', 'sp_hr', 1780000000);
        INSERT INTO local_accounts (tenant_id, username, principal_id, password_hash, created_at, updated_at)
          VALUES ('t_legacy', 'emp1', 'u_emp', 'pbkdf2$dummy', 1780000000, 1780000000);
      `);
      db.raw
        .prepare(
          "INSERT INTO form_versions (tenant_id, form_id, form_version, definition_json, published_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run("t_legacy", "f_reloc", 3, JSON.stringify(manifest), 1780000000);

      let clock = 1780000100;
      let seq = 0;
      const caseRepo = new D1CaseRepository(db, {
        now: () => clock,
        idGenerator: (p) => `${p}_${++seq}`,
      });
      const empCtx: TenantContext = {
        tenantId: "t_legacy",
        actorId: "u_emp",
        channel: "WEB",
        clientId: "web",
        requestId: "req_legacy_1",
        origin: "https://forms.example.org",
      };
      const created = await caseRepo.createCase(empCtx, "relocation", { formVersion: 3 }, "idem-legacy-create-0001");
      const patched = await caseRepo.patchCase(
        empCtx,
        created.caseId,
        { version: 1, fields: { renterName: "林夏" } },
        "idem-legacy-patch-00001",
      );
      assert.equal(patched.version, 2);

      // Step 3: Apply migration 0007 on top of populated database
      const sql0007 = readFileSync(join(MIGRATIONS_DIR, "0007_catalog_templates_contributions.sql"), "utf8");
      db.raw.exec(sql0007);

      // Step 4: Verify zero data loss, FK integrity, and continued AF case execution
      assert.deepEqual(db.raw.prepare("PRAGMA foreign_key_check").all(), []);
      const integrity = db.raw.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
      assert.equal(integrity.integrity_check, "ok");

      const fetched = await caseRepo.getCase(empCtx, created.caseId);
      assert.equal(fetched.fields.renterName, "林夏");
      assert.equal(fetched.version, 2);

      clock += 10;
      const pc = await caseRepo.precheckCase(empCtx, created.caseId, { version: 2 }, "idem-post0007-pc-000001");
      assert.equal(pc.passed, true);
      const cf = await caseRepo.requestConfirmation(
        empCtx,
        created.caseId,
        { version: 2, precheckId: pc.precheckId },
        "idem-post0007-cf-000001",
      );
      const cfId = cf.confirmationUrl.split("/").pop()!;
      const submitted = await caseRepo.approveConfirmation(
        empCtx,
        cfId,
        { version: cf.version, approved: true },
        "idem-post0007-sub-00001",
      );
      assert.equal(submitted.status, "SUBMITTED");
      assert.equal(submitted.receipts.length, 1);
    } finally {
      db.close();
    }
  });

  it("enforces database-level CHECK and FK invariants against public leaks, self-review, and simulation side effects", () => {
    const db = new SqliteD1Database(":memory:");
    try {
      applyMigrations(db, MIGRATIONS_DIR);

      // 1. Cannot set is_public_published = 1 on unreviewed or private catalog resource
      assert.throws(() => {
        db.raw.exec(`
          INSERT INTO catalog_resources
            (resource_id, slug, title, title_norm, country, category, kind, lang, source_origin,
             current_version, review_status, visibility, is_public_published, official_affiliation,
             license_json, published_at, created_at, updated_at)
          VALUES
            ('bad_unrev', 'bad-unrev', 'Leak', 'leak', 'US', 'tax', 'form_page', 'en', 'irs.gov',
             '1.0.0', 'unreviewed', 'public', 1, 0, '{}', 1000, 1000, 1000);
        `);
      }, /CHECK constraint failed/);

      assert.throws(() => {
        db.raw.exec(`
          INSERT INTO catalog_resources
            (resource_id, slug, title, title_norm, country, category, kind, lang, source_origin,
             current_version, review_status, visibility, is_public_published, official_affiliation,
             license_json, published_at, created_at, updated_at)
          VALUES
            ('bad_priv', 'bad-priv', 'Private', 'private', 'US', 'tax', 'template', 'en', 'org',
             '1.0.0', 'verified', 'private', 1, 0, '{}', 1000, 1000, 1000);
        `);
      }, /CHECK constraint failed/);

      // 2. Cannot set official_affiliation = 1 on public catalog resources
      assert.throws(() => {
        db.raw.exec(`
          INSERT INTO catalog_resources
            (resource_id, slug, title, title_norm, country, category, kind, lang, source_origin,
             current_version, review_status, visibility, is_public_published, official_affiliation,
             license_json, published_at, created_at, updated_at)
          VALUES
            ('bad_aff', 'bad-aff', 'Fake Official', 'fake official', 'US', 'visa', 'form_page', 'en', 'state.gov',
             '1.0.0', 'verified', 'public', 1, 1, '{}', 1000, 1000, 1000);
        `);
      }, /CHECK constraint failed/);

      // 3. Cannot grant official_intake_authorized = 1 in catalog_rights
      db.raw.exec(`
        INSERT INTO catalog_resources
          (resource_id, slug, title, title_norm, country, category, kind, lang, source_origin,
           current_version, review_status, visibility, is_public_published, official_affiliation,
           license_json, published_at, created_at, updated_at)
        VALUES
          ('ok_res', 'ok-res', 'OK', 'ok', 'US', 'tax', 'form_page', 'en', 'irs.gov',
           '1.0.0', 'verified', 'public', 1, 0, '{}', 1000, 1000, 1000);
      `);
      assert.throws(() => {
        db.raw.exec(`
          INSERT INTO catalog_rights
            (resource_id, reuse_policy, index_allowed, official_intake_authorized, updated_at)
          VALUES ('ok_res', 'index_only', 1, 1, 1000);
        `);
      }, /CHECK constraint failed/);

      // 4. DB enforces reviewer_id <> contributor_id on contribution_reviews
      db.raw.exec(`
        INSERT INTO template_contributions
          (contribution_id, contributor_id, revision, kind, status, title, purpose, jurisdiction,
           language, category, license_json, last_command_id, created_at, updated_at)
        VALUES
          ('ctb_chk', 'author_1', 1, 'blank_template', 'SUBMITTED', 'T', 'P', 'GLOBAL',
           'en', 'hr', '{}', 'cmd_chk_1', 1000, 1000);
        INSERT INTO contribution_revisions
          (contribution_id, revision, contributor_id, title, purpose, license_json, payload_digest, created_at)
        VALUES ('ctb_chk', 1, 'author_1', 'T', 'P', '{}', 'sha', 1000);
      `);
      assert.throws(() => {
        db.raw.exec(`
          INSERT INTO contribution_reviews
            (review_id, contribution_id, contributor_id, reviewed_revision, reviewer_id,
             decision, reason, result_status, command_id, decided_at)
          VALUES ('rev_self', 'ctb_chk', 'author_1', 1, 'author_1', 'APPROVE', 'self', 'PUBLISHED', 'cmd_r1', 1001);
        `);
      }, /CHECK constraint failed/);

      // 5. DB rejects stale/nonexistent reviewed_revision FK
      assert.throws(() => {
        db.raw.exec(`
          INSERT INTO contribution_reviews
            (review_id, contribution_id, contributor_id, reviewed_revision, reviewer_id,
             decision, reason, result_status, command_id, decided_at)
          VALUES ('rev_badver', 'ctb_chk', 'author_1', 99, 'reviewer_2', 'APPROVE', 'bad', 'PUBLISHED', 'cmd_r2', 1001);
        `);
      }, /FOREIGN KEY constraint failed/);

      // 6. DB rejects duplicate dedupe_key in contribution_events
      db.raw.exec(`
        INSERT INTO contribution_events
          (event_id, contribution_id, revision, event_kind, dedupe_key, actor_id, next_attempt_at, occurred_at)
        VALUES ('ev_1', 'ctb_chk', 1, 'CATALOG_PUBLISHED', 'publish:ctb_chk:1', 'reviewer_2', 1000, 1000);
      `);
      assert.throws(() => {
        db.raw.exec(`
          INSERT INTO contribution_events
            (event_id, contribution_id, revision, event_kind, dedupe_key, actor_id, next_attempt_at, occurred_at)
          VALUES ('ev_2', 'ctb_chk', 1, 'CATALOG_PUBLISHED', 'publish:ctb_chk:1', 'reviewer_2', 1000, 1000);
        `);
      }, /UNIQUE constraint failed/);

      // 7. DB rejects formal_side_effects_count != 0 on simulation_sessions
      db.raw.exec(`
        INSERT INTO simulation_scenarios
          (scenario_id, title_json, jurisdiction, category, definition_json, updated_at)
        VALUES ('us-ds160', '{"en":"DS-160"}', 'US', 'visa', '{}', 1000);
      `);
      assert.throws(() => {
        db.raw.exec(`
          INSERT INTO simulation_sessions
            (session_id, scenario_id, actor_id, mode, status, formal_side_effects_count,
             expires_at, created_at, updated_at)
          VALUES ('sim_bad', 'us-ds160', 'u1', 'self_practice', 'STARTED', 1, 2000, 1000, 1000);
        `);
      }, /CHECK constraint failed/);

      assert.deepEqual(db.raw.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      db.close();
    }
  });
});
