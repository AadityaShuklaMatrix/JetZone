import maplibregl, { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { NetTerritory } from './netProtocol';

export type CameraOrientationMode = 'nose-up' | 'north-up';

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

// Heavy street-level layers not needed from fighter-jet altitude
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
];

export function normalizeBearing(deg: number): number {
  const wrapped = ((deg % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

export class TerrainMapController {
  private map: MapLibreMap;
  private mode: CameraOrientationMode = 'nose-up';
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

  constructor(
    container: string | HTMLElement,
    initialCenter: [number, number] = [-122.4194, 37.7749],
    initialZoom = 11.8,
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
      maxTileCacheSize: 120,
      dragPan: true,
      dragRotate: true,
      keyboard: false,
    });

    this.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    this.map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-right');

    this.map.on('style.load', () => {
      this.stripHeavyLayers();
      this.ensureTerritoryLayers();
      this.loaded = true;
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

  public jumpToLocation(lng: number, lat: number, zoom = 11.8, bearing = 0): void {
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
        'fill-opacity': 0.16,
      },
    });

    this.map.addLayer({
      id: 'home-territory-glow',
      type: 'line',
      source: 'home-territory',
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: {
        'line-color': '#39ff88',
        'line-width': 6,
        'line-opacity': 0.32,
        'line-blur': 2,
      },
    });

    this.map.addLayer({
      id: 'home-territory-border',
      type: 'line',
      source: 'home-territory',
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: {
        'line-color': '#15803d',
        'line-width': 2.4,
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
        'circle-stroke-color': '#15803d',
      },
    });

    this.map.addLayer({
      id: 'home-marker-dot',
      type: 'circle',
      source: 'home-territory',
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 3.5,
        'circle-color': '#16a34a',
        'circle-stroke-width': 1.5,
        'circle-stroke-color': '#ffffff',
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
          'fill-opacity': 0.15,
        },
      });

      this.map.addLayer({
        id: 'remote-territories-glow',
        type: 'line',
        source: 'remote-territories',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: {
          'line-color': '#f87171',
          'line-width': 6,
          'line-opacity': 0.28,
          'line-blur': 3,
        },
      });

      this.map.addLayer({
        id: 'remote-territories-border',
        type: 'line',
        source: 'remote-territories',
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: {
          'line-color': '#dc2626',
          'line-width': 2.4,
          'line-opacity': 0.92,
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
        CLUTTER_LAYER_PATTERNS.some((pattern) => id.includes(pattern))
      ) {
        if (this.map.getLayer(layer.id)) {
          this.map.removeLayer(layer.id);
        }
      }
    }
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

  public setFlightCamera(lng: number, lat: number, bearingDeg: number, zoom?: number): void {
    if (this.pointerDownOnMap || performance.now() < this.wheelPauseUntilMs) return;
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
