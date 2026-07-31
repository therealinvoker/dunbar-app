/**
 * Desktop-shell detection + layout constants for the Electron embed.
 *
 * The app renders inside a full-window Electron `<webview>` whose LEFT edge is covered by the native
 * shell's translucent navigation rail (an absolutely-positioned overlay — see
 * dunbar-desktop/renderer/styles.css `.sidenav`). Because the webview now spans the whole window
 * (Option-B transparency spike), page content that starts at x=0 would sit HIDDEN and un-clickable
 * behind that rail. Desktop-web surfaces therefore inset their chrome/content by
 * {@link DESKTOP_RAIL_WIDTH} so nothing important hides under the rail, while a decorative full-bleed
 * background layer (e.g. the Circles board root) is free to extend beneath it.
 */

import { Platform } from 'react-native';

/**
 * Width (px) of the native Electron left rail. MUST stay in sync with the `.sidenav` `width` in
 * dunbar-desktop/renderer/styles.css (currently 188px) — that file is the source of truth for the
 * rail's on-screen size; this constant mirrors it so desktop-web content clears the rail exactly.
 */
export const DESKTOP_RAIL_WIDTH = 188;

/**
 * True ONLY when running inside the Electron desktop shell's app <webview> (not a standalone browser).
 *
 * The shell's preload (dunbar-desktop/preload-app.js) installs `window.__DUNBAR_SQLJS_CLIENT__`
 * SYNCHRONOUSLY before the app bundle evaluates, so it's a reliable, render-time-safe signal that we
 * are embedded behind the rail. Guarding on this (rather than a bare `Platform.OS === 'web'`) means a
 * plain browser build never gets the rail inset (it has no rail), and native is unaffected.
 */
export function isDesktopShell(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    !!(window as unknown as { __DUNBAR_SQLJS_CLIENT__?: unknown }).__DUNBAR_SQLJS_CLIENT__
  );
}

/**
 * The left inset (px) desktop-web page content should reserve so it clears the rail, or 0 when not in
 * the shell. Callers add their own normal gutter on top (so content reads as rail + gutter from the
 * window edge). Returns 0 on native / standalone web, making it a no-op there.
 */
export function desktopRailInset(): number {
  return isDesktopShell() ? DESKTOP_RAIL_WIDTH : 0;
}
