import { describe, expect, it } from 'vitest';
import {
  AFTERBURNER_IGNITION_DURATION_SEC,
  AFTERBURNER_KICK_DURATION_SEC,
  appendTrailPoint,
  BOOST_BONUS_KMH,
  BOOST_COOLDOWN_SEC,
  BOOST_DURATION_SEC,
  BOOST_TURN_RATE_DEG_PER_SEC,
  COOLDOWN_SPEED_KMH,
  COOLDOWN_TURN_RATE_DEG_PER_SEC,
  CRUISE_SPEED_KMH,
  CRUISE_TURN_RATE_DEG_PER_SEC,
  DEFAULT_ORBIT_RADIUS_KM,
  MAX_CRUISE_SPEED_KMH,
  MAX_CRUISE_TURN_RATE_DEG_PER_SEC,
  MAX_TRAIL_POINTS,
  MIN_CRUISE_SPEED_KMH,
  bearingAndDistanceKm,
  computeAfterburnerIgnitionEffect,
  createParkedJet,
  cycleFleetJetId,
  getJetTurnRate,
  landJetAtTerritory,
  setJetLandingTarget,
  setJetThrottleSpeed,
  setJetWaypoint,
  stepJet,
  takeOffJet,
} from '../src/flightModel';

describe('flightModel — strict physics and invariants', () => {
  it('stays completely stationary while parked and transitions cleanly on takeoff', () => {
    const jet = createParkedJet(37.7749, -122.4194, 45, 'base-1');
    expect(jet.flying).toBe(false);
    expect(jet.speedKmh).toBe(0);
    expect(jet.landedTerritoryId).toBe('base-1');
    expect(jet.pitStopTimerSec).toBeNull();

    // Stepping a parked jet must not alter coordinates or heading
    for (let i = 0; i < 60; i++) {
      stepJet(jet, 1, 1 / 60, true);
    }
    expect(jet.lat).toBe(37.7749);
    expect(jet.lng).toBe(-122.4194);
    expect(jet.headingDeg).toBe(45);
    expect(jet.speedKmh).toBe(0);

    takeOffJet(jet);
    expect(jet.flying).toBe(true);
    expect(jet.landedTerritoryId).toBeNull();
    expect(jet.speedKmh).toBe(CRUISE_SPEED_KMH);
    expect(jet.throttleSpeedKmh).toBe(CRUISE_SPEED_KMH);
    expect(jet.boostPhase).toBe('ready');
    expect(jet.boostFuelSec).toBe(BOOST_DURATION_SEC);
  });

  it('travels exact physical distance along heading at 1000, 4500, and 8000 km/h', () => {
    for (const targetSpeed of [MIN_CRUISE_SPEED_KMH, 4500, MAX_CRUISE_SPEED_KMH]) {
      const jet = createParkedJet(20.0, 78.0, 0, 'base-1'); // Due North
      takeOffJet(jet);
      setJetThrottleSpeed(jet, targetSpeed);
      expect(jet.throttleSpeedKmh).toBe(targetSpeed);

      // Let smooth speed-lerp reach steady-state targetSpeed first (2 seconds)
      for (let i = 0; i < 40; i++) {
        stepJet(jet, 0, 0.05, false);
      }
      expect(jet.speedKmh).toBeCloseTo(targetSpeed, 0);

      const startLat = jet.lat;
      const startLng = jet.lng;

      // Simulate exactly 36 seconds at steady-state speed (0.01 hours -> targetSpeed * 0.01 km)
      const totalSec = 36;
      const dt = 0.05;
      const steps = Math.round(totalSec / dt);
      for (let i = 0; i < steps; i++) {
        stepJet(jet, 0, dt, false);
      }

      const expectedKm = targetSpeed * (totalSec / 3600);
      const { distanceKm, bearingDeg } = bearingAndDistanceKm(startLat, startLng, jet.lat, jet.lng);
      expect(distanceKm).toBeCloseTo(expectedKm, 2);
      expect(bearingDeg).toBeCloseTo(0, 1);
      expect(jet.speedKmh).toBeCloseTo(targetSpeed, 0);
    }
  });

  it('clamps throttle strictly within [1000, 8000] km/h and scales turn rate accurately', () => {
    const jet = createParkedJet(0, 0, 0, null);
    takeOffJet(jet);
    expect(MAX_CRUISE_SPEED_KMH).toBe(8000);
    expect(BOOST_BONUS_KMH).toBe(4000);

    setJetThrottleSpeed(jet, 50);
    expect(jet.throttleSpeedKmh).toBe(MIN_CRUISE_SPEED_KMH);
    expect(getJetTurnRate(jet)).toBeCloseTo(CRUISE_TURN_RATE_DEG_PER_SEC, 5);

    setJetThrottleSpeed(jet, 99999);
    expect(jet.throttleSpeedKmh).toBe(MAX_CRUISE_SPEED_KMH);
    expect(getJetTurnRate(jet)).toBeCloseTo(MAX_CRUISE_TURN_RATE_DEG_PER_SEC, 5);
  });

  it('Hold-to-Boost adds +4000 km/h (up to 12,000 km/h), recharges when released early, and only enters cooldown on full 15s drain', () => {
    const jet = createParkedJet(10, 10, 90, null);
    takeOffJet(jet);
    setJetThrottleSpeed(jet, 8000);

    // Hold boost for 5s (partial drain) -> should boost at 12,000 km/h and NOT enter cooldown on release
    for (let i = 0; i < 100; i++) {
      stepJet(jet, 0, 0.05, true);
    }
    expect(jet.boostPhase).toBe('boosting');
    expect(jet.speedKmh).toBe(12000);
    expect(jet.speedKmh).toBe(MAX_CRUISE_SPEED_KMH + BOOST_BONUS_KMH);
    expect(getJetTurnRate(jet)).toBe(BOOST_TURN_RATE_DEG_PER_SEC);
    expect(jet.boostFuelSec).toBeCloseTo(BOOST_DURATION_SEC - 5, 1);

    // Release boost for 4s -> must recharge back to full 15s without cooldown
    for (let i = 0; i < 80; i++) {
      stepJet(jet, 0, 0.05, false);
    }
    expect(jet.boostPhase).toBe('ready');
    expect(jet.boostFuelSec).toBeCloseTo(BOOST_DURATION_SEC, 1);
    expect(jet.speedKmh).toBe(MAX_CRUISE_SPEED_KMH);

    // Now drain the entire 15s fuel tank continuously
    for (let i = 0; i < 305; i++) {
      stepJet(jet, 0, 0.05, true);
    }
    expect(jet.boostPhase).toBe('cooldown');
    expect(getJetTurnRate(jet)).toBe(COOLDOWN_TURN_RATE_DEG_PER_SEC);
    expect(jet.boostTimerSec).toBeGreaterThan(0);
    expect(jet.boostTimerSec).toBeLessThanOrEqual(BOOST_COOLDOWN_SEC);

    // Holding Space during cooldown must NOT re-enter boost, and speed smoothly drops to 600 km/h
    for (let i = 0; i < 40; i++) {
      stepJet(jet, 0, 0.05, true);
    }
    expect(jet.boostPhase).toBe('cooldown');
    expect(jet.speedKmh).toBeCloseTo(COOLDOWN_SPEED_KMH, 0);

    // Finish cooldown (~5s total) -> returns to ready with full fuel and re-accelerates to cruise
    for (let i = 0; i < 90; i++) {
      stepJet(jet, 0, 0.05, false);
    }
    expect(jet.boostPhase).toBe('ready');
    expect(jet.boostFuelSec).toBe(BOOST_DURATION_SEC);
    expect(jet.speedKmh).toBeCloseTo(MAX_CRUISE_SPEED_KMH, 0);
  });

  it('flies to a locked waypoint and holds a stable ~5 km orbit without drifting or NaN', () => {
    const jet = createParkedJet(37.7, -122.4, 0, 'base-1');
    const targetLat = 37.85; // ~16.7 km North
    const targetLng = -122.4;

    setJetWaypoint(jet, targetLat, targetLng, DEFAULT_ORBIT_RADIUS_KM);
    expect(jet.flying).toBe(true);
    expect(jet.waypoint?.phase).toBe('enroute');

    // Simulate 120 seconds of flight
    for (let i = 0; i < 2400; i++) {
      stepJet(jet, 0, 0.05, false);
    }

    expect(Number.isFinite(jet.lat)).toBe(true);
    expect(Number.isFinite(jet.lng)).toBe(true);
    expect(jet.waypoint?.phase).toBe('orbiting');

    // Over the next 30 seconds, jet must remain stably near the 5 km orbit ring (within 3.5..6.8 km)
    for (let i = 0; i < 600; i++) {
      stepJet(jet, 0, 0.05, false);
      const { distanceKm } = bearingAndDistanceKm(jet.lat, jet.lng, targetLat, targetLng);
      expect(distanceKm).toBeGreaterThan(3.5);
      expect(distanceKm).toBeLessThan(6.8);
    }
  });

  it('steers directly toward landing target center and resets all flight state cleanly on touchdown', () => {
    const jet = createParkedJet(37.7, -122.4, 180, 'base-1');
    takeOffJet(jet);
    setJetLandingTarget(jet, 'base-2', 37.8, -122.4);
    expect(jet.waypoint?.phase).toBe('landing');
    expect(jet.landingTargetTerritoryId).toBe('base-2');

    // Fly toward landing center for 60s
    for (let i = 0; i < 1200; i++) {
      stepJet(jet, 0, 0.05, false);
      const { distanceKm } = bearingAndDistanceKm(jet.lat, jet.lng, 37.8, -122.4);
      if (distanceKm <= 0.35) break;
    }
    const finalDist = bearingAndDistanceKm(jet.lat, jet.lng, 37.8, -122.4).distanceKm;
    expect(finalDist).toBeLessThanOrEqual(0.35);

    landJetAtTerritory(jet, 'base-2', false);
    expect(jet.flying).toBe(false);
    expect(jet.speedKmh).toBe(0);
    expect(jet.landedTerritoryId).toBe('base-2');
    expect(jet.landingTargetTerritoryId).toBeNull();
    expect(jet.waypoint).toBeNull();
    expect(jet.pitStopTimerSec).toBeNull(); // Pit-stop timer removed
    expect(jet.trail).toHaveLength(0);
  });

  it('wraps longitude cleanly across the ±180° antimeridian and clamps latitude at poles', () => {
    const jet = createParkedJet(0, 179.95, 90, null); // Flying due East across 180°
    takeOffJet(jet);
    setJetThrottleSpeed(jet, 3000);
    for (let i = 0; i < 400; i++) {
      stepJet(jet, 0, 0.05, false);
    }
    expect(jet.lng).toBeLessThan(0);
    expect(jet.lng).toBeGreaterThan(-180);

    const polarJet = createParkedJet(84.45, 0, 0, null);
    takeOffJet(polarJet);
    for (let i = 0; i < 200; i++) {
      stepJet(polarJet, 0, 0.05, false);
    }
    expect(polarJet.lat).toBeLessThanOrEqual(84.5);
    expect(Number.isFinite(polarJet.lng)).toBe(true);
  });

  it('cycles fleet jet IDs cleanly for Shift+S across empty, single, multi-jet, and stale-ID cases', () => {
    expect(cycleFleetJetId([], null)).toBeNull();
    expect(cycleFleetJetId([], 'j1')).toBeNull();
    expect(cycleFleetJetId(['j1'], 'j1')).toBe('j1');
    expect(cycleFleetJetId(['j1'], null)).toBe('j1');

    const fleet = ['j1', 'j2', 'j3'];
    expect(cycleFleetJetId(fleet, 'j1')).toBe('j2');
    expect(cycleFleetJetId(fleet, 'j2')).toBe('j3');
    expect(cycleFleetJetId(fleet, 'j3')).toBe('j1');
    // Stale or destroyed main ID recovers cleanly to the first surviving jet
    expect(cycleFleetJetId(fleet, 'destroyed-jet')).toBe('j1');
    expect(cycleFleetJetId(fleet, null)).toBe('j1');
  });

  it('computes bounded damped afterburner ignition surge, kick, and expanding shockwave ring', () => {
    for (const invalid of [0, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const fx = computeAfterburnerIgnitionEffect(invalid);
      expect(fx.active).toBe(false);
      expect(fx.forwardSurgePx).toBe(0);
      expect(fx.cameraKickPx).toBe(0);
      expect(fx.flashAlpha).toBe(0);
    }

    // Early peak inside the ~140 ms kick window
    const peakRem = AFTERBURNER_IGNITION_DURATION_SEC - AFTERBURNER_KICK_DURATION_SEC * 0.35;
    const peak = computeAfterburnerIgnitionEffect(peakRem);
    expect(peak.active).toBe(true);
    expect(peak.forwardSurgePx).toBeGreaterThan(3);
    expect(peak.cameraKickPx).toBeGreaterThan(2);
    expect(peak.flashAlpha).toBeGreaterThan(0.5);
    expect(peak.ringRadiusPx).toBeGreaterThan(6);

    // After the kick window ends, surge & camera kick settle strictly to 0 while exhaust ring keeps expanding & fading
    const lateRem = AFTERBURNER_IGNITION_DURATION_SEC - AFTERBURNER_KICK_DURATION_SEC - 0.08;
    const late = computeAfterburnerIgnitionEffect(lateRem);
    expect(late.active).toBe(true);
    expect(late.forwardSurgePx).toBe(0);
    expect(late.cameraKickPx).toBe(0);
    expect(late.ringRadiusPx).toBeGreaterThan(peak.ringRadiusPx);
    expect(late.ringOffsetPx).toBeGreaterThan(peak.ringOffsetPx);
    expect(late.flashAlpha).toBeLessThan(peak.flashAlpha);
    expect(late.flashAlpha).toBeGreaterThan(0);
  });

  it('distance-gates contrail points, caps at MAX_TRAIL_POINTS, and recycles point objects at cap', () => {
    const trail: Array<{ lat: number; lng: number }> = [];
    appendTrailPoint(trail, 37.0, -122.0);
    expect(trail).toHaveLength(1);

    // Sub-55m micro-steps must be skipped so high-FPS loops never stack redundant vertices
    appendTrailPoint(trail, 37.0001, -122.0001);
    expect(trail).toHaveLength(1);

    // Fill strictly to MAX_TRAIL_POINTS (48)
    for (let i = 1; i < MAX_TRAIL_POINTS; i++) {
      appendTrailPoint(trail, 37.0 + i * 0.002, -122.0);
    }
    expect(trail).toHaveLength(MAX_TRAIL_POINTS);

    // Next append must recycle the oldest object reference in place (zero heap churn)
    const oldestRef = trail[0];
    appendTrailPoint(trail, 38.5, -121.5);
    expect(trail).toHaveLength(MAX_TRAIL_POINTS);
    expect(trail[trail.length - 1]).toBe(oldestRef);
    expect(trail[trail.length - 1].lat).toBe(38.5);
    expect(trail[trail.length - 1].lng).toBe(-121.5);
  });
});
