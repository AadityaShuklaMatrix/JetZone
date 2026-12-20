import type { Plugin } from 'vite';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  ClientMessage,
  NetJetState,
  NetShotEvent,
  NetTerritory,
  ServerMessage,
} from '../src/netProtocol';

interface ConnectedPlayer {
  id: string;
  callsign: string;
  socket: WebSocket;
  territory: NetTerritory | null;
  jets: Map<string, NetJetState>;
}

const CALLSIGN_POOL = ['VIPER', 'FALCON', 'RAPTOR', 'EAGLE', 'HAWK', 'COBRA', 'APEX', 'NOVA'];

export function globeJetWsPlugin(): Plugin {
  return {
    name: 'globejet-ws-server',
    configureServer(server) {
      if (!server.httpServer) return;

      const wss = new WebSocketServer({ noServer: true });
      const players = new Map<string, ConnectedPlayer>();
      let nextPlayerNum = 1;

      const send = (ws: WebSocket, msg: ServerMessage): void => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(msg));
        }
      };

      const broadcastExcept = (excludePlayerId: string, msg: ServerMessage): void => {
        const payload = JSON.stringify(msg);
        for (const [id, p] of players) {
          if (id !== excludePlayerId && p.socket.readyState === WebSocket.OPEN) {
            p.socket.send(payload);
          }
        }
      };

      server.httpServer.on('upgrade', (req, socket, head) => {
        const url = req.url ?? '';
        if (url === '/ws' || url.startsWith('/ws?')) {
          wss.handleUpgrade(req, socket, head, (ws) => {
            wss.emit('connection', ws, req);
          });
        }
      });

      wss.on('connection', (ws) => {
        const num = nextPlayerNum++;
        const playerId = `p${num}`;
        const defaultCallsign = `${CALLSIGN_POOL[(num - 1) % CALLSIGN_POOL.length]}-${num}`;

        const player: ConnectedPlayer = {
          id: playerId,
          callsign: defaultCallsign,
          socket: ws,
          territory: null,
          jets: new Map(),
        };
        players.set(playerId, player);

        // Send current world snapshot to the newly connected tab
        const territories: NetTerritory[] = [];
        const jets: NetJetState[] = [];
        for (const [otherId, other] of players) {
          if (otherId === playerId) continue;
          if (other.territory) territories.push(other.territory);
          for (const j of other.jets.values()) {
            jets.push(j);
          }
        }

        send(ws, {
          type: 'WELCOME',
          playerId,
          callsign: defaultCallsign,
          serverTimeMs: Date.now(),
          territories,
          jets,
        });

        ws.on('message', (raw) => {
          let msg: ClientMessage;
          try {
            msg = JSON.parse(String(raw)) as ClientMessage;
          } catch {
            return;
          }

          const now = Date.now();

          if (msg.type === 'JOIN') {
            player.callsign = msg.callsign?.trim() || defaultCallsign;
            player.territory = {
              ...msg.territory,
              ownerId: player.id,
              ownerCallsign: player.callsign,
            };
            player.jets.clear();
            const joinedJets: NetJetState[] = [];
            for (const j of msg.jets) {
              const stamped: NetJetState = {
                ...j,
                ownerId: player.id,
                ownerCallsign: player.callsign,
                timestampMs: now,
              };
              player.jets.set(stamped.id, stamped);
              joinedJets.push(stamped);
            }

            broadcastExcept(player.id, {
              type: 'PLAYER_JOINED',
              playerId: player.id,
              callsign: player.callsign,
              territory: player.territory,
              jets: joinedJets,
            });
          } else if (msg.type === 'JET_UPDATE') {
            const stamped: NetJetState = {
              ...msg.jet,
              ownerId: player.id,
              ownerCallsign: player.callsign,
              timestampMs: now,
            };
            player.jets.set(stamped.id, stamped);
            broadcastExcept(player.id, {
              type: 'JET_STATE',
              jet: stamped,
            });
          } else if (msg.type === 'SHOT_FIRED') {
            const stampedShot: NetShotEvent = {
              ...msg.shot,
              ownerId: player.id,
              timestampMs: now,
            };
            broadcastExcept(player.id, {
              type: 'SHOT_FIRED',
              shot: stampedShot,
            });
          }
        });

        ws.on('close', () => {
          players.delete(playerId);
          broadcastExcept(playerId, {
            type: 'PLAYER_LEFT',
            playerId,
          });
        });
      });
    },
  };
}
