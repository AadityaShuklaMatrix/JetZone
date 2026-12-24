-- JetZone Aircraft & Livery Loadout Persistence (Cloudflare D1)
-- Migration 0002: add active_aircraft_id and active_skin_id columns to users.

ALTER TABLE users ADD COLUMN active_aircraft_id TEXT NOT NULL DEFAULT 'apex-strike';
ALTER TABLE users ADD COLUMN active_skin_id TEXT NOT NULL DEFAULT 'tactical-blue';
