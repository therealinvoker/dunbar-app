/// <reference types="jest" />
import { formatBirthday, formatBirthdayInput, parseBirthdayInput } from './birthday-input';

describe('parseBirthdayInput', () => {
  it('should parse a month/day pair with no year', () => {
    const parsed = parseBirthdayInput('3/14');

    expect(parsed).toEqual({ month: 3, day: 14, year: null });
  });

  it('should parse a full month/day/year date', () => {
    const parsed = parseBirthdayInput('12/25/1990');

    expect(parsed).toEqual({ month: 12, day: 25, year: 1990 });
  });

  it('should tolerate dash and dot separators', () => {
    const dash = parseBirthdayInput('7-4');
    const dot = parseBirthdayInput('7.4.1988');

    expect(dash).toEqual({ month: 7, day: 4, year: null });
    expect(dot).toEqual({ month: 7, day: 4, year: 1988 });
  });

  it('should expand a two-digit year around the current-century pivot', () => {
    const past = parseBirthdayInput('1/1/95');
    const recent = parseBirthdayInput('1/1/05');

    expect(past?.year).toBe(1995);
    expect(recent?.year).toBe(2005);
  });

  it('should reject an out-of-range month or day', () => {
    const badMonth = parseBirthdayInput('13/1');
    const badDay = parseBirthdayInput('2/40');

    expect(badMonth).toBeNull();
    expect(badDay).toBeNull();
  });

  it('should return null for an unparseable entry', () => {
    const empty = parseBirthdayInput('');
    const words = parseBirthdayInput('sometime in spring');

    expect(empty).toBeNull();
    expect(words).toBeNull();
  });
});

describe('formatBirthday', () => {
  it('should format month and day without a year', () => {
    const label = formatBirthday({ month: 3, day: 14, year: null });

    expect(label).toBe('March 14');
  });

  it('should include the year when present', () => {
    const label = formatBirthday({ month: 12, day: 25, year: 1990 });

    expect(label).toBe('December 25, 1990');
  });

  it('should return an empty string for a missing or invalid birthday', () => {
    const missing = formatBirthday(undefined);
    const invalid = formatBirthday({ month: 0, day: 5, year: null });

    expect(missing).toBe('');
    expect(invalid).toBe('');
  });
});

describe('formatBirthdayInput', () => {
  it('should round-trip through parseBirthdayInput', () => {
    const value = { month: 6, day: 9, year: 2001 };

    const roundTripped = parseBirthdayInput(formatBirthdayInput(value));

    expect(roundTripped).toEqual(value);
  });

  it('should omit the year when absent', () => {
    const input = formatBirthdayInput({ month: 6, day: 9, year: null });

    expect(input).toBe('6/9');
  });
});
