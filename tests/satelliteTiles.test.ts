import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildEsriImageryTileUrl,
  computeZoomForScaleKm,
  DEFAULT_FLIGHT_SCALE_KM,
  ENABLE_SATELLITE_MAP_FEATURE,
  ESRI_WORLD_IMAGERY_ATTRIBUTION,
  HOME_TERRITORY_FILL_OPACITY,
  isSatelliteMapFeatureEnabled,
  loadSavedMapTheme,
  REMOTE_TERRITORY_FILL_OPACITY,
} from '../src/mapController';
import {
  isCacheableSatelliteTileUrl,
  normalizeSatelliteTileCacheKey,
} from '../src/tileCache';

describe('Esri World Imagery & Client Tile Cache', () => {
  it('keeps the satellite basemap disabled by default and defaults to tactical dark map', () => {
    expect(ENABLE_SATELLITE_MAP_FEATURE).toBe(false);
    expect(isSatelliteMapFeatureEnabled(undefined)).toBe(false);
    expect(isSatelliteMapFeatureEnabled('false')).toBe(false);
    expect(isSatelliteMapFeatureEnabled('0')).toBe(false);
    expect(isSatelliteMapFeatureEnabled('true')).toBe(true);
    expect(isSatelliteMapFeatureEnabled('1')).toBe(true);
    expect(isSatelliteMapFeatureEnabled(true)).toBe(true);
    expect(loadSavedMapTheme(false)).toBe('tactical');
    expect(loadSavedMapTheme(true)).toBe('satellite');
  });

  it('builds the standard Esri World Imagery tile URL without an API key', () => {
    expect(buildEsriImageryTileUrl()).toBe(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
    );
    expect(buildEsriImageryTileUrl('   ')).toBe(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
    );
    expect(ESRI_WORLD_IMAGERY_ATTRIBUTION).toContain('Esri');
  });

  it('appends a trimmed, URL-encoded ArcGIS token when an API key is provided', () => {
    expect(buildEsriImageryTileUrl('  AAPK_test+key/123  ')).toBe(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=AAPK_test%2Bkey%2F123'
    );
  });

  it('strictly scopes the tile cache to HTTPS Esri World Imagery tiles only', () => {
    // Valid tiles
    expect(
      isCacheableSatelliteTileUrl(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/11/791/327'
      )
    ).toBe(true);
    expect(
      isCacheableSatelliteTileUrl(
        'https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/14/6328/2618?token=abc123'
      )
    ).toBe(true);

    // Must reject non-HTTPS, app routes, lookalike domains, and non-tile paths
    expect(
      isCacheableSatelliteTileUrl(
        'http://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/11/791/327'
      )
    ).toBe(false);
    expect(
      isCacheableSatelliteTileUrl(
        'https://server.arcgisonline.com.evil.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/11/791/327'
      )
    ).toBe(false);
    expect(
      isCacheableSatelliteTileUrl('https://jetzone.fun/api/auth/me')
    ).toBe(false);
    expect(
      isCacheableSatelliteTileUrl('https://tiles.openfreemap.org/planet/20250101/11/327/791.pbf')
    ).toBe(false);
    expect(
      isCacheableSatelliteTileUrl(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/11/abc/327'
      )
    ).toBe(false);
    expect(isCacheableSatelliteTileUrl('not-a-url')).toBe(false);
  });

  it('normalizes cache keys by stripping query tokens so rotated keys still reuse cached tiles', () => {
    const withToken =
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/12/1582/655?token=secret123';
    const withoutToken =
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/12/1582/655';
    expect(normalizeSatelliteTileCacheKey(withToken)).toBe(withoutToken);
    expect(normalizeSatelliteTileCacheKey(withoutToken)).toBe(withoutToken);
  });

  it('ships public/tile-cache-sw.js with a bounded tile cap and strict Esri URL scoping', () => {
    const swPath = path.resolve(process.cwd(), 'public/tile-cache-sw.js');
    expect(fs.existsSync(swPath)).toBe(true);
    const swCode = fs.readFileSync(swPath, 'utf8');
    expect(swCode).toContain('MAX_CACHED_TILES = 800');
    expect(swCode).toContain("if (req.method !== 'GET') return;");
    expect(swCode).toContain('World_Imagery');
    expect(swCode).toContain('trimTileCache');
  });

  it('starts at 3 km metric scale across latitudes and keeps hexagon fills subtle/transparent', () => {
    expect(DEFAULT_FLIGHT_SCALE_KM).toBe(3);
    expect(HOME_TERRITORY_FILL_OPACITY).toBeGreaterThan(0);
    expect(HOME_TERRITORY_FILL_OPACITY).toBeLessThanOrEqual(0.14);
    expect(REMOTE_TERRITORY_FILL_OPACITY).toBeGreaterThan(0);
    expect(REMOTE_TERRITORY_FILL_OPACITY).toBeLessThanOrEqual(0.14);

    // MapLibre ScaleControl (maxWidth=120px) rounds maxMeters down to 1/2/3/5 * 10^k.
    // For 3 km, 120px must span strictly [3000m, 5000m) at every latitude.
    for (const lat of [0, 18.0, 37.7749, 51.5074, -33.8688]) {
      const z = computeZoomForScaleKm(lat, DEFAULT_FLIGHT_SCALE_KM);
      const metersPerPx = (78271.517 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, z);
      const maxMeters120Px = metersPerPx * 120;
      expect(maxMeters120Px).toBeGreaterThanOrEqual(3000);
      expect(maxMeters120Px).toBeLessThan(5000);
    }
  });
});
