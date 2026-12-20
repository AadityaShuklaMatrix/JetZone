import { GAME_CONFIG } from '../shared/config';
import {
  LatLng,
  bearingRad,
  degToRad,
  distanceKm,
  moveLatLngKm,
  normalizeAngleRad,
} from '../shared/grid';
import { evaluateJetAt, rebakeSegmentAt } from '../shared/kinematics';
import { JetSnapshot } from '../shared/protocol';
import { GameWorld, WorldNotification } from './world';

/**
 * Steps Recruit autopilot jets at 2 Hz.
 * Only emits a new KinematicSegment when target bearing drifts by > 6° (preserving sparse networking).
 */
export function stepFleetAutopilot(world: GameWorld, nowMs: number): WorldNotification[] {
  const notifications: WorldNotification[] = [];
  const driftThresholdRad = degToRad(GAME_CONFIG.AUTOPILOT_HEADING_DRIFT_DEG);
  const bulletConeRad = degToRad(10);
  const missileConeRad = degToRad(GAME_CONFIG.MISSILE_CONE_HALF_ANGLE_DEG);
  const flyingJets = world.getAllJets().filter(j => j.flying);

  for (const jet of flyingJets) {
    const owner = world.getPlayer(jet.ownerId);
    if (!owner) continue;
    const isBot = world.botPlayerIds.has(jet.ownerId);
    const isMain = owner.mainJetId === jet.id;
    const meta = world.getJetMeta(jet.id);

    // Human-controlled main jet only gets autopilot if returning offline or actively landing
    if (!isBot && isMain && jet.autopilotMode === 'MANUAL') continue;

    const myPose = evaluateJetAt(jet.segment, nowMs);
    const isReturning = jet.autopilotMode === 'LANDING' || jet.autopilotMode === 'RETURN_HOME';

    // Determine whether this Recruit jet should engage an enemy
    let targetEnemy: { jet: JetSnapshot; pos: LatLng; dist: number } | null = null;
    const allowedToEngage =
      !isReturning || (meta.offlineReturning && nowMs < jet.combatUntilMs);

    if (allowedToEngage) {
      let bestDist = Infinity;
      for (const other of flyingJets) {
        if (other.ownerId === jet.ownerId) continue;
        if (world.isFriendly(jet.ownerId, other.ownerId)) continue;
        const otherPos = evaluateJetAt(other.segment, nowMs).pos;
        const d = distanceKm(myPose.pos, otherPos);
        if (d <= GAME_CONFIG.AUTOPILOT_ENGAGE_RANGE_KM && d < bestDist) {
          bestDist = d;
          targetEnemy = { jet: other, pos: otherPos, dist: d };
        }
      }
    }

    if (targetEnemy) {
      const targetBrg = bearingRad(myPose.pos, targetEnemy.pos);
      const currentTargetBrg = jet.segment.waypoint
        ? bearingRad(myPose.pos, jet.segment.waypoint)
        : myPose.heading;

      // Sparse segment update only if waypoint bearing drifted > 6 deg
      if (Math.abs(normalizeAngleRad(targetBrg - currentTargetBrg)) > driftThresholdRad) {
        jet.segment = rebakeSegmentAt(jet.segment, nowMs, {
          turnDir: 0,
          waypoint: targetEnemy.pos,
          loiterWhenReached: false,
        });
        world.db.upsertJet(jet);
        notifications.push({
          targetPlayerId: 'RADAR_SCOPED',
          focusPos: myPose.pos,
          event: { type: 'JET_UPDATE', jet: world.cloneJet(jet) },
        });
      }

      // Fire missiles / bullets when aligned
      const noseOff = Math.abs(normalizeAngleRad(targetBrg - myPose.heading));
      if (
        targetEnemy.dist <= GAME_CONFIG.MISSILE_RANGE_KM &&
        noseOff <= missileConeRad &&
        jet.missiles > 0
      ) {
        notifications.push(...world.fireWeaponFromJet(jet, 'missile', 1, nowMs));
      } else if (
        targetEnemy.dist <= GAME_CONFIG.BULLET_RANGE_KM &&
        noseOff <= bulletConeRad &&
        jet.bullets > 0
      ) {
        notifications.push(...world.fireWeaponFromJet(jet, 'bullet', 1, nowMs));
      }
      continue;
    }

    // No enemy in range: handle FOLLOW_MAIN wingman positioning
    if (jet.autopilotMode === 'FOLLOW_MAIN' && owner.mainJetId && owner.mainJetId !== jet.id) {
      const mainJet = world.getJet(owner.mainJetId);
      if (mainJet && mainJet.flying) {
        const mainPose = evaluateJetAt(mainJet.segment, nowMs);
        // Trailing wingman offset 1.5 km behind and slightly right of main jet
        const behindAngle = mainPose.heading + Math.PI + 0.35;
        const wingPos = moveLatLngKm(
          mainPose.pos,
          Math.sin(behindAngle) * GAME_CONFIG.AUTOPILOT_WINGMAN_OFFSET_KM,
          Math.cos(behindAngle) * GAME_CONFIG.AUTOPILOT_WINGMAN_OFFSET_KM
        );
        const curWpDist = jet.segment.waypoint ? distanceKm(jet.segment.waypoint, wingPos) : Infinity;
        if (curWpDist > 0.7) {
          jet.segment = rebakeSegmentAt(jet.segment, nowMs, {
            turnDir: 0,
            waypoint: wingPos,
            loiterWhenReached: true,
          });
          world.db.upsertJet(jet);
          notifications.push({
            targetPlayerId: 'RADAR_SCOPED',
            focusPos: myPose.pos,
            event: { type: 'JET_UPDATE', jet: world.cloneJet(jet) },
          });
        }
      }
    }
  }

  return notifications;
}
