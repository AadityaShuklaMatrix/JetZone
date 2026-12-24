export type AircraftRole = 'main' | 'wingman' | 'enemy';

export interface NozzleAnchor {
  x: number;
  y: number;
}

export interface AircraftSkinDefinition {
  id: string;
  name: string;
  accentColor: string;
  /** Static public asset path (preferred for detailed SVGs so the JS bundle stays lean) */
  assetUrl?: string;
  /** Optional inline SVG source for programmatically recolored liveries */
  svg?: string;
}

export interface AircraftDefinition {
  id: string;
  name: string;
  code: string;
  tagline: string;
  renderSizePx: number;
  noseOffsetY: number;
  nozzles: readonly NozzleAnchor[];
  defaultSkinId: string;
  wingmanSkinId: string;
  enemySkinId: string;
  skins: ReadonlyMap<string, AircraftSkinDefinition>;
}

export const DEFAULT_AIRCRAFT_ID = 'apex-strike';
export const DEFAULT_SKIN_ID = 'tactical-blue';

interface InterceptorPalette {
  bodyStops: readonly [string, string, string, string];
  wingStops: readonly [string, string];
  glassStops: readonly [string, string, string];
  outline: string;
  wingPanelFill: string;
  wingPanelStroke: string;
  wingMarking: string;
  tailFill: string;
  engineFill: string;
  cockpitStroke: string;
  cockpitGlint: string;
  exhaustFill: string;
}

function buildInterceptorMk1Svg(p: InterceptorPalette): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <defs>
    <linearGradient id="body" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${p.bodyStops[0]}"/>
      <stop offset=".35" stop-color="${p.bodyStops[1]}"/>
      <stop offset=".65" stop-color="${p.bodyStops[2]}"/>
      <stop offset="1" stop-color="${p.bodyStops[3]}"/>
    </linearGradient>
    <linearGradient id="wing" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${p.wingStops[0]}"/>
      <stop offset="1" stop-color="${p.wingStops[1]}"/>
    </linearGradient>
    <linearGradient id="glass" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${p.glassStops[0]}"/>
      <stop offset=".5" stop-color="${p.glassStops[1]}"/>
      <stop offset="1" stop-color="${p.glassStops[2]}"/>
    </linearGradient>
  </defs>
  <g stroke="${p.outline}" stroke-width="3.2" stroke-linejoin="round" stroke-linecap="round">
    <path d="M61 35 L48 42 L5 82 L8 89 L48 79 L55 76 L50 103 L57 108 L64 96 L71 108 L78 103 L73 76 L80 79 L120 89 L123 82 L80 42 L67 35 Z" fill="url(#wing)"/>
    <path d="M48 46 L15 80 L47 71 L58 54 Z" fill="${p.wingPanelFill}" stroke="${p.wingPanelStroke}" stroke-width="1.2"/>
    <path d="M80 46 L113 80 L81 71 L70 54 Z" fill="${p.wingPanelFill}" stroke="${p.wingPanelStroke}" stroke-width="1.2"/>
    <path d="M27 73 L43 61 L46 65 L32 77 Z" fill="${p.wingMarking}" stroke="none"/>
    <path d="M101 73 L85 61 L82 65 L96 77 Z" fill="${p.wingMarking}" stroke="none"/>
    <path d="M57 87 L40 107 L45 111 L62 101 L66 101 L83 111 L88 107 L71 87 Z" fill="${p.tailFill}"/>
    <path d="M51 54 L46 91 L54 98 L60 61 Z" fill="${p.engineFill}"/>
    <path d="M77 54 L82 91 L74 98 L68 61 Z" fill="${p.engineFill}"/>
    <path d="M64 7 C61 13 60 23 59 34 L54 58 L56 87 L61 109 L64 121 L67 109 L72 87 L74 58 L69 34 C68 23 67 13 64 7 Z" fill="url(#body)"/>
    <path d="M64 13 L64 110" stroke="#ffffff" stroke-width="1.3" opacity=".75" fill="none"/>
    <path d="M64 27 C58 35 57 43 59 53 L64 61 L69 53 C71 43 70 35 64 27 Z" fill="url(#glass)" stroke="${p.cockpitStroke}" stroke-width="1.5"/>
    <path d="M61 38 Q62 33 64 31" stroke="${p.cockpitGlint}" stroke-width="2" fill="none"/>
    <path d="M59 67 L64 72 L69 67" fill="none" stroke="#718999" stroke-width="1"/>
    <path d="M59 79 L64 83 L69 79" fill="none" stroke="#718999" stroke-width="1"/>
    <path d="M64 7 L61.5 14 L64 18 L66.5 14 Z" fill="#ffffff" stroke="#7d929f" stroke-width=".8"/>
    <path d="M49 94 L53 101 L57 98 L55 91 Z" fill="${p.exhaustFill}"/>
    <path d="M79 94 L75 101 L71 98 L73 91 Z" fill="${p.exhaustFill}"/>
  </g>
</svg>`;
}

// 512x512 high-detail military liveries (nose y=64 -> -21.75px, nozzles x=211.6/300.4 y=424 -> ±5.03px, +19.03px at 58px)
const APEX_STRIKE_SKINS: ReadonlyMap<string, AircraftSkinDefinition> = new Map([
  [
    'tactical-blue',
    {
      id: 'tactical-blue',
      name: 'Tactical Blue',
      accentColor: '#12bde8',
      assetUrl: '/assets/aircraft/apex-tactical-blue.svg',
    },
  ],
  [
    'arctic-superiority',
    {
      id: 'arctic-superiority',
      name: 'Arctic Superiority',
      accentColor: '#25bce8',
      assetUrl: '/assets/aircraft/apex-arctic-superiority.svg',
    },
  ],
  [
    'military-olive',
    {
      id: 'military-olive',
      name: 'Military Olive',
      accentColor: '#d6c478',
      assetUrl: '/assets/aircraft/apex-military-olive.svg',
    },
  ],
  [
    'desert-ops',
    {
      id: 'desert-ops',
      name: 'Desert Operations',
      accentColor: '#e9a853',
      assetUrl: '/assets/aircraft/apex-desert-ops.svg',
    },
  ],
  [
    'black-ops',
    {
      id: 'black-ops',
      name: 'Black Ops',
      accentColor: '#ef4444',
      assetUrl: '/assets/aircraft/apex-black-ops.svg',
    },
  ],
]);

const APEX_STRIKE: AircraftDefinition = {
  id: 'apex-strike',
  name: 'F-22 Apex Strike',
  code: 'APEX-22',
  tagline: 'Twin-engine air superiority frame with armored swept wings.',
  renderSizePx: 58,
  noseOffsetY: -22,
  nozzles: [
    { x: -5.0, y: 19.0 },
    { x: 5.0, y: 19.0 },
  ],
  defaultSkinId: 'tactical-blue',
  wingmanSkinId: 'arctic-superiority',
  enemySkinId: 'black-ops',
  skins: APEX_STRIKE_SKINS,
};

const INTERCEPTOR_SKINS: ReadonlyMap<string, AircraftSkinDefinition> = new Map([
  [
    'arctic-cyan',
    {
      id: 'arctic-cyan',
      name: 'Arctic Cyan',
      accentColor: '#35b9d5',
      assetUrl: '/assets/aircraft/interceptor-mk1.svg',
      svg: buildInterceptorMk1Svg({
        bodyStops: ['#91a9b9', '#f1f6f8', '#dce7ed', '#829aaa'],
        wingStops: ['#eaf2f6', '#829aa9'],
        glassStops: ['#a9f1ff', '#3289a8', '#173d58'],
        outline: '#142b39',
        wingPanelFill: '#d0e0e8',
        wingPanelStroke: '#718d9e',
        wingMarking: '#35b9d5',
        tailFill: '#9eb2bf',
        engineFill: '#829aa9',
        cockpitStroke: '#274b60',
        cockpitGlint: '#d9f8ff',
        exhaustFill: '#263c49',
      }),
    },
  ],
  [
    'wingman-slate',
    {
      id: 'wingman-slate',
      name: 'Wingman Slate',
      accentColor: '#39ff88',
      svg: buildInterceptorMk1Svg({
        bodyStops: ['#8099a8', '#dce8ee', '#c7d7e0', '#738b9b'],
        wingStops: ['#d6e4ec', '#758e9e'],
        glassStops: ['#b8ffda', '#299c68', '#11442c'],
        outline: '#122734',
        wingPanelFill: '#bfd3dd',
        wingPanelStroke: '#658193',
        wingMarking: '#39ff88',
        tailFill: '#8ea4b2',
        engineFill: '#748d9d',
        cockpitStroke: '#1f4d39',
        cockpitGlint: '#dcffec',
        exhaustFill: '#233845',
      }),
    },
  ],
  [
    'crimson-bandit',
    {
      id: 'crimson-bandit',
      name: 'Crimson Bandit',
      accentColor: '#ef4444',
      svg: buildInterceptorMk1Svg({
        bodyStops: ['#a98a90', '#f7e6e8', '#e5cfd2', '#95777e'],
        wingStops: ['#f2dfe1', '#9a7a80'],
        glassStops: ['#fecaca', '#dc2626', '#69121a'],
        outline: '#361318',
        wingPanelFill: '#e2c5c9',
        wingPanelStroke: '#8d646b',
        wingMarking: '#ef4444',
        tailFill: '#b08f95',
        engineFill: '#927278',
        cockpitStroke: '#5b1920',
        cockpitGlint: '#ffe4e6',
        exhaustFill: '#3b1d22',
      }),
    },
  ],
]);

// Coordinate scaling from 128x128 SVG space to 54px on-canvas sprite size:
// scale = 54 / 128 = 0.421875; center = (64, 64)
// nose tip y=7 -> (7 - 64) * 0.421875 = -24.05
// twin exhaust centers (53, 98) and (75, 98) -> (-4.64, 14.34) and (+4.64, 14.34)
const INTERCEPTOR_MK1: AircraftDefinition = {
  id: 'interceptor-mk1',
  name: 'F-99 Interceptor',
  code: 'INT-99',
  tagline: 'Lightweight swept-wing interceptor built for rapid dogfights.',
  renderSizePx: 54,
  noseOffsetY: -24,
  nozzles: [
    { x: -4.64, y: 14.5 },
    { x: 4.64, y: 14.5 },
  ],
  defaultSkinId: 'arctic-cyan',
  wingmanSkinId: 'wingman-slate',
  enemySkinId: 'crimson-bandit',
  skins: INTERCEPTOR_SKINS,
};

const AIRCRAFT_CATALOG: ReadonlyMap<string, AircraftDefinition> = new Map([
  [APEX_STRIKE.id, APEX_STRIKE],
  [INTERCEPTOR_MK1.id, INTERCEPTOR_MK1],
]);

export function getAircraftDefinition(aircraftId?: string): AircraftDefinition {
  if (aircraftId) {
    const found = AIRCRAFT_CATALOG.get(aircraftId);
    if (found) return found;
  }
  return APEX_STRIKE;
}

export function resolveAircraftSkin(
  aircraftId: string | undefined,
  skinId: string | undefined,
  role: AircraftRole
): { aircraft: AircraftDefinition; skin: AircraftSkinDefinition } {
  const aircraft = getAircraftDefinition(aircraftId);
  if (skinId) {
    const explicit = aircraft.skins.get(skinId);
    if (explicit) return { aircraft, skin: explicit };
  }
  const roleSkinId =
    role === 'enemy'
      ? aircraft.enemySkinId
      : role === 'wingman'
        ? aircraft.wingmanSkinId
        : aircraft.defaultSkinId;
  const fallback =
    aircraft.skins.get(roleSkinId) ??
    aircraft.skins.get(aircraft.defaultSkinId) ??
    APEX_STRIKE_SKINS.get(DEFAULT_SKIN_ID)!;
  return { aircraft, skin: fallback };
}

export function getAircraftSkinImageUrl(skin: AircraftSkinDefinition): string {
  if (skin.assetUrl) return skin.assetUrl;
  if (skin.svg) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(skin.svg)}`;
  }
  return '/assets/aircraft/apex-tactical-blue.svg';
}

export function isValidAircraftSkin(aircraftId: string, skinId: string): boolean {
  const aircraft = AIRCRAFT_CATALOG.get(aircraftId);
  return Boolean(aircraft && aircraft.skins.has(skinId));
}

export function listAircraftDefinitions(): AircraftDefinition[] {
  return Array.from(AIRCRAFT_CATALOG.values());
}
