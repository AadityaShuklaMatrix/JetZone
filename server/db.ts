import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LatLng, SquareId } from '../shared/grid';
import { AutopilotMode, JetSnapshot, SquareSnapshot } from '../shared/protocol';
import { KinematicSegment } from '../shared/kinematics';

export interface PlayerRecord {
  id: string;
  callsign: string;
  callsignLower: string;
  pinHash: string | null;
  token: string;
  spawnOrigin: LatLng;
  mainJetId: string | null;
  respawnAvailableAtMs: number | null;
  friendlyPlayerIds: string[];
}

export class GameDatabase {
  private readonly db: DatabaseSync;

  constructor(filePath: string) {
    if (filePath !== ':memory:') {
      mkdirSync(dirname(filePath), { recursive: true });
    }
    this.db = new DatabaseSync(filePath);
    if (filePath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        callsign TEXT NOT NULL,
        callsign_lower TEXT NOT NULL UNIQUE,
        pin_hash TEXT,
        token TEXT NOT NULL UNIQUE,
        spawn_lat REAL NOT NULL,
        spawn_lng REAL NOT NULL,
        main_jet_id TEXT,
        respawn_available_at_ms INTEGER,
        friendly_player_ids_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS squares (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        owner_callsign TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS jets (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        owner_callsign TEXT NOT NULL,
        parent_square_id TEXT NOT NULL,
        pilot_level TEXT NOT NULL,
        flying INTEGER NOT NULL,
        landed_square_id TEXT,
        pit_stop_until_ms INTEGER,
        hp REAL NOT NULL,
        bullets INTEGER NOT NULL,
        missiles INTEGER NOT NULL,
        combat_until_ms INTEGER NOT NULL,
        autopilot_mode TEXT NOT NULL,
        segment_json TEXT NOT NULL
      );
    `);
  }

  private mapPlayerRow(row: Record<string, unknown> | undefined): PlayerRecord | null {
    if (!row) return null;
    return {
      id: String(row.id),
      callsign: String(row.callsign),
      callsignLower: String(row.callsign_lower),
      pinHash: row.pin_hash === null || row.pin_hash === undefined ? null : String(row.pin_hash),
      token: String(row.token),
      spawnOrigin: {
        lat: Number(row.spawn_lat),
        lng: Number(row.spawn_lng),
      },
      mainJetId: row.main_jet_id === null || row.main_jet_id === undefined ? null : String(row.main_jet_id),
      respawnAvailableAtMs:
        row.respawn_available_at_ms === null || row.respawn_available_at_ms === undefined
          ? null
          : Number(row.respawn_available_at_ms),
      friendlyPlayerIds: JSON.parse(String(row.friendly_player_ids_json)) as string[],
    };
  }

  getAllPlayers(): PlayerRecord[] {
    const rows = this.db.prepare('SELECT * FROM players').all();
    return rows.map(r => this.mapPlayerRow(r)!).filter(Boolean);
  }

  getPlayerByCallsign(callsign: string): PlayerRecord | null {
    const row = this.db
      .prepare('SELECT * FROM players WHERE callsign_lower = ?')
      .get(callsign.trim().toLowerCase());
    return this.mapPlayerRow(row);
  }

  getPlayerByToken(token: string): PlayerRecord | null {
    const row = this.db.prepare('SELECT * FROM players WHERE token = ?').get(token);
    return this.mapPlayerRow(row);
  }

  createPlayer(player: PlayerRecord): void {
    this.db
      .prepare(
        `INSERT INTO players (
          id, callsign, callsign_lower, pin_hash, token,
          spawn_lat, spawn_lng, main_jet_id, respawn_available_at_ms, friendly_player_ids_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        player.id,
        player.callsign,
        player.callsignLower,
        player.pinHash,
        player.token,
        player.spawnOrigin.lat,
        player.spawnOrigin.lng,
        player.mainJetId,
        player.respawnAvailableAtMs,
        JSON.stringify(player.friendlyPlayerIds)
      );
  }

  updatePlayer(player: PlayerRecord): void {
    this.db
      .prepare(
        `UPDATE players SET
          callsign = ?,
          callsign_lower = ?,
          pin_hash = ?,
          token = ?,
          spawn_lat = ?,
          spawn_lng = ?,
          main_jet_id = ?,
          respawn_available_at_ms = ?,
          friendly_player_ids_json = ?
        WHERE id = ?`
      )
      .run(
        player.callsign,
        player.callsignLower,
        player.pinHash,
        player.token,
        player.spawnOrigin.lat,
        player.spawnOrigin.lng,
        player.mainJetId,
        player.respawnAvailableAtMs,
        JSON.stringify(player.friendlyPlayerIds),
        player.id
      );
  }

  getAllSquares(): SquareSnapshot[] {
    const rows = this.db.prepare('SELECT * FROM squares').all();
    return rows.map(r => ({
      id: String(r.id) as SquareId,
      ownerId: String(r.owner_id),
      ownerCallsign: String(r.owner_callsign),
    }));
  }

  upsertSquare(square: SquareSnapshot): void {
    this.db
      .prepare(
        `INSERT INTO squares (id, owner_id, owner_callsign) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET owner_id = excluded.owner_id, owner_callsign = excluded.owner_callsign`
      )
      .run(square.id, square.ownerId, square.ownerCallsign);
  }

  getAllJets(): JetSnapshot[] {
    const rows = this.db.prepare('SELECT * FROM jets').all();
    return rows.map(r => ({
      id: String(r.id),
      ownerId: String(r.owner_id),
      ownerCallsign: String(r.owner_callsign),
      parentSquareId: String(r.parent_square_id) as SquareId,
      pilotLevel: 'Recruit',
      flying: Number(r.flying) === 1,
      landedSquareId:
        r.landed_square_id === null || r.landed_square_id === undefined
          ? null
          : (String(r.landed_square_id) as SquareId),
      pitStopUntilMs:
        r.pit_stop_until_ms === null || r.pit_stop_until_ms === undefined
          ? null
          : Number(r.pit_stop_until_ms),
      hp: Number(r.hp),
      bullets: Number(r.bullets),
      missiles: Number(r.missiles),
      combatUntilMs: Number(r.combat_until_ms),
      autopilotMode: String(r.autopilot_mode) as AutopilotMode,
      segment: JSON.parse(String(r.segment_json)) as KinematicSegment,
    }));
  }

  upsertJet(jet: JetSnapshot): void {
    this.db
      .prepare(
        `INSERT INTO jets (
          id, owner_id, owner_callsign, parent_square_id, pilot_level,
          flying, landed_square_id, pit_stop_until_ms, hp, bullets, missiles,
          combat_until_ms, autopilot_mode, segment_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          owner_id = excluded.owner_id,
          owner_callsign = excluded.owner_callsign,
          parent_square_id = excluded.parent_square_id,
          pilot_level = excluded.pilot_level,
          flying = excluded.flying,
          landed_square_id = excluded.landed_square_id,
          pit_stop_until_ms = excluded.pit_stop_until_ms,
          hp = excluded.hp,
          bullets = excluded.bullets,
          missiles = excluded.missiles,
          combat_until_ms = excluded.combat_until_ms,
          autopilot_mode = excluded.autopilot_mode,
          segment_json = excluded.segment_json`
      )
      .run(
        jet.id,
        jet.ownerId,
        jet.ownerCallsign,
        jet.parentSquareId,
        jet.pilotLevel,
        jet.flying ? 1 : 0,
        jet.landedSquareId,
        jet.pitStopUntilMs,
        jet.hp,
        jet.bullets,
        jet.missiles,
        jet.combatUntilMs,
        jet.autopilotMode,
        JSON.stringify(jet.segment)
      );
  }

  deleteJet(id: string): void {
    this.db.prepare('DELETE FROM jets WHERE id = ?').run(id);
  }

  saveWorldSnapshot(players: PlayerRecord[], squares: SquareSnapshot[], jets: JetSnapshot[]): void {
    this.db.exec('BEGIN TRANSACTION;');
    try {
      for (const p of players) this.updatePlayer(p);
      for (const s of squares) this.upsertSquare(s);
      for (const j of jets) this.upsertJet(j);
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}
