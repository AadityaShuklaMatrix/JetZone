import { describe, it, expect } from 'vitest';
import {
  latLngToSquareId,
  getSquareBounds,
  distanceKm,
  moveLatLngKm,
  bearingRad,
  findNearestFreeSquare,
  normalizeAngleRad,
  normalizeLng,
  localOffsetKm,
} from '../../shared/grid';

describe('5km Earth Grid', () => {
  it('maps coordinates across latitudes to ~5km x 5km physical squares', () => {
    for (const lat of [0, 28.6139, 51.5074]) {
      const id = latLngToSquareId({ lat, lng: 77.209 });
      const b = getSquareBounds(id);
      const heightKm = distanceKm(
        { lat: b.minLat, lng: b.center.lng },
        { lat: b.maxLat, lng: b.center.lng }
      );
      const widthKm = distanceKm(
        { lat: b.center.lat, lng: b.minLng },
        { lat: b.center.lat, lng: b.maxLng }
      );
      expect(heightKm).toBeCloseTo(5.0, 1);
      expect(widthKm).toBeGreaterThan(4.8);
      expect(widthKm).toBeLessThan(5.2);
    }
  });

  it('wraps cleanly across the ±180 anti-meridian without giant distances', () => {
    const a = { lat: 10, lng: 179.98 };
    const moved = moveLatLngKm(a, 5.0, 0); // 5 km East crosses +180 -> -179.97
    expect(moved.lng).toBeLessThan(-179.9);
    expect(distanceKm(a, moved)).toBeCloseTo(5.0, 1);
    expect(bearingRad(a, moved)).toBeCloseTo(Math.PI / 2, 2); // East = +π/2
  });

  it('wraps longitudes into [-180, 180) and angles into (-π, π]', () => {
    expect(normalizeLng(181)).toBeCloseTo(-179, 6);
    expect(normalizeLng(-181)).toBeCloseTo(179, 6);
    expect(normalizeLng(180)).toBeCloseTo(-180, 6);
    expect(normalizeAngleRad(Math.PI * 1.5)).toBeCloseTo(-Math.PI / 2, 6);
    expect(normalizeAngleRad(-Math.PI * 1.5)).toBeCloseTo(Math.PI / 2, 6);
    expect(localOffsetKm({ lat: 0, lng: 179.99 }, { lat: 0, lng: -179.99 }).eastKm).toBeGreaterThan(0);
  });

  it('finds an adjacent free square when the GPS square is already claimed', () => {
    const origin = { lat: 37.7749, lng: -122.4194 };
    const taken = new Set([latLngToSquareId(origin)]);
    const assigned = findNearestFreeSquare(origin, id => taken.has(id));
    expect(assigned).not.toBe(latLngToSquareId(origin));
    expect(distanceKm(origin, getSquareBounds(assigned).center)).toBeLessThan(8.5);
  });

  it('also wraps ring search across the anti-meridian column seam', () => {
    const origin = { lat: 10, lng: 179.999 };
    const originId = latLngToSquareId(origin);
    const taken = new Set([originId]);
    const assigned = findNearestFreeSquare(origin, id => taken.has(id));
    expect(assigned).not.toBe(originId);
    expect(distanceKm(origin, getSquareBounds(assigned).center)).toBeLessThan(8.5);
  });
});
