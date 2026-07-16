/**
 * Copy for the birthday reminder local notification + the in-app "Send wishes"
 * happy-birthday message. Pure and deterministic so it can be unit-tested in
 * isolation and so the scheduler (which runs outside React in
 * `@/lib/birthday-notifications`) can build content from names without any I/O.
 * Uses the app's warm, low-pressure voice (see `nudge-copy`).
 */

import { firstNameOf, personalize } from '@/lib/broadcast';

export type BirthdayNotification = {
  title: string;
  body: string;
};

/** The single body line, identical for every birthday reminder. */
export const BIRTHDAY_BODY = 'A quick hello would make their day.';

/**
 * The "who has a birthday" phrase for a coalesced reminder, first-name only:
 * one name reads "It's Alice's birthday"; two read "Alice and Bob"; three or
 * more read "Alice, Bob and N more". Falls back gracefully via `firstNameOf`.
 */
function birthdayNamesPhrase(names: string[]): string {
  const firsts = names.map(firstNameOf);
  if (firsts.length <= 1) return `It's ${firstNameOf(names[0] ?? '')}'s birthday`;
  if (firsts.length === 2) return `${firsts[0]} and ${firsts[1]}`;
  return `${firsts[0]}, ${firsts[1]} and ${firsts.length - 2} more`;
}

/**
 * Build the ONE-per-day coalesced birthday reminder content. A single birthday
 * keeps the personal "It's Alice's birthday" phrasing; multiple birthdays on the
 * same day are grouped into "Alice and Bob" / "Alice, Bob and N more have
 * birthdays today". Tapping it opens Insights ▸ Birthdays (see
 * `notification-routing`).
 */
export function buildBirthdaysNotification(names: string[]): BirthdayNotification {
  const phrase = birthdayNamesPhrase(names);
  const title = names.length <= 1 ? `🎂 ${phrase}` : `🎂 ${phrase} have birthdays today`;
  return { title, body: BIRTHDAY_BODY };
}

/** The subject line for an emailed birthday wish. */
export const BIRTHDAY_WISH_SUBJECT = 'Happy birthday!';

/**
 * A short, warm prefilled happy-birthday message, name-dropping the recipient's
 * first name via the shared `{firstname}` personalization (so it reads right
 * even for odd/empty names). Used by the Insights ▸ Birthdays "Send wishes" /
 * "Wish all" actions to prefill the SMS / Mail composer.
 */
export function buildBirthdayWish(name: string): string {
  return personalize(
    'Happy birthday, {firstname}! 🎉 Hope your day is wonderful — thinking of you.',
    name,
  );
}
