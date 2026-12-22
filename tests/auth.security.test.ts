import { beforeEach, describe, expect, it } from 'vitest';
import {
  authenticateRequest,
  handleAuthRequest,
  hashPassword,
  isAllowedOrigin,
  resetAuthRateLimiterForTests,
  SESSION_COOKIE_NAME,
  verifyPassword,
} from '../server/auth';
import {
  GameWorldCore,
  GUEST_IDLE_TTL_MS,
  PersistedWorldSnapshot,
  UserAccount,
  UserSession,
  WorldPersistence,
} from '../server/gameWorld';
import type { NetJetState, NetTerritory } from '../src/netProtocol';

class AuthTestPersistence implements WorldPersistence {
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

describe('server/auth — strict password, session, origin, and rate-limit security tests', () => {
  let persistence: AuthTestPersistence;
  let world: GameWorldCore;

  beforeEach(() => {
    resetAuthRateLimiterForTests();
    persistence = new AuthTestPersistence();
    world = new GameWorldCore(persistence);
  });

  it('hashes passwords with PBKDF2-SHA256, verifies exact match, and rejects wrong or malformed hashes', async () => {
    const hash = await hashPassword('CorrectHorseBatteryStaple!');
    expect(hash.startsWith('pbkdf2$100000$')).toBe(true);
    expect(hash).not.toContain('CorrectHorseBatteryStaple!');

    expect(await verifyPassword('CorrectHorseBatteryStaple!', hash)).toBe(true);
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
    expect(await verifyPassword('CorrectHorseBatteryStaple!', 'plaintext$1$a$b')).toBe(false);
    expect(await verifyPassword('CorrectHorseBatteryStaple!', 'pbkdf2$100$aa$bb')).toBe(false); // iterations < 10_000
  });

  it('registers, issues HttpOnly session cookie (storing only SHA-256 hash), authenticates, and logs out cleanly', async () => {
    const regReq = new Request('https://jetzone.fun/api/auth/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://jetzone.fun',
      },
      body: JSON.stringify({
        email: 'pilot@jetzone.fun',
        password: 'SuperSecretPassword123',
        callsign: 'maverick',
      }),
    });

    const regRes = await handleAuthRequest(regReq, world, {});
    expect(regRes.status).toBe(201);
    const setCookie = regRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Secure');

    const rawToken = setCookie.split(';')[0].split('=')[1];
    expect(rawToken.length).toBeGreaterThanOrEqual(64);
    // Raw session token must NEVER be stored in plaintext
    expect(persistence.sessions.has(rawToken)).toBe(false);
    expect(persistence.sessions.size).toBe(1);

    // /api/auth/me succeeds with the cookie
    const user = await authenticateRequest(`${SESSION_COOKIE_NAME}=${rawToken}`, world);
    expect(user).not.toBeNull();
    expect(user?.email).toBe('pilot@jetzone.fun');
    expect(user?.callsign).toBe('MAVERICK');

    // Duplicate registration returns 409
    const dupRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://jetzone.fun' },
        body: JSON.stringify({ email: 'pilot@jetzone.fun', password: 'AnotherPassword123' }),
      }),
      world,
      {}
    );
    expect(dupRes.status).toBe(409);

    // Logout clears session from persistence and invalidates cookie immediately
    const logoutRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/logout', {
        method: 'POST',
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${rawToken}`,
          Origin: 'https://jetzone.fun',
        },
      }),
      world,
      {}
    );
    expect(logoutRes.status).toBe(200);
    expect(persistence.sessions.size).toBe(0);
    expect(await authenticateRequest(`${SESSION_COOKIE_NAME}=${rawToken}`, world)).toBeNull();
  });

  it('blocks cross-origin POST auth requests and cross-origin WebSocket upgrades (CSRF / CSWSH)', async () => {
    const evilPost = new Request('https://jetzone.fun/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil-attacker.example',
      },
      body: JSON.stringify({ email: 'a@b.com', password: 'password123' }),
    });
    const res = await handleAuthRequest(evilPost, world, {});
    expect(res.status).toBe(403);

    const evilWs = new Request('https://jetzone.fun/ws', {
      headers: { Origin: 'https://evil-attacker.example' },
    });
    expect(isAllowedOrigin(evilWs, {})).toBe(false);

    const legitWs = new Request('https://jetzone.fun/ws', {
      headers: { Origin: 'https://jetzone.fun' },
    });
    expect(isAllowedOrigin(legitWs, {})).toBe(true);
  });

  it('rejects weak/oversized passwords and enforces login and register rate limits (429)', async () => {
    // Weak password (< 8 chars) -> 400
    const weakRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://jetzone.fun', 'cf-connecting-ip': '1.2.3.4' },
        body: JSON.stringify({ email: 'short@jetzone.fun', password: '123' }),
      }),
      world,
      {}
    );
    expect(weakRes.status).toBe(400);

    // Oversized password (> 128 chars) -> 400
    const hugeRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://jetzone.fun', 'cf-connecting-ip': '1.2.3.5' },
        body: JSON.stringify({ email: 'huge@jetzone.fun', password: 'a'.repeat(200) }),
      }),
      world,
      {}
    );
    expect(hugeRes.status).toBe(400);

    // Register rate limit: 6th attempt from same IP returns 429
    for (let i = 0; i < 5; i++) {
      await handleAuthRequest(
        new Request('https://jetzone.fun/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://jetzone.fun', 'cf-connecting-ip': '9.9.9.9' },
          body: JSON.stringify({ email: `u${i}@jetzone.fun`, password: 'validpassword123' }),
        }),
        world,
        {}
      );
    }
    const sixthReg = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://jetzone.fun', 'cf-connecting-ip': '9.9.9.9' },
        body: JSON.stringify({ email: 'u6@jetzone.fun', password: 'validpassword123' }),
      }),
      world,
      {}
    );
    expect(sixthReg.status).toBe(429);

    // Login rate limit: 11th failed attempt returns 429
    for (let i = 0; i < 10; i++) {
      const r = await handleAuthRequest(
        new Request('https://jetzone.fun/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://jetzone.fun', 'cf-connecting-ip': '8.8.8.8' },
          body: JSON.stringify({ email: 'u0@jetzone.fun', password: 'wrongpassword' }),
        }),
        world,
        {}
      );
      expect(r.status).toBe(401);
    }
    const eleventhLogin = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://jetzone.fun', 'cf-connecting-ip': '8.8.8.8' },
        body: JSON.stringify({ email: 'u0@jetzone.fun', password: 'wrongpassword' }),
      }),
      world,
      {}
    );
    expect(eleventhLogin.status).toBe(429);
  });

  it('prunes expired sessions on world hydration and rejects expired tokens', () => {
    const acc = world.createAccount({
      email: 'expired@jetzone.fun',
      callsign: 'OLD',
      passwordHash: null,
      authProvider: 'email',
    });
    persistence.saveSession({
      tokenHash: 'expired-hash-1',
      userId: acc.id,
      expiresAtMs: Date.now() - 5000,
    });
    persistence.saveSession({
      tokenHash: 'valid-hash-1',
      userId: acc.id,
      expiresAtMs: Date.now() + 60_000,
    });

    // Re-hydrating a new GameWorldCore must prune the expired session from persistence
    const reloaded = new GameWorldCore(persistence);
    expect(persistence.sessions.has('expired-hash-1')).toBe(false);
    expect(persistence.sessions.has('valid-hash-1')).toBe(true);
    expect(reloaded.getAccountBySessionHash('expired-hash-1', Date.now())).toBeNull();
    expect(reloaded.getAccountBySessionHash('valid-hash-1', Date.now())?.id).toBe(acc.id);
  });

  it('creates guest sessions with rate limiting, origin checks, and idempotent cookie reuse', async () => {
    // Cross-origin guest creation blocked (403)
    const crossOriginRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/guest', {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'cf-connecting-ip': '2.2.2.2' },
      }),
      world,
      {}
    );
    expect(crossOriginRes.status).toBe(403);

    // Legitimate guest creation succeeds (201)
    const guestRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/guest', {
        method: 'POST',
        headers: { Origin: 'https://jetzone.fun', 'cf-connecting-ip': '2.2.2.2' },
      }),
      world,
      {}
    );
    expect(guestRes.status).toBe(201);
    const body = (await guestRes.json()) as {
      authenticated: boolean;
      user: { id: string; callsign: string; email: string; authProvider: string; isGuest: boolean };
    };
    expect(body.authenticated).toBe(true);
    expect(body.user.isGuest).toBe(true);
    expect(body.user.authProvider).toBe('guest');
    expect(body.user.callsign).toMatch(/^GUEST-[A-Z0-9]{4}$/);
    expect(body.user.email).toBe(''); // Internal synthetic guest email never leaked

    const cookie = guestRes.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(cookie).toContain('HttpOnly');
    const guestToken = cookie.split(';')[0].split('=')[1];

    // Calling /api/auth/guest again with the same cookie returns the same guest without creating a duplicate
    const reuseRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/guest', {
        method: 'POST',
        headers: {
          Origin: 'https://jetzone.fun',
          Cookie: `${SESSION_COOKIE_NAME}=${guestToken}`,
          'cf-connecting-ip': '2.2.2.2',
        },
      }),
      world,
      {}
    );
    expect(reuseRes.status).toBe(200);
    expect(persistence.accounts.size).toBe(1);

    // Per-IP guest creation rate limit: 6th fresh guest from same IP returns 429
    for (let i = 0; i < 4; i++) {
      const r = await handleAuthRequest(
        new Request('https://jetzone.fun/api/auth/guest', {
          method: 'POST',
          headers: { Origin: 'https://jetzone.fun', 'cf-connecting-ip': '2.2.2.2' },
        }),
        world,
        {}
      );
      expect(r.status).toBe(201);
    }
    const sixthGuest = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/guest', {
        method: 'POST',
        headers: { Origin: 'https://jetzone.fun', 'cf-connecting-ip': '2.2.2.2' },
      }),
      world,
      {}
    );
    expect(sixthGuest.status).toBe(429);
  });

  it('promotes a live guest account in-place on register, preserving territories, jets, and socket without taking over existing accounts', async () => {
    // Existing permanent user to test conflict boundary
    world.createAccount({
      email: 'taken@jetzone.fun',
      callsign: 'TAKEN',
      passwordHash: await hashPassword('ExistingPass123'),
      authProvider: 'email',
    });

    // 1. Start as guest
    const guestRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/guest', {
        method: 'POST',
        headers: { Origin: 'https://jetzone.fun', 'cf-connecting-ip': '3.3.3.3' },
      }),
      world,
      {}
    );
    const guestBody = (await guestRes.json()) as { user: { id: string; callsign: string } };
    const guestId = guestBody.user.id;
    const guestToken = (guestRes.headers.get('set-cookie') ?? '').split(';')[0].split('=')[1];

    // 2. Connect WS and claim a territory + jet as guest
    let closed = false;
    world.handleConnect(guestId, {
      id: 'guest-sock-1',
      send: () => {},
      close: () => {
        closed = true;
      },
    });
    world.handleMessage(
      guestId,
      JSON.stringify({
        type: 'JOIN',
        callsign: guestBody.user.callsign,
        territory: {
          id: `${guestId}-t1`,
          name: 'Guest Base',
          centerLat: 17.97,
          centerLng: 79.59,
          areaKm2: 25,
          ring: [
            [79.57, 17.95],
            [79.61, 17.95],
            [79.61, 17.99],
            [79.57, 17.99],
            [79.57, 17.95],
          ],
        },
        jets: [
          {
            id: `${guestId}-j1`,
            parentTerritoryId: `${guestId}-t1`,
            label: 'J1',
            lat: 17.97,
            lng: 79.59,
            headingDeg: 0,
            speedKmh: 0,
            turnRateDegPerSec: 0,
            flying: false,
            landedTerritoryId: `${guestId}-t1`,
            pitStopTimerSec: null,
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
    expect(persistence.territories.has(`${guestId}-t1`)).toBe(true);
    expect(persistence.jets.has(`${guestId}-j1`)).toBe(true);

    // 3. Attempting to promote into an already-taken email must fail with 409
    const conflictRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://jetzone.fun',
          Cookie: `${SESSION_COOKIE_NAME}=${guestToken}`,
          'cf-connecting-ip': '3.3.3.3',
        },
        body: JSON.stringify({
          email: 'taken@jetzone.fun',
          password: 'NewPassword123',
          callsign: 'HIJACK',
        }),
      }),
      world,
      {}
    );
    expect(conflictRes.status).toBe(409);

    // 4. Promote guest into a brand new email account
    const promoteRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://jetzone.fun',
          Cookie: `${SESSION_COOKIE_NAME}=${guestToken}`,
          'cf-connecting-ip': '3.3.3.3',
        },
        body: JSON.stringify({
          email: 'savedpilot@jetzone.fun',
          password: 'SavedPassword123',
          callsign: 'FALCON',
        }),
      }),
      world,
      {}
    );
    expect(promoteRes.status).toBe(201);
    const promoted = (await promoteRes.json()) as {
      user: { id: string; email: string; callsign: string; authProvider: string; isGuest: boolean };
    };
    // Exact same account ID, live socket stays open, territory & jet preserved with updated callsign
    expect(promoted.user.id).toBe(guestId);
    expect(promoted.user.isGuest).toBe(false);
    expect(promoted.user.authProvider).toBe('email');
    expect(promoted.user.email).toBe('savedpilot@jetzone.fun');
    expect(promoted.user.callsign).toBe('FALCON');
    expect(closed).toBe(false);
    expect(persistence.territories.get(`${guestId}-t1`)?.ownerId).toBe(guestId);
    expect(persistence.territories.get(`${guestId}-t1`)?.ownerCallsign).toBe('FALCON');
    expect(persistence.jets.get(`${guestId}-j1`)?.ownerCallsign).toBe('FALCON');

    // Old guest cookie is rotated/invalidated; new cookie works
    expect(await authenticateRequest(`${SESSION_COOKIE_NAME}=${guestToken}`, world)).toBeNull();
    const newToken = (promoteRes.headers.get('set-cookie') ?? '').split(';')[0].split('=')[1];
    const verified = await authenticateRequest(`${SESSION_COOKIE_NAME}=${newToken}`, world);
    expect(verified?.id).toBe(guestId);
    expect(verified?.isGuest).toBe(false);

    // Non-guest accounts can never be re-promoted
    expect(
      world.promoteGuestAccount(guestId, {
        email: 'other@jetzone.fun',
        callsign: 'OTHER',
        passwordHash: null,
        authProvider: 'email',
      })
    ).toBeNull();
  });

  it('prunes offline guest accounts after 30 minutes while preserving online guests and registered accounts', () => {
    const regAcc = world.createAccount({
      email: 'perm@jetzone.fun',
      callsign: 'PERM',
      passwordHash: null,
      authProvider: 'email',
    });
    const offlineGuest = world.createAccount({
      email: 'guest_offline@guest.jetzone.local',
      callsign: 'GUEST-OFF1',
      passwordHash: null,
      authProvider: 'guest',
    });
    const onlineGuest = world.createAccount({
      email: 'guest_online@guest.jetzone.local',
      callsign: 'GUEST-ON1',
      passwordHash: null,
      authProvider: 'guest',
    });

    world.createSession('sess-offline-guest', offlineGuest.id, Date.now() + 86_400_000);
    world.handleConnect(onlineGuest.id, { id: 'sock-on', send: () => {} });
    world.handleConnect(offlineGuest.id, { id: 'sock-off', send: () => {} });
    world.handleDisconnect(offlineGuest.id, 'sock-off');

    // Before 30 minutes: nobody is pruned
    const beforePrune = world.pruneExpiredGuests(Date.now() + GUEST_IDLE_TTL_MS - 5_000);
    expect(beforePrune).toBe(0);
    expect(persistence.accounts.has(offlineGuest.id)).toBe(true);

    // After 30 minutes offline: only offlineGuest is pruned; onlineGuest and regAcc remain intact
    const afterPrune = world.pruneExpiredGuests(Date.now() + GUEST_IDLE_TTL_MS + 5_000);
    expect(afterPrune).toBe(1);
    expect(persistence.accounts.has(offlineGuest.id)).toBe(false);
    expect(persistence.sessions.has('sess-offline-guest')).toBe(false);
    expect(persistence.accounts.has(onlineGuest.id)).toBe(true);
    expect(persistence.accounts.has(regAcc.id)).toBe(true);
  });
});
