/// <reference types="jest" />
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import {
  BrightCircleColors,
  circlePaletteFor,
  EarthtoneCircleColors,
} from '@/constants/theme';
import { setSetting } from '@/data/repository';
import {
  type CircleView,
  loadCircleThemeSync,
  setCircleTheme,
  useCircleColors,
} from './use-theme';

// The circle registry reads through `@/data/db`; on the no-db (web) path it
// falls back to the built-in five, which is all these theme tests need.
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

// A mutable in-memory stand-in for the SQLite settings table so the store's
// reads/writes persist within a test and survive a `loadCircleThemeSync()`
// "restart". Mirrors the pattern used in use-onboarding-hints.test.ts.
const mockSettings: Record<string, string> = {};
jest.mock('@/data/repository', () => ({
  getSettingSync: (key: string): string | undefined => mockSettings[key],
  setSetting: jest.fn((key: string, value: string): Promise<void> => {
    mockSettings[key] = value;
    return Promise.resolve();
  }),
}));

// A tiny host that mirrors the resolved circle colors into a module-scope probe
// so tests can assert what subscribers see, captured in an effect (never during
// render) so the host stays pure.
let latest: Record<string, CircleView> | null = null;
const Host = () => {
  const colors = useCircleColors();
  useEffect(() => {
    latest = colors;
  }, [colors]);
  return null;
};

let renderer: ReactTestRenderer | null = null;
const mount = () => {
  act(() => {
    renderer = create(createElement(Host));
  });
};

describe('circlePaletteFor', () => {
  it('should map the earthtone theme to the warm palette', () => {
    const palette = circlePaletteFor('earthtone');

    expect(palette).toBe(EarthtoneCircleColors);
  });

  it('should map the bright theme to a red Inner and a blue Network', () => {
    const palette = circlePaletteFor('bright');

    expect(palette).toBe(BrightCircleColors);
    expect(palette.inner.color).toBe('#E23B3B');
    expect(palette.network.color).toBe('#2F6FE0');
  });

  it('should give every circle a distinct ring color in each palette', () => {
    const earthKeys = Object.values(EarthtoneCircleColors).map((c) => c.color);
    const brightKeys = Object.values(BrightCircleColors).map((c) => c.color);

    expect(new Set(earthKeys).size).toBe(earthKeys.length);
    expect(new Set(brightKeys).size).toBe(brightKeys.length);
  });
});

describe('circle theme store', () => {
  beforeEach(() => {
    latest = null;
    for (const key of Object.keys(mockSettings)) delete mockSettings[key];
    (setSetting as jest.Mock).mockClear();
    // Reset the module store to the default from the (now-empty) backing store.
    setCircleTheme('earthtone');
    (setSetting as jest.Mock).mockClear();
  });

  afterEach(() => {
    act(() => {
      renderer?.unmount();
    });
    renderer = null;
  });

  it('should default to the earthtone palette when nothing is persisted', () => {
    loadCircleThemeSync();
    mount();

    expect(latest?.inner.color).toBe(EarthtoneCircleColors.inner.color);
  });

  it('should load a persisted bright preference synchronously', () => {
    mockSettings.circle_theme = 'bright';
    loadCircleThemeSync();
    mount();

    expect(latest?.inner.color).toBe(BrightCircleColors.inner.color);
    expect(latest?.network.color).toBe(BrightCircleColors.network.color);
  });

  it('should ignore a garbage persisted value and keep the current theme', () => {
    mockSettings.circle_theme = 'neon';
    loadCircleThemeSync();
    mount();

    expect(latest?.inner.color).toBe(EarthtoneCircleColors.inner.color);
  });

  it('should switch the palette and persist the choice reactively', () => {
    mount();

    expect(latest?.inner.color).toBe(EarthtoneCircleColors.inner.color);

    act(() => {
      setCircleTheme('bright');
    });

    expect(latest?.inner.color).toBe(BrightCircleColors.inner.color);
    expect(setSetting).toHaveBeenCalledWith('circle_theme', 'bright');
  });

  it('should not re-persist when the theme is unchanged', () => {
    setCircleTheme('bright');
    (setSetting as jest.Mock).mockClear();

    setCircleTheme('bright');

    expect(setSetting).not.toHaveBeenCalled();
  });
});
