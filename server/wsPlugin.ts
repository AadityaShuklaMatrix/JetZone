import type { Plugin } from 'vite';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  ClientMessage,
  NetJetHitEvent,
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

interface ServerBullet {
  ownerId: string;
  attackerCallsign: string;
  jetId: string;
  lat: number;
  lng: number;
  headingDeg: number;
  speedKmh: number;
  traveledKm: number;
  maxRangeKm: number;
  damage: number;
}

const CALLSIGN_POOL = ['VIPER', 'FALCON', 'RAPTOR', 'EAGLE', 'HAWK', 'COBRA', 'APEX', 'NOVA'];
const METERS_PER_DEG_LAT = 111_320;
const BULLET_DAMAGE = 5;
const BULLET_MAX_RANGE_KM = 4;
const JET_HIT_RADIUS_KM = 0.25;
const SIM_TICK_MS = 33;

function advanceCoords(
  lat: number,
  lng: number,
  headingDeg: number,
  distanceMeters: number
): { lat: number; lng: number } {
  const rad = (headingDeg * Math.PI) / 180;
  const dNorth = distanceMeters * Math.cos(rad);
  const dEast = distanceMeters * Math.sin(rad);
  const nextLat = Math.max(-84.5, Math.min(84.5, lat + dNorth / METERS_PER_DEG_LAT));
  const cosLat = Math.max(0.1, Math.cos((nextLat * Math.PI) / 180));
  let nextLng = lng + dEast / (METERS_PER_DEG_LAT * cosLat);
  if (nextLng > 180) nextLng -= 360;
  if (nextLng < -180) nextLng += 360;
  return { lat: nextLat, lng: nextLng };
}

function shortestLngDelta(fromLng: number, toLng: number): number {
  return ((((toLng - fromLng) % 360) + 540) % 360) - 180;
}

/** Minimum distance in km from point P to line segment A-B on local tangent plane */
function pointToSegmentDistKm(
  pLat: number,
  pLng: number,
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number
): number {
  const cosLat = Math.max(0.1, Math.cos((pLat * Math.PI) / 180));
  const ax = shortestLngDelta(pLng, aLng) * 111.32 * cosLat;
  const ay = (aLat - pLat) * 111.32;
  const bx = shortestLngDelta(pLng, bLng) * 111.32 * cosLat;
  const by = (bLat - pLat) * 111.32;

  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) {
    return Math.hypot(ax, ay);
  }
  const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(cx, cy);
}

function estimateJetPos(jet: NetJetState, nowMs: number): { lat: number; lng: number } {
  if (!jet.flying || jet.speedKmh <= 0) {
    return { lat: jet.lat, lng: jet.lng };
  }
  const elapsedSec = Math.min(0.5, Math.max(0, (nowMs - jet.timestampMs) / 1000));
  if (elapsedSec <= 0) {
    return { lat: jet.lat, lng: jet.lng };
  }
  const headingMid = jet.headingDeg + jet.turnRateDegPerSec * elapsedSec * 0.5;
  const distMeters = ((jet.speedKmh * 1000) / 3600) * elapsedSec;
  return advanceCoords(jet.lat, jet.lng, headingMid, distMeters);
}

export function globeJetWsPlugin(): Plugin {
  return {
    name: 'globejet-ws-server',
    configureServer(server) {
      if (!server.httpServer) return;

      const wss = new WebSocketServer({ noServer: true });
      const players = new Map<string, ConnectedPlayer>();
      const activeBullets: ServerBullet[] = [];
      let simTimer: ReturnType<typeof setInterval> | null = null;
      let lastSimMs = Date.now();
      let nextPlayerNum = 1;

      const send = (ws: WebSocket, msg: ServerMessage): void => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(msg));
        }
      };

      const broadcastAll = (msg: ServerMessage): void => {
        const payload = JSON.stringify(msg);
        for (const p of players.values()) {
          if (p.socket.readyState === WebSocket.OPEN) {
            p.socket.send(payload);
          }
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

      const stopSimIfIdle = (): void => {
        if (activeBullets.length === 0 && simTimer !== null) {
          clearInterval(simTimer);
          simTimer = null;
        }
      };

      const stepBulletsServer = (): void => {
        const now = Date.now();
        const dtSec = Math.min(0.1, Math.max(0.005, (now - lastSimMs) / 1000));
        lastSimMs = now;

        for (let i = activeBullets.length - 1; i >= 0; i--) {
          const b = activeBullets[i];
          const prevLat = b.lat;
          const prevLng = b.lng;
          const stepMeters = ((b.speedKmh * 1000) / 3600) * dtSec;
          const next = advanceCoords(prevLat, prevLng, b.headingDeg, stepMeters);
          b.lat = next.lat;
          b.lng = next.lng;
          b.traveledKm += stepMeters / 1000;

          let hitDetected = false;

          // Check against all flying enemy jets
          for (const targetPlayer of players.values()) {
            if (targetPlayer.id === b.ownerId) continue;

            for (const targetJet of targetPlayer.jets.values()) {
              if (!targetJet.flying || targetJet.hp <= 0) continue;

              const est = estimateJetPos(targetJet, now);
              const distKm = pointToSegmentDistKm(
                est.lat,
                est.lng,
                prevLat,
                prevLng,
                next.lat,
                next.lng
              );

              if (distKm <= JET_HIT_RADIUS_KM) {
                targetJet.hp = Math.max(0, targetJet.hp - b.damage);
                const destroyed = targetJet.hp <= 0;

                const hitEvent: NetJetHitEvent = {
                  jetId: targetJet.id,
                  targetOwnerId: targetPlayer.id,
                  targetCallsign: targetPlayer.callsign,
                  targetLabel: targetJet.label,
                  attackerOwnerId: b.ownerId,
                  attackerCallsign: b.attackerCallsign,
                  damage: b.damage,
                  hp: targetJet.hp,
                  maxHp: targetJet.maxHp,
                  destroyed,
                  hitLat: est.lat,
                  hitLng: est.lng,
                  timestampMs: now,
                };
                broadcastAll({ type: 'JET_HIT', hit: hitEvent });

                // Milestone 6: reset shot-down jet to its home base at 100 HP so dogfighting continues cleanly
                if (destroyed) {
                  const baseLat = targetPlayer.territory?.centerLat ?? targetJet.lat;
                  const baseLng = targetPlayer.territory?.centerLng ?? targetJet.lng;
                  targetJet.lat = baseLat;
                  targetJet.lng = baseLng;
                  targetJet.headingDeg = 0;
                  targetJet.speedKmh = 0;
                  targetJet.turnRateDegPerSec = 0;
                  targetJet.flying = false;
                  targetJet.hp = targetJet.maxHp;
                  targetJet.boostPhase = 'ready';
                  targetJet.boostTimerSec = 0;
                  targetJet.waypoint = null;
                  targetJet.timestampMs = now;
                  broadcastAll({ type: 'JET_STATE', jet: targetJet });
                }

                hitDetected = true;
                break;
              }
            }
            if (hitDetected) break;
          }

          if (hitDetected || b.traveledKm >= b.maxRangeKm) {
            activeBullets.splice(i, 1);
          }
        }

        stopSimIfIdle();
      };

      const ensureSimRunning = (): void => {
        if (simTimer !== null) return;
        lastSimMs = Date.now();
        simTimer = setInterval(stepBulletsServer, SIM_TICK_MS);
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
                hp: j.hp ?? 100,
                maxHp: j.maxHp ?? 100,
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
            // Preserve server-authoritative HP so client updates never overwrite combat damage
            const prev = player.jets.get(msg.jet.id);
            const stamped: NetJetState = {
              ...msg.jet,
              ownerId: player.id,
              ownerCallsign: player.callsign,
              hp: prev ? prev.hp : (msg.jet.hp ?? 100),
              maxHp: prev ? prev.maxHp : (msg.jet.maxHp ?? 100),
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

            activeBullets.push({
              ownerId: player.id,
              attackerCallsign: player.callsign,
              jetId: stampedShot.jetId,
              lat: stampedShot.lat,
              lng: stampedShot.lng,
              headingDeg: stampedShot.headingDeg,
              speedKmh: stampedShot.speedKmh,
              traveledKm: 0,
              maxRangeKm: BULLET_MAX_RANGE_KM,
              damage: BULLET_DAMAGE,
            });
            ensureSimRunning();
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
