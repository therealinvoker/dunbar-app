/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { setSetting } from '@/data/repository';
import {
  FIRST_RUN_LIMIT,
  incrementAppRunCount,
  loadAppRunCountSync,
  resetAppRunCount,
  shouldShowFirstRunHints,
  useFirstRunHints,
} from './use-onboarding-hints';

// A mutable in-memory stand-in for the SQLite settings table so the store's
// reads/writes persist within a test and survive a `loadAppRunCountSync()`
// "restart". `mock`-prefixed names are allowed inside the hoisted jest.mock
// factory, and are only read lazily (inside the mocked functions), so they're
// initialized by the time any test calls them.
const mockSettings: Record<string, string> = {};
jest.mock('@/data/repository', () => ({
  getSettingSync: (key: string): string | undefined => mockSettings[key],
  setSetting: jest.fn((key: string, value: string): Promise<void> => {
    mockSettings[key] = value;
    return Promise.resolve();
  }),
}));

// A tiny host that mirrors the store's current value into a module-scope probe
// so tests can assert what subscribers see, captured in an effect (never during
// render) so the host stays pure.
let latest: boolean | null = null;
const Host = () => {
  const value = useFirstRunHints();
  useEffect(() => {
    latest = value;
  }, [value]);
  return null;
};

let renderer: ReactTestRenderer | null = null;
const mount = () => {
  act(() => {
    renderer = create(createElement(Host));
  });
};

describe('useFirstRunHints', () => {
  beforeEach(() => {
    latest = null;
    for (const key of Object.keys(mockSettings)) delete mockSettings[key];
    (setSetting as jest.Mock).mockClear();
    // Reset the module store from the (now-empty) backing store.
    loadAppRunCountSync();
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
  });

  it('should treat a fresh install (no persisted count) as within the first-run window', () => {
    mount();

    expect(latest).toBe(true);
    expect(shouldShowFirstRunHints()).toBe(true);
  });

  it('should increment the run count once and persist it', () => {
    act(() => {
      incrementAppRunCount();
    });

    expect(setSetting).toHaveBeenCalledTimes(1);
    expect(setSetting).toHaveBeenCalledWith('app_run_count', '1');
    expect(mockSettings.app_run_count).toBe('1');
  });

  it('should increment once per launch, reading the persisted value each time', () => {
    act(() => {
      incrementAppRunCount();
    });
    act(() => {
      incrementAppRunCount();
    });

    expect(mockSettings.app_run_count).toBe('2');
    expect(setSetting).toHaveBeenLastCalledWith('app_run_count', '2');
  });

  it('should keep the gate open for runs 1 through 10', () => {
    for (let run = 1; run <= FIRST_RUN_LIMIT; run++) {
      mockSettings.app_run_count = String(run);
      loadAppRunCountSync();

      expect(shouldShowFirstRunHints()).toBe(true);
    }
  });

  it('should close the gate at run 11 and beyond', () => {
    mockSettings.app_run_count = String(FIRST_RUN_LIMIT + 1);
    loadAppRunCountSync();

    expect(shouldShowFirstRunHints()).toBe(false);

    mockSettings.app_run_count = '99';
    loadAppRunCountSync();

    expect(shouldShowFirstRunHints()).toBe(false);
  });

  it('should notify subscribers reactively when the window closes', () => {
    mockSettings.app_run_count = String(FIRST_RUN_LIMIT);
    loadAppRunCountSync();
    mount();

    expect(latest).toBe(true);

    // Simulate the launch that tips the count past the window; subscribers flip.
    mockSettings.app_run_count = String(FIRST_RUN_LIMIT);
    act(() => {
      incrementAppRunCount();
    });

    expect(latest).toBe(false);
  });

  it('should reset the run count to 0 and reopen the first-run window', () => {
    mockSettings.app_run_count = String(FIRST_RUN_LIMIT + 15);
    loadAppRunCountSync();

    expect(shouldShowFirstRunHints()).toBe(false);

    act(() => {
      resetAppRunCount();
    });

    expect(setSetting).toHaveBeenCalledWith('app_run_count', '0');
    expect(mockSettings.app_run_count).toBe('0');
    expect(shouldShowFirstRunHints()).toBe(true);
  });

  it('should notify subscribers reactively when the tips are replayed', () => {
    mockSettings.app_run_count = String(FIRST_RUN_LIMIT + 5);
    loadAppRunCountSync();
    mount();

    expect(latest).toBe(false);

    act(() => {
      resetAppRunCount();
    });

    expect(latest).toBe(true);
  });

  it('should persist the run count across a reload', () => {
    act(() => {
      incrementAppRunCount();
    });
    act(() => {
      incrementAppRunCount();
    });

    // Simulate an app restart: reload the module store from persistence.
    loadAppRunCountSync();

    expect(mockSettings.app_run_count).toBe('2');
    expect(shouldShowFirstRunHints()).toBe(true);
  });
});
