import { describe, it, expect } from 'vitest';
import {
  buildWorldHex,
  getHexRing,
  latLngToHexAxial,
  latLngToMercator,
  snapToWorldHex,
  HEX_RADIUS_MERC_M,
} from '../src/hexGrid';
import { GameWorldCore, type ClientSocket, type WorldPersistence } from '../server/gameWorld';
import type { NetJetState, NetTerritory, ServerMessage } from '../src/netProtocol';
import type { UserAccount, UserSession } from '../server/gameWorld';

function createMemoryPersistence(): WorldPersistence & {
  territories: Map<string, NetTerritory>;
} {
  const accounts = new Map<string, UserAccount>();
  const sessions = new Map<string, UserSession>();
  const territories = new Map<string, NetTerritory>();
  const jets = new Map<string, NetJetState>();
  return {
    territories,
    loadAll: () => ({
      accounts: [...accounts.values()],
      sessions: [...sessions.values()],
      territories: [...territories.values()],
      jets: [...jets.values()],
    }),
    saveAccount: (a) => accounts.set(a.id, a),
    deleteAccount: (id) => accounts.delete(id),
    saveSession: (s) => sessions.set(s.tokenHash, s),
    deleteSession: (h) => sessions.delete(h),
    deleteSessionsForUser: (uid) => {
      for (const [k, v] of sessions) if (v.userId === uid) sessions.delete(k);
    },
    saveTerritory: (t) => territories.set(t.id, t),
    deleteTerritory: (id) => territories.delete(id),
    saveJet: (j) => jets.set(j.id, j),
    deleteJet: (id) => jets.delete(id),
  };
}

function makeMockClient(id: string): { socket: ClientSocket; messages: ServerMessage[] } {
  const messages: ServerMessage[] = [];
  return {
    messages,
    socket: {
      id,
      send: (raw: string) => messages.push(JSON.parse(raw) as ServerMessage),
      close: () => {},
    },
  };
}

describe('Option B — Global Snapped World Hex Grid', () => {
  it('snaps any Earth coordinate to a closed 7-point regular flat-top hexagon', () => {
    const hex = snapToWorldHex(17.385, 78.4867);
    expect(hex.ring).toHaveLength(7);
    expect(hex.ring[0]).toEqual(hex.ring[6]);
    expect(hex.areaKm2).toBeGreaterThan(10);
    expect(hex.areaKm2).toBeLessThan(40);

    // Every vertex must sit at exact HEX_RADIUS_MERC_M from center in Web Mercator
    const [cx, cy] = latLngToMercator(hex.centerLat, hex.centerLng);
    for (let i = 0; i < 6; i++) {
      const [vx, vy] = latLngToMercator(hex.ring[i][1], hex.ring[i][0]);
      const dist = Math.hypot(vx - cx, vy - cy);
      expect(dist).toBeCloseTo(HEX_RADIUS_MERC_M, 1);
    }

    // Re-snapping the hex center returns the exact same (q, r) cell
    const resnapped = latLngToHexAxial(hex.centerLat, hex.centerLng);
    expect(resnapped).toEqual({ q: hex.q, r: hex.r });
  });

  it('locks neighboring hexes edge-to-edge with 2 shared vertices and zero gap', () => {
    const origin = snapToWorldHex(35.6762, 139.6503);
    const ring1 = getHexRing(origin.q, origin.r, 1);
    expect(ring1).toHaveLength(6);

    for (const n of ring1) {
      const neighbor = buildWorldHex(n.q, n.r);
      let sharedVertices = 0;
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 6; j++) {
          const dLng = Math.abs(origin.ring[i][0] - neighbor.ring[j][0]);
          const dLat = Math.abs(origin.ring[i][1] - neighbor.ring[j][1]);
          if (dLng < 1e-6 && dLat < 1e-6) {
            sharedVertices++;
          }
        }
      }
      expect(sharedVertices).toBe(2);
    }
  });

  it('authoritatively replaces irregular JOIN shapes with snapped hexagons, blocks same-hex collisions, and allows edge-to-edge neighbors', () => {
    const persistence = createMemoryPersistence();
    const world = new GameWorldCore(persistence);

    const pA = world.createAccount({
      email: 'hexa@test.local',
      callsign: 'HEX-A',
      passwordHash: null,
      authProvider: 'guest',
    });
    const pB = world.createAccount({
      email: 'hexb@test.local',
      callsign: 'HEX-B',
      passwordHash: null,
      authProvider: 'guest',
    });
    const cA = makeMockClient('sock-hex-a');
    const cB = makeMockClient('sock-hex-b');
    world.handleConnect(pA.id, cA.socket);
    world.handleConnect(pB.id, cB.socket);

    // Client A sends a fake 4-point square polygon; server must normalize it to the canonical 7-point World Hex
    const homeHex = snapToWorldHex(17.385, 78.4867);
    world.handleMessage(
      pA.id,
      JSON.stringify({
        type: 'JOIN',
        callsign: 'HEX-A',
        territory: {
          id: 't-hex-a',
          name: 'Hyderabad',
          centerLat: 17.385,
          centerLng: 78.4867,
          areaKm2: 25,
          ring: [
            [78.46, 17.36],
            [78.51, 17.36],
            [78.51, 17.41],
            [78.46, 17.41],
            [78.46, 17.36],
          ],
        },
        jets: [
          {
            id: 'j-hex-a',
            label: 'J1',
            parentTerritoryId: 't-hex-a',
            lat: 17.385,
            lng: 78.4867,
            headingDeg: 0,
            speedKmh: 0,
            turnRateDegPerSec: 0,
            flying: false,
            boostPhase: 'ready',
            boostTimerSec: 15,
            hp: 100,
            maxHp: 100,
            landedTerritoryId: 't-hex-a',
            pitStopTimerSec: null,
            waypoint: null,
            timestampMs: Date.now(),
          },
        ],
      })
    );

    const savedA = persistence.territories.get('t-hex-a');
    expect(savedA).toBeDefined();
    expect(savedA!.ring).toHaveLength(7);
    expect(savedA!.centerLat).toBeCloseTo(homeHex.centerLat, 6);
    expect(savedA!.centerLng).toBeCloseTo(homeHex.centerLng, 6);

    // Client B tries to claim inside the SAME hex cell (offset 1 km from center) -> rejected with overlap
    world.handleMessage(
      pB.id,
      JSON.stringify({
        type: 'JOIN',
        callsign: 'HEX-B',
        territory: {
          id: 't-hex-b-same',
          name: 'Same Hex',
          centerLat: homeHex.centerLat + 0.008,
          centerLng: homeHex.centerLng + 0.005,
          areaKm2: 25,
          ring: homeHex.ring,
        },
        jets: [],
      })
    );
    expect(persistence.territories.has('t-hex-b-same')).toBe(false);
    expect(cB.messages.some((m) => m.type === 'JOIN_REJECTED' && m.reason === 'overlap')).toBe(true);

    // Client B claims an ADJACENT hex cell -> accepted edge-to-edge!
    cB.messages.length = 0;
    const adjCell = getHexRing(homeHex.q, homeHex.r, 1)[0];
    const adjHex = buildWorldHex(adjCell.q, adjCell.r);
    world.handleMessage(
      pB.id,
      JSON.stringify({
        type: 'JOIN',
        callsign: 'HEX-B',
        territory: {
          id: 't-hex-b-adj',
          name: 'Adjacent Hex',
          centerLat: adjHex.centerLat,
          centerLng: adjHex.centerLng,
          areaKm2: adjHex.areaKm2,
          ring: adjHex.ring,
        },
        jets: [],
      })
    );
    expect(persistence.territories.has('t-hex-b-adj')).toBe(true);
    expect(cB.messages.some((m) => m.type === 'JOIN_REJECTED')).toBe(false);
  });

  it('computes 10,000 O(1) hex snaps in under 250ms', () => {
    const t0 = performance.now();
    for (let i = 0; i < 10_000; i++) {
      const lat = -60 + (i % 120);
      const lng = -170 + ((i * 7) % 340);
      snapToWorldHex(lat, lng);
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(250);
  });
});
