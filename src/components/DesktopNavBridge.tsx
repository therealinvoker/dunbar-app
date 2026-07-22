import { router, usePathname } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

type NavigateArg = Parameters<typeof router.navigate>[0];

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
