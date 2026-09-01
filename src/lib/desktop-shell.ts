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

type BadgeBridge = { setUnread?: (count: number) => void };

/**
 * Push the unread-conversation count to the Electron shell so it can paint the Dock (⌘-Tab) badge and
 * the "Today" sidebar badge, mirroring Messages / WhatsApp. No-op on native / standalone web (there's
 * no shell bridge). Clamped to a non-negative integer; 0 clears both badges.
 */
export function setDesktopUnreadCount(count: number): void {
  if (!isDesktopShell()) return;
  const bridge = (window as unknown as { __dunbarBadge?: BadgeBridge }).__dunbarBadge;
  if (!bridge || typeof bridge.setUnread !== 'function') return;
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  try {
    bridge.setUnread(n);
  } catch {
    // Best-effort: a badge update must never break the inbox.
  }
}
