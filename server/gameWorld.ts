import {
  BOT_OWNER_PREFIX,
  isBotOwnerId,
  type BotMissionCompleteEvent,
  type BotMissionStartEvent,
  type BotMissionTier,
  type BotThreatLevel,
  type ClientMessage,
  type NetJetHitEvent,
  type NetJetRepairEvent,
  type NetJetState,
  type NetShotEvent,
  type NetTerritory,
  type NetTerritoryCapturedEvent,
  type ServerInfo,
  type ServerMessage,
  type SuggestedSpawn,
} from '../src/netProtocol';
import { isLandCoordinate } from '../src/landMask';
import { hexKey, latLngToHexAxial, snapToWorldHex } from '../src/hexGrid';
import { segmentIntersectsJetHitbox, shortestLngDelta } from '../src/hitbox';
export { segmentIntersectsJetHitbox };
import {
  DEFAULT_AIRCRAFT_ID,
  DEFAULT_SKIN_ID,
  isValidAircraftSkin,
} from '../src/aircraftCatalog';
import {
  DEFAULT_SERVER_GAME_CONFIG,
  getDerivedServerLimits,
  resolveServerGameConfig,
  toClientGameConfig,
  type DerivedServerLimits,
  type PartialServerGameConfig,
  type ServerGameConfig,
} from './serverGameConfig';

export interface ApproxGeoHint {
  lat: number;
  lng: number;
  city?: string;
  country?: string;
}

export interface UserAccount {
  id: string;
  email: string;
  callsign: string;
  passwordHash: string | null;
  googleSub: string | null;
  authProvider: 'email' | 'google' | 'guest';
  nextJetSeq: number;
  status?: 'active' | 'muted' | 'suspended' | 'banned';
  statusReason?: string | null;
  statusUntilMs?: number | null;
  activeAircraftId?: string;
  activeSkinId?: string;
  createdAtMs: number;
  lastSeenMs?: number;
}

export interface UserSession {
  tokenHash: string;
  userId: string;
  expiresAtMs: number;
}

export interface PersistedWorldSnapshot {
  accounts: UserAccount[];
  sessions: UserSession[];
  territories: NetTerritory[];
  jets: NetJetState[];
}

export interface WorldPersistence {
  loadAll(): PersistedWorldSnapshot;
  saveAccount(account: UserAccount): void;
  deleteAccount(id: string): void;
  saveSession(session: UserSession): void;
  deleteSession(tokenHash: string): void;
  deleteSessionsForUser(userId: string): void;
  saveTerritory(territory: NetTerritory): void;
  deleteTerritory(id: string): void;
  saveJet(jet: NetJetState): void;
  deleteJet(id: string): void;
}

export interface ClientSocket {
  id: string;
  send(payload: string): void;
  close?(code?: number, reason?: string): void;
}

interface ServerBullet {
  ownerId: string;
  attackerCallsign: string;
  jetId: string;
  lat: number;
  lng: number;
  headingDeg: number;
  speedKmh: number;
  traveledKm: number;
  maxRangeKm: number;
  damage: number;
  /** Lag-compensation rewind offset (ms) anchored to the shooter's one-way latency */
  rewindMs: number;
}

interface JetHistorySample {
  timestampMs: number;
  lat: number;
  lng: number;
  headingDeg: number;
  speedKmh: number;
  turnRateDegPerSec: number;
}

interface JetHistoryRing {
  samples: JetHistorySample[];
  head: number;
  count: number;
}

const METERS_PER_DEG_LAT = 111_320;
const DISCONNECT_CLEANUP_INTERVAL_MS = 1000;
const GUEST_PRUNE_INTERVAL_MS = 60_000;
const TERRITORY_GRID_CELL_DEG = 0.1; // ~11.1 km latitude cell for O(1) spatial overlap checks
const JET_GRID_CELL_DEG = 0.15; // ~16.7 km cell for O(1) bullet hit detection at 100k players
const JET_HISTORY_SIZE = 16; // Fixed-size ring buffer (~1s of samples per jet, zero hot-path allocs)
const MAX_LAG_COMP_REWIND_MS = 250; // Hard anti-cheat ceiling for lag-comp rewind
const ACTIVITY_BUCKET_DEG = 0.5; // ~55 km coarse activity cell for O(1) active-zone guest spawns
const MAX_HOT_BUCKETS = 16; // Bounded top-K active buckets so 100k players stay O(1)

// Backward-compatible exported defaults (live runtime values come from this.config / server/serverGameConfig.ts)
export const DISCONNECT_GRACE_MS = DEFAULT_SERVER_GAME_CONFIG.fleet.disconnectGraceMs;
export const GUEST_IDLE_TTL_MS = DEFAULT_SERVER_GAME_CONFIG.fleet.guestIdleTtlMs;
export const TERRITORY_MIN_SEPARATION_KM = DEFAULT_SERVER_GAME_CONFIG.map.territoryMinSeparationKm;
export const BOT_MAX_ACTIVE = DEFAULT_SERVER_GAME_CONFIG.bots.maxActiveBots;
export const BOT_FIRST_SPAWN_DELAY_MS = DEFAULT_SERVER_GAME_CONFIG.bots.firstSpawnDelayMs;
export const BOT_RESPAWN_MIN_DELAY_MS = DEFAULT_SERVER_GAME_CONFIG.bots.respawnMinDelayMs;
export const BOT_RESPAWN_MAX_DELAY_MS = DEFAULT_SERVER_GAME_CONFIG.bots.respawnMaxDelayMs;
export const BOT_SPAWN_MIN_DIST_KM = DEFAULT_SERVER_GAME_CONFIG.bots.spawnMinDistKm;
export const BOT_SPAWN_MAX_DIST_KM = DEFAULT_SERVER_GAME_CONFIG.bots.spawnMaxDistKm;
export const BOT_BASE_ORBIT_RADIUS_KM = DEFAULT_SERVER_GAME_CONFIG.bots.baseOrbitRadiusKm;
export const BOT_DESPAWN_DIST_KM = DEFAULT_SERVER_GAME_CONFIG.bots.despawnDistKm;
export const BOT_BANDIT_HP = DEFAULT_SERVER_GAME_CONFIG.bots.banditHp;
export const BOT_BANDIT_SPEED_KMH = DEFAULT_SERVER_GAME_CONFIG.bots.banditSpeedKmh;
export const BOT_TURN_RATE_DEG_PER_SEC = DEFAULT_SERVER_GAME_CONFIG.bots.turnRateDegPerSec;
export const BOT_FIRE_RANGE_KM = DEFAULT_SERVER_GAME_CONFIG.bots.fireRangeKm;
export const BOT_FIRE_CONE_DEG = DEFAULT_SERVER_GAME_CONFIG.bots.fireConeDeg;
export const BOT_FIRE_INTERVAL_MS = DEFAULT_SERVER_GAME_CONFIG.bots.fireIntervalMs;
export const BOT_BREAKOFF_DIST_KM = DEFAULT_SERVER_GAME_CONFIG.bots.breakoffDistKm;
export const BOT_BREAKOFF_DURATION_MS = DEFAULT_SERVER_GAME_CONFIG.bots.breakoffDurationMs;
export const BOT_PARKED_DEPART_MS = DEFAULT_SERVER_GAME_CONFIG.bots.parkedDepartMs;
export const BOT_BROADCAST_MS = DEFAULT_SERVER_GAME_CONFIG.bots.broadcastMs;

interface ServerBotState {
  jetId: string;
  ownerId: string;
  targetUserId: string;
  missionNumber: number;
  tier: BotMissionTier;
  speedKmh: number;
  breakOffUntilMs: number;
  breakOffTurnDir: 1 | -1;
  lastShotMs: number;
  lastBroadcastMs: number;
  targetLostSinceMs: number | null;
}

interface PlayerBotMissionState {
  missionNumber: number;
  streak: number;
  activeBotIds: Set<string>;
  nextSpawnAtMs: number;
}

const MISSION_NUMBER_WORDS = [
  'ZERO',
  'ONE',
  'TWO',
  'THREE',
  'FOUR',
  'FIVE',
  'SIX',
  'SEVEN',
  'EIGHT',
  'NINE',
  'TEN',
];

function formatMissionTitle(missionNumber: number): string {
  const word = MISSION_NUMBER_WORDS[missionNumber];
  return word ? `MISSION ${word}` : `MISSION ${missionNumber}`;
}

const DEFAULT_LAND_HUBS: ReadonlyArray<{ name: string; lat: number; lng: number }> = [
  { name: 'San Francisco', lat: 37.7749, lng: -122.4194 },
  { name: 'New York', lat: 40.7128, lng: -74.006 },
  { name: 'London', lat: 51.5072, lng: -0.1276 },
  { name: 'Hyderabad', lat: 17.385, lng: 78.4867 },
  { name: 'Tokyo', lat: 35.6762, lng: 139.6503 },
  { name: 'Sydney', lat: -33.8688, lng: 151.2093 },
];

interface ActivityBucket {
  key: string;
  latCell: number;
  lngCell: number;
  count: number;
  latSum: number;
  lngSum: number;
  sampleName: string;
}

interface ServerJetAmmo {
  ammo: number;
  lastRefillMs: number;
  lastShotMs: number;
}

interface SocketRateLimitState {
  tokens: number;
  lastRefillMs: number;
  violations: number;
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidCoord(lat: unknown, lng: unknown): boolean {
  return isFiniteNum(lat) && isFiniteNum(lng) && lat >= -85 && lat <= 85 && lng >= -180 && lng <= 180;
}

function isValidWaypoint(wp: unknown): boolean {
  if (wp === null || wp === undefined) return true;
  if (typeof wp !== 'object') return false;
  const w = wp as Record<string, unknown>;
  return (
    isValidCoord(w.lat, w.lng) &&
    isFiniteNum(w.orbitRadiusKm) &&
    w.orbitRadiusKm >= 0 &&
    w.orbitRadiusKm <= 50 &&
    (w.phase === 'enroute' || w.phase === 'orbiting' || w.phase === 'landing')
  );
}

function isValidTerritoryPayload(t: unknown): t is Omit<NetTerritory, 'ownerId' | 'ownerCallsign'> {
  if (!t || typeof t !== 'object') return false;
  const terr = t as Record<string, unknown>;
  if (typeof terr.id !== 'string' || terr.id.length === 0 || terr.id.length > 96) return false;
  if (typeof terr.name !== 'string' || terr.name.length > 80) return false;
  if (!isValidCoord(terr.centerLat, terr.centerLng)) return false;
  if (!isFiniteNum(terr.areaKm2) || terr.areaKm2 < 0.5 || terr.areaKm2 > 60) return false;
  if (!Array.isArray(terr.ring) || terr.ring.length < 3 || terr.ring.length > 256) return false;
  for (const pt of terr.ring) {
    if (!Array.isArray(pt) || pt.length < 2 || !isValidCoord(pt[1], pt[0])) {
      return false;
    }
  }
  return true;
}

function sanitizeJetCallsign(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16);
  return cleaned.length >= 2 ? cleaned : fallback;
}

function wrapHeadingDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

function advanceCoords(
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

function approxDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLatKm = (lat2 - lat1) * 111.32;
  const avgLatRad = (((lat1 + lat2) * 0.5) * Math.PI) / 180;
  const dLngKm = shortestLngDelta(lng1, lng2) * 111.32 * Math.max(0.1, Math.cos(avgLatRad));
  return Math.hypot(dLatKm, dLngKm);
}

function bearingDegBetween(fromLat: number, fromLng: number, toLat: number, toLng: number): number {
  const dNorth = (toLat - fromLat) * 111.32;
  const avgLatRad = (((fromLat + toLat) * 0.5) * Math.PI) / 180;
  const dEast = shortestLngDelta(fromLng, toLng) * 111.32 * Math.max(0.1, Math.cos(avgLatRad));
  return wrapHeadingDeg((Math.atan2(dEast, dNorth) * 180) / Math.PI);
}

function estimateJetPos(jet: NetJetState, nowMs: number): { lat: number; lng: number; headingDeg: number } {
  if (!jet.flying || jet.speedKmh <= 0) {
    return { lat: jet.lat, lng: jet.lng, headingDeg: jet.headingDeg };
  }
  const elapsedSec = Math.min(0.25, Math.max(0, (nowMs - jet.timestampMs) / 1000));
  if (elapsedSec <= 0) {
    return { lat: jet.lat, lng: jet.lng, headingDeg: jet.headingDeg };
  }
  const headingMid = jet.headingDeg + jet.turnRateDegPerSec * elapsedSec * 0.5;
  const distMeters = ((jet.speedKmh * 1000) / 3600) * elapsedSec;
  const next = advanceCoords(jet.lat, jet.lng, headingMid, distMeters);
  return {
    lat: next.lat,
    lng: next.lng,
    headingDeg: wrapHeadingDeg(jet.headingDeg + jet.turnRateDegPerSec * elapsedSec),
  };
}

export class GameWorldCore {
  private readonly persistence: WorldPersistence;
  private readonly accounts = new Map<string, UserAccount>();
  private readonly accountsByEmail = new Map<string, UserAccount>();
  private readonly accountsByGoogleSub = new Map<string, UserAccount>();
  private readonly sessions = new Map<string, UserSession>();
  private readonly territories = new Map<string, NetTerritory>();
  private readonly territoryGrid = new Map<string, Set<string>>();
  private readonly territoryCellKey = new Map<string, string>();
  private readonly occupiedHexes = new Map<string, string>();
  private readonly territoryHexKey = new Map<string, string>();
  private readonly activityBuckets = new Map<string, ActivityBucket>();
  private readonly territoryActivityMeta = new Map<string, { key: string; lat: number; lng: number }>();
  private readonly topHotBuckets: string[] = [];
  private readonly onlinePlayerBucket = new Map<string, string>();
  private readonly onlineBucketPlayers = new Map<string, Set<string>>();
  private readonly activeBots = new Map<string, ServerBotState>();
  private readonly playerBotMissions = new Map<string, PlayerBotMissionState>();
  private botSeq = 0;
  private spawnSeedSeq = 0;
  private readonly jets = new Map<string, NetJetState>();
  private readonly jetGrid = new Map<string, Set<string>>();
  private readonly jetCellKey = new Map<string, string>();
  private readonly jetHistory = new Map<string, JetHistoryRing>();
  private readonly connected = new Map<string, ClientSocket>();
  private readonly socketRateLimits = new Map<string, SocketRateLimitState>();
  private readonly lastChatAtMs = new Map<string, number>();
  private readonly activeBullets: ServerBullet[] = [];
  private readonly jetAmmo = new Map<string, ServerJetAmmo>();
  private readonly offlineGuestExpiryMs = new Map<string, number>();
  private readonly pendingDisconnectCleanupMs = new Map<string, number>();

  private lastSimMs = Date.now();
  private lastRepairMs = Date.now();
  private lastAutopilotBroadcastMs = 0;
  private lastAutopilotPersistMs = 0;
  private lastGuestPruneMs = 0;
  private lastDisconnectCleanupMs = 0;

  private config: ServerGameConfig;
  private limits: DerivedServerLimits;
  private configVersion = 0;

  constructor(persistence: WorldPersistence, configOverrides?: PartialServerGameConfig | ServerGameConfig) {
    this.persistence = persistence;
    this.config = resolveServerGameConfig(configOverrides);
    this.limits = getDerivedServerLimits(this.config);
    this.hydrate();
  }

  public getConfig(): ServerGameConfig {
    return this.config;
  }

  public getConfigVersion(): number {
    return this.configVersion;
  }

  /**
   * Hot-reloads server gameplay config in-place (zero DO restart, zero WebSocket drops)
   * and broadcasts the client-safe subset to all connected players immediately.
   */
  public updateConfig(
    next: PartialServerGameConfig | ServerGameConfig,
    version?: number
  ): ServerGameConfig {
    this.config = resolveServerGameConfig(next);
    this.limits = getDerivedServerLimits(this.config);
    if (typeof version === 'number' && Number.isFinite(version) && version >= 0) {
      this.configVersion = Math.floor(version);
    } else {
      this.configVersion += 1;
    }
    this.broadcastAll({
      type: 'CONFIG_UPDATE',
      config: toClientGameConfig(this.config),
      version: this.configVersion,
      timestampMs: Date.now(),
    });
    return this.config;
  }

  private hydrate(): void {
    const snap = this.persistence.loadAll();
    const now = Date.now();
    for (const acc of snap.accounts) {
      this.accounts.set(acc.id, acc);
      this.accountsByEmail.set(acc.email.toLowerCase(), acc);
      if (acc.googleSub) {
        this.accountsByGoogleSub.set(acc.googleSub, acc);
      }
      if (acc.authProvider === 'guest') {
        this.offlineGuestExpiryMs.set(acc.id, acc.createdAtMs + this.config.fleet.guestIdleTtlMs);
      }
    }
    for (const sess of snap.sessions) {
      if (sess.expiresAtMs > now) {
        this.sessions.set(sess.tokenHash, sess);
      } else {
        this.persistence.deleteSession(sess.tokenHash);
      }
    }
    for (const terr of snap.territories) {
      const normalized =
        terr.ring.length === 7
          ? terr
          : (() => {
              const hex = snapToWorldHex(terr.centerLat, terr.centerLng);
              return {
                ...terr,
                centerLat: hex.centerLat,
                centerLng: hex.centerLng,
                ring: hex.ring,
                areaKm2: hex.areaKm2,
              };
            })();
      this.territories.set(normalized.id, normalized);
      this.indexTerritory(normalized);
      this.pendingDisconnectCleanupMs.set(normalized.ownerId, now + this.config.fleet.disconnectGraceMs);
    }
    for (const jet of snap.jets) {
      jet.pitStopTimerSec = null;
      this.jets.set(jet.id, jet);
      this.indexJet(jet);
      this.pendingDisconnectCleanupMs.set(jet.ownerId, now + this.config.fleet.disconnectGraceMs);
    }
    this.pruneExpiredGuests(now);
  }

  // ---- O(1) Spatial Jet Grid & Lag-Compensation Position Ring Buffer ----

  private getJetCellCoords(lat: number, lng: number): { latCell: number; lngCell: number } {
    return {
      latCell: Math.floor(lat / JET_GRID_CELL_DEG),
      lngCell: Math.floor(lng / JET_GRID_CELL_DEG),
    };
  }

  private jetCellStr(latCell: number, lngCell: number): string {
    return `${latCell}:${lngCell}`;
  }

  private indexJet(jet: NetJetState, recordHistoryMs?: number): void {
    const { latCell, lngCell } = this.getJetCellCoords(jet.lat, jet.lng);
    const nextKey = this.jetCellStr(latCell, lngCell);
    const prevKey = this.jetCellKey.get(jet.id);
    if (prevKey !== nextKey) {
      if (prevKey !== undefined) {
        const oldBucket = this.jetGrid.get(prevKey);
        if (oldBucket) {
          oldBucket.delete(jet.id);
          if (oldBucket.size === 0) this.jetGrid.delete(prevKey);
        }
      }
      let bucket = this.jetGrid.get(nextKey);
      if (!bucket) {
        bucket = new Set<string>();
        this.jetGrid.set(nextKey, bucket);
      }
      bucket.add(jet.id);
      this.jetCellKey.set(jet.id, nextKey);
    }

    if (recordHistoryMs !== undefined && jet.flying) {
      let ring = this.jetHistory.get(jet.id);
      if (!ring) {
        ring = { samples: new Array<JetHistorySample>(JET_HISTORY_SIZE), head: 0, count: 0 };
        this.jetHistory.set(jet.id, ring);
      }
      const existing = ring.samples[ring.head];
      if (existing) {
        existing.timestampMs = recordHistoryMs;
        existing.lat = jet.lat;
        existing.lng = jet.lng;
        existing.headingDeg = jet.headingDeg;
        existing.speedKmh = jet.speedKmh;
        existing.turnRateDegPerSec = jet.turnRateDegPerSec;
      } else {
        ring.samples[ring.head] = {
          timestampMs: recordHistoryMs,
          lat: jet.lat,
          lng: jet.lng,
          headingDeg: jet.headingDeg,
          speedKmh: jet.speedKmh,
          turnRateDegPerSec: jet.turnRateDegPerSec,
        };
      }
      ring.head = (ring.head + 1) % JET_HISTORY_SIZE;
      if (ring.count < JET_HISTORY_SIZE) ring.count++;
    } else if (!jet.flying) {
      this.jetHistory.delete(jet.id);
    }
  }

  private unindexJet(jetId: string): void {
    const key = this.jetCellKey.get(jetId);
    if (key !== undefined) {
      const bucket = this.jetGrid.get(key);
      if (bucket) {
        bucket.delete(jetId);
        if (bucket.size === 0) this.jetGrid.delete(key);
      }
      this.jetCellKey.delete(jetId);
    }
    this.jetHistory.delete(jetId);
  }

  /**
   * Server-side lag compensation: interpolates a jet's exact recorded pose at `targetTimeMs`
   * from its 16-slot ring buffer (zero allocations), falling back to bounded kinematic
   * projection when `targetTimeMs` is newer than the latest sample.
   */
  private sampleJetPoseAt(
    jet: NetJetState,
    targetTimeMs: number
  ): { lat: number; lng: number; headingDeg: number } {
    if (!jet.flying || jet.speedKmh <= 0) {
      return { lat: jet.lat, lng: jet.lng, headingDeg: jet.headingDeg };
    }
    const ring = this.jetHistory.get(jet.id);
    if (!ring || ring.count === 0) {
      return estimateJetPos(jet, targetTimeMs);
    }

    const newestIdx = (ring.head - 1 + JET_HISTORY_SIZE) % JET_HISTORY_SIZE;
    const newest = ring.samples[newestIdx];
    if (targetTimeMs >= newest.timestampMs) {
      const elapsedSec = Math.min(0.25, (targetTimeMs - newest.timestampMs) / 1000);
      if (elapsedSec <= 0) {
        return { lat: newest.lat, lng: newest.lng, headingDeg: newest.headingDeg };
      }
      const headingMid = newest.headingDeg + newest.turnRateDegPerSec * elapsedSec * 0.5;
      const distMeters = ((newest.speedKmh * 1000) / 3600) * elapsedSec;
      const next = advanceCoords(newest.lat, newest.lng, headingMid, distMeters);
      return {
        lat: next.lat,
        lng: next.lng,
        headingDeg: wrapHeadingDeg(newest.headingDeg + newest.turnRateDegPerSec * elapsedSec),
      };
    }

    // Walk backward through chronological samples to bracket targetTimeMs
    let later = newest;
    for (let offset = 1; offset < ring.count; offset++) {
      const idx = (ring.head - 1 - offset + JET_HISTORY_SIZE * 2) % JET_HISTORY_SIZE;
      const earlier = ring.samples[idx];
      if (earlier.timestampMs <= targetTimeMs) {
        const span = Math.max(1, later.timestampMs - earlier.timestampMs);
        const alpha = Math.max(0, Math.min(1, (targetTimeMs - earlier.timestampMs) / span));
        const lat = earlier.lat + (later.lat - earlier.lat) * alpha;
        const lng = earlier.lng + shortestLngDelta(earlier.lng, later.lng) * alpha;
        const headingDeg = wrapHeadingDeg(
          earlier.headingDeg + shortestAngleDeltaDeg(earlier.headingDeg, later.headingDeg) * alpha
        );
        return { lat, lng, headingDeg };
      }
      later = earlier;
    }

    // Older than ring buffer -> return earliest available recorded sample
    return { lat: later.lat, lng: later.lng, headingDeg: later.headingDeg };
  }

  // ---- O(1) Territory Spatial Index ----

  private getTerritoryCellCoords(lat: number, lng: number): { latCell: number; lngCell: number } {
    return {
      latCell: Math.floor(lat / TERRITORY_GRID_CELL_DEG),
      lngCell: Math.floor(lng / TERRITORY_GRID_CELL_DEG),
    };
  }

  private getActivityBucketCoords(lat: number, lng: number): { latCell: number; lngCell: number } {
    return {
      latCell: Math.floor(lat / ACTIVITY_BUCKET_DEG),
      lngCell: Math.floor(lng / ACTIVITY_BUCKET_DEG),
    };
  }

  private updateHotBuckets(bucketKey: string): void {
    const existingIdx = this.topHotBuckets.indexOf(bucketKey);
    const bucket = this.activityBuckets.get(bucketKey);
    if (!bucket || bucket.count <= 0) {
      if (existingIdx >= 0) {
        this.topHotBuckets.splice(existingIdx, 1);
      }
      return;
    }

    if (existingIdx >= 0) {
      this.topHotBuckets.splice(existingIdx, 1);
    }

    let insertAt = this.topHotBuckets.length;
    for (let i = 0; i < this.topHotBuckets.length; i++) {
      const other = this.activityBuckets.get(this.topHotBuckets[i]);
      if (!other || bucket.count > other.count) {
        insertAt = i;
        break;
      }
    }
    this.topHotBuckets.splice(insertAt, 0, bucketKey);
    if (this.topHotBuckets.length > MAX_HOT_BUCKETS) {
      this.topHotBuckets.length = MAX_HOT_BUCKETS;
    }
  }

  private indexTerritory(terr: NetTerritory): void {
    this.unindexTerritory(terr.id);
    const { latCell, lngCell } = this.getTerritoryCellCoords(terr.centerLat, terr.centerLng);
    const key = `${latCell},${lngCell}`;
    let bucket = this.territoryGrid.get(key);
    if (!bucket) {
      bucket = new Set<string>();
      this.territoryGrid.set(key, bucket);
    }
    bucket.add(terr.id);
    this.territoryCellKey.set(terr.id, key);

    const { q, r } = latLngToHexAxial(terr.centerLat, terr.centerLng);
    const hKey = hexKey(q, r);
    this.territoryHexKey.set(terr.id, hKey);
    this.occupiedHexes.set(hKey, terr.id);

    const actCoords = this.getActivityBucketCoords(terr.centerLat, terr.centerLng);
    const actKey = `${actCoords.latCell},${actCoords.lngCell}`;
    let actBucket = this.activityBuckets.get(actKey);
    if (!actBucket) {
      actBucket = {
        key: actKey,
        latCell: actCoords.latCell,
        lngCell: actCoords.lngCell,
        count: 0,
        latSum: 0,
        lngSum: 0,
        sampleName: terr.name,
      };
      this.activityBuckets.set(actKey, actBucket);
    }
    actBucket.count += 1;
    actBucket.latSum += terr.centerLat;
    actBucket.lngSum += terr.centerLng;
    if (terr.name) {
      actBucket.sampleName = terr.name;
    }
    this.territoryActivityMeta.set(terr.id, {
      key: actKey,
      lat: terr.centerLat,
      lng: terr.centerLng,
    });
    this.updateHotBuckets(actKey);
  }

  private unindexTerritory(terrId: string): void {
    const key = this.territoryCellKey.get(terrId);
    if (key) {
      this.territoryCellKey.delete(terrId);
      const bucket = this.territoryGrid.get(key);
      if (bucket) {
        bucket.delete(terrId);
        if (bucket.size === 0) {
          this.territoryGrid.delete(key);
        }
      }
    }

    const hKey = this.territoryHexKey.get(terrId);
    if (hKey) {
      this.territoryHexKey.delete(terrId);
      if (this.occupiedHexes.get(hKey) === terrId) {
        this.occupiedHexes.delete(hKey);
      }
    }

    const actMeta = this.territoryActivityMeta.get(terrId);
    if (actMeta) {
      this.territoryActivityMeta.delete(terrId);
      const actBucket = this.activityBuckets.get(actMeta.key);
      if (actBucket) {
        actBucket.count -= 1;
        actBucket.latSum -= actMeta.lat;
        actBucket.lngSum -= actMeta.lng;
        if (actBucket.count <= 0) {
          this.activityBuckets.delete(actMeta.key);
        }
        this.updateHotBuckets(actMeta.key);
      }
    }
  }

  private findOpenLandSpotNear(
    anchorLat: number,
    anchorLng: number,
    userId: string,
    preferPerimeter: boolean
  ): { lat: number; lng: number } | null {
    const seed = this.spawnSeedSeq++;
    const ringsKm = preferPerimeter ? [10, 14, 18, 22, 26, 32] : [0, 8, 14, 20, 28, 36];
    const baseAngle = (seed % 8) * 45;
    for (const distKm of ringsKm) {
      if (distKm === 0) {
        if (
          isLandCoordinate(anchorLat, anchorLng) &&
          !this.findOverlappingTerritory(anchorLat, anchorLng, userId)
        ) {
          return { lat: anchorLat, lng: anchorLng };
        }
        continue;
      }
      for (let i = 0; i < 8; i++) {
        const bearing = (baseAngle + i * 45) % 360;
        const candidate = advanceCoords(anchorLat, anchorLng, bearing, distKm * 1000);
        if (
          isLandCoordinate(candidate.lat, candidate.lng) &&
          !this.findOverlappingTerritory(candidate.lat, candidate.lng, userId)
        ) {
          return candidate;
        }
      }
    }
    return null;
  }

  /**
   * O(1) active-zone land spawn picker for zero-friction guest play.
   * 1) Checks the 5x5 (~140 km) activity neighborhood around coarse edge geo.
   * 2) Falls back to the bounded top-16 hot buckets globally (preferring closest active zone).
   * 3) If the world is quiet, spawns on land near coarse edge geo or the closest default hub.
   * Every returned coordinate passes both the offline land mask and the 6 km overlap guard.
   */
  public suggestGuestSpawn(userId: string, approxGeo?: ApproxGeoHint): SuggestedSpawn {
    const hasGeo = Boolean(approxGeo && isValidCoord(approxGeo.lat, approxGeo.lng));

    // 1) Look for active gameplay near the guest's approximate region (5x5 O(1) bucket lookups)
    if (hasGeo && approxGeo) {
      const { latCell, lngCell } = this.getActivityBucketCoords(approxGeo.lat, approxGeo.lng);
      const totalLngBuckets = Math.round(360 / ACTIVITY_BUCKET_DEG);
      let bestLocal: ActivityBucket | null = null;
      let bestLocalDist = Infinity;

      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const wrappedLng =
            ((((lngCell + dx + totalLngBuckets / 2) % totalLngBuckets) + totalLngBuckets) %
              totalLngBuckets) -
            totalLngBuckets / 2;
          const b = this.activityBuckets.get(`${latCell + dy},${wrappedLng}`);
          if (!b || b.count <= 0) continue;
          const cLat = b.latSum / b.count;
          const cLng = b.lngSum / b.count;
          const dist = approxDistanceKm(approxGeo.lat, approxGeo.lng, cLat, cLng);
          if (
            !bestLocal ||
            b.count > bestLocal.count ||
            (b.count === bestLocal.count && dist < bestLocalDist)
          ) {
            bestLocal = b;
            bestLocalDist = dist;
          }
        }
      }

      if (bestLocal) {
        const cLat = bestLocal.latSum / bestLocal.count;
        const cLng = bestLocal.lngSum / bestLocal.count;
        const spot = this.findOpenLandSpotNear(cLat, cLng, userId, true);
        if (spot) {
          return {
            lat: spot.lat,
            lng: spot.lng,
            name: bestLocal.sampleName || approxGeo.city || 'Active Airspace',
            nearActivePlayers: true,
          };
        }
      }
    }

    // 2) Check bounded top-K hot buckets globally (O(MAX_HOT_BUCKETS) = O(1))
    let bestGlobal: ActivityBucket | null = null;
    let bestGlobalScore = -Infinity;
    for (const key of this.topHotBuckets) {
      const b = this.activityBuckets.get(key);
      if (!b || b.count <= 0) continue;
      if (!hasGeo || !approxGeo) {
        bestGlobal = b;
        break;
      }
      const cLat = b.latSum / b.count;
      const cLng = b.lngSum / b.count;
      const distKm = approxDistanceKm(approxGeo.lat, approxGeo.lng, cLat, cLng);
      // Prefer nearby active zones while still favoring busier hotspots
      const score = b.count * 250 - distKm * 0.2;
      if (score > bestGlobalScore) {
        bestGlobalScore = score;
        bestGlobal = b;
      }
    }

    if (bestGlobal) {
      const cLat = bestGlobal.latSum / bestGlobal.count;
      const cLng = bestGlobal.lngSum / bestGlobal.count;
      const spot = this.findOpenLandSpotNear(cLat, cLng, userId, true);
      if (spot) {
        return {
          lat: spot.lat,
          lng: spot.lng,
          name: bestGlobal.sampleName || 'Active Airspace',
          nearActivePlayers: true,
        };
      }
    }

    // 3) Quiet world: try coarse edge geo on land first
    if (hasGeo && approxGeo) {
      const spot = this.findOpenLandSpotNear(approxGeo.lat, approxGeo.lng, userId, false);
      if (spot) {
        return {
          lat: spot.lat,
          lng: spot.lng,
          name: approxGeo.city?.trim().slice(0, 48) || 'Regional Airspace',
          nearActivePlayers: false,
        };
      }
    }

    // 4) Fallback to the closest lively default land hub
    let chosenHub = DEFAULT_LAND_HUBS[0];
    if (hasGeo && approxGeo) {
      let bestDist = Infinity;
      for (const hub of DEFAULT_LAND_HUBS) {
        const d = approxDistanceKm(approxGeo.lat, approxGeo.lng, hub.lat, hub.lng);
        if (d < bestDist) {
          bestDist = d;
          chosenHub = hub;
        }
      }
    }
    const hubSpot =
      this.findOpenLandSpotNear(chosenHub.lat, chosenHub.lng, userId, false) ?? {
        lat: chosenHub.lat,
        lng: chosenHub.lng,
      };
    return {
      lat: hubSpot.lat,
      lng: hubSpot.lng,
      name: chosenHub.name,
      nearActivePlayers: false,
    };
  }

  private findOverlappingTerritory(
    centerLat: number,
    centerLng: number,
    excludeOwnerId: string
  ): NetTerritory | null {
    // Authoritative O(1) World Hex Grid cell check: adjacent hexes lock edge-to-edge cleanly,
    // while two players can never claim the same hex cell.
    const { q, r } = latLngToHexAxial(centerLat, centerLng);
    const occupyingId = this.occupiedHexes.get(hexKey(q, r));
    if (!occupyingId) return null;
    const terr = this.territories.get(occupyingId);
    if (!terr || terr.ownerId === excludeOwnerId) return null;
    return terr;
  }

  // ---- Account & Session Management ----

  public findAccountByEmail(email: string): UserAccount | null {
    return this.accountsByEmail.get(email.toLowerCase()) ?? null;
  }

  public findAccountById(userId: string): UserAccount | null {
    return this.accounts.get(userId) ?? null;
  }

  public findAccountByGoogleSub(googleSub: string): UserAccount | null {
    if (!googleSub) return null;
    return this.accountsByGoogleSub.get(googleSub) ?? null;
  }

  public createAccount(params: {
    email: string;
    callsign: string;
    passwordHash: string | null;
    googleSub?: string | null;
    authProvider: 'email' | 'google' | 'guest';
  }): UserAccount {
    const normalizedEmail = params.email.toLowerCase();
    const existing = this.accountsByEmail.get(normalizedEmail);
    if (existing) {
      return existing;
    }
    const now = Date.now();
    const id = `u_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const account: UserAccount = {
      id,
      email: normalizedEmail,
      callsign: params.callsign,
      passwordHash: params.passwordHash,
      googleSub: params.googleSub ?? null,
      authProvider: params.authProvider,
      nextJetSeq: 2,
      activeAircraftId: DEFAULT_AIRCRAFT_ID,
      activeSkinId: DEFAULT_SKIN_ID,
      createdAtMs: now,
    };
    this.accounts.set(account.id, account);
    this.accountsByEmail.set(account.email, account);
    if (account.googleSub) {
      this.accountsByGoogleSub.set(account.googleSub, account);
    }
    if (account.authProvider === 'guest') {
      this.offlineGuestExpiryMs.set(account.id, now + this.config.fleet.guestIdleTtlMs);
    }
    this.persistence.saveAccount(account);
    return account;
  }

  /**
   * Promotes an existing guest account into a permanent email or Google account in-place.
   * Keeps the exact same user ID, active WebSocket, territories, and jets intact.
   */
  public promoteGuestAccount(
    userId: string,
    params: {
      email: string;
      callsign: string;
      passwordHash: string | null;
      googleSub?: string | null;
      authProvider: 'email' | 'google';
    }
  ): UserAccount | null {
    const account = this.accounts.get(userId);
    if (!account || account.authProvider !== 'guest') return null;

    const normalizedEmail = params.email.toLowerCase();
    const emailOwner = this.accountsByEmail.get(normalizedEmail);
    if (emailOwner && emailOwner.id !== account.id) {
      return null;
    }
    if (params.googleSub) {
      const subOwner = this.accountsByGoogleSub.get(params.googleSub);
      if (subOwner && subOwner.id !== account.id) {
        return null;
      }
    }

    const oldEmail = account.email.toLowerCase();
    this.accountsByEmail.delete(oldEmail);

    account.email = normalizedEmail;
    account.callsign = params.callsign;
    account.passwordHash = params.passwordHash;
    account.googleSub = params.googleSub ?? null;
    account.authProvider = params.authProvider;

    this.accountsByEmail.set(normalizedEmail, account);
    if (account.googleSub) {
      this.accountsByGoogleSub.set(account.googleSub, account);
    }
    this.offlineGuestExpiryMs.delete(account.id);
    this.persistence.saveAccount(account);

    for (const terr of this.territories.values()) {
      if (terr.ownerId === account.id) {
        terr.ownerCallsign = account.callsign;
        this.persistence.saveTerritory(terr);
      }
    }
    for (const jet of this.jets.values()) {
      if (jet.ownerId === account.id) {
        jet.ownerCallsign = account.callsign;
        this.persistence.saveJet(jet);
        this.broadcastExcept(account.id, { type: 'JET_STATE', jet });
      }
    }

    return account;
  }

  /**
   * Authoritatively updates an account's active aircraft & livery skin in O(1)
   * (catalog Map lookup), stamps all owned jets, persists, and broadcasts.
   */
  public updateAccountLoadout(
    userId: string,
    aircraftId: string,
    skinId: string
  ): UserAccount | null {
    if (!isValidAircraftSkin(aircraftId, skinId)) {
      return null;
    }
    const account = this.accounts.get(userId);
    if (!account) return null;

    account.activeAircraftId = aircraftId;
    account.activeSkinId = skinId;
    this.persistence.saveAccount(account);

    for (const jet of this.jets.values()) {
      if (jet.ownerId !== account.id) continue;
      jet.aircraftId = aircraftId;
      jet.skinId = skinId;
      this.persistence.saveJet(jet);
    }

    this.broadcastAll({
      type: 'LOADOUT_UPDATED',
      playerId: account.id,
      aircraftId,
      skinId,
    });

    return account;
  }

  private getValidatedAccountLoadout(account: UserAccount): {
    aircraftId: string;
    skinId: string;
  } {
    const rawAircraft = account.activeAircraftId ?? DEFAULT_AIRCRAFT_ID;
    const rawSkin = account.activeSkinId ?? DEFAULT_SKIN_ID;
    if (isValidAircraftSkin(rawAircraft, rawSkin)) {
      return { aircraftId: rawAircraft, skinId: rawSkin };
    }
    return { aircraftId: DEFAULT_AIRCRAFT_ID, skinId: DEFAULT_SKIN_ID };
  }

  /**
   * O(offline guests) cleanup: removes unsaved guest accounts that have been offline
   * longer than GUEST_IDLE_TTL_MS along with their sessions, territories, and jets.
   */
  public pruneExpiredGuests(nowMs: number = Date.now()): number {
    this.lastGuestPruneMs = nowMs;
    let pruned = 0;
    for (const [userId, expiresAt] of this.offlineGuestExpiryMs) {
      if (expiresAt > nowMs) continue;
      if (this.connected.has(userId)) {
        this.offlineGuestExpiryMs.delete(userId);
        continue;
      }
      const account = this.accounts.get(userId);
      this.offlineGuestExpiryMs.delete(userId);
      if (!account || account.authProvider !== 'guest') continue;

      this.accounts.delete(userId);
      this.accountsByEmail.delete(account.email.toLowerCase());
      if (account.googleSub) {
        this.accountsByGoogleSub.delete(account.googleSub);
      }
      for (const [tokenHash, sess] of this.sessions) {
        if (sess.userId === userId) {
          this.sessions.delete(tokenHash);
        }
      }
      this.persistence.deleteSessionsForUser(userId);

      for (const [terrId, terr] of this.territories) {
        if (terr.ownerId === userId) {
          this.territories.delete(terrId);
          this.unindexTerritory(terrId);
          this.persistence.deleteTerritory(terrId);
        }
      }
      for (const [jetId, jet] of this.jets) {
        if (jet.ownerId === userId) {
          this.jets.delete(jetId);
          this.unindexJet(jetId);
          this.jetAmmo.delete(jetId);
          this.persistence.deleteJet(jetId);
          this.broadcastAll({ type: 'JET_DELETED', jetId, ownerId: userId });
        }
      }
      this.persistence.deleteAccount(userId);
      pruned++;
    }
    return pruned;
  }

  public createSession(tokenHash: string, userId: string, expiresAtMs: number): void {
    const session: UserSession = { tokenHash, userId, expiresAtMs };
    this.sessions.set(tokenHash, session);
    this.persistence.saveSession(session);
  }

  public getAccountBySessionHash(tokenHash: string, nowMs: number): UserAccount | null {
    const session = this.sessions.get(tokenHash);
    if (!session) return null;
    if (session.expiresAtMs <= nowMs) {
      this.sessions.delete(tokenHash);
      this.persistence.deleteSession(tokenHash);
      return null;
    }
    return this.accounts.get(session.userId) ?? null;
  }

  public deleteSession(tokenHash: string): void {
    this.sessions.delete(tokenHash);
    this.persistence.deleteSession(tokenHash);
  }

  /**
   * Caches an account authenticated externally (e.g. Cloudflare D1) in memory
   * for live combat & WebSocket sessions without duplicating it into DO SQLite.
   */
  public syncExternalAccount(account: UserAccount): void {
    const prev = this.accounts.get(account.id);
    if (prev) {
      this.accountsByEmail.delete(prev.email.toLowerCase());
      if (prev.googleSub) this.accountsByGoogleSub.delete(prev.googleSub);
    }
    const merged: UserAccount = {
      ...account,
      nextJetSeq: Math.max(account.nextJetSeq, prev?.nextJetSeq ?? 2),
      activeAircraftId: account.activeAircraftId ?? prev?.activeAircraftId ?? DEFAULT_AIRCRAFT_ID,
      activeSkinId: account.activeSkinId ?? prev?.activeSkinId ?? DEFAULT_SKIN_ID,
    };
    this.accounts.set(merged.id, merged);
    this.accountsByEmail.set(merged.email.toLowerCase(), merged);
    if (merged.googleSub) {
      this.accountsByGoogleSub.set(merged.googleSub, merged);
    }
    if (merged.authProvider !== 'guest') {
      this.offlineGuestExpiryMs.delete(merged.id);
    }

    if (prev && prev.callsign !== merged.callsign) {
      for (const terr of this.territories.values()) {
        if (terr.ownerId === merged.id) {
          terr.ownerCallsign = merged.callsign;
          this.persistence.saveTerritory(terr);
        }
      }
      for (const jet of this.jets.values()) {
        if (jet.ownerId === merged.id) {
          jet.ownerCallsign = merged.callsign;
          this.persistence.saveJet(jet);
          this.broadcastExcept(merged.id, { type: 'JET_STATE', jet });
        }
      }
    }
  }

  // ---- Connection Lifecycle ----

  public getOnlineCount(): number {
    return this.connected.size;
  }

  public hasConnectedClients(): boolean {
    return this.connected.size > 0;
  }

  public hasActiveBullets(): boolean {
    return this.activeBullets.length > 0;
  }

  public hasDisconnectedAirborneJets(): boolean {
    for (const j of this.jets.values()) {
      if (isBotOwnerId(j.ownerId)) continue;
      if (j.flying && !this.connected.has(j.ownerId)) {
        return true;
      }
    }
    return false;
  }

  public hasRepairingJets(): boolean {
    for (const j of this.jets.values()) {
      if (isBotOwnerId(j.ownerId)) continue;
      if (!j.flying && j.hp > 0 && j.hp < j.maxHp) {
        return true;
      }
    }
    return false;
  }

  public hasPendingDisconnectCleanup(): boolean {
    return this.pendingDisconnectCleanupMs.size > 0;
  }

  public getNextDisconnectCleanupMs(): number | null {
    let earliest: number | null = null;
    for (const ts of this.pendingDisconnectCleanupMs.values()) {
      if (earliest === null || ts < earliest) {
        earliest = ts;
      }
    }
    return earliest;
  }

  public hasActiveBotsOrMissions(): boolean {
    return this.connected.size > 0 && (this.activeBots.size > 0 || this.playerBotMissions.size > 0);
  }

  public hasActiveSimulation(): boolean {
    return (
      this.activeBullets.length > 0 ||
      this.hasActiveBotsOrMissions() ||
      this.hasDisconnectedAirborneJets() ||
      this.hasRepairingJets() ||
      this.pendingDisconnectCleanupMs.size > 0
    );
  }

  private sendTo(socket: ClientSocket, msg: ServerMessage): void {
    try {
      socket.send(JSON.stringify(msg));
    } catch {
      // Ignore broken socket
    }
  }

  private broadcastAll(msg: ServerMessage): void {
    const payload = JSON.stringify(msg);
    for (const sock of this.connected.values()) {
      try {
        sock.send(payload);
      } catch {
        // Ignore broken socket
      }
    }
  }

  private broadcastExcept(excludeUserId: string, msg: ServerMessage): void {
    const payload = JSON.stringify(msg);
    for (const [uid, sock] of this.connected) {
      if (uid === excludeUserId) continue;
      try {
        sock.send(payload);
      } catch {
        // Ignore broken socket
      }
    }
  }

  public handleConnect(
    userId: string,
    socket: ClientSocket,
    serverInfo?: ServerInfo,
    approxGeo?: ApproxGeoHint
  ): void {
    const account = this.accounts.get(userId);
    if (!account) {
      socket.close?.(4001, 'Unauthorized');
      return;
    }

    const prev = this.connected.get(userId);
    // Register the new socket BEFORE closing the old one so prev's close handler
    // sees a different socketId and never triggers disconnect return-to-base.
    this.connected.set(userId, socket);
    this.offlineGuestExpiryMs.delete(userId);
    this.pendingDisconnectCleanupMs.delete(userId);
    this.socketRateLimits.set(userId, {
      tokens: this.config.server.wsRateBurst,
      lastRefillMs: Date.now(),
      violations: 0,
    });
    if (prev && prev.id !== socket.id) {
      try {
        prev.close?.(4000, 'Replaced by new session');
      } catch {
        // Ignore
      }
    }

    const ownTerritories: NetTerritory[] = [];
    const otherTerritories: NetTerritory[] = [];
    for (const t of this.territories.values()) {
      if (t.ownerId === userId) {
        ownTerritories.push(t);
      } else {
        otherTerritories.push(t);
      }
    }

    const ownJets: NetJetState[] = [];
    const otherJets: NetJetState[] = [];
    for (const j of this.jets.values()) {
      if (j.ownerId === userId) {
        ownJets.push(j);
      } else {
        otherJets.push(j);
      }
    }

    const suggestedSpawn =
      ownTerritories.length === 0 ? this.suggestGuestSpawn(userId, approxGeo) : undefined;

    const loadout = this.getValidatedAccountLoadout(account);
    const nowConnect = Date.now();
    const anchor = ownJets[0]
      ? { lat: ownJets[0].lat, lng: ownJets[0].lng }
      : ownTerritories[0]
        ? { lat: ownTerritories[0].centerLat, lng: ownTerritories[0].centerLng }
        : null;
    if (anchor) {
      this.updateOnlinePlayerBucket(userId, anchor.lat, anchor.lng);
      this.ensureBotMissionScheduled(userId, nowConnect);
    }
    this.sendTo(socket, {
      type: 'WELCOME',
      playerId: account.id,
      callsign: account.callsign,
      email: account.email,
      activeAircraftId: loadout.aircraftId,
      activeSkinId: loadout.skinId,
      serverTimeMs: nowConnect,
      onlineCount: this.connected.size,
      config: toClientGameConfig(this.config),
      ...(serverInfo ? { serverInfo } : {}),
      ...(suggestedSpawn ? { suggestedSpawn } : {}),
      ownTerritories,
      ownJets,
      territories: otherTerritories,
      jets: otherJets,
    });
  }

  public disconnectUser(userId: string): void {
    const sock = this.connected.get(userId);
    if (sock) {
      this.handleDisconnect(userId, sock.id);
      try {
        sock.close?.(1000, 'Logged out');
      } catch {
        // Ignore
      }
    }
  }

  /**
   * Upon disconnect, keep all owned territories and jets intact, and automatically
   * route every airborne jet owned by this player back to its home base to land.
   */
  public handleDisconnect(userId: string, socketId: string): void {
    const current = this.connected.get(userId);
    if (!current || current.id !== socketId) return;
    this.connected.delete(userId);
    this.socketRateLimits.delete(userId);
    this.lastChatAtMs.delete(userId);
    this.removeOnlinePlayerBucket(userId);
    this.despawnBotsForPlayer(userId);
    this.playerBotMissions.delete(userId);

    const now = Date.now();
    const account = this.accounts.get(userId);
    if (account?.authProvider === 'guest') {
      this.offlineGuestExpiryMs.set(userId, now + this.config.fleet.guestIdleTtlMs);
    }
    let hasWorldEntities = false;
    for (const t of this.territories.values()) {
      if (t.ownerId === userId) {
        hasWorldEntities = true;
        break;
      }
    }
    for (const jet of this.jets.values()) {
      if (jet.ownerId !== userId) continue;
      hasWorldEntities = true;
      if (!jet.flying) continue;

      const home = this.pickReturnHomeTerritory(userId, jet);
      if (home) {
        jet.waypoint = {
          lat: home.centerLat,
          lng: home.centerLng,
          orbitRadiusKm: 0,
          phase: 'landing',
        };
      }
      jet.speedKmh = this.config.flight.minCruiseSpeedKmh;
      jet.boostPhase = 'ready';
      jet.timestampMs = now;
      this.persistence.saveJet(jet);

      this.broadcastExcept(userId, {
        type: 'JET_STATE',
        jet,
      });
    }
    if (hasWorldEntities) {
      this.pendingDisconnectCleanupMs.set(userId, now + this.config.fleet.disconnectGraceMs);
    }

    this.broadcastExcept(userId, {
      type: 'PLAYER_LEFT',
      playerId: userId,
      onlineCount: this.connected.size,
    });
  }

  private pickReturnHomeTerritory(userId: string, jet: NetJetState): NetTerritory | null {
    let best: NetTerritory | null = null;
    let bestDist = Infinity;
    for (const t of this.territories.values()) {
      if (t.ownerId !== userId) continue;
      const d = approxDistanceKm(jet.lat, jet.lng, t.centerLat, t.centerLng);
      if (d < bestDist) {
        bestDist = d;
        best = t;
      }
    }
    return best;
  }

  // ---- Incoming Client Messages ----

  private countOwnedJets(ownerId: string): number {
    let count = 0;
    for (const j of this.jets.values()) {
      if (j.ownerId === ownerId) count++;
    }
    return count;
  }

  private countOwnedTerritories(ownerId: string): number {
    let count = 0;
    for (const t of this.territories.values()) {
      if (t.ownerId === ownerId) count++;
    }
    return count;
  }

  private consumeServerAmmo(jetId: string, nowMs: number): boolean {
    const maxAmmo = this.config.weapons.bulletMaxAmmo;
    const refillAmount = this.config.weapons.bulletRefillAmount;
    const refillIntervalMs = this.limits.bulletRefillIntervalMs;
    const minFireIntervalMs = this.config.weapons.bulletMinFireIntervalMs;

    let state = this.jetAmmo.get(jetId);
    if (!state) {
      state = { ammo: maxAmmo, lastRefillMs: nowMs, lastShotMs: 0 };
      this.jetAmmo.set(jetId, state);
    }

    if (nowMs - state.lastShotMs < minFireIntervalMs) {
      return false;
    }

    if (state.ammo < maxAmmo) {
      const elapsed = nowMs - state.lastRefillMs;
      const ticks = Math.floor(elapsed / refillIntervalMs);
      if (ticks > 0) {
        state.ammo = Math.min(maxAmmo, state.ammo + ticks * refillAmount);
        state.lastRefillMs += ticks * refillIntervalMs;
      }
    } else {
      state.lastRefillMs = nowMs;
    }

    if (state.ammo <= 0) {
      return false;
    }

    if (state.ammo === maxAmmo) {
      state.lastRefillMs = nowMs;
    }
    state.ammo -= 1;
    state.lastShotMs = nowMs;
    return true;
  }

  private consumeWsRateToken(userId: string, nowMs: number): boolean {
    const burst = this.config.server.wsRateBurst;
    const refillPerSec = this.config.server.wsRateRefillPerSec;
    const maxViolations = this.config.server.wsRateMaxViolations;

    let state = this.socketRateLimits.get(userId);
    if (!state) {
      state = { tokens: burst, lastRefillMs: nowMs, violations: 0 };
      this.socketRateLimits.set(userId, state);
    }

    const elapsedSec = Math.max(0, (nowMs - state.lastRefillMs) / 1000);
    if (elapsedSec > 0) {
      state.tokens = Math.min(burst, state.tokens + elapsedSec * refillPerSec);
      state.lastRefillMs = nowMs;
    }

    if (state.tokens >= 1) {
      state.tokens -= 1;
      if (state.tokens >= burst * 0.5 && state.violations > 0) {
        state.violations = Math.max(0, state.violations - 1);
      }
      return true;
    }

    state.violations += 1;
    if (state.violations >= maxViolations) {
      this.kickFloodingSocket(userId);
    }
    return false;
  }

  private penalizeWsMalformed(userId: string): void {
    const state = this.socketRateLimits.get(userId);
    if (!state) return;
    const weight = this.config.server.wsMalformedViolationWeight;
    state.tokens = Math.max(0, state.tokens - weight);
    state.violations += weight;
    if (state.violations >= this.config.server.wsRateMaxViolations) {
      this.kickFloodingSocket(userId);
    }
  }

  private kickFloodingSocket(userId: string): void {
    const sock = this.connected.get(userId);
    if (sock) {
      this.handleDisconnect(userId, sock.id);
      try {
        sock.close?.(4008, 'Rate limit exceeded');
      } catch {
        // Ignore broken socket
      }
    }
  }

  public handleMessage(userId: string, raw: string): void {
    const account = this.accounts.get(userId);
    if (!account) return;
    if (!this.connected.has(userId)) return;

    const now = Date.now();
    // O(1) per-socket token-bucket flood guard runs BEFORE JSON.parse so attackers
    // cannot burn server CPU or broadcast bandwidth with packet/garbage storms.
    if (!this.consumeWsRateToken(userId, now)) return;

    if (typeof raw !== 'string' || raw.length > this.config.server.maxWsMessageBytes) {
      this.penalizeWsMalformed(userId);
      return;
    }

    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      this.penalizeWsMalformed(userId);
      return;
    }
    if (!msg || typeof msg !== 'object') {
      this.penalizeWsMalformed(userId);
      return;
    }

    if (msg.type === 'JOIN') {
      if (!isValidTerritoryPayload(msg.territory) || !Array.isArray(msg.jets)) return;

      const existingTerr = this.territories.get(msg.territory.id);
      // Never allow overwriting another player's territory
      if (existingTerr && existingTerr.ownerId !== account.id) {
        const sock = this.connected.get(userId);
        if (sock) {
          this.sendTo(sock, {
            type: 'JOIN_REJECTED',
            reason: 'overlap',
            territoryId: msg.territory.id,
            conflictingTerritory: existingTerr,
          });
        }
        return;
      }
      // Allow registered users with a single starter base to relocate it cleanly;
      // otherwise only allow claiming a new starter territory when owning 0 territories.
      const ownedCount = this.countOwnedTerritories(account.id);
      const isRelocate =
        Boolean(msg.relocate) &&
        !existingTerr &&
        account.authProvider !== 'guest' &&
        ownedCount === 1;
      if (!existingTerr && !isRelocate && ownedCount > 0) return;

      // Authoritatively snap every new territory to the canonical World Hex Grid cell
      const snappedHex = existingTerr
        ? null
        : snapToWorldHex(msg.territory.centerLat, msg.territory.centerLng);

      // Authoritative O(1) offline land check: bases can only be placed on land, never on ocean/sea/major lakes
      if (
        !existingTerr &&
        snappedHex &&
        (!isLandCoordinate(msg.territory.centerLat, msg.territory.centerLng) ||
          !isLandCoordinate(snappedHex.centerLat, snappedHex.centerLng))
      ) {
        const sock = this.connected.get(userId);
        if (sock) {
          this.sendTo(sock, {
            type: 'JOIN_REJECTED',
            reason: 'water',
            territoryId: msg.territory.id,
          });
        }
        return;
      }

      // Authoritative O(1) hex-cell overlap check: prevents two simultaneous JOINs from claiming the same hex
      if (!existingTerr && snappedHex) {
        const conflict = this.findOverlappingTerritory(
          snappedHex.centerLat,
          snappedHex.centerLng,
          account.id
        );
        if (conflict) {
          const sock = this.connected.get(userId);
          if (sock) {
            this.sendTo(sock, {
              type: 'JOIN_REJECTED',
              reason: 'overlap',
              territoryId: msg.territory.id,
              conflictingTerritory: conflict,
            });
          }
          return;
        }
      }

      let replacedTerritoryId: string | undefined;
      if (isRelocate) {
        for (const oldTerr of this.territories.values()) {
          if (oldTerr.ownerId === account.id) {
            replacedTerritoryId = oldTerr.id;
            this.territories.delete(oldTerr.id);
            this.unindexTerritory(oldTerr.id);
            this.persistence.deleteTerritory(oldTerr.id);
            break;
          }
        }
      }

      const nextCallsign = sanitizeJetCallsign(msg.callsign, account.callsign);
      if (nextCallsign !== account.callsign) {
        account.callsign = nextCallsign;
        this.persistence.saveAccount(account);
      }

      const terr: NetTerritory = existingTerr
        ? { ...existingTerr, ownerCallsign: account.callsign }
        : {
            ...msg.territory,
            centerLat: snappedHex!.centerLat,
            centerLng: snappedHex!.centerLng,
            ring: snappedHex!.ring,
            areaKm2: snappedHex!.areaKm2,
            name: msg.territory.name.trim().slice(0, 64) || 'Home Base',
            ownerId: account.id,
            ownerCallsign: account.callsign,
          };
      this.territories.set(terr.id, terr);
      this.indexTerritory(terr);
      this.persistence.saveTerritory(terr);

      const joinedJets: NetJetState[] = [];
      if (isRelocate) {
        for (const existingJet of this.jets.values()) {
          if (existingJet.ownerId !== account.id) continue;
          existingJet.parentTerritoryId = terr.id;
          existingJet.ownerCallsign = account.callsign;
          if (!existingJet.flying) {
            existingJet.lat = terr.centerLat;
            existingJet.lng = terr.centerLng;
            existingJet.landedTerritoryId = terr.id;
          } else if (existingJet.waypoint?.phase === 'landing') {
            existingJet.waypoint = {
              ...existingJet.waypoint,
              lat: terr.centerLat,
              lng: terr.centerLng,
            };
          }
          existingJet.timestampMs = now;
          this.persistence.saveJet(existingJet);
          joinedJets.push(existingJet);
        }
      } else {
        let ownedJetsCount = this.countOwnedJets(account.id);
        const maxOwnedJets = this.config.fleet.maxOwnedJets;
        for (const j of msg.jets.slice(0, maxOwnedJets)) {
          if (!j || typeof j.id !== 'string' || j.id.length === 0 || j.id.length > 96) continue;
          if (!isValidCoord(j.lat, j.lng) || !isFiniteNum(j.headingDeg)) continue;

          const existing = this.jets.get(j.id);
          if (existing) {
            if (existing.ownerId === account.id) {
              // Never overwrite an already-persisted jet with a stale JOIN replay
              joinedJets.push(existing);
            }
            continue;
          }
          if (ownedJetsCount >= maxOwnedJets) break;

          const flying = Boolean(j.flying);
          const speedKmh =
            flying && isFiniteNum(j.speedKmh)
              ? Math.max(0, Math.min(this.limits.maxJetSpeedKmh, j.speedKmh))
              : 0;
          const loadout = this.getValidatedAccountLoadout(account);
          const stamped: NetJetState = {
            id: j.id,
            ownerId: account.id,
            ownerCallsign: account.callsign,
            parentTerritoryId: terr.id,
            label:
              typeof j.label === 'string' && j.label.trim()
                ? j.label.trim().slice(0, 12)
                : `J${ownedJetsCount + 1}`,
            lat: flying ? j.lat : terr.centerLat,
            lng: flying ? j.lng : terr.centerLng,
            headingDeg: wrapHeadingDeg(j.headingDeg),
            speedKmh,
            turnRateDegPerSec: 0,
            flying,
            landedTerritoryId: flying ? null : terr.id,
            pitStopTimerSec: null,
            hp: this.config.fleet.defaultMaxHp,
            maxHp: this.config.fleet.defaultMaxHp,
            boostPhase: 'ready',
            boostTimerSec: this.config.flight.boostDurationSec,
            waypoint: null,
            aircraftId: loadout.aircraftId,
            skinId: loadout.skinId,
            timestampMs: now,
          };
          this.jets.set(stamped.id, stamped);
          this.indexJet(stamped, stamped.flying ? now : undefined);
          this.persistence.saveJet(stamped);
          joinedJets.push(stamped);
          ownedJetsCount++;
        }
      }
      account.nextJetSeq = Math.max(account.nextJetSeq, joinedJets.length + 1);
      this.persistence.saveAccount(account);

      this.broadcastExcept(account.id, {
        type: 'PLAYER_JOINED',
        playerId: account.id,
        callsign: account.callsign,
        onlineCount: this.connected.size,
        territory: terr,
        jets: joinedJets,
        ...(replacedTerritoryId ? { replacedTerritoryId } : {}),
      });
      this.updateOnlinePlayerBucket(account.id, terr.centerLat, terr.centerLng);
      this.ensureBotMissionScheduled(account.id, now);
    } else if (msg.type === 'JET_UPDATE') {
      const j = msg.jet;
      if (!j || typeof j !== 'object' || typeof j.id !== 'string' || j.id.length === 0 || j.id.length > 96) {
        return;
      }
      if (
        !isValidCoord(j.lat, j.lng) ||
        !isFiniteNum(j.headingDeg) ||
        !isFiniteNum(j.speedKmh) ||
        !isFiniteNum(j.turnRateDegPerSec) ||
        !isFiniteNum(j.boostTimerSec) ||
        !isValidWaypoint(j.waypoint)
      ) {
        return;
      }

      const prev = this.jets.get(j.id);
      if (prev && prev.ownerId !== account.id) return;

      const flying = Boolean(j.flying);
      const speedKmh = flying ? Math.max(0, Math.min(this.limits.maxJetSpeedKmh, j.speedKmh)) : 0;
      const maxTurnRate = this.config.server.maxTurnRateDegPerSec;
      const turnRateDegPerSec = flying
        ? Math.max(-maxTurnRate, Math.min(maxTurnRate, j.turnRateDegPerSec))
        : 0;
      const boostPhase =
        j.boostPhase === 'boosting' || j.boostPhase === 'cooldown' ? j.boostPhase : 'ready';
      const maxBoostTimer = Math.max(
        this.config.flight.boostDurationSec,
        this.config.flight.boostCooldownSec
      ) + 5;
      const boostTimerSec = Math.max(0, Math.min(maxBoostTimer, j.boostTimerSec));

      if (!prev) {
        // Only allow creating a brand-new wingman if parked near an owned territory and below fleet cap
        if (flying) return;
        if (this.countOwnedJets(account.id) >= this.config.fleet.maxOwnedJets) return;
        const parentTerr = this.territories.get(j.parentTerritoryId);
        if (!parentTerr || parentTerr.ownerId !== account.id) return;
        if (approxDistanceKm(j.lat, j.lng, parentTerr.centerLat, parentTerr.centerLng) > 2.5) return;
      } else if (prev.flying && flying) {
        // Reject impossible teleportation jumps while airborne
        const elapsedSec = Math.max(0.05, (now - prev.timestampMs) / 1000);
        const maxPlausibleKm = (this.limits.maxJetSpeedKmh / 3600) * elapsedSec * 1.6 + 2.5;
        const jumpKm = approxDistanceKm(prev.lat, prev.lng, j.lat, j.lng);
        if (jumpKm > maxPlausibleKm) {
          return;
        }
      }

      let landedTerritoryId: string | null = null;
      if (!flying && typeof j.landedTerritoryId === 'string') {
        const landedTerr = this.territories.get(j.landedTerritoryId);
        if (landedTerr && landedTerr.ownerId === account.id) {
          landedTerritoryId = landedTerr.id;
        }
      }

      const loadout = this.getValidatedAccountLoadout(account);
      const stamped: NetJetState = {
        id: j.id,
        ownerId: account.id,
        ownerCallsign: account.callsign,
        parentTerritoryId: prev?.parentTerritoryId ?? j.parentTerritoryId,
        label: prev?.label ?? (typeof j.label === 'string' && j.label.trim() ? j.label.trim().slice(0, 12) : 'J1'),
        lat: j.lat,
        lng: j.lng,
        headingDeg: wrapHeadingDeg(j.headingDeg),
        speedKmh,
        turnRateDegPerSec,
        flying,
        landedTerritoryId,
        pitStopTimerSec: null,
        hp: prev ? prev.hp : 100,
        maxHp: prev ? prev.maxHp : 100,
        boostPhase,
        boostTimerSec,
        waypoint: flying ? j.waypoint ?? null : null,
        aircraftId: loadout.aircraftId,
        skinId: loadout.skinId,
        timestampMs: now,
      };
      this.jets.set(stamped.id, stamped);
      this.indexJet(stamped, stamped.flying ? now : undefined);
      this.persistence.saveJet(stamped);
      this.updateOnlinePlayerBucket(account.id, stamped.lat, stamped.lng);
      if (stamped.flying) {
        this.ensureBotMissionScheduled(account.id, now);
      }

      this.broadcastExcept(account.id, {
        type: 'JET_STATE',
        jet: stamped,
      });
    } else if (msg.type === 'SHOT_FIRED') {
      const s = msg.shot;
      if (!s || typeof s !== 'object' || typeof s.jetId !== 'string') return;
      if (!isFiniteNum(s.headingDeg) || !isFiniteNum(s.speedKmh)) return;

      const shooterJet = this.jets.get(s.jetId);
      if (!shooterJet || shooterJet.ownerId !== account.id || !shooterJet.flying || shooterJet.hp <= 0) {
        return;
      }
      if (!this.consumeServerAmmo(shooterJet.id, now)) {
        return;
      }

      // Anchor bullet origin to the shooter jet's authoritative server position
      const est = estimateJetPos(shooterJet, now);
      let originLat = est.lat;
      let originLng = est.lng;
      if (isValidCoord(s.lat, s.lng) && approxDistanceKm(est.lat, est.lng, s.lat, s.lng) <= 2.5) {
        originLat = s.lat;
        originLng = s.lng;
      }

      const clampedSpeed = Math.max(
        this.config.weapons.bulletMinSpeedKmh,
        Math.min(this.limits.bulletMaxSpeedKmh, s.speedKmh)
      );
      const headingDeg = wrapHeadingDeg(s.headingDeg);

      // Lag-compensation rewind window anchored to shooter's live RTT (strictly capped <= 250ms)
      const reportedRttMs =
        typeof s.rttMs === 'number' && Number.isFinite(s.rttMs)
          ? Math.max(0, Math.min(400, s.rttMs))
          : 0;
      const rewindMs =
        reportedRttMs > 0
          ? Math.min(MAX_LAG_COMP_REWIND_MS, Math.round(reportedRttMs * 0.5 + 35))
          : 0;

      const stampedShot: NetShotEvent = {
        ownerId: account.id,
        jetId: shooterJet.id,
        lat: originLat,
        lng: originLng,
        headingDeg,
        speedKmh: clampedSpeed,
        timestampMs: now,
      };
      this.broadcastExcept(account.id, {
        type: 'SHOT_FIRED',
        shot: stampedShot,
      });

      // Reset stale lastSimMs when waking simulation from idle so Tick 1 never teleports bullets
      if (!this.hasActiveSimulation()) {
        this.lastSimMs = now;
      }

      const bullet: ServerBullet = {
        ownerId: account.id,
        attackerCallsign: account.callsign,
        jetId: stampedShot.jetId,
        lat: stampedShot.lat,
        lng: stampedShot.lng,
        headingDeg: stampedShot.headingDeg,
        speedKmh: stampedShot.speedKmh,
        traveledKm: 0,
        maxRangeKm: this.config.weapons.bulletMaxRangeKm,
        damage: this.config.weapons.bulletDamage,
        rewindMs,
      };

      // Immediate zero-delay catchup step for one-way shot travel time so close/medium hits
      // register on the exact millisecond SHOT_FIRED arrives instead of waiting for setInterval.
      const leadSec = reportedRttMs > 0 ? Math.min(0.12, Math.max(0.016, reportedRttMs / 2000)) : 0.016;
      let bulletAlive = true;
      let remainingLead = leadSec;
      while (remainingLead > 1e-4 && bulletAlive) {
        const sliceSec = Math.min(0.033, remainingLead);
        remainingLead -= sliceSec;
        bulletAlive = this.stepSingleBullet(bullet, now, sliceSec);
      }

      if (bulletAlive) {
        this.activeBullets.push(bullet);
      }
    } else if (msg.type === 'DELETE_JET') {
      if (typeof msg.jetId !== 'string') return;
      const jet = this.jets.get(msg.jetId);
      if (!jet || jet.ownerId !== account.id || jet.flying) return;

      if (this.countOwnedJets(account.id) <= 1) return;

      this.jets.delete(jet.id);
      this.unindexJet(jet.id);
      this.jetAmmo.delete(jet.id);
      this.persistence.deleteJet(jet.id);
      this.broadcastExcept(account.id, {
        type: 'JET_DELETED',
        jetId: jet.id,
        ownerId: account.id,
      });
    } else if (msg.type === 'SET_LOADOUT') {
      if (typeof msg.aircraftId !== 'string' || typeof msg.skinId !== 'string') return;
      if (!isValidAircraftSkin(msg.aircraftId, msg.skinId)) return;
      this.updateAccountLoadout(account.id, msg.aircraftId, msg.skinId);
    } else if (msg.type === 'PING') {
      if (!isFiniteNum(msg.clientTimeMs)) return;
      const sock = this.connected.get(userId);
      if (!sock) return;
      this.sendTo(sock, {
        type: 'PONG',
        clientTimeMs: msg.clientTimeMs,
        serverTimeMs: now,
      });
    } else if (msg.type === 'CHAT') {
      if (typeof msg.text !== 'string') return;
      const lastSent = this.lastChatAtMs.get(account.id) ?? 0;
      if (now - lastSent < 1000) return;
      const clean = msg.text.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 120);
      if (!clean) return;
      this.lastChatAtMs.set(account.id, now);
      this.broadcastAll({
        type: 'CHAT_MESSAGE',
        senderId: account.id,
        senderCallsign: account.callsign,
        text: clean,
        timestampMs: now,
      });
    }
  }

  // ---- Server Simulation Step ----

  public step(nowMs: number = Date.now()): boolean {
    const rawDtSec = Math.max(0.005, (nowMs - this.lastSimMs) / 1000);
    this.lastSimMs = nowMs;
    // Cap bullet tick dt strictly and substep so bullets never teleport after idle gaps
    const bulletDtSec = Math.min(0.08, rawDtSec);
    const botDtSec = Math.min(0.25, rawDtSec);
    const autopilotDtSec = Math.min(2.0, rawDtSec);

    if (this.activeBullets.length > 0) {
      let rem = bulletDtSec;
      while (rem > 1e-4 && this.activeBullets.length > 0) {
        const sub = Math.min(0.04, rem);
        rem -= sub;
        this.stepBullets(nowMs, sub);
      }
    }

    if (this.hasActiveBotsOrMissions()) {
      this.stepBots(nowMs, botDtSec);
    }

    if (this.hasDisconnectedAirborneJets()) {
      this.stepDisconnectedAutopilot(nowMs, autopilotDtSec);
    }

    if (nowMs - this.lastRepairMs >= this.config.fleet.repairTickMs) {
      this.lastRepairMs = nowMs;
      if (this.hasRepairingJets()) {
        this.stepRepairs(nowMs);
      }
    }

    if (
      this.pendingDisconnectCleanupMs.size > 0 &&
      nowMs - this.lastDisconnectCleanupMs >= DISCONNECT_CLEANUP_INTERVAL_MS
    ) {
      this.pruneDisconnectedEntities(nowMs);
    }

    if (this.offlineGuestExpiryMs.size > 0 && nowMs - this.lastGuestPruneMs >= GUEST_PRUNE_INTERVAL_MS) {
      this.pruneExpiredGuests(nowMs);
    }

    return this.hasActiveSimulation();
  }

  /**
   * Removes bases & jets of players who stayed disconnected past DISCONNECT_GRACE_MS (60s),
   * while keeping registered accounts intact so players can pick a fresh base when they return.
   */
  public pruneDisconnectedEntities(nowMs: number = Date.now()): number {
    this.lastDisconnectCleanupMs = nowMs;
    let despawnedPlayers = 0;
    for (const [userId, cleanupAt] of this.pendingDisconnectCleanupMs) {
      if (cleanupAt > nowMs) continue;
      this.pendingDisconnectCleanupMs.delete(userId);
      if (this.connected.has(userId)) continue;

      let removedAny = false;
      for (const [terrId, terr] of this.territories) {
        if (terr.ownerId === userId) {
          this.territories.delete(terrId);
          this.unindexTerritory(terrId);
          this.persistence.deleteTerritory(terrId);
          removedAny = true;
        }
      }
      for (const [jetId, jet] of this.jets) {
        if (jet.ownerId === userId) {
          this.jets.delete(jetId);
          this.unindexJet(jetId);
          this.jetAmmo.delete(jetId);
          this.persistence.deleteJet(jetId);
          removedAny = true;
        }
      }
      if (removedAny) {
        despawnedPlayers++;
        this.broadcastAll({ type: 'PLAYER_DESPAWNED', playerId: userId });
      }
    }
    return despawnedPlayers;
  }

  private stepBullets(nowMs: number, dtSec: number): void {
    for (let i = this.activeBullets.length - 1; i >= 0; i--) {
      const alive = this.stepSingleBullet(this.activeBullets[i], nowMs, dtSec);
      if (!alive) {
        this.activeBullets.splice(i, 1);
      }
    }
  }

  /**
   * Advances a single bullet by `dtSec` and tests hits against nearby jets in O(1)
   * using the spatial jet grid and lag-compensated position history.
   * Returns `true` if the bullet remains in flight, or `false` if it hit or expired.
   */
  private stepSingleBullet(b: ServerBullet, nowMs: number, dtSec: number): boolean {
    const prevLat = b.lat;
    const prevLng = b.lng;
    const stepMeters = ((b.speedKmh * 1000) / 3600) * dtSec;
    const next = advanceCoords(prevLat, prevLng, b.headingDeg, stepMeters);
    b.lat = next.lat;
    b.lng = next.lng;
    b.traveledKm += stepMeters / 1000;

    const halfLenKm = this.config.weapons.jetHitboxLengthKm * 0.5;
    const halfWidKm = this.config.weapons.jetHitboxWidthKm * 0.5;
    const sampleTimeMs = b.rewindMs > 0 ? nowMs - b.rewindMs : nowMs;

    // O(1) spatial query: inspect only the 3x3 jet-grid neighborhood around bullet midpoint
    const midLat = (prevLat + next.lat) * 0.5;
    const midLng = prevLng + shortestLngDelta(prevLng, next.lng) * 0.5;
    const { latCell, lngCell } = this.getJetCellCoords(midLat, midLng);

    let hitJet: NetJetState | null = null;
    let bestTHit = 2;

    for (let dLat = -1; dLat <= 1; dLat++) {
      for (let dLng = -1; dLng <= 1; dLng++) {
        const bucket = this.jetGrid.get(this.jetCellStr(latCell + dLat, lngCell + dLng));
        if (!bucket) continue;
        for (const jetId of bucket) {
          const targetJet = this.jets.get(jetId);
          if (!targetJet || targetJet.ownerId === b.ownerId) continue;
          if (!targetJet.flying || targetJet.hp <= 0) continue;

          const pose = this.sampleJetPoseAt(targetJet, sampleTimeMs);
          const hitCheck = segmentIntersectsJetHitbox(
            pose.lat,
            pose.lng,
            pose.headingDeg,
            halfLenKm,
            halfWidKm,
            prevLat,
            prevLng,
            next.lat,
            next.lng
          );
          if (hitCheck.hit && hitCheck.tHit < bestTHit) {
            bestTHit = hitCheck.tHit;
            hitJet = targetJet;
          }
        }
      }
    }

    if (hitJet) {
      const targetJet = hitJet;
      targetJet.hp = Math.max(0, targetJet.hp - b.damage);
      const destroyed = targetJet.hp <= 0;
      const impactLat = prevLat + (next.lat - prevLat) * bestTHit;
      const impactLng = prevLng + shortestLngDelta(prevLng, next.lng) * bestTHit;

      const hitEvent: NetJetHitEvent = {
        jetId: targetJet.id,
        targetOwnerId: targetJet.ownerId,
        targetCallsign: targetJet.ownerCallsign,
        targetLabel: targetJet.label,
        attackerOwnerId: b.ownerId,
        attackerCallsign: b.attackerCallsign,
        damage: b.damage,
        hp: targetJet.hp,
        maxHp: targetJet.maxHp,
        destroyed,
        hitLat: impactLat,
        hitLng: impactLng,
        timestampMs: nowMs,
      };
      this.broadcastAll({ type: 'JET_HIT', hit: hitEvent });

      if (destroyed) {
        if (isBotOwnerId(targetJet.ownerId)) {
          this.handleBotDestroyed(targetJet, nowMs);
        } else {
          this.jets.delete(targetJet.id);
          this.unindexJet(targetJet.id);
          this.jetAmmo.delete(targetJet.id);
          this.persistence.deleteJet(targetJet.id);

          const attackerIsBot = isBotOwnerId(b.ownerId);
          const attacker = attackerIsBot ? undefined : this.accounts.get(b.ownerId);
          let capturedTerritory: NetTerritory | null = null;
          let spawnedJet: NetJetState | null = null;

          const parentTerr = this.territories.get(targetJet.parentTerritoryId);
          if (parentTerr && parentTerr.ownerId === targetJet.ownerId) {
            if (attacker) {
              parentTerr.ownerId = attacker.id;
              parentTerr.ownerCallsign = attacker.callsign;
              this.persistence.saveTerritory(parentTerr);
              capturedTerritory = { ...parentTerr };

              const jetSeq = attacker.nextJetSeq++;
              this.persistence.saveAccount(attacker);

              const attackerLoadout = this.getValidatedAccountLoadout(attacker);
              spawnedJet = {
                id: `${attacker.id}-j${jetSeq}`,
                ownerId: attacker.id,
                ownerCallsign: attacker.callsign,
                parentTerritoryId: parentTerr.id,
                label: `J${jetSeq}`,
                lat: parentTerr.centerLat,
                lng: parentTerr.centerLng,
                headingDeg: 0,
                speedKmh: 0,
                turnRateDegPerSec: 0,
                flying: false,
                landedTerritoryId: parentTerr.id,
                pitStopTimerSec: null,
                hp: 100,
                maxHp: 100,
                boostPhase: 'ready',
                boostTimerSec: 15,
                waypoint: null,
                aircraftId: attackerLoadout.aircraftId,
                skinId: attackerLoadout.skinId,
                timestampMs: nowMs,
              };
              this.jets.set(spawnedJet.id, spawnedJet);
              this.indexJet(spawnedJet);
              this.persistence.saveJet(spawnedJet);
            } else if (attackerIsBot) {
              // Bots never steal a player's hex base; deploy a fresh replacement jet at home base.
              const victim = this.accounts.get(targetJet.ownerId);
              if (victim) {
                const jetSeq = victim.nextJetSeq++;
                this.persistence.saveAccount(victim);
                const victimLoadout = this.getValidatedAccountLoadout(victim);
                spawnedJet = {
                  id: `${victim.id}-j${jetSeq}`,
                  ownerId: victim.id,
                  ownerCallsign: victim.callsign,
                  parentTerritoryId: parentTerr.id,
                  label: `J${jetSeq}`,
                  lat: parentTerr.centerLat,
                  lng: parentTerr.centerLng,
                  headingDeg: 0,
                  speedKmh: 0,
                  turnRateDegPerSec: 0,
                  flying: false,
                  landedTerritoryId: parentTerr.id,
                  pitStopTimerSec: null,
                  hp: this.config.fleet.defaultMaxHp,
                  maxHp: this.config.fleet.defaultMaxHp,
                  boostPhase: 'ready',
                  boostTimerSec: this.config.flight.boostDurationSec,
                  waypoint: null,
                  aircraftId: victimLoadout.aircraftId,
                  skinId: victimLoadout.skinId,
                  timestampMs: nowMs,
                };
                this.jets.set(spawnedJet.id, spawnedJet);
                this.indexJet(spawnedJet);
                this.persistence.saveJet(spawnedJet);
              }
              const mission = this.playerBotMissions.get(targetJet.ownerId);
              if (mission) {
                mission.streak = 0;
                mission.nextSpawnAtMs = nowMs + this.nextRandomBotDelayMs();
              }
              this.despawnBotsForPlayer(targetJet.ownerId);
            }
          }

          let victimRemainingJets = 0;
          for (const j of this.jets.values()) {
            if (j.ownerId === targetJet.ownerId) victimRemainingJets++;
          }

          const captureEvent: NetTerritoryCapturedEvent = {
            destroyedJetId: targetJet.id,
            destroyedJetLabel: targetJet.label,
            victimOwnerId: targetJet.ownerId,
            victimCallsign: targetJet.ownerCallsign,
            attackerOwnerId: b.ownerId,
            attackerCallsign: b.attackerCallsign,
            capturedTerritory,
            spawnedJet,
            victimWipedOut: victimRemainingJets === 0,
            respawnDelaySec: this.config.fleet.wipeoutRespawnDelaySec,
            timestampMs: nowMs,
          };
          this.broadcastAll({ type: 'TERRITORY_CAPTURED', capture: captureEvent });
        }
      } else if (!isBotOwnerId(targetJet.ownerId)) {
        this.persistence.saveJet(targetJet);
      }

      return false;
    }

    return b.traveledKm < b.maxRangeKm;
  }

  private stepDisconnectedAutopilot(nowMs: number, dtSec: number): void {
    const shouldBroadcast = nowMs - this.lastAutopilotBroadcastMs >= this.config.server.autopilotBroadcastMs;
    const shouldPersist = nowMs - this.lastAutopilotPersistMs >= this.config.server.autopilotPersistMs;
    if (shouldBroadcast) this.lastAutopilotBroadcastMs = nowMs;
    if (shouldPersist) this.lastAutopilotPersistMs = nowMs;

    for (const jet of this.jets.values()) {
      if (isBotOwnerId(jet.ownerId)) continue;
      if (!jet.flying || this.connected.has(jet.ownerId)) continue;

      const home = this.pickReturnHomeTerritory(jet.ownerId, jet);
      if (!home) {
        // No territory left; park in place
        jet.flying = false;
        jet.speedKmh = 0;
        jet.turnRateDegPerSec = 0;
        jet.waypoint = null;
        jet.timestampMs = nowMs;
        this.persistence.saveJet(jet);
        this.broadcastAll({ type: 'JET_STATE', jet });
        continue;
      }

      jet.waypoint = {
        lat: home.centerLat,
        lng: home.centerLng,
        orbitRadiusKm: 0,
        phase: 'landing',
      };

      const targetBearing = bearingDegBetween(jet.lat, jet.lng, home.centerLat, home.centerLng);
      const delta = shortestAngleDeltaDeg(jet.headingDeg, targetBearing);
      const maxStep = this.config.flight.cruiseTurnRateDegPerSec * dtSec;
      let turnRate = 0;
      if (Math.abs(delta) > 0.5) {
        const clamped = Math.max(-maxStep, Math.min(maxStep, delta));
        jet.headingDeg = wrapHeadingDeg(jet.headingDeg + clamped);
        turnRate = clamped / dtSec;
      }

      jet.speedKmh = this.config.flight.minCruiseSpeedKmh;
      jet.turnRateDegPerSec = turnRate;
      const distMeters = ((jet.speedKmh * 1000) / 3600) * dtSec;
      const next = advanceCoords(jet.lat, jet.lng, jet.headingDeg, distMeters);
      jet.lat = next.lat;
      jet.lng = next.lng;
      jet.timestampMs = nowMs;

      const distToCenter = approxDistanceKm(jet.lat, jet.lng, home.centerLat, home.centerLng);
      const reachedCenter = distToCenter <= this.config.fleet.landingTouchdownRadiusKm;

      if (reachedCenter) {
        jet.lat = home.centerLat;
        jet.lng = home.centerLng;
        jet.flying = false;
        jet.speedKmh = 0;
        jet.turnRateDegPerSec = 0;
        jet.waypoint = null;
        jet.landedTerritoryId = home.id;
        jet.pitStopTimerSec = null;
        this.indexJet(jet);
        this.persistence.saveJet(jet);
        this.broadcastAll({ type: 'JET_STATE', jet });
      } else {
        this.indexJet(jet, nowMs);
        if (shouldPersist) {
          this.persistence.saveJet(jet);
        }
        if (shouldBroadcast) {
          this.broadcastAll({ type: 'JET_STATE', jet });
        }
      }
    }
  }

  private stepRepairs(nowMs: number): void {
    for (const j of this.jets.values()) {
      if (isBotOwnerId(j.ownerId)) continue;
      if (!j.flying && j.hp > 0 && j.hp < j.maxHp) {
        j.hp = Math.min(j.maxHp, j.hp + this.limits.repairHpPerTick);
        j.timestampMs = nowMs;
        this.persistence.saveJet(j);
        const repairEvent: NetJetRepairEvent = {
          jetId: j.id,
          ownerId: j.ownerId,
          hp: j.hp,
          maxHp: j.maxHp,
          timestampMs: nowMs,
        };
        this.broadcastAll({ type: 'JET_REPAIR', repair: repairEvent });
      }
    }
  }

  // ---- O(1) Lone-Pilot Detection & Authoritative Enemy Bot Intercepts ----

  public getActiveBotCount(): number {
    return this.activeBots.size;
  }

  private updateOnlinePlayerBucket(userId: string, lat: number, lng: number): void {
    const { latCell, lngCell } = this.getActivityBucketCoords(lat, lng);
    const nextKey = `${latCell},${lngCell}`;
    const prevKey = this.onlinePlayerBucket.get(userId);
    if (prevKey === nextKey) return;

    if (prevKey) {
      const prevSet = this.onlineBucketPlayers.get(prevKey);
      if (prevSet) {
        prevSet.delete(userId);
        if (prevSet.size === 0) this.onlineBucketPlayers.delete(prevKey);
      }
    }
    let nextSet = this.onlineBucketPlayers.get(nextKey);
    if (!nextSet) {
      nextSet = new Set<string>();
      this.onlineBucketPlayers.set(nextKey, nextSet);
    }
    nextSet.add(userId);
    this.onlinePlayerBucket.set(userId, nextKey);
  }

  private removeOnlinePlayerBucket(userId: string): void {
    const prevKey = this.onlinePlayerBucket.get(userId);
    if (!prevKey) return;
    this.onlinePlayerBucket.delete(userId);
    const prevSet = this.onlineBucketPlayers.get(prevKey);
    if (prevSet) {
      prevSet.delete(userId);
      if (prevSet.size === 0) this.onlineBucketPlayers.delete(prevKey);
    }
  }

  /**
   * O(1) check: returns true if no other connected human player is in the 3x3 ~55km
   * neighborhood around (lat, lng).
   */
  public isPlayerLone(userId: string, lat: number, lng: number): boolean {
    if (this.connected.size <= 1) return true;
    const { latCell, lngCell } = this.getActivityBucketCoords(lat, lng);
    for (let dLat = -1; dLat <= 1; dLat++) {
      for (let dLng = -1; dLng <= 1; dLng++) {
        const set = this.onlineBucketPlayers.get(`${latCell + dLat},${lngCell + dLng}`);
        if (!set) continue;
        for (const uid of set) {
          if (uid !== userId && this.connected.has(uid)) {
            return false;
          }
        }
      }
    }
    return true;
  }

  private ensureBotMissionScheduled(userId: string, nowMs: number): void {
    if (this.config.bots.maxActiveBots <= 0) return;
    if (this.playerBotMissions.has(userId)) return;
    this.playerBotMissions.set(userId, {
      missionNumber: 0,
      streak: 0,
      activeBotIds: new Set<string>(),
      nextSpawnAtMs: nowMs + this.config.bots.firstSpawnDelayMs,
    });
  }

  private nextRandomBotDelayMs(): number {
    const minMs = this.config.bots.respawnMinDelayMs;
    const maxMs = this.config.bots.respawnMaxDelayMs;
    const span = Math.max(0, maxMs - minMs);
    return minMs + Math.floor(Math.random() * (span + 1));
  }

  private findAirborneJetForUser(userId: string): NetJetState | null {
    for (const j of this.jets.values()) {
      if (j.ownerId === userId && j.flying && j.hp > 0) {
        return j;
      }
    }
    return null;
  }

  private findAnyAnchorForUser(userId: string): { lat: number; lng: number; headingDeg: number } | null {
    const airborne = this.findAirborneJetForUser(userId);
    if (airborne) {
      return { lat: airborne.lat, lng: airborne.lng, headingDeg: airborne.headingDeg };
    }
    for (const j of this.jets.values()) {
      if (j.ownerId === userId && j.hp > 0) {
        return { lat: j.lat, lng: j.lng, headingDeg: j.headingDeg };
      }
    }
    for (const t of this.territories.values()) {
      if (t.ownerId === userId) {
        return { lat: t.centerLat, lng: t.centerLng, headingDeg: 0 };
      }
    }
    return null;
  }

  private despawnSingleBot(jetId: string): void {
    const bot = this.activeBots.get(jetId);
    if (!bot) return;
    this.activeBots.delete(jetId);
    this.jets.delete(jetId);
    this.unindexJet(jetId);
    const mission = this.playerBotMissions.get(bot.targetUserId);
    if (mission) {
      mission.activeBotIds.delete(jetId);
    }
    this.broadcastAll({
      type: 'JET_DELETED',
      jetId,
      ownerId: bot.ownerId,
    });
  }

  private despawnBotsForPlayer(userId: string): void {
    const mission = this.playerBotMissions.get(userId);
    if (!mission || mission.activeBotIds.size === 0) return;
    const ids = Array.from(mission.activeBotIds);
    for (const id of ids) {
      this.despawnSingleBot(id);
    }
  }

  private spawnBotMission(
    userId: string,
    targetAnchor: { lat: number; lng: number; headingDeg: number },
    mission: PlayerBotMissionState,
    nowMs: number
  ): void {
    if (this.activeBots.size >= this.config.bots.maxActiveBots) return;
    const targetSock = this.connected.get(userId);
    if (!targetSock) return;

    mission.missionNumber += 1;
    const missionNum = mission.missionNumber;
    const seq = ++this.botSeq;
    const botOwnerId = `${BOT_OWNER_PREFIX}${seq}`;
    const botJetId = `${botOwnerId}-j1`;
    const callsign = `BANDIT-${String(missionNum).padStart(2, '0')}`;

    const spawnBearing = wrapHeadingDeg(targetAnchor.headingDeg + (seq % 2 === 0 ? 40 : -40));
    const spawnDistKm =
      this.config.bots.spawnMinDistKm +
      (seq % 5) * ((this.config.bots.spawnMaxDistKm - this.config.bots.spawnMinDistKm) / 4);
    const spawnPos = advanceCoords(targetAnchor.lat, targetAnchor.lng, spawnBearing, spawnDistKm * 1000);
    const headingToTarget = bearingDegBetween(spawnPos.lat, spawnPos.lng, targetAnchor.lat, targetAnchor.lng);

    const botJet: NetJetState = {
      id: botJetId,
      ownerId: botOwnerId,
      ownerCallsign: callsign,
      parentTerritoryId: '',
      label: 'AI',
      lat: spawnPos.lat,
      lng: spawnPos.lng,
      headingDeg: headingToTarget,
      speedKmh: this.config.bots.banditSpeedKmh,
      turnRateDegPerSec: 0,
      flying: true,
      landedTerritoryId: null,
      pitStopTimerSec: null,
      hp: this.config.bots.banditHp,
      maxHp: this.config.bots.banditHp,
      boostPhase: 'ready',
      boostTimerSec: this.config.flight.boostDurationSec,
      waypoint: null,
      aircraftId: 'interceptor-mk1',
      skinId: 'stealth-dark',
      timestampMs: nowMs,
    };

    const botState: ServerBotState = {
      jetId: botJetId,
      ownerId: botOwnerId,
      targetUserId: userId,
      missionNumber: missionNum,
      tier: 'bandit',
      speedKmh: this.config.bots.banditSpeedKmh,
      breakOffUntilMs: 0,
      breakOffTurnDir: seq % 2 === 0 ? 1 : -1,
      lastShotMs: nowMs,
      lastBroadcastMs: nowMs,
      targetLostSinceMs: null,
    };

    this.jets.set(botJetId, botJet);
    this.indexJet(botJet, nowMs);
    this.activeBots.set(botJetId, botState);
    mission.activeBotIds.add(botJetId);

    this.broadcastAll({ type: 'JET_STATE', jet: botJet });

    const startEvent: BotMissionStartEvent = {
      missionNumber: missionNum,
      title: formatMissionTitle(missionNum),
      objective: 'Destroy incoming enemy aircraft.',
      threatLevel: 'CRITICAL' as BotThreatLevel,
      tier: 'bandit',
      botJetIds: [botJetId],
      botCallsigns: [callsign],
      streak: mission.streak,
      timestampMs: nowMs,
    };
    this.sendTo(targetSock, {
      type: 'BOT_MISSION_START',
      mission: startEvent,
    });
  }

  private handleBotDestroyed(botJet: NetJetState, nowMs: number): void {
    const bot = this.activeBots.get(botJet.id);
    this.activeBots.delete(botJet.id);
    this.jets.delete(botJet.id);
    this.unindexJet(botJet.id);

    this.broadcastAll({
      type: 'JET_DELETED',
      jetId: botJet.id,
      ownerId: botJet.ownerId,
    });

    if (!bot) return;
    const mission = this.playerBotMissions.get(bot.targetUserId);
    if (!mission) return;
    mission.activeBotIds.delete(botJet.id);

    if (mission.activeBotIds.size === 0) {
      mission.streak += 1;
      mission.nextSpawnAtMs = nowMs + this.nextRandomBotDelayMs();
      const targetSock = this.connected.get(bot.targetUserId);
      if (targetSock) {
        const completeEvent: BotMissionCompleteEvent = {
          missionNumber: bot.missionNumber,
          title: `${formatMissionTitle(bot.missionNumber)} COMPLETE`,
          message: 'Congratulations! Hostile destroyed — head back to base (L) to recover from damage.',
          warning: 'Stay alert — enemy aircraft spawn at random times.',
          streak: mission.streak,
          timestampMs: nowMs,
        };
        this.sendTo(targetSock, {
          type: 'BOT_MISSION_COMPLETE',
          mission: completeEvent,
        });
      }
    }
  }

  private stepBots(nowMs: number, dtSec: number): void {
    // 1. Check scheduled lone-pilot spawns
    for (const [userId, mission] of this.playerBotMissions) {
      if (!this.connected.has(userId)) {
        this.despawnBotsForPlayer(userId);
        this.playerBotMissions.delete(userId);
        continue;
      }
      if (mission.activeBotIds.size > 0 || nowMs < mission.nextSpawnAtMs) continue;

      const targetAnchor = this.findAnyAnchorForUser(userId);
      if (!targetAnchor) {
        // Player hasn't placed a base yet — re-check shortly
        mission.nextSpawnAtMs = nowMs + 2000;
        continue;
      }
      if (!this.isPlayerLone(userId, targetAnchor.lat, targetAnchor.lng)) {
        mission.nextSpawnAtMs = nowMs + 10_000;
        continue;
      }
      if (this.activeBots.size >= this.config.bots.maxActiveBots) {
        mission.nextSpawnAtMs = nowMs + 10_000;
        continue;
      }
      this.spawnBotMission(userId, targetAnchor, mission, nowMs);
    }

    // 2. Step all active bots (orbit base while player is parked; intercept & fight the moment they take off)
    const botTurnRate = this.config.bots.turnRateDegPerSec;
    const baseOrbitRadiusKm = this.config.bots.baseOrbitRadiusKm;
    for (const bot of Array.from(this.activeBots.values())) {
      const botJet = this.jets.get(bot.jetId);
      if (!botJet) {
        this.activeBots.delete(bot.jetId);
        continue;
      }
      if (!this.connected.has(bot.targetUserId)) {
        this.despawnSingleBot(bot.jetId);
        continue;
      }

      const targetJet = this.findAirborneJetForUser(bot.targetUserId);
      let turnRate = 0;

      if (!targetJet) {
        // Player is parked at base: fly in and revolve around their base until they take off
        const baseAnchor = this.findAnyAnchorForUser(bot.targetUserId);
        if (!baseAnchor) {
          this.despawnSingleBot(bot.jetId);
          continue;
        }
        bot.targetLostSinceMs = null;
        const distToBase = approxDistanceKm(botJet.lat, botJet.lng, baseAnchor.lat, baseAnchor.lng);
        const bearingToBase = bearingDegBetween(botJet.lat, botJet.lng, baseAnchor.lat, baseAnchor.lng);
        let desiredBearing: number;
        if (distToBase > baseOrbitRadiusKm + 2.0) {
          desiredBearing = bearingToBase;
        } else {
          // Smooth clockwise/CCW tangent orbit at baseOrbitRadiusKm around the base
          const radialError = Math.max(-1, Math.min(1, (distToBase - baseOrbitRadiusKm) / 3.0));
          const tangentOffset = (90 - radialError * 35) * bot.breakOffTurnDir;
          desiredBearing = wrapHeadingDeg(bearingToBase + tangentOffset);
        }
        const delta = shortestAngleDeltaDeg(botJet.headingDeg, desiredBearing);
        const maxStep = botTurnRate * dtSec;
        if (Math.abs(delta) > 0.5) {
          const clamped = Math.max(-maxStep, Math.min(maxStep, delta));
          botJet.headingDeg = wrapHeadingDeg(botJet.headingDeg + clamped);
          turnRate = clamped / dtSec;
        }
      } else {
        const targetPos = estimateJetPos(targetJet, nowMs);
        const distKm = approxDistanceKm(botJet.lat, botJet.lng, targetPos.lat, targetPos.lng);

        if (distKm > this.config.bots.despawnDistKm) {
          if (bot.targetLostSinceMs === null) {
            bot.targetLostSinceMs = nowMs;
          } else if (nowMs - bot.targetLostSinceMs >= this.config.bots.parkedDepartMs) {
            const mission = this.playerBotMissions.get(bot.targetUserId);
            this.despawnSingleBot(bot.jetId);
            if (mission && mission.activeBotIds.size === 0) {
              mission.nextSpawnAtMs = nowMs + this.nextRandomBotDelayMs();
            }
            continue;
          }
        } else {
          bot.targetLostSinceMs = null;
        }

        if (distKm < this.config.bots.breakoffDistKm && nowMs >= bot.breakOffUntilMs) {
          bot.breakOffUntilMs = nowMs + this.config.bots.breakoffDurationMs;
          bot.breakOffTurnDir = bot.breakOffTurnDir === 1 ? -1 : 1;
        }

        if (nowMs < bot.breakOffUntilMs) {
          const stepDeg = botTurnRate * dtSec * bot.breakOffTurnDir;
          botJet.headingDeg = wrapHeadingDeg(botJet.headingDeg + stepDeg);
          turnRate = botTurnRate * bot.breakOffTurnDir;
        } else {
          const desiredBearing = bearingDegBetween(
            botJet.lat,
            botJet.lng,
            targetPos.lat,
            targetPos.lng
          );
          const delta = shortestAngleDeltaDeg(botJet.headingDeg, desiredBearing);
          const maxStep = botTurnRate * dtSec;
          if (Math.abs(delta) > 0.5) {
            const clamped = Math.max(-maxStep, Math.min(maxStep, delta));
            botJet.headingDeg = wrapHeadingDeg(botJet.headingDeg + clamped);
            turnRate = clamped / dtSec;
          }

          // Fire cannon burst when lined up within range & cone
          if (
            distKm <= this.config.bots.fireRangeKm &&
            Math.abs(delta) <= this.config.bots.fireConeDeg &&
            nowMs - bot.lastShotMs >= this.config.bots.fireIntervalMs
          ) {
            bot.lastShotMs = nowMs;
            const shotSpeed = Math.min(
              this.limits.bulletMaxSpeedKmh,
              Math.max(
                this.config.weapons.bulletMinSpeedKmh,
                bot.speedKmh + this.config.weapons.bulletMuzzleVelocityBonusKmh
              )
            );
            const stampedShot: NetShotEvent = {
              ownerId: bot.ownerId,
              jetId: botJet.id,
              lat: botJet.lat,
              lng: botJet.lng,
              headingDeg: botJet.headingDeg,
              speedKmh: shotSpeed,
              timestampMs: nowMs,
            };
            this.broadcastAll({ type: 'SHOT_FIRED', shot: stampedShot });
            this.activeBullets.push({
              ownerId: bot.ownerId,
              attackerCallsign: botJet.ownerCallsign,
              jetId: botJet.id,
              lat: stampedShot.lat,
              lng: stampedShot.lng,
              headingDeg: stampedShot.headingDeg,
              speedKmh: stampedShot.speedKmh,
              traveledKm: 0,
              maxRangeKm: this.config.weapons.bulletMaxRangeKm,
              damage: this.config.weapons.bulletDamage,
              rewindMs: 0,
            });
          }
        }
      }

      botJet.speedKmh = bot.speedKmh;
      botJet.turnRateDegPerSec = turnRate;
      const distMeters = ((botJet.speedKmh * 1000) / 3600) * dtSec;
      const next = advanceCoords(botJet.lat, botJet.lng, botJet.headingDeg, distMeters);
      botJet.lat = next.lat;
      botJet.lng = next.lng;
      botJet.timestampMs = nowMs;
      this.indexJet(botJet, nowMs);

      if (nowMs - bot.lastBroadcastMs >= this.config.bots.broadcastMs) {
        bot.lastBroadcastMs = nowMs;
        this.broadcastAll({ type: 'JET_STATE', jet: botJet });
      }
    }
  }
}
