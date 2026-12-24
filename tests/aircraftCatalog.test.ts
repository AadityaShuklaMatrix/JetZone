import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AIRCRAFT_ID,
  DEFAULT_SKIN_ID,
  getAircraftDefinition,
  getAircraftSkinImageUrl,
  isValidAircraftSkin,
  listAircraftDefinitions,
  resolveAircraftSkin,
} from '../src/aircraftCatalog';

describe('Aircraft Catalog (O(1) Airframe & Skin Registry)', () => {
  it('registers F-22 Apex Strike (5 military liveries) and F-99 Interceptor (3 liveries) with valid geometry', () => {
    const catalog = listAircraftDefinitions();
    expect(catalog.map((c) => c.id)).toEqual(['apex-strike', 'interceptor-mk1']);

    const apex = getAircraftDefinition('apex-strike');
    expect(apex.id).toBe(DEFAULT_AIRCRAFT_ID);
    expect(apex.defaultSkinId).toBe(DEFAULT_SKIN_ID);
    expect(Array.from(apex.skins.keys())).toEqual([
      'tactical-blue',
      'arctic-superiority',
      'military-olive',
      'desert-ops',
      'black-ops',
    ]);

    const interceptor = getAircraftDefinition('interceptor-mk1');
    expect(Array.from(interceptor.skins.keys())).toEqual([
      'arctic-cyan',
      'wingman-slate',
      'crimson-bandit',
    ]);

    for (const def of catalog) {
      expect(def.renderSizePx).toBeGreaterThanOrEqual(40);
      expect(def.noseOffsetY).toBeLessThan(-15);
      expect(def.nozzles).toHaveLength(2);
      expect(def.nozzles[0].x).toBeLessThan(0);
      expect(def.nozzles[1].x).toBeCloseTo(-def.nozzles[0].x, 4);
      expect(def.nozzles[0].y).toBeGreaterThan(0);
      expect(def.nozzles[1].y).toBe(def.nozzles[0].y);
    }
  });

  it('backs every static assetUrl skin with a real SVG file in public/assets/aircraft/', () => {
    const publicDir = path.resolve(process.cwd(), 'public');
    for (const def of listAircraftDefinitions()) {
      for (const skin of def.skins.values()) {
        const url = getAircraftSkinImageUrl(skin);
        expect(url.length).toBeGreaterThan(0);
        if (skin.assetUrl) {
          const diskPath = path.join(publicDir, skin.assetUrl.replace(/^\//, ''));
          expect(fs.existsSync(diskPath), `Missing SVG asset: ${diskPath}`).toBe(true);
          const content = fs.readFileSync(diskPath, 'utf-8');
          expect(content.trim().startsWith('<svg ')).toBe(true);
          expect(content.trim().endsWith('</svg>')).toBe(true);
        } else {
          expect(skin.svg).toBeDefined();
          expect(url.startsWith('data:image/svg+xml')).toBe(true);
        }
      }
    }
  });

  it('resolves distinct friendly main, wingman, and enemy skins and rejects cross-airframe or malicious IDs', () => {
    const main = resolveAircraftSkin(undefined, undefined, 'main');
    const wingman = resolveAircraftSkin(undefined, undefined, 'wingman');
    const enemy = resolveAircraftSkin(undefined, undefined, 'enemy');

    expect(main.aircraft.id).toBe(DEFAULT_AIRCRAFT_ID);
    expect(main.skin.id).toBe(DEFAULT_SKIN_ID);
    expect(wingman.skin.id).not.toBe(main.skin.id);
    expect(enemy.skin.id).not.toBe(main.skin.id);

    const fallback = resolveAircraftSkin('__proto__', '<script>alert(1)</script>', 'enemy');
    expect(fallback.aircraft.id).toBe(DEFAULT_AIRCRAFT_ID);
    expect(fallback.skin.id).toBe('black-ops');

    // Cross-airframe mismatches must be strictly rejected
    expect(isValidAircraftSkin('apex-strike', 'tactical-blue')).toBe(true);
    expect(isValidAircraftSkin('apex-strike', 'black-ops')).toBe(true);
    expect(isValidAircraftSkin('interceptor-mk1', 'arctic-cyan')).toBe(true);
    expect(isValidAircraftSkin('apex-strike', 'crimson-bandit')).toBe(false);
    expect(isValidAircraftSkin('interceptor-mk1', 'black-ops')).toBe(false);
    expect(isValidAircraftSkin('fake-jet', 'tactical-blue')).toBe(false);
    expect(isValidAircraftSkin('', '')).toBe(false);
  });
});
