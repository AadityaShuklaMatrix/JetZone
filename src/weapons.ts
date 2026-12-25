import { JetState } from './flightModel';
import { ACTIVE_GAME_CONFIG, DEFAULT_GAME_CONFIG } from './gameConfig';

export interface Bullet {
  id: number;
  lat: number;
  lng: number;
  prevLat: number;
  prevLng: number;
  /** Fixed tangent heading at firing instant (0 = N, 90 = E) */
  headingDeg: number;
  speedKmh: number;
  traveledKm: number;
  maxRangeKm: number;
  isRemote?: boolean;
}

export interface GunState {
  ammo: number;
  maxAmmo: number;
  fireCooldownSec: number;
  /** Counts down to next +10 refill when ammo < maxAmmo (0 when full) */
  refillTimerSec: number;
  muzzleFlashSec: number;
  bullets: Bullet[];
}

// Backward-compatible exported defaults (live runtime values come from ACTIVE_GAME_CONFIG / src/gameConfig.ts)
export const BULLET_MAX_AMMO = DEFAULT_GAME_CONFIG.weapons.bulletMaxAmmo;
export const BULLET_REFILL_AMOUNT = DEFAULT_GAME_CONFIG.weapons.bulletRefillAmount;
export const BULLET_REFILL_INTERVAL_SEC = DEFAULT_GAME_CONFIG.weapons.bulletRefillIntervalSec;
export const BULLET_FIRE_INTERVAL_SEC = DEFAULT_GAME_CONFIG.weapons.bulletFireIntervalSec;
export const BULLET_MAX_RANGE_KM = DEFAULT_GAME_CONFIG.weapons.bulletMaxRangeKm;
export const BULLET_MIN_SPEED_KMH = DEFAULT_GAME_CONFIG.weapons.bulletMinSpeedKmh;

const METERS_PER_DEG_LAT = 111_320;
let nextBulletId = 1;

export function createGunState(): GunState {
  const maxAmmo = ACTIVE_GAME_CONFIG.weapons.bulletMaxAmmo;
  return {
    ammo: maxAmmo,
    maxAmmo,
    fireCooldownSec: 0,
    refillTimerSec: 0,
    muzzleFlashSec: 0,
    bullets: [],
  };
}

export function advanceCoords(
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

export function stepBullets(bullets: Bullet[], dtSec: number): void {
  const dt = Math.min(0.05, Math.max(0, dtSec));
  if (dt === 0) return;

  for (let i = bullets.length - 1; i >= 0; i--) {
    const b = bullets[i];
    const stepMeters = ((b.speedKmh * 1000) / 3600) * dt;
    b.prevLat = b.lat;
    b.prevLng = b.lng;
    const next = advanceCoords(b.lat, b.lng, b.headingDeg, stepMeters);
    b.lat = next.lat;
    b.lng = next.lng;
    b.traveledKm += stepMeters / 1000;

    if (b.traveledKm >= b.maxRangeKm) {
      bullets.splice(i, 1);
    }
  }
}

export function createRemoteBullet(
  lat: number,
  lng: number,
  headingDeg: number,
  speedKmh: number
): Bullet {
  return {
    id: nextBulletId++,
    lat,
    lng,
    prevLat: lat,
    prevLng: lng,
    headingDeg,
    speedKmh,
    traveledKm: 0,
    maxRangeKm: ACTIVE_GAME_CONFIG.weapons.bulletMaxRangeKm,
    isRemote: true,
  };
}

/**
 * Advances active bullets, handles timed ammo refills, and fires new rounds
 * strictly along the jet's current heading tangent while triggerHeld is true.
 * Returns the newly fired Bullet when a shot is spawned, or null otherwise.
 */
export function stepGun(
  gun: GunState,
  jet: JetState | null,
  triggerHeld: boolean,
  dtSec: number
): Bullet | null {
  const dt = Math.min(0.05, Math.max(0, dtSec));
  if (dt === 0) return null;

  // 1. Advance existing bullets in straight lines and expire beyond max range
  stepBullets(gun.bullets, dt);

  // 2. Cooldowns & muzzle flash decay
  gun.fireCooldownSec = Math.max(0, gun.fireCooldownSec - dt);
  gun.muzzleFlashSec = Math.max(0, gun.muzzleFlashSec - dt);

  const w = ACTIVE_GAME_CONFIG.weapons;
  gun.maxAmmo = w.bulletMaxAmmo;
  if (gun.ammo > gun.maxAmmo) {
    gun.ammo = gun.maxAmmo;
  }

  // 3. Timed ammo refill whenever below max
  if (gun.ammo < gun.maxAmmo) {
    if (gun.refillTimerSec <= 0) {
      gun.refillTimerSec = w.bulletRefillIntervalSec;
    } else {
      gun.refillTimerSec -= dt;
      if (gun.refillTimerSec <= 0) {
        gun.ammo = Math.min(gun.maxAmmo, gun.ammo + w.bulletRefillAmount);
        gun.refillTimerSec = gun.ammo < gun.maxAmmo ? w.bulletRefillIntervalSec : 0;
      }
    }
  } else {
    gun.refillTimerSec = 0;
  }

  // 4. Fire along jet's current heading tangent when airborne
  if (jet && jet.flying && triggerHeld && gun.fireCooldownSec <= 0 && gun.ammo > 0) {
    const nose = advanceCoords(jet.lat, jet.lng, jet.headingDeg, 120);
    const speedKmh = Math.max(
      w.bulletMinSpeedKmh,
      jet.speedKmh + w.bulletMuzzleVelocityBonusKmh
    );
    const bullet: Bullet = {
      id: nextBulletId++,
      lat: nose.lat,
      lng: nose.lng,
      prevLat: jet.lat,
      prevLng: jet.lng,
      headingDeg: jet.headingDeg,
      speedKmh,
      traveledKm: 0,
      maxRangeKm: w.bulletMaxRangeKm,
      isRemote: false,
    };
    gun.bullets.push(bullet);

    gun.ammo -= 1;
    if (gun.refillTimerSec <= 0) {
      gun.refillTimerSec = w.bulletRefillIntervalSec;
    }
    gun.fireCooldownSec = w.bulletFireIntervalSec;
    gun.muzzleFlashSec = 0.06;
    return bullet;
  }

  return null;
}
