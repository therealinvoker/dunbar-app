/**
 * Pure mapping from a tapped notification to an in-app route. Kept free of
 * `expo-notifications` (and any I/O) so it can be unit-tested in isolation; the
 * `useNotificationRouting` hook wires it to the real notification listeners.
 */

/** Route the app opens when a reach-out nudge notification is tapped. */
export const NUDGE_TAP_ROUTE = '/(tabs)/today' as const;

/** Route the app opens when the weekly new-contacts notification is tapped. */
export const NEW_CONTACTS_TAP_ROUTE = '/(tabs)/circles' as const;

/**
 * Identifier of the grouped daily "rhythm" reminder ("N people are due for a
 * catch-up"). A single repeating notification (not per-person), so it needs only
 * one stable id. Tapping it opens Today — the reconnect surface — which is also
 * the default route, but it is matched explicitly here so the intent is tested
 * and can't silently drift.
 */
export const RHYTHM_REMINDER_ID = 'dunbar-rhythm-reminder';

/**
 * Identifier of the repeating weekly "new contacts to sort" notification. Lives
 * here (not in `notifications.ts`) so this pure routing module can recognise the
 * tap without importing expo-notifications, and so the scheduler reuses the
 * same constant.
 */
export const WEEKLY_NEW_CONTACTS_ID = 'dunbar-weekly-new-contacts';

/**
 * Identifier prefix for per-person birthday reminders. Each birthday
 * notification is scheduled as `dunbar-birthday-<personId>` so a tap can be
 * routed straight to that person's detail without importing expo-notifications
 * here, and so the scheduler can find + cancel them by prefix.
 */
export const BIRTHDAY_NOTIFICATION_PREFIX = 'dunbar-birthday-';

/** Build a birthday notification identifier for a person. */
export function birthdayNotificationId(personId: string): string {
  return `${BIRTHDAY_NOTIFICATION_PREFIX}${personId}`;
}

/** The person id embedded in a birthday notification id, or null if it isn't one. */
export function personIdFromBirthdayNotificationId(identifier: string): string | null {
  return identifier.startsWith(BIRTHDAY_NOTIFICATION_PREFIX)
    ? identifier.slice(BIRTHDAY_NOTIFICATION_PREFIX.length)
    : null;
}

/** The subset of an expo-notifications response this logic depends on. */
export type TappedNotificationResponse = {
  notification: { request: { identifier: string } };
} | null | undefined;

/**
 * Resolve the route for a tapped notification: a birthday reminder opens that
 * person's detail, the weekly new-contacts summary opens Circles (to triage the
 * New circle), and every other tap opens Today (the daily reach-out nudge).
 * Returns null when there is no response to act on (e.g. an ordinary launch with
 * no notification tap).
 */
export function routeForNotificationResponse(response: TappedNotificationResponse): string | null {
  if (!response) return null;
  const identifier = response.notification.request.identifier;
  const birthdayPersonId = personIdFromBirthdayNotificationId(identifier);
  if (birthdayPersonId) return `/person/${birthdayPersonId}`;
  if (identifier === WEEKLY_NEW_CONTACTS_ID) return NEW_CONTACTS_TAP_ROUTE;
  if (identifier === RHYTHM_REMINDER_ID) return NUDGE_TAP_ROUTE;
  return NUDGE_TAP_ROUTE;
}
