import {
  JetState,
  wrapHeadingDeg,
} from './flightModel';
import { ACTIVE_GAME_CONFIG } from './gameConfig';
import type { GunState } from './weapons';
import {
  isBotOwnerId,
  type BotMissionCompleteEvent,
  type BotMissionStartEvent,
  type NetTerritory,
} from './netProtocol';

export interface HudJetView {
  id: string;
  label: string;
  jet: JetState;
  gun: GunState;
}

export interface HudRemoteJetView {
  ownerId: string;
  ownerCallsign: string;
  jet: { flying: boolean };
}

export interface HudCallbacks {
  onSelectJet: (jetId: string) => void;
  onDeleteJet: (jetId: string) => void;
  onCycleMainJet: () => void;
  onRecenter: () => void;
  onToggleOrientation: () => void;
  onToggleMapTheme?: () => void;
  onOpenHangar?: () => void;
  onSignOut: () => void;
  onGuestSave?: () => void;
  onAddWingman: () => void;
  onTakeOff: () => void;
  onLand: () => void;
  onThrottleSet: (speedKmh: number) => void;
  onThrottleStep: (deltaKmh: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onSendChat?: (text: string) => void;
}

export interface FlightHoldButtons {
  btnBankLeft: HTMLElement;
  btnBankRight: HTMLElement;
  btnFire: HTMLButtonElement;
  btnBoost: HTMLButtonElement;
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

function shortestLngDelta(fromLng: number, toLng: number): number {
  return ((((toLng - fromLng) % 360) + 540) % 360) - 180;
}

function approxDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLatKm = (lat2 - lat1) * 111.32;
  const avgLatRad = (((lat1 + lat2) * 0.5) * Math.PI) / 180;
  const dLngKm = shortestLngDelta(lng1, lng2) * 111.32 * Math.max(0.1, Math.cos(avgLatRad));
  return Math.hypot(dLatKm, dLngKm);
}

function formatMMSS(sec: number): string {
  const clamped = Math.max(0, Math.ceil(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatJetShortState(
  jet: JetState
): { text: string; parked: boolean; dot: 'online' | 'warn' | 'danger' | 'idle' } {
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

/**
 * Owns all JetZone HUD DOM elements (Top Command Bar, Active Aircraft Card,
 * Other Planes Fleet List, Leaderboard, Live Event Card, Settings popover,
 * Combat Toast, and Bottom Flight Control readouts).
 *
 * Isolating UI updates here keeps the 60 FPS flight loop and map engine clean
 * and lets future HUD categories change safely without touching core physics.
 */
export class HudPanelsController {
  private readonly hudLeftStack: HTMLElement;
  private readonly hudTopLeft: HTMLElement;
  private readonly fleetListCard: HTMLElement;
  private readonly fleetListEl: HTMLElement;
  private readonly fleetCountEl: HTMLElement;
  private readonly hudOnline: HTMLElement;
  private readonly hudOnlineDot: HTMLElement;
  private readonly cmdCompassBtn: HTMLButtonElement;
  private readonly cmdCompassTape: HTMLElement;
  private readonly cmdClockTime: HTMLElement;
  private readonly cmdClockTz: HTMLElement;
  private readonly btnCmdHangar: HTMLButtonElement | null;
  private readonly btnCmdSettings: HTMLButtonElement;
  private readonly btnCmdStats: HTMLButtonElement;
  private readonly cmdSettingsPopover: HTMLElement;
  private readonly popOpenHangar: HTMLButtonElement | null;
  private readonly popRecenter: HTMLButtonElement;
  private readonly popToggleOrientation: HTMLButtonElement;
  private readonly popToggleMapTheme: HTMLButtonElement;
  private readonly hudPilot: HTMLElement;
  private readonly hudZones: HTMLElement;
  private readonly hudJet: HTMLElement;
  private readonly hudHp: HTMLElement;
  private readonly hudHpFill: HTMLElement;
  private readonly hudStatusDot: HTMLElement;
  private readonly btnDeleteJet: HTMLButtonElement;
  private readonly hudJetIcon: HTMLElement;
  private readonly hudState: HTMLElement;
  private readonly hudSpeed: HTMLElement;
  private readonly hudAmmo: HTMLElement;
  private readonly leaderboardList: HTMLElement;
  private readonly btnLeaderboardToggle: HTMLButtonElement;
  private readonly lbChevron: HTMLElement;
  private readonly eventCard: HTMLElement;
  private readonly eventTitle: HTMLElement;
  private readonly eventSub: HTMLElement;
  private readonly eventTimer: HTMLElement;
  private readonly eventProgressFill: HTMLElement;
  private readonly combatToast: HTMLElement;
  private readonly missionAlertCard: HTMLElement | null;
  private readonly missionAlertTitle: HTMLElement | null;
  private readonly missionThreatBadge: HTMLElement | null;
  private readonly missionAlertBody: HTMLElement | null;
  private readonly missionAlertTelemetry: HTMLElement | null;
  private readonly missionBearingArrow: HTMLElement | null;
  private readonly missionTargetCallsign: HTMLElement | null;
  private readonly missionTargetDist: HTMLElement | null;
  private readonly missionAlertWarning: HTMLElement | null;
  private missionCompleteTimer: number | null = null;
  private lastMissionArrowDeg = Number.NaN;

  private readonly btnCenterJet: HTMLElement;
  private readonly centerLabel: HTMLElement;
  private readonly btnOrientation: HTMLElement;
  private readonly orientationLabel: HTMLElement;
  private readonly compassArrow: HTMLElement;
  private readonly btnAddWingman: HTMLButtonElement;
  private readonly btnGuestSave: HTMLButtonElement;
  private readonly btnSignOut: HTMLButtonElement;
  private readonly btnZoomIn: HTMLElement;
  private readonly btnZoomOut: HTMLElement;

  private readonly btnTakeoff: HTMLButtonElement;
  private readonly throttleBar: HTMLElement;
  private readonly btnSpeedDown: HTMLButtonElement;
  private readonly throttleSlider: HTMLInputElement;
  private readonly btnSpeedUp: HTMLButtonElement;
  private readonly throttleReadout: HTMLElement;
  private readonly steerRow: HTMLElement;
  private readonly btnBankLeft: HTMLElement;
  private readonly btnFire: HTMLButtonElement;
  private readonly fireTitle: HTMLElement;
  private readonly fireSub: HTMLElement;
  private readonly btnBoost: HTMLButtonElement;
  private readonly boostTitle: HTMLElement;
  private readonly boostSub: HTMLElement;
  private readonly btnLand: HTMLButtonElement;
  private readonly landTitle: HTMLElement;
  private readonly landSub: HTMLElement;
  private readonly btnBankRight: HTMLElement;
  private readonly footerPingDot: HTMLElement;
  private readonly footerPing: HTMLElement;
  private readonly footerFpsDot: HTMLElement | null;
  private readonly footerFps: HTMLElement | null;
  private readonly footerPlayers: HTMLElement;
  private readonly footerServer: HTMLElement;
  private readonly quickChatForm: HTMLFormElement;
  private readonly quickChatInput: HTMLInputElement;
  private readonly commsFeed: HTMLElement;

  private combatToastTimer: number | null = null;
  private lastLeaderboardUpdateMs = 0;
  private lastLeaderboardSignature = '';
  private lastFleetListUpdateMs = 0;
  private lastTextHudUpdateMs = 0;
  private lastCompassX = Number.NaN;
  private lastCompassArrowDeg = Number.NaN;
  private readonly textCache = new WeakMap<Element, string>();
  private readonly classCache = new WeakMap<Element, string>();
  private readonly widthCache = new WeakMap<Element, string>();
  private currentMainJetId: string | null = null;
  private readonly callbacks: HudCallbacks;

  constructor(callbacks: HudCallbacks) {
    this.callbacks = callbacks;

    this.hudLeftStack = document.getElementById('hud-left-stack')!;
    this.hudTopLeft = document.getElementById('hud-top-left')!;
    this.fleetListCard = document.getElementById('fleet-list-card')!;
    this.fleetListEl = document.getElementById('fleet-list')!;
    this.fleetCountEl = document.getElementById('fleet-count')!;
    this.hudOnline = document.getElementById('hud-online')!;
    this.hudOnlineDot = document.getElementById('hud-online-dot')!;
    this.cmdCompassBtn = document.getElementById('cmd-compass-btn') as HTMLButtonElement;
    this.cmdCompassTape = document.getElementById('cmd-compass-tape')!;
    this.cmdClockTime = document.getElementById('cmd-clock-time')!;
    this.cmdClockTz = document.getElementById('cmd-clock-tz')!;
    this.btnCmdHangar = document.getElementById('btn-cmd-hangar') as HTMLButtonElement | null;
    this.btnCmdSettings = document.getElementById('btn-cmd-settings') as HTMLButtonElement;
    this.btnCmdStats = document.getElementById('btn-cmd-stats') as HTMLButtonElement;
    this.cmdSettingsPopover = document.getElementById('cmd-settings-popover')!;
    this.popOpenHangar = document.getElementById('pop-open-hangar') as HTMLButtonElement | null;
    this.popRecenter = document.getElementById('pop-recenter') as HTMLButtonElement;
    this.popToggleOrientation = document.getElementById('pop-toggle-orientation') as HTMLButtonElement;
    this.popToggleMapTheme = document.getElementById('pop-toggle-map-theme') as HTMLButtonElement;
    this.hudPilot = document.getElementById('hud-pilot')!;
    this.hudZones = document.getElementById('hud-zones')!;
    this.hudJet = document.getElementById('hud-jet')!;
    this.hudHp = document.getElementById('hud-hp')!;
    this.hudHpFill = document.getElementById('hud-hp-fill')!;
    this.hudStatusDot = document.getElementById('hud-status-dot')!;
    this.btnDeleteJet = document.getElementById('btn-delete-jet') as HTMLButtonElement;
    this.hudJetIcon = document.getElementById('hud-jet-icon')!;
    this.hudState = document.getElementById('hud-state')!;
    this.hudSpeed = document.getElementById('hud-speed')!;
    this.hudAmmo = document.getElementById('hud-ammo')!;
    this.leaderboardList = document.getElementById('leaderboard-list')!;
    this.btnLeaderboardToggle = document.getElementById('btn-leaderboard-toggle') as HTMLButtonElement;
    this.lbChevron = document.getElementById('lb-chevron')!;
    this.eventCard = document.getElementById('event-card')!;
    this.eventTitle = document.getElementById('event-title')!;
    this.eventSub = document.getElementById('event-sub')!;
    this.eventTimer = document.getElementById('event-timer')!;
    this.eventProgressFill = document.getElementById('event-progress-fill')!;
    this.combatToast = document.getElementById('combat-toast')!;
    this.missionAlertCard = document.getElementById('mission-alert-card');
    this.missionAlertTitle = document.getElementById('mission-alert-title');
    this.missionThreatBadge = document.getElementById('mission-threat-badge');
    this.missionAlertBody = document.getElementById('mission-alert-body');
    this.missionAlertTelemetry = document.getElementById('mission-alert-telemetry');
    this.missionBearingArrow = document.getElementById('mission-bearing-arrow');
    this.missionTargetCallsign = document.getElementById('mission-target-callsign');
    this.missionTargetDist = document.getElementById('mission-target-dist');
    this.missionAlertWarning = document.getElementById('mission-alert-warning');

    this.btnCenterJet = document.getElementById('btn-center-jet')!;
    this.centerLabel = document.getElementById('center-label')!;
    this.btnOrientation = document.getElementById('btn-orientation')!;
    this.orientationLabel = document.getElementById('orientation-label')!;
    this.compassArrow = document.getElementById('compass-arrow')!;
    this.btnAddWingman = document.getElementById('btn-add-wingman') as HTMLButtonElement;
    this.btnGuestSave = document.getElementById('btn-guest-save') as HTMLButtonElement;
    this.btnSignOut = document.getElementById('btn-sign-out') as HTMLButtonElement;
    this.btnZoomIn = document.getElementById('btn-zoom-in')!;
    this.btnZoomOut = document.getElementById('btn-zoom-out')!;

    this.btnTakeoff = document.getElementById('btn-takeoff') as HTMLButtonElement;
    this.throttleBar = document.getElementById('throttle-bar')!;
    this.btnSpeedDown = document.getElementById('btn-speed-down') as HTMLButtonElement;
    this.throttleSlider = document.getElementById('throttle-slider') as HTMLInputElement;
    this.btnSpeedUp = document.getElementById('btn-speed-up') as HTMLButtonElement;
    this.throttleReadout = document.getElementById('throttle-readout')!;
    this.steerRow = document.getElementById('steer-row')!;
    this.btnBankLeft = document.getElementById('btn-bank-left')!;
    this.btnFire = document.getElementById('btn-fire') as HTMLButtonElement;
    this.fireTitle = document.getElementById('fire-title')!;
    this.fireSub = document.getElementById('fire-sub')!;
    this.btnBoost = document.getElementById('btn-boost') as HTMLButtonElement;
    this.boostTitle = document.getElementById('boost-title')!;
    this.boostSub = document.getElementById('boost-sub')!;
    this.btnLand = document.getElementById('btn-land') as HTMLButtonElement;
    this.landTitle = document.getElementById('land-title')!;
    this.landSub = document.getElementById('land-sub')!;
    this.btnBankRight = document.getElementById('btn-bank-right')!;
    this.footerPingDot = document.getElementById('footer-ping-dot')!;
    this.footerPing = document.getElementById('footer-ping')!;
    this.footerFpsDot = document.getElementById('footer-fps-dot');
    this.footerFps = document.getElementById('footer-fps');
    this.footerPlayers = document.getElementById('footer-players')!;
    this.footerServer = document.getElementById('footer-server')!;
    this.quickChatForm = document.getElementById('quick-chat-form') as HTMLFormElement;
    this.quickChatInput = document.getElementById('quick-chat-input') as HTMLInputElement;
    this.commsFeed = document.getElementById('comms-feed')!;

    const host = window.location.hostname;
    this.footerServer.textContent =
      host === 'localhost' || host === '127.0.0.1' ? 'LOCAL' : 'CONNECTING…';

    this.initCompassTape();
    this.updateCompassTape(0);
    this.updateCommandClock();
    window.setInterval(() => this.updateCommandClock(), 10_000);
    this.bindEvents();
  }

  setServerLabel(label: string, tooltip?: string): void {
    this.footerServer.textContent = label;
    if (tooltip) {
      this.footerServer.title = tooltip;
    }
  }

  setActiveAircraftIcon(imageUrl: string): void {
    if (this.hudJetIcon instanceof HTMLImageElement && this.hudJetIcon.src !== imageUrl) {
      this.hudJetIcon.src = imageUrl;
    }
  }

  getFlightHoldButtons(): FlightHoldButtons {
    return {
      btnBankLeft: this.btnBankLeft,
      btnBankRight: this.btnBankRight,
      btnFire: this.btnFire,
      btnBoost: this.btnBoost,
    };
  }

  private initCompassTape(): void {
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
    this.cmdCompassTape.appendChild(frag);
  }

  private bindEvents(): void {
    this.btnTakeoff.addEventListener('click', () => {
      this.callbacks.onTakeOff();
      this.btnTakeoff.blur();
    });

    this.btnLand.addEventListener('click', () => {
      this.callbacks.onLand();
      this.btnLand.blur();
    });

    this.throttleSlider.addEventListener('input', () => {
      this.callbacks.onThrottleSet(Number(this.throttleSlider.value));
    });

    this.throttleSlider.addEventListener('change', () => {
      this.throttleSlider.blur();
    });

    this.btnSpeedDown.addEventListener('click', () => {
      this.callbacks.onThrottleStep(-500);
      this.btnSpeedDown.blur();
    });

    this.btnSpeedUp.addEventListener('click', () => {
      this.callbacks.onThrottleStep(500);
      this.btnSpeedUp.blur();
    });

    this.btnAddWingman.addEventListener('click', () => {
      this.callbacks.onAddWingman();
      this.btnAddWingman.blur();
    });

    this.btnCenterJet.addEventListener('click', () => {
      this.callbacks.onRecenter();
      (this.btnCenterJet as HTMLButtonElement).blur();
    });

    this.btnOrientation.addEventListener('click', () => {
      this.callbacks.onToggleOrientation();
      (this.btnOrientation as HTMLButtonElement).blur();
    });

    this.btnZoomIn.addEventListener('click', () => {
      this.callbacks.onZoomIn();
      (this.btnZoomIn as HTMLButtonElement).blur();
    });

    this.btnZoomOut.addEventListener('click', () => {
      this.callbacks.onZoomOut();
      (this.btnZoomOut as HTMLButtonElement).blur();
    });

    this.btnGuestSave.addEventListener('click', () => {
      this.btnGuestSave.blur();
      this.callbacks.onGuestSave?.();
    });

    this.btnSignOut.addEventListener('click', () => {
      this.btnSignOut.blur();
      this.cmdSettingsPopover.classList.add('hidden');
      this.btnCmdSettings.classList.remove('active');
      this.callbacks.onSignOut();
    });

    this.cmdCompassBtn.addEventListener('click', () => {
      this.cmdCompassBtn.blur();
      this.callbacks.onToggleOrientation();
    });

    this.btnCmdHangar?.addEventListener('click', () => {
      this.cmdSettingsPopover.classList.add('hidden');
      this.btnCmdSettings.classList.remove('active');
      this.callbacks.onOpenHangar?.();
      this.btnCmdHangar?.blur();
    });

    this.popOpenHangar?.addEventListener('click', () => {
      this.cmdSettingsPopover.classList.add('hidden');
      this.btnCmdSettings.classList.remove('active');
      this.callbacks.onOpenHangar?.();
    });

    this.btnCmdSettings.addEventListener('click', (e) => {
      e.stopPropagation();
      this.btnCmdSettings.blur();
      const isOpen = !this.cmdSettingsPopover.classList.toggle('hidden');
      this.btnCmdSettings.classList.toggle('active', isOpen);
    });

    this.btnCmdStats.addEventListener('click', () => {
      this.btnCmdStats.blur();
      const hidden = this.hudLeftStack.classList.toggle('hidden');
      this.btnCmdStats.classList.toggle('active', !hidden);
    });

    this.btnDeleteJet.addEventListener('click', (e) => {
      e.stopPropagation();
      this.btnDeleteJet.blur();
      if (this.currentMainJetId) {
        this.callbacks.onDeleteJet(this.currentMainJetId);
      }
    });

    this.hudTopLeft.addEventListener('click', () => {
      this.callbacks.onCycleMainJet();
    });

    this.btnLeaderboardToggle.addEventListener('click', () => {
      this.btnLeaderboardToggle.blur();
      const collapsed = this.leaderboardList.classList.toggle('collapsed');
      this.lbChevron.classList.toggle('rotated', collapsed);
      this.btnLeaderboardToggle.setAttribute('aria-expanded', String(!collapsed));
    });

    this.popRecenter.addEventListener('click', () => {
      this.popRecenter.blur();
      this.callbacks.onRecenter();
      this.cmdSettingsPopover.classList.add('hidden');
      this.btnCmdSettings.classList.remove('active');
    });

    this.popToggleOrientation.addEventListener('click', () => {
      this.popToggleOrientation.blur();
      this.callbacks.onToggleOrientation();
      this.cmdSettingsPopover.classList.add('hidden');
      this.btnCmdSettings.classList.remove('active');
    });

    this.popToggleMapTheme.addEventListener('click', () => {
      this.popToggleMapTheme.blur();
      this.callbacks.onToggleMapTheme?.();
    });

    this.quickChatForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.quickChatInput.value.trim();
      if (text) {
        this.callbacks.onSendChat?.(text);
        this.quickChatInput.value = '';
      }
      this.quickChatInput.blur();
    });

    this.quickChatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.quickChatInput.blur();
      }
    });

    document.addEventListener('click', (e) => {
      if (this.cmdSettingsPopover.classList.contains('hidden')) return;
      const target = e.target as Node | null;
      if (
        target &&
        !this.cmdSettingsPopover.contains(target) &&
        !this.btnCmdSettings.contains(target)
      ) {
        this.cmdSettingsPopover.classList.add('hidden');
        this.btnCmdSettings.classList.remove('active');
      }
    });
  }

  showToast(message: string, victory = false): void {
    this.combatToast.textContent = message;
    this.combatToast.classList.toggle('victory', victory);
    this.combatToast.classList.remove('hidden');
    if (this.combatToastTimer !== null) {
      clearTimeout(this.combatToastTimer);
    }
    this.combatToastTimer = window.setTimeout(() => {
      this.combatToast.classList.add('hidden');
      this.combatToastTimer = null;
    }, 3200);
  }

  setPilotCallsign(callsign: string): void {
    this.hudPilot.textContent = callsign;
  }

  setZonesCount(count: number): void {
    this.hudZones.textContent = String(count);
  }

  setSignOutVisible(visible: boolean): void {
    this.btnSignOut.classList.toggle('hidden', !visible);
  }

  setGuestSaveVisible(visible: boolean): void {
    this.btnGuestSave.classList.toggle('hidden', !visible);
  }

  setMapThemeToggleVisible(visible: boolean): void {
    this.popToggleMapTheme.classList.toggle('hidden', !visible);
  }

  updateMapThemeButton(theme: 'satellite' | 'tactical'): void {
    this.popToggleMapTheme.textContent =
      theme === 'satellite' ? '🛰 Map: Satellite (Esri)' : '🗺 Map: Tactical Vector';
  }

  setSignedOutReadout(): void {
    this.hudPilot.textContent = '—';
    this.hudJet.textContent = '—';
    this.hudState.textContent = 'LOGIN';
  }

  private setText(el: Element, value: string): void {
    if (this.textCache.get(el) === value) return;
    this.textCache.set(el, value);
    el.textContent = value;
  }

  private setClass(el: Element, value: string): void {
    if (this.classCache.get(el) === value) return;
    this.classCache.set(el, value);
    el.className = value;
  }

  private setWidth(el: HTMLElement, value: string): void {
    if (this.widthCache.get(el) === value) return;
    this.widthCache.set(el, value);
    el.style.width = value;
  }

  updateCompassTape(headingDeg: number): void {
    const h = wrapHeadingDeg(headingDeg);
    const x = Math.round((h + 180) * COMPASS_PX_PER_DEG * 10) / 10;
    if (x === this.lastCompassX) return;
    this.lastCompassX = x;
    this.cmdCompassTape.style.transform = `translate3d(${(-x).toFixed(1)}px, 0, 0)`;
  }

  updateFps(fps: number): void {
    if (!this.footerFps || !this.footerFpsDot) return;
    const rounded = Math.max(0, Math.round(fps));
    this.setText(this.footerFps, String(rounded));
    const cls =
      rounded >= 50
        ? 'footer-ping-dot good'
        : rounded >= 30
          ? 'footer-ping-dot warn'
          : 'footer-ping-dot bad';
    this.setClass(this.footerFpsDot, cls);
  }

  private updateCommandClock(): void {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    this.cmdClockTime.textContent = `${hh}:${mm}`;

    const offsetMin = -now.getTimezoneOffset();
    const sign = offsetMin >= 0 ? '+' : '-';
    const absMin = Math.abs(offsetMin);
    const tzH = Math.floor(absMin / 60);
    const tzM = absMin % 60;
    this.cmdClockTz.textContent =
      tzM === 0 ? `UTC${sign}${tzH}` : `UTC${sign}${tzH}:${String(tzM).padStart(2, '0')}`;
  }

  updateOnlineBadge(opts: {
    signedIn: boolean;
    replacedByOtherTab: boolean;
    connected: boolean;
    onlineCount: number;
  }): void {
    this.hudOnlineDot.classList.remove('live', 'warn');
    this.hudOnline.classList.remove('live');
    if (!opts.signedIn) {
      this.hudOnline.textContent = 'SIGN IN';
      this.footerPlayers.textContent = '0';
      return;
    }
    if (opts.replacedByOtherTab) {
      this.hudOnline.textContent = 'IN ANOTHER TAB';
      this.hudOnlineDot.classList.add('warn');
      return;
    }
    if (!opts.connected) {
      this.hudOnline.textContent = 'CONNECTING…';
      this.hudOnlineDot.classList.add('warn');
      return;
    }
    const totalOnline = Math.max(1, opts.onlineCount);
    const unit = totalOnline === 1 ? 'PLAYER' : 'PLAYERS';
    this.hudOnline.textContent = `ONLINE • ${totalOnline} ${unit}`;
    this.hudOnline.classList.add('live');
    this.hudOnlineDot.classList.add('live');
    this.footerPlayers.textContent = String(totalOnline);
  }

  updatePing(rttMs: number | null): void {
    this.footerPingDot.classList.remove('good', 'warn', 'bad');
    if (rttMs === null) {
      this.footerPing.textContent = '--';
      return;
    }
    this.footerPing.textContent = `${rttMs}ms`;
    if (rttMs <= 80) {
      this.footerPingDot.classList.add('good');
    } else if (rttMs <= 180) {
      this.footerPingDot.classList.add('warn');
    } else {
      this.footerPingDot.classList.add('bad');
    }
  }

  focusChatInput(): void {
    // Defer focus past the current keydown/keypress tick so the opening Enter key
    // cannot immediately submit the empty form and blur the input.
    window.setTimeout(() => {
      this.quickChatInput.focus();
    }, 0);
  }

  pushChatMessage(callsign: string, text: string): void {
    const row = document.createElement('div');
    row.className = 'comms-line';
    const sender = document.createElement('strong');
    sender.textContent = callsign;
    const sep = document.createTextNode(': ');
    const body = document.createElement('span');
    body.textContent = text;
    row.append(sender, sep, body);
    this.commsFeed.appendChild(row);

    while (this.commsFeed.childElementCount > 4) {
      this.commsFeed.firstElementChild?.remove();
    }

    window.setTimeout(() => {
      row.classList.add('fading');
      window.setTimeout(() => row.remove(), 400);
    }, 8000);
  }

  updateCenterButton(following: boolean): void {
    if (following) {
      this.centerLabel.textContent = 'Locked on Jet';
      this.btnCenterJet.classList.add('following');
      this.btnCenterJet.classList.remove('free-cam');
    } else {
      this.centerLabel.textContent = 'Center on Jet (C)';
      this.btnCenterJet.classList.remove('following');
      this.btnCenterJet.classList.add('free-cam');
    }
  }

  updateOrientationButton(mode: 'nose-up' | 'north-up'): void {
    if (mode === 'nose-up') {
      this.orientationLabel.textContent = 'Nose-Up';
      this.btnOrientation.classList.remove('north-up');
    } else {
      this.orientationLabel.textContent = 'North-Up';
      this.btnOrientation.classList.add('north-up');
    }
  }

  syncGameConfig(): void {
    this.throttleSlider.min = String(ACTIVE_GAME_CONFIG.flight.minCruiseSpeedKmh);
    this.throttleSlider.max = String(ACTIVE_GAME_CONFIG.flight.maxCruiseSpeedKmh);
  }

  updateFlightControls(main: HudJetView | null, ownedJetsCount: number): void {
    this.currentMainJetId = main?.id ?? null;
    if (!main) {
      this.btnTakeoff.classList.add('hidden');
      this.throttleBar.classList.add('hidden');
      this.steerRow.classList.add('hidden');
      this.btnAddWingman.classList.add('hidden');
      this.btnDeleteJet.classList.add('hidden');
      return;
    }
    const maxJets = ACTIVE_GAME_CONFIG.fleet.maxOwnedJets;
    this.btnAddWingman.classList.remove('hidden');
    this.btnAddWingman.disabled = ownedJetsCount >= maxJets;
    this.btnAddWingman.textContent =
      ownedJetsCount >= maxJets
        ? `Fleet Full (${maxJets})`
        : `＋ Add Wingman (${ownedJetsCount}/${maxJets})`;

    if (main.jet.flying) {
      this.btnTakeoff.classList.add('hidden');
      this.throttleBar.classList.remove('hidden');
      this.steerRow.classList.remove('hidden');
      this.btnDeleteJet.classList.add('hidden');
      this.updateThrottleUI(main);
    } else {
      this.btnTakeoff.classList.remove('hidden');
      this.throttleBar.classList.add('hidden');
      this.steerRow.classList.add('hidden');
      this.btnDeleteJet.classList.remove('hidden');
      const canDelete = ownedJetsCount > 1;
      this.btnDeleteJet.disabled = !canDelete;
      this.btnDeleteJet.title = canDelete
        ? `Delete parked plane ${main.label}`
        : 'Cannot delete your last plane';
    }
  }

  updateThrottleUI(main: HudJetView): void {
    if (!main.jet.flying) return;
    const targetRounded = Math.round(main.jet.throttleSpeedKmh / 100) * 100;
    if (document.activeElement !== this.throttleSlider) {
      const nextVal = String(
        Math.max(
          ACTIVE_GAME_CONFIG.flight.minCruiseSpeedKmh,
          Math.min(ACTIVE_GAME_CONFIG.flight.maxCruiseSpeedKmh, targetRounded)
        )
      );
      if (this.throttleSlider.value !== nextVal) {
        this.throttleSlider.value = nextVal;
      }
    }
    const actualKmh = Math.round(main.jet.speedKmh);
    if (main.jet.boostPhase === 'boosting') {
      this.setText(this.throttleReadout, `${actualKmh.toLocaleString('en-US')} km/h ⚡`);
      this.setClass(this.throttleReadout, 'throttle-readout boosting');
    } else if (main.jet.boostPhase === 'cooldown') {
      this.setText(this.throttleReadout, `${actualKmh.toLocaleString('en-US')} km/h`);
      this.setClass(this.throttleReadout, 'throttle-readout cooldown');
    } else {
      this.setText(
        this.throttleReadout,
        `${Math.round(main.jet.throttleSpeedKmh).toLocaleString('en-US')} km/h`
      );
      this.setClass(this.throttleReadout, 'throttle-readout');
    }
  }

  updateMainFrameHud(opts: {
    main: HudJetView | null;
    ownedJets: readonly HudJetView[];
    targetingJetId: string | null;
    cameraBearingDeg: number;
    respawnCountdownSec: number;
    nowMs?: number;
  }): void {
    const { main, ownedJets, targetingJetId, cameraBearingDeg, respawnCountdownSec } = opts;
    const nowMs = opts.nowMs ?? performance.now();
    this.currentMainJetId = main?.id ?? null;

    // 60 FPS GPU-composited heading tape & compass arrow (dirty-checked)
    if (main) {
      this.updateCompassTape(main.jet.headingDeg);
      const roundedBearing = Math.round(-cameraBearingDeg * 5) / 5;
      if (roundedBearing !== this.lastCompassArrowDeg) {
        this.lastCompassArrowDeg = roundedBearing;
        this.compassArrow.style.transform = `rotate(${roundedBearing}deg)`;
      }
    } else {
      this.updateCompassTape(cameraBearingDeg);
    }

    // Throttle text/class HUD mutations to ~15 Hz (66ms) to keep 60 FPS frames allocation & layout free
    if (nowMs - this.lastTextHudUpdateMs < 66) return;
    this.lastTextHudUpdateMs = nowMs;

    if (main) {
      const jet = main.jet;
      this.setText(
        this.hudJet,
        ownedJets.length > 1 ? `${main.label} (${ownedJets.length})` : main.label
      );
      this.setText(this.hudHp, `${Math.round(jet.hp)}/${jet.maxHp}`);
      const hpRatio = jet.maxHp > 0 ? jet.hp / jet.maxHp : 0;
      const hpClass = hpRatio > 0.6 ? 'hp-good' : hpRatio > 0.3 ? 'hp-warn' : 'hp-low';
      this.setClass(this.hudHp, hpClass);
      this.setClass(this.hudHpFill, `aircraft-hp-fill ${hpClass}`);
      this.setWidth(this.hudHpFill, `${Math.max(0, Math.min(100, hpRatio * 100)).toFixed(1)}%`);

      this.hudJetIcon.classList.toggle('boosting', jet.flying && jet.boostPhase === 'boosting');
      const statusDotClass =
        hpRatio <= 0.3 || jet.boostPhase === 'cooldown'
          ? 'aircraft-status-dot danger'
          : jet.boostPhase === 'boosting'
            ? 'aircraft-status-dot warn'
            : jet.flying
              ? 'aircraft-status-dot online'
              : 'aircraft-status-dot';
      this.setClass(this.hudStatusDot, statusDotClass);

      let stateText: string;
      if (targetingJetId) {
        const tJet = ownedJets.find((j) => j.id === targetingJetId);
        stateText = tJet ? `LOCKING ${tJet.label}` : 'SELECTING';
      } else if (!jet.flying) {
        stateText = jet.hp < jet.maxHp ? 'REPAIRING' : 'PARKED';
      } else if (jet.waypoint?.phase === 'landing') {
        stateText = 'LANDING';
      } else if (jet.boostPhase === 'boosting') {
        stateText = `BOOST ${jet.boostFuelSec.toFixed(1)}s`;
      } else if (jet.boostPhase === 'cooldown') {
        stateText = `COOLING ${Math.ceil(jet.boostTimerSec)}s`;
      } else if (jet.waypoint?.phase === 'orbiting') {
        stateText = 'ORBITING';
      } else if (jet.waypoint?.phase === 'enroute') {
        stateText = 'AUTOPILOT';
      } else {
        stateText = 'AIRBORNE';
      }
      this.setText(this.hudState, stateText);

      this.setText(this.hudSpeed, `${Math.round(jet.speedKmh).toLocaleString()} km/h`);
      this.setText(this.hudAmmo, `${main.gun.ammo}/${main.gun.maxAmmo}`);
      this.updateThrottleUI(main);
      this.updateFireButton(main);
      this.updateBoostButton(main);
      this.updateLandButton(main);
      this.updateEventCard(main, respawnCountdownSec);
    } else {
      this.hudJetIcon.classList.remove('boosting');
      this.setClass(this.hudStatusDot, 'aircraft-status-dot');
      if (respawnCountdownSec > 0) {
        this.setText(this.hudState, `RESPAWN ${Math.ceil(respawnCountdownSec)}s`);
        this.setText(this.hudJet, '0');
        this.setText(this.hudHp, '0/100');
        this.setClass(this.hudHp, 'hp-low');
        this.setClass(this.hudHpFill, 'aircraft-hp-fill hp-low');
        this.setWidth(this.hudHpFill, '0%');
        this.setClass(this.hudStatusDot, 'aircraft-status-dot danger');
        this.setText(this.hudSpeed, '0 km/h');
      }
      this.updateEventCard(null, respawnCountdownSec);
    }
  }

  private updateLandButton(main: HudJetView): void {
    if (!main.jet.flying) return;
    if (main.jet.landingTargetTerritoryId) {
      this.setText(this.landTitle, 'LANDING…');
      this.setText(this.landSub, 'CLICK TO CANCEL');
      this.btnLand.classList.add('landing');
    } else {
      this.setText(this.landTitle, 'LAND (L)');
      this.setText(this.landSub, 'AUTO REPAIR');
      this.btnLand.classList.remove('landing');
    }
  }

  private updateFireButton(main: HudJetView): void {
    if (!main.jet.flying) return;
    if (main.gun.ammo === 0) {
      this.setText(this.fireTitle, 'REFILLING');
      this.setText(this.fireSub, `${Math.ceil(main.gun.refillTimerSec)}s`);
      this.btnFire.classList.add('empty');
    } else {
      this.setText(this.fireTitle, 'FIRE (F)');
      this.setText(this.fireSub, `× ${main.gun.ammo}`);
      this.btnFire.classList.remove('empty');
    }
  }

  private updateBoostButton(main: HudJetView): void {
    if (!main.jet.flying) return;
    if (main.jet.boostPhase === 'boosting') {
      this.setText(this.boostTitle, 'BOOSTING');
      this.setText(
        this.boostSub,
        `${main.jet.boostFuelSec.toFixed(1)}s • +${Math.round(ACTIVE_GAME_CONFIG.flight.boostBonusKmh / 1000)}K`
      );
      this.setClass(this.btnBoost, 'dock-hex-btn dock-boost boosting');
      if (this.btnBoost.disabled) this.btnBoost.disabled = false;
    } else if (main.jet.boostPhase === 'cooldown') {
      this.setText(this.boostTitle, 'COOLING');
      this.setText(this.boostSub, `${main.jet.boostTimerSec.toFixed(1)}s`);
      this.setClass(this.btnBoost, 'dock-hex-btn dock-boost cooldown');
      if (!this.btnBoost.disabled) this.btnBoost.disabled = true;
    } else {
      const fuelSec = main.jet.boostFuelSec;
      const boostDur = ACTIVE_GAME_CONFIG.flight.boostDurationSec;
      this.setText(this.boostTitle, 'BOOST (SPACE)');
      const boostTag = `+${Math.round(ACTIVE_GAME_CONFIG.flight.boostBonusKmh / 1000)}K`;
      this.setText(
        this.boostSub,
        fuelSec < boostDur - 0.1
          ? `${fuelSec.toFixed(1)}s • ${boostTag}`
          : `${boostDur.toFixed(1)}s • ${boostTag}`
      );
      this.setClass(this.btnBoost, 'dock-hex-btn dock-boost ready');
      if (this.btnBoost.disabled) this.btnBoost.disabled = false;
    }
  }

  private updateEventCard(main: HudJetView | null, respawnCountdownSec: number): void {
    if (respawnCountdownSec > 0) {
      this.setClass(this.eventCard, 'event-card danger');
      this.setText(this.eventTitle, 'BASE REDEPLOY');
      this.setText(this.eventSub, 'Carving new home zone');
      this.setText(this.eventTimer, `00:${String(Math.ceil(respawnCountdownSec)).padStart(2, '0')}`);
      const respawnDelay = Math.max(1, ACTIVE_GAME_CONFIG.fleet.wipeoutRespawnDelaySec);
      const pct = Math.max(0, Math.min(100, (respawnCountdownSec / respawnDelay) * 100));
      this.setWidth(this.eventProgressFill, `${pct.toFixed(1)}%`);
      return;
    }

    if (!main) {
      this.setClass(this.eventCard, 'event-card hidden');
      return;
    }

    const jet = main.jet;

    if (jet.flying && jet.boostPhase === 'cooldown') {
      this.setClass(this.eventCard, 'event-card danger');
      this.setText(this.eventTitle, 'ENGINE COOLDOWN');
      this.setText(
        this.eventSub,
        `Speed capped at ${Math.round(ACTIVE_GAME_CONFIG.flight.cooldownSpeedKmh).toLocaleString('en-US')} km/h`
      );
      this.setText(this.eventTimer, `${jet.boostTimerSec.toFixed(1)}s`);
      const cooldownDur = Math.max(0.1, ACTIVE_GAME_CONFIG.flight.boostCooldownSec);
      const pct = Math.max(0, Math.min(100, (jet.boostTimerSec / cooldownDur) * 100));
      this.setWidth(this.eventProgressFill, `${pct.toFixed(1)}%`);
      return;
    }

    if (jet.flying && jet.boostPhase === 'boosting') {
      this.setClass(this.eventCard, 'event-card warn');
      this.setText(this.eventTitle, 'AFTERBURNER ACTIVE');
      this.setText(
        this.eventSub,
        `+${ACTIVE_GAME_CONFIG.flight.boostBonusKmh.toLocaleString('en-US')} km/h (${Math.round(jet.speedKmh).toLocaleString()} km/h)`
      );
      this.setText(this.eventTimer, `${jet.boostFuelSec.toFixed(1)}s`);
      const boostDur = Math.max(0.1, ACTIVE_GAME_CONFIG.flight.boostDurationSec);
      const pct = Math.max(0, Math.min(100, (jet.boostFuelSec / boostDur) * 100));
      this.setWidth(this.eventProgressFill, `${pct.toFixed(1)}%`);
      return;
    }

    if (jet.flying && jet.waypoint?.phase === 'landing') {
      const distKm = approxDistanceKm(jet.lat, jet.lng, jet.waypoint.lat, jet.waypoint.lng);
      const etaSec = jet.speedKmh > 1 ? (distKm / jet.speedKmh) * 3600 : 0;
      this.setClass(this.eventCard, 'event-card');
      this.setText(this.eventTitle, 'LANDING APPROACH');
      this.setText(this.eventSub, `${distKm.toFixed(1)} km to base`);
      this.setText(this.eventTimer, formatMMSS(etaSec));
      const pct = Math.max(8, Math.min(100, (1 - Math.min(distKm, 25) / 25) * 100));
      this.setWidth(this.eventProgressFill, `${pct.toFixed(1)}%`);
      return;
    }

    if (jet.flying && jet.waypoint?.phase === 'enroute') {
      const distKm = approxDistanceKm(jet.lat, jet.lng, jet.waypoint.lat, jet.waypoint.lng);
      const etaSec = jet.speedKmh > 1 ? (distKm / jet.speedKmh) * 3600 : 0;
      this.setClass(this.eventCard, 'event-card');
      this.setText(this.eventTitle, 'AUTOPILOT LOCK');
      this.setText(this.eventSub, `${distKm.toFixed(1)} km to target`);
      this.setText(this.eventTimer, formatMMSS(etaSec));
      const pct = Math.max(8, Math.min(100, (1 - Math.min(distKm, 40) / 40) * 100));
      this.setWidth(this.eventProgressFill, `${pct.toFixed(1)}%`);
      return;
    }

    this.setClass(this.eventCard, 'event-card hidden');
  }

  updateFleetList(
    ownedJets: readonly HudJetView[],
    main: HudJetView | null,
    nowMs: number,
    force = false
  ): void {
    if (!force && nowMs - this.lastFleetListUpdateMs < 250) return;
    this.lastFleetListUpdateMs = nowMs;

    const others = ownedJets.filter((j) => j.id !== main?.id);

    if (others.length === 0) {
      this.fleetListCard.classList.add('hidden');
      if (this.fleetListEl.childElementCount > 0) {
        this.fleetListEl.innerHTML = '';
      }
      this.fleetCountEl.textContent = '0';
      return;
    }

    this.fleetListCard.classList.remove('hidden');
    this.fleetCountEl.textContent = String(others.length);

    // Reuse existing rows in place when IDs haven't changed so clicks never drop at 60 FPS
    const currentCount = this.fleetListEl.childElementCount;
    let structureChanged = currentCount !== others.length;
    if (!structureChanged) {
      for (let i = 0; i < others.length; i++) {
        const el = this.fleetListEl.children[i] as HTMLElement;
        if (el.dataset.jetId !== others[i].id) {
          structureChanged = true;
          break;
        }
      }
    }

    if (structureChanged) {
      this.fleetListEl.innerHTML = '';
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
          this.callbacks.onSelectJet(item.id);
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
          this.callbacks.onDeleteJet(item.id);
        });

        wrap.append(btn, delBtn);
        this.fleetListEl.appendChild(wrap);
      }
    }

    for (let i = 0; i < others.length; i++) {
      const item = others[i];
      const wrap = this.fleetListEl.children[i] as HTMLElement | undefined;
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
        distEl.textContent =
          distKm < 1 ? '<1 km' : `${distKm < 10 ? distKm.toFixed(1) : Math.round(distKm)} km`;
      } else {
        distEl.textContent = '';
      }

      delBtn.classList.toggle('hidden', item.jet.flying);
    }
  }

  updateLeaderboard(opts: {
    nowMs: number;
    force?: boolean;
    selfPlayerId: string | null;
    selfCallsign: string | null;
    ownedZonesCount: number;
    ownedJets: readonly HudJetView[];
    remoteTerritories: Iterable<NetTerritory>;
    remoteJets: Iterable<HudRemoteJetView>;
  }): void {
    if (!opts.force && opts.nowMs - this.lastLeaderboardUpdateMs < 500) return;
    this.lastLeaderboardUpdateMs = opts.nowMs;

    const scores = new Map<
      string,
      { callsign: string; zones: number; airborne: number; parked: number; isMe: boolean }
    >();

    if (opts.selfPlayerId && opts.selfCallsign) {
      let airborne = 0;
      let parked = 0;
      for (const j of opts.ownedJets) {
        if (j.jet.flying) airborne++;
        else parked++;
      }
      scores.set(opts.selfPlayerId, {
        callsign: opts.selfCallsign,
        zones: opts.ownedZonesCount,
        airborne,
        parked,
        isMe: true,
      });
    }

    for (const t of opts.remoteTerritories) {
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

    for (const rj of opts.remoteJets) {
      if (isBotOwnerId(rj.ownerId)) continue;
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

    const signature =
      ranked.length === 0
        ? 'EMPTY'
        : ranked.map((r) => `${r.isMe ? 1 : 0}:${r.callsign}:${r.score}`).join('|');

    if (signature === this.lastLeaderboardSignature) return;
    this.lastLeaderboardSignature = signature;

    this.leaderboardList.innerHTML = '';
    if (ranked.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'lb-empty';
      empty.textContent = 'Sign in to join rankings';
      this.leaderboardList.appendChild(empty);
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
      this.leaderboardList.appendChild(li);
    });
  }

  showMissionStart(mission: BotMissionStartEvent): void {
    if (!this.missionAlertCard) return;
    if (this.missionCompleteTimer !== null) {
      window.clearTimeout(this.missionCompleteTimer);
      this.missionCompleteTimer = null;
    }
    this.missionAlertCard.classList.remove('hidden', 'complete');
    if (this.missionAlertTitle) {
      this.setText(this.missionAlertTitle, mission.title);
    }
    if (this.missionThreatBadge) {
      this.setText(this.missionThreatBadge, `THREAT: ${mission.threatLevel}`);
    }
    if (this.missionAlertBody) {
      this.setText(this.missionAlertBody, mission.objective);
    }
    if (this.missionTargetCallsign) {
      this.setText(this.missionTargetCallsign, mission.botCallsigns.join(' · '));
    }
    if (this.missionAlertTelemetry) {
      this.missionAlertTelemetry.classList.remove('hidden');
    }
    if (this.missionAlertWarning) {
      this.missionAlertWarning.classList.add('hidden');
    }
  }

  updateMissionTelemetry(opts: {
    bearingDeg: number;
    distanceKm: number;
    callsign: string;
    cameraBearingDeg: number;
  }): void {
    if (!this.missionAlertCard || this.missionAlertCard.classList.contains('hidden')) return;
    if (this.missionAlertCard.classList.contains('complete')) return;

    const relAngle = Math.round(wrapHeadingDeg(opts.bearingDeg - opts.cameraBearingDeg));
    if (this.missionBearingArrow && relAngle !== this.lastMissionArrowDeg) {
      this.lastMissionArrowDeg = relAngle;
      this.missionBearingArrow.style.transform = `rotate(${relAngle}deg)`;
    }
    if (this.missionTargetCallsign) {
      this.setText(this.missionTargetCallsign, opts.callsign);
    }
    if (this.missionTargetDist) {
      this.setText(this.missionTargetDist, `${opts.distanceKm.toFixed(1)} km`);
    }
  }

  showMissionComplete(mission: BotMissionCompleteEvent): void {
    if (!this.missionAlertCard) return;
    if (this.missionCompleteTimer !== null) {
      window.clearTimeout(this.missionCompleteTimer);
    }
    this.missionAlertCard.classList.remove('hidden');
    this.missionAlertCard.classList.add('complete');
    if (this.missionAlertTitle) {
      this.setText(this.missionAlertTitle, mission.title);
    }
    if (this.missionThreatBadge) {
      this.setText(this.missionThreatBadge, 'CLEARED');
    }
    if (this.missionAlertBody) {
      this.setText(this.missionAlertBody, mission.message);
    }
    if (this.missionAlertTelemetry) {
      this.missionAlertTelemetry.classList.add('hidden');
    }
    if (this.missionAlertWarning) {
      this.missionAlertWarning.classList.remove('hidden');
      this.setText(this.missionAlertWarning, mission.warning);
    }
    this.missionCompleteTimer = window.setTimeout(() => {
      this.missionCompleteTimer = null;
      this.missionAlertCard?.classList.add('hidden');
      this.missionAlertCard?.classList.remove('complete');
    }, 8500);
  }

  clearMissionAlert(): void {
    if (this.missionCompleteTimer !== null) {
      window.clearTimeout(this.missionCompleteTimer);
      this.missionCompleteTimer = null;
    }
    this.missionAlertCard?.classList.add('hidden');
    this.missionAlertCard?.classList.remove('complete');
  }
}
