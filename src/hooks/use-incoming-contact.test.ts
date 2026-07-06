/// <reference types="jest" />
import { act, create } from 'react-test-renderer';
import { createElement } from 'react';

import { useIncomingContact } from './use-incoming-contact';

// Drive the incoming URL and capture the foreground `url` listener so tests can
// fire it. `mock`-prefixed names are allowed inside a jest.mock factory.
let mockInitialUrl: string | null = null;
let mockUrlListener: ((event: { url: string }) => void) | null = null;
const mockRemove = jest.fn();
jest.mock('expo-linking', () => ({
  getInitialURL: () => Promise.resolve(mockInitialUrl),
  addEventListener: (_event: string, cb: (e: { url: string }) => void) => {
    mockUrlListener = cb;
    return { remove: mockRemove };
  },
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));

// Mock the importer wholesale so the real module (which imports the SQLite db)
// never loads under Jest. `isVCardUrl` comes from the pure `@/lib/vcard`.
const mockImport = jest.fn();
jest.mock('@/lib/incoming-contact', () => ({
  importSharedContactFile: (uri: string) => mockImport(uri),
}));

// A tiny host that just runs the hook, so we can mount it with react-test-renderer.
const Host = () => {
  useIncomingContact();
  return null;
};

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('useIncomingContact', () => {
  beforeEach(() => {
    mockInitialUrl = null;
    mockUrlListener = null;
    mockRemove.mockClear();
    mockPush.mockClear();
    mockImport.mockReset();
  });

  it('should import a launch .vcf URL and open the imported person', async () => {
    mockInitialUrl = 'file:///Inbox/Jane%20Doe.vcf';
    mockImport.mockResolvedValue({ parsed: 1, added: 1, personId: 'shared_jane@example.com' });

    await act(async () => {
      create(createElement(Host));
    });
    await flush();

    expect(mockImport).toHaveBeenCalledWith('file:///Inbox/Jane%20Doe.vcf');
    expect(mockPush).toHaveBeenCalledWith('/person/shared_jane@example.com');
  });

  it('should ignore a non-vCard deep link', async () => {
    mockInitialUrl = 'dunbar://person/abc';

    await act(async () => {
      create(createElement(Host));
    });
    await flush();

    expect(mockImport).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('should import a .vcf delivered via the foreground url event', async () => {
    mockImport.mockResolvedValue({ parsed: 1, added: 1, personId: 'shared_p1' });

    await act(async () => {
      create(createElement(Host));
    });
    await flush();

    await act(async () => {
      mockUrlListener?.({ url: 'file:///Inbox/Shared.vcf' });
    });
    await flush();

    expect(mockImport).toHaveBeenCalledWith('file:///Inbox/Shared.vcf');
    expect(mockPush).toHaveBeenCalledWith('/person/shared_p1');
  });

  it('should not navigate when the import resolves no person (duplicate / suppressed)', async () => {
    mockInitialUrl = 'file:///Inbox/Removed.vcf';
    mockImport.mockResolvedValue({ parsed: 1, added: 0, personId: undefined });

    await act(async () => {
      create(createElement(Host));
    });
    await flush();

    expect(mockImport).toHaveBeenCalledWith('file:///Inbox/Removed.vcf');
    expect(mockPush).not.toHaveBeenCalled();
  });
});
