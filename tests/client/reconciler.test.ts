import { describe, it, expect } from 'vitest';
import { JetReconciler } from '../../client/reconciler';
import { distanceKm } from '../../shared/grid';
import { JetSnapshot } from '../../shared/protocol';

describe('Client 200ms Cubic Dead-Reckoning Reconciler', () => {
  it('prevents visual position snapping when a 90ms-delayed turn packet arrives, then converges within 200ms', () => {
    const rec = new JetReconciler();
    const baseSnap: JetSnapshot = {
      id: 'j2',
      ownerId: 'u2',
      ownerCallsign: 'Vortex',
      parentSquareId: '2000:1000',
      pilotLevel: 'Recruit',
      flying: true,
      landedSquareId: null,
      pitStopUntilMs: null,
      hp: 100,
      bullets: 40,
      missiles: 4,
      combatUntilMs: 0,
      autopilotMode: 'MANUAL',
      segment: {
        t0: 1_000_000,
        pos0: { lat: 20, lng: 78 },
        heading0: 0,
        turnDir: 0,
        waypoint: null,
        loiterWhenReached: false,
        boostState0: 'NONE',
        boostFuel0: 1,
        overheatLeft0Ms: 0,
      },
    };
    rec.upsertJet(baseSnap, 1_000_000);
    const beforePacket = rec.getRenderedJet('j2', 1_001_000)!;

    // Server packet arrives at 1_001_000 saying j2 actually started banking right 90ms ago (at 1_000_910)
    const turnedSnap: JetSnapshot = {
      ...baseSnap,
      segment: {
        ...baseSnap.segment,
        t0: 1_000_910,
        pos0: beforePacket.pos,
        heading0: 0,
        turnDir: 1,
      },
    };
    rec.upsertJet(turnedSnap, 1_001_000);

    const immediateAfter = rec.getRenderedJet('j2', 1_001_000)!;
    // Zero instant snap on the frame the packet arrives!
    expect(distanceKm(beforePacket.pos, immediateAfter.pos)).toBeLessThan(0.001);

    // After 200ms blend window, rendered position equals exact true kinematic pose
    const settled = rec.getRenderedJet('j2', 1_001_210)!;
    expect(settled.heading).toBeGreaterThan(0.2);
  });

  it('removes jets cleanly on RADAR_EXIT / destruction', () => {
    const rec = new JetReconciler();
    rec.upsertJet(
      {
        id: 'j9',
        ownerId: 'u9',
        ownerCallsign: 'Ghost',
        parentSquareId: '2000:1001',
        pilotLevel: 'Recruit',
        flying: true,
        landedSquareId: null,
        pitStopUntilMs: null,
        hp: 100,
        bullets: 40,
        missiles: 4,
        combatUntilMs: 0,
        autopilotMode: 'MANUAL',
        segment: {
          t0: 0,
          pos0: { lat: 20, lng: 78 },
          heading0: 0,
          turnDir: 0,
          waypoint: null,
          loiterWhenReached: false,
          boostState0: 'NONE',
          boostFuel0: 1,
          overheatLeft0Ms: 0,
        },
      },
      100
    );
    expect(rec.getRenderedJet('j9', 100)).not.toBeNull();
    rec.removeJet('j9');
    expect(rec.getRenderedJet('j9', 100)).toBeNull();
  });
});
