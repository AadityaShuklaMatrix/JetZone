-- JetZone Unified Global Account Database (Cloudflare D1)
-- Migration 0001: users, sessions, and admin_audit_log with O(log N) indexes for 100k+ players.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  callsign TEXT NOT NULL,
  password_hash TEXT,
  google_sub TEXT,
  auth_provider TEXT NOT NULL CHECK (auth_provider IN ('email', 'google', 'guest')),
  next_jet_seq INTEGER NOT NULL DEFAULT 2,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'muted', 'suspended', 'banned')),
  status_reason TEXT,
  status_until_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub
  ON users (google_sub)
  WHERE google_sub IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_callsign
  ON users (callsign);

CREATE INDEX IF NOT EXISTS idx_users_provider_last_seen
  ON users (auth_provider, last_seen_ms);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id
  ON sessions (user_id);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at
  ON sessions (expires_at_ms);

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  target_user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  reason TEXT NOT NULL,
  ip TEXT,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_created
  ON admin_audit_log (created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_target
  ON admin_audit_log (target_user_id, created_at_ms DESC);
