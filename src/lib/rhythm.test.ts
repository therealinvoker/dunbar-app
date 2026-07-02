/// <reference types="jest" />
import { driftingCount, isDrifting, selectDrifting } from './rhythm';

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
