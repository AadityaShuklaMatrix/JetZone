import { GAME_CONFIG } from '../shared/config';
import {
  LatLng,
  SquareId,
  degToRad,
  distanceKm,
  getSquareBounds,
  getSquareCenter,
  moveLatLngKm,
} from '../shared/grid';
import { SquareSnapshot, WeaponType } from '../shared/protocol';
import { MapController } from './mapView';
import { RenderedJet } from './reconciler';

export interface VisualProjectile {
  id: string;
  weapon: WeaponType;
  pos: LatLng;
  heading: number;
  firedAtMs: number;
  shooterPlayerId: string;
}

export interface VisualBurst {
  pos: LatLng;
  startedAtMs: number;
  kind: 'HIT' | 'EXPLOSION';
}

export interface ClientRenderState {
  playerId: string | null;
  mainJetId: string | null;
  selectedJetId: string | null;
  friendlyPlayerIds: string[];
  squares: SquareSnapshot[];
  jets: RenderedJet[];
  projectiles: VisualProjectile[];
  bursts: VisualBurst[];
  leavePlanWaypoints: LatLng[];
}

function formatMmSs(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export class CanvasOverlay {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly fogCanvas: HTMLCanvasElement;
  private readonly fogCtx: CanvasRenderingContext2D;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly mapCtrl: MapController
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;

    this.fogCanvas = document.createElement('canvas');
    const fogCtx = this.fogCanvas.getContext('2d');
    if (!fogCtx) throw new Error('Offscreen fog canvas context unavailable');
    this.fogCtx = fogCtx;
  }

  private resizeIfNeeded(): { w: number; h: number } {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this.fogCanvas.width = w;
      this.fogCanvas.height = h;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  private kmToPixels(pos: LatLng, km: number): number {
    const p1 = this.mapCtrl.project(pos);
    const p2 = this.mapCtrl.project(moveLatLngKm(pos, km, 0));
    return Math.hypot(p2.x - p1.x, p2.y - p1.y);
  }

  private drawSquarePolygon(
    ctx: CanvasRenderingContext2D,
    sqId: SquareId,
    fill: string,
    stroke: string,
    lineWidth: number
  ): void {
    const b = getSquareBounds(sqId);
    const c1 = this.mapCtrl.project({ lat: b.minLat, lng: b.minLng });
    const c2 = this.mapCtrl.project({ lat: b.minLat, lng: b.maxLng });
    const c3 = this.mapCtrl.project({ lat: b.maxLat, lng: b.maxLng });
    const c4 = this.mapCtrl.project({ lat: b.maxLat, lng: b.minLng });
    ctx.beginPath();
    ctx.moveTo(c1.x, c1.y);
    ctx.lineTo(c2.x, c2.y);
    ctx.lineTo(c3.x, c3.y);
    ctx.lineTo(c4.x, c4.y);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }

  private drawJetSprite(
    ctx: CanvasRenderingContext2D,
    px: number,
    py: number,
    screenAngleRad: number,
    color: string,
    isDefcon: boolean,
    boosting: boolean,
    shadowOnly: boolean,
    isMain: boolean,
    scale = 1
  ): void {
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(screenAngleRad);
    ctx.scale(scale, scale);

    if (!shadowOnly && boosting && !isDefcon) {
      // Afterburner plume
      const flicker = 12 + Math.random() * 10;
      const grad = ctx.createLinearGradient(0, 10, 0, 10 + flicker);
      grad.addColorStop(0, '#fff7cc');
      grad.addColorStop(0.4, '#ff8b1a');
      grad.addColorStop(1, 'rgba(255,60,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(-3.5, 10);
      ctx.lineTo(0, 12 + flicker);
      ctx.lineTo(3.5, 10);
      ctx.closePath();
      ctx.fill();
    }

    // Sleek delta-wing fighter silhouette (pointing UP = -Y in rotated frame)
    ctx.beginPath();
    ctx.moveTo(0, -16);
    ctx.lineTo(3.5, -5);
    ctx.lineTo(14, 5);
    ctx.lineTo(14, 8);
    ctx.lineTo(4.5, 6);
    ctx.lineTo(6.5, 12);
    ctx.lineTo(0, 10);
    ctx.lineTo(-6.5, 12);
    ctx.lineTo(-4.5, 6);
    ctx.lineTo(-14, 8);
    ctx.lineTo(-14, 5);
    ctx.lineTo(-3.5, -5);
    ctx.closePath();

    if (shadowOnly) {
      ctx.fillStyle = 'rgba(12, 22, 18, 0.28)';
      ctx.fill();
    } else if (isDefcon) {
      ctx.fillStyle = isMain ? color : 'rgba(2, 6, 13, 0.85)';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = isMain ? 2.2 : 1.7;
      ctx.stroke();
    } else {
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      // Canopy glint
      ctx.fillStyle = 'rgba(220, 245, 255, 0.85)';
      ctx.beginPath();
      ctx.ellipse(0, -5, 1.8, 4.2, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  renderFrame(state: ClientRenderState, serverNowMs: number): void {
    const { w, h } = this.resizeIfNeeded();
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    const isDefcon = this.mapCtrl.getViewMode() === 'DEFCON';
    const mapBearingRad = degToRad(this.mapCtrl.getBearingDeg());
    const friendlySet = new Set(state.friendlyPlayerIds);

    // 1. Owned & visible 5 km × 5 km territory squares
    for (const sq of state.squares) {
      const isMine = sq.ownerId === state.playerId;
      const isFriendly = friendlySet.has(sq.ownerId);
      if (isDefcon) {
        const fill = isMine
          ? 'rgba(0, 255, 170, 0.08)'
          : isFriendly
            ? 'rgba(56, 189, 248, 0.08)'
            : 'rgba(255, 59, 92, 0.12)';
        const stroke = isMine ? '#00ffaa' : isFriendly ? '#38bdf8' : '#ff3b5c';
        this.drawSquarePolygon(ctx, sq.id, fill, stroke, 1.6);
      } else {
        const fill = isMine
          ? 'rgba(16, 185, 129, 0.13)'
          : isFriendly
            ? 'rgba(14, 165, 233, 0.13)'
            : 'rgba(239, 68, 68, 0.16)';
        const stroke = isMine
          ? 'rgba(5, 150, 105, 0.75)'
          : isFriendly
            ? 'rgba(2, 132, 199, 0.75)'
            : 'rgba(220, 38, 38, 0.8)';
        this.drawSquarePolygon(ctx, sq.id, fill, stroke, 1.5);
      }

      // Square center airfield / label
      const c = this.mapCtrl.project(getSquareCenter(sq.id));
      if (c.x >= -60 && c.x <= w + 60 && c.y >= -60 && c.y <= h + 60) {
        ctx.fillStyle = isDefcon
          ? isMine
            ? '#00ffaa'
            : isFriendly
              ? '#38bdf8'
              : '#ff3b5c'
          : '#0f172a';
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(isMine ? 'HOME BASE' : sq.ownerCallsign.toUpperCase(), c.x, c.y + 18);
      }
    }

    // 2. DEFCON radar coverage rings & waypoint vectors
    if (isDefcon) {
      // Base 10 km radar rings
      for (const sq of state.squares) {
        if (sq.ownerId !== state.playerId) continue;
        const center = getSquareCenter(sq.id);
        const p = this.mapCtrl.project(center);
        const rPx = this.kmToPixels(center, GAME_CONFIG.BASE_RADAR_RADIUS_KM);
        ctx.beginPath();
        ctx.arc(p.x, p.y, rPx, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(0, 255, 170, 0.25)';
        ctx.setLineDash([4, 6]);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Jet 25 km radar rings & dashed waypoint vectors
      for (const j of state.jets) {
        if (j.snapshot.ownerId !== state.playerId) continue;
        const p = this.mapCtrl.project(j.pos);
        if (j.snapshot.flying) {
          const rPx = this.kmToPixels(j.pos, GAME_CONFIG.JET_RADAR_RADIUS_KM);
          ctx.beginPath();
          ctx.arc(p.x, p.y, rPx, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(0, 255, 170, 0.45)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
        if (j.snapshot.flying && j.snapshot.segment.waypoint) {
          const wp = this.mapCtrl.project(j.snapshot.segment.waypoint);
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(wp.x, wp.y);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.7)';
          ctx.setLineDash([5, 5]);
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(wp.x, wp.y, 4, 0, Math.PI * 2);
          ctx.fillStyle = '#38bdf8';
          ctx.fill();
        }
      }
    }

    // 3. Leave route waypoint preview
    if (state.leavePlanWaypoints.length > 0) {
      const mainJet = state.jets.find(j => j.snapshot.id === state.mainJetId);
      ctx.beginPath();
      if (mainJet) {
        const start = this.mapCtrl.project(mainJet.pos);
        ctx.moveTo(start.x, start.y);
      }
      state.leavePlanWaypoints.forEach((wp, i) => {
        const pt = this.mapCtrl.project(wp);
        if (i === 0 && !mainJet) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      ctx.strokeStyle = '#facc15';
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);
      state.leavePlanWaypoints.forEach((wp, i) => {
        const pt = this.mapCtrl.project(wp);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#facc15';
        ctx.fill();
        ctx.fillStyle = '#000';
        ctx.font = 'bold 9px monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(i + 1), pt.x, pt.y + 3);
      });
    }

    // 4. Forward ±15° missile lock cone for player's main jet in Flight View
    const mainJet = state.jets.find(j => j.snapshot.id === state.mainJetId);
    if (!isDefcon && mainJet && mainJet.snapshot.flying) {
      const p = this.mapCtrl.project(mainJet.pos);
      const coneLenPx = Math.min(260, this.kmToPixels(mainJet.pos, 6.0));
      const coneHalf = degToRad(GAME_CONFIG.MISSILE_CONE_HALF_ANGLE_DEG);
      const screenForward = mainJet.heading - mapBearingRad - Math.PI / 2;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.arc(p.x, p.y, coneLenPx, screenForward - coneHalf, screenForward + coneHalf);
      ctx.closePath();
      const grad = ctx.createRadialGradient(p.x, p.y, 12, p.x, p.y, coneLenPx);
      grad.addColorStop(0, 'rgba(16, 185, 129, 0.16)');
      grad.addColorStop(1, 'rgba(16, 185, 129, 0.01)');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.35)';
      ctx.setLineDash([4, 6]);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }

    // 5. Projectiles (bullets & missiles)
    for (const proj of state.projectiles) {
      const p = this.mapCtrl.project(proj.pos);
      if (p.x < -30 || p.x > w + 30 || p.y < -30 || p.y > h + 30) continue;
      const screenAngle = proj.heading - mapBearingRad;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(screenAngle);
      if (proj.weapon === 'bullet') {
        ctx.strokeStyle = isDefcon ? '#fde047' : '#fef08a';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(0, 6);
        ctx.lineTo(0, -6);
        ctx.stroke();
      } else {
        // Missile + smoke tail
        ctx.strokeStyle = isDefcon ? 'rgba(255, 120, 60, 0.65)' : 'rgba(255, 255, 255, 0.75)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(0, 18);
        ctx.lineTo(0, 3);
        ctx.stroke();
        ctx.fillStyle = '#f97316';
        ctx.beginPath();
        ctx.moveTo(0, -8);
        ctx.lineTo(3, 3);
        ctx.lineTo(-3, 3);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // 6. Jets (altitude shadow pass first in Flight View, then crisp sprites + HUD plates)
    for (const j of state.jets) {
      const p = this.mapCtrl.project(j.pos);
      if (p.x < -80 || p.x > w + 80 || p.y < -80 || p.y > h + 80) continue;
      const screenAngle = j.heading - mapBearingRad;
      if (!isDefcon && j.snapshot.flying) {
        this.drawJetSprite(ctx, p.x + 18, p.y + 22, screenAngle, '#000', false, false, true, false, 0.78);
      }
    }

    for (const j of state.jets) {
      const p = this.mapCtrl.project(j.pos);
      if (p.x < -80 || p.x > w + 80 || p.y < -80 || p.y > h + 80) continue;
      const isMine = j.snapshot.ownerId === state.playerId;
      const isMain = j.snapshot.id === state.mainJetId;
      const isFriendly = friendlySet.has(j.snapshot.ownerId);
      const color = isDefcon
        ? isMine
          ? '#00ffaa'
          : isFriendly
            ? '#38bdf8'
            : '#ff3b5c'
        : isMain
          ? '#10b981'
          : isMine
            ? '#34d399'
            : isFriendly
              ? '#0ea5e9'
              : '#ef4444';
      const screenAngle = j.heading - mapBearingRad;
      const scale = j.snapshot.flying ? (isMain ? 1.12 : 0.96) : 0.75;

      this.drawJetSprite(
        ctx,
        p.x,
        p.y,
        screenAngle,
        color,
        isDefcon,
        j.boostState === 'BOOSTING',
        false,
        isMain,
        scale
      );

      // Selected ring in DEFCON mode
      if (j.snapshot.id === state.selectedJetId) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 20, 0, Math.PI * 2);
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      // Grounded / pit-stop timer badge
      if (!j.snapshot.flying) {
        ctx.font = 'bold 9px ui-monospace, monospace';
        ctx.textAlign = 'center';
        if (j.snapshot.pitStopUntilMs !== null) {
          ctx.fillStyle = '#f59e0b';
          ctx.fillText(`PIT ${formatMmSs(j.snapshot.pitStopUntilMs - serverNowMs)}`, p.x, p.y - 18);
        } else {
          ctx.fillStyle = isDefcon ? '#94a3b8' : '#334155';
          ctx.fillText('LANDED', p.x, p.y - 18);
        }
      }

      // Health bar beneath every jet (including player's own main jet)
      const barW = isMain ? 42 : 34;
      const barH = isMain ? 5 : 4;
      const hpRatio = Math.max(0, Math.min(1, j.snapshot.hp / GAME_CONFIG.MAX_HP));
      const hpColor =
        isMine && hpRatio > 0.6
          ? '#10b981'
          : isMine && hpRatio > 0.3
            ? '#f59e0b'
            : isMine
              ? '#ef4444'
              : color;
      ctx.fillStyle = 'rgba(0,0,0,0.72)';
      ctx.fillRect(p.x - barW / 2, p.y + 18, barW, barH);
      ctx.fillStyle = hpColor;
      ctx.fillRect(p.x - barW / 2, p.y + 18, barW * hpRatio, barH);
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 0.7;
      ctx.strokeRect(p.x - barW / 2, p.y + 18, barW, barH);

      // Enemy / fleet callsign plate
      if (!isMain) {
        const distLabel =
          !isMine && mainJet ? ` ${distanceKm(mainJet.pos, j.pos).toFixed(1)}km` : '';
        ctx.fillStyle = isDefcon ? color : '#0f172a';
        ctx.font = '700 10px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(
          `${j.snapshot.ownerCallsign}${isFriendly ? ' [ALLY]' : ''}${distLabel}`,
          p.x,
          p.y + 32
        );
      }
    }

    // 7. Hit & explosion bursts
    for (const b of state.bursts) {
      const age = serverNowMs - b.startedAtMs;
      const life = b.kind === 'EXPLOSION' ? 650 : 250;
      if (age < 0 || age > life) continue;
      const u = age / life;
      const p = this.mapCtrl.project(b.pos);
      const r = (b.kind === 'EXPLOSION' ? 42 : 14) * (0.25 + u * 0.9);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle =
        b.kind === 'EXPLOSION'
          ? `rgba(255, 110, 20, ${(1 - u) * 0.85})`
          : `rgba(255, 240, 120, ${(1 - u) * 0.9})`;
      ctx.fill();
    }

    // 8. DEFCON strict fog-of-war mask outside union of 25 km jet + 10 km base radar circles
    if (isDefcon && state.playerId) {
      const fctx = this.fogCtx;
      fctx.globalCompositeOperation = 'source-over';
      fctx.clearRect(0, 0, w, h);
      fctx.fillStyle = 'rgba(2, 6, 13, 0.88)';
      fctx.fillRect(0, 0, w, h);

      fctx.globalCompositeOperation = 'destination-out';
      for (const sq of state.squares) {
        if (sq.ownerId !== state.playerId) continue;
        const center = getSquareCenter(sq.id);
        const p = this.mapCtrl.project(center);
        const rPx = this.kmToPixels(center, GAME_CONFIG.BASE_RADAR_RADIUS_KM);
        fctx.beginPath();
        fctx.arc(p.x, p.y, rPx, 0, Math.PI * 2);
        fctx.fill();
      }
      for (const j of state.jets) {
        if (j.snapshot.ownerId !== state.playerId || !j.snapshot.flying) continue;
        const p = this.mapCtrl.project(j.pos);
        const rPx = this.kmToPixels(j.pos, GAME_CONFIG.JET_RADAR_RADIUS_KM);
        fctx.beginPath();
        fctx.arc(p.x, p.y, rPx, 0, Math.PI * 2);
        fctx.fill();
      }
      ctx.drawImage(this.fogCanvas, 0, 0, w, h);
    }
  }
}
