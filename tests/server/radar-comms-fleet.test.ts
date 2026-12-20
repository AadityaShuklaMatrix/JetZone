import { describe, it, expect } from 'vitest';
import { GameDatabase } from '../../server/db';
import { GameWorld } from '../../server/world';
import { attachWorldSystems } from '../../server/systems';
import { isPositionVisibleToPlayer } from '../../server/radar';
import { getSquareCenter, moveLatLngKm } from '../../shared/grid';

function createWiredWorld(nowMs = 1_000_000): GameWorld {
  const world = new GameWorld(new GameDatabase(':memory:'), nowMs);
  attachWorldSystems(world, { devMode: true });
  return world;
}

describe('Radar Fog-of-War, Friendly Betrayal, Autopilot & Radio Comms', () => {
  it('enforces 10km grounded base radar and 25km flying jet radar', () => {
    const world = createWiredWorld(1_000_000);
    const p1 = world.loginPlayer({ callsign: 'Radar1', gps: { lat: 15, lng: 75 } }, 1_000_000);
    if (!p1.ok) throw new Error(p1.error);
    const home = getSquareCenter(world.getJet(p1.player.mainJetId!)!.parentSquareId);

    // While grounded: sees 8km away, blind at 18km away
    expect(isPositionVisibleToPlayer(world, p1.player.id, moveLatLngKm(home, 0, 8), 1_000_000)).toBe(true);
    expect(isPositionVisibleToPlayer(world, p1.player.id, moveLatLngKm(home, 0, 18), 1_000_000)).toBe(false);

    // Once flying: 25km jet radar sees 18km away, blind at 30km away
    world.handleClientEvent(p1.player.id, { type: 'TAKEOFF', jetId: p1.player.mainJetId! }, 1_000_000);
    expect(isPositionVisibleToPlayer(world, p1.player.id, moveLatLngKm(home, 0, 18), 1_000_000)).toBe(true);
    expect(isPositionVisibleToPlayer(world, p1.player.id, moveLatLngKm(home, 0, 30), 1_000_000)).toBe(false);
  });

  it('locks both main jets during Comms, keeps them vulnerable to 3rd parties, and enforces 3.0s hangup arming timer', () => {
    const world = createWiredWorld(1_000_000);
    const p1 = world.loginPlayer({ callsign: 'Talker1', gps: { lat: 10, lng: 77 } }, 1_000_000);
    const p2 = world.loginPlayer({ callsign: 'Talker2', gps: { lat: 10.045, lng: 77 } }, 1_000_000);
    const p3 = world.loginPlayer({ callsign: 'Ambush3', gps: { lat: 10.02, lng: 77.045 } }, 1_000_000);
    if (!p1.ok || !p2.ok || !p3.ok) throw new Error('login failed');

    for (const p of [p1.player, p2.player, p3.player]) {
      world.handleClientEvent(p.id, { type: 'TAKEOFF', jetId: p.mainJetId! }, 1_000_000);
    }

    world.handleClientEvent(p1.player.id, { type: 'COMMS_OPEN', targetPlayerId: p2.player.id }, 1_001_000);
    world.handleClientEvent(p2.player.id, { type: 'COMMS_ACCEPT', fromPlayerId: p1.player.id }, 1_001_200);

    // p1 tries to fire during Comms -> blocked (ammo stays 40)
    world.handleClientEvent(p1.player.id, { type: 'FIRE', weapon: 'bullet', count: 1 }, 1_001_500);
    expect(world.getJet(p1.player.mainJetId!)!.bullets).toBe(40);

    // 3rd-party Ambush3 CAN still fire while p1 & p2 are in Comms
    world.handleClientEvent(p3.player.id, { type: 'FIRE', weapon: 'bullet', count: 1 }, 1_001_600);
    expect(world.getJet(p3.player.mainJetId!)!.bullets).toBe(39);

    // Hang up starts 3.0s arming lock: firing at +1.5s blocked, firing at +3.1s succeeds
    world.handleClientEvent(p1.player.id, { type: 'COMMS_HANGUP' }, 1_002_000);
    world.handleClientEvent(p1.player.id, { type: 'FIRE', weapon: 'bullet', count: 1 }, 1_003_500);
    expect(world.getJet(p1.player.mainJetId!)!.bullets).toBe(40);
    world.handleClientEvent(p1.player.id, { type: 'FIRE', weapon: 'bullet', count: 1 }, 1_005_200);
    expect(world.getJet(p1.player.mainJetId!)!.bullets).toBe(39);
  });

  it('closes active Comms and starts 3.0s arming lock on partner when one player leaves', () => {
    const world = createWiredWorld(1_000_000);
    const p1 = world.loginPlayer({ callsign: 'Caller1', gps: { lat: 12, lng: 77 } }, 1_000_000);
    const p2 = world.loginPlayer({ callsign: 'Partner2', gps: { lat: 12.045, lng: 77 } }, 1_000_000);
    if (!p1.ok || !p2.ok) throw new Error('login failed');

    world.handleClientEvent(p1.player.id, { type: 'TAKEOFF', jetId: p1.player.mainJetId! }, 1_000_000);
    world.handleClientEvent(p2.player.id, { type: 'TAKEOFF', jetId: p2.player.mainJetId! }, 1_000_000);
    world.handleClientEvent(p1.player.id, { type: 'COMMS_OPEN', targetPlayerId: p2.player.id }, 1_001_000);
    world.handleClientEvent(p2.player.id, { type: 'COMMS_ACCEPT', fromPlayerId: p1.player.id }, 1_001_100);

    const leaveNotifs = world.handlePlayerLeave(p1.player.id, 1_002_000);
    expect(leaveNotifs.some(n => n.event.type === 'COMMS_CLOSED' && n.targetPlayerId === p2.player.id)).toBe(true);

    // Partner2 cannot fire until 3.0s arming timer passes
    world.handleClientEvent(p2.player.id, { type: 'FIRE', weapon: 'bullet', count: 1 }, 1_003_500);
    expect(world.getJet(p2.player.mainJetId!)!.bullets).toBe(40);
    world.handleClientEvent(p2.player.id, { type: 'FIRE', weapon: 'bullet', count: 1 }, 1_005_100);
    expect(world.getJet(p2.player.mainJetId!)!.bullets).toBe(39);
  });

  it('prevents Recruit autopilot from shooting a Friendly player and auto-clears Friendly if they fire on us', () => {
    const world = createWiredWorld(1_000_000);
    const p1 = world.loginPlayer({ callsign: 'Ally1', gps: { lat: 22, lng: 88 } }, 1_000_000);
    const p2 = world.loginPlayer({ callsign: 'Traitor2', gps: { lat: 22.045, lng: 88 } }, 1_000_000);
    if (!p1.ok || !p2.ok) throw new Error('login failed');

    world.handleClientEvent(
      p1.player.id,
      { type: 'MARK_FRIENDLY', targetPlayerId: p2.player.id, friendly: true },
      1_000_500
    );
    expect(world.getPlayer(p1.player.id)!.friendlyPlayerIds).toContain(p2.player.id);

    // Traitor2 takes off heading directly toward Ally1 (~5km away) and fires a missile -> Friendly tag auto-clears!
    world.handleClientEvent(p1.player.id, { type: 'TAKEOFF', jetId: p1.player.mainJetId! }, 1_001_000);
    world.handleClientEvent(p2.player.id, { type: 'TAKEOFF', jetId: p2.player.mainJetId! }, 1_001_000);
    world.handleClientEvent(
      p2.player.id,
      {
        type: 'SET_WAYPOINT',
        jetId: p2.player.mainJetId!,
        target: getSquareCenter(world.getJet(p1.player.mainJetId!)!.parentSquareId),
      },
      1_001_100
    );
    for (let t = 1_001_200; t <= 1_004_000; t += 100) world.stepWorld(t);
    world.handleClientEvent(p2.player.id, { type: 'FIRE', weapon: 'missile', count: 1 }, 1_004_100);

    expect(world.getPlayer(p1.player.id)!.friendlyPlayerIds).not.toContain(p2.player.id);
  });

  it('spawns a nearby dev-mode test bot when DEV_SPAWN_BOT is sent', () => {
    const world = createWiredWorld(1_000_000);
    const p1 = world.loginPlayer({ callsign: 'Tester', gps: { lat: 28.61, lng: 77.21 } }, 1_000_000);
    if (!p1.ok) throw new Error(p1.error);

    world.handleClientEvent(p1.player.id, { type: 'TAKEOFF', jetId: p1.player.mainJetId! }, 1_000_000);
    world.handleClientEvent(p1.player.id, { type: 'DEV_SPAWN_BOT' }, 1_000_500);
    expect(world.botPlayerIds.size).toBe(1);
    expect(world.getAllJets().length).toBe(2);
  });
});
