import './style.css';
import { TerrainMapController } from './mapController';
import {
  BOOST_BONUS_KMH,
  BOOST_DURATION_SEC,
  cancelJetLanding,
  createParkedJet,
  CRUISE_SPEED_KMH,
  getJetTurnRate,
  JetState,
  landJetAtTerritory,
  MAX_CRUISE_SPEED_KMH,
  MIN_CRUISE_SPEED_KMH,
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
import { buildMapSnappedTerritory, FALLBACK_REGIONS } from './territoryRegion';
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
import type { AuthMeResponse, AuthUser, NetJetState, NetTerritory } from './netProtocol';

interface LocalJet {
  id: string;
  label: string;
  parentTerritoryId: string;
  jet: JetState;
  gun: GunState;
  hitFlashSec: number;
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

const authModal = document.getElementById('auth-modal')!;
const tabSignin = document.getElementById('tab-signin') as HTMLButtonElement;
const tabRegister = document.getElementById('tab-register') as HTMLButtonElement;
const authForm = document.getElementById('auth-form') as HTMLFormElement;
const authCallsignWrap = document.getElementById('auth-callsign-wrap')!;
const authCallsignInput = document.getElementById('auth-callsign') as HTMLInputElement;
const authEmailInput = document.getElementById('auth-email') as HTMLInputElement;
const authPasswordInput = document.getElementById('auth-password') as HTMLInputElement;
const authErrorEl = document.getElementById('auth-error')!;
const btnAuthSubmit = document.getElementById('btn-auth-submit') as HTMLButtonElement;
const btnGoogleAuth = document.getElementById('btn-google-auth') as HTMLButtonElement;
const googleHintEl = document.getElementById('google-hint')!;

const spawnModal = document.getElementById('spawn-modal')!;
const btnUseGps = document.getElementById('btn-use-gps') as HTMLButtonElement;
const gpsStatus = document.getElementById('gps-status')!;
const regionGrid = document.getElementById('region-grid')!;

const hudLeftStack = document.getElementById('hud-left-stack')!;
const hudTopLeft = document.getElementById('hud-top-left')!;
const fleetListCard = document.getElementById('fleet-list-card')!;
const fleetListEl = document.getElementById('fleet-list')!;
const fleetCountEl = document.getElementById('fleet-count')!;
const hudOnline = document.getElementById('hud-online')!;
const hudOnlineDot = document.getElementById('hud-online-dot')!;
const cmdCompassBtn = document.getElementById('cmd-compass-btn') as HTMLButtonElement;
const cmdCompassTape = document.getElementById('cmd-compass-tape')!;
const cmdClockTime = document.getElementById('cmd-clock-time')!;
const cmdClockTz = document.getElementById('cmd-clock-tz')!;
const btnCmdSettings = document.getElementById('btn-cmd-settings') as HTMLButtonElement;
const btnCmdStats = document.getElementById('btn-cmd-stats') as HTMLButtonElement;
const cmdSettingsPopover = document.getElementById('cmd-settings-popover')!;
const popRecenter = document.getElementById('pop-recenter') as HTMLButtonElement;
const popToggleOrientation = document.getElementById('pop-toggle-orientation') as HTMLButtonElement;
const hudPilot = document.getElementById('hud-pilot')!;
const hudZones = document.getElementById('hud-zones')!;
const hudJet = document.getElementById('hud-jet')!;
const hudHp = document.getElementById('hud-hp')!;
const hudHpFill = document.getElementById('hud-hp-fill')!;
const hudStatusDot = document.getElementById('hud-status-dot')!;
const btnDeleteJet = document.getElementById('btn-delete-jet') as HTMLButtonElement;
const hudJetIcon = document.getElementById('hud-jet-icon')!;
const hudState = document.getElementById('hud-state')!;
const hudSpeed = document.getElementById('hud-speed')!;
const hudAmmo = document.getElementById('hud-ammo')!;
const leaderboardList = document.getElementById('leaderboard-list')!;
const btnLeaderboardToggle = document.getElementById('btn-leaderboard-toggle') as HTMLButtonElement;
const lbChevron = document.getElementById('lb-chevron')!;
const eventCard = document.getElementById('event-card')!;
const eventTitle = document.getElementById('event-title')!;
const eventSub = document.getElementById('event-sub')!;
const eventTimer = document.getElementById('event-timer')!;
const eventProgressFill = document.getElementById('event-progress-fill')!;
const minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
const combatToast = document.getElementById('combat-toast')!;
const respawnOverlay = document.getElementById('respawn-overlay')!;
const respawnCountdownEl = document.getElementById('respawn-countdown')!;
const sessionReplacedOverlay = document.getElementById('session-replaced-overlay')!;
const btnResumeTab = document.getElementById('btn-resume-tab') as HTMLButtonElement;

const btnCenterJet = document.getElementById('btn-center-jet')!;
const centerLabel = document.getElementById('center-label')!;
const btnOrientation = document.getElementById('btn-orientation')!;
const orientationLabel = document.getElementById('orientation-label')!;
const compassArrow = document.getElementById('compass-arrow')!;
const btnAddWingman = document.getElementById('btn-add-wingman') as HTMLButtonElement;
const btnSignOut = document.getElementById('btn-sign-out') as HTMLButtonElement;
const btnZoomIn = document.getElementById('btn-zoom-in')!;
const btnZoomOut = document.getElementById('btn-zoom-out')!;

const btnTakeoff = document.getElementById('btn-takeoff') as HTMLButtonElement;
const throttleBar = document.getElementById('throttle-bar')!;
const btnSpeedDown = document.getElementById('btn-speed-down') as HTMLButtonElement;
const throttleSlider = document.getElementById('throttle-slider') as HTMLInputElement;
const btnSpeedUp = document.getElementById('btn-speed-up') as HTMLButtonElement;
const throttleReadout = document.getElementById('throttle-readout')!;
const steerRow = document.getElementById('steer-row')!;
const btnBankLeft = document.getElementById('btn-bank-left')!;
const btnFire = document.getElementById('btn-fire') as HTMLButtonElement;
const btnBoost = document.getElementById('btn-boost') as HTMLButtonElement;
const btnLand = document.getElementById('btn-land') as HTMLButtonElement;
const btnBankRight = document.getElementById('btn-bank-right')!;

const ownedJets: LocalJet[] = [];
let mainJetId: string | null = null;
let targetingJetId: string | null = null;
let nextLocalJetNum = 1;
let nextTerritorySeq = 1;

const ownedTerritories = new Map<string, NetTerritory>();
const remoteTerritories = new Map<string, NetTerritory>();
const remoteJets = new Map<string, RemoteJet>();
const remoteBullets: Bullet[] = [];
const hitEffects: HitEffect[] = [];

let originRegion: { lat: number; lng: number; name: string } | null = null;
let respawnCountdownSec = 0;
let respawningInProgress = false;
let combatToastTimer: number | null = null;
let currentUser: AuthUser | null = null;
let authMode: 'signin' | 'register' = 'signin';
let googleAuthEnabled = false;
let serverOnlineCount = 0;

let cursorScreen: ScreenPoint | null = null;
let cursorWorld: { lat: number; lng: number } | null = null;
let pointerDownPos: ScreenPoint | null = null;
let lastJetClickId: string | null = null;
let lastJetClickMs = 0;

function showCombatToast(message: string, victory = false): void {
  combatToast.textContent = message;
  combatToast.classList.toggle('victory', victory);
  combatToast.classList.remove('hidden');
  if (combatToastTimer !== null) {
    clearTimeout(combatToastTimer);
  }
  combatToastTimer = window.setTimeout(() => {
    combatToast.classList.add('hidden');
    combatToastTimer = null;
  }, 3200);
}

function getMainLocalJet(): LocalJet | null {
  if (!mainJetId) return ownedJets[0] ?? null;
  return ownedJets.find((j) => j.id === mainJetId) ?? ownedJets[0] ?? null;
}

function refreshTerritoryLayers(): void {
  mapController.renderOwnedTerritories(Array.from(ownedTerritories.values()));
  mapController.renderRemoteTerritories(Array.from(remoteTerritories.values()));
  hudZones.textContent = String(ownedTerritories.size);
}

const COMPASS_PX_PER_DEG = 3;
const COMPASS_LABELS: Record<number, string> = {
  0: 'N',
  45: 'NE',
  90: 'E',
  135: 'SE',
  180: 'S',
  225: 'SW',
  270: 'W',
  315: 'NW',
};

function initCompassTape(): void {
  const frag = document.createDocumentFragment();
  for (let deg = -180; deg <= 540; deg += 5) {
    const wrapped = ((deg % 360) + 360) % 360;
    const isMajor = wrapped % 15 === 0;
    const labelText = COMPASS_LABELS[wrapped];
    const x = (deg + 180) * COMPASS_PX_PER_DEG;

    const tick = document.createElement('div');
    tick.className = isMajor ? 'cmd-tick major' : 'cmd-tick';
    tick.style.left = `${x}px`;
    frag.appendChild(tick);

    if (labelText) {
      const label = document.createElement('span');
      const isCardinal = wrapped % 90 === 0;
      label.className = isCardinal ? 'cmd-tick-label cardinal' : 'cmd-tick-label';
      label.textContent = labelText;
      label.style.left = `${x}px`;
      frag.appendChild(label);
    }
  }
  cmdCompassTape.appendChild(frag);
}

function updateCompassTape(headingDeg: number): void {
  const h = wrapHeadingDeg(headingDeg);
  const x = (h + 180) * COMPASS_PX_PER_DEG;
  cmdCompassTape.style.transform = `translate3d(${(-x).toFixed(1)}px, 0, 0)`;
}

function updateCommandClock(): void {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  cmdClockTime.textContent = `${hh}:${mm}`;

  const offsetMin = -now.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const tzH = Math.floor(absMin / 60);
  const tzM = absMin % 60;
  cmdClockTz.textContent =
    tzM === 0 ? `UTC${sign}${tzH}` : `UTC${sign}${tzH}:${String(tzM).padStart(2, '0')}`;
}

function updateOnlineBadge(): void {
  hudOnlineDot.classList.remove('live', 'warn');
  hudOnline.classList.remove('live');
  if (!currentUser) {
    hudOnline.textContent = 'SIGN IN';
    return;
  }
  if (mp.isReplacedByOtherTab()) {
    hudOnline.textContent = 'IN ANOTHER TAB';
    hudOnlineDot.classList.add('warn');
    return;
  }
  if (!mp.isConnected()) {
    hudOnline.textContent = 'CONNECTING…';
    hudOnlineDot.classList.add('warn');
    return;
  }
  const totalOnline = Math.max(1, serverOnlineCount);
  const unit = totalOnline === 1 ? 'PLAYER' : 'PLAYERS';
  hudOnline.textContent = `ONLINE • ${totalOnline} ${unit}`;
  hudOnline.classList.add('live');
  hudOnlineDot.classList.add('live');
}

initCompassTape();
updateCompassTape(0);
updateCommandClock();
window.setInterval(updateCommandClock, 10_000);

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
const worldMinimap = new WorldMinimap(
  minimapCanvas,
  (lng, lat) => {
    mapController.setFollowing(false);
    // Pick exact latitude-adjusted zoom where MapLibre's 120px metric scale bar reads "50 km" (~500 m/px)
    const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
    const zoomFor50KmScale = Math.max(3, Math.min(16.5, Math.log2((78271.517 * cosLat) / 500)));
    mapController.jumpToLocation(lng, lat, zoomFor50KmScale, 0);
  },
  () => {
    recenterOnJet();
  }
);

let lastLeaderboardUpdateMs = 0;
let lastFleetListUpdateMs = 0;

function formatJetShortState(jet: JetState): { text: string; parked: boolean; dot: 'online' | 'warn' | 'danger' | 'idle' } {
  const hpRatio = jet.maxHp > 0 ? jet.hp / jet.maxHp : 0;
  let dot: 'online' | 'warn' | 'danger' | 'idle' = 'idle';
  if (hpRatio <= 0.3 || jet.boostPhase === 'cooldown') {
    dot = 'danger';
  } else if (jet.boostPhase === 'boosting' || jet.waypoint?.phase === 'landing') {
    dot = 'warn';
  } else if (jet.flying) {
    dot = 'online';
  }

  if (!jet.flying) {
    if (jet.hp < jet.maxHp) return { text: 'REPAIRING', parked: true, dot };
    return { text: 'PARKED', parked: true, dot };
  }
  if (jet.waypoint?.phase === 'landing') return { text: 'LANDING', parked: false, dot };
  if (jet.boostPhase === 'boosting') return { text: 'BOOST', parked: false, dot };
  if (jet.boostPhase === 'cooldown') return { text: 'COOLING', parked: false, dot };
  if (jet.waypoint?.phase === 'orbiting') return { text: 'ORBITING', parked: false, dot };
  if (jet.waypoint?.phase === 'enroute') return { text: 'AUTOPILOT', parked: false, dot };
  return { text: 'AIRBORNE', parked: false, dot };
}

function createDeleteTrashSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute(
    'd',
    'M2.5 4.2h11M5.8 4.2V2.9a.7.7 0 0 1 .7-.7h3a.7.7 0 0 1 .7.7v1.3M12 4.2l-.6 8.3a1.2 1.2 0 0 1-1.2 1.1H5.8a1.2 1.2 0 0 1-1.2-1.1L4 4.2'
  );
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.35');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

function deleteParkedJet(jetId: string): void {
  const idx = ownedJets.findIndex((j) => j.id === jetId);
  if (idx < 0) return;
  const target = ownedJets[idx];
  if (target.jet.flying) {
    showCombatToast(`Land ${target.label} before deleting it`);
    return;
  }
  if (ownedJets.length <= 1) {
    showCombatToast('Cannot delete your last plane');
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
  updateFlightControlsUI();
  updateFleetList(performance.now(), true);
  updateLeaderboard(performance.now(), true);
  if (wasMain && mainJetId) {
    recenterOnJet();
  }
  showCombatToast(`🗑 Deleted parked plane ${target.label}`);
}

function updateFleetList(nowMs: number, force = false): void {
  if (!force && nowMs - lastFleetListUpdateMs < 250) return;
  lastFleetListUpdateMs = nowMs;

  const main = getMainLocalJet();
  const others = ownedJets.filter((j) => j.id !== main?.id);

  if (others.length === 0) {
    fleetListCard.classList.add('hidden');
    if (fleetListEl.childElementCount > 0) {
      fleetListEl.innerHTML = '';
    }
    fleetCountEl.textContent = '0';
    return;
  }

  fleetListCard.classList.remove('hidden');
  fleetCountEl.textContent = String(others.length);

  // Reuse existing rows in place when the list of IDs hasn't changed so clicks never drop at 60 FPS
  const currentIds = Array.from(fleetListEl.children).map((el) => (el as HTMLElement).dataset.jetId ?? '');
  const nextIds = others.map((j) => j.id);
  const structureChanged =
    currentIds.length !== nextIds.length || currentIds.some((id, i) => id !== nextIds[i]);

  if (structureChanged) {
    fleetListEl.innerHTML = '';
    for (const item of others) {
      const wrap = document.createElement('div');
      wrap.className = 'fleet-row-wrap';
      wrap.dataset.jetId = item.id;
      wrap.setAttribute('role', 'listitem');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fleet-row';
      btn.title = `Switch to ${item.label} and travel to it`;

      const dot = document.createElement('span');
      dot.className = 'fleet-row-dot';

      const label = document.createElement('span');
      label.className = 'fleet-row-label';
      label.textContent = item.label;

      const state = document.createElement('span');
      state.className = 'fleet-row-state';

      const hp = document.createElement('span');
      hp.className = 'fleet-row-hp';

      const dist = document.createElement('span');
      dist.className = 'fleet-row-dist';

      btn.append(dot, label, state, hp, dist);
      btn.addEventListener('click', () => {
        const target = ownedJets.find((j) => j.id === item.id);
        if (!target) return;
        mainJetId = target.id;
        targetingJetId = null;
        updateFlightControlsUI();
        recenterOnJet();
        updateFleetList(performance.now(), true);
        btn.blur();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'fleet-row-delete';
      delBtn.title = `Delete parked plane ${item.label}`;
      delBtn.setAttribute('aria-label', `Delete parked plane ${item.label}`);
      delBtn.appendChild(createDeleteTrashSvg());
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        delBtn.blur();
        deleteParkedJet(item.id);
      });

      wrap.append(btn, delBtn);
      fleetListEl.appendChild(wrap);
    }
  }

  for (let i = 0; i < others.length; i++) {
    const item = others[i];
    const wrap = fleetListEl.children[i] as HTMLElement | undefined;
    if (!wrap) continue;
    const row = wrap.children[0] as HTMLElement | undefined;
    const delBtn = wrap.children[1] as HTMLButtonElement | undefined;
    if (!row || !delBtn) continue;

    const status = formatJetShortState(item.jet);
    const hpRatio = item.jet.maxHp > 0 ? item.jet.hp / item.jet.maxHp : 0;
    const hpClass = hpRatio > 0.6 ? 'hp-good' : hpRatio > 0.3 ? 'hp-warn' : 'hp-low';

    const dotEl = row.children[0] as HTMLElement;
    const stateEl = row.children[2] as HTMLElement;
    const hpEl = row.children[3] as HTMLElement;
    const distEl = row.children[4] as HTMLElement;

    dotEl.className = status.dot === 'idle' ? 'fleet-row-dot' : `fleet-row-dot ${status.dot}`;
    stateEl.textContent = status.text;
    stateEl.className = status.parked ? 'fleet-row-state parked' : 'fleet-row-state';
    hpEl.textContent = `${Math.round(item.jet.hp)} HP`;
    hpEl.className = `fleet-row-hp ${hpClass}`;

    if (main) {
      const distKm = approxDistanceKm(main.jet.lat, main.jet.lng, item.jet.lat, item.jet.lng);
      distEl.textContent = distKm < 1 ? '<1 km' : `${distKm < 10 ? distKm.toFixed(1) : Math.round(distKm)} km`;
    } else {
      distEl.textContent = '';
    }

    delBtn.classList.toggle('hidden', item.jet.flying);
  }
}

function updateLeaderboard(nowMs: number, force = false): void {
  if (!force && nowMs - lastLeaderboardUpdateMs < 500) return;
  lastLeaderboardUpdateMs = nowMs;

  const scores = new Map<
    string,
    { callsign: string; zones: number; airborne: number; parked: number; isMe: boolean }
  >();

  if (currentUser) {
    const myId = mp.playerId || currentUser.id;
    let airborne = 0;
    let parked = 0;
    for (const j of ownedJets) {
      if (j.jet.flying) airborne++;
      else parked++;
    }
    scores.set(myId, {
      callsign: mp.callsign || currentUser.callsign,
      zones: ownedTerritories.size,
      airborne,
      parked,
      isMe: true,
    });
  }

  for (const t of remoteTerritories.values()) {
    const entry = scores.get(t.ownerId) ?? {
      callsign: t.ownerCallsign,
      zones: 0,
      airborne: 0,
      parked: 0,
      isMe: false,
    };
    entry.zones += 1;
    entry.callsign = t.ownerCallsign || entry.callsign;
    scores.set(t.ownerId, entry);
  }

  for (const rj of remoteJets.values()) {
    const entry = scores.get(rj.ownerId) ?? {
      callsign: rj.ownerCallsign,
      zones: 0,
      airborne: 0,
      parked: 0,
      isMe: false,
    };
    if (rj.jet.flying) entry.airborne += 1;
    else entry.parked += 1;
    entry.callsign = rj.ownerCallsign || entry.callsign;
    scores.set(rj.ownerId, entry);
  }

  const ranked = Array.from(scores.values())
    .map((item) => ({
      ...item,
      score: item.zones * 1000 + item.airborne * 250 + item.parked * 100,
    }))
    .sort((a, b) => b.score - a.score || a.callsign.localeCompare(b.callsign))
    .slice(0, 5);

  leaderboardList.innerHTML = '';
  if (ranked.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'lb-empty';
    empty.textContent = 'Sign in to join rankings';
    leaderboardList.appendChild(empty);
    return;
  }

  ranked.forEach((row, idx) => {
    const li = document.createElement('li');
    li.className = row.isMe ? 'lb-row me' : 'lb-row';

    const rankEl = document.createElement('span');
    rankEl.className = 'lb-rank';
    rankEl.textContent = `${idx + 1}.`;

    const nameEl = document.createElement('span');
    nameEl.className = 'lb-name';
    nameEl.textContent = row.callsign;

    const scoreEl = document.createElement('span');
    scoreEl.className = 'lb-score';
    scoreEl.textContent = row.score.toLocaleString();

    li.append(rankEl, nameEl, scoreEl);
    leaderboardList.appendChild(li);
  });
}

function updateEventCard(main: LocalJet | null): void {
  eventCard.classList.remove('warn', 'danger');

  if (respawnCountdownSec > 0) {
    eventCard.classList.remove('hidden');
    eventCard.classList.add('danger');
    eventTitle.textContent = 'BASE REDEPLOY';
    eventSub.textContent = 'Carving new home zone';
    eventTimer.textContent = `00:${String(Math.ceil(respawnCountdownSec)).padStart(2, '0')}`;
    const pct = Math.max(0, Math.min(100, (respawnCountdownSec / 15) * 100));
    eventProgressFill.style.width = `${pct.toFixed(1)}%`;
    return;
  }

  if (!main) {
    eventCard.classList.add('hidden');
    return;
  }

  const jet = main.jet;

  if (jet.flying && jet.boostPhase === 'cooldown') {
    eventCard.classList.remove('hidden');
    eventCard.classList.add('danger');
    eventTitle.textContent = 'ENGINE COOLDOWN';
    eventSub.textContent = 'Speed capped at 600 km/h';
    eventTimer.textContent = `${jet.boostTimerSec.toFixed(1)}s`;
    const pct = Math.max(0, Math.min(100, (jet.boostTimerSec / 5) * 100));
    eventProgressFill.style.width = `${pct.toFixed(1)}%`;
    return;
  }

  if (jet.flying && jet.boostPhase === 'boosting') {
    eventCard.classList.remove('hidden');
    eventCard.classList.add('warn');
    eventTitle.textContent = 'AFTERBURNER ACTIVE';
    eventSub.textContent = `+1,000 km/h (${Math.round(jet.speedKmh).toLocaleString()} km/h)`;
    eventTimer.textContent = `${jet.boostFuelSec.toFixed(1)}s`;
    const pct = Math.max(0, Math.min(100, (jet.boostFuelSec / BOOST_DURATION_SEC) * 100));
    eventProgressFill.style.width = `${pct.toFixed(1)}%`;
    return;
  }

  if (jet.flying && jet.waypoint?.phase === 'landing') {
    const distKm = approxDistanceKm(jet.lat, jet.lng, jet.waypoint.lat, jet.waypoint.lng);
    const etaSec = jet.speedKmh > 1 ? (distKm / jet.speedKmh) * 3600 : 0;
    eventCard.classList.remove('hidden');
    eventTitle.textContent = 'LANDING APPROACH';
    eventSub.textContent = `${distKm.toFixed(1)} km to base`;
    eventTimer.textContent = formatMMSS(etaSec);
    const pct = Math.max(8, Math.min(100, (1 - Math.min(distKm, 25) / 25) * 100));
    eventProgressFill.style.width = `${pct.toFixed(1)}%`;
    return;
  }

  if (jet.flying && jet.waypoint?.phase === 'enroute') {
    const distKm = approxDistanceKm(jet.lat, jet.lng, jet.waypoint.lat, jet.waypoint.lng);
    const etaSec = jet.speedKmh > 1 ? (distKm / jet.speedKmh) * 3600 : 0;
    eventCard.classList.remove('hidden');
    eventTitle.textContent = 'AUTOPILOT LOCK';
    eventSub.textContent = `${distKm.toFixed(1)} km to target`;
    eventTimer.textContent = formatMMSS(etaSec);
    const pct = Math.max(8, Math.min(100, (1 - Math.min(distKm, 40) / 40) * 100));
    eventProgressFill.style.width = `${pct.toFixed(1)}%`;
    return;
  }

  eventCard.classList.add('hidden');
}

flightInput.bindSteerButton(btnBankLeft, -1);
flightInput.bindSteerButton(btnBankRight, 1);
flightInput.bindFireButton(btnFire);
flightInput.bindBoostButton(btnBoost);

function upsertRemoteJet(net: NetJetState): void {
  if (net.ownerId === mp.playerId) return;

  const existing = remoteJets.get(net.id);
  const now = performance.now();

  if (!existing) {
    const jet = createParkedJet(net.lat, net.lng, net.headingDeg, net.landedTerritoryId ?? null);
    jet.flying = net.flying;
    jet.pitStopTimerSec = net.pitStopTimerSec ?? null;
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
      parentTerritoryId: net.parentTerritoryId,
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

  if (!existing.jet.flying && net.flying) {
    existing.jet.trail = [{ lat: net.lat, lng: net.lng }];
  }
  existing.ownerCallsign = net.ownerCallsign;
  existing.parentTerritoryId = net.parentTerritoryId;
  existing.label = `${net.ownerCallsign} • ${net.label}`;
  existing.jet.flying = net.flying;
  existing.jet.landedTerritoryId = net.landedTerritoryId ?? null;
  existing.jet.pitStopTimerSec = net.pitStopTimerSec ?? null;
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

  if (approxDistanceKm(existing.jet.lat, existing.jet.lng, net.lat, net.lng) > 2.5) {
    existing.jet.lat = net.lat;
    existing.jet.lng = net.lng;
    existing.jet.headingDeg = net.headingDeg;
    existing.jet.speedKmh = net.speedKmh;
    existing.jet.trail = existing.jet.flying ? [{ lat: net.lat, lng: net.lng }] : [];
  }
}

function hydrateLocalJetFromNet(net: NetJetState): LocalJet {
  const jet = createParkedJet(net.lat, net.lng, net.headingDeg, net.landedTerritoryId ?? null);
  jet.flying = net.flying;
  jet.speedKmh = net.speedKmh;
  if (net.flying) {
    setJetThrottleSpeed(
      jet,
      net.boostPhase === 'boosting' ? net.speedKmh - BOOST_BONUS_KMH : net.speedKmh
    );
  } else {
    jet.throttleSpeedKmh = CRUISE_SPEED_KMH;
  }
  jet.hp = net.hp ?? 100;
  jet.maxHp = net.maxHp ?? 100;
  jet.pitStopTimerSec = null;
  jet.boostPhase = net.boostPhase ?? 'ready';
  jet.boostTimerSec = net.boostTimerSec ?? 0;
  jet.boostFuelSec =
    jet.boostPhase === 'cooldown'
      ? 0
      : Math.min(BOOST_DURATION_SEC, Math.max(0, net.boostTimerSec || BOOST_DURATION_SEC));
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
    jet,
    gun: createGunState(),
    hitFlashSec: 0,
    lastSentMs: performance.now(),
    lastSentTurnAxis: 0,
    lastSentFlying: jet.flying,
    lastSentBoostPhase: jet.boostPhase,
    lastSentWaypointKey: waypointKey(jet),
    lastSentThrottleKmh: Math.round(jet.throttleSpeedKmh),
  };
}

const mp = new MultiplayerClient({
  onWelcome: (msg) => {
    sessionReplacedOverlay.classList.add('hidden');
    serverOnlineCount = msg.onlineCount;
    hudPilot.textContent = msg.callsign;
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
        mapController.jumpToLocation(main.jet.lng, main.jet.lat, 12.2, 0);
        mapController.setFollowing(true);
      }
      updateFlightControlsUI();
      showCombatToast(
        `Welcome back, ${msg.callsign}! Restored ${ownedTerritories.size} zone${ownedTerritories.size === 1 ? '' : 's'} & ${ownedJets.length} jet${ownedJets.length === 1 ? '' : 's'}.`,
        true
      );
    } else if (ownedTerritories.size === 0 && respawnCountdownSec <= 0) {
      spawnModal.classList.remove('hidden');
      btnUseGps.disabled = false;
      gpsStatus.textContent = '';
    }

    refreshTerritoryLayers();
    updateOnlineBadge();
  },
  onPlayerJoined: (msg) => {
    serverOnlineCount = msg.onlineCount;
    remoteTerritories.set(msg.territory.id, msg.territory);
    for (const j of msg.jets) {
      upsertRemoteJet(j);
    }
    refreshTerritoryLayers();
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
      durationSec: hit.destroyed ? 0.7 : 0.45,
    });

    if (hit.targetOwnerId === mp.playerId) {
      const own = ownedJets.find((j) => j.id === hit.jetId);
      if (own) {
        own.jet.hp = hit.hp;
        own.jet.maxHp = hit.maxHp;
        own.hitFlashSec = 0.2;
      }
    } else {
      const rj = remoteJets.get(hit.jetId);
      if (rj) {
        rj.jet.hp = hit.hp;
        rj.jet.maxHp = hit.maxHp;
        rj.hitFlashSec = 0.2;
      }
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
    // 1. Remove the destroyed jet from local or remote list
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

    // 2. Flip territory ownership on the map
    if (capture.capturedTerritory) {
      const terr = capture.capturedTerritory;
      if (terr.ownerId === mp.playerId) {
        remoteTerritories.delete(terr.id);
        ownedTerritories.set(terr.id, terr);
      } else {
        ownedTerritories.delete(terr.id);
        remoteTerritories.set(terr.id, terr);

        // If any surviving owned jet was pit-stopped or landing on this lost territory, auto-launch it home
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

    // 3. Spawn the attacker's new parked jet on the captured territory
    if (capture.spawnedJet) {
      const sj = capture.spawnedJet;
      if (sj.ownerId === mp.playerId) {
        const newLocal: LocalJet = {
          id: sj.id,
          label: sj.label,
          parentTerritoryId: sj.parentTerritoryId,
          jet: createParkedJet(sj.lat, sj.lng, sj.headingDeg, sj.parentTerritoryId),
          gun: createGunState(),
          hitFlashSec: 0,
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

    // 4. Victim auto-switch or total wipeout respawn countdown; Attacker victory toast
    if (capture.victimOwnerId === mp.playerId) {
      if (capture.victimWipedOut || ownedJets.length === 0) {
        mainJetId = null;
        respawnCountdownSec = capture.respawnDelaySec;
        respawnCountdownEl.textContent = `Deploying fresh base in ${Math.ceil(respawnCountdownSec)}s…`;
        respawnOverlay.classList.remove('hidden');
        showCombatToast(
          `💥 ${capture.destroyedJetLabel} DESTROYED BY ${capture.attackerCallsign} — TERRITORY CAPTURED!`
        );
      } else if (mainJetId === capture.destroyedJetId) {
        // Switch automatically to geographically nearest surviving jet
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
        showCombatToast(
          `💥 ${capture.destroyedJetLabel} DESTROYED — SWITCHED TO ${nearest.label}`
        );
      }
      updateFlightControlsUI();
    } else if (capture.attackerOwnerId === mp.playerId) {
      const zoneName = capture.capturedTerritory?.name ?? 'Enemy Territory';
      const newLabel = capture.spawnedJet?.label ?? 'new jet';
      showCombatToast(`🏆 CAPTURED ${zoneName.toUpperCase()}! ${newLabel} DEPLOYED`, true);
      updateFlightControlsUI();
    } else {
      showCombatToast(
        `⚔ ${capture.attackerCallsign} CAPTURED ${capture.victimCallsign}'S TERRITORY`
      );
    }

    updateOnlineBadge();
  },
  onJetDeleted: (jetId) => {
    remoteJets.delete(jetId);
    updateLeaderboard(performance.now(), true);
  },
  onPlayerLeft: (_playerId, onlineCount) => {
    // Territories & jets persist while disconnected; airborne jets fly home on server autopilot
    serverOnlineCount = onlineCount;
    updateOnlineBadge();
  },
  onStatusChange: () => {
    updateOnlineBadge();
  },
  onSessionReplaced: () => {
    sessionReplacedOverlay.classList.remove('hidden');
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

function formatMMSS(sec: number): string {
  const clamped = Math.max(0, Math.ceil(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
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
    timestampMs: Date.now(),
  };
}

function sendLocalJetSnapshot(local: LocalJet, turnAxis: -1 | 0 | 1): void {
  const rate = getJetTurnRate(local.jet);
  const turnRate = local.jet.flying ? turnAxis * rate : 0;
  mp.sendJetUpdate(serializeLocalJet(local, turnRate));
  local.lastSentMs = performance.now();
  local.lastSentTurnAxis = turnAxis;
  local.lastSentFlying = local.jet.flying;
  local.lastSentBoostPhase = local.jet.boostPhase;
  local.lastSentWaypointKey = waypointKey(local.jet);
  local.lastSentThrottleKmh = Math.round(local.jet.throttleSpeedKmh);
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
  updateFleetList(performance.now(), true);
  const main = getMainLocalJet();
  if (!main) {
    btnTakeoff.classList.add('hidden');
    throttleBar.classList.add('hidden');
    steerRow.classList.add('hidden');
    btnAddWingman.classList.add('hidden');
    btnDeleteJet.classList.add('hidden');
    return;
  }
  btnAddWingman.classList.remove('hidden');
  btnAddWingman.disabled = ownedJets.length >= 6;
  btnAddWingman.textContent =
    ownedJets.length >= 6 ? 'Fleet Full (6)' : `＋ Add Wingman (${ownedJets.length}/6)`;

  if (main.jet.flying) {
    btnTakeoff.classList.add('hidden');
    throttleBar.classList.remove('hidden');
    steerRow.classList.remove('hidden');
    btnDeleteJet.classList.add('hidden');
    updateThrottleUI(main);
  } else {
    btnTakeoff.classList.remove('hidden');
    throttleBar.classList.add('hidden');
    steerRow.classList.add('hidden');
    btnDeleteJet.classList.remove('hidden');
    const canDelete = ownedJets.length > 1;
    btnDeleteJet.disabled = !canDelete;
    btnDeleteJet.title = canDelete
      ? `Delete parked plane ${main.label}`
      : 'Cannot delete your last plane';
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

function pickNonOverlappingBaseCoords(lat: number, lng: number): { lat: number; lng: number } {
  const existing = [...remoteTerritories.values(), ...ownedTerritories.values()];
  const isClear = (cLat: number, cLng: number): boolean =>
    existing.every((t) => approxDistanceKm(cLat, cLng, t.centerLat, t.centerLng) >= 6.0);

  if (isClear(lat, lng)) return { lat, lng };

  const bearings = [90, 45, 135, 270, 0, 180, 315, 225];
  for (const distKm of [6.5, 11.5, 17.0]) {
    for (const deg of bearings) {
      const candidate = advanceCoords(lat, lng, deg, distKm * 1000);
      if (isClear(candidate.lat, candidate.lng)) {
        return candidate;
      }
    }
  }
  return advanceCoords(lat, lng, 90, 7000);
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
    jet: createParkedJet(lat, lng, headingDeg, parentTerritoryId),
    gun: createGunState(),
    hitFlashSec: 0,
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

async function establishHomeBase(lat: number, lng: number, label: string): Promise<void> {
  originRegion = { lat, lng, name: label };
  gpsStatus.textContent = 'Mapping natural borders from roads & rivers…';
  btnUseGps.disabled = true;

  const baseCoords = pickNonOverlappingBaseCoords(lat, lng);

  mapController.setFollowing(false);
  mapController.jumpToLocation(baseCoords.lng, baseCoords.lat, 11.8, 0);
  await mapController.waitUntilIdle(1800);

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

  ownedJets.length = 0;
  nextLocalJetNum = 1;
  const firstJet = createOwnedJetAt(netTerritory.centerLat, netTerritory.centerLng, territoryId, 0);
  mainJetId = firstJet.id;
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
    [serializeLocalJet(firstJet, 0)]
  );

  spawnModal.classList.add('hidden');
  respawnOverlay.classList.add('hidden');
  hudPilot.textContent = mp.callsign;
  updateFlightControlsUI();
  updateOnlineBadge();
}

function handleAddWingman(): void {
  const home = ownedTerritories.values().next().value as NetTerritory | undefined;
  if (!home || ownedJets.length >= 6) return;
  const idx = ownedJets.length;
  const offset = advanceCoords(home.centerLat, home.centerLng, idx * 95 + 35, 800);
  const wingman = createOwnedJetAt(offset.lat, offset.lng, home.id, 0);
  sendLocalJetSnapshot(wingman, 0);
  updateFlightControlsUI();
}

function selectMainJet(local: LocalJet): void {
  mainJetId = local.id;
  updateFlightControlsUI();
  updateFleetList(performance.now(), true);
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
    showCombatToast(`Landing cancelled for ${main.label}`);
    return;
  }

  const target = findClosestOwnedLandingTerritory(main);
  if (!target) {
    showCombatToast('No available owned territory to land');
    return;
  }

  setJetLandingTarget(main.jet, target.id, target.centerLat, target.centerLng);
  sendLocalJetSnapshot(main, 0);
  showCombatToast(`🛬 ${main.label} heading to ${target.name} to land`, true);
}

function updateLandButton(main: LocalJet): void {
  if (!main.jet.flying) return;
  if (main.jet.landingTargetTerritoryId) {
    btnLand.textContent = '🛬 LANDING…';
    btnLand.classList.add('landing');
  } else {
    btnLand.textContent = '🛬 LAND (L)';
    btnLand.classList.remove('landing');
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

function updateThrottleUI(main: LocalJet): void {
  if (!main.jet.flying) return;
  const targetRounded = Math.round(main.jet.throttleSpeedKmh / 100) * 100;
  if (document.activeElement !== throttleSlider) {
    throttleSlider.value = String(
      Math.max(MIN_CRUISE_SPEED_KMH, Math.min(MAX_CRUISE_SPEED_KMH, targetRounded))
    );
  }
  const actualKmh = Math.round(main.jet.speedKmh);
  const formatted = actualKmh.toLocaleString('en-US');
  if (main.jet.boostPhase === 'boosting') {
    throttleReadout.textContent = `${formatted} km/h ⚡`;
    throttleReadout.className = 'throttle-readout boosting';
  } else if (main.jet.boostPhase === 'cooldown') {
    throttleReadout.textContent = `${formatted} km/h`;
    throttleReadout.className = 'throttle-readout cooldown';
  } else {
    throttleReadout.textContent = `${Math.round(main.jet.throttleSpeedKmh).toLocaleString('en-US')} km/h`;
    throttleReadout.className = 'throttle-readout';
  }
}

function updateBoostButton(main: LocalJet): void {
  if (!main.jet.flying) return;
  if (main.jet.boostPhase === 'boosting') {
    btnBoost.textContent = `⚡ +1K BOOST ${main.jet.boostFuelSec.toFixed(1)}s`;
    btnBoost.className = 'boost-btn boosting';
    btnBoost.disabled = false;
  } else if (main.jet.boostPhase === 'cooldown') {
    btnBoost.textContent = `⏳ COOLING ${main.jet.boostTimerSec.toFixed(1)}s`;
    btnBoost.className = 'boost-btn cooldown';
    btnBoost.disabled = true;
  } else {
    const fuelSec = main.jet.boostFuelSec;
    btnBoost.textContent =
      fuelSec < BOOST_DURATION_SEC - 0.1
        ? `⚡ BOOST +1K (${fuelSec.toFixed(1)}s)`
        : '⚡ BOOST +1K (15s)';
    btnBoost.className = 'boost-btn ready';
    btnBoost.disabled = false;
  }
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
        // First cold query on Windows/Chrome often returns POSITION_UNAVAILABLE or TIMEOUT while warming up
        if (err.code !== err.PERMISSION_DENIED && attempt === 1) {
          gpsStatus.textContent = 'Locking onto your location…';
          window.setTimeout(() => requestLocation(2), 400);
          return;
        }
        btnUseGps.disabled = false;
        if (err.code === err.PERMISSION_DENIED) {
          gpsStatus.textContent = 'Location access blocked — allow location in your browser or pick a region below.';
        } else if (err.code === err.TIMEOUT) {
          gpsStatus.textContent = 'Location timed out — click again to retry or pick a region below.';
        } else {
          gpsStatus.textContent = 'Could not determine location — click again to retry or pick a region below.';
        }
      },
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 60_000 }
    );
  };

  requestLocation(1);
});

updateCenterButton(true);
updateOrientationButton();
updateFlightControlsUI();

btnTakeoff.addEventListener('click', () => {
  handleTakeOff();
  btnTakeoff.blur();
});

btnLand.addEventListener('click', () => {
  handleLandMainJet();
  btnLand.blur();
});

throttleSlider.addEventListener('input', () => {
  const main = getMainLocalJet();
  if (!main || !main.jet.flying) return;
  setJetThrottleSpeed(main.jet, Number(throttleSlider.value));
  updateThrottleUI(main);
});

throttleSlider.addEventListener('change', () => {
  throttleSlider.blur();
});

btnSpeedDown.addEventListener('click', () => {
  const main = getMainLocalJet();
  if (!main || !main.jet.flying) return;
  setJetThrottleSpeed(main.jet, main.jet.throttleSpeedKmh - 200);
  updateThrottleUI(main);
  btnSpeedDown.blur();
});

btnSpeedUp.addEventListener('click', () => {
  const main = getMainLocalJet();
  if (!main || !main.jet.flying) return;
  setJetThrottleSpeed(main.jet, main.jet.throttleSpeedKmh + 200);
  updateThrottleUI(main);
  btnSpeedUp.blur();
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
  if (e.button !== 0 || !pointerDownPos || ownedJets.length === 0) {
    pointerDownPos = null;
    return;
  }
  const dragDist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  pointerDownPos = null;

  if (dragDist >= 6) return;

  const rect = mapCanvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;

  // When selecting a travel coordinate, lock the clicked point directly without
  // accidentally selecting another jet rendered under the cursor.
  if (targetingJetId) {
    const now = performance.now();
    // Ignore the second click of a double-click on the jet that just entered targeting mode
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
        updateFlightControlsUI();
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
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;

  const key = e.key.toLowerCase();
  const main = getMainLocalJet();
  if (key === 'escape' && targetingJetId) {
    targetingJetId = null;
    mapCanvas.style.cursor = '';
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

    const blend = 1 - Math.exp(-10 * dt);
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

  // Handle total-wipeout respawn countdown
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

  // 1. Step all local owned jets (main responds to manual steer, throttle, fire, and hold-to-boost)
  const turnAxis = flightInput.getTurnAxis();
  const throttleAxis = flightInput.getThrottleAxis();
  const firing = flightInput.isFiring();
  const boosting = flightInput.isBoosting();
  const allBullets: Bullet[] = [];

  for (const local of ownedJets) {
    local.hitFlashSec = Math.max(0, local.hitFlashSec - dt);
    const isMain = local.id === mainJetId;
    const localTurn: -1 | 0 | 1 = isMain ? turnAxis : 0;
    if (isMain && local.jet.flying && throttleAxis !== 0) {
      setJetThrottleSpeed(local.jet, local.jet.throttleSpeedKmh + throttleAxis * 1200 * dt);
    }
    stepJet(local.jet, localTurn, dt, isMain && boosting);

    // Check landing arrival for jets on landing approach
    if (local.jet.flying && local.jet.landingTargetTerritoryId) {
      const targetTerr = ownedTerritories.get(local.jet.landingTargetTerritoryId);
      if (!targetTerr) {
        cancelJetLanding(local.jet);
        if (isMain) {
          showCombatToast('Landing aborted — territory lost');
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
            updateFlightControlsUI();
            const repairNote = local.jet.hp < local.jet.maxHp ? ' — repairing +10 HP/s' : '';
            showCombatToast(`🛬 ${local.label} landed at ${targetTerr.name}${repairNote}`, true);
          }
        }
      }
    }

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

    const wpKey = waypointKey(local.jet);
    const stateChanged =
      localTurn !== local.lastSentTurnAxis ||
      local.jet.flying !== local.lastSentFlying ||
      local.jet.boostPhase !== local.lastSentBoostPhase ||
      wpKey !== local.lastSentWaypointKey ||
      Math.abs(Math.round(local.jet.throttleSpeedKmh) - local.lastSentThrottleKmh) >= 50;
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

    hudJet.textContent = ownedJets.length > 1 ? `${main.label} (${ownedJets.length})` : main.label;
    hudHp.textContent = `${Math.round(jet.hp)}/${jet.maxHp}`;
    const hpRatio = jet.maxHp > 0 ? jet.hp / jet.maxHp : 0;
    const hpClass = hpRatio > 0.6 ? 'hp-good' : hpRatio > 0.3 ? 'hp-warn' : 'hp-low';
    hudHp.className = hpClass;
    hudHpFill.className = `aircraft-hp-fill ${hpClass}`;
    hudHpFill.style.width = `${Math.max(0, Math.min(100, hpRatio * 100)).toFixed(1)}%`;

    hudJetIcon.classList.toggle('boosting', jet.flying && jet.boostPhase === 'boosting');
    hudStatusDot.className = 'aircraft-status-dot';
    if (hpRatio <= 0.3 || jet.boostPhase === 'cooldown') {
      hudStatusDot.classList.add('danger');
    } else if (jet.boostPhase === 'boosting') {
      hudStatusDot.classList.add('warn');
    } else if (jet.flying) {
      hudStatusDot.classList.add('online');
    }

    if (targetingJetId) {
      const tJet = ownedJets.find((j) => j.id === targetingJetId);
      hudState.textContent = tJet ? `LOCKING ${tJet.label}` : 'SELECTING';
    } else if (!jet.flying) {
      hudState.textContent = jet.hp < jet.maxHp ? 'REPAIRING' : 'PARKED';
    } else if (jet.waypoint?.phase === 'landing') {
      hudState.textContent = 'LANDING';
    } else if (jet.boostPhase === 'boosting') {
      hudState.textContent = `BOOST ${jet.boostFuelSec.toFixed(1)}s`;
    } else if (jet.boostPhase === 'cooldown') {
      hudState.textContent = `COOLING ${Math.ceil(jet.boostTimerSec)}s`;
    } else if (jet.waypoint?.phase === 'orbiting') {
      hudState.textContent = 'ORBITING';
    } else if (jet.waypoint?.phase === 'enroute') {
      hudState.textContent = 'AUTOPILOT';
    } else {
      hudState.textContent = 'AIRBORNE';
    }
    hudSpeed.textContent = `${Math.round(jet.speedKmh).toLocaleString()} km/h`;
    hudAmmo.textContent =
      main.gun.ammo < main.gun.maxAmmo
        ? `${main.gun.ammo}/${main.gun.maxAmmo}`
        : `${main.gun.ammo}/${main.gun.maxAmmo}`;
    compassArrow.style.transform = `rotate(${-cameraBearingDeg}deg)`;
    updateCompassTape(jet.headingDeg);
    updateThrottleUI(main);
    updateFireButton(main);
    updateBoostButton(main);
    updateLandButton(main);
    updateEventCard(main);
  } else {
    cameraBearingDeg = mapController.getBearing();
    updateCompassTape(cameraBearingDeg);
    hudJetIcon.classList.remove('boosting');
    hudStatusDot.className = 'aircraft-status-dot';
    if (respawnCountdownSec > 0) {
      hudState.textContent = `RESPAWN ${Math.ceil(respawnCountdownSec)}s`;
      hudJet.textContent = '0';
      hudHp.textContent = '0/100';
      hudHp.className = 'hp-low';
      hudHpFill.className = 'aircraft-hp-fill hp-low';
      hudHpFill.style.width = '0%';
      hudStatusDot.classList.add('danger');
      hudSpeed.textContent = '0 km/h';
    }
    updateEventCard(null);
  }

  updateLeaderboard(nowMs);
  updateFleetList(nowMs);

  const minimapPoints: MinimapPoint[] = [];
  for (const t of ownedTerritories.values()) {
    minimapPoints.push({ lat: t.centerLat, lng: t.centerLng, kind: 'owned-zone' });
  }
  for (const t of remoteTerritories.values()) {
    minimapPoints.push({ lat: t.centerLat, lng: t.centerLng, kind: 'enemy-zone' });
  }
  for (const rj of remoteJets.values()) {
    minimapPoints.push({ lat: rj.jet.lat, lng: rj.jet.lng, kind: 'enemy-jet' });
  }
  for (const local of ownedJets) {
    minimapPoints.push({
      lat: local.jet.lat,
      lng: local.jet.lng,
      kind: local.id === mainJetId ? 'main-jet' : 'owned-jet',
    });
  }
  const mapCenter = mapController.getCenter();
  worldMinimap.render(minimapPoints, mapController.getBounds(), mapCenter.lat, mapCenter.lng, nowMs);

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

function setAuthError(message: string | null): void {
  if (!message) {
    authErrorEl.textContent = '';
    authErrorEl.classList.add('hidden');
  } else {
    authErrorEl.textContent = message;
    authErrorEl.classList.remove('hidden');
  }
}

function setAuthMode(mode: 'signin' | 'register'): void {
  authMode = mode;
  tabSignin.classList.toggle('active', mode === 'signin');
  tabSignin.setAttribute('aria-selected', String(mode === 'signin'));
  tabRegister.classList.toggle('active', mode === 'register');
  tabRegister.setAttribute('aria-selected', String(mode === 'register'));
  authCallsignWrap.classList.toggle('hidden', mode === 'signin');
  authPasswordInput.autocomplete = mode === 'signin' ? 'current-password' : 'new-password';
  btnAuthSubmit.textContent =
    mode === 'signin' ? 'Sign In & Enter Cockpit' : 'Create Account & Play';
  setAuthError(null);
}

function enterAuthenticatedSession(user: AuthUser): void {
  currentUser = user;
  hudPilot.textContent = user.callsign;
  authModal.classList.add('hidden');
  btnSignOut.classList.remove('hidden');
  setAuthError(null);
  updateOnlineBadge();
  mp.connect();
}

function resetToSignedOut(): void {
  mp.disconnect();
  currentUser = null;
  serverOnlineCount = 0;
  ownedTerritories.clear();
  remoteTerritories.clear();
  ownedJets.length = 0;
  remoteJets.clear();
  remoteBullets.length = 0;
  mainJetId = null;
  targetingJetId = null;
  respawnCountdownSec = 0;
  respawnOverlay.classList.add('hidden');
  sessionReplacedOverlay.classList.add('hidden');
  spawnModal.classList.add('hidden');
  btnSignOut.classList.add('hidden');
  authModal.classList.remove('hidden');
  hudPilot.textContent = '—';
  hudJet.textContent = '—';
  hudState.textContent = 'LOGIN';
  refreshTerritoryLayers();
  updateFlightControlsUI();
  updateFleetList(performance.now(), true);
  updateOnlineBadge();
}

tabSignin.addEventListener('click', () => setAuthMode('signin'));
tabRegister.addEventListener('click', () => setAuthMode('register'));

authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  setAuthError(null);
  btnAuthSubmit.disabled = true;

  const endpoint = authMode === 'signin' ? '/api/auth/login' : '/api/auth/register';
  const body =
    authMode === 'signin'
      ? { email: authEmailInput.value.trim(), password: authPasswordInput.value }
      : {
          email: authEmailInput.value.trim(),
          password: authPasswordInput.value,
          callsign: authCallsignInput.value.trim(),
        };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as Partial<AuthMeResponse> & { error?: string };
    if (!res.ok || !data.user) {
      setAuthError(data.error || 'Authentication failed. Please try again.');
      return;
    }
    authPasswordInput.value = '';
    enterAuthenticatedSession(data.user);
  } catch {
    setAuthError('Unable to reach server. Please check your connection.');
  } finally {
    btnAuthSubmit.disabled = false;
  }
});

btnGoogleAuth.addEventListener('click', () => {
  if (!googleAuthEnabled) {
    googleHintEl.textContent =
      'Gmail Sign-In requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server (or Cloudflare Worker secrets). Use email & password above to play right away.';
    googleHintEl.classList.remove('hidden');
    return;
  }
  window.location.href = '/api/auth/google';
});

btnResumeTab.addEventListener('click', () => {
  btnResumeTab.blur();
  sessionReplacedOverlay.classList.add('hidden');
  mp.connect();
});

btnSignOut.addEventListener('click', async () => {
  btnSignOut.blur();
  cmdSettingsPopover.classList.add('hidden');
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch {
    // Ignore network error on logout
  }
  resetToSignedOut();
  showCombatToast('Signed out — any airborne jets are flying back to base to land.');
});

cmdCompassBtn.addEventListener('click', () => {
  cmdCompassBtn.blur();
  mapController.toggleMode();
  updateOrientationButton();
});

btnCmdSettings.addEventListener('click', (e) => {
  e.stopPropagation();
  btnCmdSettings.blur();
  const isOpen = !cmdSettingsPopover.classList.toggle('hidden');
  btnCmdSettings.classList.toggle('active', isOpen);
});

btnCmdStats.addEventListener('click', () => {
  btnCmdStats.blur();
  const hidden = hudLeftStack.classList.toggle('hidden');
  btnCmdStats.classList.toggle('active', !hidden);
});

btnDeleteJet.addEventListener('click', (e) => {
  e.stopPropagation();
  btnDeleteJet.blur();
  const main = getMainLocalJet();
  if (!main) return;
  deleteParkedJet(main.id);
});

hudTopLeft.addEventListener('click', () => {
  if (ownedJets.length <= 1) return;
  const idx = ownedJets.findIndex((j) => j.id === mainJetId);
  const next = ownedJets[(idx + 1) % ownedJets.length];
  if (next) {
    mainJetId = next.id;
    targetingJetId = null;
    updateFlightControlsUI();
    updateFleetList(performance.now(), true);
    recenterOnJet();
  }
});

btnLeaderboardToggle.addEventListener('click', () => {
  btnLeaderboardToggle.blur();
  const collapsed = leaderboardList.classList.toggle('collapsed');
  lbChevron.classList.toggle('rotated', collapsed);
  btnLeaderboardToggle.setAttribute('aria-expanded', String(!collapsed));
});

popRecenter.addEventListener('click', () => {
  popRecenter.blur();
  recenterOnJet();
  cmdSettingsPopover.classList.add('hidden');
  btnCmdSettings.classList.remove('active');
});

popToggleOrientation.addEventListener('click', () => {
  popToggleOrientation.blur();
  mapController.toggleMode();
  updateOrientationButton();
  cmdSettingsPopover.classList.add('hidden');
  btnCmdSettings.classList.remove('active');
});

document.addEventListener('click', (e) => {
  if (cmdSettingsPopover.classList.contains('hidden')) return;
  const target = e.target as Node | null;
  if (
    target &&
    !cmdSettingsPopover.contains(target) &&
    !btnCmdSettings.contains(target)
  ) {
    cmdSettingsPopover.classList.add('hidden');
    btnCmdSettings.classList.remove('active');
  }
});

async function bootstrapAuth(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const authError = params.get('authError');
  if (authError) {
    setAuthError(`Google Sign-In failed (${authError.replace(/_/g, ' ')}). Please try again.`);
    window.history.replaceState({}, '', window.location.pathname);
  }

  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    const data = (await res.json()) as AuthMeResponse;
    googleAuthEnabled = Boolean(data.googleEnabled);
    if (data.authenticated && data.user) {
      enterAuthenticatedSession(data.user);
    } else {
      authModal.classList.remove('hidden');
      spawnModal.classList.add('hidden');
      updateOnlineBadge();
    }
  } catch {
    authModal.classList.remove('hidden');
    setAuthError('Connecting to server… refresh if this persists.');
  }
}

void bootstrapAuth();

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
      jet: main?.jet ?? null,
      mode: mapController.getMode(),
      following: mapController.isFollowing(),
    };
  },
};
