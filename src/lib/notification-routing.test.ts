/// <reference types="jest" />
import {
  BIRTHDAYS_TAP_ROUTE,
  birthdayNotificationId,
  groupedBirthdayNotificationId,
  isBirthdayNotificationId,
  NEW_CONTACTS_TAP_ROUTE,
  NUDGE_TAP_ROUTE,
  routeForNotificationResponse,
  WEEKLY_NEW_CONTACTS_ID,
} from './notification-routing';

describe('routeForNotificationResponse', () => {
  it('should route a tapped nudge to the Today tab', () => {
    const route = routeForNotificationResponse({
      notification: { request: { identifier: 'dunbar-daily-nudge' } },
    });

    expect(route).toBe(NUDGE_TAP_ROUTE);
    expect(route).toBe('/(tabs)/today');
  });

  it('should route the weekly new-contacts notification to the Circles tab', () => {
    const route = routeForNotificationResponse({
      notification: { request: { identifier: WEEKLY_NEW_CONTACTS_ID } },
    });

    expect(route).toBe(NEW_CONTACTS_TAP_ROUTE);
    expect(route).toBe('/(tabs)/circles');
  });

  it('should route a tapped grouped birthday reminder to the Today tab', () => {
    const route = routeForNotificationResponse({
      notification: { request: { identifier: groupedBirthdayNotificationId('2026-03-05') } },
    });

    expect(route).toBe(BIRTHDAYS_TAP_ROUTE);
    expect(route).toBe('/(tabs)/today');
  });

  // Regression guard: a birthday tap must land on Today (where today's birthday
  // people lead the deck), NEVER the Insights upcoming list. A prior OTA shipped
  // a merge-reverted routing module with `BIRTHDAYS_TAP_ROUTE = '/(tabs)/insights'`
  // and an early return that dropped the celebrant focus, so birthday taps opened
  // Insights instead of Today. Pin both the constant and a payload-carrying tap so
  // that reversion can never silently ship again.
  it('should NOT route a birthday reminder to Insights (regression guard)', () => {
    const groupedRoute = routeForNotificationResponse({
      notification: { request: { identifier: groupedBirthdayNotificationId('2026-03-05') } },
    });
    const legacyRoute = routeForNotificationResponse({
      notification: { request: { identifier: birthdayNotificationId('contact_7') } },
    });
    const focusedRoute = routeForNotificationResponse({
      notification: {
        request: {
          identifier: groupedBirthdayNotificationId('2026-03-05'),
          content: { data: { focusPerson: 'contact_7' } },
        },
      },
    });

    expect(BIRTHDAYS_TAP_ROUTE).toBe('/(tabs)/today');
    expect(groupedRoute).not.toContain('insights');
    expect(legacyRoute).not.toContain('insights');
    expect(focusedRoute).toBe('/(tabs)/today?focusPerson=contact_7');
  });

  it('should route a legacy per-person birthday reminder to the Today tab too', () => {
    const route = routeForNotificationResponse({
      notification: { request: { identifier: birthdayNotificationId('contact_42') } },
    });

    expect(route).toBe(BIRTHDAYS_TAP_ROUTE);
  });

  it('should deep-link a birthday reminder carrying a focusPerson to that Today card', () => {
    const route = routeForNotificationResponse({
      notification: {
        request: {
          identifier: groupedBirthdayNotificationId('2026-03-05'),
          content: { data: { focusPerson: 'contact_42' } },
        },
      },
    });

    expect(route).toBe('/(tabs)/today?focusPerson=contact_42');
  });

  it('should return null when there is no response', () => {
    const fromNull = routeForNotificationResponse(null);
    const fromUndefined = routeForNotificationResponse(undefined);

    expect(fromNull).toBeNull();
    expect(fromUndefined).toBeNull();
  });

  it('should deep-link a daily nudge carrying a focusPerson payload to that Today card', () => {
    const route = routeForNotificationResponse({
      notification: {
        request: {
          identifier: 'dunbar-daily-nudge',
          content: { data: { focusPerson: 'contact_92' } },
        },
      },
    });

    expect(route).toBe('/(tabs)/today?focusPerson=contact_92');
  });

  it('should url-encode a focusPerson id with special characters', () => {
    const route = routeForNotificationResponse({
      notification: {
        request: {
          identifier: 'dunbar-daily-nudge',
          content: { data: { focusPerson: 'contact_92C:ABPerson' } },
        },
      },
    });

    expect(route).toBe(`${NUDGE_TAP_ROUTE}?focusPerson=${encodeURIComponent('contact_92C:ABPerson')}`);
  });

  it('should route to plain Today when the daily nudge has no focusPerson payload', () => {
    const route = routeForNotificationResponse({
      notification: {
        request: { identifier: 'dunbar-daily-nudge', content: { data: {} } },
      },
    });

    expect(route).toBe(NUDGE_TAP_ROUTE);
  });
});

describe('isBirthdayNotificationId', () => {
  it('should match both the grouped and legacy per-person id shapes', () => {
    expect(isBirthdayNotificationId(groupedBirthdayNotificationId('2026-03-05'))).toBe(true);
    expect(isBirthdayNotificationId(birthdayNotificationId('contact_7'))).toBe(true);
  });

  it('should not match unrelated notification ids', () => {
    expect(isBirthdayNotificationId(WEEKLY_NEW_CONTACTS_ID)).toBe(false);
    expect(isBirthdayNotificationId('dunbar-daily-nudge')).toBe(false);
  });
});

describe('birthday notification id builders', () => {
  it('should build a stable grouped id from a local date key', () => {
    expect(groupedBirthdayNotificationId('2026-03-05')).toBe('dunbar-birthdays-2026-03-05');
  });

  it('should build the legacy per-person id', () => {
    expect(birthdayNotificationId('contact_7')).toBe('dunbar-birthday-contact_7');
  });
});
