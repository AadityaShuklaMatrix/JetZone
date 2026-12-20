import './style.css';
import { TerrainMapController } from './mapController';
import {
  activateBoost,
  BOOST_TURN_RATE_DEG_PER_SEC,
  COOLDOWN_TURN_RATE_DEG_PER_SEC,
  createParkedJet,
  CRUISE_TURN_RATE_DEG_PER_SEC,
  JetState,
  setJetWaypoint,
  shortestAngleDeltaDeg,
  stepJet,
  takeOffJet,
  wrapHeadingDeg,
} from './flightModel';
import { FlightInput } from './flightInput';
import { FlightCanvasOverlay, HitEffect, RenderJetItem, ScreenPoint } from './flightCanvas';
import {
  buildMapSnappedTerritory,
  FALLBACK_REGIONS,
  TerritoryRegion,
} from './territoryRegion';
import {
  advanceCoords,
  Bullet,
  createGunState,
  createRemoteBullet,
  GunState,
  stepBullets,
  stepGun,
} from './weapons';
import { MultiplayerClient } from './multiplayerClient';
import type { NetJetState, NetTerritory } from './netProtocol';

interface LocalJet {
  id: string;
  label: string;
  jet: JetState;
  gun: GunState;
  hitFlashSec: number;
  lastSentMs: number;
  lastSentTurnAxis: -1 | 0 | 1;
  lastSentFlying: boolean;
  lastSentBoostPhase: string;
  lastSentWaypointKey: string;
}

interface RemoteJet {
  id: string;
  ownerId: string;
  ownerCallsign: string;
  label: string;
  jet: JetState;
  targetLat: number;
  targetLng: number;
  targetHeadingDeg: number;
  targetSpeedKmh: number;
  turnRateDegPerSec: number;
  muzzleFlashSec: number;
  hitFlashSec: number;
  lastPacketMs: number;
}

const spawnModal = document.getElementById('spawn-modal')!;
const btnUseGps = document.getElementById('btn-use-gps') as HTMLButtonElement;
const gpsStatus = document.getElementById('gps-status')!;
const regionGrid = document.getElementById('region-grid')!;

const hudOnline = document.getElementById('hud-online')!;
const hudPilot = document.getElementById('hud-pilot')!;
const hudJet = document.getElementById('hud-jet')!;
const hudHp = document.getElementById('hud-hp')!;
const hudState = document.getElementById('hud-state')!;
const hudBase = document.getElementById('hud-base')!;
const hudSpeed = document.getElementById('hud-speed')!;
const hudHeading = document.getElementById('hud-heading')!;
const hudAmmo = document.getElementById('hud-ammo')!;
const combatToast = document.getElementById('combat-toast')!;

const btnCenterJet = document.getElementById('btn-center-jet')!;
const centerLabel = document.getElementById('center-label')!;
const btnOrientation = document.getElementById('btn-orientation')!;
const orientationLabel = document.getElementById('orientation-label')!;
const compassArrow = document.getElementById('compass-arrow')!;
const btnAddWingman = document.getElementById('btn-add-wingman') as HTMLButtonElement;
const btnZoomIn = document.getElementById('btn-zoom-in')!;
const btnZoomOut = document.getElementById('btn-zoom-out')!;

const btnTakeoff = document.getElementById('btn-takeoff') as HTMLButtonElement;
const steerRow = document.getElementById('steer-row')!;
const btnBankLeft = document.getElementById('btn-bank-left')!;
const btnFire = document.getElementById('btn-fire') as HTMLButtonElement;
const btnBoost = document.getElementById('btn-boost') as HTMLButtonElement;
const btnBankRight = document.getElementById('btn-bank-right')!;

const ownedJets: LocalJet[] = [];
let mainJetId: string | null = null;
let targetingJetId: string | null = null;
let nextLocalJetNum = 1;

const remoteTerritories = new Map<string, NetTerritory>();
const remoteJets = new Map<string, RemoteJet>();
const remoteBullets: Bullet[] = [];
const hitEffects: HitEffect[] = [];
let combatToastTimer: number | null = null;

function showCombatToast(message: string): void {
  combatToast.textContent = message;
  combatToast.classList.remove('hidden');
  if (combatToastTimer !== null) {
    clearTimeout(combatToastTimer);
  }
  combatToastTimer = window.setTimeout(() => {
    combatToast.classList.add('hidden');
    combatToastTimer = null;
  }, 2600);
}

let homeTerritory: TerritoryRegion | null = null;
let cursorScreen: ScreenPoint | null = null;
let cursorWorld: { lat: number; lng: number } | null = null;
let pointerDownPos: ScreenPoint | null = null;
let lastJetClickId: string | null = null;
let lastJetClickMs = 0;

function getMainLocalJet(): LocalJet | null {
  if (!mainJetId) return ownedJets[0] ?? null;
  return ownedJets.find((j) => j.id === mainJetId) ?? ownedJets[0] ?? null;
}

function updateOnlineBadge(): void {
  if (!mp.isConnected()) {
    hudOnline.textContent = 'OFFLINE';
    hudOnline.classList.remove('live');
    return;
  }
  const remotePlayers = new Set<string>();
  for (const t of remoteTerritories.values()) remotePlayers.add(t.ownerId);
  for (const rj of remoteJets.values()) remotePlayers.add(rj.ownerId);
  const totalOnline = remotePlayers.size + (homeTerritory ? 1 : 0);
  hudOnline.textContent = totalOnline > 0 ? `LIVE • ${totalOnline} ONLINE` : 'CONNECTED';
  hudOnline.classList.add('live');
}

function updateCenterButton(following: boolean): void {
  if (following) {
    centerLabel.textContent = 'Locked on Jet';
    btnCenterJet.classList.add('following');
    btnCenterJet.classList.remove('free-cam');
  } else {
    centerLabel.textContent = 'Center on Jet (C)';
    btnCenterJet.classList.remove('following');
    btnCenterJet.classList.add('free-cam');
  }
}

const mapController = new TerrainMapController(
  'map',
  [-122.4194, 37.7749],
  11.8,
  (following) => updateCenterButton(following)
);
const flightInput = new FlightInput();
const overlay = new FlightCanvasOverlay(document.getElementById('flight-canvas') as HTMLCanvasElement);

flightInput.bindSteerButton(btnBankLeft, -1);
flightInput.bindSteerButton(btnBankRight, 1);
flightInput.bindFireButton(btnFire);

function upsertRemoteJet(net: NetJetState): void {
  // Handle server-authoritative reset for one of our own jets (e.g. respawned at base)
  if (net.ownerId === mp.playerId) {
    const own = ownedJets.find((j) => j.id === net.id);
    if (own) {
      own.jet.lat = net.lat;
      own.jet.lng = net.lng;
      own.jet.headingDeg = net.headingDeg;
      own.jet.speedKmh = net.speedKmh;
      own.jet.flying = net.flying;
      own.jet.hp = net.hp;
      own.jet.maxHp = net.maxHp;
      own.jet.boostPhase = net.boostPhase;
      own.jet.boostTimerSec = net.boostTimerSec;
      own.jet.waypoint = net.waypoint;
      own.jet.trail = [];
      own.lastSentFlying = net.flying;
      if (own.id === mainJetId) {
        updateFlightControlsUI();
      }
    }
    return;
  }

  const existing = remoteJets.get(net.id);
  const now = performance.now();

  if (!existing) {
    const jet = createParkedJet(net.lat, net.lng, net.headingDeg);
    jet.flying = net.flying;
    jet.speedKmh = net.speedKmh;
    jet.hp = net.hp ?? 100;
    jet.maxHp = net.maxHp ?? 100;
    jet.boostPhase = net.boostPhase;
    jet.boostTimerSec = net.boostTimerSec;
    jet.waypoint = net.waypoint;
    if (jet.flying) {
      jet.trail = [{ lat: net.lat, lng: net.lng }];
    }
    remoteJets.set(net.id, {
      id: net.id,
      ownerId: net.ownerId,
      ownerCallsign: net.ownerCallsign,
      label: `${net.ownerCallsign} • ${net.label}`,
      jet,
      targetLat: net.lat,
      targetLng: net.lng,
      targetHeadingDeg: net.headingDeg,
      targetSpeedKmh: net.speedKmh,
      turnRateDegPerSec: net.turnRateDegPerSec,
      muzzleFlashSec: 0,
      hitFlashSec: 0,
      lastPacketMs: now,
    });
    return;
  }

  // If transitioning from parked to airborne, initialize trail cleanly
  if (!existing.jet.flying && net.flying) {
    existing.jet.trail = [{ lat: net.lat, lng: net.lng }];
  }
  existing.ownerCallsign = net.ownerCallsign;
  existing.label = `${net.ownerCallsign} • ${net.label}`;
  existing.jet.flying = net.flying;
  existing.jet.hp = net.hp ?? existing.jet.hp;
  existing.jet.maxHp = net.maxHp ?? existing.jet.maxHp;
  existing.jet.boostPhase = net.boostPhase;
  existing.jet.boostTimerSec = net.boostTimerSec;
  existing.jet.waypoint = net.waypoint;
  existing.targetLat = net.lat;
  existing.targetLng = net.lng;
  existing.targetHeadingDeg = net.headingDeg;
  existing.targetSpeedKmh = net.speedKmh;
  existing.turnRateDegPerSec = net.turnRateDegPerSec;
  existing.lastPacketMs = now;

  // Snap immediately if far away (e.g. initial teleport or base respawn), otherwise smooth-blend
  if (approxDistanceKm(existing.jet.lat, existing.jet.lng, net.lat, net.lng) > 2.5) {
    existing.jet.lat = net.lat;
    existing.jet.lng = net.lng;
    existing.jet.headingDeg = net.headingDeg;
    existing.jet.speedKmh = net.speedKmh;
    existing.jet.trail = existing.jet.flying ? [{ lat: net.lat, lng: net.lng }] : [];
  }
}

const mp = new MultiplayerClient({
  onWelcome: (msg) => {
    hudPilot.textContent = msg.callsign;
    remoteTerritories.clear();
    remoteJets.clear();
    for (const t of msg.territories) {
      remoteTerritories.set(t.ownerId, t);
    }
    for (const j of msg.jets) {
      upsertRemoteJet(j);
    }
    mapController.renderRemoteTerritories(Array.from(remoteTerritories.values()));
    updateOnlineBadge();
  },
  onPlayerJoined: (msg) => {
    remoteTerritories.set(msg.playerId, msg.territory);
    for (const j of msg.jets) {
      upsertRemoteJet(j);
    }
    mapController.renderRemoteTerritories(Array.from(remoteTerritories.values()));
    updateOnlineBadge();
  },
  onJetState: (jet) => {
    upsertRemoteJet(jet);
    updateOnlineBadge();
  },
  onShotFired: (shot) => {
    remoteBullets.push(createRemoteBullet(shot.lat, shot.lng, shot.headingDeg, shot.speedKmh));
    const rj = remoteJets.get(shot.jetId);
    if (rj) {
      rj.muzzleFlashSec = 0.06;
    }
  },
  onJetHit: (hit) => {
    hitEffects.push({
      lat: hit.hitLat,
      lng: hit.hitLng,
      damage: hit.damage,
      destroyed: hit.destroyed,
      ageSec: 0,
      durationSec: hit.destroyed ? 0.65 : 0.45,
    });

    if (hit.targetOwnerId === mp.playerId) {
      const own = ownedJets.find((j) => j.id === hit.jetId);
      if (own) {
        own.jet.hp = hit.hp;
        own.jet.maxHp = hit.maxHp;
        own.hitFlashSec = 0.2;
      }
      if (hit.destroyed) {
        showCombatToast(`💥 ${hit.targetLabel} SHOT DOWN BY ${hit.attackerCallsign} — RESPAWNED AT BASE`);
      }
    } else {
      const rj = remoteJets.get(hit.jetId);
      if (rj) {
        rj.jet.hp = hit.hp;
        rj.jet.maxHp = hit.maxHp;
        rj.hitFlashSec = 0.2;
      }
      if (hit.destroyed) {
        showCombatToast(`🎯 ${hit.attackerCallsign} SHOT DOWN ${hit.targetCallsign} • ${hit.targetLabel}!`);
      }
    }
  },
  onPlayerLeft: (playerId) => {
    remoteTerritories.delete(playerId);
    for (const [jetId, rj] of remoteJets) {
      if (rj.ownerId === playerId) {
        remoteJets.delete(jetId);
      }
    }
    mapController.renderRemoteTerritories(Array.from(remoteTerritories.values()));
    updateOnlineBadge();
  },
  onStatusChange: () => {
    updateOnlineBadge();
  },
});

interface RecenterAnimation {
  startLat: number;
  startLng: number;
  startZoom: number;
  endZoom: number;
  zoomDip: number;
  startBearing: number;
  elapsedSec: number;
  durationSec: number;
}

let cameraBearingDeg = 0;
let recenterAnim: RecenterAnimation | null = null;

function shortestLngDelta(fromLng: number, toLng: number): number {
  return ((((toLng - fromLng) % 360) + 540) % 360) - 180;
}

function approxDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLatKm = (lat2 - lat1) * 111.32;
  const avgLatRad = (((lat1 + lat2) * 0.5) * Math.PI) / 180;
  const dLngKm = shortestLngDelta(lng1, lng2) * 111.32 * Math.max(0.1, Math.cos(avgLatRad));
  return Math.hypot(dLatKm, dLngKm);
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function cardinalLabel(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(deg / 45) % 8];
}

function waypointKey(jet: JetState): string {
  if (!jet.waypoint) return '';
  return `${jet.waypoint.lat.toFixed(4)},${jet.waypoint.lng.toFixed(4)},${jet.waypoint.phase}`;
}

function serializeLocalJet(
  local: LocalJet,
  turnRateDegPerSec: number
): Omit<NetJetState, 'ownerId' | 'ownerCallsign'> {
  return {
    id: local.id,
    label: local.label,
    lat: local.jet.lat,
    lng: local.jet.lng,
    headingDeg: local.jet.headingDeg,
    speedKmh: local.jet.speedKmh,
    turnRateDegPerSec,
    flying: local.jet.flying,
    hp: local.jet.hp,
    maxHp: local.jet.maxHp,
    boostPhase: local.jet.boostPhase,
    boostTimerSec: local.jet.boostTimerSec,
    waypoint: local.jet.waypoint ? { ...local.jet.waypoint } : null,
    timestampMs: Date.now(),
  };
}

function sendLocalJetSnapshot(local: LocalJet, turnAxis: -1 | 0 | 1): void {
  const rate =
    local.jet.boostPhase === 'boosting'
      ? BOOST_TURN_RATE_DEG_PER_SEC
      : local.jet.boostPhase === 'cooldown'
        ? COOLDOWN_TURN_RATE_DEG_PER_SEC
        : CRUISE_TURN_RATE_DEG_PER_SEC;
  const turnRate = local.jet.flying ? turnAxis * rate : 0;
  mp.sendJetUpdate(serializeLocalJet(local, turnRate));
  local.lastSentMs = performance.now();
  local.lastSentTurnAxis = turnAxis;
  local.lastSentFlying = local.jet.flying;
  local.lastSentBoostPhase = local.jet.boostPhase;
  local.lastSentWaypointKey = waypointKey(local.jet);
}

function updateOrientationButton(): void {
  const mode = mapController.getMode();
  if (mode === 'nose-up') {
    orientationLabel.textContent = 'Nose-Up';
    btnOrientation.classList.remove('north-up');
  } else {
    orientationLabel.textContent = 'North-Up';
    btnOrientation.classList.add('north-up');
  }
}

function updateFlightControlsUI(): void {
  const main = getMainLocalJet();
  if (!main) {
    btnTakeoff.classList.add('hidden');
    steerRow.classList.add('hidden');
    btnAddWingman.classList.add('hidden');
    return;
  }
  btnAddWingman.classList.remove('hidden');
  btnAddWingman.disabled = ownedJets.length >= 4;
  btnAddWingman.textContent = ownedJets.length >= 4 ? 'Fleet Full (4)' : `＋ Add Wingman (${ownedJets.length}/4)`;

  if (main.jet.flying) {
    btnTakeoff.classList.add('hidden');
    steerRow.classList.remove('hidden');
  } else {
    btnTakeoff.classList.remove('hidden');
    steerRow.classList.add('hidden');
  }
}

function recenterOnJet(preferredZoom?: number): void {
  const main = getMainLocalJet();
  if (!main) return;
  const jet = main.jet;
  const center = mapController.getCenter();
  const startZoom = mapController.getZoom();
  const startBearing = mapController.getBearing();
  const distKm = approxDistanceKm(center.lat, center.lng, jet.lat, jet.lng);

  if (mapController.isFollowing() && distKm < 0.05 && preferredZoom === undefined) {
    recenterAnim = null;
    return;
  }

  const endZoom = preferredZoom ?? (startZoom < 11.5 ? 12.8 : startZoom);
  const rawDip = Math.min(2.8, Math.max(1.2, Math.log2(distKm + 2) * 0.45));
  const minPeakZoom = 4.0;
  const midZoom = (startZoom + endZoom) * 0.5;
  const zoomDip = distKm < 0.2 ? 0 : Math.max(0.8, Math.min(rawDip, midZoom - minPeakZoom));
  const durationSec = Math.min(1.1, Math.max(0.55, 0.55 + Math.log10(distKm + 1) * 0.18));

  recenterAnim = {
    startLat: center.lat,
    startLng: center.lng,
    startZoom,
    endZoom,
    zoomDip,
    startBearing,
    elapsedSec: 0,
    durationSec,
  };

  cameraBearingDeg = startBearing;
  mapController.setFollowing(true);
}

/**
 * If another connected player already owns a base right at (lat, lng),
 * offset our base ~6.5 km away so both territories sit cleanly side-by-side.
 */
function pickNonOverlappingBaseCoords(lat: number, lng: number): { lat: number; lng: number } {
  const existing = Array.from(remoteTerritories.values());
  const isClear = (cLat: number, cLng: number): boolean =>
    existing.every((t) => approxDistanceKm(cLat, cLng, t.centerLat, t.centerLng) >= 6.0);

  if (isClear(lat, lng)) return { lat, lng };

  const bearings = [90, 45, 135, 270, 0, 180, 315, 225];
  for (const distKm of [6.5, 11.5]) {
    for (const deg of bearings) {
      const candidate = advanceCoords(lat, lng, deg, distKm * 1000);
      if (isClear(candidate.lat, candidate.lng)) {
        return candidate;
      }
    }
  }
  return advanceCoords(lat, lng, 90, 7000);
}

function createOwnedJetAt(lat: number, lng: number, headingDeg = 0): LocalJet {
  const num = nextLocalJetNum++;
  const ownerPrefix = mp.playerId || `local-${Math.floor(Math.random() * 1000)}`;
  const local: LocalJet = {
    id: `${ownerPrefix}-j${num}`,
    label: `J${num}`,
    jet: createParkedJet(lat, lng, headingDeg),
    gun: createGunState(),
    hitFlashSec: 0,
    lastSentMs: 0,
    lastSentTurnAxis: 0,
    lastSentFlying: false,
    lastSentBoostPhase: 'ready',
    lastSentWaypointKey: '',
  };
  ownedJets.push(local);
  return local;
}

async function establishHomeBase(lat: number, lng: number, label: string): Promise<void> {
  gpsStatus.textContent = 'Mapping natural borders from roads & rivers…';
  btnUseGps.disabled = true;

  const baseCoords = pickNonOverlappingBaseCoords(lat, lng);

  // Move map to the chosen geo-marker at zoom 11.8 so surrounding roads/rivers/coastlines load
  mapController.setFollowing(false);
  mapController.jumpToLocation(baseCoords.lng, baseCoords.lat, 11.8, 0);
  await mapController.waitUntilIdle(1800);

  // Carve map-snapped territory (~24–26 km², hard cap <= 30.5 km²)
  homeTerritory = buildMapSnappedTerritory(
    mapController.getMapInstance(),
    baseCoords.lat,
    baseCoords.lng,
    label
  );
  mapController.renderTerritory(homeTerritory);

  // Park primary jet inside the home territory
  ownedJets.length = 0;
  nextLocalJetNum = 1;
  const firstJet = createOwnedJetAt(homeTerritory.centerLat, homeTerritory.centerLng, 0);
  mainJetId = firstJet.id;
  cameraBearingDeg = 0;
  mapController.setFollowing(true);

  // Announce our territory & jet to all connected tabs
  mp.sendJoin(
    mp.callsign,
    {
      name: homeTerritory.name,
      centerLat: homeTerritory.centerLat,
      centerLng: homeTerritory.centerLng,
      areaKm2: homeTerritory.areaKm2,
      ring: homeTerritory.ring,
    },
    [serializeLocalJet(firstJet, 0)]
  );

  spawnModal.classList.add('hidden');
  hudPilot.textContent = mp.callsign;
  hudBase.textContent = `${homeTerritory.name} (${homeTerritory.areaKm2.toFixed(1)} km²)`;
  updateFlightControlsUI();
  updateOnlineBadge();
}

function handleAddWingman(): void {
  if (!homeTerritory || ownedJets.length >= 4) return;
  const idx = ownedJets.length;
  // Offset parked wingman ~0.8 km from base center so it is easy to click separately
  const offset = advanceCoords(
    homeTerritory.centerLat,
    homeTerritory.centerLng,
    idx * 95 + 35,
    800
  );
  const wingman = createOwnedJetAt(offset.lat, offset.lng, 0);
  sendLocalJetSnapshot(wingman, 0);
  updateFlightControlsUI();
}

function selectMainJet(local: LocalJet): void {
  mainJetId = local.id;
  updateFlightControlsUI();
  if (mapController.isFollowing()) {
    recenterOnJet();
  }
}

function handleTakeOff(): void {
  const main = getMainLocalJet();
  if (!main || main.jet.flying) return;
  takeOffJet(main.jet);
  sendLocalJetSnapshot(main, 0);
  updateFlightControlsUI();
  recenterOnJet(12.8);
}

function handleBoost(): void {
  const main = getMainLocalJet();
  if (!main || !main.jet.flying) return;
  if (activateBoost(main.jet)) {
    sendLocalJetSnapshot(main, flightInput.getTurnAxis());
  }
}

function updateFireButton(main: LocalJet): void {
  if (!main.jet.flying) return;
  if (main.gun.ammo === 0) {
    btnFire.textContent = `⏳ REFILL ${Math.ceil(main.gun.refillTimerSec)}s`;
    btnFire.classList.add('empty');
  } else {
    btnFire.textContent = `🔫 FIRE (F) ${main.gun.ammo}`;
    btnFire.classList.remove('empty');
  }
}

function updateBoostButton(main: LocalJet): void {
  if (!main.jet.flying) return;
  if (main.jet.boostPhase === 'boosting') {
    btnBoost.textContent = `⚡ BOOST ${main.jet.boostTimerSec.toFixed(1)}s`;
    btnBoost.className = 'boost-btn boosting';
    btnBoost.disabled = true;
  } else if (main.jet.boostPhase === 'cooldown') {
    btnBoost.textContent = `⏳ COOLING ${main.jet.boostTimerSec.toFixed(1)}s`;
    btnBoost.className = 'boost-btn cooldown';
    btnBoost.disabled = true;
  } else {
    btnBoost.textContent = '⚡ BOOST (Space)';
    btnBoost.className = 'boost-btn ready';
    btnBoost.disabled = false;
  }
}

// Populate fallback region buttons
for (const region of FALLBACK_REGIONS) {
  const btn = document.createElement('button');
  btn.className = 'region-btn';
  btn.textContent = region.name;
  btn.dataset.regionId = region.id;
  btn.addEventListener('click', () => {
    void establishHomeBase(region.lat, region.lng, region.name);
  });
  regionGrid.appendChild(btn);
}

btnUseGps.addEventListener('click', () => {
  if (!navigator.geolocation) {
    gpsStatus.textContent = 'Geolocation is not supported — pick a region below.';
    return;
  }
  btnUseGps.disabled = true;
  gpsStatus.textContent = 'Requesting your location…';
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      void establishHomeBase(pos.coords.latitude, pos.coords.longitude, 'My Location');
    },
    () => {
      btnUseGps.disabled = false;
      gpsStatus.textContent = 'Location access blocked — pick a region below.';
    },
    { enableHighAccuracy: false, timeout: 6000 }
  );
});

updateCenterButton(true);
updateOrientationButton();
updateFlightControlsUI();

btnTakeoff.addEventListener('click', () => {
  handleTakeOff();
  btnTakeoff.blur();
});

btnBoost.addEventListener('click', () => {
  handleBoost();
  btnBoost.blur();
});

btnAddWingman.addEventListener('click', () => {
  handleAddWingman();
  btnAddWingman.blur();
});

btnCenterJet.addEventListener('click', () => {
  recenterOnJet();
  (btnCenterJet as HTMLButtonElement).blur();
});

btnOrientation.addEventListener('click', () => {
  mapController.toggleMode();
  updateOrientationButton();
  (btnOrientation as HTMLButtonElement).blur();
});

btnZoomIn.addEventListener('click', () => {
  mapController.zoomBy(0.8);
  (btnZoomIn as HTMLButtonElement).blur();
});

btnZoomOut.addEventListener('click', () => {
  mapController.zoomBy(-0.8);
  (btnZoomOut as HTMLButtonElement).blur();
});

// Fleet click controls:
// - Single-click another owned jet -> switches it to your main aircraft
// - Double-click any owned jet (or single-click your already-main jet) -> live cursor line to lock destination & 5 km orbit
const mapCanvas = mapController.getCanvas();

function findOwnedJetAtScreen(x: number, y: number): LocalJet | null {
  let closest: LocalJet | null = null;
  let bestDist = 34;
  for (const local of ownedJets) {
    const p = mapController.project(local.jet.lng, local.jet.lat);
    const d = Math.hypot(x - p.x, y - p.y);
    if (d <= bestDist) {
      bestDist = d;
      closest = local;
    }
  }
  return closest;
}

function updateCanvasCursor(x: number, y: number): void {
  if (ownedJets.length === 0) {
    mapCanvas.style.cursor = '';
    return;
  }
  if (targetingJetId) {
    mapCanvas.style.cursor = 'crosshair';
    return;
  }
  mapCanvas.style.cursor = findOwnedJetAtScreen(x, y) ? 'pointer' : '';
}

mapCanvas.addEventListener('pointermove', (e) => {
  const rect = mapCanvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  cursorScreen = { x, y };
  cursorWorld = mapController.unproject(x, y);
  updateCanvasCursor(x, y);
});

mapCanvas.addEventListener('pointerleave', () => {
  cursorScreen = null;
  cursorWorld = null;
});

mapCanvas.addEventListener('pointerdown', (e) => {
  if (e.button === 0) {
    pointerDownPos = { x: e.clientX, y: e.clientY };
  } else if (e.button === 2 && targetingJetId) {
    targetingJetId = null;
    mapCanvas.style.cursor = '';
  }
});

// Prevent MapLibre double-click zoom when double-clicking on one of your own aircraft
mapCanvas.addEventListener(
  'dblclick',
  (e) => {
    const rect = mapCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = findOwnedJetAtScreen(x, y);
    if (hit) {
      e.preventDefault();
      e.stopPropagation();
      targetingJetId = hit.id;
      cursorScreen = { x, y };
      cursorWorld = mapController.unproject(x, y);
      updateCanvasCursor(x, y);
    }
  },
  true
);

mapCanvas.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || !pointerDownPos || ownedJets.length === 0) {
    pointerDownPos = null;
    return;
  }
  const dragDist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  pointerDownPos = null;

  // Ignore drags so panning the map never accidentally locks a destination
  if (dragDist >= 6) return;

  const rect = mapCanvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  const hit = findOwnedJetAtScreen(x, y);

  if (hit) {
    const now = performance.now();
    const isDoubleClick = lastJetClickId === hit.id && now - lastJetClickMs < 360;
    lastJetClickId = hit.id;
    lastJetClickMs = now;

    if (isDoubleClick) {
      // Double-click any owned jet -> open destination-lock targeting line for that jet
      targetingJetId = hit.id;
      cursorScreen = { x, y };
      cursorWorld = mapController.unproject(x, y);
    } else if (hit.id !== mainJetId) {
      // Single-click another owned jet -> make it your main aircraft
      targetingJetId = null;
      selectMainJet(hit);
    } else {
      // Single-click your already-main jet -> toggle destination-lock targeting line
      targetingJetId = targetingJetId === hit.id ? null : hit.id;
      if (targetingJetId) {
        cursorScreen = { x, y };
        cursorWorld = mapController.unproject(x, y);
      }
    }
    updateCanvasCursor(x, y);
    return;
  }

  if (targetingJetId) {
    const targetLocal = ownedJets.find((j) => j.id === targetingJetId);
    if (targetLocal) {
      const dest = mapController.unproject(x, y);
      const wasParked = !targetLocal.jet.flying;
      setJetWaypoint(targetLocal.jet, dest.lat, dest.lng, 5);
      sendLocalJetSnapshot(targetLocal, 0);
      if (wasParked && targetLocal.id === mainJetId) {
        updateFlightControlsUI();
      }
    }
    targetingJetId = null;
    updateCanvasCursor(x, y);
  }
});

window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;

  const key = e.key.toLowerCase();
  const main = getMainLocalJet();
  if (key === 'escape' && targetingJetId) {
    targetingJetId = null;
    mapCanvas.style.cursor = '';
  } else if (key === ' ' && !e.repeat && main) {
    e.preventDefault();
    if (!main.jet.flying) {
      handleTakeOff();
    } else {
      handleBoost();
    }
  } else if (key === 'c' && !e.repeat) {
    recenterOnJet();
  } else if (key === 'v' && !e.repeat) {
    mapController.toggleMode();
    updateOrientationButton();
  } else if (key === '+' || key === '=') {
    mapController.zoomBy(0.5);
  } else if (key === '-') {
    mapController.zoomBy(-0.5);
  }
});

function stepRemoteJets(dt: number): void {
  for (const rj of remoteJets.values()) {
    rj.muzzleFlashSec = Math.max(0, rj.muzzleFlashSec - dt);
    rj.hitFlashSec = Math.max(0, rj.hitFlashSec - dt);

    const jet = rj.jet;
    if (!jet.flying) {
      jet.lat = rj.targetLat;
      jet.lng = rj.targetLng;
      jet.headingDeg = rj.targetHeadingDeg;
      jet.speedKmh = 0;
      jet.bankDeg = 0;
      continue;
    }

    // Advance the dead-reckoned target forward using its latest speed & turn rate
    if (rj.turnRateDegPerSec !== 0) {
      rj.targetHeadingDeg = wrapHeadingDeg(rj.targetHeadingDeg + rj.turnRateDegPerSec * dt);
    }
    const targetStepMeters = ((rj.targetSpeedKmh * 1000) / 3600) * dt;
    const nextTarget = advanceCoords(
      rj.targetLat,
      rj.targetLng,
      rj.targetHeadingDeg,
      targetStepMeters
    );
    rj.targetLat = nextTarget.lat;
    rj.targetLng = nextTarget.lng;

    // Smoothly blend rendered remote jet toward dead-reckoned target
    const blend = 1 - Math.exp(-10 * dt);
    const headingDelta = shortestAngleDeltaDeg(jet.headingDeg, rj.targetHeadingDeg);
    jet.headingDeg = wrapHeadingDeg(jet.headingDeg + headingDelta * blend);
    jet.speedKmh += (rj.targetSpeedKmh - jet.speedKmh) * blend;

    const targetBank = Math.max(-24, Math.min(24, (rj.turnRateDegPerSec / 75) * 24));
    jet.bankDeg += (targetBank - jet.bankDeg) * (1 - Math.exp(-12 * dt));

    jet.lat += (rj.targetLat - jet.lat) * blend;
    let lngDiff = shortestLngDelta(jet.lng, rj.targetLng);
    jet.lng += lngDiff * blend;
    if (jet.lng > 180) jet.lng -= 360;
    if (jet.lng < -180) jet.lng += 360;

    jet.trail.push({ lat: jet.lat, lng: jet.lng });
    if (jet.trail.length > 90) {
      jet.trail.shift();
    }
  }
}

let lastFrameMs = performance.now();

function frame(nowMs: number): void {
  const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
  lastFrameMs = nowMs;

  // 1. Step all local owned jets (main responds to manual controls; others follow waypoints)
  const turnAxis = flightInput.getTurnAxis();
  const firing = flightInput.isFiring();
  const allBullets: Bullet[] = [];

  for (const local of ownedJets) {
    local.hitFlashSec = Math.max(0, local.hitFlashSec - dt);
    const isMain = local.id === mainJetId;
    const localTurn: -1 | 0 | 1 = isMain ? turnAxis : 0;
    stepJet(local.jet, localTurn, dt);

    const firedBullet = stepGun(local.gun, local.jet, isMain && firing, dt);
    if (firedBullet) {
      mp.sendShotFired({
        jetId: local.id,
        lat: firedBullet.lat,
        lng: firedBullet.lng,
        headingDeg: firedBullet.headingDeg,
        speedKmh: firedBullet.speedKmh,
        timestampMs: Date.now(),
      });
    }
    for (const b of local.gun.bullets) {
      allBullets.push(b);
    }

    // Event-driven + 5 Hz kinematic sync while airborne
    const wpKey = waypointKey(local.jet);
    const stateChanged =
      localTurn !== local.lastSentTurnAxis ||
      local.jet.flying !== local.lastSentFlying ||
      local.jet.boostPhase !== local.lastSentBoostPhase ||
      wpKey !== local.lastSentWaypointKey;
    const heartbeatDue = local.jet.flying && nowMs - local.lastSentMs >= 200;

    if (stateChanged || heartbeatDue) {
      sendLocalJetSnapshot(local, localTurn);
    }
  }

  // 2. Step remote jets, remote bullets, and hit effects
  stepRemoteJets(dt);
  stepBullets(remoteBullets, dt);
  for (const b of remoteBullets) {
    allBullets.push(b);
  }
  for (let i = hitEffects.length - 1; i >= 0; i--) {
    hitEffects[i].ageSec += dt;
    if (hitEffects[i].ageSec >= hitEffects[i].durationSec) {
      hitEffects.splice(i, 1);
    }
  }

  const main = getMainLocalJet();
  if (main) {
    const jet = main.jet;

    // 3. Camera follows main jet when locked; stays free when exploring map
    if (mapController.isFollowing()) {
      const targetBearing = mapController.getMode() === 'nose-up' ? jet.headingDeg : 0;

      if (recenterAnim) {
        recenterAnim.elapsedSec += dt;
        const u = Math.min(1, recenterAnim.elapsedSec / recenterAnim.durationSec);
        const e = easeInOutCubic(u);

        const camLat = recenterAnim.startLat + (jet.lat - recenterAnim.startLat) * e;
        let camLng = recenterAnim.startLng + shortestLngDelta(recenterAnim.startLng, jet.lng) * e;
        if (camLng > 180) camLng -= 360;
        if (camLng < -180) camLng += 360;

        const baseZoom = recenterAnim.startZoom + (recenterAnim.endZoom - recenterAnim.startZoom) * e;
        const camZoom = Math.max(3, baseZoom - recenterAnim.zoomDip * Math.sin(Math.PI * u));

        cameraBearingDeg = wrapHeadingDeg(
          recenterAnim.startBearing + shortestAngleDeltaDeg(recenterAnim.startBearing, targetBearing) * e
        );

        mapController.setFlightCamera(camLng, camLat, cameraBearingDeg, camZoom);

        if (u >= 1) {
          recenterAnim = null;
        }
      } else if (jet.flying) {
        const bearingDelta = shortestAngleDeltaDeg(cameraBearingDeg, targetBearing);
        const bearingBlend = 1 - Math.exp(-12 * dt);
        cameraBearingDeg = wrapHeadingDeg(cameraBearingDeg + bearingDelta * bearingBlend);
        mapController.setFlightCamera(jet.lng, jet.lat, cameraBearingDeg);
      } else {
        cameraBearingDeg = mapController.getBearing();
      }
    } else {
      recenterAnim = null;
      cameraBearingDeg = mapController.getBearing();
    }

    // 4. Update telemetry HUD for main jet
    hudJet.textContent = `${main.label} (${ownedJets.length})`;
    hudHp.textContent = `${Math.round(jet.hp)}/${jet.maxHp}`;
    const hpRatio = jet.maxHp > 0 ? jet.hp / jet.maxHp : 0;
    hudHp.className = hpRatio > 0.6 ? 'hp-good' : hpRatio > 0.3 ? 'hp-warn' : 'hp-low';
    const hdgRounded = Math.round(jet.headingDeg) % 360;
    if (targetingJetId) {
      const tJet = ownedJets.find((j) => j.id === targetingJetId);
      hudState.textContent = tJet ? `LOCKING ${tJet.label}` : 'SELECTING';
    } else if (!jet.flying) {
      hudState.textContent = 'PARKED';
    } else if (jet.boostPhase === 'boosting') {
      hudState.textContent = `BOOST ${Math.ceil(jet.boostTimerSec)}s`;
    } else if (jet.boostPhase === 'cooldown') {
      hudState.textContent = `COOLING ${Math.ceil(jet.boostTimerSec)}s`;
    } else if (jet.waypoint?.phase === 'orbiting') {
      hudState.textContent = 'ORBITING';
    } else if (jet.waypoint?.phase === 'enroute') {
      hudState.textContent = 'AUTOPILOT';
    } else {
      hudState.textContent = 'AIRBORNE';
    }
    hudSpeed.textContent = `${Math.round(jet.speedKmh)} km/h`;
    hudHeading.textContent = `${hdgRounded}° ${cardinalLabel(hdgRounded)}`;
    hudAmmo.textContent =
      main.gun.ammo < main.gun.maxAmmo
        ? `${main.gun.ammo}/${main.gun.maxAmmo} (+10 in ${Math.ceil(main.gun.refillTimerSec)}s)`
        : `${main.gun.ammo}/${main.gun.maxAmmo}`;
    compassArrow.style.transform = `rotate(${-cameraBearingDeg}deg)`;
    updateFireButton(main);
    updateBoostButton(main);
  } else {
    cameraBearingDeg = mapController.getBearing();
  }

  // 5. Render all owned + remote jets, waypoints, targeting line, and bullets
  if (targetingJetId && cursorScreen) {
    cursorWorld = mapController.unproject(cursorScreen.x, cursorScreen.y);
  }

  const renderItems: RenderJetItem[] = [];
  for (const local of ownedJets) {
    renderItems.push({
      id: local.id,
      label: `${mp.callsign} • ${local.label}`,
      jet: local.jet,
      isOwned: true,
      isMain: local.id === mainJetId,
      muzzleFlashSec: local.gun.muzzleFlashSec,
      hitFlashSec: local.hitFlashSec,
    });
  }
  for (const rj of remoteJets.values()) {
    renderItems.push({
      id: rj.id,
      label: rj.label,
      jet: rj.jet,
      isOwned: false,
      isMain: false,
      muzzleFlashSec: rj.muzzleFlashSec,
      hitFlashSec: rj.hitFlashSec,
    });
  }

  overlay.render(
    renderItems,
    cameraBearingDeg,
    (lng, lat) => mapController.project(lng, lat),
    {
      selectedJetId: targetingJetId,
      cursorScreen,
      cursorWorld,
    },
    allBullets,
    hitEffects
  );

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);

// Read-only debug hook for automated checks
(window as unknown as Record<string, unknown>).__globejetState = {
  getState: () => {
    const main = getMainLocalJet();
    return {
      connected: mp.isConnected(),
      playerId: mp.playerId,
      callsign: mp.callsign,
      mainJetId,
      targetingJetId,
      ownedJetsCount: ownedJets.length,
      remoteJetsCount: remoteJets.size,
      remoteTerritoriesCount: remoteTerritories.size,
      jet: main?.jet ?? null,
      mode: mapController.getMode(),
      following: mapController.isFollowing(),
      gun: main
        ? {
            ammo: main.gun.ammo,
            maxAmmo: main.gun.maxAmmo,
            activeBullets: main.gun.bullets.length,
            remoteBullets: remoteBullets.length,
          }
        : null,
    };
  },
};
