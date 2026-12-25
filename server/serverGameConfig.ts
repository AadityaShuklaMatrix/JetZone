/**
 * JetZone — Private Server-Side Master Game Configuration
 *
 * Extends the client-safe config (`src/gameConfig.ts`) with all private, authoritative
 * server tuning: damage, oriented hitboxes, bot AI & spawn timers, anti-cheat ceilings,
 * WebSocket rate limits, and disconnect/guest cleanup windows.
 *
 * PRIVACY GUARANTEE:
 *   This module lives under `server/` and is NEVER imported by browser code (`src/`).
 *   When sending `WELCOME` to a player, `toClientGameConfig()` strips all server-only
 *   fields so private server/bot/anti-cheat values never leave Cloudflare Workers.
 *
 * LIVE EDITING IN CLOUDFLARE (ZERO REDEPLOY):
 *   1. Open Cloudflare Dashboard -> Workers & Pages -> jetzone -> Settings -> Variables and Secrets.
 *   2. Add or edit `GAME_CONFIG_OVERRIDES` as a Secret (recommended for privacy) or Plaintext Variable
 *      (`wrangler.jsonc` has `"keep_vars": true` so deploys never overwrite Dashboard edits).
 *   3. Click "Save and Deploy". The server merges your JSON overrides onto DEFAULT_SERVER_GAME_CONFIG,
 *      auto-scales anti-cheat speed ceilings, and pushes the client-safe subset on reconnect.
 */

import {
  DEFAULT_GAME_CONFIG,
  pickConfigNum,
  resolveClientGameConfig,
  type ClientFleetConfig,
  type ClientGameConfig,
  type ClientMapConfig,
  type ClientWeaponsConfig,
  type FlightConfig,
} from '../src/gameConfig';

export interface ServerWeaponsConfig extends ClientWeaponsConfig {
  /** HP damage dealt per cannon bullet hit (server-only) */
  bulletDamage: number;
  /** Server anti-cheat minimum fire interval between shots (ms, server-only) */
  bulletMinFireIntervalMs: number;
  /** Legacy fallback hit radius (km, server-only) */
  jetHitRadiusKm: number;
  /** Oriented aircraft hitbox length along nose-to-tail axis (middle 75% of aircraft, km, server-only) */
  jetHitboxLengthKm: number;
  /** Oriented aircraft hitbox width across wingspan axis (middle 75% of aircraft, km, server-only) */
  jetHitboxWidthKm: number;
}

export interface ServerFleetConfig extends ClientFleetConfig {
  /** Server repair tick interval (ms, server-only) */
  repairTickMs: number;
  /** Distance from base center at which landing autopilot touches down (km, server-only) */
  landingTouchdownRadiusKm: number;
  /** Grace period after disconnect before removing bases & jets (ms, server-only) */
  disconnectGraceMs: number;
  /** Offline guest account idle lifetime before automatic cleanup (ms, server-only) */
  guestIdleTtlMs: number;
}

export interface ServerMapConfig extends ClientMapConfig {
  /** Minimum center-to-center distance between separate bases (km, server-only) */
  territoryMinSeparationKm: number;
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

export interface ServerGameConfig {
  flight: FlightConfig;
  weapons: ServerWeaponsConfig;
  fleet: ServerFleetConfig;
  bots: BotsConfig;
  map: ServerMapConfig;
  server: ServerAndSecurityConfig;
}

export type PartialServerGameConfig = {
  [K in keyof ServerGameConfig]?: Partial<ServerGameConfig[K]>;
};

export interface DerivedServerLimits {
  maxJetSpeedKmh: number;
  bulletMaxSpeedKmh: number;
  repairHpPerTick: number;
  bulletRefillIntervalMs: number;
}

export const DEFAULT_SERVER_GAME_CONFIG: Readonly<ServerGameConfig> = {
  flight: { ...DEFAULT_GAME_CONFIG.flight },
  weapons: {
    ...DEFAULT_GAME_CONFIG.weapons,
    bulletDamage: 5,
    bulletMinFireIntervalMs: 80,
    jetHitRadiusKm: 0.63,
    jetHitboxLengthKm: 1.26,
    jetHitboxWidthKm: 1.2,
  },
  fleet: {
    ...DEFAULT_GAME_CONFIG.fleet,
    repairTickMs: 500,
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
    ...DEFAULT_GAME_CONFIG.map,
    territoryMinSeparationKm: 6.0,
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

export function cloneServerGameConfig(
  source: Readonly<ServerGameConfig> = DEFAULT_SERVER_GAME_CONFIG
): ServerGameConfig {
  return {
    flight: { ...source.flight },
    weapons: { ...source.weapons },
    fleet: { ...source.fleet },
    bots: { ...source.bots },
    map: { ...source.map },
    server: { ...source.server },
  };
}

/**
 * Strips all private server/bot/anti-cheat fields from a ServerGameConfig,
 * returning only the minimal ClientGameConfig safe to send in WELCOME.
 */
export function toClientGameConfig(config: Readonly<ServerGameConfig>): ClientGameConfig {
  return {
    flight: { ...config.flight },
    weapons: {
      bulletMaxRangeKm: config.weapons.bulletMaxRangeKm,
      bulletMinSpeedKmh: config.weapons.bulletMinSpeedKmh,
      bulletMuzzleVelocityBonusKmh: config.weapons.bulletMuzzleVelocityBonusKmh,
      bulletMaxAmmo: config.weapons.bulletMaxAmmo,
      bulletRefillAmount: config.weapons.bulletRefillAmount,
      bulletRefillIntervalSec: config.weapons.bulletRefillIntervalSec,
      bulletFireIntervalSec: config.weapons.bulletFireIntervalSec,
    },
    fleet: {
      defaultMaxHp: config.fleet.defaultMaxHp,
      baseRepairHpPerSec: config.fleet.baseRepairHpPerSec,
      pitStopDurationSec: config.fleet.pitStopDurationSec,
      wipeoutRespawnDelaySec: config.fleet.wipeoutRespawnDelaySec,
      maxOwnedJets: config.fleet.maxOwnedJets,
    },
    map: {
      defaultFlightScaleKm: config.map.defaultFlightScaleKm,
      homeTerritoryFillOpacity: config.map.homeTerritoryFillOpacity,
      remoteTerritoryFillOpacity: config.map.remoteTerritoryFillOpacity,
      hexRadiusMercM: config.map.hexRadiusMercM,
      enableSatelliteMapFeature: config.map.enableSatelliteMapFeature,
    },
  };
}

/**
 * Safely merges a partial server config object onto DEFAULT_SERVER_GAME_CONFIG,
 * rejecting invalid values and enforcing cross-field invariants.
 */
export function resolveServerGameConfig(
  overrides?: PartialServerGameConfig | null
): ServerGameConfig {
  const clientPart = resolveClientGameConfig(overrides);
  const cfg = cloneServerGameConfig(DEFAULT_SERVER_GAME_CONFIG);
  cfg.flight = clientPart.flight;
  Object.assign(cfg.weapons, clientPart.weapons);
  Object.assign(cfg.fleet, clientPart.fleet);
  Object.assign(cfg.map, clientPart.map);

  if (!overrides || typeof overrides !== 'object') {
    return cfg;
  }

  if (overrides.weapons && typeof overrides.weapons === 'object') {
    const w = overrides.weapons;
    cfg.weapons.bulletDamage = pickConfigNum(w.bulletDamage, cfg.weapons.bulletDamage, 1, 1000);
    cfg.weapons.bulletMinFireIntervalMs = pickConfigNum(w.bulletMinFireIntervalMs, cfg.weapons.bulletMinFireIntervalMs, 20, 5000);
    cfg.weapons.jetHitRadiusKm = pickConfigNum(w.jetHitRadiusKm, cfg.weapons.jetHitRadiusKm, 0.05, 5);
    cfg.weapons.jetHitboxLengthKm = pickConfigNum(w.jetHitboxLengthKm, cfg.weapons.jetHitboxLengthKm, 0.1, 10);
    cfg.weapons.jetHitboxWidthKm = pickConfigNum(w.jetHitboxWidthKm, cfg.weapons.jetHitboxWidthKm, 0.1, 10);
  }

  if (overrides.fleet && typeof overrides.fleet === 'object') {
    const fl = overrides.fleet;
    cfg.fleet.repairTickMs = Math.round(pickConfigNum(fl.repairTickMs, cfg.fleet.repairTickMs, 100, 10_000));
    cfg.fleet.landingTouchdownRadiusKm = pickConfigNum(fl.landingTouchdownRadiusKm, cfg.fleet.landingTouchdownRadiusKm, 0.05, 5);
    cfg.fleet.disconnectGraceMs = Math.round(pickConfigNum(fl.disconnectGraceMs, cfg.fleet.disconnectGraceMs, 1_000, 3_600_000));
    cfg.fleet.guestIdleTtlMs = Math.round(pickConfigNum(fl.guestIdleTtlMs, cfg.fleet.guestIdleTtlMs, 10_000, 86_400_000));
  }

  if (overrides.bots && typeof overrides.bots === 'object') {
    const b = overrides.bots;
    cfg.bots.maxActiveBots = Math.round(pickConfigNum(b.maxActiveBots, cfg.bots.maxActiveBots, 0, 512));
    cfg.bots.firstSpawnDelayMs = Math.round(pickConfigNum(b.firstSpawnDelayMs, cfg.bots.firstSpawnDelayMs, 0, 600_000));
    cfg.bots.respawnMinDelayMs = Math.round(pickConfigNum(b.respawnMinDelayMs, cfg.bots.respawnMinDelayMs, 1_000, 3_600_000));
    cfg.bots.respawnMaxDelayMs = Math.round(pickConfigNum(b.respawnMaxDelayMs, cfg.bots.respawnMaxDelayMs, 1_000, 3_600_000));
    if (cfg.bots.respawnMaxDelayMs < cfg.bots.respawnMinDelayMs) {
      cfg.bots.respawnMaxDelayMs = cfg.bots.respawnMinDelayMs;
    }
    cfg.bots.spawnMinDistKm = pickConfigNum(b.spawnMinDistKm, cfg.bots.spawnMinDistKm, 2, 150);
    cfg.bots.spawnMaxDistKm = pickConfigNum(b.spawnMaxDistKm, cfg.bots.spawnMaxDistKm, 2, 200);
    if (cfg.bots.spawnMaxDistKm < cfg.bots.spawnMinDistKm) {
      cfg.bots.spawnMaxDistKm = cfg.bots.spawnMinDistKm;
    }
    cfg.bots.baseOrbitRadiusKm = pickConfigNum(b.baseOrbitRadiusKm, cfg.bots.baseOrbitRadiusKm, 1, 50);
    cfg.bots.despawnDistKm = pickConfigNum(b.despawnDistKm, cfg.bots.despawnDistKm, 10, 500);
    cfg.bots.banditHp = Math.round(pickConfigNum(b.banditHp, cfg.bots.banditHp, 5, 5000));
    cfg.bots.banditSpeedKmh = pickConfigNum(b.banditSpeedKmh, cfg.bots.banditSpeedKmh, 200, 50_000);
    cfg.bots.turnRateDegPerSec = pickConfigNum(b.turnRateDegPerSec, cfg.bots.turnRateDegPerSec, 10, 360);
    cfg.bots.fireRangeKm = pickConfigNum(b.fireRangeKm, cfg.bots.fireRangeKm, 1, 100);
    cfg.bots.fireConeDeg = pickConfigNum(b.fireConeDeg, cfg.bots.fireConeDeg, 1, 90);
    cfg.bots.fireIntervalMs = Math.round(pickConfigNum(b.fireIntervalMs, cfg.bots.fireIntervalMs, 80, 10_000));
    cfg.bots.breakoffDistKm = pickConfigNum(b.breakoffDistKm, cfg.bots.breakoffDistKm, 0.2, 30);
    cfg.bots.breakoffDurationMs = Math.round(pickConfigNum(b.breakoffDurationMs, cfg.bots.breakoffDurationMs, 200, 30_000));
    cfg.bots.parkedDepartMs = Math.round(pickConfigNum(b.parkedDepartMs, cfg.bots.parkedDepartMs, 1_000, 600_000));
    cfg.bots.broadcastMs = Math.round(pickConfigNum(b.broadcastMs, cfg.bots.broadcastMs, 33, 2000));
  }

  if (overrides.map && typeof overrides.map === 'object') {
    cfg.map.territoryMinSeparationKm = pickConfigNum(
      overrides.map.territoryMinSeparationKm,
      cfg.map.territoryMinSeparationKm,
      1,
      100
    );
  }

  if (overrides.server && typeof overrides.server === 'object') {
    const s = overrides.server;
    cfg.server.simTickMs = Math.round(pickConfigNum(s.simTickMs, cfg.server.simTickMs, 16, 250));
    cfg.server.speedToleranceMarginKmh = pickConfigNum(s.speedToleranceMarginKmh, cfg.server.speedToleranceMarginKmh, 0, 20_000);
    cfg.server.bulletSpeedToleranceMarginKmh = pickConfigNum(s.bulletSpeedToleranceMarginKmh, cfg.server.bulletSpeedToleranceMarginKmh, 0, 20_000);
    cfg.server.maxTurnRateDegPerSec = pickConfigNum(s.maxTurnRateDegPerSec, cfg.server.maxTurnRateDegPerSec, 30, 720);
    cfg.server.maxWsMessageBytes = Math.round(pickConfigNum(s.maxWsMessageBytes, cfg.server.maxWsMessageBytes, 1024, 1_048_576));
    cfg.server.wsRateBurst = Math.round(pickConfigNum(s.wsRateBurst, cfg.server.wsRateBurst, 5, 1000));
    cfg.server.wsRateRefillPerSec = pickConfigNum(s.wsRateRefillPerSec, cfg.server.wsRateRefillPerSec, 1, 1000);
    cfg.server.wsRateMaxViolations = Math.round(pickConfigNum(s.wsRateMaxViolations, cfg.server.wsRateMaxViolations, 1, 1000));
    cfg.server.wsMalformedViolationWeight = Math.round(pickConfigNum(s.wsMalformedViolationWeight, cfg.server.wsMalformedViolationWeight, 1, 100));
    cfg.server.autopilotBroadcastMs = Math.round(pickConfigNum(s.autopilotBroadcastMs, cfg.server.autopilotBroadcastMs, 50, 5000));
    cfg.server.autopilotPersistMs = Math.round(pickConfigNum(s.autopilotPersistMs, cfg.server.autopilotPersistMs, 250, 30_000));
  }

  return cfg;
}

/**
 * Parses `GAME_CONFIG_OVERRIDES` JSON string (from Cloudflare Dashboard Secrets/Variables or .env)
 * into a validated ServerGameConfig. Invalid JSON safely falls back to DEFAULT_SERVER_GAME_CONFIG.
 */
export function parseServerGameConfigOverrides(rawJson?: string | null): ServerGameConfig {
  if (!rawJson || typeof rawJson !== 'string' || !rawJson.trim()) {
    return cloneServerGameConfig(DEFAULT_SERVER_GAME_CONFIG);
  }
  try {
    const parsed = JSON.parse(rawJson) as PartialServerGameConfig;
    return resolveServerGameConfig(parsed);
  } catch (err) {
    console.warn('[JetZone] Invalid GAME_CONFIG_OVERRIDES JSON; using defaults.', err);
    return cloneServerGameConfig(DEFAULT_SERVER_GAME_CONFIG);
  }
}

/**
 * Auto-derives server anti-cheat speed ceilings and tick values directly from active config
 * so raising maxCruiseSpeedKmh or boostBonusKmh in Cloudflare never causes false anti-cheat kicks.
 */
export function getDerivedServerLimits(config: Readonly<ServerGameConfig>): DerivedServerLimits {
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
