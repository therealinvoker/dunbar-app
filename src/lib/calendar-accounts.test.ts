/// <reference types="jest" />

import {
  addOrUpdateCalendarAccount,
  calendarAccountsSubtitle,
  parseCalendarAccounts,
  serializeCalendarAccounts,
  type CalendarAccount,
} from './calendar-accounts';

describe('parseCalendarAccounts', () => {
  it('should return an empty list for missing or blank values', () => {
    const empty = parseCalendarAccounts(undefined);
    const blank = parseCalendarAccounts('   ');

    expect(empty).toEqual([]);
    expect(blank).toEqual([]);
  });

  it('should parse a JSON list of accounts', () => {
    const raw = JSON.stringify([
      { email: 'a@gmail.com', message: 'Sorted 4 people from your meetings' },
      { email: 'b@work.com', message: 'Connected' },
    ]);

    const accounts = parseCalendarAccounts(raw);

    expect(accounts).toEqual([
      { email: 'a@gmail.com', message: 'Sorted 4 people from your meetings' },
      { email: 'b@work.com', message: 'Connected' },
    ]);
  });

  it('should lower-case emails and tolerate missing fields', () => {
    const raw = JSON.stringify([{ email: 'MixedCase@Gmail.com' }, { message: 'no email' }]);

    const accounts = parseCalendarAccounts(raw);

    expect(accounts).toEqual([
      { email: 'mixedcase@gmail.com', message: '' },
      { email: '', message: 'no email' },
    ]);
  });

  it('should migrate a legacy single-string marker to one anonymous account', () => {
    const accounts = parseCalendarAccounts('Sorted 12 people from your meetings');

    expect(accounts).toEqual([{ email: '', message: 'Sorted 12 people from your meetings' }]);
  });
});

describe('serializeCalendarAccounts', () => {
  it('should round-trip through parse', () => {
    const accounts: CalendarAccount[] = [{ email: 'a@gmail.com', message: 'hi' }];

    const roundTripped = parseCalendarAccounts(serializeCalendarAccounts(accounts));

    expect(roundTripped).toEqual(accounts);
  });
});

describe('addOrUpdateCalendarAccount', () => {
  it('should append a new account', () => {
    const result = addOrUpdateCalendarAccount([{ email: 'a@gmail.com', message: 'first' }], {
      email: 'b@work.com',
      message: 'second',
    });

    expect(result).toEqual([
      { email: 'a@gmail.com', message: 'first' },
      { email: 'b@work.com', message: 'second' },
    ]);
  });

  it('should update the message of an existing account matched by email', () => {
    const result = addOrUpdateCalendarAccount([{ email: 'a@gmail.com', message: 'old' }], {
      email: 'A@Gmail.com',
      message: 'refreshed',
    });

    expect(result).toEqual([{ email: 'a@gmail.com', message: 'refreshed' }]);
  });

  it('should upgrade a legacy anonymous entry when a real email is first learned', () => {
    const result = addOrUpdateCalendarAccount([{ email: '', message: 'legacy summary' }], {
      email: 'a@gmail.com',
      message: 'Sorted 4 people from your meetings',
    });

    expect(result).toEqual([{ email: 'a@gmail.com', message: 'Sorted 4 people from your meetings' }]);
  });
});

describe('calendarAccountsSubtitle', () => {
  it('should be undefined with no accounts', () => {
    const subtitle = calendarAccountsSubtitle([]);

    expect(subtitle).toBeUndefined();
  });

  it('should show the single account message', () => {
    const subtitle = calendarAccountsSubtitle([
      { email: 'a@gmail.com', message: 'Sorted 4 people from your meetings' },
    ]);

    expect(subtitle).toBe('Sorted 4 people from your meetings');
  });

  it('should summarize multiple accounts with a count and emails', () => {
    const subtitle = calendarAccountsSubtitle([
      { email: 'a@gmail.com', message: 'x' },
      { email: 'b@work.com', message: 'y' },
    ]);

    expect(subtitle).toBe('2 Google accounts · a@gmail.com, b@work.com');
  });
});
