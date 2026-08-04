/// <reference types="jest" />
import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { DesktopCalendarConnectBridge } from './DesktopCalendarConnectBridge';

jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

const mockImport = jest.fn();
const mockGetSetting = jest.fn();
const mockSetSetting = jest.fn();
const mockSaveRefresh = jest.fn();
const mockClearReauth = jest.fn();
const mockRegisterSync = jest.fn();
const mockNotifyImport = jest.fn();
const mockRescore = jest.fn();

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
  parseCalendarAccounts: jest.fn(() => []),
  addOrUpdateCalendarAccount: jest.fn((_existing: unknown, acct: unknown) => [acct]),
  serializeCalendarAccounts: jest.fn(() => 'serialized'),
  calendarAccountsSubtitle: jest.fn(() => 'Google · me@example.com'),
}));

type ConnectBridge = (input: unknown) => Promise<unknown>;

const connectBridge = (): ConnectBridge =>
  (window as unknown as { __dunbarConnectGoogleCalendar: ConnectBridge }).__dunbarConnectGoogleCalendar;

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<DesktopCalendarConnectBridge />);
  });
  return tree;
}

describe('DesktopCalendarConnectBridge', () => {
  let originalOS: typeof Platform.OS;

  beforeEach(() => {
    originalOS = Platform.OS;
    mockImport.mockReset();
    mockGetSetting.mockReset();
    mockSetSetting.mockReset();
    mockSaveRefresh.mockReset();
    mockClearReauth.mockReset();
    mockRegisterSync.mockReset();
    mockNotifyImport.mockReset();
    mockRescore.mockReset();
    delete (window as unknown as { __dunbarConnectGoogleCalendar?: unknown }).__dunbarConnectGoogleCalendar;
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should not install the bridge on native', () => {
    Platform.OS = 'ios';

    render();

    const bridge = connectBridge();

    expect(bridge).toBeUndefined();
  });

  it('should reject a missing access token with a structured error', async () => {
    Platform.OS = 'web';
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await connectBridge()({ refreshToken: 'r1' });
    });

    expect(resolved).toEqual({ ok: false, error: 'missing access token' });
    expect(mockImport).not.toHaveBeenCalled();
  });

  it('should run the real import + persist refresh token and resolve ok on web', async () => {
    Platform.OS = 'web';
    mockImport.mockResolvedValue({ people: 3, email: 'me@example.com', newMeetings: 3 });
    mockGetSetting.mockResolvedValue(undefined);
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await connectBridge()({ accessToken: 'a1', refreshToken: 'r1' });
    });

    // The desktop chrome has no in-view progress UI, so the shared helper runs the import with no
    // progress callback (`undefined`).
    expect(mockImport).toHaveBeenCalledWith('a1', undefined);
    expect(mockSaveRefresh).toHaveBeenCalledWith('me@example.com', 'r1');
    expect(mockRegisterSync).toHaveBeenCalled();
    expect(resolved).toEqual({
      ok: true,
      people: 3,
      email: 'me@example.com',
      message: 'Google · me@example.com',
    });
  });

  it('should resolve a structured error (never reject) when the import throws', async () => {
    Platform.OS = 'web';
    mockImport.mockRejectedValue(new Error('boom'));
    render();

    let resolved: unknown;
    await act(async () => {
      resolved = await connectBridge()({ accessToken: 'a1' });
    });

    expect(resolved).toEqual({ ok: false, error: 'boom' });
  });

  it('should unregister the bridge on unmount', () => {
    Platform.OS = 'web';
    const tree = render();

    act(() => {
      tree.unmount();
    });

    const bridge = connectBridge();

    expect(bridge).toBeUndefined();
  });
});
