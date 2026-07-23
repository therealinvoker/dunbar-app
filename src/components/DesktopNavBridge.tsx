import { type Href, useRouter, usePathname } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

/**
 * DesktopNavBridge — the app-side half of the Electron shell's navigation bridge.
 *
 * On desktop the Electron chrome (dunbar-desktop) IS the app's primary nav: its
 * left sidenav buttons and daily-nudge notifications drive navigation by
 * dispatching a `dunbar:navigate` CustomEvent (its `detail` is an expo-router
 * href like `/(tabs)/insights`) INTO this guest webview, and it polls
 * `window.__dunbarPathname` to highlight the active sidenav tab. This component
 * is that contract's app side:
 *   1. it forwards each `dunbar:navigate` event to expo-router, so a sidenav
 *      click actually moves the embedded app; and
 *   2. it publishes the current route on `window.__dunbarPathname` so the shell
 *      can highlight the matching tab.
 *
 * WEB/DESKTOP ONLY. On native there is no `window`/shell, so it installs no
 * listeners and publishes nothing — mobile navigation is untouched. It renders
 * nothing; it exists purely for the side effects. Mount it once, high in the
 * tree (root `_layout`), so the bridge is live on every route — including the
 * `/onboarding/*` and tab routes the shell may target.
 */
export function DesktopNavBridge(): null {
  const router = useRouter();
  const pathname = usePathname();

  // Publish the current route for the shell's active-tab highlight (guest→host).
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    (window as unknown as { __dunbarPathname?: string }).__dunbarPathname = pathname;
  }, [pathname]);

  // Receive the shell's navigation requests and hand them to expo-router
  // (host→guest). Covers left-nav taps and notification deep links alike.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;

    const handleNavigate = (event: Event) => {
      const route = (event as CustomEvent<string>).detail;
      if (typeof route === 'string' && route) router.navigate(route as Href);
    };

    window.addEventListener('dunbar:navigate', handleNavigate as EventListener);
    return () => window.removeEventListener('dunbar:navigate', handleNavigate as EventListener);
  }, [router]);

  return null;
}
