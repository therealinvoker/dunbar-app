/// <reference types="jest" />
import { deviceBirthdayToEntry, deviceContactToImportEntry, formatDeviceAddress } from './contacts';
import { contactReimportUpdates } from '@/data/repository';

// `deviceContactToImportEntry` is pure, but the module imports expo-contacts /
// expo-calendar (no native bindings under Jest) and the repository (which opens
// the SQLite db at load time). Stub all three so the pure mapper runs in
// isolation. `jest.mock` is hoisted above the import by babel.
jest.mock('expo-contacts/legacy', () => ({}));
jest.mock('expo-calendar/legacy', () => ({}));
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

type Contact = Parameters<typeof deviceContactToImportEntry>[0];

const contact = (overrides: Partial<Contact> = {}): Contact =>
  ({ id: 'OS-1', contactType: 'person', name: 'Jane Doe', ...overrides }) as Contact;

describe('deviceContactToImportEntry', () => {
  it('should map id, name, first phone/email, and the photo uri', () => {
    const entry = deviceContactToImportEntry(
      contact({
        id: 'OS-9',
        name: 'Jane Doe',
        phoneNumbers: [{ number: '555-123-4567', label: 'mobile' }],
        emails: [{ email: 'jane@example.com', label: 'home' }],
        imageAvailable: true,
        image: { uri: 'file:///Caches/thumb.png' },
      }),
    );

    expect(entry).toEqual({
      id: 'contact_OS-9',
      name: 'Jane Doe',
      phone: '5551234567',
      email: 'jane@example.com',
      photoUri: 'file:///Caches/thumb.png',
    });
  });

  it('should take only the FIRST phone and email', () => {
    const entry = deviceContactToImportEntry(
      contact({
        phoneNumbers: [
          { number: '+1 604 555 0198', label: 'mobile' },
          { number: '222-222-2222', label: 'work' },
        ],
        emails: [
          { email: 'first@example.com', label: 'home' },
          { email: 'second@example.com', label: 'work' },
        ],
      }),
    );
    const { phone, email } = entry ?? {};

    expect(phone).toBe('+16045550198');
    expect(email).toBe('first@example.com');
  });

  it('should return undefined fields when phone/email/photo are absent', () => {
    const entry = deviceContactToImportEntry(contact({ name: 'No Details' }));

    expect(entry).toEqual({
      id: 'contact_OS-1',
      name: 'No Details',
      phone: undefined,
      email: undefined,
      photoUri: undefined,
    });
  });

  it('should ignore the image when imageAvailable is false', () => {
    const entry = deviceContactToImportEntry(
      contact({ imageAvailable: false, image: { uri: 'file:///Caches/thumb.png' } }),
    );
    const { photoUri } = entry ?? {};

    expect(photoUri).toBeUndefined();
  });

  it('should prefer the thumbnail image over the full rawImage when both are present', () => {
    const entry = deviceContactToImportEntry(
      contact({
        imageAvailable: true,
        image: { uri: 'file:///Caches/thumb.png' },
        rawImage: { uri: 'file:///Caches/full.png' },
      }),
    );
    const { photoUri } = entry ?? {};

    expect(photoUri).toBe('file:///Caches/thumb.png');
  });

  // Regression: iOS reports imageAvailable=true but leaves the `image` thumbnail
  // undefined for cards whose thumbnail was never generated (iCloud/CardDAV sync).
  // Reading only `image` dropped these photos on import even though they render in
  // Messages/Contacts (which use the full image). Fall back to `rawImage`.
  it('should fall back to the full rawImage when the thumbnail is unavailable', () => {
    const entry = deviceContactToImportEntry(
      contact({
        name: 'Daniel Silverstein',
        imageAvailable: true,
        image: undefined,
        rawImage: { uri: 'file:///Caches/full.png' },
      }),
    );
    const { photoUri } = entry ?? {};

    expect(photoUri).toBe('file:///Caches/full.png');
  });

  // Order/batch independence: a mixed book where the A–E names expose ONLY the full
  // rawImage and the F–Z names expose the thumbnail must import a photo for EVERY
  // contact — no alphabetical cutoff. Guards against the reported "A–E lost photos"
  // symptom regardless of position in the fetched page.
  it('should import a photo for every contact regardless of alphabetical position (thumbnail vs rawImage)', () => {
    const names = ['Adam A', 'Beth B', 'Carl C', 'Dana D', 'Evan E', 'Fay F', 'Gia G', 'Hank H'];
    const entries = names.map((name, i) =>
      deviceContactToImportEntry(
        contact({
          id: `OS-${i}`,
          name,
          imageAvailable: true,
          // A–E (i < 5): thumbnail missing, only the full rawImage exists.
          image: i < 5 ? undefined : { uri: `file:///Caches/thumb-${i}.png` },
          rawImage: i < 5 ? { uri: `file:///Caches/full-${i}.png` } : undefined,
        }),
      ),
    );

    const photoUris = entries.map((e) => e?.photoUri);

    expect(photoUris.every((uri) => typeof uri === 'string' && uri.length > 0)).toBe(true);
    expect(photoUris[0]).toBe('file:///Caches/full-0.png'); // 'Adam A' → rawImage
    expect(photoUris[5]).toBe('file:///Caches/thumb-5.png'); // 'Fay F' → thumbnail
  });

  it('should return null when the contact has no name', () => {
    const entry = deviceContactToImportEntry(contact({ name: '' }));

    expect(entry).toBeNull();
  });

  it('should return null when the contact has no id', () => {
    const entry = deviceContactToImportEntry(contact({ id: undefined }));

    expect(entry).toBeNull();
  });

  it('should return null (never throw) when reading a field throws', () => {
    const malformed = {} as Contact;
    Object.defineProperty(malformed, 'id', { get: () => 'OS-boom', enumerable: true });
    Object.defineProperty(malformed, 'name', { get: () => 'Boom', enumerable: true });
    Object.defineProperty(malformed, 'phoneNumbers', {
      get: () => {
        throw new Error('boom');
      },
      enumerable: true,
    });

    const entry = deviceContactToImportEntry(malformed);

    expect(entry).toBeNull();
  });

  it('should map a device birthday (expo month is 0-indexed) to a 1-indexed month', () => {
    const entry = deviceContactToImportEntry(
      contact({ birthday: { month: 5, day: 15, year: 1990 } }), // month 5 ⇒ June
    );
    const { birthday } = entry ?? {};

    expect(birthday).toEqual({ month: 6, day: 15, year: 1990 });
  });

  it('should map the FIRST postal address into a single line', () => {
    const entry = deviceContactToImportEntry(
      contact({
        addresses: [
          { label: 'home', street: '1 Main St', city: 'Vancouver', region: 'BC', postalCode: 'V6B 1A1', country: 'Canada' },
          { label: 'work', street: '2 Second St', city: 'Seattle', region: 'WA' },
        ],
      }),
    );
    const { mailingAddress } = entry ?? {};

    expect(mailingAddress).toBe('1 Main St, Vancouver, BC V6B 1A1, Canada');
  });

  it('should leave mailingAddress undefined when the contact has no address', () => {
    const entry = deviceContactToImportEntry(contact({ name: 'No Address' }));
    const { mailingAddress } = entry ?? {};

    expect(mailingAddress).toBeUndefined();
  });
});

// End-to-end guard for the reported "re-imported and STILL no photo" case: the
// device mapper (now with the rawImage fallback) feeds `contactReimportUpdates`,
// which is what `bulkAddPeople` runs for a person that ALREADY exists in the db.
// Proves the photo is backfilled onto an existing row (not just set on insert),
// while the no-clobber rules still hold.
describe('device-contact photo backfill on re-import (rawImage → existing person)', () => {
  it('should backfill an empty existing photo from a rawImage-only device card', () => {
    const entry = deviceContactToImportEntry(
      contact({
        name: 'Daniel Silverstein',
        imageAvailable: true,
        image: undefined, // no thumbnail — the pre-fix bug left this dropped
        rawImage: { uri: 'file:///Caches/full.png' },
      }),
    );

    // Existing person imported before the fix: row has no photo yet.
    const updates = contactReimportUpdates(
      { photoUri: null, contactNote: null },
      { photoUri: entry?.photoUri },
    );

    expect(updates).toEqual({ photoUri: 'file:///Caches/full.png', photoThumb: null });
  });

  it('should not clobber a real existing photo when the device card has none', () => {
    const entry = deviceContactToImportEntry(
      contact({ name: 'Daniel Silverstein', imageAvailable: false }),
    );

    const updates = contactReimportUpdates(
      { photoUri: 'file:///contact-avatars/daniel.jpg', contactNote: null },
      { photoUri: entry?.photoUri },
    );

    expect(updates).toEqual({});
  });
});

describe('formatDeviceAddress', () => {
  it('should format a full address, joining region and postal code with a space', () => {
    expect(
      formatDeviceAddress({
        street: '1 Main St',
        city: 'Vancouver',
        region: 'BC',
        postalCode: 'V6B 1A1',
        country: 'Canada',
      }),
    ).toBe('1 Main St, Vancouver, BC V6B 1A1, Canada');
  });

  it('should skip empty components in a partial address', () => {
    expect(formatDeviceAddress({ city: 'Portland', country: 'USA' })).toBe('Portland, USA');
    expect(formatDeviceAddress({ street: '5 Oak Ave', region: 'OR' })).toBe('5 Oak Ave, OR');
    expect(formatDeviceAddress({ region: 'WA', postalCode: '98101' })).toBe('WA 98101');
  });

  it('should collapse internal whitespace and trim components', () => {
    expect(formatDeviceAddress({ street: '  1   Main   St ', city: ' Vancouver ' })).toBe(
      '1 Main St, Vancouver',
    );
  });

  it('should return undefined when all components are empty or blank', () => {
    expect(formatDeviceAddress({ street: '', city: '   ', region: null, postalCode: undefined })).toBeUndefined();
    expect(formatDeviceAddress({})).toBeUndefined();
  });

  it('should return undefined for a missing address', () => {
    expect(formatDeviceAddress(null)).toBeUndefined();
    expect(formatDeviceAddress(undefined)).toBeUndefined();
  });
});

describe('deviceBirthdayToEntry', () => {
  it('should convert a 0-indexed device month to a 1-indexed stored month', () => {
    expect(deviceBirthdayToEntry({ month: 0, day: 1 })).toEqual({ month: 1, day: 1 });
    expect(deviceBirthdayToEntry({ month: 11, day: 31 })).toEqual({ month: 12, day: 31 });
  });

  it('should keep the year when present and positive, drop it otherwise', () => {
    expect(deviceBirthdayToEntry({ month: 2, day: 10, year: 1985 })).toEqual({
      month: 3,
      day: 10,
      year: 1985,
    });
    expect(deviceBirthdayToEntry({ month: 2, day: 10, year: 0 })).toEqual({ month: 3, day: 10 });
  });

  it('should return undefined for missing or out-of-range values', () => {
    expect(deviceBirthdayToEntry(undefined)).toBeUndefined();
    expect(deviceBirthdayToEntry(null)).toBeUndefined();
    expect(deviceBirthdayToEntry({ day: 5 })).toBeUndefined(); // no month
    expect(deviceBirthdayToEntry({ month: 3 })).toBeUndefined(); // no day
    expect(deviceBirthdayToEntry({ month: 12, day: 32 })).toBeUndefined(); // day out of range
  });
});
