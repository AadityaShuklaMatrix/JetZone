import { describe, it, expect } from 'vitest';
import {
  evaluateJetAt,
  rebakeSegmentAt,
  stepProjectile,
  KinematicSegment,
} from '../../shared/kinematics';
import { distanceKm, moveLatLngKm } from '../../shared/grid';

const baseSeg = (): KinematicSegment => ({
  t0: 1_000_000,
  pos0: { lat: 20, lng: 78 },
  heading0: 0, // North
  turnDir: 0,
  waypoint: null,
  loiterWhenReached: false,
  boostState0: 'NONE',
  boostFuel0: 1.0,
  overheatLeft0Ms: 0,
});

describe('Deterministic Kinematics & Projectiles', () => {
  it('flies 50 km North in 180 seconds at 1000 km/h cruise', () => {
    const pose = evaluateJetAt(baseSeg(), 1_000_000 + 180_000);
    expect(distanceKm({ lat: 20, lng: 78 }, pose.pos)).toBeCloseTo(50.0, 2);
    expect(pose.speedKmh).toBe(1000);
  });

  it('auto-transitions held boost at 5.0s burnout into 5.0s overheat (500 km/h) then back to 1000 km/h', () => {
    const s = rebakeSegmentAt(baseSeg(), 1_000_000, { setBoost: true });
    const midBoost = evaluateJetAt(s, 1_002_500);
    expect(midBoost.speedKmh).toBe(2600);
    expect(midBoost.boostFuel).toBeCloseTo(0.5, 2);

    const midOverheat = evaluateJetAt(s, 1_007_000); // 2s after 5s burnout
    expect(midOverheat.boostState).toBe('OVERHEATED');
    expect(midOverheat.speedKmh).toBe(500);

    const recovered = evaluateJetAt(s, 1_011_000); // 1s after overheat ends
    expect(recovered.boostState).toBe('NONE');
    expect(recovered.speedKmh).toBe(1000);
    expect(recovered.boostFuel).toBeGreaterThan(0.15);
  });

  it('releases boost early at 3.0s without triggering overheat penalty', () => {
    const s1 = rebakeSegmentAt(baseSeg(), 1_000_000, { setBoost: true });
    const s2 = rebakeSegmentAt(s1, 1_003_000, { setBoost: false });
    const pose = evaluateJetAt(s2, 1_003_500);
    expect(pose.boostState).toBe('NONE');
    expect(pose.speedKmh).toBe(1000);
    expect(pose.boostFuel).toBeGreaterThan(0.4);
  });

  it('banks shortest-arc across 0/2π toward a NW waypoint without spinning 315 deg the wrong way', () => {
    const start = { ...baseSeg(), heading0: 0.1 }; // slightly East of North
    const nwTarget = moveLatLngKm(start.pos0, -5, 10); // slightly West of North
    const s = rebakeSegmentAt(start, 1_000_000, { waypoint: nwTarget, turnDir: 0 });
    const pose = evaluateJetAt(s, 1_000_300);
    expect(pose.heading).toBeLessThan(0.1); // turned left (negative delta)
  });

  it('wraps heading cleanly across ±π during a right turn past South', () => {
    const southEast = { ...baseSeg(), heading0: Math.PI - 0.1, turnDir: 1 as const };
    const pose = evaluateJetAt(southEast, 1_000_500);
    expect(pose.heading).toBeLessThan(0); // wrapped smoothly to negative side of -π
    expect(pose.heading).toBeGreaterThan(-Math.PI);
  });

  it('tracks targets inside ±15 deg missile cone and ignores targets outside the cone', () => {
    const origin = { lat: 20, lng: 78 };
    const inConeTarget = { jetId: 'enemy-1', pos: moveLatLngKm(origin, 0.4, 3.0) }; // ~7.6 deg East of North
    const outConeTarget = { jetId: 'enemy-2', pos: moveLatLngKm(origin, 3.0, 2.0) }; // ~56 deg East of North

    const m1 = stepProjectile(
      {
        id: 'p1',
        ownerJetId: 'me',
        ownerPlayerId: 'u1',
        weapon: 'missile',
        pos: origin,
        heading: 0,
        distanceTraveledKm: 0,
        spawnedAtMs: 0,
      },
      0.5,
      [inConeTarget]
    );
    expect(m1.proj.heading).toBeGreaterThan(0); // steered right toward in-cone target

    const m2 = stepProjectile(
      {
        id: 'p2',
        ownerJetId: 'me',
        ownerPlayerId: 'u1',
        weapon: 'missile',
        pos: origin,
        heading: 0,
        distanceTraveledKm: 0,
        spawnedAtMs: 0,
      },
      0.5,
      [outConeTarget]
    );
    expect(m2.proj.heading).toBe(0); // stayed straight on tangent
  });

  it('detects bullet line-segment closest-approach hits within 60m hitbox even when fast bullets cross past target', () => {
    const origin = { lat: 20, lng: 78 };
    const target = { jetId: 'enemy-1', pos: moveLatLngKm(origin, 0.04, 0.05) }; // 40m East, 50m North
    const res = stepProjectile(
      {
        id: 'b1',
        ownerJetId: 'me',
        ownerPlayerId: 'u1',
        weapon: 'bullet',
        pos: origin,
        heading: 0,
        distanceTraveledKm: 0,
        spawnedAtMs: 0,
      },
      0.2, // moves ~167m North in one step, passing the target at 40m offset
      [target]
    );
    expect(res.hitJetId).toBe('enemy-1');
  });
});
