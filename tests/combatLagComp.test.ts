import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

function joinPilot(
  world: GameWorldCore,
  email: string,
  callsign: string,
  lat: number,
  lng: number,
  terrId: string,
  jetId: string
) {
  const acc = world.createAccount({
    email,
    callsign,
    passwordHash: null,
    authProvider: 'guest',
  });
  const sock = makeMockSocket(`sock-${callsign}`);
  world.handleConnect(acc.id, sock.socket);
  const hex = snapToWorldHex(lat, lng);
  world.handleMessage(
    acc.id,
    JSON.stringify({
      type: 'JOIN',
      callsign,
      territory: {
        id: terrId,
        name: `${callsign} Base`,
        centerLat: hex.centerLat,
        centerLng: hex.centerLng,
        areaKm2: hex.areaKm2,
        ring: hex.ring,
      },
      jets: [
        {
          id: jetId,
          parentTerritoryId: terrId,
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
  return { acc, sock, hex };
}

function updateJet(
  world: GameWorldCore,
  ownerId: string,
  jetId: string,
  terrId: string,
  lat: number,
  lng: number,
  headingDeg: number,
  speedKmh: number
) {
  world.handleMessage(
    ownerId,
    JSON.stringify({
      type: 'JET_UPDATE',
      jet: {
        id: jetId,
        parentTerritoryId: terrId,
        label: 'J1',
        lat,
        lng,
        headingDeg,
        speedKmh,
        turnRateDegPerSec: 0,
        flying: true,
        hp: 100,
        maxHp: 100,
        boostPhase: 'ready',
        boostTimerSec: 15,
        waypoint: null,
        timestampMs: Date.now(),
      },
    })
  );
}

describe('Combat Hit Registration, Zero-Delay Shots, Lag Compensation & Spatial Grid', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('registers close-range human-vs-human hits IMMEDIATELY inside SHOT_FIRED even after 30s idle (no stale lastSimMs teleport)', () => {
    const world = new GameWorldCore(createMemoryPersistence(), {
      bots: { maxActiveBots: 0 }, // Pure human vs human (no bandit keeping simTimer alive)
    });

    const alpha = joinPilot(world, 'a@test.dev', 'ALPHA', 18.0, 79.5, 't-a', 'a-j1');
    const bravo = joinPilot(world, 'b@test.dev', 'BRAVO', 18.0, 79.65, 't-b', 'b-j1');

    // Simulate 30 full seconds of idle time with no bullets and no bots (lastSimMs is 30s stale!)
    vi.advanceTimersByTime(30_000);
    expect(world.hasActiveSimulation()).toBe(false);

    // Position Alpha at (18.000, 79.500) facing North and Bravo 0.45 km directly ahead
    const targetLat = 18.0 + 0.45 / 111.32;
    updateJet(world, alpha.acc.id, 'a-j1', 't-a', 18.0, 79.5, 0, 2000);
    updateJet(world, bravo.acc.id, 'b-j1', 't-b', targetLat, 79.5, 90, 2000);

    // Alpha fires straight North with 120ms RTT -> immediate zero-delay catchup registers hit BEFORE world.step()!
    world.handleMessage(
      alpha.acc.id,
      JSON.stringify({
        type: 'SHOT_FIRED',
        shot: {
          jetId: 'a-j1',
          lat: 18.0,
          lng: 79.5,
          headingDeg: 0,
          speedKmh: 14000,
          rttMs: 120,
          timestampMs: Date.now(),
        },
      })
    );

    const immediateHits = alpha.sock.messages.filter((m) => m.type === 'JET_HIT');
    expect(immediateHits).toHaveLength(1);
    if (immediateHits[0].type === 'JET_HIT') {
      expect(immediateHits[0].hit.jetId).toBe('b-j1');
      expect(immediateHits[0].hit.hp).toBe(95);
    }
  });

  it('uses server-side lag compensation rewind to hit an 8,000 km/h moving jet under 240ms RTT where the shooter aimed', () => {
    const world = new GameWorldCore(createMemoryPersistence(), {
      bots: { maxActiveBots: 0 },
    });

    const alpha = joinPilot(world, 'a2@test.dev', 'ALPHA', 18.0, 79.5, 't-a', 'a-j1');
    const bravo = joinPilot(world, 'b2@test.dev', 'BRAVO', 18.0, 79.65, 't-b', 'b-j1');

    const baseLat = 18.05;
    const baseLng = 79.5;
    const cosLat = Math.cos((baseLat * Math.PI) / 180);
    const kmToLng = (km: number) => km / (111.32 * cosLat);

    // Bravo flies East at 8,000 km/h (2.222 km/sec) over 500ms, sending JET_UPDATE every 50ms
    // At t=350ms, Bravo is at +0.778 km East. By t=500ms, Bravo has moved to +1.111 km East (0.333 km further!)
    for (let step = 0; step <= 10; step++) {
      const tSec = step * 0.05;
      const eastKm = (8000 / 3600) * tSec;
      updateJet(world, bravo.acc.id, 'b-j1', 't-b', baseLat, baseLng + kmToLng(eastKm), 90, 8000);
      if (step < 10) vi.advanceTimersByTime(50);
    }

    // At t=500ms, Bravo is at +1.111 km East, while 155ms ago (rewind for 240ms RTT = 120+35 = 155ms)
    // Bravo was at +0.767 km East (near 0.20 km East of center if aiming at trailing tail edge).
    // Aim a shot from 0.8 km South of Bravo's rewound position (+0.20 km East = left wingtip of rewound pose,
    // which is 0.91 km BEHIND Bravo's current non-rewound position -> would 100% MISS without lag comp!).
    const rewoundEastKm = (8000 / 3600) * (0.5 - 0.155); // ~0.767 km
    const aimEastKm = rewoundEastKm - 0.52; // Inside rewound fuselage/tail (0.52 <= 0.63), but 0.86 km behind live pos (> 0.63)!
    const shooterLat = baseLat - 0.8 / 111.32;
    const aimLng = baseLng + kmToLng(aimEastKm);

    updateJet(world, alpha.acc.id, 'a-j1', 't-a', shooterLat, aimLng, 0, 2000);

    // First verify: WITHOUT rttMs (0 rewind), this shot misses Bravo's current live position
    world.handleMessage(
      alpha.acc.id,
      JSON.stringify({
        type: 'SHOT_FIRED',
        shot: {
          jetId: 'a-j1',
          lat: shooterLat,
          lng: aimLng,
          headingDeg: 0,
          speedKmh: 14000,
          rttMs: 0,
          timestampMs: Date.now(),
        },
      })
    );
    for (let i = 0; i < 12; i++) {
      vi.advanceTimersByTime(33);
      world.step(Date.now());
    }
    expect(alpha.sock.messages.filter((m) => m.type === 'JET_HIT')).toHaveLength(0);

    // Now advance Bravo smoothly and fire WITH rttMs: 240 (155ms lag-comp rewind)
    vi.advanceTimersByTime(100);
    for (let step = 0; step <= 10; step++) {
      const tSec = step * 0.05;
      const eastKm = (8000 / 3600) * tSec;
      updateJet(world, bravo.acc.id, 'b-j1', 't-b', baseLat + 0.01, baseLng + kmToLng(eastKm), 90, 8000);
      if (step < 10) vi.advanceTimersByTime(50);
    }

    const shooterLat2 = baseLat + 0.01 - 0.8 / 111.32;
    updateJet(world, alpha.acc.id, 'a-j1', 't-a', shooterLat2, aimLng, 0, 2000);
    world.handleMessage(
      alpha.acc.id,
      JSON.stringify({
        type: 'SHOT_FIRED',
        shot: {
          jetId: 'a-j1',
          lat: shooterLat2,
          lng: aimLng,
          headingDeg: 0,
          speedKmh: 14000,
          rttMs: 240,
          timestampMs: Date.now(),
        },
      })
    );
    for (let i = 0; i < 12; i++) {
      vi.advanceTimersByTime(33);
      world.step(Date.now());
    }

    const hits = alpha.sock.messages.filter((m) => m.type === 'JET_HIT');
    expect(hits.length).toBeGreaterThanOrEqual(1);
  });

  it('strictly caps lag-compensation rewind at <= 250ms against spoofed rttMs (anti-cheat)', () => {
    const world = new GameWorldCore(createMemoryPersistence(), {
      bots: { maxActiveBots: 0 },
    });

    const alpha = joinPilot(world, 'a3@test.dev', 'ALPHA', 18.0, 79.5, 't-a', 'a-j1');
    const bravo = joinPilot(world, 'b3@test.dev', 'BRAVO', 18.0, 79.65, 't-b', 'b-j1');

    const baseLat = 18.05;
    const baseLng = 79.5;
    const cosLat = Math.cos((baseLat * Math.PI) / 180);
    const kmToLng = (km: number) => km / (111.32 * cosLat);

    // Bravo flies East for 1.5 seconds (at 8,000 km/h -> moves 3.33 km East)
    for (let step = 0; step <= 15; step++) {
      const eastKm = (8000 / 3600) * (step * 0.1);
      updateJet(world, bravo.acc.id, 'b-j1', 't-b', baseLat, baseLng + kmToLng(eastKm), 90, 8000);
      if (step < 15) vi.advanceTimersByTime(100);
    }

    // Attacker tries to spoof rttMs: 999999 to shoot where Bravo was 1.5 seconds ago (0 km East)
    const shooterLat = baseLat - 0.5 / 111.32;
    updateJet(world, alpha.acc.id, 'a-j1', 't-a', shooterLat, baseLng, 0, 2000);
    world.handleMessage(
      alpha.acc.id,
      JSON.stringify({
        type: 'SHOT_FIRED',
        shot: {
          jetId: 'a-j1',
          lat: shooterLat,
          lng: baseLng,
          headingDeg: 0,
          speedKmh: 14000,
          rttMs: 999_999,
          timestampMs: Date.now(),
        },
      })
    );
    for (let i = 0; i < 15; i++) {
      vi.advanceTimersByTime(33);
      world.step(Date.now());
    }

    expect(alpha.sock.messages.filter((m) => m.type === 'JET_HIT')).toHaveLength(0);
  });

  it('tracks moving jets cleanly across O(1) spatial jetGrid cell boundaries', () => {
    const world = new GameWorldCore(createMemoryPersistence(), {
      bots: { maxActiveBots: 0 },
    });

    const alpha = joinPilot(world, 'a4@test.dev', 'ALPHA', 18.0, 79.5, 't-a', 'a-j1');
    const bravo = joinPilot(world, 'b4@test.dev', 'BRAVO', 18.0, 79.65, 't-b', 'b-j1');

    // Fly both jets across multiple 0.15-deg (~16.7 km) spatial grid cells smoothly
    let lat = 18.0;
    for (let i = 0; i < 30; i++) {
      lat += 0.015; // ~1.67 km per 1s step (~6,000 km/h) -> total 50 km across 3+ grid cells
      updateJet(world, alpha.acc.id, 'a-j1', 't-a', lat, 79.5, 0, 6000);
      updateJet(world, bravo.acc.id, 'b-j1', 't-b', lat + 0.008, 79.5, 0, 6000);
      vi.advanceTimersByTime(1000);
    }

    // Fire after crossing 3 spatial grid cells -> must still register hit reliably!
    world.handleMessage(
      alpha.acc.id,
      JSON.stringify({
        type: 'SHOT_FIRED',
        shot: {
          jetId: 'a-j1',
          lat,
          lng: 79.5,
          headingDeg: 0,
          speedKmh: 14000,
          rttMs: 80,
          timestampMs: Date.now(),
        },
      })
    );
    for (let i = 0; i < 15; i++) {
      vi.advanceTimersByTime(33);
      world.step(Date.now());
    }

    expect(alpha.sock.messages.filter((m) => m.type === 'JET_HIT').length).toBeGreaterThanOrEqual(1);
  });
});
