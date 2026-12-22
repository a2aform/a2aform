-- Migration 0001: A2A Form core schema (21 tables + reviewer_submissions view)
-- Formalized from design/d1/001-proposed.sql.
-- Timestamps are UTC Unix seconds. Foreign keys are enforced by D1 by default;
-- local SQLite callers must enable PRAGMA foreign_keys = ON per connection.
-- No transaction control statements here; D1 executes migrations atomically.

CREATE TABLE tenants (
  tenant_id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  policy_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(policy_json))
);

CREATE TABLE tenant_hosts (
  hostname TEXT PRIMARY KEY NOT NULL CHECK (hostname = lower(hostname)),
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  state TEXT NOT NULL CHECK (state IN ('PENDING','ACTIVE','DISABLED')),
  verified_at INTEGER,
  CHECK (state <> 'ACTIVE' OR verified_at IS NOT NULL)
);
CREATE INDEX tenant_hosts_by_tenant ON tenant_hosts(tenant_id, state);

CREATE TABLE principals (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  principal_id TEXT NOT NULL,
  disabled_at INTEGER,
  PRIMARY KEY (tenant_id, principal_id)
);

CREATE TABLE identity_links (
  tenant_id TEXT NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  PRIMARY KEY (tenant_id, issuer, subject),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES principals(tenant_id, principal_id)
);
CREATE INDEX identity_links_principal ON identity_links(tenant_id, principal_id);

CREATE TABLE forms (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  form_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  mcp_enabled INTEGER NOT NULL DEFAULT 0 CHECK (mcp_enabled IN (0,1)),
  a2a_enabled INTEGER NOT NULL DEFAULT 0 CHECK (a2a_enabled IN (0,1)),
  PRIMARY KEY (tenant_id, form_id),
  UNIQUE (tenant_id, slug)
);

-- Append-only published form versions. New cases lock onto MAX(form_version).
CREATE TABLE form_versions (
  tenant_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  form_version INTEGER NOT NULL CHECK (form_version >= 1),
  definition_json TEXT NOT NULL CHECK (json_valid(definition_json)),
  published_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, form_id, form_version),
  FOREIGN KEY (tenant_id, form_id) REFERENCES forms(tenant_id, form_id)
);

CREATE TABLE form_roles (
  tenant_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('EDITOR','REVIEWER','SPECIALIST')),
  PRIMARY KEY (tenant_id, form_id, principal_id, role),
  FOREIGN KEY (tenant_id, form_id) REFERENCES forms(tenant_id, form_id),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES principals(tenant_id, principal_id)
);

CREATE TABLE agent_grants (
  tenant_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  applicant_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  scope_json TEXT NOT NULL CHECK (json_valid(scope_json)),
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (tenant_id, grant_id),
  UNIQUE (tenant_id, grant_id, applicant_id, form_id),
  FOREIGN KEY (tenant_id, applicant_id) REFERENCES principals(tenant_id, principal_id),
  FOREIGN KEY (tenant_id, form_id) REFERENCES forms(tenant_id, form_id)
);
CREATE INDEX agent_grants_lookup ON agent_grants(tenant_id, applicant_id, form_id, client_id);

-- Single working copy per case. last_command_id is server-generated per write attempt.
CREATE TABLE cases (
  tenant_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  form_version INTEGER NOT NULL,
  applicant_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  status TEXT NOT NULL CHECK (status IN (
    'DRAFT','AWAITING_CONFIRMATION','SUBMITTED','NEEDS_INFO','ACCEPTED','WITHDRAWN'
  )),
  fields_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(fields_json)),
  sources_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(sources_json)),
  manual_review_reason TEXT CHECK (manual_review_reason = 'alternativeUnavailable'),
  last_command_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, case_id),
  UNIQUE (tenant_id, case_id, form_id),
  UNIQUE (tenant_id, case_id, applicant_id, form_id),
  UNIQUE (tenant_id, last_command_id),
  FOREIGN KEY (tenant_id, applicant_id) REFERENCES principals(tenant_id, principal_id),
  FOREIGN KEY (tenant_id, form_id, form_version) REFERENCES form_versions(tenant_id, form_id, form_version)
);
CREATE INDEX cases_mine ON cases(tenant_id, applicant_id, form_id, updated_at DESC, case_id);
CREATE INDEX cases_inbox ON cases(tenant_id, form_id, status, updated_at DESC, case_id);

-- Each upload has a distinct private R2 object key; replacements allocate new IDs.
CREATE TABLE uploads (
  tenant_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  attachment_id TEXT NOT NULL,
  field_key TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  media_type TEXT NOT NULL CHECK (media_type IN ('application/pdf','image/jpeg','image/png')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  state TEXT NOT NULL CHECK (state IN ('QUARANTINED','READY','REJECTED','PURGE_PENDING')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, attachment_id),
  UNIQUE (tenant_id, case_id, field_key, attachment_id, state),
  FOREIGN KEY (tenant_id, case_id) REFERENCES cases(tenant_id, case_id)
);
CREATE INDEX uploads_cleanup ON uploads(state, created_at);
CREATE INDEX uploads_by_case ON uploads(tenant_id, case_id, field_key, state);

CREATE TABLE case_files (
  tenant_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  field_key TEXT NOT NULL,
  attachment_id TEXT NOT NULL,
  upload_state TEXT NOT NULL DEFAULT 'READY' CHECK (upload_state = 'READY'),
  PRIMARY KEY (tenant_id, case_id, field_key),
  FOREIGN KEY (tenant_id, case_id, field_key, attachment_id, upload_state)
    REFERENCES uploads(tenant_id, case_id, field_key, attachment_id, state)
);

-- Prechecks bind case version and snapshot fingerprint without mutating case.version.
CREATE TABLE prechecks (
  tenant_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  precheck_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  snapshot_ref TEXT NOT NULL,
  passed INTEGER NOT NULL CHECK (passed IN (0,1)),
  issues_json TEXT NOT NULL CHECK (json_valid(issues_json)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, precheck_id),
  UNIQUE (tenant_id, case_id, precheck_id, version, snapshot_ref, passed),
  FOREIGN KEY (tenant_id, case_id) REFERENCES cases(tenant_id, case_id)
);
CREATE INDEX prechecks_by_case ON prechecks(tenant_id, case_id, version, created_at DESC);

CREATE TABLE confirmations (
  tenant_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  confirmation_id TEXT NOT NULL,
  precheck_id TEXT NOT NULL,
  checked_version INTEGER NOT NULL,
  snapshot_ref TEXT NOT NULL,
  passed INTEGER NOT NULL DEFAULT 1 CHECK (passed = 1),
  awaiting_version INTEGER NOT NULL CHECK (awaiting_version = checked_version + 1),
  previous_status TEXT NOT NULL CHECK (previous_status IN ('DRAFT','NEEDS_INFO')),
  state TEXT NOT NULL CHECK (state IN ('OPEN','CONSUMED','EXPIRED','INVALIDATED')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at = created_at + 600),
  consumed_by_command TEXT,
  CHECK ((state = 'CONSUMED') = (consumed_by_command IS NOT NULL)),
  PRIMARY KEY (tenant_id, confirmation_id),
  UNIQUE (tenant_id, case_id, confirmation_id, awaiting_version, consumed_by_command),
  FOREIGN KEY (tenant_id, case_id, precheck_id, checked_version, snapshot_ref, passed)
    REFERENCES prechecks(tenant_id, case_id, precheck_id, version, snapshot_ref, passed)
);
CREATE UNIQUE INDEX one_open_confirmation ON confirmations(tenant_id, case_id) WHERE state = 'OPEN';
CREATE INDEX confirm_expiry ON confirmations(state, expires_at);
CREATE INDEX confirm_by_case ON confirmations(tenant_id, case_id, created_at DESC);

-- One immutable snapshot + receipt row per approved confirmation.
CREATE TABLE submissions (
  tenant_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  receipt_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  confirmation_id TEXT NOT NULL,
  awaiting_version INTEGER NOT NULL CHECK (version = awaiting_version + 1),
  command_id TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  submitted_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, receipt_id),
  UNIQUE (tenant_id, confirmation_id),
  UNIQUE (tenant_id, case_id, version),
  FOREIGN KEY (tenant_id, case_id, confirmation_id, awaiting_version, command_id)
    REFERENCES confirmations(tenant_id, case_id, confirmation_id, awaiting_version, consumed_by_command)
);
CREATE INDEX submissions_by_case ON submissions(tenant_id, case_id, version ASC);

CREATE TABLE submission_files (
  tenant_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  field_key TEXT NOT NULL,
  attachment_id TEXT NOT NULL,
  upload_state TEXT NOT NULL DEFAULT 'READY' CHECK (upload_state = 'READY'),
  PRIMARY KEY (tenant_id, case_id, version, field_key),
  FOREIGN KEY (tenant_id, case_id, version) REFERENCES submissions(tenant_id, case_id, version),
  FOREIGN KEY (tenant_id, case_id, field_key, attachment_id, upload_state)
    REFERENCES uploads(tenant_id, case_id, field_key, attachment_id, state)
);

-- At most one current reviewer per submitted case; role revocation cascades delete.
CREATE TABLE case_assignments (
  tenant_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  reviewer_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'REVIEWER' CHECK (role = 'REVIEWER'),
  assigned_version INTEGER NOT NULL,
  assigned_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, case_id),
  FOREIGN KEY (tenant_id, case_id, form_id) REFERENCES cases(tenant_id, case_id, form_id),
  FOREIGN KEY (tenant_id, case_id, assigned_version) REFERENCES submissions(tenant_id, case_id, version),
  FOREIGN KEY (tenant_id, form_id, reviewer_id, role)
    REFERENCES form_roles(tenant_id, form_id, principal_id, role) ON DELETE CASCADE
);
CREATE INDEX reviewer_inbox ON case_assignments(tenant_id, reviewer_id, form_id, assigned_at DESC, case_id);

CREATE TABLE corrections (
  tenant_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  correction_id TEXT NOT NULL,
  source_version INTEGER NOT NULL,
  keys_json TEXT NOT NULL CHECK (json_valid(keys_json) AND json_array_length(keys_json) > 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 1000),
  reviewer_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('OPEN','ESCALATED','CLOSED')),
  created_at INTEGER NOT NULL,
  specialist_id TEXT,
  escalated_at INTEGER,
  closed_at INTEGER,
  closure_kind TEXT CHECK (closure_kind IN ('RESUBMITTED','SPECIALIST_RESOLVED','WITHDRAWN')),
  resolution_note TEXT,
  CHECK ((specialist_id IS NULL) = (escalated_at IS NULL)),
  CHECK (escalated_at IS NULL OR escalated_at >= created_at),
  CHECK (state <> 'OPEN' OR specialist_id IS NULL),
  CHECK (state <> 'ESCALATED' OR specialist_id IS NOT NULL),
  CHECK ((state = 'CLOSED') = (closed_at IS NOT NULL)),
  CHECK ((state = 'CLOSED') = (closure_kind IS NOT NULL)),
  CHECK (closed_at IS NULL OR closed_at >= coalesce(escalated_at, created_at)),
  CHECK (closure_kind IS NOT 'RESUBMITTED' OR specialist_id IS NULL),
  CHECK (closure_kind IS NOT 'SPECIALIST_RESOLVED' OR
         (specialist_id IS NOT NULL AND resolution_note IS NOT NULL AND length(trim(resolution_note)) BETWEEN 1 AND 1000)),
  CHECK (resolution_note IS NULL OR closure_kind IS 'SPECIALIST_RESOLVED'),
  PRIMARY KEY (tenant_id, correction_id),
  FOREIGN KEY (tenant_id, case_id, source_version) REFERENCES submissions(tenant_id, case_id, version),
  FOREIGN KEY (tenant_id, specialist_id) REFERENCES principals(tenant_id, principal_id),
  FOREIGN KEY (tenant_id, reviewer_id) REFERENCES principals(tenant_id, principal_id)
);
CREATE UNIQUE INDEX one_active_correction ON corrections(tenant_id, case_id) WHERE state <> 'CLOSED';
CREATE INDEX corrections_by_case ON corrections(tenant_id, case_id, created_at DESC);

-- Staff view: projects only formally submitted versions; hides drafts, withdrawn cases,
-- and in-progress applicant edits during NEEDS_INFO / AWAITING_CONFIRMATION.
CREATE VIEW reviewer_submissions AS
SELECT a.tenant_id, a.reviewer_id, a.form_id, a.case_id,
       s.version, s.receipt_id, s.submitted_at,
       CASE WHEN c.status='AWAITING_CONFIRMATION' THEN 'NEEDS_INFO' ELSE c.status END AS review_status
FROM case_assignments AS a
JOIN tenants AS t ON t.tenant_id=a.tenant_id AND t.enabled=1
JOIN principals AS p ON p.tenant_id=a.tenant_id AND p.principal_id=a.reviewer_id AND p.disabled_at IS NULL
JOIN form_roles AS r ON r.tenant_id=a.tenant_id AND r.form_id=a.form_id
  AND r.principal_id=a.reviewer_id AND r.role='REVIEWER'
JOIN cases AS c ON c.tenant_id=a.tenant_id AND c.case_id=a.case_id
JOIN submissions AS s ON s.tenant_id=a.tenant_id AND s.case_id=a.case_id
WHERE c.status NOT IN ('DRAFT','WITHDRAWN')
  AND NOT EXISTS (SELECT 1 FROM corrections AS x
                  WHERE x.tenant_id=a.tenant_id AND x.case_id=a.case_id
                    AND x.state='ESCALATED' AND x.specialist_id<>a.reviewer_id);

CREATE TABLE agent_tasks (
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  context_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  applicant_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  task_state TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, task_id),
  FOREIGN KEY (tenant_id, grant_id, applicant_id, form_id)
    REFERENCES agent_grants(tenant_id, grant_id, applicant_id, form_id),
  FOREIGN KEY (tenant_id, case_id, applicant_id, form_id)
    REFERENCES cases(tenant_id, case_id, applicant_id, form_id)
);
CREATE INDEX task_history ON agent_tasks(tenant_id, grant_id, case_id, context_id, updated_at);

CREATE TABLE idempotency (
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('POST','PATCH')),
  path TEXT NOT NULL,
  idem_key TEXT NOT NULL CHECK (length(idem_key) BETWEEN 16 AND 128),
  request_ref TEXT NOT NULL,
  case_id TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at = created_at + 86400),
  PRIMARY KEY (tenant_id, actor_id, client_id, method, path, idem_key),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES principals(tenant_id, principal_id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES cases(tenant_id, case_id)
);
CREATE INDEX idem_expiry ON idempotency(expires_at);

CREATE TABLE audit_events (
  tenant_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('WEB','MCP','A2A','JOB')),
  action TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, event_id),
  FOREIGN KEY (tenant_id, case_id) REFERENCES cases(tenant_id, case_id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES principals(tenant_id, principal_id)
);
CREATE INDEX audit_case ON audit_events(tenant_id, case_id, version);

CREATE TABLE outbox (
  tenant_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  audience TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (state IN ('PENDING','LEASED','QUEUED','SENDING','SENT','DEAD')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at INTEGER NOT NULL,
  lease_id TEXT,
  lease_until INTEGER,
  CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
  CHECK ((state IN ('LEASED','SENDING')) = (lease_id IS NOT NULL AND lease_until IS NOT NULL)),
  PRIMARY KEY (tenant_id, event_id),
  UNIQUE (tenant_id, case_id, version, kind, audience),
  FOREIGN KEY (tenant_id, case_id) REFERENCES cases(tenant_id, case_id)
);
CREATE INDEX outbox_due ON outbox(state, next_attempt_at);
CREATE INDEX outbox_lease ON outbox(state, lease_until);
CREATE INDEX outbox_case ON outbox(tenant_id, case_id, version);
