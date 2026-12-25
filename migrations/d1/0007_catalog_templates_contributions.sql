-- Migration 0007: Global Form Catalog, Templates, Local Forks, Contributions,
-- Independent Moderation, Revocations, and Simulation Isolation (G03).
--
-- Forward-compatible additive migration on top of 0001..0006.
-- Reuses tenants, principals, forms, form_versions, cases, submissions, uploads,
-- confirmations, corrections, outbox, idempotency, and audit_events without
-- duplicating or altering existing case-handling tables.
-- Timestamps are UTC Unix seconds. Foreign keys enforced by D1 / PRAGMA foreign_keys = ON.
-- No transaction control statements here; D1 executes migrations atomically.

-- ============================================================================
-- 1. Public Resource Source Registry, Quarantine Import & Publication Layer
-- ============================================================================

CREATE TABLE catalog_sources (
  source_id TEXT PRIMARY KEY NOT NULL,
  external_id TEXT NOT NULL,
  source_origin TEXT NOT NULL,
  source_url TEXT NOT NULL,
  country TEXT NOT NULL,
  country_zh TEXT,
  country_en TEXT,
  title TEXT NOT NULL,
  code TEXT,
  code_norm TEXT,
  category TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'form_page','file_entry','directory','guide','template','simulation','official_instance'
  )),
  lang TEXT NOT NULL,
  publisher TEXT,
  checked_at INTEGER,
  flags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(flags_json)),
  keywords_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(keywords_json)),
  review_status TEXT NOT NULL DEFAULT 'unreviewed' CHECK (review_status IN (
    'unreviewed','pending','verified','rejected','revoked','historical'
  )),
  source_revision TEXT NOT NULL DEFAULT '1',
  raw_checksum TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (source_origin, external_id)
);
CREATE INDEX idx_catalog_sources_origin_rev ON catalog_sources(source_origin, source_revision);
CREATE INDEX idx_catalog_sources_code_norm ON catalog_sources(code_norm);

CREATE TABLE catalog_import_batches (
  import_batch_id TEXT PRIMARY KEY NOT NULL,
  source_origin TEXT NOT NULL,
  source_revision TEXT NOT NULL,
  checksum TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('RUNNING','COMPLETED','FAILED','ROLLED_BACK')),
  total_lines INTEGER NOT NULL DEFAULT 0 CHECK (total_lines >= 0),
  inserted_count INTEGER NOT NULL DEFAULT 0 CHECK (inserted_count >= 0),
  updated_count INTEGER NOT NULL DEFAULT 0 CHECK (updated_count >= 0),
  skipped_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  error_count INTEGER NOT NULL DEFAULT 0 CHECK (error_count >= 0),
  last_processed_line INTEGER NOT NULL DEFAULT 0 CHECK (last_processed_line >= 0),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  rolled_back_at INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json))
);
CREATE INDEX idx_catalog_import_batches_origin ON catalog_import_batches(source_origin, started_at DESC);

-- Quarantine staging zone for raw JSONL imports.
-- Raw actions, submission claims, and review_status from external files are kept strictly
-- as untrusted audit metadata and NEVER grant public visibility or download rights.
CREATE TABLE catalog_candidates (
  candidate_id TEXT PRIMARY KEY NOT NULL,
  import_batch_id TEXT NOT NULL REFERENCES catalog_import_batches(import_batch_id),
  source_origin TEXT NOT NULL,
  external_id TEXT NOT NULL,
  source_revision TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  country TEXT NOT NULL,
  country_zh TEXT,
  country_en TEXT,
  title TEXT NOT NULL,
  title_norm TEXT NOT NULL,
  code TEXT,
  code_norm TEXT,
  category TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'form_page','file_entry','directory','guide','template','simulation','official_instance'
  )),
  lang TEXT NOT NULL,
  applicable_year INTEGER CHECK (applicable_year IS NULL OR applicable_year BETWEEN 1900 AND 2100),
  publisher TEXT,
  url TEXT NOT NULL,
  checked_raw TEXT,
  flags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(flags_json)),
  keywords_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(keywords_json)),
  raw_actions_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(raw_actions_json)),
  raw_submission_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(raw_submission_json)),
  raw_review_status TEXT,
  quarantine_status TEXT NOT NULL DEFAULT 'QUARANTINED' CHECK (quarantine_status IN (
    'QUARANTINED','APPROVED_FOR_PROJECTION','REJECTED','ROLLED_BACK'
  )),
  normalized_payload_json TEXT NOT NULL CHECK (json_valid(normalized_payload_json)),
  checksum TEXT NOT NULL,
  imported_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (source_origin, external_id)
);
CREATE INDEX idx_catalog_candidates_batch ON catalog_candidates(import_batch_id, quarantine_status);
CREATE INDEX idx_catalog_candidates_dedupe ON catalog_candidates(dedupe_key);
CREATE INDEX idx_catalog_candidates_status ON catalog_candidates(quarantine_status, imported_at DESC);

CREATE TABLE catalog_import_errors (
  error_id TEXT PRIMARY KEY NOT NULL,
  import_batch_id TEXT NOT NULL REFERENCES catalog_import_batches(import_batch_id),
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  external_id TEXT,
  error_code TEXT NOT NULL,
  reason TEXT NOT NULL,
  raw_snippet TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_catalog_import_errors_batch ON catalog_import_errors(import_batch_id, line_number);

-- Canonical catalog resources. Public endpoints MUST query v_public_catalog_resources only.
CREATE TABLE catalog_resources (
  resource_id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT REFERENCES catalog_sources(source_id),
  slug TEXT NOT NULL UNIQUE,
  code TEXT,
  code_norm TEXT,
  title TEXT NOT NULL,
  title_norm TEXT NOT NULL,
  localized_titles_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(localized_titles_json)),
  country TEXT NOT NULL,
  country_zh TEXT,
  country_en TEXT,
  category TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'form_page','file_entry','directory','guide','template','simulation','official_instance'
  )),
  lang TEXT NOT NULL,
  applicable_year INTEGER CHECK (applicable_year IS NULL OR applicable_year BETWEEN 1900 AND 2100),
  is_historical INTEGER NOT NULL DEFAULT 0 CHECK (is_historical IN (0,1)),
  publisher TEXT,
  publisher_norm TEXT,
  source_url TEXT,
  source_origin TEXT NOT NULL,
  topic_key TEXT,
  current_version TEXT NOT NULL,
  review_status TEXT NOT NULL CHECK (review_status IN (
    'unreviewed','pending','verified','rejected','revoked','historical'
  )),
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN (
    'private','members','organization','unlisted_link','public'
  )),
  is_public_published INTEGER NOT NULL DEFAULT 0 CHECK (is_public_published IN (0,1)),
  official_affiliation INTEGER NOT NULL DEFAULT 0 CHECK (official_affiliation = 0),
  can_download INTEGER NOT NULL DEFAULT 0 CHECK (can_download IN (0,1)),
  can_clone INTEGER NOT NULL DEFAULT 0 CHECK (can_clone IN (0,1)),
  can_simulate INTEGER NOT NULL DEFAULT 0 CHECK (can_simulate IN (0,1)),
  can_structured_fill INTEGER NOT NULL DEFAULT 0 CHECK (can_structured_fill IN (0,1)),
  can_official_intake INTEGER NOT NULL DEFAULT 0 CHECK (can_official_intake IN (0,1)),
  allowed_actions_json TEXT NOT NULL DEFAULT '["view_source"]' CHECK (json_valid(allowed_actions_json)),
  license_json TEXT NOT NULL CHECK (json_valid(license_json)),
  checked_at INTEGER,
  published_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- Hard zero-leak invariant: only public, verified/historical, non-revoked published rows can be projected.
  CHECK (
    is_public_published = 0 OR (
      visibility = 'public'
      AND review_status IN ('verified','historical')
      AND revoked_at IS NULL
      AND published_at IS NOT NULL
    )
  ),
  CHECK (review_status <> 'historical' OR is_historical = 1)
);

-- Composite covering & keyset-pagination indexes for 20,000+..200,000+ catalog scale.
CREATE INDEX idx_catalog_resources_pub_browse
  ON catalog_resources(is_public_published, is_historical, applicable_year DESC, updated_at DESC, resource_id);
CREATE INDEX idx_catalog_resources_pub_code
  ON catalog_resources(is_public_published, code_norm, is_historical, applicable_year DESC, resource_id);
CREATE INDEX idx_catalog_resources_pub_country
  ON catalog_resources(is_public_published, country, is_historical, applicable_year DESC, updated_at DESC, resource_id);
CREATE INDEX idx_catalog_resources_pub_category
  ON catalog_resources(is_public_published, category, is_historical, applicable_year DESC, updated_at DESC, resource_id);
CREATE INDEX idx_catalog_resources_pub_lang
  ON catalog_resources(is_public_published, lang, is_historical, applicable_year DESC, updated_at DESC, resource_id);
CREATE INDEX idx_catalog_resources_pub_kind
  ON catalog_resources(is_public_published, kind, is_historical, applicable_year DESC, updated_at DESC, resource_id);
CREATE INDEX idx_catalog_resources_pub_country_cat
  ON catalog_resources(is_public_published, country, category, is_historical, applicable_year DESC, updated_at DESC, resource_id);
CREATE INDEX idx_catalog_resources_pub_flags
  ON catalog_resources(is_public_published, is_historical, can_download, can_simulate, can_structured_fill, applicable_year DESC, resource_id);
CREATE INDEX idx_catalog_resources_pub_publisher
  ON catalog_resources(is_public_published, publisher_norm, is_historical, applicable_year DESC, resource_id);
CREATE INDEX idx_catalog_resources_topic
  ON catalog_resources(topic_key, is_public_published);

CREATE TABLE catalog_resource_versions (
  resource_id TEXT NOT NULL REFERENCES catalog_resources(resource_id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  schema_version TEXT NOT NULL DEFAULT '1.0.0',
  applicable_year INTEGER CHECK (applicable_year IS NULL OR applicable_year BETWEEN 1900 AND 2100),
  definition_json TEXT CHECK (definition_json IS NULL OR json_valid(definition_json)),
  content_digest TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PUBLISHED' CHECK (status IN ('PUBLISHED','SUPERSEDED','REVOKED')),
  published_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (resource_id, version),
  UNIQUE (resource_id, version_number)
);
CREATE INDEX idx_catalog_res_versions_status ON catalog_resource_versions(resource_id, status, version_number DESC);

CREATE TABLE catalog_aliases (
  alias_id TEXT PRIMARY KEY NOT NULL,
  resource_id TEXT NOT NULL REFERENCES catalog_resources(resource_id) ON DELETE CASCADE,
  alias_text TEXT NOT NULL,
  alias_norm TEXT NOT NULL,
  alias_kind TEXT NOT NULL CHECK (alias_kind IN ('code','title','synonym','topic','keyword')),
  locale TEXT,
  UNIQUE (resource_id, alias_norm, alias_kind)
);
CREATE INDEX idx_catalog_aliases_norm ON catalog_aliases(alias_norm, resource_id);
CREATE INDEX idx_catalog_aliases_resource ON catalog_aliases(resource_id);

CREATE TABLE catalog_translations (
  resource_id TEXT NOT NULL REFERENCES catalog_resources(resource_id) ON DELETE CASCADE,
  locale TEXT NOT NULL,
  title TEXT NOT NULL,
  title_norm TEXT NOT NULL,
  summary TEXT,
  keywords_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(keywords_json)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (resource_id, locale)
);
CREATE INDEX idx_catalog_translations_locale ON catalog_translations(locale, resource_id);

-- Explicit granular rights per catalog resource. Default-closed; never inferred from raw crawl files.
CREATE TABLE catalog_rights (
  resource_id TEXT PRIMARY KEY NOT NULL REFERENCES catalog_resources(resource_id) ON DELETE CASCADE,
  spdx_id TEXT,
  attribution TEXT,
  reuse_policy TEXT NOT NULL CHECK (reuse_policy IN (
    'index_only','practice_only','blank_redistributable','may_instantiate_after_review'
  )),
  index_allowed INTEGER NOT NULL DEFAULT 0 CHECK (index_allowed IN (0,1)),
  redistribute_original_allowed INTEGER NOT NULL DEFAULT 0 CHECK (redistribute_original_allowed IN (0,1)),
  template_reuse_allowed INTEGER NOT NULL DEFAULT 0 CHECK (template_reuse_allowed IN (0,1)),
  derivative_allowed INTEGER NOT NULL DEFAULT 0 CHECK (derivative_allowed IN (0,1)),
  translation_allowed INTEGER NOT NULL DEFAULT 0 CHECK (translation_allowed IN (0,1)),
  -- Public catalog resources NEVER grant official intake authority automatically.
  official_intake_authorized INTEGER NOT NULL DEFAULT 0 CHECK (official_intake_authorized = 0),
  verified_by TEXT,
  verified_at INTEGER,
  evidence_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(evidence_json)),
  updated_at INTEGER NOT NULL
);

-- Deterministic inverted search term index (pure B-tree, D1 compatible, full CJK + form code support).
CREATE TABLE catalog_search_terms (
  term_norm TEXT NOT NULL,
  resource_id TEXT NOT NULL REFERENCES catalog_resources(resource_id) ON DELETE CASCADE,
  term_kind TEXT NOT NULL CHECK (term_kind IN (
    'code','alias','title','keyword','country','publisher','category','cjk_bigram'
  )),
  weight INTEGER NOT NULL DEFAULT 10 CHECK (weight > 0),
  PRIMARY KEY (term_norm, resource_id, term_kind)
);
CREATE INDEX idx_catalog_search_terms_resource ON catalog_search_terms(resource_id);

CREATE TABLE catalog_releases (
  release_seq INTEGER PRIMARY KEY AUTOINCREMENT,
  catalog_version TEXT NOT NULL UNIQUE,
  previous_version TEXT,
  index_version TEXT NOT NULL,
  etag TEXT NOT NULL,
  resource_count INTEGER NOT NULL DEFAULT 0 CHECK (resource_count >= 0),
  changes_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(changes_json)),
  generated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > generated_at)
);
CREATE INDEX idx_catalog_releases_expiry ON catalog_releases(expires_at);

CREATE TABLE catalog_revocations (
  revocation_id TEXT PRIMARY KEY NOT NULL,
  resource_id TEXT NOT NULL REFERENCES catalog_resources(resource_id) ON DELETE CASCADE,
  version TEXT,
  reason TEXT NOT NULL CHECK (length(trim(reason)) >= 1),
  freeze_new_intake INTEGER NOT NULL DEFAULT 1 CHECK (freeze_new_intake IN (0,1)),
  revoked_by TEXT NOT NULL,
  revoked_at INTEGER NOT NULL,
  release_seq INTEGER REFERENCES catalog_releases(release_seq)
);
CREATE INDEX idx_catalog_revocations_resource ON catalog_revocations(resource_id, version);
CREATE INDEX idx_catalog_revocations_release ON catalog_revocations(release_seq, revoked_at DESC);

-- Public read-only projection view: guarantees ZERO leak of unreviewed, candidate,
-- private, org-only, rejected, or revoked records.
CREATE VIEW v_public_catalog_resources AS
SELECT
  r.resource_id,
  r.source_id,
  r.slug,
  r.code,
  r.code_norm,
  r.title,
  r.title_norm,
  r.localized_titles_json,
  r.country,
  r.country_zh,
  r.country_en,
  r.category,
  r.kind,
  r.lang,
  r.applicable_year,
  r.is_historical,
  r.publisher,
  r.publisher_norm,
  r.source_url,
  r.source_origin,
  r.topic_key,
  r.current_version,
  r.review_status,
  r.official_affiliation,
  r.can_download,
  r.can_clone,
  r.can_simulate,
  r.can_structured_fill,
  r.can_official_intake,
  r.allowed_actions_json,
  r.license_json,
  r.checked_at,
  r.published_at,
  r.updated_at,
  rt.spdx_id,
  rt.attribution,
  rt.reuse_policy,
  rt.index_allowed,
  rt.redistribute_original_allowed,
  rt.template_reuse_allowed,
  rt.derivative_allowed,
  rt.translation_allowed,
  rt.official_intake_authorized
FROM catalog_resources AS r
JOIN catalog_rights AS rt
  ON rt.resource_id = r.resource_id
WHERE r.is_public_published = 1
  AND r.visibility = 'public'
  AND r.review_status IN ('verified', 'historical')
  AND r.revoked_at IS NULL
  AND r.published_at IS NOT NULL
  AND rt.index_allowed = 1
  AND rt.official_intake_authorized = 0
  AND NOT EXISTS (
    SELECT 1
    FROM catalog_revocations AS rev
    WHERE rev.resource_id = r.resource_id
      AND (rev.version IS NULL OR rev.version = r.current_version)
  );

-- ============================================================================
-- 2. Templates, Immutable Versions, Local Forks & Institutional Instances
-- ============================================================================

CREATE TABLE form_templates (
  template_id TEXT PRIMARY KEY NOT NULL,
  boundary_kind TEXT NOT NULL CHECK (boundary_kind IN ('reusable_template','local_fork')),
  owner_tenant_id TEXT REFERENCES tenants(tenant_id),
  author_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN (
    'private','members','organization','unlisted_link','public'
  )),
  lifecycle_status TEXT NOT NULL CHECK (lifecycle_status IN (
    'DRAFT','TRIAL','PENDING_REVIEW','PUBLISHED','SUSPENDED','REVOKED','ARCHIVED'
  )),
  latest_published_version TEXT,
  source_id TEXT REFERENCES catalog_sources(source_id),
  catalog_resource_id TEXT REFERENCES catalog_resources(resource_id),
  license_json TEXT NOT NULL CHECK (json_valid(license_json)),
  capabilities_json TEXT NOT NULL CHECK (json_valid(capabilities_json)),
  draft_version INTEGER NOT NULL DEFAULT 1 CHECK (draft_version >= 1),
  draft_definition_json TEXT CHECK (draft_definition_json IS NULL OR json_valid(draft_definition_json)),
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_form_templates_tenant_vis ON form_templates(owner_tenant_id, visibility, lifecycle_status, updated_at DESC);
CREATE INDEX idx_form_templates_author ON form_templates(author_id, updated_at DESC);
CREATE INDEX idx_form_templates_catalog ON form_templates(catalog_resource_id);

CREATE TABLE form_template_versions (
  template_id TEXT NOT NULL REFERENCES form_templates(template_id),
  version TEXT NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  schema_version TEXT NOT NULL DEFAULT '1.0.0',
  immutable_digest TEXT NOT NULL,
  definition_json TEXT NOT NULL CHECK (json_valid(definition_json)),
  license_json TEXT NOT NULL CHECK (json_valid(license_json)),
  capabilities_json TEXT NOT NULL CHECK (json_valid(capabilities_json)),
  published_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (template_id, version),
  UNIQUE (template_id, version_number)
);
CREATE INDEX idx_form_template_versions_pub ON form_template_versions(template_id, published_at DESC);

CREATE TABLE form_template_translations (
  template_id TEXT NOT NULL,
  version TEXT NOT NULL,
  locale TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  fields_i18n_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(fields_i18n_json)),
  is_complete INTEGER NOT NULL DEFAULT 0 CHECK (is_complete IN (0,1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (template_id, version, locale),
  FOREIGN KEY (template_id, version) REFERENCES form_template_versions(template_id, version)
);

-- Local fork lineage: protects local edits from upstream catalog imports and updates.
CREATE TABLE form_template_forks (
  local_template_id TEXT PRIMARY KEY NOT NULL REFERENCES form_templates(template_id),
  owner_tenant_id TEXT REFERENCES tenants(tenant_id),
  upstream_template_id TEXT NOT NULL,
  upstream_version TEXT NOT NULL,
  source_id TEXT REFERENCES catalog_sources(source_id),
  license_json TEXT NOT NULL CHECK (json_valid(license_json)),
  attribution TEXT,
  last_synced_at INTEGER NOT NULL,
  local_revision INTEGER NOT NULL DEFAULT 1 CHECK (local_revision >= 1),
  fork_status TEXT NOT NULL DEFAULT 'clean' CHECK (fork_status IN ('clean','modified','diverged')),
  upstream_revoked INTEGER NOT NULL DEFAULT 0 CHECK (upstream_revoked IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_form_template_forks_upstream ON form_template_forks(upstream_template_id, upstream_version);
CREATE INDEX idx_form_template_forks_tenant ON form_template_forks(owner_tenant_id, fork_status);

-- Institutional live intake instances locked onto an explicit immutable template version.
CREATE TABLE form_instances (
  instance_id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  form_id TEXT,
  recipient_name TEXT NOT NULL,
  slug TEXT NOT NULL,
  pinned_template_id TEXT NOT NULL,
  pinned_template_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE','PAUSED','CLOSED')),
  auth_requirement TEXT NOT NULL CHECK (auth_requirement IN ('anonymous','authenticated','organization')),
  allow_corrections INTEGER NOT NULL DEFAULT 1 CHECK (allow_corrections IN (0,1)),
  retention_days INTEGER NOT NULL DEFAULT 90 CHECK (retention_days >= 1),
  opens_at INTEGER,
  closes_at INTEGER,
  supported_locales_json TEXT NOT NULL DEFAULT '["zh-CN","en","ja","es"]' CHECK (json_valid(supported_locales_json)),
  instance_version INTEGER NOT NULL DEFAULT 1 CHECK (instance_version >= 1),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (tenant_id, slug),
  FOREIGN KEY (pinned_template_id, pinned_template_version)
    REFERENCES form_template_versions(template_id, version),
  FOREIGN KEY (tenant_id, form_id) REFERENCES forms(tenant_id, form_id)
);
CREATE INDEX idx_form_instances_tenant ON form_instances(tenant_id, status, updated_at DESC);
CREATE INDEX idx_form_instances_pinned ON form_instances(pinned_template_id, pinned_template_version);

-- ============================================================================
-- 3. Community Contributions, Revisions, Independent Moderation & Outbox
-- ============================================================================

CREATE TABLE template_contributions (
  contribution_id TEXT PRIMARY KEY NOT NULL,
  contributor_id TEXT NOT NULL,
  tenant_id TEXT REFERENCES tenants(tenant_id),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  kind TEXT NOT NULL CHECK (kind IN (
    'source_url','blank_template','blank_file','new_version','translation','correction','simulation_scenario','guide'
  )),
  status TEXT NOT NULL CHECK (status IN (
    'DRAFT','SUBMITTED','SCREENING','IN_REVIEW','CHANGES_REQUESTED',
    'APPROVED','PUBLISHED','REJECTED','WITHDRAWN','DELISTED'
  )),
  title TEXT NOT NULL,
  purpose TEXT NOT NULL,
  jurisdiction TEXT NOT NULL,
  language TEXT NOT NULL,
  category TEXT NOT NULL,
  attribution TEXT,
  original_publisher TEXT,
  source_url TEXT,
  applicable_year INTEGER CHECK (applicable_year IS NULL OR applicable_year BETWEEN 1900 AND 2100),
  license_json TEXT NOT NULL CHECK (json_valid(license_json)),
  blank_definition_json TEXT CHECK (blank_definition_json IS NULL OR json_valid(blank_definition_json)),
  quarantine_object_key TEXT,
  scan_status TEXT CHECK (scan_status IS NULL OR scan_status IN ('PENDING','CLEAN','REJECTED','UNAVAILABLE')),
  latest_feedback TEXT,
  published_catalog_id TEXT REFERENCES catalog_resources(resource_id),
  published_version TEXT,
  last_command_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (contribution_id, contributor_id)
);
CREATE INDEX idx_contributions_contributor ON template_contributions(contributor_id, updated_at DESC);
CREATE INDEX idx_contributions_status ON template_contributions(status, updated_at DESC);

CREATE TABLE contribution_revisions (
  contribution_id TEXT NOT NULL REFERENCES template_contributions(contribution_id),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  contributor_id TEXT NOT NULL,
  title TEXT NOT NULL,
  purpose TEXT NOT NULL,
  version_notes TEXT,
  source_url TEXT,
  license_json TEXT NOT NULL CHECK (json_valid(license_json)),
  blank_definition_json TEXT CHECK (blank_definition_json IS NULL OR json_valid(blank_definition_json)),
  payload_digest TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (contribution_id, revision),
  FOREIGN KEY (contribution_id, contributor_id)
    REFERENCES template_contributions(contribution_id, contributor_id)
);

-- Independent moderation decisions: DB enforces reviewer != contributor and valid revision FK.
CREATE TABLE contribution_reviews (
  review_id TEXT PRIMARY KEY NOT NULL,
  contribution_id TEXT NOT NULL,
  contributor_id TEXT NOT NULL,
  reviewed_revision INTEGER NOT NULL CHECK (reviewed_revision >= 1),
  reviewer_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('APPROVE','REQUEST_CHANGES','REJECT','SUSPEND','DELIST')),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 2000),
  result_status TEXT NOT NULL CHECK (result_status IN (
    'CHANGES_REQUESTED','APPROVED','PUBLISHED','REJECTED','DELISTED'
  )),
  published_catalog_id TEXT REFERENCES catalog_resources(resource_id),
  published_version TEXT,
  command_id TEXT NOT NULL UNIQUE,
  decided_at INTEGER NOT NULL,
  CHECK (reviewer_id <> contributor_id),
  FOREIGN KEY (contribution_id, contributor_id)
    REFERENCES template_contributions(contribution_id, contributor_id),
  FOREIGN KEY (contribution_id, reviewed_revision)
    REFERENCES contribution_revisions(contribution_id, revision)
);
CREATE INDEX idx_contribution_reviews_contrib ON contribution_reviews(contribution_id, reviewed_revision, decided_at DESC);
CREATE INDEX idx_contribution_reviews_reviewer ON contribution_reviews(reviewer_id, decided_at DESC);

-- Contribution lifecycle & catalog publication outbox with strict deduplication and lease fencing.
CREATE TABLE contribution_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  contribution_id TEXT NOT NULL REFERENCES template_contributions(contribution_id),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  event_kind TEXT NOT NULL CHECK (event_kind IN (
    'CONTRIBUTION_SUBMITTED','REVISION_SUBMITTED','CHANGES_REQUESTED',
    'CONTRIBUTION_REJECTED','CONTRIBUTION_WITHDRAWN','CONTRIBUTION_APPROVED',
    'CATALOG_PUBLISHED','CATALOG_DELISTED','CATALOG_REVOKED'
  )),
  dedupe_key TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  outbox_state TEXT NOT NULL DEFAULT 'PENDING' CHECK (outbox_state IN (
    'PENDING','LEASED','QUEUED','SENDING','SENT','DEAD'
  )),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at INTEGER NOT NULL,
  lease_id TEXT,
  lease_until INTEGER,
  last_error TEXT,
  occurred_at INTEGER NOT NULL,
  CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
  CHECK ((outbox_state IN ('LEASED','SENDING')) = (lease_id IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX idx_contribution_events_due ON contribution_events(outbox_state, next_attempt_at);
CREATE INDEX idx_contribution_events_lease ON contribution_events(outbox_state, lease_until);
CREATE INDEX idx_contribution_events_contrib ON contribution_events(contribution_id, revision);

-- Non-case-scoped idempotency ledger for catalog, template, contribution, and review writes.
CREATE TABLE catalog_idempotency (
  scope TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  idem_key TEXT NOT NULL CHECK (length(idem_key) BETWEEN 16 AND 128),
  request_ref TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_json TEXT NOT NULL CHECK (json_valid(response_json)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at = created_at + 86400),
  PRIMARY KEY (scope, actor_id, idem_key)
);
CREATE INDEX idx_catalog_idempotency_expiry ON catalog_idempotency(expires_at);

-- ============================================================================
-- 4. Simulation Practice Isolation Layer (Physically Separate from cases/submissions)
-- ============================================================================

CREATE TABLE simulation_scenarios (
  scenario_id TEXT PRIMARY KEY NOT NULL,
  boundary_kind TEXT NOT NULL DEFAULT 'simulation_practice' CHECK (boundary_kind = 'simulation_practice'),
  title_json TEXT NOT NULL CHECK (json_valid(title_json)),
  jurisdiction TEXT NOT NULL,
  category TEXT NOT NULL,
  public_affairs_practice_only INTEGER NOT NULL DEFAULT 0 CHECK (public_affairs_practice_only IN (0,1)),
  official_disclaimer_json TEXT CHECK (official_disclaimer_json IS NULL OR json_valid(official_disclaimer_json)),
  source_url TEXT,
  definition_json TEXT NOT NULL CHECK (json_valid(definition_json)),
  synthetic_materials_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(synthetic_materials_json)),
  typical_error_payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(typical_error_payload_json)),
  expected_error_codes_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(expected_error_codes_json)),
  corrected_payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(corrected_payload_json)),
  completion_criteria_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(completion_criteria_json)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE simulation_sessions (
  session_id TEXT PRIMARY KEY NOT NULL,
  scenario_id TEXT NOT NULL REFERENCES simulation_scenarios(scenario_id),
  boundary_kind TEXT NOT NULL DEFAULT 'simulation_practice' CHECK (boundary_kind = 'simulation_practice'),
  tenant_id TEXT,
  actor_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('self_practice','dual_agent')),
  status TEXT NOT NULL CHECK (status IN ('STARTED','IN_PROGRESS','NEEDS_FIX','COMPLETED','CLEARED')),
  locale TEXT NOT NULL DEFAULT 'zh-CN',
  synthetic_values_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(synthetic_values_json)),
  last_issues_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(last_issues_json)),
  turn_count INTEGER NOT NULL DEFAULT 0 CHECK (turn_count >= 0),
  formal_side_effects_count INTEGER NOT NULL DEFAULT 0 CHECK (formal_side_effects_count = 0),
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_simulation_sessions_actor ON simulation_sessions(actor_id, updated_at DESC);
CREATE INDEX idx_simulation_sessions_expiry ON simulation_sessions(expires_at);
