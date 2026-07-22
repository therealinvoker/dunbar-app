import { router, usePathname } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

type NavigateArg = Parameters<typeof router.navigate>[0];

/**
 * Guest→host signal: ask the desktop Electron shell to open its Connect & Sync overlay (the single
 * connect/sync surface — local source detection, Full Disk Access, and the QR/LAN full-DB sync).
 *
 * We bump a monotonic counter on `window.__dunbarConnectSyncRequests`; the shell polls it (alongside
 * the route) and opens the overlay whenever it increases (see dunbar-desktop `renderer.js`). Using a
 * counter — rather than a boolean — means repeated taps each register, and a webview reload resets it
 * cleanly. Web/desktop only; a no-op on native (callers gate on `Platform.OS` too).
 */
export function requestOpenConnectSync(): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  const w = window as unknown as { __dunbarConnectSyncRequests?: number };
  w.__dunbarConnectSyncRequests = (w.__dunbarConnectSyncRequests ?? 0) + 1;
}

/**
 * Desktop (Electron web) bridge between the Electron top-bar tab icons and expo-router.
 *
 * The desktop shell renders the primary nav (Circles / Today / Insights / Settings) in its top bar,
 * OUTSIDE the webview. This component lives INSIDE the app and:
 *   - listens for a `dunbar:navigate` CustomEvent (dispatched by the host via executeJavaScript) and
 *     navigates the router to the requested route, and
 *   - publishes the current pathname on `window.__dunbarPathname` so the host can poll it and
 *     highlight the active top-bar tab.
 *
 * No-op on native (renders null), so the mobile app is unaffected.
 */
export function DesktopNavBridge() {
  const pathname = usePathname();

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (typeof detail === 'string') router.navigate(detail as NavigateArg);
    };
    window.addEventListener('dunbar:navigate', onNavigate);
    return () => window.removeEventListener('dunbar:navigate', onNavigate);
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    (window as unknown as { __dunbarPathname?: string }).__dunbarPathname = pathname;
  }, [pathname]);

  return null;
}
