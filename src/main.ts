import './style.css';
import { TerrainMapController } from './mapController';
import {
  activateBoost,
  createParkedJet,
  JetState,
  setJetWaypoint,
  shortestAngleDeltaDeg,
  stepJet,
  takeOffJet,
  wrapHeadingDeg,
} from './flightModel';
import { FlightInput } from './flightInput';
import { FlightCanvasOverlay, ScreenPoint } from './flightCanvas';
import {
  buildMapSnappedTerritory,
  FALLBACK_REGIONS,
  TerritoryRegion,
} from './territoryRegion';
import { createGunState, stepGun } from './weapons';

const spawnModal = document.getElementById('spawn-modal')!;
const btnUseGps = document.getElementById('btn-use-gps') as HTMLButtonElement;
const gpsStatus = document.getElementById('gps-status')!;
const regionGrid = document.getElementById('region-grid')!;

const hudState = document.getElementById('hud-state')!;
const hudBase = document.getElementById('hud-base')!;
const hudArea = document.getElementById('hud-area')!;
const hudSpeed = document.getElementById('hud-speed')!;
const hudHeading = document.getElementById('hud-heading')!;
const hudAmmo = document.getElementById('hud-ammo')!;

const btnCenterJet = document.getElementById('btn-center-jet')!;
const centerLabel = document.getElementById('center-label')!;
const btnOrientation = document.getElementById('btn-orientation')!;
const orientationLabel = document.getElementById('orientation-label')!;
const compassArrow = document.getElementById('compass-arrow')!;
const btnZoomIn = document.getElementById('btn-zoom-in')!;
const btnZoomOut = document.getElementById('btn-zoom-out')!;

const btnTakeoff = document.getElementById('btn-takeoff') as HTMLButtonElement;
const steerRow = document.getElementById('steer-row')!;
const btnBankLeft = document.getElementById('btn-bank-left')!;
const btnFire = document.getElementById('btn-fire') as HTMLButtonElement;
const btnBoost = document.getElementById('btn-boost') as HTMLButtonElement;
const btnBankRight = document.getElementById('btn-bank-right')!;

let jet: JetState | null = null;
const gun = createGunState();
let homeTerritory: TerritoryRegion | null = null;
let jetSelected = false;
let cursorScreen: ScreenPoint | null = null;
let cursorWorld: { lat: number; lng: number } | null = null;
let pointerDownPos: ScreenPoint | null = null;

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
  if (!jet) {
    btnTakeoff.classList.add('hidden');
    steerRow.classList.add('hidden');
    return;
  }
  if (jet.flying) {
    btnTakeoff.classList.add('hidden');
    steerRow.classList.remove('hidden');
  } else {
    btnTakeoff.classList.remove('hidden');
    steerRow.classList.add('hidden');
  }
}

function recenterOnJet(preferredZoom?: number): void {
  if (!jet) return;
  const center = mapController.getCenter();
  const startZoom = mapController.getZoom();
  const startBearing = mapController.getBearing();
  const distKm = approxDistanceKm(center.lat, center.lng, jet.lat, jet.lng);

  if (mapController.isFollowing() && distKm < 0.05 && preferredZoom === undefined) {
    recenterAnim = null;
    return;
  }

  const endZoom = preferredZoom ?? (startZoom < 11.5 ? 13.0 : startZoom);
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

async function establishHomeBase(lat: number, lng: number, label: string): Promise<void> {
  gpsStatus.textContent = 'Mapping natural borders from roads & rivers…';
  btnUseGps.disabled = true;

  // Move map to the chosen geo-marker at zoom 11.8 so surrounding roads/rivers/coastlines load
  mapController.setFollowing(false);
  mapController.jumpToLocation(lng, lat, 11.8, 0);
  await mapController.waitUntilIdle(1800);

  // Carve map-snapped territory (~24–26 km², hard cap <= 30.5 km²)
  homeTerritory = buildMapSnappedTerritory(mapController.getMapInstance(), lat, lng, label);
  mapController.renderTerritory(homeTerritory);

  // Park jet inside the home territory
  jet = createParkedJet(homeTerritory.centerLat, homeTerritory.centerLng, 0);
  cameraBearingDeg = 0;
  mapController.setFollowing(true);

  spawnModal.classList.add('hidden');
  hudBase.textContent = homeTerritory.name;
  hudArea.textContent = `${homeTerritory.areaKm2.toFixed(1)} km²`;
  updateFlightControlsUI();
}

function handleTakeOff(): void {
  if (!jet || jet.flying) return;
  takeOffJet(jet);
  updateFlightControlsUI();
  recenterOnJet(13.2);
}

function handleBoost(): void {
  if (!jet || !jet.flying) return;
  activateBoost(jet);
}

function updateFireButton(): void {
  if (!jet || !jet.flying) return;
  if (gun.ammo === 0) {
    btnFire.textContent = `⏳ REFILL ${Math.ceil(gun.refillTimerSec)}s`;
    btnFire.classList.add('empty');
  } else {
    btnFire.textContent = `🔫 FIRE (F) ${gun.ammo}`;
    btnFire.classList.remove('empty');
  }
}

function updateBoostButton(): void {
  if (!jet || !jet.flying) return;
  if (jet.boostPhase === 'boosting') {
    btnBoost.textContent = `⚡ BOOST ${jet.boostTimerSec.toFixed(1)}s`;
    btnBoost.className = 'boost-btn boosting';
    btnBoost.disabled = true;
  } else if (jet.boostPhase === 'cooldown') {
    btnBoost.textContent = `⏳ COOLING ${jet.boostTimerSec.toFixed(1)}s`;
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

// Click aircraft to select -> live line to cursor -> click anywhere on map to lock destination
const mapCanvas = mapController.getCanvas();

function updateCanvasCursor(x: number, y: number): void {
  if (!jet) {
    mapCanvas.style.cursor = '';
    return;
  }
  if (jetSelected) {
    mapCanvas.style.cursor = 'crosshair';
    return;
  }
  const jetPos = mapController.project(jet.lng, jet.lat);
  const hitDist = Math.hypot(x - jetPos.x, y - jetPos.y);
  mapCanvas.style.cursor = hitDist <= 32 ? 'pointer' : '';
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
  } else if (e.button === 2 && jetSelected) {
    jetSelected = false;
    mapCanvas.style.cursor = '';
  }
});

mapCanvas.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || !pointerDownPos || !jet) {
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
  const jetPos = mapController.project(jet.lng, jet.lat);
  const hitJet = Math.hypot(x - jetPos.x, y - jetPos.y) <= 32;

  if (hitJet) {
    jetSelected = !jetSelected;
    if (jetSelected) {
      cursorScreen = { x, y };
      cursorWorld = mapController.unproject(x, y);
    }
    updateCanvasCursor(x, y);
    return;
  }

  if (jetSelected) {
    const dest = mapController.unproject(x, y);
    const wasParked = !jet.flying;
    setJetWaypoint(jet, dest.lat, dest.lng, 5);
    jetSelected = false;
    if (wasParked) {
      updateFlightControlsUI();
    }
    updateCanvasCursor(x, y);
  }
});

window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;

  const key = e.key.toLowerCase();
  if (key === 'escape' && jetSelected) {
    jetSelected = false;
    mapCanvas.style.cursor = '';
  } else if (key === ' ' && !e.repeat && jet) {
    e.preventDefault();
    if (!jet.flying) {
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

let lastFrameMs = performance.now();

function frame(nowMs: number): void {
  const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
  lastFrameMs = nowMs;

  if (jet) {
    // 1. Step jet physics and guns
    const turnAxis = flightInput.getTurnAxis();
    stepJet(jet, turnAxis, dt);
    stepGun(gun, jet, flightInput.isFiring(), dt);

    // 2. Camera follows jet when locked; stays free when exploring map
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

    // 3. Render jet and targeting/waypoint overlays on canvas
    if (jetSelected && cursorScreen) {
      cursorWorld = mapController.unproject(cursorScreen.x, cursorScreen.y);
    }
    overlay.render(
      jet,
      cameraBearingDeg,
      (lng, lat) => mapController.project(lng, lat),
      {
        selected: jetSelected,
        cursorScreen,
        cursorWorld,
      },
      gun.bullets,
      gun.muzzleFlashSec
    );

    // 4. Update telemetry HUD
    const hdgRounded = Math.round(jet.headingDeg) % 360;
    if (!jet.flying) {
      hudState.textContent = jetSelected ? 'SELECTED' : 'PARKED';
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
      gun.ammo < gun.maxAmmo
        ? `${gun.ammo}/${gun.maxAmmo} (+10 in ${Math.ceil(gun.refillTimerSec)}s)`
        : `${gun.ammo}/${gun.maxAmmo}`;
    compassArrow.style.transform = `rotate(${-cameraBearingDeg}deg)`;
    updateFireButton();
    updateBoostButton();
  }

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);

// Read-only debug hook for automated checks
(window as unknown as Record<string, unknown>).__globejetState = {
  getState: () => ({
    jet,
    homeTerritory: homeTerritory
      ? {
          name: homeTerritory.name,
          areaKm2: homeTerritory.areaKm2,
          snappedPoints: homeTerritory.snappedPoints,
          totalPoints: homeTerritory.totalPoints,
        }
      : null,
    mode: mapController.getMode(),
    following: mapController.isFollowing(),
    selected: jetSelected,
    gun: {
      ammo: gun.ammo,
      maxAmmo: gun.maxAmmo,
      activeBullets: gun.bullets.length,
      refillTimerSec: gun.refillTimerSec,
    },
  }),
};
