/// <reference types="jest" />
import {
  BIRTHDAY_ENABLED_DEFAULT,
  type BirthdayPerson,
  type BirthdaySettings,
  defaultCircleIncluded,
  groupUpcomingBirthdaysByDay,
  isBirthdayEnabled,
  isCircleIncluded,
  isValidBirthday,
  localDateKey,
  nextBirthdayOccurrence,
  parseScope,
  selectBirthdayBackfillUpdates,
  selectBirthdaysToday,
  selectUpcomingBirthdayContacts,
  selectUpcomingBirthdays,
  serializeScope,
  shouldRunBirthdayBackfill,
  type StoredBirthdayState,
} from './birthdays';

const settings = (overrides: Partial<BirthdaySettings> = {}): BirthdaySettings => ({
  enabled: true,
  hour: 9,
  scope: {},
  ...overrides,
});

const person = (overrides: Partial<BirthdayPerson> = {}): BirthdayPerson => ({
  id: 'p1',
  name: 'Jane Doe',
  circle: 'inner',
  month: 6,
  day: 15,
  ...overrides,
});

describe('isBirthdayEnabled', () => {
  it('should default to ON for a fresh/reset install with no stored value', () => {
    const fresh = isBirthdayEnabled(undefined);

    expect(BIRTHDAY_ENABLED_DEFAULT).toBe(true);
    expect(fresh).toBe(true);
  });

  it('should honour an explicitly stored value over the default', () => {
    const optedOut = isBirthdayEnabled('0');
    const optedIn = isBirthdayEnabled('1');

    expect(optedOut).toBe(false);
    expect(optedIn).toBe(true);
  });
});

describe('defaultCircleIncluded', () => {
  it('should include every circle except Network and the intake New inbox', () => {
    const inner = defaultCircleIncluded('inner');
    const custom = defaultCircleIncluded('circle_123_abc');
    const network = defaultCircleIncluded('network');
    const intake = defaultCircleIncluded('new');

    expect(inner).toBe(true);
    expect(custom).toBe(true);
    expect(network).toBe(false);
    expect(intake).toBe(false);
  });
});

describe('isCircleIncluded', () => {
  it('should honour an explicit override over the default', () => {
    const networkOn = isCircleIncluded('network', { network: true });
    const innerOff = isCircleIncluded('inner', { inner: false });

    expect(networkOn).toBe(true);
    expect(innerOff).toBe(false);
  });

  it('should fall back to the default when there is no override', () => {
    const inner = isCircleIncluded('inner', {});
    const network = isCircleIncluded('network', {});

    expect(inner).toBe(true);
    expect(network).toBe(false);
  });
});

describe('isValidBirthday', () => {
  it('should accept in-range month/day pairs', () => {
    expect(isValidBirthday(1, 1)).toBe(true);
    expect(isValidBirthday(12, 31)).toBe(true);
    expect(isValidBirthday(2, 29)).toBe(true);
  });

  it('should reject out-of-range or non-integer values', () => {
    expect(isValidBirthday(0, 10)).toBe(false);
    expect(isValidBirthday(13, 10)).toBe(false);
    expect(isValidBirthday(6, 0)).toBe(false);
    expect(isValidBirthday(6, 32)).toBe(false);
    expect(isValidBirthday(6.5, 10)).toBe(false);
  });
});

describe('nextBirthdayOccurrence', () => {
  it('should return this year when the birthday is still ahead', () => {
    const now = new Date(2026, 0, 1, 8, 0, 0).getTime(); // Jan 1, 8am
    const occ = nextBirthdayOccurrence(6, 15, now, 9);

    expect(occ).toBe(new Date(2026, 5, 15, 9, 0, 0).getTime());
  });

  it('should roll to next year once this year has passed', () => {
    const now = new Date(2026, 11, 25, 8, 0, 0).getTime(); // Dec 25
    const occ = nextBirthdayOccurrence(6, 15, now, 9);

    expect(occ).toBe(new Date(2027, 5, 15, 9, 0, 0).getTime());
  });

  it('should fire today when the reminder hour is still ahead', () => {
    const now = new Date(2026, 5, 15, 7, 0, 0).getTime(); // birthday morning, 7am
    const occ = nextBirthdayOccurrence(6, 15, now, 9);

    expect(occ).toBe(new Date(2026, 5, 15, 9, 0, 0).getTime());
  });

  it('should roll to next year when the reminder hour has already passed today', () => {
    const now = new Date(2026, 5, 15, 10, 0, 0).getTime(); // birthday, 10am (past 9am)
    const occ = nextBirthdayOccurrence(6, 15, now, 9);

    expect(occ).toBe(new Date(2027, 5, 15, 9, 0, 0).getTime());
  });

  it('should fall back Feb 29 birthdays to Feb 28 in a non-leap year', () => {
    const now = new Date(2027, 0, 1, 8, 0, 0).getTime(); // 2027 is NOT a leap year
    const occ = nextBirthdayOccurrence(2, 29, now, 9);

    expect(occ).toBe(new Date(2027, 1, 28, 9, 0, 0).getTime());
  });

  it('should keep Feb 29 birthdays on Feb 29 in a leap year', () => {
    const now = new Date(2028, 0, 1, 8, 0, 0).getTime(); // 2028 IS a leap year
    const occ = nextBirthdayOccurrence(2, 29, now, 9);

    expect(occ).toBe(new Date(2028, 1, 29, 9, 0, 0).getTime());
  });
});

describe('selectUpcomingBirthdays', () => {
  const now = new Date(2026, 0, 1, 8, 0, 0).getTime(); // Jan 1, 2026

  it('should return nothing when disabled', () => {
    const result = selectUpcomingBirthdays([person()], settings({ enabled: false }), now);

    expect(result).toEqual([]);
  });

  it('should exclude out-of-scope circles by default (Network)', () => {
    const result = selectUpcomingBirthdays(
      [person({ id: 'a', circle: 'network', month: 1, day: 10 })],
      settings(),
      now,
    );

    expect(result).toEqual([]);
  });

  it('should exclude birthdays beyond the window and keep soonest-first order', () => {
    const people = [
      person({ id: 'far', month: 6, day: 15 }), // ~5 months away → outside 60d window
      person({ id: 'soon', month: 1, day: 20 }), // 19 days away
      person({ id: 'sooner', month: 1, day: 5 }), // 4 days away
    ];

    const result = selectUpcomingBirthdays(people, settings(), now, { windowDays: 60 });

    expect(result.map((b) => b.id)).toEqual(['sooner', 'soon']);
  });

  it('should de-duplicate by person id', () => {
    const people = [person({ id: 'dup', month: 1, day: 10 }), person({ id: 'dup', month: 1, day: 10 })];

    const result = selectUpcomingBirthdays(people, settings(), now);

    expect(result).toHaveLength(1);
  });

  it('should skip invalid birthdays', () => {
    const result = selectUpcomingBirthdays(
      [person({ id: 'bad', month: 0, day: 0 })],
      settings(),
      now,
    );

    expect(result).toEqual([]);
  });

  it('should cap the number of scheduled reminders', () => {
    const people = Array.from({ length: 10 }, (_, i) =>
      person({ id: `p${i}`, month: 1, day: 2 + i }),
    );

    const result = selectUpcomingBirthdays(people, settings(), now, { cap: 3 });

    expect(result).toHaveLength(3);
  });
});

describe('groupUpcomingBirthdaysByDay', () => {
  const now = new Date(2026, 0, 1, 8, 0, 0).getTime(); // Jan 1, 2026, 8am

  it('should coalesce people sharing a day into one group', () => {
    const people = [
      person({ id: 'a', name: 'Alice', month: 1, day: 10 }),
      person({ id: 'b', name: 'Bob', month: 1, day: 10 }),
    ];

    const groups = groupUpcomingBirthdaysByDay(people, settings(), now);

    expect(groups).toHaveLength(1);
    expect(groups[0].dateKey).toBe('2026-01-10');
    expect(groups[0].names).toEqual(['Alice', 'Bob']);
    expect(groups[0].ids).toEqual(['a', 'b']);
  });

  it('should return one group per distinct day, soonest first', () => {
    const people = [
      person({ id: 'later', name: 'Lena', month: 1, day: 20 }),
      person({ id: 'soon', name: 'Sam', month: 1, day: 5 }),
    ];

    const groups = groupUpcomingBirthdaysByDay(people, settings(), now);

    expect(groups.map((g) => g.dateKey)).toEqual(['2026-01-05', '2026-01-20']);
  });

  it('should honour enable/scope like selectUpcomingBirthdays', () => {
    const disabled = groupUpcomingBirthdaysByDay([person({ month: 1, day: 5 })], settings({ enabled: false }), now);
    const outOfScope = groupUpcomingBirthdaysByDay(
      [person({ id: 'n', circle: 'network', month: 1, day: 5 })],
      settings(),
      now,
    );

    expect(disabled).toEqual([]);
    expect(outOfScope).toEqual([]);
  });

  it('should cap the number of DAYS', () => {
    const people = Array.from({ length: 10 }, (_, i) =>
      person({ id: `p${i}`, month: 1, day: 2 + i }),
    );

    const groups = groupUpcomingBirthdaysByDay(people, settings(), now, { cap: 3 });

    expect(groups).toHaveLength(3);
  });
});

describe('localDateKey', () => {
  it('should format a local date as YYYY-MM-DD with zero padding', () => {
    const key = localDateKey(new Date(2026, 2, 5, 9, 0, 0).getTime()); // Mar 5, 2026

    expect(key).toBe('2026-03-05');
  });
});

describe('selectUpcomingBirthdayContacts', () => {
  const now = new Date(2026, 0, 1, 18, 0, 0).getTime(); // Jan 1, 2026, 6pm

  it('should order by soonest first and report a calendar-day countdown', () => {
    const people = [
      person({ id: 'sooner', month: 1, day: 5 }), // 4 days away
      person({ id: 'soon', month: 1, day: 20 }), // 19 days away
    ];

    const result = selectUpcomingBirthdayContacts(people, now, 30);

    expect(result.map((b) => b.id)).toEqual(['sooner', 'soon']);
    expect(result.map((b) => b.daysUntil)).toEqual([4, 19]);
  });

  it('should carry each contact\u2019s current circle so the row can swipe-to-move', () => {
    const people = [
      person({ id: 'a', circle: 'close', month: 1, day: 5 }),
      person({ id: 'b', circle: 'network', month: 1, day: 6 }),
    ];

    const result = selectUpcomingBirthdayContacts(people, now, 30);

    expect(result.map((b) => b.circle)).toEqual(['close', 'network']);
  });

  it('should report a same-day birthday as Today (daysUntil 0) regardless of the time', () => {
    const result = selectUpcomingBirthdayContacts([person({ id: 'today', month: 1, day: 1 })], now, 30);

    expect(result).toHaveLength(1);
    expect(result[0].daysUntil).toBe(0);
  });

  it('should exclude birthdays beyond the window', () => {
    const people = [
      person({ id: 'far', month: 6, day: 15 }), // ~5.5 months away
      person({ id: 'near', month: 1, day: 10 }), // 9 days away
    ];

    const result = selectUpcomingBirthdayContacts(people, now, 30);

    expect(result.map((b) => b.id)).toEqual(['near']);
  });

  it('should break same-date ties by id for a stable order', () => {
    const people = [
      person({ id: 'zeb', month: 1, day: 10 }),
      person({ id: 'ada', month: 1, day: 10 }),
    ];

    const result = selectUpcomingBirthdayContacts(people, now, 30);

    expect(result.map((b) => b.id)).toEqual(['ada', 'zeb']);
  });

  it('should skip invalid / missing birthdays', () => {
    const result = selectUpcomingBirthdayContacts([person({ id: 'bad', month: 0, day: 0 })], now, 30);

    expect(result).toEqual([]);
  });

  it('should de-duplicate by person id', () => {
    const people = [
      person({ id: 'dup', month: 1, day: 10 }),
      person({ id: 'dup', month: 1, day: 10 }),
    ];

    const result = selectUpcomingBirthdayContacts(people, now, 30);

    expect(result).toHaveLength(1);
  });

  it('should apply the limit after sorting', () => {
    const people = Array.from({ length: 5 }, (_, i) => person({ id: `p${i}`, month: 1, day: 2 + i }));

    const result = selectUpcomingBirthdayContacts(people, now, 30, 2);

    expect(result.map((b) => b.id)).toEqual(['p0', 'p1']);
  });

  it('should fall back Feb 29 to Feb 28 in a non-leap year within the window', () => {
    const feb = new Date(2027, 1, 1, 9, 0, 0).getTime(); // Feb 1, 2027 (non-leap)

    const result = selectUpcomingBirthdayContacts([person({ id: 'leap', month: 2, day: 29 })], feb, 30);

    expect(result).toHaveLength(1);
    expect(result[0].daysUntil).toBe(27); // Feb 1 → Feb 28
  });
});

describe('selectBirthdaysToday', () => {
  // June 15, 2025 at noon local — the default `person` (month 6, day 15) is today.
  const now = new Date(2025, 5, 15, 12, 0, 0).getTime();

  it('should return people whose birthday is today when the master toggle is enabled', () => {
    const people = [person({ id: 'today', month: 6, day: 15 })];

    const result = selectBirthdaysToday(people, true, {}, now);

    expect(result.map((p) => p.id)).toEqual(['today']);
  });

  it('should return nothing when the master toggle is disabled', () => {
    const people = [person({ id: 'today', month: 6, day: 15 })];

    const result = selectBirthdaysToday(people, false, {}, now);

    expect(result).toEqual([]);
  });

  it('should apply the default scope (real circles on, Network / New off) when scope is unset', () => {
    // Default/unset scope: real circles surface, but the default-excluded Network
    // and intake "New" holding areas do not — matching the shared
    // `isCircleIncluded` default the notification scheduler + Insights filter use.
    const people = [
      person({ id: 'network', circle: 'network', month: 6, day: 15 }),
      person({ id: 'new', circle: 'new', month: 6, day: 15 }),
      person({ id: 'inner', circle: 'inner', month: 6, day: 15 }),
    ];

    const result = selectBirthdaysToday(people, true, {}, now);

    expect(result.map((p) => p.id)).toEqual(['inner']);
  });

  it('should hide a circle whose birthday scope is explicitly turned off', () => {
    // The reported bug: a friend on a circle with birthdays turned off must not
    // appear in Today. Here `friends` is flipped off while `inner` stays on.
    const people = [
      person({ id: 'friend', circle: 'friends', month: 6, day: 15 }),
      person({ id: 'inner', circle: 'inner', month: 6, day: 15 }),
    ];

    const result = selectBirthdaysToday(people, true, { friends: false }, now);

    expect(result.map((p) => p.id)).toEqual(['inner']);
  });

  it('should surface a Network birthday when its scope is explicitly turned on', () => {
    // Network is off by default; an explicit override includes it (the same
    // enabled-set rule the notification scope + Insights filter honour).
    const people = [person({ id: 'network', circle: 'network', month: 6, day: 15 })];

    const result = selectBirthdaysToday(people, true, { network: true }, now);

    expect(result.map((p) => p.id)).toEqual(['network']);
  });

  it('should return nothing when in scope but the master toggle is off (master fully gates)', () => {
    const people = [person({ id: 'inner', circle: 'inner', month: 6, day: 15 })];

    const result = selectBirthdaysToday(people, false, { inner: true }, now);

    expect(result).toEqual([]);
  });

  it('should exclude people whose birthday is not today', () => {
    const people = [
      person({ id: 'today', month: 6, day: 15 }),
      person({ id: 'tomorrow', month: 6, day: 16 }),
    ];

    const result = selectBirthdaysToday(people, true, {}, now);

    expect(result.map((p) => p.id)).toEqual(['today']);
  });

  it('should skip invalid birthdays and de-duplicate by id', () => {
    const people = [
      person({ id: 'bad', month: 0, day: 0 }),
      person({ id: 'today', month: 6, day: 15 }),
      person({ id: 'today', month: 6, day: 15 }),
    ];

    const result = selectBirthdaysToday(people, true, {}, now);

    expect(result.map((p) => p.id)).toEqual(['today']);
  });

  it('should treat a Feb 29 birthday as today on Feb 28 of a non-leap year', () => {
    const feb28 = new Date(2027, 1, 28, 12, 0, 0).getTime(); // Feb 28, 2027 (non-leap)

    const result = selectBirthdaysToday([person({ id: 'leap', month: 2, day: 29 })], true, {}, feb28);

    expect(result.map((p) => p.id)).toEqual(['leap']);
  });
});

describe('parseScope / serializeScope', () => {
  it('should round-trip boolean overrides', () => {
    const raw = serializeScope({ inner: true, network: false });

    expect(parseScope(raw)).toEqual({ inner: true, network: false });
  });

  it('should ignore non-boolean and malformed input', () => {
    expect(parseScope(undefined)).toEqual({});
    expect(parseScope('not json')).toEqual({});
    expect(parseScope(JSON.stringify(['a']))).toEqual({});
    expect(parseScope(JSON.stringify({ inner: true, bad: 'x' }))).toEqual({ inner: true });
  });
});

describe('shouldRunBirthdayBackfill', () => {
  it('should run when not yet done', () => {
    expect(shouldRunBirthdayBackfill(false, 0)).toBe(true);
    expect(shouldRunBirthdayBackfill(false, 5)).toBe(true);
  });

  it('should re-run when done but storage is still empty', () => {
    expect(shouldRunBirthdayBackfill(true, 0)).toBe(true);
  });

  it('should not run when done and birthdays already exist', () => {
    expect(shouldRunBirthdayBackfill(true, 3)).toBe(false);
  });
});

describe('selectBirthdayBackfillUpdates', () => {
  const existing = new Map<string, StoredBirthdayState>([
    ['contact_1', { month: null, day: null, year: null }],
    ['contact_2', { month: 5, day: 20, year: null }],
  ]);

  it('should include only ids that already exist as people', () => {
    const updates = selectBirthdayBackfillUpdates(existing, [
      { id: 'contact_1', birthday: { month: 3, day: 14 } },
      { id: 'contact_missing', birthday: { month: 8, day: 1 } }, // not an existing person
    ]);

    expect(updates).toEqual([{ id: 'contact_1', birthday: { month: 3, day: 14 } }]);
  });

  it('should skip rows whose stored birthday already matches', () => {
    const updates = selectBirthdayBackfillUpdates(existing, [
      { id: 'contact_2', birthday: { month: 5, day: 20 } },
    ]);

    expect(updates).toEqual([]);
  });

  it('should include rows whose birthday changed', () => {
    const updates = selectBirthdayBackfillUpdates(existing, [
      { id: 'contact_2', birthday: { month: 5, day: 21 } },
    ]);

    expect(updates).toEqual([{ id: 'contact_2', birthday: { month: 5, day: 21 } }]);
  });

  it('should de-duplicate by id, keeping the first occurrence', () => {
    const updates = selectBirthdayBackfillUpdates(existing, [
      { id: 'contact_1', birthday: { month: 3, day: 14 } },
      { id: 'contact_1', birthday: { month: 9, day: 9 } },
    ]);

    expect(updates).toEqual([{ id: 'contact_1', birthday: { month: 3, day: 14 } }]);
  });
});
