/// <reference types="jest" />
import type { ExistingContact } from 'expo-contacts/legacy';

import {
  assembleContactName,
  contactBirthdayToInput,
  contactToProfileFields,
  formatContactAddress,
  pickedContactToEntry,
  resolveLinkedName,
  vCardToEntry,
  vCardsToEntries,
} from './incoming-contact';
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
