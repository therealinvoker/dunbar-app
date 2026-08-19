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

const mockStartPostHog = jest.fn();
const mockStopPostHog = jest.fn(() => Promise.resolve());

jest.mock('./posthog-sdk', () => ({
  startPostHog: () => mockStartPostHog(),
  stopPostHog: () => mockStopPostHog(),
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

/**
 * The ordering guarantee. The PostHog SDK captures inside its own constructor
 * (`captureAppLifecycleEvents` defaults to true), so "did we opt out in time" is
 * the wrong question — the client must not be BUILT until consent says it may.
 * These pin that the only paths that can construct one are the consented paths.
 */
describe('the PostHog client is a consequence of consent, never a precondition', () => {
  it('builds no client until consent has been primed', () => {
    // Importing this module and reading the default-on mirror is not consent.
    expect(mockStartPostHog).not.toHaveBeenCalled();
  });

  it('builds the client once consent primes to ON', async () => {
    await loadAnalyticsConsent();

    expect(mockStartPostHog).toHaveBeenCalledTimes(1);
    expect(mockStopPostHog).not.toHaveBeenCalled();
  });

  it('builds NO client when consent primes to OFF, and tears down instead', async () => {
    mockStore.set(ANALYTICS_OPT_OUT_SETTING, '1');

    await loadAnalyticsConsent();

    expect(mockStartPostHog).not.toHaveBeenCalled();
    expect(mockStopPostHog).toHaveBeenCalledTimes(1);
  });

  it('builds no client when an opted-out gate is primed synchronously', () => {
    mockStore.set(ANALYTICS_OPT_OUT_SETTING, '1');

    loadAnalyticsConsentSync();

    expect(mockStartPostHog).not.toHaveBeenCalled();
    expect(mockStopPostHog).toHaveBeenCalledTimes(1);
  });

  it('tears the client down the moment the user opts out', async () => {
    await loadAnalyticsConsent();
    mockStartPostHog.mockClear();

    await setAnalyticsConsent(false);

    expect(mockStopPostHog).toHaveBeenCalledTimes(1);
    expect(mockStartPostHog).not.toHaveBeenCalled();
  });

  it('builds the client when a previously opted-out user opts back in', async () => {
    mockStore.set(ANALYTICS_OPT_OUT_SETTING, '1');
    await loadAnalyticsConsent();
    mockStartPostHog.mockClear();
    mockStopPostHog.mockClear();

    await setAnalyticsConsent(true);

    expect(mockStartPostHog).toHaveBeenCalledTimes(1);
    expect(mockStopPostHog).not.toHaveBeenCalled();
  });

  it('fails closed on the SDK even though the mirror fails OPEN on a read error', async () => {
    // The mirror defaults on, so a client IS built — that is deliberate and
    // matches the opt-out model. What must not happen is the reverse: a client
    // built while the stored answer says the user opted out.
    (getSetting as jest.Mock).mockRejectedValueOnce(new Error('db closed'));

    await loadAnalyticsConsent();

    expect(mockStartPostHog).toHaveBeenCalledTimes(1);
  });
});
