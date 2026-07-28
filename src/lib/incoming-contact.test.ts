/// <reference types="jest" />
import type { ExistingContact } from 'expo-contacts/legacy';

import {
  assembleContactName,
  contactBirthdayToInput,
  contactToProfileFields,
  formatContactAddress,
  importPickedContact,
  pickedContactToEntry,
  resolveLinkedName,
  restoredContactMessage,
  vCardToEntry,
  vCardsToEntries,
} from './incoming-contact';
import type { ParsedVCard } from './vcard';

// `vCardToEntry` / `vCardsToEntries` are pure, but the module imports the
// repository (which opens the SQLite db at load time — no native binding under
// Jest). Stub the db to the no-db path so the pure mappers can be exercised in
// isolation. `jest.mock` is hoisted above the import above by babel.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// The repository entry points `importPickedContact` orchestrates. Their own
// behaviour (clearing a tombstone, un-hiding a person, honouring suppression on a
// bulk import) is proven against a real SQLite in
// `src/data/repository.explicit-add.test.ts`; here we assert the ORDER, which is
// what makes the fix work — clearing after the insert would leave the row hidden.
const mockCalls: string[] = [];
const mockClearSuppression = jest.fn(async (_parts: unknown) => {
  mockCalls.push('clearSuppressionForExplicitAdd');
  return {
    clearedKeys: [] as string[],
    restoredName: undefined as string | undefined,
    restoredPersonId: undefined as string | undefined,
  };
});
const mockBulkAddPeople = jest.fn(async (_entries: unknown) => {
  mockCalls.push('bulkAddPeople');
  return 1;
});
// `findPersonIdByContact` only ever sees VISIBLE rows, so tests that model a
// person the add could not un-hide set this to undefined.
let mockFoundPersonId: string | undefined = 'survivor_1';
jest.mock('@/data/repository', () => ({
  clearSuppressionForExplicitAdd: (parts: unknown) => mockClearSuppression(parts),
  bulkAddPeople: (entries: unknown) => mockBulkAddPeople(entries),
  recomputeAllScores: async () => undefined,
  findPersonIdByContact: async () => mockFoundPersonId,
}));

// Analytics is fire-and-forget; keep it out of the assertions.
jest.mock('@/lib/analytics', () => ({ captureEvent: jest.fn() }));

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

const pickedContact = (overrides: Partial<ExistingContact> = {}): ExistingContact =>
  ({
    id: 'ABC-123',
    contactType: 'person',
    name: '',
    ...overrides,
  }) as ExistingContact;

describe('pickedContactToEntry', () => {
  it('should map name, first phone/email, photo, and note keyed on the OS contact id', () => {
    const entry = pickedContactToEntry(
      pickedContact({
        id: 'OS-42',
        name: 'Jane Doe',
        phoneNumbers: [{ number: '+1 604 555 0198', label: 'mobile' }, { number: '222-222-2222', label: 'work' }],
        emails: [{ email: 'jane@example.com', label: 'home' }, { email: 'work@example.com', label: 'work' }],
        imageAvailable: true,
        image: { uri: 'file:///photo.jpg' },
        note: 'college friend',
      }),
    );

    expect(entry).toEqual({
      id: 'contact_OS-42',
      name: 'Jane Doe',
      phone: '+1 604 555 0198',
      email: 'jane@example.com',
      photoUri: 'file:///photo.jpg',
      note: 'college friend',
    });
  });

  it('should assemble a name from first/middle/last when there is no full name', () => {
    const entry = pickedContactToEntry(
      pickedContact({ name: '', firstName: 'Ada', middleName: 'B', lastName: 'Lovelace' }),
    );

    expect(entry?.name).toBe('Ada B Lovelace');
  });

  it('should fall back through company, then email local-part, for the display name', () => {
    const byCompany = pickedContactToEntry(pickedContact({ name: '', company: 'Acme Inc' }));
    const byEmail = pickedContactToEntry(
      pickedContact({ name: '', emails: [{ email: 'taylor@example.com', label: 'home' }] }),
    );

    expect(byCompany?.name).toBe('Acme Inc');
    expect(byEmail?.name).toBe('taylor');
  });

  it('should skip empty phones/emails and take the first non-empty one', () => {
    const entry = pickedContactToEntry(
      pickedContact({
        name: 'Sam',
        phoneNumbers: [{ number: '  ', label: 'x' }, { number: '5551234567', label: 'mobile' }],
        emails: [{ email: '', label: 'x' }, { email: 'sam@x.com', label: 'home' }],
      }),
    );

    expect(entry?.phone).toBe('5551234567');
    expect(entry?.email).toBe('sam@x.com');
  });

  it('should ignore the photo when the contact has no available image', () => {
    const entry = pickedContactToEntry(
      pickedContact({ name: 'No Photo', imageAvailable: false, image: { uri: 'file:///stale.jpg' } }),
    );

    expect(entry?.photoUri).toBeUndefined();
  });

  it('should return null when the contact has no usable name, phone, or email', () => {
    const entry = pickedContactToEntry(pickedContact({ name: '', jobTitle: 'Engineer' }));

    expect(entry).toBeNull();
  });
});

describe('assembleContactName', () => {
  it('should prefer the pre-joined name over the assembled first/middle/last', () => {
    const name = assembleContactName(
      pickedContact({ name: 'Grace Hopper', firstName: 'Grace', lastName: 'Hopper' }),
    );

    expect(name).toBe('Grace Hopper');
  });

  it('should fall back through assembled name, company, email local-part, then phone', () => {
    const assembled = assembleContactName(pickedContact({ name: '', firstName: 'Ada', lastName: 'Lovelace' }));
    const byCompany = assembleContactName(pickedContact({ name: '', company: 'Acme Inc' }));
    const byEmail = assembleContactName(
      pickedContact({ name: '', emails: [{ email: 'taylor@example.com', label: 'home' }] }),
    );
    const byPhone = assembleContactName(
      pickedContact({ name: '', phoneNumbers: [{ number: '5551234567', label: 'mobile' }] }),
    );

    expect(assembled).toBe('Ada Lovelace');
    expect(byCompany).toBe('Acme Inc');
    expect(byEmail).toBe('taylor');
    expect(byPhone).toBe('5551234567');
  });

  it('should return an empty string when nothing usable is present', () => {
    const name = assembleContactName(pickedContact({ name: '', jobTitle: 'Engineer' }));

    expect(name).toBe('');
  });
});

describe('formatContactAddress', () => {
  it('should join street, city/region/postal, and country across lines', () => {
    const formatted = formatContactAddress({
      street: '1 Main St',
      city: 'Vancouver',
      region: 'BC',
      postalCode: 'V6A 1A1',
      country: 'Canada',
    });

    expect(formatted).toBe('1 Main St\nVancouver, BC V6A 1A1\nCanada');
  });

  it('should drop empty parts and return undefined when nothing is usable', () => {
    const partial = formatContactAddress({ city: 'Vancouver' });
    const empty = formatContactAddress({ street: '  ' });
    const missing = formatContactAddress(undefined);

    expect(partial).toBe('Vancouver');
    expect(empty).toBeUndefined();
    expect(missing).toBeUndefined();
  });
});

describe('contactBirthdayToInput', () => {
  it('should convert a zero-indexed contact month into a 1-indexed M/D/Y string', () => {
    const withYear = contactBirthdayToInput({ month: 2, day: 14, year: 1990 });
    const noYear = contactBirthdayToInput({ month: 0, day: 3 });

    expect(withYear).toBe('3/14/1990');
    expect(noYear).toBe('1/3');
  });

  it('should return undefined for missing or out-of-range values', () => {
    expect(contactBirthdayToInput(undefined)).toBeUndefined();
    expect(contactBirthdayToInput({ day: 5 })).toBeUndefined();
    expect(contactBirthdayToInput({ month: 12, day: 40 })).toBeUndefined();
  });
});

describe('contactToProfileFields', () => {
  it('should map first phone/email/address, birthday, and available photo', () => {
    const fields = contactToProfileFields(
      pickedContact({
        phoneNumbers: [{ number: '  ', label: 'x' }, { number: '+1 604 555 0198', label: 'mobile' }],
        emails: [{ email: 'me@example.com', label: 'home' }],
        addresses: [{ street: '1 Main St', city: 'Vancouver', region: 'BC', label: 'home' }],
        birthday: { month: 2, day: 14, year: 1990 },
        imageAvailable: true,
        image: { uri: 'file:///me.jpg' },
      }),
    );

    expect(fields).toEqual({
      phone: '+1 604 555 0198',
      email: 'me@example.com',
      mailingAddress: '1 Main St\nVancouver, BC',
      birthday: '3/14/1990',
      photoUri: 'file:///me.jpg',
    });
  });

  it('should omit fields the card does not carry and ignore an unavailable image', () => {
    const fields = contactToProfileFields(
      pickedContact({ name: 'No Details', imageAvailable: false, image: { uri: 'file:///stale.jpg' } }),
    );

    expect(fields).toEqual({
      phone: undefined,
      email: undefined,
      mailingAddress: undefined,
      birthday: undefined,
      photoUri: undefined,
    });
  });
});

describe('resolveLinkedName', () => {
  it('should report a changed name when the contact now assembles to a different name', () => {
    const result = resolveLinkedName(pickedContact({ name: 'Grace B. Hopper' }), 'Grace Hopper');

    expect(result).toEqual({ name: 'Grace B. Hopper', changed: true, notFound: false });
  });

  it('should report no change when the contact still assembles to the stored name', () => {
    const result = resolveLinkedName(pickedContact({ name: 'Grace Hopper' }), 'Grace Hopper');

    expect(result).toEqual({ name: 'Grace Hopper', changed: false, notFound: false });
  });

  it('should keep the stored name and flag notFound when the contact no longer resolves', () => {
    const fromNull = resolveLinkedName(null, 'Grace Hopper');
    const fromUndefined = resolveLinkedName(undefined, 'Grace Hopper');

    expect(fromNull).toEqual({ name: 'Grace Hopper', changed: false, notFound: true });
    expect(fromUndefined).toEqual({ name: 'Grace Hopper', changed: false, notFound: true });
  });

  it('should keep the stored name (no change, not missing) when the contact has no usable name', () => {
    const result = resolveLinkedName(pickedContact({ name: '', jobTitle: 'Engineer' }), 'Grace Hopper');

    expect(result).toEqual({ name: 'Grace Hopper', changed: false, notFound: false });
  });
});

describe('restoredContactMessage', () => {
  it('should greet by first name so it reads like the ordinary add confirmation', () => {
    const message = restoredContactMessage('Ron Lake');

    expect(message).toBe('Restored Ron and their history');
  });

  it('should handle a single-token name', () => {
    const message = restoredContactMessage('Madonna');

    expect(message).toBe('Restored Madonna and their history');
  });

  it('should fall back to nameless phrasing when there is no usable token', () => {
    const blank = restoredContactMessage('   ');

    expect(blank).toBe('Restored this contact and their history');
  });
});

describe('importPickedContact', () => {
  beforeEach(() => {
    mockCalls.length = 0;
    mockClearSuppression.mockClear();
    mockBulkAddPeople.mockClear();
    mockFoundPersonId = 'survivor_1';
  });

  it('should clear the tombstone BEFORE creating, so the new row is never re-hidden', async () => {
    await importPickedContact({ id: 'contact_1', name: 'Ron Lake', phone: '+16045551234' });

    expect(mockCalls).toEqual(['clearSuppressionForExplicitAdd', 'bulkAddPeople']);
  });

  it('should pass the picked identity through to the suppression clear', async () => {
    await importPickedContact({
      id: 'contact_1',
      name: 'Ron Lake',
      phone: '+16045551234',
      email: 'ron@example.com',
    });

    expect(mockClearSuppression).toHaveBeenCalledWith({
      name: 'Ron Lake',
      phone: '+16045551234',
      email: 'ron@example.com',
    });
  });

  it('should surface the restored name so the caller can confirm the restore', async () => {
    mockClearSuppression.mockResolvedValueOnce({
      clearedKeys: ['phone:6045551234'],
      restoredName: 'Ron Lake',
      restoredPersonId: undefined,
    });

    const result = await importPickedContact({
      id: 'contact_1',
      name: 'Ron Lake',
      phone: '+16045551234',
    });

    expect(result.restoredName).toBe('Ron Lake');
  });

  it('should leave the restored name undefined on an ordinary add', async () => {
    const result = await importPickedContact({ id: 'contact_2', name: 'Fresh Face' });

    expect(result.restoredName).toBeUndefined();
  });

  it('should return the RESTORED person id even when the visible-row lookup finds nobody', async () => {
    // The production shape of the bug: `findPersonIdByContact` filters to
    // `hidden = 0`, so a person the add matched but did not surface resolves to
    // undefined — and the caller then has no id to apply a chosen circle to.
    mockFoundPersonId = undefined;
    mockClearSuppression.mockResolvedValueOnce({
      clearedKeys: ['phone:6045551234'],
      restoredName: 'Ron Lake',
      restoredPersonId: 'person_ron',
    });

    const result = await importPickedContact({
      id: 'contact_1',
      name: 'Ron Lake',
      phone: '+16045551234',
    });

    expect(result.personId).toBe('person_ron');
  });

  it('should prefer the LOOKUP over the restored id when both resolve', async () => {
    // The lookup is the only one of the two that knows about the identity merge:
    // when the merge folds the restored row into the freshly-imported one it
    // deletes the row the restore named, so the restored id can be stale by now.
    mockFoundPersonId = 'survivor_1';
    mockClearSuppression.mockResolvedValueOnce({
      clearedKeys: [],
      restoredName: 'Ron Lake',
      restoredPersonId: 'person_ron',
    });

    const result = await importPickedContact({ id: 'contact_1', name: 'Ron Lake' });

    expect(result.personId).toBe('survivor_1');
  });

  it('should fall back to the lookup on an ordinary add that restored nobody', async () => {
    mockFoundPersonId = 'survivor_1';

    const result = await importPickedContact({ id: 'contact_2', name: 'Fresh Face' });

    expect(result.personId).toBe('survivor_1');
  });
});
