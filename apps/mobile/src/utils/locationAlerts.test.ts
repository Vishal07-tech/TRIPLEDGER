import {
  DEFAULT_SEPARATION_METERS,
  findActiveSos,
  findReunitedMembers,
  findSeparationAlerts,
  formatSosAge,
} from './locationAlerts';

const here = { latitude: 10.79, longitude: 78.7 };

function member(overrides: Partial<Parameters<typeof findSeparationAlerts>[0][number]> = {}) {
  return {
    userId: 'u1',
    fullName: 'Barath',
    isSharing: true,
    latitude: 10.79,
    longitude: 78.7,
    sosAt: null,
    sosNote: null,
    ...overrides,
  };
}

describe('separation alerts', () => {
  it('ignores members within the threshold and the caller', () => {
    const near = member({ userId: 'near', latitude: 10.8005 });
    const self = member({ userId: 'me' });

    expect(findSeparationAlerts([near, self], here, { selfId: 'me' })).toEqual([]);
  });

  it('reports members further than the default two kilometres, furthest first', () => {
    // Roughly 0.05 degrees of latitude is ~5.5 km.
    const far = member({ userId: 'far', fullName: 'Vishal', latitude: 10.84 });
    const mid = member({ userId: 'mid', fullName: 'Arun', latitude: 10.815 });
    const near = member({ userId: 'near', fullName: 'Kiran', latitude: 10.795 });

    const alerts = findSeparationAlerts([near, far, mid], here);

    expect(alerts.map((alert) => alert.userId)).toEqual(['far', 'mid']);
    expect(alerts[0].distance).toBeGreaterThan(DEFAULT_SEPARATION_METERS);
    expect(alerts[0].fullName).toBe('Vishal');
  });

  it('does nothing without a position or for members who stopped sharing', () => {
    const hidden = member({ userId: 'hidden', isSharing: false, latitude: 10.9 });

    expect(findSeparationAlerts([hidden], null)).toEqual([]);
    expect(findSeparationAlerts([hidden], here)).toEqual([]);
  });

  it('respects a custom threshold', () => {
    const alert = member({ latitude: 10.802 }); // ~1.3 km
    expect(findSeparationAlerts([alert], here, { thresholdMeters: 500 })).toHaveLength(1);
    expect(findSeparationAlerts([alert], here, { thresholdMeters: 1500 })).toHaveLength(0);
  });
});

describe('reunion notices', () => {
  const members = [
    member({ userId: 'a', fullName: 'Alice' }),
    member({ userId: 'b', fullName: 'Bob', isSharing: false }),
  ];

  it('announces only members who left the far list and are still sharing', () => {
    expect(findReunitedMembers(['a', 'b'], members, [])).toEqual([{ userId: 'a', fullName: 'Alice' }]);
  });

  it('stays quiet when the member is still far away', () => {
    expect(findReunitedMembers(['a'], members, ['a'])).toEqual([]);
    expect(findReunitedMembers([], members, [])).toEqual([]);
  });
});

describe('active SOS alerts', () => {
  it('finds alerts newest first and can exclude the caller', () => {
    const older = member({ userId: 'a', sosAt: '2026-11-19T09:00:00.000Z' });
    const newer = member({ userId: 'b', sosAt: '2026-11-19T09:30:00.000Z' });
    const plain = member({ userId: 'c' });

    expect(findActiveSos([older, plain, newer]).map((row) => row.userId)).toEqual(['b', 'a']);
    expect(findActiveSos([older, newer], { excludeUserId: 'b' }).map((row) => row.userId)).toEqual(['a']);
  });

  it('formats the age of an alert', () => {
    const now = Date.parse('2026-11-19T10:00:00.000Z');
    expect(formatSosAge('2026-11-19T09:59:30.000Z', now)).toBe('Just now');
    expect(formatSosAge('2026-11-19T09:55:00.000Z', now)).toBe('5 min ago');
    expect(formatSosAge('2026-11-19T08:00:00.000Z', now)).toBe('2 h ago');
    expect(formatSosAge(null, now)).toBe('');
  });
});
