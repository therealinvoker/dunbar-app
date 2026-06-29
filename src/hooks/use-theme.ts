import { useMemo } from 'react';
import { useColorScheme } from 'react-native';

import { DarkColors, LightColors, type Palette } from '@/constants/theme';

/** Resolve the active color palette from the system (light/dark) color scheme. */
export function useColors(): Palette {
  const scheme = useColorScheme();
  return scheme === 'dark' ? DarkColors : LightColors;
}

/** True when the system is currently in dark mode. */
export function useIsDark(): boolean {
  return useColorScheme() === 'dark';
}

/**
 * Build a memoized StyleSheet from a palette-aware factory. Pass a module-scope
 * factory (stable identity) so styles only rebuild when the palette changes.
 */
export function useThemedStyles<T>(factory: (c: Palette) => T): T {
  const colors = useColors();
  return useMemo(() => factory(colors), [factory, colors]);
}
