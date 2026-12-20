import maplibregl, { Map as MapLibreMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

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
const AWS_TERRARIUM_DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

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
  private onFollowChange?: (following: boolean) => void;

  constructor(
    container: string | HTMLElement,
    initialCenter: [number, number] = [-122.4194, 37.7749],
    initialZoom = 13.2,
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
      // Keep full map navigation enabled; dragging unlocks follow mode automatically.
      dragPan: true,
      dragRotate: true,
      keyboard: false,
    });

    this.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    this.map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-right');

    this.map.on('style.load', () => {
      this.addTerrainHillshade();
      this.loaded = true;
    });

    this.map.on('zoom', () => {
      this.targetZoom = this.map.getZoom();
    });

    // Pause flight camera updates as soon as the user presses down on the map canvas,
    // so MapLibre's drag/rotate gesture is never interrupted by per-frame jumpTo() calls.
    const canvas = this.map.getCanvas();
    canvas.addEventListener('pointerdown', this.onCanvasPointerDown);
    canvas.addEventListener('wheel', this.onCanvasWheel, { passive: true });
    window.addEventListener('pointermove', this.onWindowPointerMove);
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('pointercancel', this.onWindowPointerUp);

    // Also unlock if MapLibre reports a drag or rotate directly
    this.map.on('dragstart', () => {
      this.setFollowing(false);
    });
    this.map.on('rotatestart', (e) => {
      if (e.originalEvent) {
        this.setFollowing(false);
      }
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

  private addTerrainHillshade(): void {
    if (this.map.getSource('terrain-dem')) return;

    this.map.addSource('terrain-dem', {
      type: 'raster-dem',
      tiles: [AWS_TERRARIUM_DEM],
      tileSize: 256,
      maxzoom: 15,
      encoding: 'terrarium',
    });

    const layers = this.map.getStyle().layers ?? [];
    const insertBefore = layers.find(
      (l) =>
        l.id.includes('water') ||
        l.id.includes('road') ||
        l.id.includes('highway') ||
        l.id.includes('label')
    )?.id;

    this.map.addLayer(
      {
        id: 'terrain-hillshade',
        type: 'hillshade',
        source: 'terrain-dem',
        paint: {
          'hillshade-exaggeration': 0.45,
          'hillshade-illumination-direction': 315,
          'hillshade-shadow-color': '#3e5446',
          'hillshade-highlight-color': '#fffef5',
          'hillshade-accent-color': '#52685a',
        },
      },
      insertBefore
    );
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

  public setFlightCamera(lng: number, lat: number, bearingDeg: number, zoom?: number): void {
    // Never interrupt an active pointer press/drag or wheel zoom on the map canvas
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
