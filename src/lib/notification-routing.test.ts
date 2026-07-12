/// <reference types="jest" />
import {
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

  it('should return null when there is no response', () => {
    const fromNull = routeForNotificationResponse(null);
    const fromUndefined = routeForNotificationResponse(undefined);

    expect(fromNull).toBeNull();
    expect(fromUndefined).toBeNull();
  });
});
