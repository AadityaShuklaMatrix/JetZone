/**
 * JetZone — Master Game Configuration (Single Source of Truth)
 *
 * Every tunable gameplay number in JetZone lives in this file.
 *
 * LIVE EDITING IN CLOUDFLARE (ZERO REDEPLOY):
 *   1. Open Cloudflare Dashboard -> Workers & Pages -> jetzone -> Settings -> Variables and Secrets.
 *   2. Add or edit a plaintext variable named `GAME_CONFIG_OVERRIDES` with any partial JSON object, e.g.:
 *      {
 *        "flight": { "maxCruiseSpeedKmh": 10000, "boostBonusKmh": 5000 },
 *        "weapons": { "bulletDamage": 8, "bulletMaxRangeKm": 16 },
 *        "bots": { "firstSpawnDelayMs": 5000, "banditHp": 80 }
 *      }
 *   3. Click "Save and Deploy" (takes ~2 seconds). The server validates and merges your overrides
 *      onto DEFAULT_GAME_CONFIG, auto-scales anti-cheat speed ceilings, and sends the active config
 *      to every player in the WELCOME packet so client physics and server validation stay 100% synced.
 *
 * PERFORMANCE (100,000-CONCURRENT-PLAYER RULE):
 *   Overrides are parsed ONCE on Worker / Durable Object startup. Hot loops (33ms server tick and
 *   60 FPS client frame) read plain in-memory properties in O(1) with zero DB queries or allocations.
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

export interface WeaponsConfig {
  /** HP damage dealt per cannon bullet hit */
  bulletDamage: number;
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
  /** Server anti-cheat minimum fire interval between shots (ms) */
  bulletMinFireIntervalMs: number;
  /** Legacy fallback hit radius (km) */
  jetHitRadiusKm: number;
  /** Oriented aircraft hitbox length along nose-to-tail axis (middle 75% of aircraft, km) */
  jetHitboxLengthKm: number;
  /** Oriented aircraft hitbox width across wingspan axis (middle 75% of aircraft, km) */
  jetHitboxWidthKm: number;
}

export interface FleetAndHealthConfig {
  /** Default maximum HP for every player jet */
  defaultMaxHp: number;
  /** HP repaired per second while parked on an owned base */
  baseRepairHpPerSec: number;
  /** Server repair tick interval (ms) */
  repairTickMs: number;
  /** Non-home territory pit-stop timer (seconds) */
  pitStopDurationSec: number;
  /** Seconds before a wiped-out player respawns */
  wipeoutRespawnDelaySec: number;
  /** Maximum jets one player can own at once */
  maxOwnedJets: number;
  /** Distance from base center at which landing autopilot touches down (km) */
  landingTouchdownRadiusKm: number;
  /** Grace period after disconnect before removing bases & jets (ms) */
  disconnectGraceMs: number;
  /** Offline guest account idle lifetime before automatic cleanup (ms) */
  guestIdleTtlMs: number;
}

export interface BotsConfig {
  /** Global hard cap on simultaneous active enemy bots across the world */
  maxActiveBots: number;
  /** Delay after a lone player comes online before Mission 1 spawns (ms) */
  firstSpawnDelayMs: number;
  /** Minimum random delay before the next bot wave spawns after a kill (ms) */
  respawnMinDelayMs: number;
  /** Maximum random delay before the next bot wave spawns after a kill (ms) */
  respawnMaxDelayMs: number;
  /** Minimum spawn distance from target player/base (km) */
  spawnMinDistKm: number;
  /** Maximum spawn distance from target player/base (km) */
  spawnMaxDistKm: number;
  /** Circle radius a bot orbits at while waiting for a parked player to take off (km) */
  baseOrbitRadiusKm: number;
  /** Distance at which an abandoned bot despawns (km) */
  despawnDistKm: number;
  /** Mission 1 Bandit starting HP */
  banditHp: number;
  /** Mission 1 Bandit flight speed (km/h) */
  banditSpeedKmh: number;
  /** Bot turn rate (deg/sec) */
  turnRateDegPerSec: number;
  /** Maximum range at which a bot opens fire (km) */
  fireRangeKm: number;
  /** Half-angle nose cone within which a bot opens fire (degrees) */
  fireConeDeg: number;
  /** Delay between bot cannon shots (ms) */
  fireIntervalMs: number;
  /** Distance at which a bot breaks off to loop around (km) */
  breakoffDistKm: number;
  /** Duration of a bot break-off turn maneuver (ms) */
  breakoffDurationMs: number;
  /** Time before a bot departs if target vanishes/untracks (ms) */
  parkedDepartMs: number;
  /** Bot position broadcast interval (ms) */
  broadcastMs: number;
}

export interface MapAndTerritoryConfig {
  /** Default map scale bar target when flying (km) */
  defaultFlightScaleKm: number;
  /** Fill opacity for the player's own hex territories (0..1) */
  homeTerritoryFillOpacity: number;
  /** Fill opacity for remote players' hex territories (0..1) */
  remoteTerritoryFillOpacity: number;
  /** Minimum center-to-center distance between separate bases (km) */
  territoryMinSeparationKm: number;
  /** World-reset-only: flat-top hex circumradius in Web Mercator meters (do not change mid-season) */
  hexRadiusMercM: number;
  /** Feature flag: enable Esri World Imagery satellite basemap toggle */
  enableSatelliteMapFeature: boolean;
}

export interface ServerAndSecurityConfig {
  /** Authoritative simulation tick interval (ms) — 33ms = ~30 Hz */
  simTickMs: number;
  /** Extra km/h margin above (maxCruise + boostBonus) allowed by server anti-cheat */
  speedToleranceMarginKmh: number;
  /** Extra km/h margin above (maxCruise + boostBonus + muzzleBonus) for server bullet speed cap */
  bulletSpeedToleranceMarginKmh: number;
  /** Maximum allowed jet turn rate accepted by server anti-cheat (deg/sec) */
  maxTurnRateDegPerSec: number;
  /** Maximum WebSocket frame size accepted before rejection (bytes) */
  maxWsMessageBytes: number;
  /** Per-socket WebSocket rate limiter token burst */
  wsRateBurst: number;
  /** Per-socket WebSocket rate limiter token refill per second */
  wsRateRefillPerSec: number;
  /** Per-socket violations before kicking with code 4008 */
  wsRateMaxViolations: number;
  /** Violation penalty weight for malformed JSON or oversized frames */
  wsMalformedViolationWeight: number;
  /** Offline autopilot broadcast interval (ms) */
  autopilotBroadcastMs: number;
  /** Offline autopilot persistence interval (ms) */
  autopilotPersistMs: number;
}

export interface GameConfig {
  flight: FlightConfig;
  weapons: WeaponsConfig;
  fleet: FleetAndHealthConfig;
  bots: BotsConfig;
  map: MapAndTerritoryConfig;
  server: ServerAndSecurityConfig;
}

export type PartialGameConfig = {
  [K in keyof GameConfig]?: Partial<GameConfig[K]>;
};

export interface DerivedServerLimits {
  maxJetSpeedKmh: number;
  bulletMaxSpeedKmh: number;
  repairHpPerTick: number;
  bulletRefillIntervalMs: number;
}

export const DEFAULT_GAME_CONFIG: Readonly<GameConfig> = {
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
    bulletDamage: 5,
    bulletMaxRangeKm: 12,
    bulletMinSpeedKmh: 3000,
    bulletMuzzleVelocityBonusKmh: 2200,
    bulletMaxAmmo: 40,
    bulletRefillAmount: 10,
    bulletRefillIntervalSec: 10,
    bulletFireIntervalSec: 0.12,
    bulletMinFireIntervalMs: 80,
    jetHitRadiusKm: 0.63,
    jetHitboxLengthKm: 1.26,
    jetHitboxWidthKm: 1.2,
  },
  fleet: {
    defaultMaxHp: 100,
    baseRepairHpPerSec: 10,
    repairTickMs: 500,
    pitStopDurationSec: 600,
    wipeoutRespawnDelaySec: 15,
    maxOwnedJets: 6,
    landingTouchdownRadiusKm: 0.35,
    disconnectGraceMs: 60_000,
    guestIdleTtlMs: 30 * 60 * 1000,
  },
  bots: {
    maxActiveBots: 64,
    firstSpawnDelayMs: 7_000,
    respawnMinDelayMs: 45_000,
    respawnMaxDelayMs: 120_000,
    spawnMinDistKm: 18,
    spawnMaxDistKm: 22,
    baseOrbitRadiusKm: 5.5,
    despawnDistKm: 85,
    banditHp: 60,
    banditSpeedKmh: 2400,
    turnRateDegPerSec: 75,
    fireRangeKm: 10,
    fireConeDeg: 14,
    fireIntervalMs: 450,
    breakoffDistKm: 2.5,
    breakoffDurationMs: 3000,
    parkedDepartMs: 25_000,
    broadcastMs: 120,
  },
  map: {
    defaultFlightScaleKm: 3,
    homeTerritoryFillOpacity: 0.11,
    remoteTerritoryFillOpacity: 0.1,
    territoryMinSeparationKm: 6.0,
    hexRadiusMercM: 3500,
    enableSatelliteMapFeature: false,
  },
  server: {
    simTickMs: 33,
    speedToleranceMarginKmh: 200,
    bulletSpeedToleranceMarginKmh: 400,
    maxTurnRateDegPerSec: 150,
    maxWsMessageBytes: 65_536,
    wsRateBurst: 60,
    wsRateRefillPerSec: 40,
    wsRateMaxViolations: 30,
    wsMalformedViolationWeight: 3,
    autopilotBroadcastMs: 250,
    autopilotPersistMs: 2000,
  },
};

export function cloneGameConfig(source: Readonly<GameConfig> = DEFAULT_GAME_CONFIG): GameConfig {
  return {
    flight: { ...source.flight },
    weapons: { ...source.weapons },
    fleet: { ...source.fleet },
    bots: { ...source.bots },
    map: { ...source.map },
    server: { ...source.server },
  };
}

function pickNum(
  raw: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  if (raw < min || raw > max) return fallback;
  return raw;
}

function pickBool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === 'boolean' ? raw : fallback;
}

/**
 * Safely merges a partial config object onto DEFAULT_GAME_CONFIG, clamping/rejecting
 * invalid values and enforcing cross-field invariants so a typo in Cloudflare Dashboard
 * can never break physics, combat, or server stability.
 */
export function resolveGameConfig(overrides?: PartialGameConfig | null): GameConfig {
  const cfg = cloneGameConfig(DEFAULT_GAME_CONFIG);
  if (!overrides || typeof overrides !== 'object') {
    return cfg;
  }

  if (overrides.flight && typeof overrides.flight === 'object') {
    const f = overrides.flight;
    cfg.flight.minCruiseSpeedKmh = pickNum(f.minCruiseSpeedKmh, cfg.flight.minCruiseSpeedKmh, 100, 50_000);
    cfg.flight.maxCruiseSpeedKmh = pickNum(f.maxCruiseSpeedKmh, cfg.flight.maxCruiseSpeedKmh, 100, 100_000);
    if (cfg.flight.maxCruiseSpeedKmh < cfg.flight.minCruiseSpeedKmh) {
      cfg.flight.maxCruiseSpeedKmh = cfg.flight.minCruiseSpeedKmh;
    }
    cfg.flight.boostBonusKmh = pickNum(f.boostBonusKmh, cfg.flight.boostBonusKmh, 0, 100_000);
    cfg.flight.cooldownSpeedKmh = pickNum(f.cooldownSpeedKmh, cfg.flight.cooldownSpeedKmh, 50, 50_000);
    cfg.flight.boostDurationSec = pickNum(f.boostDurationSec, cfg.flight.boostDurationSec, 1, 300);
    cfg.flight.boostRechargeRate = pickNum(f.boostRechargeRate, cfg.flight.boostRechargeRate, 0.1, 100);
    cfg.flight.boostCooldownSec = pickNum(f.boostCooldownSec, cfg.flight.boostCooldownSec, 0.5, 120);
    cfg.flight.defaultOrbitRadiusKm = pickNum(f.defaultOrbitRadiusKm, cfg.flight.defaultOrbitRadiusKm, 1, 100);
    cfg.flight.cruiseTurnRateDegPerSec = pickNum(f.cruiseTurnRateDegPerSec, cfg.flight.cruiseTurnRateDegPerSec, 10, 360);
    cfg.flight.maxCruiseTurnRateDegPerSec = pickNum(f.maxCruiseTurnRateDegPerSec, cfg.flight.maxCruiseTurnRateDegPerSec, 10, 360);
    cfg.flight.boostTurnRateDegPerSec = pickNum(f.boostTurnRateDegPerSec, cfg.flight.boostTurnRateDegPerSec, 10, 360);
    cfg.flight.cooldownTurnRateDegPerSec = pickNum(f.cooldownTurnRateDegPerSec, cfg.flight.cooldownTurnRateDegPerSec, 10, 360);
    cfg.flight.afterburnerIgnitionDurationSec = pickNum(f.afterburnerIgnitionDurationSec, cfg.flight.afterburnerIgnitionDurationSec, 0.05, 3);
    cfg.flight.afterburnerKickDurationSec = pickNum(f.afterburnerKickDurationSec, cfg.flight.afterburnerKickDurationSec, 0.02, 2);
  }

  if (overrides.weapons && typeof overrides.weapons === 'object') {
    const w = overrides.weapons;
    cfg.weapons.bulletDamage = pickNum(w.bulletDamage, cfg.weapons.bulletDamage, 1, 1000);
    cfg.weapons.bulletMaxRangeKm = pickNum(w.bulletMaxRangeKm, cfg.weapons.bulletMaxRangeKm, 1, 200);
    cfg.weapons.bulletMinSpeedKmh = pickNum(w.bulletMinSpeedKmh, cfg.weapons.bulletMinSpeedKmh, 200, 100_000);
    cfg.weapons.bulletMuzzleVelocityBonusKmh = pickNum(w.bulletMuzzleVelocityBonusKmh, cfg.weapons.bulletMuzzleVelocityBonusKmh, 0, 50_000);
    cfg.weapons.bulletMaxAmmo = Math.round(pickNum(w.bulletMaxAmmo, cfg.weapons.bulletMaxAmmo, 1, 1000));
    cfg.weapons.bulletRefillAmount = Math.round(pickNum(w.bulletRefillAmount, cfg.weapons.bulletRefillAmount, 1, 1000));
    cfg.weapons.bulletRefillIntervalSec = pickNum(w.bulletRefillIntervalSec, cfg.weapons.bulletRefillIntervalSec, 0.5, 300);
    cfg.weapons.bulletFireIntervalSec = pickNum(w.bulletFireIntervalSec, cfg.weapons.bulletFireIntervalSec, 0.03, 5);
    cfg.weapons.bulletMinFireIntervalMs = pickNum(w.bulletMinFireIntervalMs, cfg.weapons.bulletMinFireIntervalMs, 20, 5000);
    cfg.weapons.jetHitRadiusKm = pickNum(w.jetHitRadiusKm, cfg.weapons.jetHitRadiusKm, 0.05, 5);
    cfg.weapons.jetHitboxLengthKm = pickNum(w.jetHitboxLengthKm, cfg.weapons.jetHitboxLengthKm, 0.1, 10);
    cfg.weapons.jetHitboxWidthKm = pickNum(w.jetHitboxWidthKm, cfg.weapons.jetHitboxWidthKm, 0.1, 10);
  }

  if (overrides.fleet && typeof overrides.fleet === 'object') {
    const fl = overrides.fleet;
    cfg.fleet.defaultMaxHp = Math.round(pickNum(fl.defaultMaxHp, cfg.fleet.defaultMaxHp, 10, 10_000));
    cfg.fleet.baseRepairHpPerSec = pickNum(fl.baseRepairHpPerSec, cfg.fleet.baseRepairHpPerSec, 0.5, 1000);
    cfg.fleet.repairTickMs = Math.round(pickNum(fl.repairTickMs, cfg.fleet.repairTickMs, 100, 10_000));
    cfg.fleet.pitStopDurationSec = pickNum(fl.pitStopDurationSec, cfg.fleet.pitStopDurationSec, 10, 86_400);
    cfg.fleet.wipeoutRespawnDelaySec = pickNum(fl.wipeoutRespawnDelaySec, cfg.fleet.wipeoutRespawnDelaySec, 1, 300);
    cfg.fleet.maxOwnedJets = Math.round(pickNum(fl.maxOwnedJets, cfg.fleet.maxOwnedJets, 1, 32));
    cfg.fleet.landingTouchdownRadiusKm = pickNum(fl.landingTouchdownRadiusKm, cfg.fleet.landingTouchdownRadiusKm, 0.05, 5);
    cfg.fleet.disconnectGraceMs = Math.round(pickNum(fl.disconnectGraceMs, cfg.fleet.disconnectGraceMs, 1_000, 3_600_000));
    cfg.fleet.guestIdleTtlMs = Math.round(pickNum(fl.guestIdleTtlMs, cfg.fleet.guestIdleTtlMs, 10_000, 86_400_000));
  }

  if (overrides.bots && typeof overrides.bots === 'object') {
    const b = overrides.bots;
    cfg.bots.maxActiveBots = Math.round(pickNum(b.maxActiveBots, cfg.bots.maxActiveBots, 0, 512));
    cfg.bots.firstSpawnDelayMs = Math.round(pickNum(b.firstSpawnDelayMs, cfg.bots.firstSpawnDelayMs, 0, 600_000));
    cfg.bots.respawnMinDelayMs = Math.round(pickNum(b.respawnMinDelayMs, cfg.bots.respawnMinDelayMs, 1_000, 3_600_000));
    cfg.bots.respawnMaxDelayMs = Math.round(pickNum(b.respawnMaxDelayMs, cfg.bots.respawnMaxDelayMs, 1_000, 3_600_000));
    if (cfg.bots.respawnMaxDelayMs < cfg.bots.respawnMinDelayMs) {
      cfg.bots.respawnMaxDelayMs = cfg.bots.respawnMinDelayMs;
    }
    cfg.bots.spawnMinDistKm = pickNum(b.spawnMinDistKm, cfg.bots.spawnMinDistKm, 2, 150);
    cfg.bots.spawnMaxDistKm = pickNum(b.spawnMaxDistKm, cfg.bots.spawnMaxDistKm, 2, 200);
    if (cfg.bots.spawnMaxDistKm < cfg.bots.spawnMinDistKm) {
      cfg.bots.spawnMaxDistKm = cfg.bots.spawnMinDistKm;
    }
    cfg.bots.baseOrbitRadiusKm = pickNum(b.baseOrbitRadiusKm, cfg.bots.baseOrbitRadiusKm, 1, 50);
    cfg.bots.despawnDistKm = pickNum(b.despawnDistKm, cfg.bots.despawnDistKm, 10, 500);
    cfg.bots.banditHp = Math.round(pickNum(b.banditHp, cfg.bots.banditHp, 5, 5000));
    cfg.bots.banditSpeedKmh = pickNum(b.banditSpeedKmh, cfg.bots.banditSpeedKmh, 200, 50_000);
    cfg.bots.turnRateDegPerSec = pickNum(b.turnRateDegPerSec, cfg.bots.turnRateDegPerSec, 10, 360);
    cfg.bots.fireRangeKm = pickNum(b.fireRangeKm, cfg.bots.fireRangeKm, 1, 100);
    cfg.bots.fireConeDeg = pickNum(b.fireConeDeg, cfg.bots.fireConeDeg, 1, 90);
    cfg.bots.fireIntervalMs = Math.round(pickNum(b.fireIntervalMs, cfg.bots.fireIntervalMs, 80, 10_000));
    cfg.bots.breakoffDistKm = pickNum(b.breakoffDistKm, cfg.bots.breakoffDistKm, 0.2, 30);
    cfg.bots.breakoffDurationMs = Math.round(pickNum(b.breakoffDurationMs, cfg.bots.breakoffDurationMs, 200, 30_000));
    cfg.bots.parkedDepartMs = Math.round(pickNum(b.parkedDepartMs, cfg.bots.parkedDepartMs, 1_000, 600_000));
    cfg.bots.broadcastMs = Math.round(pickNum(b.broadcastMs, cfg.bots.broadcastMs, 33, 2000));
  }

  if (overrides.map && typeof overrides.map === 'object') {
    const m = overrides.map;
    cfg.map.defaultFlightScaleKm = pickNum(m.defaultFlightScaleKm, cfg.map.defaultFlightScaleKm, 0.5, 100);
    cfg.map.homeTerritoryFillOpacity = pickNum(m.homeTerritoryFillOpacity, cfg.map.homeTerritoryFillOpacity, 0, 1);
    cfg.map.remoteTerritoryFillOpacity = pickNum(m.remoteTerritoryFillOpacity, cfg.map.remoteTerritoryFillOpacity, 0, 1);
    cfg.map.territoryMinSeparationKm = pickNum(m.territoryMinSeparationKm, cfg.map.territoryMinSeparationKm, 1, 100);
    cfg.map.hexRadiusMercM = pickNum(m.hexRadiusMercM, cfg.map.hexRadiusMercM, 500, 50_000);
    cfg.map.enableSatelliteMapFeature = pickBool(m.enableSatelliteMapFeature, cfg.map.enableSatelliteMapFeature);
  }

  if (overrides.server && typeof overrides.server === 'object') {
    const s = overrides.server;
    cfg.server.simTickMs = Math.round(pickNum(s.simTickMs, cfg.server.simTickMs, 16, 250));
    cfg.server.speedToleranceMarginKmh = pickNum(s.speedToleranceMarginKmh, cfg.server.speedToleranceMarginKmh, 0, 20_000);
    cfg.server.bulletSpeedToleranceMarginKmh = pickNum(s.bulletSpeedToleranceMarginKmh, cfg.server.bulletSpeedToleranceMarginKmh, 0, 20_000);
    cfg.server.maxTurnRateDegPerSec = pickNum(s.maxTurnRateDegPerSec, cfg.server.maxTurnRateDegPerSec, 30, 720);
    cfg.server.maxWsMessageBytes = Math.round(pickNum(s.maxWsMessageBytes, cfg.server.maxWsMessageBytes, 1024, 1_048_576));
    cfg.server.wsRateBurst = Math.round(pickNum(s.wsRateBurst, cfg.server.wsRateBurst, 5, 1000));
    cfg.server.wsRateRefillPerSec = pickNum(s.wsRateRefillPerSec, cfg.server.wsRateRefillPerSec, 1, 1000);
    cfg.server.wsRateMaxViolations = Math.round(pickNum(s.wsRateMaxViolations, cfg.server.wsRateMaxViolations, 1, 1000));
    cfg.server.wsMalformedViolationWeight = Math.round(pickNum(s.wsMalformedViolationWeight, cfg.server.wsMalformedViolationWeight, 1, 100));
    cfg.server.autopilotBroadcastMs = Math.round(pickNum(s.autopilotBroadcastMs, cfg.server.autopilotBroadcastMs, 50, 5000));
    cfg.server.autopilotPersistMs = Math.round(pickNum(s.autopilotPersistMs, cfg.server.autopilotPersistMs, 250, 30_000));
  }

  return cfg;
}

/**
 * Parses `GAME_CONFIG_OVERRIDES` JSON string (from Cloudflare Dashboard Variables or .env)
 * into a validated GameConfig. Invalid JSON safely falls back to DEFAULT_GAME_CONFIG.
 */
export function parseGameConfigOverrides(rawJson?: string | null): GameConfig {
  if (!rawJson || typeof rawJson !== 'string' || !rawJson.trim()) {
    return cloneGameConfig(DEFAULT_GAME_CONFIG);
  }
  try {
    const parsed = JSON.parse(rawJson) as PartialGameConfig;
    return resolveGameConfig(parsed);
  } catch (err) {
    console.warn('[JetZone] Invalid GAME_CONFIG_OVERRIDES JSON; using defaults.', err);
    return cloneGameConfig(DEFAULT_GAME_CONFIG);
  }
}

/**
 * Auto-derives server anti-cheat speed ceilings and tick values directly from active config
 * so raising maxCruiseSpeedKmh or boostBonusKmh in Cloudflare never causes false anti-cheat kicks.
 */
export function getDerivedServerLimits(config: Readonly<GameConfig>): DerivedServerLimits {
  const maxFlightSpeed = config.flight.maxCruiseSpeedKmh + config.flight.boostBonusKmh;
  const maxJetSpeedKmh = maxFlightSpeed + config.server.speedToleranceMarginKmh;
  const bulletMaxSpeedKmh =
    Math.max(config.weapons.bulletMinSpeedKmh, maxFlightSpeed + config.weapons.bulletMuzzleVelocityBonusKmh) +
    config.server.bulletSpeedToleranceMarginKmh;
  const repairHpPerTick = Math.max(
    1,
    Math.round((config.fleet.baseRepairHpPerSec * config.fleet.repairTickMs) / 1000)
  );
  const bulletRefillIntervalMs = Math.round(config.weapons.bulletRefillIntervalSec * 1000);
  return {
    maxJetSpeedKmh,
    bulletMaxSpeedKmh,
    repairHpPerTick,
    bulletRefillIntervalMs,
  };
}

/**
 * Live mutable runtime config singleton used on the client (updated when WELCOME arrives
 * from the server). Hot 60 FPS loops read plain properties off this object in O(1).
 */
export const ACTIVE_GAME_CONFIG: GameConfig = cloneGameConfig(DEFAULT_GAME_CONFIG);

/**
 * Updates ACTIVE_GAME_CONFIG in-place (preserving object identity for fast O(1) reads)
 * from a server-supplied config snapshot or partial override.
 */
export function applyActiveGameConfig(next?: PartialGameConfig | GameConfig | null): GameConfig {
  const resolved = resolveGameConfig(next);
  Object.assign(ACTIVE_GAME_CONFIG.flight, resolved.flight);
  Object.assign(ACTIVE_GAME_CONFIG.weapons, resolved.weapons);
  Object.assign(ACTIVE_GAME_CONFIG.fleet, resolved.fleet);
  Object.assign(ACTIVE_GAME_CONFIG.bots, resolved.bots);
  Object.assign(ACTIVE_GAME_CONFIG.map, resolved.map);
  Object.assign(ACTIVE_GAME_CONFIG.server, resolved.server);
  return ACTIVE_GAME_CONFIG;
}

export function resetActiveGameConfig(): GameConfig {
  return applyActiveGameConfig(DEFAULT_GAME_CONFIG);
}
