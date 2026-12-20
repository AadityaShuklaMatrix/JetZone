import maplibregl, { Map as MapLibreMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

export type OrientationMode = 'north-up' | 'free-rotate';

export interface CameraSnapshot {
  lat: number;
  lng: number;
  zoom: number;
  bearing: number;
  mode: OrientationMode;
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
  private mode: OrientationMode = 'north-up';
  private resettingToNorth = false;
  private loaded = false;
  private listeners = new Set<(snap: CameraSnapshot) => void>();

  // Smooth keyboard camera state (frame-rate-independent via exponential smoothing)
  private pressedKeys = new Set<string>();
  private panVelX = 0;
  private panVelY = 0;
  private rotVel = 0;
  private zoomVel = 0;
  private rafId: number | null = null;
  private lastFrameMs = 0;

  constructor(container: string | HTMLElement, initialCenter: [number, number] = [-122.4194, 37.7749], initialZoom = 11) {
    this.map = new maplibregl.Map({
      container,
      style: OPENFREEMAP_LIBERTY_STYLE,
      center: initialCenter,
      zoom: initialZoom,
      minZoom: 2,
      maxZoom: 17,
      pitch: 0,
      maxPitch: 0,
      bearing: 0,
      attributionControl: false,
    });

    this.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    this.map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-right');

    // Start in North-Up mode: rotation interactions locked until user rotates or switches to Free-Rotate.
    this.applyOrientationLocks();

    this.map.on('style.load', () => {
      this.addTerrainHillshade();
      this.loaded = true;
      this.emit();
    });

    this.map.on('move', () => this.emit());
    this.map.on('moveend', () => {
      if (this.resettingToNorth) {
        this.resettingToNorth = false;
        this.emit();
      }
    });
    this.map.on('rotate', () => {
      if (!this.resettingToNorth && this.mode === 'north-up' && Math.abs(this.map.getBearing()) > 0.1) {
        this.mode = 'free-rotate';
        this.applyOrientationLocks();
      }
      this.emit();
    });
    this.map.on('zoom', () => this.emit());

    this.bindKeyboard();
    this.startLoop();
  }

  private addTerrainHillshade(): void {
    if (this.map.getSource('terrain-dem')) return;

    this.map.addSource('terrain-dem', {
      type: 'raster-dem',
      tiles: [AWS_TERRARIUM_DEM],
      tileSize: 256,
      maxzoom: 15,
      encoding: 'terrarium',
    });

    // Place hillshade right under water/roads/labels so rivers, highways, and city names stay crisp.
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

  private applyOrientationLocks(): void {
    if (this.mode === 'north-up') {
      this.map.dragRotate.disable();
      this.map.touchZoomRotate.disableRotation();
    } else {
      this.map.dragRotate.enable();
      this.map.touchZoomRotate.enableRotation();
    }
  }

  public getSnapshot(): CameraSnapshot {
    const center = this.map.getCenter();
    return {
      lat: center.lat,
      lng: center.lng,
      zoom: this.map.getZoom(),
      bearing: normalizeBearing(this.map.getBearing()),
      mode: this.mode,
      loaded: this.loaded,
    };
  }

  public subscribe(listener: (snap: CameraSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  public setOrientationMode(nextMode: OrientationMode): void {
    this.mode = nextMode;
    this.applyOrientationLocks();
    if (nextMode === 'north-up') {
      if (Math.abs(this.map.getBearing()) > 0.05) {
        this.resettingToNorth = true;
        this.map.easeTo({ bearing: 0, duration: 300 });
      } else {
        this.resettingToNorth = false;
      }
    } else {
      this.resettingToNorth = false;
    }
    this.emit();
  }

  public toggleOrientationMode(): void {
    if (this.mode === 'north-up') {
      this.setOrientationMode('free-rotate');
    } else {
      this.setOrientationMode('north-up');
    }
  }

  public rotateBy(deltaDeg: number): void {
    this.resettingToNorth = false;
    this.panVelX = 0;
    this.panVelY = 0;
    if (this.mode === 'north-up') {
      this.mode = 'free-rotate';
      this.applyOrientationLocks();
    }
    this.map.easeTo({
      bearing: this.map.getBearing() + deltaDeg,
      duration: 240,
    });
  }

  public setBearing(deg: number): void {
    this.resettingToNorth = false;
    this.panVelX = 0;
    this.panVelY = 0;
    if (Math.abs(normalizeBearing(deg)) > 0.1 && this.mode === 'north-up') {
      this.mode = 'free-rotate';
      this.applyOrientationLocks();
    }
    this.map.easeTo({ bearing: deg, duration: 240 });
  }

  public zoomBy(delta: number): void {
    this.panVelX = 0;
    this.panVelY = 0;
    this.map.easeTo({
      zoom: Math.max(2, Math.min(17, this.map.getZoom() + delta)),
      duration: 220,
    });
  }

  private bindKeyboard(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    const key = e.key.toLowerCase();
    if (['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', '+', '=', '-'].includes(key)) {
      this.pressedKeys.add(key);
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.pressedKeys.delete(e.key.toLowerCase());
  };

  private onWindowBlur = (): void => {
    this.pressedKeys.clear();
  };

  private startLoop(): void {
    this.lastFrameMs = performance.now();
    const tick = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
      this.lastFrameMs = nowMs;

      this.stepSmoothKeyboardCamera(dt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stepSmoothKeyboardCamera(dt: number): void {
    const k = this.pressedKeys;
    const targetPanX = (k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0);
    const targetPanY = (k.has('s') || k.has('arrowdown') ? 1 : 0) - (k.has('w') || k.has('arrowup') ? 1 : 0);
    const targetRot = (k.has('e') ? 1 : 0) - (k.has('q') ? 1 : 0);
    const targetZoom = (k.has('+') || k.has('=') ? 1 : 0) - (k.has('-') ? 1 : 0);

    // Frame-rate-independent exponential smoothing (1 - exp(-rate * dt))
    const blend = 1 - Math.exp(-10 * dt);
    this.panVelX += (targetPanX * 520 - this.panVelX) * blend;
    this.panVelY += (targetPanY * 520 - this.panVelY) * blend;
    this.rotVel += (targetRot * 90 - this.rotVel) * blend;
    this.zoomVel += (targetZoom * 2.4 - this.zoomVel) * blend;

    const movingPan = Math.abs(this.panVelX) > 0.5 || Math.abs(this.panVelY) > 0.5;
    const movingRot = Math.abs(this.rotVel) > 0.1;
    const movingZoom = Math.abs(this.zoomVel) > 0.005;

    if (movingPan) {
      this.map.panBy([this.panVelX * dt, this.panVelY * dt], { animate: false });
    }
    if (movingRot) {
      this.resettingToNorth = false;
      if (this.mode === 'north-up') {
        this.mode = 'free-rotate';
        this.applyOrientationLocks();
      }
      this.map.setBearing(this.map.getBearing() + this.rotVel * dt);
    }
    if (movingZoom) {
      const nextZoom = Math.max(2, Math.min(17, this.map.getZoom() + this.zoomVel * dt));
      this.map.setZoom(nextZoom);
    }
  }

  public destroy(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    this.map.remove();
  }
}
