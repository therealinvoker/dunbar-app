/// <reference types="jest" />
import {
  NUDGE_TAP_ROUTE,
  routeForNotificationResponse,
} from './notification-routing';

describe('routeForNotificationResponse', () => {
  it('should route a tapped nudge to the Today tab', () => {
    const route = routeForNotificationResponse({
      notification: { request: { identifier: 'dunbar-daily-nudge' } },
    });

    expect(route).toBe(NUDGE_TAP_ROUTE);
    expect(route).toBe('/(tabs)/today');
  });

  it('should return null when there is no response', () => {
    const fromNull = routeForNotificationResponse(null);
    const fromUndefined = routeForNotificationResponse(undefined);

    expect(fromNull).toBeNull();
    expect(fromUndefined).toBeNull();
  });
});
