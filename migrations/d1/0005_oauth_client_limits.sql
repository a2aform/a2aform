-- Migration 0005: Hardening for dynamic OAuth client registration (RFC 7591).
-- Adds fixed-window registration counters (per client IP and per organization) and
-- bookkeeping columns so unused registrations that never completed an authorization
-- can be expired by the scheduled cleanup. Stores no secrets and no raw IP addresses.

ALTER TABLE oauth_clients ADD COLUMN last_used_at INTEGER;
ALTER TABLE oauth_clients ADD COLUMN registered_ip_hash TEXT;

CREATE TABLE IF NOT EXISTS oauth_registration_limits (
  bucket_key TEXT PRIMARY KEY NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_registration_limits_window ON oauth_registration_limits(window_start);
