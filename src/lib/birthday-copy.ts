/**
 * Copy for the birthday reminder local notification. Pure and deterministic so
 * it can be unit-tested in isolation and so the scheduler (which runs outside
 * React in `@/lib/birthday-notifications`) can build the content from a name
 * without any I/O. Uses the app's warm, low-pressure voice (see `nudge-copy`).
 */

import { firstNameOf } from '@/lib/broadcast';

export type BirthdayNotification = {
  title: string;
  body: string;
};

/** The single body line, identical for every birthday reminder. */
export const BIRTHDAY_BODY = 'A quick hello would make their day.';

/**
 * Build the birthday reminder content, name-dropping the person's first name.
 * Falls back gracefully via `firstNameOf` when the name is empty/odd.
 */
export function buildBirthdayNotification(name: string): BirthdayNotification {
  const first = firstNameOf(name);
  return {
    title: `🎂 It's ${first}'s birthday today`,
    body: BIRTHDAY_BODY,
  };
}
