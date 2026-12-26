import './style.css';
import { enforceSiteLock } from './siteLock';

if (!enforceSiteLock()) {
  throw new Error('JetZone must be played at https://jetzone.fun/');
}
import {
  computeZoomForScaleKm,
  DEFAULT_FLIGHT_SCALE_KM,
  isSatelliteMapFeatureEnabled,
  TerrainMapController,
} from './mapController';
import { registerTileCacheWorker } from './tileCache';
import {
  ACTIVE_GAME_CONFIG,
  applyActiveGameConfig,
} from './gameConfig';
import {
  AFTERBURNER_IGNITION_DURATION_SEC,
  appendTrailPoint,
  cancelJetLanding,
  createParkedJet,
  CRUISE_SPEED_KMH,
  cycleFleetJetId,
  getJetTurnRate,
  JetState,
  landJetAtTerritory,
  setJetLandingTarget,
  setJetThrottleSpeed,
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
  isLandLocationForBase,
} from './territoryRegion';
import { buildWorldHex, getHexRing, hexKey, latLngToHexAxial, snapToWorldHex } from './hexGrid';
import { isLandCoordinate } from './landMask';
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
import { MinimapPoint, WorldMinimap } from './minimap';
import { AuthModalController } from './authModal';
import { HangarModalController } from './hangarModal';
import { HudPanelsController } from './hudPanels';
import {
  DEFAULT_AIRCRAFT_ID,
  DEFAULT_SKIN_ID,
  getAircraftSkinImageUrl,
  resolveAircraftSkin,
} from './aircraftCatalog';
import {
  extrapolateKinematicPose,
  MAIN_JET_SYNC_INTERVAL_MS,
  MAX_REMOTE_RETURN_EXTRAP_SEC,
  predictRemoteTarget,
  REMOTE_BLEND_RATE,
  runWallClockSubsteps,
  WINGMAN_JET_SYNC_INTERVAL_MS,
} from './netSync';
import { isBotOwnerId, type AuthUser, type NetJetState, type NetTerritory } from './netProtocol';
import { segmentIntersectsJetHitbox } from './hitbox';

// Client visual hitbox half-extents (middle 75% of the 1.68 km world-scale aircraft)
const CLIENT_PREDICT_HITBOX_HALF_LEN_KM = 0.63;
const CLIENT_PREDICT_HITBOX_HALF_WID_KM = 0.6;

interface LocalJet {
  id: string;
  label: string;
  parentTerritoryId: string;
  aircraftId: string;
  skinId: string;
  jet: JetState;
  gun: GunState;
  hitFlashSec: number;
  boostIgnitionSec: number;
  lastSentMs: number;
  lastSentTurnAxis: -1 | 0 | 1;
  lastSentFlying: boolean;
  lastSentBoostPhase: string;
  lastSentWaypointKey: string;
  lastSentThrottleKmh: number;
}

interface RemoteJet {
  id: string;
  ownerId: string;
  ownerCallsign: string;
  parentTerritoryId: string;
  label: string;
  aircraftId?: string;
  skinId?: string;
  jet: JetState;
  targetLat: number;
  targetLng: number;
  targetHeadingDeg: number;
  targetSpeedKmh: number;
  turnRateDegPerSec: number;
  muzzleFlashSec: number;
  hitFlashSec: number;
  boostIgnitionSec: number;
  lastPacketMs: number;
  lastPredictedHitMs: number;
}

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

const spawnModal = document.getElementById('spawn-modal')!;
const spawnModalTitle = document.getElementById('spawn-modal-title')!;
const spawnModalDesc = document.getElementById('spawn-modal-desc')!;
const btnKeepBase = document.getElementById('btn-keep-base') as HTMLButtonElement;
const btnUseGps = document.getElementById('btn-use-gps') as HTMLButtonElement;
const btnPickOnMap = document.getElementById('btn-pick-on-map') as HTMLButtonElement;
const mapPickBanner = document.getElementById('map-pick-banner')!;
const mapPickStatus = document.getElementById('map-pick-status')!;
const btnCancelMapPick = document.getElementById('btn-cancel-map-pick') as HTMLButtonElement;
const gpsStatus = document.getElementById('gps-status')!;
const regionGrid = document.getElementById('region-grid')!;
const minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
const respawnOverlay = document.getElementById('respawn-overlay')!;
const respawnCountdownEl = document.getElementById('respawn-countdown')!;
const sessionReplacedOverlay = document.getElementById('session-replaced-overlay')!;
const btnResumeTab = document.getElementById('btn-resume-tab') as HTMLButtonElement;
const intelModal = document.getElementById('intel-modal')!;
const btnWelcomeIntel = document.getElementById('btn-welcome-intel') as HTMLButtonElement | null;
const popOpenIntel = document.getElementById('pop-open-intel') as HTMLButtonElement | null;
const btnIntelClose = document.getElementById('btn-intel-close') as HTMLButtonElement | null;
const cmdSettingsPopover = document.getElementById('cmd-settings-popover');

function isIntelModalOpen(): boolean {
  return !intelModal.classList.contains('hidden');
}

function openIntelModal(): void {
  cmdSettingsPopover?.classList.add('hidden');
  intelModal.classList.remove('hidden');
}

function closeIntelModal(): void {
  intelModal.classList.add('hidden');
}

btnWelcomeIntel?.addEventListener('click', openIntelModal);
popOpenIntel?.addEventListener('click', openIntelModal);
btnIntelClose?.addEventListener('click', closeIntelModal);
intelModal.addEventListener('click', (e) => {
  if (e.target === intelModal) {
    closeIntelModal();
  }
});

const ownedJets: LocalJet[] = [];
let mainJetId: string | null = null;
let targetingJetId: string | null = null;
let nextLocalJetNum = 1;
let nextTerritorySeq = 1;

const ownedTerritories = new Map<string, NetTerritory>();
const remoteTerritories = new Map<string, NetTerritory>();
const remoteJets = new Map<string, RemoteJet>();
const activeMissionBotIds = new Set<string>();
const remoteBullets: Bullet[] = [];
const hitEffects: HitEffect[] = [];

let originRegion: { lat: number; lng: number; name: string } | null = null;
let lastRequestedSpawn: { lat: number; lng: number; label: string; relocate?: boolean } | null = null;
let spawnRetryCount = 0;
let pickingBaseOnMap = false;
let relocatingBase = false;
let pendingUpgradeBasePrompt = false;
let respawnCountdownSec = 0;
let respawningInProgress = false;
let currentUser: AuthUser | null = null;
let activeAircraftId = DEFAULT_AIRCRAFT_ID;
let activeSkinId = DEFAULT_SKIN_ID;
let serverOnlineCount = 0;

let cursorScreen: ScreenPoint | null = null;
let cursorWorld: { lat: number; lng: number } | null = null;
let pointerDownPos: ScreenPoint | null = null;
let lastJetClickId: string | null = null;
let lastJetClickMs = 0;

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

function bearingDegBetween(fromLat: number, fromLng: number, toLat: number, toLng: number): number {
  const avgLatRad = (((fromLat + toLat) * 0.5) * Math.PI) / 180;
  const dx = shortestLngDelta(fromLng, toLng) * Math.cos(avgLatRad);
  const dy = toLat - fromLat;
  return wrapHeadingDeg((Math.atan2(dx, dy) * 180) / Math.PI);
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function waypointKey(jet: JetState): string {
  if (!jet.waypoint) return '';
  return `${jet.waypoint.lat.toFixed(4)},${jet.waypoint.lng.toFixed(4)},${jet.waypoint.phase}`;
}

function getMainLocalJet(): LocalJet | null {
  if (!mainJetId) return ownedJets[0] ?? null;
  return ownedJets.find((j) => j.id === mainJetId) ?? ownedJets[0] ?? null;
}

function syncOnlineBadge(): void {
  hud.updateOnlineBadge({
    signedIn: Boolean(currentUser),
    replacedByOtherTab: mp.isReplacedByOtherTab(),
    connected: mp.isConnected(),
    onlineCount: serverOnlineCount,
  });
}

function refreshTerritoryLayers(): void {
  mapController.renderOwnedTerritories(Array.from(ownedTerritories.values()));
  mapController.renderRemoteTerritories(Array.from(remoteTerritories.values()));
  hud.setZonesCount(ownedTerritories.size);
}

function syncFlightControlsUI(): void {
  const main = getMainLocalJet();
  hud.updateFleetList(ownedJets, main, performance.now(), true);
  hud.updateFlightControls(main, ownedJets.length);
}

function syncLeaderboardNow(): void {
  hud.updateLeaderboard({
    nowMs: performance.now(),
    force: true,
    selfPlayerId: currentUser ? mp.playerId || currentUser.id : null,
    selfCallsign: currentUser ? mp.callsign || currentUser.callsign : null,
    ownedZonesCount: ownedTerritories.size,
    ownedJets,
    remoteTerritories: remoteTerritories.values(),
    remoteJets: remoteJets.values(),
  });
}

function cycleMainJet(): boolean {
  if (ownedJets.length <= 1) return false;
  const nextId = cycleFleetJetId(
    ownedJets.map((j) => j.id),
    mainJetId
  );
  if (!nextId || nextId === mainJetId) return false;
  const next = ownedJets.find((j) => j.id === nextId);
  if (!next) return false;
  mainJetId = next.id;
  targetingJetId = null;
  syncFlightControlsUI();
  recenterOnJet(undefined, true);
  hud.showToast(`✈ Switched to ${next.label}`);
  return true;
}

const hud = new HudPanelsController({
  onSelectJet: (jetId) => {
    const target = ownedJets.find((j) => j.id === jetId);
    if (!target) return;
    mainJetId = target.id;
    targetingJetId = null;
    syncFlightControlsUI();
    recenterOnJet(undefined, true);
  },
  onDeleteJet: (jetId) => {
    deleteParkedJet(jetId);
  },
  onCycleMainJet: () => {
    cycleMainJet();
  },
  onRecenter: () => recenterOnJet(),
  onToggleOrientation: () => {
    mapController.toggleMode();
    hud.updateOrientationButton(mapController.getMode());
  },
  onToggleMapTheme: () => {
    const next = mapController.toggleMapTheme();
    hud.updateMapThemeButton(next);
    hud.showToast(
      next === 'satellite' ? '🛰 Switched to Esri Satellite Imagery' : '🗺 Switched to Tactical Vector Map'
    );
  },
  onOpenHangar: () => {
    if (!currentUser) {
      hud.showToast('Click to Play or sign in to open the Hangar');
      return;
    }
    hangarModal.open();
  },
  onSignOut: () => {
    void authModal.signOut();
  },
  onGuestSave: () => {
    if (currentUser?.isGuest) {
      authModal.showUpgrade();
    }
  },
  onAddWingman: () => handleAddWingman(),
  onTakeOff: () => handleTakeOff(),
  onLand: () => handleLandMainJet(),
  onThrottleSet: (speedKmh) => {
    const main = getMainLocalJet();
    if (!main || !main.jet.flying) return;
    setJetThrottleSpeed(main.jet, speedKmh);
    hud.updateThrottleUI(main);
  },
  onThrottleStep: (deltaKmh) => {
    const main = getMainLocalJet();
    if (!main || !main.jet.flying) return;
    setJetThrottleSpeed(main.jet, main.jet.throttleSpeedKmh + deltaKmh);
    hud.updateThrottleUI(main);
  },
  onZoomIn: () => mapController.zoomBy(0.8),
  onZoomOut: () => mapController.zoomBy(-0.8),
  onSendChat: (text) => {
    if (mp.isConnected()) {
      mp.sendChat(text);
    } else {
      hud.showToast('Connect to send radio chat');
    }
  },
});

function openSpawnModal(mode: 'initial' | 'relocate'): void {
  relocatingBase = mode === 'relocate';
  if (mode === 'relocate') {
    spawnModalTitle.textContent = 'CHOOSE YOUR HOME BASE';
    spawnModalDesc.textContent =
      'Account saved! Keep your current airspace, or move your home base anywhere on land using GPS or the map.';
    btnKeepBase.classList.remove('hidden');
  } else {
    spawnModalTitle.textContent = 'ESTABLISH HOME TERRITORY';
    spawnModalDesc.textContent =
      'Drop your geo-marker to carve a natural ~25 km² home territory along real roads, rivers, and coastlines. Your base and fleet are saved to your account!';
    btnKeepBase.classList.add('hidden');
  }
  btnUseGps.disabled = false;
  gpsStatus.textContent = '';
  spawnModal.classList.remove('hidden');
}

function applyActiveLoadoutLocally(aircraftId: string, skinId: string): void {
  const resolved = resolveAircraftSkin(aircraftId, skinId, 'main');
  activeAircraftId = resolved.aircraft.id;
  activeSkinId = resolved.skin.id;
  for (const local of ownedJets) {
    local.aircraftId = activeAircraftId;
    local.skinId = activeSkinId;
  }
  hud.setActiveAircraftIcon(getAircraftSkinImageUrl(resolved.skin));
  hangarModal.setEquippedLoadout(activeAircraftId, activeSkinId);
}

const hangarModal = new HangarModalController({
  onEquipLoadout: async (aircraftId, skinId) => {
    applyActiveLoadoutLocally(aircraftId, skinId);
    if (mp.isConnected()) {
      mp.sendSetLoadout(activeAircraftId, activeSkinId);
    }
    try {
      const res = await fetch('/api/auth/loadout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ aircraftId: activeAircraftId, skinId: activeSkinId }),
      });
      if (!res.ok) {
        hud.showToast('Loadout applied locally');
        return true;
      }
      const data = (await res.json()) as { user?: AuthUser };
      if (data.user && currentUser) {
        currentUser = {
          ...currentUser,
          activeAircraftId: data.user.activeAircraftId,
          activeSkinId: data.user.activeSkinId,
        };
      }
      const { aircraft, skin } = resolveAircraftSkin(activeAircraftId, activeSkinId, 'main');
      hud.showToast(`✈ Equipped ${aircraft.name} — ${skin.name}`, true);
      return true;
    } catch {
      hud.showToast('Loadout applied locally');
      return true;
    }
  },
});

const authModal = new AuthModalController({
  onAuthenticated: (user, meta) => {
    if (user.activeAircraftId && user.activeSkinId) {
      applyActiveLoadoutLocally(user.activeAircraftId, user.activeSkinId);
    } else {
      applyActiveLoadoutLocally(activeAircraftId, activeSkinId);
    }
    const wasSameUserUpgrade = Boolean(
      currentUser && currentUser.id === user.id && currentUser.isGuest && !user.isGuest
    );
    const switchedAccount = Boolean(currentUser && currentUser.id !== user.id);

    if (wasSameUserUpgrade) {
      // Seamless in-place guest upgrade: keep live WebSocket, base, and airborne jets intact
      currentUser = user;
      mp.callsign = user.callsign;
      for (const terr of ownedTerritories.values()) {
        terr.ownerCallsign = user.callsign;
      }
      hud.setPilotCallsign(user.callsign);
      hud.setGuestSaveVisible(false);
      syncOnlineBadge();
      syncLeaderboardNow();
      hud.showToast(`✓ Progress saved to ${user.callsign}!`, true);
      if (ownedTerritories.size <= 1) {
        openSpawnModal(ownedTerritories.size === 1 ? 'relocate' : 'initial');
      }
      return;
    }

    if (switchedAccount) {
      resetToSignedOut();
    }

    pendingUpgradeBasePrompt = Boolean(meta?.upgraded);
    currentUser = user;
    hud.setPilotCallsign(user.callsign);
    hud.setSignOutVisible(true);
    hud.setGuestSaveVisible(user.isGuest);
    syncOnlineBadge();
    mp.connect();
  },
  onUnauthenticated: () => {
    spawnModal.classList.add('hidden');
    hud.setGuestSaveVisible(false);
    syncOnlineBadge();
  },
  onSignedOut: () => {
    resetToSignedOut();
    hud.showToast('Signed out — any airborne jets are flying back to base to land.');
  },
});

const mapController = new TerrainMapController(
  'map',
  [-122.4194, 37.7749],
  computeZoomForScaleKm(37.7749, DEFAULT_FLIGHT_SCALE_KM),
  (following) => hud.updateCenterButton(following)
);
const satelliteMapEnabled = isSatelliteMapFeatureEnabled();
hud.setMapThemeToggleVisible(satelliteMapEnabled);
hud.updateMapThemeButton(mapController.getMapTheme());
if (satelliteMapEnabled) {
  registerTileCacheWorker();
}
const flightInput = new FlightInput();
const overlay = new FlightCanvasOverlay(
  document.getElementById('flight-canvas') as HTMLCanvasElement
);
const worldMinimap = new WorldMinimap(
  minimapCanvas,
  (lng, lat) => {
    mapController.setFollowing(false);
    // Exact latitude-adjusted zoom where MapLibre's 120px metric scale bar reads "50 km" (~500 m/px)
    const zoomFor50KmScale = computeZoomForScaleKm(lat, 50);
    mapController.jumpToLocation(lng, lat, zoomFor50KmScale, 0);
  },
  () => recenterOnJet()
);

const holdButtons = hud.getFlightHoldButtons();
flightInput.bindSteerButton(holdButtons.btnBankLeft, -1);
flightInput.bindSteerButton(holdButtons.btnBankRight, 1);
flightInput.bindFireButton(holdButtons.btnFire);
flightInput.bindBoostButton(holdButtons.btnBoost);

function deleteParkedJet(jetId: string): void {
  const idx = ownedJets.findIndex((j) => j.id === jetId);
  if (idx < 0) return;
  const target = ownedJets[idx];
  if (target.jet.flying) {
    hud.showToast(`Land ${target.label} before deleting it`);
    return;
  }
  if (ownedJets.length <= 1) {
    hud.showToast('Cannot delete your last plane');
    return;
  }

  ownedJets.splice(idx, 1);
  if (targetingJetId === target.id) {
    targetingJetId = null;
  }
  const wasMain = mainJetId === target.id;
  if (wasMain) {
    mainJetId = ownedJets[0]?.id ?? null;
  }

  mp.sendDeleteJet(target.id);
  syncFlightControlsUI();
  syncLeaderboardNow();
  if (wasMain && mainJetId) {
    recenterOnJet();
  }
  hud.showToast(`🗑 Deleted parked plane ${target.label}`);
}

function upsertRemoteJet(net: NetJetState): void {
  if (net.ownerId === mp.playerId) return;

  const existing = remoteJets.get(net.id);
  const now = Date.now();
  const predicted = predictRemoteTarget(net, currentPingRttMs);

  if (!existing) {
    const jet = createParkedJet(
      predicted.lat,
      predicted.lng,
      predicted.headingDeg,
      net.landedTerritoryId ?? null
    );
    jet.flying = net.flying;
    jet.pitStopTimerSec = net.pitStopTimerSec ?? null;
    jet.speedKmh = net.speedKmh;
    jet.hp = net.hp ?? 100;
    jet.maxHp = net.maxHp ?? 100;
    jet.boostPhase = net.boostPhase;
    jet.boostTimerSec = net.boostTimerSec;
    jet.waypoint = net.waypoint;
    if (jet.flying) {
      jet.trail = [{ lat: predicted.lat, lng: predicted.lng }];
    }
    remoteJets.set(net.id, {
      id: net.id,
      ownerId: net.ownerId,
      ownerCallsign: net.ownerCallsign,
      parentTerritoryId: net.parentTerritoryId,
      label: `${net.ownerCallsign} • ${net.label}`,
      aircraftId: net.aircraftId,
      skinId: net.skinId,
      jet,
      targetLat: predicted.lat,
      targetLng: predicted.lng,
      targetHeadingDeg: predicted.headingDeg,
      targetSpeedKmh: net.speedKmh,
      turnRateDegPerSec: net.turnRateDegPerSec,
      muzzleFlashSec: 0,
      hitFlashSec: 0,
      boostIgnitionSec: 0,
      lastPacketMs: now,
      lastPredictedHitMs: 0,
    });
    return;
  }

  if (!existing.jet.flying && net.flying) {
    existing.jet.trail = [{ lat: predicted.lat, lng: predicted.lng }];
  }
  if (existing.jet.boostPhase !== 'boosting' && net.boostPhase === 'boosting' && net.flying) {
    existing.boostIgnitionSec = AFTERBURNER_IGNITION_DURATION_SEC;
  }
  existing.ownerCallsign = net.ownerCallsign;
  existing.parentTerritoryId = net.parentTerritoryId;
  existing.label = `${net.ownerCallsign} • ${net.label}`;
  if (net.aircraftId) existing.aircraftId = net.aircraftId;
  if (net.skinId) existing.skinId = net.skinId;
  existing.jet.flying = net.flying;
  existing.jet.landedTerritoryId = net.landedTerritoryId ?? null;
  existing.jet.pitStopTimerSec = net.pitStopTimerSec ?? null;
  existing.jet.hp = net.hp ?? existing.jet.hp;
  existing.jet.maxHp = net.maxHp ?? existing.jet.maxHp;
  existing.jet.boostPhase = net.boostPhase;
  existing.jet.boostTimerSec = net.boostTimerSec;
  existing.jet.waypoint = net.waypoint;
  existing.targetLat = predicted.lat;
  existing.targetLng = predicted.lng;
  existing.targetHeadingDeg = predicted.headingDeg;
  existing.targetSpeedKmh = net.speedKmh;
  existing.turnRateDegPerSec = net.turnRateDegPerSec;
  existing.lastPacketMs = now;

  if (approxDistanceKm(existing.jet.lat, existing.jet.lng, predicted.lat, predicted.lng) > 2.5) {
    existing.jet.lat = predicted.lat;
    existing.jet.lng = predicted.lng;
    existing.jet.headingDeg = predicted.headingDeg;
    existing.jet.speedKmh = net.speedKmh;
    existing.jet.trail = existing.jet.flying ? [{ lat: predicted.lat, lng: predicted.lng }] : [];
  }
}

function hydrateLocalJetFromNet(net: NetJetState): LocalJet {
  const jet = createParkedJet(net.lat, net.lng, net.headingDeg, net.landedTerritoryId ?? null);
  jet.flying = net.flying;
  jet.speedKmh = net.speedKmh;
  if (net.flying) {
    setJetThrottleSpeed(
      jet,
      net.boostPhase === 'boosting'
        ? net.speedKmh - ACTIVE_GAME_CONFIG.flight.boostBonusKmh
        : net.speedKmh
    );
  } else {
    jet.throttleSpeedKmh = ACTIVE_GAME_CONFIG.flight.minCruiseSpeedKmh;
  }
  jet.hp = net.hp ?? ACTIVE_GAME_CONFIG.fleet.defaultMaxHp;
  jet.maxHp = net.maxHp ?? ACTIVE_GAME_CONFIG.fleet.defaultMaxHp;
  jet.pitStopTimerSec = null;
  jet.boostPhase = net.boostPhase ?? 'ready';
  jet.boostTimerSec = net.boostTimerSec ?? 0;
  const boostDur = ACTIVE_GAME_CONFIG.flight.boostDurationSec;
  jet.boostFuelSec =
    jet.boostPhase === 'cooldown'
      ? 0
      : Math.min(boostDur, Math.max(0, net.boostTimerSec || boostDur));
  jet.waypoint = net.waypoint ? { ...net.waypoint } : null;
  if (net.waypoint && net.waypoint.phase === 'landing') {
    jet.landingTargetTerritoryId = net.parentTerritoryId;
  }
  if (jet.flying) {
    jet.trail = [{ lat: net.lat, lng: net.lng }];
  }
  return {
    id: net.id,
    label: net.label,
    parentTerritoryId: net.parentTerritoryId,
    aircraftId: net.aircraftId ?? activeAircraftId,
    skinId: net.skinId ?? activeSkinId,
    jet,
    gun: createGunState(),
    hitFlashSec: 0,
    boostIgnitionSec: 0,
    lastSentMs: Date.now(),
    lastSentTurnAxis: 0,
    lastSentFlying: jet.flying,
    lastSentBoostPhase: jet.boostPhase,
    lastSentWaypointKey: waypointKey(jet),
    lastSentThrottleKmh: Math.round(jet.throttleSpeedKmh),
  };
}

const mp = new MultiplayerClient({
  onConfigUpdate: (config) => {
    applyActiveGameConfig(config);
    const minCruise = ACTIVE_GAME_CONFIG.flight.minCruiseSpeedKmh;
    const maxCruise = ACTIVE_GAME_CONFIG.flight.maxCruiseSpeedKmh;
    for (const owned of ownedJets) {
      owned.jet.throttleSpeedKmh = Math.max(
        minCruise,
        Math.min(maxCruise, owned.jet.throttleSpeedKmh)
      );
      owned.gun.maxAmmo = ACTIVE_GAME_CONFIG.weapons.bulletMaxAmmo;
      if (owned.gun.ammo > owned.gun.maxAmmo) {
        owned.gun.ammo = owned.gun.maxAmmo;
      }
    }
    hud.syncGameConfig();
  },
  onWelcome: (msg) => {
    if (msg.config) {
      applyActiveGameConfig(msg.config);
      hud.syncGameConfig();
    }
    sessionReplacedOverlay.classList.add('hidden');
    serverOnlineCount = msg.onlineCount;
    hud.setPilotCallsign(msg.callsign);
    if (msg.activeAircraftId && msg.activeSkinId) {
      applyActiveLoadoutLocally(msg.activeAircraftId, msg.activeSkinId);
    }
    if (msg.serverInfo) {
      const { edgeColo, doColo, doName, locationHint } = msg.serverInfo;
      const routeLabel =
        edgeColo && doColo && edgeColo !== doColo && doColo !== 'UNKNOWN'
          ? `${edgeColo}→${doColo}`
          : doColo && doColo !== 'UNKNOWN'
            ? doColo
            : edgeColo || 'EDGE';
      hud.setServerLabel(
        routeLabel,
        `Edge: ${edgeColo} · World DO: ${doColo} (${doName}, hint: ${locationHint})`
      );
    }
    remoteTerritories.clear();
    remoteJets.clear();
    for (const t of msg.territories) {
      remoteTerritories.set(t.id, t);
    }
    for (const j of msg.jets) {
      upsertRemoteJet(j);
    }

    // Restore persistent account territories & jets if this pilot already has a base
    if (msg.ownTerritories.length > 0) {
      ownedTerritories.clear();
      for (const t of msg.ownTerritories) {
        ownedTerritories.set(t.id, t);
      }
      const firstTerr = msg.ownTerritories[0];
      originRegion = {
        lat: firstTerr.centerLat,
        lng: firstTerr.centerLng,
        name: firstTerr.name,
      };
      nextTerritorySeq = Math.max(nextTerritorySeq, msg.ownTerritories.length + 1);

      ownedJets.length = 0;
      for (const j of msg.ownJets) {
        const local = hydrateLocalJetFromNet(j);
        if (local.jet.waypoint?.phase === 'landing') {
          let bestTerr: NetTerritory = ownedTerritories.get(local.parentTerritoryId) ?? firstTerr;
          let bestDist = Infinity;
          for (const t of ownedTerritories.values()) {
            const d = approxDistanceKm(
              local.jet.waypoint.lat,
              local.jet.waypoint.lng,
              t.centerLat,
              t.centerLng
            );
            if (d < bestDist) {
              bestDist = d;
              bestTerr = t;
            }
          }
          local.jet.landingTargetTerritoryId = bestTerr.id;
        }
        ownedJets.push(local);
      }
      nextLocalJetNum = Math.max(nextLocalJetNum, ownedJets.length + 1);
      mainJetId = ownedJets[0]?.id ?? null;

      spawnModal.classList.add('hidden');
      respawnOverlay.classList.add('hidden');
      const main = getMainLocalJet();
      if (main) {
        cameraBearingDeg = 0;
        mapController.jumpToLocation(
          main.jet.lng,
          main.jet.lat,
          computeZoomForScaleKm(main.jet.lat, DEFAULT_FLIGHT_SCALE_KM),
          0
        );
        mapController.setFollowing(true);
      }
      syncFlightControlsUI();
      hud.showToast(
        `Welcome back, ${msg.callsign}! Restored ${ownedTerritories.size} zone${ownedTerritories.size === 1 ? '' : 's'} & ${ownedJets.length} jet${ownedJets.length === 1 ? '' : 's'}.`,
        true
      );
      if (pendingUpgradeBasePrompt) {
        pendingUpgradeBasePrompt = false;
        if (ownedTerritories.size <= 1 && !currentUser?.isGuest) {
          openSpawnModal('relocate');
        }
      }
    } else if (ownedTerritories.size === 0 && respawnCountdownSec <= 0) {
      pendingUpgradeBasePrompt = false;
      if (currentUser?.isGuest) {
        // Zero-friction guest entry: auto-spawn on land near active airspace with zero GPS prompt
        const suggested = msg.suggestedSpawn ?? {
          lat: FALLBACK_REGIONS[0].lat,
          lng: FALLBACK_REGIONS[0].lng,
          name: FALLBACK_REGIONS[0].name,
          nearActivePlayers: false,
        };
        void establishHomeBase(suggested.lat, suggested.lng, suggested.name, 0, false, true).then(
          (ok) => {
            if (!ok) return;
            hud.showToast(
              suggested.nearActivePlayers
                ? `✈ Deployed near active airspace (${suggested.name}) — Press Space to take off!`
                : `✈ Deployed at ${suggested.name} — Press Space to take off!`,
              true
            );
          }
        );
      } else {
        openSpawnModal('initial');
      }
    }

    refreshTerritoryLayers();
    syncOnlineBadge();
  },
  onJoinRejected: (msg) => {
    if (msg.conflictingTerritory) {
      remoteTerritories.set(msg.conflictingTerritory.id, msg.conflictingTerritory);
    }
    ownedTerritories.delete(msg.territoryId);
    for (let i = ownedJets.length - 1; i >= 0; i--) {
      if (ownedJets[i].parentTerritoryId === msg.territoryId) {
        ownedJets.splice(i, 1);
      }
    }
    if (!ownedJets.some((j) => j.id === mainJetId)) {
      mainJetId = ownedJets[0]?.id ?? null;
    }
    refreshTerritoryLayers();
    syncFlightControlsUI();
    syncLeaderboardNow();

    if (msg.reason === 'water') {
      spawnRetryCount = 0;
      spawnModal.classList.remove('hidden');
      btnUseGps.disabled = false;
      gpsStatus.textContent = 'Bases can only be placed on land — pick a land location.';
      hud.showToast('Bases can only be placed on land');
      return;
    }

    if (lastRequestedSpawn && spawnRetryCount < 3) {
      spawnRetryCount += 1;
      hud.showToast('That zone was just claimed — moving to the nearest open spot…');
      void establishHomeBase(
        lastRequestedSpawn.lat,
        lastRequestedSpawn.lng,
        lastRequestedSpawn.label,
        spawnRetryCount,
        Boolean(lastRequestedSpawn.relocate)
      );
      return;
    }

    spawnRetryCount = 0;
    spawnModal.classList.remove('hidden');
    btnUseGps.disabled = false;
    gpsStatus.textContent = 'That zone was just claimed by another pilot. Pick another spot!';
    hud.showToast('Zone already claimed — pick another spot!');
  },
  onPlayerJoined: (msg) => {
    serverOnlineCount = msg.onlineCount;
    if (msg.replacedTerritoryId) {
      remoteTerritories.delete(msg.replacedTerritoryId);
    }
    remoteTerritories.set(msg.territory.id, msg.territory);
    for (const j of msg.jets) {
      upsertRemoteJet(j);
    }
    refreshTerritoryLayers();
    syncOnlineBadge();
  },
  onJetState: (jet) => {
    upsertRemoteJet(jet);
    syncOnlineBadge();
  },
  onShotFired: (shot) => {
    remoteBullets.push(createRemoteBullet(shot.lat, shot.lng, shot.headingDeg, shot.speedKmh));
    const rj = remoteJets.get(shot.jetId);
    if (rj) {
      rj.muzzleFlashSec = 0.06;
    }
  },
  onJetHit: (hit) => {
    const rjTarget = hit.targetOwnerId !== mp.playerId ? remoteJets.get(hit.jetId) : undefined;
    const recentlyPredicted =
      !hit.destroyed &&
      hit.attackerOwnerId === mp.playerId &&
      rjTarget !== undefined &&
      Date.now() - rjTarget.lastPredictedHitMs < 320;

    hitEffects.push({
      lat: hit.hitLat,
      lng: hit.hitLng,
      damage: hit.damage,
      destroyed: hit.destroyed,
      ageSec: 0,
      durationSec: hit.destroyed ? 0.7 : 0.45,
      skipSpark: recentlyPredicted,
    });

    if (hit.targetOwnerId === mp.playerId) {
      const own = ownedJets.find((j) => j.id === hit.jetId);
      if (own) {
        own.jet.hp = hit.hp;
        own.jet.maxHp = hit.maxHp;
        own.hitFlashSec = 0.2;
      }
    } else if (rjTarget) {
      rjTarget.jet.hp = hit.hp;
      rjTarget.jet.maxHp = hit.maxHp;
      rjTarget.hitFlashSec = 0.2;
    }
  },
  onJetRepair: (repair) => {
    if (repair.ownerId === mp.playerId) {
      const own = ownedJets.find((j) => j.id === repair.jetId);
      if (own) {
        own.jet.hp = repair.hp;
        own.jet.maxHp = repair.maxHp;
      }
    } else {
      const rj = remoteJets.get(repair.jetId);
      if (rj) {
        rj.jet.hp = repair.hp;
        rj.jet.maxHp = repair.maxHp;
      }
    }
  },
  onTerritoryCaptured: (capture) => {
    let destroyedLat = 0;
    let destroyedLng = 0;
    if (capture.victimOwnerId === mp.playerId) {
      const idx = ownedJets.findIndex((j) => j.id === capture.destroyedJetId);
      if (idx >= 0) {
        destroyedLat = ownedJets[idx].jet.lat;
        destroyedLng = ownedJets[idx].jet.lng;
        ownedJets.splice(idx, 1);
      }
      if (targetingJetId === capture.destroyedJetId) {
        targetingJetId = null;
      }
    } else {
      remoteJets.delete(capture.destroyedJetId);
    }

    if (capture.capturedTerritory) {
      const terr = capture.capturedTerritory;
      if (terr.ownerId === mp.playerId) {
        remoteTerritories.delete(terr.id);
        ownedTerritories.set(terr.id, terr);
      } else {
        ownedTerritories.delete(terr.id);
        remoteTerritories.set(terr.id, terr);

        for (const own of ownedJets) {
          if (
            own.jet.landedTerritoryId === terr.id ||
            own.jet.landingTargetTerritoryId === terr.id
          ) {
            const home = ownedTerritories.get(own.parentTerritoryId);
            if (home) {
              setJetLandingTarget(own.jet, home.id, home.centerLat, home.centerLng);
            } else {
              takeOffJet(own.jet);
            }
            sendLocalJetSnapshot(own, 0);
          }
        }
      }
    }

    if (capture.spawnedJet) {
      const sj = capture.spawnedJet;
      if (sj.ownerId === mp.playerId) {
        const newLocal: LocalJet = {
          id: sj.id,
          label: sj.label,
          parentTerritoryId: sj.parentTerritoryId,
          aircraftId: sj.aircraftId ?? activeAircraftId,
          skinId: sj.skinId ?? activeSkinId,
          jet: createParkedJet(sj.lat, sj.lng, sj.headingDeg, sj.parentTerritoryId),
          gun: createGunState(),
          hitFlashSec: 0,
          boostIgnitionSec: 0,
          lastSentMs: performance.now(),
          lastSentTurnAxis: 0,
          lastSentFlying: false,
          lastSentBoostPhase: 'ready',
          lastSentWaypointKey: '',
          lastSentThrottleKmh: CRUISE_SPEED_KMH,
        };
        ownedJets.push(newLocal);
        nextLocalJetNum = Math.max(nextLocalJetNum, ownedJets.length + 1);
      } else {
        upsertRemoteJet(sj);
      }
    }

    refreshTerritoryLayers();

    if (capture.victimOwnerId === mp.playerId) {
      if (capture.victimWipedOut || ownedJets.length === 0) {
        mainJetId = null;
        respawnCountdownSec = capture.respawnDelaySec;
        respawnCountdownEl.textContent = `Deploying fresh base in ${Math.ceil(respawnCountdownSec)}s…`;
        respawnOverlay.classList.remove('hidden');
        hud.showToast(
          `💥 ${capture.destroyedJetLabel} DESTROYED BY ${capture.attackerCallsign} — TERRITORY CAPTURED!`
        );
      } else if (mainJetId === capture.destroyedJetId) {
        let nearest = ownedJets[0];
        let bestDist = Infinity;
        for (const candidate of ownedJets) {
          const d = approxDistanceKm(destroyedLat, destroyedLng, candidate.jet.lat, candidate.jet.lng);
          if (d < bestDist) {
            bestDist = d;
            nearest = candidate;
          }
        }
        selectMainJet(nearest);
        if (isBotOwnerId(capture.attackerOwnerId)) {
          activeMissionBotIds.clear();
          hud.clearMissionAlert();
          hud.showToast(
            `💥 ${capture.destroyedJetLabel} SHOT DOWN BY ${capture.attackerCallsign} — FRESH JET DEPLOYED AT BASE!`
          );
        } else {
          hud.showToast(`💥 ${capture.destroyedJetLabel} DESTROYED — SWITCHED TO ${nearest.label}`);
        }
      }
      syncFlightControlsUI();
    } else if (capture.attackerOwnerId === mp.playerId) {
      const zoneName = capture.capturedTerritory?.name ?? 'Enemy Territory';
      const newLabel = capture.spawnedJet?.label ?? 'new jet';
      hud.showToast(`🏆 CAPTURED ${zoneName.toUpperCase()}! ${newLabel} DEPLOYED`, true);
      syncFlightControlsUI();
    } else {
      hud.showToast(`⚔ ${capture.attackerCallsign} CAPTURED ${capture.victimCallsign}'S TERRITORY`);
    }

    syncOnlineBadge();
  },
  onJetDeleted: (jetId) => {
    remoteJets.delete(jetId);
    if (activeMissionBotIds.delete(jetId) && activeMissionBotIds.size === 0) {
      // If bot departed without a completion event, hide active threat alert
      // (When destroyed, BOT_MISSION_COMPLETE arrives right after and displays the green card)
      hud.clearMissionAlert();
    }
    syncLeaderboardNow();
  },
  onBotMissionStart: (mission) => {
    activeMissionBotIds.clear();
    for (const id of mission.botJetIds) {
      activeMissionBotIds.add(id);
    }
    hud.showMissionStart(mission);
  },
  onBotMissionComplete: (mission) => {
    activeMissionBotIds.clear();
    hud.showMissionComplete(mission);
    hud.showToast('✓ Hostile destroyed! Head back to base (L) to recover from damage.', true);
  },
  onLoadoutUpdated: (playerId, aircraftId, skinId) => {
    if (playerId === mp.playerId) {
      applyActiveLoadoutLocally(aircraftId, skinId);
      return;
    }
    for (const rj of remoteJets.values()) {
      if (rj.ownerId === playerId) {
        rj.aircraftId = aircraftId;
        rj.skinId = skinId;
      }
    }
  },
  onPlayerLeft: (_playerId, onlineCount) => {
    serverOnlineCount = onlineCount;
    syncOnlineBadge();
  },
  onPlayerDespawned: (playerId) => {
    let changedTerr = false;
    for (const [id, t] of remoteTerritories) {
      if (t.ownerId === playerId) {
        remoteTerritories.delete(id);
        changedTerr = true;
      }
    }
    for (const [id, rj] of remoteJets) {
      if (rj.ownerId === playerId) {
        remoteJets.delete(id);
      }
    }
    if (changedTerr) {
      refreshTerritoryLayers();
    }
    syncLeaderboardNow();
  },
  onPingUpdate: (rttMs) => {
    currentPingRttMs = rttMs;
    hud.updatePing(rttMs);
  },
  onChatMessage: (senderCallsign, text) => {
    hud.pushChatMessage(senderCallsign, text);
  },
  onStatusChange: () => {
    syncOnlineBadge();
  },
  onSessionReplaced: () => {
    sessionReplacedOverlay.classList.remove('hidden');
    syncOnlineBadge();
  },
});

function serializeLocalJet(
  local: LocalJet,
  turnRateDegPerSec: number
): Omit<NetJetState, 'ownerId' | 'ownerCallsign'> {
  return {
    id: local.id,
    label: local.label,
    parentTerritoryId: local.parentTerritoryId,
    lat: local.jet.lat,
    lng: local.jet.lng,
    headingDeg: local.jet.headingDeg,
    speedKmh: local.jet.speedKmh,
    turnRateDegPerSec,
    flying: local.jet.flying,
    landedTerritoryId: local.jet.landedTerritoryId,
    pitStopTimerSec: local.jet.pitStopTimerSec,
    hp: local.jet.hp,
    maxHp: local.jet.maxHp,
    boostPhase: local.jet.boostPhase,
    boostTimerSec: local.jet.boostTimerSec,
    waypoint: local.jet.waypoint ? { ...local.jet.waypoint } : null,
    aircraftId: local.aircraftId,
    skinId: local.skinId,
    timestampMs: Date.now(),
  };
}

function sendLocalJetSnapshot(local: LocalJet, turnAxis: -1 | 0 | 1): void {
  const rate = getJetTurnRate(local.jet);
  const turnRate = local.jet.flying ? turnAxis * rate : 0;
  mp.sendJetUpdate(serializeLocalJet(local, turnRate));
  local.lastSentMs = Date.now();
  local.lastSentTurnAxis = turnAxis;
  local.lastSentFlying = local.jet.flying;
  local.lastSentBoostPhase = local.jet.boostPhase;
  local.lastSentWaypointKey = waypointKey(local.jet);
  local.lastSentThrottleKmh = Math.round(local.jet.throttleSpeedKmh);
}

function recenterOnJet(preferredZoom?: number, preserveZoom = false): void {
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

  const defaultZoom = computeZoomForScaleKm(jet.lat, DEFAULT_FLIGHT_SCALE_KM);
  const endZoom = preserveZoom
    ? startZoom
    : (preferredZoom ?? (startZoom < defaultZoom - 0.5 ? defaultZoom : startZoom));
  const rawDip = Math.min(2.8, Math.max(1.2, Math.log2(distKm + 2) * 0.45));
  const minPeakZoom = 4.0;
  const midZoom = (startZoom + endZoom) * 0.5;
  const zoomDip =
    preserveZoom || distKm < 0.2 ? 0 : Math.max(0.8, Math.min(rawDip, midZoom - minPeakZoom));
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

function pickNonOverlappingBaseCoords(lat: number, lng: number): { lat: number; lng: number } {
  const occupied = new Set<string>();
  for (const t of remoteTerritories.values()) {
    const a = latLngToHexAxial(t.centerLat, t.centerLng);
    occupied.add(hexKey(a.q, a.r));
  }
  for (const t of ownedTerritories.values()) {
    const a = latLngToHexAxial(t.centerLat, t.centerLng);
    occupied.add(hexKey(a.q, a.r));
  }

  const origin = snapToWorldHex(lat, lng);
  if (isLandCoordinate(origin.centerLat, origin.centerLng) && !occupied.has(origin.key)) {
    return { lat: origin.centerLat, lng: origin.centerLng };
  }

  for (let radius = 1; radius <= 5; radius++) {
    for (const cell of getHexRing(origin.q, origin.r, radius)) {
      const k = hexKey(cell.q, cell.r);
      if (occupied.has(k)) continue;
      const cand = buildWorldHex(cell.q, cell.r);
      if (isLandCoordinate(cand.centerLat, cand.centerLng)) {
        return { lat: cand.centerLat, lng: cand.centerLng };
      }
    }
  }
  return { lat: origin.centerLat, lng: origin.centerLng };
}

function createOwnedJetAt(
  lat: number,
  lng: number,
  parentTerritoryId: string,
  headingDeg = 0
): LocalJet {
  const num = nextLocalJetNum++;
  const ownerPrefix = mp.playerId || `local-${Math.floor(Math.random() * 1000)}`;
  const local: LocalJet = {
    id: `${ownerPrefix}-j${num}`,
    label: `J${num}`,
    parentTerritoryId,
    aircraftId: activeAircraftId,
    skinId: activeSkinId,
    jet: createParkedJet(lat, lng, headingDeg, parentTerritoryId),
    gun: createGunState(),
    hitFlashSec: 0,
    boostIgnitionSec: 0,
    lastSentMs: 0,
    lastSentTurnAxis: 0,
    lastSentFlying: false,
    lastSentBoostPhase: 'ready',
    lastSentWaypointKey: '',
    lastSentThrottleKmh: CRUISE_SPEED_KMH,
  };
  ownedJets.push(local);
  return local;
}

function findNearbyVectorLandCoords(lat: number, lng: number): { lat: number; lng: number } | null {
  const map = mapController.getMapInstance();
  const occupied = new Set<string>();
  for (const t of remoteTerritories.values()) {
    const a = latLngToHexAxial(t.centerLat, t.centerLng);
    occupied.add(hexKey(a.q, a.r));
  }
  for (const t of ownedTerritories.values()) {
    const a = latLngToHexAxial(t.centerLat, t.centerLng);
    occupied.add(hexKey(a.q, a.r));
  }

  const origin = snapToWorldHex(lat, lng);
  for (let radius = 1; radius <= 4; radius++) {
    for (const cell of getHexRing(origin.q, origin.r, radius)) {
      const k = hexKey(cell.q, cell.r);
      if (occupied.has(k)) continue;
      const cand = buildWorldHex(cell.q, cell.r);
      if (isLandLocationForBase(map, cand.centerLat, cand.centerLng)) {
        return { lat: cand.centerLat, lng: cand.centerLng };
      }
    }
  }
  return null;
}

const INLAND_AUTO_FALLBACKS: ReadonlyArray<{ name: string; lat: number; lng: number }> = [
  { name: 'Hyderabad', lat: 17.385, lng: 78.4867 },
  { name: 'London', lat: 51.5072, lng: -0.1276 },
  { name: 'Austin', lat: 30.2672, lng: -97.7431 },
  { name: 'Tokyo', lat: 35.6762, lng: 139.6503 },
];

async function establishHomeBase(
  lat: number,
  lng: number,
  label: string,
  retryAttempt = 0,
  relocate = relocatingBase,
  autoSpawn = false
): Promise<boolean> {
  const isRelocating = Boolean(relocate && ownedTerritories.size === 1 && !currentUser?.isGuest);
  if (retryAttempt === 0) {
    lastRequestedSpawn = { lat, lng, label, relocate: isRelocating };
    spawnRetryCount = 0;
  }
  originRegion = { lat, lng, name: label };
  gpsStatus.textContent =
    retryAttempt > 0
      ? 'Relocating to nearest open hex sector…'
      : 'Locking onto World Hex Grid sector…';
  btnUseGps.disabled = true;

  if (retryAttempt === 0 && !autoSpawn && !isLandCoordinate(lat, lng)) {
    btnUseGps.disabled = false;
    spawnModal.classList.remove('hidden');
    gpsStatus.textContent = 'Bases can only be placed on land — pick a land location.';
    hud.showToast('Bases can only be placed on land');
    return false;
  }

  let baseCoords = pickNonOverlappingBaseCoords(lat, lng);

  const baseZoom = computeZoomForScaleKm(baseCoords.lat, DEFAULT_FLIGHT_SCALE_KM);
  mapController.setFollowing(false);
  mapController.jumpToLocation(baseCoords.lng, baseCoords.lat, baseZoom, 0);
  await mapController.waitUntilIdle(1800);

  // Re-check after tile idle in case another player claimed this spot while we waited
  const refreshedCoords = pickNonOverlappingBaseCoords(baseCoords.lat, baseCoords.lng);
  if (approxDistanceKm(baseCoords.lat, baseCoords.lng, refreshedCoords.lat, refreshedCoords.lng) > 0.2) {
    baseCoords = refreshedCoords;
    mapController.jumpToLocation(
      baseCoords.lng,
      baseCoords.lat,
      computeZoomForScaleKm(baseCoords.lat, DEFAULT_FLIGHT_SCALE_KM),
      0
    );
    await mapController.waitUntilIdle(1200);
  }

  // If a coastal city nudge landed in a bay/harbor on high-res vector tiles, nudge onto nearby dry land
  if (!isLandLocationForBase(mapController.getMapInstance(), baseCoords.lat, baseCoords.lng)) {
    const dryLand = findNearbyVectorLandCoords(baseCoords.lat, baseCoords.lng);
    if (dryLand) {
      baseCoords = dryLand;
      mapController.jumpToLocation(
        baseCoords.lng,
        baseCoords.lat,
        computeZoomForScaleKm(baseCoords.lat, DEFAULT_FLIGHT_SCALE_KM),
        0
      );
      await mapController.waitUntilIdle(900);
    } else if (autoSpawn && retryAttempt < INLAND_AUTO_FALLBACKS.length) {
      const fb = INLAND_AUTO_FALLBACKS[retryAttempt];
      return establishHomeBase(fb.lat, fb.lng, fb.name, retryAttempt + 1, false, true);
    } else {
      btnUseGps.disabled = false;
      spawnModal.classList.remove('hidden');
      gpsStatus.textContent = 'Bases can only be placed on land — pick a land location.';
      hud.showToast('Bases can only be placed on land');
      return false;
    }
  }

  const region = buildMapSnappedTerritory(
    mapController.getMapInstance(),
    baseCoords.lat,
    baseCoords.lng,
    label
  );
  const ownerId = mp.playerId || `local-${Math.floor(Math.random() * 1000)}`;
  const territoryId = `${ownerId}-t${nextTerritorySeq++}`;

  const netTerritory: NetTerritory = {
    id: territoryId,
    ownerId,
    ownerCallsign: mp.callsign,
    name: region.name,
    centerLat: region.centerLat,
    centerLng: region.centerLng,
    areaKm2: region.areaKm2,
    ring: region.ring,
  };

  ownedTerritories.clear();
  ownedTerritories.set(netTerritory.id, netTerritory);
  refreshTerritoryLayers();

  let jetsToSend: Omit<NetJetState, 'ownerId' | 'ownerCallsign'>[];
  if (isRelocating && ownedJets.length > 0) {
    for (const local of ownedJets) {
      local.parentTerritoryId = territoryId;
      if (!local.jet.flying) {
        local.jet.lat = netTerritory.centerLat;
        local.jet.lng = netTerritory.centerLng;
        local.jet.landedTerritoryId = territoryId;
      } else if (local.jet.waypoint?.phase === 'landing') {
        local.jet.waypoint.lat = netTerritory.centerLat;
        local.jet.waypoint.lng = netTerritory.centerLng;
        local.jet.landingTargetTerritoryId = territoryId;
      }
    }
    jetsToSend = ownedJets.map((j) => serializeLocalJet(j, 0));
  } else {
    ownedJets.length = 0;
    nextLocalJetNum = 1;
    const firstJet = createOwnedJetAt(netTerritory.centerLat, netTerritory.centerLng, territoryId, 0);
    mainJetId = firstJet.id;
    jetsToSend = [serializeLocalJet(firstJet, 0)];
  }

  cameraBearingDeg = 0;
  mapController.setFollowing(true);

  mp.sendJoin(
    mp.callsign,
    {
      id: netTerritory.id,
      name: netTerritory.name,
      centerLat: netTerritory.centerLat,
      centerLng: netTerritory.centerLng,
      areaKm2: netTerritory.areaKm2,
      ring: netTerritory.ring,
    },
    jetsToSend,
    isRelocating
  );

  relocatingBase = false;
  spawnModal.classList.add('hidden');
  respawnOverlay.classList.add('hidden');
  hud.setPilotCallsign(mp.callsign);
  syncFlightControlsUI();
  syncOnlineBadge();
  if (isRelocating) {
    hud.showToast(`📍 Home base relocated to ${netTerritory.name}!`, true);
  }
  return true;
}

function handleAddWingman(): void {
  const home = ownedTerritories.values().next().value as NetTerritory | undefined;
  if (!home || ownedJets.length >= ACTIVE_GAME_CONFIG.fleet.maxOwnedJets) return;
  const idx = ownedJets.length;
  const offset = advanceCoords(home.centerLat, home.centerLng, idx * 95 + 35, 800);
  const wingman = createOwnedJetAt(offset.lat, offset.lng, home.id, 0);
  sendLocalJetSnapshot(wingman, 0);
  syncFlightControlsUI();
}

function selectMainJet(local: LocalJet): void {
  mainJetId = local.id;
  syncFlightControlsUI();
  if (mapController.isFollowing()) {
    recenterOnJet(undefined, true);
  }
}

function handleTakeOff(): void {
  const main = getMainLocalJet();
  if (!main || main.jet.flying) return;
  takeOffJet(main.jet);
  sendLocalJetSnapshot(main, 0);
  syncFlightControlsUI();
  recenterOnJet(computeZoomForScaleKm(main.jet.lat, DEFAULT_FLIGHT_SCALE_KM));
}

function findClosestOwnedLandingTerritory(local: LocalJet): NetTerritory | null {
  let best: NetTerritory | null = null;
  let bestDist = Infinity;
  for (const terr of ownedTerritories.values()) {
    const d = approxDistanceKm(local.jet.lat, local.jet.lng, terr.centerLat, terr.centerLng);
    if (d < bestDist) {
      bestDist = d;
      best = terr;
    }
  }
  return best;
}

function handleLandMainJet(): void {
  const main = getMainLocalJet();
  if (!main || !main.jet.flying) return;

  if (main.jet.landingTargetTerritoryId) {
    cancelJetLanding(main.jet);
    sendLocalJetSnapshot(main, 0);
    hud.showToast(`Landing cancelled for ${main.label}`);
    return;
  }

  const target = findClosestOwnedLandingTerritory(main);
  if (!target) {
    hud.showToast('No available owned territory to land');
    return;
  }

  setJetLandingTarget(main.jet, target.id, target.centerLat, target.centerLng);
  sendLocalJetSnapshot(main, 0);
  hud.showToast(`🛬 ${main.label} heading to ${target.name} to land`, true);
}

function resetToSignedOut(): void {
  mp.disconnect();
  currentUser = null;
  currentPingRttMs = null;
  serverOnlineCount = 0;
  ownedTerritories.clear();
  remoteTerritories.clear();
  ownedJets.length = 0;
  remoteJets.clear();
  activeMissionBotIds.clear();
  hud.clearMissionAlert();
  remoteBullets.length = 0;
  mainJetId = null;
  targetingJetId = null;
  respawnCountdownSec = 0;
  respawnOverlay.classList.add('hidden');
  sessionReplacedOverlay.classList.add('hidden');
  spawnModal.classList.add('hidden');
  pickingBaseOnMap = false;
  relocatingBase = false;
  pendingUpgradeBasePrompt = false;
  mapPickBanner.classList.add('hidden');
  mapPickBanner.classList.remove('error');
  mapCanvas.style.cursor = '';
  hud.setSignOutVisible(false);
  hud.setGuestSaveVisible(false);
  hud.setSignedOutReadout();
  refreshTerritoryLayers();
  syncFlightControlsUI();
  syncOnlineBadge();
}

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

function enterMapPickMode(): void {
  pickingBaseOnMap = true;
  spawnModal.classList.add('hidden');
  mapPickBanner.classList.remove('hidden', 'error');
  mapPickStatus.textContent = 'Click any land location on the map to place your Home Base';
  mapController.setFollowing(false);
  if (mapController.getZoom() > 9.5) {
    const c = mapController.getCenter();
    mapController.jumpToLocation(c.lng, c.lat, 5.5, 0);
  }
  mapCanvas.style.cursor = 'crosshair';
}

function exitMapPickMode(reopenSpawnModal: boolean): void {
  pickingBaseOnMap = false;
  mapPickBanner.classList.add('hidden');
  mapPickBanner.classList.remove('error');
  mapCanvas.style.cursor = '';
  if (reopenSpawnModal && (ownedTerritories.size === 0 || relocatingBase) && currentUser) {
    spawnModal.classList.remove('hidden');
    btnUseGps.disabled = false;
  }
}

btnKeepBase.addEventListener('click', () => {
  relocatingBase = false;
  spawnModal.classList.add('hidden');
  hud.showToast('✓ Keeping your current home base', true);
});

btnPickOnMap.addEventListener('click', () => {
  enterMapPickMode();
});

btnCancelMapPick.addEventListener('click', () => {
  exitMapPickMode(true);
});

btnUseGps.addEventListener('click', () => {
  if (!navigator.geolocation) {
    gpsStatus.textContent = 'Geolocation is not supported — pick a region below.';
    return;
  }
  btnUseGps.disabled = true;
  gpsStatus.textContent = 'Requesting your location…';

  const requestLocation = (attempt: number) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        gpsStatus.textContent = '';
        void establishHomeBase(pos.coords.latitude, pos.coords.longitude, 'My Location');
      },
      (err) => {
        if (err.code !== err.PERMISSION_DENIED && attempt === 1) {
          gpsStatus.textContent = 'Locking onto your location…';
          window.setTimeout(() => requestLocation(2), 400);
          return;
        }
        btnUseGps.disabled = false;
        if (err.code === err.PERMISSION_DENIED) {
          gpsStatus.textContent =
            'Location access blocked — allow location in your browser or pick a region below.';
        } else if (err.code === err.TIMEOUT) {
          gpsStatus.textContent =
            'Location timed out — click again to retry or pick a region below.';
        } else {
          gpsStatus.textContent =
            'Could not determine location — click again to retry or pick a region below.';
        }
      },
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 60_000 }
    );
  };

  requestLocation(1);
});

btnResumeTab.addEventListener('click', () => {
  btnResumeTab.blur();
  sessionReplacedOverlay.classList.add('hidden');
  mp.connect();
});

hud.updateCenterButton(true);
hud.updateOrientationButton(mapController.getMode());
syncFlightControlsUI();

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
  if (pickingBaseOnMap) {
    mapCanvas.style.cursor = 'crosshair';
    return;
  }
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

mapCanvas.addEventListener(
  'dblclick',
  (e) => {
    if (targetingJetId) return;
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
  if (e.button !== 0 || !pointerDownPos) {
    pointerDownPos = null;
    return;
  }
  const dragDist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  pointerDownPos = null;

  if (dragDist >= 6) return;

  const rect = mapCanvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;

  if (pickingBaseOnMap) {
    const picked = mapController.unproject(x, y);
    if (!isLandLocationForBase(mapController.getMapInstance(), picked.lat, picked.lng)) {
      mapPickBanner.classList.add('error');
      mapPickStatus.textContent = '⚠ Bases can only be placed on land — click a land location';
      return;
    }
    exitMapPickMode(false);
    void establishHomeBase(picked.lat, picked.lng, 'Custom Base');
    return;
  }

  if (ownedJets.length === 0) return;

  if (targetingJetId) {
    const now = performance.now();
    if (lastJetClickId === targetingJetId && now - lastJetClickMs < 360) {
      return;
    }
    const targetLocal = ownedJets.find((j) => j.id === targetingJetId);
    if (targetLocal) {
      const dest = mapController.unproject(x, y);
      const wasParked = !targetLocal.jet.flying;
      setJetWaypoint(targetLocal.jet, dest.lat, dest.lng, 5);
      sendLocalJetSnapshot(targetLocal, 0);
      if (wasParked && targetLocal.id === mainJetId) {
        syncFlightControlsUI();
      }
    }
    targetingJetId = null;
    updateCanvasCursor(x, y);
    return;
  }

  const hit = findOwnedJetAtScreen(x, y);
  if (hit) {
    const now = performance.now();
    const isDoubleClick = lastJetClickId === hit.id && now - lastJetClickMs < 360;
    lastJetClickId = hit.id;
    lastJetClickMs = now;

    if (isDoubleClick) {
      targetingJetId = hit.id;
      cursorScreen = { x, y };
      cursorWorld = mapController.unproject(x, y);
    } else if (hit.id !== mainJetId) {
      targetingJetId = null;
      selectMainJet(hit);
    } else {
      targetingJetId = targetingJetId === hit.id ? null : hit.id;
      if (targetingJetId) {
        cursorScreen = { x, y };
        cursorWorld = mapController.unproject(x, y);
      }
    }
    updateCanvasCursor(x, y);
  }
});

window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement | null;
  const tag = target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
    return;
  }

  const key = e.key.toLowerCase();
  const main = getMainLocalJet();
  if (key === 'escape' && isIntelModalOpen()) {
    closeIntelModal();
    return;
  }
  if (isIntelModalOpen()) {
    return;
  }
  if (key === 'escape' && hangarModal.isOpen()) {
    hangarModal.close();
  } else if (key === 'escape' && pickingBaseOnMap) {
    exitMapPickMode(true);
  } else if (key === 'escape' && targetingJetId) {
    targetingJetId = null;
    mapCanvas.style.cursor = '';
  } else if (
    key === 'h' &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.repeat &&
    currentUser &&
    spawnModal.classList.contains('hidden')
  ) {
    e.preventDefault();
    hangarModal.toggle();
  } else if (
    key === 's' &&
    e.shiftKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.repeat &&
    currentUser &&
    spawnModal.classList.contains('hidden')
  ) {
    e.preventDefault();
    cycleMainJet();
  } else if (key === ' ' && !e.repeat && main && !main.jet.flying) {
    e.preventDefault();
    flightInput.suppressSpaceBoostUntilRelease();
    handleTakeOff();
  } else if (key === 'l' && !e.repeat && main && main.jet.flying) {
    handleLandMainJet();
  } else if (key === 'c' && !e.repeat) {
    recenterOnJet();
  } else if (key === 'v' && !e.repeat) {
    mapController.toggleMode();
    hud.updateOrientationButton(mapController.getMode());
  } else if (key === 'enter' && !e.repeat && currentUser && spawnModal.classList.contains('hidden')) {
    e.preventDefault();
    e.stopPropagation();
    hud.focusChatInput();
  } else if (key === '+' || key === '=') {
    mapController.zoomBy(0.5);
  } else if (key === '-') {
    mapController.zoomBy(-0.5);
  }
});

function stepRemoteJets(dt: number, nowWallMs: number): void {
  for (const rj of remoteJets.values()) {
    rj.muzzleFlashSec = Math.max(0, rj.muzzleFlashSec - dt);
    rj.hitFlashSec = Math.max(0, rj.hitFlashSec - dt);
    rj.boostIgnitionSec = Math.max(0, rj.boostIgnitionSec - dt);

    const jet = rj.jet;
    if (!jet.flying) {
      jet.lat = rj.targetLat;
      jet.lng = rj.targetLng;
      jet.headingDeg = rj.targetHeadingDeg;
      jet.speedKmh = 0;
      jet.bankDeg = 0;
      rj.lastPacketMs = nowWallMs;
      continue;
    }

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
    rj.lastPacketMs = Math.min(nowWallMs, rj.lastPacketMs + dt * 1000);

    const blend = 1 - Math.exp(-REMOTE_BLEND_RATE * dt);
    const headingDelta = shortestAngleDeltaDeg(jet.headingDeg, rj.targetHeadingDeg);
    jet.headingDeg = wrapHeadingDeg(jet.headingDeg + headingDelta * blend);
    jet.speedKmh += (rj.targetSpeedKmh - jet.speedKmh) * blend;

    const targetBank = Math.max(-24, Math.min(24, (rj.turnRateDegPerSec / 75) * 24));
    jet.bankDeg += (targetBank - jet.bankDeg) * (1 - Math.exp(-12 * dt));

    jet.lat += (rj.targetLat - jet.lat) * blend;
    const lngDiff = shortestLngDelta(jet.lng, rj.targetLng);
    jet.lng += lngDiff * blend;
    if (jet.lng > 180) jet.lng -= 360;
    if (jet.lng < -180) jet.lng += 360;

    appendTrailPoint(jet.trail, jet.lat, jet.lng);
  }
}

let currentPingRttMs: number | null = null;
let lastSimWallMs = Date.now();
let lastFramePerfMs = 0;
let fpsWindowStartMs = 0;
let fpsFrameCount = 0;
let currentFps = 60;

// Pre-allocated scratch buffers reused every frame (zero GC churn at 60 FPS)
const frameBulletsBuf: Bullet[] = [];
const frameMinimapBuf: MinimapPoint[] = [];
const frameRenderItemsBuf: RenderJetItem[] = [];
const frameTargetingState = {
  selectedJetId: null as string | null,
  cursorScreen: null as ScreenPoint | null,
  cursorWorld: null as { lat: number; lng: number } | null,
};
const projectPoint = (lng: number, lat: number): ScreenPoint => mapController.project(lng, lat);

let overlaySyncedOnMapRender = false;

function renderFlightOverlayNow(nowMs: number): void {
  frameBulletsBuf.length = 0;
  for (let i = 0; i < ownedJets.length; i++) {
    const bullets = ownedJets[i].gun.bullets;
    for (let j = 0; j < bullets.length; j++) {
      frameBulletsBuf.push(bullets[j]);
    }
  }
  for (let i = 0; i < remoteBullets.length; i++) {
    frameBulletsBuf.push(remoteBullets[i]);
  }

  frameRenderItemsBuf.length = 0;
  for (let i = 0; i < ownedJets.length; i++) {
    const local = ownedJets[i];
    frameRenderItemsBuf.push({
      id: local.id,
      label: `${mp.callsign} • ${local.label}`,
      jet: local.jet,
      isOwned: true,
      isMain: local.id === mainJetId,
      muzzleFlashSec: local.gun.muzzleFlashSec,
      hitFlashSec: local.hitFlashSec,
      boostIgnitionSec: local.boostIgnitionSec,
      aircraftId: local.aircraftId,
      skinId: local.skinId,
    });
  }
  for (const rj of remoteJets.values()) {
    frameRenderItemsBuf.push({
      id: rj.id,
      label: rj.label,
      jet: rj.jet,
      isOwned: false,
      isMain: false,
      muzzleFlashSec: rj.muzzleFlashSec,
      hitFlashSec: rj.hitFlashSec,
      boostIgnitionSec: rj.boostIgnitionSec,
      aircraftId: rj.aircraftId,
      skinId: rj.skinId,
    });
  }

  frameTargetingState.selectedJetId = targetingJetId;
  frameTargetingState.cursorScreen = cursorScreen;
  frameTargetingState.cursorWorld = cursorWorld;

  overlay.render(
    frameRenderItemsBuf,
    cameraBearingDeg,
    projectPoint,
    frameTargetingState,
    frameBulletsBuf,
    hitEffects,
    nowMs
  );
  overlaySyncedOnMapRender = true;
}

// Phase-lock #flight-canvas to MapLibre's exact WebGL render pass (zero 1-frame jet-vs-map jitter)
mapController.onRender(() => {
  if (!mapController.isFollowing()) {
    cameraBearingDeg = mapController.getBearing();
  }
  renderFlightOverlayNow(performance.now());
});

function snapRemoteJetsToLive(nowWallMs: number): void {
  for (const rj of remoteJets.values()) {
    const jet = rj.jet;
    if (!jet.flying) {
      jet.lat = rj.targetLat;
      jet.lng = rj.targetLng;
      jet.headingDeg = rj.targetHeadingDeg;
      jet.speedKmh = 0;
      jet.bankDeg = 0;
      continue;
    }
    const elapsedSec = Math.min(
      MAX_REMOTE_RETURN_EXTRAP_SEC,
      Math.max(0, (nowWallMs - rj.lastPacketMs) / 1000)
    );
    const live = extrapolateKinematicPose(
      {
        lat: rj.targetLat,
        lng: rj.targetLng,
        headingDeg: rj.targetHeadingDeg,
        speedKmh: rj.targetSpeedKmh,
        turnRateDegPerSec: rj.turnRateDegPerSec,
        flying: true,
      },
      elapsedSec
    );
    const jumpedKm = approxDistanceKm(jet.lat, jet.lng, live.lat, live.lng);
    rj.targetLat = live.lat;
    rj.targetLng = live.lng;
    rj.targetHeadingDeg = live.headingDeg;
    rj.lastPacketMs = nowWallMs;

    jet.lat = live.lat;
    jet.lng = live.lng;
    jet.headingDeg = live.headingDeg;
    jet.speedKmh = rj.targetSpeedKmh;
    if (jumpedKm > 1.0) {
      jet.trail = [{ lat: live.lat, lng: live.lng }];
    }
  }
}

function stepWorldSimulation(
  dt: number,
  nowWallMs: number,
  turnAxis: -1 | 0 | 1,
  throttleAxis: -1 | 0 | 1,
  firing: boolean,
  boosting: boolean,
  allowHeartbeat: boolean
): void {
  if (respawnCountdownSec > 0 && !respawningInProgress) {
    respawnCountdownSec = Math.max(0, respawnCountdownSec - dt);
    respawnCountdownEl.textContent = `Deploying fresh base in ${Math.ceil(respawnCountdownSec)}s…`;
    if (respawnCountdownSec <= 0 && originRegion) {
      respawningInProgress = true;
      respawnCountdownEl.textContent = 'Deploying fresh base…';
      void establishHomeBase(originRegion.lat, originRegion.lng, originRegion.name).finally(() => {
        respawningInProgress = false;
      });
    }
  }

  for (const local of ownedJets) {
    local.hitFlashSec = Math.max(0, local.hitFlashSec - dt);
    local.boostIgnitionSec = Math.max(0, local.boostIgnitionSec - dt);
    const isMain = local.id === mainJetId;
    const localTurn: -1 | 0 | 1 = isMain ? turnAxis : 0;
    if (isMain && local.jet.flying && throttleAxis !== 0) {
      setJetThrottleSpeed(local.jet, local.jet.throttleSpeedKmh + throttleAxis * 2500 * dt);
    }
    const prevBoostPhase = local.jet.boostPhase;
    stepJet(local.jet, localTurn, dt, isMain && boosting);
    if (local.jet.flying && prevBoostPhase !== 'boosting' && local.jet.boostPhase === 'boosting') {
      local.boostIgnitionSec = AFTERBURNER_IGNITION_DURATION_SEC;
    }

    if (local.jet.flying && local.jet.landingTargetTerritoryId) {
      const targetTerr = ownedTerritories.get(local.jet.landingTargetTerritoryId);
      if (!targetTerr) {
        cancelJetLanding(local.jet);
        if (isMain) {
          hud.showToast('Landing aborted — territory lost');
        }
      } else {
        const distKm = approxDistanceKm(
          local.jet.lat,
          local.jet.lng,
          targetTerr.centerLat,
          targetTerr.centerLng
        );
        if (distKm <= 0.35) {
          local.jet.lat = targetTerr.centerLat;
          local.jet.lng = targetTerr.centerLng;
          landJetAtTerritory(local.jet, targetTerr.id, true);
          sendLocalJetSnapshot(local, 0);
          if (isMain) {
            syncFlightControlsUI();
            const repairNote = local.jet.hp < local.jet.maxHp ? ' — repairing +10 HP/s' : '';
            hud.showToast(`🛬 ${local.label} landed at ${targetTerr.name}${repairNote}`, true);
          }
        }
      }
    }

    const firedBullet = stepGun(local.gun, local.jet, isMain && firing, dt);
    if (firedBullet) {
      // Ensure server has our freshest nose pose right as we fire
      if (allowHeartbeat && nowWallMs - local.lastSentMs >= 30) {
        sendLocalJetSnapshot(local, localTurn);
      }
      mp.sendShotFired({
        jetId: local.id,
        lat: firedBullet.lat,
        lng: firedBullet.lng,
        headingDeg: firedBullet.headingDeg,
        speedKmh: firedBullet.speedKmh,
        timestampMs: nowWallMs,
        ...(currentPingRttMs !== null ? { rttMs: currentPingRttMs } : {}),
      });
    }

    // 0ms client-side hit prediction: consume local bullets on visual impact and flash instant spark
    // (Server remains 100% authoritative for HP, damage numbers, and kills)
    if (local.gun.bullets.length > 0 && remoteJets.size > 0) {
      for (let bi = local.gun.bullets.length - 1; bi >= 0; bi--) {
        const b = local.gun.bullets[bi];
        for (const rj of remoteJets.values()) {
          if (!rj.jet.flying || rj.jet.hp <= 0) continue;
          const hitCheck = segmentIntersectsJetHitbox(
            rj.jet.lat,
            rj.jet.lng,
            rj.jet.headingDeg,
            CLIENT_PREDICT_HITBOX_HALF_LEN_KM,
            CLIENT_PREDICT_HITBOX_HALF_WID_KM,
            b.prevLat,
            b.prevLng,
            b.lat,
            b.lng
          );
          if (hitCheck.hit) {
            const impactLat = b.prevLat + (b.lat - b.prevLat) * hitCheck.tHit;
            const impactLng = b.prevLng + shortestLngDelta(b.prevLng, b.lng) * hitCheck.tHit;
            local.gun.bullets.splice(bi, 1);
            rj.hitFlashSec = 0.14;
            rj.lastPredictedHitMs = nowWallMs;
            hitEffects.push({
              lat: impactLat,
              lng: impactLng,
              damage: 0,
              destroyed: false,
              ageSec: 0,
              durationSec: 0.28,
              predicted: true,
            });
            break;
          }
        }
      }
    }

    if (allowHeartbeat) {
      const wpKey = waypointKey(local.jet);
      const stateChanged =
        localTurn !== local.lastSentTurnAxis ||
        local.jet.flying !== local.lastSentFlying ||
        local.jet.boostPhase !== local.lastSentBoostPhase ||
        wpKey !== local.lastSentWaypointKey ||
        Math.abs(Math.round(local.jet.throttleSpeedKmh) - local.lastSentThrottleKmh) >= 50;
      const syncIntervalMs = isMain ? MAIN_JET_SYNC_INTERVAL_MS : WINGMAN_JET_SYNC_INTERVAL_MS;
      const heartbeatDue = local.jet.flying && nowWallMs - local.lastSentMs >= syncIntervalMs;

      if (stateChanged || heartbeatDue) {
        sendLocalJetSnapshot(local, localTurn);
      }
    }
  }

  stepRemoteJets(dt, nowWallMs);
  stepBullets(remoteBullets, dt);
  for (let i = hitEffects.length - 1; i >= 0; i--) {
    hitEffects[i].ageSec += dt;
    if (hitEffects[i].ageSec >= hitEffects[i].durationSec) {
      hitEffects.splice(i, 1);
    }
  }
}

// Keep flying jets advancing and broadcasting while the browser tab/window is hidden
window.setInterval(() => {
  if (!document.hidden) return;
  const nowWall = Date.now();
  const elapsedSec = (nowWall - lastSimWallMs) / 1000;
  if (elapsedSec < 0.05) return;
  lastSimWallMs = nowWall;

  runWallClockSubsteps(elapsedSec, (subDt) => {
    stepWorldSimulation(subDt, nowWall, 0, 0, false, false, false);
  });

  // Send one fresh snapshot per flying jet after the hidden-tab catch-up burst
  for (const local of ownedJets) {
    if (local.jet.flying) {
      sendLocalJetSnapshot(local, 0);
    }
  }
}, 250);

// On tab return, fast-forward any missed local physics and snap remote jets & camera immediately
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    lastSimWallMs = Date.now();
    lastFramePerfMs = performance.now();
    return;
  }
  const nowWall = Date.now();
  const elapsedSec = (nowWall - lastSimWallMs) / 1000;
  lastSimWallMs = nowWall;
  lastFramePerfMs = performance.now();

  if (elapsedSec > 0.05) {
    runWallClockSubsteps(elapsedSec, (subDt) => {
      stepWorldSimulation(subDt, nowWall, 0, 0, false, false, false);
    });
    for (const local of ownedJets) {
      if (local.jet.flying) {
        sendLocalJetSnapshot(local, 0);
      }
    }
  }

  snapRemoteJetsToLive(nowWall);

  const main = getMainLocalJet();
  if (main && main.jet.flying && mapController.isFollowing() && !recenterAnim) {
    cameraBearingDeg = mapController.getMode() === 'nose-up' ? main.jet.headingDeg : 0;
    mapController.setFlightCamera(main.jet.lng, main.jet.lat, cameraBearingDeg);
  }
});

function frame(nowMs: number): void {
  const nowWall = Date.now();
  // Use monotonic sub-ms rAF timestamp for smooth dt (avoids Date.now() 1ms integer jitter)
  const elapsedSec =
    lastFramePerfMs > 0
      ? Math.max(0.001, (nowMs - lastFramePerfMs) / 1000)
      : Math.max(0.001, (nowWall - lastSimWallMs) / 1000);
  lastFramePerfMs = nowMs;
  lastSimWallMs = nowWall;

  // Live 500ms windowed FPS meter
  if (fpsWindowStartMs === 0) {
    fpsWindowStartMs = nowMs;
  }
  fpsFrameCount++;
  const fpsElapsedMs = nowMs - fpsWindowStartMs;
  if (fpsElapsedMs >= 500) {
    currentFps = (fpsFrameCount * 1000) / fpsElapsedMs;
    hud.updateFps(currentFps);
    fpsWindowStartMs = nowMs;
    fpsFrameCount = 0;
  }

  const turnAxis = flightInput.getTurnAxis();
  const throttleAxis = flightInput.getThrottleAxis();
  const firing = flightInput.isFiring();
  const boosting = flightInput.isBoosting();

  if (elapsedSec <= 0.06) {
    stepWorldSimulation(
      Math.min(0.05, elapsedSec),
      nowWall,
      turnAxis,
      throttleAxis,
      firing,
      boosting,
      true
    );
  } else {
    runWallClockSubsteps(elapsedSec, (subDt) => {
      stepWorldSimulation(subDt, nowWall, turnAxis, throttleAxis, firing, boosting, false);
    });
    for (const local of ownedJets) {
      if (local.jet.flying) {
        const isMain = local.id === mainJetId;
        sendLocalJetSnapshot(local, isMain ? turnAxis : 0);
      }
    }
  }

  const dt = Math.min(0.05, elapsedSec);
  let cameraMoved = false;

  const main = getMainLocalJet();
  if (main) {
    const jet = main.jet;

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

        const baseZoom =
          recenterAnim.startZoom + (recenterAnim.endZoom - recenterAnim.startZoom) * e;
        const camZoom = Math.max(3, baseZoom - recenterAnim.zoomDip * Math.sin(Math.PI * u));

        cameraBearingDeg = wrapHeadingDeg(
          recenterAnim.startBearing +
            shortestAngleDeltaDeg(recenterAnim.startBearing, targetBearing) * e
        );

        cameraMoved = mapController.setFlightCamera(camLng, camLat, cameraBearingDeg, camZoom);

        if (u >= 1) {
          recenterAnim = null;
        }
      } else if (jet.flying) {
        const bearingDelta = shortestAngleDeltaDeg(cameraBearingDeg, targetBearing);
        const bearingBlend = 1 - Math.exp(-12 * dt);
        cameraBearingDeg = wrapHeadingDeg(cameraBearingDeg + bearingDelta * bearingBlend);
        cameraMoved = mapController.setFlightCamera(jet.lng, jet.lat, cameraBearingDeg);
      } else {
        cameraBearingDeg = mapController.getBearing();
      }
    } else {
      recenterAnim = null;
      cameraBearingDeg = mapController.getBearing();
    }
  } else {
    cameraBearingDeg = mapController.getBearing();
  }

  hud.updateMainFrameHud({
    main,
    ownedJets,
    targetingJetId,
    cameraBearingDeg,
    respawnCountdownSec,
    nowMs,
  });

  hud.updateLeaderboard({
    nowMs,
    selfPlayerId: currentUser ? mp.playerId || currentUser.id : null,
    selfCallsign: currentUser ? mp.callsign || currentUser.callsign : null,
    ownedZonesCount: ownedTerritories.size,
    ownedJets,
    remoteTerritories: remoteTerritories.values(),
    remoteJets: remoteJets.values(),
  });
  hud.updateFleetList(ownedJets, main, nowMs);

  if (activeMissionBotIds.size > 0 && main) {
    let closestBot: RemoteJet | null = null;
    let closestDist = Infinity;
    for (const botId of activeMissionBotIds) {
      const rj = remoteJets.get(botId);
      if (!rj) continue;
      const d = approxDistanceKm(main.jet.lat, main.jet.lng, rj.jet.lat, rj.jet.lng);
      if (d < closestDist) {
        closestDist = d;
        closestBot = rj;
      }
    }
    if (closestBot) {
      hud.updateMissionTelemetry({
        bearingDeg: bearingDegBetween(
          main.jet.lat,
          main.jet.lng,
          closestBot.jet.lat,
          closestBot.jet.lng
        ),
        distanceKm: closestDist,
        callsign: closestBot.ownerCallsign,
        cameraBearingDeg,
      });
    }
  }

  frameMinimapBuf.length = 0;
  for (const t of ownedTerritories.values()) {
    frameMinimapBuf.push({ lat: t.centerLat, lng: t.centerLng, kind: 'owned-zone' });
  }
  for (const t of remoteTerritories.values()) {
    frameMinimapBuf.push({ lat: t.centerLat, lng: t.centerLng, kind: 'enemy-zone' });
  }
  for (const rj of remoteJets.values()) {
    frameMinimapBuf.push({ lat: rj.jet.lat, lng: rj.jet.lng, kind: 'enemy-jet' });
  }
  for (let i = 0; i < ownedJets.length; i++) {
    const local = ownedJets[i];
    frameMinimapBuf.push({
      lat: local.jet.lat,
      lng: local.jet.lng,
      kind: local.id === mainJetId ? 'main-jet' : 'owned-jet',
    });
  }
  const mapCenter = mapController.getCenter();
  if (main) {
    mapController.prefetchAhead(
      main.jet.lat,
      main.jet.lng,
      main.jet.headingDeg,
      main.jet.flying ? main.jet.speedKmh : 0,
      nowMs
    );
  }
  worldMinimap.render(frameMinimapBuf, mapController.getBounds(), mapCenter.lat, mapCenter.lng, nowMs);

  if (targetingJetId && cursorScreen) {
    cursorWorld = mapController.unproject(cursorScreen.x, cursorScreen.y);
  }

  // If the camera did not trigger a MapLibre repaint (e.g. parked or stationary free-cam),
  // draw the flight overlay directly so animations/bullets/repair pulses still run at 60 FPS.
  if (!cameraMoved || !overlaySyncedOnMapRender) {
    renderFlightOverlayNow(nowMs);
  }
  overlaySyncedOnMapRender = false;

  requestAnimationFrame(frame);
}

void authModal.bootstrap();
requestAnimationFrame(frame);

(window as unknown as Record<string, unknown>).__globejetState = {
  getState: () => {
    const main = getMainLocalJet();
    return {
      connected: mp.isConnected(),
      playerId: mp.playerId,
      callsign: mp.callsign,
      mainJetId,
      targetingJetId,
      ownedZonesCount: ownedTerritories.size,
      remoteZonesCount: remoteTerritories.size,
      ownedJetsCount: ownedJets.length,
      remoteJetsCount: remoteJets.size,
      respawnCountdownSec,
      boostIgnitionSec: main?.boostIgnitionSec ?? 0,
      jet: main?.jet ?? null,
      mode: mapController.getMode(),
      following: mapController.isFollowing(),
      activeAircraftId,
      activeSkinId,
      fps: Math.round(currentFps),
    };
  },
};
