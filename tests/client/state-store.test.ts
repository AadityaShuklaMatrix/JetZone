import { describe, it, expect } from 'vitest';
import { ClientStateStore } from '../../client/net';

describe('ClientStateStore radar diffs & clock offset', () => {
  it('applies clock offset samples and tracks Comms 3s arming countdown', () => {
    const store = new ClientStateStore();
    // RTT=40ms -> serverNow at t=1020 was 5120 -> offset = +4100ms
    store.updateClockSample(1000, 1040, 5120);
    expect(store.getServerNow(2000)).toBeCloseTo(6100, 0);

    store.applyServerEvent(
      {
        type: 'COMMS_CLOSED',
        partnerCallsign: 'Vortex',
        weaponsUnlockedAtMs: 9100,
      },
      6100
    );
    expect(store.isWeaponsLocked(7500)).toBe(true);
    expect(store.isWeaponsLocked(9200)).toBe(false);
  });

  it('tracks RADAR_ENTER and RADAR_EXIT for jets and squares', () => {
    const store = new ClientStateStore();
    store.applyServerEvent(
      {
        type: 'RADAR_ENTER',
        square: { id: '2000:1000', ownerId: 'u2', ownerCallsign: 'Bandit' },
      },
      1000
    );
    expect(store.squares.has('2000:1000')).toBe(true);

    store.applyServerEvent({ type: 'RADAR_EXIT', squareId: '2000:1000' }, 1100);
    expect(store.squares.has('2000:1000')).toBe(false);
  });
});
