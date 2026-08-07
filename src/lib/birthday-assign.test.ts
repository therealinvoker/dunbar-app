/// <reference types="jest" />
import type { Person } from '@/data/types';

import {
  daysInMonth,
  describeBirthdayEdit,
  normalizeBirthdayDraft,
  rankBirthdayMatches,
} from './birthday-assign';

const person = (over: Partial<Person> & Pick<Person, 'id' | 'name'>): Person =>
  ({
    initials: over.name.slice(0, 1),
    circle: 'friends',
    cadence: 'monthly',
    channelLabel: '',
    lastContactDays: 0,
    lastContactAt: 0,
    hasRealContact: false,
    rhythmProgress: 0,
    touchpoints: [],
    reps: { texts: 0, calls: 0, inPerson: 0 },
    ...over,
  }) as Person;

describe('rankBirthdayMatches', () => {
  it('should list the people still missing a birthday for a blank query', () => {
    const people = [
      person({ id: '1', name: 'Zoe Zhang' }),
      person({ id: '2', name: 'Ada Lovelace', birthday: { month: 12, day: 10, year: null } }),
      person({ id: '3', name: 'Bob Brown' }),
    ];

    const matches = rankBirthdayMatches(people, '');

    expect(matches.map((p) => p.id)).toEqual(['3', '1']);
  });

  it('should never offer a permanently removed person', () => {
    const people = [
      person({ id: '1', name: 'Grace Hopper', hidden: true }),
      person({ id: '2', name: 'Grace Kelly' }),
    ];

    const matches = rankBirthdayMatches(people, 'grace');

    expect(matches.map((p) => p.id)).toEqual(['2']);
  });

  it('should rank an exact name over a prefix, a word prefix, and a substring', () => {
    const people = [
      person({ id: 'sub', name: 'Omar Khan' }),
      person({ id: 'word', name: 'Ada Marston' }),
      person({ id: 'prefix', name: 'Mario Rossi' }),
      person({ id: 'exact', name: 'Mar' }),
    ];

    const matches = rankBirthdayMatches(people, 'mar');

    expect(matches.map((p) => p.id)).toEqual(['exact', 'prefix', 'word', 'sub']);
  });

  it('should rank a name hit above someone who only matched on another field', () => {
    const people = [
      person({ id: 'email', name: 'Bob Brown', email: 'ada@example.com' }),
      person({ id: 'name', name: 'Ada Lovelace' }),
    ];

    const matches = rankBirthdayMatches(people, 'ada');

    expect(matches.map((p) => p.id)).toEqual(['name', 'email']);
  });

  it('should still offer a friend who already has a birthday so it can be edited', () => {
    const people = [person({ id: '1', name: 'Ada Lovelace', birthday: { month: 12, day: 10, year: 1815 } })];

    const matches = rankBirthdayMatches(people, 'ada');

    expect(matches.map((p) => p.id)).toEqual(['1']);
  });

  it('should cap the menu at the requested limit', () => {
    const people = Array.from({ length: 20 }, (_, i) =>
      person({ id: String(i), name: `Sam ${String(i).padStart(2, '0')}` }),
    );

    const matches = rankBirthdayMatches(people, 'sam', 3);

    expect(matches).toHaveLength(3);
  });

  it('should return nothing when no one matches', () => {
    const people = [person({ id: '1', name: 'Ada Lovelace' })];

    const matches = rankBirthdayMatches(people, 'zzzz');

    expect(matches).toEqual([]);
  });
});

describe('daysInMonth', () => {
  it('should keep February at 29 when no year is given', () => {
    const days = daysInMonth(2);

    expect(days).toBe(29);
  });

  it('should narrow February to 28 in a non-leap year', () => {
    const days = daysInMonth(2, 1999);

    expect(days).toBe(28);
  });

  it('should keep February at 29 in a leap year', () => {
    const days = daysInMonth(2, 2000);

    expect(days).toBe(29);
  });

  it('should return the calendar length of a 30- and a 31-day month', () => {
    const april = daysInMonth(4);
    const may = daysInMonth(5);

    expect(april).toBe(30);
    expect(may).toBe(31);
  });

  it('should return 0 for a month outside 1-12', () => {
    const days = daysInMonth(13);

    expect(days).toBe(0);
  });
});

describe('normalizeBirthdayDraft', () => {
  it('should normalize a month/day draft with no year', () => {
    const result = normalizeBirthdayDraft({ month: 3, day: 14, year: '' }, 2026);

    expect(result).toEqual({ ok: true, value: { month: 3, day: 14, year: null } });
  });

  it('should normalize a draft carrying an optional year', () => {
    const result = normalizeBirthdayDraft({ month: 12, day: 25, year: '1990' }, 2026);

    expect(result).toEqual({ ok: true, value: { month: 12, day: 25, year: 1990 } });
  });

  it('should ignore surrounding whitespace in the year field', () => {
    const result = normalizeBirthdayDraft({ month: 1, day: 1, year: ' 1990 ' }, 2026);

    expect(result).toEqual({ ok: true, value: { month: 1, day: 1, year: 1990 } });
  });

  it('should report an incomplete draft when the month or day is unpicked', () => {
    const noMonth = normalizeBirthdayDraft({ month: null, day: 14, year: '' }, 2026);
    const noDay = normalizeBirthdayDraft({ month: 3, day: null, year: '' }, 2026);

    expect(noMonth).toEqual({ ok: false, reason: 'incomplete' });
    expect(noDay).toEqual({ ok: false, reason: 'incomplete' });
  });

  it('should reject a year that is not four digits, too early, or in the future', () => {
    const short = normalizeBirthdayDraft({ month: 1, day: 1, year: '90' }, 2026);
    const early = normalizeBirthdayDraft({ month: 1, day: 1, year: '1899' }, 2026);
    const future = normalizeBirthdayDraft({ month: 1, day: 1, year: '2027' }, 2026);

    expect(short).toEqual({ ok: false, reason: 'bad-year' });
    expect(early).toEqual({ ok: false, reason: 'bad-year' });
    expect(future).toEqual({ ok: false, reason: 'bad-year' });
  });

  it('should reject a day past the end of the chosen month', () => {
    const result = normalizeBirthdayDraft({ month: 4, day: 31, year: '' }, 2026);

    expect(result).toEqual({ ok: false, reason: 'day-out-of-range' });
  });

  it('should accept Feb 29 without a year but reject it against a non-leap year', () => {
    const yearless = normalizeBirthdayDraft({ month: 2, day: 29, year: '' }, 2026);
    const nonLeap = normalizeBirthdayDraft({ month: 2, day: 29, year: '1999' }, 2026);

    expect(yearless).toEqual({ ok: true, value: { month: 2, day: 29, year: null } });
    expect(nonLeap).toEqual({ ok: false, reason: 'day-out-of-range' });
  });
});

describe('describeBirthdayEdit', () => {
  it('should call a birthday on a person who has none an add', () => {
    const kind = describeBirthdayEdit(undefined, { month: 3, day: 14, year: null });

    expect(kind).toBe('add');
  });

  it('should call a different date on a person who already has one a change', () => {
    const kind = describeBirthdayEdit({ month: 3, day: 14, year: null }, { month: 4, day: 1, year: null });

    expect(kind).toBe('change');
  });

  it('should treat adding a year to a known month and day as a change', () => {
    const kind = describeBirthdayEdit({ month: 3, day: 14, year: null }, { month: 3, day: 14, year: 1990 });

    expect(kind).toBe('change');
  });

  it('should report an identical date as unchanged', () => {
    const kind = describeBirthdayEdit({ month: 3, day: 14, year: 1990 }, { month: 3, day: 14, year: 1990 });

    expect(kind).toBe('unchanged');
  });
});
