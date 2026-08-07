/**
 * Pure logic behind "attach a birthday to an existing friend": ranking the
 * type-ahead matches, validating the month/day/optional-year draft, and naming
 * what a save would actually DO to a person who may already have a birthday.
 * No I/O and no React, so every rule here is unit-tested in isolation and the
 * picker component stays presentation.
 */

import type { BirthdayValue, Person } from '@/data/types';
import { personMatchesQuery } from '@/utils/person-search';

/** Cap on the type-ahead menu, so a multi-thousand roster stays a short list. */
export const MAX_BIRTHDAY_MATCHES = 8;

/** Earliest year the picker accepts — below this it's a typo, not a birth year. */
export const MIN_BIRTHDAY_YEAR = 1900;

const MONTH_LENGTHS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Selectable days in `month`. With NO year February keeps 29 — a Feb-29
 * birthday is real and year-less, and `@/lib/birthdays` already falls it back
 * to Feb 28 in non-leap years. A supplied non-leap year narrows it to 28.
 * Returns 0 for a month outside 1-12.
 */
export function daysInMonth(month: number, year?: number | null): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) return 0;
  if (month === 2 && year != null && !isLeapYear(year)) return 28;
  return MONTH_LENGTHS[month - 1];
}

function byNameThenId(a: Person, b: Person): number {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

/**
 * How well a person's NAME answers `query`, lowest = best. Rank 4 means they
 * only surfaced through a non-name field (phone / email / note / address /
 * family), so every name hit outranks them.
 */
function nameRank(name: string, query: string): number {
  const n = name.trim().toLowerCase();
  if (n === query) return 0;
  if (n.startsWith(query)) return 1;
  if (n.split(/\s+/).some((word) => word.startsWith(query))) return 2;
  if (n.includes(query)) return 3;
  return 4;
}

/**
 * The friends to offer for a birthday, best first, capped at `limit`. Permanently
 * removed (hidden) people are never offered.
 *
 * A BLANK query lists the people still MISSING a birthday, alphabetically — the
 * natural starting worklist for this flow, and the one thing a plain
 * `personMatchesQuery` (which matches everyone on blank) can't give us. Once the
 * user types, the same shared `personMatchesQuery` every other friend-search
 * surface uses does the filtering and matches are ordered by how well the NAME
 * answers the query (see {@link nameRank}), so an exact/prefix hit beats someone
 * who matched on their email. Ties break by name then id for a stable list.
 */
export function rankBirthdayMatches(
  people: readonly Person[],
  query: string,
  limit: number = MAX_BIRTHDAY_MATCHES,
): Person[] {
  const q = query.trim().toLowerCase();
  const candidates = people.filter((p) => !p.hidden);

  if (q === '') {
    return candidates
      .filter((p) => !p.birthday)
      .sort(byNameThenId)
      .slice(0, limit);
  }

  return candidates
    .filter((p) => personMatchesQuery(p, q))
    .sort((a, b) => nameRank(a.name, q) - nameRank(b.name, q) || byNameThenId(a, b))
    .slice(0, limit);
}

/** The picker's in-progress selection. `year` is raw text — blank means "no year". */
export type BirthdayDraft = {
  month: number | null;
  day: number | null;
  year: string;
};

/** Why a draft can't be saved yet, or the normalized value when it can. */
export type BirthdayDraftResult =
  | { ok: true; value: BirthdayValue }
  | { ok: false; reason: 'incomplete' | 'day-out-of-range' | 'bad-year' };

/**
 * Validate + normalize a picker draft into a storable {@link BirthdayValue}.
 * The year is OPTIONAL (blank ⇒ `null`); when supplied it must be a plausible
 * 4-digit year no later than `currentYear`. The day is checked against the
 * month's real length *for that year*, so picking Feb 29 and then typing a
 * non-leap year is rejected rather than silently stored.
 */
export function normalizeBirthdayDraft(
  draft: BirthdayDraft,
  currentYear: number = new Date().getFullYear(),
): BirthdayDraftResult {
  const { month, day } = draft;
  if (month == null || day == null) return { ok: false, reason: 'incomplete' };

  const raw = draft.year.trim();
  let year: number | null = null;
  if (raw !== '') {
    const parsed = Number(raw);
    if (!/^\d{4}$/.test(raw) || parsed < MIN_BIRTHDAY_YEAR || parsed > currentYear) {
      return { ok: false, reason: 'bad-year' };
    }
    year = parsed;
  }

  if (day < 1 || day > daysInMonth(month, year)) return { ok: false, reason: 'day-out-of-range' };
  return { ok: true, value: { month, day, year } };
}

/**
 * What saving `next` would do to a person whose stored birthday is `existing` —
 * so the picker can present an overwrite as an explicit edit ("Update") rather
 * than a silent clobber, and skip a write that changes nothing.
 */
export type BirthdayEditKind = 'add' | 'change' | 'unchanged';

export function describeBirthdayEdit(
  existing: BirthdayValue | undefined,
  next: BirthdayValue,
): BirthdayEditKind {
  if (!existing) return 'add';
  const same =
    existing.month === next.month &&
    existing.day === next.day &&
    (existing.year ?? null) === (next.year ?? null);
  return same ? 'unchanged' : 'change';
}
