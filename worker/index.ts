import { DurableObject } from 'cloudflare:workers';
import {
  authenticateAccount,
  authenticateRequest,
  handleAuthRequest,
  isAllowedOrigin,
} from '../server/auth';
import {
  ApproxGeoHint,
  ClientSocket,
  GameWorldCore,
  PersistedWorldSnapshot,
  UserAccount,
  UserSession,
  WorldPersistence,
} from '../server/gameWorld';
import type { NetJetState, NetTerritory, ServerInfo } from '../src/netProtocol';
import { handleAdminConfigRequest, type AdminConfigEnv } from '../server/adminConfig';
import type { ServerGameConfig } from '../server/serverGameConfig';
import { D1AccountStore } from './d1AccountStore';
import { D1ConfigStore } from './d1ConfigStore';
import { withSecurityHeaders } from './securityHeaders';

export interface Env extends AdminConfigEnv {
  GAME_WORLD: DurableObjectNamespace<GameWorld>;
  ACCOUNTS_DB?: D1Database;
  ASSETS: Fetcher;
}

const OFFLINE_ALARM_MS = 1000;
const DO_WORLD_NAME = 'world-apac-se-v1';
const DO_LOCATION_HINT: DurableObjectLocationHint = 'apac-se';
const INTERNAL_AUTH_HEADER = 'x-d1-auth-user';

class SqliteWorldPersistence implements WorldPersistence {
  private readonly sql: SqlStorage;
  private readonly skipLegacyAccounts: boolean;

  constructor(sql: SqlStorage, skipLegacyAccounts = false) {
    this.sql = sql;
    this.skipLegacyAccounts = skipLegacyAccounts;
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
    const sessions: UserSession[] = [];

    if (!this.skipLegacyAccounts) {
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
  private alarmScheduled: boolean | null = null;
  private doColo: string | null = null;
  private doColoPromise: Promise<string> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const persistence = new SqliteWorldPersistence(ctx.storage.sql, Boolean(env.ACCOUNTS_DB));
      let initialConfig: ServerGameConfig | undefined;
      if (env.ACCOUNTS_DB) {
        try {
          const latest = await new D1ConfigStore(env.ACCOUNTS_DB).getLatest();
          if (latest) initialConfig = latest.config;
        } catch {
          // Table may not exist yet before migration 0003; safely use defaults
        }
      }
      this.world = new GameWorldCore(persistence, initialConfig);

      // Re-attach any hibernated WebSocket clients seamlessly
      for (const ws of ctx.getWebSockets()) {
        const [userId, socketId, callsignTag, providerTag] = ctx.getTags(ws);
        if (!userId || !socketId) continue;
        if (!this.world.findAccountById(userId) && callsignTag) {
          this.world.syncExternalAccount({
            id: userId,
            email: '',
            callsign: callsignTag,
            passwordHash: null,
            googleSub: null,
            authProvider:
              providerTag === 'google'
                ? 'google'
                : providerTag === 'guest'
                  ? 'guest'
                  : 'email',
            nextJetSeq: 2,
            createdAtMs: Date.now(),
          });
        }
        this.world.handleConnect(userId, this.makeSocketAdapter(ws, socketId));
      }
      await this.syncSimulationLoop();
    });
  }

  private async resolveDoColo(): Promise<string> {
    if (this.doColo) return this.doColo;
    if (this.doColoPromise) return this.doColoPromise;

    this.doColoPromise = (async () => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1500);
        try {
          const res = await fetch('https://www.cloudflare.com/cdn-cgi/trace', {
            signal: controller.signal,
          });
          if (res.ok) {
            const text = await res.text();
            const match = /^colo=([A-Z0-9]+)$/m.exec(text);
            if (match?.[1]) {
              this.doColo = match[1];
              return this.doColo;
            }
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // Ignore network/timeout errors and fall back to UNKNOWN
      }
      return 'UNKNOWN';
    })().finally(() => {
      this.doColoPromise = null;
    });

    return this.doColoPromise;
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
        }, this.world.getConfig().server.simTickMs);
      }
      if (this.alarmScheduled !== false) {
        await this.ctx.storage.deleteAlarm();
        this.alarmScheduled = false;
      }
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
      this.alarmScheduled = true;
    } else if (this.alarmScheduled !== false) {
      // Completely idle — delete alarm once so DO hibernates cleanly
      await this.ctx.storage.deleteAlarm();
      this.alarmScheduled = false;
    }
  }

  public async alarm(): Promise<void> {
    this.alarmScheduled = false;
    this.world.step(Date.now());
    await this.syncSimulationLoop();
  }

  public async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/net-info' && request.method === 'GET') {
      const doColo = await this.resolveDoColo();
      return new Response(
        JSON.stringify({
          doColo,
          doName: DO_WORLD_NAME,
          locationHint: DO_LOCATION_HINT,
          onlineCount: this.world.getOnlineCount(),
          accountStore: this.env.ACCOUNTS_DB ? 'D1' : 'DO_SQLITE',
        }),
        {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          },
        }
      );
    }

    if (url.pathname === '/internal/account-promoted' && request.method === 'POST') {
      try {
        const account = (await request.json()) as UserAccount;
        if (account && typeof account.id === 'string') {
          this.world.syncExternalAccount(account);
        }
      } catch {
        // Ignore malformed internal sync
      }
      return new Response('ok');
    }

    if (url.pathname === '/internal/loadout-updated' && request.method === 'POST') {
      try {
        const body = (await request.json()) as {
          userId?: string;
          aircraftId?: string;
          skinId?: string;
        };
        if (
          body &&
          typeof body.userId === 'string' &&
          typeof body.aircraftId === 'string' &&
          typeof body.skinId === 'string'
        ) {
          this.world.updateAccountLoadout(body.userId, body.aircraftId, body.skinId);
        }
      } catch {
        // Ignore malformed internal loadout sync
      }
      return new Response('ok');
    }

    if (url.pathname === '/internal/config-reload' && request.method === 'POST') {
      try {
        const body = (await request.json()) as {
          config?: ServerGameConfig;
          version?: number;
        };
        if (body && body.config && typeof body.config === 'object') {
          this.world.updateConfig(body.config, body.version);
          await this.syncSimulationLoop();
        }
      } catch {
        // Ignore malformed internal config reload
      }
      return new Response('ok');
    }

    if (url.pathname === '/internal/disconnect' && request.method === 'POST') {
      try {
        const body = (await request.json()) as { userId?: string };
        if (body && typeof body.userId === 'string') {
          this.world.disconnectUser(body.userId);
          await this.syncSimulationLoop();
        }
      } catch {
        // Ignore malformed internal disconnect
      }
      return new Response('ok');
    }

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

      let wsUserId: string | null = null;
      let wsCallsign = 'PILOT';
      let wsProvider: 'email' | 'google' | 'guest' = 'email';

      const d1Header = request.headers.get(INTERNAL_AUTH_HEADER);
      if (this.env.ACCOUNTS_DB && d1Header) {
        try {
          const parsed = JSON.parse(d1Header) as UserAccount;
          if (parsed && typeof parsed.id === 'string' && parsed.id.length > 0) {
            this.world.syncExternalAccount(parsed);
            wsUserId = parsed.id;
            wsCallsign = parsed.callsign;
            wsProvider = parsed.authProvider;
          }
        } catch {
          return new Response('Unauthorized', { status: 401 });
        }
      } else {
        const user = await authenticateRequest(request.headers.get('cookie'), this.world);
        if (user) {
          wsUserId = user.id;
          wsCallsign = user.callsign;
          wsProvider = user.authProvider;
        }
      }

      if (!wsUserId) {
        return new Response('Unauthorized', { status: 401 });
      }

      const edgeColo = request.headers.get('x-edge-colo') || 'UNKNOWN';
      const doColo = await this.resolveDoColo();
      const serverInfo: ServerInfo = {
        edgeColo,
        doColo,
        doName: DO_WORLD_NAME,
        locationHint: DO_LOCATION_HINT,
      };
      const rawLat = Number(request.headers.get('x-edge-lat'));
      const rawLng = Number(request.headers.get('x-edge-lng'));
      const approxGeo: ApproxGeoHint | undefined =
        Number.isFinite(rawLat) && Number.isFinite(rawLng) && (rawLat !== 0 || rawLng !== 0)
          ? {
              lat: rawLat,
              lng: rawLng,
              city: request.headers.get('x-edge-city') || undefined,
              country: request.headers.get('x-edge-country') || undefined,
            }
          : undefined;

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const socketId = `do-${Date.now()}-${this.nextSocketSeq++}`;

      this.ctx.acceptWebSocket(server, [wsUserId, socketId, wsCallsign, wsProvider]);
      this.world.handleConnect(wsUserId, this.makeSocketAdapter(server, socketId), serverInfo, approxGeo);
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

    // Hot-path fast exit: avoid async storage calls on every PING / 15 Hz JET_UPDATE
    // when the timer and alarm state are already synchronized.
    const hasConnected = this.world.hasConnectedClients();
    const hasWork = this.world.hasActiveSimulation();
    if (
      hasConnected &&
      this.alarmScheduled === false &&
      ((hasWork && this.simTimer !== null) || (!hasWork && this.simTimer === null))
    ) {
      return;
    }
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
    if (
      url.pathname === '/ws' ||
      url.pathname.startsWith('/api/') ||
      url.pathname === '/admin/config'
    ) {
      const id = env.GAME_WORLD.idFromName(DO_WORLD_NAME);
      const stub = env.GAME_WORLD.get(id, { locationHint: DO_LOCATION_HINT });

      // Private Admin Live Config UI & API (backed by Cloudflare D1 + zero-disconnect DO hot-reload)
      if (url.pathname === '/admin/config' || url.pathname.startsWith('/api/admin/config')) {
        if (!env.ACCOUNTS_DB) {
          return new Response(
            JSON.stringify({ error: 'ACCOUNTS_DB (D1) is not bound.' }),
            {
              status: 503,
              headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
            }
          );
        }
        const configStore = new D1ConfigStore(env.ACCOUNTS_DB);
        return handleAdminConfigRequest(request, configStore, env, {
          onConfigApplied: async (config, version) => {
            await stub.fetch('https://internal/internal/config-reload', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ config, version }),
            });
          },
        });
      }
      const cf = (
        request as Request & {
          cf?: {
            colo?: string;
            latitude?: string | number;
            longitude?: string | number;
            city?: string;
            country?: string;
          };
        }
      ).cf;
      const edgeColo = typeof cf?.colo === 'string' && cf.colo ? cf.colo : 'UNKNOWN';
      const attachEdgeGeoHeaders = (headers: Headers): void => {
        headers.delete('x-edge-lat');
        headers.delete('x-edge-lng');
        headers.delete('x-edge-city');
        headers.delete('x-edge-country');
        const lat = Number(cf?.latitude);
        const lng = Number(cf?.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
          headers.set('x-edge-lat', String(lat));
          headers.set('x-edge-lng', String(lng));
          if (typeof cf?.city === 'string' && cf.city) {
            headers.set('x-edge-city', cf.city.slice(0, 64));
          }
          if (typeof cf?.country === 'string' && cf.country) {
            headers.set('x-edge-country', cf.country.slice(0, 8));
          }
        }
      };

      if (url.pathname === '/api/net-info' && request.method === 'GET') {
        const startedMs = Date.now();
        const doRes = await stub.fetch(request);
        const workerToDoMs = Math.max(0, Date.now() - startedMs);
        const doData = (await doRes.json()) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            edgeColo,
            workerToDoMs,
            ...doData,
          }),
          {
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
            },
          }
        );
      }

      // Unified Global Account DB (Cloudflare D1) handles auth at the Worker edge
      if (env.ACCOUNTS_DB) {
        const accountStore = new D1AccountStore(env.ACCOUNTS_DB, {
          onAccountPromoted: async (account) => {
            await stub.fetch('https://internal/internal/account-promoted', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(account),
            });
          },
          onLoadoutUpdated: async (userId, aircraftId, skinId) => {
            await stub.fetch('https://internal/internal/loadout-updated', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ userId, aircraftId, skinId }),
            });
          },
          onDisconnectUser: async (userId) => {
            await stub.fetch('https://internal/internal/disconnect', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ userId }),
            });
          },
        });

        if (url.pathname.startsWith('/api/auth')) {
          return handleAuthRequest(request, accountStore, env);
        }

        if (url.pathname === '/ws') {
          if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
            return new Response('Expected WebSocket upgrade', { status: 426 });
          }
          if (!isAllowedOrigin(request, env)) {
            return new Response('Forbidden origin', { status: 403 });
          }
          const account = await authenticateAccount(request.headers.get('cookie'), accountStore);
          if (!account) {
            return new Response('Unauthorized', { status: 401 });
          }
          const headers = new Headers(request.headers);
          headers.set('x-edge-colo', edgeColo);
          attachEdgeGeoHeaders(headers);
          headers.set(
            INTERNAL_AUTH_HEADER,
            JSON.stringify({
              id: account.id,
              email: account.email,
              callsign: account.callsign,
              passwordHash: null,
              googleSub: account.googleSub,
              authProvider: account.authProvider,
              nextJetSeq: account.nextJetSeq,
              status: account.status ?? 'active',
              activeAircraftId: account.activeAircraftId,
              activeSkinId: account.activeSkinId,
              createdAtMs: account.createdAtMs,
            })
          );
          return stub.fetch(new Request(request, { headers }));
        }
      }

      if (url.pathname === '/ws') {
        const headers = new Headers(request.headers);
        headers.delete(INTERNAL_AUTH_HEADER);
        headers.set('x-edge-colo', edgeColo);
        attachEdgeGeoHeaders(headers);
        return stub.fetch(new Request(request, { headers }));
      }

      return stub.fetch(request);
    }
    const assetRes = await env.ASSETS.fetch(request);
    return withSecurityHeaders(assetRes);
  },
};
