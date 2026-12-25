import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { WebSocketServer, WebSocket } from 'ws';
import { authenticateRequest, handleAuthRequest, isAllowedOrigin } from './auth';
import {
  ClientSocket,
  GameWorldCore,
  PersistedWorldSnapshot,
  UserAccount,
  UserSession,
  WorldPersistence,
} from './gameWorld';
import type { NetJetState, NetTerritory } from '../src/netProtocol';
import { handleAdminConfigRequest } from './adminConfig';
import type { ConfigStore, StoredGameConfigSummary, StoredGameConfigVersion } from './configStore';
import {
  cloneServerGameConfig,
  resolveServerGameConfig,
  type PartialServerGameConfig,
  type ServerGameConfig,
} from './serverGameConfig';

class LocalJsonConfigStore implements ConfigStore {
  private readonly filePath: string;
  private versions: StoredGameConfigVersion[] = [];

  constructor(filePath: string) {
    this.filePath = filePath;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Array<Partial<StoredGameConfigVersion>>;
      if (Array.isArray(parsed)) {
        this.versions = parsed.map((v, idx) => ({
          version: typeof v.version === 'number' ? v.version : idx + 1,
          config: resolveServerGameConfig(v.config as PartialServerGameConfig | undefined),
          note: typeof v.note === 'string' ? v.note : '',
          updatedBy: typeof v.updatedBy === 'string' ? v.updatedBy : 'admin',
          createdAtMs: typeof v.createdAtMs === 'number' ? v.createdAtMs : Date.now(),
        }));
      }
    } catch {
      this.versions = [];
    }
  }

  private flushSync(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.versions, null, 2), 'utf-8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Ignore local dev flush error
    }
  }

  public getLatestSync(): StoredGameConfigVersion | null {
    if (this.versions.length === 0) return null;
    const latest = this.versions[this.versions.length - 1];
    return { ...latest, config: cloneServerGameConfig(latest.config) };
  }

  public async getLatest(): Promise<StoredGameConfigVersion | null> {
    return this.getLatestSync();
  }

  public async saveVersion(
    config: ServerGameConfig,
    note: string,
    updatedBy: string
  ): Promise<StoredGameConfigVersion> {
    const next: StoredGameConfigVersion = {
      version: this.versions.length > 0 ? this.versions[this.versions.length - 1].version + 1 : 1,
      config: cloneServerGameConfig(config),
      note: note.trim().slice(0, 140),
      updatedBy: updatedBy.trim().slice(0, 40) || 'admin',
      createdAtMs: Date.now(),
    };
    this.versions.push(next);
    this.flushSync();
    return { ...next, config: cloneServerGameConfig(next.config) };
  }

  public async getVersion(version: number): Promise<StoredGameConfigVersion | null> {
    const found = this.versions.find((v) => v.version === version);
    if (!found) return null;
    return { ...found, config: cloneServerGameConfig(found.config) };
  }

  public async listHistory(limit = 20): Promise<StoredGameConfigSummary[]> {
    const clamped = Math.max(1, Math.min(50, Math.floor(limit)));
    return this.versions
      .slice(-clamped)
      .reverse()
      .map(({ version, note, updatedBy, createdAtMs }) => ({
        version,
        note,
        updatedBy,
        createdAtMs,
      }));
  }
}

class LocalJsonPersistence implements WorldPersistence {
  private readonly filePath: string;
  private state: PersistedWorldSnapshot = {
    accounts: [],
    sessions: [],
    territories: [],
    jets: [],
  };
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedWorldSnapshot>;
      this.state = {
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        territories: Array.isArray(parsed.territories) ? parsed.territories : [],
        jets: Array.isArray(parsed.jets) ? parsed.jets : [],
      };
    } catch {
      // Start fresh if local file is unreadable
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      try {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        const tmp = `${this.filePath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf-8');
        fs.renameSync(tmp, this.filePath);
      } catch {
        // Ignore local dev flush error
      }
    }, 150);
  }

  public loadAll(): PersistedWorldSnapshot {
    return this.state;
  }

  public saveAccount(account: UserAccount): void {
    const idx = this.state.accounts.findIndex((a) => a.id === account.id);
    if (idx >= 0) this.state.accounts[idx] = { ...account };
    else this.state.accounts.push({ ...account });
    this.scheduleFlush();
  }

  public deleteAccount(id: string): void {
    this.state.accounts = this.state.accounts.filter((a) => a.id !== id);
    this.scheduleFlush();
  }

  public saveSession(session: UserSession): void {
    const idx = this.state.sessions.findIndex((s) => s.tokenHash === session.tokenHash);
    if (idx >= 0) this.state.sessions[idx] = { ...session };
    else this.state.sessions.push({ ...session });
    this.scheduleFlush();
  }

  public deleteSession(tokenHash: string): void {
    this.state.sessions = this.state.sessions.filter((s) => s.tokenHash !== tokenHash);
    this.scheduleFlush();
  }

  public deleteSessionsForUser(userId: string): void {
    this.state.sessions = this.state.sessions.filter((s) => s.userId !== userId);
    this.scheduleFlush();
  }

  public saveTerritory(territory: NetTerritory): void {
    const idx = this.state.territories.findIndex((t) => t.id === territory.id);
    if (idx >= 0) this.state.territories[idx] = { ...territory };
    else this.state.territories.push({ ...territory });
    this.scheduleFlush();
  }

  public deleteTerritory(id: string): void {
    this.state.territories = this.state.territories.filter((t) => t.id !== id);
    this.scheduleFlush();
  }

  public saveJet(jet: NetJetState): void {
    const idx = this.state.jets.findIndex((j) => j.id === jet.id);
    if (idx >= 0) this.state.jets[idx] = { ...jet };
    else this.state.jets.push({ ...jet });
    this.scheduleFlush();
  }

  public deleteJet(id: string): void {
    this.state.jets = this.state.jets.filter((j) => j.id !== id);
    this.scheduleFlush();
  }
}

async function readNodeRequestBody(req: IncomingMessage): Promise<string | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

async function sendWebResponseToNode(webRes: Response, nodeRes: ServerResponse): Promise<void> {
  nodeRes.statusCode = webRes.status;
  const setCookies =
    typeof (webRes.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie === 'function'
      ? (webRes.headers as Headers & { getSetCookie: () => string[] }).getSetCookie()
      : [];

  webRes.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    nodeRes.setHeader(key, value);
  });
  if (setCookies.length > 0) {
    nodeRes.setHeader('Set-Cookie', setCookies);
  }
  const buf = Buffer.from(await webRes.arrayBuffer());
  nodeRes.end(buf);
}

export function globeJetWsPlugin(): Plugin {
  return {
    name: 'globejet-ws-server',
    configureServer(server) {
      if (!server.httpServer) return;

      const dataPath = path.resolve(process.cwd(), 'data', 'local-world.json');
      const configPath = path.resolve(process.cwd(), 'data', 'local-config.json');
      const persistence = new LocalJsonPersistence(dataPath);
      const configStore = new LocalJsonConfigStore(configPath);
      const initialConfig = configStore.getLatestSync()?.config;
      const world = new GameWorldCore(persistence, initialConfig);
      const wss = new WebSocketServer({
        noServer: true,
        maxPayload: world.getConfig().server.maxWsMessageBytes,
      });

      let simTimer: ReturnType<typeof setInterval> | null = null;
      let nextSocketSeq = 1;

      const syncSimTimer = (): void => {
        if (world.hasActiveSimulation()) {
          if (simTimer === null) {
            simTimer = setInterval(() => {
              const stillActive = world.step(Date.now());
              if (!stillActive && simTimer !== null) {
                clearInterval(simTimer);
                simTimer = null;
              }
            }, world.getConfig().server.simTickMs);
          }
        } else if (simTimer !== null) {
          clearInterval(simTimer);
          simTimer = null;
        }
      };

      // Resume any pending returning jets or repairs from previous dev run
      syncSimTimer();

      // Mount /admin/config, /api/admin/config*, /api/net-info and /api/auth/* routes on Vite's HTTP middleware
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? '';
        if (rawUrl === '/admin/config' || rawUrl.startsWith('/api/admin/config')) {
          try {
            const host = req.headers.host || '127.0.0.1:5173';
            const fullUrl = `http://${host}${rawUrl}`;
            const headers = new Headers();
            for (const [k, v] of Object.entries(req.headers)) {
              if (typeof v === 'string') headers.set(k, v);
              else if (Array.isArray(v)) headers.set(k, v.join(', '));
            }
            const body = await readNodeRequestBody(req);
            const webReq = new Request(fullUrl, {
              method: req.method || 'GET',
              headers,
              body,
            });
            const webRes = await handleAdminConfigRequest(
              webReq,
              configStore,
              {
                ADMIN_TOKEN: process.env.ADMIN_TOKEN || 'dev-admin',
                APP_ORIGIN: process.env.APP_ORIGIN,
              },
              {
                onConfigApplied: (config, version) => {
                  world.updateConfig(config, version);
                  syncSimTimer();
                },
              }
            );
            await sendWebResponseToNode(webRes, res);
          } catch (err) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Admin config error' }));
          }
          return;
        }
        if (rawUrl === '/api/net-info' && (req.method === 'GET' || !req.method)) {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(
            JSON.stringify({
              edgeColo: 'LOCAL',
              doColo: 'LOCAL',
              workerToDoMs: 0,
              doName: 'local-dev',
              locationHint: 'local',
              onlineCount: world.getOnlineCount(),
            })
          );
          return;
        }
        if (!rawUrl.startsWith('/api/auth')) {
          next();
          return;
        }

        try {
          const host = req.headers.host || '127.0.0.1:5173';
          const fullUrl = `http://${host}${rawUrl}`;
          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === 'string') headers.set(k, v);
            else if (Array.isArray(v)) headers.set(k, v.join(', '));
          }
          const body = await readNodeRequestBody(req);
          const webReq = new Request(fullUrl, {
            method: req.method || 'GET',
            headers,
            body,
          });
          const webRes = await handleAuthRequest(webReq, world, {
            GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
            GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
            APP_ORIGIN: process.env.APP_ORIGIN,
          });
          syncSimTimer();
          await sendWebResponseToNode(webRes, res);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Auth error' }));
        }
      });

      server.httpServer.on('upgrade', (req, socket, head) => {
        const url = req.url ?? '';
        if (url === '/ws' || url.startsWith('/ws?')) {
          const host = req.headers.host || '127.0.0.1:5173';
          const checkHeaders = new Headers();
          if (typeof req.headers.origin === 'string') {
            checkHeaders.set('origin', req.headers.origin);
          }
          const checkReq = new Request(`http://${host}${url}`, { headers: checkHeaders });
          if (!isAllowedOrigin(checkReq, { APP_ORIGIN: process.env.APP_ORIGIN })) {
            socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }

          void authenticateRequest(req.headers.cookie ?? null, world).then((user) => {
            if (!user) {
              socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
              socket.destroy();
              return;
            }
            wss.handleUpgrade(req, socket, head, (ws) => {
              wss.emit('connection', ws, req, user.id);
            });
          });
        }
      });

      wss.on('connection', (ws: WebSocket, _req: IncomingMessage, userId: string) => {
        const socketId = `dev-${nextSocketSeq++}`;
        const adapter: ClientSocket = {
          id: socketId,
          send(payload: string) {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(payload);
            }
          },
          close(code?: number, reason?: string) {
            ws.close(code, reason);
          },
        };

        world.handleConnect(userId, adapter, {
          edgeColo: 'LOCAL',
          doColo: 'LOCAL',
          doName: 'local-dev',
          locationHint: 'local',
        });
        syncSimTimer();

        ws.on('message', (raw) => {
          world.handleMessage(userId, String(raw));
          syncSimTimer();
        });

        ws.on('close', () => {
          world.handleDisconnect(userId, socketId);
          syncSimTimer();
        });
      });
    },
  };
}
