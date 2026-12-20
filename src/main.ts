import './style.css';
import { TerrainMapController } from './mapController';
import { createInitialJet, shortestAngleDeltaDeg, stepJet, wrapHeadingDeg } from './flightModel';
import { FlightInput } from './flightInput';
import { FlightCanvasOverlay } from './flightCanvas';

const jet = createInitialJet(37.7749, -122.4194, 0);

const hudSpeed = document.getElementById('hud-speed')!;
const hudHeading = document.getElementById('hud-heading')!;
const hudLat = document.getElementById('hud-lat')!;
const hudLng = document.getElementById('hud-lng')!;
const hudZoom = document.getElementById('hud-zoom')!;
const btnCenterJet = document.getElementById('btn-center-jet')!;
const centerLabel = document.getElementById('center-label')!;
const btnOrientation = document.getElementById('btn-orientation')!;
const orientationLabel = document.getElementById('orientation-label')!;
const compassArrow = document.getElementById('compass-arrow')!;
const btnZoomIn = document.getElementById('btn-zoom-in')!;
const btnZoomOut = document.getElementById('btn-zoom-out')!;
const btnBankLeft = document.getElementById('btn-bank-left')!;
const btnBankRight = document.getElementById('btn-bank-right')!;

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
  [jet.lng, jet.lat],
  13.2,
  (following) => updateCenterButton(following)
);
const flightInput = new FlightInput();
const overlay = new FlightCanvasOverlay(document.getElementById('flight-canvas') as HTMLCanvasElement);

flightInput.bindSteerButton(btnBankLeft, -1);
flightInput.bindSteerButton(btnBankRight, 1);

let cameraBearingDeg = jet.headingDeg;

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

function recenterOnJet(): void {
  cameraBearingDeg = mapController.getBearing();
  mapController.setFollowing(true);
}

updateCenterButton(true);
updateOrientationButton();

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

window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;

  const key = e.key.toLowerCase();
  if (key === 'c' && !e.repeat) {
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

  // 1. Step jet physics
  const turnAxis = flightInput.getTurnAxis();
  stepJet(jet, turnAxis, dt);

  // 2. Camera follows jet when locked; stays free when user pans/explores map
  if (mapController.isFollowing()) {
    const targetBearing = mapController.getMode() === 'nose-up' ? jet.headingDeg : 0;
    const bearingDelta = shortestAngleDeltaDeg(cameraBearingDeg, targetBearing);
    const bearingBlend = 1 - Math.exp(-12 * dt);
    cameraBearingDeg = wrapHeadingDeg(cameraBearingDeg + bearingDelta * bearingBlend);
    mapController.setFlightCamera(jet.lng, jet.lat, cameraBearingDeg);
  } else {
    cameraBearingDeg = mapController.getBearing();
  }

  // 3. Render jet, shadow, and contrail on top of map
  overlay.render(jet, cameraBearingDeg, (lng, lat) => mapController.project(lng, lat));

  // 4. Update telemetry HUD
  const snap = mapController.getSnapshot();
  const hdgRounded = Math.round(jet.headingDeg) % 360;
  hudSpeed.textContent = `${Math.round(jet.speedKmh)} km/h`;
  hudHeading.textContent = `${hdgRounded}° ${cardinalLabel(hdgRounded)}`;
  hudLat.textContent = jet.lat.toFixed(4);
  hudLng.textContent = jet.lng.toFixed(4);
  hudZoom.textContent = snap.zoom.toFixed(1);
  compassArrow.style.transform = `rotate(${-cameraBearingDeg}deg)`;

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);

// Read-only debug hook for automated checks
(window as unknown as Record<string, unknown>).__globejetFlight = {
  getState: () => ({
    lat: jet.lat,
    lng: jet.lng,
    headingDeg: jet.headingDeg,
    speedKmh: jet.speedKmh,
    mode: mapController.getMode(),
    following: mapController.isFollowing(),
    cameraBearingDeg,
  }),
};
