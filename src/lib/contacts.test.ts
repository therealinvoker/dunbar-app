/// <reference types="jest" />
import { deviceContactToImportEntry } from './contacts';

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
});
