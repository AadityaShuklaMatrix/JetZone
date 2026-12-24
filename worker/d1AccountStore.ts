import type { AccountStatus, AccountStore, CreateAccountParams, PromoteGuestParams } from '../server/accountStore';
import { GUEST_IDLE_TTL_MS, type UserAccount } from '../server/gameWorld';
import { DEFAULT_AIRCRAFT_ID, DEFAULT_SKIN_ID, isValidAircraftSkin } from '../src/aircraftCatalog';

interface D1UserRow {
  id: string;
  email: string;
  callsign: string;
  password_hash: string | null;
  google_sub: string | null;
  auth_provider: string;
  next_jet_seq: number;
  status: string | null;
  status_reason: string | null;
  status_until_ms: number | null;
  active_aircraft_id?: string | null;
  active_skin_id?: string | null;
  created_at_ms: number;
  last_seen_ms: number | null;
}

export interface D1AccountStoreHooks {
  onAccountPromoted?: (account: UserAccount) => Promise<void> | void;
  onLoadoutUpdated?: (userId: string, aircraftId: string, skinId: string) => Promise<void> | void;
  onDisconnectUser?: (userId: string) => Promise<void> | void;
}

function rowToAccount(row: D1UserRow): UserAccount {
  const status: AccountStatus =
    row.status === 'muted' || row.status === 'suspended' || row.status === 'banned'
      ? row.status
      : 'active';
  const rawAircraft = row.active_aircraft_id ?? DEFAULT_AIRCRAFT_ID;
  const rawSkin = row.active_skin_id ?? DEFAULT_SKIN_ID;
  const validLoadout = isValidAircraftSkin(rawAircraft, rawSkin);
  return {
    id: row.id,
    email: row.email,
    callsign: row.callsign,
    passwordHash: row.password_hash,
    googleSub: row.google_sub,
    authProvider:
      row.auth_provider === 'google'
        ? 'google'
        : row.auth_provider === 'guest'
          ? 'guest'
          : 'email',
    nextJetSeq: row.next_jet_seq ?? 2,
    status,
    statusReason: row.status_reason ?? null,
    statusUntilMs: row.status_until_ms ?? null,
    activeAircraftId: validLoadout ? rawAircraft : DEFAULT_AIRCRAFT_ID,
    activeSkinId: validLoadout ? rawSkin : DEFAULT_SKIN_ID,
    createdAtMs: row.created_at_ms,
    lastSeenMs: row.last_seen_ms ?? row.created_at_ms,
  };
}

/**
 * Unified Global Account Store backed by Cloudflare D1 (SQLite at the edge).
 * All lookups use O(log N) primary, unique, or composite indexes—never loading
 * unbounded historical user rows into memory on cold start.
 */
export class D1AccountStore implements AccountStore {
  private readonly db: D1Database;
  private readonly hooks: D1AccountStoreHooks;

  constructor(db: D1Database, hooks: D1AccountStoreHooks = {}) {
    this.db = db;
    this.hooks = hooks;
  }

  public async findAccountById(userId: string): Promise<UserAccount | null> {
    if (!userId) return null;
    const row = await this.db
      .prepare('SELECT * FROM users WHERE id = ? LIMIT 1')
      .bind(userId)
      .first<D1UserRow>();
    return row ? rowToAccount(row) : null;
  }

  public async findAccountByEmail(email: string): Promise<UserAccount | null> {
    const normalized = email.trim().toLowerCase();
    if (!normalized) return null;
    const row = await this.db
      .prepare('SELECT * FROM users WHERE email = ? LIMIT 1')
      .bind(normalized)
      .first<D1UserRow>();
    return row ? rowToAccount(row) : null;
  }

  public async findAccountByGoogleSub(googleSub: string): Promise<UserAccount | null> {
    if (!googleSub) return null;
    const row = await this.db
      .prepare('SELECT * FROM users WHERE google_sub = ? LIMIT 1')
      .bind(googleSub)
      .first<D1UserRow>();
    return row ? rowToAccount(row) : null;
  }

  public async createAccount(params: CreateAccountParams): Promise<UserAccount> {
    const normalizedEmail = params.email.trim().toLowerCase();
    const existing = await this.findAccountByEmail(normalizedEmail);
    if (existing) {
      return existing;
    }

    const now = Date.now();
    const id = `u_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const account: UserAccount = {
      id,
      email: normalizedEmail,
      callsign: params.callsign,
      passwordHash: params.passwordHash,
      googleSub: params.googleSub ?? null,
      authProvider: params.authProvider,
      nextJetSeq: 2,
      status: 'active',
      statusReason: null,
      statusUntilMs: null,
      activeAircraftId: DEFAULT_AIRCRAFT_ID,
      activeSkinId: DEFAULT_SKIN_ID,
      createdAtMs: now,
      lastSeenMs: now,
    };

    await this.db
      .prepare(
        `INSERT INTO users (
          id, email, callsign, password_hash, google_sub, auth_provider,
          next_jet_seq, status, status_reason, status_until_ms, created_at_ms, last_seen_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        account.id,
        account.email,
        account.callsign,
        account.passwordHash,
        account.googleSub,
        account.authProvider,
        account.nextJetSeq,
        account.status,
        account.statusReason,
        account.statusUntilMs,
        account.createdAtMs,
        account.lastSeenMs
      )
      .run();

    return account;
  }

  public async promoteGuestAccount(
    userId: string,
    params: PromoteGuestParams
  ): Promise<UserAccount | null> {
    const normalizedEmail = params.email.trim().toLowerCase();
    const now = Date.now();
    try {
      const result = await this.db
        .prepare(
          `UPDATE users
           SET email = ?, callsign = ?, password_hash = ?, google_sub = ?,
               auth_provider = ?, last_seen_ms = ?
           WHERE id = ? AND auth_provider = 'guest'`
        )
        .bind(
          normalizedEmail,
          params.callsign,
          params.passwordHash,
          params.googleSub ?? null,
          params.authProvider,
          now,
          userId
        )
        .run();

      const changes = result.meta?.changes ?? 0;
      if (changes !== 1) {
        return null;
      }
    } catch {
      // Unique constraint conflict on email or google_sub
      return null;
    }

    const updated = await this.findAccountById(userId);
    if (updated && this.hooks.onAccountPromoted) {
      await this.hooks.onAccountPromoted(updated);
    }
    return updated;
  }

  public async updateAccountLoadout(
    userId: string,
    aircraftId: string,
    skinId: string
  ): Promise<UserAccount | null> {
    if (!isValidAircraftSkin(aircraftId, skinId)) {
      return null;
    }
    const now = Date.now();
    const res = await this.db
      .prepare(
        `UPDATE users
         SET active_aircraft_id = ?, active_skin_id = ?, last_seen_ms = ?
         WHERE id = ?`
      )
      .bind(aircraftId, skinId, now, userId)
      .run();

    if ((res.meta?.changes ?? 0) !== 1) {
      return null;
    }
    const updated = await this.findAccountById(userId);
    if (updated && this.hooks.onLoadoutUpdated) {
      await this.hooks.onLoadoutUpdated(userId, aircraftId, skinId);
    }
    return updated;
  }

  public async createSession(
    tokenHash: string,
    userId: string,
    expiresAtMs: number
  ): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, expires_at_ms)
         VALUES (?, ?, ?)
         ON CONFLICT(token_hash) DO UPDATE SET
           user_id = excluded.user_id,
           expires_at_ms = excluded.expires_at_ms`
      )
      .bind(tokenHash, userId, expiresAtMs)
      .run();
  }

  public async getAccountBySessionHash(
    tokenHash: string,
    nowMs: number
  ): Promise<UserAccount | null> {
    const row = await this.db
      .prepare(
        `SELECT u.*
         FROM sessions s
         INNER JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at_ms > ?
         LIMIT 1`
      )
      .bind(tokenHash, nowMs)
      .first<D1UserRow>();
    return row ? rowToAccount(row) : null;
  }

  public async deleteSession(tokenHash: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM sessions WHERE token_hash = ?')
      .bind(tokenHash)
      .run();
  }

  /**
   * Bounded batch cleanup (LIMIT 100 guests, LIMIT 200 expired sessions) using
   * indexed queries so cleanup stays O(1) per call even with 100,000+ accounts.
   */
  public async pruneExpiredGuests(nowMs: number): Promise<number> {
    const guestCutoff = nowMs - GUEST_IDLE_TTL_MS;
    await this.db
      .prepare(
        `DELETE FROM sessions
         WHERE token_hash IN (
           SELECT token_hash FROM sessions WHERE expires_at_ms <= ? LIMIT 200
         )`
      )
      .bind(nowMs)
      .run();

    await this.db
      .prepare(
        `DELETE FROM sessions
         WHERE user_id IN (
           SELECT id FROM users
           WHERE auth_provider = 'guest' AND last_seen_ms <= ?
           LIMIT 100
         )`
      )
      .bind(guestCutoff)
      .run();

    const res = await this.db
      .prepare(
        `DELETE FROM users
         WHERE id IN (
           SELECT id FROM users
           WHERE auth_provider = 'guest' AND last_seen_ms <= ?
           LIMIT 100
         )`
      )
      .bind(guestCutoff)
      .run();

    return res.meta?.changes ?? 0;
  }

  public async disconnectUser(userId: string): Promise<void> {
    if (this.hooks.onDisconnectUser) {
      await this.hooks.onDisconnectUser(userId);
    }
  }
}
