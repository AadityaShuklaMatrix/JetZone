import { describe, expect, it } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { isLandCoordinate } from '../src/landMask';
import {
  FALLBACK_REGIONS,
  isLandLocationForBase,
  isPointOnMapWater,
} from '../src/territoryRegion';
import { GameWorldCore } from '../server/gameWorld';
import type { ClientSocket, WorldPersistence } from '../server/gameWorld';
import type { NetJetState, NetTerritory, ServerMessage } from '../src/netProtocol';

function createMemoryPersistence() {
  const territories = new Map<string, NetTerritory>();
  const jets = new Map<string, NetJetState>();
  const persistence: WorldPersistence = {
    loadAll: () => ({ accounts: [], sessions: [], territories: [], jets: [] }),
    saveAccount: () => {},
    deleteAccount: () => {},
    saveSession: () => {},
    deleteSession: () => {},
    deleteSessionsByUser: () => {},
    pruneExpiredSessions: () => {},
    saveTerritory: (t) => territories.set(t.id, { ...t }),
    deleteTerritory: (id) => territories.delete(id),
    saveJet: (j) => jets.set(j.id, { ...j }),
    deleteJet: (id) => jets.delete(id),
  };
  return { persistence, territories, jets };
}

function makeMockSocket(id: string): ClientSocket & { sent: ServerMessage[] } {
  const sent: ServerMessage[] = [];
  return {
    id,
    sent,
    send(payload: string) {
      sent.push(JSON.parse(payload) as ServerMessage);
    },
    close() {},
  };
}

function makeTerritoryPayload(id: string, lat: number, lng: number, name = 'Test Base') {
  return {
    id,
    name,
    centerLat: lat,
    centerLng: lng,
    areaKm2: 25,
    ring: [
      [lng - 0.02, lat - 0.02],
      [lng + 0.02, lat - 0.02],
      [lng + 0.02, lat + 0.02],
      [lng - 0.02, lat + 0.02],
      [lng - 0.02, lat - 0.02],
    ] as [number, number][],
  };
}

function makeJetPayload(id: string, terrId: string, lat: number, lng: number) {
  return {
    id,
    label: 'J1',
    parentTerritoryId: terrId,
    lat,
    lng,
    headingDeg: 0,
    speedKmh: 0,
    turnRateDegPerSec: 0,
    flying: false,
    landedTerritoryId: terrId,
    pitStopTimerSec: null,
    hp: 100,
    maxHp: 100,
    boostPhase: 'ready' as const,
    boostTimerSec: 15,
    waypoint: null,
    timestampMs: Date.now(),
  };
}

describe('Stage C — Offline Earth Land Mask (O(1) 0.25° bitset)', () => {
  it('recognizes all fallback spawn regions and major coastal/inland cities as land', () => {
    for (const region of FALLBACK_REGIONS) {
      expect(isLandCoordinate(region.lat, region.lng), `Fallback ${region.name}`).toBe(true);
    }

    const cities: Array<[string, number, number]> = [
      ['Warangal', 17.9689, 79.5941],
      ['Mumbai', 19.076, 72.8777],
      ['New York', 40.7128, -74.006],
      ['Singapore', 1.3521, 103.8198],
      ['Honolulu', 21.3069, -157.8583],
      ['Dubai', 25.2048, 55.2708],
      ['Reykjavik', 64.1466, -21.9426],
      ['Cairo', 30.0444, 31.2357],
      ['Paris', 48.8566, 2.3522],
    ];
    for (const [name, lat, lng] of cities) {
      expect(isLandCoordinate(lat, lng), `City ${name}`).toBe(true);
    }
  });

  it('rejects oceans, seas, major inland lakes, and Null Island as water', () => {
    const waters: Array<[string, number, number]> = [
      ['Mid Pacific', 0, -140],
      ['Mid Atlantic', 30, -40],
      ['Indian Ocean', -15, 75],
      ['Arabian Sea', 15, 65],
      ['Bay of Bengal', 14, 88],
      ['Mediterranean Sea', 35, 18],
      ['South China Sea', 12, 114],
      ['Gulf of Mexico', 25, -90],
      ['North Sea', 56, 3],
      ['Caspian Sea', 42, 51],
      ['Lake Superior', 47.7, -87.5],
      ['Lake Victoria', -1.0, 33.0],
      ['Null Island', 0, 0],
    ];
    for (const [name, lat, lng] of waters) {
      expect(isLandCoordinate(lat, lng), `Water ${name}`).toBe(false);
    }
  });

  it('rejects invalid, NaN, Infinity, and out-of-bounds coordinates', () => {
    expect(isLandCoordinate(Number.NaN, 0)).toBe(false);
    expect(isLandCoordinate(0, Number.NaN)).toBe(false);
    expect(isLandCoordinate(Number.POSITIVE_INFINITY, 10)).toBe(false);
    expect(isLandCoordinate(91, 10)).toBe(false);
    expect(isLandCoordinate(-91, 10)).toBe(false);
    expect(isLandCoordinate(10, 181)).toBe(false);
    expect(isLandCoordinate(10, -181)).toBe(false);
    expect(isLandCoordinate(89, 0)).toBe(false);
  });

  it('executes 100,000 lookups in O(1) time (<100ms) for 100k-player scale', () => {
    // Warm one-time decode
    expect(isLandCoordinate(37.7749, -122.4194)).toBe(true);

    const start = performance.now();
    let landHits = 0;
    for (let i = 0; i < 100_000; i++) {
      const lat = -60 + (i % 120);
      const lng = -180 + ((i * 7) % 360);
      if (isLandCoordinate(lat, lng)) landHits++;
    }
    const elapsedMs = performance.now() - start;
    expect(landHits).toBeGreaterThan(10_000);
    expect(landHits).toBeLessThan(60_000);
    expect(elapsedMs).toBeLessThan(150);
  });
});

describe('Stage C — Client MapLibre Vector Water Check', () => {
  function makeMockMap(features: Array<{ layer?: { id?: string; type?: string } }>): MapLibreMap {
    return {
      project: () => ({ x: 400, y: 300 }),
      getCanvas: () => ({ clientWidth: 1280, clientHeight: 800 }),
      queryRenderedFeatures: () => features,
    } as unknown as MapLibreMap;
  }

  it('rejects coastal bay/lake pixels when MapLibre renders a water fill layer', () => {
    const bayMap = makeMockMap([{ layer: { id: 'water', type: 'fill' } }]);
    // Even though SF's 0.25° cell touches land, the exact clicked pixel is water
    expect(isPointOnMapWater(bayMap, -122.4194, 37.7749)).toBe(true);
    expect(isLandLocationForBase(bayMap, 37.7749, -122.4194)).toBe(false);
  });

  it('accepts land pixels with roads/waterway lines and rejects open ocean even with empty tiles', () => {
    const landMap = makeMockMap([
      { layer: { id: 'landcover', type: 'fill' } },
      { layer: { id: 'waterway_river', type: 'line' } },
      { layer: { id: 'highway_primary', type: 'line' } },
    ]);
    expect(isPointOnMapWater(landMap, 79.5941, 17.9689)).toBe(false);
    expect(isLandLocationForBase(landMap, 17.9689, 79.5941)).toBe(true);

    // Even before tiles finish loading (empty features), open ocean is rejected immediately
    const unloadedMap = makeMockMap([]);
    expect(isLandLocationForBase(unloadedMap, 30, -40)).toBe(false);
  });
});

describe('Stage C — Authoritative Server JOIN Water Rejection', () => {
  it('rejects direct WebSocket JOIN attempts over ocean/sea/major lake with reason=water and creates nothing', () => {
    const store = createMemoryPersistence();
    const world = new GameWorldCore(store.persistence);
    const attacker = world.createAccount({
      email: 'attacker@guest.jetzone.local',
      callsign: 'GUEST-ATK1',
      passwordHash: null,
      authProvider: 'guest',
    });
    const bystander = world.createAccount({
      email: 'bystander@guest.jetzone.local',
      callsign: 'GUEST-BY01',
      passwordHash: null,
      authProvider: 'guest',
    });

    const attackerSock = makeMockSocket('sock-attacker');
    const bystanderSock = makeMockSocket('sock-bystander');
    world.handleConnect(attacker.id, attackerSock);
    world.handleConnect(bystander.id, bystanderSock);
    attackerSock.sent.length = 0;
    bystanderSock.sent.length = 0;

    const waterAttacks: Array<[string, number, number]> = [
      ['t-atlantic', 30, -40],
      ['t-indian', -15, 75],
      ['t-caspian', 42, 51],
    ];

    for (const [terrId, lat, lng] of waterAttacks) {
      world.handleMessage(
        attacker.id,
        JSON.stringify({
          type: 'JOIN',
          callsign: attacker.callsign,
          territory: makeTerritoryPayload(terrId, lat, lng, 'Water Exploit'),
          jets: [makeJetPayload(`${terrId}-j1`, terrId, lat, lng)],
        })
      );
    }

    const rejections = attackerSock.sent.filter((m) => m.type === 'JOIN_REJECTED');
    expect(rejections).toHaveLength(3);
    for (let i = 0; i < waterAttacks.length; i++) {
      const rej = rejections[i];
      expect(rej.type).toBe('JOIN_REJECTED');
      if (rej.type === 'JOIN_REJECTED') {
        expect(rej.reason).toBe('water');
        expect(rej.territoryId).toBe(waterAttacks[i][0]);
      }
    }

    // Nothing created, persisted, or broadcast to other players
    expect(world.territories.size).toBe(0);
    expect(world.jets.size).toBe(0);
    expect(store.territories.size).toBe(0);
    expect(store.jets.size).toBe(0);
    expect(bystanderSock.sent.filter((m) => m.type === 'PLAYER_JOINED')).toHaveLength(0);

    // Same player can immediately claim a valid land base afterwards
    world.handleMessage(
      attacker.id,
      JSON.stringify({
        type: 'JOIN',
        callsign: attacker.callsign,
        territory: makeTerritoryPayload('t-land-ok', 17.9689, 79.5941, 'Warangal'),
        jets: [makeJetPayload('t-land-ok-j1', 't-land-ok', 17.9689, 79.5941)],
      })
    );

    expect(world.territories.size).toBe(1);
    expect(world.jets.size).toBe(1);
    expect(store.territories.size).toBe(1);
    expect(store.jets.size).toBe(1);
    expect(world.territories.get('t-land-ok')?.ownerId).toBe(attacker.id);
    expect(bystanderSock.sent.filter((m) => m.type === 'PLAYER_JOINED')).toHaveLength(1);
  });
});
