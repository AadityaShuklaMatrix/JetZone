import { afterEach, describe, expect, it } from 'vitest';
import {
  ACTIVE_GAME_CONFIG,
  DEFAULT_GAME_CONFIG,
  applyActiveGameConfig,
  getDerivedServerLimits,
  parseGameConfigOverrides,
  resetActiveGameConfig,
  resolveGameConfig,
} from '../src/gameConfig';
import { createParkedJet, setJetThrottleSpeed, stepJet, takeOffJet } from '../src/flightModel';
import { createGunState, stepGun } from '../src/weapons';
import {
  GameWorldCore,
  type ClientSocket,
  type PersistedWorldSnapshot,
  type UserAccount,
  type UserSession,
  type WorldPersistence,
} from '../server/gameWorld';
import type { NetJetState, NetTerritory, ServerMessage } from '../src/netProtocol';
import { snapToWorldHex } from '../src/hexGrid';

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
  const socket: ClientSocket = {
    id,
    send(payload: string) {
      messages.push(JSON.parse(payload) as ServerMessage);
    },
  };
  return { socket, messages };
}

afterEach(() => {
  resetActiveGameConfig();
});

describe('Centralized GameConfig & Cloudflare GAME_CONFIG_OVERRIDES', () => {
  it('merges partial JSON overrides cleanly while keeping all unspecified defaults', () => {
    const cfg = parseGameConfigOverrides(
      JSON.stringify({
        flight: { maxCruiseSpeedKmh: 15000, boostBonusKmh: 6000 },
        bots: { firstSpawnDelayMs: 2500, banditHp: 120 },
      })
    );
    expect(cfg.flight.maxCruiseSpeedKmh).toBe(15000);
    expect(cfg.flight.boostBonusKmh).toBe(6000);
    expect(cfg.flight.minCruiseSpeedKmh).toBe(DEFAULT_GAME_CONFIG.flight.minCruiseSpeedKmh);
    expect(cfg.bots.firstSpawnDelayMs).toBe(2500);
    expect(cfg.bots.banditHp).toBe(120);
    expect(cfg.weapons.bulletDamage).toBe(DEFAULT_GAME_CONFIG.weapons.bulletDamage);
  });

  it('safely ignores malformed JSON and rejects out-of-range/adversarial values', () => {
    const fromBadJson = parseGameConfigOverrides('{ not valid json !!!');
    expect(fromBadJson).toEqual(DEFAULT_GAME_CONFIG);

    const fromAdversarial = resolveGameConfig({
      flight: {
        minCruiseSpeedKmh: -500,
        maxCruiseSpeedKmh: Number.POSITIVE_INFINITY,
        boostDurationSec: 0,
      },
      weapons: {
        bulletDamage: -999,
        bulletMaxAmmo: 0,
      },
      bots: {
        firstSpawnDelayMs: -1,
        banditHp: 0,
      },
    });
    expect(fromAdversarial.flight.minCruiseSpeedKmh).toBe(DEFAULT_GAME_CONFIG.flight.minCruiseSpeedKmh);
    expect(fromAdversarial.flight.maxCruiseSpeedKmh).toBe(DEFAULT_GAME_CONFIG.flight.maxCruiseSpeedKmh);
    expect(fromAdversarial.flight.boostDurationSec).toBe(DEFAULT_GAME_CONFIG.flight.boostDurationSec);
    expect(fromAdversarial.weapons.bulletDamage).toBe(DEFAULT_GAME_CONFIG.weapons.bulletDamage);
    expect(fromAdversarial.weapons.bulletMaxAmmo).toBe(DEFAULT_GAME_CONFIG.weapons.bulletMaxAmmo);
    expect(fromAdversarial.bots.firstSpawnDelayMs).toBe(DEFAULT_GAME_CONFIG.bots.firstSpawnDelayMs);
    expect(fromAdversarial.bots.banditHp).toBe(DEFAULT_GAME_CONFIG.bots.banditHp);
  });

  it('enforces cross-field invariants (max >= min)', () => {
    const cfg = resolveGameConfig({
      flight: { minCruiseSpeedKmh: 5000, maxCruiseSpeedKmh: 2000 },
      bots: {
        respawnMinDelayMs: 60_000,
        respawnMaxDelayMs: 10_000,
        spawnMinDistKm: 30,
        spawnMaxDistKm: 10,
      },
    });
    expect(cfg.flight.maxCruiseSpeedKmh).toBe(5000);
    expect(cfg.bots.respawnMaxDelayMs).toBe(60_000);
    expect(cfg.bots.spawnMaxDistKm).toBe(30);
  });

  it('auto-scales server anti-cheat speed ceilings from overridden flight config', () => {
    const cfg = resolveGameConfig({
      flight: { maxCruiseSpeedKmh: 15000, boostBonusKmh: 5000 },
      weapons: { bulletMuzzleVelocityBonusKmh: 3000 },
    });
    const limits = getDerivedServerLimits(cfg);
    expect(limits.maxJetSpeedKmh).toBe(20200);
    expect(limits.bulletMaxSpeedKmh).toBe(23400);
  });

  it('GameWorldCore broadcasts active config on WELCOME and enforces overridden bot delay & HP', () => {
    const world = new GameWorldCore(createMemoryPersistence(), {
      flight: { maxCruiseSpeedKmh: 14000, boostBonusKmh: 6000 },
      bots: { firstSpawnDelayMs: 1500, banditHp: 95, banditSpeedKmh: 3100 },
    });

    const acc = world.createAccount({
      email: 'cfg@test.dev',
      callsign: 'CONFIG-1',
      passwordHash: null,
      authProvider: 'guest',
    });
    const sock = makeMockSocket('s1');
    world.handleConnect(acc.id, sock.socket);

    const welcome = sock.messages.find((m) => m.type === 'WELCOME');
    expect(welcome).toBeDefined();
    if (welcome?.type === 'WELCOME') {
      expect(welcome.config?.flight.maxCruiseSpeedKmh).toBe(14000);
      expect(welcome.config?.flight.boostBonusKmh).toBe(6000);
      expect(welcome.config?.bots.firstSpawnDelayMs).toBe(1500);
      expect(welcome.config?.bots.banditHp).toBe(95);
    }

    // Join on dry land so bot mission schedules with custom 1500ms delay
    const baseLat = 17.97;
    const baseLng = 79.59;
    const hex = snapToWorldHex(baseLat, baseLng);
    world.handleMessage(
      acc.id,
      JSON.stringify({
        type: 'JOIN',
        territory: {
          id: 't-cfg-1',
          ownerId: acc.id,
          ownerCallsign: acc.callsign,
          name: 'Test Base',
          centerLat: hex.centerLat,
          centerLng: hex.centerLng,
          areaKm2: hex.areaKm2,
          ring: hex.ring,
        },
        jets: [
          {
            id: `${acc.id}-j1`,
            ownerId: acc.id,
            ownerCallsign: acc.callsign,
            parentTerritoryId: 't-cfg-1',
            label: 'J1',
            lat: hex.centerLat,
            lng: hex.centerLng,
            headingDeg: 0,
            speedKmh: 0,
            turnRateDegPerSec: 0,
            flying: false,
            hp: 100,
            maxHp: 100,
            boostPhase: 'ready',
            boostTimerSec: 15,
            waypoint: null,
            timestampMs: Date.now(),
          },
        ],
      })
    );
    expect(sock.messages.find((m) => m.type === 'JOIN_REJECTED')).toBeUndefined();

    const now = Date.now();
    // Should NOT spawn at +1000ms (< 1500ms)
    world.step(now + 1000);
    expect(world.getActiveBotCount()).toBe(0);

    // Should spawn at +1600ms with overridden HP=95 and speed=3100
    world.step(now + 1600);
    expect(world.getActiveBotCount()).toBe(1);
    const botJetState = sock.messages.find(
      (m) => m.type === 'JET_STATE' && m.jet.ownerId.startsWith('bot:')
    );
    expect(botJetState).toBeDefined();
    if (botJetState?.type === 'JET_STATE') {
      expect(botJetState.jet.hp).toBe(95);
      expect(botJetState.jet.maxHp).toBe(95);
      expect(botJetState.jet.speedKmh).toBe(3100);
    }
  });

  it('client applyActiveGameConfig updates flight physics and weapons live in-place', () => {
    applyActiveGameConfig({
      flight: { maxCruiseSpeedKmh: 16000, boostBonusKmh: 5000 },
      weapons: { bulletMaxAmmo: 60, bulletMaxRangeKm: 25, bulletMuzzleVelocityBonusKmh: 4000 },
    });

    expect(ACTIVE_GAME_CONFIG.flight.maxCruiseSpeedKmh).toBe(16000);

    const jet = createParkedJet(17.97, 79.59, 0, 't1');
    takeOffJet(jet);
    setJetThrottleSpeed(jet, 16000);
    expect(jet.throttleSpeedKmh).toBe(16000);

    // Hold boost and step until speed approaches 16000 + 5000 = 21000 km/h
    for (let i = 0; i < 60; i++) {
      stepJet(jet, 0, 0.05, true);
    }
    expect(jet.speedKmh).toBeGreaterThan(20000);

    const gun = createGunState();
    expect(gun.maxAmmo).toBe(60);
    const bullet = stepGun(gun, jet, true, 0.016);
    expect(bullet).not.toBeNull();
    expect(bullet!.maxRangeKm).toBe(25);
    expect(bullet!.speedKmh).toBeGreaterThan(24000);
  });
});
