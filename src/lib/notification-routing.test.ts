/// <reference types="jest" />
import {
  birthdayNotificationId,
  NEW_CONTACTS_TAP_ROUTE,
  NUDGE_TAP_ROUTE,
  personIdFromBirthdayNotificationId,
  RHYTHM_REMINDER_ID,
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

  it('should route a tapped birthday reminder to that person detail', () => {
    const route = routeForNotificationResponse({
      notification: { request: { identifier: birthdayNotificationId('contact_42') } },
    });

    expect(route).toBe('/person/contact_42');
  });

  it('should route the grouped rhythm reminder to the Today tab', () => {
    const route = routeForNotificationResponse({
      notification: { request: { identifier: RHYTHM_REMINDER_ID } },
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

describe('birthday notification id helpers', () => {
  it('should round-trip a person id through the birthday identifier', () => {
    const id = birthdayNotificationId('contact_7');

    expect(id).toBe('dunbar-birthday-contact_7');
    expect(personIdFromBirthdayNotificationId(id)).toBe('contact_7');
  });

  it('should return null for a non-birthday identifier', () => {
    expect(personIdFromBirthdayNotificationId(WEEKLY_NEW_CONTACTS_ID)).toBeNull();
    expect(personIdFromBirthdayNotificationId('dunbar-daily-nudge')).toBeNull();
  });
});
