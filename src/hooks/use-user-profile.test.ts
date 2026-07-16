/// <reference types="jest" />
import type { ExistingContact } from 'expo-contacts/legacy';

import {
  applyContactToProfile,
  getUserProfile,
  linkMyContactCard,
  loadUserProfileSync,
  refreshMyContactCard,
  setUserPhone,
  unlinkMyContactCard,
} from './use-user-profile';

// The module (via incoming-contact) imports the repository, which opens the
// SQLite db at load time — no native binding under Jest. Stub the db to the
// no-db path and capture setting reads/writes through a plain map.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockSettings: Record<string, string | undefined> = {};
jest.mock('@/data/repository', () => ({
  ...jest.requireActual('@/data/repository'),
  getSettingSync: (key: string) => mockSettings[key],
  setSetting: jest.fn(async (key: string, value: string) => {
    mockSettings[key] = value;
  }),
}));

// Persisting the photo is I/O; return a stable localized uri so the store write
// can be asserted without touching the filesystem.
const mockPersist = jest.fn();
jest.mock('@/lib/avatar-storage', () => ({
  persistContactPhoto: (...args: unknown[]) => mockPersist(...args),
}));

// The picker + display-name/contact-id sync live in use-linked-contact; drive
// them directly so this suite stays focused on the extended profile fields.
const mockLinkMyContact = jest.fn();
const mockClearUserContactId = jest.fn();
const mockRefreshLinkedContactCard = jest.fn();
jest.mock('./use-linked-contact', () => ({
  linkMyContact: (...args: unknown[]) => mockLinkMyContact(...args),
  clearUserContactId: (...args: unknown[]) => mockClearUserContactId(...args),
  refreshLinkedContactCard: (...args: unknown[]) => mockRefreshLinkedContactCard(...args),
}));

const contact = (overrides: Partial<ExistingContact> = {}): ExistingContact =>
  ({ id: 'OS-1', contactType: 'person', name: '', ...overrides }) as ExistingContact;

beforeEach(() => {
  for (const key of Object.keys(mockSettings)) delete mockSettings[key];
  loadUserProfileSync();
  mockPersist.mockReset();
  mockLinkMyContact.mockReset();
  mockClearUserContactId.mockReset();
  mockRefreshLinkedContactCard.mockReset();
});

describe('user-profile store', () => {
  it('should persist a field write and reflect it in the current profile', () => {
    setUserPhone('  +1 604 555 0198  ');

    const { phone } = getUserProfile();

    expect(phone).toBe('+1 604 555 0198');
    expect(mockSettings.user_phone).toBe('+1 604 555 0198');
  });

  it('should load every saved field synchronously', () => {
    mockSettings.user_email = 'me@example.com';
    mockSettings.user_birthday = '3/14';

    loadUserProfileSync();

    const { email, birthday } = getUserProfile();

    expect(email).toBe('me@example.com');
    expect(birthday).toBe('3/14');
  });
});

describe('applyContactToProfile', () => {
  it('should populate every field a contact carries and localize the photo', async () => {
    mockPersist.mockResolvedValue('file:///contact-avatars/user.jpg');

    await applyContactToProfile(
      contact({
        phoneNumbers: [{ number: '+1 604 555 0198', label: 'mobile' }],
        emails: [{ email: 'me@example.com', label: 'home' }],
        addresses: [{ street: '1 Main St', city: 'Vancouver', region: 'BC', label: 'home' }],
        birthday: { month: 2, day: 14, year: 1990 },
        imageAvailable: true,
        image: { uri: 'file:///raw.jpg' },
      }),
    );

    const { phone, email, mailingAddress, birthday, image } = getUserProfile();

    expect(phone).toBe('+1 604 555 0198');
    expect(email).toBe('me@example.com');
    expect(mailingAddress).toBe('1 Main St\nVancouver, BC');
    expect(birthday).toBe('3/14/1990');
    expect(mockPersist).toHaveBeenCalledWith('file:///raw.jpg', 'user');
    expect(image).toBe('file:///contact-avatars/user.jpg');
  });

  it('should leave the existing image untouched when persisting the photo fails', async () => {
    mockSettings.user_profile_image = 'file:///existing.jpg';
    loadUserProfileSync();
    mockPersist.mockResolvedValue(undefined);

    await applyContactToProfile(
      contact({ imageAvailable: true, image: { uri: 'file:///raw.jpg' } }),
    );

    const { image } = getUserProfile();

    expect(image).toBe('file:///existing.jpg');
  });
});

describe('linkMyContactCard', () => {
  it('should populate the profile from the picked contact on a successful link', async () => {
    mockPersist.mockResolvedValue(undefined);
    mockLinkMyContact.mockResolvedValue({
      status: 'linked',
      name: 'Grace Hopper',
      contact: contact({ emails: [{ email: 'grace@example.com', label: 'home' }] }),
    });

    const result = await linkMyContactCard();

    expect(result.status).toBe('linked');
    expect(getUserProfile().email).toBe('grace@example.com');
  });

  it('should not touch the profile when the pick is cancelled', async () => {
    mockLinkMyContact.mockResolvedValue({ status: 'cancelled' });

    const result = await linkMyContactCard();

    expect(result).toEqual({ status: 'cancelled' });
    expect(getUserProfile().email).toBe('');
  });
});

describe('refreshMyContactCard', () => {
  it('should re-apply the re-fetched contact (incl. the localized photo) to the profile', async () => {
    mockPersist.mockResolvedValue('file:///contact-avatars/user.jpg');
    mockRefreshLinkedContactCard.mockResolvedValue(
      contact({
        phoneNumbers: [{ number: '+1 604 555 0100', label: 'mobile' }],
        imageAvailable: true,
        rawImage: { uri: 'file:///raw-full.jpg' },
      }),
    );

    await refreshMyContactCard();

    const { phone, image } = getUserProfile();

    expect(phone).toBe('+1 604 555 0100');
    expect(mockPersist).toHaveBeenCalledWith('file:///raw-full.jpg', 'user');
    expect(image).toBe('file:///contact-avatars/user.jpg');
  });

  it('should no-op when nothing is linked (no contact returned)', async () => {
    mockRefreshLinkedContactCard.mockResolvedValue(null);

    await refreshMyContactCard();

    expect(mockPersist).not.toHaveBeenCalled();
    expect(getUserProfile().phone).toBe('');
  });
});

describe('unlinkMyContactCard', () => {
  it('should clear the linked contact id while keeping stored fields', () => {
    setUserPhone('+1 604 555 0198');

    unlinkMyContactCard();

    expect(mockClearUserContactId).toHaveBeenCalledTimes(1);
    expect(getUserProfile().phone).toBe('+1 604 555 0198');
  });
});
