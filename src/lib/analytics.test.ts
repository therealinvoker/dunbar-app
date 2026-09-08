/**
 * The capture path has to hold two promises at once: it must NEVER transmit when
 * the user has opted out, and it must NEVER let a raw id, token or name reach
 * PostHog. The route normalizer is pure (so it's tested directly), and the
 * capture tests stand a fake client in for the PostHog SDK so an opted-out no-op,
 * the attached global properties, and the exact property shape of every product
 * event can be asserted without a real client or a real request.
 *
 * The product events are covered HERE rather than through their screens on
 * purpose: they exist as named functions precisely so the consent gate and the
 * property shape can be checked without rendering Today or the add-contact form.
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

const mockCapture = jest.fn();
const mockIdentify = jest.fn();
/** Null stands for "consent never opened the client" — the pre-consent state. */
let mockClient: { capture: jest.Mock; identify: jest.Mock } | null = null;

jest.mock('@/lib/analytics/posthog-sdk', () => ({
  getPostHog: () => mockClient,
  startPostHog: jest.fn(() => mockClient),
  stopPostHog: jest.fn(() => Promise.resolve()),
  isPostHogConfigured: () => true,
}));

// Pin the app version so the `app_version` global property is deterministic.
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '9.9.9' } },
}));

// Pin the running-bundle identity so the OTA global properties are deterministic.
jest.mock('expo-updates', () => ({
  updateId: 'update-abc123',
  channel: 'production',
  runtimeVersion: '1.5.0',
  createdAt: new Date('2026-08-28T18:53:00Z'),
  isEmbeddedLaunch: false,
  emergencyLaunchReason: null,
}));

import {
  __resetAnalyticsIdentityForTests,
  __resetScreenDwellForTests,
  captureEvent,
  circleTier,
  normalizeRoute,
  screenName,
  trackAddFriendCtaPressed,
  trackAppOpened,
  trackCircleCreated,
  trackContactCreated,
  trackContactPickerOpened,
  trackReachOutRecorded,
  trackScreen,
} from './analytics';
import { __setAnalyticsEnabledForTests } from './analytics/consent';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** The (event, properties) pair of the Nth (default: first) capture. */
function captured(call = 0): { event: string; properties: Record<string, any> } {
  const [event, properties] = mockCapture.mock.calls[call] as [string, Record<string, any>];
  return { event, properties };
}

beforeEach(() => {
  mockStore.clear();
  mockStore.set('anon_id', 'dev_fixed');
  mockCapture.mockClear();
  mockIdentify.mockClear();
  mockClient = { capture: mockCapture, identify: mockIdentify };
  __setAnalyticsEnabledForTests(true);
  __resetAnalyticsIdentityForTests();
  __resetScreenDwellForTests();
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
  it('no-ops when the user has opted out', async () => {
    __setAnalyticsEnabledForTests(false);

    await captureEvent('screen_view', { screen: '/circles' });

    expect(mockCapture).not.toHaveBeenCalled();
  });

  it('captures through the SDK when analytics are enabled', async () => {
    await captureEvent('screen_view', { screen: '/circles' });

    expect(mockCapture).toHaveBeenCalledTimes(1);
  });

  it('no-ops when consent has not yet built a client, even with the mirror open', async () => {
    // The pre-consent state: the mirror defaults ON, but the SDK client does not
    // exist until `loadAnalyticsConsent` resolves. Nothing may be transmitted.
    mockClient = null;

    await captureEvent('app_opened', { cold_start: true });

    expect(mockCapture).not.toHaveBeenCalled();
    expect(mockIdentify).not.toHaveBeenCalled();
  });
});

describe('captureEvent — identity', () => {
  it('identifies with the stored anon id exactly once per session', async () => {
    await captureEvent('one');
    await captureEvent('two');
    await captureEvent('three');

    expect(mockIdentify).toHaveBeenCalledTimes(1);
    expect(mockIdentify).toHaveBeenCalledWith('dev_fixed');
    expect(mockCapture).toHaveBeenCalledTimes(3);
  });

  it('never identifies an opted-out user', async () => {
    __setAnalyticsEnabledForTests(false);

    await captureEvent('one');

    expect(mockIdentify).not.toHaveBeenCalled();
  });
});

describe('captureEvent — global properties', () => {
  it('attaches platform, app_version, is_desktop and $lib to every event', async () => {
    await captureEvent('some_event', { extra: 1 });

    const { properties } = captured();

    expect(properties.$lib).toBe('dunbar-app');
    expect(properties.platform).toBe('ios');
    expect(properties.app_version).toBe('9.9.9');
    expect(properties.is_desktop).toBe(false);
    expect(properties.extra).toBe(1);
  });

  it('tags every event with the running JS bundle identity (old-embedded vs OTA)', async () => {
    await captureEvent('some_event');

    const { properties } = captured();

    // So bundle rollout is visible: which OTA is running, whether this launch is
    // still on the build's embedded bundle, and the runtime/channel it targets.
    expect(properties.ota_update_id).toBe('update-abc123');
    expect(properties.is_embedded_launch).toBe(false);
    expect(properties.runtime_version).toBe('1.5.0');
    expect(properties.update_channel).toBe('production');
  });
});

describe('trackScreen', () => {
  it('fires screen_view carrying only the normalized route template', async () => {
    trackScreen('/person/999');
    await flush();

    const { event, properties } = captured();

    expect(event).toBe('screen_view');
    expect(properties.screen).toBe('/person/[id]');
    expect(properties.$screen_name).toBe('Person');
  });

  it('never transmits a raw id when opted out', async () => {
    __setAnalyticsEnabledForTests(false);

    trackScreen('/person/999');
    await flush();

    expect(mockCapture).not.toHaveBeenCalled();
  });
});

describe('trackAppOpened', () => {
  it('fires app_opened with the cold_start flag', async () => {
    trackAppOpened(true);
    await flush();

    const { event, properties } = captured();

    expect(event).toBe('app_opened');
    expect(properties.cold_start).toBe(true);
  });
});

describe('circleTier', () => {
  it('passes the built-in circle keys through unchanged', () => {
    expect(circleTier('inner')).toBe('inner');
    expect(circleTier('close')).toBe('close');
    expect(circleTier('friends')).toBe('friends');
    expect(circleTier('acquaintances')).toBe('acquaintances');
    expect(circleTier('network')).toBe('network');
  });

  it('passes the intake circle through unchanged', () => {
    expect(circleTier('new')).toBe('new');
  });

  it('collapses a user-created circle key to the constant "custom"', () => {
    // `makeCircleKey` shape: opaque, but unique per user and time-stamped.
    expect(circleTier('circle_1755600000000_a1b2c')).toBe('custom');
    expect(circleTier('circle_1755600000001_z9y8x')).toBe('custom');
  });
});

describe('trackReachOutRecorded', () => {
  it('fires reach_out_recorded with the channel and the circle tier', async () => {
    trackReachOutRecorded('text', 'inner');
    await flush();

    const { event, properties } = captured();

    expect(event).toBe('reach_out_recorded');
    expect(properties.channel).toBe('text');
    expect(properties.circle).toBe('inner');
  });

  it('reduces a user-created circle to "custom" rather than sending its key', async () => {
    trackReachOutRecorded('call', 'circle_1755600000000_a1b2c');
    await flush();

    expect(captured().properties.circle).toBe('custom');
  });

  it('is silent when the user has opted out', async () => {
    __setAnalyticsEnabledForTests(false);

    trackReachOutRecorded('email', 'close');
    await flush();

    expect(mockCapture).not.toHaveBeenCalled();
  });
});

describe('trackCircleCreated', () => {
  it('fires circle_created with the chosen cadence and no circle name', async () => {
    trackCircleCreated(21);
    await flush();

    const { event, properties } = captured();

    expect(event).toBe('circle_created');
    expect(properties.cadence_days).toBe(21);
    // The label the user typed is the one thing this event must never carry.
    expect(Object.keys(properties)).not.toContain('label');
    expect(Object.keys(properties)).not.toContain('name');
  });

  it('is silent when the user has opted out', async () => {
    __setAnalyticsEnabledForTests(false);

    trackCircleCreated(21);
    await flush();

    expect(mockCapture).not.toHaveBeenCalled();
  });
});

describe('trackContactCreated', () => {
  it('fires contact_created for the Contacts-picker path', async () => {
    trackContactCreated('contacts_picker', 'new');
    await flush();

    const { event, properties } = captured();

    expect(event).toBe('contact_created');
    expect(properties.source).toBe('contacts_picker');
    expect(properties.circle).toBe('new');
  });

  it('also mirrors a Contacts-picker add into the activation funnel as source_connect_succeeded', async () => {
    trackContactCreated('contacts_picker', 'new');
    await flush();

    // Second capture: the funnel-success mirror so hand-picking users aren't hidden as drop-offs.
    const { event, properties } = captured(1);

    expect(event).toBe('source_connect_succeeded');
    expect(properties.source).toBe('contacts_picker');
    expect(properties.added_count).toBe(1);
  });

  it('does NOT mirror a manual add into the activation funnel', async () => {
    trackContactCreated('manual', 'friends');
    await flush();

    // The manual path fires only contact_created — no source_connect_succeeded mirror.
    expect(mockCapture).toHaveBeenCalledTimes(1);
    expect(captured().event).toBe('contact_created');
  });

  it('fires contact_created for the manual path', async () => {
    trackContactCreated('manual', 'friends');
    await flush();

    const { event, properties } = captured();

    expect(event).toBe('contact_created');
    expect(properties.source).toBe('manual');
    expect(properties.circle).toBe('friends');
  });

  it('reduces a user-created circle to "custom" rather than sending its key', async () => {
    trackContactCreated('manual', 'circle_1755600000000_a1b2c');
    await flush();

    expect(captured().properties.circle).toBe('custom');
  });

  it('is silent when the user has opted out', async () => {
    __setAnalyticsEnabledForTests(false);

    trackContactCreated('manual', 'inner');
    await flush();

    expect(mockCapture).not.toHaveBeenCalled();
  });
});

describe('trackAddFriendCtaPressed', () => {
  it('fires add_friend_cta_pressed with only the launcher location', async () => {
    trackAddFriendCtaPressed('onboarding_connect');
    await flush();

    const { event, properties } = captured();

    expect(event).toBe('add_friend_cta_pressed');
    expect(properties.location).toBe('onboarding_connect');
  });

  it('is silent when the user has opted out', async () => {
    __setAnalyticsEnabledForTests(false);

    trackAddFriendCtaPressed('onboarding_connect');
    await flush();

    expect(mockCapture).not.toHaveBeenCalled();
  });
});

describe('trackContactPickerOpened', () => {
  it('fires contact_picker_opened with only the picker location', async () => {
    trackContactPickerOpened('new_contact');
    await flush();

    const { event, properties } = captured();

    expect(event).toBe('contact_picker_opened');
    expect(properties.location).toBe('new_contact');
  });

  it('is silent when the user has opted out', async () => {
    __setAnalyticsEnabledForTests(false);

    trackContactPickerOpened('shared_circle');
    await flush();

    expect(mockCapture).not.toHaveBeenCalled();
  });
});
