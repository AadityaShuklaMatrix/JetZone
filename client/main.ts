import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import { GAME_CONFIG } from '../shared/config';
import { moveLatLngKm } from '../shared/grid';
import { CanvasOverlay } from './canvasOverlay';
import { MapController } from './mapView';
import { ClientStateStore, GameSocketClient } from './net';
import { GameHUD } from './ui';

const mapContainer = document.getElementById('map-container')!;
const overlayCanvas = document.getElementById('overlay-canvas') as HTMLCanvasElement;
const hudRoot = document.getElementById('hud-root')!;

const store = new ClientStateStore();
const socket = new GameSocketClient();
const mapCtrl = new MapController(mapContainer);
const overlay = new CanvasOverlay(overlayCanvas, mapCtrl);

let activeTurnDir: -1 | 0 | 1 = 0;
let activeBoost = false;
let leftHeld = false;
let rightHeld = false;
let lastFrameServerMs = store.getServerNow();

function setTurnInput(nextDir: -1 | 0 | 1): void {
  if (nextDir === activeTurnDir) return;
  activeTurnDir = nextDir;
  const ts = store.getServerNow();
  if (nextDir === 0) {
    socket.send({ type: 'TURN_STOP', timestamp: ts });
  } else {
    socket.send({ type: 'TURN_START', dir: nextDir, timestamp: ts });
  }
}

function setBoostInput(nextBoost: boolean): void {
  if (nextBoost === activeBoost) return;
  activeBoost = nextBoost;
  const ts = store.getServerNow();
  socket.send({ type: nextBoost ? 'BOOST_START' : 'BOOST_STOP', timestamp: ts });
}

function fireWeapon(weapon: 'bullet' | 'missile'): void {
  const now = store.getServerNow();
  if (store.isWeaponsLocked(now)) return;
  socket.send({ type: 'FIRE', weapon, count: 1, timestamp: now });
}

const hud = new GameHUD(hudRoot, store, {
  send: ev => socket.send(ev),
  toggleViewMode: () => {
    const serverNow = store.getServerNow();
    const main = store.mainJetId ? store.reconciler.getRenderedJet(store.mainJetId, serverNow) : null;
    const next = mapCtrl.getViewMode() === 'FLIGHT' ? 'DEFCON' : 'FLIGHT';
    mapCtrl.setViewMode(next, main?.pos);
  },
  toggleOrientation: () => {
    const next = mapCtrl.getCamOrientation() === 'NOSE_UP' ? 'NORTH_UP' : 'NOSE_UP';
    mapCtrl.setCamOrientation(next);
  },
  getViewMode: () => mapCtrl.getViewMode(),
  getOrientation: () => mapCtrl.getCamOrientation(),
  setTurnInput,
  setBoostInput,
  fireWeapon,
  openLeaveModal: () => {
    store.leaveModalOpen = true;
    store.planningLeaveRoute = false;
  },
  closeLeaveModal: () => {
    store.leaveModalOpen = false;
    store.planningLeaveRoute = false;
    store.leavePlanWaypoints = [];
  },
  confirmLeave: () => {
    socket.send({
      type: 'LEAVE',
      returnWaypoints: store.leavePlanWaypoints.length > 0 ? store.leavePlanWaypoints : undefined,
    });
  },
  clearLeaveWaypoints: () => {
    store.leavePlanWaypoints = [];
  },
  toggleLeaveWaypointDraw: () => {
    store.planningLeaveRoute = !store.planningLeaveRoute;
  },
  selectJet: jetId => {
    store.selectedJetId = jetId;
  },
  focusJetOnMap: jetId => {
    const j = store.reconciler.getRenderedJet(jetId, store.getServerNow());
    if (j) mapCtrl.jumpTo(j.pos);
  },
});

store.onAuthError(err => hud.setLoginError(err));
store.onLeaveDone((mode, sq) => {
  const msg =
    mode === 'COMBAT_FORFEIT'
      ? `Left during active combat. Square ${sq ?? ''} forfeited.`
      : 'Left safely. Airborne jets are returning to home base.';
  hud.showLogin(msg);
});

socket.onEvent(ev => {
  const now = store.getServerNow();
  store.applyServerEvent(ev, now);
  if (ev.type === 'AUTH_OK') {
    hud.hideLogin();
    const main = ev.mainJetId ? store.reconciler.getRenderedJet(ev.mainJetId, ev.serverNowMs) : null;
    if (main) mapCtrl.jumpTo(main.pos);
  }
});

// Connect socket on page load so login submits instantaneously
socket.connect();

// Map click: set waypoint for main/selected jet (or plot return route during Leave dialog)
mapCtrl.onMapClick(pos => {
  if (!store.playerId) return;
  if (store.leaveModalOpen && store.planningLeaveRoute) {
    store.leavePlanWaypoints.push(pos);
    return;
  }
  const targetJetId =
    mapCtrl.getViewMode() === 'DEFCON'
      ? store.selectedJetId ?? store.mainJetId
      : store.mainJetId;
  if (!targetJetId) return;
  socket.send({
    type: 'SET_WAYPOINT',
    jetId: targetJetId,
    target: pos,
    timestamp: store.getServerNow(),
  });
});

// Sparse keyboard input (ignores OS keydown repeats so zero duplicate packets are emitted)
window.addEventListener('keydown', e => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
    return;
  }
  if (!store.playerId) return;
  if (e.repeat) return;

  if (e.code === 'KeyA' || e.code === 'ArrowLeft') {
    leftHeld = true;
    setTurnInput(-1);
  } else if (e.code === 'KeyD' || e.code === 'ArrowRight') {
    rightHeld = true;
    setTurnInput(1);
  } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    setBoostInput(true);
  } else if (e.code === 'Space') {
    e.preventDefault();
    fireWeapon('bullet');
  } else if (e.code === 'KeyE') {
    fireWeapon('missile');
  } else if (e.code === 'KeyM') {
    const serverNow = store.getServerNow();
    const main = store.mainJetId ? store.reconciler.getRenderedJet(store.mainJetId, serverNow) : null;
    mapCtrl.setViewMode(mapCtrl.getViewMode() === 'FLIGHT' ? 'DEFCON' : 'FLIGHT', main?.pos);
  }
});

window.addEventListener('keyup', e => {
  if (e.code === 'KeyA' || e.code === 'ArrowLeft') {
    leftHeld = false;
    setTurnInput(rightHeld ? 1 : 0);
  } else if (e.code === 'KeyD' || e.code === 'ArrowRight') {
    rightHeld = false;
    setTurnInput(leftHeld ? -1 : 0);
  } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    setBoostInput(false);
  }
});

window.addEventListener('resize', () => mapCtrl.resize());

// 60 FPS visual rendering loop with local dead-reckoned projectile interpolation
function tick(): void {
  const serverNowMs = store.getServerNow();
  const dtSec = Math.max(0, Math.min(0.1, (serverNowMs - lastFrameServerMs) / 1000));
  lastFrameServerMs = serverNowMs;

  // Advance client-predicted visual projectiles smoothly
  store.projectiles = store.projectiles.filter(p => {
    const speedKmh = p.weapon === 'missile' ? GAME_CONFIG.MISSILE_SPEED_KMH : GAME_CONFIG.BULLET_SPEED_KMH;
    const maxRangeKm = p.weapon === 'missile' ? GAME_CONFIG.MISSILE_RANGE_KM : GAME_CONFIG.BULLET_RANGE_KM;
    const ageSec = (serverNowMs - p.firedAtMs) / 1000;
    const traveledKm = (speedKmh / 3600) * ageSec;
    if (traveledKm >= maxRangeKm) return false;
    const stepKm = (speedKmh / 3600) * dtSec;
    p.pos = moveLatLngKm(p.pos, Math.sin(p.heading) * stepKm, Math.cos(p.heading) * stepKm);
    return true;
  });

  // Drop expired hit/explosion bursts
  store.bursts = store.bursts.filter(
    b => serverNowMs - b.startedAtMs <= (b.kind === 'EXPLOSION' ? 650 : 250)
  );

  const jets = store.reconciler.getAllRenderedJets(serverNowMs);
  const mainJet = store.mainJetId ? jets.find(j => j.snapshot.id === store.mainJetId) : undefined;
  if (mainJet) {
    mapCtrl.syncCameraToJet(mainJet.pos, mainJet.heading);
  }

  overlay.renderFrame(
    {
      playerId: store.playerId,
      mainJetId: store.mainJetId,
      selectedJetId: store.selectedJetId,
      friendlyPlayerIds: store.friendlyPlayerIds,
      squares: Array.from(store.squares.values()),
      jets,
      projectiles: store.projectiles,
      bursts: store.bursts,
      leavePlanWaypoints: store.leavePlanWaypoints,
    },
    serverNowMs
  );

  hud.updateFrame(serverNowMs);
  requestAnimationFrame(tick);
}

requestAnimationFrame(tick);
