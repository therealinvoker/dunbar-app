/// <reference types="jest" />
import { Alert, Platform } from 'react-native';

import * as repository from '@/data/repository';

import { CONNECTED_SOURCES_KEY, notifyImportComplete } from './circle-resort';

// circle-resort reaches the DB through the repository, which opens SQLite at load
// (no native binding under Jest). Mock the functions it uses.
jest.mock('@/data/repository', () => ({
  getSetting: jest.fn(),
  setSetting: jest.fn(() => Promise.resolve()),
  resortCirclesByQuota: jest.fn(() => Promise.resolve(0)),
  recordImportEvent: jest.fn(() => Promise.resolve()),
}));

const mockedGetSetting = repository.getSetting as jest.MockedFunction<typeof repository.getSetting>;
const mockedSetSetting = repository.setSetting as jest.MockedFunction<typeof repository.setSetting>;
const mockedResort = repository.resortCirclesByQuota as jest.MockedFunction<
  typeof repository.resortCirclesByQuota
>;
const mockedRecordImportEvent = repository.recordImportEvent as jest.MockedFunction<
  typeof repository.recordImportEvent
>;

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('notifyImportComplete', () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  });

  afterEach(() => {
    alertSpy.mockRestore();
  });

  it('should auto-sort (no prompt) on the very first source connected', async () => {
    mockedGetSetting.mockResolvedValue(undefined);

    await notifyImportComplete('contacts');
    await flush();

    expect(mockedResort).toHaveBeenCalledTimes(1);
    expect(alertSpy).not.toHaveBeenCalled();
    // The source is recorded so the next connection is treated as "new/existing".
    expect(mockedSetSetting).toHaveBeenCalledWith(CONNECTED_SOURCES_KEY, JSON.stringify(['contacts']));
  });

  it('should prompt (not auto-sort) when a NEW source is added on top of existing ones', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts']));

    await notifyImportComplete('calendar');
    await flush();

    expect(mockedResort).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, body] = alertSpy.mock.calls[0];
    expect(title).toBe('Re-sort your circles?');
    expect(body).toContain('You added Calendar');
    expect(mockedSetSetting).toHaveBeenCalledWith(
      CONNECTED_SOURCES_KEY,
      JSON.stringify(['contacts', 'calendar']),
    );
  });

  it('should run the quota sort when the user taps Re-sort', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts']));

    await notifyImportComplete('spreadsheet');
    await flush();

    const buttons = alertSpy.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    const resort = buttons.find((b) => b.text === 'Re-sort');
    resort?.onPress?.();
    await flush();

    expect(mockedResort).toHaveBeenCalledTimes(1);
  });

  it('should auto-sort (no prompt) when Messages is the very first source connected', async () => {
    mockedGetSetting.mockResolvedValue(undefined);

    await notifyImportComplete('imessage');
    await flush();

    expect(mockedResort).toHaveBeenCalledTimes(1);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockedSetSetting).toHaveBeenCalledWith(
      CONNECTED_SOURCES_KEY,
      JSON.stringify(['imessage']),
    );
  });

  it('should prompt with a friendly name when Messages is added on top of existing sources', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts']));

    await notifyImportComplete('imessage');
    await flush();

    expect(mockedResort).not.toHaveBeenCalled();
    const [title, body] = alertSpy.mock.calls[0];
    expect(title).toBe('Re-sort your circles?');
    expect(body).toContain('You added Messages');
  });

  it('should do nothing when re-syncing an already-connected source with no new people', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts', 'calendar']));

    await notifyImportComplete('calendar');
    await flush();

    expect(mockedResort).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockedSetSetting).not.toHaveBeenCalled();
  });

  it('should prompt when a NEW source (Instagram) is added on top of an existing meta import', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts', 'meta']));

    await notifyImportComplete('instagram', { added: 1500, updated: 0 });
    await flush();

    expect(mockedResort).not.toHaveBeenCalled();
    const [title, body] = alertSpy.mock.calls[0];

    expect(title).toBe('Re-sort your circles?');
    expect(body).toContain('You added Instagram');
    expect(mockedSetSetting).toHaveBeenCalledWith(
      CONNECTED_SOURCES_KEY,
      JSON.stringify(['contacts', 'meta', 'instagram']),
    );
  });

  it('should prompt when a re-import of an already-connected source brings in new people', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts', 'instagram']));

    await notifyImportComplete('instagram', { added: 1500, updated: 20 });
    await flush();

    const [title, body] = alertSpy.mock.calls[0];

    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(title).toBe('Re-sort your circles?');
    expect(body).toContain('You added Instagram');
  });

  it('should stay silent when a re-import of an already-connected source adds nobody', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts', 'instagram']));

    await notifyImportComplete('instagram', { added: 0, updated: 5 });
    await flush();

    expect(mockedResort).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('should record the import event for an Instagram import', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['meta']));

    await notifyImportComplete('instagram', { added: 1500, updated: 0 });
    await flush();

    expect(mockedRecordImportEvent).toHaveBeenCalledWith({
      source: 'instagram',
      added: 1500,
      updated: 0,
    });
  });

  it('should log an import-history event with the passed counts', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts']));

    await notifyImportComplete('spreadsheet', { added: 42, updated: 3 });
    await flush();

    expect(mockedRecordImportEvent).toHaveBeenCalledWith({
      source: 'spreadsheet',
      added: 42,
      updated: 3,
    });
  });

  it('should log an import-history event even when re-syncing an already-connected source', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts', 'calendar']));

    await notifyImportComplete('calendar');
    await flush();

    expect(mockedRecordImportEvent).toHaveBeenCalledWith({
      source: 'calendar',
      added: undefined,
      updated: undefined,
    });
  });

  describe('on web (desktop)', () => {
    const realOS = Platform.OS;

    beforeEach(() => {
      Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    });

    afterEach(() => {
      Object.defineProperty(Platform, 'OS', { value: realOS, configurable: true });
      delete (globalThis as { confirm?: unknown }).confirm;
    });

    it('should surface a reachable window.confirm prompt and re-sort when accepted', async () => {
      mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts']));
      const confirmSpy = jest.fn((_message?: string) => true);
      (globalThis as { confirm?: unknown }).confirm = confirmSpy;

      await notifyImportComplete('instagram', { added: 1500, updated: 0 });
      await flush();

      const [message] = confirmSpy.mock.calls[0];

      expect(alertSpy).not.toHaveBeenCalled();
      expect(message).toContain('Re-sort your circles?');
      expect(message).toContain('You added Instagram');
      expect(mockedResort).toHaveBeenCalledTimes(1);
    });

    it('should NOT re-sort when the web confirm is dismissed', async () => {
      mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts']));
      (globalThis as { confirm?: unknown }).confirm = jest.fn(() => false);

      await notifyImportComplete('instagram', { added: 1500, updated: 0 });
      await flush();

      expect(mockedResort).not.toHaveBeenCalled();
    });
  });
});
