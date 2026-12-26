import type { ClientGameConfig } from './gameConfig';
import type {
  BotMissionCompleteEvent,
  BotMissionStartEvent,
  ClientMessage,
  NetJetHitEvent,
  NetJetRepairEvent,
  NetJetState,
  NetShotEvent,
  NetTerritory,
  NetTerritoryCapturedEvent,
  ServerMessage,
} from './netProtocol';

export interface MultiplayerCallbacks {
  onWelcome: (msg: Extract<ServerMessage, { type: 'WELCOME' }>) => void;
  onConfigUpdate?: (config: ClientGameConfig, version: number) => void;
  onJoinRejected?: (msg: Extract<ServerMessage, { type: 'JOIN_REJECTED' }>) => void;
  onPlayerJoined: (msg: Extract<ServerMessage, { type: 'PLAYER_JOINED' }>) => void;
  onJetState: (jet: NetJetState) => void;
  onShotFired: (shot: NetShotEvent) => void;
  onJetHit: (hit: NetJetHitEvent) => void;
  onJetRepair: (repair: NetJetRepairEvent) => void;
  onTerritoryCaptured: (capture: NetTerritoryCapturedEvent) => void;
  onJetDeleted: (jetId: string, ownerId: string) => void;
  onLoadoutUpdated?: (playerId: string, aircraftId: string, skinId: string) => void;
  onBotMissionStart?: (mission: BotMissionStartEvent) => void;
  onBotMissionComplete?: (mission: BotMissionCompleteEvent) => void;
  onPlayerLeft: (playerId: string, onlineCount: number) => void;
  onPlayerDespawned: (playerId: string) => void;
  onPingUpdate?: (rttMs: number | null) => void;
  onChatMessage?: (senderCallsign: string, text: string) => void;
  onStatusChange?: (connected: boolean) => void;
  onSessionReplaced?: () => void;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private callbacks: MultiplayerCallbacks;
  private reconnectTimer: number | null = null;
  private pingInterval: number | null = null;
  private shouldReconnect = false;
  private connected = false;
  private replacedByOtherTab = false;
  private pendingJoinPayload: Extract<ClientMessage, { type: 'JOIN' }> | null = null;

  public playerId = '';
  public callsign = 'PILOT';

  constructor(callbacks: MultiplayerCallbacks) {
    this.callbacks = callbacks;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public isReplacedByOtherTab(): boolean {
    return this.replacedByOtherTab;
  }

  public connect(): void {
    this.shouldReconnect = true;
    this.replacedByOtherTab = false;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.openSocket();
  }

  public disconnect(): void {
    this.shouldReconnect = false;
    this.replacedByOtherTab = false;
    this.pendingJoinPayload = null;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopPingLoop();
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      sock.close();
    }
    this.connected = false;
    this.playerId = '';
    this.callbacks.onPingUpdate?.(null);
    this.callbacks.onStatusChange?.(false);
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    const sendPing = () => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.send({ type: 'PING', clientTimeMs: Date.now() });
      }
    };
    sendPing();
    this.pingInterval = window.setInterval(sendPing, 5000);
  }

  private stopPingLoop(): void {
    if (this.pingInterval !== null) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  private openSocket(): void {
    if (!this.shouldReconnect) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;

    const ws = new WebSocket(url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.connected = true;
      this.replacedByOtherTab = false;
      this.callbacks.onStatusChange?.(true);
      this.startPingLoop();
      if (this.pendingJoinPayload) {
        const queued = this.pendingJoinPayload;
        this.pendingJoinPayload = null;
        this.send(queued);
      }
    });

    ws.addEventListener('message', (event) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }

      switch (msg.type) {
        case 'WELCOME':
          this.playerId = msg.playerId;
          this.callsign = msg.callsign;
          this.callbacks.onWelcome(msg);
          break;
        case 'JOIN_REJECTED':
          this.callbacks.onJoinRejected?.(msg);
          break;
        case 'PLAYER_JOINED':
          this.callbacks.onPlayerJoined(msg);
          break;
        case 'JET_STATE':
          this.callbacks.onJetState(msg.jet);
          break;
        case 'SHOT_FIRED':
          this.callbacks.onShotFired(msg.shot);
          break;
        case 'JET_HIT':
          this.callbacks.onJetHit(msg.hit);
          break;
        case 'CONFIG_UPDATE':
          this.callbacks.onConfigUpdate?.(msg.config, msg.version);
          break;
        case 'JET_REPAIR':
          this.callbacks.onJetRepair(msg.repair);
          break;
        case 'TERRITORY_CAPTURED':
          this.callbacks.onTerritoryCaptured(msg.capture);
          break;
        case 'JET_DELETED':
          this.callbacks.onJetDeleted(msg.jetId, msg.ownerId);
          break;
        case 'LOADOUT_UPDATED':
          this.callbacks.onLoadoutUpdated?.(msg.playerId, msg.aircraftId, msg.skinId);
          break;
        case 'BOT_MISSION_START':
          this.callbacks.onBotMissionStart?.(msg.mission);
          break;
        case 'BOT_MISSION_COMPLETE':
          this.callbacks.onBotMissionComplete?.(msg.mission);
          break;
        case 'PLAYER_LEFT':
          this.callbacks.onPlayerLeft(msg.playerId, msg.onlineCount);
          break;
        case 'PLAYER_DESPAWNED':
          this.callbacks.onPlayerDespawned(msg.playerId);
          break;
        case 'PONG': {
          const rtt = Math.max(1, Math.min(9999, Math.round(Date.now() - msg.clientTimeMs)));
          this.callbacks.onPingUpdate?.(rtt);
          break;
        }
        case 'CHAT_MESSAGE':
          this.callbacks.onChatMessage?.(msg.senderCallsign, msg.text);
          break;
      }
    });

    ws.addEventListener('close', (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.connected = false;
      this.stopPingLoop();
      this.callbacks.onPingUpdate?.(null);
      if (event.code === 4000) {
        // Another tab for this same account took over the live connection.
        // Do NOT auto-reconnect in a loop; wait until the user chooses to resume here.
        this.shouldReconnect = false;
        this.replacedByOtherTab = true;
        this.callbacks.onStatusChange?.(false);
        this.callbacks.onSessionReplaced?.();
        return;
      }
      this.callbacks.onStatusChange?.(false);
      if (this.shouldReconnect) {
        this.reconnectTimer = window.setTimeout(() => this.openSocket(), 1500);
      }
    });

    ws.addEventListener('error', () => {
      // Close handler will trigger reconnect
    });
  }

  private send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  public sendJoin(
    callsign: string,
    territory: Omit<NetTerritory, 'ownerId' | 'ownerCallsign'>,
    jets: Omit<NetJetState, 'ownerId' | 'ownerCallsign'>[],
    relocate = false
  ): void {
    const payload: Extract<ClientMessage, { type: 'JOIN' }> = {
      type: 'JOIN',
      callsign,
      territory,
      jets,
      ...(relocate ? { relocate: true } : {}),
    };
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.pendingJoinPayload = null;
      this.send(payload);
    } else {
      this.pendingJoinPayload = payload;
    }
  }

  public sendJetUpdate(jet: Omit<NetJetState, 'ownerId' | 'ownerCallsign'>): void {
    this.send({ type: 'JET_UPDATE', jet });
  }

  public sendShotFired(shot: Omit<NetShotEvent, 'ownerId'> & { rttMs?: number }): void {
    this.send({ type: 'SHOT_FIRED', shot });
  }

  public sendDeleteJet(jetId: string): void {
    this.send({ type: 'DELETE_JET', jetId });
  }

  public sendSetLoadout(aircraftId: string, skinId: string): void {
    this.send({ type: 'SET_LOADOUT', aircraftId, skinId });
  }

  public sendChat(text: string): void {
    const clean = text.trim().slice(0, 120);
    if (!clean) return;
    this.send({ type: 'CHAT', text: clean });
  }

  public destroy(): void {
    this.disconnect();
  }
}
