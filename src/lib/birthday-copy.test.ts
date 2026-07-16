/// <reference types="jest" />
import { BIRTHDAY_BODY, buildBirthdayNotification } from './birthday-copy';

describe('buildBirthdayNotification', () => {
  it('should name-drop the first name in the title', () => {
    const content = buildBirthdayNotification('Jane Doe');

    expect(content.title).toBe("🎂 It's Jane's birthday today");
    expect(content.body).toBe(BIRTHDAY_BODY);
  });

  it('should use just the first token of a multi-part name', () => {
    const content = buildBirthdayNotification('Maria Garcia Lopez');

    expect(content.title).toBe("🎂 It's Maria's birthday today");
  });

  it('should still produce a title for an empty name (graceful fallback)', () => {
    const content = buildBirthdayNotification('');

    expect(content.title).toContain('birthday today');
    expect(content.body).toBe(BIRTHDAY_BODY);
  });
});
