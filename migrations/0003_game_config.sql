-- JetZone Live Game Config Versions (Cloudflare D1)
-- Immutable append-only version history for zero-disconnect live config tuning and 1-click rollback.

CREATE TABLE IF NOT EXISTS game_config_versions (
  version INTEGER PRIMARY KEY AUTOINCREMENT,
  config_json TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT 'admin',
  created_at_ms INTEGER NOT NULL
);
