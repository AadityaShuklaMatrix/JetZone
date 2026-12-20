import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { GAME_CONFIG } from '../shared/config';
import { LatLng, SquareId, findNearestFreeSquare } from '../shared/grid';
import { AuthPayload } from '../shared/protocol';
import { GameDatabase, PlayerRecord } from './db';

const CALLSIGN_REGEX = /^[A-Za-z0-9_-]+$/;

function hashPin(pin: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPin(pin: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = scryptSync(pin, salt, 32);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return timingSafeEqual(derived, keyBuf);
}

function resolveSpawnOrigin(input: AuthPayload): LatLng {
  if (
    input.gps &&
    typeof input.gps.lat === 'number' &&
    typeof input.gps.lng === 'number' &&
    Number.isFinite(input.gps.lat) &&
    Number.isFinite(input.gps.lng)
  ) {
    return { lat: input.gps.lat, lng: input.gps.lng };
  }
  const idx = Math.max(
    0,
    Math.min(GAME_CONFIG.FALLBACK_REGIONS.length - 1, input.fallbackRegionIndex ?? 0)
  );
  const region = GAME_CONFIG.FALLBACK_REGIONS[idx];
  return { lat: region.lat, lng: region.lng };
}

export function authenticateOrRegister(
  db: GameDatabase,
  input: AuthPayload,
  isSquareClaimed: (id: SquareId) => boolean,
  onNewStarter: (player: PlayerRecord, squareId: SquareId) => void
): { ok: true; player: PlayerRecord; isNew: boolean } | { ok: false; error: string } {
  // 1. Token reconnect path
  if (input.token && input.token.trim().length > 0) {
    const existingByToken = db.getPlayerByToken(input.token.trim());
    if (existingByToken) {
      return { ok: true, player: existingByToken, isNew: false };
    }
    if (!input.callsign) {
      return { ok: false, error: 'Session expired. Please sign in with your callsign.' };
    }
  }

  // 2. Callsign validation
  const trimmed = (input.callsign ?? '').trim();
  if (
    trimmed.length < GAME_CONFIG.CALLSIGN_MIN_LEN ||
    trimmed.length > GAME_CONFIG.CALLSIGN_MAX_LEN
  ) {
    return {
      ok: false,
      error: `Callsign must be ${GAME_CONFIG.CALLSIGN_MIN_LEN}-${GAME_CONFIG.CALLSIGN_MAX_LEN} characters.`,
    };
  }
  if (!CALLSIGN_REGEX.test(trimmed)) {
    return { ok: false, error: 'Callsign may only contain letters, numbers, _ and -.' };
  }

  const normalizedPin = input.pin && input.pin.length > 0 ? input.pin : null;

  // 3. Existing player login check
  const existing = db.getPlayerByCallsign(trimmed);
  if (existing) {
    if (existing.pinHash !== null) {
      if (!normalizedPin || !verifyPin(normalizedPin, existing.pinHash)) {
        return { ok: false, error: 'Incorrect PIN/password for this callsign.' };
      }
    }
    return { ok: true, player: existing, isNew: false };
  }

  // 4. Register new player with nearest unclaimed 5 km square
  const spawnOrigin = resolveSpawnOrigin(input);
  const squareId = findNearestFreeSquare(spawnOrigin, isSquareClaimed);
  const player: PlayerRecord = {
    id: `p_${randomUUID().slice(0, 12)}`,
    callsign: trimmed,
    callsignLower: trimmed.toLowerCase(),
    pinHash: normalizedPin ? hashPin(normalizedPin) : null,
    token: randomUUID(),
    spawnOrigin,
    mainJetId: null,
    respawnAvailableAtMs: null,
    friendlyPlayerIds: [],
  };

  db.createPlayer(player);
  onNewStarter(player, squareId);
  db.updatePlayer(player);

  return { ok: true, player, isNew: true };
}
