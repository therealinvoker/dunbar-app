/// <reference types="jest" />
import {
  cadenceLabel,
  calendarDaysBetween,
  formatRelative,
  isNumericOnlyName,
  isReachedOutToday,
  prettifyLocalPartName,
  relativeDayLabel,
} from './format';

/** Local-time timestamp for a given calendar date + clock, so tests are deterministic. */
const at = (y: number, mo: number, d: number, h = 0, min = 0): number =>
  new Date(y, mo - 1, d, h, min, 0, 0).getTime();

describe('formatRelative', () => {
  it('should say "today" for an instant earlier on the same calendar day', () => {
    const result = formatRelative(at(2026, 7, 2, 8, 0), at(2026, 7, 2, 21, 0));

    expect(result).toBe('today');
  });

  it('should say "yesterday" for a <24h span that crosses local midnight', () => {
    const result = formatRelative(at(2026, 7, 1, 20, 0), at(2026, 7, 2, 9, 0));

    expect(result).toBe('yesterday');
  });

  it('should count LOCAL calendar days, matching relativeDayLabel on the same instant', () => {
    // A touchpoint dated ~2.5 elapsed 24h-blocks ago but spanning 3 local dates:
    // the old daysSince-floor said "2d ago" while the card said "3 days ago".
    // Both must now agree on 3.
    const past = at(2026, 6, 29, 10, 0);
    const now = at(2026, 7, 2, 6, 0);

    const compact = formatRelative(past, now);
    const cardLabel = relativeDayLabel(past, now);

    expect(compact).toBe('3d ago');
    expect(cardLabel).toBe('3 days ago');
    expect(calendarDaysBetween(past, now)).toBe(3);
  });
});

describe('calendarDaysBetween', () => {
  it('should return 0 for two instants on the same calendar day', () => {
    const result = calendarDaysBetween(at(2026, 7, 2, 8, 0), at(2026, 7, 2, 23, 59));

    expect(result).toBe(0);
  });

  it('should return 1 for a <24h span that crosses local midnight', () => {
    const result = calendarDaysBetween(at(2026, 7, 1, 20, 0), at(2026, 7, 2, 9, 0));

    expect(result).toBe(1);
  });

  it('should count whole calendar days regardless of clock time', () => {
    const result = calendarDaysBetween(at(2026, 6, 30, 23, 30), at(2026, 7, 2, 0, 15));

    expect(result).toBe(2);
  });

  it('should treat an exact-midnight boundary as a full calendar day', () => {
    const result = calendarDaysBetween(at(2026, 7, 1, 0, 0), at(2026, 7, 2, 0, 0));

    expect(result).toBe(1);
  });

  it('should clamp a future timestamp to 0', () => {
    const result = calendarDaysBetween(at(2026, 7, 3, 9, 0), at(2026, 7, 2, 9, 0));

    expect(result).toBe(0);
  });
});

describe('isReachedOutToday', () => {
  it('should be true for a real contact earlier on the same calendar day', () => {
    const result = isReachedOutToday(at(2026, 7, 2, 8, 0), true, at(2026, 7, 2, 21, 0));

    expect(result).toBe(true);
  });

  it('should be true at an exact-midnight boundary reach-out (start of today)', () => {
    const result = isReachedOutToday(at(2026, 7, 2, 0, 0), true, at(2026, 7, 2, 9, 0));

    expect(result).toBe(true);
  });

  it('should be false for a real contact made yesterday', () => {
    const result = isReachedOutToday(at(2026, 7, 1, 20, 0), true, at(2026, 7, 2, 9, 0));

    expect(result).toBe(false);
  });

  it('should be false for a placeholder anchor added today (no real contact)', () => {
    const result = isReachedOutToday(at(2026, 7, 2, 8, 0), false, at(2026, 7, 2, 21, 0));

    expect(result).toBe(false);
  });
});

describe('relativeDayLabel', () => {
  it('should say "today" for a contact a few minutes ago on the same day', () => {
    const result = relativeDayLabel(at(2026, 7, 2, 8, 30), at(2026, 7, 2, 8, 45));

    expect(result).toBe('today');
  });

  it('should say "yesterday" for a late-yesterday contact seen this morning (the core bug)', () => {
    const result = relativeDayLabel(at(2026, 7, 1, 20, 0), at(2026, 7, 2, 9, 0));

    expect(result).toBe('yesterday');
  });

  it('should say "2 days ago" for a two-calendar-day gap', () => {
    const result = relativeDayLabel(at(2026, 6, 30, 12, 0), at(2026, 7, 2, 9, 0));

    expect(result).toBe('2 days ago');
  });

  it('should say "yesterday" at an exact-midnight boundary', () => {
    const result = relativeDayLabel(at(2026, 7, 1, 0, 0), at(2026, 7, 2, 0, 0));

    expect(result).toBe('yesterday');
  });

  it('should clamp a future timestamp to "today"', () => {
    const result = relativeDayLabel(at(2026, 7, 3, 9, 0), at(2026, 7, 2, 9, 0));

    expect(result).toBe('today');
  });
});

describe('cadenceLabel', () => {
  it('should say "Daily" for a 1-day interval', () => {
    const result = cadenceLabel(1);

    expect(result).toBe('Daily');
  });

  it('should say "Weekly" for a 7-day interval', () => {
    const result = cadenceLabel(7);

    expect(result).toBe('Weekly');
  });

  it('should say "Every 14 days" for a 14-day interval (days wording, not "biweekly")', () => {
    const result = cadenceLabel(14);

    expect(result).toBe('Every 14 days');
  });

  it('should say "Monthly" for a 30- or 31-day interval', () => {
    const result30 = cadenceLabel(30);
    const result31 = cadenceLabel(31);

    expect(result30).toBe('Monthly');
    expect(result31).toBe('Monthly');
  });

  it('should say "Every N days" for a general interval', () => {
    const result3 = cadenceLabel(3);
    const result90 = cadenceLabel(90);

    expect(result3).toBe('Every 3 days');
    expect(result90).toBe('Every 90 days');
  });

  it('should say "Never" for a zero or negative interval', () => {
    const resultZero = cadenceLabel(0);
    const resultNegative = cadenceLabel(-5);

    expect(resultZero).toBe('Never');
    expect(resultNegative).toBe('Never');
  });
});

describe('prettifyLocalPartName', () => {
  it('should split a dotted local-part into a spaced, title-cased name', () => {
    const result = prettifyLocalPartName('leah.vanidestine');

    expect(result).toBe('Leah Vanidestine');
  });

  it('should title-case each part of a dotted local-part', () => {
    const result = prettifyLocalPartName('lindsay.staniforth');

    expect(result).toBe('Lindsay Staniforth');
  });

  it('should split on an underscore separator', () => {
    const result = prettifyLocalPartName('first_last');

    expect(result).toBe('First Last');
  });

  it('should drop digits and symbols from each part', () => {
    const result = prettifyLocalPartName('john.doe2024');

    expect(result).toBe('John Doe');
  });

  it('should leave an already-spaced name unchanged', () => {
    const result = prettifyLocalPartName('Sasha Krasnov');

    expect(result).toBe('Sasha Krasnov');
  });

  it('should leave a single-word handle unchanged', () => {
    const result = prettifyLocalPartName('madonna');

    expect(result).toBe('madonna');
  });

  it('should leave a single non-splittable token unchanged', () => {
    const result = prettifyLocalPartName('noreply');

    expect(result).toBe('noreply');
  });

  it('should leave a value containing an "@" unchanged', () => {
    const result = prettifyLocalPartName('leah.vanidestine@example.com');

    expect(result).toBe('leah.vanidestine@example.com');
  });
});

describe('isNumericOnlyName', () => {
  it('should treat a bare phone number as numeric-only', () => {
    const result = isNumericOnlyName('16042395733');

    expect(result).toBe(true);
  });

  it('should treat a formatted phone number as numeric-only', () => {
    const result = isNumericOnlyName('+1 (604) 239-5733');

    expect(result).toBe(true);
  });

  it('should keep a plain name with letters', () => {
    const result = isNumericOnlyName('John');

    expect(result).toBe(false);
  });

  it('should keep a name that mixes letters and digits', () => {
    const result = isNumericOnlyName('John 2');

    expect(result).toBe(false);
  });

  it('should treat an empty string as numeric-only', () => {
    const result = isNumericOnlyName('');

    expect(result).toBe(true);
  });

  it('should treat a whitespace-only string as numeric-only', () => {
    const result = isNumericOnlyName('   ');

    expect(result).toBe(true);
  });

  it('should keep a non-latin name that has no ASCII letters', () => {
    const result = isNumericOnlyName('李伟');

    expect(result).toBe(false);
  });
});
