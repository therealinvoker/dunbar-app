/// <reference types="jest" />
import type { CircleKey } from '@/constants/theme';

import {
  assignCirclesByQuota,
  CIRCLE_QUOTA,
  type QuotaPerson,
  shouldRunCircleRescue,
} from './circle-sort';

/** Build `count` unlocked network people with descending scores (p0 highest). */
function makePeople(count: number): QuotaPerson[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `p${String(i).padStart(4, '0')}`,
    name: `Person ${i}`,
    score: count - i,
    circleLocked: false,
    circle: 'network' as const,
  }));
}

describe('assignCirclesByQuota', () => {
  it('should apply the cumulative 10/50/200 caps by rank', () => {
    const people = makePeople(260);

    const result = assignCirclesByQuota(people);

    const circleAtRank = (rank: number) => result.get(`p${String(rank - 1).padStart(4, '0')}`);

    expect(circleAtRank(1)).toBe('close');
    expect(circleAtRank(10)).toBe('close');
    expect(circleAtRank(11)).toBe('friends');
    expect(circleAtRank(50)).toBe('friends');
    expect(circleAtRank(51)).toBe('acquaintances');
    expect(circleAtRank(200)).toBe('acquaintances');
    expect(circleAtRank(201)).toBe('network');
    expect(circleAtRank(260)).toBe('network');
  });

  it('should count each layer exactly to its cumulative cap', () => {
    const people = makePeople(300);

    const result = assignCirclesByQuota(people);
    const counts = [...result.values()].reduce<Record<string, number>>((acc, c) => {
      acc[c] = (acc[c] ?? 0) + 1;
      return acc;
    }, {});

    expect(counts.close).toBe(10);
    expect(counts.friends).toBe(40);
    expect(counts.acquaintances).toBe(150);
    expect(counts.network).toBe(100);
  });

  it('should exclude locked people from the pool, never move them, and not let them consume a slot', () => {
    // 10 unlocked below a locked person; without the locked exclusion the 11th
    // unlocked would fall to Friends. With it, all 10 unlocked stay in Close.
    const locked: QuotaPerson = {
      id: 'locked',
      name: 'Locked Larry',
      score: 1000,
      circleLocked: true,
      circle: 'acquaintances',
    };
    const unlocked = makePeople(10);

    const result = assignCirclesByQuota([locked, ...unlocked]);

    expect(result.has('locked')).toBe(false);
    for (let i = 0; i < 10; i++) {
      expect(result.get(`p${String(i).padStart(4, '0')}`)).toBe('close');
    }
  });

  it('should exclude reserved circles (inner + new) from the pool and never reassign them', () => {
    const inner: QuotaPerson = { id: 'inner1', name: 'A', score: 999, circleLocked: false, circle: 'inner' };
    const intake: QuotaPerson = { id: 'new1', name: 'B', score: 998, circleLocked: false, circle: 'new' };
    const unlocked = makePeople(3);

    const result = assignCirclesByQuota([inner, intake, ...unlocked], { close: 1, friends: 2, acquaintances: 3 });

    expect(result.has('inner1')).toBe(false);
    expect(result.has('new1')).toBe(false);
    // The three unlocked people fill the ranked layers on top of the reserved.
    expect(result.get('p0000')).toBe('close');
    expect(result.get('p0001')).toBe('friends');
    expect(result.get('p0002')).toBe('acquaintances');
  });

  it('should demote a previously-close person who now ranks below the Close cap', () => {
    // Someone currently in Close but ranked 25th on score must drop to Friends.
    const people = makePeople(30).map((p, i) => (i === 24 ? { ...p, circle: 'close' as const } : p));

    const result = assignCirclesByQuota(people);

    expect(result.get('p0024')).toBe('friends');
  });

  it('should break score ties deterministically by name then id', () => {
    const tied: QuotaPerson[] = [
      { id: 'z', name: 'Zed', score: 10, circleLocked: false, circle: 'network' },
      { id: 'a', name: 'Amy', score: 10, circleLocked: false, circle: 'network' },
      { id: 'm', name: 'Amy', score: 10, circleLocked: false, circle: 'network' },
    ];

    const result = assignCirclesByQuota(tied, { close: 1, friends: 2, acquaintances: 3 });

    // Amy(a) < Amy(m) by id, both before Zed by name.
    expect(result.get('a')).toBe('close');
    expect(result.get('m')).toBe('friends');
    expect(result.get('z')).toBe('acquaintances');
  });

  it('should give Network the entire remainder when the pool exceeds every cap', () => {
    const people = makePeople(500);

    const result = assignCirclesByQuota(people);
    const networkCount = [...result.values()].filter((c) => c === 'network').length;

    expect(networkCount).toBe(500 - CIRCLE_QUOTA.acquaintances);
  });

  it('should return an empty map when there are no eligible people', () => {
    const result = assignCirclesByQuota([]);

    expect(result.size).toBe(0);
  });
});

describe('shouldRunCircleRescue', () => {
  it('should NOT run when there is nobody in the quota pool', () => {
    expect(shouldRunCircleRescue(false, [])).toBe(false);
    expect(shouldRunCircleRescue(true, [])).toBe(false);
  });

  it('should run when the quota sort has never run and people exist (the original one-time rescue)', () => {
    const result = shouldRunCircleRescue(false, ['network', 'network']);

    expect(result).toBe(true);
  });

  it('should run even when the flag is ALREADY set but everyone is stranded in Network (bad state)', () => {
    // The core fix: a prematurely-set flag must not block repair of a stranded
    // install where nobody was placed into a real ring.
    const result = shouldRunCircleRescue(true, ['network', 'network', 'network']);

    expect(result).toBe(true);
  });

  it('should NOT run on a healthy sorted install with people in real rings (no re-shuffle)', () => {
    const result = shouldRunCircleRescue(true, ['close', 'friends', 'network', 'acquaintances']);

    expect(result).toBe(false);
  });

  it('should NOT re-run when the flag is set and even a single person sits in a real ring', () => {
    const result = shouldRunCircleRescue(true, ['network', 'network', 'close']);

    expect(result).toBe(false);
  });

  it('should honor a custom terminal key', () => {
    expect(shouldRunCircleRescue(true, ['zzz', 'zzz'] as CircleKey[], 'zzz' as CircleKey)).toBe(true);
  });
});
