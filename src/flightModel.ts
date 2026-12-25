import { ACTIVE_GAME_CONFIG, DEFAULT_GAME_CONFIG } from './gameConfig';

export interface TrailPoint {
  lat: number;
  lng: number;
}

export type BoostPhase = 'ready' | 'boosting' | 'cooldown';

export interface WaypointOrder {
  lat: number;
  lng: number;
  /** 'enroute' while flying to destination, 'orbiting' once circling at orbitRadiusKm, 'landing' while approaching a base to land */
  phase: 'enroute' | 'orbiting' | 'landing';
  orbitRadiusKm: number;
}

export interface JetState {
  lat: number;
  lng: number;
  /** Clockwise degrees from North: 0 = N, 90 = E, 180 = S, 270 = W */
  headingDeg: number;
  /** Ground speed in km/h (0 while parked) */
  speedKmh: number;
  /** Pilot-selected cruise throttle speed in km/h (MIN_CRUISE_SPEED_KMH..MAX_CRUISE_SPEED_KMH) */
  throttleSpeedKmh: number;
  /** Whether the jet is airborne or parked safely on an owned territory */
  flying: boolean;
  /** Territory ID the jet is currently parked on (null while airborne) */
  landedTerritoryId: string | null;
  /** Territory ID the jet is currently flying to land at (null unless landing) */
  landingTargetTerritoryId: string | null;
  /** Countdown seconds remaining if parked on a non-home owned territory (null at home base or airborne) */
  pitStopTimerSec: number | null;
  /** Visual roll/bank angle in degrees (-25..+25) */
  bankDeg: number;
  /** Current and max hit points */
  hp: number;
  maxHp: number;
  /** Boost state machine */
  boostPhase: BoostPhase;
  /** Remaining boost fuel seconds (0..BOOST_DURATION_SEC) */
  boostFuelSec: number;
  /** Remaining seconds in cooldown (or remaining boost fuel while boosting) */
  boostTimerSec: number;
  /** Locked destination coordinate, if any */
  waypoint: WaypointOrder | null;
  /** Recent world positions for subtle wingtip/engine contrail */
  trail: TrailPoint[];
}

// Backward-compatible exported defaults (live runtime values come from ACTIVE_GAME_CONFIG / src/gameConfig.ts)
export const MIN_CRUISE_SPEED_KMH = DEFAULT_GAME_CONFIG.flight.minCruiseSpeedKmh;
export const MAX_CRUISE_SPEED_KMH = DEFAULT_GAME_CONFIG.flight.maxCruiseSpeedKmh;
export const CRUISE_SPEED_KMH = MIN_CRUISE_SPEED_KMH;
export const BOOST_BONUS_KMH = DEFAULT_GAME_CONFIG.flight.boostBonusKmh;
export const BOOST_SPEED_KMH = CRUISE_SPEED_KMH + BOOST_BONUS_KMH;
export const COOLDOWN_SPEED_KMH = DEFAULT_GAME_CONFIG.flight.cooldownSpeedKmh;
export const BOOST_DURATION_SEC = DEFAULT_GAME_CONFIG.flight.boostDurationSec;
export const BOOST_RECHARGE_RATE = DEFAULT_GAME_CONFIG.flight.boostRechargeRate;
export const BOOST_COOLDOWN_SEC = DEFAULT_GAME_CONFIG.flight.boostCooldownSec;
export const DEFAULT_ORBIT_RADIUS_KM = DEFAULT_GAME_CONFIG.flight.defaultOrbitRadiusKm;

export const CRUISE_TURN_RATE_DEG_PER_SEC = DEFAULT_GAME_CONFIG.flight.cruiseTurnRateDegPerSec;
export const MAX_CRUISE_TURN_RATE_DEG_PER_SEC = DEFAULT_GAME_CONFIG.flight.maxCruiseTurnRateDegPerSec;
export const BOOST_TURN_RATE_DEG_PER_SEC = DEFAULT_GAME_CONFIG.flight.boostTurnRateDegPerSec;
export const COOLDOWN_TURN_RATE_DEG_PER_SEC = DEFAULT_GAME_CONFIG.flight.cooldownTurnRateDegPerSec;
export const DEFAULT_MAX_HP = DEFAULT_GAME_CONFIG.fleet.defaultMaxHp;
export const BASE_REPAIR_HP_PER_SEC = DEFAULT_GAME_CONFIG.fleet.baseRepairHpPerSec;
export const PIT_STOP_DURATION_SEC = DEFAULT_GAME_CONFIG.fleet.pitStopDurationSec;
export const AFTERBURNER_IGNITION_DURATION_SEC = DEFAULT_GAME_CONFIG.flight.afterburnerIgnitionDurationSec;
export const AFTERBURNER_KICK_DURATION_SEC = DEFAULT_GAME_CONFIG.flight.afterburnerKickDurationSec;

export interface AfterburnerIgnitionEffect {
  active: boolean;
  progress: number;
  forwardSurgePx: number;
  cameraKickPx: number;
  ringRadiusPx: number;
  ringOffsetPx: number;
  flashAlpha: number;
}

/**
 * Pure fleet-cycling helper for Shift+S / Active Aircraft cycling.
 * Cycles to the next jet ID in order, wrapping from the last jet back to the first.
 */
export function cycleFleetJetId(
  jetIds: readonly string[],
  currentMainId: string | null
): string | null {
  if (jetIds.length === 0) return null;
  if (jetIds.length === 1) return jetIds[0];
  const idx = currentMainId ? jetIds.indexOf(currentMainId) : -1;
  if (idx < 0) return jetIds[0];
  return jetIds[(idx + 1) % jetIds.length];
}

/**
 * Computes pure damped afterburner ignition flash, expanding exhaust ring, and ~140 ms punchy kick.
 */
export function computeAfterburnerIgnitionEffect(remainingSec: number): AfterburnerIgnitionEffect {
  if (remainingSec <= 0 || !Number.isFinite(remainingSec)) {
    return {
      active: false,
      progress: 1,
      forwardSurgePx: 0,
      cameraKickPx: 0,
      ringRadiusPx: 0,
      ringOffsetPx: 0,
      flashAlpha: 0,
    };
  }

  const ignitionDur = ACTIVE_GAME_CONFIG.flight.afterburnerIgnitionDurationSec;
  const kickDur = ACTIVE_GAME_CONFIG.flight.afterburnerKickDurationSec;
  const clampedRem = Math.min(ignitionDur, remainingSec);
  const elapsed = ignitionDur - clampedRem;
  const progress = Math.min(1, Math.max(0, elapsed / ignitionDur));

  let forwardSurgePx = 0;
  let cameraKickPx = 0;
  if (elapsed < kickDur) {
    const kickT = elapsed / kickDur;
    const impulse = Math.sin(kickT * Math.PI) * Math.exp(-kickT * 1.8);
    forwardSurgePx = impulse * 9.5;
    cameraKickPx = impulse * 7.5;
  }

  return {
    active: true,
    progress,
    forwardSurgePx,
    cameraKickPx,
    ringRadiusPx: 6 + progress * 24,
    ringOffsetPx: 20 + progress * 26,
    flashAlpha: Math.pow(1 - progress, 1.45),
  };
}

const METERS_PER_DEG_LAT = 111_320;
export const MAX_TRAIL_POINTS = 48;
/** Minimum movement (~55 m) before appending a new contrail vertex so high-FPS loops don't stack redundant points */
const MIN_TRAIL_STEP_DEG_SQ = 0.0005 * 0.0005;

/**
 * Appends a contrail vertex using distance gating and object recycling (zero heap churn at cap).
 */
export function appendTrailPoint(trail: TrailPoint[], lat: number, lng: number): void {
  const len = trail.length;
  if (len > 0) {
    const last = trail[len - 1];
    const dLat = lat - last.lat;
    const dLng = lng - last.lng;
    if (dLat * dLat + dLng * dLng < MIN_TRAIL_STEP_DEG_SQ) {
      return;
    }
  }
  if (len >= MAX_TRAIL_POINTS) {
    const recycled = trail.shift()!;
    recycled.lat = lat;
    recycled.lng = lng;
    trail.push(recycled);
  } else {
    trail.push({ lat, lng });
  }
}

export function wrapHeadingDeg(deg: number): number {
  const wrapped = ((deg % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

export function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

export function bearingAndDistanceKm(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): { bearingDeg: number; distanceKm: number } {
  const dLatKm = (toLat - fromLat) * 111.32;
  const avgLatRad = (((fromLat + toLat) * 0.5) * Math.PI) / 180;
  const dLngDeg = ((((toLng - fromLng) % 360) + 540) % 360) - 180;
  const dEastKm = dLngDeg * 111.32 * Math.max(0.1, Math.cos(avgLatRad));
  const distanceKm = Math.hypot(dLatKm, dEastKm);
  const bearingDeg = wrapHeadingDeg((Math.atan2(dEastKm, dLatKm) * 180) / Math.PI);
  return { bearingDeg, distanceKm };
}

export function createParkedJet(
  lat = 37.7749,
  lng = -122.4194,
  headingDeg = 0,
  landedTerritoryId: string | null = null
): JetState {
  const minCruise = ACTIVE_GAME_CONFIG.flight.minCruiseSpeedKmh;
  const maxHp = ACTIVE_GAME_CONFIG.fleet.defaultMaxHp;
  const boostDur = ACTIVE_GAME_CONFIG.flight.boostDurationSec;
  return {
    lat,
    lng,
    headingDeg: wrapHeadingDeg(headingDeg),
    speedKmh: 0,
    throttleSpeedKmh: minCruise,
    flying: false,
    landedTerritoryId,
    landingTargetTerritoryId: null,
    pitStopTimerSec: null,
    bankDeg: 0,
    hp: maxHp,
    maxHp,
    boostPhase: 'ready',
    boostFuelSec: boostDur,
    boostTimerSec: boostDur,
    waypoint: null,
    trail: [],
  };
}

export function takeOffJet(jet: JetState): void {
  if (jet.flying) return;
  const minCruise = ACTIVE_GAME_CONFIG.flight.minCruiseSpeedKmh;
  const boostDur = ACTIVE_GAME_CONFIG.flight.boostDurationSec;
  jet.flying = true;
  jet.landedTerritoryId = null;
  jet.landingTargetTerritoryId = null;
  jet.pitStopTimerSec = null;
  jet.speedKmh = minCruise;
  jet.throttleSpeedKmh = minCruise;
  jet.bankDeg = 0;
  jet.boostPhase = 'ready';
  jet.boostFuelSec = boostDur;
  jet.boostTimerSec = boostDur;
  jet.trail = [{ lat: jet.lat, lng: jet.lng }];
}

export function landJetAtTerritory(
  jet: JetState,
  territoryId: string,
  _isHomeTerritory = true
): void {
  const minCruise = ACTIVE_GAME_CONFIG.flight.minCruiseSpeedKmh;
  const boostDur = ACTIVE_GAME_CONFIG.flight.boostDurationSec;
  jet.flying = false;
  jet.speedKmh = 0;
  jet.throttleSpeedKmh = minCruise;
  jet.bankDeg = 0;
  jet.boostPhase = 'ready';
  jet.boostFuelSec = boostDur;
  jet.boostTimerSec = boostDur;
  jet.waypoint = null;
  jet.landingTargetTerritoryId = null;
  jet.landedTerritoryId = territoryId;
  jet.pitStopTimerSec = null;
  jet.trail = [];
}

export function setJetLandingTarget(
  jet: JetState,
  territoryId: string,
  lat: number,
  lng: number
): void {
  if (!jet.flying) {
    takeOffJet(jet);
  }
  jet.landingTargetTerritoryId = territoryId;
  jet.waypoint = {
    lat,
    lng,
    phase: 'landing',
    orbitRadiusKm: 0,
  };
}

export function cancelJetLanding(jet: JetState): void {
  if (jet.waypoint?.phase === 'landing') {
    jet.waypoint = null;
  }
  jet.landingTargetTerritoryId = null;
}

export function activateBoost(jet: JetState): boolean {
  if (!jet.flying || jet.boostPhase !== 'ready') return false;
  jet.boostPhase = 'boosting';
  jet.boostTimerSec = ACTIVE_GAME_CONFIG.flight.boostDurationSec;
  return true;
}

export function setJetWaypoint(
  jet: JetState,
  lat: number,
  lng: number,
  orbitRadiusKm = ACTIVE_GAME_CONFIG.flight.defaultOrbitRadiusKm
): void {
  if (!jet.flying) {
    takeOffJet(jet);
  }
  jet.landingTargetTerritoryId = null;
  jet.waypoint = {
    lat,
    lng,
    phase: 'enroute',
    orbitRadiusKm,
  };
}

export function setJetThrottleSpeed(jet: JetState, speedKmh: number): void {
  const f = ACTIVE_GAME_CONFIG.flight;
  jet.throttleSpeedKmh = Math.max(
    f.minCruiseSpeedKmh,
    Math.min(f.maxCruiseSpeedKmh, Math.round(speedKmh))
  );
}

export function getJetTurnRate(jet: JetState): number {
  const f = ACTIVE_GAME_CONFIG.flight;
  if (jet.boostPhase === 'boosting') return f.boostTurnRateDegPerSec;
  if (jet.boostPhase === 'cooldown') return f.cooldownTurnRateDegPerSec;
  const ratio =
    (jet.throttleSpeedKmh - f.minCruiseSpeedKmh) /
    Math.max(1, f.maxCruiseSpeedKmh - f.minCruiseSpeedKmh);
  return (
    f.cruiseTurnRateDegPerSec +
    (f.maxCruiseTurnRateDegPerSec - f.cruiseTurnRateDegPerSec) * Math.max(0, Math.min(1, ratio))
  );
}

export function clearJetWaypoint(jet: JetState): void {
  jet.waypoint = null;
}

/**
 * Advances the jet smoothly forward when airborne.
 * turnAxis: -1 (bank left / counter-clockwise), 0 (straight), +1 (bank right / clockwise)
 * boostHeld: true while Space / Boost button is actively held down
 */
export function stepJet(
  jet: JetState,
  turnAxis: -1 | 0 | 1,
  dtSec: number,
  boostHeld = false
): void {
  if (!jet.flying) return;

  const dt = Math.min(0.05, Math.max(0, dtSec));
  if (dt === 0) return;

  const f = ACTIVE_GAME_CONFIG.flight;

  // Hold-to-boost fuel meter: cooldown triggers ONLY if drained all the way to 0s
  if (jet.boostPhase === 'cooldown') {
    jet.boostTimerSec -= dt;
    if (jet.boostTimerSec <= 0) {
      jet.boostPhase = 'ready';
      jet.boostFuelSec = f.boostDurationSec;
      jet.boostTimerSec = f.boostDurationSec;
    }
  } else if (boostHeld && jet.boostFuelSec > 0) {
    jet.boostPhase = 'boosting';
    jet.boostFuelSec = Math.max(0, jet.boostFuelSec - dt);
    jet.boostTimerSec = jet.boostFuelSec;
    if (jet.boostFuelSec <= 0) {
      jet.boostPhase = 'cooldown';
      jet.boostTimerSec = f.boostCooldownSec;
    }
  } else {
    jet.boostPhase = 'ready';
    jet.boostFuelSec = Math.min(f.boostDurationSec, jet.boostFuelSec + f.boostRechargeRate * dt);
    jet.boostTimerSec = jet.boostFuelSec;
  }

  // Smoothly blend speed toward active phase target (throttle + boostBonusKmh while boosting)
  // On final landing approach (< 3 km from base center), slow to approach speed for a tight dead-center touchdown
  let approachSpeedKmh: number | null = null;
  if (jet.waypoint?.phase === 'landing' && turnAxis === 0) {
    const distToBaseKm = bearingAndDistanceKm(jet.lat, jet.lng, jet.waypoint.lat, jet.waypoint.lng).distanceKm;
    if (distToBaseKm < 3.0) {
      approachSpeedKmh = Math.min(jet.throttleSpeedKmh, 750);
    }
  }
  const targetSpeedKmh =
    approachSpeedKmh !== null
      ? approachSpeedKmh
      : jet.boostPhase === 'boosting'
        ? jet.throttleSpeedKmh + f.boostBonusKmh
        : jet.boostPhase === 'cooldown'
          ? f.cooldownSpeedKmh
          : jet.throttleSpeedKmh;
  const speedBlend = 1 - Math.exp(-6 * dt);
  jet.speedKmh += (targetSpeedKmh - jet.speedKmh) * speedBlend;
  if (Math.abs(targetSpeedKmh - jet.speedKmh) < 1) {
    jet.speedKmh = targetSpeedKmh;
  }

  // Wider turns at higher speeds / while boosting, tighter turns while slowed in cooldown
  const turnRate = getJetTurnRate(jet);

  // Manual steering cancels any locked waypoint or landing approach immediately
  let effectiveTurnRatio = turnAxis as number;
  if (turnAxis !== 0) {
    jet.waypoint = null;
    jet.landingTargetTerritoryId = null;
    jet.headingDeg = wrapHeadingDeg(jet.headingDeg + turnAxis * turnRate * dt);
  } else if (jet.waypoint) {
    const wp = jet.waypoint;
    const { bearingDeg, distanceKm } = bearingAndDistanceKm(jet.lat, jet.lng, wp.lat, wp.lng);

    if (wp.phase === 'enroute' && distanceKm <= 0.6) {
      wp.phase = 'orbiting';
    }

    let desiredHeadingDeg = bearingDeg;
    if (wp.phase === 'orbiting') {
      // Smooth clockwise orbit at wp.orbitRadiusKm around the locked point
      const radialFromCenterDeg = wrapHeadingDeg(bearingDeg + 180);
      const tangentDeg = wrapHeadingDeg(radialFromCenterDeg + 90);
      const radialErrorKm = distanceKm - wp.orbitRadiusKm;
      const correctionDeg = Math.max(-60, Math.min(60, radialErrorKm * 18));
      desiredHeadingDeg = wrapHeadingDeg(tangentDeg + correctionDeg);
    }

    const angleError = shortestAngleDeltaDeg(jet.headingDeg, desiredHeadingDeg);
    const maxStep = turnRate * dt;
    const stepDeg = Math.max(-maxStep, Math.min(maxStep, angleError));
    jet.headingDeg = wrapHeadingDeg(jet.headingDeg + stepDeg);
    effectiveTurnRatio = maxStep > 0 ? stepDeg / maxStep : 0;
  }

  // Smooth visual bank roll (frame-rate independent)
  const targetBank = effectiveTurnRatio * 24;
  const bankBlend = 1 - Math.exp(-12 * dt);
  jet.bankDeg += (targetBank - jet.bankDeg) * bankBlend;

  // Move forward along heading (0 = North, 90 = East)
  const speedMps = (jet.speedKmh * 1000) / 3600;
  const headingRad = (jet.headingDeg * Math.PI) / 180;
  const dNorthMeters = speedMps * Math.cos(headingRad) * dt;
  const dEastMeters = speedMps * Math.sin(headingRad) * dt;

  const nextLat = Math.max(-84.5, Math.min(84.5, jet.lat + dNorthMeters / METERS_PER_DEG_LAT));
  const cosLat = Math.max(0.1, Math.cos((nextLat * Math.PI) / 180));
  let nextLng = jet.lng + dEastMeters / (METERS_PER_DEG_LAT * cosLat);
  if (nextLng > 180) nextLng -= 360;
  if (nextLng < -180) nextLng += 360;

  jet.lat = nextLat;
  jet.lng = nextLng;

  // Append distance-sampled trail point (reuses objects at capacity)
  appendTrailPoint(jet.trail, jet.lat, jet.lng);
}
