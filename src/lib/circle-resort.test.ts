/// <reference types="jest" />
import { Alert } from 'react-native';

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

  it('should do nothing when re-syncing an already-connected source', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts', 'calendar']));

    await notifyImportComplete('calendar');
    await flush();

    expect(mockedResort).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockedSetSetting).not.toHaveBeenCalled();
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
});
