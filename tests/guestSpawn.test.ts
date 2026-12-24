import { describe, expect, it } from 'vitest';
import { snapToWorldHex } from '../src/hexGrid';
import {
  GameWorldCore,
  TERRITORY_MIN_SEPARATION_KM,
  type ClientSocket,
  type PersistedWorldSnapshot,
  type UserAccount,
  type UserSession,
  type WorldPersistence,
} from '../server/gameWorld';
import { isLandCoordinate } from '../src/landMask';
import type { NetJetState, NetTerritory, ServerMessage } from '../src/netProtocol';

function createMemoryPersistence() {
  const territories = new Map<string, NetTerritory>();
  const jets = new Map<string, NetJetState>();
  const accounts = new Map<string, UserAccount>();
  const sessions = new Map<string, UserSession>();

  const persistence: WorldPersistence = {
    loadAll(): PersistedWorldSnapshot {
      return {
        accounts: [...accounts.values()],
        sessions: [...sessions.values()],
        territories: [...territories.values()],
        jets: [...jets.values()],
      };
    },
    saveAccount(a) {
      accounts.set(a.id, { ...a });
    },
    deleteAccount(id) {
      accounts.delete(id);
    },
    saveSession(s) {
      sessions.set(s.tokenHash, { ...s });
    },
    deleteSession(h) {
      sessions.delete(h);
    },
    deleteSessionsForUser(uid) {
      for (const [k, v] of sessions) {
        if (v.userId === uid) sessions.delete(k);
      }
    },
    saveTerritory(t) {
      territories.set(t.id, { ...t });
    },
    deleteTerritory(id) {
      territories.delete(id);
    },
    saveJet(j) {
      jets.set(j.id, { ...j });
    },
    deleteJet(id) {
      jets.delete(id);
    },
  };

  return { persistence, territories, jets, accounts };
}

function makeSocket(id: string): { socket: ClientSocket; sent: ServerMessage[] } {
  const sent: ServerMessage[] = [];
  const socket: ClientSocket = {
    id,
    send(payload: string) {
      sent.push(JSON.parse(payload) as ServerMessage);
    },
    close() {
      // noop
    },
  };
  return { socket, sent };
}

function makeRing(lat: number, lng: number): [number, number][] {
  return [
    [lng - 0.02, lat - 0.02],
    [lng + 0.02, lat - 0.02],
    [lng + 0.02, lat + 0.02],
    [lng - 0.02, lat + 0.02],
    [lng - 0.02, lat - 0.02],
  ];
}

function approxDistKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = (lat2 - lat1) * 111.32;
  const avgRad = (((lat1 + lat2) * 0.5) * Math.PI) / 180;
  const dLng = (lng2 - lng1) * 111.32 * Math.max(0.1, Math.cos(avgRad));
  return Math.hypot(dLat, dLng);
}

function seedPlayerBase(
  world: GameWorldCore,
  callsign: string,
  lat: number,
  lng: number,
  name: string,
  provider: 'email' | 'guest' = 'email'
) {
  const acc = world.createAccount({
    email: `${callsign.toLowerCase()}@example.com`,
    callsign,
    passwordHash: provider === 'email' ? 'hash' : null,
    authProvider: provider,
  });
  const sock = makeSocket(`s-${callsign}`);
  world.handleConnect(acc.id, sock.socket);
  const terrId = `${acc.id}-t1`;
  const jetId = `${acc.id}-j1`;
  world.handleMessage(
    acc.id,
    JSON.stringify({
      type: 'JOIN',
      callsign,
      territory: {
        id: terrId,
        name,
        centerLat: lat,
        centerLng: lng,
        areaKm2: 25,
        ring: makeRing(lat, lng),
      },
      jets: [
        {
          id: jetId,
          label: 'J1',
          parentTerritoryId: terrId,
          lat,
          lng,
          headingDeg: 0,
          speedKmh: 0,
          turnRateDegPerSec: 0,
          flying: false,
          landedTerritoryId: terrId,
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
  return { acc, sock, terrId, jetId };
}

describe('Stage C.5 — Zero-Friction Active-Zone Spawn & Base Relocation', () => {
  it('quiet world spawns guest on land near coarse edge geo, and falls back to land hub if geo is in ocean', () => {
    const { persistence } = createMemoryPersistence();
    const world = new GameWorldCore(persistence);

    const g1 = world.createAccount({
      email: 'g1@guest.jetzone.local',
      callsign: 'GUEST-A1',
      passwordHash: null,
      authProvider: 'guest',
    });
    const s1 = makeSocket('s-g1');
    world.handleConnect(g1.id, s1.socket, undefined, {
      lat: 17.385,
      lng: 78.4867,
      city: 'Hyderabad',
      country: 'IN',
    });

    const welcome1 = s1.sent.find((m) => m.type === 'WELCOME');
    expect(welcome1 && welcome1.type === 'WELCOME').toBe(true);
    if (welcome1?.type === 'WELCOME') {
      expect(welcome1.suggestedSpawn).toBeDefined();
      expect(welcome1.suggestedSpawn!.nearActivePlayers).toBe(false);
      expect(welcome1.suggestedSpawn!.name).toBe('Hyderabad');
      expect(isLandCoordinate(welcome1.suggestedSpawn!.lat, welcome1.suggestedSpawn!.lng)).toBe(true);
      expect(
        approxDistKm(welcome1.suggestedSpawn!.lat, welcome1.suggestedSpawn!.lng, 17.385, 78.4867)
      ).toBeLessThan(15);
    }

    // Mid-Atlantic Ocean geo hint must fall back to a land hub
    const g2 = world.createAccount({
      email: 'g2@guest.jetzone.local',
      callsign: 'GUEST-A2',
      passwordHash: null,
      authProvider: 'guest',
    });
    const s2 = makeSocket('s-g2');
    world.handleConnect(g2.id, s2.socket, undefined, {
      lat: 25.0,
      lng: -40.0,
      city: 'MidAtlantic',
    });
    const welcome2 = s2.sent.find((m) => m.type === 'WELCOME');
    expect(welcome2?.type).toBe('WELCOME');
    if (welcome2?.type === 'WELCOME') {
      expect(welcome2.suggestedSpawn).toBeDefined();
      expect(isLandCoordinate(welcome2.suggestedSpawn!.lat, welcome2.suggestedSpawn!.lng)).toBe(true);
    }
  });

  it('spawns guest on open land near active players in their approximate region (never overlapping)', () => {
    const { persistence } = createMemoryPersistence();
    const world = new GameWorldCore(persistence);

    // Seed an active cluster in Hyderabad and another far away in London
    const hydCoords: [number, number][] = [
      [17.385, 78.4867],
      [17.46, 78.52],
      [17.32, 78.41],
    ];
    hydCoords.forEach(([lat, lng], i) => {
      seedPlayerBase(world, `HYD${i + 1}`, lat, lng, 'Hyderabad');
    });
    seedPlayerBase(world, 'LON1', 51.5072, -0.1276, 'London');

    const guest = world.createAccount({
      email: 'g-hyd@guest.jetzone.local',
      callsign: 'GUEST-HYD',
      passwordHash: null,
      authProvider: 'guest',
    });
    const sock = makeSocket('s-ghyd');
    // Approximate edge geo ~60 km away from Hyderabad
    world.handleConnect(guest.id, sock.socket, undefined, {
      lat: 17.85,
      lng: 78.65,
      city: 'Medak',
    });

    const welcome = sock.sent.find((m) => m.type === 'WELCOME');
    expect(welcome?.type).toBe('WELCOME');
    if (welcome?.type === 'WELCOME') {
      const spawn = welcome.suggestedSpawn!;
      expect(spawn.nearActivePlayers).toBe(true);
      expect(isLandCoordinate(spawn.lat, spawn.lng)).toBe(true);
      // Should be near the Hyderabad cluster (~8–40 km from centroid) and >= 6 km from every base
      expect(approxDistKm(spawn.lat, spawn.lng, 17.388, 78.472)).toBeLessThan(40);
      for (const [lat, lng] of hydCoords) {
        expect(approxDistKm(spawn.lat, spawn.lng, lat, lng)).toBeGreaterThanOrEqual(
          TERRITORY_MIN_SEPARATION_KM
        );
      }
    }
  });

  it('falls back to global active hotspot when guest region is quiet', () => {
    const { persistence } = createMemoryPersistence();
    const world = new GameWorldCore(persistence);

    // Active cluster in London only
    seedPlayerBase(world, 'LON1', 51.5072, -0.1276, 'London');
    seedPlayerBase(world, 'LON2', 51.58, -0.05, 'London');

    const guest = world.createAccount({
      email: 'g-syd@guest.jetzone.local',
      callsign: 'GUEST-SYD',
      passwordHash: null,
      authProvider: 'guest',
    });
    const spawn = world.suggestGuestSpawn(guest.id, { lat: -33.8688, lng: 151.2093, city: 'Sydney' });
    expect(spawn.nearActivePlayers).toBe(true);
    expect(isLandCoordinate(spawn.lat, spawn.lng)).toBe(true);
    expect(approxDistKm(spawn.lat, spawn.lng, 51.54, -0.09)).toBeLessThan(40);
    expect(approxDistKm(spawn.lat, spawn.lng, 51.5072, -0.1276)).toBeGreaterThanOrEqual(
      TERRITORY_MIN_SEPARATION_KM
    );
    expect(approxDistKm(spawn.lat, spawn.lng, 51.58, -0.05)).toBeGreaterThanOrEqual(
      TERRITORY_MIN_SEPARATION_KM
    );
  });

  it('maintains O(1) active-zone spawn performance with 2,000 territories', () => {
    const { persistence, territories } = createMemoryPersistence();

    // Hydrate 2,000 territories across inland USA (lat 31..46, lng -112..-82)
    let count = 0;
    for (let lat = 31; lat < 46 && count < 2000; lat += 0.25) {
      for (let lng = -112; lng < -82 && count < 2000; lng += 0.25) {
        if (!isLandCoordinate(lat, lng)) continue;
        const id = `bench-t-${count}`;
        territories.set(id, {
          id,
          ownerId: `bench-owner-${count}`,
          ownerCallsign: `P${count}`,
          name: `Zone-${count}`,
          centerLat: lat,
          centerLng: lng,
          areaKm2: 25,
          ring: makeRing(lat, lng),
        });
        count++;
      }
    }
    expect(count).toBeGreaterThanOrEqual(1500);

    // Hydrate builds the O(1) spatial grid + activity buckets + top-K hot buckets
    const world = new GameWorldCore(persistence);

    const t0 = performance.now();
    for (let i = 0; i < 1000; i++) {
      const s = world.suggestGuestSpawn(`bench-user-${i}`, {
        lat: 38.0,
        lng: -96.0,
        city: 'Kansas',
      });
      expect(isLandCoordinate(s.lat, s.lng)).toBe(true);
      expect(s.nearActivePlayers).toBe(true);
    }
    const elapsedMs = performance.now() - t0;
    // 1,000 spawns with 2,000 territories must stay sub-millisecond/spawn (<450ms total even under parallel CI load)
    expect(elapsedMs).toBeLessThan(450);
  });

  it('allows registered users with 1 starter base to relocate on land and blocks guests, water, and overlaps', () => {
    const { persistence, territories, jets } = createMemoryPersistence();
    const world = new GameWorldCore(persistence);

    const bystander = seedPlayerBase(world, 'WATCHER', 40.7128, -74.006, 'New York');
    const pilot = seedPlayerBase(world, 'ACE', 37.7749, -122.4194, 'San Francisco', 'email');
    const guest = seedPlayerBase(world, 'GUEST-1', 51.5072, -0.1276, 'London', 'guest');

    // Adversarial 1: Guest cannot relocate
    world.handleMessage(
      guest.acc.id,
      JSON.stringify({
        type: 'JOIN',
        callsign: 'GUEST-1',
        relocate: true,
        territory: {
          id: `${guest.acc.id}-t2`,
          name: 'Tokyo',
          centerLat: 35.6762,
          centerLng: 139.6503,
          areaKm2: 25,
          ring: makeRing(35.6762, 139.6503),
        },
        jets: [],
      })
    );
    expect(territories.has(guest.terrId)).toBe(true);
    expect(territories.has(`${guest.acc.id}-t2`)).toBe(false);

    // Adversarial 2: Registered user relocating onto ocean is rejected with reason: 'water'
    pilot.sock.sent.length = 0;
    world.handleMessage(
      pilot.acc.id,
      JSON.stringify({
        type: 'JOIN',
        callsign: 'ACE',
        relocate: true,
        territory: {
          id: `${pilot.acc.id}-t-water`,
          name: 'Atlantic',
          centerLat: 0,
          centerLng: 0,
          areaKm2: 25,
          ring: makeRing(0, 0),
        },
        jets: [],
      })
    );
    expect(pilot.sock.sent).toContainEqual(
      expect.objectContaining({
        type: 'JOIN_REJECTED',
        reason: 'water',
        territoryId: `${pilot.acc.id}-t-water`,
      })
    );
    expect(territories.has(pilot.terrId)).toBe(true);

    // Adversarial 3: Registered user relocating onto bystander's base is rejected with reason: 'overlap'
    pilot.sock.sent.length = 0;
    world.handleMessage(
      pilot.acc.id,
      JSON.stringify({
        type: 'JOIN',
        callsign: 'ACE',
        relocate: true,
        territory: {
          id: `${pilot.acc.id}-t-overlap`,
          name: 'New York',
          centerLat: 40.7128,
          centerLng: -74.006,
          areaKm2: 25,
          ring: makeRing(40.7128, -74.006),
        },
        jets: [],
      })
    );
    expect(pilot.sock.sent).toContainEqual(
      expect.objectContaining({
        type: 'JOIN_REJECTED',
        reason: 'overlap',
        territoryId: `${pilot.acc.id}-t-overlap`,
      })
    );
    expect(territories.has(pilot.terrId)).toBe(true);

    // Valid relocation to Tokyo
    bystander.sock.sent.length = 0;
    const newTerrId = `${pilot.acc.id}-t2`;
    world.handleMessage(
      pilot.acc.id,
      JSON.stringify({
        type: 'JOIN',
        callsign: 'ACE',
        relocate: true,
        territory: {
          id: newTerrId,
          name: 'Tokyo',
          centerLat: 35.6762,
          centerLng: 139.6503,
          areaKm2: 25,
          ring: makeRing(35.6762, 139.6503),
        },
        jets: [],
      })
    );

    expect(territories.has(pilot.terrId)).toBe(false);
    expect(territories.has(newTerrId)).toBe(true);
    const movedJet = jets.get(pilot.jetId)!;
    const tokyoHex = snapToWorldHex(35.6762, 139.6503);
    expect(movedJet.parentTerritoryId).toBe(newTerrId);
    expect(movedJet.landedTerritoryId).toBe(newTerrId);
    expect(movedJet.lat).toBeCloseTo(tokyoHex.centerLat, 4);
    expect(movedJet.lng).toBeCloseTo(tokyoHex.centerLng, 4);

    // Bystander receives PLAYER_JOINED with replacedTerritoryId so old zone is cleaned up
    const broadcast = bystander.sock.sent.find((m) => m.type === 'PLAYER_JOINED');
    expect(broadcast).toBeDefined();
    if (broadcast?.type === 'PLAYER_JOINED') {
      expect(broadcast.replacedTerritoryId).toBe(pilot.terrId);
      expect(broadcast.territory.id).toBe(newTerrId);
    }
  });
});
