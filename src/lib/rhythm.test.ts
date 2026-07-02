/// <reference types="jest" />
import {
  driftingCount,
  isCadenceSatisfied,
  isDrifting,
  selectDrifting,
  selectReconnectFeed,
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
});
