export interface TrailPoint {
  lat: number;
  lng: number;
}

export type BoostPhase = 'ready' | 'boosting' | 'cooldown';

export interface JetState {
  lat: number;
  lng: number;
  /** Clockwise degrees from North: 0 = N, 90 = E, 180 = S, 270 = W */
  headingDeg: number;
  /** Ground speed in km/h (0 while parked) */
  speedKmh: number;
  /** Whether the jet is airborne or parked safely on its home square */
  flying: boolean;
  /** Visual roll/bank angle in degrees (-25..+25) */
  bankDeg: number;
  /** Boost state machine */
  boostPhase: BoostPhase;
  /** Remaining seconds in the current boost or cooldown phase */
  boostTimerSec: number;
  /** Recent world positions for subtle wingtip/engine contrail */
  trail: TrailPoint[];
}

export const CRUISE_SPEED_KMH = 1000;
export const BOOST_SPEED_KMH = CRUISE_SPEED_KMH * 3; // 3x speed (3,000 km/h)
export const COOLDOWN_SPEED_KMH = 600;
export const BOOST_DURATION_SEC = 15;
export const BOOST_COOLDOWN_SEC = 5;

export const CRUISE_TURN_RATE_DEG_PER_SEC = 75;
export const BOOST_TURN_RATE_DEG_PER_SEC = 42;

const METERS_PER_DEG_LAT = 111_320;
const MAX_TRAIL_POINTS = 90;

export function wrapHeadingDeg(deg: number): number {
  const wrapped = ((deg % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

export function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

export function createParkedJet(lat = 37.7749, lng = -122.4194, headingDeg = 0): JetState {
  return {
    lat,
    lng,
    headingDeg: wrapHeadingDeg(headingDeg),
    speedKmh: 0,
    flying: false,
    bankDeg: 0,
    boostPhase: 'ready',
    boostTimerSec: 0,
    trail: [],
  };
}

export function takeOffJet(jet: JetState): void {
  if (jet.flying) return;
  jet.flying = true;
  jet.speedKmh = CRUISE_SPEED_KMH;
  jet.bankDeg = 0;
  jet.boostPhase = 'ready';
  jet.boostTimerSec = 0;
  jet.trail = [{ lat: jet.lat, lng: jet.lng }];
}

export function activateBoost(jet: JetState): boolean {
  if (!jet.flying || jet.boostPhase !== 'ready') return false;
  jet.boostPhase = 'boosting';
  jet.boostTimerSec = BOOST_DURATION_SEC;
  return true;
}

/**
 * Advances the jet smoothly forward when airborne.
 * turnAxis: -1 (bank left / counter-clockwise), 0 (straight), +1 (bank right / clockwise)
 */
export function stepJet(jet: JetState, turnAxis: -1 | 0 | 1, dtSec: number): void {
  if (!jet.flying) return;

  const dt = Math.min(0.05, Math.max(0, dtSec));
  if (dt === 0) return;

  // Update boost / cooldown timers
  if (jet.boostPhase === 'boosting') {
    jet.boostTimerSec -= dt;
    if (jet.boostTimerSec <= 0) {
      jet.boostPhase = 'cooldown';
      jet.boostTimerSec = BOOST_COOLDOWN_SEC;
    }
  } else if (jet.boostPhase === 'cooldown') {
    jet.boostTimerSec -= dt;
    if (jet.boostTimerSec <= 0) {
      jet.boostPhase = 'ready';
      jet.boostTimerSec = 0;
    }
  }

  // Smoothly blend speed toward active phase target
  const targetSpeedKmh =
    jet.boostPhase === 'boosting'
      ? BOOST_SPEED_KMH
      : jet.boostPhase === 'cooldown'
        ? COOLDOWN_SPEED_KMH
        : CRUISE_SPEED_KMH;
  const speedBlend = 1 - Math.exp(-6 * dt);
  jet.speedKmh += (targetSpeedKmh - jet.speedKmh) * speedBlend;
  if (Math.abs(targetSpeedKmh - jet.speedKmh) < 1) {
    jet.speedKmh = targetSpeedKmh;
  }

  // Wider turns while boosting
  const turnRate =
    jet.boostPhase === 'boosting' ? BOOST_TURN_RATE_DEG_PER_SEC : CRUISE_TURN_RATE_DEG_PER_SEC;
  jet.headingDeg = wrapHeadingDeg(jet.headingDeg + turnAxis * turnRate * dt);

  // Smooth visual bank roll (frame-rate independent)
  const targetBank = turnAxis * 24;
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

  // Append trail point
  jet.trail.push({ lat: jet.lat, lng: jet.lng });
  if (jet.trail.length > MAX_TRAIL_POINTS) {
    jet.trail.shift();
  }
}
