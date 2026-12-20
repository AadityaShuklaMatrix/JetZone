import maplibregl, { StyleSpecification } from 'maplibre-gl';
import { LatLng, radToDeg } from '../shared/grid';

export type ViewMode = 'FLIGHT' | 'DEFCON';
export type FlightCamOrientation = 'NOSE_UP' | 'NORTH_UP';

/**
 * Google-Terrain-style physical relief map using free, key-free open tile sources:
 * - AWS Terrain Tiles (Terrarium DEM) for NW-lit shaded mountain/valley relief
 * - CARTO Voyager raster overlay for crisp roads, rivers, parks, cities & place labels
 */
function buildTerrainStyle(): StyleSpecification {
  return {
    version: 8,
    name: 'GlobeJet Terrain Relief',
    sources: {
      'terrain-dem': {
        type: 'raster-dem',
        tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
        tileSize: 256,
        encoding: 'terrarium',
        maxzoom: 15,
      },
      'voyager-base': {
        type: 'raster',
        tiles: [
          'https://a.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
          'https://b.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
          'https://c.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
        ],
        tileSize: 256,
        attribution: '© OpenStreetMap contributors © CARTO • Terrain: Mapzen/AWS',
        maxzoom: 18,
      },
    },
    layers: [
      {
        id: 'bg-land',
        type: 'background',
        paint: { 'background-color': '#dde6d5' },
      },
      {
        id: 'voyager-layer',
        type: 'raster',
        source: 'voyager-base',
        paint: {
          'raster-opacity': 0.92,
          'raster-saturation': 0.12,
          'raster-contrast': 0.08,
        },
      },
      {
        id: 'terrain-hillshade',
        type: 'hillshade',
        source: 'terrain-dem',
        paint: {
          'hillshade-exaggeration': 0.65,
          'hillshade-shadow-color': '#495a4f',
          'hillshade-highlight-color': '#fffdf5',
          'hillshade-accent-color': '#788e74',
          'hillshade-illumination-direction': 315,
        },
      },
    ],
  };
}

/** Deep-black neon tactical base style for DEFCON Fleet View. */
function buildDefconStyle(): StyleSpecification {
  return {
    version: 8,
    name: 'GlobeJet DEFCON Tactical',
    sources: {
      'dark-base': {
        type: 'raster',
        tiles: [
          'https://a.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}.png',
          'https://b.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}.png',
        ],
        tileSize: 256,
        attribution: '© OpenStreetMap contributors © CARTO',
        maxzoom: 14,
      },
    },
    layers: [
      {
        id: 'defcon-bg',
        type: 'background',
        paint: { 'background-color': '#02060d' },
      },
      {
        id: 'defcon-coast',
        type: 'raster',
        source: 'dark-base',
        paint: {
          'raster-opacity': 0.55,
          'raster-brightness-max': 0.55,
          'raster-contrast': 0.4,
          'raster-saturation': -0.85,
          'raster-hue-rotate': 185,
        },
      },
    ],
  };
}

export class MapController {
  readonly map: maplibregl.Map;
  private viewMode: ViewMode = 'FLIGHT';
  private camOrientation: FlightCamOrientation = 'NOSE_UP';
  private ready = false;
  private pendingCenter: LatLng | null = null;
  private mapClickCb: ((pos: LatLng) => void) | null = null;

  constructor(container: HTMLElement) {
    this.map = new maplibregl.Map({
      container,
      style: buildTerrainStyle(),
      center: [77.209, 28.6139],
      zoom: 11.7,
      pitch: 0,
      bearing: 0,
      interactive: true,
      dragPan: false,
      scrollZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      dragRotate: false,
      keyboard: false,
      touchZoomRotate: false,
      attributionControl: { compact: true },
    });

    this.map.on('load', () => {
      this.ready = true;
      if (this.pendingCenter) {
        this.map.jumpTo({ center: [this.pendingCenter.lng, this.pendingCenter.lat] });
        this.pendingCenter = null;
      }
    });

    this.map.on('click', e => {
      if (this.mapClickCb) {
        this.mapClickCb({ lat: e.lngLat.lat, lng: e.lngLat.lng });
      }
    });
  }

  onMapClick(cb: (pos: LatLng) => void): void {
    this.mapClickCb = cb;
  }

  getViewMode(): ViewMode {
    return this.viewMode;
  }

  getCamOrientation(): FlightCamOrientation {
    return this.camOrientation;
  }

  setViewMode(mode: ViewMode, focusPos?: LatLng): void {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    const center = focusPos ?? { lat: this.map.getCenter().lat, lng: this.map.getCenter().lng };

    if (mode === 'DEFCON') {
      this.map.setStyle(buildDefconStyle());
      this.map.dragPan.enable();
      this.map.scrollZoom.enable();
      this.map.doubleClickZoom.enable();
      this.map.touchZoomRotate.enable();
      this.map.jumpTo({
        center: [center.lng, center.lat],
        zoom: 9.6,
        bearing: 0,
        pitch: 0,
      });
    } else {
      this.map.setStyle(buildTerrainStyle());
      this.map.dragPan.disable();
      this.map.scrollZoom.disable();
      this.map.doubleClickZoom.disable();
      this.map.touchZoomRotate.disable();
      this.map.jumpTo({
        center: [center.lng, center.lat],
        zoom: 11.7,
        pitch: 0,
      });
    }
  }

  setCamOrientation(orientation: FlightCamOrientation): void {
    this.camOrientation = orientation;
    if (orientation === 'NORTH_UP' && this.viewMode === 'FLIGHT') {
      this.map.jumpTo({ bearing: 0 });
    }
  }

  syncCameraToJet(pos: LatLng, headingRad: number): void {
    if (this.viewMode !== 'FLIGHT') return;
    if (!this.ready) {
      this.pendingCenter = pos;
      return;
    }
    const targetBearing = this.camOrientation === 'NOSE_UP' ? radToDeg(headingRad) : 0;
    this.map.jumpTo({
      center: [pos.lng, pos.lat],
      bearing: targetBearing,
    });
  }

  jumpTo(pos: LatLng, zoom?: number): void {
    this.map.jumpTo({
      center: [pos.lng, pos.lat],
      ...(zoom !== undefined ? { zoom } : {}),
    });
  }

  project(pos: LatLng): { x: number; y: number } {
    const pt = this.map.project([pos.lng, pos.lat]);
    return { x: pt.x, y: pt.y };
  }

  unproject(px: number, py: number): LatLng {
    const ll = this.map.unproject([px, py]);
    return { lat: ll.lat, lng: ll.lng };
  }

  getZoom(): number {
    return this.map.getZoom();
  }

  getBearingDeg(): number {
    return this.map.getBearing();
  }

  resize(): void {
    this.map.resize();
  }
}
