/// <reference types="jest" />
import { buildNewContactsNotification } from './new-contacts-copy';

describe('buildNewContactsNotification', () => {
  it('should return null for a zero count so the notification is cancelled', () => {
    const content = buildNewContactsNotification(0);

    expect(content).toBeNull();
  });

  it('should return null for a negative or non-finite count', () => {
    const negative = buildNewContactsNotification(-3);
    const nan = buildNewContactsNotification(Number.NaN);

    expect(negative).toBeNull();
    expect(nan).toBeNull();
  });

  it('should use singular wording for exactly one new contact', () => {
    const content = buildNewContactsNotification(1);

    expect(content).toEqual({
      title: '1 new contact this week',
      body: 'Tap to sort them into a circle.',
    });
  });

  it('should use plural wording for several new contacts', () => {
    const content = buildNewContactsNotification(5);

    expect(content).toEqual({
      title: '5 new contacts this week',
      body: 'Tap to sort them into circles.',
    });
  });

  it('should floor a fractional count', () => {
    const content = buildNewContactsNotification(2.9);

    expect(content?.title).toBe('2 new contacts this week');
  });
});
