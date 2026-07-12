/**
 * Copy for the weekly "new contacts to sort" local notification. Pure and
 * deterministic so it can be unit-tested in isolation and so the scheduler
 * (which runs outside React in `notifications.ts`) can build the content from a
 * count without any I/O.
 */

export type NewContactsNotification = {
  title: string;
  body: string;
};

/**
 * Build the weekly notification content from the current new-contact count.
 * Returns null for a non-positive (or non-finite) count so the caller CANCELS
 * the notification instead of ever firing a "0 new contacts" nudge. Handles
 * singular/plural wording for one vs many.
 */
export function buildNewContactsNotification(count: number): NewContactsNotification | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  const n = Math.floor(count);
  if (n === 1) {
    return {
      title: '1 new contact this week',
      body: 'Tap to sort them into a circle.',
    };
  }
  return {
    title: `${n} new contacts this week`,
    body: 'Tap to sort them into circles.',
  };
}
