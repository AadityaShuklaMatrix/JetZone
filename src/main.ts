import './style.css';
import { TerrainMapController, CameraSnapshot } from './mapController';

const controller = new TerrainMapController('map');

const hudLat = document.getElementById('hud-lat')!;
const hudLng = document.getElementById('hud-lng')!;
const hudZoom = document.getElementById('hud-zoom')!;
const hudBearing = document.getElementById('hud-bearing')!;
const btnOrientation = document.getElementById('btn-orientation')!;
const orientationLabel = document.getElementById('orientation-label')!;
const compassArrow = document.getElementById('compass-arrow')!;
const btnRotLeft = document.getElementById('btn-rot-left')!;
const btnRotRight = document.getElementById('btn-rot-right')!;
const btnZoomIn = document.getElementById('btn-zoom-in')!;
const btnZoomOut = document.getElementById('btn-zoom-out')!;

function cardinalLabel(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(deg / 45) % 8];
}

function renderHud(snap: CameraSnapshot): void {
  hudLat.textContent = snap.lat.toFixed(4);
  hudLng.textContent = snap.lng.toFixed(4);
  hudZoom.textContent = snap.zoom.toFixed(1);

  const roundedBearing = Math.round(snap.bearing) % 360;
  hudBearing.textContent = `${roundedBearing}° ${cardinalLabel(roundedBearing)}`;

  compassArrow.style.transform = `rotate(${-snap.bearing}deg)`;

  if (snap.mode === 'north-up') {
    orientationLabel.textContent = 'North-Up';
    btnOrientation.classList.remove('rotated');
  } else {
    orientationLabel.textContent = 'Free-Rotate (Reset N)';
    btnOrientation.classList.add('rotated');
  }
}

controller.subscribe(renderHud);

btnOrientation.addEventListener('click', () => {
  controller.toggleOrientationMode();
  (btnOrientation as HTMLButtonElement).blur();
});

btnRotLeft.addEventListener('click', () => {
  controller.rotateBy(-30);
  (btnRotLeft as HTMLButtonElement).blur();
});

btnRotRight.addEventListener('click', () => {
  controller.rotateBy(30);
  (btnRotRight as HTMLButtonElement).blur();
});

btnZoomIn.addEventListener('click', () => {
  controller.zoomBy(1);
  (btnZoomIn as HTMLButtonElement).blur();
});

btnZoomOut.addEventListener('click', () => {
  controller.zoomBy(-1);
  (btnZoomOut as HTMLButtonElement).blur();
});

// Read-only inspection hook for browser verification
(window as unknown as Record<string, unknown>).__globejetMap = {
  getCameraState: () => controller.getSnapshot(),
};
