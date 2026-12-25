import { afterEach, describe, expect, it } from 'vitest';
import {
  handleAdminConfigRequest,
  resetAdminAuthRateLimitForTests,
} from '../server/adminConfig';
import { MemoryConfigStore } from '../server/configStore';
import { D1ConfigStore } from '../worker/d1ConfigStore';
import { DEFAULT_SERVER_GAME_CONFIG } from '../server/serverGameConfig';
import {
  GameWorldCore,
  type ClientSocket,
  type PersistedWorldSnapshot,
  type UserAccount,
  type UserSession,
  type WorldPersistence,
} from '../server/gameWorld';
import type { NetJetState, NetTerritory, ServerMessage } from '../src/netProtocol';

function createMemoryPersistence(): WorldPersistence {
  const accounts = new Map<string, UserAccount>();
  const sessions = new Map<string, UserSession>();
  const territories = new Map<string, NetTerritory>();
  const jets = new Map<string, NetJetState>();
  return {
    loadAll: (): PersistedWorldSnapshot => ({
      accounts: Array.from(accounts.values()),
      sessions: Array.from(sessions.values()),
      territories: Array.from(territories.values()),
      jets: Array.from(jets.values()),
    }),
    saveAccount: (a) => void accounts.set(a.id, { ...a }),
    deleteAccount: (id) => void accounts.delete(id),
    saveSession: (s) => void sessions.set(s.tokenHash, { ...s }),
    deleteSession: (h) => void sessions.delete(h),
    deleteSessionsForUser: (uid) => {
      for (const [k, v] of sessions) if (v.userId === uid) sessions.delete(k);
    },
    saveTerritory: (t) => void territories.set(t.id, { ...t }),
    deleteTerritory: (id) => void territories.delete(id),
    saveJet: (j) => void jets.set(j.id, { ...j }),
    deleteJet: (id) => void jets.delete(id),
  };
}

function makeMockSocket(id: string) {
  const messages: ServerMessage[] = [];
  let closed = false;
  const socket: ClientSocket = {
    id,
    send(payload: string) {
      messages.push(JSON.parse(payload) as ServerMessage);
    },
    close() {
      closed = true;
    },
  };
  return {
    socket,
    messages,
    isClosed: () => closed,
  };
}

afterEach(() => {
  resetAdminAuthRateLimitForTests();
});

describe('D1 Live Config & Zero-Disconnect Admin Hot-Reload', () => {
  it('fails closed (503) when ADMIN_TOKEN is not configured', async () => {
    const store = new MemoryConfigStore();
    const req = new Request('https://jetzone.fun/api/admin/config', {
      method: 'GET',
      headers: { Authorization: 'Bearer anything' },
    });
    const res = await handleAdminConfigRequest(req, store, {}, { onConfigApplied: () => {} });
    expect(res.status).toBe(503);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
  });

  it('rejects missing/wrong Bearer tokens (401) and rate-limits brute force (429)', async () => {
    const store = new MemoryConfigStore();
    const env = { ADMIN_TOKEN: 'super-secret-admin-token-99' };

    for (let i = 0; i < 10; i++) {
      const res = await handleAdminConfigRequest(
        new Request('https://jetzone.fun/api/admin/config', {
          method: 'GET',
          headers: {
            Authorization: `Bearer wrong-guess-${i}`,
            'cf-connecting-ip': '203.0.113.42',
          },
        }),
        store,
        env,
        { onConfigApplied: () => {} }
      );
      expect(res.status).toBe(401);
    }

    // 11th attempt even with valid token is blocked with 429
    const blocked = await handleAdminConfigRequest(
      new Request('https://jetzone.fun/api/admin/config', {
        method: 'GET',
        headers: {
          Authorization: 'Bearer super-secret-admin-token-99',
          'cf-connecting-ip': '203.0.113.42',
        },
      }),
      store,
      env,
      { onConfigApplied: () => {} }
    );
    expect(blocked.status).toBe(429);
  });

  it('rejects cross-origin PUT/POST admin mutations with 403', async () => {
    const store = new MemoryConfigStore();
    const env = { ADMIN_TOKEN: 'secret-token', APP_ORIGIN: 'https://jetzone.fun' };

    const res = await handleAdminConfigRequest(
      new Request('https://jetzone.fun/api/admin/config', {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer secret-token',
          Origin: 'https://evil-site.example',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ config: { flight: { maxCruiseSpeedKmh: 9999 } } }),
      }),
      store,
      env,
      { onConfigApplied: () => {} }
    );
    expect(res.status).toBe(403);
  });

  it('hot-reloads connected mid-game players with zero disconnect and strips private server fields from CONFIG_UPDATE', async () => {
    const store = new MemoryConfigStore();
    const world = new GameWorldCore(createMemoryPersistence());
    const acc = world.createAccount({
      email: 'live@test.dev',
      callsign: 'LIVE-1',
      passwordHash: null,
      authProvider: 'guest',
    });
    const sock = makeMockSocket('s-live');
    world.handleConnect(acc.id, sock.socket);

    const env = { ADMIN_TOKEN: 'secret-token', APP_ORIGIN: 'https://jetzone.fun' };
    const putRes = await handleAdminConfigRequest(
      new Request('https://jetzone.fun/api/admin/config', {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer secret-token',
          Origin: 'https://jetzone.fun',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          note: 'Supersonic weekend',
          config: {
            flight: { maxCruiseSpeedKmh: 15000, boostBonusKmh: 5000 },
            bots: { banditHp: 135, firstSpawnDelayMs: 3000 },
            weapons: { bulletDamage: 14 },
          },
        }),
      }),
      store,
      env,
      {
        onConfigApplied: (config, version) => {
          world.updateConfig(config, version);
        },
      }
    );

    expect(putRes.status).toBe(200);
    const body = (await putRes.json()) as {
      version: number;
      limits: { maxJetSpeedKmh: number };
      history: Array<{ version: number; note: string }>;
    };
    expect(body.version).toBe(1);
    expect(body.limits.maxJetSpeedKmh).toBe(20200);
    expect(body.history).toHaveLength(1);
    expect(body.history[0].note).toBe('Supersonic weekend');

    // Socket stayed connected (0ms disconnect)
    expect(sock.isClosed()).toBe(false);
    expect(world.getConfig().bots.banditHp).toBe(135);
    expect(world.getConfig().weapons.bulletDamage).toBe(14);
    expect(world.getConfigVersion()).toBe(1);

    // Mid-game player received CONFIG_UPDATE with client-safe fields ONLY
    const updateMsg = sock.messages.find((m) => m.type === 'CONFIG_UPDATE');
    expect(updateMsg).toBeDefined();
    if (updateMsg?.type === 'CONFIG_UPDATE') {
      expect(updateMsg.version).toBe(1);
      expect(updateMsg.config.flight.maxCruiseSpeedKmh).toBe(15000);
      expect(updateMsg.config.flight.boostBonusKmh).toBe(5000);
      const raw = updateMsg.config as unknown as Record<string, Record<string, unknown>>;
      expect(raw.bots).toBeUndefined();
      expect(raw.server).toBeUndefined();
      expect(raw.weapons.bulletDamage).toBeUndefined();
      expect(raw.weapons.jetHitboxLengthKm).toBeUndefined();
      expect(raw.fleet.disconnectGraceMs).toBeUndefined();
    }
  });

  it('supports version history, 1-click rollback, and reset to defaults', async () => {
    const store = new MemoryConfigStore();
    const world = new GameWorldCore(createMemoryPersistence());
    const env = { ADMIN_TOKEN: 'secret-token', APP_ORIGIN: 'https://jetzone.fun' };
    const cb = {
      onConfigApplied: (config: typeof DEFAULT_SERVER_GAME_CONFIG, version: number) => {
        world.updateConfig(config, version);
      },
    };

    // v1: 14000 km/h
    await handleAdminConfigRequest(
      new Request('https://jetzone.fun/api/admin/config', {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer secret-token',
          Origin: 'https://jetzone.fun',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ config: { flight: { maxCruiseSpeedKmh: 14000 } }, note: 'v1 fast' }),
      }),
      store,
      env,
      cb
    );

    // v2: 6000 km/h
    await handleAdminConfigRequest(
      new Request('https://jetzone.fun/api/admin/config', {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer secret-token',
          Origin: 'https://jetzone.fun',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ config: { flight: { maxCruiseSpeedKmh: 6000 } }, note: 'v2 slow' }),
      }),
      store,
      env,
      cb
    );
    expect(world.getConfig().flight.maxCruiseSpeedKmh).toBe(6000);

    // Rollback to v1 -> creates immutable v3 with 14000 km/h
    const rbRes = await handleAdminConfigRequest(
      new Request('https://jetzone.fun/api/admin/config/rollback', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer secret-token',
          Origin: 'https://jetzone.fun',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ version: 1 }),
      }),
      store,
      env,
      cb
    );
    expect(rbRes.status).toBe(200);
    expect(world.getConfigVersion()).toBe(3);
    expect(world.getConfig().flight.maxCruiseSpeedKmh).toBe(14000);

    // Reset to defaults -> creates v4 with code defaults
    const resetRes = await handleAdminConfigRequest(
      new Request('https://jetzone.fun/api/admin/config/rollback', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer secret-token',
          Origin: 'https://jetzone.fun',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ resetDefaults: true }),
      }),
      store,
      env,
      cb
    );
    expect(resetRes.status).toBe(200);
    expect(world.getConfigVersion()).toBe(4);
    expect(world.getConfig().flight.maxCruiseSpeedKmh).toBe(
      DEFAULT_SERVER_GAME_CONFIG.flight.maxCruiseSpeedKmh
    );
  });

  it('D1ConfigStore persists, reads latest, fetches by version, and lists bounded history', async () => {
    const rows: Array<{
      version: number;
      config_json: string;
      note: string;
      updated_by: string;
      created_at_ms: number;
    }> = [];

    const mockDb = {
      prepare(sql: string) {
        let params: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) {
            params = args;
            return stmt;
          },
          async first() {
            if (sql.includes('INSERT INTO game_config_versions')) {
              const row = {
                version: rows.length + 1,
                config_json: String(params[0]),
                note: String(params[1]),
                updated_by: String(params[2]),
                created_at_ms: Number(params[3]),
              };
              rows.push(row);
              return row;
            }
            if (sql.includes('WHERE version = ?')) {
              return rows.find((r) => r.version === Number(params[0])) ?? null;
            }
            if (sql.includes('ORDER BY version DESC LIMIT 1')) {
              return rows.length > 0 ? rows[rows.length - 1] : null;
            }
            return null;
          },
          async all() {
            const limit = Number(params[0] ?? 20);
            return { results: rows.slice(-limit).reverse() };
          },
        };
        return stmt;
      },
    } as unknown as D1Database;

    const d1Store = new D1ConfigStore(mockDb);
    expect(await d1Store.getLatest()).toBeNull();

    const v1 = await d1Store.saveVersion(
      {
        ...DEFAULT_SERVER_GAME_CONFIG,
        flight: { ...DEFAULT_SERVER_GAME_CONFIG.flight, maxCruiseSpeedKmh: 11000 },
      },
      'Initial tune',
      'admin'
    );
    expect(v1.version).toBe(1);
    expect((await d1Store.getLatest())?.config.flight.maxCruiseSpeedKmh).toBe(11000);
    expect((await d1Store.getVersion(1))?.note).toBe('Initial tune');
    expect((await d1Store.listHistory(10)).length).toBe(1);
  });
});
