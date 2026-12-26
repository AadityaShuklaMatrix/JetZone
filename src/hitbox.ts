/**
 * Shared O(1), zero-allocation oriented aircraft hitbox math.
 * Used identically by both the authoritative server (for real damage/kills)
 * and the client (for 0ms predicted impact sparks and bullet consumption).
 */

export function shortestLngDelta(fromLng: number, toLng: number): number {
  let d = toLng - fromLng;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

/**
 * Exact, allocation-free swept-segment vs. oriented aircraft bounding-box test
 * (Liang-Barsky slab intersection in the target jet's local frame).
 * Covers the middle 75% of the aircraft along both fuselage (length) and wingspan (width),
 * rotating with `jetHeadingDeg` so hits register cleanly on wings & fuselage with zero tunneling.
 */
export function segmentIntersectsJetHitbox(
  jetLat: number,
  jetLng: number,
  jetHeadingDeg: number,
  halfLengthKm: number,
  halfWidthKm: number,
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number
): { hit: boolean; tHit: number } {
  const cosLat = Math.max(0.1, Math.cos((jetLat * Math.PI) / 180));
  const aEast = shortestLngDelta(jetLng, aLng) * 111.32 * cosLat;
  const aNorth = (aLat - jetLat) * 111.32;
  const bEast = shortestLngDelta(jetLng, bLng) * 111.32 * cosLat;
  const bNorth = (bLat - jetLat) * 111.32;

  // Fast AABB reject in world tangent space before trig
  const maxExtent = Math.hypot(halfLengthKm, halfWidthKm);
  if (
    (aEast > maxExtent && bEast > maxExtent) ||
    (aEast < -maxExtent && bEast < -maxExtent) ||
    (aNorth > maxExtent && bNorth > maxExtent) ||
    (aNorth < -maxExtent && bNorth < -maxExtent)
  ) {
    return { hit: false, tHit: 0 };
  }

  // Rotate world (east, north) into jet-local (rightWing X, noseForward Y)
  const hRad = (jetHeadingDeg * Math.PI) / 180;
  const sinH = Math.sin(hRad);
  const cosH = Math.cos(hRad);

  const ax = aEast * cosH - aNorth * sinH;
  const ay = aEast * sinH + aNorth * cosH;
  const bx = bEast * cosH - bNorth * sinH;
  const by = bEast * sinH + bNorth * cosH;

  let tMin = 0;
  let tMax = 1;

  // X slab (wingspan: [-halfWidthKm, +halfWidthKm])
  const dx = bx - ax;
  if (Math.abs(dx) < 1e-9) {
    if (ax < -halfWidthKm || ax > halfWidthKm) {
      return { hit: false, tHit: 0 };
    }
  } else {
    const t1 = (-halfWidthKm - ax) / dx;
    const t2 = (halfWidthKm - ax) / dx;
    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));
    if (tMin > tMax) {
      return { hit: false, tHit: 0 };
    }
  }

  // Y slab (fuselage length: [-halfLengthKm, +halfLengthKm])
  const dy = by - ay;
  if (Math.abs(dy) < 1e-9) {
    if (ay < -halfLengthKm || ay > halfLengthKm) {
      return { hit: false, tHit: 0 };
    }
  } else {
    const t1 = (-halfLengthKm - ay) / dy;
    const t2 = (halfLengthKm - ay) / dy;
    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));
    if (tMin > tMax) {
      return { hit: false, tHit: 0 };
    }
  }

  if (tMax >= tMin && tMax >= 0 && tMin <= 1) {
    return { hit: true, tHit: Math.max(0, Math.min(1, tMin)) };
  }
  return { hit: false, tHit: 0 };
}
