import {
  DEFAULT_SERVER_GAME_CONFIG,
  cloneServerGameConfig,
  resolveServerGameConfig,
  type PartialServerGameConfig,
  type ServerGameConfig,
} from './serverGameConfig';

export interface StoredGameConfigVersion {
  version: number;
  config: ServerGameConfig;
  note: string;
  updatedBy: string;
  createdAtMs: number;
}

export interface StoredGameConfigSummary {
  version: number;
  note: string;
  updatedBy: string;
  createdAtMs: number;
}

export interface ConfigStore {
  getLatest(): Promise<StoredGameConfigVersion | null>;
  saveVersion(
    config: ServerGameConfig,
    note: string,
    updatedBy: string
  ): Promise<StoredGameConfigVersion>;
  getVersion(version: number): Promise<StoredGameConfigVersion | null>;
  listHistory(limit?: number): Promise<StoredGameConfigSummary[]>;
}

export function parseStoredConfigJson(rawJson: string): ServerGameConfig {
  try {
    const parsed = JSON.parse(rawJson) as PartialServerGameConfig;
    return resolveServerGameConfig(parsed);
  } catch {
    return cloneServerGameConfig(DEFAULT_SERVER_GAME_CONFIG);
  }
}

export class MemoryConfigStore implements ConfigStore {
  private versions: StoredGameConfigVersion[] = [];

  public async getLatest(): Promise<StoredGameConfigVersion | null> {
    if (this.versions.length === 0) return null;
    const latest = this.versions[this.versions.length - 1];
    return { ...latest, config: cloneServerGameConfig(latest.config) };
  }

  public async saveVersion(
    config: ServerGameConfig,
    note: string,
    updatedBy: string
  ): Promise<StoredGameConfigVersion> {
    const next: StoredGameConfigVersion = {
      version: this.versions.length + 1,
      config: cloneServerGameConfig(config),
      note: note.slice(0, 140),
      updatedBy: updatedBy.slice(0, 40) || 'admin',
      createdAtMs: Date.now(),
    };
    this.versions.push(next);
    return { ...next, config: cloneServerGameConfig(next.config) };
  }

  public async getVersion(version: number): Promise<StoredGameConfigVersion | null> {
    const found = this.versions.find((v) => v.version === version);
    if (!found) return null;
    return { ...found, config: cloneServerGameConfig(found.config) };
  }

  public async listHistory(limit = 20): Promise<StoredGameConfigSummary[]> {
    const clamped = Math.max(1, Math.min(50, Math.floor(limit)));
    return this.versions
      .slice(-clamped)
      .reverse()
      .map(({ version, note, updatedBy, createdAtMs }) => ({
        version,
        note,
        updatedBy,
        createdAtMs,
      }));
  }
}
