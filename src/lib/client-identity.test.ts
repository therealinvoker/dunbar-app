/// <reference types="jest" />
import { Platform } from 'react-native';

import {
  CLIENT_IDENTITY_HEADER,
  type ClientIdentityFacts,
  clientIdentityHeaders,
  clientIdentityValue,
  formatClientIdentity,
  readClientIdentityFacts,
  resetClientIdentityForTests,
} from './client-identity';

// The module lazily `require`s expo-updates, so a mutable mock object lets each test drive a different
// launch shape (OTA / embedded / dev client) without re-importing the module under test.
const updatesMock: Record<string, unknown> = {};
jest.mock('expo-updates', () => updatesMock);

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: { version: '1.3.1' },
    platform: { ios: { buildNumber: '37' } },
  },
}));

/** A fully-specified release-build launch; each test overrides only the field it is about. */
function facts(over: Partial<ClientIdentityFacts> = {}): ClientIdentityFacts {
  return {
    platform: 'ios',
    appVersion: '1.3.1',
    nativeBuild: '37',
    runtimeVersion: '1.3.1',
    channel: 'production',
    updateId: '019fd3c1-95dd-7b00-bf16-9dc1733ecde4',
    isEmbeddedLaunch: false,
    updatesEnabled: true,
    ...over,
  };
}

/** Point the lazily-required `expo-updates` mock at a given launch shape. */
function mockUpdates(values: Record<string, unknown>): void {
  for (const key of Object.keys(updatesMock)) delete updatesMock[key];
  Object.assign(updatesMock, values);
}

beforeEach(() => {
  resetClientIdentityForTests();
  Platform.OS = 'ios';
});

describe('formatClientIdentity', () => {
  it('should report the running update id when an OTA is applied', () => {
    const value = formatClientIdentity(facts());

    expect(value).toBe(
      'p=ios; app=1.3.1; build=37; rt=1.3.1; ch=production; ota=019fd3c1-95dd-7b00-bf16-9dc1733ecde4',
    );
  });

  it('should report ota=embedded when running the bundle baked into the native build', () => {
    // The critical diagnostic: no OTA has been applied at all, so the phone is on whatever JS shipped
    // inside the TestFlight binary — regardless of what has been published to the channel.
    const value = formatClientIdentity(facts({ isEmbeddedLaunch: true, updateId: null }));

    expect(value).toBe('p=ios; app=1.3.1; build=37; rt=1.3.1; ch=production; ota=embedded');
  });

  it('should report ota=embedded even when an update id is somehow also present', () => {
    // `isEmbeddedLaunch` wins: it is the authoritative "this is the baked-in bundle" signal, and an
    // id alongside it would otherwise read as a downloaded update that never actually launched.
    const value = formatClientIdentity(facts({ isEmbeddedLaunch: true }));

    expect(value).toContain('ota=embedded');
  });

  it('should report ota=dev in Expo Go or a development build', () => {
    const value = formatClientIdentity(
      facts({ updatesEnabled: false, updateId: null, channel: null, runtimeVersion: null }),
    );

    expect(value).toBe('p=ios; app=1.3.1; build=37; ota=dev');
  });

  it('should report ota=dev when updates are enabled but no id resolved', () => {
    // Honest over blank: a null id must never render as an empty `ota=`, which the desktop would read
    // as a malformed header rather than as a development launch.
    const value = formatClientIdentity(facts({ updateId: null }));

    expect(value).toContain('ota=dev');
  });

  it('should report ota=n/a on the web/Electron build', () => {
    // expo-updates' web stub reports an empty runtime and no id, which would read as a misleadingly
    // blank OTA; the desktop needs to see "this concept does not apply here" instead.
    const value = formatClientIdentity(
      facts({ platform: 'web', runtimeVersion: '', channel: '', updateId: null }),
    );

    expect(value).toBe('p=web; app=1.3.1; build=37; ota=n/a');
  });

  it('should omit unknown fields rather than sending them blank', () => {
    const value = formatClientIdentity(facts({ nativeBuild: null, channel: null }));

    expect(value).toBe('p=ios; app=1.3.1; rt=1.3.1; ota=019fd3c1-95dd-7b00-bf16-9dc1733ecde4');
  });

  it('should strip characters that would break the raw-socket push request head', () => {
    // `/sync-push` concatenates this value into an HTTP head on a TCP socket, so a CR/LF would split
    // the request; `;` and `=` would forge an extra field.
    const value = formatClientIdentity(facts({ channel: 'prod\r\nX-Evil: 1', appVersion: '1.3.1;ota=fake' }));

    expect(value).not.toMatch(/[\r\n]/);
    expect(value).toContain('ch=prodX-Evil: 1');
    expect(value).toContain('app=1.3.1otafake');
  });
});

describe('readClientIdentityFacts', () => {
  it('should read the running update off expo-updates on native', () => {
    mockUpdates({
      runtimeVersion: '1.3.1',
      channel: 'production',
      updateId: '019fd3c1-95dd-7b00-bf16-9dc1733ecde4',
      isEmbeddedLaunch: false,
      isEnabled: true,
    });

    const read = readClientIdentityFacts();

    expect(read).toEqual(facts());
  });

  it('should not touch expo-updates on web', () => {
    // A web read must be decided by platform alone — the stub's empty values would otherwise leak in.
    Platform.OS = 'web';
    mockUpdates({ runtimeVersion: '', channel: '', updateId: null, isEmbeddedLaunch: false, isEnabled: true });

    const read = readClientIdentityFacts();

    expect(read).toEqual(
      facts({
        platform: 'web',
        runtimeVersion: null,
        channel: null,
        updateId: null,
        updatesEnabled: false,
      }),
    );
  });
});

describe('clientIdentityHeaders', () => {
  it('should produce a single header keyed by the shared constant', () => {
    mockUpdates({
      runtimeVersion: '1.3.1',
      channel: 'production',
      updateId: '019fd3c1-95dd-7b00-bf16-9dc1733ecde4',
      isEmbeddedLaunch: false,
      isEnabled: true,
    });

    const headers = clientIdentityHeaders();

    expect(Object.keys(headers)).toEqual([CLIENT_IDENTITY_HEADER]);
    expect(headers[CLIENT_IDENTITY_HEADER]).toContain('ota=019fd3c1-95dd-7b00-bf16-9dc1733ecde4');
  });

  it('should send NO header on web, so a cross-origin sync request is never preflighted', () => {
    // A non-safelisted header turns the Electron app view's cross-origin sync fetches into preflighted
    // ones, and the desktop LAN server 404s the OPTIONS — which would break desktop-initiated sync.
    Platform.OS = 'web';

    const headers = clientIdentityHeaders();

    expect(headers).toEqual({});
  });

  it('should compute the value once and reuse it', () => {
    // Every field is fixed for the life of the JS runtime, and this rides on every sync request —
    // including the multi-MB push — so re-reading it per request would be pure waste.
    mockUpdates({ updateId: 'first-id', isEnabled: true, isEmbeddedLaunch: false });
    const first = clientIdentityValue();

    mockUpdates({ updateId: 'second-id', isEnabled: true, isEmbeddedLaunch: false });
    const second = clientIdentityValue();

    expect(first).toContain('ota=first-id');
    expect(second).toBe(first);
  });
});
