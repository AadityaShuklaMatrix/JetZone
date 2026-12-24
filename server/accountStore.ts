import type { GameWorldCore, UserAccount } from './gameWorld';

export type AccountStatus = 'active' | 'muted' | 'suspended' | 'banned';

export interface CreateAccountParams {
  email: string;
  callsign: string;
  passwordHash: string | null;
  googleSub?: string | null;
  authProvider: 'email' | 'google' | 'guest';
}

export interface PromoteGuestParams {
  email: string;
  callsign: string;
  passwordHash: string | null;
  googleSub?: string | null;
  authProvider: 'email' | 'google';
}

/**
 * Runtime-agnostic account & session persistence contract.
 * Implemented by:
 * - D1AccountStore (worker/d1AccountStore.ts) in Cloudflare production (unified global D1 DB)
 * - createWorldAccountStore (below) for local Vite dev & GameWorldCore unit tests
 */
export interface AccountStore {
  findAccountById(userId: string): Promise<UserAccount | null>;
  findAccountByEmail(email: string): Promise<UserAccount | null>;
  findAccountByGoogleSub(googleSub: string): Promise<UserAccount | null>;
  createAccount(params: CreateAccountParams): Promise<UserAccount>;
  promoteGuestAccount(userId: string, params: PromoteGuestParams): Promise<UserAccount | null>;
  updateAccountLoadout(
    userId: string,
    aircraftId: string,
    skinId: string
  ): Promise<UserAccount | null>;
  createSession(tokenHash: string, userId: string, expiresAtMs: number): Promise<void>;
  getAccountBySessionHash(tokenHash: string, nowMs: number): Promise<UserAccount | null>;
  deleteSession(tokenHash: string): Promise<void>;
  pruneExpiredGuests(nowMs: number): Promise<number>;
  disconnectUser(userId: string): Promise<void>;
}

export function isAccountBlocked(
  account: UserAccount,
  nowMs: number = Date.now()
): { blocked: boolean; reason?: string } {
  const status = account.status ?? 'active';
  if (status === 'banned') {
    return {
      blocked: true,
      reason: account.statusReason || 'This account has been permanently banned.',
    };
  }
  if (status === 'suspended') {
    const until = account.statusUntilMs ?? null;
    if (until === null || until > nowMs) {
      return {
        blocked: true,
        reason: account.statusReason || 'This account is temporarily suspended.',
      };
    }
  }
  return { blocked: false };
}

/**
 * Wraps an existing GameWorldCore instance as an AccountStore so local dev
 * (server/wsPlugin.ts) and existing tests share the exact same auth handlers.
 */
export function createWorldAccountStore(world: GameWorldCore): AccountStore {
  return {
    async findAccountById(userId: string): Promise<UserAccount | null> {
      return world.findAccountById(userId);
    },
    async findAccountByEmail(email: string): Promise<UserAccount | null> {
      return world.findAccountByEmail(email);
    },
    async findAccountByGoogleSub(googleSub: string): Promise<UserAccount | null> {
      return world.findAccountByGoogleSub(googleSub);
    },
    async createAccount(params: CreateAccountParams): Promise<UserAccount> {
      return world.createAccount(params);
    },
    async promoteGuestAccount(userId: string, params: PromoteGuestParams): Promise<UserAccount | null> {
      return world.promoteGuestAccount(userId, params);
    },
    async updateAccountLoadout(
      userId: string,
      aircraftId: string,
      skinId: string
    ): Promise<UserAccount | null> {
      return world.updateAccountLoadout(userId, aircraftId, skinId);
    },
    async createSession(tokenHash: string, userId: string, expiresAtMs: number): Promise<void> {
      world.createSession(tokenHash, userId, expiresAtMs);
    },
    async getAccountBySessionHash(tokenHash: string, nowMs: number): Promise<UserAccount | null> {
      return world.getAccountBySessionHash(tokenHash, nowMs);
    },
    async deleteSession(tokenHash: string): Promise<void> {
      world.deleteSession(tokenHash);
    },
    async pruneExpiredGuests(nowMs: number): Promise<number> {
      return world.pruneExpiredGuests(nowMs);
    },
    async disconnectUser(userId: string): Promise<void> {
      world.disconnectUser(userId);
    },
  };
}
