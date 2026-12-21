import type {
  ClientMessage,
  NetJetHitEvent,
  NetJetRepairEvent,
  NetJetState,
  NetShotEvent,
  NetTerritory,
  NetTerritoryCapturedEvent,
  ServerMessage,
} from '../src/netProtocol';

export interface UserAccount {
  id: string;
  email: string;
  callsign: string;
  passwordHash: string | null;
  googleSub: string | null;
  authProvider: 'email' | 'google';
  nextJetSeq: number;
  createdAtMs: number;
}

export interface UserSession {
  tokenHash: string;
  userId: string;
  expiresAtMs: number;
}

export interface PersistedWorldSnapshot {
  accounts: UserAccount[];
  sessions: UserSession[];
  territories: NetTerritory[];
  jets: NetJetState[];
}

export interface WorldPersistence {
  loadAll(): PersistedWorldSnapshot;
  saveAccount(account: UserAccount): void;
  saveSession(session: UserSession): void;
  deleteSession(tokenHash: string): void;
  saveTerritory(territory: NetTerritory): void;
  deleteTerritory(id: string): void;
  saveJet(jet: NetJetState): void;
  deleteJet(id: string): void;
}

export interface ClientSocket {
  id: string;
  send(payload: string): void;
  close?(code?: number, reason?: string): void;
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

const METERS_PER_DEG_LAT = 111_320;
const BULLET_DAMAGE = 5;
const BULLET_MAX_RANGE_KM = 4;
const JET_HIT_RADIUS_KM = 0.25;
const REPAIR_TICK_MS = 500;
const REPAIR_HP_PER_TICK = 5; // +10 HP/sec while landed
const WIPEOUT_RESPAWN_DELAY_SEC = 15;
const CRUISE_SPEED_KMH = 1000;
const CRUISE_TURN_RATE_DEG_PER_SEC = 75;
const LANDING_TOUCHDOWN_RADIUS_KM = 0.55;
const AUTOPILOT_BROADCAST_MS = 250;
const AUTOPILOT_PERSIST_MS = 2000;

function wrapHeadingDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

function shortestLngDelta(fromLng: number, toLng: number): number {
  return ((((toLng - fromLng) % 360) + 540) % 360) - 180;
}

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

function approxDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLatKm = (lat2 - lat1) * 111.32;
  const avgLatRad = (((lat1 + lat2) * 0.5) * Math.PI) / 180;
  const dLngKm = shortestLngDelta(lng1, lng2) * 111.32 * Math.max(0.1, Math.cos(avgLatRad));
  return Math.hypot(dLatKm, dLngKm);
}

function bearingDegBetween(fromLat: number, fromLng: number, toLat: number, toLng: number): number {
  const dNorth = (toLat - fromLat) * 111.32;
  const avgLatRad = (((fromLat + toLat) * 0.5) * Math.PI) / 180;
  const dEast = shortestLngDelta(fromLng, toLng) * 111.32 * Math.max(0.1, Math.cos(avgLatRad));
  return wrapHeadingDeg((Math.atan2(dEast, dNorth) * 180) / Math.PI);
}

function isPointInRing(lat: number, lng: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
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

export class GameWorldCore {
  private readonly persistence: WorldPersistence;
  private readonly accounts = new Map<string, UserAccount>();
  private readonly accountsByEmail = new Map<string, UserAccount>();
  private readonly sessions = new Map<string, UserSession>();
  private readonly territories = new Map<string, NetTerritory>();
  private readonly jets = new Map<string, NetJetState>();
  private readonly connected = new Map<string, ClientSocket>();
  private readonly activeBullets: ServerBullet[] = [];

  private lastSimMs = Date.now();
  private lastRepairMs = Date.now();
  private lastAutopilotBroadcastMs = 0;
  private lastAutopilotPersistMs = 0;

  constructor(persistence: WorldPersistence) {
    this.persistence = persistence;
    this.hydrate();
  }

  private hydrate(): void {
    const snap = this.persistence.loadAll();
    for (const acc of snap.accounts) {
      this.accounts.set(acc.id, acc);
      this.accountsByEmail.set(acc.email.toLowerCase(), acc);
    }
    const now = Date.now();
    for (const sess of snap.sessions) {
      if (sess.expiresAtMs > now) {
        this.sessions.set(sess.tokenHash, sess);
      }
    }
    for (const terr of snap.territories) {
      this.territories.set(terr.id, terr);
    }
    for (const jet of snap.jets) {
      this.jets.set(jet.id, jet);
    }
  }

  // ---- Account & Session Management ----

  public findAccountByEmail(email: string): UserAccount | null {
    return this.accountsByEmail.get(email.toLowerCase()) ?? null;
  }

  public findAccountById(userId: string): UserAccount | null {
    return this.accounts.get(userId) ?? null;
  }

  public createAccount(params: {
    email: string;
    callsign: string;
    passwordHash: string | null;
    googleSub?: string | null;
    authProvider: 'email' | 'google';
  }): UserAccount {
    const normalizedEmail = params.email.toLowerCase();
    const existing = this.accountsByEmail.get(normalizedEmail);
    if (existing) {
      return existing;
    }
    const id = `u_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const account: UserAccount = {
      id,
      email: normalizedEmail,
      callsign: params.callsign,
      passwordHash: params.passwordHash,
      googleSub: params.googleSub ?? null,
      authProvider: params.authProvider,
      nextJetSeq: 2,
      createdAtMs: Date.now(),
    };
    this.accounts.set(account.id, account);
    this.accountsByEmail.set(account.email, account);
    this.persistence.saveAccount(account);
    return account;
  }

  public createSession(tokenHash: string, userId: string, expiresAtMs: number): void {
    const session: UserSession = { tokenHash, userId, expiresAtMs };
    this.sessions.set(tokenHash, session);
    this.persistence.saveSession(session);
  }

  public getAccountBySessionHash(tokenHash: string, nowMs: number): UserAccount | null {
    const session = this.sessions.get(tokenHash);
    if (!session) return null;
    if (session.expiresAtMs <= nowMs) {
      this.sessions.delete(tokenHash);
      this.persistence.deleteSession(tokenHash);
      return null;
    }
    return this.accounts.get(session.userId) ?? null;
  }

  public deleteSession(tokenHash: string): void {
    this.sessions.delete(tokenHash);
    this.persistence.deleteSession(tokenHash);
  }

  // ---- Connection Lifecycle ----

  public getOnlineCount(): number {
    return this.connected.size;
  }

  public hasConnectedClients(): boolean {
    return this.connected.size > 0;
  }

  public hasActiveBullets(): boolean {
    return this.activeBullets.length > 0;
  }

  public hasDisconnectedAirborneJets(): boolean {
    for (const j of this.jets.values()) {
      if (j.flying && !this.connected.has(j.ownerId)) {
        return true;
      }
    }
    return false;
  }

  public hasRepairingJets(): boolean {
    for (const j of this.jets.values()) {
      if (!j.flying && j.hp > 0 && j.hp < j.maxHp) {
        return true;
      }
    }
    return false;
  }

  public hasActiveSimulation(): boolean {
    return (
      this.activeBullets.length > 0 ||
      this.hasDisconnectedAirborneJets() ||
      this.hasRepairingJets()
    );
  }

  private sendTo(socket: ClientSocket, msg: ServerMessage): void {
    try {
      socket.send(JSON.stringify(msg));
    } catch {
      // Ignore broken socket
    }
  }

  private broadcastAll(msg: ServerMessage): void {
    const payload = JSON.stringify(msg);
    for (const sock of this.connected.values()) {
      try {
        sock.send(payload);
      } catch {
        // Ignore broken socket
      }
    }
  }

  private broadcastExcept(excludeUserId: string, msg: ServerMessage): void {
    const payload = JSON.stringify(msg);
    for (const [uid, sock] of this.connected) {
      if (uid === excludeUserId) continue;
      try {
        sock.send(payload);
      } catch {
        // Ignore broken socket
      }
    }
  }

  public handleConnect(userId: string, socket: ClientSocket): void {
    const account = this.accounts.get(userId);
    if (!account) {
      socket.close?.(4001, 'Unauthorized');
      return;
    }

    const prev = this.connected.get(userId);
    // Register the new socket BEFORE closing the old one so prev's close handler
    // sees a different socketId and never triggers disconnect return-to-base.
    this.connected.set(userId, socket);
    if (prev && prev.id !== socket.id) {
      try {
        prev.close?.(4000, 'Replaced by new session');
      } catch {
        // Ignore
      }
    }

    const ownTerritories: NetTerritory[] = [];
    const otherTerritories: NetTerritory[] = [];
    for (const t of this.territories.values()) {
      if (t.ownerId === userId) {
        ownTerritories.push(t);
      } else {
        otherTerritories.push(t);
      }
    }

    const ownJets: NetJetState[] = [];
    const otherJets: NetJetState[] = [];
    for (const j of this.jets.values()) {
      if (j.ownerId === userId) {
        ownJets.push(j);
      } else {
        otherJets.push(j);
      }
    }

    this.sendTo(socket, {
      type: 'WELCOME',
      playerId: account.id,
      callsign: account.callsign,
      email: account.email,
      serverTimeMs: Date.now(),
      onlineCount: this.connected.size,
      ownTerritories,
      ownJets,
      territories: otherTerritories,
      jets: otherJets,
    });
  }

  public disconnectUser(userId: string): void {
    const sock = this.connected.get(userId);
    if (sock) {
      this.handleDisconnect(userId, sock.id);
      try {
        sock.close?.(1000, 'Logged out');
      } catch {
        // Ignore
      }
    }
  }

  /**
   * Upon disconnect, keep all owned territories and jets intact, and automatically
   * route every airborne jet owned by this player back to its home base to land.
   */
  public handleDisconnect(userId: string, socketId: string): void {
    const current = this.connected.get(userId);
    if (!current || current.id !== socketId) return;
    this.connected.delete(userId);

    const now = Date.now();
    for (const jet of this.jets.values()) {
      if (jet.ownerId !== userId || !jet.flying) continue;

      const home = this.pickReturnHomeTerritory(userId, jet);
      if (home) {
        jet.waypoint = {
          lat: home.centerLat,
          lng: home.centerLng,
          orbitRadiusKm: 0,
          phase: 'landing',
        };
      }
      jet.speedKmh = CRUISE_SPEED_KMH;
      jet.boostPhase = 'ready';
      jet.timestampMs = now;
      this.persistence.saveJet(jet);

      this.broadcastExcept(userId, {
        type: 'JET_STATE',
        jet,
      });
    }

    this.broadcastExcept(userId, {
      type: 'PLAYER_LEFT',
      playerId: userId,
      onlineCount: this.connected.size,
    });
  }

  private pickReturnHomeTerritory(userId: string, jet: NetJetState): NetTerritory | null {
    const parent = this.territories.get(jet.parentTerritoryId);
    if (parent && parent.ownerId === userId) {
      return parent;
    }
    let best: NetTerritory | null = null;
    let bestDist = Infinity;
    for (const t of this.territories.values()) {
      if (t.ownerId !== userId) continue;
      const d = approxDistanceKm(jet.lat, jet.lng, t.centerLat, t.centerLng);
      if (d < bestDist) {
        bestDist = d;
        best = t;
      }
    }
    return best;
  }

  // ---- Incoming Client Messages ----

  public handleMessage(userId: string, raw: string): void {
    const account = this.accounts.get(userId);
    if (!account) return;

    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      return;
    }

    const now = Date.now();

    if (msg.type === 'JOIN') {
      const nextCallsign = msg.callsign?.trim() || account.callsign;
      if (nextCallsign !== account.callsign) {
        account.callsign = nextCallsign;
        this.persistence.saveAccount(account);
      }

      const terr: NetTerritory = {
        ...msg.territory,
        ownerId: account.id,
        ownerCallsign: account.callsign,
      };
      this.territories.set(terr.id, terr);
      this.persistence.saveTerritory(terr);

      const joinedJets: NetJetState[] = [];
      for (const j of msg.jets) {
        const existing = this.jets.get(j.id);
        if (existing && existing.ownerId === account.id) {
          // Never overwrite an already-persisted jet with a stale JOIN replay
          joinedJets.push(existing);
          continue;
        }
        const stamped: NetJetState = {
          ...j,
          ownerId: account.id,
          ownerCallsign: account.callsign,
          parentTerritoryId: j.parentTerritoryId || terr.id,
          hp: j.hp ?? 100,
          maxHp: j.maxHp ?? 100,
          timestampMs: now,
        };
        this.jets.set(stamped.id, stamped);
        this.persistence.saveJet(stamped);
        joinedJets.push(stamped);
      }
      account.nextJetSeq = Math.max(account.nextJetSeq, joinedJets.length + 1);
      this.persistence.saveAccount(account);

      this.broadcastExcept(account.id, {
        type: 'PLAYER_JOINED',
        playerId: account.id,
        callsign: account.callsign,
        onlineCount: this.connected.size,
        territory: terr,
        jets: joinedJets,
      });
    } else if (msg.type === 'JET_UPDATE') {
      const prev = this.jets.get(msg.jet.id);
      if (prev && prev.ownerId !== account.id) return;

      const stamped: NetJetState = {
        ...msg.jet,
        ownerId: account.id,
        ownerCallsign: account.callsign,
        parentTerritoryId: prev?.parentTerritoryId ?? msg.jet.parentTerritoryId,
        hp: prev ? prev.hp : (msg.jet.hp ?? 100),
        maxHp: prev ? prev.maxHp : (msg.jet.maxHp ?? 100),
        timestampMs: now,
      };
      this.jets.set(stamped.id, stamped);
      this.persistence.saveJet(stamped);

      this.broadcastExcept(account.id, {
        type: 'JET_STATE',
        jet: stamped,
      });
    } else if (msg.type === 'SHOT_FIRED') {
      const stampedShot: NetShotEvent = {
        ...msg.shot,
        ownerId: account.id,
        timestampMs: now,
      };
      this.broadcastExcept(account.id, {
        type: 'SHOT_FIRED',
        shot: stampedShot,
      });

      this.activeBullets.push({
        ownerId: account.id,
        attackerCallsign: account.callsign,
        jetId: stampedShot.jetId,
        lat: stampedShot.lat,
        lng: stampedShot.lng,
        headingDeg: stampedShot.headingDeg,
        speedKmh: stampedShot.speedKmh,
        traveledKm: 0,
        maxRangeKm: BULLET_MAX_RANGE_KM,
        damage: BULLET_DAMAGE,
      });
    }
  }

  // ---- Server Simulation Step ----

  public step(nowMs: number = Date.now()): boolean {
    const dtSec = Math.min(0.25, Math.max(0.005, (nowMs - this.lastSimMs) / 1000));
    this.lastSimMs = nowMs;

    if (this.activeBullets.length > 0) {
      this.stepBullets(nowMs, dtSec);
    }

    if (this.hasDisconnectedAirborneJets()) {
      this.stepDisconnectedAutopilot(nowMs, dtSec);
    }

    if (nowMs - this.lastRepairMs >= REPAIR_TICK_MS) {
      this.lastRepairMs = nowMs;
      if (this.hasRepairingJets()) {
        this.stepRepairs(nowMs);
      }
    }

    return this.hasActiveSimulation();
  }

  private stepBullets(nowMs: number, dtSec: number): void {
    for (let i = this.activeBullets.length - 1; i >= 0; i--) {
      const b = this.activeBullets[i];
      const prevLat = b.lat;
      const prevLng = b.lng;
      const stepMeters = ((b.speedKmh * 1000) / 3600) * dtSec;
      const next = advanceCoords(prevLat, prevLng, b.headingDeg, stepMeters);
      b.lat = next.lat;
      b.lng = next.lng;
      b.traveledKm += stepMeters / 1000;

      let hitDetected = false;

      for (const targetJet of this.jets.values()) {
        if (targetJet.ownerId === b.ownerId) continue;
        if (!targetJet.flying || targetJet.hp <= 0) continue;

        const est = estimateJetPos(targetJet, nowMs);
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
            targetOwnerId: targetJet.ownerId,
            targetCallsign: targetJet.ownerCallsign,
            targetLabel: targetJet.label,
            attackerOwnerId: b.ownerId,
            attackerCallsign: b.attackerCallsign,
            damage: b.damage,
            hp: targetJet.hp,
            maxHp: targetJet.maxHp,
            destroyed,
            hitLat: est.lat,
            hitLng: est.lng,
            timestampMs: nowMs,
          };
          this.broadcastAll({ type: 'JET_HIT', hit: hitEvent });

          if (destroyed) {
            this.jets.delete(targetJet.id);
            this.persistence.deleteJet(targetJet.id);

            const attacker = this.accounts.get(b.ownerId);
            let capturedTerritory: NetTerritory | null = null;
            let spawnedJet: NetJetState | null = null;

            const parentTerr = this.territories.get(targetJet.parentTerritoryId);
            if (parentTerr && parentTerr.ownerId === targetJet.ownerId && attacker) {
              parentTerr.ownerId = attacker.id;
              parentTerr.ownerCallsign = attacker.callsign;
              this.persistence.saveTerritory(parentTerr);
              capturedTerritory = { ...parentTerr };

              const jetSeq = attacker.nextJetSeq++;
              this.persistence.saveAccount(attacker);

              spawnedJet = {
                id: `${attacker.id}-j${jetSeq}`,
                ownerId: attacker.id,
                ownerCallsign: attacker.callsign,
                parentTerritoryId: parentTerr.id,
                label: `J${jetSeq}`,
                lat: parentTerr.centerLat,
                lng: parentTerr.centerLng,
                headingDeg: 0,
                speedKmh: 0,
                turnRateDegPerSec: 0,
                flying: false,
                landedTerritoryId: parentTerr.id,
                pitStopTimerSec: null,
                hp: 100,
                maxHp: 100,
                boostPhase: 'ready',
                boostTimerSec: 15,
                waypoint: null,
                timestampMs: nowMs,
              };
              this.jets.set(spawnedJet.id, spawnedJet);
              this.persistence.saveJet(spawnedJet);
            }

            let victimRemainingJets = 0;
            for (const j of this.jets.values()) {
              if (j.ownerId === targetJet.ownerId) victimRemainingJets++;
            }

            const captureEvent: NetTerritoryCapturedEvent = {
              destroyedJetId: targetJet.id,
              destroyedJetLabel: targetJet.label,
              victimOwnerId: targetJet.ownerId,
              victimCallsign: targetJet.ownerCallsign,
              attackerOwnerId: b.ownerId,
              attackerCallsign: b.attackerCallsign,
              capturedTerritory,
              spawnedJet,
              victimWipedOut: victimRemainingJets === 0,
              respawnDelaySec: WIPEOUT_RESPAWN_DELAY_SEC,
              timestampMs: nowMs,
            };
            this.broadcastAll({ type: 'TERRITORY_CAPTURED', capture: captureEvent });
          } else {
            this.persistence.saveJet(targetJet);
          }

          hitDetected = true;
          break;
        }
      }

      if (hitDetected || b.traveledKm >= b.maxRangeKm) {
        this.activeBullets.splice(i, 1);
      }
    }
  }

  private stepDisconnectedAutopilot(nowMs: number, dtSec: number): void {
    const shouldBroadcast = nowMs - this.lastAutopilotBroadcastMs >= AUTOPILOT_BROADCAST_MS;
    const shouldPersist = nowMs - this.lastAutopilotPersistMs >= AUTOPILOT_PERSIST_MS;
    if (shouldBroadcast) this.lastAutopilotBroadcastMs = nowMs;
    if (shouldPersist) this.lastAutopilotPersistMs = nowMs;

    for (const jet of this.jets.values()) {
      if (!jet.flying || this.connected.has(jet.ownerId)) continue;

      const home = this.pickReturnHomeTerritory(jet.ownerId, jet);
      if (!home) {
        // No territory left; park in place
        jet.flying = false;
        jet.speedKmh = 0;
        jet.turnRateDegPerSec = 0;
        jet.waypoint = null;
        jet.timestampMs = nowMs;
        this.persistence.saveJet(jet);
        this.broadcastAll({ type: 'JET_STATE', jet });
        continue;
      }

      jet.waypoint = {
        lat: home.centerLat,
        lng: home.centerLng,
        orbitRadiusKm: 0,
        phase: 'landing',
      };

      const targetBearing = bearingDegBetween(jet.lat, jet.lng, home.centerLat, home.centerLng);
      const delta = shortestAngleDeltaDeg(jet.headingDeg, targetBearing);
      const maxStep = CRUISE_TURN_RATE_DEG_PER_SEC * dtSec;
      let turnRate = 0;
      if (Math.abs(delta) > 0.5) {
        const clamped = Math.max(-maxStep, Math.min(maxStep, delta));
        jet.headingDeg = wrapHeadingDeg(jet.headingDeg + clamped);
        turnRate = clamped / dtSec;
      }

      jet.speedKmh = CRUISE_SPEED_KMH;
      jet.turnRateDegPerSec = turnRate;
      const distMeters = ((jet.speedKmh * 1000) / 3600) * dtSec;
      const next = advanceCoords(jet.lat, jet.lng, jet.headingDeg, distMeters);
      jet.lat = next.lat;
      jet.lng = next.lng;
      jet.timestampMs = nowMs;

      const distToCenter = approxDistanceKm(jet.lat, jet.lng, home.centerLat, home.centerLng);
      const insideHome =
        distToCenter <= LANDING_TOUCHDOWN_RADIUS_KM ||
        (home.ring.length >= 3 && isPointInRing(jet.lat, jet.lng, home.ring));

      if (insideHome) {
        jet.flying = false;
        jet.speedKmh = 0;
        jet.turnRateDegPerSec = 0;
        jet.waypoint = null;
        jet.landedTerritoryId = home.id;
        jet.pitStopTimerSec = home.id === jet.parentTerritoryId ? null : 600;
        this.persistence.saveJet(jet);
        this.broadcastAll({ type: 'JET_STATE', jet });
      } else {
        if (shouldPersist) {
          this.persistence.saveJet(jet);
        }
        if (shouldBroadcast) {
          this.broadcastAll({ type: 'JET_STATE', jet });
        }
      }
    }
  }

  private stepRepairs(nowMs: number): void {
    for (const j of this.jets.values()) {
      if (!j.flying && j.hp > 0 && j.hp < j.maxHp) {
        j.hp = Math.min(j.maxHp, j.hp + REPAIR_HP_PER_TICK);
        j.timestampMs = nowMs;
        this.persistence.saveJet(j);
        const repairEvent: NetJetRepairEvent = {
          jetId: j.id,
          ownerId: j.ownerId,
          hp: j.hp,
          maxHp: j.maxHp,
          timestampMs: nowMs,
        };
        this.broadcastAll({ type: 'JET_REPAIR', repair: repairEvent });
      }
    }
  }
}
