/// <reference types="jest" />
import type { Person } from '@/data/types';
import { DAY_MS, SKIP_SNOOZE_DAYS } from '@/lib/rhythm';

import { contactReimportUpdates, deriveToday, newSuppressionKeys } from './repository';

// The repository module imports the SQLite-backed db at load time, which has no
// native binding under Jest. `contactReimportUpdates` is pure and never touches
// the db, so stub the db module to null (matching the web/no-db path) so the
// pure helper can be imported and tested in isolation. `jest.mock` is hoisted
// above the import above by babel, so the stub is in place before it loads.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

describe('contactReimportUpdates', () => {
  it('should refresh the photo when the device provides a changed uri', () => {
    const updates = contactReimportUpdates(
      { photoUri: '/old/path.png', contactNote: null },
      { photoUri: '/new/path.png' },
    );

    expect(updates).toEqual({ photoUri: '/new/path.png' });
  });

  it('should add the photo when the existing row has none', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null },
      { photoUri: '/added/path.png' },
    );

    expect(updates).toEqual({ photoUri: '/added/path.png' });
  });

  it('should not clobber a stored photo when the device provides none', () => {
    const updates = contactReimportUpdates(
      { photoUri: '/kept/path.png', contactNote: null },
      { photoUri: undefined },
    );

    expect(updates).toEqual({});
  });

  it('should do nothing when the incoming photo matches the stored one', () => {
    const updates = contactReimportUpdates(
      { photoUri: '/same/path.png', contactNote: null },
      { photoUri: '/same/path.png' },
    );

    expect(updates).toEqual({});
  });

  it('should refresh both the photo and the note when both changed', () => {
    const updates = contactReimportUpdates(
      { photoUri: '/old.png', contactNote: 'old note' },
      { photoUri: '/new.png', note: 'new note' },
    );

    expect(updates).toEqual({ photoUri: '/new.png', contactNote: 'new note' });
  });

  it('should not clobber a stored note with an empty incoming note', () => {
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: 'kept note' },
      { note: undefined },
    );

    expect(updates).toEqual({});
  });
});

describe('newSuppressionKeys', () => {
  it('should return only the keys not already present', () => {
    const added = newSuppressionKeys(
      ['phone:5551234567', 'email:jane@x.com', 'name:jane doe'],
      new Set(['email:jane@x.com']),
    );

    expect(added).toEqual(['phone:5551234567', 'name:jane doe']);
  });

  it('should return an empty array when every key already exists', () => {
    const added = newSuppressionKeys(
      ['phone:5551234567', 'email:jane@x.com'],
      new Set(['phone:5551234567', 'email:jane@x.com']),
    );

    expect(added).toEqual([]);
  });

  it('should return all keys when the suppressed set is empty', () => {
    const added = newSuppressionKeys(['phone:5551234567', 'email:jane@x.com'], new Set());

    expect(added).toEqual(['phone:5551234567', 'email:jane@x.com']);
  });

  it('should de-duplicate repeated keys, keeping first-seen order', () => {
    const added = newSuppressionKeys(
      ['email:jane@x.com', 'phone:5551234567', 'email:jane@x.com'],
      new Set(),
    );

    expect(added).toEqual(['email:jane@x.com', 'phone:5551234567']);
  });

  it('should return an empty array for no keys', () => {
    const added = newSuppressionKeys([], new Set(['email:jane@x.com']));

    expect(added).toEqual([]);
  });
});

describe('deriveToday', () => {
  // A minimal overdue Person (progress = 40/10 = 4) — only the fields the nudge
  // selectors read matter; the rest are cast to keep the fixture terse.
  const overdue = (id: string, snoozedUntil?: number): Person =>
    ({
      id,
      name: id,
      circle: 'inner',
      cadence: 'Weekly',
      lastContactDays: 40,
      intervalDays: 10,
      snoozedUntil,
    }) as unknown as Person;

  it('should nudge an overdue person who is not snoozed', () => {
    const { nudges, drifting } = deriveToday([overdue('ada')]);

    expect(nudges.map((p) => p.id)).toEqual(['ada']);
    expect(drifting).toBe(1);
  });

  it('should exclude a person snoozed by a Skip from the daily nudges and drifting count', () => {
    const snoozed = overdue('grace', Date.now() + SKIP_SNOOZE_DAYS * DAY_MS);

    const { nudges, drifting } = deriveToday([snoozed]);

    expect(nudges).toEqual([]);
    expect(drifting).toBe(0);
  });

  it('should surface a person again once their snooze has already elapsed', () => {
    const expired = overdue('lin', Date.now() - DAY_MS);

    const { nudges } = deriveToday([expired]);

    expect(nudges.map((p) => p.id)).toEqual(['lin']);
  });
});
