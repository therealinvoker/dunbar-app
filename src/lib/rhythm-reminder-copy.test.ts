/// <reference types="jest" />
import { buildRhythmReminder, RHYTHM_REMINDER_BODY } from './rhythm-reminder-copy';

describe('buildRhythmReminder', () => {
  it('should return null when nobody is due', () => {
    const content = buildRhythmReminder([]);

    expect(content).toBeNull();
  });

  it('should name-drop a single due friend by first name', () => {
    const content = buildRhythmReminder(['Jane Doe']);

    expect(content).toEqual({ title: 'Time for a hello to Jane', body: RHYTHM_REMINDER_BODY });
  });

  it('should name-drop two due friends by first name', () => {
    const content = buildRhythmReminder(['Jane Doe', 'Carlos Ruiz']);

    expect(content?.title).toBe('Jane and Carlos are due for a catch-up');
    expect(content?.body).toBe(RHYTHM_REMINDER_BODY);
  });

  it('should collapse to a count once three or more are due', () => {
    const content = buildRhythmReminder(['A B', 'C D', 'E F', 'G H']);

    expect(content?.title).toBe('4 people are due for a catch-up');
  });

  it('should still produce a title for an odd/empty name (graceful fallback)', () => {
    const content = buildRhythmReminder(['']);

    expect(content?.title).toContain('hello');
    expect(content?.body).toBe(RHYTHM_REMINDER_BODY);
  });
});
