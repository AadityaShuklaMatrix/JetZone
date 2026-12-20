import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { GAME_CONFIG } from '../shared/config';
import { SquareId } from '../shared/grid';
import { ClientEvent, ServerEvent } from '../shared/protocol';
import { GameDatabase } from './db';
import { computeVisibleSnapshot, isPositionVisibleToPlayer } from './radar';
import { attachWorldSystems } from './systems';
import { GameWorld, WorldNotification } from './world';

interface ConnectedClient {
  ws: WebSocket;
  playerId: string;
  knownJets: Set<string>;
  knownSquares: Set<SquareId>;
}

export interface GameServerHandle {
  close: () => Promise<void>;
  port: number;
  world: GameWorld;
}

export async function startGameServer(options: {
  port?: number;
  dbPath?: string;
  devMode?: boolean;
} = {}): Promise<GameServerHandle> {
  const dbPath = options.dbPath ?? 'data/globejet.sqlite';
  const devMode = options.devMode ?? process.env.NODE_ENV !== 'production';
  const db = new GameDatabase(dbPath);
  const world = new GameWorld(db, Date.now());
  attachWorldSystems(world, { devMode });

  const clients = new Map<string, ConnectedClient>();
  const socketToPlayer = new Map<WebSocket, string>();
  const disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();

  function send(ws: WebSocket, event: ServerEvent): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(event));
    }
  }

  function syncRadarDiffs(client: ConnectedClient, nowMs: number): void {
    const { visibleJetIds, visibleSquareIds } = computeVisibleSnapshot(world, client.playerId, nowMs);

    // Squares entering / leaving radar
    for (const sqId of visibleSquareIds) {
      if (!client.knownSquares.has(sqId)) {
        const sq = world.getSquare(sqId);
        if (sq) {
          client.knownSquares.add(sqId);
          send(client.ws, { type: 'RADAR_ENTER', square: sq });
        }
      }
    }
    for (const sqId of Array.from(client.knownSquares)) {
      if (!visibleSquareIds.has(sqId)) {
        client.knownSquares.delete(sqId);
        send(client.ws, { type: 'RADAR_EXIT', squareId: sqId });
      }
    }

    // Jets entering / leaving radar
    for (const jetId of visibleJetIds) {
      if (!client.knownJets.has(jetId)) {
        const jet = world.getJet(jetId);
        if (jet) {
          client.knownJets.add(jetId);
          send(client.ws, { type: 'RADAR_ENTER', jet: world.cloneJet(jet) });
        }
      }
    }
    for (const jetId of Array.from(client.knownJets)) {
      if (!visibleJetIds.has(jetId)) {
        client.knownJets.delete(jetId);
        send(client.ws, { type: 'RADAR_EXIT', jetId });
      }
    }
  }

  function dispatchNotifications(notifications: WorldNotification[], nowMs: number): void {
    for (const n of notifications) {
      if (n.targetPlayerId === 'RADAR_SCOPED') {
        for (const client of clients.values()) {
          if (n.event.type === 'JET_UPDATE') {
            if (
              n.event.jet.ownerId === client.playerId ||
              client.knownJets.has(n.event.jet.id) ||
              (n.focusPos && isPositionVisibleToPlayer(world, client.playerId, n.focusPos, nowMs))
            ) {
              client.knownJets.add(n.event.jet.id);
              send(client.ws, n.event);
            }
          } else if (n.event.type === 'JET_REMOVED') {
            if (client.knownJets.has(n.event.jetId)) {
              client.knownJets.delete(n.event.jetId);
              send(client.ws, n.event);
            }
          } else if (n.event.type === 'SQUARE_UPDATE') {
            if (
              n.event.square.ownerId === client.playerId ||
              client.knownSquares.has(n.event.square.id) ||
              (n.focusPos && isPositionVisibleToPlayer(world, client.playerId, n.focusPos, nowMs))
            ) {
              client.knownSquares.add(n.event.square.id);
              send(client.ws, n.event);
            }
          } else if (
            n.focusPos &&
            isPositionVisibleToPlayer(world, client.playerId, n.focusPos, nowMs)
          ) {
            send(client.ws, n.event);
          }
        }
      } else {
        const client = clients.get(n.targetPlayerId);
        if (client) send(client.ws, n.event);
      }
    }

    // Recompute radar enter/exit diffs after every event batch or tick
    for (const client of clients.values()) {
      syncRadarDiffs(client, nowMs);
    }
  }

  const httpServer = http.createServer((req, res) => {
    if (req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          players: world.getAllPlayers().length,
          online: clients.size,
          devMode,
        })
      );
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });

  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

  wss.on('connection', ws => {
    ws.on('message', raw => {
      let msg: ClientEvent;
      try {
        msg = JSON.parse(String(raw)) as ClientEvent;
      } catch {
        return;
      }
      const nowMs = Date.now();

      if (msg.type === 'PING') {
        send(ws, { type: 'PONG', clientPerfMs: msg.clientPerfMs, serverNowMs: nowMs });
        return;
      }

      if (msg.type === 'AUTH') {
        const res = world.loginPlayer(msg.payload, nowMs);
        if (!res.ok) {
          send(ws, { type: 'AUTH_ERROR', error: res.error });
          return;
        }
        const player = res.player;

        // Cancel any pending 3.0s socket-drop grace timer on reconnect
        const pendingTimer = disconnectTimers.get(player.id);
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          disconnectTimers.delete(player.id);
        }

        const { visibleJetIds, visibleSquareIds } = computeVisibleSnapshot(world, player.id, nowMs);
        const client: ConnectedClient = {
          ws,
          playerId: player.id,
          knownJets: new Set(visibleJetIds),
          knownSquares: new Set(visibleSquareIds),
        };
        clients.set(player.id, client);
        socketToPlayer.set(ws, player.id);

        const visibleSquares = Array.from(visibleSquareIds)
          .map(id => world.getSquare(id))
          .filter((s): s is NonNullable<typeof s> => Boolean(s));
        const visibleJets = Array.from(visibleJetIds)
          .map(id => world.getJet(id))
          .filter((j): j is NonNullable<typeof j> => Boolean(j))
          .map(j => world.cloneJet(j));

        send(ws, {
          type: 'AUTH_OK',
          playerId: player.id,
          callsign: player.callsign,
          token: player.token,
          mainJetId: player.mainJetId,
          respawnAvailableAtMs: player.respawnAvailableAtMs,
          friendlyPlayerIds: [...player.friendlyPlayerIds],
          ownedSquares: world.getPlayerSquares(player.id),
          ownedJets: world.getPlayerJets(player.id).map(j => world.cloneJet(j)),
          visibleSquares,
          visibleJets,
          devMode,
          serverNowMs: nowMs,
        });

        // Immediately sync nearby online clients so they receive RADAR_ENTER for the new player
        for (const other of clients.values()) {
          if (other.playerId !== player.id) syncRadarDiffs(other, nowMs);
        }
        return;
      }

      const playerId = socketToPlayer.get(ws);
      if (!playerId) return;

      const notifs = world.handleClientEvent(playerId, msg, nowMs);
      dispatchNotifications(notifs, nowMs);

      if (msg.type === 'LEAVE') {
        const timer = disconnectTimers.get(playerId);
        if (timer) {
          clearTimeout(timer);
          disconnectTimers.delete(playerId);
        }
        clients.delete(playerId);
        socketToPlayer.delete(ws);
      }
    });

    ws.on('close', () => {
      const playerId = socketToPlayer.get(ws);
      if (!playerId) return;
      socketToPlayer.delete(ws);
      const current = clients.get(playerId);
      if (current && current.ws === ws) {
        clients.delete(playerId);
        // 3.0s reconnect grace window before invoking authoritative handlePlayerLeave
        const timer = setTimeout(() => {
          disconnectTimers.delete(playerId);
          if (!clients.has(playerId)) {
            const leaveNow = Date.now();
            const notifs = world.handlePlayerLeave(playerId, leaveNow);
            dispatchNotifications(notifs, leaveNow);
          }
        }, GAME_CONFIG.DISCONNECT_GRACE_MS);
        disconnectTimers.set(playerId, timer);
      }
    });
  });

  const tickInterval = setInterval(() => {
    const nowMs = Date.now();
    const notifs = world.stepWorld(nowMs);
    dispatchNotifications(notifs, nowMs);
  }, GAME_CONFIG.SERVER_TICK_MS);

  await new Promise<void>(resolve => {
    httpServer.listen(options.port ?? 3001, () => resolve());
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : options.port ?? 3001;

  return {
    port: actualPort,
    world,
    close: async () => {
      clearInterval(tickInterval);
      for (const timer of disconnectTimers.values()) clearTimeout(timer);
      disconnectTimers.clear();
      for (const c of clients.values()) c.ws.close();
      clients.clear();
      await new Promise<void>(resolve => wss.close(() => resolve()));
      await new Promise<void>(resolve => httpServer.close(() => resolve()));
      db.saveWorldSnapshot(world.getAllPlayers(), world.getAllSquares(), world.getAllJets());
      db.close();
    },
  };
}
