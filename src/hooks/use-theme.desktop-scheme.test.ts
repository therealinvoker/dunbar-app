/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { setThemePref, useIsDark } from './use-theme';

// The desktop shell forces the app view's prefers-color-scheme via CDP media emulation, which does
// NOT fire a MediaQueryList `change` event — so react-native-web's useColorScheme() alone never
// updated live (a reload was required). The shell instead publishes the resolved scheme on
// `window.__dunbarColorScheme` and fires a `dunbar-color-scheme` window event; useResolvedDark
// subscribes to it. These prove the resolved appearance flips LIVE (same renderer, no remount) when
// that signal changes, and that an explicit Light/Dark pref still wins over it.

// use-theme.ts reads the circle registry through `@/data/db`; the no-db web path falls back to the
// built-in circles, which is all these theme tests need. Repository reads/writes are stubbed so the
// theme-pref store has a settings table to talk to. Mirrors use-theme.test.ts.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));
const mockSettings: Record<string, string> = {};
jest.mock('@/data/repository', () => ({
  getSettingSync: (key: string): string | undefined => mockSettings[key],
  setSetting: jest.fn((key: string, value: string): Promise<void> => {
    mockSettings[key] = value;
    return Promise.resolve();
  }),
}));

const DESKTOP_COLOR_SCHEME_EVENT = 'dunbar-color-scheme';

/** Simulate the shell pushing a resolved scheme into the guest (global + change event), as main.js does. */
function pushDesktopScheme(scheme: 'light' | 'dark'): void {
  (window as unknown as { __dunbarColorScheme?: string }).__dunbarColorScheme = scheme;
  window.dispatchEvent(new CustomEvent(DESKTOP_COLOR_SCHEME_EVENT, { detail: scheme }));
}

function clearDesktopScheme(): void {
  delete (window as unknown as { __dunbarColorScheme?: string }).__dunbarColorScheme;
}

// A tiny host that mirrors the resolved dark/light into a module-scope probe, captured in an effect
// (never during render) so the host stays pure — same shape as use-theme.test.ts's Host.
let latest: boolean | null = null;
const Host = () => {
  const dark = useIsDark();
  useEffect(() => {
    latest = dark;
  }, [dark]);
  return null;
};

let renderer: ReactTestRenderer | null = null;
const mount = () => {
  act(() => {
    renderer = create(createElement(Host));
  });
};

describe('useResolvedDark follows the desktop shell color-scheme signal', () => {
  beforeEach(() => {
    latest = null;
    clearDesktopScheme();
    // Reset the module theme-pref store to the product default (System).
    setThemePref('system');
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
    clearDesktopScheme();
  });

  it('should resolve LIGHT when System + the shell reports light', () => {
    pushDesktopScheme('light');
    mount();

    expect(latest).toBe(false);
  });

  it('should flip to DARK live when the OS switches — same renderer, no remount', () => {
    pushDesktopScheme('light');
    mount();
    expect(latest).toBe(false);
    const instance = renderer;

    // The shell pushes the new scheme on an OS Light→Dark toggle. No reload / remount.
    act(() => {
      pushDesktopScheme('dark');
    });

    expect(latest).toBe(true);
    expect(renderer).toBe(instance); // proves we never remounted
  });

  it('should flip back to LIGHT live when the OS switches Dark→Light', () => {
    pushDesktopScheme('dark');
    mount();
    expect(latest).toBe(true);

    act(() => {
      pushDesktopScheme('light');
    });

    expect(latest).toBe(false);
  });

  it('should honor an explicit Light pref even when the shell reports dark', () => {
    setThemePref('light');
    pushDesktopScheme('dark');
    mount();

    expect(latest).toBe(false);
  });

  it('should honor an explicit Dark pref even when the shell reports light', () => {
    setThemePref('dark');
    pushDesktopScheme('light');
    mount();

    expect(latest).toBe(true);
  });

  it('should react live to an in-app pref switch away from an explicit choice', () => {
    setThemePref('light');
    pushDesktopScheme('dark');
    mount();
    expect(latest).toBe(false);

    // User switches back to System; now the shell's dark signal applies — live, no remount.
    act(() => {
      setThemePref('system');
    });

    expect(latest).toBe(true);
  });

  it('should not throw and returns a boolean when no shell signal is present', () => {
    // Off the desktop shell (no global): falls back to react-native-web's useColorScheme().
    mount();

    expect(typeof latest).toBe('boolean');
  });
});
