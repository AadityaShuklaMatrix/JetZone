import { describe, expect, it } from 'vitest';
import {
  extrapolateKinematicPose,
  MAIN_JET_SYNC_INTERVAL_MS,
  MAX_CATCHUP_SEC,
  MAX_HALF_RTT_LEAD_SEC,
  predictRemoteTarget,
  REMOTE_BLEND_RATE,
  runWallClockSubsteps,
  SIM_SUBSTEP_SEC,
  WINGMAN_JET_SYNC_INTERVAL_MS,
} from '../src/netSync';
import { createParkedJet, stepJet, takeOffJet } from '../src/flightModel';

function approxDistMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const meanLatRad = (((lat1 + lat2) * 0.5) * Math.PI) / 180;
  const dLatM = (lat2 - lat1) * 111_320;
  const dLngM = (lng2 - lng1) * 111_320 * Math.cos(meanLatRad);
  return Math.hypot(dLatM, dLngM);
}

describe('netSync — Stage B.5 Priority 1 real-time sync & catch-up invariants', () => {
  it('keeps max 6-jet fleet heartbeat rate strictly under the 40/s server WS rate limit', () => {
    const mainHz = 1000 / MAIN_JET_SYNC_INTERVAL_MS;
    const wingmanHz = 1000 / WINGMAN_JET_SYNC_INTERVAL_MS;
    const sixJetFleetHz = mainHz + 5 * wingmanHz;

    expect(mainHz).toBeGreaterThanOrEqual(15);
    expect(sixJetFleetHz).toBeLessThan(40);
    expect(REMOTE_BLEND_RATE).toBeGreaterThanOrEqual(18);
  });

  it('forward-predicts a flying remote jet by exact half-RTT distance', () => {
    // 3,600 km/h = 1,000 m/s. With 100 ms RTT -> 50 ms (0.05s) half-RTT lead -> 50 m north.
    const predicted = predictRemoteTarget(
      {
        lat: 17.5,
        lng: 78.5,
        headingDeg: 0,
        speedKmh: 3600,
        turnRateDegPerSec: 0,
        flying: true,
      },
      100
    );

    const movedMeters = approxDistMeters(17.5, 78.5, predicted.lat, predicted.lng);
    expect(predicted.lat).toBeGreaterThan(17.5);
    expect(movedMeters).toBeCloseTo(50, 0);
    expect(predicted.headingDeg).toBe(0);
  });

  it('caps half-RTT forward prediction at MAX_HALF_RTT_LEAD_SEC during extreme lag spikes', () => {
    // 3,600 km/h = 1,000 m/s. Even at 5,000 ms RTT, lead must be capped at 0.25s -> 250 m.
    const predicted = predictRemoteTarget(
      {
        lat: 17.5,
        lng: 78.5,
        headingDeg: 90,
        speedKmh: 3600,
        turnRateDegPerSec: 0,
        flying: true,
      },
      5000
    );

    const movedMeters = approxDistMeters(17.5, 78.5, predicted.lat, predicted.lng);
    expect(movedMeters).toBeCloseTo(1000 * MAX_HALF_RTT_LEAD_SEC, 0);
    expect(movedMeters).toBeLessThan(260);
  });

  it('curves predicted heading and trajectory when the remote jet is banking', () => {
    // 200 ms RTT -> 0.1s lead; turning right at +90 deg/s -> +9 deg heading change.
    const predicted = predictRemoteTarget(
      {
        lat: 20.0,
        lng: 78.0,
        headingDeg: 0,
        speedKmh: 3600,
        turnRateDegPerSec: 90,
        flying: true,
      },
      200
    );

    expect(predicted.headingDeg).toBeCloseTo(9, 4);
    expect(predicted.lat).toBeGreaterThan(20.0);
    expect(predicted.lng).toBeGreaterThan(78.0);
  });

  it('does not move parked jets or invalid/null RTT inputs', () => {
    const parked = predictRemoteTarget(
      {
        lat: 17.5,
        lng: 78.5,
        headingDeg: 45,
        speedKmh: 3000,
        turnRateDegPerSec: 30,
        flying: false,
      },
      120
    );
    expect(parked).toEqual({ lat: 17.5, lng: 78.5, headingDeg: 45 });

    const nullRtt = predictRemoteTarget(
      {
        lat: 17.5,
        lng: 78.5,
        headingDeg: 45,
        speedKmh: 3000,
        turnRateDegPerSec: 30,
        flying: true,
      },
      null
    );
    expect(nullRtt).toEqual({ lat: 17.5, lng: 78.5, headingDeg: 45 });
  });

  it('runs wall-clock catch-up in safe <= 0.05s substeps and matches continuous real-time flight', () => {
    const jetContinuous = createParkedJet(17.5, 78.5, 0, 'base-1');
    const jetTabHidden = createParkedJet(17.5, 78.5, 0, 'base-1');
    takeOffJet(jetContinuous);
    takeOffJet(jetTabHidden);

    // Simulate 3.0 seconds of continuous 20 FPS (0.05s) flight
    for (let i = 0; i < 60; i++) {
      stepJet(jetContinuous, 0, 0.05, false);
    }

    // Simulate returning from a 3.0-second hidden tab in one wall-clock catch-up burst
    const stepDts: number[] = [];
    const steps = runWallClockSubsteps(3.0, (dt) => {
      stepDts.push(dt);
      stepJet(jetTabHidden, 0, dt, false);
    });

    expect(steps).toBe(60);
    expect(stepDts.every((dt) => dt > 0 && dt <= SIM_SUBSTEP_SEC + 1e-9)).toBe(true);
    const diffMeters = approxDistMeters(
      jetContinuous.lat,
      jetContinuous.lng,
      jetTabHidden.lat,
      jetTabHidden.lng
    );
    expect(diffMeters).toBeLessThan(0.01);
  });

  it('clamps extreme tab-sleep durations to MAX_CATCHUP_SEC so frames never stall', () => {
    let totalSimulated = 0;
    const steps = runWallClockSubsteps(600, (dt) => {
      expect(dt).toBeLessThanOrEqual(SIM_SUBSTEP_SEC + 1e-9);
      totalSimulated += dt;
    });

    expect(totalSimulated).toBeCloseTo(MAX_CATCHUP_SEC, 5);
    expect(steps).toBe(Math.ceil(MAX_CATCHUP_SEC / SIM_SUBSTEP_SEC));
  });

  it('extrapolateKinematicPose handles zero/negative/NaN lead cleanly', () => {
    const base = {
      lat: 10,
      lng: 20,
      headingDeg: 180,
      speedKmh: 2000,
      turnRateDegPerSec: 0,
      flying: true,
    };
    expect(extrapolateKinematicPose(base, 0)).toEqual({ lat: 10, lng: 20, headingDeg: 180 });
    expect(extrapolateKinematicPose(base, -2)).toEqual({ lat: 10, lng: 20, headingDeg: 180 });
    expect(extrapolateKinematicPose(base, Number.NaN)).toEqual({
      lat: 10,
      lng: 20,
      headingDeg: 180,
    });
  });
});
