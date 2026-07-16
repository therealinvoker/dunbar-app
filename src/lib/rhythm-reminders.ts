/**
 * Pure Rhythm-reminder logic — no I/O, so every rule here is unit-tested in
 * isolation.
 *
 * Mirrors the birthday selection module (`@/lib/birthdays`) but for the
 * reach-out rhythm: given people (with their circle + rhythm anchor) plus the
 * user's scope settings, it decides who is currently DUE or OVERDUE for a
 * catch-up within the selected circles. The "who is drifting" decision is NOT
 * re-implemented here — it reuses `isDrifting` / `rhythmProgress` from
 * `@/lib/rhythm`, the single source of truth also behind the Today deck, the
 * Insights drifting count, and the daily nudge name-drop. The runtime wrapper
 * (`@/lib/rhythm-notifications`) wires this to expo-notifications + the
 * repository.
 *
 * Reminder model: a SINGLE grouped daily reminder ("N people are due for a
 * catch-up"), not one notification per person — deliberately low-pressure. This
 * module produces the ordered, de-duplicated, capped set of due people the
 * scheduler counts and name-drops from.
 */

import { type CircleScope, isCircleIncluded } from '@/lib/circle-scope';
import { isDrifting, type RhythmInput, rhythmProgress } from '@/lib/rhythm';

/** Default reminder time: 6:00pm local — an evening "reach out" window that sits
 * clear of the morning birthday reminder / daily nudge. */
export const RHYTHM_DEFAULT_HOUR = 18;

/**
 * Upper bound on the due people we bother materialising each sync. The grouped
 * reminder only ever name-drops the first couple and shows a total count, so we
 * never need the whole (potentially large) drifting set — the soonest/most
 * urgent are enough. Mirrors the birthday path's schedule cap in spirit.
 */
export const RHYTHM_SELECT_CAP = 50;

/** The minimal person shape the rhythm reminder reasons about. */
export type RhythmReminderCandidate = RhythmInput & { id: string; name: string };

export type RhythmReminderSettings = {
  enabled: boolean;
  /** local hour (0-23) the grouped reminder fires */
  hour: number;
  scope: CircleScope;
};

/**
 * The in-scope people who are currently DUE or OVERDUE for a reach-out, most
 * urgent first, de-duplicated by id and capped at `cap`.
 *
 * "Due or overdue" reuses `isDrifting` (rhythm progress ≥ the nudge threshold),
 * exactly the definition the drifting list / count / daily nudge use, so the
 * reminder can never disagree with the rest of the app. Circle inclusion uses
 * the shared default (everything except the terminal Network group and the
 * intake New inbox, unless explicitly overridden). Returns [] when disabled.
 */
export function selectDueForRhythm(
  people: RhythmReminderCandidate[],
  settings: RhythmReminderSettings,
  opts: { cap?: number } = {},
): RhythmReminderCandidate[] {
  if (!settings.enabled) return [];
  const cap = opts.cap ?? RHYTHM_SELECT_CAP;

  const seen = new Set<string>();
  const due: RhythmReminderCandidate[] = [];
  for (const p of people) {
    if (seen.has(p.id)) continue;
    if (!isCircleIncluded(p.circle, settings.scope)) continue;
    if (!isDrifting(p)) continue;
    seen.add(p.id);
    due.push(p);
  }
  due.sort((a, b) => rhythmProgress(b) - rhythmProgress(a) || a.id.localeCompare(b.id));
  return due.slice(0, cap);
}
