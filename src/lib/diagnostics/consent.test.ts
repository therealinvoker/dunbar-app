/**
 * The consent gate has one property that matters more than the rest: turning the
 * toggle off must stop transmission at RUNTIME, immediately, not merely hide a row
 * of UI or take effect on the next launch. These tests pin that, plus the
 * default-on semantics for an install that has never seen the setting.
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
  DIAGNOSTICS_OPT_OUT_SETTING,
  __setDiagnosticsEnabledForTests,
  isDiagnosticsEnabled,
  isDiagnosticsOn,
  loadDiagnosticsConsent,
  loadDiagnosticsConsentSync,
  optOutValueForDiagnostics,
  setDiagnosticsConsent,
} from './consent';
import { redactionVocabularySize, setRedactionVocabulary } from './scrub';

beforeEach(() => {
  mockStore.clear();
  __setDiagnosticsEnabledForTests(false);
  jest.clearAllMocks();
});

describe('isDiagnosticsOn — default on', () => {
  it('is ON when the setting has never been written', () => {
    expect(isDiagnosticsOn(undefined)).toBe(true);
    expect(isDiagnosticsOn(null)).toBe(true);
  });

  it('is ON for the explicit opted-in value', () => {
    expect(isDiagnosticsOn('0')).toBe(true);
  });

  it('is OFF only for the explicit opt-out value', () => {
    expect(isDiagnosticsOn('1')).toBe(false);
  });

  it('round-trips through the stored representation', () => {
    expect(isDiagnosticsOn(optOutValueForDiagnostics(true))).toBe(true);
    expect(isDiagnosticsOn(optOutValueForDiagnostics(false))).toBe(false);
  });
});

describe('the synchronous gate', () => {
  it('starts CLOSED before consent has been read', () => {
    expect(isDiagnosticsEnabled()).toBe(false);
  });

  it('opens after priming on a fresh install (no stored row)', async () => {
    await expect(loadDiagnosticsConsent()).resolves.toBe(true);
    expect(isDiagnosticsEnabled()).toBe(true);
    expect(getSetting).toHaveBeenCalledWith(DIAGNOSTICS_OPT_OUT_SETTING);
  });

  it('stays closed after priming when the user has opted out', async () => {
    mockStore.set(DIAGNOSTICS_OPT_OUT_SETTING, '1');
    await expect(loadDiagnosticsConsent()).resolves.toBe(false);
    expect(isDiagnosticsEnabled()).toBe(false);
  });

  it('primes synchronously too', () => {
    mockStore.set(DIAGNOSTICS_OPT_OUT_SETTING, '1');
    expect(loadDiagnosticsConsentSync()).toBe(false);
    mockStore.set(DIAGNOSTICS_OPT_OUT_SETTING, '0');
    expect(loadDiagnosticsConsentSync()).toBe(true);
  });

  it('fails CLOSED when the database read throws', async () => {
    (getSetting as jest.Mock).mockRejectedValueOnce(new Error('db closed'));
    await expect(loadDiagnosticsConsent()).resolves.toBe(false);
    expect(isDiagnosticsEnabled()).toBe(false);
  });
});

describe('setDiagnosticsConsent — enforcement, not just persistence', () => {
  it('closes the runtime gate BEFORE the write completes', async () => {
    await loadDiagnosticsConsent();
    expect(isDiagnosticsEnabled()).toBe(true);

    let resolveWrite: (() => void) | undefined;
    (setSetting as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve;
        }),
    );

    const pending = setDiagnosticsConsent(false);
    // The write has NOT settled yet, and transmission is already forbidden.
    expect(isDiagnosticsEnabled()).toBe(false);
    resolveWrite?.();
    await pending;
    expect(isDiagnosticsEnabled()).toBe(false);
  });

  it('persists the opt-out so it is respected on the next launch', async () => {
    await setDiagnosticsConsent(false);
    expect(mockStore.get(DIAGNOSTICS_OPT_OUT_SETTING)).toBe('1');

    // Simulate a fresh launch: gate closed, then primed from the stored value.
    __setDiagnosticsEnabledForTests(false);
    await expect(loadDiagnosticsConsent()).resolves.toBe(false);
  });

  it('persists an opt back in', async () => {
    await setDiagnosticsConsent(false);
    await setDiagnosticsConsent(true);
    expect(mockStore.get(DIAGNOSTICS_OPT_OUT_SETTING)).toBe('0');
    expect(isDiagnosticsEnabled()).toBe(true);
  });

  it('drops the redaction vocabulary when the user opts out', async () => {
    setRedactionVocabulary(['Jane Smith', 'Bob Okonkwo']);
    expect(redactionVocabularySize()).toBeGreaterThan(0);
    await setDiagnosticsConsent(false);
    expect(redactionVocabularySize()).toBe(0);
  });
});
