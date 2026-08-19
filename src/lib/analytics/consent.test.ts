/**
 * The analytics consent gate has one property that matters most: turning the
 * toggle off must stop capture at RUNTIME, immediately, not merely hide a row of
 * UI or take effect on the next launch. These tests pin that, plus the
 * default-on (opt-out) semantics for an install that has never seen the setting.
 */

const mockStore = new Map<string, string>();

jest.mock('@/data/repository', () => ({
  getSetting: jest.fn((key: string) => Promise.resolve(mockStore.get(key))),
  getSettingSync: jest.fn((key: string) => mockStore.get(key)),
  setSetting: jest.fn((key: string, value: string) => {
    mockStore.set(key, value);
    return Promise.resolve();
  }),
}));

import { getSetting, setSetting } from '@/data/repository';

import {
  ANALYTICS_OPT_OUT_SETTING,
  __setAnalyticsEnabledForTests,
  isAnalyticsEnabled,
  isAnalyticsOn,
  loadAnalyticsConsent,
  loadAnalyticsConsentSync,
  optOutValueForAnalytics,
  setAnalyticsConsent,
} from './consent';

beforeEach(() => {
  mockStore.clear();
  __setAnalyticsEnabledForTests(true);
  jest.clearAllMocks();
});

describe('isAnalyticsOn — default on (opt-out)', () => {
  it('is ON when the setting has never been written', () => {
    const whenUndefined = isAnalyticsOn(undefined);
    const whenNull = isAnalyticsOn(null);

    expect(whenUndefined).toBe(true);
    expect(whenNull).toBe(true);
  });

  it('is ON for the explicit opted-in value', () => {
    const result = isAnalyticsOn('0');

    expect(result).toBe(true);
  });

  it('is OFF only for the explicit opt-out value', () => {
    const result = isAnalyticsOn('1');

    expect(result).toBe(false);
  });

  it('round-trips through the stored representation', () => {
    const onRoundTrip = isAnalyticsOn(optOutValueForAnalytics(true));
    const offRoundTrip = isAnalyticsOn(optOutValueForAnalytics(false));

    expect(onRoundTrip).toBe(true);
    expect(offRoundTrip).toBe(false);
  });
});

describe('the synchronous gate', () => {
  it('primes to ON from the database on a fresh install (no stored row)', async () => {
    const primed = await loadAnalyticsConsent();

    expect(primed).toBe(true);
    expect(isAnalyticsEnabled()).toBe(true);
    expect(getSetting).toHaveBeenCalledWith(ANALYTICS_OPT_OUT_SETTING);
  });

  it('closes after priming when the user has opted out', async () => {
    mockStore.set(ANALYTICS_OPT_OUT_SETTING, '1');

    const primed = await loadAnalyticsConsent();

    expect(primed).toBe(false);
    expect(isAnalyticsEnabled()).toBe(false);
  });

  it('primes synchronously too', () => {
    mockStore.set(ANALYTICS_OPT_OUT_SETTING, '1');
    const whenOptedOut = loadAnalyticsConsentSync();

    mockStore.set(ANALYTICS_OPT_OUT_SETTING, '0');
    const whenOptedIn = loadAnalyticsConsentSync();

    expect(whenOptedOut).toBe(false);
    expect(whenOptedIn).toBe(true);
  });

  it('fails OPEN (default-on) when the database read throws', async () => {
    __setAnalyticsEnabledForTests(false);
    (getSetting as jest.Mock).mockRejectedValueOnce(new Error('db closed'));

    const primed = await loadAnalyticsConsent();

    expect(primed).toBe(true);
    expect(isAnalyticsEnabled()).toBe(true);
  });
});

describe('setAnalyticsConsent — enforcement, not just persistence', () => {
  it('closes the runtime gate BEFORE the write completes', async () => {
    await loadAnalyticsConsent();
    expect(isAnalyticsEnabled()).toBe(true);

    let resolveWrite: (() => void) | undefined;
    (setSetting as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve;
        }),
    );

    const pending = setAnalyticsConsent(false);
    // The write has NOT settled yet, and capture is already forbidden.
    const gateDuringWrite = isAnalyticsEnabled();
    resolveWrite?.();
    await pending;

    expect(gateDuringWrite).toBe(false);
    expect(isAnalyticsEnabled()).toBe(false);
  });

  it('persists the opt-out so it is respected on the next launch', async () => {
    await setAnalyticsConsent(false);
    const stored = mockStore.get(ANALYTICS_OPT_OUT_SETTING);

    // Simulate a fresh launch: default-on mirror, then primed from the stored value.
    __setAnalyticsEnabledForTests(true);
    const reprimed = await loadAnalyticsConsent();

    expect(stored).toBe('1');
    expect(reprimed).toBe(false);
  });

  it('persists an opt back in', async () => {
    await setAnalyticsConsent(false);
    await setAnalyticsConsent(true);
    const stored = mockStore.get(ANALYTICS_OPT_OUT_SETTING);

    expect(stored).toBe('0');
    expect(isAnalyticsEnabled()).toBe(true);
  });
});
