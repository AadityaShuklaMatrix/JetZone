import { randomUUID } from 'node:crypto';
import { bearingRad, findNearestFreeSquare, getSquareCenter, moveLatLngKm } from '../shared/grid';
import { evaluateJetAt } from '../shared/kinematics';
import { PlayerRecord } from './db';
import { GameWorld, WorldNotification } from './world';

let botCounter = 0;

/** Dev-only helper that spawns a Recruit rival bot ~8 km from the player for solo testing. */
export function spawnDevTestBot(
  world: GameWorld,
  nearPlayerId: string,
  nowMs: number
): WorldNotification[] {
  const player = world.getPlayer(nearPlayerId);
  if (!player) return [];
  const mainJet = player.mainJetId ? world.getJet(player.mainJetId) : undefined;
  const originPos = mainJet
    ? mainJet.flying
      ? evaluateJetAt(mainJet.segment, nowMs).pos
      : mainJet.segment.pos0
    : player.spawnOrigin;

  botCounter++;
  const angle = Math.random() * Math.PI * 2;
  const spawnGuess = moveLatLngKm(originPos, Math.sin(angle) * 8, Math.cos(angle) * 8);
  const freeSq = findNearestFreeSquare(spawnGuess, id => Boolean(world.getSquare(id)));

  const botPlayer: PlayerRecord = {
    id: `bot_${randomUUID().slice(0, 8)}`,
    callsign: `BOT-${botCounter}`,
    callsignLower: `bot-${botCounter}`,
    pinHash: null,
    token: `bottok_${randomUUID()}`,
    spawnOrigin: getSquareCenter(freeSq),
    mainJetId: null,
    respawnAvailableAtMs: null,
    friendlyPlayerIds: [],
  };

  world.db.createPlayer(botPlayer);
  const { square, jet } = world.createPlayerWithStarter(botPlayer, freeSq, nowMs, true);
  const launchHeading = bearingRad(getSquareCenter(freeSq), originPos);
  const launchNotifs = world.launchJet(jet, nowMs, 'GO_TO_COORD', launchHeading, originPos);

  return [
    {
      targetPlayerId: 'RADAR_SCOPED',
      focusPos: getSquareCenter(freeSq),
      event: { type: 'SQUARE_UPDATE', square },
    },
    ...launchNotifs,
    {
      targetPlayerId: nearPlayerId,
      event: {
        type: 'COMBAT_ALERT',
        kind: 'INFO',
        message: `Dev test bot ${botPlayer.callsign} airborne nearby (~8 km).`,
      },
    },
  ];
}
