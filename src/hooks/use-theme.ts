import { useMemo, useSyncExternalStore } from 'react';
import { useColorScheme } from 'react-native';

import { DarkColors, LightColors, type Palette } from '@/constants/theme';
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

/** Resolve the active color palette from the user's appearance preference. */
export function useColors(): Palette {
  return useResolvedDark() ? DarkColors : LightColors;
}

/** True when the resolved appearance is dark. */
export function useIsDark(): boolean {
  return useResolvedDark();
}

/**
 * Build a memoized StyleSheet from a palette-aware factory. Pass a module-scope
 * factory (stable identity) so styles only rebuild when the palette changes.
 */
export function useThemedStyles<T>(factory: (c: Palette) => T): T {
  const colors = useColors();
  return useMemo(() => factory(colors), [factory, colors]);
}
