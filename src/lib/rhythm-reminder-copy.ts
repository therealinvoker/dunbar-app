/**
 * Copy for the grouped Rhythm reminder local notification. Pure and
 * deterministic so it can be unit-tested in isolation and so the scheduler
 * (which runs outside React in `@/lib/rhythm-notifications`) can build the
 * content from a set of due names without any I/O. Uses the app's warm,
 * low-pressure voice (see `nudge-copy` / `birthday-copy`).
 */

import { firstNameOf } from '@/lib/broadcast';

export type RhythmReminder = {
  title: string;
  body: string;
};

/** The single body line, identical for every rhythm reminder. */
export const RHYTHM_REMINDER_BODY = 'A quick hello keeps you in rhythm.';

/**
 * Build the grouped rhythm reminder content from the due people's names, ordered
 * most-urgent first. Name-drops one or two friends for the small cases and
 * collapses to a count once there are three or more, so the reminder stays a
 * single gentle nudge rather than a wall of names. Returns null when nobody is
 * due (the scheduler cancels the reminder rather than firing "0 people").
 */
export function buildRhythmReminder(dueNames: string[]): RhythmReminder | null {
  const count = dueNames.length;
  if (count === 0) return null;

  const first = firstNameOf(dueNames[0]!);
  if (count === 1) {
    return { title: `Time for a hello to ${first}`, body: RHYTHM_REMINDER_BODY };
  }
  if (count === 2) {
    const second = firstNameOf(dueNames[1]!);
    return { title: `${first} and ${second} are due for a catch-up`, body: RHYTHM_REMINDER_BODY };
  }
  return { title: `${count} people are due for a catch-up`, body: RHYTHM_REMINDER_BODY };
}
