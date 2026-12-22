import { DurableObject } from 'cloudflare:workers';
import { authenticateRequest, handleAuthRequest, isAllowedOrigin, type AuthEnv } from '../server/auth';
import {
  ClientSocket,
  GameWorldCore,
  PersistedWorldSnapshot,
  UserAccount,
  UserSession,
  WorldPersistence,
} from '../server/gameWorld';
import type { NetJetState, NetTerritory } from '../src/netProtocol';

export interface Env extends AuthEnv {
  GAME_WORLD: DurableObjectNamespace<GameWorld>;
  ASSETS: Fetcher;
}

const SIM_TICK_MS = 33;
const OFFLINE_ALARM_MS = 1000;

class SqliteWorldPersistence implements WorldPersistence {
  private readonly sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.sql = sql;
    this.initSchema();
  }

  private initSchema(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        callsign TEXT NOT NULL,
        password_hash TEXT,
        google_sub TEXT,
        auth_provider TEXT NOT NULL,
        next_jet_seq INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS territories (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        data_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS jets (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        data_json TEXT NOT NULL
      );
    `);
  }

  public loadAll(): PersistedWorldSnapshot {
    const accounts: UserAccount[] = [];
    for (const row of this.sql
      .exec<{
        id: string;
        email: string;
        callsign: string;
        password_hash: string | null;
        google_sub: string | null;
        auth_provider: string;
        next_jet_seq: number;
        created_at_ms: number;
      }>('SELECT * FROM users')
      .toArray()) {
      accounts.push({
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
        nextJetSeq: row.next_jet_seq,
        createdAtMs: row.created_at_ms,
      });
    }

    const now = Date.now();
    this.sql.exec('DELETE FROM sessions WHERE expires_at_ms <= ?', now);
    const sessions: UserSession[] = [];
    for (const row of this.sql
      .exec<{ token_hash: string; user_id: string; expires_at_ms: number }>(
        'SELECT token_hash, user_id, expires_at_ms FROM sessions WHERE expires_at_ms > ?',
        now
      )
      .toArray()) {
      sessions.push({
        tokenHash: row.token_hash,
        userId: row.user_id,
        expiresAtMs: row.expires_at_ms,
      });
    }

    const territories: NetTerritory[] = [];
    for (const row of this.sql
      .exec<{ data_json: string }>('SELECT data_json FROM territories')
      .toArray()) {
      try {
        territories.push(JSON.parse(row.data_json) as NetTerritory);
      } catch {
        // Skip corrupt row
      }
    }

    const jets: NetJetState[] = [];
    for (const row of this.sql
      .exec<{ data_json: string }>('SELECT data_json FROM jets')
      .toArray()) {
      try {
        jets.push(JSON.parse(row.data_json) as NetJetState);
      } catch {
        // Skip corrupt row
      }
    }

    return { accounts, sessions, territories, jets };
  }

  public saveAccount(account: UserAccount): void {
    this.sql.exec(
      `INSERT INTO users (id, email, callsign, password_hash, google_sub, auth_provider, next_jet_seq, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         email = excluded.email,
         callsign = excluded.callsign,
         password_hash = excluded.password_hash,
         google_sub = excluded.google_sub,
         auth_provider = excluded.auth_provider,
         next_jet_seq = excluded.next_jet_seq`,
      account.id,
      account.email,
      account.callsign,
      account.passwordHash,
      account.googleSub,
      account.authProvider,
      account.nextJetSeq,
      account.createdAtMs
    );
  }

  public deleteAccount(id: string): void {
    this.sql.exec('DELETE FROM users WHERE id = ?', id);
  }

  public saveSession(session: UserSession): void {
    this.sql.exec(
      `INSERT INTO sessions (token_hash, user_id, expires_at_ms)
       VALUES (?, ?, ?)
       ON CONFLICT(token_hash) DO UPDATE SET
         user_id = excluded.user_id,
         expires_at_ms = excluded.expires_at_ms`,
      session.tokenHash,
      session.userId,
      session.expiresAtMs
    );
  }

  public deleteSession(tokenHash: string): void {
    this.sql.exec('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
  }

  public deleteSessionsForUser(userId: string): void {
    this.sql.exec('DELETE FROM sessions WHERE user_id = ?', userId);
  }

  public saveTerritory(territory: NetTerritory): void {
    this.sql.exec(
      `INSERT INTO territories (id, owner_id, data_json)
       VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         owner_id = excluded.owner_id,
         data_json = excluded.data_json`,
      territory.id,
      territory.ownerId,
      JSON.stringify(territory)
    );
  }

  public deleteTerritory(id: string): void {
    this.sql.exec('DELETE FROM territories WHERE id = ?', id);
  }

  public saveJet(jet: NetJetState): void {
    this.sql.exec(
      `INSERT INTO jets (id, owner_id, data_json)
       VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         owner_id = excluded.owner_id,
         data_json = excluded.data_json`,
      jet.id,
      jet.ownerId,
      JSON.stringify(jet)
    );
  }

  public deleteJet(id: string): void {
    this.sql.exec('DELETE FROM jets WHERE id = ?', id);
  }
}

export class GameWorld extends DurableObject<Env> {
  private world!: GameWorldCore;
  private simTimer: ReturnType<typeof setInterval> | null = null;
  private nextSocketSeq = 1;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const persistence = new SqliteWorldPersistence(ctx.storage.sql);
      this.world = new GameWorldCore(persistence);

      // Re-attach any hibernated WebSocket clients seamlessly
      for (const ws of ctx.getWebSockets()) {
        const [userId, socketId] = ctx.getTags(ws);
        if (!userId || !socketId) continue;
        this.world.handleConnect(userId, this.makeSocketAdapter(ws, socketId));
      }
      await this.syncSimulationLoop();
    });
  }

  private makeSocketAdapter(ws: WebSocket, socketId: string): ClientSocket {
    return {
      id: socketId,
      send(payload: string) {
        try {
          ws.send(payload);
        } catch {
          // Ignore closed socket
        }
      },
      close(code?: number, reason?: string) {
        try {
          ws.close(code, reason);
        } catch {
          // Ignore
        }
      },
    };
  }

  private async syncSimulationLoop(): Promise<void> {
    const hasConnected = this.world.hasConnectedClients();
    const hasWork = this.world.hasActiveSimulation();

    if (hasConnected && hasWork) {
      if (this.simTimer === null) {
        this.simTimer = setInterval(() => {
          const stillActive = this.world.step(Date.now());
          if (!stillActive || !this.world.hasConnectedClients()) {
            void this.syncSimulationLoop();
          }
        }, SIM_TICK_MS);
      }
      await this.ctx.storage.deleteAlarm();
      return;
    }

    // No active connected-player tick needed — stop interval immediately
    if (this.simTimer !== null) {
      clearInterval(this.simTimer);
      this.simTimer = null;
    }

    if (!hasConnected && hasWork) {
      // Offline return-to-base or repair work needs 1s ticks; if only a 60s grace cleanup is pending,
      // sleep directly until the earliest cleanup deadline to save Durable Object wakeups.
      const needsTick =
        this.world.hasActiveBullets() ||
        this.world.hasDisconnectedAirborneJets() ||
        this.world.hasRepairingJets();
      const now = Date.now();
      const nextCleanup = this.world.getNextDisconnectCleanupMs();
      const alarmAt = needsTick
        ? now + OFFLINE_ALARM_MS
        : Math.max(now + OFFLINE_ALARM_MS, nextCleanup ?? now + OFFLINE_ALARM_MS);
      await this.ctx.storage.setAlarm(alarmAt);
    } else {
      // Completely idle — delete alarm so DO hibernates cleanly
      await this.ctx.storage.deleteAlarm();
    }
  }

  public async alarm(): Promise<void> {
    this.world.step(Date.now());
    await this.syncSimulationLoop();
  }

  public async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/auth')) {
      const res = await handleAuthRequest(request, this.world, this.env);
      await this.syncSimulationLoop();
      return res;
    }

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket upgrade', { status: 426 });
      }
      if (!isAllowedOrigin(request, this.env)) {
        return new Response('Forbidden origin', { status: 403 });
      }

      const user = await authenticateRequest(request.headers.get('cookie'), this.world);
      if (!user) {
        return new Response('Unauthorized', { status: 401 });
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const socketId = `do-${Date.now()}-${this.nextSocketSeq++}`;

      this.ctx.acceptWebSocket(server, [user.id, socketId]);
      this.world.handleConnect(user.id, this.makeSocketAdapter(server, socketId));
      await this.syncSimulationLoop();

      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('Not found', { status: 404 });
  }

  public async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const [userId] = this.ctx.getTags(ws);
    if (!userId) return;
    if (typeof message !== 'string' && message.byteLength > 65_536) return;
    if (typeof message === 'string' && message.length > 65_536) return;
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    this.world.handleMessage(userId, text);
    await this.syncSimulationLoop();
  }

  public async webSocketClose(ws: WebSocket): Promise<void> {
    const [userId, socketId] = this.ctx.getTags(ws);
    if (userId && socketId) {
      this.world.handleDisconnect(userId, socketId);
    }
    await this.syncSimulationLoop();
  }

  public async webSocketError(ws: WebSocket): Promise<void> {
    const [userId, socketId] = this.ctx.getTags(ws);
    if (userId && socketId) {
      this.world.handleDisconnect(userId, socketId);
    }
    await this.syncSimulationLoop();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/ws' || url.pathname.startsWith('/api/')) {
      const id = env.GAME_WORLD.idFromName('world-apac-v1');
      const stub = env.GAME_WORLD.get(id, { locationHint: 'apac' });
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
