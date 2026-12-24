import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AIRCRAFT_ID,
  DEFAULT_SKIN_ID,
  getAircraftDefinition,
  isValidAircraftSkin,
  listAircraftDefinitions,
  resolveAircraftSkin,
} from '../src/aircraftCatalog';

describe('Aircraft Catalog (O(1) Airframe & Skin Registry)', () => {
  it('returns the default interceptor airframe with twin symmetric nozzles and valid nose offset', () => {
    const def = getAircraftDefinition();
    expect(def.id).toBe(DEFAULT_AIRCRAFT_ID);
    expect(def.renderSizePx).toBeGreaterThanOrEqual(40);
    expect(def.noseOffsetY).toBeLessThan(-15);
    expect(def.nozzles).toHaveLength(2);
    expect(def.nozzles[0].x).toBeLessThan(0);
    expect(def.nozzles[1].x).toBeCloseTo(-def.nozzles[0].x, 4);
    expect(def.nozzles[0].y).toBeGreaterThan(0);
    expect(def.nozzles[1].y).toBe(def.nozzles[0].y);
  });

  it('resolves distinct friendly main, wingman, and enemy skins with valid SVG markup', () => {
    const main = resolveAircraftSkin(undefined, undefined, 'main');
    const wingman = resolveAircraftSkin(undefined, undefined, 'wingman');
    const enemy = resolveAircraftSkin(undefined, undefined, 'enemy');

    expect(main.skin.id).toBe(DEFAULT_SKIN_ID);
    expect(wingman.skin.id).not.toBe(main.skin.id);
    expect(enemy.skin.id).not.toBe(main.skin.id);
    expect(enemy.skin.id).not.toBe(wingman.skin.id);

    for (const resolved of [main, wingman, enemy]) {
      expect(resolved.skin.svg.startsWith('<svg ')).toBe(true);
      expect(resolved.skin.svg.endsWith('</svg>')).toBe(true);
      expect(resolved.skin.svg).toContain('viewBox="0 0 128 128"');
    }

    // Main friendly skin must preserve the exact cyan wing markings from the custom SVG
    expect(main.skin.svg).toContain('#35b9d5');
    // Enemy skin must use crimson accents for immediate dogfight readability
    expect(enemy.skin.svg).toContain('#ef4444');
  });

  it('falls back safely to default airframe and role skin on unknown or malicious IDs', () => {
    const fallback = resolveAircraftSkin('__proto__', '<script>alert(1)</script>', 'enemy');
    expect(fallback.aircraft.id).toBe(DEFAULT_AIRCRAFT_ID);
    expect(fallback.skin.id).toBe('crimson-bandit');

    expect(isValidAircraftSkin(DEFAULT_AIRCRAFT_ID, DEFAULT_SKIN_ID)).toBe(true);
    expect(isValidAircraftSkin(DEFAULT_AIRCRAFT_ID, 'nonexistent-skin')).toBe(false);
    expect(isValidAircraftSkin('fake-jet', DEFAULT_SKIN_ID)).toBe(false);
    expect(listAircraftDefinitions().length).toBeGreaterThanOrEqual(1);
  });
});
