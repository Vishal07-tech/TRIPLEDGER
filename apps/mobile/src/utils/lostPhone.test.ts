import { findLostPhones, formatLastSeen, LOST_PHONE_TTL_MS } from './lostPhone';

const now = Date.parse('2026-11-19T10:00:00.000Z');

function member(overrides: Partial<Parameters<typeof findLostPhones>[0][number]> = {}) {
  return {
    userId: 'u1',
    fullName: 'Barath',
    latitude: 10.79,
    longitude: 78.7,
    lostAt: null,
    lostNote: null,
    lostByUserId: null,
    lastSeenAt: '2026-11-19T09:55:00.000Z',
    ...overrides,
  };
}

describe('lost phone reports', () => {
  it('lists only recent reports, newest first', () => {
    const older = member({ userId: 'a', lostAt: '2026-11-19T08:00:00.000Z' });
    const newer = member({ userId: 'b', lostAt: '2026-11-19T09:30:00.000Z' });
    const plain = member({ userId: 'c' });

    expect(findLostPhones([older, plain, newer], now).map((phone) => phone.userId)).toEqual(['b', 'a']);
  });

  it('expires a report after a day so a stale alert cannot linger', () => {
    const expired = member({ lostAt: new Date(now - LOST_PHONE_TTL_MS - 1000).toISOString() });
    const edge = member({ userId: 'edge', lostAt: new Date(now - LOST_PHONE_TTL_MS + 1000).toISOString() });
    const broken = member({ userId: 'broken', lostAt: 'not-a-date' });

    expect(findLostPhones([expired, broken], now)).toEqual([]);
    expect(findLostPhones([edge], now)).toHaveLength(1);
  });
});

describe('last-seen wording', () => {
  it('describes how old a saved position is', () => {
    expect(formatLastSeen('2026-11-19T09:59:30.000Z', now)).toBe('Just now');
    expect(formatLastSeen('2026-11-19T09:48:00.000Z', now)).toBe('12 min ago');
    expect(formatLastSeen('2026-11-19T06:00:00.000Z', now)).toBe('4 h ago');
    expect(formatLastSeen('2026-11-17T10:00:00.000Z', now)).toBe('More than a day ago');
  });

  it('handles a phone that never shared a position', () => {
    expect(formatLastSeen(null, now)).toBe('No saved position');
    expect(formatLastSeen('nonsense', now)).toBe('No saved position');
  });
});
