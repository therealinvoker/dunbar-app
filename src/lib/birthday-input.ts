import type { BirthdayValue } from '@/data/types';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * Human label for a stored birthday, e.g. "March 14" or "March 14, 1990".
 * Returns an empty string for a missing/invalid month so callers can show a
 * placeholder instead.
 */
export function formatBirthday(birthday: BirthdayValue | undefined): string {
  if (!birthday || birthday.month < 1 || birthday.month > 12) return '';
  const month = MONTH_NAMES[birthday.month - 1];
  const base = `${month} ${birthday.day}`;
  return birthday.year ? `${base}, ${birthday.year}` : base;
}

/**
 * Editable `M/D` or `M/D/Y` string for prefilling the birthday input dialog.
 * Empty for a missing/invalid birthday.
 */
export function formatBirthdayInput(birthday: BirthdayValue | undefined): string {
  if (!birthday || birthday.month < 1 || birthday.month > 12) return '';
  const base = `${birthday.month}/${birthday.day}`;
  return birthday.year ? `${base}/${birthday.year}` : base;
}

/**
 * PURE: parse a free-text birthday entry into a {@link BirthdayValue}. Accepts
 * `M/D` or `M/D/Y` (also tolerant of `-` or `.` separators), validating month
 * 1-12 and day 1-31. Year is optional; a 2-digit year is expanded to 19xx/20xx.
 * Returns `null` for anything unparseable/out of range so the caller can ignore
 * it rather than store garbage.
 */
export function parseBirthdayInput(raw: string): BirthdayValue | null {
  const parts = raw
    .trim()
    .split(/[/\-.]/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length < 2) return null;

  const month = Number(parts[0]);
  const day = Number(parts[1]);
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;

  let year: number | null = null;
  if (parts.length >= 3 && parts[2]) {
    const y = Number(parts[2]);
    if (Number.isInteger(y) && y > 0) {
      // Expand a 2-digit year: <= current 2-digit year → 20xx, else 19xx.
      if (y < 100) {
        const pivot = new Date().getFullYear() % 100;
        year = y <= pivot ? 2000 + y : 1900 + y;
      } else {
        year = y;
      }
    }
  }

  return { month, day, year };
}
