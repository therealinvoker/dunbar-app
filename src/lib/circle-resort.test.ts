/// <reference types="jest" />
import { Alert, Platform } from 'react-native';

import * as repository from '@/data/repository';
import { requestResortPrompt } from '@/hooks/use-resort-prompt';

import { CONNECTED_SOURCES_KEY, notifyImportComplete } from './circle-resort';

// circle-resort reaches the DB through the repository, which opens SQLite at load
// (no native binding under Jest). Mock the functions it uses.
jest.mock('@/data/repository', () => ({
  getSetting: jest.fn(),
  setSetting: jest.fn(() => Promise.resolve()),
  resortCirclesByQuota: jest.fn(() => Promise.resolve(0)),
  recordImportEvent: jest.fn(() => Promise.resolve()),
}));

// The web re-sort prompt now goes through the app's ConfirmDialog bridge instead
// of window.confirm; mock the bridge so we can assert it's invoked with Yes/No.
jest.mock('@/hooks/use-resort-prompt', () => ({ requestResortPrompt: jest.fn() }));

// notifyImportComplete is the funnel choke point that fires `import_completed`;
// mock analytics so no real network capture runs, and so the payload can be asserted.
jest.mock('@/lib/analytics', () => ({ captureEvent: jest.fn() }));
import { captureEvent } from '@/lib/analytics';
const mockedCaptureEvent = captureEvent as jest.MockedFunction<typeof captureEvent>;
const mockedRequestResortPrompt = requestResortPrompt as jest.MockedFunction<
  typeof requestResortPrompt
>;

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

  it('should fire import_completed with the source, counts and first_source_ever flag', async () => {
    mockedGetSetting.mockResolvedValue(undefined);

    await notifyImportComplete('spreadsheet', { added: 12, updated: 3 });
    await flush();

    expect(mockedCaptureEvent).toHaveBeenCalledWith('import_completed', {
      source: 'spreadsheet',
      added: 12,
      updated: 3,
      first_source_ever: true,
    });
  });

  it('should report first_source_ever false and zero counts when a later source omits counts', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts']));

    await notifyImportComplete('calendar');
    await flush();

    expect(mockedCaptureEvent).toHaveBeenCalledWith('import_completed', {
      source: 'calendar',
      added: 0,
      updated: 0,
      first_source_ever: false,
    });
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
    const resort = buttons.find((b) => b.text === 'Yes');
    resort?.onPress?.();
    await flush();

    expect(mockedResort).toHaveBeenCalledTimes(1);
  });

  it('should label the native prompt buttons Yes/No', async () => {
    mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts']));

    await notifyImportComplete('calendar');
    await flush();

    const buttons = alertSpy.mock.calls[0][2] as { text: string; style?: string }[];
    const labels = buttons.map((b) => b.text);

    expect(labels).toEqual(['No', 'Yes']);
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
    });

    it('should surface the app ConfirmDialog (not window.confirm), and re-sort when the user confirms Yes', async () => {
      mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts']));

      await notifyImportComplete('instagram', { added: 1500, updated: 0 });
      await flush();

      // The browser's native confirm is NOT used; the app dialog bridge is.
      expect(alertSpy).not.toHaveBeenCalled();
      expect(mockedRequestResortPrompt).toHaveBeenCalledTimes(1);
      const [{ title, message, onConfirm }] = mockedRequestResortPrompt.mock.calls[0];
      expect(title).toBe('Re-sort your circles?');
      expect(message).toContain('You added Instagram');

      // Nothing re-sorts until the user taps Yes (which invokes onConfirm).
      expect(mockedResort).not.toHaveBeenCalled();
      onConfirm();
      await flush();

      expect(mockedResort).toHaveBeenCalledTimes(1);
    });

    it('should NOT re-sort when the dialog is dismissed with No (onConfirm never fires)', async () => {
      mockedGetSetting.mockResolvedValue(JSON.stringify(['contacts']));

      await notifyImportComplete('instagram', { added: 1500, updated: 0 });
      await flush();

      // No is dismissal: the bridge was asked, but onConfirm is simply not called.
      expect(mockedRequestResortPrompt).toHaveBeenCalledTimes(1);
      expect(mockedResort).not.toHaveBeenCalled();
    });
  });
});
