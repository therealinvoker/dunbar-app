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
 * Route a birthday reminder opens: the Today tab. Today's birthday people lead
 * the daily deck as birthday cards (see `selectBirthdaysToday`), and Today is the
 * canonical surface for *today's* birthdays — so a tap lands where the celebrant
 * is actionable rather than on the Insights *upcoming* (next-30-days) list. When
 * the reminder carries a `focusPerson` payload (the day's first celebrant, from
 * `syncBirthdayNotifications`), Today opens focused on that person's card via the
 * same `?focusPerson=<id>` query the daily nudge uses.
 */
export const BIRTHDAYS_TAP_ROUTE = '/(tabs)/today' as const;

/**
 * Identifier of the repeating weekly "new contacts to sort" notification. Lives
 * here (not in `notifications.ts`) so this pure routing module can recognise the
 * tap without importing expo-notifications, and so the scheduler reuses the
 * same constant.
 */
export const WEEKLY_NEW_CONTACTS_ID = 'dunbar-weekly-new-contacts';

/**
 * Legacy identifier prefix for the old PER-PERSON birthday reminders, scheduled
 * as `dunbar-birthday-<personId>`. Kept so installs upgrading from that scheme
 * still recognise + cancel any stale reminders and route their taps correctly.
 */
export const BIRTHDAY_NOTIFICATION_PREFIX = 'dunbar-birthday-';

/**
 * Identifier prefix for the current COALESCED, one-per-day birthday reminders,
 * scheduled as `dunbar-birthdays-<YYYY-MM-DD>` (note the trailing 's', which
 * distinguishes it from the legacy per-person `dunbar-birthday-<id>`).
 */
export const GROUPED_BIRTHDAY_NOTIFICATION_PREFIX = 'dunbar-birthdays-';

/**
 * Shared stem matching BOTH birthday id shapes above (`dunbar-birthday-…` and
 * `dunbar-birthdays-…`). The scheduler filters on this to cancel legacy
 * per-person reminders AND the new grouped ones in one pass, and routing uses it
 * to send any birthday tap to Insights.
 */
export const BIRTHDAY_NOTIFICATION_STEM = 'dunbar-birthday';

/** Build a legacy per-person birthday notification identifier. */
export function birthdayNotificationId(personId: string): string {
  return `${BIRTHDAY_NOTIFICATION_PREFIX}${personId}`;
}

/** Build a coalesced (one-per-day) birthday notification identifier for a local date key. */
export function groupedBirthdayNotificationId(dateKey: string): string {
  return `${GROUPED_BIRTHDAY_NOTIFICATION_PREFIX}${dateKey}`;
}

/** Whether an identifier is any birthday reminder (legacy per-person or grouped). */
export function isBirthdayNotificationId(identifier: string): boolean {
  return identifier.startsWith(BIRTHDAY_NOTIFICATION_STEM);
}

/** The subset of an expo-notifications response this logic depends on. */
export type TappedNotificationResponse = {
  notification: {
    request: {
      identifier: string;
      /** Local-notification payload; the daily nudge may carry `focusPerson`. */
      content?: { data?: Record<string, unknown> | null } | null;
    };
  };
} | null | undefined;

/**
 * Resolve the route for a tapped notification: the weekly new-contacts summary
 * opens Circles (to triage the New circle); every other tap opens Today — both
 * the daily reach-out nudge AND any birthday reminder (the grouped id, or a
 * legacy per-person id from a prior install), since today's birthday people lead
 * the Today deck. When the tap carries a `focusPerson` payload — the daily
 * nudge's zero-due high-signal fallback, or a birthday reminder's celebrant —
 * Today opens focused on THAT person's card via a query param. Returns null when
 * there is no response to act on (e.g. an ordinary launch with no notification
 * tap).
 */
export function routeForNotificationResponse(response: TappedNotificationResponse): string | null {
  if (!response) return null;
  const { identifier, content } = response.notification.request;
  if (identifier === WEEKLY_NEW_CONTACTS_ID) return NEW_CONTACTS_TAP_ROUTE;
  // Birthday reminders and the daily nudge both land on Today; the shared
  // constants document that intent even though they resolve to the same tab.
  const base = isBirthdayNotificationId(identifier) ? BIRTHDAYS_TAP_ROUTE : NUDGE_TAP_ROUTE;
  const focusPerson = content?.data?.focusPerson;
  if (typeof focusPerson === 'string' && focusPerson.length > 0) {
    return `${base}?focusPerson=${encodeURIComponent(focusPerson)}`;
  }
  return base;
}
