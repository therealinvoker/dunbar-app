import { useNavigation } from 'expo-router';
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
  useOverlayReadySignal();
  useOverlayDismissSignal();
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

/**
 * Web-only readiness handshake for the Electron desktop shell. The shell fronts
 * the app <webview> over the Assistant chrome once this overlay is ready, so it
 * lifts a webview that already holds the transparent overlay DOM rather than one
 * still showing the prior tab (Circles).
 *
 * CRITICAL — must NOT depend on paint/rAF: the shell keeps the webview occluded
 * (`#view-app.occluded-by-chrome { visibility: hidden }`) until it lifts, and
 * Chromium throttles/pauses `requestAnimationFrame` for a hidden/occluded guest.
 * A rAF-gated flag therefore never fires while occluded → the shell's readyCheck
 * never passes → the drawer never appears (a deadlock: waiting for a paint that
 * can't happen while hidden). So we set the flag in a plain `useEffect`, which
 * runs on React COMMIT via the task queue regardless of visibility. Because the
 * transparent-page effect above runs earlier in the SAME commit, the flag going
 * true means the transparent DOM is already applied — so the first frame the
 * shell paints after lifting is the overlay, not Circles. Cleared on unmount so a
 * later front re-arms the handshake. No-op off web (only the shell reads it).
 */
function useOverlayReadySignal(): void {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof globalThis === 'undefined') return;

    (globalThis as { __dunbarOverlayReady?: boolean }).__dunbarOverlayReady = true;

    return () => {
      (globalThis as { __dunbarOverlayReady?: boolean }).__dunbarOverlayReady = false;
    };
  }, []);
}

/**
 * Web-only DISMISS handshake, symmetric to `useOverlayReadySignal` but for teardown.
 *
 * Closing the drawer navigates the webview BACK from `/person-overlay/<id>` to the
 * tab underneath (Circles). That repaint happens INSIDE the webview while the shell
 * still has it fronted (`assistant-fronted`, on top of the Assistant), so for a
 * frame Circles paints over the Assistant — the dismiss flash — before the shell's
 * route poll notices and lowers the webview.
 *
 * To beat that repaint we announce the dismiss at its very START, before the back
 * navigation commits, via React Navigation's `beforeRemove` listener (fires for
 * EVERY dismiss path — scrim tap, ✕, Escape, router.back — since they all remove
 * this screen). We both:
 *   1. fire an IMMEDIATE event-based nudge to the Electron host (`__dunbarNotifyHost`
 *      → `ipcRenderer.sendToHost` → the shell hides the webview `opacity:0` at once),
 *      so the hide lands before Circles repaints rather than up to a poll-interval
 *      later; and
 *   2. set `globalThis.__dunbarOverlayDismissing = true` as the polled FALLBACK the
 *      shell's fronting watcher reads, in case the bridge is unavailable.
 * We also clear `__dunbarOverlayReady` here so a stale "ready" can't re-arm a lift
 * mid-dismiss. On (re)mount the dismissing flag is reset to false so a fresh open is
 * never mistaken for a dismiss in progress. No-op off web (only the shell reads these).
 */
function useOverlayDismissSignal(): void {
  const navigation = useNavigation();
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof globalThis === 'undefined') return;

    const g = globalThis as {
      __dunbarOverlayDismissing?: boolean;
      __dunbarOverlayReady?: boolean;
      __dunbarNotifyHost?: (message: string) => void;
    };
    // A fresh open must not look like a dismiss already in progress.
    g.__dunbarOverlayDismissing = false;

    const signalDismiss = () => {
      g.__dunbarOverlayDismissing = true;
      g.__dunbarOverlayReady = false;
      // Immediate, event-based hint so the host hides the webview before Circles repaints; the flag
      // above is the polling fallback. Guarded — the bridge only exists inside the Electron shell.
      g.__dunbarNotifyHost?.('overlay-dismissing');
    };

    const unsubscribe = navigation.addListener('beforeRemove', signalDismiss);

    return () => {
      unsubscribe();
      // The overlay is gone; clear readiness so the next front re-arms it from scratch.
      g.__dunbarOverlayReady = false;
    };
  }, [navigation]);
}
