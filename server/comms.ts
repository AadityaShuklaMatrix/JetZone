import { GAME_CONFIG } from '../shared/config';
import { distanceKm } from '../shared/grid';
import { evaluateJetAt } from '../shared/kinematics';
import { ClientEvent } from '../shared/protocol';
import { isPositionVisibleToPlayer } from './radar';
import { GameWorld, WorldNotification } from './world';

interface ActiveCommsSession {
  playerA: string;
  playerB: string;
  openedAtMs: number;
}

export class CommsManager {
  private readonly pendingInvites = new Map<string, string>(); // targetPlayerId -> fromPlayerId
  private readonly activeByPlayer = new Map<string, ActiveCommsSession>();
  private readonly weaponsUnlockedAtMs = new Map<string, number>(); // playerId -> timestamp

  private getMainJetPos(world: GameWorld, playerId: string, nowMs: number) {
    const p = world.getPlayer(playerId);
    if (!p?.mainJetId) return null;
    const j = world.getJet(p.mainJetId);
    if (!j) return null;
    return j.flying ? evaluateJetAt(j.segment, nowMs).pos : j.segment.pos0;
  }

  isWeaponsLocked(world: GameWorld, playerId: string, jetId: string, nowMs: number): boolean {
    const p = world.getPlayer(playerId);
    if (!p || p.mainJetId !== jetId) return false;
    // Locked while Comms is active
    if (this.activeByPlayer.has(playerId)) return true;
    // Locked during 3.0s Weapons Arming countdown after hangup
    const unlockAt = this.weaponsUnlockedAtMs.get(playerId) ?? 0;
    return nowMs < unlockAt;
  }

  handleEvent(
    world: GameWorld,
    playerId: string,
    event: ClientEvent,
    nowMs: number
  ): WorldNotification[] {
    const player = world.getPlayer(playerId);
    if (!player) return [];

    if (event.type === 'COMMS_OPEN') {
      const target = world.getPlayer(event.targetPlayerId);
      if (!target || target.id === playerId) return [];
      const targetPos = this.getMainJetPos(world, target.id, nowMs);
      if (!targetPos || !isPositionVisibleToPlayer(world, playerId, targetPos, nowMs)) {
        return [
          {
            targetPlayerId: playerId,
            event: {
              type: 'COMBAT_ALERT',
              kind: 'INFO',
              message: 'Target is outside radio radar range.',
            },
          },
        ];
      }
      this.pendingInvites.set(target.id, playerId);
      return [
        {
          targetPlayerId: target.id,
          event: { type: 'COMMS_INVITE', fromPlayerId: playerId, fromCallsign: player.callsign },
        },
      ];
    }

    if (event.type === 'COMMS_ACCEPT') {
      const invitedFrom = this.pendingInvites.get(playerId);
      if (invitedFrom !== event.fromPlayerId) return [];
      this.pendingInvites.delete(playerId);
      const partner = world.getPlayer(event.fromPlayerId);
      if (!partner) return [];

      // Close any previous sessions cleanly
      const notifications = [
        ...this.closeForPlayer(world, playerId, nowMs),
        ...this.closeForPlayer(world, partner.id, nowMs),
      ];

      const session: ActiveCommsSession = {
        playerA: partner.id,
        playerB: playerId,
        openedAtMs: nowMs,
      };
      this.activeByPlayer.set(partner.id, session);
      this.activeByPlayer.set(playerId, session);

      notifications.push(
        {
          targetPlayerId: partner.id,
          event: {
            type: 'COMMS_OPENED',
            partnerPlayerId: playerId,
            partnerCallsign: player.callsign,
          },
        },
        {
          targetPlayerId: playerId,
          event: {
            type: 'COMMS_OPENED',
            partnerPlayerId: partner.id,
            partnerCallsign: partner.callsign,
          },
        }
      );
      return notifications;
    }

    if (event.type === 'COMMS_DECLINE') {
      const invitedFrom = this.pendingInvites.get(playerId);
      if (invitedFrom !== event.fromPlayerId) return [];
      this.pendingInvites.delete(playerId);
      return [
        {
          targetPlayerId: event.fromPlayerId,
          event: { type: 'COMMS_DECLINED', byCallsign: player.callsign },
        },
      ];
    }

    if (event.type === 'COMMS_CHAT') {
      const session = this.activeByPlayer.get(playerId);
      if (!session) return [];
      const text = event.text.trim().slice(0, 240);
      if (!text) return [];
      const msgEvent = {
        type: 'COMMS_MESSAGE' as const,
        fromPlayerId: playerId,
        fromCallsign: player.callsign,
        text,
        sentAtMs: nowMs,
      };
      return [
        { targetPlayerId: session.playerA, event: msgEvent },
        { targetPlayerId: session.playerB, event: msgEvent },
      ];
    }

    if (event.type === 'COMMS_HANGUP') {
      return this.closeForPlayer(world, playerId, nowMs);
    }

    return [];
  }

  closeForPlayer(world: GameWorld, playerId: string, nowMs: number): WorldNotification[] {
    this.pendingInvites.delete(playerId);
    const session = this.activeByPlayer.get(playerId);
    if (!session) return [];

    this.activeByPlayer.delete(session.playerA);
    this.activeByPlayer.delete(session.playerB);

    const pA = world.getPlayer(session.playerA);
    const pB = world.getPlayer(session.playerB);
    const unlockAt = nowMs + GAME_CONFIG.COMMS_HANGUP_ARMING_MS;
    this.weaponsUnlockedAtMs.set(session.playerA, unlockAt);
    this.weaponsUnlockedAtMs.set(session.playerB, unlockAt);

    return [
      {
        targetPlayerId: session.playerA,
        event: {
          type: 'COMMS_CLOSED',
          partnerCallsign: pB?.callsign ?? 'Unknown',
          weaponsUnlockedAtMs: unlockAt,
        },
      },
      {
        targetPlayerId: session.playerB,
        event: {
          type: 'COMMS_CLOSED',
          partnerCallsign: pA?.callsign ?? 'Unknown',
          weaponsUnlockedAtMs: unlockAt,
        },
      },
    ];
  }

  stepComms(world: GameWorld, nowMs: number): WorldNotification[] {
    const notifications: WorldNotification[] = [];
    const seen = new Set<ActiveCommsSession>();

    for (const session of this.activeByPlayer.values()) {
      if (seen.has(session)) continue;
      seen.add(session);

      const posA = this.getMainJetPos(world, session.playerA, nowMs);
      const posB = this.getMainJetPos(world, session.playerB, nowMs);
      if (!posA || !posB || distanceKm(posA, posB) > GAME_CONFIG.COMMS_MAX_RANGE_KM) {
        notifications.push(...this.closeForPlayer(world, session.playerA, nowMs));
      }
    }
    return notifications;
  }
}
