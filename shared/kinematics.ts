import { GAME_CONFIG } from './config';
import {
  LatLng,
  bearingRad,
  degToRad,
  distanceKm,
  localOffsetKm,
  moveLatLngKm,
  normalizeAngleRad,
} from './grid';

export type BoostState = 'NONE' | 'BOOSTING' | 'OVERHEATED';

export interface KinematicSegment {
  t0: number; // ms epoch (server clock)
  pos0: LatLng;
  heading0: number; // clockwise radians from North (0 = North, +π/2 = East)
  turnDir: -1 | 0 | 1;
  waypoint: LatLng | null;
  loiterWhenReached: boolean;
  boostState0: BoostState;
  boostFuel0: number; // [0, 1]
  overheatLeft0Ms: number;
}

export interface EvaluatedJetPose {
  pos: LatLng;
  heading: number;
  speedKmh: number;
  turnRateRadSec: number;
  boostState: BoostState;
  boostFuel: number;
  overheatLeftMs: number;
}

export interface ProjectileState {
  id: string;
  ownerJetId: string;
  ownerPlayerId: string;
  weapon: 'bullet' | 'missile';
  pos: LatLng;
  heading: number;
  distanceTraveledKm: number;
  spawnedAtMs: number;
}

function getBoostParams(boostState: BoostState): { speedKmh: number; turnRateRadSec: number } {
  if (boostState === 'BOOSTING') {
    return {
      speedKmh: GAME_CONFIG.BOOST_SPEED_KMH,
      turnRateRadSec: degToRad(GAME_CONFIG.TURN_RATE_BOOST_DEG_SEC),
    };
  }
  if (boostState === 'OVERHEATED') {
    return {
      speedKmh: GAME_CONFIG.OVERHEAT_SPEED_KMH,
      turnRateRadSec: degToRad(GAME_CONFIG.TURN_RATE_OVERHEAT_DEG_SEC),
    };
  }
  return {
    speedKmh: GAME_CONFIG.CRUISE_SPEED_KMH,
    turnRateRadSec: degToRad(GAME_CONFIG.TURN_RATE_CRUISE_DEG_SEC),
  };
}

function integrateArcStep(
  pos: LatLng,
  heading: number,
  speedKmh: number,
  omegaRadSec: number,
  dtSec: number
): { pos: LatLng; heading: number } {
  if (dtSec <= 0) return { pos, heading };
  const speedKmSec = speedKmh / 3600;
  const distKm = speedKmSec * dtSec;

  if (Math.abs(omegaRadSec) < 1e-6) {
    const eastKm = Math.sin(heading) * distKm;
    const northKm = Math.cos(heading) * distKm;
    return {
      pos: moveLatLngKm(pos, eastKm, northKm),
      heading: normalizeAngleRad(heading),
    };
  }

  // Exact circular arc in local tangent plane (0 = North, +π/2 = East clockwise)
  const dHeading = omegaRadSec * dtSec;
  const nextHeading = normalizeAngleRad(heading + dHeading);
  const radiusKm = speedKmSec / omegaRadSec; // signed: + for right turn, - for left turn
  const eastKm = radiusKm * (Math.cos(heading) - Math.cos(heading + dHeading));
  const northKm = radiusKm * (Math.sin(heading + dHeading) - Math.sin(heading));

  return {
    pos: moveLatLngKm(pos, eastKm, northKm),
    heading: nextHeading,
  };
}

/**
 * Evaluates a jet's exact pose at `tMs` purely from its last `KinematicSegment`.
 * Splits elapsed time cleanly across boost burnout (`BOOSTING -> OVERHEATED -> NONE`)
 * with zero per-tick packets required.
 */
export function evaluateJetAt(seg: KinematicSegment, tMs: number): EvaluatedJetPose {
  let pos: LatLng = { lat: seg.pos0.lat, lng: seg.pos0.lng };
  let heading = normalizeAngleRad(seg.heading0);
  let boostState: BoostState = seg.boostState0;
  let boostFuel = Math.max(0, Math.min(1, seg.boostFuel0));
  let overheatLeftMs = Math.max(0, seg.overheatLeft0Ms);

  let remainingMs = Math.max(0, tMs - seg.t0);
  const drainRatePerSec = 1 / GAME_CONFIG.BOOST_DURATION_SEC;
  const rechargeRatePerSec = GAME_CONFIG.BOOST_RECHARGE_RATE_PER_SEC;

  if (seg.waypoint === null) {
    // Analytic split across boost phase transitions
    let guard = 0;
    while (remainingMs > 1e-4 && guard < 8) {
      guard++;
      const { speedKmh, turnRateRadSec } = getBoostParams(boostState);
      let sliceMs = remainingMs;

      if (boostState === 'BOOSTING') {
        const msUntilEmpty = (boostFuel / drainRatePerSec) * 1000;
        sliceMs = Math.min(remainingMs, Math.max(0, msUntilEmpty));
      } else if (boostState === 'OVERHEATED') {
        sliceMs = Math.min(remainingMs, overheatLeftMs);
      }

      const dtSec = sliceMs / 1000;
      const stepped = integrateArcStep(pos, heading, speedKmh, seg.turnDir * turnRateRadSec, dtSec);
      pos = stepped.pos;
      heading = stepped.heading;
      remainingMs -= sliceMs;

      if (boostState === 'BOOSTING') {
        boostFuel = Math.max(0, boostFuel - drainRatePerSec * dtSec);
        if (boostFuel <= 1e-5) {
          boostFuel = 0;
          boostState = 'OVERHEATED';
          overheatLeftMs = GAME_CONFIG.OVERHEAT_DURATION_SEC * 1000;
        }
      } else if (boostState === 'OVERHEATED') {
        overheatLeftMs = Math.max(0, overheatLeftMs - sliceMs);
        if (overheatLeftMs <= 1e-3) {
          overheatLeftMs = 0;
          boostState = 'NONE';
        }
      } else {
        boostFuel = Math.min(1, boostFuel + rechargeRatePerSec * dtSec);
      }
    }
  } else {
    // Deterministic fixed sub-step integration for waypoint steering / loitering
    const stepSizeMs = GAME_CONFIG.KINEMATIC_SUBSTEP_MS;
    const wp = seg.waypoint;
    let loitering = false;

    while (remainingMs > 1e-4) {
      const sliceMs = Math.min(remainingMs, stepSizeMs);
      const dtSec = sliceMs / 1000;

      // Advance boost phase first to compute exact speed & turn rate for this slice
      const { speedKmh, turnRateRadSec } = getBoostParams(boostState);
      const distToWp = distanceKm(pos, wp);

      if (seg.loiterWhenReached && distToWp <= GAME_CONFIG.LOITER_RADIUS_KM + 0.1) {
        loitering = true;
      }

      let targetBearing: number;
      if (loitering) {
        // Orbit clockwise around the waypoint at LOITER_RADIUS_KM
        const radialFromWp = bearingRad(wp, pos);
        const tangentBearing = normalizeAngleRad(radialFromWp + Math.PI / 2);
        const radiusErr = distToWp - GAME_CONFIG.LOITER_RADIUS_KM;
        const correction = Math.max(-0.55, Math.min(0.55, radiusErr * 0.45));
        targetBearing = normalizeAngleRad(tangentBearing - correction);
      } else {
        targetBearing = bearingRad(pos, wp);
      }

      const diff = normalizeAngleRad(targetBearing - heading);
      const maxTurn = turnRateRadSec * dtSec;
      const dHeading = Math.max(-maxTurn, Math.min(maxTurn, diff));
      const omega = dtSec > 0 ? dHeading / dtSec : 0;

      const stepped = integrateArcStep(pos, heading, speedKmh, omega, dtSec);
      pos = stepped.pos;
      heading = stepped.heading;
      remainingMs -= sliceMs;

      if (boostState === 'BOOSTING') {
        boostFuel = Math.max(0, boostFuel - drainRatePerSec * dtSec);
        if (boostFuel <= 1e-5) {
          boostFuel = 0;
          boostState = 'OVERHEATED';
          overheatLeftMs = GAME_CONFIG.OVERHEAT_DURATION_SEC * 1000;
        }
      } else if (boostState === 'OVERHEATED') {
        overheatLeftMs = Math.max(0, overheatLeftMs - sliceMs);
        if (overheatLeftMs <= 1e-3) {
          overheatLeftMs = 0;
          boostState = 'NONE';
        }
      } else {
        boostFuel = Math.min(1, boostFuel + rechargeRatePerSec * dtSec);
      }
    }
  }

  const finalParams = getBoostParams(boostState);
  return {
    pos,
    heading,
    speedKmh: finalParams.speedKmh,
    turnRateRadSec: finalParams.turnRateRadSec,
    boostState,
    boostFuel,
    overheatLeftMs,
  };
}

/** Re-anchors a jet's `KinematicSegment` at `tMs` with an optional control change patch. */
export function rebakeSegmentAt(
  seg: KinematicSegment,
  tMs: number,
  patch?: Partial<Pick<KinematicSegment, 'turnDir' | 'waypoint' | 'loiterWhenReached'>> & {
    setBoost?: boolean;
  }
): KinematicSegment {
  const pose = evaluateJetAt(seg, tMs);
  let nextBoostState: BoostState = pose.boostState;

  if (patch?.setBoost === true) {
    if (pose.boostState !== 'OVERHEATED' && pose.boostFuel > 0.02) {
      nextBoostState = 'BOOSTING';
    }
  } else if (patch?.setBoost === false) {
    if (pose.boostState === 'BOOSTING') {
      nextBoostState = 'NONE';
    }
  }

  return {
    t0: tMs,
    pos0: pose.pos,
    heading0: pose.heading,
    turnDir: patch?.turnDir !== undefined ? patch.turnDir : seg.turnDir,
    waypoint: patch?.waypoint !== undefined ? patch.waypoint : seg.waypoint,
    loiterWhenReached:
      patch?.loiterWhenReached !== undefined ? patch.loiterWhenReached : seg.loiterWhenReached,
    boostState0: nextBoostState,
    boostFuel0: pose.boostFuel,
    overheatLeft0Ms: pose.overheatLeftMs,
  };
}

/** Shortest distance from point P to segment AB in local km tangent plane. */
function pointToSegmentDistKm(
  a: LatLng,
  b: LatLng,
  p: LatLng
): number {
  const ab = localOffsetKm(a, b);
  const ap = localOffsetKm(a, p);
  const abLenSq = ab.eastKm * ab.eastKm + ab.northKm * ab.northKm;
  if (abLenSq < 1e-10) return Math.hypot(ap.eastKm, ap.northKm);
  const t = Math.max(0, Math.min(1, (ap.eastKm * ab.eastKm + ap.northKm * ab.northKm) / abLenSq));
  const closestEast = ab.eastKm * t;
  const closestNorth = ab.northKm * t;
  return Math.hypot(ap.eastKm - closestEast, ap.northKm - closestNorth);
}

/** Advances a bullet or missile by `dtSec`, tracking nearest in-cone candidate for missiles and testing 60m hitbox. */
export function stepProjectile(
  proj: ProjectileState,
  dtSec: number,
  candidates: Array<{ jetId: string; pos: LatLng }>
): { proj: ProjectileState; expired: boolean; hitJetId: string | null } {
  const isMissile = proj.weapon === 'missile';
  const speedKmh = isMissile ? GAME_CONFIG.MISSILE_SPEED_KMH : GAME_CONFIG.BULLET_SPEED_KMH;
  const maxRangeKm = isMissile ? GAME_CONFIG.MISSILE_RANGE_KM : GAME_CONFIG.BULLET_RANGE_KM;

  let heading = normalizeAngleRad(proj.heading);

  if (isMissile && candidates.length > 0) {
    const coneHalfRad = degToRad(GAME_CONFIG.MISSILE_CONE_HALF_ANGLE_DEG);
    let bestTarget: LatLng | null = null;
    let bestDist = Infinity;

    for (const c of candidates) {
      if (c.jetId === proj.ownerJetId) continue;
      const dist = distanceKm(proj.pos, c.pos);
      if (dist > maxRangeKm) continue;
      const brg = bearingRad(proj.pos, c.pos);
      const offAngle = Math.abs(normalizeAngleRad(brg - heading));
      if (offAngle <= coneHalfRad && dist < bestDist) {
        bestDist = dist;
        bestTarget = c.pos;
      }
    }

    if (bestTarget) {
      const brg = bearingRad(proj.pos, bestTarget);
      const diff = normalizeAngleRad(brg - heading);
      const maxTurn = degToRad(GAME_CONFIG.MISSILE_TURN_RATE_DEG_SEC) * dtSec;
      heading = normalizeAngleRad(heading + Math.max(-maxTurn, Math.min(maxTurn, diff)));
    }
  }

  const remainingRangeKm = Math.max(0, maxRangeKm - proj.distanceTraveledKm);
  const stepDistKm = Math.min(remainingRangeKm, (speedKmh / 3600) * dtSec);
  const nextPos = moveLatLngKm(proj.pos, Math.sin(heading) * stepDistKm, Math.cos(heading) * stepDistKm);
  const nextTraveled = proj.distanceTraveledKm + stepDistKm;

  // Test line-segment closest-approach collision against all non-owner candidates
  let hitJetId: string | null = null;
  let hitDist = Infinity;
  for (const c of candidates) {
    if (c.jetId === proj.ownerJetId) continue;
    const d = pointToSegmentDistKm(proj.pos, nextPos, c.pos);
    if (d <= GAME_CONFIG.HITBOX_RADIUS_KM && d < hitDist) {
      hitDist = d;
      hitJetId = c.jetId;
    }
  }

  return {
    proj: {
      ...proj,
      pos: nextPos,
      heading,
      distanceTraveledKm: nextTraveled,
    },
    expired: nextTraveled >= maxRangeKm - 1e-6 || hitJetId !== null,
    hitJetId,
  };
}
