/**
 * Pure mapping from a tapped notification to an in-app route. Kept free of
 * `expo-notifications` (and any I/O) so it can be unit-tested in isolation; the
 * `useNotificationRouting` hook wires it to the real notification listeners.
 */

/** Route the app opens when a reach-out nudge notification is tapped. */
export const NUDGE_TAP_ROUTE = '/(tabs)/today' as const;

/** The subset of an expo-notifications response this logic depends on. */
export type TappedNotificationResponse = {
  notification: { request: { identifier: string } };
} | null | undefined;

/**
 * Resolve the route for a tapped notification. Dunbar only sends the daily
 * reach-out nudge, so any tap opens Today; returns null when there is no
 * response to act on (e.g. an ordinary launch with no notification tap).
 */
export function routeForNotificationResponse(
  response: TappedNotificationResponse,
): typeof NUDGE_TAP_ROUTE | null {
  return response ? NUDGE_TAP_ROUTE : null;
}
