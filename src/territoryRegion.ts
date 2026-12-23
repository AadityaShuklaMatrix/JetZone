import type { Map as MapLibreMap } from 'maplibre-gl';
import { isLandCoordinate } from './landMask';

export interface TerritoryRegion {
  id: string;
  name: string;
  centerLat: number;
  centerLng: number;
  /** Closed GeoJSON ring of [lng, lat] coordinates */
  ring: [number, number][];
  /** Computed area in square kilometers (target 24–26 km², hard cap <= 31 km²) */
  areaKm2: number;
  /** How many radial boundary points snapped directly to real map features */
  snappedPoints: number;
  totalPoints: number;
}

export interface FallbackRegion {
  id: string;
  name: string;
  lat: number;
  lng: number;
}

export const FALLBACK_REGIONS: FallbackRegion[] = [
  { id: 'sf', name: 'San Francisco', lat: 37.7749, lng: -122.4194 },
  { id: 'london', name: 'London', lat: 51.5074, lng: -0.1278 },
  { id: 'bengaluru', name: 'Bengaluru', lat: 12.9716, lng: 77.5946 },
  { id: 'tokyo', name: 'Tokyo', lat: 35.6762, lng: 139.6503 },
  { id: 'sao-paulo', name: 'São Paulo', lat: -23.5505, lng: -46.6333 },
  { id: 'sydney', name: 'Sydney', lat: -33.8688, lng: 151.2093 },
];

const KM_PER_DEG_LAT = 111.32;
const RAY_COUNT = 36;
const TARGET_RADIUS_KM = 2.85; // pi * 2.85^2 ~= 25.5 km^2
const MIN_SNAP_KM = 1.85;
const MAX_SNAP_KM = 3.55;
const MAX_AREA_KM2 = 30.5;
const MIN_AREA_KM2 = 22.0;
const IDEAL_AREA_KM2 = 25.5;

interface LocalSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Higher weight = stronger landmark border (coastline, river, highway, boundary) */
  weight: number;
}

function toLocalKm(lat: number, lng: number, originLat: number, originLng: number): [number, number] {
  const cosLat = Math.max(0.1, Math.cos((originLat * Math.PI) / 180));
  const x = (lng - originLng) * KM_PER_DEG_LAT * cosLat;
  const y = (lat - originLat) * KM_PER_DEG_LAT;
  return [x, y];
}

function fromLocalKm(x: number, y: number, originLat: number, originLng: number): [number, number] {
  const cosLat = Math.max(0.1, Math.cos((originLat * Math.PI) / 180));
  const lat = Math.max(-84.5, Math.min(84.5, originLat + y / KM_PER_DEG_LAT));
  let lng = originLng + x / (KM_PER_DEG_LAT * cosLat);
  if (lng > 180) lng -= 360;
  if (lng < -180) lng += 360;
  return [lng, lat];
}

function layerWeight(layerId: string): number {
  const id = layerId.toLowerCase();
  if (id.includes('water') || id.includes('river') || id.includes('coast')) return 1.5;
  if (id.includes('boundary') || id.includes('admin') || id.includes('border')) return 1.45;
  if (id.includes('motorway') || id.includes('trunk') || id.includes('highway')) return 1.35;
  if (id.includes('primary') || id.includes('secondary') || id.includes('railway')) return 1.15;
  if (id.includes('road') || id.includes('street') || id.includes('tertiary') || id.includes('bridge')) return 0.9;
  return 0;
}

function extractSegmentsFromCoords(
  coords: number[][],
  originLat: number,
  originLng: number,
  weight: number,
  out: LocalSegment[]
): void {
  for (let i = 1; i < coords.length; i++) {
    const [lng1, lat1] = coords[i - 1];
    const [lng2, lat2] = coords[i];
    const [x1, y1] = toLocalKm(lat1, lng1, originLat, originLng);
    const [x2, y2] = toLocalKm(lat2, lng2, originLat, originLng);

    // Quick bounding-box reject outside [0, 4.4 km]
    const minDist = Math.min(Math.hypot(x1, y1), Math.hypot(x2, y2));
    const maxDist = Math.max(Math.hypot(x1, y1), Math.hypot(x2, y2));
    if (minDist > MAX_SNAP_KM + 0.8 || maxDist < MIN_SNAP_KM - 0.8) continue;

    out.push({ x1, y1, x2, y2, weight });
  }
}

function collectMapBorderSegments(map: MapLibreMap, originLat: number, originLng: number): LocalSegment[] {
  const features = map.queryRenderedFeatures();
  const segments: LocalSegment[] = [];
  const maxSegments = 4500;

  for (const feat of features) {
    if (segments.length >= maxSegments) break;
    const weight = layerWeight(feat.layer?.id ?? '');
    if (weight <= 0 || !feat.geometry) continue;

    const geom = feat.geometry;
    if (geom.type === 'LineString') {
      extractSegmentsFromCoords(geom.coordinates, originLat, originLng, weight, segments);
    } else if (geom.type === 'MultiLineString') {
      for (const line of geom.coordinates) {
        extractSegmentsFromCoords(line, originLat, originLng, weight, segments);
      }
    } else if (geom.type === 'Polygon') {
      if (geom.coordinates[0]) {
        extractSegmentsFromCoords(geom.coordinates[0], originLat, originLng, weight, segments);
      }
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates) {
        if (poly[0]) {
          extractSegmentsFromCoords(poly[0], originLat, originLng, weight, segments);
        }
      }
    }
  }

  return segments;
}

/**
 * Computes intersection distance `t >= 0` of ray (0,0) + t*(dx,dy) with segment (x1,y1)-(x2,y2).
 */
function raySegmentDistance(dx: number, dy: number, seg: LocalSegment): number | null {
  const sx = seg.x2 - seg.x1;
  const sy = seg.y2 - seg.y1;
  const denom = dx * sy - dy * sx;
  if (Math.abs(denom) < 1e-9) return null;

  const t = (seg.x1 * sy - seg.y1 * sx) / denom;
  const u = (seg.x1 * dy - seg.y1 * dx) / denom;

  if (t >= MIN_SNAP_KM && t <= MAX_SNAP_KM && u >= 0 && u <= 1) {
    return t;
  }
  return null;
}

function polygonAreaKm2(points: [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) * 0.5;
}

const WATER_LAYER_PATTERN = /(water|ocean|sea|lake|bay|lagoon|reservoir)/i;

/**
 * Checks the live MapLibre vector tiles at (lng, lat) for rendered water fill polygons
 * (oceans, seas, bays, and large lakes). Fast O(1) single-pixel query.
 */
export function isPointOnMapWater(map: MapLibreMap, lng: number, lat: number): boolean {
  try {
    const pt = map.project([lng, lat]);
    const canvas = map.getCanvas();
    const w = canvas.clientWidth || canvas.width;
    const h = canvas.clientHeight || canvas.height;
    if (
      !Number.isFinite(pt.x) ||
      !Number.isFinite(pt.y) ||
      pt.x < 0 ||
      pt.y < 0 ||
      pt.x > w ||
      pt.y > h
    ) {
      return false;
    }

    const features = map.queryRenderedFeatures([pt.x, pt.y]);
    for (const feat of features) {
      const layer = feat.layer;
      if (!layer || layer.type !== 'fill') continue;
      const id = layer.id ?? '';
      if (WATER_LAYER_PATTERN.test(id)) {
        return true;
      }
    }
  } catch {
    // Style not ready yet — fall back to offline land mask
  }
  return false;
}

/**
 * Combines the instant O(1) offline Earth land mask with the rendered MapLibre water
 * polygon check so ocean, sea, and large lake clicks are rejected immediately.
 */
export function isLandLocationForBase(map: MapLibreMap, lat: number, lng: number): boolean {
  if (!isLandCoordinate(lat, lng)) return false;
  if (isPointOnMapWater(map, lng, lat)) return false;
  return true;
}

/**
 * Generates a natural map-snapped territory polygon around (centerLat, centerLng)
 * using roads, highways, rivers, coastlines, and borders already rendered on the map.
 * Targets 24–26 km² and guarantees the area never exceeds 30.5 km².
 */
export function buildMapSnappedTerritory(
  map: MapLibreMap,
  centerLat: number,
  centerLng: number,
  name: string
): TerritoryRegion {
  const segments = collectMapBorderSegments(map, centerLat, centerLng);
  const radii: number[] = new Array(RAY_COUNT).fill(TARGET_RADIUS_KM);
  const snapped: boolean[] = new Array(RAY_COUNT).fill(false);

  for (let i = 0; i < RAY_COUNT; i++) {
    const angle = (i / RAY_COUNT) * Math.PI * 2;
    const dx = Math.sin(angle);
    const dy = Math.cos(angle);

    let bestScore = Infinity;
    let bestRadius: number | null = null;

    for (const seg of segments) {
      const dist = raySegmentDistance(dx, dy, seg);
      if (dist === null) continue;
      // Prefer intersections close to target radius (~2.85 km), weighted by landmark importance
      const score = Math.abs(dist - TARGET_RADIUS_KM) / seg.weight;
      if (score < bestScore) {
        bestScore = score;
        bestRadius = dist;
      }
    }

    if (bestRadius !== null) {
      radii[i] = bestRadius;
      snapped[i] = true;
    }
  }

  // Fill unsnapped rays smoothly from nearest snapped neighbors (or target radius)
  const snappedCount = snapped.filter(Boolean).length;
  if (snappedCount > 0 && snappedCount < RAY_COUNT) {
    for (let i = 0; i < RAY_COUNT; i++) {
      if (snapped[i]) continue;
      let prevIdx = i;
      let nextIdx = i;
      for (let step = 1; step < RAY_COUNT; step++) {
        const p = (i - step + RAY_COUNT) % RAY_COUNT;
        if (snapped[p]) {
          prevIdx = p;
          break;
        }
      }
      for (let step = 1; step < RAY_COUNT; step++) {
        const n = (i + step) % RAY_COUNT;
        if (snapped[n]) {
          nextIdx = n;
          break;
        }
      }
      radii[i] = (radii[prevIdx] + radii[nextIdx] + TARGET_RADIUS_KM) / 3;
    }
  }

  // Light spike-clamping pass so adjacent vertices never jump wildly
  const smoothed = radii.map((r, i) => {
    const prev = radii[(i - 1 + RAY_COUNT) % RAY_COUNT];
    const next = radii[(i + 1) % RAY_COUNT];
    return r * 0.65 + (prev + next) * 0.175;
  });

  // Compute exact area and gently normalize if outside [22, 30.5] km²
  let localPts: [number, number][] = smoothed.map((r, i) => {
    const angle = (i / RAY_COUNT) * Math.PI * 2;
    return [r * Math.sin(angle), r * Math.cos(angle)];
  });

  let area = polygonAreaKm2(localPts);
  if (area > MAX_AREA_KM2) {
    const scale = Math.sqrt(29.5 / area);
    localPts = localPts.map(([x, y]) => [x * scale, y * scale]);
    area = polygonAreaKm2(localPts);
  } else if (area < MIN_AREA_KM2) {
    const scale = Math.sqrt(IDEAL_AREA_KM2 / area);
    localPts = localPts.map(([x, y]) => [x * scale, y * scale]);
    area = polygonAreaKm2(localPts);
  }

  const ring: [number, number][] = localPts.map(([x, y]) => fromLocalKm(x, y, centerLat, centerLng));
  ring.push(ring[0]); // close GeoJSON polygon ring

  const id = `${centerLat.toFixed(3)},${centerLng.toFixed(3)}`;

  return {
    id,
    name,
    centerLat,
    centerLng,
    ring,
    areaKm2: area,
    snappedPoints: snappedCount,
    totalPoints: RAY_COUNT,
  };
}

/** Ray-casting point-in-polygon check for GeoJSON [lng, lat] rings */
export function isPointInRing(lat: number, lng: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}
