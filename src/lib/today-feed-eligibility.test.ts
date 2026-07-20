/// <reference types="jest" />
import type { CircleKey } from '@/constants/theme';
import type { Cadence } from '@/data/types';
import { BUILTIN_CIRCLES } from '@/lib/circles';
import {
  isSignalBlendCandidate,
  selectFeedEligibleIds,
  selectReconnectFeed,
  type FeedEligible,
} from '@/lib/rhythm';

/**
 * Regression coverage for "Today reconnect feed empty for a populated book".
 *
 * `selectFeedEligibleIds` is the pure core of the Today deck's feed wiring: it
 * takes the frozen reconnect ORDER, a live lookup, and the three exclusion sets
 * (today's nudges, session-actioned, already-reached-today baseline) and returns
 * the ids to actually show. Its contract: the feed must never sit empty while
 * eligible people exist. These tests reproduce the real user profile — populated
 * Close/Friends/Acquaintances plus a large low-signal Network overflow — and the
 * two ways the old inline filter could (and did) drain it to empty.
 */

const INTERVAL_BY_CIRCLE: Record<string, number> = Object.fromEntries(
  BUILTIN_CIRCLES.map((c) => [c.key, c.cadenceDays]),
);

type Person = FeedEligible & { id: string; hasRealContact: boolean };

function person(
  id: string,
  circle: CircleKey,
  score: number,
  lastContactDays: number,
  hasRealContact: boolean,
): Person {
  return {
    id,
    circle,
    cadence: 'Monthly' as Cadence,
    lastContactDays,
    intervalDays: INTERVAL_BY_CIRCLE[circle] ?? 0,
    hasRealContact,
    score,
  };
}

/** Build the frozen order + live lookup the deck would hold for a population. */
function wire(people: Person[]) {
  const order = selectReconnectFeed(people).map((p) => p.id);
  const liveById = new Map(people.map((p) => [p.id, p]));
  return { order, liveById };
}

const NONE: ReadonlySet<string> = new Set();

/** ~100 people across real circles, plus `net` low-signal Network overflow. */
function populatedBook(net: number, opts?: { realContactedToday?: boolean }): Person[] {
  const people: Person[] = [];
  let i = 0;
  const real: [CircleKey, number][] = [
    ['close', 20],
    ['friends', 30],
    ['acquaintances', 50],
  ];
  for (const [circle, n] of real) {
    for (let k = 0; k < n; k++) {
      people.push(
        person(
          `r${i++}`,
          circle,
          100 - k,
          opts?.realContactedToday ? 0 : 5 + (k % 30),
          true,
        ),
      );
    }
  }
  // Network overflow: LOW scores (the lowest-ranked people), on "Never" cadence.
  for (let k = 0; k < net; k++) {
    people.push(person(`n${k}`, 'network', k % 30, 500, false));
  }
  return people;
}

describe('selectFeedEligibleIds — feed never empty for a populated book', () => {
  it('surfaces the real-circle people for a populated book + 3000 low-signal Network', () => {
    const { order, liveById } = wire(populatedBook(3000));

    const feed = selectFeedEligibleIds(order, liveById, NONE, NONE, NONE);

    // The 100 real-circle people (interval > 0) surface; the 3000 low-score
    // Network overflow is correctly withheld (not blend candidates).
    expect(feed).toHaveLength(100);
    expect(feed.some((id) => id.startsWith('r'))).toBe(true);
    expect(feed.some((id) => id.startsWith('n'))).toBe(false);
  });

  it('blends high-score Network overflow people into a populated book', () => {
    const people = populatedBook(0);
    // 60 high-score people that overflow into Network (score >= blend threshold).
    for (let k = 0; k < 60; k++) people.push(person(`h${k}`, 'network', 80, 500, false));
    const { order, liveById } = wire(people);

    const feed = selectFeedEligibleIds(order, liveById, NONE, NONE, NONE);
    const feedSet = new Set(feed);

    for (let k = 0; k < 60; k++) {
      expect(isSignalBlendCandidate(people.find((p) => p.id === `h${k}`)!)).toBe(true);
      expect(feedSet.has(`h${k}`)).toBe(true);
    }
    // 100 real-circle + 60 blended Network overflow.
    expect(feed).toHaveLength(160);
  });

  it('BASELINE-RELAX: still surfaces the feed when every real-circle person was reached today', () => {
    // The diligent-user trap: all real-circle people contacted TODAY (baseline),
    // atop a low-signal Network overflow. The old inline filter subtracted the
    // baseline and returned [] — an empty deck. The relax must keep it populated.
    const people = populatedBook(3000, { realContactedToday: true });
    const { order, liveById } = wire(people);
    const baseline = new Set(people.filter((p) => p.id.startsWith('r')).map((p) => p.id));

    const strictWouldBeEmpty = order
      .filter((id) => !baseline.has(id))
      .filter((id) => {
        const p = liveById.get(id)!;
        return (p.intervalDays ?? 0) > 0 || isSignalBlendCandidate(p);
      });
    expect(strictWouldBeEmpty).toHaveLength(0); // reproduce the empty condition

    const feed = selectFeedEligibleIds(order, liveById, NONE, NONE, baseline);

    // …yet the relaxed feed brings the real-circle people back rather than empty.
    expect(feed).toHaveLength(100);
  });

  it('applies the baseline normally when it does NOT empty the feed', () => {
    const people = populatedBook(0);
    const { order, liveById } = wire(people);
    // Only the first 10 real-circle people were reached today.
    const baseline = new Set(order.slice(0, 10));

    const feed = selectFeedEligibleIds(order, liveById, NONE, NONE, baseline);

    expect(feed).toHaveLength(90);
    for (const id of baseline) expect(feed).not.toContain(id);
  });

  it('always excludes today\u2019s nudges and session-actioned (never relaxed)', () => {
    const people = populatedBook(0);
    const { order, liveById } = wire(people);
    const daily = new Set(order.slice(0, 3));
    const actioned = new Set(order.slice(3, 5));

    const feed = selectFeedEligibleIds(order, liveById, daily, actioned, NONE);

    expect(feed).toHaveLength(95);
    for (const id of daily) expect(feed).not.toContain(id);
    for (const id of actioned) expect(feed).not.toContain(id);
  });

  it('STRANDED-FALLBACK: trusts the whole order when nobody clears the cadence/blend bar', () => {
    // Everyone stranded in Network on "Never" cadence with low scores — the
    // selector's always-surface fallback returns them all as the order, and the
    // eligibility filter must trust it wholesale instead of re-emptying.
    const stranded = Array.from({ length: 30 }, (_, k) =>
      person(`s${k}`, 'network', k % 20, 500, false),
    );
    const { order, liveById } = wire(stranded);
    expect(order).toHaveLength(30); // fallback surfaced everyone

    const feed = selectFeedEligibleIds(order, liveById, NONE, NONE, NONE);

    expect(feed).toHaveLength(30);
  });

  it('returns empty only when the frozen order is empty', () => {
    const feed = selectFeedEligibleIds([], new Map(), NONE, NONE, NONE);

    expect(feed).toEqual([]);
  });
});
