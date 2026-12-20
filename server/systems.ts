import { stepFleetAutopilot } from './autopilot';
import { spawnDevTestBot } from './bots';
import { CommsManager } from './comms';
import { GameWorld } from './world';

/** Attaches Comms, Recruit autopilot, and optional dev-only test bot spawning to a GameWorld. */
export function attachWorldSystems(
  world: GameWorld,
  options: { devMode?: boolean } = {}
): { comms: CommsManager } {
  const comms = new CommsManager();

  world.isWeaponsLockedHook = (playerId, jetId, nowMs) =>
    comms.isWeaponsLocked(world, playerId, jetId, nowMs);

  world.handleCommsEventHook = (playerId, event, nowMs) =>
    comms.handleEvent(world, playerId, event, nowMs);

  world.stepCommsHook = nowMs => comms.stepComms(world, nowMs);

  world.onPlayerLeaveHook = (playerId, nowMs) => comms.closeForPlayer(world, playerId, nowMs);

  world.onJetDestroyedHook = (jetId, ownerId, nowMs) => {
    const p = world.getPlayer(ownerId);
    if (p && p.mainJetId === jetId) {
      return comms.closeForPlayer(world, ownerId, nowMs);
    }
    return [];
  };

  world.stepAutopilotHook = nowMs => stepFleetAutopilot(world, nowMs);

  if (options.devMode) {
    world.spawnBotHook = (nearPlayerId, nowMs) => spawnDevTestBot(world, nearPlayerId, nowMs);
  }

  return { comms };
}
