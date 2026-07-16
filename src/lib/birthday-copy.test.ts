/// <reference types="jest" />
import {
  BIRTHDAY_BODY,
  BIRTHDAY_WISH_SUBJECT,
  buildBirthdaysNotification,
  buildBirthdayWish,
} from './birthday-copy';

describe('buildBirthdaysNotification', () => {
  it('should use the personal phrasing for a single birthday', () => {
    const content = buildBirthdaysNotification(['Jane Doe']);

    expect(content.title).toBe("🎂 It's Jane's birthday");
    expect(content.body).toBe(BIRTHDAY_BODY);
  });

  it('should join two names with "and"', () => {
    const content = buildBirthdaysNotification(['Alice Adams', 'Bob Brown']);

    expect(content.title).toContain('Alice and Bob');
    expect(content.title).toContain('have birthdays today');
  });

  it('should summarise three or more as "A, B and N more"', () => {
    const content = buildBirthdaysNotification(['Alice', 'Bob', 'Cara', 'Dan']);

    expect(content.title).toContain('Alice, Bob and 2 more');
  });

  it('should use just the first token of a multi-part name', () => {
    const content = buildBirthdaysNotification(['Maria Garcia Lopez']);

    expect(content.title).toBe("🎂 It's Maria's birthday");
  });

  it('should still produce a title for an empty name (graceful fallback)', () => {
    const content = buildBirthdaysNotification(['']);

    expect(content.title).toContain('birthday');
    expect(content.body).toBe(BIRTHDAY_BODY);
  });
});

describe('buildBirthdayWish', () => {
  it('should name-drop the first name in a warm message', () => {
    const wish = buildBirthdayWish('Jane Doe');

    expect(wish).toContain('Happy birthday, Jane!');
  });

  it('should use just the first token of a multi-part name', () => {
    const wish = buildBirthdayWish('Maria Garcia Lopez');

    expect(wish).toContain('Happy birthday, Maria!');
  });

  it('should fall back gracefully for an empty name', () => {
    const wish = buildBirthdayWish('');

    expect(wish).toContain('Happy birthday, there!');
  });

  it('should expose a subject line for the email fallback', () => {
    expect(BIRTHDAY_WISH_SUBJECT).toBe('Happy birthday!');
  });
});
