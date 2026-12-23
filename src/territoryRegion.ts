import type { Map as MapLibreMap } from 'maplibre-gl';
import { isLandCoordinate } from './landMask';
import { snapToWorldHex } from './hexGrid';

export interface TerritoryRegion {
  id: string;
  name: string;
  centerLat: number;
  centerLng: number;
  /** Closed GeoJSON ring of [lng, lat] coordinates (7 points = 6 hex vertices + closing vertex) */
  ring: [number, number][];
  /** Computed area in square kilometers */
  areaKm2: number;
  /** Number of hex vertices snapped to the global grid */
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
 * Snaps (centerLat, centerLng) to the global World Hex Grid (Option B) in O(1) time.
 * Adjacent bases lock together edge-to-edge with zero random shapes or overlaps.
 */
export function buildHexTerritory(
  centerLat: number,
  centerLng: number,
  name: string
): TerritoryRegion {
  const hex = snapToWorldHex(centerLat, centerLng);
  return {
    id: `hex:${hex.key}`,
    name,
    centerLat: hex.centerLat,
    centerLng: hex.centerLng,
    ring: hex.ring,
    areaKm2: hex.areaKm2,
    snappedPoints: 6,
    totalPoints: 6,
  };
}

/** Backwards-compatible wrapper that builds a snapped World Hex Grid territory. */
export function buildMapSnappedTerritory(
  _map: MapLibreMap,
  centerLat: number,
  centerLng: number,
  name: string
): TerritoryRegion {
  return buildHexTerritory(centerLat, centerLng, name);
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
