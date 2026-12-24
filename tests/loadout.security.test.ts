import { describe, expect, it } from 'vitest';
import {
  ClientSocket,
  GameWorldCore,
  PersistedWorldSnapshot,
  UserAccount,
  UserSession,
  WorldPersistence,
} from '../server/gameWorld';
import { handleAuthRequest } from '../server/auth';
import type { NetJetState, NetTerritory, ServerMessage } from '../src/netProtocol';
import { DEFAULT_AIRCRAFT_ID, DEFAULT_SKIN_ID } from '../src/aircraftCatalog';

function createMemoryPersistence(): WorldPersistence & {
  savedAccounts: Map<string, UserAccount>;
  savedJets: Map<string, NetJetState>;
} {
  const savedAccounts = new Map<string, UserAccount>();
  const savedSessions = new Map<string, UserSession>();
  const savedTerritories = new Map<string, NetTerritory>();
  const savedJets = new Map<string, NetJetState>();

  return {
    savedAccounts,
    savedJets,
    loadAll(): PersistedWorldSnapshot {
      return {
        accounts: Array.from(savedAccounts.values()),
        sessions: Array.from(savedSessions.values()),
        territories: Array.from(savedTerritories.values()),
        jets: Array.from(savedJets.values()),
      };
    },
    saveAccount(account: UserAccount): void {
      savedAccounts.set(account.id, { ...account });
    },
    deleteAccount(id: string): void {
      savedAccounts.delete(id);
    },
    saveSession(session: UserSession): void {
      savedSessions.set(session.tokenHash, { ...session });
    },
    deleteSession(tokenHash: string): void {
      savedSessions.delete(tokenHash);
    },
    deleteSessionsForUser(userId: string): void {
      for (const [k, s] of savedSessions) {
        if (s.userId === userId) savedSessions.delete(k);
      }
    },
    saveTerritory(territory: NetTerritory): void {
      savedTerritories.set(territory.id, { ...territory });
    },
    deleteTerritory(id: string): void {
      savedTerritories.delete(id);
    },
    saveJet(jet: NetJetState): void {
      savedJets.set(jet.id, { ...jet });
    },
    deleteJet(id: string): void {
      savedJets.delete(id);
    },
  };
}

function createMockSocket(id: string): ClientSocket & { messages: ServerMessage[] } {
  const messages: ServerMessage[] = [];
  return {
    id,
    messages,
    send(payload: string): void {
      messages.push(JSON.parse(payload) as ServerMessage);
    },
  };
}

describe('Aircraft Loadout Sync & Security (Authoritative WS + REST)', () => {
  it('validates SET_LOADOUT in O(1), updates owned jets, persists, broadcasts, and rejects forged payloads', () => {
    const persistence = createMemoryPersistence();
    const world = new GameWorldCore(persistence);

    const p1 = world.createAccount({
      email: 'ace@example.com',
      callsign: 'ACE',
      passwordHash: null,
      authProvider: 'email',
    });
    const p2 = world.createAccount({
      email: 'rival@example.com',
      callsign: 'RIVAL',
      passwordHash: null,
      authProvider: 'email',
    });

    const sock1 = createMockSocket('s1');
    const sock2 = createMockSocket('s2');
    world.handleConnect(p1.id, sock1);
    world.handleConnect(p2.id, sock2);

    // P1 joins with a starter base and jet on land (Hyderabad)
    const terrId = `${p1.id}-t1`;
    const jetId = `${p1.id}-j1`;
    world.handleMessage(
      p1.id,
      JSON.stringify({
        type: 'JOIN',
        callsign: 'ACE',
        territory: {
          id: terrId,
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
            id: jetId,
            parentTerritoryId: terrId,
            label: 'J1',
            lat: 17.385,
            lng: 78.4867,
            headingDeg: 0,
            speedKmh: 0,
            turnRateDegPerSec: 0,
            flying: false,
            hp: 100,
            maxHp: 100,
            boostPhase: 'ready',
            boostTimerSec: 15,
            waypoint: null,
            aircraftId: 'evil-injected',
            skinId: '<script>',
            timestampMs: Date.now(),
          },
        ],
      })
    );

    // Server must ignore tampered JOIN aircraft/skin and stamp authoritative defaults
    expect(persistence.savedJets.get(jetId)?.aircraftId).toBe(DEFAULT_AIRCRAFT_ID);
    expect(persistence.savedJets.get(jetId)?.skinId).toBe(DEFAULT_SKIN_ID);

    sock1.messages.length = 0;
    sock2.messages.length = 0;

    // Attacker tries to set an invalid / cross-airframe loadout
    world.handleMessage(
      p1.id,
      JSON.stringify({
        type: 'SET_LOADOUT',
        aircraftId: 'apex-strike',
        skinId: 'crimson-bandit', // belongs to interceptor-mk1, not apex-strike
      })
    );
    expect(sock1.messages).toHaveLength(0);
    expect(sock2.messages).toHaveLength(0);
    expect(persistence.savedAccounts.get(p1.id)?.activeSkinId).toBe(DEFAULT_SKIN_ID);

    // Legitimate switch to Black Ops military livery
    world.handleMessage(
      p1.id,
      JSON.stringify({
        type: 'SET_LOADOUT',
        aircraftId: 'apex-strike',
        skinId: 'black-ops',
      })
    );

    expect(persistence.savedAccounts.get(p1.id)?.activeAircraftId).toBe('apex-strike');
    expect(persistence.savedAccounts.get(p1.id)?.activeSkinId).toBe('black-ops');
    expect(persistence.savedJets.get(jetId)?.aircraftId).toBe('apex-strike');
    expect(persistence.savedJets.get(jetId)?.skinId).toBe('black-ops');

    // Both players receive LOADOUT_UPDATED broadcast
    const b1 = sock1.messages.find((m) => m.type === 'LOADOUT_UPDATED');
    const b2 = sock2.messages.find((m) => m.type === 'LOADOUT_UPDATED');
    expect(b1).toEqual({
      type: 'LOADOUT_UPDATED',
      playerId: p1.id,
      aircraftId: 'apex-strike',
      skinId: 'black-ops',
    });
    expect(b2).toEqual(b1);

    // Tampered JET_UPDATE cannot spoof a different skin; server re-stamps authoritative loadout
    world.handleMessage(
      p1.id,
      JSON.stringify({
        type: 'JET_UPDATE',
        jet: {
          id: jetId,
          parentTerritoryId: terrId,
          label: 'J1',
          lat: 17.385,
          lng: 78.4867,
          headingDeg: 90,
          speedKmh: 0,
          turnRateDegPerSec: 0,
          flying: false,
          hp: 100,
          maxHp: 100,
          boostPhase: 'ready',
          boostTimerSec: 15,
          waypoint: null,
          aircraftId: 'interceptor-mk1',
          skinId: 'crimson-bandit',
          timestampMs: Date.now(),
        },
      })
    );
    expect(persistence.savedJets.get(jetId)?.aircraftId).toBe('apex-strike');
    expect(persistence.savedJets.get(jetId)?.skinId).toBe('black-ops');

    // Reconnect WELCOME returns persisted loadout
    const sock1Reconnect = createMockSocket('s1-b');
    world.handleConnect(p1.id, sock1Reconnect);
    const welcome = sock1Reconnect.messages.find((m) => m.type === 'WELCOME');
    expect(welcome && welcome.type === 'WELCOME' ? welcome.activeAircraftId : null).toBe('apex-strike');
    expect(welcome && welcome.type === 'WELCOME' ? welcome.activeSkinId : null).toBe('black-ops');
  });

  it('enforces auth, origin, and O(1) catalog validation on POST /api/auth/loadout', async () => {
    const persistence = createMemoryPersistence();
    const world = new GameWorldCore(persistence);
    const env = { APP_ORIGIN: 'https://jetzone.fun' };

    // Unauthenticated request -> 401
    const unauth = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/loadout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://jetzone.fun' },
        body: JSON.stringify({ aircraftId: 'apex-strike', skinId: 'desert-ops' }),
      }),
      world,
      env
    );
    expect(unauth.status).toBe(401);

    // Create guest session to get a real session cookie
    const guestRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/guest', {
        method: 'POST',
        headers: { Origin: 'https://jetzone.fun' },
      }),
      world,
      env
    );
    expect(guestRes.status).toBe(201);
    const setCookie = guestRes.headers.get('set-cookie') ?? '';
    const sessionCookie = setCookie.split(';')[0];
    expect(sessionCookie).toContain('jetzone_session=');

    // Cross-origin CSRF attempt -> 403
    const csrf = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/loadout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil-clone.example',
          Cookie: sessionCookie,
        },
        body: JSON.stringify({ aircraftId: 'apex-strike', skinId: 'desert-ops' }),
      }),
      world,
      env
    );
    expect(csrf.status).toBe(403);

    // Invalid skin -> 400
    const badSkin = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/loadout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://jetzone.fun',
          Cookie: sessionCookie,
        },
        body: JSON.stringify({ aircraftId: 'apex-strike', skinId: 'hacked-skin' }),
      }),
      world,
      env
    );
    expect(badSkin.status).toBe(400);

    // Valid loadout -> 200 and reflected in /api/auth/me
    const okRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/loadout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://jetzone.fun',
          Cookie: sessionCookie,
        },
        body: JSON.stringify({ aircraftId: 'apex-strike', skinId: 'military-olive' }),
      }),
      world,
      env
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { ok: boolean; user: { activeAircraftId: string; activeSkinId: string } };
    expect(okJson.ok).toBe(true);
    expect(okJson.user.activeAircraftId).toBe('apex-strike');
    expect(okJson.user.activeSkinId).toBe('military-olive');

    const meRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/me', {
        method: 'GET',
        headers: { Cookie: sessionCookie },
      }),
      world,
      env
    );
    const meJson = (await meRes.json()) as {
      user: { activeAircraftId: string; activeSkinId: string } | null;
    };
    expect(meJson.user?.activeAircraftId).toBe('apex-strike');
    expect(meJson.user?.activeSkinId).toBe('military-olive');
  });
});
