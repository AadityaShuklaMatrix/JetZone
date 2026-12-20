import { bearingAndDistanceKm, JetState } from './flightModel';
import type { Bullet } from './weapons';

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface TargetingOverlayState {
  selected: boolean;
  cursorScreen: ScreenPoint | null;
  cursorWorld: { lat: number; lng: number } | null;
}

export class FlightCanvasOverlay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private width = 0;
  private height = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not acquire 2D context for flight canvas');
    this.ctx = ctx;

    this.resize();
    window.addEventListener('resize', this.resize);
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
    jet: JetState | null,
    cameraBearingDeg: number,
    project: (lng: number, lat: number) => ScreenPoint,
    targeting?: TargetingOverlayState,
    bullets: Bullet[] = [],
    muzzleFlashSec = 0
  ): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    if (!jet) return;

    const pos = project(jet.lng, jet.lat);

    // 0. Locked waypoint route, 5 km orbit ring, and target marker
    if (jet.waypoint) {
      this.drawLockedWaypoint(ctx, jet, pos, project);
    }

    // 0b. Live cursor targeting line while the aircraft is selected
    if (targeting?.selected && targeting.cursorScreen) {
      this.drawSelectionTargetingLine(ctx, jet, pos, targeting.cursorScreen, targeting.cursorWorld);
    }

    // 0c. Active straight-line gun tracers
    if (bullets.length > 0) {
      this.drawBullets(ctx, bullets, cameraBearingDeg, project);
    }

    // 1. Subtle contrail behind the jet (airborne only, brighter & wider when boosting)
    if (jet.flying && jet.trail.length > 2) {
      const isBoosting = jet.boostPhase === 'boosting';
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 1; i < jet.trail.length; i++) {
        const p0 = project(jet.trail[i - 1].lng, jet.trail[i - 1].lat);
        const p1 = project(jet.trail[i].lng, jet.trail[i].lat);
        const ratio = i / jet.trail.length;
        const alpha = ratio * (isBoosting ? 0.68 : 0.42);
        ctx.strokeStyle = isBoosting
          ? `rgba(253, 186, 116, ${alpha.toFixed(3)})`
          : `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
        ctx.lineWidth = (isBoosting ? 2.4 : 1.5) + ratio * (isBoosting ? 3.4 : 2.2);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    const screenAngleRad = ((jet.headingDeg - cameraBearingDeg) * Math.PI) / 180;
    const bankScaleX = 1 - Math.abs(jet.bankDeg) / 110;

    // 2. Ground shadow (tight underneath when parked, offset SE when flying)
    const shadowDx = jet.flying ? 18 : 3;
    const shadowDy = jet.flying ? 22 : 4;
    const shadowScale = jet.flying ? 0.88 : 1.0;

    ctx.save();
    ctx.translate(pos.x + shadowDx, pos.y + shadowDy);
    ctx.rotate(screenAngleRad);
    ctx.scale(bankScaleX * shadowScale, shadowScale);
    this.drawJetPath(ctx);
    ctx.fillStyle = jet.flying ? 'rgba(15, 23, 42, 0.34)' : 'rgba(15, 23, 42, 0.45)';
    ctx.fill();
    ctx.restore();

    // 3. Player fighter jet
    ctx.save();
    ctx.translate(pos.x, pos.y);
    ctx.rotate(screenAngleRad);
    ctx.scale(bankScaleX, 1);

    // Exhaust glow / afterburner cone when flying
    if (jet.flying) {
      if (jet.boostPhase === 'boosting') {
        const pulse = 1 + Math.sin(performance.now() * 0.045) * 0.14;
        const flameLen = 36 * pulse;
        const flameGrad = ctx.createLinearGradient(0, 18, 0, 18 + flameLen);
        flameGrad.addColorStop(0, 'rgba(224, 242, 254, 0.98)');
        flameGrad.addColorStop(0.32, 'rgba(56, 189, 248, 0.92)');
        flameGrad.addColorStop(0.68, 'rgba(249, 115, 22, 0.85)');
        flameGrad.addColorStop(1, 'rgba(249, 115, 22, 0)');

        ctx.fillStyle = flameGrad;
        ctx.beginPath();
        ctx.moveTo(-4.5, 18);
        ctx.lineTo(4.5, 18);
        ctx.lineTo(0, 18 + flameLen);
        ctx.closePath();
        ctx.fill();

        const halo = ctx.createRadialGradient(0, 22, 2, 0, 26, 20);
        halo.addColorStop(0, 'rgba(251, 146, 60, 0.7)');
        halo.addColorStop(1, 'rgba(251, 146, 60, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(0, 24, 20, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const glowRadius = jet.boostPhase === 'cooldown' ? 7 : 11;
        const glow = ctx.createRadialGradient(0, 20, 1, 0, 22, glowRadius);
        glow.addColorStop(0, 'rgba(56, 189, 248, 0.9)');
        glow.addColorStop(0.5, 'rgba(251, 146, 60, 0.45)');
        glow.addColorStop(1, 'rgba(251, 146, 60, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(0, 21, glowRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    this.drawJetPath(ctx);
    ctx.fillStyle = '#e2e8f0';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();

    // Wing accent stripes
    ctx.strokeStyle = '#0284c7';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-14, 7);
    ctx.lineTo(-6, 2);
    ctx.moveTo(14, 7);
    ctx.lineTo(6, 2);
    ctx.stroke();

    // Cockpit canopy
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.ellipse(0, -6, 2.5, 6.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Brief nose muzzle flash when firing
    if (jet.flying && muzzleFlashSec > 0) {
      const flash = ctx.createRadialGradient(0, -24, 1, 0, -24, 12);
      flash.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
      flash.addColorStop(0.45, 'rgba(253, 224, 71, 0.9)');
      flash.addColorStop(1, 'rgba(249, 115, 22, 0)');
      ctx.fillStyle = flash;
      ctx.beginPath();
      ctx.arc(0, -24, 12, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();

    // 3b. Selection reticle around the aircraft when selected
    if (targeting?.selected) {
      this.drawSelectionRing(ctx, pos);
    }

    // Small "PARKED" pill below the jet while on the ground
    if (!jet.flying) {
      ctx.save();
      ctx.font = '600 10px system-ui, -apple-system, sans-serif';
      const label = 'PARKED AT BASE';
      const metrics = ctx.measureText(label);
      const padX = 7;
      const boxW = metrics.width + padX * 2;
      const boxH = 18;
      const bx = pos.x - boxW / 2;
      const by = pos.y + 26;

      ctx.fillStyle = 'rgba(15, 23, 34, 0.85)';
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 9);
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#bae6fd';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, pos.x, by + boxH / 2 + 0.5);
      ctx.restore();
    }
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
    for (const b of bullets) {
      const head = project(b.lng, b.lat);
      const lifeRatio = Math.max(0, 1 - b.traveledKm / b.maxRangeKm);
      const angleRad = ((b.headingDeg - cameraBearingDeg) * Math.PI) / 180;
      const dx = Math.sin(angleRad);
      const dy = -Math.cos(angleRad);
      const tailLen = 14 + lifeRatio * 8;
      const tailX = head.x - dx * tailLen;
      const tailY = head.y - dy * tailLen;

      // Outer amber glow
      ctx.strokeStyle = `rgba(245, 158, 11, ${(0.55 * lifeRatio + 0.2).toFixed(3)})`;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();

      // Bright core tracer
      ctx.strokeStyle = `rgba(254, 249, 195, ${(0.85 * lifeRatio + 0.15).toFixed(3)})`;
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

  private drawSelectionRing(ctx: CanvasRenderingContext2D, pos: ScreenPoint): void {
    const pulse = 1 + Math.sin(performance.now() * 0.008) * 0.07;
    const r = 29 * pulse;

    ctx.save();
    ctx.translate(pos.x, pos.y);

    // Subtle glowing ring
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.stroke();

    // Four corner ticks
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

    // Dashed targeting line from jet to cursor
    ctx.beginPath();
    ctx.moveTo(jetPos.x, jetPos.y);
    ctx.lineTo(cursor.x, cursor.y);
    ctx.strokeStyle = 'rgba(14, 165, 233, 0.92)';
    ctx.lineWidth = 2.2;
    ctx.setLineDash([8, 6]);
    ctx.stroke();

    // Cursor target reticle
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

    // Distance pill near cursor
    if (cursorWorld) {
      const { distanceKm } = bearingAndDistanceKm(jet.lat, jet.lng, cursorWorld.lat, cursorWorld.lng);
      const label = `LOCK ${distanceKm.toFixed(1)} km`;
      this.drawPill(ctx, cursor.x + 14, cursor.y - 14, label, 'rgba(14, 165, 233, 0.75)', '#e0f2fe');
    }

    ctx.restore();
  }

  private drawLockedWaypoint(
    ctx: CanvasRenderingContext2D,
    jet: JetState,
    jetPos: ScreenPoint,
    project: (lng: number, lat: number) => ScreenPoint
  ): void {
    const wp = jet.waypoint;
    if (!wp) return;

    const targetPos = project(wp.lng, wp.lat);
    const { distanceKm } = bearingAndDistanceKm(jet.lat, jet.lng, wp.lat, wp.lng);

    ctx.save();

    // 5 km orbit ring around the locked destination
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
      wp.phase === 'orbiting' ? 'rgba(52, 211, 153, 0.72)' : 'rgba(56, 189, 248, 0.42)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 5]);
    ctx.stroke();

    // Route line from jet to destination while en route
    if (wp.phase === 'enroute') {
      ctx.beginPath();
      ctx.moveTo(jetPos.x, jetPos.y);
      ctx.lineTo(targetPos.x, targetPos.y);
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.85)';
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 5]);
      ctx.stroke();
    }

    // Target lock pin
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(targetPos.x, targetPos.y, 9, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(16, 185, 129, 0.22)';
    ctx.fill();
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(targetPos.x, targetPos.y, 3, 0, Math.PI * 2);
    ctx.fillStyle = '#ecfdf5';
    ctx.fill();

    const label =
      wp.phase === 'orbiting' ? `ORBIT ${wp.orbitRadiusKm} km` : `TARGET ${distanceKm.toFixed(1)} km`;
    this.drawPill(ctx, targetPos.x + 12, targetPos.y - 12, label, 'rgba(16, 185, 129, 0.75)', '#d1fae5');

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
    ctx.font = '600 10px system-ui, -apple-system, sans-serif';
    const metrics = ctx.measureText(text);
    const padX = 7;
    const boxW = metrics.width + padX * 2;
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

  public destroy(): void {
    window.removeEventListener('resize', this.resize);
  }
}
