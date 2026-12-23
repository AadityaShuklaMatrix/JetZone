import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authenticateAccount,
  authenticateRequest,
  handleAuthRequest,
  resetAuthRateLimiterForTests,
  SESSION_COOKIE_NAME,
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
import { D1AccountStore } from '../worker/d1AccountStore';

interface FakeUserRow {
  id: string;
  email: string;
  callsign: string;
  password_hash: string | null;
  google_sub: string | null;
  auth_provider: string;
  next_jet_seq: number;
  status: string;
  status_reason: string | null;
  status_until_ms: number | null;
  created_at_ms: number;
  last_seen_ms: number;
}

interface FakeSessionRow {
  token_hash: string;
  user_id: string;
  expires_at_ms: number;
}

/**
 * Strict in-memory D1Database test double that validates parameterized SQL,
 * enforces UNIQUE(email) and UNIQUE(google_sub), joins sessions->users,
 * checks expiration and bounded LIMIT clauses, and records executed SQL.
 */
class MockD1Database {
  public users = new Map<string, FakeUserRow>();
  public sessions = new Map<string, FakeSessionRow>();
  public executedQueries: string[] = [];

  public prepare(query: string) {
    const normalized = query.replace(/\s+/g, ' ').trim();
    const db = this;

    const makeStatement = (bound: unknown[]) => ({
      bind(...values: unknown[]) {
        return makeStatement(values);
      },
      async first<T>(): Promise<T | null> {
        db.executedQueries.push(normalized);

        if (normalized === 'SELECT * FROM users WHERE id = ? LIMIT 1') {
          const id = String(bound[0]);
          const row = db.users.get(id);
          return (row ? { ...row } : null) as T | null;
        }

        if (normalized === 'SELECT * FROM users WHERE email = ? LIMIT 1') {
          const email = String(bound[0]);
          for (const row of db.users.values()) {
            if (row.email === email) return { ...row } as T;
          }
          return null;
        }

        if (normalized === 'SELECT * FROM users WHERE google_sub = ? LIMIT 1') {
          const sub = String(bound[0]);
          for (const row of db.users.values()) {
            if (row.google_sub === sub) return { ...row } as T;
          }
          return null;
        }

        if (
          normalized ===
          'SELECT u.* FROM sessions s INNER JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at_ms > ? LIMIT 1'
        ) {
          const tokenHash = String(bound[0]);
          const nowMs = Number(bound[1]);
          const sess = db.sessions.get(tokenHash);
          if (!sess || sess.expires_at_ms <= nowMs) return null;
          const user = db.users.get(sess.user_id);
          return (user ? { ...user } : null) as T | null;
        }

        throw new Error(`Unsupported D1 .first() query in mock: ${normalized}`);
      },
      async run(): Promise<{ success: boolean; meta: { changes: number } }> {
        db.executedQueries.push(normalized);

        if (normalized.startsWith('INSERT INTO users (')) {
          const [
            id,
            email,
            callsign,
            password_hash,
            google_sub,
            auth_provider,
            next_jet_seq,
            status,
            status_reason,
            status_until_ms,
            created_at_ms,
            last_seen_ms,
          ] = bound;

          for (const existing of db.users.values()) {
            if (existing.email === email) {
              throw new Error('UNIQUE constraint failed: users.email');
            }
            if (google_sub !== null && existing.google_sub === google_sub) {
              throw new Error('UNIQUE constraint failed: users.google_sub');
            }
          }

          db.users.set(String(id), {
            id: String(id),
            email: String(email),
            callsign: String(callsign),
            password_hash: password_hash === null ? null : String(password_hash),
            google_sub: google_sub === null ? null : String(google_sub),
            auth_provider: String(auth_provider),
            next_jet_seq: Number(next_jet_seq),
            status: String(status),
            status_reason: status_reason === null ? null : String(status_reason),
            status_until_ms: status_until_ms === null ? null : Number(status_until_ms),
            created_at_ms: Number(created_at_ms),
            last_seen_ms: Number(last_seen_ms),
          });
          return { success: true, meta: { changes: 1 } };
        }

        if (normalized.startsWith("UPDATE users SET email = ?, callsign = ?, password_hash = ?, google_sub = ?, auth_provider = ?, last_seen_ms = ? WHERE id = ? AND auth_provider = 'guest'")) {
          const [email, callsign, password_hash, google_sub, auth_provider, last_seen_ms, id] = bound;
          const row = db.users.get(String(id));
          if (!row || row.auth_provider !== 'guest') {
            return { success: true, meta: { changes: 0 } };
          }
          for (const other of db.users.values()) {
            if (other.id === row.id) continue;
            if (other.email === email) {
              throw new Error('UNIQUE constraint failed: users.email');
            }
            if (google_sub !== null && other.google_sub === google_sub) {
              throw new Error('UNIQUE constraint failed: users.google_sub');
            }
          }
          row.email = String(email);
          row.callsign = String(callsign);
          row.password_hash = password_hash === null ? null : String(password_hash);
          row.google_sub = google_sub === null ? null : String(google_sub);
          row.auth_provider = String(auth_provider);
          row.last_seen_ms = Number(last_seen_ms);
          return { success: true, meta: { changes: 1 } };
        }

        if (normalized.startsWith('INSERT INTO sessions (')) {
          const [token_hash, user_id, expires_at_ms] = bound;
          db.sessions.set(String(token_hash), {
            token_hash: String(token_hash),
            user_id: String(user_id),
            expires_at_ms: Number(expires_at_ms),
          });
          return { success: true, meta: { changes: 1 } };
        }

        if (normalized === 'DELETE FROM sessions WHERE token_hash = ?') {
          const deleted = db.sessions.delete(String(bound[0])) ? 1 : 0;
          return { success: true, meta: { changes: deleted } };
        }

        if (normalized.includes('DELETE FROM sessions WHERE token_hash IN ( SELECT token_hash FROM sessions WHERE expires_at_ms <= ? LIMIT 200 )')) {
          const nowMs = Number(bound[0]);
          let changes = 0;
          for (const [k, s] of db.sessions) {
            if (s.expires_at_ms <= nowMs && changes < 200) {
              db.sessions.delete(k);
              changes++;
            }
          }
          return { success: true, meta: { changes } };
        }

        if (normalized.includes("DELETE FROM sessions WHERE user_id IN ( SELECT id FROM users WHERE auth_provider = 'guest' AND last_seen_ms <= ? LIMIT 100 )")) {
          const cutoff = Number(bound[0]);
          const expiredGuestIds = new Set<string>();
          for (const u of db.users.values()) {
            if (u.auth_provider === 'guest' && u.last_seen_ms <= cutoff && expiredGuestIds.size < 100) {
              expiredGuestIds.add(u.id);
            }
          }
          let changes = 0;
          for (const [k, s] of db.sessions) {
            if (expiredGuestIds.has(s.user_id)) {
              db.sessions.delete(k);
              changes++;
            }
          }
          return { success: true, meta: { changes } };
        }

        if (normalized.includes("DELETE FROM users WHERE id IN ( SELECT id FROM users WHERE auth_provider = 'guest' AND last_seen_ms <= ? LIMIT 100 )")) {
          const cutoff = Number(bound[0]);
          let changes = 0;
          for (const [id, u] of db.users) {
            if (u.auth_provider === 'guest' && u.last_seen_ms <= cutoff && changes < 100) {
              db.users.delete(id);
              changes++;
            }
          }
          return { success: true, meta: { changes } };
        }

        throw new Error(`Unsupported D1 .run() query in mock: ${normalized}`);
      },
    });

    return makeStatement([]);
  }
}

class MemoryWorldPersistence implements WorldPersistence {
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
  public saveAccount(a: UserAccount): void { this.accounts.set(a.id, { ...a }); }
  public deleteAccount(id: string): void { this.accounts.delete(id); }
  public saveSession(s: UserSession): void { this.sessions.set(s.tokenHash, { ...s }); }
  public deleteSession(tokenHash: string): void { this.sessions.delete(tokenHash); }
  public deleteSessionsForUser(userId: string): void {
    for (const [k, s] of this.sessions) if (s.userId === userId) this.sessions.delete(k);
  }
  public saveTerritory(t: NetTerritory): void { this.territories.set(t.id, { ...t }); }
  public deleteTerritory(id: string): void { this.territories.delete(id); }
  public saveJet(j: NetJetState): void { this.jets.set(j.id, { ...j }); }
  public deleteJet(id: string): void { this.jets.delete(id); }
}

describe('Unified Global Account DB (Cloudflare D1) — schema, auth flows, bans, and DO sync', () => {
  let mockDb: MockD1Database;
  let onPromoted: ReturnType<typeof vi.fn>;
  let onDisconnect: ReturnType<typeof vi.fn>;
  let store: D1AccountStore;

  beforeEach(() => {
    resetAuthRateLimiterForTests();
    mockDb = new MockD1Database();
    onPromoted = vi.fn();
    onDisconnect = vi.fn();
    store = new D1AccountStore(mockDb as unknown as D1Database, {
      onAccountPromoted: onPromoted,
      onDisconnectUser: onDisconnect,
    });
  });

  it('includes D1 ACCOUNTS_DB binding in wrangler.jsonc and indexed tables in migration 0001', () => {
    const wranglerRaw = fs.readFileSync(path.resolve(process.cwd(), 'wrangler.jsonc'), 'utf-8');
    expect(wranglerRaw).toContain('"binding": "ACCOUNTS_DB"');
    expect(wranglerRaw).toContain('"database_name": "jetzone-accounts"');
    expect(wranglerRaw).toContain('"migrations_dir": "migrations"');

    const sql = fs.readFileSync(
      path.resolve(process.cwd(), 'migrations', '0001_init_accounts.sql'),
      'utf-8'
    );
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS users');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS sessions');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS admin_audit_log');
    expect(sql).toContain('idx_users_google_sub');
    expect(sql).toContain('idx_users_provider_last_seen');
    expect(sql).toContain('idx_sessions_user_id');
    expect(sql).toContain('idx_sessions_expires_at');
  });

  it('supports full register -> authenticate -> login -> logout flow against D1 and triggers DO disconnect hook', async () => {
    const regReq = new Request('https://jetzone.fun/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://jetzone.fun' },
      body: JSON.stringify({
        email: 'ace@jetzone.fun',
        password: 'LongSafePassword!99',
        callsign: 'iceman',
      }),
    });

    const regRes = await handleAuthRequest(regReq, store, {});
    expect(regRes.status).toBe(201);
    const regCookie = (regRes.headers.get('set-cookie') ?? '').split(';')[0];
    const rawToken = regCookie.split('=')[1];
    expect(rawToken.length).toBeGreaterThanOrEqual(64);
    expect(mockDb.users.size).toBe(1);
    expect(mockDb.sessions.size).toBe(1);
    // Raw session token must never be stored in plaintext in D1
    expect(mockDb.sessions.has(rawToken)).toBe(false);

    const authUser = await authenticateRequest(regCookie, store);
    expect(authUser).not.toBeNull();
    expect(authUser?.callsign).toBe('ICEMAN');
    expect(authUser?.email).toBe('ace@jetzone.fun');
    expect(authUser?.isGuest).toBe(false);

    // Logout removes session from D1 and notifies DO via onDisconnectUser
    const logoutReq = new Request('https://jetzone.fun/api/auth/logout', {
      method: 'POST',
      headers: { Origin: 'https://jetzone.fun', Cookie: regCookie },
    });
    const logoutRes = await handleAuthRequest(logoutReq, store, {});
    expect(logoutRes.status).toBe(200);
    expect(mockDb.sessions.size).toBe(0);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(onDisconnect).toHaveBeenCalledWith(authUser?.id);

    // Old cookie is immediately invalid
    expect(await authenticateRequest(regCookie, store)).toBeNull();
  });

  it('promotes a live guest in D1 in-place, preserves user ID, invalidates guest token, and fires onAccountPromoted hook', async () => {
    const guestReq = new Request('https://jetzone.fun/api/auth/guest', {
      method: 'POST',
      headers: { Origin: 'https://jetzone.fun' },
    });
    const guestRes = await handleAuthRequest(guestReq, store, {});
    expect(guestRes.status).toBe(201);
    const guestBody = (await guestRes.json()) as { user: { id: string; isGuest: boolean } };
    expect(guestBody.user.isGuest).toBe(true);
    const guestCookie = (guestRes.headers.get('set-cookie') ?? '').split(';')[0];

    const upgradeReq = new Request('https://jetzone.fun/api/auth/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://jetzone.fun',
        Cookie: guestCookie,
      },
      body: JSON.stringify({
        email: 'upgraded@jetzone.fun',
        password: 'UpgradePassword!2026',
        callsign: 'VIPER',
      }),
    });
    const upgradeRes = await handleAuthRequest(upgradeReq, store, {});
    expect(upgradeRes.status).toBe(201);
    const upgradeBody = (await upgradeRes.json()) as { user: { id: string; callsign: string; isGuest: boolean } };
    expect(upgradeBody.user.id).toBe(guestBody.user.id);
    expect(upgradeBody.user.callsign).toBe('VIPER');
    expect(upgradeBody.user.isGuest).toBe(false);
    expect(mockDb.users.size).toBe(1);
    expect(onPromoted).toHaveBeenCalledTimes(1);
    expect(onPromoted.mock.calls[0][0].id).toBe(guestBody.user.id);
    expect(onPromoted.mock.calls[0][0].callsign).toBe('VIPER');

    // Old guest session cookie was revoked on promotion
    expect(await authenticateRequest(guestCookie, store)).toBeNull();
  });

  it('blocks banned and actively suspended D1 accounts from both session auth and password login', async () => {
    const regRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://jetzone.fun' },
        body: JSON.stringify({
          email: 'cheater@jetzone.fun',
          password: 'CheaterPassword123',
          callsign: 'BANDIT',
        }),
      }),
      store,
      {}
    );
    expect(regRes.status).toBe(201);
    const cookie = (regRes.headers.get('set-cookie') ?? '').split(';')[0];
    const userRow = Array.from(mockDb.users.values())[0];

    // Ban the account in D1
    userRow.status = 'banned';
    userRow.status_reason = 'Speed hacking detected';

    // Existing session cookie must immediately fail authentication
    expect(await authenticateAccount(cookie, store)).toBeNull();
    expect(await authenticateRequest(cookie, store)).toBeNull();

    // Password login must return 403 with ban reason
    const loginRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://jetzone.fun' },
        body: JSON.stringify({
          email: 'cheater@jetzone.fun',
          password: 'CheaterPassword123',
        }),
      }),
      store,
      {}
    );
    expect(loginRes.status).toBe(403);
    const errBody = (await loginRes.json()) as { error: string };
    expect(errBody.error).toContain('Speed hacking');

    // Expired suspension allows login again
    userRow.status = 'suspended';
    userRow.status_until_ms = Date.now() - 1000;
    const unbanLoginRes = await handleAuthRequest(
      new Request('https://jetzone.fun/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://jetzone.fun' },
        body: JSON.stringify({
          email: 'cheater@jetzone.fun',
          password: 'CheaterPassword123',
        }),
      }),
      store,
      {}
    );
    expect(unbanLoginRes.status).toBe(200);
  });

  it('prunes expired guests and expired sessions in bounded D1 batches while preserving registered users', async () => {
    const guest = await store.createAccount({
      email: 'guest_old@guest.jetzone.local',
      callsign: 'GUEST-OLD1',
      passwordHash: null,
      authProvider: 'guest',
    });
    const reg = await store.createAccount({
      email: 'keeper@jetzone.fun',
      callsign: 'KEEPER',
      passwordHash: 'hash',
      authProvider: 'email',
    });

    const now = Date.now();
    mockDb.users.get(guest.id)!.last_seen_ms = now - GUEST_IDLE_TTL_MS - 5000;
    mockDb.users.get(reg.id)!.last_seen_ms = now - GUEST_IDLE_TTL_MS - 5000;
    await store.createSession('expired_sess_hash', reg.id, now - 1000);
    await store.createSession('guest_sess_hash', guest.id, now + 60_000);
    await store.createSession('valid_reg_hash', reg.id, now + 60_000);

    const pruned = await store.pruneExpiredGuests(now);
    expect(pruned).toBe(1);
    expect(mockDb.users.has(guest.id)).toBe(false);
    expect(mockDb.users.has(reg.id)).toBe(true);
    expect(mockDb.sessions.has('expired_sess_hash')).toBe(false);
    expect(mockDb.sessions.has('guest_sess_hash')).toBe(false);
    expect(mockDb.sessions.has('valid_reg_hash')).toBe(true);
  });

  it('syncExternalAccount caches D1 user in GameWorldCore without writing to DO SQLite users table and updates live callsign', () => {
    const worldPersist = new MemoryWorldPersistence();
    const world = new GameWorldCore(worldPersist);

    const d1Account: UserAccount = {
      id: 'u_d1player001',
      email: 'guest_1@guest.jetzone.local',
      callsign: 'GUEST-D1A1',
      passwordHash: null,
      googleSub: null,
      authProvider: 'guest',
      nextJetSeq: 2,
      createdAtMs: Date.now(),
    };
    world.syncExternalAccount(d1Account);
    // Must stay in-memory only (not duplicated into DO persistence.accounts)
    expect(worldPersist.accounts.size).toBe(0);
    expect(world.findAccountById('u_d1player001')?.callsign).toBe('GUEST-D1A1');

    // Connect and join a territory
    const sent: string[] = [];
    world.handleConnect('u_d1player001', { id: 's1', send: (p) => sent.push(p) });
    world.handleMessage(
      'u_d1player001',
      JSON.stringify({
        type: 'JOIN',
        territory: {
          id: 'terr-d1-1',
          name: 'D1 Base',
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
            id: 'd1-j1',
            parentTerritoryId: 'terr-d1-1',
            label: 'J1',
            lat: 17.97,
            lng: 79.59,
            headingDeg: 0,
            speedKmh: 0,
            turnRateDegPerSec: 0,
            flying: false,
            landedTerritoryId: 'terr-d1-1',
            hp: 100,
            maxHp: 100,
            pitStopTimerSec: null,
            waypoint: null,
            timestampMs: Date.now(),
          },
        ],
      })
    );
    expect(worldPersist.territories.get('terr-d1-1')?.ownerCallsign).toBe('GUEST-D1A1');

    // Promote externally via D1 sync -> callsign updates on live territory and jet
    world.syncExternalAccount({
      ...d1Account,
      email: 'ace@jetzone.fun',
      callsign: 'ACE-ONE',
      authProvider: 'email',
    });
    expect(worldPersist.territories.get('terr-d1-1')?.ownerCallsign).toBe('ACE-ONE');
    expect(worldPersist.jets.get('d1-j1')?.ownerCallsign).toBe('ACE-ONE');
  });
});
