import { Platform } from 'react-native';

import { withAlpha } from '@/lib/circles';

/**
 * True only when the app is running INSIDE the desktop Electron shell's embedded app `<webview>`.
 *
 * The shell's `preload-app.js` installs the synchronous sql.js client on `window.__DUNBAR_SQLJS_CLIENT__`
 * BEFORE the app bundle evaluates (see dunbar-desktop/preload-app.js + data/db.ts, which keys off the
 * same global). A standalone web export in a normal browser never has it, so this cleanly distinguishes
 * "embedded in the desktop frost window" from "plain web" — letting us scope the window-vibrancy
 * show-through to the desktop only and leave standalone web (and native) with their opaque backgrounds.
 */
export function isDesktopEmbed(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    !!(window as { __DUNBAR_SQLJS_CLIENT__?: unknown }).__DUNBAR_SQLJS_CLIENT__
  );
}

/**
 * Opacity of the app's base page background in the desktop embed. 0.9 = 90% opaque, so only a SLIGHT
 * amount of the window's macOS vibrancy reads through the main content region — always MORE opaque
 * (less frosted) than the desktop sidebar, which is `color-mix(in srgb, --c-surface 60%, transparent)`
 * (60% opaque). Kept as a single tunable knob; mirrors dunbar-desktop's `--window-frost-pct: 90%`.
 */
export const WINDOW_FROST_ALPHA = 0.9;

/**
 * Base screen-background color for the main app region. Opaque themed `bg` on native and standalone
 * web; a slightly-translucent themed `bg` (see {@link WINDOW_FROST_ALPHA}) in the desktop embed so the
 * window vibrancy reads through subtly while the themed color still dominates and light/dark is obeyed.
 */
export function windowFrostBg(bg: string): string {
  return isDesktopEmbed() ? withAlpha(bg, WINDOW_FROST_ALPHA) : bg;
}
