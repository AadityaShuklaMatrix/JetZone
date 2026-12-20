import { FALLBACK_REGIONS, GAME_CONFIG } from '../shared/config';
import { LatLng, distanceKm, bearingRad } from '../shared/grid';
import { AuthPayload, ClientEvent } from '../shared/protocol';
import { FlightCamOrientation, ViewMode } from './mapView';
import { ClientStateStore } from './net';

export interface HudCallbacks {
  send: (event: ClientEvent) => void;
  toggleViewMode: () => void;
  toggleOrientation: () => void;
  getViewMode: () => ViewMode;
  getOrientation: () => FlightCamOrientation;
  setTurnInput: (dir: -1 | 0 | 1) => void;
  setBoostInput: (active: boolean) => void;
  fireWeapon: (weapon: 'bullet' | 'missile') => void;
  openLeaveModal: () => void;
  closeLeaveModal: () => void;
  confirmLeave: () => void;
  clearLeaveWaypoints: () => void;
  toggleLeaveWaypointDraw: () => void;
  selectJet: (jetId: string) => void;
  focusJetOnMap: (jetId: string) => void;
}

export class GameHUD {
  private loginVisible = true;
  private loginError = '';
  private gps: LatLng | null = null;
  private gpsStatus = 'Requesting GPS...';
  private fallbackRegionIndex = 0;
  private leftOverlay: HTMLDivElement;
  private miniRadarCanvas: HTMLCanvasElement | null = null;
  private lastRosterKey = '';
  private lastCommsKey = '';
  private lastModalKey = '';
  private fleetPanelOpen = typeof window !== 'undefined' ? window.innerWidth >= 768 : true;

  private telSpeed!: HTMLElement;
  private telHp!: HTMLElement;
  private telHpFill!: HTMLElement;
  private telBullets!: HTMLElement;
  private telMissiles!: HTMLElement;
  private telModeBadge!: HTMLElement;
  private telBoostFill!: HTMLElement;
  private telBoostLabel!: HTMLElement;
  private viewBtn!: HTMLButtonElement;
  private fleetBtn!: HTMLButtonElement;
  private orientBtn!: HTMLButtonElement;
  private landBtn!: HTMLButtonElement;
  private takeoffBtn!: HTMLButtonElement;
  private botBtn!: HTMLButtonElement;
  private alertStack!: HTMLElement;
  private dynamicLayer!: HTMLElement;
  private modalLayer!: HTMLElement;
  private loginLayer!: HTMLElement;
  private hudWrapper!: HTMLElement;
  private commsLayer!: HTMLElement;
  private inviteLayer!: HTMLElement;
  private fleetLayer!: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly store: ClientStateStore,
    private readonly cb: HudCallbacks
  ) {
    this.leftOverlay = document.createElement('div');
    this.buildShell();
    this.renderLoginModal();
    this.requestGps();
  }

  private buildShell(): void {
    this.root.innerHTML = `
      <div id="gj-hud" style="display:none;">
        <div class="top-bar">
          <div class="telemetry-panel">
            <div class="stat-chip"><span class="k">Speed</span><span class="v" id="tel-speed">0 km/h</span></div>
            <div class="stat-chip">
              <span class="k">HP <span id="tel-hp">100</span></span>
              <div class="hp-bar-wrap"><div class="hp-bar-fill" id="tel-hp-fill" style="width:100%"></div></div>
            </div>
            <div class="stat-chip"><span class="k">Bullets</span><span class="v" id="tel-bullets">40/40</span></div>
            <div class="stat-chip"><span class="k">Missiles</span><span class="v" id="tel-missiles">4/4</span></div>
            <div class="stat-chip">
              <span class="k" id="tel-boost-lbl">Boost</span>
              <div class="boost-bar-wrap"><div class="boost-bar-fill" id="tel-boost-fill" style="width:100%"></div></div>
            </div>
            <span class="badge badge-cruise" id="tel-mode-badge">CRUISE</span>
          </div>
          <div class="top-actions">
            <button class="btn" id="btn-fleet">FLEET</button>
            <button class="btn" id="btn-orient">NOSE-UP</button>
            <button class="btn btn-primary" id="btn-view">DEFCON MAP [M]</button>
            <button class="btn" id="btn-dev-bot" style="display:none;">+ TEST BOT</button>
            <button class="btn btn-danger" id="btn-leave">LEAVE</button>
          </div>
        </div>
        <canvas class="mini-radar" id="mini-radar-canvas" width="252" height="252"></canvas>
        <div class="alert-stack" id="alert-stack"></div>
        <div id="fleet-layer"></div>
        <div id="invite-layer"></div>
        <div id="comms-layer"></div>
        <div class="bottom-controls">
          <div class="ctrl-cluster">
            <button class="btn" id="btn-bank-l">◀ BANK [A]</button>
            <button class="btn" id="btn-bank-r">BANK ▶ [D]</button>
            <button class="btn btn-warn" id="btn-boost">BOOST [SHIFT]</button>
          </div>
          <div class="ctrl-cluster">
            <button class="btn btn-primary" id="btn-takeoff">TAKE OFF</button>
            <button class="btn" id="btn-land">LAND</button>
            <button class="btn btn-warn" id="btn-gun">GUN [SPACE]</button>
            <button class="btn btn-danger" id="btn-missile">MISSILE [E]</button>
          </div>
        </div>
      </div>
      <div id="dynamic-layer"></div>
      <div id="modal-layer"></div>
      <div id="login-layer"></div>
    `;

    this.hudWrapper = this.root.querySelector('#gj-hud')!;
    this.telSpeed = this.root.querySelector('#tel-speed')!;
    this.telHp = this.root.querySelector('#tel-hp')!;
    this.telHpFill = this.root.querySelector('#tel-hp-fill')!;
    this.telBullets = this.root.querySelector('#tel-bullets')!;
    this.telMissiles = this.root.querySelector('#tel-missiles')!;
    this.telModeBadge = this.root.querySelector('#tel-mode-badge')!;
    this.telBoostFill = this.root.querySelector('#tel-boost-fill')!;
    this.telBoostLabel = this.root.querySelector('#tel-boost-lbl')!;
    this.viewBtn = this.root.querySelector('#btn-view')!;
    this.fleetBtn = this.root.querySelector('#btn-fleet')!;
    this.orientBtn = this.root.querySelector('#btn-orient')!;
    this.landBtn = this.root.querySelector('#btn-land')!;
    this.takeoffBtn = this.root.querySelector('#btn-takeoff')!;
    this.botBtn = this.root.querySelector('#btn-dev-bot')!;
    this.alertStack = this.root.querySelector('#alert-stack')!;
    this.fleetLayer = this.root.querySelector('#fleet-layer')!;
    this.inviteLayer = this.root.querySelector('#invite-layer')!;
    this.commsLayer = this.root.querySelector('#comms-layer')!;
    this.dynamicLayer = this.root.querySelector('#dynamic-layer')!;
    this.modalLayer = this.root.querySelector('#modal-layer')!;
    this.loginLayer = this.root.querySelector('#login-layer')!;
    this.miniRadarCanvas = this.root.querySelector('#mini-radar-canvas');

    this.viewBtn.addEventListener('click', () => this.cb.toggleViewMode());
    this.fleetBtn.addEventListener('click', () => {
      this.fleetPanelOpen = !this.fleetPanelOpen;
      this.lastRosterKey = '';
    });
    this.orientBtn.addEventListener('click', () => this.cb.toggleOrientation());
    this.botBtn.addEventListener('click', () => this.cb.send({ type: 'DEV_SPAWN_BOT' }));
    this.root.querySelector('#btn-leave')!.addEventListener('click', () => this.cb.openLeaveModal());

    this.takeoffBtn.addEventListener('click', () => {
      if (this.store.mainJetId) this.cb.send({ type: 'TAKEOFF', jetId: this.store.mainJetId });
    });
    this.landBtn.addEventListener('click', () => {
      if (this.store.mainJetId) this.cb.send({ type: 'LAND', jetId: this.store.mainJetId });
    });
    this.root.querySelector('#btn-gun')!.addEventListener('click', () => this.cb.fireWeapon('bullet'));
    this.root.querySelector('#btn-missile')!.addEventListener('click', () => this.cb.fireWeapon('missile'));

    const bindHold = (id: string, onDown: () => void, onUp: () => void) => {
      const el = this.root.querySelector(id) as HTMLElement;
      el.addEventListener('pointerdown', e => {
        e.preventDefault();
        onDown();
      });
      el.addEventListener('pointerup', onUp);
      el.addEventListener('pointerleave', onUp);
      el.addEventListener('pointercancel', onUp);
    };
    bindHold('#btn-bank-l', () => this.cb.setTurnInput(-1), () => this.cb.setTurnInput(0));
    bindHold('#btn-bank-r', () => this.cb.setTurnInput(1), () => this.cb.setTurnInput(0));
    bindHold('#btn-boost', () => this.cb.setBoostInput(true), () => this.cb.setBoostInput(false));

    void this.leftOverlay;
    void this.dynamicLayer;
  }

  private requestGps(): void {
    if (!navigator.geolocation) {
      this.gpsStatus = 'GPS unavailable — choose a hub region below.';
      this.updateGpsText();
      return;
    }
    navigator.geolocation.getCurrentPosition(
      pos => {
        this.gps = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        this.gpsStatus = `GPS ready (${this.gps.lat.toFixed(2)}, ${this.gps.lng.toFixed(2)})`;
        this.updateGpsText();
      },
      () => {
        this.gpsStatus = 'GPS denied — using selected fallback region.';
        this.updateGpsText();
      },
      { timeout: 6000 }
    );
  }

  private updateGpsText(): void {
    const el = this.loginLayer.querySelector('#gps-status');
    if (el) el.textContent = this.gpsStatus;
  }

  showLogin(errorMsg = ''): void {
    this.loginVisible = true;
    this.loginError = errorMsg;
    this.hudWrapper.style.display = 'none';
    this.renderLoginModal();
  }

  hideLogin(): void {
    this.loginVisible = false;
    this.loginError = '';
    this.loginLayer.innerHTML = '';
    this.hudWrapper.style.display = 'block';
    this.botBtn.style.display = this.store.devMode ? 'inline-block' : 'none';
  }

  setLoginError(msg: string): void {
    this.loginError = msg;
    if (this.loginVisible) this.renderLoginModal();
  }

  private renderLoginModal(): void {
    const optionsHtml = FALLBACK_REGIONS.map(
      (r, idx) =>
        `<option value="${idx}" ${idx === this.fallbackRegionIndex ? 'selected' : ''}>${r.name}</option>`
    ).join('');

    let savedToken = '';
    try {
      savedToken = localStorage.getItem('globejet_token') ?? '';
    } catch {
      savedToken = '';
    }

    this.loginLayer.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-card">
          <h1>GLOBEJET</h1>
          <p class="modal-sub">Claim a 5 km × 5 km square on Earth. Fly over live terrain, dogfight on radar, and capture rival airspace.</p>
          ${this.loginError ? `<div class="error-text">${this.escape(this.loginError)}</div>` : ''}
          <form id="login-form">
            <div class="field">
              <label>Callsign (3–16 chars)</label>
              <input id="inp-callsign" type="text" maxlength="16" placeholder="e.g. Maverick" required />
            </div>
            <div class="field">
              <label>PIN / Password (optional, protects your squares)</label>
              <input id="inp-pin" type="password" placeholder="Optional PIN" />
            </div>
            <div class="field">
              <label>Fallback Spawn Region</label>
              <select id="inp-region">${optionsHtml}</select>
              <div class="hint-line" id="gps-status">${this.escape(this.gpsStatus)}</div>
            </div>
            <div style="display:flex; gap:8px; margin-top:14px;">
              <button class="btn btn-primary" type="submit" style="flex:1;">LAUNCH</button>
              ${
                savedToken
                  ? `<button class="btn" type="button" id="btn-resume">RESUME</button>`
                  : ''
              }
            </div>
          </form>
        </div>
      </div>
    `;

    const form = this.loginLayer.querySelector('#login-form') as HTMLFormElement;
    const regionSel = this.loginLayer.querySelector('#inp-region') as HTMLSelectElement;
    regionSel.addEventListener('change', () => {
      this.fallbackRegionIndex = Number(regionSel.value);
    });

    form.addEventListener('submit', e => {
      e.preventDefault();
      const callsign = (this.loginLayer.querySelector('#inp-callsign') as HTMLInputElement).value;
      const pin = (this.loginLayer.querySelector('#inp-pin') as HTMLInputElement).value;
      const payload: AuthPayload = {
        callsign,
        pin: pin || undefined,
        gps: this.gps ?? undefined,
        fallbackRegionIndex: this.fallbackRegionIndex,
      };
      this.cb.send({ type: 'AUTH', payload });
    });

    const resumeBtn = this.loginLayer.querySelector('#btn-resume');
    if (resumeBtn && savedToken) {
      resumeBtn.addEventListener('click', () => {
        this.cb.send({ type: 'AUTH', payload: { token: savedToken } });
      });
    }
  }

  private escape(s: string): string {
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** Called every animation frame for smooth HUD telemetry & mini-radar updates. */
  updateFrame(serverNowMs: number): void {
    if (this.loginVisible || !this.store.playerId) return;

    const mainJet = this.store.mainJetId
      ? this.store.reconciler.getRenderedJet(this.store.mainJetId, serverNowMs)
      : null;

    if (mainJet) {
      const hpVal = Math.max(0, Math.min(GAME_CONFIG.MAX_HP, mainJet.snapshot.hp));
      const hpPct = Math.round((hpVal / GAME_CONFIG.MAX_HP) * 100);
      this.telSpeed.textContent = `${Math.round(mainJet.speedKmh)} km/h`;
      this.telHp.textContent = `${Math.round(hpVal)}/${GAME_CONFIG.MAX_HP}`;
      this.telHpFill.style.width = `${hpPct}%`;
      this.telHpFill.style.backgroundColor =
        hpPct > 60 ? '#10b981' : hpPct > 30 ? '#f59e0b' : '#ef4444';
      this.telBullets.textContent = `${mainJet.snapshot.bullets}/${GAME_CONFIG.BULLET_MAX_AMMO}`;
      this.telMissiles.textContent = `${mainJet.snapshot.missiles}/${GAME_CONFIG.MISSILE_MAX_AMMO}`;
      this.telBoostFill.style.width = `${Math.round(mainJet.boostFuel * 100)}%`;
      this.telBoostLabel.textContent =
        mainJet.boostState === 'OVERHEATED'
          ? `COOL ${Math.ceil(mainJet.overheatLeftMs / 1000)}s`
          : mainJet.boostState === 'BOOSTING'
            ? 'BOOSTING'
            : 'BOOST';

      const inCombat = serverNowMs < mainJet.snapshot.combatUntilMs;
      const locked = this.store.isWeaponsLocked(serverNowMs);
      if (this.store.commsPartner) {
        this.telModeBadge.className = 'badge badge-arming';
        this.telModeBadge.textContent = 'COMMS LOCK';
      } else if (locked) {
        const secs = Math.max(0, (this.store.weaponsUnlockedAtMs - serverNowMs) / 1000).toFixed(1);
        this.telModeBadge.className = 'badge badge-arming';
        this.telModeBadge.textContent = `ARMING ${secs}s`;
      } else if (inCombat) {
        const secs = Math.ceil((mainJet.snapshot.combatUntilMs - serverNowMs) / 1000);
        this.telModeBadge.className = 'badge badge-combat';
        this.telModeBadge.textContent = `COMBAT ${secs}s`;
      } else {
        this.telModeBadge.className = 'badge badge-cruise';
        this.telModeBadge.textContent = mainJet.snapshot.flying ? 'CRUISE' : 'LANDED';
      }

      this.takeoffBtn.style.display = mainJet.snapshot.flying ? 'none' : 'inline-block';
      this.landBtn.style.display = mainJet.snapshot.flying ? 'inline-block' : 'none';
      this.landBtn.disabled = inCombat;
    }

    const mode = this.cb.getViewMode();
    this.viewBtn.textContent = mode === 'FLIGHT' ? 'DEFCON MAP [M]' : 'FLIGHT VIEW [M]';
    this.orientBtn.style.display = mode === 'FLIGHT' ? 'inline-block' : 'none';
    this.orientBtn.textContent = this.cb.getOrientation() === 'NOSE_UP' ? 'NOSE-UP' : 'NORTH-UP';

    // Expire alerts
    const before = this.store.alerts.length;
    this.store.alerts = this.store.alerts.filter(a => a.expiresAtMs > serverNowMs);
    if (this.store.alerts.length !== before || this.alertStack.childElementCount !== this.store.alerts.length) {
      this.alertStack.innerHTML = this.store.alerts
        .map(a => `<div class="alert-pill ${a.kind.toLowerCase()}">${this.escape(a.message)}</div>`)
        .join('');
    }

    this.drawMiniRadar(serverNowMs, mainJet);
    this.renderFleetRosterIfChanged(mode, serverNowMs);
    this.renderCommsIfChanged();
    this.renderModalsIfChanged(serverNowMs, Boolean(mainJet && mainJet.snapshot.flying && serverNowMs < mainJet.snapshot.combatUntilMs));
  }

  private drawMiniRadar(
    serverNowMs: number,
    mainJet: ReturnType<ClientStateStore['reconciler']['getRenderedJet']>
  ): void {
    const canvas = this.miniRadarCanvas;
    if (!canvas) return;
    const isDefcon = this.cb.getViewMode() === 'DEFCON';
    canvas.style.display = isDefcon ? 'none' : 'block';
    if (isDefcon) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const r = w / 2;
    ctx.clearRect(0, 0, w, w);

    ctx.strokeStyle = 'rgba(0, 255, 170, 0.25)';
    ctx.lineWidth = 1.5;
    for (const frac of [0.33, 0.66, 0.98]) {
      ctx.beginPath();
      ctx.arc(r, r, r * frac, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Center self dot
    ctx.fillStyle = '#00ffaa';
    ctx.beginPath();
    ctx.arc(r, r, 5, 0, Math.PI * 2);
    ctx.fill();

    if (!mainJet) return;
    const rotateBy = this.cb.getOrientation() === 'NOSE_UP' ? mainJet.heading : 0;
    const friendlySet = new Set(this.store.friendlyPlayerIds);

    for (const j of this.store.reconciler.getAllRenderedJets(serverNowMs)) {
      if (j.snapshot.id === mainJet.snapshot.id) continue;
      const d = distanceKm(mainJet.pos, j.pos);
      if (d > GAME_CONFIG.JET_RADAR_RADIUS_KM) continue;
      const brg = bearingRad(mainJet.pos, j.pos) - rotateBy;
      const distPx = (d / GAME_CONFIG.JET_RADAR_RADIUS_KM) * (r - 10);
      const bx = r + Math.sin(brg) * distPx;
      const by = r - Math.cos(brg) * distPx;

      const isMine = j.snapshot.ownerId === this.store.playerId;
      ctx.fillStyle = isMine ? '#34d399' : friendlySet.has(j.snapshot.ownerId) ? '#38bdf8' : '#ff3b5c';
      ctx.beginPath();
      ctx.arc(bx, by, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private renderFleetRosterIfChanged(mode: ViewMode, serverNowMs: number): void {
    this.fleetBtn.textContent = this.fleetPanelOpen ? 'HIDE FLEET' : 'FLEET';
    if (!this.fleetPanelOpen) {
      if (this.lastRosterKey !== '') {
        this.fleetLayer.innerHTML = '';
        this.lastRosterKey = '';
      }
      return;
    }

    const ownedJets = this.store.getOwnedJets();
    const enemyJets = this.store.getEnemyJets();
    const enemyPlayers = new Map<string, { id: string; callsign: string; jetId: string }>();
    for (const ej of enemyJets) {
      if (!enemyPlayers.has(ej.ownerId)) {
        enemyPlayers.set(ej.ownerId, {
          id: ej.ownerId,
          callsign: ej.ownerCallsign,
          jetId: ej.id,
        });
      }
    }

    const key = JSON.stringify({
      mode,
      main: this.store.mainJetId,
      sel: this.store.selectedJetId,
      sq: this.store.squares.size,
      fr: this.store.friendlyPlayerIds,
      owned: ownedJets.map(j => [j.id, j.flying, Math.round(j.hp), j.autopilotMode, j.landedSquareId, j.pitStopUntilMs ? Math.floor((j.pitStopUntilMs - serverNowMs) / 1000) : null]),
      enemies: Array.from(enemyPlayers.keys()),
    });
    if (key === this.lastRosterKey) return;
    this.lastRosterKey = key;

    const mySquaresCount = Array.from(this.store.squares.values()).filter(
      s => s.ownerId === this.store.playerId
    ).length;

    const fleetHtml = ownedJets
      .map(j => {
        const isMain = j.id === this.store.mainJetId;
        const isSel = j.id === this.store.selectedJetId;
        const pitLabel =
          !j.flying && j.pitStopUntilMs !== null
            ? ` • PIT ${Math.max(0, Math.ceil((j.pitStopUntilMs - serverNowMs) / 1000))}s`
            : '';
        return `
          <div class="fleet-card ${isMain || isSel ? 'active' : ''}">
            <div class="fleet-card-head">
              <span>${isMain ? '★ MAIN' : 'JET'} ${j.id.slice(-4)}</span>
              <span>${Math.round(j.hp)} HP</span>
            </div>
            <div class="fleet-card-meta">
              ${j.flying ? j.autopilotMode : `LANDED (${j.landedSquareId})${pitLabel}`} • ${j.pilotLevel}
            </div>
            <div class="fleet-card-actions">
              ${!isMain ? `<button class="btn btn-primary" data-act="control" data-id="${j.id}">Control</button>` : ''}
              ${!j.flying ? `<button class="btn" data-act="takeoff" data-id="${j.id}">Take Off</button>` : ''}
              ${!isMain ? `<button class="btn" data-act="follow" data-id="${j.id}">Follow</button>` : ''}
              ${j.flying ? `<button class="btn" data-act="land" data-id="${j.id}">Land</button>` : ''}
              ${j.flying ? `<button class="btn" data-act="home" data-id="${j.id}">Home</button>` : ''}
              <button class="btn" data-act="focus" data-id="${j.id}">Locate</button>
            </div>
          </div>
        `;
      })
      .join('');

    const enemyHtml = Array.from(enemyPlayers.values())
      .map(ep => {
        const isFriendly = this.store.friendlyPlayerIds.includes(ep.id);
        return `
          <div class="fleet-card">
            <div class="fleet-card-head">
              <span style="color:${isFriendly ? '#38bdf8' : '#ff3b5c'}">${this.escape(ep.callsign)}</span>
              <span>${isFriendly ? 'ALLY' : 'HOSTILE'}</span>
            </div>
            <div class="fleet-card-actions">
              <button class="btn" data-act="friendly" data-pid="${ep.id}" data-val="${!isFriendly}">
                ${isFriendly ? 'Unmark Ally' : 'Mark Friendly'}
              </button>
              <button class="btn btn-primary" data-act="comms" data-pid="${ep.id}">Open Comms</button>
            </div>
          </div>
        `;
      })
      .join('');

    this.fleetLayer.innerHTML = `
      <div class="fleet-panel ${mode === 'FLIGHT' ? 'terrain-theme' : ''}">
        <h3>FLEET (${ownedJets.length}) • SQUARES (${mySquaresCount})</h3>
        ${fleetHtml || '<div class="hint-line">No active jets.</div>'}
        <h3 style="margin-top:12px;">RADAR CONTACTS (${enemyPlayers.size})</h3>
        ${enemyHtml || '<div class="hint-line">No enemy contacts inside radar.</div>'}
        <div class="hint-line">${
          mode === 'DEFCON'
            ? 'Click an aircraft to control it, then click anywhere on the map to launch/fly there.'
            : 'Click any owned aircraft to switch control. Use DEFCON Map [M] for coordinate autopilot.'
        }</div>
      </div>
    `;

    this.fleetLayer.querySelectorAll('button[data-act]').forEach(btn => {
      btn.addEventListener('click', () => {
        const act = btn.getAttribute('data-act');
        const id = btn.getAttribute('data-id') ?? '';
        const pid = btn.getAttribute('data-pid') ?? '';
        if (act === 'control') {
          this.cb.selectJet(id);
          this.cb.send({ type: 'SWITCH_MAIN_JET', jetId: id });
        } else if (act === 'takeoff') {
          this.cb.send({ type: 'TAKEOFF', jetId: id });
        } else if (act === 'follow') {
          this.cb.send({ type: 'FLEET_ORDER', jetId: id, order: 'FOLLOW_MAIN' });
        } else if (act === 'land') {
          this.cb.send({ type: 'LAND', jetId: id });
        } else if (act === 'home') {
          this.cb.send({ type: 'FLEET_ORDER', jetId: id, order: 'RETURN_HOME' });
        } else if (act === 'focus') {
          this.cb.selectJet(id);
          this.cb.focusJetOnMap(id);
        } else if (act === 'friendly') {
          this.cb.send({
            type: 'MARK_FRIENDLY',
            targetPlayerId: pid,
            friendly: btn.getAttribute('data-val') === 'true',
          });
        } else if (act === 'comms') {
          this.cb.send({ type: 'COMMS_OPEN', targetPlayerId: pid });
        }
      });
    });
  }

  private renderCommsIfChanged(): void {
    const key = JSON.stringify({
      inv: this.store.pendingInvite,
      partner: this.store.commsPartner,
      len: this.store.commsMessages.length,
    });
    if (key === this.lastCommsKey) return;
    this.lastCommsKey = key;

    if (this.store.pendingInvite) {
      const inv = this.store.pendingInvite;
      this.inviteLayer.innerHTML = `
        <div class="invite-banner">
          <span>Radio hail from <strong>${this.escape(inv.fromCallsign)}</strong></span>
          <button class="btn btn-primary" id="btn-inv-acc">Accept</button>
          <button class="btn btn-danger" id="btn-inv-dec">Decline</button>
        </div>
      `;
      this.inviteLayer.querySelector('#btn-inv-acc')!.addEventListener('click', () => {
        this.cb.send({ type: 'COMMS_ACCEPT', fromPlayerId: inv.fromPlayerId });
      });
      this.inviteLayer.querySelector('#btn-inv-dec')!.addEventListener('click', () => {
        this.cb.send({ type: 'COMMS_DECLINE', fromPlayerId: inv.fromPlayerId });
        this.store.pendingInvite = null;
        this.renderCommsIfChanged();
      });
    } else {
      this.inviteLayer.innerHTML = '';
    }

    if (this.store.commsPartner) {
      const msgs = this.store.commsMessages
        .map(
          m =>
            `<div><strong style="color:${m.mine ? '#34d399' : '#38bdf8'}">${this.escape(
              m.fromCallsign
            )}:</strong> ${this.escape(m.text)}</div>`
        )
        .join('');
      this.commsLayer.innerHTML = `
        <div class="comms-drawer">
          <div class="comms-head">
            <span>RADIO: ${this.escape(this.store.commsPartner.callsign)} (WEAPONS LOCKED)</span>
            <button class="btn btn-danger" id="btn-hangup" style="padding:3px 7px; font-size:0.7rem;">Hang Up</button>
          </div>
          <div class="comms-messages" id="comms-scroll">${msgs || '<span style="color:#64748b;">Channel open. Third parties can still attack you!</span>'}</div>
          <form class="comms-input-row" id="comms-form">
            <input id="comms-inp" type="text" placeholder="Type radio message..." maxlength="240" autocomplete="off" />
            <button class="btn btn-primary" type="submit">Send</button>
          </form>
        </div>
      `;
      const scroll = this.commsLayer.querySelector('#comms-scroll');
      if (scroll) scroll.scrollTop = scroll.scrollHeight;
      this.commsLayer.querySelector('#btn-hangup')!.addEventListener('click', () => {
        this.cb.send({ type: 'COMMS_HANGUP' });
      });
      this.commsLayer.querySelector('#comms-form')!.addEventListener('submit', e => {
        e.preventDefault();
        const inp = this.commsLayer.querySelector('#comms-inp') as HTMLInputElement;
        if (inp.value.trim()) {
          this.cb.send({ type: 'COMMS_CHAT', text: inp.value.trim() });
          inp.value = '';
        }
      });
    } else {
      this.commsLayer.innerHTML = '';
    }
  }

  private renderModalsIfChanged(serverNowMs: number, inCombat: boolean): void {
    const wipeoutSecs =
      this.store.respawnAvailableAtMs !== null
        ? Math.max(0, Math.ceil((this.store.respawnAvailableAtMs - serverNowMs) / 1000))
        : null;

    const key = `${wipeoutSecs}|${this.store.leaveModalOpen}|${this.store.planningLeaveRoute}|${this.store.leavePlanWaypoints.length}|${inCombat}`;
    if (key === this.lastModalKey) return;
    this.lastModalKey = key;

    if (wipeoutSecs !== null && this.store.getOwnedJets().length === 0) {
      this.modalLayer.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal-card" style="text-align:center;">
            <h2 style="color:#f87171;">ALL SQUARES LOST</h2>
            <p class="modal-sub">Deploying a new starter jet at the nearest unclaimed square near your origin in:</p>
            <div style="font-size:2.4rem; font-family:var(--mono); font-weight:700; margin:12px 0;">${wipeoutSecs}s</div>
          </div>
        </div>
      `;
      return;
    }

    if (this.store.leaveModalOpen) {
      const desc = inCombat
        ? 'WARNING: Your main jet is in ACTIVE COMBAT (30s log). Leaving now will forfeit your main jet’s home square to the newest still-living opponent!'
        : 'Your main jet is in CRUISE MODE. Leaving now will send all airborne jets back to their home squares on autopilot (still vulnerable until landing).';
      this.modalLayer.innerHTML = `
        <div class="modal-backdrop" style="background:${this.store.planningLeaveRoute ? 'transparent' : 'rgba(2,6,13,0.72)'}; pointer-events:${this.store.planningLeaveRoute ? 'none' : 'auto'};">
          <div class="modal-card" style="pointer-events:auto;">
            <h2>${inCombat ? 'Combat Leave Warning' : 'Leave & Auto-Return'}</h2>
            <p class="modal-sub">${desc}</p>
            ${
              !inCombat
                ? `<div style="display:flex; gap:6px; margin-bottom:12px;">
                    <button class="btn" id="btn-draw-route">${this.store.planningLeaveRoute ? 'Stop Plotting Route' : 'Plot Return Waypoints'}</button>
                    <button class="btn" id="btn-clear-route">Clear (${this.store.leavePlanWaypoints.length})</button>
                  </div>`
                : ''
            }
            <div style="display:flex; gap:8px;">
              <button class="btn" id="btn-cancel-leave" style="flex:1;">Cancel</button>
              <button class="btn ${inCombat ? 'btn-danger' : 'btn-primary'}" id="btn-confirm-leave" style="flex:1;">
                ${inCombat ? 'Forfeit & Leave' : 'Leave Now'}
              </button>
            </div>
          </div>
        </div>
      `;
      this.modalLayer.querySelector('#btn-cancel-leave')!.addEventListener('click', () => this.cb.closeLeaveModal());
      this.modalLayer.querySelector('#btn-confirm-leave')!.addEventListener('click', () => this.cb.confirmLeave());
      const drawBtn = this.modalLayer.querySelector('#btn-draw-route');
      if (drawBtn) drawBtn.addEventListener('click', () => this.cb.toggleLeaveWaypointDraw());
      const clearBtn = this.modalLayer.querySelector('#btn-clear-route');
      if (clearBtn) clearBtn.addEventListener('click', () => this.cb.clearLeaveWaypoints());
      return;
    }

    this.modalLayer.innerHTML = '';
  }
}
