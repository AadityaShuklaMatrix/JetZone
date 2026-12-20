import { GAME_CONFIG } from '../shared/config';
import { LatLng, SquareId, distanceKm, getSquareCenter } from '../shared/grid';
import { evaluateJetAt } from '../shared/kinematics';
import { GameWorld } from './world';

/** Returns true if `pos` lies inside the union of `viewerPlayerId`'s 25 km flying jet radar circles and 10 km owned-square base radar circles. */
export function isPositionVisibleToPlayer(
  world: GameWorld,
  viewerPlayerId: string,
  pos: LatLng,
  nowMs: number
): boolean {
  // Owned square base radar (10 km)
  for (const sq of world.getPlayerSquares(viewerPlayerId)) {
    if (distanceKm(getSquareCenter(sq.id), pos) <= GAME_CONFIG.BASE_RADAR_RADIUS_KM) {
      return true;
    }
  }
  // Flying jet radar (25 km)
  for (const jet of world.getPlayerJets(viewerPlayerId)) {
    if (!jet.flying) continue;
    const jPos = evaluateJetAt(jet.segment, nowMs).pos;
    if (distanceKm(jPos, pos) <= GAME_CONFIG.JET_RADAR_RADIUS_KM) {
      return true;
    }
  }
  return false;
}

/** Computes all jets and squares currently visible to `viewerPlayerId` (always includes own entities). */
export function computeVisibleSnapshot(
  world: GameWorld,
  viewerPlayerId: string,
  nowMs: number
): { visibleJetIds: Set<string>; visibleSquareIds: Set<SquareId> } {
  const visibleJetIds = new Set<string>();
  const visibleSquareIds = new Set<SquareId>();

  for (const sq of world.getAllSquares()) {
    if (sq.ownerId === viewerPlayerId) {
      visibleSquareIds.add(sq.id);
      continue;
    }
    if (isPositionVisibleToPlayer(world, viewerPlayerId, getSquareCenter(sq.id), nowMs)) {
      visibleSquareIds.add(sq.id);
    }
  }

  for (const jet of world.getAllJets()) {
    if (jet.ownerId === viewerPlayerId) {
      visibleJetIds.add(jet.id);
      continue;
    }
    const jPos = jet.flying ? evaluateJetAt(jet.segment, nowMs).pos : jet.segment.pos0;
    // Landed enemy jets are visible if their square is inside radar; flying jets if their live position is.
    if (isPositionVisibleToPlayer(world, viewerPlayerId, jPos, nowMs)) {
      visibleJetIds.add(jet.id);
    }
  }

  return { visibleJetIds, visibleSquareIds };
}
