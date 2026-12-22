import { wrapHeadingDeg } from './flightModel';
import { advanceCoords } from './weapons';

/**
 * Priority 1 Real-Time Sync & Wall-Clock Catch-Up helpers.
 *
 * Pure, allocation-free math so both the 60 FPS flight loop and Vitest can
 * verify exact invariants without DOM or WebSocket mocks.
 */

/** Active main jet airborne heartbeat (~15.4 Hz). */
export const MAIN_JET_SYNC_INTERVAL_MS = 65;

/** Secondary wingman airborne heartbeat (4 Hz) so a 6-jet fleet stays <= 35/s (under 40/s WS limit). */
export const WINGMAN_JET_SYNC_INTERVAL_MS = 250;

/** Max forward-prediction lead from half-RTT (250 ms = 500 ms RTT cap) to prevent lag-spike overshoot. */
export const MAX_HALF_RTT_LEAD_SEC = 0.25;

/** Visual blend rate for remote jets: 1 - exp(-18 * dt) (~63% catch-up in 55 ms). */
export const REMOTE_BLEND_RATE = 18;

/** Safe physics substep ceiling so fast jets never skip landing checks or overshoot turns. */
export const SIM_SUBSTEP_SEC = 0.05;

/** Maximum elapsed wall-clock seconds to catch up in one burst after tab sleep. */
export const MAX_CATCHUP_SEC = 10;

/** Maximum seconds to extrapolate a remote jet on tab return before awaiting the next packet. */
export const MAX_REMOTE_RETURN_EXTRAP_SEC = 1.5;

export interface RemoteKinematicInput {
  lat: number;
  lng: number;
  headingDeg: number;
  speedKmh: number;
  turnRateDegPerSec: number;
  flying: boolean;
}

export interface PredictedPose {
  lat: number;
  lng: number;
  headingDeg: number;
}

/**
 * Advances a remote jet's position and heading forward by `leadSec` along its
 * current velocity and turn rate using safe <= 0.05s substeps.
 */
export function extrapolateKinematicPose(
  input: RemoteKinematicInput,
  leadSec: number
): PredictedPose {
  if (!input.flying || input.speedKmh <= 0 || !Number.isFinite(leadSec) || leadSec <= 0) {
    return {
      lat: input.lat,
      lng: input.lng,
      headingDeg: input.headingDeg,
    };
  }

  let lat = input.lat;
  let lng = input.lng;
  let headingDeg = input.headingDeg;
  let remaining = leadSec;

  while (remaining > 1e-6) {
    const dt = Math.min(SIM_SUBSTEP_SEC, remaining);
    remaining -= dt;
    if (input.turnRateDegPerSec !== 0) {
      headingDeg = wrapHeadingDeg(headingDeg + input.turnRateDegPerSec * dt);
    }
    const stepMeters = ((input.speedKmh * 1000) / 3600) * dt;
    const next = advanceCoords(lat, lng, headingDeg, stepMeters);
    lat = next.lat;
    lng = next.lng;
  }

  return { lat, lng, headingDeg };
}

/**
 * Forward-predicts an incoming remote jet packet by half of the live PING/PONG
 * round-trip time (capped at 250 ms) to cancel one-way network travel delay.
 */
export function predictRemoteTarget(
  input: RemoteKinematicInput,
  pingRttMs: number | null
): PredictedPose {
  if (pingRttMs === null || !Number.isFinite(pingRttMs) || pingRttMs <= 0) {
    return {
      lat: input.lat,
      lng: input.lng,
      headingDeg: input.headingDeg,
    };
  }
  const halfRttSec = Math.min(MAX_HALF_RTT_LEAD_SEC, pingRttMs / 2000);
  return extrapolateKinematicPose(input, halfRttSec);
}

/**
 * Runs `stepFn(dt)` in safe <= `maxStepSec` substeps to cover `elapsedSec`
 * (clamped to `maxCatchupSec`) without allocating arrays in hot loops.
 * Returns the number of substeps executed.
 */
export function runWallClockSubsteps(
  elapsedSec: number,
  stepFn: (dt: number) => void,
  maxCatchupSec = MAX_CATCHUP_SEC,
  maxStepSec = SIM_SUBSTEP_SEC
): number {
  if (!Number.isFinite(elapsedSec) || elapsedSec <= 0) return 0;
  let remaining = Math.min(maxCatchupSec, elapsedSec);
  let steps = 0;
  while (remaining > 1e-6) {
    const dt = Math.min(maxStepSec, remaining);
    remaining -= dt;
    stepFn(dt);
    steps += 1;
  }
  return steps;
}
