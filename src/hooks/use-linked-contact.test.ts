/// <reference types="jest" />
import type { ExistingContact } from 'expo-contacts/legacy';
import { createElement, useEffect } from 'react';
import { act, create } from 'react-test-renderer';

import {
  clearUserContactId,
  getUserContactId,
  linkMyContact,
  loadUserContactIdSync,
  refreshLinkedContactCard,
  refreshLinkedContactName,
  setUserContactId,
  useLinkedContact,
} from './use-linked-contact';

// Drive the native contacts APIs. `mock`-prefixed names are allowed inside a
// jest.mock factory.
const mockRequestPermissions = jest.fn();
const mockPresent = jest.fn();
const mockGetById = jest.fn();
jest.mock('expo-contacts/legacy', () => ({
  Fields: {
    Name: 'name',
    FirstName: 'firstName',
    MiddleName: 'middleName',
    LastName: 'lastName',
    Company: 'company',
    Nickname: 'nickname',
    PhoneNumbers: 'phoneNumbers',
    Emails: 'emails',
    Addresses: 'addresses',
    Birthday: 'birthday',
    Image: 'image',
    RawImage: 'rawImage',
  },
  requestPermissionsAsync: () => mockRequestPermissions(),
  presentContactPickerAsync: () => mockPresent(),
  getContactByIdAsync: (id: string, fields: string[]) => mockGetById(id, fields),
}));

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

// Control the display-name store so the sync logic can be asserted in isolation.
const mockName = { value: '' };
const mockSetDisplayName = jest.fn((name: string) => {
  mockName.value = name.trim();
});
jest.mock('./use-user-display-name', () => ({
  getUserDisplayName: () => mockName.value,
  setUserDisplayName: (name: string) => mockSetDisplayName(name),
}));

const contact = (overrides: Partial<ExistingContact> = {}): ExistingContact =>
  ({ id: 'OS-1', contactType: 'person', name: '', ...overrides }) as ExistingContact;

beforeEach(() => {
  clearUserContactId();
  for (const key of Object.keys(mockSettings)) delete mockSettings[key];
  mockName.value = '';
  mockRequestPermissions.mockReset();
  mockPresent.mockReset();
  mockGetById.mockReset();
  mockSetDisplayName.mockClear();
});

describe('linked-contact store', () => {
  it('should store, read, and persist the linked contact id', () => {
    setUserContactId('OS-42');

    const id = getUserContactId();

    expect(id).toBe('OS-42');
    expect(mockSettings.user_contact_id).toBe('OS-42');
  });

  it('should load the saved id synchronously', () => {
    mockSettings.user_contact_id = 'OS-7';

    loadUserContactIdSync();

    expect(getUserContactId()).toBe('OS-7');
  });

  it('should clear the id (and persist the empty value) on unlink', () => {
    setUserContactId('OS-42');

    clearUserContactId();

    expect(getUserContactId()).toBe('');
    expect(mockSettings.user_contact_id).toBe('');
  });
});

describe('linkMyContact', () => {
  it('should link the picked contact and set the display name from it', async () => {
    mockRequestPermissions.mockResolvedValue({ status: 'granted' });
    mockPresent.mockResolvedValue(contact({ id: 'OS-99', name: 'Grace Hopper' }));

    const result = await linkMyContact();

    expect(result).toEqual({
      status: 'linked',
      name: 'Grace Hopper',
      contact: { id: 'OS-99', contactType: 'person', name: 'Grace Hopper' },
    });
    expect(getUserContactId()).toBe('OS-99');
    expect(mockSetDisplayName).toHaveBeenCalledWith('Grace Hopper');
  });

  it('should re-fetch the full contact by id (with the photo) and return it', async () => {
    mockRequestPermissions.mockResolvedValue({ status: 'granted' });
    // The picker returns a TRIMMED contact without image data...
    mockPresent.mockResolvedValue(contact({ id: 'OS-99', name: 'Grace Hopper' }));
    // ...so linkMyContact re-fetches the full contact, which carries the photo.
    const full = contact({
      id: 'OS-99',
      name: 'Grace Hopper',
      imageAvailable: true,
      image: { uri: 'file:///caches/grace.jpg' },
    });
    mockGetById.mockResolvedValue(full);

    const result = await linkMyContact();

    expect(mockGetById).toHaveBeenCalledWith('OS-99', expect.arrayContaining(['image', 'rawImage']));
    expect(result).toEqual({ status: 'linked', name: 'Grace Hopper', contact: full });
  });

  it('should fall back to the picked contact when the by-id re-fetch fails', async () => {
    mockRequestPermissions.mockResolvedValue({ status: 'granted' });
    mockPresent.mockResolvedValue(contact({ id: 'OS-99', name: 'Grace Hopper' }));
    mockGetById.mockRejectedValue(new Error('read failed'));

    const result = await linkMyContact();

    expect(result).toEqual({
      status: 'linked',
      name: 'Grace Hopper',
      contact: { id: 'OS-99', contactType: 'person', name: 'Grace Hopper' },
    });
    expect(getUserContactId()).toBe('OS-99');
  });

  it('should report denied (with needsSettings) when permission is permanently denied', async () => {
    mockRequestPermissions.mockResolvedValue({ status: 'denied', canAskAgain: false });

    const result = await linkMyContact();

    expect(result).toEqual({ status: 'denied', needsSettings: true });
    expect(mockPresent).not.toHaveBeenCalled();
    expect(getUserContactId()).toBe('');
  });

  it('should report cancelled and change nothing when the picker is dismissed', async () => {
    mockRequestPermissions.mockResolvedValue({ status: 'granted' });
    mockPresent.mockResolvedValue(null);

    const result = await linkMyContact();

    expect(result).toEqual({ status: 'cancelled' });
    expect(getUserContactId()).toBe('');
    expect(mockSetDisplayName).not.toHaveBeenCalled();
  });
});

describe('refreshLinkedContactName', () => {
  it('should no-op when no card is linked', async () => {
    await refreshLinkedContactName();

    expect(mockGetById).not.toHaveBeenCalled();
    expect(mockSetDisplayName).not.toHaveBeenCalled();
  });

  it('should update the display name when the linked contact was renamed', async () => {
    setUserContactId('OS-42');
    mockName.value = 'Grace Hopper';
    mockGetById.mockResolvedValue(contact({ id: 'OS-42', name: 'Grace B. Hopper' }));

    await refreshLinkedContactName();

    expect(mockGetById).toHaveBeenCalledWith('OS-42', expect.any(Array));
    expect(mockSetDisplayName).toHaveBeenCalledWith('Grace B. Hopper');
  });

  it('should not rewrite the display name when the linked contact is unchanged', async () => {
    setUserContactId('OS-42');
    mockName.value = 'Grace Hopper';
    mockGetById.mockResolvedValue(contact({ id: 'OS-42', name: 'Grace Hopper' }));

    await refreshLinkedContactName();

    expect(mockSetDisplayName).not.toHaveBeenCalled();
  });

  it('should keep the last known name and not crash when the contact is gone', async () => {
    setUserContactId('OS-42');
    mockName.value = 'Grace Hopper';
    mockGetById.mockResolvedValue(undefined);

    await refreshLinkedContactName();

    expect(mockSetDisplayName).not.toHaveBeenCalled();
    expect(getUserContactId()).toBe('OS-42');
  });

  it('should not crash when the by-id read throws', async () => {
    setUserContactId('OS-42');
    mockName.value = 'Grace Hopper';
    mockGetById.mockRejectedValue(new Error('permission revoked'));

    await refreshLinkedContactName();

    expect(mockSetDisplayName).not.toHaveBeenCalled();
  });
});

describe('refreshLinkedContactCard', () => {
  it('should return null and not read when no card is linked', async () => {
    const result = await refreshLinkedContactCard();

    expect(result).toBeNull();
    expect(mockGetById).not.toHaveBeenCalled();
  });

  it('should re-fetch the full contact (with the photo) and return it', async () => {
    setUserContactId('OS-42');
    mockName.value = 'Grace Hopper';
    const full = contact({
      id: 'OS-42',
      name: 'Grace Hopper',
      imageAvailable: true,
      image: { uri: 'file:///caches/grace.jpg' },
    });
    mockGetById.mockResolvedValue(full);

    const result = await refreshLinkedContactCard();

    expect(mockGetById).toHaveBeenCalledWith('OS-42', expect.arrayContaining(['image', 'rawImage']));
    expect(result).toEqual(full);
  });

  it('should return null (keeping the name) when the contact is gone', async () => {
    setUserContactId('OS-42');
    mockName.value = 'Grace Hopper';
    mockGetById.mockResolvedValue(undefined);

    const result = await refreshLinkedContactCard();

    expect(result).toBeNull();
    expect(mockSetDisplayName).not.toHaveBeenCalled();
    expect(getUserContactId()).toBe('OS-42');
  });
});

describe('useLinkedContact', () => {
  it('should reactively reflect a link then an unlink', async () => {
    const seen: { contactId: string; notFound: boolean }[] = [];
    const Host = () => {
      const state = useLinkedContact();
      useEffect(() => {
        seen.push(state);
      }, [state]);
      return null;
    };

    await act(async () => {
      create(createElement(Host));
    });
    await act(async () => {
      setUserContactId('OS-42');
    });
    await act(async () => {
      clearUserContactId();
    });

    expect(seen[0]).toEqual({ contactId: '', notFound: false });
    expect(seen).toContainEqual({ contactId: 'OS-42', notFound: false });
    expect(seen[seen.length - 1]).toEqual({ contactId: '', notFound: false });
  });
});
