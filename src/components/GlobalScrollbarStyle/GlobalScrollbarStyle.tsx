import { Platform } from 'react-native';

import { type Palette } from '@/constants/theme';
import { useColors } from '@/hooks/use-theme';

/** DOM id on the app-global scrollbar `<style>` (web) so it's easy to find/override. */
export const GLOBAL_SCROLLBAR_STYLE_ID = 'dunbar-global-scrollbar';

/**
 * App-wide themed-scrollbar CSS (WEB ONLY). Native scrollbars ignore the JS theme
 * and fall back to the OS light default — a WHITE bar over dark surfaces. This is
 * the durable, GLOBAL baseline (analogous to the app-wide focus policy): every
 * scroll container gets a thin, token-driven `borderStrong` thumb on a transparent
 * track with a `muted` hover.
 *
 * Crucially it is TOKEN-DRIVEN, not a static color: a plain `global.css` cannot
 * follow the light/dark theme, which invert at runtime (see the earlier static
 * `rgba(128,128,128,…)` attempt in `src/global.css`, which was never even imported
 * AND couldn't switch with the theme). By building the CSS from the active palette
 * and re-injecting it whenever the theme changes, the global bar stays correct in
 * BOTH modes — the exact tokens the per-component scrollbars already use, so the
 * two harmlessly agree wherever they overlap.
 *
 * Targets both layers: the STANDARD `scrollbar-width` / `scrollbar-color` (honored
 * by the desktop Electron/Chromium shell and Firefox) applied to `*`, PLUS the
 * `::-webkit-scrollbar` pseudo-elements for WebKit.
 */
export function globalScrollbarCss(c: Palette): string {
  return `
* {
  scrollbar-width: thin;
  scrollbar-color: ${c.borderStrong} transparent;
}
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb {
  background: ${c.borderStrong};
  border-radius: 8px;
  border: 2px solid transparent;
  background-clip: padding-box;
}
::-webkit-scrollbar-thumb:hover { background: ${c.muted}; }
::-webkit-scrollbar-corner { background: transparent; }
`;
}

/**
 * Mounts the app-global scrollbar `<style>` once, high in the tree (rendered by the
 * root `_layout` alongside the desktop bridges). Reads the active palette via
 * `useColors()`, so React re-renders — and re-injects the `<style>` — whenever the
 * light/dark (or named) theme changes. No-op on native, where the OS draws the bar.
 */
export function GlobalScrollbarStyle() {
  const c = useColors();
  if (Platform.OS !== 'web') return null;
  return <style id={GLOBAL_SCROLLBAR_STYLE_ID}>{globalScrollbarCss(c)}</style>;
}
