export interface MinimapPoint {
  lat: number;
  lng: number;
  kind: 'owned-zone' | 'enemy-zone' | 'owned-jet' | 'main-jet' | 'enemy-jet';
}

export interface MinimapBounds {
  west: number;
  east: number;
  north: number;
  south: number;
}

// Simplified equirectangular continent outlines [lng, lat] for a crisp zero-tile dark world map
const CONTINENT_POLYGONS: Array<Array<[number, number]>> = [
  // North America
  [
    [-168, 66], [-156, 71], [-136, 69], [-122, 69], [-104, 68], [-92, 62],
    [-80, 62], [-66, 59], [-55, 52], [-62, 45], [-70, 42], [-75, 35],
    [-81, 25], [-84, 30], [-90, 29], [-97, 26], [-97, 20], [-87, 21],
    [-83, 15], [-78, 9], [-84, 9], [-92, 14], [-105, 20], [-112, 24],
    [-117, 32], [-124, 42], [-126, 49], [-136, 58], [-150, 60], [-162, 56],
    [-166, 60],
  ],
  // Greenland
  [
    [-52, 60], [-42, 60], [-22, 70], [-18, 81], [-44, 83], [-60, 78], [-55, 68],
  ],
  // South America
  [
    [-78, 9], [-72, 11], [-61, 10], [-50, 1], [-35, -6], [-39, -15],
    [-42, -23], [-53, -34], [-65, -42], [-68, -54], [-74, -52], [-73, -38],
    [-71, -18], [-81, -5], [-79, 2],
  ],
  // Europe
  [
    [-9, 37], [-9, 43], [-2, 44], [-4, 48], [2, 51], [8, 54], [10, 58],
    [5, 61], [15, 69], [28, 71], [40, 66], [42, 56], [38, 46], [28, 41],
    [22, 37], [15, 38], [12, 44], [5, 43], [-4, 36],
  ],
  // UK & Ireland
  [
    [-6, 50], [-2, 51], [1, 53], [-3, 58], [-6, 57], [-5, 53],
  ],
  // Africa
  [
    [-17, 15], [-13, 28], [-6, 36], [10, 37], [25, 32], [33, 31], [43, 12],
    [51, 12], [44, 2], [40, -10], [35, -24], [28, -33], [18, -34], [14, -22],
    [12, -6], [8, 4], [-5, 5], [-16, 11],
  ],
  // Madagascar
  [
    [44, -25], [47, -25], [50, -14], [47, -13], [44, -19],
  ],
  // Asia
  [
    [28, 41], [40, 42], [42, 56], [40, 66], [62, 70], [85, 73], [115, 73],
    [142, 71], [170, 66], [162, 58], [142, 54], [136, 44], [128, 35],
    [122, 38], [122, 30], [114, 22], [108, 16], [104, 10], [100, 14],
    [96, 16], [89, 22], [80, 12], [77, 8], [72, 20], [66, 25], [56, 26],
    [49, 29], [58, 22], [44, 13], [35, 29], [35, 36],
  ],
  // Japan
  [
    [130, 31], [136, 34], [141, 38], [145, 44], [140, 42], [135, 36], [130, 33],
  ],
  // Indonesia / Borneo / Sumatra
  [
    [96, 5], [105, -6], [118, -8], [116, -5], [106, -2], [99, 2],
  ],
  [
    [109, 2], [118, 5], [119, -2], [112, -3],
  ],
  // Australia
  [
    [114, -22], [122, -17], [131, -12], [137, -15], [143, -11], [149, -21],
    [153, -28], [150, -37], [141, -38], [136, -34], [129, -32], [115, -34],
    [113, -26],
  ],
  // New Zealand
  [
    [167, -46], [174, -41], [178, -37], [174, -36], [171, -42], [166, -45],
  ],
];

const LAT_MIN = -62;
const LAT_MAX = 82;

export class WorldMinimap {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private baseCanvas: HTMLCanvasElement;
  private width = 268;
  private height = 142;
  private dpr = 1;
  private lastDrawMs = 0;

  constructor(
    canvas: HTMLCanvasElement,
    onJumpTo: (lng: number, lat: number) => void,
    onRecenter: () => void
  ) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D context for minimap');
    }
    this.ctx = ctx;
    this.baseCanvas = document.createElement('canvas');
    this.resize();
    this.bakeBaseMap();

    let lastClickMs = 0;
    canvas.addEventListener('click', (e) => {
      const now = performance.now();
      if (now - lastClickMs < 320) {
        lastClickMs = 0;
        onRecenter();
        return;
      }
      lastClickMs = now;
      const rect = canvas.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      const lng = nx * 360 - 180;
      const lat = LAT_MAX - ny * (LAT_MAX - LAT_MIN);
      onJumpTo(lng, lat);
    });
  }

  private resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.baseCanvas.width = this.canvas.width;
    this.baseCanvas.height = this.canvas.height;
  }

  private projectX(lng: number): number {
    const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
    return ((wrapped + 180) / 360) * this.width;
  }

  private projectY(lat: number): number {
    const clamped = Math.max(LAT_MIN, Math.min(LAT_MAX, lat));
    return ((LAT_MAX - clamped) / (LAT_MAX - LAT_MIN)) * this.height;
  }

  private bakeBaseMap(): void {
    const bctx = this.baseCanvas.getContext('2d');
    if (!bctx) return;
    bctx.save();
    bctx.scale(this.dpr, this.dpr);

    // Dark ocean gradient
    const bg = bctx.createLinearGradient(0, 0, 0, this.height);
    bg.addColorStop(0, '#09101c');
    bg.addColorStop(1, '#0e1726');
    bctx.fillStyle = bg;
    bctx.fillRect(0, 0, this.width, this.height);

    // Subtle tactical graticule
    bctx.strokeStyle = 'rgba(148, 163, 184, 0.09)';
    bctx.lineWidth = 0.75;
    for (let lng = -120; lng <= 120; lng += 60) {
      const x = this.projectX(lng);
      bctx.beginPath();
      bctx.moveTo(x, 0);
      bctx.lineTo(x, this.height);
      bctx.stroke();
    }
    for (let lat = -30; lat <= 60; lat += 30) {
      const y = this.projectY(lat);
      bctx.beginPath();
      bctx.moveTo(0, y);
      bctx.lineTo(this.width, y);
      bctx.stroke();
    }

    // Monochrome dark continents
    bctx.fillStyle = '#293546';
    bctx.strokeStyle = 'rgba(148, 163, 184, 0.34)';
    bctx.lineWidth = 0.8;
    bctx.lineJoin = 'round';
    for (const poly of CONTINENT_POLYGONS) {
      bctx.beginPath();
      poly.forEach(([lng, lat], idx) => {
        const x = this.projectX(lng);
        const y = this.projectY(lat);
        if (idx === 0) bctx.moveTo(x, y);
        else bctx.lineTo(x, y);
      });
      bctx.closePath();
      bctx.fill();
      bctx.stroke();
    }

    bctx.restore();
  }

  public render(
    points: MinimapPoint[],
    bounds: MinimapBounds,
    centerLat: number,
    centerLng: number,
    nowMs: number
  ): void {
    // 20 FPS is silky smooth for a global inset and practically free
    if (nowMs - this.lastDrawMs < 50) return;
    this.lastDrawMs = nowMs;

    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.baseCanvas, 0, 0);
    ctx.scale(this.dpr, this.dpr);

    // Draw zones first, then jets on top
    for (const p of points) {
      const x = this.projectX(p.lng);
      const y = this.projectY(p.lat);

      if (p.kind === 'owned-zone') {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
        ctx.beginPath();
        ctx.arc(x, y, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'enemy-zone') {
        ctx.fillStyle = 'rgba(248, 113, 113, 0.35)';
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ef4444';
        ctx.beginPath();
        ctx.arc(x, y, 1.9, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'enemy-jet') {
        ctx.fillStyle = '#f87171';
        ctx.beginPath();
        ctx.arc(x, y, 2.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'owned-jet') {
        ctx.fillStyle = '#7dd3fc';
        ctx.beginPath();
        ctx.arc(x, y, 2.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'main-jet') {
        const pulse = 3.8 + Math.sin(nowMs * 0.006) * 1.1;
        ctx.fillStyle = 'rgba(56, 189, 248, 0.45)';
        ctx.beginPath();
        ctx.arc(x, y, pulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(x, y, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Crisp white viewport box tracking map.getBounds()
    const rawW = ((bounds.east - bounds.west) / 360) * this.width;
    const rawH = ((bounds.north - bounds.south) / (LAT_MAX - LAT_MIN)) * this.height;
    const boxW = Math.max(14, Math.min(this.width - 4, Math.abs(rawW)));
    const boxH = Math.max(11, Math.min(this.height - 4, Math.abs(rawH)));
    const cx = this.projectX(centerLng);
    const cy = this.projectY(centerLat);
    const bx = Math.max(2, Math.min(this.width - boxW - 2, cx - boxW / 2));
    const by = Math.max(2, Math.min(this.height - boxH - 2, cy - boxH / 2));

    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.92)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(bx, by, boxW, boxH);

    ctx.restore();
  }
}
