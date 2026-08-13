/// <reference types="jest" />
import {
  APPROACHING_THRESHOLD,
  displayProgress,
  driftingCount,
  isCadenceSatisfied,
  isDrifting,
  isOverdue,
  isPersonOverdue,
  isSignalBlendCandidate,
  NUDGE_THRESHOLD,
  rhythmProgress,
  rhythmProgressBase,
  selectDailyNudgeTargets,
  selectDrifting,
  selectNudges,
  selectReconnectFeed,
  SIGNAL_BLEND_MIN_SCORE,
} from './rhythm';

// A drifting person is due (>= 0.85 progress) or overdue (>= 1). With an
// explicit 10-day interval: 9 days ⇒ 0.9 (due), 12 days ⇒ 1.2 (overdue), and
// 3 days ⇒ 0.3 (comfortably in rhythm).
const overdueInner = {
  id: 'overdue-inner',
  circle: 'inner' as const,
  cadence: 'Weekly' as const,
  lastContactDays: 12,
  intervalDays: 10,
};
const dueClose = {
  id: 'due-close',
  circle: 'close' as const,
  cadence: 'Monthly' as const,
  lastContactDays: 9,
  intervalDays: 10,
};
const inRhythm = {
  id: 'in-rhythm',
  circle: 'inner' as const,
  cadence: 'Weekly' as const,
  lastContactDays: 3,
  intervalDays: 10,
};

describe('isPersonOverdue', () => {
  it('should be true when last contact is past the circle cadence interval', () => {
    const result = isPersonOverdue({
      circle: 'inner',
      cadence: 'Weekly',
      lastContactDays: 12,
      intervalDays: 10,
    });

    expect(result).toBe(true);
  });

  it('should be false when comfortably within the circle cadence interval', () => {
    const result = isPersonOverdue({
      circle: 'inner',
      cadence: 'Weekly',
      lastContactDays: 3,
      intervalDays: 10,
    });

    expect(result).toBe(false);
  });

  it('should never be overdue on a "Never" cadence (interval <= 0)', () => {
    const result = isPersonOverdue({
      circle: 'network',
      cadence: 'Monthly',
      lastContactDays: 9_999,
      intervalDays: 0,
    });

    expect(result).toBe(false);
  });

  // Never-contacted people are anchored at their add date (lastContactAt ≈
  // createdAt), so `lastContactDays` reads "days since added". The overdue rule
  // is therefore "added longer ago than the cadence".
  it('should NOT be overdue for a never-contacted person added less than the cadence ago', () => {
    const result = isPersonOverdue({
      circle: 'friends',
      cadence: 'Quarterly',
      lastContactDays: 26,
      intervalDays: 90,
    });

    expect(result).toBe(false);
  });

  it('should be overdue for a never-contacted person added longer than the cadence ago', () => {
    const result = isPersonOverdue({
      circle: 'friends',
      cadence: 'Quarterly',
      lastContactDays: 120,
      intervalDays: 90,
    });

    expect(result).toBe(true);
  });
});

describe('isOverdue', () => {
  it('should be true once whole days since the anchor reach the interval', () => {
    const atThreshold = isOverdue({ circle: 'close', cadence: 'Monthly', lastContactDays: 30, intervalDays: 30 });
    const past = isOverdue({ circle: 'close', cadence: 'Monthly', lastContactDays: 45, intervalDays: 30 });

    expect(atThreshold).toBe(true);
    expect(past).toBe(true);
  });

  it('should be false while still within the interval', () => {
    const result = isOverdue({ circle: 'close', cadence: 'Monthly', lastContactDays: 12, intervalDays: 30 });

    expect(result).toBe(false);
  });

  // Regression: the deterministic nudge-stagger `phase` must NOT flip overdue.
  // Before the fix, `rhythmProgress` added `phase` (an id-hash in [0,1)), so a
  // 26-days-added person on a 90-day circle (0.29 progress) with a high phase
  // crossed 1.0 and falsely tinted overdue — while an identical person with a
  // low phase did not. Overdue is now phase-free, so both agree.
  it('should ignore the nudge-stagger phase (same elapsed data ⇒ same result)', () => {
    const base = { circle: 'friends' as const, cadence: 'Quarterly' as const, lastContactDays: 26, intervalDays: 90 };

    const withHighPhase = isOverdue({ ...base, phase: 0.95 });
    const withLowPhase = isOverdue({ ...base, phase: 0.05 });

    expect(withHighPhase).toBe(false);
    expect(withLowPhase).toBe(false);
  });

  it('should never be overdue on a "Never" cadence even with a large phase', () => {
    const result = isOverdue({
      circle: 'network',
      cadence: 'Monthly',
      lastContactDays: 9_999,
      intervalDays: 0,
      phase: 0.99,
    });

    expect(result).toBe(false);
  });
});

describe('isDrifting', () => {
  it('should be true for an overdue relationship', () => {
    const result = isDrifting(overdueInner);

    expect(result).toBe(true);
  });

  it('should be true for a relationship that is due but not yet overdue', () => {
    const result = isDrifting(dueClose);

    expect(result).toBe(true);
  });

  it('should be false for a relationship comfortably in rhythm', () => {
    const result = isDrifting(inRhythm);

    expect(result).toBe(false);
  });
});

describe('selectDrifting', () => {
  it('should return only the due-or-overdue people', () => {
    const result = selectDrifting([overdueInner, dueClose, inRhythm]);

    expect(result.map((p) => p.id)).toEqual(['overdue-inner', 'due-close']);
  });

  it('should order closer circles first, then most overdue', () => {
    const overdueFriends = { ...overdueInner, id: 'overdue-friends', circle: 'friends' as const };
    const result = selectDrifting([overdueFriends, dueClose, overdueInner]);

    expect(result.map((p) => p.id)).toEqual(['overdue-inner', 'due-close', 'overdue-friends']);
  });

  it('should agree with driftingCount for the same input', () => {
    const people = [overdueInner, dueClose, inRhythm];

    const listLength = selectDrifting(people).length;
    const count = driftingCount(people);

    expect(listLength).toBe(count);
  });

  it('should return an empty list when no one is drifting', () => {
    const result = selectDrifting([inRhythm]);

    expect(result).toEqual([]);
  });
});

describe('selectNudges', () => {
  const dueFriends = {
    id: 'due-friends',
    circle: 'friends' as const,
    cadence: 'Monthly' as const,
    lastContactDays: 10,
    intervalDays: 10,
  };

  it('should diversify across circles when due people span inner+close+friends', () => {
    // Without diversity, three inners would monopolize; with it, each circle
    // contributes one pick when limit=3.
    const anotherInner = { ...overdueInner, id: 'another-inner', lastContactDays: 11 };
    const thirdInner = { ...overdueInner, id: 'third-inner', lastContactDays: 10 };
    const people = [overdueInner, anotherInner, thirdInner, dueClose, dueFriends];

    const nudges = selectNudges(people, 3);
    const circles = new Set(nudges.map((p) => p.circle));

    expect(nudges).toHaveLength(3);
    expect(circles.size).toBeGreaterThan(1);
    expect(circles).toEqual(new Set(['inner', 'close', 'friends']));
  });

  it('should still return three inners when only inners are overdue', () => {
    const innerA = { ...overdueInner, id: 'inner-a', lastContactDays: 15 };
    const innerB = { ...overdueInner, id: 'inner-b', lastContactDays: 12 };
    const innerC = { ...overdueInner, id: 'inner-c', lastContactDays: 10 };

    const nudges = selectNudges([innerA, innerB, innerC], 3);

    expect(nudges.map((p) => p.id)).toEqual(['inner-a', 'inner-b', 'inner-c']);
  });

  it('should rotate same-circle near-ties when dayKey changes', () => {
    // Progress 1.2 vs 1.15 → |Δ| = 0.05 < 0.1 near-tie epsilon.
    const alice = { ...overdueInner, id: 'alice', lastContactDays: 12 };
    const bob = { ...overdueInner, id: 'bob', lastContactDays: 11.5 };

    // Mon → bob wins the salted hash; Thu → alice (verified against FNV).
    const dayOne = selectNudges([alice, bob], 1, { dayKey: 'Mon Jul 06 2026' });
    const dayTwo = selectNudges([alice, bob], 1, { dayKey: 'Thu Jul 09 2026' });

    expect(dayOne).toHaveLength(1);
    expect(dayTwo).toHaveLength(1);
    expect(dayOne[0]!.id).toBe('bob');
    expect(dayTwo[0]!.id).toBe('alice');
  });

  it('should exclude Never-interval people (progress 0)', () => {
    const never = { ...overdueInner, id: 'never', intervalDays: 0, lastContactDays: 100 };

    const nudges = selectNudges([never, dueClose], 3);

    expect(nudges.map((p) => p.id)).toEqual(['due-close']);
  });

  it('should fill remaining slots by urgency after the diversity pass', () => {
    // Only two circles due → diversity takes one each; fill adds the second
    // overdue inner so limit=3 is still met.
    const secondInner = { ...overdueInner, id: 'second-inner', lastContactDays: 11 };
    const people = [overdueInner, secondInner, dueClose];

    const nudges = selectNudges(people, 3);

    expect(nudges).toHaveLength(3);
    expect(nudges.map((p) => p.circle).filter((c) => c === 'inner')).toHaveLength(2);
    expect(nudges.some((p) => p.circle === 'close')).toBe(true);
  });
});

// Feed fixtures share a 10-day interval so progress reads directly as
// lastContactDays/10: 1d ⇒ 0.1 (in rhythm), 4d ⇒ 0.4 (in rhythm), 6d ⇒ 0.6
// (approaching / due-soon), 15d ⇒ 1.5 (overdue).
const overdueReal = {
  id: 'overdue-real',
  circle: 'inner' as const,
  cadence: 'Weekly' as const,
  lastContactDays: 15,
  intervalDays: 10,
  hasRealContact: true,
};
const dueSoonReal = {
  id: 'due-soon-real',
  circle: 'inner' as const,
  cadence: 'Weekly' as const,
  lastContactDays: 6,
  intervalDays: 10,
  hasRealContact: true,
};
const contactedYesterday = {
  id: 'contacted-yesterday',
  circle: 'inner' as const,
  cadence: 'Weekly' as const,
  lastContactDays: 1,
  intervalDays: 10,
  hasRealContact: true,
};
const neverContacted = {
  id: 'never-contacted',
  circle: 'inner' as const,
  cadence: 'Weekly' as const,
  lastContactDays: 2,
  intervalDays: 10,
  hasRealContact: false,
};

describe('isCadenceSatisfied', () => {
  it('should be true for a recently contacted person comfortably in rhythm', () => {
    const result = isCadenceSatisfied(contactedYesterday);

    expect(result).toBe(true);
  });

  it('should be false for a person coming due soon even with a real contact', () => {
    const result = isCadenceSatisfied(dueSoonReal);

    expect(result).toBe(false);
  });

  it('should be false for an overdue person', () => {
    const result = isCadenceSatisfied(overdueReal);

    expect(result).toBe(false);
  });

  it('should be false for a never-contacted-yet person regardless of progress', () => {
    const result = isCadenceSatisfied(neverContacted);

    expect(result).toBe(false);
  });
});

describe('selectReconnectFeed', () => {
  it('should sink cadence-satisfied friends below everyone needing attention', () => {
    const result = selectReconnectFeed([
      contactedYesterday,
      overdueReal,
      neverContacted,
      dueSoonReal,
    ]);

    expect(result.map((p) => p.id)).toEqual([
      'overdue-real', // most overdue leads the needs-attention tier
      'due-soon-real', // coming due soon, still up front
      'never-contacted', // never reached yet, up front despite low progress
      'contacted-yesterday', // recently satisfied → sinks to the very end
    ]);
  });

  it('should order the satisfied tier closest-to-due before just-contacted', () => {
    const contactedFourDaysAgo = { ...contactedYesterday, id: 'four-days', lastContactDays: 4 };
    const result = selectReconnectFeed([contactedYesterday, contactedFourDaysAgo]);

    expect(result.map((p) => p.id)).toEqual(['four-days', 'contacted-yesterday']);
  });

  it('should still include a fully satisfied friend (re-order only, never filter)', () => {
    const result = selectReconnectFeed([contactedYesterday]);

    expect(result.map((p) => p.id)).toEqual(['contacted-yesterday']);
  });

  it('should omit people on a Never rhythm (interval <= 0)', () => {
    const never = { ...contactedYesterday, id: 'never-rhythm', intervalDays: 0 };
    const result = selectReconnectFeed([overdueReal, never]);

    expect(result.map((p) => p.id)).toEqual(['overdue-real']);
  });

  it('should always surface a set (top-ranked by score) when nobody clears the cadence/blend bar', () => {
    // The stranded-install regression: EVERYONE is on a "Never" cadence with a
    // modest score (below the blend line), so the normal tiers select nobody.
    // The fallback must still surface people — ordered by score — so Today isn't
    // empty while contacts exist.
    const stranded = [
      { id: 'lo', circle: 'network' as const, cadence: 'Yearly' as const, lastContactDays: 30, intervalDays: 0, hasRealContact: true, score: 5 },
      { id: 'hi', circle: 'network' as const, cadence: 'Yearly' as const, lastContactDays: 30, intervalDays: 0, hasRealContact: true, score: 25 },
      { id: 'mid', circle: 'network' as const, cadence: 'Yearly' as const, lastContactDays: 30, intervalDays: 0, hasRealContact: true, score: 15 },
    ];

    const result = selectReconnectFeed(stranded);

    expect(result.map((p) => p.id)).toEqual(['hi', 'mid', 'lo']);
  });

  it('should exclude the intake ("new") circle from the always-surface fallback', () => {
    const stranded = [
      { id: 'net', circle: 'network' as const, cadence: 'Yearly' as const, lastContactDays: 30, intervalDays: 0, hasRealContact: true, score: 5 },
      { id: 'intake', circle: 'new' as const, cadence: 'Yearly' as const, lastContactDays: 30, intervalDays: 0, hasRealContact: false, score: 99 },
    ];

    const result = selectReconnectFeed(stranded);

    expect(result.map((p) => p.id)).toEqual(['net']);
  });

  it('should NOT use the fallback when at least one real-circle person is eligible', () => {
    // A single real-circle person makes the tiers non-empty, so low-signal Never
    // people stay out (no fallback, no noise).
    const lowNetwork = { id: 'net-low', circle: 'network' as const, cadence: 'Yearly' as const, lastContactDays: 30, intervalDays: 0, hasRealContact: true, score: 5 };
    const result = selectReconnectFeed([overdueReal, lowNetwork]);

    expect(result.map((p) => p.id)).toEqual(['overdue-real']);
  });
});

// Network-circle people are on a "Never" cadence (interval 0) so they'd normally
// be omitted from the feed. These model top-score Network contacts that SHOULD be
// blended in as reconnect candidates, plus low-signal ones that should not. They
// carry `hasRealContact` (their score comes from real messages/meetings) and a 0
// interval, mirroring how `rowToPerson` spreads a Network person.
const topNetwork = {
  id: 'top-network',
  circle: 'network' as const,
  cadence: 'Yearly' as const,
  lastContactDays: 40,
  intervalDays: 0,
  hasRealContact: true,
  score: 90,
};
const strongNetwork = { ...topNetwork, id: 'strong-network', score: 60 };
const weakNetwork = { ...topNetwork, id: 'weak-network', score: 10 };
const zeroNetwork = { ...topNetwork, id: 'zero-network', score: 0 };

describe('isSignalBlendCandidate', () => {
  it('should be true for a Never-cadence person at or above the blend threshold', () => {
    const atThreshold = { ...topNetwork, score: SIGNAL_BLEND_MIN_SCORE };

    const result = isSignalBlendCandidate(atThreshold);

    expect(result).toBe(true);
  });

  it('should be false for a Never-cadence person below the blend threshold', () => {
    const belowThreshold = { ...topNetwork, score: SIGNAL_BLEND_MIN_SCORE - 1 };

    const result = isSignalBlendCandidate(belowThreshold);

    expect(result).toBe(false);
  });

  it('should be false for a high-score person on a REAL cadence (interval > 0)', () => {
    // Real-cadence people are already feed-eligible on their own; the blend never
    // reclassifies them out of their rhythm-based ordering.
    const result = isSignalBlendCandidate({ circle: 'friends', score: 100, intervalDays: 90 });

    expect(result).toBe(false);
  });

  it('should be true for a high-score person on any custom "Never" circle (not just Network)', () => {
    // Blended by SIGNAL, not the Network circle key.
    const result = isSignalBlendCandidate({ circle: 'custom_x' as never, score: 100, intervalDays: 0 });

    expect(result).toBe(true);
  });

  it('should be false for the intake ("new") circle even with a high score', () => {
    const result = isSignalBlendCandidate({ circle: 'new', score: 100, intervalDays: 0 });

    expect(result).toBe(false);
  });

  it('should treat a missing score as 0 (below threshold)', () => {
    const result = isSignalBlendCandidate({ circle: 'network', intervalDays: 0 });

    expect(result).toBe(false);
  });
});

describe('selectReconnectFeed — Network blend', () => {
  it('should blend top-score Network people in but omit low-score ones', () => {
    const result = selectReconnectFeed([topNetwork, weakNetwork, zeroNetwork]);

    expect(result.map((p) => p.id)).toEqual(['top-network']);
  });

  it('should order the blended Network group by score (higher first)', () => {
    const result = selectReconnectFeed([strongNetwork, topNetwork]);

    expect(result.map((p) => p.id)).toEqual(['top-network', 'strong-network']);
  });

  it('should place the Network blend between needs-attention and cadence-satisfied', () => {
    const result = selectReconnectFeed([
      contactedYesterday, // cadence-satisfied → back
      topNetwork, // Network blend → middle
      overdueReal, // needs attention → front
      neverContacted, // needs attention → front
      dueSoonReal, // needs attention → front
      strongNetwork, // Network blend → middle
    ]);

    expect(result.map((p) => p.id)).toEqual([
      'overdue-real',
      'due-soon-real',
      'never-contacted',
      'top-network', // score 90 leads the blend group
      'strong-network', // score 60 follows
      'contacted-yesterday', // satisfied sinks to the very end
    ]);
  });

  it('should not surface intake ("new") people even at a high score', () => {
    const newIntake = { ...topNetwork, id: 'new-intake', circle: 'new' as const, score: 95 };
    const result = selectReconnectFeed([newIntake]);

    expect(result.map((p) => p.id)).toEqual([]);
  });

  it('should leave cadence-based ordering of real circles unchanged when Network blends in', () => {
    const withNetwork = selectReconnectFeed([overdueReal, dueSoonReal, topNetwork]).map((p) => p.id);
    const withoutNetwork = selectReconnectFeed([overdueReal, dueSoonReal]).map((p) => p.id);

    expect(withoutNetwork).toEqual(['overdue-real', 'due-soon-real']);
    expect(withNetwork.filter((id) => id !== 'top-network')).toEqual(withoutNetwork);
  });
});

// A Skip records a neutral touchpoint that re-anchors the person to "now", so in
// the rhythm layer a skipped person is simply one whose lastContactDays reset to
// 0. These fixtures model that reset: `justSkipped` is the same overdue inner
// person after a Skip (progress 0), and resurfacing is governed by their OWN
// per-circle interval, not a flat 14-day window.
const justSkipped = { ...overdueInner, id: 'just-skipped', lastContactDays: 0 };

describe('a Skip resets the rhythm anchor (drops from due, resurfaces on own cadence)', () => {
  it('should drop a just-skipped person out of the daily nudges', () => {
    const nudges = selectNudges([justSkipped], 3);

    expect(nudges).toEqual([]);
  });

  it('should not count a just-skipped person as drifting', () => {
    const result = isDrifting(justSkipped);

    expect(result).toBe(false);
  });

  it('should exclude a just-skipped person from the drifting list (and its notification name-drop)', () => {
    const result = selectDrifting([overdueInner, justSkipped]);

    expect(result.map((p) => p.id)).toEqual(['overdue-inner']);
  });

  it('should keep the just-skipped person in the reconnect feed but sunk to the back', () => {
    // Same reset person but marked as a real anchor (a Skip re-anchors as real),
    // so they read as cadence-satisfied and sink below anyone needing attention.
    const skippedReal = { ...justSkipped, hasRealContact: true };
    const result = selectReconnectFeed([skippedReal, overdueReal]);

    expect(result.map((p) => p.id)).toEqual(['overdue-real', 'just-skipped']);
  });

  it('should resurface the person on their OWN cadence interval, not a flat 14 days', () => {
    // Two skipped people on different circles/intervals (weekly 7 vs monthly 30),
    // each after their interval has elapsed since the Skip: the weekly one is due
    // again while the monthly one is not — i.e. they return on their own cadence.
    const weeklySkipped = { ...justSkipped, id: 'weekly', intervalDays: 7, lastContactDays: 7 };
    const monthlySkipped = { ...justSkipped, id: 'monthly', intervalDays: 30, lastContactDays: 7 };

    const drifting = selectDrifting([weeklySkipped, monthlySkipped]).map((p) => p.id);

    expect(drifting).toEqual(['weekly']);
  });

  it('should keep the drifting list and count in agreement after a Skip', () => {
    const people = [overdueInner, dueClose, justSkipped];

    const listLength = selectDrifting(people).length;
    const count = driftingCount(people);

    expect(listLength).toBe(count);
    expect(count).toBe(2);
  });
});

describe('selectDailyNudgeTargets', () => {
  const dueFriendsFixture = {
    id: 'due-friends',
    circle: 'friends' as const,
    cadence: 'Monthly' as const,
    lastContactDays: 10,
    intervalDays: 10,
  };

  it('should return exactly the rhythm-section (selectNudges) set as `due`, not the whole drifting backlog', () => {
    // A large drifting backlog (5 due people) must still nudge only the ~3
    // rhythm-section picks — the bug where the notification counted all 33.
    const anotherInner = { ...overdueInner, id: 'another-inner', lastContactDays: 11 };
    const thirdInner = { ...overdueInner, id: 'third-inner', lastContactDays: 10 };
    const people = [overdueInner, anotherInner, thirdInner, dueClose, dueFriendsFixture];

    const { due, fallback } = selectDailyNudgeTargets(people);
    const nudges = selectNudges(people, 3);

    expect(due.map((p) => p.id)).toEqual(nudges.map((p) => p.id));
    expect(due).toHaveLength(3);
    expect(fallback).toBeNull();
  });

  it('should agree with the drifting backlog only up to the 3 rhythm picks (guards divergence)', () => {
    const anotherInner = { ...overdueInner, id: 'another-inner', lastContactDays: 11 };
    const thirdInner = { ...overdueInner, id: 'third-inner', lastContactDays: 10 };
    const people = [overdueInner, anotherInner, thirdInner, dueClose, dueFriendsFixture];

    const { due } = selectDailyNudgeTargets(people);
    const backlog = selectDrifting(people);

    expect(backlog.length).toBeGreaterThan(due.length);
    expect(due.length).toBe(3);
  });

  it('should fall back to the single top high-signal reconnect person when nobody is due', () => {
    // Nobody drifting; two high-signal "Never"-cadence people → the higher-score
    // one is named + deep-linked, matching the reconnect feed's blend ordering.
    const { due, fallback } = selectDailyNudgeTargets([inRhythm, strongNetwork, topNetwork]);

    expect(due).toEqual([]);
    expect(fallback?.id).toBe('top-network');
  });

  it('should return a null fallback when nobody is due and there is no high-signal candidate', () => {
    const { due, fallback } = selectDailyNudgeTargets([inRhythm, weakNetwork]);

    expect(due).toEqual([]);
    expect(fallback).toBeNull();
  });
});

// Regression: the deterministic id-hash nudge-stagger `phase` must affect only
// ORDERING, never ELIGIBILITY. Before the fix, `selectNudges`/`isDrifting`/the
// reconnect tier split all read the phase-INCLUDED `rhythmProgress`, so a
// recently-added Friend (5 days into a 90-day cadence, base 0.056) whose id
// hashed to a high phase (~0.8+) crossed the 0.85 nudge line and surfaced in
// Today — while the card's own note (phase-free) still read "In rhythm". Every
// eligibility gate now reads the phase-FREE `rhythmProgressBase`; phase survives
// only in the sort comparators.
describe('phase-free eligibility (recently-added placeholder regression)', () => {
  // The exact "Tyler" case: a Friend added 5 days ago on the 90-day Quarterly
  // cadence, never contacted, whose id-hash phase is large enough that the old
  // phase-included progress (0.056 + 0.95 ≈ 1.0) would have read as overdue.
  const freshFriendHighPhase = {
    id: 'fresh-friend',
    circle: 'friends' as const,
    cadence: 'Quarterly' as const,
    lastContactDays: 5,
    intervalDays: 90,
    phase: 0.95,
    hasRealContact: false,
  };

  it('exposes the leak: phase-included progress crosses the nudge line, phase-free does not', () => {
    // Sanity anchor for the two fixtures below — documents WHY the bug existed.
    expect(rhythmProgress(freshFriendHighPhase)).toBeGreaterThanOrEqual(NUDGE_THRESHOLD);
    expect(rhythmProgressBase(freshFriendHighPhase)).toBeLessThan(NUDGE_THRESHOLD);
  });

  it('(a) does NOT select a 5/90 Friend with a high phase as a daily nudge', () => {
    expect(selectNudges([freshFriendHighPhase], 3)).toEqual([]);
    expect(selectDailyNudgeTargets([freshFriendHighPhase]).due).toEqual([]);
    expect(isDrifting(freshFriendHighPhase)).toBe(false);
  });

  it('(a) a recently-CONTACTED 5/90 Friend with a high phase stays cadence-satisfied (not tier-0 needs-attention)', () => {
    // A never-contacted placeholder is tier-0 by design (awaits a first hello),
    // so the TIER-split regression is shown with a REAL-contact person: the phase
    // must not flip their "comfortably in rhythm" status into needs-attention.
    const recentRealHighPhase = { ...freshFriendHighPhase, id: 'recent-real', hasRealContact: true, score: 0 };

    expect(isCadenceSatisfied(recentRealHighPhase)).toBe(true);
    // In the feed they sink to the back (tier 2), behind anyone needing attention.
    const feed = selectReconnectFeed([recentRealHighPhase, overdueReal]);
    expect(feed.map((p) => p.id)).toEqual(['overdue-real', 'recent-real']);
  });

  it('(b) STILL selects a genuinely-due Friend (added longer ago than the cadence)', () => {
    // 120 days into a 90-day cadence → base 1.33 ≥ 0.85, due regardless of phase.
    const overdueFriend = {
      id: 'overdue-friend',
      circle: 'friends' as const,
      cadence: 'Quarterly' as const,
      lastContactDays: 120,
      intervalDays: 90,
      phase: 0.02,
      hasRealContact: false,
    };

    expect(selectNudges([overdueFriend], 3).map((p) => p.id)).toEqual(['overdue-friend']);
    expect(isDrifting(overdueFriend)).toBe(true);
    // And it leads the needs-attention tier in the feed.
    expect(selectReconnectFeed([overdueFriend, freshFriendHighPhase]).map((p) => p.id)).toEqual([
      'overdue-friend', // genuinely due (base ≥ 1) → front
      'fresh-friend', // never contacted but base 0.056 → orders behind, still tier 0
    ]);
  });

  it('(b) a low-phase due Friend and a high-phase in-rhythm Friend do not swap eligibility', () => {
    const dueLowPhase = {
      id: 'due-low-phase',
      circle: 'friends' as const,
      cadence: 'Quarterly' as const,
      lastContactDays: 100,
      intervalDays: 90,
      phase: 0.01,
      hasRealContact: false,
    };

    // Only the genuinely-due person is a nudge; the fresh high-phase one is not.
    expect(selectNudges([dueLowPhase, freshFriendHighPhase], 3).map((p) => p.id)).toEqual([
      'due-low-phase',
    ]);
  });

  it('(c) phase STILL breaks ordering ties among same-day due placeholders', () => {
    // Two placeholders imported the same day (identical elapsed data → identical
    // base 100/90 ≈ 1.11, both genuinely due), fanned out by phase: the larger
    // phase sorts first via the phase-aware ordering comparator.
    const sameDayLowPhase = {
      id: 'same-day-low',
      circle: 'friends' as const,
      cadence: 'Quarterly' as const,
      lastContactDays: 100,
      intervalDays: 90,
      phase: 0.1,
      hasRealContact: false,
    };
    const sameDayHighPhase = { ...sameDayLowPhase, id: 'same-day-high', phase: 0.9 };

    // Both are genuinely due on the phase-free basis…
    expect(rhythmProgressBase(sameDayLowPhase)).toBeGreaterThanOrEqual(NUDGE_THRESHOLD);
    expect(rhythmProgressBase(sameDayHighPhase)).toBeGreaterThanOrEqual(NUDGE_THRESHOLD);
    // …and the higher-phase one leads within the (same) needs-attention tier.
    expect(selectReconnectFeed([sameDayLowPhase, sameDayHighPhase]).map((p) => p.id)).toEqual([
      'same-day-high',
      'same-day-low',
    ]);
    // The same stagger drives which one wins a single nudge slot (Δprogress ≥ ε).
    expect(selectNudges([sameDayLowPhase, sameDayHighPhase], 1).map((p) => p.id)).toEqual([
      'same-day-high',
    ]);
  });

  it('renders the RhythmBar progress phase-free so it agrees with the "In rhythm" note', () => {
    // `displayProgress` backs `person.rhythmProgress` (the bar). It must ignore
    // phase so a person the card labels "In rhythm" never shows a near-full bar.
    const bar = displayProgress(freshFriendHighPhase);
    expect(bar).toBeCloseTo(5 / 90, 5);
    expect(bar).toBeLessThan(APPROACHING_THRESHOLD);
  });
});
