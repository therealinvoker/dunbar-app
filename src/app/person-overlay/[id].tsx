import { useEffect } from 'react';
import { Platform } from 'react-native';

import PersonDetail from '@/app/person/[id]';

/**
 * Desktop-only DRAWER-ONLY overlay presentation of the friend detail card.
 *
 * Renders the EXACT same `/person/[id]` friend-detail SidePanel (imported, not
 * forked, so the UI stays in sync), but makes the whole app page background
 * TRANSPARENT while it's mounted. In the Electron desktop shell the app runs in
 * a `<webview>` that composites transparently over the chrome DOM behind it, so
 * a transparent page lets the Assistant view show THROUGH the webview behind the
 * drawer's dim scrim — instead of the app's own tab (Circles).
 *
 * The desktop shell fronts the transparent webview over the Assistant and lowers
 * it again on dismiss (see `openPersonCardFromReview` in
 * dunbar-desktop/renderer/renderer.js). This route is only ever navigated to
 * from that desktop flow; on native it's inert (the transparent-page effect is a
 * web-only no-op and the route is never pushed).
 */
export default function PersonOverlay() {
  useTransparentPageBackground();
  // `PersonDetail` reads `id` (and any thread* params) from the route itself via
  // `useLocalSearchParams`, so this `[id]` route feeds it the same way `/person/[id]` does.
  return <PersonDetail />;
}

/**
 * Web-only: force the document page background transparent while mounted, then
 * restore it on unmount. Expo Web paints an opaque root (`app.json` backgroundColor),
 * which would otherwise show through the webview instead of the chrome behind it.
 * The friend drawer + scrim (both `position: fixed` in `SidePanel`) keep painting
 * on top; only the page gutters go transparent. No-op off web.
 */
function useTransparentPageBackground(): void {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const targets: HTMLElement[] = [
      document.documentElement,
      document.body,
      document.getElementById('root'),
      document.getElementById('root')?.firstElementChild as HTMLElement | null,
    ].filter((el): el is HTMLElement => el instanceof HTMLElement);

    const previous = targets.map((el) => el.style.backgroundColor);
    for (const el of targets) el.style.backgroundColor = 'transparent';

    return () => {
      targets.forEach((el, i) => {
        el.style.backgroundColor = previous[i];
      });
    };
  }, []);
}
