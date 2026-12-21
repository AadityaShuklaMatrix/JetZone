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
  public saveSession(s: UserSession): void {
    this.sessions.set(s.tokenHash, { ...s });
  }
  public deleteSession(tokenHash: string): void {
    this.sessions.delete(tokenHash);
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
});
