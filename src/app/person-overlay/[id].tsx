import PersonDetail from '@/app/person/[id]';
import { useDesktopOverlayPresentation } from '@/hooks/desktop-overlay-presentation';

/**
 * Desktop-only DRAWER-ONLY overlay presentation of the friend detail card.
 *
 * Renders the EXACT same `/person/[id]` friend-detail SidePanel (imported, not
 * forked, so the UI stays in sync), but presents it OVER the Assistant chrome:
 * `useDesktopOverlayPresentation` makes the whole app page background TRANSPARENT
 * and publishes the shell's readiness / dismiss signals. In the Electron desktop
 * shell the app runs in a `<webview>` that composites transparently over the
 * chrome DOM behind it, so a transparent page lets the Assistant view show THROUGH
 * the webview behind the drawer's dim scrim — instead of the app's own tab.
 *
 * The desktop shell fronts the transparent webview over the Assistant (prime-then-
 * reveal) and lowers it again on dismiss (hide-then-lower); see
 * `openPersonCardFromReview` / `frontPersonOverlay` in
 * dunbar-desktop/renderer/renderer.js. This route is only ever navigated to from
 * that desktop flow; on native it's inert (the presentation hook is a web-only
 * no-op and the route is never pushed).
 */
export default function PersonOverlay() {
  useDesktopOverlayPresentation();
  // `PersonDetail` reads `id` (and any thread* params) from the route itself via
  // `useLocalSearchParams`, so this `[id]` route feeds it the same way `/person/[id]` does.
  return <PersonDetail />;
}
