/**
 * Pure selection logic for ageing people out of the intake ("New") circle.
 *
 * Brand-new device contacts land in the "New" circle for triage. If the user
 * doesn't file them within a week they should stop cluttering the intake list
 * and fall into the unsorted "Network" group. This module holds ONLY the
 * side-effect-free "who is too old?" decision so it can be unit-tested in
 * isolation; the repository owns the actual move (see `ageOutNewPeople`).
 */

import { DAY_MS } from '@/lib/rhythm';

/** Default max time a person may sit in the "New" circle before ageing out. */
export const NEW_CIRCLE_MAX_AGE_DAYS = 7;

/** A candidate for age-out: the entry time into the "New" circle. */
export type NewCircleMember = {
  id: string;
  /**
   * Epoch ms the person entered the "New" circle (their `entered_new_at`, or
   * `created_at` for rows that predate that column / were imported straight in).
   */
  enteredAt: number;
};

/**
 * PURE: the ids of "New"-circle members that have been there for MORE than
 * `maxAgeDays` and should move to Network. Boundary is strict — a person at
 * exactly `maxAgeDays` is NOT aged out yet (they cross over the following ms).
 * Rows with a missing/non-finite/future `enteredAt` are treated as fresh and
 * kept, so bad data never silently evicts someone.
 */
export function selectAgedOutNewPeople(
  people: readonly NewCircleMember[],
  now: number,
  maxAgeDays: number = NEW_CIRCLE_MAX_AGE_DAYS,
): string[] {
  const maxAgeMs = maxAgeDays * DAY_MS;
  const out: string[] = [];
  for (const p of people) {
    if (!Number.isFinite(p.enteredAt)) continue;
    if (now - p.enteredAt > maxAgeMs) out.push(p.id);
  }
  return out;
}
