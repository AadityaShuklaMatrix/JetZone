import { LatLng, SquareId } from '../shared/grid';
import { ClientEvent, JetSnapshot, ServerEvent, SquareSnapshot } from '../shared/protocol';
import { JetReconciler } from './reconciler';
import { VisualBurst, VisualProjectile } from './canvasOverlay';

export interface AlertItem {
  id: number;
  message: string;
  kind: 'BETRAYAL' | 'CAPTURE' | 'LOST_SQUARE' | 'WIPEOUT' | 'PIT_STOP' | 'INFO';
  expiresAtMs: number;
}

export interface CommsChatMessage {
  fromCallsign: string;
  text: string;
  mine: boolean;
}

export class ClientStateStore {
  playerId: string | null = null;
  callsign = '';
  token: string | null = null;
  mainJetId: string | null = null;
  selectedJetId: string | null = null;
  respawnAvailableAtMs: number | null = null;
  friendlyPlayerIds: string[] = [];
  devMode = false;

  readonly squares = new Map<SquareId, SquareSnapshot>();
  readonly reconciler = new JetReconciler();
  projectiles: VisualProjectile[] = [];
  bursts: VisualBurst[] = [];
  alerts: AlertItem[] = [];
  private alertSeq = 1;

  // Radio Comms state
  pendingInvite: { fromPlayerId: string; fromCallsign: string } | null = null;
  commsPartner: { playerId: string; callsign: string } | null = null;
  commsMessages: CommsChatMessage[] = [];
  weaponsUnlockedAtMs = 0;

  // Leave route planning
  leaveModalOpen = false;
  planningLeaveRoute = false;
  leavePlanWaypoints: LatLng[] = [];

  // Clock offset (serverNowMs = localPerfMs + serverClockOffsetMs)
  serverClockOffsetMs = 0;
  private hasClockSample = false;

  // Listeners
  private changeCb: (() => void) | null = null;
  private authErrorCb: ((error: string) => void) | null = null;
  private leaveDoneCb: ((mode: 'COMBAT_FORFEIT' | 'CRUISE_RETURN', sq?: SquareId) => void) | null =
    null;

  onChange(cb: () => void): void {
    this.changeCb = cb;
  }

  onAuthError(cb: (error: string) => void): void {
    this.authErrorCb = cb;
  }

  onLeaveDone(cb: (mode: 'COMBAT_FORFEIT' | 'CRUISE_RETURN', sq?: SquareId) => void): void {
    this.leaveDoneCb = cb;
  }

  updateClockSample(sentPerfMs: number, recvPerfMs: number, serverNowMs: number): void {
    const rtt = Math.max(0, recvPerfMs - sentPerfMs);
    const estLocalAtServerTime = sentPerfMs + rtt * 0.5;
    const sampleOffset = serverNowMs - estLocalAtServerTime;
    if (!this.hasClockSample) {
      this.serverClockOffsetMs = sampleOffset;
      this.hasClockSample = true;
    } else {
      // Smooth exponential adjustment
      this.serverClockOffsetMs = this.serverClockOffsetMs * 0.7 + sampleOffset * 0.3;
    }
  }

  getServerNow(localPerfMs = performance.now()): number {
    return localPerfMs + this.serverClockOffsetMs;
  }

  isWeaponsLocked(serverNowMs: number): boolean {
    if (this.commsPartner !== null) return true;
    return serverNowMs < this.weaponsUnlockedAtMs;
  }

  pushAlert(
    message: string,
    kind: AlertItem['kind'],
    serverNowMs: number,
    ttlMs = 4500
  ): void {
    this.alerts.push({
      id: this.alertSeq++,
      message,
      kind,
      expiresAtMs: serverNowMs + ttlMs,
    });
    if (this.alerts.length > 4) this.alerts.shift();
  }

  getOwnedJets(): JetSnapshot[] {
    if (!this.playerId) return [];
    const out: JetSnapshot[] = [];
    for (const j of this.reconciler.getAllRenderedJets(this.getServerNow())) {
      if (j.snapshot.ownerId === this.playerId) out.push(j.snapshot);
    }
    return out;
  }

  getEnemyJets(): JetSnapshot[] {
    if (!this.playerId) return [];
    const out: JetSnapshot[] = [];
    for (const j of this.reconciler.getAllRenderedJets(this.getServerNow())) {
      if (j.snapshot.ownerId !== this.playerId) out.push(j.snapshot);
    }
    return out;
  }

  applyServerEvent(event: ServerEvent, serverNowMs = this.getServerNow()): void {
    switch (event.type) {
      case 'AUTH_OK': {
        this.playerId = event.playerId;
        this.callsign = event.callsign;
        this.token = event.token;
        this.mainJetId = event.mainJetId;
        this.selectedJetId = event.mainJetId;
        this.respawnAvailableAtMs = event.respawnAvailableAtMs;
        this.friendlyPlayerIds = [...event.friendlyPlayerIds];
        this.devMode = event.devMode;
        this.serverClockOffsetMs = event.serverNowMs - performance.now();
        this.hasClockSample = true;

        this.squares.clear();
        for (const s of event.ownedSquares) this.squares.set(s.id, s);
        for (const s of event.visibleSquares) this.squares.set(s.id, s);

        this.reconciler.clear();
        for (const j of event.ownedJets) this.reconciler.upsertJet(j, event.serverNowMs);
        for (const j of event.visibleJets) this.reconciler.upsertJet(j, event.serverNowMs);
        break;
      }

      case 'AUTH_ERROR':
        this.authErrorCb?.(event.error);
        break;

      case 'PONG':
        this.updateClockSample(event.clientPerfMs, performance.now(), event.serverNowMs);
        return;

      case 'RADAR_ENTER':
        if (event.square) this.squares.set(event.square.id, event.square);
        if (event.jet) this.reconciler.upsertJet(event.jet, serverNowMs);
        break;

      case 'RADAR_EXIT':
        if (event.squareId) this.squares.delete(event.squareId);
        if (event.jetId) {
          this.reconciler.removeJet(event.jetId);
          if (this.selectedJetId === event.jetId) this.selectedJetId = this.mainJetId;
        }
        break;

      case 'JET_UPDATE':
        this.reconciler.upsertJet(event.jet, serverNowMs);
        break;

      case 'JET_REMOVED':
        this.reconciler.removeJet(event.jetId);
        if (this.selectedJetId === event.jetId) this.selectedJetId = this.mainJetId;
        break;

      case 'SQUARE_UPDATE':
        this.squares.set(event.square.id, event.square);
        break;

      case 'SHOT_FIRED':
        this.projectiles.push({
          id: event.projectileId,
          weapon: event.weapon,
          pos: { ...event.pos },
          heading: event.heading,
          firedAtMs: event.firedAtMs,
          shooterPlayerId: event.shooterPlayerId,
        });
        break;

      case 'JET_HIT':
        this.bursts.push({ pos: event.pos, startedAtMs: serverNowMs, kind: 'HIT' });
        break;

      case 'JET_DESTROYED':
        this.bursts.push({ pos: event.pos, startedAtMs: serverNowMs, kind: 'EXPLOSION' });
        break;

      case 'PLAYER_STATE':
        this.mainJetId = event.mainJetId;
        this.respawnAvailableAtMs = event.respawnAvailableAtMs;
        this.friendlyPlayerIds = [...event.friendlyPlayerIds];
        break;

      case 'COMBAT_ALERT':
        this.pushAlert(event.message, event.kind, serverNowMs);
        break;

      case 'COMMS_INVITE':
        this.pendingInvite = { fromPlayerId: event.fromPlayerId, fromCallsign: event.fromCallsign };
        break;

      case 'COMMS_OPENED':
        this.pendingInvite = null;
        this.commsPartner = { playerId: event.partnerPlayerId, callsign: event.partnerCallsign };
        this.commsMessages = [];
        this.weaponsUnlockedAtMs = 0;
        break;

      case 'COMMS_MESSAGE':
        this.commsMessages.push({
          fromCallsign: event.fromCallsign,
          text: event.text,
          mine: event.fromPlayerId === this.playerId,
        });
        if (this.commsMessages.length > 50) this.commsMessages.shift();
        break;

      case 'COMMS_CLOSED':
        this.commsPartner = null;
        this.weaponsUnlockedAtMs = event.weaponsUnlockedAtMs;
        this.pushAlert(
          `Comms closed with ${event.partnerCallsign}. Weapons arming (3s)...`,
          'INFO',
          serverNowMs,
          3500
        );
        break;

      case 'COMMS_DECLINED':
        this.pushAlert(`${event.byCallsign} declined radio comms.`, 'INFO', serverNowMs);
        break;

      case 'LEAVE_OK':
        this.leaveModalOpen = false;
        this.planningLeaveRoute = false;
        this.leavePlanWaypoints = [];
        this.leaveDoneCb?.(event.mode, event.forfeitedSquareId);
        break;
    }

    this.changeCb?.();
  }
}

export class GameSocketClient {
  private ws: WebSocket | null = null;
  private eventCb: ((event: ServerEvent) => void) | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private intentionalClose = false;
  private lastToken: string | null = null;
  private pendingAuth: ClientEvent | null = null;

  onEvent(cb: (event: ServerEvent) => void): void {
    this.eventCb = cb;
  }

  connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.intentionalClose = false;
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${proto}://${window.location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.send({ type: 'PING', clientPerfMs: performance.now() });
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        this.send({ type: 'PING', clientPerfMs: performance.now() });
      }, 15_000);

      if (this.pendingAuth) {
        this.send(this.pendingAuth);
        this.pendingAuth = null;
      } else if (this.lastToken) {
        this.send({ type: 'AUTH', payload: { token: this.lastToken } });
      }
    };

    ws.onmessage = ev => {
      try {
        const parsed = JSON.parse(String(ev.data)) as ServerEvent;
        if (parsed.type === 'AUTH_OK') {
          this.lastToken = parsed.token;
          try {
            localStorage.setItem('globejet_token', parsed.token);
          } catch {
            // ignore storage errors
          }
        }
        this.eventCb?.(parsed);
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      // Auto-reconnect within 3s grace window unless user explicitly clicked Leave
      if (!this.intentionalClose && this.lastToken) {
        setTimeout(() => this.connect(), 800);
      }
    };
  }

  send(event: ClientEvent): void {
    if (event.type === 'LEAVE') {
      this.intentionalClose = true;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(event));
    } else if (event.type === 'AUTH') {
      this.pendingAuth = event;
      this.connect();
    }
  }
}
