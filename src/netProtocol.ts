import type { BoostPhase, WaypointOrder } from './flightModel';
import type { ClientGameConfig } from './gameConfig';

export const BOT_OWNER_PREFIX = 'bot:';

export function isBotOwnerId(ownerId: string): boolean {
  return ownerId.startsWith(BOT_OWNER_PREFIX);
}

export type BotThreatLevel = 'CRITICAL' | 'EXTREME';
export type BotMissionTier = 'bandit' | 'ace' | 'squadron';

export interface BotMissionStartEvent {
  missionNumber: number;
  title: string;
  objective: string;
  threatLevel: BotThreatLevel;
  tier: BotMissionTier;
  botJetIds: string[];
  botCallsigns: string[];
  streak: number;
  timestampMs: number;
}

export interface BotMissionCompleteEvent {
  missionNumber: number;
  title: string;
  message: string;
  warning: string;
  streak: number;
  timestampMs: number;
}

export interface AuthUser {
  id: string;
  email: string;
  callsign: string;
  authProvider: 'email' | 'google' | 'guest';
  isGuest: boolean;
  activeAircraftId?: string;
  activeSkinId?: string;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: AuthUser | null;
  googleEnabled: boolean;
}

export interface NetTerritory {
  id: string;
  ownerId: string;
  ownerCallsign: string;
  name: string;
  centerLat: number;
  centerLng: number;
  areaKm2: number;
  ring: [number, number][];
}

export interface NetJetState {
  id: string;
  ownerId: string;
  ownerCallsign: string;
  parentTerritoryId: string;
  label: string;
  lat: number;
  lng: number;
  headingDeg: number;
  speedKmh: number;
  /** Instantaneous signed turn rate in deg/sec for smooth remote dead-reckoning */
  turnRateDegPerSec: number;
  flying: boolean;
  landedTerritoryId?: string | null;
  pitStopTimerSec?: number | null;
  hp: number;
  maxHp: number;
  boostPhase: BoostPhase;
  boostTimerSec: number;
  waypoint: WaypointOrder | null;
  aircraftId?: string;
  skinId?: string;
  timestampMs: number;
}

export interface NetShotEvent {
  ownerId: string;
  jetId: string;
  lat: number;
  lng: number;
  headingDeg: number;
  speedKmh: number;
  timestampMs: number;
}

export interface NetJetHitEvent {
  jetId: string;
  targetOwnerId: string;
  targetCallsign: string;
  targetLabel: string;
  attackerOwnerId: string;
  attackerCallsign: string;
  damage: number;
  hp: number;
  maxHp: number;
  destroyed: boolean;
  hitLat: number;
  hitLng: number;
  timestampMs: number;
}

export interface NetJetRepairEvent {
  jetId: string;
  ownerId: string;
  hp: number;
  maxHp: number;
  timestampMs: number;
}

export interface NetTerritoryCapturedEvent {
  destroyedJetId: string;
  destroyedJetLabel: string;
  victimOwnerId: string;
  victimCallsign: string;
  attackerOwnerId: string;
  attackerCallsign: string;
  capturedTerritory: NetTerritory | null;
  spawnedJet: NetJetState | null;
  victimWipedOut: boolean;
  respawnDelaySec: number;
  timestampMs: number;
}

export type ClientMessage =
  | {
      type: 'JOIN';
      callsign: string;
      territory: Omit<NetTerritory, 'ownerId' | 'ownerCallsign'>;
      jets: Omit<NetJetState, 'ownerId' | 'ownerCallsign'>[];
      /** Registered users with a single starter base may relocate it to a new land spot */
      relocate?: boolean;
    }
  | {
      type: 'JET_UPDATE';
      jet: Omit<NetJetState, 'ownerId' | 'ownerCallsign'>;
    }
  | {
      type: 'SHOT_FIRED';
      shot: Omit<NetShotEvent, 'ownerId'> & { rttMs?: number };
    }
  | {
      type: 'DELETE_JET';
      jetId: string;
    }
  | {
      type: 'SET_LOADOUT';
      aircraftId: string;
      skinId: string;
    }
  | {
      type: 'PING';
      clientTimeMs: number;
    }
  | {
      type: 'CHAT';
      text: string;
    };

export interface ServerInfo {
  edgeColo: string;
  doColo: string;
  doName: string;
  locationHint: string;
}

export interface SuggestedSpawn {
  lat: number;
  lng: number;
  name: string;
  nearActivePlayers: boolean;
}

export type ServerMessage =
  | {
      type: 'WELCOME';
      playerId: string;
      callsign: string;
      email: string;
      activeAircraftId?: string;
      activeSkinId?: string;
      serverTimeMs: number;
      onlineCount: number;
      config?: ClientGameConfig;
      serverInfo?: ServerInfo;
      suggestedSpawn?: SuggestedSpawn;
      ownTerritories: NetTerritory[];
      ownJets: NetJetState[];
      territories: NetTerritory[];
      jets: NetJetState[];
    }
  | {
      type: 'CONFIG_UPDATE';
      config: ClientGameConfig;
      version: number;
      timestampMs: number;
    }
  | {
      type: 'JOIN_REJECTED';
      reason: 'overlap' | 'water' | 'invalid';
      territoryId: string;
      conflictingTerritory?: NetTerritory;
    }
  | {
      type: 'PLAYER_JOINED';
      playerId: string;
      callsign: string;
      onlineCount: number;
      territory: NetTerritory;
      jets: NetJetState[];
      replacedTerritoryId?: string;
    }
  | {
      type: 'JET_STATE';
      jet: NetJetState;
    }
  | {
      type: 'SHOT_FIRED';
      shot: NetShotEvent;
    }
  | {
      type: 'JET_HIT';
      hit: NetJetHitEvent;
    }
  | {
      type: 'JET_REPAIR';
      repair: NetJetRepairEvent;
    }
  | {
      type: 'TERRITORY_CAPTURED';
      capture: NetTerritoryCapturedEvent;
    }
  | {
      type: 'JET_DELETED';
      jetId: string;
      ownerId: string;
    }
  | {
      type: 'LOADOUT_UPDATED';
      playerId: string;
      aircraftId: string;
      skinId: string;
    }
  | {
      type: 'BOT_MISSION_START';
      mission: BotMissionStartEvent;
    }
  | {
      type: 'BOT_MISSION_COMPLETE';
      mission: BotMissionCompleteEvent;
    }
  | {
      type: 'PLAYER_LEFT';
      playerId: string;
      onlineCount: number;
    }
  | {
      type: 'PLAYER_DESPAWNED';
      playerId: string;
    }
  | {
      type: 'PONG';
      clientTimeMs: number;
      serverTimeMs: number;
    }
  | {
      type: 'CHAT_MESSAGE';
      senderId: string;
      senderCallsign: string;
      text: string;
      timestampMs: number;
    };
