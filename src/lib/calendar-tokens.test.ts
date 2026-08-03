/// <reference types="jest" />
import {
  clearCalendarRefreshTokens,
  deleteCalendarRefreshToken,
  getCalendarRefreshToken,
  saveCalendarRefreshToken,
} from './calendar-tokens';

// Back the storage adapter with an in-memory settings map so the token
// roundtrip can be asserted without a real database.
const store = new Map<string, string>();
const mockSetSetting = jest.fn(async (k: string, v: string) => void store.set(k, v));
const mockGetSetting = jest.fn(async (k: string) => store.get(k));
const mockDeleteSetting = jest.fn(async (k: string) => void store.delete(k));
jest.mock('@/data/repository', () => ({
  setSetting: (...a: unknown[]) => mockSetSetting(a[0] as string, a[1] as string),
  getSetting: (...a: unknown[]) => mockGetSetting(a[0] as string),
  deleteSetting: (...a: unknown[]) => mockDeleteSetting(a[0] as string),
}));

beforeEach(() => {
  store.clear();
  mockSetSetting.mockClear();
  mockGetSetting.mockClear();
  mockDeleteSetting.mockClear();
});

describe('calendar-tokens', () => {
  it('should round-trip a refresh token keyed by account email', async () => {
    await saveCalendarRefreshToken('me@example.com', 'refresh-abc');

    const token = await getCalendarRefreshToken('me@example.com');

    expect(token).toBe('refresh-abc');
  });

  it('should normalize the email so case/whitespace variants share one token', async () => {
    await saveCalendarRefreshToken('Me@Example.com', 'refresh-xyz');

    const token = await getCalendarRefreshToken('  me@example.com ');

    expect(token).toBe('refresh-xyz');
  });

  it('should return null when no token is stored for the account', async () => {
    const token = await getCalendarRefreshToken('nobody@example.com');

    expect(token).toBeNull();
  });

  it('should not persist anything for a blank email or blank token', async () => {
    await saveCalendarRefreshToken('', 'refresh');
    await saveCalendarRefreshToken('me@example.com', '');

    expect(mockSetSetting).not.toHaveBeenCalled();
  });

  it('should delete a stored token', async () => {
    await saveCalendarRefreshToken('me@example.com', 'refresh-abc');

    await deleteCalendarRefreshToken('me@example.com');
    const token = await getCalendarRefreshToken('me@example.com');

    expect(token).toBeNull();
  });

  it('should clear tokens for every listed account', async () => {
    await saveCalendarRefreshToken('a@example.com', 't-a');
    await saveCalendarRefreshToken('b@example.com', 't-b');

    await clearCalendarRefreshTokens(['a@example.com', 'b@example.com']);
    const a = await getCalendarRefreshToken('a@example.com');
    const b = await getCalendarRefreshToken('b@example.com');

    expect(a).toBeNull();
    expect(b).toBeNull();
  });
});
