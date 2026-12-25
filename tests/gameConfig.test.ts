import { afterEach, describe, expect, it } from 'vitest';
import {
  ACTIVE_GAME_CONFIG,
  DEFAULT_GAME_CONFIG,
  applyActiveGameConfig,
  resetActiveGameConfig,
} from '../src/gameConfig';
import {
  DEFAULT_SERVER_GAME_CONFIG,
  getDerivedServerLimits,
  parseServerGameConfigOverrides,
  resolveServerGameConfig,
  toClientGameConfig,
} from '../server/serverGameConfig';
import { createParkedJet, setJetThrottleSpeed, stepJet, takeOffJet } from '../src/flightModel';
import { createGunState, stepGun } from '../src/weapons';
import {
  GameWorldCore,
  segmentIntersectsJetHitbox,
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

describe('Centralized GameConfig, Privacy Split & Cloudflare GAME_CONFIG_OVERRIDES', () => {
  it('merges partial JSON overrides cleanly while keeping all unspecified defaults', () => {
    const cfg = parseServerGameConfigOverrides(
      JSON.stringify({
        flight: { maxCruiseSpeedKmh: 15000, boostBonusKmh: 6000 },
        bots: { firstSpawnDelayMs: 2500, banditHp: 120 },
      })
    );
    expect(cfg.flight.maxCruiseSpeedKmh).toBe(15000);
    expect(cfg.flight.boostBonusKmh).toBe(6000);
    expect(cfg.flight.minCruiseSpeedKmh).toBe(DEFAULT_SERVER_GAME_CONFIG.flight.minCruiseSpeedKmh);
    expect(cfg.bots.firstSpawnDelayMs).toBe(2500);
    expect(cfg.bots.banditHp).toBe(120);
    expect(cfg.weapons.bulletDamage).toBe(DEFAULT_SERVER_GAME_CONFIG.weapons.bulletDamage);
  });

  it('safely ignores malformed JSON and rejects out-of-range/adversarial values', () => {
    const fromBadJson = parseServerGameConfigOverrides('{ not valid json !!!');
    expect(fromBadJson).toEqual(DEFAULT_SERVER_GAME_CONFIG);

    const fromAdversarial = resolveServerGameConfig({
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
    expect(fromAdversarial.flight.minCruiseSpeedKmh).toBe(DEFAULT_SERVER_GAME_CONFIG.flight.minCruiseSpeedKmh);
    expect(fromAdversarial.flight.maxCruiseSpeedKmh).toBe(DEFAULT_SERVER_GAME_CONFIG.flight.maxCruiseSpeedKmh);
    expect(fromAdversarial.flight.boostDurationSec).toBe(DEFAULT_SERVER_GAME_CONFIG.flight.boostDurationSec);
    expect(fromAdversarial.weapons.bulletDamage).toBe(DEFAULT_SERVER_GAME_CONFIG.weapons.bulletDamage);
    expect(fromAdversarial.weapons.bulletMaxAmmo).toBe(DEFAULT_SERVER_GAME_CONFIG.weapons.bulletMaxAmmo);
    expect(fromAdversarial.bots.firstSpawnDelayMs).toBe(DEFAULT_SERVER_GAME_CONFIG.bots.firstSpawnDelayMs);
    expect(fromAdversarial.bots.banditHp).toBe(DEFAULT_SERVER_GAME_CONFIG.bots.banditHp);
  });

  it('enforces cross-field invariants (max >= min)', () => {
    const cfg = resolveServerGameConfig({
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
    const cfg = resolveServerGameConfig({
      flight: { maxCruiseSpeedKmh: 15000, boostBonusKmh: 5000 },
      weapons: { bulletMuzzleVelocityBonusKmh: 3000 },
    });
    const limits = getDerivedServerLimits(cfg);
    expect(limits.maxJetSpeedKmh).toBe(20200);
    expect(limits.bulletMaxSpeedKmh).toBe(23400);
  });

  it('strictly keeps server-only secrets out of client DEFAULT_GAME_CONFIG and toClientGameConfig()', () => {
    const clientDefaults = DEFAULT_GAME_CONFIG as unknown as Record<string, Record<string, unknown>>;
    expect(clientDefaults.bots).toBeUndefined();
    expect(clientDefaults.server).toBeUndefined();
    expect(clientDefaults.weapons.bulletDamage).toBeUndefined();
    expect(clientDefaults.weapons.bulletMinFireIntervalMs).toBeUndefined();
    expect(clientDefaults.weapons.jetHitboxLengthKm).toBeUndefined();
    expect(clientDefaults.weapons.jetHitboxWidthKm).toBeUndefined();
    expect(clientDefaults.fleet.disconnectGraceMs).toBeUndefined();
    expect(clientDefaults.fleet.guestIdleTtlMs).toBeUndefined();
    expect(clientDefaults.map.territoryMinSeparationKm).toBeUndefined();

    const sanitized = toClientGameConfig(
      resolveServerGameConfig({
        flight: { maxCruiseSpeedKmh: 13000 },
        weapons: { bulletDamage: 25, jetHitboxLengthKm: 2.0 },
        bots: { firstSpawnDelayMs: 1234, banditHp: 250 },
        server: { wsRateBurst: 99 },
      })
    ) as unknown as Record<string, Record<string, unknown>>;

    expect(sanitized.flight.maxCruiseSpeedKmh).toBe(13000);
    expect(sanitized.bots).toBeUndefined();
    expect(sanitized.server).toBeUndefined();
    expect(sanitized.weapons.bulletDamage).toBeUndefined();
    expect(sanitized.weapons.bulletMinFireIntervalMs).toBeUndefined();
    expect(sanitized.weapons.jetHitboxLengthKm).toBeUndefined();
    expect(sanitized.weapons.jetHitboxWidthKm).toBeUndefined();
    expect(sanitized.fleet.disconnectGraceMs).toBeUndefined();
    expect(sanitized.map.territoryMinSeparationKm).toBeUndefined();
  });

  it('GameWorldCore sends only client-safe config on WELCOME while enforcing private bot delay & HP server-side', () => {
    const world = new GameWorldCore(createMemoryPersistence(), {
      flight: { maxCruiseSpeedKmh: 14000, boostBonusKmh: 6000 },
      bots: { firstSpawnDelayMs: 1500, banditHp: 95, banditSpeedKmh: 3100 },
      weapons: { bulletDamage: 12 },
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
      // Verify private server/bot/combat fields are NEVER leaked in WELCOME
      const rawCfg = welcome.config as unknown as Record<string, Record<string, unknown>>;
      expect(rawCfg.bots).toBeUndefined();
      expect(rawCfg.server).toBeUndefined();
      expect(rawCfg.weapons.bulletDamage).toBeUndefined();
      expect(rawCfg.weapons.jetHitboxLengthKm).toBeUndefined();
      expect(rawCfg.fleet.disconnectGraceMs).toBeUndefined();
    }

    // Join on dry land so bot mission schedules with private 1500ms delay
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

  it('registers bullet hits anywhere across the oriented middle 75% of the aircraft and rejects outer tips', () => {
    const jetLat = 18.0;
    const jetLng = 79.5;
    const halfLen = DEFAULT_SERVER_GAME_CONFIG.weapons.jetHitboxLengthKm * 0.5; // 0.63 km
    const halfWid = DEFAULT_SERVER_GAME_CONFIG.weapons.jetHitboxWidthKm * 0.5; // 0.60 km
    const cosLat = Math.cos((jetLat * Math.PI) / 180);
    const kmToLat = (km: number) => km / 111.32;
    const kmToLng = (km: number) => km / (111.32 * cosLat);

    // 1. Wing strike at 0.50 km east of center (heading North = 0 deg) -> HIT (old 0.25 km circle missed this)
    const wingHit = segmentIntersectsJetHitbox(
      jetLat,
      jetLng,
      0,
      halfLen,
      halfWid,
      jetLat - kmToLat(1.5),
      jetLng + kmToLng(0.5),
      jetLat + kmToLat(1.5),
      jetLng + kmToLng(0.5)
    );
    expect(wingHit.hit).toBe(true);

    // 2. Fuselage strike at 0.55 km forward of center (bullet crossing West->East) -> HIT
    const fuselageHit = segmentIntersectsJetHitbox(
      jetLat,
      jetLng,
      0,
      halfLen,
      halfWid,
      jetLat + kmToLat(0.55),
      jetLng - kmToLng(1.5),
      jetLat + kmToLat(0.55),
      jetLng + kmToLng(1.5)
    );
    expect(fuselageHit.hit).toBe(true);

    // 3. Outer wingtip miss at 0.72 km east (outside 0.60 km middle-75% half-width) -> MISS
    const wingtipMiss = segmentIntersectsJetHitbox(
      jetLat,
      jetLng,
      0,
      halfLen,
      halfWid,
      jetLat - kmToLat(1.5),
      jetLng + kmToLng(0.72),
      jetLat + kmToLat(1.5),
      jetLng + kmToLng(0.72)
    );
    expect(wingtipMiss.hit).toBe(false);

    // 4. Rotated heading (90 deg = facing East): 0.61 km East is inside fuselage (0.63), 0.61 km North is outside wingspan (0.60)
    const eastNoseHit = segmentIntersectsJetHitbox(
      jetLat,
      jetLng,
      90,
      halfLen,
      halfWid,
      jetLat - kmToLat(1.0),
      jetLng + kmToLng(0.61),
      jetLat + kmToLat(1.0),
      jetLng + kmToLng(0.61)
    );
    expect(eastNoseHit.hit).toBe(true);

    const northWingMiss = segmentIntersectsJetHitbox(
      jetLat,
      jetLng,
      90,
      halfLen,
      halfWid,
      jetLat + kmToLat(0.61),
      jetLng - kmToLng(1.0),
      jetLat + kmToLat(0.61),
      jetLng + kmToLng(1.0)
    );
    expect(northWingMiss.hit).toBe(false);

    // 5. High-speed bullet sweep (anti-tunneling): jumps from -2 km to +2 km in one tick -> HIT with exact entry fraction
    const fastSweep = segmentIntersectsJetHitbox(
      jetLat,
      jetLng,
      0,
      halfLen,
      halfWid,
      jetLat - kmToLat(2.0),
      jetLng,
      jetLat + kmToLat(2.0),
      jetLng
    );
    expect(fastSweep.hit).toBe(true);
    expect(fastSweep.tHit).toBeGreaterThan(0.3);
    expect(fastSweep.tHit).toBeLessThan(0.4);
  });
});
