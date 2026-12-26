import {
  bearingAndDistanceKm,
  computeAfterburnerIgnitionEffect,
  CRUISE_SPEED_KMH,
  JetState,
} from './flightModel';
import {
  AircraftRole,
  AircraftSkinDefinition,
  getAircraftSkinImageUrl,
  resolveAircraftSkin,
} from './aircraftCatalog';
import type { Bullet } from './weapons';

const CANVAS_FONT_FAMILY =
  "'SF Pro Display', 'SF Pro Text', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif";

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface RenderJetItem {
  id: string;
  label: string;
  jet: JetState;
  isOwned: boolean;
  isMain: boolean;
  muzzleFlashSec: number;
  hitFlashSec: number;
  boostIgnitionSec?: number;
  aircraftId?: string;
  skinId?: string;
}

export interface HitEffect {
  lat: number;
  lng: number;
  damage: number;
  destroyed: boolean;
  ageSec: number;
  durationSec: number;
  /** Instant 0ms client-predicted impact spark (no damage number until server confirms) */
  predicted?: boolean;
  /** Skip drawing the spark ring when a predicted spark was already drawn moments earlier */
  skipSpark?: boolean;
}

export interface TargetingOverlayState {
  selectedJetId: string | null;
  cursorScreen: ScreenPoint | null;
  cursorWorld: { lat: number; lng: number } | null;
}

const FRUSTUM_MARGIN_PX = 160;
const MAX_TEXT_WIDTH_CACHE = 512;
const SPRITE_BAKE_PX = 256;
/** Real-world aircraft visual length in km so sprites scale 1:1 with the map & middle-75% hitbox */
const AIRCRAFT_WORLD_VISUAL_KM = 1.68;
const AIRCRAFT_BASE_REF_PX = 56;
const MIN_WORLD_SCALE = 0.42;
const MAX_WORLD_SCALE = 3.8;

interface CachedAircraftSprite {
  ready: boolean;
  body: HTMLCanvasElement | null;
  shadow: HTMLCanvasElement | null;
  hitFlash: HTMLCanvasElement | null;
}

function bakeTintedSprite(
  img: HTMLImageElement,
  fillStyle: string
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = SPRITE_BAKE_PX;
  c.height = SPRITE_BAKE_PX;
  const g = c.getContext('2d');
  if (!g) return null;
  g.drawImage(img, 0, 0, SPRITE_BAKE_PX, SPRITE_BAKE_PX);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = fillStyle;
  g.fillRect(0, 0, SPRITE_BAKE_PX, SPRITE_BAKE_PX);
  return c;
}

class AircraftSpriteCache {
  private readonly entries = new Map<string, CachedAircraftSprite>();

  public get(aircraftId: string, skin: AircraftSkinDefinition): CachedAircraftSprite {
    const key = `${aircraftId}:${skin.id}`;
    const existing = this.entries.get(key);
    if (existing) return existing;

    const entry: CachedAircraftSprite = {
      ready: false,
      body: null,
      shadow: null,
      hitFlash: null,
    };
    this.entries.set(key, entry);

    if (typeof Image === 'undefined' || typeof document === 'undefined') {
      return entry;
    }

    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      const bodyCanvas = document.createElement('canvas');
      bodyCanvas.width = SPRITE_BAKE_PX;
      bodyCanvas.height = SPRITE_BAKE_PX;
      const g = bodyCanvas.getContext('2d');
      if (!g) return;
      g.drawImage(img, 0, 0, SPRITE_BAKE_PX, SPRITE_BAKE_PX);
      entry.body = bodyCanvas;
      entry.shadow = bakeTintedSprite(img, '#0a121e');
      entry.hitFlash = bakeTintedSprite(img, '#ffffff');
      entry.ready = true;
    };
    img.src = getAircraftSkinImageUrl(skin);
    return entry;
  }
}

export class FlightCanvasOverlay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private width = 0;
  private height = 0;
  private readonly jetPath: Path2D | null;
  private readonly textWidthCache = new Map<string, number>();
  private readonly spriteCache = new AircraftSpriteCache();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not acquire 2D context for flight canvas');
    this.ctx = ctx;
    this.jetPath = this.createJetPath2D();

    this.resize();
    window.addEventListener('resize', this.resize);
  }

  private createJetPath2D(): Path2D | null {
    if (typeof Path2D === 'undefined') return null;
    const p = new Path2D();
    p.moveTo(0, -21);
    p.lineTo(3.5, -8);
    p.lineTo(19, 6);
    p.lineTo(19, 10);
    p.lineTo(4.5, 6);
    p.lineTo(9.5, 16);
    p.lineTo(9.5, 19);
    p.lineTo(3, 16.5);
    p.lineTo(2, 19);
    p.lineTo(-2, 19);
    p.lineTo(-3, 16.5);
    p.lineTo(-9.5, 19);
    p.lineTo(-9.5, 16);
    p.lineTo(-4.5, 6);
    p.lineTo(-19, 10);
    p.lineTo(-19, 6);
    p.lineTo(-3.5, -8);
    p.closePath();
    return p;
  }

  private measurePillTextWidth(ctx: CanvasRenderingContext2D, text: string): number {
    const cached = this.textWidthCache.get(text);
    if (cached !== undefined) return cached;
    const width = ctx.measureText(text).width;
    if (this.textWidthCache.size >= MAX_TEXT_WIDTH_CACHE) {
      this.textWidthCache.clear();
    }
    this.textWidthCache.set(text, width);
    return width;
  }

  private isOnScreen(x: number, y: number, margin = FRUSTUM_MARGIN_PX): boolean {
    return x >= -margin && x <= this.width + margin && y >= -margin && y <= this.height + margin;
  }

  private resize = (): void => {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
  };

  public render(
    jets: RenderJetItem[],
    cameraBearingDeg: number,
    project: (lng: number, lat: number) => ScreenPoint,
    targeting?: TargetingOverlayState,
    bullets: Bullet[] = [],
    hitEffects: HitEffect[] = [],
    nowMs: number = performance.now()
  ): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    // Subtle damped cockpit kick (~140 ms) when the active main jet ignites afterburner
    let appliedCameraKick = false;
    for (let i = 0; i < jets.length; i++) {
      const item = jets[i];
      if (item.isOwned && item.isMain && item.jet.flying && (item.boostIgnitionSec ?? 0) > 0) {
        const fx = computeAfterburnerIgnitionEffect(item.boostIgnitionSec!);
        if (fx.cameraKickPx > 0.05) {
          const angleRad = ((item.jet.headingDeg - cameraBearingDeg) * Math.PI) / 180;
          const tremor = Math.sin(fx.progress * 44) * fx.cameraKickPx * 0.22;
          const kickX = -Math.sin(angleRad) * fx.cameraKickPx + Math.cos(angleRad) * tremor;
          const kickY = Math.cos(angleRad) * fx.cameraKickPx + Math.sin(angleRad) * tremor;
          ctx.save();
          ctx.translate(kickX, kickY);
          appliedCameraKick = true;
        }
        break;
      }
    }

    // 1. Locked waypoint routes and 5 km orbit rings for owned jets
    for (let i = 0; i < jets.length; i++) {
      const item = jets[i];
      if (item.isOwned && item.jet.waypoint) {
        const pos = project(item.jet.lng, item.jet.lat);
        this.drawLockedWaypoint(ctx, item.jet, pos, project, item.isMain);
      }
    }

    // 2. Live cursor targeting line for whichever owned jet is selected for waypoint lock
    if (targeting?.selectedJetId && targeting.cursorScreen) {
      let selectedItem: RenderJetItem | undefined;
      for (let i = 0; i < jets.length; i++) {
        if (jets[i].id === targeting.selectedJetId) {
          selectedItem = jets[i];
          break;
        }
      }
      if (selectedItem) {
        const pos = project(selectedItem.jet.lng, selectedItem.jet.lat);
        this.drawSelectionTargetingLine(
          ctx,
          selectedItem.jet,
          pos,
          targeting.cursorScreen,
          targeting.cursorWorld
        );
      }
    }

    // 3. Active straight-line gun tracers (local gold + remote crimson)
    if (bullets.length > 0) {
      this.drawBullets(ctx, bullets, cameraBearingDeg, project);
    }

    // Compute O(1) world-to-screen scale once per frame so aircraft match their real-world hitbox across zooms
    let worldSizeScale = 1;
    if (jets.length > 0) {
      const refJet = jets[0].jet;
      const p0 = project(refJet.lng, refJet.lat);
      const p1 = project(refJet.lng, refJet.lat + 1 / 111.32);
      const pxPerKm = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      if (Number.isFinite(pxPerKm) && pxPerKm > 0.1) {
        worldSizeScale = Math.max(
          MIN_WORLD_SCALE,
          Math.min(MAX_WORLD_SCALE, (AIRCRAFT_WORLD_VISUAL_KM * pxPerKm) / AIRCRAFT_BASE_REF_PX)
        );
      }
    }

    // 4. Zero-allocation 3-pass draw order: remote jets -> owned wingmen -> owned main jet on top
    const selectedId = targeting?.selectedJetId ?? null;
    for (let i = 0; i < jets.length; i++) {
      const item = jets[i];
      if (!item.isOwned) {
        this.drawSingleJet(ctx, item, cameraBearingDeg, project, selectedId === item.id, nowMs, worldSizeScale);
      }
    }
    for (let i = 0; i < jets.length; i++) {
      const item = jets[i];
      if (item.isOwned && !item.isMain) {
        this.drawSingleJet(ctx, item, cameraBearingDeg, project, selectedId === item.id, nowMs, worldSizeScale);
      }
    }
    for (let i = 0; i < jets.length; i++) {
      const item = jets[i];
      if (item.isOwned && item.isMain) {
        this.drawSingleJet(ctx, item, cameraBearingDeg, project, selectedId === item.id, nowMs, worldSizeScale);
      }
    }

    // 5. Hit sparks & explosion bursts on top
    if (hitEffects.length > 0) {
      this.drawHitEffects(ctx, hitEffects, project);
    }

    if (appliedCameraKick) {
      ctx.restore();
    }
  }

  private drawSingleJet(
    ctx: CanvasRenderingContext2D,
    item: RenderJetItem,
    cameraBearingDeg: number,
    project: (lng: number, lat: number) => ScreenPoint,
    isTargetingSelected: boolean,
    nowMs: number,
    worldSizeScale: number
  ): void {
    const {
      jet,
      isOwned,
      isMain,
      label,
      muzzleFlashSec,
      hitFlashSec,
      boostIgnitionSec = 0,
      aircraftId,
      skinId,
    } = item;
    const pos = project(jet.lng, jet.lat);

    // Skip off-screen jet bodies, shadows, health bars, and pills
    if (!this.isOnScreen(pos.x, pos.y)) {
      return;
    }

    const role: AircraftRole = !isOwned ? 'enemy' : isMain ? 'main' : 'wingman';
    const { aircraft, skin } = resolveAircraftSkin(aircraftId, skinId, role);
    const sprite = this.spriteCache.get(aircraft.id, skin);
    const spriteSize = aircraft.renderSizePx;
    const halfSprite = spriteSize * 0.5;

    const ignitionFx =
      jet.flying && boostIgnitionSec > 0 ? computeAfterburnerIgnitionEffect(boostIgnitionSec) : null;

    const screenAngleRad = ((jet.headingDeg - cameraBearingDeg) * Math.PI) / 180;
    const bankScaleX = 1 - Math.abs(jet.bankDeg) / 110;

    // Ground shadow
    const shadowDx = jet.flying ? 18 : 3;
    const shadowDy = jet.flying ? 22 : 4;
    const shadowScale = jet.flying ? 0.88 : 1.0;

    ctx.save();
    ctx.translate(pos.x + shadowDx, pos.y + shadowDy);
    ctx.rotate(screenAngleRad);
    ctx.scale(bankScaleX * shadowScale * worldSizeScale, shadowScale * worldSizeScale);
    if (sprite.ready && sprite.shadow) {
      ctx.globalAlpha = jet.flying ? 0.34 : 0.45;
      ctx.drawImage(sprite.shadow, -halfSprite, -halfSprite, spriteSize, spriteSize);
    } else {
      ctx.fillStyle = jet.flying ? 'rgba(15, 23, 42, 0.34)' : 'rgba(15, 23, 42, 0.45)';
      if (this.jetPath) {
        ctx.fill(this.jetPath);
      } else {
        this.drawJetPath(ctx);
        ctx.fill();
      }
    }
    ctx.restore();

    // Subtle halo under the active main jet or green repair pulse while landed and repairing
    if (!jet.flying && jet.hp < jet.maxHp) {
      const pulse = 24 + Math.sin(nowMs * 0.01) * 4;
      ctx.save();
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, pulse, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(74, 222, 128, 0.8)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    } else if (isOwned && isMain && !isTargetingSelected) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 28, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.36)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    }

    // Fighter jet body
    ctx.save();
    ctx.translate(pos.x, pos.y);
    ctx.rotate(screenAngleRad);
    if (ignitionFx && ignitionFx.forwardSurgePx > 0.05) {
      ctx.translate(0, -ignitionFx.forwardSurgePx);
    }
    ctx.scale(bankScaleX * worldSizeScale, worldSizeScale);

    // Explosive afterburner ignition flash + expanding exhaust shockwave ring
    if (ignitionFx && ignitionFx.active) {
      const a = ignitionFx.flashAlpha;
      const flashR = 14 + (1 - a) * 20;
      const burstGrad = ctx.createRadialGradient(0, 17, 1, 0, 19, flashR);
      burstGrad.addColorStop(0, `rgba(255, 255, 255, ${(a * 0.98).toFixed(3)})`);
      burstGrad.addColorStop(0.28, `rgba(125, 211, 252, ${(a * 0.92).toFixed(3)})`);
      burstGrad.addColorStop(0.62, `rgba(249, 115, 22, ${(a * 0.78).toFixed(3)})`);
      burstGrad.addColorStop(1, 'rgba(249, 115, 22, 0)');
      ctx.fillStyle = burstGrad;
      ctx.beginPath();
      ctx.arc(0, 19, flashR, 0, Math.PI * 2);
      ctx.fill();

      // Expanding exhaust shockwave ring traveling rearward from the nozzles
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(
        0,
        ignitionFx.ringOffsetPx,
        ignitionFx.ringRadiusPx,
        ignitionFx.ringRadiusPx * 0.56,
        0,
        0,
        Math.PI * 2
      );
      ctx.strokeStyle = `rgba(251, 146, 60, ${(a * 0.85).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.2, 3.6 * a);
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(
        0,
        ignitionFx.ringOffsetPx,
        ignitionFx.ringRadiusPx * 0.78,
        ignitionFx.ringRadiusPx * 0.42,
        0,
        0,
        Math.PI * 2
      );
      ctx.strokeStyle = `rgba(224, 242, 254, ${(a * 0.9).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.8, 2.0 * a);
      ctx.stroke();

      // 6 crisp rearward plasma/spark streaks fanning out from the exhaust
      ctx.lineCap = 'round';
      ctx.strokeStyle = `rgba(253, 186, 116, ${(a * 0.88).toFixed(3)})`;
      ctx.lineWidth = Math.max(1, 2.2 * a);
      for (let i = 0; i < 6; i++) {
        const spread = -0.72 + (i / 5) * 1.44;
        const innerDist = 4 + ignitionFx.progress * 10;
        const outerDist = 14 + ignitionFx.progress * 26 + (i % 2) * 5;
        ctx.beginPath();
        ctx.moveTo(Math.sin(spread) * innerDist, 16 + Math.cos(spread) * innerDist);
        ctx.lineTo(Math.sin(spread) * outerDist, 16 + Math.cos(spread) * outerDist);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Exhaust glow / afterburner cones anchored to each aircraft nozzle
    if (jet.flying) {
      const nozzles = aircraft.nozzles;
      if (jet.boostPhase === 'boosting') {
        const pulse = 1 + Math.sin(nowMs * 0.045) * 0.14;
        const flameLen = 30 * pulse;
        const halfW = nozzles.length > 1 ? 3.2 : 4.5;
        for (let n = 0; n < nozzles.length; n++) {
          const nz = nozzles[n];
          const flameGrad = ctx.createLinearGradient(nz.x, nz.y, nz.x, nz.y + flameLen);
          flameGrad.addColorStop(0, 'rgba(224, 242, 254, 0.98)');
          flameGrad.addColorStop(0.32, 'rgba(56, 189, 248, 0.92)');
          flameGrad.addColorStop(0.68, 'rgba(249, 115, 22, 0.85)');
          flameGrad.addColorStop(1, 'rgba(249, 115, 22, 0)');

          ctx.fillStyle = flameGrad;
          ctx.beginPath();
          ctx.moveTo(nz.x - halfW, nz.y);
          ctx.lineTo(nz.x + halfW, nz.y);
          ctx.lineTo(nz.x, nz.y + flameLen);
          ctx.closePath();
          ctx.fill();
        }

        const halo = ctx.createRadialGradient(0, 20, 2, 0, 24, 22);
        halo.addColorStop(0, 'rgba(251, 146, 60, 0.65)');
        halo.addColorStop(1, 'rgba(251, 146, 60, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(0, 22, 22, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const glowRadius = jet.boostPhase === 'cooldown' ? 5.5 : 8.5;
        for (let n = 0; n < nozzles.length; n++) {
          const nz = nozzles[n];
          const glow = ctx.createRadialGradient(nz.x, nz.y + 2, 0.8, nz.x, nz.y + 3, glowRadius);
          glow.addColorStop(0, isOwned ? 'rgba(56, 189, 248, 0.9)' : 'rgba(248, 113, 113, 0.9)');
          glow.addColorStop(0.5, 'rgba(251, 146, 60, 0.45)');
          glow.addColorStop(1, 'rgba(251, 146, 60, 0)');
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(nz.x, nz.y + 3, glowRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    if (sprite.ready && sprite.body) {
      ctx.drawImage(sprite.body, -halfSprite, -halfSprite, spriteSize, spriteSize);
      if (hitFlashSec > 0 && sprite.hitFlash) {
        ctx.save();
        ctx.globalAlpha = 0.85;
        ctx.drawImage(sprite.hitFlash, -halfSprite, -halfSprite, spriteSize, spriteSize);
        ctx.restore();
      }
    } else {
      ctx.fillStyle =
        hitFlashSec > 0
          ? '#ffffff'
          : isOwned
            ? isMain
              ? '#e2e8f0'
              : '#cbd5e1'
            : '#fecaca';
      ctx.lineWidth = hitFlashSec > 0 ? 2 : 1.5;
      ctx.strokeStyle = hitFlashSec > 0 ? '#ef4444' : isOwned ? '#0f172a' : '#7f1d1d';
      if (this.jetPath) {
        ctx.fill(this.jetPath);
        ctx.stroke(this.jetPath);
      } else {
        this.drawJetPath(ctx);
        ctx.fill();
        ctx.stroke();
      }
    }

    // Brief nose muzzle flash when firing
    if (jet.flying && muzzleFlashSec > 0) {
      const muzzleY = aircraft.noseOffsetY - 2;
      const flash = ctx.createRadialGradient(0, muzzleY, 1, 0, muzzleY, 12);
      flash.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
      flash.addColorStop(0.45, isOwned ? 'rgba(253, 224, 71, 0.9)' : 'rgba(248, 113, 113, 0.92)');
      flash.addColorStop(1, 'rgba(249, 115, 22, 0)');
      ctx.fillStyle = flash;
      ctx.beginPath();
      ctx.arc(0, muzzleY, 12, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();

    // Selection reticle around the aircraft when selected for destination-lock
    if (isTargetingSelected) {
      this.drawSelectionRing(ctx, pos, nowMs);
    }

    const scaledHalfH = Math.max(22, halfSprite * worldSizeScale);

    // Visible health bar above every jet
    this.drawHealthBar(ctx, pos.x, pos.y - (scaledHalfH + 7), jet.hp, jet.maxHp);

    // Label pill below jet
    let pillText: string;
    if (!jet.flying) {
      if (jet.hp < jet.maxHp) {
        pillText = `${label} • REPAIRING`;
      } else {
        pillText = `${label} • PARKED`;
      }
    } else if (jet.waypoint?.phase === 'landing') {
      pillText = `${label} • LANDING`;
    } else if (isOwned && isMain) {
      pillText = `${label} ★`;
    } else {
      pillText = label;
    }
    const borderColor = !jet.flying && jet.hp < jet.maxHp
      ? 'rgba(74, 222, 128, 0.9)'
      : isOwned
        ? isMain
          ? 'rgba(56, 189, 248, 0.85)'
          : 'rgba(148, 163, 184, 0.65)'
        : 'rgba(248, 113, 113, 0.85)';
    const textColor = !jet.flying && jet.hp < jet.maxHp
      ? '#bbf7d0'
      : isOwned
        ? isMain
          ? '#e0f2fe'
          : '#cbd5e1'
        : '#fecaca';
    this.drawCenteredPill(ctx, pos.x, pos.y + (scaledHalfH + 8), pillText, borderColor, textColor);
  }

  private formatEta(distanceKm: number, speedKmh: number): string {
    const effectiveSpeed = speedKmh > 10 ? speedKmh : CRUISE_SPEED_KMH;
    const totalSec = Math.max(0, Math.round((distanceKm / effectiveSpeed) * 3600));
    if (totalSec < 60) {
      return `${totalSec}s`;
    }
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) {
      return `${hrs}h ${mins.toString().padStart(2, '0')}m`;
    }
    return `${mins}m ${secs.toString().padStart(2, '0')}s`;
  }

  private drawJetPath(ctx: CanvasRenderingContext2D): void {
    ctx.beginPath();
    ctx.moveTo(0, -21);
    ctx.lineTo(3.5, -8);
    ctx.lineTo(19, 6);
    ctx.lineTo(19, 10);
    ctx.lineTo(4.5, 6);
    ctx.lineTo(9.5, 16);
    ctx.lineTo(9.5, 19);
    ctx.lineTo(3, 16.5);
    ctx.lineTo(2, 19);
    ctx.lineTo(-2, 19);
    ctx.lineTo(-3, 16.5);
    ctx.lineTo(-9.5, 19);
    ctx.lineTo(-9.5, 16);
    ctx.lineTo(-4.5, 6);
    ctx.lineTo(-19, 10);
    ctx.lineTo(-19, 6);
    ctx.lineTo(-3.5, -8);
    ctx.closePath();
  }

  private drawBullets(
    ctx: CanvasRenderingContext2D,
    bullets: Bullet[],
    cameraBearingDeg: number,
    project: (lng: number, lat: number) => ScreenPoint
  ): void {
    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < bullets.length; i++) {
      const b = bullets[i];
      const head = project(b.lng, b.lat);
      if (!this.isOnScreen(head.x, head.y, 40)) continue;
      const lifeRatio = Math.max(0, 1 - b.traveledKm / b.maxRangeKm);
      const angleRad = ((b.headingDeg - cameraBearingDeg) * Math.PI) / 180;
      const dx = Math.sin(angleRad);
      const dy = -Math.cos(angleRad);
      const tailLen = 14 + lifeRatio * 8;
      const tailX = head.x - dx * tailLen;
      const tailY = head.y - dy * tailLen;

      // Outer glow (amber for local, crimson for remote)
      ctx.strokeStyle = b.isRemote
        ? `rgba(239, 68, 68, ${(0.6 * lifeRatio + 0.25).toFixed(3)})`
        : `rgba(245, 158, 11, ${(0.55 * lifeRatio + 0.2).toFixed(3)})`;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();

      // Bright core tracer
      ctx.strokeStyle = b.isRemote
        ? `rgba(254, 202, 202, ${(0.9 * lifeRatio + 0.1).toFixed(3)})`
        : `rgba(254, 249, 195, ${(0.85 * lifeRatio + 0.15).toFixed(3)})`;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(tailX + dx * 4, tailY + dy * 4);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();

      // Crisp tip dot
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(head.x, head.y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawSelectionRing(ctx: CanvasRenderingContext2D, pos: ScreenPoint, nowMs: number): void {
    const pulse = 1 + Math.sin(nowMs * 0.008) * 0.07;
    const r = 29 * pulse;

    ctx.save();
    ctx.translate(pos.x, pos.y);

    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 2;
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * (r - 4), Math.sin(a) * (r - 4));
      ctx.lineTo(Math.cos(a) * (r + 5), Math.sin(a) * (r + 5));
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawSelectionTargetingLine(
    ctx: CanvasRenderingContext2D,
    jet: JetState,
    jetPos: ScreenPoint,
    cursor: ScreenPoint,
    cursorWorld: { lat: number; lng: number } | null
  ): void {
    ctx.save();

    ctx.beginPath();
    ctx.moveTo(jetPos.x, jetPos.y);
    ctx.lineTo(cursor.x, cursor.y);
    ctx.strokeStyle = 'rgba(14, 165, 233, 0.92)';
    ctx.lineWidth = 2.2;
    ctx.setLineDash([8, 6]);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(cursor.x, cursor.y, 8, 0, Math.PI * 2);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cursor.x, cursor.y, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = '#e0f2fe';
    ctx.fill();

    if (cursorWorld) {
      const { distanceKm } = bearingAndDistanceKm(jet.lat, jet.lng, cursorWorld.lat, cursorWorld.lng);
      const eta = this.formatEta(distanceKm, jet.flying ? jet.speedKmh : CRUISE_SPEED_KMH);
      const label = `LOCK ${distanceKm.toFixed(1)} km • ETA ${eta}`;
      this.drawPill(ctx, cursor.x + 14, cursor.y - 14, label, 'rgba(14, 165, 233, 0.75)', '#e0f2fe');
    }

    ctx.restore();
  }

  private drawLockedWaypoint(
    ctx: CanvasRenderingContext2D,
    jet: JetState,
    jetPos: ScreenPoint,
    project: (lng: number, lat: number) => ScreenPoint,
    isMain: boolean
  ): void {
    const wp = jet.waypoint;
    if (!wp) return;

    const targetPos = project(wp.lng, wp.lat);
    const { distanceKm } = bearingAndDistanceKm(jet.lat, jet.lng, wp.lat, wp.lng);

    ctx.save();

    // 5 km orbit ring around the locked destination (not shown when landing)
    if (wp.phase !== 'landing' && wp.orbitRadiusKm > 0) {
      const steps = 48;
      const cosLat = Math.max(0.1, Math.cos((wp.lat * Math.PI) / 180));
      const dLatDeg = wp.orbitRadiusKm / 111.32;
      const dLngDeg = wp.orbitRadiusKm / (111.32 * cosLat);
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const theta = (i / steps) * Math.PI * 2;
        const p = project(wp.lng + Math.sin(theta) * dLngDeg, wp.lat + Math.cos(theta) * dLatDeg);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.strokeStyle =
        wp.phase === 'orbiting'
          ? isMain
            ? 'rgba(52, 211, 153, 0.72)'
            : 'rgba(56, 189, 248, 0.55)'
          : 'rgba(56, 189, 248, 0.42)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 5]);
      ctx.stroke();
    }

    // Route line from jet to destination while en route or landing
    if (wp.phase === 'enroute' || wp.phase === 'landing') {
      ctx.beginPath();
      ctx.moveTo(jetPos.x, jetPos.y);
      ctx.lineTo(targetPos.x, targetPos.y);
      ctx.strokeStyle =
        wp.phase === 'landing'
          ? 'rgba(45, 212, 191, 0.92)'
          : isMain
            ? 'rgba(52, 211, 153, 0.85)'
            : 'rgba(56, 189, 248, 0.72)';
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 5]);
      ctx.stroke();
    }

    // Target lock pin
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(targetPos.x, targetPos.y, 9, 0, Math.PI * 2);
    ctx.fillStyle = wp.phase === 'landing' ? 'rgba(20, 184, 166, 0.25)' : 'rgba(16, 185, 129, 0.22)';
    ctx.fill();
    ctx.strokeStyle = wp.phase === 'landing' ? '#14b8a6' : '#10b981';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(targetPos.x, targetPos.y, 3, 0, Math.PI * 2);
    ctx.fillStyle = '#ecfdf5';
    ctx.fill();

    const eta = this.formatEta(distanceKm, jet.flying ? jet.speedKmh : CRUISE_SPEED_KMH);
    const label =
      wp.phase === 'landing'
        ? `LANDING ${distanceKm.toFixed(1)} km • ETA ${eta}`
        : wp.phase === 'orbiting'
          ? `ORBIT ${wp.orbitRadiusKm} km`
          : `TARGET ${distanceKm.toFixed(1)} km • ETA ${eta}`;
    this.drawPill(
      ctx,
      targetPos.x + 12,
      targetPos.y - 12,
      label,
      wp.phase === 'landing' ? 'rgba(20, 184, 166, 0.85)' : 'rgba(16, 185, 129, 0.75)',
      '#d1fae5'
    );

    ctx.restore();
  }

  private drawPill(
    ctx: CanvasRenderingContext2D,
    leftX: number,
    centerY: number,
    text: string,
    borderColor: string,
    textColor: string
  ): void {
    ctx.font = `600 10px ${CANVAS_FONT_FAMILY}`;
    const textW = this.measurePillTextWidth(ctx, text);
    const padX = 7;
    const boxW = textW + padX * 2;
    const boxH = 18;
    const bx = leftX;
    const by = centerY - boxH / 2;

    ctx.fillStyle = 'rgba(15, 23, 34, 0.86)';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 9);
    ctx.fill();
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = textColor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + padX, centerY + 0.5);
  }

  private drawCenteredPill(
    ctx: CanvasRenderingContext2D,
    centerX: number,
    centerY: number,
    text: string,
    borderColor: string,
    textColor: string
  ): void {
    ctx.save();
    ctx.font = `600 10px ${CANVAS_FONT_FAMILY}`;
    const textW = this.measurePillTextWidth(ctx, text);
    const padX = 7;
    const boxW = textW + padX * 2;
    const boxH = 17;
    const bx = centerX - boxW / 2;
    const by = centerY - boxH / 2;

    ctx.fillStyle = 'rgba(15, 23, 34, 0.85)';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 8.5);
    ctx.fill();
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, centerX, centerY + 0.5);
    ctx.restore();
  }

  private drawHealthBar(
    ctx: CanvasRenderingContext2D,
    centerX: number,
    centerY: number,
    hp: number,
    maxHp: number
  ): void {
    const ratio = Math.max(0, Math.min(1, maxHp > 0 ? hp / maxHp : 0));
    const barW = 42;
    const barH = 6;
    const x = centerX - barW / 2;
    const y = centerY - barH / 2;

    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 34, 0.88)';
    ctx.beginPath();
    ctx.roundRect(x - 1, y - 1, barW + 2, barH + 2, 4);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.stroke();

    if (ratio > 0) {
      const fillColor =
        ratio > 0.6 ? '#22c55e' : ratio > 0.3 ? '#f59e0b' : '#ef4444';
      ctx.fillStyle = fillColor;
      ctx.beginPath();
      ctx.roundRect(x, y, Math.max(2, barW * ratio), barH, 3);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawHitEffects(
    ctx: CanvasRenderingContext2D,
    effects: HitEffect[],
    project: (lng: number, lat: number) => ScreenPoint
  ): void {
    ctx.save();
    for (const fx of effects) {
      const t = Math.min(1, fx.ageSec / fx.durationSec);
      const alpha = 1 - t;
      const p = project(fx.lng, fx.lat);

      if (fx.destroyed) {
        const outerR = 10 + t * 42;
        const grad = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, outerR);
        grad.addColorStop(0, `rgba(255, 255, 255, ${(alpha * 0.95).toFixed(3)})`);
        grad.addColorStop(0.4, `rgba(251, 146, 60, ${(alpha * 0.85).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(239, 68, 68, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, outerR, 0, Math.PI * 2);
        ctx.fill();
      } else {
        if (!fx.skipSpark) {
          const sparkR = 6 + t * 16;
          ctx.strokeStyle = `rgba(253, 224, 71, ${(alpha * 0.95).toFixed(3)})`;
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(p.x, p.y, sparkR, 0, Math.PI * 2);
          ctx.stroke();
        }

        if (!fx.predicted && fx.damage > 0) {
          ctx.font = `800 11px ${CANVAS_FONT_FAMILY}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = `rgba(254, 202, 202, ${alpha.toFixed(3)})`;
          ctx.fillText(`-${fx.damage}`, p.x, p.y - 14 - t * 18);
        }
      }
    }
    ctx.restore();
  }

  public destroy(): void {
    window.removeEventListener('resize', this.resize);
  }
}
