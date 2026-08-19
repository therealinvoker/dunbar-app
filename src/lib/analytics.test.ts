/**
 * The capture path has to hold two promises at once: it must NEVER transmit when
 * the user has opted out, and it must NEVER let a raw id/token reach PostHog. The
 * route normalizer is pure (so it's tested directly), and the capture tests mock
 * the network so an opted-out no-op and the attached global properties can be
 * asserted without a real request.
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

const mockFetch = jest.fn(() => Promise.resolve({ ok: true } as Response));
jest.mock('@/lib/fetch-timeout', () => ({
  fetchWithTimeout: (...args: unknown[]) => mockFetch(...args),
}));

// Pin the app version so the `app_version` global property is deterministic.
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '9.9.9' } },
}));

import { captureEvent, normalizeRoute, screenName, trackAppOpened, trackScreen } from './analytics';
import { __setAnalyticsEnabledForTests } from './analytics/consent';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** The parsed JSON body of the Nth (default: first) capture POST. */
function capturedBody(call = 0): Record<string, any> {
  const [, init] = mockFetch.mock.calls[call] as [string, { body: string }];
  return JSON.parse(init.body);
}

beforeEach(() => {
  mockStore.clear();
  mockStore.set('anon_id', 'dev_fixed');
  mockFetch.mockClear();
  __setAnalyticsEnabledForTests(true);
});

describe('normalizeRoute', () => {
  it('strips a numeric person id to the route template', () => {
    const route = normalizeRoute('/person/123');

    expect(route).toBe('/person/[id]');
  });

  it('strips a token segment following a known dynamic parent', () => {
    const friendUpdate = normalizeRoute('/friend-update/abc123xyz');
    const circleInvite = normalizeRoute('/circle-invite/SECRET-TOKEN');

    expect(friendUpdate).toBe('/friend-update/[token]');
    expect(circleInvite).toBe('/circle-invite/[token]');
  });

  it('leaves static tab routes untouched', () => {
    const circles = normalizeRoute('/circles');
    const today = normalizeRoute('/today');

    expect(circles).toBe('/circles');
    expect(today).toBe('/today');
  });

  it('leaves onboarding routes untouched', () => {
    const connect = normalizeRoute('/onboarding/connect-sources');

    expect(connect).toBe('/onboarding/connect-sources');
  });

  it('drops any query string before normalizing', () => {
    const route = normalizeRoute('/person/42?ref=today');

    expect(route).toBe('/person/[id]');
  });

  it('degrades a stray numeric segment to [id] as a safety net', () => {
    const route = normalizeRoute('/shared-circle/77');

    expect(route).toBe('/shared-circle/[id]');
  });

  it('maps the app root to "/"', () => {
    const route = normalizeRoute('/');

    expect(route).toBe('/');
  });
});

describe('screenName', () => {
  it('maps the primary tab routes to curated labels', () => {
    expect(screenName('/today')).toBe('Today');
    expect(screenName('/circles')).toBe('Circles');
    expect(screenName('/insights')).toBe('Insights');
    expect(screenName('/settings')).toBe('Settings');
  });

  it('ignores an Expo Router group segment like (tabs)', () => {
    expect(screenName('/(tabs)/today')).toBe('Today');
    expect(screenName('/(tabs)/settings')).toBe('Settings');
  });

  it('labels the person route without leaking the id', () => {
    expect(screenName('/person/[id]')).toBe('Person');
  });

  it('labels onboarding routes as "Onboarding: <Step>"', () => {
    expect(screenName('/onboarding/connect-sources')).toBe('Onboarding: Connect Sources');
    expect(screenName('/onboarding/welcome')).toBe('Onboarding: Welcome');
  });

  it('maps the app root to "Home"', () => {
    expect(screenName('/')).toBe('Home');
  });

  it('falls back to a Title-Cased label from the last static segment', () => {
    expect(screenName('/friend-update/[token]')).toBe('Friend Update');
    expect(screenName('/shared-circle/[id]')).toBe('Shared Circle');
  });
});

describe('captureEvent — consent gate', () => {
  it('no-ops (no network) when the user has opted out', async () => {
    __setAnalyticsEnabledForTests(false);

    await captureEvent('screen_view', { screen: '/circles' });

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('posts to PostHog when analytics are enabled', async () => {
    await captureEvent('screen_view', { screen: '/circles' });

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('captureEvent — global properties', () => {
  it('attaches platform, app_version, is_desktop and $lib to every event', async () => {
    await captureEvent('some_event', { extra: 1 });

    const body = capturedBody();

    expect(body.properties.$lib).toBe('dunbar-app');
    expect(body.properties.platform).toBe('ios');
    expect(body.properties.app_version).toBe('9.9.9');
    expect(body.properties.is_desktop).toBe(false);
    expect(body.properties.extra).toBe(1);
  });
});

describe('trackScreen', () => {
  it('fires screen_view carrying only the normalized route template', async () => {
    trackScreen('/person/999');
    await flush();

    const body = capturedBody();

    expect(body.event).toBe('screen_view');
    expect(body.properties.screen).toBe('/person/[id]');
    expect(body.properties.$screen_name).toBe('Person');
  });

  it('never transmits a raw id when opted out', async () => {
    __setAnalyticsEnabledForTests(false);

    trackScreen('/person/999');
    await flush();

    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('trackAppOpened', () => {
  it('fires app_opened with the cold_start flag', async () => {
    trackAppOpened(true);
    await flush();

    const body = capturedBody();

    expect(body.event).toBe('app_opened');
    expect(body.properties.cold_start).toBe(true);
  });
});
