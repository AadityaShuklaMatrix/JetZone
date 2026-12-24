export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

export interface PredictiveTileQuery {
  lat: number;
  lng: number;
  headingDeg: number;
  speedKmh: number;
  zoom: number;
  minZoom?: number;
  maxVectorZoom?: number;
}

export const MAP_TILE_CACHE_SIZE = 640;
export const MAP_TILE_CACHE_ZOOM_LEVELS = 8;
export const PREFETCH_INTERVAL_MS = 1200;
export const MAX_CONCURRENT_PREFETCHES = 4;
export const MAX_PREFETCHED_KEYS = 420;
const MAX_LOOKAHEAD_KM = 35;

/**
 * Converts geographic coordinates into Web Mercator slippy-map tile indices (z, x, y).
 * Clamps latitude to Mercator bounds and wraps longitude across the antimeridian.
 */
export function latLngToTileXY(lat: number, lng: number, zoom: number): TileCoord {
  const z = Math.max(0, Math.min(22, Math.floor(zoom)));
  const n = Math.pow(2, z);
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const wrappedLng = ((((lng + 180) % 360) + 360) % 360) - 180;

  const rawX = Math.floor(((wrappedLng + 180) / 360) * n);
  const x = ((rawX % n) + n) % n;
  const rawY = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  const y = Math.max(0, Math.min(n - 1, rawY));
  return { z, x, y };
}

function projectPointKm(
  lat: number,
  lng: number,
  headingDeg: number,
  distanceKm: number
): { lat: number; lng: number } {
  const rad = (headingDeg * Math.PI) / 180;
  const dLat = (Math.cos(rad) * distanceKm) / 111.32;
  const nextLat = Math.max(-85, Math.min(85, lat + dLat));
  const cosLat = Math.max(0.15, Math.cos(((lat + nextLat) * 0.5 * Math.PI) / 180));
  const dLng = (Math.sin(rad) * distanceKm) / (111.32 * cosLat);
  const nextLng = ((((lng + dLng + 180) % 360) + 360) % 360) - 180;
  return { lat: nextLat, lng: nextLng };
}

/**
 * Computes upcoming vector tiles ahead of the jet based on heading, speed, and zoom,
 * plus nearby zoomed-out overview tiles (`z - 2`, `z - 4`) so fast supersonic flight
 * and scale zoom-outs hit warm browser cache instead of blank tiles.
 */
export function computePredictiveTileCoords(query: PredictiveTileQuery): TileCoord[] {
  const minZoom = query.minZoom ?? 3;
  const maxVectorZoom = query.maxVectorZoom ?? 14;
  const z = Math.max(minZoom, Math.min(maxVectorZoom, Math.floor(query.zoom)));

  const seen = new Set<string>();
  const out: TileCoord[] = [];
  const push = (c: TileCoord) => {
    const key = `${c.z}/${c.x}/${c.y}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };

  // 1. Multi-scale overview tiles around current position (instant zoom-out to 30km / 50km / regional)
  const overviewZ1 = Math.max(minZoom, z - 2);
  if (overviewZ1 < z) {
    push(latLngToTileXY(query.lat, query.lng, overviewZ1));
  }
  const overviewZ2 = Math.max(minZoom, z - 4);
  if (overviewZ2 < overviewZ1) {
    push(latLngToTileXY(query.lat, query.lng, overviewZ2));
  }

  // 2. Forward lookahead tiles along current heading scaled by speed
  const speedKmh = Math.max(0, query.speedKmh);
  if (speedKmh > 50) {
    const lookaheadSecs = [2.5, 5.5, 9.0];
    for (let i = 0; i < lookaheadSecs.length; i++) {
      const distKm = Math.min(MAX_LOOKAHEAD_KM, (speedKmh * lookaheadSecs[i]) / 3600);
      const pt = projectPointKm(query.lat, query.lng, query.headingDeg, distKm);
      push(latLngToTileXY(pt.lat, pt.lng, z));
      if (i === 1) {
        // Slight left/right flanks at mid lookahead so banking turns also stay warm
        const left = projectPointKm(query.lat, query.lng, query.headingDeg - 22, distKm);
        const right = projectPointKm(query.lat, query.lng, query.headingDeg + 22, distKm);
        push(latLngToTileXY(left.lat, left.lng, z));
        push(latLngToTileXY(right.lat, right.lng, z));
      }
    }
  } else {
    // Parked or slow: warm current tile + one neighbor at current zoom
    push(latLngToTileXY(query.lat, query.lng, z));
  }

  return out;
}

export function formatTileUrl(template: string, coord: TileCoord): string {
  return template
    .replace('{z}', String(coord.z))
    .replace('{x}', String(coord.x))
    .replace('{y}', String(coord.y));
}

export type TileFetchFn = (url: string, init?: RequestInit) => Promise<{ ok: boolean; arrayBuffer: () => Promise<ArrayBuffer> }>;

export class PredictiveTilePrefetcher {
  private templates: string[] = [];
  private readonly prefetchedKeys = new Set<string>();
  private lastPrefetchMs = -Infinity;
  private inFlight = 0;
  private readonly fetchFn: TileFetchFn;
  private readonly intervalMs: number;
  private readonly maxConcurrent: number;
  private readonly maxKeys: number;

  constructor(options?: {
    fetchFn?: TileFetchFn;
    intervalMs?: number;
    maxConcurrent?: number;
    maxKeys?: number;
  }) {
    this.fetchFn =
      options?.fetchFn ??
      ((url, init) => fetch(url, init));
    this.intervalMs = options?.intervalMs ?? PREFETCH_INTERVAL_MS;
    this.maxConcurrent = options?.maxConcurrent ?? MAX_CONCURRENT_PREFETCHES;
    this.maxKeys = options?.maxKeys ?? MAX_PREFETCHED_KEYS;
  }

  public setTileUrlTemplates(templates: string[]): void {
    this.templates = templates.filter(
      (t) => typeof t === 'string' && t.includes('{z}') && t.includes('{x}') && t.includes('{y}')
    );
  }

  public getCachedKeyCount(): number {
    return this.prefetchedKeys.size;
  }

  public getInFlightCount(): number {
    return this.inFlight;
  }

  private rememberKey(key: string): void {
    if (this.prefetchedKeys.has(key)) return;
    if (this.prefetchedKeys.size >= this.maxKeys) {
      const oldest = this.prefetchedKeys.values().next().value;
      if (oldest !== undefined) {
        this.prefetchedKeys.delete(oldest);
      }
    }
    this.prefetchedKeys.add(key);
  }

  public maybePrefetch(query: PredictiveTileQuery, nowMs: number): number {
    if (this.templates.length === 0) return 0;
    if (nowMs - this.lastPrefetchMs < this.intervalMs) return 0;
    if (this.inFlight >= this.maxConcurrent) return 0;

    this.lastPrefetchMs = nowMs;
    const coords = computePredictiveTileCoords(query);
    let dispatched = 0;

    for (let i = 0; i < coords.length; i++) {
      if (this.inFlight >= this.maxConcurrent) break;
      const coord = coords[i];
      const key = `${coord.z}/${coord.x}/${coord.y}`;
      if (this.prefetchedKeys.has(key)) continue;

      this.rememberKey(key);
      const template = this.templates[(coord.x + coord.y) % this.templates.length];
      const url = formatTileUrl(template, coord);

      this.inFlight++;
      dispatched++;

      const init = {
        mode: 'cors',
        credentials: 'omit',
        priority: 'low',
      } as RequestInit;

      this.fetchFn(url, init)
        .then((res) => (res.ok ? res.arrayBuffer() : undefined))
        .catch(() => undefined)
        .finally(() => {
          this.inFlight = Math.max(0, this.inFlight - 1);
        });
    }

    return dispatched;
  }
}
