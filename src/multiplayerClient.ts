import type {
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
  onPlayerJoined: (msg: Extract<ServerMessage, { type: 'PLAYER_JOINED' }>) => void;
  onJetState: (jet: NetJetState) => void;
  onShotFired: (shot: NetShotEvent) => void;
  onJetHit: (hit: NetJetHitEvent) => void;
  onJetRepair: (repair: NetJetRepairEvent) => void;
  onTerritoryCaptured: (capture: NetTerritoryCapturedEvent) => void;
  onPlayerLeft: (playerId: string) => void;
  onStatusChange?: (connected: boolean) => void;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private callbacks: MultiplayerCallbacks;
  private reconnectTimer: number | null = null;
  private destroyed = false;
  private connected = false;
  private lastJoinPayload: Extract<ClientMessage, { type: 'JOIN' }> | null = null;

  public playerId = '';
  public callsign = 'PILOT';

  constructor(callbacks: MultiplayerCallbacks) {
    this.callbacks = callbacks;
    this.connect();
  }

  public isConnected(): boolean {
    return this.connected;
  }

  private connect(): void {
    if (this.destroyed) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;

    const ws = new WebSocket(url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.connected = true;
      this.callbacks.onStatusChange?.(true);
      if (this.lastJoinPayload) {
        this.send(this.lastJoinPayload);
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
        case 'JET_REPAIR':
          this.callbacks.onJetRepair(msg.repair);
          break;
        case 'TERRITORY_CAPTURED':
          this.callbacks.onTerritoryCaptured(msg.capture);
          break;
        case 'PLAYER_LEFT':
          this.callbacks.onPlayerLeft(msg.playerId);
          break;
      }
    });

    ws.addEventListener('close', () => {
      this.connected = false;
      this.callbacks.onStatusChange?.(false);
      if (!this.destroyed) {
        this.reconnectTimer = window.setTimeout(() => this.connect(), 1500);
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
    jets: Omit<NetJetState, 'ownerId' | 'ownerCallsign'>[]
  ): void {
    const payload: Extract<ClientMessage, { type: 'JOIN' }> = {
      type: 'JOIN',
      callsign,
      territory,
      jets,
    };
    this.lastJoinPayload = payload;
    this.send(payload);
  }

  public sendJetUpdate(jet: Omit<NetJetState, 'ownerId' | 'ownerCallsign'>): void {
    this.send({ type: 'JET_UPDATE', jet });
  }

  public sendShotFired(shot: Omit<NetShotEvent, 'ownerId'>): void {
    this.send({ type: 'SHOT_FIRED', shot });
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
    }
    this.ws?.close();
  }
}
