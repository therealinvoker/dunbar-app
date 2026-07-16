/// <reference types="jest" />
import * as contacts from '@/lib/contacts';
import * as repository from '@/data/repository';

import {
  autoSyncContacts,
  CONTACTS_IMPORTED_KEY,
  CONTACTS_LAST_SYNC_KEY,
} from './scoring';

// scoring reaches the db through the repository + native contacts; mock both so
// autoSyncContacts runs in isolation. The intake-circle routing is the contract
// under test: NEW rows must be filed into 'new', and existing people's circles
// are never touched (bulkAddPeople only assigns the circle on INSERT).
jest.mock('@/data/repository', () => ({
  getSetting: jest.fn(),
  setSetting: jest.fn(() => Promise.resolve()),
  recomputeAllScores: jest.fn(() => Promise.resolve()),
  hasEphemeralContactPhotos: jest.fn(() => false),
  hasRemoteContactPhotos: jest.fn(() => false),
  localizeRemoteContactPhotos: jest.fn(() => Promise.resolve()),
}));

jest.mock('@/lib/contacts', () => ({
  getContactsAccess: jest.fn(() => Promise.resolve({ granted: true })),
  importContacts: jest.fn(() => Promise.resolve({ granted: true, count: 2 })),
}));

const mockedGetSetting = repository.getSetting as jest.MockedFunction<typeof repository.getSetting>;
const mockedImportContacts = contacts.importContacts as jest.MockedFunction<
  typeof contacts.importContacts
>;

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('autoSyncContacts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Contacts previously connected; never synced before (throttle window open).
    mockedGetSetting.mockImplementation((key: string) =>
      Promise.resolve(key === CONTACTS_IMPORTED_KEY ? '1' : undefined),
    );
  });

  it('should route newly-discovered rows into the intake ("New") circle', async () => {
    autoSyncContacts();
    await flush();

    expect(mockedImportContacts).toHaveBeenCalledTimes(1);
    // Third arg is the target circle for NEW inserts only.
    expect(mockedImportContacts).toHaveBeenCalledWith(undefined, undefined, 'new');
  });

  it('should stamp the last-sync time so it self-throttles', async () => {
    autoSyncContacts();
    await flush();

    const setSetting = repository.setSetting as jest.MockedFunction<typeof repository.setSetting>;
    const keysWritten = setSetting.mock.calls.map((c) => c[0]);

    expect(keysWritten).toContain(CONTACTS_LAST_SYNC_KEY);
  });
});
