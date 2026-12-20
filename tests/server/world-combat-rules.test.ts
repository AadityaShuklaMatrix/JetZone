import { describe, it, expect } from 'vitest';
import { GameDatabase } from '../../server/db';
import { GameWorld } from '../../server/world';
import { getSquareCenter, moveLatLngKm } from '../../shared/grid';

describe('Authoritative Combat, Territory Capture, Pit-Stops & Leave Rules', () => {
  it('does not trigger active combat when firing into empty sky, and triggers 30s combat when firing toward an enemy', () => {
    const world = new GameWorld(new GameDatabase(':memory:'), 1_000_000);
    const p1 = world.loginPlayer({ callsign: 'Ace1', gps: { lat: 25, lng: 80 } }, 1_000_000);
    if (!p1.ok) throw new Error(p1.error);
    world.handleClientEvent(p1.player.id, { type: 'TAKEOFF', jetId: p1.player.mainJetId! }, 1_000_000);

    // Empty sky shot -> still cruise mode (combatUntilMs <= now)
    world.handleClientEvent(p1.player.id, { type: 'FIRE', weapon: 'missile', count: 1 }, 1_001_000);
    expect(world.getJet(p1.player.mainJetId!)!.combatUntilMs).toBeLessThanOrEqual(1_001_000);

    // Spawn p2 on the next 5km square North (within 15km missile cone, outside 4km bullet range)
    const p1Pos = getSquareCenter(world.getJet(p1.player.mainJetId!)!.parentSquareId);
    const p2 = world.loginPlayer({ callsign: 'Bandit2', gps: moveLatLngKm(p1Pos, 0, 5) }, 1_001_000);
    if (!p2.ok) throw new Error(p2.error);
    world.handleClientEvent(p2.player.id, { type: 'TAKEOFF', jetId: p2.player.mainJetId! }, 1_001_000);

    world.handleClientEvent(p1.player.id, { type: 'FIRE', weapon: 'missile', count: 1 }, 1_002_100);
    expect(world.getJet(p1.player.mainJetId!)!.combatUntilMs).toBe(1_032_100);
    expect(world.getJet(p2.player.mainJetId!)!.combatUntilMs).toBe(1_032_100);
  });

  it('captures enemy square on air kill, spawns new jet for victor, and respawns wiped-out loser after 20s', () => {
    const world = new GameWorld(new GameDatabase(':memory:'), 1_000_000);
    const p1 = world.loginPlayer({ callsign: 'Hunter', gps: { lat: 30, lng: 70 } }, 1_000_000);
    const p2 = world.loginPlayer({ callsign: 'Prey', gps: { lat: 30.045, lng: 70 } }, 1_000_000); // ~5km North
    if (!p1.ok || !p2.ok) throw new Error('login failed');

    const preyJetId = p2.player.mainJetId!;
    const preySqId = world.getJet(preyJetId)!.parentSquareId;
    world.handleClientEvent(p1.player.id, { type: 'TAKEOFF', jetId: p1.player.mainJetId! }, 1_000_000);
    world.handleClientEvent(p2.player.id, { type: 'TAKEOFF', jetId: preyJetId }, 1_000_000);

    // Fire 3 missiles (3 x 35 = 105 dmg) spaced by 1.1s cooldown, then step until missiles catch Prey (~15s closing time)
    for (let i = 0; i < 3; i++) {
      const t = 1_001_000 + i * 1_100;
      world.handleClientEvent(p1.player.id, { type: 'FIRE', weapon: 'missile', count: 1 }, t);
      for (let step = 100; step <= 1_100; step += 100) world.stepWorld(t + step);
    }
    for (let t = 1_004_400; t <= 1_025_000; t += 100) world.stepWorld(t);

    expect(world.getPlayerSquares(p1.player.id).some(s => s.id === preySqId)).toBe(true);
    expect(world.getPlayerJets(p1.player.id)).toHaveLength(2);
    expect(world.getPlayerJets(p2.player.id)).toHaveLength(0);

    // After 20s respawn timer from kill time (~1_018_000 -> ~1_038_000), Prey gets a fresh unclaimed square + jet
    world.stepWorld(1_045_000);
    expect(world.getPlayerJets(p2.player.id)).toHaveLength(1);
  });

  it('enforces 10-minute pit-stop cap on secondary squares and reroutes if target runway becomes occupied', () => {
    const db = new GameDatabase(':memory:');
    const world = new GameWorld(db, 1_000_000);
    const p1 = world.loginPlayer({ callsign: 'Commander', gps: { lat: 35, lng: 139 } }, 1_000_000);
    const p2 = world.loginPlayer({ callsign: 'Rival', gps: { lat: 35.045, lng: 139 } }, 1_000_000);
    if (!p1.ok || !p2.ok) throw new Error('login failed');

    // Aim Commander directly toward Rival's square before firing 3 missiles
    const sqB = world.getJet(p2.player.mainJetId!)!.parentSquareId;
    world.handleClientEvent(p1.player.id, { type: 'TAKEOFF', jetId: p1.player.mainJetId! }, 1_000_000);
    world.handleClientEvent(p2.player.id, { type: 'TAKEOFF', jetId: p2.player.mainJetId! }, 1_000_000);
    world.handleClientEvent(
      p1.player.id,
      { type: 'SET_WAYPOINT', jetId: p1.player.mainJetId!, target: getSquareCenter(sqB) },
      1_000_100
    );
    for (let t = 1_000_200; t <= 1_001_000; t += 100) world.stepWorld(t);
    for (let i = 0; i < 3; i++) {
      const t = 1_001_000 + i * 1_100;
      world.handleClientEvent(p1.player.id, { type: 'FIRE', weapon: 'missile', count: 1 }, t);
      for (let s = 100; s <= 1_100; s += 100) world.stepWorld(t + s);
    }
    for (let t = 1_004_400; t <= 1_030_000; t += 100) world.stepWorld(t);

    // Launch jetB so sqB runway is unoccupied, wait past p1's 30s combat timer, then land jetA at sqB (pit-stop!)
    const jetAId = p1.player.mainJetId!;
    const jetB = world.getPlayerJets(p1.player.id).find(j => j.id !== jetAId)!;
    const landStart = 1_060_000;
    world.handleClientEvent(p1.player.id, { type: 'TAKEOFF', jetId: jetB.id }, landStart);
    world.handleClientEvent(p1.player.id, { type: 'LAND', jetId: jetAId }, landStart);
    for (let t = landStart + 1_000; t <= landStart + 65_000; t += 1_000) world.stepWorld(t);

    const landedA = world.getJet(jetAId)!;
    expect(landedA.flying).toBe(false);
    expect(landedA.landedSquareId).toBe(sqB);
    expect(landedA.pitStopUntilMs).not.toBeNull();

    // If jetB also requests LAND while sqB is occupied by jetA, jetB routes to sqA (unoccupied) instead of double-parking!
    const jetBLandStart = landStart + 66_000;
    world.handleClientEvent(p1.player.id, { type: 'LAND', jetId: jetB.id }, jetBLandStart);
    for (let t = jetBLandStart + 1_000; t <= jetBLandStart + 80_000; t += 1_000) world.stepWorld(t);
    expect(world.getJet(jetB.id)!.flying).toBe(false);
    expect(world.getJet(jetB.id)!.landedSquareId).toBe(landedA.parentSquareId);

    // Advance past 10 minutes (600_000 ms): jetA automatically takes off from pit-stop sqB
    world.stepWorld(landedA.pitStopUntilMs! + 1_000);
    expect(world.getJet(jetAId)!.flying).toBe(true);
  });

  it('skips destroyed combatants in the 30s log on active-combat leave and awards square to latest living opponent', () => {
    const world = new GameWorld(new GameDatabase(':memory:'), 1_000_000);
    const pA = world.loginPlayer({ callsign: 'Leaver', gps: { lat: 40, lng: -74 } }, 1_000_000);
    const pC = world.loginPlayer({ callsign: 'SurvivorC', gps: { lat: 40.045, lng: -74 } }, 1_000_000);
    const pB = world.loginPlayer({ callsign: 'DeadB', gps: { lat: 40.09, lng: -74 } }, 1_000_000);
    if (!pA.ok || !pB.ok || !pC.ok) throw new Error('login failed');

    const leaverSq = world.getJet(pA.player.mainJetId!)!.parentSquareId;
    for (const p of [pA.player, pB.player, pC.player]) {
      world.handleClientEvent(p.id, { type: 'TAKEOFF', jetId: p.mainJetId! }, 1_000_000);
    }

    // At t=1_001_000 Leaver fires missile toward SurvivorC (~5km away, logged). At t=1_003_000 DeadB fires missile toward Leaver (~9km away, newer log), then DeadB is destroyed by SurvivorC!
    world.handleClientEvent(pA.player.id, { type: 'FIRE', weapon: 'missile', count: 1 }, 1_001_000);
    world.handleClientEvent(
      pB.player.id,
      { type: 'SET_WAYPOINT', jetId: pB.player.mainJetId!, target: { lat: 40, lng: -74 } },
      1_001_500
    );
    world.stepWorld(1_002_500);
    world.handleClientEvent(pB.player.id, { type: 'FIRE', weapon: 'missile', count: 1 }, 1_003_000);

    // SurvivorC destroys DeadB (allow time for missiles to intercept head-on/chasing target)
    for (let i = 0; i < 3; i++) {
      const t = 1_004_000 + i * 1_100;
      world.handleClientEvent(pC.player.id, { type: 'FIRE', weapon: 'missile', count: 1 }, t);
      for (let s = 100; s <= 1_100; s += 100) world.stepWorld(t + s);
    }
    for (let t = 1_007_400; t <= 1_020_000; t += 100) world.stepWorld(t);
    expect(world.getJet(pB.player.mainJetId!)).toBeUndefined();

    // Leaver disconnects at t=1_021_000 while still in 30s active combat -> DeadB is dead, so SurvivorC wins Leaver's square!
    world.handlePlayerLeave(pA.player.id, 1_021_000);
    expect(world.getPlayerSquares(pC.player.id).some(s => s.id === leaverSq)).toBe(true);
  });

  it('returns main jet to home base on Cruise leave instead of forfeiting the square', () => {
    const world = new GameWorld(new GameDatabase(':memory:'), 1_000_000);
    const p1 = world.loginPlayer({ callsign: 'Cruiser', gps: { lat: 51.5, lng: -0.1 } }, 1_000_000);
    if (!p1.ok) throw new Error(p1.error);
    const jetId = p1.player.mainJetId!;
    const homeSq = world.getJet(jetId)!.parentSquareId;
    world.handleClientEvent(p1.player.id, { type: 'TAKEOFF', jetId }, 1_000_000);
    world.stepWorld(1_010_000); // flew ~2.8km North

    const leaveNotifs = world.handlePlayerLeave(p1.player.id, 1_010_000);
    expect(leaveNotifs.some(n => n.event.type === 'LEAVE_OK' && n.event.mode === 'CRUISE_RETURN')).toBe(true);
    expect(world.getJet(jetId)!.autopilotMode).toBe('RETURN_HOME');

    // Step forward until it returns and lands safely
    for (let t = 1_011_000; t <= 1_060_000; t += 1_000) world.stepWorld(t);
    expect(world.getJet(jetId)!.flying).toBe(false);
    expect(world.getJet(jetId)!.landedSquareId).toBe(homeSq);
  });

  it('never auto-lands on another airbase during RETURN_HOME when home square is occupied, and launches grounded jets on SET_WAYPOINT', () => {
    const world = new GameWorld(new GameDatabase(':memory:'), 1_000_000);
    const p1 = world.loginPlayer({ callsign: 'Owner', gps: { lat: 35, lng: 139 } }, 1_000_000);
    const p2 = world.loginPlayer({ callsign: 'Target', gps: { lat: 35.045, lng: 139 } }, 1_000_000);
    if (!p1.ok || !p2.ok) throw new Error('login failed');

    const sqA = world.getJet(p1.player.mainJetId!)!.parentSquareId;
    const sqB = world.getJet(p2.player.mainJetId!)!.parentSquareId;

    // Capture sqB so Owner has 2 squares (sqA and sqB) and 2 jets (jetA and jetB)
    world.handleClientEvent(p1.player.id, { type: 'TAKEOFF', jetId: p1.player.mainJetId! }, 1_000_000);
    world.handleClientEvent(p2.player.id, { type: 'TAKEOFF', jetId: p2.player.mainJetId! }, 1_000_000);
    world.handleClientEvent(
      p1.player.id,
      { type: 'SET_WAYPOINT', jetId: p1.player.mainJetId!, target: getSquareCenter(sqB) },
      1_000_100
    );
    for (let t = 1_000_200; t <= 1_001_000; t += 100) world.stepWorld(t);
    for (let i = 0; i < 3; i++) {
      const t = 1_001_000 + i * 1_100;
      world.handleClientEvent(p1.player.id, { type: 'FIRE', weapon: 'missile', count: 1 }, t);
      for (let s = 100; s <= 1_100; s += 100) world.stepWorld(t + s);
    }
    for (let t = 1_004_400; t <= 1_030_000; t += 100) world.stepWorld(t);

    const jetAId = p1.player.mainJetId!;
    const jetB = world.getPlayerJets(p1.player.id).find(j => j.id !== jetAId)!;

    // Grounded jetB takes off and cruises to a coordinate on SET_WAYPOINT with loiterWhenReached=true
    const wpTarget = moveLatLngKm(getSquareCenter(sqB), 8, 8);
    world.handleClientEvent(
      p1.player.id,
      { type: 'SET_WAYPOINT', jetId: jetB.id, target: wpTarget },
      1_040_000
    );
    expect(world.getJet(jetB.id)!.flying).toBe(true);
    expect(world.getJet(jetB.id)!.segment.loiterWhenReached).toBe(true);

    // SWITCH_MAIN_JET makes jetB the main jet and puts jetA on autopilot
    world.handleClientEvent(p1.player.id, { type: 'SWITCH_MAIN_JET', jetId: jetB.id }, 1_041_000);
    expect(world.getPlayer(p1.player.id)!.mainJetId).toBe(jetB.id);
    expect(world.getJet(jetAId)!.autopilotMode).toBe('GO_TO_COORD');

    // Fly jetB next to sqA so explicit LAND parks jetB on sqA (occupying jetA's parent square)
    world.handleClientEvent(
      p1.player.id,
      { type: 'SET_WAYPOINT', jetId: jetB.id, target: moveLatLngKm(getSquareCenter(sqA), 0, -1) },
      1_042_000
    );
    for (let t = 1_043_000; t <= 1_110_000; t += 1_000) world.stepWorld(t);

    // Land jetB explicitly on sqA (now closest free square) so jetA's parent square sqA becomes occupied
    world.handleClientEvent(p1.player.id, { type: 'LAND', jetId: jetB.id }, 1_111_000);
    for (let t = 1_112_000; t <= 1_160_000; t += 1_000) world.stepWorld(t);
    expect(world.getJet(jetB.id)!.flying).toBe(false);
    expect(world.getJet(jetB.id)!.landedSquareId).toBe(sqA);

    // Order jetA RETURN_HOME while sqA is occupied and sqB is FREE -> jetA must NOT land on sqB!
    world.handleClientEvent(
      p1.player.id,
      { type: 'FLEET_ORDER', jetId: jetAId, order: 'RETURN_HOME' },
      1_161_000
    );
    for (let t = 1_162_000; t <= 1_260_000; t += 1_000) world.stepWorld(t);
    expect(world.getJet(jetAId)!.flying).toBe(true);
    expect(world.getJet(jetAId)!.landedSquareId).toBeNull();
  });
});
