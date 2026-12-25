import {
  parseStoredConfigJson,
  type ConfigStore,
  type StoredGameConfigSummary,
  type StoredGameConfigVersion,
} from '../server/configStore';
import type { ServerGameConfig } from '../server/serverGameConfig';

interface D1ConfigRow {
  version: number;
  config_json: string;
  note: string;
  updated_by: string;
  created_at_ms: number;
}

interface D1ConfigSummaryRow {
  version: number;
  note: string;
  updated_by: string;
  created_at_ms: number;
}

export class D1ConfigStore implements ConfigStore {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  public async getLatest(): Promise<StoredGameConfigVersion | null> {
    const row = await this.db
      .prepare(
        'SELECT version, config_json, note, updated_by, created_at_ms FROM game_config_versions ORDER BY version DESC LIMIT 1'
      )
      .first<D1ConfigRow>();
    if (!row) return null;
    return {
      version: row.version,
      config: parseStoredConfigJson(row.config_json),
      note: row.note,
      updatedBy: row.updated_by,
      createdAtMs: row.created_at_ms,
    };
  }

  public async saveVersion(
    config: ServerGameConfig,
    note: string,
    updatedBy: string
  ): Promise<StoredGameConfigVersion> {
    const cleanNote = note.trim().slice(0, 140);
    const cleanActor = updatedBy.trim().slice(0, 40) || 'admin';
    const createdAtMs = Date.now();
    const configJson = JSON.stringify(config);

    const row = await this.db
      .prepare(
        `INSERT INTO game_config_versions (config_json, note, updated_by, created_at_ms)
         VALUES (?, ?, ?, ?)
         RETURNING version, config_json, note, updated_by, created_at_ms`
      )
      .bind(configJson, cleanNote, cleanActor, createdAtMs)
      .first<D1ConfigRow>();

    if (!row) {
      throw new Error('Failed to insert game_config_versions row');
    }

    return {
      version: row.version,
      config: parseStoredConfigJson(row.config_json),
      note: row.note,
      updatedBy: row.updated_by,
      createdAtMs: row.created_at_ms,
    };
  }

  public async getVersion(version: number): Promise<StoredGameConfigVersion | null> {
    const row = await this.db
      .prepare(
        'SELECT version, config_json, note, updated_by, created_at_ms FROM game_config_versions WHERE version = ? LIMIT 1'
      )
      .bind(version)
      .first<D1ConfigRow>();
    if (!row) return null;
    return {
      version: row.version,
      config: parseStoredConfigJson(row.config_json),
      note: row.note,
      updatedBy: row.updated_by,
      createdAtMs: row.created_at_ms,
    };
  }

  public async listHistory(limit = 20): Promise<StoredGameConfigSummary[]> {
    const clamped = Math.max(1, Math.min(50, Math.floor(limit)));
    const result = await this.db
      .prepare(
        'SELECT version, note, updated_by, created_at_ms FROM game_config_versions ORDER BY version DESC LIMIT ?'
      )
      .bind(clamped)
      .all<D1ConfigSummaryRow>();
    return (result.results ?? []).map((r) => ({
      version: r.version,
      note: r.note,
      updatedBy: r.updated_by,
      createdAtMs: r.created_at_ms,
    }));
  }
}
