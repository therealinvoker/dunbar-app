/// <reference types="jest" />
import { vCardToEntry, vCardsToEntries } from './incoming-contact';
import type { ParsedVCard } from './vcard';

// `vCardToEntry` / `vCardsToEntries` are pure, but the module imports the
// repository (which opens the SQLite db at load time — no native binding under
// Jest). Stub the db to the no-db path so the pure mappers can be exercised in
// isolation. `jest.mock` is hoisted above the import above by babel.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const card = (overrides: Partial<ParsedVCard> = {}): ParsedVCard => ({
  name: '',
  phones: [],
  emails: [],
  ...overrides,
});

describe('vCardToEntry', () => {
  it('should map name, first phone/email, photo, and note', () => {
    const entry = vCardToEntry(
      card({
        name: 'Jane Doe',
        phones: ['+1 604 555 0198', '222-222-2222'],
        emails: ['jane@example.com', 'work@example.com'],
        photoUri: 'data:image/png;base64,QUJD',
        note: 'college friend',
      }),
    );

    expect(entry).toEqual({
      id: 'shared_jane@example.com',
      name: 'Jane Doe',
      phone: '+1 604 555 0198',
      email: 'jane@example.com',
      photoUri: 'data:image/png;base64,QUJD',
      note: 'college friend',
    });
  });

  it('should key the id on email, then phone, then name slug', () => {
    const byEmail = vCardToEntry(card({ name: 'A', emails: ['a@x.com'], phones: ['5551110000'] }));
    const byPhone = vCardToEntry(card({ name: 'B', phones: ['(555) 222-0000'] }));
    const byName = vCardToEntry(card({ name: 'Sole Name' }));

    expect(byEmail?.id).toBe('shared_a@x.com');
    expect(byPhone?.id).toBe('shared_5552220000');
    expect(byName?.id).toBe('shared_sole_name');
  });

  it('should fall back to an email local-part for the display name', () => {
    const entry = vCardToEntry(card({ emails: ['taylor@example.com'] }));

    expect(entry?.name).toBe('taylor');
  });

  it('should return null when the card has no name, phone, or email', () => {
    const entry = vCardToEntry(card({ org: 'Just an org' }));

    expect(entry).toBeNull();
  });
});

describe('vCardsToEntries', () => {
  it('should map many cards and skip empty ones', () => {
    const entries = vCardsToEntries([
      card({ name: 'First', phones: ['1111111111'] }),
      card({ org: 'nobody' }),
      card({ name: 'Second', emails: ['second@example.com'] }),
    ]);

    expect(entries.map((e) => e.name)).toEqual(['First', 'Second']);
  });

  it('should de-duplicate cards that resolve to the same id', () => {
    const entries = vCardsToEntries([
      card({ name: 'Jane', emails: ['jane@example.com'] }),
      card({ name: 'Jane Doe', emails: ['jane@example.com'] }),
    ]);

    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe('shared_jane@example.com');
  });
});
