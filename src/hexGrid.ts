/**
 * Global flat-top Web Mercator hexagonal grid (Option B — World Hex Grid).
 *
 * Every coordinate on Earth snaps in O(1) time to a unique canonical axial hex
 * cell (q, r). Adjacent hexagons lock together edge-to-edge with zero gaps or
 * overlaps and render as crisp, symmetric regular hexagons on MapLibre.
 */

import { DEFAULT_GAME_CONFIG } from './gameConfig';

const EARTH_RADIUS_M = 6378137;
const MAX_MERC_LAT = 84.5;
const SQRT3 = Math.sqrt(3);

/**
 * Flat-top hex circumradius in Web Mercator meters (sourced from src/gameConfig.ts).
 * Yields ~28.8 km² at 18°N, ~20.3 km² at 37°N, ~12.6 km² at 51°N, and ~31.8 km² at 0°.
 */
export const HEX_RADIUS_MERC_M = DEFAULT_GAME_CONFIG.map.hexRadiusMercM;

export interface HexAxial {
  q: number;
  r: number;
}

export interface WorldHex {
  q: number;
  r: number;
  /** Canonical O(1) cell key `"q,r"` */
  key: string;
  centerLat: number;
  centerLng: number;
  /** Closed 7-point GeoJSON ring of [lng, lat] coordinates (6 hex vertices + closing vertex) */
  ring: [number, number][];
  /** True geodesic area in km² at this latitude */
  areaKm2: number;
}

function clampLat(lat: number): number {
  return Math.max(-MAX_MERC_LAT, Math.min(MAX_MERC_LAT, lat));
}

function normalizeLng(lng: number): number {
  let wrapped = ((lng + 180) % 360 + 360) % 360 - 180;
  if (wrapped === -180 && lng > 0) wrapped = 180;
  return wrapped;
}

export function latLngToMercator(lat: number, lng: number): [number, number] {
  const radLat = (clampLat(lat) * Math.PI) / 180;
  const radLng = (normalizeLng(lng) * Math.PI) / 180;
  const x = EARTH_RADIUS_M * radLng;
  const y = EARTH_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + radLat / 2));
  return [x, y];
}

export function mercatorToLatLng(x: number, y: number): [number, number] {
  const lng = normalizeLng(((x / EARTH_RADIUS_M) * 180) / Math.PI);
  const lat = clampLat(((2 * Math.atan(Math.exp(y / EARTH_RADIUS_M)) - Math.PI / 2) * 180) / Math.PI);
  return [lat, lng];
}

/** Exact Red Blob Games cube-coordinate rounding to nearest axial hex (q, r). */
function axialRound(qf: number, rf: number): HexAxial {
  const sf = -qf - rf;
  let q = Math.round(qf);
  let r = Math.round(rf);
  const s = Math.round(sf);

  const qDiff = Math.abs(q - qf);
  const rDiff = Math.abs(r - rf);
  const sDiff = Math.abs(s - sf);

  if (qDiff > rDiff && qDiff > sDiff) {
    q = -r - s;
  } else if (rDiff > sDiff) {
    r = -q - s;
  }
  return { q, r };
}

export function hexKey(q: number, r: number): string {
  return `${q},${r}`;
}

/** O(1) conversion from (lat, lng) to canonical global flat-top hex (q, r). */
export function latLngToHexAxial(lat: number, lng: number): HexAxial {
  const [x, y] = latLngToMercator(lat, lng);
  const qf = ((2 / 3) * x) / HEX_RADIUS_MERC_M;
  const rf = ((-1 / 3) * x + (SQRT3 / 3) * y) / HEX_RADIUS_MERC_M;
  return axialRound(qf, rf);
}

/** Builds the exact flat-top WorldHex for axial cell (q, r). */
export function buildWorldHex(q: number, r: number): WorldHex {
  const cx = HEX_RADIUS_MERC_M * 1.5 * q;
  const cy = HEX_RADIUS_MERC_M * SQRT3 * (r + q / 2);
  const [centerLat, centerLng] = mercatorToLatLng(cx, cy);

  const ring: [number, number][] = [];
  for (let i = 0; i < 6; i++) {
    const angle = (i * Math.PI) / 3; // 0°, 60°, 120°, 180°, 240°, 300° -> flat-top hex
    const vx = cx + HEX_RADIUS_MERC_M * Math.cos(angle);
    const vy = cy + HEX_RADIUS_MERC_M * Math.sin(angle);
    const [vLat, vLng] = mercatorToLatLng(vx, vy);
    ring.push([vLng, vLat]);
  }
  ring.push(ring[0]);

  const cosLat = Math.max(0.1, Math.cos((centerLat * Math.PI) / 180));
  const trueRadiusKm = (HEX_RADIUS_MERC_M * cosLat) / 1000;
  const areaKm2 = Number(((3 * SQRT3 * 0.5) * trueRadiusKm * trueRadiusKm).toFixed(2));

  return {
    q,
    r,
    key: hexKey(q, r),
    centerLat,
    centerLng,
    ring,
    areaKm2,
  };
}

/** Snaps any (lat, lng) on Earth to its canonical WorldHex in O(1) time. */
export function snapToWorldHex(lat: number, lng: number): WorldHex {
  const { q, r } = latLngToHexAxial(lat, lng);
  return buildWorldHex(q, r);
}

const AXIAL_DIRS: readonly [number, number][] = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

/** Returns all axial hex cells on the ring at exact hex-grid distance `radius >= 1`. */
export function getHexRing(centerQ: number, centerR: number, radius: number): HexAxial[] {
  if (radius <= 0) return [{ q: centerQ, r: centerR }];
  const out: HexAxial[] = [];
  let q = centerQ + AXIAL_DIRS[4][0] * radius;
  let r = centerR + AXIAL_DIRS[4][1] * radius;
  for (let side = 0; side < 6; side++) {
    const [dq, dr] = AXIAL_DIRS[side];
    for (let step = 0; step < radius; step++) {
      out.push({ q, r });
      q += dq;
      r += dr;
    }
  }
  return out;
}
