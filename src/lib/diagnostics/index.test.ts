/**
 * The gate test. `sanitize.test.ts` proves that an event which is sent carries no
 * user data; this proves WHETHER anything is sent at all.
 *
 * The claim that matters most is the first one: the user has no Sentry account, so
 * with an unset DSN this subsystem must be completely inert — `Sentry.init` must
 * never be called, which is what guarantees there is no client, no integrations,
 * no global handlers and no transport, and therefore no init error and no send
 * attempt on any build shipped before a DSN exists.
 *
 * Each case loads a FRESH copy of the module graph, because both the DSN
 * (`config.ts`) and the consent mirror (`consent.ts`) are module-level state
 * primed once per JS runtime.
 */

import type { ReactNativeOptions } from '@sentry/react-native';

/** Driven per-test; read lazily through getters so the hoisted factories are safe. */
let mockDsn = '';
let mockPlatformOS = 'ios';

const mockSettings = new Map<string, string>();
const mockInit = jest.fn();
const mockCaptureException = jest.fn();

jest.mock('@sentry/react-native', () => ({
  init: (...args: unknown[]) => mockInit(...args),
  captureException: (...args: unknown[]) => mockCaptureException(...args),
}));

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    get expoConfig() {
      return { version: '1.4.16', extra: { sentryDsn: mockDsn } };
    },
  },
}));

// `index.ts` uses only `Platform`, so a minimal module keeps the platform branch
// drivable without pulling in the real react-native.
jest.mock('react-native', () => ({
  get Platform() {
    return { OS: mockPlatformOS };
  },
}));

jest.mock('@/data/repository', () => ({
  getSetting: (key: string) => Promise.resolve(mockSettings.get(key)),
  getSettingSync: (key: string) => mockSettings.get(key),
  setSetting: (key: string, value: string) => {
    mockSettings.set(key, value);
    return Promise.resolve();
  },
}));

jest.mock('@/lib/analytics', () => ({
  getOrCreateAnonId: () => Promise.resolve('dev_test123'),
}));

jest.mock('@/lib/client-identity', () => ({
  readClientIdentityFacts: () => ({
    platform: 'ios',
    appVersion: '1.4.16',
    nativeBuild: '37',
    runtimeVersion: '1.3.1',
    channel: 'production',
    updateId: '019fd3c1-95dd-7b00-bf16-9dc1733ecde4',
    isEmbeddedLaunch: false,
    updatesEnabled: true,
  }),
}));

/** A configured DSN, in the shape Sentry hands out. */
const LIVE_DSN = 'https://abc123@o4507.ingest.sentry.io/4509';

type Loaded = {
  diagnostics: typeof import('./index');
  consent: typeof import('./consent');
};

/**
 * Load a fresh module graph so DSN and consent state start clean. `require` inside
 * `isolateModules` rather than a dynamic import, which Jest cannot run here
 * without `--experimental-vm-modules`.
 */
function load(): Loaded {
  let loaded!: Loaded;
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    loaded = {
      diagnostics: require('./index') as typeof import('./index'),
      consent: require('./consent') as typeof import('./consent'),
    };
    /* eslint-enable @typescript-eslint/no-require-imports */
  });
  return loaded;
}

/** The options `Sentry.init` was called with. */
function initOptions(): ReactNativeOptions {
  return mockInit.mock.calls[0][0] as ReactNativeOptions;
}

beforeEach(() => {
  mockDsn = '';
  mockPlatformOS = 'ios';
  mockSettings.clear();
  jest.clearAllMocks();
});

describe('inert until a DSN is configured', () => {
  it('never calls Sentry.init when the DSN is unset', async () => {
    const { diagnostics } = load();
    await expect(diagnostics.initDiagnostics()).resolves.toBe(false);
    expect(mockInit).not.toHaveBeenCalled();
  });

  it('never calls Sentry.init when the DSN is malformed', async () => {
    mockDsn = 'not-a-dsn';
    const { diagnostics } = load();
    await expect(diagnostics.initDiagnostics()).resolves.toBe(false);
    expect(mockInit).not.toHaveBeenCalled();
  });

  it('reports itself unconfigured, so every caller can no-op', async () => {
    const { diagnostics } = load();
    expect(diagnostics.isDiagnosticsConfigured()).toBe(false);
  });

  it('does not capture a reported error while unconfigured', async () => {
    const { diagnostics } = load();
    await diagnostics.initDiagnostics();
    diagnostics.reportError(new Error('boom'), { origin: 'test' });
    expect(mockCaptureException).not.toHaveBeenCalled();
  });

  it('mints no anonymous install id while unconfigured', async () => {
    const { diagnostics } = load();
    await diagnostics.initDiagnostics();
    // The id is written through `setSetting`; an inert subsystem writes nothing.
    expect(mockSettings.size).toBe(0);
  });
});

describe('the consent gate at startup', () => {
  it('does not initialize for a user who has opted out', async () => {
    mockDsn = LIVE_DSN;
    const { diagnostics, consent } = load();
    mockSettings.set(consent.DIAGNOSTICS_OPT_OUT_SETTING, '1');
    await expect(diagnostics.initDiagnostics()).resolves.toBe(false);
    expect(mockInit).not.toHaveBeenCalled();
  });

  it('initializes on a fresh install, because diagnostics are ON by default', async () => {
    mockDsn = LIVE_DSN;
    const { diagnostics } = load();
    await expect(diagnostics.initDiagnostics()).resolves.toBe(true);
    expect(mockInit).toHaveBeenCalledTimes(1);
  });

  it('is a no-op on the web export, which the desktop shell embeds', async () => {
    mockDsn = LIVE_DSN;
    mockPlatformOS = 'web';
    const { diagnostics } = load();
    await expect(diagnostics.initDiagnostics()).resolves.toBe(false);
    expect(mockInit).not.toHaveBeenCalled();
  });

  it('installs only once, however many times it is called', async () => {
    mockDsn = LIVE_DSN;
    const { diagnostics } = load();
    await diagnostics.initDiagnostics();
    await diagnostics.initDiagnostics();
    expect(mockInit).toHaveBeenCalledTimes(1);
  });
});

describe('the options Sentry is initialized with', () => {
  beforeEach(() => {
    mockDsn = LIVE_DSN;
  });

  it('disables default PII and every screen/network/breadcrumb capture', async () => {
    const { diagnostics } = load();
    await diagnostics.initDiagnostics();
    expect(initOptions()).toMatchObject({
      sendDefaultPii: false,
      maxBreadcrumbs: 0,
      attachScreenshot: false,
      attachViewHierarchy: false,
      enableCaptureFailedRequests: false,
      enableAutoSessionTracking: false,
      tracesSampleRate: 0,
      enableAutoPerformanceTracing: false,
    });
  });

  it('hands the SDK a DSN with no legacy secret in it', async () => {
    mockDsn = 'https://abc123:legacysecret@o4507.ingest.sentry.io/4509';
    const { diagnostics } = load();
    await diagnostics.initDiagnostics();
    expect(initOptions().dsn).toBe(LIVE_DSN);
  });

  it('sets the release/dist pair a source map is matched against', async () => {
    const { diagnostics } = load();
    await diagnostics.initDiagnostics();
    expect(initOptions()).toMatchObject({
      release: 'dunbar-app@1.4.16',
      dist: '019fd3c1-95dd-7b00-bf16-9dc1733ecde4',
    });
  });

  it('drops the breadcrumb-producing and screen-capturing integrations', async () => {
    const { diagnostics } = load();
    await diagnostics.initDiagnostics();
    const integrations = initOptions().integrations;
    if (typeof integrations !== 'function') throw new Error('expected an integrations filter');
    const kept = integrations([
      { name: 'ReactNativeErrorHandlers', setupOnce: () => {} },
      { name: 'Breadcrumbs', setupOnce: () => {} },
      { name: 'Screenshot', setupOnce: () => {} },
      { name: 'MobileReplay', setupOnce: () => {} },
      { name: 'HttpClient', setupOnce: () => {} },
      { name: 'Dedupe', setupOnce: () => {} },
    ]).map((integration) => integration.name);

    expect(kept).toEqual(['ReactNativeErrorHandlers', 'Dedupe']);
  });
});

describe('beforeSend — the runtime gate', () => {
  beforeEach(() => {
    mockDsn = LIVE_DSN;
  });

  it('drops the event the moment the user opts out, without a relaunch', async () => {
    const { diagnostics, consent } = load();
    await diagnostics.initDiagnostics();
    const beforeSend = initOptions().beforeSend;
    if (!beforeSend) throw new Error('expected a beforeSend hook');

    // Still consented: the event passes, scrubbed. (`type: undefined` is what
    // distinguishes Sentry's `ErrorEvent` from a transaction event.)
    const passed = await beforeSend({ message: 'boom', type: undefined }, {});
    expect(passed).not.toBeNull();

    // The user flips the toggle off. Nothing more may be transmitted — including
    // an event the SDK had already accepted.
    await consent.setDiagnosticsConsent(false);
    expect(beforeSend({ message: 'boom', type: undefined }, {})).toBeNull();
  });

  it('scrubs the event it passes through', async () => {
    const { diagnostics } = load();
    await diagnostics.initDiagnostics();
    const beforeSend = initOptions().beforeSend;
    if (!beforeSend) throw new Error('expected a beforeSend hook');

    const out = await beforeSend(
      { message: 'no cadence for Jane Smith (jane.smith@example.com)', type: undefined },
      {},
    );
    expect(out?.message).toBe('no cadence for [name] ([email])');
    expect(out?.user).toEqual({ id: 'dev_test123', ip_address: null });
  });
});
