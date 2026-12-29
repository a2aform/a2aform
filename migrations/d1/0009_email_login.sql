-- Opt-in public sign-in. Timestamps are Unix milliseconds, as in sessions.
-- Only a verified address is retained. No lookup against tenant policy or staff records.
CREATE TABLE verified_emails (
  tenant_id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  email TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email = lower(email)),
  locale TEXT NOT NULL CHECK (locale IN ('zh-CN','en','ja','es')),
  verified_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, principal_id),
  UNIQUE (tenant_id, email),
  FOREIGN KEY (tenant_id, principal_id) REFERENCES principals(tenant_id, principal_id)
);

-- A new message invalidates any earlier challenge for this tenant and address.
CREATE TABLE email_login_challenges (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  mailbox_hash TEXT NOT NULL,
  challenge_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > issued_at AND expires_at <= issued_at + 600000),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  used_at INTEGER,
  PRIMARY KEY (tenant_id, mailbox_hash)
);
CREATE INDEX email_login_expiry ON email_login_challenges (expires_at);

-- Shared deployment budgets and IP/mailbox budgets. Only keyed digests appear here.
CREATE TABLE email_login_limits (
  bucket TEXT PRIMARY KEY NOT NULL,
  until_ms INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);
CREATE INDEX email_login_limits_expiry ON email_login_limits (until_ms);
