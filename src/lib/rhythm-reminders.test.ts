/// <reference types="jest" />
import {
  type RhythmReminderCandidate,
  type RhythmReminderSettings,
  selectDueForRhythm,
} from './rhythm-reminders';

const settings = (overrides: Partial<RhythmReminderSettings> = {}): RhythmReminderSettings => ({
  enabled: true,
  hour: 18,
  scope: {},
  ...overrides,
});

// A person whose rhythm progress is driven directly by lastContactDays / the
// per-circle interval. `intervalDays: 10` + `lastContactDays: 12` ⇒ overdue.
const person = (overrides: Partial<RhythmReminderCandidate> = {}): RhythmReminderCandidate => ({
  id: 'p1',
  name: 'Jane Doe',
  circle: 'inner',
  cadence: 'Weekly',
  lastContactDays: 12,
  intervalDays: 10,
  ...overrides,
});

describe('selectDueForRhythm', () => {
  it('should return nothing when disabled', () => {
    const result = selectDueForRhythm([person()], settings({ enabled: false }));

    expect(result).toEqual([]);
  });

  it('should include in-scope people who are due or overdue', () => {
    const result = selectDueForRhythm([person({ id: 'due' })], settings());

    expect(result.map((p) => p.id)).toEqual(['due']);
  });

  it('should exclude people still comfortably in rhythm', () => {
    // 2 of 10 days elapsed ⇒ progress 0.2, below the nudge threshold.
    const inRhythm = person({ id: 'fresh', lastContactDays: 2, intervalDays: 10 });

    const result = selectDueForRhythm([inRhythm], settings());

    expect(result).toEqual([]);
  });

  it('should exclude out-of-scope circles by default (Network + intake New)', () => {
    const people = [
      person({ id: 'net', circle: 'network', lastContactDays: 999, intervalDays: 10 }),
      person({ id: 'new', circle: 'new', lastContactDays: 999, intervalDays: 10 }),
    ];

    const result = selectDueForRhythm(people, settings());

    expect(result).toEqual([]);
  });

  it('should honour an explicit scope override', () => {
    const people = [
      person({ id: 'net', circle: 'network', lastContactDays: 999, intervalDays: 10 }),
      person({ id: 'inner', circle: 'inner', lastContactDays: 5, intervalDays: 10 }),
    ];

    // Turn Network ON and Inner OFF explicitly.
    const result = selectDueForRhythm(people, settings({ scope: { network: true, inner: false } }));

    expect(result.map((p) => p.id)).toEqual(['net']);
  });

  it('should never include people set to Never (interval <= 0)', () => {
    const never = person({ id: 'never', lastContactDays: 999, intervalDays: 0 });

    const result = selectDueForRhythm([never], settings());

    expect(result).toEqual([]);
  });

  it('should de-duplicate by person id', () => {
    const people = [person({ id: 'dup' }), person({ id: 'dup' })];

    const result = selectDueForRhythm(people, settings());

    expect(result).toHaveLength(1);
  });

  it('should order the most overdue first', () => {
    const people = [
      person({ id: 'mild', lastContactDays: 10, intervalDays: 10 }), // progress 1.0
      person({ id: 'severe', lastContactDays: 40, intervalDays: 10 }), // progress 4.0
      person({ id: 'medium', lastContactDays: 20, intervalDays: 10 }), // progress 2.0
    ];

    const result = selectDueForRhythm(people, settings());

    expect(result.map((p) => p.id)).toEqual(['severe', 'medium', 'mild']);
  });

  it('should cap the number of due people materialised', () => {
    const people = Array.from({ length: 10 }, (_, i) =>
      person({ id: `p${i}`, lastContactDays: 40, intervalDays: 10 }),
    );

    const result = selectDueForRhythm(people, settings(), { cap: 3 });

    expect(result).toHaveLength(3);
  });
});
