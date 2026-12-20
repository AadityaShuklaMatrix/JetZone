import { GAME_CONFIG } from './config';

export type SquareId = string; // "{bandIndex}:{colIndex}"

export interface LatLng {
  lat: number;
  lng: number;
}

export interface SquareBounds {
  id: SquareId;
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  center: LatLng;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const BAND_HEIGHT_DEG = GAME_CONFIG.SQUARE_SIZE_KM / GAME_CONFIG.KM_PER_DEG_LAT;

export function clampLat(lat: number): number {
  return Math.max(-GAME_CONFIG.MAX_ABS_LAT, Math.min(GAME_CONFIG.MAX_ABS_LAT, lat));
}

/** Normalizes longitude into [-180, 180). */
export function normalizeLng(lng: number): number {
  const wrapped = ((lng + 180) % 360 + 360) % 360;
  return wrapped - 180;
}

/** Normalizes an angle in radians into (-π, π]. */
export function normalizeAngleRad(rad: number): number {
  let a = rad % (Math.PI * 2);
  if (a <= -Math.PI) a += Math.PI * 2;
  if (a > Math.PI) a -= Math.PI * 2;
  return a;
}

export function getBandIndex(lat: number): number {
  const c = clampLat(lat);
  return Math.floor((c + 90) / BAND_HEIGHT_DEG);
}

export function getBandCenterLat(bandIndex: number): number {
  return clampLat(-90 + (bandIndex + 0.5) * BAND_HEIGHT_DEG);
}

export function getColsInBand(bandIndex: number): number {
  const centerLat = getBandCenterLat(bandIndex);
  const circKm = GAME_CONFIG.EARTH_CIRCUMFERENCE_KM * Math.max(0.05, Math.cos(centerLat * DEG_TO_RAD));
  return Math.max(1, Math.round(circKm / GAME_CONFIG.SQUARE_SIZE_KM));
}

export function parseSquareId(id: SquareId): { bandIndex: number; colIndex: number } {
  const [b, c] = id.split(':');
  const bandIndex = Number(b);
  const colIndex = Number(c);
  if (!Number.isInteger(bandIndex) || !Number.isInteger(colIndex)) {
    throw new Error(`Invalid SquareId: ${id}`);
  }
  return { bandIndex, colIndex };
}

export function makeSquareId(bandIndex: number, colIndex: number): SquareId {
  const cols = getColsInBand(bandIndex);
  const wrappedCol = ((colIndex % cols) + cols) % cols;
  return `${bandIndex}:${wrappedCol}`;
}

export function latLngToSquareId(pos: LatLng): SquareId {
  const bandIndex = getBandIndex(pos.lat);
  const cols = getColsInBand(bandIndex);
  const lng01 = (normalizeLng(pos.lng) + 180) / 360; // [0, 1)
  const colIndex = Math.min(cols - 1, Math.max(0, Math.floor(lng01 * cols)));
  return `${bandIndex}:${colIndex}`;
}

export function getSquareBounds(id: SquareId): SquareBounds {
  const { bandIndex, colIndex } = parseSquareId(id);
  const cols = getColsInBand(bandIndex);
  const wrappedCol = ((colIndex % cols) + cols) % cols;
  const colWidthDeg = 360 / cols;

  const minLat = clampLat(-90 + bandIndex * BAND_HEIGHT_DEG);
  const maxLat = clampLat(-90 + (bandIndex + 1) * BAND_HEIGHT_DEG);
  const minLng = normalizeLng(-180 + wrappedCol * colWidthDeg);
  const maxLng = normalizeLng(minLng + colWidthDeg);
  const centerLat = (minLat + maxLat) * 0.5;
  const centerLng = normalizeLng(minLng + colWidthDeg * 0.5);

  return {
    id: `${bandIndex}:${wrappedCol}`,
    minLat,
    maxLat,
    minLng,
    maxLng,
    center: { lat: centerLat, lng: centerLng },
  };
}

export function getSquareCenter(id: SquareId): LatLng {
  return getSquareBounds(id).center;
}

export function isPointInSquare(pos: LatLng, id: SquareId): boolean {
  return latLngToSquareId(pos) === id;
}

/** Local flat-tangent offset in km from `from` to `to` with anti-meridian wrapping. */
export function localOffsetKm(from: LatLng, to: LatLng): { eastKm: number; northKm: number } {
  const dLat = to.lat - from.lat;
  const dLng = normalizeLng(to.lng - from.lng);
  const midLat = (from.lat + to.lat) * 0.5;
  const cosLat = Math.max(0.05, Math.cos(midLat * DEG_TO_RAD));
  return {
    eastKm: dLng * GAME_CONFIG.KM_PER_DEG_LAT * cosLat,
    northKm: dLat * GAME_CONFIG.KM_PER_DEG_LAT,
  };
}

export function distanceKm(a: LatLng, b: LatLng): number {
  const { eastKm, northKm } = localOffsetKm(a, b);
  return Math.hypot(eastKm, northKm);
}

/** Clockwise compass radians from North: 0 = North, +π/2 = East, π = South, -π/2 = West. */
export function bearingRad(from: LatLng, to: LatLng): number {
  const { eastKm, northKm } = localOffsetKm(from, to);
  return Math.atan2(eastKm, northKm);
}

/** Moves a LatLng by local tangent offsets (eastKm, northKm) with latitude clamp & longitude wrap. */
export function moveLatLngKm(from: LatLng, eastKm: number, northKm: number): LatLng {
  const nextLat = clampLat(from.lat + northKm / GAME_CONFIG.KM_PER_DEG_LAT);
  const midLat = (from.lat + nextLat) * 0.5;
  const cosLat = Math.max(0.05, Math.cos(midLat * DEG_TO_RAD));
  const nextLng = normalizeLng(from.lng + eastKm / (GAME_CONFIG.KM_PER_DEG_LAT * cosLat));
  return { lat: nextLat, lng: nextLng };
}

export function radToDeg(rad: number): number {
  return rad * RAD_TO_DEG;
}

export function degToRad(deg: number): number {
  return deg * DEG_TO_RAD;
}

/** Expanding square-ring search for the closest unclaimed 5 km square to `origin`. */
export function findNearestFreeSquare(
  origin: LatLng,
  isClaimed: (id: SquareId) => boolean,
  maxRings = 40
): SquareId {
  const originId = latLngToSquareId(origin);
  if (!isClaimed(originId)) return originId;

  const { bandIndex: b0, colIndex: c0 } = parseSquareId(originId);
  const minBand = getBandIndex(-GAME_CONFIG.MAX_ABS_LAT);
  const maxBand = getBandIndex(GAME_CONFIG.MAX_ABS_LAT);

  for (let r = 1; r <= maxRings; r++) {
    let bestId: SquareId | null = null;
    let bestDist = Infinity;

    for (let db = -r; db <= r; db++) {
      const b = b0 + db;
      if (b < minBand || b > maxBand) continue;
      const colsHere = getColsInBand(b);
      const centerLngScale = colsHere / getColsInBand(b0);
      const projectedC0 = Math.round(c0 * centerLngScale);

      for (let dc = -r; dc <= r; dc++) {
        if (Math.abs(db) !== r && Math.abs(dc) !== r) continue;
        const candidateId = makeSquareId(b, projectedC0 + dc);
        if (isClaimed(candidateId)) continue;
        const d = distanceKm(origin, getSquareCenter(candidateId));
        if (d < bestDist) {
          bestDist = d;
          bestId = candidateId;
        }
      }
    }

    if (bestId) return bestId;
  }

  throw new Error(`No free square found within ${maxRings} rings of (${origin.lat}, ${origin.lng})`);
}
