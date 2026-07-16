/// <reference types="jest" />
import {
  NEW_CIRCLE_MAX_AGE_DAYS,
  selectAgedOutNewPeople,
} from './new-circle-ageout';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_000 * DAY; // an arbitrary fixed "now" well clear of epoch

describe('selectAgedOutNewPeople', () => {
  it('should age out people who have been in New for more than 7 days', () => {
    const people = [
      { id: 'old', enteredAt: NOW - 8 * DAY },
      { id: 'fresh', enteredAt: NOW - 1 * DAY },
    ];

    const aged = selectAgedOutNewPeople(people, NOW);

    expect(aged).toEqual(['old']);
  });

  it('should NOT age out someone at exactly the 7-day boundary', () => {
    const people = [{ id: 'exactly7', enteredAt: NOW - NEW_CIRCLE_MAX_AGE_DAYS * DAY }];

    const aged = selectAgedOutNewPeople(people, NOW);

    expect(aged).toEqual([]);
  });

  it('should age out one millisecond past the 7-day boundary', () => {
    const people = [{ id: 'justOver', enteredAt: NOW - (NEW_CIRCLE_MAX_AGE_DAYS * DAY + 1) }];

    const aged = selectAgedOutNewPeople(people, NOW);

    expect(aged).toEqual(['justOver']);
  });

  it('should return an empty list when nobody is old enough', () => {
    const people = [
      { id: 'a', enteredAt: NOW - 2 * DAY },
      { id: 'b', enteredAt: NOW },
    ];

    const aged = selectAgedOutNewPeople(people, NOW);

    expect(aged).toEqual([]);
  });

  it('should preserve input order and only include the aged-out ids', () => {
    const people = [
      { id: 'a', enteredAt: NOW - 30 * DAY },
      { id: 'b', enteredAt: NOW - 1 * DAY },
      { id: 'c', enteredAt: NOW - 10 * DAY },
    ];

    const aged = selectAgedOutNewPeople(people, NOW);

    expect(aged).toEqual(['a', 'c']);
  });

  it('should honor a custom maxAgeDays', () => {
    const people = [
      { id: 'twoDays', enteredAt: NOW - 2 * DAY },
      { id: 'sixHours', enteredAt: NOW - DAY / 4 },
    ];

    const aged = selectAgedOutNewPeople(people, NOW, 1);

    expect(aged).toEqual(['twoDays']);
  });

  it('should keep rows with a non-finite or future entry time (bad data is never evicted)', () => {
    const people = [
      { id: 'nan', enteredAt: Number.NaN },
      { id: 'infinity', enteredAt: Number.POSITIVE_INFINITY },
      { id: 'future', enteredAt: NOW + 5 * DAY },
    ];

    const aged = selectAgedOutNewPeople(people, NOW);

    expect(aged).toEqual([]);
  });
});
