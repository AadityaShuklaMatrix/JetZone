import { describe, it, expect } from 'vitest';
import { GameDatabase } from '../../server/db';
import { authenticateOrRegister } from '../../server/auth';

describe('SQLite Persistence & Callsign/PIN Auth', () => {
  it('normalizes callsigns case-insensitively and blocks hijacking a PIN-protected account', () => {
    const db = new GameDatabase(':memory:');
    const claimed = new Set<string>();
    const r1 = authenticateOrRegister(
      db,
      { callsign: '  Maverick ', pin: '4321', gps: { lat: 19.076, lng: 72.8777 } },
      id => claimed.has(id),
      (_p, sq) => claimed.add(sq)
    );
    expect(r1.ok).toBe(true);

    const hijack = authenticateOrRegister(
      db,
      { callsign: 'maverick', pin: '0000', gps: { lat: 19.076, lng: 72.8777 } },
      id => claimed.has(id),
      () => {}
    );
    expect(hijack).toEqual({ ok: false, error: 'Incorrect PIN/password for this callsign.' });

    const validRelogin = authenticateOrRegister(
      db,
      { callsign: 'MAVERICK', pin: '4321' },
      id => claimed.has(id),
      () => {}
    );
    expect(validRelogin.ok && validRelogin.isNew === false).toBe(true);
    db.close();
  });

  it('rejects empty or invalid callsigns', () => {
    const db = new GameDatabase(':memory:');
    const bad1 = authenticateOrRegister(
      db,
      { callsign: '  ab  ' },
      () => false,
      () => {}
    );
    expect(bad1.ok).toBe(false);

    const bad2 = authenticateOrRegister(
      db,
      { callsign: 'bad callsign!' },
      () => false,
      () => {}
    );
    expect(bad2.ok).toBe(false);
    db.close();
  });

  it('assigns adjacent distinct 5km squares when two players register at the exact same GPS point', () => {
    const db = new GameDatabase(':memory:');
    const claimed = new Set<string>();
    const assigned: string[] = [];
    for (const name of ['Alpha', 'Bravo']) {
      const res = authenticateOrRegister(
        db,
        { callsign: name, gps: { lat: 12.9716, lng: 77.5946 } },
        id => claimed.has(id),
        (_p, sq) => {
          claimed.add(sq);
          assigned.push(sq);
        }
      );
      expect(res.ok).toBe(true);
    }
    expect(assigned).toHaveLength(2);
    expect(assigned[0]).not.toBe(assigned[1]);
    db.close();
  });

  it('re-authenticates using saved session token without re-entering PIN', () => {
    const db = new GameDatabase(':memory:');
    const claimed = new Set<string>();
    const r1 = authenticateOrRegister(
      db,
      { callsign: 'TokenPilot', pin: '9999', fallbackRegionIndex: 2 },
      id => claimed.has(id),
      (_p, sq) => claimed.add(sq)
    );
    if (!r1.ok) throw new Error(r1.error);

    const r2 = authenticateOrRegister(
      db,
      { token: r1.player.token },
      id => claimed.has(id),
      () => {}
    );
    expect(r2.ok && r2.player.id === r1.player.id && r2.isNew === false).toBe(true);
    db.close();
  });
});
