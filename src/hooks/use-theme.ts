import { useMemo, useSyncExternalStore } from 'react';
import { useColorScheme } from 'react-native';

import {
  BrightColors,
  circlePaletteFor,
  type CirclePalette,
  type CircleTheme,
  DarkColors,
  LightColors,
  type Palette,
} from '@/constants/theme';
import { getSettingSync, setSetting } from '@/data/repository';

/** User-selectable appearance: follow the OS, or force light/dark. */
export type ThemePref = 'system' | 'light' | 'dark';

const THEME_PREF_KEY = 'theme_pref';

// Module-level store so every `useColors()` call reacts to a preference change
// without threading a context through the whole tree. Initialized synchronously
// from the database at startup via `loadThemePrefSync()`.
let themePref: ThemePref = 'system';
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): ThemePref {
  return themePref;
}

/** Load the saved preference synchronously, before the first render. */
export function loadThemePrefSync(): void {
  const saved = getSettingSync(THEME_PREF_KEY);
  if (saved === 'light' || saved === 'dark' || saved === 'system') {
    themePref = saved;
  }
}

/** Update the preference, notify subscribers immediately, and persist it. */
export function setThemePref(pref: ThemePref): void {
  if (pref === themePref) return;
  themePref = pref;
  emit();
  void setSetting(THEME_PREF_KEY, pref);
}

export function useThemePref(): ThemePref {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Resolve dark/light from the preference, deferring to the OS when 'system'. */
function useResolvedDark(): boolean {
  const pref = useThemePref();
  const system = useColorScheme();
  if (pref === 'light') return false;
  if (pref === 'dark') return true;
  return system === 'dark';
}

/**
 * Resolve the active base color palette. The named circle theme has two axes
 * that compose: Earthtone follows the light/dark preference (cream light /
 * warm dark), while Bright is a full bright/white look — its pure-white base
 * (`BrightColors`) takes precedence over light/dark so the background is white
 * whichever appearance is set. Ring colors are handled separately by
 * `useCircleColors()`.
 */
export function useColors(): Palette {
  const bright = useCircleTheme() === 'bright';
  const dark = useResolvedDark();
  if (bright) return BrightColors;
  return dark ? DarkColors : LightColors;
}

/**
 * True when the resolved base palette is dark. Bright forces a light (white)
 * base regardless of the light/dark preference, so it is never dark — keeping
 * the status bar and light/dark-tinted components in step with the white look.
 */
export function useIsDark(): boolean {
  const bright = useCircleTheme() === 'bright';
  const dark = useResolvedDark();
  return bright ? false : dark;
}

/**
 * Build a memoized StyleSheet from a palette-aware factory. Pass a module-scope
 * factory (stable identity) so styles only rebuild when the palette changes.
 */
export function useThemedStyles<T>(factory: (c: Palette) => T): T {
  const colors = useColors();
  return useMemo(() => factory(colors), [factory, colors]);
}

// ── Named circle theme ──────────────────────────────────────────────────────
// A SEPARATE axis from light/dark appearance above: it only swaps the circle
// ring colors (Earthtone ↔ Bright) and is orthogonal to the OS scheme. Its own
// module-level store mirrors the theme-pref pattern so every `useCircleColors()`
// reacts to a change without threading a context. Persisted under its own key
// and initialized synchronously at startup via `loadCircleThemeSync()`.

const CIRCLE_THEME_KEY = 'circle_theme';

let circleTheme: CircleTheme = 'earthtone';
const circleListeners = new Set<() => void>();

function emitCircle(): void {
  circleListeners.forEach((l) => l());
}

function subscribeCircle(cb: () => void): () => void {
  circleListeners.add(cb);
  return () => {
    circleListeners.delete(cb);
  };
}

function getCircleSnapshot(): CircleTheme {
  return circleTheme;
}

/** Load the saved named circle theme synchronously, before the first render. */
export function loadCircleThemeSync(): void {
  const saved = getSettingSync(CIRCLE_THEME_KEY);
  if (saved === 'earthtone' || saved === 'bright') {
    circleTheme = saved;
  }
}

/** Update the named circle theme, notify subscribers immediately, and persist it. */
export function setCircleTheme(theme: CircleTheme): void {
  if (theme === circleTheme) return;
  circleTheme = theme;
  emitCircle();
  void setSetting(CIRCLE_THEME_KEY, theme);
}

export function useCircleTheme(): CircleTheme {
  return useSyncExternalStore(subscribeCircle, getCircleSnapshot, getCircleSnapshot);
}

/** The active circle ring palette, reactive to the named-theme preference. */
export function useCircleColors(): CirclePalette {
  return circlePaletteFor(useCircleTheme());
}
