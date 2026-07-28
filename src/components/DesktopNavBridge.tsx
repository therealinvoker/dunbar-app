import { router, usePathname } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { importCsvText } from '@/lib/messages-handoff';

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
 * Guest→host signal: ask the desktop Electron shell to open its DEDICATED "Sync devices" overlay (the
 * native QR + LAN full-DB union surface), separate from the Connect & Sync source-import overlay.
 *
 * Mirrors {@link requestOpenConnectSync} but bumps a DISTINCT monotonic counter
 * `window.__dunbarSyncRequests`; the shell polls it (alongside the Connect-Sync counter) and opens the
 * Sync overlay whenever it increases (see dunbar-desktop `renderer.js`). A counter — rather than a
 * boolean — means repeated taps each register and a webview reload resets it cleanly. Web/desktop
 * only; a no-op on native (callers gate on `Platform.OS` too, keeping the phone's own route).
 */
export function requestOpenSync(): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  const w = window as unknown as { __dunbarSyncRequests?: number };
  w.__dunbarSyncRequests = (w.__dunbarSyncRequests ?? 0) + 1;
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

  // Guest→host import bridge: the desktop shell reads this Mac's sources directly (via dunbar-helper)
  // and hands the resulting CSV text here to import it into THIS app's DB — the desktop equivalent of
  // scanning a QR on a phone. The shell awaits the returned promise (via webview executeJavaScript)
  // to show a count. Reuses the exact CSV import pipeline (importCsvText); no forked merge logic.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const w = window as unknown as {
      __dunbarImportCsv?: (text: string) => Promise<{ added: number; updated: number }>;
    };
    w.__dunbarImportCsv = (text: string) => importCsvText(text);
    return () => {
      delete w.__dunbarImportCsv;
    };
  }, []);

  return null;
}
