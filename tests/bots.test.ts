import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { snapToWorldHex } from '../src/hexGrid';
import {
  BOT_BANDIT_HP,
  BOT_FIRST_SPAWN_DELAY_MS,
  BOT_SPAWN_MAX_DIST_KM,
  BOT_SPAWN_MIN_DIST_KM,
  ClientSocket,
  GameWorldCore,
  PersistedWorldSnapshot,
  UserAccount,
  UserSession,
  WorldPersistence,
} from '../server/gameWorld';
import { isBotOwnerId, type NetJetState, type NetTerritory, type ServerMessage } from '../src/netProtocol';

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
}

function makeMockClient(id: string): MockClient {
  const client: MockClient = {
    messages: [],
    socket: {
      id,
      send(payload: string) {
        client.messages.push(JSON.parse(payload) as ServerMessage);
      },
      close() {
        // noop
      },
    },
  };
  return client;
}

function approxDistKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLatKm = (lat2 - lat1) * 111.32;
  const avgLatRad = (((lat1 + lat2) * 0.5) * Math.PI) / 180;
  const dLngKm = (lng2 - lng1) * 111.32 * Math.max(0.1, Math.cos(avgLatRad));
  return Math.hypot(dLatKm, dLngKm);
}

function bearingDeg(fromLat: number, fromLng: number, toLat: number, toLng: number): number {
  const avgLatRad = (((fromLat + toLat) * 0.5) * Math.PI) / 180;
  const dx = (toLng - fromLng) * Math.cos(avgLatRad);
  const dy = toLat - fromLat;
  return (((Math.atan2(dx, dy) * 180) / Math.PI) % 360 + 360) % 360;
}

function createAccount(world: GameWorldCore, prefix: string, callsign: string): UserAccount {
  return world.createAccount({
    email: `${prefix}@example.com`,
    callsign,
    passwordHash: 'hash',
    authProvider: 'email',
  });
}

function joinAndLaunch(
  world: GameWorldCore,
  userId: string,
  callsign: string,
  lat: number,
  lng: number,
  flying: boolean
): { terrId: string; jetId: string; centerLat: number; centerLng: number } {
  const hex = snapToWorldHex(lat, lng);
  const terrId = `${userId}-terr-1`;
  const jetId = `${userId}-j1`;
  world.handleMessage(
    userId,
    JSON.stringify({
      type: 'JOIN',
      callsign,
      territory: {
        id: terrId,
        name: 'Test Base',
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

  if (flying) {
    world.handleMessage(
      userId,
      JSON.stringify({
        type: 'JET_UPDATE',
        jet: {
          id: jetId,
          parentTerritoryId: terrId,
          label: 'J1',
          lat: hex.centerLat,
          lng: hex.centerLng,
          headingDeg: 0,
          speedKmh: 1500,
          turnRateDegPerSec: 0,
          flying: true,
          landedTerritoryId: null,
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

  return { terrId, jetId, centerLat: hex.centerLat, centerLng: hex.centerLng };
}

describe('Phase 1 — Lone-Pilot Enemy Bot Intercepts & Mission Alerts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('spawns Mission One Bandit near a lone airborne pilot without persisting bot to DB', () => {
    const persistence = new MemoryPersistence();
    const world = new GameWorldCore(persistence);
    const u1 = createAccount(world, 'u1', 'MAVERICK');
    const c1 = makeMockClient('s1');
    world.handleConnect(u1.id, c1.socket);

    const { centerLat, centerLng } = joinAndLaunch(world, u1.id, 'MAVERICK', 17.385, 78.4867, true);
    expect(world.getActiveBotCount()).toBe(0);
    expect(world.hasActiveSimulation()).toBe(true);

    // Advance past first spawn delay
    vi.advanceTimersByTime(BOT_FIRST_SPAWN_DELAY_MS + 100);
    world.step(Date.now());

    expect(world.getActiveBotCount()).toBe(1);

    const startMsg = c1.messages.find(
      (m): m is Extract<ServerMessage, { type: 'BOT_MISSION_START' }> =>
        m.type === 'BOT_MISSION_START'
    );
    expect(startMsg).toBeDefined();
    expect(startMsg!.mission.missionNumber).toBe(1);
    expect(startMsg!.mission.title).toBe('MISSION ONE');
    expect(startMsg!.mission.threatLevel).toBe('CRITICAL');
    expect(startMsg!.mission.objective).toBe('Destroy incoming enemy aircraft.');
    expect(startMsg!.mission.botJetIds).toHaveLength(1);
    expect(startMsg!.mission.botCallsigns).toEqual(['BANDIT-01']);

    const botStateMsg = c1.messages.find(
      (m): m is Extract<ServerMessage, { type: 'JET_STATE' }> =>
        m.type === 'JET_STATE' && isBotOwnerId(m.jet.ownerId)
    );
    expect(botStateMsg).toBeDefined();
    expect(botStateMsg!.jet.hp).toBe(BOT_BANDIT_HP);
    expect(botStateMsg!.jet.maxHp).toBe(BOT_BANDIT_HP);
    const spawnDist = approxDistKm(centerLat, centerLng, botStateMsg!.jet.lat, botStateMsg!.jet.lng);
    expect(spawnDist).toBeGreaterThanOrEqual(BOT_SPAWN_MIN_DIST_KM - 1);
    expect(spawnDist).toBeLessThanOrEqual(BOT_SPAWN_MAX_DIST_KM + 1);

    // Bot must NEVER be persisted into DB storage
    for (const persistedJet of persistence.jets.values()) {
      expect(isBotOwnerId(persistedJet.ownerId)).toBe(false);
    }
  });

  it('does NOT spawn a bot when another real player is nearby (O(1) spatial check)', () => {
    const persistence = new MemoryPersistence();
    const world = new GameWorldCore(persistence);
    const u1 = createAccount(world, 'u1', 'ALPHA');
    const u2 = createAccount(world, 'u2', 'BRAVO');
    const c1 = makeMockClient('s1');
    const c2 = makeMockClient('s2');
    world.handleConnect(u1.id, c1.socket);
    world.handleConnect(u2.id, c2.socket);

    joinAndLaunch(world, u1.id, 'ALPHA', 17.385, 78.4867, true);
    // Player 2 is ~15 km away (same ~55 km neighborhood)
    joinAndLaunch(world, u2.id, 'BRAVO', 17.5, 78.55, true);

    expect(world.isPlayerLone(u1.id, 17.385, 78.4867)).toBe(false);

    vi.advanceTimersByTime(BOT_FIRST_SPAWN_DELAY_MS + 500);
    world.step(Date.now());

    expect(world.getActiveBotCount()).toBe(0);
    expect(c1.messages.some((m) => m.type === 'BOT_MISSION_START')).toBe(false);
  });

  it('spawns 7s after coming online even while parked, orbits base without firing, then intercepts on takeoff', () => {
    const persistence = new MemoryPersistence();
    const world = new GameWorldCore(persistence);
    const u1 = createAccount(world, 'u1', 'PARKED1');
    const c1 = makeMockClient('s1');
    world.handleConnect(u1.id, c1.socket);

    expect(BOT_FIRST_SPAWN_DELAY_MS).toBe(7000);
    const { terrId, jetId, centerLat, centerLng } = joinAndLaunch(
      world,
      u1.id,
      'PARKED1',
      17.385,
      78.4867,
      false
    );

    vi.advanceTimersByTime(BOT_FIRST_SPAWN_DELAY_MS + 100);
    world.step(Date.now());

    // Bot spawns 7s after online even before takeoff
    expect(world.getActiveBotCount()).toBe(1);
    expect(c1.messages.some((m) => m.type === 'BOT_MISSION_START')).toBe(true);

    // Let bot fly in and revolve around base while player stays parked — must NEVER fire at parked jet
    let lastOrbitBot: NetJetState | null = null;
    for (let step = 0; step < 200; step++) {
      vi.advanceTimersByTime(200);
      world.step(Date.now());
      for (const m of c1.messages) {
        if (m.type === 'JET_STATE' && isBotOwnerId(m.jet.ownerId)) {
          lastOrbitBot = m.jet;
        }
      }
    }
    expect(world.getActiveBotCount()).toBe(1);
    expect(c1.messages.some((m) => m.type === 'SHOT_FIRED' && isBotOwnerId(m.shot.ownerId))).toBe(false);
    expect(lastOrbitBot).not.toBeNull();
    const orbitDist = approxDistKm(centerLat, centerLng, lastOrbitBot!.lat, lastOrbitBot!.lng);
    expect(orbitDist).toBeGreaterThanOrEqual(2.5);
    expect(orbitDist).toBeLessThanOrEqual(10);

    // The moment the player takes off, the bot breaks orbit, flies toward them, and fires
    world.handleMessage(
      u1.id,
      JSON.stringify({
        type: 'JET_UPDATE',
        jet: {
          id: jetId,
          parentTerritoryId: terrId,
          label: 'J1',
          lat: centerLat,
          lng: centerLng,
          headingDeg: 0,
          speedKmh: 1500,
          turnRateDegPerSec: 0,
          flying: true,
          landedTerritoryId: null,
          hp: 100,
          maxHp: 100,
          boostPhase: 'ready',
          boostTimerSec: 15,
          waypoint: null,
          timestampMs: Date.now(),
        },
      })
    );

    let firedAfterTakeoff = false;
    for (let step = 0; step < 80; step++) {
      vi.advanceTimersByTime(150);
      world.step(Date.now());
      if (c1.messages.some((m) => m.type === 'SHOT_FIRED' && isBotOwnerId(m.shot.ownerId))) {
        firedAfterTakeoff = true;
        break;
      }
    }
    expect(firedAfterTakeoff).toBe(true);
  });

  it('pursues the player, fires real cannon shots, and sends BOT_MISSION_COMPLETE when destroyed', () => {
    const persistence = new MemoryPersistence();
    const world = new GameWorldCore(persistence);
    const u1 = createAccount(world, 'u1', 'HUNTER');
    const c1 = makeMockClient('s1');
    world.handleConnect(u1.id, c1.socket);

    const { terrId, jetId, centerLat, centerLng } = joinAndLaunch(
      world,
      u1.id,
      'HUNTER',
      17.385,
      78.4867,
      true
    );

    vi.advanceTimersByTime(BOT_FIRST_SPAWN_DELAY_MS + 100);
    world.step(Date.now());
    expect(world.getActiveBotCount()).toBe(1);

    // Step simulation forward so the bot closes from ~18 km into <10 km firing range
    let botFired = false;
    let latestBotJet: NetJetState | null = null;
    for (let step = 0; step < 120; step++) {
      vi.advanceTimersByTime(200);
      world.step(Date.now());
      for (const m of c1.messages) {
        if (m.type === 'SHOT_FIRED' && isBotOwnerId(m.shot.ownerId)) {
          botFired = true;
        }
        if (m.type === 'JET_STATE' && isBotOwnerId(m.jet.ownerId)) {
          latestBotJet = m.jet;
        }
      }
      if (botFired && latestBotJet) break;
    }

    expect(botFired).toBe(true);
    expect(latestBotJet).not.toBeNull();

    // Move player within 3 km facing the bot and fire lethal shots (60 HP / 5 dmg = 12 hits)
    const aimHeading = bearingDeg(centerLat, centerLng, latestBotJet!.lat, latestBotJet!.lng);
    // Place player 2 km south-ish of bot aimed directly at it
    const shooterLat = latestBotJet!.lat - 0.015;
    const shooterLng = latestBotJet!.lng;
    const exactHeading = bearingDeg(shooterLat, shooterLng, latestBotJet!.lat, latestBotJet!.lng);
    world.handleMessage(
      u1.id,
      JSON.stringify({
        type: 'JET_UPDATE',
        jet: {
          id: jetId,
          parentTerritoryId: terrId,
          label: 'J1',
          lat: shooterLat,
          lng: shooterLng,
          headingDeg: exactHeading,
          speedKmh: 2000,
          turnRateDegPerSec: 0,
          flying: true,
          landedTerritoryId: null,
          hp: 100,
          maxHp: 100,
          boostPhase: 'ready',
          boostTimerSec: 15,
          waypoint: null,
          timestampMs: Date.now(),
        },
      })
    );
    expect(Number.isFinite(aimHeading)).toBe(true);

    let missionCompleted = false;
    for (let burst = 0; burst < 25 && !missionCompleted; burst++) {
      // Re-aim at latest bot position every shot
      const liveBotMsg = [...c1.messages]
        .reverse()
        .find(
          (m): m is Extract<ServerMessage, { type: 'JET_STATE' }> =>
            m.type === 'JET_STATE' && isBotOwnerId(m.jet.ownerId)
        );
      if (liveBotMsg) {
        latestBotJet = liveBotMsg.jet;
      }
      const h = bearingDeg(shooterLat, shooterLng, latestBotJet!.lat, latestBotJet!.lng);
      world.handleMessage(
        u1.id,
        JSON.stringify({
          type: 'SHOT_FIRED',
          shot: {
            jetId,
            lat: shooterLat,
            lng: shooterLng,
            headingDeg: h,
            speedKmh: 12000,
            timestampMs: Date.now(),
          },
        })
      );
      for (let tick = 0; tick < 10; tick++) {
        vi.advanceTimersByTime(33);
        world.step(Date.now());
      }
      missionCompleted = c1.messages.some((m) => m.type === 'BOT_MISSION_COMPLETE');
    }

    expect(missionCompleted).toBe(true);
    expect(world.getActiveBotCount()).toBe(0);

    const completeMsg = c1.messages.find(
      (m): m is Extract<ServerMessage, { type: 'BOT_MISSION_COMPLETE' }> =>
        m.type === 'BOT_MISSION_COMPLETE'
    )!;
    expect(completeMsg.mission.title).toBe('MISSION ONE COMPLETE');
    expect(completeMsg.mission.message.toLowerCase()).toContain('congratulations');
    expect(completeMsg.mission.message.toLowerCase()).toContain('base');
    expect(completeMsg.mission.message.toLowerCase()).toContain('recover');
    expect(completeMsg.mission.warning.toLowerCase()).toContain('random times');
    expect(completeMsg.mission.streak).toBe(1);

    // Destroying a bot must NEVER emit a fake TERRITORY_CAPTURED event
    expect(c1.messages.some((m) => m.type === 'TERRITORY_CAPTURED')).toBe(false);
  });

  it('despawns active bots cleanly when the target player disconnects', () => {
    const persistence = new MemoryPersistence();
    const world = new GameWorldCore(persistence);
    const u1 = createAccount(world, 'u1', 'LONER');
    const c1 = makeMockClient('s1');
    world.handleConnect(u1.id, c1.socket);

    joinAndLaunch(world, u1.id, 'LONER', 17.385, 78.4867, true);
    vi.advanceTimersByTime(BOT_FIRST_SPAWN_DELAY_MS + 100);
    world.step(Date.now());
    expect(world.getActiveBotCount()).toBe(1);

    world.handleDisconnect(u1.id, 's1');
    expect(world.getActiveBotCount()).toBe(0);
    expect(world.hasActiveBotsOrMissions()).toBe(false);
  });

  it('keeps human territory safe and deploys a fresh parked jet at base if a bot shoots down the player', () => {
    const persistence = new MemoryPersistence();
    const world = new GameWorldCore(persistence);
    const u1 = createAccount(world, 'u1', 'VICTIM');
    const c1 = makeMockClient('s1');
    world.handleConnect(u1.id, c1.socket);

    const { terrId } = joinAndLaunch(world, u1.id, 'VICTIM', 17.385, 78.4867, true);
    vi.advanceTimersByTime(BOT_FIRST_SPAWN_DELAY_MS + 100);
    world.step(Date.now());
    expect(world.getActiveBotCount()).toBe(1);

    // Let the bot chase and shoot down the stationary airborne jet (20 hits * 5 dmg = 100 HP)
    let captureMsg: Extract<ServerMessage, { type: 'TERRITORY_CAPTURED' }> | undefined;
    for (let step = 0; step < 600 && !captureMsg; step++) {
      vi.advanceTimersByTime(100);
      world.step(Date.now());
      captureMsg = c1.messages.find(
        (m): m is Extract<ServerMessage, { type: 'TERRITORY_CAPTURED' }> =>
          m.type === 'TERRITORY_CAPTURED'
      );
    }

    expect(captureMsg).toBeDefined();
    expect(isBotOwnerId(captureMsg!.capture.attackerOwnerId)).toBe(true);
    expect(captureMsg!.capture.capturedTerritory).toBeNull();
    expect(captureMsg!.capture.victimWipedOut).toBe(false);
    expect(captureMsg!.capture.spawnedJet).not.toBeNull();
    expect(captureMsg!.capture.spawnedJet!.ownerId).toBe(u1.id);
    expect(captureMsg!.capture.spawnedJet!.flying).toBe(false);
    expect(persistence.territories.get(terrId)?.ownerId).toBe(u1.id);
    expect(world.getActiveBotCount()).toBe(0);
  });
});
