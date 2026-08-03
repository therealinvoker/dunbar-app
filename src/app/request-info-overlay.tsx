import RequestInfo from '@/app/request-info';
import { useDesktopOverlayPresentation } from '@/hooks/desktop-overlay-presentation';

/**
 * Desktop-only DRAWER-ONLY overlay presentation of the "Information assistant"
 * (request-info) screen, opened from the Electron chrome's Assistant tab
 * ("Assistant Request" button → `openAssistantRequestInfo`).
 *
 * Renders the EXACT same `/request-info` screen (imported, not forked, so the form
 * UI stays in sync), but presents it OVER the Assistant chrome:
 * `useDesktopOverlayPresentation` makes the app page background TRANSPARENT and
 * publishes the shell's readiness / dismiss signals, so the shell fronts the
 * transparent webview over the Assistant (prime-then-reveal) and lowers it on
 * dismiss (hide-then-lower) — the Assistant shows through the drawer's scrim.
 *
 * CRITICAL: this is a SEPARATE presentation from the plain `/request-info` route.
 * Plain `/request-info` is still opened normally from WITHIN the app (e.g. the
 * friend card's "Request updated information" CTA) as an OPAQUE in-app drawer over
 * the current tab, and MUST stay opaque — only this overlay route is transparent +
 * signalling. It carries no route params, so the reused screen renders its default
 * circle-scoped assistant, matching the previous Assistant Request behavior.
 * Native never navigates here; the presentation hook is a web-only no-op.
 */
export default function RequestInfoOverlay() {
  useDesktopOverlayPresentation();
  return <RequestInfo />;
}
