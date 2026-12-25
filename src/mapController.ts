import maplibregl, { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { NetTerritory } from './netProtocol';
import { ACTIVE_GAME_CONFIG, DEFAULT_GAME_CONFIG } from './gameConfig';
import {
  MAP_TILE_CACHE_SIZE,
  MAP_TILE_CACHE_ZOOM_LEVELS,
  PredictiveTilePrefetcher,
} from './tilePrefetcher';

export type CameraOrientationMode = 'nose-up' | 'north-up';
export type MapVisualTheme = 'satellite' | 'tactical';

export interface CameraSnapshot {
  lat: number;
  lng: number;
  zoom: number;
  bearing: number;
  mode: CameraOrientationMode;
  following: boolean;
  loaded: boolean;
}

const OPENFREEMAP_LIBERTY_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
export const ESRI_WORLD_IMAGERY_SOURCE_ID = 'esri-world-imagery';
export const ESRI_WORLD_IMAGERY_LAYER_ID = 'esri-world-imagery-layer';
export const ESRI_WORLD_IMAGERY_ATTRIBUTION =
  '&copy; Esri, Maxar, Earthstar Geographics';
export const MAP_THEME_STORAGE_KEY = 'jetzone.mapTheme';
export const DEFAULT_FLIGHT_SCALE_KM = DEFAULT_GAME_CONFIG.map.defaultFlightScaleKm;
export const HOME_TERRITORY_FILL_OPACITY = DEFAULT_GAME_CONFIG.map.homeTerritoryFillOpacity;
export const REMOTE_TERRITORY_FILL_OPACITY = DEFAULT_GAME_CONFIG.map.remoteTerritoryFillOpacity;

/**
 * Computes the latitude-adjusted MapLibre zoom where a 120px metric ScaleControl
 * displays `scaleKm` cleanly (targeting ~100px bar width -> 1.2 * scaleKm across 120px).
 */
export function computeZoomForScaleKm(
  lat: number,
  scaleKm: number,
  minZoom = 3,
  maxZoom = 16.5
): number {
  const clampedLat = Math.max(-85, Math.min(85, lat));
  const cosLat = Math.max(0.15, Math.cos((clampedLat * Math.PI) / 180));
  const metersPerPx = Math.max(0.1, scaleKm * 10);
  const zoom = Math.log2((78271.517 * cosLat) / metersPerPx);
  return Math.max(minZoom, Math.min(maxZoom, zoom));
}

/**
 * Internal feature flag for Esri World Imagery satellite basemap + client tile cache.
 * Kept disabled by default while JetZone uses the dark-green tactical vector map.
 * To enable later: flip `ENABLE_SATELLITE_MAP_FEATURE` to `true`, or set
 * `VITE_ENABLE_SATELLITE_MAP=true` in `.env` / Cloudflare build environment variables.
 */
export const ENABLE_SATELLITE_MAP_FEATURE = DEFAULT_GAME_CONFIG.map.enableSatelliteMapFeature;

export function isSatelliteMapFeatureEnabled(envValue?: string | boolean): boolean {
  if (ENABLE_SATELLITE_MAP_FEATURE || ACTIVE_GAME_CONFIG.map.enableSatelliteMapFeature) return true;
  const raw =
    envValue !== undefined
      ? envValue
      : typeof import.meta !== 'undefined'
        ? (import.meta as { env?: Record<string, string | undefined> }).env
            ?.VITE_ENABLE_SATELLITE_MAP
        : undefined;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    return normalized === '1' || normalized === 'true' || normalized === 'yes';
  }
  return false;
}

/**
 * Builds the Esri World Imagery XYZ raster tile URL.
 * When `VITE_ARCGIS_API_KEY` is provided, appends `?token=<key>` for ArcGIS Location Platform
 * commercial quota tracking; otherwise uses the standard World Imagery MapServer endpoint.
 */
export function buildEsriImageryTileUrl(apiKey?: string): string {
  const base =
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
  const trimmed = (apiKey ?? '').trim();
  if (!trimmed) return base;
  return `${base}?token=${encodeURIComponent(trimmed)}`;
}

export function loadSavedMapTheme(satelliteEnabled = isSatelliteMapFeatureEnabled()): MapVisualTheme {
  if (!satelliteEnabled) return 'tactical';
  try {
    const raw = window.localStorage.getItem(MAP_THEME_STORAGE_KEY);
    if (raw === 'tactical' || raw === 'satellite') return raw;
  } catch {
    // Ignore storage access errors in private/restricted browsers
  }
  return 'satellite';
}

export function saveMapTheme(theme: MapVisualTheme): void {
  try {
    window.localStorage.setItem(MAP_THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage access errors
  }
}

// Heavy street-level & label-collision layers not needed from fighter-jet altitude
const CLUTTER_LAYER_PATTERNS = [
  'building',
  'poi',
  'housenumber',
  'footway',
  'path',
  'steps',
  'pedestrian',
  'service',
  'track',
  'rail_hatching',
  'casing',
  'road_minor',
  'tunnel_minor',
  'bridge_minor',
  'road_link',
  'tunnel_link',
  'bridge_link',
  'highway-name',
  'road_label',
  'motorway_junction',
  'ferry',
  'aeroway_taxiway',
];

export function normalizeBearing(deg: number): number {
  const wrapped = ((deg % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

export class TerrainMapController {
  private map: MapLibreMap;
  private mode: CameraOrientationMode = 'nose-up';
  private mapTheme: MapVisualTheme = loadSavedMapTheme();
  private following = true;
  private pointerDownOnMap = false;
  private pointerStartX = 0;
  private pointerStartY = 0;
  private wheelPauseUntilMs = 0;
  private loaded = false;
  private targetZoom: number;
  private pendingOwnedTerritories: NetTerritory[] = [];
  private pendingRemoteTerritories: NetTerritory[] = [];
  private onFollowChange?: (following: boolean) => void;
  private readonly tilePrefetcher = new PredictiveTilePrefetcher();
  private tileTemplatesDiscovered = false;

  constructor(
    container: string | HTMLElement,
    initialCenter: [number, number] = [-122.4194, 37.7749],
    initialZoom = computeZoomForScaleKm(initialCenter[1], DEFAULT_FLIGHT_SCALE_KM),
    onFollowChange?: (following: boolean) => void
  ) {
    this.targetZoom = initialZoom;
    this.onFollowChange = onFollowChange;

    this.map = new maplibregl.Map({
      container,
      style: OPENFREEMAP_LIBERTY_STYLE,
      center: initialCenter,
      zoom: initialZoom,
      minZoom: 3,
      maxZoom: 16.5,
      pitch: 0,
      maxPitch: 0,
      bearing: 0,
      attributionControl: false,
      fadeDuration: 0,
      maxTileCacheSize: MAP_TILE_CACHE_SIZE,
      maxTileCacheZoomLevels: MAP_TILE_CACHE_ZOOM_LEVELS,
      dragPan: true,
      dragRotate: true,
      keyboard: false,
    });

    this.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    this.map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-right');

    this.map.on('style.load', () => {
      this.stripHeavyLayers();
      this.applyTacticalTerrainTheme();
      if (isSatelliteMapFeatureEnabled()) {
        this.ensureSatelliteLayer();
        this.applyMapThemeVisibility();
      }
      this.ensureTerritoryLayers();
      this.loaded = true;
      void this.discoverVectorTileTemplates();
      if (this.pendingOwnedTerritories.length > 0) {
        this.renderOwnedTerritories(this.pendingOwnedTerritories);
      }
      if (this.pendingRemoteTerritories.length > 0) {
        this.renderRemoteTerritories(this.pendingRemoteTerritories);
      }
    });

    this.map.on('zoom', () => {
      this.targetZoom = this.map.getZoom();
    });

    const canvas = this.map.getCanvas();
    canvas.addEventListener('pointerdown', this.onCanvasPointerDown);
    canvas.addEventListener('wheel', this.onCanvasWheel, { passive: true });
    window.addEventListener('pointermove', this.onWindowPointerMove);
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('pointercancel', this.onWindowPointerUp);

    this.map.on('dragstart', () => {
      this.setFollowing(false);
    });
    this.map.on('rotatestart', (e) => {
      if (e.originalEvent) {
        this.setFollowing(false);
      }
    });
  }

  public getMapInstance(): MapLibreMap {
    return this.map;
  }

  public waitUntilIdle(timeoutMs = 1800): Promise<void> {
    return new Promise((resolve) => {
      if (this.loaded && this.map.loaded() && !this.map.isMoving()) {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        this.map.off('idle', done);
        clearTimeout(timer);
        resolve();
      };
      this.map.once('idle', done);
      const timer = window.setTimeout(done, timeoutMs);
    });
  }

  public jumpToLocation(
    lng: number,
    lat: number,
    zoom = computeZoomForScaleKm(lat, DEFAULT_FLIGHT_SCALE_KM),
    bearing = 0
  ): void {
    this.targetZoom = zoom;
    this.map.jumpTo({ center: [lng, lat], zoom, bearing });
  }

  private ensureTerritoryLayers(): void {
    if (this.map.getSource('home-territory')) return;

    this.map.addSource('home-territory', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });

    this.map.addLayer({
      id: 'home-territory-fill',
      type: 'fill',
      source: 'home-territory',
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: {
        'fill-color': '#22c55e',
        'fill-opacity': HOME_TERRITORY_FILL_OPACITY,
      },
    });

    this.map.addLayer({
      id: 'home-territory-glow',
      type: 'line',
      source: 'home-territory',
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: {
        'line-color': '#39ff88',
        'line-width': 5.5,
        'line-opacity': 0.24,
      },
    });

    this.map.addLayer({
      id: 'home-territory-border',
      type: 'line',
      source: 'home-territory',
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: {
        'line-color': '#39ff88',
        'line-width': 2.2,
        'line-opacity': 0.96,
      },
    });

    this.map.addLayer({
      id: 'home-marker-ring',
      type: 'circle',
      source: 'home-territory',
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 8,
        'circle-color': 'rgba(57, 255, 136, 0.22)',
        'circle-stroke-width': 1.8,
        'circle-stroke-color': '#39ff88',
      },
    });

    this.map.addLayer({
      id: 'home-marker-dot',
      type: 'circle',
      source: 'home-territory',
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 3.5,
        'circle-color': '#39ff88',
        'circle-stroke-width': 1.5,
        'circle-stroke-color': '#06150e',
      },
    });

    if (!this.map.getSource('remote-territories')) {
      this.map.addSource('remote-territories', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });

      this.map.addLayer({
        id: 'remote-territories-fill',
        type: 'fill',
        source: 'remote-territories',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: {
          'fill-color': '#ef4444',
          'fill-opacity': REMOTE_TERRITORY_FILL_OPACITY,
        },
      });

      this.map.addLayer({
        id: 'remote-territories-glow',
        type: 'line',
        source: 'remote-territories',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: {
          'line-color': '#ff4d5a',
          'line-width': 5.5,
          'line-opacity': 0.22,
        },
      });

      this.map.addLayer({
        id: 'remote-territories-border',
        type: 'line',
        source: 'remote-territories',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: {
          'line-color': '#ff4d5a',
          'line-width': 2.2,
          'line-opacity': 0.94,
        },
      });

      this.map.addLayer({
        id: 'remote-marker-dot',
        type: 'circle',
        source: 'remote-territories',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': 4,
          'circle-color': '#dc2626',
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#ffffff',
        },
      });
    }
  }

  public renderOwnedTerritories(territories: NetTerritory[]): void {
    this.pendingOwnedTerritories = territories;
    if (!this.loaded) return;
    this.ensureTerritoryLayers();
    const src = this.map.getSource('home-territory') as GeoJSONSource | undefined;
    if (!src) return;

    const features: GeoJSON.Feature[] = [];
    for (const t of territories) {
      features.push(
        {
          type: 'Feature',
          properties: { id: t.id, name: t.name, areaKm2: t.areaKm2 },
          geometry: {
            type: 'Polygon',
            coordinates: [t.ring],
          },
        },
        {
          type: 'Feature',
          properties: { id: t.id, name: t.name },
          geometry: {
            type: 'Point',
            coordinates: [t.centerLng, t.centerLat],
          },
        }
      );
    }

    src.setData({
      type: 'FeatureCollection',
      features,
    });
  }

  public renderRemoteTerritories(territories: NetTerritory[]): void {
    this.pendingRemoteTerritories = territories;
    if (!this.loaded) return;
    this.ensureTerritoryLayers();
    const src = this.map.getSource('remote-territories') as GeoJSONSource | undefined;
    if (!src) return;

    const features: GeoJSON.Feature[] = [];
    for (const t of territories) {
      features.push(
        {
          type: 'Feature',
          properties: { ownerId: t.ownerId, callsign: t.ownerCallsign, name: t.name },
          geometry: {
            type: 'Polygon',
            coordinates: [t.ring],
          },
        },
        {
          type: 'Feature',
          properties: { ownerId: t.ownerId, callsign: t.ownerCallsign },
          geometry: {
            type: 'Point',
            coordinates: [t.centerLng, t.centerLat],
          },
        }
      );
    }

    src.setData({
      type: 'FeatureCollection',
      features,
    });
  }

  private onCanvasPointerDown = (e: PointerEvent): void => {
    this.pointerDownOnMap = true;
    this.pointerStartX = e.clientX;
    this.pointerStartY = e.clientY;
  };

  private onCanvasWheel = (): void => {
    this.wheelPauseUntilMs = performance.now() + 180;
  };

  private onWindowPointerMove = (e: PointerEvent): void => {
    if (!this.pointerDownOnMap) return;
    const dx = e.clientX - this.pointerStartX;
    const dy = e.clientY - this.pointerStartY;
    if (dx * dx + dy * dy >= 16) {
      this.setFollowing(false);
    }
  };

  private onWindowPointerUp = (): void => {
    this.pointerDownOnMap = false;
  };

  private stripHeavyLayers(): void {
    const layers = this.map.getStyle().layers ?? [];
    for (const layer of layers) {
      const id = layer.id.toLowerCase();
      if (
        layer.type === 'fill-extrusion' ||
        id.includes('one_way_arrow') ||
        id.includes('shield') ||
        CLUTTER_LAYER_PATTERNS.some((pattern) => id.includes(pattern))
      ) {
        if (this.map.getLayer(layer.id)) {
          this.map.removeLayer(layer.id);
        }
      }
    }
  }

  /**
   * Re-themes the OpenFreeMap Liberty vector style in-place into a fast 60 FPS
   * dark-green tactical terrain map (deep forest land, dark navy ocean, crisp
   * city labels, zero raster-dem hillshading or extra tile requests).
   */
  private applyTacticalTerrainTheme(): void {
    const layers = this.map.getStyle().layers ?? [];
    const safePaint = (layerId: string, prop: string, value: unknown) => {
      try {
        this.map.setPaintProperty(layerId, prop, value);
      } catch {
        // Ignore unsupported property on optional/custom layers
      }
    };

    for (const layer of layers) {
      const id = layer.id;
      const lower = id.toLowerCase();

      if (layer.type === 'background') {
        safePaint(id, 'background-color', '#0c1e15');
        continue;
      }

      if (layer.type === 'raster' && lower === 'natural_earth') {
        safePaint(id, 'raster-brightness-min', 0.03);
        safePaint(id, 'raster-brightness-max', 0.26);
        safePaint(id, 'raster-contrast', 0.28);
        safePaint(id, 'raster-saturation', -0.35);
        safePaint(id, 'raster-hue-rotate', 40);
        safePaint(id, 'raster-opacity', ['interpolate', ['linear'], ['zoom'], 0, 0.72, 6, 0.45, 8, 0]);
        continue;
      }

      if (layer.type === 'fill') {
        if (lower === 'water') {
          safePaint(id, 'fill-color', '#061523');
          safePaint(id, 'fill-opacity', 1);
        } else if (lower === 'landcover_wood') {
          safePaint(id, 'fill-color', '#0a2214');
          safePaint(id, 'fill-opacity', 0.9);
        } else if (lower === 'park') {
          safePaint(id, 'fill-color', '#122e1d');
          safePaint(id, 'fill-opacity', 0.85);
        } else if (lower === 'landcover_grass') {
          safePaint(id, 'fill-color', '#132d1c');
          safePaint(id, 'fill-opacity', 0.8);
        } else if (lower === 'landcover_wetland') {
          safePaint(id, 'fill-color', '#0d2624');
          safePaint(id, 'fill-opacity', 0.8);
        } else if (lower === 'landcover_sand') {
          safePaint(id, 'fill-color', '#1a291b');
          safePaint(id, 'fill-opacity', 0.82);
        } else if (lower === 'landcover_ice') {
          safePaint(id, 'fill-color', '#182f32');
          safePaint(id, 'fill-opacity', 0.85);
        } else if (lower === 'landuse_residential') {
          safePaint(id, 'fill-color', '#13241c');
          safePaint(id, 'fill-opacity', 0.82);
        } else if (lower.startsWith('landuse_')) {
          safePaint(id, 'fill-color', '#12261c');
          safePaint(id, 'fill-opacity', 0.65);
        } else if (lower === 'aeroway_fill') {
          safePaint(id, 'fill-color', '#182b23');
        } else if (lower === 'road_area_pattern') {
          safePaint(id, 'fill-color', '#162920');
        }
        continue;
      }

      if (layer.type === 'line') {
        if (lower.startsWith('waterway')) {
          safePaint(id, 'line-color', '#0b263a');
        } else if (lower === 'park_outline') {
          safePaint(id, 'line-color', '#1c442b');
          safePaint(id, 'line-opacity', 0.55);
        } else if (lower === 'aeroway_runway') {
          safePaint(id, 'line-color', '#325241');
        } else if (lower === 'aeroway_taxiway') {
          safePaint(id, 'line-color', '#253e31');
        } else if (lower === 'boundary_2') {
          safePaint(id, 'line-color', '#336b4f');
          safePaint(id, 'line-opacity', 0.78);
        } else if (lower === 'boundary_3') {
          safePaint(id, 'line-color', '#254f3b');
          safePaint(id, 'line-opacity', 0.65);
        } else if (lower === 'boundary_disputed') {
          safePaint(id, 'line-color', '#3f6e52');
          safePaint(id, 'line-opacity', 0.6);
        } else if (lower.includes('casing')) {
          safePaint(id, 'line-color', '#08140e');
        } else if (lower.includes('motorway')) {
          safePaint(id, 'line-color', '#345e46');
        } else if (lower.includes('trunk') || lower.includes('primary')) {
          safePaint(id, 'line-color', '#284a37');
        } else if (lower.includes('secondary') || lower.includes('tertiary')) {
          safePaint(id, 'line-color', '#1e392a');
        } else if (lower.includes('rail')) {
          safePaint(id, 'line-color', '#1f362c');
        } else if (lower.includes('road') || lower.includes('bridge') || lower.includes('tunnel')) {
          safePaint(id, 'line-color', '#172d21');
        }
        continue;
      }

      if (layer.type === 'symbol') {
        if (lower.includes('water')) {
          safePaint(id, 'text-color', '#5b8fb0');
          safePaint(id, 'text-halo-color', '#04101b');
          safePaint(id, 'text-halo-width', 1.2);
        } else if (lower.startsWith('label_country')) {
          safePaint(id, 'text-color', '#b9e8cc');
          safePaint(id, 'text-halo-color', '#05110b');
          safePaint(id, 'text-halo-width', 1.4);
        } else if (lower === 'label_state') {
          safePaint(id, 'text-color', '#88bfa0');
          safePaint(id, 'text-halo-color', '#05110b');
          safePaint(id, 'text-halo-width', 1.2);
        } else if (lower === 'label_city_capital' || lower === 'label_city') {
          safePaint(id, 'text-color', '#dff7e8');
          safePaint(id, 'text-halo-color', '#05110b');
          safePaint(id, 'text-halo-width', 1.4);
        } else if (lower.startsWith('label_')) {
          safePaint(id, 'text-color', '#a3cbb4');
          safePaint(id, 'text-halo-color', '#05110b');
          safePaint(id, 'text-halo-width', 1.2);
        } else if (lower === 'airport') {
          safePaint(id, 'text-color', '#8fd4b0');
          safePaint(id, 'text-halo-color', '#05110b');
          safePaint(id, 'text-halo-width', 1.2);
        } else if (lower.startsWith('highway-name')) {
          safePaint(id, 'text-color', '#7da68f');
          safePaint(id, 'text-halo-color', '#07140d');
          safePaint(id, 'text-halo-width', 1.1);
        }
      }
    }
  }

  /**
   * Inserts Esri World Imagery below vector boundaries and city/place labels
   * while leaving the underlying vector `water` fill layer active so `isPointOnMapWater()`
   * continues to reject ocean/lake base placements with zero regressions.
   */
  private ensureSatelliteLayer(): void {
    if (!this.map.getSource(ESRI_WORLD_IMAGERY_SOURCE_ID)) {
      const envKey =
        typeof import.meta !== 'undefined'
          ? (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_ARCGIS_API_KEY
          : undefined;
      this.map.addSource(ESRI_WORLD_IMAGERY_SOURCE_ID, {
        type: 'raster',
        tiles: [buildEsriImageryTileUrl(envKey)],
        tileSize: 256,
        maxzoom: 17,
        attribution: ESRI_WORLD_IMAGERY_ATTRIBUTION,
      });
    }

    if (!this.map.getLayer(ESRI_WORLD_IMAGERY_LAYER_ID)) {
      const layers = this.map.getStyle().layers ?? [];
      // Place satellite imagery right beneath country/state borders and text labels
      // so real satellite terrain + crisp tactical city names render together.
      const beforeLayer = layers.find((l) => {
        const id = l.id.toLowerCase();
        return id.startsWith('boundary_') || l.type === 'symbol';
      });

      this.map.addLayer(
        {
          id: ESRI_WORLD_IMAGERY_LAYER_ID,
          type: 'raster',
          source: ESRI_WORLD_IMAGERY_SOURCE_ID,
          layout: {
            visibility: this.mapTheme === 'satellite' ? 'visible' : 'none',
          },
          paint: {
            'raster-opacity': 1,
            // Subtle tactical grading so phosphor-green HUD, hex bases, and jets pop cleanly
            'raster-brightness-min': 0.02,
            'raster-brightness-max': 0.86,
            'raster-contrast': 0.14,
            'raster-saturation': -0.1,
            'raster-fade-duration': 0,
          },
        },
        beforeLayer?.id
      );
    }
  }

  private applyMapThemeVisibility(): void {
    if (!this.map.getLayer(ESRI_WORLD_IMAGERY_LAYER_ID)) return;
    const isSat = this.mapTheme === 'satellite';
    this.map.setLayoutProperty(
      ESRI_WORLD_IMAGERY_LAYER_ID,
      'visibility',
      isSat ? 'visible' : 'none'
    );

    // Boost city/border label halos slightly on satellite imagery for high contrast
    const layers = this.map.getStyle().layers ?? [];
    for (const layer of layers) {
      if (layer.type !== 'symbol') continue;
      const lower = layer.id.toLowerCase();
      if (lower.startsWith('label_') || lower === 'airport') {
        try {
          this.map.setPaintProperty(layer.id, 'text-halo-color', isSat ? '#030806' : '#05110b');
          this.map.setPaintProperty(layer.id, 'text-halo-width', isSat ? 1.8 : 1.3);
        } catch {
          // Ignore unsupported paint properties
        }
      }
    }
  }

  public getMapTheme(): MapVisualTheme {
    return this.mapTheme;
  }

  public setMapTheme(next: MapVisualTheme): void {
    const effective: MapVisualTheme =
      next === 'satellite' && !isSatelliteMapFeatureEnabled() ? 'tactical' : next;
    if (this.mapTheme === effective) return;
    this.mapTheme = effective;
    saveMapTheme(effective);
    if (this.loaded && isSatelliteMapFeatureEnabled()) {
      this.ensureSatelliteLayer();
      this.applyMapThemeVisibility();
    }
  }

  public toggleMapTheme(): MapVisualTheme {
    if (!isSatelliteMapFeatureEnabled()) {
      this.mapTheme = 'tactical';
      return 'tactical';
    }
    const next: MapVisualTheme = this.mapTheme === 'satellite' ? 'tactical' : 'satellite';
    this.setMapTheme(next);
    return next;
  }

  public isFollowing(): boolean {
    return this.following;
  }

  public setFollowing(next: boolean): void {
    if (this.following === next) return;
    this.following = next;
    this.onFollowChange?.(this.following);
  }

  public getMode(): CameraOrientationMode {
    return this.mode;
  }

  public setMode(nextMode: CameraOrientationMode): void {
    this.mode = nextMode;
    if (!this.following && nextMode === 'north-up') {
      this.map.easeTo({ bearing: 0, duration: 240 });
    }
  }

  public toggleMode(): CameraOrientationMode {
    const next = this.mode === 'nose-up' ? 'north-up' : 'nose-up';
    this.setMode(next);
    return next;
  }

  public zoomBy(delta: number): void {
    this.targetZoom = Math.max(3, Math.min(16.5, this.targetZoom + delta));
    this.map.setZoom(this.targetZoom);
  }

  public getBearing(): number {
    return normalizeBearing(this.map.getBearing());
  }

  public getZoom(): number {
    return this.map.getZoom();
  }

  public getCenter(): { lat: number; lng: number } {
    const c = this.map.getCenter();
    return { lat: c.lat, lng: c.lng };
  }

  public getBounds(): { west: number; east: number; north: number; south: number } {
    const b = this.map.getBounds();
    return {
      west: b.getWest(),
      east: b.getEast(),
      north: b.getNorth(),
      south: b.getSouth(),
    };
  }

  public onRender(cb: () => void): void {
    this.map.on('render', cb);
  }

  private async discoverVectorTileTemplates(): Promise<void> {
    if (this.tileTemplatesDiscovered) return;
    this.tileTemplatesDiscovered = true;
    try {
      const sources = this.map.getStyle()?.sources;
      if (!sources) return;
      for (const src of Object.values(sources)) {
        if (!src || src.type !== 'vector') continue;
        if (Array.isArray(src.tiles) && src.tiles.length > 0) {
          this.tilePrefetcher.setTileUrlTemplates(src.tiles);
          return;
        }
        if (typeof src.url === 'string' && src.url.startsWith('http')) {
          const res = await fetch(src.url, { mode: 'cors', credentials: 'omit' });
          if (!res.ok) continue;
          const tileJson = (await res.json()) as { tiles?: unknown };
          if (Array.isArray(tileJson.tiles)) {
            const urls = tileJson.tiles.filter((u): u is string => typeof u === 'string');
            if (urls.length > 0) {
              this.tilePrefetcher.setTileUrlTemplates(urls);
              return;
            }
          }
        }
      }
    } catch {
      // Non-critical optimization: never break map rendering if TileJSON discovery fails
    }
  }

  public prefetchAhead(
    lat: number,
    lng: number,
    headingDeg: number,
    speedKmh: number,
    nowMs: number
  ): void {
    if (!this.loaded) return;
    this.tilePrefetcher.maybePrefetch(
      {
        lat,
        lng,
        headingDeg,
        speedKmh,
        zoom: this.map.getZoom(),
      },
      nowMs
    );
  }

  public setFlightCamera(lng: number, lat: number, bearingDeg: number, zoom?: number): boolean {
    if (this.pointerDownOnMap || performance.now() < this.wheelPauseUntilMs) return false;
    if (zoom !== undefined) {
      this.targetZoom = zoom;
      this.map.jumpTo({
        center: [lng, lat],
        bearing: bearingDeg,
        zoom,
      });
    } else {
      this.map.jumpTo({
        center: [lng, lat],
        bearing: bearingDeg,
      });
    }
    return true;
  }

  public project(lng: number, lat: number): { x: number; y: number } {
    const pt = this.map.project([lng, lat]);
    return { x: pt.x, y: pt.y };
  }

  public unproject(x: number, y: number): { lat: number; lng: number } {
    const ll = this.map.unproject([x, y]);
    return { lat: ll.lat, lng: ll.lng };
  }

  public getCanvas(): HTMLCanvasElement {
    return this.map.getCanvas();
  }

  public getSnapshot(): CameraSnapshot {
    const center = this.map.getCenter();
    return {
      lat: center.lat,
      lng: center.lng,
      zoom: this.map.getZoom(),
      bearing: normalizeBearing(this.map.getBearing()),
      mode: this.mode,
      following: this.following,
      loaded: this.loaded,
    };
  }

  public destroy(): void {
    const canvas = this.map.getCanvas();
    canvas.removeEventListener('pointerdown', this.onCanvasPointerDown);
    canvas.removeEventListener('wheel', this.onCanvasWheel);
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    window.removeEventListener('pointerup', this.onWindowPointerUp);
    window.removeEventListener('pointercancel', this.onWindowPointerUp);
    this.map.remove();
  }
}
