export interface FallbackRegion {
  name: string;
  lat: number;
  lng: number;
}

export const FALLBACK_REGIONS: readonly FallbackRegion[] = [
  { name: 'South Asia (New Delhi)', lat: 28.6139, lng: 77.209 },
  { name: 'North America (Denver)', lat: 39.7392, lng: -104.9903 },
  { name: 'Europe (Munich)', lat: 48.1351, lng: 11.582 },
  { name: 'East Asia (Tokyo)', lat: 35.6762, lng: 139.6503 },
  { name: 'South America (Sao Paulo)', lat: -23.5505, lng: -46.6333 },
  { name: 'Oceania (Sydney)', lat: -33.8688, lng: 151.2093 },
] as const;

export const GAME_CONFIG = {
  // Earth grid
  SQUARE_SIZE_KM: 5.0,
  KM_PER_DEG_LAT: 111.32,
  EARTH_CIRCUMFERENCE_KM: 40075.017,
  MAX_ABS_LAT: 85.0,

  // Flight speed & boost (s = 5.0s)
  CRUISE_SPEED_KMH: 1000,
  BOOST_SPEED_KMH: 1800,
  OVERHEAT_SPEED_KMH: 500,
  BOOST_DURATION_SEC: 5.0,
  OVERHEAT_DURATION_SEC: 5.0,
  BOOST_RECHARGE_RATE_PER_SEC: 0.16, // 16%/s when released early or after overheat

  // Turn rates (deg/s)
  TURN_RATE_CRUISE_DEG_SEC: 75,
  TURN_RATE_BOOST_DEG_SEC: 42,
  TURN_RATE_OVERHEAT_DEG_SEC: 95,
  LOITER_RADIUS_KM: 1.5,

  // Health & repair
  MAX_HP: 100,
  HITBOX_RADIUS_KM: 0.06, // 60 m
  REPAIR_HP_PER_SEC: 10, // 10 s full repair when landed

  // Bullets
  BULLET_MAX_AMMO: 40,
  BULLET_REFILL_COUNT: 10,
  BULLET_REFILL_INTERVAL_MS: 10_000,
  BULLET_DAMAGE: 5,
  BULLET_RANGE_KM: 4.0,
  BULLET_SPEED_KMH: 3000,
  BULLET_COOLDOWN_MS: 120,

  // Missiles
  MISSILE_MAX_AMMO: 4,
  MISSILE_REFILL_COUNT: 1,
  MISSILE_REFILL_INTERVAL_MS: 20_000,
  MISSILE_DAMAGE: 35,
  MISSILE_RANGE_KM: 15.0,
  MISSILE_SPEED_KMH: 2200,
  MISSILE_COOLDOWN_MS: 1000,
  MISSILE_CONE_HALF_ANGLE_DEG: 15,
  MISSILE_TURN_RATE_DEG_SEC: 48,

  // Active combat & engagement detection
  COMBAT_DURATION_MS: 30_000,
  ENGAGEMENT_CONE_HALF_ANGLE_DEG: 25,

  // Radar & fog of war
  JET_RADAR_RADIUS_KM: 25.0,
  BASE_RADAR_RADIUS_KM: 10.0,

  // Fleet, pit-stop & respawn
  PIT_STOP_MAX_MS: 600_000, // 10 minutes
  WIPEOUT_RESPAWN_MS: 20_000,
  AUTOPILOT_ENGAGE_RANGE_KM: 15.0,
  AUTOPILOT_HEADING_DRIFT_DEG: 6.0,
  AUTOPILOT_WINGMAN_OFFSET_KM: 1.5,

  // Radio Comms
  COMMS_MAX_RANGE_KM: 30.0,
  COMMS_HANGUP_ARMING_MS: 3_000,

  // Networking & loops
  DISCONNECT_GRACE_MS: 3_000,
  SERVER_TICK_MS: 100, // 10 Hz
  AUTOPILOT_TICK_MS: 500, // 2 Hz
  CLIENT_RECONCILE_MS: 200,
  CHECKPOINT_INTERVAL_MS: 10_000,
  KINEMATIC_SUBSTEP_MS: 50,

  // Auth
  CALLSIGN_MIN_LEN: 3,
  CALLSIGN_MAX_LEN: 16,

  FALLBACK_REGIONS,
} as const;
