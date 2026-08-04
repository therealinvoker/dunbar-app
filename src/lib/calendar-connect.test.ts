/// <reference types="jest" />
import { importAndRecordGoogleCalendar } from './calendar-connect';

const mockImport = jest.fn();
const mockGetSetting = jest.fn();
const mockSetSetting = jest.fn();
const mockSaveRefresh = jest.fn();
const mockClearReauth = jest.fn();
const mockRegisterSync = jest.fn();
const mockNotifyImport = jest.fn();
const mockRescore = jest.fn();
const mockParseAccounts = jest.fn();
const mockAddOrUpdate = jest.fn();
const mockSerialize = jest.fn();
const mockSubtitle = jest.fn();

jest.mock('@/data/repository', () => ({
  CAL_CONNECTED_SETTING_KEY: 'cal_connected',
  getSetting: (...a: unknown[]) => mockGetSetting(...a),
  setSetting: (...a: unknown[]) => mockSetSetting(...a),
}));
jest.mock('@/lib/google-calendar', () => ({
  importGoogleCalendar: (...a: unknown[]) => mockImport(...a),
}));
jest.mock('@/lib/calendar-tokens', () => ({
  saveCalendarRefreshToken: (...a: unknown[]) => mockSaveRefresh(...a),
}));
jest.mock('@/lib/calendar-google-sync', () => ({
  clearCalendarReauthNeeded: (...a: unknown[]) => mockClearReauth(...a),
}));
jest.mock('@/lib/calendar-sync', () => ({
  registerCalendarSyncTask: (...a: unknown[]) => mockRegisterSync(...a),
}));
jest.mock('@/lib/circle-resort', () => ({
  notifyImportComplete: (...a: unknown[]) => mockNotifyImport(...a),
}));
jest.mock('@/lib/scoring', () => ({
  rescoreInBackground: (...a: unknown[]) => mockRescore(...a),
}));
jest.mock('@/lib/calendar-accounts', () => ({
  parseCalendarAccounts: (...a: unknown[]) => mockParseAccounts(...a),
  addOrUpdateCalendarAccount: (...a: unknown[]) => mockAddOrUpdate(...a),
  serializeCalendarAccounts: (...a: unknown[]) => mockSerialize(...a),
  calendarAccountsSubtitle: (...a: unknown[]) => mockSubtitle(...a),
}));

beforeEach(() => {
  mockImport.mockReset();
  mockGetSetting.mockReset().mockResolvedValue(undefined);
  mockSetSetting.mockReset();
  mockSaveRefresh.mockReset();
  mockClearReauth.mockReset();
  mockRegisterSync.mockReset();
  mockNotifyImport.mockReset();
  mockRescore.mockReset();
  mockParseAccounts.mockReset().mockReturnValue([]);
  mockAddOrUpdate.mockReset().mockImplementation((_existing: unknown, acct: unknown) => [acct]);
  mockSerialize.mockReset().mockReturnValue('serialized');
  mockSubtitle.mockReset().mockReturnValue(undefined);
});

describe('importAndRecordGoogleCalendar', () => {
  it('should import, persist the refresh token, register sync, and return the account summary', async () => {
    mockImport.mockResolvedValue({ newMeetings: 3, people: 3, email: 'me@example.com' });
    mockSubtitle.mockReturnValue('Google · me@example.com');

    const outcome = await importAndRecordGoogleCalendar('access-tok', 'refresh-tok');

    expect(mockImport).toHaveBeenCalledWith('access-tok', undefined);
    expect(mockSaveRefresh).toHaveBeenCalledWith('me@example.com', 'refresh-tok');
    expect(mockClearReauth).toHaveBeenCalledWith('me@example.com');
    expect(mockRegisterSync).toHaveBeenCalledTimes(1);
    expect(mockSetSetting).toHaveBeenCalledWith('cal_connected', 'serialized');
    expect(mockRescore).toHaveBeenCalledTimes(1);
    expect(mockNotifyImport).toHaveBeenCalledWith('calendar');
    expect(outcome).toEqual({ people: 3, email: 'me@example.com', message: 'Google · me@example.com' });
  });

  it('should add-or-update the account with the "Sorted N people" message read fresh from settings', async () => {
    mockImport.mockResolvedValue({ newMeetings: 2, people: 2, email: 'me@example.com' });
    mockGetSetting.mockResolvedValue('existing-accounts-blob');
    mockParseAccounts.mockReturnValue([{ email: 'old@example.com' }]);

    await importAndRecordGoogleCalendar('access-tok', 'refresh-tok');

    expect(mockGetSetting).toHaveBeenCalledWith('cal_connected');
    expect(mockParseAccounts).toHaveBeenCalledWith('existing-accounts-blob');
    expect(mockAddOrUpdate).toHaveBeenCalledWith([{ email: 'old@example.com' }], {
      email: 'me@example.com',
      message: 'Sorted 2 people from your meetings',
    });
  });

  it('should fall back to the run summary when there is no accounts subtitle', async () => {
    mockImport.mockResolvedValue({ newMeetings: 1, people: 1, email: 'me@example.com' });
    mockSubtitle.mockReturnValue(undefined);

    const outcome = await importAndRecordGoogleCalendar('access-tok', 'refresh-tok');

    expect(outcome.message).toBe('Sorted 1 people from your meetings');
  });

  it('should use the zero-contacts copy when the import brings in no new people', async () => {
    mockImport.mockResolvedValue({ newMeetings: 0, people: 0, email: 'me@example.com' });

    const outcome = await importAndRecordGoogleCalendar('access-tok', 'refresh-tok');

    expect(outcome.message).toBe('Connected — no new meeting contacts');
    expect(mockAddOrUpdate).toHaveBeenCalledWith([], {
      email: 'me@example.com',
      message: 'Connected — no new meeting contacts',
    });
  });

  it('should still import but persist nothing when the refresh token is omitted', async () => {
    mockImport.mockResolvedValue({ newMeetings: 2, people: 2, email: 'me@example.com' });

    await importAndRecordGoogleCalendar('access-tok');

    expect(mockImport).toHaveBeenCalledWith('access-tok', undefined);
    expect(mockSaveRefresh).not.toHaveBeenCalled();
    expect(mockClearReauth).not.toHaveBeenCalled();
    expect(mockRegisterSync).toHaveBeenCalledTimes(1);
  });

  it('should forward a progress callback into the importer', async () => {
    mockImport.mockResolvedValue({ newMeetings: 1, people: 1, email: 'me@example.com' });
    const onProgress = jest.fn();

    await importAndRecordGoogleCalendar('access-tok', 'refresh-tok', onProgress);

    expect(mockImport).toHaveBeenCalledWith('access-tok', onProgress);
  });

  it('should propagate an import failure to the caller (no persistence)', async () => {
    mockImport.mockRejectedValue(new Error('boom'));

    await expect(importAndRecordGoogleCalendar('access-tok', 'refresh-tok')).rejects.toThrow('boom');
    expect(mockSaveRefresh).not.toHaveBeenCalled();
    expect(mockSetSetting).not.toHaveBeenCalled();
    expect(mockNotifyImport).not.toHaveBeenCalled();
  });
});
