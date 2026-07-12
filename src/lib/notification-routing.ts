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
 * Identifier of the repeating weekly "new contacts to sort" notification. Lives
 * here (not in `notifications.ts`) so this pure routing module can recognise the
 * tap without importing expo-notifications, and so the scheduler reuses the
 * same constant.
 */
export const WEEKLY_NEW_CONTACTS_ID = 'dunbar-weekly-new-contacts';

/** The subset of an expo-notifications response this logic depends on. */
export type TappedNotificationResponse = {
  notification: { request: { identifier: string } };
} | null | undefined;

/**
 * Resolve the route for a tapped notification: the weekly new-contacts summary
 * opens Circles (to triage the New circle), every other tap opens Today (the
 * daily reach-out nudge). Returns null when there is no response to act on
 * (e.g. an ordinary launch with no notification tap).
 */
export function routeForNotificationResponse(
  response: TappedNotificationResponse,
): typeof NUDGE_TAP_ROUTE | typeof NEW_CONTACTS_TAP_ROUTE | null {
  if (!response) return null;
  if (response.notification.request.identifier === WEEKLY_NEW_CONTACTS_ID) {
    return NEW_CONTACTS_TAP_ROUTE;
  }
  return NUDGE_TAP_ROUTE;
}
