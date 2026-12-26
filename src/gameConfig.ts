/**
 * JetZone — Client-Safe Game Configuration
 *
 * Contains ONLY the gameplay values the browser needs to draw the HUD, run smooth
 * 60 FPS flight physics, and predict cannon shots.
 *
 * Server-only secrets and authoritative tuning (bot AI, spawn timers, bullet damage,
 * oriented hitboxes, WS rate limits, anti-cheat margins, grace periods) live exclusively
 * in `server/serverGameConfig.ts` and are NEVER bundled into the browser or sent over WebSockets.
 *
 * PERFORMANCE (100,000-CONCURRENT-PLAYER RULE):
 *   Hot 60 FPS loops read plain properties off ACTIVE_GAME_CONFIG in O(1) with zero allocations.
 */

export interface FlightConfig {
  /** Minimum cruise throttle speed (km/h) and default launch speed */
  minCruiseSpeedKmh: number;
  /** Maximum cruise throttle speed (km/h) */
  maxCruiseSpeedKmh: number;
  /** Extra speed added while holding SPACE boost (km/h) */
  boostBonusKmh: number;
  /** Slowed speed during boost overheat cooldown (km/h) */
  cooldownSpeedKmh: number;
  /** Total continuous boost fuel duration (seconds) */
  boostDurationSec: number;
  /** Boost fuel recharged per second when released early */
  boostRechargeRate: number;
  /** Overheat cooldown duration if boost fuel hits 0 (seconds) */
  boostCooldownSec: number;
  /** Default waypoint orbit circle radius (km) */
  defaultOrbitRadiusKm: number;
  /** Turn rate at minimum cruise speed (deg/sec) */
  cruiseTurnRateDegPerSec: number;
  /** Turn rate at maximum cruise speed (deg/sec) */
  maxCruiseTurnRateDegPerSec: number;
  /** Turn rate while boosting (deg/sec) */
  boostTurnRateDegPerSec: number;
  /** Turn rate during boost cooldown (deg/sec) */
  cooldownTurnRateDegPerSec: number;
  /** Afterburner ignition flash total duration (seconds) */
  afterburnerIgnitionDurationSec: number;
  /** Afterburner punchy forward/camera kick duration (seconds) */
  afterburnerKickDurationSec: number;
}

export interface ClientWeaponsConfig {
  /** Maximum cannon bullet travel distance before expiring (km) */
  bulletMaxRangeKm: number;
  /** Minimum cannon bullet ground speed (km/h) */
  bulletMinSpeedKmh: number;
  /** Extra muzzle velocity added on top of firing jet's current speed (km/h) */
  bulletMuzzleVelocityBonusKmh: number;
  /** Maximum cannon magazine capacity */
  bulletMaxAmmo: number;
  /** Rounds restored on each timed ammo refill */
  bulletRefillAmount: number;
  /** Seconds between automatic ammo refills when below maxAmmo */
  bulletRefillIntervalSec: number;
  /** Minimum client fire interval between shots (seconds) */
  bulletFireIntervalSec: number;
}

export interface ClientFleetConfig {
  /** Default maximum HP for every player jet */
  defaultMaxHp: number;
  /** HP repaired per second while parked on an owned base */
  baseRepairHpPerSec: number;
  /** Non-home territory pit-stop timer (seconds) */
  pitStopDurationSec: number;
  /** Seconds before a wiped-out player respawns */
  wipeoutRespawnDelaySec: number;
  /** Maximum jets one player can own at once */
  maxOwnedJets: number;
}

export interface ClientMapConfig {
  /** Default map scale bar target when flying (km) */
  defaultFlightScaleKm: number;
  /** Fill opacity for the player's own hex territories (0..1) */
  homeTerritoryFillOpacity: number;
  /** Fill opacity for remote players' hex territories (0..1) */
  remoteTerritoryFillOpacity: number;
  /** World-reset-only: flat-top hex circumradius in Web Mercator meters (do not change mid-season) */
  hexRadiusMercM: number;
  /** Feature flag: enable Esri World Imagery satellite basemap toggle */
  enableSatelliteMapFeature: boolean;
}

export interface ClientGameConfig {
  flight: FlightConfig;
  weapons: ClientWeaponsConfig;
  fleet: ClientFleetConfig;
  map: ClientMapConfig;
}

export type PartialClientGameConfig = {
  [K in keyof ClientGameConfig]?: Partial<ClientGameConfig[K]>;
};

export const DEFAULT_GAME_CONFIG: Readonly<ClientGameConfig> = {
  flight: {
    minCruiseSpeedKmh: 1000,
    maxCruiseSpeedKmh: 8000,
    boostBonusKmh: 4000,
    cooldownSpeedKmh: 600,
    boostDurationSec: 15,
    boostRechargeRate: 2.5,
    boostCooldownSec: 5,
    defaultOrbitRadiusKm: 5,
    cruiseTurnRateDegPerSec: 75,
    maxCruiseTurnRateDegPerSec: 50,
    boostTurnRateDegPerSec: 42,
    cooldownTurnRateDegPerSec: 95,
    afterburnerIgnitionDurationSec: 0.36,
    afterburnerKickDurationSec: 0.14,
  },
  weapons: {
    bulletMaxRangeKm: 16,
    bulletMinSpeedKmh: 14000,
    bulletMuzzleVelocityBonusKmh: 8000,
    bulletMaxAmmo: 40,
    bulletRefillAmount: 10,
    bulletRefillIntervalSec: 10,
    bulletFireIntervalSec: 0.12,
  },
  fleet: {
    defaultMaxHp: 100,
    baseRepairHpPerSec: 10,
    pitStopDurationSec: 600,
    wipeoutRespawnDelaySec: 15,
    maxOwnedJets: 6,
  },
  map: {
    defaultFlightScaleKm: 3,
    homeTerritoryFillOpacity: 0.11,
    remoteTerritoryFillOpacity: 0.1,
    hexRadiusMercM: 3500,
    enableSatelliteMapFeature: false,
  },
};

export function cloneClientGameConfig(
  source: Readonly<ClientGameConfig> = DEFAULT_GAME_CONFIG
): ClientGameConfig {
  return {
    flight: { ...source.flight },
    weapons: { ...source.weapons },
    fleet: { ...source.fleet },
    map: { ...source.map },
  };
}

export function pickConfigNum(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  if (raw < min || raw > max) return fallback;
  return raw;
}

export function pickConfigBool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === 'boolean' ? raw : fallback;
}

/**
 * Safely merges a partial client config onto DEFAULT_GAME_CONFIG, rejecting invalid
 * or out-of-range values and enforcing cross-field invariants.
 */
export function resolveClientGameConfig(
  overrides?: PartialClientGameConfig | null
): ClientGameConfig {
  const cfg = cloneClientGameConfig(DEFAULT_GAME_CONFIG);
  if (!overrides || typeof overrides !== 'object') {
    return cfg;
  }

  if (overrides.flight && typeof overrides.flight === 'object') {
    const f = overrides.flight;
    cfg.flight.minCruiseSpeedKmh = pickConfigNum(f.minCruiseSpeedKmh, cfg.flight.minCruiseSpeedKmh, 100, 50_000);
    cfg.flight.maxCruiseSpeedKmh = pickConfigNum(f.maxCruiseSpeedKmh, cfg.flight.maxCruiseSpeedKmh, 100, 100_000);
    if (cfg.flight.maxCruiseSpeedKmh < cfg.flight.minCruiseSpeedKmh) {
      cfg.flight.maxCruiseSpeedKmh = cfg.flight.minCruiseSpeedKmh;
    }
    cfg.flight.boostBonusKmh = pickConfigNum(f.boostBonusKmh, cfg.flight.boostBonusKmh, 0, 100_000);
    cfg.flight.cooldownSpeedKmh = pickConfigNum(f.cooldownSpeedKmh, cfg.flight.cooldownSpeedKmh, 50, 50_000);
    cfg.flight.boostDurationSec = pickConfigNum(f.boostDurationSec, cfg.flight.boostDurationSec, 1, 300);
    cfg.flight.boostRechargeRate = pickConfigNum(f.boostRechargeRate, cfg.flight.boostRechargeRate, 0.1, 100);
    cfg.flight.boostCooldownSec = pickConfigNum(f.boostCooldownSec, cfg.flight.boostCooldownSec, 0.5, 120);
    cfg.flight.defaultOrbitRadiusKm = pickConfigNum(f.defaultOrbitRadiusKm, cfg.flight.defaultOrbitRadiusKm, 1, 100);
    cfg.flight.cruiseTurnRateDegPerSec = pickConfigNum(f.cruiseTurnRateDegPerSec, cfg.flight.cruiseTurnRateDegPerSec, 10, 360);
    cfg.flight.maxCruiseTurnRateDegPerSec = pickConfigNum(f.maxCruiseTurnRateDegPerSec, cfg.flight.maxCruiseTurnRateDegPerSec, 10, 360);
    cfg.flight.boostTurnRateDegPerSec = pickConfigNum(f.boostTurnRateDegPerSec, cfg.flight.boostTurnRateDegPerSec, 10, 360);
    cfg.flight.cooldownTurnRateDegPerSec = pickConfigNum(f.cooldownTurnRateDegPerSec, cfg.flight.cooldownTurnRateDegPerSec, 10, 360);
    cfg.flight.afterburnerIgnitionDurationSec = pickConfigNum(f.afterburnerIgnitionDurationSec, cfg.flight.afterburnerIgnitionDurationSec, 0.05, 3);
    cfg.flight.afterburnerKickDurationSec = pickConfigNum(f.afterburnerKickDurationSec, cfg.flight.afterburnerKickDurationSec, 0.02, 2);
  }

  if (overrides.weapons && typeof overrides.weapons === 'object') {
    const w = overrides.weapons;
    cfg.weapons.bulletMaxRangeKm = pickConfigNum(w.bulletMaxRangeKm, cfg.weapons.bulletMaxRangeKm, 1, 200);
    cfg.weapons.bulletMinSpeedKmh = pickConfigNum(w.bulletMinSpeedKmh, cfg.weapons.bulletMinSpeedKmh, 200, 100_000);
    cfg.weapons.bulletMuzzleVelocityBonusKmh = pickConfigNum(w.bulletMuzzleVelocityBonusKmh, cfg.weapons.bulletMuzzleVelocityBonusKmh, 0, 50_000);
    cfg.weapons.bulletMaxAmmo = Math.round(pickConfigNum(w.bulletMaxAmmo, cfg.weapons.bulletMaxAmmo, 1, 1000));
    cfg.weapons.bulletRefillAmount = Math.round(pickConfigNum(w.bulletRefillAmount, cfg.weapons.bulletRefillAmount, 1, 1000));
    cfg.weapons.bulletRefillIntervalSec = pickConfigNum(w.bulletRefillIntervalSec, cfg.weapons.bulletRefillIntervalSec, 0.5, 300);
    cfg.weapons.bulletFireIntervalSec = pickConfigNum(w.bulletFireIntervalSec, cfg.weapons.bulletFireIntervalSec, 0.03, 5);
  }

  if (overrides.fleet && typeof overrides.fleet === 'object') {
    const fl = overrides.fleet;
    cfg.fleet.defaultMaxHp = Math.round(pickConfigNum(fl.defaultMaxHp, cfg.fleet.defaultMaxHp, 10, 10_000));
    cfg.fleet.baseRepairHpPerSec = pickConfigNum(fl.baseRepairHpPerSec, cfg.fleet.baseRepairHpPerSec, 0.5, 1000);
    cfg.fleet.pitStopDurationSec = pickConfigNum(fl.pitStopDurationSec, cfg.fleet.pitStopDurationSec, 10, 86_400);
    cfg.fleet.wipeoutRespawnDelaySec = pickConfigNum(fl.wipeoutRespawnDelaySec, cfg.fleet.wipeoutRespawnDelaySec, 1, 300);
    cfg.fleet.maxOwnedJets = Math.round(pickConfigNum(fl.maxOwnedJets, cfg.fleet.maxOwnedJets, 1, 32));
  }

  if (overrides.map && typeof overrides.map === 'object') {
    const m = overrides.map;
    cfg.map.defaultFlightScaleKm = pickConfigNum(m.defaultFlightScaleKm, cfg.map.defaultFlightScaleKm, 0.5, 100);
    cfg.map.homeTerritoryFillOpacity = pickConfigNum(m.homeTerritoryFillOpacity, cfg.map.homeTerritoryFillOpacity, 0, 1);
    cfg.map.remoteTerritoryFillOpacity = pickConfigNum(m.remoteTerritoryFillOpacity, cfg.map.remoteTerritoryFillOpacity, 0, 1);
    cfg.map.hexRadiusMercM = pickConfigNum(m.hexRadiusMercM, cfg.map.hexRadiusMercM, 500, 50_000);
    cfg.map.enableSatelliteMapFeature = pickConfigBool(m.enableSatelliteMapFeature, cfg.map.enableSatelliteMapFeature);
  }

  return cfg;
}

/**
 * Live mutable runtime config singleton used on the client (updated when WELCOME arrives
 * from the server). Hot 60 FPS loops read plain properties off this object in O(1).
 */
export const ACTIVE_GAME_CONFIG: ClientGameConfig = cloneClientGameConfig(DEFAULT_GAME_CONFIG);

/**
 * Updates ACTIVE_GAME_CONFIG in-place (preserving object identity for fast O(1) reads)
 * from a server-supplied client config snapshot or partial override.
 */
export function applyActiveGameConfig(
  next?: PartialClientGameConfig | ClientGameConfig | null
): ClientGameConfig {
  const resolved = resolveClientGameConfig(next);
  Object.assign(ACTIVE_GAME_CONFIG.flight, resolved.flight);
  Object.assign(ACTIVE_GAME_CONFIG.weapons, resolved.weapons);
  Object.assign(ACTIVE_GAME_CONFIG.fleet, resolved.fleet);
  Object.assign(ACTIVE_GAME_CONFIG.map, resolved.map);
  return ACTIVE_GAME_CONFIG;
}

export function resetActiveGameConfig(): ClientGameConfig {
  return applyActiveGameConfig(DEFAULT_GAME_CONFIG);
}
