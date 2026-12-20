import { LatLng, SquareId } from './grid';
import { KinematicSegment } from './kinematics';

export type AutopilotMode = 'MANUAL' | 'FOLLOW_MAIN' | 'GO_TO_COORD' | 'LANDING' | 'RETURN_HOME';

export type WeaponType = 'bullet' | 'missile';

export interface JetSnapshot {
  id: string;
  ownerId: string;
  ownerCallsign: string;
  parentSquareId: SquareId;
  pilotLevel: 'Recruit';
  flying: boolean;
  landedSquareId: SquareId | null;
  pitStopUntilMs: number | null;
  hp: number;
  bullets: number;
  missiles: number;
  combatUntilMs: number;
  autopilotMode: AutopilotMode;
  segment: KinematicSegment;
}

export interface SquareSnapshot {
  id: SquareId;
  ownerId: string;
  ownerCallsign: string;
}

export interface AuthPayload {
  callsign?: string;
  pin?: string;
  token?: string;
  gps?: LatLng;
  fallbackRegionIndex?: number;
}

export type ClientEvent =
  | { type: 'AUTH'; payload: AuthPayload }
  | { type: 'PING'; clientPerfMs: number }
  | { type: 'TURN_START'; dir: -1 | 1; timestamp?: number }
  | { type: 'TURN_STOP'; timestamp?: number }
  | { type: 'BOOST_START'; timestamp?: number }
  | { type: 'BOOST_STOP'; timestamp?: number }
  | { type: 'SET_WAYPOINT'; jetId?: string; target: LatLng; timestamp?: number }
  | { type: 'FIRE'; weapon: WeaponType; count: number; timestamp?: number }
  | { type: 'TAKEOFF'; jetId: string }
  | { type: 'LAND'; jetId: string }
  | { type: 'SWITCH_MAIN_JET'; jetId: string }
  | {
      type: 'FLEET_ORDER';
      jetId: string;
      order: 'FOLLOW_MAIN' | 'GO_TO_COORD' | 'RETURN_HOME';
      target?: LatLng;
    }
  | { type: 'MARK_FRIENDLY'; targetPlayerId: string; friendly: boolean }
  | { type: 'COMMS_OPEN'; targetPlayerId: string }
  | { type: 'COMMS_ACCEPT'; fromPlayerId: string }
  | { type: 'COMMS_DECLINE'; fromPlayerId: string }
  | { type: 'COMMS_CHAT'; text: string }
  | { type: 'COMMS_HANGUP' }
  | { type: 'LEAVE'; returnWaypoints?: LatLng[] }
  | { type: 'DEV_SPAWN_BOT' };

export type ServerEvent =
  | {
      type: 'AUTH_OK';
      playerId: string;
      callsign: string;
      token: string;
      mainJetId: string | null;
      respawnAvailableAtMs: number | null;
      friendlyPlayerIds: string[];
      ownedSquares: SquareSnapshot[];
      ownedJets: JetSnapshot[];
      visibleSquares: SquareSnapshot[];
      visibleJets: JetSnapshot[];
      devMode: boolean;
      serverNowMs: number;
    }
  | { type: 'AUTH_ERROR'; error: string }
  | { type: 'PONG'; clientPerfMs: number; serverNowMs: number }
  | { type: 'RADAR_ENTER'; jet?: JetSnapshot; square?: SquareSnapshot }
  | { type: 'RADAR_EXIT'; jetId?: string; squareId?: SquareId }
  | { type: 'JET_UPDATE'; jet: JetSnapshot }
  | { type: 'JET_REMOVED'; jetId: string }
  | { type: 'SQUARE_UPDATE'; square: SquareSnapshot }
  | {
      type: 'SHOT_FIRED';
      projectileId: string;
      shooterJetId: string;
      shooterPlayerId: string;
      weapon: WeaponType;
      pos: LatLng;
      heading: number;
      firedAtMs: number;
    }
  | {
      type: 'JET_HIT';
      jetId: string;
      hp: number;
      attackerJetId: string;
      weapon: WeaponType;
      pos: LatLng;
    }
  | {
      type: 'JET_DESTROYED';
      jetId: string;
      attackerJetId: string | null;
      capturedSquareId: SquareId;
      newOwnerId: string;
      newOwnerCallsign: string;
      pos: LatLng;
      reason: 'COMBAT' | 'FORFEIT';
    }
  | {
      type: 'PLAYER_STATE';
      mainJetId: string | null;
      respawnAvailableAtMs: number | null;
      friendlyPlayerIds: string[];
    }
  | {
      type: 'COMBAT_ALERT';
      message: string;
      kind: 'BETRAYAL' | 'CAPTURE' | 'LOST_SQUARE' | 'WIPEOUT' | 'PIT_STOP' | 'INFO';
    }
  | { type: 'COMMS_INVITE'; fromPlayerId: string; fromCallsign: string }
  | { type: 'COMMS_OPENED'; partnerPlayerId: string; partnerCallsign: string }
  | { type: 'COMMS_MESSAGE'; fromPlayerId: string; fromCallsign: string; text: string; sentAtMs: number }
  | { type: 'COMMS_CLOSED'; partnerCallsign: string; weaponsUnlockedAtMs: number }
  | { type: 'COMMS_DECLINED'; byCallsign: string }
  | { type: 'LEAVE_OK'; mode: 'COMBAT_FORFEIT' | 'CRUISE_RETURN'; forfeitedSquareId?: SquareId };
