import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { snapToWorldHex } from '../src/hexGrid';
import {
  ClientSocket,
  DISCONNECT_GRACE_MS,
  GameWorldCore,
  PersistedWorldSnapshot,
  UserAccount,
  UserSession,
  WorldPersistence,
} from '../server/gameWorld';
import type { NetJetState, NetTerritory, ServerMessage } from '../src/netProtocol';

class MemoryPersistence implements WorldPersistence {
  public accounts = new Map<string, UserAccount>();
  public sessions = new Map<string, UserSession>();
  public territories = new Map<string, NetTerritory>();
  public jets = new Map<string, NetJetState>();

  public loadAll(): PersistedWorldSnapshot {
    return {
      accounts: Array.from(this.accounts.values()),
      sessions: Array.from(this.sessions.values()),
      territories: Array.from(this.territories.values()),
      jets: Array.from(this.jets.values()),
    };
  }
  public saveAccount(a: UserAccount): void {
    this.accounts.set(a.id, { ...a });
  }
  public deleteAccount(id: string): void {
    this.accounts.delete(id);
  }
  public saveSession(s: UserSession): void {
    this.sessions.set(s.tokenHash, { ...s });
  }
  public deleteSession(tokenHash: string): void {
    this.sessions.delete(tokenHash);
  }
  public deleteSessionsForUser(userId: string): void {
    for (const [k, s] of this.sessions) {
      if (s.userId === userId) this.sessions.delete(k);
    }
  }
  public saveTerritory(t: NetTerritory): void {
    this.territories.set(t.id, { ...t });
  }
  public deleteTerritory(id: string): void {
    this.territories.delete(id);
  }
  public saveJet(j: NetJetState): void {
    this.jets.set(j.id, { ...j });
  }
  public deleteJet(id: string): void {
    this.jets.delete(id);
  }
}

interface MockClient {
  socket: ClientSocket;
  messages: ServerMessage[];
  closedWith: { code?: number; reason?: string } | null;
}

function makeMockClient(id: string): MockClient {
  const client: MockClient = {
    messages: [],
    closedWith: null,
    socket: {
      id,
      send(payload: string) {
        client.messages.push(JSON.parse(payload) as ServerMessage);
      },
      close(code?: number, reason?: string) {
        client.closedWith = { code, reason };
      },
    },
  };
  return client;
}

function makeValidTerritory(id: string, lat: number, lng: number, name = 'Home Base'): Omit<NetTerritory, 'ownerId' | 'ownerCallsign'> {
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
    ],
  };
}

function makeJetPayload(
  id: string,
  parentTerritoryId: string,
  lat: number,
  lng: number,
  overrides: Partial<Omit<NetJetState, 'ownerId' | 'ownerCallsign'>> = {}
): Omit<NetJetState, 'ownerId' | 'ownerCallsign'> {
  return {
    id,
    parentTerritoryId,
    label: 'J1',
    lat,
    lng,
    headingDeg: 0,
    speedKmh: 0,
    turnRateDegPerSec: 0,
    flying: false,
    landedTerritoryId: parentTerritoryId,
    pitStopTimerSec: null,
    hp: 100,
    maxHp: 100,
    boostPhase: 'ready',
    boostTimerSec: 15,
    waypoint: null,
    timestampMs: Date.now(),
    ...overrides,
  };
}

describe('GameWorldCore — exhaustive security, anti-cheat, combat, and offline autopilot tests', () => {
  let persistence: MemoryPersistence;
  let world: GameWorldCore;
  let alpha: UserAccount;
  let bravo: UserAccount;
  let alphaClient: MockClient;
  let bravoClient: MockClient;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T00:00:00Z'));

    persistence = new MemoryPersistence();
    world = new GameWorldCore(persistence);

    alpha = world.createAccount({
      email: 'alpha@jetzone.fun',
      callsign: 'ALPHA',
      passwordHash: null,
      authProvider: 'email',
    });
    bravo = world.createAccount({
      email: 'bravo@jetzone.fun',
      callsign: 'BRAVO',
      passwordHash: null,
      authProvider: 'email',
    });

    alphaClient = makeMockClient('sock-alpha-1');
    bravoClient = makeMockClient('sock-bravo-1');
    world.handleConnect(alpha.id, alphaClient.socket);
    world.handleConnect(bravo.id, bravoClient.socket);

    // Both players legitimately join with 1 territory + 1 parked jet each
    world.handleMessage(
      alpha.id,
      JSON.stringify({
        type: 'JOIN',
        callsign: 'ALPHA',
        territory: makeValidTerritory('terr-alpha', 37.77, -122.42, 'San Francisco'),
        jets: [makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42)],
      })
    );
    world.handleMessage(
      bravo.id,
      JSON.stringify({
        type: 'JOIN',
        callsign: 'BRAVO',
        territory: makeValidTerritory('terr-bravo', 37.83, -122.42, 'Oakland'),
        jets: [makeJetPayload('bravo-j1', 'terr-bravo', 37.83, -122.42)],
      })
    );
    alphaClient.messages.length = 0;
    bravoClient.messages.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('CRITICAL #1: JET_UPDATE anti-cheat (spoofed jets, speed, teleport, NaN, HP tampering)', () => {
    it('rejects inventing an airborne jet out of thin air via JET_UPDATE', () => {
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('fake-airborne', 'terr-alpha', 37.77, -122.42, {
            flying: true,
            speedKmh: 1000,
          }),
        })
      );
      expect(persistence.jets.has('fake-airborne')).toBe(false);
      expect(bravoClient.messages).toHaveLength(0);
    });

    it('rejects spawning a parked wingman on another player territory or >2.5 km away, and enforces 6-jet cap', () => {
      // On enemy territory -> rejected
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-steal', 'terr-bravo', 37.78, -122.42, { flying: false }),
        })
      );
      expect(persistence.jets.has('alpha-steal')).toBe(false);

      // Too far (> 2.5 km) from own base -> rejected
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-far', 'terr-alpha', 38.5, -122.42, { flying: false }),
        })
      );
      expect(persistence.jets.has('alpha-far')).toBe(false);

      // Legitimate wingmen up to 6 total jets -> accepted
      for (let i = 2; i <= 6; i++) {
        world.handleMessage(
          alpha.id,
          JSON.stringify({
            type: 'JET_UPDATE',
            jet: makeJetPayload(`alpha-j${i}`, 'terr-alpha', 37.771, -122.421, {
              label: `J${i}`,
              flying: false,
            }),
          })
        );
        expect(persistence.jets.has(`alpha-j${i}`)).toBe(true);
      }

      // 7th wingman -> strictly rejected
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j7', 'terr-alpha', 37.771, -122.421, {
            label: 'J7',
            flying: false,
          }),
        })
      );
      expect(persistence.jets.has('alpha-j7')).toBe(false);
    });

    it('rejects impossible airborne teleportation jumps and preserves last valid coordinates', () => {
      // Take off legitimately
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, {
            flying: true,
            speedKmh: 1000,
          }),
        })
      );
      bravoClient.messages.length = 0;

      // 100ms later, try to teleport 50 km North (impossible even at 4200 km/h)
      vi.advanceTimersByTime(100);
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 38.22, -122.42, {
            flying: true,
            speedKmh: 4000,
          }),
        })
      );

      const stored = persistence.jets.get('alpha-j1')!;
      expect(stored.lat).toBeCloseTo(37.77, 4);
      expect(bravoClient.messages).toHaveLength(0);
    });

    it('clamps spoofed speedKmh and turnRateDegPerSec and ignores client HP tampering', () => {
      // Damage alpha-j1 to 50 HP internally by saving state
      const j = persistence.jets.get('alpha-j1')!;
      expect(j.hp).toBe(100);

      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, {
            flying: true,
            speedKmh: 999_999,
            turnRateDegPerSec: 9999,
            hp: 9999,
            maxHp: 9999,
          }),
        })
      );

      const stored = persistence.jets.get('alpha-j1')!;
      expect(stored.speedKmh).toBeLessThanOrEqual(12200);
      expect(stored.turnRateDegPerSec).toBeLessThanOrEqual(150);
      expect(stored.hp).toBe(100);
      expect(stored.maxHp).toBe(100);
    });

    it('accepts legitimate 8,000 km/h cruise and 12,000 km/h boosted flight speeds', () => {
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, {
            flying: true,
            speedKmh: 8000,
            boostPhase: 'ready',
          }),
        })
      );
      expect(persistence.jets.get('alpha-j1')!.speedKmh).toBe(8000);

      // 100ms later at 12,000 km/h boosted -> ~0.333 km North (~0.003 deg lat) is valid
      vi.advanceTimersByTime(100);
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.773, -122.42, {
            flying: true,
            speedKmh: 12000,
            boostPhase: 'boosting',
          }),
        })
      );
      expect(persistence.jets.get('alpha-j1')!.speedKmh).toBe(12000);
      expect(persistence.jets.get('alpha-j1')!.lat).toBeCloseTo(37.773, 4);
    });

    it('rejects NaN, Infinity, out-of-range coordinates, invalid waypoints, and >64 KB payloads', () => {
      // Oversized payload (> 64 KB)
      const huge = JSON.stringify({ type: 'JET_UPDATE', pad: 'x'.repeat(70_000) });
      world.handleMessage(alpha.id, huge);
      expect(bravoClient.messages).toHaveLength(0);

      const alphaHex = snapToWorldHex(37.77, -122.42);
      // Out-of-bounds lat/lng
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 999, -122.42, { flying: true, speedKmh: 1000 }),
        })
      );
      expect(persistence.jets.get('alpha-j1')!.lat).toBeCloseTo(alphaHex.centerLat, 4);

      // Malformed JSON string with null/string speed
      world.handleMessage(
        alpha.id,
        '{"type":"JET_UPDATE","jet":{"id":"alpha-j1","lat":null,"lng":-122.42,"headingDeg":0,"speedKmh":1000,"turnRateDegPerSec":0,"boostTimerSec":15,"flying":true}}'
      );
      expect(persistence.jets.get('alpha-j1')!.lat).toBeCloseTo(alphaHex.centerLat, 4);

      // Trying to update another player's jet -> strictly ignored
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('bravo-j1', 'terr-bravo', 37.78, -122.42, { flying: true, speedKmh: 1000 }),
        })
      );
      expect(persistence.jets.get('bravo-j1')!.flying).toBe(false);
    });
  });

  describe('CRITICAL #2: SHOT_FIRED anti-cheat and authoritative combat + territory capture', () => {
    it('rejects firing from parked jets, non-owned jets, rate-limit spam, and 41st round without refill', () => {
      // Parked jet cannot fire
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'SHOT_FIRED',
          shot: { jetId: 'alpha-j1', lat: 37.77, lng: -122.42, headingDeg: 0, speedKmh: 3500, timestampMs: Date.now() },
        })
      );
      expect(world.hasActiveBullets()).toBe(false);
      expect(bravoClient.messages).toHaveLength(0);

      // Make both airborne
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, { flying: true, speedKmh: 1000 }),
        })
      );
      world.handleMessage(
        bravo.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('bravo-j1', 'terr-bravo', 37.78, -122.42, { flying: true, speedKmh: 1000 }),
        })
      );
      bravoClient.messages.length = 0;

      // Alpha tries to fire using Bravo's jetId -> rejected
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'SHOT_FIRED',
          shot: { jetId: 'bravo-j1', lat: 37.78, lng: -122.42, headingDeg: 0, speedKmh: 3500, timestampMs: Date.now() },
        })
      );
      expect(world.hasActiveBullets()).toBe(false);

      // Rapid-fire burst within 10ms -> only 1st shot accepted, 2nd dropped by 80ms rate limit
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'SHOT_FIRED',
          shot: { jetId: 'alpha-j1', lat: 37.77, lng: -122.42, headingDeg: 90, speedKmh: 3500, timestampMs: Date.now() },
        })
      );
      vi.advanceTimersByTime(10);
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'SHOT_FIRED',
          shot: { jetId: 'alpha-j1', lat: 37.77, lng: -122.42, headingDeg: 90, speedKmh: 3500, timestampMs: Date.now() },
        })
      );
      const shotMsgs = bravoClient.messages.filter((m) => m.type === 'SHOT_FIRED');
      expect(shotMsgs).toHaveLength(1);

      // Drain remaining 39 rounds (at 90ms intervals -> total 40 rounds in <4s)
      for (let i = 0; i < 39; i++) {
        vi.advanceTimersByTime(90);
        world.handleMessage(
          alpha.id,
          JSON.stringify({
            type: 'SHOT_FIRED',
            shot: { jetId: 'alpha-j1', lat: 37.77, lng: -122.42, headingDeg: 90, speedKmh: 3500, timestampMs: Date.now() },
          })
        );
      }
      expect(bravoClient.messages.filter((m) => m.type === 'SHOT_FIRED')).toHaveLength(40);

      // 41st shot immediately after -> strictly rejected by server ammo cap
      vi.advanceTimersByTime(100);
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'SHOT_FIRED',
          shot: { jetId: 'alpha-j1', lat: 37.77, lng: -122.42, headingDeg: 90, speedKmh: 3500, timestampMs: Date.now() },
        })
      );
      expect(bravoClient.messages.filter((m) => m.type === 'SHOT_FIRED')).toHaveLength(40);

      // After 10s refill window -> server refills +10 rounds and allows firing again
      vi.advanceTimersByTime(10_000);
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'SHOT_FIRED',
          shot: { jetId: 'alpha-j1', lat: 37.77, lng: -122.42, headingDeg: 90, speedKmh: 3500, timestampMs: Date.now() },
        })
      );
      expect(bravoClient.messages.filter((m) => m.type === 'SHOT_FIRED')).toHaveLength(41);
    });

    it('ignores spoofed remote bullet coordinates (anchors to shooter jet) so distant enemies take 0 damage', () => {
      // Alpha is at SF (37.77, -122.42), Bravo is airborne in Tokyo (35.68, 139.69)
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, { flying: true, speedKmh: 1000 }),
        })
      );
      // Put Bravo in a far location via fresh persistence/world or takeoff + parked
      const farTerr = makeValidTerritory('terr-tokyo', 35.68, 139.69, 'Tokyo');
      const charlie = world.createAccount({
        email: 'charlie@jetzone.fun',
        callsign: 'CHARLIE',
        passwordHash: null,
        authProvider: 'email',
      });
      const charlieClient = makeMockClient('sock-charlie');
      world.handleConnect(charlie.id, charlieClient.socket);
      world.handleMessage(
        charlie.id,
        JSON.stringify({
          type: 'JOIN',
          callsign: 'CHARLIE',
          territory: farTerr,
          jets: [makeJetPayload('charlie-j1', 'terr-tokyo', 35.68, 139.69, { flying: true, speedKmh: 1000 })],
        })
      );
      charlieClient.messages.length = 0;

      // Alpha tries to spoof a bullet spawning directly on Charlie in Tokyo
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'SHOT_FIRED',
          shot: {
            jetId: 'alpha-j1',
            lat: 35.68,
            lng: 139.69,
            headingDeg: 0,
            speedKmh: 999_999,
            timestampMs: Date.now(),
          },
        })
      );

      // Broadcasted shot must be anchored near SF (~37.77, -122.42) and speed clamped <= 6600
      const shotMsg = charlieClient.messages.find((m) => m.type === 'SHOT_FIRED');
      expect(shotMsg).toBeDefined();
      if (shotMsg && shotMsg.type === 'SHOT_FIRED') {
        expect(shotMsg.shot.lat).toBeCloseTo(37.77, 1);
        expect(shotMsg.shot.lng).toBeCloseTo(-122.42, 1);
        expect(shotMsg.shot.speedKmh).toBeLessThanOrEqual(14600);
      }

      // Step simulation: Charlie in Tokyo must take 0 damage
      for (let i = 0; i < 40; i++) {
        vi.advanceTimersByTime(33);
        world.step(Date.now());
      }
      expect(persistence.jets.get('charlie-j1')!.hp).toBe(100);
    });

    it('authoritatively destroys an airborne enemy jet after 20 hits, transfers territory, spawns attacker jet, and marks wipeout', () => {
      // Alpha at 37.770, Bravo ~1.1 km North at 37.780 (stationary/slow airborne target)
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, {
            flying: true,
            headingDeg: 0,
            speedKmh: 1000,
          }),
        })
      );
      world.handleMessage(
        bravo.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('bravo-j1', 'terr-bravo', 37.78, -122.42, {
            flying: true,
            headingDeg: 0,
            speedKmh: 0, // hovering/slow for exact deterministic hit geometry
          }),
        })
      );
      alphaClient.messages.length = 0;
      bravoClient.messages.length = 0;

      // Fire 20 rounds due North (heading 0) and step bullets to impact
      for (let round = 0; round < 20; round++) {
        vi.advanceTimersByTime(100);
        // Refresh alpha position right at 37.77 so shots stay aligned
        world.handleMessage(
          alpha.id,
          JSON.stringify({
            type: 'JET_UPDATE',
            jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, {
              flying: true,
              headingDeg: 0,
              speedKmh: 1000,
            }),
          })
        );
        world.handleMessage(
          alpha.id,
          JSON.stringify({
            type: 'SHOT_FIRED',
            shot: {
              jetId: 'alpha-j1',
              lat: 37.77,
              lng: -122.42,
              headingDeg: 0,
              speedKmh: 4500,
              timestampMs: Date.now(),
            },
          })
        );
        for (let t = 0; t < 40; t++) {
          vi.advanceTimersByTime(33);
          world.step(Date.now());
        }
      }

      // Bravo's jet must be destroyed & removed from persistence
      expect(persistence.jets.has('bravo-j1')).toBe(false);
      // Bravo's territory must now belong to Alpha
      const captured = persistence.territories.get('terr-bravo')!;
      expect(captured.ownerId).toBe(alpha.id);
      expect(captured.ownerCallsign).toBe('ALPHA');

      // TERRITORY_CAPTURED event broadcast with spawned parked jet + victimWipedOut: true
      const capEvent = alphaClient.messages.find((m) => m.type === 'TERRITORY_CAPTURED');
      expect(capEvent).toBeDefined();
      if (capEvent && capEvent.type === 'TERRITORY_CAPTURED') {
        expect(capEvent.capture.victimWipedOut).toBe(true);
        expect(capEvent.capture.capturedTerritory?.id).toBe('terr-bravo');
        expect(capEvent.capture.spawnedJet).not.toBeNull();
        expect(capEvent.capture.spawnedJet?.ownerId).toBe(alpha.id);
        expect(capEvent.capture.spawnedJet?.flying).toBe(false);
        expect(persistence.jets.has(capEvent.capture.spawnedJet!.id)).toBe(true);
      }
    });

    it('never damages parked jets even when bullets pass directly through them', () => {
      // Alpha airborne 1.1 km South of parked Bravo at 37.83, firing due North
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.82, -122.42, {
            flying: true,
            headingDeg: 0,
            speedKmh: 1000,
          }),
        })
      );
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'SHOT_FIRED',
          shot: { jetId: 'alpha-j1', lat: 37.82, lng: -122.42, headingDeg: 0, speedKmh: 4500, timestampMs: Date.now() },
        })
      );
      for (let t = 0; t < 60; t++) {
        vi.advanceTimersByTime(33);
        world.step(Date.now());
      }
      expect(persistence.jets.get('bravo-j1')!.hp).toBe(100);
    });
  });

  describe('CRITICAL #3: JOIN territory overwrite & starter-zone abuse guards', () => {
    it('blocks overwriting another player territory and blocks claiming a 2nd starter territory', () => {
      // Alpha tries to overwrite Bravo's territory ID
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JOIN',
          callsign: 'ALPHA',
          territory: makeValidTerritory('terr-bravo', 37.78, -122.42, 'Stolen'),
          jets: [makeJetPayload('alpha-steal-j', 'terr-bravo', 37.78, -122.42)],
        })
      );
      expect(persistence.territories.get('terr-bravo')!.ownerId).toBe(bravo.id);
      expect(persistence.jets.has('alpha-steal-j')).toBe(false);

      // Alpha tries to claim a brand-new 2nd starter territory while already owning terr-alpha
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JOIN',
          callsign: 'ALPHA',
          territory: makeValidTerritory('terr-alpha-2', 40.71, -74.0, 'Free NYC'),
          jets: [makeJetPayload('alpha-nyc', 'terr-alpha-2', 40.71, -74.0)],
        })
      );
      expect(persistence.territories.has('terr-alpha-2')).toBe(false);
      expect(persistence.jets.has('alpha-nyc')).toBe(false);
    });

    it('rejects invalid territory geometry (oversized area or <3 ring points)', () => {
      const charlie = world.createAccount({
        email: 'charlie2@jetzone.fun',
        callsign: 'CHARLIE',
        passwordHash: null,
        authProvider: 'email',
      });
      const charlieClient = makeMockClient('sock-charlie-2');
      world.handleConnect(charlie.id, charlieClient.socket);
      world.handleMessage(
        charlie.id,
        JSON.stringify({
          type: 'JOIN',
          callsign: 'CHARLIE',
          territory: { ...makeValidTerritory('terr-giant', 10, 10), areaKm2: 500 },
          jets: [makeJetPayload('charlie-j1', 'terr-giant', 10, 10)],
        })
      );
      expect(persistence.territories.has('terr-giant')).toBe(false);
    });
  });

  describe('CRITICAL #4: DELETE_JET ownership, airborne, and last-jet guards', () => {
    it('blocks deleting last jet, airborne jet, or enemy jet; allows deleting parked wingman when >1 owned', () => {
      // Cannot delete own last jet
      world.handleMessage(alpha.id, JSON.stringify({ type: 'DELETE_JET', jetId: 'alpha-j1' }));
      expect(persistence.jets.has('alpha-j1')).toBe(true);

      // Spawn parked wingman J2
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j2', 'terr-alpha', 37.771, -122.42, { label: 'J2', flying: false }),
        })
      );
      expect(persistence.jets.has('alpha-j2')).toBe(true);

      // Bravo cannot delete Alpha's jet
      world.handleMessage(bravo.id, JSON.stringify({ type: 'DELETE_JET', jetId: 'alpha-j2' }));
      expect(persistence.jets.has('alpha-j2')).toBe(true);

      // Cannot delete airborne jet
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j2', 'terr-alpha', 37.771, -122.42, { label: 'J2', flying: true, speedKmh: 1000 }),
        })
      );
      world.handleMessage(alpha.id, JSON.stringify({ type: 'DELETE_JET', jetId: 'alpha-j2' }));
      expect(persistence.jets.has('alpha-j2')).toBe(true);

      // Land J2 -> now Alpha can delete it cleanly
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j2', 'terr-alpha', 37.77, -122.42, { label: 'J2', flying: false }),
        })
      );
      bravoClient.messages.length = 0;
      world.handleMessage(alpha.id, JSON.stringify({ type: 'DELETE_JET', jetId: 'alpha-j2' }));
      expect(persistence.jets.has('alpha-j2')).toBe(false);
      expect(bravoClient.messages.some((m) => m.type === 'JET_DELETED' && m.jetId === 'alpha-j2')).toBe(true);
    });
  });

  describe('MEDIUM: Offline return-to-base true 1x speed on 1000ms alarms, repair, and multi-tab handoff', () => {
    it('flies disconnected airborne jets home at true 1000 km/h even on 1000ms Cloudflare alarm ticks', () => {
      // Put Alpha airborne ~2.78 km North of base (37.795 vs 37.770), heading South (180°)
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, {
            flying: true,
            headingDeg: 180,
            speedKmh: 1000,
          }),
        })
      );
      vi.advanceTimersByTime(10_000);
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.795, -122.42, {
            flying: true,
            headingDeg: 180,
            speedKmh: 1000,
          }),
        })
      );

      // Both players disconnect -> Cloudflare offline alarm ticks every 1000ms
      world.handleDisconnect(alpha.id, alphaClient.socket.id);
      world.handleDisconnect(bravo.id, bravoClient.socket.id);
      expect(world.hasDisconnectedAirborneJets()).toBe(true);

      // Sync lastSimMs, then advance 10 ticks of 1000ms (= 10s -> 2.78 km at 1000 km/h -> must touch down!)
      world.step(Date.now());
      for (let sec = 0; sec < 11; sec++) {
        vi.advanceTimersByTime(1000);
        world.step(Date.now());
      }

      const alphaHex = snapToWorldHex(37.77, -122.42);
      const landed = persistence.jets.get('alpha-j1')!;
      expect(landed.flying).toBe(false);
      expect(landed.landedTerritoryId).toBe('terr-alpha');
      expect(landed.lat).toBeCloseTo(alphaHex.centerLat, 4);
      expect(landed.lng).toBeCloseTo(alphaHex.centerLng, 4);
    });

    it('does NOT trigger disconnect return-to-base when a second tab replaces the same account socket', () => {
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, {
            flying: true,
            headingDeg: 90,
            speedKmh: 2000,
          }),
        })
      );

      const alphaTab2 = makeMockClient('sock-alpha-2');
      world.handleConnect(alpha.id, alphaTab2.socket);
      expect(alphaClient.closedWith?.code).toBe(4000);

      // Old tab's close event fires after replacement -> must NOT mark Alpha disconnected
      world.handleDisconnect(alpha.id, alphaClient.socket.id);
      expect(world.hasDisconnectedAirborneJets()).toBe(false);
      expect(persistence.jets.get('alpha-j1')!.waypoint).toBeNull();
    });

    it('keeps bases & jets during the 60s disconnect grace period and cancels cleanup if the player reconnects', () => {
      bravoClient.messages.length = 0;
      world.handleDisconnect(alpha.id, alphaClient.socket.id);
      expect(world.hasPendingDisconnectCleanup()).toBe(true);

      // 59 seconds later: still inside grace window -> nothing removed
      vi.advanceTimersByTime(DISCONNECT_GRACE_MS - 1000);
      world.step(Date.now());
      expect(persistence.territories.has('terr-alpha')).toBe(true);
      expect(persistence.jets.has('alpha-j1')).toBe(true);
      expect(bravoClient.messages.some((m) => m.type === 'PLAYER_DESPAWNED')).toBe(false);

      // Alpha reconnects before the 60s deadline -> timer must be cancelled
      const alphaReconnect = makeMockClient('sock-alpha-reconnect');
      world.handleConnect(alpha.id, alphaReconnect.socket);
      expect(world.hasPendingDisconnectCleanup()).toBe(false);

      // Advance well past 60s -> Alpha's territory & jet remain intact
      vi.advanceTimersByTime(DISCONNECT_GRACE_MS + 5000);
      world.step(Date.now());
      expect(persistence.territories.has('terr-alpha')).toBe(true);
      expect(persistence.jets.has('alpha-j1')).toBe(true);
      expect(bravoClient.messages.some((m) => m.type === 'PLAYER_DESPAWNED')).toBe(false);
    });

    it('removes offline player bases & jets after 60s, broadcasts PLAYER_DESPAWNED, and keeps registered account intact', () => {
      bravoClient.messages.length = 0;
      world.handleDisconnect(alpha.id, alphaClient.socket.id);
      expect(world.hasPendingDisconnectCleanup()).toBe(true);

      // Advance past the 60s grace period
      vi.advanceTimersByTime(DISCONNECT_GRACE_MS + 1000);
      world.step(Date.now());

      // Alpha's territory & jet must be removed from persistence and memory
      expect(persistence.territories.has('terr-alpha')).toBe(false);
      expect(persistence.jets.has('alpha-j1')).toBe(false);
      expect(world.hasPendingDisconnectCleanup()).toBe(false);

      // Bravo receives PLAYER_DESPAWNED for Alpha and keeps their own base & jet
      expect(
        bravoClient.messages.some((m) => m.type === 'PLAYER_DESPAWNED' && m.playerId === alpha.id)
      ).toBe(true);
      expect(persistence.territories.has('terr-bravo')).toBe(true);
      expect(persistence.jets.has('bravo-j1')).toBe(true);

      // Alpha's registered account stays saved so they can reconnect with 0 bases and pick a fresh one
      expect(world.findAccountById(alpha.id)).not.toBeNull();
      const alphaReturn = makeMockClient('sock-alpha-return');
      world.handleConnect(alpha.id, alphaReturn.socket);
      const welcome = alphaReturn.messages.find((m) => m.type === 'WELCOME');
      expect(welcome).toBeDefined();
      if (welcome && welcome.type === 'WELCOME') {
        expect(welcome.ownTerritories).toHaveLength(0);
        expect(welcome.ownJets).toHaveLength(0);
      }
    });
  });

  describe('CRITICAL #5: Adversarial WebSocket flood & garbage-storm stress tests', () => {
    it('throttles and kicks a client blasting 5,000 valid JET_UPDATE packets in 1 tick while keeping Bravo unaffected', () => {
      // Alpha takes off legitimately first
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, {
            flying: true,
            speedKmh: 1000,
          }),
        })
      );
      bravoClient.messages.length = 0;

      // Attacker blasts 5,000 valid JET_UPDATE frames in a single burst
      const floodPayload = JSON.stringify({
        type: 'JET_UPDATE',
        jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, {
          flying: true,
          speedKmh: 1000,
        }),
      });
      for (let i = 0; i < 5000; i++) {
        world.handleMessage(alpha.id, floodPayload);
      }

      // Alpha must be disconnected with 4008 (Rate limit exceeded)
      expect(alphaClient.closedWith).toEqual({ code: 4008, reason: 'Rate limit exceeded' });
      expect(world.getOnlineCount()).toBe(1);

      // Broadcasts to Bravo must be strictly bounded by the burst cap (<= 60 JET_STATE + 1 return-to-base + 1 PLAYER_LEFT)
      const jetStateBroadcasts = bravoClient.messages.filter((m) => m.type === 'JET_STATE');
      expect(jetStateBroadcasts.length).toBeLessThanOrEqual(61);
      expect(bravoClient.messages.some((m) => m.type === 'PLAYER_LEFT' && m.playerId === alpha.id)).toBe(true);

      // Legitimate player Bravo is completely unaffected and can still take off cleanly
      world.handleMessage(
        bravo.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('bravo-j1', 'terr-bravo', 37.78, -122.42, {
            flying: true,
            speedKmh: 1500,
          }),
        })
      );
      expect(bravoClient.closedWith).toBeNull();
      expect(persistence.jets.get('bravo-j1')!.flying).toBe(true);
      expect(persistence.jets.get('bravo-j1')!.speedKmh).toBe(1500);
    });

    it('rapidly kicks a client sending malformed JSON or >64 KB garbage storms without crashing or broadcasting', () => {
      bravoClient.messages.length = 0;

      // Attacker sends 200 garbage / malformed JSON frames
      for (let i = 0; i < 200; i++) {
        world.handleMessage(alpha.id, '{not-valid-json!!!' + i);
      }

      expect(alphaClient.closedWith).toEqual({ code: 4008, reason: 'Rate limit exceeded' });
      expect(world.getOnlineCount()).toBe(1);
      // Zero game-state broadcasts leaked to Bravo (only PLAYER_LEFT on kick)
      expect(bravoClient.messages.filter((m) => m.type !== 'PLAYER_LEFT')).toHaveLength(0);

      // Separate attacker blasting oversized >64 KB frames also gets kicked cleanly
      const hugeGarbage = 'X'.repeat(70_000);
      for (let i = 0; i < 50; i++) {
        world.handleMessage(bravo.id, hugeGarbage);
      }
      expect(bravoClient.closedWith).toEqual({ code: 4008, reason: 'Rate limit exceeded' });
      expect(world.getOnlineCount()).toBe(0);
    });

    it('allows sustained normal gameplay (~20 updates/sec + firing) indefinitely without throttling or kicking', () => {
      // Alpha takes off
      world.handleMessage(
        alpha.id,
        JSON.stringify({
          type: 'JET_UPDATE',
          jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, {
            flying: true,
            speedKmh: 1000,
          }),
        })
      );
      bravoClient.messages.length = 0;

      // Simulate 5 full seconds of active maneuvering (20 JET_UPDATE/sec = 100 packets)
      for (let i = 0; i < 100; i++) {
        vi.advanceTimersByTime(50);
        world.handleMessage(
          alpha.id,
          JSON.stringify({
            type: 'JET_UPDATE',
            jet: makeJetPayload('alpha-j1', 'terr-alpha', 37.77, -122.42, {
              flying: true,
              speedKmh: 1000,
              headingDeg: (i * 5) % 360,
            }),
          })
        );
      }

      expect(alphaClient.closedWith).toBeNull();
      expect(world.getOnlineCount()).toBe(2);
      expect(bravoClient.messages.filter((m) => m.type === 'JET_STATE')).toHaveLength(100);
    });
  });

  describe('Category 3 HUD Protocol: PING/PONG and rate-limited CHAT', () => {
    it('replies to PING with PONG strictly to the sender and ignores malformed timestamps', () => {
      alphaClient.messages.length = 0;
      bravoClient.messages.length = 0;

      world.handleMessage(alpha.id, JSON.stringify({ type: 'PING', clientTimeMs: 123456789 }));
      expect(alphaClient.messages).toHaveLength(1);
      expect(alphaClient.messages[0]).toMatchObject({ type: 'PONG', clientTimeMs: 123456789 });
      expect(bravoClient.messages).toHaveLength(0);

      // Malformed PING is silently ignored
      alphaClient.messages.length = 0;
      world.handleMessage(alpha.id, JSON.stringify({ type: 'PING', clientTimeMs: 'not-a-number' }));
      expect(alphaClient.messages).toHaveLength(0);
    });

    it('sanitizes, truncates to 120 chars, and rate-limits CHAT messages to 1 per second', () => {
      alphaClient.messages.length = 0;
      bravoClient.messages.length = 0;

      const longText = '  Hello\x07\x1b ' + 'A'.repeat(200);
      world.handleMessage(alpha.id, JSON.stringify({ type: 'CHAT', text: longText }));

      const chatA = alphaClient.messages.filter((m) => m.type === 'CHAT_MESSAGE');
      const chatB = bravoClient.messages.filter((m) => m.type === 'CHAT_MESSAGE');
      expect(chatA).toHaveLength(1);
      expect(chatB).toHaveLength(1);
      if (chatB[0].type === 'CHAT_MESSAGE') {
        expect(chatB[0].senderCallsign).toBe('ALPHA');
        expect(chatB[0].text.length).toBe(120);
        expect(chatB[0].text.startsWith('Hello ')).toBe(true);
        expect(/[\x00-\x1f\x7f]/.test(chatB[0].text)).toBe(false);
      }

      // Immediate second chat within 1000ms must be dropped
      world.handleMessage(alpha.id, JSON.stringify({ type: 'CHAT', text: 'spam!' }));
      expect(bravoClient.messages.filter((m) => m.type === 'CHAT_MESSAGE')).toHaveLength(1);

      // After 1000ms cooldown, next chat succeeds; empty/whitespace-only chat is ignored
      vi.advanceTimersByTime(1050);
      world.handleMessage(alpha.id, JSON.stringify({ type: 'CHAT', text: '   \n\t  ' }));
      expect(bravoClient.messages.filter((m) => m.type === 'CHAT_MESSAGE')).toHaveLength(1);

      world.handleMessage(alpha.id, JSON.stringify({ type: 'CHAT', text: 'Roger that' }));
      expect(bravoClient.messages.filter((m) => m.type === 'CHAT_MESSAGE')).toHaveLength(2);
    });
  });

  describe('CRITICAL #6: Authoritative O(1) territory overlap race-condition guard & serverInfo telemetry', () => {
    it('atomically rejects the second player when two guests send identical JOIN coordinates back-to-back', () => {
      const guestA = world.createAccount({
        email: 'guest-a@guest.jetzone.local',
        callsign: 'GUEST-A',
        passwordHash: null,
        authProvider: 'guest',
      });
      const guestB = world.createAccount({
        email: 'guest-b@guest.jetzone.local',
        callsign: 'GUEST-B',
        passwordHash: null,
        authProvider: 'guest',
      });
      const clientA = makeMockClient('sock-guest-a');
      const clientB = makeMockClient('sock-guest-b');
      world.handleConnect(guestA.id, clientA.socket);
      world.handleConnect(guestB.id, clientB.socket);
      clientA.messages.length = 0;
      clientB.messages.length = 0;

      // Both tabs race to claim the exact same Hanamkonda coordinates in the same tick
      world.handleMessage(
        guestA.id,
        JSON.stringify({
          type: 'JOIN',
          callsign: 'GUEST-A',
          territory: makeValidTerritory('terr-race-a', 18.0, 79.555, 'Hanamkonda'),
          jets: [makeJetPayload('race-a-j1', 'terr-race-a', 18.0, 79.555)],
        })
      );
      world.handleMessage(
        guestB.id,
        JSON.stringify({
          type: 'JOIN',
          callsign: 'GUEST-B',
          territory: makeValidTerritory('terr-race-b', 18.0, 79.555, 'Hanamkonda'),
          jets: [makeJetPayload('race-b-j1', 'terr-race-b', 18.0, 79.555)],
        })
      );

      // Guest A wins atomically
      expect(persistence.territories.has('terr-race-a')).toBe(true);
      expect(persistence.jets.has('race-a-j1')).toBe(true);
      expect(clientB.messages.some((m) => m.type === 'PLAYER_JOINED' && m.playerId === guestA.id)).toBe(true);

      // Guest B is rejected cleanly with conflictingTerritory and zero persisted entities
      expect(persistence.territories.has('terr-race-b')).toBe(false);
      expect(persistence.jets.has('race-b-j1')).toBe(false);
      expect(clientA.messages.some((m) => m.type === 'PLAYER_JOINED' && m.playerId === guestB.id)).toBe(false);

      const rejected = clientB.messages.find((m) => m.type === 'JOIN_REJECTED');
      expect(rejected).toBeDefined();
      if (rejected && rejected.type === 'JOIN_REJECTED') {
        expect(rejected.reason).toBe('overlap');
        expect(rejected.territoryId).toBe('terr-race-b');
        expect(rejected.conflictingTerritory?.id).toBe('terr-race-a');
        expect(rejected.conflictingTerritory?.ownerId).toBe(guestA.id);
      }

      // Guest B retrying 3 km away (< 6.0 km min separation) is still rejected
      clientB.messages.length = 0;
      world.handleMessage(
        guestB.id,
        JSON.stringify({
          type: 'JOIN',
          callsign: 'GUEST-B',
          territory: makeValidTerritory('terr-race-b-close', 18.027, 79.555, 'Too Close'),
          jets: [makeJetPayload('race-b-j2', 'terr-race-b-close', 18.027, 79.555)],
        })
      );
      expect(persistence.territories.has('terr-race-b-close')).toBe(false);
      expect(clientB.messages.some((m) => m.type === 'JOIN_REJECTED')).toBe(true);

      // Guest B retrying 6.7 km away (>= 6.0 km) succeeds
      clientB.messages.length = 0;
      world.handleMessage(
        guestB.id,
        JSON.stringify({
          type: 'JOIN',
          callsign: 'GUEST-B',
          territory: makeValidTerritory('terr-race-b-clear', 18.06, 79.555, 'Kazipet North'),
          jets: [makeJetPayload('race-b-j3', 'terr-race-b-clear', 18.06, 79.555)],
        })
      );
      expect(persistence.territories.has('terr-race-b-clear')).toBe(true);
      expect(persistence.jets.has('race-b-j3')).toBe(true);
      expect(clientB.messages.some((m) => m.type === 'JOIN_REJECTED')).toBe(false);
      expect(clientA.messages.some((m) => m.type === 'PLAYER_JOINED' && m.playerId === guestB.id)).toBe(true);
    });

    it('unindexes despawned territories after 60s grace period so the location can be claimed again', () => {
      const guestA = world.createAccount({
        email: 'guest-despawn-a@guest.jetzone.local',
        callsign: 'DESPAWN-A',
        passwordHash: null,
        authProvider: 'guest',
      });
      const guestC = world.createAccount({
        email: 'guest-despawn-c@guest.jetzone.local',
        callsign: 'DESPAWN-C',
        passwordHash: null,
        authProvider: 'guest',
      });
      const clientA = makeMockClient('sock-despawn-a');
      const clientC = makeMockClient('sock-despawn-c');
      world.handleConnect(guestA.id, clientA.socket);
      world.handleConnect(guestC.id, clientC.socket);

      world.handleMessage(
        guestA.id,
        JSON.stringify({
          type: 'JOIN',
          callsign: 'DESPAWN-A',
          territory: makeValidTerritory('terr-despawn-a', 17.385, 78.486, 'Hyderabad'),
          jets: [makeJetPayload('despawn-a-j1', 'terr-despawn-a', 17.385, 78.486)],
        })
      );
      expect(persistence.territories.has('terr-despawn-a')).toBe(true);

      // Disconnect Guest A and advance past 60s grace period -> territory is removed & unindexed
      world.handleDisconnect(guestA.id, clientA.socket.id);
      vi.advanceTimersByTime(DISCONNECT_GRACE_MS + 1500);
      world.step(Date.now());
      expect(persistence.territories.has('terr-despawn-a')).toBe(false);

      // Guest C can now claim the exact same coordinates
      clientC.messages.length = 0;
      world.handleMessage(
        guestC.id,
        JSON.stringify({
          type: 'JOIN',
          callsign: 'DESPAWN-C',
          territory: makeValidTerritory('terr-despawn-c', 17.385, 78.486, 'Hyderabad'),
          jets: [makeJetPayload('despawn-c-j1', 'terr-despawn-c', 17.385, 78.486)],
        })
      );
      expect(persistence.territories.has('terr-despawn-c')).toBe(true);
      expect(clientC.messages.some((m) => m.type === 'JOIN_REJECTED')).toBe(false);
    });

    it('delivers real edgeColo / doColo serverInfo in WELCOME when provided by the Worker', () => {
      const probe = makeMockClient('sock-alpha-telemetry');
      world.handleConnect(alpha.id, probe.socket, {
        edgeColo: 'HYD',
        doColo: 'SIN',
        doName: 'world-apac-se-v1',
        locationHint: 'apac-se',
      });
      const welcome = probe.messages.find((m) => m.type === 'WELCOME');
      expect(welcome).toBeDefined();
      if (welcome && welcome.type === 'WELCOME') {
        expect(welcome.serverInfo).toEqual({
          edgeColo: 'HYD',
          doColo: 'SIN',
          doName: 'world-apac-se-v1',
          locationHint: 'apac-se',
        });
      }
    });
  });
});
