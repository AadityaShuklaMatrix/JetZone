import { randomUUID } from 'node:crypto';
import { GAME_CONFIG } from '../shared/config';
import {
  LatLng,
  SquareId,
  bearingRad,
  degToRad,
  distanceKm,
  findNearestFreeSquare,
  getSquareCenter,
  isPointInSquare,
  normalizeAngleRad,
} from '../shared/grid';
import {
  KinematicSegment,
  ProjectileState,
  evaluateJetAt,
  rebakeSegmentAt,
  stepProjectile,
} from '../shared/kinematics';
import {
  AuthPayload,
  ClientEvent,
  JetSnapshot,
  ServerEvent,
  SquareSnapshot,
  WeaponType,
} from '../shared/protocol';
import { GameDatabase, PlayerRecord } from './db';
import { authenticateOrRegister } from './auth';

export interface WorldNotification {
  targetPlayerId: string | 'RADAR_SCOPED';
  focusPos?: LatLng;
  event: ServerEvent;
}

interface CombatLogEntry {
  attackerJetId: string;
  attackerPlayerId: string;
  targetJetId: string;
  targetPlayerId: string;
  timestampMs: number;
}

interface JetRuntimeMeta {
  lastBulletFireMs: number;
  lastMissileFireMs: number;
  bulletRefillAnchorMs: number;
  missileRefillAnchorMs: number;
  repairRemainderHp: number;
  landingTargetSquareId: SquareId | null;
  offlineReturning: boolean;
  customReturnWaypoints: LatLng[];
}

function makeGroundedSegment(squareId: SquareId, nowMs: number): KinematicSegment {
  return {
    t0: nowMs,
    pos0: getSquareCenter(squareId),
    heading0: 0, // North
    turnDir: 0,
    waypoint: null,
    loiterWhenReached: false,
    boostState0: 'NONE',
    boostFuel0: 1.0,
    overheatLeft0Ms: 0,
  };
}

export class GameWorld {
  readonly db: GameDatabase;
  private readonly players = new Map<string, PlayerRecord>();
  private readonly squares = new Map<SquareId, SquareSnapshot>();
  private readonly jets = new Map<string, JetSnapshot>();
  private readonly jetMeta = new Map<string, JetRuntimeMeta>();
  private projectiles: ProjectileState[] = [];
  private combatLog: CombatLogEntry[] = [];
  private lastStepMs: number;
  private lastAutopilotMs: number;
  private lastCheckpointMs: number;
  readonly botPlayerIds = new Set<string>();

  // Extension hooks wired in Task 5 (Comms, Autopilot, Bots)
  public isWeaponsLockedHook?: (playerId: string, jetId: string, nowMs: number) => boolean;
  public handleCommsEventHook?: (playerId: string, event: ClientEvent, nowMs: number) => WorldNotification[];
  public stepCommsHook?: (nowMs: number) => WorldNotification[];
  public onPlayerLeaveHook?: (playerId: string, nowMs: number) => WorldNotification[];
  public onJetDestroyedHook?: (jetId: string, ownerId: string, nowMs: number) => WorldNotification[];
  public stepAutopilotHook?: (nowMs: number) => WorldNotification[];
  public spawnBotHook?: (nearPlayerId: string, nowMs: number) => WorldNotification[];

  constructor(db: GameDatabase, nowMs = Date.now()) {
    this.db = db;
    this.lastStepMs = nowMs;
    this.lastAutopilotMs = nowMs;
    this.lastCheckpointMs = nowMs;

    for (const p of db.getAllPlayers()) {
      this.players.set(p.id, p);
    }
    for (const s of db.getAllSquares()) {
      this.squares.set(s.id, s);
    }
    for (const j of db.getAllJets()) {
      this.jets.set(j.id, j);
      this.jetMeta.set(j.id, this.createMeta(nowMs));
    }
  }

  private createMeta(nowMs: number): JetRuntimeMeta {
    return {
      lastBulletFireMs: 0,
      lastMissileFireMs: 0,
      bulletRefillAnchorMs: nowMs,
      missileRefillAnchorMs: nowMs,
      repairRemainderHp: 0,
      landingTargetSquareId: null,
      offlineReturning: false,
      customReturnWaypoints: [],
    };
  }

  getPlayer(id: string): PlayerRecord | undefined {
    return this.players.get(id);
  }

  getAllPlayers(): PlayerRecord[] {
    return Array.from(this.players.values());
  }

  getJet(id: string): JetSnapshot | undefined {
    return this.jets.get(id);
  }

  getAllJets(): JetSnapshot[] {
    return Array.from(this.jets.values());
  }

  getPlayerJets(playerId: string): JetSnapshot[] {
    const out: JetSnapshot[] = [];
    for (const j of this.jets.values()) {
      if (j.ownerId === playerId) out.push(j);
    }
    return out;
  }

  getAllSquares(): SquareSnapshot[] {
    return Array.from(this.squares.values());
  }

  getPlayerSquares(playerId: string): SquareSnapshot[] {
    const out: SquareSnapshot[] = [];
    for (const s of this.squares.values()) {
      if (s.ownerId === playerId) out.push(s);
    }
    return out;
  }

  getSquare(id: SquareId): SquareSnapshot | undefined {
    return this.squares.get(id);
  }

  getJetMeta(jetId: string): JetRuntimeMeta {
    let meta = this.jetMeta.get(jetId);
    if (!meta) {
      meta = this.createMeta(this.lastStepMs);
      this.jetMeta.set(jetId, meta);
    }
    return meta;
  }

  isSquareOccupied(squareId: SquareId): boolean {
    for (const j of this.jets.values()) {
      if (!j.flying && j.landedSquareId === squareId) return true;
    }
    return false;
  }

  isFriendly(viewerPlayerId: string, targetPlayerId: string): boolean {
    const p = this.players.get(viewerPlayerId);
    return p ? p.friendlyPlayerIds.includes(targetPlayerId) : false;
  }

  createPlayerWithStarter(
    player: PlayerRecord,
    squareId: SquareId,
    nowMs: number,
    isBot = false
  ): { square: SquareSnapshot; jet: JetSnapshot } {
    this.players.set(player.id, player);
    if (isBot) this.botPlayerIds.add(player.id);

    const square: SquareSnapshot = {
      id: squareId,
      ownerId: player.id,
      ownerCallsign: player.callsign,
    };
    this.squares.set(square.id, square);
    this.db.upsertSquare(square);

    const jet = this.spawnGroundedJet(player, squareId, nowMs);
    player.mainJetId = jet.id;
    player.respawnAvailableAtMs = null;
    this.db.updatePlayer(player);
    return { square, jet };
  }

  private spawnGroundedJet(player: PlayerRecord, squareId: SquareId, nowMs: number): JetSnapshot {
    const jet: JetSnapshot = {
      id: `j_${randomUUID().slice(0, 10)}`,
      ownerId: player.id,
      ownerCallsign: player.callsign,
      parentSquareId: squareId,
      pilotLevel: 'Recruit',
      flying: false,
      landedSquareId: squareId,
      pitStopUntilMs: null,
      hp: GAME_CONFIG.MAX_HP,
      bullets: GAME_CONFIG.BULLET_MAX_AMMO,
      missiles: GAME_CONFIG.MISSILE_MAX_AMMO,
      combatUntilMs: 0,
      autopilotMode: 'MANUAL',
      segment: makeGroundedSegment(squareId, nowMs),
    };
    this.jets.set(jet.id, jet);
    this.jetMeta.set(jet.id, this.createMeta(nowMs));
    this.db.upsertJet(jet);
    return jet;
  }

  loginPlayer(
    input: AuthPayload,
    nowMs: number
  ): { ok: true; player: PlayerRecord; isNew: boolean } | { ok: false; error: string } {
    const res = authenticateOrRegister(
      this.db,
      input,
      id => this.squares.has(id),
      (player, squareId) => {
        this.createPlayerWithStarter(player, squareId, nowMs);
      }
    );
    if (!res.ok) return res;
    this.players.set(res.player.id, res.player);
    return res;
  }

  private getJetPosePos(jet: JetSnapshot, nowMs: number): LatLng {
    if (!jet.flying) return jet.segment.pos0;
    return evaluateJetAt(jet.segment, nowMs).pos;
  }

  private emitJetUpdate(jet: JetSnapshot, nowMs: number): WorldNotification {
    this.db.upsertJet(jet);
    return {
      targetPlayerId: 'RADAR_SCOPED',
      focusPos: this.getJetPosePos(jet, nowMs),
      event: { type: 'JET_UPDATE', jet: this.cloneJet(jet) },
    };
  }

  cloneJet(jet: JetSnapshot): JetSnapshot {
    return {
      ...jet,
      segment: {
        ...jet.segment,
        pos0: { ...jet.segment.pos0 },
        waypoint: jet.segment.waypoint ? { ...jet.segment.waypoint } : null,
      },
    };
  }

  private pickClosestUnoccupiedSquare(playerId: string, fromPos: LatLng): SquareId | null {
    const owned = this.getPlayerSquares(playerId);
    let bestId: SquareId | null = null;
    let bestDist = Infinity;
    for (const sq of owned) {
      if (this.isSquareOccupied(sq.id)) continue;
      const d = distanceKm(fromPos, getSquareCenter(sq.id));
      if (d < bestDist) {
        bestDist = d;
        bestId = sq.id;
      }
    }
    return bestId;
  }

  private recordCombat(
    attackerJet: JetSnapshot,
    targetJet: JetSnapshot,
    nowMs: number
  ): WorldNotification[] {
    const notifications: WorldNotification[] = [];
    this.combatLog.push({
      attackerJetId: attackerJet.id,
      attackerPlayerId: attackerJet.ownerId,
      targetJetId: targetJet.id,
      targetPlayerId: targetJet.ownerId,
      timestampMs: nowMs,
    });
    const until = nowMs + GAME_CONFIG.COMBAT_DURATION_MS;
    attackerJet.combatUntilMs = Math.max(attackerJet.combatUntilMs, until);
    targetJet.combatUntilMs = Math.max(targetJet.combatUntilMs, until);

    // Abort any active landing attempt on the jet being engaged
    const targetMeta = this.getJetMeta(targetJet.id);
    if (targetJet.autopilotMode === 'LANDING') {
      targetMeta.landingTargetSquareId = null;
      const owner = this.players.get(targetJet.ownerId);
      targetJet.autopilotMode = owner?.mainJetId === targetJet.id ? 'MANUAL' : 'FOLLOW_MAIN';
      targetJet.segment = rebakeSegmentAt(targetJet.segment, nowMs, {
        waypoint: null,
        loiterWhenReached: false,
      });
      notifications.push(this.emitJetUpdate(targetJet, nowMs));
    }

    // Auto-clear Friendly status on betrayal (if attacker was marked friendly by target's owner)
    const victimPlayer = this.players.get(targetJet.ownerId);
    if (victimPlayer && victimPlayer.friendlyPlayerIds.includes(attackerJet.ownerId)) {
      victimPlayer.friendlyPlayerIds = victimPlayer.friendlyPlayerIds.filter(
        id => id !== attackerJet.ownerId
      );
      this.db.updatePlayer(victimPlayer);
      notifications.push({
        targetPlayerId: victimPlayer.id,
        event: {
          type: 'PLAYER_STATE',
          mainJetId: victimPlayer.mainJetId,
          respawnAvailableAtMs: victimPlayer.respawnAvailableAtMs,
          friendlyPlayerIds: [...victimPlayer.friendlyPlayerIds],
        },
      });
      notifications.push({
        targetPlayerId: victimPlayer.id,
        event: {
          type: 'COMBAT_ALERT',
          kind: 'BETRAYAL',
          message: `${attackerJet.ownerCallsign} fired on you! Friendly status cleared.`,
        },
      });
    }

    return notifications;
  }

  public fireWeaponFromJet(
    jet: JetSnapshot,
    weapon: WeaponType,
    count: number,
    nowMs: number
  ): WorldNotification[] {
    if (!jet.flying) return [];
    if (this.isWeaponsLockedHook?.(jet.ownerId, jet.id, nowMs)) return [];

    const meta = this.getJetMeta(jet.id);
    const isMissile = weapon === 'missile';
    const cooldownMs = isMissile ? GAME_CONFIG.MISSILE_COOLDOWN_MS : GAME_CONFIG.BULLET_COOLDOWN_MS;
    const lastFireMs = isMissile ? meta.lastMissileFireMs : meta.lastBulletFireMs;
    if (lastFireMs > 0 && nowMs - lastFireMs < cooldownMs) return [];

    const clampedCount = Math.max(1, Math.min(isMissile ? 1 : 5, Math.floor(count)));
    const available = isMissile ? jet.missiles : jet.bullets;
    const actualCount = Math.min(available, clampedCount);
    if (actualCount <= 0) return [];

    if (isMissile) {
      jet.missiles -= actualCount;
      meta.lastMissileFireMs = nowMs;
    } else {
      jet.bullets -= actualCount;
      meta.lastBulletFireMs = nowMs;
    }

    const pose = evaluateJetAt(jet.segment, nowMs);
    const notifications: WorldNotification[] = [];

    for (let i = 0; i < actualCount; i++) {
      const proj: ProjectileState = {
        id: `pr_${randomUUID().slice(0, 10)}`,
        ownerJetId: jet.id,
        ownerPlayerId: jet.ownerId,
        weapon,
        pos: { ...pose.pos },
        heading: pose.heading,
        distanceTraveledKm: 0,
        spawnedAtMs: nowMs,
      };
      this.projectiles.push(proj);
      notifications.push({
        targetPlayerId: 'RADAR_SCOPED',
        focusPos: pose.pos,
        event: {
          type: 'SHOT_FIRED',
          projectileId: proj.id,
          shooterJetId: jet.id,
          shooterPlayerId: jet.ownerId,
          weapon,
          pos: { ...pose.pos },
          heading: pose.heading,
          firedAtMs: nowMs,
        },
      });
    }

    // Spec 5.5: Record directed active-combat entry if firing while an enemy flying jet is within
    // weapon range and ±25° forward engagement cone (prevents empty-sky shots locking landing).
    const maxRangeKm = isMissile ? GAME_CONFIG.MISSILE_RANGE_KM : GAME_CONFIG.BULLET_RANGE_KM;
    const coneHalfRad = degToRad(GAME_CONFIG.ENGAGEMENT_CONE_HALF_ANGLE_DEG);
    let nearestEnemy: JetSnapshot | null = null;
    let nearestDist = Infinity;

    for (const candidate of this.jets.values()) {
      if (!candidate.flying || candidate.ownerId === jet.ownerId) continue;
      if (this.isFriendly(jet.ownerId, candidate.ownerId)) continue;
      const cPose = evaluateJetAt(candidate.segment, nowMs);
      const d = distanceKm(pose.pos, cPose.pos);
      if (d > maxRangeKm) continue;
      const brg = bearingRad(pose.pos, cPose.pos);
      if (Math.abs(normalizeAngleRad(brg - pose.heading)) <= coneHalfRad && d < nearestDist) {
        nearestDist = d;
        nearestEnemy = candidate;
      }
    }

    if (nearestEnemy) {
      notifications.push(...this.recordCombat(jet, nearestEnemy, nowMs));
    }

    notifications.push(this.emitJetUpdate(jet, nowMs));
    return notifications;
  }

  private captureSquareAndDestroyJet(
    victimJet: JetSnapshot,
    newOwnerId: string,
    attackerJetId: string | null,
    nowMs: number,
    reason: 'COMBAT' | 'FORFEIT'
  ): WorldNotification[] {
    const notifications: WorldNotification[] = [];
    const victimOwner = this.players.get(victimJet.ownerId);
    const newOwner = this.players.get(newOwnerId);
    if (!newOwner) return notifications;

    const sqId = victimJet.parentSquareId;
    const killPos = this.getJetPosePos(victimJet, nowMs);

    // 1. Remove destroyed victim jet
    this.jets.delete(victimJet.id);
    this.jetMeta.delete(victimJet.id);
    this.db.deleteJet(victimJet.id);

    notifications.push({
      targetPlayerId: 'RADAR_SCOPED',
      focusPos: killPos,
      event: {
        type: 'JET_DESTROYED',
        jetId: victimJet.id,
        attackerJetId,
        capturedSquareId: sqId,
        newOwnerId: newOwner.id,
        newOwnerCallsign: newOwner.callsign,
        pos: killPos,
        reason,
      },
    });
    notifications.push({
      targetPlayerId: 'RADAR_SCOPED',
      focusPos: killPos,
      event: { type: 'JET_REMOVED', jetId: victimJet.id },
    });

    if (this.onJetDestroyedHook) {
      notifications.push(...this.onJetDestroyedHook(victimJet.id, victimJet.ownerId, nowMs));
    }

    // 2. Transfer ownership of victimJet.parentSquareId
    const updatedSquare: SquareSnapshot = {
      id: sqId,
      ownerId: newOwner.id,
      ownerCallsign: newOwner.callsign,
    };
    this.squares.set(sqId, updatedSquare);
    this.db.upsertSquare(updatedSquare);
    notifications.push({
      targetPlayerId: 'RADAR_SCOPED',
      focusPos: getSquareCenter(sqId),
      event: { type: 'SQUARE_UPDATE', square: updatedSquare },
    });

    // 3. Auto-launch any third jet temporarily pit-stopped on this captured square
    for (const j of this.jets.values()) {
      if (!j.flying && j.landedSquareId === sqId) {
        const homePos = getSquareCenter(j.parentSquareId);
        j.flying = true;
        j.landedSquareId = null;
        j.pitStopUntilMs = null;
        j.autopilotMode = 'RETURN_HOME';
        j.segment = {
          t0: nowMs,
          pos0: getSquareCenter(sqId),
          heading0: bearingRad(getSquareCenter(sqId), homePos),
          turnDir: 0,
          waypoint: homePos,
          loiterWhenReached: false,
          boostState0: 'NONE',
          boostFuel0: 1.0,
          overheatLeft0Ms: 0,
        };
        const jMeta = this.getJetMeta(j.id);
        jMeta.landingTargetSquareId = j.parentSquareId;
        notifications.push(this.emitJetUpdate(j, nowMs));
      }
    }

    // 4. Spawn fresh grounded 100 HP Recruit jet on the captured square for the victor
    const spawnedJet = this.spawnGroundedJet(newOwner, sqId, nowMs);
    notifications.push(this.emitJetUpdate(spawnedJet, nowMs));
    notifications.push({
      targetPlayerId: newOwner.id,
      event: {
        type: 'COMBAT_ALERT',
        kind: 'CAPTURE',
        message: `Captured square ${sqId} from ${victimJet.ownerCallsign}! New jet ready.`,
      },
    });

    // 5. Update victim's active main jet or trigger 20s wipeout respawn
    if (victimOwner) {
      const remainingJets = this.getPlayerJets(victimOwner.id);
      if (remainingJets.length === 0) {
        victimOwner.mainJetId = null;
        victimOwner.respawnAvailableAtMs = nowMs + GAME_CONFIG.WIPEOUT_RESPAWN_MS;
        notifications.push({
          targetPlayerId: victimOwner.id,
          event: {
            type: 'COMBAT_ALERT',
            kind: 'WIPEOUT',
            message: `All squares lost! Respawning in ${GAME_CONFIG.WIPEOUT_RESPAWN_MS / 1000}s.`,
          },
        });
      } else {
        if (victimOwner.mainJetId === victimJet.id || !victimOwner.mainJetId) {
          // Auto-switch to geographically nearest surviving jet
          let nearest = remainingJets[0];
          let nearestDist = Infinity;
          for (const candidate of remainingJets) {
            const d = distanceKm(killPos, this.getJetPosePos(candidate, nowMs));
            if (d < nearestDist) {
              nearestDist = d;
              nearest = candidate;
            }
          }
          victimOwner.mainJetId = nearest.id;
          nearest.autopilotMode = 'MANUAL';
          notifications.push(this.emitJetUpdate(nearest, nowMs));
        }
        notifications.push({
          targetPlayerId: victimOwner.id,
          event: {
            type: 'COMBAT_ALERT',
            kind: 'LOST_SQUARE',
            message: `Lost square ${sqId} to ${newOwner.callsign}!`,
          },
        });
      }
      this.db.updatePlayer(victimOwner);
      notifications.push({
        targetPlayerId: victimOwner.id,
        event: {
          type: 'PLAYER_STATE',
          mainJetId: victimOwner.mainJetId,
          respawnAvailableAtMs: victimOwner.respawnAvailableAtMs,
          friendlyPlayerIds: [...victimOwner.friendlyPlayerIds],
        },
      });
    }

    return notifications;
  }

  public launchJet(
    jet: JetSnapshot,
    nowMs: number,
    initialMode: JetSnapshot['autopilotMode'],
    headingRad?: number,
    waypoint: LatLng | null = null,
    loiterWhenReached = initialMode === 'GO_TO_COORD'
  ): WorldNotification[] {
    if (jet.flying) return [];
    const origin = getSquareCenter(jet.landedSquareId ?? jet.parentSquareId);
    const heading = headingRad !== undefined ? normalizeAngleRad(headingRad) : 0;
    jet.flying = true;
    jet.landedSquareId = null;
    jet.pitStopUntilMs = null;
    jet.autopilotMode = initialMode;
    jet.segment = {
      t0: nowMs,
      pos0: origin,
      heading0: heading,
      turnDir: 0,
      waypoint,
      loiterWhenReached,
      boostState0: 'NONE',
      boostFuel0: 1.0,
      overheatLeft0Ms: 0,
    };
    const meta = this.getJetMeta(jet.id);
    meta.landingTargetSquareId = null;
    meta.offlineReturning = false;
    meta.customReturnWaypoints = [];
    return [this.emitJetUpdate(jet, nowMs)];
  }

  handleClientEvent(
    playerId: string,
    event: ClientEvent,
    nowMs: number
  ): WorldNotification[] {
    const player = this.players.get(playerId);
    if (!player) return [];
    const mainJet = player.mainJetId ? this.jets.get(player.mainJetId) : undefined;

    switch (event.type) {
      case 'TURN_START': {
        if (!mainJet || !mainJet.flying) return [];
        const t = Math.min(nowMs, event.timestamp ?? nowMs);
        mainJet.autopilotMode = 'MANUAL';
        mainJet.segment = rebakeSegmentAt(mainJet.segment, t, {
          turnDir: event.dir,
          waypoint: null,
          loiterWhenReached: false,
        });
        this.getJetMeta(mainJet.id).landingTargetSquareId = null;
        return [this.emitJetUpdate(mainJet, nowMs)];
      }

      case 'TURN_STOP': {
        if (!mainJet || !mainJet.flying) return [];
        const t = Math.min(nowMs, event.timestamp ?? nowMs);
        mainJet.segment = rebakeSegmentAt(mainJet.segment, t, { turnDir: 0 });
        return [this.emitJetUpdate(mainJet, nowMs)];
      }

      case 'BOOST_START': {
        if (!mainJet || !mainJet.flying) return [];
        const t = Math.min(nowMs, event.timestamp ?? nowMs);
        mainJet.segment = rebakeSegmentAt(mainJet.segment, t, { setBoost: true });
        return [this.emitJetUpdate(mainJet, nowMs)];
      }

      case 'BOOST_STOP': {
        if (!mainJet || !mainJet.flying) return [];
        const t = Math.min(nowMs, event.timestamp ?? nowMs);
        mainJet.segment = rebakeSegmentAt(mainJet.segment, t, { setBoost: false });
        return [this.emitJetUpdate(mainJet, nowMs)];
      }

      case 'SET_WAYPOINT': {
        const targetJetId = event.jetId ?? player.mainJetId;
        const jet = targetJetId ? this.jets.get(targetJetId) : undefined;
        if (!jet || jet.ownerId !== playerId) return [];
        const t = Math.min(nowMs, event.timestamp ?? nowMs);
        if (!jet.flying) {
          const brg = bearingRad(jet.segment.pos0, event.target);
          return this.launchJet(
            jet,
            t,
            jet.id === player.mainJetId ? 'MANUAL' : 'GO_TO_COORD',
            brg,
            event.target,
            true
          );
        }
        const isMain = jet.id === player.mainJetId;
        jet.autopilotMode = isMain ? 'MANUAL' : 'GO_TO_COORD';
        jet.segment = rebakeSegmentAt(jet.segment, t, {
          turnDir: 0,
          waypoint: event.target,
          loiterWhenReached: true,
        });
        this.getJetMeta(jet.id).landingTargetSquareId = null;
        return [this.emitJetUpdate(jet, nowMs)];
      }

      case 'FIRE': {
        if (!mainJet || !mainJet.flying) return [];
        return this.fireWeaponFromJet(mainJet, event.weapon, event.count, nowMs);
      }

      case 'TAKEOFF': {
        const jet = this.jets.get(event.jetId);
        if (!jet || jet.ownerId !== playerId || jet.flying) return [];
        const isMain = jet.id === player.mainJetId;
        if (isMain) {
          return this.launchJet(jet, nowMs, 'MANUAL', 0, null);
        }
        const mainPos = mainJet ? this.getJetPosePos(mainJet, nowMs) : null;
        const heading = mainPos ? bearingRad(jet.segment.pos0, mainPos) : 0;
        return this.launchJet(jet, nowMs, 'FOLLOW_MAIN', heading, mainPos);
      }

      case 'LAND': {
        const jet = this.jets.get(event.jetId);
        if (!jet || jet.ownerId !== playerId || !jet.flying) return [];
        // Cannot land during 30s Active Combat
        if (nowMs < jet.combatUntilMs) {
          return [
            {
              targetPlayerId: playerId,
              event: {
                type: 'COMBAT_ALERT',
                kind: 'INFO',
                message: 'Cannot land during active combat (30s cooldown).',
              },
            },
          ];
        }
        const curPos = this.getJetPosePos(jet, nowMs);
        const targetSq = this.pickClosestUnoccupiedSquare(playerId, curPos);
        if (!targetSq) {
          return [
            {
              targetPlayerId: playerId,
              event: {
                type: 'COMBAT_ALERT',
                kind: 'INFO',
                message: 'All owned runways are currently occupied.',
              },
            },
          ];
        }
        jet.autopilotMode = 'LANDING';
        const meta = this.getJetMeta(jet.id);
        meta.landingTargetSquareId = targetSq;
        jet.segment = rebakeSegmentAt(jet.segment, nowMs, {
          turnDir: 0,
          waypoint: getSquareCenter(targetSq),
          loiterWhenReached: false,
          setBoost: false,
        });
        return [this.emitJetUpdate(jet, nowMs)];
      }

      case 'SWITCH_MAIN_JET': {
        const nextJet = this.jets.get(event.jetId);
        if (!nextJet || nextJet.ownerId !== playerId) return [];
        const notifications: WorldNotification[] = [];
        if (mainJet && mainJet.id !== nextJet.id && mainJet.flying) {
          mainJet.autopilotMode = 'GO_TO_COORD';
          mainJet.segment = rebakeSegmentAt(mainJet.segment, nowMs, {
            turnDir: 0,
            waypoint: this.getJetPosePos(mainJet, nowMs),
            loiterWhenReached: true,
          });
          notifications.push(this.emitJetUpdate(mainJet, nowMs));
        }
        player.mainJetId = nextJet.id;
        nextJet.autopilotMode = 'MANUAL';
        this.db.updatePlayer(player);
        notifications.push(this.emitJetUpdate(nextJet, nowMs));
        notifications.push({
          targetPlayerId: playerId,
          event: {
            type: 'PLAYER_STATE',
            mainJetId: player.mainJetId,
            respawnAvailableAtMs: player.respawnAvailableAtMs,
            friendlyPlayerIds: [...player.friendlyPlayerIds],
          },
        });
        return notifications;
      }

      case 'FLEET_ORDER': {
        const jet = this.jets.get(event.jetId);
        if (!jet || jet.ownerId !== playerId) return [];
        if (event.order === 'RETURN_HOME') {
          if (!jet.flying) return [];
          const homeCenter = getSquareCenter(jet.parentSquareId);
          jet.autopilotMode = 'RETURN_HOME';
          this.getJetMeta(jet.id).landingTargetSquareId = jet.parentSquareId;
          jet.segment = rebakeSegmentAt(jet.segment, nowMs, {
            turnDir: 0,
            waypoint: homeCenter,
            loiterWhenReached: false,
            setBoost: false,
          });
          return [this.emitJetUpdate(jet, nowMs)];
        }
        if (event.order === 'GO_TO_COORD' && event.target) {
          if (!jet.flying) {
            return this.launchJet(
              jet,
              nowMs,
              'GO_TO_COORD',
              bearingRad(jet.segment.pos0, event.target),
              event.target
            );
          }
          jet.autopilotMode = 'GO_TO_COORD';
          this.getJetMeta(jet.id).landingTargetSquareId = null;
          jet.segment = rebakeSegmentAt(jet.segment, nowMs, {
            turnDir: 0,
            waypoint: event.target,
            loiterWhenReached: true,
          });
          return [this.emitJetUpdate(jet, nowMs)];
        }
        if (event.order === 'FOLLOW_MAIN') {
          const mainPos = mainJet ? this.getJetPosePos(mainJet, nowMs) : getSquareCenter(jet.parentSquareId);
          if (!jet.flying) {
            return this.launchJet(jet, nowMs, 'FOLLOW_MAIN', bearingRad(jet.segment.pos0, mainPos), mainPos);
          }
          jet.autopilotMode = 'FOLLOW_MAIN';
          this.getJetMeta(jet.id).landingTargetSquareId = null;
          jet.segment = rebakeSegmentAt(jet.segment, nowMs, {
            turnDir: 0,
            waypoint: mainPos,
            loiterWhenReached: false,
          });
          return [this.emitJetUpdate(jet, nowMs)];
        }
        return [];
      }

      case 'MARK_FRIENDLY': {
        if (event.targetPlayerId === playerId) return [];
        const has = player.friendlyPlayerIds.includes(event.targetPlayerId);
        if (event.friendly && !has) {
          player.friendlyPlayerIds.push(event.targetPlayerId);
        } else if (!event.friendly && has) {
          player.friendlyPlayerIds = player.friendlyPlayerIds.filter(id => id !== event.targetPlayerId);
        }
        this.db.updatePlayer(player);
        return [
          {
            targetPlayerId: playerId,
            event: {
              type: 'PLAYER_STATE',
              mainJetId: player.mainJetId,
              respawnAvailableAtMs: player.respawnAvailableAtMs,
              friendlyPlayerIds: [...player.friendlyPlayerIds],
            },
          },
        ];
      }

      case 'COMMS_OPEN':
      case 'COMMS_ACCEPT':
      case 'COMMS_DECLINE':
      case 'COMMS_CHAT':
      case 'COMMS_HANGUP':
        return this.handleCommsEventHook ? this.handleCommsEventHook(playerId, event, nowMs) : [];

      case 'LEAVE':
        return this.handlePlayerLeave(playerId, nowMs, event.returnWaypoints);

      case 'DEV_SPAWN_BOT':
        return this.spawnBotHook ? this.spawnBotHook(playerId, nowMs) : [];

      default:
        return [];
    }
  }

  handlePlayerLeave(
    playerId: string,
    nowMs: number,
    customReturnWaypoints: LatLng[] = []
  ): WorldNotification[] {
    const player = this.players.get(playerId);
    if (!player) return [];
    const notifications: WorldNotification[] = [];

    // Close any open Radio Comms channel cleanly (triggers 3.0s arming lock on partner)
    if (this.onPlayerLeaveHook) {
      notifications.push(...this.onPlayerLeaveHook(playerId, nowMs));
    }

    const mainJet = player.mainJetId ? this.jets.get(player.mainJetId) : undefined;
    let forfeitedSquareId: SquareId | undefined;
    let mode: 'COMBAT_FORFEIT' | 'CRUISE_RETURN' = 'CRUISE_RETURN';

    // Prune combat log to last 30s before evaluating forfeit
    this.combatLog = this.combatLog.filter(
      e => nowMs - e.timestampMs <= GAME_CONFIG.COMBAT_DURATION_MS
    );

    if (mainJet && mainJet.flying && nowMs < mainJet.combatUntilMs) {
      // Search 30s combat log newest-to-oldest for first still-living opponent jet
      let winningOpponentJet: JetSnapshot | null = null;
      for (let i = this.combatLog.length - 1; i >= 0; i--) {
        const entry = this.combatLog[i];
        if (entry.attackerJetId === mainJet.id) {
          const opp = this.jets.get(entry.targetJetId);
          if (opp && opp.ownerId !== playerId) {
            winningOpponentJet = opp;
            break;
          }
        } else if (entry.targetJetId === mainJet.id) {
          const opp = this.jets.get(entry.attackerJetId);
          if (opp && opp.ownerId !== playerId) {
            winningOpponentJet = opp;
            break;
          }
        }
      }

      if (winningOpponentJet) {
        mode = 'COMBAT_FORFEIT';
        forfeitedSquareId = mainJet.parentSquareId;
        notifications.push(
          ...this.captureSquareAndDestroyJet(
            mainJet,
            winningOpponentJet.ownerId,
            winningOpponentJet.id,
            nowMs,
            'FORFEIT'
          )
        );
      }
    }

    // All remaining airborne jets of this player return home on autopilot (vulnerable en route)
    for (const jet of this.getPlayerJets(playerId)) {
      if (!jet.flying) continue;
      const meta = this.getJetMeta(jet.id);
      meta.offlineReturning = true;
      meta.landingTargetSquareId = jet.parentSquareId;
      const isMain = mainJet && jet.id === mainJet.id;
      const waypoints =
        isMain && customReturnWaypoints.length > 0 ? [...customReturnWaypoints] : [];
      meta.customReturnWaypoints = waypoints;
      const firstTarget = waypoints.length > 0 ? waypoints[0] : getSquareCenter(jet.parentSquareId);

      jet.autopilotMode = 'RETURN_HOME';
      jet.segment = rebakeSegmentAt(jet.segment, nowMs, {
        turnDir: 0,
        waypoint: firstTarget,
        loiterWhenReached: false,
        setBoost: false,
      });
      notifications.push(this.emitJetUpdate(jet, nowMs));
    }

    notifications.push({
      targetPlayerId: playerId,
      event: { type: 'LEAVE_OK', mode, forfeitedSquareId },
    });

    return notifications;
  }

  private landJetAtSquare(jet: JetSnapshot, sqId: SquareId, nowMs: number): WorldNotification[] {
    const center = getSquareCenter(sqId);
    jet.flying = false;
    jet.landedSquareId = sqId;
    jet.autopilotMode = 'MANUAL';
    jet.pitStopUntilMs =
      sqId === jet.parentSquareId ? null : nowMs + GAME_CONFIG.PIT_STOP_MAX_MS;
    jet.segment = {
      t0: nowMs,
      pos0: center,
      heading0: 0,
      turnDir: 0,
      waypoint: null,
      loiterWhenReached: false,
      boostState0: 'NONE',
      boostFuel0: 1.0,
      overheatLeft0Ms: 0,
    };
    const meta = this.getJetMeta(jet.id);
    meta.landingTargetSquareId = null;
    meta.offlineReturning = false;
    meta.customReturnWaypoints = [];
    meta.repairRemainderHp = 0;

    const notifications: WorldNotification[] = [this.emitJetUpdate(jet, nowMs)];
    if (jet.pitStopUntilMs !== null) {
      notifications.push({
        targetPlayerId: jet.ownerId,
        event: {
          type: 'COMBAT_ALERT',
          kind: 'PIT_STOP',
          message: `Emergency pit-stop at ${sqId}. Auto-launch in 10:00.`,
        },
      });
    }
    return notifications;
  }

  stepWorld(nowMs: number): WorldNotification[] {
    const notifications: WorldNotification[] = [];
    const rawDtMs = Math.max(0, nowMs - this.lastStepMs);
    this.lastStepMs = nowMs;

    // 1. Prune expired combat log entries (> 30s)
    this.combatLog = this.combatLog.filter(
      e => nowMs - e.timestampMs <= GAME_CONFIG.COMBAT_DURATION_MS
    );

    // 2. Advance projectiles using capped dtSec (avoid skipping over hitboxes on big time jumps)
    if (this.projectiles.length > 0) {
      const dtSec = Math.min(0.5, rawDtMs / 1000);
      const nextProjectiles: ProjectileState[] = [];
      const flyingCandidates: Array<{ jetId: string; ownerId: string; pos: LatLng }> = [];
      for (const j of this.jets.values()) {
        if (j.flying) {
          flyingCandidates.push({
            jetId: j.id,
            ownerId: j.ownerId,
            pos: evaluateJetAt(j.segment, nowMs).pos,
          });
        }
      }

      for (const proj of this.projectiles) {
        const enemies = flyingCandidates.filter(
          c => c.ownerId !== proj.ownerPlayerId && !this.isFriendly(proj.ownerPlayerId, c.ownerId)
        );
        // Missiles also track non-friendly flying jets; bullets fly straight (stepProjectile handles both)
        const stepped = stepProjectile(proj, dtSec, enemies);
        if (stepped.hitJetId) {
          const hitJet = this.jets.get(stepped.hitJetId);
          const attackerJet = this.jets.get(proj.ownerJetId);
          if (hitJet && hitJet.flying) {
            const dmg =
              proj.weapon === 'missile' ? GAME_CONFIG.MISSILE_DAMAGE : GAME_CONFIG.BULLET_DAMAGE;
            hitJet.hp = Math.max(0, hitJet.hp - dmg);
            const hitPos = evaluateJetAt(hitJet.segment, nowMs).pos;
            notifications.push({
              targetPlayerId: 'RADAR_SCOPED',
              focusPos: hitPos,
              event: {
                type: 'JET_HIT',
                jetId: hitJet.id,
                hp: hitJet.hp,
                attackerJetId: proj.ownerJetId,
                weapon: proj.weapon,
                pos: hitPos,
              },
            });
            if (attackerJet) {
              notifications.push(...this.recordCombat(attackerJet, hitJet, nowMs));
            }
            if (hitJet.hp <= 0) {
              notifications.push(
                ...this.captureSquareAndDestroyJet(
                  hitJet,
                  proj.ownerPlayerId,
                  proj.ownerJetId,
                  nowMs,
                  'COMBAT'
                )
              );
            } else {
              notifications.push(this.emitJetUpdate(hitJet, nowMs));
            }
          }
        } else if (!stepped.expired) {
          nextProjectiles.push(stepped.proj);
        }
      }
      this.projectiles = nextProjectiles;
    }

    // 3. Per-jet ammo refill, landed repair, pit-stop expiry, and landing arrivals
    for (const jet of Array.from(this.jets.values())) {
      const meta = this.getJetMeta(jet.id);
      let changed = false;

      // Bullet refill (+10 every 10s)
      if (jet.bullets < GAME_CONFIG.BULLET_MAX_AMMO) {
        const elapsed = nowMs - meta.bulletRefillAnchorMs;
        const cycles = Math.floor(elapsed / GAME_CONFIG.BULLET_REFILL_INTERVAL_MS);
        if (cycles > 0) {
          jet.bullets = Math.min(
            GAME_CONFIG.BULLET_MAX_AMMO,
            jet.bullets + cycles * GAME_CONFIG.BULLET_REFILL_COUNT
          );
          meta.bulletRefillAnchorMs += cycles * GAME_CONFIG.BULLET_REFILL_INTERVAL_MS;
          changed = true;
        }
      } else {
        meta.bulletRefillAnchorMs = nowMs;
      }

      // Missile refill (+1 every 20s)
      if (jet.missiles < GAME_CONFIG.MISSILE_MAX_AMMO) {
        const elapsed = nowMs - meta.missileRefillAnchorMs;
        const cycles = Math.floor(elapsed / GAME_CONFIG.MISSILE_REFILL_INTERVAL_MS);
        if (cycles > 0) {
          jet.missiles = Math.min(
            GAME_CONFIG.MISSILE_MAX_AMMO,
            jet.missiles + cycles * GAME_CONFIG.MISSILE_REFILL_COUNT
          );
          meta.missileRefillAnchorMs += cycles * GAME_CONFIG.MISSILE_REFILL_INTERVAL_MS;
          changed = true;
        }
      } else {
        meta.missileRefillAnchorMs = nowMs;
      }

      if (!jet.flying) {
        // Landed repair (+10 HP/s)
        if (jet.hp < GAME_CONFIG.MAX_HP && rawDtMs > 0) {
          const heal = (rawDtMs / 1000) * GAME_CONFIG.REPAIR_HP_PER_SEC;
          jet.hp = Math.min(GAME_CONFIG.MAX_HP, jet.hp + heal);
          changed = true;
        }
        // 10-minute pit-stop expiry auto-launch toward parentSquareId
        if (jet.pitStopUntilMs !== null && nowMs >= jet.pitStopUntilMs) {
          const homeCenter = getSquareCenter(jet.parentSquareId);
          notifications.push(
            ...this.launchJet(
              jet,
              nowMs,
              'RETURN_HOME',
              bearingRad(jet.segment.pos0, homeCenter),
              homeCenter
            )
          );
          this.getJetMeta(jet.id).landingTargetSquareId = jet.parentSquareId;
          continue;
        }
      } else if (jet.autopilotMode === 'LANDING' || jet.autopilotMode === 'RETURN_HOME') {
        const curPos = evaluateJetAt(jet.segment, nowMs).pos;

        // Follow optional custom return waypoints on manual Leave
        if (meta.customReturnWaypoints.length > 0) {
          const wp = meta.customReturnWaypoints[0];
          if (distanceKm(curPos, wp) <= 0.6) {
            meta.customReturnWaypoints.shift();
            const nextWp =
              meta.customReturnWaypoints.length > 0
                ? meta.customReturnWaypoints[0]
                : getSquareCenter(jet.parentSquareId);
            jet.segment = rebakeSegmentAt(jet.segment, nowMs, {
              turnDir: 0,
              waypoint: nextWp,
              loiterWhenReached: false,
            });
            changed = true;
          }
        } else {
          const desiredSq = meta.landingTargetSquareId ?? jet.parentSquareId;
          const desiredOwned = this.squares.get(desiredSq)?.ownerId === jet.ownerId;
          const desiredOccupied = this.isSquareOccupied(desiredSq);

          // Only explicit LAND commands may pick/reroute to a different unoccupied owned airbase.
          // RETURN_HOME must only ever land at the jet's own parentSquareId (stay airborne/loiter if occupied).
          if (jet.autopilotMode === 'LANDING') {
            if (!desiredOwned || desiredOccupied) {
              const altSq = this.pickClosestUnoccupiedSquare(jet.ownerId, curPos);
              if (altSq) {
                meta.landingTargetSquareId = altSq;
                jet.segment = rebakeSegmentAt(jet.segment, nowMs, {
                  turnDir: 0,
                  waypoint: getSquareCenter(altSq),
                  loiterWhenReached: false,
                });
                changed = true;
              }
            } else if (isPointInSquare(curPos, desiredSq) && nowMs >= jet.combatUntilMs) {
              notifications.push(...this.landJetAtSquare(jet, desiredSq, nowMs));
              continue;
            }
          } else {
            // RETURN_HOME: target strictly jet.parentSquareId
            const homeSq = jet.parentSquareId;
            const homeOwned = this.squares.get(homeSq)?.ownerId === jet.ownerId;
            const homeOccupied = this.isSquareOccupied(homeSq);
            if (!homeOwned || homeOccupied) {
              if (!jet.segment.loiterWhenReached) {
                jet.segment = rebakeSegmentAt(jet.segment, nowMs, {
                  turnDir: 0,
                  waypoint: getSquareCenter(homeSq),
                  loiterWhenReached: true,
                });
                changed = true;
              }
            } else if (isPointInSquare(curPos, homeSq) && nowMs >= jet.combatUntilMs) {
              notifications.push(...this.landJetAtSquare(jet, homeSq, nowMs));
              continue;
            }
          }
        }
      }

      if (changed) {
        notifications.push(this.emitJetUpdate(jet, nowMs));
      }
    }

    // 4. Total wipeout 20s respawns
    for (const player of this.players.values()) {
      if (player.respawnAvailableAtMs !== null && nowMs >= player.respawnAvailableAtMs) {
        const freeSq = findNearestFreeSquare(player.spawnOrigin, id => this.squares.has(id));
        const square: SquareSnapshot = {
          id: freeSq,
          ownerId: player.id,
          ownerCallsign: player.callsign,
        };
        this.squares.set(freeSq, square);
        this.db.upsertSquare(square);
        const jet = this.spawnGroundedJet(player, freeSq, nowMs);
        player.mainJetId = jet.id;
        player.respawnAvailableAtMs = null;
        this.db.updatePlayer(player);

        notifications.push({
          targetPlayerId: 'RADAR_SCOPED',
          focusPos: getSquareCenter(freeSq),
          event: { type: 'SQUARE_UPDATE', square },
        });
        notifications.push(this.emitJetUpdate(jet, nowMs));
        notifications.push({
          targetPlayerId: player.id,
          event: {
            type: 'PLAYER_STATE',
            mainJetId: player.mainJetId,
            respawnAvailableAtMs: null,
            friendlyPlayerIds: [...player.friendlyPlayerIds],
          },
        });
        notifications.push({
          targetPlayerId: player.id,
          event: {
            type: 'COMBAT_ALERT',
            kind: 'INFO',
            message: `Respawned at square ${freeSq}! Ready for takeoff.`,
          },
        });
      }
    }

    // 5. Comms & 2 Hz Recruit autopilot hooks
    if (this.stepCommsHook) {
      notifications.push(...this.stepCommsHook(nowMs));
    }
    if (this.stepAutopilotHook && nowMs - this.lastAutopilotMs >= GAME_CONFIG.AUTOPILOT_TICK_MS) {
      this.lastAutopilotMs = nowMs;
      notifications.push(...this.stepAutopilotHook(nowMs));
    }

    // 6. Periodic SQLite checkpoint
    if (nowMs - this.lastCheckpointMs >= GAME_CONFIG.CHECKPOINT_INTERVAL_MS) {
      this.lastCheckpointMs = nowMs;
      this.db.saveWorldSnapshot(
        this.getAllPlayers(),
        this.getAllSquares(),
        this.getAllJets()
      );
    }

    return notifications;
  }
}
