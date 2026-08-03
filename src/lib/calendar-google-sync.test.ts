/// <reference types="jest" />
import {
  hasConnectedGoogleAccounts,
  MIN_SYNC_INTERVAL_MS,
  syncGoogleCalendars,
} from './calendar-google-sync';

const mockRefreshAsync = jest.fn();
jest.mock('expo-auth-session', () => ({
  refreshAsync: (...a: unknown[]) => mockRefreshAsync(...a),
}));

const mockImportGoogleCalendar = jest.fn();
jest.mock('@/lib/google-calendar', () => ({
  importGoogleCalendar: (...a: unknown[]) => mockImportGoogleCalendar(...a),
}));

const mockGetRefreshToken = jest.fn();
const mockDeleteRefreshToken = jest.fn();
jest.mock('@/lib/calendar-tokens', () => ({
  getCalendarRefreshToken: (...a: unknown[]) => mockGetRefreshToken(...a),
  deleteCalendarRefreshToken: (...a: unknown[]) => mockDeleteRefreshToken(...a),
}));

jest.mock('@/lib/google-oauth', () => ({
  GOOGLE_CALENDAR_CLIENT: { clientId: 'cid', reversedClientId: 'rid', scopes: ['scope'] },
  GOOGLE_DISCOVERY: { tokenEndpoint: 'https://oauth2.googleapis.com/token' },
}));

// In-memory settings; `parseCalendarAccounts` stays real (pure).
const CAL_CONNECTED_SETTING_KEY = 'connected_cal_google';
const mockSettings = new Map<string, string>();
jest.mock('@/data/repository', () => ({
  CAL_CONNECTED_SETTING_KEY: 'connected_cal_google',
  getSetting: (k: string) => Promise.resolve(mockSettings.get(k)),
  setSetting: (k: string, v: string) => Promise.resolve(void mockSettings.set(k, v)),
}));

/** Seed the connected-accounts marker with the given emails. */
function connectAccounts(emails: string[]): void {
  mockSettings.set(
    CAL_CONNECTED_SETTING_KEY,
    JSON.stringify(emails.map((email) => ({ email, message: 'Connected' }))),
  );
}

beforeEach(() => {
  mockSettings.clear();
  mockRefreshAsync.mockReset().mockResolvedValue({ accessToken: 'access-1' });
  mockImportGoogleCalendar.mockReset().mockResolvedValue({ newMeetings: 0, people: 0, email: '' });
  mockGetRefreshToken.mockReset().mockResolvedValue('refresh-token');
  mockDeleteRefreshToken.mockReset().mockResolvedValue(undefined);
});

describe('syncGoogleCalendars', () => {
  it('should refresh + import EVERY connected account', async () => {
    connectAccounts(['a@example.com', 'b@example.com']);

    const summary = await syncGoogleCalendars({ force: true });

    expect(mockImportGoogleCalendar).toHaveBeenCalledTimes(2);
    expect(summary.ran).toBe(true);
    expect(summary.synced).toBe(2);
  });

  it('should use an incremental (recent, past) window for the periodic pull', async () => {
    connectAccounts(['a@example.com']);
    const before = Date.now();

    await syncGoogleCalendars({ force: true });

    const [, , options] = mockImportGoogleCalendar.mock.calls[0];
    const sinceMs = (options as { sinceMs: number }).sinceMs;

    expect(sinceMs).toBeLessThanOrEqual(before);
  });

  it('should skip (throttle) a foreground run within the min interval, then run when forced', async () => {
    connectAccounts(['a@example.com']);
    mockSettings.set('cal_google_synced_at', String(Date.now()));

    const throttled = await syncGoogleCalendars();

    expect(throttled.ran).toBe(false);
    expect(throttled.reason).toBe('throttled');
    expect(mockImportGoogleCalendar).not.toHaveBeenCalled();

    const forced = await syncGoogleCalendars({ force: true });

    expect(forced.ran).toBe(true);
  });

  it('should run a foreground sync once the min interval has elapsed', async () => {
    connectAccounts(['a@example.com']);
    mockSettings.set('cal_google_synced_at', String(Date.now() - MIN_SYNC_INTERVAL_MS - 1000));

    const summary = await syncGoogleCalendars();

    expect(summary.ran).toBe(true);
    expect(mockImportGoogleCalendar).toHaveBeenCalledTimes(1);
  });

  it('should drop a revoked refresh token and flag the account for re-auth (no crash)', async () => {
    connectAccounts(['a@example.com']);
    mockRefreshAsync.mockRejectedValue(new Error('invalid_grant'));

    const summary = await syncGoogleCalendars({ force: true });

    expect(mockDeleteRefreshToken).toHaveBeenCalledWith('a@example.com');
    expect(summary.revoked).toBe(1);
    expect(summary.reauthEmails).toContain('a@example.com');
    expect(mockImportGoogleCalendar).not.toHaveBeenCalled();
  });

  it('should treat a transient/offline refresh failure as an error WITHOUT dropping the token', async () => {
    connectAccounts(['a@example.com']);
    mockRefreshAsync.mockRejectedValue(new Error('Network request failed'));

    const summary = await syncGoogleCalendars({ force: true });

    expect(summary.errored).toBe(1);
    expect(mockDeleteRefreshToken).not.toHaveBeenCalled();
    expect(mockImportGoogleCalendar).not.toHaveBeenCalled();
  });

  it('should skip an account that has no stored refresh token', async () => {
    connectAccounts(['a@example.com']);
    mockGetRefreshToken.mockResolvedValue(null);

    const summary = await syncGoogleCalendars({ force: true });

    expect(summary.synced).toBe(0);
    expect(mockImportGoogleCalendar).not.toHaveBeenCalled();
  });

  it('should not run when no Google account is connected', async () => {
    connectAccounts([]);

    const summary = await syncGoogleCalendars({ force: true });

    expect(summary.ran).toBe(false);
    expect(summary.reason).toBe('no-accounts');
  });
});

describe('hasConnectedGoogleAccounts', () => {
  it('should be true when an account with an email is connected', async () => {
    connectAccounts(['a@example.com']);

    const result = await hasConnectedGoogleAccounts();

    expect(result).toBe(true);
  });

  it('should be false when nothing is connected', async () => {
    const result = await hasConnectedGoogleAccounts();

    expect(result).toBe(false);
  });
});
