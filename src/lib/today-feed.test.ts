/// <reference types="jest" />
import type { CircleKey } from '@/constants/theme';
import type { Cadence } from '@/data/types';
import { assignCirclesByQuota, type QuotaPerson } from '@/lib/circle-sort';
import { BUILTIN_CIRCLES } from '@/lib/circles';
import { isSignalBlendCandidate, selectReconnectFeed } from '@/lib/rhythm';

/**
 * Regression coverage for "Today shows no contacts after the quota re-sort".
 *
 * The Today feed's eligibility is derived from each person's CIRCLE (via its
 * cadence interval): only real-circle people (interval > 0) — plus high-score
 * Network-blend candidates — surface. When circle assignment doesn't run, every
 * imported person is stranded in the terminal "Network" circle (cadence
 * "Never" → interval 0), so the feed is empty. Running `assignCirclesByQuota`
 * (the single circle-assignment step) is what repopulates it. These tests wire
 * the pure quota sort to the pure feed selector to lock that end to end.
 */

/** Built-in per-circle reach-out interval (days); 0 = "Never". */
const INTERVAL_BY_CIRCLE: Record<string, number> = Object.fromEntries(
  BUILTIN_CIRCLES.map((c) => [c.key, c.cadenceDays]),
);

type FeedPerson = {
  id: string;
  circle: CircleKey;
  cadence: Cadence;
  lastContactDays: number;
  intervalDays: number;
  hasRealContact: boolean;
  score: number;
};

/** Shape a scored person for the feed, deriving the interval from their circle. */
function feedPerson(id: string, circle: CircleKey, score: number): FeedPerson {
  return {
    id,
    circle,
    cadence: 'Monthly',
    // A real, well-overdue anchor so real-circle people are unambiguously eligible.
    lastContactDays: 400,
    intervalDays: INTERVAL_BY_CIRCLE[circle] ?? 0,
    hasRealContact: true,
    score,
  };
}

/** `count` freshly-imported people, all sitting UNSORTED in Network, score desc. */
function networkPopulation(count: number): QuotaPerson[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `p${String(i).padStart(4, '0')}`,
    name: `Person ${i}`,
    score: count - i, // p0 highest
    circleLocked: false,
    circle: 'network' as const,
  }));
}

/** Apply a quota assignment map back onto the population as feed-ready people. */
function withAssignedCircles(pool: QuotaPerson[]): FeedPerson[] {
  const assignments = assignCirclesByQuota(pool);
  return pool.map((p) => feedPerson(p.id, assignments.get(p.id) ?? p.circle, p.score));
}

describe('Today feed regression — circle assignment repopulates the deck', () => {
  it('STILL surfaces a set (fallback) while everyone is stranded unsorted in Network with modest scores', () => {
    // The regression state: import happened, but no circle assignment ran.
    // Everyone is in Network (interval 0) and below the blend threshold. The
    // feed must NOT be empty — the always-surface fallback surfaces the
    // top-ranked people (by score) so Today stays useful until the sort runs.
    const stranded = networkPopulation(30).map((p, i) => feedPerson(p.id, 'network', 30 - i));

    const feed = selectReconnectFeed(stranded);

    expect(feed).toHaveLength(30);
    // Highest score (p0000, score 30) leads the fallback ordering.
    expect(feed[0]!.id).toBe('p0000');
  });

  it('repopulates the feed with REAL circles once the quota sort runs', () => {
    const pool = networkPopulation(30);

    const strandedFeed = selectReconnectFeed(
      pool.map((p) => feedPerson(p.id, 'network', 20)),
    );
    const sortedFeed = selectReconnectFeed(withAssignedCircles(pool));

    // Even stranded, the fallback keeps Today populated (no empty deck)…
    expect(strandedFeed).toHaveLength(30);
    // …and after the sort, all 30 fit within the 10/50/200 quota, land in real
    // circles, and become eligible for Today via their cadence.
    expect(sortedFeed).toHaveLength(30);
    // The highest-ranked person (p0000) leads the needs-attention tier.
    expect(sortedFeed[0]!.id).toBe('p0000');
    // The sorted feed is driven by real circles, not the fallback: nobody sits
    // on a Never cadence anymore.
    expect(sortedFeed.every((p) => p.intervalDays > 0)).toBe(true);
  });

  it('surfaces high-score Network-overflow people via the blend after sorting', () => {
    // 260 people: ranks 1-200 fill the real circles, ranks 201-260 overflow into
    // Network. Give everyone a high score so the overflow clears the blend line.
    const pool = networkPopulation(260).map((p) => ({ ...p, score: 100 }));

    const sorted = withAssignedCircles(pool);
    const networkPeople = sorted.filter((p) => p.circle === 'network');
    const feedIds = new Set(selectReconnectFeed(sorted).map((p) => p.id));

    // The overflow really is in Network, on a "Never" cadence…
    expect(networkPeople.length).toBe(60);
    expect(networkPeople.every((p) => p.intervalDays === 0)).toBe(true);
    // …yet every high-score Network person is blended into the feed.
    for (const p of networkPeople) {
      expect(isSignalBlendCandidate(p)).toBe(true);
      expect(feedIds.has(p.id)).toBe(true);
    }
  });

  it('keeps low-signal Network-overflow people out of the feed (no low-score noise)', () => {
    // 260 people with low scores: the 60 that overflow into Network stay hidden.
    const pool = networkPopulation(260).map((p) => ({ ...p, score: 5 }));

    const sorted = withAssignedCircles(pool);
    const feed = selectReconnectFeed(sorted);
    const networkInFeed = feed.filter((p) => p.circle === 'network');

    // Real-circle people (the top 200) still surface; the low-score overflow does not.
    expect(feed.length).toBe(200);
    expect(networkInFeed).toEqual([]);
  });

  it('(a) yields a populated Today for a < 200-contact book (no Network circle exists)', () => {
    // 120 people all fit inside the 10/50/200 quota → NOBODY lands in Network, so
    // there is no Network circle at all. Today must still be fully populated.
    const pool = networkPopulation(120);

    const sorted = withAssignedCircles(pool);
    const feed = selectReconnectFeed(sorted);

    expect(sorted.some((p) => p.circle === 'network')).toBe(false);
    expect(feed).toHaveLength(120);
    // Highest-ranked (p0000) leads.
    expect(feed[0]!.id).toBe('p0000');
  });

  it('(b) still surfaces top reconnect candidates when everyone was contacted recently', () => {
    // A < 200 book, all sorted into real circles, but everyone reached out to
    // yesterday (well within cadence). Nothing is strictly "due", yet the
    // reconnect feed must still surface them (cadence-satisfied, re-ordered, not
    // filtered) so Today is never empty.
    const pool = networkPopulation(80);
    const assignments = assignCirclesByQuota(pool);
    const recentlyContacted: FeedPerson[] = pool.map((p) => ({
      ...feedPerson(p.id, assignments.get(p.id) ?? p.circle, p.score),
      lastContactDays: 1, // reached out yesterday → comfortably in rhythm
    }));

    const feed = selectReconnectFeed(recentlyContacted);

    expect(feed).toHaveLength(80);
  });
});
