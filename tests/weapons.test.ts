import { describe, expect, it } from 'vitest';
import { createParkedJet, setJetThrottleSpeed, stepJet, takeOffJet } from '../src/flightModel';
import {
  BULLET_FIRE_INTERVAL_SEC,
  BULLET_MAX_AMMO,
  BULLET_MAX_RANGE_KM,
  BULLET_MIN_SPEED_KMH,
  BULLET_REFILL_AMOUNT,
  BULLET_REFILL_INTERVAL_SEC,
  createGunState,
  stepGun,
} from '../src/weapons';

describe('weapons — strict ammo, fire-rate, and tangent bullet physics', () => {
  it('refuses to fire when parked and fires strictly along jet heading when airborne', () => {
    const gun = createGunState();
    const jet = createParkedJet(37.77, -122.42, 60, 'base-1');

    // Parked jet cannot fire
    expect(stepGun(gun, jet, true, 0.05)).toBeNull();
    expect(gun.ammo).toBe(BULLET_MAX_AMMO);
    expect(gun.bullets).toHaveLength(0);

    takeOffJet(jet);
    const b1 = stepGun(gun, jet, true, 0.05);
    expect(b1).not.toBeNull();
    expect(b1!.headingDeg).toBe(60);
    expect(b1!.speedKmh).toBe(Math.max(BULLET_MIN_SPEED_KMH, jet.speedKmh + 8000));
    expect(gun.ammo).toBe(BULLET_MAX_AMMO - 1);

    // Fire-rate gate: next tick within BULLET_FIRE_INTERVAL_SEC must NOT fire
    expect(stepGun(gun, jet, true, 0.05)).toBeNull();
    expect(gun.ammo).toBe(BULLET_MAX_AMMO - 1);

    // After fire interval elapses, next shot succeeds
    stepGun(gun, jet, false, BULLET_FIRE_INTERVAL_SEC);
    const b2 = stepGun(gun, jet, true, 0.05);
    expect(b2).not.toBeNull();
    expect(gun.ammo).toBe(BULLET_MAX_AMMO - 2);
  });

  it('keeps fired bullets on their original tangent heading even after the jet turns, and expires at 16 km', () => {
    const gun = createGunState();
    const jet = createParkedJet(25.0, 55.0, 90, null);
    takeOffJet(jet);
    setJetThrottleSpeed(jet, 2000);
    for (let i = 0; i < 40; i++) {
      stepJet(jet, 0, 0.05, false);
    }
    expect(jet.speedKmh).toBeCloseTo(2000, 0);

    const b = stepGun(gun, jet, true, 0.05)!;
    expect(b).not.toBeNull();
    expect(b.headingDeg).toBe(90);
    expect(b.speedKmh).toBeCloseTo(14000, 0);

    // Turn jet sharply away while bullet continues straight East
    for (let i = 0; i < 20; i++) {
      stepJet(jet, -1, 0.05, false);
      stepGun(gun, jet, false, 0.05);
    }
    expect(jet.headingDeg).not.toBeCloseTo(90, 0);
    expect(b.headingDeg).toBe(90);

    // At 14,000 km/h (3.89 km/s), 16 km takes ~4.11s; after 2s (~7.8 km) bullet must still be active
    for (let i = 0; i < 20; i++) {
      stepGun(gun, jet, false, 0.05);
    }
    expect(BULLET_MAX_RANGE_KM).toBe(16);
    expect(b.traveledKm).toBeGreaterThan(6.5);
    expect(b.traveledKm).toBeLessThan(BULLET_MAX_RANGE_KM);
    expect(gun.bullets).toHaveLength(1);

    // Step until bullet crosses 16 km max range
    for (let i = 0; i < 60; i++) {
      stepGun(gun, jet, false, 0.05);
    }
    expect(b.traveledKm).toBeGreaterThanOrEqual(BULLET_MAX_RANGE_KM);
    expect(gun.bullets).toHaveLength(0);
  });

  it('blocks firing at 0 ammo and refills exactly +10 rounds every 10s up to 40 max', () => {
    const gun = createGunState();
    const jet = createParkedJet(0, 0, 0, null);
    takeOffJet(jet);

    // Drain all 40 rounds
    let fired = 0;
    for (let i = 0; i < 200; i++) {
      const b = stepGun(gun, jet, true, 0.05);
      if (b) fired++;
      if (gun.ammo === 0) break;
    }
    expect(fired).toBe(BULLET_MAX_AMMO);
    expect(gun.ammo).toBe(0);

    // Cannot fire at 0 ammo
    stepGun(gun, jet, false, 0.2);
    expect(stepGun(gun, jet, true, 0.05)).toBeNull();

    // Advance 10 full seconds -> must refill +10 rounds (and only +10)
    const stepsFor10s = Math.round(BULLET_REFILL_INTERVAL_SEC / 0.05);
    for (let i = 0; i < stepsFor10s; i++) {
      stepGun(gun, jet, false, 0.05);
    }
    expect(gun.ammo).toBe(BULLET_REFILL_AMOUNT);

    // Advance 40 more seconds -> caps strictly at 40 and clears refill timer
    for (let i = 0; i < stepsFor10s * 4; i++) {
      stepGun(gun, jet, false, 0.05);
    }
    expect(gun.ammo).toBe(BULLET_MAX_AMMO);
    expect(gun.refillTimerSec).toBe(0);
  });
});
