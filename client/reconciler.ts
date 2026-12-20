import { GAME_CONFIG } from '../shared/config';
import { localOffsetKm, moveLatLngKm, normalizeAngleRad } from '../shared/grid';
import { EvaluatedJetPose, evaluateJetAt } from '../shared/kinematics';
import { JetSnapshot } from '../shared/protocol';

interface ReconciledEntry {
  snapshot: JetSnapshot;
  offsetEastKm: number;
  offsetNorthKm: number;
  offsetHeadingRad: number;
  blendStartMs: number;
}

export type RenderedJet = EvaluatedJetPose & { snapshot: JetSnapshot };

/**
 * Smoothly blends remote dead-reckoning segment corrections over 200 ms using cubic ease-out
 * `(1 - u)^3`, eliminating visual snapping while converging to exact authoritative kinematics.
 */
export class JetReconciler {
  private readonly entries = new Map<string, ReconciledEntry>();

  upsertJet(snapshot: JetSnapshot, serverNowMs: number): void {
    const prev = this.entries.get(snapshot.id);
    let offsetEastKm = 0;
    let offsetNorthKm = 0;
    let offsetHeadingRad = 0;

    if (prev && prev.snapshot.flying && snapshot.flying) {
      const prevRendered = this.computeRenderedPose(prev, serverNowMs);
      const nextTrue = evaluateJetAt(snapshot.segment, serverNowMs);
      const delta = localOffsetKm(nextTrue.pos, prevRendered.pos);
      const distKm = Math.hypot(delta.eastKm, delta.northKm);
      // Only blend small/medium corrections; snap huge teleports (> 5 km)
      if (distKm <= 5.0) {
        offsetEastKm = delta.eastKm;
        offsetNorthKm = delta.northKm;
        offsetHeadingRad = normalizeAngleRad(prevRendered.heading - nextTrue.heading);
      }
    }

    this.entries.set(snapshot.id, {
      snapshot,
      offsetEastKm,
      offsetNorthKm,
      offsetHeadingRad,
      blendStartMs: serverNowMs,
    });
  }

  removeJet(jetId: string): void {
    this.entries.delete(jetId);
  }

  clear(): void {
    this.entries.clear();
  }

  getSnapshot(jetId: string): JetSnapshot | undefined {
    return this.entries.get(jetId)?.snapshot;
  }

  private computeRenderedPose(entry: ReconciledEntry, serverNowMs: number): EvaluatedJetPose {
    const basePose: EvaluatedJetPose = entry.snapshot.flying
      ? evaluateJetAt(entry.snapshot.segment, serverNowMs)
      : {
          pos: entry.snapshot.segment.pos0,
          heading: entry.snapshot.segment.heading0,
          speedKmh: 0,
          turnRateRadSec: 0,
          boostState: 'NONE',
          boostFuel: 1.0,
          overheatLeftMs: 0,
        };

    const elapsed = Math.max(0, serverNowMs - entry.blendStartMs);
    const duration = GAME_CONFIG.CLIENT_RECONCILE_MS;
    if (elapsed >= duration || !entry.snapshot.flying) {
      return basePose;
    }

    const u = elapsed / duration;
    const weight = Math.pow(1 - u, 3); // cubic ease-out: 1 -> 0 over 200 ms

    return {
      ...basePose,
      pos: moveLatLngKm(
        basePose.pos,
        entry.offsetEastKm * weight,
        entry.offsetNorthKm * weight
      ),
      heading: normalizeAngleRad(basePose.heading + entry.offsetHeadingRad * weight),
    };
  }

  getRenderedJet(jetId: string, serverNowMs: number): RenderedJet | null {
    const entry = this.entries.get(jetId);
    if (!entry) return null;
    return {
      ...this.computeRenderedPose(entry, serverNowMs),
      snapshot: entry.snapshot,
    };
  }

  getAllRenderedJets(serverNowMs: number): RenderedJet[] {
    const out: RenderedJet[] = [];
    for (const entry of this.entries.values()) {
      out.push({
        ...this.computeRenderedPose(entry, serverNowMs),
        snapshot: entry.snapshot,
      });
    }
    return out;
  }
}
