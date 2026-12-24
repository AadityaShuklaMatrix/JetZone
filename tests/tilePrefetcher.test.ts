import { describe, expect, it } from 'vitest';
import {
  computePredictiveTileCoords,
  formatTileUrl,
  latLngToTileXY,
  MAP_TILE_CACHE_SIZE,
  MAP_TILE_CACHE_ZOOM_LEVELS,
  PredictiveTilePrefetcher,
} from '../src/tilePrefetcher';

describe('Predictive Forward Vector-Tile Prefetcher & Multi-Scale Cache', () => {
  it('uses an enlarged multi-scale MapLibre tile cache configuration', () => {
    expect(MAP_TILE_CACHE_SIZE).toBeGreaterThanOrEqual(512);
    expect(MAP_TILE_CACHE_ZOOM_LEVELS).toBeGreaterThanOrEqual(6);
  });

  it('computes exact Web Mercator tile coordinates with antimeridian wrap and polar clamping', () => {
    // Equator / prime meridian at zoom 1 -> tile (1, 1)
    expect(latLngToTileXY(0, 0, 1)).toEqual({ z: 1, x: 1, y: 1 });
    // Antimeridian wrap: +181 deg == -179 deg
    const wrappedPos = latLngToTileXY(20, 181, 8);
    const wrappedNeg = latLngToTileXY(20, -179, 8);
    expect(wrappedPos).toEqual(wrappedNeg);
    expect(wrappedPos.x).toBeGreaterThanOrEqual(0);
    expect(wrappedPos.x).toBeLessThan(256);

    // Extreme latitudes clamp cleanly into [0, 2^z - 1]
    const north = latLngToTileXY(89.9, 10, 6);
    const south = latLngToTileXY(-89.9, 10, 6);
    expect(north.y).toBe(0);
    expect(south.y).toBe(63);
  });

  it('projects forward lookahead tiles along heading and includes z-2 / z-4 multi-scale overview tiles', () => {
    // Flying due North (heading 0) at 8,000 km/h at zoom 12 from Hyderabad
    const current = latLngToTileXY(17.385, 78.4867, 12);
    const coords = computePredictiveTileCoords({
      lat: 17.385,
      lng: 78.4867,
      headingDeg: 0,
      speedKmh: 8000,
      zoom: 12.6,
    });

    // Must include multi-scale overview tiles at z=10 and z=8
    expect(coords.some((c) => c.z === 10)).toBe(true);
    expect(coords.some((c) => c.z === 8)).toBe(true);

    // Forward tiles at z=12 when flying North must have strictly smaller y than current tile
    const forwardZ12 = coords.filter((c) => c.z === 12);
    expect(forwardZ12.length).toBeGreaterThanOrEqual(2);
    expect(forwardZ12.some((c) => c.y < current.y)).toBe(true);

    // No duplicate tile keys
    const keys = coords.map((c) => `${c.z}/${c.x}/${c.y}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('throttles prefetching, enforces max concurrency, deduplicates, and bounds cache memory', async () => {
    const requestedUrls: string[] = [];
    const resolvers: Array<() => void> = [];

    const prefetcher = new PredictiveTilePrefetcher({
      intervalMs: 1000,
      maxConcurrent: 2,
      maxKeys: 3,
      fetchFn: (url) => {
        requestedUrls.push(url);
        return new Promise((resolve) => {
          resolvers.push(() =>
            resolve({
              ok: true,
              arrayBuffer: async () => new ArrayBuffer(0),
            })
          );
        });
      },
    });

    prefetcher.setTileUrlTemplates(['https://tiles.example.com/planet/{z}/{x}/{y}.pbf']);
    expect(formatTileUrl('https://tiles.example.com/{z}/{x}/{y}.pbf', { z: 10, x: 5, y: 7 })).toBe(
      'https://tiles.example.com/10/5/7.pbf'
    );

    // First call dispatches at most maxConcurrent (2) requests
    const first = prefetcher.maybePrefetch(
      { lat: 17.385, lng: 78.4867, headingDeg: 90, speedKmh: 6000, zoom: 12 },
      1000
    );
    expect(first).toBe(2);
    expect(prefetcher.getInFlightCount()).toBe(2);

    // Call within throttle window is ignored
    const throttled = prefetcher.maybePrefetch(
      { lat: 17.385, lng: 78.4867, headingDeg: 90, speedKmh: 6000, zoom: 12 },
      1500
    );
    expect(throttled).toBe(0);

    // Resolve in-flight requests
    while (resolvers.length > 0) {
      resolvers.shift()!();
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(prefetcher.getInFlightCount()).toBe(0);

    // Next call after throttle window dispatches new unseen tiles without exceeding maxKeys (3)
    const second = prefetcher.maybePrefetch(
      { lat: 17.385, lng: 78.4867, headingDeg: 90, speedKmh: 6000, zoom: 12 },
      2500
    );
    expect(second).toBe(2);
    expect(prefetcher.getCachedKeyCount()).toBeLessThanOrEqual(3);
    expect(requestedUrls.length).toBe(4);
    // Every dispatched URL must be unique across the two batches
    expect(new Set(requestedUrls).size).toBe(4);
  });
});
